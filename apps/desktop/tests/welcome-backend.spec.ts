import { describe, expect, it } from 'vitest'
import { connectDesktopWelcome } from '../src/welcome-backend.ts'

describe('desktop welcome Host authentication', () => {
  it('forwards the authority-bound Host cookie to local RPC calls', async () => {
    const calls: { url: string; cookie: string | undefined }[] = []
    const send = async (input: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url: input, cookie: init?.headers === undefined ? undefined : new Headers(init.headers).get('cookie') ?? undefined })
      if (!input.includes('/api/')) return new Response(null, { status: 200 })
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
      const request = JSON.parse(init.body) as { rpcId: string }
      return new Response(JSON.stringify({ type: 'server-response', rpcId: request.rpcId,
        result: { ok: true, value: { namespaces: [{ ns: 'locale', value: {} }] } } }), { status: 200 })
    }
    const backend = await connectDesktopWelcome('http://127.0.0.1:19387/?token=fixture', send,
      async () => 'dsh-auth=host-cookie')
    await expect(backend.readLocalePreference()).resolves.toBeNull()
    expect(calls.map(call => call.cookie)).toEqual([undefined, 'dsh-auth=host-cookie'])
    expect(calls[1]?.url).toBe('http://127.0.0.1:19387/api/settings/describe')
  })
})
