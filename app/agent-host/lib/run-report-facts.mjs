/**
 * R69 / UR-30 (R69-REPORT-CONTRACT.md §4a): the facts of one run report, mapped from R68's run record.
 *
 * This is the only R68-specific code of the report. It reads the run (`rec.taskRuns[runId]`, kept current by
 * task-record.mjs syncTaskRuns), the pipelines it names, chat C's CostJob (the generation status `cost` block the Host
 * keeps as `p.data.costJob`) and the plan's adaptations (the preparation receipt `plan.adaptations`, kept as
 * `p.data.preparationAdaptations`, and the size fits in `p.data.planAdaptations`). It never reads a provider, never
 * computes an amount and never writes the record.
 *
 * Member text comes only from chat A's catalog. UNKNOWN uses the existing outcome reason before code-family
 * classification, so an unresolved step only offers an original-result query, never regeneration. The saved
 * reasonCode stays untouched. An adaptation's `why` is adaptationWhy(reasons); internal codes never reach the report.
 */
import { buildRunReport, RUN_REPORT_SCHEMA, POST_PLATFORMS } from './run-report.mjs';
import { reasonFor, adaptationWhy } from './member-reasons.mjs';

// Live execution evidence is process-local; a cold record never inherits it after a crash.
const liveRuns = new WeakSet();
export function setRunReportActive(run, active) {
  if (!run) return;
  if (active) liveRuns.add(run); else liveRuns.delete(run);
}
const ID = /^[A-Za-z0-9._:-]{1,200}$/u;
const STATE = Object.freeze({ SUCCEEDED: 'DONE', FAILED: 'FAILED', SKIPPED: 'SKIPPED', STOPPED: 'STOPPED', RUNNING: 'RUNNING',
  PENDING: 'PENDING', UNKNOWN: 'UNKNOWN' });
const LIVE = Object.freeze(['PENDING', 'RUNNING']);
const POST_STATE = Object.freeze({ DONE: 'PUBLISHED', FAILED: 'FAILED', RUNNING: 'PUBLISHING', PENDING: 'PUBLISHING', UNKNOWN: 'UNKNOWN' });
const PLATFORM_NAMES = Object.freeze({ douyin: '抖音', kuaishou: '快手', wechat_channels: '视频号', xiaohongshu: '小红书', bilibili: '哔哩哔哩' });
const ADAPTATION_LABELS = Object.freeze({ duration: '时长', model: '模型', prompt: '画面描述', 'cover.title': '封面标题',
  'presentation.modelSubtitles': '字幕', 'presentation.titleCards': '标题卡', references: '参考素材', request: '提交内容',
  roles: '角色', dialogue: '台词', settingsSnapshot: '任务设置', selectionGoal: '选段要求', sources: '素材' });
/** A step without a recorded code still needs a member reason (the contract requires one for these states). */
const DEFAULT_CODE = Object.freeze({ STOPPED: 'TASK_STOPPED', SKIPPED: 'TASK_DEPENDENCY_FAILED', UNKNOWN: 'OUTCOME_UNKNOWN', FAILED: null });

const str = (value, max) => typeof value === 'string' && value.trim() ? value.slice(0, max) : null;
const iso = value => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const later = (a, b) => (a === null ? b : b === null ? a : Date.parse(a) >= Date.parse(b) ? a : b);
const earlier = (a, b) => (a === null ? b : b === null ? a : Date.parse(a) <= Date.parse(b) ? a : b);
const safeId = (value, fallback) => (typeof value === 'string' && ID.test(value) ? value : fallback);

function stepKind(item) {
  if (item.id.endsWith(':postprocess')) return 'postprocess';
  return ['edit', 'generate', 'publish'].includes(item.kind) ? item.kind : 'other';
}
function stepTitle(kind, item, planned) {
  const title = str(planned?.title, 100);
  if (kind === 'generate') {
    const seconds = planned?.generation?.duration;
    return (Number.isFinite(seconds) && seconds > 0 ? `生成${seconds}秒视频` : '生成视频') + (title ? `「${title}」` : '');
  }
  if (kind === 'postprocess') return '加字幕和封面';
  if (kind === 'edit') return '剪辑视频' + (title ? `「${title}」` : '');
  if (kind === 'publish') return item.platform ? `发布到${PLATFORM_NAMES[item.platform] ?? item.platform}` : '发布';
  return '其他步骤';
}
function adaptation(record, rule) {
  if (!record || typeof record !== 'object') return null;
  const subject = typeof record.subject === 'string' && record.subject ? record.subject : 'plan';
  const field = safeId(subject.replace(/[^A-Za-z0-9._:-]/gu, '_').slice(0, 200), 'plan');
  const label = ADAPTATION_LABELS[subject] ?? (subject.startsWith('character:') ? '角色形象'
    : subject.startsWith('reference') ? '参考图片' : '计划调整');
  const from = str(record.from === undefined || record.from === null ? null : String(record.from), 500) ?? '原请求';
  const out = { field, label, from, to: null, rule, why: adaptationWhy(record.reasons).slice(0, 500) };
  if (record.omitted === true) return { ...out, omitted: true };
  return { ...out, to: str(record.to === undefined || record.to === null ? null : String(record.to), 500) ?? '已移除' };
}

/**
 * The facts of one run for buildRunReport (contract §4a), or null when the run has nothing to report yet.
 * `rec` is the session's task record; `run` is one of its taskRuns; `revision` is the report revision to stamp.
 */
export function runReportFacts(rec, run, { revision = 1, log } = {}) {
  if (!run || typeof run !== 'object' || typeof run.id !== 'string' || !ID.test(run.id)) return null;
  const pipelines = rec?.pipelines ?? {};
  const planned = new Map((run.plan?.items ?? []).map(item => [item.id, item]));
  const items = Array.isArray(run.result?.items) && run.result.items.length ? run.result.items
    : (run.plan?.items ?? []).map(item => ({ id: item.id, kind: item.kind === 'produce' ? 'edit' : item.kind === 'seedance' ? 'generate' : item.kind,
      state: 'PENDING', reasonCode: null, workId: null, version: null, platform: null, url: null }));
  if (!items.length) return null;
  const stepsByPipeline = new Map();
  for (const row of Array.isArray(run.steps) ? run.steps : []) {
    const list = stepsByPipeline.get(row.pipelineId) ?? [];
    list.push(row); stepsByPipeline.set(row.pipelineId, list);
  }
  const updatedAt = later(iso(run.time?.startedAt), iso(run.time?.updatedAt)) ?? new Date().toISOString();
  const startedAt = iso(run.time?.startedAt) ?? updatedAt;
  const plan = [], steps = [], costJobs = [], adaptations = [], seenJobs = new Set(), seenAdaptations = new Set(), usedIds = new Set();
  for (const [index, item] of items.slice(0, 64).entries()) {
    const pipelineId = Object.keys(pipelines).find(id => item.id === id || item.id.startsWith(id + ':')) ?? item.id;
    const p = pipelines[pipelineId], data = p?.data ?? {};
    const kind = stepKind(item);
    let stepId = safeId(item.id, `step-${index + 1}`);
    if (usedIds.has(stepId)) stepId = `step-${index + 1}`;
    usedIds.add(stepId);
    const title = stepTitle(kind, item, planned.get(pipelineId)).slice(0, 500);
    const executing = liveRuns.has(run) && (stepsByPipeline.get(pipelineId) ?? []).some(row => row.state === 'STARTED' && !row.endedAt)
      && !/UNKNOWN|UNCERTAIN/.test(p?.status ?? '') && !/UNKNOWN|UNCERTAIN/.test(data.lastError?.code ?? '');
    const state = executing && item.state === 'UNKNOWN' ? 'RUNNING' : STATE[item.state] ?? 'UNKNOWN';
    let first = null, last = null;
    for (const row of stepsByPipeline.get(pipelineId) ?? []) { first = earlier(first, iso(row.startedAt)); last = later(last, iso(row.endedAt)); }
    const final = !LIVE.includes(state);
    const finishedAt = final ? (last ?? updatedAt) : null;
    const results = [];
    if (kind === 'publish') {
      if (POST_PLATFORMS.includes(item.platform) && POST_STATE[state])
        results.push({ kind: 'post', platform: item.platform, state: POST_STATE[state],
          url: typeof item.url === 'string' && /^https:\/\/[^\s<>"'`]{1,2040}$/u.test(item.url) ? item.url : null,
          undo: { available: false, release: 'R70' } });
    } else if (state === 'DONE' && typeof item.workId === 'string' && ID.test(item.workId) && Number.isSafeInteger(item.version) && item.version > 0) {
      // Only the original paid source version can offer a new UI-owned run; postprocessing never does.
      results.push({ kind: 'work_version', workId: item.workId,
        displayId: str(data.displayId ?? (rec?.identity?.workId === item.workId ? rec.identity.displayId : null), 100) ?? item.workId.slice(0, 100), version: item.version,
        title: str(planned.get(pipelineId)?.title ?? data.args?.title ?? data.args?.topic, 500) ?? '视频作品',
        regenerable:kind==='generate'&&typeof data.durableJobId==='string'&&!!rec?.settingsSnapshots?.[pipelineId]
          &&item.workId===(data.sourceOutput?.workId??data.workId)&&item.version===Number(String(data.sourceOutput?.version??data.version).replace(/^V/,'')) });
    }
    const paidJobIds = [];
    const job = kind === 'generate' ? data.costJob : null;
    if (job && typeof job === 'object' && typeof job.jobId === 'string' && ID.test(job.jobId) && !seenJobs.has(job.jobId)) {
      seenJobs.add(job.jobId); paidJobIds.push(job.jobId);
      costJobs.push({ jobId: job.jobId, stepId, provider: job.provider, model: job.model, spec: job.spec, requestRef: job.requestRef,
        providerTaskId: job.providerTaskId, usage: job.usage, status: job.status, originalChecked: job.originalChecked,
        resubmissions: job.resubmissions });
    }
    let reason = null;
    if (['FAILED', 'SKIPPED', 'STOPPED', 'UNKNOWN'].includes(state)) {
      const code = state === 'UNKNOWN' ? DEFAULT_CODE.UNKNOWN
        : typeof item.reasonCode === 'string' && item.reasonCode ? item.reasonCode : DEFAULT_CODE[state];
      const r = reasonFor(code, { ...(log ? { log } : {}), requestRef: typeof item.originalRequestId === 'string' ? item.originalRequestId : undefined });
      reason = { ...r };
    }
    const autoRetries = kind === 'postprocess' && Number.isSafeInteger(data.postprocess?.attempt) ? Math.max(0, Math.min(100, data.postprocess.attempt - 1)) : 0;
    plan.push({ stepId, kind, title });
    steps.push({ stepId, kind, title, state, startedAt: first ?? (state === 'PENDING' ? null : startedAt), finishedAt, autoRetries,
      paidJobIds, results, reason });
    if (kind !== 'publish' && kind !== 'postprocess' && p) {
      for (const [list, rule] of [[data.preparationAdaptations, 'UR-15'], [data.planAdaptations, 'UR-10']]) {
        for (const record of Array.isArray(list) ? list : []) {
          const row = adaptation(record, record?.kind === 'size' ? 'UR-10' : rule);
          const key = row && JSON.stringify(row);
          if (row && !seenAdaptations.has(key) && adaptations.length < 64) { seenAdaptations.add(key); adaptations.push(row); }
        }
      }
    }
  }
  const stop = run.result?.stop ?? null;
  const stopRequested = !!stop?.requestedAt;
  const stopFinished = stopRequested && !!iso(run.stopCompletion?.finishedAt) && !steps.some(step => LIVE.includes(step.state));
  return {
    schema_version: RUN_REPORT_SCHEMA, runId: run.id, parentRunId: typeof run.parentRunId === 'string' && ID.test(run.parentRunId) ? run.parentRunId : null,
    revision, startedAt, updatedAt: later(startedAt, updatedAt),
    request: { sentence: String(run.sentence?.text ?? '').slice(0, 2000) || '（未记录原句）', plan },
    steps, filled: { defaults: [], adaptations }, costJobs: costJobs.slice(0, 32), stopRequested, stopFinished,
  };
}

/**
 * Keep one report per run current on the run itself (`run.report`, its `revision` only goes up) and the latest run's
 * report at `rec.runReport` (chat B's harness reads it there when no Remote read is wired). Never throws: a report that
 * cannot be built leaves the previous one and records the code in `run.reportError`.
 */
export function refreshRunReports(rec, { log } = {}) {
  let latest = null;
  for (const run of Object.values(rec?.taskRuns ?? {})) {
    try {
      const previous = run.report && typeof run.report === 'object' ? run.report : null;
      const facts = runReportFacts(rec, run, { revision: previous?.revision ?? 1, log });
      if (!facts) continue;
      const { revision: _r, updatedAt: _u, ...comparable } = facts;
      const digest = JSON.stringify(comparable);
      if (!previous || run.reportDigest !== digest) {
        facts.revision = previous ? previous.revision + 1 : 1;
        run.report = buildRunReport(facts);
        run.reportDigest = digest;
      }
      delete run.reportError;
    } catch (error) {
      run.reportError = typeof error?.code === 'string' ? error.code.slice(0, 100) : 'RUN_REPORT_INVALID';
    }
    if (run.report && (!latest || Date.parse(run.report.startedAt) >= Date.parse(latest.startedAt))) latest = run.report;
  }
  if (latest) rec.runReport = latest;
}

/** The report of one run the given owner holds, or null (read-only; never builds or writes). */
export function readRunReport(rec, { runId, ownerKey, sessionId }) {
  const run = rec?.taskRuns?.[runId];
  if (!run || run.ownerKey !== ownerKey || (sessionId !== undefined && run.sessionId !== sessionId)) return null;
  return run.report ? structuredClone(run.report) : null;
}
