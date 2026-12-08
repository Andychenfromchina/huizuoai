// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DeliveryCheckMode } from '@deepseek-ai/dsh-video-settings/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { mediaUploadErrorMessage, videoErrorText } from '../src/client/video-error-messages.ts'
import { en, zh } from '../src/client/locales.ts'
import { DeliveryCheckPanel } from '../src/client/DeliveryCheck.tsx'

const translator = (dictionary: typeof en): PropsLocale<'settings.video'>['t'] => (key, args) => {
  const text = Object.entries(dictionary).find(([name]) => name === key)?.[1] ?? key
  return text.replace(/\{(\w+)\}/gu, (_, name: string) => {
    const value = args?.[name]
    if (value === undefined || value === null) return ''
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
    throw new TypeError(`Unexpected non-scalar fixture parameter "${name}"`)
  })
}

afterEach(cleanup)

it('pairs each radio with its effect, opens on the stored mode and persists each choice', async () => {
  let stored: DeliveryCheckMode = 'observe'
  const api = {
    list: vi.fn(async () => ({ mode: stored, items: [] })),
    setMode: vi.fn(async (value: DeliveryCheckMode) => (stored = value)),
    logs: vi.fn(), showFiles: vi.fn(),
  }
  let view = render(<DeliveryCheckPanel api={api} t={translator(zh)} />)
  view.getByText('视频卡片').click()
  const options = [
    ['observe', '仅记录，不自动补全', '核对文件并记录结果'],
    ['off', '关闭', '暂停核对，保留记录'],
    ['auto', '自动补全（推荐）', '核对文件、补全卡片并记录结果'],
  ] as const
  await waitFor(() => { expect((view.getByRole('radio', { name: options[0][1] }) as HTMLInputElement).checked).toBe(true) })
  for (const [value, name, effect] of options) {
    const radio = view.getByRole('radio', { name }) as HTMLInputElement
    if (!radio.checked) fireEvent.click(radio)
    await waitFor(() => {
      expect(radio.checked).toBe(true)
      expect(stored).toBe(value)
      expect(document.getElementById(radio.getAttribute('aria-describedby') ?? '')?.textContent).toBe(effect)
    })
  }
  view.unmount()
  view = render(<DeliveryCheckPanel api={api} t={translator(zh)} />)
  view.getByText('视频卡片').click()
  await waitFor(() => { expect((view.getByRole('radio', { name: options[2][1] }) as HTMLInputElement).checked).toBe(true) })
  expect(api.setMode.mock.calls).toEqual([['off'], ['auto']])
})

it('reads delivery controls, recovery history and bounded error details in the selected language', async () => {
  const t = translator(en)
  const api = { list: vi.fn(async () => ({ mode: 'observe' as const, items: [] })), setMode: vi.fn(), logs: vi.fn(async () => []), showFiles: vi.fn() }
  const view = render(<DeliveryCheckPanel api={api} t={t} />)
  fireEvent.click(view.getByText(en.deliveryCards))
  await waitFor(() => { expect((view.getByRole('radio', { name: en.deliveryObserve }) as HTMLInputElement).checked).toBe(true) })
  fireEvent.click(view.getByRole('button', { name: en.deliveryLogs }))
  expect(await view.findByText(en.deliveryNoLogs)).toBeTruthy()
  expect(videoErrorText({ code: 'PRIVATE_UNKNOWN', message: 'secret-path' }, t)).toBe(en.errorUnknownReason)
  expect(mediaUploadErrorMessage('EDIT_DISK_SPACE_LOW', { requiredBytes: 1000000000, availableBytes: 0 }, t))
    .toBe(en.errorDiskLow + ' Required: 1.00 GB. Available: 0.00 GB.')
  expect(api.setMode).not.toHaveBeenCalled()
  expect(api.showFiles).not.toHaveBeenCalled()
})
