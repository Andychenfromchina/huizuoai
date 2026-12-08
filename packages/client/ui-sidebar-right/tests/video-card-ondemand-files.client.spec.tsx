// @vitest-environment jsdom
/**
 * T6-PRELOAD-01 (r5): the subtitle first screen reads the preview scope once and the complete
 * scope not at all. The complete scope is read when the member enters a region that needs the
 * complete files, and the member is reminded of the target only from a foreground card open.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import type { Context } from '@deepseek-ai/cordis'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore, createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { apply as applySidebar, inject as sidebarInject } from '../src/client/index.ts'

interface BrowserModuleDefinition {
  factory(require: (id: string) => unknown): { inject: string[]; apply(ctx: Context): void }
}

function loadDeliveryApply() {
  const source = readFileSync(resolve(import.meta.dirname, '../../../../app/input/packages/dsh-delivery-results/lib/client.js'), 'utf8')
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
    document: globalThis.document,
    fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
    window: {
      localStorage: window.localStorage,
      innerWidth: 1150, innerHeight: 820,
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      __ModuleLoader__: { load(value: BrowserModuleDefinition) { definition = value } },
    },
  })
  if (definition === undefined) throw new Error('R71 browser module was not registered')
  return definition.factory((id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return { Fragment, jsx, jsxs }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected R71 browser dependency: ${id}`)
  })
}

const applyDeliveryResults = loadDeliveryApply()

const SESSION = 'ondemand-session' as SessionId
const runtimes: SlotTestRuntime[] = []
let scrollIntoView: PropertyDescriptor | undefined
beforeEach(() => {
  window.localStorage.clear()
  // jsdom has no layout: the section navigation of the card scrolls into view.
  scrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
})
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  vi.restoreAllMocks()
  if (scrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoView)
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

const sha = (seed: string) => seed.repeat(64).slice(0, 64)
const FINAL = sha('a')
const DERIVATIVE = sha('d')

// The declared set of the version: the parent final video, its full-length browser derivative, the
// six platform covers and the remaining artifacts of the delivery.
const finalFile = { name: 'edited-final.mp4', kind: 'video', role: 'video', mime: 'video/mp4', sha256: FINAL,
  relativePath: 'media-output/editing/edited-final.mp4', token: 'final_video',
  downloadUrl: '/api/baishang/delivery-results/download/final_video' }
const derivative = { name: 'after.mp4', kind: 'preview', role: 'other', artifactRole: 'after-editing-video',
  parentSha256: FINAL, mime: 'video/mp4', sha256: DERIVATIVE, relativePath: 'media-output/editing/after.mp4',
  token: 'preview_video', downloadUrl: '/api/baishang/delivery-results/download/preview_video' }
const coverFiles = ['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform => ['vertical', 'horizontal'].map(orientation => {
  const token = platform + '_' + orientation
  return { name: token + '.png', kind: 'image', declarationKind: 'cover', role: 'cover', platform, orientation,
    mime: 'image/png', sha256: sha('c'), relativePath: 'media-output/covers/' + token + '.png', token,
    downloadUrl: '/api/baishang/delivery-results/download/' + token }
}))
const otherFiles = Array.from({ length: 8 }, (_, index) => ({
  name: 'extra-' + index, kind: index % 2 ? 'transcript' : 'receipt', mime: index % 2 ? 'text/plain' : 'application/json',
  sha256: ('e' + index).repeat(32).slice(0, 64), relativePath: 'media-output/extra/' + index, token: 'extra_' + index,
  downloadUrl: '/api/baishang/delivery-results/download/extra_' + index
}))
const declared = [finalFile, derivative, ...coverFiles, ...otherFiles]

async function mountCard(sourceSessionId: string = SESSION,
  rememberImpl?: (request: { action: string }, signal: AbortSignal) => Promise<unknown>) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const directoryAccess = createSnapshotStore({ allowed: true, ownerKey: 'member-a', generation: 1 })
  const panelInfo = runtime.panelInfo
  panelInfo.set({ activePanelId: 'video-cards' as MainPanelId })
  const openSession = vi.fn()
  runtime.ctx.provide('uiWorkspace', { directoryAccess, openSession } as never)
  runtime.ctx.provide('uiConversation', { events: { register: () => () => {} } } as never)
  runtime.ctx.provide('layout', {
    openRightbar: vi.fn(), closeRightbar: vi.fn(), panelInfo,
    beginNavigation: () => new AbortController().signal, selectPanel: vi.fn(),
    registerNavigationGuard: () => () => {},
  } as never)
  runtime.ctx.provide('resources', { pin: vi.fn() } as never)
  runtime.ctx.provide('shortcuts', { runtime: 'web', register: () => () => {}, catalog: createSnapshotStore([]) } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const item = { workId: '202612060002', title: 'Original V6', currentVersion: 1, availableVersion: 1,
    status: 'COMPLETED', thumbnail: { state: 'none' } }
  const versions = [{ version: 1, status: 'COMPLETED' }]
  const works = vi.fn(async (request: Record<string, unknown>, signal?: AbortSignal) => {
    const value = { ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: 'epoch-a' }
    if (request.action === 'list') return { ok: true, value: { ...value, items: [item], nextCursor: null } }
    if (request.action === 'detail') return { ok: true, value: { ...value, work: { ...item,
      selectedVersion: request.version, versions, identities: { workOperations: [] },
      progress: { stage: 'LOCAL_RENDER_COMPLETED', actions: [] },
      proofread: { transcripts: [], checks: [], words: [], ...(request.projection === 'proofreading' ? {
        state: 'available', sourceSha256: sha('1'), playbackSha256: FINAL, transcriptSha256s: [sha('2')],
        words: [{ wordIndex: 0, startSeconds: 1, endSeconds: 2, text: '原字幕' }],
        cues: [{ index: 0, start: 1, end: 2, text: '原字幕', wordIndices: [0] }] } : {}) },
      delivery: { artifacts: declared },
      sourceSessionAvailable: true, sourceSessionId,
      snapshot: { task: { sessionId: sourceSessionId, taskId: 'task' }, targets: [{ kind: 'editing' }],
        styles: { editing: { audio: { music: { mode: 'selected', sourceId: 'bgm', volume: 1 } } } } } } } }
    if (request.action === 'files') {
      // The Host answers a preview request with the preview scope and says so in the answer.
      const preview = request.preview === true
      return { ok: true, value: { ...value, workId: request.workId, version: request.version,
        files: preview ? [finalFile, derivative] : declared, rejected: [], ...(preview ? { preview: true } : {}) } }
    }
    // T6-PRELOAD-01 (r5): the note of the target goes to the works channel: it belongs to the work
    // of the member. It is a write of the member, never a file read, and the two are counted apart.
    if (request.action === 'rememberTarget') {
      if (rememberImpl) return { ok: true, value: await rememberImpl(request as { action: string }, signal!) }
      return { ok: true, value: { ...value, action: 'rememberTarget', workId: request.workId,
        version: request.version, sessionId: request.sessionId } }
    }
    throw new Error('Unexpected Host mutation: ' + JSON.stringify(request.action))
  })
  const call = vi.fn(async (request: { action: string }) => ({ ok: true, value: {
    ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: 'epoch-a' } }))
  runtime.remote.provideNamespaces({ schedule: {}, commands: { execute: vi.fn() }, videoSettings: { call, works } })
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus })
  await runtime.declare({ main: { kind: 'keyed', scope: 'root' },
    rightbar: { kind: 'single', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' },
    'conversation.session.header.corner': { kind: 'single', scope: 'session' } })
  await runtime.sessions.add({ id: SESSION })
  runtime.sessions.retainFor(runtime.ctx, SESSION, { source: 'mainView' })
  await runtime.mount({ inject: [...sidebarInject], apply: applySidebar })
  await runtime.mount(applyDeliveryResults)
  const rightbar = runtime.renderSlot('rightbar', { width: 700, viewportWidth: 1440, canShow: true })
  const list = runtime.renderSlot('main', {}, { entryKey: 'video-cards' })
  return { runtime, rightbar, list, works, call, directoryAccess }
}

const filesReads = (h: Awaited<ReturnType<typeof mountCard>>) =>
  h.works.mock.calls.map(([request]) => request).filter(request => request.action === 'files')
// The note of the target is a write of the member on the works channel. It is never counted as a read.
const targetNotes = (h: Awaited<ReturnType<typeof mountCard>>) =>
  h.works.mock.calls.map(([request]) => request).filter(request => request.action === 'rememberTarget')
const openCard = async (h: Awaited<ReturnType<typeof mountCard>>) => {
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  await waitFor(() => { expect(filesReads(h).length).toBeGreaterThan(0) })
}

it('reads the preview scope once for the first screen and the complete scope not at all', async () => {
  const h = await mountCard()
  await openCard(h)
  await waitFor(() => { expect(h.rightbar.container.querySelector('.bsdr-proof-gallery')).toBeNull() })
  const reads = filesReads(h)
  expect(reads.length).toBe(1)
  expect(reads[0]?.preview).toBe(true)
  expect(reads.filter(request => request.preview !== true).length).toBe(0)
  // The visible preview plays the derivative of the preview scope, not the parent master.
  await waitFor(() => {
    const player = h.rightbar.container.querySelector('video')
    expect(player?.getAttribute('src')).toContain('preview_video')
  })
  // A narrow scope never offers the repair that needs the complete file set.
  expect(h.rightbar.view.queryByRole('button', { name: /Complete platform covers|补齐三平台封面/ })).toBeNull()
  // The complete files are not read while the member stays in the subtitle area.
  expect(filesReads(h).filter(request => request.preview !== true).length).toBe(0)
})

it('reads the complete scope once when the member opens the file menu of the final video', async () => {
  const h = await mountCard()
  await openCard(h)
  const entry = await h.rightbar.view.findByRole('button', { name: /Final video file|成片文件/ })
  fireEvent.click(entry)
  // The menu is offered right away; it does not wait for the complete files.
  await waitFor(() => { expect(h.rightbar.view.getAllByRole('menuitem').length).toBeGreaterThan(0) })
  expect(h.rightbar.view.getByRole('menuitem', { name: /Open file|打开文件/ })).toBeTruthy()
  await waitFor(() => {
    expect(filesReads(h).filter(request => request.preview !== true).length).toBe(1)
  })
  const reads = filesReads(h)
  expect(reads.length).toBe(2)
  expect(reads.filter(request => request.preview === true).length).toBe(1)
  // The six platform covers arrive with the complete scope and nothing is rejected.
  await waitFor(() => {
    expect(h.rightbar.container.querySelectorAll('.bsdr-proof-gallery img').length).toBe(6)
  })
  expect(h.rightbar.container.querySelector('.bsdr-rejected-files')).toBeNull()
})

it('reads the complete scope once when the member enters the platform covers', async () => {
  const h = await mountCard()
  await openCard(h)
  fireEvent.click(await h.rightbar.view.findByRole('button', { name: /Covers|封面/ }))
  await waitFor(() => {
    expect(filesReads(h).filter(request => request.preview !== true).length).toBe(1)
  })
  expect(filesReads(h).length).toBe(2)
  await waitFor(() => {
    expect(h.rightbar.container.querySelectorAll('.bsdr-proof-gallery img').length).toBe(6)
  })
})

it('reminds the member of the target from the foreground card open only', async () => {
  const h = await mountCard()
  await openCard(h)
  const reminders = targetNotes(h)
  expect(reminders.length).toBe(1)
  expect(reminders[0]).toMatchObject({ action: 'rememberTarget', ownerEpoch: 'epoch-a',
    workId: '202612060002', version: 1, sessionId: SESSION })
  // The note belongs to the work: it never travels through the settings channel.
  expect(h.call.mock.calls.some(([request]) => request.action === 'rememberTarget')).toBe(false)
  // The note is a write of the member and is never counted as a file read.
  expect(filesReads(h).some((request) => request.action === 'rememberTarget')).toBe(false)
})

it('does not remind the member of the target from another session', async () => {
  const h = await mountCard('another-session')
  await openCard(h)
  const reminders = targetNotes(h)
  expect(reminders.length).toBe(0)
})

// T6-PRELOAD-01 (r5): the note of the target belongs to one identity. The reads that update the card
// after the note was sent must not cancel it, and a member that really takes the place must.
it('keeps the note of the target on its way when a later read of the same work updates the card', async () => {
  let release: (() => void) | undefined
  let signal: AbortSignal | undefined
  let delivered = false
  const pending = new Promise<void>(resolve => { release = resolve })
  const h = await mountCard(SESSION, async (request, requestSignal) => {
    if (request.action === 'rememberTarget') { signal = requestSignal; await pending; delivered = true }
    return { ok: true, value: { ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: 'epoch-a' } }
  })
  await openCard(h)
  await waitFor(() => { expect(targetNotes(h).length).toBe(1) })
  // The delivery files and the publication rows arrive after the note and update the card.
  await waitFor(() => { expect(h.works.mock.calls.some(([r]) => r.action === 'files')).toBe(true) })
  await waitFor(() => { expect(h.works.mock.calls.some(([r]) => r.projection === 'publishing')).toBe(true) })
  await waitFor(() => { expect(signal).toBeTruthy() })
  expect(signal?.aborted).toBe(false)
  release?.()
  await waitFor(() => { expect(delivered).toBe(true) })
  expect(signal?.aborted).toBe(false)
})

it('cancels the note of the target that is still on its way when another member takes the place', async () => {
  let signal: AbortSignal | undefined
  const pending = new Promise<void>(() => {})
  const h = await mountCard(SESSION, async (request, requestSignal) => {
    if (request.action === 'rememberTarget') { signal = requestSignal; await pending }
    return { ok: true, value: { ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: 'epoch-a' } }
  })
  await openCard(h)
  await waitFor(() => { expect(signal).toBeTruthy() })
  expect(signal?.aborted).toBe(false)
  await act(async () => { h.directoryAccess.set({ allowed: true, ownerKey: 'member-b', generation: 2 }) })
  await waitFor(() => { expect(signal?.aborted).toBe(true) })
})
