/** Host composition against this release's single RC2 dependency tree. */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as Native from '@deepseek-ai/dsh-llm-deepseek';
import { createMembershipHost, createMembershipDeepSeekAdapter } from '@baishang-ai/dsh-horizon-membership-rc2';
import { createMembershipMainTurnScope } from './membership-main-turn.mjs';
import { createMembershipWebSearchPlugin } from './membership-web-search.mjs';
import { createMembershipOneQuestion } from './membership-one-question.mjs';
import { isDeepStrictEqual } from 'node:util';
import { observeMembershipPhase } from '@horizon/harness-membership';

/** Select the fixed Messages membership route before normal profile Include. */
export function createDesktopDeepSeekEntry(options) {
  if (options?.localAcceptanceMode !== undefined && options.localAcceptanceMode !== 'strict-local') {
    throw new Error('MEMBERSHIP_LOCAL_ACCEPTANCE_MODE_INVALID');
  }
  const localAcceptanceMode = options?.localAcceptanceMode;
  if (options?.mode !== 'direct_key') throw new Error('MEMBERSHIP_MESSAGES_DIRECT_KEY_REQUIRED');
  if (typeof options.getSession !== 'function' || typeof options.getSessionGeneration !== 'function') {
    throw new Error('MEMBERSHIP_SESSION_PRODUCER_NOT_WIRED');
  }
  let acceptance;
  const mainTurns = createMembershipMainTurnScope(options.getSession, options.getSessionGeneration, {
    checkSessionTitle: captured => acceptance?.checkSessionTitle(captured),
    beginStream: captured => acceptance?.beginStream(captured),
    fail: captured => acceptance?.fail(captured),
    rejectAuxiliary: captured => acceptance?.rejectAuxiliary(captured),
  }, async (captured, payload, assertCurrent, ctx) => {
    // Only this still-open native step can rebuild its original body without a new prompt.
    const questions = ctx.get('userQuestions');
    if (localAcceptanceMode === 'strict-local' || !questions) return undefined;
    const requestId = captured.membership.requestId;
    const membershipPhases = [];
    const phase = { requestId, billingAttemptId: captured.membership.billingAttemptId,
      onPhase: event => { if (membershipPhases.length < 128) membershipPhases.push(event); } };
    let original, state;
    try {
      const records = await observeMembershipPhase('request_recovery',
        () => host.client.listDirectRequests({ signal: payload.signal }), phase);
      assertCurrent();
      original = records.find(record => record.requestId === requestId);
      if (!original || original.lifecycle !== undefined || original.directResult !== undefined
        || original.nativeContext?.sessionId !== captured.session.id
        || !isDeepStrictEqual(original.nativeContext.mainTurn, captured.origin)
        || original.nativeContext.purpose !== undefined || original.nativeContext.auxiliaryCompaction
        || original.nativeContext.auxiliaryAutoReview || original.nativeContext.parentOneShotTool) return undefined;
      state = await host.client.recoverRequest(requestId, { ...phase, signal: payload.signal });
      assertCurrent();
    } finally {
      // The original attempt is already settled. Persist this independent query without rewriting its failure.
      captured.session.append('request/recovery', { sessionId: captured.session.id, turn: payload.turn, step: payload.step, requestId,
        ...(phase.billingAttemptId === undefined ? {} : { billingAttemptId: phase.billingAttemptId }), membershipPhases });
    }
    if (state.authorization.status !== 'authorized' || state.usage !== null
      || Date.parse(state.authorization.expiresAt) <= Date.now()) return undefined;
    const controller = new AbortController();
    const abort = () => controller.abort(payload.signal.reason);
    const invalidate = () => { try { assertCurrent(); } catch { controller.abort(); } };
    const offDisplay = ctx.on('membership-session/display-updated', invalidate);
    const offService = ctx.on('internal/service', name => { if (['membershipSession', 'agents', 'sessions'].includes(name)) invalidate(); });
    const offDispose = ctx.effect(() => () => controller.abort());
    payload.signal.addEventListener('abort', abort, { once: true });
    try {
      if (payload.signal.aborted) abort();
      const id = 'membership-recover-' + requestId;
      const answer = await questions.ask({ agent: payload.agent, signal: controller.signal, questions: [{
        id, header: '继续原任务',
        question: '是否在重新核对原授权后继续当前步骤？',
        detail: '仅继续当前任务的原请求；素材、设置和已有结果保持原关联。选择停止会保留原失败记录。',
        options: [{ label: '停止并保留结果' }, { label: '继续原请求' }],
      }] });
      controller.signal.throwIfAborted();
      assertCurrent();
      const selected = answer.answers?.filter(item => item.id === id);
      if (selected?.length !== 1 || selected[0].custom
        || selected[0].selected?.length !== 1 || selected[0].selected[0] !== '继续原请求') return undefined;
      // beginCall re-queries authoritative state after the fresh single-use payload is prepared.
      return Object.freeze({ requestId, nativeContext: original.nativeContext,
        ...(original.parentTaskId === undefined ? {} : { parentTaskId: original.parentTaskId }) });
    } finally {
      payload.signal.removeEventListener('abort', abort);
      offDisplay(); offService(); offDispose();
    }
  });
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
    dshHome: options.dshHome,
    workspaceRoot: options.workspaceRoot,
    messagesAttributionContractVersion: options.messagesAttributionContractVersion,
    getSession,
    getSessionGeneration: options.getSessionGeneration,
    billingPolicyVersion: 'actual-charge-no-hold-v1',
    onBillingStateChanged: options.onBillingStateChanged,
  });
  acceptance = createMembershipOneQuestion(options, host.oneQuestionAllowance, mainTurns.getProviderSubject);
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
    status: 'MEMBERSHIP_DIRECT_MESSAGES_WIRED',
    ready: acceptance?.ready,
    assertControlledReady(ctx) { acceptance?.assertInstalled(ctx); },
    activateRootAcceptanceOnce: acceptance.activateRootAcceptanceOnce,
    directory: host.directory,
    searchPlugin: createMembershipWebSearchPlugin({ client: host.client, getSession,
      getSessionGeneration: options.getSessionGeneration,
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
          providerAdmission: acceptance?.providerAdmission,
          getMainTurn: mainTurns.getMainTurn,
          getAuxiliaryCompaction: mainTurns.getAuxiliaryCompaction,
          getAuxiliaryAutoReview: mainTurns.getAuxiliaryAutoReview,
          getParentOneShotTool: mainTurns.getParentOneShotTool,
          getRecoveryRequest: mainTurns.getRecoveryRequest,
          onMembershipPhase: event => mainTurns.recordMembershipPhase(event),
        }));
      },
    }),
    listDirectRequests(options) { return host.client.listDirectRequests(options); },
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
          host.client.resolveDirectSession();
          return host.client.flushUsageOutbox();
        }).finally(() => { recovery = undefined; });
        recovery = { session, generation, promise };
      }
      return recovery.promise.finally(assertCurrent);
    },
  });
}
