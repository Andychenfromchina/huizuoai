// Drive one sentence through the Host's own session API, as the App's chat window does:
// session/create, session/follow (stream), session/prompt; then watch events until the turn ends.
import { appendFileSync } from 'node:fs';

export async function runSentence({ client, text, sessionId = null, eventsFile = null, timeoutMs = 20 * 60_000, settleMs = 0, keepFollowing = false }) {
  const t0 = Date.now();
  const session = sessionId ? { sessionId } : await client.call('session/create', {});
  const events = [];
  const seen = new Set();
  const follow = client.stream('session/follow', { address: { kind: 'session', sessionId: session.sessionId } }, (item) => {
    if (item?.type !== 'event') return;
    if (Number.isInteger(item.event?.seq)) { if (seen.has(item.event.seq)) return; seen.add(item.event.seq); }
    const event = { ...item.event, _receivedMs: Date.now() - t0 };
    events.push(event);
    if (eventsFile) appendFileSync(eventsFile, JSON.stringify(event) + '\n');
  });
  follow.done.catch(() => {});
  // An existing session's history replays first; only a turn/end after it counts.
  if (sessionId) await new Promise((r) => setTimeout(r, 750));
  const baselineSeq = Math.max(-1, ...events.map((e) => (Number.isInteger(e.seq) ? e.seq : -1)));
  const requestId = `harness-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const promptedAt = Date.now();
  await client.call('session/prompt', { requestId, sessionId: session.sessionId, mode: 'queue', content: [{ type: 'text', text }] });
  const turnEnded = () => events.some((e) => e.type === 'turn/end' && e.seq > baselineSeq);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !turnEnded()) await new Promise((r) => setTimeout(r, 250));
  if (settleMs) await new Promise((r) => setTimeout(r, settleMs));
  // keepFollowing: the stream stays open (e.g. across a retry); `live` keeps growing until stopFollowing().
  if (!keepFollowing) follow.close();
  const fresh = events.filter((e) => !Number.isInteger(e.seq) || e.seq > baselineSeq);
  return { sessionId: session.sessionId, requestId, events: fresh, promptedAt, promptedAtMs: promptedAt - t0, timedOut: !turnEnded(), ...summarize(fresh, promptedAt - t0),
    live: events, stopFollowing: () => follow.close() };
}

/** Tool calls, their results and timing, from the session's own events (format-tolerant). */
export function summarize(events, promptedAtMs = 0) {
  const tools = [];
  for (const e of events) {
    const d = e.data ?? {};
    const name = d.toolName ?? d.name ?? d.tool?.name ?? d.call?.name;
    if (/tool/i.test(e.type) && typeof name === 'string') tools.push({ type: e.type, name, ms: e._receivedMs, status: d.status ?? d.result?.status ?? null });
  }
  const end = [...events].reverse().find((e) => e.type === 'turn/end');
  const firstTool = tools[0];
  return {
    toolEvents: tools,
    toolNames: [...new Set(tools.map((t) => t.name))],
    firstToolMs: firstTool ? firstTool.ms - promptedAtMs : null,
    turnEnd: end?.data ?? null,
    turnErrorCode: end?.data?.reason?.error?.code ?? null,
  };
}

/** The member's own messages (source user), with the text and the Host's message id. */
export function userMessages(events) {
  return events.filter((e) => e.type === 'user/message' && e.data?.source?.kind === 'user')
    .map((e) => ({ seq: e.seq, id: e.data?.id ?? null, text: (e.data?.content ?? []).map((c) => c.text ?? '').join('') }));
}
