// T21: a human turn naming the root of a schedule occurrence that already ran. Fragment-level: the dialogue resolver
// is taken from publish-task-dialogue-authority.js as written; the publisher admission block is taken from executeTask as written and run with sanitized synthetic records.
// The R2 -> current integration is tests/migration/deleted-scheduled-child.test.mjs (native fixture, candidate root).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const lib = new URL('../../app/input/packages/dsh-platform-publish/lib/', import.meta.url);
const source = readFileSync(new URL('publish-task-dialogue-authority.js', lib), 'utf8');
const start = source.indexOf('export function resolvePublishTaskDialogue(');
const body = source.slice(start + 'export '.length, source.indexOf('\n}\n', start) + 2);
const digest = text => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
class PlatformBridgeError extends Error { constructor(code, message) { super(message); this.code = code; } }
const publishEventText = event => (event?.data?.content ?? []).filter(p => p?.type === 'text').map(p => p.text).join('\n');
const resolve = new Function('digest', 'PlatformBridgeError', 'publishEventText', 'taskQuestionText', 'taskQuestionAnswers',
  body + 'return resolvePublishTaskDialogue;')(digest, PlatformBridgeError, publishEventText, text => text, () => []);

const human = (id, text) => ({ type: 'user/message', data: { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } });
const isHuman = s => s?.kind === 'user';
const session = { header: { id: 'session-1' } };
// Turn 1: the human creates the plan. Turn 2: the 14:32 occurrence (schedule source, not a direct human). Turn 3: now.
const events = [
  { type: 'turn/start', data: { turn: 1 } }, human('h-create', '每天自动生成并发布到三个平台'),
  { type: 'turn/start', data: { turn: 2 } },
  { type: 'user/message', data: { id: 'delivery', role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '执行计划' }] } },
  { type: 'turn/start', data: { turn: 3 } }, human('h-now', '我已删除抖音旧草稿，请用原作品 V2 继续上传到抖音'),
];
const fourField = (id, turn, text) => digest(JSON.stringify(['baishang-direct-human-publish-intent.v1', id, turn, text]));
// The real scheduled root also hashes the schedule, the execution and the approved edit texts.
const scheduledRoot = digest(JSON.stringify(['baishang-direct-human-publish-intent.v1', 'h-create', 1,
  '每天自动生成并发布到三个平台\n已确认的计划修改（后文覆盖同项旧要求）：\n改到每天14:32', 'schedule:s1', 'execution-1432']));

test('a scheduled root is named for the publisher with the current human as source and no explicit root authority', () => {
  const value = resolve(events, 5, isHuman, { platforms: ['douyin'], taskIntentId: scheduledRoot }, session);
  const context = value.dialogueContext;
  assert.equal(value.authorizationText, '我已删除抖音旧草稿，请用原作品 V2 继续上传到抖音');
  assert.deepEqual([context.inherited, context.scheduled_task_root_id, context.session_id, context.origin_human_message_id, context.origin_turn,
    context.current_human_message_id], [true, scheduledRoot, 'session-1', 'h-now', 3, 'h-now']);
  assert.equal(context.origin_text_sha256, digest(value.authorizationText));
  assert.equal(Object.hasOwn(context, 'explicit_task_root_id'), false);
  assert.equal(Object.hasOwn(value, 'planContext'), false);
  assert.deepEqual(value.requestedPlatforms, ['douyin']);
});

test('an ordinary human root still resolves by its four-field hash with explicit_task_root_id', () => {
  const root = fourField('h-create', 1, '每天自动生成并发布到三个平台');
  const context = resolve(events, 5, isHuman, { taskIntentId: root }, session).dialogueContext;
  assert.deepEqual([context.explicit_task_root_id, context.origin_human_message_id, context.origin_turn, context.scheduled_task_root_id],
    [root, 'h-create', 1, undefined]);
});

test('malformed roots, an unidentified session and a non-human current message are still refused or unresolved', () => {
  for (const taskIntentId of ['not-a-root', 'A'.repeat(64), 7])
    assert.throws(() => resolve(events, 5, isHuman, { taskIntentId }, session), { code: 'DIRECT_PUBLISH_TASK_SOURCE_UNBOUND' });
  assert.throws(() => resolve(events, 5, isHuman, { taskIntentId: scheduledRoot }, { header: {} }), { code: 'DIRECT_PUBLISH_TASK_SOURCE_UNBOUND' });
  assert.equal(resolve(events, 3, isHuman, { taskIntentId: scheduledRoot }, session), null);
});

// The publisher admission, as written in executeTask, run with sanitized synthetic records of two genuine occurrences
// (A and B) of one schedule in one session that share one registered work and each own a different Douyin child.
const publisher = readFileSync(new URL('direct-human-publisher.js', lib), 'utf8');
const from = publisher.indexOf("if(context.inherited===true&&context.scheduled_task_root_id!==undefined) {");
const admission = publisher.slice(from, publisher.indexOf('for (const record of originEvidence) assertStoredPlan(planContext, record);', from));
const admit = new Function('env', `const {context,planContext,requested,originEvidence,originRoots,loaded,source,HEX64,taskReceipt,taskChild,
  abandonedTaskPage,composeBindings,readAbandonmentProof,canonicalDigest,fail}=env;return (async()=>{${admission}})();`);
const hex = name => digest(name);
const fact = { platform: 'douyin', kind: 'DRAFT_ABSENT', human_message_id: 'h-now', turn: 3, text_sha256: hex('text'), reported_at: '2026-11-22T07:50:00.000Z' };
function world() {
  const plan = execution => ({ kind: 'schedule', id: 'schedule:s1', session_id: 'session-1', execution_id: execution });
  const rootA = hex('root-A'), rootB = hex('root-B'), childA = hex('child-A'), childB = hex('child-B'), childB2 = hex('child-B2');
  const roots = { [rootA]: { intent_id: rootA, plan_context: plan('A') }, [rootB]: { intent_id: rootB, plan_context: plan('B') } };
  const children = { [rootA]: { douyin: [{ intent_id: childA, root_id: rootA, platform: 'douyin', attempt: 1 }] },
    [rootB]: { douyin: [{ intent_id: childB, root_id: rootB, platform: 'douyin', attempt: 1 }] } };
  // Only occurrence B's page was closed, by this turn's fact. A's page is still FILE_BOUND.
  const pages = { [childA]: { state: { state: 'FILE_BOUND', revision: 1 } }, [childB]: { state: { state: 'TERMINAL', revision: 2 } } };
  const proofs = { [childB]: { intent_id: childB, platform: 'douyin', cleanup_fact_source: { ...fact } } };
  const calls = [];
  const env = (root, overrides = {}) => ({ context: { inherited: true, scheduled_task_root_id: root, session_id: 'session-1', cleanup_facts: [{ ...fact }],
      origin_human_message_id: 'h-now', origin_turn: 3 },
    planContext: null, requested: ['douyin'], originEvidence: [], originRoots: new Set(), loaded: { manifest: { package_id: 'work' } }, source: { sha256: hex('video') },
    HEX64: /^[0-9a-f]{64}$/u, taskReceipt: async (id, task = false) => (task ? roots[id] ?? null : null),
    taskChild: async (id, platform, attempt) => children[id]?.[platform]?.[attempt - 1] ?? null,
    abandonedTaskPage: async id => { calls.push(id); return pages[id]?.state.state === 'TERMINAL' && proofs[id] ? { persisted: true } : null; },
    composeBindings: { loadByIntentPlatform: async ({ intent_id }) => pages[intent_id] },
    readAbandonmentProof: async page => ({ value: proofs[Object.keys(pages).find(id => pages[id] === page)] }),
    canonicalDigest: value => digest(JSON.stringify(value, value && typeof value === 'object' ? Object.keys(value).sort() : undefined)),
    fail: (code, message) => { throw Object.assign(new Error(message), { code }); }, ...overrides });
  return { rootA, rootB, childA, childB, childB2, roots, children, pages, proofs, env };
}
const unbound = { code: 'DIRECT_PUBLISH_TASK_SOURCE_UNBOUND' };

test('the occurrence whose own child this fact closed is admitted, once and again after its replacement child exists', async () => {
  const w = world(), env = w.env(w.rootB);
  await admit(env);
  assert.deepEqual([...env.originRoots], [w.rootB]);
  assert.deepEqual(env.originEvidence.map(r => r.intent_id), [w.rootB, w.childB]);
  w.children[w.rootB].douyin.push({ intent_id: w.childB2, root_id: w.rootB, platform: 'douyin', attempt: 2 });
  w.pages[w.childB2] = { state: { state: 'PREPARED', revision: 2 } };
  const repeat = w.env(w.rootB);
  await admit(repeat);
  assert.deepEqual(repeat.originEvidence.map(r => r.intent_id), [w.rootB, w.childB, w.childB2]);
});

test('another genuine occurrence of the same work and session is refused with the same fact', async () => {
  const w = world(), env = w.env(w.rootA);
  await assert.rejects(admit(env), unbound);
  assert.equal(env.originRoots.size, 0);
});

test('an older genuine fact nominated together with the older root it closed is refused in a new request', async () => {
  // Both occurrences were closed, each by a different real human message. A new turn (h-later, turn 5) nominates
  // root A with the fact from h-now that closed A's child: fact and proof agree with each other, not with this request.
  const w = world();
  w.pages[w.childA] = { state: { state: 'TERMINAL', revision: 2 } };
  w.proofs[w.childA] = { intent_id: w.childA, platform: 'douyin', cleanup_fact_source: { ...fact } };
  const later = { ...fact, human_message_id: 'h-later', turn: 5, text_sha256: hex('later text'), reported_at: '2026-11-22T08:30:00.000Z' };
  w.proofs[w.childB] = { intent_id: w.childB, platform: 'douyin', cleanup_fact_source: { ...later } };
  const request = (root, facts) => { const env = w.env(root); Object.assign(env.context, { cleanup_facts: facts, origin_human_message_id: 'h-later', origin_turn: 5 }); return env; };
  await assert.rejects(admit(request(w.rootA, [{ ...fact }])), unbound);
  await assert.rejects(admit(request(w.rootA, [{ ...fact }, { ...later }])), unbound);
  await assert.rejects(admit(request(w.rootA, [{ ...later }])), unbound);
  // The occurrence this request's own message closed is still admitted; a confirmed card keeps that same origin.
  const own = request(w.rootB, [{ ...later }]);
  await admit(own);
  assert.deepEqual([...own.originRoots], [w.rootB]);
  // Same message id at another turn is not the initiating origin.
  const shifted = request(w.rootB, [{ ...later }]); shifted.context.origin_turn = 6;
  await assert.rejects(admit(shifted), unbound);
});

test('a page closed on other evidence, a missing fact, another platform fact and a published-work fact are refused', async () => {
  const w = world();
  for (const cleanup_facts of [[], [{ ...fact, human_message_id: 'h-earlier' }], [{ ...fact, text_sha256: hex('other') }], [{ ...fact, turn: 2 }],
    [{ ...fact, reported_at: '2026-11-22T07:51:00.000Z' }], [{ ...fact, platform: 'kuaishou' }], [{ ...fact, kind: 'PUBLISHED_WORK_DELETED' }]]) {
    const env = w.env(w.rootB); env.context.cleanup_facts = cleanup_facts;
    await assert.rejects(admit(env), unbound, JSON.stringify(cleanup_facts));
  }
  w.proofs[w.childB] = { ...w.proofs[w.childB], intent_id: w.childA };
  await assert.rejects(admit(w.env(w.rootB)), unbound);
});

test('unknown root, non-schedule record, other session, live plan authority and an unclosed peer platform are refused', async () => {
  const w = world();
  await assert.rejects(admit(w.env(hex('unknown'))), unbound);
  await assert.rejects(admit(w.env('not-hex')), unbound);
  const other = w.env(w.rootB); other.context.session_id = 'session-2';
  await assert.rejects(admit(other), unbound);
  await assert.rejects(admit(w.env(w.rootB, { planContext: { kind: 'schedule', id: 'schedule:s1', session_id: 'session-1' } })), unbound);
  await assert.rejects(admit(w.env(w.rootB, { requested: ['douyin', 'kuaishou'] })), unbound);
  w.roots[w.rootB] = { intent_id: w.rootB };
  await assert.rejects(admit(w.env(w.rootB)), unbound);
});

// Card path. The gate's origin selection is taken from tools.js as written; the resolver and the admission are the
// real ones above. Roles: h1 created the plan (turn 1); h5 closed occurrence A's child (turn 5); h7 deleted occurrence
// B's draft and asked to publish again (turn 7); h8 only confirms the card (turn 8); h9 is a later unrelated request.
const toolsSource = readFileSync(new URL('tools.js', lib), 'utf8');
const selectAt = toolsSource.indexOf("if (!pending && originalTaskOrigin && authority.dialogueContext?.scheduled_task_root_id !== undefined && cleanupForCard(authority)) {");
const selection = toolsSource.slice(selectAt, toolsSource.indexOf('\n  }\n', selectAt) + 5);
const timeline = [
  { type: 'turn/start', data: { turn: 1 } }, human('h1', '每天自动生成并发布到三个平台'),
  { type: 'turn/start', data: { turn: 5 } }, human('h5', '第一次的抖音草稿我删了'),
  { type: 'turn/start', data: { turn: 7 } }, human('h7', '我已删除这次抖音旧草稿，请用原作品 V2 重新发布到抖音'),
  { type: 'turn/start', data: { turn: 8 } }, human('h8', '确认'),
  { type: 'turn/start', data: { turn: 9 } }, human('h9', '把之前那次也发一下'),
];
const factOf = (id, turn) => ({ platform: 'douyin', kind: 'DRAFT_ABSENT', human_message_id: id, turn, text_sha256: hex('text-' + id), reported_at: '2026-11-22T0' + turn + ':00:00.000Z' });
function gate({ upTo, pending = null, taskRef, facts, select = true }) {
  const events = timeline.slice(0, timeline.findIndex(e => e.data?.id === upTo) + 1);
  // Select the same originating message as currentTurnDirectHumanPublishAuthorization: the named origin message, else this turn's human.
  const authorize = request => {
    const source = request.originHumanMessageId ? events.findIndex(e => e.data?.id === request.originHumanMessageId) : events.length - 1;
    const dialogue = resolve(events, source, isHuman, { platforms: ['douyin'], taskIntentId: request.taskIntentId }, session);
    return { humanMessageId: events[source].data.id, resolvedIntent: { cleanup_facts: facts },
      dialogueContext: { ...dialogue.dialogueContext, cleanup_facts: facts } };
  };
  const originalTaskOrigin = pending ? null : { human_message_id: 'h1', turn: 1 };
  const request = { taskIntentId: taskRef, ...(pending ? { originHumanMessageId: pending.human_message_id, originTurn: pending.turn }
    : { originHumanMessageId: originalTaskOrigin.human_message_id, originTurn: originalTaskOrigin.turn }) };
  const first = authorize(request);
  if (!select) return first;
  return new Function('pending', 'originalTaskOrigin', 'authority', 'request', 'cleanupForCard', 'currentTurnDirectHumanPublishAuthorization', 'exec', 'sessionAuthority',
    selection + 'return authority;')(pending, originalTaskOrigin, first, request, a => (a.resolvedIntent.cleanup_facts.length ? a.resolvedIntent : null),
    (_exec, _session, r) => authorize(r), null, null);
}
function twoClosed() {
  const w = world();
  w.pages[w.childA] = { state: { state: 'TERMINAL', revision: 2 } };
  w.proofs[w.childA] = { intent_id: w.childA, platform: 'douyin', cleanup_fact_source: factOf('h5', 5) };
  w.proofs[w.childB] = { intent_id: w.childB, platform: 'douyin', cleanup_fact_source: factOf('h7', 7) };
  const run = authority => { const env = w.env(authority.dialogueContext.scheduled_task_root_id); env.context = authority.dialogueContext; return admit(env).then(() => env); };
  return { w, run };
}

test('card path: the first card is bound to the initiating deletion request and its confirmation keeps that origin', async () => {
  const { w, run } = twoClosed(), facts = [factOf('h7', 7)];
  // The task records name the plan creator; selecting that origin is the measured failure on the legitimate run.
  const recorded = gate({ upTo: 'h7', taskRef: w.rootB, facts, select: false });
  assert.deepEqual([recorded.humanMessageId, recorded.dialogueContext.origin_turn], ['h1', 1]);
  await assert.rejects(run(recorded), unbound);
  const first = gate({ upTo: 'h7', taskRef: w.rootB, facts });
  assert.deepEqual([first.humanMessageId, first.dialogueContext.origin_human_message_id, first.dialogueContext.origin_turn], ['h7', 'h7', 7]);
  assert.deepEqual([...(await run(first)).originRoots], [w.rootB]);
  // h8 only confirms. The stored card origin (h7, turn 7) is used; the confirming message is never the origin.
  const confirmed = gate({ upTo: 'h8', pending: { human_message_id: first.humanMessageId, turn: 7 }, taskRef: w.rootB, facts });
  assert.deepEqual([confirmed.humanMessageId, confirmed.dialogueContext.origin_turn], ['h7', 7]);
  assert.deepEqual([...(await run(confirmed)).originRoots], [w.rootB]);
  await assert.rejects(run(gate({ upTo: 'h8', pending: { human_message_id: 'h8', turn: 8 }, taskRef: w.rootB, facts })), unbound);
});

test('card path: an older root with its older fact, or the other closed occurrence, gets nothing before or after confirmation', async () => {
  const { w, run } = twoClosed();
  for (const [taskRef, facts] of [[w.rootA, [factOf('h5', 5)]], [w.rootA, [factOf('h7', 7)]], [w.rootB, [factOf('h5', 5)]], [w.rootA, [factOf('h5', 5), factOf('h7', 7)]]]) {
    const first = gate({ upTo: 'h9', taskRef, facts });
    assert.equal(first.humanMessageId, 'h9');
    await assert.rejects(run(first), unbound);
    await assert.rejects(run(gate({ upTo: 'h9', pending: { human_message_id: 'h9', turn: 9 }, taskRef, facts })), unbound);
  }
  // In the h7 request itself, naming occurrence A with the h7 fact is the wrong occurrence.
  await assert.rejects(run(gate({ upTo: 'h7', taskRef: w.rootA, facts: [factOf('h7', 7)] })), unbound);
});

test('card path: without a cleanup fact, or for an ordinary human root, the recorded task origin is kept', () => {
  const { w } = twoClosed();
  assert.equal(gate({ upTo: 'h7', taskRef: w.rootB, facts: [] }).humanMessageId, 'h1');
  const ordinary = fourField('h1', 1, '每天自动生成并发布到三个平台');
  const kept = gate({ upTo: 'h7', taskRef: ordinary, facts: [factOf('h7', 7)] });
  // The recorded origin is that root's own message, so the resolver names no scheduled root and nothing is reselected.
  assert.deepEqual([kept.humanMessageId, kept.dialogueContext.scheduled_task_root_id], ['h1', undefined]);
});

test('wiring: the publisher admits a named root only from its own schedule record of the same session', () => {
  const at = publisher.indexOf("if(context.inherited===true&&context.scheduled_task_root_id!==undefined) {");
  assert.notEqual(at, -1);
  const block = publisher.slice(at, publisher.indexOf('for (const record of originEvidence) assertStoredPlan(planContext, record);', at));
  assert.match(block, /taskReceipt\(context\.scheduled_task_root_id\),await taskReceipt\(context\.scheduled_task_root_id,true\)/u);
  assert.match(block, /!named\.length\|\|planContext\|\|typeof context\.session_id!=='string'/u);
  assert.match(block, /record\.plan_context\?\.kind!=='schedule'\|\|record\.plan_context\.session_id!==context\.session_id/u);
  assert.match(block, /fail\('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND'/u);
  assert.match(block, /originRoots\.add\(context\.scheduled_task_root_id\)/u);
  assert.match(block, /abandonedTaskPage\(child\.intent_id,platform,loaded\.manifest\.package_id,source\?\.sha256\)/u);
  // The same-work, same-video and platform-scope checks that follow are the unchanged ones.
  assert.ok(publisher.indexOf("fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','继续或清理回答只能沿用原任务的同一作品与源视频',409)") > at);
  assert.equal((publisher.match(/explicit_task_root_id/gu) ?? []).length, 3);
});
