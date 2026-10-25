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

// Use the existing UI hook fixture without importing/registering its tests.
async function recoveryPanelPayload(postprocess, serviceCall) {
 const previous=await readFile(new URL('./r67-t2.test.mjs',import.meta.url),'utf8');
 const hooks=new Function(previous.slice(previous.indexOf('function hooks(){'),previous.indexOf('\nfunction loadClient('))+';return hooks;')();
 const hs=hooks();let factory;
 const code=await readFile(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
 new Function('window',code)({__ModuleLoader__:{load(value){factory=value.factory;}}});
 const client=factory(id=>id==='react'?hs.React:id==='@deepseek-ai/dsh-client-store'?{defineStore:x=>x}:{});
 const item={task,operationId:'operation-original',status:'FAILED'},calls=[];
 const view={...inspect.recovery,state:'FAILED',canRecover:true,postprocess};
 const props={sessionId:task.sessionId,openList(){throw Error('no navigation');},async readWorks(payload,_signal,epoch){
  calls.push({...payload,ownerEpoch:epoch??'epoch'});
  if(serviceCall)return serviceCall(calls.at(-1));
  return payload.action==='listOriginalRecovery'?{...list,items:[item]}:
   {...base,action:payload.action,source,recovery:view};
 }};
 hs.render(()=>client.workCardContracts.OriginalRecoveryPanel(props));
 const text=n=>typeof n==='string'?n:n?.children?.map(text).join('')??'';
 const find=(n,label)=>n?.type==='button'&&text(n)===label?n:n?.children?.map(x=>find(x,label)).find(Boolean);
 for(const label of ['只读查找原任务','只读核对原结果','恢复一次原本地处理']){
  const button=find(hs.tree,label);assert.ok(button,label);await button.props.onClick({nativeEvent:{isTrusted:true}});hs.render();
 }
 hs.dispose();assert.equal(calls.length,3);return calls.at(-1);
}
test('F20 actual original panel writes cross both strict native faces with observation authority',async()=>{
 for(const postprocess of [null,{workId:'work-original',version:1,durableJobId:'job-original'}]){
  const value=await recoveryPanelPayload(postprocess);
  assert.equal(value.action,postprocess?'retryPostprocess':'recoverOriginalRecovery');
  assert.equal(value.expectedObservation,'c'.repeat(64));
  for(const rows of descriptors){
   const method=rows.find(r=>r.method==='works'),codec=method.parameters[0].codec.create();
   assert.deepEqual(codec.parse(value),value);
   for(const change of [{ownerEpoch:''},{sessionId:''},{taskId:''},{operationId:''},{expectedObservation:'bad'},
    {expectedAttempt:1},{extra:true},...(postprocess?[{version:0},{version:1.5},{durableJobId:''},{workId:''}]:[])])
    assert.equal(codec.safeParse({...value,...change}).success,false,JSON.stringify(change));
   const missing={...value};delete missing.expectedObservation;assert.equal(codec.safeParse(missing).success,false);
   const response={...inspect,action:value.action};assert.deepEqual(method.result.create().parse(response),response);
   assert.deepEqual(method.result.create().parse({ok:false,action:value.action,error:{code:'ORIGINAL_OBSERVATION_CHANGED',message:'changed',retryable:false}}),
    {ok:false,action:value.action,error:{code:'ORIGINAL_OBSERVATION_CHANGED',message:'changed',retryable:false}});
  }
 }
});

import {registerHooks as recoveryHooks} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
recoveryHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {VideoWorkStore,digest:recoveryDigest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
async function originalServiceFixture(t) {
 const cwd=await mkdtemp(join(tmpdir(),'recovery-contract-')),accountOwner={memberId:'original',platformOrigin:'https://original.invalid'};
 const ownerKey=recoveryDigest(accountOwner),store=new VideoWorkStore(join(cwd,'video-works'));
 let current=true,sourceCurrent=true,calls=0;
 const header={id:task.sessionId,cwd,accountOwner},operationId='operation-original',at='2026-10-25T00:00:00.000Z';
 const selection={cwd,request:{task,operationId,source:{path:join(cwd,'controlled-source'),sha256:'b'.repeat(64)}}};
 const record={ownerKey,task,cwd,operationId,selection,intentDigest:recoveryDigest(selection),cancelled:false,render:null,
  createdAt:at,updatedAt:at,currentAttemptId:'attempt-original',attempts:[{attemptId:'attempt-original',status:'FAILED',stage:'STOPPED',errorCode:'ASR_TIMEOUT',hostAdopted:false,startedAt:at,updatedAt:at}]};
 await store.update(ownerKey,()=>{},state=>{state.preparations={[recoveryDigest(operationId)]:record};});
 const bindings={root:cwd,captureOwner:()=>({accountOwner,ownerEpoch:'epoch',assertCurrent(){if(!current)throw Error('revoked');}}),
  session:id=>id===header.id?header:undefined,
  readSourceConversation:async()=>({status:sourceCurrent?'available':'missing',sessionId:header.id,workspace:{path:cwd}})};
 const service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:cwd,
  sessionQuery:{listSessions:async()=>[],readSession:async()=>header,observeSession:async()=>({header,[Symbol.dispose](){}})},
  getPostprocessService:()=>adapter});
 const adapter={inspect:async()=>({ok:true,preparation:{task,operationId,attemptId:'attempt-original',status:'FAILED',processSettled:true,canRetry:true,recovery:{action:'reprocessRaw'}}}),
  retry:async(_input,authority)=>{await authority.assertCurrent();calls++;return {ok:false,error:{code:'CONTROLLED_UNKNOWN'}};}};
 t.after(async()=>{await service.close();await rm(cwd,{recursive:true,force:true});});
 const read=()=>store.read(ownerKey,()=>{});
 return {service,read,calls:()=>calls,revoke:()=>{current=false;},loseSource:()=>{sourceCurrent=false;},
  cancel:()=>store.update(ownerKey,()=>{},state=>{state.preparations[recoveryDigest(operationId)].cancelled=true;}),
  inspect:()=>service.call({action:'inspectOriginalRecovery',ownerEpoch:'epoch',...task,operationId}),
  payload:observation=>({action:'recoverOriginalRecovery',ownerEpoch:'epoch',...task,operationId,expectedObservation:observation})};
}
test('F20 real UI through both codecs consumes the original physical service claim once and retains UNKNOWN',async t=>{
 for(const rows of descriptors)await t.test(rows===descriptors[0]?'host':'remote',async t=>{
  const f=await originalServiceFixture(t),before=await f.read(),method=rows.find(r=>r.method==='works');
  const payload=await recoveryPanelPayload(null,async request=>{
   const decoded=method.parameters[0].codec.create().parse(request);
   try{return method.result.create().parse(await f.service.call(decoded));}
   catch(error){return method.result.create().parse({ok:false,action:request.action,error:{code:error.code,message:error.message,retryable:false}});}
  });
  assert.equal(f.calls(),1);
  const state=await f.read(),key=Object.keys(state.preparations)[0],saved=state.preparations[key];
  assert.equal(saved.originalCardRecovery.state,'UNKNOWN');assert.equal(saved.originalCardRecovery.code,'CONTROLLED_UNKNOWN');
  const original={...saved};delete original.originalCardRecovery;
  assert.deepEqual(original,before.preparations[key]);assert.deepEqual(state.works,before.works);
  await assert.rejects(f.service.call(payload),{code:'ORIGINAL_RECOVERY_CONSUMED'});assert.equal(f.calls(),1);
 });
});
test('F20 real service preserves owner source cancellation identity and UI-only guards before once claim',async t=>{
 for(const [name,change,expected] of [
  ['owner',p=>({...p,ownerEpoch:'other'}),'MEMBER_CHANGED'],
  ['session',p=>({...p,sessionId:'other'}),'SESSION_NOT_OWNED'],
  ['task',p=>({...p,taskId:'other'}),'ORIGINAL_TASK_BINDING_MISMATCH'],
  ['operation',p=>({...p,operationId:'other'}),'ORIGINAL_TASK_BINDING_MISMATCH'],
  ['observation',p=>({...p,expectedObservation:'f'.repeat(64)}),'ORIGINAL_OBSERVATION_CHANGED'],
  ...['workId','version','durableJobId'].map(field=>[field,p=>({...p,action:'retryPostprocess',workId:'work-original',version:1,durableJobId:'job-original',[field]:field==='version'?2:'other'}),'ORIGINAL_GENERATION_BINDING_UNAVAILABLE'])
 ])await t.test(name,async t=>{
  const f=await originalServiceFixture(t),inspection=await f.inspect(),before=await f.read();
  const p=change(f.payload(inspection.recovery.observation));
  for(const rows of descriptors)assert.deepEqual(rows.find(r=>r.method==='works').parameters[0].codec.create().parse(p),p);
  await assert.rejects(f.service.call(p),{code:expected});assert.equal(f.calls(),0);assert.deepEqual(await f.read(),before);
 });
 for(const name of ['caller','cancel','source','revoke','abort'])await t.test(name,async t=>{
  const f=await originalServiceFixture(t),inspection=await f.inspect(),p=f.payload(inspection.recovery.observation);
  if(name==='cancel')await f.cancel();if(name==='source')f.loseSource();if(name==='revoke')f.revoke();
  const before=await f.read();
  if(name==='source'||name==='cancel'){const result=await f.service.call(p);assert.equal(result.recovery.canRecover,false);
   if(name==='cancel')assert.equal(result.recovery.reason,'ORIGINAL_PREPARATION_NOT_RECOVERABLE');}
  else await assert.rejects(f.service.call(p,name==='caller'?{sessionId:task.sessionId}:undefined,name==='abort'?AbortSignal.abort():undefined),
   name==='abort'?{name:'AbortError'}:{code:name==='caller'?'UI_ONLY':name==='cancel'?'ORIGINAL_PREPARATION_NOT_RECOVERABLE':'MEMBER_CHANGED'});
  assert.equal(f.calls(),0);assert.deepEqual(await f.read(),before);
 });
});

test('F20 normal remotes bundle mounts the strict recovery contract used by the original panel',async()=>{
 let factory;const code=await readFile(new URL('../../core/packages/api/remotes/lib/client.js',import.meta.url),'utf8');
 new Function('window',code)({__ModuleLoader__:{load(v){factory=v.factory;}}});
 const exports=factory(id=>{throw Error('unexpected dependency '+id);}),contributions=[];
 const dispose=await exports.apply({remote:{$mount:async c=>{contributions.push(c);return ()=>{};}}});
 const methods=contributions.flatMap(c=>c.descriptors??[]).filter(r=>r.method==='works');assert.equal(methods.length,1);
 const codec=methods[0].parameters[0].codec.create();
 for(const postprocess of [null,{workId:'work-original',version:1,durableJobId:'job-original'}]){
  const payload=await recoveryPanelPayload(postprocess);assert.deepEqual(codec.parse(payload),payload);
  assert.equal(codec.safeParse({...payload,expectedAttempt:1}).success,false);
  assert.equal(codec.safeParse({...payload,expectedObservation:'bad'}).success,false);
 }
 await dispose();
});
