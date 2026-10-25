import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { CharacterStoreError, characterOwner } from './role-store.js';
import { parseResourceJson, validateResourceIndex } from './resource-index.js';

export const RESOURCE_PREVIEW_LIMIT = 8 * 1024 * 1024;
const MANIFEST_LIMIT = 64 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const jsonWriteQueues = new Map();
export const resourceHash = bytes => createHash('sha256').update(bytes).digest('hex');
export const resourceError = (code, status = 422) => new CharacterStoreError(code, `资源操作失败：${code}`, status);

export function resourceOwner(captured) {
  if (typeof captured?.assertCurrent !== 'function') throw resourceError('MEMBERSHIP_LOGIN_REQUIRED', 401);
  const owner = characterOwner(captured.accountOwner);
  try { captured.assertCurrent(); } catch { throw resourceError('MEMBER_CHANGED', 409); }
  return resourceHash(JSON.stringify([owner.platformOrigin, owner.memberId]));
}

export async function resourceDirectory(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw resourceError('RESOURCE_STORAGE_INVALID');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const canonical = await realpath(directory);
  const info = await lstat(canonical);
  if (!info.isDirectory() || info.isSymbolicLink()) throw resourceError('RESOURCE_STORAGE_INVALID');
  return canonical;
}

export async function resourceDirectoryLease(directory) {
  let identity;
  try {
    if (await realpath(directory) !== directory) throw resourceError('RESOURCE_STORAGE_CHANGED', 409);
    identity = await lstat(directory, { bigint: true });
    if (!identity.isDirectory() || identity.isSymbolicLink()) throw resourceError('RESOURCE_STORAGE_CHANGED', 409);
  } catch { throw resourceError('RESOURCE_STORAGE_CHANGED', 409); }
  return async () => {
    try {
      if (await realpath(directory) !== directory) throw resourceError('RESOURCE_STORAGE_CHANGED', 409);
      const current = await lstat(directory, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino) throw resourceError('RESOURCE_STORAGE_CHANGED', 409);
    } catch { throw resourceError('RESOURCE_STORAGE_CHANGED', 409); }
  };
}

export async function removeResourceFile(directory, name, assertDirectory, expectedIdentity) {
  resourceRelativePath(name);
  if (name.includes('/')) throw resourceError('RESOURCE_PATH_INVALID');
  await assertDirectory();
  const filename = join(directory, name);
  let current;
  try { current = await lstat(filename, { bigint: true }); } catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  if (!current.isFile() || current.isSymbolicLink() || (expectedIdentity && (current.dev !== expectedIdentity.dev || current.ino !== expectedIdentity.ino))) throw resourceError('RESOURCE_STORAGE_CHANGED', 409);
  await assertDirectory();
  await rm(filename, { force: true });
  await assertDirectory();
}

export function resourceRelativePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || !value || isAbsolute(value)
    || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)
    || value.split('/').some(part => !part || part === '.' || part === '..')) throw resourceError('RESOURCE_PATH_INVALID');
  return value;
}

// Reuse role-store's bounded open/fstat/recheck pattern; no renderer-provided absolute file paths.
export async function readResourceFile(root, relativePath, limit, check = () => {}) {
  const filename = resolve(root, resourceRelativePath(relativePath));
  if (!filename.startsWith(root + sep)) throw resourceError('RESOURCE_PATH_INVALID');
  let handle;
  try {
    check();
    if (await realpath(root) !== root || await realpath(filename) !== filename) throw resourceError('RESOURCE_PATH_INVALID');
    const rootBefore = await lstat(root, { bigint: true });
    const pathBefore = await lstat(filename, { bigint: true });
    handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true });
    const fields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'];
    if (!pathBefore.isFile() || pathBefore.isSymbolicLink() || !before.isFile() || before.nlink !== 1n
      || before.size < 1n || before.size > BigInt(limit) || fields.some(key => before[key] !== pathBefore[key])) throw resourceError('RESOURCE_FILE_INVALID');
    check();
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let count = 0;
    while (count < buffer.length) {
      const result = await handle.read(buffer, count, buffer.length - count, count);
      if (!result.bytesRead) break;
      count += result.bytesRead;
      check();
    }
    const after = await handle.stat({ bigint: true }), current = await lstat(filename, { bigint: true }), rootAfter = await lstat(root, { bigint: true });
    if (await realpath(root) !== root || await realpath(filename) !== filename || !current.isFile() || current.isSymbolicLink()
      || rootBefore.dev !== rootAfter.dev || rootBefore.ino !== rootAfter.ino || BigInt(count) !== before.size
      || fields.some(key => before[key] !== after[key] || before[key] !== current[key])) throw resourceError('RESOURCE_FILE_CHANGED', 409);
    check();
    return buffer.subarray(0, count);
  } catch (error) {
    if (error instanceof CharacterStoreError) throw error;
    throw resourceError(error?.code === 'ENOENT' ? 'RESOURCE_FILE_MISSING' : error?.code === 'EACCES' ? 'RESOURCE_PERMISSION_DENIED' : 'RESOURCE_READ_FAILED', 409);
  } finally { await handle?.close(); }
}

export function writeResourceJson(directory, name, value, check = () => {}, directoryLease, expectedRevision) {
  const key = `${directory}/${name}`;
  const result = (jsonWriteQueues.get(key) ?? Promise.resolve()).then(() => writeResourceJsonNow(directory, name, value, check, directoryLease, expectedRevision));
  const tail = result.catch(() => {}); jsonWriteQueues.set(key, tail);
  tail.finally(() => { if (jsonWriteQueues.get(key) === tail) jsonWriteQueues.delete(key); });
  return result;
}

async function writeResourceJsonNow(directory, name, value, check, directoryLease, expectedRevision) {
  resourceRelativePath(name);
  if (name.includes('/')) throw resourceError('RESOURCE_PATH_INVALID');
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MANIFEST_LIMIT) throw resourceError('RESOURCE_MANIFEST_TOO_LARGE', 413);
  const temporaryName = `.resource-${randomUUID()}.tmp`, temporary = join(directory, temporaryName);
  const assertDirectory = directoryLease ?? await resourceDirectoryLease(directory);
  const assertRevision = async () => {
    if (expectedRevision === undefined) return;
    let actual = null;
    try { actual = resourceHash(await readResourceFile(directory, name, MANIFEST_LIMIT, check)); }
    catch (error) { if (error?.code !== 'RESOURCE_FILE_MISSING') throw error; }
    if (actual !== expectedRevision) throw resourceError('RESOURCE_REVISION_CONFLICT', 409);
  };
  let handle, renamed = false, temporaryIdentity;
  try {
    check(); await assertDirectory(); await assertRevision();
    handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    temporaryIdentity = await handle.stat({ bigint: true });
    await assertDirectory();
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close(); handle = null;
    check(); await assertDirectory(); await assertRevision();
    await rename(temporary, join(directory, name)); renamed = true;
    await assertDirectory();
    const parent = await open(directory, constants.O_RDONLY);
    try { await parent.sync(); } finally { await parent.close(); }
    return resourceHash(bytes);
  } catch (error) {
    if (renamed) throw resourceError('RESOURCE_WRITE_OUTCOME_UNKNOWN', 409);
    if (error?.code === 'ENOSPC') throw resourceError('RESOURCE_DISK_FULL', 507);
    if (error?.code === 'EACCES' || error?.code === 'EPERM') throw resourceError('RESOURCE_PERMISSION_DENIED', 403);
    throw error;
  } finally {
    await handle?.close();
    if (!renamed && temporaryIdentity) await removeResourceFile(directory, temporaryName, assertDirectory, temporaryIdentity).catch(() => {});
  }
}

export function validateResourcePreview(bytes, pin) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > RESOURCE_PREVIEW_LIMIT
    || bytes.length !== pin.bytes || !HASH.test(pin.sha256) || resourceHash(bytes) !== pin.sha256) throw resourceError('RESOURCE_HASH_MISMATCH', 409);
  // Source catalog currently declares PNG thumbnails only. Unsupported formats remain explicit.
  if (pin.mimeType !== 'image/png' || bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
    || !bytes.subarray(-12).equals(Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]))) throw resourceError('RESOURCE_FORMAT_INVALID', 415);
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (width !== pin.width || height !== pin.height || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 40_000_000) throw resourceError('RESOURCE_FORMAT_INVALID', 415);
  return { mimeType: 'image/png', width, height };
}

function validateIndex(index) {
  // The importer already owns and freezes this projection; reuse it. Disk
  // snapshots still pass the same revision, path, relation and capability checks.
  if (index?.sourceNamespace === 'ARK_PUBLIC_DIRECTORY') return validateResourceIndex(index);
  if (!index || index.schemaVersion !== 1 || !HASH.test(index.revision) || !Array.isArray(index.assets) || index.assets.length > 50000) throw resourceError('RESOURCE_MANIFEST_INVALID');
  const ids = new Set();
  for (const asset of index.assets) {
    if (!asset || !ID.test(asset.assetId) || ids.has(asset.assetId) || !HASH.test(asset.sha256)
      || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > RESOURCE_PREVIEW_LIMIT
      || asset.mimeType !== 'image/png' || !Number.isInteger(asset.width) || !Number.isInteger(asset.height)
      || asset.width < 1 || asset.height < 1 || asset.width > 8192 || asset.height > 8192) throw resourceError('RESOURCE_MANIFEST_INVALID');
    resourceRelativePath(asset.relativePath); ids.add(asset.assetId);
  }
  if (index.groups !== undefined && (!Array.isArray(index.groups) || index.groups.length > 25000)) throw resourceError('RESOURCE_MANIFEST_INVALID');
  if (Buffer.byteLength(JSON.stringify(index)) > MANIFEST_LIMIT) throw resourceError('RESOURCE_MANIFEST_TOO_LARGE', 413);
  const frozen = structuredClone(index), pending = [frozen];
  while (pending.length) {
    const item = pending.pop();
    for (const value of Object.values(item)) if (value && typeof value === 'object') pending.push(value);
    Object.freeze(item);
  }
  return frozen;
}

export async function createLocalResources({ dataDir, approveRoot, buildIndex }) {
  const directory = await resourceDirectory(dataDir);
  const assertDirectory = await resourceDirectoryLease(directory);
  const sessions = new Map();
  let queue = Promise.resolve();
  const serial = fn => { const result = queue.then(fn); queue = result.catch(() => {}); return result; };
  async function session(captured) {
    const key = resourceOwner(captured);
    await assertDirectory();
    if (!sessions.has(key)) {
      const loading = (async () => {
      let state = { schemaVersion: 1, active: null, operations: [] };
      let revision = null;
      try {
        const bytes = await readResourceFile(directory, `${key}.json`, MANIFEST_LIMIT, () => resourceOwner(captured));
        revision = resourceHash(bytes); state = JSON.parse(bytes.toString());
        if (state.schemaVersion !== 1 || !Array.isArray(state.operations) || state.operations.length > 64) throw resourceError('RESOURCE_STORAGE_INVALID');
        if (state.active) { state.active.index = validateIndex(state.active.index); if (!UUID.test(state.active.rootId) || typeof state.active.path !== 'string' || !isAbsolute(state.active.path)
          || !/^[0-9]+$/.test(state.active.device) || !/^[0-9]+$/.test(state.active.inode)) throw resourceError('RESOURCE_STORAGE_INVALID'); }
        for (const op of state.operations) if (['RUNNING', 'CANCEL_REQUESTED'].includes(op.state)) { op.state = 'UNKNOWN'; op.errorCode = 'RESOURCE_RESTART_REQUIRES_RECONCILIATION'; }
      } catch (error) { if (error?.code !== 'RESOURCE_FILE_MISSING') throw error; }
      return { key, state, revision, running: null, generation: 0, recoveryRequired: state.operations.some(op => op.state === 'UNKNOWN') };
      })();
      sessions.set(key, loading);
      loading.catch(() => { if (sessions.get(key) === loading) sessions.delete(key); });
    }
    const current = await sessions.get(key);
    await assertDirectory();
    resourceOwner(captured);
    return current;
  }
  const save = async (s, next, check) => {
    try { s.revision = await writeResourceJson(directory, `${s.key}.json`, next, check, assertDirectory, s.revision); }
    catch (error) { if (['RESOURCE_WRITE_OUTCOME_UNKNOWN', 'RESOURCE_REVISION_CONFLICT'].includes(error?.code)) s.recoveryRequired = true; throw error; }
  };
  const persist = (s, captured) => save(s, s.state, () => resourceOwner(captured));
  const receipt = op => structuredClone(op);
  const activeSummary = active => active ? { rootId: active.rootId, revision: active.index.revision, assetCount: active.index.assets.length, groupCount: active.index.groups?.length ?? null } : null;
  async function run(s, op, input, captured) {
    const controller = s.running.controller;
    const generation = s.generation;
    const check = () => { resourceOwner(captured); if (controller.signal.aborted) throw resourceError('RESOURCE_CANCELLED', 409); if (s.generation !== generation) throw resourceError('RESOURCE_GENERATION_CHANGED', 409); };
    try {
      check();
      let selected;
      if (input.action === 'rescan') selected = s.state.active.path;
      else {
        if (typeof approveRoot !== 'function') throw resourceError('RESOURCE_PICKER_NOT_CONNECTED', 501);
        try { selected = await approveRoot(captured, controller.signal); }
        catch (error) { check(); throw error; }
        check();
        if (selected === null) throw resourceError('RESOURCE_CANCELLED', 409);
      }
      if (typeof selected !== 'string' || !isAbsolute(selected)) throw resourceError('RESOURCE_ROOT_INVALID');
      const root = await realpath(selected);
      const rootIdentity = await lstat(root, { bigint: true });
      if (!rootIdentity.isDirectory()) throw resourceError('RESOURCE_ROOT_INVALID');
      if (input.action === 'rescan' && (s.state.active.device !== String(rootIdentity.dev) || s.state.active.inode !== String(rootIdentity.ino))) throw resourceError('RESOURCE_ROOT_CHANGED', 409);
      if (typeof buildIndex !== 'function') throw resourceError('RESOURCE_INDEX_NOT_CONNECTED', 501);
      const index = validateIndex(await buildIndex({
        readJson: async relativePath => { const bytes = await readResourceFile(root, relativePath, MANIFEST_LIMIT, check); try { return parseResourceJson(bytes, relativePath); } catch { throw resourceError('RESOURCE_MANIFEST_INVALID'); } },
        signal: controller.signal, captured,
        onProgress: progress => { check(); op.progress = { phase: String(progress.phase ?? 'SCANNING').slice(0, 64), completed: Number.isSafeInteger(progress.completed) && progress.completed >= 0 ? progress.completed : 0, total: Number.isSafeInteger(progress.total) && progress.total >= 0 ? progress.total : null }; }
      }));
      check();
      const rootAfter = await lstat(root, { bigint: true });
      if (await realpath(root) !== root || rootAfter.dev !== rootIdentity.dev || rootAfter.ino !== rootIdentity.ino) throw resourceError('RESOURCE_ROOT_CHANGED', 409);
      if (input.action === 'relocate' && s.state.active && s.state.active.index.assets.some(old => !index.assets.some(next => next.assetId === old.assetId && next.sha256 === old.sha256))) throw resourceError('RESOURCE_RELOCATION_MISMATCH', 409);
      await serial(async () => {
        check();
        const active = { rootId: s.state.active?.rootId ?? randomUUID(), path: root, device: String(rootIdentity.dev), inode: String(rootIdentity.ino), index };
        const completed = { ...op, state: 'COMPLETED', active: activeSummary(active), progress: { phase: 'ACTIVATED', completed: index.assets.length, total: index.assets.length } };
        const next = { ...s.state, active, operations: s.state.operations.map(item => item.operationId === op.operationId ? completed : item) };
        await save(s, next, check);
        s.running = null; s.state = next; s.generation++;
      });
    } catch (error) {
      const failed = { ...op,
        state: error?.code === 'RESOURCE_CANCELLED' ? 'CANCELLED' : error?.code === 'RESOURCE_WRITE_OUTCOME_UNKNOWN' ? 'UNKNOWN' : 'FAILED',
        errorCode: error instanceof CharacterStoreError ? error.code : error?.code === 'ENOENT' ? 'RESOURCE_ROOT_OFFLINE' : error?.code === 'ENOSPC' ? 'RESOURCE_DISK_FULL' : 'RESOURCE_SCAN_FAILED' };
      await serial(async () => {
        const next = { ...s.state, operations: s.state.operations.map(item => item.operationId === op.operationId ? failed : item) };
        if (failed.state !== 'UNKNOWN' && !s.recoveryRequired) {
          try { await save(s, next, () => resourceOwner(captured)); }
          catch { failed.state = 'UNKNOWN'; }
        }
        if (s.recoveryRequired || failed.state === 'UNKNOWN') { failed.state = 'UNKNOWN'; s.recoveryRequired = true; }
        s.running = null; s.state = next;
      });
    } finally { if (s.running?.operationId === op.operationId) s.running = null; }
  }
  return {
    async start(input, captured) {
      if (!input || Object.keys(input).some(key => !['action', 'operationId', 'rootId'].includes(key)) || !UUID.test(input.operationId)
        || !['register', 'rescan', 'relocate', 'disconnect'].includes(input.action)) throw resourceError('RESOURCE_OPERATION_INVALID');
      const s = await session(captured);
      return serial(async () => {
        resourceOwner(captured);
        const digest = resourceHash(JSON.stringify([input.action, input.rootId ?? null]));
        const previous = s.state.operations.find(op => op.operationId === input.operationId);
        if (previous) { if (previous.requestDigest !== digest) throw resourceError('OPERATION_CONFLICT', 409); return receipt(previous); }
        if (s.recoveryRequired) throw resourceError('RESOURCE_RECOVERY_REQUIRED', 409);
        if (s.running) throw resourceError('RESOURCE_OPERATION_BUSY', 409);
        if (input.action !== 'register' && (!s.state.active || input.rootId !== s.state.active.rootId)) throw resourceError('RESOURCE_ROOT_NOT_SELECTED', 409);
        const op = { operationId: input.operationId, action: input.action, requestDigest: digest, state: 'RUNNING', progress: { phase: 'SELECTING', completed: 0, total: null } };
        const operations = [...s.state.operations.slice(-63), op];
        if (input.action === 'disconnect') {
          const completed = { ...op, state: 'COMPLETED' };
          const next = { ...s.state, active: null, operations: operations.map(item => item === op ? completed : item) };
          try { await save(s, next, () => resourceOwner(captured)); }
          catch (error) {
            op.state = error?.code === 'RESOURCE_WRITE_OUTCOME_UNKNOWN' ? 'UNKNOWN' : 'FAILED'; op.errorCode = error?.code ?? 'RESOURCE_DISCONNECT_FAILED';
            s.state = { ...s.state, operations }; throw error;
          }
          s.state = next; s.generation++; return receipt(completed);
        }
        s.state.operations = operations;
        try { await persist(s, captured); } catch (error) { op.state = error?.code === 'RESOURCE_WRITE_OUTCOME_UNKNOWN' ? 'UNKNOWN' : 'FAILED'; throw error; }
        s.running = { operationId: op.operationId, controller: new AbortController() };
        // Dispatch only after the durable operation receipt exists; callers poll this same ID.
        setImmediate(() => void run(s, op, input, captured));
        return receipt(op);
      });
    },
    async operation(operationId, captured) { if (!UUID.test(operationId)) throw resourceError('RESOURCE_OPERATION_INVALID'); const s = await session(captured); return receipt(s.state.operations.find(op => op.operationId === operationId) ?? { operationId, state: 'UNKNOWN' }); },
    async cancel(operationId, captured) {
      const s = await session(captured), op = s.state.operations.find(item => item.operationId === operationId);
      if (!op) return { operationId, state: 'UNKNOWN' };
      if (s.recoveryRequired) throw resourceError('RESOURCE_RECOVERY_REQUIRED', 409);
      if (s.running?.operationId === operationId) { op.state = 'CANCEL_REQUESTED'; s.running.controller.abort(); await serial(() => persist(s, captured)); }
      return receipt(op);
    },
    async snapshot(captured) { const s = await session(captured); resourceOwner(captured); return { active: s.recoveryRequired ? null : activeSummary(s.state.active), index: !s.recoveryRequired && s.state.active ? structuredClone(s.state.active.index) : null, ...(s.recoveryRequired ? { recoveryRequired: true } : {}) }; },
    async withSnapshot(captured, callback) {
      if (typeof callback !== 'function') throw resourceError('RESOURCE_CALLBACK_INVALID');
      const s = await session(captured); resourceOwner(captured);
      if (s.recoveryRequired) throw resourceError('RESOURCE_RECOVERY_REQUIRED', 409);
      const result = callback(Object.freeze({ active: activeSummary(s.state.active), index: s.state.active?.index ?? null }));
      if (result && typeof result.then === 'function') throw resourceError('RESOURCE_CALLBACK_MUST_BE_SYNC');
      resourceOwner(captured); return result;
    },
    async preview(input, captured) {
      const s = await session(captured), active = s.state.active, generation = s.generation;
      if (s.recoveryRequired) throw resourceError('RESOURCE_RECOVERY_REQUIRED', 409);
      if (!input || Object.keys(input).some(key => !['rootId', 'assetId', 'contentSha256', 'variant'].includes(key)) || !active || input.rootId !== active.rootId) throw resourceError('RESOURCE_ROOT_NOT_SELECTED', 409);
      if (input.variant !== undefined && input.variant !== 'original') throw resourceError('RESOURCE_VARIANT_UNSUPPORTED');
      const pin = active.index.assets.find(item => item.assetId === input.assetId && item.sha256 === input.contentSha256);
      if (!pin) throw resourceError('RESOURCE_VERSION_MISSING', 404);
      const check = () => { resourceOwner(captured); if (s.state.active !== active || s.generation !== generation) throw resourceError('RESOURCE_GENERATION_CHANGED', 409); };
      const rootIdentity = await lstat(active.path, { bigint: true }).catch(() => { throw resourceError('RESOURCE_ROOT_OFFLINE', 409); });
      if (String(rootIdentity.dev) !== active.device || String(rootIdentity.ino) !== active.inode) throw resourceError('RESOURCE_ROOT_CHANGED', 409);
      const bytes = await readResourceFile(active.path, pin.relativePath, RESOURCE_PREVIEW_LIMIT, check);
      const media = validateResourcePreview(bytes, pin); check();
      return { status: 'AVAILABLE', source: 'LOCAL_RESOURCE_ROOT', assetId: pin.assetId, contentSha256: pin.sha256, bytes: bytes.length, ...media, base64: bytes.toString('base64') };
    }
  };
}
