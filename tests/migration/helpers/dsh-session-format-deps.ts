/**
 * stage1-r28 narrow REAL facade for '@deepseek-ai/dsh-session' in offline
 * node --test runs. Every value re-exported here is the candidate's real
 * implementation, re-exported from its defining module so the JSONL format
 * domain tests exercise true code without loading the whole Session runtime
 * (cordis/scope/llm). The one exception is the Session class itself: the
 * catalog's installed-validation module imports it at link time, but
 * format.ts drives restore with validation:'transformed', which never reaches
 * Session.fromRestore — so Session is a load-only double that throws on any
 * use, exactly like the v4-to-v5 offline hooks' dsh-llm double.
 */
export { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '../../../packages/core/session/src/types.ts'
export { KNOWN_SESSION_EVENT_TYPES } from '../../../packages/core/session/src/known-event-types.ts'
export { SessionAdmissionRejectedError, snapshotAccountOwner } from '../../../packages/core/session/src/account-owner.ts'

/** Load-only double: throws if any code path actually touches Session. */
export class Session {
  constructor() { throw new Error('offline stub: Session is not exercised by r28 jsonl format tests') }

  static fromRestore(): never { throw new Error('offline stub: Session.fromRestore is not exercised by r28 jsonl format tests') }
}
