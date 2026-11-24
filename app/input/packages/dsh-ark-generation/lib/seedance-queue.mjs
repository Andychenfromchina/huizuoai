// The Seedance submit state machine (chat C, FOLLOWUP-C-9; PRD SD-06 / SD-11).
//
// One table, in the Host, over the existing SQLite ledger rows (ark_submissions): no second store, no new
// framework, no new timer. durable-generation.mjs keeps its claim / lease / CAS / cancel semantics and calls this
// module for four things only:
//   1. TRANSITIONS: which persisted phase may follow which. Every write that changes a phase is checked here and
//      journaled in the same transaction, before the action it enables (SUBMITTING before the only POST, and so on).
//      A SQLite trigger built from the same table refuses any other writer's illegal move.
//   2. lifecycleState(): the public state vocabulary of the brief, derived from the persisted facts.
//   3. OCCUPIES_SQL: the one capacity predicate. Only SUBMITTING / SUBMITTED / POLLING / COLLECTING occupy, plus a
//      sent-but-unknown job until its deadline. Terminal and finished jobs never do.
//   4. queueDiagnosis(): why a QUEUED job has not been sent, as a closed predicate (QUEUE_BLOCKED:<predicate>).
//
// Persisted phase (sd_phase)        public state           occupies capacity
//   ark_preparations only           PREPARED               no
//   NEEDS_CONFIRMATION              PREPARED               no
//   QUEUED                          QUEUED                 no      (CONFIRMED is journaled at enqueue)
//   SUBMITTING                      SUBMITTING             yes
//   GENERATING, never polled        SUBMITTED              yes
//   GENERATING, polled              POLLING                yes
//   DOWNLOADING, QC                 COLLECTING             yes
//   DELIVERY_PENDING                DOWNLOADED             no      (provider work finished; card registration)
//   DELIVERED                       DELIVERED              no      terminal
//   CANCELLED                       CANCELLED              no      terminal
//   FAILED, nothing created         FAILED_NOT_SENT        no      terminal (local refusal or provider rejected the Create)
//   FAILED / QC_FAILED, task known  FAILED                 no      terminal
//   SUBMISSION_UNCERTAIN            UNKNOWN_AFTER_SEND     yes, until its deadline
//   COLLECTION_STOPPED              STOPPED                only while the provider result is unknown, until the deadline
//   COLLECTION_DEADLINE_REACHED     COLLECTION_DEADLINE_REACHED  no
//
// Not-sent is only ever proven by the trusted transport (classifyCreateOutcome); a query miss proves nothing.

// Ordinary jobs retain one Create; only a persisted UNKNOWN can be retried explicitly.
export const SINGLE_SUBMISSION_RETRY = Object.freeze({max_paid_submissions:1,automatic_post_retry:false,poll_get_retry:true,reuse_successful_task:true});
export function isSingleSubmissionRetry(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(SINGLE_SUBMISSION_RETRY).length &&
    Object.entries(SINGLE_SUBMISSION_RETRY).every(([key, expected]) => Object.hasOwn(value,key) && value[key] === expected);
}

export const STATE_MACHINE_SCHEMA = 'huizuo-seedance-lifecycle.v1';
export const PUBLIC_STATES = Object.freeze(['PREPARED', 'CONFIRMED', 'QUEUED', 'SUBMITTING', 'SUBMITTED', 'POLLING', 'COLLECTING',
  'DOWNLOADED', 'DELIVERED', 'CANCELLED', 'FAILED_NOT_SENT', 'FAILED', 'UNKNOWN_AFTER_SEND', 'STOPPED', 'COLLECTION_DEADLINE_REACHED']);
export const TERMINAL_PHASES = Object.freeze(['DELIVERED', 'FAILED', 'QC_FAILED', 'CANCELLED']);
/** A QUEUED job older than this while capacity is free must be sent or carry a visible reason. */
export const QUEUE_WATCHDOG_MS = 120_000;
/** The absolute collection deadline from the first send intent (plan: 24 h; then COLLECTION_DEADLINE_REACHED / UNKNOWN). */
export const COLLECTION_DEADLINE_MS = 24 * 3600_000;
const JOURNAL_MAX = 64;

const ACTIVE = ['GENERATING', 'DOWNLOADING', 'QC', 'DELIVERY_PENDING'];
const STOPPABLE = ['SUBMITTING', 'SUBMISSION_UNCERTAIN', ...ACTIVE];
/** Persisted phase → phases that may follow it. '' is a row that is not yet enrolled (insert or legacy adoption). */
export const TRANSITIONS = Object.freeze(Object.fromEntries(Object.entries({
  '': ['QUEUED', 'NEEDS_CONFIRMATION', 'GENERATING'],
  NEEDS_CONFIRMATION: ['QUEUED', 'CANCELLED'],
  QUEUED: ['QUEUED', 'SUBMITTING', 'NEEDS_CONFIRMATION', 'CANCELLED'],
  // After a crash or a suspend: back to QUEUED only while nothing was sent; otherwise UNKNOWN_AFTER_SEND.
  SUBMITTING: ['SUBMITTING', 'QUEUED', 'NEEDS_CONFIRMATION', 'GENERATING', 'FAILED', 'SUBMISSION_UNCERTAIN', 'CANCELLED', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED'],
  // A late outcome of the same in-flight request may still land (taskId, a proven not-sent, a rejection).
  SUBMISSION_UNCERTAIN: ['SUBMISSION_UNCERTAIN', 'GENERATING', 'QUEUED', 'NEEDS_CONFIRMATION', 'FAILED', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED'],
  GENERATING: ['GENERATING', 'DOWNLOADING', 'FAILED', 'CANCELLED', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED'],
  DOWNLOADING: ['DOWNLOADING', 'QC', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED'],
  QC: ['QC', 'DELIVERY_PENDING', 'QC_FAILED', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED'],
  DELIVERY_PENDING: ['DELIVERY_PENDING', 'DELIVERED', 'COLLECTION_STOPPED', 'COLLECTION_DEADLINE_REACHED'],
  // Explicit human resume, or the late outcome of a request that was in flight when collection was stopped.
  // (a provider rejection of that in-flight request lands as FAILED, a proven not-sent as CANCELLED)
  COLLECTION_STOPPED: ['COLLECTION_STOPPED', 'CANCELLED', 'FAILED', ...STOPPABLE.filter(p => p !== 'SUBMITTING')],
  COLLECTION_DEADLINE_REACHED: ['COLLECTION_DEADLINE_REACHED', ...STOPPABLE.filter(p => p !== 'SUBMITTING')],
  DELIVERED: [], FAILED: [], QC_FAILED: [], CANCELLED: [],
}).map(([k, v]) => [k, Object.freeze([...new Set(v)])])));

export class LifecycleError extends Error {
  constructor(code, from, to) { super(code); this.code = code; this.status = 409; this.detail = { code, field: 'phase', from, to, retryable: false }; }
}
export function assertTransition(from, to) {
  const allowed = TRANSITIONS[from ?? ''];
  if (!allowed || !allowed.includes(to)) throw new LifecycleError('DURABLE_TRANSITION_INVALID', from ?? null, to);
}
/** The same table as a SQLite trigger: no writer, old or new, can move a phase outside it. */
export function transitionTriggerSql() {
  const pairs = Object.entries(TRANSITIONS).filter(([from]) => from).flatMap(([from, tos]) => tos.map(to => `'${from}>${to}'`));
  return `DROP TRIGGER IF EXISTS ark_lifecycle_transition;
    CREATE TRIGGER ark_lifecycle_transition BEFORE UPDATE OF sd_phase ON ark_submissions
    WHEN OLD.sd_id IS NOT NULL AND OLD.sd_phase IS NOT NULL AND NEW.sd_phase IS NOT OLD.sd_phase
      AND (OLD.sd_phase || '>' || NEW.sd_phase) NOT IN (${pairs.join(',')})
    BEGIN SELECT RAISE(ABORT,'DURABLE_TRANSITION_INVALID'); END;`;
}

/** The brief's public state for one ledger row (or a preparation step when no row exists). */
export function lifecycleState(row) {
  switch (row?.sd_phase) {
    case 'NEEDS_CONFIRMATION': return 'PREPARED';
    case 'QUEUED': return 'QUEUED';
    case 'SUBMITTING': return 'SUBMITTING';
    case 'GENERATING': return (row.sd_attempt ?? 0) > 0 ? 'POLLING' : 'SUBMITTED';
    case 'DOWNLOADING': case 'QC': return 'COLLECTING';
    case 'DELIVERY_PENDING': return 'DOWNLOADED';
    case 'DELIVERED': return 'DELIVERED';
    case 'CANCELLED': return 'CANCELLED';
    case 'FAILED': return row.task_id === null && ['NOT_SENT', 'REJECTED'].includes(row.sd_send_fact) ? 'FAILED_NOT_SENT' : 'FAILED';
    case 'QC_FAILED': return 'FAILED';
    case 'SUBMISSION_UNCERTAIN': return 'UNKNOWN_AFTER_SEND';
    case 'COLLECTION_STOPPED': return 'STOPPED';
    case 'COLLECTION_DEADLINE_REACHED': return 'COLLECTION_DEADLINE_REACHED';
    default: return null;
  }
}
export function preparationState(step) {
  return { CANCELLED: 'CANCELLED', REFERENCE_DURATION_REJECTED: 'FAILED_NOT_SENT' }[step] ?? 'PREPARED';
}
/** When an unknown (sent, no result) job stops holding capacity: its stored deadline, else 24 h after the first send
 *  intent, else (rows from before the deadline existed) 24 h after the row was created. Never forever. */
export const deadlineOf = row => {
  if (Number.isSafeInteger(row?.sd_deadline)) return row.sd_deadline;
  const start = Number.isSafeInteger(row?.sd_first_intent) ? row.sd_first_intent : Date.parse(row?.created_at ?? '');
  return Number.isFinite(start) ? start + COLLECTION_DEADLINE_MS : null;
};

/**
 * The capacity predicate (named parameter :now). A row occupies when it is being sent or the provider is working on
 * it for us; a sent row whose outcome is unknown (UNKNOWN_AFTER_SEND, or a stopped collection whose provider result is
 * still unknown) occupies until its deadline. Finished, cancelled, failed, delivered and deadline-reached rows never do.
 */
export const OCCUPIES_SQL = `(sd_id IS NOT NULL AND (
  sd_phase IN ('SUBMITTING','GENERATING','DOWNLOADING','QC')
  OR (sd_phase IN ('SUBMISSION_UNCERTAIN','COLLECTION_STOPPED') AND sd_send_fact IN ('DISPATCH_INTENT','UNKNOWN','ACCEPTED')
      AND sd_provider_outcome='UNKNOWN' AND COALESCE(sd_deadline, sd_first_intent + ${COLLECTION_DEADLINE_MS},
        CAST((julianday(created_at) - 2440587.5) * 86400000 AS INTEGER) + ${COLLECTION_DEADLINE_MS}, 0) > :now)))`;
export function occupies(row, now) {
  if (!row?.sd_id) return false;
  if (['SUBMITTING', 'GENERATING', 'DOWNLOADING', 'QC'].includes(row.sd_phase)) return true;
  return ['SUBMISSION_UNCERTAIN', 'COLLECTION_STOPPED'].includes(row.sd_phase) && ['DISPATCH_INTENT', 'UNKNOWN', 'ACCEPTED'].includes(row.sd_send_fact)
    && row.sd_provider_outcome === 'UNKNOWN' && (deadlineOf(row) ?? 0) > now;
}
/** Rows the admission dispatcher can send (a normal task-intent request whose retry time has come), FIFO by rowid. */
// Match the scoped legacy quarantine: historical Create evidence cannot be a
// dispatchable FIFO head, even while a live lease or immutable archive blocks migration.
export const DISPATCHABLE_SQL = `sd_phase='QUEUED' AND sd_send_fact='NOT_SENT' AND task_id IS NULL AND sd_provider_outcome='UNKNOWN'
  AND sd_request_intent IS NOT NULL AND COALESCE(sd_next_at,0)<=:now
  AND COALESCE(http_status,0)<>429 AND COALESCE(outcome_code,'')<>'CREATE_RATE_LIMITED'
  AND COALESCE(CASE WHEN json_valid(sd_error) THEN json_extract(sd_error,'$.code') END,'')<>'CREATE_RATE_LIMITED'
  AND COALESCE(CASE WHEN json_valid(sd_queue) THEN json_extract(sd_queue,'$.reason') END,'')<>'RETRY_BACKOFF:429'
  AND COALESCE(CASE WHEN json_valid(sd_queue) THEN json_extract(sd_queue,'$.predicate') END,'')<>'QUEUE_BLOCKED:RETRY_BACKOFF:429'`;

/** Append one transition to the row's journal (bounded; oldest entries are dropped first). */
export function journalAppend(previous, entry) {
  let list = [];
  try { list = previous ? JSON.parse(previous) : []; } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  list.push(entry);
  return JSON.stringify(list.slice(-JOURNAL_MAX));
}
export function journalEntry(oldRow, values, { revision, at }) {
  const next = { ...oldRow, ...values };
  return { rev: revision, at, from: lifecycleState(oldRow), to: lifecycleState(next), phase: [oldRow.sd_phase ?? null, next.sd_phase ?? null],
    sendFact: next.sd_send_fact ?? null, code: values.outcome_code ?? (values.sd_queue !== undefined ? queueCode(values.sd_queue) : null) };
}
const queueCode = q => { try { const v = q === null ? null : JSON.parse(q); return v?.blocked ? 'QUEUE_BLOCKED' : v ? 'QUEUE_WAIT' : 'QUEUE_CLEARED'; } catch { return null; } };
/** A phase or send-fact change is a transition and is journaled; lease renewals and media progress are not. */
export const isTransition = (oldRow, values) => (values.sd_phase !== undefined && values.sd_phase !== oldRow.sd_phase)
  || (values.sd_send_fact !== undefined && values.sd_send_fact !== oldRow.sd_send_fact) || values.sd_queue !== undefined
  || (oldRow.sd_id !== null && lifecycleState(oldRow) !== lifecycleState({ ...oldRow, ...values })); // e.g. SUBMITTED → POLLING on the first poll

/**
 * Why a QUEUED row has not been sent. Pure read over the same table with the same predicates claim() uses.
 * Reasons (closed set):
 *   CAPACITY_FULL                  occupants >= capacity (waiting is correct; the card shows position and holders)
 *   FIFO_AHEAD                     an earlier dispatchable job goes first
 *   RETRY_BACKOFF                  the last dispatch attempt failed before any send; next try at nextAt
 *   NOT_DISPATCHABLE_NO_REQUEST    an old paid-approval row: no task-intent request, the admission dispatcher never sends it
 *   DISPATCH_PENDING               head of the queue with capacity free: the next tick sends it
 */
export function queueDiagnosis(db, scope, jobId, { capacity, now }) {
  const r = db.prepare('SELECT rowid AS rid,* FROM ark_submissions WHERE sd_id=?').get(jobId);
  if (!r || r.sd_phase !== 'QUEUED') return null;
  const where = 'sd_owner=? AND sd_provider=? AND sd_scope=? AND sd_account=?';
  const keys = [scope.ownerKey, scope.providerKey, scope.recoveryScope, scope.accountKey];
  const position = db.prepare(`SELECT count(*) AS n FROM ark_submissions WHERE ${where} AND sd_phase='QUEUED' AND rowid<=?`).get(...keys, r.rid).n;
  const groups = db.prepare(`SELECT sd_phase AS phase, count(*) AS n FROM ark_submissions WHERE sd_owner=:owner AND sd_account=:account AND ${OCCUPIES_SQL} GROUP BY sd_phase`)
    .all({ owner: scope.ownerKey, account: scope.accountKey, now });
  const active = groups.reduce((s, g) => s + g.n, 0);
  const holders = Object.fromEntries(groups.map(g => [lifecycleStateOfPhase(g.phase), g.n]).filter(([k]) => k));
  const aheadDispatchable = db.prepare(`SELECT count(*) AS n FROM ark_submissions WHERE ${where} AND rowid<? AND ${DISPATCHABLE_SQL.replaceAll(':now', '?')}`).get(...keys, r.rid, now).n;
  let reason;
  if (r.sd_request_intent === null) reason = 'NOT_DISPATCHABLE_NO_REQUEST';
  else if ((r.sd_next_at ?? 0) > now) reason = 'RETRY_BACKOFF';
  else if (active >= capacity) reason = 'CAPACITY_FULL';
  else if (aheadDispatchable > 0) reason = 'FIFO_AHEAD';
  else reason = 'DISPATCH_PENDING';
  let lastError = null;
  try { lastError = r.sd_error ? JSON.parse(r.sd_error).code ?? null : null; } catch { lastError = null; }
  const queuedAt = queuedAtOf(r);
  return { position, active, capacity, holders, reason, lastError, nextAt: r.sd_next_at ?? null, queuedAt, queuedMs: queuedAt === null ? null : Math.max(0, now - queuedAt),
    capacityFree: active < capacity };
}
const lifecycleStateOfPhase = phase => lifecycleState({ sd_phase: phase, sd_attempt: 1, task_id: 'x', sd_send_fact: 'ACCEPTED' });
/** When the row entered QUEUED: its journal, else its creation time. */
export function queuedAtOf(row) {
  try {
    const list = row.sd_journal ? JSON.parse(row.sd_journal) : [];
    for (let i = list.length - 1; i >= 0; i--) if (list[i].to === 'QUEUED' && list[i].from !== 'QUEUED') return Date.parse(list[i].at);
  } catch { /* fall through */ }
  const t = Date.parse(row.created_at);
  return Number.isFinite(t) ? t : null;
}
/**
 * The watchdog verdict for a diagnosis. Waiting for capacity, or less than 2 minutes in the queue, is not blocked.
 * Anything else past 2 minutes with capacity free is QUEUE_BLOCKED:<predicate> and must be shown, never hidden behind
 * "will complete automatically".
 */
export function watchdogVerdict(d) {
  if (!d) return null;
  const blocked = d.capacityFree && d.queuedMs !== null && d.queuedMs >= QUEUE_WATCHDOG_MS && d.reason !== 'CAPACITY_FULL';
  const code = typeof d.lastError === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(d.lastError) ? d.lastError : null;
  const predicate = d.reason + (['RETRY_BACKOFF', 'QUEUE_POLICY_UNAVAILABLE'].includes(d.reason) && code ? ':' + code : '');
  return { schemaVersion: 1, reason: d.reason, blocked, predicate: blocked ? 'QUEUE_BLOCKED:' + predicate : null,
    active: d.active, capacity: d.capacity, holders: d.holders };
}
/** Stored diagnosis; written only when its meaning changes, so the revision does not churn every second. */
// Only the meaning counts (reason, block, capacity): occupants coming and going do not bump every queued row's revision.
const meaning = v => v && { reason: v.reason, blocked: v.blocked === true, predicate: v.predicate ?? null, capacity: v.capacity ?? null };
export const sameVerdict = (a, b) => JSON.stringify(meaning(a)) === JSON.stringify(meaning(b));

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
/** The public lifecycle block of a status (task_status, the delivery card and progress events). */
export function lifecycleView(row, { now, position = null } = {}) {
  const state = lifecycleState(row);
  let queue = null;
  if (row.sd_phase === 'QUEUED') {
    let stored = null;
    try { stored = row.sd_queue ? JSON.parse(row.sd_queue) : null; } catch { stored = null; }
    const queuedAt = queuedAtOf(row);
    queue = { position, queuedMs: queuedAt === null ? null : Math.max(0, now - queuedAt),
      reason: stored?.reason ?? null, blocked: stored?.blocked === true ? stored.predicate : null,
      active: Number.isSafeInteger(stored?.active) ? stored.active : null, capacity: Number.isSafeInteger(stored?.capacity) ? stored.capacity : null,
      checkedAt: typeof stored?.checkedAt === 'string' ? stored.checkedAt : null };
  }
  const deadline = deadlineOf(row);
  return { schemaVersion: 1, state, terminal: TERMINAL_PHASES.includes(row.sd_phase), occupiesCapacity: occupies(row, now),
    queue, providerTaskId: typeof row.task_id === 'string' && ID.test(row.task_id) ? row.task_id : null,
    deadlineAt: Number.isSafeInteger(deadline) && row.sd_first_intent !== null ? new Date(deadline).toISOString() : null };
}
