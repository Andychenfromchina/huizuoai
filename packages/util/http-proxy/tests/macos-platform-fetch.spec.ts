import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMacOSPlatformFetch, proxyEnvironmentForChild, proxyRouteFor } from '../src/index.ts'
import type { EnvLookup } from '../src/policy.ts'

const os = vi.hoisted(() => ({ text: '', calls: 0 }))
vi.mock('node:child_process', () => ({ execFile: (
  file: string, args: string[], options: { timeout: number }, callback: (error: Error | null, stdout: string) => void,
) => {
  expect(file).toBe('/usr/sbin/scutil'); expect(args).toEqual(['--proxy']); expect(options.timeout).toBe(2000)
  os.calls++; callback(null, os.text)
} }))
const exceptions = ['*zhihu.com', '*zhimg.com', '*jd.com', '100ime-iat-api.xfyun.cn', '*360buyimg.com',
  'localhost', '*.local', '127.*', '10.*', '172.16.*', '172.17.*', '172.18.*', '172.19.*', '172.2*',
  '172.30.*', '172.31.*', '192.168.*']
function settings(extra = '', entries = exceptions): string {
  return `<dictionary> {\n  HTTPEnable : 1\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 7892\n  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 7892\n  SOCKSEnable : 1\n  SOCKSProxy : 127.0.0.1\n  SOCKSPort : 7892\n  ProxyAutoConfigEnable : 0\n  ExceptionsList : <array> {\n${entries.map((item, i) => `    ${i} : ${item}`).join('\n')}\n  }\n${extra}\n}`
}
const env = (values: Record<string, string> = {}): EnvLookup => ({
  get: name => Object.hasOwn(values, name) ? { value: values[name]! } : undefined,
})
afterEach(() => { vi.unstubAllGlobals(); os.calls = 0 })

describe('macOS platform-origin fallback', () => {
  it('forwards scoped fetch parameters without changing other origins or global routing', async () => {
    os.text = settings()
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_input, init) => {
      if (!Object.hasOwn(init ?? {}, 'dispatcher')) throw new TypeError('direct connection unavailable')
      return Response.json({ code: 'UNAUTHORIZED' }, { status: 401 })
    })
    vi.stubGlobal('fetch', fetch)
    const childBefore = proxyEnvironmentForChild(), globalBefore = proxyRouteFor(new URL('https://membership.invalid'))
    const codes: string[] = []
    const transport = await createMacOSPlatformFetch('https://membership.invalid', env(), code => codes.push(code), 'darwin')
    const controller = new AbortController(), headers = { authorization: 'Bearer fixture-session' }
    try {
      expect((await transport.fetch('https://membership.invalid/v1/harness/account-state',
        { signal: controller.signal, headers, credentials: 'omit' })).status).toBe(401)
      expect(fetch.mock.calls[0]?.[1]).toMatchObject({ signal: controller.signal, headers, credentials: 'omit', redirect: 'error' })
      await expect(transport.fetch('https://other.invalid/api')).rejects.toThrow('direct connection unavailable')
      expect(os.calls).toBe(1); expect(fetch).toHaveBeenCalledTimes(2)
      expect(codes).toEqual(['DESKTOP_PLATFORM_PROXY_APPLIED'])
      expect(proxyEnvironmentForChild()).toEqual(childBefore); expect(proxyRouteFor(new URL('https://membership.invalid'))).toEqual(globalBefore)
    } finally { await transport.dispose() }
    await expect(transport.fetch('https://membership.invalid/v1/me')).rejects.toThrow('DISPOSED')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each(['zhihu.com', 'sub.zhihu.com', '100ime-iat-api.xfyun.cn', '10.1.2.3', '172.20.1.1', '192.168.1.1', 'host.local'])
  ('keeps the original transport when the target matches the system exception %s', async (host) => {
    os.text = settings()
    const transport = await createMacOSPlatformFetch(`https://${host}`, env(), () => {}, 'darwin')
    expect(transport.fetch).toBe(globalThis.fetch); await transport.dispose()
  })

  it.each(['HTTP_PROXY', 'https_proxy', 'ALL_PROXY', 'no_proxy'])('honors explicit %s even when empty', async (name) => {
    const transport = await createMacOSPlatformFetch('https://membership.invalid', env({ [name]: '' }), () => {}, 'darwin')
    expect(transport.fetch).toBe(globalThis.fetch); expect(os.calls).toBe(0)
  })

  it('does not pretend to support PAC, SOCKS-only routing or CIDR exceptions', async () => {
    for (const text of [settings().replace('ProxyAutoConfigEnable : 0', 'ProxyAutoConfigEnable : 1'),
      settings().replace('HTTPSEnable : 1', 'HTTPSEnable : 0'), settings('', ['10.0.0.0/8'])]) {
      os.text = text
      const codes: string[] = []
      const transport = await createMacOSPlatformFetch('https://membership.invalid', env(), code => codes.push(code), 'darwin')
      expect(transport.fetch).toBe(globalThis.fetch); expect(codes[0]).toMatch(/^DESKTOP_PLATFORM_PROXY_UNSUPPORTED_/)
    }
  })

  it('keeps TLS and abort failures on the original one-attempt path', async () => {
    os.text = settings()
    const failure = new TypeError('fixture TLS error')
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(failure)
    vi.stubGlobal('fetch', fetch)
    const transport = await createMacOSPlatformFetch('https://membership.invalid', env(), () => {}, 'darwin')
    try {
      await expect(transport.fetch('https://membership.invalid/v1/me')).rejects.toBe(failure)
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally { await transport.dispose() }
  })
})
