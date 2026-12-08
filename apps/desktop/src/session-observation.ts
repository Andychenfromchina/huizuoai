/** Opt-in desktop observation of one selected durable message. Identities stay inside the local selection filter. */
export const SESSION_OBSERVATION_ARGUMENT = '--dsh-session-observation='

/** Parse the exact sequence and SHA-256 selectors supplied by the operator when launching the desktop. */
export function sessionObservationTarget(value: string | undefined) {
  const match = value?.match(/^(0|[1-9]\d{0,15}):([0-9a-f]{64}):([0-9a-f]{64})$/u)
  if (!match || match[2] === undefined || match[3] === undefined
    || match[0] !== value || !Number.isSafeInteger(Number(match[1]))) return undefined
  return { sequence: Number(match[1]), sessionDigest: match[2], messageDigest: match[3] }
}

const recordFields = new Set(['stage', 'occurrence', 'source', 'ordinal', 'monotonicMs', 'timeOriginMs'])

const stages = new Set([
  'queued', 'queue-cancelled', 'queue-failed', 'dequeued', 'aborted-before-yield', 'yielded',
  'handle-disposed', 'generation-rejected', 'state-accepted', 'dom-committed', 'owner-changed',
])

/** Only these scalar fields cross IPC. Timings belong to the original renderer call, before digest resolution. */
export interface SessionObservationRecord {
  stage: string
  occurrence: number | null
  source: 'snapshot' | 'entry' | null
  ordinal: number
  monotonicMs: number
  timeOriginMs: number
}

/** Check the exact wire fields before recording an observation from the application frame. */
export function isSessionObservation(value: unknown): value is SessionObservationRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const r = value as Partial<SessionObservationRecord>
  const keys = Object.keys(r)
  return keys.length === recordFields.size && keys.every(key => recordFields.has(key))
    && typeof r.stage === 'string' && stages.has(r.stage)
    && (r.source === null || r.source === 'snapshot' || r.source === 'entry')
    && (r.occurrence === null || (typeof r.occurrence === 'number' && Number.isSafeInteger(r.occurrence) && r.occurrence >= 0))
    && (r.stage !== 'owner-changed' || (r.occurrence === null && r.source === null))
    && typeof r.ordinal === 'number' && Number.isSafeInteger(r.ordinal) && r.ordinal > 0
    && typeof r.monotonicMs === 'number' && Number.isFinite(r.monotonicMs) && r.monotonicMs >= 0
    && typeof r.timeOriginMs === 'number' && Number.isFinite(r.timeOriginMs) && r.timeOriginMs > 0
}
