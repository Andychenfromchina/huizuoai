import test from 'node:test';
import assert from 'node:assert/strict';
import { autofillFixture, savedAccounts, deferred } from './saved-login-autofill-r1-fixture.mjs';

test('AL17 actual gateway -> owner -> Host -> mirror choices expose only five UI fields without native reads, writes or authentication', async t => {
  const h = await autofillFixture(t, { surface: null });
  await assert.rejects(async () => h.admit('sessions/list'), error => error?.details?.reason === 'MEMBERSHIP_LOGIN_REQUIRED');
  const before = { reads: h.reads, writes: h.writes, record: structuredClone(h.record) };
  const choices = await h.mirror.getSavedLoginChoices();
  assert.equal(choices.length, 2);
  assert.deepEqual(choices.map(row => row.phone), savedAccounts.map(row => row.phone));
  for (const row of choices) assert.deepEqual(Object.keys(row).sort(), ['current', 'id', 'lastUsedAt', 'needsPassword', 'phone']);
  choices[0].phone = savedAccounts[1].phone;
  assert.equal((await h.mirror.getSavedLoginChoices())[0].phone, savedAccounts[0].phone);
  assert.equal(h.reads, before.reads); assert.equal(h.writes, before.writes); assert.deepEqual(h.record, before.record);
  assert.equal(h.count('password'), 0); assert.equal(h.count('verify'), 0); assert.equal(h.count('logout'), 0);
  const publicData = JSON.stringify([h.owner.getDisplay(), h.notifications, h.diagnostics]);
  for (const account of savedAccounts) {
    assert.equal(publicData.includes(account.phone), false);
    assert.equal(publicData.includes(account.password), false);
  }
  assert.equal(publicData.includes('inert-token-'), false);
});

test('AL07/17 actual owner rejects stale owner and scope; actual Host rejects mismatched invocation before dispatch', async t => {
  const h = await autofillFixture(t, { surface: null });
  const scope = h.owner.getDisplay().operationScope, before = structuredClone(h.record), reads = h.reads;
  assert.throws(() => h.owner.getSavedLoginChoices(savedAccounts[0].memberId, scope), { code: 'MEMBERSHIP_SESSION_CHANGED' });
  assert.throws(() => h.owner.getSavedLoginChoices(null, scope + '-old'), { code: 'MEMBERSHIP_SESSION_CHANGED' });
  let calls = 0;
  h.hostOwner = { getSavedLoginChoices(...args) { calls++; return h.owner.getSavedLoginChoices(...args); } };
  for (const invocation of [
    { service: 'untrusted', request: { namespace: 'membership', method: 'getSavedLoginChoices', args: { expectedMemberId: null, expectedScope: scope } } },
    { service: 'membershipController', request: { namespace: 'membership', method: 'loginSaved', args: { expectedMemberId: null, expectedScope: scope } } },
    { service: 'membershipController', request: { namespace: 'membership', method: 'getSavedLoginChoices', args: { expectedMemberId: null, expectedScope: scope, password: 'inert-extra' } } },
    { service: 'membershipController', request: { namespace: 'membership', method: 'getSavedLoginChoices', args: { expectedMemberId: savedAccounts[0].memberId, expectedScope: scope } } },
  ]) assert.throws(() => h.hostChoices(null, scope, invocation));
  assert.equal(calls, 0);
  assert.deepEqual(h.record, before); assert.equal(h.reads, reads); assert.equal(h.count('password'), 0);
});

test('AL17 actual Host rejects secret-bearing or malformed choice records instead of passing them to UI', async t => {
  const h = await autofillFixture(t, { surface: null });
  const scope = h.owner.getDisplay().operationScope, valid = h.owner.getSavedLoginChoices(null, scope);
  for (const malformed of [
    [{ ...valid[0], password: 'inert-secret' }], [{ ...valid[0], accessToken: 'inert-bearer' }],
    [{ ...valid[0], phone: '138****0101' }], [{ ...valid[0], current: 'false' }],
    [valid[0], valid[0]], {},
  ]) {
    // This is an explicit malformed-owner boundary test of the real Host method,
    // not a replacement for the default actual-owner end-to-end cases.
    h.hostOwner = { getSavedLoginChoices: () => malformed };
    assert.throws(() => h.hostChoices(null, scope));
    assert.deepEqual(await h.mirror.getSavedLoginChoices(), []);
  }
  assert.equal(h.count('password'), 0); assert.equal(h.writes, 0);
});

test('AL07 actual mirror drops a late choice response after transport epoch changes', async t => {
  const h = await autofillFixture(t, { surface: null }), release = deferred(), entered = deferred();
  t.after(() => release.resolve());
  h.choiceGate = async () => { entered.resolve(); await release.promise; };
  const result = h.mirror.getSavedLoginChoices(); await entered.promise;
  h.mirror.disconnect(); release.resolve();
  assert.deepEqual(await result, []); assert.equal(h.count('password'), 0);
  assert.equal(h.mirror.source.getSnapshot().display.identity, null);
});

test('AL17 actual mirror rejects a well-formed choice that disagrees with its observed masked metadata', async t => {
  const h = await autofillFixture(t, { surface: null });
  const scope = h.owner.getDisplay().operationScope, valid = h.owner.getSavedLoginChoices(null, scope)[0];
  for (const changed of [
    { id: '00000000-0000-4000-8000-000000000303' }, { phone: savedAccounts[1].phone },
    { lastUsedAt: '2026-11-02T00:00:00.000Z' }, { needsPassword: true }, { current: true },
  ]) {
    const row = { ...valid, ...changed };
    h.hostOwner = { getSavedLoginChoices: () => [row] };
    assert.deepEqual(h.hostChoices(null, scope), [row]);
    assert.deepEqual(await h.mirror.getSavedLoginChoices(), []);
  }
  assert.equal(h.count('password'), 0); assert.equal(h.writes, 0);
});

for (const remember of [false, true]) test(`AL09 actual original login persists a password only with explicit remember=${remember}`, async t => {
  const h = await autofillFixture(t, { surface: null, accounts: [] }), account = savedAccounts[0];
  await h.mirror.loginPassword(account.phone, account.password, null, undefined, remember);
  assert.equal(h.owner.getDisplay().identity?.memberId, account.memberId);
  assert.equal(h.count('password'), 1);
  const stored = h.record.payload.loginAccounts ?? [];
  assert.equal(stored.length, remember ? 1 : 0);
  if (remember) {
    assert.equal(stored[0].phone, account.phone); assert.equal(stored[0].password, account.password);
    assert.equal(stored[0].needsPassword, false);
  }
});

test('AL09/14 actual logout retains saved records; native reattach never password-authenticates until explicit submit', async t => {
  const h = await autofillFixture(t, { surface: null }), account = savedAccounts[0];
  await h.mirror.loginSaved(account.id, null);
  const accounts = structuredClone(h.record.payload.loginAccounts);
  await h.mirror.logout(account.memberId);
  assert.equal(h.owner.getDisplay().status, 'signed_out');
  const passwordCalls = h.count('password'), verifyCalls = h.count('verify');
  await h.owner.detach(h.native); await h.owner.attach(h.native); await h.mirror.load();
  const choices = await h.mirror.getSavedLoginChoices();
  assert.equal(choices.length, 2); assert.equal(h.owner.getDisplay().status, 'signed_out');
  assert.deepEqual(h.record.payload.loginAccounts, accounts);
  assert.equal(h.count('password'), passwordCalls); assert.equal(h.count('verify'), verifyCalls);
  await h.mirror.loginSaved(account.id, null);
  assert.equal(h.count('password'), passwordCalls + 1);
  assert.equal(h.owner.getDisplay().identity?.memberId, account.memberId);
});

test('AL14 existing valid grant restores by identity verification without saved-password authentication', async t => {
  const h = await autofillFixture(t, { surface: null }), account = savedAccounts[0];
  await h.mirror.loginSaved(account.id, null);
  const passwordCalls = h.count('password'), verifyCalls = h.count('verify');
  await h.owner.detach(h.native); await h.owner.attach(h.native);
  assert.equal(h.owner.getDisplay().identity?.memberId, account.memberId);
  assert.equal(h.count('password'), passwordCalls); assert.equal(h.count('verify'), verifyCalls + 1);
});

test('AL10/12 network-unknown saved login retains original operation evidence and never retries authentication', async t => {
  const h = await autofillFixture(t, { surface: null }), account = savedAccounts[0];
  const before = structuredClone(h.record.payload.loginAccounts), operation = h.operation('loginSaved');
  h.passwordError = Object.assign(Error('inert network unknown'), { code: 'MEMBERSHIP_API_FAILED' });
  await assert.rejects(h.owner.loginSaved(account.id, null, operation));
  const first = h.owner.getOperation(operation);
  assert.equal(first.state, 'unknown');
  assert.deepEqual(h.owner.getOperation(operation), first);
  assert.deepEqual(h.record.payload.loginAccounts, before);
  assert.equal(h.count('password'), 1); assert.equal(h.count('verify'), 0);
  assert.throws(() => h.owner.getSavedLoginChoices(null, h.owner.getDisplay().operationScope), { code: 'MEMBERSHIP_SESSION_CHANGED' });
  assert.equal(h.count('password'), 1);
});
