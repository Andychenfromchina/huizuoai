import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { characterFixture } from './fixture-helpers.mjs';
const fixture = await characterFixture();
const { listBuiltinAssets, readBuiltinPreview, validateBuiltinSelection, LEGACY_BUILTIN_CATALOG_SHA256 } = fixture.api;
const { MAX_CHARACTERS } = await import(new URL('role-store.js', fixture.lib));

const base = fixture.assets, auth = { assertCurrent() {} };
const originalBytes = await readFile(new URL(`history/${LEGACY_BUILTIN_CATALOG_SHA256}.json`, base)), original = JSON.parse(originalBytes);
const selection = (catalog = original, version = LEGACY_BUILTIN_CATALOG_SHA256) => ({ source: 'BUNDLED_ARK_PUBLIC', catalogVersion: version,
  avatar: { assetId: catalog.avatars[0].assetId, groupId: catalog.avatars[0].groupId }, voice: { assetId: catalog.audio[0].assetId } });

async function expanded(t, mutate = () => {}) {
  const dir = await mkdtemp(join(tmpdir(), 'huizuo-builtin-compat-'));
  t.after(() => rm(dir, { recursive: true }));
  await mkdir(join(dir, 'lib')); await mkdir(join(dir, 'assets/builtin/history'), { recursive: true });
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const file of ['builtin-assets.js', 'role-store.js']) await cp(new URL(file, fixture.lib), join(dir, 'lib', file));
  const catalog = structuredClone(original);
  for (let i = 0; i < 400; i++) catalog.avatars.push({ ...structuredClone(original.avatars[0]), assetId: `synthetic-${i}`, groupId: `synthetic-group-${i}`,
    order: i + 201, image: { ...original.avatars[0].image, path: `avatars/synthetic-${i}.png` } });
  mutate(catalog);
  const bytes = Buffer.from(JSON.stringify(catalog));
  await writeFile(join(dir, 'assets/builtin/catalog.json'), bytes);
  await writeFile(join(dir, `assets/builtin/history/${LEGACY_BUILTIN_CATALOG_SHA256}.json`), originalBytes);
  const oldPin = original.avatars[0].image;
  await mkdir(join(dir, 'assets/builtin/avatars'));
  await cp(new URL(oldPin.path, base), join(dir, 'assets/builtin', oldPin.path));
  return { dir, catalog, version: createHash('sha256').update(bytes).digest('hex'), api: await import(pathToFileURL(join(dir, 'lib/builtin-assets.js'))) };
}
test('original 200 portraits + 80 voices + 80 icons return exact bytes; personal limit remains 100', async () => {
  assert.equal(MAX_CHARACTERS, 100); assert.equal(original.avatars.length, 200); assert.equal(original.audio.length, 80);
  assert.equal(createHash('sha256').update(originalBytes).digest('hex'), LEGACY_BUILTIN_CATALOG_SHA256);
  for (const [kind, entries] of [['avatar', original.avatars], ['audio', original.audio]]) {
    for (const item of entries) for (const usage of kind === 'avatar' ? ['image'] : ['image', 'audio']) {
      const result = await readBuiltinPreview({ kind, assetId: item.assetId, usage, catalogVersion: LEGACY_BUILTIN_CATALOG_SHA256 }, auth);
      const pin = item[usage]; assert.equal(result.sha256, pin.sha256); assert.equal(result.bytes, pin.bytes);
      assert.equal(createHash('sha256').update(Buffer.from(result.base64, 'base64')).digest('hex'), pin.sha256);
    }
  }
});
test('200 -> 600 index growth preserves historical selection and original image SHA without write/migration', async t => {
  const f = await expanded(t), before = await readFile(join(f.dir, 'assets/builtin/catalog.json'));
  assert.equal((await f.api.listBuiltinAssets({ kind: 'avatar' }, auth)).total, 600);
  const saved = selection(), result = await f.api.validateBuiltinSelection(saved, auth);
  assert.equal(result.catalogVersion, LEGACY_BUILTIN_CATALOG_SHA256); assert.deepEqual(result.avatar, { ...saved.avatar, name: original.avatars[0].name });
  const preview = await f.api.readBuiltinPreview({ kind: 'avatar', assetId: saved.avatar.assetId, usage: 'image', catalogVersion: saved.catalogVersion }, auth);
  assert.equal(preview.sha256, original.avatars[0].image.sha256);
  assert.deepEqual(await readFile(join(f.dir, 'assets/builtin/catalog.json')), before);
});
test('legacy revision cannot select new ID; unknown revision and corrupted legacy fail closed', async t => {
  const f = await expanded(t);
  await assert.rejects(f.api.validateBuiltinSelection({ ...selection(), avatar: { assetId: 'synthetic-1', groupId: 'synthetic-group-1' } }, auth), { code: 'BUILTIN_ASSET_NOT_FOUND' });
  await assert.rejects(f.api.validateBuiltinSelection(selection(original, 'f'.repeat(64)), auth), { code: 'CATALOG_CURSOR_INVALID' });
  const g = await expanded(t);
  // v2.1 requires the exact historical file to be read, not inferred from the current prefix.
  await writeFile(join(g.dir, 'assets/builtin/history', LEGACY_BUILTIN_CATALOG_SHA256 + '.json'), Buffer.concat([originalBytes, Buffer.from(' ')]));
  await assert.rejects(g.api.validateBuiltinSelection(selection(), auth), { code: 'BUILTIN_CATALOG_INVALID' });
});
test('600 growth cannot change original ordered prefix or voices', async t => {
  for (const change of [data => data.avatars[0].image.sha256 = 'a'.repeat(64), data => data.avatars.reverse(), data => data.audio[0].name = 'changed',
    data => data.avatars[0].image.bytes++, data => data.audio[0].audio.sha256 = 'b'.repeat(64), data => data.audio[0].audio.bytes++]) {
    const f = await expanded(t, change);
    await assert.rejects(f.api.listBuiltinAssets({ kind: 'avatar' }, auth), { code: 'BUILTIN_CATALOG_INVALID' });
  }
});
test('original ID search supported, owner switch rejects late completion', async () => {
  assert.equal((await listBuiltinAssets({ kind: 'avatar', query: original.avatars[0].assetId }, auth)).total, 1);
  let active = true;
  const request = validateBuiltinSelection(selection(), { assertCurrent() { if (!active) throw Object.assign(Error('changed'), { code: 'MEMBER_CHANGED' }); } });
  active = false; await assert.rejects(request, { code: 'MEMBER_CHANGED' });
});

test('unknown new-avatar temperament stays null while malformed temperament still rejects', async t => {
  const f = await expanded(t, data => { data.avatars[200].tags.temperament = null; });
  const page = await f.api.listBuiltinAssets({ kind: 'avatar', query: 'synthetic-0' }, auth);
  assert.equal(page.total, 1); assert.equal(page.items[0].tags.temperament, null);
  for (const value of [12, {}, []]) {
    const invalid = await expanded(t, data => { data.avatars[200].tags.temperament = value; });
    await assert.rejects(invalid.api.listBuiltinAssets({ kind: 'avatar' }, auth), { code: 'BUILTIN_CATALOG_INVALID' });
  }
});

test('v2 current200 is rejected even when it is the exact historical catalogue', async t => {
  const f = await expanded(t);
  await writeFile(join(f.dir, 'assets/builtin/catalog.json'), originalBytes);
  await assert.rejects(f.api.listBuiltinAssets({ kind: 'avatar' }, auth), { code: 'BUILTIN_CATALOG_INVALID' });
  await assert.rejects(f.api.validateBuiltinSelection(selection(), auth), { code: 'BUILTIN_CATALOG_INVALID' });
});

test('v2.1 public600 preserves physical exact history and actual legacy selection and media without authorization files', async () => {
  const f = await characterFixture();
  const { excludeRestoredPublicEvidence } = await import('../../../tools/assemble-resources.mjs');
  const privateNames = ['authorization.json', 'authorization-new400.json', `history/${LEGACY_BUILTIN_CATALOG_SHA256}.json`];
  const privateBytes = await Promise.all(privateNames.map(name => readFile(new URL(name, f.assets))));
  const removed = excludeRestoredPublicEvidence(f.root);
  assert.equal(removed.length, 2);
  for (const name of privateNames.slice(0, 2)) await assert.rejects(readFile(new URL(name, f.assets)), { code: 'ENOENT' });
  assert.deepEqual(await readFile(new URL(privateNames[2], f.assets)), originalBytes);
  const page = await f.api.listBuiltinAssets({ kind: 'avatar' }, auth);
  assert.equal(page.total, 600); assert.notEqual(page.catalogVersion, LEGACY_BUILTIN_CATALOG_SHA256);
  assert.equal((await f.api.validateBuiltinSelection(selection(), auth)).catalogVersion, LEGACY_BUILTIN_CATALOG_SHA256);
  // Every original pin remains usable, including the same-ID/different-byte images and all voices.
  for (const [kind, rows] of [['avatar', original.avatars], ['audio', original.audio]]) {
    for (const row of rows) for (const usage of kind === 'avatar' ? ['image'] : ['image', 'audio']) {
      const result = await f.api.readBuiltinPreview({ kind, assetId: row.assetId, usage, catalogVersion: LEGACY_BUILTIN_CATALOG_SHA256 }, auth);
      assert.equal(result.sha256, row[usage].sha256); assert.equal(result.bytes, row[usage].bytes);
      assert.equal(createHash('sha256').update(Buffer.from(result.base64, 'base64')).digest('hex'), row[usage].sha256);
    }
  }
  const { assetSource } = await import('./fixture-helpers.mjs');
  for (let i = 0; i < privateNames.length; i++) assert.deepEqual(await readFile(new URL(privateNames[i], assetSource)), privateBytes[i]);
});

test('v2 public legacy preview refuses changed bytes and cancelled or stale owners', async t => {
  const f = await expanded(t);
  const input = { kind: 'avatar', assetId: original.avatars[0].assetId, usage: 'image', catalogVersion: LEGACY_BUILTIN_CATALOG_SHA256 };
  const media = join(f.dir, 'assets/builtin', original.avatars[0].image.path), bytes = await readFile(media);
  bytes[bytes.length - 1] ^= 1; await chmod(media, 0o644); await writeFile(media, bytes);
  await assert.rejects(f.api.readBuiltinPreview(input, auth), { code: 'BUILTIN_RESOURCE_CHANGED' });
  for (const code of ['MEMBER_CHANGED', 'CANCELLED']) {
    await assert.rejects(f.api.validateBuiltinSelection(selection(), { assertCurrent() { throw Object.assign(Error(code), { code }); } }), { code });
    let calls = 0;
    await assert.rejects(f.api.readBuiltinPreview(input, { assertCurrent() { if (++calls > 1) throw Object.assign(Error(code), { code }); } }), { code });
  }
});

test('v2.1 missing or altered physical legacy history refuses old selection and preview despite intact current600', async t => {
  for (const action of ['missing', 'wrong-hash']) {
    const f = await expanded(t), history = join(f.dir, 'assets/builtin/history', LEGACY_BUILTIN_CATALOG_SHA256 + '.json');
    if (action === 'missing') await rm(history);
    else await writeFile(history, JSON.stringify({ ...original, private: 'not the approved bytes' }));
    const code = action === 'missing' ? 'BUILTIN_RESOURCE_UNAVAILABLE' : 'BUILTIN_CATALOG_INVALID';
    await assert.rejects(f.api.validateBuiltinSelection(selection(), auth), { code });
    await assert.rejects(f.api.readBuiltinPreview({ kind: 'avatar', assetId: original.avatars[0].assetId,
      usage: 'image', catalogVersion: LEGACY_BUILTIN_CATALOG_SHA256 }, auth), { code });
  }
});
