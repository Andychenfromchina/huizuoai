/** V4→V5 owner-header successor; no event coordinate or payload rewriting. */
import {
  SessionFormatError, SessionFormatUnsupportedMigrationError, isSessionFormatJsonObject, sessionFormatCount,
} from '@deepseek-ai/dsh-session-format'
import type {
  SessionFormatArtifact, SessionFormatCodec, SessionFormatCurrentEncoder, SessionFormatHeader,
  SessionFormatMigration, SessionFormatEvent, SessionFormatMigrationContext,
} from '@deepseek-ai/dsh-session-format'
import {
  releasedV4SessionFormatCodec, assertReleasedV4Header, restoreReleasedV4Artifact,
} from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { SOURCE_V4_EVENT_TYPES } from './source-event-types.ts'
export { releasedV4SessionFormatCodec } from '@deepseek-ai/dsh-session-format-v3-to-v4'

/** Reuse unchanged physical framing and header fields, with an explicit adjacent version. */
function asV4(header: unknown): SessionFormatHeader {
  if (!isSessionFormatJsonObject(header) || header['version'] !== 5) throw new SessionFormatError('expected format v5 header')
  return { ...header, version: 4 } as SessionFormatHeader
}

/** Validate V5 ownership and metadata without inferring any missing account owner. */
export function assertReleasedV5Header(header: unknown): asserts header is SessionFormatHeader {
  assertReleasedV4Header(asV4(header))
}

/** V5 uses the existing compact-row framing and immutable-generation encoder. */
export const releasedV5SessionFormatCodec = Object.freeze({
  version: 5,
  decodeHeader(value: unknown) {
    return { ...releasedV4SessionFormatCodec.decodeHeader(asV4(value)), version: 5 }
  },
  createDecoder(value, recovery) {
    const decoder = releasedV4SessionFormatCodec.createDecoder(asV4(value), recovery)
    return { ...decoder, header: { ...decoder.header, version: 5 } }
  },
  encodeHeader(header, inheritedEventCount) {
    assertReleasedV5Header(header)
    return { ...releasedV4SessionFormatCodec.encodeHeader(asV4(header), inheritedEventCount), version: 5 }
  },
  encodeEvent: releasedV4SessionFormatCodec.encodeEvent,
} satisfies SessionFormatCodec & SessionFormatCurrentEncoder)

const deliveryType = 'session-log-deepseek/delivery-accepted'
/** Validate a generation's active watermark before it becomes historical. */
function activeDeliveryId(event: SessionFormatEvent, currentVersion: 4 | 5): string | undefined {
  if (event.type !== deliveryType) return undefined
  const data = event.data
  if (!isSessionFormatJsonObject(data)) throw new SessionFormatError('delivery-accepted data must be an object')
  const version = sessionFormatCount(data['sessionFormatVersion'] === undefined ? 0 : data['sessionFormatVersion'], 'delivery sessionFormatVersion')
  if (version !== currentVersion) return undefined
  const throughSeq = sessionFormatCount(data['throughSeq'], 'delivery throughSeq')
  if (throughSeq >= event.seq) throw new SessionFormatError('delivery throughSeq must precede its marker')
  const id = data['sessionId']
  if (typeof id !== 'string' || id.length === 0) throw new SessionFormatError('delivery requires a nonempty Session id')
  return id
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
    const id = activeDeliveryId(event, 5)
    if (id !== undefined && !(artifact.header.parentSession !== undefined && event.seq < artifact.inheritedEventCount)
      && id !== artifact.header.id) throw new SessionFormatError('current-generation delivery marker names the wrong Session')
  }
  // The released restorer checks unknown required records; retain only this known name for admission,
  // then mask its version to historical for the relationship pass without mutating stored records.
  const events = artifact.events.map(event => {
    if (event.type !== deliveryType || !knownEventTypes.has(deliveryType) || !isSessionFormatJsonObject(event.data)) return event
    return { ...event, data: { ...event.data, sessionFormatVersion: 0 } }
  })
  const restored = restoreReleasedV4Artifact({ ...artifact, header: asV4(artifact.header), events }, knownEventTypes)
  return { ...restored, header: artifact.header,
    events: restored.events.map((event, index) => event.type === deliveryType ? artifact.events[index] as SessionFormatEvent : event) }
}

/** Identity event conversion with per-artifact counters and exact inherited cut. */
export const sessionFormatV4ToV5 = Object.freeze({
  name: 'session-format-v4-to-v5',
  fromVersion: 4,
  toVersion: 5,
  migrateHeader(header) {
    assertReleasedV4Header(header)
    return { ...header, version: 5 }
  },
  validateTargetHeader: assertReleasedV5Header,
  createStage(input) {
    let count = 0
    let lastInheritedMarker: number | undefined
    let foreignDeliverySeq: number | undefined
    const transformEvent = (event: SessionFormatEvent, context: SessionFormatMigrationContext): void => {
      if (event.seq !== count++) throw new SessionFormatError('v4-to-v5 requires dense source events')
      if (!SOURCE_V4_EVENT_TYPES.has(event.type) && event['ignorable'] !== true) {
        throw new SessionFormatUnsupportedMigrationError('v4-to-v5 unknown required event: ' + event.type)
      }
      const deliveryId = activeDeliveryId(event, 4)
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

