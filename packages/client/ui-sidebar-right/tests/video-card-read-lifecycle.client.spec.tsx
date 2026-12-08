// @vitest-environment jsdom
/** UI reads require an initial load or an explicit gesture; history and fonts remain recoverable. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore } from '@deepseek-ai/dsh-client-store'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

interface VideoLibraryProps {
  readWorks: (request: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, unknown>>
  playWork: ReturnType<typeof vi.fn>
  readSourceConversation: ReturnType<typeof vi.fn>
  returnSource: ReturnType<typeof vi.fn>
  useStore: <S>(selector: (state: Record<string, unknown>) => S) => S
  actions: Record<string, ReturnType<typeof vi.fn>>
  openList: ReturnType<typeof vi.fn>
  t: (key: string) => string
}

interface Contracts {
  DeliveryCard: React.ComponentType<{
    matched: { turn: number; runMs: number }
    sessionId: string
    resolvedRecord: Record<string, unknown>
    t: (key: string) => string
  }>
  WorkCardSummary: React.ComponentType<{
    t: (key: string) => string
    workId: string
    version: number
    readWorks: VideoLibraryProps['readWorks']
    openList: ReturnType<typeof vi.fn>
  }>
  WorkCard: (props: {
    t: (key: string) => string
    workId: string
    initialVersion: number
    readWorks: VideoLibraryProps['readWorks']
    musicDrafts: Map<string, unknown>
    runProofread?: ReturnType<typeof vi.fn>
    prepareWorkMusic?: ReturnType<typeof vi.fn>
    readSourceConversation: ReturnType<typeof vi.fn>
    returnSource: ReturnType<typeof vi.fn>
  }) => React.ReactElement
  WorkOutcome: (
    props: { value: Record<string, unknown>; status: string; version: number; t: (key: string) => string },
  ) => React.ReactElement
  VideoCardsLibrary: (props: VideoLibraryProps) => React.ReactElement
  CoverPlayback: (
    props: { work: Record<string, unknown>; playWork: ReturnType<typeof vi.fn>; t: (key: string) => string },
  ) => React.ReactElement
  GenerationWorkProgress: (props: {
    initial: { status: Record<string, unknown> }
    workId: string
    version: number
    ownerEpoch: string
    readWorks: ReturnType<typeof vi.fn>
    actions: { read: ReturnType<typeof vi.fn>; signal: AbortSignal }
  }) => React.ReactElement
  dictionaries: { zh: Record<string, string> }
}

interface BrowserModuleDefinition {
  factory(require: (id: string) => unknown): {
    workCardContracts: Omit<Contracts, 'GenerationWorkProgress' | 'DeliveryCard'>
    DeliveryCard: Contracts['DeliveryCard']
    generationUiContracts: Pick<Contracts, 'GenerationWorkProgress'>
  }
}

function loadDeliveryContracts(fetch = globalThis.fetch): Contracts {
  const source = readFileSync(resolve(import.meta.dirname, '../../../../app/input/packages/dsh-delivery-results/lib/client.js'), 'utf8')
  let definition: BrowserModuleDefinition | undefined
  runInNewContext(source, {
    ...globalThis,
    fetch,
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
      localStorage: window.localStorage,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      __ModuleLoader__: { load(value: BrowserModuleDefinition) { definition = value } },
    },
  })
  if (definition === undefined) throw new Error('R71 browser module was not registered')
  const module = definition.factory((id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return { Fragment, jsx, jsxs }
    if (id === '@deepseek-ai/dsh-client-store') return { defineStore }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected R71 browser dependency: ${id}`)
  })
  return {
    ...module.workCardContracts,
    DeliveryCard: module.DeliveryCard,
    GenerationWorkProgress: module.generationUiContracts.GenerationWorkProgress,
  }
}

function libraryProps(readWorks: VideoLibraryProps['readWorks'], t: (key: string) => string): VideoLibraryProps {
  const list = {
    filters: { query: '', status: '', from: '', to: '' },
    request: { query: '', status: '', from: '', to: '' }, cursor: null, history: [], sort: 'newest',
  }
  const state = {
    selection: null, selectionRevision: 0, revision: 0,
    list, scroll: { top: 0, left: 0 }, navigationError: null, tabBindings: {},
  }
  return {
    readWorks,
    playWork: vi.fn(), readSourceConversation: vi.fn(), returnSource: vi.fn(),
    useStore: selector => selector(state),
    actions: { list: vi.fn(), scroll: vi.fn() }, openList: vi.fn(), t,
  }
}

const generationStatus = (revision: number): Record<string, unknown> => ({
  schemaVersion: 1, durableJobId: 'job-progress', revision, phase: 'GENERATING', code: null,
  updatedAt: '2026-01-01T00:00:00.000Z', elapsedMs: 0, queuePosition: null,
  taskIdKnown: true, canCancel: true, providerOutcome: 'UNKNOWN', providerBill: 'UNKNOWN', memberCharge: 'UNKNOWN',
})

describe('R71 explicit read lifecycle', () => {
  let contracts: Contracts
  beforeEach(() => {
    window.localStorage.clear()
    vi.useFakeTimers()
    contracts = loadDeliveryContracts()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shows checked publication observations on an opened delivery report', () => {
    const summary = '提交状态 SUBMITTED · 当前公开验证 UNKNOWN · 最近核实公开 原凭据甲'
    const record = { headline:'交付报告', summary:'原摘要', status:'MIXED', platforms:[], files:[],
      publication_observations:[null, { platform:'kuaishou', text:summary }] }
    render(<contracts.DeliveryCard matched={{ turn:1,runMs:50 }} sessionId="test" resolvedRecord={record} t={key=>contracts.dictionaries.zh[key]??key} />)
    expect(screen.getByText('快手 · '+summary)).toBeTruthy()
  })

  it('renders the last public proof and the later inconclusive observation on the chat delivery card', async () => {
    const intentId = '83763a89' + 'a'.repeat(56)
    const verified = { platform: 'kuaishou', status: 'PUBLISHED_VERIFIED', managementVerification: 'PUBLISHED_VERIFIED',
      intentId, evidenceId: 'verified-original-row', at: '2026-12-01T11:26:27.785Z',
      laterRead: { status: 'UNKNOWN', at: '2026-12-01T11:56:12.923Z', reason: 'ORIGINAL_ROW_NOT_VERIFIED', evidenceId: 'read-no-match' } }
    const actions: unknown[] = []
    const readWorks: VideoLibraryProps['readWorks'] = async (request) => {
      actions.push(request)
      expect(request).toMatchObject({ action: 'detail', workId: 'work-a', version: 2 })
      return { action: 'detail', work: { workId: 'work-a', selectedVersion: 2, currentVersion: 2, title: '原作', versions: [{ version:2,status:'COMPLETED' }],
        publishing: { items: request.projection === 'publishing' ? [verified] : [] } } }
    }
    const { container } = render(<contracts.WorkCardSummary t={key => contracts.dictionaries.zh[key] ?? key} workId="work-a" version={2} readWorks={readWorks} openList={vi.fn()} />)
    await act(async () => {})
    expect(container.textContent).toContain('当前公开状态待核实')
    expect(container.textContent).toContain(intentId)
    expect(container.textContent).toContain('verified-original-row')
    expect(container.textContent).toContain('ORIGINAL_ROW_NOT_VERIFIED')
    expect(actions.filter(x => (x as { projection:string }).projection === 'publishing')).toHaveLength(1)
  })

  it('keeps the archived Kuaishou reads separate from current visibility without a refresh', async () => {
    const item = { platform: 'kuaishou', intentId: 'child', rootIntentId: 'root', status: 'UNKNOWN',
      submissionState: 'SUBMITTED', publicVerification: 'UNKNOWN', lastPublicEvidence: null,
      verificationBlockedReason: 'CURRENT_ACCOUNT_UNVERIFIED', lastObservedAt: '2026-12-01T11:56:12.923Z',
      archivedReports: [
        { kind: 'OBSERVED', status: 'PUBLISHED_VERIFIED', at: '2026-12-01T11:26:27.785Z', evidenceId: 'first-read' },
        { kind: 'FOLLOWUP_STARTED', status: 'PUBLISHED_VERIFIED', at: '2026-12-01T11:50:00.573Z', evidenceId: 'followup-read' },
        { kind: 'OBSERVED', status: 'NO_MATCH', at: '2026-12-01T11:56:12.923Z', evidenceId: 'last-read' },
      ] }
    const readWorks: VideoLibraryProps['readWorks'] = async (request) => {
      expect(request.action).toBe('detail')
      return { action: 'detail', work: { workId: 'prior', selectedVersion: 2, currentVersion: 2, title: '原作品',
        versions: [{ version: 2, status: 'COMPLETED' }], publishing: { items: request.projection === 'publishing' ? [item] : [] } } }
    }
    const { container } = render(<contracts.WorkCardSummary t={key => contracts.dictionaries.zh[key] ?? key}
      workId="prior" version={2} readWorks={readWorks} openList={vi.fn()} />)
    await act(async () => {})
    for (const text of ['原回执报告公开，账号身份未独立核实', '自动跟进开始', '完整列表为空，未匹配到作品', '当前公开状态待核实',
      'first-read', 'followup-read', 'last-read', 'child', 'root']) expect(container.textContent).toContain(text)
    expect(container.textContent).not.toContain('最近一次核实公开')
  })

  it('verifies a cover before each native open and keeps the file list after macOS updates its metadata', async () => {
    const order: string[] = []
    const requestAction = vi.fn<typeof fetch>(async (_url, options) => {
      assert(typeof options?.body === 'string')
      const request: unknown = JSON.parse(options.body)
      assert(request && typeof request === 'object' && 'token' in request && typeof request.token === 'string')
      order.push('open:' + request.token)
      return new Response(JSON.stringify({ ok: true, action: 'open' }))
    })
    contracts = loadDeliveryContracts(requestAction)
    const relativePath = 'media-output/run-original/cover-douyin-vertical/cover.png'
    const checksum = 'a'.repeat(64)
    let fileReads = 0
    let response: 'good' | 'mismatch' | 'rejected' = 'good'
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>(async (request) => {
      if (request.action === 'detail') return {
        action: 'detail', localMediaOwnerEpoch: 'epoch-1', ownerEpoch: 'epoch-1', ownerKey: 'member-1',
        work: { workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
          versions: [{ version: 4, status: 'COMPLETED' }],
          proofread: { words: [], checks: [] },
          delivery: { artifacts: [{ kind: 'cover', role: 'cover', platform: 'douyin', orientation: 'vertical', relativePath, sha256: checksum }] },
        },
      }
      expect(request).toEqual({ action: 'files', workId: 'work-a', version: 4 })
      const token = `cover_${++fileReads}`
      order.push('verify:' + token)
      if (response === 'rejected') throw new Error('ARTIFACT_PUBLICATION_INVALID')
      const file = { name: 'cover.png', kind: 'image', mime: 'image/png', sha256: checksum,
        relativePath, token, downloadUrl: '/api/baishang/delivery-results/download/' + token }
      return { action: 'files', files: response === 'mismatch'
        ? [{ ...file, relativePath: 'media-output/run-original/cover-kuaishou-vertical/preview.png' }]
        : [file] }
    })
    render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks} musicDrafts={new Map()}
      readSourceConversation={vi.fn()} returnSource={vi.fn()} t={key => contracts.dictionaries.zh[key] ?? key} />)
    await act(async () => {})
    const thumbnail = () => screen.getByRole('img', { name: '抖音 · 竖版' })
    const cover = () => thumbnail().closest('button')!
    const openCover = async () => {
      fireEvent.contextMenu(cover())
      expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['打开文件', '导出文件', '在 Finder 中显示'])
      fireEvent.click(screen.getByRole('menuitem', { name: '打开文件' }))
      await act(async () => {})
    }
    for (let i = 0; i < 2; i++) {
      const expected = `cover_${fileReads + 1}`
      const decoded = thumbnail()
      const originalUrl = decoded.getAttribute('src')
      fireEvent.load(decoded)
      if (i === 0) {
        fireEvent.click(cover())
        await act(async () => {})
      } else await openCover()
      expect(order.slice(-2)).toEqual(['verify:' + expected, 'open:' + expected])
      expect(thumbnail()).toBe(decoded)
      expect(thumbnail().getAttribute('src')).toBe(originalUrl)
      expect(cover().disabled).toBe(false)
      const beforeReturn = fileReads
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(fileReads).toBe(beforeReturn + 1)
      expect(thumbnail()).toBe(decoded)
      expect(thumbnail().getAttribute('src')).toBe(originalUrl)
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      expect(fileReads).toBe(beforeReturn + 1)
    }
    response = 'mismatch'
    await openCover()
    expect(screen.queryByRole('img', { name: '抖音 · 竖版' })).toBeNull()
    expect(requestAction).toHaveBeenCalledTimes(2)
    response = 'rejected'
    fireEvent.click(screen.getByRole('button', { name: '重新核验文件' }))
    await act(async () => {})
    expect(screen.queryByRole('img', { name: '抖音 · 竖版' })).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    response = 'good'
    fireEvent.click(screen.getByRole('button', { name: '重新核验文件' }))
    await act(async () => {})
    expect(cover().disabled).toBe(false)
    expect(requestAction).toHaveBeenCalledTimes(2)
    fireEvent.load(thumbnail())
    await openCover()
    response = 'mismatch'
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.queryByRole('img', { name: '抖音 · 竖版' })).toBeNull()
    expect(requestAction).toHaveBeenCalledTimes(3)
  })

  it('opens the verified final file from a card without subtitles and restores the action after re-verification', async () => {
    const relativePath = 'media-output/run-763FoN/editing/edited-final.mp4'
    const sha256 = '67de9a80017d5d91acc5755621542f135acd95a98eeb945abd9587ec5ccf1802'
    const artifact = { relativePath, sha256, kind: 'video', role: 'video' }
    let missing = false
    let fileReads = 0
    const requestAction = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true })))
    contracts = loadDeliveryContracts(requestAction)
    const readWorks: VideoLibraryProps['readWorks'] = async (request) => {
      if (request.action === 'detail') return {
        action: 'detail', ownerEpoch: 'epoch', localMediaOwnerEpoch: 'epoch', ownerKey: 'member',
        work: { workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
          versions: [{ version: 4, status: 'COMPLETED' }], proofread: { words: [], checks: [] },
          delivery: { artifacts: [artifact] } },
      }
      expect(request).toEqual({ action: 'files', workId: 'work-a', version: 4 })
      const token = `final-${++fileReads}`
      return { action: 'files', files: missing ? [] : [{ ...artifact, name: 'edited-final.mp4', mime: 'video/mp4',
        token, downloadUrl: '/api/baishang/delivery-results/download/' + token }],
      rejected: missing ? [{ ...artifact, code: 'FILE_MISSING' }] : [] }
    }
    const { container } = render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks}
      musicDrafts={new Map()} readSourceConversation={vi.fn()} returnSource={vi.fn()} t={key => contracts.dictionaries.zh[key] ?? key} />)
    await act(async () => {})
    const button = () => screen.getByRole('button', { name: '成片文件' })
    expect(container.querySelector('video')?.getAttribute('src')).toContain('/download/final-')
    fireEvent.click(button())
    expect(screen.getAllByRole('menuitem').map(el => el.textContent)).toEqual(['打开文件', '在 QuickTime Player 中打开', '导出文件', '在 Finder 中显示', '重新定位文件'])
    fireEvent.click(screen.getByRole('menuitem', { name: '在 QuickTime Player 中打开' }))
    await act(async () => {})
    const body = requestAction.mock.lastCall?.[1]?.body
    assert(typeof body === 'string')
    expect(JSON.parse(body)).toMatchObject({ action: 'quicktime', token: `final-${fileReads}` })
    const beforeReturning = fileReads
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(fileReads).toBe(beforeReturning + 1)
    expect(container.querySelector('video')?.getAttribute('src')).toContain(`/download/final-${fileReads}`)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(fileReads).toBe(beforeReturning + 1)
    fireEvent.click(button())
    missing = true
    fireEvent.click(screen.getByRole('menuitem', { name: '打开文件' }))
    await act(async () => {})
    expect(requestAction).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: '成片文件' })).toBeNull()
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('button', { name: '重新定位文件' })).toBeDefined()
    missing = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await act(async () => {})
    expect(button()).toBeDefined()
    expect(container.querySelector('video')).not.toBeNull()
  })


  it('counts cover subtitles by Unicode code point and preserves a longer historical subtitle', async () => {
    const historical = '原封面副标题第一二三四五'
    const ten = '一二三四五六七八九𠮷'
    const runProofread = vi.fn(async () => {})
    const work = {
      workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
      versions: [{ version: 4, status: 'COMPLETED' }], sourceSessionId: 'original', sourceSessionAvailable: true,
      coverTitles: { title: '主标题', subtitle: historical },
      progress: { actions: [{ action: 'repair', enabled: true }] }, proofread: { words: [], checks: [] }, delivery: { artifacts: [] },
    }
    const readWorks: VideoLibraryProps['readWorks'] = async () => ({ action: 'detail', ownerEpoch: 'epoch', ownerKey: 'member', work })
    const { container } = render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks} musicDrafts={new Map()}
      runProofread={runProofread} readSourceConversation={vi.fn()} returnSource={vi.fn()} t={key => contracts.dictionaries.zh[key]
        ?? key} />)
    await act(async () => {})
    const subtitle = screen.getByRole('textbox', { name: '封面副标题' })
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-proof-action]'))
    expect(subtitle).toHaveProperty('value', historical)
    const [save, renderVersion] = buttons
    if (!save || !renderVersion) throw new Error('Missing proofreading actions')
    expect(save.disabled).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: '封面主标题' }), { target: { value: '修改主标题' } })
    expect(buttons.map(button => button.disabled)).toEqual([false, true, true])
    fireEvent.change(subtitle, { target: { value: ten + '。' } })
    expect(subtitle).toHaveProperty('value', ten + '。')
    expect(subtitle.getAttribute('aria-invalid')).toBe('true')
    expect(subtitle.closest('label')?.textContent).toMatch(/11\s*\/\s*10/)
    expect(buttons.map(button => button.disabled)).toEqual([true, true, true])
    for (const button of buttons) fireEvent.click(button)
    expect(runProofread).not.toHaveBeenCalled()
    fireEvent.change(subtitle, { target: { value: ten } })
    expect(buttons.map(button => button.disabled)).toEqual([false, false, false])
    expect(subtitle.closest('label')?.textContent).toMatch(/10\s*\/\s*10/)
    fireEvent.click(save)
    await act(async () => {})
    const draftKey = window.localStorage.key(0)
    assert(draftKey !== null)
    const saved = window.localStorage.getItem(draftKey)
    assert(saved !== null)
    expect(JSON.parse(saved)).toMatchObject({ subtitle: ten })
    fireEvent.click(renderVersion)
    await act(async () => {})
    const request: unknown = expect.objectContaining({ coverRevision: { title: '修改主标题', subtitle: ten } })
    expect(runProofread).toHaveBeenCalledWith(expect.objectContaining({
      request,
    }), expect.anything())
    expect(work.coverTitles.subtitle).toBe(historical)
  })


  it('edits inherited music in place on the selected cover version', async () => {
    const music = { mode: 'selected', sourceId: 'local-audio', volume: .7 }
    const refs = [{ draftId: 'original-track', version: 2 }]
    const prepare = vi.fn(async () => ({ request: { draftRefs: refs }, music: { mode: 'none' } }))
    const runProofread = vi.fn(async () => {})
    const readWorks: VideoLibraryProps['readWorks'] = async () => ({
      action: 'detail', ownerEpoch: 'epoch', ownerKey: 'member',
      work: { workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
        versions: [{ version: 4, status: 'COMPLETED' }], sourceSessionId: 'original', sourceSessionAvailable: true,
        snapshot: { task: { sessionId: 'original', taskId: 'task' }, targets: [{ kind: 'cover' }] },
        inheritedMusicEditing: { audio: { music } }, progress: { actions: [{ action: 'repair', enabled: true }] },
        proofread: { words: [], checks: [] }, delivery: { artifacts: [] } },
    })
    render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks} musicDrafts={new Map()}
      prepareWorkMusic={prepare} runProofread={runProofread} readSourceConversation={vi.fn()} returnSource={vi.fn()} t={
        key => contracts.dictionaries.zh[key] ?? key} />)
    await act(async () => {})
    expect(screen.getByRole('slider', { name: '音乐音量' })).toHaveProperty('value', '0.7')
    fireEvent.click(screen.getByRole('button', { name: '移除音乐' }))
    fireEvent.click(screen.getByRole('button', { name: '保存修正并制作' }))
    await act(async () => {})
    expect(prepare).toHaveBeenCalledWith({ workId: 'work-a', version: 4, sourceSessionId: 'original', ownerEpoch: 'epoch' }, { mode: 'none' }, expect.anything(), undefined)
    expect(runProofread).toHaveBeenCalledTimes(1)
    const operationId: unknown = expect.any(String)
    expect(runProofread).toHaveBeenCalledWith({ request: { action: 'repair', workId: 'work-a', version: 4, ownerEpoch: 'epoch',
      musicOnly: true, draftRefs: refs, operationId }, publish: false }, expect.anything())
  })

  it('shows the saved music filename after the native file input is remounted', async () => {
    const musicDrafts = new Map<string, unknown>()
    const refs = [{ draftId: 'saved-file', version: 1 }]
    const prepare = vi.fn(async () => ({ request: { draftRefs: refs }, music: { mode: 'selected', sourceId: 'local', volume: 0 } }))
    const runProofread = vi.fn()
    const readWorks: VideoLibraryProps['readWorks'] = async () => ({
      action: 'detail', ownerEpoch: 'epoch', ownerKey: 'member',
      work: { workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
        versions: [{ version: 4, status: 'COMPLETED' }], sourceSessionId: 'original', sourceSessionAvailable: true,
        snapshot: { task: { sessionId: 'original', taskId: 'task' }, targets: [{ kind: 'editing' }] },
        inheritedMusicEditing: { audio: { music: { mode: 'none' } } }, progress: { actions: [{ action: 'repair', enabled: true }] },
        proofread: { words: [], checks: [] }, delivery: { artifacts: [] } },
    })
    const card = <contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks} musicDrafts={musicDrafts}
      prepareWorkMusic={prepare} runProofread={runProofread} readSourceConversation={vi.fn()} returnSource={vi.fn()} t={
        key => contracts.dictionaries.zh[key] ?? key} />
    const first = render(card)
    await act(async () => {})
    const file = new File(['audio'], 'silence.wav', { type: 'audio/wav' })
    fireEvent.change(first.container.querySelector('input[type=file]')!, { target: { files: [file] } })
    fireEvent.change(screen.getByRole('slider', { name: '音乐音量' }), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '只保存修正' }))
    await act(async () => {})
    expect(prepare).toHaveBeenCalledWith({ workId: 'work-a', version: 4, sourceSessionId: 'original', ownerEpoch: 'epoch' },
      { mode: 'selected', volume: 0 }, expect.anything(), file)
    expect(runProofread).not.toHaveBeenCalled()
    first.unmount()
    musicDrafts.clear()
    const reopened = render(card)
    await act(async () => {})
    expect(reopened.container.querySelector('input[type=file]')).toHaveProperty('value', '')
    expect(screen.getByText('silence.wav')).toBeTruthy()
    expect(screen.getByRole('slider', { name: '音乐音量' })).toHaveProperty('value', '0')
    fireEvent.click(screen.getByRole('button', { name: '放弃音乐草稿' }))
    expect(screen.queryByText('silence.wav')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '只保存修正' }))
    await act(async () => {})
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(runProofread).not.toHaveBeenCalled()
    reopened.unmount()
    musicDrafts.clear()
    render(card)
    await act(async () => {})
    expect(screen.queryByText('silence.wav')).toBeNull()
  })

  it('folds result, ASR and history evidence while keeping an actionable failed stage visible', async () => {
    const t = (key: string) => contracts.dictionaries.zh[key] ?? key
    const outcome = { artifacts: [], measurements: null, warnings: [], verification: { state: 'unknown', stage: null },
      advice: null, retainedRecords: { versions: [1, 2, 3], fileBytes: 'NOT_RECHECKED' },
      partialMedia: { status: 'FAILED_NOT_ACCEPTED', failedStage: 'VIDEO_ENCODE', completedTargets: [] },
      asr: { operationId: 'transcribe', attemptId: 'a', status: 'TRANSCRIBED_NOT_QC', semanticQC: 'UNVERIFIED',
        emptyResult: false, warnings: ['LOW_OR_MISSING_WORD_CONFIDENCE','LOW_OR_MISSING_WORD_CONFIDENCE'] } }
    const { container } = render(<contracts.WorkOutcome value={outcome} version={4} status="FAILED" t={t} />)
    const result = container.querySelector('details[aria-label="' + t('actualOutcome') + '"]') as HTMLDetailsElement
    expect(result).toBeTruthy()
    expect(result.open).toBe(false)
    expect(result.querySelector('details[aria-label="' + t('asrReview') + '"]')).toHaveProperty('open', false)
    expect(result.querySelector('details[aria-label="' + t('retainedRecords') + '"]')).toHaveProperty('open', false)
    expect(result.textContent?.split(t('LOW_OR_MISSING_WORD_CONFIDENCE')).length).toBe(2)
    expect(screen.getByText(/VIDEO_ENCODE/).closest('details')).toBeNull()
  })

  it('opens the stopped version from the previous completed work and shows its unaccepted files', async () => {
    const t = (key: string) => contracts.dictionaries.zh[key] ?? key
    const file = { relativePath: 'media-output/run-stopped/cover.png', sha256: 'a'.repeat(64) }
    const outcome = {
      artifacts: [], measurements: null, warnings: [], advice: null,
      verification: { state: 'unknown', stage: null }, retainedRecords: { versions: [1], fileBytes: 'NOT_RECHECKED' },
      partialMedia: { status: 'FAILED_NOT_ACCEPTED', failedStage: 'cover', completedTargets: [], files: [file] },
    }
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>(async (request) => {
      if (request.action === 'files') return { action: 'files', files: [] }
      return { action: 'detail', localMediaOwnerEpoch: 'epoch-1', ownerEpoch: 'epoch-1', ownerKey: 'member-1',
        work: { workId: 'work-a', selectedVersion: request.version, currentVersion: 2, availableVersion: 1,
          versions: [{ version: 1, status: 'COMPLETED' }, { version: 2, status: 'FAILED' }],
          proofread: { words: [], checks: [] }, delivery: { artifacts: [] },
          identities: { workOperations: [{ baseVersion: 1, resultVersion: 2, status: 'FAILED', failureCode: 'RENDER_CANCELLED', outcome }] },
          ...(request.version === 2 ? { outcome } : {}),
        },
      }
    })
    const { container } = render(<contracts.WorkCard workId="work-a" initialVersion={1} readWorks={readWorks} musicDrafts={new Map()}
      readSourceConversation={vi.fn()} returnSource={vi.fn()} t={t} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'V2 · 已停止，有未接纳文件' }))
    await act(async () => {})
    expect(screen.getByText('已停止，有未接纳文件')).toBeTruthy()
    expect(container.querySelector('ul[aria-label="已停止，有未接纳文件"]')?.textContent).toBe(file.relativePath)
    expect(screen.getByText(t('noCommittedArtifacts'))).toBeTruthy()
  })

  it('shows a derived stop of the selected version with only its declared products', async () => {
    const t = (key: string) => contracts.dictionaries.zh[key] ?? key
    const firstPath = 'media-output/run-iSi1Ej/product-01.png'
    const files = Array.from({ length: 26 }, (_, index) => ({
      relativePath: 'media-output/run-iSi1Ej/product-' + String(index + 1).padStart(2, '0') + '.png',
      sha256: String(index + 1).repeat(64).slice(0, 64),
    }))
    const outcome = {
      artifacts: [], measurements: null, warnings: [], advice: null,
      verification: { state: 'unknown', stage: null }, retainedRecords: { versions: [1], fileBytes: 'NOT_RECHECKED' },
      partialMedia: { status: 'FAILED_NOT_ACCEPTED', failedStage: 'registration', completedTargets: [{ kind: 'editing' }], files },
    }
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>(async (request) => {
      if (request.action === 'files') return { action: 'files', files: [] }
      return { action: 'detail', localMediaOwnerEpoch: 'epoch-1', ownerEpoch: 'epoch-1', ownerKey: 'member-1',
        work: { workId: 'work-a', selectedVersion: 2, currentVersion: 2, availableVersion: 1,
          versions: [{ version: 1, status: 'COMPLETED' }, { version: 2, status: 'FAILED' }],
          proofread: { words: [], checks: [] }, delivery: { artifacts: [] },
          identities: { workOperations: [] }, outcome,
        },
      }
    })
    const { container } = render(<contracts.WorkCard workId="work-a" initialVersion={2} readWorks={readWorks} musicDrafts={new Map()}
      readSourceConversation={vi.fn()} returnSource={vi.fn()} t={t} />)
    await act(async () => {})
    expect(screen.getByText('已停止，有未接纳文件')).toBeTruthy()
    expect(container.querySelectorAll('ul[aria-label="已停止，有未接纳文件"] > li')).toHaveLength(26)
    expect(container.querySelector('ul[aria-label="已停止，有未接纳文件"]')?.textContent).toContain(firstPath)
    expect(screen.getByText(t('noCommittedArtifacts'))).toBeTruthy()
  })

  it('does not poll history and resumes the retained progress to an exact complete count', async () => {
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>()
      .mockResolvedValueOnce({ action: 'list', items: [], nextCursor: null,
        history: { state: 'indexing', indexedSessions: 96, totalSessions: 132 } })
      .mockResolvedValueOnce({ action: 'list', items: [], nextCursor: null,
        history: { state: 'complete', indexedSessions: 132, totalSessions: 132 } })
    render(<contracts.VideoCardsLibrary {...libraryProps(readWorks, key => contracts.dictionaries.zh[key] ?? key)} />)
    await act(async () => {})
    expect(readWorks).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(readWorks).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '继续恢复历史' }))
    await act(async () => {})
    expect(readWorks).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/132 \/ 132/).textContent).toContain('历史记录已恢复')
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(readWorks).toHaveBeenCalledTimes(2)
  })

  it('leaves an UNKNOWN playback result for an explicit reconciliation instead of retrying it', async () => {
    const playWork = vi.fn(async () => ({ state: 'UNKNOWN', operationId: 'playback-1' }))
    const work = { workId: 'work-a', currentVersion: 1, thumbnail: { state: 'none' } }
    render(<contracts.CoverPlayback work={work} playWork={playWork} t={key => contracts.dictionaries.zh[key] ?? key} />)
    fireEvent.click(screen.getByRole('button', { name: /QuickTime Player/ }))
    await act(async () => {})
    expect(playWork).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(playWork).toHaveBeenCalledTimes(1)
  })

  it('reads generation progress once without starting a periodic request', async () => {
    const read = vi.fn(async () => ({ status: generationStatus(2) }))
    const signal = new AbortController().signal
    render(<contracts.GenerationWorkProgress initial={{ status: generationStatus(1) }}
      workId="work-a" version={1} ownerEpoch="epoch-a" readWorks={vi.fn()} actions={{ read, signal }} />)
    await act(async () => {})
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(15_000) })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('shows the first per-Session failure and its recovered result without background reads', async () => {
    const failure = { sessionId: 'bad-session', code: 'SESSION_FORMAT_INVALID', category: 'format' }
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>()
      .mockResolvedValueOnce({ action: 'list', items: [], nextCursor: null,
        history: { state: 'failed', indexedSessions: 96, totalSessions: 132, failure } })
      .mockResolvedValueOnce({ action: 'list', items: [], nextCursor: null,
        history: { state: 'complete', indexedSessions: 132, totalSessions: 132, failure: { ...failure, recovered: true } } })
    render(<contracts.VideoCardsLibrary {...libraryProps(readWorks, key => contracts.dictionaries.zh[key] ?? key)} />)
    await act(async () => {})
    expect(screen.getByRole('alert').textContent).toContain('格式 · SESSION_FORMAT_INVALID')
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(readWorks).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await act(async () => {})
    expect(screen.getByText('上次历史恢复失败已恢复： SESSION_FORMAT_INVALID')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(readWorks).toHaveBeenCalledTimes(2)
  })

  it('keeps one manual reload on a successful list and rejects concurrent repeat gestures', async () => {
    let finishSecond: ((value: Record<string, unknown>) => void) | undefined
    const complete = { action: 'list', items: [], nextCursor: null,
      history: { state: 'complete', indexedSessions: 132, totalSessions: 132 } }
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>()
      .mockResolvedValueOnce(complete)
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve }))
    const props = libraryProps(readWorks, key => contracts.dictionaries.zh[key] ?? key)
    render(<contracts.VideoCardsLibrary {...props} />)
    await act(async () => {})
    const reload = screen.getByRole('button', { name: '重新读取' })
    expect(readWorks).toHaveBeenCalledTimes(1)
    fireEvent.click(reload)
    await act(async () => {})
    expect(reload).toHaveProperty('disabled', true)
    fireEvent.click(reload)
    expect(readWorks).toHaveBeenCalledTimes(2)
    expect(props.actions.list).not.toHaveBeenCalled()
    expect(props.actions.scroll).not.toHaveBeenCalled()
    await act(async () => { finishSecond?.(complete) })
    expect(screen.getByRole('button', { name: '重新读取' })).toHaveProperty('disabled', false)
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(readWorks).toHaveBeenCalledTimes(2)
  })
})
