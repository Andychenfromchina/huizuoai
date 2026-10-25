import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../core/packages/client/ui-workspace/package.json', import.meta.url));
const ts = require('typescript'), exports = {};
const source = readFileSync(new URL('../../core/packages/client/ui-workspace/src/client/tree.ts', import.meta.url), 'utf8');
new Function('require', 'exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(require, exports);
const { deriveSearchResults } = exports;
const original = '01a08bae-1104-79b1-89e6-675c5dea9270';
function fixture() {
  const summary = (id, extra = {}) => ({ id, displayTitle: 'Original topic', cwd: '/fixture/project', updatedAt: 1,
    retainedBy: {}, running: false, blank: false, origin: 'user', ...extra });
  const rows = [summary(original), summary('archived', { updatedAt: 3 }), summary('blank', { blank: true, retainedBy: { mainView: 1 } }),
    summary('child', { origin: 'subagent' }), summary('newer', { updatedAt: 4 })];
  const list = { ids: rows.map(x => x.id), byId: Object.fromEntries(rows.map(x => [x.id, x])), projectionsBySession: {} };
  list.byId['other-account'] = summary('other-account');
  const search = (query, filter = 'default', content = { items: [], hasMore: false }, limit = 10) =>
    deriveSearchResults(list, [], query, ['archived'], filter, new Map(), content, limit);
  return { list, search };
}
test('F03 actual search finds the full current-account session ID without title or content matches', () => {
  const f = fixture(), before = structuredClone(f.list);
  for (const query of [original, '  ' + original.toUpperCase() + '\n']) {
    const result = f.search(query);
    assert.deepEqual(result.items.map(x => x.id), [original]);
    assert.equal(result.items[0].title, 'Original topic');
    assert.equal(result.items[0].snippet, undefined);
  }
  assert.deepEqual(f.list, before);
});
test('F03 full-ID search retains archive visibility and never creates missing, foreign, blank or subagent rows', () => {
  const f = fixture();
  assert.deepEqual(f.search('archived').items, []);
  for (const filter of ['show', 'only']) assert.deepEqual(f.search('archived', filter).items.map(x => x.id), ['archived']);
  assert.deepEqual(f.search(original, 'only').items, []);
  for (const query of ['missing', 'other-account', 'blank', 'child', original.slice(0, 8), '  ']) assert.deepEqual(f.search(query, 'show').items, [], query);
});
test('F03 existing title/content search keeps recency, deduplication, limit and snippet projection', () => {
  const f = fixture(), content = { items: [{ sessionId: original, snippet: 'First snippet' }, { sessionId: original, snippet: 'Duplicate' }], hasMore: false };
  const result = f.search('original', 'show', content, 2);
  assert.deepEqual(result.items.map(x => x.id), ['newer', 'archived']);
  assert.equal(result.hasMore, true);
  const all = f.search('original', 'show', content);
  assert.equal(all.items.filter(x => x.id === original).length, 1);
  assert.equal(all.items.find(x => x.id === original).snippet, 'First snippet');
});
