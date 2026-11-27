// @vitest-environment jsdom
/** Normal list click -> Sidebar controller -> production TabSlot -> registered card renderer. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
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
    window: {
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

const SESSION = 'card-render-session' as SessionId
const runtimes: SlotTestRuntime[] = []
let animations: PropertyDescriptor | undefined
beforeEach(() => {
  animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
})
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  vi.restoreAllMocks()
  if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations)
  else Reflect.deleteProperty(Element.prototype, 'getAnimations')
})

async function mountCard(withVideo = false, currentVersion = 1, withSource = false, withDrafts = false, withEvidence = false, inheritedPreview = false, sentenceSample = false, rewritten = false, lineLimit?: number) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const directoryAccess = createSnapshotStore({ allowed: true, ownerKey: 'member-a', generation: 1 })
  const panelInfo = runtime.panelInfo
  panelInfo.set({ activePanelId: 'video-cards' as MainPanelId })
  const selectPanel = vi.fn((activePanelId: MainPanelId | null) => {
    panelInfo.set({ activePanelId })
    return true
  })
  const openSession = vi.fn()
  runtime.ctx.provide('uiWorkspace', { directoryAccess, openSession } as never)
  runtime.ctx.provide('uiConversation', { events: { register: () => () => {} } } as never)
  runtime.ctx.provide('layout', {
    openRightbar: vi.fn(), closeRightbar: vi.fn(), panelInfo,
    beginNavigation: () => new AbortController().signal, selectPanel,
    registerNavigationGuard: () => () => {},
  } as never)
  runtime.ctx.provide('resources', { pin: vi.fn() } as never)
  runtime.ctx.provide('shortcuts', { runtime: 'web', register: () => () => {}, catalog: createSnapshotStore([]) } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const item = { workId: '202611040001', title: 'Local acceptance', currentVersion,
    availableVersion: currentVersion, status: 'COMPLETED', thumbnail: { state: 'none' } }
  const versions = Array.from({ length: currentVersion }, (_, index) => ({ version: index + 1, status: 'COMPLETED' }))
  const covers = withEvidence ? ['douyin','wechat_channels','kuaishou'].flatMap(platform =>
    ['vertical','horizontal'].map(orientation => {
      const token = platform + '_' + orientation
      return { name: token + '.png', kind: 'image', declarationKind:'cover', role: 'cover', platform, orientation, mime: 'image/png',
        sha256: 'c'.repeat(64), relativePath: 'media-output/' + token + '.png', token,
        downloadUrl: '/api/baishang/delivery-results/download/' + token }
    })) : []
  const browserPreview = { name:'after.mp4', kind:'preview', role:'other', artifactRole:'after-editing-video', parentSha256:'a'.repeat(64),
    mime:'video/mp4', sha256:'d'.repeat(64), relativePath:'media-output/parent/after.mp4', token:'preview_video',
    downloadUrl:'/api/baishang/delivery-results/download/preview_video' }
  const files = [...(inheritedPreview ? [browserPreview] : []), ...(withVideo ? [{ name: 'final.mp4', kind: 'video', role:'video', mime: 'video/mp4', sha256: 'a'.repeat(64),
    relativePath: 'media-output/final.mp4', token: 'final_video', downloadUrl: '/api/baishang/delivery-results/download/final_video' }] : []), ...covers,
    ...covers.map(cover=>({...cover, declarationKind:'preview', relativePath:cover.relativePath+'.preview.png', token:cover.token+'_preview',
      downloadUrl:cover.downloadUrl+'_preview'}))]
  const works = vi.fn(async (request: Record<string, unknown>) => {
    const value = { ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: 'epoch-a' }
    if (request.action === 'list') return { ok: true, value: { ...value, items: [item], nextCursor: null } }
    if (request.action === 'sourceConversation') return { ok: true, value: { ...value,
      workId: request.workId, version: request.version, sourceConversation: withSource
        ? { status: 'available', sessionId: SESSION, workspace: { workspaceId: 'w', path: '/work' } }
        : { status: 'unbound' } } }
    if (request.action === 'detail') return { ok: true, value: { ...value, work: { ...item,
      selectedVersion: request.version, versions, identities: {workOperations:[]},
      progress: { stage: withEvidence ? 'LOCAL_RENDER_COMPLETED' : null,
        actions: withDrafts ? [{ action: 'repair', enabled: true }, { action: 'reviseSubtitle', enabled: true }]
          : withEvidence ? [{action:'resumeGeneration', enabled:false, reason:'EXECUTION_BINDING_UNAVAILABLE'}] : [] },
      ...(withEvidence ? { diagnostics: { items: request.projection==='progress' ? [{ category:'environment', kind:'environment', code:'CONNECTION_FAILED',
        eventId:'event-test', at:'2026-11-27T08:00:00Z', details:{stage:'UNRECOGNIZED_STAGE'} }] : [] }, sourceTaskId:'task-test' } : {}),
      proofread: { transcripts: [], checks: withEvidence ? [{code:'字幕同步',state:'unknown',reason:'NOT_VERIFIED'}] : [], words: [], ...(withDrafts && request.projection === 'proofreading' ? {
        state: 'available', ...(lineLimit && {maxCharsPerLine:lineLimit}), sourceSha256: 'a'.repeat(64), ...(inheritedPreview && {playbackSha256:'a'.repeat(64)}), transcriptSha256s: ['b'.repeat(64)],
        words: [{ wordIndex: 0, startSeconds: 3.693, endSeconds: 4.153, text: '原字幕' },
          { wordIndex: 1, startSeconds: 4.153, endSeconds: 4.8, text: '第一句' },
          { wordIndex: 2, startSeconds: 5, endSeconds: 6, text: '第二句' }],
        cues: [{ index: 0, start: 3.693, end: 4.8, text: '原字幕第一句', wordIndices: [0, 1] },
          { index: 1, start: 5, end: 6, text: '第二句', wordIndices: [2] }],
        ...(sentenceSample ? {
          words: ['剪辑、','视频、','发布','视','频、','运','营','视频号','跟','抖音号'].map((text, i) => ({
            wordIndex: i, text, startSeconds: [6.853,7.5,8.1,8.833,9,9.513,9.56,9.633,10.1,10.3][i],
            endSeconds: [7.5,8.1,8.833,9,9.513,9.56,9.633,10.1,10.3,10.893][i],
          })),
          cues: [{index:0,start:6.853,end:8.833,text:'剪辑、视频、发布',wordIndices:[0,1,2]},
            {index:1,start:8.833,end:9.633,text:'视频、运营',wordIndices:[3,4,5,6]},
            {index:2,start:9.633,end:10.893,text:'视频号跟抖音号',wordIndices:[7,8,9]}],
        } : {}),
      } : {}) },
      delivery: { artifacts: files },
      ...(withDrafts ? { sourceSessionAvailable: true, sourceSessionId: SESSION,
        snapshot: { task: { sessionId: SESSION, taskId: 'task' }, targets: [{ kind: 'editing' }],
          styles: { editing: { audio: { music: { mode: 'selected', sourceId: 'bgm', volume: 1 } } } } } } : {}),
      ...(withSource ? { publishing: { reason: 'NO_PUBLICATION_EVIDENCE', items: [],
        plannedCopy: { wechat_channels: { title: '原短标题', description: '原正文' } } } } : {}) } } }
    if (request.action === 'files') return { ok: true, value: { ...value, workId: request.workId,
      version: request.version, files } }
    if (rewritten && request.action==='reviseSubtitle' && (request.replacements as {endWordIndex?:number}[])[0]?.endWordIndex===undefined)
      return {ok:true,value:{ok:false,error:{code:'SUBTITLE_SENTENCE_REVISION_REQUIRED'}}}
    if (rewritten && lineLimit && request.action==='reviseSubtitle' && (request.replacements as {text:string}[])[0]?.text==='首次拒绝')
      return {ok:true,value:{ok:false,error:{code:'SUBTITLE_CUE_TEXT_TOO_LONG'}}}
    if (sentenceSample && request.action==='reviseSubtitle')
      return {ok:true,value:{...value,result:{work_id:request.workId,version:6}}}
    throw new Error('Unexpected Host mutation: ' + request.action)
  })
  runtime.remote.provideNamespaces({ commands: { execute: () => { throw new Error('Unexpected command') } }, videoSettings: {
    call: vi.fn(async (request: { action: string }) => ({ ok: true, value: {
      ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: 'epoch-a' } })), works,
  } })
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
  return { runtime, rightbar, list, works, directoryAccess, panelInfo, openSession }
}

it('opens the full work card through its registered body and title instead of the unavailable fallback', async () => {
  const h = await mountCard(true)
  const button = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  fireEvent.click(button)
  await waitFor(() => {
    expect(h.rightbar.container.querySelector('[data-sidebar-right-unavailable]')).toBeNull()
    expect(h.rightbar.container.querySelector('.bsdr-work-detail')).not.toBeNull()
  })
  expect(h.rightbar.container.textContent).toContain('202611040001-V1')
  expect(h.rightbar.container.querySelector('[data-slot-error]')).toBeNull()
  const player = h.rightbar.container.querySelector<HTMLVideoElement>('.bsdr-overview-grid video')
  if (!player) throw new Error('Expected a verified video preview')
  expect(player.getAttribute('src')).toMatch(/\/final_video\?trace=/)
  Object.defineProperties(player, {
    videoWidth: { value: 1080 },
    videoHeight: { value: 1920 },
    duration: { value: 104.638 },
  })
  fireEvent.loadedMetadata(player)
  expect(h.rightbar.view.getByText(/(Preview specifications|预览规格).*1080 × 1920 · 104\.6 s/)).toBeTruthy()
  fireEvent.click(h.rightbar.view.getByRole('button', { name: /View final video|查看成片/ }))
  expect(document.activeElement).toBe(player)
  const reads = () => h.works.mock.calls.map(([request]) => request)
  expect(reads().filter(request => request.action === 'detail')).toEqual([
    expect.objectContaining({ action: 'detail', projection: 'basic', workId: '202611040001', version: 1, ownerEpoch: 'epoch-a' }),
    expect.objectContaining({ action: 'detail', projection: 'readiness', workId: '202611040001', version: 1, ownerEpoch: 'epoch-a' }),
  ])
  expect(h.runtime.ctx.sidebarRight.active()?.kind).toBe('videoCard')
  await act(async () => { h.directoryAccess.set({ allowed: true, ownerKey: 'member-b', generation: 2 }) })
  expect(h.runtime.ctx.sidebarRight.openTabs.getSnapshot()).toHaveLength(0)
  expect(h.rightbar.container.querySelector('.bsdr-work-detail')).toBeNull()
})

it('keeps the works table next to the detail and exposes the overview actions outside the scrolling content', async () => {
  const h = await mountCard()
  const open = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  expect(h.rightbar.view.queryByRole('region', { name: /Video cards|视频卡片/ })).toBeNull()
  fireEvent.click(open)
  const versionHistory = await h.rightbar.view.findByRole('button', { name: /Version history|版本记录/ })
  expect(h.panelInfo.getSnapshot().activePanelId).toBe('video-cards')
  expect(h.list.view.getByRole('table')).toBeTruthy()
  expect(open.closest('tr')?.getAttribute('aria-selected')).toBe('true')
  const panel = within(h.rightbar.view.getByRole('region', { name: /Video cards|视频卡片/ }))
  expect(panel.getAllByRole('tab')).toHaveLength(7)
  expect(h.rightbar.view.getByRole('region', { name: /Readiness summary|就绪摘要/ }).textContent).toMatch(/Unknown|未知/)
  expect(versionHistory.closest('footer')).toBeTruthy()
  expect(versionHistory.closest('.bsdr-work-scroll')).toBeNull()
  fireEvent.click(versionHistory)
  expect(document.activeElement).toBe(h.rightbar.view.getByRole('group', { name: /Version$|^版本$/ }))
  expect((h.rightbar.view.getByRole('button', { name: /View final video|查看成片/ }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(h.rightbar.view.getByRole('button', { name: /View publishing results|查看发布结果/ }))
  await waitFor(() => {
    expect(h.rightbar.view.getByRole('tab', { name: /Publishing|发布/ }).getAttribute('aria-selected')).toBe('true')
    expect(h.works).toHaveBeenCalledWith(expect.objectContaining({
      action: 'detail', projection: 'publishing', workId: '202611040001', version: 1,
    }), expect.anything())
  })
  expect(h.works.mock.calls.every(([request]) => ['list', 'detail', 'files'].includes(String(request.action)))).toBe(true)
  const selected = h.runtime.ctx.sidebarRight.active()
  if (!selected) throw new Error('Expected the native sidebar to hold the work card')
  act(() => { h.runtime.ctx.sidebarRight.close(selected.id) })
  expect(h.rightbar.view.queryByRole('region', { name: /Video cards|视频卡片/ })).toBeNull()
  expect(h.panelInfo.getSnapshot().activePanelId).toBe('video-cards')
  expect(h.list.view.getByRole('table')).toBeTruthy()
})

it('shows selected-version evidence across overview, delivery, progress and diagnostics without a publishing call', async () => {
  const h = await mountCard(true, 1, false, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  expect(await h.rightbar.view.findAllByText(/No publication record|暂无发布记录/)).toHaveLength(3)
  fireEvent.click(h.rightbar.view.getByRole('tab', { name: /Delivery|交付/ }))
  const gallery = await h.rightbar.view.findByRole('region', { name:/Verified covers|已核验封面/ })
  expect(h.rightbar.view.queryByText(/The Host recomputed|主程序已按记录重算/)).toBeNull()
  const verifiedFile = h.rightbar.view.getByText('media-output/douyin_vertical.png').closest('details')
  expect(verifiedFile).not.toBeNull()
  expect(verifiedFile?.open).toBe(false)
  expect(verifiedFile?.textContent).toContain('c'.repeat(64))
  expect(Array.from(gallery.querySelectorAll('img'), image => image.getAttribute('src')).sort()).toEqual(
    ['douyin_horizontal','douyin_vertical','kuaishou_horizontal','kuaishou_vertical','wechat_channels_horizontal','wechat_channels_vertical']
      .map(token => '/api/baishang/delivery-results/download/' + token))
  expect(h.rightbar.view.getAllByText(/No publication record|暂无发布记录/)).toHaveLength(3)
  expect(h.rightbar.view.getByRole('region', { name:/Technical QC|技术质检/ })).toBeTruthy()
  expect(h.rightbar.view.getByText(/Subtitle sync|字幕同步/i)).toBeTruthy()
  fireEvent.click(h.rightbar.view.getByRole('tab', { name: /Progress|进度/ }))
  const effects = await h.rightbar.view.findByRole('region', { name:/Recorded operations|操作记录/ })
  expect(effects.querySelectorAll('dt')).toHaveLength(4)
  expect(Array.from(effects.querySelectorAll('dd'), cell => cell.textContent)).toEqual(Array(4).fill('Unknown'))
  fireEvent.click(h.rightbar.view.getByRole('tab', { name: /Diagnostics|诊断/ }))
  expect(await h.rightbar.view.findByText(/Redacted summary|脱敏摘要/)).toBeTruthy()
  expect(h.rightbar.view.getByText(/event-test/)).toBeTruthy()
  expect(h.works.mock.calls.every(([request]) => ['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it.each(['en','zh'])('shows readable progress, availability and newly recorded diagnostic evidence in %s', async language => {
  const h=await mountCard(false,1,false,false,true)
  act(()=>h.runtime.ctx.locale.setLocale(language))
  fireEvent.click(await h.list.view.findByRole('button',{name:/Open full video card|打开完整视频卡片/}))
  fireEvent.click(await h.rightbar.view.findByRole('tab',{name:/Progress|进度/}))
  const localStage=language==='zh' ? '当前阶段: 本地制作完成' : 'Current stage: Local production completed'
  expect(await h.rightbar.view.findByText(localStage)).toBeTruthy()
  expect(h.rightbar.view.getByRole('button',{ name:/Resume collection of the original task|继续原任务收集/i }).title).toMatch(/No original execution|原执行记录/)
  fireEvent.click(h.rightbar.view.getByRole('tab', { name: /Diagnostics|诊断/ }))
  expect(await h.rightbar.view.findByText(/Redacted summary|脱敏摘要/)).toBeTruthy()
  expect(h.rightbar.view.getByText(/event-test/)).toBeTruthy()
  const stage=h.rightbar.view.getByText('UNRECOGNIZED_STAGE').closest('details')
  expect(stage?.open).toBe(false)
  expect(stage?.querySelector('summary')?.textContent).toBe(language==='zh'?'当前阶段: 已记录阶段':'Current stage: Stage recorded')
  fireEvent.click(h.rightbar.view.getByRole('button',{name:/Failures and regression|故障与回归/}))
  expect(h.rightbar.view.getByText(localStage)).toBeTruthy()
  for (const code of ['EXECUTION_BINDING_UNAVAILABLE','NOT_VERIFIED']) {
    const details=h.rightbar.view.getAllByText(code).map(node=>node.closest('details'))
    expect(details.every(detail=>detail && !detail.open && !detail.querySelector('summary')?.textContent?.includes(code))).toBe(true)
  }
  expect(h.works.mock.calls.every(([request]) => ['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it('shows a failed projection on its visible tab, retries it, and collapses original task and repair details', async () => {
  const h=await mountCard(false,2,false,false,true)
  const read=h.works.getMockImplementation()!
  const failOnce=new Set(['readiness','progress'])
  h.works.mockImplementation(async request=>{
    if(request.action==='detail' && failOnce.delete(String(request.projection)))throw Error('READ_FAILED')
    const result=await read(request)
    if(request.action==='detail' && 'work' in result.value && result.value.work)Object.assign(result.value.work.identities,{workOperations:[
      {operationId:'example-repair',requestDigest:'d'.repeat(64),baseVersion:1,resultVersion:2,status:'COMPLETED',
        request:{action:'repair',version:1,operationId:'example-repair',workId:'202611040001',outputDirectory:'/private/work/test',
          targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],coverRevision:{title:'历史修订标题',frameSeconds:0}}}]})
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button',{name:/Open full video card|打开完整视频卡片/}))
  const retry=async()=>fireEvent.click(await h.rightbar.view.findByRole('button',{name:/^Retry$|^重试$/}))
  await retry()
  fireEvent.click(h.rightbar.view.getByRole('tab',{name:/Diagnostics|诊断/}))
  expect(h.rightbar.view.queryByText(/This task has no recorded diagnostics|本任务没有已记录诊断/)).toBeNull()
  await retry()
  expect(await h.rightbar.view.findByText(/event-test/)).toBeTruthy()
  fireEvent.click(h.rightbar.view.getByRole('button',{name:/Failures and regression|故障与回归/}))
  const item=await h.rightbar.view.findByText(/^V1 → V2/)
  expect(item.tagName).toBe('SUMMARY')
  const row=item.closest('details')!
  expect(row.open).toBe(false)
  fireEvent.click(item)
  expect(row.open).toBe(true)
  expect(row.textContent).toContain('历史修订标题')
  expect(row.textContent).not.toContain('/private/work/test')
  fireEvent.click(h.rightbar.view.getByRole('tab',{name:/Progress|进度/}))
  const original=h.rightbar.view.getByText(/task-test/).closest('details')
  expect(original?.open).toBe(false)
  expect(h.works.mock.calls.every(([request])=>['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it('opens the original conversation with an unsent, version-bound publication draft', async () => {
  const h = await mountCard(false, 1, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  fireEvent.click(await h.rightbar.view.findByRole('tab', { name: /Publishing|发布/ }))
  const edit = await h.rightbar.view.findByRole('button', { name: /Edit publication in the original conversation|在原对话修改发布内容/ })
  const platformRow = edit.closest('li')!
  expect(within(platformRow).queryAllByText(/^(Unknown|未知)$/)).toHaveLength(0)
  const details = within(platformRow).getByText(/Publication details|发布详情/).closest('details')
  expect(details).not.toBeNull()
  expect(details?.open).toBe(false)
  const readAt = h.rightbar.view.getByLabelText(/Publication records last read|发布记录最近读取/)
  expect(Number.isFinite(Date.parse(readAt.getAttribute('datetime') ?? ''))).toBe(true)
  expect(h.rightbar.view.getByText('原短标题')).toBeTruthy()
  expect(h.openSession).not.toHaveBeenCalled()
  fireEvent.click(edit)
  await waitFor(() => {
    expect(h.openSession).toHaveBeenCalledExactlyOnceWith(SESSION, expect.anything(), {
      prompt: expect.stringMatching(/202611040001.*V1[\s\S]*视频号[\s\S]*原短标题[\s\S]*原正文/),
      whenDraftExists: 'append',
    })
  })
  expect(h.works.mock.calls.filter(([request]) => request.action === 'sourceConversation')).toHaveLength(2)
  expect(h.works.mock.calls.every(([request]) => ['list', 'detail', 'files', 'sourceConversation'].includes(String(request.action)))).toBe(true)
})

it('refocuses the viewed version and returns to its conversation from the work list', async () => {
  const h = await mountCard(false, 2, true)
  const open = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  fireEvent.click(open)
  await h.rightbar.view.findByText(/202611040001-V2/)
  act(() => h.runtime.ctx.sidebarRight.toggleExpanded())
  expect(h.runtime.ctx.sidebarRight.isExpanded()).toBe(false)
  fireEvent.click(open)
  expect(h.runtime.ctx.sidebarRight.isExpanded()).toBe(true)
  const historical = await h.rightbar.view.findByRole('button', { name: /^V1 ·/ })
  fireEvent.click(historical)
  await h.rightbar.view.findByText(/202611040001-V1/)
  const reads=h.works.mock.calls.filter(([q])=>q.action==='detail').length
  fireEvent.click(open)
  expect(h.rightbar.view.getByText(/202611040001-V1/)).toBeTruthy()
  expect(h.works.mock.calls.filter(([q])=>q.action==='detail')).toHaveLength(reads)
  expect(h.list.view.queryByText(/Opens in the right pane|打开后在右侧查看/)).toBeNull()
  fireEvent.click(h.list.view.getByRole('button',{name:/Return to conversation|返回关联对话/}))
  await waitFor(()=>expect(h.works.mock.calls.filter(([q])=>q.action==='sourceConversation').at(-1)?.[0]).toMatchObject({workId:'202611040001',version:1}))
  fireEvent.click(h.rightbar.view.getByRole('button',{name:/^V2 ·/}))
  await h.rightbar.view.findByText(/202611040001-V2/)
  expect(h.runtime.ctx.sidebarRight.openTabs.getSnapshot().filter(tab => tab.kind === 'videoCard')).toHaveLength(1)
})

it('preserves unsent subtitle and music drafts across version changes and closing the card', async () => {
  const h = await mountCard(false, 2, false, true)
  const open = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  const panel = h.rightbar.view
  fireEvent.click(open)
  await panel.findByText(/202611040001-V2/)
  const volume = () => panel.getByRole<HTMLInputElement>('slider', { name: /Music volume|音乐音量/ })
  fireEvent.change(volume(), { target: { value: '0.7' } })
  const proofread = () => panel.getByRole('tab', { name: /Proofread|校对/ })
  fireEvent.click(proofread())
  const word = async () => {
    const timeline=within(await panel.findByRole('group', {name:/Subtitle timeline|字幕时间轴/}))
    const input=timeline.queryByRole<HTMLInputElement>('textbox', {name:/Edit sentence|编辑整句/})
    if(input) return input
    fireEvent.click(await timeline.findByRole('button',{name:/原字幕第一句|字幕草稿/}))
    return timeline.getByRole<HTMLInputElement>('textbox', {name:/Edit sentence|编辑整句/})
  }
  fireEvent.change(await word(), { target: { value: '字幕草稿' } })
  fireEvent.click(panel.getByRole('button', { name: /^V1 ·/ }))
  await panel.findByText(/202611040001-V1/)
  expect((await word()).value).toBe('原字幕第一句')
  fireEvent.click(panel.getByRole('button', { name: /^V2 ·/ }))
  await panel.findByText(/202611040001-V2/)
  expect((await word()).value).toBe('字幕草稿')
  const tab = h.runtime.ctx.sidebarRight.active()
  if (!tab || tab.kind !== 'videoCard') throw new Error('Expected video card')
  act(() => h.runtime.ctx.sidebarRight.closeIn(SESSION, tab.id))
  expect(h.runtime.ctx.sidebarRight.openTabs.getSnapshot().some(item => item.tabId === tab.id)).toBe(false)
  fireEvent.click(open)
  await panel.findByText(/202611040001-V2/)
  fireEvent.click(await panel.findByRole('tab', { name: /Overview|总览/ }))
  expect((await panel.findByRole<HTMLInputElement>('slider', { name: /Music volume|音乐音量/ })).value).toBe('0.7')
  fireEvent.click(panel.getByRole('button', { name: /Discard music draft|放弃音乐草稿/ }))
  expect(volume().value).toBe('1')
  fireEvent.click(proofread())
  expect((await word()).value).toBe('字幕草稿')
  fireEvent.click(panel.getByRole('button', { name: /Discard subtitle draft|放弃字幕草稿/ }))
  expect((await word()).value).toBe('原字幕第一句')
  expect(h.works.mock.calls.every(([request]) => ['list', 'detail', 'files'].includes(String(request.action)))).toBe(true)
})

it('uses the verified inherited full-length browser preview on the cover-only proofreading tab', async () => {
  const h = await mountCard(true, 4, false, true, false, true)
  fireEvent.click(await h.list.view.findByRole('button', {name:/Open full video card|打开完整视频卡片/}))
  await h.rightbar.view.findByText(/202611040001-V4/)
  fireEvent.click(h.rightbar.view.getByRole('tab', {name:/Proofread|校对/}))
  await h.rightbar.view.findByRole('group', {name:/Subtitle timeline|字幕时间轴/})
  const preview = await h.rightbar.view.findByRole('region', {name:/Segment preview|当前片段预览/})
  await waitFor(() => expect(preview.querySelector('video')?.getAttribute('src'))
    .toMatch(/^\/api\/baishang\/delivery-results\/download\/preview_video\?trace=/))
})

it('keeps five completed versions compact and displays the selected subtitle segment beside the preview', async () => {
  const h = await mountCard(false, 5, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const v4 = await panel.findByRole('button', { name: /^V4 ·/ })
  expect(v4.textContent).toBe('V4')
  fireEvent.click(v4)
  await panel.findByText(/202611040001-V4/)
  fireEvent.click(panel.getByRole('tab', { name: /Proofread|校对/ }))
  const segments = await panel.findByRole('group', { name: /Subtitle timeline|字幕时间轴/ })
  expect(within(segments).getAllByRole('button')).toHaveLength(2)
  fireEvent.click(within(segments).getByRole('button',{name:/原字幕第一句/}))
  const edit = () => within(segments).getByRole<HTMLInputElement>('textbox', {name:/Edit sentence|编辑整句/})
  const preview = within(panel.getByRole('region', {name:/Segment preview|当前片段预览/}))
  expect(edit().value).toBe('原字幕第一句')
  fireEvent.change(edit(),{target:{value:'原字幕改动'}})
  expect(preview.getByText('原字幕改动', {selector:'p'})).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: /Before|修改前/i }))
  expect(preview.getByText('原字幕第一句',{selector:'p'})).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: /After|修改后/i }))
  expect(preview.getByText('原字幕改动',{selector:'p'})).toBeTruthy()
  fireEvent.click(within(segments).getByRole('button',{name:/第二句/}))
  expect(edit().value).toBe('第二句')
  fireEvent.click(within(segments).getByRole('button',{name:/原字幕改动/}))
  expect(edit().value).toBe('原字幕改动')
  expect(h.works.mock.calls.every(([req]) => ['list', 'detail', 'files', 'sourceConversation'].includes(String(req.action)))).toBe(true)
})

it('edits three burned cues inline, splits on the spoken word boundary, and submits only two timed rows', async () => {
  const h = await mountCard(false, 5, false, true, false, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const panel = h.rightbar.view
  fireEvent.click(await panel.findByRole('tab', { name: /Proofread|校对/ }))
  const timeline = within(await panel.findByRole('group', { name: /Subtitle timeline|字幕时间轴/ }))
  fireEvent.click(timeline.getByRole('button', {name:/剪辑、视频、发布/}))
  const edit = () => timeline.getByRole<HTMLInputElement>('textbox', {name:/Edit sentence|编辑整句/})
  expect(edit().value).toBe('剪辑、视频、发布')
  const advanced=panel.getByText(/Edit individual words|逐词校对/).closest('details')
  expect(advanced?.open).toBe(false)
  const merge = () => fireEvent.click(panel.getByRole('button', {name:/Merge with next|与下行合并/}))
  merge()
  merge()
  const left = '剪辑视频、发布视频', right = '运营视频号跟抖音号'
  fireEvent.change(edit(), {target:{value:left + right}})
  edit().setSelectionRange(left.length,left.length)
  fireEvent.keyDown(edit(), {key:'Enter',isComposing:true,keyCode:229})
  expect(edit().value).toBe(left+right)
  fireEvent.keyDown(edit(), {key:'Enter'})
  expect(edit().value).toBe(right)
  expect(timeline.getByText('0:09.513–0:10.893')).toBeTruthy()
  fireEvent.click(panel.getByRole('button', {name:/Delete row|删除此行/}))
  expect(timeline.queryByDisplayValue(right)).toBeNull()
  fireEvent.click(panel.getByRole('button', {name:/Undo edit|撤销修改/}))
  expect(timeline.queryByText(right) ?? timeline.queryByDisplayValue(right)).toBeTruthy()
  expect(h.works.mock.calls.every(([req]) => ['list','detail','files','sourceConversation'].includes(String(req.action)))).toBe(true)
  fireEvent.click(panel.getByRole('button',{name:/Save corrections and rebuild|保存字幕修正/i}))
  await waitFor(()=>expect(h.works.mock.calls.map(([req])=>req).find(req=>req.action==='reviseSubtitle')?.replacements)
    .toEqual([{wordIndex:0,endWordIndex:4,text:left},{wordIndex:5,endWordIndex:9,text:right}]))
  await panel.findByText(/202611040001-V6/)
})

it('retains the optional word-level correction path and its original request shape', async () => {
  const h=await mountCard(false,5,false,true,false,false,true)
  fireEvent.click(await h.list.view.findByRole('button',{name:/Open full video card|打开完整视频卡片/}))
  const p=h.rightbar.view
  fireEvent.click(await p.findByRole('tab',{name:/Proofread|校对/}))
  const details=(await p.findByText(/Edit individual words|逐词校对/)).closest('details')!
  fireEvent.click(details.querySelector('summary')!)
  const word=within(details).getByRole('textbox',{name:/Word 1$|字幕词 1$/})
  fireEvent.change(word,{target:{value:'剪辑'}})
  fireEvent.click(p.getByRole('button',{name:/Save corrections and rebuild|保存字幕修正/i}))
  await waitFor(()=>expect(h.works.mock.calls.map(([req])=>req).find(req=>req.action==='reviseSubtitle')?.replacements)
    .toEqual([{wordIndex:0,text:'剪辑'}]))
})

it('can correct the sentence after an unmappable word edit was rejected before reservation', async () => {
  const h=await mountCard(false,5,false,true,false,false,true,true)
  const p=h.rightbar.view
  fireEvent.click(await h.list.view.findByRole('button',{name:/Open full video card|打开完整视频卡片/}))
  fireEvent.click(await p.findByRole('tab',{name:/Proofread|校对/}))
  const advanced=(await p.findByText(/Edit individual words|逐词校对/)).closest('details')!
  fireEvent.click(advanced.querySelector('summary')!)
  fireEvent.change(within(advanced).getByRole('textbox',{name:/Word 1$|字幕词 1$/}),{target:{value:'剪片'}})
  const submit=()=>fireEvent.click(p.getByRole('button',{name:/Save corrections and rebuild|保存字幕修正/i}))
  submit()
  await p.findByText(/This sentence was rewritten|这行已整句改写/)
  fireEvent.click(p.getByRole('button',{name:/Discard subtitle draft|放弃字幕草稿/}))
  const lines=within(await p.findByRole('group',{name:/Subtitle timeline|字幕时间轴/}))
  fireEvent.click(lines.getByRole('button',{name:/剪辑、视频、发布/}))
  fireEvent.change(lines.getByRole('textbox',{name:/Edit sentence|编辑整句/}),{target:{value:'剪辑视频'}})
  submit()
  await p.findByText(/202611040001-V6/)
})


it('applies the frozen eight-character limit and lets a rejected draft be corrected before reservation', async () => {
  const h=await mountCard(false,5,false,true,false,false,true,true,8), p=h.rightbar.view
  fireEvent.click(await h.list.view.findByRole('button',{name:/Open full video card|打开完整视频卡片/}))
  fireEvent.click(await p.findByRole('tab',{name:/Proofread|校对/}))
  const timeline=within(await p.findByRole('group',{name:/Subtitle timeline|字幕时间轴/}))
  fireEvent.click(timeline.getByRole('button',{name:/剪辑、视频、发布/}))
  const edit=()=>timeline.getByRole<HTMLInputElement>('textbox',{name:/Edit sentence|编辑整句/})
  const submit=()=>p.getByRole<HTMLButtonElement>('button',{name:/Save corrections and rebuild|保存字幕修正/i})
  fireEvent.change(edit(),{target:{value:'一二三四五六七八九'}})
  expect(edit().getAttribute('aria-invalid')).toBe('true')
  expect(submit().disabled).toBe(true)
  expect(p.getByRole('alert').textContent).toMatch(/8/)
  expect(h.works.mock.calls.filter(([r])=>r.action==='reviseSubtitle')).toHaveLength(0)
  fireEvent.change(edit(),{target:{value:'首次拒绝'}})
  fireEvent.click(submit())
  await p.findByRole('alert')
  expect(edit().value).toBe('首次拒绝')
  fireEvent.change(edit(),{target:{value:'一二三四五六七八'}})
  fireEvent.click(submit())
  await p.findByText(/202611040001-V6/)
  const sent=h.works.mock.calls.map(([r])=>r).filter(r=>r.action==='reviseSubtitle')
  expect(sent.map(r=>(r.replacements as {text:string}[])[0]?.text)).toEqual(['首次拒绝','一二三四五六七八'])
  expect(sent[0]?.operationId).not.toBe(sent[1]?.operationId)
})
