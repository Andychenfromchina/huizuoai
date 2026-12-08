/** Host-only membership identity; persistence remains in the native credentials service. */
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const RECORD_KEY = 'membership-session/member';
const emptyDisplay = (status, reason) => Object.freeze({ status, identity: null, availableCny: null, ...(reason ? { reason } : {}) });
const failure = code => Object.assign(new Error(code), { code });
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

// Private Keychain payload only. Public presentation selects metadata explicitly below.
function loginAccounts(record) {
  const accounts = record?.payload?.loginAccounts;
  if (accounts === undefined) return [];
  if (!Array.isArray(accounts) || accounts.length > 16) throw failure('MEMBERSHIP_CREDENTIAL_INVALID');
  const ids = new Set(), members = new Set();
  for (const account of accounts) {
    if (!account || Object.keys(account).sort().join(',') !== 'id,lastUsedAt,memberId,needsPassword,password,phone'
      || !uuid(account.id) || ids.has(account.id) || typeof account.memberId !== 'string' || !account.memberId
      || account.memberId.length > 200 || members.has(account.memberId) || typeof account.phone !== 'string' || !/^1\d{10}$/.test(account.phone)
      || typeof account.password !== 'string' || account.password.length < 1 || account.password.length > 128
      || typeof account.needsPassword !== 'boolean' || typeof account.lastUsedAt !== 'string'
      || !Number.isFinite(Date.parse(account.lastUsedAt))) throw failure('MEMBERSHIP_CREDENTIAL_INVALID');
    ids.add(account.id); members.add(account.memberId);
  }
  return structuredClone(accounts);
}
const retainedAccounts = record => record?.payload?.loginAccounts === undefined ? {} : { loginAccounts: loginAccounts(record) };

export const LOGIN_DIAGNOSTIC_STAGES = Object.freeze(['admission', 'preflight', 'cleanup_read', 'cleanup_write',
  'cleanup_revoke', 'cleanup_finalize', 'cleanup_archive', 'cleanup_fence', 'password', 'identity', 'commit', 'readback', 'restore_read', 'restore_verify']);
export const LOGIN_DIAGNOSTIC_CODES = Object.freeze([
  'MEMBERSHIP_SESSION_UNAVAILABLE', 'MEMBERSHIP_SESSION_CHANGED', 'MEMBERSHIP_CREDENTIALS_UNAVAILABLE',
  'MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED', 'MEMBERSHIP_LOGIN_INPUT_INVALID', 'MEMBERSHIP_LOGIN_DENIED',
  'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID', 'MEMBERSHIP_PASSWORD_SETUP_REQUIRED',
  'MEMBERSHIP_LOGOUT_UNCONFIRMED', 'MEMBERSHIP_LOGIN_CANCELLED', 'MEMBERSHIP_CREDENTIAL_INVALID',
  'MEMBERSHIP_SESSION_EXPIRED', 'MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE', 'MEMBERSHIP_LOGIN_REQUIRED',
  'MEMBERSHIP_RESTORE_UNAVAILABLE', 'MEMBERSHIP_LOGIN_RATE_LIMITED', 'MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE',
  'MEMBERSHIP_API_FAILED', 'MEMBERSHIP_PASSWORD_LOGIN_FAILED', 'MEMBERSHIP_PASSWORD_LOGIN_INPUT_INVALID',
  'MEMBERSHIP_PASSWORD_LOGIN_CONTRACT_INVALID', 'MEMBERSHIP_IDENTITY_INVALID',
  'MEMBER_CREDENTIALS_INVALID', 'MEMBER_PASSWORD_SETUP_REQUIRED', 'MEMBER_ACCOUNT_FROZEN',
  'SERVICE_NOT_READY', 'RATE_LIMITED', 'TOO_MANY_REQUESTS', 'VALIDATION_ERROR',
  'MEMBERSHIP_STORE_INVALID_REQUEST', 'MEMBERSHIP_STORE_CONFLICT', 'MEMBERSHIP_STORE_ACCESS_DENIED',
  'MEMBERSHIP_STORE_SIGNING_REQUIRED', 'MEMBERSHIP_STORE_STORE_CORRUPT', 'MEMBERSHIP_STORE_OS_ERROR',
  'MEMBERSHIP_STORE_WRITE_READBACK_MISMATCH', 'MEMBERSHIP_STORE_LOCK_BUSY', 'MEMBERSHIP_STORE_LOCK_UNAVAILABLE',
  'MEMBERSHIP_STORE_INTERNAL_ERROR', 'MEMBERSHIP_STORE_PROTOCOL', 'MEMBERSHIP_STORE_UNCONFIRMED',
  'MEMBERSHIP_STORE_UNAVAILABLE', 'MEMBERSHIP_STORE_SCOPE', 'MEMBERSHIP_LOGOUT_RECOVERY_UNAVAILABLE',
  'MEMBERSHIP_STORE_RESTORE_FENCE',
]);

/**
 * Create an empty owner before credentials attach. The client is the existing SDK.
 * @param {{platformBaseUrl:string, client:object, localAcceptanceMode?:'strict-local', onDisplayChanged?:(revision:number, notification:object)=>void, onConnectionDiagnostic?:(record:object)=>void|Promise<void>, onLoginDiagnostic?:(record:object)=>void|Promise<void>, archivePriorLogout?:(record:object)=>Promise<void>, getApiDiagnostic?:(error:unknown)=>object|undefined}} options Host-owned dependencies.
 * @returns {object} Host methods and an explicit safe presentation getter.
 */
export function createSessionOwner(options) {
  const { localAcceptanceMode } = options;
  if (localAcceptanceMode !== undefined && localAcceptanceMode !== 'strict-local') throw failure('MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID');
  const { platformBaseUrl, client, onDisplayChanged, onConnectionDiagnostic, onLoginDiagnostic, archivePriorLogout, getApiDiagnostic } = options;
  const url = new URL(platformBaseUrl);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw failure('MEMBERSHIP_PLATFORM_ORIGIN_INVALID');
  const origin = url.origin;
  let credentials, observedRecord, session, expiry = 0, timer, generation = 0, storeVersion = 0;
  let controller, revocationController, closed = false, writing = false, queue = Promise.resolve();
  const identityNonce = randomUUID();
  const identityScope = () => createHash('sha256').update(`${identityNonce}:${generation}:${storeVersion}`).digest('hex');
  let revision = 0, display = Object.freeze({ ...emptyDisplay('unavailable'), schemaVersion: 1, revision,
    notificationVersion: 1, identityScope: identityScope() });
  const reads = new Set();
  let listProxyRequests, listDirectRequests, listMembershipRequests, recoverOriginalUsage, usageReceipts;
  let billingFlight, expiredIdentity, authenticationRecovery;
  const operationNonce = randomUUID(), definiteFailures = new WeakSet();
  let operationSerial = 0, operationSlot, legacyInFlight = false;

  // One operation-local receipt; delivery never participates in the identity queue.
  function outcomeDiagnostic(event) {
    let diagnosticId, sent = false;
    try {
      if (typeof onLoginDiagnostic !== 'function') return () => {};
      diagnosticId = randomUUID();
    } catch { return () => {}; }
    return facts => {
      if (sent) return;
      sent = true;
      try {
        const record = Object.freeze({ schemaVersion: 1, event, diagnosticId,
          observedAt: new Date().toISOString(), ...facts });
        queueMicrotask(() => {
          try { void Promise.resolve(onLoginDiagnostic(record)).catch(() => {}); }
          catch { /* Best effort only, including a synchronous observer failure. */ }
        });
      } catch { /* No diagnostic failure may replace an authentication result. */ }
    };
  }
  function expiryClass(value) {
    try {
      // Stored records are inspected without invoking additional property accessors.
      if (value && typeof value === 'object') {
        const payload = Object.getOwnPropertyDescriptor(value, 'payload')?.value;
        value = payload && Object.getOwnPropertyDescriptor(payload, 'expiresAt')?.value;
      }
      const time = typeof value === 'string' ? Date.parse(value) : NaN;
      return Number.isFinite(time) ? time <= Date.now() ? 'expired' : 'unexpired' : 'unknown';
    } catch { return 'unknown'; }
  }
  function diagnosticCode(error) {
    try {
      const code = Object.getOwnPropertyDescriptor(error ?? {}, 'code')?.value;
      return LOGIN_DIAGNOSTIC_CODES.includes(code) ? code : 'MEMBERSHIP_SESSION_UNAVAILABLE';
    } catch { return 'MEMBERSHIP_SESSION_UNAVAILABLE'; }
  }
  // Record only the first failure before UI sanitization. Never retain the error or operation ref.
  function reportLoginFailure(entry, error, stage = entry?.loginStage ?? 'preflight', event = 'membership.login.first_failure') {
    if (!entry || entry.diagnosticRecorded || typeof onLoginDiagnostic !== 'function'
      || (event === 'membership.login.first_failure' && !['loginPassword', 'loginSaved'].includes(entry.ref?.method))) return;
    entry.diagnosticRecorded = true;
    try {
      const code = Object.getOwnPropertyDescriptor(error ?? {}, 'code')?.value;
      const commit = Object.getOwnPropertyDescriptor(error ?? {}, 'commit')?.value;
      const record = { event, diagnosticId: randomUUID(), observedAt: new Date().toISOString(), stage,
        code: LOGIN_DIAGNOSTIC_CODES.includes(code) ? code : 'MEMBERSHIP_SESSION_UNAVAILABLE' };
      if (['not_attempted', 'unknown'].includes(commit)) record.commit = commit;
      // The SDK WeakMap getter contains only request category and observed response facts.
      const api = getApiDiagnostic?.(error);
      if (api && ['password_login', 'verify_session', 'logout'].includes(api.operation)
        && ['transport', 'http', 'parse'].includes(api.kind) && ['json', 'other', 'unknown'].includes(api.media)) {
        Object.assign(record, { apiOperation: api.operation, apiKind: api.kind, apiMedia: api.media });
        if (Number.isInteger(api.httpStatus) && api.httpStatus >= 100 && api.httpStatus <= 599) record.httpStatus = api.httpStatus;
      }
      void Promise.resolve(onLoginDiagnostic(Object.freeze(record))).catch(() => {});
    } catch { /* Diagnostic failure must never change identity, persistence or retry semantics. */ }
  }
  const operationMethods = ['requestSms', 'login', 'loginPassword', 'loginSaved', 'forgetSavedAccount', 'refresh', 'logout'];
  const operationScope = () => `${operationNonce}:${generation}:${storeVersion}:${operationSerial}`;
  function operationRef(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 4 || Object.keys(value).some(key => !['id', 'scope', 'method', 'expectedMemberId'].includes(key))
      || typeof value.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id)
      || typeof value.scope !== 'string' || !value.scope || value.scope.length > 200 || !operationMethods.includes(value.method)
      || (value.expectedMemberId !== null && (typeof value.expectedMemberId !== 'string' || !value.expectedMemberId || value.expectedMemberId.length > 200))) {
      throw failure('MEMBERSHIP_LOGIN_INPUT_INVALID');
    }
    return Object.freeze({ id: value.id, scope: value.scope, method: value.method, expectedMemberId: value.expectedMemberId });
  }
  const sameRef = (a, b) => a.id === b.id && a.scope === b.scope && a.method === b.method && a.expectedMemberId === b.expectedMemberId;
  function ownsOperation(entry, version = storeVersion) {
    return !!entry && !entry.invalid && !closed && operationSlot === entry && entry.service === credentials
      && entry.generation === generation && entry.version === version && entry.serial === operationSerial;
  }
  function knownFailure(code) {
    const error = failure(code);
    definiteFailures.add(error);
    return error;
  }
  function beginOperationWrite(entry, mutate) {
    if (!entry) return;
    if (ownsOperation(entry)) entry.write = mutate;
    else entry.invalid = true;
  }
  function endOperationWrite(entry, mutate) {
    if (entry?.write === mutate) entry.write = undefined;
  }
  function settleOperation(entry, state, detail) {
    if (!ownsOperation(entry) || (session && expiry <= Date.now())) { entry.state = 'unknown'; return; }
    entry.state = state;
    entry.memberId = session?.memberId ?? null;
    entry.expiresAt = Math.min(Date.now() + 10 * 60_000, session ? expiry : Infinity,
      detail.value?.kind === 'sms' ? Date.parse(detail.value.expiresAt) : Infinity);
    entry.outcome = Object.freeze({ ref: entry.ref, state, settledScope: operationScope(), ...detail });
  }
  /** One recent receipt, not a replay cache; only an acknowledged completed logout can admit fresh password auth. */
  async function trackOperation(ref, method, expectedMemberId, execute, acknowledgeUnconfirmedLogout = false) {
    const rejectAdmission = error => {
      reportLoginFailure({ ref: { method } }, error, 'admission');
      throw error;
    };
    const recoverLogout = acknowledgeUnconfirmedLogout && ref !== undefined && ['loginPassword', 'loginSaved'].includes(method)
      && expectedMemberId === null && priorLogoutRecoveryAvailable();
    if (legacyInFlight || operationSlot?.state === 'pending' || (operationSlot?.state === 'unknown' && !recoverLogout)) {
      rejectAdmission(failure('MEMBERSHIP_SESSION_CHANGED'));
    }
    if (ref === undefined) {
      operationSlot = undefined;
      operationSerial += 1;
      legacyInFlight = true;
      try { return await execute(); }
      finally { legacyInFlight = false; }
    }
    let captured;
    try { captured = operationRef(ref); }
    catch (error) { rejectAdmission(error); }
    if (closed || captured.method !== method || captured.expectedMemberId !== expectedMemberId
      || captured.scope !== operationScope() || captured.expectedMemberId !== (session?.memberId ?? null)
      || (session && expiry <= Date.now()) || (operationSlot && captured.id === operationSlot.ref.id)) {
      rejectAdmission(failure('MEMBERSHIP_SESSION_CHANGED'));
    }
    const entry = { ref: captured, state: 'pending', service: credentials, generation, version: storeVersion, serial: ++operationSerial };
    operationSlot = entry;
    try {
      const result = await execute(entry);
      if (['logout', 'forgetSavedAccount'].includes(method) && result?.remote === 'unconfirmed') entry.state = 'unknown';
      else {
        const value = Object.freeze(method === 'requestSms' ? { kind: 'sms', sent: true, expiresAt: result.expiresAt }
          : method === 'logout' ? { kind: 'logout', local: 'signed_out', remote: result.remote } : { kind: 'none' });
        settleOperation(entry, 'succeeded', { value });
      }
      return result;
    } catch (error) {
      reportLoginFailure(entry, error);
      if (definiteFailures.has(error)) settleOperation(entry, 'failed', { reason: error.code });
      else entry.state = 'unknown';
      throw error;
    }
  }
  /** Pure memory read: never calls current(), display, the identity queue or storage. */
  function getOperation(ref) {
    const captured = operationRef(ref), entry = operationSlot;
    const unknown = Object.freeze({ ref: captured, state: 'unknown' });
    if (!entry || !sameRef(captured, entry.ref) || !ownsOperation(entry) || (session && expiry <= Date.now())) return unknown;
    if (entry.state === 'pending' || entry.state === 'unknown') {
      return Object.freeze({ ref: entry.ref, state: entry.state,
        ...(entry.state === 'unknown' && entry.commitStarted ? { unconfirmedStage: 'credential_commit' }
          : entry.state === 'unknown' && entry.passwordTransportFailed ? { unconfirmedStage: 'password_transport' } : {}) });
    }
    if (entry.memberId !== (session?.memberId ?? null) || Date.now() >= entry.expiresAt) return unknown;
    return entry.outcome;
  }

  /** Control the existing login slot; acceptance is not a terminal receipt. */
  function cancelOperation(ref) {
    const captured = operationRef(ref), outcome = getOperation(captured), entry = operationSlot;
    const result = (decision, reason) => Object.freeze({ ref: captured, decision, ...(reason ? { reason } : {}) });
    if (outcome.state === 'unknown') return result('unknown');
    if (outcome.state !== 'pending') return result('settled');
    if (!['login', 'loginPassword', 'loginSaved'].includes(entry.ref.method)) return result('not_cancellable', 'method_not_supported');
    if (entry.cancelRequested) return result('requested');
    if (!entry.cleanupConfirmed) return result('not_cancellable', 'cleanup_pending');
    if (entry.commitStarted) return result('not_cancellable', 'commit_started');
    // Seal both persistence and publication before synchronous abort listeners can run.
    entry.cancelRequested = true;
    entry.controller?.abort();
    return result(getOperation(captured).state === 'unknown' ? 'unknown' : 'requested');
  }
  function checkLoginOperation(entry) {
    if (!entry) return;
    if (!ownsOperation(entry)) throw failure('MEMBERSHIP_SESSION_CHANGED');
    if (entry.cancelRequested && entry.cleanupConfirmed && !entry.commitStarted) {
      throw knownFailure('MEMBERSHIP_LOGIN_CANCELLED');
    }
  }

  function setDisplay(next) {
    display = Object.freeze({ ...next, schemaVersion: 1, revision: ++revision,
      notificationVersion: 1, identityScope: identityScope() });
    // Use this exact snapshot: calling current()/getDisplay() here can expire and re-enter.
    const notification = Object.freeze({ revision: display.revision, notificationVersion: 1,
      identityScope: display.identityScope, status: display.status });
    try { onDisplayChanged?.(notification.revision, notification); }
    catch { /* A presentation subscriber cannot change the identity operation's outcome. */ }
  }

  function invalidate(status, reason) {
    // Only a locally observed expiry of this verified member permits automatic
    // saved-account authentication. Logout, attach and every other invalidation clear it.
    const expired = reason === 'session_expired' && session
      ? {memberId:session.memberId,token:session.accessToken,service:credentials,version:storeVersion} : undefined;
    generation += 1;
    expiredIdentity = expired ? {...expired,generation} : undefined;
    for (const read of reads) read.abort();
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
    session = undefined;
    expiry = 0;
    setDisplay(emptyDisplay(status, reason));
  }
  function invalidateForOperation(status, entry, reason) {
    const owned = ownsOperation(entry), nextGeneration = generation + 1;
    invalidate(status, reason);
    if (owned) {
      // A synchronous display subscriber can supersede us during invalidate().
      if (generation === nextGeneration) entry.generation = nextGeneration;
      else entry.invalid = true;
    }
  }
  function current() {
    if (session && expiry <= Date.now()) invalidate('signed_out', 'session_expired');
    return session;
  }
  function ensureAuthenticated() {
    if (closed || localAcceptanceMode === 'strict-local') return Promise.reject(failure('MEMBERSHIP_LOGIN_REQUIRED'));
    if (current() && display.status === 'authenticated') return Promise.resolve();
    const prior = authenticationRecovery;
    if (prior && (prior.entry ? ownsOperation(prior.entry) && prior.entry.state === 'pending'
      : expiredIdentity === prior.expired && prior.expired.generation === generation)) return prior.promise;
    const expired = expiredIdentity;
    if (!expired || expired.service !== credentials || expired.version !== storeVersion || expired.generation !== generation
      || observedRecord?.payload?.accessToken !== expired.token || signedOut(observedRecord))
      return Promise.reject(failure('MEMBERSHIP_LOGIN_REQUIRED'));
    const account = loginAccounts(observedRecord).find(value => value.memberId === expired.memberId && !value.needsPassword);
    if (!account) return Promise.reject(failure('MEMBERSHIP_LOGIN_REQUIRED'));
    const flight = {expired};
    authenticationRecovery = flight;
    flight.promise = Promise.resolve().then(() => {
      if (expiredIdentity !== expired || credentials !== expired.service || generation !== expired.generation || storeVersion !== expired.version)
        throw failure('MEMBERSHIP_SESSION_CHANGED');
      const ref = {id:randomUUID(),scope:operationScope(),method:'loginSaved',expectedMemberId:null};
      return trackOperation(ref,'loginSaved',null,entry => {
        flight.entry = entry;
        return loginMember(account.phone,account.password,null,true,entry,false,true,account);
      });
    }).then(() => {
      if (closed || credentials !== expired.service || session?.memberId !== expired.memberId || display.status !== 'authenticated')
        throw failure('MEMBERSHIP_SESSION_CHANGED');
    }).finally(() => { if (authenticationRecovery === flight) authenticationRecovery = undefined; });
    return flight.promise;
  }
  function check(expectedMemberId, entry) {
    const reject = entry ? knownFailure : failure;
    if (localAcceptanceMode === 'strict-local') throw reject('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
    if (closed || !credentials) throw reject('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
    if (expectedMemberId !== (current()?.memberId ?? null)) throw reject('MEMBERSHIP_SESSION_CHANGED');
  }
  function enqueue(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => { /* Caller receives a sanitized error; later operations must still run. */ });
    return result;
  }
  function active(ticket, service) {
    if (closed || ticket !== generation || service !== credentials) throw failure('MEMBERSHIP_SESSION_CHANGED');
  }
  function tokenFrom(record) {
    const payload = record?.kind === 'grant' && record.payload;
    if (!payload || payload.origin !== origin || typeof payload.accessToken !== 'string' || !payload.accessToken || /\s/.test(payload.accessToken)) {
      throw failure('MEMBERSHIP_CREDENTIAL_INVALID');
    }
    return payload.accessToken;
  }
  async function verify(token, ticket, service, expectedIdentity, entry) {
    active(ticket, service);
    const version = storeVersion;
    controller = new AbortController();
    const verifying = controller;
    if (entry) entry.controller = verifying;
    let data;
    try { data = await client.verifySession(token, { signal: verifying.signal }); }
    finally { if (entry?.controller === verifying) entry.controller = undefined; }
    active(ticket, service);
    if (version !== storeVersion || (expectedIdentity && data.user.id !== expectedIdentity)
      || !Number.isFinite(Date.parse(data.session.expiresAt))
      || Date.parse(data.session.expiresAt) <= Date.now()) throw failure('MEMBERSHIP_SESSION_CHANGED');
    if (data.account.canLogin !== true) throw failure('MEMBERSHIP_LOGIN_DENIED');
    return data;
  }
  function publish(data, token, ticket, service, expiresAt) {
    active(ticket, service);
    expiry = Math.min(Date.parse(data.session.expiresAt), expiresAt === undefined ? Infinity : Date.parse(expiresAt));
    if (!Number.isFinite(expiry) || expiry <= Date.now()) throw failure('MEMBERSHIP_SESSION_EXPIRED');
    session = Object.freeze({ memberId: data.user.id, accessToken: token });
    // Explicit field selection: never pass SDK account/wallet or raw phone objects to React.
    setDisplay({ status: 'authenticated', ...(service.storageKind === 'memory-session' ? { sessionPersistence: 'temporary' } : {}),
      identity: Object.freeze({ memberId: data.user.id, maskedPhone: /^1\d{10}$/.test(data.user.phone) ? `${data.user.phone.slice(0, 3)}****${data.user.phone.slice(-4)}` : '****' }),
      availableCny: data.wallet.availableCny,
      account: accountDisplay(data) });
    function expire(checkWallet = false) {
      if (ticket !== generation || closed) return;
      if (expiry <= Date.now()) invalidate('signed_out', 'session_expired');
      else {
        if (checkWallet) refreshWalletInBackground();
        const interval = localAcceptanceMode === 'strict-local' ? 2147483647 : 60_000;
        timer = setTimeout(() => expire(true), Math.min(expiry - Date.now(), interval));
        timer.unref?.();
      }
    }
    expire();
  }
  function accountDisplay(data) {
    return Object.freeze({ effectiveStatus: data.account.effectiveStatus, canTopup: data.account.canTopup,
      canLogin: data.account.canLogin, reservedCny: data.wallet.reservedCny,
      accessCode: data.access.code, nextAction: data.access.nextAction, topupReason: data.access.topupReason });
  }
  /** Same-account billing reads never restore credentials or replace the captured session. */
  function billingStateChanged(event) {
    if (!event || event.memberId !== current()?.memberId || event.generation !== generation
      || !uuid(event.requestId) || !['usage_pending', 'settled'].includes(event.phase)) return;
    return refreshBilling(true);
  }
  function refreshWalletInBackground() {
    // Revocation or a failed Keychain write already updates the owner display.
    void refreshBilling(false)?.catch(() => {});
  }
  function refreshBilling(usageChanged) {
    const captured = current(), ticket = generation, version = storeVersion, service = credentials;
    if (localAcceptanceMode === 'strict-local' || closed || !service || !captured || display.status !== 'authenticated') return;
    if (billingFlight?.session === captured && billingFlight.generation === ticket) {
      if (usageChanged) { billingFlight.serial++; billingFlight.usageChanged = true; }
      return billingFlight.promise;
    }
    const flight = { session: captured, generation: ticket, serial: 1, usageChanged };
    billingFlight = flight;
    const unchanged = () => !closed && billingFlight === flight && session === captured
      && credentials === service && generation === ticket && storeVersion === version && expiry > Date.now()
      && display.status === 'authenticated';
    flight.promise = Promise.resolve().then(async () => {
      while (unchanged()) {
        const serial = flight.serial, read = new AbortController();
        const deadline = setTimeout(() => read.abort(), 10_000);
        reads.add(read);
        if (flight.usageChanged) setDisplay({ ...display, billingRefreshStatus: 'refreshing' });
        try {
          if (!unchanged()) return;
          read.signal.throwIfAborted();
          const aborted = new Promise((_, reject) => read.signal.addEventListener('abort',
            () => reject(failure('MEMBERSHIP_READ_ABORTED')), { once: true }));
          const verification = (async () => client.verifySession(captured.accessToken, { signal: read.signal }))();
          const data = await Promise.race([verification, aborted]);
          if (!unchanged()) return;
          // A later committed usage invalidates this read even if its response arrives last.
          if (serial !== flight.serial) continue;
          if (data.user.id !== captured.memberId || data.account.canLogin !== true
            || !Number.isFinite(Date.parse(data.session.expiresAt))
            || Date.parse(data.session.expiresAt) <= Date.now()) throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
          const account = accountDisplay(data);
          if (flight.usageChanged || display.billingRefreshStatus === 'failed'
            || data.wallet.availableCny !== display.availableCny || !isDeepStrictEqual(account, display.account)) {
            setDisplay({ ...display, availableCny: data.wallet.availableCny, account, billingRefreshStatus: 'ready' });
          }
        } catch (error) {
          if (!unchanged()) return;
          // Only this supported GET /v1/me rejection retires the still-current grant.
          if (error?.status === 401 && error?.code === 'MEMBERSHIP_LOGIN_REQUIRED') {
            await retireCapturedGrant(captured, ticket, version, service);
            return;
          }
          if (serial !== flight.serial) continue;
          if (display.billingRefreshStatus !== 'failed') setDisplay({ ...display, billingRefreshStatus: 'failed' });
        } finally { clearTimeout(deadline); reads.delete(read); }
        if (serial === flight.serial) return;
      }
    }).finally(() => { if (billingFlight === flight) billingFlight = undefined; });
    return flight.promise;
  }
  function run(status, operation, entry) {
    const service = credentials;
    invalidateForOperation(status, entry);
    const ticket = generation;
    return enqueue(async () => {
      try { active(ticket, service); return await operation(ticket, service); }
      catch (error) {
        reportLoginFailure(entry, error);
        const cancelled = error?.code === 'MEMBERSHIP_LOGIN_CANCELLED' && definiteFailures.has(error)
          && ownsOperation(entry) && entry.cleanupConfirmed && !entry.commitStarted;
        const priorLogoutUnconfirmed = error?.code === 'MEMBERSHIP_LOGOUT_UNCONFIRMED' && definiteFailures.has(error)
          && ownsOperation(entry) && ['loginPassword', 'loginSaved'].includes(entry.ref.method) && entry.loginStage === 'cleanup_read'
          && !entry.cleanupConfirmed && !entry.commitStarted;
        const priorLogoutStillPending = definiteFailures.has(error) && ownsOperation(entry) && entry.cleanupConfirmed
          && !entry.commitStarted && signedOut(observedRecord)
          && !['revoked', 'not_requested'].includes(observedRecord.payload.revocation);
        const signedOutFailure = cancelled || priorLogoutUnconfirmed || priorLogoutStillPending;
        if (ticket === generation) invalidateForOperation(signedOutFailure ? 'signed_out' : 'error', entry,
          signedOutFailure ? 'login_required' : error?.code === 'MEMBERSHIP_RESTORE_UNAVAILABLE' ? 'restore_unavailable' : undefined);
        // Do not expose a provider error body or native credential path to the UI.
        const safe = ['MEMBERSHIP_SESSION_CHANGED', 'MEMBERSHIP_LOGIN_DENIED',
          'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID', 'MEMBERSHIP_PASSWORD_SETUP_REQUIRED', 'MEMBERSHIP_LOGOUT_UNCONFIRMED',
          'MEMBERSHIP_SESSION_EXPIRED', 'MEMBERSHIP_CREDENTIAL_INVALID', 'MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE',
          'MEMBERSHIP_LOGIN_CANCELLED', 'MEMBERSHIP_RESTORE_UNAVAILABLE', 'MEMBERSHIP_LOGIN_RATE_LIMITED',
          'MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE'];
        const reject = definiteFailures.has(error) ? knownFailure : failure;
        throw reject(safe.includes(error?.code) ? error.code : 'MEMBERSHIP_SESSION_UNAVAILABLE');
      }
    });
  }
  function signedOut(record) {
    return record?.kind === 'grant' && record.payload?.origin === origin
      && record.payload.signedOut === true && typeof record.payload.operationId === 'string'
      && !('accessToken' in record.payload);
  }
  async function replaceCredential(ticket, service, expected, next, expectedVersion, entry) {
    active(ticket, service);
    let mutated = false;
    const mutate = async currentRecord => {
      if (entry && mutated) { entry.invalid = true; throw failure('MEMBERSHIP_SESSION_CHANGED'); }
      mutated = true;
      // The provider must preserve atomic compare-and-swap across processes.
      active(ticket, service);
      if (expectedVersion !== undefined && expectedVersion !== storeVersion) throw failure('MEMBERSHIP_SESSION_CHANGED');
      if (!isDeepStrictEqual(currentRecord, expected)) throw failure('MEMBERSHIP_SESSION_CHANGED');
      return next;
    };
    beginOperationWrite(entry, mutate);
    writing = true;
    try {
      await service.modifyRecord(RECORD_KEY, mutate);
      // Retain our committed snapshot even if a later same-owner operation superseded us.
      if (service === credentials) observedRecord = structuredClone(next);
    } finally { writing = false; endOperationWrite(entry, mutate); }
  }
  function priorLogoutRecoveryAvailable() {
    const completedLogout = operationSlot?.state === 'unknown' && ['logout', 'forgetSavedAccount'].includes(operationSlot.ref.method)
      && ownsOperation(operationSlot) && operationSlot.completedLogoutMarker !== undefined
      && isDeepStrictEqual(operationSlot.completedLogoutMarker, observedRecord);
    return !closed && !!credentials && display.status === 'signed_out' && !session && !legacyInFlight && !controller && !revocationController
      && operationSlot?.state !== 'pending' && (operationSlot?.state !== 'unknown' || completedLogout) && signedOut(observedRecord)
      && !['revoked', 'not_requested'].includes(observedRecord.payload.revocation);
  }
  async function removeCredential(ticket, service, entry, acknowledgeUnconfirmedLogout = false, manualSnapshot) {
    const expected = structuredClone(observedRecord);
    if (entry) entry.loginStage = 'cleanup_read';
    const previous = manualSnapshot ? structuredClone(manualSnapshot.record) : await service.readRecord(RECORD_KEY);
    active(ticket, service);
    if (!isDeepStrictEqual(previous, expected)) throw failure('MEMBERSHIP_SESSION_CHANGED');
    if (signedOut(previous)) {
      // Legacy markers have no remote outcome; do not turn missing evidence into an ACK.
      const remote = ['revoked', 'not_requested'].includes(previous.payload.revocation)
        ? previous.payload.revocation : 'unconfirmed';
      if (remote === 'unconfirmed' && acknowledgeUnconfirmedLogout) {
        checkLoginOperation(entry);
        const version = storeVersion;
        if (entry) entry.loginStage = 'cleanup_archive';
        if (typeof archivePriorLogout !== 'function') throw failure('MEMBERSHIP_LOGOUT_RECOVERY_UNAVAILABLE');
        const revocation = previous.payload.revocation;
        await archivePriorLogout(Object.freeze({
          event: 'membership.login.prior_logout_unconfirmed_acknowledged', diagnosticId: randomUUID(),
          observedAt: new Date().toISOString(), operationId: entry.ref.id,
          priorMarkerSha256: createHash('sha256').update(JSON.stringify(previous)).digest('hex'),
          priorRevocation: ['pending', 'unconfirmed'].includes(revocation) ? revocation
            : revocation === undefined ? 'legacy_missing' : 'invalid',
          remoteOutcome: 'unconfirmed', action: 'begin_new_password_authentication',
        }));
        active(ticket, service);
        checkLoginOperation(entry);
        if (version !== storeVersion) throw failure('MEMBERSHIP_SESSION_CHANGED');
        // Confirm this exact marker under the existing native CAS lock without rewriting its history.
        entry.loginStage = 'cleanup_fence';
        await replaceCredential(ticket, service, previous, previous, version, entry);
        active(ticket, service);
        checkLoginOperation(entry);
        return { remote, tombstone: previous, recoveryAcknowledged: true };
      }
      return { remote, tombstone: previous, existingUnconfirmed: remote === 'unconfirmed' };
    }
    let token;
    if (previous) token = tokenFrom(previous);
    // modifyRecord(undefined) is a no-op and native deleteRecord has no CAS seam.
    // A token-free tombstone revokes only this snapshot under the same native lock.
    const tombstone = { kind: 'grant', payload: { ...retainedAccounts(previous), origin, signedOut: true, operationId: randomUUID(),
      revocation: token ? 'pending' : 'not_requested' } };
    if (entry) entry.loginStage = 'cleanup_write';
    await replaceCredential(ticket, service, expected, tombstone, undefined, entry);
    if (!token) return { remote: 'not_requested', tombstone };
    // A committed local clear still owes this captured bearer a revocation, even
    // when another same-owner UI action superseded its display generation.
    if (closed || service !== credentials) throw failure('MEMBERSHIP_SESSION_CHANGED');
    revocationController = new AbortController();
    let remote = 'unconfirmed';
    try {
      if (entry) entry.loginStage = 'cleanup_revoke';
      await client.logoutSession(token, { signal: revocationController.signal });
      remote = 'revoked';
    } catch (error) {
      reportLoginFailure(entry, error);
      /* Keep the committed marker pending until its unknown outcome is recorded. */
    }
    finally { revocationController = undefined; }
    const completed = { kind: 'grant', payload: { ...tombstone.payload, revocation: remote } };
    // This identity queue still owns the old revocation after a UI generation changes.
    // Only this exact operation marker may be updated; never overwrite a newer grant.
    const notificationVersion = storeVersion;
    let mutated = false;
    const mutate = async currentRecord => {
      if (entry && mutated) { entry.invalid = true; throw failure('MEMBERSHIP_SESSION_CHANGED'); }
      mutated = true;
      if (closed || service !== credentials || !isDeepStrictEqual(currentRecord, tombstone)) {
        throw failure('MEMBERSHIP_SESSION_CHANGED');
      }
      return completed;
    };
    beginOperationWrite(entry, mutate);
    writing = true;
    try {
      if (entry) entry.loginStage = 'cleanup_finalize';
      await service.modifyRecord(RECORD_KEY, mutate);
      if (service === credentials) observedRecord = structuredClone(completed);
      return { remote, tombstone: completed };
    } catch (error) { reportLoginFailure(entry, error); return { remote: 'unconfirmed', tombstone }; }
    finally {
      writing = false;
      endOperationWrite(entry, mutate);
      // A notification while CAS waits may belong to another writer, not our ACK.
      // Reconcile it once; an unchanged own write must not supersede the next UI action.
      if (!closed && service === credentials && storeVersion !== notificationVersion) {
        const readGeneration = generation, readVersion = storeVersion;
        try {
          const stored = await service.readRecord(RECORD_KEY);
          if (!closed && service === credentials && generation === readGeneration && storeVersion === readVersion
            && !isDeepStrictEqual(stored, observedRecord)) {
            void restore().catch(() => { /* The owner already reports restore failure safely. */ });
          }
        } catch (error) {
          reportLoginFailure(entry, error);
          if (!closed && service === credentials && generation === readGeneration && storeVersion === readVersion) invalidate('error');
        }
      }
    }
  }
  function restore(expectedIdentity, entry, expectedRecord) {
    if (closed || !credentials) return Promise.reject(failure('MEMBERSHIP_CREDENTIALS_UNAVAILABLE'));
    const report = outcomeDiagnostic('membership.restore.result');
    const restoreDiagnostic = {};
    const facts = { read: 'not_started', expiry: 'unknown', verify: 'not_attempted', outcome: 'superseded' };
    const result = run('verifying', async (ticket, service) => {
      try {
        const version = storeVersion;
        let record;
        try { record = await service.readRecord(RECORD_KEY); }
        catch (error) {
          facts.read = 'failed';
          reportLoginFailure(restoreDiagnostic, error, 'restore_read', 'membership.restore.first_failure');
          throw error;
        }
        facts.read = 'unclassified';
        active(ticket, service);
        if (version !== storeVersion || (expectedRecord && !isDeepStrictEqual(record, expectedRecord))) {
          throw expectedRecord ? knownFailure('MEMBERSHIP_SESSION_CHANGED') : failure('MEMBERSHIP_SESSION_CHANGED');
        }
        observedRecord = structuredClone(record);
        if (!record || signedOut(record)) {
          facts.read = !record ? 'missing' : 'signed_out';
          setDisplay(emptyDisplay('signed_out', 'login_required'));
          facts.outcome = !closed && ticket === generation && service === credentials ? 'signed_out' : 'superseded';
          return;
        }
        facts.read = 'grant';
        facts.expiry = expiryClass(record);
        const token = tokenFrom(record);
        if (facts.expiry === 'expired') {
          setDisplay(emptyDisplay('signed_out', 'session_expired'));
          facts.outcome = !closed && ticket === generation && service === credentials ? 'signed_out' : 'superseded';
          return;
        }
        let data;
        try { data = await verify(token, ticket, service, expectedIdentity); facts.verify = 'accepted'; }
        catch (error) {
          facts.verify = 'failed';
          active(ticket, service);
          if (version !== storeVersion) throw failure('MEMBERSHIP_SESSION_CHANGED');
          const api = getApiDiagnostic?.(error);
          if (api?.operation === 'verify_session' && (api.kind === 'transport'
            || (api.kind === 'http' && (api.httpStatus === 429 || (api.httpStatus ?? 0) >= 500)))) {
            reportLoginFailure(restoreDiagnostic, error, 'restore_verify', 'membership.restore.first_failure');
            throw knownFailure('MEMBERSHIP_RESTORE_UNAVAILABLE');
          }
          // Only this GET /v1/me authentication rejection retires the restored grant.
          if (error?.status !== 401 || error?.code !== 'MEMBERSHIP_LOGIN_REQUIRED') throw error;
          facts.verify = 'auth_rejected';
          const tombstone = { kind: 'grant', payload: {
            ...retainedAccounts(record), origin, signedOut: true, operationId: randomUUID(), revocation: 'not_requested', reason: 'server_rejected',
          } };
          // restore already owns the identity queue; do not enqueue and await itself.
          await replaceCredential(ticket, service, record, tombstone, version, entry);
          active(ticket, service);
          const clearedVersion = storeVersion;
          const stored = await service.readRecord(RECORD_KEY);
          active(ticket, service);
          if (clearedVersion !== storeVersion || !isDeepStrictEqual(stored, tombstone)) {
            throw failure('MEMBERSHIP_SESSION_CHANGED');
          }
          const terminalGeneration = generation + 1;
          invalidateForOperation('signed_out', entry, 'login_required');
          facts.outcome = !closed && generation === terminalGeneration && service === credentials ? 'signed_out' : 'superseded';
          return;
        }
        publish(data, token, ticket, service, record.payload.expiresAt);
        facts.outcome = !closed && ticket === generation && service === credentials ? 'authenticated' : 'superseded';
      } catch (error) {
        facts.outcome = closed || ticket !== generation || service !== credentials ? 'superseded' : 'failed';
        facts.code = diagnosticCode(error);
        throw error;
      }
    }, entry);
    // Observe the original Promise without replacing it, awaiting disk, or retaining an error.
    void result.then(() => report(facts), error => {
      if (!facts.code) facts.code = diagnosticCode(error);
      report(facts);
    }).catch(() => {});
    return result;
  }

  function loginMember(phone, secret, expectedMemberId, passwordLogin, entry, acknowledgeUnconfirmedLogout = false, rememberPassword = false, savedAccount) {
    check(expectedMemberId, entry);
    const reject = entry ? knownFailure : failure;
    if (typeof phone !== 'string' || !/^1\d{10}$/.test(phone) || typeof secret !== 'string'
      || (passwordLogin ? secret.length < 1 || secret.length > 128 : !/^\d{6}$/.test(secret))) {
      throw reject('MEMBERSHIP_LOGIN_INPUT_INVALID');
    }
    if (passwordLogin && (typeof client.passwordLogin !== 'function' || credentials.storageKind !== 'macos-keychain'
      && !(credentials.storageKind === 'memory-session' && typeof credentials.beginManualLogin === 'function'))) {
      throw reject('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE');
    }
    const reportConfirmed = passwordLogin ? outcomeDiagnostic('membership.login.persistence_confirmed') : undefined;
    return run('verifying', async (ticket, service) => {
      try {
        let manualSnapshot;
        if (typeof service.beginManualLogin === 'function') {
          const version = storeVersion, record = await service.beginManualLogin();
          active(ticket, service); checkLoginOperation(entry);
          if (version !== storeVersion) throw failure('MEMBERSHIP_SESSION_CHANGED');
          observedRecord = structuredClone(record);
          manualSnapshot = { record };
        }
        // A failed switch must not restore the previous member at the next launch.
        let { remote, tombstone, recoveryAcknowledged, existingUnconfirmed } =
          await removeCredential(ticket, service, entry, acknowledgeUnconfirmedLogout, manualSnapshot);
        active(ticket, service);
        checkLoginOperation(entry);
        if (remote === 'unconfirmed' && !recoveryAcknowledged) {
          // Only this already-read, token-free marker proves this new password request never started.
          throw (passwordLogin && existingUnconfirmed && entry ? knownFailure : failure)('MEMBERSHIP_LOGOUT_UNCONFIRMED');
        }
        checkLoginOperation(entry);
        if (entry) entry.cleanupConfirmed = true;
        controller = new AbortController();
        const loggingIn = controller;
        if (entry) entry.controller = loggingIn;
        let login;
        try {
          if (entry) entry.loginStage = 'password';
          login = await (passwordLogin ? client.passwordLogin(phone, secret, { signal: loggingIn.signal })
            : client.verifySms(phone, secret, { signal: loggingIn.signal }));
        } catch (error) {
          reportLoginFailure(entry, error);
          active(ticket, service);
          checkLoginOperation(entry);
          if (!passwordLogin) throw error;
          const api = getApiDiagnostic?.(error);
          if (entry && api?.operation === 'password_login' && api.kind === 'transport') entry.passwordTransportFailed = true;
          if (api?.operation === 'password_login' && api.kind === 'http' && api.httpStatus === 429) {
            throw knownFailure('MEMBERSHIP_LOGIN_RATE_LIMITED');
          }
          if (['MEMBER_CREDENTIALS_INVALID', 'MEMBER_PASSWORD_SETUP_REQUIRED', 'MEMBER_ACCOUNT_FROZEN'].includes(error?.code)) {
            const denied = (error.status === 401 && ['MEMBER_CREDENTIALS_INVALID', 'MEMBER_PASSWORD_SETUP_REQUIRED'].includes(error.code))
              || (error.status === 403 && error.code === 'MEMBER_ACCOUNT_FROZEN');
            const reason = error.code === 'MEMBER_CREDENTIALS_INVALID' ? 'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID'
              : error.code === 'MEMBER_PASSWORD_SETUP_REQUIRED' ? 'MEMBERSHIP_PASSWORD_SETUP_REQUIRED' : 'MEMBERSHIP_LOGIN_DENIED';
            if (denied && error.code !== 'MEMBER_ACCOUNT_FROZEN' && savedAccount) {
              const accounts = loginAccounts(tombstone);
              const selected = accounts.find(account => account.id === savedAccount.id);
              if (!selected || !isDeepStrictEqual(selected, savedAccount)) throw failure('MEMBERSHIP_SESSION_CHANGED');
              selected.needsPassword = true;
              const marked = { ...tombstone, payload: { ...tombstone.payload, loginAccounts: accounts } };
              await replaceCredential(ticket, service, tombstone, marked, undefined, entry);
              tombstone = marked;
            }
            throw (denied ? knownFailure : failure)(reason);
          }
          throw failure('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE');
        } finally {
          if (entry?.controller === loggingIn) entry.controller = undefined;
        }
        active(ticket, service);
        checkLoginOperation(entry);
        const expiresAt = passwordLogin ? login.expiresAt : undefined;
        if (passwordLogin && (login.tokenType !== 'Bearer' || typeof login.user?.id !== 'string' || !login.user.id
          || login.user.phone !== phone || login.user.role !== 'member'
          || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())) {
          throw failure('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE');
        }
        const token = tokenFrom({ kind: 'grant', payload: { origin, accessToken: passwordLogin ? login.accessToken : login.token } });
        if (entry) entry.loginStage = 'identity';
        // The password request has answered and nothing is committed locally. A transport interruption of the
        // identity read is repeated with the same token, never the password request. An identity read that still
        // cannot answer means this password login did not happen here: a definite failure the form can retry from,
        // not an unknown outcome.
        let data;
        for (let attempt = 1; data === undefined; attempt++) {
          try { data = await verify(token, ticket, service, login.user?.id, entry); }
          catch (error) {
            reportLoginFailure(entry, error);
            const api = getApiDiagnostic?.(error);
            if (api?.operation !== 'verify_session' || !passwordLogin) throw error;
            active(ticket, service);
            checkLoginOperation(entry);
            if (api.kind !== 'transport' || attempt === 3) throw knownFailure('MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE');
            await new Promise(resolve => setTimeout(resolve, 250 * attempt));
            active(ticket, service);
            checkLoginOperation(entry);
          }
        }
        checkLoginOperation(entry);
        if (data.user.phone !== phone) throw failure('MEMBERSHIP_LOGIN_DENIED');
        if (savedAccount && data.user.id !== savedAccount.memberId) throw failure('MEMBERSHIP_SESSION_CHANGED');
        if (expiresAt !== undefined && Date.parse(expiresAt) <= Date.now()) throw failure('MEMBERSHIP_SESSION_EXPIRED');
        // Conservative boundary: the provider's internal read/CAS has no cancellation seam.
        checkLoginOperation(entry);
        if (entry) entry.commitStarted = true;
        if (entry) entry.loginStage = 'commit';
        const accounts = loginAccounts(tombstone);
        let saved = false;
        if (passwordLogin && rememberPassword && service.storageKind === 'macos-keychain') {
          const index = accounts.findIndex(account => account.memberId === data.user.id);
          if (index >= 0 || accounts.length < 16) {
            const account = { id: index >= 0 ? accounts[index].id : randomUUID(), memberId: data.user.id,
              phone, password: secret, lastUsedAt: new Date().toISOString(), needsPassword: false };
            if (index >= 0) accounts[index] = account; else accounts.push(account);
            saved = true;
          }
        }
        secret = undefined;
        let next = { kind: 'grant', payload: { origin, accessToken: token, ...(expiresAt === undefined ? {} : { expiresAt }),
          ...(accounts.length || tombstone.payload.loginAccounts !== undefined ? { loginAccounts: accounts } : {}) } };
        await replaceCredential(ticket, service, tombstone, next, undefined, entry);
        active(ticket, service);
        if (saved && service.storageKind !== 'macos-keychain') {
          // Native denial may arrive only at CAS. Do not present a RAM-only password as saved.
          const { loginAccounts: unused, ...payload } = next.payload;
          const temporary = { kind: 'grant', payload: { ...payload, ...retainedAccounts(tombstone) } };
          await replaceCredential(ticket, service, next, temporary, undefined, entry);
          next = temporary; saved = false;
        }
        const version = storeVersion;
        if (entry) entry.loginStage = 'readback';
        const stored = await service.readRecord(RECORD_KEY);
        active(ticket, service);
        if (version !== storeVersion || !isDeepStrictEqual(stored, next)) {
          throw failure('MEMBERSHIP_SESSION_CHANGED');
        }
        // This confirms only the completed CAS/readback, not future restoration or disk flush.
        if (service.storageKind === 'macos-keychain') reportConfirmed?.({ outcome: 'readback_confirmed', expiry: expiryClass(expiresAt) });
        publish(data, token, ticket, service, expiresAt);
        if (rememberPassword) setDisplay({ ...display, passwordStorageStatus: saved ? 'saved' : 'not_saved' });
      } catch (error) {
        reportLoginFailure(entry, error);
        if (entry?.cancelRequested) checkLoginOperation(entry);
        throw error;
      } finally { secret = undefined; }
    }, entry);
  }

  /** Retire only the captured grant; presentation callbacks cannot lend us a newer epoch. */
  async function retireCapturedGrant(captured, ticket, version, service) {
    active(ticket, service);
    if (session !== captured || storeVersion !== version || display.status !== 'authenticated') {
      throw failure('MEMBERSHIP_SESSION_CHANGED');
    }
    const expected = structuredClone(observedRecord), invalidationTicket = ticket + 1;
    invalidate('signed_out', 'login_required');
    try {
      await enqueue(async () => {
        active(invalidationTicket, service);
        if (version !== storeVersion) throw failure('MEMBERSHIP_SESSION_CHANGED');
        await replaceCredential(invalidationTicket, service, expected, { kind: 'grant', payload: {
          ...retainedAccounts(expected), origin, signedOut: true, operationId: randomUUID(), revocation: 'not_requested', reason: 'server_rejected',
        } }, version);
        active(invalidationTicket, service);
        setDisplay(emptyDisplay('signed_out', 'login_required'));
      });
    } catch (error) {
      if (invalidationTicket === generation && service === credentials) invalidate('error');
      throw failure(error?.code === 'MEMBERSHIP_SESSION_CHANGED' ? error.code : 'MEMBERSHIP_SESSION_UNAVAILABLE');
    }
  }

  /** Reads never join the identity-write queue or retain a remote reader handle. */
  async function readMember(expectedMemberId, expectedRevision, filters, operation) {
    check(expectedMemberId);
    const captured = current(), ticket = generation, version = storeVersion, service = credentials;
    if (!captured) throw failure('MEMBERSHIP_LOGIN_REQUIRED');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== revision) throw failure('MEMBERSHIP_SESSION_CHANGED');
    const read = new AbortController();
    reads.add(read);
    function unchanged() {
      current(); // Expiry must invalidate even if its timer has not run yet.
      active(ticket, service);
      if (version !== storeVersion || session !== captured || expectedRevision !== revision || read.signal.aborted) {
        throw failure('MEMBERSHIP_SESSION_CHANGED');
      }
    }
    try {
      unchanged();
      const reader = client.createMemberReader(filters);
      if (reader.memberId !== captured.memberId) throw failure('MEMBERSHIP_SESSION_CHANGED');
      const result = await operation(reader, read.signal, unchanged);
      unchanged();
      return Object.freeze({ memberId: captured.memberId, revision: expectedRevision, ...result });
    } catch (error) {
      unchanged(); // Old errors, as well as old successful results, must be discarded.
      const safe = ['MEMBERSHIP_LOGIN_REQUIRED', 'MEMBERSHIP_READ_SESSION_CHANGED', 'MEMBERSHIP_LEDGER_QUERY_INVALID',
        'MEMBERSHIP_LEDGER_CURSOR_INVALID', 'MEMBERSHIP_LEDGER_ID_INVALID', 'MEMBERSHIP_READ_CONTRACT_INVALID',
        'LEDGER_ENTRY_NOT_FOUND', 'INVALID_LEDGER_CURSOR', 'INVALID_LEDGER_QUERY', 'INVALID_LEDGER_ID'];
      const code = error?.name === 'AbortError' ? 'MEMBERSHIP_READ_ABORTED'
        : safe.includes(error?.code) ? error.code
        : error?.status === 401 ? 'MEMBERSHIP_LOGIN_REQUIRED' : 'MEMBERSHIP_READ_FAILED';
      if (code === 'MEMBERSHIP_LOGIN_REQUIRED') {
        await retireCapturedGrant(captured, ticket, version, service);
      }
      throw failure(code);
    } finally { reads.delete(read); }
  }

  /** Three credential-bound SDK reads; never restore, publish or retire a credential. */
  async function checkConnection(expectedMemberId, expectedRevision) {
    if (closed || !credentials) throw failure('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
    const captured = session, ticket = generation, version = storeVersion, service = credentials;
    const capturedExpiry = expiry;
    if (!captured || display.status !== 'authenticated') throw failure('MEMBERSHIP_LOGIN_REQUIRED');
    if (typeof expectedMemberId !== 'string' || expectedMemberId !== captured.memberId
      || !Number.isSafeInteger(expectedRevision) || expectedRevision !== revision) throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
    const read = new AbortController();
    let timedOut = false;
    let currentStage, phase = 'not_started', httpStatus, diagnosticStarted;
    let diagnosticOpen = typeof onConnectionDiagnostic === 'function';
    try { if (diagnosticOpen) diagnosticStarted = performance.now(); }
    catch { diagnosticOpen = false; }
    function onRequestPhase(progress) {
      if (!diagnosticOpen || read.signal.aborted || currentStage !== 'identity'
        || !['fetch_pending', 'body_pending', 'settled'].includes(progress?.phase)) return;
      phase = progress.phase;
      httpStatus = Number.isInteger(progress.httpStatus) && progress.httpStatus >= 100 && progress.httpStatus <= 599
        ? progress.httpStatus : undefined;
    }
    const timeout = setTimeout(() => {
      timedOut = true;
      let record;
      try {
        if (diagnosticOpen && currentStage === 'identity' && !read.signal.aborted) {
          const elapsedMs = Math.floor(performance.now() - diagnosticStarted);
          if (Number.isSafeInteger(elapsedMs) && elapsedMs >= 0) record = Object.freeze({
            event: 'membership.connection.identity_timeout', diagnosticId: randomUUID(),
            observedAt: new Date().toISOString(), elapsedMs, phase,
            ...(httpStatus === undefined ? {} : { httpStatus }), deadlineMs: 10_000,
          });
        }
      } catch { /* A diagnostic must never prevent the existing deadline from cancelling. */ }
      finally { diagnosticOpen = false; read.abort(); }
      if (record) {
        try { void Promise.resolve(onConnectionDiagnostic(record)).catch(() => {}); }
        catch { /* Receipt delivery cannot change the check result. */ }
      }
    }, 10_000);
    reads.add(read);
    function unchanged() {
      // Do not call current(): this check does not itself alter the display/session on failure.
      active(ticket, service);
      if (version !== storeVersion || session !== captured || expectedRevision !== revision || expiry !== capturedExpiry) {
        throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
      }
      if (capturedExpiry <= Date.now()) throw failure('MEMBERSHIP_SESSION_EXPIRED');
    }
    let rejectAborted;
    const aborted = new Promise((_, reject) => { rejectAborted = reject; });
    const onAbort = () => rejectAborted(failure(timedOut ? 'MEMBERSHIP_READ_TIMEOUT' : 'MEMBERSHIP_READ_ABORTED'));
    read.signal.addEventListener('abort', onAbort, { once: true });
    const checks = Object.fromEntries(['identity', 'wallet', 'accountState'].map(stage => [stage, { status: 'not_run', reason: null }]));
    const stages = [
      ['identity', async () => {
        const data = await client.verifySession(captured.accessToken, { signal: read.signal,
          ...(diagnosticOpen ? { onRequestPhase } : {}) });
        unchanged();
        if (data?.user?.id !== captured.memberId) throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
        if (data.user.role !== 'member' || !Number.isFinite(Date.parse(data.session?.expiresAt))) throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
        if (Date.parse(data.session.expiresAt) <= Date.now()) throw failure('MEMBERSHIP_SESSION_EXPIRED');
        if (data.account?.canLogin !== true) throw failure('MEMBERSHIP_LOGIN_DENIED');
      }],
      ['wallet', async () => {
        // Do not hide this stage's error behind another account-state request.
        const wallet = await client.wallet({ signal: read.signal, refreshAccountStateOnError: false });
        unchanged();
        // wallet() historically returns raw JSON; validate its existing required fields, never project them.
        if (!wallet || Array.isArray(wallet) || typeof wallet !== 'object'
          || typeof wallet.availableCny !== 'string' || !/^-?\d+(?:\.\d{1,9})?$/.test(wallet.availableCny)
          || typeof wallet.reservedCny !== 'string' || !/^\d+(?:\.\d{1,9})?$/.test(wallet.reservedCny)
          || typeof wallet.status !== 'string' || !wallet.status
          || typeof wallet.frozen !== 'boolean' || typeof wallet.rechargeRequired !== 'boolean') {
          throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
        }
      }],
      ['accountState', () => client.accountState({ signal: read.signal })],
    ];
    try {
      for (const [stage, operation] of stages) {
        unchanged();
        currentStage = stage;
        try {
          if (read.signal.aborted) throw failure(timedOut ? 'MEMBERSHIP_READ_TIMEOUT' : 'MEMBERSHIP_READ_ABORTED');
          await Promise.race([operation(), aborted]);
          unchanged();
          if (read.signal.aborted) throw failure(timedOut ? 'MEMBERSHIP_READ_TIMEOUT' : 'MEMBERSHIP_READ_ABORTED');
          checks[stage] = { status: 'verified', reason: null };
        } catch (error) {
          unchanged(); // Neither old errors nor late successes belong to a replacement owner.
          if (['MEMBERSHIP_READ_SESSION_CHANGED', 'MEMBERSHIP_SESSION_CHANGED', 'MEMBERSHIP_SESSION_EXPIRED', 'MEMBERSHIP_READ_ABORTED'].includes(error?.code)) throw failure(error.code);
          const reason = timedOut ? 'MEMBERSHIP_READ_TIMEOUT'
            : error?.status === 401 || error?.code === 'MEMBERSHIP_LOGIN_REQUIRED' ? 'MEMBERSHIP_LOGIN_REQUIRED'
            : error?.status === 403 || error?.code === 'MEMBERSHIP_LOGIN_DENIED' ? 'MEMBERSHIP_LOGIN_DENIED'
            : ['MEMBERSHIP_IDENTITY_CONTRACT_INVALID', 'MEMBERSHIP_ACCOUNT_CONTRACT_INVALID', 'MEMBERSHIP_READ_CONTRACT_INVALID'].includes(error?.code)
              ? 'MEMBERSHIP_READ_CONTRACT_INVALID' : 'MEMBERSHIP_READ_FAILED';
          checks[stage] = { status: 'failed', reason };
          break;
        }
      }
      unchanged();
      return Object.freeze({ memberId: captured.memberId, revision: expectedRevision, checkedAt: new Date().toISOString(),
        checks: Object.freeze(Object.fromEntries(Object.entries(checks).map(([key, value]) => [key, Object.freeze(value)]))) });
    } finally {
      diagnosticOpen = false;
      clearTimeout(timeout);
      read.signal.removeEventListener('abort', onAbort);
      reads.delete(read);
    }
  }

  function turnQuery(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['sessionId', 'turnStartSeq'].includes(key))
      || typeof input.sessionId !== 'string' || !input.sessionId.trim() || input.sessionId.length > 200
      || !Number.isSafeInteger(input.turnStartSeq) || input.turnStartSeq < 0) {
      throw failure('MEMBERSHIP_LEDGER_QUERY_INVALID');
    }
    return Object.freeze({ sessionId: input.sessionId, turnStartSeq: input.turnStartSeq });
  }
  function directUsage(state) {
    if (state.lifecycle !== undefined && !['sending', 'unknown', 'usage_received'].includes(state.lifecycle)) {
      throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
    }
    const receipt = state.directResult;
    if (receipt !== undefined && (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
      || Object.keys(receipt).sort().join(',') !== 'chargedCny,eventId,settlementStatus'
      || receipt.settlementStatus !== 'finalized' || typeof receipt.eventId !== 'string' || !/^[a-f0-9-]{36}$/i.test(receipt.eventId)
      || typeof receipt.chargedCny !== 'string' || !/^\d+(?:\.\d{1,9})?$/.test(receipt.chargedCny))) {
      throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
    }
    return Object.freeze({ source: 'local_request', lifecycle: state.lifecycle ?? null,
      receipt: receipt === undefined ? null : Object.freeze({ settlementStatus: 'finalized',
        eventId: receipt.eventId, chargedCny: receipt.chargedCny }) });
  }
  // Keep the SDK's local transport observation separate from the last verified upstream receipt.
  function proxyEvidence(state) {
    const transport = state.proxyTransport;
    const result = state.proxyResult?.requestId === state.requestId && uuid(state.proxyResult.attemptId)
      && (!state.attemptId || state.proxyResult.attemptId === state.attemptId) ? state.proxyResult : undefined;
    const evidence = {};
    if (result) {
      evidence.attemptId = result.attemptId;
      if (uuid(result.adapterRequestId)) evidence.adapterRequestId = result.adapterRequestId;
      if (['authorized','sending','unknown','usage_received','settled','expired','cancelled','failed'].includes(result.status)) evidence.status = result.status;
    }
    if (['sending','server_authorized','response_headers','acknowledged'].includes(transport?.stage)) evidence.sendStage = transport.stage;
    if (transport?.receivedTextStage === 'NO_TEXT' && transport.firstTextAt === undefined) evidence.textStage = 'NO_TEXT';
    if (transport?.receivedTextStage === 'PARTIAL_TEXT' && Number.isSafeInteger(transport.firstTextAt) && transport.firstTextAt > 0) {
      evidence.textStage = 'PARTIAL_TEXT';
      evidence.firstTextAt = transport.firstTextAt;
    }
    return Object.keys(evidence).length ? Object.freeze(evidence) : undefined;
  }
  async function linkedRequests(query, memberId, signal, unchanged) {
    if (!listProxyRequests && !listDirectRequests && !listMembershipRequests) throw failure('MEMBERSHIP_READ_FAILED');
    const source = client.resolveDirectSession();
    if (source.memberId !== memberId || source.accessToken !== current()?.accessToken
      || source.platformBaseUrl !== origin || source.generation !== undefined && source.generation !== generation) {
      throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
    }
    const records = listMembershipRequests ? await listMembershipRequests({ signal })
      : await (listDirectRequests ? listDirectRequests({ signal }) : listProxyRequests());
    unchanged();
    if (!Array.isArray(records)) throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
    const result = [];
    const ids = new Set();
    for (const state of records) {
      const direct = listMembershipRequests ? state?.usageAuthority === 'client_reported' : !!listDirectRequests;
      const proxy = state?.usageAuthority === 'server_proxy';
      const native = state?.nativeContext, main = native?.mainTurn, compaction = native?.auxiliaryCompaction,
        review = native?.auxiliaryAutoReview, search = native?.auxiliaryWebSearch, parentTool = native?.parentOneShotTool,
        parent = parentTool?.parentTurn;
      const mainMatches = main?.sessionId === query.sessionId && main?.turnStartSeq === query.turnStartSeq;
      const compactionMatches = compaction?.ownerTurn?.sessionId === query.sessionId
        && compaction?.ownerTurn?.turnStartSeq === query.turnStartSeq;
      const reviewMatches = review?.ownerTurn?.sessionId === query.sessionId
        && review?.ownerTurn?.turnStartSeq === query.turnStartSeq;
      const searchMatches = search?.ownerTurn?.sessionId === query.sessionId
        && search?.ownerTurn?.turnStartSeq === query.turnStartSeq;
      const parentMatches = parent?.sessionId === query.sessionId && parent?.turnStartSeq === query.turnStartSeq;
      if (!mainMatches && !compactionMatches && !reviewMatches && !searchMatches && !parentMatches) continue;
      // Require an explicit original owner; manual/unknown compactions and fork ancestry supply no link.
      const auxiliaryTool = review ?? search;
      const turn = parentMatches ? parent : mainMatches ? main : compactionMatches ? compaction.ownerTurn : auxiliaryTool.ownerTurn;
      const callKind = parentMatches ? 'subagent_one_shot' : mainMatches ? 'main' : compactionMatches ? 'compaction' : searchMatches ? 'web_search' : 'auto_review';
      if (state.memberId !== memberId
        || (direct ? state.usageAuthority !== 'client_reported' || state.provider !== 'deepseek'
          || state.endpoint !== client.directKeyEndpoint
          || state.proxyBaseUrl !== undefined || state.proxyContractVersion !== undefined || state.proxyResult !== undefined
          : !proxy || state.proxyBaseUrl !== `${origin}/v1/harness/proxy`
            || state.usageAuthority !== 'server_proxy' || !['chat-text-v1', 'messages-v1'].includes(state.proxyContractVersion))
        || [main, compaction, review, search].filter(value => value !== undefined).length !== 1
        || native.sessionId !== (parentMatches ? main?.sessionId : query.sessionId)
        || native.purpose !== (compactionMatches ? 'compaction' : undefined)
        || !Number.isSafeInteger(turn.turn) || turn.turn < 1
        || turn.stepStartSeq !== undefined && (!Number.isSafeInteger(turn.stepStartSeq) || turn.stepStartSeq < query.turnStartSeq)
        || compactionMatches && (!uuid(compaction.compactionId) || !Number.isSafeInteger(compaction.startSeq)
          || compaction.startSeq < query.turnStartSeq || turn.stepStartSeq !== undefined && turn.stepStartSeq > compaction.startSeq)
        || (reviewMatches || searchMatches) && (Array.isArray(auxiliaryTool) || Array.isArray(turn)
          || typeof auxiliaryTool.callId !== 'string' || !auxiliaryTool.callId.trim()
          || typeof auxiliaryTool.rootCallId !== 'string' || !auxiliaryTool.rootCallId.trim()
          || !Number.isSafeInteger(auxiliaryTool.rootCallSeq) || auxiliaryTool.rootCallSeq < 0
          || !Number.isSafeInteger(auxiliaryTool.callSeq) || auxiliaryTool.callSeq < auxiliaryTool.rootCallSeq
          || (auxiliaryTool.callId === auxiliaryTool.rootCallId) !== (auxiliaryTool.callSeq === auxiliaryTool.rootCallSeq)
          || !Number.isSafeInteger(auxiliaryTool.step) || auxiliaryTool.step < 1
          || !Number.isSafeInteger(turn.stepStartSeq) || turn.stepStartSeq > auxiliaryTool.rootCallSeq)
        || parentTool !== undefined && (!parentTool || Array.isArray(parentTool) || !parent || Array.isArray(parent)
          || !main || Array.isArray(main) || compaction !== undefined || review !== undefined || search !== undefined || native.purpose !== undefined
          || typeof main.sessionId !== 'string' || !main.sessionId.trim() || main.sessionId !== native.sessionId
          || !Number.isSafeInteger(main.turn) || main.turn < 1
          || !Number.isSafeInteger(main.turnStartSeq) || main.turnStartSeq < 0
          || main.stepStartSeq !== undefined && (!Number.isSafeInteger(main.stepStartSeq) || main.stepStartSeq < main.turnStartSeq)
          || typeof parent.sessionId !== 'string' || !parent.sessionId.trim() || parent.sessionId === main.sessionId
          || !Number.isSafeInteger(parent.turn) || parent.turn < 1
          || !Number.isSafeInteger(parent.turnStartSeq) || parent.turnStartSeq < 0
          || !Number.isSafeInteger(parent.stepStartSeq) || parent.stepStartSeq < parent.turnStartSeq
          || typeof parentTool.callId !== 'string' || !parentTool.callId.trim()
          || typeof parentTool.rootCallId !== 'string' || !parentTool.rootCallId.trim()
          || !Number.isSafeInteger(parentTool.rootCallSeq) || parentTool.rootCallSeq < parent.stepStartSeq
          || !Number.isSafeInteger(parentTool.callSeq) || parentTool.callSeq < parentTool.rootCallSeq
          || (parentTool.callId === parentTool.rootCallId) !== (parentTool.callSeq === parentTool.rootCallSeq)
          || !Number.isSafeInteger(parentTool.step) || parentTool.step < 1)
        || !uuid(state.requestId)
        || ids.has(state.requestId.toLowerCase())) throw failure('MEMBERSHIP_READ_CONTRACT_INVALID');
      ids.add(state.requestId.toLowerCase());
      const proxyFacts = proxy ? proxyEvidence(state) : undefined;
      result.push(Object.freeze({ requestId: state.requestId.toLowerCase(), turn: turn.turn,
        stepStartSeq: turn.stepStartSeq ?? null, callKind,
        ...(direct ? { directUsage: directUsage(state) } : {}),
        ...(proxyFacts ? { proxyEvidence: proxyFacts } : {}),
        compaction: compactionMatches ? Object.freeze({ compactionId: compaction.compactionId, startSeq: compaction.startSeq }) : null }));
    }
    return Object.freeze(result.sort((a, b) => a.requestId.localeCompare(b.requestId)));
  }

  function usageReplayResult(value, requestId, bodySha256) {
    const invalid = () => { throw failure('MEMBERSHIP_USAGE_RECEIPT_CONTRACT_INVALID'); };
    if (!value || value.requestId !== requestId || value.bodySha256 !== bodySha256
      || !['finalized', 'unknown'].includes(value.outcome)) invalid();
    const result = { requestId, bodySha256, outcome: value.outcome };
    if (value.httpStatus !== undefined) {
      if (!Number.isInteger(value.httpStatus) || value.httpStatus < 100 || value.httpStatus > 599) invalid();
      result.httpStatus = value.httpStatus;
    }
    if (value.eventId !== undefined) {
      if (typeof value.eventId !== 'string' || !value.eventId.trim()) invalid();
      result.eventId = value.eventId;
    }
    if (value.chargedCny !== undefined) {
      if (typeof value.chargedCny !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.chargedCny)) invalid();
      result.chargedCny = value.chargedCny;
    }
    if (result.outcome === 'finalized'
      && (result.httpStatus !== 200 || !result.eventId || result.chargedCny === undefined)) invalid();
    return Object.freeze(result);
  }
  function usageReceiptView(value, requestId) {
    const invalid = () => { throw failure('MEMBERSHIP_USAGE_RECEIPT_CONTRACT_INVALID'); };
    if (!value || value.requestId !== requestId || value.platformOrigin !== origin
      || typeof value.bodyText !== 'string' || typeof value.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.bodySha256)
      || !Number.isSafeInteger(value.bodyBytes) || value.bodyBytes < 1
      || Buffer.byteLength(value.bodyText, 'utf8') !== value.bodyBytes
      || createHash('sha256').update(value.bodyText, 'utf8').digest('hex') !== value.bodySha256) invalid();
    const result = { requestId, platformOrigin: origin, bodyText: value.bodyText,
      bodySha256: value.bodySha256, bodyBytes: value.bodyBytes };
    if (value.firstAck !== undefined) {
      const ack = value.firstAck;
      if (!ack || ack.httpStatus !== 200 || ack.settlementStatus !== 'finalized'
        || ack.bodySha256 !== result.bodySha256 || typeof ack.eventId !== 'string' || !ack.eventId.trim()
        || typeof ack.chargedCny !== 'string' || !/^\d+(?:\.\d+)?$/.test(ack.chargedCny)) invalid();
      result.firstAck = Object.freeze({ httpStatus: 200, settlementStatus: 'finalized', eventId: ack.eventId,
        chargedCny: ack.chargedCny, bodySha256: result.bodySha256 });
    }
    if (value.replay !== undefined) {
      if (!value.replay || value.replay.attempted !== true) invalid();
      result.replay = Object.freeze({ attempted: true, ...(value.replay.result === undefined ? {}
        : { result: usageReplayResult(value.replay.result, requestId, result.bodySha256) }) });
    }
    return Object.freeze(result);
  }
  async function usageReceiptOperation(kind, requestId, expectedBodySha, expectedMemberId, expectedRevision) {
    if (localAcceptanceMode === 'strict-local') throw failure('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
    const captured = current(), ticket = generation, version = storeVersion, service = credentials;
    const binding = usageReceipts;
    if (closed || !service) throw failure('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
    if (!captured || display.status !== 'authenticated') throw failure('MEMBERSHIP_LOGIN_REQUIRED');
    if (typeof expectedMemberId !== 'string' || expectedMemberId !== captured.memberId
      || !Number.isSafeInteger(expectedRevision) || expectedRevision !== revision) throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
    if (!uuid(requestId) || (kind === 'replay' && (typeof expectedBodySha !== 'string' || !/^[a-f0-9]{64}$/.test(expectedBodySha)))) {
      throw failure('MEMBERSHIP_USAGE_RECEIPT_QUERY_INVALID');
    }
    if (!binding) throw failure('MEMBERSHIP_USAGE_RECEIPT_UNAVAILABLE');
    function unchanged() {
      current();
      if (closed || credentials !== service || generation !== ticket || storeVersion !== version
        || session !== captured || display.status !== 'authenticated' || revision !== expectedRevision
        || usageReceipts !== binding) throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
    }
    unchanged();
    try {
      const value = kind === 'read' ? await binding.read(requestId) : await binding.replay(requestId, expectedBodySha);
      unchanged();
      const result = kind === 'read' ? usageReceiptView(value, requestId) : usageReplayResult(value, requestId, expectedBodySha);
      unchanged();
      return Object.freeze({ memberId: captured.memberId, revision: expectedRevision,
        ...(kind === 'read' ? { receipt: result } : { replay: result }) });
    } catch (error) {
      unchanged();
      throw failure(error?.code === 'MEMBERSHIP_USAGE_RECEIPT_CONTRACT_INVALID' ? error.code
        : kind === 'read' ? 'MEMBERSHIP_USAGE_RECEIPT_READ_FAILED' : 'MEMBERSHIP_USAGE_REPLAY_FAILED');
    }
  }

  const owner = Object.freeze({
    billingStateChanged,
    /** Connect only the existing runtime's read-only request listing at trusted startup. */
    bindProxyRequests(list) {
      if (closed || listProxyRequests || listDirectRequests || listMembershipRequests || typeof list !== 'function') throw failure('MEMBERSHIP_REQUEST_READER_INVALID');
      listProxyRequests = list;
    },
    /** Bind the SDK's client_reported list explicitly; never fall back to proxy on a read error. */
    bindDirectRequests(list) {
      if (closed || listProxyRequests || listDirectRequests || listMembershipRequests || typeof list !== 'function') throw failure('MEMBERSHIP_REQUEST_READER_INVALID');
      listDirectRequests = list;
    },
    /** Bind the Host's private request store for per-member server-authoritative routing. */
    bindMembershipRequests(list) {
      if (closed || listProxyRequests || listDirectRequests || listMembershipRequests || typeof list !== 'function') throw failure('MEMBERSHIP_REQUEST_READER_INVALID');
      listMembershipRequests = list;
    },
    /** Bind only the runtime's existing SDK client. Receipt bodies never enter display or request lists. */
    bindUsageReceipts(binding) {
      if (closed || usageReceipts || typeof binding?.read !== 'function' || typeof binding?.replay !== 'function') {
        throw failure('MEMBERSHIP_USAGE_RECEIPT_UNAVAILABLE');
      }
      usageReceipts = Object.freeze({ read: binding.read, replay: binding.replay });
    },
    readUsageReceipt(requestId, expectedMemberId, expectedRevision) {
      return usageReceiptOperation('read', requestId, undefined, expectedMemberId, expectedRevision);
    },
    replayFinalizedUsage(requestId, expectedBodySha, expectedMemberId, expectedRevision) {
      return usageReceiptOperation('replay', requestId, expectedBodySha, expectedMemberId, expectedRevision);
    },
    /** Bind once for explicit recovery of existing usage after identity verification. */
    bindUsageRecovery(recover) {
      if (closed || recoverOriginalUsage || typeof recover !== 'function') throw failure('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE');
      recoverOriginalUsage = recover;
    },
    /** Explicit original-event recovery. Only completion of the attempt crosses to the renderer. */
    async recoverUsage(expectedMemberId, expectedRevision) {
      if (localAcceptanceMode === 'strict-local') throw failure('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
      const captured = current(), ticket = generation, version = storeVersion, service = credentials;
      const recover = recoverOriginalUsage;
      if (closed || !service) throw failure('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
      if (!captured || display.status !== 'authenticated') throw failure('MEMBERSHIP_LOGIN_REQUIRED');
      if (typeof expectedMemberId !== 'string' || expectedMemberId !== captured.memberId
        || !Number.isSafeInteger(expectedRevision) || expectedRevision !== revision) throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
      if (!recover) throw failure('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE');
      function unchanged() {
        current();
        if (closed || credentials !== service || generation !== ticket || storeVersion !== version
          || session !== captured || display.status !== 'authenticated' || revision !== expectedRevision
          || recoverOriginalUsage !== recover) throw failure('MEMBERSHIP_READ_SESSION_CHANGED');
      }
      unchanged();
      try {
        await recover();
        unchanged();
        // SDK totals may include other members. Do not infer settlement from a completed attempt.
        return Object.freeze({ memberId: captured.memberId, revision: expectedRevision, outcome: 'attempted' });
      } catch {
        unchanged();
        throw failure('MEMBERSHIP_USAGE_RECOVERY_FAILED');
      }
    },
    /** List explicit original turn links, including direct one-shot children, without inferring a total. */
    turnRequests(input, expectedMemberId, expectedRevision) {
      return readMember(expectedMemberId, expectedRevision, undefined, async (_reader, signal, unchanged) => {
        const query = turnQuery(input);
        return { query, attempts: await linkedRequests(query, expectedMemberId, signal, unchanged),
          coverage: listDirectRequests || listMembershipRequests ? 'known_main_compaction_auto_review_one_shot_and_web_search_requests_only'
            : 'known_main_compaction_auto_review_and_one_shot_requests_only', totalCny: null };
      });
    },
    /** Read all original ledger rows for a proven link, using the SDK's exact request-scoped cursor. */
    turnRequestLedgerPage(input, requestId, cursor, expectedMemberId, expectedRevision) {
      return readMember(expectedMemberId, expectedRevision, undefined, async (_reader, signal, unchanged) => {
        const query = turnQuery(input), attempts = await linkedRequests(query, expectedMemberId, signal, unchanged);
        if (typeof requestId !== 'string' || !attempts.some(attempt => attempt.requestId === requestId.toLowerCase())) {
          throw failure('MEMBERSHIP_LEDGER_QUERY_INVALID');
        }
        const reader = client.createRequestLedgerReader(requestId);
        if (reader.memberId !== expectedMemberId) throw failure('MEMBERSHIP_SESSION_CHANGED');
        return { query, requestId: reader.requestId, page: await reader.ledgerPage(cursor, { signal }) };
      });
    },
    checkConnection,
    getSession: current,
    ensureAuthenticated,
    /** Host-only new-business admission. Keep the returned check across awaits;
     * call it immediately before dispatch. Existing result/recovery handling stays separate. */
    captureBusinessSession() {
      const captured = current(), ticket = generation, version = storeVersion, service = credentials;
      if (closed || !service || !captured || display.status !== 'authenticated') {
        throw failure('MEMBERSHIP_LOGIN_REQUIRED');
      }
      return Object.freeze({
        memberId: captured.memberId,
        // Durable attribution uses the same verified identity; generation remains transient.
        accountOwner: Object.freeze({ platformOrigin: origin, memberId: captured.memberId }),
        assertCurrent() {
          current(); // Expiry may occur before its timer callback runs.
          if (closed || credentials !== service || generation !== ticket || storeVersion !== version
            || session !== captured || display.status !== 'authenticated') {
            throw failure('MEMBERSHIP_SESSION_CHANGED');
          }
        },
      });
    },
    /** Host-only epoch for rejecting an old adapter call even after an A -> B -> A switch. */
    getSessionGeneration() { current(); return generation; },
    getDisplay() { current(); return closed ? display : Object.freeze({ ...display, operationScope: operationScope(),
      rememberedAccounts: loginAccounts(observedRecord).map(({ id, memberId, phone, lastUsedAt, needsPassword }) =>
        Object.freeze({ id, maskedPhone: `${phone.slice(0, 3)}****${phone.slice(-4)}`, lastUsedAt, needsPassword,
          current: display.status === 'authenticated' && memberId === session?.memberId })),
      priorLogoutRecoveryAvailable: priorLogoutRecoveryAvailable() }); },
    /** Explicit login-UI read only. Never publish full phone numbers in display notifications. */
    getSavedLoginChoices(expectedMemberId, expectedScope) {
      check(expectedMemberId);
      if (typeof expectedScope !== 'string' || expectedScope !== operationScope()
        || writing || legacyInFlight || ['pending', 'unknown'].includes(operationSlot?.state)
        || !['signed_out', 'authenticated', 'error'].includes(display.status)) {
        throw failure('MEMBERSHIP_SESSION_CHANGED');
      }
      return loginAccounts(observedRecord).map(({ id, memberId, phone, lastUsedAt, needsPassword }) =>
        Object.freeze({ id, phone, lastUsedAt, needsPassword,
          current: display.status === 'authenticated' && memberId === session?.memberId }));
    },
    getOperation,
    cancelOperation,
    ledgerPage(filters, cursor, expectedMemberId, expectedRevision) {
      return readMember(expectedMemberId, expectedRevision, filters, async (reader, signal) => {
        if (!cursor && (reader.filters.type === 'all' || reader.filters.type === 'manual_topup')) refreshWalletInBackground();
        return { filters: reader.filters, page: await reader.ledgerPage(cursor, { signal }) };
      });
    },
    ledgerDetail(id, expectedMemberId, expectedRevision) {
      return readMember(expectedMemberId, expectedRevision, undefined, async (reader, signal) => ({
        detail: await reader.ledgerDetail(id, { signal }),
      }));
    },
    notifications(expectedMemberId, expectedRevision) {
      return readMember(expectedMemberId, expectedRevision, undefined, async (reader, signal) => ({
        snapshot: await reader.notifications({ signal }),
      }));
    },
    /** Attach an already initialized native provider; no direct file access. */
    attach(service) {
      if (localAcceptanceMode === 'strict-local') throw failure('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
      if (closed) throw failure('MEMBERSHIP_OWNER_DISPOSED');
      invalidate('unavailable'); observedRecord = undefined; credentials = service;
      return restore();
    },
    /** Service unloading never deletes a credential or settles an old member's usage. */
    async detach(service) {
      if (credentials === service) { revocationController?.abort(); invalidate('unavailable'); credentials = undefined; observedRecord = undefined; }
      await queue;
    },
    /** Native record notifications invalidate memory immediately, including during writes. */
    recordUpdated(key, mutationIdentity) {
      if (key !== RECORD_KEY || closed || !credentials) return;
      const entry = operationSlot, owned = ownsOperation(entry);
      storeVersion += 1;
      // Only the original store's confirmed-CAS callback carries this exact function.
      // Discovery, failed writes, generic notifications and duplicate ACKs have no ownership.
      if (entry) {
        if (owned && writing && mutationIdentity && entry.write === mutationIdentity) {
          entry.version = storeVersion;
          entry.write = undefined;
        } else entry.invalid = true;
      }
      for (const read of reads) read.abort();
      if (writing) { session = undefined; expiry = 0; clearTimeout(timer); setDisplay(emptyDisplay('verifying')); return; }
      void restore().catch(() => { /* Status is already error; the notification must not reject a committed write. */ });
    },
    requestSms(phone, expectedMemberId, operation) {
      return trackOperation(operation, 'requestSms', expectedMemberId, entry => {
        check(expectedMemberId, entry);
        if (typeof phone !== 'string' || !/^1\d{10}$/.test(phone)) throw (entry ? knownFailure : failure)('MEMBERSHIP_PHONE_INVALID');
        const ticket = generation, service = credentials;
        return enqueue(async () => {
          try {
            active(ticket, service);
            controller = new AbortController();
            const response = await client.requestSms(phone, { signal: controller.signal });
            active(ticket, service);
            if (response.sent !== true || typeof response.expiresAt !== 'string' || !Number.isFinite(Date.parse(response.expiresAt))) {
              throw failure('MEMBERSHIP_SMS_INVALID');
            }
            return { sent: true, expiresAt: response.expiresAt };
          } catch { throw failure('MEMBERSHIP_SMS_UNAVAILABLE'); }
        });
      });
    },
    /** Login's expected identity protects a stale renderer from replacing a newer account. */
    login(phone, code, expectedMemberId, operation) {
      return trackOperation(operation, 'login', expectedMemberId, entry => loginMember(phone, code, expectedMemberId, false, entry));
    },
    /** Password and returned Bearer stay in the Host; renderer receives only completion. */
    loginPassword(phone, password, expectedMemberId, operation, acknowledgeUnconfirmedLogout, rememberPassword = false) {
      if (typeof rememberPassword !== 'boolean') return Promise.reject(failure('MEMBERSHIP_LOGIN_INPUT_INVALID'));
      if (acknowledgeUnconfirmedLogout !== undefined && typeof acknowledgeUnconfirmedLogout !== 'boolean') {
        return Promise.reject(failure('MEMBERSHIP_LOGIN_INPUT_INVALID'));
      }
      if (acknowledgeUnconfirmedLogout && (!operation || expectedMemberId !== null || !priorLogoutRecoveryAvailable())) {
        return Promise.reject(failure('MEMBERSHIP_SESSION_CHANGED'));
      }
      return trackOperation(operation, 'loginPassword', expectedMemberId,
        entry => loginMember(phone, password, expectedMemberId, true, entry, acknowledgeUnconfirmedLogout, rememberPassword), acknowledgeUnconfirmedLogout);
    },
    loginSaved(accountId, expectedMemberId, operation, acknowledgeUnconfirmedLogout) {
      if (!uuid(accountId) || acknowledgeUnconfirmedLogout !== undefined && typeof acknowledgeUnconfirmedLogout !== 'boolean') {
        return Promise.reject(failure('MEMBERSHIP_LOGIN_INPUT_INVALID'));
      }
      if (acknowledgeUnconfirmedLogout && (!operation || expectedMemberId !== null || !priorLogoutRecoveryAvailable())) {
        return Promise.reject(failure('MEMBERSHIP_SESSION_CHANGED'));
      }
      return trackOperation(operation, 'loginSaved', expectedMemberId, entry => {
        check(expectedMemberId, entry);
        const account = loginAccounts(observedRecord).find(item => item.id === accountId);
        if (!account || account.needsPassword) throw knownFailure('MEMBERSHIP_LOGIN_CREDENTIALS_INVALID');
        return loginMember(account.phone, account.password, expectedMemberId, true, entry, acknowledgeUnconfirmedLogout, true, account);
      }, acknowledgeUnconfirmedLogout);
    },
    forgetSavedAccount(accountId, expectedMemberId, operation) {
      return trackOperation(operation, 'forgetSavedAccount', expectedMemberId, entry => {
        check(expectedMemberId, entry);
        const account = loginAccounts(observedRecord).find(item => item.id === accountId);
        if (!uuid(accountId) || !account) throw knownFailure('MEMBERSHIP_LOGIN_INPUT_INVALID');
        const currentMember = session?.memberId;
        return run('verifying', async (ticket, service) => {
          let record = observedRecord, remote = 'not_requested';
          if (account.memberId === currentMember) {
            const cleared = await removeCredential(ticket, service, entry);
            record = cleared.tombstone; remote = cleared.remote;
          }
          const next = { ...record, payload: { ...record.payload,
            loginAccounts: loginAccounts(record).filter(item => item.id !== accountId) } };
          await replaceCredential(ticket, service, record, next, undefined, entry);
          active(ticket, service);
          const version = storeVersion, stored = await service.readRecord(RECORD_KEY);
          active(ticket, service);
          if (version !== storeVersion || !isDeepStrictEqual(stored, next)) throw failure('MEMBERSHIP_SESSION_CHANGED');
          if (currentMember && account.memberId !== currentMember) {
            const token = tokenFrom(stored), data = await verify(token, ticket, service, currentMember, entry);
            publish(data, token, ticket, service, stored.payload.expiresAt);
          } else {
            setDisplay(emptyDisplay('signed_out', 'login_required'));
            if (entry && remote === 'unconfirmed') entry.completedLogoutMarker = structuredClone(next);
          }
          return { remote };
        }, entry);
      });
    },
    refresh(expectedMemberId, operation) {
      return trackOperation(operation, 'refresh', expectedMemberId, entry => {
        check(expectedMemberId, entry);
        return restore(expectedMemberId ?? undefined, entry, display.reason === 'restore_unavailable' ? observedRecord : undefined);
      });
    },
    /** Clear first, revoke only this owner's grant, and revoke its captured server bearer once. */
    logout(expectedMemberId, operation) {
      return trackOperation(operation, 'logout', expectedMemberId, entry => {
        check(expectedMemberId, entry);
        return run('signed_out', async (ticket, service) => {
          const { remote, tombstone } = await removeCredential(ticket, service, entry);
          active(ticket, service);
          // Do not unlock an unknown native write: only this finalized, token-free logout marker is recoverable.
          if (entry && remote === 'unconfirmed' && signedOut(tombstone) && tombstone.payload.revocation === 'unconfirmed'
            && isDeepStrictEqual(tombstone, observedRecord)) entry.completedLogoutMarker = structuredClone(tombstone);
          setDisplay(emptyDisplay('signed_out', 'login_required'));
          return { local: 'signed_out', remote };
        }, entry);
      });
    },
    /** Called after the plugin tree; no credential service writes are legal here. */
    async dispose() {
      if (!closed) { closed = true; listProxyRequests = undefined; listDirectRequests = undefined; listMembershipRequests = undefined; recoverOriginalUsage = undefined; usageReceipts = undefined; revocationController?.abort(); invalidate('unavailable'); credentials = undefined; observedRecord = undefined; }
      await queue;
    },
  });
  return owner;
}
