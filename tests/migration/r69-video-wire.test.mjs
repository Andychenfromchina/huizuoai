// R69 (Build 89) video wire: the rebased cumulative delta (provenance/video-wire-delta.json, r69PaidPathRebase) on all
// three faces, the Host typert face, the remote-client face and the shipped remotes bundle. The paid confirmation and the
// cost policy are gone from every call; the generation status carries the C-9 lifecycle, the closed `submission` block and
// D's CostJob exactly as the Host's own validator (generation-status.js) accepts them: the wire and the validator agree
// on every sample below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { TYPERT } from '../../core/packages/settings/video-settings/lib/typert.host.js';
import remote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';
registerHooks({ resolve(s, c, n) { if (s === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true }; return n(s, c); } });
const { validateGenerationStatus } = await import('../../app/input/packages/dsh-delivery-results/lib/generation-status.js');
const { projectCostJob } = await import('../../app/input/packages/dsh-delivery-results/lib/cost-job.js');

let factory;
new Function('window', readFileSync(new URL('../../core/packages/api/remotes/lib/client.js', import.meta.url), 'utf8'))({
  __ModuleLoader__: { load(value) { factory = value.factory; } } });
const contributions = [];
const client = factory(id => { throw Error('unexpected dependency ' + id); });
const dispose = await client.apply({ remote: { $mount: async c => { contributions.push(c); return () => {}; } } });
const shipped = contributions.flatMap(c => c.descriptors ?? []).filter(row => row.service === 'videoSettings');
await dispose();
const faces = { host: TYPERT.invocations, remote: remote.descriptors, bundle: shipped };
const codec = (rows, method, part) => { const row = rows.find(r => r.method === method); assert.ok(row, method); return part === 'result' ? row.result.create() : row.parameters[0].codec.create(); };

const at = n => new Date(Date.parse('2026-10-29T02:00:00.000Z') + n * 1000).toISOString();
const delivered = () => {
  const status = { schemaVersion: 1, durableJobId: 'original-id', revision: 9, phase: 'DELIVERED', code: null, updatedAt: at(300), elapsedMs: 300000,
    queuePosition: null, taskIdKnown: true, canCancel: false, providerOutcome: 'SUCCEEDED', providerBill: 'UNKNOWN', memberCharge: 'UNKNOWN',
    usage: { completionTokens: 123, totalTokens: 150 },
    lifecycle: { schemaVersion: 1, state: 'DELIVERED', terminal: true, occupiesCapacity: false, queue: null, providerTaskId: 'cgt-20261029-original', deadlineAt: null },
    submission: { schemaVersion: 1, requestId: 'request-original-id', attemptCount: 2,
      attempts: [{ n: 1, at: at(1), outcome: 'RATE_LIMITED', httpStatus: 429, providerCode: null }, { n: 2, at: at(95), outcome: 'ACCEPTED', httpStatus: 200, providerCode: null }],
      originalCheck: { verdict: 'NOT_ACCEPTED', checkedAt: at(90), reads: 2, reason: 'EMPTY_WINDOW' }, tasksCreated: 1 } };
  status.cost = projectCostJob({ status, quote: { model: 'doubao-seedance-2-5-260628', spec: { resolution: '720p', ratio: '16:9', durationSeconds: 5 } }, resubmissions: 1 });
  return status;
};
const queued = () => {
  const status = { schemaVersion: 1, durableJobId: 'queued-id', revision: 2, phase: 'QUEUED', code: null, updatedAt: at(5), elapsedMs: 5000,
    queuePosition: 1, taskIdKnown: false, canCancel: true, providerOutcome: 'UNKNOWN', providerBill: 'UNKNOWN', memberCharge: 'UNKNOWN',
    lifecycle: { schemaVersion: 1, state: 'QUEUED', terminal: false, occupiesCapacity: false,
      queue: { position: 1, queuedMs: 5000, reason: 'CAPACITY_FULL', blocked: null, active: 2, capacity: 2, checkedAt: at(5) }, providerTaskId: null, deadlineAt: null } };
  status.cost = projectCostJob({ status, quote: { model: 'doubao-seedance-2-5-260628', spec: { resolution: '720p', ratio: 'adaptive', durationSeconds: -1 } } });
  return status;
};
const response = status => ({ ok: true, action: 'readGeneration', ownerKey: 'a'.repeat(64), ownerEpoch: 'epoch',
  result: { workId: 'work-id', version: 1, durableJobId: status.durableJobId, generation: { status } } });
const accepted = status => { try { validateGenerationStatus(status, status.durableJobId); return true; } catch { return false; } };

test('R69 wire: the samples are real Host statuses (validator) and D\'s CostJob', () => {
  assert.equal(accepted(delivered()), true);
  assert.equal(accepted(queued()), true);
  assert.deepEqual(delivered().cost, { jobId: 'original-id', provider: 'volcengine-ark', model: 'doubao-seedance-2-5-260628', spec: '720p · 16:9 · 5 秒',
    requestRef: 'request-original-id', providerTaskId: 'cgt-20261029-original', usage: { completionTokens: 123, totalTokens: 150 }, status: 'COMPLETED',
    originalChecked: true, resubmissions: 1 });
  assert.equal(queued().cost.status, 'QUEUED');
});

for (const [face, rows] of Object.entries(faces)) {
  test(`R69 wire (${face}): no paid confirmation and no cost policy on any call`, () => {
    const call = codec(rows, 'call'), works = codec(rows, 'works');
    const concurrency = { action: 'saveGenerationConcurrency', ownerEpoch: 'epoch', expectedRevision: 'a'.repeat(64), maxConcurrent: 2 };
    assert.deepEqual(call.parse(concurrency), concurrency);
    for (const value of [{ action: 'readCostPolicy', ownerEpoch: 'epoch' }, { action: 'saveCostPolicy', ownerEpoch: 'epoch', expectedRevision: 'a'.repeat(64),
      policy: { mode: 'always', currency: 'CNY', amount_scale: 1000000, max_amount_units: null } }]) assert.equal(call.safeParse(value).success, false, value.action);
    const job = { ownerEpoch: 'epoch', workId: 'work-id', version: 1, durableJobId: 'original-id' };
    assert.deepEqual(works.parse({ action: 'readGeneration', ...job }), { action: 'readGeneration', ...job });
    assert.deepEqual(works.parse({ action: 'cancelGeneration', ...job, expectedRevision: 3 }), { action: 'cancelGeneration', ...job, expectedRevision: 3 });
    assert.equal(works.safeParse({ action: 'confirmGeneration', ...job, expectedRevision: 3 }).success, false);
  });

  test(`R69 wire (${face}): the status takes lifecycle, submission and cost exactly where the Host validator does`, () => {
    const result = codec(rows, 'works', 'result');
    for (const status of [delivered(), queued()]) assert.deepEqual(result.parse(response(status)), response(status));
    const { lifecycle, submission, cost, ...b88 } = delivered();
    assert.equal(result.safeParse(response(b88)).success, true, 'a status without the R69 blocks stays valid');
    const cases = {
      'retired phase WAITING_FOR_RIGHTS': s => { s.phase = 'WAITING_FOR_RIGHTS'; },
      'retired phase NEEDS_CONFIRMATION': s => { s.phase = 'NEEDS_CONFIRMATION'; },
      'cost state disagrees with the status': s => { s.cost.status = 'NOT_CHARGED'; },
      'cost carries an amount': s => { s.cost.amountUnits = '1230'; },
      'cost request differs from the submission': s => { s.cost.requestRef = 'request-other'; },
      'cost usage dropped on a completed job': s => { s.cost.usage = null; },
      'cost provider task differs': s => { s.cost.providerTaskId = 'cgt-other'; },
      'cost for another job': s => { s.cost.jobId = 'other-id'; },
      'more than two resubmissions': s => { s.cost.resubmissions = 3; },
      'no task created but an attempt was accepted': s => { s.submission.tasksCreated = 0; s.cost = projectCostJob({ status: s, quote: { model: 'doubao-seedance-2-5-260628' }, resubmissions: 1 }); },
      'submission for another request': s => { s.submission.requestId = 'request-other'; },
      'attempt numbering broken': s => { s.submission.attempts[0].n = 2; },
      'a queue outside QUEUED': s => { s.lifecycle.queue = queued().lifecycle.queue; },
      'unknown lifecycle key': s => { s.lifecycle.privatePath = '/private'; },
    };
    for (const [name, mutate] of Object.entries(cases)) {
      const status = delivered(); mutate(status);
      assert.equal(accepted(status), false, `validator: ${name}`);
      assert.equal(result.safeParse(response(status)).success, false, `${face}: ${name}`);
    }
  });
}

for (const [face, rows] of Object.entries(faces)) {
  test('R69 provider A (' + face + '): final rejection and retry-backoff stay distinct', () => {
    const result = codec(rows, 'works', 'result');
    const rejected = queued();
    delete rejected.cost; delete rejected.lifecycle;
    Object.assign(rejected, { phase: 'FAILED', providerOutcome: 'REJECTED', canCancel: false,
      providerError: { code: 'InvalidParameter', field: 'content', retryable: false, httpStatus: 400 } });
    assert.equal(accepted(rejected), true);
    assert.deepEqual(result.parse(response(rejected)), response(rejected));
    for (const code of [429, 500, 502, 503, 504]) {
      const retry = queued();
      delete retry.cost;
      retry.lifecycle.queue.reason = 'RETRY_BACKOFF';
      retry.submission = { schemaVersion: 1, requestId: 'request-queued-id', attemptCount: 1,
        attempts: [{ n: 1, at: at(1), outcome: code === 429 ? 'RATE_LIMITED' : 'UNKNOWN', httpStatus: code, providerCode: null }],
        originalCheck: { verdict: 'PENDING', checkedAt: at(4), reads: 1, reason: 'SETTLING' }, tasksCreated: null };
      assert.equal(accepted(retry), true);
      assert.deepEqual(result.parse(response(retry)), response(retry));
      retry.providerError = { code: code === 429 ? 'CREATE_RATE_LIMITED' : 'GENERATION_UNAVAILABLE',
        field: 'submission', retryable: true, httpStatus: code };
      assert.equal(accepted(retry), false);
      assert.equal(result.safeParse(response(retry)).success, false);
    }
  });
  test('R69 D (' + face + '): exact report selector, stop and regeneration acknowledgements cross the actual codec', () => {
    const base = { sessionId: 'session-id', ownerEpoch: 'owner-epoch', runId: 'run-original', requestId: 'request-uuid' };
    const selector = codec(rows, 'readRunReport');
    for (const query of [{ sessionId: base.sessionId, ownerEpoch: base.ownerEpoch, runId: base.runId },
      { sessionId: base.sessionId, ownerEpoch: base.ownerEpoch, turn: 4 }]) assert.deepEqual(selector.parse(query), query);
    assert.equal(selector.safeParse({ sessionId: base.sessionId, ownerEpoch: base.ownerEpoch }).success, false);
    assert.equal(selector.safeParse({ sessionId: base.sessionId, ownerEpoch: base.ownerEpoch, runId: base.runId, turn: 4 }).success, false);
    assert.deepEqual(codec(rows, 'stopRunReport').parse(base), base);
    for (const state of ['STOPPING', 'STOPPED']) {
      const value = { runId: base.runId, requestId: base.requestId, state, revision: 3 };
      assert.deepEqual(codec(rows, 'stopRunReport', 'result').parse(value), value);
    }
    const request = { ...base, stepId: 'step-id', workId: 'work-id', version: 2 };
    assert.deepEqual(codec(rows, 'regenerateRunReport').parse(request), request);
    for (const state of ['ACCEPTED', 'FAILED']) {
      const value = { runId: base.runId, requestId: base.requestId, newRunId: 'one-child', state };
      assert.deepEqual(codec(rows, 'regenerateRunReport', 'result').parse(value), value);
    }
    assert.equal(codec(rows, 'regenerateRunReport', 'result').safeParse({ runId: base.runId, state: 'ACCEPTED' }).success, false);
    assert.deepEqual(codec(rows, 'readRunReportAccount').parse(base), base);
    const account = { state: 'READ_ONLY', tasks: [{ status: 'RUNNING', usage: { totalTokens: 1 } }] };
    assert.deepEqual(codec(rows, 'readRunReportAccount', 'result').parse(account), account);
  });
  test('R69 recursive ingest JSON (' + face + '): nested codec references are defined', () => {
    const source = { kind: 'video', path: '/fixture/video.mp4', sha256: 'a'.repeat(64) };
    const ingest = { schemaVersion: 1, originalSource: source, workingSource: source,
      clock: { id: 'clock-id', videoStreamIndex: 0, audioStreamIndex: 1, frameRate: { numerator: 30, denominator: 1 },
        videoOriginSeconds: 0, audioOriginSamples: 0, nativeAudioRate: 48000, analysisSampleRate: 16000, frameCount: 30, durationSeconds: 1 },
      normalization: { mode: 'none', parameters: { nested: [true, { depth: [1, null] }] },
        receipt: [{ done: [false] }], implementationSha256: 'b'.repeat(64), cacheKey: null } };
    const value = { ok: true, action: 'selectionFramesPrepared', ownerKey: 'c'.repeat(64), ownerEpoch: 'epoch', defaultsRevision: 'revision',
      selectionFrames: { task: { sessionId: 'session', taskId: 'task' }, operationId: 'operation', attemptId: 'attempt', ingest,
        coordinateSystem: 'WORKING_SOURCE_SECONDS', frames: [], speechEvidence: 'TRANSCRIBED', wavSha256: 'd'.repeat(64), transcriptSha256: 'e'.repeat(64) } };
    assert.deepEqual(codec(rows, 'call', 'result').parse(value), value);
  });
}

for(const [face,rows] of Object.entries(faces))test(`PRD per-source input retains its closed shape through ${face}`,()=>{
 const input=codec(rows,'call');const source={path:'/ordinary/原素材 A.mp4',sha256:'a'.repeat(64)};
 const request={action:'render',ownerEpoch:'epoch',task:{sessionId:'session',taskId:'task'},targets:[{kind:'editing'}],content:{},source,
  operationId:'composed',selectionSources:Array.from({length:105},(_,i)=>({operationId:'source-'+i,attemptId:'attempt',transcriptSha256:'b'.repeat(64),ranges:[{startSeconds:0,endSeconds:1}]})),
  sourcePlan:{mode:'concat',clips:Array.from({length:105},()=>({source,startSeconds:0,endSeconds:1}))}};
 assert.deepEqual(input.parse(request),request);
 for(const mutate of [r=>r.selectionSources[0].trust=true,r=>r.selectionSources[0].transcriptSha256='bad',r=>r.selectionSources[0].ranges[0].privatePath='/private',r=>r.selectionSources=Array(129).fill(r.selectionSources[0])]){
  const changed=structuredClone(request);mutate(changed);assert.equal(input.safeParse(changed).success,false);
 }
});


for (const [face, rows] of Object.entries(faces)) {
  test(`Build90 platform copy (${face}): separate authored bodies survive render and selection codecs`, () => {
    const call=codec(rows,'call');
    const platformCopy={douyin:{title:'现场步骤',description:'先固定底座\n再检查连接',lead:'两个步骤'},wechat_channels:{title:'安装顺序',description:'视频号的独立正文'}};
    const input={action:'render',ownerEpoch:'epoch',task:{sessionId:'session',taskId:'task'},operationId:'render-op',targets:[{kind:'subtitle'}],source:{sourceId:'source'},content:{platformCopy}};
    assert.deepEqual(call.parse(input),input);
    const plan={attemptId:'attempt',transcriptSha256:'a'.repeat(64),ranges:[{startSeconds:0,endSeconds:2}],reason:'完整操作步骤',platformCopy};
    assert.deepEqual(call.parse({...input,selectionPlan:plan}),{...input,selectionPlan:plan});
    for(const bad of [{},{other:platformCopy.douyin},{douyin:{title:'缺正文'}},{douyin:{...platformCopy.douyin,extra:true}},{wechat_channels:{...platformCopy.wechat_channels,lead:'错误平台字段'}},{douyin:{...platformCopy.douyin,title:'两\n行'}},{douyin:{...platformCopy.douyin,description:'   '}}]) {
      assert.equal(call.safeParse({...input,content:{platformCopy:bad}}).success,false);
      assert.equal(call.safeParse({...input,selectionPlan:{...plan,platformCopy:bad}}).success,false);
    }
  });
  test(`Build90 continuation (${face}): copy-only flag and guarded context audit survive the actual codecs`,()=>{
    const call=codec(rows,'call'), task={sessionId:'session',taskId:'task'};
    const input={action:'render',ownerEpoch:'epoch',task,operationId:'render-op',targets:[{kind:'editing'}],source:{sourceId:'source'},content:{platformCopy:{douyin:{title:'现场步骤',description:'先固定底座，再检查连接'}}},sourceCopy:true};
    assert.deepEqual(call.parse(input),input);
    assert.equal(call.safeParse({...input,sourceCopy:false}).success,false);
    assert.equal(call.safeParse({...input,editing:{outputEncoding:{codec:'source-copy'}}}).success,false);
    const dialogue={task,operationId:'render-op',sourceSha256:'b'.repeat(64),wavSha256:'c'.repeat(64),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',contextProposalCount:1,
      corrections:[{wordIndex:0,originalText:'三家',text:'商家',evidence:{kind:'CONTEXT_ONLY',context:'COMMON_WORD',note:'上下文判断，不是听音证据'}}],sentences:[{firstWordIndex:0,lastWordIndex:0}]};
    const request={...input,sourceCopy:undefined,targets:[{kind:'subtitle'}],selectionPlan:{attemptId:'a',transcriptSha256:'a'.repeat(64),ranges:[{startSeconds:0,endSeconds:1}],reason:'完整词界',dialogue}};
    delete request.sourceCopy;
    assert.deepEqual(call.parse(request),request);
    for(const count of [-1,0,1.5,1001])assert.equal(call.safeParse({...request,selectionPlan:{...request.selectionPlan,dialogue:{...dialogue,contextProposalCount:count}}}).success,false);
    for(const evidence of [{kind:'AUDIO_REVIEW',context:'COMMON_WORD',note:'错误分类'},{kind:'CONTEXT_ONLY',context:'invented',note:'错误分类'}])
      assert.equal(call.safeParse({...request,selectionPlan:{...request.selectionPlan,dialogue:{...dialogue,corrections:[{...dialogue.corrections[0],evidence}]}}}).success,false);
  });
}
