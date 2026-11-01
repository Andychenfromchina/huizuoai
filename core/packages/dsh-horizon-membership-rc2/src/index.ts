/** Host-only membership composition for the native DeepSeek Messages adapter. */

import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, normalize, relative } from 'node:path'
import {
  beginRequestTransport,
  recordMembershipPhase,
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
  getMembershipApiDiagnostic,
  beginMembershipPhase,
  copyMembershipApiDiagnostic,
  copyMembershipPhaseDiagnostic,
  getMembershipPhaseDiagnostic,
  observeMembershipPhase,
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
  type MembershipPhaseObservation,
  type MembershipPhaseObserver,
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
  /** Trusted Host recovery selection; the original request context remains immutable. */
  getRecoveryRequest?: (options: GenerateOptions, currentContext: MembershipNativeCallContext) => {
    requestId: string
    nativeContext: MembershipNativeCallContext
    parentTaskId?: string
  } | undefined
  /** Safe SDK observations associated with the currently executing native attempt. */
  onMembershipPhase?: (event: MembershipPhaseObservation, options: GenerateOptions,
    currentContext: MembershipNativeCallContext) => void | Promise<void>
  /** R69 UR-14 (option a): the step's request identity, minted by the Host before its first billing call. */
  getRequestIdentity?: (options: GenerateOptions, currentContext: MembershipNativeCallContext) => {
    requestId: string
    authorizationIdempotencyKey: string
    usageIdempotencyKey: string
  } | undefined
  /** R69 UR-14: what one attempt reached, handed to the Host (main-turn) before the call is closed. */
  onAttemptFacts?: (facts: Readonly<MembershipAttemptFacts>) => void
}

/** R69 UR-14: the facts of one native attempt, for the Host's check-the-original decision. Unknown stays unset. */
export interface MembershipAttemptFacts {
  sendingMarked: boolean
  providerContacted: boolean
  responseStatus: number | undefined
  usageObserved: boolean
  billing: ReturnType<typeof getMembershipApiDiagnostic>
  code: string | undefined
  requestId?: string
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

function sanitizedError(error: unknown): Error {
  if (error instanceof LlmError && error.code === 'ABORTED') {
    return new LlmError('Membership DeepSeek Messages request aborted', 'ABORTED')
  }
  if (error instanceof LlmError && error.code === 'TIMEOUT') {
    return new LlmError('Membership DeepSeek Messages request timed out', 'TIMEOUT')
  }
  const membership = findMembershipError(error)
  if (membership instanceof MembershipRequestBudgetError) {
    return new LlmError('REQUEST_TOO_LARGE', REQUEST_INPUT_BUDGET_EXCEEDED_CODE)
  }
  if (membership?.code === 'MEMBERSHIP_PROVIDER_TRANSPORT_FAILED') {
    return new LlmError('Membership DeepSeek Messages request failed', 'TRANSPORT')
  }
  if (membership !== undefined) {
    return copyMembershipApiDiagnostic(new MembershipApiError(membership.code, membership.status, membership.details), membership)
  }
  if (error instanceof LlmError && error.code === 'CONTEXT_WINDOW_EXCEEDED') {
    // Retain the diagnosis without triggering compaction's independent retry.
    return new LlmError('Membership DeepSeek Messages context window exceeded', 'INVALID_REQUEST')
  }
  // Other recovery-triggering codes stay excluded: compaction can retry outside noRetry.
  if (error instanceof LlmError && error.failure.code === error.code
    && (['AUTH', 'QUOTA', 'RATE_LIMIT', 'INVALID_REQUEST', 'SERVER', 'MALFORMED_RESPONSE',
      'STREAM_CLOSED', 'EMPTY_RESPONSE', 'TRANSPORT', 'UNSUPPORTED_CONTENT', 'REQUEST_EXTENSION',
      'UNSUPPORTED_REASONING_EFFORT'].includes(error.code)
      || /^HTTP_[1-5][0-9]{2}$/u.test(error.code) && error.failure.status === Number(error.code.slice(5)))) {
    const { status, providerRetryAfterMs } = error.failure
    return new LlmError('Membership DeepSeek Messages request failed', error.code, {
      ...status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {},
      // Match the membership SDK's existing seven-day retry-after evidence bound.
      ...providerRetryAfterMs !== undefined && Number.isFinite(providerRetryAfterMs)
        && providerRetryAfterMs > 0 && providerRetryAfterMs <= 604_800_000 ? { providerRetryAfterMs } : {},
    })
  }
  return new MembershipApiError('MEMBERSHIP_DIRECT_STREAM_FAILED', 502)
}

function sanitized(error: unknown): Error {
  const source = getMembershipPhaseDiagnostic(error) === undefined ? findMembershipError(error) ?? error : error
  return copyMembershipPhaseDiagnostic(sanitizedError(error), source)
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
    let onPhase: MembershipPhaseObserver | undefined
    let responseReceived = false
    let bodyPhase: ReturnType<typeof beginMembershipPhase> | undefined
    const responseStop = new AbortController()
    let responseClosed = false
    // R69 UR-14: what this attempt reached, for the main-turn's automatic retry (check-the-original).
    const attemptFacts: MembershipAttemptFacts = { sendingMarked: false, providerContacted: false, responseStatus: undefined, usageObserved: false, billing: undefined, code: undefined }
    const onAttemptFacts = this.binding.onAttemptFacts
    const phaseOptions = () => ({
      onPhase,
      ...call === undefined ? {} : { requestId: call.requestId, billingAttemptId: call.billingAttemptId },
    })
    const check = (signal?: AbortSignal) => {
      responseStop.signal.throwIfAborted()
      client.assertDirectSession(session, signal)
      assertProviderCurrent?.()
    }
    const adapter = new DeepSeekAdapter({
      ...this.native,
      options: () => connection,
      resolveAuth: async () => { throw new Error('MEMBERSHIP_PROVIDER_AUTH_BYPASS') },
      onMessagesUsageEvidence: async event => {
        // Native parsing awaits this callback: exclude durable usage I/O from body timing.
        bodyPhase?.finish()
        bodyPhase = undefined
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
        bodyPhase = beginMembershipPhase('response_body', phaseOptions())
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
        const signal = AbortSignal.any([request.signal, responseStop.signal])
        check(signal)
        const context = nativeContext(request.options, this.binding)
        const observer = this.binding.onMembershipPhase
        onPhase = event => {
          recordMembershipPhase(request.options, event)
          return observer?.(event, request.options, context)
        }
        const recovery = this.binding.getRecoveryRequest?.(request.options, context)
        // R69 UR-14 (option a): the step's request identity, minted before its first billing call.
        const identity = recovery === undefined ? this.binding.getRequestIdentity?.(request.options, context) : undefined
        check(signal)
        // Reserve durably before authorization/Key, including across new adapter binds.
        if (this.binding.providerAdmission !== undefined) {
          assertProviderCurrent = await observeMembershipPhase('provider_admission',
            () => this.binding.providerAdmission!.reserve(context, signal), phaseOptions())
          check(signal)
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
        const resolved = await resolve(
          { maxTokens: body.max_tokens as number, baseURL: request.connection.baseURL },
          {
            model: body.model as string,
            maxTokens: body.max_tokens as number,
            messages: body.messages as unknown[],
            ...Array.isArray(body.tools) ? { tools: body.tools } : {},
          },
          { signal, session, nativeContext: context, finalPayload: body, trustedImageEstimate,
            ...recovery === undefined ? {} : { recovery }, ...identity === undefined ? {} : { identity }, onPhase },
        )
        // A non-cooperative preparation may finish after local cancellation.
        // Close only that original call; never let it enter a later dispatch.
        if (responseClosed) {
          try { await resolved.cancel() } catch { /* Retain the original hold on uncertainty. */ }
          resolved.apiKey = ''
          resolved.dispose()
          throw responseStop.signal.reason ?? new MembershipApiError('MEMBERSHIP_REQUEST_ABORTED', 499)
        }
        call = resolved
        check(signal)
        const requestPayload = call.requestPayload
        if (requestPayload === undefined) throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED', 412)
        const headers = copiedHeaders(request.headers)
        headers.set('x-api-key', call.apiKey)
        headers.set('x-deepseek-harness-user-id', call.userId)
        call.apiKey = ''
        attemptFacts.sendingMarked = true
        await call.markSending()
        check(signal)
        const providerPhase = beginMembershipPhase('provider_fetch', phaseOptions())
        try {
          const init: RequestInit = {
            method: 'POST',
            body: requestPayload,
            headers,
            signal,
            credentials: 'omit',
            redirect: 'error',
          }
          signal.throwIfAborted()
          const received = beginRequestTransport(request.options, 'membership-fetch', requestPayload)
          attemptFacts.providerContacted = true
          const response = await providerFetch(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, init)
          check(signal)
          attemptFacts.responseStatus = response.status
          received(response)
          providerPhase.finish(response.status)
          responseReceived = true
          bodyPhase = beginMembershipPhase('response_body', phaseOptions())
          return response
        } catch (error) {
          providerPhase.error(error)
          throw copyMembershipApiDiagnostic(new MembershipApiError('MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', 502), error)
        }
      },
    })

    const readResponse = async function* (source: AsyncIterable<StreamChunk>, parent?: AbortSignal): AsyncGenerator<StreamChunk> {
      const iterator = source[Symbol.asyncIterator]()
      let done = false
      let lastProgress = performance.now()
      let idleTimer: ReturnType<typeof setTimeout> | undefined
      let recovery: AbortController | undefined
      let recoveryTimer: ReturnType<typeof setTimeout> | undefined
      const stopParent = () => responseStop.abort(parent?.reason ?? new LlmError('Membership request aborted', 'ABORTED'))
      parent?.addEventListener('abort', stopParent, { once: true })
      if (parent?.aborted) stopParent()
      const resetIdle = () => {
        clearTimeout(idleTimer)
        lastProgress = performance.now()
        idleTimer = setTimeout(() => responseStop.abort(new MembershipApiError('MEMBERSHIP_RESPONSE_NO_PROGRESS', 504)), 600_000)
      }
      resetIdle()
      // Existing SDK GET validates the same request, captured owner and billing
      // contract. A successful status read is evidence, never content progress.
      const checkTimer = setInterval(() => {
        if (responseClosed || responseStop.signal.aborted) return
        try { check(parent) } catch (error) { responseStop.abort(error); return }
        if (performance.now() - lastProgress < 60_000 || call === undefined || recovery !== undefined) return
        const reader = new AbortController()
        recovery = reader
        const timer = setTimeout(() => reader.abort(new MembershipApiError('MEMBERSHIP_READ_ABORTED', 504)), 15_000)
        recoveryTimer = timer
        void client.recoverRequest(call.requestId, {
          session, signal: AbortSignal.any([reader.signal, responseStop.signal]),
          ...phaseOptions(), onPhase: event => {
            if (!responseClosed && !responseStop.signal.aborted && !reader.signal.aborted) onPhase?.(event)
          },
        }).then(status => {
          if (responseClosed || responseStop.signal.aborted || reader.signal.aborted) return
          check(parent)
          if (status.usage !== null || ['cancelled', 'expired', 'settled'].includes(status.authorization.status)) {
            responseStop.abort(new MembershipApiError('MEMBERSHIP_RESPONSE_RECONCILIATION_REQUIRED', 409))
          }
        }).catch(error => {
          if (responseClosed || responseStop.signal.aborted) return
          try { check(parent) } catch (stale) { responseStop.abort(stale); return }
          // A failed read cannot prove the model failed; revoked identity can.
          if (error instanceof MembershipApiError && [401, 403].includes(error.status)) responseStop.abort(error)
        }).finally(() => {
          clearTimeout(timer)
          if (recovery === reader) { recovery = undefined; recoveryTimer = undefined }
        })
      }, 60_000)
      try {
        check(parent)
        while (!done) {
          if (responseReceived) bodyPhase = beginMembershipPhase('response_body', phaseOptions())
          let next: IteratorResult<StreamChunk>
          let rejectStopped: (() => void) | undefined
          try {
            check(parent)
            next = await new Promise<IteratorResult<StreamChunk>>((resolve, reject) => {
              rejectStopped = () => reject(responseStop.signal.reason)
              responseStop.signal.addEventListener('abort', rejectStopped, { once: true })
              void iterator.next().then(resolve, reject)
            })
            bodyPhase?.finish()
          } catch (error) {
            bodyPhase?.error(error)
            throw error
          } finally {
            if (rejectStopped !== undefined) responseStop.signal.removeEventListener('abort', rejectStopped)
            bodyPhase = undefined
          }
          done = next.done === true
          if (!next.done) {
            const chunk = next.value
            if ((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') && chunk.text.length > 0
              || chunk.type === 'tool-call-delta' && chunk.argumentsDelta.length > 0) resetIdle()
            yield chunk
          }
        }
      } finally {
        responseClosed = true
        clearTimeout(idleTimer)
        clearInterval(checkTimer)
        clearTimeout(recoveryTimer)
        recovery?.abort(new MembershipApiError('MEMBERSHIP_READ_ABORTED', 499))
        parent?.removeEventListener('abort', stopParent)
        if (!done) {
          const closing = iterator.return?.()
          if (responseStop.signal.aborted) void closing?.catch(() => {})
          else await closing
        }
      }
    }

    const wrap = async function* (source: AsyncIterable<StreamChunk>, signal?: AbortSignal): AsyncGenerator<StreamChunk> {
      let stale: unknown
      try {
        for await (const chunk of readResponse(source, signal)) {
          try { check() } catch (error) { stale ??= error }
          if (chunk.type === 'usage') {
            usageObserved = true
            attemptFacts.usageObserved = true
            if (call === undefined) throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409)
            const raw = structuredClone(chunk.usage)
            try {
              if (rawUsageConflict || rawUsage.reasoning_tokens !== undefined
                && (raw.outputTokens === undefined || rawUsage.reasoning_tokens > raw.outputTokens)) {
                throw new MembershipApiError('USAGE_EVIDENCE_CONFLICT', 422)
              }
              const mapped = mapMessagesUsage(raw)
              settlementAttempted = true
              // Completion depends on durable usage, not on the settlement network.
              // The original outbox keeps the same request, hold and idempotency key.
              await call.settleUsage(mapped, { deferSettlement: true })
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
            await call.settleUsage({}, { rawMessagesUsage: rawUsage, deferSettlement: true })
            usageDurable = true
          } catch { /* Original failure and durable raw observations remain authoritative. */ }
        }
        attemptFacts.billing ??= getMembershipApiDiagnostic(findMembershipError(error) ?? error)
        // The agent loop's failure record may keep only 'UNKNOWN'; the Host needs the real code.
        if (typeof (findMembershipError(error) ?? error as { code?: unknown })?.code === 'string') attemptFacts.code ??= (findMembershipError(error) ?? error as { code: string }).code
        attemptFacts.usageObserved ||= rawUsageObserved
        throw sanitized(error)
      } finally {
        // R69 UR-14: hand the facts to the Host (main-turn) before the call is closed.
        // Without these facts the Host never resends a request that reached the model (it treats
        // unknown as "may have been sent"), so a failure here can only make the retry more cautious.
        try { onAttemptFacts?.(Object.freeze({ ...attemptFacts, requestId: call?.requestId })) } catch { /* see above */ }
        const current = call
        if (current !== undefined && !usageDurable) {
          if (!usageObserved) {
            try { await current.cancel() } catch { /* Sending or stale calls retain their hold. */ }
          }
          try { await current.markUnknown() } catch { /* Preserve the original request failure. */ }
        }
        if (current !== undefined) {
          current.apiKey = ''
          current.dispose()
        }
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
        return bound.wrap(prepared.stream(options), options.signal)
      },
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    assertNoRawFiles(options)
    const bound = this.bind()
    yield* bound.wrap(bound.adapter.stream(options), options.signal)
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
