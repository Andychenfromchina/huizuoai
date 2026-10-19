// AG-03 — the Host's record of the current task, and a short "current task" summary for every turn.
//
// The record is built only from what Host tools actually returned (the delivery card's identities:
// session/task/work/version, the publish manifest and intents, Ark jobs and provider task ids, the
// delivery registration). It never comes from the model's own words. It is kept per session in
// <userData>/agent-host/task-records/<session handle>.json, so it survives compaction and restarts;
// the summary is re-sent to the model as runtime context whenever it changes, and again after a
// compaction (the harness re-sends runtime context once earlier snapshots are summarised away).
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

export const TASK_RECORD_SCHEMA = 'huizuo-task-record.v1';
const DONE_PUBLISH = /^(SUBMITTED|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED|SUBMITTED_ALL_REQUESTED|SUBMIT_CLICKED|UNKNOWN_AFTER_SUBMIT|UNKNOWN)$/;
const PLATFORM_CN = { douyin: '抖音', wechat_channels: '视频号', kuaishou: '快手' };

export function emptyRecord(session) {
  return { schema: TASK_RECORD_SCHEMA, session, updatedAt: null, identity: {}, versions: [], publish: {}, ark: {}, delivery: null, lastOutputRoot: null, receipts: [], writes: [], pipelines: {} };
}

const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };
const str = v => typeof v === 'string' && v ? v : undefined;
const joinRoot = (root, p) => (p && root && !isAbsolute(p)) ? `${root.replace(/\/$/, '')}/${p}` : p;

/** Fold one successful or failed tool result into the record. `value` is the parsed full result (not the shortened one). */
export function applyResult(rec, { tool, args = {}, value, isError }) {
  if (!value || typeof value !== 'object') { if (tool === 'ark_generation_execute' && isError) noteWrite(rec, 'paid_submit_attempt', args.jobPath); return rec; }
  const retryRender = tool === 'video_settings' && value.ok !== false && value.action === 'retryPreparation' && value.render?.schema_version === 'baishang-video-settings-render.v1';
  const v = retryRender ? value.render : tool === 'video_cards' && value.result?.schema_version === 'baishang-video-settings-render.v1' ? value.result : value;
  const id = rec.identity;
  // Identities shared by every editing tool (video_settings read/ensureTask, render, cards).
  const task = pick(v, 'task', 'currentTask') ?? args.request?.task;
  if (task?.taskId && id.taskId && task.taskId !== id.taskId) { delete id.workId; delete id.displayId; delete id.latestVersion; }
  if (task && typeof task === 'object') { id.sessionId = str(task.sessionId) ?? id.sessionId; id.taskId = str(task.taskId) ?? id.taskId; }
  if (tool === 'video_settings_render' || retryRender || tool === 'video_cards' && v.schema_version === 'baishang-video-settings-render.v1') id.taskId = str(v.task_id) ?? id.taskId;
  id.ownerEpoch = str(v.ownerEpoch) ?? id.ownerEpoch;
  if(v.action==='selectionPrepared')return rec;
  if ((tool === 'video_settings_render' || retryRender || tool === 'video_cards' && v.schema_version === 'baishang-video-settings-render.v1') && v.ok !== false) {
    const work = v.work ?? {};
    const root = str(v.output_root) ?? str(v.outputRoot);
    const version = pick(work, 'version') ?? pick(v, 'version');
    id.workId = str(pick(work, 'workId')) ?? str(pick(v, 'work_id', 'workId')) ?? id.workId;
    id.displayId = str(pick(work, 'displayId')) ?? str(pick(v, 'display_id')) ?? id.displayId;
    const arts = Array.isArray(v.artifacts) ? v.artifacts : [];
    const video = arts.find(a => /final/.test(String(a.role ?? '')) || a.kind === 'video');
    const manifest = arts.find(a => /publish-manifest/.test(String(a.path ?? '') + String(a.note ?? ''))) ?? (v.manifest_path ? { path: v.manifest_path } : null);
    if (version !== undefined) {
      rec.versions = rec.versions.filter(x => x.version !== version || x.taskId !== id.taskId);
      rec.versions.push({ version, taskId: id.taskId, sessionId: id.sessionId, workId: id.workId, source: args.request?.source?.path, outputRoot: root, video: joinRoot(root, video?.path), manifestPath: joinRoot(root, manifest?.path), redoOf: pick(work, 'redoOfVersion') ?? pick(v, 'redo_of_version') ?? null });
      rec.versions.sort((a, b) => a.version - b.version);
      id.latestVersion = Math.max(id.latestVersion ?? 0, version);
    }
    noteWrite(rec, 'render', `${id.taskId ?? ''}#v${version ?? '?'}`);
  }
  if (tool === 'video_cards' && v.work && (!v.work.snapshot?.task || v.work.snapshot.task.taskId === id.taskId)) { id.workId = str(v.work.workId) ?? id.workId; id.displayId = str(v.work.displayId) ?? id.displayId; }
  if (/^platform_publish_/.test(tool)) foldPublish(rec, tool, args, v);
  if (/^ark_generation_/.test(tool)) foldArk(rec, tool, args, v);
  if (tool === 'delivery_result' && /REGISTER|UPDATED|OK|PRODUCED/i.test(String(pick(v, 'status', 'state') ?? ''))) rec.delivery = { status: String(pick(v, 'status', 'state')), at: new Date().toISOString() };
  if (tool === 'baishang_local_exec' && /COMPLETED/.test(String(v.status ?? '')) && v.exit_code === 0) rec.lastOutputRoot = str(v.output_root) ?? rec.lastOutputRoot;
  return rec;
}

function foldPublish(rec, tool, args, v) {
  const manifest = str(pick(v, 'manifestPath', 'manifest_path')) ?? str(args.manifestPath);
  const perPlatform = v.platforms && typeof v.platforms === 'object' && !Array.isArray(v.platforms) ? v.platforms : v.results && typeof v.results === 'object' ? v.results : null;
  const one = (pf, r) => {
    if (!PLATFORM_CN[pf] || !r || typeof r !== 'object') return;
    const state = String(pick(r, 'state', 'status') ?? 'UNKNOWN');
    const prev = rec.publish[pf] ?? {};
    rec.publish[pf] = { state, intentId: str(pick(r, 'intent_id', 'intentId')) ?? prev.intentId, manifestPath: manifest ?? prev.manifestPath, next: str(r.next) ?? undefined, at: new Date().toISOString() };
    if (DONE_PUBLISH.test(state) && !DONE_PUBLISH.test(String(prev.state ?? ''))) noteWrite(rec, 'publish_submit', pf);
  };
  if (perPlatform) for (const [pf, r] of Object.entries(perPlatform)) one(pf, r);
  else if (v.platform || args.platform) one(v.platform ?? args.platform, v);
  // huizuo-publish-task.v1 (PB-09): task_id is the root intent; build 31: task_intent_id / intent_id.
  const root = v.schema_version === 'huizuo-publish-task.v1' ? str(v.task_id) : (str(v.task_intent_id) ?? str(v.intent_id));
  if (root) rec.publishTaskId = root;
}

function foldArk(rec, tool, args, v) {
  const status = String(v.status ?? '');
  const jobPath = str(pick(v, 'jobPath', 'job_path')) ?? str(args.jobPath);
  if (tool === 'ark_generation_prepare') {
    const prep = str(pick(v, 'preparationPath', 'preparation_path')) ?? str(args.preparationPath);
    if (prep) rec.ark.preparation = { path: prep, status };
    if (jobPath) { const j = rec.ark[jobPath] ?? {}; rec.ark[jobPath] = { ...j, approvalPath: str(pick(v, 'approvalPath', 'approval_path')) ?? j.approvalPath, state: status || j.state }; }
    return;
  }
  if (!jobPath) return;
  const j = rec.ark[jobPath] ?? {};
  if (v.schema_version === 'ark-durable-generation-receipt.v1') {
    // Durable task_id is the local job, and phase is authoritative; it is not a supplier task ID.
    j.state = str(v.phase) ?? 'UNKNOWN';
    j.durableJobId = str(v.durableJobId) ?? j.durableJobId;
    j.localJobId = str(v.task_id) ?? j.localJobId;
    j.providerTaskIdKnown = v.taskIdKnown === true;
    j.providerOutcome = str(v.providerOutcome) ?? 'UNKNOWN';
    j.code = str(v.code) ?? null;
    j.video = str(v.video?.path) ?? j.video;
    delete j.providerTaskId;
    rec.ark[jobPath] = j;
    if (tool === 'ark_generation_execute') noteWrite(rec, 'generation_request', j.durableJobId ?? jobPath);
    return;
  }
  if (tool === 'ark_generation_paid_authorize' && /AUTHORI/.test(status)) j.state = 'AUTHORIZED';
  if (tool === 'ark_generation_execute') {
    j.state = status || 'SUBMITTED';
    j.providerTaskId = str(pick(v, 'taskId', 'provider_task_id', 'task_id')) ?? j.providerTaskId;
    noteWrite(rec, 'paid_submit', jobPath);
  }
  if (tool === 'ark_generation_complete') { j.state = status || j.state; j.video = str(v.video?.path) ?? j.video; j.providerTaskId = str(v.taskId) ?? j.providerTaskId; }
  rec.ark[jobPath] = j;
}

function noteWrite(rec, kind, target) { rec.writes.push({ kind, target: String(target ?? ''), at: new Date().toISOString() }); if (rec.writes.length > 50) rec.writes.splice(0, rec.writes.length - 50); }

/** The per-turn summary the model sees (Chinese, ≤ 700 characters). Empty until a Host tool has reported a task. */
export function renderSummary(rec) {
  const id = rec.identity ?? {};
  const lines = [];
  if (id.taskId || id.workId) lines.push(`任务：${[id.taskId && `taskId=${id.taskId}`, id.sessionId && `sessionId=${id.sessionId}`, id.workId && `作品 ${id.displayId ?? id.workId}`, id.latestVersion && `最新 v${id.latestVersion}`, id.ownerEpoch && `ownerEpoch=${id.ownerEpoch}`].filter(Boolean).join('，')}`);
  const last = rec.versions?.filter(v => !v.taskId || v.taskId === id.taskId).at(-1);
  if (last) lines.push(`v${last.version} 成片：${last.video ?? '见回执'}；发布清单：${last.manifestPath ?? '见回执'}`);
  const pubs = Object.entries(rec.publish ?? {});
  if (pubs.length) lines.push('发布：' + pubs.map(([pf, p]) => `${PLATFORM_CN[pf]} ${p.state}${p.next ? ` next=${p.next}` : ''}${p.intentId ? `（intent ${p.intentId.slice(0, 12)}…）` : ''}`).join('；'));
  const pipelines = Object.values(rec.pipelines ?? {});
  const rejected = pipelines.filter(x => x.kind === 'seedance' && x.data?.lastError?.code === 'CREATE_REJECTED' && x.data.lastError.retryable === false);
  const jobs = Object.entries(rec.ark ?? {}).filter(([k]) => k !== 'preparation').map(([path, job]) => {
    const original = pipelines.find(x => x.kind === 'seedance' && x.data?.jobPath === path && x.data.durableJobId);
    // Old summaries stored a local ID as a supplier ID. Correct only the view, using the linked original record.
    if (rejected.includes(original)) return [path, { ...job, state: 'FAILED', providerTaskId: undefined }];
    if (original && job.providerTaskId && job.providerTaskId === original.data.taskId) return [path, { ...job, state: 'UNKNOWN', providerTaskId: undefined }];
    return [path, job];
  });
  if (jobs.length) lines.push('生成：' + jobs.map(([jp, j]) => `${jp} ${j.state ?? ''}${j.providerTaskId ? ` 供应商任务 ${j.providerTaskId}` : ''}${j.video ? ' 已取回' : ''}`).join('；'));
  if (rec.ark?.preparation && !jobs.length) lines.push(`生成准备：${rec.ark.preparation.path} ${rec.ark.preparation.status}`);
  if (rec.delivery) lines.push(`交付卡：${rec.delivery.status}`);
  // AG-01: pipelines that have not finished (the Host resumes them when the same tool is called again).
  const KIND_CN = { produce: 'produce_video', seedance: 'seedance_generate', publish: 'publish' };
  const stopped = pipelines.filter(x => x.kind === 'produce' && x.status === 'NEEDS_ATTENTION' && x.data?.lastError?.retryable === false);
  const generationStopped = pipelines.filter(x => x.kind === 'seedance' && !rejected.includes(x) && x.status === 'NEEDS_ATTENTION' && x.data?.lastError?.retryable === false);
  if (generationStopped.length) lines.unshift('原生成待处理：' + generationStopped.slice(-3).map(x => `${x.id}@${x.stage??'UNKNOWN'} ${x.data.lastError.code??'UNKNOWN'}；${x.data.lastError.hint??'保留原请求，核对已有证据；恢复方式未明确前不重试或要求重建。'}`).join('；'));
  if (stopped.length) lines.unshift('本地制作待处理：' + stopped.slice(-3).map(x => `${x.id ?? 'produce_video'}@${x.stage ?? 'UNKNOWN'} ${x.data.lastError.code ?? 'UNKNOWN'}；${x.data.lastError.hint ?? '保留原任务与要求，核对已有记录；原因和恢复方式未明确前不盲重试。'}`).join('；'));
  if (rejected.length) lines.unshift('原生成请求已被供应商拒绝：保留原需求与失败记录，核对本次已有证据并交技术处理；具体原因未知就如实说明。本地 ready 和 HTTP 400 不能证明供应商素材可用、排除凭据问题或确定 Host 缺陷。不要求用户猜测改稿、降规格或另付费重提。');
  const open = pipelines.filter(x => KIND_CN[x.kind] && !rejected.includes(x) && !stopped.includes(x) && !generationStopped.includes(x) && !/^(DONE|QUOTED|SUPERSEDED)$/.test(String(x.status))).slice(-3);
  if (open.length) lines.push('未完成流程：' + open.map(x => `${KIND_CN[x.kind]} ${x.status}${x.stage ? `@${x.stage}` : ''}`).join('；') + '（继续时用相同参数再调用该工具，Host 从断点续接，不重复已完成的写入）');
  if (!lines.length) return '';
  const done = [...pubs.filter(([, p]) => DONE_PUBLISH.test(String(p.state))).map(([pf]) => PLATFORM_CN[pf] + '发布'), ...jobs.filter(([, j]) => /^(SUBMITTED|SUBMITTING|COMPLETED|UNCERTAIN|SUBMISSION_UNCERTAIN|GENERATING|DOWNLOADING|QC|DELIVERY_PENDING|DELIVERED)$/.test(String(j.state))).map(([jp]) => jp + ' 生成请求')];
  lines.push(done.length ? `已记录且不可重复：${done.join('、')}。核对用只读查询，不要再次提交、上传或付费。` : rejected.length || stopped.length || generationStopped.length ? '以上为 Host 原任务记录；保留原失败，不自动重新提交。' : '以上为 Host 记录；压缩或重启后以此为准，沿原任务继续，不新建任务。');
  let text = '当前任务（Host 记录）\n' + lines.join('\n');
  if (text.length > 700) text = text.slice(0, 699) + '…';
  return text;
}

/** Disk-backed task summary. Pipeline dispatch requires a successful save. */
export function createTaskRecords({ userDataRoot, fsImpl } = {}) {
  const dir = userDataRoot ? join(userDataRoot, 'agent-host', 'task-records') : null;
  const cache = new Map(), unreadable = new Set();
  const fileOf = h => dir && /^[0-9a-f]{16}$/.test(h) ? join(dir, h + '.json') : null;
  const io = fsImpl ?? { readFileSync, writeFileSync, mkdirSync, renameSync };
  return {
    get(handle) {
      if (cache.has(handle)) return cache.get(handle);
      let rec = emptyRecord(handle);
      try { const f = fileOf(handle); if (f) { const d = JSON.parse(io.readFileSync(f, 'utf8')); if (d?.schema !== TASK_RECORD_SCHEMA || d.session !== handle || !Array.isArray(d.versions) || !d.pipelines) throw Error('TASK_RECORD_INVALID'); rec = d; } } catch (e) { if (e.code !== 'ENOENT') unreadable.add(handle); }
      cache.set(handle, rec); if (cache.size > 64) cache.delete(cache.keys().next().value);
      return rec;
    },
    save(handle, rec) {
      rec.updatedAt = new Date().toISOString();
      const f = fileOf(handle); if (!f || unreadable.has(handle)) return false;
      try { io.mkdirSync(dir, { recursive: true, mode: 0o700 }); const tmp = f + '.tmp'; io.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 }); io.renameSync(tmp, f); return true; } catch { return false; }
    },
  };
}
