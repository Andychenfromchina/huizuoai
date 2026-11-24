/** Host-local attribution only; billing identity and final charges remain server-owned. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { isAgentLoopRequest, getCompactionRequestOrigin, getAutoReviewRequestOrigin, assertAutoReviewRequestCurrent, getOneShotSubagentOrigin } from '@deepseek-ai/dsh-llm';

const seq = value => Number.isSafeInteger(value) && value >= 0;

// R69 UR-14: `autoRetry.createStep()` gives each agent-loop step one request identity (minted before its
// first billing call) and the automatic retry policy (app/membership-auto-retry.mjs). No member question.
export function createMembershipMainTurnScope(getSession, getSessionGeneration, acceptance, recovery, autoRetry, platformOrigin) {
  const storage = new AsyncLocalStorage();
  const attempts = new WeakMap();
  let host;
  function current() {
    const owner = getSession(), captured = storage.getStore();
    if (captured && (owner !== captured.owner || owner?.accessToken !== captured.accessToken
      || getSessionGeneration() !== captured.generation)) throw new Error('MEMBERSHIP_TURN_OWNER_CHANGED');
    captured?.checkOrigin?.();
    // Every member read of an Agent's work passes here first. The Session's stored owner, not whoever is
    // signed in when a queued turn wakes, is the only member that work may use. The signed-in member and the
    // platform this Host was launched against are the trusted side of the comparison.
    const stored = owner && host?.get('agents')?.currentInitiator()?.session.header.accountOwner;
    if (stored && (stored.memberId !== owner.memberId || platformOrigin !== undefined && stored.platformOrigin !== platformOrigin)) {
      throw new Error('MEMBERSHIP_SESSION_OWNER_MISMATCH');
    }
    return owner;
  }
  return Object.freeze({
    getSession: current,
    recordMembershipPhase(event) {
      const captured = storage.getStore();
      if (!captured?.membership || !event.requestId) return;
      const facts = captured.membership;
      if (facts.requestId && facts.requestId !== event.requestId
        || facts.billingAttemptId && event.billingAttemptId && facts.billingAttemptId !== event.billingAttemptId) {
        facts.conflict = true;
      } else {
        facts.requestId = event.requestId;
        if (event.billingAttemptId) facts.billingAttemptId = event.billingAttemptId;
      }
    },
    getRecoveryRequest() {
      current();
      const captured = storage.getStore(), descriptor = captured?.membership?.recovery;
      if (!descriptor) return undefined;
      if (captured.membership.used) throw new Error('MEMBERSHIP_RECOVERY_ALREADY_USED');
      captured.membership.used = true;
      return descriptor;
    },
    /** R69 UR-14: the current step's request identity for the resolver (rc2 binding.getRequestIdentity). */
    getRequestIdentity() {
      current();
      return storage.getStore()?.membership?.step?.identity();
    },
    /** R69 UR-14: the outcome of an agent's current step, for the run report (UR-30). */
    getStepOutcome(agent) { return attempts.get(agent)?.membership?.step?.outcome(); },
    /** R69 UR-14: what the failed attempt reached (rc2 binding.onAttemptFacts). */
    recordAttemptFacts(facts) {
      const captured = storage.getStore();
      if (captured?.membership) captured.membership.facts = facts;
    },
    getProviderSubject() {
      current();
      return storage.getStore();
    },
    getMainTurn() {
      const captured = storage.getStore();
      if (!captured) return undefined;
      // Object identity detects logout/re-login to the same member as well as A→B.
      current();
      return captured.origin;
    },
    getAuxiliaryCompaction() {
      const captured = storage.getStore();
      if (!captured) return undefined;
      current();
      return captured.auxiliaryCompaction;
    },
    getAuxiliaryAutoReview() {
      const captured = storage.getStore();
      if (!captured) return undefined;
      current();
      return captured.auxiliaryAutoReview;
    },
    getParentOneShotTool() {
      const captured = storage.getStore();
      if (!captured) return undefined;
      current();
      return captured.parentOneShotTool;
    },
    install(ctx) {
      host = ctx;
      const subject = (owner, generation, sessionId) => {
        const currentAgent = ctx.get('agents')?.currentInitiator();
        const session = sessionId === undefined ? currentAgent?.session : ctx.get('sessions')?.get(sessionId);
        const agent = currentAgent?.session === session ? currentAgent : undefined;
        return { owner, accessToken: owner?.accessToken, generation, agent, session,
          sessionHeader: session?.header, agentRegistration: ctx.reflect._getImpl('agents'),
          sessionRegistration: ctx.reflect._getImpl('sessions'), toolRegistration: ctx.reflect._getImpl('tools'), projectionRegistration: ctx.reflect._getImpl('sessionProjections'),
          toolService: ctx.reflect._getImpl('tools')?.value, agentService: ctx.reflect._getImpl('agents')?.value, sessionService: ctx.reflect._getImpl('sessions')?.value,
          projectionService: ctx.reflect._getImpl('sessionProjections')?.value };
      };
      // The original ToolRuntime owns this execution, before OneShot's asynchronous observation.
      // Keep its owner and opaque execution in the existing private scope, never in request JSON.
      const toolDispose = ctx.on('tools/execute', (toolExecution, next) => {
        const captured = Object.freeze({ ...subject(getSession(), getSessionGeneration()), toolExecution });
        return storage.run(captured, next);
      });
      const admissionDispose = ctx.on('subagent/one-shot-admission', oneShotAdmission => {
        const parent = storage.getStore();
        if (!parent?.toolExecution || parent.toolExecution.agent !== parent.agent || !parent.agent) {
          throw new Error('MEMBERSHIP_SUBAGENT_ORIGIN_REQUIRED');
        }
        const captured = Object.freeze({ ...parent, oneShotAdmission });
        const check = () => storage.run(captured, () => {
          current();
          acceptance?.rejectAuxiliary(captured);
        });
        check();
        return check; // Original native capability rechecks this same parent across child/provider awaits.
      });
      const streamDispose = ctx.on('llm/stream', (options, next) => {
        const owner = getSession(), generation = getSessionGeneration();
        let captured = Object.freeze({ ...subject(owner, generation), origin: undefined });
        if (isAgentLoopRequest(options) && options.purpose === undefined) {
          const agent = ctx.get('agents')?.currentInitiator();
          const session = agent?.session;
          const boundary = session && ctx.get('sessionProjections')?.stateOf(session, 'turnBoundary');
          if (owner?.memberId && owner.accessToken && typeof options.sessionId === 'string' && options.sessionId
            && session?.id === options.sessionId && boundary && seq(boundary.openTurnStartSeq)
            && Number.isSafeInteger(boundary.lastTurn) && boundary.lastTurn > 0
            && session.isOwnSeq(boundary.openTurnStartSeq)) {
            const origin = { sessionId: session.id, turn: boundary.lastTurn, turnStartSeq: boundary.openTurnStartSeq };
            if (seq(boundary.lastStepStartSeq) && boundary.lastStepStartSeq >= origin.turnStartSeq
              && boundary.lastStepBoundary?.kind === 'start'
              && boundary.lastStepBoundary.seq === boundary.lastStepStartSeq
              && session.isOwnSeq(boundary.lastStepStartSeq)) origin.stepStartSeq = boundary.lastStepStartSeq;
            captured = Object.freeze({ ...subject(owner, generation), origin: Object.freeze(origin) });
            const terminalRetry = agent.terminalRetryAdmission?.();
            if (terminalRetry) { terminalRetry(); captured = Object.freeze({ ...captured, checkOrigin: terminalRetry }); }
            const admission = getOneShotSubagentOrigin(agent, origin.turnStartSeq);
            if (admission && terminalRetry) throw new Error('MEMBERSHIP_RETRY_ORIGIN_CONFLICT');
            if (admission) {
              captured = Object.freeze({ ...captured, parentOneShotTool: admission.origin, checkOrigin: admission.assertCurrent });
            }
          }
        }
        const compaction = getCompactionRequestOrigin(options);
        if (compaction && options.purpose === 'compaction' && options.sessionId === compaction.sessionId
          && owner?.memberId && owner.accessToken) {
          const auxiliaryCompaction = Object.freeze({
            compactionId: compaction.compactionId, startSeq: compaction.startSeq,
            ownerTurn: compaction.ownerTurn === null ? null : Object.freeze({ ...compaction.ownerTurn }),
          });
          const original = subject(owner, generation, compaction.sessionId);
          captured = Object.freeze({ ...original, origin: undefined, auxiliaryCompaction,
            compactionRequest: options, sessionHeader: original.session?.header,
            sessionRegistration: ctx.reflect._getImpl('sessions'), sessionService: ctx.reflect._getImpl('sessions')?.value });
        }
        const review = getAutoReviewRequestOrigin(options);
        if (review && options.purpose === 'auto-review' && options.sessionId === review.sessionId
          && owner?.memberId && owner.accessToken) {
          if (isAgentLoopRequest(options) || compaction) throw new Error('MEMBERSHIP_REVIEW_ORIGIN_CONFLICT');
          const { sessionId, ...facts } = review;
          const auxiliaryAutoReview = Object.freeze({ ...facts, ownerTurn: Object.freeze({ ...facts.ownerTurn }) });
          captured = Object.freeze({ ...subject(owner, generation, review.sessionId), origin: undefined, auxiliaryAutoReview, autoReviewRequest: options,
            checkOrigin: () => assertAutoReviewRequestCurrent(options) });
          const reviewed = captured;
          ctx.get('tools').bindBodyFence(execution => storage.run(reviewed, () => {
            current();
            execution.signal.throwIfAborted();
            const now = subject(getSession(), getSessionGeneration());
            const call = reviewed.session?.eventAt(review.callSeq);
            if (['agent', 'session', 'sessionHeader', 'agentRegistration', 'sessionRegistration', 'projectionRegistration',
              'toolRegistration', 'agentService', 'sessionService', 'projectionService', 'toolService'].some(key => now[key] !== reviewed[key])
              || execution.agent !== reviewed.agent || execution.callId !== review.callId || execution.rootCallId !== review.rootCallId
              || !call || execution.name !== call.data.name || (execution.parent === undefined) !== (call.type === 'tool/call')
              || !isDeepStrictEqual(execution.arguments, call.type === 'tool/call' ? JSON.parse(call.data.arguments) : call.data.arguments)) {
              throw new Error('MEMBERSHIP_REVIEW_CONTEXT_CHANGED');
            }
            acceptance?.rejectAuxiliary(reviewed);
          }));
        }
        // An auxiliary title refusal must not enter the main-turn failure/cancel path.
        if (options.purpose === 'session-title') {
          acceptance?.checkSessionTitle(Object.freeze({ ...captured, purpose: options.purpose }));
        }
        if (captured.agent && captured.origin && isAgentLoopRequest(options)) {
          const prior = attempts.get(captured.agent);
          let descriptor, step;
          if (prior?.membership?.retry) {
            if (prior.owner !== owner || prior.generation !== generation || prior.session !== captured.session
              || prior.origin.turnStartSeq !== captured.origin.turnStartSeq
              || prior.origin.stepStartSeq !== captured.origin.stepStartSeq) {
              throw new Error('MEMBERSHIP_RECOVERY_CONTEXT_CHANGED');
            }
            ({ descriptor, step } = prior.membership.retry);
            delete prior.membership.retry;
          }
          step ??= autoRetry?.createStep();
          step?.attemptStarted();
          captured = Object.freeze({ ...captured, membership: { recovery: descriptor, step } });
          attempts.set(captured.agent, captured);
        }
        // Unknown origin is deliberate; even auxiliary calls retain their original owner.
        return {
          [Symbol.asyncIterator]() {
            let iterator;
            try {
              iterator = storage.run(captured, () => {
                acceptance?.beginStream(captured);
                return next()[Symbol.asyncIterator]();
              });
            } catch (error) { acceptance?.fail(captured); throw error; }
            const invoke = (method, args) => storage.run(captured, async () => {
              try {
                const result = await iterator[method](...args);
                // R69 UR-14: the step finished; its outcome (attempts, closed versions) goes to the report.
                if (method === 'next' && result?.done) captured.membership?.step?.onSuccess();
                return result;
              }
              catch (error) { acceptance?.fail(captured); throw error; }
            });
            return {
              [Symbol.asyncIterator]() { return this; },
              next: (...args) => invoke('next', args),
              ...(iterator.return ? { return: (...args) => { acceptance?.fail(captured); return invoke('return', args); } } : {}),
              ...(iterator.throw ? { throw: (...args) => { acceptance?.fail(captured); return invoke('throw', args); } } : {}),
            };
          },
        };
      }, { prepend: true });
      const errorDispose = ctx.on('agent/request-error', async (payload, next) => {
        const captured = attempts.get(payload.agent);
        const step = captured?.membership?.step;
        // R69 UR-14: every billing or model failure of the step goes through the automatic policy; the
        // step always has a request ID (minted before its first billing call), so there is no "no ID" case.
        if (!step || captured.membership.conflict || captured.origin?.turn !== payload.turn
          || !seq(captured.origin.stepStartSeq) || payload.provider !== 'deepseek-official' || payload.signal.aborted) return next();
        const assertCurrent = () => {
          const boundary = ctx.get('sessionProjections')?.stateOf(captured.session, 'turnBoundary');
          if (getSession() !== captured.owner || captured.owner?.accessToken !== captured.accessToken
            || getSessionGeneration() !== captured.generation
            || ctx.reflect._getImpl('agents') !== captured.agentRegistration
            || ctx.reflect._getImpl('sessions') !== captured.sessionRegistration
            || ctx.get('agents')?.get(payload.agent.id) !== payload.agent
            || payload.agent.session !== captured.session || captured.session.header !== captured.sessionHeader
            || attempts.get(payload.agent) !== captured
            || boundary?.lastTurn !== payload.turn || boundary.lastStepStartSeq !== captured.origin.stepStartSeq
            || boundary.lastStepBoundary?.kind !== 'start') throw new Error('MEMBERSHIP_RECOVERY_CONTEXT_CHANGED');
          payload.signal.throwIfAborted();
        };
        let decision;
        try {
          assertCurrent();
          decision = await step.onFailure(payload.failure, captured.membership.facts ?? {}, {
            signal: payload.signal, onPhase: event => recovery?.(captured, payload, event),
          });
          assertCurrent();
        } catch { decision = undefined; /* The original settled failure remains the request outcome. */ }
        if (decision?.action === 'retry') {
          captured.membership.retry = { step };
          return { kind: 'retry' };
        }
        return next();
      }, { prepend: true });
      return () => { errorDispose(); streamDispose(); admissionDispose(); toolDispose(); };
    },
  });
}
