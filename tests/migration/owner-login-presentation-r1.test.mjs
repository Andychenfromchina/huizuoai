import test from 'node:test';
import assert from 'node:assert/strict';
import { loginFixture, sourceModules } from './membership-login-task-recovery-r1-fixture.mjs';

for (const surface of ['dialog', 'panel']) {
  test(`${surface}: failed login has one concise message and keeps the original unknown fence`, async t => {
    const f = await loginFixture(t, surface);
    await f.input('phone', '13800000000'); await f.input('password', 'synthetic-draft'); await f.agree();
    await f.update(s => {
      s.display = { ...s.display, status: 'unavailable' };
      s.loginPending = true; s.recovery = 'operation_unconfirmed'; s.error = 'MEMBERSHIP_SESSION_UNAVAILABLE';
    });
    assert.deepEqual([...f.container.querySelectorAll('[role="alert"]')].map(x => x.textContent), ['member.loginFailed']);
    assert.doesNotMatch(f.container.textContent, /member\.(?:cancel\.|recovery\.|checkOperation|recheckIdentity|entry\.connectionUnknown|error\.MEMBERSHIP_SESSION_UNAVAILABLE)/);
    assert.equal(f.container.querySelector('button[type="submit"]').disabled, true);
    await f.submit(); assert.equal(f.calls.length, 0);
    assert.equal(f.state.getSnapshot().recovery, 'operation_unconfirmed');
    assert.equal(f.state.getSnapshot().loginPending, true);
    assert.equal(f.field('password').value, 'synthetic-draft');
  });
  test(`${surface}: correctable credential failure is concise and allows the next explicit submit`, async t => {
    const f = await loginFixture(t, surface);
    await f.input('phone', '13800000000'); await f.input('password', 'synthetic-draft'); await f.agree();
    await f.update(s => { s.display = { ...s.display, status: 'error' }; s.error = 'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID'; });
    assert.deepEqual([...f.container.querySelectorAll('[role="alert"]')].map(x => x.textContent), ['member.loginFailed']);
    assert.equal(f.container.querySelector('button[type="submit"]').disabled, false);
    assert.equal(f.calls.length, 0); await f.submit(); assert.equal(f.calls.length, 1);
  });
  test(`${surface}: pending login does not show failure or diagnostic controls`, async t => {
    const f = await loginFixture(t, surface);
    await f.update(s => { s.busy = 'login'; s.loginPending = true; s.display = { ...s.display, status: 'verifying' }; });
    assert.equal(f.container.querySelector('[role="alert"]'), null);
    assert.doesNotMatch(f.container.textContent, /member\.(?:cancel\.|recovery\.|checkOperation|entry\.connectionUnknown)/);
    assert.equal(f.container.querySelector('button[type="submit"]').disabled, true);
    assert.equal(f.calls.length, 0);
  });
}
test('login failure copy is exactly the requested concise text', () => {
  const {zh,en} = sourceModules()('core/packages/client/ui-membership/src/client/locales.ts');
  assert.equal(zh['member.loginFailed'], '登录失败');
  assert.equal(en['member.loginFailed'], 'Sign-in failed');
});
