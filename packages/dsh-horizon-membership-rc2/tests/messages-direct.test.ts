import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AttachmentId, ImageVariantId, type RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import { requestImageStore } from '../../llm/llm-deepseek/tests/helpers.ts'
import type { AnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import { LlmError, type GenerateOptions, type ImageBlock, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { resolveAdapterOptions, type DeepSeekAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import {
  MembershipApiError,
  MembershipClient,
  type MembershipProxyClient,
  type MembershipNativeCallContext,
  type MembershipPhaseObservation,
  MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
  MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT,
  type MembershipRequestState,
  type UsageEventPayload,
  type UsageOutbox,
} from '@horizon/harness-membership'
import { FileMembershipStore } from '@horizon/harness-membership/file-store'
import { createMembershipDeepSeekAdapter, createMembershipHost } from '../src/index.ts'

const fixtureDirectories: string[] = []
after(() => {
  for (const directory of fixtureDirectories) rmSync(directory, { recursive: true, force: true })
})

const originalFetch = globalThis.fetch
let globalFetchCalls = 0
globalThis.fetch = async () => {
  globalFetchCalls++
  throw new Error('GLOBAL_FETCH_FORBIDDEN')
}
after(() => {
  globalThis.fetch = originalFetch
  assert.equal(globalFetchCalls, 0)
})

const authorizationId = '11111111-1111-4111-8111-111111111111'
const eventId = '22222222-2222-4222-8222-222222222222'
const providerKey = 'server-membership-key'
const providerUserId = 'member_test-member'
const imageRef: ImageBlock['attachment'] = {
  attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`),
  mediaType: 'image/png',
  bytes: 3,
  width: 1,
  height: 1,
}

function imageRequest(): GenerateOptions {
  return request({ messages: [{ role: 'user', content: [{ type: 'image', attachment: imageRef }] }] })
}

function imageDependencies(data: Uint8Array, onFiles: () => void): Partial<DeepSeekAdapterOptions> {
  const version: RequestImageAttachment = {
    attachment: imageRef,
    variantId: ImageVariantId(`sha256:${'b'.repeat(64)}`),
    mediaType: 'image/png',
    bytes: data.byteLength,
    data,
    width: 1,
    height: 1,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: false,
  }
  const attachments = requestImageStore(async () => version)
  return {
    resolveAttachments: () => attachments,
    resolveImageAccess: () => ({ readonlyPath: '/workspace/image.png' }),
    resolveFiles: () => { onFiles(); throw new Error('MEMBERSHIP_FILES_MUST_NOT_OPEN') },
  }
}

function account() {
  const wallet = { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false }
  return {
    contractVersion: '1.0',
    account: {
      ...wallet,
      freezeKind: null,
      effectiveStatus: 'active',
      canLogin: true,
      canTopup: true,
      reason: '',
      state: 'available',
      stateLabel: '',
      nextAction: '',
      supportReferenceNo: null,
      frozenCny: '0',
      freezeReason: null,
    },
    access: {
      code: 'ACTIVE',
      canAuthorize: true,
      officialKeyStatus: 'active',
      rechargeRequired: false,
      nextAction: 'none',
      topupReason: null,
    },
    key: { status: 'active', origin: 'managed' },
    notifications: [],
    notification: null,
  }
}

function sse(events: readonly unknown[]): string {
  return events.map((event) => {
    const type = (event as { type: string }).type
    return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`
  }).join('')
}

function responseEvents(options: {
  cacheWrite?: number
  omitInput?: boolean
  omitOutput?: boolean
  omitCacheRead?: boolean
  omitCacheWrite?: boolean
} = {}): readonly unknown[] {
  const initialUsage = {
    ...options.omitInput ? {} : { input_tokens: 7 },
    ...options.omitOutput ? {} : { output_tokens: 0 },
    ...options.omitCacheRead ? {} : { cache_read_input_tokens: 2 },
    ...options.omitCacheWrite ? {} : { cache_creation_input_tokens: options.cacheWrite ?? 0 },
  }
  const finalUsage = options.omitOutput ? {} : { output_tokens: 3 }
  return [
    { type: 'message_start', message: { id: 'message-1', model: 'deepseek-flash', usage: initialUsage } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: finalUsage },
    { type: 'message_stop' },
  ]
}

function providerResponse(events = responseEvents()): Response {
  return new Response(sse(events), { headers: { 'content-type': 'text/event-stream' } })
}

function request(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  return {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    maxTokens: 64,
    sessionId: 'session-1' as GenerateOptions['sessionId'],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    ...overrides,
  }
}

async function collect(source: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const values: StreamChunk[] = []
  for await (const value of source) values.push(value)
  return values
}

type PlatformCall = {
  path: string
  body: Record<string, unknown> | undefined
}

type ObservableOutbox = UsageOutbox & {
  readonly events: UsageEventPayload[]
  failEnqueue: boolean
}

function fixture(options: { accountFailure?: Error; phases?: MembershipPhaseObservation[]; facts?: Record<string, unknown>[] } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'huizuo-messages-direct-'))
  fixtureDirectories.push(directory)
  const memberId = 'test-member'
  const states = new Map<string, MembershipRequestState>()
  const fileStore = new FileMembershipStore(directory)
  const store = fileStore.requestStore
  const outbox = fileStore.usageOutbox as ObservableOutbox
  Object.defineProperty(outbox, 'events', { value: [] })
  outbox.failEnqueue = false
  const platformCalls: PlatformCall[] = []
  const providerCalls: Array<{ url: string; init: RequestInit; payload: Record<string, unknown> }> = []
  const timeline: string[] = []
  let owner = { memberId, accessToken: randomUUID() }
  let generation = 1
  let deliveryOrigin: 'managed' | 'platform_proxy' = 'managed'
  let nativeAuthReads = 0
  let nativeUserReads = 0
  let nativeFileReads = 0
  let failUsageSave = false
  let providerReply = () => providerResponse()
  let afterKey = () => {}
  let atProvider = () => {}
  let prepareExtensions: DeepSeekAdapterOptions['prepareExtensions'] = async () => ({
    fields: { membership_trace: 'bound' },
    accept: async () => { timeline.push('extension:accept') },
  })
  const switchOwner = () => {
    owner = { memberId: randomUUID(), accessToken: randomUUID() }
    generation++
  }
  const save = store.save.bind(store)
  const removeState = store.remove.bind(store)
  store.save = async (state) => {
    if (failUsageSave && state.lifecycle === 'usage_received') throw new Error('REQUEST_STATE_WRITE_FAILED')
    await save(state)
    const persisted = await store.load(state.requestId)
    if (!persisted) throw new Error('REQUEST_STATE_READBACK_FAILED')
    states.set(state.requestId, structuredClone(persisted))
  }
  store.remove = async (id) => {
    await removeState(id)
    states.delete(id)
  }
  const enqueue = outbox.enqueue.bind(outbox)
  const list = outbox.list.bind(outbox)
  const remove = outbox.remove.bind(outbox)
  const deadLetter = outbox.deadLetter.bind(outbox)
  const refreshEvents = async () => {
    outbox.events.splice(0, outbox.events.length, ...await list())
  }
  outbox.enqueue = async (event) => {
    if (outbox.failEnqueue) throw new Error('OUTBOX_WRITE_FAILED')
    await enqueue(event)
    await refreshEvents()
  }
  outbox.remove = async (idempotencyKey) => {
    await remove(idempotencyKey)
    await refreshEvents()
  }
  outbox.deadLetter = async (event, failure) => {
    await deadLetter(event, failure)
    await refreshEvents()
  }
  const platformFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/harness/account-state' && options.accountFailure) throw options.accountFailure
    assert.equal(url.origin, 'https://membership.invalid')
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${owner.accessToken}`)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    platformCalls.push({ path: url.pathname, body })
    timeline.push(`platform:${url.pathname.split('/').at(-1)}`)
    let response: Response
    if (url.pathname === '/v1/me') {
      response = Response.json({ ...account(), key: { ...account().key, origin: deliveryOrigin }, user: { id: memberId, phone: '13800000000', role: 'member', status: 'active' }, session: { mode: 'member', credential: 'bearer', expiresAt: '2099-01-01T00:00:00.000Z' }, wallet: { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false } })
    } else if (url.pathname === '/v1/harness/account-state') {
      response = Response.json({ ...account(), key: { ...account().key, origin: deliveryOrigin } })
    } else if (url.pathname === '/v1/billing/authorizations') {
      response = Response.json({
        status: 'authorized',
        contractVersion: '1.0',
        clientContractVersion: body?.clientContractVersion,
        attemptId: body?.attemptId,
        authorizationId,
        expiresAt: '2099-01-01T00:00:00.000Z',
        pricingVersion: 'messages-test-v1',
        reservedCny: '0',
        billingMode: 'legacy_hold',
        requestId: body?.requestId,
        requestDigest: body?.requestDigest,
        authorizationIdempotencyKey: body?.authorizationIdempotencyKey,
        usageIdempotencyKey: body?.usageIdempotencyKey,
        provider: body?.provider,
        endpoint: body?.endpoint,
      })
    } else if (url.pathname === '/v1/harness/key') {
      response = Response.json({
        apiKey: providerKey,
        keyFingerprint: 'synthetic-fingerprint',
        userId: providerUserId,
        memberId,
        finalRequestDigest: '1'.repeat(64),
      })
      afterKey()
    } else if (url.pathname.endsWith('/sending')) {
      response = Response.json({ status: 'sending' })
    } else if (url.pathname.endsWith('/unknown')) {
      response = Response.json({ status: 'unknown' })
    } else if (url.pathname.endsWith('/usage-received')) {
      response = Response.json({ status: 'usage_received' })
    } else if (url.pathname.endsWith('/cancel')) {
      response = Response.json({ status: 'cancelled' })
    } else if (url.pathname === '/v1/billing/usage-events') {
      response = Response.json({
        settlementStatus: 'finalized',
        eventId,
        chargedCny: '0',
        rechargeRequired: false,
        wallet: null,
        userId: memberId,
        requestId: body?.requestId,
        authorizationId: body?.authorizationId,
        idempotencyKey: body?.idempotencyKey,
        pricingVersion: body?.pricingVersion,
      })
    } else {
      throw new Error(`UNEXPECTED_PLATFORM_ROUTE: ${url.pathname}`)
    }
    return response
  }
  const client = new MembershipClient({
    platformBaseUrl: 'https://membership.invalid',
    callMode: 'direct_key',
    directKeyProtocol: 'messages',
    messagesAttributionContractVersion: MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
    getSession: () => owner,
    getSessionGeneration: () => generation,
    getAccessToken: () => owner.accessToken,
    requestStore: store,
    usageOutbox: outbox,
    fetch: platformFetch,
  })
  let providerTransport: typeof globalThis.fetch = async (input, init = {}) => {
    atProvider()
    const payload = JSON.parse(String(init.body)) as Record<string, unknown>
    providerCalls.push({ url: String(input), init, payload })
    timeline.push('provider:post')
    return providerReply()
  }
  const createAdapter = (overrides: Partial<DeepSeekAdapterOptions> = {},
    proxyClient?: Pick<MembershipProxyClient, 'createMessagesFetch' | 'recover'>, requirePlatformProxy = false) => {
    const native: DeepSeekAdapterOptions = {
      options: () => resolveAdapterOptions({}),
      resolveAuth: async () => {
        nativeAuthReads++
        throw new Error('NATIVE_AUTH_MUST_NOT_RUN')
      },
      resolveUserId: () => {
        nativeUserReads++
        return 'local-anonymous-id' as AnonymousUserId
      },
      prepareExtensions: request => prepareExtensions(request),
      ...overrides,
    }
    return createMembershipDeepSeekAdapter(native, {
      client,
      onMembershipPhase: (event) => { options.phases?.push(event) },
      ...(options.facts === undefined ? {} : { onAttemptFacts: (facts) => { options.facts!.push({ ...facts }) } }),
      ...(proxyClient === undefined ? {} : { proxyClient }),
      requirePlatformProxy,
      providerFetch: (input, init) => providerTransport(input, init),
      getMainTurn: () => ({
        sessionId: 'session-1',
        turn: 2,
        turnStartSeq: 10,
        stepStartSeq: 12,
      }),
    })
  }
  return {
    client,
    createAdapter,
    outbox,
    platformCalls,
    providerCalls,
    states,
    timeline,
    switchOwner,
    cycleOwner: () => { generation++ },
    setDeliveryOrigin: (origin: 'managed' | 'platform_proxy') => { deliveryOrigin = origin },
    setAfterKey: (value: () => void) => { afterKey = value },
    setAtProvider: (value: () => void) => { atProvider = value },
    setProviderReply: (value: () => Response) => { providerReply = value },
    setProviderTransport: (value: typeof globalThis.fetch) => { providerTransport = value },
    setPrepareExtensions: (value: DeepSeekAdapterOptions['prepareExtensions']) => { prepareExtensions = value },
    setFailUsageSave: () => { failUsageSave = true },
    imageDependencies: (data: Uint8Array) => imageDependencies(data, () => { nativeFileReads++ }),
    nativeReads: () => ({ auth: nativeAuthReads, user: nativeUserReads, files: nativeFileReads }),
  }
}

function count(h: ReturnType<typeof fixture>, suffix: string): number {
  return h.platformCalls.filter(call => call.path.endsWith(suffix)).length
}

function code(expected: string) {
  return (error: unknown) => error instanceof MembershipApiError && error.code === expected
}

test('platform-proxy membership uses the Host proxy Messages route and confirms the original request', async () => {
  const h = fixture()
  h.setDeliveryOrigin('platform_proxy')
  const requestId = randomUUID()
  const proxyCalls: Array<{ url: string; init: RequestInit }> = []
  const recoveries: string[] = []
  const proxyClient: Pick<MembershipProxyClient, 'createMessagesFetch' | 'recover'> = {
    createMessagesFetch: (
      getContext: () => MembershipNativeCallContext | undefined,
    ) => async (url: string | URL | Request, init?: RequestInit) => {
      assert.equal(String(url), MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT)
      assert.equal(init?.method, 'POST')
      assert.equal(getContext() !== undefined, true)
      const headers = new Headers(init?.headers)
      assert.equal(headers.has('x-api-key'), false)
      assert.equal(headers.has('x-deepseek-harness-user-id'), false)
      proxyCalls.push({ url: String(url), init: init ?? {} })
      return new Response(sse(responseEvents()), { headers: {
        'content-type': 'text/event-stream', 'x-horizon-request-id': requestId,
      } })
    },
    recover: async (id: string, options?: { settle?: boolean }) => {
      recoveries.push(id)
      assert.equal(options?.settle, true)
      return { requestId: id, authorizationId, status: 'settled', settlementStatus: 'finalized' as const,
        eventId, chargedCny: '0' }
    },
  }

  const adapter = h.createAdapter({}, proxyClient)
  const chunks = await collect(adapter.stream(request()))
  assert.equal(chunks.at(-1)?.type, 'finish')
  assert.equal(proxyCalls.length, 1)
  assert.deepEqual(recoveries, [requestId])
  assert.equal(h.providerCalls.length, 0)
  assert.equal(count(h, '/v1/harness/key'), 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 0)
})

test('platform-proxy Messages never finishes while the original settlement is pending', async () => {
  const h = fixture()
  h.setDeliveryOrigin('platform_proxy')
  const requestId = randomUUID()
  const proxyClient: Pick<MembershipProxyClient, 'createMessagesFetch' | 'recover'> = {
    createMessagesFetch: () => async () => new Response(sse(responseEvents()), { headers: {
      'content-type': 'text/event-stream', 'x-horizon-request-id': requestId,
    } }),
    recover: async (id: string) => ({ requestId: id, authorizationId, status: 'usage_received', settlementStatus: 'pending' as const }),
  }
  const adapter = h.createAdapter({}, proxyClient)
  await assert.rejects(collect(adapter.stream(request())), code('PROXY_SETTLEMENT_NOT_FINAL'))
  assert.equal(h.providerCalls.length, 0)
  assert.equal(count(h, '/v1/harness/key'), 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 0)
})

test('proxy-only composition rejects a direct account before any Key or model work', async () => {
  const h = fixture()
  const adapter = h.createAdapter({}, undefined, true)
  await assert.rejects(collect(adapter.stream(request())), code('MEMBERSHIP_CALL_MODE_MISMATCH'))
  assert.equal(h.providerCalls.length, 0)
  assert.equal(count(h, '/v1/harness/key'), 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 0)
})

test('final native payload authorizes once, then sends and settles the same Messages request', async () => {
  const h = fixture()
  const adapter = h.createAdapter()
  const options = request({
    sessionId: 'session-1' as GenerateOptions['sessionId'],
    tools: [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object' } }],
  })
  const chunks = await collect(adapter.stream(options))

  assert.deepEqual(chunks.at(-2), {
    type: 'usage',
    usage: { inputTokens: 7, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 0, totalTokens: 12 },
  })
  assert.equal(chunks.at(-1)?.type, 'finish')
  assert.equal(h.providerCalls.length, 1)
  const [provider] = h.providerCalls
  assert.equal(provider?.url, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT)
  assert.equal(provider?.init.method, 'POST')
  assert.equal(provider?.init.credentials, 'omit')
  assert.equal(provider?.init.redirect, 'error')
  assert.equal(new Headers(provider?.init.headers).get('x-api-key'), providerKey)
  assert.equal(new Headers(provider?.init.headers).get('x-deepseek-harness-user-id'), providerUserId)
  assert.equal(new Headers(provider?.init.headers).has('authorization'), false)
  assert.equal(provider?.payload.membership_trace, 'bound')
  assert.deepEqual(provider?.payload.metadata, { user_id: providerUserId })
  assert.ok(h.timeline.indexOf('platform:me') < h.timeline.indexOf('platform:authorizations'))
  assert.deepEqual(provider?.payload.tools, [{
    name: 'lookup',
    description: 'Lookup',
    input_schema: { type: 'object' },
  }])
  assert.deepEqual(h.nativeReads(), { auth: 0, user: 0, files: 0 })
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/v1/harness/key'), 1)
  assert.equal(count(h, '/sending'), 1)
  assert.equal(count(h, '/v1/billing/usage-events'), 1)
  assert.ok(h.timeline.indexOf('platform:sending') < h.timeline.indexOf('provider:post'))
  assert.ok(h.timeline.indexOf('provider:post') < h.timeline.indexOf('extension:accept'))
  const state = [...h.states.values()][0]
  assert.equal(state?.endpoint, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT)
  assert.deepEqual(state?.nativeContext?.mainTurn, {
    sessionId: 'session-1',
    turn: 2,
    turnStartSeq: 10,
    stepStartSeq: 12,
  })
  assert.deepEqual(adapter.providerRetryPolicy('deepseek-official'), {
    mode: 'normal',
    maxRetries: 0,
    retryableCodes: [],
    initialDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
  })
  assert.deepEqual((await adapter.resolveModel('deepseek-official', 'deepseek-flash')).inputModalities, ['text', 'image'])
  assert.ok(adapter.imageRequestPricing('deepseek-official', 'deepseek-flash'))
})

test('direct local HTTP sends only verified Session-log consent and preserves the model body', async (t) => {
  const received: Record<string, unknown>[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(sse(responseEvents()))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) }))
  const { port } = server.address() as AddressInfo
  const owner = { platformOrigin: 'https://membership.invalid', memberId: 'test-member' }
  const consent = { at: 0, receiver: 'deepseek-official', accountOwner: owner }
  const log = {
    version: 1, sessionFormatVersion: 5,
    session: { version: 5, id: 'session-1', createdAt: 0, accountOwner: owner },
    afterSeq: -1, throughSeq: 0, consent,
    events: [{ type: 'turn/start', seq: 0, time: 0, data: { turn: 1 } }],
  }
  const foreignOwner = { ...owner, memberId: 'other-member' }
  for (const candidate of [
    { ...log, consent: undefined },
    { ...log, consent: { ...consent, at: Number.MAX_SAFE_INTEGER } },
    { ...log, session: { ...log.session, accountOwner: foreignOwner } },
    { ...log, consent: { ...consent, accountOwner: foreignOwner }, session: { ...log.session, accountOwner: foreignOwner } },
    log,
  ]) {
    const h = fixture()
    h.setPrepareExtensions(async () => ({ fields: { membership_trace: 'bound', dsh_session_log: candidate }, accept: async () => {} }))
    h.setProviderTransport((_input, init) => originalFetch(`http://127.0.0.1:${String(port)}/anthropic/v1/messages`, init))
    await collect(h.createAdapter().stream(request({
      tools: [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object' } }],
    })))
  }
  assert.equal(received.length, 5)
  for (const [index, body] of received.entries()) {
    assert.equal(Object.hasOwn(body, 'dsh_session_log'), index === 4)
    assert.equal(body.membership_trace, 'bound')
    assert.equal(body.stream, true)
    assert.deepEqual(body.messages, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }])
    assert.deepEqual(body.tools, [{ name: 'lookup', description: 'Lookup', input_schema: { type: 'object' } }])
  }
})

test('extension serialization fallback dispatches the base payload and does not accept omitted fields', async () => {
  const h = fixture()
  let accepted = 0
  let omitted = 0
  const adapter = createMembershipDeepSeekAdapter({
    options: () => resolveAdapterOptions({}),
    resolveAuth: async () => { throw new Error('NATIVE_AUTH_MUST_NOT_RUN') },
    resolveUserId: () => 'local-anonymous-id' as AnonymousUserId,
    prepareExtensions: async () => ({
      fields: { unserializable: 1n } as never,
      accept: async () => { accepted++ },
    }),
    onExtensionsOmitted: () => { omitted++ },
  }, { client: h.client, providerFetch: async (input, init) => {
    const payload = JSON.parse(String(init?.body)) as Record<string, unknown>
    assert.equal(Object.hasOwn(payload, 'unserializable'), false)
    h.providerCalls.push({ url: String(input), init: init ?? {}, payload })
    return providerResponse()
  } })
  await collect(adapter.stream(request()))
  assert.equal(h.providerCalls.length, 1)
  assert.equal(omitted, 1)
  assert.equal(accepted, 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
})

test('direct attachment input fails before membership or provider work', async () => {
  const h = fixture()
  const adapter = h.createAdapter()
  const withFile = request({
    messages: [{
      role: 'user',
      content: [{
        type: 'file',
        attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), name: 'note.txt', bytes: 4 },
      }],
    }] as GenerateOptions['messages'],
  })
  await assert.rejects(collect(adapter.stream(withFile)), code('MEMBERSHIP_DIRECT_RAW_FILE_UNSUPPORTED'))
  assert.equal(h.platformCalls.length, 0)
  assert.equal(h.providerCalls.length, 0)
})

test('incomplete provider usage after HTTP success retains UNKNOWN and cannot release the hold', async () => {
  const h = fixture()
  h.setProviderReply(() => providerResponse(responseEvents({ omitInput: true })))
  await assert.rejects(collect(h.createAdapter().stream(request())), { code: 'MALFORMED_RESPONSE' })
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
  assert.equal(h.outbox.events.length, 0)
})

test('initial zero output without final usage retains UNKNOWN and emits no billing usage', async () => {
  const h = fixture()
  const values = responseEvents().map((event) => {
    const value = event as { type: string; usage?: unknown }
    return value.type === 'message_delta' ? { ...value, usage: {} } : value
  })
  h.setProviderReply(() => providerResponse(values))
  await assert.rejects(collect(h.createAdapter().stream(request())), { code: 'MALFORMED_RESPONSE' })
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal(count(h, '/v1/billing/usage-events'), 0)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
  assert.equal(h.outbox.events.length, 0)
  const evidence = [...h.states.values()][0]?.messagesUsageEvidence
  assert.deepEqual(evidence?.map(item => item.source), ['message_start', 'message_delta', 'message_stop'])
  assert.equal(evidence?.[0]?.counters.output_tokens?.value, 0)
  assert.deepEqual(evidence?.[1]?.counters.output_tokens, { present: false })
})

test('nonzero cache creation preserves raw counters and marks the possible send UNKNOWN', async () => {
  const h = fixture()
  h.setProviderReply(() => providerResponse(responseEvents({ cacheWrite: 4 })))
  let failure: unknown
  try {
    await collect(h.createAdapter().stream(request()))
  } catch (error) {
    failure = error
  }
  assert.ok(failure instanceof MembershipApiError)
  assert.equal(failure.code, 'USAGE_EVIDENCE_UNSUPPORTED')
  assert.deepEqual((failure.details as { usage: unknown }).usage, {
    inputTokens: 7,
    outputTokens: 3,
    cacheReadTokens: 2,
    cacheWriteTokens: 4,
    totalTokens: 16,
  })
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
  assert.equal(h.outbox.events.length, 0)
  assert.equal([...h.states.values()][0]?.messagesUsageEvidence?.[0]?.counters.cache_creation_input_tokens?.value, 4)
})

test('abort after key issuance cancels once before sending and never reaches the provider', async () => {
  const h = fixture()
  const controller = new AbortController()
  h.setAfterKey(() => { controller.abort() })
  await assert.rejects(collect(h.createAdapter().stream(request({ signal: controller.signal }))), (error: unknown) => {
    return error instanceof Error && 'code' in error && error.code === 'ABORTED'
  })
  assert.equal(count(h, '/cancel'), 1)
  assert.equal(count(h, '/sending'), 0)
  assert.equal(h.providerCalls.length, 0)
})

test('provider failure after sending marks UNKNOWN without cancellation or reauthorization', async () => {
  const h = fixture()
  h.setProviderReply(() => { throw new Error('SYNTHETIC_PROVIDER_FAILURE') })
  await assert.rejects(collect(h.createAdapter().stream(request())), (error: unknown) => {
    assert.ok(error instanceof MembershipApiError)
    assert.equal(error.code, 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED')
    assert.equal(error.message, 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED')
    return true
  })
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/sending'), 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
})

test('a model fetch that rejects before headers reports only its cause codes in the attempt facts', async () => {
  const facts: Record<string, unknown>[] = []
  const h = fixture({ facts })
  h.setProviderTransport(async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 203.0.113.7:443'), {
      code: 'ECONNREFUSED', cause: Object.assign(new Error('inner'), { code: 'not a code' }) }) })
  })
  await assert.rejects(collect(h.createAdapter().stream(request())), (error: unknown) => {
    assert.ok(error instanceof MembershipApiError)
    assert.equal(error.message, 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED')
    assert.equal(Object.getOwnPropertyDescriptor(error, 'cause'), undefined)
    return true
  })
  assert.equal(facts.length, 1)
  assert.deepEqual(facts[0]?.transportCauseCodes, ['ECONNREFUSED'])
  assert.equal(facts[0]?.providerContacted, true)
  assert.equal(facts[0]?.responseStatus, undefined)
  assert.equal(facts[0]?.usageObserved, false)
  assert.equal(facts[0]?.code, 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED')
  assert.equal(JSON.stringify(facts[0]).includes('203.0.113.7'), false)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal(count(h, '/cancel'), 0)
})

test('a model fetch that rejects without a coded cause reports no cause codes', async () => {
  const facts: Record<string, unknown>[] = []
  const h = fixture({ facts })
  h.setProviderTransport(async () => { throw new Error('SYNTHETIC_PROVIDER_FAILURE') })
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_PROVIDER_TRANSPORT_FAILED'))
  assert.deepEqual(facts[0]?.transportCauseCodes, [])
})

test('an answered model request reports no transport cause codes', async () => {
  const facts: Record<string, unknown>[] = []
  const h = fixture({ facts })
  await collect(h.createAdapter().stream(request()))
  assert.equal(facts.length, 1)
  assert.equal('transportCauseCodes' in facts[0]!, false)
})

test('owner change at provider dispatch suppresses late chunks but retains old request usage', async () => {
  const h = fixture()
  h.setAtProvider(h.switchOwner)
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_ACCOUNT_MISMATCH'))
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(h.outbox.events.length, 1)
  assert.equal(h.outbox.events[0]?.endpoint, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT)
  assert.equal([...h.states.values()][0]?.lifecycle, 'usage_received')
})

test('inline image authorizes its final Base64 payload without opening Files or native credentials', async () => {
  const h = fixture()
  const adapter = h.createAdapter(h.imageDependencies(Uint8Array.of(1, 2, 3)))
  const chunks = await collect(adapter.stream(imageRequest()))

  assert.equal(chunks.at(-1)?.type, 'finish')
  assert.equal(h.providerCalls.length, 1)
  assert.match(JSON.stringify(h.providerCalls[0]?.payload), /"type":"base64"/u)
  assert.match(JSON.stringify(h.providerCalls[0]?.payload), /"data":"AQID"/u)
  assert.equal(new Headers(h.providerCalls[0]?.init.headers).get('x-deepseek-harness-user-id'), providerUserId)
  assert.deepEqual(h.nativeReads(), { auth: 0, user: 0, files: 0 })
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/sending'), 1)
  assert.equal(count(h, '/v1/billing/usage-events'), 1)
})

test('different inline image bytes bind different full-payload request digests', async () => {
  const digests: string[] = []
  for (const data of [Uint8Array.of(1, 2, 3), Uint8Array.of(3, 2, 1)]) {
    const h = fixture()
    await collect(h.createAdapter(h.imageDependencies(data)).stream(imageRequest()))
    const authorization = h.platformCalls.find(call => call.path === '/v1/billing/authorizations')
    assert.equal(typeof authorization?.body?.requestDigest, 'string')
    digests.push(authorization?.body?.requestDigest as string)
  }
  assert.notEqual(digests[0], digests[1])
})

test('inline image owner change suppresses late chunks but settles the original usage', async () => {
  const h = fixture()
  h.setAtProvider(h.switchOwner)
  await assert.rejects(
    collect(h.createAdapter(h.imageDependencies(Uint8Array.of(1, 2, 3))).stream(imageRequest())),
    code('MEMBERSHIP_ACCOUNT_MISMATCH'),
  )
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(h.outbox.events.length, 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'usage_received')
  assert.deepEqual(h.nativeReads(), { auth: 0, user: 0, files: 0 })
})

for (const [status, expected] of [[400, 'INVALID_REQUEST'], [401, 'PROVIDER_AUTH'], [402, 'PROVIDER_QUOTA'], [429, 'RATE_LIMIT'], [500, 'SERVER']] as const) {
  test(`inline image provider ${status} failure is never replayed`, async () => {
    const h = fixture()
    h.setProviderReply(() => Response.json({ error: { message: 'private upstream details' } }, { status, headers: { 'retry-after': '3' } }))
    await assert.rejects(
      collect(h.createAdapter(h.imageDependencies(Uint8Array.of(1, 2, 3))).stream(imageRequest())),
      (error: unknown) => {
        assert.ok(error instanceof LlmError)
        assert.equal(error.failure.code, expected)
        assert.equal(error.failure.status, status)
        assert.equal(error.failure.providerRetryAfterMs, 3000)
        assert.doesNotMatch(error.message, /private upstream details/u)
        assert.equal(error.cause, undefined)
        return true
      },
    )
    assert.equal(h.providerCalls.length, 1)
    assert.equal(count(h, '/v1/billing/authorizations'), 1)
    assert.equal(count(h, '/v1/harness/key'), 1)
    assert.equal(count(h, '/sending'), 1)
    assert.equal(count(h, '/cancel'), 0)
    assert.equal(count(h, '/unknown'), 1)
    assert.deepEqual(h.nativeReads(), { auth: 0, user: 0, files: 0 })
  })
}

test('outbox failure preserves the request and raw usage without cancel or replacement authorization', async () => {
  const h = fixture()
  h.outbox.failEnqueue = true
  let failure: unknown
  try {
    await collect(h.createAdapter().stream(request()))
  } catch (error) {
    failure = error
  }
  assert.ok(failure instanceof MembershipApiError)
  assert.equal(failure.code, 'MEMBERSHIP_USAGE_PERSISTENCE_FAILED')
  const details = failure.details as { requestId: string; usage: unknown }
  assert.equal(details.requestId, [...h.states.keys()][0])
  assert.deepEqual(details.usage, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 0, totalTokens: 12 })
  assert.equal([...h.states.values()][0]?.lifecycle, 'sending')
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/v1/harness/key'), 1)
})

test('request-state failure after enqueue keeps the original outbox event', async () => {
  const h = fixture()
  h.setFailUsageSave()
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_USAGE_PERSISTENCE_FAILED'))
  assert.equal(h.outbox.events.length, 1)
  assert.equal(h.outbox.events[0]?.requestId, [...h.states.keys()][0])
  assert.equal([...h.states.values()][0]?.lifecycle, 'sending')
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
})

test('extension acceptance failure after provider success remains a possible send', async () => {
  const h = fixture()
  h.setPrepareExtensions(async () => ({
    fields: { membership_trace: 'bound' },
    accept: async () => { throw new Error('ACCEPT_FAILED') },
  }))
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_DIRECT_STREAM_FAILED'))
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
})

test('prepared calls bind one owner generation and dispatch at most once', async () => {
  const h = fixture()
  const prepared = await h.createAdapter().prepareCall('deepseek-official', 'deepseek-flash')
  assert.deepEqual(prepared.model.inputModalities, ['text', 'image'])
  h.cycleOwner()
  await assert.rejects(collect(prepared.stream(request())), code('MEMBERSHIP_ACCOUNT_MISMATCH'))
  assert.equal(h.platformCalls.length, 0)
  assert.equal(h.providerCalls.length, 0)
})


test('missing cache counters retain original provider presence and remain UNKNOWN without settlement', async () => {
  for (const omitted of [{ omitCacheRead: true }, { omitCacheWrite: true }, { omitCacheRead: true, omitCacheWrite: true }]) {
    const h = fixture()
    h.setProviderReply(() => providerResponse(responseEvents(omitted)))
    await assert.rejects(collect(h.createAdapter().stream(request())), code('USAGE_EVIDENCE_INCOMPLETE'))
    const state = [...h.states.values()][0]!
    assert.equal(state.lifecycle, 'unknown')
    const counters = state.messagesUsageEvidence?.[0]?.counters
    assert.equal(counters?.cache_read_input_tokens?.present, !('omitCacheRead' in omitted))
    assert.equal(counters?.cache_creation_input_tokens?.present, !('omitCacheWrite' in omitted))
    assert.equal(count(h, '/unknown'), 1)
    assert.equal(count(h, '/cancel'), 0)
    assert.equal(count(h, '/usage-events'), 0)
    assert.equal(h.outbox.events.length, 0)
    assert.equal(h.providerCalls.length, 1)
  }
})


test('Host platform transport reaches account state and proxy capabilities without the unavailable direct network', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'huizuo-messages-direct-'))
  fixtureDirectories.push(directory)
  const home = join(directory, 'home'), workspace = join(directory, 'workspace')
  mkdirSync(home); mkdirSync(workspace)
  const paths: string[] = []
  const apiFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://membership.invalid')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-session')
    paths.push(url.pathname)
    return url.pathname === '/v1/harness/account-state' ? Response.json(account())
      : Response.json({ code: 'MEMBERSHIP_LOGIN_REQUIRED' }, { status: 401 })
  }
  // Extra fields are valid on an input variable before the implementation learns apiFetch.
  const options = { platformBaseUrl: 'https://membership.invalid', dshHome: home, workspaceRoot: workspace,
    apiFetch, getSession: () => ({ memberId: 'test-member', accessToken: 'fixture-session' }), getSessionGeneration: () => 0 }
  const host = createMembershipHost(options)
  assert.equal((await host.client.accountState()).access.canAuthorize, true)
  assert.equal((await host.proxySessionClient.accountState()).access.canAuthorize, true)
  await assert.rejects(host.proxyClient.createMessagesFetch()(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, {
    method: 'POST', body: JSON.stringify({ model: 'deepseek-v4-flash', max_tokens: 32, stream: true,
      messages: [{ role: 'user', content: 'fixture' }] }),
  }), code('MEMBERSHIP_LOGIN_REQUIRED'))
  assert.deepEqual(paths, ['/v1/harness/account-state', '/v1/harness/account-state', '/v1/harness/proxy/capabilities'])
})

test('the original account-state transport failure is visible in the request phases before provider dispatch', async () => {
  const phases: MembershipPhaseObservation[] = []
  const h = fixture({ accountFailure: new TypeError('fetch failed'), phases })
  await assert.rejects(collect(h.createAdapter().stream(request())))
  assert.deepEqual(phases.filter(event => event.phase === 'account_state').map(event => event.event), ['start', 'error'])
  assert.equal(h.providerCalls.length, 0)
  assert.equal(count(h, '/v1/billing/authorizations'), 0)
})
