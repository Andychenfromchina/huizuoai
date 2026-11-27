/** Host-only protocol adapter. Not registered until helper/OS adoption gates pass. */
import { TextDecoder } from 'node:util';
import { createHash } from 'node:crypto';

const KEY = 'membership-session/member';
const ORIGIN = 'https://bot8.ssslemon.com';
const ERRORS = new Set(['INVALID_REQUEST', 'CONFLICT', 'ACCESS_DENIED', 'SIGNING_REQUIRED',
  'STORE_CORRUPT', 'OS_ERROR', 'WRITE_READBACK_MISMATCH', 'LOCK_BUSY', 'LOCK_UNAVAILABLE', 'INTERNAL_ERROR']);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fields = (v, names) => object(v) && Object.keys(v).sort().join(',') === [...names].sort().join(',');
const failure = (code, commit) => Object.assign(new Error(`MEMBERSHIP_STORE_${code}`), { code: `MEMBERSHIP_STORE_${code}`, commit });

function decode(value, origin = ORIGIN) {
  if (typeof value !== 'string' || !value || value.length > 43692) throw failure('PROTOCOL', 'not_attempted');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > 32768 || bytes.toString('base64') !== value) throw failure('PROTOCOL', 'not_attempted');
  try {
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!fields(record, ['kind', 'payload']) || record.kind !== 'grant'
      || !object(record.payload) || record.payload.origin !== origin) throw new Error();
    return record;
  } catch { throw failure('PROTOCOL', 'not_attempted'); }
}

/**
 * exchange is the trusted Host's private helper pipe, returning {exitCode, stdout}.
 * This isolated slice injects it; it does not launch a helper, prove its identity,
 * observe other processes, or register a global credentials provider.
 * A confirmed committed write notifies with the exact mutate function identity;
 * discovery and failed writes notify without an identity. This remains Host-only.
 */
export function createMembershipOSStore({ exchange, onRecordUpdated, restoreFence, origin = ORIGIN }) {
  if (typeof exchange !== 'function' || typeof onRecordUpdated !== 'function') throw failure('UNAVAILABLE', 'not_attempted');
  let queue = Promise.resolve(), closed = false, observed = false, lastRaw;
  let temporary = false, memoryRecord, memoryReadable = false;
  const digest = raw => createHash('sha256').update(raw ?? '').digest('hex');
  const denied = error => !!restoreFence && error?.commit === 'not_attempted'
    && ['MEMBERSHIP_STORE_ACCESS_DENIED', 'MEMBERSHIP_STORE_OS_ERROR'].includes(error.code);
  async function fence(value, commit = 'not_attempted') {
    try { await restoreFence.write(value); }
    catch { throw failure('RESTORE_FENCE', commit); }
  }
  const notify = mutationIdentity => {
    try { Promise.resolve(onRecordUpdated(KEY, mutationIdentity)).catch(() => {}); }
    catch { /* Presentation notification cannot turn an acknowledged write into failure. */ }
  };
  function enqueue(key, action) {
    if (key !== KEY) return Promise.reject(failure('SCOPE', 'not_attempted'));
    const result = queue.then(async () => {
      if (closed) throw failure('UNAVAILABLE', 'not_attempted');
      return action();
    });
    queue = result.catch(() => {});
    return result;
  }
  async function request(input, allowReconnect = true) {
    let reply, disconnected = false;
    try { reply = await exchange({ ...input, origin }); }
    catch (error) {
      if (!allowReconnect || error?.message !== 'MEMBERSHIP_NATIVE_CHANNEL_UNAVAILABLE') {
        throw failure('UNCONFIRMED', input.op === 'cas' ? 'unknown' : 'not_attempted');
      }
      disconnected = true;
    }
    if (disconnected) {
      if (input.op === 'read') return request(input, false);
      // A disconnected helper may have written the grant. Reconcile the exact record with
      // a read from the replacement signed helper before acknowledging the original CAS.
      const actual = await request({ op: 'read' }, false).catch(() => undefined);
      if (actual?.raw === input.nextBase64) {
        return { status: input.expectedBase64 === input.nextBase64 ? 'unchanged' : 'committed', commit: 'confirmed' };
      }
      throw failure('UNCONFIRMED', input.op === 'cas' ? 'unknown' : 'not_attempted');
    }
    // Do not attach raw output, input, transport exception or a cause to errors.
    if (!reply || typeof reply.stdout !== 'string' || Buffer.byteLength(reply.stdout) > 65536) {
      throw failure('PROTOCOL', input.op === 'cas' ? 'unknown' : 'not_attempted');
    }
    let result;
    try { result = JSON.parse(reply.stdout); }
    catch { throw failure('PROTOCOL', input.op === 'cas' ? 'unknown' : 'not_attempted'); }
    if (result?.ok === false && reply.exitCode === 1
      && fields(result, result.osStatus === undefined ? ['ok', 'code', 'commit'] : ['ok', 'code', 'commit', 'osStatus'])
      && ERRORS.has(result.code) && ['not_attempted', 'unknown'].includes(result.commit)
      && (result.osStatus === undefined || Number.isSafeInteger(result.osStatus))) {
      throw failure(result.code, result.commit);
    }
    if (reply.exitCode !== 0 || result?.ok !== true) throw failure('PROTOCOL', input.op === 'cas' ? 'unknown' : 'not_attempted');
    if (input.op === 'read') {
      if (result.status === 'missing' && fields(result, ['ok', 'status'])) return { raw: null, record: undefined };
      if (result.status === 'found' && fields(result, ['ok', 'status', 'valueBase64'])) {
        return { raw: result.valueBase64, record: decode(result.valueBase64, origin) };
      }
    } else if (['committed', 'unchanged'].includes(result.status) && result.commit === 'confirmed'
      && fields(result, ['ok', 'status', 'commit'])
      && (result.status !== 'unchanged' || input.expectedBase64 === input.nextBase64)) return result;
    throw failure('PROTOCOL', input.op === 'cas' ? 'unknown' : 'not_attempted');
  }
  async function read() {
    if (temporary) return { raw: null, record: structuredClone(memoryRecord) };
    let value;
    try { value = await request({ op: 'read' }); }
    catch (error) {
      if (!denied(error)) throw error;
      memoryRecord = observed && lastRaw ? decode(lastRaw, origin) : undefined;
      temporary = true; observed = false; lastRaw = undefined;
      return { raw: null, record: structuredClone(memoryRecord) };
    }
    const changed = observed && value.raw !== lastRaw;
    observed = true; lastRaw = value.raw;
    // Discovery is immediate, not a claim of an OS cross-process notification.
    if (changed) notify();
    return value;
  }
  return Object.freeze({
    get storageKind() { return temporary ? 'memory-session' : 'macos-keychain'; },
    ...(restoreFence ? { beginManualLogin() { return enqueue(KEY, async () => {
      await fence('blocked'); memoryReadable = false;
      return (await read()).record;
    }); } } : {}),
    readRecord(key) { return enqueue(key, async () => {
      const value = await read();
      if (temporary) return memoryReadable ? value.record : undefined;
      if (!restoreFence) return value.record;
      let permitted;
      try { permitted = await restoreFence.read(); }
      catch { throw failure('RESTORE_FENCE', 'not_attempted'); }
      // A temporary/manual session must never resurrect a pre-existing native grant on restart.
      if (permitted !== null && permitted !== digest(value.raw)) return undefined;
      return value.record;
    }); },
    modifyRecord(key, mutate) {
      return enqueue(key, async () => {
        if (typeof mutate !== 'function') throw failure('INVALID_REQUEST', 'not_attempted');
        const current = await read();
        const next = await mutate(current.record);
        if (next === undefined) return;
        if (closed) throw failure('UNAVAILABLE', 'not_attempted');
        let nextRaw;
        try { nextRaw = Buffer.from(JSON.stringify(next), 'utf8').toString('base64'); decode(nextRaw, origin); }
        catch { throw failure('INVALID_REQUEST', 'not_attempted'); }
        if (restoreFence) await fence('blocked');
        if (temporary) {
          memoryRecord = structuredClone(next); memoryReadable = true; notify(mutate); return;
        }
        try {
          const result = await request({ op: 'cas', expectedBase64: current.raw, nextBase64: nextRaw });
          if (restoreFence) await fence(digest(nextRaw), 'unknown');
          observed = true; lastRaw = nextRaw;
          if (result.status === 'committed') notify(mutate);
        } catch (error) {
          if (denied(error)) {
            // Only a proven non-write may become a Host-memory session. Lost ACKs never do.
            temporary = true; memoryRecord = structuredClone(next); memoryReadable = true;
            observed = false; lastRaw = undefined; notify(mutate); return;
          }
          // Conflict, denial or a lost ACK invalidates the owner's old snapshot.
          // No automatic reread/retry/write-back is permitted after a failed CAS.
          observed = false; lastRaw = undefined; notify();
          throw error;
        }
      });
    },
    async dispose() { closed = true; await queue; observed = false; lastRaw = undefined; memoryRecord = undefined; },
  });
}
