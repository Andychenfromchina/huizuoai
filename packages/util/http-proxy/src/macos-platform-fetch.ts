/** A macOS manual proxy fallback scoped to one trusted platform origin. */
import { execFile } from 'node:child_process'
import { Dispatcher1Wrapper, ProxyAgent } from 'undici'
import { isLoopbackHost, type EnvLookup } from './policy.ts'

const PROXY_NAMES = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']

function manualProxy(text: string, target: URL): string | undefined {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim())
  if (lines.shift() !== '<dictionary> {' || lines.pop() !== '}') throw new Error('FORMAT')
  const values = new Map<string, string>()
  const exceptions: string[] = []
  const remaining = lines.values()
  for (const line of remaining) {
    if (line === '') continue
    if (line === 'ExceptionsList : <array> {') {
      if (values.has('ExceptionsList')) throw new Error('FORMAT')
      values.set('ExceptionsList', 'present')
      for (;;) {
        const entry = remaining.next()
        if (entry.done) throw new Error('EXCEPTIONS')
        if (entry.value === '}') break
        const item = /^\d+ : ([A-Za-z0-9._*-]+)$/.exec(entry.value)?.[1]
        if (item === undefined) throw new Error('EXCEPTIONS')
        exceptions.push(item)
      }
      continue
    }
    const pair = /^([A-Za-z][A-Za-z0-9]*) : ([^<>]*)$/.exec(line)
    const key = pair?.[1], value = pair?.[2]
    if (key === undefined || value === undefined || values.has(key)) throw new Error('SCOPED_OR_FORMAT')
    values.set(key, value)
  }
  for (const name of ['ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable', 'ExcludeSimpleHostnames', 'HTTPEnable', 'HTTPSEnable', 'SOCKSEnable']) {
    const value = values.get(name)
    if (value !== undefined && value !== '0' && value !== '1') throw new Error('FORMAT')
  }
  if (values.get('ProxyAutoConfigEnable') === '1' || values.get('ProxyAutoDiscoveryEnable') === '1') throw new Error('PAC')
  const host = target.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (isLoopbackHost(host) || values.get('ExcludeSimpleHostnames') === '1' && !/[.:]/.test(host)) return undefined
  for (const item of exceptions) {
    // macOS wildcard exceptions apply to this hostname only; they are never converted to NO_PROXY.
    const pattern = item.toLowerCase().replace(/\.$/, '').split('*')
      .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    if (new RegExp(`^${pattern}$`).test(host)) return undefined
  }
  const scheme = target.protocol === 'https:' ? 'HTTPS' : 'HTTP'
  if (values.get(`${scheme}Enable`) !== '1') {
    if (values.get('SOCKSEnable') === '1') throw new Error('SOCKS_ONLY')
    return undefined
  }
  const hostname = values.get(`${scheme}Proxy`), port = values.get(`${scheme}Port`)
  if (!hostname || !/^(?:[A-Za-z0-9._-]+|\[[0-9a-fA-F:]+\])$/.test(hostname)
    || !port || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('ADDRESS')
  return new URL(`http://${hostname}:${port}`).href
}

/**
 * Use the system manual HTTP(S) proxy for one platform origin only when no launch layer declares proxy variables.
 * Other origins and explicit proxy settings keep the original fetch; PAC/scoped or unsupported exception syntax is not adopted.
 * @param platformBaseUrl Trusted platform URL, without embedded credentials.
 * @param environment Complete launch snapshot, including the Harness-home environment file.
 * @param report Receives fixed diagnostic codes only, never addresses or environment values.
 * @param platform Operating-system boundary; defaults to the current Node platform.
 * @returns A scoped fetch and an idempotent disposer which aborts its owned proxy connections.
 */
export async function createMacOSPlatformFetch(
  platformBaseUrl: string, environment: EnvLookup | undefined, report: (code: string) => void,
  platform: NodeJS.Platform = process.platform,
): Promise<{ fetch: typeof globalThis.fetch; dispose: () => Promise<void> }> {
  const original = globalThis.fetch
  const unchanged = { fetch: original, dispose: async () => {} }
  const notify = (code: string) => { try { report(`DESKTOP_PLATFORM_PROXY_${code}`) } catch { /* Diagnostics cannot change routing. */ } }
  if (platform !== 'darwin') return unchanged
  if (!environment) { notify('ENVIRONMENT_UNAVAILABLE'); return unchanged }
  if (PROXY_NAMES.some(name => environment.get(name) !== undefined || environment.get(name.toUpperCase()) !== undefined)) return unchanged
  let target: URL
  try {
    target = new URL(platformBaseUrl)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('origin')
  } catch { notify('ORIGIN_INVALID'); return unchanged }
  if (isLoopbackHost(target.hostname)) return unchanged
  const configuredTimeout = environment.get('DSH_DESKTOP_SYSTEM_PROXY_TIMEOUT_MS')?.value ?? '2000'
  const timeout = Number(configuredTimeout)
  if (!/^\d+$/.test(configuredTimeout) || !Number.isSafeInteger(timeout) || timeout < 100 || timeout > 10000) {
    notify('TIMEOUT_INVALID'); return unchanged
  }
  let text: string
  try {
    text = await new Promise<string>((resolve, reject) => {
      execFile('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout, maxBuffer: 65536 },
        (error, stdout) => { if (error) reject(new Error('scutil failed', { cause: error })); else resolve(stdout) })
    })
  } catch { notify('READ_FAILED'); return unchanged }
  let proxy: string | undefined
  try { proxy = manualProxy(text, target) }
  catch (error) {
    const code = error instanceof Error && ['FORMAT', 'SCOPED_OR_FORMAT', 'EXCEPTIONS', 'PAC', 'ADDRESS', 'SOCKS_ONLY'].includes(error.message)
      ? error.message : 'FORMAT'
    notify(`UNSUPPORTED_${code}`); return unchanged
  }
  if (!proxy) return unchanged
  // Node's built-in fetch uses Dispatcher v1; undici's public wrapper preserves that API.
  const dispatcher = new Dispatcher1Wrapper(new ProxyAgent({ uri: proxy }))
  let disposal: Promise<void> | undefined
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== target.origin) return original(input, init)
    if (disposal) return Promise.reject(new TypeError('DESKTOP_PLATFORM_PROXY_DISPOSED'))
    // Preserve body, headers, credentials and cancellation; never redirect a member credential or retry a send.
    const request = { ...init, redirect: 'error' as const, dispatcher }
    return original(input, request)
  }
  notify('APPLIED')
  return { fetch, dispose: () => disposal ??= dispatcher.destroy() }
}
