// @vitest-environment jsdom
/** Original seq0–8: a terminal early failure must close analysis instead of breaking the event feed. */
import { archivedSessionEvent } from '../../../../tests/migration/helpers/archived-session-event.ts'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore } from '@deepseek-ai/dsh-client-store'
import { Context, Service } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { StaticRemoteAccess } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applySchedule, inject as scheduleInject } from '../../ui-schedule/src/client/index.ts'
import { SCHEDULE_TASK_ID } from '../../ui-schedule/src/client/definition.ts'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import {
  ConversationNodeAssembler as RuntimeConversationNodeAssembler,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  ConversationNodeDefinition, ConversationTimelineSnapshot, ConversationViewDefinition, ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { turnErrorDefinition } from '../src/client/conversation-nodes/turn-error.ts'
import { turnTailDefinition } from '../src/client/conversation-nodes/turn-tail.ts'
import { TurnErrorNodeView } from '../src/client/chat/MessageItem.tsx'
import { assistantDefinition } from '../src/client/conversation-nodes/assistant.ts'
import type { ClosingReplyProjection } from '../src/client/contract/slots.ts'
import { nextTurnInboxDefinition } from '../src/client/conversation-nodes/inbox.ts'
import { chatViewDefinition } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import type { ChatSnapshot } from '../src/client/contract/snapshot.ts'
import { registerChatNodeRenderers } from '../src/client/chat/register-node-renderers.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { derivePresentationPolicy } from '../src/client/presentation-policy.ts'
import { ClientAssistantStream } from '../../../api/session-controller/src/client/sessions/assistant-stream.ts'
import { expandAssistantStream, type AssistantStreamRecord } from '@deepseek-ai/dsh-llm/assistant-stream'
import { LlmAttemptId } from '@deepseek-ai/dsh-llm/brand'
import { projectScheduleOutcomes } from '../../../schedule/schedule/src/delivery-outcomes.ts'
import type { ScheduleDeliveryHistoryRequest, ScheduleDeliveryRecord, ScheduleId } from '../../../schedule/schedule/src/types.ts'
import plainAdmission from '../../../../tests/migration/fixtures/scheduled-channels-plain-read-admission.json' with { type: 'json' }
import noon from '../../../../tests/migration/fixtures/scheduled-channels-noon-20261201.json' with { type: 'json' }

interface BrowserModuleDefinition {
  factory(require: (id: string) => unknown): {
    inject: string[]
    readonly apply: (context: unknown) => void
    runReportUi: {
      runReportDefinition: ConversationNodeDefinition
      RunReportCard: React.ComponentType<{ report: Record<string, unknown> }>
    }
  }
}

function loadDeliveryClient() {
  const source = readFileSync(resolve(import.meta.dirname, '../../../../app/input/packages/dsh-delivery-results/lib/client.js'), 'utf8')
  let definition: BrowserModuleDefinition | undefined
  runInNewContext(source, {
    ...globalThis,
    Date,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    structuredClone: globalThis.structuredClone,
    crypto: globalThis.crypto,
    performance: globalThis.performance,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    console: globalThis.console,
    window: { __ModuleLoader__: { load(value: BrowserModuleDefinition) { definition = value } } },
  })
  if (definition === undefined) throw new Error('delivery browser module was not registered')
  const module = definition.factory((id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return { Fragment, jsx, jsxs }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected delivery browser dependency: ${id}`)
  })
  return module
}

function loadRunReportUi() { return loadDeliveryClient().runReportUi }

class TestEventDefinitions {
  constructor(readonly definitions: readonly ConversationNodeDefinition[]) {}
  entries(): readonly ConversationNodeDefinition[] { return this.definitions }
  fallbackEntry(): ConversationNodeDefinition | undefined { return undefined }
}

class TestViewDefinitions {
  constructor(readonly definitions: readonly ConversationViewDefinition[]) {}
  entries(): readonly ConversationViewDefinition[] { return this.definitions }
}

class ConversationNodeAssembler extends RuntimeConversationNodeAssembler {
  constructor(events: TestEventDefinitions, views: TestViewDefinitions) {
    super(events, views)
    for (const view of views.entries()) this.activateTarget(view.target)
  }
}

interface ViewSnapshot {
  readonly nodes: readonly ConversationViewNode[]
  readonly timeline: ConversationTimelineSnapshot
}

function chatView(): ConversationViewDefinition<ConversationViewNode, ViewSnapshot | null> {
  let current: ViewSnapshot | null = null
  return {
    target: 'chat',
    create: () => ({
      empty: current,
      replace: ({ nodes, timeline }) => {
        current = { nodes, timeline }
        return current
      },
      apply: ({ upserts, timeline }) => {
        const nodes = new Map((current?.nodes ?? []).map(node => [node.key, node]))
        for (const node of upserts) nodes.set(node.key, node)
        current = { nodes: [...nodes.values()], timeline }
        return current
      },
    }),
  }
}

function at(seq: number, type: string, data: unknown): SessionEvent {
  return { seq: SessionSeq(seq), time: 1_700_000_000_000 + seq, type, data } as SessionEvent
}

function input(event: SessionEvent): SessionEventLikeEntry {
  return { type: 'event', event }
}

const original = [
  at(0, 'permission/preset', { preset: 'workspace-write' }),
  at(1, 'sandbox/mode', { mode: 'workspace-write' }),
  at(2, 'approval/policy', { policy: 'ask' }),
  at(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [] }),
  at(4, 'turn/start', { turn: 1 }),
  at(5, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
  at(6, 'step/start', { turn: 1, step: 1 }),
  at(7, 'step/end', { turn: 1, step: 1 }),
  at(8, 'turn/end', { turn: 1, reason: { kind: 'error', error: {
    message: 'unknown prompt variable "{{cwd}}" in section "deployment:persona-prefix"; registered variables: provider, model', code: 'UNKNOWN',
  } } }),
]

function readSnapshot(assembler: ConversationNodeAssembler): ViewSnapshot {
  const snapshot = assembler.snapshot('chat') as ViewSnapshot | null
  if (snapshot === null) throw new Error('chat snapshot is not materialized')
  return snapshot
}

function visibility(node: ConversationViewNode | undefined): string | undefined {
  return node && 'visibility' in node && typeof node.visibility === 'string' ? node.visibility : undefined
}

describe('run-report terminal event recovery', () => {
  afterEach(cleanup)

  it('distinguishes a stop request from confirmed completion and retains submitted job costs', () => {
    const { RunReportCard } = loadRunReportUi()
    const report = {
      runId: 'r1', state: 'STOPPING', startedAt: '2026-11-21T07:00:00.000Z',
      request: { sentence: '停止', plan: [] }, steps: [],
      cost: { jobs: [{ jobId: 'original', status: 'SUBMITTED' }], total: { jobs: 1, openJobs: 1 } },
    }
    const { rerender } = render(<RunReportCard report={report} />)
    expect(screen.getByRole('heading', { name: '运行报告 · 已请求停止' })).toBeTruthy()
    expect(screen.getByText(/已请求停止；已提交的生成任务无法撤回/)).toBeTruthy()
    expect(screen.getByText(/1 项结果待核对/)).toBeTruthy()
    rerender(<RunReportCard report={{ ...report, state: 'STOPPED' }} />)
    expect(screen.getByRole('heading', { name: '运行报告 · 已停止' })).toBeTruthy()
    expect(screen.getByText(/已停止；已提交的生成任务无法撤回/)).toBeTruthy()
  })

  it('shows the archived operation, recorded wait and latest saved step without starting an action', () => {
    const { RunReportCard } = loadRunReportUi()
    const activity = { stage: 'render', callId: 'render-2', operationId: 'original', phase: 'VERIFYING_OUTPUT',
      waitCode: 'RENDER_COMMIT_UNKNOWN', checkpoint: { stage:'selection-image',callId:'selection-1',at:'2026-12-01T12:00:00.600Z' } }
    const step = { stepId:'edit',kind:'edit',title:'剪辑',state:'RUNNING',autoRetries:0,results:[],paidJobIds:[],reason:null,activity }
    const report = { runId:'r1',state:'RUNNING',startedAt:'2026-12-01T12:00:00.000Z',request:{ sentence:'剪辑',plan:[] },
      cost:{ jobs:[],total:{ jobs:0,openJobs:0 } },steps:[step] }
    const { rerender } = render(<RunReportCard report={report} />)
    expect(screen.getByText('原操作号：original')).toBeTruthy()
    expect(screen.getByText(/等待原因：.*RENDER_COMMIT_UNKNOWN/u)).toBeTruthy()
    expect(screen.getByText(/原操作最近保存的步骤：selection-image · selection-1/u)).toBeTruthy()
    rerender(<RunReportCard report={{ ...report,steps:[{ ...step,activity:{ ...activity,phase:null,waitCode:null } }] }} />)
    expect(screen.getByText('等待原因：未记录')).toBeTruthy()
    expect(screen.getByText('运行报告 · 进行中')).toBeTruthy()
  })

  it('closes the original turn, hides the same report node, and renders the failure after follow and reconnect', () => {
    const assembler = new ConversationNodeAssembler(
      new TestEventDefinitions([turnErrorDefinition, turnTailDefinition, loadRunReportUi().runReportDefinition]),
      new TestViewDefinitions([chatView()]),
    )
    assembler.replaceWindow(original.slice(0, 8).map(input), false)
    assembler.flush()
    expect(assembler.openTurn()).toBe(1)
    expect(visibility(readSnapshot(assembler).nodes.find(node => node.kind === 'run-report-live'))).toBe('visible')

    assembler.append(input(original[8]!))
    expect(() => assembler.flush()).not.toThrow()
    let snapshot = readSnapshot(assembler)
    expect(assembler.openTurn()).toBeUndefined()
    expect(snapshot.timeline.turns.get(1)?.status).toBe('closed')
    expect(visibility(snapshot.nodes.find(node => node.kind === 'run-report-live'))).toBe('hidden')
    const error = snapshot.nodes.find(node => node.kind === 'turn-error')
    expect(visibility(error)).toBe('visible')
    expect(error?.data).toMatchObject({ turn: 1, code: 'UNKNOWN' })
    expect(String((error?.data as { message?: string } | undefined)?.message)).toContain('unknown prompt variable "{{cwd}}"')

    render(<TurnErrorNodeView {...({ node: error, t: (key: string) => key } as React.ComponentProps<typeof TurnErrorNodeView>)} />)
    expect(screen.getByText('message.turnError')).toBeTruthy()
    expect(screen.getByText(/unknown prompt variable "\{\{cwd\}\}"/)).toBeTruthy()
    cleanup()

    assembler.replaceWindow(original.map(input), false)
    expect(() => assembler.flush()).not.toThrow()
    snapshot = readSnapshot(assembler)
    expect(assembler.openTurn()).toBeUndefined()
    expect(snapshot.timeline.turns.get(1)?.status).toBe('closed')
    expect(visibility(snapshot.nodes.find(node => node.kind === 'run-report-live'))).toBe('hidden')
    expect(snapshot.nodes.some(node => node.kind === 'turn-error' && visibility(node) === 'visible')).toBe(true)
  })
})

function noonClient(sample?: typeof plainAdmission) {
  const events = (sample?.events ?? noon.events).map(archivedSessionEvent)
  const sessionId = sample?.sessionId ?? noon.sessionId
  const entries = events.map(input)
  const lookup = sample ? { id: sample.catalog.id, record: sample.record, catalog: sample.catalog } : noon.plans.lookup
  const records = projectScheduleOutcomes(lookup.id as ScheduleId, [lookup.record as ScheduleDeliveryRecord], events)

  const page = {
    ok: true,
    value: { id: lookup.id, records, earlierRecordsPruned: false, earlierRecordsUnavailable: false, retention: { days: 30, records: 200 } },
  }
  const history = vi.fn(async (_request: { id: string }) => page)
  const view = vi.fn(async () => ({ ok: true, value: lookup.catalog }))
  const feed = createSnapshotStore({ entries })
  const access = createSnapshotStore({ allowed: true, ownerKey: 'original-owner', generation: 1 })
  const providers = new Map<string, unknown>()
  const slots = new Map<string, { Component: React.ElementType; inject?: (sid: string) => object }>()
  const changes = createSnapshotStore(0)
  const context = {
    uiConversation: { events: { register() {} } }, uiWorkspace: { directoryAccess: access },
    sessions: { binding: (sid: string) => sid === sessionId ? { eventSource: feed } : undefined },
    remote: {
      schedule: { history, view },
      $on: (_name: string, listener: (event?: unknown) => void) => changes.subscribe(listener),
    }, effect() {},
    provide: (key: string, value: unknown) => providers.set(key, value),
    get: (key: string) => providers.get(key),
    slots: { inject: (_slot: string, add: () => void) => { add() }, register: (def: {
      name: string
      key?: string
      inject?: (sid: string) => object
    }, Component: React.ElementType) => {
      if (def.name === 'conversation.chat.node' && def.key) slots.set(def.key, { Component, ...(def.inject ? { inject: def.inject } : {}) })
    } },
  }
  loadDeliveryClient().apply(context)
  const renderer = new Context()
  renderer.provide('slots', { ...context.slots, registerFactory: () => () => {} })
  renderer.provide('chatReplyProjection', providers.get('chatReplyProjection'))
  renderer.provide('sessions', context.sessions)
  onTestFinished(() => renderer.fiber.dispose())
  registerChatNodeRenderers(renderer,
    createSnapshotStore('compact'), derivePresentationPolicy(createSnapshotStore('compact'), createSnapshotStore('completion'), createSnapshotStore('all')))
  return { entries, lookup, page, history, view, feed, access, changes, slots, remote: context.remote, projection: providers.get('chatReplyProjection') as ClosingReplyProjection }
}

it('delivers report invalidations only to the current member and the originating conversation card', () => {
  const { slots, remote, access } = noonClient()
  let receive: (event?: unknown) => void = () => { throw new Error('report listener was not registered') }
  vi.spyOn(remote, '$on').mockImplementation((event, callback) => {
    expect(event).toBe('runReport/updated')
    receive = callback
    return () => {}
  })
  type ReportBinding = {
    getRunReports(sessionId: string, owner: ReturnType<typeof access.getSnapshot>): {
      subscribe(listener: (notice: unknown) => void): () => void
    }
  }
  const props = slots.get('run-report-live')?.inject?.(noon.sessionId) as ReportBinding | undefined
  expect(props).toBeDefined()
  const seen = vi.fn()
  const off = props!.getRunReports(noon.sessionId, access.getSnapshot()).subscribe(seen)
  const notice = { sessionId: noon.sessionId, runId: 'run-a', revision: 2 }
  receive({ ...notice, sessionId: 'other-session' })
  receive(notice)
  access.set({ allowed: true, ownerKey: 'second-member', generation: 2 })
  receive(notice)
  access.set({ allowed: true, ownerKey: 'original-owner', generation: 3 })
  receive(notice)
  expect(seen.mock.calls).toEqual([[notice]])
  off()
})

function noonNodes(snapshot: ChatSnapshot, slots: ReturnType<typeof noonClient>['slots']) {
  const nodes = snapshot.locations.getTurn(79).map(key => snapshot.nodes.get(key))
  const answer = snapshot.locations.getStep(79, 2).map(key => snapshot.nodes.get(key)).find(node => node?.kind === 'assistant-step')
  const tail = nodes.find(n => n?.kind === 'turn-tail')
  expect(answer).toBeDefined()
  const rows = (tail ? [answer!, tail] : [answer!]).map((node) => {
    const slot = slots.get(node.kind)!
    const { Component } = slot
    const data = snapshot.timeline.turns.get(79)?.data
    return <Component key={node.key} {...slot.inject?.(noon.sessionId)} sessionId={noon.sessionId} node={node}
      useContextMenu={() => ({ getTriggerProps: () => ({}) })} useTurnData={(key: Parameters<NonNullable<typeof data>['get']>[0]) => data?.get(key)}
      usePresentation={() => true} usePerformanceUsage={() => false} useAccess={() => false} useChat={(
        select: (state: ChatSnapshot) => unknown,
      ) => select(snapshot)}
      renderSlot={() => null} resolveFilePath={(path: string) => path} fileMentions={() => undefined}
      t={(key: string) => key} />
  })
  return <>{rows}</>
}

it('renders and copies the noon lookup from its archived tool result across reopen', async () => {
  const { entries, lookup, history, view, slots, page: receipt } = noonClient()
  expect(receipt.value.records[0]?.outcome).toMatchObject({ turn: 79, evidenceSeq: 4806, reason: 'SCHEDULE_TOOL_OUT_OF_SCOPE' })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-01T04:01:00Z'))
  const copy = vi.fn(async (_text: string) => undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  try {
    for (const reopen of [false, true]) {
      const assembler = new ConversationNodeAssembler(new TestEventDefinitions(
        [nextTurnInboxDefinition, assistantDefinition, turnTailDefinition],
      ),
      new TestViewDefinitions([chatViewDefinition]))
      if (reopen) assembler.replaceWindow(entries, true)
      else for (const entry of entries) assembler.append(entry)
      assembler.flush()
      const snapshot = assembler.snapshot('chat') as ChatSnapshot
      const page = render(noonNodes(snapshot, slots))
      await waitFor(() => {
        expect(page.container.textContent).not.toContain('本轮三次定时投递都失败了')
        expect(page.container.textContent).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE')
        expect(page.container.textContent).not.toContain('确认绑定')
        expect(page.container.textContent).toMatch(/12:00/)
        expect(page.container.textContent).not.toContain('12-01 11:00')
        expect(page.container.textContent).toContain('video_settings/readIdentity')
        expect(page.container.textContent).toContain('18:00')
        expect(page.container.textContent).toMatch(/待执行|尚未执行|尚未到点|等待/)
        expect(page.container.textContent).toMatch(/登录状态.*未知/)
      })
      fireEvent.click(screen.getByRole('button', { name: 'copy' }))
      await waitFor(() => { expect(copy).toHaveBeenCalled() })
      const copied = String(copy.mock.lastCall?.[0])
      expect(copied).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE')
      expect(copied).not.toContain('本轮三次定时投递都失败了')
      copy.mockClear()
      page.unmount()
    }
  } finally { Reflect.deleteProperty(navigator, 'clipboard'); cleanup(); clock.mockRestore() }
  expect(history).toHaveBeenCalledWith({ id: lookup.id, limit: 100, includeOutcomes: true })
  expect(view).toHaveBeenCalledWith({ id: lookup.id })
})

function noonClaim(entries: SessionEventLikeEntry[], lookup: Pick<typeof noon.plans.lookup, 'id' | 'record'> = noon.plans.lookup) {
  const assembler = new ConversationNodeAssembler(new TestEventDefinitions([nextTurnInboxDefinition, turnTailDefinition]),
    new TestViewDefinitions([chatView()]))
  assembler.replaceWindow(entries, true)
  assembler.flush()
  const timeline = readSnapshot(assembler).timeline
  const turn = timeline.turns.get(timeline.turnOrder.at(-1)!)!
  const claim = { id: lookup.id, scheduledAt: lookup.record.scheduledAt, messageId: lookup.record.messageId }
  return { turn, claim }
}

function hasHistoryReader(card: unknown): card is { loadHistory(request: ScheduleDeliveryHistoryRequest): unknown } {
  return card !== null && typeof card === 'object' && 'loadHistory' in card && typeof card.loadHistory === 'function'
}

it('reads the original noon receipt from the scoped assistant and original task card', async () => {
  const { entries, lookup, page, feed, access, history, view } = noonClient()
  const { turn, claim } = noonClaim(entries)
  const ctx = new Context()
  const noop = () => {}
  class Remote extends Service {
    constructor(ctx: Context) { super(ctx, 'remote') }
    $on() { return noop }
  }
  try {
    new Remote(ctx)
    await ctx.plugin({ apply(provider: Context) { provider.provide('remote.schedule', { history, view } as never) } }).await()
    new StaticRemoteAccess(ctx, action => action === 'schedule/catalog')
    await ctx.plugin(SlotRegistry).await()
    ctx.slots.register({ name: 'root', children: { 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' } } } as never, () => null)
    ctx.provide('uiConversation', { events: { register: noop } } as never)
    ctx.provide('uiWorkspace', { directoryAccess: access } as never)
    ctx.provide('locale', { register: () => noop, bind: () => (key: string) => key } as never)
    ctx.provide('sessions', { binding: (id: string) => id === noon.sessionId ? { eventSource: feed } : undefined } as never)
    ctx.provide('sidebarRight', { openTabs: { getSnapshot: () => [] } } as never)
    ctx.provide('sidebarRightTabs', { register: () => noop } as never)
    for (const name of ['fileUpload', 'layout', 'conversation', 'workspaces', 'remote.videoSettings', 'remote.commands']) {
      ctx.provide(name, {})
    }
    const delivery = loadDeliveryClient()
    await ctx.plugin({ inject: [...delivery.inject], apply: delivery.apply }).await()
    await ctx.plugin({ inject: [...scheduleInject], apply: applySchedule }).await()
    const originalCard = ctx.slots.entries('sidebar.right.pane.tab').find(item => item.options.key === SCHEDULE_TASK_ID)
    const card = originalCard?.inject?.()
    if (!hasHistoryReader(card)) throw new Error('Original task slot has no history reader')
    const request = { id: lookup.id as ScheduleId, limit: 20, includeOutcomes: true }
    expect(await card.loadHistory(request)).toEqual(page)
    expect(history).toHaveBeenCalledExactlyOnceWith(request)
    expect(page.value.records[0]?.outcome).toMatchObject({ turn: 79, reason: 'SCHEDULE_TOOL_OUT_OF_SCOPE', evidenceSeq: 4806 })
    const update = vi.fn<(text?: string) => void>()
    const stop = ctx.get('chatReplyProjection')!.watchScheduled!(SessionId(noon.sessionId), turn, claim, update)
    try {
      await waitFor(() => { expect(update.mock.lastCall?.[0]).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE') })
      expect(history).toHaveBeenCalledWith({ id: lookup.id, limit: 100, includeOutcomes: true })
    } finally { stop?.() }
  } finally { await ctx.fiber.dispose() }
})

it('keeps a delayed or rejected noon receipt unverified across refresh and member switches', async () => {
  const { entries, page, history, access, changes, projection } = noonClient()
  const { turn, claim } = noonClaim(entries)
  const first = Promise.withResolvers<typeof page>()
  history.mockImplementationOnce(() => first.promise)
  const update = vi.fn<(text?: string) => void>()
  const stop = projection.watchScheduled!(SessionId(noon.sessionId), turn, claim, update)
  const visible = () => update.mock.lastCall?.[0]
  try {
    expect(visible()).toMatch(/正在核对|待核/)
    expect(visible()).not.toContain('18:00')
    history.mockRejectedValueOnce(new Error('History no longer available'))
    changes.set(1)
    await waitFor(() => { expect(visible()).toContain('暂未核实') })
    first.resolve(page)
    await first.promise
    expect(visible()).toContain('暂未核实')
    expect(visible()).not.toContain('SCHEDULE_TOOL_OUT_OF_SCOPE')

    const oldMemberReply = Promise.withResolvers<typeof page>()
    history.mockImplementationOnce(() => oldMemberReply.promise)
    changes.set(2)
    access.set({ allowed: true, ownerKey: 'second-member', generation: 2 })
    access.set({ allowed: true, ownerKey: 'original-owner', generation: 3 })
    oldMemberReply.resolve(page)
    await oldMemberReply.promise
    expect(visible()).toContain('暂未核实')
    expect(visible()).not.toContain('SCHEDULE_TOOL_OUT_OF_SCOPE')
    expect(history).toHaveBeenCalledTimes(3)
  } finally { stop?.() }
})

it('shares a noon receipt read by the reply and copy controls until the final subscriber leaves', async () => {
  const { entries, page, history, access, changes, projection } = noonClient()
  const { turn, claim } = noonClaim(entries)
  const sid = SessionId(noon.sessionId)
  const pending = Promise.withResolvers<typeof page>()
  history.mockImplementationOnce(() => pending.promise)
  const reply = vi.fn<(text?: string) => void>()
  const copy = vi.fn<(text?: string) => void>()
  const offReply = projection.watchScheduled!(sid, turn, claim, reply)
  const offCopy = projection.watchScheduled!(sid, turn, { ...claim }, copy)
  expect(history).toHaveBeenCalledTimes(1)
  expect(reply.mock.lastCall?.[0]).toMatch(/正在核对|待核/)
  expect(copy.mock.lastCall?.[0]).toEqual(reply.mock.lastCall?.[0])
  pending.resolve(page)
  await waitFor(() => { expect(copy.mock.lastCall?.[0]).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE') })
  expect(reply.mock.lastCall?.[0]).toEqual(copy.mock.lastCall?.[0])

  offReply?.()
  const stoppedAt = reply.mock.calls.length
  history.mockRejectedValueOnce(new Error('offline'))
  changes.set(1)
  await waitFor(() => { expect(copy.mock.lastCall?.[0]).toContain('暂未核实') })
  expect(reply).toHaveBeenCalledTimes(stoppedAt)
  access.set({ allowed: true, ownerKey: 'second-member', generation: 2 })
  history.mockRejectedValueOnce(new Error('different owner'))
  const other = vi.fn<(text?: string) => void>()
  const offOther = projection.watchScheduled!(sid, turn, claim, other)
  await waitFor(() => { expect(other.mock.lastCall?.[0]).toContain('暂未核实') })
  expect(other.mock.calls.flat().some(text => text?.includes('SCHEDULE_TOOL_OUT_OF_SCOPE'))).toBe(false)
  expect(history).toHaveBeenCalledTimes(3)
  offCopy?.()
  offOther?.()
  changes.set(2)
  expect(history).toHaveBeenCalledTimes(3)
})

it('keeps the noon tool receipt visible from the original first text deltas through assistant and turn settlement', async () => {
  const { entries, lookup, feed, slots, history, page } = noonClient()
  const assembler = new ConversationNodeAssembler(new TestEventDefinitions(
    [nextTurnInboxDefinition, assistantDefinition, turnTailDefinition],
  ),
  new TestViewDefinitions([chatViewDefinition]))
  const start = entries.filter(({ event }) => event.seq <= 4808)
  const transport = new ClientAssistantStream()
  assembler.replaceWindow(transport.replace(start), true)
  const prefix = noon.archivedVisibleStreamPrefix
  const attemptId = LlmAttemptId(prefix.attemptId)
  transport.acceptFrame({ type: 'start', attemptId, turn: 79, step: 2, revision: 0, startedAfterSeq: SessionSeq(4808) })
  const live = expandAssistantStream([prefix.record as AssistantStreamRecord]).map(({ time, chunk }, index) => {
    if (chunk.type !== 'text-delta') throw new Error('Expected the archived noon text delta')
    const emitted = transport.acceptFrame({ type: 'chunk', index, revision: index + 1, attemptId, time, chunk })
    if (emitted?.type !== 'transient') throw new Error('Archived visible text was not admitted to the chat stream')
    assembler.append(emitted.entry)
    return emitted.entry
  })
  expect(prefix.record.texts.join('')).toBe('本轮三次定时投递都失败了')
  feed.set({ entries: [...start, ...live] })
  history.mockImplementation(async () => ({ ...page, value: { ...page.value,
    records: projectScheduleOutcomes(lookup.id as ScheduleId, [lookup.record as ScheduleDeliveryRecord],
      feed.getSnapshot().entries.filter(e => e.type === 'event').map(e => e.event)),
  } }))
  assembler.flush()
  const dom = render(noonNodes(assembler.snapshot('chat') as ChatSnapshot, slots))
  const checkVisible = async () => {
    expect(dom.container.textContent).not.toContain('本轮三次定时投递都失败了')
    await waitFor(() => { expect(dom.container.textContent).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE') })
  }
  try {
    await checkVisible()
    const saved = entries.find(e => e.event.seq === 4809)!
    if (saved.type !== 'event' || saved.event.type !== 'assistant/message') throw new Error('Missing seq 4809')
    const settled = { type: 'event' as const, event: saved.event }
    feed.set({ entries: [...start, settled] })
    assembler.settleAssistant(attemptId, settled)
    assembler.flush()
    dom.rerender(noonNodes(assembler.snapshot('chat') as ChatSnapshot, slots))
    await checkVisible()
    feed.set({ entries })
    for (const entry of entries.filter(e => e.event.seq > 4809)) assembler.append(entry)
    assembler.flush()
    dom.rerender(noonNodes(assembler.snapshot('chat') as ChatSnapshot, slots))
    await checkVisible()
  } finally { dom.unmount() }
})

it('keeps the same noon reply unverified while its retained tool evidence is temporarily outside the event window', async () => {
  const { entries, feed, projection } = noonClient()
  const { turn, claim } = noonClaim(entries)
  const update = vi.fn<(text?: string) => void>()
  const stop = projection.watchScheduled!(SessionId(noon.sessionId), turn, claim, update)
  try {
    await waitFor(() => { expect(update.mock.lastCall?.[0]).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE') })
    // The mounted turn retains its schedule claim while the replacement event window starts after both artifacts.
    feed.set({ entries: entries.filter(({ event }) => event.seq >= 4807) })
    expect(update.mock.lastCall?.[0]).toMatch(/暂未核实|待核/)
    feed.set({ entries })
    await waitFor(() => { expect(update.mock.lastCall?.[0]).toContain('SCHEDULE_TOOL_OUT_OF_SCOPE') })
  } finally { stop?.() }
})

it('attributes the archived admission refusal for the plain Chinese read only with its own native cause', async () => {
  const { entries, lookup, page, history, changes, projection } = noonClient(plainAdmission)
  const { turn, claim } = noonClaim(entries, lookup)
  const record = page.value.records[0]!
  expect(record.prompt).toBe('只读查阅视频号后台')
  expect(record.readOnlyLookup).toBeUndefined()
  expect(record.outcome).toMatchObject({
    status: 'not_started', firstStage: 'admission', reason: 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND', evidenceSeq: turn.end!.seq,
  })
  const update = vi.fn<(text?: string) => void>()
  const stop = projection.watchScheduled!(SessionId(plainAdmission.sessionId), turn, claim, update)
  try {
    await waitFor(() => { expect(update.mock.lastCall?.[0]).toContain('SCHEDULE_PLATFORM_ACCOUNT_UNBOUND') })
    const reply = update.mock.lastCall?.[0]
    expect(reply).toContain('在本计划的「规则」页选择「查阅账号」，点击「确认绑定」')
    expect(reply).toContain('供后续投递使用')
    expect(reply).toMatch(/未读取管理页|未取得本次成功读取管理页的回执/)
    expect(reply).not.toContain('扫码')
    // When the remote history has the same delivery but has not received its terminal cause, it cannot sign the local result.
    const earlier = entries.flatMap(e => e.type === 'event' && e.event.type !== 'turn/end' ? [e.event] : [])
    const records = projectScheduleOutcomes(lookup.id as ScheduleId, [lookup.record as ScheduleDeliveryRecord], earlier)
    expect(records[0]?.outcome?.reason).toBeUndefined()
    history.mockResolvedValueOnce({ ...page, value: { ...page.value, records } })
    changes.set(1)
    await waitFor(() => { expect(update.mock.lastCall?.[0]).toContain('暂未核实') })
    expect(update.mock.lastCall?.[0]).not.toContain('SCHEDULE_PLATFORM_ACCOUNT_UNBOUND')
    expect(update.mock.lastCall?.[0]).not.toContain('确认绑定')
  } finally { stop?.() }
})
