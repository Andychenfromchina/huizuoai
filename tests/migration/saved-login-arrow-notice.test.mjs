// The arrow on the phone field answers: remembered accounts, "none saved", or "cannot be read". Focus stays quiet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autofillFixture, savedAccounts } from './saved-login-autofill-r1-fixture.mjs';

const arrow = h => h.container.querySelector('button[aria-label="member.saved.show"]');
const clickArrow = h => h.run(() => { assert.ok(arrow(h)); h.Simulate.click(arrow(h)); });
const notice = h => [...h.container.querySelectorAll('[role="status"]')].map(node => node.textContent).filter(text => text.startsWith('member.saved.'));
const options = h => [...h.container.querySelectorAll('[role="option"]')];

test('the arrow lists remembered accounts; a chosen one fills its phone and a masked credential that submits once through loginSaved', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'dialog' });
  await h.agree(); await clickArrow(h);
  assert.equal(options(h).length, 2); assert.deepEqual(notice(h), []);
  await h.choose(savedAccounts[0]);
  assert.equal(h.field('phone').value, savedAccounts[0].phone);
  assert.equal(h.field('password').dataset.savedCredentialReady, 'true');
  assert.equal(h.field('password').value, '', 'no password bytes reach the form');
  await h.submit();
  assert.equal(h.count('saved'), 1); assert.equal(h.count('password'), 1);
  assert.equal(h.calls.find(call => call.kind === 'saved').accountId, savedAccounts[0].id);
  assert.equal(h.usedSavedPassword, true);
  assert.equal(h.owner.getDisplay().identity?.memberId, savedAccounts[0].memberId);
});

test('the last successfully signed-in member is prefilled after logout with the same saved credential', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'dialog' });
  await h.agree(); await clickArrow(h); await h.choose(savedAccounts[0]); await h.submit();
  assert.equal(h.owner.getDisplay().identity?.memberId, savedAccounts[0].memberId);
  await h.run(() => h.mirror.logout(savedAccounts[0].memberId));
  assert.equal(h.owner.getDisplay().identity, null);
  await h.remount();
  assert.equal(h.field('phone').value, savedAccounts[0].phone);
  assert.equal(options(h).length, 0);
  assert.equal(h.field('password').dataset.savedCredentialReady, 'true'); assert.equal(h.field('password').value, '');
  await h.agree(); await h.submit();
  assert.equal(h.count('saved'), 2);
  assert.equal(h.owner.getDisplay().identity?.memberId, savedAccounts[0].memberId);
});

for (const [name, accounts, afterRetry] of [
  ['nothing remembered', [], h => assert.deepEqual(notice(h), ['member.saved.none'])],
  ['two remembered accounts', undefined, h => { assert.deepEqual(notice(h), []); assert.equal(options(h).length, 2); }],
]) test(`a refused first read says unavailable, and the next read in the same form shows its real result: ${name}`, { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'dialog', ...(accounts ? { accounts } : {}) });
  const read = h.hostChoices;
  h.hostChoices = () => { throw Object.assign(new Error('inert read failure'), { code: 'MEMBERSHIP_CREDENTIALS_UNAVAILABLE' }); };
  await clickArrow(h);
  assert.deepEqual(notice(h), ['member.saved.unavailable']); assert.equal(options(h).length, 0);
  h.hostChoices = read;
  assert.equal(h.container.querySelector('[data-menu-material]'), null, 'failure text stays outside the account menu');
  const retry = [...h.container.querySelectorAll('button')].find(button => button.textContent === 'member.saved.retry');
  assert.ok(retry); await h.run(() => h.Simulate.click(retry));
  afterRetry(h);
});

test('the arrow says that nothing is saved, while focus alone stays quiet', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'dialog', accounts: [] });
  await h.focus();
  assert.deepEqual(notice(h), []); assert.equal(options(h).length, 0);
  await h.run(() => h.Simulate.blur(h.field('phone')));
  await clickArrow(h);
  assert.deepEqual(notice(h), ['member.saved.none']);
  assert.equal(h.field('password').dataset.savedCredentialReady, undefined, 'no credential is synthesized for an unsaved account');
});

test('the arrow says that remembered accounts cannot be read when the Host read is refused', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'dialog' });
  h.hostChoices = () => { throw Object.assign(new Error('inert read failure'), { code: 'MEMBERSHIP_CREDENTIALS_UNAVAILABLE' }); };
  await clickArrow(h);
  assert.deepEqual(notice(h), ['member.saved.unavailable']); assert.equal(options(h).length, 0);
});
