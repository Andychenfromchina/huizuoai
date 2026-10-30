import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { resolve, dirname } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const require = createRequire(root + '/core/packages/client/ui-user-questions/package.json');
const ts = require('typescript');
const base = root + '/core/packages/client/ui-user-questions/src/client/';
const hash = value => createHash('sha256').update(value).digest('hex');
function source(path) {
 const text = readFileSync(path, 'utf8');
 if (process.env.G5_LOAD_LOG) appendFileSync(process.env.G5_LOAD_LOG, JSON.stringify({ pid: process.pid, path, sha256: hash(text), bytes: Buffer.byteLength(text), at: new Date().toISOString() }) + '\n');
 return text;
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function observable(value) {
 const listeners = new Set();
 return { getSnapshot: () => value, set(next) { value = next; for (const fn of listeners) fn(); }, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, get listeners() { return listeners.size; } };
}
function hooks() {
 let cursor = 0; const cells = [], effects = [];
 const React = { useMemo: fn => fn(), useRef(value) { return cells[cursor++] ??= { current: value }; },
  useState(value) { const i = cursor++; if (!(i in cells)) cells[i] = typeof value === 'function' ? value() : value; return [cells[i], next => { cells[i] = typeof next === 'function' ? next(cells[i]) : next; }]; },
  useEffect(fn, deps) { const i = cursor++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); } };
 return { React, render(fn) { cursor = 0; const result = fn(); for (const fn of effects.splice(0)) fn(); return result; }, dispose() { for (const cell of cells) cell?.cleanup?.(); } };
}
function fixture(t) {
 const hs = hooks(), cache = new Map(), jsx = (type, props) => ({ type, props: props ?? {} });
 function load(path) {
  path = resolve(path); if (cache.has(path)) return cache.get(path);
  const exports = {}; cache.set(path, exports);
  const compiled = ts.transpileModule(source(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  new Function('require', 'exports', compiled)(id => {
   if (id === 'react') return hs.React;
   if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
   if (id === 'clsx') return (...xs) => xs.filter(Boolean).join(' ');
   if (id === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy({}, { get: (_o, key) => String(key) });
   if (id === '@deepseek-ai/dsh-client-store') return { defineStore: spec => spec };
   if (id.endsWith('.css')) return new Proxy({}, { get: (_o, key) => String(key) });
   if (id === './PlanReviewPanel.tsx') return { PlanReviewPanel: function PlanReviewPanel() {} };
   if (id.startsWith('.')) return load(resolve(dirname(path), id));
   throw Error('Unexpected import ' + id);
  }, exports); return exports;
 }
 const access = observable({ allowed: true, ownerKey: 'member-A', generation: '1' });
 const retained = observable({ retainedBy: { mainView: 1 } }), list = observable({ byId: {} });
 let binding = {}, listener, carrier, teardown, removed = 0, delegated = 0, slot;
 const cleanups = [];
 const ctx = { sessions: { scopeOf: () => 'session-original', binding: () => binding, retainInfo: () => retained, list }, uiWorkspace: { directoryAccess: access },
  uiSession: { registerPendingInteraction: () => (pending, close) => { carrier = pending; teardown = close; return () => { removed++; }; } },
  remote: { $on(_name, fn) { listener = fn; } }, locale: { register: () => () => {} },
  effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); return () => { cleanup?.(); }; },
  slots: { inject(_name, fn) { fn(); }, register(spec, component) { slot = { spec, component }; } } };
 const mod = load(base + 'index.ts'); mod.apply(ctx);
 const controller = new AbortController();
 const f = { ctx, access, retained, list, hs, controller, mod, load, get slot() { return slot; }, get pending() { return carrier; }, get removed() { return removed; }, get delegated() { return delegated; },
  start(questions, signal = controller.signal) { const promise = listener.call({}, { questions, ...(signal === null ? {} : { signal }) }, async () => { delegated++; return { delegated: true }; }); promise.catch(() => {}); return promise; },
  async close() { await teardown?.(); }, replaceBinding() { binding = {}; list.set({ byId: {} }); }, dispose() { for (const fn of cleanups.splice(0).reverse()) fn(); },
  props() { return { matched: carrier, t: key => key, actions: { clear() {}, replace() {} }, useStore: select => select({ progress: { index: 0, drafts: [] } }) }; },
  render() { const selected = hs.render(() => slot.component(f.props())); return hs.render(() => selected.type(selected.props)); } };
 t.after(() => { hs.dispose(); carrier?.abort(Error('fixture cleanup')); f.dispose(); });
 return f;
}
// Rebased for R69 (UR-14, chat A): R68's F10 recovery question is removed. The Host recovers a failed membership step
// automatically (same request ID, bounded) and records each decision; it never asks the member. The callback below is
// the exact one membership-runtime.mjs passes to the main-turn scope.
function automaticRecovery({ localAcceptanceMode } = {}) {
 const text = source(root + '/app/membership-runtime.mjs');
 const start = text.indexOf('async (captured, payload, step, decision) => {');
 const end = text.indexOf('\n  }, Object.freeze({ createStep:', start);
 assert(start > 0 && end > start, 'the automatic recovery callback moved; update this test (it does not pass by absence)');
 return new Function('localAcceptanceMode', 'return (' + text.slice(start, end + 4) + ')')(localAcceptanceMode);
}
const recoveryInput = () => {
 const events = [];
 const captured = { session: { id: 'session-original', append(type, data) { events.push({ type, data }); } } };
 return { events, captured, payload: { turn: 3, step: 1 } };
};

test('R69 UR-14: a failed membership step is recovered automatically; the decision is recorded and nothing is asked', async () => {
 const { events, captured, payload } = recoveryInput(), callback = automaticRecovery();
 const step = { requestId: 'request-original', outcome() { throw Error('the given decision wins'); } };
 assert.equal(await callback(captured, payload, step, { action: 'retry', reason: 'SERVICE_BUSY' }), undefined);
 assert.deepEqual(events, [{ type: 'request/recovery', data: { sessionId: 'session-original', turn: 3, step: 1,
  requestId: 'request-original', automatic: true, action: 'retry', reason: 'SERVICE_BUSY' } }]);
 const closed = recoveryInput();
 await callback(closed.captured, closed.payload, { requestId: 'request-original', outcome: () => ({ action: 'stop', closed: ['attempt-1'] }) });
 assert.deepEqual(closed.events[0].data, { sessionId: 'session-original', turn: 3, step: 1, requestId: 'request-original',
  automatic: true, action: 'stop', closed: ['attempt-1'] });
 const none = recoveryInput();
 await callback(none.captured, none.payload, { requestId: 'request-original', outcome: () => undefined });
 assert.equal(none.events[0].data.action, 'stop', 'no outcome is recorded as a stop, never as a retry');
});

test('R69 UR-14: strict-local acceptance records nothing', async () => {
 const { events, captured, payload } = recoveryInput();
 await automaticRecovery({ localAcceptanceMode: 'strict-local' })(captured, payload, { requestId: 'r', outcome: () => ({ action: 'retry' }) });
 assert.deepEqual(events, []);
});

test('R69 UR-14: the Host has no recovery question any more (no ask, no continue-original prompt)', () => {
 const text = source(root + '/app/membership-runtime.mjs');
 assert.doesNotMatch(text, /\.ask\(|userQuestions|是否在重新核对原授权后继续当前步骤|继续原请求/u);
 assert.match(text, /createAutoRetryStep/u);
});

test('F10 ordinary generic and plan-review delegation, session drafts and original choice remain intact', async t => {
 for (const plan of [false, true]) {
  const f = fixture(t), question = { id: 'ordinary', question: 'Choose', options: [{ label: 'yes' }], ...(plan ? { intent: { kind: 'plan-review', approve: 'yes' }, detail: 'Original plan' } : {}) };
  const result = f.start([question]); assert.equal(f.pending.kind, plan ? 'plan-review' : 'question');
  const store = f.slot.spec.store, draft = store.init(); store.actions.replace(draft, f.pending.key, { index: 0, drafts: [{ selected: ['yes'], custom: '', skipped: false }] });
  store.actions.clear(draft, 'foreign'); assert.equal(draft.requestKey, f.pending.key);
  await f.close(); assert.deepEqual(await result, { delegated: true }); assert.equal(f.delegated, 1);
  const second = f.start([question]); await f.pending.answer({ answers: [{ id: 'ordinary', selected: ['yes'] }] });
  assert.deepEqual(await second, { answers: [{ id: 'ordinary', selected: ['yes'] }] });
 }
});
