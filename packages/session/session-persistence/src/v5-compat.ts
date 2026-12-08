/**
 * Internal, explicitly configured V4/V5 logical-artifact compatibility reader.
 * This is not a physical JSONL codec: it performs no filesystem access, Session
 * construction, activation, tail repair, or successor-generation publication.
 * @module @deepseek-ai/dsh-session-persistence/v5-compat
 */

import { isAbsolute } from 'node:path'

/** Lossless JSON value retained by the compatibility reader. */
export type SessionCompatibilityJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly SessionCompatibilityJsonValue[]
  | SessionCompatibilityJsonObject

/** Lossless JSON object retained by the compatibility reader. */
export interface SessionCompatibilityJsonObject {
  readonly [key: string]: SessionCompatibilityJsonValue
}

/** Persistent membership identity; credentials and login epochs are never stored. */
export interface AccountOwner {
  readonly platformOrigin: string
  readonly memberId: string
}

/** Validated V5 logical header produced by an explicit compatibility read. */
export interface V5CompatibilityHeader {
  readonly version: 5
  readonly id: string
  readonly createdAt: number
  readonly cwd?: string
  readonly parentSession?: string
  readonly isSeeded: boolean
  readonly origin?: 'subagent'
  readonly delegationDepth: number
  readonly agentPreset?: string
  readonly accountOwner?: AccountOwner
}

/** One retained logical event; payload semantics remain owned by the installed plugins. */
export interface V5CompatibilityEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: SessionCompatibilityJsonValue
  readonly surfaceOp?: SessionCompatibilityJsonValue
  readonly sourceEventSeqs?: SessionCompatibilityJsonValue
  readonly ignorable?: true
}

/** Stable refusal categories that do not expose account identifiers. */
export type SessionV5CompatibilityRefusal =
  | 'MALFORMED_ARTIFACT'
  | 'UNSUPPORTED_VERSION'
  | 'MIGRATION_REQUIRED'
  | 'OWNER_REQUIRED'
  | 'OWNER_MISMATCH'
  | 'UNKNOWN_REQUIRED_EVENT'

/** A fail-closed logical-artifact compatibility refusal. */
export class SessionV5CompatibilityError extends Error {
  override readonly name = 'SessionV5CompatibilityError'
  /** Stable category describing why a historical session could not be loaded. */
  readonly reason: SessionV5CompatibilityRefusal

  /** @param reason - stable refusal category without credential or member values. */
  constructor(reason: SessionV5CompatibilityRefusal, message: string) {
    super(message)
    this.reason = reason
  }
}

/** Explicit policies for one detached read; there is no implicit V4 upgrade. */
export interface V5CompatibilityReadOptions {
  /**
   * `v5-only` refuses V4 before reading events. `v4-to-v5` changes only the
   * returned in-memory header version and never publishes or rewrites a source.
   */
  readonly migration: 'v5-only' | 'v4-to-v5'
  /** Installed event vocabulary. Unknown required records refuse; ignorable records are retained. */
  readonly knownEventTypes: ReadonlySet<string>
  /**
   * Verified caller identity. Absence permits only an ownerless historical
   * artifact and never assigns one. A present identity must exactly match.
   */
  readonly accountOwner?: AccountOwner
}

/** Detached, read-only V5 snapshot with no live Session or persistence handle. */
export interface V5CompatibilitySnapshot {
  readonly kind: 'detached-read-only'
  readonly sourceVersion: 4 | 5
  readonly migrated: boolean
  readonly ownership: 'account-owner' | 'unowned'
  readonly header: V5CompatibilityHeader
  readonly inheritedEventCount: number
  readonly events: readonly V5CompatibilityEvent[]
}

const headerFields = new Set([
  'version',
  'id',
  'createdAt',
  'cwd',
  'parentSession',
  'isSeeded',
  'origin',
  'delegationDepth',
  'agentPreset',
  'accountOwner',
])
const requiredHeaderFields = ['version', 'id', 'createdAt', 'isSeeded', 'delegationDepth']
const eventFields = new Set(['type', 'seq', 'time', 'data', 'surfaceOp', 'sourceEventSeqs', 'ignorable'])

function refuse(reason: SessionV5CompatibilityRefusal, message: string): never {
  throw new SessionV5CompatibilityError(reason, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Reflect.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function requireRecord(value: unknown, subject: string): Record<string, unknown> {
  if (!isRecord(value)) refuse('MALFORMED_ARTIFACT', `${subject} must be a plain JSON object`)
  return value
}

function checkedEventTypes(value?: ReadonlySet<string> | null): ReadonlySet<string> {
  if (!(value instanceof Set) && typeof value?.has !== 'function') {
    refuse('MALFORMED_ARTIFACT', 'knownEventTypes must be a read-only set of installed event types')
  }
  return value
}

function requireCount(value: unknown, subject: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
    refuse('MALFORMED_ARTIFACT', `${subject} must be a non-negative safe integer`)
  }
  return value
}

/** Clone durable JSON without dropping record fields or accepting non-JSON values. */
function cloneJson(value: unknown, active = new Set<object>()): SessionCompatibilityJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      refuse('MALFORMED_ARTIFACT', 'session data contains a non-finite number or negative zero')
    }
    return value
  }
  if (typeof value !== 'object') refuse('MALFORMED_ARTIFACT', 'session data is not losslessly JSON-serializable')
  if (active.has(value)) refuse('MALFORMED_ARTIFACT', 'session data contains a circular reference')
  active.add(value)
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length || Object.getOwnPropertySymbols(value).length !== 0) {
      refuse('MALFORMED_ARTIFACT', 'session data contains a sparse or extended array')
    }
    const copy = value.map((item, index) => {
      if (!Object.hasOwn(value, index)) refuse('MALFORMED_ARTIFACT', 'session data contains a sparse array')
      return cloneJson(item, active)
    })
    active.delete(value)
    return Object.freeze(copy)
  }
  const record = requireRecord(value, 'session data')
  if (Object.getOwnPropertySymbols(record).length !== 0) {
    refuse('MALFORMED_ARTIFACT', 'session data contains symbol-keyed fields')
  }
  const copy: Record<string, SessionCompatibilityJsonValue> = {}
  for (const [key, item] of Object.entries(record)) copy[key] = cloneJson(item, active)
  active.delete(value)
  return Object.freeze(copy)
}

/**
 * Snapshot a persisted owner without assigning an owner to historical records.
 * @param value - optional stored or verified caller ownership metadata.
 * @returns a detached frozen owner, or undefined only when ownership is absent.
 */
export function snapshotAccountOwner(value: unknown): AccountOwner | undefined {
  if (value === undefined) return undefined
  const owner = requireRecord(value, 'accountOwner')
  if (Object.keys(owner).length !== 2
    || typeof owner['platformOrigin'] !== 'string'
    || typeof owner['memberId'] !== 'string'
    || owner['memberId'].length === 0
    || /\s|[\u0000-\u001f\u007f]/u.test(owner['memberId'])) {
    refuse('MALFORMED_ARTIFACT', 'accountOwner must contain only platformOrigin and a non-empty memberId')
  }
  const platformOrigin = owner['platformOrigin']
  const memberId = owner['memberId']
  const url = URL.parse(platformOrigin)
  if (url === null || url.origin !== platformOrigin
    || !(url.protocol === 'https:'
      || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    refuse('MALFORMED_ARTIFACT', 'accountOwner platformOrigin must be a canonical HTTPS or loopback HTTP origin')
  }
  return Object.freeze({ platformOrigin, memberId })
}

/** Validate and detach only the released V4/V5 logical header fields. */
function restoreHeader(header: Record<string, unknown>, sourceVersion: 4 | 5): V5CompatibilityHeader {
  const missing = requiredHeaderFields.find(key => !Object.hasOwn(header, key))
  if (missing !== undefined) refuse('MALFORMED_ARTIFACT', `session header lacks required field ${missing}`)
  const unexpected = Object.keys(header).find(key => !headerFields.has(key))
  if (unexpected !== undefined) refuse('MALFORMED_ARTIFACT', `session header has unexpected field ${unexpected}`)
  if (header['version'] !== sourceVersion) refuse('MALFORMED_ARTIFACT', 'session header version changed during restore')

  const id = header['id']
  if (typeof id !== 'string') refuse('MALFORMED_ARTIFACT', 'session header id must be a string')
  const isSeeded = header['isSeeded']
  if (typeof isSeeded !== 'boolean') refuse('MALFORMED_ARTIFACT', 'session header isSeeded must be boolean')
  const cwd = header['cwd']
  if (cwd !== undefined && (typeof cwd !== 'string' || !isAbsolute(cwd))) {
    refuse('MALFORMED_ARTIFACT', 'session header cwd must be an absolute path')
  }
  const parentSession = header['parentSession']
  if (parentSession !== undefined && typeof parentSession !== 'string') {
    refuse('MALFORMED_ARTIFACT', 'session header parentSession must be a string')
  }
  const origin = header['origin']
  if (origin !== undefined && origin !== 'subagent') {
    refuse('MALFORMED_ARTIFACT', 'session header origin must be subagent')
  }
  const agentPreset = header['agentPreset']
  if (agentPreset !== undefined && typeof agentPreset !== 'string') {
    refuse('MALFORMED_ARTIFACT', 'session header agentPreset must be a string')
  }
  const createdAt = requireCount(header['createdAt'], 'session header createdAt')
  const delegationDepth = requireCount(header['delegationDepth'], 'session header delegationDepth')
  const accountOwner = snapshotAccountOwner(header['accountOwner'])

  type MutableHeader = { -readonly [K in keyof V5CompatibilityHeader]: V5CompatibilityHeader[K] }
  const restored: MutableHeader = { version: 5, id, createdAt, isSeeded, delegationDepth }
  if (cwd !== undefined) restored.cwd = cwd
  if (parentSession !== undefined) restored.parentSession = parentSession
  if (origin !== undefined) restored.origin = origin
  if (agentPreset !== undefined) restored.agentPreset = agentPreset
  if (accountOwner !== undefined) restored.accountOwner = accountOwner
  return Object.freeze(restored)
}

/** Validate the fixed envelope before retaining every event and payload field. */
function restoreEvent(
  value: unknown,
  index: number,
  knownEventTypes: ReadonlySet<string>,
): V5CompatibilityEvent {
  const event = requireRecord(value, `session event at index ${index}`)
  const unexpected = Object.keys(event).find(key => !eventFields.has(key))
  if (unexpected !== undefined) {
    refuse('MALFORMED_ARTIFACT', `session event at index ${index} has unexpected field ${unexpected}`)
  }
  if (Object.getOwnPropertySymbols(event).length !== 0) {
    refuse('MALFORMED_ARTIFACT', `session event at index ${index} contains symbol-keyed fields`)
  }
  if (typeof event['type'] !== 'string'
    || event['seq'] !== index
    || typeof event['time'] !== 'number'
    || !Number.isSafeInteger(event['time'])
    || event['data'] === undefined
    || event['ignorable'] !== undefined && event['ignorable'] !== true) {
    refuse('MALFORMED_ARTIFACT', `session event at index ${index} has an invalid envelope or non-dense seq`)
  }
  if (!knownEventTypes.has(event['type']) && event['ignorable'] !== true) {
    refuse('UNKNOWN_REQUIRED_EVENT', `session event type ${JSON.stringify(event['type'])} at seq ${index} is unknown and required`)
  }
  return Object.freeze({
    type: event['type'],
    seq: index,
    time: event['time'],
    data: cloneJson(event['data']),
    ...event['surfaceOp'] === undefined ? {} : { surfaceOp: cloneJson(event['surfaceOp']) },
    ...event['sourceEventSeqs'] === undefined ? {} : { sourceEventSeqs: cloneJson(event['sourceEventSeqs']) },
    ...event['ignorable'] === undefined ? {} : { ignorable: event['ignorable'] },
  })
}

/**
 * Restore one decoded V4/V5 logical artifact under explicit migration and
 * ownership policies. Version and ownership are checked before the event array
 * is read. The returned records are detached and deeply frozen; source records,
 * compaction/source references, fork cuts, subagent descriptors, and unknown
 * ignorable payloads are retained without interpretation or activation.
 *
 * This small slice does not prove physical JSONL framing, compression, complete
 * plugin payload validation, live Session restoration, or migration publication.
 * @param input - decoded logical artifact with header, events, and inheritedEventCount.
 * @param options - required migration policy, installed event vocabulary, and optional verified owner.
 * @returns a detached V5 snapshot; V4 conversion exists only in this snapshot.
 */
export function readV5CompatibilitySnapshot(
  input: unknown,
  options: V5CompatibilityReadOptions,
): V5CompatibilitySnapshot {
  const { migration } = options
  if (!['v5-only', 'v4-to-v5'].includes(migration)) {
    refuse('MALFORMED_ARTIFACT', 'an explicit v5-only or v4-to-v5 migration policy is required')
  }
  const knownEventTypes = checkedEventTypes(options.knownEventTypes)
  const callerOwner = snapshotAccountOwner(options.accountOwner)
  const artifact = requireRecord(input, 'session artifact')
  const rawHeader = requireRecord(artifact['header'], 'session header')
  const version = rawHeader['version']
  if (typeof version !== 'number' || !Number.isSafeInteger(version)) {
    refuse('MALFORMED_ARTIFACT', 'session header version must be an integer')
  }
  if (version > 5) refuse('UNSUPPORTED_VERSION', 'session uses a future format; refusing before reading events')
  if (version !== 4 && version !== 5) refuse('UNSUPPORTED_VERSION', 'session format is outside this V4/V5 compatibility slice')
  if (version === 4 && migration === 'v5-only') {
    refuse('MIGRATION_REQUIRED', 'V4 input requires an explicit v4-to-v5 read policy')
  }

  const header = restoreHeader(rawHeader, version)
  let ownership: V5CompatibilitySnapshot['ownership']
  if (callerOwner === undefined) {
    if (header.accountOwner !== undefined) {
      refuse('OWNER_REQUIRED', 'owned session requires a verified account owner before reading events')
    }
    ownership = 'unowned'
  } else {
    if (header.accountOwner?.platformOrigin !== callerOwner.platformOrigin
      || header.accountOwner.memberId !== callerOwner.memberId) {
      refuse('OWNER_MISMATCH', 'session owner does not match the verified caller; refusing before reading events')
    }
    ownership = 'account-owner'
  }

  if (!Array.isArray(artifact['events'])) refuse('MALFORMED_ARTIFACT', 'session events must be an array')
  const events = artifact['events'].map((event, index) => restoreEvent(event, index, knownEventTypes))
  const inheritedEventCount = requireCount(artifact['inheritedEventCount'], 'session inheritedEventCount')
  if (inheritedEventCount > events.length) {
    refuse('MALFORMED_ARTIFACT', 'session inheritedEventCount exceeds its events')
  }
  if (!header.isSeeded && inheritedEventCount !== 0) {
    refuse('MALFORMED_ARTIFACT', 'unseeded session must have an inheritedEventCount of zero')
  }
  let lastInheritedMarker: number | undefined
  for (const event of events) {
    if (event.type !== 'session/end-seed' || !knownEventTypes.has(event.type) || !isRecord(event.data)) continue
    if (event.data['inherited'] === true) lastInheritedMarker = event.seq
  }
  if (header.isSeeded && lastInheritedMarker !== inheritedEventCount) {
    refuse('MALFORMED_ARTIFACT', 'seeded session inherited cut disagrees with its final inherited marker')
  }
  if (!header.isSeeded && lastInheritedMarker !== undefined) {
    refuse('MALFORMED_ARTIFACT', 'unseeded session contains an inherited marker')
  }
  return Object.freeze({
    kind: 'detached-read-only' as const,
    sourceVersion: version,
    migrated: version === 4,
    ownership,
    header,
    inheritedEventCount,
    events: Object.freeze(events),
  })
}
