import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const lib = process.env.VIDEO_WIRE_LIB;
async function load(name) {
  if (!lib) return import(`../../core/packages/settings/video-settings/lib/${name}`);
  // Test saved App candidates with the same installed dependency, without a new profile or Host.
  const require = createRequire(process.env.VIDEO_WIRE_DEPENDENCY_BASE ?? new URL('../../core/packages/settings/video-settings/lib/typert.host.js', import.meta.url));
  const code = (await readFile(`${lib}/${name}`, 'utf8')).replace("from 'zod'", `from '${pathToFileURL(require.resolve('zod'))}'`);
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const host = await load('typert.host.js');
const remote = await load('typert.remote-client.js');
const descriptors = [host.TYPERT.invocations, remote.default.descriptors];
const request = { action: 'listOriginalRecovery', ownerEpoch: 'epoch', sessionId: 'session-original' };
const task = { sessionId: request.sessionId, taskId: 'task-original' };
const source = { status: 'available', reason: null };
const base = { ok: true, ownerKey: 'a'.repeat(64), ownerEpoch: 'epoch' };
const list = { ...base, action: request.action, sessionId: task.sessionId, source,
  items: [{ task, operationId: 'operation-original', sourceSha256: 'b'.repeat(64), status: 'FAILED', attemptId: 'attempt-original', workId: null, canRecover: false }],
  works: [{ workId: 'work-original', displayId: '20260808', task, versions: [{ version: 1, status: 'FAILED', operationId: 'operation-original' }] }], reason: null };
const inspect = { ...base, action: 'inspectOriginalRecovery', source, recovery: {
  postprocess: null, task, operationId: 'operation-original', sourceSha256: 'b'.repeat(64), attemptId: 'attempt-original',
  canRecover: false, reason: 'ORIGINAL_PROCESS_NOT_SETTLED', state: 'UNKNOWN', delivered: false,
  workId: null, resultVersion: null, observation: 'c'.repeat(64),
  history: [{ attemptId: 'attempt-original', status: 'FAILED', code: 'ASR_FAILED' }], previousRecovery: null,
} };

test('both native faces accept exact read-only original lookup and inspection requests', () => {
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').parameters[0].codec.create();
    for (const value of [request, { ...request, action: 'inspectOriginalRecovery', taskId: task.taskId, operationId: 'operation-original' }]) {
      assert.deepEqual(codec.parse(value), value);
    }
    for (const value of [{ ...request, sessionId: '' }, { ...request, privatePath: '/private' },
      { ...request, action: 'inspectOriginalRecovery' }, { ...request, action: 'recoverOriginalRecovery' },
      { ...request, action: 'retryPostprocess' }, { ...request, expectedObservation: 'c'.repeat(64) }]) {
      assert.equal(codec.safeParse(value).success, false, JSON.stringify(value));
    }
  }
});

test('both native faces preserve original bindings, blocked reasons, and committed result locators', () => {
  const delivered = structuredClone(inspect);
  Object.assign(delivered.recovery, { state: 'COMPLETED', delivered: true, workId: 'work-original', resultVersion: 1, reason: 'ORIGINAL_RESULT_AVAILABLE' });
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').result.create();
    for (const value of [list, inspect, delivered, { ...list, items: [], works: [], reason: 'ORIGINAL_PREPARATION_UNAVAILABLE' }]) {
      assert.deepEqual(codec.parse(value), value);
    }
    for (const mutate of [v => v.recovery.observation = 'not-a-hash', v => v.recovery.privatePath = '/private',
      v => v.recovery.task.sessionId = '', v => v.recovery.resultVersion = 1.5,
      v => v.recovery.delivered = true]) {
      const value = structuredClone(inspect); mutate(value);
      assert.equal(codec.safeParse(value).success, false);
    }
    const invalid = structuredClone(list); invalid.items[0].canRecover = true;
    assert.equal(codec.safeParse(invalid).success, false, 'list observations never authorize recovery');
  }
});

test('read-only original lookup errors cross the native boundary with their original code', () => {
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').result.create();
    for (const action of ['listOriginalRecovery', 'inspectOriginalRecovery']) {
      const value = { ok: false, action, error: { code: 'SESSION_NOT_OWNED', message: '原会话不可读取', retryable: false } };
      assert.deepEqual(codec.parse(value), value);
    }
  }
});


test('both emitted native faces preserve strict one-successor render proof fields',()=>{
 const continuation={expectedRevision:2,originalInputDigest:'a'.repeat(64),inputRevision:'b'.repeat(64),successorInputDigest:'c'.repeat(64)};
 const render={action:'render',ownerEpoch:'epoch',task,operationId:'original-render',targets:[{kind:'subtitle'}],content:{},source:{path:'/fixture/source.mp4',sha256:'d'.repeat(64)},continuation};
 const failure={ok:false,action:'render',error:{code:'FONT_UNAVAILABLE',message:'unavailable',retryable:false,execution:{state:'UNKNOWN'},
  preMediaRejection:{revision:2,inputDigest:'a'.repeat(64),inputRevision:'b'.repeat(64)}}};
 for(const rows of descriptors){
  const call=rows.find(row=>row.method==='call'),requestCodec=call.parameters[0].codec.create(),resultCodec=call.result.create();
  assert.deepEqual(requestCodec.parse(render),render);assert.deepEqual(resultCodec.parse(failure),failure);
  for(const changed of [{expectedRevision:1},{expectedRevision:2.5},{expectedRevision:Infinity},{originalInputDigest:'bad'},{inputRevision:'bad'},{successorInputDigest:'bad'},{extra:true}])
   assert.equal(requestCodec.safeParse({...render,continuation:{...continuation,...changed}}).success,false,JSON.stringify(changed));
  for(const changed of [{revision:1},{revision:2.5},{revision:Infinity},{inputDigest:'bad'},{inputRevision:'bad'},{extra:true}])
   assert.equal(resultCodec.safeParse({...failure,error:{...failure.error,preMediaRejection:{...failure.error.preMediaRejection,...changed}}}).success,false,JSON.stringify(changed));
  assert.equal(requestCodec.safeParse({...render,extra:true}).success,false);
  const {continuation:omitted,...ordinary}=render;assert.deepEqual(requestCodec.parse(ordinary),ordinary);
 }
});

test('normal session terminal retry faces retain the original strict request and result',async()=>{
 const h=await import('../../core/packages/api/session-controller/lib/typert.host.js');
 const r=await import('../../core/packages/api/session-controller/lib/typert.remote-client.js');
 for(const rows of [h.TYPERT.invocations,r.default.descriptors]){
  const call=rows.find(row=>row.method==='retryFailedTurn');assert.ok(call);
  const req=call.parameters[0].codec.create(),result=call.result.create();
  const inspect={sessionId:'session',failedEndSeq:60,action:'inspect'};
  const retry={...inspect,action:'retry',offerId:'00000000-0000-4000-8000-000000000001',requestId:'request',userMessageId:'human'};
  for(const v of [inspect,retry])assert.deepEqual(req.parse(v),v);
  for(const v of [{...inspect,extra:true},{...inspect,failedEndSeq:-1},{...inspect,failedEndSeq:1.5},{...retry,offerId:'bad'},{...inspect,action:'retry'}])assert.equal(req.safeParse(v).success,false);
  const v={available:false,consumed:true,reason:'retained',failedEndSeq:60};assert.deepEqual(result.parse(v),v);
  for(const bad of [{...v,extra:true},{...v,failedEndSeq:-1},{...v,newTurn:0}])assert.equal(result.safeParse(bad).success,false);
 }
});

test('both native render faces keep the strict original writer selector distinct from pre-media proof',()=>{
 const render={action:'render',ownerEpoch:'epoch',task,operationId:'original-render',targets:[{kind:'editing'}],content:{},source:{path:'/fixture/source.mp4',sha256:'d'.repeat(64)},
  writerContinuation:{recordId:'a'.repeat(64),preparedSha256:'b'.repeat(64)}};
 for(const rows of descriptors){
  const codec=rows.find(row=>row.method==='call').parameters[0].codec.create();
  assert.deepEqual(codec.parse(render),render);
  for(const bad of [{recordId:'bad'},{preparedSha256:'bad'},{recordId:'A'.repeat(64)},{root:'/private'},{ready:true},{preparedSha256:17}])
   assert.equal(codec.safeParse({...render,writerContinuation:{...render.writerContinuation,...bad}}).success,false,JSON.stringify(bad));
  const both={...render,continuation:{expectedRevision:2,originalInputDigest:'a'.repeat(64),inputRevision:'b'.repeat(64),successorInputDigest:'c'.repeat(64)}};
  assert.equal(codec.safeParse(both).success,false);
 }
});
