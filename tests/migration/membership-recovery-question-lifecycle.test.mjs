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
// Execute the exact original recovery callback, preserving its builder and response
// consumer. Host composition/transport and read-only membership queries are inert.
function recovery(f) {
 const text = source(root + '/app/membership-runtime.mjs');
 const start = text.indexOf('async (captured, payload, assertCurrent, ctx) => {');
 const end = text.indexOf('\n  });\n  const snapshots', start);
 assert(start > 0 && end > start);
 const failure = { type: 'assistant/failure', requestId: 'request-original', fee: 'UNKNOWN' };
 const events = [structuredClone(failure)], nativeContext = { sessionId: 'session-original', mainTurn: { turn: 3, step: 1 } };
 const original = { requestId: 'request-original', parentTaskId: 'task-original', nativeContext };
 const queries = [], host = { client: { async listDirectRequests() { queries.push('list'); return [original]; }, async recoverRequest(id) { queries.push(id); return { authorization: { status: 'authorized', expiresAt: '2099-01-01T00:00:00Z' }, usage: null }; } } };
 const callback = new Function('host', 'observeMembershipPhase', 'localAcceptanceMode', 'isDeepStrictEqual', 'return (' + text.slice(start, end + 4) + ')')(host, (_phase, fn) => fn(), undefined, isDeepStrictEqual);
 const controller = new AbortController(), listeners = new Map();
 let current = true, request;
 const ctx = { get: () => ({ ask(input) { request = input; return f.start(input.questions, input.signal); } }),
  on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); }, effect(fn) { const cleanup = fn(); return cleanup; } };
 const captured = { membership: { requestId: original.requestId, billingAttemptId: 'attempt-original' }, session: { id: nativeContext.sessionId, append(type, data) { events.push({ type, data }); } }, origin: nativeContext.mainTurn };
 const promise = callback(captured, { signal: controller.signal, turn: 3, step: 1, agent: {} }, () => { if (!current) throw Error('MEMBERSHIP_SESSION_CHANGED'); }, ctx);
 promise.catch(() => {});
 return { promise, queries, events, original, failure, controller, get request() { return request; }, revoke() { current = false; listeners.get('membership-session/display-updated')?.(); } };
}
const nodes = tree => { const out = []; const visit = x => { if (!x || typeof x !== 'object') return; out.push(x); [x.props?.children].flat(Infinity).forEach(visit); }; visit(tree); return out; };
const answer = (pending, selected = ['继续原请求'], extra = {}) => ({ answers: [{ id: pending.questions[0].id, selected, ...extra }] });

test('F10 original Host recovery and actual card submit one explicit choice with original ID/context and retained failure', async t => {
 const f = fixture(t), h = recovery(f); await tick();
 const tree = f.render(), button = nodes(tree).find(n => n.props.children === 'recovery.continue');
 assert(button, 'recovery must have one explicit original-request button');
 assert.equal(nodes(tree).some(n => ['textarea', 'input'].includes(n.type)), false);
 button.props.onClick(); button.props.onClick();
 const result = await h.promise;
 assert.deepEqual(result, h.original); assert.deepEqual(h.events[0], h.failure);
 assert.deepEqual(h.queries, ['list', 'request-original']); assert.equal(f.delegated, 0); assert.equal(f.removed, 1);
 await assert.rejects(f.pending.answer(answer(f.pending)), /settled/);
});

for (const boundary of ['mainView', 'account ABA', 'generation', 'binding', 'signal', 'plugin', 'card', 'host owner']) test('F10 ' + boundary + ' ends the original presentation and cannot delegate or revive a late handler', async t => {
 const f = fixture(t), h = recovery(f); await tick();
 const tree = f.render(), button = nodes(tree).find(n => n.props.children === 'recovery.continue');
 if (boundary === 'mainView') { f.retained.set({ retainedBy: { mainView: 0 } }); f.retained.set({ retainedBy: { mainView: 1 } }); }
 if (boundary === 'account ABA') { f.access.set({ allowed: true, ownerKey: 'member-B', generation: '2' }); f.access.set({ allowed: true, ownerKey: 'member-A', generation: '1' }); }
 if (boundary === 'generation') f.access.set({ allowed: true, ownerKey: 'member-A', generation: '2' });
 if (boundary === 'binding') f.replaceBinding();
 if (boundary === 'signal') h.controller.abort();
 if (boundary === 'plugin') await f.close();
 if (boundary === 'card') f.hs.dispose();
 if (boundary === 'host owner') h.revoke();
 button?.props.onClick();
 const late = await f.pending.answer(answer(f.pending)).then(() => 'answered', () => 'refused');
 assert.equal(late, 'refused'); await assert.rejects(h.promise); assert.equal(f.delegated, 0);
 assert.deepEqual(h.events[0], h.failure); assert.equal(f.removed, 1);
 assert.equal(f.access.listeners + f.list.listeners + f.retained.listeners, 0);
});

test('F10 unavailable or malformed original recovery questions are terminal before another listener can own them', async t => {
 for (const variant of ['missing signal', 'no owner', 'no session', 'multi', 'wrong label', 'two questions']) {
  const f = fixture(t), h = recovery(f); await tick();
  const questions = structuredClone(h.request.questions); f.pending.abort(Error('first fixture closed')); await assert.rejects(h.promise);
  if (variant === 'no owner') f.access.set({ allowed: true, ownerKey: null, generation: '2' });
  if (variant === 'no session') f.ctx.sessions.scopeOf = () => undefined;
  if (variant === 'multi') questions[0].multiSelect = true;
  if (variant === 'wrong label') questions[0].options[1].label = 'new request';
  if (variant === 'two questions') questions.push(structuredClone(questions[0]));
  const result = f.start(questions, variant === 'missing signal' ? null : f.controller.signal);
  await assert.rejects(result); assert.equal(f.delegated, 0);
 }
});

test('F10 malformed selections cannot resume; stop remains one response preserving the original request', async t => {
 for (const variant of ['wrong ID', 'custom', 'skip', 'multi', 'duplicate', 'stop']) {
  const f = fixture(t), h = recovery(f); await tick();
  const value = answer(f.pending);
  if (variant === 'wrong ID') value.answers[0].id = 'membership-recover-other';
  if (variant === 'custom') value.answers[0].custom = 'continue';
  if (variant === 'skip') value.answers[0].selected = [];
  if (variant === 'multi') value.answers[0].selected.push('停止并保留结果');
  if (variant === 'duplicate') value.answers.push(structuredClone(value.answers[0]));
  if (variant === 'stop') value.answers[0].selected = ['停止并保留结果'];
  if (variant === 'stop') { await f.pending.answer(value); assert.equal(await h.promise, undefined); }
  else { await assert.rejects(f.pending.answer(value)); f.pending.abort(Error('invalid selection closed')); await assert.rejects(h.promise); }
  assert.deepEqual(h.events[0], h.failure); assert.deepEqual(h.queries, ['list', 'request-original']); assert.equal(f.delegated, 0);
 }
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

test('F10 a failed current-binding read cannot revive the same question when the read becomes available', async t => {
 const f = fixture(t), h = recovery(f); await tick();
 const binding = f.ctx.sessions.binding;
 f.ctx.sessions.binding = () => { throw Error('binding unavailable'); };
 await assert.rejects(f.pending.answer(answer(f.pending)), /binding unavailable/);
 f.ctx.sessions.binding = binding;
 await assert.rejects(f.pending.answer(answer(f.pending)));
 await assert.rejects(h.promise); assert.equal(f.delegated, 0); assert.deepEqual(h.events[0], h.failure);
});
