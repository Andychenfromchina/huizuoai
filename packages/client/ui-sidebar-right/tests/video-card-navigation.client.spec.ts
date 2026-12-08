/** R71 video cards must navigate through the shipping right-Sidebar, not retired panel methods. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type {} from '@deepseek-ai/dsh-video-settings/remote'
import { RemoteError, TestRemote, TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import { Context } from '@deepseek-ai/cordis'
import { MenuRegistry } from '@deepseek-ai/dsh-client-ui-context-menu/src/client/registry.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply as applySidebarRight, inject as sidebarInject } from '../src/client/index.ts'
import { SidebarRightController } from '../src/client/service.ts'
import { SidebarRightTabRegistry } from '../src/client/tab-registry.ts'
import { ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore } from '@deepseek-ai/dsh-client-store'

interface BrowserModuleDefinition {
  factory(require: (id: string) => unknown): { apply: (ctx: Context) => void }
}

function loadDeliveryApply(): (ctx: Context) => void {
  const source = readFileSync(new URL('../../../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8')
  let definition: BrowserModuleDefinition | undefined
  runInNewContext(source, {
    ...globalThis,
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
  if (definition === undefined) throw new Error('R71 browser module was not registered')
  return definition.factory((id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return { Fragment, jsx, jsxs }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected R71 browser dependency: ${id}`)
  }).apply
}

const applyDeliveryResults = loadDeliveryApply()
const SESSION = 'video-member-session' as SessionId
const OTHER_SESSION = 'other-video-session' as SessionId
const VIDEO_CARD_TAB_ID = '@baishang-ai/dsh-delivery-results/video-card'

interface DeliveryFace {
  openList(workId: string, version?: number): boolean
  registerLeaveGuard(guard: () => boolean): () => void
  readWorks(request: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>
}

interface Recorded {
  name: string
  key?: string
  store?: { create(scopeKey?: SessionId): { getSnapshot(): Record<string, unknown> } }
  inject?: (sessionId: SessionId) => unknown
}

function deliveryFace(entry: Recorded, sessionId: SessionId): DeliveryFace {
  return entry.inject!(sessionId) as DeliveryFace
}

async function boot() {
  const ctx = new Context()
  const registered: Recorded[] = []
  const slots = {
    inject: vi.fn((_name: string, register: Parameters<SlotRegistry['inject']>[1]) => ctx.effect(register)),
    register: vi.fn((options: Recorded, component: unknown) => {
      const entry = { ...options, component, inject: options.inject } as Recorded
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    }),
    entriesOfSlot: vi.fn((name: string) => registered.filter(entry => entry.name === name)),
    subscribe: vi.fn((_name: string, _listener: () => void) => () => {}),
  }
  const locale = {
    bind: vi.fn(() => (key: string) => key),
    register: vi.fn(() => () => {}),
  }
  const layout = {
    openRightbar: vi.fn(), closeRightbar: vi.fn(),
    panelInfo: createSnapshotStore<{ activePanelId: string | null }>({ activePanelId: null }),
    beginNavigation: vi.fn(() => new AbortController().signal),
    selectPanel: vi.fn(() => true),
    registerNavigationGuard: vi.fn(() => () => {}),
  }
  const current = createSnapshotStore<{ key: SessionId | undefined }>({ key: undefined })
  const menus = new MenuRegistry(vi.fn())
  const directoryAccess = createSnapshotStore({ allowed: true, ownerKey: 'member-a', generation: 1 })
  onTestFinished(() => { menus.dispose() })
  ctx.provide('contextMenus', { register: menus.register.bind(menus), open: vi.fn() } as never)
  ctx.provide('slots', slots as never)
  ctx.provide('locale', locale as never)
  ctx.provide('shortcuts', { runtime: 'web', register: () => () => {},
    catalog: { getSnapshot: () => [], subscribe: () => () => {} } } as never)
  ctx.provide('layout', layout as never)
  ctx.provide('resources', { pin: vi.fn() } as never)
  const sessions = new TestSessions(async (run) => { await run() }, ctx)
  await sessions.add({ id: SESSION })
  await sessions.add({ id: OTHER_SESSION })
  ctx.provide('sessions', sessions)
  ctx.provide('uiSession', { adapter: { current } } as never)
  ctx.provide('uiConversation', { events: { register: vi.fn(() => () => {}) } } as never)
  ctx.provide('uiWorkspace', { directoryAccess } as never)
  new TestRemote(ctx, { videoSettings: {} })
  const fiber = ctx.plugin({ inject: [...sidebarInject], apply: applySidebarRight })
  await fiber.await()
  applyDeliveryResults(ctx)
  const seat = (name: string, key?: string): Recorded => {
    const entry = registered.find(candidate => candidate.name === name && (key === undefined || candidate.key === key))
    if (entry === undefined) throw new Error(`Missing registration ${name}/${key ?? '*'}`)
    return entry
  }
  // Mount the real right-Sidebar Session adoption before opening a tab.
  seat('rightbar.session').store!.create(SESSION)
  seat('rightbar.session').inject!(SESSION)
  return { ctx, registered, current, directoryAccess, layout, seat }
}

describe('R71 video-card right-Sidebar composition', () => {
  it('registers and opens the selected work through the current controller, then deduplicates and switches it', async () => {
    const { ctx, current, directoryAccess, layout, seat } = await boot()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    expect(ctx.sidebarRight).toBeInstanceOf(SidebarRightController)
    expect(ctx.sidebarRightTabs).toBeInstanceOf(SidebarRightTabRegistry)
    expect(ctx.sidebarRightTabs.get('videoCard')?.id).toBe('@baishang-ai/dsh-delivery-results/video-card')
    expect(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID)).toBeDefined()
    expect(seat('sidebar.right.pane.tab.title', VIDEO_CARD_TAB_ID)).toBeDefined()
    expect(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID).store).not.toBe(seat('main', 'video-cards').store)
    expect(seat('sidebar.right.pane.tab.title', VIDEO_CARD_TAB_ID).store).toBe(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID).store)
    current.set({ key: SESSION })
    const injected = deliveryFace(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID), SESSION)
    expect(injected.openList('work-a', 1)).toBe(true)
    expect(layout.selectPanel).toHaveBeenCalledWith(null, expect.any(AbortSignal))
    expect(ctx.sidebarRight.active()?.kind).toBe('videoCard')
    expect(ctx.sidebarRight.tabDomain.occurrence(SESSION, { id: ctx.sidebarRight.active()!.id }).navigation.getSnapshot().params).toMatchObject({ kind: 'work', workId: 'work-a', version: 1, ownerKey: 'member-a', generation: 1 })
    expect(ctx.sidebarRight.openTabs.getSnapshot()).toHaveLength(1)
    expect(injected.openList('work-a', 1)).toBe(true)
    expect(ctx.sidebarRight.openTabs.getSnapshot()).toHaveLength(1)
    expect(injected.openList('work-b', 2)).toBe(true)
    expect(ctx.sidebarRight.tabDomain.occurrence(SESSION, { id: ctx.sidebarRight.active()!.id }).navigation.getSnapshot().params).toMatchObject({ kind: 'work', workId: 'work-b', version: 2 })
    expect(() =>{  directoryAccess.set({ allowed: true, ownerKey: 'member-b', generation: 2 }) }).not.toThrow()
    expect(ctx.sidebarRight.openTabs.getSnapshot()).toHaveLength(0)
  })

  it('returns a visible failure instead of calling retired methods when navigation cannot open', async () => {
    const { ctx, current, seat } = await boot()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const injected = deliveryFace(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID), OTHER_SESSION)
    current.set({ key: undefined })
    expect(injected.openList('work-unavailable', 1)).toBe(false)
    const store = seat('main', 'video-cards').store!.create()
    expect(store.getSnapshot().navigationError).toBe('SESSION_REQUIRED')
    expect(ctx.sidebarRight.active()).toBeUndefined()
  })

  it('registers navigation and close guards using only current service methods', async () => {
    const { ctx, seat } = await boot()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const injected = deliveryFace(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID), SESSION)
    const dispose = injected.registerLeaveGuard(() => true)
    expect(typeof dispose).toBe('function')
    dispose()
  })

  it('records the first subscriber failure with its channel and no automatic retry', async () => {
    const { ctx, seat } = await boot()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const remote = {
      call: vi.fn<typeof ctx.remote.videoSettings.call>(async () => ({ ok: true, value: { ok: true, action: 'readIdentity', ownerKey: 'host-owner', ownerEpoch: 'epoch-a' } })),
      works: vi.fn<typeof ctx.remote.videoSettings.works>(async () => ({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })),
    }
    Object.assign(ctx.remote.videoSettings, remote)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const injected = deliveryFace(seat('sidebar.right.pane.tab', VIDEO_CARD_TAB_ID), SESSION)
    await expect(injected.readWorks({ action: 'list' }, new AbortController().signal)).rejects.toThrow('gateway/internal')
    expect(remote.works).toHaveBeenCalledTimes(1)
    const diagnostic = errors.mock.calls.map(([, value]): unknown => value)
      .find((value): value is string => typeof value === 'string' && value.includes('read-subscriber-failed'))
    ok(diagnostic !== undefined, 'Missing read-subscriber-failed diagnostic')
    expect(JSON.parse(diagnostic)).toMatchObject({ event: 'read-subscriber-failed', channel: 'videoSettings.works', code: 'gateway/internal', firstFailure: true, automaticRetry: false })
    expect(diagnostic).not.toContain('offline')
  })
})
