import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../core/packages/client/ui-settings-video/package.json', import.meta.url));
const ts = require('typescript'), base = new URL('../../core/packages/client/ui-settings-video/src/client/', import.meta.url);
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const locales = {};
new Function('exports', compile(readFileSync(new URL('locales.ts', base), 'utf8')))(locales);
const tick = () => new Promise(resolve => setImmediate(resolve));
const value = (amount = 1, ownerEpoch = 'owner', revision = 'a'.repeat(64)) =>
  ({ maxConcurrent: amount, effectiveMaxConcurrent: amount, verifiedProviderLimit: null, ownerEpoch, revision });
function nodes(tree, predicate) {
 const result = []; const walk = x => { if (!x || typeof x !== 'object') return; if (predicate(x)) result.push(x); for (const c of [x.props?.children].flat(Infinity)) walk(c); }; walk(tree); return result;
}
const text = x => typeof x === 'string' || typeof x === 'number' ? String(x) : [x?.props?.children].flat(Infinity).map(text).join('');
async function fixture(t, language, options = {}) {
 let cells = [], cursor = 0, effects = [], tree, reads = 0;
 const React = {
  useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = initial; return [cells[i], v => { cells[i] = typeof v === 'function' ? v(cells[i]) : v; }]; },
  useRef(initial) { const i = cursor++; return cells[i] ??= { current: initial }; },
  useEffect(fn, deps) { const i = cursor++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  useLayoutEffect(fn, deps) { return React.useEffect(fn, deps); },
 };
 const jsx = (type, props) => ({ type, props: props ?? {} }), exports = {};
 new Function('require', 'exports', compile(readFileSync(new URL('GenerationSettings.tsx', base), 'utf8')))(id => {
  if (id === 'react') return React;
  if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx };
  if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Button: 'button', Checkbox: 'input' };
  if (id === './Fields.tsx' || id.endsWith('.css') || id === './video-error-messages.ts') return {};
  throw Error('Unexpected module ' + id);
 }, exports);
 const calls = [], labels = locales[language];
 const props = { view: value(), ownerEpoch: 'owner', enabled: true, t: k => labels[k],
  read: async signal => { reads++; return options.read ? options.read(reads, signal) : value(); },
  save: async request => { calls.push(request); return options.save ? options.save(request) : value(request.maxConcurrent, request.ownerEpoch, 'b'.repeat(64)); } };
 const render = () => { cursor = 0; tree = exports.GenerationConcurrencyPreferences(props); for (const effect of effects.splice(0)) effect(); };
 const flush = async () => { await tick(); render(); };
 render(); await flush();
 t.after(() => { for (const cell of cells) cell?.cleanup?.(); });
 return { props, calls, labels, render, flush, get tree() { return tree; },
  amount(s) { nodes(tree, x => x.type === 'input')[0].props.onChange({ currentTarget: { value: s } }); render(); },
  async save() { nodes(tree, x => x.type === 'button' && text(x) === labels.saveGenerationConcurrency)[0].props.onClick(); await flush(); },
  message: () => nodes(tree, x => x.props.role === 'status').map(text),
  effective: () => nodes(tree, x => x.type === 'p' && text(x).startsWith(labels.effectiveConcurrency + ':')).map(text),
  input: () => nodes(tree, x => x.type === 'input')[0].props.value };
}
test('F11 actual concurrency caller reports successful 2/3 saves without claiming effective one or verified provider capacity', async t => {
 for (const [language, amount] of [['zh', 2], ['en', 3]]) await t.test(language, async t => {
  const f = await fixture(t, language); f.amount(String(amount)); await f.save();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].ownerEpoch, 'owner'); assert.equal(f.calls[0].expectedRevision, 'a'.repeat(64));
  assert.equal(f.calls[0].maxConcurrent, amount); assert(f.calls[0].signal instanceof AbortSignal);
  assert.deepEqual(f.effective(), [f.labels.effectiveConcurrency + ': ' + amount]);
  assert.deepEqual(f.message(), [f.labels.generationConcurrencySaved]);
  assert.doesNotMatch(f.message()[0], /实际并发仍为\s*1|effective concurrency remains\s*1/i);
  assert(nodes(f.tree, x => x.type === 'p').some(x => text(x) === f.labels.providerLimitUnknown));
 });
});
test('F11 invalid, conflicting and unconfirmed saves retain original refusal/readback semantics', async t => {
 const invalid = await fixture(t, 'zh'); invalid.amount('1.5'); await invalid.save();
 assert.equal(invalid.calls.length, 0); assert.deepEqual(invalid.message(), [invalid.labels.generationConcurrencyInvalid]);
 const conflict = await fixture(t, 'en', { save: async () => { throw Error('GENERATION_CONCURRENCY_CONFLICT'); }, read: n => value(n === 1 ? 1 : 3, 'owner', n === 1 ? 'a'.repeat(64) : 'c'.repeat(64)) });
 conflict.amount('2'); await conflict.save();
 assert.equal(conflict.calls.length, 1); assert.equal(conflict.input(), '3'); assert.deepEqual(conflict.message(), [conflict.labels.generationConcurrencyConflict]);
 const wrong = await fixture(t, 'zh', { save: async () => value(1) }); wrong.amount('2'); await wrong.save();
 assert.equal(wrong.calls.length, 1); assert.equal(wrong.input(), ''); assert.deepEqual(wrong.message(), [wrong.labels.generationConcurrencyUnavailable, wrong.labels.generationConcurrencySaveFailed]);
});
test('F11 owner changes abort the original pending save and cannot show a late success', async t => {
 let finish;
 const f = await fixture(t, 'en', { save: () => new Promise(resolve => { finish = resolve; }) });
 f.amount('2'); await f.save(); assert.equal(f.calls.length, 1);
 f.props.ownerEpoch = 'other-owner'; f.render();
 assert.equal(f.calls[0].signal.aborted, true);
 finish(value(2)); await f.flush();
 assert.equal(f.input(), ''); assert(!f.message().includes(f.labels.generationConcurrencySaved));
 assert.equal(f.calls.length, 1);
});

