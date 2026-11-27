import test from 'node:test';
import assert from 'node:assert/strict';
import {join,relative} from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,next){if(s==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};return next(s,c);}});
import {receiptFixture} from './clean-frame-render-receipt.test.mjs';
const {loadHost,createWorld,createHost,OWNER}=await import('./helpers/pipeline-fake-host.mjs');
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {createAutomaticDelivery}=await import('../../app/input/packages/dsh-delivery-results/lib/auto-delivery.js');
const {createDeliveryRegistry}=await import('../../app/input/packages/dsh-delivery-results/lib/registry.js');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
async function fixture(t,extraBindings={}){
 const f=await receiptFixture(t,{clean:false});
 const owner={...OWNER},ownerKey=digest(owner);
 let revoked=false;const check=()=>{if(revoked)throw Error('MEMBER_CHANGED');};
 const header={id:'session',cwd:f.cwd,accountOwner:owner},history=[{seq:1,type:'tool/call',data:{name:'produce_video',callId:'root',turn:1}}];
 const session={id:'session',header,snapshotEvents:()=>structuredClone(history),isOwnSeq:seq=>seq>=1,append(type,data){history.push({seq:history.at(-1).seq+1,type,data});}};
 const bindings={root:join(f.cwd,'private'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:id=>id===header.id?header:null,...extraBindings};
 const store=new VideoWorkStore(join(bindings.root,'video-works'));
 const version={version:1,kind:'make',status:'COMPLETED',operationId:'render-operation',requestDigest:'a'.repeat(64),reservationId:'reservation',artifacts:[],receipt:f.receipt};
 await store.update(ownerKey,check,s=>{s.works.work={workId:'work',displayId:'work-1',task:{sessionId:'session',taskId:'task'},cwd:f.cwd,grants:{session:{enabled:true,revision:1}},versions:[version]};s.operations[digest('render-operation')]={workId:'work',version:1,digest:'a'.repeat(64)};});
 const service=createVideoWorks({getBindings:()=>bindings,sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:history,inheritedEventCount:0})}});
 const parent={name:'produce_video',callId:'root',rootCallId:'root',token:Symbol('parent'),agent:{session},signal:new AbortController().signal,arguments:{}};
 const child={name:'video_settings_render',callId:'root:host:3',rootCallId:'root',parent:parent.token,token:Symbol('child'),agent:parent.agent,signal:parent.signal,arguments:{request:{action:'render',task:{sessionId:'session',taskId:'task'},operationId:'render-operation'}}};
 let flushes=0;
 const options={captureAuthority:()=>({check,forRecord:async()=>({check,assertCurrent:async()=>check()})}),
  observeToolResult:service.observeToolResult,linkPresentation:service.linkPresentation,flush:async()=>{flushes++;},
  inspectVideo:async()=>({duration:1,width:1,height:1,video_codec:'h264',audio_codec:'aac'})};
 const automatic=createAutomaticDelivery(createDeliveryRegistry(),options);t.after(()=>automatic.close());
 return {...f,session,history,parent,child,automatic,options,store,ownerKey,service,check,revoke:()=>{revoked=true;},flushes:()=>flushes,
  result:()=>({value:structuredClone(f.receipt),isError:false}),parentResult:{value:{status:'DONE'},isError:false},cards:()=>history.filter(e=>e.type==='deliverables/presented')};
}
const {rm}=await import('node:fs/promises');
test('F07 remeasures the original completed video and replays the durable observation',async t=>{
 let measurements=0,expected;
 const f=await fixture(t,{async measureTechnicalQc(input,_owner,{assertCurrent}){
  await assertCurrent();
  assert.deepEqual(input.source,expected);
  assert.equal(input.durationSeconds,1);
  measurements++;
  return {schemaVersion:1,state:'MEASURED',videoSha256:expected.sha256,durationSeconds:1,
   blackSpans:[],silenceSpans:[],loudness:{targetLufs:-16,integratedLufs:null,truePeakDbtp:null}};
 }});
 const video=f.receipt.artifacts.find(file=>file.role==='final-video');
 expected={path:join(f.run,video.path),sha256:video.sha256};
 const originalQc={schemaVersion:1,state:'NOT_RUN',_reason:'EDIT_TECHNICAL_QC_PARSE_FAILED'};
 await f.store.update(f.ownerKey,f.check,state=>{
  const version=state.works.work.versions[0];
  version.artifacts=[{kind:'video',role:'final-video',path:relative(f.cwd,expected.path),sha256:expected.sha256}];
  version.receipt={...f.receipt,editing:{...f.receipt.editing,settings:{audio:{loudness:{integratedLufs:-16}}}},
   facts:{measurements:{renderer:{technicalQc:originalQc}}}};
 });
 const request={task:{sessionId:'session',taskId:'task'},workId:'work',version:1,operationId:'render-operation'};
 const caller={sessionId:'session'};
 const first=await f.service.refreshTechnicalQc(request,caller);
 assert.equal(first.state,'MEASURED');
 assert.deepEqual(await f.service.refreshTechnicalQc(request,caller),first);
 assert.equal(await f.service.refreshTechnicalQc({...request,operationId:'other-operation'},caller),null);
 assert.equal(measurements,1);
 const state=await f.store.read(f.ownerKey,f.check),[version]=state.works.work.versions;
 assert.equal(state.works.work.versions.length,1);
 assert.deepEqual(version.receipt.facts.measurements.renderer.technicalQc,originalQc);
 assert.equal(version.artifacts.length,1);
 assert.equal(version.artifacts[0].sha256,expected.sha256);
});
async function recovered(t,mode='valid'){
 const f=await fixture(t),world=createWorld({task:{sessionId:'session',taskId:'task'}});
 // Use the existing Host on this receipt session; no renderer or provider runs.
 const host=createHost(mod,world);t.after(()=>rm(host.userData,{recursive:true,force:true}));
 f.session.header.accountOwner={...OWNER};
 f.history.splice(0,f.history.length,
  {seq:1,time:1000,type:'turn/start',data:{turn:1}},
  {seq:2,time:1000,type:'user/message',data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text:'剪辑此素材，先不发布'}]}},
  {seq:3,time:1000,type:'tool/call',data:{name:'produce_video',callId:'root',turn:1}});
 host.ctx.sessions.get=id=>id==='session'?f.session:undefined;
 const execute=host.ctx.tools.execute;let request,retries=0,renders=0,completed=false;
 const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
 host.ctx.tools.execute=async input=>{
  const r=input.arguments?.request;let result;
  if(input.name==='video_settings_render'){
   renders++;request=structuredClone(r);f.receipt.operation_id=r.operationId;f.receipt.work_id='work';
   result={isError:true,...(mode==='unknown'?{value:{status:'UNKNOWN'}}:{}),error:{info:{code:'RENDER_TIMEOUT'}},content:[{type:'text',text:'Error: RENDER_TIMEOUT: original stopped attempt'}]};
  }else if(input.name==='video_settings'&&r?.action==='readPreparation'){
   result=ok({ok:true,action:r.action,preparation:{task:request.task,operationId:request.operationId,attemptId:'attempt-1',
    status:completed?'COMPLETED':'FAILED',processSettled:true,canRetry:!completed,recovery:{action:'retryInference'},
    attempts:[{attemptId:'attempt-1',status:'FAILED',processSettled:true,errorCode:'RENDER_TIMEOUT'}],
    ...(completed?{render:{workId:'work',version:1}}:{})}});
  }else if(input.name==='video_settings'&&r?.action==='retryPreparation'){
   retries++;assert.deepEqual(r.task,request.task);assert.equal(r.operationId,request.operationId);completed=true;
   await f.store.update(f.ownerKey,f.check,s=>{s.works.work.versions[0].operationId=r.operationId;s.works.work.versions[0].receipt=structuredClone(f.receipt);
    s.operations[digest(r.operationId)]={workId:'work',version:1,digest:'a'.repeat(64)};});
   result=ok({ok:true,action:'retryPreparation',render:structuredClone(f.receipt)});
  }else result=(await execute(input)).results[0].result;
  const observed=mode==='wrong-failure-task'&&input.name==='video_settings_render'?{...input,arguments:{request:{...r,task:{...r.task,taskId:'other'}}}}:input;
  await f.automatic.observe(observed,result);return {results:[{result}]};
 };
 const result=await host.ctx.tools.get('produce_video').execute({source:join(f.cwd,'source.mp4'),subtitles:false,covers:[]},f.parent);
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(renders,1);assert.equal(retries,1);
 const pipeline=Object.values(host.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.ok(pipeline.data.localRecovery.failures.length);assert.equal(pipeline.data.localRecovery.requests[0].state,'SETTLED');
 return {f,world,host,pipeline,result,ok};
}
test('P2-3 original Host failed render recovers one actual adopted WorkStore receipt card',async t=>{
 const {f,world,pipeline,result,ok}=await recovered(t);
 await f.automatic.observe(f.parent,ok(result));
 assert.equal(f.cards().length,1);assert.equal(f.cards()[0].data.record.status,'PRODUCED_LOCAL');
 assert.equal(f.cards()[0].data.record.work_ref.operationId,f.receipt.operation_id);
 assert.equal(result.adoptedOutput.operationId,f.receipt.operation_id);assert.deepEqual(result.adoptedOutput,pipeline.data.adoptedOutput);
 assert.equal(world.executed??0,0);assert.equal(world.submitted??0,0);
});

test('P2-3 recovery requires the exact adopted identity and settled failure before presentation',async t=>{
 for(const mode of ['missing','operation','work','receipt','unsettled','unknown','cancel'])await t.test(mode,async t=>{
  const {f,result,ok}=await recovered(t,mode);
  if(mode==='missing')delete result.adoptedOutput;
  if(mode==='operation')result.adoptedOutput.operationId='other';
  if(mode==='work')result.adoptedOutput.workId='other';
  if(mode==='receipt')result.adoptedOutput.manifestSha256='f'.repeat(64);
  if(mode==='unsettled')result.adoptedOutput.settledFailures=[];
  if(mode==='cancel')f.parent.signal=AbortSignal.abort();
  if(mode==='cancel')await assert.rejects(f.automatic.observe(f.parent,ok(result)));
  else await f.automatic.observe(f.parent,ok(result));
  assert.equal(f.cards().length,0);
 });
});

test('P2-3 self-review pending failure cannot discharge another task',async t=>{
 const {f,result,ok}=await recovered(t,'wrong-failure-task');
 await f.automatic.observe(f.parent,ok(result));assert.equal(f.cards().length,0);
});


test('B93 complete three-platform delivery retains all 26 verified artifacts after publication needs attention',async t=>{
 const f=await fixture(t);
 const {readFile}=await import('node:fs/promises');
 const manifest=JSON.parse(await readFile(join(f.run,f.receipt.manifest_path)));
 const png=await readFile(join(f.run,'cover.png'));
 // The real Test3 render has 26 artifacts: six directional covers and their previews,
 // the final video, and its subtitle/audio/render/publication evidence.
 for(const platform of ['douyin','wechat_channels','kuaishou'])for(const orientation of ['vertical','horizontal']){
  const role=orientation==='vertical'?'portrait_3_4':'landscape_4_3';
  let cover=f.receipt.artifacts.find(a=>a.kind==='cover'&&a.platform===platform&&a.orientation===orientation);
  if(!cover){cover={kind:'cover',platform,orientation,width:1,height:1,...await f.put(`${platform}-${orientation}.png`,png)};
   f.receipt.artifacts.push(cover);}
  manifest.platforms[platform]??={covers:{}};
  manifest.platforms[platform].covers[role]={path:cover.path,sha256:cover.sha256,orientation,snapshot_sha256:f.receipt.snapshot.sha256};
  f.receipt.artifacts.push({kind:'preview',width:1,height:1,parentSha256:cover.sha256,...await f.put(`${platform}-${orientation}-preview.png`,png)});
 }
 for(let i=0;f.receipt.artifacts.length<26;i++)f.receipt.artifacts.push({kind:'receipt',role:'evidence',...await f.put(`evidence-${i}.json`,{index:i})});
 manifest.artifacts=f.receipt.artifacts;
 const pin=await f.put(f.receipt.manifest_path,manifest);f.receipt.manifest_sha256=pin.sha256;f.receipt.work_id='work';
 await f.store.update(f.ownerKey,f.check,s=>{s.works.work.versions[0].receipt=structuredClone(f.receipt);});
 const adopted={task:{sessionId:'session',taskId:'task'},workId:'work',version:1,operationId:f.receipt.operation_id,
  requestSha256:f.receipt.request_sha256,manifestSha256:f.receipt.manifest_sha256};
 await f.automatic.observe(f.child,f.result());
 await f.automatic.observe(f.parent,{isError:false,value:{overall:'PUBLISH_FAILED',produced:{version:1,adoptedOutput:adopted}}});
 assert.equal(f.cards().length,1);
 const record=f.cards()[0].data.record;
 assert.equal(record.status,'PRODUCED_LOCAL');assert.equal(record.production.error_code,null);
 assert.equal(record.files.length,26);assert.equal(record.production.render.artifacts.length,26);
 const client=await readFile(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
 const {runInNewContext}=await import('node:vm');
 const consumer=runInNewContext(client.slice(client.indexOf('var DeliveryProduction ='),client.indexOf('// END GENERATED SHARED PRODUCTION RECORD'))+';DeliveryProduction');
 assert.equal(consumer.validProductionRecord(record),true);
 assert.equal(consumer.productionRecordFromEvent(f.cards()[0]).work_ref.workId,'work');
 const wrongHash=structuredClone(record);wrongHash.files[0].sha256='f'.repeat(64);
 assert.equal(consumer.validProductionRecord(wrongHash),false);
 assert.equal(record.production.render.artifacts.filter(a=>a.kind==='cover').length,6);
 assert.deepEqual(record.files.map(f=>f.sha256).sort(),f.receipt.artifacts.map(a=>a.sha256).sort());
 assert.equal((await f.store.read(f.ownerKey,f.check)).works.work.versions[0].record.status,'PRODUCED_LOCAL');
 await f.automatic.observe(f.parent,{isError:false,value:{overall:'PUBLISH_FAILED',produced:{version:1,adoptedOutput:adopted}}});
 assert.equal(f.cards().length,1);
});
