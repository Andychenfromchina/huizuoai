/** Host-only Chat and native Messages proxy attempts. Financial usage remains entirely server-owned. */
import { membershipTransportCauseCode, MembershipApiError, MembershipRequestBudgetError, VISION_IMAGE_TOKEN_UPPER_BOUND, ACTUAL_CHARGE_NO_HOLD_POLICY, createMembershipRequestDigest, normalizeMembershipModel, canonicalJson as canonical } from './index.js';
import { omitProxySessionLogBody } from './session-log-privacy.js';
import { BoundedInterruptionQuery } from './interruption-query.js';
const version = 'chat-text-v1';
const messagesVersion = 'messages-v1';
const uuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const hex = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
function fail(code, status = 409) { throw new MembershipApiError(code, status); }
// All proxy callers in this Host share the member's single server slot, even
// across client instances or token refreshes. A tail owns the complete response.
const memberTails = new Map();
async function acquireMemberSlot(key, signal) {
    signal?.throwIfAborted();
    const previous = memberTails.get(key) ?? Promise.resolve();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => held);
    memberTails.set(key, tail);
    void tail.then(() => { if (memberTails.get(key) === tail)
        memberTails.delete(key); });
    let abort;
    try {
        if (signal) {
            await new Promise((resolve, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
                if (signal.aborted)
                    abort();
                void previous.then(resolve);
            });
        }
        else
            await previous;
        signal?.throwIfAborted();
        return release;
    }
    catch (error) {
        release(); // An aborted waiter stays behind its predecessor until it settles.
        throw error;
    }
    finally {
        if (abort)
            signal.removeEventListener('abort', abort);
    }
}
function proxyAccountBinding(caps) {
    const { platformProxyAccountId, platformProxyCredentialVersion } = caps;
    if ([platformProxyAccountId, platformProxyCredentialVersion].some(value => typeof value !== 'string' || !value.trim() || value.length > 128)) {
        fail('PROXY_CAPABILITIES_INVALID', 502);
    }
    return { platformProxyAccountId, platformProxyCredentialVersion };
}
async function digest(value) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)))), b => b.toString(16).padStart(2, '0')).join('');
}
/** Validate and project the existing Host-only call association without retaining extra fields. */
export function normalizeMembershipNativeContext(rawContext) {
    let nativeContext;
    if (rawContext !== undefined) {
        if (!object(rawContext) || Array.isArray(rawContext)
            || rawContext.sessionId !== undefined && (typeof rawContext.sessionId !== 'string' || !rawContext.sessionId.trim())
            || rawContext.purpose !== undefined && !['compaction', 'session-title'].includes(rawContext.purpose))
            fail('PROXY_NATIVE_CONTEXT_INVALID', 400);
        if (rawContext.sessionId !== undefined || rawContext.purpose !== undefined)
            nativeContext = Object.freeze({
                ...(rawContext.sessionId === undefined ? {} : { sessionId: rawContext.sessionId }),
                ...(rawContext.purpose === undefined ? {} : { purpose: rawContext.purpose }),
            });
        if (rawContext.mainTurn !== undefined) {
            const turn = object(rawContext.mainTurn);
            if (!turn || Array.isArray(rawContext.mainTurn) || typeof turn.sessionId !== 'string' || !turn.sessionId.trim()
                || turn.sessionId !== nativeContext?.sessionId || nativeContext.purpose !== undefined
                || !Number.isSafeInteger(turn.turn) || turn.turn <= 0
                || !Number.isSafeInteger(turn.turnStartSeq) || turn.turnStartSeq < 0
                || turn.stepStartSeq !== undefined && (!Number.isSafeInteger(turn.stepStartSeq) || turn.stepStartSeq < turn.turnStartSeq))
                fail('PROXY_MAIN_TURN_INVALID', 400);
            nativeContext = Object.freeze({ ...nativeContext, mainTurn: Object.freeze({
                    sessionId: turn.sessionId, turn: turn.turn, turnStartSeq: turn.turnStartSeq,
                    ...(turn.stepStartSeq === undefined ? {} : { stepStartSeq: turn.stepStartSeq }),
                }) });
        }
        if (rawContext.auxiliaryCompaction !== undefined) {
            const auxiliary = object(rawContext.auxiliaryCompaction);
            if (!auxiliary || nativeContext?.purpose !== 'compaction' || !nativeContext.sessionId
                || !uuid(auxiliary.compactionId) || !Number.isSafeInteger(auxiliary.startSeq) || auxiliary.startSeq < 0)
                fail('PROXY_AUXILIARY_COMPACTION_INVALID', 400);
            const owner = auxiliary.ownerTurn === null ? null : object(auxiliary.ownerTurn);
            if (owner !== null && (!owner || owner.sessionId !== nativeContext.sessionId
                || !Number.isSafeInteger(owner.turn) || owner.turn <= 0
                || !Number.isSafeInteger(owner.turnStartSeq) || owner.turnStartSeq < 0 || owner.turnStartSeq > auxiliary.startSeq
                || owner.stepStartSeq !== undefined && (!Number.isSafeInteger(owner.stepStartSeq)
                    || owner.stepStartSeq < owner.turnStartSeq || owner.stepStartSeq > auxiliary.startSeq)))
                fail('PROXY_AUXILIARY_COMPACTION_INVALID', 400);
            nativeContext = Object.freeze({ ...nativeContext, auxiliaryCompaction: Object.freeze({
                    compactionId: auxiliary.compactionId, startSeq: auxiliary.startSeq,
                    ownerTurn: owner === null ? null : Object.freeze({ sessionId: owner.sessionId, turn: owner.turn,
                        turnStartSeq: owner.turnStartSeq, ...(owner.stepStartSeq === undefined ? {} : { stepStartSeq: owner.stepStartSeq }) }),
                }) });
        }
        for (const [field, errorCode] of [
            ['auxiliaryAutoReview', 'PROXY_AUXILIARY_AUTO_REVIEW_INVALID'],
            ['auxiliaryWebSearch', 'PROXY_AUXILIARY_WEB_SEARCH_INVALID'],
        ]) {
            if (rawContext[field] === undefined)
                continue;
            const review = object(rawContext[field]), owner = object(review?.ownerTurn);
            if (!review || !owner || !nativeContext?.sessionId || nativeContext.purpose !== undefined
                || rawContext.mainTurn !== undefined || rawContext.auxiliaryCompaction !== undefined || rawContext.parentOneShotTool !== undefined
                || rawContext.auxiliaryAutoReview !== undefined && rawContext.auxiliaryWebSearch !== undefined
                || typeof review.callId !== 'string' || !review.callId.trim()
                || typeof review.rootCallId !== 'string' || !review.rootCallId.trim()
                || !Number.isSafeInteger(review.rootCallSeq) || review.rootCallSeq < 0
                || !Number.isSafeInteger(review.callSeq) || review.callSeq < review.rootCallSeq
                || (review.callId === review.rootCallId) !== (review.callSeq === review.rootCallSeq)
                || !Number.isSafeInteger(review.step) || review.step <= 0
                || owner.sessionId !== nativeContext.sessionId || !Number.isSafeInteger(owner.turn) || owner.turn <= 0
                || !Number.isSafeInteger(owner.turnStartSeq) || owner.turnStartSeq < 0
                || !Number.isSafeInteger(owner.stepStartSeq) || owner.stepStartSeq < owner.turnStartSeq
                || owner.stepStartSeq > review.rootCallSeq)
                fail(errorCode, 400);
            nativeContext = Object.freeze({ ...nativeContext, [field]: Object.freeze({
                    callId: review.callId, rootCallId: review.rootCallId, callSeq: review.callSeq, rootCallSeq: review.rootCallSeq, step: review.step,
                    ownerTurn: Object.freeze({ sessionId: owner.sessionId, turn: owner.turn,
                        turnStartSeq: owner.turnStartSeq, stepStartSeq: owner.stepStartSeq }),
                }) });
        }
        if (rawContext.parentOneShotTool !== undefined) {
            const tool = object(rawContext.parentOneShotTool), parent = object(tool?.parentTurn);
            if (!tool || !parent || !nativeContext?.mainTurn || nativeContext.purpose !== undefined
                || rawContext.auxiliaryCompaction !== undefined || rawContext.auxiliaryAutoReview !== undefined
                || rawContext.auxiliaryWebSearch !== undefined
                || typeof parent.sessionId !== 'string' || !parent.sessionId.trim() || parent.sessionId === nativeContext.sessionId
                || typeof tool.callId !== 'string' || !tool.callId.trim()
                || typeof tool.rootCallId !== 'string' || !tool.rootCallId.trim()
                || !Number.isSafeInteger(tool.rootCallSeq) || tool.rootCallSeq < 0
                || !Number.isSafeInteger(tool.callSeq) || tool.callSeq < tool.rootCallSeq
                || (tool.callId === tool.rootCallId) !== (tool.callSeq === tool.rootCallSeq)
                || !Number.isSafeInteger(tool.step) || tool.step <= 0
                || !Number.isSafeInteger(parent.turn) || parent.turn <= 0
                || !Number.isSafeInteger(parent.turnStartSeq) || parent.turnStartSeq < 0
                || !Number.isSafeInteger(parent.stepStartSeq) || parent.stepStartSeq < parent.turnStartSeq
                || parent.stepStartSeq > tool.rootCallSeq)
                fail('PROXY_PARENT_ONESHOT_TOOL_INVALID', 400);
            nativeContext = Object.freeze({ ...nativeContext, parentOneShotTool: Object.freeze({
                    callId: tool.callId, rootCallId: tool.rootCallId, callSeq: tool.callSeq, rootCallSeq: tool.rootCallSeq, step: tool.step,
                    parentTurn: Object.freeze({ sessionId: parent.sessionId, turn: parent.turn,
                        turnStartSeq: parent.turnStartSeq, stepStartSeq: parent.stepStartSeq }),
                }) });
        }
    }
    return nativeContext;
}
export class MembershipProxyClient {
    client;
    store;
    fetch;
    onBillingStateChanged;
    /** Bounded read-only queries for interrupted requests; one scheduler per client instance. */
    interruptionQueries;
    constructor(client, store, fetch = globalThis.fetch, onBillingStateChanged) {
        this.client = client;
        this.store = store;
        this.fetch = fetch;
        this.onBillingStateChanged = onBillingStateChanged;
    }
    async admitted(session, signal, send) {
        const release = await acquireMemberSlot(JSON.stringify([session.proxyBaseUrl, session.memberId]), signal);
        let response;
        try {
            this.check(session, signal);
            response = await send();
            this.check(session, signal);
            if (!response.body) {
                release();
                return response;
            }
            const reader = response.body.getReader();
            let finished = false, stopping, abort;
            const finish = () => {
                if (finished)
                    return;
                finished = true;
                if (abort)
                    signal.removeEventListener('abort', abort);
                try {
                    reader.releaseLock();
                }
                finally {
                    release();
                }
            };
            const stop = (reason) => stopping ??= reader.cancel(reason).catch(() => undefined).finally(finish);
            const body = new ReadableStream({
                start: (controller) => {
                    if (signal) {
                        abort = () => { controller.error(signal.reason); void stop(signal.reason); };
                        signal.addEventListener('abort', abort, { once: true });
                        if (signal.aborted)
                            abort();
                    }
                },
                pull: async (controller) => {
                    try {
                        this.check(session, signal);
                        const result = await reader.read();
                        this.check(session, signal);
                        if (finished)
                            return;
                        if (result.done) {
                            finish();
                            controller.close();
                        }
                        else
                            controller.enqueue(result.value);
                    }
                    catch (error) {
                        controller.error(error);
                        await stop(error);
                    }
                },
                cancel: reason => stop(reason),
            }, { highWaterMark: 0 }); // Do not eagerly consume a body the caller has not read.
            return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
        }
        catch (error) {
            if (response?.body && !response.body.locked)
                await response.body.cancel(error).catch(() => undefined);
            release();
            throw error;
        }
    }
    singleAttempt(getContext, send) {
        const session = this.client.resolveProxySession();
        let used = false;
        return async (url, init) => {
            if (used)
                fail('PROXY_ATTEMPT_ALREADY_USED');
            used = true;
            const signal = init?.signal ?? undefined;
            this.check(session, signal);
            // Sample the native call identity before yielding to the concurrency limiter.
            const context = normalizeMembershipNativeContext(getContext?.());
            return this.admitted(session, signal, () => send(session, signal, context, url, init));
        };
    }
    async authorize(session, signal, state, accountBinding, payload, request) {
        const authorization = object(await this.json(session, '/v1/billing/authorizations', {
            ...(state.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: state.billingPolicyVersion }),
            model: request.model, inputTokensEstimate: request.inputTokensEstimate, maxOutputTokens: state.maxOutputTokens,
            requestId: state.requestId, requestDigest: request.requestDigest,
            idempotencyKey: state.authorizationIdempotencyKey, authorizationIdempotencyKey: state.authorizationIdempotencyKey,
            usageIdempotencyKey: state.usageIdempotencyKey, provider: state.provider, endpoint: state.endpoint,
        }, signal));
        if (!authorization || !uuid(authorization.authorizationId) || authorization.status !== 'authorized'
            || typeof authorization.pricingVersion !== 'string' || !authorization.pricingVersion || authorization.pricingVersion.length > 128
            || typeof authorization.expiresAt !== 'string' || !Number.isFinite(Date.parse(authorization.expiresAt))
            || (authorization.billingPolicyVersion ?? undefined) !== state.billingPolicyVersion
            || state.billingPolicyVersion !== undefined && (authorization.billingMode !== 'actual_charge' || typeof authorization.reservedCny !== 'string'
                || !/^0(?:\.0{1,9})?$/.test(authorization.reservedCny)))
            fail('PROXY_AUTHORIZATION_INVALID', 502);
        state = { ...state, authorizationId: authorization.authorizationId,
            pricingVersion: authorization.pricingVersion, expiresAt: authorization.expiresAt,
            ...(state.billingPolicyVersion === undefined ? {} : { billingMode: authorization.billingMode }) };
        state.expectedFinalRequestDigest = await digest({
            contractVersion: request.proxyContractVersion, memberId: session.memberId, ...accountBinding,
            ...(state.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: state.billingPolicyVersion }),
            authorizationId: state.authorizationId, requestId: state.requestId,
            requestDigest: request.requestDigest, idempotencyKey: state.usageIdempotencyKey,
            pricingVersion: state.pricingVersion, model: request.model, provider: state.provider, endpoint: state.endpoint, payload
        });
        await this.store.save(state);
        this.check(session, signal);
        return state;
    }
    async acceptDispatch(session, signal, state, response, contentType, requiredContract) {
        this.check(session, signal);
        if (!response.ok) {
            const error = await this.client.proxyResponseError(response, session.accessToken, 'proxy_dispatch');
            this.check(session, signal);
            throw error;
        }
        const headers = response.headers;
        if (!headers.get('content-type')?.includes(contentType) || !response.body
            || requiredContract !== undefined && headers.get('x-horizon-contract-version') !== requiredContract
            || headers.get('x-horizon-request-id') !== state.requestId
            || headers.get('x-horizon-authorization-id') !== state.authorizationId
            || headers.get('x-horizon-usage-authority') !== 'server_proxy'
            || state.billingPolicyVersion !== undefined && headers.get('x-horizon-billing-policy-version') !== state.billingPolicyVersion
            || headers.get('x-horizon-final-request-digest') !== state.expectedFinalRequestDigest)
            fail('PROXY_DISPATCH_ACK_INVALID', 502);
        await this.store.save({ ...state, finalRequestDigest: state.expectedFinalRequestDigest });
        this.check(session, signal);
    }
    async recordUncertainDispatch(state, response) {
        await response?.body?.cancel().catch(() => undefined);
        // Retain durable sending even if recording unknown itself cannot reach disk.
        await this.store.save({ ...state, lifecycle: 'unknown' }).catch(() => undefined);
    }
    /** One closure is one dispatch attempt; native internal retries cannot obtain another hold. */
    createFetch(parentTaskId, getNativeContext) {
        return this.singleAttempt(getNativeContext, async (session, signal, nativeContext, url, init) => {
            if (String(url) !== `${session.proxyBaseUrl}/chat/completions` || init?.method !== 'POST' || typeof init.body !== 'string')
                fail('PROXY_REQUEST_INVALID', 400);
            const payload = init.body;
            let body;
            try {
                body = object(JSON.parse(payload));
            }
            catch {
                fail('PROXY_REQUEST_INVALID', 400);
            }
            if (body)
                body = omitProxySessionLogBody(body);
            const normalized = normalizeMembershipModel(body?.model);
            // chat-text-v1 uses the API canonical model, while legacy direct calls retain their old alias.
            const model = normalized === 'deepseek-flash' ? 'deepseek-v4-flash' : normalized;
            if (!body || !model || model === 'deepseek-v4-flash-vision-exp')
                fail('PROXY_TEXT_MODEL_REQUIRED', 400);
            if (body.stream !== true || object(body.stream_options)?.include_usage !== true
                || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 384000
                || !Array.isArray(body.messages) || !body.messages.length)
                fail('PROXY_REQUEST_INVALID', 400);
            for (const message of body.messages) {
                const m = object(message);
                if (!m || typeof m.role !== 'string' || 'files' in m || 'attachments' in m)
                    fail('PROXY_TEXT_ONLY', 400);
                if (m.content != null && typeof m.content !== 'string' && (!Array.isArray(m.content)
                    || m.content.some((part) => { const p = object(part); return !p || p.type !== 'text' || typeof p.text !== 'string' || Object.keys(p).some(k => k !== 'type' && k !== 'text'); })))
                    fail('PROXY_TEXT_ONLY', 400);
            }
            if (['files', 'attachments', 'modalities'].some(k => k in body))
                fail('PROXY_TEXT_ONLY', 400);
            const caps = object(await this.json(session, '/capabilities', undefined, signal));
            if (!caps || caps.contractVersion !== version || caps.provider !== 'deepseek' || !Array.isArray(caps.supported)
                || !caps.supported.includes('chat_text_stream') || caps.estimate !== 'canonical_payload_utf8_bytes_plus_1024'
                || caps.maxInputTokensEstimate !== 1000000 || caps.maxOutputTokens !== 384000 || typeof caps.endpoint !== 'string'
                || session.billingPolicyVersion !== undefined && (!Array.isArray(caps.billingPolicyVersions)
                    || !caps.billingPolicyVersions.includes(session.billingPolicyVersion))
                || typeof caps.userId !== 'string' || !/^hzm_[a-f0-9]{64}$/.test(caps.userId))
                fail('PROXY_CAPABILITIES_INVALID', 502);
            const accountBinding = proxyAccountBinding(caps);
            body.user_id = caps.userId;
            const finalPayload = JSON.stringify(body);
            let endpoint;
            try {
                endpoint = new URL(caps.endpoint);
            }
            catch {
                fail('PROXY_CAPABILITIES_INVALID', 502);
            }
            if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/chat/completions')
                || !(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)))
                fail('PROXY_CAPABILITIES_INVALID', 502);
            const inputTokensEstimate = new TextEncoder().encode(canonical(body)).byteLength + 1024;
            if (inputTokensEstimate > caps.maxInputTokensEstimate)
                fail('PROXY_REQUEST_TOO_LARGE', 413);
            const requestDigest = await createMembershipRequestDigest({ model, inputTokensEstimate, maxOutputTokens: body.max_tokens,
                requestSummary: body, provider: caps.provider, endpoint: caps.endpoint });
            let state = { usageAuthority: 'server_proxy', proxyContractVersion: version, proxyBaseUrl: session.proxyBaseUrl,
                ...(session.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: session.billingPolicyVersion }),
                memberId: session.memberId, parentTaskId, ...(nativeContext === undefined ? {} : { nativeContext }),
                requestId: crypto.randomUUID(), authorizationIdempotencyKey: crypto.randomUUID(),
                usageIdempotencyKey: crypto.randomUUID(), requestDigest, model, inputTokensEstimate, maxOutputTokens: body.max_tokens,
                provider: caps.provider, endpoint: caps.endpoint };
            this.check(session, signal);
            await this.store.save(state);
            state = await this.authorize(session, signal, state, accountBinding, body, { model, inputTokensEstimate, requestDigest, proxyContractVersion: version });
            this.check(session, signal);
            if (Date.parse(state.expiresAt) <= Date.now())
                fail('AUTHORIZATION_EXPIRED');
            state = { ...state, lifecycle: 'sending' };
            await this.store.save(state);
            this.check(session, signal);
            // Construct only the trusted headers; native telemetry and arbitrary caller headers are not billing identity.
            const headers = { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json', accept: 'text/event-stream',
                ...(state.billingPolicyVersion === undefined ? {} : { 'x-horizon-billing-policy-version': state.billingPolicyVersion }),
                'x-horizon-authorization-id': state.authorizationId, 'x-horizon-request-id': state.requestId,
                'x-horizon-request-digest': state.requestDigest, 'x-horizon-usage-idempotency-key': state.usageIdempotencyKey,
                'x-horizon-pricing-version': state.pricingVersion };
            let response;
            try {
                response = await this.fetch(`${session.proxyBaseUrl}/chat/completions`, { method: 'POST', headers,
                    body: finalPayload, signal, credentials: 'omit', redirect: 'error' });
                await this.acceptDispatch(session, signal, state, response, 'text/event-stream');
                this.check(session, signal);
                return response;
            }
            catch (error) {
                await this.recordUncertainDispatch(state, response);
                throw error;
            }
        });
    }
    /** Server-authorized Chat transport with the same durable Host request identity. */
    createChatFetch(getNativeContext, identity, onProgress, observePost) {
        return this.singleAttempt(getNativeContext, async (session, signal, nativeContext, url, init) => {
            if (!identity || ![identity.requestId, identity.authorizationIdempotencyKey, identity.usageIdempotencyKey].every(uuid)
                || String(url) !== `${session.proxyBaseUrl}/chat/completions` || init?.method !== 'POST' || typeof init.body !== 'string'
                || new Headers(init.headers).get('x-deepseek-harness-session-id') !== identity.requestId) {
                fail('PROXY_REQUEST_INVALID', 400);
            }
            let body;
            try {
                const parsed = object(JSON.parse(init.body));
                body = parsed ? omitProxySessionLogBody(parsed) : undefined;
            }
            catch {
                fail('PROXY_REQUEST_INVALID', 400);
            }
            const normalized = normalizeMembershipModel(body?.model);
            const model = normalized === 'deepseek-flash' ? 'deepseek-v4-flash' : normalized;
            if (!body || !model || !Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 384_000
                || body.stream !== true || object(body.stream_options)?.include_usage !== true
                || !Array.isArray(body.messages) || !body.messages.length)
                fail('PROXY_REQUEST_INVALID', 400);
            if (['files', 'attachments', 'modalities'].some(key => key in body))
                fail('PROXY_TEXT_ONLY', 400);
            body.model = model;
            const payload = JSON.stringify(body);
            const serializedBytes = new TextEncoder().encode(payload).byteLength;
            if (serializedBytes > 16 * 1024 * 1024)
                fail('PROXY_REQUEST_TOO_LARGE', 413);
            let inputTokensEstimate = serializedBytes + 1024;
            for (const message of body.messages) {
                if (!Array.isArray(message?.content))
                    continue;
                for (const part of message.content) {
                    const url = part?.image_url?.url;
                    if (part?.type === 'image_url' && typeof url === 'string' && /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+=*$/u.test(url)) {
                        // Base64 is ASCII transport. Keep the whole envelope and budget each decoded image.
                        inputTokensEstimate += VISION_IMAGE_TOKEN_UPPER_BOUND - url.length;
                    }
                }
            }
            if (inputTokensEstimate > 1_000_000)
                throw new MembershipRequestBudgetError(inputTokensEstimate, serializedBytes, body);
            const requestDigest = await digest({ memberId: session.memberId, body });
            let transport = { stage: 'sending', sendingAt: Date.now() };
            let state = {
                usageAuthority: 'server_proxy', proxyContractVersion: version, serverContractVersion: 'horizon-adapter-v1.1',
                proxyBaseUrl: session.proxyBaseUrl, memberId: session.memberId,
                ...(nativeContext === undefined ? {} : { nativeContext }),
                requestId: identity.requestId, authorizationIdempotencyKey: identity.authorizationIdempotencyKey,
                usageIdempotencyKey: identity.usageIdempotencyKey, requestDigest, model, inputTokensEstimate,
                maxOutputTokens: body.max_tokens, provider: 'new-api', endpoint: `${session.proxyBaseUrl}/chat/completions`,
                lifecycle: 'sending', proxyTransport: transport,
            };
            this.check(session, signal);
            await this.store.save(state);
            onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'created' }));
            onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'sending' }));
            let response;
            try {
                let received;
                if (observePost) {
                    try {
                        received = observePost({
                            model,
                            systemMessageCount: body.messages.filter((message) => object(message)?.role === 'system').length,
                            toolNames: Array.isArray(body.tools) ? body.tools.flatMap((tool) => {
                                const name = object(object(tool)?.function)?.name;
                                return typeof name === 'string' && name ? [name] : [];
                            }) : [],
                        });
                    }
                    catch { /* Optional diagnostics cannot prevent dispatch. */ }
                }
                response = await this.fetch(`${session.proxyBaseUrl}/chat/completions`, {
                    method: 'POST', headers: {
                        authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json', accept: 'text/event-stream',
                        'x-deepseek-harness-session-id': state.requestId,
                    },
                    body: payload, signal, credentials: 'omit', redirect: 'error',
                });
                try {
                    received?.(response.status);
                }
                catch { /* Preserve the actual response. */ }
                // 契约：x-horizon-phase=server_authorized 表示响应头提前发出，200 只代表服务器已受理原请求；
                // 上游真实状态只在 upstream_headers 阶段注释或带内 error 里出现，所以这里不记成 response_headers。
                const earlyAuthorized = response.headers.get('x-horizon-phase') === 'server_authorized';
                transport = { ...transport, stage: earlyAuthorized ? 'server_authorized' : 'response_headers', headersAt: Date.now(), httpStatus: response.status };
                onProgress?.(Object.freeze({ requestId: state.requestId, stage: earlyAuthorized ? 'server_authorized' : 'response_headers', status: response.status }));
                this.check(session, signal);
                if (!response.ok) {
                    const error = await this.client.proxyResponseError(response, session.accessToken, 'proxy_dispatch');
                    this.check(session, signal);
                    throw error;
                }
                const authorizationId = response.headers.get('x-horizon-authorization-id');
                const finalRequestDigest = response.headers.get('x-horizon-final-request-digest');
                if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body
                    || response.headers.get('x-horizon-request-id') !== state.requestId
                    || !uuid(authorizationId) || !hex(finalRequestDigest)
                    || response.headers.get('x-horizon-usage-authority') !== 'server_proxy')
                    fail('PROXY_DISPATCH_ACK_INVALID', 502);
                const acceptedTransport = { ...transport, stage: 'acknowledged', acknowledgedAt: Date.now() };
                state = { ...state, authorizationId: authorizationId, finalRequestDigest: finalRequestDigest };
                await this.store.save({ ...state, proxyTransport: acceptedTransport });
                transport = acceptedTransport;
                this.check(session, signal);
                onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'dispatched', status: response.status }));
                return response;
            }
            catch (error) {
                await response?.body?.cancel().catch(() => undefined);
                const causeCode = membershipTransportCauseCode(error);
                await this.store.save({ ...state, lifecycle: 'unknown', proxyTransport: {
                        ...transport, receivedTextStage: 'NO_TEXT', failedAt: Date.now(), ...(causeCode === undefined ? {} : { causeCode }),
                    } }).catch(() => undefined);
                throw error;
            }
        });
    }
    /** Record a read failure under this Chat request's accepted binding without making a network call. */
    async recordChatStreamFailure(requestId, options) {
        const session = this.client.resolveProxySession();
        if (!uuid(requestId))
            fail('PROXY_REQUEST_INVALID', 400);
        this.check(session, options.signal);
        const state = await this.store.load(requestId);
        this.check(session, options.signal);
        if (!state || state.requestId !== requestId || state.memberId !== session.memberId || state.proxyBaseUrl !== session.proxyBaseUrl
            || state.usageAuthority !== 'server_proxy' || state.serverContractVersion !== 'horizon-adapter-v1.1'
            || state.proxyContractVersion !== version)
            fail('PROXY_REQUEST_OWNER_MISMATCH');
        const { proxyTransport } = state;
        if (proxyTransport?.stage !== 'acknowledged' || proxyTransport.failedAt !== undefined)
            return;
        const causeCode = membershipTransportCauseCode(options.cause);
        const firstOutputAt = options.firstOutputAt;
        const firstTextAt = options.firstTextAt;
        const sawText = typeof firstTextAt === 'number' && Number.isSafeInteger(firstTextAt) && firstTextAt > 0;
        await this.store.save({ ...state, proxyTransport: { ...proxyTransport,
                ...(typeof firstOutputAt === 'number' && Number.isSafeInteger(firstOutputAt) && firstOutputAt > 0 ? { firstOutputAt } : {}),
                ...(options.receivedTextStage === 'NO_TEXT' && firstTextAt === undefined ? { receivedTextStage: 'NO_TEXT' } : {}),
                ...(options.receivedTextStage === 'PARTIAL_TEXT' && sawText ? { receivedTextStage: 'PARTIAL_TEXT', firstTextAt } : {}),
                failedAt: Date.now(), ...(causeCode === undefined ? {} : { causeCode }), } });
    }
    /**
     * Start or continue the bounded read-only query for an interrupted original request.
     *
     * It only reads the original request: no model POST, no upload, no submission. The plan is kept in
     * the durable request state, so a cold start inherits the remaining budget.
     * @param requestId - The original request that was interrupted.
     * @param options - The failure time and optional cancellation.
     */
    async startInterruptionQuery(requestId, options = {}) {
        const session = this.client.resolveProxySession();
        this.check(session, options.signal);
        if (!uuid(requestId))
            fail('PROXY_REQUEST_INVALID', 400);
        const state = await this.store.load(requestId);
        this.check(session, options.signal);
        if (!state || state.requestId !== requestId || state.memberId !== session.memberId
            || state.proxyBaseUrl !== session.proxyBaseUrl || state.usageAuthority !== 'server_proxy')
            fail('PROXY_REQUEST_OWNER_MISMATCH');
        const failedAt = options.failedAt ?? state.proxyTransport?.failedAt ?? Date.now();
        return this.interruptionQueryScheduler().start(session.memberId, requestId, failedAt, state.interruptionQuery);
    }
    /**
     * Stop the bounded read-only query for one original request. User stop, account switch and
     * cancellation all end the current query without touching the durable evidence.
     * @param requestId - The original request that was interrupted.
     */
    stopInterruptionQuery(requestId) {
        const session = this.client.resolveProxySession();
        if (this.interruptionQueries === undefined)
            return;
        this.interruptionQueries.cancel(session.memberId, requestId);
    }
    /** The scheduler reads the original request only; it never sends anything again. */
    interruptionQueryScheduler() {
        if (this.interruptionQueries !== undefined)
            return this.interruptionQueries;
        const readOnly = async (id) => {
            const result = await this.recover(id);
            return {
                status: result.status, settlementStatus: result.settlementStatus,
                ...(result.chargedCny === undefined ? {} : { chargedCny: result.chargedCny }),
                ...(result.eventId === undefined ? {} : { eventId: result.eventId }),
            };
        };
        const persist = async (plan) => {
            const state = await this.store.load(plan.requestId);
            if (!state || state.memberId !== plan.memberId)
                return;
            await this.store.save({ ...state, interruptionQuery: plan });
        };
        this.interruptionQueries = new BoundedInterruptionQuery(readOnly, undefined, persist);
        return this.interruptionQueries;
    }
    /** Native Messages transport; provider credentials and usage settlement stay server-owned. */
    createMessagesFetch(getNativeContext, onProgress) {
        return this.createMessagesTransport(true, getNativeContext, onProgress);
    }
    /** Native non-stream Messages request for server tools such as web_search. */
    createMessagesRequest(getNativeContext, onProgress) {
        return this.createMessagesTransport(false, getNativeContext, onProgress);
    }
    createMessagesTransport(streaming, getNativeContext, onProgress) {
        return this.singleAttempt(getNativeContext, async (session, signal, nativeContext, url, init) => {
            if (String(url) !== 'https://api.deepseek.com/anthropic/v1/messages' || init?.method !== 'POST' || typeof init.body !== 'string') {
                fail('PROXY_REQUEST_INVALID', 400);
            }
            let body;
            try {
                body = object(JSON.parse(init.body));
            }
            catch {
                fail('PROXY_REQUEST_INVALID', 400);
            }
            if (body)
                body = omitProxySessionLogBody(body);
            const normalized = normalizeMembershipModel(body?.model);
            const model = normalized === 'deepseek-flash' ? 'deepseek-v4-flash' : normalized;
            if (!body || !model || model === 'deepseek-v4-flash-vision-exp' || !Number.isSafeInteger(body.max_tokens)
                || body.max_tokens < 1 || body.max_tokens > 384_000 || body.stream !== streaming
                || !Array.isArray(body.messages) || !body.messages.length)
                fail('PROXY_REQUEST_INVALID', 400);
            const caps = object(await this.json(session, '/capabilities', undefined, signal));
            const capability = streaming ? 'messages_text_stream' : 'messages_text_nonstream';
            if (!caps || caps.contractVersion !== version || caps.messagesContractVersion !== messagesVersion
                || caps.provider !== 'deepseek' || !Array.isArray(caps.supported) || !caps.supported.includes(capability)
                || caps.estimate !== 'canonical_payload_utf8_bytes_plus_1024'
                || caps.maxInputTokensEstimate !== 1_000_000 || caps.maxOutputTokens !== 384_000
                || session.billingPolicyVersion !== undefined && (!Array.isArray(caps.billingPolicyVersions)
                    || !caps.billingPolicyVersions.includes(session.billingPolicyVersion))
                || typeof caps.messagesEndpoint !== 'string' || typeof caps.userId !== 'string' || !/^hzm_[a-f0-9]{64}$/.test(caps.userId)) {
                fail('PROXY_CAPABILITIES_INVALID', 502);
            }
            const accountBinding = proxyAccountBinding(caps);
            let endpoint;
            try {
                endpoint = new URL(caps.messagesEndpoint);
            }
            catch {
                fail('PROXY_CAPABILITIES_INVALID', 502);
            }
            if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/anthropic/v1/messages')
                || !(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))) {
                fail('PROXY_CAPABILITIES_INVALID', 502);
            }
            const metadata = object(body.metadata) ?? {};
            const upstreamBody = { ...body, metadata: { ...metadata, user_id: caps.userId } };
            const inputTokensEstimate = new TextEncoder().encode(canonical(upstreamBody)).byteLength + 1024;
            if (inputTokensEstimate > caps.maxInputTokensEstimate || body.max_tokens > caps.maxOutputTokens)
                fail('PROXY_REQUEST_TOO_LARGE', 413);
            const requestDigest = await createMembershipRequestDigest({ model, inputTokensEstimate, maxOutputTokens: body.max_tokens,
                requestSummary: upstreamBody, provider: caps.provider, endpoint: caps.messagesEndpoint });
            let state = { usageAuthority: 'server_proxy', proxyContractVersion: messagesVersion,
                proxyBaseUrl: session.proxyBaseUrl, ...(session.billingPolicyVersion == null ? {} : { billingPolicyVersion: session.billingPolicyVersion }),
                memberId: session.memberId, ...(nativeContext === undefined ? {} : { nativeContext }), requestId: crypto.randomUUID(),
                authorizationIdempotencyKey: crypto.randomUUID(), usageIdempotencyKey: crypto.randomUUID(), requestDigest,
                model, inputTokensEstimate, maxOutputTokens: body.max_tokens, provider: caps.provider, endpoint: caps.messagesEndpoint };
            this.check(session, signal);
            await this.store.save(state);
            onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'created' }));
            state = await this.authorize(session, signal, state, accountBinding, upstreamBody, { model, inputTokensEstimate, requestDigest, proxyContractVersion: messagesVersion });
            this.check(session, signal);
            onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'authorized' }));
            if (Date.parse(state.expiresAt) <= Date.now())
                fail('AUTHORIZATION_EXPIRED');
            state = { ...state, lifecycle: 'sending' };
            await this.store.save(state);
            this.check(session, signal);
            onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'sending' }));
            const headers = { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json',
                accept: streaming ? 'text/event-stream' : 'application/json',
                'x-horizon-contract-version': messagesVersion,
                ...(state.billingPolicyVersion == null ? {} : { 'x-horizon-billing-policy-version': state.billingPolicyVersion }),
                'x-horizon-authorization-id': state.authorizationId, 'x-horizon-request-id': state.requestId,
                'x-horizon-request-digest': state.requestDigest, 'x-horizon-usage-idempotency-key': state.usageIdempotencyKey,
                'x-horizon-pricing-version': state.pricingVersion };
            let response;
            try {
                onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'dispatched' }));
                response = await this.fetch(`${session.proxyBaseUrl}/messages`, { method: 'POST', headers,
                    body: JSON.stringify(upstreamBody), signal, credentials: 'omit', redirect: 'error' });
                await this.acceptDispatch(session, signal, state, response, streaming ? 'text/event-stream' : 'application/json', messagesVersion);
                this.check(session, signal);
                onProgress?.(Object.freeze({ requestId: state.requestId, stage: 'dispatched', status: response.status }));
                return response;
            }
            catch (error) {
                await this.recordUncertainDispatch(state, response);
                throw error;
            }
        });
    }
    /**
     * Read owner/origin-scoped request states, including retained final observations, without replay or settlement.
     * @param options Optional cancellation for the protected read. Omitting it preserves the same owner checks.
     * @returns Request states for the captured proxy session.
     */
    async listRequests(options = {}) {
        const session = this.client.resolveProxySession();
        this.check(session, options.signal);
        if (!this.store.list)
            fail('PROXY_REQUEST_LIST_REQUIRED', 412);
        const states = await this.store.list();
        this.check(session, options.signal);
        return states.filter(s => s.usageAuthority === 'server_proxy' && s.memberId === session.memberId && s.proxyBaseUrl === session.proxyBaseUrl);
    }
    /**
     * Read-only body recovery for one attempt: it reuses recover() for the member, original request and
     * attempt binding, then reads the retained deliverable frames. It never posts, never replays a tool
     * and never renumbers. The cursor is not committed here.
     */
    async recoverResults(requestId, options = {}) {
        const session = this.client.resolveProxySession();
        if (!uuid(requestId))
            fail('PROXY_REQUEST_INVALID', 400);
        const recovered = await this.recover(requestId, { signal: options.signal });
        if (recovered.requestId !== requestId || recovered.readOnly !== true || !uuid(recovered.attemptId))
            fail('PROXY_RESULT_BINDING_INVALID', 502);
        const state = await this.store.load(requestId);
        this.check(session, options.signal);
        if (!state || state.requestId !== requestId || state.memberId !== session.memberId)
            fail('PROXY_REQUEST_OWNER_MISMATCH');
        // A reopen continues from the persisted display cursor of this same attempt, so a batch is never
        // shown twice; a cursor that belongs to another attempt is not reused.
        const persisted = state.resultCursorAttemptId === recovered.attemptId && typeof state.resultCursor === 'number'
            && Number.isSafeInteger(state.resultCursor) ? state.resultCursor : 0;
        const afterSeq = options.afterSeq ?? persisted;
        if (!Number.isSafeInteger(afterSeq) || afterSeq < 0)
            fail('PROXY_RESULT_CURSOR_INVALID', 400);
        const path = '/requests/' + requestId + '/results?attemptId=' + recovered.attemptId + '&afterSeq=' + afterSeq;
        const raw = await this.json(session, path, undefined, options.signal);
        const value = object(raw);
        if (!value || value.requestId !== requestId || value.attemptId !== recovered.attemptId || value.readOnly !== true
            || !Array.isArray(value.frames))
            fail('PROXY_RESULT_BINDING_INVALID', 502);
        const frames = [];
        let expected = afterSeq + 1;
        let gap = false;
        for (const frame of value.frames) {
            const row = object(frame);
            if (!row || typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq) || row.seq <= afterSeq
                || typeof row.kind !== 'string' || typeof row.body !== 'string')
                fail('PROXY_RESULT_FRAME_INVALID', 502);
            // A gap stops the read and is reported as a partial body; the stored frames stay untouched.
            if (row.seq !== expected) {
                gap = true;
                break;
            }
            frames.push({ seq: row.seq, kind: row.kind, body: row.body });
            expected = row.seq + 1;
        }
        const availability = value.bodyAvailability;
        const expired = value.expired === true || availability === 'expired';
        const conflict = value.conflict === true || availability === 'conflict';
        // A receipt that claims completion while the body is expired, conflicting, partial or gapped is rejected.
        if (value.complete === true && (expired || conflict || availability === 'partial' || gap))
            fail('PROXY_RESULT_RECEIPT_CONTRADICTION', 502);
        if (expired && conflict)
            fail('PROXY_RESULT_RECEIPT_CONTRADICTION', 502);
        const complete = value.complete === true && availability === 'complete' && !gap && !expired && !conflict;
        const partial = !expired && !conflict && (availability === 'partial' || gap);
        const gapAt = gap ? expected : (typeof value.gapAt === 'number' && Number.isSafeInteger(value.gapAt) ? value.gapAt : null);
        const lastPersistedSeq = typeof value.lastPersistedSeq === 'number' && Number.isSafeInteger(value.lastPersistedSeq)
            ? value.lastPersistedSeq
            : (typeof value.watermark === 'number' && Number.isSafeInteger(value.watermark) ? value.watermark : null);
        const nextCursor = frames.length ? frames[frames.length - 1].seq : afterSeq;
        return Object.freeze({
            requestId, attemptId: recovered.attemptId, afterSeq, readOnly: true,
            frames: Object.freeze(frames), nextCursor, lastPersistedSeq, gapAt,
            complete, partial, expired, conflict,
            ...(expired ? { notice: '原文不可取回' } : {}),
        });
    }
    /**
     * Commit the cursor a consumer has actually displayed. A display failure must leave the cursor
     * untouched, so the same body is offered again on the next reopen.
     */
    async commitRecoveredCursor(requestId, attemptId, cursor, options = {}) {
        const session = this.client.resolveProxySession();
        if (!uuid(requestId) || !uuid(attemptId) || !Number.isSafeInteger(cursor) || cursor < 0)
            fail('PROXY_RESULT_CURSOR_INVALID', 400);
        const state = await this.store.load(requestId);
        this.check(session, options.signal);
        if (!state || state.requestId !== requestId || state.memberId !== session.memberId)
            fail('PROXY_REQUEST_OWNER_MISMATCH');
        // The cursor must belong to the attempt this request state currently holds, never to a caller's guess.
        if (state.proxyResult?.attemptId !== attemptId)
            fail('PROXY_RESULT_ATTEMPT_MISMATCH', 409);
        // It may never run past the last sequence the server actually persisted for that attempt.
        if (typeof options.lastPersistedSeq === 'number' && cursor > options.lastPersistedSeq)
            fail('PROXY_RESULT_CURSOR_AHEAD', 409);
        // It may never rewind a cursor already shown for the same attempt, or the same body would repeat.
        if (state.resultCursorAttemptId === attemptId && typeof state.resultCursor === 'number' && cursor < state.resultCursor) {
            fail('PROXY_RESULT_CURSOR_REWIND', 409);
        }
        await this.store.save({ ...state, resultCursor: cursor, resultCursorAttemptId: attemptId });
        this.check(session, options.signal);
    }
    /**
     * The display consumer of a recovered body. It reads from the persisted cursor and hands the frames
     * to the caller's display function; the cursor advances only after that display resolved.
     */
    async readRecoveredBody(requestId, options = {}) {
        const result = await this.recoverResults(requestId, { signal: options.signal });
        const body = {
            requestId: result.requestId, attemptId: result.attemptId, readOnly: true,
            text: result.frames.filter(frame => frame.kind === 'text').map(frame => frame.body).join(''),
            complete: result.complete, partial: result.partial, expired: result.expired, conflict: result.conflict,
            nextCursor: result.nextCursor, lastPersistedSeq: result.lastPersistedSeq, gapAt: result.gapAt,
            ...(result.notice === undefined ? {} : { notice: result.notice }),
        };
        if (options.display) {
            await options.display(body);
            await this.commitRecoveredCursor(requestId, result.attemptId, result.nextCursor, { lastPersistedSeq: result.lastPersistedSeq, signal: options.signal });
        }
        return Object.freeze(body);
    }
    /** Recover the original request. Platform Chat v1.1 only reads and retains a matching confirmed receipt.
     * @param requestId Original durable request ID.
     * @param options Cancellation and the settlement opt-in for contracts that support it.
     * @returns The validated result, or the stored final receipt when a matching pending response arrives late.
     */
    async recover(requestId, options = {}) {
        const session = this.client.resolveProxySession();
        if (!uuid(requestId))
            fail('PROXY_REQUEST_INVALID', 400);
        const state = await this.store.load(requestId);
        this.check(session, options.signal);
        if (!state || state.requestId !== requestId || state.memberId !== session.memberId || state.usageAuthority !== 'server_proxy'
            || ![version, messagesVersion].includes(state.proxyContractVersion)
            || state.proxyBaseUrl !== session.proxyBaseUrl)
            fail('PROXY_REQUEST_OWNER_MISMATCH');
        const path = `/requests/${requestId}`;
        let raw;
        try {
            raw = await this.json(session, path, undefined, options.signal);
        }
        catch (error) {
            this.check(session, options.signal);
            const transientRead = error instanceof MembershipApiError
                ? error.status === 404 || error.status === 429 || error.status >= 500 && error.status < 600
                : error instanceof TypeError || membershipTransportCauseCode(error) !== undefined;
            if (!transientRead || state.proxyContractVersion !== version || state.serverContractVersion !== 'horizon-adapter-v1.1')
                throw error;
            const confirmed = await this.storedChatSettlement(state, session, options.signal);
            if (!confirmed)
                throw error;
            this.notifyBilling(session, confirmed);
            return confirmed;
        }
        if (state.serverContractVersion === 'horizon-adapter-v1.1') {
            const value = object(raw);
            if (!value || value.contractVersion !== state.serverContractVersion || value.memberId !== session.memberId
                || value.request_id !== requestId || value.readOnly !== true || !uuid(value.authorization_id)
                || state.authorizationId !== undefined && value.authorization_id !== state.authorizationId
                || !uuid(value.attempt_id) || value.request_digest !== state.requestDigest
                || state.proxyResult !== undefined && (value.authorization_idempotency_key !== state.authorizationIdempotencyKey
                    || value.usage_idempotency_key !== state.usageIdempotencyKey)
                || !uuid(value.authorization_idempotency_key) || !uuid(value.usage_idempotency_key)
                || !hex(value.final_request_digest)
                || state.finalRequestDigest !== undefined && value.final_request_digest !== state.finalRequestDigest
                || !['authorized', 'sending', 'unknown', 'usage_received', 'settled', 'expired', 'cancelled', 'failed'].includes(value.status)
                || !['not_started', 'unknown', 'pending', 'finalized'].includes(value.settlement_status)) {
                fail('PROXY_RECOVERY_BINDING_INVALID', 502);
            }
            if (value.settlement_status === 'finalized' && (value.status !== 'settled' || !uuid(value.event_id)
                || typeof value.charged_minor !== 'string' || !/^\d+$/.test(value.charged_minor))) {
                fail('PROXY_RECOVERY_ACK_INVALID', 502);
            }
            let chargedCny;
            if (value.settlement_status === 'finalized') {
                const minor = BigInt(value.charged_minor);
                const fraction = (minor % 1000000000n).toString().padStart(9, '0').replace(/0+$/, '');
                chargedCny = `${minor / 1000000000n}${fraction ? `.${fraction}` : ''}`;
            }
            // This optional upstream identifier belongs to one attempt, not to every use of the local request ID.
            const priorAdapterId = state.proxyResult?.attemptId === value.attempt_id ? state.proxyResult?.adapterRequestId : undefined;
            const wireAdapterId = uuid(value.adapter_request_id) ? value.adapter_request_id : undefined;
            if (priorAdapterId && wireAdapterId && wireAdapterId !== priorAdapterId)
                fail('PROXY_RECOVERY_BINDING_INVALID', 502);
            const adapterRequestId = wireAdapterId ?? priorAdapterId;
            const result = Object.freeze({
                requestId, authorizationId: value.authorization_id, status: value.status,
                settlementStatus: value.settlement_status, attemptId: value.attempt_id, routeId: value.route_id,
                ...(adapterRequestId ? { adapterRequestId } : {}),
                contentStatus: value.content_status, usageStatus: value.usage_status,
                ...(value.last_cause_code === null ? {} : { causeCode: value.last_cause_code }),
                ...(value.last_outcome === null ? {} : { outcome: value.last_outcome }),
                ...(value.http_status === null ? {} : { httpStatus: value.http_status }), readOnly: true,
                ...(chargedCny === undefined ? {} : { eventId: value.event_id, chargedCny }),
            });
            const observed = { ...state, authorizationId: value.authorization_id, attemptId: value.attempt_id,
                authorizationIdempotencyKey: value.authorization_idempotency_key, usageIdempotencyKey: value.usage_idempotency_key,
                finalRequestDigest: value.final_request_digest, proxyResult: result };
            await this.store.save(observed);
            this.check(session, options.signal);
            // A concurrent read may have durably finalized this same attempt while the older GET was in flight.
            const current = state.proxyContractVersion === version && result.settlementStatus !== 'finalized'
                ? await this.storedChatSettlement(observed, session, options.signal) ?? result : result;
            this.notifyBilling(session, current);
            return current;
        }
        let result = this.validateRecovery(raw, state);
        if (options.settle && result.settlementStatus === 'pending') {
            await this.json(session, `${path}/settlement`, {}, options.signal);
            raw = await this.json(session, path, undefined, options.signal);
            result = this.validateRecovery(raw, state);
        }
        this.check(session, options.signal);
        const value = object(raw);
        // Keep the only native-context -> original billing request link, including final observations.
        // ponytail: final records stay in this existing store until an explicit retention policy exists.
        await this.store.save({ ...state, authorizationId: result.authorizationId,
            ...(state.billingPolicyVersion === undefined ? {} : { billingMode: value.billingMode }),
            pricingVersion: value.pricingVersion, ...(value.finalRequestDigest === null ? {} : { finalRequestDigest: value.finalRequestDigest }),
            proxyResult: result });
        this.check(session, options.signal);
        this.notifyBilling(session, result);
        return result;
    }
    /** Reuse only a complete read-only terminal receipt for the same original request and member session. */
    async storedChatSettlement(original, session, signal) {
        const saved = await this.store.load(original.requestId);
        this.check(session, signal);
        const receipt = saved?.proxyResult;
        if (!saved || saved.requestId !== original.requestId || saved.memberId !== session.memberId
            || saved.proxyBaseUrl !== session.proxyBaseUrl || saved.usageAuthority !== 'server_proxy'
            || original.proxyContractVersion !== version || saved.proxyContractVersion !== version
            || original.serverContractVersion !== 'horizon-adapter-v1.1' || saved.serverContractVersion !== original.serverContractVersion
            || saved.requestDigest !== original.requestDigest || !hex(saved.requestDigest)
            || !uuid(saved.authorizationId) || !uuid(saved.attemptId) || !hex(saved.finalRequestDigest)
            || original.authorizationId !== undefined && saved.authorizationId !== original.authorizationId
            || original.finalRequestDigest !== undefined && saved.finalRequestDigest !== original.finalRequestDigest
            || original.attemptId !== undefined && saved.attemptId !== original.attemptId
            || !uuid(saved.authorizationIdempotencyKey) || !uuid(saved.usageIdempotencyKey)
            || original.proxyResult !== undefined && (saved.authorizationIdempotencyKey !== original.authorizationIdempotencyKey
                || saved.usageIdempotencyKey !== original.usageIdempotencyKey)
            || receipt?.readOnly !== true || receipt.status !== 'settled' || receipt.settlementStatus !== 'finalized'
            || receipt.requestId !== original.requestId || receipt.authorizationId !== saved.authorizationId
            || receipt.attemptId !== saved.attemptId || !uuid(receipt.eventId)
            || typeof receipt.chargedCny !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(receipt.chargedCny))
            return undefined;
        return Object.freeze({ ...receipt });
    }
    /** Notify only after validated server evidence is persisted and the owner is rechecked. */
    notifyBilling(session, result) {
        if (!['pending', 'finalized'].includes(result.settlementStatus))
            return;
        try {
            void Promise.resolve(this.onBillingStateChanged?.(Object.freeze({
                memberId: session.memberId, requestId: result.requestId,
                ...(session.generation === undefined ? {} : { generation: session.generation }),
                phase: result.settlementStatus === 'finalized' ? 'settled' : 'usage_pending',
            }))).catch(() => { });
        }
        catch { /* A refresh hint cannot change the durable billing result. */ }
    }
    validateRecovery(raw, state) {
        const r = object(raw);
        if (!r || r.contractVersion !== state.proxyContractVersion || r.userId !== state.memberId || r.requestId !== state.requestId
            || r.billingPolicyVersion !== undefined && r.billingPolicyVersion !== null && r.billingPolicyVersion !== ACTUAL_CHARGE_NO_HOLD_POLICY
            || (r.billingPolicyVersion ?? undefined) !== state.billingPolicyVersion
            || state.billingPolicyVersion !== undefined && (r.billingMode !== 'actual_charge' || state.billingMode !== undefined && state.billingMode !== 'actual_charge')
            || r.requestDigest !== state.requestDigest || r.idempotencyKey !== state.usageIdempotencyKey || !uuid(r.authorizationId)
            || state.authorizationId !== undefined && r.authorizationId !== state.authorizationId
            || typeof r.pricingVersion !== 'string' || !r.pricingVersion || r.pricingVersion.length > 128
            || state.pricingVersion !== undefined && r.pricingVersion !== state.pricingVersion
            || !['authorized', 'sending', 'unknown', 'usage_received', 'settled', 'expired', 'cancelled'].includes(r.status)
            || !['not_started', 'unknown', 'pending', 'finalized'].includes(r.settlementStatus)
            || !(r.finalRequestDigest === null || hex(r.finalRequestDigest))
            || state.finalRequestDigest !== undefined && r.finalRequestDigest !== state.finalRequestDigest
            || r.finalRequestDigest !== null && state.expectedFinalRequestDigest !== undefined && r.finalRequestDigest !== state.expectedFinalRequestDigest)
            fail('PROXY_RECOVERY_BINDING_INVALID', 502);
        if (r.settlementStatus === 'finalized' && (!uuid(r.eventId) || typeof r.chargedCny !== 'string'
            || !/^\d+(?:\.\d{1,9})?$/.test(r.chargedCny) || !hex(r.finalRequestDigest)))
            fail('PROXY_RECOVERY_ACK_INVALID', 502);
        return Object.freeze({ requestId: r.requestId, authorizationId: r.authorizationId, status: r.status, settlementStatus: r.settlementStatus,
            ...(r.billingPolicyVersion === undefined ? {} : { billingPolicyVersion: r.billingPolicyVersion }),
            ...(r.settlementStatus === 'finalized' ? { eventId: r.eventId, chargedCny: r.chargedCny } : {}) });
    }
    check(expected, signal) {
        signal?.throwIfAborted();
        const current = this.client.resolveProxySession();
        if (current.memberId !== expected.memberId || current.accessToken !== expected.accessToken
            || current.proxyBaseUrl !== expected.proxyBaseUrl
            || current.generation !== expected.generation || current.billingPolicyVersion !== expected.billingPolicyVersion)
            fail('MEMBERSHIP_ACCOUNT_MISMATCH');
    }
    async json(session, path, body, signal) {
        this.check(session, signal);
        const url = path.startsWith('/v1/') ? `${new URL(session.proxyBaseUrl).origin}${path}` : `${session.proxyBaseUrl}${path}`;
        const response = await this.fetch(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'omit', redirect: 'error', signal,
            headers: { authorization: `Bearer ${session.accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            body: body === undefined ? undefined : JSON.stringify(body) });
        if (!response.ok) {
            const error = await this.client.proxyResponseError(response, session.accessToken, path === '/v1/billing/authorizations' ? 'authorize' : 'request_recovery');
            this.check(session, signal);
            throw error;
        }
        const result = await response.json().catch(() => null);
        this.check(session, signal);
        return result;
    }
}
