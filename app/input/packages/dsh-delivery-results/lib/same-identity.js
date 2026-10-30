// Same-task identity comparison (owner decision, 28 Oct 2026). Shared by the Host, the delivery service and the
// local editing service, so every identity check normalises the same way.
//
// Only representation is repaired here, never facts:
//   - an absent key, undefined and null are the same fact;
//   - -0 is 0, and numbers are compared to the microsecond (16.279999999999998 and 16.28 are the same boundary);
//   - strings are compared in Unicode NFC (macOS file names can arrive decomposed);
//   - object key order does not matter; array order does;
//   - a bigint equals the same safe integer; a Date equals its ISO time; bytes compare by content;
//   - a Map compares by entries and a Set as an unordered collection.
// It never throws and never invokes a getter. Owner, request, source content and operation history are still
// compared value for value; money, posting and ownership checks do not use this helper.
import { createHash } from 'node:crypto';

export const NUMBER_DECIMALS = 6;
const SET_ORDER = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function canonicalNumber(value) {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toFixed(NUMBER_DECIMALS));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Canonical identity form. Plain JSON data in, plain JSON data out. */
export function canonicalIdentity(value, seen = new Set()) {
  if (value === undefined || value === null) return null;
  switch (typeof value) {
    case 'number': return canonicalNumber(value);
    case 'string': return value.normalize('NFC');
    case 'boolean': return value;
    case 'bigint': { const n = Number(value); return Number.isSafeInteger(n) && BigInt(n) === value ? n : value.toString(); }
    case 'function': case 'symbol': return null; // JSON drops these too
    default: break;
  }
  if (seen.has(value)) return '[cycle]';
  seen.add(value);
  try {
    if (value instanceof Date) { const time = value.getTime(); return Number.isNaN(time) ? 'Invalid Date' : value.toISOString(); }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView))
      return { $bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') };
    if (value instanceof ArrayBuffer) return { $bytes: Buffer.from(value).toString('hex') };
    if (value instanceof Map) {
      const entries = [...value.entries()].map(([k, v]) => [canonicalIdentity(k, seen), canonicalIdentity(v, seen)])
        .filter(([, v]) => v !== null).map(([k, v]) => [JSON.stringify(k), k, v]).sort((a, b) => SET_ORDER(a[0], b[0]));
      return { $map: entries.map(([, k, v]) => [k, v]) };
    }
    if (value instanceof Set) {
      const items = [...value].map(item => canonicalIdentity(item, seen)).map(item => [JSON.stringify(item), item])
        .sort((a, b) => SET_ORDER(a[0], b[0]));
      return { $set: items.map(([, item]) => item) };
    }
    if (Array.isArray(value)) return Array.from({ length: value.length }, (_, i) => readOwn(value, String(i), seen));
    const out = Object.create(null); // "__proto__" stays an ordinary key
    for (const key of Object.keys(value).sort()) {
      const item = readOwn(value, key, seen);
      if (item !== null) out[key] = item; // an absent key and a null/undefined key are the same fact
    }
    return out;
  } finally {
    seen.delete(value); // shared (non-cyclic) references compare normally
  }
}
function readOwn(value, key, seen) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return null;
  if (!('value' in descriptor)) return '[accessor]';
  return canonicalIdentity(descriptor.value, seen);
}

export const identityText = value => JSON.stringify(canonicalIdentity(value));
export const identityDigest = value => createHash('sha256').update(identityText(value)).digest('hex');
/** Deep equality under the canonical identity form. */
export const sameIdentity = (a, b) => identityText(a) === identityText(b);
