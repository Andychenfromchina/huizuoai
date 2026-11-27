import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSessionOwner } from '../../app/session-owner.mjs';
import { apply as applyMembershipAdmission } from '../../app/membership-gateway-admission.mjs';
import * as protocol from '../../packages/typert/protocol/lib/index.js';
import { React, domFixture, sourceModules, deferred } from './membership-login-task-recovery-r1-fixture.mjs';
export { deferred };

const origin = 'https://membership.test', expiresAt = '2099-01-01T00:00:00.000Z';
export const savedAccounts = [
  { id: '00000000-0000-4000-8000-000000000101', memberId: 'inert-member-A', phone: '13800000101', password: 'inert-saved-A', lastUsedAt: '2026-11-01T00:00:00.000Z', needsPassword: false },
  { id: '00000000-0000-4000-8000-000000000202', memberId: 'inert-member-B', phone: '13900000202', password: 'inert-saved-B', lastUsedAt: '2026-11-01T01:00:00.000Z', needsPassword: false },
];

// Reuses the existing DOM/actual TS fixture. Only external authentication and the
// already-existing RecordStore boundary are inert; owner, mirror and forms are real.
export async function autofillFixture(t, { surface = 'dialog', accounts = savedAccounts, revocation = 'not_requested' } = {}) {
  const h = { calls: [], notifications: [], diagnostics: [], archives: [], reads: 0, writes: 0,
    record: { kind: 'grant', payload: { origin, signedOut: true, operationId: randomUUID(), revocation, loginAccounts: structuredClone(accounts) } } };
  const client = {
    async passwordLogin(phone, password) {
      h.calls.push({ kind: 'password', phone });
      await h.passwordGate?.();
      if (h.passwordError) throw h.passwordError;
      const account = savedAccounts.find(value => value.phone === phone);
      assert.ok(account, 'synthetic authentication stays within the explicit fixture accounts');
      h.usedSavedPassword = password === account.password;
      return { accessToken: 'inert-token-' + account.memberId, tokenType: 'Bearer', expiresAt,
        user: { id: account.memberId, phone, role: 'member' } };
    },
    async verifySession(token) {
      h.calls.push({ kind: 'verify' });
      if (h.verifyError) throw h.verifyError;
      const account = savedAccounts.find(value => token === 'inert-token-' + value.memberId);
      assert.ok(account);
      return { user: { id: account.memberId, phone: account.phone, role: 'member' }, session: { expiresAt },
        account: { canLogin: true, canTopup: true, effectiveStatus: 'active' },
        wallet: { availableCny: '1', reservedCny: '0' }, access: { code: 'OK', nextAction: 'NONE', topupReason: null } };
    },
    async logoutSession() { h.calls.push({ kind: 'logout' }); },
  };
  h.owner = createSessionOwner({ platformBaseUrl: origin, client,
    onDisplayChanged: (revision, value) => h.notifications.push({ revision, value }),
    onLoginDiagnostic: value => h.diagnostics.push(value),
    archivePriorLogout: async value => { h.archives.push(value); },
    getApiDiagnostic: error => error === h.verifyError ? {operation:'verify_session',kind:'transport',media:'unknown'}
      : error !== h.passwordError ? undefined
      : error?.status === 429 ? {operation:'password_login',kind:'http',httpStatus:429}
      : error?.code === 'MEMBERSHIP_API_FAILED' ? {operation:'password_login',kind:'transport',media:'unknown'} : undefined });
  const native = { storageKind: 'macos-keychain',
    async readRecord(key) { assert.equal(key, 'membership-session/member'); h.reads++; return structuredClone(h.record); },
    async modifyRecord(key, mutate) {
      assert.equal(key, 'membership-session/member');
      const next = await mutate(structuredClone(h.record));
      if (next !== undefined) { h.record = structuredClone(next); h.writes++; h.owner.recordUpdated(key, mutate); }
    },
  };
  await h.owner.attach(native);
  assert.equal(typeof h.owner.getSavedLoginChoices, 'function', 'actual owner interface must exist before behavior execution');
  const require = createRequire(new URL('../../packages/client/ui-primitives/package.json', import.meta.url));
  const { MenuSurface } = sourceModules({ 'react-dom': require('react-dom'), clsx: require('clsx') })('core/packages/client/ui-primitives/src/MenuSurface.tsx');
  const actual = sourceModules({
    '@deepseek-ai/dsh-typert-protocol': protocol,
    '@deepseek-ai/dsh-client-ui-primitives': { MenuSurface, Modal: ({ children }) => children, IconFolderOpenOutlineRegular: () => null },
    './MemberConnectionCheck.tsx': { MemberConnectionCheck: () => null },
    './MemberSurface.tsx': { MemberBrandMark: () => null },
  });
  const { MembershipSessionDisplay } = actual('core/packages/client/ui-membership/src/client/session-display.ts');
  const { MembershipController, safeDisplay, safeOperation } = actual('core/packages/client/ui-membership/src/host.ts');
  h.hostOwner = h.owner;
  // Execute the actual Host projection/admission method with its injected context;
  // this does not claim a running RPC transport or generated codec acceptance.
  h.hostChoices = (expectedMemberId, expectedScope, invocation) =>
    MembershipController.prototype.getSavedLoginChoices.call({ ctx: {
      invocation: invocation ?? { service: 'membershipController', request: {
        namespace: 'membership', method: 'getSavedLoginChoices', args: { expectedMemberId, expectedScope } } },
      get: name => name === 'membershipSession' ? h.hostOwner : undefined,
    } }, expectedMemberId, expectedScope);
  const implementation = { value: h.owner };
  applyMembershipAdmission({
    on() {},
    effect(register) { register(); },
    typertGateway: {
      registerRemoteEventGuard() {},
      registerInvocationGuard(guard) { h.admit = guard; },
    },
    reflect: { _getImpl: () => implementation },
    get: name => name === 'membershipSession' ? h.owner : undefined,
  });
  const remote = {};
  for (const method of ['getDisplay', 'getOperation', 'loginPassword', 'loginSaved', 'forgetSavedAccount', 'logout', 'refresh', 'getSavedLoginChoices']) {
    remote[method] = async (...args) => {
      try {
        const assertCurrent = await h.admit('membership/' + method);
        if (method === 'getSavedLoginChoices') h.calls.push({ kind: 'choices', args });
        if (method === 'loginSaved') h.calls.push({ kind: 'saved', accountId: args[0], expectedOwner: args[1] });
        if (method === 'forgetSavedAccount') h.calls.push({ kind: 'forget', accountId: args[0], expectedOwner: args[1] });
        const result = method === 'getSavedLoginChoices' ? h.hostChoices(...args) : await h.owner[method](...args);
        const value = method === 'getDisplay' ? safeDisplay(result)
          : method === 'getOperation' ? safeOperation(result, args[0]) : result;
        if (method === 'getSavedLoginChoices') await h.choiceGate?.();
        assertCurrent();
        return { ok: true, value };
      } catch (error) { return { ok: false, error: { code: 'membership/rejected', details: { reason: error.code } } }; }
    };
  }
  h.mirror = new MembershipSessionDisplay({ remote: { membership: remote },
    get: name => name === 'connection' ? { state: { getSnapshot: () => 'connected' } } : undefined }, () => true);
  await h.mirror.load();
  h.native = native;
  h.count = kind => h.calls.filter(call => call.kind === kind).length;
  h.operation = method => ({ id: randomUUID(), scope: h.owner.getDisplay().operationScope, method,
    expectedMemberId: h.owner.getDisplay().identity?.memberId ?? null });
  if (surface) {
    const dom = await domFixture(t);
    Object.assign(h, dom);
    const component = surface === 'panel' ? actual('core/packages/client/ui-membership/src/client/MemberSessionPanel.tsx').MemberSessionPanel
      : actual('core/packages/client/ui-membership/src/client/MemberLogin.tsx')[surface === 'workspace' ? 'MemberLoginWorkspace' : 'MemberLoginDialog'];
    assert.equal(typeof h.mirror.getSavedLoginChoices, 'function', 'actual new mirror interface must be present before behavior execution');
    const actions = Object.fromEntries(['getSavedLoginChoices', 'loginPassword', 'loginSaved', 'forgetSavedAccount', 'logout', 'refresh', 'recheck']
      .map(name => [name, h.mirror[name].bind(h.mirror)]));
    const props = { useMembership: selector => selector(React.useSyncExternalStore(h.mirror.source.subscribe, h.mirror.source.getSnapshot, h.mirror.source.getSnapshot)),
      memberActions: actions, t: key => key, onClose: () => { h.closed = true; } };
    h.mount = () => dom.render(React.createElement(component, props));
    if (surface === 'panel') {
      h.openAccountSwitch = () => dom.render(React.createElement(component, {
        ...props, key: h.mirror.directoryAccess.getSnapshot().ownerKey, switching: true,
      }));
    }
    h.remount = async () => { await dom.render(null); await h.mount(); };
    h.field = kind => dom.container.querySelector(kind === 'phone' ? 'input[autocomplete="username"]' : 'input[autocomplete="current-password"]');
    h.input = (kind, value) => dom.run(() => { const node = h.field(kind); assert.ok(node); node.value = value; dom.Simulate.change(node, { target: { value } }); });
    h.focus = () => dom.run(() => dom.Simulate.focus(h.field('phone')));
    h.choose = account => dom.run(() => {
      const option = [...dom.container.querySelectorAll('[role="option"]')].find(node => node.textContent.includes(account.phone));
      assert.ok(option, 'actual option for the exact synthetic phone'); dom.Simulate.click(option);
    });
    h.agree = () => dom.run(() => { const checkbox = [...dom.container.querySelectorAll('input[type="checkbox"]')]
      .find(node => node.closest('label')?.textContent.includes('member.entry.agreement'));
      if (checkbox) dom.Simulate.change(checkbox, { target: { checked: true } }); });
    h.submit = () => dom.run(() => dom.Simulate.submit(dom.container.querySelector('form')));
    await h.mount();
  }
  t.after(async () => { h.mirror.dispose(); await h.owner.dispose(); });
  return h;
}
