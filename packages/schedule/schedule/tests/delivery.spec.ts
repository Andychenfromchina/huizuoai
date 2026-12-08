import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { createAfterScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import { scheduleVersion } from '../src/delivery-history.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { boundTask } from './harness.ts'

it('acknowledges the real synchronous inbox splice after flush without claiming model execution', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-16T00:00:02.000Z'))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    const loop = await mountAgentLoopTestHarness(ctx)
    const agent = await loop.create(SessionId('delivery-owner'))
    // Maintenance holds model execution while the production followup still records inbox input.
    const releaseMaintenance = Promise.withResolvers<undefined>()
    const maintenance = agent.runMaintenance(() => releaseMaintenance.promise)
    try {
      const resolve = vi.fn(async (_sessionId: SessionId) => ({ agent }))
      ctx.provide('sessionController', { resolveAgent: resolve } as never)
      const record = createAfterScheduleRecord(ScheduleId('receipt'), 'Inbox only', 1, Date.now() - 2000, 'Inbox only')
      const seeded = boundTask(agent.session.id, record)
      const tasks: ScheduleTask[] = [seeded]
      const flushStarted = Promise.withResolvers<undefined>()
      const releaseFlush = Promise.withResolvers<undefined>()
      let eventsAtFlush: readonly SessionEvent[] = []
      ctx.on('session/flush', (session) => {
        eventsAtFlush = session.snapshotEvents()
        flushStarted.resolve(undefined)
        return releaseFlush.promise
      })
      const commit = vi.fn(async (task: ScheduleTask) => { tasks[0] = task })
      const runtime = new ScheduleRuntime(ctx, () => tasks, work => work(), commit, () => {}, {
        retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000,
      }, async sessionId => (await resolve(sessionId)).agent)
      try {
        runtime.requestDrive()
        await flushStarted.promise
        expect(resolve).toHaveBeenCalledWith(agent.session.id)
        const inserted = eventsAtFlush.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
        expect(inserted).toHaveLength(1)
        expect(inserted[0]?.source).toEqual({ kind: 'schedule' })
        expect(agent.inbox.nextTurn).toEqual(inserted)
        const pendingOccurrence = { targetSessionId: agent.session.id, messageId: inserted[0]!.id, occurrenceAt: record.scheduledAt }
        expect(commit).toHaveBeenCalledOnce()
        expect(tasks).toEqual([{ ...seeded, pendingOccurrence }])
        vi.setSystemTime(new Date('2026-09-16T00:00:03.000Z'))
        releaseFlush.resolve(undefined)
        await runtime.dispose()
        expect(commit).toHaveBeenCalledTimes(2)
        const receipt = {
          scheduledAt: record.scheduledAt, deliveredAt: '2026-09-16T00:00:03.000Z', messageId: inserted[0]!.id,
          targetSessionId: agent.session.id,
        }
        expect(tasks).toEqual([{
          ...seeded, status: 'ended', updatedAt: receipt.deliveredAt, lastDelivery: receipt,
          deliveryHistory: {
            records: [{ ...receipt, version: scheduleVersion(seeded), prompt: 'Inbox only' }], earlierRecordsUnavailable: false, earlierRecordsPruned: false,
          },
        }])
        expect(agent.inbox.nextTurn).toEqual(inserted)
        expect(agent.session.snapshotEvents().some(event => event.type === 'assistant/message')).toBe(false)
      } finally {
        releaseFlush.resolve(undefined)
        await runtime.dispose()
      }
    } finally {
      agent.cancel({ kind: 'user' })
      releaseMaintenance.resolve(undefined)
      await maintenance
    }
  } finally {
    await ctx.fiber.dispose()
    vi.useRealTimers()
  }
})


it('recovers an enqueued timed occurrence after loss of its receipt without sending a second message', async () => {
  vi.useFakeTimers()
  const at = new Date('2026-09-16T00:00:00Z')
  vi.setSystemTime(at)
  const ctx = new Context()
  const release = Promise.withResolvers<undefined>()
  try {
    await mountAgentLoopTestDependencies(ctx)
    const loop = await mountAgentLoopTestHarness(ctx)
    const agent = await loop.create(SessionId('timed-recovery'))
    const maintenance = agent.runMaintenance(() => release.promise)
    const record = createEveryScheduleRecord(ScheduleId('recover'), 'Read', 21600, +at - 21600000, 'Read')
    const tasks = [boundTask(agent.session.id, record)]
    const make = (commit: (task: ScheduleTask) => Promise<void>) => new ScheduleRuntime(
      ctx, () => tasks, work => work(), commit, () => {},
      { retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000 }, async () => agent,
    )
    ctx.on('session/flush', async () => {})
    const first = make(async (task) => {
      if (task.lastDelivery) throw Error('receipt write interrupted')
      tasks[0] = task
    })
    first.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    await first.dispose()
    const original = agent.inbox.nextTurn[0]!
    expect(original).toBeDefined()
    expect(tasks[0]!.lastDelivery).toBeUndefined()
    vi.setSystemTime(+at + 21600000 + 1000)
    const reopened = make(async (task) => { tasks[0] = task })
    try {
      reopened.requestDrive()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks[0]!.lastDelivery).toMatchObject({ scheduledAt: at.toISOString(), messageId: original.id })
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([original.id])
    } finally {
      await reopened.dispose()
      agent.cancel({ kind: 'user' })
      release.resolve(undefined)
      await maintenance
    }
  } finally {
    release.resolve(undefined)
    await ctx.fiber.dispose()
    vi.useRealTimers()
  }
})
