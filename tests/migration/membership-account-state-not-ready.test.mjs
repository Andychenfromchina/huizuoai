// A step whose first, read-only account-state read cannot connect has sent nothing on any route. It waits and tries
// again inside the fixed budget; every other failure with an unknown route stays closed as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoRetryStep, AUTO_RETRY_POLICY } from '../../app/membership-auto-retry.mjs';

// The failure recorded at the first step of sessions 769af401 and efe94b8b, with the facts the adapter reports for it.
const recorded = cause => ({ code: 'MEMBERSHIP_API_FAILED',
  message: `MEMBERSHIP_API_FAILED [sdk.local_api;operation=account_state;kind=transport;http=none;media=unknown;stage=read;code=MEMBERSHIP_API_FAILED;cause=${cause}]` });
const facts = (extra = {}) => ({ sendingMarked: false, providerContacted: false, responseStatus: undefined, usageObserved: false, usageAuthority: 'unknown',
  code: 'MEMBERSHIP_API_FAILED', billing: { operation: 'account_state', kind: 'transport', media: 'unknown', stage: 'read', causeCode: 'ECONNREFUSED' }, ...extra });
function step(options = {}) {
  const calls = [], waits = [];
  const client = { recoverRequest: async id => { calls.push(['recover', id]); throw new Error('billing must not be asked'); },
    cancelAuthorization: async id => { calls.push(['cancel', id]); } };
  return { calls, waits, step: createAutoRetryStep({ client, sleep: async ms => { waits.push(ms); }, ...options }) };
}

for (const cause of ['ECONNREFUSED', 'ENOTFOUND']) test(`an account-state read that cannot connect (${cause}) is tried again with the same request identity`, async () => {
  const f = step(), identity = f.step.identity();
  f.step.attemptStarted();
  const decision = await f.step.onFailure(recorded(cause), facts({ billing: { ...facts().billing, causeCode: cause } }));
  assert.deepEqual([decision.action, decision.verdict, decision.identity], ['retry', 'not_started', identity], JSON.stringify(decision));
  assert.deepEqual(f.waits, [AUTO_RETRY_POLICY.baseDelayMs]);
  assert.deepEqual(f.calls, [], 'nothing was authorized, so billing is neither asked nor cancelled');
  f.step.attemptStarted(); f.step.onSuccess();
  assert.deepEqual([f.step.outcome().action, f.step.outcome().attempts, f.step.outcome().recovered, f.step.outcome().closed], ['done', 2, true, []]);
});

test('the wait is bounded: a service that stays unreachable ends inside the fixed budget with the request kept', async () => {
  let clock = 0;
  const f = step({ now: () => clock, sleep: async ms => { clock += ms; } });
  let decision, attempts = 0;
  do { f.step.attemptStarted(); attempts++; decision = await f.step.onFailure(recorded('ECONNREFUSED'), facts()); } while (decision.action === 'retry' && attempts < 50);
  assert.deepEqual([decision.action, decision.reason], ['stop', 'SERVICE_BUSY'], JSON.stringify(decision));
  assert.ok(attempts <= AUTO_RETRY_POLICY.maxAttempts && clock <= AUTO_RETRY_POLICY.budgetMs, `${attempts} attempts, ${clock} ms`);
  assert.equal(decision.ref, f.step.requestId);
  assert.deepEqual(f.calls, []);
});

test('other failures with an unknown route stay closed', async () => {
  for (const [name, changed] of [
    ['an authorization that could not connect', { billing: { operation: 'authorize', kind: 'transport', media: 'unknown', causeCode: 'ECONNREFUSED' } }],
    ['an account-state answer with an HTTP status', { billing: { operation: 'account_state', kind: 'http', httpStatus: 503, media: 'json' } }],
    ['a marked send', { sendingMarked: true }],
    ['a contacted provider', { providerContacted: true }],
    ['no billing fact', { billing: undefined }],
  ]) {
    const f = step({ sleep: async () => assert.fail('no wait: ' + name) });
    f.step.attemptStarted();
    const decision = await f.step.onFailure(recorded('ECONNREFUSED'), facts(changed)).catch(error => ({ action: 'threw', reason: error.message }));
    assert.notEqual(decision.action, 'retry', name + ' ' + JSON.stringify(decision));
  }
  const proxy = step({ sleep: async () => assert.fail('no wait on the server-proxy route') });
  proxy.step.attemptStarted();
  const kept = await proxy.step.onFailure(recorded('ECONNREFUSED'), facts({ usageAuthority: 'server_proxy' }));
  assert.deepEqual([kept.action, kept.reason], ['stop', 'PROXY_RESULT_REQUIRES_RECONCILIATION']);
});

test('a stopped step does not wait or retry', async () => {
  const stopped = new AbortController(); stopped.abort(new Error('stopped'));
  const f = step({ sleep: async (_ms, signal) => { signal.throwIfAborted(); } });
  f.step.attemptStarted();
  const decision = await f.step.onFailure(recorded('ECONNREFUSED'), facts(), { signal: stopped.signal });
  assert.deepEqual([decision.action, decision.reason], ['stop', 'STOPPED']);
});

test('server proxy waits only for a pinned account-state read that has not sent any traffic to the model', async () => {
  for (const mutation of [
    {}, { requestId: 'different' }, { proxyStage: 'sending' }, { usageObserved: undefined },
    { usageObserved: true }, { responseStatus: 500 }, { sendingMarked: true },
  ]) {
    const f = step();
    f.step.attemptStarted();
    const decision = await f.step.onFailure(recorded('ECONNREFUSED'), facts({
      usageAuthority: 'server_proxy', requestId: f.step.requestId, proxyStage: 'before_send', ...mutation,
    }));
    assert.equal(decision.action, Object.keys(mutation).length ? 'stop' : 'retry');
    assert.deepEqual(f.calls, []);
  }
});
