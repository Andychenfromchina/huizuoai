import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,realpathSync,cpSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {resolve,dirname,join} from 'node:path';
import {publishFixture} from './architect-build90-publish-fixture.mjs';
import {mod,platform,SID} from './one-sentence-prd-t6-r1-modules.mjs';
import {appBindings} from './one-sentence-prd-r4-r1-app-fixture.mjs';
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {writePublicationManifest}=await import('../../app/input/packages/dsh-delivery-results/lib/artifact-publication.js');
const {mountPublisher}=await platform('index.js');
const {createPublishIntentAuthority}=await platform('publish-intent.js');

async function mountedFixture(t,text,options={}) {
  const f=publishFixture(t,text,options),ctx=f.host.ctx;
  const root=ctx.sessions.get(f.exec.agent.id).header.cwd;
  // Reuse the existing fake render fixture, but use real files and the normal
  // publisher mount. Engine publicationReceipt returns an absolute output_root.
  mod.pipelines.registerPipelines({ctx,records:f.host.records,sidOf:()=>SID,config:{workspace:root,
    readFile:p=>readFileSync(resolve(root,p),'utf8'),writeFile:(p,text)=>writeFileSync(resolve(root,p),text)}});
  await mountPublisher(ctx,f.publisher,root,async()=>{},createPublishIntentAuthority({hostStateRoot:f.host.userData}));
  const original=ctx.tools.execute,dispatch=[];
  ctx.tools.execute=async input=>{
    if(input.name.startsWith('platform_publish_')) {
      dispatch.push({name:input.name,arguments:structuredClone(input.arguments)});
      const result=await ctx.tools.get(input.name).execute(input.arguments,f.exec);
      return result?.isError?result:{value:result,content:[{type:'text',text:JSON.stringify(result)}]};
    }
    return original(input);
  };
  return {...f,root,dispatch,produce:async(args={})=>{
    const first=await f.produce(args);
    if(!first.card?.card_id||options.readCapability===false)return first;
    assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
    f.host.human('确认发布');
    const continued=await f.host.call('publish',{manifestPath:first.manifestPath,platforms:args.platforms??options.platforms??['douyin'],
      expectedPublishBinding:first.publishBinding.revision,confirmationId:first.card.card_id});
    return {...continued,produced:first.produced};
  }};
}

async function externalFixture(t,options={}){
  const f=await mountedFixture(t,options.text??'把这个视频剪好，并发布到抖音',options);
  const root=realpathSync(mkdtempSync(join(tmpdir(),'architect-external-artifact-'))),out=join(root,'owned-run');
  cpSync(join(f.root,'work'),out,{recursive:true});t.after(()=>rmSync(root,{recursive:true,force:true}));
  let outputRoot=out,producer,store,works,ownerKey;
  const session=f.exec.agent.session,owner=session.header.accountOwner,check=()=>{if(f.world.memberChanged)throw Error('MEMBER_CHANGED');};
  if(options.nativeWork){
    f.host.ctx.inject=()=>()=>{};
    const oldBindings=f.host.services.get('videoSettingsBindings'),oldReadiness=f.host.services.get('baishangReadiness');
    producer=appBindings({...f,cwd:root,pin(name,bytes){const path=join(root,name);writeFileSync(path,bytes);return {path,bytes:Buffer.byteLength(bytes),sha256:digest(bytes)};}});
    f.host.services.set('videoSettingsBindings',{...oldBindings,assertContentReadPath:producer.assertContentReadPath});
    if(oldReadiness)f.host.services.set('baishangReadiness',oldReadiness);else f.host.services.delete('baishangReadiness');
    session.header.cwd=root;
    const bindings={root:join(root,'work-state'),captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch-1',assertCurrent:check}),session:id=>id===session.id?session.header:null};
    store=new VideoWorkStore(join(bindings.root,'video-works'));ownerKey=digest(owner);
    works=createVideoWorks({getBindings:()=>bindings,workspaceRoot:root});
    f.host.services.set('videoWorks',works);t.after(()=>works.close());
  }
  const original=f.host.ctx.tools.execute;let receipt;
  f.host.ctx.tools.execute=async input=>{
    const result=await original(input);
    if(input.name==='video_settings_render'&&result.value?.schema_version==='baishang-video-settings-render.v1'){
      let fileName='v1-manifest.json';
      if(producer){
        outputRoot=await producer.allocateRun(root,input.arguments.request.outputDirectory);
        for(const file of ['v1.mp4','cover.png','copy.json'])writeFileSync(join(outputRoot,file),readFileSync(join(out,file)));
        fileName='manifest.json';await writePublicationManifest(join(outputRoot,fileName),readFileSync(join(out,'v1-manifest.json'),'utf8'),async()=>{});
      }
      const path=join(outputRoot,fileName),hash=createHash('sha256').update(readFileSync(path)).digest('hex');
      result.value={...result.value,session_id:input.arguments.request.task.sessionId,output_root:outputRoot,
        manifest_path:fileName,manifest_sha256:hash,reservation_id:'original-reservation',
        artifacts:result.value.artifacts.map(a=>a.kind==='publish-manifest'?{...a,path:fileName}:a)};
      result.content=[{type:'text',text:JSON.stringify(result.value)}];receipt=structuredClone(result.value);
      if(store)await store.update(ownerKey,check,state=>{
        state.works[receipt.work_id]={workId:receipt.work_id,displayId:'original-display',task:input.arguments.request.task,cwd:root,
          grants:{[session.id]:{enabled:true,revision:1}},versions:[{version:receipt.version,kind:'make',status:'COMPLETED',operationId:receipt.operation_id,
            reservationId:receipt.reservation_id,requestDigest:'a'.repeat(64),artifacts:[],receipt}]};
      });
    }
    return result;
  };
  const bindings=f.host.services.get('videoSettingsBindings');
  if(!producer)f.host.services.set('videoSettingsBindings',{...bindings,assertContentReadPath(path){
    if(!path.startsWith(out+'/'))throw Object.assign(Error('unauthorized'),{code:'SOURCE_NOT_AUTHORIZED'});
  }});
  if(!works)f.host.services.set('videoWorks',{async getBoundExecution(task,version,caller){
    assert.deepEqual(task,{sessionId:f.exec.agent.id,taskId:receipt.task_id});assert.equal(caller.sessionId,task.sessionId);
    assert.equal(version,receipt.version);return {task,status:'COMPLETED',receipt:structuredClone(receipt),
      reservation:{status:'COMPLETED',workId:receipt.work_id,version,operationId:receipt.operation_id,reservationId:receipt.reservation_id},
      authority:{check(){if(f.world.memberChanged)throw Error('owner changed');},async assertCurrent(){this.check();}}};
  }});
  return {...f,out,externalRoot:root,get outputRoot(){return outputRoot;},store,ownerKey,check};
}

for(const explicit of [false,true])test('R4-05 native App allocation and actual persisted work binding '+explicit,async t=>{
  const f=await externalFixture(t,{nativeWork:true}),outputDirectory=explicit?join(f.externalRoot,'explicit-output'):undefined;
  const r=await f.produce(outputDirectory?{outputDirectory}:{});
  assert.equal(f.counts.upload.length,1,JSON.stringify(r));assert.equal(f.counts.submit.length,1);
  assert.equal(dirname(f.outputRoot),outputDirectory??join(f.externalRoot,'media-output'));
  const path=join(f.outputRoot,'manifest.json'),before=readFileSync(path);
  await f.host.call('publish',{manifestPath:path,platforms:['douyin'],expectedPublishBinding:r.publishBinding.revision});
  assert.equal(f.counts.submit.length,1);assert.deepEqual(readFileSync(path),before);
});

test('R4-05 bound external output keeps original files and reaches actual publisher once',async t=>{
  const f=await externalFixture(t),result=await f.produce();
  assert.equal(f.counts.upload.length,1,JSON.stringify(result));assert.equal(f.counts.submit.length,1);
  const rec=f.host.readRecord(),pub=Object.values(rec.pipelines).find(p=>p.kind==='publish');
  assert.equal(pub.data.manifestPath,join(f.out,'v1-manifest.json'));
  await f.host.call('publish',{manifestPath:pub.data.manifestPath,platforms:['douyin'],expectedPublishBinding:result.publishBinding.revision});
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
});

test('R4-05 external path rejection before dispatch is definitive, with no platform effect',async t=>{
  const f=await externalFixture(t);
  f.host.services.delete('videoWorks');
  const result=await f.produce(),pub=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
  const attempt=pub.steps.find(s=>s.stage==='publish');
  assert.equal(attempt.state,'FAILED',JSON.stringify({result,attempt}));
  assert.equal(attempt.execution.state,'NOT_STARTED');
});

test('R4-05 native handoff rejects forged paths, work identities, bytes and revoked grants',async t=>{
  const f=await externalFixture(t,{nativeWork:true});const r=await f.produce();
  assert.equal(f.counts.submit.length,1,JSON.stringify(r));
  const adopted=r.produced.adoptedOutput,path=join(f.outputRoot,'manifest.json'),port=f.host.ctx.get('platformPublishReadback');
  const binding={...adopted.task,workId:adopted.workId,version:adopted.version,sha256:adopted.manifestSha256};
  let dispatched=0;
  const invoke=async(p=path,b=binding)=>port.withManifestForHost(p,f.exec,b,()=>{dispatched++;});
  symlinkSync(f.outputRoot,join(f.externalRoot,'linked-output'));
  for(const p of [f.outputRoot+'-near/manifest.json',f.outputRoot+'/../'+f.outputRoot.split('/').at(-1)+'/manifest.json',
    join(f.externalRoot,'linked-output','manifest.json'),'relative/manifest.json'])await assert.rejects(invoke(p));
  for(const b of [{...binding,taskId:'another-task'},{...binding,workId:'another-work'},{...binding,version:2},
    {...binding,sha256:'0'.repeat(64)},{...binding,sessionId:'another-session'}])await assert.rejects(invoke(path,b));
  const reference=f.dispatch.find(d=>d.name==='platform_publish_direct').arguments.manifestPath;
  await assert.rejects(f.tool.execute({manifestPath:reference,platforms:['douyin']},f.exec),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
  await f.store.update(f.ownerKey,f.check,s=>{s.works[binding.workId].grants[binding.sessionId].enabled=false;});
  await assert.rejects(invoke());assert.equal(dispatched,0);assert.equal(f.counts.submit.length,1);
});

test('R4-05 external UNKNOWN keeps original task and private followup remains read-only',async t=>{
  const f=await externalFixture(t,{nativeWork:true,unknown:['douyin']});const r=await f.produce();
  assert.equal(f.counts.submit.length,1,JSON.stringify(r));
  const before=f.host.readRecord(),p=Object.values(before.pipelines).find(p=>p.kind==='publish');
  await f.host.call('publish',{manifestPath:p.data.manifestPath,platforms:['douyin'],expectedPublishBinding:r.publishBinding.revision});
  const ref=f.dispatch.find(d=>d.name==='platform_publish_direct').arguments.manifestPath;
  const result=await f.publisher.readFollowupStatus({rootIntentId:p.data.taskIntentId,childIntentId:p.data.platforms.douyin.intentId,
    platform:'douyin',manifestPath:ref});
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
  assert.equal(result.external_writes_performed,false);
  assert.ok(f.dispatch.some(d=>d.name==='platform_publish_status_read'));
});

test('R4-05 work grant revoked during upload prevents the subsequent submit',async t=>{
  let f;
  f=await externalFixture(t,{nativeWork:true,onUpload:async()=>{
    await f.store.update(f.ownerKey,f.check,state=>{for(const work of Object.values(state.works))work.grants[f.exec.agent.id].enabled=false;});
  }});
  await f.produce();assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,0);
});

test('R4-05 external Host mode derivation preserves original receipt and content',async t=>{
  const f=await externalFixture(t,{nativeWork:true,text:'剪辑这个视频',readCapability:false});
  const produced=await f.produce({platforms:[]});
  assert.equal(f.counts.submit.length,0,JSON.stringify(produced));
  f.host.human('发布到抖音，仅自己可见');
  const r=await f.host.call('publish',{manifestPath:join(f.outputRoot,'manifest.json'),platforms:['douyin'],publicationModes:{douyin:{visibility:'ONLY_SELF'}}});
  const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  assert.ok(p.data.modes?.path,JSON.stringify(r));
  assert.equal(JSON.parse(readFileSync(p.data.modes.path)).platforms.douyin.visibility,'ONLY_SELF');
  assert.ok(!JSON.parse(readFileSync(p.data.manifestPath)).platforms.douyin.visibility);
  assert.notEqual(r.platforms.douyin.error?.code,'DIRECT_PUBLISH_MANIFEST_PATH_INVALID',JSON.stringify(r));
  assert.equal(r.platforms.douyin.error?.code,'PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE');
  assert.equal(f.counts.submit.length,0);
});

test('normal Host absolute render receipt reaches the mounted actual publisher once',async t=>{
  const f=await mountedFixture(t,'把这个视频剪好，并发布到抖音');
  const r=await f.produce();
  assert.equal(f.counts.submit.length,1,JSON.stringify(r));
  assert.equal(f.counts.upload.length,1);
  assert.equal(f.dispatch.find(x=>x.name==='platform_publish_direct').arguments.manifestPath,f.manifestPath);
  const record=f.host.readRecord(),publish=Object.values(record.pipelines).find(p=>p.kind==='publish');
  assert.equal(publish.data.manifestPath,join(f.root,f.manifestPath));
  await f.host.call('publish',{manifestPath:join(f.root,f.manifestPath),platforms:['douyin'],expectedPublishBinding:r.publishBinding.revision});
  assert.equal(f.counts.submit.length,1);assert.equal(f.counts.upload.length,1);
});

test('public publisher still rejects absolute manifest input',async t=>{
  const f=await mountedFixture(t,'发布到抖音');
  await assert.rejects(f.tool.execute({manifestPath:join(f.root,f.manifestPath),platforms:['douyin']},f.exec),
    {code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
  assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
});

test('mounted path adapter uses the publisher root and rejects outside or noncanonical paths',async t=>{
  const f=await mountedFixture(t,'发布到抖音'),port=f.host.ctx.get('platformPublishReadback');
  f.exec.agent.session.header.cwd=join(f.root,'ordinary-chat');
  assert.equal(port.manifestPathForHost(join(f.root,f.manifestPath)),f.manifestPath);
  for(const path of [dirname(f.root)+'/outside/manifest.json',f.root+'-sibling/work/manifest.json',
    f.root+'/work/../work/v1-manifest.json',f.root,'work/manifest.json'])
    assert.throws(()=>port.manifestPathForHost(path),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
  assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
});

test('Host derived visibility manifest remains bound when fixture status capability is absent',async t=>{
  const f=await mountedFixture(t,'发布到抖音，仅自己可见',{readCapability:false});
  const r=await f.host.call('publish',{manifestPath:join(f.root,f.manifestPath),platforms:['douyin'],
    publicationModes:{douyin:{visibility:'ONLY_SELF'}}});
  assert.equal(f.counts.submit.length,0,JSON.stringify(r));
  const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  const path=f.host.ctx.get('platformPublishReadback').manifestPathForHost(p.data.modes.path);
  assert.notEqual(path,f.manifestPath);
  assert.equal(JSON.parse(readFileSync(resolve(f.root,path),'utf8')).publication_modes.douyin.visibility,'ONLY_SELF');
  assert.equal(r.platforms.douyin.error.code,'PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE');
});

test('Host confirmation card and continuation use relative paths; missing fixture read capability blocks writes',async t=>{
  const f=await mountedFixture(t,'以后每次发布都需要确认',{readCapability:false});await f.consent.sync(f.exec);
  f.host.human('把这个视频剪好，并发布到抖音');
  const first=await f.produce();
  assert.equal(f.counts.submit.length,0,JSON.stringify(first));assert.ok(first.card,JSON.stringify(first));
  const render=f.world.lastRender;
  f.host.human('确认发布');
  const r=await f.host.call('publish',{manifestPath:first.manifestPath,platforms:['douyin'],
    expectedPublishBinding:first.publishBinding.revision,confirmationId:first.card.card_id});
  assert.equal(r.platforms.douyin.error.code,'PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE',JSON.stringify(r));
  assert.equal(f.counts.submit.length,0);assert.equal(f.counts.upload.length,0);assert.equal(f.world.lastRender,render);
  assert.ok(f.dispatch.every(x=>x.arguments.manifestPath===f.manifestPath));
});

test('Host UNKNOWN recovery stays read-only through the mounted status tool',async t=>{
  const f=await mountedFixture(t,'把这个视频剪好，并发布到抖音',{unknown:['douyin']});
  const first=await f.produce();assert.equal(f.counts.submit.length,1,JSON.stringify(first));
  await f.host.call('publish',{manifestPath:first.manifestPath,platforms:['douyin'],expectedPublishBinding:first.publishBinding.revision});
  assert.ok(f.dispatch.some(x=>x.name==='platform_publish_status_read'));
  assert.ok(f.dispatch.filter(x=>x.name==='platform_publish_status_read').every(x=>x.arguments.manifestPath===f.manifestPath));
  assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
});
