/** Provider-owned connection readiness and model admission on the shared DeepSeek adapter. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import LlmRuntime, { LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { AnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import { DeepSeekAdapter, registerDeepSeekProvider, resolveAdapterOptions } from '../src/index.ts'
import type { DeepSeekAdapterOptions, DeepSeekCatalogModel } from '../src/index.ts'
import { options as request, prepareExtensions, chunks, sse } from './helpers.ts'
import { MembershipClient, MembershipProxyClient, MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT } from '@horizon/harness-membership'
import { FileMembershipStore } from '@horizon/harness-membership/file-store'
import { createMembershipDeepSeekAdapter } from '../../../dsh-horizon-membership-rc2/dist/index.js'
import type { MembershipAttemptFacts } from '../../../dsh-horizon-membership-rc2/dist/index.js'

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

const endpoint = (models: DeepSeekCatalogModel[] = []) => resolveAdapterOptions({ baseURL: 'http://127.0.0.1:1', models })

async function route(hooks: Pick<DeepSeekAdapterOptions, 'connect' | 'admit'>) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin({
    name: 'fixture-route',
    inject: ['llm'],
    apply: (child: Context) => {
      registerDeepSeekProvider(child, 'fixture-route', {
        options: () => endpoint(), resolveAuth: () => Promise.resolve({ headers: {} }), ...hooks,
      })
    },
  })
  return ctx
}

it('resolves exact models and prepared calls from the asynchronous connection', async () => {
  const signals: Array<AbortSignal | undefined> = []
  const ctx = await route({
    connect: (signal) => {
      signals.push(signal)
      return Promise.resolve(endpoint([{ id: 'remote', contextWindow: 42 }]))
    },
  })
  await expect(ctx.llm.resolveModelInfo('fixture-route', 'remote')).resolves.toMatchObject({ context: { contextWindow: 42 } })
  const controller = new AbortController()
  await expect(ctx.llm.prepareCall({ provider: 'fixture-route', model: 'remote' }, controller.signal))
    .resolves.toMatchObject({ context: { contextWindow: 42 } })
  expect(signals).toContain(controller.signal)
})

it('refuses a model before a prepared call exists', async () => {
  const ctx = await route({
    admit: (_connection, model) => {
      if (model === 'blocked') throw new LlmError('blocked by fixture', 'CLIENT_UPGRADE_REQUIRED')
    },
  })
  await expect(ctx.llm.prepareCall({ provider: 'fixture-route', model: 'blocked' }))
    .rejects.toMatchObject({ code: 'CLIENT_UPGRADE_REQUIRED' })
  await expect(ctx.llm.prepareCall({ provider: 'fixture-route', model: 'open' })).resolves.toBeDefined()
})

it('refuses a model on a direct adapter stream', () => {
  const adapter = new DeepSeekAdapter({
    options: () => endpoint(),
    resolveAuth: () => Promise.resolve({ headers: {} }),
    resolveUserId: () => 'fixture-user' as AnonymousUserId,
    prepareExtensions,
    admit: () => { throw new LlmError('blocked by fixture', 'MODEL_UNSUPPORTED') },
  })
  expect(() => adapter.stream(request({ provider: 'fixture-route', model: 'blocked' }))).toThrow(/blocked by fixture/)
})

it.each(['direct_key', 'platform_proxy'] as const)('registers the real %s membership Messages decorator and preserves its no-retry policy', async (mode) => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  const owner = { memberId: 'registration-member', accessToken: 'registration-fixture-session' }
  const platformPaths: string[] = []
  const attemptFacts: MembershipAttemptFacts[] = []
  let factoryCalls = 0
  let nativeAuthReads = 0
  const client = new MembershipClient({
    platformBaseUrl: 'https://membership.invalid',
    callMode: 'direct_key',
    directKeyProtocol: 'messages',
    getSession: () => owner,
    getAccessToken: () => owner.accessToken,
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      expect(url.origin).toBe('https://membership.invalid')
      platformPaths.push(url.pathname)
      // A terminal account refusal must reach the caller through the real SDK;
      // no billing authorization, provider key or inference is needed for this case.
      return Response.json({ error: 'MEMBERSHIP_LOGIN_REQUIRED' }, { status: 401 })
    },
  })
  await ctx.plugin({
    name: 'membership-registration-fixture', inject: ['llm'],
    apply(child: Context) {
      registerDeepSeekProvider(child, 'deepseek-official', {
        options: () => resolveAdapterOptions({}),
        resolveAuth: async () => {
          nativeAuthReads++
          throw new Error('MEMBERSHIP_PROVIDER_AUTH_BYPASS')
        },
      }, (native) => {
        factoryCalls++
        return createMembershipDeepSeekAdapter(native, {
          client,
          requirePlatformProxy: mode === 'platform_proxy',
          onAttemptFacts: (facts) => { attemptFacts.push(facts) },
          getMainTurn: () => ({ sessionId: 'registration-session', turn: 1, turnStartSeq: 1, stepStartSeq: 2 }),
        })
      })
    },
  })
  expect(factoryCalls).toBe(1)
  const prepared = await ctx.llm.prepareCall({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  expect(prepared.retryPolicy).toMatchObject({ mode: 'normal', maxRetries: 0 })
  const expectedMessage: unknown = expect.stringContaining('MEMBERSHIP_LOGIN_REQUIRED')
  await expect(chunks(prepared.stream(request(prepared.config)))).resolves.toMatchObject([
    { type: 'finish', reason: { kind: 'error', failure: { message: expectedMessage, code: 'MEMBERSHIP_LOGIN_REQUIRED' } } },
  ])
  expect(attemptFacts).toMatchObject([{ code: 'MEMBERSHIP_LOGIN_REQUIRED', sendingMarked: false, providerContacted: false }])
  expect(platformPaths).toEqual(['/v1/harness/account-state'])
  expect(nativeAuthReads).toBe(0)
})

it('keeps native provider registration and retry policy when no decorator is supplied', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  let authReads = 0
  await ctx.plugin({
    name: 'native-registration-fixture', inject: ['llm'],
    apply(child: Context) {
      registerDeepSeekProvider(child, 'deepseek-official', {
        options: () => resolveAdapterOptions({}),
        resolveAuth: async () => {
          authReads++
          throw new LlmError('No fixture credential', 'MISSING_CREDENTIAL')
        },
      })
    },
  })
  const prepared = await ctx.llm.prepareCall({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  expect(prepared.retryPolicy).toMatchObject({ mode: 'normal', maxRetries: 5 })
  await expect(chunks(prepared.stream(request(prepared.config)))).resolves.toMatchObject([
    { type: 'finish', reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } } },
  ])
  expect(authReads).toBe(1)
})

// HTTP replies use the existing Messages billing/proxy contracts. Only the external
// fetch boundary is substituted; registration, serializer, SDK and store are real.
it.each(['direct_key', 'platform_proxy'] as const)('completes one registered %s Messages request with usage and the original settlement', async (mode) => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  const directory = await mkdtemp(join(tmpdir(), 'membership-registration-'))
  directories.push(directory)
  const store = new FileMembershipStore(directory)
  const owner = { memberId: 'registration-member', accessToken: 'registration-fixture-session' }
  const authorizationId = '11111111-1111-4111-8111-111111111111'
  const eventId = '22222222-2222-4222-8222-222222222222'
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  const facts: MembershipAttemptFacts[] = []
  let nativeAuthReads = 0
  let providerPosts = 0
  const wallet = { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false }
  const account = {
    contractVersion: '1.0',
    account: { ...wallet, freezeKind: null, effectiveStatus: 'active', canLogin: true, canTopup: true,
      reason: '', state: 'available', stateLabel: '', nextAction: '', supportReferenceNo: null,
      frozenCny: '0', freezeReason: null },
    access: { code: 'ACTIVE', canAuthorize: true, officialKeyStatus: 'active', rechargeRequired: false,
      nextAction: 'none', topupReason: null },
    key: { status: 'active', origin: mode === 'platform_proxy' ? 'platform_proxy' : 'managed' },
    notifications: [], notification: null,
  }
  const responseEvents = [
    { type: 'message_start', message: { id: 'registered-message', model: 'deepseek-v4-flash',
      usage: { input_tokens: 7, output_tokens: 0, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'registered answer' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ]
  const chatResponse = [
    { id: 'registered-chat', created: 1, model: 'deepseek-v4-flash', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] },
    { id: 'registered-chat', created: 1, model: 'deepseek-v4-flash', choices: [{ index: 0, delta: { content: 'registered answer' }, finish_reason: null }] },
    { id: 'registered-chat', created: 1, model: 'deepseek-v4-flash', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12, prompt_cache_hit_tokens: 2, prompt_cache_miss_tokens: 7 } },
  ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin).toBe('https://membership.invalid')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    calls.push({ path: url.pathname, body })
    if (url.pathname === '/v1/harness/account-state') return Response.json(account)
    if (url.pathname === '/v1/me') return Response.json({ ...account,
      user: { id: owner.memberId, phone: '13800000000', role: 'member', status: 'active' },
      session: { mode: 'member', credential: 'bearer', expiresAt: '2099-01-01T00:00:00.000Z' }, wallet })
    if (url.pathname === '/v1/harness/proxy/capabilities') return Response.json({
      contractVersion: 'chat-text-v1', messagesContractVersion: 'messages-v1', provider: 'deepseek',
      platformProxyAccountId: 'registration-account', platformProxyCredentialVersion: 'v1',
      messagesEndpoint: MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, userId: `hzm_${'a'.repeat(64)}`,
      supported: ['messages_text_stream'], estimate: 'canonical_payload_utf8_bytes_plus_1024',
      maxInputTokensEstimate: 1_000_000, maxOutputTokens: 384_000,
    })
    if (url.pathname === '/v1/billing/authorizations') return Response.json({
      status: 'authorized', contractVersion: '1.0', clientContractVersion: body.clientContractVersion,
      attemptId: body.attemptId, authorizationId, expiresAt: '2099-01-01T00:00:00.000Z',
      pricingVersion: 'registration-v1', reservedCny: '0', billingMode: 'legacy_hold', requestId: body.requestId,
      requestDigest: body.requestDigest, authorizationIdempotencyKey: body.authorizationIdempotencyKey,
      usageIdempotencyKey: body.usageIdempotencyKey, provider: body.provider, endpoint: body.endpoint,
    })
    if (url.pathname === '/v1/harness/key') return Response.json({
      apiKey: 'fixture-server-owned-key', keyFingerprint: 'fixture-fingerprint', userId: `member_${owner.memberId}`,
      memberId: owner.memberId, finalRequestDigest: '1'.repeat(64),
    })
    if (url.pathname.endsWith('/sending')) return Response.json({ status: 'sending' })
    if (url.pathname.endsWith('/usage-received')) return Response.json({ status: 'usage_received' })
    if (url.pathname === '/v1/billing/usage-events') return Response.json({
      settlementStatus: 'finalized', eventId, chargedCny: '0', rechargeRequired: false, wallet: null,
      userId: owner.memberId, requestId: body.requestId, authorizationId: body.authorizationId,
      idempotencyKey: body.idempotencyKey, pricingVersion: body.pricingVersion,
    })
    if (url.pathname === '/v1/harness/proxy/chat/completions') {
      const headers = new Headers(init?.headers)
      const state = await store.requestStore.load(headers.get('x-deepseek-harness-session-id')!)
      expect(state?.lifecycle).toBe('sending')
      expect(headers.has('x-api-key')).toBe(false)
      expect(headers.has('x-deepseek-harness-user-id')).toBe(false)
      return new Response(chatResponse, { headers: {
        'content-type': 'text/event-stream', 'x-horizon-request-id': state!.requestId,
        'x-horizon-authorization-id': authorizationId, 'x-horizon-usage-authority': 'server_proxy',
        'x-horizon-final-request-digest': '3'.repeat(64),
      } })
    }
    if (url.pathname === '/v1/harness/proxy/messages') {
      const headers = new Headers(init?.headers)
      const state = await store.requestStore.load(headers.get('x-horizon-request-id')!)
      expect(state?.lifecycle).toBe('sending')
      expect(headers.has('x-api-key')).toBe(false)
      return new Response(sse(responseEvents), { headers: {
        'content-type': 'text/event-stream', 'x-horizon-contract-version': 'messages-v1',
        'x-horizon-request-id': state!.requestId, 'x-horizon-authorization-id': state!.authorizationId!,
        'x-horizon-usage-authority': 'server_proxy', 'x-horizon-final-request-digest': state!.expectedFinalRequestDigest!,
      } })
    }
    if (url.pathname.startsWith('/v1/harness/proxy/requests/')) {
      const state = await store.requestStore.load(url.pathname.split('/').at(-1)!)
      expect(state).toBeDefined()
      if (state?.serverContractVersion === 'horizon-adapter-v1.1') return Response.json({
        contractVersion: 'horizon-adapter-v1.1', memberId: owner.memberId, request_id: state.requestId,
        authorization_id: authorizationId, attempt_id: '33333333-3333-4333-8333-333333333333',
        authorization_idempotency_key: state.authorizationIdempotencyKey,
        usage_idempotency_key: state.usageIdempotencyKey, request_digest: state.requestDigest,
        final_request_digest: state.finalRequestDigest, route_id: 'deepseek-new-api',
        status: 'settled', content_status: 'complete', usage_status: 'confirmed',
        settlement_status: 'finalized', event_id: eventId, charged_minor: '0',
        last_cause_code: null, last_outcome: 'success', http_status: 200, readOnly: true,
      })
      return Response.json({ contractVersion: 'messages-v1', userId: owner.memberId, requestId: state!.requestId,
        authorizationId, requestDigest: state!.requestDigest, idempotencyKey: state!.usageIdempotencyKey,
        pricingVersion: 'registration-v1', status: 'settled', settlementStatus: 'finalized', eventId,
        chargedCny: '0', finalRequestDigest: state!.expectedFinalRequestDigest })
    }
    throw new Error(`UNEXPECTED_PLATFORM_ROUTE: ${url.pathname}`)
  }
  const common = { platformBaseUrl: 'https://membership.invalid', getSession: () => owner, getSessionGeneration: () => 1,
    getAccessToken: () => owner.accessToken, requestStore: store.requestStore, usageOutbox: store.usageOutbox, fetch }
  const client = new MembershipClient({ ...common, callMode: 'direct_key', directKeyProtocol: 'messages',
    messagesAttributionContractVersion: MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT })
  const proxyClient = new MembershipProxyClient(new MembershipClient({ ...common, callMode: 'platform_proxy' }), store.requestStore, fetch)
  await ctx.plugin({
    name: 'membership-success-registration', inject: ['llm'],
    apply(child: Context) {
      registerDeepSeekProvider(child, 'deepseek-official', {
        options: () => resolveAdapterOptions({}),
        resolveAuth: async () => { nativeAuthReads++; throw new Error('NATIVE_AUTH_MUST_NOT_RUN') },
      }, native => createMembershipDeepSeekAdapter(native, {
        client, proxyClient, requirePlatformProxy: mode === 'platform_proxy', onAttemptFacts: (value) => { facts.push(value) },
        getMainTurn: () => ({ sessionId: 'registration-session', turn: 1, turnStartSeq: 1, stepStartSeq: 2 }),
        providerFetch: async (input, init) => {
          providerPosts++
          expect(mode).toBe('direct_key')
          expect(input instanceof Request ? input.url : input.toString()).toBe(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT)
          expect(new Headers(init?.headers).get('x-api-key')).toBe('fixture-server-owned-key')
          return new Response(sse(responseEvents), { headers: { 'content-type': 'text/event-stream' } })
        },
      }))
    },
  })
  const prepared = await ctx.llm.prepareCall({ provider: 'deepseek-official', model: 'deepseek-v4-flash', maxTokens: 64 })
  expect(prepared.retryPolicy).toMatchObject({ mode: 'normal', maxRetries: 0 })
  const result = await chunks(prepared.stream(request({ ...prepared.config,
    sessionId: 'registration-session' as NonNullable<GenerateOptions['sessionId']> })))
  expect(result.at(-1), JSON.stringify({ result, paths: calls.map(call => call.path), facts })).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  expect(result).toContainEqual({ type: 'usage', usage: { inputTokens: 7, outputTokens: 3,
    cacheReadTokens: 2, ...(mode === 'direct_key' ? { cacheWriteTokens: 0 } : {}), totalTokens: 12 } })
  expect(nativeAuthReads).toBe(0)
  expect(calls.filter(call => call.path === '/v1/billing/authorizations')).toHaveLength(mode === 'direct_key' ? 1 : 0)
  const [state] = await store.requestStore.list!()
  expect(state?.requestId).toBe(facts[0]?.requestId)
  expect(facts).toMatchObject([{ usageObserved: true, usageAuthority: mode === 'platform_proxy' ? 'server_proxy' : 'client_reported' }])
  expect(providerPosts).toBe(mode === 'direct_key' ? 1 : 0)
  const usage = calls.filter(call => call.path === '/v1/billing/usage-events')
  if (mode === 'direct_key') {
    expect(usage).toHaveLength(1)
    expect(usage[0]?.body).toMatchObject({ requestId: state!.requestId, authorizationId, idempotencyKey: state!.usageIdempotencyKey })
  } else {
    expect(usage).toHaveLength(0)
    expect(calls.filter(call => call.path === '/v1/harness/key')).toHaveLength(0)
    expect(calls.filter(call => call.path === '/v1/harness/proxy/chat/completions')).toHaveLength(1)
    expect(calls.filter(call => call.path === '/v1/harness/proxy/messages')).toHaveLength(0)
    expect(calls.filter(call => call.path === '/v1/billing/authorizations')).toHaveLength(0)
    expect(state?.proxyResult).toMatchObject({ requestId: state!.requestId, settlementStatus: 'finalized' })
  }
})
