import { createHash } from 'node:crypto';

const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => { throw Object.assign(new Error(code), { code }); }

/** One idempotent writer for every delivery-card completion path. No generation, publication or billing capability. */
export function createCardWriter({ readVersion, commit }) {
  if (typeof readVersion !== 'function' || typeof commit !== 'function') fail('CARD_WRITER_CONFIG_INVALID');
  return Object.freeze({ writeCard: (fill, options = {}) => writeCard(fill, { readVersion, commit, signal: options.signal }) });
}

export async function writeCard(fill, { readVersion, commit, signal }) {
  signal?.throwIfAborted();
  if (!object(fill) || !object(fill.key) || !text(fill.key.accountKey) || !text(fill.key.taskId)
    || !Number.isSafeInteger(fill.key.version) || fill.key.version < 1 || !text(fill.workId)
    || !text(fill.operationId) || !/^[a-f0-9]{64}$/u.test(fill.requestDigest ?? '') || !object(fill.payload)
    || typeof readVersion !== 'function' || typeof commit !== 'function') fail('CARD_FILL_INVALID');
  const current = await readVersion(fill, { signal });
  signal?.throwIfAborted();
  if (current?.complete) return { workId: fill.workId, version: fill.key.version, status: 'ALREADY_DELIVERED', revision: current.revision };
  if (fill.expectedCardRevision !== undefined && current?.revision !== fill.expectedCardRevision) fail('CARD_REVISION_CHANGED');
  const fillDigest = fill.fillDigest ?? digest({ key: fill.key, workId: fill.workId, operationId: fill.operationId,
    requestDigest: fill.requestDigest, kind: fill.kind ?? 'FILLED', missing: fill.missing ?? [], payload: fill.payload });
  if (current?.fillDigest === fillDigest) return { workId: fill.workId, version: fill.key.version, status: 'ALREADY_DELIVERED', revision: current.revision };
  const eventId = fill.eventId ?? `delivery-${fillDigest.slice(0, 40)}`;
  const at = fill.at ?? new Date().toISOString();
  if (!text(at) || !Number.isFinite(Date.parse(at))) fail('CARD_FILL_INVALID');
  const input = { eventId, operationId: fill.operationId, workId: fill.workId, version: fill.key.version,
    kind: 'media_completed', at, requestDigest: fill.requestDigest,
    payload: { ...fill.payload, delivery: { kind: fill.kind ?? 'FILLED', missing: fill.missing ?? [], evidence: fill.evidence ?? [] } } };
  const result = await commit(input, { signal, fill });
  signal?.throwIfAborted();
  return { ...result, fillDigest };
}
