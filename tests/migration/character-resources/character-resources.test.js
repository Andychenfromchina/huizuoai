import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, rename, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createCharacterResources } from '../../../app/input/packages/dsh-character-settings/lib/character-resources.js';
import { createRouteHandler, apply } from '../../../app/input/packages/dsh-character-settings/lib/index.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVx8AAAAASUVORK5CYII=', 'base64');
const sha = createHash('sha256').update(PNG).digest('hex');
const owner = memberId => ({ accountOwner: { platformOrigin: 'https://test-only.invalid', memberId }, assertCurrent() {} });
async function fixture(t, count = 1) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-character-resources-')));
  t.after(() => rm(dir, { recursive: true }));
  const source = join(dir, 'source'), directory = join(dir, 'user-data');
  await mkdir(join(source, 'catalog'), { recursive: true }); await mkdir(join(source, 'thumbs'));
  const catalog = { groups_not_returned_by_source: 0, groups: Array.from({ length: count }, (_, i) => ({ group_id: `group-${i + 1}`, name: '测试', metadata: { Gender: '女', Age: 37, Country: '中国', Occupation: '教师', Temperament: '温和' }, images: [{ asset_id: `image-${i + 1}` }] })) };
  const manifest = { assets: catalog.groups.map((group, i) => ({ group_id: group.group_id, asset_id: group.images[0].asset_id, image_file: i === 0 ? 'thumbs/image.png' : `thumbs/image-${i + 1}.png`, image_metadata: { sha256: sha, bytes: PNG.length, width: 1, height: 1, mime_type: 'image/png' } })) };
  await writeFile(join(source, 'catalog/public-avatar-catalog.json'), JSON.stringify(catalog));
  await writeFile(join(source, 'download-manifest.json'), JSON.stringify(manifest));
  for (const item of manifest.assets) await writeFile(join(source, item.image_file), PNG);
  let picks = 0;
  const options = { directory, approveRoot: async () => { picks++; return source; }, pickerAvailable: () => true };
  return { dir, source, directory, options, api: createCharacterResources(options), auth: owner('TEST_ONLY_A'), picks: () => picks };
}
function blockSourceReads(t, f) {
  const original = fs.promises.open;
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  fs.promises.open = async (file, ...args) => {
    if (typeof file === 'string' && file.startsWith(join(f.source, 'thumbs') + '/')) { calls++; await gate; }
    return original(file, ...args);
  };
  syncBuiltinESMExports();
  t.after(() => { release(); fs.promises.open = original; syncBuiltinESMExports(); });
  return { calls: () => calls, release, async waitFor(count) {
    for (let i = 0; i < 200 && calls < count; i++) await delay(5);
    assert.equal(calls, count, 'actual source open count');
  } };
}
const previewRef = (active, requestId = randomUUID(), assetId = 'image-1') => ({ rootId: active.rootId, revision: active.revision, assetId, contentSha256: sha, requestId });
const outcome = promise => promise.then(value => ({ value }), error => ({ error }));
async function waitForPreviewRelease(f, requestId) {
  for (let i = 0; i < 200; i++) {
    const receipt = await f.api.read('resource-preview-request', { requestId }, f.auth);
    if (!receipt.underlyingPending) return receipt;
    await delay(5);
  }
  assert.fail('preview underlying job did not finish');
}
async function scan(f) {
  const operationId = randomUUID();
  await f.api.mutate('root-start', { action: 'register', operationId }, f.auth);
  for (let i = 0; i < 200; i++) {
    const result = await f.api.read('resource-operation', { operationId }, f.auth);
    if (!['RUNNING', 'CANCEL_REQUESTED'].includes(result.state)) { assert.equal(result.state, 'COMPLETED', JSON.stringify(result)); return f.api.read('resource-summary', {}, f.auth); }
    await delay(5);
  }
  assert.fail('scan did not terminate');
}
test('capabilities are honest and lazy: no source scan, mkdir or model at mount', async t => {
  const f = await fixture(t);
  const caps = await f.api.read('resource-capabilities', {}, f.auth);
  assert.equal(caps.nativePickerAvailable, true); assert.equal(caps.extensionPackSourceConnected, false);
  assert.equal(caps.remoteDistributionEnabled, false); assert.equal(caps.generation, 'UNVERIFIED');
  assert.equal(caps.previewCancellation, true); assert.equal(caps.maxPreviewConsumers, 64); assert.equal(caps.maxPreviewReceipts, 128);
  assert.equal(f.picks(), 0); await assert.rejects(readdir(f.directory), { code: 'ENOENT' });
});
test('resource packs without a connected source return empty installation state and remain unavailable for installation', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 2; i++) assert.deepEqual(await f.api.read('resource-packs', {}, f.auth), { items: [], total: 0 });
  assert.deepEqual(await f.api.read('resource-pack-operation', { operationId: randomUUID() }, f.auth), { state: 'UNKNOWN' });
  const caps = await f.api.read('resource-capabilities', {}, f.auth);
  assert.equal(caps.extensionPackSourceConnected, false); assert.equal(caps.remoteDistributionEnabled, false);
  assert.equal(caps.generation, 'UNVERIFIED'); assert.equal(f.picks(), 0);
  for (const action of ['pack-install', 'pack-update', 'pack-resume']) {
    await assert.rejects(f.api.mutate(action, { packId: 'test', version: '1.0.0', operationId: randomUUID() }, f.auth), { code: 'RESOURCE_PACK_SOURCE_NOT_CONNECTED' });
  }
});
test('trusted picker imports catalog, list/search/detail and persistent offline preview share pins', async t => {
  const f = await fixture(t), active = await scan(f);
  assert.equal(f.picks(), 1); assert.equal(active.groupCount, 1);
  const page = await f.api.read('resource-list', { rootId: active.rootId, revision: active.revision, query: 'image-1' }, f.auth);
  assert.deepEqual(page.items[0].matchedAssetIds, ['image-1']); assert.equal(page.items[0].generationCapability, 'UNVERIFIED');
  const ref = { rootId: active.rootId, revision: active.revision, assetId: 'image-1', contentSha256: sha };
  const first = await f.api.read('resource-preview', ref, f.auth); assert.equal(first.cache, 'STORED'); assert.equal(first.base64, PNG.toString('base64'));
  await rename(f.source, join(f.dir, 'source-offline'));
  const restart = createCharacterResources(f.options);
  const second = await restart.read('resource-preview', ref, f.auth); assert.equal(second.cache, 'HIT'); assert.equal(second.contentSha256, sha);
  assert.equal(JSON.stringify(second).includes(f.dir), false);
  await assert.rejects(restart.read('resource-preview', ref, owner('TEST_ONLY_B')), { code: 'RESOURCE_ROOT_NOT_SELECTED' });
  const cleared = await restart.mutate('cache-clear', { operationId: randomUUID() }, f.auth); assert.equal(cleared.result.reclaimedBytes, PNG.length);
  await assert.rejects(restart.read('resource-preview', ref, f.auth), { code: 'RESOURCE_ROOT_OFFLINE' });
  assert.deepEqual(await readFile(join(f.dir, 'source-offline/thumbs/image.png')), PNG);
});
test('renderer cannot pass paths or fake generation rights; stale revision/unknown pack source fail closed', async t => {
  const f = await fixture(t);
  await assert.rejects(f.api.mutate('root-start', { action: 'register', operationId: randomUUID(), path: f.source }, f.auth), { code: 'RESOURCE_OPERATION_INVALID' });
  const active = await scan(f);
  await assert.rejects(f.api.read('resource-list', { rootId: active.rootId, revision: 'f'.repeat(64) }, f.auth), { code: 'RESOURCE_REVISION_EXPIRED' });
  await assert.rejects(f.api.read('resource-preview', { rootId: active.rootId, revision: active.revision, assetId: 'image-1', contentSha256: sha, path: '/etc/passwd' }, f.auth), { code: 'INVALID_INPUT' });
  await assert.rejects(f.api.mutate('pack-install', { packId: 'test', version: '1.0.0', operationId: randomUUID() }, f.auth), { code: 'RESOURCE_PACK_SOURCE_NOT_CONNECTED' });
});
test('existing Host route exposes bounded resources, rejects cross-site and still delegates legacy mutations', async t => {
  const f = await fixture(t); let legacyCalls = 0;
  const handler = createRouteHandler({ mutate: async body => { legacyCalls++; return { legacy: body.action }; } }, {
    captureOwner: () => f.auth, readPublic: (view, input, captured) => f.api.read(view, input, captured), resourceMutate: (action, input, captured) => f.api.mutate(action, input, captured) });
  const server = createServer(handler); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/baishang/characters`;
  const response = await fetch(`${base}?view=resource-capabilities&input=%7B%7D`);
  assert.equal(response.status, 200); assert.equal((await response.json()).data.remoteDistributionEnabled, false);
  const packs = await fetch(`${base}?view=resource-packs&input=%7B%7D`);
  assert.equal(packs.status, 200); assert.deepEqual((await packs.json()).data, { items: [], total: 0 });
  const headers = { 'content-type': 'application/json', origin: new URL(base).origin };
  const legacy = await fetch(base, { method: 'POST', headers, body: JSON.stringify({ action: 'legacy-test' }) });
  assert.equal(legacy.status, 200); assert.equal(legacyCalls, 1);
  const rejected = await fetch(base, { method: 'POST', headers: { ...headers, origin: 'https://other.invalid' }, body: JSON.stringify({ resourceAction: 'root-start', input: { action: 'register', operationId: randomUUID() } }) });
  assert.equal(rejected.status, 403); assert.equal(f.picks(), 0);
  const malicious = await fetch(base, { method: 'POST', headers, body: JSON.stringify({ resourceAction: 'root-start', input: { action: 'register', operationId: randomUUID(), path: f.source } }) });
  assert.equal(malicious.status, 422); assert.equal(f.picks(), 0);
});
test('plugin apply uses existing native picker service, deferred capability and disposal revokes owner', async t => {
  const f = await fixture(t), services = new Map(), effects = [], routes = [];
  const ctx = { get: key => services.get(key), provide: (key, value) => services.set(key, value),
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') effects.push(cleanup); },
    webServer: { register: route => { routes.push(route); return () => {}; } } };
  services.set('membershipSession', { getSessionGeneration: () => 1, captureBusinessSession: () => f.auth });
  apply(ctx, { storagePath: join(f.directory, 'characters.json') });
  assert.equal(routes.length, 2); assert.equal(services.has('characterResources'), true);
  const api = services.get('characterResources');
  assert.equal((await api.read('resource-capabilities', {}, f.auth)).nativePickerAvailable, false);
  // Composition smoke only, not an Electron/Loader acceptance substitute.
  services.set('directoryPicker', { capability: () => ({ kind: 'native', pick: async signal => { assert.equal(signal.aborted, false); return f.source; } }) });
  assert.equal((await api.read('resource-capabilities', {}, f.auth)).nativePickerAvailable, true);
  await assert.rejects(readdir(f.directory), { code: 'ENOENT' });
  effects.reverse().forEach(dispose => dispose());
  await assert.rejects(api.read('resource-capabilities', {}, f.auth), { code: 'MEMBER_CHANGED' });
});
test('plugin picker cancellation reaches the native signal and retains its operation until the picker settles', async t => {
  for (const settlement of ['abort-rejection', 'late-selection']) await t.test(settlement, async t => {
    const f = await fixture(t), services = new Map(), effects = [];
    const ctx = { get: key => services.get(key), provide: (key, value) => services.set(key, value),
      effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') effects.push(cleanup); },
      webServer: { register: () => () => {} } };
    services.set('membershipSession', { getSessionGeneration: () => 1, captureBusinessSession: () => f.auth });
    let resolvePicker, rejectPicker, entered, pickerSignal, picks = 0;
    const pending = new Promise((resolve, reject) => { resolvePicker = resolve; rejectPicker = reject; });
    const picked = new Promise(resolve => { entered = resolve; });
    services.set('directoryPicker', { capability: () => ({ kind: 'native', pick(signal) {
      picks++; pickerSignal = signal; entered(); return picks === 1 ? pending : Promise.resolve(f.source);
    } }) });
    apply(ctx, { storagePath: join(f.directory, 'characters.json') });
    const api = services.get('characterResources'), operationId = randomUUID();
    const finish = async id => {
      for (let i = 0; i < 200; i++) {
        const receipt = await api.read('resource-operation', { operationId: id }, f.auth);
        if (!['RUNNING', 'CANCEL_REQUESTED'].includes(receipt.state)) return receipt;
        await delay(5);
      }
      assert.fail('picker operation did not settle');
    };
    try {
      await api.mutate('root-start', { action: 'register', operationId }, f.auth); await picked;
      assert.equal(pickerSignal.aborted, false);
      assert.equal((await api.mutate('root-cancel', { operationId }, f.auth)).state, 'CANCEL_REQUESTED');
      assert.equal(pickerSignal.aborted, true);
      assert.equal((await api.read('resource-operation', { operationId }, f.auth)).state, 'CANCEL_REQUESTED');
      assert.equal((await api.mutate('root-start', { action: 'register', operationId }, f.auth)).state, 'CANCEL_REQUESTED');
      await assert.rejects(api.mutate('root-start', { action: 'register', operationId: randomUUID() }, f.auth), { code: 'RESOURCE_OPERATION_BUSY' });
      if (settlement === 'abort-rejection') rejectPicker(new DOMException('native picker aborted', 'AbortError'));
      else resolvePicker(f.source);
      const cancelled = await finish(operationId);
      assert.equal(cancelled.operationId, operationId); assert.equal(cancelled.state, 'CANCELLED');
      assert.equal(cancelled.errorCode, 'RESOURCE_CANCELLED');
      assert.equal(await api.read('resource-summary', {}, f.auth), null);
      assert.equal((await api.mutate('root-start', { action: 'register', operationId }, f.auth)).state, 'CANCELLED');
      assert.equal(picks, 1);
      const restarted = createCharacterResources({ directory: join(f.directory, 'character-resources') });
      assert.deepEqual(await restarted.read('resource-operation', { operationId }, f.auth), cancelled);
      assert.equal(await restarted.read('resource-summary', {}, f.auth), null);
      const nextId = randomUUID();
      await api.mutate('root-start', { action: 'register', operationId: nextId }, f.auth);
      assert.equal((await finish(nextId)).state, 'COMPLETED'); assert.equal(picks, 2);
      assert.deepEqual(await api.read('resource-operation', { operationId }, f.auth), cancelled);
    } finally {
      resolvePicker(null); await finish(operationId); effects.reverse().forEach(dispose => dispose());
    }
  });
});
test('corrupt disposable cache cannot block source index, direct preview or root management', async t => {
  const f = await fixture(t), active = await scan(f);
  const ref = { rootId: active.rootId, revision: active.revision, assetId: 'image-1', contentSha256: sha };
  await f.api.read('resource-preview', ref, f.auth);
  await writeFile(join(f.directory, 'cache/cache.json'), '{broken');
  const restarted = createCharacterResources(f.options);
  assert.equal((await restarted.read('resource-list', { rootId: active.rootId, revision: active.revision }, f.auth)).total, 1);
  assert.equal((await restarted.read('resource-group', { rootId: active.rootId, revision: active.revision, groupId: 'group-1' }, f.auth)).item.groupId, 'group-1');
  const response = await restarted.read('resource-preview', ref, f.auth);
  assert.equal(response.cache, 'BYPASSED_ERROR'); assert.equal(response.cacheErrorCode, 'RESOURCE_CACHE_METADATA_INVALID');
  assert.equal(response.base64, PNG.toString('base64'));
  await restarted.mutate('cache-recover', {}, f.auth);
  assert.equal((await restarted.read('resource-preview', ref, f.auth)).contentSha256, sha);
});

test('a stale cache factory rejects its mutation and reloads on the next read without replay', async t => {
  const f = await fixture(t), active = await scan(f);
  await f.api.read('resource-cache', {}, f.auth);
  const second = createCharacterResources(f.options);
  await second.read('resource-cache', {}, f.auth);
  await f.api.read('resource-preview', previewRef(active), f.auth);
  const operationId = randomUUID();
  await assert.rejects(second.mutate('cache-clear', { operationId }, f.auth), { code: 'RESOURCE_CACHE_REVISION_CONFLICT' });
  const stats = await second.read('resource-cache', {}, f.auth);
  assert.equal(stats.currentOwnerEntries, 1);
  assert.equal((await second.read('resource-cache-operation', { operationId }, f.auth)).state, 'UNKNOWN');
  assert.equal((await second.read('resource-preview', previewRef(active), f.auth)).cache, 'HIT');
});

test('explicit cache recovery handles missing metadata and retains unknown-scope blobs', async t => {
  const f = await fixture(t), active = await scan(f);
  await f.api.read('resource-preview', previewRef(active), f.auth);
  const cacheDir = join(f.directory, 'cache');
  const before = await readdir(cacheDir);
  await rm(join(cacheDir, 'cache.json'));
  const restarted = createCharacterResources(f.options);
  await assert.rejects(restarted.read('resource-cache', {}, f.auth), { code: 'RESOURCE_CACHE_METADATA_MISSING' });
  const recovered = await restarted.mutate('cache-recover', {}, f.auth);
  assert.equal(recovered.recovery.state, 'UNKNOWN_SCOPE');
  assert.equal(recovered.unknownScopeBytes, PNG.length);
  for (const file of before.filter(name => name.endsWith('.blob'))) assert.deepEqual(await readFile(join(cacheDir, file)), PNG);
});

test('deduplicated preview cancels one consumer while another receives one actual source read', async t => {
  const f = await fixture(t), active = await scan(f), blocked = blockSourceReads(t, f);
  const first = previewRef(active), second = previewRef(active);
  const a = outcome(f.api.read('resource-preview', first, f.auth)), b = outcome(f.api.read('resource-preview', second, f.auth));
  await blocked.waitFor(1);
  const cancelled = await f.api.mutate('preview-cancel', { requestId: first.requestId }, f.auth);
  assert.equal(cancelled.state, 'CANCELLED'); assert.equal(cancelled.underlyingPending, true);
  assert.equal((await a).error.code, 'RESOURCE_PREVIEW_CANCELLED');
  assert.equal((await f.api.read('resource-preview-request', { requestId: second.requestId }, f.auth)).state, 'RUNNING');
  blocked.release(); assert.equal((await b).value.base64, PNG.toString('base64')); assert.equal(blocked.calls(), 1);
  const receipt = await waitForPreviewRelease(f, second.requestId);
  assert.equal(receipt.state, 'COMPLETED'); assert.equal(Object.hasOwn(receipt, 'base64'), false);
});

test('all-consumer cancellation retains all four slots until actual reads settle; fifth rejects without queuing', async t => {
  const f = await fixture(t, 5), active = await scan(f), blocked = blockSourceReads(t, f);
  const refs = Array.from({ length: 4 }, (_, i) => previewRef(active, randomUUID(), `image-${i + 1}`));
  const pending = refs.map(ref => outcome(f.api.read('resource-preview', ref, f.auth)));
  await blocked.waitFor(4);
  const fifth = previewRef(active, randomUUID(), 'image-5');
  await assert.rejects(f.api.read('resource-preview', fifth, f.auth), { code: 'RESOURCE_PREVIEW_BUSY' });
  for (const ref of refs) assert.equal((await f.api.mutate('preview-cancel', { requestId: ref.requestId }, f.auth)).underlyingPending, true);
  assert((await Promise.all(pending)).every(x => x.error.code === 'RESOURCE_PREVIEW_CANCELLED'));
  await assert.rejects(f.api.read('resource-preview', fifth, f.auth), { code: 'RESOURCE_PREVIEW_BUSY' });
  assert.equal(blocked.calls(), 4);
  blocked.release(); await Promise.all(refs.map(ref => waitForPreviewRelease(f, ref.requestId)));
  assert.equal((await f.api.read('resource-preview', fifth, f.auth)).base64, PNG.toString('base64'));
  assert.equal(blocked.calls(), 5);
});

test('request identity binds reference, unknown early cancel prevents admission, and receipts are owner scoped and bounded', async t => {
  const f = await fixture(t, 2), active = await scan(f), blocked = blockSourceReads(t, f);
  const ref = previewRef(active), pending = outcome(f.api.read('resource-preview', ref, f.auth));
  await blocked.waitFor(1);
  const repeated = await f.api.read('resource-preview', ref, f.auth);
  assert.equal(repeated.state, 'RUNNING'); assert.equal(Object.hasOwn(repeated, 'base64'), false);
  await assert.rejects(f.api.read('resource-preview', { ...ref, assetId: 'image-2' }, f.auth), { code: 'RESOURCE_PREVIEW_REQUEST_CONFLICT' });
  assert.equal((await f.api.read('resource-preview-request', { requestId: ref.requestId }, owner('TEST_ONLY_B'))).state, 'UNKNOWN');
  await f.api.mutate('preview-cancel', { requestId: ref.requestId }, owner('TEST_ONLY_B'));
  assert.equal((await f.api.read('resource-preview-request', { requestId: ref.requestId }, f.auth)).state, 'RUNNING');
  blocked.release(); assert((await pending).value); await waitForPreviewRelease(f, ref.requestId);
  await assert.rejects(f.api.read('resource-preview', ref, f.auth), { code: 'RESOURCE_PREVIEW_REQUEST_TERMINAL' });
  const early = previewRef(active); await f.api.mutate('preview-cancel', { requestId: early.requestId }, f.auth);
  await assert.rejects(f.api.read('resource-preview', early, f.auth), { code: 'RESOURCE_PREVIEW_CANCELLED' });
  await assert.rejects(f.api.read('resource-preview', { ...early, requestId: null }, f.auth), { code: 'INVALID_INPUT' });
  for (let i = 0; i < 130; i++) await f.api.mutate('preview-cancel', { requestId: randomUUID() }, f.auth);
  assert.equal((await f.api.read('resource-preview-request', { requestId: early.requestId }, f.auth)).state, 'UNKNOWN');
});

test('revoked owner generation receives no bytes while a valid same-owner consumer can finish', async t => {
  const f = await fixture(t), active = await scan(f), blocked = blockSourceReads(t, f);
  let valid = true;
  const stale = { accountOwner: f.auth.accountOwner, assertCurrent() { if (!valid) throw Object.assign(Error('changed'), { code: 'MEMBER_CHANGED' }); } };
  const first = previewRef(active), second = previewRef(active);
  const a = outcome(f.api.read('resource-preview', first, stale)), b = outcome(f.api.read('resource-preview', second, f.auth));
  await blocked.waitFor(1); valid = false; blocked.release();
  assert.equal((await a).error.code, 'MEMBER_CHANGED'); assert.equal((await b).value.base64, PNG.toString('base64')); assert.equal(blocked.calls(), 1);
  assert.equal((await waitForPreviewRelease(f, first.requestId)).state, 'FAILED');
});

test('64 active consumers bound a shared read without queueing additional consumers', async t => {
  const f = await fixture(t), active = await scan(f), blocked = blockSourceReads(t, f);
  const refs = Array.from({ length: 64 }, () => previewRef(active));
  const pending = refs.map(ref => outcome(f.api.read('resource-preview', ref, f.auth)));
  await blocked.waitFor(1);
  await assert.rejects(f.api.read('resource-preview', previewRef(active), f.auth), { code: 'RESOURCE_PREVIEW_BUSY' });
  blocked.release(); assert((await Promise.all(pending)).every(x => x.value?.base64 === PNG.toString('base64')));
  assert.equal(blocked.calls(), 1);
});

test('captured membership survives awaits only for its original session and service registration', async t => {
  for (const change of ['same-account-relogin', 'A-B-A', 'service-replacement', 'same-original-wrapper']) await t.test(change, async t => {
    const f = await fixture(t), services = new Map(), effects = [], routes = [];
    let generation = 1, token = 1, captures = 0, release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const membership = { getSessionGeneration: () => generation, captureBusinessSession() {
      captures++; const originalToken = token;
      return { accountOwner: f.auth.accountOwner, assertCurrent() { if (token !== originalToken) throw Error('session revoked'); } };
    } };
    services.set('membershipSession', membership);
    services.set('arkPublicAssets', { async readConfigSummary() { entered(); await gate; return { providers: [] }; } });
    const ctx = { get: key => services.get(key), provide: (key, value) => services.set(key, value),
      effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') effects.push(cleanup); },
      webServer: { register(route) { routes.push(route); return () => {}; } } };
    apply(ctx, { storagePath: join(f.directory, 'characters.json') });
    const server = createServer(routes[0].handler); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const pending = fetch('http://127.0.0.1:' + server.address().port + '/api/baishang/characters?view=public-config');
      await ready;
      if (change === 'same-account-relogin') token++;
      if (change === 'A-B-A') { token += 2; generation += 2; }
      if (change === 'service-replacement') services.set('membershipSession', { ...membership });
      if (change === 'same-original-wrapper') services.set('membershipSession', { ...membership, [Symbol.for('cordis.original')]: membership });
      release(); const result = await pending;
      assert.equal(result.status, change === 'same-original-wrapper' ? 200 : 409);
      assert.equal(captures, 1);
    } finally { release(); await new Promise(resolve => server.close(resolve)); effects.reverse().forEach(dispose => dispose()); }
  });
});
