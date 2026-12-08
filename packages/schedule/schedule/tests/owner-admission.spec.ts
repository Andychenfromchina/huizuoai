/** Scheduled deliveries are attributed to the stored owner of their target, never to whoever is signed in. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionId, type AccountOwner } from '@deepseek-ai/dsh-session'
import { ScheduleRuntime } from '../src/runtime.ts'
import { createAfterScheduleRecord, createDailyScheduleRecord, ScheduleId } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { agentFor, boundTask, harness, memberAdmission, seededTask, seedTasks, taskTable } from './harness.ts'

const A: AccountOwner = { platformOrigin: 'https://membership.example.test', memberId: 'member-a' }
const B: AccountOwner = { platformOrigin: 'https://membership.example.test', memberId: 'member-b' }
const ORIGINAL = SessionId('original')
const LIMITS = { retention: { days: 30, records: 200 }, newSessionIntervalMs: 3_600_000 }
const tests: Awaited<ReturnType<typeof harness>>[] = []
const runtimes: ScheduleRuntime[] = []
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T00:00:00Z')) })
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose()))
  await Promise.all(tests.splice(0).map(test => test.ctx.fiber.dispose()))
  vi.useRealTimers()
})

/** A runtime over one cached target Agent whose Session header stores `owner` (null: none), with member A signed in. */
async function setup(tasks: ScheduleTask[], owner: AccountOwner | null = A) {
  const member = memberAdmission(A)
  const test = await harness({ admission: member }); tests.push(test)
  const agent = agentFor(test.ctx, 'original', owner === null ? undefined : { accountOwner: owner })
  test.resolve.mockResolvedValue({ agent })
  const store = async (task: ScheduleTask) => {
    tasks[tasks.findIndex(current => current.record.id === task.record.id)] = task
  }
  const commit = vi.fn(store)
  const runtime = new ScheduleRuntime(
    test.ctx,
    () => tasks,
    work => work(),
    (task, notify = true) => notify ? commit(task) : store(task),
    () => {},
    LIMITS,
    test.resolveAgent,
  )
  runtimes.push(runtime)
  return { ...test, member, agent, followup: agent.followup, runtime, commit }
}
const dueOnce = (id: string): ScheduleTask =>
  boundTask(ORIGINAL, createAfterScheduleRecord(ScheduleId(id), 'Remember', 1, Date.now() - 2000, 'Remember'))
/** 07:00 Asia/Shanghai daily, created an hour before its first occurrence and due now. */
const dueDaily = (): ScheduleTask => boundTask(ORIGINAL, createDailyScheduleRecord(
  ScheduleId('daily'), 'Publish', { time: '07:00:00', time_zone: 'Asia/Shanghai' }, Date.parse('2026-09-15T22:00:00Z'), 'Publish'))

it('delivers outside the async context of the caller that requested the drive', async () => {
  const editor = new AsyncLocalStorage<string>()
  const tasks = [dueOnce('scoped')]
  const test = await setup(tasks)
  const seen: (string | undefined)[] = []
  test.followup.mockImplementation(() => { seen.push(editor.getStore()) })
  editor.run('schedule_edit tool call', () => { test.runtime.requestDrive() })
  await vi.advanceTimersByTimeAsync(0)
  expect(seen).toEqual([undefined])
  expect(test.commit).toHaveBeenCalledOnce()
})

it('delivers the daily occurrence exactly once to its owner after a switch away and back', async () => {
  const tasks = [dueDaily()]
  const before = tasks[0]!.record.scheduledAt
  const test = await setup(tasks)
  test.member.signIn(B)
  test.member.signIn(A)
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.followup).toHaveBeenCalledOnce()
  expect(test.commit).toHaveBeenCalledOnce()
  expect(tasks[0]).toMatchObject({ status: 'active', record: { kind: 'daily', timeZone: 'Asia/Shanghai' } })
  expect(Date.parse(tasks[0]!.record.scheduledAt)).toBeGreaterThan(Date.parse(before))
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.followup).toHaveBeenCalledOnce()
})

it('keeps the occurrence due and enqueues nothing while another member is signed in, then delivers it once to the returned owner', async () => {
  const tasks = [dueDaily()]
  const seeded = structuredClone(tasks[0]!)
  const test = await setup(tasks)
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    test.member.signIn(B)
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.followup).not.toHaveBeenCalled()
    expect(test.flush).not.toHaveBeenCalled()
    expect(test.commit).not.toHaveBeenCalled()
    expect(tasks).toEqual([seeded])
    // A refusal arms no retry timer.
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(test.followup).not.toHaveBeenCalled()

    test.member.signIn(A)
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.followup).toHaveBeenCalledOnce()
    expect(test.commit).toHaveBeenCalledOnce()
    expect(tasks[0]?.status).toBe('active')
  } finally { warn.mockRestore() }
})

it.each([
  ['another member signs in', [B]],
  ['the owner signs out and back in', [B, A]],
] as const)('enqueues nothing when %s between target resolution and the enqueue', async (_case, switches) => {
  const tasks = [dueOnce('raced')]
  const test = await setup(tasks)
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    test.resolve.mockImplementation(async () => {
      for (const next of switches) test.member.signIn(next)
      return { agent: test.agent }
    })
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.resolve).toHaveBeenCalledOnce()
    expect(test.followup).not.toHaveBeenCalled()
    expect(test.commit).not.toHaveBeenCalled()
  } finally { warn.mockRestore() }
})

it('leaves a target Session without a stored owner unclaimed', async () => {
  const tasks = [dueOnce('ownerless')]
  const test = await setup(tasks, null)
  expect(test.agent.session.header.accountOwner).toBeUndefined()
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.followup).not.toHaveBeenCalled()
    expect(test.commit).not.toHaveBeenCalled()
  } finally { warn.mockRestore() }
})

it('delivers a fixed-target row saved without an owner by its Session owner, and a row naming another member to no one', async () => {
  const legacy = dueOnce('legacy')
  expect(legacy).not.toHaveProperty('accountOwner')
  const foreign = { ...dueOnce('foreign-row'), accountOwner: B }
  const tasks = [legacy, foreign]
  const test = await setup(tasks)
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.followup).toHaveBeenCalledOnce()
    expect(tasks[0]?.status).toBe('ended')
    expect(tasks[1]).toEqual(foreign)
  } finally { warn.mockRestore() }
})

it('refuses a manual run for another member without enqueueing', async () => {
  const tasks = [dueOnce('manual')]
  const test = await setup(tasks)
  test.member.signIn(B)
  await expect(test.runtime.runNow(ScheduleId('manual'))).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
  expect(test.followup).not.toHaveBeenCalled()
  expect(test.commit).not.toHaveBeenCalled()
})

it('reserves and creates a fresh target only for the member the task names', async () => {
  const rule = (id: string) => createAfterScheduleRecord(ScheduleId(id), 'Remember', 1, Date.now() - 2000, 'Remember')
  const unowned = seededTask(rule('unowned'), { kind: 'new', create: {} })
  const foreign = seededTask(rule('foreign'), { kind: 'new', create: {} }, { accountOwner: B })
  const tasks = [unowned, foreign]
  const test = await setup(tasks)
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.createSession).not.toHaveBeenCalled()
    expect(test.commit).not.toHaveBeenCalled()
    expect(tasks).toEqual([unowned, foreign])

    tasks.push(seededTask(rule('owned'), { kind: 'new', create: {} }, { accountOwner: A }))
    test.runtime.requestDrive()
    await vi.advanceTimersByTimeAsync(0)
    expect(test.createSession).toHaveBeenCalledOnce()
    expect(test.followup).toHaveBeenCalledOnce()
    expect(tasks[2]?.status).toBe('ended')
  } finally { warn.mockRestore() }
})

it('stores the creating member on a new task, keeps it through an edit by another member, and stores none without a policy', async () => {
  const member = memberAdmission(A)
  const test = await harness({ admission: member }); tests.push(test)
  const daily = { kind: 'daily', daily: { time: '07:00:00', time_zone: 'Asia/Shanghai' } } as const
  const created = await test.service.remoteCreate({ title: 'Publish', prompt: 'Publish', timing: daily, target: { kind: 'new' } })
  expect(taskTable(test.ctx).get(created.id)?.accountOwner).toEqual(A)
  member.signIn(B)
  await test.service.remoteEdit({ id: created.id, action: 'update', patch: { title: 'Publish daily' } })
  expect(taskTable(test.ctx).get(created.id)).toMatchObject({ accountOwner: A, record: { title: 'Publish daily' } })

  const open = await harness(); tests.push(open)
  const plain = await open.service.remoteCreate({ title: 'Publish', prompt: 'Publish', timing: daily, target: { kind: 'new' } })
  expect(taskTable(open.ctx).get(plain.id)).not.toHaveProperty('accountOwner')
})

it('retries a refused occurrence once when the membership display changes', async () => {
  const seeded = dueOnce('redriven')
  const member = memberAdmission(A)
  const test = await harness({
    admission: member,
    beforeService: async (_ctx, facility) => { await seedTasks(facility, [seeded]) },
  }); tests.push(test)
  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    // The startup drive finds no resolvable Session and leaves the task due.
    await vi.advanceTimersByTimeAsync(0)
    const agent = agentFor(test.ctx, 'original', { accountOwner: A })
    test.resolve.mockResolvedValue({ agent })
    member.signIn(B)
    test.ctx.emit('membership-session/display-updated', { revision: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(agent.followup).not.toHaveBeenCalled()
    member.signIn(A)
    test.ctx.emit('membership-session/display-updated', { revision: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(agent.followup).toHaveBeenCalledOnce()
    expect(taskTable(test.ctx).get(seeded.record.id)?.status).toBe('ended')
  } finally { warn.mockRestore() }
})

it('keeps a captured delivery within its member, Session and active task', async () => {
  const tasks: ScheduleTask[] = [{ ...dueDaily(), accountOwner: A }]
  const test = await setup(tasks)
  test.runtime.requestDrive()
  await vi.advanceTimersByTimeAsync(0)
  const id = tasks[0]!.lastDelivery!.messageId
  const capture = () => test.runtime.captureDelivery(ORIGINAL, id)
  expect(capture()?.scheduledAt).toBe(tasks[0]!.lastDelivery!.scheduledAt)
  expect(test.runtime.captureDelivery('unrelated', id)).toBeUndefined()
  const bound = capture()!
  test.member.signIn(B)
  expect(() =>{  bound.assertCurrent() }).toThrow()
  expect(capture).toThrow()
  test.member.signIn(A)
  expect(() =>{  bound.assertCurrent() }).toThrow()
  tasks[0] = { ...tasks[0]!, status: 'paused' }
  expect(capture()).toBeUndefined()
})
