// Tell an employee session something the Host observed (a card click, a
// follow-up result, a login detected) and WAKE it, so the user never has to type
// to make the employee continue.
//
// Round 2 fix: the installed agent loop's `inject` queues a message for the next
// step WITHOUT waking an idle agent (`send(..., "next-step", false)`). `followup`
// queues it for the next turn and wakes the agent; it is what the Host's own
// scheduler and webhook use. `inject` is only a fallback for older hosts.
//
// The message source is never `user`, so it can never be mistaken for a human
// instruction (and never cancels or grants anything).

/**
 * @param {object} ctx  cordis context with the `agents` service
 * @param {{createUserMessage?: Function, signal?: AbortSignal}} [options]  factory override for tests
 * @returns {(sessionId: string, message: {source: object, text: string}) => Promise<'followup'|'inject'|null>}
 */
export function createSessionNotifier(ctx, { createUserMessage = null, signal } = {}) {
  let factory = createUserMessage;
  return async function notify(sessionId, { source, text }, { signal: callSignal } = {}) {
    const cancelled = () => signal?.aborted || callSignal?.aborted;
    if (cancelled()) return null;
    if (typeof sessionId !== 'string' || !sessionId || typeof text !== 'string' || !text) return null;
    if (!source || typeof source.kind !== 'string' || source.kind === 'user') throw new TypeError('a Host notification needs a non-user source kind');
    const agents = ctx?.agents ?? ctx?.get?.('agents');
    const agent = agents?.get?.(sessionId);
    if (!agent) return null;
    const current = () => !cancelled() && (ctx?.agents ?? ctx?.get?.('agents'))?.get?.(sessionId) === agent;
    if (!factory) {
      try { ({ createUserMessage: factory } = await import('@deepseek-ai/dsh-llm')); } catch { return null; }
    }
    if (!current()) return null;
    const message = factory({ source, content: [{ type: 'text', text }] });
    if (!current()) return null;
    if (typeof agent.followup === 'function') { agent.followup(message); return 'followup'; }
    if (typeof agent.inject === 'function') { agent.inject(message); return 'inject'; }
    return null;
  };
}
