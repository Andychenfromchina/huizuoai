import test from 'node:test';
import assert from 'node:assert/strict';
import { loginFixture, deferred } from './membership-login-task-recovery-r1-fixture.mjs';

const password = '  fixture-Pass-\uFF21  ';
for (const surface of ['dialog', 'panel']) {
  test(`FR01 M01-M02 ${surface}: manual password survives phone typing, paste and deletion`, async t => {
    const f = await loginFixture(t, surface);
    await f.input('password', password);
    for (const phone of ['1', '13800000000', '', '13900000000']) {
      await f.input('phone', phone);
      assert.equal(f.field('password').value, password);
    }
    assert.equal(f.calls.length, 0);
  });
  test(`FR01 M03 ${surface}: same-owner display revision does not overwrite a newer manual draft`, async t => {
    const f = await loginFixture(t, surface);
    await f.input('phone', '13800000000'); await f.input('password', password);
    await f.update(s => { s.display = { ...s.display, revision: 2 }; });
    assert.equal(f.field('password').value, password);
    assert.equal(f.field('phone').value, '13800000000');
  });
  test(`FR01 M05 ${surface}: failed login retains exact manual draft without trimming`, async t => {
    const outcome = deferred(), f = await loginFixture(t, surface, () => outcome.promise);
    await f.input('phone', '13800000000'); await f.input('password', password); await f.agree();
    await f.submit(); assert.equal(f.calls.length, 1); assert.equal(f.calls[0][1], password);
    await f.update(s => { s.busy = 'login'; s.display = { ...s.display, status: 'verifying', revision: 2 }; });
    await f.run(() => outcome.resolve());
    await f.update(s => { s.busy = null; s.error = 'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID';
      s.display = { ...s.display, status: 'error', revision: 3 }; });
    assert.equal(f.field('password').value, password);
    assert.equal(f.field('phone').value, '13800000000');
  });
}
test('FR01 M02 dialog: visibility and blur preserve the exact entered password', async t => {
  const f = await loginFixture(t);
  await f.input('phone', '13800000000'); await f.input('password', password);
  await f.run(() => { f.Simulate.blur(f.field('password')); f.Simulate.click(f.container.querySelector('[aria-label="member.entry.showPassword"]')); });
  assert.equal(f.field('password').type, 'text'); assert.equal(f.field('password').value, password);
  await f.run(() => f.Simulate.click(f.container.querySelector('[aria-label="member.entry.hidePassword"]')));
  assert.equal(f.field('password').type, 'password'); assert.equal(f.field('password').value, password);
});
test('FR01 M05 dialog: simultaneous submit dispatches one pending authentication', async t => {
  const outcome = deferred(), f = await loginFixture(t, 'dialog', () => outcome.promise);
  await f.input('phone', '13800000000'); await f.input('password', password); await f.agree();
  await f.run(() => { const form = f.container.querySelector('form'); f.Simulate.submit(form); f.Simulate.submit(form); });
  assert.equal(f.calls.length, 1); await f.run(() => outcome.resolve());
});
test('FR01 M05 panel: simultaneous submit dispatches one pending authentication', async t => {
  const outcome = deferred(), f = await loginFixture(t, 'panel', () => outcome.promise);
  await f.input('phone', '13800000000'); await f.input('password', password);
  await f.run(() => { const form = f.container.querySelector('form'); f.Simulate.submit(form); f.Simulate.submit(form); });
  assert.equal(f.calls.length, 1); await f.run(() => outcome.resolve());
});
for (const surface of ['dialog', 'panel']) {
  test(`FR01 M05 ${surface}: confirmed cancellation clears password and late failure cannot restore it`, async t => {
    const outcome = deferred(), f = await loginFixture(t, surface, () => outcome.promise);
    await f.input('phone', '13800000000'); await f.input('password', password); await f.agree(); await f.submit();
    await f.update(s => { s.cancelStatus = 'requested'; s.error = 'MEMBERSHIP_LOGIN_CANCELLED'; });
    assert.equal(f.field('password').value, '');
    await f.run(() => outcome.resolve());
    await f.update(s => { s.display = { ...s.display, status: 'error', revision: 2 }; });
    assert.equal(f.field('password').value, ''); assert.equal(f.calls.length, 1);
  });
}
test('FR01 M03/M05 workspace: close clears the draft; late rejected old login cannot overwrite a newly opened form', async t => {
  const outcome = deferred(), f = await loginFixture(t, 'workspace', () => outcome.promise);
  const open = () => f.run(() => f.Simulate.click([...f.container.querySelectorAll('button')]
    .find(button => button.textContent === 'member.entry.goLogin')));
  await open(); await f.input('phone', '13800000000'); await f.input('password', password); await f.agree(); await f.submit();
  await f.run(() => f.Simulate.click(f.container.querySelector('[aria-label="member.entry.close"]')));
  assert.equal(f.field('password'), null); await open(); assert.equal(f.field('password').value, '');
  await f.input('phone', '13900000000'); await f.input('password', 'new synthetic draft');
  await f.run(() => outcome.reject(new Error('synthetic late failure')));
  assert.equal(f.field('password').value, 'new synthetic draft'); assert.equal(f.field('phone').value, '13900000000');
  assert.doesNotMatch(f.container.textContent, /member.error.MEMBERSHIP_SESSION_UNAVAILABLE/);
  assert.equal(f.calls.length, 1);
});
for (const surface of ['dialog', 'panel']) {
  test(`FR04 M20 ${surface}: remembering the account is an independent default-off choice`, async t => {
    const f = await loginFixture(t, surface);
    const controls = [...f.container.querySelectorAll('input[type="checkbox"], [role="checkbox"]')];
    const label = control => [control.getAttribute('aria-label'), control.labels?.[0]?.textContent,
      control.closest('label')?.textContent].filter(Boolean).join(' ');
    const remember = controls.find(control => /remember|saveOnDevice|记住|保存/i.test(label(control)));
    assert.ok(remember, 'password login must expose the PRD device-remembering choice');
    const checked = control => control.matches('input') ? control.checked : control.getAttribute('aria-checked') === 'true';
    assert.equal(checked(remember), false);
    const others = controls.filter(control => control !== remember), before = others.map(checked);
    await f.run(() => remember.matches('input') ? f.Simulate.change(remember, { target: { checked: true } }) : f.Simulate.click(remember));
    assert.equal(checked(remember), true); assert.deepEqual(others.map(checked), before);
    assert.equal(f.calls.length, 0, 'selecting a save preference must not invoke the login action');
  });
}
