/**
 * stage1-r49a narrow dsh-session-persistence facade for the JSONL storage.ts
 * focused tests. Every value is the candidate's real implementation,
 * re-exported from its defining module (errors.ts / storage-contract.ts /
 * revision.ts); the heavyweight service index (cordis Service base class) is
 * not loaded because storage.ts never imports it.
 */
export {
  SessionAdmissionRejectedError,
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionFormatUnsupportedError,
  SessionHandleClosedError,
  SessionOwnershipLostError,
  SessionPersistenceCorruptionError,
  SessionPersistenceNotFoundError,
  SessionReadOnlyError,
} from '../../../packages/session/session-persistence/src/errors.ts'
export { assertContiguous, materializeAppendBatch } from '../../../packages/session/session-persistence/src/storage-contract.ts'
export { SessionPersistenceRevision } from '../../../packages/session/session-persistence/src/revision.ts'
