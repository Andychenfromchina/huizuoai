import fs from 'node:fs';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { dirname } from 'node:path';
import { poststartPaths } from './poststart-paths.js';

// Fixed, read-only FILE_CAS_PROOF. This is not the controller's shared handle,
// a kernel-held lease, session authorization, or a replay guard.
const LOCK_PATH = poststartPaths().lockPath;
const LOCK_PARENT = dirname(LOCK_PATH);
const MAX_BYTES = 4096;
const MAX_AGE_MS = 5 * 60 * 1000;
const SHA = /^[a-f0-9]{64}$/;
const TRANSACTION = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
const STAT_FIELDS = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink'];
const CONTENT_FIELDS = ['schema', 'transactionId', 'nonce', 'ownerPid', 'ownerUid',
  'lifecyclePlanSha256', 'controllerPlanSha256'];
const parsedProofs = new WeakSet();
const errorCodes = new WeakMap();
function raise(code) {
  const error = new Error(code);
  errorCodes.set(error, code);
  throw error;
}
const need = (ok, code) => { if (!ok) raise(code); };
export const lockErrorCode = error => errorCodes.get(error);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = value => typeof value === 'string' && SHA.test(value);

function exact(value, fields) {
  need(value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length
    && fields.every(field => Object.hasOwn(value, field)), 'LOCK_PROOF_FIELDS_INVALID');
}

function fresh(proof) {
  const now = Date.now();
  const observed = Date.parse(proof.observedAt), expires = Date.parse(proof.expiresAt);
  need(typeof proof.observedAt === 'string' && typeof proof.expiresAt === 'string'
    && Number.isFinite(observed) && Number.isFinite(expires)
    && new Date(observed).toISOString() === proof.observedAt
    && new Date(expires).toISOString() === proof.expiresAt
    && observed <= now && now - observed <= MAX_AGE_MS
    && expires > now && expires > observed && expires - observed <= MAX_AGE_MS,
  'LOCK_PROOF_NOT_FRESH');
}

/** Parse only; no filesystem access. Caller sends JSON.stringify(proof). */
export function parseLockProof(rawInput, config) {
  need(config?.enabled === true && typeof config.transactionId === 'string'
    && TRANSACTION.test(config.transactionId), 'POSTSTART_LOCK_PROOF_DISABLED_OR_UNBOUND');
  need(typeof rawInput === 'string' && Buffer.byteLength(rawInput, 'utf8') > 0
    && Buffer.byteLength(rawInput, 'utf8') <= MAX_BYTES, 'LOCK_PROOF_INPUT_SIZE');
  let proof;
  try { proof = JSON.parse(rawInput); } catch { raise('LOCK_PROOF_JSON_INVALID'); }
  // Reject duplicate keys and alternate encodings without a second JSON parser.
  need(rawInput.trim() === JSON.stringify(proof), 'LOCK_PROOF_COMPACT_JSON_REQUIRED');
  exact(proof, ['schema', 'candidateSha256', 'observedAt', 'expiresAt', 'lock']);
  need(proof.schema === 'baishang-poststart-lock-proof.v1' && hex(proof.candidateSha256),
    'LOCK_PROOF_SCHEMA_INVALID');
  exact(proof.lock, [...CONTENT_FIELDS, 'sha256', ...STAT_FIELDS]);
  const lock = proof.lock;
  need(lock.schema === 'baishang-production-lock.v1'
    && lock.transactionId === config.transactionId && hex(lock.nonce)
    && Number.isSafeInteger(lock.ownerPid) && lock.ownerPid > 0
    && Number.isSafeInteger(lock.ownerUid) && lock.ownerUid >= 0
    && hex(lock.lifecyclePlanSha256) && hex(lock.controllerPlanSha256) && hex(lock.sha256),
  'LOCK_PROOF_BINDING_INVALID');
  for (const field of STAT_FIELDS) {
    const value = lock[field];
    need(typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value)
      && BigInt(value) <= 18446744073709551615n, 'LOCK_PROOF_STAT_INVALID');
  }
  need(BigInt(lock.size) > 0n && BigInt(lock.size) <= BigInt(MAX_BYTES)
    && lock.mode === '33152' && lock.nlink === '1' && lock.uid === String(lock.ownerUid),
  'LOCK_PROOF_FILE_UNSAFE');
  fresh(proof);
  Object.freeze(lock); Object.freeze(proof); parsedProofs.add(proof);
  return proof;
}

function parentSnapshot(ownerUid) {
  const stat = fs.lstatSync(LOCK_PARENT, { bigint: true });
  need(stat.isDirectory() && !stat.isSymbolicLink()
    && fs.realpathSync(LOCK_PARENT) === LOCK_PARENT
    && (stat.uid === 0n || stat.uid === BigInt(ownerUid)) && (stat.mode & 0o22n) === 0n,
  'LOCK_PARENT_UNSAFE');
  return stat;
}

function boundStat(stat, lock) {
  need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n
    && (stat.mode & 0o7777n) === 0o600n && stat.uid === BigInt(lock.ownerUid)
    && STAT_FIELDS.every(field => typeof stat[field] === 'bigint'
      && stat[field].toString() === lock[field]), 'LOCK_FILE_CAS_DRIFT');
}

/** Fixed path/stdlib only. Repeat before AND after the bounded observation. */
export function assertLockProof(proof) {
  need(proof !== null && typeof proof === 'object' && parsedProofs.has(proof),
    'PARSED_LOCK_PROOF_REQUIRED');
  fresh(proof);
  const lock = proof.lock;
  need(typeof process.getuid === 'function' && process.getuid() === lock.ownerUid,
    'LOCK_OWNER_UID_MISMATCH');
  const parentBefore = parentSnapshot(lock.ownerUid);
  boundStat(fs.lstatSync(LOCK_PATH, { bigint: true }), lock);
  let fd;
  try {
    // NONBLOCK prevents a raced-in FIFO/device from blocking before fstat rejects it.
    fd = fs.openSync(LOCK_PATH, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    boundStat(fs.fstatSync(fd, { bigint: true }), lock);
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, length);
      need(Number.isSafeInteger(read) && read >= 0 && read <= buffer.length - length, 'LOCK_READ_INVALID');
      if (read === 0) break;
      length += read;
    }
    need(length > 0 && length <= MAX_BYTES && BigInt(length) === BigInt(lock.size), 'LOCK_FILE_SIZE_DRIFT');
    const bytes = buffer.subarray(0, length);
    need(hash(bytes) === lock.sha256, 'LOCK_FILE_SHA_MISMATCH');
    const text = bytes.toString('utf8');
    need(Buffer.from(text, 'utf8').equals(bytes), 'LOCK_FILE_UTF8_INVALID');
    let current;
    try { current = JSON.parse(text); } catch { raise('LOCK_FILE_JSON_INVALID'); }
    exact(current, CONTENT_FIELDS);
    need(CONTENT_FIELDS.every(field => current[field] === lock[field]), 'LOCK_FILE_CONTENT_MISMATCH');
    // Exactly the native seam's canonical, sorted, two-space JSON + newline.
    const canonical = JSON.stringify(Object.fromEntries(Object.keys(current).sort()
      .map(key => [key, current[key]])), null, 2) + '\n';
    need(text === canonical, 'LOCK_FILE_CANONICAL_REQUIRED');
    boundStat(fs.fstatSync(fd, { bigint: true }), lock);
    boundStat(fs.lstatSync(LOCK_PATH, { bigint: true }), lock);
    const parentAfter = parentSnapshot(lock.ownerUid);
    need(['dev', 'ino', 'uid', 'mode'].every(field => parentAfter[field] === parentBefore[field]),
      'LOCK_PARENT_CAS_DRIFT');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  fresh(proof);
  return Object.freeze({ status: 'FILE_CAS_PROOF', transactionId: lock.transactionId,
    nonce: lock.nonce, lockSha256: lock.sha256, observedAt: proof.observedAt, expiresAt: proof.expiresAt });
}
