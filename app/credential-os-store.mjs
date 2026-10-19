/** Host-only provider references over the owning launch's native pipe. No profile configuration. */
import { TextDecoder } from 'node:util';

const ORIGIN = 'https://bot8.ssslemon.com';
const OPERATION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REF = /^BAISHANG_(MODEL|VIDEO)_[0-9A-F]{32}_API_KEY$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (value, names) => object(value) && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const owner = value => fields(value, ['platformOrigin', 'memberId']) && value.platformOrigin === ORIGIN
  && typeof value.memberId === 'string' && value.memberId.length > 0 && Buffer.byteLength(value.memberId) <= 256
  && !/[\u0000-\u001f\u007f]/.test(value.memberId);
const sameOwner = (a, b) => owner(a) && owner(b) && a.platformOrigin === b.platformOrigin && a.memberId === b.memberId;
const identity = value => value?.[Symbol.for('cordis.original')] ?? value;
const failure = (code, commit = 'not_attempted') => Object.assign(new Error(code), { code, commit });
const statuses = ['confirmed', 'not-attempted', 'unknown', 'denied', 'locked', 'cancelled'];
const errorCodes = new Set(['INVALID_REQUEST', 'STORE_CORRUPT', 'CREDENTIAL_IMMUTABLE', 'CREDENTIAL_OPERATION_CONFLICT',
  'SECURE_STORAGE_UNCONFIRMED', 'SECURE_STORAGE_UNAVAILABLE', 'SECURE_STORAGE_DENIED', 'SECURE_STORAGE_LOCKED',
  'SECURE_STORAGE_CANCELLED', 'STORE_FULL', 'SIGNING_REQUIRED', 'LOCK_BUSY', 'LOCK_UNAVAILABLE', 'OS_ERROR',
  'ACCESS_DENIED', 'INTERNAL_ERROR', 'WRITE_READBACK_MISMATCH', 'STORE_LIMIT', 'CREDENTIAL_NOT_OWNED', 'RESPONSE_ENCODING_FAILED']);

/** Pure bounded wire validation; accepting a request does not authenticate its sender. */
export function credentialRequestFields(value) {
  if (!object(value) || value.op !== 'credential') return false;
  if (value.action === 'capabilities') return fields(value, ['op', 'action']);
  const names = ['op', 'action', 'accountOwner', 'ref'];
  if (!['read', 'queryWrite', 'writeOnce'].includes(value.action) || !owner(value.accountOwner)
    || typeof value.ref !== 'string' || !REF.test(value.ref)) return false;
  if (value.operationId !== undefined) {
    if (typeof value.operationId !== 'string' || !OPERATION.test(value.operationId)) return false;
    names.push('operationId');
  } else if (value.action !== 'read') return false;
  if (value.action === 'writeOnce') {
    if (typeof value.valueBase64 !== 'string' || !value.valueBase64 || value.valueBase64.length > 87384) return false;
    names.push('valueBase64');
  }
  return fields(value, names);
}

/**
 * Serialize the existing membership and credential callers on one private transport.
 * Guards run immediately before dispatch. No retry, reconnect, or unbounded queue.
 */
export function serializeNativeExchange(exchange) {
  let tail = Promise.resolve(), count = 0, closed = false;
  return Object.freeze({
    exchange(request, beforeSend = () => {}) {
      if (closed || count >= 32) return Promise.reject(failure('SECURE_STORAGE_UNAVAILABLE'));
      count++;
      const result = tail.then(() => {
        if (closed) throw failure('SECURE_STORAGE_UNAVAILABLE');
        beforeSend();
        return exchange(request);
      });
      tail = result.then(() => { count--; }, () => { count--; });
      return result;
    },
    dispose() { closed = true; return tail; },
  });
}

/**
 * Created only by native pre-Include startup with its private exchange closure.
 * Host registrations, not caller-owned IDs or callbacks, authorize every operation.
 */
export function createCredentialOSStore(ctx, exchange) {
  let closed = false, ready = false;
  const revisions = new Map();
  const tracked = new Set(['membershipSession', 'credentials', 'settings', 'arkProviderConfigs', 'credentialSecureStorage']);
  const stopTracking = ctx.on('internal/service', name => {
    if (tracked.has(name)) revisions.set(name, (revisions.get(name) ?? 0) + 1);
  });
  // ponytail: bounded per-launch uncertainty set; restart recovery relies on the native journal.
  const attempted = new Map();
  const key = r => JSON.stringify([r.accountOwner.platformOrigin, r.accountOwner.memberId, r.operationId]);
  let service;
  function capture(input, mode) {
    const expected = ['accountOwner', 'ref', 'assertCurrent'];
    if (input?.operationId !== undefined) expected.push('operationId');
    if (mode === 'write') expected.push('value');
    if (!fields(input, expected) || typeof input.assertCurrent !== 'function' || !owner(input.accountOwner)
      || typeof input.ref !== 'string' || !REF.test(input.ref)
      || (input.operationId !== undefined && (typeof input.operationId !== 'string' || !OPERATION.test(input.operationId)))
      || (['write', 'query'].includes(mode) && input.operationId === undefined)) throw failure('INVALID_CREDENTIAL_REQUEST');
    if (!ready || closed) throw failure('SECURE_STORAGE_UNAVAILABLE');
    const authorityName = input.ref.startsWith('BAISHANG_MODEL_') ? 'settings' : 'arkProviderConfigs';
    const names = ['membershipSession', 'credentials', authorityName, 'credentialSecureStorage'];
    const held = names.map(name => ({ name, value: ctx.get(name), registration: ctx.reflect?._getImpl(name), revision: revisions.get(name) ?? 0 }));
    if (held.some(v => !v.value || !v.registration) || identity(held[3].value) !== service) throw failure('MEMBER_AUTHORITY_UNAVAILABLE');
    const member = held[0].value.captureBusinessSession?.();
    if (!owner(member?.accountOwner) || typeof member.assertCurrent !== 'function'
      || !sameOwner(member.accountOwner, input.accountOwner)) throw failure('MEMBER_CHANGED');
    const accountOwner = Object.freeze({ ...member.accountOwner });
    const assertCurrent = () => {
      if (closed || !ready) throw failure('SECURE_STORAGE_UNAVAILABLE');
      for (const original of held) {
        if (identity(ctx.get(original.name)) !== identity(original.value)
          || ctx.reflect?._getImpl(original.name) !== original.registration
          || (revisions.get(original.name) ?? 0) !== original.revision) throw failure('CREDENTIAL_AUTHORITY_CHANGED');
      }
      member.assertCurrent();
      input.assertCurrent();
    };
    assertCurrent();
    const auth = { accountOwner, assertCurrent };
    const authorize = held[2].value.authorizeCredentialRef;
    if (typeof authorize !== 'function') throw failure('CREDENTIAL_AUTHORITY_UNAVAILABLE');
    return { auth, authorize: () => authorize.call(held[2].value, input.ref, mode === 'read' ? 'describe' : mode, auth, input.operationId),
      request: { op: 'credential', accountOwner, ref: input.ref, ...(input.operationId ? { operationId: input.operationId } : {}) } };
  }
  async function call(request, check = () => {}, writing = false) {
    check();
    let reply;
    try { reply = await exchange(request, check); }
    catch { throw failure('SECURE_STORAGE_UNCONFIRMED', writing ? 'unknown' : 'not_attempted'); }
    check();
    if (!fields(reply, ['exitCode', 'stdout']) || ![0, 1].includes(reply.exitCode)
      || typeof reply.stdout !== 'string' || Buffer.byteLength(reply.stdout) > 131072) throw failure('SECURE_STORAGE_PROTOCOL', 'unknown');
    let result;
    try { result = JSON.parse(reply.stdout); } catch { throw failure('SECURE_STORAGE_PROTOCOL', 'unknown'); }
    if (!object(result) || typeof result.ok !== 'boolean' || (reply.exitCode === 0) !== result.ok) throw failure('SECURE_STORAGE_PROTOCOL', 'unknown');
    if (!result.ok) {
      if (!fields(result, ['ok', 'code', 'commit']) || !errorCodes.has(result.code)
        || !['unknown', 'not_attempted'].includes(result.commit)) throw failure('SECURE_STORAGE_PROTOCOL', 'unknown');
      const code = ['SECURE_STORAGE_LOCKED', 'SECURE_STORAGE_DENIED', 'SECURE_STORAGE_CANCELLED',
        'SECURE_STORAGE_UNAVAILABLE'].includes(result.code) ? result.code : 'SECURE_STORAGE_UNCONFIRMED';
      throw failure(code, result.commit);
    }
    return result;
  }
  const receipt = (result, request) => {
    if (!fields(result, ['ok', 'accountOwner', 'ref', 'operationId', 'status'])
      || !sameOwner(result.accountOwner, request.accountOwner) || result.ref !== request.ref
      || result.operationId !== request.operationId || !statuses.includes(result.status)) throw failure('SECURE_STORAGE_PROTOCOL', 'unknown');
    return { accountOwner: request.accountOwner, ref: request.ref, operationId: request.operationId, status: result.status };
  };
  async function access(input, mode) {
    const a = capture(input, mode);
    await a.authorize(); a.auth.assertCurrent();
    return a;
  }
  service = Object.freeze({
    get storageKind() { return ready && !closed ? 'os-secure' : 'unavailable'; },
    async read(input) {
      const a = await access(input, 'read');
      const result = await call({ ...a.request, action: 'read' }, a.auth.assertCurrent);
      if (fields(result, ['ok', 'status']) && result.status === 'missing') return { status: 'missing' };
      if (!fields(result, ['ok', 'status', 'accountOwner', 'ref', 'valueBase64']) || result.status !== 'found'
        || !sameOwner(result.accountOwner, a.request.accountOwner) || result.ref !== input.ref
        || typeof result.valueBase64 !== 'string' || result.valueBase64.length > 87384) throw failure('SECURE_STORAGE_PROTOCOL');
      const bytes = Buffer.from(result.valueBase64, 'base64');
      try {
        if (!bytes.length || bytes.length > 65536 || bytes.toString('base64') !== result.valueBase64) throw failure('SECURE_STORAGE_PROTOCOL');
        const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        a.auth.assertCurrent();
        return { status: 'found', accountOwner: a.request.accountOwner, ref: input.ref, value };
      } catch { throw failure('SECURE_STORAGE_PROTOCOL'); }
      finally { bytes.fill(0); }
    },
    async queryWrite(input) {
      const a = await access(input, 'query');
      const prior = attempted.get(key(a.request));
      if (prior && prior !== input.ref) throw failure('CREDENTIAL_OPERATION_CONFLICT', 'unknown');
      const result = receipt(await call({ ...a.request, action: 'queryWrite' }, a.auth.assertCurrent), a.request);
      a.auth.assertCurrent();
      if (prior && result.status === 'not-attempted') return { ...result, status: 'unknown' };
      return result;
    },
    async writeOnce(input) {
      if (typeof input?.value !== 'string' || !input.value || !input.value.isWellFormed()
        || Buffer.byteLength(input.value) > 65536) throw failure('INVALID_CREDENTIAL_VALUE');
      const a = await access(input, 'write'), operationKey = key(a.request);
      if (attempted.has(operationKey)) {
        if (attempted.get(operationKey) !== input.ref) throw failure('CREDENTIAL_OPERATION_CONFLICT', 'unknown');
        return service.queryWrite({ accountOwner: input.accountOwner, ref: input.ref, operationId: input.operationId, assertCurrent: input.assertCurrent });
      }
      if (attempted.size >= 256) throw failure('SECURE_STORAGE_UNAVAILABLE');
      // Reserve synchronously before the first write await, including a lost native reply.
      attempted.set(operationKey, input.ref);
      const bytes = Buffer.from(input.value, 'utf8');
      try {
        const result = receipt(await call({ ...a.request, action: 'writeOnce', valueBase64: bytes.toString('base64') }, a.auth.assertCurrent, true), a.request);
        a.auth.assertCurrent();
        return result;
      } finally { bytes.fill(0); }
    },
  });
  return Object.freeze({
    service,
    async initialize() {
      if (closed || ready) throw failure('SECURE_STORAGE_UNAVAILABLE');
      const result = await call({ op: 'credential', action: 'capabilities' });
      if (closed || !fields(result, ['ok', 'status', 'version']) || result.status !== 'available' || result.version !== 1) throw failure('SECURE_STORAGE_UNAVAILABLE');
      ready = true;
    },
    dispose() { closed = true; ready = false; stopTracking(); },
  });
}
