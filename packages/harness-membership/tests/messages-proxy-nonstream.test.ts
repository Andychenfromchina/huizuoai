import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { ACTUAL_CHARGE_NO_HOLD_POLICY, getMembershipApiDiagnostic, MembershipClient, MembershipProxyClient, type MembershipRequestState } from '../dist/index.js'

const memberId = randomUUID()
const accessToken = 'proxy-session-token'
const authorizationId = randomUUID()
const requestId = 'messages-proxy-nonstream-request'
const userId = 'hzm_' + 'a'.repeat(64)
const endpoint = 'https://proxy-upstream.invalid/anthropic/v1/messages'

test('archived proxy 429 responses distinguish a member concurrency limit from an upstream limit', async () => {
  const client = new MembershipClient({ callMode: 'platform_proxy', platformBaseUrl: 'https://proxy.invalid', getAccessToken: () => accessToken })
  for (const [body, expected] of [
    [{ error: 'PROXY_MEMBER_CONCURRENCY_LIMIT' }, 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED'],
    [{ error: 'PROXY_MEMBER_CONCURRENCY_LIMIT', code: 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED' }, 'MEMBER_IN_FLIGHT_LIMIT_EXCEEDED'],
    [{ error: 'PROXY_UPSTREAM_RATE_LIMITED' }, 'PROXY_UPSTREAM_RATE_LIMITED'],
    [{ error: 'OTHER_LIMIT' }, 'PROXY_DISPATCH_UNKNOWN'],
  ] as const) {
    const error = await client.proxyResponseError(Response.json(body, { status: 429 }), accessToken, 'proxy_dispatch')
    assert.equal(error.code, expected)
    assert.equal(error.status, 429)
    assert.equal(getMembershipApiDiagnostic(error)?.stage, 'proxy_response')
  }
})

test('non-stream native Messages dispatch requires capability and binds the original JSON response', async () => {
  const states = new Map<string, MembershipRequestState>()
  const requestStore = { load: async (id: string) => structuredClone(states.get(id) ?? null),
    save: async (state: MembershipRequestState) => { states.set(state.requestId, structuredClone(state)) },
    list: async () => structuredClone([...states.values()]), remove: async (id: string) => { states.delete(id) } }
  const calls: Array<{ path: string; body?: Record<string, any>; headers: Headers }> = []
  const upstream = { id: 'msg_native_1', type: 'message', role: 'assistant', model: 'deepseek-v4-flash',
    content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://example.test' }] }],
    usage: { input_tokens: 12, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, any> : undefined
    const headers = new Headers(init.headers)
    calls.push({ path: url.pathname, body, headers })
    if (url.pathname === '/v1/harness/proxy/capabilities') return Response.json({
      contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
      platformProxyAccountId: 'synthetic-account', platformProxyCredentialVersion: 'v1',
      messagesEndpoint: endpoint, userId, supported: ['messages_text_stream', 'messages_text_nonstream'],
      estimate: 'canonical_payload_utf8_bytes_plus_1024', maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
    })
    if (url.pathname === '/v1/billing/authorizations') return Response.json({ status: 'authorized',
      authorizationId, pricingVersion: 'proxy-search-v1', expiresAt: '2099-01-01T00:00:00.000Z' })
    if (url.pathname === '/v1/harness/proxy/messages') {
      const request = [...states.values()].find(item => item.requestId === headers.get('x-horizon-request-id'))
      assert.ok(request)
      assert.equal(body?.stream, false)
      assert.equal(body?.metadata?.user_id, userId)
      assert.equal(headers.get('accept'), 'application/json')
      assert.equal(headers.has('x-api-key'), false)
      assert.equal(headers.has('x-deepseek-harness-user-id'), false)
      assert.equal(headers.get('x-horizon-contract-version'), 'messages-v1')
      assert.equal(headers.get('x-horizon-request-digest'), request.requestDigest)
      assert.equal(headers.get('x-horizon-usage-authority'), null)
      return Response.json(upstream, { headers: {
        'x-horizon-contract-version': 'messages-v1',
        'x-horizon-request-id': request.requestId,
        'x-horizon-authorization-id': authorizationId,
        'x-horizon-usage-authority': 'server_proxy',
        'x-horizon-final-request-digest': request.expectedFinalRequestDigest!,
      } })
    }
    throw new Error('UNEXPECTED_REQUEST: ' + url.pathname)
  }
  const client = new MembershipClient({ platformBaseUrl: 'https://member.invalid', callMode: 'platform_proxy',
    directKeyProtocol: 'messages', getSession: () => ({ memberId, accessToken }), getAccessToken: () => accessToken,
    requestStore,
    fetch,
  })
  const proxy = new MembershipProxyClient(client, requestStore, fetch)
  const body = { model: 'deepseek-v4-flash', max_tokens: 256, stream: false,
    metadata: { user_id: 'client-forged' }, messages: [{ role: 'user', content: 'search' }],
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }] }
  const nativeContext = { sessionId: 'search-session', auxiliaryWebSearch: {
    callId: 'call-1', rootCallId: 'call-1', callSeq: 12, rootCallSeq: 12, step: 3,
    ownerTurn: { sessionId: 'search-session', turn: 2, turnStartSeq: 5, stepStartSeq: 9 },
  } }
  const progress: Array<{ requestId: string; stage: string; status?: number }> = []
  const send = proxy.createMessagesRequest(() => nativeContext, (event) => { progress.push(event) })
  const response = await send('https://api.deepseek.com/anthropic/v1/messages', {
    method: 'POST', body: JSON.stringify(body), headers: { accept: 'application/json' },
  })

  assert.deepEqual(await response.json(), upstream)
  assert.equal(calls.filter(call => call.path === '/v1/billing/authorizations').length, 1)
  assert.equal(calls.filter(call => call.path === '/v1/harness/proxy/messages').length, 1)
  assert.equal([...states.values()].length, 1)
  assert.equal([...states.values()][0]!.requestId, calls.find(call => call.path === '/v1/harness/proxy/messages')!.headers.get('x-horizon-request-id'))
  assert.equal([...states.values()][0]!.lifecycle, 'sending')
  assert.deepEqual([...states.values()][0]!.nativeContext, nativeContext)
  assert.deepEqual(progress.map(event => [event.stage, event.status]), [
    ['created', undefined], ['authorized', undefined], ['sending', undefined],
    ['dispatched', undefined], ['dispatched', 200],
  ])
  assert.ok(progress.every(event => Object.isFrozen(event) && event.requestId === [...states.values()][0]!.requestId))
})

test('proxy transports reject missing account binding and policy downgrade before dispatch', async (t) => {
  const policy = ACTUAL_CHARGE_NO_HOLD_POLICY
  const cases: Array<{ name: string; caps?: Record<string, unknown>; authorization?: Record<string, unknown>; legacy?: boolean }> = [
    { name: 'missing account', caps: { platformProxyAccountId: undefined } },
    { name: 'empty credential version', caps: { platformProxyCredentialVersion: ' ' } },
    { name: 'missing policy capability', caps: { billingPolicyVersions: undefined } },
    { name: 'A3 only capability', caps: { billingPolicyVersions: ['a3-controlled-hold-v1'] } },
    { name: 'authorization omitted selected policy', authorization: { billingPolicyVersion: undefined } },
    { name: 'authorization changed selected policy', authorization: { billingPolicyVersion: 'a3-controlled-hold-v1' } },
    { name: 'authorization changed billing mode', authorization: { billingMode: 'controlled_hold' } },
    { name: 'authorization reserved a hold', authorization: { reservedCny: '0.000000001' } },
    { name: 'legacy request received unselected policy', legacy: true, authorization: {} },
  ]
  for (const kind of ['chat', 'messages-stream', 'messages-json'] as const) for (const entry of cases) {
    await t.test(`${kind}: ${entry.name}`, async () => {
      const paths: string[] = []
      const states = new Map<string, MembershipRequestState>()
      const requestStore = { load: async (id: string) => states.get(id) ?? null,
        save: async (state: MembershipRequestState) => { states.set(state.requestId, structuredClone(state)) } }
      const fetch: typeof globalThis.fetch = async (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname
        paths.push(path)
        if (path === '/v1/harness/proxy/capabilities') return Response.json({
          contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
          endpoint: 'https://proxy-upstream.invalid/chat/completions', messagesEndpoint: endpoint, userId,
          platformProxyAccountId: 'synthetic-account', platformProxyCredentialVersion: 'v1', billingPolicyVersions: [policy],
          supported: ['chat_text_stream', 'messages_text_stream', 'messages_text_nonstream'],
          estimate: 'canonical_payload_utf8_bytes_plus_1024', maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
          ...entry.caps,
        })
        if (path === '/v1/billing/authorizations') return Response.json({
          status: 'authorized', authorizationId, pricingVersion: 'test-v1', expiresAt: '2099-01-01T00:00:00.000Z',
          billingPolicyVersion: policy, billingMode: 'actual_charge', reservedCny: '0.000000000', ...entry.authorization,
        })
        throw new Error('UNEXPECTED_DISPATCH')
      }
      const client = new MembershipClient({ platformBaseUrl: 'https://member.invalid', callMode: 'platform_proxy',
        ...(entry.legacy ? {} : { billingPolicyVersion: policy }), getSession: () => ({ memberId, accessToken }),
        getAccessToken: () => accessToken, requestStore, fetch })
      const proxy = new MembershipProxyClient(client, requestStore, fetch)
      const send = kind === 'chat' ? proxy.createFetch() : kind === 'messages-stream' ? proxy.createMessagesFetch() : proxy.createMessagesRequest()
      const body = { model: 'deepseek-v4-flash', max_tokens: 256, stream: kind !== 'messages-json',
        ...(kind === 'chat' ? { stream_options: { include_usage: true } } : {}), messages: [{ role: 'user', content: 'test' }] }
      const url = kind === 'chat' ? 'https://member.invalid/v1/harness/proxy/chat/completions' : 'https://api.deepseek.com/anthropic/v1/messages'
      await assert.rejects(() => send(url, { method: 'POST', body: JSON.stringify(body) }),
        { message: entry.caps ? 'PROXY_CAPABILITIES_INVALID' : 'PROXY_AUTHORIZATION_INVALID' })
      assert.deepEqual(paths, ['/v1/harness/proxy/capabilities', ...(entry.caps ? [] : ['/v1/billing/authorizations'])])
      await assert.rejects(() => send(url, { method: 'POST', body: JSON.stringify(body) }), { message: 'PROXY_ATTEMPT_ALREADY_USED' })
      assert.ok([...states.values()].every(state => state.lifecycle !== 'sending'))
    })
  }
})

test('desktop rejects unsupported A3 policy without obtaining proxy capabilities', () => {
  let calls = 0
  assert.throws(() => new MembershipClient({ platformBaseUrl: 'https://member.invalid', callMode: 'platform_proxy',
    billingPolicyVersion: 'a3-controlled-hold-v1' as typeof ACTUAL_CHARGE_NO_HOLD_POLICY,
    getAccessToken: () => accessToken, fetch: async () => { calls++; throw new Error('UNEXPECTED_FETCH') },
  }), { message: 'BILLING_POLICY_NOT_SUPPORTED' })
  assert.equal(calls, 0)
})



test('an optional Chat transport observer cannot prevent dispatch or consume the response', async () => {
  for (const throwsAt of ['start', 'headers']) {
    const identity = { requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID() }
    const states = new Map<string, MembershipRequestState>()
    const store = { load: async (id: string) => states.get(id) ?? null,
      save: async (state: MembershipRequestState) => { states.set(state.requestId, structuredClone(state)) } }
    const client = new MembershipClient({ callMode: 'platform_proxy', platformBaseUrl: 'https://proxy.invalid',
      getAccessToken: () => accessToken, getSession: () => ({ memberId, accessToken }), requestStore: store })
    let calls = 0, starts = 0, headers = 0, observedStatus: number | undefined
    const proxy = new MembershipProxyClient(client, store, async () => {
      calls++
      return Response.json({ error: 'PROXY_UPSTREAM_RATE_LIMITED' }, { status: 429 })
    })
    const send = proxy.createChatFetch(undefined, identity, undefined, () => {
      starts++
      if (throwsAt === 'start') throw new Error('observer unavailable')
      return (status) => { headers++; observedStatus = status; throw new Error('observer unavailable') }
    })
    await assert.rejects(send('https://proxy.invalid/v1/harness/proxy/chat/completions', {
      method: 'POST', headers: { 'x-deepseek-harness-session-id': identity.requestId },
      body: JSON.stringify({ model: 'deepseek-flash', stream: true, stream_options: { include_usage: true }, max_tokens: 8,
        messages: [{ role: 'user', content: 'test' }] }),
    }), { code: 'PROXY_UPSTREAM_RATE_LIMITED', status: 429 })
    assert.deepEqual([calls, starts, headers, observedStatus], [1, 1, throwsAt === 'headers' ? 1 : 0, throwsAt === 'headers' ? 429 : undefined])
    assert.equal(states.get(identity.requestId)?.lifecycle, 'unknown')
  }
})
