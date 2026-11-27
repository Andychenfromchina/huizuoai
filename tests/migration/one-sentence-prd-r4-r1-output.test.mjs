import test from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname,relative} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,symlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {outputPublishFixture} from './one-sentence-prd-r4-r1-output-fixture.mjs';
import {mountFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';
import {appBindings} from './one-sentence-prd-r4-r1-app-fixture.mjs';
const {writePublicationManifest}=await import('../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t,{outside=true,explicit=false,beforePublish=async()=>{}}={}){
 const f=outputPublishFixture(t,'把这个视频剪好，并发布到抖音',{outside}),disposers=[];
 f.host.ctx.effect=fn=>{const cleanup=fn();if(typeof cleanup==='function')disposers.push(cleanup);};f.host.ctx.inject=()=>()=>{};
 const pin=(name,bytes)=>{const path=join(f.assets,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);return {path,bytes:Buffer.byteLength(bytes),sha256:sha(bytes)};};
 const originalBindings=f.host.services.get('videoSettingsBindings'),originalReadiness=f.host.services.get('baishangReadiness'),producer=appBindings({...f,cwd:f.assets,pin});
 f.host.services.set('videoSettingsBindings',{...originalBindings,assertContentReadPath:producer.assertContentReadPath});
 if(originalReadiness)f.host.services.set('baishangReadiness',originalReadiness);else f.host.services.delete('baishangReadiness');
 const session=f.exec.agent.session,accountOwner=session.header.accountOwner;
 const check=()=>{if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
 const bindings={root:join(f.assets,'work-state'),captureOwner:()=>({accountOwner,ownerEpoch:'epoch-1',assertCurrent:check}),
  session:id=>id===session.id?session.header:null};
 const store=new VideoWorkStore(join(bindings.root,'video-works')),ownerKey=digest(accountOwner);
 const works=createVideoWorks({getBindings:()=>bindings,workspaceRoot:f.workspace,publishReceiptRoot:f.host.userData});
 f.host.services.set('videoWorks',works);t.after(()=>works.close());
 const mounted=await mountFixture(f,f.publisherRoot),execute=f.host.ctx.tools.execute,outputs=[];
 const outputDirectory=explicit?join(f.workspace,'explicit-output'):undefined;
 f.host.ctx.tools.execute=async input=>{
  const result=await execute(input),settled=result.results[0].result;
  if(input.name==='video_settings_render'&&settled.value?.schema_version==='baishang-video-settings-render.v1'){
   // Native media bytes remain the existing inert renderer fixture. Allocation,
   // path policy, owned run, atomic publication and downstream publisher are real.
   const outputRoot=await producer.allocateRun(f.workspace,input.arguments.request.outputDirectory),put=(name,body)=>{const file=join(outputRoot,name);writeFileSync(file,body);return {path:name,sha256:sha(body)};};
   const video=put('video.mp4','inert media fixture'),cover=put('cover.png','inert cover fixture'),copy=put('copy.json',JSON.stringify({title:'契约回归',lead:'同一作品',description:'测试夹具正文'}));
   const manifest={package_id:settled.value.task_id,work_id:settled.value.work_id,version:settled.value.version,operation_id:settled.value.operation_id,
    session_id:input.arguments.request.task.sessionId,task_id:settled.value.task_id,video,covers:{portrait_3_4:cover,landscape_4_3:cover},platforms:{douyin:{copy}}};
   const bytes=JSON.stringify(manifest),file=await writePublicationManifest(join(outputRoot,'manifest.json'),bytes,async()=>{});
   settled.value={...settled.value,session_id:session.id,reservation_id:'fixture-original-reservation',output_root:outputRoot,manifest_path:'manifest.json',manifest_sha256:sha(bytes),
    artifacts:[{kind:'video',role:'final',...video},{kind:'cover',...cover},{kind:'publish-manifest',path:'manifest.json',sha256:sha(bytes)}]};
   settled.content=[{type:'text',text:JSON.stringify(settled.value)}];outputs.push({outputRoot,manifest:structuredClone(manifest),receipt:structuredClone(settled.value),file});
   // Seed the existing test's completed render at the media boundary. The
   // durable store, work reader, grant checks and path policy remain real.
   const receipt=structuredClone(settled.value);
   await store.update(ownerKey,check,state=>{state.works[receipt.work_id]={workId:receipt.work_id,displayId:'fixture-display',
    task:structuredClone(input.arguments.request.task),cwd:f.workspace,grants:{[session.id]:{enabled:true,revision:1}},
    versions:[{version:receipt.version,kind:'make',status:'COMPLETED',operationId:receipt.operation_id,
     reservationId:receipt.reservation_id,requestDigest:sha('fixture-media-boundary'),artifacts:[],receipt}]};});
   await beforePublish({f,store,ownerKey,check,receipt,producer});
  }
  return result;
 };
 t.after(async()=>{for(const dispose of disposers)await dispose();});
 return {...mounted,producer,store,ownerKey,check,outputs,outputDirectory,run:async()=>{
  const first=await f.produce(outputDirectory?{outputDirectory}:{});
  if(first.overall!=='NEEDS_CONFIRMATION')return first;
  f.host.human('确认发布');
  const published=await f.host.call('publish',{manifestPath:first.manifestPath,platforms:['douyin'],
   expectedPublishBinding:first.publishBinding.revision,confirmationId:first.card.card_id});
  return {...published,produced:first.produced};
 }};
}

for(const options of [{outside:false},{outside:true},{outside:true,explicit:true}])test('R4-05 ordinary producer allocation and Host publish: '+JSON.stringify(options),async t=>{
 const f=await fixture(t,options),result=await f.run();assert.equal(f.outputs.length,1,JSON.stringify(result));
 const output=f.outputs[0],path=join(output.outputRoot,'manifest.json');
 assert.equal(dirname(output.outputRoot),f.outputDirectory??join(f.workspace,'media-output'));
 assert.equal(relative(f.publisherRoot,path).startsWith('..'),options.outside);
 assert.equal(sha(readFileSync(path)),output.receipt.manifest_sha256);
 assert.equal(f.counts.upload.length,1,JSON.stringify(result));assert.equal(f.counts.submit.length,1,JSON.stringify(result));
 const record=f.host.readRecord(),publish=Object.values(record.pipelines).find(p=>p.kind==='publish');
 assert.ok(result.produced,JSON.stringify(result));
 assert.equal(publish.data.manifestPath,path);assert.equal(result.produced.adoptedOutput.workId,output.receipt.work_id);
 assert.equal(result.produced.adoptedOutput.version,output.receipt.version);assert.equal(result.produced.adoptedOutput.task.taskId,output.manifest.task_id);
 await f.host.call('publish',{manifestPath:path,platforms:['douyin'],expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);assert.equal(f.outputs.length,1);
 await assert.rejects(f.host.ctx.tools.get('platform_publish_direct').execute({manifestPath:path,platforms:['douyin']},f.exec),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
 assert.equal(f.counts.submit.length,1);
});

for(const mode of ['unauthorized-outside','near-prefix','noncanonical','relative'])test('R4-05 trusted adapter rejects unbound path: '+mode,async t=>{
 const f=await fixture(t,{outside:false}),port=f.host.ctx.get('platformPublishReadback');
 const path=mode==='unauthorized-outside'?join(f.assets,'unowned','manifest.json'):
  mode==='near-prefix'?f.publisherRoot+'-not-the-root/manifest.json':
  mode==='noncanonical'?f.publisherRoot+'/work/../work/v1-manifest.json':'work/v1-manifest.json';
 await assert.rejects(async()=>port.manifestPathForHost(path),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);assert.equal(f.outputs.length,0);
});

test('R4-05 external handoff binds exact original work, path, version and bytes',async t=>{
 const f=await fixture(t),result=await f.run();assert.equal(f.counts.submit.length,1,JSON.stringify(result));
 assert.ok(result.produced,JSON.stringify(result));
 const output=f.outputs[0],path=join(output.outputRoot,'manifest.json'),bytes=readFileSync(path),a=result.produced.adoptedOutput;
 const binding={...a.task,workId:a.workId,version:a.version,sha256:a.manifestSha256},port=f.host.ctx.get('platformPublishReadback');
 let dispatches=0;const invoke=async(p=path,b=binding)=>port.withManifestForHost(p,f.exec,b,()=>{dispatches++;});
 await invoke();assert.equal(dispatches,1);dispatches=0;
 const unowned=join(f.assets,'unauthorized-output'),near=output.outputRoot+'-near';mkdirSync(unowned);mkdirSync(near);
 for(const dir of [unowned,near])writeFileSync(join(dir,'manifest.json'),bytes);
 const link=join(f.assets,'linked-output');symlinkSync(output.outputRoot,link);
 for(const p of [join(unowned,'manifest.json'),join(near,'manifest.json'),join(link,'manifest.json'),
  output.outputRoot+'/../'+output.outputRoot.split('/').at(-1)+'/manifest.json','relative/manifest.json'])await assert.rejects(invoke(p));
 for(const b of [{...binding,taskId:'unrelated-task'},{...binding,workId:'unrelated-work'},{...binding,version:binding.version+1},
  {...binding,sha256:'0'.repeat(64)},{...binding,sessionId:'unrelated-session'}])await assert.rejects(invoke(path,b));
 const reference=f.dispatch.find(d=>d.name==='platform_publish_direct').arguments.manifestPath;
 await assert.rejects(f.host.ctx.tools.get('platform_publish_direct').execute({manifestPath:reference,platforms:['douyin']},f.exec));
 writeFileSync(path,Buffer.concat([bytes,Buffer.from(' ')]));await assert.rejects(invoke());writeFileSync(path,bytes);
 await f.store.update(f.ownerKey,f.check,state=>{state.works[binding.workId].grants[binding.sessionId].enabled=false;});
 await assert.rejects(invoke());assert.equal(dispatches,0);assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
 assert.deepEqual(readFileSync(path),bytes);assert.equal(f.outputs.length,1);
});

for(const reason of ['revoked-work-grant','path-policy-denied'])test('R4-05 definite pre-dispatch rejection is not UNKNOWN: '+reason,async t=>{
 const f=await fixture(t,{beforePublish:async({f,store,ownerKey,check,receipt})=>{
  if(reason==='revoked-work-grant')await store.update(ownerKey,check,state=>{state.works[receipt.work_id].grants[f.exec.agent.id].enabled=false;});
  else {const bindings=f.host.services.get('videoSettingsBindings');f.host.services.set('videoSettingsBindings',{...bindings,
   assertContentReadPath(){throw Object.assign(Error('fixture access revoked'),{code:'SOURCE_NOT_AUTHORIZED'});}});}
 }});
 const result=await f.run(),publish=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
 assert.equal(f.outputs.length,1);assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 assert.ok(publish,JSON.stringify(result));const step=publish.steps.find(s=>s.stage==='publish');
 assert.equal(step.state,'FAILED',JSON.stringify({result,step}));assert.equal(step.execution.state,'NOT_STARTED');
 assert.equal(result.platforms.douyin.may_have_submitted,false);assert.equal(result.platforms.douyin.publication,'NOT_SUBMITTED');
 assert.equal(f.dispatch.filter(d=>d.name==='platform_publish_direct').length,0);
});
