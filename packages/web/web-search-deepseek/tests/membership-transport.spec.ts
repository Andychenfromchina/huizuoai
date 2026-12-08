import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import WebRuntime, { WebError } from '@deepseek-ai/dsh-web'
import * as ToolWeb from '@deepseek-ai/dsh-tool-web'
import { DeepSeekSearchProvider, type DeepSeekSearchProviderOptions } from '@deepseek-ai/dsh-web-search-deepseek'
import { MembershipClient, MembershipProxyClient, type MembershipRequestState } from '@horizon/harness-membership'
import { createMembershipWebSearchPlugin } from '../../../../app/membership-web-search.mjs'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.fiber.dispose()
  vi.unstubAllGlobals()
})

const options = (): DeepSeekSearchProviderOptions => ({ baseURL: 'https://api.deepseek.com/anthropic/v1', model: 'deepseek-v4-flash',
  apiVersion: '2023-06-01', maxTokens: 256, maxUses: 1 })
const request = { query: 'membership search', maxResults: 5 }
const payload = () => ({ id: 'search-result', type: 'message', role: 'assistant', model: 'deepseek-v4-flash',
  content: [{ type: 'text', text: 'summary', citations: [{ url: 'https://example.test/result', cited_text: 'Cited result' }] },
    { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://example.test/result', title: 'Search result' }] }],
  usage: { input_tokens: 12, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })

describe('authenticated search transport', () => {
  it('uses the supplied transport once without reading native credentials and maps native search blocks', async () => {
    const nativeFetch = vi.fn(() => { throw new Error('native fetch must not run') })
    vi.stubGlobal('fetch', nativeFetch)
    const resolveApiKey = vi.fn(async () => { throw new Error('native credential must not be read') })
    const transport = vi.fn(async () => payload())
    const provider = new DeepSeekSearchProvider(() => ({ ...options(), resolveApiKey }), transport)
    const signal = new AbortController().signal
    expect(provider.available()).toBe(true)
    await expect(provider.search(request, signal)).resolves.toEqual({ truncated: false,
      sources: [{ url: 'https://example.test/result', title: 'Search result', snippet: 'Cited result' }] })
    expect(transport).toHaveBeenCalledExactlyOnceWith({ endpoint: options().baseURL + '/messages', apiVersion: options().apiVersion,
      body: { model: options().model, max_tokens: 256, thinking: { type: 'disabled' },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Perform a web search for the query: membership search' }] }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }] } }, signal)
    expect(resolveApiKey).not.toHaveBeenCalled()
    expect(nativeFetch).not.toHaveBeenCalled()
  })

  it('is available with a controlled transport and no provider credential', () => {
    expect(new DeepSeekSearchProvider(options, async () => payload()).available()).toBe(true)
    expect(new DeepSeekSearchProvider(() => ({ ...options(), maxTokens: 0 }), async () => payload()).available()).toBe(false)
  })

  it('retains a membership error without fallback or another dispatch', async () => {
    const nativeFetch = vi.fn(() => { throw new Error('native fetch must not run') })
    vi.stubGlobal('fetch', nativeFetch)
    const error = new WebError('usage evidence missing', 'USAGE_EVIDENCE_INCOMPLETE')
    const transport = vi.fn(async () => { throw error })
    const provider = new DeepSeekSearchProvider(options, transport)
    await expect(provider.search(request)).rejects.toBe(error)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(nativeFetch).not.toHaveBeenCalled()
  })

  it('does not dispatch an already cancelled search and rejects cancellation after the transport settles', async () => {
    const controller = new AbortController()
    controller.abort()
    const transport = vi.fn(async () => payload())
    await expect(new DeepSeekSearchProvider(options, transport).search(request, controller.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(transport).not.toHaveBeenCalled()
    const later = new AbortController()
    const lateTransport = vi.fn(async () => { later.abort(); return payload() })
    await expect(new DeepSeekSearchProvider(options, lateTransport).search(request, later.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    expect(lateTransport).toHaveBeenCalledTimes(1)
  })

  it('does not turn an absent native search block into a successful prose result', async () => {
    const transport = vi.fn(async () => ({ content: [{ type: 'text', text: 'plain answer' }] }))
    await expect(new DeepSeekSearchProvider(options, transport).search(request)).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('keeps the ordinary native credential path when no transport is supplied', async () => {
    const nativeFetch = vi.fn<typeof fetch>(async () => Response.json(payload()))
    vi.stubGlobal('fetch', nativeFetch)
    const provider = new DeepSeekSearchProvider(() => ({ ...options(), apiKey: 'synthetic-native-credential' }))
    await expect(provider.search(request)).resolves.toMatchObject({ sources: [{ title: 'Search result' }] })
    expect(nativeFetch).toHaveBeenCalledTimes(1)
    expect(new Headers(nativeFetch.mock.calls[0]?.[1]?.headers).get('x-api-key')).toBe('synthetic-native-credential')
  })
})

/** The SDK's durable-store boundary stays in memory; real SDK request transitions are not replaced. */
function memoryStore() {
  const states = new Map<string, MembershipRequestState>()
  return { states, requestStore: { load: async (id: string) => structuredClone(states.get(id) ?? null),
    save: async (state: MembershipRequestState) => { states.set(state.requestId, structuredClone(state)) },
    list: async () => structuredClone([...states.values()]), remove: async (id: string) => { states.delete(id) } } }
}

function account() {
  return { contractVersion: '1.0', account: { availableCny: '10', reservedCny: '0', frozenCny: '0', status: 'active',
    frozen: false, rechargeRequired: false, freezeKind: null, effectiveStatus: 'active', canLogin: true,
    canTopup: true, reason: '', state: 'available', stateLabel: '', nextAction: '', supportReferenceNo: null, freezeReason: null },
  access: { code: 'ACTIVE', canAuthorize: true, officialKeyStatus: 'active', rechargeRequired: false,
    nextAction: 'none', topupReason: null }, key: { status: 'active', origin: 'platform_proxy' }, notifications: [], notification: null }
}

/** Drive the normal tool registration, membership callback, provider, SDK and response consumers. */
async function membershipWorld(incompleteUsage = false) {
  const ctx = new Context()
  contexts.push(ctx)
  for (const plugin of [
    SessionStore,
    SessionProjectionRegistry,
    SystemPrompt,
    ToolRuntime,
    NativeToolExecutor,
    AgentRegistry,
    WebRuntime,
  ]) await ctx.plugin(plugin)
  await ctx.plugin(ToolWeb)
  const store = memoryStore()
  const owner = { memberId: randomUUID(), accessToken: 'synthetic-member-session' }
  const authorizationId = randomUUID()
  const userId = 'hzm_' + 'a'.repeat(64)
  // HTTP fixture bodies are intentionally open wire JSON; the real SDK validates them.
  const calls: Array<{ path: string; body: unknown; headers: Headers }> = []
  const platformFetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(url.origin).toBe('https://membership.invalid')
    const headers = new Headers(init.headers)
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path: url.pathname, body, headers })
    if (url.pathname === '/v1/harness/account-state') return Response.json(account())
    if (url.pathname === '/v1/harness/proxy/capabilities') return Response.json({
      contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
      platformProxyAccountId: 'fixture-account', platformProxyCredentialVersion: 'v1',
      messagesEndpoint: options().baseURL + '/messages', userId,
      supported: ['messages_text_stream', 'messages_text_nonstream'],
      estimate: 'canonical_payload_utf8_bytes_plus_1024', maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
    })
    if (url.pathname === '/v1/billing/authorizations') return Response.json({ status: 'authorized', authorizationId,
      pricingVersion: 'fixture-pricing', expiresAt: '2099-01-01T00:00:00.000Z' })
    if (url.pathname === '/v1/harness/proxy/messages') {
      const state = store.states.get(headers.get('x-horizon-request-id')!)
      if (!state?.expectedFinalRequestDigest) throw new Error('SDK request was not persisted before sending')
      expect(body).toHaveProperty('stream', false)
      expect(body).toHaveProperty(['metadata', 'user_id'], userId)
      expect(headers.has('x-api-key')).toBe(false)
      expect(state.nativeContext?.auxiliaryWebSearch?.callId).toBe('search-call')
      const upstream = incompleteUsage
        ? { ...payload(), usage: { input_tokens: 12, output_tokens: 4, cache_read_input_tokens: 0 } }
        : payload()
      return Response.json(upstream, { headers: { 'x-horizon-contract-version': 'messages-v1',
        'x-horizon-request-id': state.requestId, 'x-horizon-authorization-id': authorizationId,
        'x-horizon-usage-authority': 'server_proxy', 'x-horizon-final-request-digest': state.expectedFinalRequestDigest } })
    }
    if (url.pathname.startsWith('/v1/harness/proxy/requests/')) {
      const state = store.states.get(url.pathname.split('/').at(-1)!)
      if (!state) throw new Error('recovery did not name the existing SDK request')
      return Response.json({ contractVersion: 'messages-v1', userId: owner.memberId, requestId: state.requestId,
        authorizationId, requestDigest: state.requestDigest, idempotencyKey: state.usageIdempotencyKey,
        pricingVersion: state.pricingVersion, status: 'settled', settlementStatus: 'finalized',
        eventId: randomUUID(), chargedCny: '0.001', finalRequestDigest: state.expectedFinalRequestDigest })
    }
    throw new Error('unexpected network fixture route ' + url.pathname)
  }
  const clientOptions = { platformBaseUrl: 'https://membership.invalid', directKeyProtocol: 'messages' as const,
    getSession: () => owner, getSessionGeneration: () => 1, getAccessToken: () => owner.accessToken,
    requestStore: store.requestStore, fetch: platformFetch }
  const client = new MembershipClient({ ...clientOptions, callMode: 'direct_key' })
  const proxySessionClient = new MembershipClient({ ...clientOptions, callMode: 'platform_proxy' })
  const proxyClient = new MembershipProxyClient(proxySessionClient, store.requestStore, platformFetch)
  const plugin = createMembershipWebSearchPlugin({ client, proxyClient, requirePlatformProxy: true,
    getSession: () => owner, getSessionGeneration: () => 1 })
  const fiber = await ctx.plugin(plugin, { maxTokens: 256, maxUses: 1 })
  const session = ctx.sessions.create(SessionId('membership-search'), { meta: { cwd: '/workspace',
    accountOwner: { memberId: owner.memberId, platformOrigin: 'https://membership.invalid' } } })
  const inbox = createInboxStub()
  const agent: Agent = { id: session.id, session, ctx, options: {}, status: 'idle', isQuiescent: true, model: unsupportedModel(), inbox,
    send: (message, target) =>{  inbox.append(target, message) }, followup: (message) =>{  inbox.append('next-turn', message) },
    steer: (message) =>{  inbox.append('next-step', message) }, inject: (message) =>{  inbox.append('next-step', message) },
    cancel: () =>{  inbox.clear() }, whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal) }
  ctx.agents.register(agent)
  await ctx.plugin(Object.assign((inner: Context) => { createScope(inner, agent) }, { inject: ['tools'] }))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const args = { queries: ['membership search'] }
  session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('search-call'), name: 'web_search', arguments: JSON.stringify(args) })
  const run = () => ctx.agents.withInitiator(agent, async () => {
    const signal = new AbortController().signal
    const toolSet = await ctx.tools.resolve({ agent, modelSelection: { provider: 'test', model: 'test' }, signal })
    try { return await executeToolFixture(ctx, { agent, toolSet, signal, callId: ToolCallId('search-call'), name: 'web_search', arguments: args }) }
    finally { toolSet.dispose() }
  })
  return { ctx, fiber, session, run, calls, states: store.states }
}

describe('membership web search registration', () => {
  it('returns model-visible sources only after the real SDK binds and recovers the same auxiliary request', async () => {
    const nativeFetch = vi.fn(() => { throw new Error('external network must not run') })
    vi.stubGlobal('fetch', nativeFetch)
    const world = await membershipWorld()
    const result = await world.run()
    expect(result.isError, JSON.stringify(result)).toBe(false)
    expect(JSON.stringify(result)).toContain('Cited result')
    expect(world.calls.filter(call => call.path === '/v1/billing/authorizations')).toHaveLength(1)
    expect(world.calls.filter(call => call.path === '/v1/harness/proxy/messages')).toHaveLength(1)
    expect(world.calls.filter(call => call.path.startsWith('/v1/harness/proxy/requests/'))).toHaveLength(1)
    expect(world.states.size).toBe(1)
    expect([...world.states.values()][0]).toMatchObject({ lifecycle: 'sending', proxyResult: { status: 'settled', settlementStatus: 'finalized' }, usageAuthority: 'server_proxy',
      nativeContext: { sessionId: world.session.id, auxiliaryWebSearch: { callId: ToolCallId('search-call'), rootCallId: 'search-call', step: 1 } } })
    expect(world.session.snapshotEvents().filter(event => event.type === 'web/deepseek-search-llm-request')).toHaveLength(1)
    expect(nativeFetch).not.toHaveBeenCalled()
    await world.fiber.dispose()
    await expect(world.ctx.web.search(request)).rejects.toMatchObject({ code: 'WEB_SEARCH_ADMISSION_REQUIRED' })
  })

  it('retains incomplete usage as an error without recovering, repeating or falling back to a native Key', async () => {
    const nativeFetch = vi.fn(() => { throw new Error('external network must not run') })
    vi.stubGlobal('fetch', nativeFetch)
    const world = await membershipWorld(true)
    const result = await world.run()
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('USAGE_EVIDENCE_INCOMPLETE')
    expect(world.calls.filter(call => call.path === '/v1/harness/proxy/messages')).toHaveLength(1)
    expect(world.calls.filter(call => call.path.startsWith('/v1/harness/proxy/requests/'))).toHaveLength(0)
    expect([...world.states.values()][0]?.lifecycle).toBe('sending')
    expect(nativeFetch).not.toHaveBeenCalled()
  })
})
