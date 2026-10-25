// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type {} from '../src/client/index.ts'
import { TurnErrorNodeView, type TerminalRetryInjected } from '../src/client/chat/MessageItem.tsx'
import { en, zh } from '../src/client/locale.ts'
afterEach(cleanup)

const offer = { available: true, consumed: false, offerId: '94a1558a-5851-4c35-a3ed-ae69f339b735', requestId: 'original', userMessageId: 'message' }
function props(retryFailedTurn: TerminalRetryInjected['retryFailedTurn'], code = 'TRANSPORT') {
  return { node: { data: { code, seq: 7, message: 'connection failed' } },
    t: (key: keyof typeof zh) => zh[key], retryFailedTurn,
    retryEvents: { subscribe: () => () => {}, getSnapshot: () => 0 },
  } as unknown as ComponentProps<typeof TurnErrorNodeView>
}

it('submits the original offer once and shows consumed status after refreshing', async () => {
  let consumed = false
  let finish: (() => void) | undefined
  const call = vi.fn<TerminalRetryInjected['retryFailedTurn']>(async request => {
    if (request.action === 'inspect') return consumed ? { available: false, consumed: true } : offer
    expect(request).toEqual({ action: 'retry', failedEndSeq: 7, offerId: offer.offerId, requestId: 'original', userMessageId: 'message' })
    await new Promise<void>(resolve => { finish = resolve })
    consumed = true
    return { available: false, consumed: true }
  })
  const view = render(<TurnErrorNodeView {...props(call)} />)
  const button = await view.findByRole('button', { name: '重试原请求' })
  fireEvent.click(button); fireEvent.click(button)
  expect(call.mock.calls.filter(([request]) => request.action === 'retry')).toHaveLength(0)
  // Exercise React's installed handler with a controlled trusted-event fixture;
  // jsdom clicks remain untrusted and this does not simulate a native device click.
  const propsKey = Object.keys(button).find(key => key.startsWith('__reactProps$'))
  expect(propsKey).toBeDefined()
  if (propsKey === undefined) throw new Error('React event props key is missing')
  const installedProps = (button as unknown as Record<string, { onClick: (event: { isTrusted: boolean }) => void }>)[propsKey]
  if (installedProps === undefined) throw new Error('React event props are missing')
  const handler = installedProps.onClick
  expect(typeof handler).toBe('function')
  act(() => { handler({ isTrusted: true }); handler({ isTrusted: true }) })
  expect(call.mock.calls.filter(([request]) => request.action === 'retry')).toHaveLength(1)
  finish!()
  await view.findByText('本失败链的一次重试机会已使用；原失败记录已保留，结果请查看后续回合。')
  expect(view.queryByRole('button')).toBeNull()
})

it('shows bounded inspect failure feedback and does not offer a retry', async () => {
  const call = vi.fn<TerminalRetryInjected['retryFailedTurn']>().mockRejectedValue({ code: 'PRIVATE_ERROR_VALUE' })
  const view = render(<TurnErrorNodeView {...props(call)} />)
  const status = await view.findByText(zh['message.retryInspectFailed'])
  expect(status.getAttribute('data-retry-error')).toBe('RETRY_INSPECT_UNAVAILABLE')
  expect(view.queryByRole('button')).toBeNull()
  expect(en['message.retryInspectFailed']).toContain('original request')
})

it('ignores an inspection that completes after the node changes', async () => {
  let finish: ((value: typeof offer) => void) | undefined
  const call = vi.fn<TerminalRetryInjected['retryFailedTurn']>(() => new Promise(resolve => { finish = resolve }))
  const view = render(<TurnErrorNodeView {...props(call)} />)
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1))
  view.rerender(<TurnErrorNodeView {...props(call, 'TIMEOUT')} />)
  finish!(offer)
  await Promise.resolve()
  expect(call).toHaveBeenCalledTimes(1)
  expect(view.queryByRole('button')).toBeNull()
})
