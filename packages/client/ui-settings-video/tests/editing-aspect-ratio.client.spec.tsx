// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { classicEditing } from '../../../settings/video-settings/src/editing.js'
import { EditingControls } from '../src/client/EditingControls.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

it('reads the saved film aspect ratio and can change it or return to the source ratio', () => {
  const style = classicEditing()
  const props = { disabled: false, t: (key: keyof typeof zh) => zh[key], onChange: vi.fn() }
  const view = render(<EditingControls value={style} {...props} />)
  const field = () => view.getByRole('button', { name: '成片比例' })
  expect(field().textContent).toBe('跟随素材')
  for (const ratio of ['4:3', '9:16'] as const) {
    fireEvent.click(field())
    fireEvent.click(view.getByText(ratio))
    expect(props.onChange).toHaveBeenLastCalledWith({ outputAspectRatio: ratio })
    view.rerender(<EditingControls value={{ ...style, outputAspectRatio: ratio }} {...props} />)
    expect(field().textContent).toBe(ratio)
  }
  fireEvent.click(field())
  fireEvent.click(view.getByText('跟随素材'))
  expect(props.onChange).toHaveBeenLastCalledWith({ outputAspectRatio: null })
})
