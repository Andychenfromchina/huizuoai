import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import * as store from '../../packages/client/store/lib/index.js';
import { MembershipController } from '../../packages/client/ui-membership/lib/index.js';
import { TYPERT } from '../../packages/client/ui-membership/lib/typert.host.js';
import { TypertRegistry } from '../../packages/typert/registry/lib/index.js';
import remoteDefinition from '../../packages/client/ui-membership/lib/typert.remote-client.js';
import { React, domFixture, sourceModules } from './membership-login-task-recovery-r1-fixture.mjs';
import { autofillFixture, savedAccounts } from './saved-login-autofill-r1-fixture.mjs';

const desktop = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const hostRequire = createRequire(new URL('../../packages/client/ui-membership/package.json', import.meta.url));
const { Context } = await import(hostRequire.resolve('@deepseek-ai/cordis'));
function hostFixture(t, owner) {
  const ctx = new Context(), registry = new TypertRegistry(ctx);
  ctx.provide('membershipSession', owner);
  const controller = new MembershipController(ctx);
  registry.register(TYPERT);
  t.after(() => ctx.fiber.dispose());
  return { ctx, controller };
}
function factory(relative, id) {
  const url = new URL(relative, import.meta.url), bytes = readFileSync(url);
  let registration;
  // Same original loader-factory test boundary as r68-media-preflight. The exact
  // emitted file is executed without extracting/replacing its private functions.
  const target = globalThis.window ?? {}, previous = Object.getOwnPropertyDescriptor(target, '__ModuleLoader__');
  Object.defineProperty(target, '__ModuleLoader__', { configurable: true, value: { load(value) {
    assert.equal(registration, undefined); registration = value;
  } } });
  try { new Function('window', bytes.toString('utf8'))(target); }
  finally { if (previous) Object.defineProperty(target, '__ModuleLoader__', previous); else delete target.__ModuleLoader__; }
  assert.equal(registration.id, id); assert.equal(typeof registration.factory, 'function');
  console.log('T5_EMITTED_BINDING ' + JSON.stringify({ path: url.pathname, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
  return registration.factory;
}

const choiceRow = (rows, face) => {
  const found = rows.filter(row => row.service === 'membershipController' && row.method === 'getSavedLoginChoices');
  assert.equal(found.length, 1, `${face}: exactly one actual membership/getSavedLoginChoices descriptor`); return found[0];
};

test('AL17 normal Host, generated Remote and shipped Remote bundle preserve the actual safe choice DTO', async t => {
  const h = await autofillFixture(t, { surface: null });
  const { controller } = hostFixture(t, h.owner);
  const scope = h.owner.getDisplay().operationScope;
  const choices = controller.getSavedLoginChoices(null, scope);
  assert.deepEqual(choices.map(row => row.phone), savedAccounts.map(row => row.phone));
  assert.throws(() => controller.getSavedLoginChoices(savedAccounts[0].memberId, scope));
  assert.throws(() => controller.getSavedLoginChoices(null, scope + '-old'));
  const contributions = [];
  const shipped = factory('../../packages/api/remotes/lib/client.js', '@deepseek-ai/dsh-api-remotes')(
    id => { if (id === 'zod') return hostRequire('zod'); throw Error('unexpected emitted remote dependency ' + id); });
  const dispose = await shipped.apply({ remote: { $mount: async value => { contributions.push(value); return () => {}; } } });
  t.after(dispose);
  for (const row of [choiceRow(TYPERT.invocations, 'normal Host'), choiceRow(remoteDefinition.descriptors, 'generated remote'),
    choiceRow(contributions.flatMap(value => value.descriptors ?? []), 'normal shipped API remote bundle')]) {
    assert.deepEqual(row.parameters.map(value => value.name), ['expectedMemberId', 'expectedScope']);
    assert.equal(row.parameters[0].codec.create().safeParse(null).success, true);
    assert.equal(row.parameters[1].codec.create().safeParse(3).success, false);
    const codec = row.result.create();
    assert.deepEqual(codec.parse(choices), choices);
    for (const value of [undefined, {}, [{ ...choices[0], current: 'false' }], [{ ...choices[0], phone: 13800000101 }]])
      assert.equal(codec.safeParse(value).success, false);
    // Generated z.object projects extra keys; the actual Host rejects them before
    // this boundary. Do not mislabel schema projection as strict-key rejection.
    assert.deepEqual(codec.parse([{ ...choices[0], password: 'inert-extra-secret' }]), [choices[0]]);
  }
  assert.equal(h.count('password'), 0); assert.equal(h.writes, 0);
});

test('AL01/04/17 normal client factory registers the real form and submits through emitted Host/codecs once', { timeout: 5000 }, async t => {
  const h = await autofillFixture(t, { surface: null }), dom = await domFixture(t), cleanups = [], slots = new Map(), provided = new Map();
  const wireCalls = [], wireFailures = [], { ctx: hostContext } = hostFixture(t, h.owner);
  const remote = { $on: () => () => {}, membership: new Proxy({}, { get: (_, method) => async (...args) => {
    const row = TYPERT.invocations.find(value => value.namespace === 'membership' && value.method === method);
    assert.ok(row, 'actual emitted invocation exists');
    const requestArgs = {};
    const decoded = row.parameters.map((parameter, index) => {
      if (args[index] !== undefined) requestArgs[parameter.wire] = args[index];
      return parameter.codec.create().parse(args[index]);
    });
    const invocation = { service: 'membershipController', request: { namespace: 'membership', method, args: requestArgs } };
    // Same Cordis call-derived receiver used by the normal gateway; its real
    // reflection registration and generated strict codec serve getOperation.
    const receiver = hostContext.extend({ invocation }).get('membershipController');
    wireCalls.push(method);
    try { return { ok: true, value: row.result.create().parse(await receiver[method](...decoded)) }; }
    catch (error) {
      wireFailures.push({ method, kind: error.constructor.name, code: error.code, reason: error.details?.reason,
        schemaIssues: error.issues?.map(issue => ({ code: issue.code, path: issue.path })) });
      return { ok: false, error: { code: 'membership/rejected', details: { reason: error.details?.reason ?? error.code } } };
    }
  } }) };
  const connection = { state: store.createSnapshotStore('connected') };
  const uiWorkspace = { rebindOwner: (_, next) => next === h.owner.getDisplay().identity?.memberId, registerDirectoryAccess: () => () => {} };
  const ctx = {
    remote, uiWorkspace, get: name => name === 'connection' ? connection : name === 'uiWorkspace' ? uiWorkspace : undefined,
    provide: (name, value) => provided.set(name, value), on: () => () => {},
    effect: effect => { const dispose = effect(); if (typeof dispose === 'function') cleanups.push(dispose); },
    inject: (names, effect) => { if (names.every(name => name === 'uiWorkspace')) effect(ctx); },
    locale: { register: () => () => {} },
    slots: { inject: (_, register) => register(), register: (descriptor, Component) => { slots.set(descriptor.name, { descriptor, Component }); return () => {}; } },
  };
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup(); });
  const primitives = createRequire(new URL('../../packages/client/ui-primitives/package.json', import.meta.url));
  const { MenuSurface } = sourceModules({ 'react-dom': primitives('react-dom'), clsx: primitives('clsx') })
    ('core/packages/client/ui-primitives/src/MenuSurface.tsx');
  const dependencies = {
    '@deepseek-ai/dsh-client-store': store, react: React, 'react/jsx-runtime': desktop('react/jsx-runtime'), 'react-dom': desktop('react-dom'),
    // Only shell drawing/layout dependencies are inert; no auth/UI form/mirror implementation is replaced.
    '@deepseek-ai/dsh-client-ui-primitives': { MenuSurface, Modal: ({ children }) => children, IconFolderOpenOutlineRegular: () => null, HuizuoLogo: () => null },
    '@deepseek-ai/dsh-client-ui-sidebar/client': { HuizuoLogo: () => null },
  };
  const client = factory('../../packages/client/ui-membership/lib/client.js', '@deepseek-ai/dsh-client-ui-membership')(id => {
    assert.ok(Object.hasOwn(dependencies, id), 'known emitted client dependency'); return dependencies[id];
  });
  client.apply(ctx); await new Promise(setImmediate);
  const slot = slots.get('shell.access'); assert.ok(slot);
  const injected = slot.descriptor.inject(), source = injected.hooks.membership;
  assert.equal(source.getSnapshot().display.status, 'signed_out');
  const useMembership = selector => selector(React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot));
  await dom.render(React.createElement(slot.Component, { useMembership, memberActions: injected.memberActions, t: key => key }));
  const button = text => [...dom.container.querySelectorAll('button')].find(node => node.textContent === text);
  await dom.run(() => dom.Simulate.click(button('member.entry.goLogin')));
  const phone = dom.container.querySelector('input[autocomplete="username"]'); assert.ok(phone);
  const password = dom.container.querySelector('input[autocomplete="current-password"]');
  assert.equal(phone.value, savedAccounts[1].phone);
  assert.equal(password.dataset.savedCredentialReady, 'true'); assert.equal(password.value, '');
  assert.equal(dom.container.querySelector('[role="listbox"]'), null);
  assert.equal(wireCalls.filter(method => method === 'getSavedLoginChoices').length, 1);
  assert.equal(h.count('password'), 0);

  await dom.run(() => dom.Simulate.focus(phone));
  const option = [...dom.container.querySelectorAll('[role="option"]')].find(node => node.textContent.includes(savedAccounts[0].phone));
  assert.ok(option); assert.equal(option.closest('[data-menu-material]')?.getAttribute('data-menu-material'), 'translucent');
  await dom.run(() => dom.Simulate.click(option));
  assert.equal(phone.value, savedAccounts[0].phone); assert.equal(password.value, '');
  assert.equal(password.dataset.savedCredentialReady, 'true'); assert.equal(h.count('password'), 0);
  const agreed = [...dom.container.querySelectorAll('input[type="checkbox"]')]
    .find(node => node.closest('label')?.textContent.includes('member.entry.agreement'));
  await dom.run(() => dom.Simulate.change(agreed, { target: { checked: true } }));
  await dom.run(() => { const form = dom.container.querySelector('form'); dom.Simulate.submit(form); dom.Simulate.submit(form); });
  assert.equal(wireCalls.filter(method => method === 'getSavedLoginChoices').length, 2);
  assert.equal(wireCalls.filter(method => method === 'loginSaved').length, 1); assert.equal(h.count('password'), 1);
  assert.equal(h.usedSavedPassword, true); assert.equal(h.owner.getDisplay().identity?.memberId, savedAccounts[0].memberId);
  console.log('T5_EMITTED_COMPLETION ' + JSON.stringify({ wireCalls, wireFailures,
    displayStatus: source.getSnapshot().display.status, recovery: source.getSnapshot().recovery,
    directory: provided.get('modelDirectoryAccess').getSnapshot() }));
  assert.equal(provided.get('modelDirectoryAccess').getSnapshot().ownerKey, savedAccounts[0].memberId);
});
