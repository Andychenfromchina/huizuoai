import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {loadHost,createWorld,createHost,SESSION,SID} from './helpers/pipeline-fake-host.mjs';
import {cardScopeFixture} from './generation-cover-input.test.mjs';
import {videoWorksRequest} from '../../packages/settings/video-settings/src/remote-codecs.ts';
import {styleSha256} from '../../packages/settings/video-settings/src/style.ts';

const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const args={newVersion:true,redoOfVersion:1,subtitleFixes:[
 {to:'商',wordIndex:54},{to:'商',wordIndex:87},{to:'商',wordIndex:102},{to:'广',wordIndex:98},{to:'州',wordIndex:99}]};
const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
const nativeList=JSON.parse(readFileSync(new URL('./fixtures/subtitle-native-work-list-20261115.json',import.meta.url),'utf8')).list;

test('subtitle collection recovery: existing work-service and remote validators preserve the true-only flag',()=>{
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const shape=source.slice(source.indexOf('function shape('),source.indexOf('\nfunction json('));
 const validator=source.slice(source.indexOf('function validateActionRequest('),source.indexOf('\nfunction workOperations('));
 const validate=vm.runInNewContext(shape+validator+';validateActionRequest',{
  object:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),text:v=>typeof v==='string'&&v.length>0,
  fail:code=>{throw Object.assign(Error(code),{code});}});
 const request={action:'reviseSubtitle',ownerEpoch:'epoch',workId:'work',version:1,operationId:'original',
  replacements:[{wordIndex:54,text:'商'}],recoveryOnly:true};
 assert.doesNotThrow(()=>validate(request));
 assert.equal(videoWorksRequest.safeParse(request).success,true);
 for(const recoveryOnly of [false,'true',1]){
  assert.throws(()=>validate({...request,recoveryOnly}),{code:'INVALID_REQUEST'});
  assert.equal(videoWorksRequest.safeParse({...request,recoveryOnly}).success,false);
 }
 const {ownerEpoch:_epoch,...persisted}=request;
 assert.throws(()=>validate(persisted,false),{code:'INVALID_REQUEST'},'recovery flag is not part of a persisted workActionRequest');
 delete persisted.recoveryOnly;assert.doesNotThrow(()=>validate(persisted,false));
});

test('subtitle collection recovery: original indexed revision reaches same-operation recovery after native pick',async t=>{
 for(const mode of ['original','foreign-operation','changed-replacements','foreign-task','missing-authority','authority-revoked'])await t.test(mode,async t=>{
 const world=createWorld(),task={sessionId:SESSION,taskId:'original-task'},workId='original-work';
 world.task=task;world.baseline={status:'execution',revision:mod.settings.sha256(world.styles)};
 const host=createHost(mod,world,{text:'修改原作品第一版五个字幕词，保留原剪辑，不发布'});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const calls=[],execute=host.ctx.tools.execute;let boundReads=0;
 assert.equal(nativeList.items[0].currentVersion,3);
 assert.equal(Object.hasOwn(nativeList.items[0],'taskId'),false);
 assert.equal(Object.hasOwn(nativeList.items[0],'latestVersion'),false);
 host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],a=JSON.parse(call.arguments),request=a.request;
  const settle=result=>({results:[{callId:call.id,result}],additionalContexts:[],concluded:false});
  if(call.name==='produce_video')return settle(ok(await host.ctx.tools.get(call.name).execute(a,{...batch,callId:call.id,token:{call:call.id}})));
  if(call.name==='video_cards'&&request.action==='list')return settle(ok({...structuredClone(nativeList),
   items:nativeList.items.map(row=>({...structuredClone(row),workId,sourceSessionId:SESSION}))}));
  if(call.name==='video_cards'&&request.action==='detail')return settle(ok({ok:true,work:{workId,selectedVersion:request.version,sourceSessionId:SESSION,
   snapshot:{task,styles:world.styles,targets:[{kind:'subtitle'}]},proofread:{state:'available',reason:null,words:[]}}}));
  if(call.name==='video_cards'&&request.action==='reviseSubtitle'){
   calls.push(structuredClone(request));
   const code=request.recoveryOnly?'CONTROLLED_ORIGINAL_COLLECTION':'RENDER_COMMIT_UNKNOWN';
   return settle({isError:true,content:[{type:'text',text:'Error: '+code}],error:{info:{code}}});
  }
  return execute(batch);
 };
 const call=async a=>{const result=await host.call('produce_video',a,{signal:new AbortController().signal});return result.value??result;};
 assert.equal((await call({...args,subtitleFixes:[{to:'旧',wordIndex:54}]})).error?.code,'RENDER_COMMIT_UNKNOWN');
 host.human('修正原作品第一版五个字幕词为商、商、商、广、州，生成新版本，不发布');
 const first=await call(args);assert.equal(first.error?.code,'RENDER_COMMIT_UNKNOWN');
 const original=calls.at(-1),record=host.records.get(SID),pipeline=record.pipelines[first.pipeline];
 assert.equal(pipeline.steps.at(-1).stage,'revise');
 // This work already has a completed V1 in the native session; the controlled
 // card port starts at that boundary rather than rendering that earlier video.
 Object.assign(record.identity,{...task,workId});
 // The installed original predates native task/envelope persistence in this branch.
 // Preserve its immutable snapshot and original call, and reproduce only those omissions.
 delete pipeline.data.task;delete pipeline.data.taskId;delete pipeline.steps.at(-1).renderInput;
 for(const run of Object.values(record.taskRuns))for(const binding of run.bindings)if(binding.pipelineId===pipeline.id)binding.taskId=null;
 assert.equal(host.records.save(SID,record),true);
 const {ownerEpoch:_epoch,...workActionRequest}=original;
 host.services.set('videoWorks',{async getBoundExecution(selected,version,caller){
  boundReads++;
  assert.deepEqual(selected,task);assert.equal(version,3);assert.equal(caller.sessionId,task.sessionId);
  const bound={task,status:'PROCESSING',reservation:{workId,version:3,reservationId:'original-reservation',operationId:original.operationId,status:'PROCESSING'},
   snapshot:{task},identities:{workActionRequest:structuredClone(workActionRequest)},requestDigest:'a'.repeat(64),authority:{assertCurrent:async()=>{
    if(mode==='authority-revoked')throw Object.assign(Error('revoked'),{code:'EXECUTION_BINDING_CHANGED'});
   }}};
  if(mode==='foreign-operation')bound.reservation.operationId='another-operation';
  if(mode==='changed-replacements')bound.identities.workActionRequest.replacements[0].text='不同';
  if(mode==='foreign-task')bound.task={...task,taskId:'another-task'};
  if(mode==='missing-authority')delete bound.authority;
  return bound;
 }});
 assert.equal(mod.records.stepOutcomes(host.readRecord(),pipeline.id).resumeAction,'READ_ORIGINAL');
 host.human('继续');const choices=await call(args);assert.equal(choices.error?.code,'RESUME_CHOICE_REQUIRED');
 host.human('1');const recovered=await call(args);
 assert.equal(recovered.error?.code,mode==='original'?'CONTROLLED_ORIGINAL_COLLECTION':mode==='authority-revoked'?'EXECUTION_BINDING_CHANGED':'ORIGINAL_RUN_BINDING_INVALID',JSON.stringify(recovered));
 assert.equal(calls.filter(c=>!c.recoveryOnly).length,2,'no additional subtitle rendering');
 assert.equal(boundReads,1,'the actual public list locates the original private task/version proof');
 assert.equal(calls.filter(c=>c.recoveryOnly).length,mode==='original'?1:0);
 if(mode==='original')assert.deepEqual(calls.at(-1),{...original,recoveryOnly:true},'only the original operation and replacements are recovered');
 assert.equal(host.hostCalls('video_settings_render').length,0);
 assert.equal(host.hostCalls('platform_publish_direct').length,0);
 });
});

test('subtitle collection recovery: real lookup rejects failed foreign changed and absent reservations without new work',async t=>{
 for(const mode of ['original','absent','failed','wrong-task','wrong-version','changed-request','owner-revoked'])await t.test(mode,async t=>{
  const f=await cardScopeFixture(t,'reviseSubtitle');
  await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
  const allocations=f.stats().allocations,task=f.bound.task,work=f.state.works.work;
  const entry=work.versions.at(-1);assert.equal(entry.operationId,f.request.operationId);
  work.grants[task.sessionId]={enabled:true,revision:1};
  const digest=value=>styleSha256(JSON.parse(JSON.stringify(value))),fail=code=>{throw Object.assign(Error(code),{code});};
  if(mode==='absent')f.state.operations={};
  if(mode==='failed')entry.status='FAILED';
  if(mode==='wrong-task')work.task={...task,taskId:'another-task'};
  if(mode==='wrong-version')f.state.operations[digest(f.request.operationId)].version=999;
  if(mode==='changed-request')f.request.replacements[0].text='不同修订';
  if(mode==='owner-revoked')f.f.captured.assertCurrent=()=>fail('MEMBER_CHANGED');
  const before=structuredClone(f.state),source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
  const shape=source.slice(source.indexOf('function shape('),source.indexOf('\nfunction json('));
  const body=source.slice(source.indexOf('  async function lookupExecution('),source.indexOf('  async function reserveExecution('));
  const auth={ownerKey:entry.snapshot.ownerKey??'fixture',caller:{sessionId:task.sessionId},check:()=>f.f.captured.assertCurrent(),
   session:()=>({cwd:work.cwd}),store:{readAuthority:async(_owner,check)=>{check();return structuredClone(f.state);}}};
  const lookup=vm.runInNewContext(shape+body+';lookupExecution',{
   object:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),text:v=>typeof v==='string'&&v.length>0,HASH:/^[a-f0-9]{64}$/,
   digest,fail,structuredClone,json:structuredClone,capture:()=>{auth.check();return auth;},sameTask:(a,b)=>digest(a)===digest(b),
   executionWorkspace:(w,v)=>v.identities?.executionCwd??w.cwd,
   authorize:()=>auth.check(),makeAccess:()=>({check:auth.check,assertCurrent:async()=>auth.check()}),
   reservation:(w,v,replayed)=>({workId:w.workId,version:v.version,operationId:v.operationId,reservationId:v.reservationId,replayed})});
  f.engine.bindings.lookupExecution=lookup;f.request.recoveryOnly=true;let recovered=0;
  f.engine.recoverPublication=async(request,reservation)=>{
   recovered++;assert.equal(request.recoveryOnly,true);assert.equal(reservation.operationId,f.request.operationId);
   assert.equal(reservation.reservationId,entry.reservationId);
   throw Object.assign(Error('controlled original collection'),{code:'CONTROLLED_ORIGINAL_COLLECTION'});
  };
  const code=mode==='original'?'CONTROLLED_ORIGINAL_COLLECTION':mode==='absent'||mode==='failed'?'EXECUTION_BINDING_UNAVAILABLE':mode==='owner-revoked'?'MEMBER_CHANGED':'OPERATION_CONFLICT';
  await assert.rejects(f.run(),{code});
  assert.equal(recovered,mode==='original'?1:0);assert.equal(f.stats().allocations,allocations);
  assert.equal(digest(f.state),digest(before),'read-only lookup does not change the original version or reservation');
 });
});

test('subtitle collection recovery: actual work action and Engine retain recoveryOnly before allocation',async t=>{
 for(const existing of [false,true])await t.test(existing?'original reservation':'missing reservation',async t=>{
  const f=await cardScopeFixture(t,'reviseSubtitle');f.request.recoveryOnly=true;
  let looked=0,recovered=0;
  f.engine.bindings.lookupExecution=async input=>{
   looked++;assert.equal(input.operationId,f.request.operationId);
   return existing?{reservation:{workId:'work',version:2,operationId:f.request.operationId,reservationId:'original',replayed:true},
    requestDigest:'a'.repeat(64),snapshot:{task:f.bound.task},assertCurrent:async()=>{}}:undefined;
  };
  f.engine.recoverPublication=async(request,_reservation,_digest,_asr,_id,_caller,_signal,trusted)=>{
   recovered++;assert.equal(request.recoveryOnly,true);
   assert.deepEqual(trusted.workActionRequest,{action:'reviseSubtitle',workId:f.request.workId,version:1,
    operationId:f.request.operationId,replacements:f.request.replacements});
   throw Object.assign(Error('controlled existing collection'),{code:'CONTROLLED_ORIGINAL_COLLECTION'});
  };
  await assert.rejects(f.run(),{code:existing?'CONTROLLED_ORIGINAL_COLLECTION':'EXECUTION_BINDING_UNAVAILABLE'});
  assert.equal(looked,1);assert.equal(recovered,existing?1:0);
  assert.equal(f.reserveInput,undefined);assert.equal(f.stats().allocations,0);
 });
});
