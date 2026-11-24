import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm} from 'node:fs/promises';
import {join,dirname,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
  // The packaged adapter lives under core/; this source-tree test binds its normal generated counterpart.
  if(specifier==='../../../../../core/packages/settings/video-settings/lib/index.js'&&context.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js'))
    return {url:new URL('../../packages/settings/video-settings/lib/index.js',import.meta.url).href,shortCircuit:true};
  if(specifier==='../../../../../core/packages/settings/video-settings/src/selection-plan-contract.js'&&context.parentURL?.endsWith('/dsh-delivery-results/lib/work-store.js'))
    return {url:new URL('../../packages/settings/video-settings/src/selection-plan-contract.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {createAutomaticDelivery}=await import('../../app/input/packages/dsh-delivery-results/lib/auto-delivery.js');
const {createDeliveryRegistry}=await import('../../app/input/packages/dsh-delivery-results/lib/registry.js');

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function fixture(t,options={}) {
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'r71-generation-card-')));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const owner={memberId:'member',platformOrigin:'https://generation-recovery.invalid'},accountKey=digest(owner),task={sessionId:'session',taskId:'task'};
  const files=new Map();
  async function file(path,bytes) {
    const absolute=join(cwd,path);await mkdir(dirname(absolute),{recursive:true});await writeFile(absolute,bytes);
    files.set(absolute,Buffer.from(bytes));return {path:absolute,sha256:sha(bytes),bytes:bytes.length};
  }
  const source=await file('original/video.mp4','original generated video');
  const model='doubao-seedance-2-0-260128',job={schema_version:'ark-human-video-job.v7',job_id:task.taskId,version:'V1',output_dir:'.',settings:{model},
    provider_binding:{schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model,endpointId:null,credentialRef:'ARK_API_KEY'}};
  const jobFile=await file('original/job.json',JSON.stringify(job)),jobDigest=digest(job),durableJobId='durable-original';
  const value={schema_version:'ark-generation-completion.v2',request_id:'original-request',provider:'volcengine-ark',state:'SUCCEEDED',job_id:task.taskId,
    job_digest:jobDigest,task_id:'provider-task',video:{path:'original/video.mp4',sha256:source.sha256}};
  const receiptFile=await file('original/completion.json',JSON.stringify(value));
  const durableGeneration={schemaVersion:1,durableJobId,registrationKey:'original-request',receiptPath:'original/completion.json',receiptSha256:receiptFile.sha256};
  const durableRecord={durableJobId,ownerKey:accountKey,providerKey:'original-provider',accountKey:'original-account',requestId:'original-request',taskId:'provider-task',jobDigest,
    outputDir:join(cwd,'original'),binding:{...task,workId:'work',reservationId:'reservation',operationId:'generation-original',version:'V1',jobPath:'original/job.json',jobSha256:jobFile.sha256}};
  const store=new VideoWorkStore(join(cwd,'video-works'));
  const version={version:1,kind:'generate',status:'COMPLETED',operationId:'generation-original',reservationId:'reservation',requestDigest:digest({task}),snapshot:{task},
    durableGeneration,artifacts:[{path:'original/video.mp4',sha256:source.sha256,kind:'video',bytes:source.bytes}]};
  await store.update(accountKey,()=>{},state=>{state.works.work={workId:'work',displayId:'work-1',task,cwd,grants:{session:{enabled:true,revision:1}},versions:[version]};});
  const history=[{seq:1,type:'tool/call',data:{name:'ark_generation_prepare',callId:'generation-original',turn:4}}];
  const header={id:task.sessionId,cwd,accountOwner:owner},session={id:task.sessionId,header,snapshotEvents:()=>structuredClone(history),isOwnSeq:seq=>seq>=1,
    append(type,data){history.push({seq:(history.at(-1)?.seq??0)+1,type,data});}};
  const captured={accountOwner:owner,ownerEpoch:'epoch',generation:'original',assertCurrent(){}};
  const bindings={root:cwd,captureOwner:()=>captured,session:id=>id===task.sessionId?header:null,markCardDelivered:async()=>true,
    async deliveryTaskControl(method){if(method==='resolveOriginalTask')return {runId:'run-1',action:'FILL_CARD',workId:'work',version:1,operationId:'generation-original',
      binding:{requestDigest:digest({task})},stepOutcomes:{steps:[{step:'collect',state:'DONE',evidence:{path:'original/video.mp4',sha256:source.sha256}}]}};
      if(method==='readOriginalOrder')return {state:'SUCCEEDED',receipt:value};return {accepted:false,reason:'RESUME_AGENT_UNAVAILABLE'};}};
  let automatic,reads=0,paidCalls=0;
  const registry=createDeliveryRegistry();
  const service=createVideoWorks({...options.registry?{registry}:{},getBindings:()=>bindings,workspaceRoot:cwd,sessionInstance:()=>session,
    sessionQuery:{listSessions:async()=>[header],readSession:async()=>({session:header,events:history,inheritedEventCount:0})},
    async captureGenerationDelivery(id){assert.equal(id,durableJobId);reads++;return {record:durableRecord,
      receipt:{receiptPath:durableGeneration.receiptPath,receiptSha256:durableGeneration.receiptSha256,value},check(){},assertCurrent:async()=>{},assertFiles:async()=>{}};},
    async recoverCardPresentation(request){
      const work=await service.resolveToolResult(request.workId,request.version,undefined,request.generation);
      return automatic.presentGeneration(session,{work,value:request.generation,durableJobId:request.durableJobId,originalOperationId:request.operationId,
        assertCurrent:async()=>{request.signal?.throwIfAborted();await work.access.assertCurrent();}});
    }});
  automatic=createAutomaticDelivery(registry,{captureAuthority:()=>({check(){},forRecord:async()=>({check(){},assertCurrent:async()=>{}})}),
    observeToolResult:service.observeToolResult,linkPresentation:service.linkPresentation,
    onCardDelivered:(session,record)=>service.notifyCardDelivered({taskId:record.task_id,workId:record.work_ref.workId,version:record.work_ref.version}),
    flush:async()=>{},inspectVideo:async()=>({duration:1,width:1,height:1,video_codec:'h264',audio_codec:'aac'})});
  t.after(async()=>{await automatic.close();await service.close();});
  return {cwd,service,automatic,history,accountKey,value,files,source,reads:()=>reads,paidCalls:()=>paidCalls,
    cards:()=>history.filter(event=>event.type==='deliverables/presented')};
}

test('R71 generation recovery: the original order restores one card with no second submit or render',async t=>{
  const f=await fixture(t);
  const result=await f.service.call({action:'deliveryCheck.sweep',ownerEpoch:'epoch'});
  assert.equal(result.items.length,0);
  assert.equal(f.cards().length,1);
  assert.equal(f.cards()[0].data.record.status,'PRODUCED_LOCAL');
  assert.equal(f.cards()[0].data.record.production.tool,'host_generation_delivery');
  const readsAfterRecovery=f.reads();
  assert.ok(readsAfterRecovery>=1);
  assert.equal(f.paidCalls(),0);
  await f.service.call({action:'deliveryCheck.sweep',ownerEpoch:'epoch'});
  assert.equal(f.cards().length,1);
  assert.equal(f.reads(),readsAfterRecovery,'a complete card does not recapture or resubmit the original order');
  for(const [path,bytes] of f.files)assert.deepEqual(await readFile(path),bytes,path);
});

test('R71 generation recovery: a completed receipt without its original call stays pending and never submits',async t=>{
  const f=await fixture(t);
  f.history.length=0;
  const target=await f.service.readDeliveryCard({accountKey:f.accountKey,taskId:'task',workId:'work',version:1});
  await assert.rejects(f.service.recoverDeliveryCard({accountKey:f.accountKey,taskId:'task',workId:'work',version:1,operationId:target.operationId,
    requestDigest:target.requestDigest,eventId:'delivery-'+'2'.repeat(40),kind:'media_completed',at:new Date().toISOString()}),/GENERATION_DELIVERY_SOURCE_MISSING/);
  assert.equal(f.cards().length,0);
  assert.equal(f.paidCalls(),0);
});
