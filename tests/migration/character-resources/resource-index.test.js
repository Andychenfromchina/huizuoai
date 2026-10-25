import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildResourceIndex, parseResourceJson, queryResourceIndex, resourceGroup, RESOURCE_LIMITS } from '../../../app/input/packages/dsh-character-settings/lib/resource-index.js';

const fixture = (count = 3) => ({ catalog: { groups: Array.from({ length: count }, (_, n) => ({ group_id: `g-${n}`, name: n % 2 ? '同名角色' : '目录角色',
  metadata: { Age: 18 + n % 83, Gender: n % 2 ? '女' : '男', Country: `地区${n % 100}`, Occupation: '教师', Temperament: '' },
  images: [{ asset_id: `first-${n}` }, { asset_id: `second-${n}` }] })) },
  manifest: { assets: Array.from({ length: count }, (_, n) => ['first', 'second'].map(prefix => ({ asset_id: `${prefix}-${n}`, group_id: `g-${n}`,
    image_file: `thumbnails-only/${prefix}-${n}.png`, image_metadata: { sha256: 'a'.repeat(64), bytes: 50, width: 192, height: 256, mime_type: 'image/png' } }))).flat() } });

test('second asset ID selects group and matchedAssetIds without changing default', () => {
  const index = buildResourceIndex(fixture());
  const page = queryResourceIndex(index, { query: 'second-1' });
  assert.equal(page.total, 1); assert.deepEqual(page.items[0].matchedAssetIds, ['second-1']);
  assert.equal(page.items[0].images[0].assetId, 'first-1');
  assert.equal(page.items[0].distributionRights, 'NOT_CLEARED');
  assert.equal(resourceGroup(index, 'g-1').item.images.length, 2);
});
test('bounded snapshot hashing preserves canonical JSON revisions and persisted validation', () => {
  for (const count of [0, 1, 31]) {
    const source = fixture(count);
    if (count) { source.catalog.groups[0].name = '角色 "quoted" \\ 路径 😀'; source.catalog.groups[0].metadata.Temperament = '\u2028\u2029'; }
    const index = buildResourceIndex(source), { revision, ...payload } = index;
    assert.equal(revision, createHash('sha256').update(JSON.stringify(payload)).digest('hex'));
    assert.equal(queryResourceIndex(JSON.parse(JSON.stringify(index))).total, count);
    if (count) {
      const altered = structuredClone(index); altered.groups[0].name += ' changed';
      assert.throws(() => queryResourceIndex(altered), { code: 'RESOURCE_MANIFEST_INVALID' });
    }
  }
});
test('facets are full-index, same names and same hash do not merge groups', () => {
  const index = buildResourceIndex(fixture(4));
  const page = queryResourceIndex(index, { filters: { gender: '男' }, pageSize: 1 });
  assert.equal(page.total, 2); assert.deepEqual(new Set(page.facets.gender), new Set(['女', '男']));
  assert.equal(page.facets.country.length, 4); assert.equal(page.facetsScope, 'FULL_INDEX');
  assert.equal(queryResourceIndex(index, { query: '同名角色' }).total, 2);
  page.items[0].tags.gender = 'MUTATED'; page.facets.gender.length = 0;
  assert.equal(resourceGroup(index, 'g-0').item.tags.gender, '男');
  assert.equal(queryResourceIndex(index).facets.gender.length, 2);
});
test('NFKC, lowercase and surrounding whitespace cover names, group IDs, asset IDs and tags', () => {
  const source = fixture();
  source.catalog.groups[1].name = 'Ｃａｆｅ\u0301 职员';
  source.catalog.groups[1].metadata.Occupation = 'Ｏｆｆｉｃｅ';
  const index = buildResourceIndex(source);
  for (const query of [' café ', 'ＣＡＦÉ', 'Ｇ－１', ' OFFICE ', 'ＳＥＣＯＮＤ－１']) {
    const result = queryResourceIndex(index, { query });
    assert.equal(result.total, 1, query); assert.equal(result.items[0].groupId, 'g-1', query);
  }
  const hit = queryResourceIndex(index, { query: ' ＳＥＣＯＮＤ－１ ' }).items[0];
  assert.deepEqual(hit.matchedAssetIds, ['second-1']); assert.equal(hit.images[0].assetId, 'first-1');
});
test('all five exact filters combine with search; null and unknown values never invent labels', () => {
  const source = fixture(4);
  source.catalog.groups[0].metadata = { Gender: '女', Age: 0, Country: '中国', Occupation: '教师', Temperament: '沉稳' };
  source.catalog.groups[1].metadata = { ...source.catalog.groups[0].metadata, Age: 18 };
  source.catalog.groups[2].metadata = { Gender: null, Age: null, Country: null, Occupation: null, Temperament: null };
  source.catalog.groups[3].metadata = { Gender: '原始未知性别', Age: 42, Country: '原始未知国家', Occupation: '原始未知职业', Temperament: '原始未知气质' };
  const index = buildResourceIndex(source);
  const filters = { gender: '女', age: '0', country: '中国', occupation: '教师', temperament: '沉稳' };
  assert.deepEqual(queryResourceIndex(index, { query: 'ＳＥＣＯＮＤ－０', filters }).items.map(item => item.groupId), ['g-0']);
  for (const key of Object.keys(filters)) {
    assert.equal(queryResourceIndex(index, { filters: { ...filters, [key]: '不存在的值' } }).total, 0, key);
  }
  assert.equal(queryResourceIndex(index, { filters: { ...filters, age: '０' } }).total, 0);
  assert.equal(queryResourceIndex(index, { filters: { ...filters, age: null } }).total, 2);
  assert.equal(queryResourceIndex(index, { filters: Object.fromEntries(Object.keys(filters).map(key => [key, null])) }).total, 4);
  assert.deepEqual(resourceGroup(index, 'g-2').item.tags, { gender: null, age: null, country: null, occupation: null, temperament: null });
  const unknown = { gender: '原始未知性别', age: '42', country: '原始未知国家', occupation: '原始未知职业', temperament: '原始未知气质' };
  const page = queryResourceIndex(index, { filters: unknown });
  assert.equal(page.total, 1); assert.equal(page.items[0].groupId, 'g-3');
  assert.equal(queryResourceIndex(index, { filters: { ...unknown, country: '未知' } }).total, 0);
  assert.equal(page.facets.age.includes('0'), true); assert.equal(page.facets.age.includes('null'), false);
});
test('source JSON projection preserves revisions and every validation-relevant value', () => {
  const parse = source => ({
    catalog: parseResourceJson(Buffer.from(JSON.stringify(source.catalog)), 'catalog/public-avatar-catalog.json'),
    manifest: parseResourceJson(Buffer.from(JSON.stringify(source.manifest)), 'download-manifest.json')
  });
  const source = fixture(), unchanged = structuredClone(source);
  source.catalog.source_path = '/never-read'; source.catalog.groups[0].images[0].image_url_base = 'https://never-fetch.invalid';
  source.manifest.assets[0].source_metadata = { bytes: 999 }; source.manifest.assets[0].source_path = '/never-read';
  assert.deepEqual(buildResourceIndex(parse(source)), buildResourceIndex(unchanged));
  assert.equal(source.manifest.assets[0].source_path, '/never-read');
  assert.equal(JSON.stringify(parse(source)).includes('never-'), false);
  for (const mutate of [
    data => data.catalog.groups.push(data.catalog.groups[0]),
    data => data.manifest.assets.push(data.manifest.assets[0]),
    data => data.manifest.assets[0].image_file = '../outside.png',
    data => data.manifest.assets[0].image_metadata.sha256 = 'bad',
    data => data.manifest.assets[0].image_metadata.bytes = RESOURCE_LIMITS.previewBytes + 1,
    data => data.manifest.assets[0].group_id = 'other',
    data => data.catalog.groups[0].metadata = [],
    data => data.catalog.groups[0].metadata.Age = '0',
    data => data.catalog.groups[0].metadata.Country = {},
    data => data.catalog.groups[0].images = {},
    data => data.catalog.groups[0].images[0].asset_id = 1,
    data => data.catalog.groups[0] = null,
    data => data.manifest.assets[0].image_metadata = null,
    data => data.manifest.assets[0] = null
  ]) {
    const invalid = fixture(); mutate(invalid);
    assert.throws(() => buildResourceIndex(parse(invalid)), { code: 'RESOURCE_MANIFEST_INVALID' });
  }
  assert.throws(() => parseResourceJson(Buffer.from('{broken'), 'download-manifest.json'), SyntaxError);
  assert.deepEqual(parseResourceJson(Buffer.from('{"custom":{"nested":[1,2]}}'), 'other.json'), { custom: { nested: [1, 2] } });
});
test('cursor binds filters, query, revision, page size and sort', () => {
  const index = buildResourceIndex(fixture(30)), first = queryResourceIndex(index);
  for (const override of [{ query: '角色' }, { filters: { gender: '女' } }, { sort: 'name' }, { pageSize: 12 }])
    assert.throws(() => queryResourceIndex(index, { cursor: first.nextCursor, ...override }), { code: 'CATALOG_CURSOR_INVALID' });
  const other = fixture(31);
  assert.throws(() => queryResourceIndex(buildResourceIndex(other), { cursor: first.nextCursor }), { code: 'CATALOG_CURSOR_INVALID' });
  assert.throws(() => queryResourceIndex(index, { cursor: 'garbage' }), { code: 'CATALOG_CURSOR_INVALID' });
  assert.equal(queryResourceIndex(index, { cursor: first.nextCursor }).items.length, 6);
});
test('25000 groups/50000 references paginate beyond 10000 without duplicate or loss', () => {
  const index = buildResourceIndex(fixture(25000)), seen = new Set();
  let cursor = null, calls = 0;
  do {
    const page = queryResourceIndex(index, { pageSize: 100, cursor }); calls++;
    for (const item of page.items) { assert.equal(seen.has(item.groupId), false); seen.add(item.groupId); }
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.size, 25000); assert.equal(calls, 250);
  assert.throws(() => buildResourceIndex(fixture(25001)), { code: 'RESOURCE_LIMIT_REACHED' });
});
test('verified projection still enforces the 64 MiB persisted index bound before activation', () => {
  const source = fixture(20000), large = '中'.repeat(256);
  for (const group of source.catalog.groups) {
    group.name = large;
    for (const key of ['Gender', 'Country', 'Occupation', 'Temperament']) group.metadata[key] = large;
  }
  assert.throws(() => buildResourceIndex(source), { code: 'RESOURCE_MANIFEST_TOO_LARGE', status: 413 });
});
test('missing assets stay as partial groups, no ID remains searchable text', () => {
  const data = fixture(); data.manifest.assets.pop(); data.catalog.groups.push({ group_id: 'no-image', name: '缺图', metadata: {}, images: [{ asset_id: null }] });
  const index = buildResourceIndex(data);
  assert.equal(index.missing.files, 1); assert.equal(index.missing.groupsWithoutAssetId, 1);
  assert.equal(queryResourceIndex(index, { query: 'second-2' }).items[0].images[1].available, false);
  assert.equal(queryResourceIndex(index, { query: '缺图' }).total, 1);
  assert.equal(resourceGroup(index, 'no-image').item.tags.age, null);
});
test('compiled snapshots are immutable and persisted capability/hash/path tampering rejects', () => {
  const index = buildResourceIndex(fixture()); queryResourceIndex(index);
  assert.throws(() => index.groups[0].name = 'changed', TypeError);
  assert.throws(() => index.assets[0].sha256 = 'b'.repeat(64), TypeError);
  for (const mutate of [data => data.groups[0].distributionRights = 'CLEARED', data => data.groups[0].generationCapability = 'READY',
    data => data.assets[0].relativePath = '../outside', data => data.groups[0].name = 'changed', data => data.revision = 'b'.repeat(64)]) {
    const data = structuredClone(index); mutate(data); assert.throws(() => queryResourceIndex(data), { code: 'RESOURCE_MANIFEST_INVALID' });
  }
  assert.equal(queryResourceIndex(JSON.parse(JSON.stringify(index))).total, 3);
});
test('invalid manifest paths, duplicated IDs, drifted group relation and oversized media reject', () => {
  for (const value of ['/etc/test.png', '../test.png', 'x/../test.png', 'C:\\test.png', 'a//b.png']) {
    const data = fixture(); data.manifest.assets[0].image_file = value;
    assert.throws(() => buildResourceIndex(data), { code: 'RESOURCE_MANIFEST_INVALID' });
  }
  for (const mutate of [data => data.manifest.assets.push(data.manifest.assets[0]), data => data.catalog.groups.push(data.catalog.groups[0]),
    data => data.manifest.assets[0].group_id = 'wrong', data => data.manifest.assets[0].asset_id = 2,
    data => data.catalog.groups[0].group_id = 1, data => data.manifest.assets[0].image_metadata.bytes = RESOURCE_LIMITS.previewBytes + 1]) {
    const data = fixture(); mutate(data); assert.throws(() => buildResourceIndex(data), { code: 'RESOURCE_MANIFEST_INVALID' });
  }
});
test('real local 8741 snapshot imports by manifest, preserves four missing images and three upstream gaps', async () => {
  const root = new URL('file:///Users/andy/Documents/Chats/outputs/HUIZUO-BUILTIN600-ARCHITECT-20261008T105015Z/fixtures/source/');
  const catalog = JSON.parse(await readFile(new URL('public-avatar-catalog.json', root)));
  const manifest = JSON.parse(await readFile(new URL('download-manifest.json', root)));
  const index = buildResourceIndex({ catalog, manifest });
  assert.equal(index.groups.length, 8741); assert.equal(index.assets.length, 11405);
  assert.deepEqual(index.missing, { groupsWithoutAssetId: 28, files: 4, upstreamGroups: 3 });
  assert.equal(queryResourceIndex(index).facets.country.length, 100);
  assert.equal(JSON.stringify(index).includes('https:'), false); assert.equal(JSON.stringify(index).includes('source_path'), false);
});
