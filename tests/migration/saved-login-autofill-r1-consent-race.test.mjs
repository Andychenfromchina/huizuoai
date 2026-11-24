import test from 'node:test';
import assert from 'node:assert/strict';
import { autofillFixture, savedAccounts, deferred } from './saved-login-autofill-r1-fixture.mjs';

for (const surface of ['dialog', 'panel']) {
  test(`AL09 ${surface}: an explicitly chosen manual saving preference survives selecting A then manually entering B`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface, accounts: [savedAccounts[0]] });
    const remember = () => [...h.container.querySelectorAll('input[type="checkbox"]')]
      .find(node => node.closest('label')?.textContent.includes('member.remember.password'));
    await h.run(() => h.Simulate.change(remember(), { target: { checked: true } }));
    await h.focus(); await h.choose(savedAccounts[0]);
    await h.input('phone', savedAccounts[1].phone); await h.input('password', 'inert-explicitly-saved-B'); await h.agree();
    assert.equal(remember().checked, true);
    await h.submit();
    assert.equal(h.record.payload.loginAccounts.some(row => row.memberId === savedAccounts[1].memberId), true);
    assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 1);
  });

  test(`AL06/09 ${surface}: choosing saved A does not create password-saving consent for a later manual B`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface, accounts: [savedAccounts[0]] });
    const remember = () => [...h.container.querySelectorAll('input[type="checkbox"]')]
      .find(node => node.closest('label')?.textContent.includes('member.remember.password'));
    assert.equal(remember().checked, false);
    await h.focus(); await h.choose(savedAccounts[0]);
    assert.equal(remember().checked, true);
    await h.input('phone', savedAccounts[1].phone); await h.input('password', 'inert-new-manual-B'); await h.agree();
    const manualRemember = remember().checked;
    await h.submit();
    assert.equal(h.owner.getDisplay().identity?.memberId, savedAccounts[1].memberId);
    assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 1);
    const savedB = h.record.payload.loginAccounts.some(row => row.memberId === savedAccounts[1].memberId);
    console.log('T5_SAVING_CONSENT ' + JSON.stringify({ surface, initialRemember: false, explicitlyChangedRemember: false, manualRemember, savedB }));
    assert.equal(savedB, false, 'Selecting an existing A credential must not silently persist a newly typed B password');
    assert.equal(manualRemember, false);
  });

  test(`AL07/13 ${surface}: original pending forget disables editing; old completion cannot clear the reopened draft`, { timeout: 5000 }, async t => {
    const entered = deferred(), release = deferred(); t.after(() => release.resolve());
    const h = await autofillFixture(t, { surface });
    await h.focus(); await h.choose(savedAccounts[0]); await h.focus();
    const button = text => [...h.container.querySelectorAll('button')].find(node => node.textContent === text);
    await h.run(() => h.Simulate.click(button('member.saved.manage')));
    const forget = [...h.container.querySelectorAll('button')].find(node => node.textContent === 'member.remember.forget'
      && node.parentElement.textContent.includes(savedAccounts[0].phone));
    assert.ok(forget); await h.run(() => h.Simulate.click(forget));
    const original = h.native.modifyRecord;
    t.mock.method(h.native, 'modifyRecord', async (...args) => { entered.resolve(); await release.promise; return original(...args); });
    try {
      await h.run(() => h.Simulate.click(button('member.saved.confirm'))); await entered.promise;
      assert.equal(h.field('phone').disabled, true); assert.equal(h.field('password').disabled, true);
      await h.remount();
      assert.equal(h.field('phone').disabled, true); assert.equal(h.field('password').disabled, true);
      await h.run(() => release.resolve());
      assert.equal(h.field('phone').disabled, false); assert.equal(h.field('password').disabled, false);
      await h.input('phone', savedAccounts[1].phone); await h.input('password', 'inert-reopened-after-forget');
      await h.run(() => {});
      assert.equal(h.field('password').value, 'inert-reopened-after-forget');
      assert.equal(h.field('phone').value, savedAccounts[1].phone);
      assert.deepEqual(h.record.payload.loginAccounts.map(row => row.id), [savedAccounts[1].id]);
      assert.equal(h.count('forget'), 1); assert.equal(h.count('password'), 0);
    } finally { release.resolve(); }
  });
}
