import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { authenticateWebHost, forwardWebRequest, serveWebDocument } from '../src/web-document.ts'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('serves the Web entry and assets without starting or contacting a Host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-web-'))
  roots.push(root)
  await mkdir(join(root, 'assets'))
  await writeFile(join(root, 'index.html'), '<html><head></head><body><script src="assets/entry.js"></script></body></html>')
  await writeFile(join(root, 'assets/entry.js'), 'globalThis.entryLoaded = true')
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const response = await serveWebDocument(new Request('dsh-app://app/'), root)
  const html = await response.text()
  expect(html.indexOf('Promise.withResolvers()')).toBeLessThan(html.indexOf('assets/entry.js'))
  expect(await (await serveWebDocument(new Request('dsh-app://app/assets/entry.js'), root)).text()).toContain('entryLoaded')
  expect(fetch).not.toHaveBeenCalled()
  expect((await serveWebDocument(new Request('dsh-app://app/%2e%2e%2fprivate'), root)).status).toBe(403)
  expect((await serveWebDocument(new Request('dsh-app://app/missing.js'), root)).status).toBe(404)
})

it('requires the Host authentication exchange and retains only its cookie value', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 303, headers: { 'set-cookie': 'session=owned; HttpOnly; SameSite=Strict' } }))
    .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
  vi.stubGlobal('fetch', fetch)
  expect(await authenticateWebHost('http://127.0.0.1:1234/?token=owned')).toBe('session=owned')
  await expect(authenticateWebHost('http://127.0.0.1:1234/')).rejects.toThrow('authentication failed')
})

it('forwards upload bytes and cancellation with Host credentials while keeping the response streaming', async () => {
  const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('stream')); controller.close() } })
  const fetch = vi.fn().mockResolvedValue(new Response(body, { headers: { 'content-encoding': 'gzip', 'set-cookie': 'private' } }))
  vi.stubGlobal('fetch', fetch)
  const request = new Request('dsh-app://app/api/upload?name=file', {
    method: 'POST', body: 'upload bytes', headers: { origin: 'dsh-app://app', cookie: 'untrusted' },
  })
  const response = await forwardWebRequest(request, 'http://127.0.0.1:1234/?token=secret', 'session=owned')
  const [target, init] = fetch.mock.calls[0] as [URL, RequestInit]
  expect(target.href).toBe('http://127.0.0.1:1234/api/upload?name=file')
  expect(new Headers(init.headers).get('cookie')).toBe('session=owned')
  expect(new Headers(init.headers).get('origin')).toBe('http://127.0.0.1:1234')
  expect(new Headers(init.headers).get('sec-fetch-site')).toBe('same-origin')
  expect(init.signal).toBe(request.signal)
  expect(init.body).toBe(request.body)
  expect(init.redirect).toBe('manual')
  expect(init).toHaveProperty('duplex', 'half')
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(response.headers.get('content-encoding')).toBeNull()
  expect(await response.text()).toBe('stream')
})

it('waits for a long-running Host command and still disconnects the original call on explicit cancellation', async () => {
  // Compress the desktop fetch header deadline; the Host controls its actual completion.
  const nativeFetch = globalThis.fetch
  vi.stubGlobal('fetch', (url: URL, init: RequestInit) => nativeFetch(url, {
    ...init, signal: AbortSignal.any([init.signal!, AbortSignal.timeout(40)]),
  }))
  const cancelled = Promise.withResolvers<undefined>(), entered = Promise.withResolvers<undefined>()
  const commands: string[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.once('end', () => {
      commands.push(body)
      if (body === 'cancel') {
        res.once('close', () => { cancelled.resolve(undefined) })
        entered.resolve(undefined)
      } else {
        setTimeout(() => res.end(JSON.stringify({ command: body, cookie: req.headers.cookie })), 100)
      }
    })
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const { port } = server.address() as { port: number }
    const run = (body: string, signal?: AbortSignal) => forwardWebRequest(
      new Request('dsh-app://app/api/commands/execute', { method: 'POST', body, signal: signal ?? null }),
      `http://127.0.0.1:${port}`, 'session=owned')
    expect(await (await run('proofread')).json()).toEqual({ command: 'proofread', cookie: 'session=owned' })
    const controller = new AbortController()
    const outstanding = run('cancel', controller.signal)
    await entered.promise
    controller.abort()
    await expect(outstanding).rejects.toMatchObject({ name: 'AbortError' })
    await cancelled.promise
    expect(commands).toEqual(['proofread', 'cancel'])
  } finally {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() =>{  done() }))
  }
})

it('preserves the byte length of an unencoded media range so Chromium can seek', async () => {
  for (const [encoding, expectedLength] of [[undefined, '4'], ['identity', '4'], ['gzip', null]] as const) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('data', { status: 206, headers: {
      'content-type': 'video/mp4', 'content-range': 'bytes 4-7/8', 'content-length': '4',
      ...(encoding ? { 'content-encoding': encoding } : {}),
    } })))
    const res = await forwardWebRequest(new Request('dsh-app://app/api/video', { headers: { range: 'bytes=4-7' } }), 'http://127.0.0.1:1234/', 'session=owned')
    expect(res.status).toBe(206)
    expect(res.headers.get('content-length')).toBe(expectedLength)
    expect(res.headers.get('content-range')).toBe('bytes 4-7/8')
    expect(res.headers.get('content-encoding')).toBeNull()
  }
})

it('drops connection-level headers the Host wrote for its own transport', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('body', { headers: {
    'transfer-encoding': 'chunked', connection: 'keep-alive', 'keep-alive': 'timeout=5', trailer: 'x', te: 'trailers',
    'content-type': 'text/plain', 'cache-control': 'no-cache', etag: '"1"',
  } }))
  vi.stubGlobal('fetch', fetch)
  const response = await forwardWebRequest(new Request('dsh-app://app/api/read'), 'http://127.0.0.1:1234/', 'session=owned')
  for (const name of ['transfer-encoding', 'connection', 'keep-alive', 'trailer', 'te']) expect(response.headers.get(name)).toBeNull()
  expect(response.headers.get('content-type')).toBe('text/plain')
  expect(response.headers.get('cache-control')).toBe('no-cache')
  expect(response.headers.get('etag')).toBe('"1"')
})

it('replaces the immutable cache header of plugin bundles with no-store and leaves other routes alone', async () => {
  const immutable = 'public, max-age=31536000, immutable'
  const fetch = vi.fn().mockImplementation(async () => new Response('js', { headers: { 'cache-control': immutable } }))
  vi.stubGlobal('fetch', fetch)
  const bundle = await forwardWebRequest(new Request('dsh-app://app/plugins/??a/client.js&rev=1'), 'http://127.0.0.1:1234/', 'c')
  expect(bundle.headers.get('cache-control')).toBe('no-store')
  const chunk = await forwardWebRequest(new Request('dsh-app://app/plugins/a/client.x.js?rev=1'), 'http://127.0.0.1:1234/', 'c')
  expect(chunk.headers.get('cache-control')).toBe('no-store')
  const asset = await forwardWebRequest(new Request('dsh-app://app/api/plugins/list'), 'http://127.0.0.1:1234/', 'c')
  expect(asset.headers.get('cache-control')).toBe(immutable)
})

it('refuses another page origin without forwarding its request', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const response = await forwardWebRequest(new Request('dsh-app://app/api/read', { headers: { origin: 'https://other.example' } }), 'http://127.0.0.1:1234/', 'session=owned')
  expect(response.status).toBe(403)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  ['https://other.example/api/write', 'dsh-app://app', 'http://127.0.0.1:1234/', 'same-origin'],
  ['dsh-app://shell/api/write', 'dsh-app://app', 'http://127.0.0.1:1234/', 'same-origin'],
  ['dsh-app://app:1234/api/write', 'dsh-app://app', 'http://127.0.0.1:1234/', 'same-origin'],
  ['dsh-app://app/api/write', 'http://127.0.0.1:1234', 'http://127.0.0.1:1234/', 'same-origin'],
  ['dsh-app://app/api/write', 'null', 'http://127.0.0.1:1234/', 'same-origin'],
  ['dsh-app://app/api/write', 'dsh-app://app', 'http://127.0.0.1:1234/', 'cross-site'],
  ['dsh-app://app/api/write', 'dsh-app://app', 'https://other.example/', 'same-origin'],
  ['dsh-app://app/api/write', 'dsh-app://app', 'http://user:pass@127.0.0.1:1234/', 'same-origin'],
  ['dsh-app://app/api/write', 'dsh-app://app', 'http://127.0.0.1.attacker.invalid:1234/', 'same-origin'],
])('refuses untrusted app source or Host (%s, %s, %s, %s)', async (url, origin, host, site) => {
  const fetch = vi.fn().mockResolvedValue(new Response(null))
  vi.stubGlobal('fetch', fetch)
  const headers = new Headers({ 'sec-fetch-site': site })
  if (origin !== null) headers.set('origin', origin)
  const response = await forwardWebRequest(new Request(url, { method: 'POST', headers }), host, 'session=owned')
  expect(response.status).toBe(403)
  expect(fetch).not.toHaveBeenCalled()
})
