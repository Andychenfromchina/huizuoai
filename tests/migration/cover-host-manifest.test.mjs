import test from 'node:test';
import assert from 'node:assert/strict';
import {dirname,join} from 'node:path';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost,createWorld,createHost,SESSION,SID} from './helpers/pipeline-fake-host.mjs';
import {newTaskIntent} from '../../app/agent-host/lib/same-task.mjs';
registerHooks({resolve(s,c,n){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};return n(s,c);}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const fileMod={...mod,pipelines:{...mod.pipelines,registerPipelines:options=>mod.pipelines.registerPipelines({...options,
 config:{...options.config,readFile:path=>readFileSync(path)}})}};
async function coverFixture(t,version=4,{separateHostWorkspace=false,recordedFiles,workId='original-work',originalInputPath,cardVersions,cardDelivery}={}){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'cover-host-manifest-'))),world=createWorld(),task={sessionId:SESSION,taskId:'original-task'};
 const pin=(name,bytes)=>{const path=join(cwd,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);return {path,sha256:createHash('sha256').update(bytes).digest('hex')};};
 world.task=task;world.baseline={status:'execution',revision:mod.settings.sha256(world.styles)};
 const source=pin(recordedFiles?.files.find(file=>file.kind==='video').relativePath??'existing-work/final.mp4','already produced video'),host=createHost(fileMod,world,{text:'只修改原视频封面标题为新标题，不重新生成视频，不发布',workspace:separateHostWorkspace?join(cwd,'host-workspace'):cwd});
 host.ctx.sessions.get(SESSION).header.cwd=cwd;
 if(originalInputPath){const record=host.records.get(SID);record.versions.push({version:1,taskId:task.taskId,workId,source:originalInputPath});host.records.save(SID,record);}
 const filesReply=recordedFiles?{...structuredClone(recordedFiles),files:recordedFiles.files.map(file=>file.kind==='video'?{...file,sha256:source.sha256,bytes:22,absolutePath:source.path}:file)}:null;
 const bound={task,workId,version,source},before=structuredClone(bound),execute=host.ctx.tools.execute;let readReply;
 host.ctx.tools.execute=async batch=>{const [call]=batch.calls,request=JSON.parse(call.arguments).request,settle=value=>({results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false});
  if(call.name==='video_cards'&&request.action==='list')return settle({ok:true,items:[{workId,taskId:task.taskId,sourceSessionId:SESSION,latestVersion:version,versions:cardVersions}]});
  if(call.name==='video_cards'&&request.action==='detail')return settle({ok:true,work:{workId,selectedVersion:request.version,delivery:cardDelivery,coverTitles:{title:'客户到了',subtitle:'大陈马上来'},snapshot:{task,styles:world.styles,targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}]}}});
  const result=await execute(batch);if(call.name==='video_settings'&&request.action==='read')readReply=result.results[0].result.value;return result;};
 t.after(()=>{rmSync(host.userData,{recursive:true,force:true});rmSync(cwd,{recursive:true,force:true});});return {cwd,world,task,workId,version,source,host,pin,bound,before,filesReply,readReply:()=>readReply};
}
const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
const pickedNative=JSON.parse(readFileSync(new URL('./fixtures/picked-cover-recovery-20261115.json',import.meta.url)));
async function pickedCoverFixture(t){
 const f=await coverFixture(t,2),calls=[],execute=f.host.ctx.tools.execute;let recoveryReceipt;
 for(const platform of ['wechat_channels','kuaishou'])f.world.styles.covers[platform]=structuredClone(f.world.styles.covers.douyin);
 f.world.baseline.revision=f.world.revision();
 const args={...structuredClone(pickedNative.arguments),source:f.source.path};
 const cover=f.pin('recovered/cover.png','same confirmed cover');
 const manifest=f.pin('recovered/manifest.json',JSON.stringify({schema_version:'baishang-video-settings-manifest.v1',work_id:f.workId,
  package_id:f.task.taskId,session_id:f.task.sessionId,task_id:f.task.taskId,version:4,redo_of_version:2,
  video:{path:'../existing-work/final.mp4',sha256:f.source.sha256},platforms:{douyin:{covers:{portrait_3_4:{path:'cover.png',sha256:cover.sha256}}}}}));
 f.host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],request=JSON.parse(call.arguments).request;
  const settle=result=>({results:[{callId:call.id,result}],additionalContexts:[],concluded:false});
  // The controlled Host's lower-tool map omits nested public tools. Dispatch
  // through the actual registered definition, as NativeToolExecutor does.
  if(call.name==='produce_video')return settle(ok(await f.host.ctx.tools.get(call.name).execute(JSON.parse(call.arguments),
   {...batch,callId:call.id,token:{call:call.id}})));
  if(call.name==='video_cards'&&request.action==='repair'){
   calls.push(structuredClone(request));
   if(!request.recoveryOnly)return settle({isError:true,content:[{type:'text',text:'Error: RENDER_COMMIT_UNKNOWN'}],error:{info:{code:'RENDER_COMMIT_UNKNOWN'}}});
   const body=JSON.parse(readFileSync(manifest.path));Object.assign(body,{operation_id:request.operationId,request_sha256:'a'.repeat(64),reservation_id:'original-reservation'});
   Object.assign(manifest,f.pin('recovered/manifest.json',JSON.stringify(body)));
   recoveryReceipt={schema_version:'baishang-video-settings-render.v1',work_id:f.workId,session_id:f.task.sessionId,
    task_id:f.task.taskId,version:4,redo_of_version:2,operation_id:request.operationId,reservation_id:'original-reservation',
    request_sha256:'a'.repeat(64),output_root:join(f.cwd,'recovered'),manifest_path:'manifest.json',manifest_sha256:manifest.sha256,
    artifacts:[{kind:'cover',role:'cover',path:'cover.png',sha256:cover.sha256}]};
   return settle(ok({ok:true,result:recoveryReceipt}));
  }
  if(call.name==='video_cards'&&request.action==='files')return settle(ok({ok:true,files:[{kind:'video',absolutePath:f.source.path,
   relativePath:'existing-work/final.mp4',sha256:f.source.sha256,downloadUrl:f.source.path}]}));
  return execute(batch);
 };
 const call=async a=>{const result=await f.host.call('produce_video',a,{signal:new AbortController().signal});return result.value??result;};
 f.host.human('重做原视频的旧封面，不发布');
 assert.equal((await call({...args,title:'旧封面'})).error?.code,'RENDER_COMMIT_UNKNOWN');
 f.host.human(pickedNative.human.replaceAll(pickedNative.arguments.source,f.source.path));
 assert.equal((await call(args)).error?.code,'RENDER_COMMIT_UNKNOWN');
 const selected=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='produce'&&p.data.args?.title===args.title);
 f.host.human(pickedNative.continuation);const listed=await call(args);
 assert.equal(listed.error?.code,'RESUME_CHOICE_REQUIRED',JSON.stringify(listed));
 assert.equal(listed.candidates[0].runId,Object.values(f.host.readRecord().taskRuns).find(r=>r.plan.items.some(i=>i.id===selected.id)).id);
 return {...f,args,oldArgs:{...args,title:'旧封面'},call,calls,selected,listed,manifest,recoveryReceipt:()=>recoveryReceipt};
}
test('a named cover-only completion stays on its own work despite unrelated continuation choices',async t=>{
 const f=await pickedCoverFixture(t);
 const rec=f.host.records.get(SID);
 rec.identity={...rec.identity,...f.task,workId:f.workId,displayId:'202612010004'};
 f.host.records.save(SID,rec);
 f.host.human('继续完成6封面');
 const before=f.calls.length;
 const wrong=await f.call({coverOnly:true,workId:'another-work',version:2,covers:[{platform:'douyin',orientation:'horizontal'}]});
 assert.equal(wrong.error?.code,'COVER_BASE_REQUIRED');
 assert.equal(f.calls.length,before);
 const result=await f.call({workId:f.workId,version:2,coverOnly:true,source:f.cwd+'/wrong-video.mp4',
   covers:[{platform:'douyin',orientation:'horizontal'}]});
 assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.calls.length,before);
 f.host.human('继续');
 const unbound=await f.call(f.args);
 assert.equal(unbound.error?.code,'RESUME_CHOICE_REQUIRED');
});
test('cover-only work version reaches the named base and retains its master',async t=>{
 const f=await completedCoverFixture(t,true,4,f=>{
   const record=f.host.records.get(SID);
   record.identity={...record.identity,...f.task,workId:f.workId,displayId:'202612010004'};
   f.host.records.save(SID,record);
   f.host.human('继续完成6封面');
   return {workId:'202612010004',version:2,source:f.source.path,coverOnly:true,covers:[{platform:'douyin',orientation:'horizontal'}]};
 });
 assert.equal(f.repairArgs.request.version,2);assert.equal(f.repairArgs.request.workId,f.workId);
 assert.equal(f.host.hostCalls('video_settings_render').length,0);
});

test('verified final path completes missing cover targets on its unique session version',async t=>{
 const sha='e'.repeat(64),existing={kind:'cover',role:'cover',platform:'douyin',orientation:'vertical',relativePath:'existing-work/original.png',sha256:sha};
 const f=await completedCoverFixture(t,true,4,f=>{
   const record=f.host.records.get(SID);
   record.identity={...f.task,workId:f.workId,displayId:'202612010004',ownerEpoch:'epoch-1'};
   f.host.records.save(SID,record);
   f.host.human('继续完成6封面');
   return {source:f.source.path,newVersion:true,coverOnly:true,title:'客户到了',coverSubtitle:'大陈马上来',coverFrameSeconds:undefined,
     covers:['vertical','horizontal'].map(orientation=>({platform:'douyin',orientation}))};
 },{cardVersions:[{version:1,status:'FAILED'},{version:2,status:'COMPLETED'},{version:4,status:'FAILED'}],
  cardDelivery:{artifacts:[existing]},recordedFiles:{ok:true,files:[{kind:'video',relativePath:'existing-work/final.mp4'},
  {kind:'cover',relativePath:existing.relativePath,sha256:sha,mime:'image/png'}]}});
 assert.equal(f.repairArgs.request.workId,f.workId);assert.equal(f.repairArgs.request.version,2);
 assert.deepEqual(f.repairArgs.request.coverRevision,{});
 assert.deepEqual(f.repairArgs.request.targets,[{kind:'cover',platform:'douyin',orientation:'horizontal'}]);
});
test('shared inherited video requires an explicit base when two completed versions have the same path',async t=>{
 const f=await coverFixture(t,4,{cardVersions:[{version:2,status:'COMPLETED'},{version:4,status:'COMPLETED'}]});
 const record=f.host.records.get(SID);record.identity={...f.task,workId:f.workId,ownerEpoch:'epoch-1'};
 f.host.records.save(SID,record);f.host.human('继续完成6封面');
 const execute=f.host.ctx.tools.execute;let repairs=0;
 f.host.ctx.tools.execute=async batch=>{
   const [call]=batch.calls,request=JSON.parse(call.arguments).request;
   if(call.name==='video_cards'&&request.action==='files')return {results:[{callId:call.id,result:ok({ok:true,files:[{kind:'video',absolutePath:f.source.path,sha256:f.source.sha256}]})}],additionalContexts:[],concluded:false};
   if(call.name==='video_cards'&&request.action==='repair')repairs++;
   return execute(batch);
 };
 const result=await f.host.produce({coverOnly:true,source:f.source.path,covers:[{platform:'douyin',orientation:'horizontal'}]});
 assert.equal(result.error?.code,'COVER_BASE_REQUIRED');assert.equal(repairs,0);
});

test('native picked cover recovery accepts the original arguments after the same-turn choice reply',async t=>{
 const f=await pickedCoverFixture(t);f.host.human(pickedNative.choice);
 const picked=await f.call(pickedNative.firstChoiceArguments);assert.equal(picked.sameTask,'RESUME_TARGET');
 const before=structuredClone(f.host.readRecord().pipelines[f.selected.id].steps);
 const result=await f.call(f.args);assert.equal(result.status,'DONE',JSON.stringify(result));
 assert.equal(result.adoptedOutput.version,4);assert.equal(result.adoptedOutput.manifestSha256,f.manifest.sha256);
 assert.equal(f.calls.filter(c=>!c.recoveryOnly).length,2,'only the two original failed operations were attempted');
 const recovered=f.calls.filter(c=>c.recoveryOnly);assert.equal(recovered.length,1);
 assert.equal(recovered[0].operationId,before.findLast(s=>s.stage==='render').operationId);
 assert.equal(recovered[0].workId,f.workId);assert.equal(recovered[0].version,2);
 assert.deepEqual(f.host.readRecord().pipelines[f.selected.id].steps.slice(0,before.length),before,'original failures remain unchanged');
});
test('native picked cover recovery accepts a choice supplied with the full original arguments',async t=>{
 const f=await pickedCoverFixture(t);f.host.human(pickedNative.choice);
 const result=await f.call(f.args);assert.equal(result.status,'DONE',JSON.stringify(result));
 assert.equal(f.calls.filter(c=>!c.recoveryOnly).length,2);assert.equal(f.calls.filter(c=>c.recoveryOnly).length,1);
});
test('native picked cover recovery follows an older selected run without recovering the newest one',async t=>{
 const f=await pickedCoverFixture(t);f.host.human('2');
 assert.equal((await f.call({continue:2})).sameTask,'RESUME_TARGET');
 const result=await f.call(f.oldArgs);assert.equal(result.status,'DONE',JSON.stringify(result));
 const recovered=f.calls.filter(c=>c.recoveryOnly);assert.equal(recovered.length,1);assert.equal(recovered[0].operationId,f.calls[0].operationId);
 assert.equal(f.calls.filter(c=>!c.recoveryOnly).length,2);assert.equal(f.host.readRecord().pipelines[f.selected.id].status,'NEEDS_ATTENTION');
});
test('native picked cover recovery keeps expired foreign changed and non-choice requests closed',async t=>{
 for(const change of ['expired','future','owner','session','human','human-body','missing-human-hash','args','snapshot','stopped','pick-run','pick-pipeline','new-task'])await t.test(change,async t=>{
  const f=await pickedCoverFixture(t);f.host.human(pickedNative.choice);
  assert.equal((await f.call(pickedNative.firstChoiceArguments)).sameTask,'RESUME_TARGET');
  const rec=f.host.records.get(SID),p=rec.pipelines[f.selected.id];
  if(change==='expired')rec.resumePick.at=new Date(Date.now()-31*60_000).toISOString();
  if(change==='future')rec.resumePick.at=new Date(Date.now()+60_000).toISOString();
  if(change==='snapshot')rec.settingsSnapshots[p.id]={...rec.settingsSnapshots[p.id],capturedBy:'changed'};
  if(change==='stopped')p.data.stop={requestedAt:new Date().toISOString()};
  if(change==='pick-run')rec.resumePick.runId='foreign-run';
  if(change==='pick-pipeline')rec.resumePick.pipelineId='produce:foreign';
  if(change==='owner')f.world.memberChanged=true;
  if(change==='session')f.host.ctx.sessions.get(SESSION).header.id='foreign-session';
  if(change==='human')f.host.human('先只查看状态');
  if(change==='human-body')f.host.ctx.sessions.get(SESSION).snapshotEvents().findLast(e=>e.type==='user/message').data.content[0].text='2';
  if(change==='missing-human-hash')delete rec.resumePick.contentSha256;
  if(change==='new-task')f.host.human('请发布另一项任务');
  f.host.records.save(SID,rec);
  const result=await f.call(change==='args'?{...f.args,coverFrameSeconds:19}:f.args);
  assert.notEqual(result.status,'DONE',JSON.stringify(result));assert.equal(f.calls.filter(c=>c.recoveryOnly).length,0);
  assert.equal(f.calls.filter(c=>!c.recoveryOnly).length,2,'no replacement render');
 });
});
async function completedCoverFixture(t,present=true,baseVersion=4,extraArgs=()=>({}),options={}){
 const f=await coverFixture(t,baseVersion,options),run=join(f.cwd,'new-cover'),version=f.version+1;
 const extra=extraArgs(f);
 const cover=f.pin('new-cover/cover.png','verified cover fixture');
 const manifest=f.pin('new-cover/manifest.json',JSON.stringify({schema_version:'baishang-video-settings-manifest.v1',work_id:f.workId,
  package_id:f.task.taskId,session_id:f.task.sessionId,task_id:f.task.taskId,version,redo_of_version:extra.redoOfVersion??f.version,
  video:{path:'../existing-work/final.mp4',sha256:f.source.sha256},platforms:{douyin:{covers:{portrait_3_4:{path:'cover.png',sha256:cover.sha256}}}}}));
 let renders=0,receipt,repairArgs;const sourceFileRequests=[],execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async batch=>{
  const [call]=batch.calls,args=JSON.parse(call.arguments),request=args.request;
  const settle=value=>({results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false});
  if(call.name==='video_cards'&&request.action==='repair'){
   renders++;repairArgs=args;receipt={schema_version:'baishang-video-settings-render.v1',work_id:f.workId,session_id:f.task.sessionId,task_id:f.task.taskId,
    version,redo_of_version:request.version,operation_id:request.operationId,reservation_id:'new-reservation',request_sha256:'a'.repeat(64),output_root:run,
    ...(present?{manifest_path:'manifest.json',manifest_sha256:manifest.sha256}:{}),artifacts:[{kind:'cover',path:'cover.png',sha256:cover.sha256}]};return settle(receipt);
  }
  if(call.name==='video_cards'&&request.action==='files'){sourceFileRequests.push(request);return settle(f.filesReply??{ok:true,files:[{kind:'video',relativePath:'existing-work/final.mp4',absolutePath:f.source.path,sha256:f.source.sha256,downloadUrl:'fixture://original-output',bytes:22,mime:'video/mp4',token:'fixture'}]});}
  return execute(batch);
 };
 const result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0,covers:[{platform:'douyin',orientation:'vertical'}],...extra});
 assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(renders,1);
 const pipeline=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='produce'&&p.data?.workId===f.workId);
 return {...f,result,pipeline,manifest,version,receipt,repairArgs,sourceFileRequests};
}
for(const present of [true,false])test('cover Host keeps '+(present?'the new revision manifest':'an absent manifest unpublishable'),async t=>{
 const f=await completedCoverFixture(t,present),{pipeline,version,result,manifest}=f;
 assert.equal(pipeline.data.version,version);assert.equal(pipeline.data.videoSha256,f.source.sha256);
 assert.equal(pipeline.data.manifestPath,present?manifest.path:null);
 assert.equal(result.manifestPath,present?manifest.path:null);
 assert.equal(f.host.hostCalls('platform_publish_direct').length,0);assert.deepEqual(f.bound,f.before);
});

const oldPublication=JSON.parse(readFileSync(new URL('./fixtures/cover-first-publication-20261114.json',import.meta.url)));
async function firstPublicationFixture(t,recovered){
 const f=recovered??await completedCoverFixture(t,true,2),record=f.host.records.get(SID);
 // Feed the actual controlled card reply through the normal result middleware.
 mod.records.applyResult(record,{tool:'video_settings',args:{request:{action:'read'}},value:f.readReply(),isError:false});
 mod.records.applyResult(record,{tool:'video_cards',args:f.repairArgs,value:f.receipt,isError:false});
 record.pipelines[oldPublication.oldPublish.id]=structuredClone(oldPublication.oldPublish);
 record.publish=structuredClone(oldPublication.platformProjection);
 f.host.records.save(SID,record);
 const seen={reads:0,direct:0,mutate:null},execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],args=JSON.parse(call.arguments),settle=value=>({results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false});
  if(call.name==='platform_publish_status_read'){
   seen.reads++;const value={schema_version:args.platform==='douyin'?'baishang-publish-status-read-receipt.v1':'baishang-management-status-read.v1',
    status:args.platform==='douyin'?'UNRESOLVED':'READ_UNCERTAIN',platform:args.platform,package_id:f.task.taskId,
    manifest_sha256:f.manifest.sha256,source_video_sha256:f.source.sha256,external_writes_performed:false,upload_attempted:false,submit_attempted:false,
    compose_scope:{status:'CLEAR_AT_OBSERVATION',blocker:null,publication_or_retry_permission:false},
    inspection:{code:'CDP_CONNECT_FAILED',read_completed:false,final_publication_verified:false},publish_task:{task_id:null,platforms:{}}};
   seen.mutate?.(value);return settle(value);
  }
  if(call.name==='platform_publish_direct'){seen.direct++;return settle({status:'CONFIRMATION_REQUIRED',card:{card_id:'new-cover-first-card',platforms:args.platforms}});}
  return execute(batch);
 };
 f.host.human('把原作品发布到抖音、微信视频号和快手');
 return {...f,seen};
}

test('new cover V3 reaches first confirmation after the original V2 no-write failure',async t=>{
 const f=await firstPublicationFixture(t),result=await f.host.call('publish',{version:3,platforms:['douyin','wechat_channels','kuaishou']});
 assert.equal(f.seen.direct,1,JSON.stringify(result));assert.equal(f.seen.reads,3);
 assert.equal(result.card.card_id,'new-cover-first-card');
 assert.deepEqual(f.host.readRecord().pipelines[oldPublication.oldPublish.id],oldPublication.oldPublish);
 assert.equal(f.host.hostCalls('video_settings_render').length,0);
});

test('cover first confirmation keeps unknown uploads and incomplete proof closed',async t=>{
 for(const change of ['missing-no-write','upload-attempted','existing-intent','scope-blocked','changed-video'])await t.test(change,async t=>{
  const f=await firstPublicationFixture(t);f.seen.mutate=value=>{
   if(change==='missing-no-write')delete value.external_writes_performed;
   if(change==='upload-attempted')value.upload_attempted=true;
   if(change==='existing-intent')value.publish_task.task_id='previous-intent';
   if(change==='scope-blocked')value.compose_scope.status='BLOCKED';
   if(change==='changed-video')value.source_video_sha256='f'.repeat(64);
  };
  await f.host.call('publish',{version:3,platforms:['douyin']});assert.equal(f.seen.direct,0);
 });
});

// Native shortdrama seq1039: the explicit source names the inherited master,
// while the prior cover-only produce record has no data.source or args.source.
test('explicit cover master follows owned V3 repair and emits V4 with the inherited video',async t=>{
 const f=await completedCoverFixture(t,true,3,f=>({source:f.source.path,coverOnly:true,newVersion:true,
  title:'天亮之前',coverSubtitle:'两个人的清晨从两杯咖啡开始',coverFrameSeconds:8,
  covers:[{platform:'douyin',orientation:'horizontal'},{platform:'douyin',orientation:'vertical'}]}));
 assert.equal(f.version,4);assert.equal(f.repairArgs.request.version,3);assert.equal(f.repairArgs.request.workId,f.workId);
 assert.equal(f.host.hostCalls('video_settings_render').length,0);
 assert.equal(f.result.video,'fixture://original-output');assert.equal(f.pipeline.data.manifestPath,f.manifest.path);
 assert.equal(JSON.parse(readFileSync(f.manifest.path,'utf8')).video.sha256,f.source.sha256);
});

test('cover-only original material selects the verified final video without becoming the render input',async t=>{
 const original='original-input.mp4';
 const f=await completedCoverFixture(t,true,3,f=>{
  f.pin('original-input.mp4','original unedited material');
  return {source:original,coverOnly:true,title:'数据还是故事',coverSubtitle:'投资人回消息 砍掉一半',coverFrameSeconds:1};
 },{originalInputPath:original});
 assert.equal(f.repairArgs.request.version,3);assert.equal(f.repairArgs.request.workId,f.workId);
 assert.equal(f.result.video,'fixture://original-output');assert.equal(f.host.hostCalls('video_settings_render').length,0);
});

test('explicit cover master can revise verified V2 instead of an unlinked latest V4',async t=>{
 const f=await completedCoverFixture(t,true,4,f=>({coverOnly:true,newVersion:true,redoOfVersion:2,source:f.source.path,
  title:'天亮之前',coverSubtitle:'两个人的清晨从两杯咖啡开始',coverFrameSeconds:8}));
 assert.equal(f.version,5);assert.equal(f.repairArgs.request.version,2);
 assert.equal(JSON.parse(readFileSync(f.manifest.path,'utf8')).redo_of_version,2);
 assert.equal(f.sourceFileRequests[0].version,2);assert.equal(f.sourceFileRequests[0].workId,f.workId);
 assert.equal(f.host.hostCalls('video_settings_render').length,0);
});

test('explicit cover master cannot substitute arbitrary sources or unreadable original files',async t=>{
 for(const mode of ['different-file','same-bytes-other-path','no-video','multiple-videos','missing-pin','missing-path','files-error','foreign-task'])await t.test(mode,async t=>{
  const f=await coverFixture(t,3),other=f.pin('other.mp4',mode==='same-bytes-other-path'?'already produced video':'unrelated source');
  let repairs=0,genericRenders=0;const execute=f.host.ctx.tools.execute;
  f.host.ctx.tools.execute=async batch=>{
   const call=batch.calls[0],r=JSON.parse(call.arguments).request,settle=value=>({results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false});
   if(call.name==='video_cards'&&r.action==='detail'&&mode==='foreign-task')return settle({ok:true,work:{workId:f.workId,selectedVersion:3,
    snapshot:{task:{sessionId:SESSION,taskId:'foreign'},styles:f.world.styles,targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}]}}});
   if(call.name==='video_cards'&&r.action==='files'){
    if(mode==='files-error')throw Object.assign(Error('SOURCE_CHANGED'),{code:'SOURCE_CHANGED'});
    const video={kind:'video',relativePath:'existing-work/final.mp4',absolutePath:f.source.path,sha256:f.source.sha256,bytes:22,downloadUrl:'fixture://original-output'};
    if(mode==='missing-pin')delete video.sha256;
    if(mode==='missing-path')delete video.absolutePath;
    return settle({ok:true,files:mode==='no-video'?[]:mode==='multiple-videos'?[video,{...video}]:[video]});
   }
   if(call.name==='video_cards'&&r.action==='repair'){repairs++;throw Error('unexpected repair');}
   if(call.name==='video_settings_render'){genericRenders++;throw Error('unexpected ordinary render');}
   return execute(batch);
  };
  const result=await f.host.produce({coverOnly:true,newVersion:true,source:['different-file','same-bytes-other-path'].includes(mode)?other.path:f.source.path,
   title:'天亮之前',coverSubtitle:'两个人的清晨从两杯咖啡开始',coverFrameSeconds:8,covers:[{platform:'douyin',orientation:'vertical'}]});
  assert.equal(repairs,0,JSON.stringify(result));assert.equal(genericRenders,0,JSON.stringify(result));
  assert.ok(JSON.stringify(result).includes(mode==='foreign-task'?'COVER_BASE_REQUIRED':mode==='files-error'?'SOURCE_CHANGED':'PIPELINE_SOURCE_MISMATCH'),JSON.stringify(result));
 });
});

test('ordinary explicit source replacement without coverOnly retains its rendering route',async t=>{
 const f=await coverFixture(t,3),other=f.pin('new-source.mp4','new input'),execute=f.host.ctx.tools.execute;let genericRenders=0,repairs=0;
 f.host.ctx.tools.execute=async batch=>{const call=batch.calls[0],r=JSON.parse(call.arguments).request;
  if(call.name==='video_settings_render'){genericRenders++;throw Error('CONTROLLED_ORDINARY_RENDER');}
  if(call.name==='video_cards'&&r.action==='repair'){repairs++;throw Error('unexpected cover repair');}
  return execute(batch);
 };
 await f.host.produce({newVersion:true,source:other.path,title:'新素材',subtitles:false,covers:[{platform:'douyin',orientation:'vertical'}]});
 assert.equal(genericRenders,1);assert.equal(repairs,0);
});

const originalMasterFiles=JSON.parse(readFileSync(new URL('./fixtures/cover-master-session-root-20261115.json',import.meta.url)));
test('explicit cover master uses its native session root when Host storage differs',async t=>{
 assert.notEqual(originalMasterFiles.hostWorkspace,originalMasterFiles.sessionCwd);
 const f=await completedCoverFixture(t,true,4,f=>({...originalMasterFiles.args,source:f.source.path}),
  {separateHostWorkspace:true,recordedFiles:originalMasterFiles.filesResult});
 assert.equal(f.result.status,'DONE');assert.equal(f.version,5);assert.equal(f.repairArgs.request.version,2);
 assert.equal(f.sourceFileRequests[0].workId,f.workId);assert.equal(f.sourceFileRequests[0].version,2);
 assert.equal(f.host.hostCalls('video_settings_render').length,0);
});

for(const root of ['historical-work','managed-output'])test('explicit cover master uses verified absolute file path for '+root,async t=>{
 const f=await completedCoverFixture(t,true,4,f=>{
  f.host.ctx.sessions.get(SESSION).header.cwd=join(f.cwd,'current-session');
  f.filesReply.files.find(file=>file.kind==='video').relativePath='same-relative-name/final.mp4';
  return {...originalMasterFiles.args,source:f.source.path};
 },{separateHostWorkspace:true,recordedFiles:originalMasterFiles.filesResult});
 assert.equal(f.result.status,'DONE');assert.equal(f.repairArgs.request.version,2);assert.equal(f.host.hostCalls('video_settings_render').length,0);
});

test('explicit cover master rejects missing resolved authority and changes during file read',async t=>{
 for(const mode of ['same-relative-other-root','missing-absolute','relative-absolute','foreign-session','changed-cwd','replaced-header'])await t.test(mode,async t=>{
  const f=await coverFixture(t,4,{separateHostWorkspace:true,recordedFiles:originalMasterFiles.filesResult}),execute=f.host.ctx.tools.execute;let repairs=0,renders=0;
  f.host.ctx.tools.execute=async batch=>{
   const call=batch.calls[0],r=JSON.parse(call.arguments).request;
   if(call.name==='video_cards'&&r.action==='files'){
    const value=structuredClone(f.filesReply),video=value.files.find(file=>file.kind==='video'),session=f.host.ctx.sessions.get(SESSION);
    if(mode==='same-relative-other-root')video.absolutePath=join(f.cwd,'other-root',video.relativePath);
    if(mode==='missing-absolute')delete video.absolutePath;
    if(mode==='relative-absolute')video.absolutePath=video.relativePath;
    if(mode==='foreign-session')session.header.id='foreign-session';
    if(mode==='changed-cwd')session.header.cwd=join(f.cwd,'changed-session');
    if(mode==='replaced-header')session.header={...session.header};
    return {results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false};
   }
   if(call.name==='video_cards'&&r.action==='repair'){repairs++;throw Error('unexpected repair');}
   if(call.name==='video_settings_render'){renders++;throw Error('unexpected ordinary render');}
   return execute(batch);
  };
  const r=await f.host.produce({...originalMasterFiles.args,source:f.source.path});
  assert.equal(r.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(r));assert.equal(repairs,0);assert.equal(renders,0);
 });
});

test('verified cover file path survives the public files codec and retains legacy responses',async()=>{
 const {videoWorksResult}=await import('../../packages/settings/video-settings/src/remote-codecs.ts');
 const response=structuredClone(originalMasterFiles.filesResult),video=response.files.find(file=>file.kind==='video');
 assert.equal(videoWorksResult.safeParse(response).success,true);
 video.absolutePath=originalMasterFiles.args.source;
 assert.equal(videoWorksResult.parse(response).files.find(file=>file.kind==='video').absolutePath,originalMasterFiles.args.source);
 video.absolutePath=123;
 assert.equal(videoWorksResult.safeParse(response).success,false);
});

async function recoveredPublicationFixture(t,legacy=false){
 const f=await pickedCoverFixture(t);f.host.human(pickedNative.choice);
 assert.equal((await f.call(pickedNative.firstChoiceArguments)).sameTask,'RESUME_TARGET');
 assert.equal((await f.call(f.args)).status,'DONE');
 const record=f.host.records.get(SID),p=record.pipelines[f.selected.id];
 assert.equal(p.status,'DONE');assert.equal(p.steps.findLast(s=>s.stage==='commit-recovery').state,'DONE');
 if(legacy){delete p.data.freshManifest;delete p.data.videoSha256;f.host.records.save(SID,record);}
 return firstPublicationFixture(t,{...f,receipt:{ok:true,result:f.recoveryReceipt()},repairArgs:{request:f.calls.at(-1)}});
}
for(const legacy of [false,true])test(`recovered cover ${legacy?'already completed r21 output':'new intake'} reaches its first publication summary`,async t=>{
 const f=await recoveredPublicationFixture(t,legacy),before=structuredClone(f.calls);
 const result=await f.host.call('publish',{manifestPath:f.manifest.path,version:4,platforms:['douyin','wechat_channels','kuaishou']});
 assert.equal(f.seen.direct,1,JSON.stringify(result));assert.equal(f.seen.reads,3);
 assert.equal(result.card.card_id,'new-cover-first-card');assert.deepEqual(f.calls,before,'publication preflight does not repair or render');
 assert.deepEqual(f.host.readRecord().pipelines[oldPublication.oldPublish.id],oldPublication.oldPublish,'old no-write failure remains original');
 const p=f.host.readRecord().pipelines[f.selected.id];assert.equal(p.data.videoSha256,f.source.sha256);assert.equal(p.data.freshManifest,f.manifest.path);
});
test('recovered cover first publication retains unknown intent and changed binding refusals',async t=>{
 for(const change of ['missing-no-write','upload-attempted','existing-intent','scope-blocked','changed-video'])await t.test(change,async t=>{
  const f=await recoveredPublicationFixture(t,true),before=structuredClone(f.calls);f.seen.mutate=value=>{
   if(change==='missing-no-write')delete value.external_writes_performed;
   if(change==='upload-attempted')value.upload_attempted=true;
   if(change==='existing-intent')value.publish_task.task_id='previous-intent';
   if(change==='scope-blocked')value.compose_scope.status='BLOCKED';
   if(change==='changed-video')value.source_video_sha256='f'.repeat(64);
  };
  await f.host.call('publish',{manifestPath:f.manifest.path,version:4,platforms:['douyin']});
  assert.equal(f.seen.direct,0);assert.deepEqual(f.calls,before);
 });
});
test('recovered cover legacy completion requires the original recovery receipt and file binding',async t=>{
 for(const change of ['missing-recovery','wrong-operation','wrong-request','wrong-path','wrong-hash','foreign-task','stopped','existing-write'])await t.test(change,async t=>{
  const f=await recoveredPublicationFixture(t,true),record=f.host.records.get(SID),p=record.pipelines[f.selected.id],before=structuredClone(f.calls);
  if(change==='missing-recovery')p.steps=p.steps.filter(s=>s.stage!=='commit-recovery');
  if(change==='wrong-operation')p.steps.findLast(s=>s.stage==='commit-recovery').operationId='foreign-operation';
  if(change==='wrong-request')p.data.adoptedOutput.requestSha256='b'.repeat(64);
  if(change==='wrong-path')p.data.deliveryFile.absolutePath=join(f.cwd,'another-video.mp4');
  if(change==='wrong-hash')p.data.deliveryFile.sha256='b'.repeat(64);
  if(change==='foreign-task')p.data.adoptedOutput.task.taskId='foreign-task';
  if(change==='stopped')p.data.stop={requestedAt:new Date().toISOString()};
  if(change==='existing-write')record.pipelines['publish:earlier']={kind:'publish',id:'publish:earlier',status:'NEEDS_ATTENTION',
   steps:[{name:'platform_publish_direct',state:'STARTED'}],data:{taskIntentId:'prior-intent',platforms:{douyin:{intentId:'prior-intent',clicked:true}},manifestBinding:{manifests:{[f.manifest.path]:f.manifest.sha256}}}};
  f.host.records.save(SID,record);await f.host.call('publish',{manifestPath:f.manifest.path,version:4,platforms:['douyin']});
  assert.equal(f.seen.direct,0);assert.deepEqual(f.calls,before);
  const after=f.host.readRecord().pipelines[f.selected.id];assert.equal(after.data.freshManifest,undefined);assert.equal(after.data.videoSha256,undefined);
 });
});
test('original recovery chooser describes a read-original operation without promising generated output',async t=>{
 const f=await pickedCoverFixture(t),row=f.listed.candidates[0];
 assert.equal(row.progress.next,'render');assert.equal(row.progress.resumeAction,'READ_ORIGINAL');
 assert.equal(row.progress.nextAction,'核查并恢复原操作结果（不重新制作）');
 assert.match(f.listed.error.message,/下一步 核查并恢复原操作结果（不重新制作）/u);
 assert.doesNotMatch(f.listed.error.message,/已生成|已产出|重新渲染/u);
});
test('original recovery chooser keeps an unstarted render distinct from read-original recovery',()=>{
 const rec={taskRuns:{},pipelines:{}};
 for(const id of ['first','second']){rec.taskRuns[id]={id,ownerKey:'owner',sessionHandle:'handle',sessionId:'session',sentence:{capturedAt:'2026-11-15T00:00:00Z'},plan:{items:[{id}]},time:{},result:{}};
  rec.pipelines[id]={id,kind:'produce',status:'RUNNING',steps:[],data:{args:{source:'original.mp4'}}};}
 const result=mod.pipelines.resolveResumeTarget(rec,{ownerKey:'owner',sessionHandle:'handle',sessionId:'session'});
 assert.equal(result.decision,'CHOOSE');for(const c of result.candidates){assert.equal(c.progress.next,'render');assert.equal(c.progress.resumeAction,'RUN_LOCAL');assert.equal(c.progress.nextAction,'render');}
});

const copyRevisionHuman='将原作品视频号短标题改为深夜的办公室白衬衫还没脱，其他视频封面文案保持不变';
const copyRevisionFields={wechat_channels:{title:'深夜的办公室白衬衫还没脱',description:'原视频号正文，保持不变。'}};
const nativeCopyRevision=JSON.parse(readFileSync(new URL('./fixtures/native-copy-revision-20261115.json',import.meta.url)));
const nativeCopyHuman=nativeCopyRevision.find(event=>event.type==='user/message');
const nativeCopyArgs=JSON.parse(nativeCopyRevision.find(event=>event.type==='tool/call').data.arguments);
test('native copy revision: component restrictions and completion stops retain action scope',()=>{
 for(const text of [
  '请修订视频号发布短标题',
  '将原作品视频号发布短标题修订为新标题',
  '请修订视频号短标题，不启动新的付费视频生成',
  '请修订视频号短标题，不执行付费视频生成',
  '请修订视频号短标题，完成本次本地修订后返回结果即停止',
  '请修订视频号短标题，完成本次文案修订后停止',
 ])assert.equal(newTaskIntent(text,{revision:'copy'}),true,text);
 for(const text of [
  '请修订视频号发布短标题，不要修订',
  '请修订视频号发布短标题，不要修订、不发布',
  '请修订视频号发布短标题，不发布、不要修订',
  '请修订视频号发布短标题，取消本次修订',
  '请修订视频号发布短标题，停止本地文案修订',
  '请修订视频号发布短标题，立即停止',
  '请修订视频号发布短标题，不修订视频号发布短标题、不发布',
  '请修订视频号发布短标题，不发布、不修订视频号发布短标题',
  '请修订视频号发布短标题，完成本次修订后如果我同意再停止',
  '完成本次本地修订后返回结果即停止',
  '不启动新的付费视频生成',
 ])assert.equal(newTaskIntent(text,{revision:'copy'}),false,text);
 assert.equal(newTaskIntent(nativeCopyHuman.data.content[0].text),false,'bounded copy prose is not general media authority');
});
test('native copy revision: exact turn 42 request reaches its same-work repair using the original source identity',async t=>{
 const f=await coverFixture(t,4,{workId:'6af98765-7809-4a48-8689-470d3b30636c'}),execute=f.host.ctx.tools.execute,calls=[];
 f.host.ctx.sessions.get(SESSION).snapshotEvents().splice(0,2,...structuredClone(nativeCopyRevision.filter(event=>['turn/start','user/message'].includes(event.type))));
 f.host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],request=JSON.parse(call.arguments).request;
  if(call.name==='video_cards'&&request.action==='repair'){
   calls.push(structuredClone(request));
   return {results:[{callId:call.id,result:{isError:true,error:{info:{code:'CONTROLLED_REPAIR_BOUNDARY'}},content:[{type:'text',text:'Error: CONTROLLED_REPAIR_BOUNDARY'}]}}],additionalContexts:[],concluded:false};
  }
  return execute(batch);
 };
 const result=await f.host.call('produce_video',nativeCopyArgs);
 assert.equal(calls.length,1,JSON.stringify(result));
 assert.equal(calls[0].workId,f.workId);assert.equal(calls[0].version,4);
 assert.deepEqual(calls[0].coverRevision,{platformCopy:nativeCopyArgs.platformCopy});
 assert.equal(calls[0].targets,undefined);assert.equal(f.host.hostCalls('video_settings_render').length,0);
 assert.equal(f.host.hostCalls('platform_publish_direct').length,0);assert.deepEqual(f.bound,f.before);
 const snapshot=Object.values(f.host.readRecord().settingsSnapshots).at(-1);
 assert.equal(snapshot.execution.humanSource.humanMessageId,nativeCopyHuman.data.id);
});

test('native copy revision: model wording cannot replace human authority or expand revision arguments',async t=>{
 const text=nativeCopyHuman.data.content[0].text;
 for(const change of ['assistant-source','held','target-denied','question','conditional','quoted','editing','publish','foreign-work'])await t.test(change,async t=>{
  const f=await coverFixture(t,4,{workId:'6af98765-7809-4a48-8689-470d3b30636c'}),events=structuredClone(nativeCopyRevision.filter(e=>['turn/start','user/message'].includes(e.type))),human=events.find(e=>e.type==='user/message'),args=structuredClone(nativeCopyArgs);
  if(change==='assistant-source')human.data.source={kind:'runtime-context'};
  if(change==='held')human.data.content=[{type:'text',text:text+'暂时不要执行。'}];
  if(change==='target-denied')human.data.content=[{type:'text',text:text+'不要修订视频号发布短标题、不发布。'}];
  if(change==='question')human.data.content=[{type:'text',text:'是否'+text}];
  if(change==='conditional')human.data.content=[{type:'text',text:'如果我确认，'+text}];
  if(change==='quoted')human.data.content=[{type:'text',text:'客户说“现在只修订视频号发布短标题”。'}];
  if(change==='editing')args.editing={pause:'preserve'};
  if(change==='publish')args.platforms=['wechat_channels'];
  if(change==='foreign-work'){
   const execute=f.host.ctx.tools.execute;f.host.ctx.tools.execute=async batch=>{const r=await execute(batch),call=batch.calls[0];if(call.name==='video_cards'&&JSON.parse(call.arguments).request.action==='detail')r.results[0].result=ok({ok:true,work:{workId:'foreign-work',selectedVersion:4,snapshot:{task:f.task,styles:f.world.styles,targets:[]}}});return r;};
  }
  f.host.ctx.sessions.get(SESSION).snapshotEvents().splice(0,2,...events);
  const result=await f.host.call('produce_video',args).catch(error=>({error:{code:error.code}}));
  assert.notEqual(result.status,'DONE');
  assert.equal(f.host.hostCalls('video_cards').filter(c=>c.args.request.action==='repair').length,0,JSON.stringify(result));
  assert.equal(f.host.hostCalls('video_settings_render').length,0);assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
 });
});
test('platform copy revision: registered original request reaches only the same-work repair envelope',async t=>{
 const f=await coverFixture(t,4),execute=f.host.ctx.tools.execute,calls=[];
 f.host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],request=JSON.parse(call.arguments).request;
  if(call.name==='video_cards'&&request.action==='repair'){
   calls.push(structuredClone(request));
   return {results:[{callId:call.id,result:{isError:true,error:{info:{code:'CONTROLLED_REPAIR_BOUNDARY'}},content:[{type:'text',text:'Error: CONTROLLED_REPAIR_BOUNDARY'}]}}],additionalContexts:[],concluded:false};
  }
  return execute(batch);
 };
 f.host.human(copyRevisionHuman);
 const result=await f.host.produce({newVersion:true,redoOfVersion:4,platformCopy:copyRevisionFields});
 assert.equal(calls.length,1,JSON.stringify(result));
 assert.equal(calls[0].workId,f.workId);assert.equal(calls[0].version,4);
 assert.deepEqual(calls[0].coverRevision,{platformCopy:copyRevisionFields});
 assert.equal(calls[0].targets,undefined,'inherit the original cover targets');
 assert.equal(f.host.hostCalls('video_settings_render').length,0);
 assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
 assert.deepEqual(f.bound,f.before);
});
test('platform copy revision: ordinary holds questions quotes and mixed media changes remain closed',async t=>{
 for(const text of [
  '不要修改原作品视频号短标题',
  '将原作品视频号短标题改为新标题，暂停任务',
  '是否将原作品视频号短标题改为新标题',
  '如果我同意，将原作品视频号短标题改为新标题',
  '客户说将原作品视频号短标题改为新标题',
  '请重做封面，不修改视频号短标题',
  '将原作品视频号短标题改为新标题，不修改视频号短标题、不发布',
  '“将原作品视频号短标题改为新标题”',
 ])await t.test(text,async t=>{
  const f=await coverFixture(t,4);f.host.human(text);
  await f.host.produce({newVersion:true,redoOfVersion:4,platformCopy:copyRevisionFields});
  assert.equal(f.host.hostCalls('video_cards').filter(c=>c.args.request.action==='repair').length,0);
  assert.equal(f.host.hostCalls('video_settings_render').length,0);
 });
});

test('platform copy revision: the copy instruction does not authorize media or publication parameters',async t=>{
 for(const extra of [{editing:{pause:'preserve'}},{sourcePlan:{clips:[]}},{selectionGoal:'重新选择'},{platforms:['wechat_channels']},{coverFrameSeconds:8}])await t.test(JSON.stringify(extra),async t=>{
  const f=await coverFixture(t,4);f.host.human(copyRevisionHuman);
  const result=await f.host.call('produce_video',{newVersion:true,redoOfVersion:4,platformCopy:copyRevisionFields,...extra});
  assert.notEqual(result.status,'DONE');assert.equal(f.host.hostCalls('video_settings_render').length,0);
  assert.equal(f.host.hostCalls('video_cards').filter(c=>c.args.request.action==='repair').length,0);
  assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
 });
});

test('platform copy revision: native continuation keeps the exact declared copy and original operation',async t=>{
 const f=await coverFixture(t,4),calls=[],execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],request=JSON.parse(call.arguments).request;
  if(call.name==='produce_video'){const value=await f.host.ctx.tools.get(call.name).execute(JSON.parse(call.arguments),{...batch,callId:call.id,token:{call:call.id}});return {results:[{callId:call.id,result:ok(value)}],additionalContexts:[],concluded:false};}
  if(call.name==='video_cards'&&request.action==='repair'){
   calls.push(structuredClone(request));
   return {results:[{callId:call.id,result:{isError:true,error:{info:{code:'RENDER_COMMIT_UNKNOWN'}},content:[{type:'text',text:'Error: RENDER_COMMIT_UNKNOWN'}]}}],additionalContexts:[],concluded:false};
  }
  return execute(batch);
 };
 const args={newVersion:true,redoOfVersion:4,platformCopy:copyRevisionFields};
 f.host.human(copyRevisionHuman);const initial=await f.host.call('produce_video',args);
 assert.equal(initial.error.code,'RENDER_COMMIT_UNKNOWN');assert.equal(calls.length,1);
 const original=structuredClone(calls[0]);f.host.human('继续');
 const recovery=await f.host.call('produce_video',args);
 assert.equal((recovery.value??recovery).error?.code,'RENDER_COMMIT_UNKNOWN',JSON.stringify(recovery));
 assert.equal(calls.length,2);assert.deepEqual(calls[1],{...original,recoveryOnly:true});
 assert.equal(f.host.hostCalls('video_settings_render').length,0);assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
});
