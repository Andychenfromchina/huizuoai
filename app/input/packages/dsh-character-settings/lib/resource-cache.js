import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { readResourceFile, removeResourceFile, resourceDirectory, resourceDirectoryLease, resourceError, resourceHash, resourceOwner, RESOURCE_PREVIEW_LIMIT, writeResourceJson } from './local-resources.js';

const QUOTAS = [256, 512, 1024];
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const REF_FIELDS = ['sourceNamespace', 'region', 'assetId', 'contentSha256', 'variant', 'ownerScope'];
const cacheQueues = new Map();

function reference(input, captured) {
  const ownerKey = resourceOwner(captured);
  if (!input || Object.keys(input).sort().join(',') !== [...REF_FIELDS].sort().join(',')
    || !REF_FIELDS.every(key => typeof input[key] === 'string' && input[key].length > 0 && input[key].length <= 256 && !/[\u0000-\u001f\u007f]/.test(input[key]))
    || !HASH.test(input.contentSha256) || !['public', ownerKey].includes(input.ownerScope)) throw resourceError('RESOURCE_REFERENCE_INVALID');
  const ref = Object.fromEntries(REF_FIELDS.map(key => [key, input[key]]));
  // Even public bytes are only returned through the captured authenticated owner context.
  return { ref, ownerKey, key: resourceHash(JSON.stringify([ownerKey, ...REF_FIELDS.map(key => ref[key])])) };
}

export async function createResourceCache({ directory: inputDirectory, quotaMiB = 512, recoverCorruptCache = false, recoveryCaptured }) {
  if (!QUOTAS.includes(quotaMiB)) throw resourceError('RESOURCE_CACHE_QUOTA_INVALID');
  const recoveryCheck = () => { if (recoverCorruptCache) resourceOwner(recoveryCaptured); };
  recoveryCheck();
  const directory = await resourceDirectory(inputDirectory);
  const assertDirectory = await resourceDirectoryLease(directory);
  recoveryCheck();
  let state = { schemaVersion: 1, quotaMiB, entries: [] }, tick = Date.now(), metadataRevision = null;
  const pins = new Map();
  async function assertRevision() {
    let actual = null;
    try { actual = resourceHash(await readResourceFile(directory, 'cache.json', 16 * 1024 * 1024)); }
    catch (error) { if (error?.code !== 'RESOURCE_FILE_MISSING') throw error; }
    if (actual !== metadataRevision) throw resourceError('RESOURCE_CACHE_REVISION_CONFLICT', 409);
  }
  const serial = fn => {
    const result = (cacheQueues.get(directory) ?? Promise.resolve()).then(async () => { await assertDirectory(); await assertRevision(); const value = await fn(); await assertDirectory(); return value; });
    const tail = result.catch(() => {}); cacheQueues.set(directory, tail);
    tail.finally(() => { if (cacheQueues.get(directory) === tail) cacheQueues.delete(directory); });
    return result;
  };
  const filename = key => `${key}.blob`;
  const pinCount = key => {
    for (const [token, value] of pins) { try { resourceOwner(value.captured); } catch { pins.delete(token); } }
    return [...pins.values()].filter(value => value.key === key).length;
  };
  try {
    await assertDirectory();
    const bytes = await readResourceFile(directory, 'cache.json', 16 * 1024 * 1024);
    metadataRevision = resourceHash(bytes); state = JSON.parse(bytes.toString());
    await assertDirectory();
    if (state.schemaVersion !== 1 || !QUOTAS.includes(state.quotaMiB) || !Array.isArray(state.entries) || state.entries.length > 100000
      || state.entries.some(item => !HASH.test(item.key) || !HASH.test(item.ownerKey) || !HASH.test(item.sha256)
        || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > RESOURCE_PREVIEW_LIMIT || !Number.isSafeInteger(item.lastAccess))
      || new Set(state.entries.map(item => item.key)).size !== state.entries.length) throw resourceError('RESOURCE_CACHE_METADATA_INVALID', 409);
    if (state.operations !== undefined && (!Array.isArray(state.operations) || state.operations.length > 64
      || state.operations.some(op => !UUID.test(op.operationId) || !HASH.test(op.ownerKey) || !HASH.test(op.requestDigest)
        || !['clear', 'quota'].includes(op.action) || !['RUNNING', 'COMPLETED', 'UNKNOWN'].includes(op.state)))) throw resourceError('RESOURCE_CACHE_METADATA_INVALID', 409);
    for (const op of state.operations ?? []) if (op.state === 'RUNNING') { op.state = 'UNKNOWN'; op.errorCode = 'RESOURCE_RESTART_REQUIRES_RECONCILIATION'; }
  } catch (error) {
    if (['RESOURCE_PATH_INVALID', 'RESOURCE_STORAGE_INVALID', 'RESOURCE_STORAGE_CHANGED'].includes(error?.code)) throw error;
    await assertDirectory();
    if (error?.code === 'RESOURCE_FILE_MISSING') {
      const managedFiles = (await readdir(directory)).some(name => /^[a-f0-9]{64}\.blob$/.test(name) || /^\.(cache|resource)-[a-f0-9-]{36}\.tmp$/.test(name));
      if (managedFiles && !recoverCorruptCache) throw resourceError('RESOURCE_CACHE_METADATA_MISSING', 409);
      if (managedFiles) state.recovery = { state: 'UNKNOWN_SCOPE', quarantinedMetadata: null, reason: 'RESOURCE_CACHE_METADATA_MISSING' };
      metadataRevision = await writeResourceJson(directory, 'cache.json', state, recoveryCheck, assertDirectory, null);
    } else {
      if (!recoverCorruptCache) throw resourceError('RESOURCE_CACHE_METADATA_INVALID', 409);
      const info = await lstat(join(directory, 'cache.json'));
      if (!info.isFile() && !info.isSymbolicLink()) throw resourceError('RESOURCE_CACHE_METADATA_INVALID', 409);
      const quarantinedMetadata = `cache-corrupt-${randomUUID()}.json`;
      await serial(async () => {
      recoveryCheck(); await assertDirectory();
      await rename(join(directory, 'cache.json'), join(directory, quarantinedMetadata));
      recoveryCheck(); await assertDirectory();
      state = { schemaVersion: 1, quotaMiB, entries: [], recovery: { state: 'UNKNOWN_SCOPE', quarantinedMetadata, reason: 'RESOURCE_CACHE_METADATA_INVALID' } };
      metadataRevision = await writeResourceJson(directory, 'cache.json', state, recoveryCheck, assertDirectory, null);
      });
    }
  }
  tick = Math.max(tick, ...state.entries.map(item => item.lastAccess));

  // Only this cache's strict generated names may be reclaimed, never caller paths or source files.
  async function remove(key) { await removeResourceFile(directory, filename(key), assertDirectory); }
  async function inspect() {
    await assertDirectory();
    let usedBytes = 0, temporaryBytes = 0, unknownScopeBytes = 0, metadataBytes = 0, invalidBytes = 0;
    const live = new Set(), sizes = new Map();
    for (const entry of state.entries) {
      try {
        const info = await lstat(join(directory, filename(entry.key)));
        if (info.isSymbolicLink() || !info.isFile()) throw resourceError('RESOURCE_STORAGE_CHANGED', 409);
        sizes.set(entry.key, info.size);
        if (info.nlink !== 1 || info.size !== entry.bytes) { invalidBytes += info.size; continue; }
        usedBytes += info.size; live.add(entry.key);
      } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    }
    for (const name of await readdir(directory)) {
      if (/^\.(cache|resource)-[a-f0-9-]{36}\.tmp$/.test(name)) {
        const info = await lstat(join(directory, name));
        if (info.isFile() && !info.isSymbolicLink()) temporaryBytes += info.size;
      }
      if (/^[a-f0-9]{64}\.blob$/.test(name) && !state.entries.some(item => filename(item.key) === name)) {
        const info = await lstat(join(directory, name));
        if (info.isFile() && !info.isSymbolicLink()) unknownScopeBytes += info.size;
      }
      if (name === 'cache.json' || /^cache-corrupt-[a-f0-9-]{36}\.json$/.test(name)) {
        const info = await lstat(join(directory, name));
        if (info.isFile() && !info.isSymbolicLink()) metadataBytes += info.size;
      }
    }
    await assertDirectory();
    return { usedBytes, temporaryBytes, unknownScopeBytes, metadataBytes, invalidBytes, live, sizes };
  }
  async function persist(captured) {
    resourceOwner(captured);
    const info = await inspect(), temporaryMetadataBytes = Buffer.byteLength(JSON.stringify(state));
    if (info.usedBytes + info.invalidBytes + info.temporaryBytes + info.unknownScopeBytes + info.metadataBytes + temporaryMetadataBytes > state.quotaMiB * 1024 * 1024) throw resourceError('RESOURCE_CACHE_FULL', 507);
    try { metadataRevision = await writeResourceJson(directory, 'cache.json', state, () => resourceOwner(captured), assertDirectory, metadataRevision); }
    catch (error) { if (error?.code === 'RESOURCE_REVISION_CONFLICT') throw resourceError('RESOURCE_CACHE_REVISION_CONFLICT', 409); throw error; }
  }
  async function stats(captured) {
    const ownerKey = resourceOwner(captured), info = await inspect(); resourceOwner(captured);
    return { quotaMiB: state.quotaMiB, quotaBytes: state.quotaMiB * 1024 * 1024, usedBytes: info.usedBytes, invalidBytes: info.invalidBytes, temporaryBytes: info.temporaryBytes, unknownScopeBytes: info.unknownScopeBytes, metadataBytes: info.metadataBytes,
      occupiedBytes: info.usedBytes + info.invalidBytes + info.temporaryBytes + info.unknownScopeBytes + info.metadataBytes,
      recovery: state.recovery ? { ...state.recovery } : null,
      availableBytes: Math.max(0, state.quotaMiB * 1024 * 1024 - info.usedBytes - info.invalidBytes - info.temporaryBytes - info.unknownScopeBytes - info.metadataBytes),
      reclaimableBytes: state.entries.filter(item => item.ownerKey === ownerKey && info.sizes.has(item.key) && !pinCount(item.key)).reduce((sum, item) => sum + info.sizes.get(item.key), 0),
      currentOwnerEntries: state.entries.filter(item => item.ownerKey === ownerKey && info.live.has(item.key)).length };
  }
  async function evict(needed, captured, excludedKey) {
    resourceOwner(captured);
    const info = await inspect(), quota = state.quotaMiB * 1024 * 1024;
    if (info.invalidBytes > 0) throw resourceError('RESOURCE_CACHE_CORRUPT', 409);
    let occupancy = info.usedBytes + info.temporaryBytes + info.unknownScopeBytes + info.metadataBytes;
    const metadataReserve = Buffer.byteLength(JSON.stringify(state)) + 1024;
    const victims = [];
    for (const entry of [...state.entries].filter(item => item.key !== excludedKey && !pinCount(item.key)).sort((a, b) => a.lastAccess - b.lastAccess || a.key.localeCompare(b.key))) {
      if (occupancy + needed + metadataReserve <= quota) break;
      victims.push(entry); if (info.live.has(entry.key)) occupancy -= entry.bytes;
    }
    if (occupancy + needed + metadataReserve > quota) throw resourceError('RESOURCE_CACHE_FULL', 507);
    // Check actual free disk before removing LRU data; quota eviction is not a disk-space promise.
    const disk = await statfs(directory);
    if (Number(disk.bavail) * Number(disk.bsize) < needed + 1024 * 1024) throw resourceError('RESOURCE_DISK_FULL', 507);
    for (const victim of victims) { resourceOwner(captured); await remove(victim.key); state.entries = state.entries.filter(item => item.key !== victim.key); }
    if (victims.length) await persist(captured);
  }
  async function clearCache(captured) {
    const ownerKey = resourceOwner(captured), before = await stats(captured);
    const victims = state.entries.filter(item => item.ownerKey === ownerKey && !pinCount(item.key));
    for (const item of victims) { resourceOwner(captured); await remove(item.key); }
    state.entries = state.entries.filter(item => !victims.includes(item)); await persist(captured);
    const after = await stats(captured);
    return { ...after, removedEntries: victims.length, reclaimedBytes: before.usedBytes + before.invalidBytes - after.usedBytes - after.invalidBytes };
  }
  async function quota(value, captured) {
    resourceOwner(captured);
    if (!QUOTAS.includes(value)) throw resourceError('RESOURCE_CACHE_QUOTA_INVALID');
    const previous = state.quotaMiB; state.quotaMiB = value;
    try { await evict(0, captured); await persist(captured); return await stats(captured); }
    catch (error) { state.quotaMiB = previous; throw error; }
  }
  const operationView = op => { const { ownerKey, ...result } = op; return structuredClone(result); };
  // Recover incomplete writes/orphans only inside the dedicated cache directory. Unknown files remain untouched.
  await serial(async () => { for (const name of await readdir(directory)) {
    recoveryCheck();
    if (state.recovery?.state !== 'UNKNOWN_SCOPE' && (/^\.(cache|resource)-[a-f0-9-]{36}\.tmp$/.test(name) || (/^[a-f0-9]{64}\.blob$/.test(name) && !state.entries.some(item => filename(item.key) === name)))) await removeResourceFile(directory, name, assertDirectory);
  } });
  recoveryCheck();
  return {
    get(input, captured) { return serial(async () => {
      const { key, ownerKey, ref } = reference(input, captured), entry = state.entries.find(item => item.key === key && item.ownerKey === ownerKey);
      if (!entry) return { status: 'MISS' };
      let bytes;
      try {
        bytes = await readResourceFile(directory, filename(key), RESOURCE_PREVIEW_LIMIT, () => resourceOwner(captured));
        if (bytes.length !== entry.bytes || resourceHash(bytes) !== ref.contentSha256 || entry.sha256 !== ref.contentSha256) throw resourceError('RESOURCE_CACHE_CORRUPT', 409);
      } catch (error) {
        if (!['RESOURCE_CACHE_CORRUPT', 'RESOURCE_FILE_MISSING', 'RESOURCE_FILE_INVALID', 'RESOURCE_FILE_CHANGED'].includes(error?.code)) throw error;
        resourceOwner(captured); await remove(key); state.entries = state.entries.filter(item => item.key !== key); await persist(captured);
        return { status: 'CORRUPT', errorCode: 'RESOURCE_CACHE_CORRUPT' };
      }
      entry.lastAccess = ++tick; await persist(captured); resourceOwner(captured);
      return { status: 'HIT', bytes, contentSha256: entry.sha256 };
    }); },
    put(input, bytes, captured) { return serial(async () => {
      const { key, ownerKey, ref } = reference(input, captured);
      if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > RESOURCE_PREVIEW_LIMIT || resourceHash(bytes) !== ref.contentSha256) throw resourceError('RESOURCE_HASH_MISMATCH', 409);
      bytes = Buffer.from(bytes);
      const existing = state.entries.find(item => item.key === key);
      if (existing) {
        try { const current = await readResourceFile(directory, filename(key), RESOURCE_PREVIEW_LIMIT, () => resourceOwner(captured)); if (resourceHash(current) === ref.contentSha256) { existing.lastAccess = ++tick; await persist(captured); return { status: 'STORED', bytes: existing.bytes, reused: true }; } } catch (error) { if (!['RESOURCE_FILE_MISSING', 'RESOURCE_FILE_INVALID', 'RESOURCE_FILE_CHANGED'].includes(error?.code)) throw error; }
      }
      await evict(bytes.length, captured, key);
      const temporaryName = `.cache-${randomUUID()}.tmp`, temporary = join(directory, temporaryName);
      let handle, renamed = false, temporaryIdentity;
      const previousEntries = state.entries;
      try {
        resourceOwner(captured); await assertDirectory();
        handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        temporaryIdentity = await handle.stat({ bigint: true }); await assertDirectory();
        await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null;
        resourceOwner(captured); await assertDirectory();
        await rename(temporary, join(directory, filename(key))); renamed = true;
        await assertDirectory();
        state.entries = [...state.entries.filter(item => item.key !== key), { key, ownerKey, sha256: ref.contentSha256, bytes: bytes.length, lastAccess: ++tick }];
        await persist(captured); resourceOwner(captured);
        return { status: 'STORED', bytes: bytes.length, reused: false };
      } catch (error) {
        state.entries = previousEntries;
        if (renamed && error?.code !== 'RESOURCE_WRITE_OUTCOME_UNKNOWN' && !previousEntries.some(item => item.key === key)) await remove(key);
        if (error?.code === 'ENOSPC') throw resourceError('RESOURCE_DISK_FULL', 507);
        throw error;
      } finally { await handle?.close(); if (!renamed && temporaryIdentity) await removeResourceFile(directory, temporaryName, assertDirectory, temporaryIdentity).catch(() => {}); }
    }); },
    stats(captured) { return serial(() => stats(captured)); },
    clear(captured) { return serial(() => clearCache(captured)); },
    setQuota(value, captured) { return serial(() => quota(value, captured)); },
    mutate(input, captured) { return serial(async () => {
      const ownerKey = resourceOwner(captured);
      if (!input || !UUID.test(input.operationId) || !['clear', 'quota'].includes(input.action)
        || Object.keys(input).some(key => !['action', 'operationId', ...(input.action === 'quota' ? ['quotaMiB'] : [])].includes(key))
        || (input.action === 'quota' && !QUOTAS.includes(input.quotaMiB))) throw resourceError('RESOURCE_CACHE_OPERATION_INVALID');
      const digest = resourceHash(JSON.stringify([input.action, input.quotaMiB ?? null]));
      const prior = state.operations?.find(op => op.operationId === input.operationId && op.ownerKey === ownerKey);
      if (prior) { if (prior.requestDigest !== digest) throw resourceError('OPERATION_CONFLICT', 409); return operationView(prior); }
      const op = { operationId: input.operationId, ownerKey, requestDigest: digest, action: input.action, state: 'RUNNING' };
      state.operations = [...(state.operations ?? []).slice(-63), op];
      // The durable RUNNING receipt prevents a crash or lost response from repeating destructive cache work.
      try {
        await persist(captured);
        const result = input.action === 'clear' ? await clearCache(captured) : await quota(input.quotaMiB, captured);
        op.result = result; op.state = 'COMPLETED'; await persist(captured);
      } catch (error) {
        op.state = 'UNKNOWN'; op.errorCode = error?.code?.startsWith('RESOURCE_') ? error.code : 'RESOURCE_CACHE_OUTCOME_UNKNOWN';
        await persist(captured).catch(() => {});
      }
      resourceOwner(captured); return operationView(op);
    }); },
    operation(operationId, captured) { return serial(async () => {
      const ownerKey = resourceOwner(captured); if (!UUID.test(operationId)) throw resourceError('RESOURCE_CACHE_OPERATION_INVALID');
      return operationView(state.operations?.find(op => op.operationId === operationId && op.ownerKey === ownerKey) ?? { operationId, state: 'UNKNOWN' });
    }); },
    pin(input, captured) { const { key, ownerKey } = reference(input, captured); pinCount(key); if (pins.size >= 256 || !state.entries.some(item => item.key === key)) throw resourceError('RESOURCE_PIN_INVALID'); const token = randomUUID(); pins.set(token, { key, ownerKey, captured }); return token; },
    unpin(token, captured) { const ownerKey = resourceOwner(captured); if (pins.get(token)?.ownerKey !== ownerKey) throw resourceError('RESOURCE_PIN_INVALID'); pins.delete(token); }
  };
}
