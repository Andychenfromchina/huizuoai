/** Durable Host-wide Schedule tasks, independently of Session activation. */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MessageId } from '@deepseek-ai/dsh-llm/brand'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { decodeScheduleRecord } from './domain.ts'
import type { ScheduleDeliveryRecord, ScheduleId, ScheduleRecord, ScheduleTarget } from './types.ts'

const recordSchema = z.unknown().transform((value, context): ScheduleRecord => {
  try {
    return decodeScheduleRecord(value)
  } catch (error: unknown) {
    context.addIssue({ code: 'custom', message: String(error) })
  }
  return z.NEVER
})

/** Canonical millisecond UTC instant with a four-digit year. */
const instantSchema = z.iso.datetime({ precision: 3 }).refine(value => !value.startsWith('0000-'), {
  message: 'Expected a canonical four-digit-year UTC calendar instant',
})

/** Identity of one delivered inbox message: non-empty, without surrounding whitespace. */
const messageIdSchema = z.string().min(1).refine(value => value.trim() === value).transform(MessageId)

/** Non-empty saved Session identity. */
const sessionIdSchema = z.string().min(1).transform(SessionId)

/** Identity of one Run now action: a short client-chosen token. */
const runIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u)

const deliveryReceiptSchema = z.object({
  scheduledAt: instantSchema,
  deliveredAt: instantSchema,
  messageId: messageIdSchema,
  targetSessionId: sessionIdSchema.optional(),
  origin: z.literal('manual').exactOptional(),
  runId: runIdSchema.exactOptional(),
}).strict()

const deliveryHistorySchema = z.object({
  records: z.array(deliveryReceiptSchema.extend({
    prompt: z.string().exactOptional(), version: z.string().regex(/^[a-f0-9]{64}$/u).exactOptional(),
    targetVersion: z.string().regex(/^[a-f0-9]{64}$/u).exactOptional(), batchSize: z.number().int().min(2).exactOptional(),
  }).strict()),
  earlierRecordsUnavailable: z.boolean(),
  earlierRecordsPruned: z.boolean().default(false),
}).strict().refine(history => new Set(history.records.map(record => record.messageId)).size === history.records.length, {
  message: 'Delivery history message identities must be unique within a task',
})

const createSpecSchema = z.object({
  cwd: z.string().min(1).exactOptional(),
  agentPreset: z.string().min(1).exactOptional(),
}).strict()

const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: sessionIdSchema }).strict(),
  z.object({ kind: z.literal('new_once'), sessionId: sessionIdSchema.optional(), create: createSpecSchema.default({}) }).strict(),
  z.object({ kind: z.literal('new'), create: createSpecSchema.default({}) }).strict(),
])

/** Verified member that created the task; rows saved before ownership was recorded carry none. */
const accountOwnerSchema = z.object({ platformOrigin: z.string().min(1), memberId: z.string().min(1) }).strict()

const channelsAccountBinding = z.object({
  version: z.string().regex(/^[a-f0-9]{64}$/u), revision: z.uuid(),
  accountId: z.string().regex(/^[A-Za-z0-9_.-]{2,64}$/u), displayName: z.string().min(1).max(120),
}).strict()

/** Stable reservation for a task without a saved destination; reads never allocate or persist a Session. */
function defaultSessionId(id: ScheduleId): SessionId {
  return SessionId(`session-schedule-${createHash('sha256').update(id).digest('hex')}`)
}

/**
 * Version-2 task schema accepting version-1 rows. New metadata is optional on disk. An explicit target
 * ignores the former Session binding; a missing target uses that binding or a stable create-once destination.
 * Normal decoding does not write. The next edit or delivery writes this current shape without `sessionId`.
 */
export const scheduleTaskSchema = z.object({
  record: recordSchema,
  sessionId: z.unknown().optional(),
  target: targetSchema.optional(),
  involvedSessionIds: z.array(sessionIdSchema).optional(),
  accountOwner: accountOwnerSchema.optional(),
  /** Member-confirmed Channels identity for this exact definition; excluded from ordinary catalog entries and reminders. */
  channelsReadAccount: z.union([
    channelsAccountBinding.extend({ sourceIntentId: z.string().min(1), sourceReceiptId: z.string().min(1) }),
    channelsAccountBinding.extend({ observation: z.object({
      kind: z.literal('checkBrowser'), platform: z.literal('wechat_channels'), status: z.enum(['READY', 'CANNOT_PUBLISH']),
      accountOwner: accountOwnerSchema, planId: z.string().min(1), sessionId: sessionIdSchema,
      version: channelsAccountBinding.shape.version, accountId: channelsAccountBinding.shape.accountId, checkedAt: instantSchema,
    }).strict() }),
  ]).optional(),
  generationBinding: z.object({
    version: z.string().regex(/^[a-f0-9]{64}$/u), defaultId: z.string().nullable(),
    profiles: z.array(z.object({
      id: z.string(), name: z.string(), revision: z.string(), model: z.string(), endpoint: z.string().nullable(),
    }).strict()),
    roles: z.array(z.object({ id:z.string(), updatedAt:z.string() }).strict()),
  }).strict().optional(),
  status: z.enum(['active', 'paused', 'ended', 'inactive']).default('active'),
  createdAt: instantSchema.optional(),
  updatedAt: instantSchema.optional(),
  lastDelivery: deliveryReceiptSchema.optional(),
  deliveryHistory: deliveryHistorySchema.optional(),
  pendingDelivery: z.object({ targetSessionId: sessionIdSchema }).strict().optional(),
  /** Reserved timed enqueue, distinct from a per-run Session reservation or a manual Run now. */
  pendingOccurrence: z.object({
    targetSessionId: sessionIdSchema, messageId: messageIdSchema, occurrenceAt: instantSchema,
    nextScheduledAt: instantSchema.exactOptional(), batchSize: z.number().int().min(2).exactOptional(),
  }).strict().optional(),
  /**
   * Every identified Run now action this task accepted, oldest first. It is the authority for "this action already
   * has its run": display history is pruned, this is not. An entry gains its message when one is created for it
   * (written before the message is enqueued) and its acknowledgment once the receipt is saved.
   */
  manualRuns: z.array(z.object({
    runId: runIdSchema,
    messageId: messageIdSchema.exactOptional(),
    scheduledAt: instantSchema.exactOptional(),
    promptSha256: z.string().regex(/^[a-f0-9]{64}$/u).exactOptional(),
    deliveredAt: instantSchema.exactOptional(),
  }).strict()).refine(runs => new Set(runs.map(run => run.runId)).size === runs.length, {
    message: 'Run now action identities must be unique within a task',
  }).optional(),
}).strict().transform(({ sessionId, target: savedTarget, lastDelivery, deliveryHistory, ...task }, context) => {
  const binding = savedTarget === undefined && sessionId !== undefined ? sessionIdSchema.safeParse(sessionId) : undefined
  if (binding?.success === false) {
    context.addIssue({ code: 'custom', path: ['sessionId'], message: 'A missing target requires a valid stored Session binding' })
    return z.NEVER
  }
  const target: ScheduleTarget = savedTarget === undefined
    ? binding?.success === true
      ? { kind: 'session', sessionId: binding.data }
      : { kind: 'new_once', sessionId: defaultSessionId(task.record.id), create: {} }
    : savedTarget.kind === 'new_once'
      ? { ...savedTarget, sessionId: savedTarget.sessionId ?? defaultSessionId(task.record.id) }
      : savedTarget
  const account = task.channelsReadAccount
  if (account && 'observation' in account) {
    const source = account.observation
    if (source.planId !== task.record.id || source.version !== account.version || source.accountId !== account.accountId
      || target.kind !== 'session' || source.sessionId !== target.sessionId || !isDeepStrictEqual(source.accountOwner, task.accountOwner)) {
      context.addIssue({ code: 'custom', path: ['channelsReadAccount', 'observation'], message: 'Observed account must match the confirmed plan and its owner' })
      return z.NEVER
    }
  }
  const hasReceiptTarget = savedTarget === undefined
    ? binding?.success === true
    : savedTarget.kind !== 'new' && savedTarget.sessionId !== undefined
  const receipts = [lastDelivery, ...(deliveryHistory?.records ?? [])]
  if (!hasReceiptTarget && receipts.some(value => value !== undefined && value.targetSessionId === undefined)) {
    context.addIssue({ code: 'custom', message: 'A saved delivery without an existing destination must name its target Session' })
    return z.NEVER
  }
  const receipt = <T extends z.infer<typeof deliveryReceiptSchema>>(value: T): T & { targetSessionId: SessionId } => {
    if (value.targetSessionId !== undefined) return { ...value, targetSessionId: value.targetSessionId }
    /* v8 ignore next -- the receipt-destination validation above rejects this combination before normalization. */
    if (target.kind === 'new') throw new Error('A delivery to a fresh Session must name its target Session')
    return { ...value, targetSessionId: target.sessionId }
  }
  const last = lastDelivery === undefined ? undefined : receipt(lastDelivery)
  const history: {
    records: ScheduleDeliveryRecord[]
    earlierRecordsUnavailable: boolean
    earlierRecordsPruned: boolean
  } = deliveryHistory === undefined
    ? { records: last === undefined ? [] : [last], earlierRecordsUnavailable: true, earlierRecordsPruned: false }
    : { ...deliveryHistory, records: deliveryHistory.records.map(value => receipt(value)) }
  return {
    ...task,
    target,
    status: task.status === 'inactive' ? 'ended' as const : task.status,
    involvedSessionIds: task.involvedSessionIds ?? (target.kind === 'new' ? [] : [target.sessionId]),
    ...(last === undefined ? {} : { lastDelivery: last }),
    deliveryHistory: history,
  }
}).refine((task) => {
  const latest = task.deliveryHistory.records.at(-1)
  if (latest === undefined) return task.lastDelivery === undefined
  const { prompt: _prompt, version: _version, targetVersion: _targetVersion, batchSize: _batchSize, ...receipt } = latest
  return isDeepStrictEqual(receipt, task.lastDelivery)
}, {
  message: 'Last delivery must match the latest saved delivery receipt',
})

/** Persistent task value; a delivery receipt does not record model execution completion. */
export type ScheduleTask = z.infer<typeof scheduleTaskSchema>

/** Authoritative Host tasks retain their domain, backend routing, and envelope; v2 also reads v1 without startup writes. */
export const scheduleDomain = defineDomain({
  name: 'schedule', version: 2, compatibleVersions: [1],
  tables: { tasks: domainTable<ScheduleId, ScheduleTask>(scheduleTaskSchema) },
})
