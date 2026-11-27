import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MembershipProxyClient } from '../../packages/harness-membership/src/proxy.ts';
import {
  recoverableProxyRequestsForMember,
  recoverProxyUsageForMember,
} from '../../app/membership-search-route.mjs';

const origin = 'https://bot8.ssslemon.com';
const digest = 'a'.repeat(64);
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function sdkFinalizedState(onBilling, adapter = false, invalidate = false) {
  const memberId = randomUUID();
  const requestId = randomUUID();
  const authorizationId = randomUUID();
  const state = {
    requestId,
    requestDigest: digest,
    finalRequestDigest: digest,
    expectedFinalRequestDigest: digest,
    authorizationIdempotencyKey: randomUUID(),
    usageIdempotencyKey: randomUUID(),
    model: 'deepseek-v4-flash',
    inputTokensEstimate: 1,
    maxOutputTokens: 32,
    provider: 'deepseek',
    endpoint: 'https://api.deepseek.com/anthropic/v1/messages',
    authorizationId,
    pricingVersion: 'pricing-v1',
    memberId,
    usageAuthority: 'server_proxy',
    proxyContractVersion: 'messages-v1',
    proxyBaseUrl: origin,
    lifecycle: 'sending',
  };
  const session = { memberId, accessToken: 'test-token', proxyBaseUrl: origin, generation: 1 };
  let saved;
  const store = {
    async load(id) { return id === requestId ? structuredClone(state) : null; },
    async save(value) { saved = structuredClone(value); },
  };
  const client = {
    resolveProxySession() { return session; },
    async proxyResponseError() { throw new Error('UNEXPECTED_PROXY_ERROR'); },
  };
  const result = {
    contractVersion: 'messages-v1',
    userId: memberId,
    requestId,
    requestDigest: digest,
    idempotencyKey: state.usageIdempotencyKey,
    authorizationId,
    pricingVersion: state.pricingVersion,
    status: 'settled',
    settlementStatus: 'finalized',
    finalRequestDigest: digest,
    eventId: randomUUID(),
    chargedCny: '0.012000000',
  };
  if (adapter) state.serverContractVersion = 'horizon-adapter-v1.1';
  const wire = adapter ? {
    contractVersion:'horizon-adapter-v1.1',memberId,request_id:requestId,authorization_id:authorizationId,
    attempt_id:randomUUID(),request_digest:digest,final_request_digest:digest,readOnly:true,
    authorization_idempotency_key:state.authorizationIdempotencyKey,usage_idempotency_key:state.usageIdempotencyKey,
    status:'settled',settlement_status:'finalized',event_id:result.eventId,charged_minor:'12000000',
    route_id:'deepseek-new-api',content_status:'complete',usage_status:'confirmed',last_cause_code:null,last_outcome:'success',http_status:200,
  } : result;
  const originalSave = store.save;
  store.save = async value => { await originalSave(value); if(invalidate) session.generation++; };
  const proxy = new MembershipProxyClient(client, store, async () => Response.json(wire), event => {
    assert.equal(saved.proxyResult.settlementStatus,'finalized');
    return onBilling?.(event);
  });
  if(invalidate) {
    // A new session object invalidates the captured generation after persistence.
    client.resolveProxySession = () => ({...session});
    await assert.rejects(proxy.recover(requestId), /MEMBERSHIP_ACCOUNT_MISMATCH/);
    return;
  }
  assert.equal((await proxy.recover(requestId)).settlementStatus, 'finalized');
  assert.equal(saved.lifecycle, 'sending');
  return { memberId, state: saved };
}

test('validated SDK-finalized records stop automatic selection while unresolved and malformed records retain the original ID', async () => {
  const { memberId, state } = await sdkFinalizedState();
  const unresolved = { ...state, requestId: randomUUID(), proxyResult: undefined, lifecycle: 'unknown' };
  const mismatchedRequest = { ...state, requestId: randomUUID(), proxyResult: { ...state.proxyResult, requestId: randomUUID() } };
  const invalidRequestId = { ...state, requestId: 'not-a-uuid', proxyResult: { ...state.proxyResult, requestId: 'not-a-uuid' } };
  const digestRequestId = randomUUID();
  const mismatchedExpectedDigest = { ...state, requestId: digestRequestId, expectedFinalRequestDigest: 'b'.repeat(64),
    proxyResult: { ...state.proxyResult, requestId: digestRequestId } };
  const policyRequestId = randomUUID();
  const invalidPolicy = { ...state, requestId: policyRequestId, billingPolicyVersion: 'untrusted-policy', billingMode: 'actual_charge',
    proxyResult: { ...state.proxyResult, requestId: policyRequestId, billingPolicyVersion: 'untrusted-policy' } };
  const otherMember = { ...unresolved, requestId: randomUUID(), memberId: randomUUID() };
  assert.deepEqual(recoverableProxyRequestsForMember([state, unresolved, mismatchedRequest, invalidRequestId,
    mismatchedExpectedDigest, invalidPolicy, otherMember], memberId),
  [unresolved, mismatchedRequest, invalidRequestId, mismatchedExpectedDigest, invalidPolicy]);
});

test('one automatic pass carries one signal and reconciles each unresolved original ID once', async () => {
  const { memberId, state } = await sdkFinalizedState();
  const unresolved = { ...state, requestId: randomUUID(), proxyResult: undefined, lifecycle: 'unknown' };
  const signal = new AbortController().signal;
  const seen = { account: [], list: [], recover: [] };
  const result = await recoverProxyUsageForMember({
    client: { async accountState(options) { seen.account.push(options); return { key: { origin: 'platform_proxy' } }; } },
    proxyClient: {
      async listRequests(options) { seen.list.push(options); return [state, unresolved]; },
      async recover(requestId, options) {
        seen.recover.push({ requestId, options });
        return { requestId, status: 'settled', settlementStatus: 'finalized' };
      },
    },
    memberId,
    signal,
  });
  assert.deepEqual(result, [{ requestId: unresolved.requestId, status: 'settled', settlementStatus: 'finalized' }]);
  assert.deepEqual(seen.account, [{ signal }]);
  assert.deepEqual(seen.list, [{ signal }]);
  assert.deepEqual(seen.recover, [{ requestId: unresolved.requestId, options: { settle: true, signal } }]);
});

test('direct-key recovery remains owned by its existing outbox path', async () => {
  let proxyReads = 0;
  const result = await recoverProxyUsageForMember({
    client: { async accountState() { return { key: { origin: 'direct_key' } }; } },
    proxyClient: { async listRequests() { proxyReads += 1; return []; } },
    memberId: randomUUID(),
  });
  assert.equal(result, undefined);
  assert.equal(proxyReads, 0);
});

test('malformed account state fails closed before proxy discovery', async () => {
  let proxyReads = 0;
  await assert.rejects(recoverProxyUsageForMember({
    client: { async accountState() { return {}; } },
    proxyClient: { async listRequests() { proxyReads += 1; return []; } },
    memberId: randomUUID(),
  }));
  assert.equal(proxyReads, 0);
});

test('one caller deadline releases stalled same-ID recovery without retry', async () => {
  const memberId = randomUUID();
  const requestId = randomUUID();
  const signal = AbortSignal.timeout(25);
  let recoverCalls = 0;
  const started = performance.now();
  await assert.rejects(recoverProxyUsageForMember({
    client: { async accountState() { return { key: { origin: 'platform_proxy' } }; } },
    proxyClient: {
      async listRequests() { return [{ memberId, requestId, lifecycle: 'unknown' }]; },
      async recover(id, options) {
        recoverCalls += 1;
        assert.equal(id, requestId);
        assert.equal(options.signal, signal);
        return new Promise(() => {});
      },
    },
    memberId,
    signal,
  }), error => error?.name === 'TimeoutError');
  assert.equal(recoverCalls, 1);
  assert.ok(performance.now() - started < 500);
});

test('late stage completion and owner change cannot advance automatic recovery', async () => {
  const memberId = randomUUID();
  const requestId = randomUUID();

  const account = deferred();
  let listReads = 0;
  await assert.rejects(recoverProxyUsageForMember({
    client: { accountState: () => account.promise },
    proxyClient: { async listRequests() { listReads += 1; return []; } },
    memberId,
    signal: AbortSignal.timeout(10),
  }), error => error?.name === 'TimeoutError');
  account.resolve({ key: { origin: 'platform_proxy' } });
  await nextTurn();
  assert.equal(listReads, 0);

  const list = deferred();
  let recoverCalls = 0;
  await assert.rejects(recoverProxyUsageForMember({
    client: { async accountState() { return { key: { origin: 'platform_proxy' } }; } },
    proxyClient: { listRequests: () => list.promise, async recover() { recoverCalls += 1; } },
    memberId,
    signal: AbortSignal.timeout(10),
  }), error => error?.name === 'TimeoutError');
  list.resolve([{ memberId, requestId, lifecycle: 'unknown' }]);
  await nextTurn();
  assert.equal(recoverCalls, 0);

  const firstRecovery = deferred();
  const secondRequestId = randomUUID();
  const recoveredIds = [];
  await assert.rejects(recoverProxyUsageForMember({
    client: { async accountState() { return { key: { origin: 'platform_proxy' } }; } },
    proxyClient: {
      async listRequests() { return [{ memberId, requestId, lifecycle: 'unknown' }, { memberId, requestId: secondRequestId, lifecycle: 'unknown' }]; },
      async recover(id) { recoveredIds.push(id); return firstRecovery.promise; },
    },
    memberId,
    signal: AbortSignal.timeout(10),
  }), error => error?.name === 'TimeoutError');
  firstRecovery.resolve({ requestId, status: 'settled', settlementStatus: 'finalized' });
  await nextTurn();
  assert.deepEqual(recoveredIds, [requestId]);

  let ownerChecks = 0;
  recoverCalls = 0;
  await assert.rejects(recoverProxyUsageForMember({
    client: { async accountState() { return { key: { origin: 'platform_proxy' } }; } },
    proxyClient: {
      async listRequests() { return [{ memberId, requestId, lifecycle: 'unknown' }]; },
      async recover() { recoverCalls += 1; },
    },
    memberId,
    assertCurrent() { if (++ownerChecks === 2) throw new Error('MEMBERSHIP_SESSION_CHANGED'); },
  }), /MEMBERSHIP_SESSION_CHANGED/);
  assert.equal(recoverCalls, 0);
});

test('proxy discovery rechecks the owner signal after the durable read', async () => {
  const memberId = randomUUID();
  const session = { memberId, accessToken: 'test-token', proxyBaseUrl: origin, generation: 1 };
  const controller = new AbortController();
  const reason = new Error('MEMBERSHIP_SESSION_CHANGED');
  const store = {
    async load() { return null; },
    async save() {},
    async list() {
      controller.abort(reason);
      return [{ requestId: randomUUID(), memberId, proxyBaseUrl: origin, usageAuthority: 'server_proxy' }];
    },
  };
  const proxy = new MembershipProxyClient({ resolveProxySession() { return session; } }, store);
  await assert.rejects(proxy.listRequests({ signal: controller.signal }), error => error === reason);
});

for (const adapter of [false,true]) test(`proxy ${adapter?'adapter':'legacy'} settlement notifies the captured wallet owner after persistence`, async () => {
  const events=[];
  const result=await sdkFinalizedState(event=>events.push(event),adapter);
  assert.deepEqual(events,[{memberId:result.memberId,requestId:result.state.requestId,generation:1,phase:'settled'}]);
  await sdkFinalizedState(()=>{throw Error('observer cannot fail billing')},adapter);
  await sdkFinalizedState(async()=>{throw Error('async observer cannot fail billing')},adapter);
  const stale=[];
  await sdkFinalizedState(event=>stale.push(event),adapter,true);
  assert.deepEqual(stale,[]);
});
