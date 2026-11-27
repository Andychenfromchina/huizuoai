/** Host composition against this release's single RC2 dependency tree. */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as Native from '@deepseek-ai/dsh-llm-deepseek';
import { createMembershipHost, createMembershipDeepSeekAdapter } from '@baishang-ai/dsh-horizon-membership-rc2';
import { createMembershipMainTurnScope } from './membership-main-turn.mjs';
import { createAutoRetryStep } from './membership-auto-retry.mjs';
import { getMembershipApiDiagnostic } from '@horizon/harness-membership';
import { createMembershipWebSearchPlugin } from './membership-web-search.mjs';
import { createMembershipOneQuestion } from './membership-one-question.mjs';
import { proxyRequestMatchesFailure, recoverProxyUsageForMember } from './membership-search-route.mjs';
import { isDeepStrictEqual } from 'node:util';
import { observeMembershipPhase } from '@horizon/harness-membership';

const AUTOMATIC_PROXY_RECOVERY_TIMEOUT_MS = 10_000;

/** Select the fixed Messages membership route before normal profile Include. */
export function createDesktopDeepSeekEntry(options) {
  if (options?.localAcceptanceMode !== undefined && options.localAcceptanceMode !== 'strict-local') {
    throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID');
  }
  const localAcceptanceMode = options?.localAcceptanceMode;
  if (!['direct_key', 'platform_proxy'].includes(options?.mode)) throw new Error('MEMBERSHIP_CALL_MODE_REQUIRED');
  if (typeof options.getSession !== 'function' || typeof options.getSessionGeneration !== 'function') {
    throw new Error('MEMBERSHIP_SESSION_PRODUCER_NOT_WIRED');
  }
  let acceptance;
  const mainTurns = createMembershipMainTurnScope(options.getSession, options.getSessionGeneration, {
    checkSessionTitle: captured => acceptance?.checkSessionTitle(captured),
    beginStream: captured => acceptance?.beginStream(captured),
    fail: captured => acceptance?.fail(captured),
    rejectAuxiliary: captured => acceptance?.rejectAuxiliary(captured),
  }, (captured, payload, event) => {
    if (localAcceptanceMode === 'strict-local' || event.phase !== 'request_recovery') return;
    captured.session.append('request/recovery', {
      sessionId: captured.session.id, turn: payload.turn, step: payload.step,
      requestId: event.requestId, ...(event.billingAttemptId ? { billingAttemptId: event.billingAttemptId } : {}),
      membershipPhases: [event],
    });
  }, Object.freeze({ createStep: () => createAutoRetryStep({ client: host.client,
    getDiagnostic: getMembershipApiDiagnostic }) }), new URL(options.platformBaseUrl).origin);
  const snapshots = new AsyncLocalStorage();
  const getSession = () => {
    const current = mainTurns.getSession(), captured = snapshots.getStore();
    if (captured && (current !== captured.session || options.getSessionGeneration() !== captured.generation)) {
      throw new Error('MEMBERSHIP_SESSION_CHANGED');
    }
    return captured?.session ?? current;
  };
  const host = createMembershipHost({
    platformBaseUrl: options.platformBaseUrl,
    apiFetch: options.apiFetch,
    dshHome: options.dshHome,
    workspaceRoot: options.workspaceRoot,
    messagesAttributionContractVersion: options.messagesAttributionContractVersion,
    getSession,
    getSessionGeneration: options.getSessionGeneration,
    ...(options.mode === 'platform_proxy' ? {} : { billingPolicyVersion: 'actual-charge-no-hold-v1' }),
    onBillingStateChanged: options.onBillingStateChanged,
  });
  acceptance = createMembershipOneQuestion(options, host.oneQuestionAllowance, mainTurns.getProviderSubject, async () => {
    const state = await host.client.accountState();
    return state.key.origin === 'platform_proxy' ? 'platform_proxy:messages' : 'direct_key:messages';
  });
  let recovery;
  async function withUsageReceiptSession(operation) {
    if (localAcceptanceMode === 'strict-local') throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
    const session = options.getSession(), generation = options.getSessionGeneration();
    if (!session?.memberId || !session.accessToken) throw new Error('MEMBERSHIP_LOGIN_REQUIRED');
    const assertCurrent = () => {
      if (options.getSession() !== session || options.getSessionGeneration() !== generation) {
        throw new Error('MEMBERSHIP_SESSION_CHANGED');
      }
    };
    assertCurrent();
    return snapshots.run(Object.freeze({ session, generation }), async () => {
      try { return await operation(); }
      finally { assertCurrent(); }
    });
  }
  return Object.freeze({
    status: 'MEMBERSHIP_MESSAGES_WIRED',
    ready: acceptance?.ready,
    assertControlledReady(ctx) { acceptance?.assertInstalled(ctx); },
    activateRootAcceptanceOnce: acceptance.activateRootAcceptanceOnce,
    directory: host.directory,
    searchPlugin: createMembershipWebSearchPlugin({ client: host.client, proxyClient: host.proxyClient, getSession,
      getSessionGeneration: options.getSessionGeneration,
      requirePlatformProxy: options.mode === 'platform_proxy',
      providerAdmission: acceptance?.providerAdmission,
    }),
    plugin: Object.freeze({
      name: 'llm-deepseek-membership', Config: Native.Config, inject: ['llm'],
      apply(ctx, config) {
        acceptance.install(ctx);
        mainTurns.install(ctx);

        let terminalRecoveryDisposed = false;
        ctx.effect(() => () => { terminalRecoveryDisposed = true; });
        ctx.provide('membershipFailedTurnRecovery', Object.freeze({
          capture(session) {
            if (localAcceptanceMode === 'strict-local') throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
            const owner = options.getSession(), generation = options.getSessionGeneration();
            const token = owner?.accessToken;
            if (!owner?.memberId || !token || session.header.accountOwner?.memberId !== owner.memberId)
              throw new Error('MEMBERSHIP_LOGIN_REQUIRED');
            const assertCurrent = () => {
              if (terminalRecoveryDisposed || options.getSession() !== owner || options.getSessionGeneration() !== generation || owner.accessToken !== token)
                throw new Error('MEMBERSHIP_SESSION_CHANGED');
            };
            return Object.freeze({ assertCurrent, async read(failure, signal) {
              assertCurrent(); signal.throwIfAborted();
              return snapshots.run(Object.freeze({ session:owner, generation }), async () => {
                const account = await host.client.accountState({ session: owner, signal });
                assertCurrent(); signal.throwIfAborted();
                if (account.key.origin === 'platform_proxy') {
                  const original = await host.requestStore.load(failure.requestId);
                  assertCurrent(); signal.throwIfAborted();
                  if (!proxyRequestMatchesFailure(original, failure, owner.memberId, session.id)) {
                    throw new Error('TERMINAL_RETRY_ORIGINAL_NOT_RECOVERABLE');
                  }
                  const state = await host.proxyClient.recover(failure.requestId, { signal });
                  assertCurrent(); signal.throwIfAborted();
                  if (state.requestId !== failure.requestId) throw new Error('TERMINAL_RETRY_ORIGINAL_NOT_RECOVERABLE');
                  const after = await host.requestStore.load(failure.requestId);
                  assertCurrent(); signal.throwIfAborted();
                  if (!proxyRequestMatchesFailure(after, failure, owner.memberId, session.id)) {
                    throw new Error('TERMINAL_RETRY_ORIGINAL_CHANGED');
                  }
                  return Object.freeze({ authorizationStatus: state.status, settlementStatus: state.settlementStatus });
                }
                const original = await host.client.readDirectRequest(failure.requestId, {signal});
                assertCurrent(); signal.throwIfAborted();
                const native = original.nativeContext;
                if (!native || native.sessionId !== session.id || !isDeepStrictEqual(native.mainTurn, failure.origin)
                    || native.purpose !== undefined || native.auxiliaryCompaction || native.auxiliaryAutoReview || native.parentOneShotTool
                    || original.hasDirectResult || original.lifecycle === 'sending' || original.lifecycle === 'usage_received')
                  throw new Error('TERMINAL_RETRY_ORIGINAL_NOT_RECOVERABLE');
                const state = await host.client.recoverRequest(failure.requestId, {signal});
                assertCurrent(); signal.throwIfAborted();
                if (state.requestId !== failure.requestId || state.usage !== null
                    || !['authorized','unknown','expired','cancelled'].includes(state.authorization.status))
                  throw new Error('TERMINAL_RETRY_ORIGINAL_NOT_RECOVERABLE');
                const after = await host.client.readDirectRequest(failure.requestId, {signal});
                assertCurrent(); signal.throwIfAborted();
                if (!isDeepStrictEqual(after, original)) throw new Error('TERMINAL_RETRY_ORIGINAL_CHANGED');
                return Object.freeze({ authorizationStatus:state.authorization.status });
              });
            } });
          }
        }));

        const connection = () => Native.resolveAdapterOptions({
          ...Native.plainOptions(config), baseURL: Native.PUBLIC_BASE_URL,
        });
        connection();
        ctx.llm.registerConfigurableProviders([
          { provider: 'deepseek-official', displayName: 'DeepSeek', configurationMode: 'managed', settingsNs: ctx.fiber.entry?.options.id ?? 'llm-deepseek-membership', settingsPath: [] },
        ]);
        Native.registerDeepSeekProvider(ctx, 'deepseek-official', {
          options: connection, providerName: 'DeepSeek',
          resolveAuth: async () => { throw new Error('MEMBERSHIP_PROVIDER_AUTH_BYPASS'); },
          discoverModels: provider => Promise.resolve(connection().models.map(model => Native.catalogModelInfo(provider, model))),
        }, nativeOptions => createMembershipDeepSeekAdapter(nativeOptions, {
          client: host.client,
          proxyClient: host.proxyClient,
          requirePlatformProxy: options.mode === 'platform_proxy',
          providerAdmission: acceptance?.providerAdmission,
          getMainTurn: mainTurns.getMainTurn,
          getAuxiliaryCompaction: mainTurns.getAuxiliaryCompaction,
          getAuxiliaryAutoReview: mainTurns.getAuxiliaryAutoReview,
          getParentOneShotTool: mainTurns.getParentOneShotTool,
          getRecoveryRequest: mainTurns.getRecoveryRequest,
          getRequestIdentity: mainTurns.getRequestIdentity,
          onAttemptFacts: facts => mainTurns.recordAttemptFacts(facts),
          onMembershipPhase: event => mainTurns.recordMembershipPhase(event),
        }));
      },
    }),
    listDirectRequests(options) { return host.client.listDirectRequests(options); },
    listProxyRequests() { return host.proxyClient.listRequests(); },
    async listMembershipRequests() {
      const owner = host.client.resolveDirectSession();
      return (await host.requestStore.list()).filter(item => item.memberId === owner.memberId
        && ['client_reported', 'server_proxy'].includes(item.usageAuthority));
    },
    readUsageReceipt(requestId) {
      return withUsageReceiptSession(() => host.client.readUsageReceipt(requestId));
    },
    replayFinalizedUsage(requestId, expectedBodySha) {
      return withUsageReceiptSession(() => host.client.replayFinalizedUsage(requestId, expectedBodySha));
    },
    /** Existing-outbox recovery after verified authentication or an explicit owner action. */
    recoverUsage: function recoverUsage() {
      if (localAcceptanceMode === 'strict-local') throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_RESTRICTED');
      const session = options.getSession(), generation = options.getSessionGeneration();
      if (!session?.memberId || !session.accessToken) throw new Error('MEMBERSHIP_LOGIN_REQUIRED');
      const assertCurrent = () => {
        if (options.getSession() !== session || options.getSessionGeneration() !== generation) {
          throw new Error('MEMBERSHIP_SESSION_CHANGED');
        }
      };
      assertCurrent();
      if (recovery && (recovery.session !== session || recovery.generation !== generation)) {
        // Reuse the running flush; only a still-current identity may start its next attempt.
        return recovery.promise.catch(() => { /* The original owner handles its failure; the next identity is checked below. */ })
          .then(() => { assertCurrent(); return recoverUsage(); });
      }
      if (!recovery) {
        const promise = snapshots.run(Object.freeze({ session, generation }), async () => {
          const signal = AbortSignal.timeout(AUTOMATIC_PROXY_RECOVERY_TIMEOUT_MS);
          const results = await recoverProxyUsageForMember({ client: host.client, proxyClient: host.proxyClient,
            memberId: session.memberId, signal, assertCurrent });
          if (results !== undefined) {
            return Object.freeze({ mode: 'platform_proxy', requests: Object.freeze(results) });
          }
          host.client.resolveDirectSession();
          return host.client.flushUsageOutbox();
        }).finally(() => { recovery = undefined; });
        recovery = { session, generation, promise };
      }
      return recovery.promise.finally(assertCurrent);
    },
  });
}
