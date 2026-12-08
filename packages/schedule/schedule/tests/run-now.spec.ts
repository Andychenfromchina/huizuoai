/** Run now is one user action: its own recorded run, kept on a repeat, queued behind a running execution, never a timed occurrence. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { ScheduleId, createRRuleScheduleRecord, renderReminderFraming } from '../src/domain.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import { scheduleTaskSchema, type ScheduleTask } from '../src/storage.ts'
import { seededTask } from './harness.ts'

const LIMITS = { retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000 }
const DAILY = 'DTSTART;TZID=Asia/Shanghai:20261123T132000\nRRULE:FREQ=DAILY'

/** A live Agent whose model execution is held, so delivered reminders stay in its inbox and the task keeps its slot. */
async function heldAgentFixture(withMember = false) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-22T12:00:00.000Z'))
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const owner = { platformOrigin: 'https://member.example.test', memberId: 'run-owner' }
  let current = owner
  let root: string | undefined
  if (withMember) {
    root = await mkdtemp(join(tmpdir(), 'run-now-member-'))
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'none' })
    ctx.sessionPersistence.registerAdmissionPolicy(() => {
      const captured = current
      return { accountOwner: captured, assertCurrent() {
        if (captured !== current) throw new Error('member changed')
      } }
    })
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: join(root, 'workspace') })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(WorkspaceRegistry)
  }
  const loop = await mountAgentLoopTestHarness(ctx)
  const agent = await loop.create(SessionId('run-now-owner'))
  const release = Promise.withResolvers<undefined>()
  const maintenance = agent.runMaintenance(() => release.promise)
  ctx.provide('sessionController', { resolveAgent: async () => ({ agent }) } as never)
  ctx.on('session/flush', () => {})
  const record = createRRuleScheduleRecord(ScheduleId('daily-video'), 'Daily video', 'Make and publish today\'s video', DAILY, Date.now())
  const tasks: ScheduleTask[] = [seededTask(record, { kind: 'session', sessionId: agent.session.id },
    withMember ? { accountOwner: owner } : {})]
  const commit = vi.fn(async (task: ScheduleTask) => { tasks[0] = task })
  const runtime = (): ScheduleRuntime => new ScheduleRuntime(ctx, () => tasks, work => work(), commit, () => {}, LIMITS, async () => agent)
  const queuedTexts = (): string[] => agent.inbox.nextTurn.map(message => message.content.map(part => part.type === 'text' ? part.text : '').join(''))
  const dispose = async (): Promise<void> => {
    release.resolve(undefined)
    await maintenance
    vi.useRealTimers()
    await ctx.fiber.dispose()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  }
  return { ctx, agent, record, tasks, commit, runtime, queuedTexts, dispose,
    signIn(memberId: string) { current = { ...owner, memberId } }, owner }

}

it('frames a Run now delivery as a new independent run and leaves the timed framing unchanged', () => {
  const record = { id: ScheduleId('daily-video'), prompt: 'Make the video', scheduledAt: '2026-11-22T11:11:20.123Z' }
  expect(renderReminderFraming(record)).toBe([
    '[SCHEDULE REMINDER]', 'This is a scheduled message from the user', 'schedule_id_json: "daily-video"',
    'occurrence_at: 2026-11-22T11:11:20.123Z', 'reminder_prompt_json: "Make the video"',
  ].join('\n'))
  const manual = renderReminderFraming(record, 'click-1').split('\n')
  expect(manual.slice(0, 6)).toEqual([
    '[SCHEDULE REMINDER]', 'This is a scheduled message from the user', 'schedule_id_json: "daily-video"',
    'occurrence_at: 2026-11-22T11:11:20.123Z', 'trigger: manual_run_now', 'run_id_json: "click-1"',
  ])
  expect(manual[6]).toContain('new, independent run')
  expect(manual[6]).toContain('are not reasons to skip')
  expect(manual.at(-1)).toBe('reminder_prompt_json: "Make the video"')
})

it('records which action caused a manual delivery and keeps the recurring occurrence', async () => {
  const f = await heldAgentFixture()
  const runtime = f.runtime()
  try {
    const result = await runtime.runNow(f.record.id, undefined, 'click-1')
    expect(result).toMatchObject({ admitted: true })
    const task = f.tasks[0]!
    expect(task.lastDelivery).toMatchObject({ origin: 'manual', runId: 'click-1', scheduledAt: '2026-11-22T12:00:00.000Z', targetSessionId: f.agent.session.id })
    expect(task.record.scheduledAt).toBe(f.record.scheduledAt)
    expect(task.record).toMatchObject({ kind: 'rrule', rrule: DAILY })
    expect(task.manualRuns).toEqual([expect.objectContaining({ runId: 'click-1', messageId: task.lastDelivery!.messageId, scheduledAt: '2026-11-22T12:00:00.000Z', deliveredAt: task.lastDelivery!.deliveredAt })])
    expect(f.queuedTexts()).toHaveLength(1)
    expect(f.queuedTexts()[0]).toContain('occurrence_at_local: 2026-11-22T20:00:00+08:00')
    expect(f.queuedTexts()[0]).toContain('trigger: manual_run_now\nrun_id_json: "click-1"')
    // The stored shape round-trips through the persisted schema.
    expect(scheduleTaskSchema.parse(JSON.parse(JSON.stringify(task))).lastDelivery).toMatchObject({ origin: 'manual', runId: 'click-1' })
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})

it('keeps one run for a repeat of the same action, while delivered, while queued and after a restart', async () => {
  const f = await heldAgentFixture()
  const runtime = f.runtime()
  try {
    await runtime.runNow(f.record.id, undefined, 'click-1')
    const delivered = f.tasks[0]!
    expect(await runtime.runNow(f.record.id, undefined, 'click-1')).toMatchObject({ admitted: true })
    await runtime.runNow(f.record.id, undefined, 'click-2')
    expect(await runtime.runNow(f.record.id, undefined, 'click-2')).toMatchObject({ admitted: true })
    expect(f.tasks[0]!.manualRuns?.map(run => [run.runId, run.deliveredAt !== undefined])).toEqual([['click-1', true], ['click-2', false]])
    const restarted = f.runtime()
    expect(await restarted.runNow(f.record.id, undefined, 'click-1')).toMatchObject({ admitted: true })
    expect(await restarted.runNow(f.record.id, undefined, 'click-2')).toMatchObject({ admitted: true })
    await restarted.dispose()
    expect(f.tasks[0]!.manualRuns?.map(run => [run.runId, run.deliveredAt !== undefined])).toEqual([['click-1', true], ['click-2', false]])
    expect(f.tasks[0]!.deliveryHistory.records.filter(receipt => receipt.origin === 'manual')).toHaveLength(1)
    expect(f.tasks[0]!.lastDelivery).toEqual(delivered.lastDelivery)
    expect(f.queuedTexts()).toHaveLength(1)
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})

it('queues a second action made seconds later behind the running execution without touching that execution', async () => {
  const f = await heldAgentFixture()
  const runtime = f.runtime()
  try {
    await runtime.runNow(f.record.id, undefined, 'click-1')
    const first = f.tasks[0]!
    vi.setSystemTime(new Date('2026-11-22T12:00:05.000Z'))
    expect(await runtime.runNow(f.record.id, undefined, 'click-2')).toMatchObject({ admitted: true })
    const queued = f.tasks[0]!
    expect(queued.manualRuns?.at(-1)).toEqual({ runId: 'click-2' })
    // Queuing changes neither the first run's receipt nor the task revision its in-flight execution captured.
    expect(queued.lastDelivery).toEqual(first.lastDelivery)
    expect(queued.updatedAt).toBe(first.updatedAt)
    expect(queued.record).toEqual(first.record)
    expect(f.queuedTexts()).toHaveLength(1)
    expect(runtime.isExecutionActive(f.record.id)).toBe(true)
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})

it('delivers each queued action as its own run once the slot frees, oldest first, inside the timed interval', async () => {
  const f = await heldAgentFixture()
  const first = f.runtime()
  await first.runNow(f.record.id, undefined, 'click-1')
  await first.runNow(f.record.id, undefined, 'click-2')
  await first.runNow(f.record.id, undefined, 'click-3')
  await first.dispose()
  expect(f.tasks[0]!.manualRuns?.filter(run => run.deliveredAt === undefined).map(run => run.runId)).toEqual(['click-2', 'click-3'])
  // The first run's message has left the inbox; ten seconds later a runtime with a free slot takes the queue.
  f.agent.inbox.remove(f.tasks[0]!.lastDelivery!.messageId)
  vi.setSystemTime(new Date('2026-11-22T12:00:10.000Z'))
  const next = f.runtime()
  try {
    next.requestDrive()
    await vi.waitFor(() => { expect(f.tasks[0]!.lastDelivery?.runId).toBe('click-2') })
    expect(f.tasks[0]!.manualRuns?.filter(run => run.deliveredAt === undefined).map(run => run.runId)).toEqual(['click-3'])
    // The queued run's occurrence is sampled when it is delivered (the fake clock moves while waiting), not copied from the first.
    const second = f.tasks[0]!.lastDelivery!
    expect(second.origin).toBe('manual')
    expect(Date.parse(second.scheduledAt)).toBeGreaterThanOrEqual(Date.parse('2026-11-22T12:00:10.000Z'))
    expect(Date.parse(second.scheduledAt)).toBeLessThan(Date.parse('2026-11-22T12:01:00.000Z'))
    expect(f.tasks[0]!.record).toMatchObject({ kind: 'rrule', rrule: DAILY })
    const manual = f.tasks[0]!.deliveryHistory.records.filter(receipt => receipt.origin === 'manual')
    expect(manual.map(receipt => receipt.runId)).toEqual(['click-1', 'click-2'])
    expect(new Set(manual.map(receipt => receipt.messageId)).size).toBe(2)
    expect(new Set(manual.map(receipt => receipt.scheduledAt)).size).toBe(2)
    expect(f.tasks[0]!.record.scheduledAt).toBe(f.record.scheduledAt)
    expect(f.queuedTexts()).toHaveLength(1)
    expect(f.queuedTexts()[0]).toContain('run_id_json: "click-2"')
  } finally {
    await next.dispose()
    await f.dispose()
  }
})

it('keeps the single slot and the interval for a caller that names no action', async () => {
  const f = await heldAgentFixture()
  const runtime = f.runtime()
  try {
    expect(await runtime.runNow(f.record.id)).toMatchObject({ admitted: true })
    expect(f.tasks[0]!.lastDelivery).toMatchObject({ origin: 'manual' })
    expect(await runtime.runNow(f.record.id)).toMatchObject({ admitted: false })
    expect(f.tasks[0]!.manualRuns).toHaveLength(1)
    expect(f.queuedTexts()).toHaveLength(1)
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})

it('accepts a stored task without the new fields and rejects a malformed action identity', () => {
  const f = seededTask(createRRuleScheduleRecord(ScheduleId('legacy'), 'Legacy', 'Legacy', DAILY, Date.parse('2026-11-22T12:00:00.000Z')),
    { kind: 'session', sessionId: SessionId('legacy-owner') })
  const stored = JSON.parse(JSON.stringify(f)) as Record<string, unknown>
  expect(scheduleTaskSchema.parse(stored).manualRuns).toBeUndefined()
  expect(() => scheduleTaskSchema.parse({ ...stored, manualRuns: [{ runId: 'two words' }] })).toThrow()
  expect(() => scheduleTaskSchema.parse({ ...stored, manualRuns: [{ runId: 'click-9' }, { runId: 'click-9' }] })).toThrow()
  expect(scheduleTaskSchema.parse({ ...stored, manualRuns: [{ runId: 'click-9' }] }).manualRuns).toEqual([{ runId: 'click-9' }])
})

it('completes a run whose message was enqueued but whose receipt was not saved, without sending it again', async () => {
  const f = await heldAgentFixture()
  let failReceipt = true
  f.commit.mockImplementation(async (task: ScheduleTask) => {
    if (failReceipt && task.lastDelivery?.runId === 'click-1') { failReceipt = false; throw new Error('receipt store unavailable') }
    f.tasks[0] = task
  })
  const first = f.runtime()
  await expect(first.runNow(f.record.id, undefined, 'click-1')).rejects.toThrow('receipt store unavailable')
  await first.dispose()
  // The message is in the Session, the action is recorded with that message, and no receipt exists.
  expect(f.queuedTexts()).toHaveLength(1)
  const messageId = f.agent.inbox.nextTurn[0]!.id
  expect(f.tasks[0]!.lastDelivery).toBeUndefined()
  expect(f.tasks[0]!.manualRuns).toEqual([expect.objectContaining({ runId: 'click-1', messageId })])
  expect(f.tasks[0]!.manualRuns![0]!.deliveredAt).toBeUndefined()
  // A stopped runtime without an acknowledgment grants no binding.
  expect(first.captureDelivery(f.agent.session.id, messageId)).toBeUndefined()
  const restarted = f.runtime()
  try {
    // The recorded action grants no binding until its acknowledgment is saved; the same action then completes it.
    expect(restarted.captureDelivery(f.agent.session.id, messageId)).toBeUndefined()
    expect(await restarted.runNow(f.record.id, undefined, 'click-1')).toMatchObject({ admitted: true })
    expect(restarted.captureDelivery(f.agent.session.id, messageId)).toMatchObject({ runId: 'click-1', messageId })
    expect(f.queuedTexts()).toHaveLength(1)
    expect(f.agent.inbox.nextTurn[0]!.id).toBe(messageId)
    expect(f.tasks[0]!.lastDelivery).toMatchObject({ origin: 'manual', runId: 'click-1', messageId })
    expect(f.tasks[0]!.deliveryHistory.records.filter(receipt => receipt.runId === 'click-1')).toHaveLength(1)
    expect(restarted.isExecutionActive(f.record.id)).toBe(true)
    expect(await restarted.runNow(f.record.id, undefined, 'click-1')).toMatchObject({ admitted: true })
    expect(f.queuedTexts()).toHaveLength(1)
  } finally {
    await restarted.dispose()
    await f.dispose()
  }
})

it('does not acknowledge a reserved queued message when the member changes during its flush', async () => {
  const f = await heldAgentFixture(true)
  const runtime = f.runtime()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  try {
    f.commit.mockImplementation(async (task) => {
      if (task.lastDelivery) throw new Error('lost original receipt')
      f.tasks[0] = task
    })
    await expect(runtime.runNow(f.record.id, undefined, 'queued')).rejects.toThrow('lost original receipt')
    f.commit.mockImplementation(async (task) => { f.tasks[0] = task })
    const original = f.agent.inbox.nextTurn[0]!.id
    f.ctx.on('session/flush', () => { entered.resolve(undefined); return release.promise })
    const retry = runtime.runNow(f.record.id, undefined, 'queued')
    await entered.promise
    f.signIn('other-member')
    release.resolve(undefined)
    await expect(retry).rejects.toThrow()
    expect(f.agent.inbox.nextTurn.map(message => message.id)).toEqual([original])
    expect(f.tasks[0]?.lastDelivery).toBeUndefined()
  } finally {
    release.resolve(undefined)
    await runtime.dispose()
    await f.dispose()
  }
})

it('keeps one run for an action whose receipt was pruned from the display history', async () => {
  const f = await heldAgentFixture()
  const pruning = { retention: { days: 30, records: 1 }, newSessionIntervalMs: 3_600_000 }
  const runtime = (): ScheduleRuntime => new ScheduleRuntime(
    f.ctx,
    () => f.tasks,
    work => work(),
    f.commit,
    () => {},
    pruning,
    async () => f.agent,
  )
  const first = runtime()
  await first.runNow(f.record.id, undefined, 'click-1')
  await first.dispose()
  f.agent.inbox.remove(f.tasks[0]!.lastDelivery!.messageId)
  vi.setSystemTime(new Date('2026-11-22T12:05:00.000Z'))
  const second = runtime()
  try {
    await second.runNow(f.record.id, undefined, 'click-2')
    expect(f.tasks[0]!.deliveryHistory.records.map(receipt => receipt.runId)).toEqual(['click-2'])
    const before = structuredClone(f.tasks[0]!)
    expect(await second.runNow(f.record.id, undefined, 'click-1')).toMatchObject({ admitted: true })
    expect(f.tasks[0]).toEqual(before)
    expect(f.queuedTexts()).toHaveLength(1)
    expect(f.queuedTexts()[0]).toContain('run_id_json: "click-2"')
  } finally {
    await second.dispose()
    await f.dispose()
  }
})

it('gives two actions at the same millisecond their own message, receipt and business binding', async () => {
  const f = await heldAgentFixture()
  const first = f.runtime()
  await first.runNow(f.record.id, undefined, 'click-a')
  await first.dispose()
  const firstMessage = f.tasks[0]!.lastDelivery!.messageId
  f.agent.inbox.remove(firstMessage)
  const second = f.runtime()
  try {
    await second.runNow(f.record.id, undefined, 'click-b')
    const [a, b] = f.tasks[0]!.deliveryHistory.records.filter(receipt => receipt.origin === 'manual')
    expect(a!.scheduledAt).toBe(b!.scheduledAt)
    expect(a!.messageId).not.toBe(b!.messageId)
    expect([a!.runId, b!.runId]).toEqual(['click-a', 'click-b'])
    expect(second.captureDelivery(f.agent.session.id, a!.messageId)).toMatchObject({ runId: 'click-a', scheduledAt: a!.scheduledAt })
    expect(second.captureDelivery(f.agent.session.id, b!.messageId)).toMatchObject({ runId: 'click-b', scheduledAt: b!.scheduledAt })
  } finally {
    await second.dispose()
    await f.dispose()
  }
})

it('checks the member before it answers for a known action', async () => {
  const f = await heldAgentFixture(true)
  const runtime = f.runtime()
  try {
    await runtime.runNow(f.record.id, undefined, 'click-1')
    const before = structuredClone(f.tasks[0]!)
    const commits = f.commit.mock.calls.length
    f.signIn('other-member')
    await expect(runtime.runNow(f.record.id, undefined, 'click-1')).rejects.toMatchObject({ name: 'SessionAdmissionRejectedError', reason: 'OWNER_MISMATCH' })
    await expect(runtime.runNow(f.record.id, undefined, 'click-foreign')).rejects.toMatchObject({ name: 'SessionAdmissionRejectedError', reason: 'OWNER_MISMATCH' })
    expect(f.tasks[0]).toEqual(before)
    expect(f.commit.mock.calls.length).toBe(commits)
    expect(f.queuedTexts()).toHaveLength(1)
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})

it('writes nothing for an action the member, a stopped runtime or an archived target refuses', async () => {
  const f = await heldAgentFixture(true)
  const runtime = f.runtime()
  try {
    f.signIn('other-member')
    await expect(runtime.runNow(f.record.id, undefined, 'click-foreign')).rejects.toMatchObject({ name: 'SessionAdmissionRejectedError', reason: 'OWNER_MISMATCH' })
    f.signIn(f.owner.memberId)
    await f.ctx.workspaceRegistry.archiveSession(f.agent.session.id)
    expect(f.ctx.workspaceRegistry.archivedSessionIds).toContain(f.agent.session.id)
    await expect(runtime.runNow(f.record.id, undefined, 'click-archived')).rejects.toMatchObject({ code: 'schedule/target-archived' })
    await runtime.dispose()
    await expect(runtime.runNow(f.record.id, undefined, 'click-stopped')).rejects.toThrow('Schedule runtime is stopping')
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.tasks[0]!.manualRuns).toBeUndefined()
    expect(f.queuedTexts()).toHaveLength(0)
  } finally {
    await f.dispose()
  }
})

it('records nothing for a queued action whose target is archived while an execution is running', async () => {
  const f = await heldAgentFixture(true)
  const runtime = f.runtime()
  try {
    await runtime.runNow(f.record.id, undefined, 'click-1')
    const before = structuredClone(f.tasks[0]!)
    const commits = f.commit.mock.calls.length
    await f.ctx.workspaceRegistry.archiveSession(f.agent.session.id)
    expect(f.ctx.workspaceRegistry.archivedSessionIds).toContain(f.agent.session.id)
    await expect(runtime.runNow(f.record.id, undefined, 'click-2')).rejects.toMatchObject({ code: 'schedule/target-archived' })
    expect(f.tasks[0]).toEqual(before)
    expect(f.commit.mock.calls.length).toBe(commits)
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})

it('retries a per-run target in its reserved Session after the enqueue was not acknowledged', async () => {
  const f = await heldAgentFixture()
  const reserved = f.agent.session.id
  f.tasks[0] = { ...f.tasks[0]!, target: { kind: 'new', create: {} }, involvedSessionIds: [], pendingDelivery: { targetSessionId: reserved } }
  let acknowledge = false
  f.ctx.on('session/flush', () => { if (!acknowledge) throw new Error('flush refused') })
  const runtime = f.runtime()
  try {
    await expect(runtime.runNow(f.record.id, undefined, 'click-1')).rejects.toThrow()
    // The action and its message are recorded, and the reservation survived that write.
    expect(f.tasks[0].pendingDelivery).toEqual({ targetSessionId: reserved })
    expect(f.tasks[0].manualRuns).toEqual([expect.objectContaining({ runId: 'click-1' })])
    expect(f.tasks[0].manualRuns![0]!.deliveredAt).toBeUndefined()
    expect(f.tasks[0].lastDelivery).toBeUndefined()
    const messageId = f.tasks[0].manualRuns![0]!.messageId
    // The message is still in the inbox, but the Session has not acknowledged it: a retry does not acknowledge the run.
    await expect(runtime.runNow(f.record.id, undefined, 'click-1')).rejects.toThrow()
    expect(f.tasks[0].manualRuns![0]!.deliveredAt).toBeUndefined()
    expect(f.tasks[0].lastDelivery).toBeUndefined()
    expect(f.queuedTexts()).toHaveLength(1)
    acknowledge = true
    expect(await runtime.runNow(f.record.id, undefined, 'click-1')).toMatchObject({ admitted: true })
    // The retry lands in the same reserved Session with the same message: no second Session, no second message.
    expect(f.tasks[0].lastDelivery).toMatchObject({ origin: 'manual', runId: 'click-1', targetSessionId: reserved, messageId })
    expect(f.tasks[0].pendingDelivery).toBeUndefined()
    expect(f.queuedTexts()).toHaveLength(1)
    expect(f.tasks[0].deliveryHistory.records).toHaveLength(1)
  } finally {
    await runtime.dispose()
    await f.dispose()
  }
})
