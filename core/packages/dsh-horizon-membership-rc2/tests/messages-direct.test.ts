import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import type { GenerateOptions, ImageBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import { resolveAdapterOptions, type DeepSeekAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import {
  MembershipApiError,
  MembershipClient,
  MEMBERSHIP_MESSAGES_ATTRIBUTION_CONTRACT,
  MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT,
  type MembershipRequestState,
  type UsageEventPayload,
  type UsageOutbox,
} from '@horizon/harness-membership'
import { createMembershipDeepSeekAdapter } from '../src/index.ts'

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
  attachmentId: `sha256:${'a'.repeat(64)}` as ImageBlock['attachment']['attachmentId'],
  mediaType: 'image/png',
  bytes: 3,
  width: 1,
  height: 1,
}

function imageRequest(): GenerateOptions {
  return request({ messages: [{ role: 'user', content: [{ type: 'image', attachment: imageRef }] }] })
}

function imageDependencies(data: Uint8Array, onFiles: () => void): Partial<DeepSeekAdapterOptions> {
  const version = {
    attachment: imageRef,
    variantId: `sha256:${'b'.repeat(64)}`,
    mediaType: 'image/png',
    bytes: data.byteLength,
    data,
    width: 1,
    height: 1,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: false,
  }
  const attachments = {
    readImageRequest: async () => version,
  } as unknown as NonNullable<ReturnType<NonNullable<DeepSeekAdapterOptions['resolveAttachments']>>>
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
  return events.map(event => {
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

class FakeOutbox implements UsageOutbox {
  readonly events: UsageEventPayload[] = []
  failEnqueue = false

  async enqueue(event: UsageEventPayload) {
    if (this.failEnqueue) throw new Error('OUTBOX_WRITE_FAILED')
    if (!this.events.some(item => item.idempotencyKey === event.idempotencyKey)) {
      this.events.push(structuredClone(event))
    }
  }

  async list() { return structuredClone(this.events) }

  async remove(idempotencyKey: string) {
    const index = this.events.findIndex(event => event.idempotencyKey === idempotencyKey)
    if (index >= 0) this.events.splice(index, 1)
  }

  async deadLetter() {}
}

function fixture() {
  const memberId = 'test-member'
  const states = new Map<string, MembershipRequestState>()
  const outbox = new FakeOutbox()
  const platformCalls: PlatformCall[] = []
  const providerCalls: Array<{ url: string; init: RequestInit; payload: Record<string, unknown> }> = []
  const timeline: string[] = []
  let owner = { memberId, accessToken: randomUUID() }
  let generation = 1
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
  const store = {
    load: async (id: string) => structuredClone(states.get(id) ?? null),
    list: async () => structuredClone([...states.values()]),
    save: async (state: MembershipRequestState) => {
      if (failUsageSave && state.lifecycle === 'usage_received') throw new Error('REQUEST_STATE_WRITE_FAILED')
      states.set(state.requestId, structuredClone(state))
    },
    remove: async (id: string) => { states.delete(id) },
  }
  const platformFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://membership.invalid')
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${owner.accessToken}`)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    platformCalls.push({ path: url.pathname, body })
    timeline.push(`platform:${url.pathname.split('/').at(-1)}`)
    let response: Response
    if (url.pathname === '/v1/me') {
      response = Response.json({ ...account(), user: { id: memberId, phone: '13800000000', role: 'member', status: 'active' }, session: { mode: 'member', credential: 'bearer', expiresAt: '2099-01-01T00:00:00.000Z' }, wallet: { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false } })
    } else if (url.pathname === '/v1/harness/account-state') {
      response = Response.json(account())
    } else if (url.pathname === '/v1/billing/authorizations') {
      response = Response.json({
        status: 'authorized',
        authorizationId,
        expiresAt: '2099-01-01T00:00:00.000Z',
        pricingVersion: 'messages-test-v1',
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
  const providerFetch: typeof globalThis.fetch = async (input, init = {}) => {
    atProvider()
    const payload = JSON.parse(String(init.body)) as Record<string, unknown>
    providerCalls.push({ url: String(input), init, payload })
    timeline.push('provider:post')
    return providerReply()
  }
  const createAdapter = (overrides: Partial<DeepSeekAdapterOptions> = {}) => {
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
      providerFetch,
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
    setAfterKey: (value: () => void) => { afterKey = value },
    setAtProvider: (value: () => void) => { atProvider = value },
    setProviderReply: (value: () => Response) => { providerReply = value },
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
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_DIRECT_STREAM_FAILED'))
  assert.equal(h.providerCalls.length, 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
  assert.equal(h.outbox.events.length, 0)
})

test('initial zero output without final usage retains UNKNOWN and emits no billing usage', async () => {
  const h = fixture()
  const values = responseEvents().map(event => {
    const value = event as { type: string; usage?: unknown }
    return value.type === 'message_delta' ? { ...value, usage: {} } : value
  })
  h.setProviderReply(() => providerResponse(values))
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_DIRECT_STREAM_FAILED'))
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
  await assert.rejects(collect(h.createAdapter().stream(request())), code('MEMBERSHIP_PROVIDER_TRANSPORT_FAILED'))
  assert.equal(count(h, '/v1/billing/authorizations'), 1)
  assert.equal(count(h, '/sending'), 1)
  assert.equal(count(h, '/cancel'), 0)
  assert.equal(count(h, '/unknown'), 1)
  assert.equal([...h.states.values()][0]?.lifecycle, 'unknown')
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

for (const status of [400, 500]) {
  test(`inline image provider ${status} failure is never replayed`, async () => {
    const h = fixture()
    h.setProviderReply(() => Response.json({ error: { message: 'unsupported image' } }, { status }))
    await assert.rejects(
      collect(h.createAdapter(h.imageDependencies(Uint8Array.of(1, 2, 3))).stream(imageRequest())),
      code('MEMBERSHIP_DIRECT_STREAM_FAILED'),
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
