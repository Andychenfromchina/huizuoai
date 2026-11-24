import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, open } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createDeliveryFileAccess } from './files.js';
import { deliveryReason } from '../../../../agent-host/lib/member-reasons.mjs';

const SCHEMA = 'huizuo-delivery-check.v1';
const TRIGGERS = new Set(['RENDER_WRITTEN','RENDER_ENDED','ORDER_RECEIPT','CARD_WRITE_FAILED','SWEEP']);
const TERMINAL = new Set(['FILLED','UPDATED','ALREADY_DELIVERED','ENDED','STALE','WOULD_FILL']);
const clone = value => structuredClone(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const fail = code => { throw Object.assign(new Error(code), { code }); }

/**
 * One durable delivery-check queue per member. Five triggers share one key and one writer; recovery never submits,
 * renders or publishes. The factory is deliberately dependency-injected so production uses the existing work service
 * and tests can use an offline work/card store.
 */
export function createDeliveryCheckQueue({
  root, accountKey, taskControl, cardWriter, readCard = async () => null, listPending = async () => [],
  verifyFile: suppliedVerifyFile, pathPolicy, clock = () => Date.now(), timeoutMs = 60_000,
} = {}) {
  if (!isAbsolute(root ?? '') || !text(accountKey) || !taskControl || typeof cardWriter?.writeCard !== 'function') fail('DELIVERY_QUEUE_CONFIG_INVALID');
  const file = join(root, 'delivery-checks', createHash('sha256').update(accountKey).digest('hex') + '.json');
  const fileAccess = createDeliveryFileAccess(pathPolicy);
  const verifyFile = suppliedVerifyFile ?? (async ({ path, cwd, sha256, kind = 'data', label = '交付文件' }) => {
    const entry = await fileAccess.resolveDeliveryFile(cwd ?? root, path, kind, label);
    if (sha256 !== undefined && await fileAccess.sha256File(entry.realPath) !== sha256) fail('DELIVERY_FILE_HASH_MISMATCH');
    return entry;
  });
  const state = { schema_version: SCHEMA, accountKey, mode: 'auto', records: {}, logs: [] };
  const inFlight = new Map(), controllers = new Map();
  let closed = false, loading, writeChain = Promise.resolve();
  const nowIso = () => new Date(clock()).toISOString();
  const keyOf = ({ taskId, version }) => digest({ accountKey, taskId, version: version ?? null });
  const publicRecord = record => record ? clone(record) : null;

  function persist() {
    const pending = writeChain.then(async () => {
      try {
        const directory = dirname(file);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const temporary = `${file}.${randomUUID()}.tmp`;
        const handle = await open(temporary, 'w', 0o600);
        try { await handle.writeFile(JSON.stringify(state, null, 2)); await handle.sync(); }
        finally { await handle.close(); }
        await rename(temporary, file);
        return true;
      } catch (error) {
        state.logs.push({ at: nowIso(), result: 'DELIVERY_STORE_WRITE_FAILED', reasonId: error?.code ?? 'DELIVERY_STORE_WRITE_FAILED' });
        state.logs = state.logs.slice(-1000);
        return false;
      }
    });
    writeChain = pending.catch(() => {});
    return pending;
  }
  function load() {
    return loading ??= (async () => {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        if (saved?.schema_version !== SCHEMA || saved.accountKey !== accountKey || !saved.records || typeof saved.records !== 'object'
          || Array.isArray(saved.records) || !Array.isArray(saved.logs)) fail('DELIVERY_STORE_CORRUPT');
        const outcomes = new Set([...TERMINAL, 'PARTIAL', 'NEEDS_REVIEW', 'OUTSIDE_PENDING', 'CHOOSE_ONE']);
        for (const [id, record] of Object.entries(saved.records)) {
          if (record?.key?.accountKey !== accountKey || !text(record.key.taskId)
            || record.key.version !== null && (!Number.isSafeInteger(record.key.version) || record.key.version < 1)
            || keyOf(record.key) !== id || record.outcome && !outcomes.has(record.outcome.kind)
            || !Array.isArray(record.triggers) || record.triggers.length > 16
            || record.triggers.some(trigger => !TRIGGERS.has(trigger?.kind) || !iso(trigger.at))) fail('DELIVERY_STORE_CORRUPT');
        }
        Object.assign(state, saved);
        const cutoff = clock() - 30 * 86_400_000;
        for (const [id, record] of Object.entries(state.records)) {
          if (TERMINAL.has(record.outcome?.kind) && Date.parse(record.updatedAt) < cutoff) delete state.records[id];
        }
        if (!['off','observe','auto'].includes(state.mode)) state.mode = 'auto';
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          try { await rename(file, file + '.corrupt-' + Date.now()); } catch { /* Preserve the original error in the log. */ }
          state.logs.push({ at: nowIso(), result: 'DELIVERY_STORE_RECOVERED', reasonId: error?.code ?? 'DELIVERY_STORE_UNREADABLE' });
          await persist();
        }
      }
    })();
  }
  function guardOpen() { if (closed) fail('DELIVERY_QUEUE_CLOSED'); }

  async function enqueue(trigger) {
    guardOpen();
    if (!trigger || !TRIGGERS.has(trigger.kind) || !text(trigger.taskId) || !iso(trigger.at)
      || trigger.version !== undefined && trigger.version !== null && (!Number.isSafeInteger(trigger.version) || trigger.version < 1)) fail('DELIVERY_TRIGGER_INVALID');
    await load();
    if (!Number.isSafeInteger(trigger.version) && typeof taskControl.resolveOriginalTask === 'function') {
      const found = await taskControl.resolveOriginalTask({ accountKey, sessionId: trigger.sessionId, taskId: trigger.taskId,
        workId: trigger.workId, durableJobId: trigger.durableJobId });
      if (Number.isSafeInteger(found?.version) && found.version > 0)
        trigger = { ...trigger, version: found.version, workId: trigger.workId ?? found.workId };
    }
    const id = keyOf(trigger), existing = state.records[id], firstSeenAt = existing?.firstSeenAt ?? trigger.at;
    const deadlineAt = new Date(Math.max(Date.parse(firstSeenAt) + timeoutMs, Date.parse(trigger.at) + timeoutMs)).toISOString();
    const triggers = [...(existing?.triggers ?? []), clone(trigger)].slice(-16);
    const openCount = Object.values(state.records).filter(record => !TERMINAL.has(record.outcome?.kind)).length;
    if (!existing && openCount >= 512) fail('DELIVERY_QUEUE_FULL');
    const mode = inFlight.has(id) ? existing.mode : state.mode, reset = existing && existing.mode !== mode;
    const next = {
      schema_version: SCHEMA,
      key: { accountKey, taskId: trigger.taskId, version: trigger.version ?? null },
      workId: trigger.workId ?? existing?.workId ?? null,
      state: 'QUEUED', triggers, firstSeenAt, updatedAt: nowIso(), deadlineAt,
      attempts: existing?.attempts ?? 0, outcome: reset ? null : existing?.outcome ?? null,
      sessionId: trigger.sessionId ?? existing?.sessionId ?? null,
      durableJobId: trigger.durableJobId ?? existing?.durableJobId ?? null,
      mode,
    };
    if (existing) Object.assign(existing, next); else state.records[id] = next;
    await persist();
    void run(id);
    return publicRecord(state.records[id]);
  }

  async function verifyEvidence(evidence, kind, signal, cwd) {
    if (!evidence?.path) return false;
    try {
      await verifyFile({ path: evidence.path, cwd, sha256: evidence.sha256, kind, label: kind === 'video' ? '成片' : kind === 'image' ? '封面' : '字幕' }, { signal });
      signal?.throwIfAborted();
      return true;
    } catch { return false; }
  }
  function resultFor(kind, record, { missing = [], receipt = null, reason = null, cardRevision = null } = {}) {
    return { kind, at: nowIso(), reason, evidence: [{ kind: 'work_version', ref: record.workId, ok: true }], cardRevision, ...(missing.length ? { missing } : {}), ...(receipt ? { receipt } : {}) };
  }
  function log(record, trigger, result) {
    state.logs.push({ at: result.at, taskId: record.key.taskId, stage: trigger.kind === 'ORDER_RECEIPT' ? 'generate' : 'card',
      version: record.key.version, trigger: trigger.kind, evidence: result.evidence, result: result.kind, reasonId: result.reason?.reasonId ?? null, mode: record.mode });
    state.logs = state.logs.slice(-1000);
  }
  async function finish(record, outcome, trigger) {
    const current = state.records[keyOf(record.key)] ?? record;
    // A timed-out or newer check owns the record; a late async continuation cannot change its outcome or write again.
    if (current.state === 'ENDED' && current.outcome) return current.outcome;
    current.outcome = outcome;
    current.updatedAt = outcome.at;
    current.state = outcome.kind === 'OUTSIDE_PENDING' && current.attempts < 5 ? 'QUEUED' : 'ENDED';
    log(current, trigger, outcome);
    await persist();
    return outcome;
  }
  async function process(id, signal) {
    const record = state.records[id], trigger = record.triggers.at(-1);
    const assertOpen = () => {
      signal?.throwIfAborted();
      if (state.mode === 'off') fail('DELIVERY_MODE_OFF');
    };
    const assertAuto = () => {
      assertOpen();
      if (state.mode !== 'auto') fail('DELIVERY_MODE_CHANGED');
    };
    if (TERMINAL.has(record.outcome?.kind)) return record.outcome;
    if (record.attempts >= 5 && record.outcome) { record.state = 'ENDED'; return record.outcome; }
    record.state = 'CHECKING'; record.attempts++; record.updatedAt = nowIso();
    try {
      assertOpen();
      await persist();
      assertOpen();
      const found = await taskControl.resolveOriginalTask({ accountKey, sessionId: record.sessionId, taskId: record.key.taskId,
        workId: record.workId, version: record.key.version, durableJobId: record.durableJobId }, { signal });
      signal?.throwIfAborted();
      if (!found?.runId || found.action === 'NONE') return finish(record, resultFor('ENDED', record, { reason: deliveryReason('ENDED', { cause: { code: found?.reason ?? 'CARD_TASK_FINISHED' } }) }), trigger);
      if (found.action === 'READ_ORIGINAL') {
        const order = typeof taskControl.readOriginalOrder === 'function'
          ? await taskControl.readOriginalOrder({ accountKey, sessionId: record.sessionId, durableJobId: found.durableJobId ?? record.durableJobId }, { signal }) : null;
        signal?.throwIfAborted();
        return finish(record, resultFor('OUTSIDE_PENDING', record, { receipt: order, reason: deliveryReason('OUTSIDE_PENDING') }), trigger);
      }
      const current = await readCard({ accountKey, taskId: record.key.taskId, workId: record.workId, version: record.key.version }, { signal });
      if (current?.title) record.title = current.title;
      signal?.throwIfAborted();
      if (current?.complete) return finish(record, resultFor('ALREADY_DELIVERED', record, { cardRevision: current.revision ?? null }), trigger);
      if (current?.latestVersion > (current?.version ?? record.key.version)) return finish(record, resultFor('STALE', record), trigger);
      const outcomes = found.stepOutcomes?.steps ?? [], produced = outcomes.find(step => ['render','collect'].includes(step.step));
      const fallback = produced?.evidence?.video ? { path: produced.evidence.video, sha256: produced.evidence.videoSha256 } : produced?.evidence;
      const video = current ? current.video : fallback;
      if (!await verifyEvidence(video, 'video', signal, current?.cwd)) return finish(record, resultFor('NEEDS_REVIEW', record, { reason: deliveryReason('NEEDS_REVIEW') }), trigger);
      const missing = current ? current.missing.filter(name => name !== 'video') : [];
      if (!current) for (const name of ['subtitles','cover']) {
        const step = outcomes.find(row => row.step === name);
        if (!step || ['DONE','NOT_REQUESTED'].includes(step.state)) continue;
        if (name === 'cover' && step.evidence?.cover) {
          if (!await verifyEvidence({ path: step.evidence.cover, sha256: step.evidence.coverSha256 }, 'image', signal)) missing.push(name);
        } else if (name === 'subtitles' && step.evidence?.path) {
          if (!await verifyEvidence({ path: step.evidence.path, sha256: step.evidence.sha256 }, 'data', signal)) missing.push(name);
        } else if (step.state !== 'DONE') missing.push(name);
      }
      const workId = current?.workId ?? record.workId ?? found.workId, version = current?.version ?? record.key.version ?? found.version;
      const operationId = current?.operationId ?? found.operationId ?? found.runId;
      const requestDigest = current?.requestDigest ?? found.binding?.requestDigest ?? found.binding?.snapshotSha256 ?? found.stepOutcomes?.renderDigest ?? digest(found.runId);
      if (missing.length) {
        // A sweep is not a person's instruction to manufacture missing media.
        // Continue only through the original conversation/card's explicit action;
        // this queue may describe the gap and complete the delivery evidence.
        const continuation = null;
        const reason = deliveryReason('PARTIAL', { missing });
        if (state.mode === 'observe') return finish(record, resultFor('PARTIAL', record, { missing, reason }), trigger);
        assertAuto();
        const fill = { key: { accountKey, taskId: record.key.taskId, version }, workId,
          operationId, requestDigest, expectedCardRevision: current?.revision, at: nowIso(), kind: 'PARTIAL', missing,
          payload: { video, missing, continuation, original: found.stepOutcomes } };
        const committed = await cardWriter.writeCard(fill, { signal });
        assertAuto();
        return finish(record, resultFor('PARTIAL', record, { missing, reason, cardRevision: committed?.revision ?? null }), trigger);
      }
      const fill = { key: { accountKey, taskId: record.key.taskId, version }, workId,
        operationId, requestDigest, expectedCardRevision: current?.revision, at: nowIso(), kind: current?.record ? 'UPDATED' : 'FILLED',
        payload: { video, original: found.stepOutcomes } };
      if (state.mode === 'observe') return finish(record, resultFor('WOULD_FILL', record), trigger);
      assertAuto();
      const committed = await cardWriter.writeCard(fill, { signal });
      assertAuto();
      return finish(record, resultFor(current?.record ? 'UPDATED' : 'FILLED', record, { cardRevision: committed?.revision ?? null }), trigger);
    } catch (error) {
      const code = error?.code ?? 'DELIVERY_CHECK_FAILED';
      if (code === 'CARD_REVISION_CHANGED') return finish(record, resultFor('STALE', record), trigger);
      if (code === 'DELIVERY_CHECK_TIMEOUT' || signal?.aborted) return finish(record, resultFor('NEEDS_REVIEW', record, { reason: deliveryReason('NEEDS_REVIEW', { timeout: true }) }), trigger);
      if (['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','TASK_STOPPED','CARD_TASK_STOPPED','DELIVERY_QUEUE_CLOSED'].includes(code))
        return finish(record, resultFor('ENDED', record, { reason: deliveryReason('ENDED', { cause: { code } }) }), trigger);
      if (['ORIGINAL_ORDER_NOT_FOUND','ORIGINAL_QUERY_REQUIRED','ORIGINAL_OUTCOME_UNKNOWN','RESUME_AGENT_UNAVAILABLE','SOURCE_SESSION_NOT_LOADED','DELIVERY_ORIGINAL_RECEIPT_UNAVAILABLE'].includes(code))
        return finish(record, resultFor('OUTSIDE_PENDING', record, { reason: deliveryReason('OUTSIDE_PENDING') }), trigger);
      return finish(record, resultFor('NEEDS_REVIEW', record, { reason: deliveryReason('NEEDS_REVIEW', { cause: { code } }) }), trigger);
    }
  }
  function run(id) {
    if (inFlight.has(id)) return inFlight.get(id);
    const controller = new AbortController();
    const pending = (async () => {
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort(Object.assign(new Error('DELIVERY_CHECK_TIMEOUT'), { code: 'DELIVERY_CHECK_TIMEOUT' }));
            reject(controller.signal.reason);
          }, timeoutMs);
          timer.unref?.();
        });
        return await Promise.race([process(id, controller.signal), timeout]);
      } catch (error) {
        if (!['DELIVERY_CHECK_TIMEOUT','DELIVERY_QUEUE_CLOSED'].includes(error?.code)) throw error;
        const record = state.records[id];
        if (!record || TERMINAL.has(record.outcome?.kind) || record.state === 'ENDED' && record.outcome) return record?.outcome ?? null;
        if (error.code === 'DELIVERY_QUEUE_CLOSED') return finish(record, resultFor('ENDED', record, { reason: deliveryReason('ENDED', { cause: { code: error.code } }) }), record.triggers.at(-1));
        return finish(record, resultFor('NEEDS_REVIEW', record, { reason: deliveryReason('NEEDS_REVIEW', { timeout: true }) }), record.triggers.at(-1));
      } finally { clearTimeout(timer); }
    })();
    controllers.set(id, controller);
    inFlight.set(id, pending);
    void pending.then(() => { controllers.delete(id); inFlight.delete(id); }, () => { controllers.delete(id); inFlight.delete(id); });
    return pending;
  }
  async function check(id) { await load(); return inFlight.get(id) ?? state.records[id]?.outcome ?? null; }
  async function sweep(candidates) {
    guardOpen();
    const list = candidates ?? await listPending();
    if (!Array.isArray(list)) fail('DELIVERY_SWEEP_INVALID');
    for (const candidate of list) await enqueue({ kind: 'SWEEP', ...candidate, at: candidate.at ?? nowIso() });
    return Promise.all(Object.keys(state.records).map(id => check(id)));
  }
  async function needsAction() {
    await load();
    return Object.entries(state.records).filter(([, record]) => ['PARTIAL','NEEDS_REVIEW','OUTSIDE_PENDING','CHOOSE_ONE'].includes(record.outcome?.kind)).map(([itemId, record]) => {
      const kind = record.outcome.kind, actionKind = kind === 'OUTSIDE_PENDING' ? 'RECHECK_ORDER' : kind === 'PARTIAL' ? 'OPEN_CARD' : kind === 'CHOOSE_ONE' ? 'CHOOSE_TASK' : 'SHOW_FILE';
      return { schema_version: 'huizuo-needs-action.v1', itemId, kind,
        taskId: record.key.taskId, workId: record.workId, version: record.key.version,
        title: record.title ?? record.outcome.reason?.text ?? '交付需要处理', reason: record.outcome.reason,
        action: { kind: actionKind, label: actionKind === 'RECHECK_ORDER' ? '重新查询原订单' : actionKind === 'CHOOSE_TASK' ? '继续' : '查看文件',
          args: { accountKey, sessionId: record.sessionId, taskId: record.key.taskId, workId: record.workId, version: record.key.version } },
        createdAt: record.firstSeenAt, updatedAt: record.updatedAt };
    });
  }
  return {
    enqueue, check, sweep, needsAction,
    records: () => clone(state.records),
    async logs(taskId) { await load(); return clone(taskId === undefined ? state.logs : state.logs.filter(row => row.taskId === taskId)); },
    async getMode() { await load(); return state.mode; },
    async setMode(mode) {
      guardOpen(); if (!['off','observe','auto'].includes(mode)) fail('DELIVERY_MODE_INVALID'); await load();
      const changed = state.mode !== mode; state.mode = mode;
      if (changed && mode !== 'auto') {
        const reason = Object.assign(new Error(mode), { code: 'DELIVERY_MODE_CHANGED' });
        for (const controller of controllers.values()) controller.abort(reason);
      }
      await persist();
    },
    async close() {
      closed = true;
      for (const controller of controllers.values()) controller.abort(Object.assign(new Error('DELIVERY_QUEUE_CLOSED'), { code: 'DELIVERY_QUEUE_CLOSED' }));
      await Promise.allSettled([...inFlight.values()]);
      await writeChain;
    },
  };
}
