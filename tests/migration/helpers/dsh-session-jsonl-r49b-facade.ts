/**
 * stage1-r49b narrow dsh-session facade for the JSONL index.ts G-A admission
 * tests. Union of the r28 and r49a facades: every value except the two
 * documented load-only doubles is re-exported from the candidate's real
 * defining module. `adoptSessionEvent` (append-batch adoption) and `Session`
 * (core/session runtime) are never invoked by the r49b paths — create/open
 * here exercise headers and empty logs only — so both are load-only doubles
 * that throw on any use.
 */
export { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '../../../packages/core/session/src/types.ts'
export { KNOWN_SESSION_EVENT_TYPES } from '../../../packages/core/session/src/known-event-types.ts'
export { snapshotAccountOwner } from '../../../packages/core/session/src/account-owner.ts'

/** Load-only double: never invoked by the r49b index admission tests. */
export function adoptSessionEvent() {
  throw new Error('offline stub: adoptSessionEvent is not exercised by r49b index admission tests')
}

/** Load-only double: throws if any code path actually touches Session. */
export class Session {
  constructor() { throw new Error('offline stub: Session is not exercised by r49b index admission tests') }

  static fromRestore(): never { throw new Error('offline stub: Session.fromRestore is not exercised by r49b index admission tests') }
}
