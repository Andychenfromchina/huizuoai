/** Real JSON task files retain timing edits and unchanged delivery history across Host restarts. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MessageId } from '@deepseek-ai/dsh-llm/brand'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDailyScheduleRecord, createRRuleScheduleRecord, ScheduleId } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import { agentFor, boundTask, harness, memberAdmission, seedTasks, storedSession, storedUnit, taskTable } from './harness.ts'

const contexts: Context[] = []
const roots: string[] = []
const NOW = '2026-09-16T00:00:00.000Z'
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)) })
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function setup(root: string, task?: ScheduleTask) {
  return harness({
    backend: new JsonStorageBackend(root), onContext: ctx => contexts.push(ctx),
    ...(task === undefined ? {} : { beforeService: (_ctx, facility) => seedTasks(facility, [task]) }),
  })
}

it.each([true, false])('persists same-ID daily edits of a version-1 task with saved history=%s without Session activation', async (withHistory) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-update-'))
  roots.push(root)
  const sessionId = SessionId('cold-original')
  const id = ScheduleId('daily-stable-id')
  const record = createDailyScheduleRecord(id, 'Retained exact prompt\nsecond line', {
    time: '09:00:00.250', time_zone: 'UTC',
  }, Date.now(), 'Retained exact prompt')
  const lastDelivery = {
    scheduledAt: '2026-09-15T09:00:00.250Z', deliveredAt: '2026-09-15T09:00:01.333Z', messageId: MessageId('saved'),
  }
  // The earlier Host store saved each task in one whole-unit JSON file, with optional delivery history.
  const earlierFile = join(root, 'schedule.json')
  const earlierText = `${JSON.stringify({
    unit: { name: 'schedule', version: 1 },
    global: null,
    tables: { tasks: { [id]: {
      sessionId, record, status: 'active', lastDelivery,
      ...(withHistory ? {
        deliveryHistory: { earlierRecordsUnavailable: false, records: [{ ...lastDelivery, prompt: record.prompt }] },
      } : {}),
    } } },
  }, null, 2)}\n`
  await writeFile(earlierFile, earlierText, 'utf8')
  const first = await setup(root)
  const file = join(root, 'schedule.json')
  const result = await first.service.edit({ id, action: 'update', expectedUpdatedAt: null, patch: { timing: { kind: 'daily', daily: { time: '10:00:00.125', time_zone: 'Asia/Shanghai' } } } })
  const updated = { ...record, time: '10:00:00.125', timeZone: 'Asia/Shanghai', scheduledAt: '2026-09-16T02:00:00.125Z' }
  expect(result).toMatchObject(updated)
  const bytes = await readFile(file, 'utf8')
  const receipt = { ...lastDelivery, targetSessionId: sessionId }
  const saved = storedUnit(bytes).tables.tasks[id]!
  expect(saved).toEqual({ record: updated, target: { kind: 'session', sessionId }, involvedSessionIds: [sessionId],
    status: 'active', updatedAt: NOW, lastDelivery: receipt,
    deliveryHistory: withHistory
      ? { records: [{ ...receipt, prompt: record.prompt }], earlierRecordsUnavailable: false, earlierRecordsPruned: false }
      : { records: [receipt], earlierRecordsUnavailable: true, earlierRecordsPruned: false },
  })
  expect(saved).not.toHaveProperty('sessionId')
  expect(first.resolve).not.toHaveBeenCalled()
  expect(first.flush).not.toHaveBeenCalled()
  await first.ctx.fiber.dispose()
  const second = await setup(root)
  expect((await second.service.list({ active: true })).items).toMatchObject([updated])
  expect(await second.service.catalog()).toMatchObject([{ ...updated, target: { kind: 'session', sessionId }, status: 'active', lastDelivery: receipt }])
  expect(await second.service.history({ id, limit: 100 })).toEqual({
    id, records: withHistory ? [{ ...receipt, prompt: record.prompt }] : [receipt],
    earlierRecordsUnavailable: !withHistory, earlierRecordsPruned: false, retention: { days: 30, records: 200 },
  })
  const changed = vi.fn()
  second.ctx.on('schedule/changed', changed)
  vi.setSystemTime(new Date('2026-09-16T01:00:00Z'))
  expect(await second.service.edit({ id, action: 'update', patch: { timing: { kind: 'daily', daily: { time: '10:00:00.125', time_zone: 'Asia/Shanghai' } } } }))
    .toMatchObject(updated)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(storedUnit(await readFile(file, 'utf8')).tables.tasks[id]!.record).toEqual(updated)
  expect(second.resolve).not.toHaveBeenCalled()
  await second.ctx.fiber.dispose()
  expect(storedUnit(await readFile(file, 'utf8')).tables.tasks[id]!.record).toEqual(updated)
})

it('keeps stored IANA alias spelling and a pinned millisecond target byte-identical on a daily no-op', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-update-alias-'))
  roots.push(root)
  const id = ScheduleId('alias')
  const sessionId = SessionId('alias-session')
  const rule = {
    id, kind: 'daily', title: 'Pinned target', prompt: 'Pinned target', time: '09:00:00.100',
    timeZone: 'US/Eastern', scheduledAt: '2026-09-16T14:00:00.321Z',
  } as const
  const test = await setup(root, boundTask(sessionId, rule))
  const file = join(root, 'schedule.json')
  const changed = vi.fn()
  test.ctx.on('schedule/changed', changed)
  expect(await test.service.edit({ id, action: 'update', patch: { timing: { kind: 'daily', daily: { time: '09:00:00.1', time_zone: 'America/New_York' } } } }))
    .toMatchObject(rule)
  expect(storedUnit(await readFile(file, 'utf8')).tables.tasks[id]!.record).toEqual(rule)
  expect(changed).toHaveBeenCalledTimes(1)
  await test.ctx.fiber.dispose()
  const restarted = await setup(root)
  expect((await restarted.service.list({ active: true })).items).toMatchObject([rule])
  expect(storedUnit(await readFile(file, 'utf8')).tables.tasks[id]!.record).toEqual(rule)
})


it('stores a Channels read account only on its owned definition and restores it without changing the next occurrence or prior receipts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-schedule-bound-account-'))
  roots.push(root)
  const owner = { platformOrigin: 'https://membership.example.test', memberId: 'member-a' }
  const other = { ...owner, memberId: 'member-b' }
  const member = memberAdmission(owner)
  const id = ScheduleId('saved-channels-plan'), sessionId = SessionId('original')
  const request = { id, sessionId }
  const record = createRRuleScheduleRecord(id, '查阅', '只读查阅视频号后台', 'DTSTART;TZID=Asia/Shanghai:20260916T120000\nRRULE:FREQ=HOURLY;INTERVAL=6', Date.now())
  const receipt = { targetSessionId: sessionId, messageId: MessageId('previous'), scheduledAt: NOW, deliveredAt: NOW }
  const task = boundTask(sessionId, record, { accountOwner: owner, updatedAt: NOW, lastDelivery: receipt,
    deliveryHistory: { records: [{ ...receipt, prompt: record.prompt }], earlierRecordsUnavailable: false, earlierRecordsPruned: false } })
  const start = async (seed: boolean) => {
    const result = await harness({ backend: new JsonStorageBackend(root), admission: member, onContext: ctx => contexts.push(ctx),
      ...(seed ? { beforeService: (_ctx, facility) => seedTasks(facility, [task]) } : {}) })
    const stored = storedSession(sessionId)
    result.stat.mockResolvedValue({ ...stored, header: { ...stored.header, accountOwner: owner } })
    agentFor(result.ctx, sessionId, { accountOwner: owner })
    return result
  }
  const file = join(root, 'schedule.json')
  const first = await start(true)
  const before = await readFile(file, 'utf8')
  const view = await first.service.channelsReadAccount(request)
  expect(view).toMatchObject({ ...request, accountId: null, bindingRevision: null, record, target: task.target })
  if ('code' in view) throw new Error(view.code)
  expect(await readFile(file, 'utf8')).toBe(before)
  const change = { expectedVersion: view.version, expectedBindingRevision: null, accountId: 'gh_original', displayName: '已核账号',
    sourceIntentId: 'original-identity-read', sourceReceiptId: 'original-platform-receipt' }
  member.signIn(other)
  await expect(first.service.channelsReadAccount(request, change)).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
  member.signIn(owner)
  await expect(first.service.channelsReadAccount({ ...request, sessionId: SessionId('other') }, change)).rejects.toThrow()
  await expect(first.service.channelsReadAccount(request, change, () => { throw new Error('logged out') })).rejects.toThrow('logged out')
  const { header } = storedSession(sessionId)
  first.stat.mockResolvedValueOnce({ ...storedSession(sessionId), header: { ...header, accountOwner: other } })
  await expect(first.service.channelsReadAccount(request)).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
  first.stat.mockImplementationOnce(async () => {
    member.signIn(other)
    member.signIn(owner)
    return { ...storedSession(sessionId), header: { ...header, accountOwner: owner } }
  })
  await expect(first.service.channelsReadAccount(request, change)).rejects.toMatchObject({ reason: 'IDENTITY_CHANGED' })
  expect(await readFile(file, 'utf8')).toBe(before)

  const [selected, stale] = await Promise.all([first.service.channelsReadAccount(request, change),
    first.service.channelsReadAccount(request, { ...change, accountId: 'gh_racer' })])
  expect(stale).toEqual({ id, code: 'schedule_conflict' })
  expect(selected).toMatchObject({ ...request, version: view.version, accountId: change.accountId, displayName: change.displayName })
  expect(selected).toHaveProperty('bindingRevision', expect.any(String))
  if ('code' in selected) throw new Error(selected.code)
  const raw = storedUnit(await readFile(file, 'utf8')).tables.tasks[id]!
  const { channelsReadAccount: binding, ...original } = raw
  expect(binding).toMatchObject({ accountId: change.accountId, version: view.version, revision: selected.bindingRevision,
    sourceIntentId: change.sourceIntentId, sourceReceiptId: change.sourceReceiptId })
  expect(original).toEqual(storedUnit(before).tables.tasks[id])
  for (const publicView of [
    await first.service.view({ id }),
    await first.service.list({}),
    await first.service.history({ id, limit: 1 }),
  ]) {
    expect(JSON.stringify(publicView)).not.toContain('gh_original')
  }
  await first.ctx.fiber.dispose()
  const second = await start(false)
  expect(await second.service.channelsReadAccount(request)).toEqual(selected)
  const observation = { kind: 'checkBrowser' as const, platform: 'wechat_channels' as const, status: 'READY' as const,
    planId: id, version: view.version, accountOwner: owner, sessionId, accountId: change.accountId, checkedAt: NOW }
  const observedChange = { expectedVersion: view.version, expectedBindingRevision: selected.bindingRevision,
    accountId: change.accountId, displayName: change.displayName, observation }
  const oldBytes = await readFile(file, 'utf8')
  for (const mismatch of [
    { accountOwner: other }, { planId: 'another-plan' }, { sessionId: SessionId('another-session') },
    { version: '0'.repeat(64) }, { accountId: 'another-account' },
  ]) {
    const invalidChange = { ...observedChange, observation: { ...observation, ...mismatch } }
    await expect(second.service.channelsReadAccount(request, invalidChange)).rejects.toThrow()
  }
  await expect(second.service.channelsReadAccount(request, { ...change, ...observedChange })).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe(oldBytes)
  const observed = await second.service.channelsReadAccount(request, observedChange)
  if ('code' in observed) throw new Error(observed.code)
  expect(observed.accountId).toBe(change.accountId)
  expect(observed.bindingRevision).toBeTypeOf('string')
  const persisted = storedUnit(await readFile(file, 'utf8')).tables.tasks[id]!.channelsReadAccount
  expect(persisted).toEqual({
    version: view.version, revision: observed.bindingRevision,
    accountId: change.accountId, displayName: change.displayName, observation,
  })
  await second.ctx.fiber.dispose()
  const reopened = await start(false)
  expect(await reopened.service.channelsReadAccount(request)).toEqual(observed)
  expect(taskTable(reopened.ctx).get(id)?.channelsReadAccount).toEqual(persisted)
  const capture = reopened.service.captureDelivery(sessionId, receipt.messageId)
  expect(capture?.channelsReadAccountId).toBe(change.accountId)
  const edited = await reopened.service.edit({ id, action: 'update', patch: { title: '修改后的计划' } })
  expect(edited).toMatchObject({ id, scheduledAt: record.scheduledAt })
  expect(() =>{  capture!.assertCurrent() }).toThrow()
  expect(await reopened.service.channelsReadAccount(request, change)).toEqual({ id, code: 'schedule_conflict' })
  await reopened.service.edit({ id, action: 'update', patch: { title: record.title } })
  expect(await reopened.service.channelsReadAccount(request)).toMatchObject({ version: view.version, accountId: null })
  const restored = await reopened.service.channelsReadAccount(request, change)
  expect(restored).toMatchObject({ accountId: change.accountId })
  await reopened.service.edit({ id, action: 'update', patch: { target: { kind: 'session', sessionId: SessionId('other-target') } } })
  await reopened.service.edit({ id, action: 'update', patch: { target: { kind: 'session', sessionId } } })
  expect(await reopened.service.channelsReadAccount(request)).toMatchObject({ accountId: null })
  expect(taskTable(reopened.ctx).get(id)?.deliveryHistory).toEqual(task.deliveryHistory)
})

it.each(['legacy production', 'daily', 'paused', 'ended'] as const)(
  'returns no binding data when viewing an ineligible original card: %s', async (kind) => {
    const owner = { platformOrigin: 'https://membership.example.test', memberId: 'member-a' }
    const member = memberAdmission(owner)
    const sessionId = SessionId('production-session'), id = ScheduleId('production-plan')
    const record = kind === 'daily'
      ? createDailyScheduleRecord(id, '制作', { time: '11:00:00', time_zone: 'Asia/Shanghai' }, Date.now(), '制作')
      : createRRuleScheduleRecord(id, '11时制作', '检查原作品的制作状态', 'DTSTART;TZID=Asia/Shanghai:20260916T110000\nRRULE:FREQ=DAILY', Date.now())
    const task = boundTask(sessionId, record, {
      ...(kind === 'legacy production' ? {} : { accountOwner: owner }),
      ...(kind === 'paused' || kind === 'ended' ? { status: kind } : {}),
    })
    const test = await harness({ admission: member, onContext: ctx => contexts.push(ctx),
      beforeService: (_ctx, facility) => seedTasks(facility, [task]) })
    const stored = storedSession(sessionId)
    test.stat.mockResolvedValue({ ...stored, header: { ...stored.header, accountOwner: owner } })
    const change = { expectedVersion: '0'.repeat(64), expectedBindingRevision: null, accountId: 'gh_example',
      displayName: '示例', sourceIntentId: 'example-intent', sourceReceiptId: 'example-receipt' }
    const request = { id, sessionId }
    await expect(test.service.channelsReadAccount(request)).resolves.toEqual({ id, code: 'schedule_not_found' })
    if (kind === 'legacy production') {
      await expect(test.service.channelsReadAccount(request, change)).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
    } else {
      await expect(test.service.channelsReadAccount(request, change)).resolves.toEqual({ id, code: 'schedule_conflict' })
    }
    await expect(test.service.channelsReadAccount({ id, sessionId: SessionId('other-session') })).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
    member.signIn({ ...owner, memberId: 'member-b' })
    await expect(test.service.channelsReadAccount(request)).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
    expect(taskTable(test.ctx).get(id)).toEqual(task)
  },
)
