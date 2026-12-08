/** Saved delivery retention and identity-based pagination without Session reads. */
export { projectScheduleOutcomes } from './delivery-outcomes.ts'
import { createHash } from 'node:crypto'
import type { ScheduleTask } from './storage.ts'
import type {
  DeliveryRetentionBounds, ScheduleDeliveryHistoryRequest, ScheduleDeliveryHistoryResult, ScheduleDeliveryReceipt,
} from './types.ts'

/**
 * Stable identity of the schedule definition, independent of the next delivery time.
 * @param task - Schedule whose authorization definition is being fingerprinted.
 * @returns Digest identifying the schedule definition used to authorize a delivery.
 */
export function scheduleVersion(task: ScheduleTask): string {
  const record = Object.fromEntries(Object.entries(task.record).filter(([key]) => key !== 'scheduledAt').sort(([a], [b]) => a.localeCompare(b)))
  return createHash('sha256').update(JSON.stringify({ record, target: task.target, createdAt: task.createdAt })).digest('hex')
}

/** Milliseconds in one day, the unit the retention window is stated in. */
const DAY_MS = 86_400_000

/**
 * Prepare one real inbox acknowledgment for the same task write as its status and target.
 * Prunes to the configured window and record cap here, on the only write path, so a task record does not grow
 * with every acknowledgment.
 *
 * @param task - Task supplying the immutable sent prompt and retained history.
 *
 * @param receipt - Acknowledgment obtained after successful Session flush.
 *
 * @param bounds - Configured retention window and record cap for the appended history.
 *
 * @param batchSize - Number of schedules sharing this delivery, when recorded.
 * @returns Receipt and retained history; the caller publishes them only after task persistence.
 */
export function appendDelivery(
  task: ScheduleTask,
  receipt: ScheduleDeliveryReceipt,
  bounds: DeliveryRetentionBounds,
  batchSize = 1,
): Required<Pick<ScheduleTask, 'lastDelivery' | 'deliveryHistory'>> {
  const history = task.deliveryHistory
  const targetVersion = task.target.kind === 'new_once'
    ? scheduleVersion({ ...task, target: { kind: 'session', sessionId: receipt.targetSessionId } }) : undefined
  const appended = [...history.records, { ...receipt, version: scheduleVersion(task), ...(targetVersion ? { targetVersion } : {}),
    ...(batchSize > 1 ? { batchSize } : {}), prompt: task.record.prompt }]
  const floor = Date.parse(receipt.deliveredAt) - bounds.days * DAY_MS
  const retained = appended
    .filter(record => Date.parse(record.deliveredAt) >= floor)
    .slice(-bounds.records)
  return {
    lastDelivery: receipt,
    deliveryHistory: {
      records: retained,
      earlierRecordsUnavailable: history.earlierRecordsUnavailable || retained.length !== appended.length,
      earlierRecordsPruned: history.earlierRecordsPruned || retained.length !== appended.length,
    },
  }
}

/**
 * Read one newest-first page in append order, independent of wall-clock ordering.
 * @param task - Task already selected by the caller.
 * @param request - Validated explicit page size and optional exclusive message cursor.
 * @param retention - Current configured limits shared with the delivery writer.
 * @returns Copied delivery records or a cursor-not-found result.
 */
export function deliveryHistoryPage(
  task: ScheduleTask, request: ScheduleDeliveryHistoryRequest, retention: DeliveryRetentionBounds,
): ScheduleDeliveryHistoryResult {
  const history = task.deliveryHistory
  const end = request.before === undefined
    ? history.records.length
    : history.records.findIndex(record => record.messageId === request.before)
  if (end === -1) return { id: request.id, code: 'delivery_cursor_not_found' }
  const start = Math.max(0, end - request.limit)
  const records = history.records.slice(start, end).reverse().map(({ prompt, ...receipt }) => ({
    ...receipt, ...(prompt === undefined ? {} : { prompt }),
  }))
  const oldest = records.at(-1)
  return {
    id: request.id, records, earlierRecordsUnavailable: history.earlierRecordsUnavailable,
    earlierRecordsPruned: history.earlierRecordsPruned, retention: { ...retention },
    ...(oldest !== undefined && start > 0 ? { nextBefore: oldest.messageId } : {}),
  }
}
