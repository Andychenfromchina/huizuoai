import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createResourcePacks, createLoopbackPackReader, validateResourcePackManifest } from '../../../app/input/packages/dsh-character-settings/lib/resource-packs.js';

const hash = data => createHash('sha256').update(data).digest('hex');
const authority = (id = 'a') => ({ accountOwner: { memberId: id, platformOrigin: 'https://member.test' }, assertCurrent() {} });
const makeManifest = (version = '1.0.0', contents = [Buffer.from('image-a'), Buffer.from('image-b')]) => ({
  schemaVersion: 1, packId: 'sample-pack', version, catalogRevision: hash('catalog'), minAppVersion: '0.5.0',
  groupCount: contents.length, imageCount: contents.length, totalBytes: contents.reduce((sum, b) => sum + b.length, 0),
  groups: contents.map((_, i) => ({ groupId: `group-${i}`, assetIds: [`asset-${i}`] })),
  files: contents.map((data, i) => ({ assetId: `asset-${i}`, path: `images/asset-${i}.png`, bytes: data.length, sha256: hash(data) })),
  rights: { scope: 'LOCAL_TEST', status: 'VERIFIED', evidence: 'Synthetic bytes, no distribution', expiresAt: null }
});
const request = (version = '1.0.0') => ({ packId: 'sample-pack', version, operationId: randomUUID() });
async function fixture(t, options = {}) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-pack-test-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const directory = join(parent, 'packs'), captured = authority();
  let manifest = makeManifest(), reads = 0;
  const deps = {
    directory,
    resolveManifest: async () => ({ trusted: true, manifest }),
    readFile: async ({ file }) => { reads++; return Buffer.from(file.assetId === 'asset-0' ? 'image-a' : 'image-b'); },
    referenceGuard: async () => ({ allowed: true, allReferencesChecked: true, referencedAssetIds: [], assertCurrent() {}, release() {} }),
    ...options
  };
  return { parent, directory, captured, deps, api: createResourcePacks(deps), get reads() { return reads; }, setManifest(value) { manifest = value; } };
}
const rejectsCode = (promise, code) => assert.rejects(promise, error => error.code === code);

test('local install persists files and complete operation; reopen and idempotent call do not reread', async t => {
  const f = await fixture(t), input = request();
  const result = await f.api.install(input, f.captured);
  assert.equal(result.state, 'COMPLETED'); assert.equal(result.readBytes, 14); assert.equal(f.reads, 2);
  const reopened = createResourcePacks(f.deps);
  assert.equal((await reopened.status({ operationId: input.operationId }, f.captured)).state, 'COMPLETED');
  assert.equal((await reopened.list(f.captured)).items[0].version, '1.0.0');
  await reopened.install(input, f.captured); assert.equal(f.reads, 2);
  await rejectsCode(reopened.install({ ...input, version: '2.0.0' }, f.captured), 'PACK_OPERATION_CONFLICT');
  const dirs = await readdir(f.directory); assert.equal(dirs.length, 1);
  assert.equal((await readdir(join(f.directory, dirs[0]))).includes('.job.lock'), false);
});

test('failed update preserves previous active version, valid update reuses unchanged bytes', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  f.setManifest(makeManifest('2.0.0', [Buffer.from('image-a'), Buffer.from('changed')]));
  const bad = await f.api.update(request('2.0.0'), f.captured);
  assert.equal(bad.state, 'FAILED'); assert.equal(bad.errorCode, 'PACK_FILE_HASH_MISMATCH');
  assert.equal((await f.api.list(f.captured)).items[0].version, '1.0.0');
  const good = createResourcePacks({ ...f.deps, readFile: async () => Buffer.from('changed') });
  const updated = await good.resume({ operationId: bad.operationId }, f.captured);
  assert.equal(updated.state, 'COMPLETED'); assert.equal(updated.reusedBytes, 7); assert.equal(updated.readBytes, 7);
  assert.equal((await good.list(f.captured)).items[0].version, '2.0.0');
});

test('pause persists; fresh factory resumes verified partial files only once', async t => {
  let release, signal, reached;
  const reachedPromise = new Promise(resolve => { reached = resolve; });
  const f = await fixture(t, { readFile: async ({ file, signal: s }) => {
    if (file.assetId === 'asset-0') return Buffer.from('image-a');
    signal = s; reached(); return new Promise(resolve => { release = () => resolve(Buffer.from('image-b')); });
  } });
  const input = request(), running = f.api.install(input, f.captured);
  await reachedPromise;
  assert.equal((await f.api.pause({ operationId: input.operationId }, f.captured)).state, 'PAUSE_REQUESTED');
  assert.equal(signal.aborted, true); release(); assert.equal((await running).state, 'PAUSED');
  assert.equal((await f.api.list(f.captured)).total, 0);
  const rereads = [], reopened = createResourcePacks({ ...f.deps, readFile: async ({ file }) => { rereads.push(file.assetId); return Buffer.from('image-b'); } });
  assert.equal((await reopened.resume({ operationId: input.operationId }, f.captured)).state, 'COMPLETED');
  assert.deepEqual(rereads, ['asset-1']);
});

test('cancel invalidates late worker and cannot resume or activate', async t => {
  let release, reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const f = await fixture(t, { readFile: async () => { reached(); return new Promise(resolve => { release = resolve; }); } });
  const input = request(), pending = f.api.install(input, f.captured); await ready;
  assert.equal((await f.api.cancel({ operationId: input.operationId }, f.captured)).state, 'CANCEL_REQUESTED');
  release(Buffer.from('image-a'));
  assert.equal((await pending).state, 'CANCELLED'); assert.equal((await f.api.list(f.captured)).total, 0);
  const resumed = await f.api.resume({ operationId: input.operationId }, f.captured);
  assert.equal(resumed.state, 'CANCELLED'); assert.equal((await f.api.list(f.captured)).total, 0);
});

test('owner changes prevent late state and package visibility; new owner never sees old state', async t => {
  let valid = true, release, reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const f = await fixture(t, { readFile: async () => { reached(); return new Promise(resolve => { release = resolve; }); } });
  f.captured.assertCurrent = () => { if (!valid) throw Object.assign(Error('owner changed'), { code: 'MEMBER_CHANGED' }); };
  const pending = f.api.install(request(), f.captured); await ready; valid = false; release(Buffer.from('image-a'));
  await rejectsCode(pending, 'MEMBER_CHANGED'); assert.equal((await f.api.list(authority('b'))).total, 0);
  valid = true; assert.equal((await f.api.list(f.captured)).total, 0);
});

test('concurrent same-scope jobs stop; another owner remains isolated', async t => {
  let release, reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const f = await fixture(t, { readFile: async ({ file }) => {
    if (file.assetId === 'asset-1') return Buffer.from('image-b');
    reached(); return new Promise(resolve => { release = resolve; });
  } });
  const pending = f.api.install(request(), f.captured); await ready;
  await rejectsCode(createResourcePacks(f.deps).install(request(), f.captured), 'PACK_BUSY');
  assert.equal((await f.api.list(authority('b'))).total, 0);
  release(Buffer.from('image-a')); assert.equal((await pending).state, 'COMPLETED');
});

test('missing or incomplete reference guard and active references block uninstall; approved uninstall reclaims exact bytes', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  const input = request();
  await rejectsCode(createResourcePacks({ ...f.deps, referenceGuard: undefined }).uninstall(input, f.captured), 'PACK_REFERENCE_CHECK_REQUIRED');
  await rejectsCode(createResourcePacks({ ...f.deps, referenceGuard: async () => ({ allowed: true, referencedAssetIds: [] }) }).uninstall(input, f.captured), 'PACK_REFERENCED');
  await rejectsCode(createResourcePacks({ ...f.deps, referenceGuard: async () => ({ allowed: true, allReferencesChecked: true, referencedAssetIds: [] }) }).uninstall(input, f.captured), 'PACK_REFERENCE_LEASE_REQUIRED');
  await rejectsCode(createResourcePacks({ ...f.deps, referenceGuard: async () => ({ allowed: true, referencedAssetIds: ['asset-0'] }) }).uninstall(input, f.captured), 'PACK_REFERENCED');
  assert.equal((await f.api.list(f.captured)).total, 1);
  const done = await f.api.uninstall(input, f.captured);
  assert.equal(done.state, 'COMPLETED'); assert.equal(done.reclaimedBytes, 14); assert.equal(done.retainedBytes, 0);
  assert.equal((await f.api.list(f.captured)).total, 0);
  assert.deepEqual(await f.api.uninstall(input, f.captured), done);
  const [ownerDir] = await readdir(f.directory);
  assert.deepEqual(await readdir(join(f.directory, ownerDir, 'versions')), []);
  assert.deepEqual(await readdir(join(f.directory, ownerDir, 'reclaim')), []);
});

test('hash mismatch and ENOSPC fail without activation or retries', async t => {
  for (const [reader, code] of [
    [async () => Buffer.from('wrong'), 'PACK_FILE_HASH_MISMATCH'],
    [async () => { throw Object.assign(Error('disk full'), { code: 'ENOSPC' }); }, 'PACK_DISK_FULL']
  ]) {
    const f = await fixture(t, { readFile: reader });
    const result = await f.api.install(request(), f.captured);
    assert.equal(result.state, 'FAILED'); assert.equal(result.errorCode, code); assert.equal((await f.api.list(f.captured)).total, 0);
  }
});

test('manifest rejects traversal, absolute URL paths, symlink entry, duplicate assets, wrong count, bounds, rights, and min version', () => {
  const scenarios = [
    m => { m.files[0].path = '../escape.png'; }, m => { m.files[0].path = '/tmp/escape.png'; },
    m => { m.files[0].path = 'https://evil.test/image.png'; }, m => { m.files[0].symlink = 'x'; },
    m => { m.files[1].assetId = m.files[0].assetId; }, m => { m.groupCount = 9; },
    m => { m.files[0].bytes = 8 * 1024 * 1024 + 1; }, m => { m.rights.status = 'UNKNOWN'; },
    m => { m.rights.expiresAt = '2020-01-01T00:00:00Z'; }, m => { m.minAppVersion = '99.0.0'; },
    m => { m.schemaVersion = 2; }, m => { m.packId = 'constructor'; }
  ];
  for (const modify of scenarios) { const manifest = makeManifest(); modify(manifest); assert.throws(() => validateResourcePackManifest(manifest)); }
});

test('manifest pack/group/asset IDs and versions reject numeric and string-coercible values', async t => {
  for (const modify of [
    m => { m.packId = 123; }, m => { m.groups[0].groupId = 123; },
    m => { m.files[0].assetId = 123; m.groups[0].assetIds = [123]; },
    m => { m.version = { toString: () => '1.0.0' }; }, m => { m.minAppVersion = { toString: () => '0.5.0' }; }
  ]) { const manifest = makeManifest(); modify(manifest); assert.throws(() => validateResourcePackManifest(manifest)); }
  const f = await fixture(t);
  await rejectsCode(f.api.install({ ...request(), packId: 123 }, f.captured), 'PACK_INPUT_INVALID');
  await rejectsCode(f.api.uninstall({ ...request(), packId: 123 }, f.captured), 'PACK_INPUT_INVALID');
});

test('renderer path injection and untrusted manifest fail before transport', async t => {
  const f = await fixture(t);
  await rejectsCode(f.api.install({ ...request(), url: 'https://evil.test' }, f.captured), 'PACK_INPUT_INVALID');
  await rejectsCode(createResourcePacks({ ...f.deps, resolveManifest: async () => ({ trusted: false, manifest: makeManifest() }) }).install(request(), f.captured), 'PACK_MANIFEST_UNTRUSTED');
  assert.equal(f.reads, 0); assert.equal(f.api.capabilities().remoteEnabled, false);
});

test('storage root and state symlinks reject without modifying outside data', async t => {
  const f = await fixture(t), outside = join(f.parent, 'outside.json'); await writeFile(outside, 'untouched');
  await f.api.list(f.captured);
  const [ownerDir] = await readdir(f.directory);
  await symlink(outside, join(f.directory, ownerDir, 'state.json'));
  await rejectsCode(f.api.install(request(), f.captured), 'PACK_STORAGE_UNSAFE');
  assert.equal(await readFile(outside, 'utf8'), 'untouched');
  const alias = join(f.parent, 'alias'); await symlink(f.directory, alias);
  await rejectsCode(createResourcePacks({ ...f.deps, directory: join(alias, 'new-child') }).list(f.captured), 'PACK_STORAGE_UNSAFE');
  assert.deepEqual(await readdir(f.directory), [ownerDir]);
});

test('unknown operation is UNKNOWN and absent owner fails closed', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.api.status({ operationId: randomUUID() }, f.captured), { state: 'UNKNOWN' });
  await rejectsCode(f.api.list({ assertCurrent() {} }), 'MEMBERSHIP_LOGIN_REQUIRED');
});

async function serverFixture(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}/` };
}
test('loopback resumes interrupted response only with matching strong ETag and byte range', async t => {
  const bytes = Buffer.from('image-a'), manifest = makeManifest('1.0.0', [bytes]), requests = [];
  const { baseUrl } = await serverFixture(t, (req, res) => {
    requests.push(req.headers);
    if (requests.length === 1) {
      res.writeHead(200, { ETag: '"v1"', 'Content-Length': bytes.length }); res.write(bytes.subarray(0, 3));
      setTimeout(() => res.destroy(), 20); return;
    }
    res.writeHead(206, { ETag: '"v1"', 'Content-Range': 'bytes 3-6/7' }); res.end(bytes.subarray(3));
  });
  const reader = createLoopbackPackReader({ baseUrl });
  assert.deepEqual(await reader({ manifest, file: manifest.files[0] }, authority()), bytes);
  assert.equal(requests.length, 2); assert.equal(requests[1].range, 'bytes=3-'); assert.equal(requests[1]['if-range'], '"v1"');
});

test('loopback changed ETag restarts whole file, never mixes revisions', async t => {
  const bytes = Buffer.from('image-a'), manifest = makeManifest('1.0.0', [bytes]), requests = [];
  const { baseUrl } = await serverFixture(t, (req, res) => {
    requests.push(req.headers);
    if (requests.length === 1) {
      res.writeHead(200, { ETag: '"old"', 'Content-Length': bytes.length }); res.write(Buffer.from('OLD'));
      setTimeout(() => res.destroy(), 20); return;
    }
    res.writeHead(200, { ETag: '"new"' }); res.end(bytes);
  });
  assert.deepEqual(await createLoopbackPackReader({ baseUrl })({ manifest, file: manifest.files[0] }, authority()), bytes);
  assert.equal(requests.length, 2);
});

test('loopback 401/403/404 never retry; 429/503 bounded to three; redirects cannot leave loopback', async t => {
  for (const status of [401, 403, 404, 429, 503, 302]) {
    let count = 0;
    const { baseUrl } = await serverFixture(t, (_req, res) => {
      count++; res.writeHead(status, status === 302 ? { Location: 'https://example.invalid/forbidden' } : {}); res.end('failure');
    });
    const manifest = makeManifest();
    await assert.rejects(createLoopbackPackReader({ baseUrl })({ manifest, file: manifest.files[0] }, authority()));
    assert.equal(count, [401, 403, 404].includes(status) ? 1 : 3);
  }
});

test('loopback forbids production URL, DNS, credentials, URL prefix, invalid range and oversized body', async t => {
  for (const baseUrl of ['https://example.com/', 'http://localhost:3000/', ('http://' + 'user:pass@127.0.0.1:1234/'), 'http://127.0.0.1:3000/path/']) {
    assert.throws(() => createLoopbackPackReader({ baseUrl }));
  }
  const manifest = makeManifest();
  const { baseUrl } = await serverFixture(t, (_req, res) => { res.end('larger-than-declared-file'); });
  await rejectsCode(createLoopbackPackReader({ baseUrl })({ manifest, file: manifest.files[0] }, authority()), 'PACK_HTTP_BODY_TOO_LARGE');
});

test('durable stale running operation resumes using existing ID after lost owner; no automatic restart', async t => {
  let valid = true, release, reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const f = await fixture(t, { readFile: async () => { reached(); return new Promise(resolve => { release = resolve; }); } });
  f.captured.assertCurrent = () => { if (!valid) throw Object.assign(Error('changed'), { code: 'MEMBER_CHANGED' }); };
  const input = request(), pending = f.api.install(input, f.captured); await ready; valid = false; release(Buffer.from('image-a'));
  await rejectsCode(pending, 'MEMBER_CHANGED'); valid = true;
  const reopened = createResourcePacks({ ...f.deps, readFile: async ({ file }) => Buffer.from(file.assetId === 'asset-0' ? 'image-a' : 'image-b') });
  assert.equal((await reopened.status({ operationId: input.operationId }, f.captured)).state, 'RECOVERY_REQUIRED');
  assert.equal((await reopened.resume({ operationId: input.operationId }, f.captured)).state, 'COMPLETED');
});

test('corrupted state cannot redirect version file reads outside managed storage', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  const [ownerDir] = await readdir(f.directory), statePath = join(f.directory, ownerDir, 'state.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  state.installed['sample-pack'].manifestSha256 = '../../outside';
  await writeFile(statePath, JSON.stringify(state));
  await rejectsCode(f.api.list(f.captured), 'PACK_STATE_INVALID');
  await rejectsCode(f.api.update(request('2.0.0'), f.captured), 'PACK_STATE_INVALID');
});

test('activation refuses preexisting symlink version even when stage hashes passed', async t => {
  const f = await fixture(t); await f.api.list(f.captured);
  const [ownerDir] = await readdir(f.directory), versions = join(f.directory, ownerDir, 'versions');
  await mkdir(versions); const outside = join(f.parent, 'outside'); await mkdir(outside);
  await writeFile(join(outside, 'sentinel'), 'untouched');
  await symlink(outside, join(versions, hash(JSON.stringify(makeManifest()))));
  const result = await f.api.install(request(), f.captured);
  assert.equal(result.state, 'FAILED'); assert.equal(result.errorCode, 'PACK_STORAGE_UNSAFE');
  assert.equal((await f.api.list(f.captured)).total, 0); assert.deepEqual(await readdir(outside), ['sentinel']);
});

test('mutated captured account cannot install old-owner response', async t => {
  let release, reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const f = await fixture(t, { readFile: async () => { reached(); return new Promise(resolve => { release = resolve; }); } });
  const pending = f.api.install(request(), f.captured); await ready;
  f.captured.accountOwner = authority('b').accountOwner; release(Buffer.from('image-a'));
  await rejectsCode(pending, 'PACK_OWNER_MISMATCH');
  assert.equal((await f.api.list(authority('a'))).total, 0); assert.equal((await f.api.list(authority('b'))).total, 0);
});

test('malformed resumed range is discarded and full file is fetched on final bounded attempt', async t => {
  const bytes = Buffer.from('image-a'), manifest = makeManifest('1.0.0', [bytes]), requests = [];
  const { baseUrl } = await serverFixture(t, (req, res) => {
    requests.push(req.headers);
    if (requests.length === 1) {
      res.writeHead(200, { ETag: '"v1"', 'Content-Length': 7 }); res.write(bytes.subarray(0, 3)); setTimeout(() => res.destroy(), 20); return;
    }
    if (requests.length === 2) { res.writeHead(206, { ETag: '"v1"', 'Content-Range': 'bytes 1-6/7' }); res.end(bytes.subarray(1)); return; }
    res.writeHead(200, { ETag: '"v1"' }); res.end(bytes);
  });
  assert.deepEqual(await createLoopbackPackReader({ baseUrl })({ manifest, file: manifest.files[0] }, authority()), bytes);
  assert.equal(requests.length, 3); assert.equal(requests[2].range, undefined);
});

test('uninstall old version retains current version and user source file', async t => {
  const f = await fixture(t), source = join(f.parent, 'user-source.png'); await writeFile(source, 'source-preserved');
  await f.api.install(request(), f.captured);
  f.setManifest(makeManifest('2.0.0')); await f.api.update(request('2.0.0'), f.captured);
  const result = await f.api.uninstall(request(), f.captured);
  assert.equal(result.state, 'COMPLETED'); assert.equal(result.reclaimedBytes, 14);
  assert.equal((await f.api.list(f.captured)).items[0].version, '2.0.0');
  assert.equal(await readFile(source, 'utf8'), 'source-preserved');
  const [ownerDir] = await readdir(f.directory), versions = await readdir(join(f.directory, ownerDir, 'versions'));
  assert.equal(versions.length, 1); assert.equal(versions[0], hash(JSON.stringify(makeManifest('2.0.0'))));
});

test('uninstall counts unique physical files instead of double-counting group references', async t => {
  const f = await fixture(t, { readFile: async () => Buffer.from('image-a') });
  f.setManifest(makeManifest('1.0.0', [Buffer.from('image-a'), Buffer.from('image-a')]));
  await f.api.install(request(), f.captured);
  const result = await f.api.uninstall(request(), f.captured);
  assert.equal(result.state, 'COMPLETED'); assert.equal(result.reclaimedBytes, 7); assert.equal(result.retainedBytes, 0);
});

test('failed physical deletion is UNKNOWN, original operation status inspects, repeating never replays', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  const [ownerDir] = await readdir(f.directory), version = join(f.directory, ownerDir, 'versions', hash(JSON.stringify(makeManifest())));
  await chmod(version, 0o500);
  const input = request(), result = await f.api.uninstall(input, f.captured);
  assert.equal(result.state, 'UNKNOWN'); assert.equal(result.reclaimedBytes, 0); assert.equal(result.automaticRetryPerformed, false);
  const quarantine = join(f.directory, ownerDir, 'reclaim', input.operationId);
  let retained = quarantine;
  try { await lstat(quarantine); } catch (error) { if (error.code !== 'ENOENT') throw error; retained = version; }
  t.after(() => chmod(retained, 0o700).catch(() => {}));
  const current = await f.api.status({ operationId: input.operationId }, f.captured);
  assert.equal(current.retainedBytes, 14); assert.equal(current.physicalState, 'PARTIALLY_RETAINED');
  await chmod(retained, 0o700);
  assert.equal((await f.api.uninstall(input, f.captured)).state, 'UNKNOWN');
  assert.equal((await readdir(retained)).length, 2);
  await rejectsCode(f.api.resume({ operationId: input.operationId }, f.captured), 'PACK_UNINSTALL_RECOVERY_REQUIRED');
  await rejectsCode(f.api.install(request(), f.captured), 'PACK_UNINSTALL_RECOVERY_REQUIRED');
});

test('uninstall detects unexpected/symlink content before detaching catalog', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  const [ownerDir] = await readdir(f.directory), version = join(f.directory, ownerDir, 'versions', hash(JSON.stringify(makeManifest())));
  const outside = join(f.parent, 'outside'); await writeFile(outside, 'preserve');
  await symlink(outside, join(version, 'unexpected'));
  await rejectsCode(f.api.uninstall(request(), f.captured), 'PACK_UNINSTALL_UNEXPECTED_CONTENT');
  assert.equal((await f.api.list(f.captured)).total, 1); assert.equal(await readFile(outside, 'utf8'), 'preserve');
});

test('completed file recovery explicitly declares partial files restart from zero', async t => {
  const f = await fixture(t);
  assert.equal(f.api.capabilities().rangeResume, 'COMPLETED_FILES_ONLY');
  assert.equal(f.api.capabilities().partialFileRecovery, 'RESTART_FROM_ZERO');
});

test('uninstall refuses directory swapped for a symlink during reference check', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  const [ownerDir] = await readdir(f.directory), version = join(f.directory, ownerDir, 'versions', hash(JSON.stringify(makeManifest())));
  const outside = join(f.parent, 'outside'); await mkdir(outside); await writeFile(join(outside, 'sentinel'), 'untouched');
  let release, reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const api = createResourcePacks({ ...f.deps, referenceGuard: async () => {
    reached(); await new Promise(resolve => { release = resolve; });
    return { allowed: true, allReferencesChecked: true, referencedAssetIds: [], assertCurrent() {}, release() {} };
  } });
  const pending = api.uninstall(request(), f.captured); await ready;
  await rename(version, `${version}-preserved`); await symlink(outside, version); release();
  await rejectsCode(pending, 'PACK_STORAGE_CHANGED');
  assert.deepEqual(await readdir(outside), ['sentinel']); assert.equal((await f.api.list(f.captured)).total, 1);
});

test('invalidated reference lease stops before physical deletion and releases guard', async t => {
  const f = await fixture(t); await f.api.install(request(), f.captured);
  let checks = 0, released = 0;
  const api = createResourcePacks({ ...f.deps, referenceGuard: async () => ({
    allowed: true, allReferencesChecked: true, referencedAssetIds: [],
    assertCurrent() { if (++checks === 3) throw Object.assign(Error('reference changed'), { code: 'REFERENCE_CHANGED' }); },
    release() { released++; }
  }) });
  const result = await api.uninstall(request(), f.captured);
  assert.equal(result.state, 'UNKNOWN'); assert.equal(result.reclaimedBytes, 0); assert.equal(released, 1);
  assert.equal((await api.status({ operationId: result.operationId }, f.captured)).retainedBytes, 14);
});
