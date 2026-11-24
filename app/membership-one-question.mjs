/** Stable Host-private gate; the original FileStore and agent queue own the one controlled turn. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { getCompactionRequestOrigin, getAutoReviewRequestOrigin, assertAutoReviewRequestCurrent, getOneShotSubagentOrigin } from '@deepseek-ai/dsh-llm';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const sequence = value => Number.isSafeInteger(value) && value >= 0;
const serviceNames = ['membershipSession', 'membershipPromptAdmission', 'agents', 'sessions', 'sessionProjections'];
const capabilities = new WeakMap();
let issued = false;
function mintAndTake(intent) {
  if (issued) throw new Error('MEMBERSHIP_ONE_QUESTION_CAPABILITY_ALREADY_ISSUED');
  issued = true;
  const capability = Object.freeze({});
  capabilities.set(capability, intent);
  const fixed = capabilities.get(capability);
  capabilities.delete(capability);
  return fixed;
}

export function createMembershipOneQuestion(options, allowance, getProviderSubject, resolveRoute) {
  if (options.controlledAcceptance !== undefined) throw new Error('MEMBERSHIP_ONE_QUESTION_LATE_ACTIVATION_REQUIRED');
  if (!allowance || !['read', 'arm', 'admit', 'consume'].every(name => typeof allowance[name] === 'function')) {
    throw new Error('MEMBERSHIP_ONE_QUESTION_STORE_REQUIRED');
  }
  const platformOrigin = new URL(options.platformBaseUrl).origin;
  let retained, loaded = false, ctx, ownerRegistration, ownerService, registration, invalid = false;
  let serviceEpoch = 0, activationEpoch = 0, activationAttempted = false, target;
  const inflight = new Map(), tickets = new WeakMap();
  // FileStore.read validates the complete retained slot; malformed/uncertain reads reject this readiness.
  const ready = allowance.read().then(slot => { retained = slot; loaded = true; });
  const error = reason => new Error('MEMBERSHIP_ONE_QUESTION_' + reason);
  function subject(context = {}) {
    // The original waterfall proves auxiliary sessions even without an initiator.
    // This private callback retains that subject; request fields cannot supply it.
    const captured = getProviderSubject?.();
    if (captured) return { ...context, ...captured,
      compactionRequest: captured.compactionRequest, sessionHeader: captured.sessionHeader,
      sessionRegistration: captured.sessionRegistration, sessionService: captured.sessionService };
    const agent = ctx?.get('agents')?.currentInitiator();
    return { ...context, owner: options.getSession(), generation: options.getSessionGeneration(),
      agent, session: agent?.session, origin: context.mainTurn,
      compactionRequest: undefined, sessionHeader: undefined,
      sessionRegistration: undefined, sessionService: undefined, toolExecution: undefined,
      oneShotAdmission: undefined, autoReviewRequest: undefined };
  }
  function provenSession(captured) {
    const session = captured?.session, owner = captured?.owner;
    if (!session || !owner?.memberId || ctx?.get('sessions')?.get(session.id) !== session
      || session.header?.accountOwner?.memberId !== owner.memberId
      || session.header.accountOwner.platformOrigin !== platformOrigin
      || captured.agent && (captured.agent.session !== session || ctx.get('agents')?.get(captured.agent.id) !== captured.agent)) return undefined;
    return session;
  }
  function related(captured, binding) {
    if (!binding) return false;
    const causes = [captured?.origin, captured?.mainTurn, captured?.parentOneShotTool?.parentTurn, captured?.oneShotAdmission?.parentTurn,
      captured?.auxiliaryCompaction?.ownerTurn, captured?.auxiliaryAutoReview?.ownerTurn, captured?.auxiliaryWebSearch?.ownerTurn];
    if (causes.some(turn => turn?.sessionId === binding.sessionId)) return true;
    if (captured?.owner?.memberId && captured.owner.memberId !== binding.memberId) return false;
    let session = provenSession(captured);
    const seen = new Set();
    while (session && !seen.has(session)) {
      if (session.id === binding.sessionId) return true;
      seen.add(session);
      const parent = session.header.parentSession;
      if (!parent) return session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0;
      session = ctx.get('sessions')?.get(parent);
      if (session?.header.accountOwner?.memberId !== binding.memberId
        || session.header.accountOwner.platformOrigin !== binding.platformOrigin) return true;
    }
    return true; // Same-owner missing/cyclic native ancestry never falls back to ordinary.
  }
  function stopTarget() {
    if (!target) return;
    target.phase = 'terminal';
    target.agent?.cancel({ kind: 'disposed' }, { keepInbox: true });
  }
  function reject(reason, captured) {
    if (target && related(captured, target.intent)) stopTarget();
    throw error(reason);
  }
  // A retained controlled turn does not own an independently proven compaction in another session.
  // Only the original native request and its still-open own start can establish that exception.
  function independentCompaction(captured) {
    const request = captured.compactionRequest, origin = getCompactionRequestOrigin(request);
    if (!origin) return false;
    assertInstalled();
    const session = provenSession(captured), auxiliary = captured.auxiliaryCompaction;
    if (!session || session.id === retained.binding.sessionId
      || captured.owner !== options.getSession() || captured.generation !== options.getSessionGeneration()
      || session.header !== captured.sessionHeader || request.purpose !== 'compaction'
      || ctx.reflect._getImpl('sessions') !== captured.sessionRegistration
      || captured.sessionRegistration?.value !== captured.sessionService
      || request.sessionId !== origin.sessionId || origin.sessionId !== session.id
      || captured.origin !== undefined || captured.mainTurn !== undefined
      || captured.auxiliaryAutoReview || captured.auxiliaryWebSearch || captured.parentOneShotTool
      || captured.purpose !== undefined && captured.purpose !== 'compaction'
      || !auxiliary || !isDeepStrictEqual(auxiliary.ownerTurn, origin.ownerTurn) || auxiliary.compactionId !== origin.compactionId
      || auxiliary.startSeq !== origin.startSeq || !sequence(origin.startSeq)
      || !session.isOwnSeq(origin.startSeq)) return false;
    const start = session.eventAt(origin.startSeq);
    if (start?.type !== 'compaction/start' || start.data.compactionId !== origin.compactionId
      || start.data.turn !== (origin.ownerTurn?.turn ?? null)) return false;
    if (origin.ownerTurn !== null) {
      const boundary = ctx.get('sessionProjections')?.stateOf(session, 'turnBoundary');
      if (!sequence(boundary?.lastStepStartSeq) || boundary.lastStepStartSeq >= origin.startSeq
        || !liveNativeTurn(captured, { ...origin.ownerTurn, stepStartSeq: boundary.lastStepStartSeq })) return false;
    }
    for (let seq = origin.startSeq + 1; seq < session.seq; seq++) {
      const event = session.eventAt(seq);
      if (!event || ['compaction/start', 'compaction/summary', 'compaction/end', 'session/end-seed', 'turn/start', 'turn/end'].includes(event.type)) return false;
    }
    return true;
  }
  function liveNativeTurn(captured, turn) {
    const session = provenSession(captured);
    if (!session || !captured.agent || captured.owner !== options.getSession()
      || captured.owner.accessToken !== captured.accessToken || captured.generation !== options.getSessionGeneration()
      || session.header !== captured.sessionHeader
      || ctx.reflect._getImpl('tools') !== captured.toolRegistration || captured.toolRegistration?.value !== captured.toolService
      || ctx.reflect._getImpl('agents') !== captured.agentRegistration || captured.agentRegistration?.value !== captured.agentService
      || ctx.reflect._getImpl('sessions') !== captured.sessionRegistration || captured.sessionRegistration?.value !== captured.sessionService
      || ctx.reflect._getImpl('sessionProjections') !== captured.projectionRegistration
      || captured.projectionRegistration?.value !== captured.projectionService
      || turn?.sessionId !== session.id || !sequence(turn.turnStartSeq) || !sequence(turn.stepStartSeq)
      || turn.stepStartSeq < turn.turnStartSeq || !session.isOwnSeq(turn.turnStartSeq) || !session.isOwnSeq(turn.stepStartSeq)) return false;
    const boundary = ctx.get('sessionProjections').stateOf(session, 'turnBoundary');
    const start = session.eventAt(turn.turnStartSeq), step = session.eventAt(turn.stepStartSeq);
    return boundary?.openTurnStartSeq === turn.turnStartSeq && boundary.lastTurn === turn.turn
      && boundary.lastStepBoundary?.kind === 'start' && boundary.lastStepBoundary.seq === turn.stepStartSeq
      && start?.type === 'turn/start' && start.data.turn === turn.turn
      && step?.type === 'step/start' && step.data.turn === turn.turn;
  }
  function pendingNativeTool(captured, cause, turn, execution) {
    if (!liveNativeTurn(captured, turn) || !nonempty(cause?.callId) || !nonempty(cause.rootCallId)
      || !sequence(cause.rootCallSeq) || !sequence(cause.callSeq) || cause.rootCallSeq <= turn.stepStartSeq
      || cause.callSeq < cause.rootCallSeq) return false;
    const session = captured.session, root = session.eventAt(cause.rootCallSeq), step = session.eventAt(turn.stepStartSeq);
    if (root?.type !== 'tool/call' || !session.isOwnSeq(root.seq) || root.data.callId !== cause.rootCallId
      || root.data.turn !== turn.turn || root.data.step !== cause.step || step.data.step !== cause.step) return false;
    const roots = [], starts = [], settled = new Set();
    for (let seq = turn.stepStartSeq + 1; seq < session.seq; seq++) {
      const event = session.eventAt(seq);
      if (event?.type === 'tool/call' && event.data.callId === cause.rootCallId) roots.push(event);
      if (event?.type === 'tool/ptc-dispatch-start' && seq > root.seq) starts.push(event);
      if (event?.type === 'tool/ptc-dispatch' && seq > root.seq) settled.add(event.data.subCallId);
      if (event?.type === 'tool/result' && event.data.message.toolCallId === cause.rootCallId) return false;
    }
    if (roots.length !== 1 || roots[0] !== root) return false;
    let call = root, id = cause.callId, before = Infinity;
    const seen = new Set();
    while (id !== cause.rootCallId) {
      if (seen.has(id)) return false;
      seen.add(id);
      const matches = starts.filter(event => event.data.subCallId === id);
      const current = matches[0];
      if (matches.length !== 1 || settled.has(id) || !session.isOwnSeq(current.seq) || current.seq >= before
        || current.data.rootCallId !== cause.rootCallId) return false;
      if (id === cause.callId) call = current;
      before = current.seq; id = current.data.parentCallId;
    }
    if (call.seq !== cause.callSeq) return false;
    if (execution) {
      execution.signal.throwIfAborted();
      if (execution.agent !== captured.agent || execution.callId !== cause.callId || execution.rootCallId !== cause.rootCallId
        || execution.name !== call.data.name || (execution.parent === undefined) !== (call === root)) return false;
      const args = call === root ? JSON.parse(call.data.arguments) : call.data.arguments;
      if (!isDeepStrictEqual(execution.arguments, args)) return false;
    }
    return true;
  }
  function independentNativeTool(captured) {
    // Only the existing private waterfall scope can supply these objects. JSON fields or
    // a caller-provided function cannot replace the native request/execution association.
    const original = getProviderSubject?.();
    if (!original || captured.owner !== original.owner || captured.session !== original.session
      || captured.agent !== original.agent || captured.generation !== original.generation
      || captured.oneShotAdmission !== original.oneShotAdmission || captured.toolExecution !== original.toolExecution
      || captured.autoReviewRequest !== original.autoReviewRequest || captured.parentOneShotTool !== original.parentOneShotTool
      || captured.auxiliaryAutoReview !== original.auxiliaryAutoReview
      || captured.purpose !== undefined || captured.auxiliaryCompaction || captured.auxiliaryWebSearch) return false;
    assertInstalled();
    if (original.oneShotAdmission) {
      if (captured !== original || !original.toolExecution || original.parentOneShotTool || original.auxiliaryAutoReview
        || original.autoReviewRequest || original.origin || original.mainTurn) return false;
      return pendingNativeTool(original, original.oneShotAdmission, original.oneShotAdmission.parentTurn, original.toolExecution);
    }
    if (original.parentOneShotTool) {
      if (original.auxiliaryAutoReview || original.autoReviewRequest || original.toolExecution) return false;
      const admission = getOneShotSubagentOrigin(original.agent, original.origin?.turnStartSeq);
      if (!admission || admission.origin !== original.parentOneShotTool || original.checkOrigin !== admission.assertCurrent) return false;
      admission.assertCurrent();
      return liveNativeTurn(original, original.origin);
    }
    const request = original.autoReviewRequest, origin = getAutoReviewRequestOrigin(request);
    if (!origin || request.purpose !== undefined || request.sessionId !== original.session?.id
      || original.origin || original.mainTurn || original.toolExecution || !original.auxiliaryAutoReview) return false;
    const { sessionId, ...facts } = origin;
    if (sessionId !== original.session.id || !isDeepStrictEqual(original.auxiliaryAutoReview, facts)) return false;
    assertAutoReviewRequestCurrent(request);
    return pendingNativeTool(original, origin, origin.ownerTurn);
  }
  function checkRetained(captured) {
    if (!loaded) throw error('NOT_READY');
    if (!retained || captured?.owner?.memberId !== retained.binding.memberId
      || platformOrigin !== retained.binding.platformOrigin) return;
    if (related(captured, retained.binding)) throw error('RETAINED');
    if (independentCompaction(captured) || independentNativeTool(captured)) return;
    const origin = captured.origin ?? captured.mainTurn;
    if (captured.purpose !== undefined || captured.auxiliaryCompaction || captured.auxiliaryAutoReview
      || captured.auxiliaryWebSearch || captured.parentOneShotTool || captured.oneShotAdmission
      || captured.session?.header?.origin === 'subagent' || (captured.session?.header?.delegationDepth ?? 0) > 0
      || !nonempty(origin?.sessionId)
      || origin.sessionId === retained.binding.sessionId) throw error('RETAINED');
  }
  function assertInstalled(context = ctx) {
    if (!context || invalid || context.reflect._getImpl('membershipSession') !== ownerRegistration
      || ownerRegistration?.value !== ownerService || context.reflect._getImpl('membershipPromptAdmission') !== registration
      || registration?.value !== promptAdmission) { stopTarget(); throw error('SERVICE_CHANGED'); }
  }
  function checkIdentity() {
    assertInstalled();
    if (!target || target.phase === 'terminal') throw error('TERMINAL');
    target.business.assertCurrent();
    if (options.getSession() !== target.owner || options.getSessionGeneration() !== target.generation
      || target.serviceEpoch !== serviceEpoch || target.services.some(({ name, impl, value }) =>
        ctx.reflect._getImpl(name) !== impl || impl?.value !== value)
      || target.agent.session !== target.session || target.session.header !== target.header
      || ctx.get('agents').get(target.agent.id) !== target.agent || ctx.get('sessions').get(target.session.id) !== target.session
      || target.header.accountOwner?.memberId !== target.intent.memberId
      || target.header.accountOwner?.platformOrigin !== target.intent.platformOrigin) {
      stopTarget(); throw error('IDENTITY_CHANGED');
    }
  }
  const empty = () => target.agent.inbox.nextTurn.length === 0 && target.agent.inbox.nextStep.length === 0;
  function sameMessage(value) {
    return value?.id === target.prompt?.messageId && value.source?.kind === 'user'
      && value.source.rpcId === target.prompt.rpcId && isDeepStrictEqual(value, target.message);
  }
  function checkAdmission(failure) {
    if (failure !== undefined) { stopTarget(); throw error('ADMISSION_FAILED'); }
    checkIdentity();
    if (target.maintenanceSignal?.aborted) { stopTarget(); throw error('CANCELLED'); }
    if (target.phase === 'admitting') {
      if (target.agent.status !== 'idle' || !empty()) { stopTarget(); throw error('QUEUE_NOT_EMPTY'); }
    } else if (target.phase === 'enqueued') {
      // Original wakeDriver checks after set running, before turn/start and claim.
      if (target.agent.inbox.nextStep.length || target.agent.inbox.nextTurn.length !== 1
        || !sameMessage(target.agent.inbox.nextTurn[0])) { stopTarget(); throw error('QUEUED_PROMPT_CHANGED'); }
    } else if (target.phase === 'claimed') {
      if (!empty()) { stopTarget(); throw error('QUEUE_NOT_EMPTY'); }
    } else { stopTarget(); throw error('PHASE_INVALID'); }
  }
  function checkTurn(origin, signal) {
    checkIdentity();
    if (signal?.aborted) { stopTarget(); throw error('CANCELLED'); }
    const boundary = ctx.get('sessionProjections').stateOf(target.session, 'turnBoundary');
    if (target.phase !== 'claimed' || !target.turn || !empty() || !origin
      || origin.sessionId !== target.session.id || origin.turn !== target.turn.turn || origin.turnStartSeq !== target.turn.turnStartSeq
      || boundary?.lastTurn !== target.turn.turn || boundary.openTurnStartSeq !== target.turn.turnStartSeq
      || !target.session.isOwnSeq(target.turn.turnStartSeq) || ctx.get('agents').currentInitiator() !== target.agent) {
      stopTarget(); throw error('TURN_NOT_ADMITTED');
    }
  }
  function assertTicket(ticket) {
    const record = tickets.get(ticket);
    if (!record || record.released) throw error('PROMPT_TICKET_INVALID');
    assertInstalled();
    if (target && record.sessionId === target.intent.sessionId
      && (record.epoch !== activationEpoch || !['armed', 'admitting', 'enqueued', 'started', 'claimed'].includes(target.phase))) {
      stopTarget(); throw error('STALE_PROMPT');
    }
    return record;
  }
  const promptAdmission = Object.freeze({
    enterPrompt(sessionId) {
      assertInstalled();
      if (!nonempty(sessionId)) throw error('PROMPT_SESSION_REQUIRED');
      if (target && sessionId === target.intent.sessionId
        && (target.phase !== 'armed' || (inflight.get(sessionId) ?? 0) > 0)) {
        stopTarget(); throw error('PROMPT_BUSY');
      }
      const record = { sessionId, epoch: activationEpoch, released: false };
      const ticket = Object.freeze({
        assertCurrent() { assertTicket(ticket); },
        release() {
          if (record.released) return;
          record.released = true;
          const count = inflight.get(sessionId) - 1;
          if (count) inflight.set(sessionId, count); else inflight.delete(sessionId);
        },
      });
      tickets.set(ticket, record);
      inflight.set(sessionId, (inflight.get(sessionId) ?? 0) + 1);
      return ticket;
    },
    async admitPrompt(input, enqueue) {
      const captured = { owner: options.getSession(), generation: options.getSessionGeneration(),
        agent: input.agent, session: input.session, origin: { sessionId: input.session?.id } };
      try {
        const record = assertTicket(input.ticket);
        if (record.sessionId !== input.session?.id || input.session !== input.agent?.session
          || ctx.get('agents')?.get(input.agent.id) !== input.agent || ctx.get('sessions')?.get(input.session.id) !== input.session) {
          reject('PROMPT_IDENTITY_INVALID', captured);
        }
        await ready;
        assertTicket(input.ticket);
        if ((target || retained) && !provenSession(captured)) reject('PROMPT_IDENTITY_INVALID', captured);
        if (!target || !related(captured, target.intent)) { checkRetained(captured); enqueue(); return; }
        checkIdentity();
        if (target.questionAttempted) reject('PROMPT_ALREADY_ATTEMPTED', captured);
        target.questionAttempted = true;
        if (input.agent !== target.agent || input.session !== target.session || input.mode !== 'queue' || typeof enqueue !== 'function'
          || !nonempty(input.requestId) || !nonempty(input.message?.id)
          || input.message.source?.kind !== 'user' || input.message.source.rpcId !== input.requestId) reject('PROMPT_INVALID', captured);
        target.message = structuredClone(input.message);
        target.prompt = Object.freeze({ messageId: input.message.id, rpcId: input.requestId });
        target.phase = 'admitting';
        await target.agent.runMaintenance(async signal => {
          target.maintenanceSignal = signal;
          assertTicket(input.ticket); checkAdmission();
          await allowance.admit(target.binding, target.prompt);
          assertTicket(input.ticket); checkAdmission();
          target.phase = 'enqueued';
          enqueue(); // Original followup/commit stays synchronous after the final checks.
          checkAdmission();
        }, checkAdmission);
      } catch (failure) {
        if (target && related(captured, target.intent)) stopTarget();
        throw failure;
      }
    },
  });
  const providerAdmission = Object.freeze({
    async reserve(context, signal) {
      const captured = subject(context), epoch = activationEpoch;
      const checkSubject = () => {
        if (options.getSession() !== captured.owner || options.getSessionGeneration() !== captured.generation
          || captured.owner?.memberId && captured.session && !provenSession(captured)) {
          reject('PROVIDER_SUBJECT_CHANGED', captured);
        }
        captured.checkOrigin?.();
      };
      checkSubject();
      await ready;
      checkSubject();
      const checkOrdinary = () => {
        checkSubject();
        signal?.throwIfAborted();
        if (target && related(captured, target.intent)) {
          if (epoch !== activationEpoch) reject('STALE_PROVIDER', captured);
          reject('PROVIDER_NOT_ADMITTED', captured);
        }
        checkRetained(captured);
      };
      if (!target || !related(captured, target.intent)) { checkOrdinary(); return checkOrdinary; }
      if (epoch !== activationEpoch) reject('STALE_PROVIDER', captured);
      if (target.reserved || !target.streamStarted || context?.sessionId !== target.intent.sessionId
        || context.purpose !== undefined || context.auxiliaryCompaction || context.auxiliaryAutoReview || context.auxiliaryWebSearch
        || context.parentOneShotTool) reject('PROVIDER_ORIGIN_FORBIDDEN', captured);
      checkTurn(context.mainTurn, signal);
      target.reserved = true;
      try {
        await allowance.consume(target.binding, target.prompt, target.turn);
        const check = () => {
          checkSubject();
          if (epoch !== activationEpoch) reject('STALE_PROVIDER', captured);
          checkTurn(context.mainTurn, signal);
        };
        check(); return check;
      } catch (failure) { stopTarget(); throw failure; }
    },
  });
  return Object.freeze({
    ready, providerAdmission,
    async activateRootAcceptanceOnce(fixedIntent) {
      if (activationAttempted) throw error('ACTIVATION_ALREADY_ATTEMPTED');
      activationAttempted = true;
      activationEpoch++;
      const intent = Object.freeze({ ...fixedIntent, releaseRef: Object.freeze({ ...fixedIntent?.releaseRef }) });
      target = { intent, phase: 'activating', questionAttempted: false, reserved: false, streamStarted: false };
      try {
        if (!fixedIntent || Object.keys(intent).some(key => !['releaseRef', 'controlId', 'platformOrigin', 'route', 'memberId', 'sessionId'].includes(key))
          || !['controlId', 'memberId', 'sessionId'].every(key => nonempty(intent[key]))
          || Object.keys(intent.releaseRef).length !== 3 || !nonempty(intent.releaseRef.path)
          || !sequence(intent.releaseRef.bytes) || !/^[a-f0-9]{64}$/.test(intent.releaseRef.sha256)
          || intent.platformOrigin !== platformOrigin || !['direct_key:messages', 'platform_proxy:messages'].includes(intent.route)
          || options.localAcceptanceMode !== undefined) throw error('INTENT_INVALID');
        if ((inflight.get(intent.sessionId) ?? 0) > 0) throw error('PROMPT_BUSY');
        await ready;
        assertInstalled();
        if (target.phase !== 'activating' || retained) throw error('ACTIVATION_UNAVAILABLE');
        const route = resolveRoute ? await resolveRoute()
          : options.mode === 'platform_proxy' ? 'platform_proxy:messages' : 'direct_key:messages';
        if (!['direct_key:messages', 'platform_proxy:messages'].includes(route) || intent.route !== route) throw error('INTENT_INVALID');
        const business = options.captureBusinessSession();
        business.assertCurrent();
        const owner = options.getSession(), generation = options.getSessionGeneration();
        if (!owner?.accessToken || owner.memberId !== intent.memberId || !sequence(generation)
          || business.memberId !== intent.memberId || business.accountOwner?.memberId !== intent.memberId
          || business.accountOwner?.platformOrigin !== platformOrigin) throw error('AUTHENTICATED_OWNER_REQUIRED');
        const session = ctx.get('sessions')?.get(intent.sessionId), agent = ctx.get('agents')?.get(intent.sessionId);
        if (!session || agent?.session !== session || agent.id !== intent.sessionId
          || session.header?.accountOwner?.memberId !== intent.memberId
          || session.header.accountOwner.platformOrigin !== platformOrigin) throw error('TARGET_NOT_INSTALLED');
        Object.assign(target, { business, owner, generation, session, agent, header: session.header,
          serviceEpoch, services: serviceNames.map(name => {
            const impl = ctx.reflect._getImpl(name);
            if (!impl?.value) throw error('SERVICE_UNAVAILABLE');
            return { name, impl, value: impl.value };
          }) });
        const checkActivation = failure => {
          if (failure !== undefined) { stopTarget(); throw error('ACTIVATION_FAILED'); }
          checkIdentity();
          if (!['activating', 'armed'].includes(target.phase) || target.activationSignal?.aborted
            || agent.status !== 'idle' || !empty() || (inflight.get(intent.sessionId) ?? 0) > 0) {
            stopTarget(); throw error('TARGET_BUSY_OR_CHANGED');
          }
        };
        await agent.runMaintenance(async signal => {
          target.activationSignal = signal;
          checkActivation();
          const consumedIntent = mintAndTake(intent);
          target.binding = Object.freeze({ controlId: consumedIntent.controlId, ownerId: randomUUID(), platformOrigin,
            route, memberId: owner.memberId, sessionId: session.id, generation });
          await allowance.arm(target.binding);
          checkActivation();
          target.phase = 'armed';
        }, checkActivation);
        checkIdentity();
        return Object.freeze({ state: 'armed', releaseRef: intent.releaseRef, controlId: intent.controlId,
          platformOrigin, memberId: intent.memberId, sessionId: intent.sessionId });
      } catch (failure) { stopTarget(); throw failure; }
    },
    install(context) {
      if (ctx) throw error('ALREADY_INSTALLED');
      ctx = context;
      ownerRegistration = ctx.reflect._getImpl('membershipSession');
      ownerService = ownerRegistration?.value;
      if (!ownerService || ownerService !== options.sessionOwner) throw error('OWNER_SERVICE_CHANGED');
      ctx.provide('membershipPromptAdmission', promptAdmission);
      // Capture this fiber's registration while apply is loading; admission still requires it to be active.
      registration = ctx.reflect._getImpl('membershipPromptAdmission', false);
      let ownReadyPending = ctx.reflect._getImpl('membershipPromptAdmission') !== registration;
      ctx.on('internal/service', (name, value) => {
        // Only this registration's first transition to active is initialization, not a later service change.
        if (ownReadyPending && !invalid && name === 'membershipPromptAdmission' && value === promptAdmission
          && ctx.reflect._getImpl(name) === registration && registration?.value === promptAdmission) {
          ownReadyPending = false;
          return;
        }
        if (!serviceNames.includes(name)) return;
        serviceEpoch++;
        if (name === 'membershipSession' || name === 'membershipPromptAdmission') { invalid = true; stopTarget(); }
        else if (target?.services) stopTarget();
      });
      ctx.on('session/event', (session, event) => {
        if (!target?.session || session !== target.session) return;
        if (event.type === 'turn/start') {
          if (target.phase !== 'enqueued' || target.turn || !sequence(event.seq) || !session.isOwnSeq(event.seq)
            || !Number.isSafeInteger(event.data?.turn) || event.data.turn <= 0) { stopTarget(); return; }
          target.turn = Object.freeze({ sessionId: session.id, turn: event.data.turn, turnStartSeq: event.seq });
          target.phase = 'started';
        } else if (event.type === 'turn/end') target.phase = 'terminal';
      });
      ctx.on('agent/inbox/claimed', event => {
        if (event.agent !== target?.agent) return;
        if (target.phase !== 'started' || event.turn !== target.turn?.turn || !sameMessage(event.message) || !empty()) {
          stopTarget(); return;
        }
        target.phase = 'claimed';
      });
      ctx.on('agent/inbox/inserted', event => {
        if (event.agent === target?.agent && (target.phase !== 'enqueued' || !sameMessage(event.message))) stopTarget();
      });
      ctx.on('agent/inbox/discarded', event => { if (event.agent === target?.agent) stopTarget(); });
      ctx.on('agent/request-error', (event, next) => {
        if (event.agent === target?.agent) { stopTarget(); throw error('REQUEST_FAILED'); }
        return next();
      }, { prepend: true });
      ctx.on('agent/error', event => { if (event.agent === target?.agent) stopTarget(); });
      ctx.effect(() => () => { invalid = true; stopTarget(); });
    },
    assertInstalled,
    checkSessionTitle(captured) {
      if (target && related(captured, target.intent)) throw error('SESSION_TITLE_FORBIDDEN');
      checkRetained(captured);
    },
    beginStream(captured) {
      if (!target || !related(captured, target.intent)) { checkRetained(captured); return; }
      if (target.streamStarted || captured.auxiliaryCompaction || captured.auxiliaryAutoReview || captured.parentOneShotTool) {
        reject('STREAM_FORBIDDEN', captured);
      }
      checkTurn(captured.origin);
      target.streamStarted = true;
    },
    fail(captured) { if (target && related(captured, target.intent)) stopTarget(); },
    rejectAuxiliary(captured) {
      if (target && related(captured, target.intent)) reject('AUXILIARY_FORBIDDEN', captured);
      checkRetained(captured);
    },
  });
}
