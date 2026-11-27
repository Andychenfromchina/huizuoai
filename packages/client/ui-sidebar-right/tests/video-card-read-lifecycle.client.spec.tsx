// @vitest-environment jsdom
/** UI reads require an initial load or an explicit gesture; history and fonts remain recoverable. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore } from '@deepseek-ai/dsh-client-store'
import { readFileSync } from 'node:fs'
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
  WorkCard: (props: {
    t: (key: string) => string
    workId: string
    initialVersion: number
    readWorks: VideoLibraryProps['readWorks']
    musicDrafts: Map<string, unknown>
    prepareWorkMusic?: ReturnType<typeof vi.fn>
    readSourceConversation: ReturnType<typeof vi.fn>
    returnSource: ReturnType<typeof vi.fn>
  }) => React.ReactElement
  VideoCardsLibrary: (props: VideoLibraryProps) => React.ReactElement
  CoverPlayback: (props: { work: Record<string, unknown>; playWork: ReturnType<typeof vi.fn>; t: (key: string) => string }) => React.ReactElement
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
    workCardContracts: Omit<Contracts, 'GenerationWorkProgress'>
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
  return { ...module.workCardContracts, GenerationWorkProgress: module.generationUiContracts.GenerationWorkProgress }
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
    vi.useFakeTimers()
    contracts = loadDeliveryContracts()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('verifies a cover before each native open and keeps the file list after macOS updates its metadata', async () => {
    const order: string[] = []
    const requestAction = vi.fn<typeof fetch>(async (_url, options) => {
      const request = JSON.parse(String(options?.body))
      order.push('open:' + request.token)
      return new Response(JSON.stringify({ ok: true, action: 'open' }))
    })
    contracts = loadDeliveryContracts(requestAction)
    const relativePath = 'media-output/run-original/cover-douyin-vertical/preview.png'
    const checksum = 'a'.repeat(64)
    let fileReads = 0
    const readWorks = vi.fn<VideoLibraryProps['readWorks']>(async request => {
      if (request.action === 'detail') return {
        action: 'detail', localMediaOwnerEpoch: 'epoch-1', ownerEpoch: 'epoch-1', ownerKey: 'member-1',
        work: { workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
          versions: [{ version: 4, status: 'COMPLETED' }],
          proofread: { words: [], checks: [] },
          delivery: { artifacts: [{ kind: 'preview', relativePath, sha256: checksum }] },
        },
      }
      expect(request).toEqual({ action: 'files', workId: 'work-a', version: 4 })
      const token = 'cover_' + (++fileReads)
      order.push('verify:' + token)
      const file = { name: 'preview.png', kind: 'preview', mime: 'image/png', sha256: checksum,
        relativePath, token, downloadUrl: '/api/baishang/delivery-results/download/' + token }
      return { action: 'files', files: fileReads === 5
        ? [{ ...file, relativePath: 'media-output/run-original/cover-kuaishou-vertical/preview.png' }]
        : [file] }
    })
    render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks} musicDrafts={new Map()}
      readSourceConversation={vi.fn()} returnSource={vi.fn()} t={key => contracts.dictionaries.zh[key] ?? key} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('tab', { name: '交付' }))
    await act(async () => {})
    expect(order).toEqual(['verify:cover_1', 'verify:cover_2'])
    for (const expected of ['cover_3', 'cover_4']) {
      fireEvent.click(screen.getByRole('button', { name: '打开文件' }))
      await act(async () => {})
      expect(order.slice(-2)).toEqual(['verify:' + expected, 'open:' + expected])
      expect(screen.getByRole('button', { name: '打开文件' })).toHaveProperty('disabled', false)
    }
    fireEvent.click(screen.getByRole('button', { name: '打开文件' }))
    await act(async () => {})
    expect(order.at(-1)).toBe('verify:cover_5')
    expect(requestAction).toHaveBeenCalledTimes(2)
  })

  it('edits inherited music in place on the selected cover version', async () => {
    const music = { mode: 'selected', sourceId: 'local-audio', volume: .7 }
    const prepare = vi.fn(async () => ({ submit: vi.fn(async () => ({ action: 'repair', result: { work_id: 'work-a', version: 5 } })) }))
    const readWorks: VideoLibraryProps['readWorks'] = async () => ({
      action: 'detail', ownerEpoch: 'epoch', ownerKey: 'member',
      work: { workId: 'work-a', selectedVersion: 4, availableVersion: 4, currentVersion: 4,
        versions: [{ version: 4, status: 'COMPLETED' }], sourceSessionId: 'original', sourceSessionAvailable: true,
        snapshot: { task: { sessionId: 'original', taskId: 'task' }, targets: [{ kind: 'cover' }] },
        inheritedMusicEditing: { audio: { music } }, progress: { actions: [{ action: 'repair', enabled: true }] },
        proofread: { words: [], checks: [] }, delivery: { artifacts: [] } },
    })
    render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks} musicDrafts={new Map()}
      prepareWorkMusic={prepare} readSourceConversation={vi.fn()} returnSource={vi.fn()} t={key => contracts.dictionaries.zh[key] ?? key} />)
    await act(async () => {})
    expect(screen.getByRole('slider', { name: '音乐音量' })).toHaveProperty('value', '0.7')
    fireEvent.click(screen.getByRole('button', { name: '移除音乐' }))
    fireEvent.click(screen.getByRole('button', { name: '应用音乐并重新制作' }))
    await act(async () => {})
    expect(prepare).toHaveBeenCalledWith({ workId: 'work-a', version: 4, sourceSessionId: 'original', ownerEpoch: 'epoch' }, { mode: 'none' }, expect.anything(), undefined)
  })

  it('folds result, ASR and history evidence while keeping an actionable failed stage visible', async () => {
    const t = (key: string) => contracts.dictionaries.zh[key] ?? key
    const readWorks: VideoLibraryProps['readWorks'] = async () => ({
      action: 'detail', ownerKey: 'member', ownerEpoch: 'epoch', work: {
        workId: 'work-a', selectedVersion: 4, currentVersion: 4, availableVersion: 3, status: 'FAILED',
        versions: [{ version: 3, status: 'COMPLETED' }, { version: 4, status: 'FAILED' }],
        outcome: { artifacts: [], measurements: null, warnings: [], verification: { state: 'unknown', stage: null },
          advice: null, retainedRecords: { versions: [1, 2, 3], fileBytes: 'NOT_RECHECKED' },
          partialMedia: { status: 'FAILED_NOT_ACCEPTED', failedStage: 'VIDEO_ENCODE', completedTargets: [] },
          asr: { operationId: 'transcribe', attemptId: 'a', status: 'TRANSCRIBED_NOT_QC', semanticQC: 'UNVERIFIED',
            emptyResult: false, warnings: ['LOW_OR_MISSING_WORD_CONFIDENCE','LOW_OR_MISSING_WORD_CONFIDENCE'] } },
        progress: { actions: [] }, proofread: { words: [], checks: [] }, delivery: { artifacts: [] },
      },
    })
    const { container } = render(<contracts.WorkCard workId="work-a" initialVersion={4} readWorks={readWorks}
      musicDrafts={new Map()} readSourceConversation={vi.fn()} returnSource={vi.fn()} t={t} />)
    await act(async () => {})
    const result = container.querySelector('details[aria-label="' + t('actualOutcome') + '"]') as HTMLDetailsElement
    expect(result).toBeTruthy()
    expect(result.open).toBe(false)
    expect(result.querySelector('details[aria-label="' + t('asrReview') + '"]')).toHaveProperty('open', false)
    expect(result.querySelector('details[aria-label="' + t('retainedRecords') + '"]')).toHaveProperty('open', false)
    expect(result.textContent?.split(t('LOW_OR_MISSING_WORD_CONFIDENCE')).length).toBe(2)
    expect(screen.getByText(/VIDEO_ENCODE/).closest('details')).toBeNull()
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
      .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve }))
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
