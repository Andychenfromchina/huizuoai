import { archivedSessionEvent } from '../../../../tests/migration/helpers/archived-session-event.ts'
/** Schedule owns its record schema, so the creation-ordering integration runs here beside the storage it seeds. */
import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { projectScheduleOutcomes } from '../src/delivery-outcomes.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { TestSessionQueryEngine } from '../../../session-query/session-query/tests/test-service.ts'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createAfterScheduleRecord, createAtScheduleRecord, createEveryScheduleRecord, createRRuleScheduleRecord, ScheduleId } from '../src/domain.ts'
import { scheduleTaskSchema } from '../src/storage.ts'
import { scheduleVersion } from '../src/delivery-history.ts'
import ScheduleService from '../src/index.ts'
import { mountToolSchedule } from '../../tool-schedule/tests/harness.ts'
import { boundTask, seededTask, seedTasks } from './harness.ts'
import { browser, registerChannelsReadTool } from '../../../../tests/migration/helpers/channels-read-session.mjs'
import originalChannelsRead from '../../../../tests/migration/fixtures/scheduled-channels-read-20261130.json' with { type: 'json' }

// @ts-expect-error -- runtime smoke test for the shipped desktop Host plugin.
import * as EmployeeHost from '../../../../app/agent-host/lib/index.mjs'
// @ts-expect-error -- the desktop tool source reader is a shipped JavaScript entry.
import * as arkToolSource from '../../../../app/input/packages/dsh-ark-generation/lib/tools.js'

const { createArkSessionAuthority, readArkTaskSource } = arkToolSource as {
  createArkSessionAuthority: (ctx: Context, root: string) => object
  readArkTaskSource: (exec: { agent: Agent | undefined }, authority: object) => { planContext?: object } | null
}

const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function core(persistenceRoot: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: persistenceRoot, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  return ctx
}

describe('due delivery during Agent creation', () => {
  it('enqueues the reminder without starting a turn before every creation listener finishes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-serial-'))
    roots.push(root)
    const ctx = await core(join(root, 'sessions'))
    const warnings = vi.spyOn(ctx.logger, 'warn')
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: join(root, 'schedule-storage') })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    const sessionId = SessionId('serial-delivery')
    const id = ScheduleId('due')
    const record = createEveryScheduleRecord(id, 'Due reminder', 300, Date.now() - 300_000, 'Due reminder')
    await seedTasks(ctx.storageDomain, [boundTask(sessionId, record)])
    const available = Promise.withResolvers<Agent>()
    // The resolver returns the Agent while its serial publication listeners are blocked.
    ctx.provide('sessionController', {
      resolveAgent: async (bound: SessionId) => {
        expect(bound).toBe(sessionId)
        return { agent: await available.promise }
      },
    } as never)
    await ctx.plugin(ScheduleService)
    const delivered: { readonly id: string; readonly source: unknown }[] = []
    const enqueued = Promise.withResolvers<undefined>()
    const durable = Promise.withResolvers<undefined>()
    ctx.on('session/flush', () => durable.promise)
    ctx.on('agent/inbox/inserted', ({ message }) => {
      delivered.push({ id: message.id, source: message.source })
      if (message.source.kind === 'schedule') enqueued.resolve(undefined)
    })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const turn = Promise.withResolvers<undefined>()
    let turns = 0
    let created = false
    let laterCreated = false
    ctx.on('agent/created', async ({ agent }) => {
      available.resolve(agent)
      entered.resolve(undefined)
      await release.promise
      created = true
    })
    ctx.on('agent/created', () => { laterCreated = true })
    ctx.on('session/event', (_session, event) => { if (event.type === 'turn/start') { turns += 1; turn.resolve(undefined) } })
    const creating = ctx.agentLoop.create(sessionId)
    try {
      await entered.promise
      await enqueued.promise
      // A full event-loop turn lets the due runtime run if it starts during creation.
      await setImmediate()
      expect(delivered).toHaveLength(1)
      expect(delivered[0]?.source).toMatchObject({ kind: 'schedule' })
      expect(turns).toBe(0)
      const pending = ctx.schedule.awaitDelivery(sessionId, delivered[0]!.id)
      expect(ctx.schedule.captureDelivery(sessionId, delivered[0]!.id)).toBeUndefined()
      durable.resolve(undefined)
      const proof = await pending
      expect(proof).toMatchObject({ messageId: delivered[0]!.id, scheduledAt: record.scheduledAt })
      expect(proof && 'record' in proof ? proof.record.id : undefined).toBe(id)
      expect(laterCreated).toBe(false)
      release.resolve(undefined)
      await creating
      await turn.promise
      expect(created).toBe(true)
      expect(laterCreated).toBe(true)
      // The receipt commits after the flush resolves, so the settled record is observed asynchronously.
      await expect.poll(async () => ({ status: (await ctx.schedule.catalog())[0]?.status, warnings: warnings.mock.calls }))
        .toEqual({ status: 'active', warnings: [] })
      const [entry] = await ctx.schedule.catalog()
      expect(entry?.lastDelivery?.messageId).toBe(delivered[0]?.id)
    } finally {
      durable.resolve(undefined)
      release.resolve(undefined)
      await creating
      await ctx.fiber.dispose()
    }
  })
})

async function desktop(root: string, calls: number | MockAdapter) {
  const sessionRoot = join(root, 'sessions')
  const ctx = await core(sessionRoot)
  const member = { platformOrigin: 'https://member.example.test', memberId: 'scheduled-reader' }
  const captureOwner = () => ({ accountOwner: member, assertCurrent() {} })
  ctx.sessionPersistence.registerAdmissionPolicy(captureOwner)
  ctx.provide('videoSettingsBindings', { captureGenerationOwner: captureOwner } as never)
  await ctx.plugin(TestSessionQueryEngine, {})
  await ctx.plugin(EmployeeHost, { workspace: root, userData: root, diagnostics: 'off', pipelines: 'off' })
  const adapter = typeof calls === 'number' ? new MockAdapter(Array.from({ length: calls }, () => textResponse('read fixture'))) : calls
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'store') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  return { ctx, member, adapter, sessionRoot, captureOwner }
}

it('admits each six-hour occurrence once through the desktop Host after its own flush and receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-host-'))
  roots.push(root)
  const { ctx, member, adapter, sessionRoot } = await desktop(root, 3)
  const sessionId = SessionId('six-hour-host')
  const agent = await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock' }, { cwd: root })
  expect(agent.session.header.accountOwner).toEqual(member)
  ctx.on('schedule/resolve-agent', async (id) => {
    expect(id).toBe(sessionId)
    return agent
  })

  const sixHours = 6 * 3600_000
  const first = Date.parse('2026-11-30T18:00:00+08:00')
  vi.useFakeTimers({ now: first, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const claimed: string[] = []
  let entered = Promise.withResolvers<undefined>()
  let flushEntered = Promise.withResolvers<undefined>()
  let flush = Promise.withResolvers<undefined>()
  ctx.on('agent/inbox/claimed', ({ message }) => { claimed.push(message.id) })
  ctx.on('agent/pre-step', (_args, next) => {
    const decision = next()
    entered.resolve(undefined)
    return decision
  }, { prepend: true })
  ctx.on('session/flush', (session) => {
    if (session.id === sessionId) {
      flushEntered.resolve(undefined)
      return flush.promise
    }
  })
  const waits = vi.spyOn(ScheduleService.prototype, 'awaitDelivery')
  try {
    const record = createRRuleScheduleRecord(ScheduleId('six-hour'), 'Six-hour read', 'Read fixture',
      'DTSTART;TZID=Asia/Shanghai:20261130T180000\nRRULE:FREQ=HOURLY;INTERVAL=6', first - 1)
    await seedTasks(ctx.storageDomain, [boundTask(sessionId, record, { accountOwner: member })])
    await ctx.plugin(ScheduleService)
    // The first native delivery leaves an actual earlier message and committed receipt in the same Session.
    const delays = [0, 22, 247]
    for (const [i, delay] of delays.entries()) {
      const due = first + i * sixHours
      await vi.advanceTimersByTimeAsync(due - Date.now())
      await Promise.all([entered.promise, flushEntered.promise])
      await setImmediate()
      expect(claimed).toHaveLength(i + 1)
      const id = claimed[i]!
      expect(ctx.schedule.captureDelivery(sessionId, id)).toBeUndefined()
      expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end').map(e => e.data.reason.kind)).toEqual(Array(i).fill('completed'))
      expect(waits.mock.calls.map(call => call[1])).toEqual(claimed)
      if (i > 0) {
        const previous = claimed[i - 1]!
        expect(previous).not.toBe(id)
        expect(ctx.schedule.captureDelivery(sessionId, previous)?.messageId).toBe(previous)
      }
      await vi.advanceTimersByTimeAsync(delay)
      expect(adapter.requests).toHaveLength(i)
      expect(agent.session.snapshotEvents().filter(e => e.type === 'step/start')).toHaveLength(i)
      expect(agent.session.snapshotEvents().some(e => e.type === 'user/message' && e.data.id === id)).toBe(false)
      flush.resolve(undefined)
      await agent.whenIdle()
      const [stored] = await ctx.schedule.catalog()
      expect(stored?.lastDelivery).toMatchObject({ messageId: id, targetSessionId: sessionId,
        scheduledAt: new Date(due).toISOString(), deliveredAt: new Date(due + delay).toISOString() })
      expect(adapter.requests).toHaveLength(i + 1)
      flush = Promise.withResolvers<undefined>()
      entered = Promise.withResolvers<undefined>()
      flushEntered = Promise.withResolvers<undefined>()
    }
    flush.resolve(undefined)
    await ctx.sessions.flush(agent.session)
    const files = await readdir(sessionRoot, { recursive: true })
    const log = files.find(file => file.endsWith('.jsonl'))
    expect(log).toBeDefined()
    const events = (await readFile(join(sessionRoot, log!), 'utf8')).trim().split('\n')
      .slice(1).map((line, index) => archivedSessionEvent(JSON.parse(line), index))
    expect(events.filter(e => e.type === 'step/start').map(e => [e.data.turn, e.data.step])).toEqual([[1, 1], [2, 1], [3, 1]])
    const reminders = events.filter(e => e.type === 'user/message').filter(e => e.data.source.kind === 'schedule')
    expect(reminders.map(e => e.data.id)).toEqual(claimed)
    expect(events.filter(e => e.type === 'step/start').map(e => e.time)).toEqual(delays.map((delay, i) => first + i * sixHours + delay))
    expect(new Set(claimed).size).toBe(3)
  } finally {
    flush.resolve(undefined)
    await agent.whenIdle()
    waits.mockRestore()
    vi.useRealTimers()
  }
})

it.each(['at', 'after', 'new_once', 'new', 'batch', 'legacy-owner'] as const)(
  'delivers the ordinary %s reminder through the desktop Host without authorizing a platform tool',
  async (kind) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-reminder-host-'))
    roots.push(root)
    const { ctx, member, adapter } = await desktop(root, 1)
    const reserved = SessionId('ordinary-reminder')
    const createAgent = (id: SessionId) => ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: root })
    if (kind !== 'new' && kind !== 'new_once') await createAgent(reserved)
    ctx.provide('sessionController', {
      async create({ sessionId }: { sessionId: SessionId }) { await createAgent(sessionId) },
      async resolveAgent(id: SessionId) {
        const agent = ctx.agents.get(id)
        if (!agent) throw new SessionPersistenceNotFoundError(id)
        return { agent }
      },
    } as never)
    const now = Date.now()
    const scheduleId = ScheduleId('reminder')
    const prompt = 'Local reminder'
    const rule = kind === 'at' ? createAtScheduleRecord(scheduleId, prompt, new Date(now).toISOString(), now - 1, prompt)
      : kind === 'after' ? createAfterScheduleRecord(scheduleId, prompt, 300, now - 300_000, prompt)
        : createEveryScheduleRecord(scheduleId, prompt, 300, now - 300_000, prompt)
    const target = kind === 'new' ? { kind, create: { cwd: root } } as const
      : kind === 'new_once' ? { kind, sessionId: reserved, create: { cwd: root } } as const
        : { kind: 'session', sessionId: reserved } as const
    const tasks = [seededTask(rule, target, kind === 'legacy-owner' ? {} : { accountOwner: member })]
    if (kind === 'batch') tasks.push(boundTask(reserved, createEveryScheduleRecord(
      ScheduleId('another'), 'Another reminder', 300, now - 300_000, 'Another reminder'), { accountOwner: member }))
    await seedTasks(ctx.storageDomain, tasks)
    const claimed = Promise.withResolvers<{ agent: Agent; id: string }>()
    ctx.on('agent/inbox/claimed', ({ agent, message }) => { claimed.resolve({ agent, id: message.id }) })
    const authority = createArkSessionAuthority(ctx, root)
    const toolSource: unknown[] = []
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'schedule') return
      try { toolSource.push(readArkTaskSource({ agent: ctx.agents.get(session.id) }, authority)?.planContext) }
      catch (error) { toolSource.push((error as { code?: string }).code) }
    })
    await ctx.plugin(ScheduleService)
    const { agent, id } = await claimed.promise
    await agent.whenIdle()
    const ends = agent.session.snapshotEvents().filter(e => e.type === 'turn/end')
    expect(ends.map(e => e.data.reason)).toEqual([{ kind: 'completed' }])
    expect(adapter.requests).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(e => e.type === 'user/message' && e.data.id === id)).toHaveLength(1)
    expect(toolSource).toEqual(['SCHEDULE_TASK_SOURCE_UNBOUND'])
    expect(agent.session.header.accountOwner).toEqual(member)
    const entries = await ctx.schedule.catalog()
    expect(entries).toHaveLength(tasks.length)
    expect(entries.every(row => row.lastDelivery?.messageId === id && row.lastDelivery.targetSessionId === agent.id)).toBe(true)
    expect(entries[0]?.status).toBe(kind === 'at' || kind === 'after' ? 'ended' : 'active')
    if (kind === 'at' || kind === 'after' || kind === 'legacy-owner' || kind === 'batch') {
      const card = { id: scheduleId, sessionId: agent.id }
      expect(await ctx.schedule.channelsAccount({ ...card, action: 'view' })).toEqual({ status: 'not_applicable' })
      expect(await ctx.schedule.channelsAccount({ ...card, action: 'confirm', expectedVersion: '0'.repeat(64),
        expectedBindingRevision: null, accountId: 'sphQA2fixture' })).toEqual({ status: 'conflict' })
    }
    if (kind === 'new' || kind === 'new_once') {
      expect(entries[0]?.target.kind).toBe(kind === 'new' ? 'new' : 'session')
      if (kind === 'new') expect(agent.id).not.toBe(reserved)
      else {
        expect(agent.id).toBe(reserved)
        const page = await ctx.schedule.history({ id: scheduleId, limit: 1 })
        expect(page).toMatchObject({ records: [{ messageId: id, version: scheduleVersion(tasks[0]!) }] })
      }
    }
    const inbox = await ctx.schedule.awaitDelivery(agent.id, id)
    expect(inbox).toMatchObject({ messageId: id, targetSessionId: agent.id })
    expect(() =>{  inbox!.assertCurrent() }).not.toThrow()
    expect(ctx.schedule.captureDelivery(agent.id, id)).toBeUndefined()
  },
)


it('reconciles disk snapshots on either side of the receipt without repeating a claimed occurrence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-crash-'))
  roots.push(root)
  const original = join(root, 'running')
  const { ctx, member } = await desktop(original, 1)
  const id = SessionId('reopened-reader')
  const agent = await ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: original })
  ctx.on('schedule/resolve-agent', async () => agent)
  const claimed = Promise.withResolvers<string>()
  const allowReceipt = Promise.withResolvers<undefined>()
  const persisted = Promise.withResolvers<undefined>()
  ctx.on('agent/inbox/claimed', ({ message }) =>{  claimed.resolve(message.id) })
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
    const result = await flush(session)
    persisted.resolve(undefined)
    await allowReceipt.promise
    return result
  })
  const now = Date.now()
  const record = createEveryScheduleRecord(ScheduleId('reopen'), 'Local read', 21600, now - 21600000, 'Local read')
  await seedTasks(ctx.storageDomain, [boundTask(id, record, { accountOwner: member })])
  await ctx.plugin(ScheduleService)
  const messageId = await claimed.promise
  const before = join(root, 'before')
  const after = join(root, 'after')
  try {
    await persisted.promise
    await flush(agent.session)
    expect(agent.session.snapshotEvents().some(event => event.type === 'step/start')).toBe(false)
    await cp(original, before, { recursive: true })
  } finally {
    allowReceipt.resolve(undefined)
  }
  await agent.whenIdle()
  const [confirmed] = await ctx.schedule.catalog()
  expect(confirmed?.lastDelivery?.messageId).toBe(messageId)
  await flush(agent.session)
  await cp(original, after, { recursive: true })
  await ctx.fiber.dispose()

  for (const copy of [before, after]) {
    const table = z.object({ tables: z.object({ tasks: z.record(z.string(), z.unknown()) }) })
      .parse(JSON.parse(await readFile(join(copy, 'store', 'schedule.json'), 'utf8')))
    const stored = scheduleTaskSchema.parse(table.tables.tasks[record.id])
    if (copy === before) {
      expect(stored.pendingOccurrence?.messageId).toBe(messageId)
      expect(stored.lastDelivery).toBeUndefined()
    } else {
      expect(stored.lastDelivery?.messageId).toBe(messageId)
      expect(stored.pendingOccurrence).toBeUndefined()
    }
    const cold = await desktop(copy, 0)
    const { agent: resumed } = await cold.ctx.agents.resume({ resumeSessionId: id })
    cold.ctx.on('schedule/resolve-agent', async () => resumed)
    await cold.ctx.plugin(ScheduleService)
    expect(await cold.ctx.schedule.awaitDelivery(id, messageId)).toBeDefined()
    await cold.ctx.sessions.flush(resumed.session)
    const history = await cold.ctx.schedule.history({ id: record.id, limit: 5, includeOutcomes: true })
    if (!('records' in history)) throw new Error('Missing recovered delivery history')
    expect(history.records.map(receipt => [receipt.messageId, receipt.scheduledAt]))
      .toEqual([[messageId, record.scheduledAt]])
    const events = resumed.session.snapshotEvents()
    expect(events.filter(event => event.type === 'step/start')).toHaveLength(copy === before ? 0 : 1)
    expect(events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'schedule' ? [event.data.id] : []))
      .toEqual(copy === before ? [] : [messageId])
    if (copy === before) {
      expect(history.records[0]?.outcome?.status).toBe('not_started')
    }
    expect(cold.adapter.requests).toHaveLength(0)
    await cold.ctx.fiber.dispose()
  }
})

const accountFields = z.looseObject({ id: z.string() })
const scheduleFields = z.looseObject({
  id: z.string(), definition_version: z.string(), scheduled_at: z.string(), binding_revision: z.string(),
})
const summaryFields = z.looseObject({
  account: accountFields, schedule: scheduleFields,
  _shortened: z.object({ receipt_path: z.string() }), receipt: z.looseObject({ sha256: z.string() }),
})
const persistedFields = z.object({
  account: accountFields, schedule: scheduleFields, rows: z.array(z.object({ status: z.string() })),
  observed_at: z.string(), login_state: z.string(), row_count: z.number(),
})

it.each([
  'separate turns', 'one turn', 'same interval in one turn', 'one delivery after sleep', 'ordinary batch before noon',
  'two reads in one batch', 'plain read with an ordinary local tool', 'plain read in a mixed batch',
  'a bound business read', 'the bound original request to prevent logout',
] as const)('checks the native noon delivery and its tool scope with %s', async (scenario) => {
  const preventLogout = scenario === 'the bound original request to prevent logout'
  const bound = preventLogout || scenario === 'a bound business read'
  const twoReads = scenario === 'two reads in one batch'
  const ordinaryLocalTool = scenario === 'plain read with an ordinary local tool'
  const plainRead = ordinaryLocalTool || scenario === 'plain read in a mixed batch'
  const grouped = scenario === 'one delivery after sleep' || scenario === 'plain read in a mixed batch' || twoReads
  const sameInterval = scenario === 'same interval in one turn' || twoReads
  const sameTurn = scenario === 'one turn' || sameInterval || plainRead
  const ordinaryBatch = scenario === 'ordinary batch before noon'
  const root = await mkdtemp(join(tmpdir(), 'dsh-channels-read-'))
  roots.push(root)
  const read = {
    title: '六小时查阅', prompt: plainRead ? '只读查阅视频号后台' : '只读查阅视频号后台，使用 platform_publish_status_read，平台 wechat_channels。',
    target: 'this_session', rrule: 'DTSTART;TZID=Asia/Shanghai:20261130T180000\nRRULE:FREQ=HOURLY;INTERVAL=6',
  }
  const otherPlan = {
    title: twoReads ? '另一条查阅计划' : '制作',
    prompt: twoReads ? '使用 platform_publish_status_read 只读复查 wechat_channels 管理页。' : '检查作品 V2 的制作状态',
    target: 'this_session',
    rrule: 'DTSTART;TZID=Asia/Shanghai:20261201T110000\n' + (sameInterval ? 'RRULE:FREQ=HOURLY;INTERVAL=6' : 'RRULE:FREQ=DAILY'),
  }
  const local = { ...otherPlan, title: '本地提醒', prompt: '检查本地任务状态' }
  const { ctx, adapter, captureOwner } = await desktop(root, new MockAdapter([
    toolCallResponse('create-read', 'schedule_create', read),
    ...(!sameTurn ? [textResponse('查阅计划已保存')] : []),
    toolCallResponse('create-other', 'schedule_create', otherPlan), textResponse('计划已保存'),
    ...(ordinaryBatch ? [toolCallResponse('create-local', 'schedule_create', local), textResponse('本地提醒已保存')] : []),
    ...(ordinaryLocalTool ? [toolCallResponse('list-local', 'schedule_list', {})] : []),
    ...(!grouped ? [textResponse('11时制作任务，原作品 V2')] : []),
    scenario === 'a bound business read'
      ? toolCallResponse('read-account', 'platform_publish_status_read', { platform: 'wechat_channels' })
      : toolCallResponse('read-identity', 'video_settings', { request: { action: 'readIdentity' } }),
    textResponse('fixture'),
  ]))
  const id = SessionId('noon-shared-session')
  const agent = await ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: root })
  ctx.on('schedule/resolve-agent', async () => agent)
  const account = { accountId: 'sphQA2fixture', displayName: '测试视频号' }
  const listCandidates = vi.fn(async ({ sessionId }: { sessionId: string }) => [{
    platform: 'wechat_channels', accountId: account.accountId, accountName: account.displayName,
    sourceSessionId: sessionId, sourceIntentId: '1'.repeat(32), sourceReceiptId: '2'.repeat(64),
  }])
  if (bound) ctx.provide('platformPublishReadback', { listChannelsAccountCandidates: listCandidates } as never)
  const inspected = browser({ signedInAs: account.accountId, clock: {
    now: () => Date.now(), sleep: async (ms: number) => { vi.setSystemTime(Date.now() + ms) }, pollMs: 1000,
  } })
  const readAccountManagement = vi.fn((input: object) => inspected.driver.readAccountManagement(input))
  const upload = vi.fn(async () => { throw new Error('Unexpected platform upload') })
  const submit = vi.fn(async () => { throw new Error('Unexpected platform submission') })
  if (bound) {
    ctx.provide('membershipSession', { captureBusinessSession: captureOwner })
    registerChannelsReadTool(ctx, root, { platforms: ['wechat_channels'], readAccountManagement, upload, submit })
  }
  const readIdentity = vi.fn(() => Promise.resolve([]))
  ctx.tools.register(defineContentToolFixture({
    name: 'video_settings', description: 'Local identity boundary',
    parameters: { request: { type: 'object', properties: { action: { type: 'string' } }, additionalProperties: false } }, execute: readIdentity,
  }))
  vi.useFakeTimers({ now: Date.parse('2026-12-01T10:55:00+08:00'), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    await ctx.plugin(ScheduleService)
    await mountToolSchedule(ctx, agent)
    const original = originalChannelsRead.events.find(event => event.type === 'user/message' && event.seq === 4736)?.data.content?.[0]?.text
    if (!original) throw new Error('Missing archived read request')
    const instructions = [preventLogout ? original : '请每6小时查看视频号后台。', twoReads ? '按同一只读要求再创建一条查阅计划，第二条从今天11点开始。'
      : sameInterval ? '另设本地提醒，用相同的周期从今天11点起检查作品 V2 的制作状态。' : '每天11点检查作品 V2 的制作状态。']
    if (ordinaryBatch) instructions.push('每天11点提醒我检查本地任务状态。')
    const messages = sameTurn ? [instructions.join('')] : instructions
    for (const text of messages) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', clientTimeZone: 'Asia/Shanghai' } }))
      await agent.whenIdle()
    }
    const planned = await ctx.schedule.catalog()
    expect(planned.map(entry => entry.title).sort()).toEqual([read.title, otherPlan.title, ...(ordinaryBatch ? [local.title] : [])].sort())
    const readPlan = planned.find(entry => entry.title === read.title)!
    if (bound) {
      await ctx.sessions.flush(agent.session)
      const ref = { id: readPlan.id, sessionId: id }
      const view = await ctx.schedule.channelsAccount({ action: 'view', ...ref })
      expect(view).toMatchObject({ status: 'ready', boundAccount: null, bindingRevision: null })
      if (view.status !== 'ready') throw new Error('Missing current plan binding')
      expect(listCandidates).not.toHaveBeenCalled()
      const candidates = { action: 'candidates' as const, ...ref, expectedVersion: view.version }
      const confirm = { action: 'confirm' as const, ...ref, expectedVersion: view.version,
        expectedBindingRevision: view.bindingRevision, accountId: account.accountId }
      expect(await ctx.schedule.channelsAccount(candidates)).toMatchObject({ status: 'ready', candidates: [account] })
      listCandidates.mockResolvedValueOnce([])
      expect(await ctx.schedule.channelsAccount(confirm)).toMatchObject({ status: 'unavailable', code: 'SCHEDULE_PLATFORM_ACCOUNT_UNAVAILABLE' })
      expect(await ctx.schedule.channelsAccount({ action: 'view', ...ref })).toEqual(view)
      expect(await ctx.schedule.channelsAccount(candidates)).toMatchObject({ status: 'ready', candidates: [account] })
      expect(await ctx.schedule.channelsAccount(confirm))
        .toMatchObject({ status: 'ready', boundAccount: account })
      expect(listCandidates.mock.calls).toEqual(Array(4).fill([{ sessionId: id, planId: readPlan.id, version: view.version }]))
    }
    let claimed = Promise.withResolvers<string>()
    ctx.on('agent/inbox/claimed', ({ message }) => { if (message.source.kind === 'schedule') claimed.resolve(message.id) })
    if (grouped) {
      // The first due timer wakes an hour late. Both unchanged tasks are now due in the same Session.
      vi.setSystemTime(Date.parse('2026-12-01T11:55:00+08:00'))
    } else {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      const otherMessage = await claimed.promise
      await agent.whenIdle()
      const preceding = planned.filter(entry => entry.id !== readPlan.id)
      expect(ctx.schedule.captureInboxDelivery(id, otherMessage)?.planIds.slice().sort())
        .toEqual(preceding.map(entry => entry.id).sort())
      for (const entry of (await ctx.schedule.catalog()).filter(item => item.id !== readPlan.id)) {
        expect(entry.lastDelivery).toMatchObject({ messageId: otherMessage, scheduledAt: '2026-12-01T03:00:00.000Z', targetSessionId: id })
      }
      expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason))
        .toEqual([...messages.map(() => ({ kind: 'completed' })), { kind: 'completed' }])
      if (ordinaryLocalTool) {
        const results = agent.session.snapshotEvents().flatMap<unknown>(event => event.type === 'tool/result' && event.data.message.toolCallId === 'list-local'
          ? event.data.message.content.flatMap<unknown>((block) => {
            if (block.type !== 'text') return []
            const parsed: unknown = JSON.parse(block.text)
            return [parsed]
          }) : [])
        const expectedItems: unknown = expect.arrayContaining(planned.map((entry): unknown => expect.objectContaining({ id: entry.id })))
        expect.soft(results).toMatchObject([{ items: expectedItems }])
      }
      expect(adapter.requests).toHaveLength(messages.length + planned.length + 1 + Number(ordinaryLocalTool))
      claimed = Promise.withResolvers<string>()
    }
    const before = agent.session.snapshotEvents().at(-1)!.seq
    const priorRequests = adapter.requests.length
    await vi.advanceTimersByTimeAsync(grouped ? 5 * 60_000 : 3600_000)
    const noonMessage = await claimed.promise
    await agent.whenIdle()
    const receipt = (await ctx.schedule.catalog()).find(entry => entry.id === readPlan.id)?.lastDelivery
    expect(receipt).toMatchObject({ messageId: noonMessage, scheduledAt: '2026-12-01T04:00:00.000Z', targetSessionId: id })
    const inbox = ctx.schedule.captureInboxDelivery(id, noonMessage)
    expect(inbox?.planIds.slice().sort()).toEqual(grouped ? planned.map(entry => entry.id).sort() : [readPlan.id])
    const plan = ctx.schedule.captureDelivery(id, noonMessage)
    if (grouped) expect(plan).toBeUndefined()
    else expect(plan?.record.id).toBe(readPlan.id)
    if (bound) {
      expect(plan).toMatchObject({ channelsReadAccountId: account.accountId })
      expect(listCandidates).toHaveBeenCalledTimes(4)
    }
    const code = grouped ? 'SCHEDULE_BATCH_SCOPE_AMBIGUOUS' : 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND'
    const events = agent.session.snapshotEvents().filter(event => event.seq > before)
    expect(events.some(event => event.type === 'agent/inbox/spliced' && event.data.inserted.some(item => item.id === receipt!.messageId))).toBe(true)
    if (bound) {
      expect(adapter.requests.length - priorRequests).toBe(2)
      const results = events.flatMap(e => e.type === 'tool/result' ? [e] : [])
      expect(results).toHaveLength(1)
      expect(readIdentity).not.toHaveBeenCalled()
      expect(upload).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
      expect(events.flatMap(e => e.type === 'turn/end' ? [e.data.reason] : [])).toEqual([{ kind: 'completed' }])
      let observedReceipt: string | undefined
      if (preventLogout) {
        expect(results[0]?.data.error?.code).toBe('SCHEDULE_TOOL_OUT_OF_SCOPE')
        expect(readAccountManagement).not.toHaveBeenCalled()
      } else {
        expect(results[0]?.data.error, JSON.stringify(results[0]?.data)).toBeUndefined()
        expect(readAccountManagement, JSON.stringify(results[0]?.data)).toHaveBeenCalledTimes(1)
        expect(readAccountManagement.mock.calls[0]?.[0]).toMatchObject({ platform: 'wechat_channels', account: account.accountId })
        const content = results[0]?.data.message.content[0]
        if (content?.type !== 'text') throw new Error('Missing structured read receipt')
        const value = summaryFields.parse(JSON.parse(content.text))
        expect(value).toMatchObject({
          status: 'ACCOUNT_MANAGEMENT_READ', login_state: 'SIGNED_IN', account_verified: true, row_count: 2,
          account: { id: account.accountId }, schedule: {
            id: readPlan.id, scheduled_at: receipt!.scheduledAt, definition_version: plan!.version,
          }, external_writes_performed: false, receipt_persisted: true,
        })
        expect(inspected.used.inspectionOpened).toEqual(['/platform', '/platform/post/list'])
        expect(inspected.used.other).toEqual([])
        const full = z.object({ receipt: z.object({ path: z.string() }) }).parse(JSON.parse(await readFile(value._shortened.receipt_path, 'utf8')))
        const bytes = await readFile(full.receipt.path)
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(value.receipt.sha256)
        observedReceipt = value.receipt.sha256
        const disk = persistedFields.parse(JSON.parse(bytes.toString('utf8')))
        expect(disk.schedule).toEqual(value.schedule)
        expect(disk.rows.map(row => row.status)).toEqual(['PUBLISHED', 'UNDER_REVIEW'])
        console.info('scheduled read receipt', JSON.stringify({ schedule:disk.schedule, account:disk.account.id,
          observedAt:disk.observed_at, loginState:disk.login_state, rows:disk.row_count, receiptSha256:value.receipt.sha256,
          cue: noonMessage, reads: readAccountManagement.mock.calls.length,
          uploads: upload.mock.calls.length, submissions: submit.mock.calls.length,
        }))
        const receipts = await ctx.schedule.history({ id:readPlan.id,limit:1 })
        if (!('records' in receipts)) throw new Error('Missing native saved occurrence')
        const archive = agent.session.snapshotEvents()
        expect(projectScheduleOutcomes(readPlan.id,receipts.records,archive)[0]?.outcome?.status).toBe('read')
        const unread = {
          status: 'READ_UNCERTAIN', login_state: 'UNKNOWN', account_verified: false, evidence: null,
          rows: [], row_count: null, list_complete: false, visible_rows_complete: false, failure: { code: 'CDP_CONNECT_FAILED' },
        }
        for (const [override, expectedReason] of [
          [{}, 'CDP_CONNECT_FAILED'], [{ row_count: 0 }, undefined],
          [{ schedule: { ...value.schedule, run_id: 'unrelated' } }, undefined],
        ] as const) {
          const modified = archive.map((event) => {
            if (event.type !== 'tool/result' || event.data.message.toolCallId !== 'read-account') return event
            const content = [{ type: 'text' as const, text: JSON.stringify({ ...value, ...unread, ...override }) }]
            return { ...event, data: { ...event.data, message: { ...event.data.message, content } } }
          })
          const outcome = projectScheduleOutcomes(readPlan.id, receipts.records, modified)[0]?.outcome
          expect(outcome?.status).toBe('unknown')
          expect(outcome?.reason).toBe(expectedReason)
          expect(outcome?.readAt).toBeUndefined()
        }
        for (const change of [
          { schedule:{ ...value.schedule, definition_version:'f'.repeat(64) } },
          { schedule:{ ...value.schedule, scheduled_at:'2026-12-01T03:00:00.000Z' } },
          { schedule:{ ...value.schedule, id:readPlan.id+'-other' } },
          { schedule:{ ...value.schedule, run_id:'unrelated' } },
          { account:{ ...value.account,id:account.accountId+'-other' } },
          { receipt_persisted:false },
        ]) {
          const modified = archive.map((event) => {
            if (event.type !== 'tool/result' || event.data.message.toolCallId !== 'read-account') return event
            const content = [{ type:'text' as const, text:JSON.stringify({ ...value,...change }) }]
            return { ...event, data:{ ...event.data, message:{ ...event.data.message, content } } }
          })
          expect(projectScheduleOutcomes(readPlan.id,receipts.records,modified)[0]?.outcome?.status).not.toBe('read')
        }

      }
      await ctx.sessions.flush(agent.session)
      const history = await ctx.schedule.history({ id: readPlan.id, limit: 1, includeOutcomes: true })
      expect(history).toMatchObject({ records: [{ messageId: noonMessage, outcome: preventLogout
        ? { status: 'failed', reason: 'SCHEDULE_TOOL_OUT_OF_SCOPE' } : { status: 'read', receiptId: observedReceipt } }] })
      return
    }
    expect({
      requests: adapter.requests.length - priorRequests,
      requestFrames: events.filter(event => event.type === 'request/header' || event.type === 'request/context').length,
      steps: events.filter(event => event.type === 'step/start').length,
      assistantMessages: events.filter(event => event.type === 'assistant/message').length,
      calls: events.flatMap(event => event.type === 'tool/call' ? [[event.data.name, JSON.parse(event.data.arguments)]] : []),
      results: events.flatMap(event => event.type === 'tool/result' ? [event.data.message.content] : []),
      executed: readIdentity.mock.calls.length,
      endings: events.flatMap(event => event.type === 'turn/end' ? [event.data.reason] : []),
    }).toEqual({
      requests: 0, requestFrames: 0, steps: 0, assistantMessages: 0, calls: [], results: [], executed: 0,
      endings: [{ kind: 'blocked', code }],
    })
    await ctx.sessions.flush(agent.session)
    expect(await ctx.schedule.history({ id: readPlan.id, limit: 1, includeOutcomes: true })).toMatchObject({
      records: [{ messageId: noonMessage, outcome: { status: 'not_started', ...(grouped ? {} : { firstStage: 'admission', reason: code }) } }],
    })
  } finally {
    vi.useRealTimers()
  }
})
