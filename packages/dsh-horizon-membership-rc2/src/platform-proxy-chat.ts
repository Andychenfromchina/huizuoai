/** Platform-proxy Chat transport inside the existing Host membership route. */
import { randomUUID } from 'node:crypto'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { DeepSeekAdapterOptions, DeepSeekConnectionOptions } from '@deepseek-ai/dsh-llm-deepseek'
import { getMembershipApiDiagnostic, MembershipApiError } from '@horizon/harness-membership'
import { DeepSeekAdapter as ChatAdapter } from './chat-completions/index.js'
import {
  nativeContext, noRetry, sanitized,
  type MembershipAttemptFacts, type MembershipMessagesBinding,
} from './index.js'

type Session = ReturnType<MembershipMessagesBinding['client']['resolveDirectSession']>
type Identity = NonNullable<ReturnType<NonNullable<MembershipMessagesBinding['getRequestIdentity']>>>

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

  private async assertPlatformSession(session: Session, signal?: AbortSignal): Promise<void> {
    const account = await this.binding.client.accountState({ session, signal })
    this.binding.client.assertDirectSession(session, signal)
    if (account.key.origin !== 'platform_proxy') throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409)
  }

  private adapter(session: Session, context: ReturnType<typeof nativeContext> | undefined, identity: Identity | undefined,
    onProgress?: (event: Readonly<{ requestId: string; stage: 'created' | 'authorized' | 'sending' | 'dispatched'; status?: number }>) => void) {
    const createFetch = this.binding.proxyClient?.createChatFetch
    if (identity !== undefined && !createFetch) throw new MembershipApiError('MEMBERSHIP_PROXY_CLIENT_REQUIRED', 412)
    const baseURL = `${session.platformBaseUrl}/v1/harness/proxy`
    const fetch = identity === undefined || !createFetch ? undefined
      : createFetch.call(this.binding.proxyClient, () => context, identity, onProgress)
    return new ChatAdapter({
      options: () => ({ ...this.native.options(), baseURL, retryPolicy: noRetry }),
      resolveApiKey: async connection => {
        if (connection.baseURL !== baseURL) throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400)
        this.binding.client.assertDirectSession(session)
        return session.accessToken
      },
      resolveUserId: this.native.resolveUserId,
      resolveAttachments: this.native.resolveAttachments,
      resolveImageAccess: this.native.resolveImageAccess,
      prepareExtensions: this.native.prepareExtensions,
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

  private async *platformStream(session: Session, options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const context = nativeContext(options, this.binding)
    if (this.binding.getRecoveryRequest?.(options, context) !== undefined) {
      throw new MembershipApiError('PROXY_ORIGINAL_RECOVERY_UNSUPPORTED', 409)
    }
    const identity = this.binding.getRequestIdentity?.(options, context) ?? {
      requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID(),
    }
    const facts: MembershipAttemptFacts = {
      sendingMarked: false, providerContacted: false, responseStatus: undefined,
      usageObserved: false, usageDurable: false, billing: undefined, code: undefined,
      requestId: identity.requestId, usageAuthority: 'server_proxy',
    }
    try {
      await this.assertPlatformSession(session, options.signal)
      const stream = this.adapter(session, context, identity, event => {
        if (event.stage === 'sending' || event.stage === 'dispatched') facts.sendingMarked = true
        if (event.stage === 'dispatched') facts.providerContacted = true
        if (event.status !== undefined) facts.responseStatus = event.status
      }).stream({ ...options, sessionId: identity.requestId as GenerateOptions['sessionId'] })
      for await (const chunk of stream) {
        this.binding.client.assertDirectSession(session, options.signal)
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
