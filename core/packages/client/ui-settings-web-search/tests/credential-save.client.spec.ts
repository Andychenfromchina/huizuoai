import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { WebSearchCardController } from '../src/client/web-search-card-controller.ts'

it('sends one operation ID per explicit credential save and suppresses concurrent clicks', async () => {
  let configured = false
  let finish: (() => void) | undefined
  const set = vi.fn(async (_ref: string, _value: string, operationId: string) => {
    expect(operationId).toMatch(/^[a-f0-9-]{36}$/)
    await new Promise<void>(resolve => { finish = resolve })
    configured = true
    return { ok: true, value: undefined }
  })
  const ctx = { remote: { credentials: {
    set,
    describe: async () => ({ ok: true, value: { DEEPSEEK_API_KEY: { configured, writable: true } } }),
  } } } as unknown as Context
  const controller = new WebSearchCardController({
    getSnapshot: () => ({ status: 'ready', value: {}, base: {}, user: {}, writable: true, revision: 1 }),
    subscribe: () => () => {}, mutate: async () => true,
  }, ctx)
  try {
    const face = controller.inject()
    face.edit('apiKey', 'test-only-credential')
    face.save(); face.save()
    expect(set).toHaveBeenCalledTimes(1)
    expect(set.mock.calls[0]?.slice(0, 2)).toEqual(['DEEPSEEK_API_KEY', 'test-only-credential'])
    finish!()
    await vi.waitFor(() => expect(face.hooks.webSearchCard.getSnapshot().saving).toBe(false))
    expect(face.hooks.webSearchCard.getSnapshot().apiKeyConfigured).toBe(true)
    face.edit('apiKey', 'another-test-value')
    face.save()
    expect(set).toHaveBeenCalledTimes(2)
    expect(set.mock.calls[1]?.[2]).not.toBe(set.mock.calls[0]?.[2])
    finish!()
    await vi.waitFor(() => expect(face.hooks.webSearchCard.getSnapshot().saving).toBe(false))
  } finally { controller.dispose() }
})
