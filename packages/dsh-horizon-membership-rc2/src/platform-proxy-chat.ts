/** Platform-proxy Chat transport inside the existing Host membership route. */
import { randomUUID } from 'node:crypto'
import { beginRequestTransport, LlmAdapter, LlmError, ProviderRequestId, recordMembershipPhase } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmFailure, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { DeepSeekAdapterOptions, DeepSeekConnectionOptions } from '@deepseek-ai/dsh-llm-deepseek'
import { beginMembershipPhase, getMembershipApiDiagnostic, MembershipApiError, membershipTransportCauseCode, type MembershipProxyClient, type ProxyChatProgress } from '@horizon/harness-membership'
import { DeepSeekAdapter as ChatAdapter } from './chat-completions/index.js'
import {
  nativeContext, noRetry, sanitized,
  type MembershipAttemptFacts, type MembershipMessagesBinding,
} from './index.js'
import { applyPhaseComment, parsePhaseComment, type PhaseState, type ServerPhase, type TransportStage } from './sse-phase.js'
import { projectRecoveredBody, summarizeInterruption, type ResultAvailability } from './interruption-summary.js'

type Session = ReturnType<MembershipMessagesBinding['client']['resolveDirectSession']>
type Identity = NonNullable<ReturnType<NonNullable<MembershipMessagesBinding['getRequestIdentity']>>>
type ChatFacts = MembershipAttemptFacts & {
  proxyStage: TransportStage
  firstOutputAt?: number
  firstTextAt?: number
  phases: Array<{ name: ServerPhase; at: number; status?: number }>
  /** The exact charge proven by a finalized settlement; never inferred, never zero. */
  chargedCny?: string
  /** The usage event that carries the charge. */
  usageEventId?: string
}

const recoveryTimeoutMs = 1_500

class PlatformMembershipAdapter<C extends DeepSeekConnectionOptions> extends LlmAdapter {
  constructor(
    private readonly direct: LlmAdapter,
    private readonly native: DeepSeekAdapterOptions<C>,
    private readonly binding: MembershipMessagesBinding,
  ) { super() }

  override providerInfo(provider: string) { return this.direct.providerInfo(provider) }
  override providerRetryPolicy(provider: string) { return this.direct.providerRetryPolicy(provider) }
  override imageRequestPricing(provider: string, model: string) { return this.direct.imageRequestPricing(provider, model) }
  override imageRequestTarget(provider: string, model: string, image: Parameters<NonNullable<LlmAdapter['imageRequestTarget']>>[2]) {
    return this.direct.imageRequestTarget!(provider, model, image)
  }
  override listModels(provider: string) { return this.direct.listModels(provider) }
  override resolveModel(provider: string, model: string, signal?: AbortSignal) {
    return this.direct.resolveModel(provider, model, signal)
  }

  private async assertPlatformSession(session: Session, options: GenerateOptions, requestId: string): Promise<void> {
    const signal = options.signal
    const account = await this.binding.client.accountState({ session, signal, requestId,
      onPhase: event => recordMembershipPhase(options, event) })
    this.binding.client.assertDirectSession(session, signal)
    if (account.key.origin !== 'platform_proxy') throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409)
  }

  private adapter(session: Session, context: ReturnType<typeof nativeContext> | undefined, identity: Identity | undefined,
    onProgress?: ProxyChatProgress, options?: GenerateOptions, onSseComment?: (comment: unknown) => void) {
    const createFetch = this.binding.proxyClient?.createChatFetch
    if (identity !== undefined && !createFetch) throw new MembershipApiError('MEMBERSHIP_PROXY_CLIENT_REQUIRED', 412)
    const baseURL = `${session.platformBaseUrl}/v1/harness/proxy`
    const fetch = identity === undefined || !createFetch ? undefined
      : createFetch.call(this.binding.proxyClient, () => context, identity, onProgress, options && ((metadata) => {
        // Summarize the final Chat payload without collecting prompt text, tool arguments or credentials.
        const received = beginRequestTransport(options, 'membership-fetch', JSON.stringify({
          model: metadata.model,
          messages: Array.from({ length: metadata.systemMessageCount }, () => ({ role: 'system', content: '[system message omitted from proxy diagnostics]' })),
          tools: metadata.toolNames.map(name => ({ name })),
        }))
        const phase = beginMembershipPhase('provider_fetch', {
          requestId: identity.requestId, onPhase: event => recordMembershipPhase(options, event),
        })
        return (status) => {
          // The trace reads status and ok; the live response body and headers belong to the SDK.
          received(status === 0 ? Response.error() : new Response(null, { status }))
          phase.finish(status)
        }
      }))
    return new ChatAdapter({
      options: () => ({ ...this.native.options(), baseURL, retryPolicy: noRetry }),
      resolveApiKey: async (connection) => {
        if (connection.baseURL !== baseURL) throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400)
        this.binding.client.assertDirectSession(session)
        return session.accessToken
      },
      resolveUserId: this.native.resolveUserId,
      resolveAttachments: this.native.resolveAttachments,
      resolveImageAccess: this.native.resolveImageAccess,
      prepareExtensions: this.native.prepareExtensions,
      ...(onSseComment === undefined ? {} : { onSseComment }),
      ...(fetch === undefined ? {} : { fetch }),
    })
  }

  override prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    if (!this.binding.requirePlatformProxy) return this.direct.prepareCall(provider, model, signal)
    const session = this.binding.client.resolveDirectSession()
    return this.adapter(session, undefined, undefined).prepareCall(provider, model, signal).then(prepared => ({
      model: prepared.model,
      stream: options => this.platformStream(session, options),
    }))
  }

  /** A failed response can still have been processed. Only query the original request, within a bounded wait. */
  /**
   * 只读正文恢复的展示投影：仅在已结算时调用。恢复内容只进入错误/关联展示卡，
   * 不 yield text-delta、不进入模型输入或重试路径；展示成功后才提交游标。
   */
  private async recoverBodyAvailability(requestId: string, signal: AbortSignal | undefined): Promise<ResultAvailability> {
    const proxy = this.binding.proxyClient as (NonNullable<MembershipMessagesBinding['proxyClient']> & {
      readRecoveredBody?: (id: string, options: { signal?: AbortSignal
        display?: (body: {
          text: string
          complete: boolean
          partial: boolean
          expired: boolean
          conflict: boolean
          gapAt: number | null
          lastPersistedSeq: number | null
          notice?: string }) => unknown }) => Promise<unknown>
    }) | undefined
    // 旧客户端或旧服务端没有只读正文恢复能力时，保持原有不可恢复口径。
    if (typeof proxy?.readRecoveredBody !== 'function') return { kind: 'unavailable', reason: 'no_result_store' }
    try {
      let projected: ResultAvailability | undefined
      await proxy.readRecoveredBody(requestId, {
        signal,
        display: (body: { text: string
          complete: boolean
          partial: boolean
          expired: boolean
          conflict: boolean
          gapAt: number | null
          lastPersistedSeq: number | null
          notice?: string }) => { projected = projectRecoveredBody(body) },
      })
      return projected ?? { kind: 'unavailable', reason: 'no_result_store' }
    } catch (error) {
      // 跨会员、留存关闭或服务端没有结果接口都不得影响原错误，也不得触发任何后续动作。
      const status = error instanceof MembershipApiError ? error.status : undefined
      return { kind: 'unavailable', reason: status === 404 ? 'no_result_store' : 'not_retained' }
    }
  }

  private async readInterruptedRequest(session: Session, requestId: string, callerSignal: AbortSignal | undefined,
    streamFailure?: { cause: unknown; firstOutputAt?: number; firstTextAt?: number; receivedTextStage: 'NO_TEXT' | 'PARTIAL_TEXT' }) {
    const timeout = new AbortController()
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal
    const timer = setTimeout(() => timeout.abort(), recoveryTimeoutMs)
    let onAbort: (() => void) | undefined
    try {
      signal.throwIfAborted()
      this.binding.client.assertDirectSession(session, signal)
      const cancelled = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      const proxy: NonNullable<MembershipMessagesBinding['proxyClient']> & Partial<Pick<MembershipProxyClient, 'recordChatStreamFailure'>> = this.binding.proxyClient!
      const query = async () => {
        if (streamFailure && proxy.recordChatStreamFailure) {
          await proxy.recordChatStreamFailure(requestId, { ...streamFailure, signal }).catch(() => undefined)
          signal.throwIfAborted()
          this.binding.client.assertDirectSession(session, signal)
        }
        return proxy.recover(requestId, { signal })
      }
      const result = await Promise.race([query(), cancelled])
      signal.throwIfAborted()
      this.binding.client.assertDirectSession(session, signal)
      if (result?.requestId === requestId && result.readOnly === true
        && result.status === 'settled' && result.settlementStatus === 'finalized') {
        // 已结算时把精确金额与费用事件号带回来；查单接口不给正文，也不虚构正文。
        return { kind: 'settled' as const,
          ...(result.chargedCny === undefined ? {} : { chargedCny: result.chargedCny }),
          ...(result.eventId === undefined ? {} : { usageEventId: result.eventId }) }
      }
    } catch (error) {
      if (!signal.aborted && error instanceof MembershipApiError && error.status === 404 && error.code === 'REQUEST_NOT_FOUND') return { kind: 'not_found' as const }
    } finally {
      clearTimeout(timer)
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
    return { kind: 'unknown' as const }
  }

  private async *platformStream(session: Session, options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const context = nativeContext(options, this.binding)
    if (this.binding.getRecoveryRequest?.(options, context) !== undefined) {
      throw new MembershipApiError('PROXY_ORIGINAL_RECOVERY_UNSUPPORTED', 409)
    }
    const identity = this.binding.getRequestIdentity?.(options, context) ?? {
      requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID(),
    }
    const facts: ChatFacts = {
      sendingMarked: false, providerContacted: false, responseStatus: undefined,
      usageObserved: false, usageDurable: false, billing: undefined, code: undefined,
      requestId: identity.requestId, usageAuthority: 'server_proxy', proxyStage: 'before_send', phases: [],
    }
    const notePhase = (name: ServerPhase, status?: number) => {
      if (facts.phases.some(phase => phase.name === name)) return
      facts.phases.push({ name, at: Date.now(), ...(status === undefined ? {} : { status }) })
    }
    // 阶段解释与事实记录分离：注释只改阶段，永不改 firstOutput／firstText／usage／完成。
    const phaseState = { value: { stage: 'before_send', upstreamProven: false } as PhaseState }
    const syncStage = () => {
      facts.proxyStage = phaseState.value.stage
      facts.responseStatus = phaseState.value.upstreamStatus
    }
    try {
      await this.assertPlatformSession(session, options, identity.requestId)
      const stream = this.adapter(session, context, identity, (event) => {
        if (event.stage === 'sending') {
          facts.sendingMarked = true
          phaseState.value = { ...phaseState.value, stage: 'sending' }
          syncStage()
        }
        if (event.stage === 'server_authorized') {
          // 契约：响应头提前发出，这个 200 只表示服务器已受理原请求。它不是上游响应头，也不是模型成功，
          // 所以既不记成 response_headers，也不把下游 200 写成上游状态。
          phaseState.value = { ...phaseState.value, stage: 'server_authorized', upstreamStatus: undefined }
          notePhase('server_authorized')
          syncStage()
        }
        if (event.stage === 'response_headers') {
          // 旧服务端没有阶段头时，它的 200 就是上游响应；随后可能被 server_authorized 注释撤回。
          phaseState.value = { ...phaseState.value, stage: 'response_headers', upstreamStatus: event.status }
          syncStage()
        }
        if (event.stage === 'dispatched') {
          facts.providerContacted = true
          phaseState.value = { ...phaseState.value, stage: 'acknowledged' }
          syncStage()
        }
      }, options, (comment) => {
        // 注释永不进入内容流：不计 firstOutput／firstText／usage／完成。只把阶段注释记成阶段。
        const parsed = parsePhaseComment(comment)
        if (!parsed) return
        notePhase(parsed.name, parsed.status)
        phaseState.value = applyPhaseComment(phaseState.value, parsed)
        syncStage()
      }).stream({ ...options, sessionId: identity.requestId as GenerateOptions['sessionId'] })
      for await (const chunk of stream) {
        this.binding.client.assertDirectSession(session, options.signal)
        if (facts.firstTextAt === undefined && chunk.type === 'text-delta' && chunk.text.trim().length > 0) facts.firstTextAt = Date.now()
        if (facts.firstOutputAt === undefined && (
          ((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') && chunk.text.length > 0)
          || (chunk.type === 'tool-call-delta' && (chunk.id || chunk.name || chunk.argumentsDelta))
        )) {
          facts.firstOutputAt = Date.now()
          facts.proxyStage = 'first_output'
        }
        if (chunk.type === 'usage') {
          facts.usageObserved = true
        }
        if (chunk.type === 'finish') {
          if (!['stop', 'tool-calls', 'max-tokens'].includes(chunk.reason.kind)) {
            throw new MembershipApiError('MEMBERSHIP_DIRECT_STREAM_FAILED', 502)
          }
          const recovered = await this.binding.proxyClient!.recover(identity.requestId)
          this.binding.client.assertDirectSession(session, options.signal)
          if (recovered.requestId !== identity.requestId || recovered.status !== 'settled'
            || recovered.settlementStatus !== 'finalized') {
            throw new MembershipApiError('PROXY_SETTLEMENT_NOT_FINAL', 409)
          }
          facts.usageDurable = true
        }
        this.binding.client.assertDirectSession(session, options.signal)
        yield chunk
      }
    } catch (error) {
      const safe = sanitized(error)
      facts.billing ??= getMembershipApiDiagnostic(safe)
      if (safe instanceof MembershipApiError) facts.code = safe.message.split(' ', 1)[0]
      else if (safe instanceof LlmError) facts.code = safe.code
      if (safe instanceof LlmError && safe.code === 'TRANSPORT' && facts.sendingMarked) {
        const cause = membershipTransportCauseCode(error)
        if (cause) facts.transportCauseCodes = Object.freeze([cause])
        const recovered = await this.readInterruptedRequest(session, identity.requestId, options.signal,
          facts.providerContacted ? { cause: error, firstOutputAt: facts.firstOutputAt, firstTextAt: facts.firstTextAt,
            receivedTextStage: facts.firstTextAt === undefined ? 'NO_TEXT' : 'PARTIAL_TEXT' } : undefined)
        // The caller can cancel or switch accounts after the recovery promise resolves.
        try {
          options.signal?.throwIfAborted()
          this.binding.client.assertDirectSession(session, options.signal)
        } catch {
          throw safe
        }
        facts.usageDurable = recovered.kind === 'settled'
        // 主卡优先给用户能采取的动作：已结算写精确金额与 NO_TEXT，未核实一律待核。
        const availability = recovered.kind === 'settled'
          ? await this.recoverBodyAvailability(identity.requestId, options.signal)
          : { kind: 'unavailable' as const, reason: 'not_retained' as const }
        const summary = summarizeInterruption({
          requestId: identity.requestId,
          settlement: recovered.kind === 'settled' ? 'settled' : recovered.kind === 'not_found' ? 'not_found' : 'unknown',
          ...(recovered.kind === 'settled' && recovered.chargedCny !== undefined ? { chargedCny: recovered.chargedCny } : {}),
          ...(recovered.kind === 'settled' && recovered.usageEventId !== undefined ? { usageEventId: recovered.usageEventId } : {}),
          outputSeen: facts.firstOutputAt !== undefined,
          textSeen: facts.firstTextAt !== undefined,
          acknowledged: facts.providerContacted,
          ...(cause === undefined ? {} : { causeCode: cause }),
        }, availability)
        if (recovered.kind === 'settled' && recovered.chargedCny !== undefined) {
          facts.chargedCny = recovered.chargedCny
          if (recovered.usageEventId !== undefined) facts.usageEventId = recovered.usageEventId
        }
        throw new LlmError(summary.message, 'TRANSPORT', {
          status: facts.responseStatus, requestId: ProviderRequestId(identity.requestId),
        })
      }
      if (safe instanceof LlmError && safe.code === 'TIMEOUT' && facts.sendingMarked) {
        // A local idle timeout does not say whether the already-sent request settled.
        // Keep the original identity through the normal failure/Session channel; never resend.
        const receipt = (settlement: 'settled' | 'not_found' | 'unknown') => new LlmError(
          '会员模型回复超时。' + (settlement === 'settled'
            ? '原请求已结算' + (facts.chargedCny === undefined ? '' : '，已确认扣费 ¥' + facts.chargedCny)
              + '，请在关联请求核对账单；本轮未确认完整回复。'
            : settlement === 'not_found'
              ? '暂未查到原请求，处理和计费状态待确认。'
              : '原请求处理和计费状态待确认；请勿重复发送。')
            + '原请求号：' + identity.requestId,
          'TIMEOUT', { requestId: ProviderRequestId(identity.requestId) },
        )
        const recovered = await this.readInterruptedRequest(session, identity.requestId, options.signal)
        try {
          options.signal?.throwIfAborted()
          this.binding.client.assertDirectSession(session, options.signal)
        } catch {
          // A late settlement cannot be adopted after cancellation or an account change.
          throw receipt('unknown')
        }
        facts.usageDurable = recovered.kind === 'settled'
        if (recovered.kind === 'settled') {
          if (recovered.chargedCny !== undefined) facts.chargedCny = recovered.chargedCny
          if (recovered.usageEventId !== undefined) facts.usageEventId = recovered.usageEventId
        }
        throw receipt(recovered.kind)
      }
      if (safe instanceof LlmError && safe.code === 'UPSTREAM_INBAND_ERROR' && facts.sendingMarked) {
        // 带内错误：响应头已提前 200，上游非 2xx、额度拒绝、响应头超时、idle 超时与结算失败都走这一个事件。
        // 不把它当模型内容；按原 requestId 只读 recover，禁止自动重发，也不改写错误码。
        const recovered = await this.readInterruptedRequest(session, identity.requestId, options.signal,
          facts.providerContacted ? { cause: error, firstOutputAt: facts.firstOutputAt, firstTextAt: facts.firstTextAt,
            receivedTextStage: facts.firstTextAt === undefined ? 'NO_TEXT' : 'PARTIAL_TEXT' } : undefined)
        try {
          options.signal?.throwIfAborted()
          this.binding.client.assertDirectSession(session, options.signal)
        } catch {
          throw safe
        }
        facts.usageDurable = recovered.kind === 'settled'
        throw safe
      }
      if (safe instanceof MembershipApiError && facts.code === 'PROXY_DISPATCH_UNKNOWN' && facts.sendingMarked) {
        // The proxy cannot say whether it dispatched this request. Read the original request once, read-only and
        // bounded. The failure keeps its code and nothing is sent again; only a finalized settlement is adopted.
        // The recorded failure names the original request, as the failure of a transport interruption does.
        const failure: LlmFailure | undefined = Object.getOwnPropertyDescriptor(safe, 'failure')?.value
        if (failure) Object.assign(safe, { failure: Object.freeze({ ...failure, requestId: ProviderRequestId(identity.requestId) }) })
        const recovered = await this.readInterruptedRequest(session, identity.requestId, options.signal)
        try {
          options.signal?.throwIfAborted()
          this.binding.client.assertDirectSession(session, options.signal)
        } catch {
          throw safe
        }
        facts.usageDurable = recovered.kind === 'settled'
      }
      throw safe
    } finally {
      try { this.binding.onAttemptFacts?.(Object.freeze({ ...facts })) } catch { /* Preserve the original model outcome. */ }
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!this.binding.requirePlatformProxy) {
      yield* this.direct.stream(options)
      return
    }
    const session = this.binding.client.resolveDirectSession()
    yield* this.platformStream(session, options)
  }
}

/** Preserve direct-key Messages while selecting the server-owned Chat proxy for a platform-only Host. */
export function createPlatformMembershipAdapter<C extends DeepSeekConnectionOptions>(
  direct: LlmAdapter, native: DeepSeekAdapterOptions<C>, binding: MembershipMessagesBinding,
): LlmAdapter {
  return new PlatformMembershipAdapter(direct, native, binding)
}
