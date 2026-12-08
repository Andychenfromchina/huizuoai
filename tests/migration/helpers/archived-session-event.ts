/** Read one JSON fixture event through the same envelope checks used when restoring a Session. */
import { assertSessionEventEnvelope } from '../../../packages/core/session/src/event-envelope.ts'
import type { SessionEvent } from '../../../packages/core/session/src/types.ts'

/**
 * Read a stored event without renumbering its sequence in a partial history window.
 * @param event - decoded JSON fixture record.
 * @param index - record position within the archived window.
 * @returns the validated event with its original sequence, time and payload.
 */
export function archivedSessionEvent(event: unknown, index: number): SessionEvent {
  assertSessionEventEnvelope(event, index)
  return event
}
