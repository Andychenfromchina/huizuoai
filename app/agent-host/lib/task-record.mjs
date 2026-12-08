// AG-03 — the Host's record of the current task, and a short "current task" summary for every turn.
//
// The record is built only from what Host tools actually returned (the delivery card's identities:
// session/task/work/version, the publish manifest and intents, Ark jobs and provider task ids, the
// delivery registration). It never comes from the model's own words. It is kept per session in
// <userData>/agent-host/task-records/<session handle>.json, so it survives compaction and restarts;
// the summary is re-sent to the model as runtime context whenever it changes, and again after a
// compaction (the harness re-sends runtime context once earlier snapshots are summarised away).
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { refreshRunReports, runOperationActivity } from './run-report-facts.mjs';
import { join, isAbsolute } from 'node:path';
import { validateGenerationStatus } from '../../input/packages/dsh-delivery-results/lib/generation-status.js';

export const TASK_RECORD_SCHEMA = 'huizuo-task-record.v1';
const DONE_PUBLISH = /^(SUBMITTED|SUBMITTED_PROCESSING|SUBMITTED_UNDER_REVIEW|SUBMITTED_PRESENT|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED|SUBMITTED_ALL_REQUESTED|SUBMIT_CLICKED|UNKNOWN_AFTER_SUBMIT|UNKNOWN)$/;
const CONFIRMED_PUBLISH = /^(SUBMITTED|SUBMITTED_PROCESSING|SUBMITTED_UNDER_REVIEW|SUBMITTED_PRESENT|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED|SUBMITTED_ALL_REQUESTED)$/;
const VERIFIED_PUBLISH = /^(PUBLISHED_VERIFIED|VERIFIED)$/;
const PLATFORM_CN = { douyin: '抖音', wechat_channels: '视频号', kuaishou: '快手' };

export function emptyRecord(session) {
  return { schema: TASK_RECORD_SCHEMA, session, updatedAt: null, identity: {}, versions: [], publish: {}, ark: {}, delivery: null, lastOutputRoot: null, receipts: [], writes: [], pipelines: {} };
}

const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };
const isMap = value => !!value && typeof value === 'object' && !Array.isArray(value);
const str = v => typeof v === 'string' && v ? v : undefined;
const joinRoot = (root, p) => (p && root && !isAbsolute(p)) ? `${root.replace(/\/$/, '')}/${p}` : p;

/** Fold one successful or failed tool result into the record. `value` is the parsed full result (not the shortened one). */
export function applyResult(rec, { tool, args = {}, value, isError }) {
  if (!value || typeof value !== 'object') { if (tool === 'ark_generation_execute' && isError) noteWrite(rec, 'paid_submit_attempt', args.jobPath); return rec; }
  if (tool === 'ark_generation_status') {
    if (!isError) foldGenerationStatus(rec, args, value);
    return rec;
  }
  const renderSchema = 'baishang-video-settings-render.v1';
  const retryRequested = args.request?.action === 'retryPreparation';
  let retryRender = false, retryReceipt;
  if (retryRequested || value.action === 'retryPreparation' || tool === 'video_settings' && value.schema_version === renderSchema) {
    if (tool !== 'video_settings' || !retryRequested || isError || value.ok === false) return rec;
    // The registered tool returns a top-level receipt; older callers retain the engine envelope.
    // selectionPrepared remains a selection result, never evidence of a rendered version.
    if (value.action !== 'selectionPrepared') {
      const receipt = value.action === undefined && value.schema_version === renderSchema ? value
        : value.action === 'retryPreparation' && value.schema_version === undefined ? value.render : null;
      const task = args.request.task, id = rec.identity;
      if (!receipt || receipt.schema_version !== renderSchema || receipt.ok === false || receipt.action !== undefined
        || !str(task?.sessionId) || !str(task?.taskId) || receipt.session_id !== task.sessionId || receipt.task_id !== task.taskId
        || id.sessionId && id.sessionId !== task.sessionId || id.taskId && id.taskId !== task.taskId
        || !str(receipt.work_id) || id.workId && id.workId !== receipt.work_id
        || !Number.isSafeInteger(receipt.version) || receipt.version < 1
        || id.latestVersion !== undefined && receipt.version < id.latestVersion
        || receipt.redo_of_version != null && (!Number.isSafeInteger(receipt.redo_of_version) || receipt.redo_of_version < 1 || receipt.redo_of_version >= receipt.version)
        || !str(receipt.output_root) || !isAbsolute(receipt.output_root) || !str(receipt.manifest_path)
        || !Array.isArray(receipt.artifacts) || receipt.artifacts.some(a => !a || typeof a !== 'object' || Array.isArray(a))) return rec;
      if ([receipt.task, receipt.currentTask].some(t => t !== undefined && (t?.sessionId !== task.sessionId || t?.taskId !== task.taskId))
        || receipt.work && (receipt.work.workId !== undefined && receipt.work.workId !== receipt.work_id
          || receipt.work.version !== undefined && receipt.work.version !== receipt.version)) return rec;
      const previous = rec.versions.find(v => v.taskId === task.taskId && v.version === receipt.version);
      // A repeated result must not overwrite an already recorded version or its manifest.
      if (previous?.manifestPath || previous && (previous.sessionId && previous.sessionId !== task.sessionId
        || previous.workId && previous.workId !== receipt.work_id || previous.outputRoot && previous.outputRoot !== receipt.output_root)) return rec;
      retryRender = true; retryReceipt = receipt;
    }
  }
  const v = retryRender ? retryReceipt : tool === 'video_cards' && value.result?.schema_version === renderSchema ? value.result : value;
  const id = rec.identity;
  // Identities shared by every editing tool (video_settings read/ensureTask, render, cards).
  const task = retryRender ? args.request.task : pick(v, 'task', 'currentTask') ?? args.request?.task;
  // A read-only task_status reports the work and version it was asked about (pipelines.mjs taskStatus, including an
  // explicitly selected historical record). It never retargets the current task identity.
  const readOnlyStatus = tool === 'task_status' || v.schema_version === 'huizuo-task-status.v1';
  if (!readOnlyStatus) {
    if (task?.taskId && id.taskId && task.taskId !== id.taskId) { delete id.workId; delete id.displayId; delete id.latestVersion; }
    if (task && typeof task === 'object') { id.sessionId = str(task.sessionId) ?? id.sessionId; id.taskId = str(task.taskId) ?? id.taskId; }
    if (tool === 'video_settings_render' || retryRender || tool === 'video_cards' && v.schema_version === 'baishang-video-settings-render.v1') id.taskId = str(v.task_id) ?? id.taskId;
    id.ownerEpoch = str(v.ownerEpoch) ?? id.ownerEpoch;
  }
  if(v.action==='selectionPrepared')return rec;
  if ((tool === 'video_settings_render' || retryRender || tool === 'video_cards' && v.schema_version === 'baishang-video-settings-render.v1') && v.ok !== false) {
    const work = retryRender ? {} : v.work ?? {};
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
      // The render receipt is the work output root; a local run root is never the work output.
      rec.lastOutputRoot = root ?? rec.lastOutputRoot;
      id.latestVersion = Math.max(id.latestVersion ?? 0, version);
    }
    noteWrite(rec, 'render', `${id.taskId ?? ''}#v${version ?? '?'}`);
  }
  if (tool === 'video_cards' && v.work && (!v.work.snapshot?.task || v.work.snapshot.task.taskId === id.taskId)) { id.workId = str(v.work.workId) ?? id.workId; id.displayId = str(v.work.displayId) ?? id.displayId; }
  // A publish fact is recognised by the result shape too: produce_video and the publish pipeline report the
  // same platforms as platform_publish_* does, so the tool name alone never decides what is recorded.
  const publishShape = (v.schema_version === 'huizuo-publish-task.v1' && isMap(v.platforms))
    || isMap(v.publish_task?.platforms) || isMap(v.platform_reads);
  if (/^platform_publish_/.test(tool) || publishShape) { foldPublish(rec, tool, args, v); foldReceipts(rec, v); }
  if (/^ark_generation_/.test(tool)) foldArk(rec, tool, args, v);
  if (tool === 'delivery_result' && /REGISTER|UPDATED|OK|PRODUCED/i.test(String(pick(v, 'status', 'state') ?? ''))) rec.delivery = { status: String(pick(v, 'status', 'state')), at: new Date().toISOString() };
  // A local run root is not the work output root: it never replaces a recorded one.
  if (tool === 'baishang_local_exec' && /COMPLETED/.test(String(v.status ?? '')) && v.exit_code === 0) rec.lastOutputRoot = rec.lastOutputRoot ?? str(v.output_root);
  return rec;
}

function foldPublish(rec, tool, args, v) {
  const manifest = str(pick(v, 'manifestPath', 'manifest_path')) ?? str(args.manifestPath);
  const perPlatform = v.platforms && typeof v.platforms === 'object' && !Array.isArray(v.platforms) ? v.platforms : v.results && typeof v.results === 'object' ? v.results : v.publish_task?.platforms && typeof v.publish_task.platforms === 'object' && !Array.isArray(v.publish_task.platforms) ? v.publish_task.platforms : null;
  // A status read of an operation that has been superseded carries the old child; it keeps its historical receipt
  // only and must never be absorbed into the active row (tools.js platform_publish_status_read).
  const supersededBy = isMap(v.original_execution?.superseded_by) ? v.original_execution.superseded_by : null;
  const one = (pf, r) => {
    if (!PLATFORM_CN[pf] || !r || typeof r !== 'object') return;
    const state = String(pick(r, 'state', 'status') ?? 'UNKNOWN');
    const prev = rec.publish[pf] ?? {};
    const reportedIntent = str(pick(r, 'intent_id', 'intentId')) ?? str(args.intentId);
    // The superseded old child never replaces the child recorded for the same manifest; a read of the same child stays.
    if (supersededBy && (!prev.intentId || reportedIntent !== prev.intentId)) return;
    const sameAttempt = reportedIntent ? reportedIntent === prev.intentId : manifest && manifest === prev.manifestPath;
    if (tool === 'platform_publish_status_read' && sameAttempt &&
        /^(READ_UNCERTAIN|UNKNOWN|UNRESOLVED|MANAGEMENT_INSPECTED)$/.test(state) &&
        /^(SUBMITTED(?:_.*)?|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED|PLATFORM_REJECTED|REMOVED)$/.test(prev.state)) {
      prev.lastRead = { state, at: new Date().toISOString() };
      return;
    }
    const current = rec.identity ?? {};
    const version = rec.versions?.find(row => row.manifestPath === manifest && row.taskId === current.taskId
      && row.sessionId === current.sessionId && row.workId === current.workId && row.version === current.latestVersion);
    const taskBinding = version ? { taskId:current.taskId,sessionId:current.sessionId,workId:current.workId,version:current.latestVersion }
      : sameAttempt ? prev.taskBinding : undefined;
    // The root intent is kept per platform: rec.publishTaskId is session-wide and is not this platform's authority.
    const reportedRoot = str(pick(r, 'root_intent_id', 'rootIntentId', 'task_intent_id'));
    // A new child without its own root never inherits an earlier child's root.
    const rootIntentId = reportedRoot ?? (sameAttempt ? prev.rootIntentId : undefined);
    rec.publish[pf] = { state, intentId: reportedIntent ?? prev.intentId, manifestPath: manifest ?? prev.manifestPath,
      ...(taskBinding ? {taskBinding} : {}), ...(rootIntentId ? {rootIntentId} : {}), next: str(r.next) ?? undefined, at: new Date().toISOString() };
    if (tool !== 'platform_publish_status_read' && DONE_PUBLISH.test(state)) {
      const confirmed = CONFIRMED_PUBLISH.test(state);
      if (!sameAttempt || !DONE_PUBLISH.test(String(prev.state ?? '')) || confirmed && !CONFIRMED_PUBLISH.test(String(prev.state ?? '')))
        noteWrite(rec, confirmed ? 'publish_submit' : 'publish_submit_unconfirmed', pf);
    }
  };
  if (perPlatform) for (const [pf, r] of Object.entries(perPlatform)) one(pf, r);
  // A single-platform result counts for a publish tool always, and for any other tool only when it carries a
  // platform state: a result without one would be recorded as UNKNOWN, and UNKNOWN is a "may have submitted" state.
  else if ((v.platform || args.platform) && (/^platform_publish_/.test(tool) || pick(v, 'state', 'status') !== undefined)) one(v.platform ?? args.platform, v);
  // A read-only platform observation (task_status) records what it saw and never creates a write entry.
  foldPlatformReads(rec, v.platform_reads, v);
  // huizuo-publish-task.v1 (PB-09): task_id is the root intent; build 31: task_intent_id / intent_id.
  const root = v.schema_version === 'huizuo-publish-task.v1' ? str(v.task_id) : (str(v.task_intent_id) ?? str(v.publish_task?.task_id) ?? (tool === 'platform_publish_status_read' ? undefined : str(v.intent_id)));
  if (root) rec.publishTaskId = root;
}

/** How strong a platform outcome is: a verified, rejected or removed outcome is final, a submitted one is not,
 * and an uncertain one proves nothing. */
const outcomeRank = state => /^(PUBLISHED|PUBLISHED_VERIFIED|VERIFIED|PLATFORM_REJECTED|REMOVED)$/.test(state) ? 3
  : /^(SUBMITTED(?:_.*)?|UNDER_REVIEW|SCHEDULED)$/.test(state) ? 2
  : /^(UNKNOWN|UNKNOWN_AFTER_SUBMIT|SUBMIT_CLICKED)$/.test(state) ? 1 : 0;

/** The receipt sources of an original publish; a status read never establishes authority for itself. */
const ORIGINAL_PUBLISH_SOURCES = new Set(['PUBLISH_SUMMARY', 'PUBLISH_RESULT', 'PUBLISH_TASK']);

/** The authoritative root intent of one platform's atomic intent: the original publish receipts recorded for that
 * platform and intent (PUBLISH_SUMMARY / PUBLISH_RESULT / PUBLISH_TASK), else this platform's own recorded root
 * binding. A status read never establishes it, so TASK_STATUS_READ receipts are excluded. */
function originalRootOf(rec, prev, pf, intentId) {
  const rows = Array.isArray(rec.receipts) ? rec.receipts : [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (!isMap(row) || row.platform !== pf || row.intentId !== intentId || !ORIGINAL_PUBLISH_SOURCES.has(row.source)) continue;
    const root = str(row.rootIntentId);
    if (root) return root;
  }
  return str(prev.rootIntentId);
}

/** Whether a platform read belongs to the current task's own work and version and to this platform's recorded
 * original attempt. The real producer (app/agent-host/lib/pipelines.mjs taskStatus) reports the selected work and
 * version on the result envelope and the single-platform intent on the row; an older version, another work, another
 * intent or another root is history and must not touch the current row, not even its last read. */
function readOfCurrentOriginalAttempt(rec, prev, pf, row, binding) {
  const id = rec.identity ?? {};
  const work = isMap(binding?.work) ? binding.work : null;
  const task = isMap(binding?.task) ? binding.task : null;
  if (!work || !str(work.workId) || !Number.isSafeInteger(work.version)) return false;
  if (!str(id.workId) || work.workId !== id.workId) return false;
  if (!Number.isSafeInteger(id.latestVersion) || work.version !== id.latestVersion) return false;
  if (str(id.taskId) && task && str(task.taskId) && task.taskId !== id.taskId) return false;
  // A row already bound to another work, task or version is history; no read may move it.
  if (isMap(prev.taskBinding) && (prev.taskBinding.workId !== id.workId || prev.taskBinding.version !== id.latestVersion
    || str(id.taskId) && prev.taskBinding.taskId !== id.taskId || str(id.sessionId) && prev.taskBinding.sessionId !== id.sessionId)) return false;
  const facts = isMap(row.publication_facts) ? row.publication_facts : null;
  const readIntent = str(pick(row, 'intent_id', 'intentId')) ?? str(facts?.intentId);
  const readRoot = str(pick(row, 'task_intent_id', 'root_intent_id', 'rootIntentId')) ?? str(facts?.rootIntentId);
  const recordedIntent = str(prev.intentId);
  if (!recordedIntent || !readIntent || readIntent !== recordedIntent) return false;
  // The root is confirmed per platform and atomic intent; the session-wide rec.publishTaskId is not this platform's authority.
  const root = originalRootOf(rec, prev, pf, readIntent);
  if (!readRoot || !root || readRoot !== root) return false;
  return true;
}

/** A read-only platform observation (task_status). It records the state it saw and never creates a write entry,
 * and an uncertain read never erases a recorded terminal state: it is kept as the last read instead. */
function foldPlatformReads(rec, reads, binding = {}) {
  if (!isMap(reads)) return;
  for (const [pf, row] of Object.entries(reads)) {
    if (!PLATFORM_CN[pf] || !isMap(row)) continue;
    const state = String(pick(row, 'state', 'status') ?? 'UNKNOWN');
    const prev = rec.publish[pf] ?? {};
    const recorded = String(prev.state ?? '');
    // Attribution comes first: a read of another work, version, intent or root leaves the current row untouched,
    // and is not recorded as this attempt's last read.
    if (!readOfCurrentOriginalAttempt(rec, prev, pf, row, binding)) continue;
    const uncertain = /^(READ_UNCERTAIN|UNKNOWN|UNRESOLVED|MANAGEMENT_INSPECTED)$/.test(state);
    const absent = /^(NO_SUBMISSION_RECORD|NOT_REQUESTED|NOT_SUBMITTED|LOCAL_PREVIEW_ONLY|PREFLIGHT|NOT_STARTED)$/.test(state);
    const terminal = /^(SUBMITTED(?:_.*)?|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED|PLATFORM_REJECTED|REMOVED)$/.test(recorded);
    if (uncertain && terminal) { prev.lastRead = { state, at: new Date().toISOString() }; rec.publish[pf] = prev; continue; }
    if (absent && recorded) continue;
    // A read never lowers a recorded outcome (verified, rejected or removed); it only adds a stronger one.
    if (recorded && outcomeRank(state) < outcomeRank(recorded)) { prev.lastRead = { state, at: new Date().toISOString() }; rec.publish[pf] = prev; continue; }
    rec.publish[pf] = { ...prev, state, at: new Date().toISOString() };
  }
}

/** One publication receipt per platform: the intent that was submitted, the root intent, when it was submitted, the
 * state the platform reported and the evidence that fixed a public state. Bounded like the write ledger. */
function foldReceipts(rec, v) {
  if (!Array.isArray(rec.receipts)) rec.receipts = [];
  const add = receipt => {
    rec.receipts.push(receipt);
    if (rec.receipts.length > 50) rec.receipts.splice(0, rec.receipts.length - 50);
  };
  const root = str(v.task_id) ?? str(v.publish_task?.task_id) ?? str(v.task_intent_id) ?? str(v.intent_id);
  const sources = [[v.platforms, 'PUBLISH_SUMMARY'], [v.results, 'PUBLISH_RESULT'], [v.publish_task?.platforms, 'PUBLISH_TASK']];
  const seen = new Set();
  for (const [map, source] of sources) {
    if (!isMap(map)) continue;
    for (const [pf, row] of Object.entries(map)) {
      if (!PLATFORM_CN[pf] || !isMap(row) || seen.has(pf)) continue;
      seen.add(pf);
      const facts = isMap(row.publication_facts) ? row.publication_facts : null;
      const evidence = isMap(facts?.lastPublicEvidence) ? facts.lastPublicEvidence : null;
      const intentId = str(pick(row, 'intent_id', 'intentId')) ?? str(facts?.intentId) ?? str(evidence?.intentId);
      const rootIntentId = str(pick(row, 'root_intent_id', 'rootIntentId', 'task_intent_id')) ?? str(facts?.rootIntentId) ?? root;
      const submittedAt = str(pick(row, 'submitted_at', 'submittedAt', 'observed_at', 'observedAt', 'at', 'updated_at', 'updatedAt')) ?? str(evidence?.at);
      const status = str(pick(row, 'state', 'status', 'platform_state'));
      const managementVerification = str(pick(row, 'managementVerification', 'management_verification')) ?? str(facts?.publicVerification);
      const evidenceId = str(evidence?.evidenceId) ?? str(pick(row, 'evidenceId', 'evidence_id'));
      if (!status && !intentId && !evidenceId) continue;
      add({ platform: pf, intentId, rootIntentId, submittedAt, status, managementVerification, evidenceId, source });
    }
  }
  for (const [pf, row] of Object.entries(isMap(v.platform_reads) ? v.platform_reads : {})) {
    if (!PLATFORM_CN[pf] || !isMap(row)) continue;
    const facts = isMap(row.publication_facts) ? row.publication_facts : null;
    const evidence = isMap(facts?.lastPublicEvidence) ? facts.lastPublicEvidence : null;
    if (!facts && !evidence) continue;
    add({ platform: pf,
      intentId: str(pick(row, 'intent_id', 'intentId')) ?? str(facts?.intentId) ?? str(evidence?.intentId),
      rootIntentId: str(pick(row, 'task_intent_id', 'root_intent_id', 'rootIntentId')) ?? str(facts?.rootIntentId),
      submittedAt: str(pick(row, 'observed_at', 'observedAt', 'at')) ?? str(evidence?.at),
      status: str(pick(row, 'state', 'status')),
      managementVerification: str(facts?.publicVerification) ?? str(pick(row, 'managementVerification')),
      evidenceId: str(evidence?.evidenceId),
      source: 'TASK_STATUS_READ' });
  }
}

function foldGenerationStatus(rec, args, value) {
  if (!str(args.jobId) || value.durableJobId !== args.jobId) return;
  try { validateGenerationStatus(value, args.jobId); } catch { return; }
  const jobs = Object.entries(rec.ark ?? {}).filter(([path, job]) => path !== 'preparation' && job.durableJobId === args.jobId);
  const pipelines = Object.values(rec.pipelines ?? {}).filter(p => p.kind === 'seedance' && p.data?.durableJobId === args.jobId);
  if (jobs.length !== 1 || pipelines.length !== 1) return;
  const [path, job] = jobs[0], original = pipelines[0].data;
  if (original.jobPath !== path || !str(original.taskId) || job.localJobId !== original.taskId
    || value.recovery && (value.recovery.localTaskId !== original.taskId || value.recovery.workId !== original.workId)
    || Number.isSafeInteger(job.durableRevision) && value.revision <= job.durableRevision) return;
  // A checked status updates the saved job, never a render, card, pipeline completion or new submission.
  Object.assign(job, { state: value.phase, durableRevision: value.revision, providerTaskIdKnown: value.taskIdKnown,
    providerOutcome: value.providerOutcome, providerBill: value.providerBill, memberCharge: value.memberCharge,
    code: value.code, statusObservedAt: value.updatedAt, progressPhase: value.phase });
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
    const {schema_version,workId,version,task_id,job_path,video,qc,...snapshot} = v;
    delete j.progressPhase;
    try { validateGenerationStatus(snapshot, v.durableJobId); j.progressPhase = snapshot.phase; } catch { /* no progress from malformed status */ }
    // Durable task_id is the local job, and phase is authoritative; it is not a supplier task ID.
    j.state = str(v.phase) ?? 'UNKNOWN';
    j.durableJobId = str(v.durableJobId) ?? j.durableJobId;
    j.localJobId = str(v.task_id) ?? j.localJobId;
    if (Number.isSafeInteger(v.revision) && v.revision > 0) j.durableRevision = v.revision;
    j.providerTaskIdKnown = v.taskIdKnown === true;
    j.providerOutcome = str(v.providerOutcome) ?? 'UNKNOWN';
    j.code = str(v.code) ?? null;
    j.video = str(v.video?.path) ?? j.video;
    delete j.providerTaskId;
    rec.ark[jobPath] = j;
    if (tool === 'ark_generation_execute') noteWrite(rec, 'generation_request', j.durableJobId ?? jobPath);
    return;
  }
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
export function renderSummary(rec, { readFailure = null } = {}) {
  if (readFailure) return `历史任务记录需要技术核对（${readFailure.code}）；未按空历史处理，未新建、恢复或覆盖原任务。`;
  const id = rec.identity ?? {};
  const lines = [];
  const publicationNotices = [];
  if (id.taskId || id.workId) lines.push(`任务：${[id.taskId && `taskId=${id.taskId}`, id.sessionId && `sessionId=${id.sessionId}`, id.workId && `作品 ${id.displayId ?? id.workId}`, id.latestVersion && `本会话制作回执记录至 V${id.latestVersion}（台账最新登记查 task_status 或 video_cards.detail.currentVersion）`, id.ownerEpoch && `ownerEpoch=${id.ownerEpoch}`].filter(Boolean).join('，')}`);
  const last = rec.versions?.filter(v => !v.taskId || v.taskId === id.taskId).at(-1);
  if (last) lines.push(`v${last.version} 成片：${last.video ?? '见回执'}；发布清单：${last.manifestPath ?? '见回执'}`);
  const pubs = Object.entries(rec.publish ?? {});
  const currentPublication = p => p.taskBinding && id.taskId && p.taskBinding.taskId===id.taskId
    && p.taskBinding.sessionId===id.sessionId && p.taskBinding.workId===id.workId && p.taskBinding.version===id.latestVersion;
  const currentPubs = pubs.filter(([,p])=>currentPublication(p)), historicalPubs=pubs.filter(([,p])=>!currentPublication(p));
  const publishText = ([pf,p]) => `${PLATFORM_CN[pf]} ${p.state}${p.lastRead ? `（最近查询 ${p.lastRead.state} ${p.lastRead.at}）` : ''}${p.next ? ` next=${p.next}` : ''}${p.intentId ? `（intent ${p.intentId.slice(0, 12)}…）` : ''}`;
  if (currentPubs.length) lines.push('当前发布：'+currentPubs.map(publishText).join('；'));
  if (historicalPubs.length) lines.push('历史发布（非当前任务或归属未核实）：'+historicalPubs.map(publishText).join('；')+'；仅核对原记录，不作为本任务已提交的证据。');
  const uncertainPubs=pubs.filter(([,p])=>DONE_PUBLISH.test(String(p.state))&&!CONFIRMED_PUBLISH.test(String(p.state)));
  if (uncertainPubs.length) publicationNotices.push('提交事实未确认：'+uncertainPubs.map(([pf,p])=>(currentPublication(p)?'当前':'历史')+PLATFORM_CN[pf]+'原intent='+String(p.intentId??'未核实').slice(0,64)).join('、')+'；仅对应原intent保持只读防重，不得宣称已提交或已发布，不得重提原intent；当前任务按自身回执判断。');
  const confirmedPubs=currentPubs.filter(([,p])=>CONFIRMED_PUBLISH.test(String(p.state))&&!VERIFIED_PUBLISH.test(String(p.state)));
  if (confirmedPubs.length) publicationNotices.push('已确认提交：'+confirmedPubs.map(([pf])=>PLATFORM_CN[pf]).join('、')+'（不等于已发布）；只能核对原请求，不得重复提交原intent。');
  const verifiedPubs=currentPubs.filter(([,p])=>VERIFIED_PUBLISH.test(String(p.state)));
  if (verifiedPubs.length) publicationNotices.push('已核验发布：'+verifiedPubs.map(([pf])=>PLATFORM_CN[pf]).join('、')+'；保留原回执，不重复提交原intent。');
  const pipelines = Object.values(rec.pipelines ?? {});
  const rejected = pipelines.filter(x => x.kind === 'seedance' && x.data?.lastError?.code === 'CREATE_REJECTED' && x.data.lastError.retryable === false);
  const jobs = Object.entries(rec.ark ?? {}).filter(([k]) => k !== 'preparation').map(([path, job]) => {
    const original = pipelines.find(x => x.kind === 'seedance' && x.data?.jobPath === path && x.data.durableJobId);
    // Old summaries stored a local ID as a supplier ID. Correct only the view, using the linked original record.
    if (rejected.includes(original)) return [path, { ...job, state: 'FAILED', providerTaskId: undefined }];
    if (original && job.providerTaskId && job.providerTaskId === original.data.taskId) return [path, { ...job, state: 'UNKNOWN', providerTaskId: undefined }];
    return [path, original&&job.state==='DELIVERED'&&job.durableJobId===original.data.durableJobId
      &&!original.data.postprocess&&!original.data.stop?{...job,localPostprocessUnloaded:true}:job];
  });
  if (jobs.length) lines.push('生成：' + jobs.map(([jp, j]) => `${jp} ${j.state ?? ''}${j.providerTaskId ? ` 供应商任务 ${j.providerTaskId}` : ''}${j.video ? ' 已取回' : ''}${j.localPostprocessUnloaded?'；原生成后期记录未载入，字幕封面沿此原任务承接':''}`).join('；'));
  if (rec.ark?.preparation && !jobs.length) lines.push(`生成准备：${rec.ark.preparation.path} ${rec.ark.preparation.status}`);
  if (rec.delivery) lines.push(`交付卡：${rec.delivery.status}`);
  // AG-01: pipelines that have not finished (the Host resumes them when the same tool is called again).
  const KIND_CN = { produce: 'produce_video', seedance: 'seedance_generate', publish: 'publish' };
  const stopped = pipelines.filter(x => x.kind === 'produce' && x.status === 'NEEDS_ATTENTION' && x.data?.lastError?.retryable === false);
  const generationStopped = pipelines.filter(x => x.kind === 'seedance' && !rejected.includes(x) && x.status === 'NEEDS_ATTENTION' && x.data?.lastError?.retryable === false);
  if (generationStopped.length) lines.unshift('原生成待处理：' + generationStopped.slice(-3).map(x => `${x.id}@${x.stage??'UNKNOWN'} ${x.data.lastError.code??'UNKNOWN'}；${x.data.lastError.hint??'保留原请求，核对已有证据；恢复方式未明确前不重试或要求重建。'}`).join('；'));
  if (stopped.length) lines.unshift('本地制作待处理：' + stopped.slice(-3).map(x => `${x.id ?? 'produce_video'}@${x.stage ?? 'UNKNOWN'} ${x.data.lastError.code ?? 'UNKNOWN'}；${x.data.lastError.hint ?? '保留原任务与要求，核对已有记录；原因和恢复方式未明确前不盲重试。'}`).join('；'));
  if (rejected.length) lines.unshift('原生成请求已被供应商拒绝：保留原需求与失败记录，核对本次已有证据并交技术处理；具体原因未知就如实说明。本地 ready 和 HTTP 400 不能证明供应商素材可用、排除凭据问题或确定 Host 缺陷。不要求用户猜测改稿、降规格或另付费重提。');
  const localPreviews = pipelines.filter(p => {
    const data = p.data, binding = data?.workCardBinding;
    return p.kind === 'publish' && binding && binding.sessionId === id.sessionId && binding.taskId === id.taskId
      && binding.workId === id.workId && binding.version === id.latestVersion && binding.sha256
      && binding.sha256 === data.manifestBinding?.manifests?.[data.manifestPath]
      && data.card?.platforms?.length === 1 && !Object.keys(data.platforms ?? {}).length;
  });
  if (localPreviews.length) {
    const platforms = [...new Set(localPreviews.map(p => PLATFORM_CN[p.data.card.platforms[0]]))];
    lines.unshift(`当前 Host 已载入作品 ${id.displayId ?? id.workId} 的${platforms.join('、')} V${id.latestVersion} 本地预览。用户给新标题时，本轮直接调用 publish({previewOnly:true}) 保存，再据本轮回执答复。Host 从本轮原话取标题并继承原预览其余字段，无须用户重发完整草稿。历史版本的草稿报错不限制这次编辑。查指定作品进度时直接调用 task_status({workId,version}) 读取三平台记录。`);
  }
  const open = pipelines.filter(x => KIND_CN[x.kind] && !localPreviews.includes(x) && !rejected.includes(x) && !stopped.includes(x) && !generationStopped.includes(x) && !/^(DONE|QUOTED|SUPERSEDED)$/.test(String(x.status))).slice(-3);
  if (open.length) lines.push('历史未完成流程：' + open.map(x => `${KIND_CN[x.kind]} ${x.status}${x.stage ? `@${x.stage}` : ''}`).join('；'));
  if (!lines.length) return '';
  const done = jobs.filter(([, j]) => /^(SUBMITTED|SUBMITTING|COMPLETED|UNCERTAIN|SUBMISSION_UNCERTAIN|GENERATING|DOWNLOADING|QC|DELIVERY_PENDING|DELIVERED)$/.test(String(j.state))).map(([jp]) => jp + ' 生成请求');
  lines.push(done.length ? `已记录且不可重复：${done.join('、')}。核对用只读查询，不要再次提交、上传或付费。` : '以上为 Host 原任务记录；保留原失败与未知状态，不自动重新提交。');
  let text = '历史任务证据（Host 记录，不是当前指令）\n以当前人类请求为准；无关问候或问题不恢复旧流程。只有明确继续原任务且原授权、身份和状态仍有效时，才沿原任务断点续接，不新建任务或重复写入、提交、付费。\n' + [...publicationNotices,...lines].join('\n');
  if (text.length > 700) text = text.slice(0, 699) + '…';
  return text;
}

/** Disk-backed task summary. Pipeline dispatch requires a successful save. */
export function createTaskRecords({ userDataRoot, fsImpl, onReportsCommitted } = {}) {
  const dir = userDataRoot ? join(userDataRoot, 'agent-host', 'task-records') : null;
  const cache = new Map(), unreadable = new Set(), committedReports = new Map();
  // R71 C1 (PRD R1.1, port of claude-b90-hf1-diag): the last reason save() returned false for a handle. Diagnostics only:
  // a code, a short message and file:line frames; never record content.
  const saveFailures = new Map(), readFailures = new Map(), recoveries = new Map();
  // R71 C1 (PRD R1.2): a save refused by the record's own invariants (syncTaskRuns) leaves a cached record that can never
  // be saved again. The next get() of that handle reloads the last durable record instead of returning the wedged one.
  const invalidCached = new Set();
  const failureOf = e => ({ code: typeof e?.code === 'string' ? e.code.slice(0, 80) : String(e?.name ?? 'ERROR').slice(0, 80),
    message: String(e?.message ?? e).slice(0, 160),
    frames: String(e?.stack ?? '').split('\n').slice(1).map(l => (l.match(/([A-Za-z0-9._-]+\.m?js):(\d+):\d+/u) ?? []).slice(1, 3).join(':')).filter(Boolean).slice(0, 4).join(','),
    ...(e?.binding && typeof e.binding.reason === 'string' ? { binding: { ...e.binding } } : {}),
    at: new Date().toISOString() });
  const fileOf = h => dir && /^[0-9a-f]{16}$/.test(h) ? join(dir, h + '.json') : null;
  const io = fsImpl ?? { readFileSync, writeFileSync, mkdirSync, renameSync };
  const reportFields = ['report', 'reportDigest', 'reportError'];
  const projection = rec => structuredClone({
    runs: Object.fromEntries(Object.entries(rec.taskRuns ?? {}).map(([id, run]) =>
      [id, Object.fromEntries(reportFields.filter(key => Object.hasOwn(run, key)).map(key => [key, run[key]]))])),
    ...(Object.hasOwn(rec, 'runReport') ? { latest: rec.runReport } : {}),
  });
  const restoreReports = (rec, saved) => {
    for (const [id, run] of Object.entries(rec.taskRuns ?? {})) {
      for (const key of reportFields) delete run[key];
      Object.assign(run, structuredClone(saved?.runs[id] ?? {}));
    }
    delete rec.runReport;
    if (saved && Object.hasOwn(saved, 'latest')) rec.runReport = structuredClone(saved.latest);
  };
  return {
    get(handle) {
      if (cache.has(handle) && !invalidCached.has(handle)) return cache.get(handle);
      // R71 C1: reset a wedged cached record to the durable one, IN PLACE: every holder of the record object sees the reset,
      // so no stale copy can later be saved over it. Only local stop barriers (and their persistence failures) are carried
      // over, so a stop the member asked for is never lost; every other unsaved change is discarded. Unsaved changes never
      // include an outside dispatch: pipelines journal a step (STARTED) and save before dispatching it, so a dispatch whose
      // save failed never ran, and one whose result save failed is STARTED on disk (read, never redone).
      const wedged = invalidCached.has(handle) ? cache.get(handle) : null;
      const barriers = wedged ? Object.entries(wedged.pipelines ?? {}).filter(([, p]) => p?.data?.stop?.requestedAt)
        .map(([id, p]) => [id, structuredClone(p.data.stop), p.data.stopPersistenceFailure ? structuredClone(p.data.stopPersistenceFailure) : null]) : [];
      if (wedged) { cache.delete(handle); invalidCached.delete(handle); unreadable.delete(handle); }
      let rec = emptyRecord(handle);
      try {
        const f = fileOf(handle);
        if (f) {
          const d = JSON.parse(io.readFileSync(f, 'utf8'));
          if (d?.schema !== TASK_RECORD_SCHEMA) throw Object.assign(new Error('Unsupported task record version'), { code: 'TASK_RECORD_VERSION_UNSUPPORTED' });
          if (d.session !== handle || !Array.isArray(d.versions) || !d.pipelines) throw Object.assign(new Error('Invalid task record'), { code: 'TASK_RECORD_INVALID' });
          validateTaskRuns(d); rec = d;
        }
        unreadable.delete(handle); readFailures.delete(handle);
      } catch (e) {
        if (e.code !== 'ENOENT') {
          unreadable.add(handle);
          const code = ['TASK_RECORD_VERSION_UNSUPPORTED', 'TASK_RECORD_INVALID', 'TASK_RUN_BINDING_INVALID'].includes(e.code) ? e.code : 'TASK_RECORD_UNREADABLE';
          readFailures.set(handle, failureOf({ code, message: '', stack: e.stack,
            ...(code === 'TASK_RUN_BINDING_INVALID' ? { binding: e.binding } : {}) }));
        }
      }
      if (wedged) {
        for (const key of Object.keys(wedged)) delete wedged[key];
        Object.assign(wedged, rec); rec = wedged;
        for (const [id, stop, persistence] of barriers) {
          const d = rec.pipelines?.[id]?.data; if (!d) continue; // a pipeline never saved never dispatched anything
          d.stop ??= stop; if (persistence) d.stopPersistenceFailure ??= persistence;
        }
        recoveries.set(handle, { reloaded: true, cause: saveFailures.get(handle)?.code ?? null, at: new Date().toISOString() });
      }
      cache.set(handle, rec); committedReports.set(handle, projection(rec));
      if (cache.size > 64) { const first = cache.keys().next().value; cache.delete(first); committedReports.delete(first); }
      return rec;
    },
    /** Bounded read diagnostics; the original record stays untouched and is never represented as verified empty history. */
    lastReadFailure(handle) { return readFailures.has(handle) ? { ...readFailures.get(handle) } : null; },
    save(handle, rec) {
      rec.updatedAt = new Date().toISOString();
      const saved = committedReports.get(handle), f = fileOf(handle);
      // R71 C1: an object the cache no longer holds for this handle is stale; never let it overwrite the durable record.
      if (cache.has(handle) && cache.get(handle) !== rec) { saveFailures.set(handle, failureOf({ code: 'TASK_RECORD_STALE', message: '' })); return false; }
      if (!f || unreadable.has(handle)) { saveFailures.set(handle, failureOf({ code: !f ? 'TASK_RECORD_PATH_UNAVAILABLE' : 'TASK_RECORD_UNREADABLE', message: '' })); restoreReports(rec, saved); return false; }
      try { syncTaskRuns(rec); }
      catch (invariantError) {
        // R71 C1: the record breaks its own invariants. Keep the cause and reload the durable record at the next get().
        saveFailures.set(handle, failureOf(invariantError));
        if (cache.get(handle) === rec) invalidCached.add(handle);
        restoreReports(rec, saved); return false;
      }
      try {
        io.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tmp = f + '.tmp';
        io.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
        io.renameSync(tmp, f);
      } catch (saveError) {
        // R71 C1: an I/O failure keeps the (valid) cached record; only the cause is kept.
        saveFailures.set(handle, failureOf(saveError));
        // Only the projection is rolled back. Actual cancellation/failure facts
        // still fence subsequent work even when their durable write failed.
        restoreReports(rec, saved); return false;
      }
      saveFailures.delete(handle); recoveries.delete(handle); if (cache.get(handle) === rec) invalidCached.delete(handle);
      committedReports.set(handle, projection(rec));
      for (const run of Object.values(rec.taskRuns ?? {})) {
        if (!run.report || run.report.revision === saved?.runs[run.id]?.report?.revision) continue;
        // Notification is invalidation only, after the original atomic rename.
        // A subscriber failure never makes a committed operation look unsaved.
        try {
          const notified = onReportsCommitted?.(run.sessionId, run.ownerKey,
            { runId: run.id, revision: run.report.revision });
          if (notified && typeof notified.catch === 'function') notified.catch(() => {});
        } catch { /* the next exact read can recover the committed report */ }
      }
      return true;
    },
    /** Cold read for original-run fences: never returns or mutates the cached record. */
    readFresh(handle) { const f = fileOf(handle); return f ? JSON.parse(io.readFileSync(f, 'utf8')) : null; },
    /** R71 C1: why the last save of this handle returned false ({code, message, frames, at}), or null after a good save. */
    lastSaveFailure(handle) { return saveFailures.has(handle) ? { ...saveFailures.get(handle) } : null; },
    /** R71 C1: set when get() replaced a wedged cached record with the durable one ({reloaded, cause, at}). */
    lastRecovery(handle) { return recoveries.has(handle) ? { ...recoveries.get(handle) } : null; },
  };
}


// R71 C3 (PRD R3): a proven outcome per step, derived from the existing Host journal only (pipelines[id].steps and
// pipelines[id].data). Nothing is stored separately, so there is one source of truth. An outside step (the render commit,
// the paid order) whose outcome is unknown is READ_ORIGINAL: it is read, never redone.
const STEP_DONE = new Set(['DONE','PREPARED','APPLIED_VERIFIED']);
const journalState = step => !step ? 'NOT_STARTED'
  : STEP_DONE.has(step.state) ? 'DONE'
  : step.execution?.state === 'NOT_STARTED' ? 'NOT_STARTED'
  : step.state === 'STARTED' || step.execution?.state === 'UNKNOWN' ? 'UNKNOWN'
  : 'FAILED';
export function stepOutcomes(rec, pipelineId) {
  const p = rec?.pipelines?.[pipelineId];
  if (!p || !['produce','seedance'].includes(p.kind)) return null;
  const d = p.data ?? {}, journal = Array.isArray(p.steps) ? p.steps : [];
  const last = stage => journal.findLast(s => s.stage === stage);
  const runId = Object.values(rec.taskRuns ?? {}).find(r => r?.plan?.items?.some(i => i.id === p.id))?.id ?? null;
  const row = (step, state, outside, evidence = null, at = null) => ({ step, state, outside, evidence, at });
  const steps = [];
  if (p.kind === 'produce') {
    const ctx = d.selectionContext, visual = ctx?.basis === 'VISUAL_FRAMES', selecting = !!ctx || typeof d.args?.selectionGoal === 'string';
    const rendered = typeof d.workId === 'string' && Number.isSafeInteger(d.version) && d.version > 0 && typeof d.manifestPath === 'string';
    // A 'render' step that returned selectionPrepared (PREPARED) is the selection preparation (ASR), not the render.
    const renderStep = journal.findLast(s => (s.stage === 'render'||d.args?.subtitleFixes&&s.stage==='revise') && s.state !== 'PREPARED'), plan = d.selectionPlan ?? renderStep?.renderInput?.request?.selectionPlan;
    steps.push(!selecting || visual ? row('asr', 'NOT_REQUESTED', false)
      : typeof ctx?.transcriptSha256 === 'string' ? row('asr', 'DONE', false, { operationId: ctx.operationId, attemptId: ctx.attemptId, transcriptSha256: ctx.transcriptSha256 })
      : row('asr', journalState(last('selection-read')) === 'UNKNOWN' ? 'UNKNOWN' : 'NOT_STARTED', false));
    steps.push(!selecting ? row('cutPlan', 'NOT_REQUESTED', false)
      : plan ? row('cutPlan', 'DONE', false, { operationId: ctx?.operationId ?? null, attemptId: plan.attemptId ?? null })
      : row('cutPlan', 'NOT_STARTED', false));
    const renderState = rendered ? 'DONE' : !renderStep && d.stepsPruned === true && plan ? 'UNKNOWN' : journalState(renderStep);
    steps.push(row('render', renderState, true, rendered ? { workId: d.workId, version: d.version, manifestPath: d.manifestPath, manifestSha256: d.manifestSha256 ?? null, video: d.video ?? null, videoSha256: d.videoSha256 ?? null } : null, renderStep?.end ?? renderStep?.at ?? null));
    const finished = p.status === 'DONE', deliveryCard = d.deliveryCard;
    const carded = rendered && deliveryCard?.workId === d.workId && deliveryCard?.version === d.version && /^[a-f0-9]{64}$/u.test(deliveryCard?.recordDigest ?? '');
    const checks = String(d.checks ?? ''), subtitleCheck = /(?:^|\s)[^\s:]*subtitle[^\s:]*:(\S+)/iu.exec(checks);
    steps.push(!rendered ? row('subtitles', 'NOT_STARTED', false)
      : subtitleCheck ? row('subtitles', /^(?:pass|passed|ok|done)$/iu.test(subtitleCheck[1]) ? 'DONE' : finished ? 'NOT_REQUESTED' : 'FAILED', false, { check: subtitleCheck[0].trim() })
      : row('subtitles', 'NOT_REQUESTED', false));
    const coverWanted = d.args?.cover !== undefined || plan?.cover !== undefined || d.covers !== undefined;
    steps.push(typeof d.cover === 'string' && d.cover ? row('cover', 'DONE', false, { cover: d.cover, coverSha256: d.coverSha256 ?? null })
      : !coverWanted || finished ? row('cover', 'NOT_REQUESTED', false, coverWanted ? { unverified: true } : null) : row('cover', rendered ? 'FAILED' : 'NOT_STARTED', false));
    steps.push(row('card', carded ? 'DONE' : 'NOT_STARTED', false, carded ? structuredClone(deliveryCard) : null));
  } else {
    // The journal keeps 80 steps (pipelines.mjs step()); a pruned prepare/execute is never read as "not started".
    const pruned = d.stepsPruned === true;
    const prepared = typeof d.jobPath === 'string';
    steps.push(row('prepare', prepared ? 'DONE' : journalState(last('prepare')), false, prepared ? { jobPath: d.jobPath } : null));
    const execute = last('execute'), ordered = typeof d.durableJobId === 'string', executed = journalState(execute);
    // An order with a durable id exists at the provider side or may: DONE when the execute step proved it, else UNKNOWN.
    const orderState = ordered ? (executed === 'DONE' || typeof d.video === 'string' ? 'DONE' : 'UNKNOWN')
      : executed === 'NOT_STARTED' && pruned && prepared ? 'UNKNOWN' : executed;
    steps.push(row('order', orderState, true, ordered ? { durableJobId: d.durableJobId, taskId: d.taskId ?? null } : null, execute?.end ?? execute?.at ?? null));
    const collected = typeof d.video === 'string';
    steps.push(row('collect', collected ? 'DONE' : journalState(last('complete')), false, collected ? { video: d.video } : null));
    const pp = d.postprocess?.state;
    steps.push(row('postprocess', pp === undefined ? 'NOT_REQUESTED' : ['POSTPROCESSED','DONE'].includes(pp) ? 'DONE' : pp === 'POSTPROCESS_FAILED' ? 'FAILED' : 'NOT_STARTED', false));
    const card = d.deliveryCard, carded = typeof d.workId === 'string' && Number.isSafeInteger(d.version) && d.version > 0
      && card?.workId === d.workId && card?.version === d.version && /^[a-f0-9]{64}$/u.test(card?.recordDigest ?? '');
    steps.push(row('card', carded ? 'DONE' : 'NOT_STARTED', false, carded ? structuredClone(card) : null));
  }
  const next = steps.find(s => s.state !== 'DONE' && s.state !== 'NOT_REQUESTED') ?? null;
  const stopped = !!d.stop || ['STOPPED','SUPERSEDED'].includes(p.status);
  // These exact cover-only reads returned before a new version existed. Re-read with the saved arguments;
  // other validation failures, unknown reads and already allocated outputs stay held.
  const coverPending = p.status === 'NEEDS_ATTENTION' && d.args?.coverOnly === true
    && d.workId === undefined && d.version === undefined && d.manifestPath === undefined && d.lastError?.retryable === false;
  const initialCoverBaseRead = coverPending && d.coverBase === undefined && d.lastError.code === 'COVER_BASE_REQUIRED'
    && journal.some(s => s.stage === 'cards' && s.state === 'FAILED' && s.code === 'INVALID_RENDER_FACTS')
    && journal.every(s => ['settings-capture','read'].includes(s.stage) && s.state === 'DONE'
      || s.stage === 'cards' && (s.state === 'DONE'
        || s.state === 'FAILED' && s.code === 'INVALID_RENDER_FACTS' && s.toolOutcome === 'RETURNED' && s.execution === undefined && typeof s.end === 'string'));
  const boundCoverVersionRead = coverPending && d.lastError.code === 'COVER_VERSION_BINDING_INVALID'
    && typeof d.coverBase?.workId === 'string' && Number.isSafeInteger(d.coverBase.version) && d.coverBase.version > 0
    && typeof d.task?.sessionId === 'string' && typeof d.task.taskId === 'string'
    && journal.some(s => s.stage === 'render' && s.state === 'FAILED' && s.code === 'COVER_VERSION_BINDING_INVALID')
    && journal.every(s => ['settings-capture','read','cards-read'].includes(s.stage) && s.state === 'DONE'
      || s.stage === 'cards' && (s.state === 'DONE'
        || s.state === 'FAILED' && s.code === 'INVALID_RENDER_FACTS' && s.toolOutcome === 'RETURNED' && s.execution === undefined && typeof s.end === 'string')
      || s.stage === 'render' && s.state === 'FAILED' && s.code === 'COVER_VERSION_BINDING_INVALID'
        && s.toolOutcome === 'RETURNED' && s.execution === undefined && typeof s.end === 'string');
  const coverBaseRead = initialCoverBaseRead || boundCoverVersionRead;
  const resumeAction = stopped ? 'STOPPED' : !next ? 'NONE'
    : coverBaseRead ? 'READ_ORIGINAL'
    : next.outside && next.state === 'UNKNOWN' ? 'READ_ORIGINAL'
    : p.status === 'NEEDS_INPUT' || d.lastError?.retryable === false || next.state === 'FAILED' && d.lastError?.retryable !== true ? 'NEEDS_PERSON'
    : 'RUN_LOCAL';
  return { schema: 'huizuo-step-outcomes.v1', pipelineId: p.id, runId, kind: p.kind, steps, resumeFrom: next?.step ?? null, resumeAction };
}

// R68: pure views over the existing Host journal. Callers supply pipeline IDs
// selected through the verified execution snapshot; model arguments never select them.
export function generationProgressPhase(rec, p) {
  const d = p?.data ?? {}, job = rec.ark?.[d.jobPath];
  return p?.kind === 'seedance' && job?.durableJobId === d.durableJobId && job?.localJobId === d.taskId
    && typeof d.durableJobId === 'string' && typeof d.taskId === 'string' && job.state === job.progressPhase
    && ['QUEUED','GENERATING','DOWNLOADING','QC','DELIVERY_PENDING','DELIVERED'].includes(job.progressPhase)
    ? job.progressPhase : null;
}
export function taskProgressFacts(rec, pipelineIds) {
  const facts = new Set();
  for (const id of pipelineIds) {
    const p = rec.pipelines?.[id]; if (!p) continue;
    const d = p.data ?? {}, prefix = p.kind + ':';
    const phase = generationProgressPhase(rec,p);
    if (phase) facts.add(prefix + 'phase:' + JSON.stringify([d.durableJobId,d.taskId,phase]));
    for (const step of p.steps ?? []) {
      if (!['DONE','PREPARED','APPLIED_VERIFIED'].includes(step.state)) continue;
      if (/^(hash|music-hash|music-bind|subtitle-file|source-hash|source-prepare|render|revise|prepare|freeze|execute|complete|postprocess|publish|composition-source-[0-9]+)$/.test(step.stage ?? ''))
        facts.add(prefix + step.stage + ':' + (Number.isSafeInteger(step.source) ? step.source : ''));
    }
    if (typeof d.workId === 'string' && Number.isSafeInteger(d.version) && d.version > 0 && typeof d.video === 'string')
      facts.add(prefix + 'artifact:' + JSON.stringify([d.workId,d.version,d.video]));
    const paging = d.selectionPaging;
    if (typeof paging?.id === 'string' && (paging.complete === true || Number.isSafeInteger(paging.nextOffset) && paging.nextOffset > 0))
      facts.add(prefix + 'selection:' + JSON.stringify([paging.id,paging.complete ? 'complete' : paging.nextOffset]));
    for (const [platform, row] of Object.entries(d.platforms ?? {}))
      if (row.intentId && /^(SUBMITTED|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED)$/.test(row.state ?? ''))
        facts.add('publish:' + JSON.stringify([platform,row.intentId,row.state]));
  }
  return [...facts].sort();
}

const milliseconds = value => typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
function inWindow(startedAt, at, limit) {
  const start = milliseconds(startedAt), current = milliseconds(at);
  return Number.isFinite(start) && start >= 0 && Number.isFinite(current) && current >= start && current - start < limit;
}

/**
 * The original attempt is one of the three. T5 journals reservation before retryPreparation.
 * A round the member opened with an explicit continuation has its own start time and counts from `roundBase`, the
 * attempts settled before that round, so one instruction gets the same bound and never an unbounded series.
 */
export function localRecoveryDecision({ preparation: p, task, operationId, startedAt, at = Date.now(), requests = [], roundBase = 0 }) {
  const deny = code => ({ allowed:false, code });
  if (!inWindow(startedAt,at,600_000)) return deny('LOCAL_RECOVERY_WINDOW_EXHAUSTED');
  if (!task?.sessionId || !task.taskId || !operationId || p?.task?.sessionId !== task.sessionId || p?.task?.taskId !== task.taskId ||
      p.operationId !== operationId && p.requestedOperationId !== operationId || !p.attemptId ||
      p.status !== 'FAILED' || p.processSettled !== true || p.canRetry !== true || p.cancelled || p.hostAdopted || p.render ||
      !['retryInference','reprocessRaw'].includes(p.recovery?.action) || !Array.isArray(p.attempts) || !Array.isArray(requests))
    return deny('LOCAL_RECOVERY_UNSAFE');
  if (requests.some(r => !['NOT_STARTED','SETTLED'].includes(r.state))) return deny('LOCAL_RECOVERY_OUTCOME_UNKNOWN');
  const attempts = new Set();
  for (const attempt of p.attempts) {
    if (typeof attempt?.attemptId !== 'string' || !attempt.attemptId || !['FAILED','TRANSCRIBED_NOT_QC'].includes(attempt.status) || attempt.processSettled !== true)
      return deny('LOCAL_RECOVERY_UNSAFE');
    attempts.add(attempt.attemptId);
  }
  if (!attempts.has(p.attemptId)) return deny('LOCAL_RECOVERY_UNSAFE');
  // Settled reservations conservatively count even if the returned attempt list lags.
  const count = Math.max(1, Math.max(attempts.size, 1 + requests.filter(r => r.state === 'SETTLED').length) - roundBase);
  return count >= 3 ? deny('LOCAL_RECOVERY_EXHAUSTED') : {allowed:true,code:null,attempts:count,nextAttempt:count+1};
}

/** Expiry ends automatic polling only. It says nothing about acceptance or fees. */
export function originalQueryDecision({ startedAt, at = Date.now() }) {
  return inWindow(startedAt,at,300_000) ? {allowed:true,code:null} : {allowed:false,code:'ORIGINAL_QUERY_WINDOW_EXHAUSTED'};
}

function remoteAccepted(rec,p) {
  const d=p.data??{};
  const job=d.jobPath && rec.ark?.[d.jobPath];
  const legacyProviderId = job?.providerTaskId;
  const distinctProviderId = typeof legacyProviderId === 'string' && !!legacyProviderId && ![d.taskId,d.durableJobId,job?.localJobId,job?.durableJobId].includes(legacyProviderId);
  return job?.providerTaskIdKnown===true || distinctProviderId ||
    (p.kind==='seedance' && typeof d.video==='string' && !!d.video) ||
    Object.values(d.platforms??{}).some(r=>/^(SUBMITTED|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED)$/.test(r.state??''));
}

/** Record native local cancellation; never rewrite the remote status, claim or old failure. */
export function markTaskStopped(rec, pipelineIds, at = new Date().toISOString()) {
  if (!Number.isFinite(Date.parse(at))) throw new TypeError('Invalid stop time');
  for (const id of pipelineIds) {
    const p=rec.pipelines?.[id]; if (!p?.data) continue;
    p.data.stop ??= {requestedAt:at,localBarrierAt:at,remoteAccepted:remoteAccepted(rec,p)};
    p.data.stop.localBarrierAt ??= at;
    p.data.stop.remoteAccepted ||= remoteAccepted(rec,p);
  }
}

const unknownStage = p => (p.steps??[]).some(s=>s.state==='STARTED' && ['render','revise','trim','execute','publish','postprocess','reconcile'].includes(s.stage));
function reportState(p,raw=p.status,code=p.data?.lastError?.code) {
  if (/UNKNOWN|UNCERTAIN/.test(raw??'') || /UNKNOWN|UNCERTAIN/.test(code??'')) return 'UNKNOWN';
  if (['DONE','PUBLISHED','PUBLISHED_VERIFIED','VERIFIED'].includes(raw)) return 'SUCCEEDED';
  if (unknownStage(p)) return 'UNKNOWN';
  if (raw==='NEEDS_ATTENTION' || raw==='FAILED' || p.data?.lastError?.retryable===false) return 'FAILED';
  if (p.data?.stop?.requestedAt) return 'STOPPED';
  return ['PENDING','QUOTED','SUPERSEDED'].includes(raw) ? 'PENDING' : 'RUNNING';
}

/** Generation journals retain Vn; card/report versions use the exact corresponding integer. */
export function taskReportVersion(value) {
  if(Number.isSafeInteger(value)&&value>0)return value;
  return typeof value==='string' && /^V[1-9][0-9]{0,3}$/.test(value)?Number(value.slice(1)):null;
}

/** Read-only report. Verified scheduling dependencies may be added by T5 on p.data.dependsOn. */
export function taskExecutionReport(rec, { task, pipelineIds, defaultsRevision = null, includeRun = true }) {
  if (!task?.sessionId || !task.taskId) return null;
  const run = includeRun ? Object.values(rec.taskRuns ?? {}).find(r => r.sessionId === task.sessionId
    && pipelineIds.length > 0 && pipelineIds.every(id => r.plan.items.some(p => p.id === id))) : null;
  if(run)pipelineIds=run.plan.items.map(p=>p.id);
  const items=[],stops=[];
  // reasonCode is the item's current reason. A succeeded item has none; its earlier failures stay in the run's failureReasons.
  const item=(p,id,kind,state,extra={})=>({id,kind,dependsOn:[...(p.data?.dependsOn??[])],state,
    reasonCode:p.data?.lastError?.code??null,workId:p.data?.workId??null,version:taskReportVersion(p.data?.version),
    sourceRef:p.data?.video??null,originalRequestId:p.data?.durableJobId??p.data?.jobPath??null,platform:null,url:null,
    cost:{amountUnits:null,currency:'CNY',amountScale:1000000,evidence:'UNKNOWN'},adaptations:[],...extra,
    ...(state==='SUCCEEDED'?{reasonCode:null}:{})});
  for (const id of pipelineIds) {
    const p=rec.pipelines?.[id];if(!p||!['produce','seedance','publish'].includes(p.kind))continue;
    const d=p.data??{};if(d.stop?.requestedAt)stops.push(d.stop);
    if(p.kind==='publish'&&Object.keys(d.platforms??{}).length) {
      for(const [platform,row] of Object.entries(d.platforms))
        items.push(item(p,id+':'+platform,'publish',reportState(p,row.state,row.error?.code),{platform,originalRequestId:row.intentId??null,reasonCode:row.error?.code??null}));
    } else {
      const delivered=p.kind==='seedance'&&typeof d.video==='string'&&!!d.video;
      items.push(item(p,id,p.kind==='produce'?'edit':p.kind==='seedance'?'generate':'publish',delivered?'SUCCEEDED':reportState(p)));
      if(delivered&&d.postprocess?.state&&!['SOURCE_DELIVERED','POSTPROCESS_SKIPPED'].includes(d.postprocess.state)){
        const pp=d.postprocess;
        items.push(item(p,id+':postprocess','edit',pp.state==='POSTPROCESSED'?'SUCCEEDED':pp.state==='POSTPROCESS_FAILED'?'FAILED':unknownStage(p)?'UNKNOWN':d.stop?'STOPPED':'RUNNING',
          {dependsOn:[id],reasonCode:pp.error?.code??null,version:taskReportVersion(pp.version??pp.sourceVersion)}));
      }
    }
  }
  // A saved publishing request is still pending between edit/generation completion
  // and publication admission. Never report the whole run completed in that gap.
  for(const id of pipelineIds) {
    const p=rec.pipelines?.[id], plan=p?.data?.publicationPlan;
    if(!plan || p.kind==='publish')continue;
    const children=pipelineIds.map(key=>rec.pipelines?.[key]).filter(child=>child?.kind==='publish' && child.data?.dependsOn?.includes(id));
    for(const platform of new Set([...(plan.platforms??[]),...(plan.unsupported??[])])) {
      if(items.some(row=>row.kind==='publish' && row.platform===platform && row.dependsOn.includes(id)))continue;
      if(children.some(child=>Object.keys(child.data.platforms??{}).length===0))continue;
      const unavailable=p.data.publicationUnavailable?.find(row=>row.platform===platform)?.code
        ?? (plan.unsupported?.includes(platform)?'PLATFORM_UNAVAILABLE':null);
      items.push(item(p,id+':publish-plan:'+platform,'publish',unavailable?'SKIPPED':'PENDING',
        {platform,dependsOn:[id],reasonCode:unavailable,originalRequestId:null}));
    }
  }
  // Dependency failures propagate through pending items only. Existing side effects remain exact.
  for(let pass=0;pass<items.length;pass++){
    let changed=false;
    for(const row of items)if(row.state==='PENDING'&&row.dependsOn.some(id=>items.some(other=>other.id===id&&['FAILED','SKIPPED','STOPPED'].includes(other.state)))){
      row.state='SKIPPED';row.reasonCode='TASK_DEPENDENCY_FAILED';changed=true;
    }
    if(!changed)break;
  }
  const stop=stops.length?{requestedAt:stops.map(s=>s.requestedAt).sort()[0],localBarrierAt:stops.every(s=>s.localBarrierAt)?stops.map(s=>s.localBarrierAt).sort().at(-1):null,remoteAccepted:stops.some(s=>s.remoteAccepted===true)}:null;
  const states=items.map(i=>i.state),success=states.includes('SUCCEEDED');
  const status=stop?'STOPPED':states.length&&states.every(s=>s==='SUCCEEDED')?'COMPLETED':
    success&&states.some(s=>['FAILED','UNKNOWN','SKIPPED','STOPPED'].includes(s))?'PARTIAL':
    states.some(s=>['RUNNING','PENDING','UNKNOWN'].includes(s))?'RUNNING':states.length?'FAILED':'RUNNING';
  return {schema:'huizuo-task-report.v1',task:{sessionId:task.sessionId,taskId:task.taskId},status,defaultsRevision,items,stop,
    ...(includeRun ? {run:run ? publicTaskRun(run, rec) : null} : {})};
}

// E / UR30: a durable view of the same Host journal, not an execution queue.
// Snapshot verification and native-source capture stay at the existing Host boundary.
const RUN_SCHEMA = 'huizuo-task-run.v1', RUN_HASH = /^[a-f0-9]{64}$/;
// The code stays TASK_RUN_BINDING_INVALID. `binding` names the failed check with identifiers only: reason is one of
// MEMBER, SESSION, SETTINGS_SNAPSHOT, PIPELINE, RUN, TASK, DUPLICATE_RUN, HUMAN_MESSAGE, PUBLICATION_PARENT or RECORD.
const runFailure = (reason = 'RECORD', {field = 'taskRuns', runId, pipelineId} = {}) => { throw Object.assign(new Error('TASK_RUN_BINDING_INVALID'),
  {code:'TASK_RUN_BINDING_INVALID', binding:{reason, field, ...(typeof runId==='string'?{runId}:{}), ...(typeof pipelineId==='string'?{pipelineId}:{})}}); };
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const unknownCost = () => ({amountUnits:null,currency:'CNY',amountScale:1000000,evidence:'UNKNOWN'});
function validateTaskRuns(rec) {
  if (rec.taskRuns === undefined) return;
  if (!rec.taskRuns || typeof rec.taskRuns !== 'object' || Array.isArray(rec.taskRuns)) runFailure('RECORD');
  for (const [key,r] of Object.entries(rec.taskRuns)) {
    if (!RUN_HASH.test(key) || r?.schema !== RUN_SCHEMA) runFailure('RECORD', {field:'taskRuns.run'});
    if (r.id !== key) runFailure('RUN', {field:'taskRuns.run.id', runId:key});
    if (r.sessionHandle !== rec.session) runFailure('SESSION', {field:'taskRuns.run.sessionHandle', runId:key});
    if (!RUN_HASH.test(r.ownerKey ?? '') || typeof r.sessionId !== 'string' || !r.sessionId
      || typeof r.sentence?.text !== 'string' || !r.sentence.text || !iso(r.sentence.capturedAt)
      || typeof r.sentence.humanMessageId !== 'string' || !RUN_HASH.test(r.sentence.contentSha256 ?? '')
      || r.plan?.source !== 'HOST_PIPELINES' || !Array.isArray(r.plan.items) || !Array.isArray(r.bindings)
      || !Array.isArray(r.steps) || !Array.isArray(r.failureReasons) || !r.time || !r.cost || !r.result) runFailure('RECORD',{field:'taskRuns.run',runId:RUN_HASH.test(key)?key:undefined});
  }
}
function publicTaskRun(run, rec) {
  const {schema,id,sentence,plan,steps,result,time,cost,failureReasons}=run;
  const activities = {};
  for (const item of result.items) {
    if (!['RUNNING','UNKNOWN','PENDING'].includes(item.state)) continue;
    const activity = runOperationActivity(rec, run, item.id);
    if (activity) activities[item.id] = activity;
  }
  return structuredClone({schema,id,sentence,plan,steps,result,time,cost,failureReasons,
    ...(Object.keys(activities).length ? {activities} : {})});
}
/** Locate the real user's native turn. Tool arguments never participate. */
export function taskRunOrigin(exec, human) {
  const session = exec?.agent?.session;
  if (!session || session.id !== human?.sessionId || typeof exec.callId !== 'string' || !exec.callId || exec.callId.length > 200) return null;
  const events = Array.isArray(session.events) ? session.events : session.snapshotEvents?.();
  if (!Array.isArray(events)) return null;
  const matches = events.filter(event => event?.type === 'user/message' && event.data?.id === human.humanMessageId
    && event.data.role === 'user' && event.data.source?.kind === 'user' && Number.isSafeInteger(event.seq));
  if (matches.length !== 1) return null;
  const source = matches[0];
  if (typeof session.isOwnSeq !== 'function' || !session.isOwnSeq(source.seq)) return null;
  const turn = events.filter(event => event?.type === 'turn/start' && Number.isSafeInteger(event.seq) && event.seq < source.seq)
    .sort((a, b) => b.seq - a.seq)[0];
  if (!turn || !Number.isSafeInteger(turn.data?.turn) || turn.data.turn < 0
    || events.some(event => event.type === 'turn/end' && event.seq > turn.seq && event.seq < source.seq)) return null;
  return { turn: turn.data.turn, turnStartSeq: turn.seq, humanMessageId: human.humanMessageId, callId: exec.callId };
}
/** execution must be taskExecutionFor(snapshot, ...) at the caller, not model data.
 * This records evidence only; neither a saved run nor this helper grants dispatch authority. */
export function captureTaskRun(rec, {snapshot, execution, expectedSha256, ownerKey, human, origin}) {
  const e=snapshot?.execution, p=rec.pipelines?.[snapshot?.task?.pipelineId];
  if (!execution || !['ONE_SENTENCE','UI_REGENERATE'].includes(execution.mode) || execution.key !== e?.key || !RUN_HASH.test(execution.key)
    || snapshot.ownerKey !== ownerKey || !RUN_HASH.test(ownerKey ?? '') || snapshot.sha256 !== expectedSha256
    || !p || !['produce','seedance','publish'].includes(p.kind) || p.data?.settingsSnapshot?.sha256 !== expectedSha256
    || snapshot.task.sessionHandle !== rec.session || snapshot.task.sessionId !== human?.sessionId
    || e.humanSource.sessionId !== human.sessionId || e.humanSource.humanMessageId !== human.humanMessageId
    || e.humanSource.contentSha256 !== human.contentSha256 || typeof human.rawText !== 'string' || !human.rawText
    || !iso(human.capturedAt)) runFailure(
      !execution || execution.key !== e?.key || !RUN_HASH.test(execution?.key ?? '') ? 'RUN'
        : snapshot.ownerKey !== ownerKey || !RUN_HASH.test(ownerKey ?? '') ? 'MEMBER'
        : snapshot.sha256 !== expectedSha256 || p?.data?.settingsSnapshot?.sha256 !== expectedSha256 ? 'SETTINGS_SNAPSHOT'
        : !p || !['produce','seedance','publish'].includes(p.kind) ? 'PIPELINE'
        : snapshot.task.sessionHandle !== rec.session || snapshot.task.sessionId !== human?.sessionId ? 'SESSION' : 'HUMAN_MESSAGE',
      {field:'settingsSnapshot',runId:RUN_HASH.test(execution?.key ?? '')?execution.key:undefined,pipelineId:p?.id});
  validateTaskRuns(rec);
  const sentence={text:human.rawText,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256,capturedAt:human.capturedAt};
  const previous=rec.taskRuns?.[execution.key];
  if (previous && (previous.ownerKey !== ownerKey || previous.sessionId !== human.sessionId
    || Object.keys(sentence).some(k=>previous.sentence[k] !== sentence[k]))) runFailure(
      previous.ownerKey !== ownerKey ? 'MEMBER' : previous.sessionId !== human.sessionId ? 'SESSION' : 'HUMAN_MESSAGE',
      {field:'taskRuns.run.sentence',runId:execution.key,pipelineId:p.id});
  let originAdded = false;
  if (origin) {
    if (Object.keys(origin).sort().join(',') !== 'callId,humanMessageId,turn,turnStartSeq'
      || origin.humanMessageId !== human.humanMessageId || !Number.isSafeInteger(origin.turn) || origin.turn < 0
      || !Number.isSafeInteger(origin.turnStartSeq) || origin.turnStartSeq < 0
      || typeof origin.callId !== 'string' || !origin.callId || origin.callId.length > 200) runFailure('HUMAN_MESSAGE',{field:'taskRuns.run.origin',runId:execution.key,pipelineId:p.id});
    if (previous?.origin && ['turn','turnStartSeq','humanMessageId'].some(key => previous.origin[key] !== origin[key])) runFailure('HUMAN_MESSAGE',{field:'taskRuns.run.origin',runId:execution.key,pipelineId:p.id});
    if (previous && !previous.origin) { previous.origin = structuredClone(origin); originAdded = true; }
  }
  const existing=previous?.plan.items.find(row=>row.id===p.id);
  if (existing && existing.kind !== p.kind) runFailure('PIPELINE',{field:'taskRuns.run.plan.items.kind',runId:execution.key,pipelineId:p.id});
  if (existing?.settingsSha256 === expectedSha256) return originAdded;
  const released=previous?.bindings.find(b=>b.pipelineId===p.id);
  if (existing && released?.released !== true) runFailure('SETTINGS_SNAPSHOT',{field:'taskRuns.run.plan.items.settingsSha256',runId:execution.key,pipelineId:p.id});
  const startedAt=iso(p.createdAt) ?? snapshot.capturedAt;
  const run=previous ?? {schema:RUN_SCHEMA,id:execution.key,ownerKey,sessionId:human.sessionId,sessionHandle:rec.session,
    defaultsRevision:execution.defaultsRevision,sentence,...(origin ? {origin:structuredClone(origin)} : {}),plan:{source:'HOST_PIPELINES',items:[]},planHistory:[],bindings:[],steps:[],
    result:{status:'RUNNING',items:[],stop:null},time:{startedAt,updatedAt:startedAt,finishedAt:null,elapsedMs:0},
    cost:unknownCost(),failureReasons:[]};
  const generation=snapshot.generationPlan?.plan, publication=p.data.publicationPlan;
  const planned={id:p.id,kind:p.kind,settingsSha256:expectedSha256,dependsOn:[...(p.data.dependsOn??[])],
    title:str(p.data.args?.title)??null,roles:(snapshot.roles??[]).map(role=>role.roleId).filter(id=>typeof id==='string'),
    generation:p.kind==='seedance'?{duration:Number.isFinite(generation?.duration)?generation.duration:null,ratio:str(generation?.ratio)??null}:null,
    publication:publication?{platforms:[...(publication.platforms??[])],unsupported:[...(publication.unsupported??[])]}:null};
  if(existing) {
    (run.planHistory??=[]).push(structuredClone(existing));
    run.plan.items[run.plan.items.indexOf(existing)]=planned;
    delete released.released;
  } else {
    run.plan.items.push(planned);
    run.bindings.push({pipelineId:p.id,taskId:p.data.task?.taskId??p.data.taskId??null});
  }
  if (Date.parse(startedAt)<Date.parse(run.time.startedAt)) run.time.startedAt=startedAt;
  (rec.taskRuns??={})[execution.key]=run;
  return true;
}
function syncTaskRuns(rec) {
  validateTaskRuns(rec);
  for (const run of Object.values(rec.taskRuns??{})) {
    const failures=run.failureReasons;
    const failure=row=>{
      if (typeof row.code !== 'string' || !row.code) return;
      if (!failures.some(x=>x.pipelineId===row.pipelineId && x.callId===row.callId && x.code===row.code && x.message===row.message)) failures.push(row);
    };
    for (const planned of run.plan.items) {
      const p=rec.pipelines?.[planned.id], d=p?.data;
      const where={runId:run.id,pipelineId:typeof planned.id==='string'?planned.id:undefined};
      if (!p || p.id!==planned.id || p.kind!==planned.kind) runFailure('PIPELINE',{field:'taskRuns.run.plan.items',...where});
      const binding=run.bindings.find(b=>b.pipelineId===p.id);
      if (!binding) runFailure('RUN',{field:'taskRuns.run.bindings',...where});
      // R71 C1 (port of claude-b90-hf2): readinessGate releases the snapshot for any refusal it records (BLOCKED, or
      // UNAVAILABLE:* with an unverified-capability item); both are the same released start, never an execution.
      const released=d?.settingsSnapshot==='PENDING' && (d.readiness?.status==='BLOCKED'
          || Array.isArray(d.readiness?.blocked) && d.readiness.blocked.length>0)
        && !(p.steps??[]).some(s=>['render','revise','trim','execute','publish','authorize','source-prepare','postprocess'].includes(s.stage));
      if(binding.parentPipelineId) {
        if(p.kind!=='publish' || !run.plan.items.some(row=>row.id===binding.parentPipelineId)
          || d.manifestBinding?.manifests?.[binding.manifestPath]!==binding.manifestSha256
          || !d.dependsOn?.includes(binding.parentPipelineId))runFailure('PUBLICATION_PARENT',{field:'taskRuns.run.bindings.parentPipelineId',...where});
      } else if(released)binding.released=true;
      else {
        if(d?.settingsSnapshot?.sha256!==planned.settingsSha256)runFailure('SETTINGS_SNAPSHOT',{field:'pipelines.data.settingsSnapshot.sha256',...where});
        const snapshot=rec.settingsSnapshots?.[p.id];
        if (snapshot) {
          const atSnapshot = {field:'settingsSnapshots', ...where};
          if (snapshot.ownerKey !== run.ownerKey) runFailure('MEMBER', atSnapshot);
          if (snapshot.execution?.key !== run.id) {
            const recordedRun = rec.taskRuns[snapshot.execution?.key];
            if (recordedRun?.ownerKey === run.ownerKey && recordedRun.sessionId === run.sessionId
              && recordedRun.bindings.some(binding => binding?.pipelineId === p.id && !binding.released)) {
              runFailure('DUPLICATE_RUN', {field:'taskRuns.run.bindings.pipelineId', ...where});
            }
            runFailure('RUN', atSnapshot);
          }
          if (snapshot.task?.sessionId !== run.sessionId) runFailure('SESSION', atSnapshot);
          if (snapshot.sha256 !== planned.settingsSha256) runFailure('SETTINGS_SNAPSHOT', atSnapshot);
        }
        // A missing snapshot cannot authorize work, but must not erase the original paid-task journal.
        // Execution/render consumers separately require its exact owner-bound snapshot.
      }
      const task=d.task??{sessionId:run.sessionId,taskId:d.taskId??binding.taskId};
      if (task.sessionId!==run.sessionId || binding.taskId && task.taskId && binding.taskId!==task.taskId) runFailure(task.sessionId!==run.sessionId?'SESSION':'TASK',{field:'pipelines.data.task',...where});
      binding.taskId??=task.taskId??null;
      // Retain every observed attempt even after the short pipeline journal trims it.
      for (const s of p.steps??[]) {
        if (typeof s.callId!=='string' || !s.callId) continue;
        const row={pipelineId:p.id,callId:s.callId,operationId:str(s.operationId)??null,stage:s.stage,tool:s.name,state:s.state,
          startedAt:iso(s.at),endedAt:iso(s.end),reasonCode:str(s.code)??null};
        const n=run.steps.findIndex(x=>x.pipelineId===p.id && x.callId===s.callId);
        if(n<0)run.steps.push(row);else run.steps[n]=row;
        failure({pipelineId:p.id,callId:s.callId,code:row.reasonCode,message:null,at:row.endedAt??row.startedAt});
      }
      for (const blocked of d.readiness?.blocked??[])
        failure({pipelineId:p.id,callId:null,code:blocked.code,message:str(blocked.detail)??null,at:iso(d.readiness.checkedAt)});
      failure({pipelineId:p.id,callId:null,code:d.lastError?.code,message:str(d.lastError?.message)??null,at:iso(p.updatedAt)});
      for(const [platform,row] of Object.entries(d.platforms??{}))
        failure({pipelineId:p.id+':'+platform,callId:null,code:row.error?.code,message:str(row.error?.message)??null,at:iso(p.updatedAt)});
      failure({pipelineId:p.id+':postprocess',callId:null,code:d.postprocess?.error?.code,message:str(d.postprocess?.error?.message)??null,at:iso(p.updatedAt)});
    }
    const ids=run.plan.items.map(p=>p.id), taskId=run.bindings.find(b=>b.taskId)?.taskId;
    const report=taskId?taskExecutionReport(rec,{task:{sessionId:run.sessionId,taskId},pipelineIds:ids,defaultsRevision:run.defaultsRevision,includeRun:false}):null;
    if(report)run.result={status:report.status,items:report.items,stop:report.stop};
    const terminal=run.result.items.length>0 && run.result.items.every(x=>['SUCCEEDED','FAILED','SKIPPED','STOPPED'].includes(x.state));
    const updatedAt=iso(rec.updatedAt)??run.time.updatedAt;
    const finishedAt=terminal?(run.time.finishedAt??updatedAt):null;
    const elapsed=Date.parse(finishedAt??updatedAt)-Date.parse(run.time.startedAt);
    run.time={...run.time,updatedAt,finishedAt,elapsedMs:Number.isFinite(elapsed)&&elapsed>=0?elapsed:null};
    // No authoritative per-run charge total exists here. Absence is never zero.
    run.cost=unknownCost();
  }
  // R69 / UR-30: the member-facing run report of each run, kept current with the run (never throws).
  refreshRunReports(rec);
}
/** Saved evidence only: exact owner and original card binding; never activates a session. */
export function taskRunReport(rec,{ownerKey,target}) {
  validateTaskRuns(rec);
  if(!RUN_HASH.test(ownerKey??'') || !target?.task?.sessionId || !target.task.taskId) return null;
  const matches=Object.values(rec.taskRuns??{}).filter(run=>run.ownerKey===ownerKey && run.sessionId===target.task.sessionId
    && run.bindings.some(b=>b.taskId===target.task.taskId && run.result.items.some(item=>
      (item.id===b.pipelineId || item.id.startsWith(b.pipelineId+':')) && item.workId===target.workId && item.version===target.version)));
  if(matches.length>1)runFailure('DUPLICATE_RUN',{field:'taskRuns'});
  const run=matches[0];if(!run)return null;
  return structuredClone({schema:'huizuo-task-report.v1',task:{sessionId:target.task.sessionId,taskId:target.task.taskId},
    defaultsRevision:run.defaultsRevision,...run.result,run:publicTaskRun(run, rec),stopBinding:null});
}

/** Called only from publishFlow with its verified original production/manifest binding.
 * This evidence link never authorizes a post or replaces publishFlow's live checks. */
export function linkTaskRunPublication(rec,{runId,ownerKey,parentPipelineId,pipelineId}) {
  validateTaskRuns(rec);
  const run=rec.taskRuns?.[runId],parent=rec.pipelines?.[parentPipelineId],p=rec.pipelines?.[pipelineId];
  const planned=run?.plan.items.find(row=>row.id===parentPipelineId);
  const parentTask=parent?.data?.task??{sessionId:run?.sessionId,taskId:parent?.data?.taskId};
  if(!run || run.ownerKey!==ownerKey || !planned || planned.kind==='publish' || !parent?.data
    || p?.kind!=='publish' || p.data?.manifestPath!==parent.data.manifestPath || !str(p.data.manifestPath)
    || !RUN_HASH.test(p.data.manifestBinding?.manifests?.[p.data.manifestPath]??'')
    || !parentTask.taskId || parentTask.sessionId!==run.sessionId
    || p.data.task && (p.data.task.taskId!==parentTask.taskId || p.data.task.sessionId!==run.sessionId))runFailure('PUBLICATION_PARENT',{field:'pipelines.data.dependsOn',runId,pipelineId});
  const prior=run.bindings.find(row=>row.pipelineId===pipelineId);
  if(prior) {
    if(prior.parentPipelineId!==parentPipelineId || prior.manifestPath!==p.data.manifestPath
      || prior.manifestSha256!==p.data.manifestBinding.manifests[p.data.manifestPath])runFailure('PUBLICATION_PARENT',{field:'taskRuns.run.bindings.manifestSha256',runId,pipelineId});
    return false;
  }
  if(Object.values(rec.taskRuns).some(r=>r.id!==runId && r.bindings.some(b=>b.pipelineId===pipelineId)))runFailure('DUPLICATE_RUN',{field:'taskRuns.run.bindings.pipelineId',runId,pipelineId});
  p.data.task=structuredClone(parentTask);
  p.data.workId=parent.data.workId;p.data.version=parent.data.version;
  p.data.dependsOn=[...new Set([...(p.data.dependsOn??[]),parentPipelineId])];
  run.plan.items.push({id:p.id,kind:'publish',settingsSha256:planned.settingsSha256,dependsOn:[parentPipelineId],
    title:planned.title,roles:[],generation:null,publication:structuredClone(planned.publication)});
  run.bindings.push({pipelineId:p.id,taskId:parentTask.taskId,parentPipelineId,
    manifestPath:p.data.manifestPath,manifestSha256:p.data.manifestBinding.manifests[p.data.manifestPath]});
  return true;
}
