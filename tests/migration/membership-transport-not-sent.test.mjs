// Build 107 blocker B: MEMBERSHIP_PROVIDER_TRANSPORT_FAILED surfaced without any automatic retry.
// The adapter wraps the rejected model fetch in a MembershipApiError that carries no `cause`, and the
// agent loop hands the retry policy a plain failure record. The connect-phase cause code therefore has
// to travel in the attempt facts (`transportCauseCodes`); otherwise "provably not sent" is unreachable.
import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyFailure, createAutoRetryStep } from '../../app/membership-auto-retry.mjs';

const record = { code: 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', message: 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED' };
const facts = extra => ({ sendingMarked: true, providerContacted: true, responseStatus: undefined,
  usageObserved: false, usageAuthority: 'client_reported', code: 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', ...extra });
const billing = status => {
  const calls = { recover: [], cancel: [] };
  return { calls, client: {
    async recoverRequest(id) { calls.recover.push(id); return { authorization: { status }, usage: null }; },
    async cancelAuthorization(id) { calls.cancel.push(id); },
  } };
};

for (const cause of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']) {
  test(`a model fetch refused before connect (${cause}) is proven not sent from the attempt facts`, async () => {
    assert.equal(classifyFailure(record, facts({ transportCauseCodes: [cause] })).kind, 'model_not_sent');
    assert.equal(classifyFailure(record, facts({ transportCauseCodes: ['UND_ERR', cause] })).kind, 'model_not_sent');
    const { client, calls } = billing('unknown'), waits = [];
    const step = createAutoRetryStep({ client, sleep: async ms => { waits.push(ms); } });
    step.attemptStarted();
    const original = step.identity();
    const decision = await step.onFailure(record, facts({ transportCauseCodes: [cause] }));
    assert.equal(decision.action, 'retry');
    assert.deepEqual(calls.recover, [original.requestId], 'the original is checked with billing before any resend');
    assert.notEqual(decision.identity.requestId, original.requestId, 'the possibly-marked request is closed, never resent');
    assert.deepEqual(waits, [2000]);
    step.attemptStarted();
    assert.deepEqual(step.onSuccess().closed, [{ requestId: original.requestId, reason: 'not_sent', billingStatus: 'unknown' }]);
  });
}

for (const [name, extra] of [
  ['no cause code at all', {}],
  ['a reset after connect', { transportCauseCodes: ['ECONNRESET'] }],
  ['a closed socket', { transportCauseCodes: ['UND_ERR_SOCKET'] }],
  ['a headers timeout', { transportCauseCodes: ['UND_ERR_HEADERS_TIMEOUT'] }],
  ['a broken pipe', { transportCauseCodes: ['EPIPE'] }],
  ['a refused connect but usage evidence', { transportCauseCodes: ['ECONNREFUSED'], usageObserved: true }],
  ['a refused connect but unknown usage', { transportCauseCodes: ['ECONNREFUSED'], usageObserved: undefined }],
  ['a refused connect but an HTTP status', { transportCauseCodes: ['ECONNREFUSED'], responseStatus: 502 }],
  ['a malformed cause list', { transportCauseCodes: 'ECONNREFUSED' }],
  ['non-string causes', { transportCauseCodes: [{ code: 'ECONNREFUSED' }, 61] }],
]) {
  test(`${name} stays uncertain: the original is queried and kept, never resent`, async () => {
    assert.equal(classifyFailure(record, facts(extra)).kind, 'model_uncertain');
    const { client, calls } = billing('unknown');
    const step = createAutoRetryStep({ client, sleep: async () => { throw new Error('NO_WAIT_EXPECTED'); } });
    step.attemptStarted();
    const original = step.identity();
    const decision = await step.onFailure(record, facts(extra));
    assert.equal(decision.action, 'stop');
    assert.equal(decision.reason, 'RESULT_UNCERTAIN');
    assert.equal(decision.ref, original.requestId);
    assert.equal(step.identity(), original);
    assert.deepEqual(calls.recover, [original.requestId]);
    assert.deepEqual(calls.cancel, []);
  });
}

test('a charged original is kept even when the fetch was refused before connect', async () => {
  const calls = [];
  const step = createAutoRetryStep({ sleep: async () => {}, client: {
    async recoverRequest(id) { calls.push(id); return { authorization: { status: 'settled' }, usage: { eventId: 'e' } }; } } });
  step.attemptStarted();
  const original = step.identity();
  const decision = await step.onFailure(record, facts({ transportCauseCodes: ['ECONNREFUSED'] }));
  assert.equal(decision.action, 'stop');
  assert.equal(decision.reason, 'RESULT_UNCERTAIN');
  assert.deepEqual(decision.closed, [{ requestId: original.requestId, reason: 'charged_original_kept', billingStatus: 'settled' }]);
});

test('the server-proxy route is never retried here, whatever the cause', async () => {
  const { client, calls } = billing('unknown');
  const step = createAutoRetryStep({ client, sleep: async () => {} });
  step.attemptStarted();
  const decision = await step.onFailure(record, facts({ transportCauseCodes: ['ECONNREFUSED'], usageAuthority: 'server_proxy' }));
  assert.equal(decision.action, 'stop');
  assert.equal(decision.reason, 'PROXY_RESULT_REQUIRES_RECONCILIATION');
  assert.deepEqual(calls.recover, []);
});

test('a refused connect that persists stops inside the fixed budget with the request kept', async () => {
  const { client } = billing('unknown'); let clock = 0;
  const step = createAutoRetryStep({ client, now: () => clock, sleep: async ms => { clock += ms; } });
  let decision, attempts = 0;
  do { step.attemptStarted(); attempts++; decision = await step.onFailure(record, facts({ transportCauseCodes: ['ECONNREFUSED'] })); }
  while (decision.action === 'retry');
  assert.equal(decision.reason, 'SERVICE_BUSY');
  assert.ok(attempts <= 12 && clock <= 600_000, `attempts=${attempts} elapsed=${clock}`);
  assert.equal(decision.closed.length, attempts - 1);
});

test('the stop receipt names the model-request stage and the cause codes, never a post-processing stage', async () => {
  const logs = [], { client } = billing('unknown');
  const step = createAutoRetryStep({ client, sleep: async () => {}, log: record => logs.push(record) });
  step.attemptStarted();
  const decision = await step.onFailure(record, facts({ transportCauseCodes: ['UND_ERR_SOCKET'] }));
  assert.equal(decision.reason, 'RESULT_UNCERTAIN');
  assert.equal(decision.stage, 'model_request');
  assert.deepEqual(decision.transportCauseCodes, ['UND_ERR_SOCKET']);
  assert.equal(decision.code, 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED');
  assert.deepEqual(logs.at(-1), { event: 'membership_auto_retry_stop', requestId: step.requestId, reason: 'RESULT_UNCERTAIN',
    code: 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', attempts: 1, stage: 'model_request', transportCauseCodes: ['UND_ERR_SOCKET'] });
  assert.equal(step.outcome(), decision);
});

test('stages: an answered model error is model_response; a failure before dispatch is before_model_request; no facts is unknown', () => {
  assert.equal(classifyFailure({ code: 'SERVER' }, facts({ responseStatus: 503 })).stage, 'model_response');
  assert.equal(classifyFailure({ code: 'MEMBERSHIP_API_FAILED' }, { providerContacted: false }).stage, 'before_model_request');
  assert.equal(classifyFailure(record, {}).stage, 'unknown');
  assert.equal(classifyFailure(record, {}).kind, 'unknown_hop');
});

test('a platform dispatch waiting for its acknowledgement keeps the original request', async () => {
  const client = billing('not_found');
  const step = createAutoRetryStep({ client: client.client });
  const proxy = facts({ sendingMarked: true, providerContacted: false, usageAuthority: 'server_proxy' });
  const failure = { code: 'TRANSPORT' };
  step.attemptStarted();
  const decision = await step.onFailure(failure, proxy);
  assert.equal(decision.stage, 'model_request');
  assert.equal(decision.action, 'stop');
  assert.equal(decision.reason, 'PROXY_RESULT_REQUIRES_RECONCILIATION');
  assert.equal(decision.ref, step.requestId);
  assert.equal(client.calls.recover.length, 0);
  assert.equal(classifyFailure(failure, { ...proxy, responseStatus: 502 }).stage, 'model_response');
});


test('old and current proxy 429 diagnostics keep the original for reconciliation', async () => {
  for (const stage of ['after_provider', 'proxy_response']) {
    const { client, calls } = billing('unknown');
    const step = createAutoRetryStep({ client, sleep: async () => assert.fail('no proxy retry') });
    const error = { code: 'PROXY_DISPATCH_UNKNOWN', message: 'unknown' };
    const observed = { sendingMarked: true, providerContacted: false, responseStatus: 429, usageAuthority: 'server_proxy',
      billing: { operation: 'proxy_dispatch', kind: 'http', stage, httpStatus: 429 } };
    const original = step.identity();
    step.attemptStarted();
    assert.equal(classifyFailure(error, observed).kind, 'never');
    const decision = await step.onFailure(error, observed);
    assert.equal(decision.reason, 'PROXY_RESULT_REQUIRES_RECONCILIATION');
    assert.equal(decision.ref, original.requestId);
    assert.deepEqual(calls, { recover: [], cancel: [] });
  }
});
