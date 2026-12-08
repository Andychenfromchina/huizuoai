/** Local Web document and authenticated HTTP forwarding for the application window. */
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { Readable, Writable } from 'node:stream'

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon',
}
const BOOT = '<script>globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()</script>'

/**
 * Read an application-owned static asset; the index waits for asynchronous Host injections.
 * @param request - Local application request.
 * @param root - Packaged Web dist directory.
 * @returns Static response, or a missing/invalid path response.
 */
export async function serveWebDocument(request: Request, root: string): Promise<Response> {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
  const url = new URL(request.url)
  let pathname: string
  try { pathname = decodeURIComponent(url.pathname) } catch { return new Response(null, { status: 400 }) }
  const target = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
  const directory = resolve(root)
  if (!target.startsWith(directory + sep)) return new Response(null, { status: 403 })
  let body: Buffer
  try { body = await readFile(target) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response(null, { status: 404 })
    throw error
  }
  const content = pathname === '/' || pathname === '/index.html'
    ? body.toString().replace('<head>', '<head>' + BOOT) : new Uint8Array(body)
  return new Response(request.method === 'HEAD' ? null : content, {
    headers: { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' },
  })
}

/**
 * Exchange the Host launch URL for an authority-bound browser cookie.
 * @param url - Authenticated URL reported by the owned Host process.
 * @returns Cookie header for requests forwarded to that Host.
 */
export async function authenticateWebHost(url: string): Promise<string> {
  const response = await fetch(url, { redirect: 'manual' })
  const cookie = response.headers.get('set-cookie')
  await response.body?.cancel()
  if (response.status !== 303 || cookie === null) throw new Error('Desktop Host authentication failed')
  const end = cookie.indexOf(';')
  return end < 0 ? cookie : cookie.slice(0, end)
}

/**
 * Response headers not relayed to the renderer. `set-cookie` would hand the
 * Host's authentication cookie to the page's cookie jar, which the shell owns
 * instead; the rest describe the Node `fetch` connection (its encoding, length,
 * and hop-by-hop transport), which Chromium never sees.
 */
const WITHHELD_RESPONSE_HEADERS = [
  'set-cookie',
  'content-encoding',
  'transfer-encoding', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade', 'proxy-authenticate', 'proxy-authorization',
]

/** Host routes whose responses carry immutable cache headers keyed by a per-process revision. */
const PLUGIN_BUNDLE_PATH = /^\/plugins\//u

// Command RPCs return their first headers only when the command settles. The media
// worker owns its deadline; Node fetch's five-minute header wait can cut it short.
async function forwardCommand(request: Request, target: URL, headers: Headers): Promise<Response> {
  headers.set('accept-encoding', 'identity')
  const response = Promise.withResolvers<IncomingMessage>()
  const upstream = httpRequest(target, {
    method: request.method, headers: Object.fromEntries(headers), signal: request.signal,
  }, response.resolve)
  upstream.once('error', response.reject)
  if (request.body) {
    void request.body.pipeTo(Writable.toWeb(upstream)).catch((cause: unknown) => {
      upstream.destroy(cause instanceof Error ? cause : new Error('Host command request body failed', { cause }))
    })
  } else upstream.end()
  const message = await response.promise
  const outgoing = new Headers()
  for (const [name, values] of Object.entries(message.headersDistinct)) {
    for (const value of values ?? []) outgoing.append(name, value)
  }
  const status = message.statusCode ?? 200
  if (status === 204 || status === 205 || status === 304) {
    message.resume()
    return new Response(null, { status, headers: outgoing })
  }
  return new Response(Readable.toWeb(message) as ReadableStream<Uint8Array>, { status, headers: outgoing })
}

/**
 * Forward local application requests to its authenticated Host, preserving streaming and cancellation.
 * Plugin bundle responses lose their `cache-control` for `no-store`: the Host marks them immutable
 * under a revision that changes every launch, so Chromium's disk cache would only accumulate bundles
 * no later launch can reuse.
 * The app protocol is translated to the owned loopback Host origin; foreign origins and cross-site
 * requests are rejected before replacing the cookie and origin headers. Missing Origin stays supported.
 * @param request - Request from the application origin.
 * @param host - Owned Host URL.
 * @param cookie - Host-issued authentication cookie.
 * @returns Host response without connection-level headers.
 */
export async function forwardWebRequest(request: Request, host: string, cookie: string): Promise<Response> {
  const source = new URL(request.url)
  const origin = request.headers.get('origin')
  if (source.protocol !== 'dsh-app:' || source.host !== 'app'
    || origin !== null && origin !== 'dsh-app://app'
    || request.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site') return new Response(null, { status: 403 })
  const target = new URL(host)
  if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)
    || target.username || target.password) return new Response(null, { status: 403 })
  target.pathname = source.pathname
  target.search = source.search
  const headers = new Headers(request.headers)
  for (const name of ['host', 'origin', 'cookie', 'sec-fetch-site']) headers.delete(name)
  headers.set('cookie', cookie)
  headers.set('origin', target.origin)
  headers.set('sec-fetch-site', 'same-origin')
  const init = { method: request.method, headers, body: request.body, signal: request.signal, duplex: 'half', redirect: 'manual' as const }
  const response = request.method === 'POST' && source.pathname === '/api/commands/execute'
    ? await forwardCommand(request, target, headers) : await fetch(target, init)
  const outgoing = new Headers(response.headers)
  // Chromium uses the length of an identity byte range to build the media seekable timeline.
  // An encoded response may have been decompressed by fetch, invalidating its wire length.
  const encoding = outgoing.get('content-encoding')?.toLowerCase()
  if (response.status !== 206 || (encoding && encoding !== 'identity')) outgoing.delete('content-length')
  for (const name of WITHHELD_RESPONSE_HEADERS) outgoing.delete(name)
  if (PLUGIN_BUNDLE_PATH.test(source.pathname)) outgoing.set('cache-control', 'no-store')
  return new Response(response.body, { status: response.status, headers: outgoing })
}
