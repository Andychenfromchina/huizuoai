/** Host timer over standalone tasks; target Session activation is a delivery operation. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'schedule': { kind: 'schedule' } & ContextFormed
  }
}
import { SessionId, type SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionAdmissionRejectedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionAdmission } from '@deepseek-ai/dsh-session-persistence'
import { z } from 'zod'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-workspace'
import {
  isRecurringScheduleRecord, MIN_EVERY_INTERVAL_SECONDS, renderRecurringReminderBatchFraming, renderReminderFraming,
  resolveRecurringOccurrence, type RecurringOccurrence,
} from './domain.ts'
import { formatScheduleLocalTime } from './domain.ts'
import { appendDelivery, scheduleVersion } from './delivery-history.ts'
import type { ScheduleTask } from './storage.ts'
import type { DeliveryRetentionBounds, ScheduleDeliveryReceipt, ScheduleId, ScheduleSessionCreateSpec } from './types.ts'

/** Host-only fallback for flush listeners that expose no readable Session journal. */
const insertionIds = {
  key: 'schedule.insertionIds',
  stateVersion: 1,
  // Each ID occupies one JSON-encoded line. Appending leaves earlier IDs intact without copying their array.
  stateSchema: z.string(),
  init: (): string => '\n',
  apply(ids, event) {
    if (event.type !== 'agent/inbox/spliced' || event.data.target !== 'next-turn') return ids
    for (const message of event.data.inserted) {
      if (message.source.kind === 'schedule') ids += JSON.stringify(message.id) + '\n'
    }
    return ids
  },
} satisfies ProjectionDefinition<'schedule.insertionIds', string>

function checkRecoveryAuthority(
  ctx: Context, original: SessionPersistence | undefined, admission: SessionAdmission | undefined, header: SessionHeader,
): void {
  const current = ctx.get('sessionPersistence')
  if ((current === undefined) !== (original === undefined) || current?.identity !== original?.identity) {
    throw new Error('Session persistence authority changed during schedule recovery')
  }
  current?.assertAdmission(admission, header)
}

/** Confirms a native inbox delivery to this Session, without granting task execution authority. */
interface ScheduleInboxCapture {
  readonly planIds: readonly ScheduleId[]
  readonly targetSessionId: string
  readonly messageId: string
  readonly assertCurrent: () => void
}

/** A native delivery bound to its unchanged saved task and a revocation check. */
export interface ScheduleDeliveryCapture extends ScheduleInboxCapture {
  readonly record: ScheduleTask['record']
  readonly target: ScheduleTask['target']
  readonly version: string
  /** Confirmed stable ID on this owned plan version; absent on shared or unrestricted captures. */
  readonly channelsReadAccountId?: string
  readonly generationBinding?: ScheduleTask['generationBinding']
  readonly scheduledAt: ScheduleDeliveryReceipt['scheduledAt']
  readonly messageId: string
  /** Identity of the Run now action behind this delivery; absent for a timed occurrence. */
  readonly runId?: string
  readonly assertCurrent: () => void
}

/** Largest delay Node timers represent without clamping. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Fixed per-task delivery floor interval, timed or manual, of a target other than `new`; it matches the shortest recurrence spacing. */
export const MIN_DELIVERY_INTERVAL_MS = MIN_EVERY_INTERVAL_SECONDS * 1_000

/** Resolved deployment limits of one runtime. */
export interface ScheduleRuntimeLimits {
  /** Retention window and record cap applied on each delivery commit. */
  readonly retention: DeliveryRetentionBounds
  /** Delivery floor interval of one task whose every delivery creates a Session. */
  readonly newSessionIntervalMs: number
}

/** Target Session of one delivery and its live Agent. */
interface DeliveryTarget {
  readonly sessionId: SessionIdType
  readonly agent: Agent
}

/** Message identity, acknowledgment time, and, while a delivered task holds its slot, Agent activity of one enqueued reminder. */
interface SentReminder {
  readonly messageId: ScheduleDeliveryReceipt['messageId']
  readonly deliveredAt: string
  readonly execution: Promise<void> | undefined
}

/**
 * Return the Session whose due recurring tasks share one message.
 * @param task - Due task.
 * @returns Target Session of a recurring `session` task, or undefined for a task delivered alone.
 */
function batchSessionOf(task: ScheduleTask): SessionIdType | undefined {
  const { target, record } = task
  return target.kind === 'session' && isRecurringScheduleRecord(record)
    ? target.sessionId
    : undefined
}

/** Owns at most one timer across recomputations; delivery and management share the serialized operation. */
export class ScheduleRuntime {
  private readonly insertionIndexes = new Map<Agent, { ready: Promise<ProjectionHandle<string>>; close: () => Promise<void> }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private readonly executing = new Set<ScheduleId>()
  private stopping = false
  private requested = false
  // Deliveries run in the async context this runtime was constructed in. A drive requested from a tool call or a
  // request handler must not carry that caller's captured identity into the timer or the target Session's turn.
  private readonly outsideCaller = AsyncLocalStorage.snapshot()

  /**
   * @param ctx - Host services used to resume and enqueue.
   * @param tasks - Current durable tasks.
   * @param transact - Serialize delivery against management writes.
   * @param commit - Persist one task value and publish its change; delivery commits status, target, and receipt together.
   * @param changed - Publish a change that has no task write, such as an execution reaching whole-agent idle.
   * @param limits - Resolved retention and new-Session admission limits.
   * @param resolveAgent - Host fallback after embedding activation handlers delegate.
   */
  constructor(
    private readonly ctx: Context,
    private readonly tasks: () => readonly ScheduleTask[],
    private readonly transact: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly commit: (task: ScheduleTask, notify?: boolean) => Promise<void>,
    private readonly changed: () => void,
    private readonly limits: ScheduleRuntimeLimits,
    private readonly resolveAgent: (sessionId: SessionIdType) => Promise<Agent>,
  ) {}

  /**
   * Recompute the nearest obligation after startup or a durable change.
   * Dispatch failures are logged; refused admission does not retry automatically.
   */
  requestDrive(): void {
    if (this.stopping) return
    this.requested = true
    this.clearTimer()
    if (this.running !== undefined) return
    let run: Promise<void>
    try {
      run = this.outsideCaller(() => this.ctx.agents.withoutInitiator(async () => {
        while (this.requested && !this.stopping) {
          this.requested = false
          await this.transact(async () => { await this.drive() })
        }
      }))
    } catch (error: unknown) {
      // Ancestor unloading closes initiator admission before runtime cleanup runs.
      this.requested = false
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
      return
    }
    this.running = run
    void run.catch((error: unknown) => {
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
    }).finally(() => {
      this.running = undefined
      /* v8 ignore next -- a request can arrive in the microtask gap between the drive loop and this finalizer. */
      if (this.requested && !this.stopping) this.requestDrive()
    })
  }

  /** Stop the timer and drain an accepted delivery before storage closes. */
  async dispose(): Promise<void> {
    this.stopping = true
    this.clearTimer()
    // requestDrive reports execution failures; teardown only waits for quiescence.
    await this.running?.catch(() => undefined)
    await Promise.all([...this.insertionIndexes.values()].map(entry => entry.close()))
  }

  /**
   * Queue one manual execution without consuming or moving its scheduled occurrence.
   *
   * @param id - Canonical task identity resolved again inside the shared transaction.
   *
   * @param signal - Cancellation checked after entering the transaction and before delivery.
   *
   * @param runId - Run identity to associate with the manual invocation, when supplied.
   * @returns Admission and task state after durable Session inbox acknowledgement, or undefined when deleted first.
   */
  async runNow(id: ScheduleId, signal?: AbortSignal, runId?: string): Promise<
    { readonly task: ScheduleTask; readonly admitted: boolean } | undefined
  > {
    return this.outsideCaller(() => this.ctx.agents.withoutInitiator(() => this.transact(async () => {
      signal?.throwIfAborted()
      const task = this.tasks().find(candidate => candidate.record.id === id)
      if (task === undefined) return
      if (runId === undefined) {
        // A caller that names no action cannot be told apart from its own repeat: it keeps the floor and the single slot.
        if (this.executing.has(id)
          || this.nextAdmissionAt(task) > Date.now()
          || await this.recoverOutstandingExecution(task)) {
          return { task, admitted: false }
        }
        return { task: await this.deliverNextManual(task, randomUUID()), admitted: true }
      }
      // The member is checked before the action is looked up, so another member neither learns of nor reuses a run.
      this.assertTaskOwner(task, this.ctx.get('sessionPersistence')?.captureAdmission(), false)
      const known = task.manualRuns?.find(run => run.runId === runId)
      // The same action sent again owns the run it already has.
      if (known?.deliveredAt !== undefined) return { task, admitted: true }
      if (this.stopping) throw new Error('Schedule runtime is stopping')
      if (this.executing.has(id) || await this.recoverOutstandingExecution(task)) {
        if (known !== undefined) return { task, admitted: true }
        // A different action is a different run: it waits for the running execution instead of replacing or joining
        // it, and the timed floor does not apply. Nothing is recorded for a target that could not take it.
        const reserved = task.target.kind === 'new' ? task.pendingDelivery?.targetSessionId : task.target.sessionId
        if (reserved !== undefined && this.archived(reserved)) {
          throw new RemoteError('schedule/target-archived', `Session ${reserved} is archived`, { sessionId: reserved })
        }
        const queued = { ...task, manualRuns: [...task.manualRuns ?? [], { runId }] }
        await this.commit(queued)
        return { task: queued, admitted: true }
      }
      return { task: await this.deliverNextManual(task, runId), admitted: true }
    })))
  }

  /**
   * Deliver the oldest accepted Run now action that has no saved acknowledgment, as its own occurrence.
   * The member, the target and its Session are admitted before the action is recorded, so a refused delivery writes
   * nothing. The message identity is then saved before the enqueue, so an attempt that enqueued its message and lost
   * only the receipt is completed from the Session's own record instead of being sent again.
   * @param accept - An action not yet recorded; it is delivered when nothing older waits, and recorded either way.
   */
  private async deliverNextManual(task: ScheduleTask, accept?: string): Promise<ScheduleTask> {
    const id = task.record.id
    const runId = task.manualRuns?.find(candidate => candidate.deliveredAt === undefined)?.runId ?? accept
    if (runId === undefined) return task
    const admission = this.ctx.get('sessionPersistence')?.captureAdmission()
    this.assertTaskOwner(task, admission, false)
    const target = await this.resolveTarget(task, admission)
    if (this.stopping) throw new Error('Schedule runtime is stopping')
    this.ctx.get('sessionPersistence')?.assertAdmission(admission, target.agent.session.header)
    // Resolving a per-run target can reserve its Session on the stored task; continue from that row, not the stale one.
    const current = this.tasks().find(candidate => candidate.record.id === id) ?? task
    const recorded = current.manualRuns ?? []
    const run = recorded.find(candidate => candidate.runId === runId)
    const others = accept === undefined || accept === runId || recorded.some(
      candidate => candidate.runId === accept,
    ) ? [] : [{ runId: accept }]
    const withRun = (base: ScheduleTask, entry: NonNullable<ScheduleTask['manualRuns']>[number]): ScheduleTask['manualRuns'] => [
      ...(run === undefined ? [...(base.manualRuns ?? []), entry] : (base.manualRuns ?? []).map(
        candidate => candidate.runId === runId ? entry : candidate,
      )),
    ]
    const acknowledge = (base: ScheduleTask, messageId: ScheduleDeliveryReceipt['messageId'], scheduledAt: string, deliveredAt: string): ScheduleTask => ({
      ...this.delivered(base, { scheduledAt, deliveredAt, messageId, targetSessionId: target.sessionId, origin: 'manual', runId }),
      // The task revision moved when the message identity was saved; the acknowledgment leaves it for the running execution.
      updatedAt: base.updatedAt,
      manualRuns: (base.manualRuns ?? []).map(candidate => candidate.runId === runId ? { ...candidate, deliveredAt } : candidate),
    })
    if (run?.messageId !== undefined && run.scheduledAt !== undefined && await this.enqueued(target.agent, run.messageId, admission)) {
      const completed = acknowledge(
        { ...current, manualRuns: [...recorded, ...others] },
        run.messageId,
        run.scheduledAt,
        new Date(Date.now()).toISOString(),
      )
      await this.commit(completed)
      await this.recoverOutstandingExecution(completed)
      return completed
    }
    // Sample the occurrence after Session restoration, which can take longer than one recurrence interval.
    const occurrenceAt = new Date(Date.now()).toISOString()
    const message = this.reminder(renderReminderFraming({ ...current.record, scheduledAt: occurrenceAt }, runId,
      formatScheduleLocalTime(current.record, occurrenceAt)))
    const intended: ScheduleTask = {
      ...current,
      updatedAt: new Date(Math.max(Date.now(), current.updatedAt === undefined ? 0 : Date.parse(current.updatedAt) + 1)).toISOString(),
      manualRuns: [...withRun(current, {
        runId, messageId: message.id, scheduledAt: occurrenceAt,
        promptSha256: createHash('sha256').update(current.record.prompt).digest('hex'),
      }) ?? [], ...others],
    }
    await this.commit(intended)
    const held = current.target.kind !== 'new' ? [id] : []
    const sent = await this.send(target.agent, message, held, admission)
    const committed = new Set<ScheduleId>()
    try {
      const delivered = acknowledge(intended, sent.messageId, occurrenceAt, sent.deliveredAt)
      await this.commit(delivered)
      committed.add(id)
      return delivered
    } finally {
      this.settle(held, committed, sent.execution)
    }
  }

  /** Check the reserved ID against its original live Agent and the Session cut its flush acknowledges. */
  private async enqueued(agent: Agent, messageId: ScheduleDeliveryReceipt['messageId'], admission: SessionAdmission | undefined): Promise<boolean> {
    const { session } = agent
    const persistence = this.ctx.get('sessionPersistence')
    const targetAuthority = agent.ctx.get('sessionPersistence')
    const assertTarget = () => {
      agent.ctx.fiber.assertActive()
      if (this.ctx.sessions.get(session.id) !== session || agent.ctx.get('sessions')?.get(session.id) !== session) {
        throw new Error('Schedule recovery target changed')
      }
      checkRecoveryAuthority(this.ctx, persistence, admission, session.header)
      checkRecoveryAuthority(agent.ctx, targetAuthority, admission, session.header)
    }
    const matches = (message: (typeof agent.inbox.nextTurn)[number]) => message.id === messageId && message.source.kind === 'schedule'
    assertTarget()
    const queued = agent.inbox.nextTurn.some(matches)
    const requiredLength = session.seq
    if (!await this.ctx.sessions.flush(session)) throw new Error('Session persistence did not acknowledge the reminder')
    assertTarget()
    if (queued) return true
    if (!persistence) {
      const proof = await this.insertionProof(agent, messageId, assertTarget)
      assertTarget()
      return proof
    }
    const handle = await persistence.open(session.id, 'read', admission ? { admission } : undefined)
    try {
      assertTarget()
      persistence.assertAdmission(admission, handle.header)
      if (handle.header.id !== session.id || handle.header.createdAt !== session.header.createdAt) {
        throw new Error('Session journal belongs to another schedule recovery target')
      }
      const pageSize = 256
      for (let offset = 0; offset < requiredLength; offset += pageSize) {
        const length = Math.min(pageSize, requiredLength - offset)
        const { events } = await handle.read(offset, length)
        assertTarget()
        if (events.length !== length || events.some((event, index) => event.seq !== offset + index)) {
          throw new Error('Session journal has not reached the active reminder checkpoint')
        }
        if (events.some(event => event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn' && event.data.inserted.some(matches))) return true
      }
      return false
    } finally {
      await handle.close()
      assertTarget()
    }
  }

  /** A flush-only embedding keeps its exact insertion witness in the owning Agent's existing projection registry. */
  private async insertionProof(agent: Agent, messageId: ScheduleDeliveryReceipt['messageId'], assertTarget: () => void): Promise<boolean> {
    let index = this.insertionIndexes.get(agent)
    if (!index) {
      const registry = agent.ctx.get('sessionProjections')
      if (!registry) throw new Error('No readable Session journal or inbox projection for this Agent')
      const ready = registry.register(insertionIds)
      const close = agent.ctx.effect(() => async () => {
        this.insertionIndexes.delete(agent)
        await ready.then(handle => handle.dispose(), () => undefined)
      }, 'schedule.insertionIndex')
      index = { ready, close }
      this.insertionIndexes.set(agent, index)
    }
    try {
      const projection = await index.ready
      assertTarget()
      return projection.stateOf(agent.session).includes('\n' + JSON.stringify(messageId) + '\n')
    } catch (error) {
      await index.close()
      throw error
    }
  }

  private reminder(text: string): ReturnType<typeof createUserMessage> {
    return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'schedule' } })
  }

  /**
   * Whether a queued or running execution holds this task's slot.
   * @param id - Task identity.
   * @returns Whether a delivery to the task's reused target Session has not yet reached whole-agent idle; a `new` target holds no slot.
   */
  isExecutionActive(id: ScheduleId): boolean {
    return this.executing.has(id)
  }

  /**
   * Bind a native message to one unchanged saved task in its existing Session.
   * @param sessionId Live destination Session.
   * @param messageId Identity assigned by the native scheduler, never a prompt-supplied id.
   * @returns A checked definition and occurrence, or no authority for merged/foreign deliveries.
   */
  captureDelivery(sessionId: string, messageId: string): ScheduleDeliveryCapture | undefined {
    const captured = this.captureInboxDelivery(sessionId, messageId)
    return captured && 'record' in captured ? captured : undefined
  }

  /**
   * Check the current native inbox receipt even for a one-shot, new Session, or shared notification.
   * @param sessionId - Identity of the source conversation.
   * @param messageId - Original message claimed from the destination inbox.
   * @returns Current single or grouped delivery captured for that exact inbox message.
   */
  captureInboxDelivery(sessionId: string, messageId: string): ScheduleDeliveryCapture | ScheduleInboxCapture | undefined {
    const matches = this.tasks().flatMap((task) => {
      const version = scheduleVersion(task)
      const manual = task.target.kind === 'session' && task.target.sessionId === sessionId
        ? task.manualRuns?.find(run => run.messageId === messageId && run.scheduledAt && run.deliveredAt
          && run.promptSha256 === createHash('sha256').update(task.record.prompt).digest('hex')) : undefined
      if (manual?.scheduledAt) return [
        { task, version, scheduledAt: manual.scheduledAt, runId: manual.runId, ordinary: false, batchSize: 1 },
      ]
      return task.deliveryHistory.records.filter(receipt => receipt.messageId === messageId
        && receipt.targetSessionId === sessionId && (receipt.version === undefined || (receipt.targetVersion
          ?? receipt.version) === version)
        && receipt.prompt === task.record.prompt).map(receipt => ({
        task, version, scheduledAt: receipt.scheduledAt, runId: receipt.runId,
        ordinary: receipt.targetVersion !== undefined, batchSize: receipt.batchSize ?? 1,
      }))
    })
    const match = matches[0]
    if (!match || matches.some(({ task, batchSize }) => task.status === 'paused' || (batchSize > 1 && batchSize !== matches.length))) return undefined
    const persistence = this.ctx.get('sessionPersistence')
    const admission = persistence?.captureAdmission()
    const assertCurrent = () => {
      for (const { task, version } of matches) {
        const current = this.tasks().find(candidate => candidate.record.id === task.record.id)
        if (this.stopping || !current || current.status !== task.status || current.updatedAt !== task.updatedAt || scheduleVersion(
          current) !== version
          || current.channelsReadAccount?.revision !== task.channelsReadAccount?.revision)
          throw new Error('schedule: execution definition changed or stopped')
        if (admission) this.assertTaskOwner(current, admission, false)
      }
      if (persistence && admission) {
        const session = this.ctx.sessions.get(SessionId(sessionId))
        if (!session) throw new SessionAdmissionRejectedError('OWNER_MISMATCH')
        persistence.assertAdmission(admission, session.header)
      }
    }
    assertCurrent()
    const inbox = {
      targetSessionId: sessionId,
      messageId,
      planIds: Object.freeze(matches.map(({ task }) => task.record.id)),
      assertCurrent,
    }
    const { task, version, scheduledAt, runId } = match
    if (matches.length !== 1 || match.ordinary || (admission !== undefined && !task.accountOwner) || task.status !== 'active' || task.target.kind !== 'session' || task.target.sessionId !== sessionId) return inbox
    return { ...inbox, record: structuredClone(task.record), target: structuredClone(task.target), version,
      ...(admission && task.generationBinding?.version === version ? { generationBinding:structuredClone(task.generationBinding) } : {}),
      ...(admission && task.channelsReadAccount?.version === version ? { channelsReadAccountId: task.channelsReadAccount.accountId } : {}),
      scheduledAt, ...(runId === undefined ? {} : { runId }) }
  }

  /**
   * End of this task's current minimum delivery interval.
   * @param task - Current durable task state.
   * @returns Epoch milliseconds while the interval remains in the future.
   */
  deliveryFloorEnd(task: ScheduleTask): number | undefined {
    const end = this.nextAdmissionAt(task)
    return end > Date.now() ? end : undefined
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private async drive(): Promise<void> {
    this.clearTimer()
    const failed = new Set<ScheduleId>()
    const handled = new Set<ScheduleId>()
    const scanNow = Date.now()
    const due = this.tasks().filter(task => task.status === 'active'
      && !this.executing.has(task.record.id)
      && Date.parse(task.pendingOccurrence?.occurrenceAt ?? task.record.scheduledAt) <= scanNow)
    for (const task of due) {
      if (this.stopping) return
      if (handled.has(task.record.id)) continue
      const session = batchSessionOf(task)
      const group = session === undefined ? [task] : due.filter(candidate => batchSessionOf(candidate) === session
        && candidate.pendingOccurrence?.messageId === task.pendingOccurrence?.messageId)
      for (const member of group) handled.add(member.record.id)
      for (const id of await this.deliverDue(group, session !== undefined)) failed.add(id)
    }
    if (this.stopping) return
    const next = this.tasks().filter(task => task.status === 'active'
      && !failed.has(task.record.id)
      && !this.executing.has(task.record.id))
      .reduce<number | undefined>((at, task) => {
        const target = Math.max(Date.parse(task.pendingOccurrence?.occurrenceAt ?? task.record.scheduledAt), this.nextAdmissionAt(task))
        return at === undefined ? target : Math.min(at, target)
      }, undefined)
    if (next !== undefined) {
      this.timer = setTimeout(() => { this.timer = undefined; this.requestDrive() },
        Math.max(0, Math.min(next - Date.now(), MAX_TIMER_DELAY_MS)))
      this.timer.unref()
    }
    await this.drainManualRuns()
  }

  private async drainManualRuns(): Promise<void> {
    // Accepted Run now actions follow the timer: each takes the slot its predecessor released, oldest first.
    for (const task of this.tasks()) {
      if (this.stopping) return
      if (task.manualRuns?.some(run => run.deliveredAt === undefined) !== true
        || this.executing.has(task.record.id) || await this.recoverOutstandingExecution(task)) continue
      await this.deliverNextManual(task)
    }
  }

  /**
   * Deliver one due group in one message and advance each committed member.
   * @param group - One task, or the due recurring tasks of one target Session.
   * @param batch - Whether the message uses the batch framing.
   * @returns Members that remain due after a failure; the timer skips them until the next drive request.
   */
  private async deliverDue(group: readonly ScheduleTask[], batch: boolean): Promise<readonly ScheduleId[]> {
    let admitted = group
    const committed = new Set<ScheduleId>()
    try {
      const candidates: ScheduleTask[] = []
      for (const member of group) {
        if (this.nextAdmissionAt(member) > Date.now() || await this.recoverOutstandingExecution(member)) continue
        candidates.push(member)
      }
      // The check precedes target resolution, so a target made future by clock rollback creates no Session.
      const checkedAt = Date.now()
      admitted = candidates.filter(member => Date.parse(member.pendingOccurrence?.occurrenceAt ?? member.record.scheduledAt) <= checkedAt)
      const first = admitted[0]
      if (first === undefined) return []
      // One verified member spans target resolution and the enqueue; undefined where the deployment admits everyone.
      const admission = this.ctx.get('sessionPersistence')?.captureAdmission()
      for (const member of admitted) this.assertTaskOwner(member, admission, false)
      const reserved = first.pendingOccurrence?.targetSessionId
      if (reserved && this.archived(reserved)) throw new Error('Schedule delivery Session is archived')
      const target = reserved ? { sessionId: reserved, agent: await this.activate(reserved) } : await this.resolveTarget(first, admission)
      if (this.stopping) return []
      const now = Date.now()
      // Session restoration can span a wall-clock rollback; future members keep their timer obligation.
      admitted = admitted.filter(member => Date.parse(member.pendingOccurrence?.occurrenceAt ?? member.record.scheduledAt) <= now)
      const deliveries = admitted.map(task => ({
        task, occurrence: task.pendingOccurrence ?? (isRecurringScheduleRecord(task.record)
          ? resolveRecurringOccurrence(task.record, now) : { occurrenceAt: task.record.scheduledAt }),
      }))
      const single = deliveries[0]
      if (single === undefined) return []
      const text = batch
        ? renderRecurringReminderBatchFraming(deliveries.map(({ task, occurrence }) => ({
          record: task.record, occurrenceAt: occurrence.occurrenceAt,
          occurrenceAtLocal: formatScheduleLocalTime(task.record, occurrence.occurrenceAt),
        })))
        : renderReminderFraming({ ...single.task.record, scheduledAt: single.occurrence.occurrenceAt }, undefined,
          formatScheduleLocalTime(single.task.record, single.occurrence.occurrenceAt))
      const held = deliveries.filter(({ task }) => task.target.kind !== 'new').map(({ task }) => task.record.id)
      const pending = first.pendingOccurrence
      const batchSize = pending?.batchSize ?? deliveries.length
      let sent: SentReminder
      if (pending && await this.enqueued(target.agent, pending.messageId, admission)) {
        sent = { messageId: pending.messageId, deliveredAt: new Date(Date.now()).toISOString(), execution: undefined }
      } else {
        const reminder = this.reminder(text)
        const message = pending ? Object.freeze({ ...reminder, id: pending.messageId }) : reminder
        this.ctx.get('sessionPersistence')?.assertAdmission(admission, target.agent.session.header)
        for (const { task, occurrence } of deliveries) {
          const timed = { targetSessionId: target.sessionId, messageId: message.id, occurrenceAt: occurrence.occurrenceAt,
            ...(occurrence.nextScheduledAt === undefined ? {} : { nextScheduledAt: occurrence.nextScheduledAt }),
            ...(batchSize > 1 ? { batchSize } : {}) }
          await this.commit({ ...task, pendingDelivery: undefined, pendingOccurrence: timed }, false)
        }
        sent = await this.send(target.agent, message, held, admission)
      }
      try {
        for (const { task, occurrence } of deliveries) {
          await this.commit(this.advanced(task, occurrence, {
            scheduledAt: occurrence.occurrenceAt, deliveredAt: sent.deliveredAt, messageId: sent.messageId,
            targetSessionId: target.sessionId,
          }, batchSize))
          committed.add(task.record.id)
        }
      } finally {
        this.settle(held, committed, sent.execution)
      }
      if (pending && sent.messageId === pending.messageId) {
        const restored = this.tasks().find(task => task.record.id === first.record.id)
        if (restored) await this.recoverOutstandingExecution(restored)
      }
      return []
    } catch (error: unknown) {
      // Successful commits and targets made future by clock rollback keep their timer obligation.
      const pending = admitted.filter(member => !committed.has(member.record.id))
      const failedAt = Date.now()
      const ids = pending.map(member => member.record.id)
      this.ctx.logger.warn(`schedule: reminders ${JSON.stringify(ids)} were not acknowledged: ${String(error)}`)
      return pending.filter(
        member => Date.parse(member.pendingOccurrence?.occurrenceAt ?? member.record.scheduledAt) <= failedAt,
      ).map(member => member.record.id)
    }
  }

  /** Earliest wall-clock instant at which this task may admit another delivery. */
  private nextAdmissionAt(task: ScheduleTask): number {
    const receipt = task.lastDelivery
    if (receipt === undefined) return Number.NEGATIVE_INFINITY
    const interval = task.target.kind === 'new' ? this.limits.newSessionIntervalMs : MIN_DELIVERY_INTERVAL_MS
    const occurrence = Date.parse(receipt.scheduledAt)
    // An occurrence whose successor already keeps the interval anchors the floor, so acknowledgment latency neither
    // accumulates across occurrences nor carries a deferral forward.
    const anchor = Date.parse(
      task.pendingOccurrence?.occurrenceAt ?? task.record.scheduledAt,
    ) - occurrence >= interval ? occurrence : Date.parse(receipt.deliveredAt)
    return anchor + interval
  }

  /** Whether the Workspace registry lists this Session as archived; without a registry, no Session is archived. */
  private archived(sessionId: SessionIdType): boolean {
    return this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) ?? false
  }

  /**
   * Reconstruct a still-queued last delivery after a Host restart without storing model completion state.
   * @param task - Task whose last delivered message may still wait in its target inbox.
   * @returns Whether the task holds its slot for that delivery; a woken reminder of a `new` target holds none.
   */
  private async recoverOutstandingExecution(task: ScheduleTask): Promise<boolean> {
    if (this.executing.has(task.record.id)) return true
    const receipt = task.lastDelivery
    // The archived-Session gate blocks the turn that a requeued reminder would wake.
    if (receipt === undefined || this.archived(receipt.targetSessionId)) return false
    const admission = this.ctx.get('sessionPersistence')?.captureAdmission()
    let agent: Agent
    try {
      agent = await this.activate(receipt.targetSessionId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: could not restore the last delivery's Session for task "${task.record.id}": ${String(error)}`)
      return false
    }
    const message = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find(candidate => candidate.id === receipt.messageId)
    if (message === undefined) return false
    const held = this.tasks().filter(candidate => candidate.target.kind !== 'new'
      && candidate.lastDelivery?.messageId === receipt.messageId
      && candidate.lastDelivery.targetSessionId === receipt.targetSessionId).map(candidate => candidate.record.id)
    for (const id of held) this.executing.add(id)
    try {
      if (agent.status === 'idle') {
        // The requeue wakes a turn: the stored task and Session owners must be the member captured before restoration.
        this.assertTaskOwner(task, admission, false)
        this.ctx.get('sessionPersistence')?.assertAdmission(admission, agent.session.header)
        // A restored inbox does not wake an idle Agent by itself. Requeue the
        // same identity at the next-turn tail so followup opens its driver
        // without creating a second logical delivery or Session.
        agent.inbox.remove(message.id)
        agent.followup(message)
        const execution = held.length > 0 ? agent.whenIdle() : undefined
        const flushed = await this.ctx.sessions.flush(agent.session)
        if (!flushed) throw new Error('Session persistence did not acknowledge the recovered reminder')
        if (execution !== undefined) this.watchExecution(held, execution)
      } else if (held.length > 0) {
        this.watchExecution(held, agent.whenIdle())
      }
      return held.includes(task.record.id)
    } catch (error: unknown) {
      for (const id of held) this.executing.delete(id)
      throw error
    }
  }

  /**
   * Enqueue one reminder and wait for Session persistence to acknowledge it.
   * The held tasks hold their slots from the enqueue; a failure releases them.
   * The target Session's stored owner must be the member captured before resolution, still signed in unchanged.
   */
  private async send(
    agent: Agent, message: ReturnType<typeof createUserMessage>, held: readonly ScheduleId[], admission: SessionAdmission | undefined,
  ): Promise<SentReminder> {
    for (const id of held) this.executing.add(id)
    try {
      this.ctx.get('sessionPersistence')?.assertAdmission(admission, agent.session.header)
      agent.followup(message)
      // Capture the activity immediately after wakeup. Waiting for durable flush
      // can miss the whole lifecycle of a fast target Agent.
      const execution = held.length > 0 ? agent.whenIdle() : undefined
      const flushed = await this.ctx.sessions.flush(agent.session)
      if (!flushed) throw new Error('Session persistence did not acknowledge the reminder')
      return { messageId: message.id, deliveredAt: new Date(Date.now()).toISOString(), execution }
    } catch (error: unknown) {
      for (const id of held) this.executing.delete(id)
      throw error
    }
  }

  /** Release each uncommitted held slot now and each committed one at the target Agent's whole-agent idle boundary. */
  private settle(held: readonly ScheduleId[], committed: ReadonlySet<ScheduleId>, execution: Promise<void> | undefined): void {
    for (const id of held) {
      if (!committed.has(id)) this.executing.delete(id)
    }
    const watched = held.filter(id => committed.has(id))
    if (watched.length > 0 && execution !== undefined) this.watchExecution(watched, execution)
  }

  /** Release admitted executions at the target Agent's whole-agent idle boundary, then recompute the timer. */
  private watchExecution(ids: readonly ScheduleId[], execution: Promise<void>): void {
    const finish = (): void => {
      for (const id of ids) this.executing.delete(id)
      if (this.stopping) return
      this.changed()
      this.requestDrive()
    }
    void execution.then(finish, finish)
  }

  /** Apply one receipt to the target, involved Sessions, and history while keeping the scheduled occurrence. */
  private delivered(task: ScheduleTask, receipt: ScheduleDeliveryReceipt, batchSize = 1): ScheduleTask {
    return {
      ...task,
      target: task.target.kind === 'new_once' ? { kind: 'session', sessionId: receipt.targetSessionId } : task.target,
      // Each delivery of a `new` target creates a Session; recording them all would grow the task without bound.
      involvedSessionIds: task.target.kind === 'new'
        ? task.involvedSessionIds
        : [...new Set([...task.involvedSessionIds, receipt.targetSessionId])],
      updatedAt: new Date(Math.max(
        Date.parse(receipt.deliveredAt),
        task.updatedAt === undefined ? Date.parse(receipt.deliveredAt) : Date.parse(task.updatedAt) + 1,
      )).toISOString(),
      pendingDelivery: undefined,
      ...appendDelivery(task, receipt, this.limits.retention, batchSize),
    }
  }

  /** Apply one timed receipt and advance the rule that owns dispatch to its next target. */
  private advanced(task: ScheduleTask, occurrence: RecurringOccurrence, receipt: ScheduleDeliveryReceipt, batchSize: number): ScheduleTask {
    const scheduledAt = occurrence.nextScheduledAt ?? occurrence.occurrenceAt
    return {
      ...this.delivered(task, receipt, batchSize),
      pendingOccurrence: undefined,
      record: { ...task.record, scheduledAt },
      status: occurrence.nextScheduledAt === undefined ? 'ended' : 'active',
    }
  }

  /**
   * Resolve the delivery target and its live Agent.
   * A `new` target reserves its Session identity in the task before creation, so a failed delivery retries the same
   * Session instead of creating another. A stored reserved identity is resolved first and created only when no Session
   * has it, because the Session controller creates a Session with a different id when the named Session has already
   * started a turn. A created Session joins the Workspace registered at `create.cwd` and takes the task title; a `new`
   * target's title adds its launch time in the task's time zone. Neither step blocks delivery.
   */
  private async resolveTarget(task: ScheduleTask, admission: SessionAdmission | undefined): Promise<DeliveryTarget> {
    const { target } = task
    const reserved = target.kind === 'new' ? task.pendingDelivery?.targetSessionId : target.sessionId
    // An archived Session cannot run the reminder, including a retry in an already-created reserved Session.
    if (reserved !== undefined && this.archived(reserved)) {
      throw new RemoteError('schedule/target-archived', `Session ${reserved} is archived`, { sessionId: reserved })
    }
    if (target.kind === 'session') {
      return { sessionId: target.sessionId, agent: await this.activate(target.sessionId) }
    }
    let sessionId: SessionIdType
    let agent: Agent | undefined
    if (target.kind === 'new_once') {
      sessionId = target.sessionId
      agent = await this.reservedAgent(sessionId)
    } else if (task.pendingDelivery === undefined) {
      this.assertTaskOwner(task, admission, true)
      sessionId = SessionId(`session-${randomUUID()}`)
      await this.commit({ ...task, pendingDelivery: { targetSessionId: sessionId } })
    } else {
      sessionId = task.pendingDelivery.targetSessionId
      agent = await this.reservedAgent(sessionId)
    }
    if (agent === undefined) {
      this.assertTaskOwner(task, admission, true)
      agent = await this.createAgent(sessionId, target.create)
    }
    await this.joinWorkspace(sessionId, target.create.cwd)
    this.nameSession(agent, task)
    return { sessionId, agent }
  }

  /**
   * A task that stores its creating member is delivered only for that member. A row saved without one names
   * none: its existing target Session's stored owner still decides, but a fresh Session is never reserved or
   * created for it, so it stays unclaimed instead of being attributed to whoever is signed in.
   * @param fresh - Whether the caller is about to reserve or create a Session for the task.
   */
  private assertTaskOwner(task: ScheduleTask, admission: SessionAdmission | undefined, fresh: boolean): void {
    if (admission === undefined) return
    const owner = task.accountOwner
    if (owner === undefined && !fresh) return
    if (owner?.platformOrigin !== admission.accountOwner.platformOrigin || owner.memberId !== admission.accountOwner.memberId) {
      throw new SessionAdmissionRejectedError('OWNER_MISMATCH')
    }
  }

  /** Resolve the live Agent of a reserved Session; `undefined` means that no Session has its id yet. */
  private async reservedAgent(sessionId: SessionIdType): Promise<Agent | undefined> {
    try {
      return await this.activate(sessionId)
    } catch (error: unknown) {
      if (error instanceof SessionPersistenceNotFoundError
        || (error instanceof RemoteError && error.code === 'session/not-found')) return undefined
      throw error
    }
  }

  /** Resolve through the embedding's activation owner, with the injected Web controller as fallback. */
  private activate(sessionId: SessionIdType): Promise<Agent> {
    return this.ctx.waterfall('schedule/resolve-agent', sessionId, () => this.resolveAgent(sessionId))
  }

  /** Create a reserved Session with the target's working directory and Agent preset, then resolve its live Agent. */
  private async createAgent(sessionId: SessionIdType, create: ScheduleSessionCreateSpec): Promise<Agent> {
    const controller = this.ctx.get('sessionController')
    if (controller === undefined) throw new Error('schedule: no Session creation provider')
    await controller.create({
      sessionId,
      ...(create.cwd === undefined ? {} : { cwd: create.cwd }),
      ...(create.agentPreset === undefined ? {} : { agentPreset: create.agentPreset }),
    })
    return this.activate(sessionId)
  }

  /** Attach a created Session to the Workspace registered at its directory; a failure is logged and does not stop delivery. */
  private async joinWorkspace(sessionId: SessionIdType, cwd: string | undefined): Promise<void> {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined || cwd === undefined) return
    try {
      await (await registry.resolveByPath(cwd))?.attachSession(sessionId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${sessionId} did not join the Workspace at ${cwd}: ${String(error)}`)
    }
  }

  /** Name a created Session that has no title yet; a failure is logged and does not stop delivery. */
  private nameSession(agent: Agent, task: ScheduleTask): void {
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined || titles.get(agent.session) !== undefined) return
    const { title } = task.record
    try {
      titles.rename(agent.session, task.target.kind === 'new' ? `${title} · ${formatScheduleLocalTime(task.record, new Date().toISOString()).slice(0, 16).replace('T', ' ')}` : title)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${agent.id} was not named: ${String(error)}`)
    }
  }
}
