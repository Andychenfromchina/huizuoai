// @vitest-environment jsdom
/** The settings page promotes only the rendered image for its current input. */
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import type { Preview, SampleInfo } from '@deepseek-ai/dsh-video-settings/types'
import { safeError } from '../../../settings/video-settings/src/validation.ts'
import { createDefaultStyles } from '../../../settings/video-settings/src/style.ts'
import { VideoSettings, type VideoSettingsProps } from '../src/client/VideoSettings.tsx'
import { VideoSettingsController, type VideoSettingsView } from '../src/client/controller.ts'
import type { PreviewMedia } from '../src/client/MediaPreview.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
let canvasContext: MockInstance<HTMLCanvasElement['getContext']>
beforeEach(() => { canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null) })

function imageSample(sampleId: string, label: string, source: string): SampleInfo {
  return { sampleId, label, kind: 'image', provenance: source }
}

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
    samples: [imageSample('classic-cover-sample', 'Cover sample', 'fixture')],
    sampleAvailability: { status: 'AVAILABLE', code: null }, limits: {}, currentTask: null,
    busy: false, writeUncertain: false, previewing: false, adjacentBusy: false, adjacentFailed: false,
    externalPreview: false, changes: [], content: { title: '深夜咖啡', subtitle: '两杯咖啡的清晨' },
    source: { sampleId: 'classic-cover-sample', frameSeconds: 0 }, inputVersion: 1, previewInputVersion: 1, resetVersion: 0,
    draft: { draftId: 'draft-a', version: 1, baseRevision: 'defaults-a', target, scope: 'defaults', task: null,
      style: styles.covers.douyin![orientation], preview, dirty: false, updatedAt: 1 },
  }
  const loadMedia = vi.fn(async (p: Preview): Promise<PreviewMedia> => ({ id: p.previewId,
    src: `data:image/png;base64,${p.previewId}`, kind: 'image', width: 1080, height: 1440, caption: p.previewId }))
  const dictionary = locale === 'zh' ? zh : en
  const props = { t: (key: keyof typeof zh) => dictionary[key], useVideoSettings: (
    select: (s: VideoSettingsView) => unknown,
  ) => select(state),
  activate: vi.fn(async () => {}), deactivate: vi.fn(), refresh: vi.fn(async () => {}), loadFonts: vi.fn(async () => {}),
  select: vi.fn(async () => {}), patch: vi.fn(async () => {}), reset: vi.fn(async () => {}), copy: vi.fn(async () => {}),
  preview: vi.fn(async () => {}), saveDefault: vi.fn(async () => {}), applyTask: vi.fn(async () => {}),
  setContent: vi.fn(), setSource: vi.fn(), setClip: vi.fn(), upload: vi.fn(), loadMedia,
  deliveryCheck: { list: vi.fn(async () => ({ mode: 'auto', items: [] })), setMode: vi.fn(), logs: vi.fn(), showFiles: vi.fn() },
  renderSlot: vi.fn(),
  } as VideoSettingsProps
  const view = render(<VideoSettings {...props} />)
  return { state, preview, props, loadMedia, view, rerender: () =>{  view.rerender(<VideoSettings {...props} />) } }
}

it.each(['vertical', 'horizontal'] as const)('copies a %s cover to the selected platforms in that orientation', async (orientation) => {
  const f = fixture('zh', orientation)
  await f.view.findByRole('img', { name: 'preview-a' })
  const covers = f.state.platforms[0]!.covers
  f.state.platforms = [...f.state.platforms, { id: 'wechat_channels', label: '视频号', covers }, { id: 'kuaishou', label: '快手', covers }]
  f.rerender()
  fireEvent.click(f.view.getByRole('button', { name: zh.copy }))
  const panel = within(f.view.getByRole('group', { name: zh.chooseTargets }))
  const choices = panel.getAllByRole('checkbox')
  expect(choices).toHaveLength(2)
  const direction = orientation === 'vertical' ? zh.portrait : zh.landscape
  fireEvent.click(panel.getByRole('checkbox', { name: `视频号 · ${direction}` }))
  fireEvent.click(panel.getByRole('button', { name: zh.copy }))
  const wechat = { kind: 'cover', platform: 'wechat_channels', orientation }
  expect(f.props.copy).toHaveBeenLastCalledWith([wechat])
  fireEvent.click(panel.getByRole('checkbox', { name: `快手 · ${direction}` }))
  fireEvent.click(panel.getByRole('button', { name: zh.copy }))
  expect(f.props.copy).toHaveBeenLastCalledWith([wechat, { kind: 'cover', platform: 'kuaishou', orientation }])
})

it.each(['zh', 'en'] as const)('keeps expected font fitting out of warnings and explains a real cover overflow in %s', async (locale) => {
  const f = fixture(locale)
  const fitting = '{"code":"TEXT_FONT_FITTED","from":172,"role":"title","to":154}'
  const overflow = '{"bounds":[12,0,70,60],"code":"TEXT_SAFE_INSET_EXCEEDED","role":"subtitle"}'
  f.preview.warnings = [fitting, overflow, '{"code":"NEW_RENDERER_EVENT","internalValue":"render-only"}', 'UNRECOGNIZED_WARNING']
  f.rerender()
  await act(async () => {})
  const warnings = f.view.getByText(/UNRECOGNIZED_WARNING/).textContent
  expect(warnings).not.toContain(fitting)
  expect(warnings).not.toContain(overflow)
  expect(warnings).not.toContain('render-only')
  expect(warnings).toContain(locale === 'zh' ? '封面文字超出安全区' : 'Cover text exceeds the safe area')
})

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
  'does not present an obsolete %s result as the current cover', async (kind) => {
    const f = fixture()
    await f.view.findByRole('img', { name: 'preview-a' })
    if (kind === 'draft') f.state.draft = { ...f.state.draft!, version: 2 }
    if (kind === 'input') f.state.inputVersion++
    if (kind === 'source') f.state.source = { sampleId: 'other-sample' }
    if (kind === 'target') f.state.draft = { ...f.state.draft!, preview: { ...f.preview, target: { ...f.preview.target, platform: 'kuaishou' } as Preview['target'] } }
    if (kind === 'draftId') f.state.draft = { ...f.state.draft!, preview: { ...f.preview, draftId: 'another-draft' } }
    if (kind === 'missing') f.state.draft = { ...f.state.draft!, preview: null }
    f.rerender()
    await waitFor(() => {
      expect(f.view.queryByRole('img', { name: 'preview-a' })).toBeNull()
    })
    expect(f.view.getAllByText('横竖封面会随设置自动更新，也可点击“预览效果”重新生成。').length).toBeGreaterThan(0)
    expect(f.view.queryByRole('region', { name: zh.styleExample })).toBeNull()
    expect(canvasContext).not.toHaveBeenCalled()
  },
)

it('does not show the previous image as a newly selected preview while its media is loading', async () => {
  const f = fixture()
  await f.view.findByRole('img', { name: 'preview-a' })
  let resolveMedia!: (m: PreviewMedia) => void
  f.loadMedia.mockImplementationOnce(() => new Promise((resolve) => { resolveMedia = resolve }))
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

it.each(['vertical', 'horizontal'] as const)('automatically loads %s with the existing Preview action without saving settings', async (orientation) => {
  vi.useFakeTimers()
  const f = fixture('zh', orientation)
  f.state.draft = { ...f.state.draft!, preview: null }
  f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(f.props.preview).toHaveBeenCalledTimes(1)
  expect(canvasContext).not.toHaveBeenCalled()
  fireEvent.click(f.view.getByRole('button', { name: zh.preview }))
  expect(f.props.preview).toHaveBeenCalledTimes(2)
  expect(f.props.patch).not.toHaveBeenCalled()
  expect(f.props.saveDefault).not.toHaveBeenCalled()
  expect(f.props.applyTask).not.toHaveBeenCalled()
})

it('keeps an overlong cover subtitle editable and resumes automatic and manual preview at ten code points', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.state.draft = { ...f.state.draft!, preview: null }
  vi.mocked(f.props.setContent).mockImplementation((content) => {
    f.state.content = content
    f.state.inputVersion++
    f.rerender()
  })
  const input = f.view.getByRole('textbox', { name: zh.subTitle }) as HTMLInputElement
  const preview = f.view.getByRole('button', { name: zh.preview }) as HTMLButtonElement
  const ten = '𠮷一二三四五六七八。'
  fireEvent.change(input, { target: { value: ten + ' ' } })
  expect(input.value).toBe(ten + ' ')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(f.view.getByText(/11 \/ 10/).textContent).toContain('封面副标题最多 10 个字')
  expect(preview.disabled).toBe(true)
  fireEvent.click(preview)
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(f.props.preview).not.toHaveBeenCalled()
  fireEvent.click(f.view.getByRole('button', { name: zh.saveDefault }))
  expect(f.props.saveDefault).toHaveBeenCalledOnce()
  fireEvent.change(input, { target: { value: ten } })
  expect(input.getAttribute('aria-invalid')).toBe('false')
  expect(f.view.getByText('10 / 10')).toBeTruthy()
  expect(preview.disabled).toBe(false)
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  fireEvent.click(preview)
  expect(f.props.preview).toHaveBeenCalledTimes(2)
})

it('sends ten cover subtitle code points and long main title and video subtitle samples, but never eleven cover subtitle code points', async () => {
  const f = fixture()
  const call = vi.fn(async () => { throw new Error('stop after observing the preview request') })
  const controller = new VideoSettingsController(call)
  controller.state.set(f.state)
  const ten = '𠮷一二三四五六七八。'
  const samples = { title: '长'.repeat(30), subtitleText: '字'.repeat(30) }
  controller.setContent({ ...samples, subtitle: ten + ' ' })
  await controller.preview()
  expect(call).not.toHaveBeenCalled()
  controller.setContent({ ...samples, subtitle: ten })
  await controller.preview()
  expect(call).toHaveBeenCalledWith(expect.objectContaining({
    action: 'preview', content: { ...samples, subtitle: ten },
  }), expect.any(AbortSignal))
})

it.each(['stale', 'platform', 'orientation', 'source', 'mediaId'] as const)('does not display an obsolete adjacent %s image', async (kind) => {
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

it.each(['zh', 'en'] as const)('explains fitted sizing and line spacing without changing stored values in %s', async (locale) => {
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
      const id = f.state.draft.preview!.previewId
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
  expect(canvasContext).not.toHaveBeenCalled()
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
  expect(f.view.getByRole('alert').textContent).toContain('调整样图或文字')
  fireEvent.click(f.view.getByRole('button', { name: zh.preview }))
  expect(f.props.preview).toHaveBeenCalledTimes(2)
  f.state.content = { title: '另一个标题' }; f.state.inputVersion++; f.rerender()
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(f.props.preview).toHaveBeenCalledTimes(3)
})

it('places a subtitle on the chosen safe edge or centre and leaves manual positioning editable', async () => {
  const f = fixture()
  const style = { ...f.state.styles!.subtitle, safeLeft: .08, safeRight: .12, x: .37 }
  f.state.draft = { ...f.state.draft!, target: { kind: 'subtitle', ratio: '9:16' }, style }
  f.rerender()
  const align = f.view.getByRole('group', { name: zh.alignment })
  for (const [value, x] of [['left', .08], ['right', .88], ['center', .5]] as const) {
    fireEvent.click(within(align).getByRole('radio', { name: zh[value] }))
    expect(f.props.patch).toHaveBeenLastCalledWith({ align: value, x })
    f.state.draft = { ...f.state.draft, style: { ...style, align: value, x } }
    f.rerender()
  }
  const x = f.view.getByRole('spinbutton', { name: zh.horizontal })
  fireEvent.change(x, { target: { value: '37' } })
  fireEvent.blur(x)
  expect(f.props.patch).toHaveBeenLastCalledWith({ x: .37 })
})

it('switches between local cover samples without showing the previous image or changing saved styles', async () => {
  const f = fixture()
  const alternate = imageSample('cover-layout-sample', '排版样图', 'BUNDLED_LAYOUT_EXAMPLE')
  f.state.samples = [...f.state.samples, alternate]
  f.rerender()
  await f.view.findByRole('img', { name: 'preview-a' })
  fireEvent.click(f.view.getByRole('button', { name: '示例素材' }))
  fireEvent.click(await f.view.findByText('排版样图'))
  expect(f.props.setSource).toHaveBeenCalledWith({ sampleId: alternate.sampleId })
  f.state.source = { sampleId: alternate.sampleId }
  f.state.inputVersion++
  f.rerender()
  expect(f.view.queryByRole('img', { name: 'preview-a' })).toBeNull()
  f.state.draft = { ...f.state.draft!, preview: { ...f.preview, previewId: 'layout-image', sourceSha256: 'layout-png-sha' } }
  f.state.previewInputVersion = f.state.inputVersion
  f.rerender()
  await f.view.findByRole('img', { name: 'layout-image' })
  expect(f.props.saveDefault).not.toHaveBeenCalled()
  expect(f.props.upload).not.toHaveBeenCalled()
})


it.each([false, true])('shows the missing character and a usable next step, registered alternative %s', async (available) => {
  const f = fixture()
  const face = { fontId: 'classic-cover-title', family: 'Test Family', style: 'Bold', faceIndex: 0, available: true }
  f.state.fonts = [face]
  f.state.content = { title: '汉字🥹' }
  f.state.error = safeError(Object.assign(new Error('internal renderer details'), {
    code: 'FONT_MISSING_GLYPHS', details: { missingCodepoints: ['U+1F979'], fontField: 'fontId', ...(available ? { fontChoice: face } : {}) },
  }))
  f.rerender()
  const alert = f.view.getByRole('alert').textContent
  expect(alert).toContain('🥹')
  expect(alert).toContain(available ? 'Test Family' : '更换文字')
  expect(alert).not.toContain('internal renderer details')
  expect(f.view.getByRole('button', { name: zh.preview }).hasAttribute('disabled')).toBe(false)
  expect(f.view.getByRole('button', { name: zh.saveDefault }).hasAttribute('disabled')).toBe(false)
})


it('keeps the selected local sample when switching cover platforms and clears it on leaving covers', async () => {
  const f = fixture()
  const draft = f.state.draft!
  const controller = new VideoSettingsController(async (request) => {
    if (request.action !== 'openDraft') throw new Error('Unexpected call')
    return { ok: true, action: 'openDraft', ...f.state.identity!, draft: { ...draft, draftId: JSON.stringify(request.target), target: request.target } }
  })
  controller.state.set({ ...f.state, samples: [...f.state.samples, imageSample('cover-layout-sample', '排版样图', 'local')] })
  controller.setSource({ sampleId: 'cover-layout-sample' })
  for (const platform of ['wechat_channels', 'kuaishou']) {
    await controller.select({ kind: 'cover', platform, orientation: 'horizontal' }, undefined, true)
    expect(controller.state.getSnapshot().draft?.target).toEqual({ kind: 'cover', platform, orientation: 'horizontal' })
    expect(controller.state.getSnapshot().source).toEqual({ sampleId: 'cover-layout-sample' })
  }
  await controller.select({ kind: 'subtitle' }, undefined, true)
  expect(controller.state.getSnapshot().source).toBeUndefined()
})

it('previews a measured face-safe position only for the current draft', async () => {
  const f = fixture()
  f.preview.warnings = ['COVER_FACE_TEXT_OVERLAP']
  f.preview.measurements = { targets: [{ target: f.preview.target, faceSafety: {
    status: 'MEASURED', overlapRoles: ['title'], suggestedShiftY: -0.12,
  } }] }
  f.rerender()
  const button = await f.view.findByRole('button', { name: '预览避开人脸的位置' })
  expect(f.props.patch).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(f.props.patch).toHaveBeenCalledTimes(1)
  expect(f.props.saveDefault).not.toHaveBeenCalled()
  f.preview.draftVersion += 1
  f.rerender()
  expect(f.view.queryByRole('button', { name: '预览避开人脸的位置' })).toBeNull()
})
