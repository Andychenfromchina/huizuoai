import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
const require = createRequire(new URL('../../core/packages/client/ui-settings-video/package.json', import.meta.url));
const ts = require('typescript'), base = new URL('../../core/packages/client/ui-settings-video/src/client/', import.meta.url);
const compile = s => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const tick = () => new Promise(resolve => setImmediate(resolve));
function store(value) { const listeners = new Set(); return { getSnapshot: () => value, set(next) { value = next; for (const fn of listeners) fn(); }, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } }; }
function hooks() {
 let cells = [], cursor = 0, effects = [];
 const React = { useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === 'function' ? initial() : initial; return [cells[i], x => { cells[i] = typeof x === 'function' ? x(cells[i]) : x; }]; },
  useRef(initial) { return cells[cursor++] ??= { current: initial }; },
  useEffect(fn, deps) { const i = cursor++, previous = cells[i]; if (!previous || deps.some((v, j) => v !== previous.deps[j])) effects.push(() => { previous?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  useLayoutEffect(fn, deps) { React.useEffect(fn, deps); },
  createElement(type, props, ...children) { return { type, props: { ...props, children: children.flat(Infinity) } }; },
  useId() { cursor++; return 'plan'; }, useMemo(fn) { cursor++; return fn(); }, useCallback(fn) { cursor++; return fn; } };
 return { React, render(fn) { cursor = 0; const tree = fn(); for (const effect of effects.splice(0)) effect(); return tree; }, dispose() { for (const cell of cells) cell?.cleanup?.(); } };
}
function fixture(t) {
 const hs = hooks(), loaded = new Map(), jsx = (type, props) => ({ type, props: props ?? {} });
 const load = name => {
  if (loaded.has(name)) return loaded.get(name); const exports = {}; loaded.set(name, exports);
  new Function('require', 'exports', compile(readFileSync(new URL(name, base), 'utf8')))(id => {
   if (id === 'react') return hs.React;
   if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
   if (id === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: store };
   if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Button: 'button', Checkbox: 'input' };
   if (id === './SubtitleRatios.tsx') return { SUBTITLE_RATIOS: ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'] };
   if (['./VideoSettings.tsx', './AIConversation.tsx', './VideoSettingsResult.tsx', './portrait.ts', './Fields.tsx'].includes(id) || id.endsWith('.css')) return {};
   if (id.startsWith('./')) return load(id.slice(2)); throw Error('Unexpected ' + id);
  }, exports); return exports;
 };
 const slots = [], calls = [], cleanups = [], access = store({ allowed: true, ownerKey: 'member', generation: 1 });
 const identity = () => ({ ownerKey: access.getSnapshot().ownerKey, ownerEpoch: 'epoch-' + access.getSnapshot().generation, defaultsRevision: 'a'.repeat(64) });
 const concurrency = amount => ({ maxConcurrent: amount, effectiveMaxConcurrent: amount, verifiedProviderLimit: null, ownerEpoch: identity().ownerKey, revision: 'b'.repeat(64) });
 const ctx = { effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); }, on: () => () => {},
  locale: { register: () => () => {}, bind: () => k => k }, slots: { inject(_name, fn) { fn(); }, register(spec, component) { slots.push({ spec, component }); } },
  remote: { $on: () => () => {}, videoSettings: { async call(request, signal) {
   calls.push({ request, signal }); signal?.throwIfAborted();
   if (request.action === 'read') return { ok: true, value: { ok: true, action: 'read', ...identity(), styles: {}, platforms: [], currentTask: null } };
   if (request.action === 'readGenerationConcurrency' || request.action === 'saveGenerationConcurrency') return { ok: true, value: { ok: true, action: request.action, ...identity(), ownerEpoch: identity().ownerKey, generationConcurrency: concurrency(request.maxConcurrent ?? 2) } };
   throw Error('Unexpected write ' + request.action);
  } } }, uiWorkspace: { directoryAccess: access }, sessions: { list: store({ ids: [] }), subscribeStatus: () => () => {} } };
 load('index.ts').apply(ctx); t.after(() => { hs.dispose(); for (const fn of cleanups.reverse()) fn(); });
 return { slots, calls, hs, access, generation: load('GenerationSettings.tsx'), locales: load('locales.ts') };
}
function nodes(tree) { const result = []; const walk = x => { if (!x || typeof x !== 'object') return; result.push(x); for (const c of [x.props?.children].flat(Infinity)) walk(c); }; walk(tree); return result; }
test('O07 actual global plan slot exposes card location and non-plan preferences, with no plan-writing provider', async t => {
 const f = fixture(t), slot = f.slots.find(x => x.spec.name === 'settings.characters.plan');
 const injected = slot.spec.inject();
 for (const name of ['updatePlan', 'uploadReference', 'inspectPlan', 'patch', 'reset', 'copy', 'select', 'applyTask', 'openAI']) assert.equal(name in injected, false, name + ' must not be injected');
 assert.equal(slot.component, f.generation.GenerationPlanLocation); assert.equal(typeof slot.component, 'function');
 assert.equal(slot.spec.children, undefined);
 assert(f.slots.some(x => x.spec.name === 'main')); assert(f.slots.some(x => x.spec.name === 'settings.generation.conversation')); assert(f.slots.some(x => x.spec.name === 'settings.video.conversation'));
 const props = { ...injected, useVideoSettings: select => select(injected.hooks.videoSettings.getSnapshot()), t: k => f.locales.zh[k], active: true, view: 'plan', openSection() {} };
 let tree = f.hs.render(() => slot.component(props)); await tick(); tree = f.hs.render(() => slot.component(props));
 assert(nodes(tree).some(x => typeof x.props.children === 'string' && /视频卡片/.test(x.props.children)));
 assert.equal(nodes(tree).filter(x => ['textarea', 'input', 'select'].includes(x.type)).length, 0);
 const preferences = nodes(tree).find(x => x.type === f.generation.GenerationConcurrencyPreferences);
 assert(preferences); assert.equal(preferences.props.ownerEpoch, 'member');
 assert.equal(typeof preferences.props.read, 'function'); assert.equal(typeof preferences.props.save, 'function');
 assert.deepEqual(f.calls.map(x => x.request.action), ['read']);
 assert.equal(f.calls[0].request.projection, 'metadata'); assert.equal(f.calls[0].request.sessionId, undefined);
 f.access.set({ allowed: true, ownerKey: 'other', generation: 2 }); await tick();
 tree = f.hs.render(() => slot.component(props));
 assert.equal(nodes(tree).find(x => x.type === f.generation.GenerationConcurrencyPreferences).props.ownerEpoch, 'other');
 assert.deepEqual(f.calls.map(x => x.request.action), ['read', 'read'], 'member replacement must not open a generation draft');
 props.active = false; f.hs.render(() => slot.component(props));
 assert.equal(nodes(f.hs.render(() => slot.component(props))).find(x => x.type === f.generation.GenerationConcurrencyPreferences).props.enabled, false);
});
test('O07 actual preference activation reads metadata only and preserves ordinary video defaults entry', async t => {
 const f = fixture(t), actions = f.slots.find(x => x.spec.name === 'settings.characters.plan').spec.inject();
 await actions.activate(); assert.deepEqual(f.calls.map(x => x.request.action), ['read']);
 const view = await actions.readGenerationConcurrency(new AbortController().signal); assert.equal(view.maxConcurrent, 2);
 const saved = await actions.saveGenerationConcurrency({ ownerEpoch: 'member', expectedRevision: view.revision, maxConcurrent: 3, signal: new AbortController().signal });
 assert.equal(saved.effectiveMaxConcurrent, 3);
 assert.deepEqual(f.calls.map(x => x.request.action), ['read', 'readGenerationConcurrency', 'saveGenerationConcurrency']);
 const main = f.slots.find(x => x.spec.name === 'main').spec.inject();
 for (const name of ['activate', 'loadFonts', 'saveDefault', 'readTaskDefaults', 'saveTaskDefaults', 'upload']) assert.equal(typeof main[name], 'function', name);
});

test('O07 original video-card editor saves through the original physical work service and rejects stale owner work and revision', async t => {
 const hook = registerHooks({ resolve(s, c, next) {
  if (s === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true };
  if (s === '@baishang-ai/dsh-media-runtime-darwin-arm64') return { url: new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs', import.meta.url).href, shortCircuit: true };
  return next(s, c);
 } });
 t.after(() => hook.deregister());
 const { VideoWorkStore, digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const { createVideoWorks } = await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const { initialWorkPlan, saveWorkPlan } = await import('../../app/input/packages/dsh-delivery-results/lib/work-plan.js');
 const dir = mkdtempSync(join(tmpdir(), 'card-plan-slot-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
 const owner = { platformOrigin: 'https://plan.invalid', memberId: 'member' }, ownerKey = digest(owner), check = () => {};
 const bindings = { root: dir, captureOwner: () => ({ accountOwner: owner, ownerEpoch: 'epoch', assertCurrent: check }), session: () => null };
 const store = new VideoWorkStore(join(dir, 'video-works'));
 const work = { workId: 'work', displayId: 'work-1', task: { sessionId: 'session', taskId: 'task' }, cwd: dir, grants: {},
  versions: [{ version: 1, kind: 'generate', status: 'FAILED', operationId: 'operation', requestDigest: 'a'.repeat(64), artifacts: [] }] };
 const plan = initialWorkPlan(); plan.shots.push({ id: 'shot1', text: '原方案', voice: 'video', roleId: null, durationSeconds: null, referenceSourceIds: [] });
 saveWorkPlan(work, { expectedRevision: 0, plan }, '2026-10-25T00:00:00Z');
 await store.update(ownerKey, check, state => { state.works.work = work; });
 const service = createVideoWorks({ getBindings: () => bindings }); t.after(() => service.close());
 const hs = hooks(); t.after(() => hs.dispose()); let factory;
 const source = readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8');
 assert.equal(source.split('return module.exports;').length, 2);
 new Function('window', source.replace('return module.exports;', 'module.exports.__planEditor=WorkPlanEditor;return module.exports;'))({ __ModuleLoader__: { load(entry) { factory = entry.factory; } } });
 const client = factory(id => id === 'react' ? hs.React : id === '@deepseek-ai/dsh-client-store' ? { defineStore: x => x } : {});
 let pending;
 const calls = [], props = { t: k => k, workId: 'work', ownerEpoch: 'epoch', readWorks(request, signal, ownerEpoch = props.ownerEpoch) {
  calls.push({ ...request, ownerEpoch }); pending = service.call({ ...request, ownerEpoch }, undefined, signal); return pending;
 } };
 let tree; const render = () => { tree = hs.render(() => client.__planEditor(props)); };
 render(); await pending; await tick(); render();
 const area = nodes(tree).find(x => x.type === 'textarea'); assert(area); area.props.onChange({ target: { value: '卡片修改' } }); render();
 const content = n => typeof n === 'string' ? n : [n?.props?.children].flat(Infinity).map(content).join('');
 const button = nodes(tree).find(x => x.type === 'button' && content(x).includes('保存')); assert(button);
 button.props.onClick({ nativeEvent: { isTrusted: true } }); await pending; await tick(); render();
 const saved = (await store.read(ownerKey, check)).works.work;
 assert.equal(saved.plan.revision, 2); assert.equal(saved.plan.plan.shots[0].text, '卡片修改');
 assert.deepEqual(saved.versions, work.versions); assert.deepEqual(calls.map(x => x.action), ['readPlan', 'savePlan']);
 assert.equal(calls[1].workId, 'work'); assert.equal(calls[1].ownerEpoch, 'epoch'); assert.equal(calls[1].expectedRevision, 1);
 const before = await store.read(ownerKey, check), request = { action: 'savePlan', ownerEpoch: 'epoch', workId: 'work', expectedRevision: 2, plan: saved.plan.plan };
 for (const [change, code] of [[{ ownerEpoch: 'old' }, 'MEMBER_CHANGED'], [{ workId: 'missing' }, 'WORK_NOT_FOUND'], [{ expectedRevision: 1 }, 'PLAN_CONFLICT']]) {
  await assert.rejects(service.call({ ...request, ...change }), error => error.code === code);
  assert.deepEqual(await store.read(ownerKey, check), before);
 }
});
