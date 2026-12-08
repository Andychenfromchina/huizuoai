/**
 * R69 / UR-30: the run report (R69-REPORT-CONTRACT.md v1.1, §2–§4a).
 *
 * One report per one-sentence run, keyed by R68's runId. The Host builds it from the run record, chat C's paid-path
 * facts (CostJob, plan.adaptations) and chat A's reasons; the UI validates the same closed shape and renders it.
 *
 * Owner rules: no money anywhere in the report (O12-A: no amount, price, currency, estimate or balance); no
 * authorization field (UR-12, UR-16: no confirmation, approval, budget, limit, rights or consent); internal error
 * codes never enter it (UR-24: a step carries chat A's Reason, the codes go to logs).
 *
 * No imports from hot R68 files: T1 maps R68's run record into `facts` (see buildRunReport) at the merge.
 */
import { REASONS, NEXT_ACTION_KINDS, REQUEST_REF_REASONS, REQUEST_REF_RE } from './member-reasons.mjs';

export const RUN_REPORT_SCHEMA = 'huizuo-run-report.v1';

const ID = /^[A-Za-z0-9._:-]{1,200}$/u;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;
const HTTPS = /^https:\/\/[^\s<>"'`]{1,2040}$/u;
export const RUN_STATES = Object.freeze(['RUNNING', 'STOPPING', 'DONE', 'PARTIAL', 'FAILED', 'STOPPED']);
export const FINAL_RUN_STATES = Object.freeze(['DONE', 'PARTIAL', 'FAILED', 'STOPPED']);
export const STEP_KINDS = Object.freeze(['ingest', 'asr', 'edit', 'generate', 'postprocess', 'publish', 'other']);
export const STEP_STATES = Object.freeze(['PENDING', 'RUNNING', 'DONE', 'FAILED', 'SKIPPED', 'STOPPED', 'UNKNOWN']);
export const STEP_STATES_WITH_REASON = Object.freeze(['FAILED', 'SKIPPED', 'STOPPED', 'UNKNOWN']);
export const JOB_STATUSES = Object.freeze(['QUEUED', 'SUBMITTED', 'COMPLETED', 'NOT_CHARGED', 'UNKNOWN']);
/** A job whose provider task ID is held (§3.4): set exactly in these states. */
const HELD = Object.freeze(['SUBMITTED', 'COMPLETED']);
/** A job whose outcome is still open (§3.4). An unknown outcome is UNKNOWN, never "not charged". */
const OPEN = Object.freeze(['SUBMITTED', 'UNKNOWN']);
export const POST_PLATFORMS = Object.freeze(['douyin', 'kuaishou', 'wechat_channels']);
export const POST_STATES = Object.freeze(['PUBLISHING', 'PUBLISHED', 'PUBLISHED_VERIFIED', 'FAILED', 'UNKNOWN']);
/** §3.6–3.7: these keys never exist anywhere in a report, whatever the nesting (O12-A, UR-12, UR-16). */
export const FORBIDDEN_KEYS = Object.freeze(['amountUnits', 'currency', 'scale', 'estimate', 'actual', 'price', 'balance',
  'confirmation', 'budget', 'costLimit', 'maxAmountUnits', 'rights', 'consent']);
/** §3.7 (UR-12, UR-16): any key that looks like an authorization field, the pattern chat B's G-REPORT judge applies. */
export const AUTHORIZATION_KEY = /confirm|approv|budget|limit|rights|consent/iu;
const LIMITS = Object.freeze({ sentence: 2000, plan: 64, results: 16, jobs: 32, filled: 64, title: 500, label: 100,
  value: 500, why: 500, text: 1000, model: 200, spec: 200, display: 100, retries: 100, resubmissions: 2 });

class RunReportError extends Error {
  constructor(path, rule) { super(`RUN_REPORT_INVALID: ${path}: ${rule}`); this.code = 'RUN_REPORT_INVALID'; this.path = path; }
}
const fail = (path, rule) => { throw new RunReportError(path, rule); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
function keys(value, path, required, optional = []) {
  if (!plain(value)) fail(path, 'not an object');
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) fail(`${path}.${key}`, 'unknown key');
  for (const key of required) if (!Object.hasOwn(value, key)) fail(`${path}.${key}`, 'missing');
}
const text = (value, path, max, min = 1) => {
  if (typeof value !== 'string' || value.length < min || value.length > max) fail(path, `text of ${min}–${max} chars`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail(path, 'control character');
};
const id = (value, path) => { if (typeof value !== 'string' || !ID.test(value)) fail(path, 'ID shape [A-Za-z0-9._:-]{1,200}'); };
const iso = (value, path, nullable = false) => {
  if (nullable && value === null) return;
  if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) fail(path, 'ISO time');
};
const int = (value, path, min, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(path, `integer ${min}–${max}`);
};
const oneOf = (value, list, path) => { if (!list.includes(value)) fail(path, `one of ${list.join('|')}`); };
const bool = (value, path) => { if (typeof value !== 'boolean') fail(path, 'boolean'); };
const list = (value, path, min, max) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(path, `list of ${min}–${max}`);
  return value;
};

function noForbiddenKeys(value, path) {
  if (Array.isArray(value)) { value.forEach((item, i) => noForbiddenKeys(item, `${path}[${i}]`)); return; }
  if (value === null || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.includes(key) || AUTHORIZATION_KEY.test(key)) fail(`${path}.${key}`, 'no money or authorization field (O12-A, UR-12, UR-16)');
    noForbiddenKeys(item, `${path}.${key}`);
  }
}

function reason(value, path) {
  keys(value, path, ['reasonId', 'text', 'nextAction', 'nextActionKind'], ['requestRef']);
  if (typeof value.reasonId !== 'string' || !Object.hasOwn(REASONS, value.reasonId)) fail(`${path}.reasonId`, 'one of chat A\'s reasons');
  const known = REASONS[value.reasonId];
  // UR-24: the member text is chat A's, word for word; a code or a hand-written message never reaches the card.
  if (value.text !== known.text || value.nextAction !== known.nextAction) fail(path, 'text and nextAction are chat A\'s');
  oneOf(value.nextActionKind, NEXT_ACTION_KINDS, `${path}.nextActionKind`);
  if (value.nextActionKind !== known.nextActionKind) fail(`${path}.nextActionKind`, 'chat A\'s kind');
  if (Object.hasOwn(value, 'requestRef')) {
    if (!REQUEST_REF_REASONS.includes(value.reasonId)) fail(`${path}.requestRef`, `only on ${REQUEST_REF_REASONS.join(' or ')}`);
    if (typeof value.requestRef !== 'string' || !REQUEST_REF_RE.test(value.requestRef)) fail(`${path}.requestRef`, 'ID shape');
  }
}

function result(value, path) {
  if (plain(value) && value.kind === 'work_version') {
    keys(value, path, ['kind', 'workId', 'displayId', 'version', 'title', 'regenerable']);
    id(value.workId, `${path}.workId`);
    text(value.displayId, `${path}.displayId`, LIMITS.display);
    int(value.version, `${path}.version`, 1);
    text(value.title, `${path}.title`, LIMITS.title);
    bool(value.regenerable, `${path}.regenerable`);
    return;
  }
  if (plain(value) && value.kind === 'post') {
    keys(value, path, ['kind', 'platform', 'state', 'url', 'undo']);
    oneOf(value.platform, POST_PLATFORMS, `${path}.platform`);
    oneOf(value.state, POST_STATES, `${path}.state`);
    if (value.url !== null && (typeof value.url !== 'string' || !HTTPS.test(value.url))) fail(`${path}.url`, 'https link or null');
    keys(value.undo, `${path}.undo`, ['available', 'release']);
    // Posting undo is R70 (hide / delete). R69 never offers it; the slot is only reserved.
    if (value.undo.available !== false || value.undo.release !== 'R70') fail(`${path}.undo`, '{ available: false, release: "R70" } in R69');
    return;
  }
  fail(`${path}.kind`, 'work_version or post');
}

function costJob(value, path) {
  keys(value, path, ['jobId', 'stepId', 'provider', 'model', 'spec', 'requestRef', 'providerTaskId', 'usage', 'status',
    'originalChecked', 'resubmissions']);
  id(value.jobId, `${path}.jobId`);
  id(value.stepId, `${path}.stepId`);
  id(value.provider, `${path}.provider`);
  text(value.model, `${path}.model`, LIMITS.model);
  text(value.spec, `${path}.spec`, LIMITS.spec);
  id(value.requestRef, `${path}.requestRef`);
  oneOf(value.status, JOB_STATUSES, `${path}.status`);
  if (HELD.includes(value.status)) id(value.providerTaskId, `${path}.providerTaskId`);
  else if (value.providerTaskId !== null) fail(`${path}.providerTaskId`, 'set exactly when SUBMITTED or COMPLETED');
  if (value.usage !== null) {
    if (value.status !== 'COMPLETED') fail(`${path}.usage`, 'only when COMPLETED');
    keys(value.usage, `${path}.usage`, ['completionTokens', 'totalTokens']);
    int(value.usage.completionTokens, `${path}.usage.completionTokens`, 0);
    int(value.usage.totalTokens, `${path}.usage.totalTokens`, 0);
  }
  bool(value.originalChecked, `${path}.originalChecked`);
  int(value.resubmissions, `${path}.resubmissions`, 0, LIMITS.resubmissions);
  // UR-02: a resubmission is made only after the original was looked up.
  if (value.resubmissions > 0 && value.originalChecked !== true) fail(`${path}.originalChecked`, 'checked before any resubmission');
}

function filled(value, path) {
  keys(value, path, ['defaults', 'adaptations']);
  list(value.defaults, `${path}.defaults`, 0, LIMITS.filled).forEach((item, i) => {
    const at = `${path}.defaults[${i}]`;
    keys(item, at, ['field', 'label', 'value', 'source']);
    id(item.field, `${at}.field`);
    text(item.label, `${at}.label`, LIMITS.label);
    text(item.value, `${at}.value`, LIMITS.value);
    oneOf(item.source, ['SETUP', 'BUILT_IN'], `${at}.source`);
  });
  list(value.adaptations, `${path}.adaptations`, 0, LIMITS.filled).forEach((item, i) => {
    const at = `${path}.adaptations[${i}]`;
    keys(item, at, ['field', 'label', 'from', 'to', 'rule', 'why'], ['omitted']);
    id(item.field, `${at}.field`);
    text(item.label, `${at}.label`, LIMITS.label);
    text(item.from, `${at}.from`, LIMITS.value);
    oneOf(item.rule, ['UR-15', 'UR-10'], `${at}.rule`);
    text(item.why, `${at}.why`, LIMITS.why);
    // v1.1 (E, owner Q3): an omission has `omitted: true` and `to: null`; otherwise `omitted` is absent.
    if (Object.hasOwn(item, 'omitted')) {
      if (item.omitted !== true) fail(`${at}.omitted`, 'true or absent');
      if (item.to !== null) fail(`${at}.to`, 'null for an omitted file');
    } else text(item.to, `${at}.to`, LIMITS.value);
  });
}

/** The run state the steps and the stop facts give (§3.3). */
function deriveState(steps, stopRequested, stopFinished) {
  const live = steps.some(step => step.state === 'PENDING' || step.state === 'RUNNING');
  if (stopFinished) {
    if (live) fail('state', 'STOPPED while a step is still pending or running');
    return 'STOPPED';
  }
  if (stopRequested) return 'STOPPING';
  if (live) return 'RUNNING';
  if (steps.every(step => step.state === 'DONE')) return 'DONE';
  if (steps.every(step => step.results.length === 0)) return 'FAILED';
  return 'PARTIAL';
}
/** finishedAt: final states only; the latest step finishedAt, else updatedAt (§2). */
function deriveFinishedAt(state, steps, updatedAt) {
  if (!FINAL_RUN_STATES.includes(state)) return null;
  let latest = null;
  for (const step of steps) if (step.finishedAt !== null && (latest === null || Date.parse(step.finishedAt) > Date.parse(latest))) latest = step.finishedAt;
  return latest ?? updatedAt;
}
const deriveTotal = jobs => ({ jobs: jobs.length, openJobs: jobs.filter(job => OPEN.includes(job.status)).length });
const deriveActions = (state, jobs) => ({ stop: { available: state === 'RUNNING' }, account: { available: jobs.length > 0 } });

/** Everything except the derived fields (state, finishedAt, cost.total, actions). */
function validateBody(value) {
  noForbiddenKeys(value, 'report');
  if (value.schema_version !== RUN_REPORT_SCHEMA) fail('schema_version', RUN_REPORT_SCHEMA);
  id(value.runId, 'runId');
  if (value.parentRunId !== null) id(value.parentRunId, 'parentRunId');
  if (value.parentRunId === value.runId) fail('parentRunId', 'another run');
  int(value.revision, 'revision', 1);
  iso(value.startedAt, 'startedAt');
  iso(value.updatedAt, 'updatedAt');
  if (Date.parse(value.updatedAt) < Date.parse(value.startedAt)) fail('updatedAt', 'not before startedAt');

  keys(value.request, 'request', ['sentence', 'plan']);
  text(value.request.sentence, 'request.sentence', LIMITS.sentence);
  const plan = list(value.request.plan, 'request.plan', 1, LIMITS.plan);
  const stepIds = new Set();
  plan.forEach((entry, i) => {
    const at = `request.plan[${i}]`;
    keys(entry, at, ['stepId', 'kind', 'title']);
    id(entry.stepId, `${at}.stepId`);
    if (stepIds.has(entry.stepId)) fail(`${at}.stepId`, 'unique');
    stepIds.add(entry.stepId);
    oneOf(entry.kind, STEP_KINDS, `${at}.kind`);
    text(entry.title, `${at}.title`, LIMITS.title);
  });

  const steps = list(value.steps, 'steps', plan.length, plan.length);
  steps.forEach((step, i) => {
    const at = `steps[${i}]`;
    keys(step, at, ['stepId', 'kind', 'title', 'state', 'startedAt', 'finishedAt', 'autoRetries', 'paidJobIds', 'results', 'reason'], ['activity']);
    if (step.activity !== undefined) {
      const x = step.activity, path = at + '.activity';
      keys(x, path, ['stage','callId','operationId','phase','waitCode','checkpoint']);
      for (const key of ['stage','callId','operationId']) id(x[key], path + '.' + key);
      if (x.phase !== null) oneOf(x.phase, ['RENDERING','VERIFYING_OUTPUT'], path + '.phase');
      if (x.waitCode !== null && !/^[A-Z][A-Z0-9_]{0,95}$/.test(x.waitCode)) fail(path + '.waitCode', 'reason code');
      if (x.checkpoint !== null) {
        keys(x.checkpoint, path + '.checkpoint', ['stage','callId','at']);
        id(x.checkpoint.stage, path + '.checkpoint.stage');
        id(x.checkpoint.callId, path + '.checkpoint.callId');
        iso(x.checkpoint.at, path + '.checkpoint.at');
      }
    }
    // §3.2: one step per plan entry, same order, same stepId, kind and title.
    if (step.stepId !== plan[i].stepId || step.kind !== plan[i].kind || step.title !== plan[i].title) fail(at, 'matches request.plan in order');
    oneOf(step.state, STEP_STATES, `${at}.state`);
    iso(step.startedAt, `${at}.startedAt`, true);
    iso(step.finishedAt, `${at}.finishedAt`, true);
    if (step.state === 'DONE' && step.finishedAt === null) fail(`${at}.finishedAt`, 'set when DONE');
    if ((step.state === 'PENDING' || step.state === 'RUNNING') && step.finishedAt !== null) fail(`${at}.finishedAt`, 'null while pending or running');
    int(step.autoRetries, `${at}.autoRetries`, 0, LIMITS.retries);
    const paid = list(step.paidJobIds, `${at}.paidJobIds`, 0, LIMITS.jobs);
    paid.forEach((jobId, j) => id(jobId, `${at}.paidJobIds[${j}]`));
    if (new Set(paid).size !== paid.length) fail(`${at}.paidJobIds`, 'unique');
    list(step.results, `${at}.results`, 0, LIMITS.results).forEach((item, j) => result(item, `${at}.results[${j}]`));
    if (STEP_STATES_WITH_REASON.includes(step.state)) {
      if (step.reason === null) fail(`${at}.reason`, `required when ${step.state}`);
      reason(step.reason, `${at}.reason`);
    } else if (step.reason !== null) fail(`${at}.reason`, `null when ${step.state}`);
  });
  return steps;
}

function validateJobs(jobs, steps, path) {
  const byId = new Map();
  jobs.forEach((job, i) => {
    costJob(job, `${path}[${i}]`);
    if (byId.has(job.jobId)) fail(`${path}[${i}].jobId`, 'unique');
    byId.set(job.jobId, job);
  });
  const stepIds = new Set(steps.map(step => step.stepId));
  const listed = new Set();
  for (const [i, step] of steps.entries()) for (const jobId of step.paidJobIds) {
    const job = byId.get(jobId);
    if (!job) fail(`steps[${i}].paidJobIds`, `${jobId} is not in the paid jobs`);
    if (job.stepId !== step.stepId) fail(`steps[${i}].paidJobIds`, `${jobId} belongs to another step`);
    listed.add(jobId);
  }
  jobs.forEach((job, i) => {
    if (!stepIds.has(job.stepId)) fail(`${path}[${i}].stepId`, 'an existing step');
    if (!listed.has(job.jobId)) fail(`${path}[${i}]`, 'listed in its step\'s paidJobIds');
  });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Validate a run report against §2–§3. Returns the value unchanged, or throws RUN_REPORT_INVALID naming the path.
 * Besides the closed shape, it refuses a report whose state, finishedAt, cost.total or actions differ from what the
 * steps derive (§3.1). The stop facts are not in the report: STOPPING is accepted as asked, STOPPED only when no
 * step is still pending or running.
 */
export function validateRunReport(value) {
  keys(value, 'report', ['schema_version', 'runId', 'parentRunId', 'revision', 'state', 'startedAt', 'updatedAt', 'finishedAt',
    'request', 'steps', 'cost', 'filled', 'actions']);
  const steps = validateBody(value);
  oneOf(value.state, RUN_STATES, 'state');
  keys(value.cost, 'cost', ['jobs', 'total']);
  const jobs = list(value.cost.jobs, 'cost.jobs', 0, LIMITS.jobs);
  validateJobs(jobs, steps, 'cost.jobs');
  keys(value.cost.total, 'cost.total', ['jobs', 'openJobs']);
  if (!same(value.cost.total, deriveTotal(jobs))) fail('cost.total', 'counts the paid jobs and the open ones');
  filled(value.filled, 'filled');
  keys(value.actions, 'actions', ['stop', 'account']);
  keys(value.actions.stop, 'actions.stop', ['available']);
  keys(value.actions.account, 'actions.account', ['available']);

  const expected = value.state === 'STOPPING' ? 'STOPPING'
    : deriveState(steps, value.state === 'STOPPED', value.state === 'STOPPED');
  if (value.state !== expected) fail('state', `the steps give ${expected}`);
  if (value.state === 'STOPPED' && steps.some(step => step.state === 'PENDING' || step.state === 'RUNNING')) fail('state', 'STOPPED with live steps');
  iso(value.finishedAt, 'finishedAt', true);
  if (value.finishedAt !== deriveFinishedAt(value.state, steps, value.updatedAt)) fail('finishedAt', 'final states only: the latest step finishedAt, else updatedAt');
  if (!same(value.actions, deriveActions(value.state, jobs))) fail('actions', 'stop only while RUNNING; account when the run has a paid job');
  return value;
}

/**
 * Build the report from the run facts (§4a). `facts` is the report without state, finishedAt, cost and actions, plus
 * `costJobs` (CostJob[]: the generation statuses' `cost` blocks with the step's stepId), `stopRequested` and
 * `stopFinished`. It derives the four fields and returns a valid report; it never computes an amount.
 */
export function buildRunReport(facts) {
  keys(facts, 'facts', ['schema_version', 'runId', 'parentRunId', 'revision', 'startedAt', 'updatedAt', 'request', 'steps',
    'filled', 'costJobs', 'stopRequested', 'stopFinished']);
  bool(facts.stopRequested, 'facts.stopRequested');
  bool(facts.stopFinished, 'facts.stopFinished');
  const steps = list(facts.steps, 'facts.steps', 1, LIMITS.plan);
  for (const [i, step] of steps.entries()) {
    if (!plain(step)) fail(`facts.steps[${i}]`, 'not an object');
    list(step.results, `facts.steps[${i}].results`, 0, LIMITS.results);
  }
  const jobs = list(facts.costJobs, 'facts.costJobs', 0, LIMITS.jobs);
  const state = deriveState(steps, facts.stopRequested, facts.stopFinished);
  const report = {
    schema_version: facts.schema_version,
    runId: facts.runId,
    parentRunId: facts.parentRunId,
    revision: facts.revision,
    state,
    startedAt: facts.startedAt,
    updatedAt: facts.updatedAt,
    finishedAt: deriveFinishedAt(state, steps, facts.updatedAt),
    request: facts.request,
    steps,
    cost: { jobs, total: deriveTotal(jobs) },
    filled: facts.filled,
    actions: deriveActions(state, jobs),
  };
  return validateRunReport(report);
}
