import { expect, it } from 'vitest'
import { classicStyle, patchStyle } from '../src/style.ts'
import type { CoverStyle } from '../src/types.ts'

it('aligns cover text to the text area and preserves independent manual positions', () => {
  const target = { kind: 'cover', platform: 'douyin', orientation: 'vertical' } as const
  const style = classicStyle(target) as CoverStyle
  for (const role of ['title', 'subtitle'] as const) {
    for (const [align, expected] of [['left', .1], ['center', .5], ['right', .9]] as const) {
      const changed = patchStyle(target, style, { [role]: { align } }) as CoverStyle
      expect(changed[role]).toEqual({ ...style[role], align, x: expected })
    }
  }
  const custom = patchStyle(target, style, { title: { align: 'left', x: .28 } }) as CoverStyle
  expect(custom.title.x).toBe(.28)
  expect((patchStyle(target, custom, { title: { color: '#ffffff' } }) as CoverStyle).title.x).toBe(.28)
  const narrow = patchStyle(target, style, { textMaxWidth: .64, title: { align: 'right' } }) as CoverStyle
  expect(narrow.title.x * narrow.canvas.width).toBe(Math.floor(.82 * narrow.canvas.width))
  expect(style.title.x).toBe(.5)
})
