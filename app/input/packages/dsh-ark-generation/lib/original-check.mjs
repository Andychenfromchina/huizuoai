// R69 / UR-02, paid half (chat C, R69-PAID-PATH-CONTRACT.md §4.4 and §5.3): check the original before any resubmission,
// and the daily reconciliation against Ark's task list. Pure: the network (Ark's List) and the clock are injected.
//
// The one guarantee: for a durable request, Ark holds at most one task. A Create whose outcome is unknown (bare 429/5xx,
// timeout, reset, lost response) is never resent blind. It is resent only after a bounded proof that Ark created nothing
// (§5.3 rule 6: settled, two complete trusted empty reads of the same attempt ≥ 30 s apart, positive control present),
// and a task is adopted only by the request's own seed (§5.3 rule 7). Everything else stays UNKNOWN and is reported.
import { createHash } from 'node:crypto';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Design values (§7.4); B's G-PAY measures them on the M4. */
export const ORIGINAL_CHECK_TIMINGS = Object.freeze({
  retentionMs: 7 * DAY - HOUR,        // rule 1: Ark lists the last 7 days
  settleMs: 60_000,                   // rule 2: after the POST's own timeout (+30 s)
  timeoutMarginMs: 30_000,
  confirmGapMs: 30_000,               // rule 6: two empty reads of the same attempt this far apart
  absenceMarginMs: 10 * MINUTE,       // rule 5: candidates from start − 10 min (− |skew|)
  adoptMarginMs: 2 * MINUTE,          // rule 7: a seed match inside [start − 2 min, uncertain + 2 min]
  listPastMs: 8 * DAY, listFutureMs: DAY,   // rule 3: a trusted created_at
  pageSize: 100, maxPages: 50,
  controlMinAgeMs: HOUR, controlMaxAgeMs: 6 * DAY,
});
export const ORIGINAL_CHECK_VERDICTS = Object.freeze(['PENDING', 'ACCEPTED', 'NOT_ACCEPTED', 'UNKNOWN']);
export const ORIGINAL_CHECK_REASONS = Object.freeze(['SETTLING', 'EMPTY_WINDOW', 'SEED_MATCH', 'CANDIDATES_PRESENT', 'AMBIGUOUS_CANDIDATES',
  'LIST_INCOMPLETE', 'LIST_UNTRUSTED', 'NO_POSITIVE_CONTROL', 'RETENTION_EXCEEDED']);

const sha256 = text => createHash('sha256').update(text).digest('hex');
const fail = (code, message) => { throw Object.assign(new Error(code + ': ' + message), { code, status: 409, retryable: false }); };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const ID = /^[A-Za-z0-9._:-]{1,200}$/;

/** The request's seed (§5.3, owner O2: a fixed seed per request). Deterministic, 31 bits. */
export function requestSeed(requestId) {
  if (typeof requestId !== 'string' || !ID.test(requestId)) fail('ORIGINAL_CHECK_INPUT_INVALID', 'requestId');
  return parseInt(sha256('huizuo-seed:' + requestId).slice(0, 8), 16) & 0x7fffffff;
}

/**
 * The check's input from the durable row alone (§5.3):
 *   startedAtMs: the last CREATE_DISPATCH_INTENT journal entry; uncertainAtMs: the next entry entering
 *   SUBMISSION_UNCERTAIN; seed and model: sd_request_evidence; attempt: sd_resubmits + 1; requestId: approval_id.
 * `row` is the ark_submissions row (sd_journal is the store's bounded transition journal).
 */
export function originalCheckInput(row, { requestTimeoutMs, spec } = {}) {
  if (!row || typeof row.approval_id !== 'string' || !ID.test(row.approval_id)) fail('ORIGINAL_CHECK_INPUT_INVALID', 'approval_id');
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) fail('ORIGINAL_CHECK_INPUT_INVALID', 'requestTimeoutMs');
  let journal = [];
  try { journal = typeof row.sd_journal === 'string' ? JSON.parse(row.sd_journal) : Array.isArray(row.sd_journal) ? row.sd_journal : []; } catch { journal = []; }
  if (!Array.isArray(journal)) journal = [];
  const time = entry => Date.parse(entry?.at ?? '');
  let start = -1;
  for (let i = journal.length - 1; i >= 0; i--) if (journal[i]?.code === 'CREATE_DISPATCH_INTENT') { start = i; break; }
  if (start < 0 || !finite(time(journal[start]))) fail('ORIGINAL_CHECK_INPUT_INVALID', 'CREATE_DISPATCH_INTENT');
  const uncertain = journal.slice(start + 1).find(entry => Array.isArray(entry?.phase) && entry.phase[1] === 'SUBMISSION_UNCERTAIN');
  let evidence = {};
  try { evidence = typeof row.sd_request_evidence === 'string' ? JSON.parse(row.sd_request_evidence) ?? {} : row.sd_request_evidence ?? {}; } catch { evidence = {}; }
  const resubmits = Number.isSafeInteger(row.sd_resubmits) ? row.sd_resubmits : 0;
  return {
    requestId: row.approval_id,
    attempt: resubmits + 1,
    seed: Number.isSafeInteger(evidence?.seed) ? evidence.seed : null,
    model: typeof evidence?.model === 'string' ? evidence.model : null,
    spec: { resolution: spec?.resolution, ratio: spec?.ratio, duration: spec?.duration, generate_audio: spec?.generate_audio },
    startedAtMs: time(journal[start]),
    uncertainAtMs: uncertain && finite(time(uncertain)) ? time(uncertain) : null,
    requestTimeoutMs,
  };
}

/** Rule 3: one complete, trusted, unfiltered listing, or the reason it is not one. */
async function readListing(listTasks, arkNowMs, T) {
  const items = new Map();
  let total = null;
  for (let page = 1; page <= T.maxPages; page++) {
    let answer;
    try { answer = await listTasks({ page_num: page, page_size: T.pageSize }); }
    catch { return { reason: 'LIST_INCOMPLETE' }; }
    if (!answer || !Number.isSafeInteger(answer.total) || answer.total < 0 || !Array.isArray(answer.items)) return { reason: 'LIST_INCOMPLETE' };
    if (total === null) total = answer.total;
    else if (answer.total !== total) return { reason: 'LIST_INCOMPLETE' };
    for (const item of answer.items) {
      if (!item || typeof item.id !== 'string' || !item.id) return { reason: 'LIST_UNTRUSTED' };
      // created_at is an integer number of seconds near Ark's now; milliseconds or ISO text are refused, never converted.
      if (!Number.isSafeInteger(item.created_at) || item.created_at * 1000 < arkNowMs - T.listPastMs || item.created_at * 1000 > arkNowMs + T.listFutureMs)
        return { reason: 'LIST_UNTRUSTED' };
      if (!items.has(item.id)) items.set(item.id, item);
    }
    if (items.size >= total || answer.items.length === 0) break;
  }
  if (total === null || items.size !== total) return { reason: 'LIST_INCOMPLETE' };
  return { items: [...items.values()], total };
}

const specMatches = (task, spec) => (spec.resolution === undefined || task.resolution === spec.resolution)
  && (spec.ratio === undefined || spec.ratio === 'adaptive' || task.ratio === spec.ratio)
  && (spec.duration === undefined || spec.duration === -1 || task.duration === spec.duration)
  && (spec.generate_audio === undefined || task.generate_audio === spec.generate_audio);

/**
 * checkOriginalCreate({ dispatch, listTasks, boundTaskIds, knownTaskIds, previous, now, clockSkewMs })
 *   → { verdict: 'PENDING'|'ACCEPTED'|'NOT_ACCEPTED'|'UNKNOWN', taskId?, reason, evidence: { attempt, readAtMs, total, candidates, emptyReads: [ms] } }
 * `previous` is the last result for this row (persisted in sd_original_check); `clockSkewMs` is Ark's clock minus ours.
 */
export async function checkOriginalCreate({ dispatch, listTasks, boundTaskIds = [], knownTaskIds = [], previous = null, now, clockSkewMs = 0, timings = ORIGINAL_CHECK_TIMINGS }) {
  const T = { ...ORIGINAL_CHECK_TIMINGS, ...timings };
  if (!dispatch || typeof dispatch.requestId !== 'string' || !Number.isSafeInteger(dispatch.attempt) || dispatch.attempt < 1
    || !finite(dispatch.startedAtMs) || !(dispatch.uncertainAtMs === null || finite(dispatch.uncertainAtMs))
    || !Number.isSafeInteger(dispatch.requestTimeoutMs) || dispatch.requestTimeoutMs <= 0 || typeof listTasks !== 'function'
    || !finite(now) || !finite(clockSkewMs)) fail('ORIGINAL_CHECK_INPUT_INVALID', 'dispatch');
  const evidence = (extra = {}) => ({ attempt: dispatch.attempt, readAtMs: now, total: null, candidates: 0, emptyReads: [], ...extra });
  // Rule 1: past Ark's List retention the answer is final, with no read.
  if (now - dispatch.startedAtMs > T.retentionMs) return { verdict: 'UNKNOWN', reason: 'RETENTION_EXCEEDED', evidence: evidence() };
  // Rule 2: a slow POST may still be in flight until its own timeout; nothing is read before it settles.
  const settledAt = Math.max(dispatch.uncertainAtMs ?? 0, dispatch.startedAtMs + dispatch.requestTimeoutMs + T.timeoutMarginMs) + T.settleMs;
  if (now < settledAt) return { verdict: 'PENDING', reason: 'SETTLING', evidence: evidence() };
  // Rule 3: a complete, trusted listing, read unfiltered.
  const listing = await readListing(listTasks, now + clockSkewMs, T);
  if (!listing.items) return { verdict: 'PENDING', reason: listing.reason, evidence: evidence() };
  const listed = new Set(listing.items.map(item => item.id));
  // Rule 4: a positive control; an empty list from the wrong account, region or project is never absence.
  const known = [...new Set(knownTaskIds ?? [])];
  if (!known.length || known.some(id => !listed.has(id))) return { verdict: 'UNKNOWN', reason: 'NO_POSITIVE_CONTROL', evidence: evidence({ total: listing.total }) };
  // Rule 5: any unbound task from start − 10 min (skew-corrected, widened by |skew|) up to the read is a candidate.
  const bound = new Set(boundTaskIds ?? []);
  const from = dispatch.startedAtMs + clockSkewMs - T.absenceMarginMs - Math.abs(clockSkewMs);
  const candidates = listing.items.filter(item => item.created_at * 1000 >= from && !bound.has(item.id));
  if (!candidates.length) {
    // Rule 6: absence needs two empty reads of the same attempt at least confirmGapMs apart; earlier attempts never count.
    const prior = previous?.reason === 'EMPTY_WINDOW' && previous.evidence?.attempt === dispatch.attempt && Array.isArray(previous.evidence?.emptyReads)
      ? previous.evidence.emptyReads.filter(finite) : [];
    const emptyReads = [...prior, now].slice(-8);
    const proven = prior.some(at => now - at >= T.confirmGapMs);
    return { verdict: proven ? 'NOT_ACCEPTED' : 'PENDING', reason: 'EMPTY_WINDOW', evidence: evidence({ total: listing.total, emptyReads }) };
  }
  // Rule 7: adoption only by the request's own seed, with the same specification, inside the narrow window.
  if (Number.isSafeInteger(dispatch.seed)) {
    const low = dispatch.startedAtMs + clockSkewMs - T.adoptMarginMs, high = (dispatch.uncertainAtMs ?? now) + clockSkewMs + T.adoptMarginMs;
    const seeded = candidates.filter(item => item.seed === dispatch.seed);
    if (seeded.length === 1 && seeded[0].created_at * 1000 >= low && seeded[0].created_at * 1000 <= high && specMatches(seeded[0], dispatch.spec ?? {}))
      return { verdict: 'ACCEPTED', taskId: seeded[0].id, reason: 'SEED_MATCH', evidence: evidence({ total: listing.total, candidates: candidates.length }) };
  }
  return { verdict: 'UNKNOWN', reason: candidates.length === 1 ? 'CANDIDATES_PRESENT' : 'AMBIGUOUS_CANDIDATES',
    evidence: evidence({ total: listing.total, candidates: candidates.length }) };
}

/**
 * The daily reconciliation (§4.4): each ledger task against Ark's complete 7-day list, by task ID and completion tokens,
 * and every listed task no ledger row holds near one of this app's dispatches as a possible double charge (never adopted).
 * reconcileDay({ ledger: [{ requestId, taskId|null, completionTokens|null, dispatches: [{ startedAtMs, uncertainAtMs|null }] }], items, now })
 *   → { rows: [{ requestId, taskId, status: 'MATCHED'|'DRIFT'|'MISSING_AT_PROVIDER' }], alerts: [{ code: 'UNBOUND_PROVIDER_TASK', taskId, createdAt, nearRequestId }] }
 */
export function reconcileDay({ ledger, items, now, nearMs = ORIGINAL_CHECK_TIMINGS.absenceMarginMs }) {
  if (!Array.isArray(ledger) || !Array.isArray(items) || !finite(now)) fail('RECONCILIATION_INPUT_INVALID', 'ledger/items');
  const byId = new Map(items.filter(item => typeof item?.id === 'string').map(item => [item.id, item]));
  const rows = [];
  for (const row of ledger) {
    if (typeof row?.taskId !== 'string' || !row.taskId) continue;
    const item = byId.get(row.taskId);
    const tokens = item?.usage?.completion_tokens ?? item?.usage?.completionTokens ?? null;
    rows.push({ requestId: row.requestId, taskId: row.taskId,
      status: !item ? 'MISSING_AT_PROVIDER' : tokens === (row.completionTokens ?? null) ? 'MATCHED' : 'DRIFT' });
  }
  const held = new Set(ledger.map(row => row?.taskId).filter(Boolean));
  const alerts = [];
  for (const item of items) {
    if (typeof item?.id !== 'string' || held.has(item.id) || !Number.isSafeInteger(item.created_at)) continue;
    const at = item.created_at * 1000;
    const near = ledger.find(row => (row?.dispatches ?? []).some(d => finite(d?.startedAtMs)
      && at >= d.startedAtMs - nearMs && at <= (finite(d.uncertainAtMs) ? d.uncertainAtMs : d.startedAtMs) + nearMs));
    if (near) alerts.push({ code: 'UNBOUND_PROVIDER_TASK', taskId: item.id, createdAt: new Date(at).toISOString(), nearRequestId: near.requestId });
  }
  return { rows, alerts };
}
