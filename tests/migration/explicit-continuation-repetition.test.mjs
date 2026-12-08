// Explicit continuation and intentional repetition through the real agent-host pipeline plugin on the repository test
// host. Every case sends a later human message, calls the registered Host tool, and checks the tool invocations the Host
// made, the pipeline, operation and version it ended on, and the external-effect counts. Step tools and platform tools
// are the offline doubles of tests/migration/helpers/pipeline-fake-host.mjs: no model, provider, upload or publication.
// Each case records its evidence as one `evidence` diagnostic line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { loadHost, createWorld, createHost, SID, SESSION } from './helpers/pipeline-fake-host.mjs';

registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const { isHumanPublishTask, productionPublishPlatforms } = await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
const { classifyTaskInstruction, TASK_INSTRUCTION } = await import('../../app/input/packages/dsh-delivery-results/lib/task-language.js');

const ok = value => ({ value, content: [{ type: 'text', text: JSON.stringify(value) }] });
const failure = code => ({ isError: true, content: [{ type: 'text', text: `Error: ${code}: fixture` }], error: { info: { code } } });
const TASK_DEFAULTS = { enabled: true, revision: 'a'.repeat(64), revocationRevision: 0, materials: { directory: '/materials', permissionRef: null },
  output: { directory: '/chosen-output', permissionRef: null }, accounts: [],
  budget: { currency: 'CNY', amountScale: 1000000, perTaskUnits: null, perDayUnits: null, perMonthUnits: null, timeZone: null },
  publication: { platforms: ['douyin'], visibility: [{ platform: 'douyin', value: 'ONLY_SELF' }] }, roleRights: [], aiDisclosureAcknowledged: false };

// One handler sees every step call. The test host gives a nested call of a registered Host tool to no one; the product
// registry gives it to that tool, so the handler does the same and changes nothing else about the call.
function intercept(h, calls, handler) {
  const base = h.ctx.tools.execute;
  h.ctx.tools.execute = async input => {
    const blocks = input.calls ?? [{ id: input.callId, name: input.name, arguments: input.arguments }];
    const results = [];
    for (const block of blocks) {
      const args = typeof block.arguments === 'string' ? JSON.parse(block.arguments) : block.arguments;
      const single = { ...input, calls: [{ type: 'tool-call', id: block.id, name: block.name, arguments: JSON.stringify(args) }], name: block.name, arguments: args, callId: block.id };
      const next = async () => (await base(single)).results[0].result;
      calls.push({ callId: block.id, name: block.name, action: args?.request?.action ?? null, operationId: args?.request?.operationId ?? null,
        recoveryOnly: args?.request?.recoveryOnly === true, platforms: args?.platforms ?? (args?.platform ? [args.platform] : null), taskIntentId: args?.taskIntentId ?? null, intentId: args?.intentId ?? null });
      let result;
      if (input.parent !== undefined && h.ctx.tools.get(block.name)) result = ok(await h.ctx.tools.get(block.name).execute(args, single));
      else result = await handler(block.name, args, next) ?? await next();
      results.push({ callId: block.id, result });
    }
    return input.calls === undefined ? results[0].result : { results, additionalContexts: [], concluded: false };
  };
}
const value = result => result?.value ?? result;
const count = (calls, name, action) => calls.filter(c => c.name === name && (action === undefined || c.action === action)).length;
const pipelines = h => Object.values(h.readRecord().pipelines);
const evidence = (t, id, facts) => t.diagnostic('evidence ' + JSON.stringify({ id, ...facts }));
function effects(f) {
  return { providerPrepare: f.w.prepares ?? 0, providerCreate: f.w.executed ?? 0, published: f.w.published ?? 0,
    renders: count(f.calls, 'video_settings_render'), retryPreparation: count(f.calls, 'video_settings', 'retryPreparation'),
    platformWrites: count(f.calls, 'platform_publish_direct') + count(f.calls, 'platform_publish_resume_compose'), platformReads: count(f.calls, 'platform_publish_status_read') };
}

// A local edit whose first render times out. The engine then reports that operation as a settled failure that can be
// retried, as the real engine does; `retryFailures` makes that many recovery attempts fail as well.
function editHost(t, { retryFailures = 0, running = false } = {}) {
  const w = createWorld(), h = createHost(mod, w, { text: '剪辑此素材，先不发布' }), calls = [];
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const f = { w, h, calls, args: { source: '/materials/a.mp4', title: 'fixture', subtitles: false, covers: [] }, running, original: null, attempt: 1 };
  w.postprocess.fail = retryFailures;
  intercept(h, calls, async (name, args, next) => {
    const r = args?.request;
    if (name === 'video_settings' && r?.action === 'read') { const result = await next(); if (result.value) { result.value.taskDefaults = structuredClone(TASK_DEFAULTS); result.content = [{ type: 'text', text: JSON.stringify(result.value) }]; } return result; }
    if (name === 'video_settings_render' && !r.recoveryOnly && !f.original) { f.original = r; return failure('RENDER_TIMEOUT'); }
    if (name === 'video_settings' && r?.action === 'retryPreparation') f.attempt++;
    if (name === 'video_settings' && r?.action === 'readPreparation' && f.original && r.operationId === f.original.operationId && r.selectionOffset === undefined) {
      const settled = !f.running, status = settled ? 'FAILED' : 'RUNNING';
      return ok({ ok: true, action: 'readPreparation', preparation: { task: f.original.task, operationId: f.original.operationId, attemptId: 'attempt-' + f.attempt, status, processSettled: settled, canRetry: settled,
        ...(settled ? { recovery: { action: 'retryInference' } } : {}),
        attempts: Array.from({ length: f.attempt }, (_, i) => ({ attemptId: 'attempt-' + (i + 1), status: i + 1 === f.attempt ? status : 'FAILED', processSettled: i + 1 === f.attempt ? settled : true, operationId: f.original.operationId })) } });
    }
    return undefined;
  });
  f.produce = (args = f.args) => h.call('produce_video', args).then(value);
  f.pipeline = () => pipelines(h).find(p => p.kind === 'produce');
  return f;
}
// Automatic recovery of one instruction reaches its bound: the original attempt and two retries have all failed.
async function exhausted(t) {
  const f = editHost(t, { retryFailures: 2 });
  await f.produce(); await f.produce();
  const stopped = await f.produce();
  assert.equal(stopped.error?.code, 'LOCAL_RECOVERY_EXHAUSTED', JSON.stringify(stopped));
  assert.equal(effects(f).retryPreparation, 2);
  const recovery = f.pipeline().data.localRecovery;
  assert.deepEqual([recovery.round, recovery.stopped, 'roundStartedAt' in recovery, 'roundBase' in recovery], [1, true, false, false]);
  return f;
}

test('REP-01 REP-16 REP-17: every wording of "continue editing" resumes the failed original operation, with no new confirmation', async t => {
  for (const text of ['继续剪辑', '继续', '接着剪', '恢复剪辑', '请继续', '好的，继续剪辑吧', 'continue', '续做字幕']) await t.test(text, async t => {
    const f = await exhausted(t), before = f.pipeline(), mark = f.calls.length;
    f.h.human(text);
    const result = await f.produce();
    const after = f.pipeline(), made = f.calls.slice(mark);
    assert.equal(result.status, 'DONE', JSON.stringify(result));
    assert.equal(result.version, 1);
    assert.equal(pipelines(f.h).length, 1);
    assert.equal(after.id, before.id);
    assert.equal(after.data.humanSource, before.data.humanSource);
    // One recovery of the original operation; no second render, no question to the member.
    assert.deepEqual(made.filter(c => c.action === 'retryPreparation').map(c => c.operationId), [f.original.operationId]);
    assert.equal(made.filter(c => c.name === 'video_settings_render' && !c.recoveryOnly).length, 0);
    assert.equal(made.some(c => /ask|confirm/iu.test(c.name)), false);
    assert.deepEqual([after.data.localRecovery.round, after.data.localRecovery.stopped], [2, false]);
    // The earlier failures stay on the record.
    assert.ok(after.data.localRecovery.failures.length >= 3);
    evidence(t, 'REP-01', { instruction: text, type: 'RESUME', tool: 'produce_video', pipeline: after.id, operationId: f.original.operationId, version: result.version,
      invocations: made.map(c => [c.callId, c.name, c.action].filter(Boolean).join(':')), effects: effects(f), terminal: result.status });
  });
});

test('REP-02: "continue" while the original operation is still running reads that operation and starts nothing', async t => {
  const f = editHost(t, { running: true });
  await f.produce();
  f.h.human('继续做字幕');
  const mark = f.calls.length, waiting = await f.produce(), made = f.calls.slice(mark);
  assert.equal(waiting.error?.code, 'OUTCOME_UNKNOWN', JSON.stringify(waiting));
  assert.equal(waiting.error.execution?.state, 'UNKNOWN');
  assert.ok(made.some(c => c.action === 'readPreparation' && c.operationId === f.original.operationId));
  assert.equal(made.filter(c => c.action === 'retryPreparation' || c.name === 'video_settings_render').length, 0);
  assert.equal(pipelines(f.h).length, 1);
  // Once the original operation has ended, the same instruction completes on it.
  f.running = false;
  const done = await f.produce();
  assert.equal(done.status, 'DONE', JSON.stringify(done));
  assert.deepEqual(f.calls.filter(c => c.action === 'retryPreparation').map(c => c.operationId), [f.original.operationId]);
  evidence(t, 'REP-02', { instruction: '继续做字幕', type: 'RESUME_LOCAL', tool: 'produce_video', pipeline: f.pipeline().id, operationId: f.original.operationId,
    whileRunning: { code: waiting.error.code, started: 0 }, version: done.version, effects: effects(f), terminal: done.status });
});

test('REP-03 REP-11 REP-12: "edit again" makes one new version per instruction and keeps the earlier ones', async t => {
  const w = createWorld(), h = createHost(mod, w, { text: '剪辑此素材，先不发布' }), calls = [], args = { source: '/materials/a.mp4', title: 'fixture' };
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  intercept(h, calls, async () => undefined);
  const f = { w, h, calls };
  const first = await h.produce(args);
  assert.deepEqual([first.status, first.version], ['DONE', 1]);
  const versions = () => pipelines(h).map(p => [p.status, p.data.version]);
  // The model restates the finished request unchanged; the member's message alone asks for the repetition.
  h.human('重新剪辑');
  const second = await h.produce(args);
  assert.deepEqual([second.status, second.version], ['DONE', 2], JSON.stringify(second));
  assert.deepEqual(versions(), [['DONE', 1], ['DONE', 2]]);
  // A second call under the same message is not a second repetition.
  const repeated = await h.produce(args);
  assert.equal(repeated.version, 2);
  assert.deepEqual(versions(), [['DONE', 1], ['DONE', 2]]);
  h.human('再剪一版');
  const third = await h.produce(args);
  assert.deepEqual([third.status, third.version], ['DONE', 3], JSON.stringify(third));
  assert.deepEqual(versions(), [['DONE', 1], ['DONE', 2], ['DONE', 3]]);
  // The explicit flag keeps working, and neither a question nor a prohibition repeats anything.
  h.human('重做');
  assert.equal((await h.produce({ ...args, newVersion: true })).version, 4);
  for (const text of ['这个视频剪得怎么样？', '不要重新剪辑', '如果不满意就重新剪辑']) { h.human(text); await h.produce(args); }
  assert.deepEqual(versions().map(([, version]) => version), [1, 2, 3, 4]);
  const renders = new Set(calls.filter(c => c.name === 'video_settings_render').map(c => c.operationId));
  assert.equal(renders.size, 4);
  evidence(t, 'REP-03', { instructions: ['重新剪辑', '再剪一版', '重做'], type: 'REDO_LOCAL', tool: 'produce_video', pipelines: pipelines(h).map(p => p.id), versions: [1, 2, 3, 4],
    operationIds: [...renders], effects: effects(f), terminal: 'DONE' });
});

test('REP-18: a recovery that fails first is tried again within the round, and the round stays bounded', async t => {
  const f = await exhausted(t);
  f.w.postprocess.fail = 1;
  f.h.human('继续剪辑');
  const failedOnce = await f.produce();
  assert.equal(failedOnce.status, 'NEEDS_ATTENTION', JSON.stringify(failedOnce));
  assert.notEqual(failedOnce.error?.code, 'LOCAL_RECOVERY_EXHAUSTED');
  const done = await f.produce();
  assert.equal(done.status, 'DONE', JSON.stringify(done));
  assert.equal(effects(f).retryPreparation, 4);
  assert.equal(new Set(f.calls.filter(c => c.action === 'retryPreparation').map(c => c.operationId)).size, 1);

  const g = await exhausted(t);
  g.w.postprocess.fail = 5;
  g.h.human('继续剪辑');
  await g.produce(); await g.produce();
  const bounded = await g.produce(), boundedAgain = await g.produce();
  assert.equal(bounded.error?.code, 'LOCAL_RECOVERY_EXHAUSTED', JSON.stringify(bounded));
  assert.equal(boundedAgain.error?.code, 'LOCAL_RECOVERY_EXHAUSTED');
  assert.equal(effects(g).retryPreparation, 4, 'two attempts per explicit instruction, then no further call');
  // The next explicit instruction opens the next round on the same operation.
  g.w.postprocess.fail = 0;
  g.h.human('请继续');
  const next = await g.produce();
  assert.equal(next.status, 'DONE', JSON.stringify(next));
  assert.deepEqual([g.pipeline().data.localRecovery.round, effects(g).retryPreparation], [3, 5]);
  evidence(t, 'REP-18', { instruction: '继续剪辑', type: 'RESUME_LOCAL', tool: 'produce_video', pipeline: f.pipeline().id, operationId: f.original.operationId, version: done.version,
    firstAttempt: failedOnce.error?.code ?? failedOnce.status, boundedRound: { attemptsPerInstruction: 2, code: bounded.error.code }, effects: effects(f), terminal: done.status });
});

test('REP-21: a hold, a stop or a question opens no round; the later continuation does', async t => {
  const f = await exhausted(t);
  for (const text of ['停止，不要继续了', '先别继续剪辑', '继续剪辑了吗？', '只查看原任务状态，先别执行']) {
    f.h.human(text);
    const held = await f.produce();
    assert.notEqual(held.status, 'DONE', text + ' ' + JSON.stringify(held));
    assert.deepEqual([effects(f).retryPreparation, f.pipeline().data.localRecovery.round], [2, 1], text);
  }
  f.h.human('继续剪辑');
  const done = await f.produce();
  assert.equal(done.status, 'DONE', JSON.stringify(done));
  evidence(t, 'REP-21', { instructions: ['停止，不要继续了', '继续剪辑'], tool: 'produce_video', pipeline: f.pipeline().id, operationId: f.original.operationId,
    whileHeld: { retryPreparation: 0, rounds: 0 }, effects: effects(f), terminal: done.status });
});

test('REP-13 REP-15 REP-22 REP-23: one task, a record without the round fields, no paid generation, and a registered finished video', async t => {
  const f = await exhausted(t);
  f.h.human('继续');
  const result = await f.produce({});
  assert.equal(result.status, 'DONE', JSON.stringify(result));
  assert.notEqual(result.error?.code, 'RESUME_CHOICE_REQUIRED');
  const p = f.pipeline();
  // The finished version is registered on the original pipeline with its file and manifest.
  assert.equal(p.status, 'DONE');
  assert.equal(p.data.version, 1);
  assert.equal(typeof p.data.video, 'string');
  assert.equal(typeof p.data.manifestPath, 'string');
  assert.equal(p.data.adoptedOutput?.version ?? p.data.version, 1);
  assert.deepEqual([f.w.prepares ?? 0, f.w.executed ?? 0, f.w.published ?? 0], [0, 0, 0]);
  evidence(t, 'REP-13', { instruction: '继续', type: 'RESUME', tool: 'produce_video', arguments: {}, pipeline: p.id, operationId: f.original.operationId, version: p.data.version,
    video: p.data.video, manifestPath: p.data.manifestPath, effects: effects(f), terminal: result.status });
});

// A finished edit published to two platforms. `states` is what the platform tools report for each platform.
async function publishedHost(t, states) {
  const w = createWorld(), h = createHost(mod, w, { text: '把素材甲剪好发到抖音和快手。' }), calls = [], intents = {}, roots = {};
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  let submissions = 0;
  intercept(h, calls, async (name, args, next) => {
    if (name === 'video_settings' && args.request?.action === 'read') { const result = await next(); if (result.value) { result.value.taskDefaults = structuredClone(TASK_DEFAULTS); result.content = [{ type: 'text', text: JSON.stringify(result.value) }]; } return result; }
    if (name === 'video_settings_render') { const result = await next(); if (result.value?.schema_version === 'baishang-video-settings-render.v1') { result.value.manifest_sha256 = createHash('sha256').update('{}').digest('hex'); result.content = [{ type: 'text', text: JSON.stringify(result.value) }]; } return result; }
    if (name === 'platform_publish_direct' || name === 'platform_publish_resume_compose') {
      submissions++;
      const platforms = args.platforms ?? [args.platform];
      const root = createHash('sha256').update('task' + submissions).digest('hex');
      for (const p of platforms) roots[p] = root;
      return ok({ publish_task: { task_id: root,
        platforms: Object.fromEntries(platforms.map(p => [p, { ...states[p], intent_id: (intents[p] = createHash('sha256').update(p + submissions).digest('hex')) }])) } });
    }
    // A status read answers under the root intent of the submission it reads.
    if (name === 'platform_publish_status_read') return ok({ state: 'FILE_SELECTED', platform: args.platform, intent_id: intents[args.platform], task_intent_id: roots[args.platform] });
    return undefined;
  });
  const copy = { title: '成片标题', description: '依照原素材撰写的发布正文' };
  const first = await h.produce({ source: '/materials/a.mp4', title: '成片标题', coverSubtitle: '素材副标题', coverFrameSeconds: 0, subtitles: false,
    platforms: ['douyin', 'kuaishou'], platformCopy: { douyin: copy, kuaishou: copy } });
  return { w, h, calls, intents, roots, first, publish: args => h.call('publish', args).then(value) };
}

test('REP-06 REP-10: "continue publishing" reads the unresolved platform under the original intent and submits nothing again', async t => {
  for (const text of ['继续发布', '接着发布', '恢复发布', '继续上传']) await t.test(text, async t => {
    const f = await publishedHost(t, { douyin: { state: 'PUBLISHED_VERIFIED' }, kuaishou: { state: 'UNKNOWN_AFTER_SUBMIT', may_have_submitted: true, next: 'STATUS_READ_ONLY' } });
    assert.equal(f.first.platforms?.douyin.publication, 'PUBLISHED', JSON.stringify(f.first));
    assert.equal(f.first.platforms.kuaishou.publication, 'UNKNOWN');
    const original = structuredClone(f.intents), mark = f.calls.length;
    f.h.human(text);
    const result = await f.publish({}), made = f.calls.slice(mark);
    assert.equal(result.platforms?.douyin.publication, 'PUBLISHED', JSON.stringify(result));
    assert.deepEqual([result.platforms.kuaishou.publication, result.platforms.kuaishou.next], ['UNKNOWN', 'STATUS_READ_ONLY']);
    assert.equal(made.filter(c => c.name === 'platform_publish_direct' || c.name === 'platform_publish_resume_compose').length, 0);
    assert.ok(made.some(c => c.name === 'platform_publish_status_read' && c.platforms[0] === 'kuaishou'));
    assert.equal(made.some(c => c.name === 'platform_publish_status_read' && c.platforms[0] === 'douyin'), false);
    assert.deepEqual(f.intents, original);
    assert.equal(pipelines(f.h).filter(p => p.kind === 'publish').length, 1);
    evidence(t, 'REP-06', { instruction: text, type: 'RESUME_PUBLISH', tool: 'publish', pipeline: pipelines(f.h).find(p => p.kind === 'publish').id, intents: original,
      invocations: made.map(c => [c.callId, c.name, ...(c.platforms ?? [])].join(':')), effects: effects(f), terminal: { douyin: 'PUBLISHED', kuaishou: 'UNKNOWN' } });
  });
});

test('REP-07: "continue publishing" with every platform verified reports completion and submits nothing', async t => {
  const f = await publishedHost(t, { douyin: { state: 'PUBLISHED_VERIFIED' }, kuaishou: { state: 'PUBLISHED_VERIFIED' } });
  const mark = f.calls.length;
  f.h.human('继续发布');
  const result = await f.publish({}), made = f.calls.slice(mark);
  assert.deepEqual([result.platforms?.douyin.publication, result.platforms?.kuaishou.publication], ['PUBLISHED', 'PUBLISHED'], JSON.stringify(result));
  assert.equal(made.filter(c => c.name.startsWith('platform_publish_') && c.name !== 'platform_publish_status_read').length, 0);
  assert.equal(pipelines(f.h).find(p => p.kind === 'publish').status, 'DONE');
  evidence(t, 'REP-07', { instruction: '继续发布', type: 'RESUME_PUBLISH', tool: 'publish', pipeline: pipelines(f.h).find(p => p.kind === 'publish').id, intents: f.intents,
    effects: effects(f), terminal: { douyin: 'PUBLISHED', kuaishou: 'PUBLISHED' } });
});

test('REP-24: "edit this and publish it" goes on from the finished video to the publication and reads the platform result, with no second question', async t => {
  const f = await publishedHost(t, { douyin: { state: 'PUBLISHED_VERIFIED' }, kuaishou: { state: 'PUBLISHED_VERIFIED' } });
  const order = f.calls.map(c => c.name), render = order.indexOf('video_settings_render'), publish = order.indexOf('platform_publish_direct');
  assert.ok(render >= 0 && publish > render, 'the publication call follows the render inside the one produce_video call: ' + order.join(','));
  assert.equal(count(f.calls, 'platform_publish_direct'), 1);
  assert.deepEqual(f.calls.find(c => c.name === 'platform_publish_direct').platforms, ['douyin', 'kuaishou']);
  // One human message and one produce_video call produced the video and the platform states; nothing asked "publish?".
  assert.deepEqual([pipelines(f.h).filter(p => p.kind === 'produce').length, pipelines(f.h).filter(p => p.kind === 'publish').length], [1, 1]);
  assert.notEqual(f.first.status, 'NEEDS_INPUT', JSON.stringify(f.first));
  assert.deepEqual([f.first.platforms.douyin.publication, f.first.platforms.kuaishou.publication], ['PUBLISHED', 'PUBLISHED']);
  const produced = pipelines(f.h).find(p => p.kind === 'produce'), publication = pipelines(f.h).find(p => p.kind === 'publish');
  assert.equal(produced.status, 'DONE');
  assert.equal(publication.data.manifestPath, produced.data.manifestPath);
  evidence(t, 'REP-24', { instruction: '把素材甲剪好发到抖音和快手。', tool: 'produce_video', pipelines: [produced.id, publication.id], version: produced.data.version, video: produced.data.video,
    manifestPath: produced.data.manifestPath, intent: publication.data.taskIntentId, invocations: f.calls.filter(c => /render|platform_publish/.test(c.name)).map(c => [c.callId, c.name, ...(c.platforms ?? [])].join(':')),
    effects: effects(f), terminal: { douyin: f.first.platforms.douyin.publication, kuaishou: f.first.platforms.kuaishou.publication } });
});

test('REP-08 REP-09 REP-11 REP-12: "publish again" makes the Host open one new publication intent per instruction and keep the earlier one', async t => {
  for (const [name, states] of [['verified', { douyin: { state: 'PUBLISHED_VERIFIED' }, kuaishou: { state: 'PUBLISHED_VERIFIED' } }],
    ['unknown', { douyin: { state: 'UNKNOWN_AFTER_SUBMIT', may_have_submitted: true, next: 'STATUS_READ_ONLY' }, kuaishou: { state: 'PUBLISHED_VERIFIED' } }]]) await t.test(name, async t => {
    const f = await publishedHost(t, states), publication = () => pipelines(f.h).find(p => p.kind === 'publish');
    const writes = made => made.filter(c => c.name === 'platform_publish_direct' || c.name === 'platform_publish_resume_compose');
    const earlier = structuredClone(publication().data), earlierIntents = structuredClone(f.intents);
    assert.match(earlier.taskIntentId, /^[0-9a-f]{64}$/);

    let mark = f.calls.length;
    f.h.human('重新发布到抖音');
    const result = await f.publish({});
    // One publication call, for the named platform only, that does not name the earlier root intent.
    assert.deepEqual(writes(f.calls.slice(mark)).map(c => [c.name, c.platforms, c.taskIntentId]), [['platform_publish_direct', ['douyin'], null]], JSON.stringify(result));
    const after = publication().data;
    assert.notEqual(after.taskIntentId, earlier.taskIntentId);
    assert.notEqual(after.platforms.douyin.intentId, earlierIntents.douyin);
    // The platform the instruction does not name keeps its row and stays under the intent it was published with.
    assert.deepEqual(after.platforms.kuaishou, { ...earlier.platforms.kuaishou, root: earlier.taskIntentId });
    // The earlier root and the earlier platform row, with the state it had, are kept beside the new ones.
    assert.equal(after.republications.length, 1);
    assert.deepEqual(after.republications[0].platforms, ['douyin']);
    assert.equal(after.republications[0].prior.roots.douyin, earlier.taskIntentId);
    assert.deepEqual(after.republications[0].prior.platforms.douyin, earlier.platforms.douyin);
    assert.equal(pipelines(f.h).filter(p => p.kind === 'publish').length, 1);

    // The same message again submits nothing; the next instruction submits once more, for every platform it covers.
    mark = f.calls.length;
    await f.publish({});
    assert.equal(writes(f.calls.slice(mark)).length, 0);
    assert.equal(publication().data.republications.length, 1);
    if (name === 'verified') {
      mark = f.calls.length;
      f.h.human('再发一次');
      await f.publish({});
      assert.deepEqual(writes(f.calls.slice(mark)).map(c => [c.platforms, c.taskIntentId]), [[['douyin', 'kuaishou'], null]]);
      assert.equal(publication().data.republications.length, 2);
      assert.deepEqual(publication().data.republications[1].prior.roots, { douyin: after.taskIntentId, kuaishou: earlier.taskIntentId });
    }
    evidence(t, name === 'verified' ? 'REP-08' : 'REP-09', { instruction: '重新发布到抖音', type: 'INTENTIONAL_REPUBLISH', tool: 'publish', pipeline: publication().id,
      earlierIntent: earlier.taskIntentId, earlierState: earlier.platforms.douyin.state, newIntent: after.taskIntentId, keptEarlier: after.republications[0].prior.platforms.douyin.state,
      invocations: f.calls.filter(c => c.name.startsWith('platform_publish_')).map(c => [c.callId, c.name, ...(c.platforms ?? [])].join(':')), effects: effects(f) });
  });
});

test('REP-08 REP-12: each platform is published again on its own instruction, whatever the state of the others, with no cap', async t => {
  // Douyin is verified; Kuaishou was submitted with an unknown outcome and stays unresolved throughout.
  const f = await publishedHost(t, { douyin: { state: 'PUBLISHED_VERIFIED' }, kuaishou: { state: 'UNKNOWN_AFTER_SUBMIT', may_have_submitted: true, next: 'STATUS_READ_ONLY' } });
  const publication = () => pipelines(f.h).find(p => p.kind === 'publish').data;
  const writes = made => made.filter(c => c.name === 'platform_publish_direct' || c.name === 'platform_publish_resume_compose').map(c => [c.platforms, c.taskIntentId]);
  const firstRoot = publication().taskIntentId, kuaishouIntent = f.intents.kuaishou, seen = [firstRoot];
  for (const round of [1, 2, 3]) {
    const mark = f.calls.length;
    f.h.human(['重新发布到抖音', '抖音再发一次', '重发抖音'][round - 1]);
    const result = await f.publish({});
    assert.deepEqual(writes(f.calls.slice(mark)), [[['douyin'], null]], `round ${round}: ${JSON.stringify(result)}`);
    assert.equal(seen.includes(publication().taskIntentId), false, 'every instruction has its own intent');
    seen.push(publication().taskIntentId);
    assert.equal(publication().republications.length, round);
    // Kuaishou keeps its earlier intent and its unknown outcome.
    assert.deepEqual([publication().platforms.kuaishou.root, publication().platforms.kuaishou.intentId, publication().platforms.kuaishou.state], [firstRoot, kuaishouIntent, 'UNKNOWN_AFTER_SUBMIT']);
  }
  // Continuing reads Kuaishou under its own earlier root; the read is accepted and nothing is submitted.
  let mark = f.calls.length;
  f.h.human('继续发布');
  const continued = await f.publish({}), made = f.calls.slice(mark);
  assert.equal(writes(made).length, 0, JSON.stringify(continued));
  assert.ok(made.some(c => c.name === 'platform_publish_status_read' && c.platforms[0] === 'kuaishou'));
  assert.notEqual(continued.error?.code, 'PUBLISH_RECEIPT_BINDING_MISMATCH', JSON.stringify(continued));
  assert.equal(continued.platforms.kuaishou.task_id, firstRoot, 'the reply names the root this platform is under');
  // Kuaishou itself can then be published again while Douyin is under a newer intent.
  mark = f.calls.length;
  f.h.human('快手再发一次');
  await f.publish({});
  assert.deepEqual(writes(f.calls.slice(mark)), [[['kuaishou'], null]]);
  assert.equal(publication().republications.at(-1).prior.roots.kuaishou, firstRoot);
  assert.equal(publication().republications.at(-1).prior.platforms.kuaishou.state, 'UNKNOWN_AFTER_SUBMIT');
  assert.equal(publication().platforms.douyin.root, seen.at(-1), 'Douyin now keeps the intent of its last republication');
  evidence(t, 'REP-08', { instructions: ['重新发布到抖音', '抖音再发一次', '重发抖音', '继续发布', '快手再发一次'], tool: 'publish', intents: seen, otherPlatform: { platform: 'kuaishou', root: firstRoot, state: 'UNKNOWN_AFTER_SUBMIT' },
    republications: publication().republications.length, effects: effects(f) });
});

test('a request to publish again is read as a publishing instruction for the named platforms only', async t => {
  const f = await publishedHost(t, { douyin: { state: 'PUBLISHED_VERIFIED' }, kuaishou: { state: 'PUBLISHED_VERIFIED' } });
  for (const [text, platforms] of [['重新发布到抖音和快手', ['douyin', 'kuaishou']], ['抖音重发', ['douyin']], ['再发一次', ['douyin', 'kuaishou']]]) {
    f.h.human(text);
    const result = await f.publish({ platforms });
    // The instruction reaches the publication flow: the reply carries the platform states, never "nothing was done this turn".
    assert.notEqual(result.publication, 'NO_ACTION_THIS_TURN', text + ' ' + JSON.stringify(result));
    assert.deepEqual(Object.keys(result.platforms ?? {}).sort(), [...platforms].sort(), text);
  }
});

test('REP-16: the publish-consent reader and the classifier agree on every wording of continuing and repeating a publication', () => {
  const PLATFORMS = ['douyin', 'wechat_channels', 'kuaishou'];
  for (const [text, type, platforms] of [
    ['继续发布', TASK_INSTRUCTION.RESUME_PUBLISH, PLATFORMS], ['接着发布', TASK_INSTRUCTION.RESUME_PUBLISH, PLATFORMS], ['恢复发布', TASK_INSTRUCTION.RESUME_PUBLISH, PLATFORMS],
    ['继续上传', TASK_INSTRUCTION.RESUME_PUBLISH, PLATFORMS], ['继续发布抖音', TASK_INSTRUCTION.RESUME_PUBLISH, ['douyin']],
    ['重新发布', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, PLATFORMS], ['重复发布', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, PLATFORMS], ['重发', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, PLATFORMS],
    ['再发一次', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, PLATFORMS], ['再发布一次', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, PLATFORMS],
    ['重新发布到抖音和快手', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, ['douyin', 'kuaishou']], ['抖音重发', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, ['douyin']],
    ['再次发布到快手', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, ['kuaishou']], ['把这条视频重新发布到视频号', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, ['wechat_channels']],
    ['再发到抖音一次', TASK_INSTRUCTION.INTENTIONAL_REPUBLISH, ['douyin']],
  ]) {
    assert.equal(classifyTaskInstruction(text).type, type, text);
    assert.equal(isHumanPublishTask(text), true, text);
    // Only the platforms the member named are destinations; an unnamed request keeps the offered ones.
    assert.deepEqual(productionPublishPlatforms({ rawText: text, humanMessageId: 'h' }, PLATFORMS), platforms, text);
  }
  for (const text of ['不要重新发布', '重新发布了吗', '如果失败就重新发布', '别重发', '继续发布了吗？']) {
    assert.equal(classifyTaskInstruction(text).actions.length, 0, text);
    assert.equal(isHumanPublishTask(text), false, text);
    assert.deepEqual(productionPublishPlatforms({ rawText: text, humanMessageId: 'h' }, PLATFORMS), [], text);
  }
});

// Host-level compatibility controls for a publication that stopped part-way: an instruction about the edit goes to the
// editing path, and a question reads the original status. Neither reaches a publisher write.
const UNFINISHED = { douyin: { state: 'FILE_SELECTED', next: 'RESUME' }, kuaishou: { state: 'UNKNOWN_AFTER_SUBMIT', may_have_submitted: true, next: 'STATUS_READ_ONLY' } };
const publisherCalls = calls => calls.filter(c => c.name.startsWith('platform_publish'));

test('control: "继续剪辑" during an unfinished publication goes to the editing path and reaches no publisher call', async t => {
  const f = await publishedHost(t, UNFINISHED);
  const before = effects(f), original = structuredClone(f.intents), mark = f.calls.length;
  f.h.human('继续剪辑');
  const edit = await f.h.call('produce_video', { source: '/materials/a.mp4', title: '成片标题', subtitles: false }).then(value);
  assert.match(edit.pipeline ?? '', /^produce:/, JSON.stringify(edit).slice(0, 300));
  assert.equal(edit.error, undefined, JSON.stringify(edit).slice(0, 300));
  const editing = f.calls.slice(mark);
  assert.ok(editing.some(c => c.name === 'video_settings'), 'the editing engine was called: ' + editing.map(c => c.name).join(','));
  // The publish tool under the same message is answered by the Host itself: no publisher call, so no publisher refusal.
  const answer = await f.publish({});
  assert.deepEqual([answer.publication, answer.error], ['NO_ACTION_THIS_TURN', undefined], JSON.stringify(answer).slice(0, 300));
  const made = f.calls.slice(mark);
  assert.deepEqual(publisherCalls(made), []);
  assert.deepEqual([effects(f).platformWrites, effects(f).platformReads, effects(f).published, effects(f).providerCreate],
    [before.platformWrites, before.platformReads, before.published, before.providerCreate]);
  assert.deepEqual(f.intents, original);
  assert.equal(pipelines(f.h).filter(p => p.kind === 'publish').length, 1);
  evidence(t, 'P0-04-control-A', { instruction: '继续剪辑', editPipeline: edit.pipeline, editStatus: edit.status, publishAnswer: answer.publication,
    invocations: made.map(c => [c.name, c.action ?? ''].join(':')), publisherCalls: 0, effects: effects(f) });
});

test('control: a question about an unfinished publication reads the original status and writes nothing', async t => {
  const f = await publishedHost(t, UNFINISHED);
  const before = effects(f), original = structuredClone(f.intents), mark = f.calls.length;
  const manifestPath = pipelines(f.h).find(p => p.kind === 'publish').data.manifestPath;
  f.h.human('为什么还没发出去');
  const status = value(await f.h.call('task_status', { manifestPath, platforms: ['kuaishou'], refresh: true }));
  assert.equal(status.platform_reads?.kuaishou?.state, 'UNKNOWN_AFTER_SUBMIT', JSON.stringify(status.platform_reads ?? status).slice(0, 300));
  const answer = await f.publish({});
  assert.deepEqual([answer.publication, answer.error], ['NO_ACTION_THIS_TURN', undefined], JSON.stringify(answer).slice(0, 300));
  const made = f.calls.slice(mark);
  assert.deepEqual(publisherCalls(made).map(c => [c.name, c.platforms[0], c.intentId]), [['platform_publish_status_read', 'kuaishou', original.kuaishou]]);
  assert.deepEqual([effects(f).platformWrites, effects(f).published, effects(f).providerCreate], [before.platformWrites, before.published, before.providerCreate]);
  assert.equal(effects(f).platformReads, before.platformReads + 1);
  assert.deepEqual(f.intents, original);
  evidence(t, 'P0-04-control-B', { instruction: '为什么还没发出去', statusRead: { platform: 'kuaishou', intent: original.kuaishou, state: status.platform_reads.kuaishou.state },
    publishAnswer: answer.publication, invocations: made.map(c => [c.name, ...(c.platforms ?? [])].join(':')), publisherWrites: 0, effects: effects(f) });
});


// A generation request that the readiness check released before anything ran, and an edit that reached its selection
// plan. `editFirst` reverses the order of the two requests. Readiness passes for the generation once `gate.blocked` is false.
async function releasedGenerationAndEdit(t, { editFirst = false } = {}) {
  const gate = { blocked: true }, generation = { characters: ['大陈'], prompt: '大陈介绍新品', dialogue: [{ speaker: '大陈', text: '欢迎了解新品。' }], duration_seconds: 5 };
  const edit = { source: '/materials/a.mp4', title: 'first', selectionGoal: '开场' }, texts = ['生成大陈的5秒介绍视频', '剪辑这个素材，先不发布'];
  const w = createWorld({ readiness: async request => ({ schema_version: 'huizuo-readiness.v1',
    items: request.pipeline === 'generation' && gate.blocked ? [{ id: 'roles', state: 'blocked', code: 'ROLE_ASSETS_INCOMPLETE', page: 'characters' }] : [] }) });
  const h = createHost(mod, w, { text: texts[editFirst ? 1 : 0] }), calls = [];
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  intercept(h, calls, async () => undefined);
  const refuse = async () => assert.equal(value(await h.call('seedance_generate', generation)).error?.code, 'ROLE_ASSETS_INCOMPLETE');
  const select = async () => {
    let r = value(await h.call('produce_video', edit));
    for (let i = 0; i < 50 && r?.action === 'selectionPrepared' && r.selection.nextOffset != null; i++)
      r = value(await h.call('produce_video', { selectionPage: { operationId: r.selection.operationId, offset: r.selection.nextOffset } }));
    assert.equal(r.action, 'selectionPrepared', JSON.stringify(r));
  };
  if (editFirst) { await select(); h.human(texts[0]); await refuse(); } else { await refuse(); h.human(texts[1]); await select(); }
  const of = kind => pipelines(h).find(p => p.kind === kind), runOf = p => Object.values(h.readRecord().taskRuns).find(run => run.plan.items.some(item => item.id === p.id));
  assert.deepEqual([runOf(of('seedance')).bindings[0].released === true, runOf(of('produce')).bindings[0].released === true], [true, false]);
  return { w, h, calls, gate, generation, edit, of, runOf };
}

test('REP-14: an earlier generation request released before it started does not turn the one edit in progress into a task choice', async t => {
  const f = await releasedGenerationAndEdit(t), before = effects(f), p = f.of('produce'), operationId = p.data.selectionContext.operationId;
  f.h.human('继续');
  const raw = await f.h.call('produce_video', f.edit), resumed = value(raw);
  assert.notEqual(resumed.error?.code, 'RESUME_CHOICE_REQUIRED', JSON.stringify(resumed));
  // The original edit itself answers: the same pipeline and operation, at the step it had reached.
  assert.deepEqual([raw.resume?.runId, resumed.pipeline, resumed.action, resumed.selection?.operationId], [f.runOf(p).id, p.id, 'selectionPrepared', operationId], JSON.stringify(resumed).slice(0, 300));
  assert.equal(f.h.readRecord().resumeChoice, undefined);
  // The same message cannot start anything else: other arguments and the released request both receive the edit's pointer.
  const other = value(await f.h.call('produce_video', { ...f.edit, title: 'other' }));
  f.gate.blocked = false;
  const released = value(await f.h.call('seedance_generate', f.generation));
  for (const r of [other, released]) assert.deepEqual([r.sameTask, r.pipeline, r.resume?.runId], ['RESUME_TARGET', p.id, f.runOf(p).id], JSON.stringify(r));
  assert.deepEqual(pipelines(f.h).map(x => [x.kind, x.status]).sort(), [['produce', f.of('produce').status], ['seedance', 'NEEDS_ATTENTION']]);
  assert.equal(f.runOf(f.of('seedance')).bindings[0].released, true);
  assert.deepEqual(effects(f), before);
  assert.equal(before.providerCreate, 0);
  evidence(t, 'REP-14', { instruction: '继续', openRuns: ['seedance released before start', 'produce at cutPlan'], tool: 'produce_video', pipeline: p.id, operationId,
    result: resumed.action, resumeFrom: raw.resume.resumeFrom, otherArguments: other.sameTask, releasedRequest: released.sameTask, effects: effects(f) });
});

test('REP-14 control: when the released request is the later one the member is still asked and nothing runs', async t => {
  const f = await releasedGenerationAndEdit(t, { editFirst: true }), before = effects(f);
  f.h.human('继续'); f.gate.blocked = false;
  for (const [name, args] of [['produce_video', f.edit], ['seedance_generate', f.generation]]) {
    const asked = value(await f.h.call(name, args));
    assert.equal(asked.error?.code, 'RESUME_CHOICE_REQUIRED', JSON.stringify(asked));
    assert.deepEqual(asked.candidates.map(c => c.materialName), ['大陈', 'a.mp4']);
  }
  assert.deepEqual(effects(f), before);
  evidence(t, 'REP-14-control', { order: ['edit', 'released generation'], instruction: '继续', asked: 'RESUME_CHOICE_REQUIRED', effects: effects(f) });
});

test('REP-14 control: only earlier released requests step aside; start times, stops and unstarted tasks decide nothing else', () => {
  const base = { ownerKey: 'owner', sessionHandle: 'h', sessionId: 's' };
  const run = (id, at, released) => ({ ...base, id, sentence: at ? { capturedAt: at } : {}, plan: { items: [{ id: 'p-' + id }] }, bindings: [{ pipelineId: 'p-' + id, ...(released ? { released: true } : {}) }], time: {}, result: {} });
  const started = id => ({ id: 'p-' + id, kind: 'produce', status: 'RUNNING', steps: [], data: { args: { selectionGoal: 'x' }, settingsSnapshot: { sha256: 'a'.repeat(64) }, selectionContext: { operationId: 'op-' + id, attemptId: 'a', transcriptSha256: 'f'.repeat(64) } } });
  const refused = id => ({ id: 'p-' + id, kind: 'seedance', status: 'NEEDS_ATTENTION', steps: [], data: { args: { characters: ['大陈'] }, settingsSnapshot: 'PENDING', readiness: { status: 'BLOCKED' } } });
  const record = () => ({ taskRuns: { old: run('old', '2026-12-01T07:55:42.944Z', true), now: run('now', '2026-12-01T13:29:27.863Z', false) }, pipelines: { 'p-old': refused('old'), 'p-now': started('now') } });
  const resolve = (rec, options = {}) => mod.pipelines.resolveResumeTarget(rec, { ...base, ...options });
  let rec = record();
  assert.deepEqual([resolve(rec).decision, resolve(rec).reason, resolve(rec).runId], ['ONE', 'EARLIER_STARTS_RELEASED', 'now']);
  assert.equal(resolve(rec, { ownerKey: 'other' }).reason, 'NO_OPEN_TASK');
  // A record without start times, or with the released request as the later one, keeps the question.
  rec = record(); rec.taskRuns.old.sentence = {};
  assert.equal(resolve(rec).decision, 'CHOOSE');
  rec = record(); rec.taskRuns.old.sentence.capturedAt = '2026-12-01T14:00:00.000Z';
  assert.deepEqual([resolve(rec).decision, resolve(rec).candidates.map(c => c.runId)], ['CHOOSE', ['old', 'now']]);
  // Two started tasks are never separated by their start times.
  rec = record(); rec.taskRuns.mid = run('mid', '2026-12-01T10:00:00.000Z', false); rec.pipelines['p-mid'] = started('mid');
  assert.deepEqual([resolve(rec).decision, resolve(rec).candidates.length], ['CHOOSE', 3]);
  // A task that has not captured its settings is not a started task.
  rec = record(); rec.pipelines['p-now'].data.settingsSnapshot = 'PENDING';
  assert.equal(resolve(rec).decision, 'CHOOSE');
  // A stopped task stays closed; the released request is then the only open one.
  rec = record(); rec.pipelines['p-now'].data.stop = { requestedAt: '2026-12-01T13:40:00.000Z' };
  assert.deepEqual([resolve(rec).decision, resolve(rec).reason, resolve(rec).runId], ['ONE', 'ONLY_OPEN_TASK', 'old']);
});

test('REP-19: a maintenance handoff without acknowledgement leaves the original operation resumable', async t => {
  const f = await exhausted(t);
  const original = f.original, pipeline = f.pipeline().id;
  const rows = f.h.ctx.sessions.get(SESSION).snapshotEvents();
  rows.push({type:'tool/call',seq:rows.length+1,time:3000,data:{id:'handoff',name:'baishang_maintenance_handoff',arguments:'{}'}},
    {type:'tool/result',seq:rows.length+2,time:3001,data:{id:'handoff',name:'baishang_maintenance_handoff',content:[{type:'text',text:JSON.stringify({external_delivery:'NOT_SENT',acknowledgement:'NOT_ACKNOWLEDGED'})}]}});
  f.h.human('继续剪辑');
  const mark = f.calls.length, outcome = await f.produce();
  assert.equal(outcome.status, 'DONE', JSON.stringify(outcome));
  assert.equal(f.pipeline().id,pipeline);
  assert.deepEqual(f.calls.slice(mark).filter(c=>c.action==='retryPreparation').map(c=>c.operationId),[original.operationId]);
  assert.deepEqual([effects(f).providerCreate,effects(f).platformWrites],[0,0]);
  evidence(t,'REP-19',{pipeline,operationId:original.operationId,terminal:outcome.status,effects:effects(f)});
});

test('REP-20: an explicit different material creates a separate local operation while preserving the earlier one', async t=>{
 const f=await exhausted(t), prior=f.pipeline(), mark=f.calls.length;
 f.h.human('改用另一条素材，剪辑 /materials/b.mp4，先不发布');
 const result=await f.produce({...f.args,source:'/materials/b.mp4'});
 const rows=pipelines(f.h);
 assert.equal(rows.length,2,JSON.stringify(result.error??result));
 assert.equal(rows.find(row=>row.id===prior.id).data.args.source,'/materials/a.mp4');
 const next=rows.find(row=>row.id!==prior.id);
 assert.equal(next.data.args.source,'/materials/b.mp4');
 assert.notEqual(next.data.humanSource,prior.data.humanSource);
 assert.equal(result.pipeline,next.id);
 assert.equal(f.calls.slice(mark).some(c=>c.action==='retryPreparation'&&c.operationId===f.original.operationId),false);
 assert.deepEqual([effects(f).providerCreate,effects(f).platformWrites],[0,0]);
 evidence(t,'REP-20',{previous:prior.id,previousOperation:f.original.operationId,current:next.id,currentOperation:next.data.selectionContext?.operationId??f.calls.slice(mark).find(c=>c.name==='video_settings_render')?.operationId,
  calls:f.calls.slice(mark).map(c=>[c.callId,c.name,c.action]),terminal:result.status,effects:effects(f)});
});

test('REP-15: the legacy task and local recovery round remain usable when optional fields are missing',async t=>{
 const f=await exhausted(t),pipeline=f.pipeline(),original=f.original;
 const rec=f.h.records.get(SID);
 const run=Object.values(rec.taskRuns).find(row=>row.plan.items.some(i=>i.id===pipeline.id));
 delete run.origin; delete run.planHistory; delete run.bindings[0].taskId;
 const retry=rec.pipelines[pipeline.id].data.localRecovery;
 delete retry.round; delete retry.roundBase; delete retry.roundStartedAt;
 assert.equal(f.h.records.save(rec.session,rec),true);
 f.h.human('请继续');
 const before=f.calls.length,result=await f.produce({});
 assert.equal(result.status,'DONE',JSON.stringify(result));
 assert.equal(result.pipeline,pipeline.id);
 assert.deepEqual(f.calls.slice(before).filter(c=>c.action==='retryPreparation').map(c=>c.operationId),[original.operationId]);
 assert.equal(pipelines(f.h).length,1);
 assert.deepEqual([effects(f).providerCreate,effects(f).platformWrites],[0,0]);
 evidence(t,'REP-15',{runId:run.id,pipeline:pipeline.id,operationId:original.operationId,calls:f.calls.slice(before).map(c=>[c.callId,c.name,c.action]),version:result.version,terminal:result.status});
});
