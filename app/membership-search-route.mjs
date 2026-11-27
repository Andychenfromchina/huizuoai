import { isDeepStrictEqual } from 'node:util';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function hasValidatedFinalProxyResult(item) {
  const result = item?.proxyResult;
  const serverOwned = item?.serverContractVersion === 'horizon-adapter-v1.1';
  return item?.usageAuthority === 'server_proxy'
    && ['chat-text-v1', 'messages-v1'].includes(item.proxyContractVersion)
    && uuid(item.requestId) && result?.requestId === item.requestId
    && uuid(result.authorizationId) && result.authorizationId === item.authorizationId
    && ['authorized', 'sending', 'unknown', 'usage_received', 'settled', 'expired', 'cancelled', 'failed'].includes(result.status)
    && result.settlementStatus === 'finalized'
    && uuid(result.eventId) && typeof result.chargedCny === 'string' && /^\d+(?:\.\d{1,9})?$/.test(result.chargedCny)
    && (serverOwned || (result.billingPolicyVersion ?? undefined) === item.billingPolicyVersion)
    && (serverOwned || item.billingPolicyVersion === undefined || item.billingPolicyVersion === 'actual-charge-no-hold-v1')
    && (serverOwned || item.billingPolicyVersion === undefined || item.billingMode === 'actual_charge')
    && (serverOwned || typeof item.pricingVersion === 'string' && item.pricingVersion.length > 0 && item.pricingVersion.length <= 128)
    && hex(item.finalRequestDigest)
    && (item.expectedFinalRequestDigest === undefined || item.expectedFinalRequestDigest === item.finalRequestDigest);
}

async function withAbortSignal(signal, operation) {
  if (!signal) return operation();
  signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try { return await Promise.race([operation(), aborted]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

/** Return the server-authoritative key origin used to guard native web search. */
export async function readMembershipSearchOrigin(client, session, signal) {
  const state = await client.accountState({ session, signal });
  return state?.key?.origin;
}

/** Direct-Key native search remains isolated from the server-proxy transport. */
export function assertNativeSearchSupportsOrigin(origin, unsupported) {
  if (origin === 'platform_proxy') throw unsupported('MEMBERSHIP_SEARCH_PLATFORM_PROXY_UNSUPPORTED');
  return origin;
}

/** Send native search through the server-owned non-stream Messages contract. */
export function createProxyNativeSearchTransport({ proxyClient, getNativeContext, recordRequest, onProgress, assertCurrent, unavailable }) {
  return async (request, signal) => {
    if (!proxyClient || typeof proxyClient.createMessagesRequest !== 'function') {
      throw unavailable('MEMBERSHIP_PROXY_CLIENT_REQUIRED');
    }
    if (request?.endpoint !== 'https://api.deepseek.com/anthropic/v1/messages') {
      throw unavailable('MEMBERSHIP_MODEL_ORIGIN_INVALID');
    }
    signal?.throwIfAborted();
    const body = { ...request.body, stream: false };
    recordRequest?.({ ...request, body });
    assertCurrent?.();
    const send = proxyClient.createMessagesRequest(getNativeContext, onProgress);
    const response = await send(request.endpoint, {
      method: 'POST',
      headers: { 'anthropic-version': request.apiVersion, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body), signal, credentials: 'omit', redirect: 'error',
    });
    assertCurrent?.();
    signal?.throwIfAborted();
    const requestId = response.headers.get('x-horizon-request-id');
    if (!requestId || requestId.length > 128) throw unavailable('PROXY_DISPATCH_ACK_INVALID');
    let payload;
    try { payload = await response.json(); } catch { throw unavailable('PROXY_RESPONSE_INVALID'); }
    const usage = payload?.usage;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || typeof payload.id !== 'string' || !payload.id || payload.id.length > 256
      || !usage || typeof usage !== 'object' || Array.isArray(usage)
      || !['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
        .every(key => Number.isSafeInteger(usage[key]) && usage[key] >= 0 && usage[key] <= 1_000_000_000)) {
      throw unavailable('USAGE_EVIDENCE_INCOMPLETE');
    }
    assertCurrent?.();
    signal?.throwIfAborted();
    const settled = await proxyClient.recover(requestId, { settle: true, signal });
    assertCurrent?.();
    signal?.throwIfAborted();
    if (settled?.requestId !== requestId || settled.status !== 'settled' || settled.settlementStatus !== 'finalized') {
      throw unavailable('PROXY_SETTLEMENT_NOT_FINAL');
    }
    return payload;
  };
}

/** Bind a read-only proxy recovery lookup to this exact member and failed main-turn request. */
export function proxyRequestMatchesFailure(state, failure, memberId, sessionId) {
  const native = state?.nativeContext;
  return state?.requestId === failure?.requestId && state?.memberId === memberId
    && state?.usageAuthority === 'server_proxy'
    && ['chat-text-v1', 'messages-v1'].includes(state?.proxyContractVersion)
    && native?.sessionId === sessionId && isDeepStrictEqual(native.mainTurn, failure?.origin)
    && native.purpose === undefined && native.auxiliaryCompaction === undefined
    && native.auxiliaryAutoReview === undefined && native.parentOneShotTool === undefined;
}

/** Keep recovery scoped to the signed-in member even though the Host store is shared. */
export function recoverableProxyRequestsForMember(requests, memberId) {
  if (!Array.isArray(requests) || typeof memberId !== 'string' || !memberId) {
    throw new Error('MEMBERSHIP_PROXY_REQUEST_LIST_INVALID');
  }
  return requests.filter(item => item?.memberId === memberId
    && ['sending', 'unknown', 'usage_received'].includes(item.lifecycle)
    && !hasValidatedFinalProxyResult(item));
}

/**
 * Reconcile one member's unresolved proxy requests under one caller-owned cancellation budget. An omitted signal runs to completion; an omitted owner guard relies on the proxy client's own session checks.
 * @param {{client: {accountState(options: {signal?: AbortSignal}): Promise<unknown>}, proxyClient: {listRequests(options: {signal?: AbortSignal}): Promise<unknown[]>, recover(requestId: string, options: {settle: true, signal?: AbortSignal}): Promise<{requestId: string, status: string, settlementStatus: string}>}, memberId: string, signal?: AbortSignal, assertCurrent?: () => void}} options Recovery dependencies and owner guard.
 * @returns {Promise<ReadonlyArray<Readonly<{requestId: string, status: string, settlementStatus: string}>> | undefined>} Final observations, or undefined when the account does not use the proxy origin.
 */
export function recoverProxyUsageForMember({ client, proxyClient, memberId, signal, assertCurrent = () => {} }) {
  return withAbortSignal(signal, async () => {
    const check = () => { signal?.throwIfAborted(); assertCurrent(); };
    const state = await client.accountState({ signal });
    check();
    if (state.key.origin !== 'platform_proxy') return undefined;
    const requests = await proxyClient.listRequests({ signal });
    check();
    const results = [];
    for (const item of recoverableProxyRequestsForMember(requests, memberId)) {
      check();
      const result = await proxyClient.recover(item.requestId, { settle: true, signal });
      check();
      results.push(Object.freeze({ requestId: result.requestId, status: result.status,
        settlementStatus: result.settlementStatus }));
    }
    return Object.freeze(results);
  });
}
