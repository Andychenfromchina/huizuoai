/**
 * stage1-r49a narrow dsh-session facade for the JSONL storage.ts focused
 * tests. Every value except the documented load-only double is re-exported
 * from the candidate's real defining module. `adoptSessionEvent` lives in the
 * heavyweight core/session index (cordis Service graph); no r49a-exercised
 * path calls it (materializeAppendBatch uses snapshotJsonValue;
 * assertContiguous is pure), so it is a load-only double — same category as
 * the r28 Session double.
 */
export { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '../../../packages/core/session/src/types.ts'
export { KNOWN_SESSION_EVENT_TYPES } from '../../../packages/core/session/src/known-event-types.ts'
export { snapshotAccountOwner } from '../../../packages/core/session/src/account-owner.ts'

/** Load-only double: never invoked by the r49a storage tests. */
export function adoptSessionEvent() {
  throw new Error('offline stub: adoptSessionEvent is not exercised by r49a storage tests')
}
