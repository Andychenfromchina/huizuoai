import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { MembershipClient, MembershipProxyClient, type MembershipRequestState, type ProxyMessagesProgress } from '../dist/index.js'

const memberId = 'privacy-fixture-member'
const accessToken = 'privacy-fixture-token'
const userId = 'hzm_' + 'a'.repeat(64)

for (const kind of ['chat', 'messages'] as const) for (const verified of [false, true]) {
  test(`${kind} local HTTP removes ${verified ? 'even locally consented' : 'unverified'} Session-log fields before authorization`, async (t) => {
    const states = new Map<string, MembershipRequestState>()
    const requestStore = {
      load: async (id: string) => structuredClone(states.get(id) ?? null),
      save: async (state: MembershipRequestState) => { states.set(state.requestId, structuredClone(state)) },
      list: async () => structuredClone([...states.values()]),
      remove: async (id: string) => { states.delete(id) },
    }
    const bodies: Record<string, any>[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, any>
        const path = request.url!
        if (path === '/v1/harness/proxy/messages' || path === '/v1/harness/proxy/chat/completions') bodies.push(body)
        const headers = request.headers
        if (path === '/v1/harness/proxy/capabilities') {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify({
            contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
            platformProxyAccountId: 'privacy-fixture-account', platformProxyCredentialVersion: 'v1',
            endpoint: `${origin}/chat/completions`, messagesEndpoint: `${origin}/anthropic/v1/messages`, userId,
            supported: ['chat_text_stream', 'messages_text_stream', 'messages_text_nonstream'],
            estimate: 'canonical_payload_utf8_bytes_plus_1024', maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
          }))
          return
        }
        if (path === '/v1/billing/authorizations') {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ status: 'authorized', authorizationId: crypto.randomUUID(), pricingVersion: 'privacy-v1', expiresAt: '2099-01-01T00:00:00.000Z' }))
          return
        }
        const state = [...states.values()].find(item => item.requestId === headers['x-horizon-request-id'])
        assert.ok(state)
        assert.equal(headers['x-horizon-request-digest'], state.requestDigest)
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          ...(kind === 'messages' ? { 'x-horizon-contract-version': 'messages-v1' } : {}),
          'x-horizon-request-id': state.requestId,
          'x-horizon-authorization-id': state.authorizationId!,
          'x-horizon-usage-authority': 'server_proxy',
          'x-horizon-final-request-digest': state.expectedFinalRequestDigest!,
        })
        response.end('data: [DONE]\n\n')
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise<void>((resolve, reject) => {
      server.closeAllConnections()
      server.close((error) => { if (error) reject(error); else resolve() })
    }))
    const { port } = server.address() as AddressInfo
    const origin = `http://127.0.0.1:${String(port)}`
    const client = new MembershipClient({
      platformBaseUrl: origin, callMode: 'platform_proxy', directKeyProtocol: 'messages',
      getSession: () => ({ memberId, accessToken }), getAccessToken: () => accessToken, requestStore,
    })
    const proxy = new MembershipProxyClient(client, requestStore)
    const accountOwner = { platformOrigin: origin, memberId }
    const consent = { at: 0, receiver: 'deepseek-official', accountOwner }
    const log = {
      version: 1, sessionFormatVersion: 5,
      session: { version: 5, id: 'privacy-session', createdAt: 0, accountOwner },
      afterSeq: -1, throughSeq: 0,
      ...(verified ? { consent } : {}),
      events: [{ type: 'turn/start', seq: 0, time: 0, data: { turn: 1 } }],
    }
    const body = {
      model: 'deepseek-v4-flash', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hello' }],
      ...(kind === 'chat' ? { stream_options: { include_usage: true } } : {}),
      dsh_session_log: log,
    }
    const send = kind === 'chat' ? proxy.createFetch() : proxy.createMessagesFetch()
    const response = await send(kind === 'chat' ? `${origin}/v1/harness/proxy/chat/completions` : 'https://api.deepseek.com/anthropic/v1/messages', {
      method: 'POST', body: JSON.stringify(body), signal: new AbortController().signal,
    })
    await response.text()
    assert.equal(bodies.length, 1)
    assert.equal(Object.hasOwn(bodies[0], 'dsh_session_log'), false)
    assert.deepEqual(bodies[0].messages, body.messages)
    assert.equal(bodies[0].stream, true)
    assert.equal(kind === 'chat' ? bodies[0].user_id : bodies[0].metadata.user_id, userId)
    const state = [...states.values()][0]!
    assert.equal(state.lifecycle, 'sending')
    assert.equal(state.usageAuthority, 'server_proxy')
  })
}

/** External HTTP gateway: reserve one slot per member, settle before completing its response. */
async function limitOneGateway(t: test.TestContext) {
  const active = new Map<string, string>(), tokens = new Map<string, string>()
  const authorizations: Array<Record<string, any>> = [], responses: Array<import('node:http').ServerResponse> = []
  const canonical = (value: any): string => value === null || typeof value !== 'object' ? JSON.stringify(value)
    : Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
      : '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  let rejected = 0, authorizationCalls = 0, rejectAuthorization = false
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const member = tokens.get(String(request.headers.authorization).replace('Bearer ', ''))!
      const json = (status: number, value: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)) }
      if (request.url === '/v1/harness/proxy/capabilities') return json(200, {
        contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
        platformProxyAccountId: 'limit-one-account', platformProxyCredentialVersion: 'v1', userId,
        endpoint: `${origin}/chat/completions`, messagesEndpoint: `${origin}/anthropic/v1/messages`,
        supported: ['chat_text_stream', 'messages_text_stream', 'messages_text_nonstream'],
        estimate: 'canonical_payload_utf8_bytes_plus_1024', maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
      })
      if (request.url === '/v1/billing/authorizations') {
        authorizationCalls++
        if (rejectAuthorization) { rejectAuthorization = false; rejected++; return json(429, { code: 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED' }) }
        if (active.get(member)) { rejected++; return json(429, { code: 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED' }) }
        const record = { ...body, memberId: member, authorizationId: randomUUID(), pricingVersion: 'limit-one-v1' }
        active.set(member, record.authorizationId)
        authorizations.push(record)
        return json(200, { status: 'authorized', authorizationId: record.authorizationId,
          pricingVersion: record.pricingVersion, expiresAt: '2099-01-01T00:00:00.000Z' })
      }
      const record = authorizations.find(row => row.requestId === request.headers['x-horizon-request-id'])!
      assert.ok(record)
      const contractVersion = request.url!.endsWith('/messages') ? 'messages-v1' : 'chat-text-v1'
      const final = { contractVersion, memberId: member, platformProxyAccountId: 'limit-one-account', platformProxyCredentialVersion: 'v1',
        authorizationId: record.authorizationId, requestId: record.requestId, requestDigest: record.requestDigest,
        idempotencyKey: record.usageIdempotencyKey, pricingVersion: record.pricingVersion, model: record.model,
        provider: record.provider, endpoint: record.endpoint, payload: body }
      response.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json',
        'x-horizon-contract-version': contractVersion, 'x-horizon-request-id': record.requestId,
        'x-horizon-authorization-id': record.authorizationId, 'x-horizon-usage-authority': 'server_proxy',
        'x-horizon-final-request-digest': createHash('sha256').update(canonical(final)).digest('hex'),
        'x-fixture-header': 'preserved' })
      const settled = () => { if (active.get(member) === record.authorizationId) active.delete(member) }
      response.on('close', settled)
      response.write(body.stream ? 'data: start\n\n' : '{"result":')
      Object.assign(response, { finishFixture: () => {
        settled() // The real backend persists/settles before terminal output.
        response.end(body.stream ? 'data: [DONE]\n\n' : 'true}')
      } })
      responses.push(response)
    })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(
    () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections()
      server.close(error => error ? reject(error) : resolve())
    }),
  )
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const create = (member = randomUUID(), token = randomUUID()) => {
    const states = new Map<string, MembershipRequestState>()
    const store = { load: async (id: string) => structuredClone(states.get(id) ?? null),
      save: async (state: MembershipRequestState) => { states.set(state.requestId, structuredClone(state)) },
      list: async () => structuredClone([...states.values()]), remove: async (id: string) => { states.delete(id) } }
    let session = { memberId: member, accessToken: token }, generation = 0
    tokens.set(token, member)
    const client = new MembershipClient({ platformBaseUrl: origin, callMode: 'platform_proxy', directKeyProtocol: 'messages',
      getSession: () => session, getSessionGeneration: () => generation, getAccessToken: () => session.accessToken, requestStore: store })
    const proxy = new MembershipProxyClient(client, store)
    return { states, member, proxy, switchTo(next: string) { session = {
      memberId: next,
      accessToken: randomUUID(),
    }; generation++; tokens.set(session.accessToken, next) },
    send(kind: 'chat' | 'stream' | 'json', signal?: AbortSignal, context?: () => any, progress?: ProxyMessagesProgress) {
      const fetch = kind === 'chat' ? proxy.createFetch(undefined, context) : kind === 'stream' ? proxy.createMessagesFetch(context, progress) : proxy.createMessagesRequest(context, progress)
      const url = kind === 'chat' ? `${origin}/v1/harness/proxy/chat/completions` : 'https://api.deepseek.com/anthropic/v1/messages'
      const init = { method: 'POST', signal, body: JSON.stringify({ model: 'deepseek-v4-flash', max_tokens: 4096,
        stream: kind !== 'json', ...(kind === 'chat' ? { stream_options: { include_usage: true } } : {}), messages: [{ role: 'user', content: 'synthetic test' }] }) }
      return { promise: fetch(url, init), again: () => fetch(url, init) }
    } }
  }
  return { create, authorizations, responses, get rejected() { return rejected }, get authorizationCalls() { return authorizationCalls },
    rejectNextAuthorization() { rejectAuthorization = true },
    finish(index: number) { (responses[index] as typeof responses[number] & { finishFixture(): void }).finishFixture() } }
}

test('proxy admission serializes main/title and Chat/nonstream across one member without retries', { timeout: 5_000 }, async (t) => {
  const gateway = await limitOneGateway(t), first = gateway.create()
  const title = first.send('stream', undefined, () => ({ sessionId: 'same-session', purpose: 'session-title' }))
  const response = await title.promise
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-fixture-header'), 'preserved')
  const otherClient = gateway.create(first.member) // Refreshing a token must not create a parallel member slot.
  let context = { sessionId: 'original-main' }
  const main = otherClient.send('stream', undefined, () => context)
  const observed = main.promise.then(value => ({ response: value }), error => ({ error }))
  context = { sessionId: 'wrong-later-context' }
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(gateway.rejected, 0, 'one send must not let its title consume the only slot and reject its main reply')
  assert.equal(gateway.authorizations.length, 1, 'headers alone do not release the member slot')
  gateway.finish(0)
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(gateway.authorizations.length, 1, 'unconsumed terminal bytes retain admission')
  await response.text()
  const result = await observed; assert.ok('response' in result)
  const chat = first.send('chat'), chatObserved = chat.promise.then(value => ({ response: value }), error => ({ error }))
  const tool = first.send('json'), toolObserved = tool.promise.then(value => ({ response: value }), error => ({ error }))
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(gateway.authorizations.length, 2)
  gateway.finish(1); await result.response.text()
  const middle = await chatObserved; assert.ok('response' in middle)
  gateway.finish(2); await middle.response.text()
  const last = await toolObserved; assert.ok('response' in last)
  gateway.finish(3); assert.deepEqual(await last.response.json(), { result: true })
  assert.equal(gateway.authorizations.length, 4); assert.equal(gateway.rejected, 0)
  assert.equal([...otherClient.states.values()][0]!.nativeContext?.sessionId, 'original-main')
  await assert.rejects(title.again, { message: 'PROXY_ATTEMPT_ALREADY_USED' })
  assert.equal(gateway.authorizations.length, 4)
})

test('proxy admission removes an aborted waiter without releasing its live predecessor', { timeout: 5_000 }, async (t) => {
  const gateway = await limitOneGateway(t), client = gateway.create(), first = await client.send('stream').promise
  const abort = new AbortController(), waiting = client.send('json', abort.signal)
  const stopped = assert.rejects(waiting.promise, { message: 'queued request cancelled' })
  abort.abort(new Error('queued request cancelled')); await stopped
  const next = client.send('chat'), observed = next.promise.then(value => ({ response: value }), error => ({ error }))
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(gateway.authorizationCalls, 1)
  gateway.finish(0); await first.text()
  const result = await observed; assert.ok('response' in result)
  gateway.finish(1); await result.response.text()
  assert.equal(gateway.authorizationCalls, 2); assert.equal(gateway.rejected, 0)
  await assert.rejects(waiting.again, { message: 'PROXY_ATTEMPT_ALREADY_USED' })
})

for (const ending of ['body-cancel', 'signal-abort', 'read-error'] as const) {
  test(`proxy admission releases after ${ending} without replaying the original`, { timeout: 5_000 }, async (t) => {
    const gateway = await limitOneGateway(t), client = gateway.create(), abort = new AbortController()
    const first = await client.send('stream', abort.signal).promise
    const responseClosed = once(gateway.responses[0]!, 'close')
    if (ending === 'body-cancel') await first.body!.cancel('caller stopped reading')
    else if (ending === 'signal-abort') {
      abort.abort(new Error('active request cancelled'))
      await assert.rejects(first.text(), { message: 'active request cancelled' })
    } else {
      const consumed = assert.rejects(first.text())
      gateway.responses[0]!.destroy(); await consumed
    }
    await responseClosed
    const next = await client.send('json').promise
    gateway.finish(1); await next.json()
    assert.equal(gateway.authorizationCalls, 2); assert.equal(gateway.rejected, 0)
    assert.equal(client.states.size, 2, 'keep the original request identity; do not synthesize a retry')
  })
}

test('proxy admission keeps queued session identity and lets a different member proceed', { timeout: 5_000 }, async (t) => {
  const gateway = await limitOneGateway(t), client = gateway.create(), first = await client.send('stream').promise
  const old = client.send('json'), rejected = assert.rejects(old.promise, { message: 'MEMBERSHIP_ACCOUNT_MISMATCH' })
  client.switchTo(randomUUID())
  const other = await client.send('json').promise
  assert.equal(gateway.authorizations.length, 2, 'a different member does not wait on the previous member slot')
  gateway.finish(1); await other.json()
  gateway.finish(0)
  await assert.rejects(first.text(), { message: 'MEMBERSHIP_ACCOUNT_MISMATCH' }); await rejected
  assert.equal(gateway.authorizationCalls, 2, 'the queued old session must not authorize using the new account')
})

test('proxy admission releases authorize failure without retrying or changing the original state', { timeout: 5_000 }, async (t) => {
  const gateway = await limitOneGateway(t), client = gateway.create()
  gateway.rejectNextAuthorization()
  await assert.rejects(client.send('stream').promise, { message: 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED' })
  assert.equal(gateway.authorizationCalls, 1)
  const failed = [...client.states.values()][0]!
  assert.equal(failed.authorizationId, undefined); assert.equal(failed.lifecycle, undefined)
  const next = await client.send('json').promise
  gateway.finish(0); await next.json()
  assert.equal(gateway.authorizationCalls, 2)
  assert.deepEqual(client.states.get(failed.requestId), failed)
})

test('proxy admission cancels an obtained response when the session changes before handoff', { timeout: 5_000 }, async (t) => {
  const gateway = await limitOneGateway(t), client = gateway.create()
  let closed: Promise<unknown> | undefined
  const first = client.send('stream', undefined, undefined, (event) => {
    if (event.stage === 'dispatched' && event.status === 200) {
      closed = once(gateway.responses[0]!, 'close')
      client.switchTo(client.member)
    }
  })
  await assert.rejects(first.promise, { message: 'MEMBERSHIP_ACCOUNT_MISMATCH' })
  assert.ok(closed, 'switch occurs after the inner dispatch checks and before response handoff')
  await closed
  const next = await client.send('json').promise
  gateway.finish(1); await next.json()
  assert.equal(gateway.authorizationCalls, 2, 'only the fresh attempt authorizes after cancellation')
  assert.equal(gateway.rejected, 0)
})
