/** Native web_search with one original-parent membership Messages attempt per query. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import z from '@deepseek-ai/schemastery';
import { membershipSearchCauseProjection, membershipSearchCauseKey, searchArgumentsDigest } from './membership-search-projection.mjs';
import * as Search from '@deepseek-ai/dsh-web-search-deepseek';
import { WebError } from '@deepseek-ai/dsh-web';
import * as Membership from '@horizon/harness-membership';
import { createMembershipResolver, mapMessagesUsage, MembershipApiError, MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT } from '@horizon/harness-membership';
import { assertNativeSearchSupportsOrigin, createProxyNativeSearchTransport, readMembershipSearchOrigin } from './membership-search-route.mjs';

const unavailable = (code, cause) => new WebError('会员联网搜索未完成：' + code + (cause ? '（' + cause + '）' : '') + '。本次不能声称已取得搜索结果。', code);
// The last resort keeps the stable code, but must not erase why the attempt failed.
const causeOf = error => [error?.name, error?.code].filter(value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)).join('/') || undefined;
const ownSeq = value => Number.isSafeInteger(value) && value >= 0;
const counter = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;

/** Host options share the existing SDK/store owner; no provider credential is accepted. */
export function createMembershipWebSearchPlugin(options) {
  const { client, proxyClient, getSession, getSessionGeneration } = options ?? {};
  if (!client || typeof getSession !== 'function' || typeof getSessionGeneration !== 'function') {
    throw unavailable('MEMBERSHIP_SEARCH_HOST_REQUIRED');
  }
  if (client.directKeyEndpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT) {
    throw unavailable('MEMBERSHIP_MODEL_ORIGIN_INVALID');
  }
  const providerFetch = options.providerFetch ?? globalThis.fetch;
  const searchScopes = new AsyncLocalStorage();
  const resolve = createMembershipResolver(client);
  return Object.freeze({
    name: 'web-search-deepseek-membership', Config: z.object({
      model: z.string().default(Search.DEEPSEEK_DEFAULT_MODEL).volatile(),
      maxTokens: z.number().step(1).min(1).default(Search.DEEPSEEK_DEFAULT_MAX_TOKENS).volatile(),
      maxUses: z.number().step(1).min(1).default(Search.DEEPSEEK_DEFAULT_MAX_USES).volatile(),
    }),
    inject: ['web', 'agents', 'sessions', 'sessionProjections'],
    apply(ctx, config) {
      ctx.sessionProjections.register(membershipSearchCauseProjection);
      function capture(exec) {
        const owner = getSession(), generation = getSessionGeneration();
        const member = client.resolveDirectSession();
        const agent = exec.agent, session = agent?.session;
        const agents = ctx.agents, sessions = ctx.sessions, projections = ctx.sessionProjections;
        const registrations = ['web', 'agents', 'sessions', 'sessionProjections'].map(name => {
          const impl = ctx.reflect._getImpl(name); return { name, impl, value: impl?.value };
        });
        const boundary = session && projections.stateOf(session, 'turnBoundary');
        if (!agent || agents.currentInitiator() !== agent || agents.get(agent.id) !== agent
          || sessions.get(session.id) !== session || !boundary || !ownSeq(boundary.openTurnStartSeq)
          || !Number.isSafeInteger(boundary.lastTurn) || boundary.lastTurn <= 0
          || boundary.lastStepBoundary?.kind !== 'start'
          || !ownSeq(boundary.lastStepBoundary.seq) || boundary.lastStepBoundary.seq < boundary.openTurnStartSeq
          || !session.isOwnSeq(boundary.openTurnStartSeq) || !session.isOwnSeq(boundary.lastStepBoundary.seq)
          || session.header?.accountOwner?.memberId !== member.memberId
          || session.header.accountOwner.platformOrigin !== member.platformBaseUrl) {
          throw unavailable('MEMBERSHIP_SEARCH_PARENT_REQUIRED');
        }
        const header = session.header;
        const mainTurn = Object.freeze({ sessionId: session.id, turn: boundary.lastTurn,
          turnStartSeq: boundary.openTurnStartSeq, stepStartSeq: boundary.lastStepBoundary.seq });
        const scope = { owner, generation, member, agent, session, exec, closed: false, mainTurn, auxiliaryWebSearch: undefined,
          assertCurrent() {
            if (scope.closed || getSession() !== owner || getSessionGeneration() !== generation
              || agent.session !== session || session.header !== header || agents.get(agent.id) !== agent
              || sessions.get(session.id) !== session || agents.currentInitiator() !== agent
              || header.accountOwner?.memberId !== member.memberId || header.accountOwner?.platformOrigin !== member.platformBaseUrl
              || registrations.some(({ name, impl, value }) => ctx.reflect._getImpl(name) !== impl || impl?.value !== value)) {
              throw unavailable('MEMBERSHIP_SEARCH_PARENT_CHANGED');
            }
            const current = projections.stateOf(session, 'turnBoundary');
            if (current?.openTurnStartSeq !== mainTurn.turnStartSeq || current.lastTurn !== mainTurn.turn
              || current.lastStepBoundary?.kind !== 'start' || current.lastStepBoundary.seq !== mainTurn.stepStartSeq) {
              throw unavailable('MEMBERSHIP_SEARCH_PARENT_CHANGED');
            }
            client.assertDirectSession(member);
            if (scope.auxiliaryWebSearch && !isDeepStrictEqual(readToolCause(scope), scope.auxiliaryWebSearch)) {
              throw unavailable('MEMBERSHIP_SEARCH_PARENT_CHANGED');
            }
          },
        };
        scope.assertCurrent();
        return scope;
      }
      function readToolCause(scope) {
        const { exec, session, mainTurn } = scope;
        const state = ctx.sessionProjections.stateOf(session, membershipSearchCauseKey);
        if (!state || state.sessionId !== session.id || state.inheritedEventCount !== session.inheritedEventCount
          || state.turn?.seq !== mainTurn.turnStartSeq || state.turn.number !== mainTurn.turn
          || state.step?.seq !== mainTurn.stepStartSeq) throw unavailable('MEMBERSHIP_SEARCH_PARENT_REQUIRED');
        const roots = state.roots.filter(call => call.id === exec.rootCallId), root = roots[0];
        if (roots.length !== 1 || root.seq <= state.step.seq || !session.isOwnSeq(root.seq)) {
          throw unavailable('MEMBERSHIP_SEARCH_TOOL_AMBIGUOUS');
        }
        const matchesArguments = call => call.name === exec.name
          && call.argumentsDigest !== null && call.argumentsDigest === searchArgumentsDigest(exec.arguments);
        let callSeq = root.seq;
        if (exec.parent === undefined) {
          if (exec.callId !== exec.rootCallId || !matchesArguments(root)) throw unavailable('MEMBERSHIP_SEARCH_TOOL_MISMATCH');
        } else {
          const seen = new Set();
          let id = exec.callId, before = Number.POSITIVE_INFINITY;
          while (id !== exec.rootCallId) {
            if (seen.has(id)) throw unavailable('MEMBERSHIP_SEARCH_TOOL_AMBIGUOUS');
            seen.add(id);
            const matches = state.dispatches.filter(call => call.id === id), current = matches[0];
            if (matches.length !== 1 || current.rootCallId !== exec.rootCallId || current.seq <= root.seq
              || current.seq >= before || !session.isOwnSeq(current.seq)) throw unavailable('MEMBERSHIP_SEARCH_TOOL_AMBIGUOUS');
            if (id === exec.callId) {
              if (!matchesArguments(current)) throw unavailable('MEMBERSHIP_SEARCH_TOOL_MISMATCH');
              callSeq = current.seq;
            }
            before = current.seq; id = current.parentCallId;
          }
          if (exec.callId === exec.rootCallId) throw unavailable('MEMBERSHIP_SEARCH_TOOL_MISMATCH');
        }
        return Object.freeze({ callId: String(exec.callId), rootCallId: String(exec.rootCallId),
          callSeq, rootCallSeq: root.seq, step: state.step.number, ownerTurn: mainTurn });
      }
      ctx.on('tools/execute', (exec, next) => {
        if (exec.name !== 'web_search') return next();
        const scope = capture(exec);
        return searchScopes.run(scope, async () => {
          try { scope.auxiliaryWebSearch = readToolCause(scope); scope.assertCurrent(); return await next(); }
          finally {
            try { scope.assertCurrent(); }
            finally { scope.closed = true; }
          }
        });
      }, { prepend: true });
      function scopeForSearch() {
        const scope = searchScopes.getStore();
        if (!scope) throw unavailable('MEMBERSHIP_SEARCH_PARENT_REQUIRED');
        scope.assertCurrent();
        scope.exec.signal.throwIfAborted();
        return scope;
      }
      const resolveOptions = () => ({
        baseURL: MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT.slice(0, -'/messages'.length),
        model: config.model.get(), apiVersion: Search.DEEPSEEK_DEFAULT_API_VERSION,
        maxTokens: config.maxTokens.get(), maxUses: config.maxUses.get(),
      });
      let provider;
      const directProvider = new Search.DeepSeekSearchProvider(resolveOptions, async (request, signal) => {
        const scope = scopeForSearch();
        const assertRegistration = ctx.web.captureSearchRegistration(provider);
        let checkProvider = () => {};
        const assertCurrent = () => { scope.assertCurrent(); assertRegistration(); checkProvider(); };
        if (request.endpoint !== MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT) throw unavailable('MEMBERSHIP_MODEL_ORIGIN_INVALID');
        const combinedSignal = signal === undefined ? scope.exec.signal : AbortSignal.any([scope.exec.signal, signal]);
        let call, sent = false, usageDurable = false;
        try {
          assertCurrent(); combinedSignal.throwIfAborted();
          // A trusted mode read selects the route before any direct Key resolution.
          const deliveryOrigin = await readMembershipSearchOrigin(client, scope.member, combinedSignal);
          assertNativeSearchSupportsOrigin(deliveryOrigin, unavailable);
          assertCurrent(); combinedSignal.throwIfAborted();
          const nativeContext = { sessionId: scope.session.id, auxiliaryWebSearch: scope.auxiliaryWebSearch };
          if (options.providerAdmission) {
            checkProvider = await options.providerAdmission.reserve(nativeContext, combinedSignal);
            assertCurrent(); combinedSignal.throwIfAborted();
          }
          if (typeof Membership.normalizeMembershipNativeContext !== 'function'
            || !isDeepStrictEqual(Membership.normalizeMembershipNativeContext(nativeContext), nativeContext)) {
            throw unavailable('MEMBERSHIP_SEARCH_CONTEXT_UNSUPPORTED');
          }
          const body = { ...request.body, stream: false };
          call = await resolve({ baseURL: request.endpoint.slice(0, -'/messages'.length), maxTokens: body.max_tokens }, {
            model: body.model, maxTokens: body.max_tokens, messages: body.messages, tools: body.tools,
          }, { session: scope.member, signal: combinedSignal,
            nativeContext, finalPayload: body });
          assertCurrent(); combinedSignal.throwIfAborted();
          if (typeof call.recordMessagesUsageEvidence !== 'function') throw unavailable('MEMBERSHIP_USAGE_EVIDENCE_NOT_WIRED');
          if (typeof call.requestPayload !== 'string') throw unavailable('MEMBERSHIP_FINAL_PAYLOAD_REQUIRED');
          const sealed = JSON.parse(call.requestPayload);
          if (sealed.stream !== false || sealed.model !== body.model) throw unavailable('MEMBERSHIP_FINAL_PAYLOAD_INVALID');
          scope.session.append('web/deepseek-search-llm-request', { endpoint: request.endpoint,
            apiVersion: request.apiVersion, body: sealed });
          const headers = { 'x-api-key': call.apiKey, 'anthropic-version': request.apiVersion,
            'content-type': 'application/json', accept: 'application/json' };
          call.apiKey = '';
          await call.markSending();
          assertCurrent(); combinedSignal.throwIfAborted();
          sent = true;
          const response = await providerFetch(MEMBERSHIP_DEEPSEEK_MESSAGES_ENDPOINT, {
            method: 'POST', headers, body: call.requestPayload, signal: combinedSignal,
            credentials: 'omit', redirect: 'error',
          });
          const payload = await response.json();
          const usagePresent = payload !== null && typeof payload === 'object' && Object.hasOwn(payload, 'usage');
          const usage = usagePresent ? payload.usage : undefined;
          // Preserve original counters/presence before any mapping, owner check or link parsing.
          await call.recordMessagesUsageEvidence({ source: 'response', usagePresent, usage });
          if (!response.ok) throw unavailable('MEMBERSHIP_SEARCH_PROVIDER_FAILED');
          if (!usagePresent || usage === null || typeof usage !== 'object'
            || !['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].every(key => Object.hasOwn(usage, key) && counter(usage[key]))) {
            throw unavailable('USAGE_EVIDENCE_INCOMPLETE');
          }
          const mapped = mapMessagesUsage({ inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
            cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens });
          await call.settleUsage(mapped);
          usageDurable = true;
          assertCurrent(); combinedSignal.throwIfAborted();
          return payload;
        } catch (error) {
          if (error instanceof WebError) throw error;
          if (error instanceof MembershipApiError) throw unavailable(error.code);
          if (combinedSignal.aborted) throw unavailable('WEB_ABORTED');
          throw unavailable('MEMBERSHIP_SEARCH_FAILED', causeOf(error));
        } finally {
          if (call) {
            call.apiKey = '';
            if (!usageDurable) {
              if (!sent) { try { await call.cancel(); } catch {} }
              try { await call.markUnknown(); } catch {}
            }
          }
        }
      });
      const proxyProvider = new Search.DeepSeekSearchProvider(resolveOptions, async (request, signal) => {
        const scope = scopeForSearch();
        const assertRegistration = ctx.web.captureSearchRegistration(provider);
        const combinedSignal = signal === undefined ? scope.exec.signal : AbortSignal.any([scope.exec.signal, signal]);
        const nativeContext = { sessionId: scope.session.id, auxiliaryWebSearch: scope.auxiliaryWebSearch };
        let checkProvider = () => {};
        const assertCurrent = () => { scope.assertCurrent(); assertRegistration(); checkProvider(); };
        try {
          assertCurrent(); combinedSignal.throwIfAborted();
          if (await readMembershipSearchOrigin(client, scope.member, combinedSignal) !== 'platform_proxy') {
            throw unavailable('MEMBERSHIP_MODEL_ORIGIN_CHANGED');
          }
          assertCurrent(); combinedSignal.throwIfAborted();
          if (options.providerAdmission) {
            checkProvider = await options.providerAdmission.reserve(nativeContext, combinedSignal);
            assertCurrent(); combinedSignal.throwIfAborted();
          }
          if (typeof Membership.normalizeMembershipNativeContext !== 'function'
            || !isDeepStrictEqual(Membership.normalizeMembershipNativeContext(nativeContext), nativeContext)) {
            throw unavailable('MEMBERSHIP_SEARCH_CONTEXT_UNSUPPORTED');
          }
          return await createProxyNativeSearchTransport({ proxyClient,
            getNativeContext: () => { assertCurrent(); return nativeContext; }, assertCurrent,
            recordRequest: recorded => scope.session.append('web/deepseek-search-llm-request', recorded),
            unavailable,
          })(request, combinedSignal);
        } catch (error) {
          if (error instanceof WebError) throw error;
          if (error instanceof MembershipApiError) throw unavailable(error.code);
          if (combinedSignal.aborted) throw unavailable('WEB_ABORTED');
          throw unavailable('MEMBERSHIP_SEARCH_FAILED', causeOf(error));
        }
      });
      provider = Object.freeze({
        id: directProvider.id,
        available: () => directProvider.available() || Boolean(proxyClient),
        async search(request, signal) {
          const scope = scopeForSearch();
          const combinedSignal = signal === undefined ? scope.exec.signal : AbortSignal.any([scope.exec.signal, signal]);
          try {
            const origin = await readMembershipSearchOrigin(client, scope.member, combinedSignal);
            scope.assertCurrent(); combinedSignal.throwIfAborted();
            if (options.requirePlatformProxy && origin !== 'platform_proxy') throw unavailable('MEMBERSHIP_CALL_MODE_MISMATCH');
            return origin === 'platform_proxy'
              ? proxyProvider.search(request, combinedSignal)
              : directProvider.search(request, combinedSignal);
          } catch (error) {
            if (error instanceof WebError) throw error;
            if (error instanceof MembershipApiError) throw unavailable(error.code);
            if (combinedSignal.aborted) throw unavailable('WEB_ABORTED');
            throw unavailable('MEMBERSHIP_SEARCH_FAILED', causeOf(error));
          }
        },
      });
      ctx.web.registerSearchProvider(provider);
      ctx.web.registerSearchAdmission(() => {
        const scope = scopeForSearch();
        return selected => {
          scope.assertCurrent();
          if (selected !== provider) throw unavailable('MEMBERSHIP_SEARCH_PROVIDER_MISMATCH');
        };
      });
    },
  });
}
