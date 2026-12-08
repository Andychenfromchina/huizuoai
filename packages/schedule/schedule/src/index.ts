/** Host-wide durable reminders and shared human/model management. */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import z from '@deepseek-ai/schemastery'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { RemoteError, TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import { SessionId as toSessionId, type SessionId } from '@deepseek-ai/dsh-session'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { ScheduleRuntime, type ScheduleRuntimeLimits } from './runtime.ts'
import { scheduleDomain, scheduleTaskSchema, type ScheduleTask } from './storage.ts'
import { SessionAdmissionRejectedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { deliveryHistoryPage, projectScheduleOutcomes, scheduleVersion } from './delivery-history.ts'
import { formatScheduleChangeNotice, isChannelsReadLookup } from './reminder-occurrences.ts'
import { createScheduleRecord, updateScheduleRecord } from './update.ts'
import {
  ScheduleInputError, ScheduleId, MIN_EVERY_INTERVAL_SECONDS,
} from './domain.ts'
import type {
  ScheduleChannelsAccountRequest, ScheduleChannelsAccountResult, ScheduleConflictResult, ScheduleNotFoundResult,
  ScheduleCatalogEntry, ScheduleCreateRequest, ScheduleDeleteInactiveResult, ScheduleDeliveryHistoryRequest,
  ScheduleDeliveryHistoryResult, ScheduleDeliveryRecord, ScheduleEditRequest, ScheduleEditResult, ScheduleListRequest,
  ScheduleListResult, SchedulePatch, ScheduleRecord, ScheduleRunRequest, ScheduleRunResult, ScheduleSessionCreateSpec,
  ScheduleTarget, ScheduleTargetRequest, ScheduleViewRequest, ScheduleViewResult,
} from './types.ts'
type BindingInput<T> = T extends object ? Omit<T, 'version' | 'revision'> : never

export type * from './client.ts'
export { scheduleDomain } from './storage.ts'
export type { ScheduleTask } from './storage.ts'
export type { RecurringOccurrence } from './domain.ts'
export { formatScheduleLocalTime } from './domain.ts'
export {
  MIN_EVERY_INTERVAL_SECONDS,
  MAX_TITLE_LENGTH,
  REQUIRED_TITLE_MESSAGE,
  ScheduleId,
  ScheduleInputError,
  ScheduleLogError,
  canonicalizeCronExpression,
  createAfterScheduleRecord,
  createAtScheduleRecord,
  createEveryScheduleRecord,
  createDailyScheduleRecord,
  createWeeklyScheduleRecord,
  createCronScheduleRecord,
  decodeScheduleRecord,
  isRecurringScheduleRecord,
  normalizeWeekdays,
  parseCronInput,
  parseWeeklyInput,
  renderReminderFraming,
  renderRecurringReminderBatchFraming,
  resolveEveryOccurrence,
  resolveDailyOccurrence,
  resolveWeeklyOccurrence,
  resolveCronOccurrence,
  resolveRecurringOccurrence,
  scheduleTitle,
  weeklyTime,
} from './domain.ts'


declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Read the member-owned generation settings when this production schedule is authored.
     * @mode serial
     * @param owner - Member who owns the schedule and its settings.
     * @param prompt - Instruction saved in the production schedule.
     */
    'schedule/generation-settings'(owner: NonNullable<ScheduleTask['accountOwner']>, prompt: string): Promise<Omit<NonNullable<ScheduleTask['generationBinding']>, 'version'> | undefined>
    /**
     * Resolve the card's account against its member-owned definition and platform evidence.
     * @mode serial
     * @param request - Card action in the original Session.
     */
    'schedule/channels-account'(request: ScheduleChannelsAccountRequest): Promise<ScheduleChannelsAccountResult>
    /**
     * Restore a reminder's Session through its embedding's owning controller.
     * Call next() to use the Web Session controller.
     * @param sessionId - Original Session receiving the reminder.
     * @mode waterfall
     */
    'schedule/resolve-agent'(sessionId: SessionId, next: () => Promise<Agent>): Promise<Agent>
    /**
     * A membership display revision changed.
     * @mode emit
     * @param event - credential-free display generation update.
     */
    'membership-session/display-updated'(event: { revision: number }): void
  }
  interface Context {
    /** Durable Host-wide reminder management. */
    schedule: ScheduleService
  }
}

/** Configuration for the Host Schedule domain. */
export interface Config {
  /**
   * Delivery-history window retained per task, in days; omission defaults to 30.
   * Pruning happens when an acknowledgment is appended, and `lastDelivery` is always retained.
   */
  deliveryHistoryDays?: number
  /**
   * Retained delivery records per task; omission defaults to 200. The older of this
   * cap and the window wins, and the newest records survive.
   */
  deliveryHistoryRecords?: number
  /**
   * Shortest spacing, in seconds, from the occurrence of one delivery to the next delivery of one task whose target
   * creates a Session at every delivery; omission defaults to 60. Timed and manual deliveries both wait for it.
   */
  newSessionIntervalSeconds?: number
}

/** Retained delivery-history window applied when the deployment states none. */
const DEFAULT_DELIVERY_HISTORY_DAYS = 30

/** Retained delivery-history record cap applied when the deployment states none. */
const DEFAULT_DELIVERY_HISTORY_RECORDS = 200

/** Spacing between Session-creating deliveries of one task applied when the deployment states none. */
const DEFAULT_NEW_SESSION_INTERVAL_SECONDS = 60

/** Page size of a task list request that states none. */
export const DEFAULT_LIST_LIMIT = 100

/** Largest page size of one task list request. */
export const MAX_LIST_LIMIT = 500

/** Stable refusal text for a target Session that a delegated child owns. */
const SUBAGENT_SESSION_REFUSAL = 'This Session belongs to subagent routing, which never receives reminder delivery.'

type ChannelsReadAccountResult = ScheduleConflictResult | ScheduleNotFoundResult | {
  readonly id: ScheduleRecord['id']
  readonly sessionId: SessionId
  readonly version: string
  readonly bindingRevision: string | null
  readonly accountId: string | null
  readonly displayName: string | null
  readonly record: ScheduleRecord
  readonly target: ScheduleTarget
}

/** Management change announced to involved Sessions. */
type ScheduleChangeKind = 'created' | 'updated' | 'deleted'

/** Keep actionable schedules first and pagination stable across equal timestamps. */
function compareEntries(left: ScheduleCatalogEntry, right: ScheduleCatalogEntry): number {
  const status = Number(left.status !== 'active') - Number(right.status !== 'active')
  if (status !== 0) return status
  if (left.status === 'active' && right.status === 'active') {
    return left.scheduledAt.localeCompare(right.scheduledAt) || left.id.localeCompare(right.id)
  }
  const leftRecent = left.lastDelivery?.deliveredAt ?? left.updatedAt ?? left.createdAt ?? left.scheduledAt
  const rightRecent = right.lastDelivery?.deliveredAt ?? right.updatedAt ?? right.createdAt ?? right.scheduledAt
  return rightRecent.localeCompare(leftRecent) || left.id.localeCompare(right.id)
}

/**
 * Resolve the page bounds of a task list request.
 * @param request - Activity filter and optional page bounds.
 * @returns Page size and number of sorted tasks to skip.
 * @throws ScheduleInputError when `limit` is outside 1 through 500 or `offset` is not a non-negative integer.
 */
function resolveListPage(request: ScheduleListRequest): { readonly limit: number; readonly offset: number } {
  const limit = request.limit ?? DEFAULT_LIST_LIMIT
  const offset = request.offset ?? 0
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT || !Number.isSafeInteger(offset) || offset < 0) {
    throw new ScheduleInputError('invalid_rule', `limit must be 1-${MAX_LIST_LIMIT} and offset must be a non-negative integer.`)
  }
  return { limit, offset }
}

/** Preserve stable Schedule validation codes across the Remote transport. */
function throwRemoteScheduleInput(error: unknown): never {
  if (error instanceof ScheduleInputError) {
    throw new RemoteError('schedule/input-invalid', error.message, { code: error.code })
  }
  throw error
}

/** Active tasks that deliver to one existing Session. */
function activeSessionTasks(domain: Domain<typeof scheduleDomain>, sessionId: SessionId): ScheduleTask[] {
  return [...domain.table('tasks').entries()]
    .map(([, task]) => task)
    .filter(task => task.status === 'active' && task.target.kind !== 'new' && task.target.sessionId === sessionId)
}

/**
 * Copy the present creation values of a requested destination.
 * @param spec - Requested creation values; omission uses the Host defaults.
 * @returns Creation values without absent members.
 */
function createSpec(spec: ScheduleSessionCreateSpec | undefined): ScheduleSessionCreateSpec {
  if (spec?.cwd === '' || spec?.agentPreset === '') {
    throw new ScheduleInputError('invalid_rule', 'target create cwd and agentPreset must be non-empty when present.')
  }
  return {
    ...(spec?.cwd === undefined ? {} : { cwd: spec.cwd }),
    ...(spec?.agentPreset === undefined ? {} : { agentPreset: spec.agentPreset }),
  }
}

/**
 * Add the acting Session and the existing or reserved target Session to the involved Sessions.
 * @param actorSessionId - Session of the acting Agent, or undefined for a human caller.
 * @param target - Destination after the change.
 * @param previous - Sessions involved before the change.
 * @returns Involved Sessions in first-involvement order.
 */
function involved(actorSessionId: SessionId | undefined, target: ScheduleTarget, previous: readonly SessionId[]): SessionId[] {
  const ids = new Set(previous)
  if (actorSessionId !== undefined) ids.add(actorSessionId)
  if (target.kind !== 'new') ids.add(target.sessionId)
  return [...ids]
}

/** Change time strictly after the stored one, so `expectedUpdatedAt` detects every later change across clock rollback. */
function revisedAt(task: ScheduleTask, now: number): string {
  return new Date(Math.max(now, (task.updatedAt === undefined ? now : Date.parse(task.updatedAt) + 1))).toISOString()
}

/** Apply one atomic edit through the same timing evaluator as creation. */
function revisedTask(
  current: ScheduleTask, patch: SchedulePatch, target: ScheduleTarget | undefined,
  actorSessionId: SessionId | undefined, now: number,
): ScheduleTask {
  const nextTarget = target ?? current.target
  const resume = patch.active === true && (current.pendingOccurrence === undefined || current.status !== 'active')
  const record = updateScheduleRecord(current.record, patch, now, resume)
  const changedRule = !isDeepStrictEqual({ ...record, title: current.record.title, prompt: current.record.prompt }, current.record)
  const updatedAt = revisedAt(current, now)
  const retargeted = target !== undefined && !isDeepStrictEqual(target, current.target)
  let status = current.status
  if (patch.active === false) status = 'paused'
  else if (patch.active === true || changedRule && current.status === 'ended') status = 'active'
  const { pendingDelivery, pendingOccurrence, channelsReadAccount, ...kept } = current
  return scheduleTaskSchema.parse({
    ...kept, record, target: nextTarget,
    ...(channelsReadAccount && channelsReadAccount.version === scheduleVersion(
      { ...current, record, target: nextTarget },
    ) ? { channelsReadAccount } : {}),
    involvedSessionIds: involved(actorSessionId, nextTarget, current.involvedSessionIds), status, updatedAt,
    ...(pendingDelivery === undefined || changedRule || retargeted ? {} : { pendingDelivery }),
    ...(pendingOccurrence && !retargeted && status === current.status && isDeepStrictEqual(record, current.record) ? {
      pendingOccurrence } : {}),
  })
}

/**
 * Shared management service; reads and management writes never activate a Session, and only delivery creates or
 * resumes one.
 *
 * `sessionPersistence` supplies header-only target validation and the `session/flush`
 * listener that acknowledges durable inbox delivery through `ctx.sessions.flush()`.
 */
export class ScheduleService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'storageDomain', 'sessionPersistence']

  static Config: z<Config> = z.object({
    deliveryHistoryDays: z.number().step(1).min(1).max(3650).default(DEFAULT_DELIVERY_HISTORY_DAYS),
    deliveryHistoryRecords: z.number().step(1).min(1).max(10_000).default(DEFAULT_DELIVERY_HISTORY_RECORDS),
    newSessionIntervalSeconds: z.number().step(1).min(MIN_EVERY_INTERVAL_SECONDS).max(604_800)
      .default(DEFAULT_NEW_SESSION_INTERVAL_SECONDS),
  })

  /** Resolved retention and admission limits shared with the runtime that appends acknowledgments. */
  private readonly limits: ScheduleRuntimeLimits
  private readonly ready: Promise<Domain<typeof scheduleDomain>>
  private readonly initialized: PromiseLike<unknown>
  private chain: Promise<unknown> = Promise.resolve()
  private notifications: Promise<void> = Promise.resolve()
  private runtime: ScheduleRuntime | undefined
  private resolveWebAgent: ((sessionId: SessionId) => Promise<Agent>) | undefined
  private stopping = false

  /**
   * @param ctx - Host services owning storage, dispatch, and Session restoration.
   * @param config - Validated delivery-history retention and new-Session admission configuration.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'schedule')
    ctx.inject(['sessionController'], (webCtx) => {
      webCtx.effect(() => {
        this.resolveWebAgent = async (sessionId) => {
          const resolved = await webCtx.sessionController.resolveAgent(sessionId)
          if ('error' in resolved) throw resolved.error
          return resolved.agent
        }
        // Resume overdue tasks when the Web activation provider becomes ready.
        this.runtime?.requestDrive()
        return () => { this.resolveWebAgent = undefined }
      })
    })
    // A delivery refused for the signed-in member stays due without a timer; a sign-in change is its next attempt.
    ctx.on('membership-session/display-updated', () => { this.runtime?.requestDrive() })
    this.limits = {
      retention: {
        days: config.deliveryHistoryDays ?? DEFAULT_DELIVERY_HISTORY_DAYS,
        records: config.deliveryHistoryRecords ?? DEFAULT_DELIVERY_HISTORY_RECORDS,
      },
      newSessionIntervalMs: (config.newSessionIntervalSeconds ?? DEFAULT_NEW_SESSION_INTERVAL_SECONDS) * 1_000,
    }
    this.ready = ctx.storageDomain.open(scheduleDomain).then(async (domain) => {
      try {
        for (const [key, task] of domain.table('tasks').entries()) {
          if (key !== task.record.id) {
            throw new Error(`schedule: stored task key "${key}" differs from record id "${task.record.id}"`)
          }
        }
      } catch (error: unknown) {
        // The open failure is the actionable error; a rejecting close must not replace it.
        try {
          await domain.close()
        } catch (closeError: unknown) {
          ctx.logger.warn(`schedule: closing the domain after an open failure failed: ${String(closeError)}`)
        }
        throw error
      }
      return domain
    })
    this.initialized = ctx.effect(async () => {
      const domain = await this.ready
      let cleanup: () => Promise<void>
      try {
        cleanup = ctx.effect(() => async () => {
          this.stopping = true
          await this.runtime?.dispose()
          await this.chain // The chain contains failures after returning them to their callers.
          await this.notifications // Each notice contains its own delivery failure.
          await domain.close()
        })
      } catch (error) {
        this.stopping = true
        await domain.close()
        throw error
      }
      const tasks = domain.table('tasks')
      this.runtime = new ScheduleRuntime(ctx,
        () => [...tasks.entries()].map(([, task]) => task),
        work => this.serialize(work),
        async (task, notify = true) => {
          await tasks.put(task.record.id, scheduleTaskSchema.parse(task))
          if (notify) this.emitChanged()
        },
        () => { this.emitChanged() },
        this.limits,
        (sessionId) => {
          if (this.resolveWebAgent === undefined) throw new Error('schedule: no Session activation provider')
          return this.resolveWebAgent(sessionId)
        })
      this.runtime.requestDrive()
      return cleanup
    })
    // Host tasks outlive their Session's Agent, so archive admission reads the
    // stored rows rather than a live runtime: an idle Session that an active task
    // still targets refuses the archive, and an archiving stop deletes those
    // rows instead of letting them deliver into a closed Session.
    ctx.effect(() => {
      const activity = ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
        const active = activeSessionTasks(await this.getDomain(), sessionId)
        const rest = await next()
        if (active.length === 0) return rest
        const own: SessionActivity = {
          kind: 'schedule',
          items: active.map(task => ({ id: task.record.id, label: task.record.title })),
        }
        return [own, ...rest]
      })
      const stop = ctx.on('workspace/session-stop', async ({ sessionId }) => {
        await this.stopSessionTasks(sessionId)
      })
      return () => {
        stop()
        activity()
      }
    }, 'schedule.archiveAdmission()')
  }

  async [Service.init](): Promise<void> {
    await this.initialized
  }

  /** Read effective delivery limits without loading or activating a task.
   * @returns The configured minimum spacing between deliveries that each create a Session, in seconds.
   */
  @Remote('deliveryLimits')
  deliveryLimits(): { readonly newSessionIntervalSeconds: number } {
    return { newSessionIntervalSeconds: this.limits.newSessionIntervalMs / 1_000 }
  }

  /**
   * Create one task with a Host-generated identity for a human Remote caller.
   * @param request - Title, prompt, recurrence, and delivery destination.
   * @param signal - Cancellation checked before the durable write begins, including after FIFO waits.
   * @returns The stored task. Cancellation does not roll back an in-flight write.
   */
  @Remote('create')
  async remoteCreate(request: ScheduleCreateRequest, signal?: AbortSignal): Promise<ScheduleCatalogEntry> {
    try {
      return await this.create(request, undefined, signal)
    } catch (error: unknown) {
      throwRemoteScheduleInput(error)
    }
  }

  /**
   * Create one task and record the acting Agent's Session as involved; the Remote form omits that Session.
   *
   * The record is built from the clock reading taken before the request joins the serialized queue. A `session`
   * target must exist and must not belong to a delegated child; a `new_once` target reserves its Session identity.
   * @param request - Title, prompt, recurrence, and delivery destination.
   * @param actorSessionId - Session of the acting Agent, or undefined for a human caller.
   * @param signal - Cancellation checked before the durable write begins, including after FIFO waits.
   * @returns The stored task. Cancellation does not roll back an in-flight write.
   */
  async create(
    request: ScheduleCreateRequest,
    actorSessionId?: SessionId,
    signal?: AbortSignal,
  ): Promise<ScheduleCatalogEntry> {
    const id = ScheduleId(`schedule-${randomUUID()}`)
    // The verified member creating the task; undefined where the deployment has no admission policy.
    const admission = this.ctx.sessionPersistence.captureAdmission()
    const now = Date.now()
    const record = createScheduleRecord(id, request.title, request.prompt, request.timing, now)
    const target = await this.resolveTarget(request.target ?? { kind: 'new_once' }, signal)
    return this.serialize(async () => {
      const domain = await this.getDomain()
      signal?.throwIfAborted()
      await this.validateTarget(target, signal)
      signal?.throwIfAborted()
      this.ctx.sessionPersistence.assertAdmission(admission)
      const createdAt = new Date(now).toISOString()
      const task = scheduleTaskSchema.parse({
        record, target, involvedSessionIds: involved(actorSessionId, target, []), status: 'active',
        ...(admission === undefined ? {} : { accountOwner: admission.accountOwner }),
        createdAt, updatedAt: createdAt,
        deliveryHistory: { records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
      })
      await this.freezeGenerationSettings(task)
      this.ctx.sessionPersistence.assertAdmission(admission)
      await domain.table('tasks').put(id, task)
      this.emitChanged()
      this.runtime?.requestDrive()
      this.queueNotification(task, actorSessionId, 'created')
      return this.entry(task)
    })
  }

  /**
   * Read one page of Host tasks without activating target Sessions.
   * @param request - Optional activity filter, page size, and offset.
   * @returns The requested page and total matching task count.
   */
  async list(request: ScheduleListRequest = {}): Promise<ScheduleListResult> {
    const { limit, offset } = resolveListPage(request)
    const items = (await this.entries())
      .filter(entry => request.active === undefined || (entry.status === 'active') === request.active)
    const page = items.slice(offset, offset + limit)
    return { items: page, shown: page.length, total: items.length, limit, offset }
  }

  /**
   * Remote form of the shared Host-wide list.
   * @param request - Optional activity filter, page size, and offset.
   * @returns The requested page and total matching task count.
   */
  @Remote('list')
  async remoteList(request: ScheduleListRequest): Promise<ScheduleListResult> {
    try {
      return await this.list(request)
    } catch (error: unknown) {
      throwRemoteScheduleInput(error)
    }
  }

  /**
   * Read every Host task without a page bound or Session activation.
   * @returns All tasks, active first, with target and execution metadata.
   */
  @Remote('catalog')
  async catalog(): Promise<ScheduleCatalogEntry[]> {
    return this.entries()
  }

  /**
   * Read one task without activating its target Sessions.
   * @param request - Task identity.
   * @returns The task, or a non-mutating miss.
   */
  @Remote('view')
  async view(request: ScheduleViewRequest): Promise<ScheduleViewResult> {
    const task = (await this.getDomain()).table('tasks').get(request.id)
    return task === undefined ? { id: request.id, code: 'schedule_not_found' } : this.entry(task)
  }

  /**
   * Host-only inspection and confirmation of one member's read-only Channels account.
   * The Host verifies the originating instruction and the platform receipt before submitting a change.
   * @param request - Original plan and its registered target Session.
   * @param change - Verified candidate and both generations shown to the member.
   * @param assertCurrent - Recheck the calling Host's original authority after waiting in the mutation queue.
   * @returns Current binding and detached plan definition, or the regular conflict/miss.
   */
  async channelsReadAccount(request: { id: ScheduleRecord['id']; sessionId: SessionId }, change?: BindingInput<NonNullable<ScheduleTask['channelsReadAccount']>>
    & { expectedVersion: string; expectedBindingRevision: string | null }, assertCurrent?: () => void): Promise<ChannelsReadAccountResult> {
    const persistence = this.ctx.sessionPersistence
    const admission = persistence.captureAdmission()
    if (!admission) throw new SessionAdmissionRejectedError('POLICY_UNAVAILABLE')
    return this.serialize(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      const task = tasks.get(request.id)
      persistence.assertAdmission(admission)
      assertCurrent?.()
      if (!task) return { id: request.id, code: 'schedule_not_found' as const }
      if (task.target.kind !== 'session' || task.target.sessionId !== request.sessionId
        || (task.accountOwner !== undefined || change !== undefined) && !isDeepStrictEqual(task.accountOwner, admission.accountOwner))
        throw new SessionAdmissionRejectedError('OWNER_MISMATCH')
      const stored = await persistence.stat(request.sessionId)
      if (!stored || stored.header.id !== request.sessionId) throw new SessionAdmissionRejectedError('OWNER_MISMATCH')
      persistence.assertAdmission(admission, stored.header)
      assertCurrent?.()
      if (!task.accountOwner || task.status !== 'active' || task.record.kind !== 'rrule') {
        return { id: request.id, code: change ? 'schedule_conflict' as const : 'schedule_not_found' as const }
      }
      const version = scheduleVersion(task)
      let binding = task.channelsReadAccount?.version === version ? task.channelsReadAccount : undefined
      if (change && (change.expectedVersion !== version || change.expectedBindingRevision !== (binding?.revision ?? null))) {
        return { id: request.id, code: 'schedule_conflict' as const }
      }
      if (change) {
        const { expectedVersion: _version, expectedBindingRevision: _revision, ...source } = change
        binding = { ...source, version, revision: randomUUID() }
        await tasks.put(request.id, scheduleTaskSchema.parse({ ...task, channelsReadAccount: binding }))
        this.emitChanged()
        persistence.assertAdmission(admission, stored.header)
        assertCurrent?.()
      }
      return { id: request.id, sessionId: request.sessionId, version, bindingRevision: binding?.revision ?? null,
        accountId: binding?.accountId ?? null, displayName: binding?.displayName ?? null,
        record: structuredClone(task.record), target: structuredClone(task.target) }
    })
  }

  /**
   * Host-only execution proof for one native delivery; this is not a Remote method.
   * @param sessionId Actual live destination Session.
   * @param messageId Its native schedule-message identity.
   * @returns The checked definition and occurrence, or undefined when no exact current delivery matches.
   */
  captureDelivery(sessionId: string, messageId: string): ReturnType<ScheduleRuntime['captureDelivery']> {
    return this.runtime?.captureDelivery(sessionId, messageId)
  }

  /**
   * Read the committed, possibly shared, inbox attribution without granting a plan to the caller.
   * @param sessionId - Session that received the native inbox message.
   * @param messageId - Identity of that exact message.
   * @returns Committed delivery attribution, or undefined if the message has no matching current delivery.
   */
  captureInboxDelivery(sessionId: string, messageId: string): ReturnType<ScheduleRuntime['captureInboxDelivery']> {
    return this.runtime?.captureInboxDelivery(sessionId, messageId)
  }

  /**
   * Wait for the current scheduler writes before checking the exact message claimed by the Session.
   * @param sessionId - Session that received the native inbox message.
   * @param messageId - Identity of that exact message.
   * @returns Committed delivery attribution, or undefined if the message has no matching current delivery.
   */
  async awaitDelivery(sessionId: string, messageId: string): Promise<ReturnType<ScheduleRuntime['captureInboxDelivery']>> {
    await this.chain
    return this.captureInboxDelivery(sessionId, messageId)
  }

  /**
   * Read saved deliveries. Requested outcomes use the receiving Session archive without activating its Agent.
   * @param request - Task identity, explicit page size, and optional exclusive cursor.
   * @returns Newest-first saved deliveries, or a task/cursor lookup failure.
   */
  async history(request: ScheduleDeliveryHistoryRequest): Promise<ScheduleDeliveryHistoryResult> {
    if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 100) {
      throw new ScheduleInputError('invalid_rule', 'Delivery history limit must be a safe integer from 1 through 100.')
    }
    const persistence = this.ctx.sessionPersistence
    const admission = request.includeOutcomes ? persistence.captureAdmission() : undefined
    const task = (await this.getDomain()).table('tasks').get(request.id)
    if (!task) return { id: request.id, code: 'schedule_not_found' }
    const page = deliveryHistoryPage(task, request, this.limits.retention)
    if (!request.includeOutcomes || !('records' in page)) return page
    persistence.assertAdmission(admission)
    if (admission && task.accountOwner && !isDeepStrictEqual(admission.accountOwner, task.accountOwner)) {
      throw new SessionAdmissionRejectedError('OWNER_MISMATCH')
    }
    const sessionId = task.target.kind === 'session' ? task.target.sessionId : undefined
    if (admission && !task.accountOwner) {
      // Older tasks can predate stored ownership and can have changed destinations.
      // The archive open below checks the current destination. Check the others by header.
      const destinations = new Set(page.records.map(record => record.targetSessionId))
      for (const destination of destinations) {
        if (destination === sessionId) continue
        const stored = await persistence.stat(destination)
        if (!stored) throw new SessionAdmissionRejectedError('OWNER_MISMATCH')
        persistence.assertAdmission(admission, stored.header)
      }
    }
    if (!sessionId || !page.records.length) return page
    const retained = task.deliveryHistory.records.filter(record => record.targetSessionId === sessionId)
    if (!retained.length) return page
    let projected: ScheduleDeliveryRecord[]
    try {
      const handle = await persistence.open(sessionId, 'read', admission ? { admission } : undefined)
      try {
        persistence.assertAdmission(admission, handle.header)
        const archive = await handle.read(handle.inheritedEventCount)
        persistence.assertAdmission(admission, handle.header)
        projected = projectScheduleOutcomes(request.id, retained, archive.events)
      } finally {
        await handle.close()
      }
    } catch (error) {
      persistence.assertAdmission(admission)
      if (!(error instanceof SessionPersistenceNotFoundError) || admission && !task.accountOwner) throw error
      projected = projectScheduleOutcomes(request.id, retained, [])
    }
    persistence.assertAdmission(admission)
    const byMessage = new Map(projected.map(record => [record.messageId, record]))
    const latestSuccessfulReadAt = projected.reduce<string | undefined>((latest, record) => {
      const at = record.outcome?.readAt
      return at && (!latest || at > latest) ? at : latest
    }, undefined)
    const readOnlyLookup = isChannelsReadLookup(task.record.prompt)
    return { ...page, ...(readOnlyLookup ? { readOnlyLookup } : {}),
      records: page.records.map(record => byMessage.get(record.messageId) ?? record),
      ...(latestSuccessfulReadAt ? { latestSuccessfulReadAt } : {}) }
  }

  /**
   * Read, select or confirm the Channels account on its original task card.
   * @param request - The original task and Session, with the observed revision for a confirmation.
   * @returns The verified card state, or the reason it is unavailable.
   */
  @Remote('channelsAccount')
  async channelsAccount(request: ScheduleChannelsAccountRequest): Promise<ScheduleChannelsAccountResult> {
    // A Host without a registered account reader leaves the serial event unanswered.
    const reply: Promise<ScheduleChannelsAccountResult | undefined> = this.ctx.serial('schedule/channels-account', request)
    return await reply ?? { status: 'unavailable' }
  }

  /**
   * Remote form of the target-based {@link ScheduleService.history}; an invalid limit rejects with
   * `schedule/input-invalid`.
   * @param request - Task identity, explicit limit, and optional exclusive message cursor.
   * @returns Newest-first deliveries in append order, or a task/cursor lookup failure.
   */
  @Remote('history')
  async remoteHistory(request: ScheduleDeliveryHistoryRequest): Promise<ScheduleDeliveryHistoryResult> {
    try {
      return await this.history(request)
    } catch (error: unknown) {
      throwRemoteScheduleInput(error)
    }
  }

  /**
   * Deliver one task now without consuming or moving its scheduled occurrence; an archived destination Session rejects
   * with `schedule/target-archived`.
   * @param request - Task identity.
   * @param signal - Cancellation checked after entering the delivery transaction and before delivery.
   * @returns Task state after Session persistence acknowledged the delivery, `schedule_execution_pending` while
   * another execution of the task is queued, running, or inside its delivery floor, or a non-mutating miss.
   */
  @Remote('run')
  async run(request: ScheduleRunRequest, signal?: AbortSignal): Promise<ScheduleRunResult> {
    await this.getDomain()
    /* v8 ignore next -- initialization installs the runtime before the domain becomes readable. */
    if (this.runtime === undefined) throw new Error('Schedule runtime is unavailable')
    if (request.runId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(request.runId)) {
      throw new TypeError('runId must be a short identifier')
    }
    const result = await this.runtime.runNow(request.id, signal, request.runId)
    if (result === undefined) return { id: request.id, code: 'schedule_not_found' }
    return result.admitted ? this.entry(result.task) : { id: request.id, code: 'schedule_execution_pending' }
  }

  /**
   * Delete every ended Host task, leaving active tasks armed.
   *
   * Ended tasks never schedule another delivery, so the removal changes no pending
   * target and no timer is recomputed. Rows are enumerated and removed in one FIFO
   * slot, so a delivery ordered behind this call ends its task after the
   * enumeration rather than during it. The batch is one domain write: a normal
   * failure rejects with every listed row still stored, while a backend
   * `unknown-state` failure may have removed rows and quarantines the Host
   * domain, so later schedule operations reject until the domain is reopened.
   * A successful nonempty batch emits `schedule/changed` without Agent notices.
   * A rejected batch announces `schedule/changed` because it does not establish
   * which rows landed, and clients then re-read the catalog.
   * @returns Count of removed rows; zero when the Host held no ended task.
   */
  @Remote('deleteInactive')
  async deleteInactive(): Promise<ScheduleDeleteInactiveResult> {
    return this.serialize<ScheduleDeleteInactiveResult>(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      const ended = [...tasks.entries()]
        .filter(([, task]) => task.status === 'ended')
        .map(([id]) => id)
      return { deleted: await this.removeRows(ended, 'schedule ended-task removal failed', false) }
    })
  }

  /**
   * Update or delete one task for a human Remote caller; an invalid patch rejects with `schedule/input-invalid`.
   * @param request - Task identity and one update or delete operation.
   * @param signal - Cancellation checked before the durable write begins, including after FIFO waits.
   * @returns The updated task, the deletion outcome, or a non-mutating miss or conflict.
   */
  @Remote('edit')
  async remoteEdit(request: ScheduleEditRequest, signal?: AbortSignal): Promise<ScheduleEditResult> {
    try {
      return await this.edit(request, undefined, signal)
    } catch (error: unknown) {
      throwRemoteScheduleInput(error)
    }
  }

  /**
   * Update or delete one task and record the acting Agent's Session as involved; the Remote form omits that Session.
   *
   * An update applies every patch field in one write and recomputes the next occurrence when the rule changes or
   * the task resumes. A supplied `expectedUpdatedAt` that differs from the stored value returns `schedule_conflict`.
   * @param request - Task identity and one update or delete operation.
   * @param actorSessionId - Session of the acting Agent, or undefined for a human caller.
   * @param signal - Cancellation checked before the durable write begins, including after FIFO waits.
   * @returns The updated task, the deletion outcome, or a non-mutating miss or conflict.
   */
  async edit(
    request: ScheduleEditRequest,
    actorSessionId?: SessionId,
    signal?: AbortSignal,
  ): Promise<ScheduleEditResult> {
    if (request.action === 'update' && Object.keys(request.patch).length === 0) {
      throw new ScheduleInputError('invalid_rule', 'An update patch requires at least one field.')
    }
    const target = request.action === 'update' && request.patch.target !== undefined
      ? await this.resolveTarget(request.patch.target, signal)
      : undefined
    return this.serialize<ScheduleEditResult>(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      signal?.throwIfAborted()
      const current = tasks.get(request.id)
      if (current === undefined) return { id: request.id, code: 'schedule_not_found' }
      if (request.expectedUpdatedAt !== undefined && request.expectedUpdatedAt !== (current.updatedAt ?? null)) {
        return { id: request.id, code: 'schedule_conflict' }
      }
      if (request.action === 'delete') {
        await tasks.delete(request.id)
        this.emitChanged()
        this.runtime?.requestDrive()
        this.queueNotification(current, actorSessionId, 'deleted')
        return { id: request.id, deleted: true }
      }
      const effectiveTarget = target ?? current.target
      if (target !== undefined || request.patch.timing !== undefined || request.patch.active === true) {
        await this.validateTarget(effectiveTarget, signal)
        signal?.throwIfAborted()
      }
      const task = revisedTask(current, request.patch, target, actorSessionId, Date.now())
      if (scheduleVersion(current) !== scheduleVersion(task)) {
        const admission = this.ctx.sessionPersistence.captureAdmission()
        await this.freezeGenerationSettings(task, current.generationBinding)
        signal?.throwIfAborted()
        this.ctx.sessionPersistence.assertAdmission(admission)
      }
      await tasks.put(request.id, task)
      this.emitChanged()
      this.runtime?.requestDrive()
      this.queueNotification(task, actorSessionId, 'updated')
      return this.entry(task)
    })
  }

  /**
   * Dispatch one post-commit `schedule/changed` notification, containing
   * synchronous listener failures: every call site emits only after its durable
   * task write landed, so a throwing listener must not reject the caller or
   * skip the following `requestDrive()`.
   */
  private emitChanged(): void {
    try {
      this.ctx.emit('schedule/changed')
    } catch (error: unknown) {
      // Swallows synchronous observer exceptions only: emit dispatches
      // listeners inline and nothing else runs in the try. The event is a
      // notification, not a transaction participant.
      this.ctx.logger.warn(`schedule: schedule/changed listener failed: ${String(error)}`)
    }
  }

  private async getDomain(): Promise<Domain<typeof scheduleDomain>> {
    await this.initialized
    return this.ready
  }

  /**
   * Resolve a requested destination without activating a Session.
   *
   * A `session` target must exist and must not belong to a delegated child: a live Agent answers through
   * {@link delegationDepthOf}, and a stored Session answers through the delegation depth in its saved header.
   * @param request - Requested destination.
   * @param signal - Cancellation of the stored Session header read.
   * @returns Stored destination; a `new_once` target reserves its Session identity here.
   */
  private async resolveTarget(request: ScheduleTargetRequest, signal?: AbortSignal): Promise<ScheduleTarget> {
    switch (request.kind) {
      case 'session': {
        const target = { kind: 'session', sessionId: request.sessionId } as const
        await this.validateTarget(target, signal)
        return target
      }
      case 'new_once':
        this.requireSessionCreation()
        return { kind: 'new_once', sessionId: toSessionId(`session-${randomUUID()}`), create: createSpec(request.create) }
      case 'new':
        this.requireSessionCreation()
        return { kind: 'new', create: createSpec(request.create) }
      /* v8 ignore next 4 -- the cases cover every target kind. */
      default: {
        const unreachable: never = request
        throw new Error(`schedule: unknown target ${String(unreachable)}`)
      }
    }
  }

  /** Check arming prerequisites without activating a Session; repeated inside the mutation FIFO. */
  private async validateTarget(target: ScheduleTarget, signal?: AbortSignal): Promise<void> {
    if (target.kind === 'new') {
      this.requireSessionCreation()
      return
    }
    if (this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(target.sessionId)) {
      throw new ScheduleInputError('invalid_rule', `target Session "${target.sessionId}" is archived.`)
    }
    const agent = this.ctx.agents.get(target.sessionId)
    if (agent !== undefined) {
      if (delegationDepthOf(agent) > 0) throw new ScheduleInputError('subagent_session', SUBAGENT_SESSION_REFUSAL)
      return
    }
    const stored = await this.ctx.sessionPersistence.stat(target.sessionId, signal === undefined ? undefined : { signal })
      .catch((error: unknown) => {
        signal?.throwIfAborted()
        throw new ScheduleInputError('invalid_rule',
          `target Session "${target.sessionId}" does not exist or cannot be inspected.`, { cause: error })
      })
    if (stored === undefined) {
      if (target.kind === 'new_once') this.requireSessionCreation()
      else throw new ScheduleInputError('invalid_rule', `target Session "${target.sessionId}" does not exist.`)
    } else if ((stored.header.delegationDepth ?? 0) > 0) {
      throw new ScheduleInputError('subagent_session', SUBAGENT_SESSION_REFUSAL)
    }
  }

  /** New destinations require a provider before a task can be armed. */
  private requireSessionCreation(): void {
    if (this.ctx.get('sessionController') === undefined) {
      throw new ScheduleInputError('invalid_rule', 'This Host cannot create Sessions; choose an existing Session target.')
    }
  }

  private async freezeGenerationSettings(task: ScheduleTask, previous?: ScheduleTask['generationBinding']): Promise<void> {
    const record = task.record
    const recurring = record.kind === 'daily' || record.kind === 'rrule' && /(?:^|[;:])FREQ=DAILY(?:;|$)/mu.test(record.rrule)
    if (!task.accountOwner || !recurring || !/(?:生成|制作|创作|续作)[^。！？\n]{0,28}(?:视频|成片)|Seedance/iu.test(record.prompt)) {
      delete task.generationBinding
      return
    }
    // Editing the description or clock does not renew provider or role grants.
    const binding = previous ?? await this.ctx.serial('schedule/generation-settings', task.accountOwner, record.prompt)
    if (binding) task.generationBinding = { ...binding, version:scheduleVersion(task) }
    else delete task.generationBinding
  }

  /** Every stored task as a catalog entry, in {@link compareEntries} order. */
  private async entries(): Promise<ScheduleCatalogEntry[]> {
    return [...(await this.getDomain()).table('tasks').entries()].map(([, task]) => this.entry(task)).sort(compareEntries)
  }

  private entry(task: ScheduleTask): ScheduleCatalogEntry {
    const floorEnd = this.runtime?.deliveryFloorEnd(task)
    return {
      ...task.record,
      target: task.target,
      involvedSessionIds: [...task.involvedSessionIds],
      status: task.status,
      ...(task.createdAt === undefined ? {} : { createdAt: task.createdAt }),
      ...(task.updatedAt === undefined ? {} : { updatedAt: task.updatedAt }),
      ...(this.runtime?.isExecutionActive(task.record.id) === true ? { executionActive: true as const } : {}),
      ...(floorEnd === undefined ? {} : { deliveryFloorEndsAt: new Date(floorEnd).toISOString() }),
      ...(task.lastDelivery === undefined ? {} : { lastDelivery: task.lastDelivery }),
    }
  }

  /**
   * Tell each involved Session's live Agent about one committed change, except the acting Session.
   * A stored Session stays inactive; it reads the current task state when it next lists its tasks.
   */
  private async notify(task: ScheduleTask, actorSessionId: SessionId | undefined, change: ScheduleChangeKind): Promise<void> {
    const text = formatScheduleChangeNotice(task.record.id, task.record.title, change)
    for (const sessionId of task.involvedSessionIds) {
      if (sessionId === actorSessionId) continue
      const agent = this.ctx.agents.get(sessionId)
      if (agent === undefined) continue
      try {
        const needsFlush = agent.status === 'idle'
        // Injected input joins the next model step, so a notice never opens a turn of its own.
        agent.inject(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'schedule' } }))
        // A running driver persists the injected message itself; waiting for its Session lock here would make
        // the management operation depend on model latency.
        if (needsFlush && !await this.ctx.sessions.flush(agent.session)) {
          throw new Error('Session persistence did not acknowledge the schedule notice')
        }
      } catch (error: unknown) {
        this.ctx.logger.warn(`schedule: could not notify Session "${sessionId}": ${String(error)}`)
      }
    }
  }

  /**
   * Queue one change notice behind earlier notices without adding Session I/O to the management operation.
   * Callers queue inside the serialized operation, so teardown, which drains that queue first, cannot overtake it.
   */
  private queueNotification(task: ScheduleTask, actorSessionId: SessionId | undefined, change: ScheduleChangeKind): void {
    this.notifications = this.notifications.then(() => this.notify(task, actorSessionId, change))
  }

  /**
   * Remove every active task that delivers to one Session, inside the queue the tools
   * use.
   *
   * Enumerating and deleting in one queue slot is what makes an archive stop
   * ordered behind a create whose write is still in flight: a stop that read the
   * table outside the queue could miss a row the create was about to commit and
   * leave an armed reminder behind. Re-entering the public `edit()` from here
   * would deadlock on this queue, so the rows are removed directly.
   * @param sessionId - Session whose active Host tasks must stop.
   */
  private async stopSessionTasks(sessionId: SessionId): Promise<void> {
    await this.serialize(async () => {
      const domain = await this.getDomain()
      const active = activeSessionTasks(domain, sessionId)
      if (active.length === 0) return
      await this.removeRows(active.map(task => task.record.id), 'schedule stop failed', true)
      for (const task of active) this.queueNotification(task, sessionId, 'deleted')
    })
  }

  /**
   * Remove rows as one durable batch inside the current queue slot.
   *
   * The batch is one domain write: on success every present row is removed and
   * announced. Any rejection announces `schedule/changed` because it does not
   * establish which rows landed; a normal failure leaves every row stored, and
   * an `unknown-state` failure may have removed some. A rejection reason that
   * carries no Error is wrapped with the operation label.
   * @param ids - rows to remove.
   * @param label - failure message prefix naming the operation that owned them.
   * @param rearm - whether the rows were armed, so the pending timer must be recomputed.
   * @returns the number of rows this call removed.
   */
  private async removeRows(ids: readonly ScheduleRecord['id'][], label: string, rearm: boolean): Promise<number> {
    if (ids.length === 0) return 0
    let removed: number
    try {
      removed = await (await this.getDomain()).table('tasks').deleteMany(ids)
    } catch (error: unknown) {
      // A rejection never establishes which rows landed, and the backend can
      // report `unknown-state` after removing some of them. Announce the change
      // so observers re-read instead of trusting their stale catalog.
      this.emitChanged()
      throw error instanceof Error ? error : new Error(`${label}: ${String(error)}`)
    }
    // Rows enumerated in this slot are present, so a non-empty batch always removed rows.
    this.emitChanged()
    if (rearm) this.runtime?.requestDrive()
    return removed
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    if (this.stopping) return Promise.reject(new Error('Schedule service is stopping'))
    const pending = this.chain.then(work)
    this.chain = pending.catch(() => undefined) // Preserve FIFO progress after the caller receives the failure.
    return pending
  }
}

export default ScheduleService
