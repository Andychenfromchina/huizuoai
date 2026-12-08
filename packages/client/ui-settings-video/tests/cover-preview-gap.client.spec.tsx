// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoverStyle, FontInfo } from '@deepseek-ai/dsh-video-settings/types'
import { createDefaultStyles } from '../../../settings/video-settings/src/style.ts'
import { CoverDraftPreview } from '../src/client/CoverDraftPreview.tsx'
import { CoverControls } from '../src/client/StyleControls.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
beforeEach(() => {
  // Deterministic browser font metrics, including bearings outside the draw origin.
  const context = {
    font: '', textBaseline: 'top',
    measureText(text: string) {
      const size = Number(/([\d.]+)px/.exec(this.font)![1])
      return { width: text.length * size * .5, actualBoundingBoxLeft: 2.25,
        actualBoundingBoxRight: text.length * size * .5 - 2.25,
        actualBoundingBoxAscent: -size * .125, actualBoundingBoxDescent: size * .825,
        alphabeticBaseline: 0, emHeightAscent: 0, emHeightDescent: 0, fontBoundingBoxAscent: 0,
        fontBoundingBoxDescent: 0, hangingBaseline: 0, ideographicBaseline: 0 } satisfies TextMetrics
    },
  } satisfies Pick<CanvasRenderingContext2D, 'font' | 'textBaseline' | 'measureText'>
  vi.mocked(vi.spyOn(HTMLCanvasElement.prototype, 'getContext'), { partial: true }).mockReturnValue(context)
})

const fonts: FontInfo[] = ['classic-cover-title', 'classic-cover-subtitle'].map(fontId => ({
  fontId, faceIndex: 0, family: 'Cover Test', style: 'Medium', available: true,
}))

function example(style: CoverStyle, title = '仅一成能赚钱', subtitle = '两个人的清晨') {
  return render(<CoverDraftPreview current={style} adjacent={undefined} content={{ title, subtitle }} fonts={fonts}
    fontStatus="ready" loadFonts={vi.fn(async () => {})} portraitSrc="data:image/png;base64,fixture"
    t={key => zh[key as keyof typeof zh]} currentOrientation="vertical" guides={false} onGuidesChange={vi.fn()} busy={false} />)
}

function style() {
  const value = createDefaultStyles(['douyin']).covers.douyin!.vertical
  value.title = { ...value.title, sizeMode: 'manual', fontSizePx: 120, maxLines: 2, lineSpacingPx: 7 }
  value.subtitle = { ...value.subtitle, sizeMode: 'manual', fontSizePx: 60, maxLines: 2, lineSpacingPx: 3 }
  value.title.stroke = { ...value.title.stroke, enabled: true, widthPx: 15 }
  value.subtitle.stroke = { ...value.subtitle.stroke, enabled: true, widthPx: 15 }
  value.title.y = .25
  value.overflow = 'warn'
  return value
}

function ink(container: HTMLElement, role: 'title' | 'subtitle') {
  const group = container.querySelector(`g[data-role="${role}"]`)!
  const size = Number(group.getAttribute('font-size'))
  const radius = Number(group.getAttribute('stroke-width')) / 2
  const ys = [...group.querySelectorAll('text')].map(line => Number(line.getAttribute('y')))
  return { size, firstY: Math.min(...ys), lastY: Math.max(...ys), top: Math.min(...ys) + size * .125 - radius,
    bottom: Math.max(...ys) + size * .825 + radius }
}

it.each([
  { gap: 0, title: '仅一成能赚钱', subtitle: '两个人的清晨', radius: 15 },
  { gap: 1.25, title: '仅一成能赚钱', subtitle: '两个人的清晨', radius: 15 },
  { gap: 1.25, title: '仅一成\n能赚钱', subtitle: '两个人\n的清晨', radius: 15 },
  { gap: 1.25, title: '仅一成能赚钱', subtitle: '两个人的清晨', radius: 0 },
])('keeps $gap em between line origins for $title / $subtitle with $radius px stroke', (row) => {
  const value = style()
  value.subtitle.gapEm = row.gap
  value.title.stroke.widthPx = value.subtitle.stroke.widthPx = row.radius
  const original = structuredClone(value)
  const { container } = example(value, row.title, row.subtitle)
  const main = ink(container, 'title'), sub = ink(container, 'subtitle')
  expect(sub.firstY - main.lastY).toBe(Math.floor(main.size * row.gap))
  expect(value).toEqual(original)
})

it('leaves absolute positioning independent of the title and its gap setting', () => {
  const value = style()
  value.subtitle.positionMode = 'absolute'
  value.subtitle.y = .7
  const first = example(value)
  const before = ink(first.container, 'subtitle')
  first.unmount()
  value.subtitle.gapEm = 8
  value.title.fontSizePx = 200
  const second = example(value, '另一个\n主标题')
  expect(ink(second.container, 'subtitle')).toEqual(before)
})

it('uses the displayed automatic title size as the em unit without changing manual subtitle size', () => {
  const value = style()
  value.title.sizeMode = 'classic-fit'
  value.subtitle.fontSizePx = 160
  value.subtitle.gapEm = .25
  const { container } = example(value, '仅一成', '副标题')
  const main = ink(container, 'title'), sub = ink(container, 'subtitle')
  expect(main.size).not.toBe(value.title.fontSizePx)
  expect(sub.size).toBe(160)
  expect(sub.firstY - main.lastY).toBe(Math.floor(main.size * .25))
})


it.each(['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform =>
  ['vertical', 'horizontal'].flatMap(orientation =>
    ['horizontal', 'vertical'].flatMap(axis => ['spinbutton', 'slider'].map(control => ({ platform, orientation, axis, control }))))))(
  'uses explicit subtitle coordinates when $platform $orientation $axis changes through $control', (row) => {
    const value = createDefaultStyles([row.platform]).covers[row.platform]![row.orientation as 'vertical' | 'horizontal']
    value.subtitle.positionMode = 'after-title'
    const original = structuredClone(value)
    const onChange = vi.fn()
    const view = render(<CoverControls value={value} onChange={onChange} t={key => key} fonts={fonts} limits={{}} disabled={false} />)
    const input = view.getAllByRole(row.control, { name: row.axis })[1]!
    fireEvent.change(input, { target: { value: '63' } })
    if (row.control === 'slider') fireEvent.pointerUp(input)
    else fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ subtitle: { [row.axis === 'horizontal' ? 'x' : 'y']: .63, positionMode: 'absolute' } })
    expect(value).toEqual(original)
  },
)

it('keeps the chosen subtitle mode when editing a non-position field', () => {
  const value = style()
  value.subtitle.positionMode = 'after-title'
  const onChange = vi.fn()
  const view = render(<CoverControls value={value} onChange={onChange} t={key => key} fonts={fonts} limits={{}} disabled={false} />)
  const input = view.getAllByRole('spinbutton', { name: 'spacing' })[1]!
  fireEvent.change(input, { target: { value: '9' } })
  fireEvent.blur(input)
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ subtitle: { lineSpacingPx: 9 } })
})

it('fits the two-line Kuaishou title above its subtitle and reports a title that reaches its readable floor', () => {
  const value = createDefaultStyles(['kuaishou']).covers.kuaishou!.horizontal
  expect(value.overflow).toBe('fit-font')
  const { container, unmount } = example(value, '汇作AI提高创作效率\n汇作AI提高创作效率', '每天都能轻松创作')
  const title = ink(container, 'title')
  const subtitle = ink(container, 'subtitle')
  expect(title.size).toBeGreaterThan(subtitle.size)
  expect(title.size).toBeGreaterThanOrEqual(49)
  expect(subtitle.size).toBeGreaterThanOrEqual(36)
  expect(container.textContent).not.toContain(zh.coverFitAdjustment)
  unmount()
  const longTitle = example(value, '创作'.repeat(64), '每天都能轻松创作')
  expect(ink(longTitle.container, 'title').size).toBe(49)
  expect(longTitle.container.textContent).toContain(zh.mainTitle)
  expect(longTitle.container.textContent).toContain(zh.coverFitAdjustment)
})
