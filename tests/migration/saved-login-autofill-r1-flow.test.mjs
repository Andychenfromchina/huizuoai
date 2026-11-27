import test from 'node:test';
import assert from 'node:assert/strict';
import { autofillFixture, savedAccounts, deferred } from './saved-login-autofill-r1-fixture.mjs';

test('guest login prefills the most recent saved account and submits only on user action', async t => {
  const h = await autofillFixture(t, { surface: 'workspace' });
  assert.equal(h.count('choices'), 0);
  await h.run(() => h.Simulate.click([...h.container.querySelectorAll('button')]
    .find(node => node.textContent === 'member.entry.goLogin')));

  const recent = savedAccounts[1];
  assert.equal(h.field('phone').value, recent.phone);
  assert.equal(h.field('password').dataset.savedCredentialReady, 'true');
  assert.equal(h.field('password').value, '');
  assert.equal(h.container.querySelector('[role="listbox"]'), null);
  assert.equal(h.count('choices'), 1);
  assert.equal(h.count('password'), 0);
  assert.equal(h.container.querySelector('button[type="submit"]').disabled, true);

  await h.agree(); await h.submit();
  assert.equal(h.count('saved'), 1);
  assert.equal(h.count('password'), 1);
  assert.equal(h.usedSavedPassword, true);
  assert.equal(h.owner.getDisplay().identity?.memberId, recent.memberId);
  assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey, recent.memberId);
});

test('guest login shows the latest phone alone when its saved password needs to be entered again', async t => {
  const recent = { ...savedAccounts[1], needsPassword: true };
  const h = await autofillFixture(t, { accounts: [savedAccounts[0], recent] });
  assert.equal(h.field('phone').value, recent.phone);
  assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
  assert.equal(h.field('password').value, '');
  await h.agree(); await h.submit();
  assert.equal(h.count('saved'), 0);
  assert.equal(h.count('password'), 0);
});

test('late initial prefill preserves an account the user has started typing', async t => {
  const h = await autofillFixture(t, { surface: 'workspace' });
  const reply = deferred(); t.after(() => reply.resolve());
  h.choiceGate = () => reply.promise;
  await h.run(() => h.Simulate.click([...h.container.querySelectorAll('button')]
    .find(node => node.textContent === 'member.entry.goLogin')));
  assert.equal(h.count('choices'), 1);
  await h.input('phone', savedAccounts[0].phone);
  await h.input('password', 'inert-typed-draft');
  await h.run(() => reply.resolve());
  assert.equal(h.field('phone').value, savedAccounts[0].phone);
  assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
  assert.equal(h.field('password').value, 'inert-typed-draft');
  assert.equal(h.container.querySelector('[role="listbox"]'), null);
  assert.equal(h.count('password'), 0);
});

for (const surface of ['dialog', 'panel']) {
  test(`AL01/04/17 ${surface}: focus only reads safe choices; Enter chooses, original submit uses one saved credential`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface });
    const reads = h.reads, beforeFocus = surface === 'dialog' ? 1 : 0;
    assert.equal(h.count('choices'), beforeFocus); assert.equal(h.count('password'), 0);
    await h.agree(); await h.focus();
    assert.equal(h.count('choices'), beforeFocus + 1); assert.equal(h.reads, reads);
    assert.equal(h.count('password'), 0); assert.equal(h.count('verify'), 0);
    const options = [...h.container.querySelectorAll('[role="option"]')];
    assert.equal(options.length, 2); assert.ok(options[0].textContent.includes(savedAccounts[1].phone));
    let prevented = false;
    await h.run(() => h.Simulate.keyDown(h.field('phone'), { key: 'Enter', preventDefault() { prevented = true; } }));
    assert.equal(prevented, true);
    assert.equal(h.field('phone').value, savedAccounts[1].phone);
    assert.equal(h.field('password').dataset.savedCredentialReady, 'true');
    assert.equal(h.field('password').value, '');
    assert.equal(h.field('password').type, 'password');
    assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 0);
    const entered = deferred(), release = deferred();
    h.passwordGate = async () => { entered.resolve(); await release.promise; };
    t.after(() => release.resolve());
    await h.run(() => { const form = h.container.querySelector('form'); h.Simulate.submit(form); h.Simulate.submit(form); });
    await entered.promise;
    assert.equal(h.count('saved'), 1); assert.equal(h.count('password'), 1);
    assert.equal(h.calls.find(call => call.kind === 'saved').accountId, savedAccounts[1].id);
    await h.run(() => release.resolve());
    assert.equal(h.usedSavedPassword, true);
    assert.equal(h.owner.getDisplay().identity?.memberId, savedAccounts[1].memberId);
    assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey, savedAccounts[1].memberId);
  });

  test(`AL06 ${surface}: changing a saved phone removes its opaque credential, not a later manual draft`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface }); await h.focus(); await h.choose(savedAccounts[0]);
    await h.input('phone', savedAccounts[1].phone);
    assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
    assert.equal(h.field('password').value, '');
    await h.agree(); await h.submit(); assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 0);
    await h.input('password', 'inert-new-manual'); await h.input('phone', savedAccounts[0].phone);
    assert.equal(h.field('password').value, 'inert-new-manual');
    await h.submit(); assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 1);
    assert.equal(h.usedSavedPassword, false);
  });

  test(`AL06/10 ${surface}: manual password replaces only the draft and failed authentication preserves saved records`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface }); await h.focus(); await h.choose(savedAccounts[0]);
    const retained = structuredClone(h.record.payload.loginAccounts);
    await h.input('password', 'inert-wrong-new-password'); await h.agree();
    h.passwordError = Object.assign(new Error('inert rejected'), { code: 'MEMBER_CREDENTIALS_INVALID', status: 401 });
    await h.submit();
    assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 1);
    assert.deepEqual(h.record.payload.loginAccounts, retained);
    assert.equal(h.field('password').value, 'inert-wrong-new-password');
    assert.deepEqual([...h.container.querySelectorAll('[role="alert"]')].map(node => node.textContent), ['member.error.MEMBERSHIP_LOGIN_CREDENTIALS_INVALID']);
  });

  test(`AL07 ${surface}: a late choice response cannot refill edited phone/password`, { timeout: 5000 }, async t => {
    const release = deferred(), h = await autofillFixture(t, { surface });
    h.choiceGate = () => release.promise; t.after(() => release.resolve());
    await h.focus(); assert.equal(h.count('choices'), surface === 'dialog' ? 2 : 1);
    assert.equal(h.field('password').dataset.savedCredentialReady, surface === 'dialog' ? 'true' : undefined);
    await h.input('phone', savedAccounts[1].phone); await h.input('password', 'inert-newer-draft');
    await h.run(() => release.resolve());
    assert.equal(h.field('phone').value, savedAccounts[1].phone);
    assert.equal(h.field('password').value, 'inert-newer-draft');
    assert.equal(h.container.querySelector('[role="listbox"]') === null, true);
    assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
    assert.equal(h.count('password'), 0);
  });

  test(`AL10 ${surface}: rejected saved password is marked unusable, with one failure and no automatic retry`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface }); await h.focus(); await h.choose(savedAccounts[0]); await h.agree();
    const retained = structuredClone(h.record.payload.loginAccounts);
    h.passwordError = Object.assign(Error('inert reset password'), { code: 'MEMBER_CREDENTIALS_INVALID', status: 401 });
    await h.submit();
    assert.equal(h.count('saved'), 1); assert.equal(h.count('password'), 1);
    const [changed, other] = h.record.payload.loginAccounts;
    assert.equal(changed.password, retained[0].password); assert.equal(changed.needsPassword, true);
    assert.deepEqual(other, retained[1]);
    assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
    assert.deepEqual([...h.container.querySelectorAll('[role="alert"]')].map(node => node.textContent), ['member.error.MEMBERSHIP_LOGIN_CREDENTIALS_INVALID']);
    await h.input('password', 'inert-correctable-manual');
    assert.equal(h.field('password').value, 'inert-correctable-manual'); assert.equal(h.count('password'), 1);
  });

  test(`AL10/12 ${surface}: network-unknown saved submit keeps the original operation and blocks automatic retry/rebind`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface }); await h.focus(); await h.choose(savedAccounts[0]); await h.agree();
    const retained = structuredClone(h.record.payload.loginAccounts);
    h.passwordError = Object.assign(Error('inert network unknown'), { code: 'MEMBERSHIP_API_FAILED' });
    await h.submit();
    assert.equal(h.count('saved'), 1); assert.equal(h.count('password'), 1);
    assert.deepEqual(h.record.payload.loginAccounts, retained);
    assert.equal(h.mirror.source.getSnapshot().recovery, 'operation_unconfirmed');
    assert.equal(h.mirror.directoryAccess.getSnapshot().allowed, false);
    const check = [...h.container.querySelectorAll('button')].find(button => button.textContent ===
      (surface === 'dialog' ? 'member.entry.checkLoginStatus' : 'member.checkOperation'));
    if (surface === 'dialog') {
      assert.doesNotMatch(h.container.textContent, /member\.recovery\.(operation_unconfirmed|passwordTransport)/);
      assert.ok(check && check === h.container.querySelector('form')?.lastElementChild);
      assert.equal(check?.type, 'button');
      assert.equal(h.container.querySelector('button[type="submit"]'), null);
    } else {
      assert.match(h.container.textContent, /member\.recovery\.operation_unconfirmed/);
      assert.match(h.container.textContent, /member\.recovery\.passwordTransport/);
    }
    assert.ok(check); assert.equal(check.disabled, false);
    await h.run(() => h.Simulate.click(check));
    assert.equal(h.mirror.source.getSnapshot().recovery, 'operation_unconfirmed');
    await h.submit(); assert.equal(h.count('saved'), 1); assert.equal(h.count('password'), 1);
  });

  test(`AL07/12 ${surface}: closing/reopening drops old choice completion and preserves the new entry draft`, { timeout: 5000 }, async t => {
    const release = deferred(), h = await autofillFixture(t, { surface });
    h.choiceGate = () => release.promise; t.after(() => release.resolve());
    await h.focus(); await h.remount();
    await h.input('phone', savedAccounts[1].phone); await h.input('password', 'inert-reopened-draft');
    await h.run(() => release.resolve());
    assert.equal(h.field('phone').value, savedAccounts[1].phone);
    assert.equal(h.field('password').value, 'inert-reopened-draft');
    assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
    assert.equal(h.count('password'), 0); assert.equal(h.container.querySelector('[role="listbox"]') === null, true);
  });

  test(`AL08 ${surface}: needs-password choice fills only its exact phone`, { timeout: 5000 }, async t => {
    const accounts = savedAccounts.map(account => ({ ...account, needsPassword: true }));
    const h = await autofillFixture(t, { surface, accounts }); await h.focus(); await h.choose(savedAccounts[0]);
    assert.equal(h.field('phone').value, savedAccounts[0].phone);
    assert.equal(h.field('password').value, '');
    assert.equal(h.field('password').dataset.savedCredentialReady, undefined);
    await h.agree(); await h.submit(); assert.equal(h.count('saved'), 0); assert.equal(h.count('password'), 0);
  });

  test(`AL13 ${surface}: secondary management forgets only the explicitly confirmed local account`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface }); await h.focus();
    const button = text => [...h.container.querySelectorAll('button')].find(node => node.textContent === text);
    await h.run(() => h.Simulate.click(button('member.saved.manage')));
    assert.equal(h.count('forget'), 0);
    const rows = [...h.container.querySelectorAll('button')].filter(node => node.textContent === 'member.remember.forget');
    const selected = rows.find(node => node.parentElement.textContent.includes(savedAccounts[0].phone));
    assert.ok(selected); await h.run(() => h.Simulate.click(selected));
    assert.equal(h.count('forget'), 0);
    await h.run(() => { h.Simulate.click(button('member.saved.confirm')); h.Simulate.click(button('member.saved.confirm')); });
    assert.equal(h.count('forget'), 1);
    assert.equal(h.calls.find(call => call.kind === 'forget').accountId, savedAccounts[0].id);
    assert.deepEqual(h.record.payload.loginAccounts.map(account => account.id), [savedAccounts[1].id]);
    assert.equal(h.count('password'), 0); assert.equal(h.count('logout'), 0);
  });

  test(`AL16 ${surface}: mouse-down, Escape, keyboard management and outside blur do not authenticate`, { timeout: 5000 }, async t => {
    const h = await autofillFixture(t, { surface }); await h.focus();
    let prevented = false;
    const option = h.container.querySelector('[role="option"]'); assert.ok(option);
    await h.run(() => h.Simulate.mouseDown(option, { preventDefault() { prevented = true; } }));
    assert.equal(prevented, true); assert.equal(h.count('password'), 0);
    await h.run(() => h.Simulate.keyDown(h.field('phone'), { key: 'Escape' }));
    assert.equal(h.container.querySelector('[role="listbox"]') === null, true);
    await h.focus(); await h.run(() => h.Simulate.keyDown(h.field('phone'), { key: 'Tab' }));
    assert.equal(document.activeElement?.hasAttribute('data-manage-saved'), true);
    await h.run(() => h.Simulate.blur(h.field('phone'), { relatedTarget: h.field('password') }));
    assert.equal(h.container.querySelector('[role="listbox"]') === null, true); assert.equal(h.count('password'), 0);
  });
}

test('AL17 actual panel secondary switch binds B then A only on the original submit and exact owner evidence', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'panel' });
  await h.focus(); await h.choose(savedAccounts[0]); await h.submit();
  assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey, savedAccounts[0].memberId);
  for (const [previous, next] of [[savedAccounts[0], savedAccounts[1]], [savedAccounts[1], savedAccounts[0]]]) {
    const before = h.count('password');
    await h.openAccountSwitch(); await h.focus(); await h.choose(next);
    assert.equal(h.count('password'), before);
    assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey, previous.memberId);
    assert.equal(h.field('phone').value, next.phone); assert.equal(h.field('password').value, '');
    await h.submit();
    assert.equal(h.count('password'), before + 1);
    assert.deepEqual(h.calls.filter(call => call.kind === 'saved').at(-1), { kind: 'saved', accountId: next.id, expectedOwner: previous.memberId });
    assert.equal(h.owner.getDisplay().identity?.memberId, next.memberId);
    assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey, next.memberId);
  }
});

test('explicit switch with a typed password restores workspace access after the verified owner change', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: 'panel' });
  const [previous, target] = savedAccounts;
  await h.focus(); await h.choose(previous); await h.submit();
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed, true);
  await h.openAccountSwitch();
  await h.input('phone', target.phone); await h.input('password', target.password);
  assert.equal(h.owner.getDisplay().identity.memberId, previous.memberId);
  const before = h.count('password');
  await h.submit();
  assert.equal(h.count('password'), before + 1);
  assert.equal(h.owner.getDisplay().identity.memberId, target.memberId);
  assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey, target.memberId);
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed, true);
});

test('one explicit submit acknowledges the exact prior marker and a rejected attempt needs no separate confirmation', async t => {
  const h=await autofillFixture(t,{surface:'dialog',revocation:'unconfirmed'});
  const oldOperation=h.record.payload.operationId;
  assert.doesNotMatch(h.container.textContent, /member\.logout\.unconfirmed|member\.error\.MEMBERSHIP_PHONE_INVALID/);
  assert.ok(h.field('phone'));
  assert.equal(h.container.querySelector('button[type="submit"]').disabled,true);
  await h.input('phone', savedAccounts[0].phone); await h.input('password','inert-manual'); await h.agree();
  h.passwordError=Object.assign(new Error('inert rate limit'),{status:429});
  await h.submit();
  assert.equal(h.count('password'),1);
  assert.equal(h.record.payload.operationId,oldOperation);
  assert.equal(h.record.payload.revocation,'unconfirmed');
  assert.equal(h.archives[0].remoteOutcome,'unconfirmed');
  assert.equal(h.field('password').value,'');
  assert.equal(h.field('phone').value,savedAccounts[0].phone);
  assert.match(h.container.textContent,/member\.error\.MEMBERSHIP_LOGIN_RATE_LIMITED/);
  h.passwordError=undefined;
  await h.input('password','inert-manual');
  await h.submit();
  assert.equal(h.count('password'),2);
  assert.equal(h.count('logout'),0);
  assert.equal(h.owner.getDisplay().identity?.memberId,savedAccounts[0].memberId);
});

test('an unconfirmed credential commit keeps access closed and explains the storage failure without repeating password auth', async t => {
  const h=await autofillFixture(t,{surface:'dialog'});
  const modify=h.native.modifyRecord;
  h.native.modifyRecord=(key, mutate)=>modify(key,async record=>{
    const next=await mutate(record);
    if (next?.payload.accessToken) throw new Error('inert storage write failure');
    return next;
  });
  await h.input('phone',savedAccounts[0].phone); await h.input('password','inert-manual'); await h.agree();
  await h.submit();
  assert.match(h.container.textContent,/member\.recovery\.credentialCommit/);
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);
  assert.equal(h.owner.getDisplay().identity,null);
  assert.equal(h.count('password'),1);
  assert.equal(h.count('verify'),1);
  await h.submit();
  assert.equal(h.count('password'),1);
});

test('Retry connection uses the retained grant end to end and does not post credentials', async t => {
  const h=await autofillFixture(t,{surface:'dialog'});
  await h.input('phone',savedAccounts[0].phone); await h.input('password','inert-manual'); await h.agree();
  await h.submit();
  const record=structuredClone(h.record);
  h.verifyError=Object.assign(new Error('inert restore transport failure'),{code:'MEMBERSHIP_API_FAILED'});
  await h.run(()=>h.mirror.refresh(savedAccounts[0].memberId));
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,false);
  assert.deepEqual(h.record,record);
  const retry=[...h.container.querySelectorAll('button')].find(button=>button.textContent==='member.entry.retryConnection');
  assert.ok(retry);
  h.verifyError=undefined;
  await h.run(()=>h.Simulate.click(retry));
  assert.equal(h.mirror.directoryAccess.getSnapshot().allowed,true);
  assert.equal(h.mirror.directoryAccess.getSnapshot().ownerKey,savedAccounts[0].memberId);
  assert.deepEqual(h.record,record);
  assert.equal(h.count('password'),1);
});
