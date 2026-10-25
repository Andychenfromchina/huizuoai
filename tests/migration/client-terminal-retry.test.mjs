// Exercise the validator actually inlined into the built browser artifact.
// Expose only its private function in memory; no app, Host, or service is started.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('built client accepts terminal retry and rejects invalid retry metadata', () => {
const source = readFileSync(new URL('../../core/packages/api/session-controller/lib/client.js', import.meta.url), 'utf8');
assert.equal(source.split('return module.exports;').length, 2);
let factory;
runInNewContext(source.replace('return module.exports;',
  'module.exports.__validate = assertSessionWireEvent; return module.exports;'), {
  window: { __ModuleLoader__: { load(entry) { factory = entry.factory; } } },
});
assert.equal(typeof factory, 'function');
const validate = factory(id => {
  if (id === '@deepseek-ai/dsh-api-gateway/client') return { RemoteJournalStream: class {} };
  return {};
}).__validate;
const event = { type: 'request/recovery', seq: 9, time: 1000, data: {
  sessionId: 'session-test', turn: 1, step: 1, requestId: 'request-original', membershipPhases: [],
  terminalRetry: { version: 1, intentId: 'intent-original', failedEndSeq: 8,
    userMessageId: 'user-original', userMessageSeq: 2, nextTurn: 2,
    oldAuthorizationStatus: 'unknown', oldFees: 'UNKNOWN' },
} };
validate(event);
for (const mutate of [
  r => { r.oldFees = 'ZERO'; },
  r => { r.version = 2; },
  r => { r.prompt = 'hidden'; },
  r => { r.nextTurn = 3; },
]) {
  const invalid = structuredClone(event);
  mutate(invalid.data.terminalRetry);
  assert.throws(() => validate(invalid), /invalid terminal retry/);
}
});

// F15: load the actual TSX caller in memory. Hook/event collaborators are inert;
// an isTrusted fixture exercises the boundary, not a native device click.
async function retryViewFixture() {
  const { createRequire } = await import('node:module');
  const dependency = createRequire(new URL('../../core/packages/client/ui-chat/package.json', import.meta.url));
  const ts = dependency('typescript');
  let cursor = 0, effects = [], revision = 0, tree;
  const cells = [], calls = [];
  const react = {
    Fragment: 'fragment', memo: fn => fn,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = initial; return [cells[i], value => { cells[i] = value; }]; },
    useRef(initial) { const i = cursor++; return cells[i] ??= { current: initial }; },
    useEffect(fn, deps) { const i = cursor++, previous = cells[i]; if (!previous || deps.some((x, j) => x !== previous.deps[j])) effects.push(() => { previous?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
    useSyncExternalStore(_subscribe, snapshot) { cursor++; return snapshot(); },
    useMemo: fn => fn(),
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const source = readFileSync(new URL('../../core/packages/client/ui-chat/src/client/chat/MessageItem.tsx', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  new Function('require', 'exports', output)(id => {
    if (id === 'react') return react;
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (id.endsWith('.css')) return {};
    if (['./CompactionItem.tsx', './ContextInjectionRow.tsx', './MessageIconActions.tsx', './membership-failure.ts', '@deepseek-ai/dsh-client-ui-primitives'].includes(id)) return {};
    throw Error('Unexpected TSX dependency: ' + id);
  }, exports);
  let resolveRetry;
  const retryFailedTurn = async request => {
    calls.push(request);
    if (request.action === 'inspect') return { available: true, consumed: false, offerId: 'offer-original', requestId: 'request-original', userMessageId: 'user-original' };
    return new Promise(resolve => { resolveRetry = resolve; });
  };
  const props = { node: { data: { code: 'TRANSPORT', seq: 8 } }, t: x => x, retryFailedTurn,
    retryEvents: { subscribe: () => () => {}, getSnapshot: () => revision } };
  const render = () => { cursor = 0; tree = exports.TurnErrorNodeView(props); for (const effect of effects.splice(0)) effect(); return tree; };
  const flush = async () => { await new Promise(resolve => setImmediate(resolve)); render(); };
  const button = () => {
    const visit = node => node?.type === 'button' ? node : (Array.isArray(node?.props?.children) ? node.props.children : [node?.props?.children]).filter(Boolean).map(x => typeof x === 'object' ? visit(x) : null).find(Boolean);
    return visit(tree);
  };
  render(); await flush();
  return { calls, button, flush, render, changeIdentity() { revision++; render(); },
    finish() { resolveRetry?.({ available: false, consumed: true }); },
    dispose() { for (const cell of cells) cell?.cleanup?.(); } };
}

test('F15 actual retry caller refuses synthetic and missing events', async t => {
  for (const [name, event] of [['missing', undefined], ['synthetic', { isTrusted: false }]]) await t.test(name, async () => {
    const view = await retryViewFixture();
    try { view.button().props.onClick(event); assert.equal(view.calls.filter(x => x.action === 'retry').length, 0); }
    finally { view.finish(); view.dispose(); }
  });
});

test('F15 actual retry caller sends one trusted original request and rejects stale lifetime', async t => {
  await t.test('trusted and concurrent duplicate', async () => {
    const view = await retryViewFixture();
    try {
      const click = view.button().props.onClick;
      click({ isTrusted: true }); click({ isTrusted: true });
      assert.deepEqual(view.calls.filter(x => x.action === 'retry'), [{ action: 'retry', failedEndSeq: 8, offerId: 'offer-original', requestId: 'request-original', userMessageId: 'user-original' }]);
      view.finish(); await view.flush();
    } finally { view.dispose(); }
  });
  await t.test('identity revision invalidates retained caller', async () => {
    const view = await retryViewFixture();
    try { const click = view.button().props.onClick; view.changeIdentity(); click({ isTrusted: true }); assert.equal(view.calls.filter(x => x.action === 'retry').length, 0); }
    finally { view.finish(); view.dispose(); }
  });
});
