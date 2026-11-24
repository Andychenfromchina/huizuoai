import test from 'node:test';
import assert from 'node:assert/strict';
import { loginFixture, deferred } from './membership-login-task-recovery-r1-fixture.mjs';

// Synthetic metadata only. These are not the Owner's screenshot accounts.
const accounts = [
  { id: 'fixture-saved-A', maskedPhone: '138****0101', lastUsedAt: '2026-11-01T00:00:00.000Z', needsPassword: false, current: false },
  { id: 'fixture-saved-B', maskedPhone: '139****0202', lastUsedAt: '2026-11-01T01:00:00.000Z', needsPassword: false, current: false },
];
async function withAccounts(t, surface, login) {
  const h = await loginFixture(t, surface, login);
  await h.update(state => { state.display = { ...state.display, rememberedAccounts: accounts }; });
  return h;
}

for (const surface of ['dialog', 'panel']) {
  test(`AL01 ${surface}: saved account management is not a permanent second login flow`, async t => {
    const h = await withAccounts(t, surface);
    assert.equal(h.container.querySelector('section[aria-label="member.remember.accounts"]') === null, true,
      'PRD supersedes the permanent saved-account section below the form');
    assert.equal([...h.container.querySelectorAll('button')].some(button => button.textContent === 'member.remember.continue'), false);
    assert.equal(h.calls.length, 0);
  });

  test(`AL05 ${surface}: existing saved metadata cannot clear a manually typed password`, async t => {
    const h = await withAccounts(t, surface);
    const draft = '  inert-autofill-manual-draft  ';
    await h.input('password', draft);
    for (const value of ['1', '13800000101', '', '13900000202']) {
      await h.input('phone', value);
      assert.equal(h.field('password').value, draft);
    }
    await h.update(state => { state.display = { ...state.display, revision: 2 }; });
    assert.equal(h.field('password').value, draft);
    assert.equal(h.calls.length, 0);
  });

  test(`AL08 ${surface}: no saved accounts means no fake filled password or empty management area`, async t => {
    const h = await loginFixture(t, surface);
    assert.equal(h.field('password').value, '');
    assert.equal(h.container.querySelector('section[aria-label="member.remember.accounts"]') === null, true);
    assert.equal(h.container.querySelector('button[type="submit"]').disabled, true);
    await h.submit(); assert.equal(h.calls.length, 0);
  });

  test(`AL12 ${surface}: repeated manual submit remains one pending authentication`, async t => {
    const pending = deferred(), h = await withAccounts(t, surface, () => pending.promise);
    t.after(() => pending.resolve());
    await h.input('phone', '13800000101'); await h.input('password', 'inert-manual'); await h.agree();
    await h.run(() => {
      const form = h.container.querySelector('form');
      h.Simulate.submit(form); h.Simulate.submit(form);
    });
    assert.equal(h.calls.length, 1);
    await h.run(() => pending.resolve());
  });
}

test('AL09/17 existing temporary-session and unsaved-password warnings remain on the actual main member surface', async t => {
  const h = await loginFixture(t, 'panel');
  await h.update(state => { state.display = { ...state.display, status: 'authenticated',
    identity: { memberId: 'inert-member-A', maskedPhone: '138****0101' },
    sessionPersistence: 'temporary', passwordStorageStatus: 'not_saved' }; });
  assert.match(h.container.textContent, /member\.remember\.temporary/);
  assert.match(h.container.textContent, /member\.remember\.not_saved/);
  assert.equal(h.calls.length, 0);
});
