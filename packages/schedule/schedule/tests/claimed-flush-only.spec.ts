import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { boundTask } from './harness.ts'

it.each([
  ['receipt', false], ['flush', false], ['receipt', true], ['flush', true],
] as const)('recovers a claimed reminder after %s interruption, isolated scheduler registry %s', async (fault, isolated) => {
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
    const runtimeContext = isolated ? ctx.isolate('sessionProjections') : ctx
    if (isolated) expect(runtimeContext.get('sessionProjections')).toBeUndefined()
    const make = (commit: (task: ScheduleTask) => Promise<void>) => new ScheduleRuntime(
      runtimeContext, () => tasks, work => work(), commit, () => {},
      { retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000 }, async () => agent,
    )
    let permitFlush = fault !== 'flush'
    let flushFailures = 0
    ctx.on('session/flush', async () => {
      if (permitFlush) return
      flushFailures++
      throw Error('journal flush interrupted')
    })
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
    const claimed: string[] = []
    ctx.on('agent/inbox/claimed', ({ message }) => { claimed.push(message.id) })
    ctx.on('agent/pre-step', () => Promise.resolve({ kind: 'reject' }))
    release.resolve(undefined)
    await maintenance
    await vi.advanceTimersByTimeAsync(0)
    expect(claimed).toEqual([original.id])
    expect(agent.inbox.nextTurn).toHaveLength(0)
    expect(flushFailures > 0).toBe(fault === 'flush')
    permitFlush = true
    expect(ctx.get('sessionPersistence')).toBeUndefined()
    expect(agent.session.deriveMessages().some(message => message.role === 'user' && message.id === original.id)).toBe(false)
    vi.setSystemTime(+at + 1000)
    const reopened = make(async (task) => { tasks[0] = task })
    try {
      reopened.requestDrive()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks[0]!.lastDelivery).toMatchObject({ scheduledAt: at.toISOString(), messageId: original.id })
      expect(agent.inbox.nextTurn).toHaveLength(0)
      const inserted = agent.session.snapshotEvents().flatMap(event => event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn' ? event.data.inserted : [])
      expect(inserted.map(message => message.id)).toEqual([original.id])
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
