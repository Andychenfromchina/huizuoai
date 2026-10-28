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
  const recovery={...render,writerContinuation:{...render.writerContinuation,recoveryOnly:true}};
  // GEN2-F01: recoveryOnly is a render-level contract, never a writer selector field.
  // The previous codec-only acceptance is retained in the frozen before/RED evidence.
  assert.equal(codec.safeParse(recovery).success,false);
  assert.equal(codec.safeParse({...recovery,recoveryOnly:true}).success,false);
  assert.deepEqual(codec.parse({...render,recoveryOnly:true}),{...render,recoveryOnly:true});
  assert.equal(codec.safeParse({...recovery,writerContinuation:{...recovery.writerContinuation,recoveryOnly:false}}).success,false);
  assert.equal(codec.safeParse({...recovery,writerContinuation:{...recovery.writerContinuation,recoveryOnly:'true'}}).success,false);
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
 if(specifier==='@deepseek-ai/dsh-tools')return {url:new URL('../../core/packages/core/tools/lib/types/json-schema.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
},load(url,context,next){
 const loaded=next(url,context);
 if(!url.endsWith('/dsh-delivery-results/lib/work-service.js'))return loaded;
 const source=Buffer.from(loaded.source).toString();
 const target='return structuredClone(record?{...record,...(recoveryHistory.length?{recoveryHistory}:{})}:null);';
 assert.equal(source.split(target).length,2);
 // Fault injection after the real persisted read and all original preparation
 // validation; no replacement of asrPreparation, retry, Store, or Engine.
 return {...loaded,source:source.replace(target,'const projection=structuredClone(record?{...record,...(recoveryHistory.length?{recoveryHistory}:{})}:null);globalThis[Symbol.for("F21.returnReadbackFault")]?.(projection);return projection;')};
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

async function normalRecoveryDescriptors(){
 let factory;const code=await readFile(new URL('../../core/packages/api/remotes/lib/client.js',import.meta.url),'utf8');
 new Function('window',code)({__ModuleLoader__:{load(v){factory=v.factory;}}});
 const exports=factory(id=>{throw Error('unexpected dependency '+id);}),contributions=[];
 const dispose=await exports.apply({remote:{$mount:async c=>{contributions.push(c);return ()=>{};}}});
 const owners=contributions.filter(c=>c.descriptors?.some(r=>r.method==='works'));assert.equal(owners.length,1);
 return {rows:owners[0].descriptors,dispose};
}
test('F20 normal remotes bundle mounts the strict recovery contract used by the original panel',async()=>{
 const {rows,dispose}=await normalRecoveryDescriptors();
 const methods=rows.filter(r=>r.method==='works');assert.equal(methods.length,1);
 const codec=methods[0].parameters[0].codec.create();
 for(const postprocess of [null,{workId:'work-original',version:1,durableJobId:'job-original'}]){
  const payload=await recoveryPanelPayload(postprocess);assert.deepEqual(codec.parse(payload),payload);
  assert.equal(codec.safeParse({...payload,expectedAttempt:1}).success,false);
  assert.equal(codec.safeParse({...payload,expectedObservation:'bad'}).success,false);
 }
 await dispose();
});

test('GEN2 render recovery agrees across normal remotes native faces and emitted Engine guards',async t=>{
 const {validateRequest}=await import('../../core/packages/settings/video-settings/lib/types/validation.js');
 const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/lib/types/engine.js');
 const bundle=await normalRecoveryDescriptors();t.after(bundle.dispose);
 const plain={action:'render',ownerEpoch:'epoch',task,operationId:'original-render',targets:[{kind:'editing'}],content:{},source:{path:'/fixture/source.mp4',sha256:'d'.repeat(64)}};
 const writer={...plain,writerContinuation:{recordId:'a'.repeat(64),preparedSha256:'b'.repeat(64)}};
 const cases=[
  ['ordinary',plain,true,true],['writer',writer,true,true],
  ['top-level true',{...plain,recoveryOnly:true},true,true],['writer with top-level true',{...writer,recoveryOnly:true},true,true],
  ...[true,false,'true'].map(flag=>['nested '+JSON.stringify(flag),{...writer,writerContinuation:{...writer.writerContinuation,recoveryOnly:flag}},false,false]),
  ['both true',{...writer,recoveryOnly:true,writerContinuation:{...writer.writerContinuation,recoveryOnly:true}},false,false],
  ['nested extra',{...writer,writerContinuation:{...writer.writerContinuation,extra:true}},false,false],
  ['top-level false',{...plain,recoveryOnly:false},false,false],['top-level string',{...plain,recoveryOnly:'true'},false,false],
  ['top-level extra',{...plain,extra:true},false,false],
  // JSON-shape validation alone accepts these strings/selectors; the real render guard rejects them.
  ['bad record hash',{...writer,writerContinuation:{...writer.writerContinuation,recordId:'bad'}},false,true],
  ['bad prepared hash',{...writer,writerContinuation:{...writer.writerContinuation,preparedSha256:'bad'}},false,true],
  ['uppercase hash',{...writer,writerContinuation:{...writer.writerContinuation,recordId:'A'.repeat(64)}},false,true],
  ['conflicting selectors',{...writer,continuation:{expectedRevision:2,originalInputDigest:'a'.repeat(64),inputRevision:'b'.repeat(64),successorInputDigest:'c'.repeat(64)}},false,true],
 ];
 const cwd=await mkdtemp(join(tmpdir(),'recovery-contract-'));let allocations=0,downstream=0;
 const captured={accountOwner:{platformOrigin:'https://original.invalid',memberId:'original'},ownerEpoch:'epoch',assertCurrent(){}};
 const forbidden=async()=>{allocations++;throw Error('business boundary must not be crossed');};
 const engine=new VideoSettingsEngine({root:cwd,captureOwner:()=>captured,checkRenderAdmission:forbidden,
  reserveExecution:forbidden,ingestExecution:forbidden,prepareIngest:forbidden});
 // Keep actual perform/dispatch/render and physical Store. Only the downstream business body is controlled.
 engine.renderInternal=async()=>{downstream++;return {action:'render',render:{workId:'controlled',version:1}};};
 t.after(async()=>{await engine.close();await rm(cwd,{recursive:true,force:true});});
 const id=engine.identity(),before=await engine.store.read(id.ownerKey,id.check);
 for(const [name,input,accepted,shapeAccepted] of cases)await t.test(name,async()=>{
  let shape=true;try{validateRequest(input);}catch(error){shape=false;assert.equal(error.code,'INVALID_REQUEST');}
  assert.equal(shape,shapeAccepted,'actual emitted validator');
  downstream=0;
  if(accepted){await engine.render(input,id,undefined,new AbortController().signal);assert.equal(downstream,1,'real render guard reaches controlled downstream');}
  else{
   const denied=await engine.call(input);assert.equal(denied.ok,false);
   assert.equal(denied.error.code,shapeAccepted?'RENDER_WRITER_CONTINUATION_CONFLICT':'INVALID_REQUEST');
   assert.equal(downstream,0,'invalid form cannot reach downstream business');
  }
  assert.equal(allocations,0);assert.deepEqual(await engine.store.read(id.ownerKey,id.check),before);
  const observed=[];
  for(const [face,rows] of [['host',descriptors[0]],['remote',descriptors[1]],['normal bundle',bundle.rows]]){
   const codec=rows.find(row=>row.method==='call').parameters[0].codec.create();let dispatches=0;
   const send=value=>{const decoded=codec.parse(value);dispatches++;return decoded;};
   let decoded,thrown=false;try{decoded=send(input);}catch{thrown=true;}
   if(!thrown)assert.deepEqual(decoded,input,face);
   observed.push({face,accepted:!thrown,dispatches});
  }
  assert.deepEqual(observed,['host','remote','normal bundle'].map(face=>({face,accepted,dispatches:accepted?1:0})),
   'all actual codecs agree; illegal input dispatches zero transport requests');
 });
});

// F21 exercises the original ingress and physical ledgers. Only external ASR
// and renderer output are controlled; recovery, its adapter and bound reads are real.
let ingressModules;
async function originalIngressModules() {
 return ingressModules??= (async()=>{
  const {stripTypeScriptTypes}=await import('node:module');
  recoveryHooks({resolve(specifier,context,next){
   if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
   if(specifier==='@deepseek-ai/dsh-tools')return {url:new URL('../../core/packages/core/tools/lib/types/json-schema.js',import.meta.url).href,shortCircuit:true};
   if(specifier==='./types.js'&&context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('../../core/packages/settings/video-settings/src/types.ts',import.meta.url).href,shortCircuit:true};
   return next(specifier,context);
  },load(url,context,next){const value=next(url,context);
   return url.includes('/video-settings/src/')&&url.endsWith('.ts')?{format:'module',source:stripTypeScriptTypes(Buffer.from(value.source).toString(),{mode:'transform'}),shortCircuit:true}:value;
  }});
  const [{VideoSettingsEngine},{createOriginalPostprocessService}]=await Promise.all([
   import('../../core/packages/settings/video-settings/src/engine.ts'),import('../../app/input/packages/dsh-delivery-results/lib/index.js')]);
  return {VideoSettingsEngine,createOriginalPostprocessService};
 })();
}
async function originalIngressFixture(t,{outcome='render',change=()=>{},persist=true,hold}={}) {
 const {VideoSettingsEngine,createOriginalPostprocessService}=await originalIngressModules();
 const {mkdir,writeFile,realpath}=await import('node:fs/promises');
 const {dirname,relative}=await import('node:path');
 const {createHash}=await import('node:crypto'),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const cwd=await realpath(await mkdtemp(join(tmpdir(),'recovery-contract-'))),accountOwner={memberId:'original',platformOrigin:'https://original.invalid'};
 const ownerKey=recoveryDigest(accountOwner),store=new VideoWorkStore(join(cwd,'video-works')),at='2026-10-26T00:00:00.000Z';
 const workId='work-original',durableJobId='durable-original',originalOperation='generation-original';
 const immutable=new Map(),trace=[],snapshots=[];
 const file=async(path,bytes,retain=false)=>{path=join(cwd,path);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
  if(retain)immutable.set(path,Buffer.from(bytes));return {path,sha256:sha(bytes)};};
 const source=await file('original/video.fixture','original generated source fixture',true);
 const fees=await file('original/fees.json',JSON.stringify({requestId:'original-request',providerTaskId:'original-provider-task',createCount:1,chargedUnits:1,outcome:'SUCCEEDED'}),true);
 const model='doubao-seedance-2-0-260128',job={schema_version:'ark-human-video-job.v7',job_id:task.taskId,version:'V1',output_dir:'.',settings:{model},
  provider_binding:{schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model,endpointId:null,credentialRef:'ARK_API_KEY'}};
 const jobFile=await file('original/job.json',JSON.stringify(job),true),jobDigest=recoveryDigest(job);
 const receiptValue={schema_version:'ark-generation-completion.v2',request_id:'original-request',provider:'volcengine-ark',state:'SUCCEEDED',job_id:task.taskId,
  job_digest:jobDigest,task_id:'original-provider-task',video:{path:relative(cwd,source.path),sha256:source.sha256}};
 const receiptFile=await file('original/completion.json',JSON.stringify(receiptValue),true);
 const durable={schemaVersion:1,durableJobId,registrationKey:'original-request',receiptPath:relative(cwd,receiptFile.path),receiptSha256:receiptFile.sha256};
 const durableRecord={durableJobId,ownerKey,providerKey:'original-provider',accountKey:'original-account',requestId:'original-request',taskId:'original-provider-task',jobDigest,outputDir:dirname(source.path),
  binding:{...task,workId,reservationId:'original-reservation',operationId:originalOperation,version:'V1',jobPath:relative(cwd,jobFile.path),jobSha256:jobFile.sha256}};
 const operationId='generation-postprocess-'+recoveryDigest([durableJobId,jobDigest]),attemptId='attempt-original',binding={ownerKey,...task,operationId};
 const requestFile=await file('media-output/asr-preparations/'+sha(JSON.stringify(binding)).slice(0,32)+'/'+attemptId+'/request.json','{}',true);
 const wav=await file('original/asr.wav','original audio fixture',true),transcript=await file('original/transcript.json','{"words":[]}',true);
 const runtime={ffmpeg:requestFile,ffprobe:requestFile},asrRuntime={runtimeManifest:requestFile,worker:requestFile,producer:requestFile};
 const selection={cwd,request:{action:'render',task,operationId,redoOfVersion:1,source:{...source}},
  selected:{source:{...source,kind:'audio'},fonts:[]},sourceBinding:{sessionId:task.sessionId},runtime,asrRuntime,rendererIdentity:{build:'fixture'}};
 const parameters={binding,attemptId,input:wav,language:'auto'};
 const analysis={schemaVersion:1,source:{...source},wav,pcmSha256:wav.sha256,samples:1,sampleRate:16000,channels:1,sampleWidth:2,audioStreamIndex:0,
  mediaClock:{formatStartSeconds:0,videoStartSeconds:0,audioStartSeconds:0,audioStartPts:0,audioTimeBase:'1/16000'},runtime};
 const failed={status:'FAILED',code:'ASR_TIMEOUT',processSettled:true,binding,request:requestFile,automaticRetry:false};
 const attempt={attemptId,status:'FAILED',stage:'STOPPED',errorCode:'ASR_TIMEOUT',hostAdopted:false,startedAt:at,updatedAt:at,
  parameters,analysis,result:failed,writer:{pid:process.pid,instanceId:'00000000-0000-4000-8000-000000000001'}};
 const record={ownerKey,task,cwd,operationId,selection,intentDigest:recoveryDigest(selection),cancelled:false,render:null,
  createdAt:at,updatedAt:at,currentAttemptId:attemptId,attempts:[attempt]};
 const generated={version:1,kind:'generate',status:'COMPLETED',operationId:originalOperation,reservationId:'original-reservation',
  requestDigest:recoveryDigest({task}),snapshot:{task},artifacts:[],durableGeneration:durable};
 await store.update(ownerKey,()=>{},state=>{state.works[workId]={workId,displayId:'original',task,cwd,grants:{[task.sessionId]:{enabled:true,revision:1}},versions:[generated]};
  state.preparations={[recoveryDigest(operationId)]:record};state.events['original-history']={workId,version:1,digest:recoveryDigest(receiptValue)};});
 const captured={accountOwner,ownerEpoch:'epoch',generation:'original',assertCurrent(){}},header={id:task.sessionId,cwd,accountOwner,currentTask:task};
 const unchanged=async()=>{for(const [path,bytes] of immutable)assert.deepEqual(await readFile(path),bytes,path);};
 let adapter,service,rendererCalls=0;
 const bindings={root:cwd,captureOwner:()=>captured,session:id=>id===task.sessionId?header:undefined,
  readSourceConversation:async()=>({status:'available',sessionId:header.id,workspace:{path:cwd}})};
 service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:cwd,getPostprocessService:()=>adapter,
  sessionQuery:{listSessions:async()=>[],readSession:async()=>header,observeSession:async()=>({header,[Symbol.dispose](){}})},
  captureGenerationDelivery:async id=>{assert.equal(id,durableJobId);trace.push('original-durable-delivery');await unchanged();
   return {record:durableRecord,receipt:{receiptPath:durable.receiptPath,receiptSha256:durable.receiptSha256,value:receiptValue},
    check(){},assertCurrent:unchanged,assertFiles:unchanged};}});
 const engine=new VideoSettingsEngine({...bindings,asrRuntime,runtime,capabilities:async()=>({rendererIdentity:selection.rendererIdentity}),
  asrPreparation:async(input,_captured,caller,signal)=>{trace.push('asrPreparation:'+input.action);return service.asrPreparation(input,caller,signal);},
  recoverAsr:async saved=>{trace.push('recover-original-asr');await unchanged();return structuredClone(saved.attempts.at(-1).result);}});
 const snapshotFile=await file('original/render-snapshot.json',JSON.stringify({task,source}),true);
 const manifestFile=await file('original/render-manifest.json',JSON.stringify({source}),true);
 const formal={schema_version:'baishang-video-settings-render.v1',work_id:workId,display_id:'original',task_id:task.taskId,session_id:task.sessionId,
  operation_id:operationId,reservation_id:'render-original',version:2,redo_of_version:1,
  snapshot:{id:'original-snapshot',sha256:recoveryDigest({task,source}),path:snapshotFile.path,file_sha256:snapshotFile.sha256},
  request_sha256:requestFile.sha256,output_root:dirname(source.path),artifacts:[{path:source.path,sha256:source.sha256,kind:'video'}],
  manifest_path:manifestFile.path,manifest_sha256:manifestFile.sha256};
 const prepared={task,operationId,attemptId:'attempt-next',sourceSha256:source.sha256,request:structuredClone(selection.request)};
 engine.render=async(_request,_id,_caller,_signal,_unused,saved,observation)=>{
  rendererCalls++;trace.push('external-renderer-return-boundary');assert.equal(saved.operationId,operationId);assert.equal(observation.writerQuiescent,true);
  const claimed=await store.read(ownerKey,()=>{});assert.equal(claimed.preparations[recoveryDigest(operationId)].originalCardRecovery.state,'STARTED');
  snapshots.push({phase:'claimed-before-output',ledger:claimed});await hold?.();
  if(persist)await store.update(ownerKey,()=>{},state=>{
   const current=state.preparations[recoveryDigest(operationId)];
   const next={...structuredClone(attempt),attemptId:'attempt-next',parameters:{...parameters,attemptId:'attempt-next'},status:'TRANSCRIBED_NOT_QC',errorCode:null,
    result:{status:'TRANSCRIBED_NOT_QC',binding,request:requestFile,automaticRetry:false,inference:true,processSettled:true,warnings:[],semanticQC:'UNVERIFIED',emptyResult:false,
     content:{transcriptRefs:[transcript],wav},recognition:{}}};
   current.attempts.push(next);current.currentAttemptId=next.attemptId;
   if(outcome==='render'){
    current.render={workId,version:2,reservationId:'render-original'};
    state.works[workId].versions.push({version:2,kind:'render',status:'COMPLETED',operationId,reservationId:'render-original',
     snapshot:{task,source},requestDigest:recoveryDigest({task,source}),receipt:structuredClone(formal),artifacts:[{path:relative(cwd,source.path),sha256:source.sha256,kind:'video'}]});
   }
  });
  const result=outcome==='render'?{action:'render',render:structuredClone(formal)}:{action:'selectionPrepared',selection:structuredClone(prepared)};
  await change(result,{store,ownerKey,operationId,source,formal,prepared});return result;
 };
 const settings={call:async(request,signal)=>{trace.push('original-adapter:'+request.action);return engine.call(request,undefined,signal);}};
 adapter=createOriginalPostprocessService({get:name=>name==='videoSettings'?settings:undefined});
 const read=()=>store.read(ownerKey,()=>{}),before=await read(),ledgerPath=await store.path(ownerKey,false),beforeBytes=await readFile(ledgerPath,'utf8');
 t.after(async()=>{
  try{await unchanged();const after=await read();assert.deepEqual(after.works[workId].versions[0],before.works[workId].versions[0]);assert.deepEqual(after.events,before.events);
   if(process.env.F21_EVIDENCE_DIR){await mkdir(process.env.F21_EVIDENCE_DIR,{recursive:true});
    await writeFile(join(process.env.F21_EVIDENCE_DIR,sha(cwd)+'.json'),JSON.stringify({test:t.name,cwd,trace,rendererCalls,beforeBytes,afterBytes:await readFile(ledgerPath,'utf8'),snapshots,
     durableRecord,receiptValue,originalFiles:[...immutable].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes),fixtureText:bytes.toString('utf8')})),
     fees:JSON.parse(await readFile(fees.path,'utf8'))},null,2));}
  }finally{await engine.close();await service.close();await rm(cwd,{recursive:true,force:true});}
 });
 const inspect=await service.call({action:'inspectOriginalRecovery',ownerEpoch:'epoch',...task,operationId});
 assert.equal(inspect.recovery.canRecover,true,JSON.stringify(inspect));
 const payload={action:'retryPostprocess',ownerEpoch:'epoch',...task,operationId,expectedObservation:inspect.recovery.observation,workId,version:1,durableJobId};
 const invoke=async(rows,throughPanel=false)=>{
  const method=rows.find(r=>r.method==='works');let response;
  const send=async request=>{const decoded=method.parameters[0].codec.create().parse(request);
   try{response=method.result.create().parse(await service.call(decoded));}
   catch(error){response=method.result.create().parse({ok:false,action:request.action,error:{code:error.code??'UNKNOWN',message:error.message,retryable:false}});}
   trace.push({nativeRequest:decoded,nativeResponse:response});return response;};
  if(throughPanel){const submitted=await recoveryPanelPayload({workId,version:1,durableJobId},send);assert.deepEqual(submitted,payload);return response;}
  return send(payload);
 };
 return {invoke,read,trace,payload,before,source,formal,bound:()=>service.getBoundExecution(task,2,{sessionId:task.sessionId}),rendererCalls:()=>rendererCalls,
  claim:async()=>(await read()).preparations[recoveryDigest(operationId)].originalCardRecovery};
}
test('F21 original retryPostprocess persists formal and prepared results through both native faces',async t=>{
 for(const rows of descriptors)for(const outcome of ['render','selection'])await t.test((rows===descriptors[0]?'host':'remote')+' '+outcome,async t=>{
  const f=await originalIngressFixture(t,{outcome}),result=await f.invoke(rows,true);
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(f.rendererCalls(),1);
  assert.equal(result.recovery.state,outcome==='render'?'COMPLETED':'PREPARED');assert.equal(result.recovery.delivered,outcome==='render');
  assert.equal(result.recovery.resultVersion,outcome==='render'?2:null);
  assert.equal((await f.claim()).state,result.recovery.state);
  if(outcome==='render'){const bound=await f.bound();await bound.authority.assertCurrent();assert.deepEqual(bound.receipt,f.formal);
   assert.deepEqual(bound.artifacts.map(({path,sha256})=>({path,sha256})),[f.source]);}
  else assert.equal((await f.read()).works['work-original'].versions.length,1,'prepared selection is not a delivered render');
  assert.equal((await f.invoke(rows)).error.code,'ORIGINAL_RECOVERY_CONSUMED');assert.equal(f.rendererCalls(),1);
 });
});
test('F21 returned identities and uncommitted results cannot complete or release the original claim',async t=>{
 const alterSaved=mutate=>async(_result,{store,ownerKey,operationId})=>store.update(ownerKey,()=>{},state=>mutate(state.preparations[recoveryDigest(operationId)],state));
 const cases=[
  ...['task_id','session_id','operation_id','work_id','version'].map(field=>({name:'formal '+field,outcome:'render',change:r=>{r.render[field]=field==='version'?3:'other';}})),
  {name:'formal source receipt',outcome:'render',change:r=>{r.render.snapshot.sha256='a'.repeat(64);}},
  {name:'formal request receipt',outcome:'render',change:r=>{r.render.request_sha256='a'.repeat(64);}},
  {name:'formal no persisted receipt',outcome:'render',persist:false},
  {name:'formal persisted but unfinished',outcome:'render',change:alterSaved((_p,state)=>{state.works['work-original'].versions.at(-1).status='PROCESSING';})},
  ...['taskId','sessionId'].map(field=>({name:'selection '+field,outcome:'selection',change:r=>{r.selection.task[field]='other';}})),
  ...['operationId','attemptId','sourceSha256'].map(field=>({name:'selection '+field,outcome:'selection',change:r=>{r.selection[field]=field==='sourceSha256'?'a'.repeat(64):'other';}})),
  {name:'selection request source',outcome:'selection',change:r=>{r.selection.request.source.sha256='a'.repeat(64);}},
  {name:'selection missing source',outcome:'selection',change:r=>{delete r.selection.sourceSha256;}},
  {name:'selection missing request',outcome:'selection',change:r=>{delete r.selection.request;}},
  ...['taskId','sessionId'].map(field=>({name:'selection request '+field,outcome:'selection',change:r=>{r.selection.request.task[field]='other';}})),
  {name:'selection request operation',outcome:'selection',change:r=>{r.selection.request.operationId='other';}},
  {name:'selection no persisted selection',outcome:'selection',persist:false},
  {name:'selection status without result',outcome:'selection',change:alterSaved(p=>{delete p.attempts.at(-1).result;})},
  {name:'selection unknown result',outcome:'selection',change:alterSaved(p=>{p.attempts.at(-1).result={status:'UNKNOWN',binding:p.attempts.at(-1).parameters.binding,automaticRetry:false};})},
  {name:'selection cancelled',outcome:'selection',change:alterSaved(p=>{p.cancelled=true;})},
  {name:'selection unsettled',outcome:'selection',change:alterSaved(p=>{p.attempts.at(-1).result.processSettled=false;})},
  {name:'selection empty',outcome:'selection',change:alterSaved(p=>{p.attempts.at(-1).result.emptyResult=true;})},
  {name:'unconfirmed service output',outcome:'render',persist:false,change:r=>{r.action='unknown';delete r.render;}}
 ];
 for(const rows of descriptors)for(const options of cases)await t.test((rows===descriptors[0]?'host ':'remote ')+options.name,async t=>{
  const f=await originalIngressFixture(t,options),result=await f.invoke(rows,true);
  assert.equal(f.rendererCalls(),1,'negative must reach the actual retry output boundary');
  assert.equal(result.ok,false,JSON.stringify(result));assert.equal((await f.claim()).state,'UNKNOWN');
  assert.equal((await f.invoke(rows)).error.code,'ORIGINAL_RECOVERY_CONSUMED');assert.equal(f.rendererCalls(),1);
 });
});
test('F21 concurrent original retries consume one persisted claim and one service retry',async t=>{
 for(const rows of descriptors)await t.test(rows===descriptors[0]?'host':'remote',async t=>{
  let release,entered;const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const f=await originalIngressFixture(t,{hold:async()=>{entered();await gate;}}),first=f.invoke(rows,true);
  await waiting;
  try{assert.equal((await f.invoke(rows)).error.code,'ORIGINAL_RECOVERY_CONSUMED');assert.equal(f.rendererCalls(),1);assert.equal((await f.claim()).state,'STARTED');}
  finally{release();}
  assert.equal((await first).recovery.state,'COMPLETED');assert.equal(f.rendererCalls(),1);
 });
});

test('F21 missing validated readback selection chain returns the original unconfirmed code once',async t=>{
 for(const rows of descriptors)for(const field of ['selection','selected','source'])await t.test((rows===descriptors[0]?'host ':'remote ')+field,async t=>{
  let injected=0;
  const f=await originalIngressFixture(t,{outcome:'selection',change:async(_result,{store,ownerKey,operationId})=>{
   // Malformed physical ledger bytes are refused earlier. This fault is only
   // the validated readback projection at the original return boundary.
   const key=Symbol.for('F21.returnReadbackFault');
   t.after(()=>{delete globalThis[key];});
   globalThis[key]=current=>{
    if(current?.originalCardRecovery?.state==='STARTED'&&current.currentAttemptId==='attempt-next'){
     delete globalThis[key];injected++;
     assert.ok(current.selection.selected.source.sha256);
     if(field==='selection')delete current.selection;
     else if(field==='selected')delete current.selection.selected;
     else delete current.selection.selected.source;
    }
   };
  }});
  const result=await f.invoke(rows,true);
  assert.equal(f.rendererCalls(),1,'must reach the actual renderer return boundary');
  assert.equal(injected,1);assert.equal(result.ok,false);assert.equal(result.error.code,'ORIGINAL_RESULT_UNCONFIRMED');
  const claim=await f.claim();assert.equal(claim.state,'UNKNOWN');assert.equal(claim.code,'ORIGINAL_RESULT_UNCONFIRMED');
  assert.equal((await f.read()).works['work-original'].versions.length,1);
  assert.equal((await f.invoke(rows)).error.code,'ORIGINAL_RECOVERY_CONSUMED');assert.equal(f.rendererCalls(),1);
 });
});

// N5: the postprocess display code is bounded to the strict card wire and never rewrites the stored failure.
// Block-scoped; the real detail producer and card contract are read in memory as in tests/B/postprocess-retry,
// and both native faces are this file's descriptors.
{
const serviceURL=new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url);
const serviceSource=(await readFile(serviceURL,'utf8')).replace(/from (['"])(\.[^'"]+)\1/g,(_all,_quote,id)=>'from '+JSON.stringify(new URL(id,serviceURL).href));
const {detail:projectDetail}=await import('data:text/javascript;base64,'+Buffer.from(serviceSource+'\nexport {detail};').toString('base64'));
const cardSource=await readFile(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
let cardFactory;
new Function('window',cardSource)({__ModuleLoader__:{load(v){cardFactory=v.factory;}}});
const displayReact={createElement(type,props,...children){return {type,props:props??{},children:children.flat(Infinity)};}};
const contracts=cardFactory(id=>id==='react'?displayReact:id==='@deepseek-ai/dsh-client-store'?{defineStore:x=>x}:{}).workCardContracts;
const displayText=n=>typeof n==='string'?n:n?.children?.map(displayText).join('')??'';
const cardProjection=new Function('work','postprocessView',cardSource.match(/const postprocess = [^\n]+/)[0]+'\nreturn postprocess;');
function projectedPostprocess(state){
 const v={version:1,kind:'generate',status:'COMPLETED',operationId:'generate-original',artifacts:[],snapshot:null,
  startedAt:'2026-10-25T00:00:00.000Z',completedAt:'2026-10-25T00:00:01.000Z',
  record:{status:'PRODUCTION_FAILED',files:[{kind:'video',path:'source.mp4',sha256:'b'.repeat(64)}],production:{tool:'host_generation_delivery',error_code:'FONT_UNAVAILABLE',video_sha256:'b'.repeat(64)}},
  durableGeneration:{durableJobId:'job-original'},...(state?{postprocessRecovery:{state,code:state==='FAILED'?'RENDER_FAILED':null,resultVersion:null}}:{})};
 const work={workId:'work-original',displayId:'original',title:'original',task:{sessionId:'session-original',taskId:'task-original'},versions:[v],
  createdAt:'2026-10-25T00:00:00.000Z',localDate:'2026-10-25',timezoneOffsetMinutes:0};
 const before=structuredClone(work),detail=projectDetail(work,1,true);
 assert.deepEqual(work,before,'display projection never changes source or failure');
 return {work,v,detail};
}
test('N5 postprocess display code is bounded to the strict card wire and never rewrites the stored failure',()=>{
 const cases=[['429_X',null],['_X',null],['1',null],['RENDER_FAILED','RENDER_FAILED'],['GENERATION_POSTPROCESS_FAILED','GENERATION_POSTPROCESS_FAILED'],['A:1-B_2','A:1-B_2']];
 for(const [stored,shown] of cases)for(const origin of ['claim','record']){
  const {work,v}=projectedPostprocess(origin==='claim'?'FAILED':null);
  if(origin==='claim')v.postprocessRecovery.code=stored;else v.record.production.error_code=stored;
  const before=structuredClone(work),detail=projectDetail(work,1,true);
  assert.deepEqual(work,before,'the original failure record is not rewritten');
  assert.equal(origin==='claim'?v.postprocessRecovery.code:v.record.production.error_code,stored);
  assert.equal(detail.postprocess.state,'FAILED');assert.equal(detail.postprocess.code,shown,origin+' '+stored);
  const response={ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'epoch',action:'detail',work:detail};
  for(const rows of descriptors){
   const codec=rows.find(r=>r.method==='works').result.create();
   assert.deepEqual(codec.parse(response),response,origin+' '+stored);
   for(const bad of ['429_X','_X','secret text',{}]){
    const forged=structuredClone(response);forged.work.postprocess.code=bad;
    assert.equal(codec.safeParse(forged).success,false,'wire stays strict: '+JSON.stringify(bad));
   }
  }
  const view=cardProjection(detail,contracts.postprocessView);assert.ok(view);
  assert.ok(displayText(contracts.PostprocessLine({value:view,workId:detail.workId,readWorks(){throw Error('read only');}})).length>0);
 }
});
// B-N5 (T6): a non-string stored reason (array, object, number, boolean) projects to null; raw records stay as stored.
test('B-N5 non-string postprocess reasons project to null and the strict wire is not widened',()=>{
 for(const stored of [['RENDER_FAILED'],[['RENDER_FAILED']],{code:'RENDER_FAILED'},429,true])for(const origin of ['claim','record']){
  const {work,v}=projectedPostprocess(origin==='claim'?'FAILED':null);
  if(origin==='claim')v.postprocessRecovery.code=stored;else v.record.production.error_code=stored;
  const before=structuredClone(work),detail=projectDetail(work,1,true);
  assert.deepEqual(work,before,'the stored failure is not rewritten');
  assert.deepEqual(origin==='claim'?v.postprocessRecovery.code:v.record.production.error_code,stored);
  assert.equal(detail.postprocess.code,null,origin+' '+JSON.stringify(stored));
  const response={ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'epoch',action:'detail',work:detail};
  for(const rows of descriptors){
   const codec=rows.find(r=>r.method==='works').result.create();
   assert.deepEqual(codec.parse(response),response);
   const forged=structuredClone(response);forged.work.postprocess.code=['RENDER_FAILED'];
   assert.equal(codec.safeParse(forged).success,false,'an array code stays rejected on the wire');
  }
 }
});
}
