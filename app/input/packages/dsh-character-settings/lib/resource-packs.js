import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { CharacterStoreError, characterOwner } from './role-store.js';

const ID = /^(?!constructor$|prototype$)[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const validId = value => typeof value === 'string' && ID.test(value);
const validVersion = value => typeof value === 'string' && VERSION.test(value);
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 2000;
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_STATE_BYTES = 32 * 1024 * 1024;
const queues = new Map(), workers = new Map();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = (code, status = 409) => { throw new CharacterStoreError(code, code, status); };
const clone = value => JSON.parse(JSON.stringify(value));
const keyOf = captured => {
  if (typeof captured?.assertCurrent !== 'function') fail('MEMBERSHIP_LOGIN_REQUIRED', 401);
  captured.assertCurrent();
  const owner = characterOwner(captured.accountOwner);
  return sha(JSON.stringify([owner.platformOrigin, owner.memberId]));
};
const check = captured => { keyOf(captured); };
const assertScope = (captured, path) => { if (keyOf(captured) !== basename(path)) fail('PACK_OWNER_MISMATCH', 403); };
function inputKeys(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !keys.includes(k))) fail('PACK_INPUT_INVALID', 422);
}
function versionCompare(a, b) {
  const aa = a.split('.').map(Number), bb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
  return 0;
}

export function validateResourcePackManifest(value, appVersion = '0.5.0') {
  if (!value || value.schemaVersion !== 1 || !validId(value.packId) || !validVersion(value.version) ||
      !validVersion(value.minAppVersion) || !validVersion(appVersion) || versionCompare(appVersion, value.minAppVersion) < 0 ||
      typeof value.catalogRevision !== 'string' || !SHA.test(value.catalogRevision)) fail('PACK_MANIFEST_INVALID', 422);
  const rights = value.rights;
  if (!rights || !['LOCAL_TEST', 'DISTRIBUTION'].includes(rights.scope) || rights.status !== 'VERIFIED' ||
      typeof rights.evidence !== 'string' || !rights.evidence.trim() || rights.evidence.length > 2048 ||
      !(rights.expiresAt === null || (typeof rights.expiresAt === 'string' && Number.isFinite(Date.parse(rights.expiresAt)) && Date.parse(rights.expiresAt) > Date.now()))) fail('PACK_RIGHTS_UNVERIFIED', 403);
  if (!Array.isArray(value.groups) || !value.groups.length || value.groups.length > 1000 ||
      !Array.isArray(value.files) || !value.files.length || value.files.length > MAX_FILES) fail('PACK_LIMIT_EXCEEDED', 413);
  const groups = new Set(), assets = new Set(), paths = new Set(), groupedAssets = new Set();
  let bytes = 0;
  for (const file of value.files) {
    if (!file || !validId(file.assetId) || assets.has(file.assetId) || typeof file.path !== 'string' ||
        file.path.length > 240 || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.(?:png|jpg|jpeg|webp)$/.test(file.path) ||
        paths.has(file.path) || !SHA.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > MAX_FILE_BYTES ||
        file.type !== undefined || file.symlink !== undefined) fail('PACK_FILE_INVALID', 422);
    assets.add(file.assetId); paths.add(file.path); bytes += file.bytes;
  }
  for (const group of value.groups) {
    if (!group || !validId(group.groupId) || groups.has(group.groupId) || !Array.isArray(group.assetIds) ||
        !group.assetIds.length || new Set(group.assetIds).size !== group.assetIds.length || group.assetIds.some(id => !assets.has(id))) fail('PACK_GROUP_INVALID', 422);
    groups.add(group.groupId); group.assetIds.forEach(id => groupedAssets.add(id));
  }
  if (groupedAssets.size !== assets.size || value.groupCount !== groups.size || value.imageCount !== assets.size ||
      value.totalBytes !== bytes || bytes > MAX_BYTES) fail('PACK_COUNTS_INVALID', 422);
  return clone(value);
}

async function safeDirectory(path) {
  let current = '/';
  for (const part of path.split('/').filter(Boolean)) {
    current = join(current, part);
    try { await mkdir(current, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(current) !== current) fail('PACK_STORAGE_UNSAFE');
  }
}
async function readBounded(path, max) {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > max || await realpath(path) !== path) fail('PACK_STORAGE_UNSAFE');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) fail('PACK_STORAGE_CHANGED');
    const buffer = Buffer.alloc(opened.size + 1);
    let offset = 0, chunk;
    while ((chunk = await handle.read(buffer, offset, buffer.length - offset, offset)).bytesRead) offset += chunk.bytesRead;
    const after = await handle.stat(), current = await lstat(path);
    if (offset !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs ||
        current.ino !== opened.ino || current.dev !== opened.dev || await realpath(path) !== path) fail('PACK_STORAGE_CHANGED');
    return buffer.subarray(0, offset);
  } finally { await handle.close(); }
}
async function syncDir(path) {
  const fd = await open(path, constants.O_RDONLY);
  try { await fd.sync(); } finally { await fd.close(); }
}
async function atomic(path, data, captured) {
  const expectedOwner = keyOf(captured);
  await safeDirectory(dirname(path));
  const temp = join(dirname(path), `.pack-${randomUUID()}.tmp`);
  const fd = await open(temp, 'wx', 0o600);
  try {
    await fd.writeFile(data); await fd.sync(); await fd.close();
    if (keyOf(captured) !== expectedOwner) fail('PACK_OWNER_MISMATCH', 403);
    if (await realpath(dirname(path)) !== dirname(path)) fail('PACK_STORAGE_UNSAFE');
    await rename(temp, path); await syncDir(dirname(path));
  } finally { await fd.close().catch(() => {}); await rm(temp, { force: true }).catch(() => {}); }
}
const blank = () => ({ schemaVersion: 1, operations: {}, installed: {}, versions: {} });
async function acquireLock(filename, captured) {
  let fd;
  try { fd = await open(filename, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let pid;
    try { pid = JSON.parse((await readBounded(filename, 2048)).toString()).pid; } catch { fail('PACK_RECOVERY_REQUIRED'); }
    if (!Number.isSafeInteger(pid) || pid < 1) fail('PACK_RECOVERY_REQUIRED');
    try { process.kill(pid, 0); fail('PACK_BUSY'); }
    catch (running) { if (running.code !== 'ESRCH') throw running; }
    check(captured); await rm(filename); fd = await open(filename, 'wx', 0o600);
  }
  await fd.writeFile(JSON.stringify({ pid: process.pid })); await fd.sync();
  return async () => { await fd.close(); await rm(filename, { force: true }); await syncDir(dirname(filename)); };
}
function opPublic(op) {
  if (!op) return { state: 'UNKNOWN' };
  const { manifest, requestDigest, ownerScope, deletionPlan, ...publicFields } = op;
  return clone(publicFields);
}

async function verifyDirectory(path, expected) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path ||
      (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino))) fail('PACK_STORAGE_CHANGED');
  return { dev: stat.dev, ino: stat.ino };
}

async function buildDeletionPlan(path, entry, captured) {
  if (!SHA.test(entry.manifestSha256)) fail('PACK_STATE_INVALID');
  const directory = join(path, 'versions', entry.manifestSha256), identity = await verifyDirectory(directory);
  const files = [...new Map(entry.manifest.files.map(file => [file.sha256, file])).values()];
  const names = await readdir(directory);
  if (names.length !== files.length || names.some(name => !files.some(file => file.sha256 === name))) fail('PACK_UNINSTALL_UNEXPECTED_CONTENT');
  const plan = { manifestSha256: entry.manifestSha256, directoryIdentity: identity, files: [], bytes: 0 };
  for (const file of files) {
    const filename = join(directory, file.sha256), bytes = await readBounded(filename, MAX_FILE_BYTES), stat = await lstat(filename);
    assertScope(captured, path);
    if (bytes.length !== file.bytes || sha(bytes) !== file.sha256) fail('PACK_FILE_HASH_MISMATCH');
    plan.files.push({ sha256: file.sha256, bytes: file.bytes, dev: stat.dev, ino: stat.ino }); plan.bytes += file.bytes;
  }
  await verifyDirectory(directory, identity); return plan;
}

async function inspectDeletion(path, op, captured) {
  const plan = op.deletionPlan;
  if (!plan || !SHA.test(plan.manifestSha256) || !Array.isArray(plan.files)) fail('PACK_STATE_INVALID');
  const source = join(path, 'versions', plan.manifestSha256), quarantine = join(path, 'reclaim', op.operationId);
  let directory;
  for (const candidate of [source, quarantine]) {
    try {
      await verifyDirectory(candidate, plan.directoryIdentity);
      if (directory) fail('PACK_UNINSTALL_LOCATION_UNCERTAIN');
      directory = candidate;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  let retainedBytes = 0;
  if (directory) {
    const names = await readdir(directory);
    if (names.some(name => !plan.files.some(file => file.sha256 === name))) fail('PACK_UNINSTALL_UNEXPECTED_CONTENT');
    for (const file of plan.files) {
      try {
        const stat = await lstat(join(directory, file.sha256));
        if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== file.dev || stat.ino !== file.ino || stat.size !== file.bytes) fail('PACK_STORAGE_CHANGED');
        retainedBytes += stat.size;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  assertScope(captured, path);
  return { retainedBytes, observedAbsentBytes: plan.bytes - retainedBytes,
    physicalState: retainedBytes ? 'PARTIALLY_RETAINED' : 'ABSENT_AT_MANAGED_PATHS', recoveryReadOnly: true };
}

/** Local-only orchestration. Transport and manifest trust are host capabilities, never renderer URLs. */
export function createResourcePacks({ directory, resolveManifest, readFile, referenceGuard, appVersion = '0.5.0' }) {
  if (!isAbsolute(directory) || resolve(directory) !== directory || !validVersion(appVersion)) fail('PACK_CONFIGURATION_INVALID', 422);
  async function scope(captured) {
    const ownerScope = keyOf(captured);
    // directory must be a canonical, app-owned path supplied by the Host.
    await safeDirectory(directory);
    const path = join(directory, ownerScope);
    await safeDirectory(path); assertScope(captured, path);
    return { path, ownerScope };
  }
  async function stateAt(path) {
    let data;
    try { data = JSON.parse((await readBounded(join(path, 'state.json'), MAX_STATE_BYTES)).toString('utf8')); }
    catch (e) { if (e.code === 'ENOENT') return blank(); throw e; }
    if (data?.schemaVersion !== 1 || ['operations', 'installed', 'versions'].some(key => !data[key] || typeof data[key] !== 'object' || Array.isArray(data[key]))) fail('PACK_STATE_INVALID');
    for (const [id, op] of Object.entries(data.operations)) {
      if (!UUID.test(id) || op?.operationId !== id || !SHA.test(op.requestDigest) || op.ownerScope !== basename(path) ||
          !validId(op.packId) || !validVersion(op.version) || !['install', 'update', 'uninstall'].includes(op.action) ||
          !['PENDING', 'RUNNING', 'PAUSE_REQUESTED', 'PAUSED', 'CANCEL_REQUESTED', 'CANCELLED', 'COMPLETED', 'FAILED', 'UNKNOWN'].includes(op.state) ||
          (op.action !== 'uninstall' && (!Array.isArray(op.completedAssetIds) || !op.manifest))) fail('PACK_STATE_INVALID');
      if (op.deletionPlan) {
        const plan = op.deletionPlan;
        if (op.action !== 'uninstall' || !SHA.test(plan.manifestSha256) || !plan.directoryIdentity ||
            !['dev', 'ino'].every(key => Number.isSafeInteger(plan.directoryIdentity[key]) && plan.directoryIdentity[key] >= 0) ||
            !Array.isArray(plan.files) || !plan.files.length || plan.files.length > MAX_FILES ||
            new Set(plan.files.map(file => file.sha256)).size !== plan.files.length ||
            plan.files.some(file => !SHA.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > MAX_FILE_BYTES ||
              !['dev', 'ino'].every(key => Number.isSafeInteger(file[key]) && file[key] >= 0)) ||
            plan.bytes !== plan.files.reduce((sum, file) => sum + file.bytes, 0) || plan.bytes > MAX_BYTES) fail('PACK_STATE_INVALID');
      }
    }
    for (const row of [...Object.values(data.installed), ...Object.values(data.versions)]) {
      if (!row || !SHA.test(row.manifestSha256) || !row.manifest || !validId(row.manifest.packId) || !validVersion(row.manifest.version) ||
          sha(JSON.stringify(row.manifest)) !== row.manifestSha256 || !Array.isArray(row.manifest.files)) fail('PACK_STATE_INVALID');
    }
    return data;
  }
  async function mutate(path, captured, fn) {
    const previous = queues.get(path) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      if (keyOf(captured) !== basename(path)) fail('PACK_OWNER_MISMATCH', 403);
      await safeDirectory(path);
      const lockPath = join(path, '.state.lock');
      const release = await acquireLock(lockPath, captured);
      try {
        const state = await stateAt(path), result = await fn(state);
        if (keyOf(captured) !== basename(path)) fail('PACK_OWNER_MISMATCH', 403);
        const bytes = Buffer.from(JSON.stringify(state));
        if (bytes.length > MAX_STATE_BYTES) fail('PACK_STATE_FULL', 413);
        await atomic(join(path, 'state.json'), bytes, captured);
        if (keyOf(captured) !== basename(path)) fail('PACK_OWNER_MISMATCH', 403);
        return result;
      } finally { await release(); }
    });
    queues.set(path, next);
    try { return await next; } finally { if (queues.get(path) === next) queues.delete(path); }
  }
  async function jobLock(path, captured) {
    return acquireLock(join(path, '.job.lock'), captured);
  }
  async function execute(path, ownerScope, operationId, captured) {
    if (workers.has(path)) fail('PACK_BUSY');
    const control = { controller: new AbortController(), operationId };
    workers.set(path, control);
    let release;
    try {
      release = await jobLock(path, captured);
      let op = (await stateAt(path)).operations[operationId];
      if (!op || !['PENDING', 'PAUSED', 'FAILED', 'RUNNING'].includes(op.state)) fail('PACK_OPERATION_NOT_RESUMABLE');
      const manifest = validateResourcePackManifest(op.manifest, appVersion);
      if (op.ownerScope !== ownerScope) fail('PACK_OWNER_MISMATCH', 403);
      await mutate(path, captured, state => { Object.assign(state.operations[operationId], { state: 'RUNNING', errorCode: null }); });
      const stage = join(path, 'staging', operationId);
      await safeDirectory(stage);
      for (const file of manifest.files) {
        if (keyOf(captured) !== ownerScope) fail('PACK_OWNER_MISMATCH', 403);
        op = (await stateAt(path)).operations[operationId];
        if (['PAUSE_REQUESTED', 'CANCEL_REQUESTED'].includes(op.state)) break;
        const destination = join(stage, file.sha256);
        let bytes, reused = false;
        try { bytes = await readBounded(destination, MAX_FILE_BYTES); reused = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (!bytes) {
          const state = await stateAt(path), current = state.installed[manifest.packId];
          const oldFile = current?.manifest.files.find(row => row.sha256 === file.sha256 && row.bytes === file.bytes);
          if (oldFile) {
            bytes = await readBounded(join(path, 'versions', current.manifestSha256, oldFile.sha256), MAX_FILE_BYTES); reused = true;
          } else {
            if (typeof readFile !== 'function') fail('PACK_TRANSPORT_NOT_CONFIGURED', 503);
            const output = await readFile({ manifest: clone(manifest), file: clone(file), signal: control.controller.signal }, captured);
            bytes = Buffer.isBuffer(output) ? output : output?.bytes;
          }
        }
        if (keyOf(captured) !== ownerScope) fail('PACK_OWNER_MISMATCH', 403);
        if (control.controller.signal.aborted) break;
        if (!Buffer.isBuffer(bytes) || bytes.length !== file.bytes || sha(bytes) !== file.sha256) fail('PACK_FILE_HASH_MISMATCH');
        await atomic(destination, bytes, captured);
        await mutate(path, captured, state => {
          const current = state.operations[operationId];
          if (!current.completedAssetIds.includes(file.assetId)) {
            current.completedAssetIds.push(file.assetId);
            current.verifiedBytes += file.bytes;
            current[reused ? 'reusedBytes' : 'readBytes'] += file.bytes;
          }
        });
      }
      op = (await stateAt(path)).operations[operationId];
      if (op.state === 'CANCEL_REQUESTED' || op.state === 'PAUSE_REQUESTED') {
        await mutate(path, captured, state => { state.operations[operationId].state = op.state === 'CANCEL_REQUESTED' ? 'CANCELLED' : 'PAUSED'; });
      } else {
        // Revalidate every staged file; persisted progress is never treated as a content proof.
        for (const file of manifest.files) {
          const bytes = await readBounded(join(stage, file.sha256), MAX_FILE_BYTES);
          if (bytes.length !== file.bytes || sha(bytes) !== file.sha256) fail('PACK_FILE_HASH_MISMATCH');
        }
        const manifestSha256 = sha(JSON.stringify(manifest)), versions = join(path, 'versions'), versionPath = join(versions, manifestSha256);
        await safeDirectory(versions); assertScope(captured, path);
        try {
          await lstat(versionPath); await safeDirectory(versionPath);
          for (const file of manifest.files) {
            const bytes = await readBounded(join(versionPath, file.sha256), MAX_FILE_BYTES);
            if (bytes.length !== file.bytes || sha(bytes) !== file.sha256) fail('PACK_FILE_HASH_MISMATCH');
          }
        } catch (e) { if (e.code !== 'ENOENT') throw e; await rename(stage, versionPath); await syncDir(versions); }
        await mutate(path, captured, state => {
          const current = state.operations[operationId];
          if (['CANCEL_REQUESTED', 'PAUSE_REQUESTED'].includes(current.state)) { current.state = current.state === 'CANCEL_REQUESTED' ? 'CANCELLED' : 'PAUSED'; return; }
          const entry = { manifest, manifestSha256, installedAt: new Date().toISOString() };
          state.versions[manifestSha256] = entry; state.installed[manifest.packId] = entry;
          current.state = 'COMPLETED'; current.completedAt = entry.installedAt;
        });
      }
    } catch (error) {
      // Loss of owner authority must not produce a late state write. Recovery stays explicit.
      check(captured);
      if (release) await mutate(path, captured, state => {
        const op = state.operations[operationId];
        if (!op) return;
        if (op.state === 'CANCEL_REQUESTED') op.state = 'CANCELLED';
        else if (op.state === 'PAUSE_REQUESTED') op.state = 'PAUSED';
        else { op.state = 'FAILED'; op.errorCode = error instanceof CharacterStoreError ? error.code : error.code === 'ENOSPC' ? 'PACK_DISK_FULL' : 'PACK_READ_FAILED'; }
      });
      else throw error;
    } finally { if (release) await release(); workers.delete(path); }
    const result = opPublic((await stateAt(path)).operations[operationId]); assertScope(captured, path); return result;
  }
  async function start(action, input, captured) {
    inputKeys(input, ['packId', 'version', 'operationId']);
    if (!validId(input.packId) || !validVersion(input.version) || !UUID.test(input.operationId)) fail('PACK_INPUT_INVALID', 422);
    const { path, ownerScope } = await scope(captured), digest = sha(JSON.stringify([action, input.packId, input.version]));
    const previous = (await stateAt(path)).operations[input.operationId];
    if (previous) {
      if (previous.requestDigest !== digest) fail('PACK_OPERATION_CONFLICT');
      assertScope(captured, path); return opPublic(previous);
    }
    if (typeof resolveManifest !== 'function') fail('PACK_MANIFEST_NOT_CONFIGURED', 503);
    const resolved = await resolveManifest({ packId: input.packId, version: input.version }, captured);
    assertScope(captured, path);
    if (resolved?.trusted !== true) fail('PACK_MANIFEST_UNTRUSTED', 403);
    const manifest = validateResourcePackManifest(resolved.manifest, appVersion);
    if (manifest.packId !== input.packId || manifest.version !== input.version) fail('PACK_MANIFEST_ID_MISMATCH');
    await mutate(path, captured, state => {
      if (Object.values(state.operations).some(op => ['PENDING', 'RUNNING', 'PAUSE_REQUESTED', 'CANCEL_REQUESTED'].includes(op.state))) fail('PACK_BUSY');
      if (Object.values(state.operations).some(op => op.action === 'uninstall' && op.packId === input.packId && op.state === 'UNKNOWN')) fail('PACK_UNINSTALL_RECOVERY_REQUIRED');
      const old = state.installed[input.packId];
      if (old && versionCompare(manifest.version, old.manifest.version) <= 0) fail('PACK_VERSION_NOT_NEWER');
      if (action === 'update' && !old) fail('PACK_NOT_INSTALLED', 404);
      state.operations[input.operationId] = { operationId: input.operationId, requestDigest: digest, ownerScope, action, packId: input.packId,
        version: input.version, manifest, state: 'PENDING', completedAssetIds: [], verifiedBytes: 0, reusedBytes: 0, readBytes: 0,
        totalBytes: manifest.totalBytes, temporaryBytesRequired: manifest.totalBytes, startedAt: new Date().toISOString() };
    });
    return execute(path, ownerScope, input.operationId, captured);
  }
  async function control(action, input, captured) {
    inputKeys(input, ['operationId']); if (!UUID.test(input.operationId)) fail('PACK_INPUT_INVALID', 422);
    const { path, ownerScope } = await scope(captured);
    if (action === 'resume') {
      const op = (await stateAt(path)).operations[input.operationId];
      if (!op) fail('PACK_OPERATION_UNKNOWN', 404);
      if (op.action === 'uninstall' && op.state !== 'COMPLETED') fail('PACK_UNINSTALL_RECOVERY_REQUIRED');
      if (['COMPLETED', 'CANCELLED'].includes(op.state)) { assertScope(captured, path); return opPublic(op); }
      return execute(path, ownerScope, input.operationId, captured);
    }
    return mutate(path, captured, state => {
      const op = state.operations[input.operationId];
      if (!op) fail('PACK_OPERATION_UNKNOWN', 404);
      if (op.action === 'uninstall' && op.state !== 'COMPLETED') fail('PACK_UNINSTALL_RECOVERY_REQUIRED');
      if (['COMPLETED', 'CANCELLED'].includes(op.state)) return opPublic(op);
      op.state = workers.has(path) ? (action === 'pause' ? 'PAUSE_REQUESTED' : 'CANCEL_REQUESTED') : (action === 'pause' ? 'PAUSED' : 'CANCELLED');
      workers.get(path)?.controller.abort(); return opPublic(op);
    });
  }
  return {
    capabilities: () => ({ schemaVersion: 1, localPacks: true, remoteEnabled: false, transport: 'HOST_INJECTED_LOCAL_ONLY',
      rangeResume: 'COMPLETED_FILES_ONLY', partialFileRecovery: 'RESTART_FROM_ZERO', automaticRetry: false,
      maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES, maxPackBytes: MAX_BYTES, referenceGuardRequired: true,
      referenceGuardScope: 'ALL_ROLES_AND_PACKS', referenceLeaseRequired: true }),
    install: (input, captured) => start('install', input, captured), update: (input, captured) => start('update', input, captured),
    pause: (input, captured) => control('pause', input, captured), resume: (input, captured) => control('resume', input, captured), cancel: (input, captured) => control('cancel', input, captured),
    async status(input, captured) {
      inputKeys(input, ['operationId']); if (!UUID.test(input.operationId)) fail('PACK_INPUT_INVALID', 422);
      const { path } = await scope(captured), op = (await stateAt(path)).operations[input.operationId], result = opPublic(op);
      if (op?.action === 'uninstall' && op.deletionPlan && op.state !== 'COMPLETED') {
        try { Object.assign(result, await inspectDeletion(path, op, captured)); }
        catch (error) { result.physicalState = 'UNKNOWN'; result.physicalErrorCode = error.code ?? 'PACK_STORAGE_UNAVAILABLE'; }
      }
      if (['PENDING', 'RUNNING', 'PAUSE_REQUESTED', 'CANCEL_REQUESTED'].includes(result.state) && !workers.has(path)) { result.state = 'RECOVERY_REQUIRED'; result.nextAction = 'resume'; }
      assertScope(captured, path); return result;
    },
    async list(captured) {
      const { path } = await scope(captured), state = await stateAt(path);
      const items = Object.values(state.installed).map(row => ({ packId: row.manifest.packId, version: row.manifest.version,
        manifestSha256: row.manifestSha256, totalBytes: row.manifest.totalBytes, rights: row.manifest.rights, installedAt: row.installedAt }));
      assertScope(captured, path); return { items, total: items.length };
    },
    async uninstall(input, captured) {
      inputKeys(input, ['packId', 'version', 'operationId']);
      if (!validId(input.packId) || !validVersion(input.version) || !UUID.test(input.operationId)) fail('PACK_INPUT_INVALID', 422);
      const { path, ownerScope } = await scope(captured);
      if (workers.has(path)) fail('PACK_BUSY');
      const release = await jobLock(path, captured);
      const control = { operationId: input.operationId, controller: new AbortController() };
      workers.set(path, control);
      let started = false, reclaimedBytes = 0, referenceLease;
      try {
        const prepared = await mutate(path, captured, async state => {
          const digest = sha(JSON.stringify(['uninstall', input.packId, input.version])), previous = state.operations[input.operationId];
          if (previous) { if (previous.requestDigest !== digest) fail('PACK_OPERATION_CONFLICT'); return { previous: opPublic(previous) }; }
          const found = Object.values(state.versions).find(row => row.manifest.packId === input.packId && row.manifest.version === input.version);
          if (!found) fail('PACK_NOT_INSTALLED', 404);
          if (typeof referenceGuard !== 'function') fail('PACK_REFERENCE_CHECK_REQUIRED');
          const guard = await referenceGuard({ packId: input.packId, version: input.version, manifest: clone(found.manifest) }, captured);
          assertScope(captured, path);
          if (guard?.allowed !== true || guard.allReferencesChecked !== true || !Array.isArray(guard.referencedAssetIds) || guard.referencedAssetIds.length) fail('PACK_REFERENCED');
          if (typeof guard.assertCurrent !== 'function' || typeof guard.release !== 'function') fail('PACK_REFERENCE_LEASE_REQUIRED');
          referenceLease = guard; referenceLease.assertCurrent();
          const deletionPlan = await buildDeletionPlan(path, found, captured);
          referenceLease.assertCurrent();
          delete state.versions[found.manifestSha256];
          if (state.installed[input.packId]?.manifestSha256 === found.manifestSha256) delete state.installed[input.packId];
          const op = { operationId: input.operationId, ownerScope, requestDigest: digest, action: 'uninstall', packId: input.packId,
            version: input.version, state: 'RUNNING', phase: 'DETACHED_PENDING_RECLAIM', removedFromCatalog: true, reclaimedBytes: 0,
            retainedBytes: deletionPlan.bytes, deletionPlan, startedAt: new Date().toISOString() };
          state.operations[input.operationId] = op; return { operation: clone(op) };
        });
        if (prepared.previous) return prepared.previous;
        started = true;
        const op = prepared.operation, plan = op.deletionPlan;
        const source = join(path, 'versions', plan.manifestSha256), trash = join(path, 'reclaim'), destination = join(trash, input.operationId);
        await safeDirectory(trash); await verifyDirectory(source, plan.directoryIdentity); assertScope(captured, path); referenceLease.assertCurrent();
        try { await lstat(destination); fail('PACK_UNINSTALL_LOCATION_UNCERTAIN'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        await rename(source, destination); await syncDir(dirname(source)); await syncDir(trash);
        await verifyDirectory(destination, plan.directoryIdentity);
        await mutate(path, captured, state => { state.operations[input.operationId].phase = 'RECLAIMING'; });
        for (const file of plan.files) {
          assertScope(captured, path); await verifyDirectory(destination, plan.directoryIdentity);
          const filename = join(destination, file.sha256), bytes = await readBounded(filename, MAX_FILE_BYTES), stat = await lstat(filename);
          if (sha(bytes) !== file.sha256 || bytes.length !== file.bytes || !stat.isFile() || stat.isSymbolicLink() ||
              stat.dev !== file.dev || stat.ino !== file.ino) fail('PACK_STORAGE_CHANGED');
          // The job lock excludes our other writers. Every deletion stays within this unique private directory;
          // no recursive remove, renderer path, source asset, or other version is ever a deletion target.
          await verifyDirectory(destination, plan.directoryIdentity); assertScope(captured, path); referenceLease.assertCurrent();
          await unlink(filename); await syncDir(destination); reclaimedBytes += file.bytes;
          await mutate(path, captured, state => {
            Object.assign(state.operations[input.operationId], { reclaimedBytes, retainedBytes: plan.bytes - reclaimedBytes });
          });
        }
        await verifyDirectory(destination, plan.directoryIdentity); assertScope(captured, path);
        await rmdir(destination); await syncDir(trash);
        return await mutate(path, captured, state => {
          Object.assign(state.operations[input.operationId], { state: 'COMPLETED', phase: 'RECLAIMED', reclaimedBytes,
            retainedBytes: 0, completedAt: new Date().toISOString() });
          return opPublic(state.operations[input.operationId]);
        });
      } catch (error) {
        if (!started) throw error;
        // Once detached, errors are recovery receipts. Repeating the operation ID never retries physical deletion.
        const result = { operationId: input.operationId, action: 'uninstall', packId: input.packId, version: input.version,
          state: 'UNKNOWN', reclaimedBytes, errorCode: error instanceof CharacterStoreError ? error.code : 'PACK_UNINSTALL_IO_UNCERTAIN',
          nextAction: 'READ_ORIGINAL_OPERATION', automaticRetryPerformed: false };
        try {
          return await mutate(path, captured, state => { Object.assign(state.operations[input.operationId], result); return opPublic(state.operations[input.operationId]); });
        } catch { assertScope(captured, path); return { ...result, receiptPersistence: 'UNKNOWN' }; }
      } finally {
        workers.delete(path);
        try { await referenceLease?.release(); } finally { await release(); }
      }
    }
  };
}

/** Explicit test-only HTTP transport. No hostname resolution, redirects, credentials or production endpoint. */
export function createLoopbackPackReader({ baseUrl, maxRetries = 2, retryDelayMs = 10, timeoutMs = 3000 }) {
  let base;
  try { base = new URL(baseUrl); } catch { fail('PACK_LOOPBACK_CONFIGURATION_INVALID', 422); }
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port || base.username || base.password ||
      base.search || base.hash || base.pathname !== '/' || !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3 ||
      !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 1000 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) fail('PACK_LOOPBACK_CONFIGURATION_INVALID', 422);
  return async ({ manifest, file, signal }, captured) => {
    check(captured);
    if (!validId(manifest?.packId) || !validVersion(manifest?.version) || !manifest.files?.some(row => JSON.stringify(row) === JSON.stringify(file)) ||
        !SHA.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > MAX_FILE_BYTES) fail('PACK_FILE_INVALID');
    const url = new URL(`${encodeURIComponent(manifest.packId)}/${encodeURIComponent(manifest.version)}/${encodeURIComponent(file.assetId)}`, base);
    let chunks = [], count = 0, etag;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      check(captured); signal?.throwIfAborted();
      const requestSignal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
      let response;
      try {
        const headers = count && etag ? { Range: `bytes=${count}-`, 'If-Range': etag } : {};
        if (!headers.Range) { chunks = []; count = 0; }
        response = await fetch(url, { redirect: 'error', headers, signal: requestSignal });
        if ([401, 403, 404].includes(response.status)) fail(`PACK_HTTP_${response.status}`, response.status);
        if (response.status === 429 || response.status >= 500) throw Object.assign(Error('retryable status'), { retryable: true });
        if (![200, 206].includes(response.status)) fail('PACK_HTTP_INVALID');
        const nextEtag = response.headers.get('etag');
        if (response.status === 206) {
          const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
          if (!count || !etag || nextEtag !== etag || !range || Number(range[1]) !== count ||
              Number(range[2]) !== file.bytes - 1 || Number(range[3]) !== file.bytes) {
            chunks = []; count = 0; etag = undefined;
            throw Object.assign(Error('range changed'), { retryable: true });
          }
        } else { chunks = []; count = 0; }
        etag = /^"[^"\r\n]{1,200}"$/.test(nextEtag ?? '') ? nextEtag : undefined;
        const reader = response.body?.getReader();
        if (!reader) fail('PACK_HTTP_BODY_MISSING');
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            check(captured); signal?.throwIfAborted();
            count += value.length;
            if (count > file.bytes) fail('PACK_HTTP_BODY_TOO_LARGE', 413);
            chunks.push(Buffer.from(value));
          }
        } finally { await reader.cancel().catch(() => {}); }
        if (count !== file.bytes) throw Object.assign(Error('incomplete body'), { retryable: true });
        const bytes = Buffer.concat(chunks, count);
        if (sha(bytes) !== file.sha256) fail('PACK_FILE_HASH_MISMATCH');
        check(captured); signal?.throwIfAborted(); return bytes;
      } catch (error) {
        signal?.throwIfAborted(); check(captured);
        if (error instanceof CharacterStoreError || attempt === maxRetries) throw error;
        // ponytail: one bounded file buffer, no separate downloader or persistent partial-file format.
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
      } finally { await response?.body?.cancel().catch(() => {}); }
    }
    fail('PACK_HTTP_RETRY_EXHAUSTED');
  };
}
