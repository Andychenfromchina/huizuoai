// PB-07: keep following a submitted post until it is final.
//
// After a submit, the Host checks the post's state read-only at 30 minutes,
// 2 hours and 24 hours, with the same management-page read that
// `platform_publish_status_read` uses. When the post becomes published, rejected
// or removed (or the last check passes), the session is told and woken, so the
// employee records the state on the work card without the user asking.
//
// Safety: a follow-up only ever calls the read-only status read. It never
// uploads, fills, clicks submit or re-submits; an unknown result is never a
// reason to post again. The schedule lives in Host state (one file per task and
// platform, written atomically), so it survives an app restart.
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const PUBLISH_FOLLOWUP_SCHEMA = 'publish-followup.v1';
export const FOLLOWUP_DELAYS_MS = Object.freeze([30 * 60_000, 2 * 3_600_000, 24 * 3_600_000]);
export const FOLLOWUP_STATES = Object.freeze({ ACTIVE: 'ACTIVE', FINAL: 'FINAL', ENDED: 'ENDED' });
export const FOLLOWUP_OUTCOMES = Object.freeze({
  PUBLISHED: 'PUBLISHED', REJECTED: 'REJECTED', REMOVED: 'REMOVED',
  SUBMITTED_PRESENT: 'SUBMITTED_PRESENT', UNDER_REVIEW: 'UNDER_REVIEW', NOT_FOUND_YET: 'NOT_FOUND_YET', READ_UNCERTAIN: 'READ_UNCERTAIN',
  // Round 3: a 定时 post listed before its time (WeChat 将于…发表). Not final.
  SCHEDULED: 'SCHEDULED',
});
// A timer longer than 2^31-1 ms fires at once; a 定时 post can be a month away.
// Wait at most this long, then re-check what is due.
const MAX_TIMER_MS = 6 * 24 * 3_600_000;
const FINAL_OUTCOMES = new Set(['PUBLISHED', 'REJECTED', 'REMOVED']);
const HEX64 = /^[0-9a-f]{64}$/u;
const PLATFORM_NAMES = { douyin: '抖音', wechat_channels: '视频号', kuaishou: '快手' };
const OUTCOME_TEXT = { SCHEDULED: '已定时', PUBLISHED: '已发布', REJECTED: '未通过平台审核', REMOVED: '稿件已删除或下架（已从平台作品列表中消失）',
  SUBMITTED_PRESENT: '已在作品列表，公开状态待核实', UNDER_REVIEW: '仍在审核中', NOT_FOUND_YET: '作品列表里暂未看到', READ_UNCERTAIN: '这次没能读到平台状态' };

// One follow-up per submit: plan runs and retries share a root intent, so the
// platform's own child intent (when the result names it) is part of the key.
const followupId = (rootIntentId, platform, childIntentId = null) =>
  createHash('sha256').update(childIntentId ? `${rootIntentId}:${platform}:${childIntentId}` : `${rootIntentId}:${platform}`).digest('hex');
const PRESENT_OUTCOMES = ['SUBMITTED_PRESENT', 'UNDER_REVIEW', 'PUBLISHED', 'REJECTED', 'SCHEDULED'];
const scheduleText = iso => {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return null;
  // Shown in Beijing time, as the platform shows it.
  const p = Object.fromEntries(new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(at).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
};

// A post counts as gone only on a complete, stable list read (the same bar as
// deleted-published reconciliation): not truncated, at least 3 stable samples,
// an explicit negative proof, and for Kuaishou a complete result set.
function completeAbsentRead(inspection, platform) {
  return inspection.read_completed === true && inspection.session_verified === true && inspection.operator_verified === true &&
    inspection.duplicate_found === false && inspection.list_root_verified === true && inspection.rows_truncated === false &&
    Number.isSafeInteger(inspection.management_proof_samples) && inspection.management_proof_samples >= 3 &&
    ['EXPLICIT_EMPTY_STABLE', 'NON_TARGET_ROWS_STABLE'].includes(inspection.management_negative_proof) &&
    (platform !== 'kuaishou' || inspection.result_set_complete === true);
}

/**
 * Classify one read-only status read. Only a completed, signed-in read can say
 * "removed", and only if an earlier check saw the post; a failed read is never
 * "absent".
 */
export function classifyStatusRead(read, { seenBefore = false, platform = read?.platform ?? null, scheduledAt = null, now = null } = {}) {
  const inspection = read?.inspection ?? read ?? {};
  const visible = inspection.visible_result_status ?? read?.status ?? null;
  if (inspection.final_publication_verified === true || visible === 'PUBLISHED_VERIFIED') return 'PUBLISHED';
  if (visible === 'PLATFORM_REJECTED') return 'REJECTED';
  // Before its 定时 time a listed post is scheduled, not under review.
  const beforeSchedule = Number.isFinite(Date.parse(scheduledAt ?? '')) && Number.isFinite(now) && now < Date.parse(scheduledAt);
  if (beforeSchedule && inspection.read_completed === true && inspection.session_verified === true &&
      inspection.operator_verified === true && inspection.duplicate_found === true) return 'SCHEDULED';
  if (visible === 'SUBMITTED_PRESENT') return visible;
  if (visible === 'SUBMITTED_UNDER_REVIEW') return 'UNDER_REVIEW';
  if (completeAbsentRead(inspection, platform)) return seenBefore ? 'REMOVED' : 'NOT_FOUND_YET';
  const completed = inspection.read_completed === true && inspection.session_verified === true && inspection.operator_verified === true;
  if (completed && inspection.duplicate_found === false) return 'NOT_FOUND_YET';
  return 'READ_UNCERTAIN';
}

async function writePrivateJson(dir, name, value) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const temp = join(dir, `.${name}.${randomUUID()}.tmp`);
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  await rename(temp, join(dir, name));
}

/**
 * @param {object} options
 * @param {string} options.hostStateRoot
 * @param {(input: {rootIntentId: string, childIntentId: string|null, manifestPath: string, platform: string}) => Promise<object>} options.readStatus  Host-private original-attempt read
 * @param {(sessionId: string, message: {source: object, text: string}) => Promise<unknown>} [options.notify]
 * @param {() => number} [options.clock]
 * @param {(fn: Function, ms: number) => unknown} [options.setTimer]
 * @param {(handle: unknown) => void} [options.clearTimer]
 * @param {readonly number[]} [options.delays]
 */
export function createPublishFollowups({ hostStateRoot, readStatus, notify = async () => null, clock = Date.now,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, clearTimer = clearTimeout, delays = FOLLOWUP_DELAYS_MS } = {}) {
  if (typeof hostStateRoot !== 'string' || !hostStateRoot) throw new TypeError('publish follow-ups need hostStateRoot');
  if (typeof readStatus !== 'function') throw new TypeError('publish follow-ups need a read-only status reader');
  const dir = join(hostStateRoot, 'publish-followups');
  const timers = new Map(), running = new Map(), notifying = new Map(), writes = new Set();
  const stop = new AbortController();
  let closed = false;

  async function load(id) {
    try { const value = JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')); return value?.schema_version === PUBLISH_FOLLOWUP_SCHEMA ? value : null; }
    catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  }
  const save = record => {
    if (closed) return Promise.resolve();
    const write = writePrivateJson(dir, `${record.id}.json`, record);
    writes.add(write);
    write.then(() => writes.delete(write), () => writes.delete(write));
    return write;
  };

  function arm(record) {
    if (closed || record.state !== FOLLOWUP_STATES.ACTIVE) return;
    const next = record.due.find(slot => !record.checks.some(check => check.slot === slot.slot));
    if (!next) return;
    clearTimer(timers.get(record.id));
    const wait = Math.min(MAX_TIMER_MS, Math.max(0, Date.parse(next.at) - clock()));
    timers.set(record.id, setTimer(() => { timers.delete(record.id); return runDue(record.id).catch(() => null); }, wait));
  }

  /** Start following one submitted platform. Idempotent per task and platform. */
  async function schedule({ sessionId, rootIntentId, platform, manifestPath, submittedAt = null, childIntentId = null, certainty = 'SUBMITTED', scheduledAt = null }) {
    if (!HEX64.test(rootIntentId ?? '') || !Object.hasOwn(PLATFORM_NAMES, platform) || typeof manifestPath !== 'string' || !manifestPath)
      throw new TypeError('follow-up needs the task id, a platform and the manifest');
    if (closed) return null;
    const child = HEX64.test(childIntentId ?? '') && childIntentId !== rootIntentId ? childIntentId : null;
    const id = followupId(rootIntentId, platform, child);
    const existing = await load(id);
    if (closed) return null;
    if (existing) { arm(existing); return existing; }
    const start = Number.isFinite(Date.parse(submittedAt ?? '')) ? Date.parse(submittedAt) : clock();
    // A 定时 post: one check that it is listed as scheduled, then the usual
    // checks counted from its scheduled time, not from the submit.
    const scheduled = Number.isFinite(Date.parse(scheduledAt ?? '')) && Date.parse(scheduledAt) > start ? Date.parse(scheduledAt) : null;
    const dueTimes = scheduled === null ? delays.map(ms => start + ms)
      : [...(start + delays[0] < scheduled ? [start + delays[0]] : []), ...delays.map(ms => scheduled + ms)];
    const record = {
      schema_version: PUBLISH_FOLLOWUP_SCHEMA, id, session_id: typeof sessionId === 'string' ? sessionId : null,
      root_intent_id: rootIntentId, platform, manifest_path: manifestPath, submitted_at: new Date(start).toISOString(),
      ...(scheduled === null ? {} : { scheduled_at: new Date(scheduled).toISOString() }),
      due: dueTimes.map((at, slot) => ({ slot, at: new Date(at).toISOString() })),
      ...(child ? { child_intent_id: child } : {}),
      // SUBMITTED: the result says it was submitted. POSSIBLE: the run ended in an
      // error or an unknown state after a durably claimed submit; following is still read-only.
      submit_certainty: certainty === 'POSSIBLE' ? 'POSSIBLE' : 'SUBMITTED',
      checks: [], state: FOLLOWUP_STATES.ACTIVE, final_outcome: null, notified: null,
      // Recorded for audit: this follow-up has no write capability.
      write_policy: 'READ_ONLY_STATUS_READ_NEVER_RESUBMIT',
    };
    await save(record);
    arm(record);
    return record;
  }

  /** Schedule every platform a publish or resume result may have submitted. */
  // A direct run returns {intent_id, results:{platform: row}}; a resume returns
  // one flat platform receipt {intent_id, platform, submit_attempted, ...}.
  // A submit that may have happened (submit_attempted unknown/null) is followed
  // too: following is read-only.
  async function scheduleFromResult(result, { sessionId, manifestPath }) {
    const rootIntentId = result?.intent_id;
    if (!HEX64.test(rootIntentId ?? '')) return [];
    const rows = result?.results && typeof result.results === 'object' ? Object.entries(result.results)
      : typeof result?.platform === 'string' ? [[result.platform, result]] : [];
    const scheduled = [];
    for (const [platform, row] of rows) {
      if (!Object.hasOwn(PLATFORM_NAMES, platform) || row?.final_publication_verified === true) continue;
      const maybeSubmitted = row?.submit_attempted === true || row?.result?.submit_attempted === true ||
        (row?.submit_attempted === null && row?.upload_attempted !== false);
      if (!maybeSubmitted) continue;
      const certain = row?.submit_attempted === true || row?.result?.submit_attempted === true;
      const mode = row?.publication_mode ?? result.requested_publication_modes?.[platform] ?? result.publication_mode ?? null;
      const scheduledAt = typeof mode?.schedule === 'string' && mode.schedule !== 'IMMEDIATE' ? mode.schedule : null;
      // A flat resume names the child as intent_id. Only its Host-verified
      // original task_child can recover the root; never infer one from a path.
      const child = !result.results ? result.task_child : null;
      const resumeChild = child && HEX64.test(child.root_id ?? '') && child.intent_id === rootIntentId &&
        HEX64.test(child.manifest_sha256 ?? '') && HEX64.test(child.source_video_sha256 ?? '') &&
        typeof child.package_id === 'string' && typeof child.manifest_path === 'string' &&
        child.platform === platform && child.package_id === result.package_id && child.manifest_path === result.manifest_path &&
        child.manifest_sha256 === result.manifest_sha256 && child.source_video_sha256 === result.source_video_sha256 ? child : null;
      scheduled.push(await schedule({ sessionId, rootIntentId: resumeChild?.root_id ?? rootIntentId, platform,
        manifestPath: row.effective_manifest_path ?? result.manifest_path ?? manifestPath,
        submittedAt: row.submitted_at ?? null, childIntentId: resumeChild?.intent_id ?? result.child_intents?.[platform]?.intent_id ?? row.child_intent_id ?? null,
        certainty: certain ? 'SUBMITTED' : 'POSSIBLE', scheduledAt }));
    }
    return scheduled;
  }

  /**
   * After a publish or resume call that threw: follow every platform whose submit
   * was durably claimed before the error (`publisher.possibleSubmissions`). The
   * clock starts at the error, since the exact submit time is not known.
   */
  async function scheduleAfterError(rows, { sessionId, rootIntentId, manifestPath }) {
    if (!HEX64.test(rootIntentId ?? '') || !Array.isArray(rows)) return [];
    const scheduled = [];
    for (const row of rows) {
      if (!Object.hasOwn(PLATFORM_NAMES, row?.platform) || row.submit_claimed !== true) continue;
      scheduled.push(await schedule({ sessionId, rootIntentId, platform: row.platform, manifestPath,
        childIntentId: row.child_intent_id ?? null, certainty: 'POSSIBLE', scheduledAt: row.scheduled_at ?? null }));
    }
    return scheduled;
  }

  async function runDue(id) {
    if (closed) return null;
    if (running.has(id)) return running.get(id);
    const task = (async () => {
      const record = await load(id);
      if (closed || !record || record.state !== FOLLOWUP_STATES.ACTIVE) return record;
      const now = clock();
      const slot = record.due.find(item => !record.checks.some(check => check.slot === item.slot));
      if (!slot) return record;
      if (Date.parse(slot.at) > now) { arm(record); return record; }
      const seenBefore = record.checks.some(check => PRESENT_OUTCOMES.includes(check.outcome));
      let read = null, failure = null;
      try { read = await readStatus({ rootIntentId: record.root_intent_id, childIntentId: record.child_intent_id ?? null,
        manifestPath: record.manifest_path, platform: record.platform }); }
      catch (error) { failure = typeof error?.code === 'string' ? error.code : 'STATUS_READ_FAILED'; }
      if (closed) return record;
      const outcome = failure ? 'READ_UNCERTAIN' : classifyStatusRead(read, { seenBefore, platform: record.platform,
        scheduledAt: record.scheduled_at ?? null, now });
      record.checks.push({ slot: slot.slot, at: new Date(now).toISOString(), outcome,
        visible_result_status: read?.inspection?.visible_result_status ?? read?.status ?? null, ...(failure ? { error_code: failure } : {}),
        receipt_sha256: typeof read?.receipt?.sha256 === 'string' ? read.receipt.sha256 : null });
      const last = !record.due.some(item => !record.checks.some(check => check.slot === item.slot));
      if (FINAL_OUTCOMES.has(outcome)) { record.state = FOLLOWUP_STATES.FINAL; record.final_outcome = outcome; }
      else if (last) record.state = FOLLOWUP_STATES.ENDED;
      if (record.state !== FOLLOWUP_STATES.ACTIVE) record.notified = false;
      await save(record);
      if (closed) return record;
      if (record.state !== FOLLOWUP_STATES.ACTIVE) await tell(record, outcome);
      else arm(record);
      return record;
    })().finally(() => running.delete(id));
    running.set(id, task);
    return task;
  }

  function noticeSource(record, outcome) {
    return { kind: 'publish-followup', followupId: record.id, platform: record.platform, outcome,
      state: record.state, rootIntentId: record.root_intent_id, childIntentId: record.child_intent_id ?? null,
      receiptSha256: record.checks.at(-1)?.receipt_sha256 ?? null };
  }

  async function readNotice(sessionId, source) {
    const { followupId: id, platform, rootIntentId, childIntentId } = source;
    if (!HEX64.test(rootIntentId ?? '') || !Object.hasOwn(PLATFORM_NAMES, platform) ||
        (childIntentId !== null && !HEX64.test(childIntentId ?? '')) || id !== followupId(rootIntentId, platform, childIntentId)) return;
    const record = await load(id);
    if (record?.session_id !== sessionId || ![FOLLOWUP_STATES.FINAL, FOLLOWUP_STATES.ENDED].includes(record.state)) return;
    const last = record.checks.at(-1);
    if ((source.receiptSha256 !== null && !HEX64.test(source.receiptSha256)) ||
        !Number.isFinite(Date.parse(last?.at)) || !Object.hasOwn(OUTCOME_TEXT, last.outcome) ||
        (record.state === FOLLOWUP_STATES.FINAL && record.final_outcome !== last.outcome) ||
        !isDeepStrictEqual(source, noticeSource(record, last.outcome))) return;
    return { ...source, checkStartedAt: last.at };
  }

  // Only a newly completed scheduled check may wake the original live session.
  function tell(record, outcome) {
    if (closed || !record.session_id) return Promise.resolve();
    if (notifying.has(record.id)) return notifying.get(record.id);
    const task = (async () => {
      const name = PLATFORM_NAMES[record.platform];
      const possible = record.submit_certainty === 'POSSIBLE';
      const when = record.scheduled_at ? scheduleText(record.scheduled_at) : null;
      const status = outcome === 'SCHEDULED' && when ? `已定时，将于 ${when} 发表` : OUTCOME_TEXT[outcome];
      const summary = record.state === FOLLOWUP_STATES.FINAL
        ? `${name}这条作品${status}（提交后自动只读核对）。`
        : when
          ? `${name}这条定时作品（${possible ? '可能已提交、状态未确认，原计划定时' : OUTCOME_TEXT.SCHEDULED + '，将于'} ${when} 发表）在发表时间后 24 小时的只读核对：${status}，自动跟进到此结束。`
        : possible
          ? `${name}这条作品在发布中断前可能已经提交；24 小时内的只读核对${status}，自动跟进到此结束。`
          : `${name}这条作品提交 24 小时后${status}，自动跟进到此结束。`;
      const text = `【发布跟进】${summary}请根据本次原提交绑定的跟进结果更新对应作品卡并简短告诉用户；未确认就如实说明。不要按当前同路径清单猜测原作品，不要重新上传或提交。`;
      let delivered = null;
      try {
        delivered = await notify(record.session_id, { source: noticeSource(record, outcome), text },
          { signal: stop.signal });
      } catch { delivered = null; }
      if (closed) return;
      record.notified = delivered === 'followup' ? new Date(clock()).toISOString() : false;
      await save(record).catch(() => null);
    })().finally(() => notifying.delete(record.id));
    notifying.set(record.id, task);
    return task;
  }

  /** Re-arm every active follow-up after a Host (re)start; overdue checks run now. */
  async function start() {
    if (closed) return [];
    let names = [];
    try { names = (await readdir(dir)).filter(name => /^[0-9a-f]{64}\.json$/u.test(name)); } catch { return []; }
    const active = [];
    for (const name of names) {
      if (closed) break;
      const record = await load(name.slice(0, 64)).catch(() => null);
      if (closed) break;
      if (record?.state === FOLLOWUP_STATES.ACTIVE) { arm(record); active.push(record.id); }
    }
    return active;
  }

  // Reading the ledger must neither schedule checks nor acknowledge delivery.
  async function listReceipts(sessionId, currentIntents = []) {
    let names;
    try { names = await readdir(dir); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const rows = [];
    for (const name of names) {
      if (!/^[0-9a-f]{64}\.json$/u.test(name)) continue;
      const record = await load(name.slice(0, 64)).catch(() => null);
      if (record?.session_id !== sessionId || ![FOLLOWUP_STATES.FINAL, FOLLOWUP_STATES.ENDED].includes(record.state)) continue;
      const last = record.checks.at(-1);
      const outcome = record.final_outcome ?? last?.outcome;
      if (typeof last?.at !== 'string' || !Object.hasOwn(OUTCOME_TEXT, outcome) || !Object.hasOwn(PLATFORM_NAMES, record.platform)) continue;
      rows.push({ id: record.id, current: currentIntents.includes(record.root_intent_id), platform: record.platform, outcome, at: last.at, text: OUTCOME_TEXT[outcome] });
    }
    return rows.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  }

  /** True when an earlier follow-up of this work on this platform saw the post. */
  async function seenPresent({ manifestPath, platform, read, matchesOriginal }) {
    if (typeof matchesOriginal !== 'function' || read?.platform !== platform) return false;
    let names = [];
    try { names = (await readdir(dir)).filter(name => /^[0-9a-f]{64}\.json$/u.test(name)); } catch { return false; }
    let matchedIntent = null, present = false;
    for (const name of names) {
      const record = await load(name.slice(0, 64)).catch(() => null);
      if (record?.platform !== platform || record.manifest_path !== manifestPath) continue;
      const intent = record.child_intent_id ?? record.root_intent_id;
      const matches = await matchesOriginal(intent, read);
      if (matches === false) continue;
      if (matches !== true || (matchedIntent && matchedIntent !== intent)) return false;
      matchedIntent = intent;
      if (record.checks.some(check => PRESENT_OUTCOMES.includes(check.outcome))) present = true;
    }
    return present;
  }

  /** Mark a status-read result as removed when that is what it shows. Never edits anything else. */
  async function annotateRemoval(read, { manifestPath, platform, matchesOriginal }) {
    if (!read?.inspection || !completeAbsentRead(read.inspection, platform)) return read;
    if (!await seenPresent({ manifestPath, platform, read, matchesOriginal })) return read;
    return { ...read, inspection: { ...read.inspection, visible_result_status: 'PLATFORM_REMOVED' } };
  }

  // Stop first; the Host aborts the publisher before waiting for this drain.
  function close() {
    closed = true;
    stop.abort();
    for (const handle of timers.values()) clearTimer(handle);
    timers.clear();
  }

  async function drain() {
    await Promise.allSettled([...running.values(), ...notifying.values(), ...writes]);
  }

  return Object.freeze({ schedule, scheduleFromResult, scheduleAfterError, runDue, start, close, drain, listReceipts, readNotice, load, seenPresent, annotateRemoval });
}
