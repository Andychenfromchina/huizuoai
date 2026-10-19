/** Host-only membership composition for the native DeepSeek Messages adapter. */

import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, normalize, relative } from 'node:path'
import {
  contentHasFile,
  LlmAdapter,
  LlmError,
  REQUEST_INPUT_BUDGET_EXCEEDED_CODE,
  type GenerateOptions,
  type ImageBlock,
  type PreparedAdapterCall,
  type ResolvedRetryPolicy,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import {
  DeepSeekAdapter,
  PUBLIC_BASE_URL,
  deepSeekImageRequestPricing,
  type DeepSeekAdapterOptions,
  type DeepSeekConnectionOptions,
  type DeepSeekMessagesFetchRequest,
} from '@deepseek-ai/dsh-llm-deepseek'
import {
  copyMembershipApiDiagnostic,
  createMembershipResolver,
  mapMessagesUsage,
  MembershipApiError,
  MembershipRequestBudgetError,
  MembershipClient,
  MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT,
  type MembershipAuxiliaryAutoReview,
  type MembershipAuxiliaryCompaction,
  type MembershipCall,
  type MembershipMainTurn,
  type MembershipNativeCallContext,
  type MembershipParentOneShotTool,
  type MembershipSession,
  type MembershipClientOptions,
  type MessagesUsage,
} from '@horizon/harness-membership'
import { FileMembershipStore } from '@horizon/harness-membership/file-store'

const noRetry: ResolvedRetryPolicy = Object.freeze({
  mode: 'normal',
  maxRetries: 0,
  retryableCodes: [],
  initialDelayMs: 0,
  maxDelayMs: 0,
  jitterRatio: 0,
})

const credentialHeaders = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-deepseek-harness-user-id',
])

/** Atomic Host identity and private-storage paths for one membership runtime. */
export interface MembershipMessagesHostOptions {
  platformBaseUrl: string
  dshHome: string
  workspaceRoot: string
  getSession: () => MembershipSession | undefined
  getSessionGeneration: () => number
  /** Explicit trusted deployment mapping; absent keeps Messages dispatch disabled. */
  messagesAttributionContractVersion?: string
  billingPolicyVersion?: MembershipClientOptions['billingPolicyVersion']
  onBillingStateChanged?: MembershipClientOptions['onBillingStateChanged']
}

/** Host-owned request attribution that the provider-neutral request cannot prove. */
export interface MembershipMessagesCallbacks {
  getMainTurn?: () => MembershipMainTurn | undefined
  getAuxiliaryCompaction?: () => MembershipAuxiliaryCompaction | undefined
  getAuxiliaryAutoReview?: () => MembershipAuxiliaryAutoReview | undefined
  getParentOneShotTool?: () => MembershipParentOneShotTool | undefined
}

/** Trusted composition inputs for the membership Messages route. */
export interface MembershipMessagesBinding extends MembershipMessagesCallbacks {
  client: MembershipClient
  /** Private Host capability shared by both controlled provider exits. */
  providerAdmission?: {
    reserve(context: MembershipNativeCallContext, signal?: AbortSignal): Promise<() => void>
  }
  /** Injectable final provider transport; omission uses the process fetch implementation. */
  providerFetch?: typeof globalThis.fetch
}

function contains(root: string, target: string): boolean {
  const path = relative(root, target)
  return path === '' || (path !== '..' && !path.startsWith('../') && !isAbsolute(path))
}

/**
 * Construct one Messages membership SDK/store owner for a trusted Host.
 * @param options - absolute Host paths and one atomic identity producer.
 * @returns the SDK client and its private recovery directory.
 */
export function createMembershipHost(options: MembershipMessagesHostOptions) {
  if (typeof options.getSession !== 'function' || typeof options.getSessionGeneration !== 'function') {
    throw new Error('MEMBERSHIP_SESSION_PRODUCER_NOT_WIRED')
  }
  for (const path of [options.dshHome, options.workspaceRoot]) {
    if (!isAbsolute(path) || normalize(path) !== path || path === '/') {
      throw new Error('MEMBERSHIP_HOST_PATH_INVALID')
    }
  }
  const home = realpathSync(options.dshHome)
  const workspace = realpathSync(options.workspaceRoot)
  if (contains(workspace, home) || contains(workspace, join(home, 'baishang-ai', 'horizon-membership'))) {
    throw new Error('MEMBERSHIP_STORE_IN_WORKSPACE')
  }
  let directory = home
  for (const part of ['baishang-ai', 'horizon-membership']) {
    directory = join(directory, part)
    try {
      mkdirSync(directory, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const stat = lstatSync(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0
      || (process.getuid !== undefined && stat.uid !== process.getuid())) {
      throw new Error('MEMBERSHIP_STORE_NOT_PRIVATE')
    }
  }
  if (contains(workspace, directory)) throw new Error('MEMBERSHIP_STORE_IN_WORKSPACE')
  const store = new FileMembershipStore(directory)
  const client = new MembershipClient({
    platformBaseUrl: options.platformBaseUrl,
    callMode: 'direct_key',
    directKeyProtocol: 'messages',
    ...options.messagesAttributionContractVersion === undefined ? {} : { messagesAttributionContractVersion: options.messagesAttributionContractVersion },
    ...options.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: options.billingPolicyVersion },
    ...options.onBillingStateChanged === undefined ? {} : { onBillingStateChanged: options.onBillingStateChanged },
    getSession: options.getSession,
    getSessionGeneration: options.getSessionGeneration,
    getAccessToken: () => options.getSession()?.accessToken,
    requestStore: store.requestStore,
    usageOutbox: store.usageOutbox,
  })
  return { client, directory, oneQuestionAllowance: store.oneQuestionAllowance }
}

function nativeContext(options: GenerateOptions, callbacks: MembershipMessagesCallbacks): MembershipNativeCallContext {
  const mainTurn = callbacks.getMainTurn?.()
  const auxiliaryCompaction = callbacks.getAuxiliaryCompaction?.()
  const auxiliaryAutoReview = callbacks.getAuxiliaryAutoReview?.()
  const parentOneShotTool = callbacks.getParentOneShotTool?.()
  return Object.freeze({
    ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
    ...options.purpose === undefined ? {} : { purpose: options.purpose },
    ...mainTurn === undefined ? {} : { mainTurn },
    ...auxiliaryCompaction === undefined ? {} : { auxiliaryCompaction },
    ...auxiliaryAutoReview === undefined ? {} : { auxiliaryAutoReview },
    ...parentOneShotTool === undefined ? {} : { parentOneShotTool },
  })
}

function assertNoRawFiles(options: GenerateOptions): void {
  if (options.messages.some(message => contentHasFile(message.content))) {
    throw new MembershipApiError('MEMBERSHIP_DIRECT_RAW_FILE_UNSUPPORTED', 400)
  }
}

function retainedImages(options: GenerateOptions): ImageBlock[] {
  return options.messages.flatMap(message => message.content.filter(
    (block): block is ImageBlock => block.type === 'image' && block.offloaded !== true,
  ))
}

function asPayload(payload: string, request: DeepSeekMessagesFetchRequest): Readonly<Record<string, unknown>> {
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch {
    throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400)
  }
  const body = value as Record<string, unknown>
  if (body.model !== request.options.model || body.stream !== true
    || !Number.isSafeInteger(body.max_tokens) || (body.max_tokens as number) < 1
    || !Array.isArray(body.messages) || body.messages.length === 0) {
    throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400)
  }
  if (['files', 'attachments'].some(field => Object.hasOwn(body, field))) {
    throw new MembershipApiError('MEMBERSHIP_DIRECT_RAW_FILE_UNSUPPORTED', 400)
  }
  return Object.freeze(body)
}

function copiedHeaders(values: Readonly<Record<string, string>>): Headers {
  const headers = new Headers(values)
  for (const name of credentialHeaders) {
    if (headers.has(name)) throw new MembershipApiError('MEMBERSHIP_PROVIDER_HEADER_INVALID', 400)
  }
  return headers
}

function findMembershipError(error: unknown): MembershipApiError | undefined {
  let current = error
  for (let depth = 0; depth < 5; depth++) {
    if (current instanceof MembershipApiError) return current
    if (!(current instanceof Error)) return undefined
    try {
      const descriptor = Object.getOwnPropertyDescriptor(current, 'cause')
      if (descriptor === undefined || !('value' in descriptor)) return undefined
      current = descriptor.value
    } catch {
      return undefined
    }
  }
  return undefined
}

function sanitized(error: unknown): Error {
  const membership = findMembershipError(error)
  if (membership instanceof MembershipRequestBudgetError) {
    return new LlmError('REQUEST_TOO_LARGE', REQUEST_INPUT_BUDGET_EXCEEDED_CODE)
  }
  if (membership !== undefined) {
    return copyMembershipApiDiagnostic(new MembershipApiError(membership.code, membership.status, membership.details), membership)
  }
  if (error instanceof LlmError && error.code === 'ABORTED') {
    return new LlmError('Membership DeepSeek Messages request aborted', 'ABORTED')
  }
  if (error instanceof LlmError && error.code === 'TIMEOUT') {
    return new LlmError('Membership DeepSeek Messages request timed out', 'TIMEOUT')
  }
  return new MembershipApiError('MEMBERSHIP_DIRECT_STREAM_FAILED', 502)
}

function usageError(error: unknown, call: MembershipCall, usage: TokenUsage): MembershipApiError {
  const diagnosticSource = findMembershipError(error) ?? error
  if (error instanceof MembershipApiError) {
    return copyMembershipApiDiagnostic(new MembershipApiError(error.code, error.status, {
      requestId: call.requestId,
      authorizationId: call.authorizationId,
      idempotencyKey: call.idempotencyKey,
      usage: structuredClone(usage),
    }), diagnosticSource)
  }
  return copyMembershipApiDiagnostic(new MembershipApiError('MEMBERSHIP_USAGE_PERSISTENCE_FAILED', 500, {
    requestId: call.requestId,
    authorizationId: call.authorizationId,
    idempotencyKey: call.idempotencyKey,
    usage: structuredClone(usage),
  }), diagnosticSource)
}

/** Membership lifecycle decorator around the native Messages adapter. */
class MembershipMessagesAdapter<C extends DeepSeekConnectionOptions> extends LlmAdapter {
  private readonly metadata: DeepSeekAdapter<C>

  constructor(
    private readonly native: DeepSeekAdapterOptions<C>,
    private readonly binding: MembershipMessagesBinding,
  ) {
    super()
    if (native.messagesFetch !== undefined) throw new Error('MEMBERSHIP_NATIVE_TRANSPORT_CONFLICT')
    if (binding.client.directKeyEndpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT) {
      throw new Error('MEMBERSHIP_MESSAGES_CLIENT_REQUIRED')
    }
    this.metadata = new DeepSeekAdapter({ ...native, imageTransport: 'inline-only' })
  }

  override providerInfo(provider: string) { return this.metadata.providerInfo(provider) }
  override providerRetryPolicy() { return noRetry }
  override imageRequestPricing(provider: string, model: string) { return this.metadata.imageRequestPricing(provider, model) }
  override listModels(provider: string) { return this.metadata.listModels(provider) }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal) {
    return this.metadata.resolveModel(provider, model, signal)
  }

  private bind() {
    const { client } = this.binding
    const session = client.resolveDirectSession()
    const connection: C = {
      ...this.native.options(),
      baseURL: PUBLIC_BASE_URL,
      retryPolicy: noRetry,
    }
    const resolve = createMembershipResolver(client)
    const providerFetch = this.binding.providerFetch ?? globalThis.fetch
    let call: MembershipCall | undefined
    let dispatched = false
    let usageObserved = false
    let usageDurable = false
    let settlementAttempted = false
    let rawUsage: MessagesUsage = {}
    let rawUsageObserved = false
    let rawUsageConflict = false
    let assertProviderCurrent: (() => void) | undefined
    const check = (signal?: AbortSignal) => {
      client.assertDirectSession(session, signal)
      assertProviderCurrent?.()
    }
    const adapter = new DeepSeekAdapter({
      ...this.native,
      options: () => connection,
      resolveAuth: async () => { throw new Error('MEMBERSHIP_PROVIDER_AUTH_BYPASS') },
      onMessagesUsageEvidence: async event => {
        if (call === undefined) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
        await call.recordMessagesUsageEvidence(event)
        if (event.usagePresent && event.usage !== null && typeof event.usage === 'object' && !Array.isArray(event.usage)) {
          // Evidence has already passed the SDK's bounded plain-JSON validator.
          const merged = { ...rawUsage, ...structuredClone(event.usage) }
          const completeInputTotals = [rawUsage.input_tokens, rawUsage.cache_read_input_tokens,
            merged.input_tokens, merged.cache_read_input_tokens].every(value =>
            typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000)
          // Complete miss/hit buckets may be reclassified without reducing their total.
          if (completeInputTotals && merged.input_tokens! + merged.cache_read_input_tokens!
            < rawUsage.input_tokens! + rawUsage.cache_read_input_tokens!) rawUsageConflict = true
          for (const field of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'reasoning_tokens'] as const) {
            if (!Object.hasOwn(event.usage, field)) continue
            const next = (event.usage as Record<string, unknown>)[field], prior = rawUsage[field]
            const compareInputTotal = completeInputTotals && (field === 'input_tokens' || field === 'cache_read_input_tokens')
            if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < 0 || next > 1_000_000_000
              || prior !== undefined && next < prior && !compareInputTotal) rawUsageConflict = true
          }
          rawUsage = merged
          rawUsageObserved = true
        }
      },
      requireCompleteUsage: true,
      imageTransport: 'inline-only',
      prepareExtensions: async request => {
        check(request.signal)
        const prepared = await this.native.prepareExtensions(request)
        check(request.signal)
        return prepared
      },
      messagesFetch: async request => {
        if (dispatched) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
        dispatched = true
        check(request.signal)
        const context = nativeContext(request.options, this.binding)
        // Reserve durably before authorization/Key, including across new adapter binds.
        if (this.binding.providerAdmission !== undefined) {
          assertProviderCurrent = await this.binding.providerAdmission.reserve(context, request.signal)
          check(request.signal)
        }
        if (request.endpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT
          || request.connection.baseURL !== PUBLIC_BASE_URL) {
          throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400)
        }
        const body = asPayload(request.payload, request)
        const images = retainedImages(request.options)
        const prices = deepSeekImageRequestPricing(request.connection, request.options.model).priceImages(images)
        if (prices.length !== images.length) throw new MembershipApiError('IMAGE_USAGE_ESTIMATE_REQUIRED', 422)
        const trustedImageEstimate = {
          occurrences: images.length,
          visualTokens: prices.reduce((total, price) => total + price.visualTokens, 0),
        }
        call = await resolve(
          { maxTokens: body.max_tokens as number, baseURL: request.connection.baseURL },
          {
            model: body.model as string,
            maxTokens: body.max_tokens as number,
            messages: body.messages as unknown[],
            ...Array.isArray(body.tools) ? { tools: body.tools } : {},
          },
          { signal: request.signal, session, nativeContext: context, finalPayload: body, trustedImageEstimate },
        )
        check(request.signal)
        const requestPayload = call.requestPayload
        if (requestPayload === undefined) throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED', 412)
        const headers = copiedHeaders(request.headers)
        headers.set('x-api-key', call.apiKey)
        headers.set('x-deepseek-harness-user-id', call.userId)
        call.apiKey = ''
        await call.markSending()
        check(request.signal)
        try {
          return await providerFetch(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, {
            method: 'POST',
            body: requestPayload,
            headers,
            signal: request.signal,
            credentials: 'omit',
            redirect: 'error',
          })
        } catch {
          throw new MembershipApiError('MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', 502)
        }
      },
    })

    const wrap = async function* (source: AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
      let stale: unknown
      try {
        for await (const chunk of source) {
          try { check() } catch (error) { stale ??= error }
          if (chunk.type === 'usage') {
            usageObserved = true
            if (call === undefined) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
            const raw = structuredClone(chunk.usage)
            try {
              if (rawUsageConflict || rawUsage.reasoning_tokens !== undefined
                && (raw.outputTokens === undefined || rawUsage.reasoning_tokens > raw.outputTokens)) {
                throw new MembershipApiError('USAGE_EVIDENCE_CONFLICT', 422)
              }
              const mapped = mapMessagesUsage(raw)
              settlementAttempted = true
              await call.settleUsage(mapped)
              usageDurable = true
            } catch (error) {
              throw usageError(error, call, raw)
            }
          }
          if (chunk.type === 'finish' && !usageDurable) {
            throw new MembershipApiError('USAGE_EVIDENCE_INCOMPLETE', 422)
          }
          try { check() } catch (error) { stale ??= error }
          if (stale === undefined) yield chunk
        }
        if (stale !== undefined) throw stale
      } catch (error) {
        if (call !== undefined && !usageDurable && !settlementAttempted && rawUsageObserved) {
          try {
            await call.settleUsage({}, { rawMessagesUsage: rawUsage })
            usageDurable = true
          } catch { /* Original failure and durable raw observations remain authoritative. */ }
        }
        throw sanitized(error)
      } finally {
        const current = call
        if (current !== undefined && !usageDurable) {
          if (!usageObserved) {
            try { await current.cancel() } catch { /* Sending or stale calls retain their hold. */ }
          }
          try { await current.markUnknown() } catch { /* Preserve the original request failure. */ }
        }
        if (current !== undefined) current.apiKey = ''
        call = undefined
      }
    }
    return { adapter, wrap, assertCurrent: check }
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const bound = this.bind()
    const prepared = await bound.adapter.prepareCall(provider, model, signal)
    bound.assertCurrent(signal)
    let used = false
    return {
      model: prepared.model,
      stream: options => {
        if (used) throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409)
        used = true
        assertNoRawFiles(options)
        return bound.wrap(prepared.stream(options))
      },
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    assertNoRawFiles(options)
    const bound = this.bind()
    yield* bound.wrap(bound.adapter.stream(options))
  }
}

/**
 * Compose membership lifecycle handling around the native Messages adapter.
 * @param native - unchanged native serializer, translator, tool and extension dependencies.
 * @param binding - Host-owned membership client, attribution callbacks and optional provider fetch.
 * @returns an inline-image adapter with one authorization and one final Messages POST per stream.
 */
export function createMembershipDeepSeekAdapter<C extends DeepSeekConnectionOptions>(
  native: DeepSeekAdapterOptions<C>,
  binding: MembershipMessagesBinding,
): LlmAdapter {
  return new MembershipMessagesAdapter(native, binding)
}
