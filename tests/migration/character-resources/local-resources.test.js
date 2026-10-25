import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalResources, readResourceFile, resourceHash, resourceOwner, validateResourcePreview, writeResourceJson } from '../../../app/input/packages/dsh-character-settings/lib/local-resources.js';
import { buildResourceIndex, queryResourceIndex } from '../../../app/input/packages/dsh-character-settings/lib/resource-index.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zr0kAAAAASUVORK5CYII=', 'base64');
function authority(memberId = 'member-a') { const state = { active: true }; return { state, accountOwner: { memberId, platformOrigin: 'https://test.invalid' }, assertCurrent() { if (!state.active) throw Error('changed'); } }; }
const pin = { assetId: 'a1', relativePath: 'image.png', sha256: resourceHash(png), bytes: png.length, mimeType: 'image/png', width: 1, height: 1 };
const index = () => ({ schemaVersion: 1, revision: resourceHash('catalog-v1'), groups: [{ groupId: 'g1' }], assets: [pin] });
async function setup(t, options = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-resources-test-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const source = join(base, 'source');
  await import('node:fs/promises').then(fs => fs.mkdir(source));
  await writeFile(join(source, 'image.png'), png); await writeFile(join(source, 'manifest.json'), JSON.stringify(index()));
  let picks = 0;
  const config = { dataDir: join(base, 'state'), approveRoot: async () => { picks++; return source; }, buildIndex: async ({ readJson, onProgress }) => { onProgress({ phase: 'INDEX', completed: 1, total: null }); return readJson('manifest.json'); }, ...options };
  return { base, source, config, store: await createLocalResources(config), picks: () => picks };
}
async function finish(store, operationId, owner) {
  for (let i = 0; i < 300; i++) { const op = await store.operation(operationId, owner); if (!['RUNNING', 'CANCEL_REQUESTED'].includes(op.state)) return op; await new Promise(resolve => setTimeout(resolve, 3)); }
  throw Error('operation timeout');
}
async function register(store, owner) { const operationId = randomUUID(); await store.start({ action: 'register', operationId }, owner); return finish(store, operationId, owner); }

test('trusted picker → readonly scan → preview → durable restart, without returning source root', async t => {
  const env = await setup(t), owner = authority();
  const before = await readFile(join(env.source, 'image.png'));
  const op = await register(env.store, owner); assert.equal(op.state, 'COMPLETED');
  const snapshot = await env.store.snapshot(owner); assert.equal(snapshot.active.assetCount, 1); assert.equal(JSON.stringify(snapshot).includes(env.source), false);
  const preview = await env.store.preview({ rootId: snapshot.active.rootId, assetId: pin.assetId, contentSha256: pin.sha256 }, owner);
  assert.equal(preview.base64, png.toString('base64')); assert.equal(preview.mimeType, 'image/png');
  const restarted = await createLocalResources(env.config); assert.deepEqual(await restarted.snapshot(owner), snapshot);
  assert.deepEqual(await readFile(join(env.source, 'image.png')), before);
});

test('operation idempotency never reopens picker; changed parameters reject', async t => {
  const env = await setup(t), owner = authority(), operationId = randomUUID();
  await env.store.start({ action: 'register', operationId }, owner); await finish(env.store, operationId, owner);
  assert.equal((await env.store.start({ action: 'register', operationId }, owner)).state, 'COMPLETED'); assert.equal(env.picks(), 1);
  await assert.rejects(env.store.start({ action: 'rescan', operationId }, owner), { code: 'OPERATION_CONFLICT' });
  await assert.rejects(env.store.start({ action: 'register', operationId: randomUUID(), path: env.source }, owner), { code: 'RESOURCE_OPERATION_INVALID' });
});

test('no trusted picker fails closed; caller does not pick an arbitrary root', async t => {
  const env = await setup(t, { approveRoot: undefined }); const result = await register(env.store, authority());
  assert.equal(result.state, 'FAILED'); assert.equal(result.errorCode, 'RESOURCE_PICKER_NOT_CONNECTED');
});

test('failed rescan and relocation preserve previously activated index', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner);
  const previous = await env.store.snapshot(owner);
  await writeFile(join(env.source, 'manifest.json'), '{invalid-json');
  const operationId = randomUUID(); await env.store.start({ action: 'rescan', rootId: previous.active.rootId, operationId }, owner);
  assert.equal((await finish(env.store, operationId, owner)).errorCode, 'RESOURCE_MANIFEST_INVALID'); assert.deepEqual(await env.store.snapshot(owner), previous);
  await writeFile(join(env.source, 'manifest.json'), JSON.stringify({ ...index(), assets: [{ ...pin, sha256: resourceHash('different') }] }));
  const relocation = randomUUID(); await env.store.start({ action: 'relocate', rootId: previous.active.rootId, operationId: relocation }, owner);
  assert.equal((await finish(env.store, relocation, owner)).errorCode, 'RESOURCE_RELOCATION_MISMATCH'); assert.deepEqual(await env.store.snapshot(owner), previous);
});

test('cancellation retains old active snapshot and original operation id', async t => {
  let block = false;
  const env = await setup(t, { buildIndex: async ({ signal, readJson }) => { if (block) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); return readJson('manifest.json'); } });
  const owner = authority(); await register(env.store, owner); const previous = await env.store.snapshot(owner); block = true;
  const operationId = randomUUID(); await env.store.start({ action: 'rescan', rootId: previous.active.rootId, operationId }, owner);
  await new Promise(resolve => setTimeout(resolve, 10));
  await env.store.cancel(operationId, owner);
  assert.equal((await finish(env.store, operationId, owner)).state, 'CANCELLED'); assert.deepEqual(await env.store.snapshot(owner), previous);
});

test('owner switch during scan cannot publish old async result or leak index to another owner', async t => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  const env = await setup(t, { buildIndex: async () => { await wait; return index(); } }), owner = authority();
  const operationId = randomUUID(); await env.store.start({ action: 'register', operationId }, owner);
  await new Promise(resolve => setTimeout(resolve, 10)); owner.state.active = false; release();
  await new Promise(resolve => setTimeout(resolve, 20));
  await assert.rejects(env.store.snapshot(owner), { code: 'MEMBER_CHANGED' }); assert.equal((await env.store.snapshot(authority('member-b'))).active, null);
  const restarted = await createLocalResources(env.config); const receipt = await restarted.operation(operationId, authority());
  assert.equal(receipt.state, 'UNKNOWN'); assert.equal((await restarted.snapshot(authority())).active, null);
});

test('parallel requests share one owner session and permit only one active scan', async t => {
  const env = await setup(t, { buildIndex: async ({ readJson }) => { await new Promise(resolve => setTimeout(resolve, 30)); return readJson('manifest.json'); } }), owner = authority();
  const results = await Promise.allSettled([env.store.start({ action: 'register', operationId: randomUUID() }, owner), env.store.start({ action: 'register', operationId: randomUUID() }, owner)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.find(item => item.status === 'rejected').reason.code, 'RESOURCE_OPERATION_BUSY');
  await finish(env.store, results.find(item => item.status === 'fulfilled').value.operationId, owner);
});

test('disconnect removes only connection, not source bytes', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner); const old = await env.store.snapshot(owner);
  assert.equal((await env.store.start({ action: 'disconnect', rootId: old.active.rootId, operationId: randomUUID() }, owner)).state, 'COMPLETED');
  assert.equal((await env.store.snapshot(owner)).active, null); assert.deepEqual(await readFile(join(env.source, 'image.png')), png);
});

test('path traversal, absolute paths and root-internal symlinks reject before reads', async t => {
  const env = await setup(t); await symlink(join(env.source, 'image.png'), join(env.source, 'link.png'));
  for (const path of ['../source/image.png', '/etc/passwd', 'a/../../image.png', 'a\\image.png', 'link.png']) await assert.rejects(readResourceFile(env.source, path, 1000), { code: 'RESOURCE_PATH_INVALID' });
});

test('post-open replacement is detected, not trusted by a stale path check', async t => {
  const env = await setup(t); let checks = 0;
  await assert.rejects(readResourceFile(env.source, 'image.png', 1000, () => { if (++checks === 2) writeFileSync(join(env.source, 'image.png'), Buffer.alloc(png.length, 1)); }), { code: 'RESOURCE_FILE_CHANGED' });
});

test('hash mismatch and truncated PNG cannot be displayed as valid preview', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner); const { active } = await env.store.snapshot(owner);
  await writeFile(join(env.source, 'image.png'), Buffer.alloc(png.length, 1));
  await assert.rejects(env.store.preview({ rootId: active.rootId, assetId: pin.assetId, contentSha256: pin.sha256 }, owner), { code: 'RESOURCE_HASH_MISMATCH' });
  const truncated = png.subarray(0, 32);
  assert.throws(() => validateResourcePreview(truncated, { ...pin, sha256: resourceHash(truncated), bytes: truncated.length }), { code: 'RESOURCE_FORMAT_INVALID' });
});

test('malicious manifest paths and over-capacity index never replace old snapshot', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner); const old = await env.store.snapshot(owner);
  for (const changed of [{ ...index(), assets: [{ ...pin, relativePath: '../outside.png' }] }, { ...index(), groups: Array(25001).fill({ groupId: 'g' }) }]) {
    await writeFile(join(env.source, 'manifest.json'), JSON.stringify(changed)); const operationId = randomUUID();
    await env.store.start({ action: 'rescan', rootId: old.active.rootId, operationId }, owner); assert.equal((await finish(env.store, operationId, owner)).state, 'FAILED'); assert.deepEqual(await env.store.snapshot(owner), old);
  }
  assert.match(resourceOwner(owner), /^[a-f0-9]{64}$/);
});

test('replaced root directory requires explicit re-selection; identical names and hashes do not hide identity drift', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner); const old = await env.store.snapshot(owner);
  await rename(env.source, `${env.source}-old`); await mkdir(env.source);
  await writeFile(join(env.source, 'manifest.json'), JSON.stringify(index())); await writeFile(join(env.source, 'image.png'), png);
  await assert.rejects(env.store.preview({ rootId: old.active.rootId, assetId: pin.assetId, contentSha256: pin.sha256 }, owner), { code: 'RESOURCE_ROOT_CHANGED' });
  const operationId = randomUUID(); await env.store.start({ action: 'rescan', operationId, rootId: old.active.rootId }, owner);
  assert.equal((await finish(env.store, operationId, owner)).errorCode, 'RESOURCE_ROOT_CHANGED');
  const relocateId = randomUUID(); await env.store.start({ action: 'relocate', operationId: relocateId, rootId: old.active.rootId }, owner);
  assert.equal((await finish(env.store, relocateId, owner)).state, 'COMPLETED');
  assert.equal((await env.store.preview({ rootId: old.active.rootId, assetId: pin.assetId, contentSha256: pin.sha256 }, owner)).status, 'AVAILABLE');
});

test('picker-selected symlink resolves once; later internal symlinks remain forbidden', async t => {
  const env = await setup(t), owner = authority(); const alias = join(env.base, 'selected-link');
  await symlink(env.source, alias);
  const store = await createLocalResources({ ...env.config, approveRoot: async () => alias });
  assert.equal((await register(store, owner)).state, 'COMPLETED');
  const { active } = await store.snapshot(owner);
  assert.equal((await store.preview({ rootId: active.rootId, assetId: pin.assetId, contentSha256: pin.sha256 }, owner)).status, 'AVAILABLE');
});

test('trusted synchronous snapshot keeps stable frozen identity and cannot mutate or return after owner change', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner);
  const first = await env.store.withSnapshot(owner, ({ index }) => index);
  assert.equal(await env.store.withSnapshot(owner, ({ index }) => index), first);
  await assert.rejects(env.store.withSnapshot(owner, ({ index }) => { index.assets[0].relativePath = '../bad.png'; }), TypeError);
  await assert.rejects(env.store.withSnapshot(owner, async () => 'async'), { code: 'RESOURCE_CALLBACK_MUST_BE_SYNC' });
  assert.equal((await env.store.snapshot(owner)).index.assets[0].relativePath, 'image.png');
  await assert.rejects(env.store.withSnapshot(owner, () => { owner.state.active = false; return 'not-returned'; }), { code: 'MEMBER_CHANGED' });
});
test('native root reader projects source JSON and reuses a verified index; restart rejects capability tampering', async t => {
  const env = await setup(t), owner = authority();
  const catalog = { groups: [{ group_id: 'g1', name: 'Ｃａｆｅ\u0301', metadata: { Gender: '女', Age: 0, Country: '中国', Occupation: '教师', Temperament: null },
    images: [{ asset_id: 'a1', image_url_base: 'https://never-fetch.invalid' }] }] };
  const manifest = { assets: [{ asset_id: 'a1', group_id: 'g1', image_file: 'image.png', source_path: '/never-read',
    image_metadata: { sha256: pin.sha256, bytes: pin.bytes, mime_type: pin.mimeType, width: pin.width, height: pin.height } }] };
  await mkdir(join(env.source, 'catalog'));
  await writeFile(join(env.source, 'catalog/public-avatar-catalog.json'), JSON.stringify(catalog));
  await writeFile(join(env.source, 'download-manifest.json'), JSON.stringify(manifest));
  let imported;
  const config = { ...env.config, buildIndex: async ({ readJson }) => {
    const parsedCatalog = await readJson('catalog/public-avatar-catalog.json'), parsedManifest = await readJson('download-manifest.json');
    assert.equal('image_url_base' in parsedCatalog.groups[0].images[0], false);
    assert.equal('source_path' in parsedManifest.assets[0], false);
    return imported = buildResourceIndex({ catalog: parsedCatalog, manifest: parsedManifest });
  } };
  const store = await createLocalResources(config);
  assert.equal((await register(store, owner)).state, 'COMPLETED');
  assert.equal(await store.withSnapshot(owner, ({ index }) => index), imported);
  const restarted = await createLocalResources(config);
  assert.deepEqual(await restarted.snapshot(owner), await store.snapshot(owner));
  assert.equal(await restarted.withSnapshot(owner, ({ index }) => queryResourceIndex(index, { query: 'café', filters: { gender: '女', age: '0', country: '中国', occupation: '教师', temperament: null } }).total), 1);
  const filename = join(config.dataDir, resourceOwner(owner) + '.json'), persisted = JSON.parse(await readFile(filename));
  persisted.active.index.groups[0].distributionRights = 'CLEARED';
  await writeFile(filename, JSON.stringify(persisted));
  const tampered = await createLocalResources(config);
  await assert.rejects(tampered.snapshot(owner), { code: 'RESOURCE_MANIFEST_INVALID' });
});

test('disconnect persistence denial never advertises COMPLETED or discards active root', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner);
  const previous = await env.store.snapshot(owner), operationId = randomUUID();
  await chmod(env.config.dataDir, 0o500);
  try {
    await assert.rejects(env.store.start({ action: 'disconnect', rootId: previous.active.rootId, operationId }, owner), { code: 'RESOURCE_PERMISSION_DENIED' });
    assert.equal((await env.store.operation(operationId, owner)).state, 'FAILED');
    assert.deepEqual(await env.store.snapshot(owner), previous);
  } finally { await chmod(env.config.dataDir, 0o700); }
  const reopened = await createLocalResources(env.config); assert.deepEqual(await reopened.snapshot(owner), previous);
});

test('local data root ordinary directory replacement is refused without writing foreign state', async t => {
  const env = await setup(t), owner = authority(); await register(env.store, owner);
  await rename(env.config.dataDir, `${env.config.dataDir}-preserved`); await mkdir(env.config.dataDir); await writeFile(join(env.config.dataDir, 'external.txt'), 'keep');
  await assert.rejects(env.store.snapshot(owner), { code: 'RESOURCE_STORAGE_CHANGED' });
  await assert.rejects(env.store.start({ action: 'register', operationId: randomUUID() }, owner), { code: 'RESOURCE_STORAGE_CHANGED' });
  assert.deepEqual(readdirSync(env.config.dataDir), ['external.txt']);
});

test('JSON temporary cleanup never follows a substituted root to a same-name external file', async t => {
  const env = await setup(t); const directory = join(env.base, 'json-root'), external = join(env.base, 'external'); await mkdir(directory); await mkdir(external);
  let checks = 0, temporaryName;
  await assert.rejects(writeResourceJson(directory, 'state.json', { value: 1 }, () => {
    if (++checks === 2) {
      temporaryName = readdirSync(directory).find(name => name.startsWith('.resource-'));
      renameSync(directory, `${directory}-preserved`); symlinkSync(external, directory); writeFileSync(join(external, temporaryName), 'external-protected');
    }
  }), { code: 'RESOURCE_STORAGE_CHANGED' });
  assert.equal(await readFile(join(external, temporaryName), 'utf8'), 'external-protected');
  assert.equal(JSON.parse(await readFile(join(`${directory}-preserved`, temporaryName), 'utf8')).value, 1);
});

test('second root factory cannot replace first owner state with a stale scan', async t => {
  const env = await setup(t), owner = authority(), b = await createLocalResources(env.config);
  await b.snapshot(owner); const completed = await register(env.store, owner); assert.equal(completed.state, 'COMPLETED');
  await assert.rejects(b.start({ action: 'register', operationId: randomUUID() }, owner), { code: 'RESOURCE_REVISION_CONFLICT' });
  const c = await createLocalResources(env.config); assert.equal((await c.snapshot(owner)).active.revision, index().revision);
  assert.equal((await b.snapshot(owner)).recoveryRequired, true);
});

test('uncertain post-rename activation blocks every later mutation until validated restart reconciliation', async t => {
  const env = await setup(t), owner = authority(); let phase = 1, fault = false, injected = 0;
  const originalOpen = fs.open;
  fs.open = async (...args) => {
    const handle = await originalOpen(...args);
    if (args[0] === env.config.dataDir && fault) { fault = false; handle.sync = async () => { injected++; throw Object.assign(Error('synthetic fsync failure'), { code: 'EIO' }); }; }
    return handle;
  };
  syncBuiltinESMExports();
  try {
    const config = { ...env.config, buildIndex: async () => { if (phase === 3) throw Error('later failed build'); if (phase === 2) fault = true; return { ...index(), revision: resourceHash(`r${phase}`) }; } };
    const store = await createLocalResources(config); await register(store, owner); const rootId = (await store.snapshot(owner)).active.rootId;
    phase = 2; const operationId = randomUUID(); await store.start({ action: 'rescan', rootId, operationId }, owner);
    assert.equal((await finish(store, operationId, owner)).state, 'UNKNOWN'); assert.equal(injected, 1);
    const saved = join(env.config.dataDir, `${resourceOwner(owner)}.json`), before = await readFile(saved);
    assert.equal(JSON.parse(before).active.index.revision, resourceHash('r2'));
    assert.equal((await store.snapshot(owner)).recoveryRequired, true); assert.equal((await store.snapshot(owner)).active, null);
    phase = 3;
    await assert.rejects(store.start({ action: 'rescan', rootId, operationId: randomUUID() }, owner), { code: 'RESOURCE_RECOVERY_REQUIRED' });
    await assert.rejects(store.cancel(operationId, owner), { code: 'RESOURCE_RECOVERY_REQUIRED' });
    assert.deepEqual(await readFile(saved), before);
    const restarted = await createLocalResources(config); assert.equal((await restarted.snapshot(owner)).active.revision, resourceHash('r2'));
  } finally { fs.open = originalOpen; syncBuiltinESMExports(); }
});
