// Real canonical AgentLoop -> Session log -> conversation Location index -> React UI.
// Only the external model is replaced, using the existing agent-loop-testkit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { React, sourceModules, domFixture, deferred } from './membership-login-task-recovery-r1-fixture.mjs';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '../../core/packages/test-support/agent-loop-testkit/lib/index.js';
import { LlmAdapter, createUserMessage } from '../../core/packages/llm/llm/lib/index.js';
import { Session } from '../../core/packages/core/session/lib/index.js';
import { SessionObservationReader } from '../../core/packages/session-query/session-query/lib/types/observation.js';
import { MembershipClient, MembershipApiError } from '../../core/packages/harness-membership/dist/index.js';
const require = createRequire(new URL('../../core/packages/core/tools/lib/index.js', import.meta.url));
const { Context } = await import(require.resolve('@deepseek-ai/cordis'));

async function loop(t, stream) {
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  t.mock.method(globalThis, 'fetch', () => { throw Error('REAL_NETWORK_FORBIDDEN'); });
  await mountAgentLoopTestDependencies(ctx);
  let calls = 0;
  class ExternalModel extends LlmAdapter {
    async *stream(options) { calls++; yield* stream(options, calls); }
  }
  ctx.llm.registerAdapter(['membership-regression'], new ExternalModel());
  const harness = await mountAgentLoopTestHarness(ctx);
  const agent = await harness.create('membership-original-session', { provider: 'membership-regression', model: 'fixture' });
  const send = (rpcId = 'original-request') => agent.followup(createUserMessage({
    source: { kind: 'user', rpcId }, content: [{ type: 'text', text: 'synthetic regression input' }],
  }));
  const read = async () => {
    const cut = await new SessionObservationReader(ctx).read(agent.session.id, { projectionMode: 'none' });
    try { return structuredClone(cut.events); } finally { cut[Symbol.dispose](); }
  };
  return { ctx, agent, send, read, get calls() { return calls; } };
}
async function* answer() {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text: 'fixture partial result' };
  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'fixture partial result' } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}
async function processView(t) {
  const dom = await domFixture(t);
  const actual = sourceModules({ '@deepseek-ai/dsh-client-ui-primitives': { IconChevronDownOutlineRegular: () => null } });
  const { ConversationLocationIndex } = actual('core/packages/client/ui-conversation/src/client/conversation/location-index.ts');
  const { turnProcessDefinition } = actual('core/packages/client/ui-chat/src/client/conversation-nodes/turn-process.ts');
  const { TurnProcessNodeView } = actual('core/packages/client/ui-chat/src/client/chat/TurnProcessNodeView.tsx');
  const index = new ConversationLocationIndex();
  const renderEvents = async (events, number = 1) => {
    index.rebuild(events.map(event => ({ event })));
    const turn = index.snapshot().turns.get(number); assert.ok(turn);
    const location = { kind: 'turn', turn }, start = { event: turn.start, location };
    const context = { key: 'process-' + number, id: String(number), start, matches: [], current: new Map() };
    context.state = turnProcessDefinition.start(context, start);
    for (const event of events) {
      if (event.data.turn !== number || event.type === 'turn/start') continue;
      const match = { event, location: index.locationOf(event) };
      if (!turnProcessDefinition.match(event)) continue;
      context.matches.push(match); context.state = turnProcessDefinition.update(context, match);
    }
    const data = turnProcessDefinition.buildLocationData(context, 'turn', null);
    index.replaceData([{ owner: 'original-turn-process-definition', data }]);
    const node = turnProcessDefinition.buildViewNode(context); assert.ok(node);
    await dom.render(React.createElement(TurnProcessNodeView, { node,
      turnProcess: { foldable: false, open: true, hasContent: true, setOpen() {} },
      t: (key, args) => key + (args ? ':' + JSON.stringify(args) : ''),
    }));
    return turn;
  };
  return { ...dom, renderEvents };
}

test('FR03 M11: actual completed model turn records one terminal and the UI elapsed value stays fixed', async t => {
  const f = await loop(t, answer), view = await processView(t);
  f.send(); await f.agent.whenIdle();
  const events = await f.read(), ends = events.filter(e => e.type === 'turn/end');
  assert.equal(ends.length, 1); assert.equal(ends[0].data.reason.kind, 'completed');
  assert.equal(f.agent.status, 'idle'); assert.equal(f.calls, 1);
  const turn = await view.renderEvents(events); assert.equal(turn.status, 'closed');
  assert.doesNotMatch(view.container.textContent, /chat.deepDiving|deepDivingFor/);
  const text = view.container.textContent;
  t.mock.method(Date, 'now', () => ends[0].time + 600_000);
  await view.renderEvents(events); assert.equal(view.container.textContent, text);
});
for (const status of [401, 403, 429, 503]) test(`FR02/03 M10: external ${status} failure reaches actual task terminal and failure UI`, async t => {
  let requests = 0, observed;
  const client = new MembershipClient({ platformBaseUrl: 'https://membership.fixture.invalid',
    fetch: async (url, init) => {
      assert.equal(new URL(url).pathname, '/v1/me'); assert.equal(init.method, 'GET'); requests++;
      return Response.json({ code: status === 401 ? 'MEMBERSHIP_LOGIN_REQUIRED'
        : status === 403 ? 'MEMBER_ACCOUNT_FROZEN' : status === 429 ? 'RATE_LIMITED' : 'SERVICE_NOT_READY' }, { status });
    },
  });
  const f = await loop(t, async function* () {
    try { await client.verifySession('synthetic-not-a-live-token'); }
    catch (error) { observed = error; throw error; }
  });
  const view = await processView(t); f.send(); await f.agent.whenIdle();
  const events = await f.read(), ends = events.filter(e => e.type === 'turn/end');
  assert.equal(ends.length, 1); assert.equal(ends[0].data.reason.kind, 'error');
  assert.ok(observed instanceof MembershipApiError); assert.equal(observed.status, status); assert.equal(requests, 1);
  assert.equal(f.calls, 1); assert.equal(f.agent.status, 'idle');
  await view.renderEvents(events); assert.match(view.container.textContent, /message.turnProcess.failed/);
  assert.doesNotMatch(view.container.textContent, /chat.deepDiving|deepDivingFor/);
  assert.equal(events.filter(e => e.type === 'user/message' && e.data.source.rpcId === 'original-request').length, 1);
});
test('FR03 M12: missed terminal is recovered from original Session event records without resubmitting input', async t => {
  const entered = deferred(), release = deferred();
  const f = await loop(t, async function* () { entered.resolve(); await release.promise; yield* answer(); });
  const view = await processView(t); f.send(); await entered.promise;
  await view.renderEvents(await f.read()); assert.match(view.container.textContent, /deepDiving/);
  release.resolve(); await f.agent.whenIdle();
  const authoritative = await f.read();
  const restored = new Session(f.agent.session.id, authoritative, f.agent.session.header);
  await view.renderEvents(restored.snapshotEvents());
  assert.doesNotMatch(view.container.textContent, /deepDiving/); assert.equal(f.calls, 1);
  assert.equal(restored.snapshotEvents().filter(e => e.type === 'user/message').length, 1);
});
test('FR03 M15/M18: stop aborts actual model request; the next input completes with its own terminal', async t => {
  const entered = deferred(); let aborted = false;
  const f = await loop(t, async function* (options, ordinal) {
    if (ordinal === 1) {
      entered.resolve(); await new Promise((resolve, reject) => {
        const stop = () => { aborted = true; reject(options.signal.reason); };
        if (options.signal.aborted) stop(); else options.signal.addEventListener('abort', stop, { once: true });
      });
    } else yield* answer();
  });
  const view = await processView(t); f.send(); await entered.promise;
  f.agent.cancel({ kind: 'user' }); await f.agent.whenIdle();
  assert.equal(aborted, true); const first = await f.read();
  assert.equal(first.filter(e => e.type === 'turn/end')[0].data.reason.kind, 'aborted');
  await view.renderEvents(first); assert.match(view.container.textContent, /message.stopped/);
  f.send('second-request'); await f.agent.whenIdle(); const next = await f.read();
  assert.deepEqual(next.slice(0, first.length), first); assert.equal(f.calls, 2);
  assert.deepEqual(next.filter(e => e.type === 'turn/end').map(e => e.data.reason.kind), ['aborted', 'completed']);
  await view.renderEvents(next, 2); assert.doesNotMatch(view.container.textContent, /deepDiving|message.stopped/);
});
