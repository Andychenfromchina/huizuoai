import { expect, it } from 'vitest'
import { classicStyle, createDefaultStyles, getStyle, subtitleDefaults, targetKey } from '../src/style.ts'
import { SUBTITLE_RATIOS, type SubtitleStyle } from '../src/types.ts'

it('uses 15px for every initial and reset subtitle style', () => {
  for (const ratio of SUBTITLE_RATIOS) {
    const target = { kind: 'subtitle', ratio } as const
    expect((classicStyle(target) as SubtitleStyle).stroke.widthPx).toBe(15)
    expect((getStyle(createDefaultStyles(), target) as SubtitleStyle).stroke.widthPx).toBe(15)
  }
})

it('recognizes inherited 30px settings and preserves explicitly saved widths and frozen inputs', () => {
  const saved = createDefaultStyles()
  saved.subtitle.stroke.widthPx = 30
  saved.subtitleRatios!['1:1']!.stroke.widthPx = 30
  saved.subtitleRatios!['4:3']!.stroke.widthPx = 22
  const live = subtitleDefaults(saved, [targetKey({ kind: 'subtitle' })])
  expect(live.subtitle.stroke.widthPx).toBe(15)
  expect(live.subtitleRatios!['1:1']!.stroke.widthPx).toBe(30)
  expect(live.subtitleRatios!['4:3']!.stroke.widthPx).toBe(22)
  expect(saved.subtitle.stroke.widthPx).toBe(30)
})
