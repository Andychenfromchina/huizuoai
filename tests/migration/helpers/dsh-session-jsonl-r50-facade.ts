/**
 * stage1-r50 narrow dsh-session facade for the JSONL index.ts G-B read-surface
 * admission tests. Same union as the r49b facade, plus a structural Session
 * double: the catalog's installed-validation seam (restoreCurrentHeader /
 * restoreCurrentArtifact) calls Session.fromRestore when a V4 header migrates,
 * which the r49b throw-on-use double cannot survive. This double validates the
 * envelope only (version/id/createdAt/events array); deep Session-level header
 * and event validation is covered against the real Session by the golden
 * sessions suite (tests/migration/golden/sessions) and the v4-to-v5 package
 * tests. `adoptSessionEvent` remains a load-only double: the r50 paths never
 * adopt append batches through core/session.
 */
export { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '../../../packages/core/session/src/types.ts'
export { KNOWN_SESSION_EVENT_TYPES } from '../../../packages/core/session/src/known-event-types.ts'
export { snapshotAccountOwner } from '../../../packages/core/session/src/account-owner.ts'

/**
 * Minimal structural double for append-batch adoption: the jsonl decode path
 * runs validateStoredEvents, which adopts every decoded event. Real adoption
 * (message invariants, surface metadata, deep freeze) is covered against the
 * real core/session by the golden sessions suite; this double checks the
 * envelope only.
 */
export function adoptSessionEvent(event) {
  if (typeof event?.type !== 'string' || event.type.length === 0) {
    throw new Error('r50 adoptSessionEvent double: event type must be a non-empty string')
  }
  if (!Number.isSafeInteger(event.seq)) throw new Error('r50 adoptSessionEvent double: event seq must be a safe integer')
  return event
}

/**
 * Structural double for the catalog's installed-validation seam; see the module
 * header for the coverage boundary. Session construction stays forbidden.
 */
export class Session {
  constructor() { throw new Error('offline stub: Session construction is not exercised by r50 jsonl tests') }

  static fromRestore(id, events, header, inheritedEventCount, mode) {
    if (header.version !== 5) throw new Error(`r50 Session double: expected a v5 header, got v${header.version}`)
    if (typeof header.id !== 'string' || header.id.length === 0) throw new Error('r50 Session double: header id must be a non-empty string')
    if (!Number.isSafeInteger(header.createdAt)) throw new Error('r50 Session double: header createdAt must be a safe integer')
    if (!Array.isArray(events)) throw new Error('r50 Session double: events must be an array')
    return { id, events, header, inheritedEventCount, mode }
  }
}
