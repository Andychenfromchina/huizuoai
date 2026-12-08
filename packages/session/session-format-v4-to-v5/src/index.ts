/** V4→V5 owner-header successor; no event coordinate or payload rewriting. */
import {
  SessionFormatError, SessionFormatUnsupportedMigrationError, isSessionFormatJsonObject,
} from '@deepseek-ai/dsh-session-format'
import type {
  SessionFormatArtifact, SessionFormatCodec, SessionFormatCurrentEncoder, SessionFormatHeader,
  SessionFormatMigration, SessionFormatEvent, SessionFormatJsonObject, SessionFormatMigrationContext, SessionFormatRecovery,
} from '@deepseek-ai/dsh-session-format'
import {
  releasedV4SessionFormatCodec as nativeV4SessionFormatCodec, assertReleasedV4Header, restoreReleasedV4Artifact, validateDeliveryAccepted,
} from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { SOURCE_V4_EVENT_TYPES } from './source-event-types.ts'

/**
 * Validate the ownership block that V5 adds to the released header fields. A
 * missing owner is never inferred; a present owner carries exactly one
 * canonical platform origin and one non-empty member id.
 */
function assertV5AccountOwner(owner: unknown): asserts owner is SessionFormatJsonObject | undefined {
  if (owner === undefined) return
  if (!isSessionFormatJsonObject(owner) || Object.keys(owner).length !== 2
    || typeof owner['platformOrigin'] !== 'string' || typeof owner['memberId'] !== 'string'
    || !owner['memberId'] || /\s|[\u0000-\u001f\u007f]/u.test(owner['memberId'])) {
    throw new SessionFormatError('format v5 accountOwner must contain only platformOrigin and a non-empty memberId')
  }
  const url = URL.parse(owner['platformOrigin'])
  if (url === null || url.origin !== owner['platformOrigin']
    || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new SessionFormatError('format v5 accountOwner platformOrigin must be a canonical HTTPS or loopback HTTP origin')
  }
}

/** Admit only the ownership extension written by the member V4 producer; all other V4 fields retain native validation. */
function withoutV4AccountOwner(value: unknown): unknown {
  if (!isSessionFormatJsonObject(value)) return value
  assertV5AccountOwner(value['accountOwner'])
  const physical = { ...value }
  delete physical['accountOwner']
  return physical
}

/** Reattach the previously validated owner after the native V4 decoder accepts every remaining field. */
function withV4AccountOwner(value: unknown, header: SessionFormatHeader): SessionFormatHeader {
  if (!isSessionFormatJsonObject(value)) return header
  const owner = value['accountOwner']
  if (owner === undefined) return header
  assertV5AccountOwner(owner)
  return { ...header, accountOwner: owner }
}

/** V4's physical framing plus the member ownership extension retained by the V5 successor. */
export const releasedV4SessionFormatCodec = Object.freeze({
  ...nativeV4SessionFormatCodec,
  decodeHeader(value: unknown) {
    const decoded = nativeV4SessionFormatCodec.decodeHeader(withoutV4AccountOwner(value))
    return withV4AccountOwner(value, decoded)
  },
  createDecoder(value: unknown, recovery: SessionFormatRecovery) {
    const decoder = nativeV4SessionFormatCodec.createDecoder(withoutV4AccountOwner(value), recovery)
    return { ...decoder, header: withV4AccountOwner(value, decoder.header) }
  },
} satisfies SessionFormatCodec)

/**
 * Drop the V5-only ownership block and the explicit version so the unchanged
 * released V4 validation and physical framing apply to every remaining field.
 */
function asReleasedV4(header: unknown): SessionFormatHeader {
  if (!isSessionFormatJsonObject(header) || header['version'] !== 5) throw new SessionFormatError('expected format v5 header')
  const value: Record<string, unknown> = { ...header, version: 4 }
  delete value['accountOwner']
  return value as SessionFormatHeader
}

/**
 * Validate V5 ownership and metadata without inferring any missing account owner.
 * @param header - Header value read from persisted session data.
 * @returns Narrows the value to a released session header after its checks succeed.
 */
export function assertReleasedV5Header(header: unknown): asserts header is SessionFormatHeader {
  const accountOwner = isSessionFormatJsonObject(header) ? header['accountOwner'] : undefined
  assertReleasedV4Header(asReleasedV4(header))
  assertV5AccountOwner(accountOwner)
}

/** Reattach the V5 ownership block and explicit version to one decoded V4 header. */
function asReleasedV5(value: unknown, decoded: SessionFormatHeader): SessionFormatHeader {
  if (!isSessionFormatJsonObject(value)) throw new SessionFormatError('expected format v5 header')
  const accountOwner = value['accountOwner']
  assertV5AccountOwner(accountOwner)
  const header: SessionFormatHeader = {
    ...decoded, version: 5,
    ...accountOwner === undefined ? {} : { accountOwner },
  }
  assertReleasedV5Header(header)
  return header
}

/** V5 uses the existing compact-row framing and immutable-generation encoder; ownership stays at this layer. */
export const releasedV5SessionFormatCodec = Object.freeze({
  version: 5,
  decodeHeader(value: unknown) {
    return asReleasedV5(value, releasedV4SessionFormatCodec.decodeHeader(asReleasedV4(value)))
  },
  createDecoder(value, recovery) {
    const decoder = releasedV4SessionFormatCodec.createDecoder(asReleasedV4(value), recovery)
    return { ...decoder, header: asReleasedV5(value, decoder.header) }
  },
  encodeHeader(header, inheritedEventCount) {
    assertReleasedV5Header(header)
    const accountOwner = header['accountOwner']
    return {
      ...releasedV4SessionFormatCodec.encodeHeader(asReleasedV4(header), inheritedEventCount),
      version: 5,
      ...accountOwner === undefined ? {} : { accountOwner },
    }
  },
  encodeEvent: releasedV4SessionFormatCodec.encodeEvent,
} satisfies SessionFormatCodec & SessionFormatCurrentEncoder)

const deliveryType = 'session-log-deepseek/delivery-accepted'
/** Omit only the legacy Ark result's own-run presentation pointer; never mutate stored events. */
function projectLegacyArkCommandSources(artifact: SessionFormatArtifact, knownEventTypes: ReadonlySet<string>): SessionFormatArtifact {
  if (!knownEventTypes.has('command/run') || !knownEventTypes.has('command/done')) return artifact
  const runs = new Map<string, SessionFormatEvent | null>()
  for (const event of artifact.events) {
    if (event.type !== 'command/run' || !isSessionFormatJsonObject(event.data)) continue
    const id = event.data['commandId']
    if (typeof id === 'string') runs.set(id, runs.has(id) ? null : event)
  }
  let events: SessionFormatEvent[] | undefined
  for (const [index, event] of artifact.events.entries()) {
    if (event.type !== 'command/done' || !isSessionFormatJsonObject(event.data)) continue
    const data = event.data
    const id = data['commandId']
    const sourceSeq = data['sourceEventSeq']
    if (data['kind'] !== 'success' || typeof id !== 'string'
      || typeof sourceSeq !== 'number' || !Number.isSafeInteger(sourceSeq)
      || sourceSeq < 0 || Object.is(sourceSeq, -0) || sourceSeq >= event.seq) continue
    const run = runs.get(id)
    if (run == null || run.seq !== sourceSeq || !isSessionFormatJsonObject(run.data)
      || run.data['name'] !== 'generate-current'
      || typeof run.data['args'] !== 'string' || !/^start ([0-9a-f-]{36})$/u.test(run.data['args'].trim())
      || !isSessionFormatJsonObject(run.data['source']) || run.data['source']['kind'] !== 'user') continue
    const projectedData = { ...data }
    delete projectedData['sourceEventSeq']
    events ??= [...artifact.events]
    events[index] = { ...event, data: projectedData }
  }
  return events === undefined ? artifact : { ...artifact, events }
}

/**
 * Restore unchanged V4 relationships; delivery watermarks remain generation-scoped.
 * @param artifact - detached complete V5 artifact.
 * @param knownEventTypes - installed vocabulary, including ignorable local diagnostics.
 * @returns validated artifact; prior-generation delivery watermarks are never relabelled.
 */
export function restoreReleasedV5Artifact(artifact: SessionFormatArtifact, knownEventTypes: ReadonlySet<string>): SessionFormatArtifact {
  assertReleasedV5Header(artifact.header)
  // V4 relationship validation must not treat historical v4 watermarks as active v5 coordinates.
  for (const event of artifact.events) {
    if (event.type !== deliveryType || !knownEventTypes.has(deliveryType)) continue
    const id = validateDeliveryAccepted(event, 5)
    if (id !== undefined && !(artifact.header.parentSession !== undefined && event.seq < artifact.inheritedEventCount)
      && id !== artifact.header.id) throw new SessionFormatError('current-generation delivery marker names the wrong Session')
  }
  // The released restorer checks unknown required records; retain only this known name for admission,
  // then mask its version to historical for the relationship pass without mutating stored records.
  const events = artifact.events.map((event) => {
    if (event.type !== deliveryType || !knownEventTypes.has(deliveryType) || !isSessionFormatJsonObject(event.data)) return event
    return { ...event, data: { ...event.data, sessionFormatVersion: 0 } }
  })
  // Legacy Ark own-run presentation pointers predate the released sourceEventSeq rule; detach
  // only those pointers before the unchanged V4 relationship pass, exactly as the R71 reader did.
  const projected = projectLegacyArkCommandSources({ ...artifact, events }, knownEventTypes)
  const restored = restoreReleasedV4Artifact({ ...projected, header: asReleasedV4(artifact.header) }, knownEventTypes)
  return { ...restored, header: artifact.header,
    events: restored.events.map((event, index) => event.type === deliveryType ? artifact.events[index] as SessionFormatEvent : event) }
}

const v4JobFields = ['jobId', 'owner', 'kind', 'label', 'startedAt', 'toolCall']
const v4SettledFields = [...v4JobFields, 'finishedAt', 'status', 'cause', 'producerReported', 'detail']

function hasOnlyFields(object: SessionFormatJsonObject, fields: readonly string[]): boolean {
  return Object.keys(object).every(key => fields.includes(key))
}

/** Validate the closed log-only roots registered after the original V4 source pin. */
function reviewedV4SourceEvent(event: SessionFormatEvent): boolean {
  const { type, data } = event
  if (type !== 'job/registered' && type !== 'job/settled' && type !== 'working-directory/change') return false
  const invalid = () => new SessionFormatError('invalid released v4 record: ' + type)
  if (!hasOnlyFields(event, ['type', 'seq', 'time', 'data', 'ignorable'])
    || event['ignorable'] !== undefined && event['ignorable'] !== true || !isSessionFormatJsonObject(data)) throw invalid()
  if (type === 'working-directory/change') {
    if (typeof data['cwd'] !== 'string' || !hasOnlyFields(data, ['cwd'])) throw invalid()
    return true
  }
  if (!hasOnlyFields(data, type === 'job/registered' ? v4JobFields : v4SettledFields)
    || !['jobId', 'owner', 'kind', 'label'].every(key => typeof data[key] === 'string')
    || !Number.isFinite(data['startedAt'])) throw invalid()
  const toolCall = data['toolCall']
  if (toolCall !== undefined && (!isSessionFormatJsonObject(toolCall)
    || !hasOnlyFields(toolCall, ['callId', 'rootCallId'])
    || typeof toolCall['callId'] !== 'string' || typeof toolCall['rootCallId'] !== 'string')) throw invalid()
  if (type === 'job/settled' && (!Number.isFinite(data['finishedAt'])
    || !['completed', 'failed', 'killed'].some(value => value === data['status'])
    || !['producer', 'kill', 'teardown'].some(value => value === data['cause'])
    || typeof data['producerReported'] !== 'boolean'
    || data['detail'] !== undefined && typeof data['detail'] !== 'string')) throw invalid()
  return true
}

/** Identity event conversion with per-artifact counters and exact inherited cut. */
export const sessionFormatV4ToV5 = Object.freeze({
  name: 'session-format-v4-to-v5',
  fromVersion: 4,
  toVersion: 5,
  migrateHeader(header) {
    const decoded = withoutV4AccountOwner(header)
    assertReleasedV4Header(decoded)
    return withV4AccountOwner(header, { ...(decoded as SessionFormatHeader), version: 5 })
  },
  validateTargetHeader: assertReleasedV5Header,
  createStage(input) {
    let count = 0
    let lastInheritedMarker: number | undefined
    let foreignDeliverySeq: number | undefined
    const transformEvent = (event: SessionFormatEvent, context: SessionFormatMigrationContext): void => {
      if (event.seq !== count++) throw new SessionFormatError('v4-to-v5 requires dense source events')
      if (!SOURCE_V4_EVENT_TYPES.has(event.type) && !reviewedV4SourceEvent(event) && event['ignorable'] !== true) {
        throw new SessionFormatUnsupportedMigrationError('v4-to-v5 unknown required event: ' + event.type)
      }
      const deliveryId = validateDeliveryAccepted(event, 4)
      if (event.type === deliveryType && isSessionFormatJsonObject(event.data) && event.data['sessionFormatVersion'] === 5) {
        throw new SessionFormatUnsupportedMigrationError('format v4 delivery marker claims target format v5')
      }
      if (deliveryId !== undefined && deliveryId !== input.sourceHeader.id) foreignDeliverySeq = event.seq
      if (event.type === 'session/end-seed' && isSessionFormatJsonObject(event.data) && event.data['inherited'] === true) lastInheritedMarker = event.seq
      context.emitEvent(event)
    }
    return {
      ...input.sourceInheritedEventCount === undefined ? {} : { headerInheritedEventCount: input.sourceInheritedEventCount },
      transformEvent,
      transformRun(run, context) { for (const event of run.expand()) transformEvent(event, context) },
      finish() {
        const cut = input.sourceInheritedEventCount ?? (input.sourceHeader.isSeeded ? lastInheritedMarker : 0)
        if (cut === undefined || cut > count || input.sourceHeader.isSeeded && cut !== lastInheritedMarker) {
          throw new SessionFormatError('v4-to-v5 inherited cut is missing or inconsistent')
        }
        if (foreignDeliverySeq !== undefined && (input.sourceHeader.parentSession === undefined || foreignDeliverySeq >= cut)) {
          throw new SessionFormatError('current-generation delivery marker names the wrong Session')
        }
        return cut
      },
    }
  },
} satisfies SessionFormatMigration)
