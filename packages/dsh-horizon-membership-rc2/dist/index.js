/** Host-only membership composition for the native DeepSeek Messages adapter. */
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize, relative } from 'node:path';
import { beginRequestTransport, recordMembershipPhase, contentHasFile, LlmAdapter, LlmError, REQUEST_INPUT_BUDGET_EXCEEDED_CODE, } from '@deepseek-ai/dsh-llm';
import { DeepSeekAdapter, PUBLIC_BASE_URL, deepSeekImageRequestPricing, } from '@deepseek-ai/dsh-llm-deepseek';
import { getMembershipApiDiagnostic, beginMembershipPhase, copyMembershipApiDiagnostic, copyMembershipPhaseDiagnostic, getMembershipPhaseDiagnostic, observeMembershipPhase, createMembershipResolver, mapMessagesUsage, MembershipApiError, MembershipRequestBudgetError, MembershipProxyClient, MembershipClient, normalizeDirectSessionLogBody, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, } from '@horizon/harness-membership';
import { FileMembershipStore } from '@horizon/harness-membership/file-store';
import { createPlatformMembershipAdapter } from './platform-proxy-chat.js';
export const noRetry = Object.freeze({
    mode: 'normal',
    maxRetries: 0,
    retryableCodes: [],
    initialDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
});
const credentialHeaders = new Set([
    'authorization',
    'proxy-authorization',
    'x-api-key',
    'x-deepseek-harness-user-id',
]);
function contains(root, target) {
    const path = relative(root, target);
    return path === '' || (path !== '..' && !path.startsWith('../') && !isAbsolute(path));
}
/**
 * Construct one Messages membership SDK/store owner for a trusted Host.
 * @param options - absolute Host paths and one atomic identity producer.
 * @returns the SDK client and its private recovery directory.
 */
export function createMembershipHost(options) {
    if (typeof options.getSession !== 'function' || typeof options.getSessionGeneration !== 'function') {
        throw new Error('MEMBERSHIP_SESSION_PRODUCER_NOT_WIRED');
    }
    for (const path of [options.dshHome, options.workspaceRoot]) {
        if (!isAbsolute(path) || normalize(path) !== path || path === '/') {
            throw new Error('MEMBERSHIP_HOST_PATH_INVALID');
        }
    }
    const home = realpathSync(options.dshHome);
    const workspace = realpathSync(options.workspaceRoot);
    if (contains(workspace, home) || contains(workspace, join(home, 'baishang-ai', 'horizon-membership'))) {
        throw new Error('MEMBERSHIP_STORE_IN_WORKSPACE');
    }
    let directory = home;
    for (const part of ['baishang-ai', 'horizon-membership']) {
        directory = join(directory, part);
        try {
            mkdirSync(directory, { mode: 0o700 });
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
        const stat = lstatSync(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0
            || (process.getuid !== undefined && stat.uid !== process.getuid())) {
            throw new Error('MEMBERSHIP_STORE_NOT_PRIVATE');
        }
    }
    if (contains(workspace, directory))
        throw new Error('MEMBERSHIP_STORE_IN_WORKSPACE');
    const store = new FileMembershipStore(directory);
    const common = {
        platformBaseUrl: options.platformBaseUrl,
        ...options.apiFetch === undefined ? {} : { fetch: options.apiFetch },
        ...options.messagesAttributionContractVersion === undefined ? {} : {
            messagesAttributionContractVersion: options.messagesAttributionContractVersion,
        },
        ...options.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: options.billingPolicyVersion },
        ...options.onBillingStateChanged === undefined ? {} : { onBillingStateChanged: options.onBillingStateChanged },
        getSession: options.getSession,
        getSessionGeneration: options.getSessionGeneration,
        getAccessToken: () => options.getSession()?.accessToken,
        requestStore: store.requestStore,
        usageOutbox: store.usageOutbox,
    };
    const client = new MembershipClient({ ...common, callMode: 'direct_key', directKeyProtocol: 'messages' });
    const proxySessionClient = new MembershipClient({ ...common, callMode: 'platform_proxy' });
    const proxyClient = new MembershipProxyClient(proxySessionClient, store.requestStore, options.apiFetch, options.onBillingStateChanged);
    return {
        client,
        proxySessionClient,
        proxyClient,
        requestStore: store.requestStore,
        directory,
        oneQuestionAllowance: store.oneQuestionAllowance,
    };
}
export function nativeContext(options, callbacks) {
    const mainTurn = callbacks.getMainTurn?.();
    const auxiliaryCompaction = callbacks.getAuxiliaryCompaction?.();
    const auxiliaryAutoReview = callbacks.getAuxiliaryAutoReview?.();
    const parentOneShotTool = callbacks.getParentOneShotTool?.();
    return Object.freeze({
        ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
        // The external auxiliary record carries this association, not a new provider-purpose whitelist entry.
        ...options.purpose === undefined || auxiliaryAutoReview !== undefined ? {} : { purpose: options.purpose },
        ...mainTurn === undefined ? {} : { mainTurn },
        ...auxiliaryCompaction === undefined ? {} : { auxiliaryCompaction },
        ...auxiliaryAutoReview === undefined ? {} : { auxiliaryAutoReview },
        ...parentOneShotTool === undefined ? {} : { parentOneShotTool },
    });
}
function proxyMessagesBodySupported(body) {
    const text = (value) => typeof value === 'string' || Array.isArray(value)
        && value.every(part => !!part && typeof part === 'object' && !Array.isArray(part)
            && part.type === 'text' && typeof part.text === 'string'
            && Object.keys(part).every(key => key === 'type' || key === 'text'));
    if ('files' in body || 'attachments' in body || 'modalities' in body)
        return false;
    const metadata = body.metadata;
    if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)
        || Object.keys(metadata).some(key => key !== 'user_id')))
        return false;
    if (body.system !== undefined && !text(body.system))
        return false;
    if (!Array.isArray(body.messages) || body.messages.some((raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            return true;
        const message = raw;
        if (!['user', 'assistant'].includes(String(message.role)) || 'files' in message || 'attachments' in message)
            return true;
        const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }]
            : Array.isArray(message.content) ? message.content : undefined;
        return !blocks || blocks.some((rawBlock) => {
            if (!rawBlock || typeof rawBlock !== 'object' || Array.isArray(rawBlock))
                return true;
            const block = rawBlock;
            if (block.type === 'text')
                return typeof block.text !== 'string' || Object.keys(block).some(key => !['type', 'text'].includes(key));
            if (block.type === 'thinking')
                return message.role !== 'assistant' || typeof block.thinking !== 'string'
                    || Object.keys(block).some(key => !['type', 'thinking', 'signature'].includes(key));
            if (block.type === 'tool_use')
                return message.role !== 'assistant' || typeof block.id !== 'string'
                    || typeof block.name !== 'string' || !Object.hasOwn(block, 'input')
                    || Object.keys(block).some(key => !['type', 'id', 'name', 'input'].includes(key));
            if (block.type === 'tool_result')
                return message.role !== 'user' || typeof block.tool_use_id !== 'string'
                    || !Object.hasOwn(block, 'content') || !text(block.content)
                    || Object.keys(block).some(key => !['type', 'tool_use_id', 'content', 'is_error'].includes(key));
            return true;
        });
    }))
        return false;
    return true;
}
function assertNoRawFiles(options) {
    if (options.messages.some(message => contentHasFile(message.content))) {
        throw new MembershipApiError('MEMBERSHIP_DIRECT_RAW_FILE_UNSUPPORTED', 400);
    }
}
function retainedImages(options) {
    return options.messages.flatMap(message => message.content.filter((block) => block.type === 'image' && block.offloaded !== true));
}
function asPayload(payload, request) {
    let value;
    try {
        value = JSON.parse(payload);
    }
    catch {
        throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400);
    }
    const body = value;
    if (body.model !== request.options.model || body.stream !== true
        || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1
        || !Array.isArray(body.messages) || body.messages.length === 0) {
        throw new MembershipApiError('REQUEST_PAYLOAD_INVALID', 400);
    }
    if (['files', 'attachments'].some(field => Object.hasOwn(body, field))) {
        throw new MembershipApiError('MEMBERSHIP_DIRECT_RAW_FILE_UNSUPPORTED', 400);
    }
    return Object.freeze(body);
}
function copiedHeaders(values) {
    const headers = new Headers(values);
    for (const name of credentialHeaders) {
        if (headers.has(name))
            throw new MembershipApiError('MEMBERSHIP_PROVIDER_HEADER_INVALID', 400);
    }
    return headers;
}
/** Own string `code`s along an error's `cause` chain (never messages, which may hold request data). */
function transportCauseCodes(error) {
    const codes = [];
    let current = error;
    for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
        try {
            const code = Object.getOwnPropertyDescriptor(current, 'code');
            if (code !== undefined && 'value' in code && typeof code.value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code.value))
                codes.push(code.value);
            const cause = Object.getOwnPropertyDescriptor(current, 'cause');
            if (cause === undefined || !('value' in cause))
                break;
            current = cause.value;
        }
        catch {
            break;
        }
    }
    return Object.freeze(codes);
}
function findMembershipError(error) {
    let current = error;
    for (let depth = 0; depth < 5; depth++) {
        if (current instanceof MembershipApiError)
            return current;
        if (!(current instanceof Error))
            return undefined;
        try {
            const descriptor = Object.getOwnPropertyDescriptor(current, 'cause');
            if (descriptor === undefined || !('value' in descriptor))
                return undefined;
            current = descriptor.value;
        }
        catch {
            return undefined;
        }
    }
    return undefined;
}
// Provider text can contain request data. Forward its parsed class and observed facts only.
const providerMessages = Object.freeze({
    AUTH: '模型服务拒绝了供应商凭据',
    QUOTA: '模型供应商额度不足',
    RATE_LIMIT: '模型服务暂时限流',
    INVALID_REQUEST: '模型服务拒绝了本次请求参数',
    CONTEXT_WINDOW_EXCEEDED: '本次请求超过模型的上下文容量',
    SERVER: '模型服务返回了服务端错误',
    MALFORMED_RESPONSE: '模型回答格式不完整',
    STREAM_CLOSED: '模型回答未收完',
    EMPTY_RESPONSE: '模型服务返回了空回答',
    TRANSPORT: '与模型服务的连接中断',
    UNSUPPORTED_CONTENT: '模型不支持这项输入内容',
    REQUEST_EXTENSION: '模型请求扩展处理失败',
    UNSUPPORTED_REASONING_EFFORT: '模型不支持当前推理强度',
});
function sanitizedError(error) {
    if (error instanceof Error && error.name === 'AbortError') {
        return new LlmError('Membership DeepSeek Messages request aborted', 'ABORTED');
    }
    if (error instanceof LlmError && error.code === 'ABORTED') {
        return new LlmError('Membership DeepSeek Messages request aborted', 'ABORTED');
    }
    if (error instanceof LlmError && error.code === 'TIMEOUT') {
        return new LlmError('Membership DeepSeek Messages request timed out', 'TIMEOUT');
    }
    if (error instanceof LlmError && error.code === 'UPSTREAM_INBAND_ERROR') {
        // 服务端契约：响应头已提前 200，上游非 2xx、额度拒绝、响应头超时、idle 超时与结算失败都只以带内 error 出现。
        // 保留类型与上游状态供调用方只读核对原请求，不转发任何上游文本。
        const status = typeof error.failure?.status === 'number' ? error.failure.status : undefined;
        return new LlmError('上游在带内返回错误，原请求状态待核对。', 'UPSTREAM_INBAND_ERROR', {
            ...status === undefined ? {} : { status },
        });
    }
    const membership = findMembershipError(error);
    if (membership instanceof MembershipRequestBudgetError) {
        const parts = membership.parts;
        const sizes = parts ? `；系统 ${parts.systemBytes}、对话及工具结果 ${parts.historyBytes}、工具定义 ${parts.toolsBytes}、其他 ${parts.otherBytes} 字节` : '';
        return new LlmError(`请求超出发送前的输入预算（估计 ${membership.inputTokensEstimate}，上限 ${membership.inputBudget}`
            + `${membership.serializedBytes === undefined ? '' : `，请求 ${membership.serializedBytes} 字节`}${sizes}）`, REQUEST_INPUT_BUDGET_EXCEEDED_CODE);
    }
    if (membership !== undefined) {
        const safe = copyMembershipApiDiagnostic(new MembershipApiError(membership.code, membership.status, membership.details), membership);
        const status = getMembershipApiDiagnostic(safe)?.httpStatus;
        const code = safe.message.split(' ', 1)[0]; // The SDK has already removed unrecognized upstream codes.
        return Object.assign(safe, { failure: Object.freeze({ code, message: safe.message, status }) });
    }
    if (error instanceof LlmError && error.failure.code === error.code
        && (Object.hasOwn(providerMessages, error.code)
            || /^HTTP_[1-5][0-9]{2}$/u.test(error.code) && error.failure.status === Number(error.code.slice(5)))) {
        const { status, providerRetryAfterMs } = error.failure;
        // Upstream credentials and quota are distinct from the member account. A provider context
        // rejection is already dispatched; only the local pre-dispatch budget error may start compaction.
        const code = ['AUTH', 'QUOTA', 'CONTEXT_WINDOW_EXCEEDED'].includes(error.code) ? `PROVIDER_${error.code}` : error.code;
        return new LlmError(providerMessages[error.code] ?? `模型服务返回 HTTP ${status}`, code, {
            status, providerRetryAfterMs,
        });
    }
    return new MembershipApiError('MEMBERSHIP_DIRECT_STREAM_FAILED', 502);
}
export function sanitized(error) {
    const source = getMembershipPhaseDiagnostic(error) === undefined ? findMembershipError(error) ?? error : error;
    return copyMembershipPhaseDiagnostic(sanitizedError(error), source);
}
function usageError(error, call, usage) {
    const diagnosticSource = findMembershipError(error) ?? error;
    if (error instanceof MembershipApiError) {
        return copyMembershipApiDiagnostic(new MembershipApiError(error.code, error.status, {
            requestId: call.requestId,
            authorizationId: call.authorizationId,
            idempotencyKey: call.idempotencyKey,
            usage: structuredClone(usage),
        }), diagnosticSource);
    }
    return copyMembershipApiDiagnostic(new MembershipApiError('MEMBERSHIP_USAGE_PERSISTENCE_FAILED', 500, {
        requestId: call.requestId,
        authorizationId: call.authorizationId,
        idempotencyKey: call.idempotencyKey,
        usage: structuredClone(usage),
    }), diagnosticSource);
}
/** Membership lifecycle decorator around the native Messages adapter. */
class MembershipMessagesAdapter extends LlmAdapter {
    native;
    binding;
    metadata;
    constructor(native, binding) {
        super();
        this.native = native;
        this.binding = binding;
        if (native.messagesFetch !== undefined)
            throw new Error('MEMBERSHIP_NATIVE_TRANSPORT_CONFLICT');
        if (binding.client.directKeyEndpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT) {
            throw new Error('MEMBERSHIP_MESSAGES_CLIENT_REQUIRED');
        }
        this.metadata = new DeepSeekAdapter({ ...native, imageTransport: 'inline-only' });
    }
    providerInfo(provider) { return this.metadata.providerInfo(provider); }
    providerRetryPolicy() { return noRetry; }
    imageRequestPricing(provider, model) { return this.metadata.imageRequestPricing(provider, model); }
    listModels(provider) { return this.metadata.listModels(provider); }
    async resolveModel(provider, model, signal) {
        return this.metadata.resolveModel(provider, model, signal);
    }
    bind() {
        const { client, proxyClient } = this.binding;
        const session = client.resolveDirectSession();
        let proxyMode = false;
        let proxyRequestId;
        const connection = {
            ...this.native.options(),
            baseURL: PUBLIC_BASE_URL,
            retryPolicy: noRetry,
        };
        const resolve = createMembershipResolver(client);
        const providerFetch = this.binding.providerFetch ?? globalThis.fetch;
        let call;
        let dispatched = false;
        let usageObserved = false;
        let usageDurable = false;
        let settlementAttempted = false;
        let finalUsage;
        let stale;
        let extensionFailure;
        let rawUsage = {};
        let rawUsageObserved = false;
        let rawUsageConflict = false;
        let assertProviderCurrent;
        let onPhase;
        let responseReceived = false;
        let bodyPhase;
        const responseStop = new AbortController();
        let responseClosed = false;
        // R69 UR-14: what this attempt reached, for the main-turn's automatic retry (check-the-original).
        const attemptFacts = { sendingMarked: false, providerContacted: false, responseStatus: undefined,
            usageObserved: false, billing: undefined, code: undefined,
            usageAuthority: 'unknown' };
        const onAttemptFacts = this.binding.onAttemptFacts;
        const phaseOptions = () => {
            const requestId = call?.requestId ?? proxyRequestId;
            return {
                onPhase,
                ...requestId === undefined ? {} : { requestId },
                ...call === undefined ? {} : { billingAttemptId: call.billingAttemptId },
            };
        };
        const check = (signal) => {
            responseStop.signal.throwIfAborted();
            client.assertDirectSession(session, signal);
            assertProviderCurrent?.();
        };
        const adapter = new DeepSeekAdapter({
            ...this.native,
            options: () => connection,
            resolveAuth: async () => { throw new Error('MEMBERSHIP_PROVIDER_AUTH_BYPASS'); },
            onMessagesUsageEvidence: async (event) => {
                attemptFacts.messageStopReceived = event.source === 'message_stop';
                // Native parsing awaits this callback: exclude durable usage I/O from body timing.
                bodyPhase?.finish();
                bodyPhase = undefined;
                if (!proxyMode) {
                    if (call === undefined)
                        throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409);
                    await call.recordMessagesUsageEvidence(event);
                }
                if (event.usagePresent && event.usage !== null && typeof event.usage === 'object' && !Array.isArray(event.usage)) {
                    // Evidence has already passed the SDK's bounded plain-JSON validator.
                    const merged = { ...rawUsage, ...structuredClone(event.usage) };
                    const completeInputTotals = [rawUsage.input_tokens, rawUsage.cache_read_input_tokens,
                        merged.input_tokens, merged.cache_read_input_tokens].every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000);
                    // Complete miss/hit buckets may be reclassified without reducing their total.
                    if (completeInputTotals && merged.input_tokens + merged.cache_read_input_tokens
                        < rawUsage.input_tokens + rawUsage.cache_read_input_tokens)
                        rawUsageConflict = true;
                    for (const field of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'reasoning_tokens']) {
                        if (!Object.hasOwn(event.usage, field))
                            continue;
                        const next = event.usage[field], prior = rawUsage[field];
                        const compareInputTotal = completeInputTotals && (field === 'input_tokens' || field === 'cache_read_input_tokens');
                        if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < 0 || next > 1_000_000_000
                            || prior !== undefined && next < prior && !compareInputTotal)
                            rawUsageConflict = true;
                    }
                    rawUsage = merged;
                    rawUsageObserved = true;
                }
                bodyPhase = beginMembershipPhase('response_body', phaseOptions());
            },
            requireCompleteUsage: true,
            imageTransport: 'inline-only',
            onExtensionsUnaccepted: (event) => { extensionFailure ??= event.error; },
            prepareExtensions: async (request) => {
                check(request.signal);
                const prepared = await this.native.prepareExtensions(request);
                check(request.signal);
                const fields = normalizeDirectSessionLogBody(prepared.fields, { platformOrigin: session.platformBaseUrl, memberId: session.memberId });
                return { ...prepared, fields, accept: () => prepared.accept(fields) };
            },
            messagesFetch: async (request) => {
                if (dispatched)
                    throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409);
                dispatched = true;
                const signal = AbortSignal.any([request.signal, responseStop.signal]);
                check(signal);
                const context = nativeContext(request.options, this.binding);
                const observer = this.binding.onMembershipPhase;
                onPhase = (event) => {
                    recordMembershipPhase(request.options, event);
                    return observer?.(event, request.options, context);
                };
                const recovery = this.binding.getRecoveryRequest?.(request.options, context);
                // R69 UR-14 (option a): the step's request identity, minted before its first billing call.
                const identity = recovery === undefined ? this.binding.getRequestIdentity?.(request.options, context) : undefined;
                attemptFacts.requestId = recovery?.requestId ?? identity?.requestId;
                check(signal);
                if (request.endpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT
                    || request.connection.baseURL !== PUBLIC_BASE_URL) {
                    throw new MembershipApiError('MEMBERSHIP_MODEL_ORIGIN_INVALID', 400);
                }
                const body = asPayload(request.payload, request);
                const account = await client.accountState({ ...phaseOptions(), session, signal });
                const origin = account.key.origin;
                if (origin !== 'platform_proxy' && origin !== 'managed' && origin !== 'imported' && origin !== null) {
                    throw new MembershipApiError('MEMBERSHIP_ACCOUNT_CONTRACT_INVALID', 502);
                }
                proxyMode = origin === 'platform_proxy';
                attemptFacts.usageAuthority = proxyMode ? 'server_proxy' : 'client_reported';
                if (this.binding.requirePlatformProxy && !proxyMode)
                    throw new MembershipApiError('MEMBERSHIP_CALL_MODE_MISMATCH', 409);
                if (proxyMode && proxyClient === undefined)
                    throw new MembershipApiError('MEMBERSHIP_PROXY_CLIENT_REQUIRED', 412);
                if (proxyMode && recovery !== undefined)
                    throw new MembershipApiError('PROXY_ORIGINAL_RECOVERY_UNSUPPORTED', 409);
                // Server-proxy settlement must not reserve or consume the direct-key billing path.
                if (!proxyMode && this.binding.providerAdmission !== undefined) {
                    assertProviderCurrent = await observeMembershipPhase('provider_admission', () => this.binding.providerAdmission.reserve(context, signal), phaseOptions());
                    check(signal);
                }
                const images = retainedImages(request.options);
                const prices = deepSeekImageRequestPricing(request.connection, request.options.model).priceImages(images);
                if (prices.length !== images.length)
                    throw new MembershipApiError('IMAGE_USAGE_ESTIMATE_REQUIRED', 422);
                const trustedImageEstimate = {
                    occurrences: images.length,
                    visualTokens: prices.reduce((total, price) => total + price.visualTokens, 0),
                };
                if (proxyMode) {
                    if (!proxyMessagesBodySupported(body))
                        throw new MembershipApiError('PROXY_TEXT_ONLY', 400);
                    if (responseClosed)
                        throw new MembershipApiError('MEMBERSHIP_REQUEST_ABORTED', 499);
                    const proxyFetch = proxyClient.createMessagesFetch(() => context, (event) => {
                        proxyRequestId = event.requestId;
                        attemptFacts.requestId = event.requestId;
                        if (event.stage === 'sending' || event.stage === 'dispatched')
                            attemptFacts.sendingMarked = true;
                        if (event.stage === 'dispatched')
                            attemptFacts.providerContacted = true;
                        if (event.status !== undefined)
                            attemptFacts.responseStatus = event.status;
                    });
                    const providerPhase = beginMembershipPhase('provider_fetch', phaseOptions());
                    try {
                        const received = beginRequestTransport(request.options, 'membership-fetch', request.payload);
                        const response = await proxyFetch(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, {
                            method: 'POST', body: request.payload, headers: copiedHeaders(request.headers), signal,
                            credentials: 'omit', redirect: 'error',
                        });
                        check(signal);
                        const responseRequestId = response.headers.get('x-horizon-request-id');
                        if (!responseRequestId || proxyRequestId !== undefined && responseRequestId !== proxyRequestId) {
                            throw new MembershipApiError('PROXY_DISPATCH_ACK_INVALID', 502);
                        }
                        proxyRequestId = responseRequestId;
                        attemptFacts.requestId = responseRequestId;
                        attemptFacts.responseStatus = response.status;
                        received(response);
                        providerPhase.finish(response.status);
                        responseReceived = true;
                        bodyPhase = beginMembershipPhase('response_body', phaseOptions());
                        return response;
                    }
                    catch (error) {
                        providerPhase.error(error);
                        throw error;
                    }
                }
                const resolved = await resolve({ maxTokens: body.max_tokens, baseURL: request.connection.baseURL }, {
                    model: body.model,
                    maxTokens: body.max_tokens,
                    messages: body.messages,
                    ...Array.isArray(body.tools) ? { tools: body.tools } : {},
                }, { signal, session, nativeContext: context, finalPayload: body, trustedImageEstimate,
                    ...recovery === undefined ? {} : { recovery }, ...identity === undefined ? {} : { identity }, onPhase });
                // A non-cooperative preparation may finish after local cancellation.
                // Close only that original call; never let it enter a later dispatch.
                if (responseClosed) {
                    try {
                        await resolved.cancel();
                    }
                    catch { /* Retain the original hold on uncertainty. */ }
                    resolved.apiKey = '';
                    resolved.dispose();
                    throw responseStop.signal.reason ?? new MembershipApiError('MEMBERSHIP_REQUEST_ABORTED', 499);
                }
                call = resolved;
                check(signal);
                const requestPayload = call.requestPayload;
                if (requestPayload === undefined)
                    throw new MembershipApiError('MEMBERSHIP_MESSAGES_PAYLOAD_REQUIRED', 412);
                const headers = copiedHeaders(request.headers);
                headers.set('x-api-key', call.apiKey);
                headers.set('x-deepseek-harness-user-id', call.userId);
                call.apiKey = '';
                attemptFacts.sendingMarked = true;
                await call.markSending();
                check(signal);
                const providerPhase = beginMembershipPhase('provider_fetch', phaseOptions());
                try {
                    const init = {
                        method: 'POST',
                        body: requestPayload,
                        headers,
                        signal,
                        credentials: 'omit',
                        redirect: 'error',
                    };
                    signal.throwIfAborted();
                    const received = beginRequestTransport(request.options, 'membership-fetch', requestPayload);
                    attemptFacts.providerContacted = true;
                    const response = await providerFetch(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, init);
                    attemptFacts.responseStatus = response.status;
                    received(response);
                    try {
                        check(signal);
                    }
                    catch (error) {
                        // Keep consuming the original response for durable billing evidence, but never
                        // expose late chunks to the replacement account. Other failures stop the body.
                        if (!(error instanceof MembershipApiError && error.code === 'MEMBERSHIP_ACCOUNT_MISMATCH'))
                            throw error;
                        stale ??= error;
                    }
                    providerPhase.finish(response.status);
                    responseReceived = true;
                    bodyPhase = beginMembershipPhase('response_body', phaseOptions());
                    return response;
                }
                catch (error) {
                    providerPhase.error(error);
                    if (error instanceof MembershipApiError || error instanceof Error && error.name === 'AbortError')
                        throw error;
                    // The public error stays code-only; the retry policy needs the connect-phase cause to prove "not sent".
                    attemptFacts.transportCauseCodes = transportCauseCodes(error);
                    throw copyMembershipApiDiagnostic(new MembershipApiError('MEMBERSHIP_PROVIDER_TRANSPORT_FAILED', 502), error);
                }
            },
        });
        const checkResponse = (signal) => {
            try {
                check(signal);
            }
            catch (error) {
                if (!(error instanceof MembershipApiError && error.code === 'MEMBERSHIP_ACCOUNT_MISMATCH'))
                    throw error;
                stale ??= error;
            }
        };
        const readResponse = async function* (source, parent) {
            const iterator = source[Symbol.asyncIterator]();
            let done = false;
            let lastProgress = performance.now();
            let idleTimer;
            let recovery;
            let recoveryTimer;
            const stopParent = () => responseStop.abort(parent?.reason ?? new LlmError('Membership request aborted', 'ABORTED'));
            parent?.addEventListener('abort', stopParent, { once: true });
            if (parent?.aborted)
                stopParent();
            const resetIdle = () => {
                clearTimeout(idleTimer);
                lastProgress = performance.now();
                idleTimer = setTimeout(() => responseStop.abort(new MembershipApiError('MEMBERSHIP_RESPONSE_NO_PROGRESS', 504)), 600_000);
            };
            resetIdle();
            // Existing SDK GET validates the same request, captured owner and billing
            // contract. A successful status read is evidence, never content progress.
            const checkTimer = setInterval(() => {
                if (responseClosed || responseStop.signal.aborted)
                    return;
                try {
                    checkResponse(parent);
                }
                catch (error) {
                    responseStop.abort(error);
                    return;
                }
                const originalRequestId = proxyMode ? proxyRequestId : call?.requestId;
                if (performance.now() - lastProgress < 60_000 || originalRequestId === undefined || recovery !== undefined)
                    return;
                const reader = new AbortController();
                recovery = reader;
                const timer = setTimeout(() => reader.abort(new MembershipApiError('MEMBERSHIP_READ_ABORTED', 504)), 15_000);
                recoveryTimer = timer;
                const readOriginal = proxyMode
                    ? proxyClient.recover(originalRequestId, { signal: AbortSignal.any([reader.signal, responseStop.signal]) })
                    : client.recoverRequest(originalRequestId, {
                        session, signal: AbortSignal.any([reader.signal, responseStop.signal]),
                        ...phaseOptions(), onPhase: (event) => {
                            if (!responseClosed && !responseStop.signal.aborted && !reader.signal.aborted)
                                onPhase?.(event);
                        },
                    });
                void readOriginal.then((status) => {
                    if (responseClosed || responseStop.signal.aborted || reader.signal.aborted)
                        return;
                    checkResponse(parent);
                    const terminal = proxyMode
                        ? 'settlementStatus' in status && (status.settlementStatus === 'finalized' || ['cancelled', 'expired', 'settled'].includes(status.status))
                        : 'usage' in status && (status.usage !== null || ['cancelled', 'expired', 'settled'].includes(status.authorization.status));
                    if (terminal)
                        responseStop.abort(new MembershipApiError('MEMBERSHIP_RESPONSE_RECONCILIATION_REQUIRED', 409));
                }).catch((error) => {
                    if (responseClosed || responseStop.signal.aborted)
                        return;
                    try {
                        checkResponse(parent);
                    }
                    catch (stale) {
                        responseStop.abort(stale);
                        return;
                    }
                    // A failed read cannot prove the model failed; revoked identity can.
                    if (error instanceof MembershipApiError && [401, 403].includes(error.status))
                        responseStop.abort(error);
                }).finally(() => {
                    clearTimeout(timer);
                    if (recovery === reader) {
                        recovery = undefined;
                        recoveryTimer = undefined;
                    }
                });
            }, 60_000);
            try {
                checkResponse(parent);
                while (!done) {
                    if (responseReceived)
                        bodyPhase = beginMembershipPhase('response_body', phaseOptions());
                    let next;
                    let rejectStopped;
                    try {
                        checkResponse(parent);
                        next = await new Promise((resolve, reject) => {
                            rejectStopped = () => reject(responseStop.signal.reason);
                            responseStop.signal.addEventListener('abort', rejectStopped, { once: true });
                            void iterator.next().then(resolve, reject);
                        });
                        bodyPhase?.finish();
                    }
                    catch (error) {
                        bodyPhase?.error(error);
                        throw error;
                    }
                    finally {
                        if (rejectStopped !== undefined)
                            responseStop.signal.removeEventListener('abort', rejectStopped);
                        bodyPhase = undefined;
                    }
                    done = next.done === true;
                    if (!next.done) {
                        const chunk = next.value;
                        if ((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') && chunk.text.length > 0
                            || chunk.type === 'tool-call-delta' && chunk.argumentsDelta.length > 0)
                            resetIdle();
                        yield chunk;
                    }
                }
            }
            finally {
                responseClosed = true;
                clearTimeout(idleTimer);
                clearInterval(checkTimer);
                clearTimeout(recoveryTimer);
                recovery?.abort(new MembershipApiError('MEMBERSHIP_READ_ABORTED', 499));
                parent?.removeEventListener('abort', stopParent);
                if (!done) {
                    const closing = iterator.return?.();
                    if (responseStop.signal.aborted) {
                        // The original generator owns unsent cancellation and durable usage cleanup.
                        // Await that bounded cleanup before exposing the primary abort to the caller.
                        try {
                            await closing;
                        }
                        catch { /* Preserve the primary abort. */ }
                    }
                    else
                        await closing;
                }
            }
        };
        const wrap = async function* (source, signal) {
            try {
                for await (const chunk of readResponse(source, signal)) {
                    try {
                        check();
                    }
                    catch (error) {
                        stale ??= error;
                    }
                    if (extensionFailure !== undefined)
                        throw extensionFailure;
                    if (chunk.type === 'usage') {
                        usageObserved = true;
                        attemptFacts.usageObserved = true;
                        const raw = structuredClone(chunk.usage);
                        try {
                            if (rawUsageConflict || rawUsage.reasoning_tokens !== undefined
                                && (raw.outputTokens === undefined || rawUsage.reasoning_tokens > raw.outputTokens)) {
                                throw new MembershipApiError('USAGE_EVIDENCE_CONFLICT', 422);
                            }
                            if (!proxyMode) {
                                if (call === undefined)
                                    throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409);
                                const mapped = mapMessagesUsage(raw);
                                settlementAttempted = true;
                                // Completion depends on durable usage, not on the settlement network.
                                // The original outbox keeps the same request, hold and idempotency key.
                                await call.settleUsage(mapped, { deferSettlement: true });
                                finalUsage = mapped;
                                usageDurable = true;
                            }
                            else if (proxyRequestId === undefined) {
                                throw new MembershipApiError('PROXY_REQUEST_ID_REQUIRED', 409);
                            }
                        }
                        catch (error) {
                            if (!proxyMode) {
                                if (call === undefined)
                                    throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409);
                                throw usageError(error, call, raw);
                            }
                            throw error;
                        }
                    }
                    if (chunk.type === 'finish') {
                        if (proxyMode) {
                            if (!usageDurable) {
                                if (proxyRequestId === undefined)
                                    throw new MembershipApiError('PROXY_REQUEST_ID_REQUIRED', 409);
                                const result = await proxyClient.recover(proxyRequestId, { settle: true, signal });
                                if (result.requestId !== proxyRequestId || result.status !== 'settled' || result.settlementStatus !== 'finalized') {
                                    throw new MembershipApiError('PROXY_SETTLEMENT_NOT_FINAL', 409);
                                }
                                usageDurable = true;
                            }
                        }
                        else {
                            if (!usageDurable || finalUsage === undefined)
                                throw new MembershipApiError('USAGE_EVIDENCE_INCOMPLETE', 422);
                            if (call === undefined)
                                throw new MembershipApiError('REQUEST_STATE_CONFLICT', 409);
                            // Native DONE is the final-settlement boundary. A stale owner gets a durable
                            // pending result inside the SDK, never a submission under replacement credentials.
                            await call.settleUsage(finalUsage);
                        }
                    }
                    try {
                        check();
                    }
                    catch (error) {
                        stale ??= error;
                    }
                    if (stale === undefined)
                        yield chunk;
                }
                if (stale !== undefined)
                    throw stale;
            }
            catch (error) {
                // Incomplete provider frames already live in messagesUsageEvidence. They are not
                // billable usage and must not turn an UNKNOWN request into a queued usage event.
                const safe = sanitized(error);
                attemptFacts.billing ??= getMembershipApiDiagnostic(safe);
                if (safe instanceof MembershipApiError)
                    attemptFacts.code = safe.message.split(' ', 1)[0];
                else if (safe instanceof LlmError)
                    attemptFacts.code = safe.code;
                attemptFacts.usageObserved ||= rawUsageObserved;
                throw safe;
            }
            finally {
                // R69 UR-14: hand the facts to the Host (main-turn) before the call is closed.
                // Without these facts the Host never resends a request that reached the model (it treats
                // unknown as "may have been sent"), so a failure here can only make the retry more cautious.
                try {
                    onAttemptFacts?.(Object.freeze({ ...attemptFacts, usageDurable, requestId: call?.requestId ?? proxyRequestId ?? attemptFacts.requestId }));
                }
                catch { /* see above */ }
                const current = call;
                if (!proxyMode && current !== undefined && !usageDurable) {
                    if (!usageObserved) {
                        try {
                            await current.cancel();
                        }
                        catch { /* Sending or stale calls retain their hold. */ }
                    }
                    try {
                        await current.markUnknown();
                    }
                    catch { /* Preserve the original request failure. */ }
                }
                if (current !== undefined) {
                    current.apiKey = '';
                    current.dispose();
                }
                call = undefined;
            }
        };
        return { adapter, wrap, assertCurrent: check };
    }
    async prepareCall(provider, model, signal) {
        const bound = this.bind();
        const prepared = await bound.adapter.prepareCall(provider, model, signal);
        bound.assertCurrent(signal);
        let used = false;
        return {
            model: prepared.model,
            stream: (options) => {
                if (used)
                    throw new MembershipApiError('REQUEST_NOT_RESUMABLE', 409);
                used = true;
                assertNoRawFiles(options);
                return bound.wrap(prepared.stream(options), options.signal);
            },
        };
    }
    async *stream(options) {
        assertNoRawFiles(options);
        const bound = this.bind();
        yield* bound.wrap(bound.adapter.stream(options), options.signal);
    }
}
/**
 * Compose membership lifecycle handling around the native Messages adapter.
 * @param native - unchanged native serializer, translator, tool and extension dependencies.
 * @param binding - Host-owned membership client, attribution callbacks and optional provider fetch.
 * @returns an inline-image adapter with one authorization and one final Messages POST per stream.
 */
export function createMembershipDeepSeekAdapter(native, binding) {
    const direct = new MembershipMessagesAdapter(native, binding);
    return binding.requirePlatformProxy ? createPlatformMembershipAdapter(direct, native, binding) : direct;
}
