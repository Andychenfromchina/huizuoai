/** Platform-proxy Chat transport inside the existing Host membership route. */
import { randomUUID } from 'node:crypto';
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm';
import { getMembershipApiDiagnostic, MembershipApiError } from '@horizon/harness-membership';
import { DeepSeekAdapter as ChatAdapter } from './chat-completions/index.js';
import { nativeContext, noRetry, sanitized, } from './index.js';
class PlatformMembershipAdapter extends LlmAdapter {
    direct;
    native;
    binding;
    constructor(direct, native, binding) {
        super();
        this.direct = direct;
        this.native = native;
        this.binding = binding;
    }
    providerInfo(provider) { return this.direct.providerInfo(provider); }
    providerRetryPolicy(provider) { return this.direct.providerRetryPolicy(provider); }
    imageRequestPricing(provider, model) { return this.direct.imageRequestPricing(provider, model); }
    imageRequestTarget(provider, model, image) {
        return this.direct.imageRequestTarget(provider, model, image);
    }
    listModels(provider) { return this.direct.listModels(provider); }
    resolveModel(provider, model, signal) {
        return this.direct.resolveModel(provider, model, signal);
    }
    async assertPlatformSession(session, signal) {
        const account = await this.binding.client.accountState({ session, signal });
        this.binding.client.assertDirectSession(session, signal);
        if (account.key.origin !== 'platform_proxy')
            throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409);
    }
    adapter(session, context, identity, onProgress) {
        const createFetch = this.binding.proxyClient?.createChatFetch;
        if (identity !== undefined && !createFetch)
            throw new MembershipApiError('MEMBERSHIP_PROXY_CLIENT_REQUIRED', 412);
        const baseURL = `${session.platformBaseUrl}/v1/harness/proxy`;
        const fetch = identity === undefined || !createFetch ? undefined
            : createFetch.call(this.binding.proxyClient, () => context, identity, onProgress);
        return new ChatAdapter({
            options: () => ({ ...this.native.options(), baseURL, retryPolicy: noRetry }),
            resolveApiKey: async (connection) => {
                if (connection.baseURL !== baseURL)
                    throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400);
                this.binding.client.assertDirectSession(session);
                return session.accessToken;
            },
            resolveUserId: this.native.resolveUserId,
            resolveAttachments: this.native.resolveAttachments,
            resolveImageAccess: this.native.resolveImageAccess,
            prepareExtensions: this.native.prepareExtensions,
            ...(fetch === undefined ? {} : { fetch }),
        });
    }
    prepareCall(provider, model, signal) {
        if (!this.binding.requirePlatformProxy)
            return this.direct.prepareCall(provider, model, signal);
        const session = this.binding.client.resolveDirectSession();
        return this.adapter(session, undefined, undefined).prepareCall(provider, model, signal).then(prepared => ({
            model: prepared.model,
            stream: options => this.platformStream(session, options),
        }));
    }
    async *platformStream(session, options) {
        const context = nativeContext(options, this.binding);
        if (this.binding.getRecoveryRequest?.(options, context) !== undefined) {
            throw new MembershipApiError('PROXY_ORIGINAL_RECOVERY_UNSUPPORTED', 409);
        }
        const identity = this.binding.getRequestIdentity?.(options, context) ?? {
            requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID(),
        };
        const facts = {
            sendingMarked: false, providerContacted: false, responseStatus: undefined,
            usageObserved: false, usageDurable: false, billing: undefined, code: undefined,
            requestId: identity.requestId, usageAuthority: 'server_proxy',
        };
        try {
            await this.assertPlatformSession(session, options.signal);
            const stream = this.adapter(session, context, identity, event => {
                if (event.stage === 'sending' || event.stage === 'dispatched')
                    facts.sendingMarked = true;
                if (event.stage === 'dispatched')
                    facts.providerContacted = true;
                if (event.status !== undefined)
                    facts.responseStatus = event.status;
            }).stream({ ...options, sessionId: identity.requestId });
            for await (const chunk of stream) {
                this.binding.client.assertDirectSession(session, options.signal);
                if (chunk.type === 'usage') {
                    facts.usageObserved = true;
                }
                if (chunk.type === 'finish') {
                    if (!['stop', 'tool-calls', 'max-tokens'].includes(chunk.reason.kind)) {
                        throw new MembershipApiError('MEMBERSHIP_DIRECT_STREAM_FAILED', 502);
                    }
                    const recovered = await this.binding.proxyClient.recover(identity.requestId);
                    this.binding.client.assertDirectSession(session, options.signal);
                    if (recovered.requestId !== identity.requestId || recovered.status !== 'settled'
                        || recovered.settlementStatus !== 'finalized') {
                        throw new MembershipApiError('PROXY_SETTLEMENT_NOT_FINAL', 409);
                    }
                    facts.usageDurable = true;
                }
                this.binding.client.assertDirectSession(session, options.signal);
                yield chunk;
            }
        }
        catch (error) {
            const safe = sanitized(error);
            facts.billing ??= getMembershipApiDiagnostic(safe);
            if (safe instanceof MembershipApiError)
                facts.code = safe.message.split(' ', 1)[0];
            else if (safe instanceof LlmError)
                facts.code = safe.code;
            throw safe;
        }
        finally {
            try {
                this.binding.onAttemptFacts?.(Object.freeze({ ...facts }));
            }
            catch { /* Preserve the original model outcome. */ }
        }
    }
    async *stream(options) {
        if (!this.binding.requirePlatformProxy) {
            yield* this.direct.stream(options);
            return;
        }
        const session = this.binding.client.resolveDirectSession();
        yield* this.platformStream(session, options);
    }
}
/** Preserve direct-key Messages while selecting the server-owned Chat proxy for a platform-only Host. */
export function createPlatformMembershipAdapter(direct, native, binding) {
    return new PlatformMembershipAdapter(direct, native, binding);
}
