// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { ScheduleId, ScheduleDeliveryRecord } from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DeliveryHistory, type DeliveryHistoryInjected } from '../src/client/DeliveryHistory.tsx'
import { formatScheduleNextRun } from '../src/client/schedule-format.ts'
import { zoneDifferingFrom, zoneOffsetMinutes } from './zone-fixture.ts'
import { en, zh } from '../src/client/task-manager-locales.ts'
import css from '../src/client/TaskManagerPage.module.css'

type Result = Awaited<ReturnType<DeliveryHistoryInjected['loadHistory']>>
const id = 'saved-task' as ScheduleId
const sessionId = 'saved-session' as SessionId
const records: ScheduleDeliveryRecord[] = Array.from({ length: 45 }, (_, index) => ({
  messageId: `saved-message-${index}` as ScheduleDeliveryRecord['messageId'],
  targetSessionId: sessionId,
  scheduledAt: new Date(Date.UTC(2026, 9, 30 - index, 8)).toISOString(),
  deliveredAt: new Date(Date.UTC(2026, 9, 30 - index, 8, 0, 3)).toISOString(),
  prompt: `Saved instruction ${index}\n<img src=x onerror=alert(1)>`,
}))
function result(start = 0, end = 20, legacy = false): Result {
  return { ok: true, value: {
    id, records: records.slice(start, end), earlierRecordsUnavailable: legacy,
    earlierRecordsPruned: false, retention: { days: 30, records: 200 },
    ...(end < records.length ? { nextBefore: records[end - 1]!.messageId } : {}),
  } }
}
function failure(code: 'schedule_not_found' | 'delivery_cursor_not_found'): Result {
  return { ok: true, value: { id, code } }
}
const transportFailure: Result = { ok: false, error: new RemoteError('gateway/internal', 'Private transport detail', {}) }
/** Session links of a history whose Sessions have no title and none can open. */
function unlinked() {
  return { onOpenSession: vi.fn<(session: SessionId) => void>(), sessionTitles: {}, availableSessionIds: [] }
}
function mount(dictionary: typeof en | typeof zh = en) {
  const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue(result())
  const props = { id, ...unlinked(), latestMessageId: records[0]!.messageId, loadHistory, t: makeTranslate(dictionary) }
  const view = render(<DeliveryHistory {...props} />)
  return { loadHistory, props, view }
}
async function resolve(pending: ReturnType<typeof Promise.withResolvers<Result>>, value: Result): Promise<void> {
  await act(async () => { pending.resolve(value); await pending.promise })
}
async function reject(pending: ReturnType<typeof Promise.withResolvers<Result>>): Promise<void> {
  await act(async () => { pending.reject(new Error('Private rejected detail')); await pending.promise.catch(() => {}) })
}
function occurrences(dictionary: typeof en | typeof zh = en): string[] {
  return screen.queryAllByRole('region', { name: dictionary['delivery.label'] })
    .map(region => region.querySelector('time')?.dateTime ?? '')
}
/** Whether `later` follows `earlier` in document order. */
function follows(earlier: Element, later: Element): boolean {
  return (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}
/** Declarations of one local rule in the module stylesheet, empty when it has none. */
function ruleBlock(stylesheet: string, selector: string): string {
  return new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? ''
}
/** Value one local rule declares for one property, empty when it declares none. */
function declaration(stylesheet: string, selector: string, property: string): string {
  return new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(ruleBlock(stylesheet, selector))?.[1]?.trim() ?? ''
}
afterEach(cleanup)

// A task zone whose offset at the sampled instant differs from the runner's own,
// so a task-zone render is distinguishable from a browser-zone render on any
// host. The zone is chosen by that offset rather than by name, because two names
// can hold the same offset at one instant.
const RUNNER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
const SAMPLED_INSTANT = records[0]!.scheduledAt
const TASK_ZONE = zoneDifferingFrom(SAMPLED_INSTANT, RUNNER_ZONE)

it('shows the distinct source rejection and missing first steps of the original Channels deliveries', async () => {
  const plan = 'schedule-7b3dc50c-1bb0-4114-b779-c44cd2182862' as ScheduleId
  const target = 'session-738d3d6d-0a42-4988-b7e6-9ed80c82691a' as SessionId
  const original = [
    { scheduledAt: '2026-11-30T22:00:00.000Z', deliveredAt: '2026-11-30T22:00:01.281Z',
      messageId: '0d15b284-f816-4ddb-9feb-dea8255b25a5', outcome: { status: 'not_started', turn: 77 } },
    { scheduledAt: '2026-11-30T16:00:00.000Z', deliveredAt: '2026-11-30T16:00:00.825Z',
      messageId: '2c0ef173-42f2-402b-9a88-b0ffa52d95e6', outcome: { status: 'not_started', turn: 76 } },
    { scheduledAt: '2026-11-30T10:00:00.000Z', deliveredAt: '2026-11-30T10:00:01.171Z',
      messageId: 'ac9009ef-2bca-443a-9c9d-e9ea9ee0d661', outcome: { status: 'failed', turn: 74,
        firstStage: 'tool', reason: 'SCHEDULE_TASK_SOURCE_UNBOUND', evidenceSeq: 4763 } },
  ] as const
  const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue({
    ok: true, value: { id: plan, records: original.map(item => ({ ...item, targetSessionId: target, readOnlyLookup: true as const,
      prompt: '视频号发布/管理能力做只读查阅（platform_publish_status_read，platform=wechat_channels）',
      messageId: item.messageId as ScheduleDeliveryRecord['messageId'] })),
    earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 200 } },
  })
  render(<DeliveryHistory id={plan} {...unlinked()} latestMessageId={undefined}
    loadHistory={loadHistory} t={makeTranslate(zh)} timeZone="Asia/Shanghai" />)
  const rows = await screen.findAllByRole('region', { name: zh['delivery.label'] })
  expect(rows).toHaveLength(3)
  for (const [index, row] of rows.entries()) {
    const input = original[index]!
    expect(row.textContent).toContain(index < 2 ? '已投递，读取未开始' : '执行受阻')
    const details = row.querySelector('details')!
    fireEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    expect(details.textContent).toContain(input.messageId)
    expect(details.textContent).toContain(plan)
    expect(details.textContent).toContain(target)
    expect(details.textContent).toContain(index < 2 ? '具体原因未记录' : 'SCHEDULE_TASK_SOURCE_UNBOUND')
    expect(row.querySelector(`time[datetime="${input.deliveredAt}"]`)).not.toBeNull()
  }
  expect(screen.queryByText('已查阅')).toBeNull()
  expect(loadHistory).toHaveBeenCalledExactlyOnceWith({ id: plan, limit: 20, includeOutcomes: true })
})

it('distinguishes an unstarted task, a saved login request, and an unverified target account', async () => {
  const history = { id, earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 200 } }
  const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>()
    .mockResolvedValueOnce({ ok: true, value: { ...history, records: [{ ...records[0]!,
      outcome: { status: 'not_started', turn: 75 } }], readOnlyLookup: true } })
    .mockResolvedValueOnce({ ok: true, value: { ...history, readOnlyLookup: true, records: [{ ...records[1]!,
      outcome: { status: 'login_required', reason: 'WECHAT_LOGIN_REQUIRED', evidenceSeq: 10, receiptId: 'original-receipt' } }] } })
    .mockResolvedValueOnce({ ok: true, value: { ...history, records: [{ ...records[2]!,
      outcome: { status: 'unknown', firstStage: 'tool', reason: 'WECHAT_ACCOUNT_MISMATCH' } }] } })
  const props = { id, ...unlinked(), loadHistory, t: makeTranslate(zh) }
  const view = render(<DeliveryHistory {...props} latestMessageId={records[0]!.messageId} />)
  await screen.findByText('已投递，执行未开始')
  expect(screen.queryByText('已投递，读取未开始')).toBeNull()
  view.rerender(<DeliveryHistory {...props} latestMessageId={records[1]!.messageId} />)
  await screen.findByText('需要重新登录视频号')
  expect(screen.getByText('WECHAT_LOGIN_REQUIRED')).toBeDefined()
  expect(screen.getByText('original-receipt')).toBeDefined()
  expect(screen.getByText(zh['delivery.loginNext'])).toBeDefined()
  expect(screen.queryByText(/在本计划的「规则」页/)).toBeNull()
  expect(screen.queryByText('本次未核实为目标视频号，请检查正在使用的账号。')).toBeNull()
  expect(screen.queryByText('已查阅')).toBeNull()
  view.rerender(<DeliveryHistory {...props} latestMessageId={records[2]!.messageId} />)
  await screen.findByText('WECHAT_ACCOUNT_MISMATCH')
  expect(screen.getByText('结果未核实')).toBeDefined()
  expect(screen.getByText('本次未核实为目标视频号，请检查正在使用的账号。')).toBeDefined()
  expect(screen.queryByText('需要重新登录视频号')).toBeNull()
  expect(screen.queryByText(zh['delivery.loginNext'])).toBeNull()
  expect(screen.queryByText(/在本计划的「规则」页/)).toBeNull()
  expect(screen.queryByText('已查阅')).toBeNull()
})

it('preserves the admission refusal and directs the next delivery to this plan’s lookup account', async () => {
  const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue({
    ok: true, value: { id, records: [{ ...records[0]!, outcome: { status: 'not_started',
      firstStage: 'admission', reason: 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND' } }], earlierRecordsUnavailable: false,
    earlierRecordsPruned: false, retention: { days: 30, records: 200 } },
  })
  render(<DeliveryHistory id={id} {...unlinked()} availableSessionIds={[sessionId]} latestMessageId={undefined}
    loadHistory={loadHistory} t={makeTranslate(zh)} />)
  await screen.findByText('SCHEDULE_PLATFORM_ACCOUNT_UNBOUND')
  const details = screen.getByText('SCHEDULE_PLATFORM_ACCOUNT_UNBOUND').closest('details')!
  fireEvent.click(details.querySelector('summary')!)
  expect(details.textContent).toContain('没有管理页读取回执')
  expect(details.textContent).toContain('在本计划的「规则」页选择「查阅账号」，点击「确认绑定」')
  expect(details.textContent).toContain('供后续投递使用')
  expect(details.textContent).not.toContain(zh['delivery.loginNext'])
  expect(details.textContent).not.toContain(zh['delivery.inspectNext'])
  expect(details.textContent).not.toContain('已查阅')
})

it.each([
  ['SCHEDULE_PLATFORM_READ_UNAVAILABLE', '缺少可用的独立业务查阅入口，本次没有读取平台'],
  ['SCHEDULE_TOOL_OUT_OF_SCOPE', '该工具或平台超出本次只读范围'],
])('refreshes the same open receipt on agent idle and explains the recorded rejection %s', async (reason, explanation) => {
  const history = { id, readOnlyLookup: true, earlierRecordsUnavailable: false, earlierRecordsPruned: false,
    retention: { days: 30, records: 200 } }
  const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>()
    .mockResolvedValueOnce({ ok: true, value: { ...history, records: [{ ...records[0]!, outcome: { status: 'delivered' } }] } })
    .mockResolvedValueOnce({ ok: true, value: { ...history, records: [{ ...records[0]!,
      outcome: { status: 'failed', firstStage: 'tool', reason, evidenceSeq: 42 } }] } })
  const props = { id, ...unlinked(), loadHistory, latestMessageId: records[0]!.messageId, t: makeTranslate(zh) }
  const view = render(<DeliveryHistory {...props} executionActive />)
  await screen.findByText('已投递，后续结果未记录')
  view.rerender(<DeliveryHistory {...props} executionActive={false} />)
  await screen.findByText(explanation)
  expect(screen.getByText(reason)).toBeDefined()
  expect(screen.queryByText('已查阅')).toBeNull()
  expect(loadHistory).toHaveBeenCalledTimes(2)
})

describe.each([en, zh])('saved delivery records', (dictionary) => {
  it('renders multiple saved instructions and exact times with escaped HTML and no legacy notice', async () => {
    const h = mount(dictionary)
    expect(screen.queryByText(dictionary['delivery.empty'])).toBeNull()
    expect(screen.getByRole('status', { name: dictionary['delivery.loading'] }).textContent).toBe('')
    await screen.findAllByRole('region', { name: dictionary['delivery.label'] })
    expect(h.loadHistory).toHaveBeenCalledExactlyOnceWith({ id, limit: 20, includeOutcomes: true })
    const regions = screen.getAllByRole('region', { name: dictionary['delivery.label'] })
    expect(regions).toHaveLength(20)
    for (const [index, region] of regions.entries()) {
      expect(region.querySelector<HTMLElement>(`.${css.savedPrompt}`)!.textContent).toBe(records[index]!.prompt)
      const times = region.querySelectorAll('time')
      expect(Array.from(times, time => time.dateTime)).toEqual([records[index]!.scheduledAt])
      expect(times[0]!.textContent).toBe(formatScheduleNextRun(records[index]!.scheduledAt, dictionary['time.locale']))
      expect(region.querySelector('img')).toBeNull()
      const open = within(region).getByRole('button')
      expect(open.textContent).toBe(dictionary['host.openDeliverySession'])
      expect(open.hasAttribute('disabled')).toBe(true)
      expect(region.textContent).not.toContain(records[index]!.messageId)
    }
    expect(screen.queryByText(dictionary['delivery.empty'])).toBeNull()
  })

  it('indents each saved instruction into the text column beside the clock glyph', async () => {
    mount()
    const region = (await screen.findAllByRole('region', { name: en['delivery.label'] }))[0]!
    const glyph = region.querySelector<SVGElement>(`.${css.deliveryGlyph}`)!
    expect(glyph.tagName.toLowerCase()).toBe('svg')
    expect(region.firstElementChild).toBe(glyph)
    // The instruction shares the text column with the timestamp instead of
    // starting at the row's far left under the glyph.
    const body = region.querySelector<HTMLElement>(`.${css.deliveryBody}`)!
    expect(body.previousElementSibling).toBe(glyph)
    expect(body.parentElement).toBe(region)
    const occurrence = body.querySelector<HTMLTimeElement>(`.${css.deliveryTime}`)!
    expect(occurrence.textContent).toBe(formatScheduleNextRun(records[0]!.scheduledAt, en['time.locale']))
    // The row's time is the locale-owned month name plus the clock field pair,
    // never the retired zero-padded `MM-DD` pair.
    expect(occurrence.textContent).toMatch(/^[A-Za-z]{3,}\s\d{1,2}[, ]/)
    expect(occurrence.textContent).toMatch(/\d{1,2}:\d{2}/)
    expect(occurrence.textContent).not.toMatch(/\d{2}-\d{2}/)
    const prompt = body.querySelector<HTMLElement>(`.${css.savedPrompt}`)!
    expect(prompt.textContent).toBe(records[0]!.prompt)
    expect(prompt.parentElement).toBe(body)
    const head = body.querySelector<HTMLElement>(`.${css.deliveryHead}`)!
    expect(occurrence.parentElement).toBe(head)
    expect(prompt.previousElementSibling).toBe(head)
    expect(follows(occurrence, prompt)).toBe(true)
    const stylesheet = readFileSync(resolvePath(import.meta.dirname, '../src/client/TaskManagerPage.module.css'), 'utf8')
    // The mock's `.history-row` plus `.automation-detail .history-row`: the
    // glyph column's 12px gap, the 14px/8px row box, and the 14px body step
    // the mock inherits from the page base. A timeline hairline between the
    // rows' glyphs replaces the retired per-row bottom separator.
    const rowRule = ruleBlock(stylesheet, 'delivery')
    expect(rowRule).toMatch(/gap:\s*12px;/)
    expect(rowRule).toMatch(/padding:\s*14px 8px;/)
    expect(rowRule).toMatch(/margin:\s*0 -8px;/)
    expect(rowRule).not.toMatch(/border-bottom/)
    expect(rowRule).toMatch(/position:\s*relative;/)
    expect(rowRule).toMatch(/font-size:\s*14px;/)
    expect(rowRule).toMatch(/line-height:\s*22px;/)
    // Timeline segments hang on the glyph centre, skip the edge beyond the
    // first and last glyphs, and stay 6px clear of each glyph.
    const segmentRule = ruleBlock(stylesheet, 'delivery::before,\n.delivery::after')
    expect(segmentRule).toMatch(/left:\s*15\.75px;/)
    expect(segmentRule).toMatch(/width:\s*0\.5px;/)
    expect(segmentRule).toMatch(/background:\s*var\(--dsw-alias-border-l3\);/)
    expect(ruleBlock(stylesheet, 'delivery:not\\(:first-of-type\\)::before')).toMatch(/height:\s*14px;/)
    expect(ruleBlock(stylesheet, 'delivery:not\\(:last-of-type\\)::after')).toMatch(/top:\s*42px;/)
    expect(ruleBlock(stylesheet, 'delivery:first-of-type:not\\(:last-of-type\\)::after')).toMatch(/top:\s*28px;/)
    // The mock's `.automation-detail .history-row > .icon`.
    const glyphRule = ruleBlock(stylesheet, 'deliveryGlyph')
    expect(glyphRule).toMatch(/margin-top:\s*6px;/)
    expect(glyphRule).toMatch(/color:\s*var\(--dsw-alias-label-tertiary\);/)
    // The mock's `.delivery-record-title`: the compact occurrence time.
    const occurrenceRule = ruleBlock(stylesheet, 'deliveryTime')
    expect(occurrenceRule).toMatch(/font-size:\s*14px;/)
    expect(occurrenceRule).toMatch(/line-height:\s*22px;/)
    expect(occurrenceRule).toMatch(/font-weight:\s*500;/)
    expect(occurrenceRule).toMatch(/color:\s*var\(--dsw-alias-label-primary\);/)
    // The mock's `.delivery-record .history-caption`: the saved instruction.
    const instructionRule = ruleBlock(stylesheet, 'savedPrompt')
    expect(instructionRule).toMatch(/margin:\s*6px 0 0;/)
    expect(instructionRule).toMatch(/font-size:\s*13px;/)
    expect(instructionRule).toMatch(/line-height:\s*22px;/)
    expect(instructionRule).toMatch(/color:\s*var\(--dsw-alias-label-tertiary\);/)
    expect(instructionRule).toMatch(/white-space:\s*pre-wrap;/)
    expect(instructionRule).toMatch(/overflow-wrap:\s*anywhere;/)
    // A collapsed instruction shows two lines; the expanded state lifts the clamp.
    expect(instructionRule).toMatch(/display:\s*-webkit-box;/)
    expect(instructionRule).toMatch(/-webkit-box-orient:\s*vertical;/)
    expect(instructionRule).toMatch(/-webkit-line-clamp:\s*2;/)
    expect(instructionRule).toMatch(/[;\s]line-clamp:\s*2;/)
    expect(instructionRule).toMatch(/overflow:\s*hidden;/)
    const expandedRule = ruleBlock(stylesheet, 'savedPrompt\\[data-expanded\\]')
    expect(expandedRule).toMatch(/display:\s*block;/)
    expect(expandedRule).toMatch(/-webkit-line-clamp:\s*none;/)
    expect(expandedRule).toMatch(/[;\s]line-clamp:\s*none;/)
    // The toggle's negative margin cancels its inline padding, so its label
    // starts at the instruction's left edge.
    const toggleRule = ruleBlock(stylesheet, 'savedPromptToggle')
    expect(toggleRule).toMatch(/margin:\s*2px 0 0 -6px;/)
    expect(toggleRule).toMatch(/padding:\s*1px 6px;/)
  })

  it('clamps each overflowing saved instruction behind its own expand toggle', async () => {
    // Two 22px lines are visible of a six-line instruction.
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(44)
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(132)
    try {
      mount(dictionary)
      const [first, second] = await screen.findAllByRole('region', { name: dictionary['delivery.label'] })
      const prompt = first!.querySelector<HTMLElement>(`.${css.savedPrompt}`)!
      const toggle = within(first!).getByRole('button', { name: dictionary['delivery.expand'] })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(toggle.getAttribute('aria-controls')).toBe(prompt.id)
      expect(prompt.hasAttribute('data-expanded')).toBe(false)
      expect(prompt.textContent).toBe(records[0]!.prompt)
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(toggle.textContent).toBe(dictionary['delivery.collapse'])
      expect(prompt.hasAttribute('data-expanded')).toBe(true)
      const other = within(second!).getByRole('button', { name: dictionary['delivery.expand'] })
      expect(other.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(toggle.textContent).toBe(dictionary['delivery.expand'])
      expect(prompt.hasAttribute('data-expanded')).toBe(false)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('reads legacy unavailability without inventing a prompt or a notice', async () => {
    const pending = Promise.withResolvers<Result>()
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>(() => pending.promise)
    render(<DeliveryHistory
      id={id} {...unlinked()} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(dictionary)}
    />)
    const { prompt: _prompt, ...receipt } = records[0]!
    await resolve(pending, { ok: true, value: {
      id, records: [receipt], earlierRecordsUnavailable: true,
      earlierRecordsPruned: false, retention: { days: 30, records: 200 },
    } })
    const region = screen.getByRole('region', { name: dictionary['delivery.label'] })
    expect(region.querySelector(`.${css.savedPrompt}`)).toBeNull()
    expect(region.querySelectorAll('p')).toHaveLength(0)
    expect(occurrences(dictionary)).toEqual([receipt.scheduledAt])
    expect(screen.queryByRole('button', { name: dictionary['delivery.loadMore'] })).toBeNull()
    expect(screen.queryByText(dictionary['delivery.pruned'])).toBeNull()
  })

  it('shows confirmed pruning after the last saved page and toggles the configured retention rules', async () => {
    const first = result()
    const last = result(20, 45)
    if (!first.ok || !last.ok || 'code' in first.value || 'code' in last.value) throw new Error('Expected saved pages')
    const policy = { earlierRecordsPruned: true, retention: { days: 7, records: 25 } }
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>()
      .mockResolvedValueOnce({ ok: true, value: { ...first.value, ...policy } })
      .mockResolvedValueOnce(transportFailure)
      .mockResolvedValueOnce({ ok: true, value: { ...last.value, ...policy } })
    render(<DeliveryHistory
      id={id} {...unlinked()} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(dictionary)}
    />)
    await screen.findByRole('button', { name: dictionary['delivery.loadMore'] })
    expect(screen.queryByText(dictionary['delivery.pruned'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: dictionary['delivery.loadMore'] }))
    await screen.findByRole('alert')
    expect(screen.queryByText(dictionary['delivery.pruned'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: dictionary['delivery.retry'] }))
    await screen.findByText(dictionary['delivery.pruned'])
    const info = screen.getByRole('button', { name: dictionary['delivery.retention'] })
    expect(info.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(info)
    const bounds = dictionary['delivery.retentionBounds'].replace('{days}', '7').replace('{records}', '25')
    expect(screen.getByText(bounds)).toBeDefined()
    expect(info.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(info)
    expect(screen.queryByText(bounds)).toBeNull()
    expect(info.getAttribute('aria-expanded')).toBe('false')
  })

  it.each([false, true])('keeps empty history free of pruning notices with pruned=%s', async (earlierRecordsPruned) => {
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue({
      ok: true, value: { id, records: [], earlierRecordsUnavailable: true, earlierRecordsPruned, retention: { days: 30, records: 200 } },
    })
    render(<DeliveryHistory
      id={id} {...unlinked()} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(dictionary)}
    />)
    await screen.findByText(dictionary['delivery.empty'])
    expect(screen.queryByText(dictionary['delivery.pruned'])).toBeNull()
  })

  it.each(['remote', 'throw', 'reject', 'missing', 'cursor'] as const)('never treats %s failure as empty and retries the first page', async (mode) => {
    const pending = Promise.withResolvers<Result>()
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>(() => pending.promise)
    if (mode === 'throw') loadHistory.mockImplementationOnce(() => { throw new Error('Private thrown detail') })
    render(<DeliveryHistory
      id={id} {...unlinked()} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(dictionary)}
    />)
    if (mode === 'reject') await reject(pending)
    else if (mode !== 'throw') await resolve(pending, mode === 'remote' ? transportFailure : failure(mode === 'missing' ? 'schedule_not_found' : 'delivery_cursor_not_found'))
    const key = mode === 'missing' ? 'delivery.notFound' : mode === 'cursor' ? 'delivery.cursorError' : 'delivery.error'
    // Nothing was loaded, so the staleness caveat about shown records is absent.
    expect(screen.getByRole('alert').textContent).toBe(dictionary[key])
    expect(screen.queryByText(dictionary['delivery.empty'])).toBeNull()
    expect(document.body.textContent).not.toContain('Private')
    loadHistory.mockResolvedValueOnce({ ok: true, value: {
      id, records: [], earlierRecordsUnavailable: false,
      earlierRecordsPruned: false, retention: { days: 30, records: 200 },
    } })
    fireEvent.click(screen.getByRole('button', { name: dictionary[mode === 'cursor' ? 'delivery.refresh' : 'delivery.retry'] }))
    await screen.findByText(dictionary['delivery.empty'])
    expect(loadHistory).toHaveBeenLastCalledWith({ id, limit: 20, includeOutcomes: true })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens the Session that accepted each saved delivery once that Session is available', async () => {
    const other = 'other-session' as SessionId
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue({ ok: true, value: {
      id, records: [records[0]!, { ...records[1]!, targetSessionId: other }], earlierRecordsUnavailable: false,
      earlierRecordsPruned: false, retention: { days: 30, records: 200 },
    } })
    const onOpenSession = vi.fn<(session: SessionId) => void>()
    render(<DeliveryHistory
      id={id} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(dictionary)} onOpenSession={onOpenSession}
      sessionTitles={{ [sessionId]: 'Report conversation' }} availableSessionIds={[sessionId]}
    />)
    const [titled, untitled] = await screen.findAllByRole('region', { name: dictionary['delivery.label'] })
    fireEvent.click(within(titled!).getByRole('button', { name: 'Report conversation' }))
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(sessionId)
    const fallback = within(untitled!).getByRole('button', { name: dictionary['host.openDeliverySession'] })
    expect(fallback.hasAttribute('disabled')).toBe(true)
    fireEvent.click(fallback)
    expect(onOpenSession).toHaveBeenCalledTimes(1)
  })

  it('renders each saved occurrence in the task zone rather than the browser zone', async () => {
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue(result())
    render(<DeliveryHistory
      id={id} {...unlinked()} latestMessageId={records[0]!.messageId}
      timeZone={TASK_ZONE} loadHistory={loadHistory} t={makeTranslate(dictionary)}
    />)
    const region = (await screen.findAllByRole('region', { name: dictionary['delivery.label'] }))[0]!
    const occurrence = region.querySelector<HTMLTimeElement>(`.${css.deliveryTime}`)!
    // Precondition: the two zones hold different offsets at this instant, so the
    // task-zone render cannot coincide with the browser-zone render.
    expect(zoneOffsetMinutes(TASK_ZONE, SAMPLED_INSTANT))
      .not.toBe(zoneOffsetMinutes(RUNNER_ZONE, SAMPLED_INSTANT))
    const taskZone = formatScheduleNextRun(SAMPLED_INSTANT, dictionary['time.locale'], TASK_ZONE)
    expect(occurrence.textContent).toBe(taskZone)
    // The runner's own zone formats this instant differently.
    expect(taskZone).not.toBe(formatScheduleNextRun(SAMPLED_INSTANT, dictionary['time.locale']))
  })
})

it('picks a task zone by the offset it holds at the sampled instant', () => {
  // Two zones that keep one offset year round: naming a "different" zone proves
  // nothing about the wall clock, which is why the fixture compares offsets.
  expect(zoneOffsetMinutes('Asia/Shanghai', SAMPLED_INSTANT))
    .toBe(zoneOffsetMinutes('Asia/Taipei', SAMPLED_INSTANT))
  expect(zoneOffsetMinutes('America/New_York', SAMPLED_INSTANT))
    .toBe(zoneOffsetMinutes('America/Toronto', SAMPLED_INSTANT))

  // A runner holding Asia/Shanghai's offset gets a zone that differs at this
  // instant, and never the same-offset Asia/Taipei that a name check would admit.
  const chosen = zoneDifferingFrom(SAMPLED_INSTANT, 'Asia/Shanghai')
  expect(zoneOffsetMinutes(chosen, SAMPLED_INSTANT))
    .not.toBe(zoneOffsetMinutes('Asia/Shanghai', SAMPLED_INSTANT))
  expect(chosen).not.toBe('Asia/Taipei')
})

it('keeps the Rules and the Delivery records views on one type scale', () => {
  const stylesheet = readFileSync(resolvePath(import.meta.dirname, '../src/client/TaskManagerPage.module.css'), 'utf8')
  const declared = (selector: string, property: string): string => declaration(stylesheet, selector, property)
  // The body step: the rules view's row label and value, the editor's field labels
  // with the run-time heading, and the records view's occurrence time and record
  // row all state the mock's 14px.
  expect(declared('ruleValue', 'font-size')).toBe('14px')
  expect(declared('ruleLabel', 'font-size')).toBe('14px')
  expect(declared('editorField', 'font-size')).toBe('14px')
  expect(declared('editorField > h3', 'font')).toBe('inherit')
  expect(declared('deliveryTime', 'font-size')).toBe('14px')
  expect(declared('delivery', 'font-size')).toBe('14px')
  // The secondary step: 13px in the records view's saved instruction.
  expect(declared('savedPrompt', 'font-size')).toBe('13px')
  // Both views read their primary rows in one ink; the saved instruction is tertiary.
  expect(declared('ruleValue', 'color')).toBe(declared('deliveryTime', 'color'))
  expect(declared('ruleLabel', 'color')).toBe(declared('ruleValue', 'color'))
  expect(declared('savedPrompt', 'color')).toBe('var(--dsw-alias-label-tertiary)')
})

it('offers the instruction toggle only while the collapsed instruction overflows at the current width', async () => {
  class FakeResizeObserver implements ResizeObserver {
    static readonly made: FakeResizeObserver[] = []
    readonly observe = vi.fn()
    readonly unobserve = vi.fn()
    readonly disconnect = vi.fn()
    constructor(private readonly callback: ResizeObserverCallback) {
      FakeResizeObserver.made.push(this)
    }

    fire(): void {
      this.callback([], this)
    }
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  let lines = 2
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(44)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => lines * 22)
  try {
    const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue(result(0, 1))
    const view = render(<DeliveryHistory
      id={id} {...unlinked()} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(en)}
    />)
    const region = await screen.findByRole('region', { name: en['delivery.label'] })
    const prompt = region.querySelector<HTMLElement>(`.${css.savedPrompt}`)!
    const buttons = (): (string | null)[] => within(region).getAllByRole('button').map(button => button.textContent)
    expect(buttons()).toEqual([en['host.openDeliverySession']])
    const collapsed = FakeResizeObserver.made.at(-1)!
    expect(collapsed.observe).toHaveBeenCalledWith(prompt)
    // A narrower panel wraps the instruction onto a third line.
    lines = 3
    act(() => { collapsed.fire() })
    fireEvent.click(within(region).getByRole('button', { name: en['delivery.expand'] }))
    // The expanded instruction is not measured; its toggle stays until collapsed.
    expect(collapsed.disconnect).toHaveBeenCalledTimes(1)
    lines = 2
    fireEvent.click(within(region).getByRole('button', { name: en['delivery.collapse'] }))
    expect(buttons()).toEqual([en['host.openDeliverySession']])
    const remeasured = FakeResizeObserver.made.at(-1)!
    expect(remeasured).not.toBe(collapsed)
    view.unmount()
    expect(remeasured.disconnect).toHaveBeenCalledTimes(1)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it('appends real-sized pages stably without duplicate IDs and contains overlapping older-page requests', async () => {
  const h = mount()
  await screen.findByText(formatScheduleNextRun(records[0]!.scheduledAt, en['time.locale']))
  const pending = Promise.withResolvers<Result>()
  h.loadHistory.mockReturnValueOnce(pending.promise)
  const more = screen.getByRole('button', { name: en['delivery.loadMore'] })
  act(() => { more.click(); more.click() })
  expect(h.loadHistory).toHaveBeenCalledTimes(2)
  expect(h.loadHistory).toHaveBeenLastCalledWith({ id, limit: 20, includeOutcomes: true, before: records[19]!.messageId })
  expect(more.hasAttribute('disabled')).toBe(true)
  const overlapping = result(19, 39)
  await resolve(pending, overlapping)
  expect(occurrences()).toEqual(records.slice(0, 39).map(record => record.scheduledAt))
  h.loadHistory.mockResolvedValueOnce(result(39, 45))
  fireEvent.click(screen.getByRole('button', { name: en['delivery.loadMore'] }))
  await screen.findByText(formatScheduleNextRun(records[44]!.scheduledAt, en['time.locale']))
  expect(occurrences()).toEqual(records.map(record => record.scheduledAt))
  expect(screen.queryByRole('button', { name: en['delivery.loadMore'] })).toBeNull()
})

it.each(['remote', 'reject', 'cursor', 'missing'] as const)('preserves records on an older-page %s failure with the correct retry cursor', async (mode) => {
  const h = mount()
  await screen.findByText(formatScheduleNextRun(records[0]!.scheduledAt, en['time.locale']))
  const pending = Promise.withResolvers<Result>()
  h.loadHistory.mockReturnValueOnce(pending.promise)
  fireEvent.click(screen.getByRole('button', { name: en['delivery.loadMore'] }))
  if (mode === 'reject') await reject(pending)
  else await resolve(pending, mode === 'remote' ? transportFailure : failure(mode === 'cursor' ? 'delivery_cursor_not_found' : 'schedule_not_found'))
  expect(occurrences()).toEqual(records.slice(0, 20).map(record => record.scheduledAt))
  expect(screen.getByRole('alert').textContent).toBe(en[mode === 'cursor' ? 'delivery.cursorError' : mode === 'missing' ? 'delivery.notFound' : 'delivery.error'])
  expect(screen.queryByText(en['delivery.empty'])).toBeNull()
  h.loadHistory.mockResolvedValueOnce(mode === 'remote' || mode === 'reject' ? result(20, 40) : result(0, 20))
  fireEvent.click(screen.getByRole('button', { name: en[mode === 'cursor' ? 'delivery.refresh' : 'delivery.retry'] }))
  await act(async () => { await h.loadHistory.mock.results[2]!.value })
  expect(h.loadHistory).toHaveBeenLastCalledWith({ id, limit: 20, includeOutcomes: true, ...(mode === 'remote' || mode === 'reject' ? { before: records[19]!.messageId } : {}) })
  expect(occurrences()).toHaveLength(mode === 'remote' || mode === 'reject' ? 40 : 20)
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['success', 'rejection'] as const)('refreshes the newest page while ignoring an older-page late %s', async (outcome) => {
  const h = mount()
  await screen.findByText(formatScheduleNextRun(records[0]!.scheduledAt, en['time.locale']))
  const older = Promise.withResolvers<Result>()
  const newest = Promise.withResolvers<Result>()
  h.loadHistory.mockReturnValueOnce(older.promise).mockReturnValueOnce(newest.promise)
  fireEvent.click(screen.getByRole('button', { name: en['delivery.loadMore'] }))
  h.view.rerender(<DeliveryHistory {...h.props} latestMessageId={'new-receipt' as ScheduleDeliveryRecord['messageId']} />)
  expect(h.loadHistory).toHaveBeenCalledTimes(3)
  expect(h.loadHistory).toHaveBeenLastCalledWith({ id, limit: 20, includeOutcomes: true })
  if (outcome === 'success') await resolve(older, result(20, 40))
  else await reject(older)
  expect(occurrences()).toHaveLength(20)
  // A refresh over records already on screen shows no spinner; the container
  // only marks itself busy until the newest page answers.
  expect(screen.queryByRole('status')).toBeNull()
  expect(document.querySelector('[aria-busy="true"]')).not.toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  await resolve(newest, result(40, 45))
  expect(occurrences()).toEqual(records.slice(40).map(record => record.scheduledAt))
})

it('preserves loaded records on failed receipt refresh and retries newest rather than the old cursor', async () => {
  const h = mount()
  await screen.findByText(formatScheduleNextRun(records[0]!.scheduledAt, en['time.locale']))
  h.loadHistory.mockResolvedValueOnce(transportFailure)
  h.view.rerender(<DeliveryHistory {...h.props} latestMessageId={'new-receipt' as ScheduleDeliveryRecord['messageId']} />)
  await screen.findByRole('alert')
  expect(occurrences()).toHaveLength(20)
  h.loadHistory.mockResolvedValueOnce(result(40, 45))
  fireEvent.click(screen.getByRole('button', { name: en['delivery.retry'] }))
  await screen.findByText(formatScheduleNextRun(records[44]!.scheduledAt, en['time.locale']))
  expect(h.loadHistory).toHaveBeenLastCalledWith({ id, limit: 20, includeOutcomes: true })
  expect(occurrences()).toHaveLength(5)
})

it.each(['success', 'rejection'] as const)('ignores a late %s after view unmount', async (outcome) => {
  const pending = Promise.withResolvers<Result>()
  const loadHistory = vi.fn<DeliveryHistoryInjected['loadHistory']>(() => pending.promise)
  const view = render(<DeliveryHistory
    id={id} {...unlinked()} latestMessageId={undefined} loadHistory={loadHistory} t={makeTranslate(en)}
  />)
  view.unmount()
  if (outcome === 'success') await resolve(pending, result())
  else await reject(pending)
  expect(document.body.textContent).toBe('')
})


it('shows the saved publication facts for this occurrence when its details are expanded', async () => {
  const at='2026-10-29T07:00:00.000Z', later='2026-10-29T07:10:00.000Z', intent='a'.repeat(64)
  const historical:ScheduleDeliveryRecord={ ...records[0]!,outcome:{ status:'unknown',publication:{ workId:'work-5923',version:2,platforms:[{
    platform:'kuaishou',intentId:intent,submissionState:'SUBMITTED',publicVerification:'UNKNOWN',lastPublicEvidence:{ at,evidenceId:'receipt-T1' },
    lastObservedAt:later,reason:'ORIGINAL_ROW_NOT_VERIFIED' }] } } }
  const loadHistory=vi.fn<DeliveryHistoryInjected['loadHistory']>().mockResolvedValue({ ok:true,value:{ id,records:[historical,records[1]!],
    earlierRecordsUnavailable:false,earlierRecordsPruned:false,retention:{ days:30,records:200 } } })
  render(<DeliveryHistory id={id} {...unlinked()} latestMessageId={historical.messageId} loadHistory={loadHistory} t={makeTranslate(zh)} />)
  const [current,old]=await screen.findAllByRole('region',{ name:zh['delivery.label'] })
  const details=current!.querySelector('details')!
  fireEvent.click(details.querySelector('summary')!)
  expect(details.open).toBe(true)
  for(const label of ['work-5923','V2','快手','已提交','待核实','receipt-T1',intent,'ORIGINAL_ROW_NOT_VERIFIED'])
    expect(details.textContent).toContain(label)
  for(const when of [at,later])expect(details.querySelector('time[datetime="'+when+'"]')).not.toBeNull()
  expect(old!.textContent).not.toContain(intent)
  expect(loadHistory).toHaveBeenCalledTimes(1)
})
