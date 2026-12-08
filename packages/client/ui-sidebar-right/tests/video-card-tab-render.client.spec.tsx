// @vitest-environment jsdom
/** Normal list click -> Sidebar controller -> production TabSlot -> registered card renderer. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import type { Context } from '@deepseek-ai/cordis'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore, createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import originalCaptions from '../../../../tests/migration/fixtures/authored-cues-v3.json' with { type: 'json' }
import { deriveAuthoredCueTimeline } from '../../../settings/video-settings/src/authored-cue-timeline.js'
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

const SESSION = 'card-render-session' as SessionId
// T6-PRELOAD-01 (r5): the works channel carries the reads of the card and the one note of the
// target. The note is a write of the member and never a file read: the two are counted apart.
const readCalls = (calls: any[]) => calls.filter(([request]) => request?.action !== 'rememberTarget')
const runtimes: SlotTestRuntime[] = []
let animations: PropertyDescriptor | undefined
beforeEach(() => {
  window.localStorage.clear()
  animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations')
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
})
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  vi.restoreAllMocks()
  if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations)
  else Reflect.deleteProperty(Element.prototype, 'getAnimations')
})

async function mountCard(
  withVideo = false,
  currentVersion = 1,
  withSource = false,
  withDrafts = false,
  withEvidence = false,
  inheritedPreview = false,
  sentenceSample = false,
  rewritten = false,
  lineLimit?: number,
  sourcePostprocessFailed: boolean | { sha256: string; seconds: number } = false,
  coverCount = 6,
) {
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
    ['vertical','horizontal'].map((orientation) => {
      const token = platform + '_' + orientation
      return { name: token + '.png', kind: 'image', declarationKind:'cover', role: 'cover', platform, orientation, mime: 'image/png',
        sha256: 'c'.repeat(64), relativePath: 'media-output/' + token + '.png', token,
        downloadUrl: '/api/baishang/delivery-results/download/' + token }
    })).slice(0, coverCount) : []
  const browserPreview = { name:'after.mp4', kind:'preview', role:'other', artifactRole:'after-editing-video', parentSha256:'a'.repeat(64),
    mime:'video/mp4', sha256:'d'.repeat(64), relativePath:'media-output/parent/after.mp4', token:'preview_video',
    downloadUrl:'/api/baishang/delivery-results/download/preview_video' }
  const files = [...(inheritedPreview ? [browserPreview] : []), ...(withVideo ? [{ name: 'final.mp4', kind: 'video', role:'video', mime: 'video/mp4', sha256: 'a'.repeat(64),
    relativePath: 'media-output/final.mp4', token: 'final_video', downloadUrl: '/api/baishang/delivery-results/download/final_video' }] : []), ...covers,
  ...covers.map(cover=>({ ...cover, declarationKind:'preview', relativePath:cover.relativePath+'.preview.png', token:cover.token+'_preview',
    downloadUrl:cover.downloadUrl+'_preview' }))]
  const works = vi.fn(async (request: Record<string, unknown>) => {
    const value = { ok: true, action: request.action, ownerKey: 'member-a', ownerEpoch: request.action === 'resumeGeneration' ? 'member-a' : 'epoch-a' }
    if (request.action === 'list') return { ok: true, value: { ...value, items: [item], nextCursor: null } }
    if (request.action === 'sourceConversation') return { ok: true, value: { ...value,
      workId: request.workId, version: request.version, sourceConversation: withSource
        ? { status: 'available', sessionId: SESSION, workspace: { workspaceId: 'w', path: '/work' } }
        : { status: 'unbound' } } }
    if (request.action === 'detail') return { ok: true, value: { ...value, work: { ...item,
      selectedVersion: request.version, versions, identities: { workOperations:[] },
      ...(sourcePostprocessFailed && request.version === 1 ? { postprocess: { workId: item.workId,
        sourceVersion: 1, state: 'FAILED', retryAvailable: true,
        ...(typeof sourcePostprocessFailed === 'object' ? { coverFrame:sourcePostprocessFailed } : {}) } } : {}),
      progress: { stage: withEvidence ? 'LOCAL_RENDER_COMPLETED' : null,
        actions: sourcePostprocessFailed ? [{ action:'resumeGeneration',enabled:true }] : withDrafts ? [{ action: 'repair', enabled: true }, { action: 'reviseSubtitle', enabled: true }]
          : withEvidence ? [{ action:'resumeGeneration', enabled:false, reason:'EXECUTION_BINDING_UNAVAILABLE' }] : [] },
      ...(withEvidence ? { diagnostics: { items: request.projection==='progress' ? [{ category:'environment', kind:'environment', code:'CONNECTION_FAILED',
        eventId:'event-test', at:'2026-11-27T08:00:00Z', details:{ stage:'UNRECOGNIZED_STAGE' } }] : [] }, sourceTaskId:'task-test' } : {}),
      proofread: { transcripts: [], checks: withEvidence ? [{ code:'字幕同步',state:'unknown',reason:'NOT_VERIFIED' }] : [], words: [], ...(withDrafts && request.projection === 'proofreading' ? {
        state: 'available', ...(lineLimit && { maxCharsPerLine:lineLimit }), sourceSha256: 'a'.repeat(64), ...(inheritedPreview && { playbackSha256:'a'.repeat(64) }), transcriptSha256s: ['b'.repeat(64)],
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
          cues: [{ index:0,start:6.853,end:8.833,text:'剪辑、视频、发布',wordIndices:[0,1,2] },
            { index:1,start:8.833,end:9.633,text:'视频、运营',wordIndices:[3,4,5,6] },
            { index:2,start:9.633,end:10.893,text:'视频号跟抖音号',wordIndices:[7,8,9] }],
        } : {}),
      } : {}) },
      delivery: { artifacts: files },
      ...(withDrafts ? { sourceSessionAvailable: true, sourceSessionId: SESSION,
        snapshot: { task: { sessionId: SESSION, taskId: 'task' }, targets: [{ kind: 'editing' }],
          styles: { editing: { audio: { music: { mode: 'selected', sourceId: 'bgm', volume: 1 } } } } } } : {}),
      ...(withSource ? { publishing: { reason: 'NO_PUBLICATION_EVIDENCE', items: [],
        plannedCopy: { wechat_channels: { title: '原短标题', description: '原正文' } } } } : {}) } } }
    if (request.action === 'repair' && coverCount < 6) return { ok:true,value:{ ...value,result:{ work_id:item.workId,version:currentVersion+1 } } }
    if (request.action === 'resumeGeneration' && sourcePostprocessFailed) return {
      ok: true, value: { ...value, result: { work_id: item.workId, version: 2 } },
    }
    // T6-PRELOAD-01 (r5): the works channel carries the note of the target that the member is
    // reminded of. It is a write of the member, not a read of the card, and it is counted apart.
    if (request.action === 'rememberTarget') return { ok: true, value: { ...value, action: 'rememberTarget',
      workId: request.workId, version: request.version, sessionId: request.sessionId } }
    if (request.action === 'files') return { ok: true, value: { ...value, workId: request.workId,
      version: request.version, files } }
    if (rewritten && request.action==='reviseSubtitle' && (request.replacements as { endWordIndex?:number }[])[0]?.endWordIndex===undefined)
      return { ok:true,value:{ ok:false,error:{ code:'SUBTITLE_SENTENCE_REVISION_REQUIRED' } } }
    if (rewritten && lineLimit && request.action==='reviseSubtitle' && (request.replacements as { text:string }[])[0]?.text==='首次拒绝')
      return { ok:true,value:{ ok:false,error:{ code:'SUBTITLE_CUE_TEXT_TOO_LONG' } } }
    if (sentenceSample && request.action==='reviseSubtitle')
      return { ok:true,value:{ ...value,result:{ work_id:request.workId,version:6 } } }
    throw new Error(`Unexpected Host mutation: ${JSON.stringify(request.action)}`)
  })
  const execute = vi.fn(async (sessionId: string, command: string) => {
    expect(sessionId).toBe(SESSION)
    expect(command.startsWith('/proofread-video ')).toBe(true)
    const payload: unknown = JSON.parse(command.slice('/proofread-video '.length))
    assert(payload && typeof payload === 'object' && 'request' in payload && 'publish' in payload)
    const { request, publish } = payload
    assert(request && typeof request === 'object' && 'version' in request && typeof request.version === 'number'
      && 'workId' in request && 'operationId' in request)
    const reply = await works(request)
    if (!reply.value.ok) return { ok:true, value:{ result:{ kind:'error',text:'SUBTITLE_SENTENCE_REVISION_REQUIRED' } } }
    return { ok:true,value:{ result:{ kind:'success',text:JSON.stringify({ ownerKey:'member-a',sessionId,
      baseVersion:request.version,version:request.version+1,workId:request.workId,operationId:request.operationId,
      status:'COMPLETED',publication:publish?'SELECT_PLATFORMS':'NONE' }) } } }
  })
  runtime.remote.provideNamespaces({ schedule: {}, commands: { execute }, videoSettings: {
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
  return { runtime, rightbar, list, works, execute, directoryAccess, panelInfo, openSession }
}

it('offers only the visible version of a same-member work from its source conversation', async () => {
  const h = await mountCard(true, 2, true, true)
  const read = (id: SessionId) => h.runtime.ctx.get('conversationWorkReference')?.read(id, '继续剪辑')
  expect(read(SESSION)).toBeUndefined()
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  await waitFor(() => { expect(read(SESSION)).toBe('当前作品：202611040001 V2') })
  expect(read('other' as SessionId)).toBeUndefined()
  act(() => { h.directoryAccess.set({ allowed: true, ownerKey: 'member-b', generation: 2 }) })
  expect(read(SESSION)).toBeUndefined()
})

it('opens the full work card through its registered body and title instead of the unavailable fallback', async () => {
  const h = await mountCard(true,1,true,true,false,true)
  const button = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  fireEvent.click(button)
  await waitFor(() => {
    expect(h.rightbar.container.querySelector('[data-sidebar-right-unavailable]')).toBeNull()
    expect(h.rightbar.container.querySelector('.bsdr-work-detail')).not.toBeNull()
  })
  expect(h.rightbar.container.textContent).toContain('202611040001-V1')
  expect(h.rightbar.container.querySelector('[data-slot-error]')).toBeNull()
  const preview=await h.rightbar.view.findByRole('region',{ name:/Segment preview|当前片段预览/ })
  await waitFor(()=>{
    expect(preview.querySelector('video')?.getAttribute('src')).toMatch(/\/preview_video\?trace=/)
  })
  const reads = h.works.mock.calls.map(([request])=>request).filter(request=>request.action==='detail')
  expect(reads.map(r=>r.projection).sort()).toEqual(['basic','proofreading','publishing'])
  expect(reads.every(r=>r.workId==='202611040001' && r.version===1 && r.ownerEpoch==='epoch-a')).toBe(true)
  expect(h.runtime.ctx.sidebarRight.active()?.kind).toBe('videoCard')
  await act(async () => { h.directoryAccess.set({ allowed: true, ownerKey: 'member-b', generation: 2 }) })
  expect(h.runtime.ctx.sidebarRight.openTabs.getSnapshot()).toHaveLength(0)
  expect(h.rightbar.container.querySelector('.bsdr-work-detail')).toBeNull()
})

it('makes subtitles and covers from the displayed original frame without submitting a new generation', async () => {
  const h = await mountCard(true, 1, true, false, false, false, false, false, undefined, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const button = await panel.findByRole('button', { name: /Make subtitles and covers with this frame|用当前画面制作字幕和封面/ })
  const player = h.rightbar.container.querySelector('video')!
  Object.defineProperty(player, 'duration', { configurable:true, value:6.08 })
  player.currentTime = 6.08
  fireEvent.loadedMetadata(player)
  fireEvent.click(button)
  expect(h.works.mock.calls.some(([r]) => r.action === 'resumeGeneration')).toBe(false)
  player.currentTime = 3.45
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => {
    expect(h.works.mock.calls.filter(([r]) => r.action === 'resumeGeneration')).toHaveLength(1)
  })
  expect(h.works.mock.calls.find(([r]) => r.action === 'resumeGeneration')?.[0]).toMatchObject({
    workId:'202611040001', version:1, coverFrame:{ sha256:'a'.repeat(64), seconds:3.45 },
  })
  await waitFor(() => {
    expect(h.works.mock.calls.some(([r]) => r.action === 'detail' && r.version === 2)).toBe(true)
  })
  expect(h.execute).not.toHaveBeenCalled()
})

it('continues the registered local postprocess on the original selected frame after reopening the card', async () => {
  const coverFrame = { sha256:'a'.repeat(64), seconds:3.08 }
  const h = await mountCard(true, 1, true, false, false, false, false, false, undefined, coverFrame)
  fireEvent.click(await h.list.view.findByRole('button', { name:/Open full video card|打开完整视频卡片/ }))
  const resume = await h.rightbar.view.findByRole('button', { name:/Continue with the saved frame|用已选画面继续制作/ })
  fireEvent.click(resume)
  fireEvent.click(resume)
  await waitFor(() => {
    expect(h.works.mock.calls.filter(([r])=>r.action === 'resumeGeneration')).toHaveLength(1)
  })
  expect(h.works.mock.calls.find(([r])=>r.action === 'resumeGeneration')?.[0]).toMatchObject({ version:1,coverFrame })
  await waitFor(() => {
    expect(h.works.mock.calls.some(([r])=>r.action === 'detail' && r.version === 2)).toBe(true)
  })
  expect(h.execute).not.toHaveBeenCalled()
})

it('completes only missing platform covers from the selected work without a new chat or generation', async () => {
  const h = await mountCard(true, 2, true, true, true, false, false, false, undefined, false, 1)
  fireEvent.click(await h.list.view.findByRole('button', { name:/Open full video card|打开完整视频卡片/ }))
  const button = await h.rightbar.view.findByRole('button', { name:/Complete platform covers|补齐三平台封面/ })
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => {
    expect(h.works.mock.calls.filter(([r])=>r.action==='repair')).toHaveLength(1)
  })
  const request = h.works.mock.calls.find(([r])=>r.action==='repair')![0]
  expect(request).toMatchObject({ workId:'202611040001',version:2,coverRevision:{},targets:[
    { kind:'cover',platform:'douyin',orientation:'horizontal' },
    { kind:'cover',platform:'wechat_channels',orientation:'vertical' },
    { kind:'cover',platform:'wechat_channels',orientation:'horizontal' },
    { kind:'cover',platform:'kuaishou',orientation:'vertical' },
    { kind:'cover',platform:'kuaishou',orientation:'horizontal' },
  ] })
  await waitFor(() => {
    expect(h.works.mock.calls.some(([r])=>r.action==='detail' && r.version===3)).toBe(true)
  })
  expect(h.execute).not.toHaveBeenCalled()
})

it.each(['original','partial','unrelated','ambiguous'])('reconciles only the recorded pending cover repair: %s', async (mode)=>{
  const h=await mountCard(true,2,true,true,true,false,false,false,undefined,false,1)
  const targets=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({ kind:'cover',platform,orientation }))).slice(1).reverse()
  const original={ action:'repair',workId:'202611040001',version:2,operationId:'covers-v2-6faces-retry',
    targets:mode==='partial'?targets.slice(1):targets,coverRevision:{ title:'客户到了',subtitle:'大陈马上来',frameSeconds:3 },
    ...(mode==='unrelated'?{ draftRefs:[{ draftId:'other',version:1 }] }:{}) }
  const operation={ operationId:original.operationId,baseVersion:2,resultVersion:3,status:'PROCESSING',requestDigest:'c'.repeat(64),request:original }
  const read=h.works.getMockImplementation()!
  h.works.mockImplementation(async (request)=>{
    const result=await read(request)
    if(request.action==='detail' && 'work' in result.value && result.value.work){
      const work=result.value.work
      Object.assign(work,{ versions:[...work.versions,{ version:3,status:'PROCESSING' }],
        identities:{ workOperations:mode==='ambiguous'?[operation,operation]:[operation] } })
    }
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const panel=h.rightbar.view
  await panel.findAllByRole('img',{ name:/抖音/ })
  const label=/Continue checking existing covers|继续核对已有封面/
  if(mode==='original'){
    const button=await panel.findByRole('button',{ name:label })
    fireEvent.click(button);fireEvent.click(button)
    await waitFor(()=>{
      expect(h.works.mock.calls.filter(([r])=>r.action==='repair')).toHaveLength(1)
    })
    expect(h.works.mock.calls.find(([r])=>r.action==='repair')![0]).toEqual({ ...original,ownerEpoch:'epoch-a',recoveryOnly:true })
    await waitFor(()=>{
      expect(h.works.mock.calls.some(([r])=>r.action==='detail' && r.version===3)).toBe(true)
    })
  } else {
    expect(panel.queryByRole('button',{ name:label })).toBeNull()
    expect(panel.queryByRole('button',{ name:/Complete platform covers|补齐三平台封面/ })).toBeNull()
    expect(h.works.mock.calls.some(([r])=>r.action==='repair')).toBe(false)
  }
  expect(h.execute).not.toHaveBeenCalled()
})

it.each(['same-master','generation-parent','different-master','wrong-parent'])('previews a missing original cover only from the verified parent: %s',async (mode)=>{
  const h=await mountCard(true,3,true,true,true,false,false,false,undefined,false,6)
  const targets=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({ kind:'cover',platform,orientation }))).slice(1)
  const original={ action:'repair',workId:'202611040001',version:2,operationId:'covers-v2-6faces-retry',targets,coverRevision:{ title:'客户到了',frameSeconds:3 } }
  const operation={ operationId:original.operationId,baseVersion:2,resultVersion:3,status:'COMPLETED',requestDigest:'d'.repeat(64),request:original }
  const read=h.works.getMockImplementation()!
  h.works.mockImplementation(async (request)=>{
    const result=await read(request)
    const parent=request.version===2
    if (parent && mode === 'generation-parent' && 'ownerKey' in result.value) result.value.ownerEpoch = result.value.ownerKey
    const visible=(file:{ kind: string; platform?:string; orientation?:string })=>!file.platform||((file.platform==='douyin'&&file.orientation==='vertical')===parent)
    if(request.action==='detail' && 'work' in result.value && result.value.work){
      const work=result.value.work
      Object.assign(work,{ identities:{ workOperations:[operation] },delivery:{ artifacts:work.delivery.artifacts.filter(visible) } })
      if(parent&&mode==='wrong-parent')work.workId='another-work'
    }
    if(request.action==='files' && 'files' in result.value && result.value.files){
      Reflect.deleteProperty(result.value,'workId');Reflect.deleteProperty(result.value,'version')
      result.value.files=result.value.files.filter(visible).map(f=>parent && mode==='different-master' && f.kind==='video'?{ ...f,sha256:'f'.repeat(64) }:f)
    }
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const panel=h.rightbar.view
  await waitFor(()=>{
    expect(h.works.mock.calls.some(([r])=>r.action==='detail'&&r.version===2)).toBe(true)
  })
  const label=/View unchanged cover from V2|查看 V2 未改动的封面/
  if(mode==='same-master'||mode==='generation-parent'){
    const button=await panel.findByRole('button',{ name:label })
    fireEvent.click(button)
    const image=await panel.findByRole('img',{ name:/V2.*抖音/ })
    const open=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({ ok:true })))
    fireEvent.click(image)
    await waitFor(()=>{
      expect(open).toHaveBeenCalledTimes(1)
    })
    const body = open.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new Error('missing cover open request')
    expect(JSON.parse(body)).toEqual({ action:'open',token:'douyin_vertical' })
    const download=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
    fireEvent.click(panel.getByRole('button',{ name:/Export V2 cover|导出 V2 封面/ }))
    await waitFor(()=>{
      expect(download).toHaveBeenCalledTimes(1)
    })
    expect(download.mock.contexts[0]).toHaveProperty('href', expect.stringContaining('/download/douyin_vertical'))
    download.mockRestore()
    expect(h.works.mock.calls.filter(([r])=>r.action==='files'&&r.version===2).length).toBeGreaterThan(1)
  } else expect(panel.queryByRole('button',{ name:label })).toBeNull()
  expect(readCalls(h.works.mock.calls).every(([r])=>['list','detail','files'].includes(String(r.action)))).toBe(true)
})

it('keeps the works table next to the detail and exposes all three proofreading actions outside the scrolling content', async () => {
  const h = await mountCard()
  const open = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  expect(h.rightbar.view.queryByRole('region', { name: /Video cards|视频卡片/ })).toBeNull()
  fireEvent.click(open)
  const card=within(await h.rightbar.view.findByRole('region', { name:/Video cards|视频卡片/ }))
  expect(h.panelInfo.getSnapshot().activePanelId).toBe('video-cards')
  expect(h.list.view.getByRole('table')).toBeTruthy()
  expect(open.closest('tr')?.getAttribute('aria-selected')).toBe('true')
  expect(card.queryByRole('tablist')).toBeNull()
  expect(card.getByRole('group',{ name:/Version$|^版本$/ })).toBeTruthy()
  for(const action of ['Save corrections only','Save and produce','Save, produce and publish']){
    const button=card.getByRole('button',{ name:action })
    expect(button.closest('footer')).toBeTruthy()
    expect(button.closest('.bsdr-work-scroll')).toBeNull()
  }
  await h.rightbar.view.findAllByText(/No publication record|暂无发布记录/)
  expect(readCalls(h.works.mock.calls).every(([request]) => ['list', 'detail', 'files'].includes(String(request.action)))).toBe(true)
  const selected = h.runtime.ctx.sidebarRight.active()
  if (!selected) throw new Error('Expected the native sidebar to hold the work card')
  act(() => { h.runtime.ctx.sidebarRight.close(selected.id) })
  expect(h.rightbar.view.queryByRole('region', { name: /Video cards|视频卡片/ })).toBeNull()
  expect(h.panelInfo.getSnapshot().activePanelId).toBe('video-cards')
  expect(h.list.view.getByRole('table')).toBeTruthy()
})

it('shows selected-version evidence on the unified proofreading page without a publishing call', async () => {
  const h = await mountCard(true, 1, false, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  expect(await h.rightbar.view.findAllByText(/No publication record|暂无发布记录/)).toHaveLength(3)
  const gallery = await h.rightbar.view.findByRole('region', { name:/Verified covers|已核验封面/ })
  expect(h.rightbar.view.queryByText(/The Host recomputed|主程序已按记录重算/)).toBeNull()
  expect(h.rightbar.view.queryByText('media-output/douyin_vertical.png')).toBeNull()
  expect(Array.from(gallery.querySelectorAll('img'), image => image.getAttribute('src')).sort()).toEqual(
    ['douyin_horizontal','douyin_vertical','kuaishou_horizontal','kuaishou_vertical','wechat_channels_horizontal','wechat_channels_vertical']
      .map(token => '/api/baishang/delivery-results/download/' + token))
  expect(h.rightbar.view.getAllByText(/No publication record|暂无发布记录/)).toHaveLength(3)
  expect(h.rightbar.view.queryByRole('region',{ name:/Technical QC|技术质检/ })).toBeNull()
  expect(h.rightbar.view.queryByRole('tab',{ name:/Progress|Diagnostics|进度|诊断/ })).toBeNull()
  expect(h.rightbar.view.queryByText('event-test')).toBeNull()
  expect(readCalls(h.works.mock.calls).every(([request]) => ['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it.each(['en','zh'])('localizes visible actions and keeps diagnostic details out of proofreading in %s', async (language) => {
  const h=await mountCard(false,1,false,false,true)
  act(()=>{ h.runtime.ctx.locale.setLocale(language) })
  fireEvent.click(await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const footer=(await h.rightbar.view.findByRole('button',{ name:/Save corrections only|只保存修正/ })).closest('footer')!
  expect(within(footer).getAllByRole('button').map(b=>b.textContent)).toEqual(language==='zh'
    ? ['只保存修正','保存修正并制作','保存修正并制作发布'] : ['Save corrections only','Save and produce','Save, produce and publish'])
  for (const internal of ['UNRECOGNIZED_STAGE','EXECUTION_BINDING_UNAVAILABLE','NOT_VERIFIED','event-test'])
    expect(h.rightbar.view.queryByText(internal)).toBeNull()
  expect(readCalls(h.works.mock.calls).every(([request]) => ['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it('retries failed projections from the card and keeps private paths out of the view', async () => {
  const h=await mountCard(false,2,false,false,true)
  const read=h.works.getMockImplementation()!
  const failOnce=new Set(['proofreading','publishing'])
  h.works.mockImplementation(async (request)=>{
    if(request.action==='detail' && failOnce.delete(String(request.projection)))throw Error('READ_FAILED')
    const result=await read(request)
    if(request.action==='detail' && 'work' in result.value && result.value.work)Object.assign(result.value.work.identities,{ workOperations:[
      { operationId:'example-repair',requestDigest:'d'.repeat(64),baseVersion:1,resultVersion:2,status:'COMPLETED',
        request:{ action:'repair',version:1,operationId:'example-repair',workId:'202611040001',outputDirectory:'/private/work/test',
          targets:[{ kind:'cover',platform:'douyin',orientation:'vertical' }],coverRevision:{ title:'历史修订标题',frameSeconds:0 } } }] })
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const retries=await h.rightbar.view.findAllByRole('button',{ name:/Re-read|Retry|重新读取|重试/ })
  fireEvent.click(retries[0]!)
  await h.rightbar.view.findAllByText(/No publication record|暂无发布记录/)
  await waitFor(()=>{
    expect(h.rightbar.view.queryAllByRole('alert')).toHaveLength(0)
  })
  for(const projection of ['proofreading','publishing'])
    expect(h.works.mock.calls.filter(([q])=>q.projection===projection)).toHaveLength(2)
  expect(h.rightbar.container.textContent).not.toContain('/private/work/test')
  expect(readCalls(h.works.mock.calls).every(([request])=>['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it('opens the original conversation with an unsent, version-bound publication draft', async () => {
  const h = await mountCard(false, 1, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const platformRow=(await h.rightbar.view.findByRole('heading',{ name:'视频号' })).closest('li')!
  const edit=within(platformRow).getByRole('button',{ name:/Edit publication in the original conversation|在原对话修改发布内容/ })
  expect(within(platformRow).queryAllByText(/^(Unknown|未知)$/)).toHaveLength(0)
  const details=platformRow.querySelector('details')
  expect(details).not.toBeNull()
  expect(details?.open).toBe(false)
  const readAt = within(platformRow).getByLabelText(/Publication records last read|发布记录最近读取/)
  expect(Number.isFinite(Date.parse(readAt.getAttribute('datetime') ?? ''))).toBe(true)
  expect(h.rightbar.view.getByText('原短标题')).toBeTruthy()
  expect(h.openSession).not.toHaveBeenCalled()
  fireEvent.click(edit)
  await waitFor(() => {
    const prompt: unknown = expect.stringMatching(/202611040001.*V1[\s\S]*视频号[\s\S]*原短标题[\s\S]*原正文/)
    expect(h.openSession).toHaveBeenCalledExactlyOnceWith(SESSION, expect.anything(), {
      prompt,
      whenDraftExists: 'append',
    })
  })
  expect(h.works.mock.calls.filter(([request]) => request.action === 'sourceConversation')).toHaveLength(2)
  expect(readCalls(h.works.mock.calls).every(([request]) => ['list', 'detail', 'files', 'sourceConversation'].includes(String(request.action)))).toBe(true)
})

it('refocuses the viewed version and returns to its conversation from the work list', async () => {
  const h = await mountCard(false, 2, true)
  const open = await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ })
  fireEvent.click(open)
  await h.rightbar.view.findByText(/202611040001-V2/)
  act(() =>{  h.runtime.ctx.sidebarRight.toggleExpanded() })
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
  fireEvent.click(h.list.view.getByRole('button',{ name:/Return to conversation|返回关联对话/ }))
  await waitFor(()=>{ expect(h.works.mock.calls.filter(([q])=>q.action==='sourceConversation').at(-1)?.[0]).toMatchObject({ workId:'202611040001',version:1 }) })
  fireEvent.click(h.rightbar.view.getByRole('button',{ name:/^V2 ·/ }))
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
  const word = async () => {
    const timeline=within(await panel.findByRole('group', { name:/Subtitle timeline|字幕时间轴/ }))
    const input=timeline.queryByRole<HTMLInputElement>('textbox', { name:/Edit sentence|编辑整句/ })
    if(input) return input
    fireEvent.click(await timeline.findByRole('button',{ name:/原字幕第一句|字幕草稿/ }))
    return timeline.getByRole<HTMLInputElement>('textbox', { name:/Edit sentence|编辑整句/ })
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
  act(() =>{  h.runtime.ctx.sidebarRight.closeIn(SESSION, tab.id) })
  expect(h.runtime.ctx.sidebarRight.openTabs.getSnapshot().some(item => item.tabId === tab.id)).toBe(false)
  fireEvent.click(open)
  await panel.findByText(/202611040001-V2/)
  expect((await panel.findByRole<HTMLInputElement>('slider', { name: /Music volume|音乐音量/ })).value).toBe('0.7')
  fireEvent.click(panel.getByRole('button', { name: /Discard music draft|放弃音乐草稿/ }))
  expect(volume().value).toBe('1')
  expect((await word()).value).toBe('字幕草稿')
  fireEvent.click(panel.getByRole('button', { name: /Discard subtitle draft|放弃字幕草稿/ }))
  expect((await word()).value).toBe('原字幕第一句')
  expect(readCalls(h.works.mock.calls).every(([request]) => ['list', 'detail', 'files'].includes(String(request.action)))).toBe(true)
})

it('uses the verified inherited full-length browser preview on the cover-only proofreading tab', async () => {
  const h = await mountCard(true, 4, false, true, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name:/Open full video card|打开完整视频卡片/ }))
  await h.rightbar.view.findByText(/202611040001-V4/)
  await h.rightbar.view.findByRole('group', { name:/Subtitle timeline|字幕时间轴/ })
  const preview = await h.rightbar.view.findByRole('region', { name:/Segment preview|当前片段预览/ })
  await waitFor(() => {
    expect(preview.querySelector('video')?.getAttribute('src'))
      .toMatch(/^\/api\/baishang\/delivery-results\/download\/preview_video\?trace=/)
  })
})

it('keeps five completed versions compact and displays the selected subtitle segment beside the preview', async () => {
  const h = await mountCard(false, 5, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const v4 = await panel.findByRole('button', { name: /^V4 ·/ })
  expect(v4.textContent).toBe('V4')
  fireEvent.click(v4)
  await panel.findByText(/202611040001-V4/)
  const segments = await panel.findByRole('group', { name: /Subtitle timeline|字幕时间轴/ })
  expect(within(segments).getAllByRole('button')).toHaveLength(2)
  fireEvent.click(within(segments).getByRole('button',{ name:/原字幕第一句/ }))
  const edit = () => within(segments).getByRole<HTMLInputElement>('textbox', { name:/Edit sentence|编辑整句/ })
  const preview = within(panel.getByRole('region', { name:/Segment preview|当前片段预览/ }))
  expect(edit().value).toBe('原字幕第一句')
  fireEvent.change(edit(),{ target:{ value:'原字幕改动' } })
  expect(preview.getByText('原字幕改动', { selector:'p' })).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: /Before|修改前/i }))
  expect(preview.getByText('原字幕第一句',{ selector:'p' })).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: /After|修改后/i }))
  expect(preview.getByText('原字幕改动',{ selector:'p' })).toBeTruthy()
  fireEvent.click(within(segments).getByRole('button',{ name:/第二句/ }))
  expect(edit().value).toBe('第二句')
  fireEvent.click(within(segments).getByRole('button',{ name:/原字幕改动/ }))
  expect(edit().value).toBe('原字幕改动')
  expect(readCalls(h.works.mock.calls).every(([req]) => ['list', 'detail', 'files', 'sourceConversation'].includes(String(req.action)))).toBe(true)
})

it('keeps a selected text range intact and offers a verified cursor position before splitting', async () => {
  const h = await mountCard(false, 5, true, true, false, false, true)
  act(() => { h.runtime.ctx.locale.setLocale('zh') })
  fireEvent.click(await h.list.view.findByRole('button', { name: /打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const timeline = within(await panel.findByRole('group', { name: '字幕时间轴' }))
  fireEvent.click(timeline.getByRole('button', { name: /剪辑、视频、发布/ }))
  const input = timeline.getByRole<HTMLInputElement>('textbox')
  const split = panel.getByRole<HTMLButtonElement>('button', { name: '在光标处分行' })
  input.setSelectionRange(3, 5)
  fireEvent.select(input)
  expect(split.disabled).toBe(true)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input.value).toBe('剪辑、视频、发布')
  expect(panel.getByText(/取消选区/)).toBeTruthy()
  input.setSelectionRange(4, 4)
  fireEvent.select(input)
  expect(split.disabled).toBe(true)
  const move = panel.getByRole('button', { name: /移到可分行处/ })
  fireEvent.click(move)
  expect(input.selectionStart).toBe(input.selectionEnd)
  expect(input.value).toBe('剪辑、视频、发布')
  expect(split.disabled).toBe(false)
  fireEvent.click(split)
  expect(timeline.getByRole<HTMLInputElement>('textbox').value).not.toBe('剪辑、视频、发布')
  expect(h.execute).not.toHaveBeenCalled()
})

it.each([true, false])('uses the original authored caption evidence in the card, including a retained split (%s)', async (hasTiming) => {
  const h = await mountCard(false, 5, true, true)
  act(() => { h.runtime.ctx.locale.setLocale('zh') })
  const proof = deriveAuthoredCueTimeline({ ...originalCaptions, sourceWords:hasTiming ? originalCaptions.sourceWords : null })
  assert(proof.ok)
  const read = h.works.getMockImplementation()
  assert(read)
  h.works.mockImplementation(async (request) => {
    const result = await read(request)
    if (request.projection === 'proofreading' && 'work' in result.value && result.value.work) {
      Object.assign(result.value.work.proofread, { basis:'AUTHORED_CUES', words:proof.words, cues:proof.cues })
    }
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button', { name:/打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const timeline = within(await panel.findByRole('group', { name:'字幕时间轴' }))
  fireEvent.click(timeline.getByRole('button', { name:/老铁这次真的有福了/ }))
  const editor = () => timeline.getByRole<HTMLInputElement>('textbox')
  const place = (offset:number) => {
    const input = editor()
    input.setSelectionRange(offset, offset)
    fireEvent.select(input)
  }
  const split = () => panel.getByRole<HTMLButtonElement>('button', { name:'在光标处分行' })
  place(4)
  if (hasTiming) {
    expect(split().disabled).toBe(false)
    fireEvent.keyDown(editor(), { key:'Enter' })
    expect(editor().value).toBe('真的有福了')
    place(2)
    expect(split().disabled).toBe(true)
    expect(panel.getByText(/已分行/)).toBeTruthy()
    fireEvent.keyDown(editor(), { key:'Enter' })
    expect(editor().value).toBe('真的有福了')
    expect(timeline.getByRole('button', { name:/老铁这次/ })).toBeTruthy()
    expect(panel.getByRole<HTMLButtonElement>('button', { name:'删除此行' }).disabled).toBe(true)
    fireEvent.change(editor(), { target:{ value:'真的有福气了' } })
    expect(panel.getByText(/分行后的改字与原词时间不符/)).toBeTruthy()
    expect(panel.getByRole<HTMLButtonElement>('button', { name:'保存修正并制作' }).disabled).toBe(true)
    fireEvent.click(panel.getByRole('button', { name:'合回本句' }))
    expect(editor().value).toBe('老铁这次真的有福气了')
    fireEvent.change(editor(), { target:{ value:'老铁这次真的有福了' } })
    place(4)
    expect(split().disabled).toBe(false)
  } else {
    expect(split().disabled).toBe(true)
    expect(panel.getByText(/缺少可核对的词时间/)).toBeTruthy()
    expect(panel.queryByText('SUBTITLE_SPLIT_BOUNDARY_UNVERIFIED')).toBeNull()
    expect(panel.queryByRole('button', { name:/移到可分行处/ })).toBeNull()
  }
  expect(h.execute).not.toHaveBeenCalled()
})

it.each(['changed total','unavailable page'])('opens both pages of the 47 delivered V6 captions and preserves the last-page draft after %s', async (pageFault) => {
  const h = await mountCard(false, 6, true, true)
  act(() => { h.runtime.ctx.locale.setLocale('zh') })
  type Cue = { start:number; end:number; text:string }
  // V6 kept the original media and corrected two V3 lines. These digests cover every V6 line and both clocks.
  const v6 = (lines:readonly Cue[], cut:number, sha:string) => {
    const rows = lines.flatMap((line, i) => i === 2
      ? [{ start:line.start, end:cut, text:'老铁这次' }, { start:cut, end:line.end, text:'真的有福了' }]
      : [{ start:line.start, end:line.end, text:i === 10 ? '自己先被这些重复的' : line.text }])
    expect(createHash('sha256').update(JSON.stringify(rows.map(r => [r.start,r.end,r.text]))).digest('hex')).toBe(sha)
    return rows
  }
  const proof = deriveAuthoredCueTimeline({ ...originalCaptions,
    authoredCues:v6(originalCaptions.authoredCues,6.36,'ca73c3309ea6f8700ea202740745347156e7a1fbb56cbaf3feac8a59c2c5913a'),
    outputCues:v6(originalCaptions.outputCues,4.891866666666667,'3fe0d89a8184beb5239ab539cf12637b293b09be8949864c51d23421843ebaf6'),
  })
  assert(proof.ok)
  expect(proof.cues).toHaveLength(47)
  expect(proof.words.length).toBeGreaterThan(200)
  const last = proof.cues[46]
  assert(last)
  const draftKey = 'huizuo.proofread.v1.' + JSON.stringify(['member-a','202611040001',6])
  const stored = JSON.stringify({ transcript:JSON.stringify(['a'.repeat(64),['b'.repeat(64)]]), words:{
    46:{ wordIndex:46, endWordIndex:46, text:last.text, replacement:'评论区留言', startSeconds:last.start, endSeconds:last.end },
  } })
  window.localStorage.setItem(draftKey, stored)
  let interruptSecondPage = true
  const read = h.works.getMockImplementation()
  assert(read)
  h.works.mockImplementation(async (request) => {
    const result = await read(request)
    if (request.projection === 'proofreading' && 'work' in result.value && result.value.work) {
      const offset = Number(request.proofreadOffset), limit = Number(request.proofreadLimit)
      const interrupted = offset > 0 && interruptSecondPage
      if (interrupted) interruptSecondPage = false
      if (interrupted && pageFault === 'unavailable page') throw Error('INVALID_REQUEST')
      const total = interrupted ? proof.words.length - 1 : proof.words.length
      Object.assign(result.value.work.proofread, { basis:'AUTHORED_CUES', words:proof.words.slice(offset,offset+limit),
        cues:proof.cues.filter((cue) => {
          const first=cue.wordIndices[0], last=cue.wordIndices.at(-1)
          assert(first!==undefined && last!==undefined)
          return first < offset+limit && last >= offset
        }),
        paging:{ offset,total,nextOffset:offset+limit < total ? offset+limit : null } })
    }
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button', { name:/打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const timeline = within(await panel.findByRole('group', { name:'字幕时间轴' }))
  expect(timeline.queryByText('评论区留言')).toBeNull()
  expect(window.localStorage.getItem(draftKey)).toBe(stored)
  const retryNotice = await panel.findByText(/字幕分页读取中断/)
  expect(timeline.queryByText('评论区留言')).toBeNull()
  expect(window.localStorage.getItem(draftKey)).toBe(stored)
  fireEvent.click(within(retryNotice).getByRole('button', { name:'重试' }))
  await timeline.findByText('评论区留言')
  expect(panel.getByText('已加载字幕词条 '+String(proof.words.length)+'/'+String(proof.words.length)+' · 已载入 47 句')).toBeTruthy()
  expect(timeline.getAllByRole('button')).toHaveLength(47)
  const cursorExamples: [string,string][] = [
    ['又想把IP账号做起来','又想把IP账号'], ['还要盯数据做复盘','还'], ['结果账号没做起来','结果账号'],
    ['西门体运营的','西门体'], ['你只需要告诉它你是谁','你只需要告诉它'],
  ]
  for (const [text,left] of cursorExamples) {
    fireEvent.click(timeline.getByText(text))
    const input = timeline.getByRole<HTMLInputElement>('textbox')
    input.setSelectionRange(left.length,left.length)
    fireEvent.select(input)
    const split = panel.getByRole<HTMLButtonElement>('button',{ name:'在光标处分行' })
    expect(split.disabled,text).toBe(false)
    fireEvent.click(split)
    expect(timeline.getByRole<HTMLInputElement>('textbox').value).toBe(text.slice(left.length))
    expect(timeline.getByText(left)).toBeTruthy()
    fireEvent.click(panel.getByRole('button',{ name:'合回本句' }))
    expect(timeline.getByRole<HTMLInputElement>('textbox').value).toBe(text)
    expect(timeline.getByText('评论区留言')).toBeTruthy()
  }
  expect(h.works.mock.calls.filter(([r]) => r.projection==='proofreading').map(([r]) => r.proofreadOffset)).toEqual([0,200,0,200])
  expect(h.execute).not.toHaveBeenCalled()
})

it('edits three burned cues inline, splits on the spoken word boundary, and submits only two timed rows', async () => {
  const h = await mountCard(false, 5, true, true, false, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const panel = h.rightbar.view
  const timeline = within(await panel.findByRole('group', { name: /Subtitle timeline|字幕时间轴/ }))
  fireEvent.click(timeline.getByRole('button', { name:/剪辑、视频、发布/ }))
  const edit = () => timeline.getByRole<HTMLInputElement>('textbox', { name:/Edit sentence|编辑整句/ })
  expect(edit().value).toBe('剪辑、视频、发布')
  expect(panel.queryByText(/Edit individual words|逐词校对/)).toBeNull()
  const merge = () => fireEvent.click(panel.getByRole('button', { name:/Merge with next|与下行合并/ }))
  merge()
  merge()
  const left = '剪辑视频、发布视频', right = '运营视频号跟抖音号'
  fireEvent.change(edit(), { target:{ value:left + right } })
  edit().setSelectionRange(left.length,left.length)
  fireEvent.keyDown(edit(), { key:'Enter',isComposing:true,keyCode:229 })
  expect(edit().value).toBe(left+right)
  fireEvent.keyDown(edit(), { key:'Enter' })
  expect(edit().value).toBe(right)
  expect(timeline.getByText('0:09.513–0:10.893')).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name:/Delete row|删除此行/ }))
  expect(timeline.queryByDisplayValue(right)).toBeNull()
  fireEvent.click(panel.getByRole('button', { name:/Undo edit|撤销修改/ }))
  expect(timeline.queryByText(right) ?? timeline.queryByDisplayValue(right)).toBeTruthy()
  expect(readCalls(h.works.mock.calls).every(([req]) => ['list','detail','files','sourceConversation'].includes(String(req.action)))).toBe(true)
  fireEvent.click(panel.getByRole('button',{ name:/^Save and produce$|^保存修正并制作$/i }))
  await waitFor(()=>{
    expect(h.works.mock.calls.map(([req])=>req).find(req=>req.action==='reviseSubtitle')?.replacements)
      .toEqual([{ wordIndex:0,endWordIndex:4,text:left },{ wordIndex:5,endWordIndex:9,text:right }])
  })
  expect(h.openSession).toHaveBeenCalledWith(SESSION,expect.anything(),undefined)
  expect(h.execute).toHaveBeenCalledTimes(1)
})

function restoreWordDraft(link?: { fingerprint:string; operationId:string }){
  const key='huizuo.proofread.v1.'+JSON.stringify(['member-a','202611040001',5])
  window.localStorage.setItem(key, JSON.stringify({
    ...link, transcript:JSON.stringify(['a'.repeat(64),['b'.repeat(64)]]),
    words:{ 0:{ wordIndex:0,text:'剪辑、',replacement:'剪辑',startSeconds:6.853,endSeconds:7.5 } },
  }))
}

it.each(['FAILED', 'PROCESSING', 'COMPLETED'])('starts a distinct local version only for a proven failed subtitle operation: %s', async (status) => {
  const fields = { action: 'reviseSubtitle', replacements: [{ text: '剪辑', wordIndex: 0 }], version: 5, workId: '202611040001' }
  const original = { ...fields, operationId: 'original-failed' }
  const fingerprint = JSON.stringify(fields)
  restoreWordDraft({ fingerprint, operationId: original.operationId })
  const h = await mountCard(false, 5, true, true, false, false, true)
  const panel = h.rightbar.view
  const read = h.works.getMockImplementation()
  assert(read)
  h.works.mockImplementation(async (request) => {
    const result = await read(request)
    if (request.action === 'detail' && 'work' in result.value && result.value.work) {
      const work = result.value.work
      Object.assign(work, {
        versions: [...work.versions, { version: 6, status }],
        identities: { workOperations: [{
          operationId: original.operationId, resultVersion: 6, baseVersion: 5, requestDigest: 'a'.repeat(64),
          request: original, status, failureCode: 'RENDER_FAILED',
        }] },
      })
    }
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  await panel.findByRole('group', { name: /Subtitle timeline|字幕时间轴/ })
  const label = /Make a new local version|重新制作本地版本/
  if (status === 'FAILED') {
    const retry = await panel.findByRole('button', { name: label })
    expect(h.execute).toHaveBeenCalledTimes(0)
    fireEvent.click(retry)
    fireEvent.click(retry)
    await waitFor(() => { expect(h.execute).toHaveBeenCalledTimes(1) })
    const key = 'huizuo.proofread.v1.' + JSON.stringify(['member-a', fields.workId, fields.version])
    const successor: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    expect(successor).toMatchObject({ operationId: 'subtitle-retry-'+'a'.repeat(64)+'-6', fingerprint })
    expect(h.execute.mock.calls[0]?.[1]).toContain('"publish":false')
  } else {
    expect(panel.queryByRole('button', { name: label })).toBeNull()
    expect(h.execute).toHaveBeenCalledTimes(0)
  }
})

it('submits an existing word draft with its original request shape but hides the word editor', async()=>{
  restoreWordDraft()
  const h=await mountCard(false,5,true,true,false,false,true)
  fireEvent.click(await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const p=h.rightbar.view
  await p.findByRole('group',{ name:/Subtitle timeline|字幕时间轴/ })
  expect(p.queryByText(/Edit individual words|逐词校对/)).toBeNull()
  fireEvent.click(p.getByRole('button',{ name:/^Save and produce$|^保存修正并制作$/i }))
  await waitFor(()=>{
    expect(h.works.mock.calls.map(([req])=>req).find(req=>req.action==='reviseSubtitle')?.replacements)
      .toEqual([{ wordIndex:0,text:'剪辑' }])
  })
})

it('can replace an unmappable older word draft with a sentence edit after returning from its failed command',async()=>{
  restoreWordDraft()
  const h=await mountCard(false,5,true,true,false,false,true,true), p=h.rightbar.view
  const open=await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ })
  fireEvent.click(open)
  const submit=()=>fireEvent.click(p.getByRole('button',{ name:/^Save and produce$|^保存修正并制作$/i }))
  await p.findByRole('group',{ name:/Subtitle timeline|字幕时间轴/ })
  submit()
  await waitFor(()=>{
    expect(h.execute).toHaveBeenCalledTimes(1)
  })
  await expect(h.execute.mock.results[0]?.value).resolves.toMatchObject({ value: { result: { kind: 'error' } } })
  fireEvent.click(open)
  fireEvent.click(await p.findByRole('button',{ name:/Discard subtitle draft|放弃字幕草稿/ }))
  const lines=within(await p.findByRole('group',{ name:/Subtitle timeline|字幕时间轴/ }))
  fireEvent.click(lines.getByRole('button',{ name:/剪辑、视频、发布/ }))
  fireEvent.change(lines.getByRole('textbox',{ name:/Edit sentence|编辑整句/ }),{ target:{ value:'剪辑视频' } })
  submit()
  await waitFor(()=>{
    expect(h.works.mock.calls.map(([req])=>req).filter(req=>req.action==='reviseSubtitle').at(-1)?.replacements)
      .toEqual([{ wordIndex:0,endWordIndex:2,text:'剪辑视频' }])
  })
})

it('applies the frozen eight-character limit and lets a rejected draft be corrected before reservation', async () => {
  const h=await mountCard(false,5,true,true,false,false,true,true,8), p=h.rightbar.view
  fireEvent.click(await h.list.view.findByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const timeline=within(await p.findByRole('group',{ name:/Subtitle timeline|字幕时间轴/ }))
  fireEvent.click(timeline.getByRole('button',{ name:/剪辑、视频、发布/ }))
  const edit=()=>timeline.getByRole<HTMLInputElement>('textbox',{ name:/Edit sentence|编辑整句/ })
  const submit=()=>p.getByRole<HTMLButtonElement>('button',{ name:/^Save and produce$|^保存修正并制作$/i })
  fireEvent.change(edit(),{ target:{ value:'一二三四五六七八九' } })
  expect(edit().getAttribute('aria-invalid')).toBe('true')
  expect(submit().disabled).toBe(true)
  expect(p.getByRole('alert').textContent).toMatch(/8/)
  expect(h.works.mock.calls.filter(([r])=>r.action==='reviseSubtitle')).toHaveLength(0)
  fireEvent.change(edit(),{ target:{ value:'首次拒绝' } })
  fireEvent.click(submit())
  await waitFor(()=>{
    expect(h.execute).toHaveBeenCalledTimes(1)
  })
  await expect(h.execute.mock.results[0]?.value).resolves.toMatchObject({ value: { result: { kind: 'error' } } })
  fireEvent.click(h.list.view.getByRole('button',{ name:/Open full video card|打开完整视频卡片/ }))
  const reopened=within(await p.findByRole('group',{ name:/Subtitle timeline|字幕时间轴/ }))
  if(!reopened.queryByRole('textbox')) fireEvent.click(reopened.getByRole('button',{ name:/首次拒绝/ }))
  const retryInput=reopened.getByRole<HTMLInputElement>('textbox',{ name:/Edit sentence|编辑整句/ })
  expect(retryInput.value).toBe('首次拒绝')
  fireEvent.change(retryInput,{ target:{ value:'一二三四五六七八' } })
  fireEvent.click(submit())
  await waitFor(()=>{
    expect(h.execute).toHaveBeenCalledTimes(2)
  })
  const sent=h.works.mock.calls.map(([r])=>r).filter(r=>r.action==='reviseSubtitle')
  expect(sent.map(r=>(r.replacements as { text:string }[])[0]?.text)).toEqual(['首次拒绝','一二三四五六七八'])
  expect(sent[0]?.operationId).not.toBe(sent[1]?.operationId)
})

it('opens only proofreading and saves the selected version corrections without dispatching production', async () => {
  const h = await mountCard(true, 10, true, true, true, true)
  fireEvent.click(await h.list.view.findByRole('button', { name:/Open full video card|打开完整视频卡片/ }))
  const panel = h.rightbar.view
  await panel.findByRole('group', { name:/Subtitle timeline|字幕时间轴/ })
  const article = h.rightbar.container.querySelector<HTMLElement>('article.bsdr-work-detail')!
  const card = within(article)
  expect(card.queryByRole('tablist')).toBeNull()
  expect(card.queryByRole('tab')).toBeNull()
  const versions = card.getByRole('group', { name:/^Version$|^版本$/ })
  const navigation = card.getByRole('navigation', { name:/Proofread|校对/i })
  expect(versions.nextElementSibling?.firstElementChild).toBe(navigation)
  expect(within(navigation).getAllByRole('button')).toHaveLength(4)
  expect(card.queryByText(/Edit individual words|逐词校对|校对依据|Proofreading evidence/i)).toBeNull()
  const footer = within(article.querySelector('footer')!)
  expect(footer.getAllByRole('button')).toHaveLength(3)
  fireEvent.change(card.getByLabelText(/Cover title|封面主标题/i), { target:{ value:'测试主标题' } })
  fireEvent.click(footer.getByRole('button', { name:/^Save corrections only$|^只保存修正$/i }))
  await card.findByText(/Corrections saved|修正已保存/)
  expect(h.openSession).not.toHaveBeenCalled()
  expect(readCalls(h.works.mock.calls).every(([req])=>['list','detail','files','sourceConversation'].includes(String(req.action)))).toBe(true)
  const gallery = await card.findByRole('region',{ name:/Verified covers|已核验封面/ })
  const pictures = within(gallery).getAllByRole('img')
  expect(pictures).toHaveLength(6)
  expect(within(gallery).queryByRole('button',{ name:/Complete platform covers|补齐三平台封面/ })).toBeNull()
  fireEvent.contextMenu(pictures[1]!,{ clientX:80,clientY:100 })
  expect((await card.findAllByRole('menuitem')).map(b=>b.textContent)).toEqual([
    expect.stringMatching(/Open file|打开文件/i),expect.stringMatching(/Export file|导出文件/i),expect.stringMatching(/Finder/i),
  ])
})

it('updates only the submitted platform on the open work card after its receipt arrives', async () => {
  const h = await mountCard(false, 1, true)
  const read = h.works.getMockImplementation()!
  let submitted = false
  h.works.mockImplementation(async (request) => {
    const result = await read(request)
    if (submitted && request.projection === 'publishing' && 'work' in result.value && result.value.work?.publishing) {
      Object.assign(result.value.work.publishing, { items: [{ platform: 'douyin', status: 'SUBMITTED', managementVerification: 'UNDER_REVIEW' }] })
    }
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  expect(await h.rightbar.view.findAllByText(/No publication record|暂无发布记录/)).toHaveLength(3)
  submitted = true
  await waitFor(() => {
    expect(h.rightbar.container.querySelector('.bsdr-publication-rows summary')?.textContent)
      .toMatch(/Submitted for publication|已提交发布/)
  }, { timeout: 4500 })
  expect(h.rightbar.view.getAllByText(/No publication record|暂无发布记录/)).toHaveLength(2)
  expect(readCalls(h.works.mock.calls).every(([request])=>['list','detail','files'].includes(String(request.action)))).toBe(true)
})

it('shows the current Kuaishou attempt separately from its three verified no-write receipts', async () => {
  const h = await mountCard(false, 4, true)
  act(() =>{  h.runtime.ctx.locale.setLocale('zh') })
  const read = h.works.getMockImplementation()!
  const priorNoWriteAttempts = [
    { attempt: 1, intentId: 'd83a84d1cde382e627c7751583fd832dec8d86ec4da13cea8db81a0ed9f5b41e' },
    { attempt: 2, intentId: '96fed65af18adb79eb9b2edf18aa0c9331e1e0769f4c953286a33bed07886210' },
    { attempt: 3, intentId: '0495d2477cb60ab15db78a0634f21e301d49643a74616fa08ca839cff91d1da2' },
  ]
  const intentId = 'da0b4fc41a57cdc179e441252992cc836e5b94c9018f2fb04688adafcb017634'
  h.works.mockImplementation(async (request) => {
    const result = await read(request)
    if (request.projection === 'publishing' && 'work' in result.value && result.value.work?.publishing)
      Object.assign(result.value.work.publishing, { items: [
        { platform: 'douyin', status: 'SUBMITTED' },
        { platform: 'wechat_channels', status: 'UNKNOWN_AFTER_SUBMIT' },
        { platform: 'kuaishou', status: 'NOT_SUBMITTED', account: 'current_session', intentId, attempt: 4, priorNoWriteAttempts },
      ] })
    return result
  })
  fireEvent.click(await h.list.view.findByRole('button', { name: '打开完整视频卡片' }))
  const list = await h.rightbar.view.findByText('历史发布尝试')
  const details = list.closest('details')!
  expect(details.querySelector('summary')?.textContent).toBe('第 4 次 · 未提交')
  fireEvent.click(details.querySelector('summary')!)
  expect(Array.from(list.parentElement!.querySelectorAll('dd'), row => row.textContent)).toEqual(
    priorNoWriteAttempts.map(row => `第 ${row.attempt} 次 · 未写入 · ${row.intentId}`),
  )
  expect(details.textContent).toContain(intentId)
  const summaries = [...h.rightbar.container.querySelectorAll('.bsdr-publication-rows summary')].map(el => el.textContent)
  expect(summaries).toContain('已提交发布')
  expect(summaries).toContain('提交结果待核实')
  expect(readCalls(h.works.mock.calls).every(([request]) => ['list', 'detail', 'files'].includes(String(request.action)))).toBe(true)
})

// T6-PRELOAD-01 (r5): the complete files belong to one version of the open. The complete read of a
// version that is left behind must never replace the media and the file access of the version that is
// shown now. This case stays in the project tests: it is the permanent regression of that race.

it('isolated late V2 full response cannot replace V1 media or file access',async()=>{
 if(!Element.prototype.scrollIntoView)Object.defineProperty(Element.prototype,'scrollIntoView',{configurable:true,value:()=>{}});
 const h=await mountCard(true,2,true,true,true,true), panel=h.rightbar.view, raw=h.works.getMockImplementation()!;
 let release:(()=>void)|undefined, hasWaiter=false;
 const requests:Array<{version:number;preview:boolean}>=[];const snapshots:Record<string,unknown>={};
 const wanted=(version:number,sha:string)=>createHash('sha256').update(version+'#'+sha).digest('hex');
 const keyed=(f:any,version:number)=>({...f,token:'v'+version+'_'+f.token,relativePath:'media-output/v'+version+'/'+f.relativePath.replace(/^media-output\//,''),
   downloadUrl:'/api/baishang/delivery-results/download/v'+version+'_'+f.token,sha256:wanted(version,f.sha256),
   ...(f.parentSha256?{parentSha256:wanted(version,f.parentSha256)}:{})});
 h.works.mockImplementation(async req=>{
   if(req.action==='rememberTarget')return {ok:true,value:{ok:true,action:'rememberTarget',workId:req.workId,version:req.version,ownerKey:'member-a',ownerEpoch:'epoch-a'}} as any;
   const reply:any=await raw(req), ver=Number(req.version??2);
   if(req.action==='detail'){
     const work=reply.value.work;work.delivery={artifacts:work.delivery.artifacts.map((x:any)=>keyed(x,ver))};
     if(work.proofread.sourceSha256)work.proofread.sourceSha256=wanted(ver,work.proofread.sourceSha256);
     if(work.proofread.playbackSha256)work.proofread.playbackSha256=wanted(ver,work.proofread.playbackSha256);
   }
   if(req.action==='files'){
     const preview=req.preview===true;requests.push({version:ver,preview});
     reply.value.files=reply.value.files.filter((x:any)=>!preview||x.kind==='video'||x.kind==='preview').map((x:any)=>keyed(x,ver));
     reply.value.rejected=[];if(preview)reply.value.preview=true;
     if(ver===2&&!preview){hasWaiter=true;await new Promise<void>(r=>{release=r;});}
   }
   return reply;
 });
 const snap=()=>({video:h.rightbar.container.querySelector('.bsdr-proof video')?.getAttribute('src')??null,
    buttons:Array.from(h.rightbar.container.querySelectorAll('button')).filter(x=>/Final video file|成片文件/.test(x.textContent??'')).map(x=>({text:x.textContent,disabled:(x as HTMLButtonElement).disabled})),
    imageUrls:Array.from(h.rightbar.container.querySelectorAll('img')).map(x=>x.getAttribute('src')),anchorUrls:Array.from(h.rightbar.container.querySelectorAll('a[href]')).map(x=>x.getAttribute('href'))});
 const finalButton=()=>panel.getByRole('button',{name:/Final video file|Finished video file|成片文件/i});
 try{
 fireEvent.click(await h.list.view.findByRole('button',{name:/Open full video card|打开完整视频卡片/}));
 await waitFor(()=>expect(snap().video).toMatch(/v2_preview_video/));snapshots.v2=snap();
 fireEvent.click(finalButton());await waitFor(()=>expect(hasWaiter).toBe(true));expect(requests.filter(x=>x.version===2&&!x.preview)).toHaveLength(1);
 fireEvent.click(panel.getByRole('button',{name:/^V1 ·/}));await panel.findByText(/202611040001-V1/);
 await waitFor(()=>expect(snap().video).toMatch(/v1_preview_video/));snapshots.beforeLate=snap();expect(finalButton().hasAttribute('disabled')).toBe(false);
 await act(async()=>{release!();await Promise.resolve();}); snapshots.afterLate=snap();
 expect(snap().video).toMatch(/v1_preview_video/);expect(finalButton().hasAttribute('disabled')).toBe(false);expect(snap().imageUrls.some(x=>x?.includes('v2_'))).toBe(false);
 fireEvent.click(panel.getByRole('button',{name:/^Covers$|^封面$/i}));
 await waitFor(()=>expect(requests.filter(x=>x.version===1&&!x.preview)).toHaveLength(1));
 await waitFor(()=>expect(snap().imageUrls.filter(x=>x?.includes('/v1_')).length).toBeGreaterThanOrEqual(6)); snapshots.v1Full=snap();
 expect(snap().imageUrls.every(x=>!x?.includes('v2_'))).toBe(true);
 fireEvent.click(finalButton()); const menu=await panel.findByRole('menu');snapshots.menu={text:menu.textContent,links:Array.from(menu.querySelectorAll('a')).map(a=>a.getAttribute('href'))};
 const finder=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({ok:true})));
 try{
   fireEvent.click(within(menu).getByRole('menuitem',{name:/Show in Finder|在访达中显示|在 Finder 中显示/}));
   await waitFor(()=>expect(finder).toHaveBeenCalledTimes(1));
   const body=finder.mock.calls[0]?.[1]?.body;
   expect(typeof body).toBe('string');const request=JSON.parse(String(body)); snapshots.menuFile=request;
   expect(request).toMatchObject({action:'finder',token:'v1_final_video'});
 }finally{finder.mockRestore();}
 expect(h.execute).not.toHaveBeenCalled();expect(h.works.mock.calls.filter(([r])=>r.action==='files').every(([r])=>r.ownerEpoch==='epoch-a')).toBe(true);
 await act(async()=>{h.directoryAccess.set({allowed:true,ownerKey:'member-b',generation:2})});expect(h.runtime.ctx.sidebarRight.openTabs.getSnapshot()).toHaveLength(0);expect(h.rightbar.container.querySelector('.bsdr-work-detail')).toBeNull();
 }finally{console.log('RACE_OBSERVATIONS '+JSON.stringify({requests,snapshots,failureSnapshot:snap(),calls:h.works.mock.calls.map(([r])=>[r.action,r.version,r.projection,r.preview]),text:h.rightbar.container.textContent?.slice(0,380),availableButtons:Array.from(h.rightbar.container.querySelectorAll('button')).slice(0,13).map(x=>x.textContent),drawer:h.rightbar.container.querySelector('[role="menu"]')?.textContent}));}
});

// T6-PRELOAD-01 (r5): one media has one player. A hidden warm-up of a media that a visible player
// has taken over would ask for the same bytes a second time, so it is never created and it is
// released as soon as the visible player owns the media.
it('keeps one player for a media that a visible player has taken over', async () => {
  const h = await mountCard(true, 1, false, true, false, true)
  // The hidden warm-up is the element that is not on the screen.
  // The hidden warm-up is the element that is not on the screen, and a player of the media is any
  // element that holds the bytes of that media.
  const hiddenPlayers = () => Array.from(document.body.querySelectorAll('video'))
    .filter(el => el.style.opacity === '0')
  const mediaPlayers = () => Array.from(document.body.querySelectorAll('video'))
    .filter(el => (el.getAttribute('src') ?? '').includes('preview_video'))
  const segmentRows = () => Array.from(h.rightbar.container.querySelectorAll('.bsdr-segments button'))
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const player = await waitFor(() => {
    const element = h.rightbar.container.querySelector('.bsdr-proof video')
    expect(element).not.toBeNull()
    return element as HTMLVideoElement
  })
  expect(player.getAttribute('src') ?? '').toContain('preview_video')
  await waitFor(() => { expect(segmentRows().length).toBeGreaterThan(1) })
  // The visible player owns the media of this card. The selection of a sentence does not open a
  // second player for the same bytes.
  fireEvent.click(segmentRows()[0]!)
  expect(mediaPlayers().length).toBe(1)
  expect(hiddenPlayers().length).toBe(0)
  // Another sentence of the same media does not open a second player either.
  const remaining = segmentRows()
  fireEvent.click(remaining[remaining.length - 1]!)
  expect(mediaPlayers().length).toBe(1)
  expect(hiddenPlayers().length).toBe(0)
})

// T6-PRELOAD-01 (r5): a player that is left behind closes its own request. Removing the element from
// the page does not close the connection of a media that is still loading: the old bytes would keep
// their share of the connections of the app, and the next open would wait for them.
it('closes the request of a player that is left behind', async () => {
  const cancelled: string[] = []
  const created: HTMLVideoElement[] = []
  const originalCreate = document.createElement.bind(document)
  const originalLoad = HTMLMediaElement.prototype.load
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const element = originalCreate(tag, options)
    if (String(tag).toLowerCase() === 'video') created.push(element as HTMLVideoElement)
    return element
  }) as typeof document.createElement
  HTMLMediaElement.prototype.load = function () { cancelled.push(this.getAttribute('src') ?? '') }
  try {
    const h = await mountCard(true, 1, false, true, false, true)
    fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
    await waitFor(() => { expect(h.rightbar.container.querySelector('.bsdr-proof video')).not.toBeNull() })
    // The card is closed: the player that is left behind closes its own request.
    await act(async () => { h.directoryAccess.set({ allowed: true, ownerKey: 'member-b', generation: 2 }) })
    await waitFor(() => { expect(h.rightbar.container.querySelector('.bsdr-proof video')).toBeNull() })
    // No request of a player that is gone is left open.
    expect(created.length).toBeGreaterThan(0)
    expect(cancelled.length).toBe(created.length)
    // The next open asks for the media on its own: the old request is never resumed.
    const next = await mountCard(true, 1, false, true, false, true)
    fireEvent.click(await next.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
    const player = await waitFor(() => {
      const element = next.rightbar.container.querySelector('.bsdr-proof video')
      expect(element).not.toBeNull()
      return element as HTMLVideoElement
    })
    expect(player.getAttribute('src') ?? '').toContain('preview_video')
  } finally {
    document.createElement = originalCreate
    HTMLMediaElement.prototype.load = originalLoad
  }
})

// T6-PRELOAD-01 (r5): the frame on the screen is the frame of the sentence that was selected last.
// A quick change of the sentence never leaves the frame of the older one on the screen.
it('seeks to the sentence that was selected last', async () => {
  const h = await mountCard(true, 1, false, true, false, true)
  fireEvent.click(await h.list.view.findByRole('button', { name: /Open full video card|打开完整视频卡片/ }))
  const player = await waitFor(() => {
    const element = h.rightbar.container.querySelector('.bsdr-proof video')
    expect(element).not.toBeNull()
    return element as HTMLVideoElement
  })
  const segmentRows = () => Array.from(h.rightbar.container.querySelectorAll('.bsdr-segments button'))
  await waitFor(() => { expect(segmentRows().length).toBeGreaterThan(1) })
  fireEvent.click(segmentRows()[0]!)
  expect(player.currentTime).toBeCloseTo(3.693, 3)
  const remaining = segmentRows()
  fireEvent.click(remaining[remaining.length - 1]!)
  expect(player.currentTime).toBeCloseTo(5, 3)
})
