/** Actual startup factory; imports the same SDK view as the existing native consumer. */
import { MembershipClient, getMembershipApiDiagnostic } from '../core/packages/harness-membership/dist/index.js';
import { createSessionOwner, LOGIN_DIAGNOSTIC_STAGES, LOGIN_DIAGNOSTIC_CODES } from './session-owner.mjs';
import { createMembershipOSStore } from './membership-os-store.mjs';
import { createNativeMembershipExchange } from './membership-native-channel.mjs';
import { createCredentialOSStore, serializeNativeExchange } from './credential-os-store.mjs';
import { writeFileAtomic } from '../core/packages/util/atomic-write/lib/index.js';
import { lstat, realpath, mkdir, mkdtemp, link, unlink, rmdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** One narrow receipt, never arbitrary SDK errors, headers, credentials or response bodies. */
function connectionReceipt(value) {
  const reject = () => { throw new Error('MEMBERSHIP_DIAGNOSTIC_INVALID'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.isFrozen(value)) reject();
  const required = ['event', 'diagnosticId', 'observedAt', 'elapsedMs', 'phase', 'deadlineMs'];
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== 'string' || ![...required, 'httpStatus'].includes(key))
    || required.some(key => !Object.hasOwn(descriptors, key))
    || keys.some(key => !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) reject();
  const take = key => descriptors[key]?.value;
  const event = take('event'), diagnosticId = take('diagnosticId'), observedAt = take('observedAt');
  const elapsedMs = take('elapsedMs'), phase = take('phase'), deadlineMs = take('deadlineMs');
  if (event !== 'membership.connection.identity_timeout'
    || typeof diagnosticId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(diagnosticId)
    || typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt)
    || !Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt
    || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || deadlineMs !== 10000
    || !['not_started', 'fetch_pending', 'body_pending', 'settled'].includes(phase)) reject();
  const receipt = { event, diagnosticId, observedAt, elapsedMs, phase, deadlineMs };
  if (Object.hasOwn(descriptors, 'httpStatus')) {
    const httpStatus = take('httpStatus');
    if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) reject();
    receipt.httpStatus = httpStatus;
  }
  const contents = JSON.stringify(receipt) + '\n';
  if (Buffer.byteLength(contents, 'utf8') > 4096) reject();
  return { diagnosticId, contents };
}

/** The login/restore boundary accepts fixed facts only, never a raw exception. */
function loginReceipt(value) {
  const reject = () => { throw new Error('MEMBERSHIP_DIAGNOSTIC_INVALID'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.isFrozen(value)) reject();
  const required = ['event', 'diagnosticId', 'observedAt', 'stage', 'code'];
  const optional = ['commit', 'apiOperation', 'apiKind', 'apiMedia', 'httpStatus'];
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== 'string' || ![...required, ...optional].includes(key))
    || required.some(key => !Object.hasOwn(descriptors, key))
    || keys.some(key => !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) reject();
  const take = key => descriptors[key]?.value;
  const event = take('event'), diagnosticId = take('diagnosticId'), observedAt = take('observedAt');
  const stage = take('stage'), code = take('code');
  if (!['membership.login.first_failure', 'membership.restore.first_failure'].includes(event)
    || typeof diagnosticId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(diagnosticId)
    || typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt)
    || !Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt
    || !LOGIN_DIAGNOSTIC_STAGES.includes(stage) || !LOGIN_DIAGNOSTIC_CODES.includes(code)
    || (event === 'membership.restore.first_failure') !== (stage === 'restore_read')) reject();
  const receipt = { event, diagnosticId, observedAt, stage, code };
  if (Object.hasOwn(descriptors, 'commit')) {
    if (!['not_attempted', 'unknown'].includes(take('commit'))) reject();
    receipt.commit = take('commit');
  }
  const apiKeys = ['apiOperation', 'apiKind', 'apiMedia'];
  if (apiKeys.some(key => Object.hasOwn(descriptors, key))) {
    if (!['password_login', 'verify_session', 'logout'].includes(take('apiOperation'))
      || !['transport', 'http', 'parse'].includes(take('apiKind'))
      || !['json', 'other', 'unknown'].includes(take('apiMedia'))) reject();
    for (const key of apiKeys) receipt[key] = take(key);
  }
  if (Object.hasOwn(descriptors, 'httpStatus')) {
    const httpStatus = take('httpStatus');
    if (!receipt.apiKind || !Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) reject();
    receipt.httpStatus = httpStatus;
  }
  const contents = JSON.stringify(receipt) + '\n';
  if (Buffer.byteLength(contents, 'utf8') > 4096) reject();
  return { diagnosticId, contents };
}

/** Acknowledgement is history, never evidence that the old remote session was revoked. */
function priorLogoutReceipt(value) {
  const reject = () => { throw new Error('MEMBERSHIP_DIAGNOSTIC_INVALID'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.isFrozen(value)) reject();
  const required = ['event', 'diagnosticId', 'observedAt', 'operationId', 'priorMarkerSha256', 'priorRevocation', 'remoteOutcome', 'action'];
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.length !== required.length || keys.some(key => typeof key !== 'string' || !required.includes(key)
    || !Object.hasOwn(descriptors[key], 'value') || !descriptors[key].enumerable)) reject();
  const receipt = Object.fromEntries(required.map(key => [key, descriptors[key]?.value]));
  const { event, diagnosticId, observedAt, operationId, priorMarkerSha256, priorRevocation, remoteOutcome, action } = receipt;
  const uuid = input => typeof input === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input);
  if (event !== 'membership.login.prior_logout_unconfirmed_acknowledged' || !uuid(diagnosticId) || !uuid(operationId)
    || typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt)
    || !Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt
    || typeof priorMarkerSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(priorMarkerSha256)
    || !['pending', 'unconfirmed', 'legacy_missing', 'invalid'].includes(priorRevocation)
    || remoteOutcome !== 'unconfirmed' || action !== 'begin_new_password_authentication') reject();
  return { diagnosticId, contents: JSON.stringify(receipt) + '\n' };
}

/** Reject links and writable ancestors; this is not a sandbox against a hostile process with our UID. */
async function receiptDirectory(path, { owned = false, privateMode = false } = {}) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || path.includes('\0')) {
    throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_INVALID');
  }
  const uid = process.getuid(), chain = [];
  for (let current = path; ; current = dirname(current)) {
    chain.unshift(current);
    if (dirname(current) === current) break;
  }
  let leaf;
  for (const current of chain) {
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory() || ![0, uid].includes(stat.uid) || (stat.mode & 0o022)) {
      throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_INVALID');
    }
    leaf = stat;
  }
  if (await realpath(path) !== path || (owned && leaf.uid !== uid)
    || (privateMode && (leaf.mode & 0o777) !== 0o700)) throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_INVALID');
  return leaf;
}

/** New operation-local summaries; the historical first_failure schema stays untouched. */
function outcomeReceipt(value) {
  const reject = () => { throw new Error('MEMBERSHIP_DIAGNOSTIC_INVALID'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.isFrozen(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) reject();
  const fields = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(fields);
  const take = key => fields[key]?.value;
  const event = take('event'), restore = event === 'membership.restore.result';
  if (!restore && event !== 'membership.login.persistence_confirmed') reject();
  const required = ['schemaVersion', 'event', 'diagnosticId', 'observedAt', 'outcome', 'expiry',
    ...(restore ? ['read', 'verify'] : [])];
  const allowed = [...required, ...(restore ? ['code'] : [])];
  if (keys.some(key => typeof key !== 'string' || !allowed.includes(key))
    || required.some(key => !Object.hasOwn(fields, key))
    || keys.some(key => !Object.hasOwn(fields[key], 'value') || !fields[key].enumerable)) reject();
  const diagnosticId = take('diagnosticId'), observedAt = take('observedAt'), outcome = take('outcome'), expiry = take('expiry');
  if (take('schemaVersion') !== 1 || typeof diagnosticId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(diagnosticId)
    || typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt)
    || !Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt
    || !['expired', 'unexpired', 'unknown'].includes(expiry)) reject();
  const receipt = { schemaVersion: 1, event, diagnosticId, observedAt, outcome, expiry };
  if (restore) {
    const read = take('read'), verify = take('verify'), code = take('code');
    if (!['not_started', 'unclassified', 'missing', 'signed_out', 'grant', 'failed'].includes(read)
      || !['not_attempted', 'accepted', 'auth_rejected', 'failed'].includes(verify)
      || !['signed_out', 'authenticated', 'failed', 'superseded'].includes(outcome)
      || (read !== 'grant' && (expiry !== 'unknown' || verify !== 'not_attempted'))
      || (outcome === 'authenticated' && (read !== 'grant' || verify !== 'accepted'))
      || (outcome === 'signed_out' && !(['missing', 'signed_out'].includes(read)
        || (read === 'grant' && verify === 'auth_rejected')))
      || (outcome === 'failed' && !Object.hasOwn(fields, 'code'))
      || (Object.hasOwn(fields, 'code') && (!['failed', 'superseded'].includes(outcome) || !LOGIN_DIAGNOSTIC_CODES.includes(code)))) reject();
    Object.assign(receipt, { read, verify });
    if (Object.hasOwn(fields, 'code')) receipt.code = code;
  } else if (outcome !== 'readback_confirmed') reject();
  const contents = JSON.stringify(receipt) + '\n';
  if (Buffer.byteLength(contents, 'utf8') > 4096) reject();
  return { diagnosticId, contents };
}

async function writeMembershipDiagnosticReceipt(hostCtx, value) {
  const recovery = Object.getOwnPropertyDescriptor(value ?? {}, 'event')?.value === 'membership.login.prior_logout_unconfirmed_acknowledged';
  const login = ['membership.login.first_failure', 'membership.restore.first_failure']
    .includes(Object.getOwnPropertyDescriptor(value ?? {}, 'event')?.value);
  const outcome = ['membership.restore.result', 'membership.login.persistence_confirmed']
    .includes(Object.getOwnPropertyDescriptor(value ?? {}, 'event')?.value);
  const { diagnosticId, contents } = outcome ? outcomeReceipt(value) : recovery ? priorLogoutReceipt(value) : login ? loginReceipt(value) : connectionReceipt(value);
  const homePath = hostCtx.get('dshHomePath');
  if (typeof homePath !== 'function') throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_INVALID');
  const home = homePath(), logs = join(home, 'logs'), directory = join(logs, login || recovery || outcome ? 'membership-login' : 'membership-connection');
  const homeStat = await receiptDirectory(home, { owned: true });
  async function syncDirectory(path) {
    const expected = await receiptDirectory(path, { owned: true });
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isDirectory() || stat.dev !== expected.dev || stat.ino !== expected.ino) throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_CHANGED');
      await handle.sync();
    } finally { await handle.close(); }
  }
  for (const path of [logs, directory]) {
    try { await mkdir(path, { mode: 0o700 }); }
    catch (error) { if (error?.code !== 'EEXIST') throw error; }
    await receiptDirectory(path, { owned: true, privateMode: path === directory });
    if (recovery) await syncDirectory(dirname(path));
  }
  const directoryStat = await receiptDirectory(directory, { owned: true, privateMode: true });
  async function unchanged() {
    const currentHome = await receiptDirectory(home, { owned: true });
    await receiptDirectory(logs, { owned: true });
    const currentDirectory = await receiptDirectory(directory, { owned: true, privateMode: true });
    if (currentHome.dev !== homeStat.dev || currentHome.ino !== homeStat.ino
      || currentDirectory.dev !== directoryStat.dev || currentDirectory.ino !== directoryStat.ino) {
      throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_CHANGED');
    }
  }
  let staging, written = false;
  try {
    await unchanged();
    staging = await mkdtemp(join(directory, '.write-'));
    await receiptDirectory(staging, { owned: true, privateMode: true });
    await unchanged();
    await writeFileAtomic(join(staging, 'receipt.json'), contents, { mode: 0o600, dirMode: 0o700 });
    written = true;
    const file = await lstat(join(staging, 'receipt.json'));
    if (!file.isFile() || file.isSymbolicLink() || file.uid !== process.getuid() || file.nlink !== 1
      || (file.mode & 0o777) !== 0o600) throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_INVALID');
    if (recovery) {
      const handle = await open(join(staging, 'receipt.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        if (stat.dev !== file.dev || stat.ino !== file.ino) throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_CHANGED');
        await handle.sync();
      } finally { await handle.close(); }
    }
    await unchanged();
    // atomic-write replaces its target. Publish its completed private inode with
    // link() instead: an existing UUID file or symlink must never be overwritten.
    await link(join(staging, 'receipt.json'), join(directory, diagnosticId + '.json'));
    if (recovery) {
      await syncDirectory(directory);
      await unchanged();
      const handle = await open(join(directory, diagnosticId + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino || stat.uid !== process.getuid()
          || (stat.mode & 0o777) !== 0o600 || await handle.readFile('utf8') !== contents) {
          throw new Error('MEMBERSHIP_DIAGNOSTIC_PATH_CHANGED');
        }
      } finally { await handle.close(); }
      await unchanged();
    }
  } finally {
    // Only paths created by this invocation are eligible for cleanup.
    if (written) await unlink(join(staging, 'receipt.json')).catch(() => {});
    if (staging) await rmdir(staging).catch(() => {});
  }
}

/** Non-secret restore permission. Passwords/tokens remain in Keychain or Host memory only. */
export function createMembershipRestoreFence(hostCtx, origin, selectedHome) {
  const valid = value => value === 'blocked' || typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  async function location() {
    const homePath = hostCtx.get('dshHomePath');
    const currentHome = typeof homePath === 'function' ? homePath() : undefined;
    if (currentHome !== undefined && selectedHome !== undefined && currentHome !== selectedHome) throw new Error('MEMBERSHIP_RESTORE_FENCE_CHANGED');
    const home = currentHome ?? selectedHome, stat = await receiptDirectory(home, { owned: true });
    return { home, stat, path: join(home, 'membership-restore-state.json') };
  }
  async function read() {
    const item = await location();
    let handle;
    try { handle = await open(item.path, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600 || stat.size > 1024) throw new Error('MEMBERSHIP_RESTORE_FENCE_INVALID');
      const bytes = await handle.readFile('utf8'), after = await handle.stat(), named = await lstat(item.path);
      if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs
        || named.dev !== stat.dev || named.ino !== stat.ino || named.isSymbolicLink()) throw new Error('MEMBERSHIP_RESTORE_FENCE_CHANGED');
      const value = JSON.parse(bytes);
      if (!value || Object.keys(value).sort().join(',') !== 'origin,restore,schemaVersion'
        || value.schemaVersion !== 1 || value.origin !== origin || !valid(value.restore)) throw new Error('MEMBERSHIP_RESTORE_FENCE_INVALID');
      return value.restore;
    } finally { await handle.close(); }
  }
  return Object.freeze({ read, async write(value) {
    if (!valid(value)) throw new Error('MEMBERSHIP_RESTORE_FENCE_INVALID');
    const item = await location();
    await read();
    await writeFileAtomic(item.path, JSON.stringify({ schemaVersion: 1, origin, restore: value }) + '\n', { mode: 0o600, dirMode: 0o700 });
    const handle = await open(item.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
    const directory = await open(item.home, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await directory.stat();
      if (stat.dev !== item.stat.dev || stat.ino !== item.stat.ino) throw new Error('MEMBERSHIP_RESTORE_FENCE_CHANGED');
      await directory.sync();
    } finally { await directory.close(); }
    if (await read() !== value) throw new Error('MEMBERSHIP_RESTORE_FENCE_CHANGED');
  } });
}

/** @param {object} hostCtx Native pre-Include context. @param {object} options Trusted release selection. @returns {object} Empty owner until credentials and identity verification complete. */
export function createNativeSessionOwner(hostCtx, options, nativeChannel) {
  const { localAcceptanceMode } = options;
  if (localAcceptanceMode !== undefined && localAcceptanceMode !== 'strict-local') {
    throw Object.assign(new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID'), { code: 'MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID' });
  }
  const { platformBaseUrl, callMode = 'platform_proxy' } = options;
  // Never attach the ordinary credentials service for a direct release selection.
  // This endpoint is held by the launch caller, never selected by profile config.
  // Its possession does not prove native authentication or OS-store readiness.
  if (callMode === 'direct_key') {
    if (!nativeChannel && localAcceptanceMode !== 'strict-local') throw new Error('MEMBERSHIP_OS_STORE_NOT_WIRED');
    return createDirectSessionOwner(hostCtx, platformBaseUrl, nativeChannel, localAcceptanceMode, options.dshHome);
  }
  if (callMode !== 'platform_proxy') throw new Error('MEMBERSHIP_CALL_MODE_REQUIRED');
  let owner;
  const client = new MembershipClient({ platformBaseUrl, callMode: 'platform_proxy',
    getAccessToken: () => owner?.getSession()?.accessToken, getSession: () => owner?.getSession() });
  owner = createSessionOwner({ platformBaseUrl, client, localAcceptanceMode, onDisplayChanged(revision, notification) {
    const event = 'membership-session/display-updated';
    for (const listener of hostCtx.events.dispatch('emit', [event])) {
      try {
        Promise.resolve(listener(notification ?? { revision })).catch(() => hostCtx.logger.warn('Membership display observer failed.'));
      } catch { hostCtx.logger.warn('Membership display observer failed.'); }
    }
  } });
  hostCtx.plugin({ name: 'membership-session', apply(ctx) {
    ctx.provide('membershipSession', owner);
    if (localAcceptanceMode === 'strict-local') return;
    ctx.inject(['credentials'], scope => {
      const service = scope.credentials;
      scope.on('credentials/record-updated', key => owner.recordUpdated(key));
      scope.effect(() => () => owner.detach(service));
      void owner.attach(service).catch(() => { scope.logger.warn('Membership identity restore failed; account remains unavailable.'); });
    });
  } });
  return owner;
}

/** Bind the original identity owner to one launch endpoint; no global credentials provider. */
async function createDirectSessionOwner(hostCtx, platformBaseUrl, channel, localAcceptanceMode, selectedHome) {
  const strictLocal = localAcceptanceMode === 'strict-local';
  if (strictLocal) channel = undefined;
  let owner, store, transport, sharedExchange, credentialStore, inner, fiber, closed = false;
  const finished = Promise.withResolvers();
  // A transport event has no Promise consumer. The explicit disposer still returns the outcome.
  void finished.promise.catch(() => {});
  function dispose() {
    if (!closed) {
      closed = true;
      const ownerDone = inner?.dispose(); // Invalidates identity before yielding.
      const storeDone = store?.dispose(); // Rejects queued new persistence work.
      credentialStore?.dispose();
      const exchangeDone = sharedExchange?.dispose();
      transport?.close();
      channel?.destroy();
      Promise.allSettled([ownerDone, storeDone, exchangeDone]).then(results => {
        channel?.off('end', lost); channel?.off('close', lost);
        // Keep an error observer until the endpoint's actual close event.
        if (channel?.closed) channel.off('error', lost);
        else channel?.once('close', () => channel.off('error', lost));
        if (results.some(result => result.status === 'rejected')) finished.reject(new Error('MEMBERSHIP_NATIVE_DISPOSE_FAILED'));
        else finished.resolve();
      });
    }
    return finished.promise;
  }
  function lost() { void dispose().catch(() => {}); }
  channel?.on('end', lost); channel?.on('close', lost); channel?.on('error', lost);
  try {
    const logger = hostCtx.logger;
    const client = new MembershipClient({ platformBaseUrl, callMode: 'direct_key', directKeyProtocol: 'messages',
      getAccessToken: () => owner?.getSession()?.accessToken, getSession: () => owner?.getSession(),
      getSessionGeneration: () => owner.getSessionGeneration() });
    inner = createSessionOwner({ platformBaseUrl, client, localAcceptanceMode,
      getApiDiagnostic: getMembershipApiDiagnostic,
      onLoginDiagnostic: value => writeMembershipDiagnosticReceipt(hostCtx, value).catch(() => {}),
      archivePriorLogout: value => writeMembershipDiagnosticReceipt(hostCtx, value),
      onConnectionDiagnostic: value => writeMembershipDiagnosticReceipt(hostCtx, value).catch(() => {}),
      onDisplayChanged(revision, notification) {
      for (const listener of hostCtx.events.dispatch('emit', ['membership-session/display-updated'])) {
        try { Promise.resolve(listener(notification ?? { revision })).catch(() => logger.warn('Membership display observer failed.')); }
        catch { logger.warn('Membership display observer failed.'); }
      }
    } });
    owner = Object.freeze({ ...inner, dispose });
    if (!strictLocal) {
      transport = createNativeMembershipExchange(channel);
      sharedExchange = serializeNativeExchange(transport.exchange);
      store = createMembershipOSStore({ exchange: sharedExchange.exchange,
        restoreFence: createMembershipRestoreFence(hostCtx, new URL(platformBaseUrl).origin, selectedHome),
        onRecordUpdated: (key, mutationIdentity) => owner.recordUpdated(key, mutationIdentity) });
      if (channel.destroyed || channel.readableEnded) throw new Error('MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE');
      credentialStore = createCredentialOSStore(hostCtx, sharedExchange.exchange);
      // Capability loss leaves the new service unavailable; no fallback or login-store reuse.
      // Do not hold pre-Include startup on the native probe; the service stays unavailable until it succeeds.
      void credentialStore.initialize().catch(() => { logger.warn('Provider secure storage is unavailable.'); });
    }
    fiber = hostCtx.plugin({ name: 'membership-session', apply(ctx) {
      if (closed) throw new Error('MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE');
      // Detach invalidates synchronously. Its queue is awaited again by dispose()
      // after the tree barrier; awaiting it here could block release on an unanswered read.
      ctx.effect(() => () => { void owner.detach(store).catch(() => {}); });
      ctx.provide('membershipSession', owner);
      if (credentialStore) {
        ctx.provide('credentialSecureStorage', credentialStore.service);
        ctx.effect(() => () => credentialStore.dispose());
      }
      // Failed restore leaves the original owner unavailable; it never falls back to YAML.
      if (!strictLocal) void owner.attach(store).catch(() => { logger.warn('Membership identity restore failed; account remains unavailable.'); });
    } });
    await fiber;
    if (closed) throw new Error('MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE');
    return owner;
  } catch {
    await dispose();
    if (fiber) await fiber.dispose();
    throw new Error('MEMBERSHIP_NATIVE_SESSION_UNAVAILABLE');
  }
}
