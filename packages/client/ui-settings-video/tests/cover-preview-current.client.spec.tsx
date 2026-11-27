// @vitest-environment jsdom
/** The settings page promotes only the rendered image for its current input. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Preview } from '@deepseek-ai/dsh-video-settings/types'
import { createDefaultStyles } from '../../../settings/video-settings/src/style.ts'
import { VideoSettings, type VideoSettingsProps } from '../src/client/VideoSettings.tsx'
import type { VideoSettingsView } from '../src/client/controller.ts'
import type { PreviewMedia } from '../src/client/MediaPreview.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null) })

function fixture(locale: 'zh' | 'en' = 'zh', orientation: 'vertical' | 'horizontal' = 'vertical') {
  const styles = createDefaultStyles(['douyin'])
  const target = { kind: 'cover', platform: 'douyin', orientation } as const
  const preview: Preview = {
    previewId: 'preview-a', requestId: 'request-a', inputSha256: 'input-a', draftId: 'draft-a', draftVersion: 1,
    target, settingsSha256: 'settings-a', sourceSha256: 'source-a', fontPins: [], artifacts: [],
    measurements: {}, warnings: [], status: 'RENDERED_LOCAL',
  }
  const state: VideoSettingsView = {
    identity: { ownerKey: 'member-a', ownerEpoch: 'epoch-a', defaultsRevision: 'defaults-a' }, styles,
    fontStatus: 'ready', resourceStatus: 'ready', fonts: [], platforms: [{ id: 'douyin', label: '抖音',
      covers: { vertical: { production: true, upload: true }, horizontal: { production: true, upload: true } } }],
    samples: [{ sampleId: 'classic-cover-sample', label: 'Cover sample', kind: 'image', provenance: 'fixture' }],
    sampleAvailability: { status: 'AVAILABLE', code: null }, limits: {}, currentTask: null,
    busy: false, writeUncertain: false, previewing: false, adjacentBusy: false, adjacentFailed: false,
    externalPreview: false, changes: [], content: { title: '深夜咖啡', subtitle: '两个人的清晨从两杯咖啡开始' },
    source: { sampleId: 'classic-cover-sample', frameSeconds: 0 }, inputVersion: 1, previewInputVersion: 1, resetVersion: 0,
    draft: { draftId: 'draft-a', version: 1, baseRevision: 'defaults-a', target, scope: 'defaults', task: null,
      style: styles.covers.douyin![orientation], preview, dirty: false, updatedAt: 1 },
  }
  const loadMedia = vi.fn(async (p: Preview): Promise<PreviewMedia> => ({ id: p.previewId,
    src: `data:image/png;base64,${p.previewId}`, kind: 'image', width: 1080, height: 1440, caption: p.previewId }))
  const dictionary = locale === 'zh' ? zh : en
  const props = { t: (key: keyof typeof zh) => dictionary[key], useVideoSettings: (select: (s: VideoSettingsView) => unknown) => select(state),
    activate: vi.fn(async () => {}), deactivate: vi.fn(), refresh: vi.fn(async () => {}), loadFonts: vi.fn(async () => {}),
    select: vi.fn(async () => {}), patch: vi.fn(async () => {}), reset: vi.fn(async () => {}), copy: vi.fn(async () => {}),
    preview: vi.fn(async () => {}), saveDefault: vi.fn(async () => {}), applyTask: vi.fn(async () => {}),
    setContent: vi.fn(), setSource: vi.fn(), setClip: vi.fn(), loadMedia,
    deliveryCheck: { list: vi.fn(async () => ({ mode: 'auto', items: [] })), setMode: vi.fn(), logs: vi.fn(), showFiles: vi.fn() },
    renderSlot: vi.fn(),
  } as VideoSettingsProps
  const view = render(<VideoSettings {...props} />)
  return { state, preview, props, loadMedia, view, rerender: () => view.rerender(<VideoSettings {...props} />) }
}

it('replaces the layout illustration with the current rendered cover and retains the rendered other orientation', async () => {
  const f = fixture()
  f.state.adjacentPreview = { ...f.preview, previewId: 'preview-horizontal', target: { kind: 'cover', platform: 'douyin', orientation: 'horizontal' } }
  f.rerender()
  await f.view.findByRole('img', { name: 'preview-a' })
  await f.view.findByRole('img', { name: 'preview-horizontal' })
  expect(f.view.getByRole('region', { name: zh.renderedPreview })).toBeTruthy()
  expect(f.view.queryByRole('region', { name: zh.styleExample })).toBeNull()
  expect(f.view.getByText(`${zh.renderedPreview} · ${zh.landscape}`, { selector: 'h3' })).toBeTruthy()
  expect(f.loadMedia).toHaveBeenCalledTimes(2)
})

it.each(['draft', 'input', 'source', 'target', 'draftId', 'missing'] as const)(
  'does not present an obsolete %s result as the current cover', async kind => {
    const f = fixture()
    await f.view.findByRole('img', { name: 'preview-a' })
    if (kind === 'draft') f.state.draft = { ...f.state.draft!, version: 2 }
    if (kind === 'input') f.state.inputVersion++
    if (kind === 'source') f.state.source = { sampleId: 'other-sample' }
    if (kind === 'target') f.state.draft = { ...f.state.draft!, preview: { ...f.preview, target: { ...f.preview.target, platform: 'kuaishou' } as Preview['target'] } }
    if (kind === 'draftId') f.state.draft = { ...f.state.draft!, preview: { ...f.preview, draftId: 'another-draft' } }
    if (kind === 'missing') f.state.draft = { ...f.state.draft!, preview: null }
    f.rerender()
    await waitFor(() => expect(f.view.queryByRole('img', { name: 'preview-a' })).toBeNull())
    expect(f.view.getAllByText('横竖封面会随设置自动更新，也可点击“预览效果”重新生成。').length).toBeGreaterThan(0)
    expect(f.view.queryByRole('region', { name: zh.styleExample })).toBeNull()
    expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled()
  },
)

it('does not show the previous image as a newly selected preview while its media is loading', async () => {
  const f = fixture()
  await f.view.findByRole('img', { name: 'preview-a' })
  let resolveMedia!: (m: PreviewMedia) => void
  f.loadMedia.mockImplementationOnce(() => new Promise(resolve => { resolveMedia = resolve }))
  f.state.draft = { ...f.state.draft!, preview: { ...f.preview, previewId: 'preview-b' } }
  f.rerender()
  expect(f.view.queryByRole('img', { name: 'preview-a' })).toBeNull()
  await act(async () => { resolveMedia({ id: 'preview-b', src: 'data:image/png;base64,b', kind: 'image', width: 1080, height: 1440, caption: 'preview-b' }) })
  expect(f.view.getByRole('img', { name: 'preview-b' })).toBeTruthy()
})

it('shows the English pending state without a second layout illustration', async () => {
  const f = fixture('en')
  f.state.draft = { ...f.state.draft!, preview: null }
  f.rerender()
  await act(async () => {})
  expect(f.view.getAllByText('Portrait and landscape covers update with your settings. Select Preview to render them again.').length).toBeGreaterThan(0)
  expect(f.view.queryByRole('region', { name: en.styleExample })).toBeNull()
  expect(f.view.queryByRole('region', { name: en.renderedPreview })).toBeNull()
})

it.each(['vertical', 'horizontal'] as const)('automatically loads %s with the existing Preview action without saving settings', async orientation => {
  vi.useFakeTimers()
  const f = fixture('zh', orientation)
  f.state.draft = { ...f.state.draft!, preview: null }
  f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(f.props.preview).toHaveBeenCalledTimes(1)
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled()
  fireEvent.click(f.view.getByRole('button', { name: zh.preview }))
  expect(f.props.preview).toHaveBeenCalledTimes(2)
  expect(f.props.patch).not.toHaveBeenCalled()
  expect(f.props.saveDefault).not.toHaveBeenCalled()
  expect(f.props.applyTask).not.toHaveBeenCalled()
})

it.each(['stale', 'platform', 'orientation', 'source', 'mediaId'] as const)('does not display an obsolete adjacent %s image', async kind => {
  const f = fixture()
  f.state.adjacentPreview = { ...f.preview, previewId: 'preview-horizontal', target: { kind: 'cover', platform: 'douyin', orientation: 'horizontal' } }
  if (kind === 'stale') f.state.adjacentPreviewStale = true
  if (kind === 'platform') f.state.adjacentPreview.target = { kind: 'cover', platform: 'kuaishou', orientation: 'horizontal' }
  if (kind === 'orientation') f.state.adjacentPreview.target = { kind: 'cover', platform: 'douyin', orientation: 'vertical' }
  if (kind === 'source') f.state.adjacentPreview.sourceSha256 = 'different-source'
  if (kind === 'mediaId') f.loadMedia.mockImplementation(async p => ({ id: 'wrong-id', src: `data:image/png;base64,${p.previewId}`, kind: 'image', width: 1080, height: 1440, caption: p.previewId }))
  f.rerender()
  await act(async () => {})
  expect(f.view.queryByRole('img', { name: 'preview-horizontal' })).toBeNull()
  expect(f.view.getAllByText('横竖封面会随设置自动更新，也可点击“预览效果”重新生成。').length).toBeGreaterThan(0)
})

it.each(['zh', 'en'] as const)('explains fitted sizing and line spacing without changing stored values in %s', async locale => {
  const f = fixture(locale)
  const copy = locale === 'zh' ? zh : en
  const style = f.state.styles!.covers.douyin!.vertical
  f.state.limits = { minFontSizePx: 4, maxFontSizePx: 512 }
  f.rerender()
  const numbers = f.view.getAllByLabelText(copy.manualSize) as HTMLInputElement[]
  expect(numbers.map(input => input.value)).toEqual([String(style.title.fontSizePx), String(style.subtitle.fontSizePx)])
  expect(numbers.every(input => input.disabled)).toBe(true)
  expect(numbers.every(input => input.min === '4' && input.max === '512')).toBe(true)
  expect(f.view.getAllByText(locale === 'zh'
    ? '字号由文字内容和可用宽度计算；下方手动字号仅在手动模式生效。'
    : 'Font size is calculated from the text and available width. The manual size below applies only in Manual mode.')).toHaveLength(2)
  const gap = f.view.getByLabelText(locale === 'zh' ? '主副标题行距' : 'Title-to-subtitle line spacing') as HTMLInputElement
  expect(gap.value).toBe(String(style.subtitle.gapEm))
  expect(f.view.getByText(locale === 'zh' ? '以主标题字号为单位，计算两行起点间距。' : 'The distance between the two line origins is measured in title font sizes.')).toBeTruthy()
  expect(f.props.patch).not.toHaveBeenCalled()
  expect(f.props.saveDefault).not.toHaveBeenCalled()
  expect(f.props.applyTask).not.toHaveBeenCalled()
  f.state.draft = { ...f.state.draft!, style: { ...style, title: { ...style.title, sizeMode: 'manual' }, subtitle: { ...style.subtitle, sizeMode: 'manual' } } }
  f.rerender()
  expect((f.view.getAllByLabelText(copy.manualSize) as HTMLInputElement[]).every(input => !input.disabled)).toBe(true)
})


it('loads both rendered orientations after platform, direction, style and text changes', async () => {
  vi.useFakeTimers()
  const f = fixture()
  vi.mocked(f.props.preview).mockImplementation(async () => {
    const draft = f.state.draft!
    const target = draft.target
    if (target.kind !== 'cover') throw new Error('Expected cover target')
    const id = `${target.platform}-${target.orientation}-${draft.version}-${f.state.inputVersion}`
    const current = { ...f.preview, previewId: id, draftId: draft.draftId, draftVersion: draft.version, target }
    f.state.draft = { ...draft, preview: current }
    f.state.source = { sampleId: 'classic-cover-sample' }
    f.state.previewInputVersion = f.state.inputVersion
    f.state.adjacentPreview = { ...current, previewId: id + '-adjacent', target: { ...target, orientation: target.orientation === 'vertical' ? 'horizontal' : 'vertical' } }
    f.rerender()
  })
  for (const platform of ['douyin', 'wechat_channels', 'kuaishou']) {
    for (const orientation of ['vertical', 'horizontal'] as const) {
      const draft = f.state.draft!
      f.state.draft = { ...draft, draftId: `${platform}-${orientation}`, target: { kind: 'cover', platform, orientation }, preview: null }
      f.state.source = undefined; f.state.inputVersion++
      f.rerender()
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      expect(f.props.preview).toHaveBeenCalledTimes(['douyin','wechat_channels','kuaishou'].indexOf(platform) * 2 + (orientation === 'vertical' ? 1 : 2))
      const id = f.state.draft!.preview!.previewId
      expect(f.view.getByRole('img', { name: id })).toBeTruthy()
      expect(f.view.getByRole('img', { name: id + '-adjacent' })).toBeTruthy()
    }
  }
  // Edits are collapsed until the last completed draft/text input is ready.
  f.state.draft = { ...f.state.draft!, version: 2 }; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  f.state.content = { title: '按下回车', subtitle: '这是我们最后的机会' }; f.state.inputVersion++; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(f.props.preview).toHaveBeenCalledTimes(6)
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(f.props.preview).toHaveBeenCalledTimes(7)
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(f.props.preview).toHaveBeenCalledTimes(7)
  expect(f.props.saveDefault).not.toHaveBeenCalled()
  expect(f.props.applyTask).not.toHaveBeenCalled()
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled()
})

it('clears a pending automatic preview on leaving and waits for a draft write to finish', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.state.draft = { ...f.state.draft!, preview: null }; f.state.busy = true; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(f.props.preview).not.toHaveBeenCalled()
  f.state.busy = false; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  f.view.unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(f.props.preview).not.toHaveBeenCalled()
})

it('reports a failed automatic preview without retrying unchanged inputs', async () => {
  vi.useFakeTimers()
  const f = fixture()
  vi.mocked(f.props.preview).mockImplementation(async () => {
    f.state.error = { code: 'RENDER_FAILED', message: '', retryable: true }
    f.rerender()
  })
  f.state.draft = { ...f.state.draft!, preview: null }; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(f.props.preview).toHaveBeenCalledTimes(1)
  f.state.content = { title: '另一个标题' }; f.state.inputVersion++; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(f.props.preview).toHaveBeenCalledTimes(2)
})
