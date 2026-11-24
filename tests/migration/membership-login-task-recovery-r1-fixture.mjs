// Reuse r68-t2's actual TypeScript module + ReactDOM/JSDOM test boundary.
// No copied product, Host, profile, public loader, network or credential service.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export const root = fileURLToPath(new URL('../../', import.meta.url));
const coreRoot = root;
const desktop = createRequire(join(coreRoot, 'apps/desktop/package.json'));
const core = createRequire(join(coreRoot, 'package.json'));
const sourceDependencies = createRequire(join(coreRoot, 'packages/client/ui-settings-video/package.json'));
const ts = sourceDependencies('typescript');
export const React = desktop('react');
const store = await import('../../packages/client/store/lib/index.js');
const crypto = await import('../../packages/util/crypto/lib/index.js');
export const sourceBindings = new Map();
process.once('exit', () => console.log('T5_SOURCE_BINDINGS ' + JSON.stringify([...sourceBindings.values()])));
export const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
export function sourceModules(extra = {}) {
  const cache = new Map();
  function actual(path) {
    path = path.startsWith('core/') ? resolve(coreRoot, path.slice(5)) : resolve(root, path);
    if (cache.has(path)) return cache.get(path).exports;
    const bytes = readFileSync(path);
    sourceBindings.set(path, { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    const code = ts.transpileModule(bytes.toString('utf8'), { fileName: path, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    const module = { exports: {} }; cache.set(path, module);
    new Function('require', 'module', 'exports', '__filename', '__dirname', code)(id => {
      if (Object.hasOwn(extra, id)) return extra[id];
      if (id === 'react' || id === 'react/jsx-runtime') return desktop(id);
      if (id === '@deepseek-ai/dsh-client-store') return store;
      if (id === '@deepseek-ai/dsh-util-crypto') return crypto;
      if (id.endsWith('.css')) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (id.startsWith('.') && /\.(ts|tsx)$/.test(id)) return actual(resolve(dirname(path), id));
      throw Error('Unexpected source dependency: ' + id);
    }, module, module.exports, path, dirname(path));
    return module.exports;
  }
  return actual;
}
export async function domFixture(t) {
  const { JSDOM } = core('jsdom');
  const dom = new JSDOM('<!doctype html><div id="test-root"></div>', { url: 'https://fixture.invalid/' });
  const saved = new Map();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const { createRoot } = desktop('react-dom/client'), { Simulate } = desktop('react-dom/test-utils');
  const container = dom.window.document.getElementById('test-root'), mounted = createRoot(container);
  const run = async fn => React.act(async () => { await fn(); await new Promise(setImmediate); });
  t.after(async () => {
    await React.act(async () => mounted.unmount()); dom.window.close();
    for (const [key, value] of saved) {
      if (value) Object.defineProperty(globalThis, key, value); else delete globalThis[key];
    }
  });
  return { container, run, Simulate, render: element => run(() => mounted.render(element)) };
}
export async function loginFixture(t, surface = 'dialog', login) {
  const dom = await domFixture(t), calls = [];
  const state = store.createSnapshotStore({ display: { schemaVersion: 1, status: 'signed_out', revision: 1,
    identity: null, availableCny: null, notificationVersion: 1, identityScope: 'a'.repeat(64) },
    busy: null, recovery: null, loginPending: false, observedIdentityChange: false, error: null });
  const actual = sourceModules({
    '@deepseek-ai/dsh-client-ui-primitives': { Modal: ({ children }) => children, IconFolderOpenOutlineRegular: () => null },
    './MemberConnectionCheck.tsx': { MemberConnectionCheck: () => null },
    './MemberSurface.tsx': { MemberBrandMark: () => null },
  });
  const component = surface === 'dialog' || surface === 'workspace'
    ? actual('core/packages/client/ui-membership/src/client/MemberLogin.tsx')[surface === 'workspace' ? 'MemberLoginWorkspace' : 'MemberLoginDialog']
    : actual('core/packages/client/ui-membership/src/client/MemberSessionPanel.tsx').MemberSessionPanel;
  const memberActions = { loginPassword: (...args) => { calls.push(args); return login?.(...args) ?? Promise.resolve(); } };
  const useMembership = selector => selector(React.useSyncExternalStore(state.subscribe, state.getSnapshot, state.getSnapshot));
  await dom.render(React.createElement(component, { useMembership, memberActions, t: key => key, onClose() {} }));
  const field = kind => dom.container.querySelector(kind === 'phone' ? 'input[autocomplete="username"]' : 'input[autocomplete="current-password"]');
  const input = (kind, value) => dom.run(() => { const node = field(kind); assert.ok(node); node.value = value; dom.Simulate.change(node, { target: { value } }); });
  const agree = () => dom.run(() => { const node = [...dom.container.querySelectorAll('input[type="checkbox"]')]
    .find(control => control.closest('label')?.textContent.includes('member.entry.agreement'));
    if (node) dom.Simulate.change(node, { target: { checked: true } }); });
  return { ...dom, field, input, agree, calls, state,
    submit: () => dom.run(() => dom.Simulate.submit(dom.container.querySelector('form'))),
    update: change => dom.run(() => state.update(change)),
  };
}
