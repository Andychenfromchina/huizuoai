// R69 / UR-14 — automatic retry of billing and model 429/5xx failures for one main-turn step
// (candidate, chat A; design and tests only, not merged). See dev-a-r69/DESIGN.md §1.
//
// One step = one request ID, minted before the step's first billing call (option a). Every attempt
// passes that identity (requestId + both idempotency keys) to the membership resolver, so a billing
// failure always has a request ID to check (chat B's blockers 2 and 3), and a lost billing answer is
// absorbed by the server's idempotency instead of making a second authorization.
//
// Before any retry the original is checked with billing (UR-02). The billing state is the authority:
//   - no record, or "authorized" (the "sending" mark never landed): the model cannot have the request;
//   - "sending" / "unknown" / "expired": the model may have it. Resend only on positive proof that it
//     does not: the attempt never started the model call, or the model explicitly refused it with 429 and no usage.
//     Missing or partial facts are never proof.
//   - usage present: accepted and charged. Never resend.
// When the answer stays uncertain, the original ID is kept and reported. No question, no button.
import { randomUUID as nodeRandomUUID } from 'node:crypto';

export const AUTO_RETRY_POLICY = Object.freeze({
  budgetMs: 600_000,   // from the step's first failure: twice A6's 5-minute outage
  maxAttempts: 12,     // attempts of the step, the first one included
  baseDelayMs: 2_000,  // 2, 4, 8, 16, 32, 60, 60 … s
  maxDelayMs: 60_000,  // the backoff cap; a provider Retry-After may be longer, and is honored in full
});

/** Billing (membership platform) codes that mean "try again later". */
export const BILLING_TRANSIENT_CODES = Object.freeze(['SERVICE_NOT_READY', 'INTERNAL_ERROR', 'RATE_LIMITED',
  'TOO_MANY_REQUESTS', 'RATE_LIMIT_EXCEEDED', 'PROXY_UPSTREAM_RATE_LIMITED', 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED']);
/** Model (provider) codes that mean the provider answered with an error status. */
export const MODEL_REJECTED_CODES = Object.freeze(['RATE_LIMIT', 'HTTP_429']);
/** Codes never retried automatically: the member, the account or the request must change first. */
export const NEVER_RETRY = /^(ABORTED|AUTH|QUOTA|PROVIDER_AUTH|PROVIDER_QUOTA|PROVIDER_CONTEXT_WINDOW_EXCEEDED|INVALID_REQUEST|REQUEST_TOO_LARGE|UNSUPPORTED_CONTENT|UNSUPPORTED_REASONING_EFFORT|REQUEST_EXTENSION|INSUFFICIENT_MEMBER_BALANCE|RECHARGE_REQUIRED|MEMBER_RECHARGE_REQUIRED|MEMBERSHIP_LOGIN_REQUIRED|MEMBERSHIP_SESSION_REQUIRED|MEMBERSHIP_ACCOUNT_MISMATCH|MEMBERSHIP_NOT_ACTIVE|MEMBER_ACCOUNT_FROZEN|ACCOUNT_RESTRICTED|MODEL_NOT_SUPPORTED|USAGE_\w+|MEMBERSHIP_USAGE_\w+|REQUEST_ID_REUSED|REQUEST_STATE_CONFLICT|AUTHORIZATION_IDEMPOTENCY_\w+)$/u;

const own = (value, name) => { try { const d = Object.getOwnPropertyDescriptor(value, name); return d && 'value' in d ? d.value : undefined; } catch { return undefined; } };
function causeCodes(error) {
  const codes = []; let current = error;
  for (let i = 0; i < 5 && current && typeof current === 'object'; i++) { const c = own(current, 'code'); if (typeof c === 'string') codes.push(c); current = own(current, 'cause'); }
  return codes;
}

/**
 * Classify one failed attempt. `facts` come from the adapter (rc2 binding.onAttemptFacts):
 *   sendingMarked     true once the billing "sending" mark was attempted (a local lifecycle exists)
 *   providerContacted true once the request to the model was started; false only if it was not
 *   responseStatus    the model's HTTP status, when one was received
 *   usageObserved     true once any usage evidence arrived from the model; false only if none did
 *   billing           harness-membership's API diagnostic of a billing failure
 *   code              the failure's own code (the agent loop's record may say only 'UNKNOWN')
 *   aborted           the member or the Host stopped the step
 *   transportCauseCodes  the `code`s on the rejected model fetch's cause chain (no response headers arrived)
 * A fact that is missing is unknown, never "no".
 */
export function classifyFailure(error, facts = {}) {
  const raw = typeof own(error, 'code') === 'string' ? own(error, 'code') : 'UNKNOWN';
  // The agent loop may record only 'UNKNOWN' (chat B's A6 runs); rc2's facts keep the real code.
  const code = raw === 'UNKNOWN' && typeof facts.code === 'string' ? facts.code : raw;
  // An LlmError carries `failure`; the agent loop's failure record (main-turn hook) is the failure itself.
  const failure = error instanceof Error ? own(error, 'failure') : error;
  const diagnostic = facts.billing;
  const status = Number.isInteger(facts.responseStatus) ? facts.responseStatus : undefined;
  const retryAfterMs = Number.isFinite(failure?.providerRetryAfterMs) ? failure.providerRetryAfterMs
    : Number.isFinite(diagnostic?.retryAfterSeconds) ? diagnostic.retryAfterSeconds * 1000 : undefined;
  // The adapter's error and the agent loop's failure record carry no `cause`; the adapter reports the
  // rejected fetch's own cause codes in the facts (rc2 transportCauseCodes).
  const causes = [...causeCodes(error), ...(Array.isArray(facts.transportCauseCodes) ? facts.transportCauseCodes : [])]
    .filter(c => typeof c === 'string');
  // Where the attempt stopped, for the step's receipt: this is a model-request stage, never a tool or post-processing one.
  // Platform Chat marks sending before fetch and confirms the proxy only after a valid acknowledgement.
  const dispatchStarted = facts.providerContacted === true || (facts.usageAuthority === 'server_proxy' && facts.sendingMarked === true);
  const stage = dispatchStarted ? (status === undefined ? 'model_request' : 'model_response')
    : facts.providerContacted === false ? 'before_model_request' : 'unknown';
  const base = { code, status, retryAfterMs, stage, causes: causes.filter(c => c !== raw && c !== code) };
  if (facts.aborted === true || code === 'ABORTED' || own(error, 'name') === 'AbortError') return { ...base, kind: 'aborted' };
  if (facts.providerContacted === true) {
    // A 5xx can follow an accepted request. Only an explicit rate-limit rejection proves non-acceptance here.
    if (status === 429 && facts.usageObserved === false && MODEL_REJECTED_CODES.includes(code)) return { ...base, kind: 'model_rejected' };
    if (status === undefined && facts.usageObserved === false
      && causes.some(c => ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(c))) return { ...base, kind: 'model_not_sent' };
    if (NEVER_RETRY.test(code) && status !== undefined && status < 500 && status !== 429) return { ...base, kind: 'never' };
    return { ...base, kind: 'model_uncertain' };      // sent, and accepted or unanswered: never resend
  }
  if (NEVER_RETRY.test(code)) return { ...base, kind: 'never' };
  const billingDown = diagnostic && diagnostic.operation !== 'proxy_dispatch' && diagnostic.stage !== 'after_provider' && (diagnostic.kind === 'transport'
    || diagnostic.kind === 'http' && (diagnostic.httpStatus === 429 || diagnostic.httpStatus >= 500));
  if (billingDown || BILLING_TRANSIENT_CODES.includes(code)) return { ...base, kind: 'billing' };
  if (facts.providerContacted === false && ['MEMBERSHIP_API_FAILED', 'MEMBERSHIP_DIRECT_STREAM_FAILED'].includes(code))
    return { ...base, kind: 'billing' };
  // Unknown hop (no facts, or no billing diagnostic): only billing's own answer can make a retry safe.
  if (['MEMBERSHIP_API_FAILED', 'MEMBERSHIP_DIRECT_STREAM_FAILED', 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', 'TRANSPORT', 'TIMEOUT'].includes(code))
    return { ...base, kind: 'unknown_hop' };
  return { ...base, kind: 'never' };
}

const apiCode = error => typeof own(error, 'code') === 'string' ? own(error, 'code') : undefined;

/**
 * One step's retry state. Options:
 *   client      harness-membership MembershipClient (recoverRequest = check-the-original;
 *               cancelAuthorization closes a superseded, never-sent authorization)
 *   getDiagnostic  harness-membership getMembershipApiDiagnostic (billing errors of the check itself)
 *   now, sleep(ms, signal), randomUUID, policy, log(record)
 */
export function createAutoRetryStep(options) {
  const { client, getDiagnostic = () => undefined, now = Date.now,
    sleep = (ms, signal) => new Promise((resolve, reject) => { const t = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true }); }),
    randomUUID = nodeRandomUUID, policy = AUTO_RETRY_POLICY, log = () => {} } = options;
  const mint = () => Object.freeze({ requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID() });
  let current = mint();
  const stepRequestId = current.requestId;
  const attempts = []; const closed = []; let firstFailureAt; let result;

  const remaining = () => policy.budgetMs - (now() - firstFailureAt);
  const backoff = n => Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, n - 1));
  const stop = (reason, failure, extra = {}) => {
    result = Object.freeze({ action: 'stop', reason, code: failure?.code ?? null, requestId: stepRequestId,
      currentRequestId: current.requestId, attempts: attempts.length, closed: [...closed],
      stage: failure?.stage ?? null, transportCauseCodes: [...(failure?.causes ?? [])], ...extra });
    log({ event: 'membership_auto_retry_stop', requestId: stepRequestId, reason, code: failure?.code ?? null, attempts: attempts.length,
      stage: result.stage, transportCauseCodes: result.transportCauseCodes });
    return result;
  };
  const keep = (failure, reason = 'RESULT_UNCERTAIN') => stop(reason, failure, { ref: current.requestId });
  const close = (reason, billingStatus) => { closed.push(Object.freeze({ requestId: current.requestId, reason, ...(billingStatus ? { billingStatus } : {}) })); };
  const rotate = (reason, billingStatus) => { close(reason, billingStatus); current = mint(); };
  const retry = (delayMs, verdict) => Object.freeze({ action: 'retry', delayMs, identity: current, verdict });

  /** Ask billing what happened to the current request. */
  async function checkOriginal(signal, onPhase) {
    for (let n = 1; ; n++) {
      try {
        const state = await client.recoverRequest(current.requestId, { signal, onPhase });
        const status = state.authorization?.status;
        if (state.usage !== null && state.usage !== undefined || ['usage_received', 'settled'].includes(status)) return { verdict: 'charged', status, state };
        if (status === 'authorized') return { verdict: Date.parse(state.authorization.expiresAt) > now() ? 'authorized' : 'authorized_expired', status, state };
        if (status === 'cancelled') return { verdict: 'cancelled', status, state };
        if (['sending', 'unknown', 'expired'].includes(status)) return { verdict: 'maybe_sent', status, state };
        return { verdict: 'uncertain', status, state };
      } catch (error) {
        if (apiCode(error) === 'REQUEST_NOT_FOUND') return { verdict: 'not_found' };
        if (signal?.aborted) throw error;
        const f = classifyFailure(error, { billing: getDiagnostic(error) });
        if (f.kind !== 'billing') return { verdict: 'uncertain', error };
        const delay = Math.max(backoff(n), f.retryAfterMs ?? 0);
        if (delay > remaining()) return { verdict: 'unreachable', error };
        await sleep(delay, signal); signal?.throwIfAborted?.();
      }
    }
  }

  return Object.freeze({
    get requestId() { return stepRequestId; },
    /** The identity the next attempt must pass to the resolver (requestId + idempotency keys). */
    identity() { return current; },
    attemptStarted() { attempts.push(Object.freeze({ requestId: current.requestId, at: now() })); },
    /**
     * After a failed attempt: { action: 'retry', delayMs, identity } once the original is checked and
     * the wait is over; or { action: 'stop', reason, requestId, ref?, closed }.
     */
    async onFailure(error, facts = {}, { signal, onPhase } = {}) {
      firstFailureAt ??= now();
      const f = classifyFailure(error, facts);
      if (f.kind === 'aborted') return stop('STOPPED', f);
      // The account-state read is the first call of an attempt and is read-only. When it could not connect, no route
      // was chosen and nothing was authorized or sent, so the step waits and tries again inside the fixed budget. This
      // is the local service not being reachable yet, not an answer about the member's account.
      const proxyBeforeSend = facts.usageAuthority === 'server_proxy' && facts.proxyStage === 'before_send'
        && facts.requestId === current.requestId && facts.usageObserved === false && facts.responseStatus === undefined;
      if ((facts.usageAuthority === 'unknown' || proxyBeforeSend) && facts.sendingMarked === false && facts.providerContacted === false
        && facts.billing?.operation === 'account_state' && facts.billing.kind === 'transport') {
        if (attempts.length >= policy.maxAttempts) return keep(f, 'SERVICE_BUSY');
        const delayMs = backoff(attempts.length);
        if (delayMs > remaining()) return keep(f, 'SERVICE_BUSY');
        try { await sleep(delayMs, signal); signal?.throwIfAborted?.(); } catch { return stop('STOPPED', f); }
        return retry(delayMs, 'not_started');
      }
      // Server-proxy IDs and billing are minted by the proxy client, not this direct-key retry step.
      // Unknown route failures also stay closed: never fall back to direct-key retry on a lookup error.
      if (facts.usageAuthority === 'server_proxy' || facts.usageAuthority === 'unknown') {
        return keep(f, 'PROXY_RESULT_REQUIRES_RECONCILIATION');
      }
      if (f.kind === 'never') return stop(null, f);             // the reason comes from the code (UR-24)
      if (f.kind === 'model_uncertain') {
        const original = await checkOriginal(signal, onPhase);
        close(original.verdict === 'charged' ? 'charged_original_kept' : 'model_response_lost', original.status);
        return keep(f);
      }
      if (attempts.length >= policy.maxAttempts) return keep(f, 'SERVICE_BUSY');
      const delayMs = Math.max(backoff(attempts.length), f.retryAfterMs ?? 0);
      if (delayMs > remaining()) return keep(f, 'SERVICE_BUSY');
      try { await sleep(delayMs, signal); signal?.throwIfAborted?.(); } catch { return stop('STOPPED', f); }
      let check;
      try { check = await checkOriginal(signal, onPhase); } catch { return stop('STOPPED', f); }
      const provenNotSent = facts.providerContacted === false || f.kind === 'model_rejected' || f.kind === 'model_not_sent';
      const reason = f.kind === 'model_rejected' ? `provider_http_${f.status}` : 'not_sent';
      switch (check.verdict) {
        case 'not_found':
          // Billing has no record: nothing was authorized, so nothing reached the model. Same identity;
          // the harness authorizes again under the same idempotency keys.
          return retry(delayMs, check.verdict);
        case 'authorized':
          // Billing never got the "sending" mark, so the model was never called.
          if (facts.sendingMarked === false) return retry(delayMs, check.verdict);   // reuses the authorization
          // A local "sending" lifecycle exists (or may): this ID cannot be resent. Close it at billing too.
          try { await client.cancelAuthorization(check.state.authorizationId, undefined, { signal }); rotate('not_sent', 'cancelled'); }
          catch { rotate('not_sent', 'authorized_cancel_failed'); }
          return retry(delayMs, check.verdict);
        case 'authorized_expired':
          rotate('authorization_expired', 'authorized_expired');
          return retry(delayMs, check.verdict);
        case 'cancelled':
          rotate('not_sent', 'cancelled');
          return retry(delayMs, check.verdict);
        case 'maybe_sent':
          if (provenNotSent) { rotate(reason, check.status); return retry(delayMs, check.verdict); }
          return keep(f);
        case 'charged':
          close('charged_original_kept', check.status);
          return keep(f);
        case 'unreachable':
          return keep(f, 'SERVICE_BUSY');
        default:
          return keep(f);
      }
    },
    /** After a successful attempt. */
    onSuccess() {
      result = Object.freeze({ action: 'done', requestId: stepRequestId, currentRequestId: current.requestId,
        attempts: attempts.length, recovered: attempts.length > 1, closed: [...closed] });
      return result;
    },
    outcome() { return result; },
  });
}

/**
 * Reference loop (used by the tests, and the semantics of the main-turn `agent/request-error` hook):
 * attempt(identity) runs one attempt and resolves, or throws; `getFacts()` returns the facts the
 * adapter reported for that attempt (rc2 binding.onAttemptFacts).
 */
export async function runWithAutoRetry(step, attempt, { signal, getFacts = () => ({}) } = {}) {
  for (;;) {
    step.attemptStarted();
    try {
      const value = await attempt(step.identity());
      return { value, outcome: step.onSuccess() };
    } catch (error) {
      const decision = await step.onFailure(error, getFacts() ?? {}, { signal });
      if (decision.action !== 'retry') return { error, outcome: decision };
    }
  }
}
