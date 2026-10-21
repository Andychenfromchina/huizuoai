/** Capture the original native/PTC tool cause before route preflight. */
import { isDeepStrictEqual } from 'node:util';
import { assertSessionHeadersCompatible } from '@deepseek-ai/dsh-session-query';
import { createOneShotSubagentAdmission } from '@deepseek-ai/dsh-llm';
/**
 * Capture a native or PTC cause from one guarded asynchronous observation.
 * @param ctx - native tool context with optional query and boundary services.
 * @param exec - original pending tool execution.
 * @returns an opaque admission, absent without the required native observations.
 */
export async function captureOneShotToolOrigin(ctx, exec) {
    const agent = exec.agent;
    if (agent === undefined)
        return undefined;
    const session = agent.session;
    const query = ctx.get('sessionQuery');
    const projections = ctx.get('sessionProjections');
    const boundary = projections?.stateOf(session, 'turnBoundary');
    if (query === undefined || projections === undefined || boundary?.openTurnStartSeq == null
        || boundary.lastStepBoundary?.kind !== 'start'
        || boundary.lastStepBoundary.seq < boundary.openTurnStartSeq
        || !session.isOwnSeq(boundary.openTurnStartSeq) || !session.isOwnSeq(boundary.lastStepBoundary.seq))
        return undefined;
    const assertBoundary = () => {
        exec.signal.throwIfAborted();
        const current = projections.stateOf(session, 'turnBoundary');
        if (agent.session !== session || ctx.get('sessions')?.get(session.id) !== session
            || current?.openTurnStartSeq !== boundary.openTurnStartSeq
            || current.lastStepBoundary?.kind !== 'start'
            || current.lastStepBoundary.seq !== boundary.lastStepBoundary?.seq) {
            throw new Error('SUBAGENT_ONESHOT_PARENT_STALE');
        }
    };
    assertBoundary();
    const observation = await query.observeSession(session.id, { signal: exec.signal, projectionMode: 'none' });
    try {
        assertBoundary();
        if (observation.source !== 'live')
            throw new Error('SUBAGENT_ONESHOT_PARENT_STALE');
        assertSessionHeadersCompatible(observation.header, session.header);
        const events = observation.events;
        const turn = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
        const step = events.findLast(e => e.type === 'step/start' || e.type === 'step/end');
        if (turn?.type !== 'turn/start' || step?.type !== 'step/start'
            || turn.seq !== boundary.openTurnStartSeq || step.seq !== boundary.lastStepBoundary.seq || step.seq < turn.seq
            || step.data.turn !== turn.data.turn || !session.isOwnSeq(turn.seq) || !session.isOwnSeq(step.seq))
            return undefined;
        const roots = events.filter(e => e.type === 'tool/call' && e.seq > step.seq
            && e.data.callId === exec.rootCallId && e.data.turn === turn.data.turn && e.data.step === step.data.step);
        const root = roots[0];
        if (roots.length !== 1 || root?.type !== 'tool/call' || !session.isOwnSeq(root.seq))
            throw new Error('SUBAGENT_ONESHOT_TOOL_AMBIGUOUS');
        let callSeq = root.seq;
        if (exec.parent === undefined) {
            if (exec.callId !== exec.rootCallId || exec.name !== root.data.name
                || !isDeepStrictEqual(exec.arguments, JSON.parse(root.data.arguments)))
                throw new Error('SUBAGENT_ONESHOT_TOOL_MISMATCH');
        }
        else {
            const starts = events.filter(e => e.type === 'tool/ptc-dispatch-start' && e.seq > root.seq);
            const seen = new Set();
            let id = exec.callId;
            let before = Number.POSITIVE_INFINITY;
            while (id !== exec.rootCallId) {
                if (seen.has(id))
                    throw new Error('SUBAGENT_ONESHOT_PTC_AMBIGUOUS');
                seen.add(id);
                const matches = starts.filter(e => e.type === 'tool/ptc-dispatch-start' && e.data.subCallId === id);
                const current = matches[0];
                if (matches.length !== 1 || current?.type !== 'tool/ptc-dispatch-start' || current.data.rootCallId !== exec.rootCallId
                    || current.seq >= before || !session.isOwnSeq(current.seq))
                    throw new Error('SUBAGENT_ONESHOT_PTC_AMBIGUOUS');
                if (id === exec.callId) {
                    if (current.data.name !== exec.name || !isDeepStrictEqual(current.data.arguments, exec.arguments))
                        throw new Error('SUBAGENT_ONESHOT_TOOL_MISMATCH');
                    callSeq = current.seq;
                }
                before = current.seq;
                id = current.data.parentCallId;
            }
            if (exec.callId === exec.rootCallId)
                throw new Error('SUBAGENT_ONESHOT_TOOL_MISMATCH');
        }
        const origin = Object.freeze({
            callId: String(exec.callId), rootCallId: String(exec.rootCallId), callSeq, rootCallSeq: root.seq, step: step.data.step,
            parentTurn: Object.freeze({ sessionId: session.id, turn: turn.data.turn, turnStartSeq: turn.seq, stepStartSeq: step.seq }),
        });
        const checkOwner = ctx.bail('subagent/one-shot-admission', origin);
        const assertCurrent = () => {
            assertBoundary();
            checkOwner?.();
        };
        assertCurrent();
        return createOneShotSubagentAdmission(origin, assertCurrent);
    }
    finally {
        observation[Symbol.dispose]();
    }
}
//# sourceMappingURL=one-shot-origin.js.map