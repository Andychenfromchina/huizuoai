import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResourceCache } from '../../../app/input/packages/dsh-character-settings/lib/resource-cache.js';
import { resourceHash, resourceOwner } from '../../../app/input/packages/dsh-character-settings/lib/local-resources.js';

function authority(memberId = 'member-a') { const state = { active: true }; return { state, accountOwner: { memberId, platformOrigin: 'https://test.invalid' }, assertCurrent() { if (!state.active) throw Error('changed'); } }; }
const ref = (bytes, assetId = 'asset1', ownerScope = 'public') => ({ sourceNamespace: 'ARK_PUBLIC_DIRECTORY', region: 'cn-beijing', assetId, contentSha256: resourceHash(bytes), variant: 'thumbnail', ownerScope });
async function setup(t, quotaMiB = 512) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-cache-test-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, cache: await createResourceCache({ directory, quotaMiB }) };
}

test('verified content is persisted outside App, survives restart and works without source', async t => {
  const { directory, cache } = await setup(t), owner = authority(), bytes = Buffer.from('offline-thumbnail'); const item = ref(bytes);
  assert.equal((await cache.get(item, owner)).status, 'MISS'); await cache.put(item, bytes, owner);
  const restarted = await createResourceCache({ directory }); const hit = await restarted.get(item, owner);
  assert.equal(hit.status, 'HIT'); assert.deepEqual(hit.bytes, bytes); assert.equal((await restarted.stats(owner)).usedBytes, bytes.length);
});

test('same ID with changed bytes is a different version; identical insertion reuses entry', async t => {
  const { cache } = await setup(t), owner = authority(), first = Buffer.from('v1'), second = Buffer.from('v2');
  await cache.put(ref(first), first, owner); await cache.put(ref(second), second, owner);
  assert.equal((await cache.put(ref(first), first, owner)).reused, true);
  assert.deepEqual((await cache.get(ref(first), owner)).bytes, first); assert.deepEqual((await cache.get(ref(second), owner)).bytes, second);
  assert.equal((await cache.stats(owner)).currentOwnerEntries, 2);
});

test('owner scopes isolate both private and public lookup; clearing one leaves the other intact', async t => {
  const { cache } = await setup(t), a = authority(), b = authority('member-b'), bytes = Buffer.from('private image');
  const privateRef = ref(bytes, 'private1', resourceOwner(a)); await cache.put(privateRef, bytes, a);
  await assert.rejects(cache.get(privateRef, b), { code: 'RESOURCE_REFERENCE_INVALID' });
  await cache.put(ref(bytes), bytes, a); assert.equal((await cache.get(ref(bytes), b)).status, 'MISS'); await cache.put(ref(bytes), bytes, b);
  assert.equal((await cache.clear(a)).removedEntries, 2); assert.equal((await cache.get(ref(bytes), b)).status, 'HIT');
});

test('corrupt bytes are evicted as CORRUPT, never returned; source file is untouched', async t => {
  const { cache, directory } = await setup(t), owner = authority(), bytes = Buffer.from('valid-image'); const item = ref(bytes);
  await cache.put(item, bytes, owner); await writeFile(join(directory, 'user-source.txt'), 'do-not-delete');
  const data = JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8'));
  await writeFile(join(directory, `${data.entries[0].key}.blob`), 'not-the-original');
  assert.equal((await cache.get(item, owner)).status, 'CORRUPT'); assert.equal((await cache.get(item, owner)).status, 'MISS');
  await cache.clear(owner); assert.equal(await readFile(join(directory, 'user-source.txt'), 'utf8'), 'do-not-delete');
});

test('owner revocation while a write is queued prevents commit and response', async t => {
  const { cache } = await setup(t), owner = authority(), bytes = Buffer.from('queued'); const operation = cache.put(ref(bytes), bytes, owner); owner.state.active = false;
  await assert.rejects(operation, { code: 'MEMBER_CHANGED' }); assert.equal((await cache.stats(authority())).usedBytes, 0);
});

test('parallel writes are serialized and retained; invalid hash/quota rejects', async t => {
  const { cache } = await setup(t), owner = authority();
  await Promise.all(Array.from({ length: 20 }, (_, n) => { const bytes = Buffer.from(`entry-${n}`); return cache.put(ref(bytes, `asset${n}`), bytes, owner); }));
  assert.equal((await cache.stats(owner)).currentOwnerEntries, 20);
  await assert.rejects(cache.put(ref(Buffer.from('one')), Buffer.from('two'), owner), { code: 'RESOURCE_HASH_MISMATCH' });
  await assert.rejects(cache.setQuota(1, owner), { code: 'RESOURCE_CACHE_QUOTA_INVALID' });
  assert.equal((await cache.setQuota(1024, owner)).quotaMiB, 1024);
});

test('real quota LRU keeps pinned and recently used entries, includes temporary bytes', async t => {
  const { cache, directory } = await setup(t, 256), owner = authority(), items = [];
  for (let n = 0; n < 31; n++) { const bytes = Buffer.alloc(8 * 1024 * 1024, n); const item = ref(bytes, `large${n}`); items.push(item); await cache.put(item, bytes, owner); }
  assert.equal((await cache.stats(owner)).usedBytes, 248 * 1024 * 1024);
  const token = cache.pin(items[0], owner); await cache.get(items[1], owner);
  const extra = Buffer.alloc(8 * 1024 * 1024, 33); await cache.put(ref(extra, 'extra'), extra, owner);
  assert.equal((await cache.get(items[0], owner)).status, 'HIT'); assert.equal((await cache.get(items[1], owner)).status, 'HIT'); assert.equal((await cache.get(items[2], owner)).status, 'MISS');
  const temporary = `.cache-${randomUUID()}.tmp`; await writeFile(join(directory, temporary), Buffer.alloc(8 * 1024 * 1024));
  const stats = await cache.stats(owner); assert.equal(stats.temporaryBytes, 8 * 1024 * 1024); assert.equal(stats.availableBytes, 0); assert.ok(stats.metadataBytes > 0);
  await rm(join(directory, temporary)); cache.unpin(token, owner);
  assert.equal((await cache.clear(owner)).reclaimedBytes, 248 * 1024 * 1024);
});

test('restart removes only generated orphan/temp files and preserves other files', async t => {
  const { directory } = await setup(t); const orphan = `${'a'.repeat(64)}.blob`, temporary = `.cache-${randomUUID()}.tmp`;
  await writeFile(join(directory, orphan), 'orphan'); await writeFile(join(directory, temporary), 'temp'); await writeFile(join(directory, 'keep.txt'), 'keep');
  await createResourceCache({ directory }); const names = await readdir(directory);
  assert.equal(names.includes(orphan), false); assert.equal(names.includes(temporary), false); assert.equal(names.includes('keep.txt'), true);
});

test('private pins cannot be released by another owner and revoked owner pins do not persist forever', async t => {
  const { cache } = await setup(t), a = authority(), b = authority('member-b'), bytes = Buffer.from('pin'); const item = ref(bytes);
  await cache.put(item, bytes, a); const token = cache.pin(item, a);
  await assert.rejects(async () => cache.unpin(token, b), { code: 'RESOURCE_PIN_INVALID' });
  assert.equal((await cache.clear(a)).removedEntries, 0); a.state.active = false;
  assert.equal((await cache.clear(authority())).removedEntries, 1);
});

test('corrupt metadata isolates only known metadata and preserves unknown owner bytes and user files', async t => {
  const { cache, directory } = await setup(t), owner = authority(), bytes = Buffer.from('previous-private-owner'); const item = ref(bytes);
  await cache.put(item, bytes, owner); const before = JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8'));
  const blob = `${before.entries[0].key}.blob`, temporary = `.cache-${randomUUID()}.tmp`;
  await writeFile(join(directory, temporary), 'unknown-in-flight-owner'); await writeFile(join(directory, 'keep.txt'), 'user-file'); await writeFile(join(directory, 'cache.json'), '{broken');
  await assert.rejects(createResourceCache({ directory }), { code: 'RESOURCE_CACHE_METADATA_INVALID' });
  assert.deepEqual(await readFile(join(directory, blob)), bytes);
  const recovered = await createResourceCache({ directory, recoverCorruptCache: true, recoveryCaptured: owner }), stats = await recovered.stats(owner);
  assert.equal(stats.recovery.state, 'UNKNOWN_SCOPE'); assert.match(stats.recovery.quarantinedMetadata, /^cache-corrupt-[a-f0-9-]+\.json$/);
  assert.equal(stats.unknownScopeBytes, bytes.length); assert.equal((await recovered.get(item, owner)).status, 'MISS');
  await recovered.clear(owner); assert.deepEqual(await readFile(join(directory, blob)), bytes); assert.equal(await readFile(join(directory, 'keep.txt'), 'utf8'), 'user-file');
  assert.equal(await readFile(join(directory, temporary), 'utf8'), 'unknown-in-flight-owner');
  const restarted = await createResourceCache({ directory }); assert.equal((await restarted.stats(owner)).recovery.state, 'UNKNOWN_SCOPE');
  assert.deepEqual(await readFile(join(directory, blob)), bytes);
});

test('missing metadata with existing blobs never treats unknown ownership as disposable orphans', async t => {
  const { cache, directory } = await setup(t), owner = authority(), bytes = Buffer.from('old-owner'); await cache.put(ref(bytes), bytes, owner);
  await rm(join(directory, 'cache.json'));
  await assert.rejects(createResourceCache({ directory }), { code: 'RESOURCE_CACHE_METADATA_MISSING' });
  const recovered = await createResourceCache({ directory, recoverCorruptCache: true, recoveryCaptured: owner });
  assert.equal((await recovered.stats(owner)).unknownScopeBytes, bytes.length); assert.equal((await recovered.stats(owner)).recovery.quarantinedMetadata, null);
});

test('corrupt recovery requires captured owner, rechecks before quarantine, and never authorizes a late owner write', async t => {
  const { directory } = await setup(t); await writeFile(join(directory, 'cache.json'), '{broken');
  await assert.rejects(createResourceCache({ directory, recoverCorruptCache: true }), { code: 'MEMBERSHIP_LOGIN_REQUIRED' });
  const owner = authority(); let checks = 0; owner.assertCurrent = () => { if (++checks >= 3) throw Error('switched'); };
  await assert.rejects(createResourceCache({ directory, recoverCorruptCache: true, recoveryCaptured: owner }), { code: 'MEMBER_CHANGED' });
  assert.equal(await readFile(join(directory, 'cache.json'), 'utf8'), '{broken');
});

test('unindexed orphan bytes and metadata write temporaries count toward quota in ordinary state', async t => {
  const { directory, cache } = await setup(t), owner = authority();
  await writeFile(join(directory, `${'b'.repeat(64)}.blob`), Buffer.alloc(111));
  await writeFile(join(directory, `.resource-${randomUUID()}.tmp`), Buffer.alloc(222));
  const stats = await cache.stats(owner); assert.equal(stats.unknownScopeBytes, 111); assert.equal(stats.temporaryBytes, 222); assert.ok(stats.metadataBytes > 0);
  assert.equal(stats.occupiedBytes, stats.usedBytes + stats.temporaryBytes + stats.metadataBytes + stats.unknownScopeBytes);
});

test('cache clear operation receipt survives restart and same id does not clear later additions', async t => {
  const { directory, cache } = await setup(t), owner = authority(), bytes = Buffer.from('original'); await cache.put(ref(bytes), bytes, owner);
  const operationId = randomUUID(), input = { action: 'clear', operationId };
  const result = await cache.mutate(input, owner); assert.equal(result.state, 'COMPLETED'); assert.equal(result.result.removedEntries, 1);
  const later = Buffer.from('later'); await cache.put(ref(later), later, owner);
  const restarted = await createResourceCache({ directory });
  assert.deepEqual(await restarted.mutate(input, owner), result); assert.equal((await restarted.get(ref(later), owner)).status, 'HIT');
  assert.deepEqual(await restarted.operation(operationId, owner), result);
  assert.equal((await restarted.operation(operationId, authority('member-b'))).state, 'UNKNOWN');
  await assert.rejects(restarted.mutate({ action: 'quota', quotaMiB: 256, operationId }, owner), { code: 'OPERATION_CONFLICT' });
});

test('quota mutation freezes parameters and persists receipt without serial queue recursion', async t => {
  const { cache } = await setup(t), owner = authority(), input = { action: 'quota', quotaMiB: 1024, operationId: randomUUID() };
  const result = await cache.mutate(input, owner); assert.equal(result.state, 'COMPLETED'); assert.equal((await cache.stats(owner)).quotaMiB, 1024);
  assert.deepEqual(await cache.mutate(input, owner), result);
  await assert.rejects(cache.mutate({ ...input, quotaMiB: 512 }, owner), { code: 'OPERATION_CONFLICT' });
  await assert.rejects(cache.mutate({ action: 'clear', operationId: randomUUID(), path: '/no' }, owner), { code: 'RESOURCE_CACHE_OPERATION_INVALID' });
});

test('restart turns in-flight cache receipt UNKNOWN and same operation is not replayed', async t => {
  const { cache, directory } = await setup(t), owner = authority(), bytes = Buffer.from('preserve'); await cache.put(ref(bytes), bytes, owner);
  const operationId = randomUUID(), state = JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8'));
  state.operations = [{ operationId, ownerKey: resourceOwner(owner), requestDigest: resourceHash(JSON.stringify(['clear', null])), action: 'clear', state: 'RUNNING' }];
  await writeFile(join(directory, 'cache.json'), JSON.stringify(state));
  const restarted = await createResourceCache({ directory });
  assert.equal((await restarted.mutate({ action: 'clear', operationId }, owner)).state, 'UNKNOWN'); assert.equal((await restarted.get(ref(bytes), owner)).status, 'HIT');
});

test('cache root symlink substitution cannot make get/clear delete external same-name blob', async t => {
  const { directory, cache } = await setup(t), owner = authority(), bytes = Buffer.from('owned'); const item = ref(bytes); await cache.put(item, bytes, owner);
  const state = JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8')), name = `${state.entries[0].key}.blob`;
  const preserved = `${directory}-preserved`, external = `${directory}-external`;
  t.after(async () => { await rm(preserved, { recursive: true, force: true }); await rm(external, { recursive: true, force: true }); });
  await rename(directory, preserved); await mkdir(external); await writeFile(join(external, name), 'external-protected'); await symlink(external, directory);
  for (const operation of [() => cache.get(item, owner), () => cache.clear(owner), () => cache.put(item, bytes, owner)]) await assert.rejects(operation(), { code: 'RESOURCE_STORAGE_CHANGED' });
  assert.equal(await readFile(join(external, name), 'utf8'), 'external-protected'); assert.deepEqual(await readFile(join(preserved, name)), bytes);
});

test('cache root same-name ordinary directory replacement also fails its pinned inode lease', async t => {
  const { directory, cache } = await setup(t), owner = authority(), bytes = Buffer.from('owned'); const item = ref(bytes); await cache.put(item, bytes, owner);
  const state = JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8')), name = `${state.entries[0].key}.blob`, preserved = `${directory}-preserved`;
  t.after(() => rm(preserved, { recursive: true, force: true }));
  await rename(directory, preserved); await mkdir(directory); await writeFile(join(directory, name), 'replacement-protected');
  await assert.rejects(cache.get(item, owner), { code: 'RESOURCE_STORAGE_CHANGED' }); await assert.rejects(cache.stats(owner), { code: 'RESOURCE_STORAGE_CHANGED' });
  assert.equal(await readFile(join(directory, name), 'utf8'), 'replacement-protected'); assert.deepEqual(await readFile(join(preserved, name)), bytes);
});

test('oversized corrupted indexed blob remains visible in actual occupied bytes and rejects new cache writes', async t => {
  const { directory, cache } = await setup(t, 256), owner = authority(), bytes = Buffer.from('abc'); await cache.put(ref(bytes), bytes, owner);
  const state = JSON.parse(await readFile(join(directory, 'cache.json'), 'utf8')), filename = join(directory, `${state.entries[0].key}.blob`);
  const file = await open(filename, 'r+'); await file.truncate(300 * 1024 * 1024); await file.close();
  const stats = await cache.stats(owner); assert.equal(stats.invalidBytes, 300 * 1024 * 1024); assert.ok(stats.occupiedBytes >= stats.invalidBytes); assert.equal(stats.availableBytes, 0);
  const newBytes = Buffer.from('new'); await assert.rejects(cache.put(ref(newBytes, 'new'), newBytes, owner), { code: 'RESOURCE_CACHE_CORRUPT' });
  assert.equal((await cache.clear(owner)).reclaimedBytes, 300 * 1024 * 1024);
});

test('two factories reject stale writer before touching blobs instead of losing first writer metadata', async t => {
  const { directory, cache: a } = await setup(t), b = await createResourceCache({ directory }), owner = authority();
  const aa = Buffer.from('first'), bb = Buffer.from('second'); await a.put(ref(aa, 'a'), aa, owner);
  await assert.rejects(b.put(ref(bb, 'b'), bb, owner), { code: 'RESOURCE_CACHE_REVISION_CONFLICT' });
  const c = await createResourceCache({ directory }); assert.equal((await c.get(ref(aa, 'a'), owner)).status, 'HIT'); assert.equal((await c.get(ref(bb, 'b'), owner)).status, 'MISS');
});

test('parallel sibling factory writes share process queue and only current revision can commit', async t => {
  const { directory, cache: a } = await setup(t), b = await createResourceCache({ directory }), owner = authority(); const aa = Buffer.from('A'), bb = Buffer.from('B');
  const results = await Promise.allSettled([a.put(ref(aa, 'a'), aa, owner), b.put(ref(bb, 'b'), bb, owner)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1); assert.equal(results.find(item => item.status === 'rejected').reason.code, 'RESOURCE_CACHE_REVISION_CONFLICT');
  const c = await createResourceCache({ directory }); assert.equal((await c.get(ref(aa, 'a'), owner)).status, 'HIT');
});
