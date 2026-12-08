/** Delivery pages use task storage; optional outcomes read the archived Session without Agent activation. */
import { archivedSessionEvent } from '../../../../tests/migration/helpers/archived-session-event.ts'
import type { Context, Events } from '@deepseek-ai/cordis'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ScheduleId, ScheduleInputError, createAfterScheduleRecord, decodeScheduleRecord } from '../src/domain.ts'
import { scheduleDomain, type ScheduleTask } from '../src/storage.ts'
import { appendDelivery, projectScheduleOutcomes } from '../src/delivery-history.ts'
import { formatScheduleChangeNotice } from '../src/reminder-occurrences.ts'
import type { ScheduleDeliveryRecord } from '../src/types.ts'
import { agentFor, boundTask, harness, memberAdmission, seedTasks, storedSession, taskTable } from './harness.ts'
import archive from './fixtures/archived-delivery-turns.json' with { type: 'json' }
import scheduledRead from '../../../../tests/migration/fixtures/scheduled-channels-read-20261130.json' with { type: 'json' }

const contexts: Context[] = []
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T00:00:00.000Z')) })
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
})
async function setup(options: Parameters<typeof harness>[0] = {}) {
  return harness({ ...options, onContext: ctx => contexts.push(ctx) })
}
const sessionId = SessionId('history-owner')
const id = ScheduleId('history-task')
const rule = createAfterScheduleRecord(id, 'Current task prompt', 1, Date.parse('2026-09-16T00:00:00.000Z'), 'Current task prompt')
const metadata = { earlierRecordsPruned: false, retention: { days: 30, records: 200 } }
function receipt(index: number): ScheduleDeliveryRecord {
  return {
    messageId: MessageId(`message-${index}`), prompt: `Sent prompt ${index}`, targetSessionId: sessionId,
    scheduledAt: '2026-09-15T00:00:00.000Z',
    deliveredAt: index % 2 === 0 ? '2026-09-15T00:00:01.000Z' : '2026-09-14T00:00:01.000Z',
  }
}
function stored(records: ScheduleDeliveryRecord[]): ScheduleTask {
  const latest = records.at(-1)
  return boundTask(sessionId, rule, {
    status: 'ended',
    ...(latest === undefined ? {} : { lastDelivery: {
      scheduledAt: latest.scheduledAt, deliveredAt: latest.deliveredAt, messageId: latest.messageId, targetSessionId: sessionId,
    } }),
    deliveryHistory: { records, earlierRecordsUnavailable: false, earlierRecordsPruned: false },
  })
}
function storedTask(test: Awaited<ReturnType<typeof setup>>, taskId: string) {
  return test.pool.media.get(scheduleDomain.name)?.tables.get('tasks')?.get(taskId)
}

it('reads four archived turns by their own schedule occurrence without waking the shared Session', async () => {
  // Retained events from the November 30/December 1 incident, with prompt and identity values anonymised.
  const target = SessionId('session-delivery-history')
  const readId = ScheduleId('schedule-read')
  const produceId = ScheduleId('schedule-produce')
  const owner = { platformOrigin: 'https://membership.example.test', memberId: 'history-member' }
  const admission = memberAdmission(owner)
  const tasks = [[readId, archive.read], [produceId, archive.produce]] as const
  const readArchive = vi.fn(async () => ({ eventState: 'detached', events: archive.events }))
  const open = vi.fn(async () => ({
    id: target, inheritedEventCount: 0, access: 'read',
    header: { ...storedSession(target).header, accountOwner: owner },
    read: readArchive,
    close: async () => {},
  }))
  const test = await setup({ admission, beforeService: async (ctx, facility) => {
    Object.assign(ctx.sessionPersistence, { open })
    await seedTasks(facility, tasks.map(([taskId, entries]) => {
      const records = entries.map(entry => ({ ...entry, messageId: MessageId(entry.messageId), targetSessionId: target }))
      const { prompt: _prompt, ...lastDelivery } = records.at(-1)!
      return boundTask(target, { ...rule, id: taskId }, {
        status: 'ended', accountOwner: owner, lastDelivery, deliveryHistory: { records, earlierRecordsUnavailable: false, earlierRecordsPruned: false },
      })
    }))
  } })
  const read = await test.service.history({ id: readId, limit: 10, includeOutcomes: true })
  expect(read).toMatchObject({ records: [
    { messageId: 'delivery-77', outcome: { status: 'not_started', turn: 77 } },
    { messageId: 'delivery-76', outcome: { status: 'not_started', turn: 76 } },
    { messageId: 'delivery-74', outcome: { status: 'failed', turn: 74, reason: 'SCHEDULE_TASK_SOURCE_UNBOUND', evidenceSeq: 4763 } },
  ] })
  expect(read).not.toHaveProperty('latestSuccessfulReadAt')
  if ('code' in read) throw new Error('Expected a page of read deliveries')
  expect(read.records.slice(0, 2).every(entry => entry.outcome?.reason === undefined)).toBe(true)
  expect(open).toHaveBeenCalledTimes(1)
  const production = await test.service.history({ id: produceId, limit: 10, includeOutcomes: true })
  expect(production).toMatchObject({ records: [{ messageId: 'delivery-75', outcome: { status: 'not_started', turn: 75 } }] })
  readArchive.mockImplementationOnce(async () => {
    admission.signIn({ ...owner, memberId: 'another-member' })
    return { eventState: 'detached', events: archive.events }
  })
  await expect(test.service.history({ id: readId, limit: 10, includeOutcomes: true })).rejects.toThrow()
  expect(test.resolve).not.toHaveBeenCalled()
  expect(test.flush).not.toHaveBeenCalled()
})

it('checks the original destination owner before returning a legacy receipt from an earlier target', async () => {
  const current = { platformOrigin: 'https://membership.example.test', memberId: 'current' }
  const admission = memberAdmission(current)
  const saved = stored([receipt(1)])
  const original = storedSession(sessionId)
  const stat = vi.fn(async () => ({ ...original, header: { ...original.header, accountOwner: current } }))
  const test = await setup({ admission, beforeService: async (ctx, facility) => {
    Object.assign(ctx.sessionPersistence, { stat })
    await seedTasks(facility, [{ ...saved, target: { kind: 'session', sessionId: SessionId('changed-target') } }])
  } })
  expect(await test.service.history({ id, limit: 1, includeOutcomes: true })).toMatchObject({ records: [receipt(1)] })
  stat.mockResolvedValueOnce({ ...original, header: { ...original.header, accountOwner: { ...current, memberId: 'other' } } })
  await expect(test.service.history({ id, limit: 1, includeOutcomes: true })).rejects.toThrow()
  expect(test.resolve).not.toHaveBeenCalled()
})

it('paginates more than one full page by identity across appended arrivals and clock rollback', async () => {
  const records = Array.from({ length: 103 }, (_, index) => receipt(index))
  const test = await setup({ beforeService: (_ctx, facility) => seedTasks(facility, [stored(records)]) })
  const read = vi.spyOn(test.ctx.sessions, 'get')
  const create = vi.spyOn(test.ctx.sessions, 'create')
  const changed = vi.fn()
  test.ctx.on('schedule/changed', changed)
  const first = await test.service.history({ id, limit: 100 })
  expect(first).toEqual({
    id, records: records.slice(3).reverse(), ...metadata, earlierRecordsUnavailable: false, nextBefore: MessageId('message-3'),
  })
  if ('code' in first || first.nextBefore === undefined) throw new Error('Expected delivery page with an older cursor')
  const arrival = receipt(103)
  await taskTable(test.ctx).put(id, stored([...records, arrival]))
  const second = await test.service.history({ id, limit: 100, before: first.nextBefore })
  expect(second).toEqual({ id, records: records.slice(0, 3).reverse(), ...metadata, earlierRecordsUnavailable: false })
  if ('code' in second) throw new Error('Expected delivery page')
  expect(new Set([...first.records, ...second.records].map(record => record.messageId)).size).toBe(103)
  expect(await test.service.history({ id, limit: 1 })).toEqual({
    id, records: [arrival], ...metadata, earlierRecordsUnavailable: false, nextBefore: arrival.messageId,
  })
  // The Host-wide form of the same task keeps the Session that each delivery reached.
  expect(await test.service.history({ id, limit: 1 })).toEqual({
    id, records: [arrival], ...metadata, earlierRecordsUnavailable: false, nextBefore: arrival.messageId,
  })
  expect(await test.service.history({ id, limit: 1, before: records[0]!.messageId })).toEqual({
    id, records: [], ...metadata, earlierRecordsUnavailable: false,
  })
  Object.assign(first.records[0]!, { prompt: 'Mutated response copy' })
  first.records.splice(0)
  expect(await test.service.history({ id, limit: 100 }))
    .toMatchObject({ records: [...records, arrival].slice(4).reverse() })
  expect(await test.service.catalog()).toMatchObject([{
    ...rule, target: { kind: 'session', sessionId }, status: 'ended', lastDelivery: { targetSessionId: sessionId,
      scheduledAt: arrival.scheduledAt, deliveredAt: arrival.deliveredAt, messageId: arrival.messageId,
    },
  }])
  expect((await test.service.list({ active: true })).items).toEqual([])
  expect(read).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(test.resolve).not.toHaveBeenCalled()
  expect(test.flush).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
})

it('binds saved publication facts to a single scheduled work, version, platform and observation time', () => {
  const work = { workId:'1ba24d8f-c7ba-41b7-a9af-898c905d245f',version:2 }
  const intent = '8'.repeat(64), root = 'e'.repeat(64), proof = '9'.repeat(64)
  const prior = '2026-11-30T09:30:00.000Z', later = '2026-11-30T10:00:14.000Z'
  const facts = { intentId:intent,rootIntentId:root,submissionState:'SUBMITTED',publicVerification:'UNKNOWN',
    lastObservedAt:later,verificationBlockedReason:'ORIGINAL_ROW_NOT_VERIFIED',
    lastPublicEvidence:{ status:'PUBLISHED_VERIFIED',at:prior,intentId:intent,evidenceId:proof } }
  function run(prompt='查阅快手', options:{ requestedVersion?:number;wrongTurn?:boolean;row?:Record<string,unknown>;foreignPlan?:boolean }={}) {
    const entry=archive.read[0]!
    const adapt = (message: UserMessage): UserMessage => ({
      ...message,
      content: message.content.map(part => part.type === 'text' ? { ...part, text: part.text.replaceAll('只读查阅视频号', prompt) } : part),
    })
    const events=archivedEvents().map((e):SessionEvent => {
      // Adapt only the task prompt; keep the original claim, call, result and single-turn linkage.
      if (e.type === 'user/message') return { ...e, data: adapt(e.data) }
      if (e.type === 'agent/inbox/spliced') return { ...e, data: { ...e.data, inserted: e.data.inserted.map(adapt) } }
      if(e.seq===4762&&e.type==='tool/call')return { ...e,data:{ ...e.data,name:'task_status',arguments:JSON.stringify({ workId:work.workId,version:options.requestedVersion??2,platforms:['kuaishou'] }) } }
      if(e.seq===4763&&e.type==='tool/result')return { ...e,data:{ turn:options.wrongTurn?75:e.data.turn,step:e.data.step,message:{ ...e.data.message,isError:false,content:[{ type:'text',text:JSON.stringify({
        schema_version:'huizuo-task-status.v1',work,platform_reads:{ kuaishou:options.row??{ intent_id:intent,publication_facts:facts } } }) }] } } }
      return e
    })
    return projectScheduleOutcomes(ScheduleId(options.foreignPlan?'other-plan':'schedule-read'),[{ ...entry,prompt,messageId:MessageId(entry.messageId),targetSessionId:SessionId(entry.targetSessionId) }],events)[0]?.outcome
  }
  expect(run()).toMatchObject({ publication:{ workId:work.workId,version:2,platforms:[{ platform:'kuaishou',intentId:intent,
    lastPublicEvidence:{ at:prior,evidenceId:proof },lastObservedAt:later,reason:'ORIGINAL_ROW_NOT_VERIFIED' }] } })
  expect(run('只读查阅视频号')).not.toHaveProperty('publication')
  expect(run('查阅快手',{ wrongTurn:true })).not.toHaveProperty('publication')
  expect(run('查阅快手',{ requestedVersion:3 })).not.toHaveProperty('publication')
  expect(run('查阅快手',{ foreignPlan:true })).not.toHaveProperty('publication')
  expect(run('查阅快手',{ row:{ state:'PUBLISHED_VERIFIED' } })).not.toHaveProperty('publication')
  for(const invalid of [{ ...facts.lastPublicEvidence,at:'2030-01-01T00:00:00Z' },{ ...facts.lastPublicEvidence,intentId:'f'.repeat(64) }]){
    const result=run('查阅快手',{ row:{ intent_id:intent,publication_facts:{ ...facts,publicVerification:'PUBLISHED_VERIFIED',lastPublicEvidence:invalid } } })
    expect(result?.publication?.platforms[0]?.publicVerification).toBe('UNKNOWN')
    expect(result?.publication?.platforms[0]).not.toHaveProperty('lastPublicEvidence')
  }
})

it.each(['unchecked account', 'other platform', 'old observation', 'assistant text', 'login error code'] as const)(
  'requires platform evidence for this read instead of accepting %s', (scenario) => {
    // This receipt was returned to a human turn before the schedule existed. Its raw file confirms
    // identity_verified=false and SKIPPED_BY_DEFAULT. Reuse its actual shortened shape as adverse input.
    const earlier = archive.earlierUnverifiedRead
    const events = archivedEvents().map((event): SessionEvent => {
      if (event.type !== 'tool/result') return event
      const original = archive.originalInspection
      const text = JSON.stringify({ ...earlier, ...(scenario === 'other platform' ? { platform: 'kuaishou' } : {}),
        observed_at: scenario === 'old observation' ? original.observed_at : new Date(event.time).toISOString(),
        inspection: { ...earlier.inspection, ...original.inspection },
        external_writes_performed: original.external_writes_performed, upload_attempted: original.upload_attempted,
        submit_attempted: original.submit_attempted })
      if (scenario === 'assistant text') return {
        type: 'assistant/message', seq: event.seq, time: event.time, surfaceOp: 'append', data: { turn: 74, step: 1, stream: [],
          message: { role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
            content: [{ type: 'text', text }], id: event.data.message.id } },
      }
      if (scenario === 'login error code') return { ...event, data: { ...event.data, error: { name: 'Error', code: 'NEEDS_LOGIN' } } }
      return { ...event, data: { turn: 74, step: 1,
        message: { ...event.data.message, isError: false, content: [{ type: 'text', text }] } } }
    })
    const outcome = projectFirstRead(events)
    expect(outcome?.turn).toBe(74)
    expect(outcome?.status).not.toBe('read')
    expect(outcome?.status).not.toBe('login_required')
    expect(outcome?.readAt).toBeUndefined()
    if (scenario === 'unchecked account' || scenario === 'old observation') {
      expect(outcome?.receiptId).toBe(earlier.receipt.sha256)
    }
  },
)

it('keeps a shared native batch or an interleaved human message from owning a tool rejection', () => {
  for (const scenario of ['batch', 'mixed'] as const) {
    const events = archivedEvents().flatMap((event): SessionEvent[] => {
      if (event.type !== 'user/message' || event.seq !== 4758) return [event]
      if (scenario === 'mixed') return [event, { ...event, data: { ...event.data, id: MessageId('other-message'),
        source: { kind: 'user' }, content: [{ type: 'text', text: '另一个请求' }] } }]
      const part = event.data.content[0]!
      if (part.type !== 'text') throw new Error('Expected the archived native batch')
      const [heading, framing, payload] = part.text.split('\n')
      const rows = z.array(z.record(z.string(), z.unknown())).parse(JSON.parse(payload!.slice('reminders_json: '.length)))
      rows.push({ ...rows[0], schedule_id: 'schedule-produce', reminder_prompt: '制作并发布视频' })
      const text = [heading, framing, 'reminders_json: ' + JSON.stringify(rows)].join('\n')
      return [{ ...event, data: { ...event.data, content: [{ type: 'text', text }] } }]
    })
    const outcome = projectFirstRead(events)
    expect(outcome?.turn).toBe(74)
    expect(outcome?.status).not.toBe('failed')
    expect(outcome?.reason).toBeUndefined()
  }
})

it.each(['rejected', 'verified read'] as const)('retains a %s when a later observation has no account evidence', (kind) => {
  const events = archivedEvents()
  const call = events.find(event => event.type === 'tool/call' && event.seq === 4762)
  const result = events.find(event => event.type === 'tool/result' && event.seq === 4763)
  if (call?.type !== 'tool/call' || result?.type !== 'tool/result') throw new Error('Expected the archived read call and result')
  const earlier = archive.earlierUnverifiedRead
  const nextCallId = ToolCallId('next-read')
  const partial: SessionEvent<'tool/result'> = { ...result, seq: SessionSeq(4765), data: { turn: 74, step: 1,
    message: { ...result.data.message, isError: false, toolCallId: nextCallId, source: { kind: 'tool', callId: nextCallId },
      content: [{ type: 'text', text: JSON.stringify(earlier) }] } } }
  const verified = { ...earlier, observed_at: new Date(result.time).toISOString(),
    external_writes_performed: false, upload_attempted: false, submit_attempted: false,
    inspection: { ...earlier.inspection, identity_verified: true, list_root_verified: true } }
  const first: SessionEvent<'tool/result'> = kind === 'rejected' ? result : {
    ...result, data: { turn: 74, step: 1, message: { ...result.data.message, isError: false,
      content: [{ type: 'text', text: JSON.stringify(verified) }] } } }
  const history = [...events.filter(event => event.seq < 4763), first,
    { ...call, seq: SessionSeq(4764), data: { ...call.data, callId: nextCallId } }, partial,
    ...events.filter(event => event.seq === 4765).map(event => ({ ...event, seq: SessionSeq(4766) }))]
  expect(projectFirstRead(history)).toMatchObject(kind === 'rejected'
    ? { status: 'failed', evidenceSeq: 4763, reason: 'SCHEDULE_TASK_SOURCE_UNBOUND' }
    : { status: 'read', evidenceSeq: 4763, readAt: verified.observed_at })
})

it.each(['same notice', 'other plan', 'unclaimed', 'extra instruction', 'human echo'] as const)(
  'attributes the delivery when its next-step input is a native change notice: %s', (scenario) => {
    const events = archivedEvents().filter(event => event.seq <= 4765)
    const text = formatScheduleChangeNotice(scenario === 'other plan' ? 'another' : 'schedule-read', '标题\n正文', 'updated')
    const notice: UserMessage = {
      id: MessageId('native-notice'), role: 'user', source: { kind: 'schedule' },
      content: [{ type: 'text', text: scenario === 'extra instruction' ? text + '\nUpload now' : text }],
    }
    const replay = events.flatMap((event): SessionEvent[] => {
      if (event.type === 'agent/inbox/spliced' && event.seq === 4754) {
        return [{ ...event, data: { target: 'next-step', start: 0, inserted: [notice] } }, event]
      }
      if (event.type === 'agent/inbox/spliced' && event.seq === 4756 && scenario !== 'unclaimed') {
        return [{ ...event, data: { target: 'next-step', start: 0, removedCount: 1, inserted: [] } }, event]
      }
      if (event.type === 'user/message') {
        return [{ ...event, data: scenario === 'human echo' ? { ...notice, source: { kind: 'user' } } : notice }, event]
      }
      return [event]
    }).map((event, index) => ({ ...event, seq: SessionSeq(index + 1) }))
    const outcome = projectFirstRead(replay)
    if (scenario === 'same notice') expect(outcome).toMatchObject({ status: 'failed', reason: 'SCHEDULE_TASK_SOURCE_UNBOUND' })
    else expect(outcome?.status).toBe('unknown')
  },
)

it('keeps a stored multi-plan receipt ambiguous when the retained message exposes only one plan', () => {
  const entry = archive.read[0]!
  const record = { ...entry, messageId: MessageId(entry.messageId), targetSessionId: SessionId(entry.targetSessionId), batchSize: 2 }
  const [projected] = projectScheduleOutcomes(ScheduleId('schedule-read'), [record], archivedEvents())
  expect(projected?.outcome?.status).toBe('unknown')
  expect(projected?.outcome?.reason).toBeUndefined()
})

it('keeps a truncated inbox prefix from assigning a different message to a blocked turn', () => {
  // The first queued message predates this archive window. The visible delivery entered at index 1.
  const entries = archivedEvents().filter(event => [4754, 4755, 4756, 4765].includes(event.seq))
    .map((event): SessionEvent => event.seq === 4754 && event.type === 'agent/inbox/spliced'
      ? { ...event, data: { ...event.data, start: 1 } } : event)
  expect(projectFirstRead(entries)).toEqual({ status: 'delivered' })
})

it('retains the original failure when a later turn replays the same message without an inbox claim', () => {
  const events = archivedEvents()
  const previous = events.find(event => event.seq === 4758)
  if (previous?.type !== 'user/message') throw new Error('Expected the archived 18:00 reminder')
  const later = events.filter(event => event.seq === 4768 || event.seq === 4770)
  const seq = SessionSeq(4769)
  const replays: SessionEvent<'user/message'>[] = [
    { ...previous, seq, surfaceOp: 'append' },
    { ...previous, seq, surfaceOp: { op: 'replace', startSeq: previous.seq, endSeq: previous.seq }, sourceEventSeqs: [previous.seq] },
  ]
  for (const replay of replays) {
    const entries = [...events.filter(event => event.seq <= 4765), later[0]!, replay, later[1]!]
    expect(projectFirstRead(entries)).toMatchObject({
      status: 'failed', turn: 74, evidenceSeq: 4763, reason: 'SCHEDULE_TASK_SOURCE_UNBOUND',
    })
  }
})

/** The test fixture retains the event envelopes and order; the JSON import erases Session brand types. */
function archivedEvents(): SessionEvent[] {
  return archive.events.map(archivedSessionEvent)
}

function projectFirstRead(events: SessionEvent[]) {
  const entry = archive.read[0]!
  const record = { ...entry, messageId: MessageId(entry.messageId), targetSessionId: SessionId(entry.targetSessionId) }
  return projectScheduleOutcomes(ScheduleId('schedule-read'), [record], events)[0]?.outcome
}

it.each([
  ['wechat_channels', 'SCHEDULE_TOOL_OUT_OF_SCOPE'], // The archived call supplies a work manifest, outside account-only scope.
  ['douyin', 'SCHEDULE_TOOL_OUT_OF_SCOPE'],
] as const)('archives the actual Host rejection for a scheduled %s lookup', async (platform, expectedCode) => {
  // The original tool trace retained the assistant message but omitted its provider stream.
  const source = scheduledRead.events.map((event, index) => archivedSessionEvent(
    event.type === 'assistant/message' ? { ...event, data: { ...event.data, stream: [] } } : event, index))
  const creation = source.find(e => e.type === 'tool/result')!
  if (creation.type !== 'tool/result' || creation.data.message.content[0]?.type !== 'text') throw new Error('Missing archived creation')
  const creationFields = z.record(z.string(), z.unknown()).parse(JSON.parse(creation.data.message.content[0].text))
  const { id: ruleId, kind, title, prompt: rulePrompt, scheduledAt, rrule } = creationFields
  const rule = decodeScheduleRecord({ id: ruleId, kind, title, prompt: rulePrompt, scheduledAt, rrule })
  const { id, prompt } = rule
  const target = z.object({ kind: z.literal('session'), sessionId: z.string().transform(SessionId) }).strict().parse(creationFields.target)
  const targetId = SessionId(scheduledRead.header.id)
  const owner = { memberId: 'fixture-5923', platformOrigin: 'https://fixture.invalid' }
  const admission = memberAdmission(owner)
  const receipt = { ...scheduledRead.receipt, targetSessionId: targetId, messageId: MessageId(scheduledRead.receipt.messageId) }
  const { ctx } = await setup({ admission, beforeService: async (_ctx, facility) => {
    await seedTasks(facility, [boundTask(targetId, rule, {
      createdAt: scheduledRead.createdAt, target, lastDelivery: receipt, accountOwner: owner,
      deliveryHistory: { records: [{ ...receipt, prompt }], earlierRecordsUnavailable: false, earlierRecordsPruned: false },
    })])
  } })
  const agent = agentFor(ctx, targetId, { accountOwner: owner })
  await ctx.agents.register(agent)
  for (const e of source.filter(event => event.seq < 4762)) {
    vi.setSystemTime(e.time)
    if (e.type === 'assistant/message') agent.session.append(e.type, e.data, { surfaceOp: 'append' })
    else if (e.type === 'tool/result') agent.session.append(e.type, e.data, { surfaceOp: 'append' })
    else if (e.type === 'user/message') agent.session.append(e.type, e.data, { surfaceOp: 'append' })
    else if (e.type === 'tool/call' || e.type === 'step/start' || e.type === 'turn/start'
      || e.type === 'turn/end' || e.type === 'agent/inbox/spliced') agent.session.append(e.type, e.data)
  }
  // Mount the shipping gate on native batch execution. Keep platform and model execution outside this readback test.
  const { loadHost } = createRequire(import.meta.url)('../../../../tests/migration/helpers/pipeline-fake-host.mjs') as {
    loadHost: (entry: string) => Promise<{ index: { apply: (context: object, options: { diagnostics: 'off' }) => void } }>
  }
  const { index: host } = await loadHost(fileURLToPath(new URL('../../../../', import.meta.url)))
  host.apply({
    get: (name: string): unknown => name === 'videoSettingsBindings'
      ? { captureGenerationOwner: () => ({ accountOwner: owner, assertCurrent() {} }) } : ctx.get(name),
    sessions: ctx.sessions, agents: ctx.agents,
    on: (name: string, handler: Events['tools/pre-execute']) => { if (name === 'tools/pre-execute') ctx.on(name, handler) },
  }, { diagnostics: 'off' })
  const execute = vi.fn(async () => { throw new Error('Unexpected platform dispatch') })
  const name = 'platform_publish_status_read'
  const call = source.find(e => e.seq === 4762)
  if (call?.type !== 'tool/call') throw new Error('Missing original status read')
  const args = { ...z.record(z.string(), z.unknown()).parse(JSON.parse(call.data.arguments)), platform }
  ctx.tools.register({ name, description: 'Read the management page', parameters: { type: 'object', properties: {
    platform: { type: 'string' }, manifestPath: { type: 'string' },
  } },
  output: { schema: { type: 'object' }, render: () => [] }, execute })
  await ctx.tools.execute({ calls: [{ type: 'tool-call', id: call.data.callId, name, arguments: JSON.stringify(args) }],
    agent, log: { turn: 74, step: 1 }, signal: new AbortController().signal })
  const events = agent.session.snapshotEvents()
  const result = events.findLast(event => event.type === 'tool/result')
  expect(result?.data.error?.code).toBe(expectedCode)
  expect(projectScheduleOutcomes(id, [{ ...receipt, prompt }], events)[0]?.outcome).toMatchObject({
    turn: 74, status: 'failed', firstStage: 'tool', reason: expectedCode, evidenceSeq: result?.seq,
  })
  expect(execute).not.toHaveBeenCalled()
})

it('returns explicit missing task, wrong binding, and unknown cursor results', async () => {
  const test = await setup()
  const record = await test.service.create({ prompt: 'Pending', title: 'Pending', timing: { kind: 'after', after_seconds: 60 }, target: { kind: 'session', sessionId: sessionId } }, sessionId)
  expect(await test.service.history({ id: record.id, limit: 1 })).toEqual({
    id: record.id, records: [], ...metadata, earlierRecordsUnavailable: false,
  })
  expect(await test.service.history({ id, limit: 1 })).toEqual({ id, code: 'schedule_not_found' })
  expect(await test.service.history({ id, limit: 1 })).toEqual({ id, code: 'schedule_not_found' })
  expect(await test.service.history({ id: record.id, limit: 1, before: MessageId('unknown') })).toEqual({
    id: record.id, code: 'delivery_cursor_not_found',
  })
  // A task without a Session-bound rule is outside the Session-bound API even when it targets that Session.
  const task = await test.service.remoteCreate({
    title: 'Host task', prompt: 'Host task', timing: { kind: 'rrule', rrule: 'DTSTART:20260917T000000Z\nRRULE:FREQ=DAILY' }, target: { kind: 'session', sessionId },
  })
  expect(await test.service.history({ id: task.id, limit: 1 })).toEqual({
    id: task.id, records: [], ...metadata, earlierRecordsUnavailable: false,
  })
  expect(test.resolve).not.toHaveBeenCalled()
})

it.each([0, -1, 101, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid explicit history limit %s', async (limit) => {
  const test = await setup()
  for (const request of [{ id, limit }]) {
    await expect(test.service.history(request)).rejects.toBeInstanceOf(ScheduleInputError)
    await expect(test.service.history(request)).rejects.toMatchObject({ code: 'invalid_rule' })
  }
  await expect(test.service.remoteHistory({ id, limit }))
    .rejects.toMatchObject({ code: 'schedule/input-invalid', details: { code: 'invalid_rule' } })
  expect(test.resolve).not.toHaveBeenCalled()
})

it.each(['every', 'daily'] as const)('retains real %s receipts and immutable prompt snapshots across restart and catchup', async (kind) => {
  const first = await setup()
  const agent = agentFor(first.ctx, sessionId)
  const followup = vi.spyOn(agent, 'followup')
  first.resolve.mockResolvedValue({ agent })
  const record = await first.service.create({ prompt: 'Original prompt', title: 'Original prompt', timing: kind === 'every' ? { kind: 'every', every_seconds: 300 } : { kind: 'daily', daily: { time: '00:05:00', time_zone: 'UTC' } }, target: { kind: 'session', sessionId: sessionId } }, sessionId)
  await vi.advanceTimersByTimeAsync(300_000)
  const firstReceipt = { targetSessionId: sessionId,
    scheduledAt: '2026-09-16T00:05:00.000Z', deliveredAt: '2026-09-16T00:05:00.000Z',
    messageId: followup.mock.calls[0]![0].id, prompt: 'Original prompt',
    version: first.service.captureDelivery(sessionId, followup.mock.calls[0]![0].id)?.version,
  }
  expect(firstReceipt.version).toMatch(/^[a-f0-9]{64}$/u)
  expect(JSON.stringify(followup.mock.calls[0]![0].content)).toContain(firstReceipt.prompt)
  const table = taskTable(first.ctx)
  const task = table.get(record.id)
  if (task === undefined) throw new Error('Expected Session-bound task')
  // Timing edits cannot change prompts; direct storage mutation exercises retention of older prompt snapshots.
  const nextRecord = { ...task.record, prompt: 'Next prompt' }
  await table.put(record.id, { ...task, record: nextRecord })
  await first.ctx.fiber.dispose()
  vi.setSystemTime(new Date('2026-09-19T00:06:00.000Z'))
  let restartedAgent: ReturnType<typeof agentFor> | undefined
  const second = await setup({ pool: first.pool, beforeService: async (ctx) => {
    restartedAgent = agentFor(ctx, sessionId)
    vi.spyOn(ctx.sessionController, 'resolveAgent').mockResolvedValue({ agent: restartedAgent })
  } })
  await vi.advanceTimersByTimeAsync(0)
  if (restartedAgent === undefined) throw new Error('Expected restored Agent')
  const deliveries = vi.mocked(restartedAgent.followup)
  expect(deliveries).toHaveBeenCalledTimes(1)
  const secondReceipt = { targetSessionId: sessionId,
    scheduledAt: '2026-09-19T00:05:00.000Z', deliveredAt: '2026-09-19T00:06:00.000Z',
    messageId: deliveries.mock.calls[0]![0].id, prompt: 'Next prompt',
    version: second.service.captureDelivery(sessionId, deliveries.mock.calls[0]![0].id)?.version,
  }
  expect(secondReceipt.version).toMatch(/^[a-f0-9]{64}$/u)
  expect(secondReceipt.version).not.toBe(firstReceipt.version)
  expect(secondReceipt.messageId).not.toBe(firstReceipt.messageId)
  expect(JSON.stringify(deliveries.mock.calls[0]![0].content)).toContain(secondReceipt.prompt)
  expect(await second.service.history({ id: record.id, limit: 100 })).toEqual({
    id: record.id, records: [secondReceipt, firstReceipt], ...metadata, earlierRecordsUnavailable: false,
  })
  expect(storedTask(second, record.id)).toMatchObject({
    deliveryHistory: {
      records: [{ ...firstReceipt, targetSessionId: sessionId }, { ...secondReceipt, targetSessionId: sessionId }],
      earlierRecordsUnavailable: false,
    },
  })
  await second.ctx.fiber.dispose()
  const third = await setup({ pool: first.pool })
  expect(await third.service.history({ id: record.id, limit: 100 })).toEqual({
    id: record.id, records: [secondReceipt, firstReceipt], ...metadata, earlierRecordsUnavailable: false,
  })
})

it.each(['flush-false', 'flush-reject', 'put', 'put with equivalent Save'] as const)('publishes no additional history or notification after %s failure', async (failure) => {
  const test = await setup()
  const agent = agentFor(test.ctx, sessionId)
  const followup = vi.spyOn(agent, 'followup')
  followup.mockImplementation((message) => {
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  })
  test.resolve.mockResolvedValue({ agent })
  const record = await test.service.create({ prompt: 'Keep first receipt', title: 'Keep first receipt', timing: { kind: 'every', every_seconds: 300 }, target: { kind: 'session', sessionId: sessionId } }, sessionId)
  await vi.advanceTimersByTimeAsync(300_000)
  const before = await test.service.history({ id: record.id, limit: 100 })
  const catalog = await test.service.catalog()
  const disk = structuredClone(storedTask(test, record.id))
  const changed = vi.fn()
  test.ctx.on('schedule/changed', changed)
  if (failure === 'flush-false') vi.spyOn(test.ctx.sessions, 'flush').mockResolvedValueOnce(false)
  else if (failure === 'flush-reject') test.flush.mockRejectedValueOnce(new Error('flush failed'))
  else test.flush.mockImplementationOnce(async () => { test.pool.failNextWrites = 1 })
  await vi.advanceTimersByTimeAsync(300_000)
  expect(followup).toHaveBeenCalledTimes(2)
  expect(await test.service.history({ id: record.id, limit: 100 })).toEqual(before)
  expect(await test.service.catalog())
    .toMatchObject(catalog.map(({ deliveryFloorEndsAt: _floor, executionActive: _execution, ...entry }) => entry))
  const messageId = followup.mock.calls[1]![0].id
  expect(storedTask(test, record.id)).toEqual({ ...disk as ScheduleTask, pendingOccurrence: {
    targetSessionId: sessionId, messageId, occurrenceAt: '2026-09-16T00:10:00.000Z', nextScheduledAt: '2026-09-16T00:15:00.000Z',
  } })
  expect(changed).not.toHaveBeenCalled()
  if (failure === 'put with equivalent Save') {
    await test.service.edit({ id: record.id, action: 'update', patch: { title: record.title, prompt: record.prompt, active: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(followup).toHaveBeenCalledTimes(2)
    expect(await test.service.history({ id: record.id, limit: 1 })).toMatchObject({ records: [{ messageId }] })
  }
  const journal = agent.session.snapshotEvents().filter(event => event.type === 'agent/inbox/spliced')
  await test.ctx.fiber.dispose()
  const reinserted: string[] = []
  const reopened = await setup({ pool: test.pool, beforeService: async (ctx) => {
    const restored = agentFor(ctx, sessionId)
    // A failed flush may have lost the latest splice. A lost acknowledgment may instead leave it in the journal.
    const persisted = failure === 'flush-false' ? journal.slice(0, 2) : journal
    for (const splice of persisted) restored.session.append('agent/inbox/spliced', splice.data)
    restored.followup.mockImplementation((message) => { reinserted.push(message.id) })
    ctx.on('schedule/resolve-agent', async () => restored)
  } })
  await vi.advanceTimersByTimeAsync(0)
  const recovered = await reopened.service.history({ id: record.id, limit: 100 })
  if ('code' in recovered || 'code' in before) throw Error('delivery history missing')
  expect(recovered.records).toEqual([
    { targetSessionId: sessionId, messageId, scheduledAt: '2026-09-16T00:10:00.000Z', deliveredAt: '2026-09-16T00:10:00.000Z',
      prompt: 'Keep first receipt', version: before.records[0]!.version }, ...before.records,
  ])
  expect(reinserted).toEqual(failure === 'flush-false' ? [messageId] : [])
})

it('deletes an ended task together with its complete history', async () => {
  const test = await setup()
  const agent = agentFor(test.ctx, sessionId)
  test.resolve.mockResolvedValue({ agent })
  const record = await test.service.create({ prompt: 'Only once', title: 'Only once', timing: { kind: 'after', after_seconds: 1 }, target: { kind: 'session', sessionId: sessionId } }, sessionId)
  await vi.advanceTimersByTimeAsync(1000)
  const history = await test.service.history({ id: record.id, limit: 100 })
  expect(history).toMatchObject({ records: [{ prompt: 'Only once' }], earlierRecordsUnavailable: false })
  await vi.advanceTimersByTimeAsync(86_400_000)
  expect(agent.followup).toHaveBeenCalledTimes(1)
  expect(await test.service.history({ id: record.id, limit: 100 })).toEqual(history)
  const events = agent.session.snapshotEvents()
  expect(await test.service.edit({ action: 'delete', id: record.id })).toEqual({ id: record.id, deleted: true })
  // The row is gone, so the saved records go with it and the listing is empty.
  expect(await test.service.history({ id: record.id, limit: 100 }))
    .toEqual({ id: record.id, code: 'schedule_not_found' })
  expect((await test.service.list({ active: true })).items).toEqual([])
  expect(await test.service.catalog()).toEqual([])
  expect(storedTask(test, record.id)).toBeUndefined()
  expect(await test.service.edit({ action: 'delete', id: record.id }))
    .toEqual({ id: record.id, code: 'schedule_not_found' })
  expect(test.ctx.sessions.get(sessionId)).toBe(agent.session)
  expect(agent.session.snapshotEvents()).toEqual(events)
})

it('removes the row across restart while the task stops running and leaves both listings', async () => {
  const first = await setup()
  const agent = agentFor(first.ctx, sessionId)
  const followup = vi.spyOn(agent, 'followup')
  first.resolve.mockResolvedValue({ agent })
  const record = await first.service.create({ prompt: 'Keep records', title: 'Keep records', timing: { kind: 'every', every_seconds: 300 }, target: { kind: 'session', sessionId: sessionId } }, sessionId)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(followup).toHaveBeenCalledTimes(1)
  const retained = await first.service.history({ id: record.id, limit: 100 })
  expect(retained).toMatchObject({ records: [{ prompt: 'Keep records' }] })
  expect(await first.service.edit({ action: 'delete', id: record.id })).toEqual({ id: record.id, deleted: true })
  // The removed row leaves the timer and both listings, and its records are gone.
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(followup).toHaveBeenCalledTimes(1)
  expect((await first.service.list({ active: true })).items).toEqual([])
  expect(await first.service.catalog()).toEqual([])
  expect(await first.service.history({ id: record.id, limit: 100 }))
    .toEqual({ id: record.id, code: 'schedule_not_found' })
  await first.ctx.fiber.dispose()
  const second = await setup({ pool: first.pool })
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(second.resolve).not.toHaveBeenCalled()
  expect((await second.service.list({ active: true })).items).toEqual([])
  expect(await second.service.catalog()).toEqual([])
  expect(storedTask(second, record.id)).toBeUndefined()
  expect(await second.service.history({ id: record.id, limit: 100 }))
    .toEqual({ id: record.id, code: 'schedule_not_found' })
})

it('retains the configured window and cap when an acknowledgment is appended', () => {
  const task = stored([receipt(1), receipt(2)])
  const appended = appendDelivery(task, receipt(3), { days: 30, records: 200 })
  expect(appended.deliveryHistory.records.map(record => record.messageId)).toEqual(['message-1', 'message-2', 'message-3'])
  expect(appended.deliveryHistory.earlierRecordsUnavailable).toBe(false)
  expect(appended.deliveryHistory.earlierRecordsPruned).toBe(false)
  expect(appended.lastDelivery).toEqual(receipt(3))
})

it('does not infer pruning from earlier unavailability when appending a receipt', () => {
  const task = {
    ...stored([receipt(1)]), deliveryHistory: { records: [receipt(1)], earlierRecordsUnavailable: true, earlierRecordsPruned: false },
  }
  const appended = appendDelivery(task, receipt(2), { days: 30, records: 200 })
  expect(appended.deliveryHistory.earlierRecordsUnavailable).toBe(true)
  expect(appended.deliveryHistory.earlierRecordsPruned).toBe(false)
})

it('publishes confirmed pruning and the configured policy across restart', async () => {
  const first = await setup({ config: { deliveryHistoryDays: 7, deliveryHistoryRecords: 2 } })
  const agent = agentFor(first.ctx, sessionId)
  first.resolve.mockResolvedValue({ agent })
  const record = await first.service.create({ prompt: 'Retained history', title: 'Retained history', timing: { kind: 'every', every_seconds: 300 }, target: { kind: 'session', sessionId: sessionId } }, sessionId)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(await first.service.history({ id: record.id, limit: 20 })).toMatchObject({
    earlierRecordsPruned: false, retention: { days: 7, records: 2 },
  })
  await vi.advanceTimersByTimeAsync(300_000)
  const page = await first.service.history({ id: record.id, limit: 20 })
  expect(page).toMatchObject({ earlierRecordsPruned: true, retention: { days: 7, records: 2 } })
  if ('code' in page) throw new Error('Expected retained records')
  expect(page.records).toHaveLength(2)
  await first.ctx.fiber.dispose()
  const second = await setup({ pool: first.pool, config: { deliveryHistoryDays: 14, deliveryHistoryRecords: 10 } })
  expect(await second.service.history({ id: record.id, limit: 20 })).toEqual({
    ...page, retention: { days: 14, records: 10 },
  })
})

it('drops the oldest records past the cap and marks earlier records unavailable', () => {
  const appended = appendDelivery(stored([receipt(1), receipt(2)]), receipt(3), { days: 30, records: 2 })
  expect(appended.deliveryHistory.records.map(record => record.messageId)).toEqual(['message-2', 'message-3'])
  expect(appended.deliveryHistory.earlierRecordsUnavailable).toBe(true)
  expect(appended.deliveryHistory.earlierRecordsPruned).toBe(true)
})

it('drops records outside the day window and keeps the flag once it is set', () => {
  const fresh = { ...receipt(9), deliveredAt: '2026-09-16T00:00:00.000Z' }
  const task = stored([receipt(1), receipt(2)])
  const appended = appendDelivery(task, fresh, { days: 1, records: 200 })
  // The clock is 2026-09-16; receipt(1) is dated 2026-09-14 and falls outside one day.
  expect(appended.deliveryHistory.records.map(record => record.messageId)).toEqual(['message-2', 'message-9'])
  expect(appended.deliveryHistory.earlierRecordsUnavailable).toBe(true)
  expect(appended.deliveryHistory.earlierRecordsPruned).toBe(true)
  const already = {
    ...task, deliveryHistory: { records: appended.deliveryHistory.records, earlierRecordsUnavailable: true, earlierRecordsPruned: true },
  }
  expect(appendDelivery(already, { ...fresh, messageId: MessageId('message-10') }, { days: 30, records: 200 })
    .deliveryHistory.earlierRecordsPruned).toBe(true)
})
