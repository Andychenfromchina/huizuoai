import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CharacterStoreError, characterOwner } from './role-store.js';
import { buildResourceIndex, queryResourceIndex, resourceGroup, validateResourceIndex, RESOURCE_LIMITS } from './resource-index.js';
import { createLocalResources, resourceOwner, validateResourcePreview } from './local-resources.js';
import { createResourceCache } from './resource-cache.js';
import { createResourcePacks } from './resource-packs.js';

export const RESOURCE_VIEWS = ['resource-capabilities', 'resource-summary', 'resource-list', 'resource-group', 'resource-preview', 'resource-preview-request', 'resource-operation', 'resource-cache', 'resource-cache-operation', 'resource-packs', 'resource-pack-operation'];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const ASSET = /^[A-Za-z0-9_-]{1,128}$/;
const fail = (code, status = 422) => { throw new CharacterStoreError(code, `资源请求失败：${code}`, status); };
function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('INVALID_INPUT');
}

/** One existing Host route, local storage only. Trusted picker/pack seams are never taken from renderer input. */
export function createCharacterResources({ directory, approveRoot, pickerAvailable = () => false, packSource }) {
  let rootPromise, cachePromise, packs;
  const pending = new Map(), requests = new Map();
  const requestKey = (requestId, captured) => {
    if (typeof requestId !== 'string' || !UUID.test(requestId)) fail('INVALID_INPUT');
    return JSON.stringify([resourceOwner(captured), requestId]);
  };
  const trimReceipts = () => {
    let terminal = [...requests.values()].filter(entry => entry.receipt).length;
    for (const [key, entry] of requests) if (terminal > 128 && entry.receipt) { requests.delete(key); terminal--; }
  };
  const requestReceipt = entry => entry?.receipt ? { ...entry.receipt } : entry ? { requestId: entry.requestId, state: 'RUNNING', underlyingPending: true } : { state: 'UNKNOWN' };
  function settle(consumer, state, response, error) {
    if (requests.get(consumer.key) !== consumer) return;
    const receipt = { requestId: consumer.requestId, state, underlyingPending: pending.has(consumer.refKey), ...(error ? { errorCode: error.code ?? 'RESOURCE_PREVIEW_FAILED' } : {}) };
    requests.set(consumer.key, { refKey: consumer.refKey, receipt });
    consumer.job.consumers.delete(consumer.key);
    if (error) consumer.reject(error); else consumer.resolve({ ...response, requestId: consumer.requestId });
    trimReceipts();
  }
  function cancelPreview(input, captured) {
    fields(input, ['requestId']);
    const key = requestKey(input.requestId, captured), entry = requests.get(key);
    if (entry?.receipt) return requestReceipt(entry);
    if (entry) {
      settle(entry, 'CANCELLED', null, new CharacterStoreError('RESOURCE_PREVIEW_CANCELLED', '预览请求已取消', 409));
      if (!entry.job.consumers.size) { entry.job.cancelled = true; entry.job.stopping = true; }
    } else {
      // A cancel can overtake admission; a bounded tombstone prevents that request from starting later.
      requests.set(key, { refKey: null, receipt: { requestId: input.requestId, state: 'CANCELLED', errorCode: 'RESOURCE_PREVIEW_CANCELLED', underlyingPending: false } });
      trimReceipts();
    }
    return requestReceipt(requests.get(key));
  }
  const loadRoots = () => rootPromise ??= createLocalResources({ dataDir: join(directory, 'indexes'), approveRoot,
      buildIndex: async ({ readJson, onProgress, signal }) => {
        onProgress({ phase: 'READ_CATALOG', completed: 0, total: null });
        const catalog = await readJson('catalog/public-avatar-catalog.json');
        signal.throwIfAborted();
        onProgress({ phase: 'READ_MANIFEST', completed: 1, total: null });
        const manifest = await readJson('download-manifest.json');
        signal.throwIfAborted();
        return buildResourceIndex({ catalog, manifest });
      } }).catch(error => { rootPromise = undefined; throw error; });
  const loadCache = () => cachePromise ??= createResourceCache({ directory: join(directory, 'cache') })
    .catch(error => { cachePromise = undefined; throw error; });
  const discardStaleCache = error => {
    if (error?.code === 'RESOURCE_CACHE_REVISION_CONFLICT') cachePromise = undefined;
  };
  async function cacheCall(method, ...args) {
    try { return await (await loadCache())[method](...args); }
    catch (error) { discardStaleCache(error); throw error; } // Reload on the next request, never replay a mutation.
  }
  const loadPacks = () => packs ??= createResourcePacks({ directory: join(directory, 'packs'), ...(packSource ?? {}) });
  const checkRevision = (snapshot, input) => {
    if (!snapshot.active || !snapshot.index) fail('RESOURCE_ROOT_NOT_SELECTED', 409);
    validateResourceIndex(snapshot.index);
    if (input.rootId !== snapshot.active.rootId || input.revision !== snapshot.active.revision) fail('RESOURCE_REVISION_EXPIRED', 409);
  };
  const packEnabled = () => typeof packSource?.resolveManifest === 'function' && typeof packSource?.readFile === 'function';
  async function preview(input, captured) {
    fields(input, ['rootId', 'revision', 'assetId', 'contentSha256', 'requestId']);
    if (typeof input.rootId !== 'string' || !UUID.test(input.rootId) || typeof input.revision !== 'string' || !HASH.test(input.revision)
      || typeof input.assetId !== 'string' || !ASSET.test(input.assetId) || typeof input.contentSha256 !== 'string' || !HASH.test(input.contentSha256)) fail('INVALID_INPUT');
    input = { ...input };
    const ownerKey = resourceOwner(captured), requestId = input.requestId === undefined ? randomUUID() : input.requestId, consumerKey = requestKey(requestId, captured);
    const key = JSON.stringify([ownerKey, input.rootId, input.revision, input.assetId, input.contentSha256]);
    const prior = requests.get(consumerKey);
    if (prior) {
      if (prior.refKey !== null && prior.refKey !== key) fail('RESOURCE_PREVIEW_REQUEST_CONFLICT', 409);
      if (prior.receipt) fail(prior.receipt.state === 'CANCELLED' ? 'RESOURCE_PREVIEW_CANCELLED' : 'RESOURCE_PREVIEW_REQUEST_TERMINAL', 409);
      // Repeated admission of the same consumer returns its small receipt, not another unbounded waiter.
      return requestReceipt(prior);
    }
    if ([...requests.values()].filter(entry => !entry.receipt).length >= 64) fail('RESOURCE_PREVIEW_BUSY', 429);
    let job = pending.get(key), start = false;
    if (job?.stopping || job?.finishing) fail('RESOURCE_PREVIEW_BUSY', 429);
    if (!job) {
      if (pending.size >= 4) fail('RESOURCE_PREVIEW_BUSY', 429);
      job = { consumers: new Map(), cancelled: false, authority: null }; start = true;
      job.authority = { accountOwner: characterOwner(captured.accountOwner), assertCurrent() {
        for (const consumer of [...job.consumers.values()]) {
          try { if (resourceOwner(consumer.captured) !== ownerKey) fail('MEMBER_CHANGED', 409); }
          catch { settle(consumer, 'FAILED', null, new CharacterStoreError('MEMBER_CHANGED', '当前会员已变化', 409)); }
        }
        if (!job.consumers.size) { job.stopping = true; fail(job.cancelled ? 'RESOURCE_PREVIEW_CANCELLED' : 'MEMBER_CHANGED', 409); }
      } };
      pending.set(key, job);
    }
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const consumer = { key: consumerKey, requestId, refKey: key, captured, job, promise, resolve, reject };
    requests.set(consumerKey, consumer); job.consumers.set(consumerKey, consumer);
    if (start) void Promise.resolve().then(async () => {
        const captured = job.authority;
        captured.assertCurrent();
        const roots = await loadRoots(), before = await roots.withSnapshot(captured, snapshot => snapshot);
        checkRevision(before, input);
        const pin = before.index.assets.find(asset => asset.assetId === input.assetId && asset.sha256 === input.contentSha256);
        if (!pin) fail('RESOURCE_VERSION_MISSING', 404);
        const ref = { sourceNamespace: before.index.sourceNamespace, region: before.index.region, assetId: pin.assetId,
          contentSha256: pin.sha256, variant: pin.variant ?? 'thumbnail', ownerScope: ownerKey };
        let cache, cached, cacheError;
        try { cache = await loadCache(); cached = await cache.get(ref, captured); }
        catch (error) { discardStaleCache(error); captured.assertCurrent(); if (['MEMBER_CHANGED', 'MEMBERSHIP_LOGIN_REQUIRED'].includes(error?.code)) throw error; cacheError = error; }
        let response;
        if (cached?.status === 'HIT') {
          const media = validateResourcePreview(cached.bytes, pin);
          response = { status: 'AVAILABLE', source: 'PERSISTENT_CACHE', assetId: pin.assetId, contentSha256: pin.sha256,
            bytes: cached.bytes.length, ...media, base64: cached.bytes.toString('base64'), cache: 'HIT' };
        } else {
          response = await roots.preview({ rootId: input.rootId, assetId: pin.assetId, contentSha256: pin.sha256, variant: 'original' }, captured);
          try {
            if (cacheError) throw cacheError;
            await cache.put(ref, Buffer.from(response.base64, 'base64'), captured); response.cache = 'STORED';
          }
          catch (error) {
            discardStaleCache(error);
            captured.assertCurrent();
            if (['MEMBER_CHANGED', 'MEMBERSHIP_LOGIN_REQUIRED'].includes(error?.code)) throw error;
            response.cache = 'BYPASSED_ERROR';
            response.cacheErrorCode = /^[A-Z_]{1,80}$/.test(error?.code ?? '') ? error.code : 'RESOURCE_CACHE_UNAVAILABLE';
          }
        }
        await roots.withSnapshot(captured, snapshot => checkRevision(snapshot, input)); captured.assertCurrent();
        return response;
      }).then(response => {
        job.finishing = true;
        for (const consumer of [...job.consumers.values()]) {
          try { if (resourceOwner(consumer.captured) !== ownerKey) fail('MEMBER_CHANGED', 409); settle(consumer, 'COMPLETED', response); }
          catch { settle(consumer, 'FAILED', null, new CharacterStoreError('MEMBER_CHANGED', '当前会员已变化', 409)); }
        }
      }, error => {
        job.finishing = true;
        for (const consumer of [...job.consumers.values()]) settle(consumer, job.cancelled ? 'CANCELLED' : 'FAILED', null,
          job.cancelled ? new CharacterStoreError('RESOURCE_PREVIEW_CANCELLED', '预览请求已取消', 409) : error);
      }).finally(() => {
        pending.delete(key);
        for (const entry of requests.values()) if (entry.refKey === key && entry.receipt) entry.receipt.underlyingPending = false;
      });
    const result = await promise; captured.assertCurrent(); return { ...result };
  }
  return {
    async read(view, input = {}, captured) {
      resourceOwner(captured);
      if (view === 'resource-capabilities') {
        fields(input, []);
        return { schemaVersion: 1, limits: RESOURCE_LIMITS, maxActiveRootsPerOwner: 1, maxPreviewReads: 4,
          nativePickerAvailable: pickerAvailable() === true, localCatalog: true, persistentCache: true,
          quotaMiB: { default: 512, choices: [256, 512, 1024] }, extensionPackSourceConnected: packEnabled(),
          remoteDistributionEnabled: false, previewCancellation: true, maxPreviewConsumers: 64, maxPreviewReceipts: 128,
          cacheOperationReceipts: true, generation: 'UNVERIFIED' };
      }
      if (view === 'resource-preview') return preview(input, captured);
      if (view === 'resource-preview-request') { fields(input, ['requestId']); return requestReceipt(requests.get(requestKey(input.requestId, captured))); }
      if (view === 'resource-cache') { fields(input, []); return cacheCall('stats', captured); }
      if (view === 'resource-cache-operation') { fields(input, ['operationId']); return cacheCall('operation', input.operationId, captured); }
      if (view === 'resource-packs') { fields(input, []); return (await loadPacks()).list(captured); }
      if (view === 'resource-pack-operation') { fields(input, ['operationId']); return (await loadPacks()).status(input, captured); }
      const roots = await loadRoots(); captured.assertCurrent();
      if (view === 'resource-summary') { fields(input, []); return roots.withSnapshot(captured, snapshot => snapshot.active); }
      if (view === 'resource-operation') { fields(input, ['operationId']); return roots.operation(input.operationId, captured); }
      if (view === 'resource-list') {
        fields(input, ['rootId', 'revision', 'query', 'filters', 'sort', 'pageSize', 'cursor']);
        return roots.withSnapshot(captured, snapshot => { checkRevision(snapshot, input); const { rootId, revision, ...query } = input; return queryResourceIndex(snapshot.index, query); });
      }
      if (view === 'resource-group') { fields(input, ['rootId', 'revision', 'groupId']); return roots.withSnapshot(captured, snapshot => { checkRevision(snapshot, input); return resourceGroup(snapshot.index, input.groupId); }); }
      fail('INVALID_INPUT');
    },
    async mutate(action, input, captured) {
      resourceOwner(captured);
      if (action === 'preview-cancel') return cancelPreview(input, captured);
      if (action === 'root-start') return (await loadRoots()).start(input, captured);
      if (action === 'root-cancel') { fields(input, ['operationId']); return (await loadRoots()).cancel(input.operationId, captured); }
      if (action === 'cache-clear') { fields(input, ['operationId']); return cacheCall('mutate', { action: 'clear', operationId: input.operationId }, captured); }
      if (action === 'cache-quota') { fields(input, ['quotaMiB', 'operationId']); return cacheCall('mutate', { action: 'quota', operationId: input.operationId, quotaMiB: input.quotaMiB }, captured); }
      if (action === 'cache-recover') {
        fields(input, []);
        try { return await cacheCall('stats', captured); }
        catch (error) {
          if (!['RESOURCE_CACHE_METADATA_INVALID', 'RESOURCE_CACHE_METADATA_MISSING'].includes(error?.code)) throw error;
          captured.assertCurrent();
          cachePromise = createResourceCache({ directory: join(directory, 'cache'), recoverCorruptCache: true, recoveryCaptured: captured }).catch(failure => { cachePromise = undefined; throw failure; });
          return (await cachePromise).stats(captured);
        }
      }
      if (['pack-install', 'pack-update', 'pack-resume'].includes(action) && !packEnabled()) fail('RESOURCE_PACK_SOURCE_NOT_CONNECTED', 501);
      const method = { 'pack-install': 'install', 'pack-update': 'update', 'pack-pause': 'pause', 'pack-resume': 'resume', 'pack-cancel': 'cancel', 'pack-uninstall': 'uninstall' }[action];
      if (method) return (await loadPacks())[method](input, captured);
      fail('INVALID_INPUT');
    }
  };
}
