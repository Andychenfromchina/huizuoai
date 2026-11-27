import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {mod,createWorld,createHost,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
import {newTaskIntent} from '../../app/agent-host/lib/same-task.mjs';

const originalCoverNegation=JSON.parse(readFileSync(new URL('./fixtures/native-cover-negation-20261115.json',import.meta.url)));
test('native cover revision accepts original seq 1038 constraints without changing its arguments',async t=>{
 const world=createWorld(),host=createHost(mod,world,{text:originalCoverNegation.humanText});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const result=await host.call('produce_video',originalCoverNegation.arguments);
 assert.notEqual(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.notEqual(result.error?.code,'SOURCE_SCOPE_MISMATCH',JSON.stringify(result));
 assert.ok(host.hostCalls().length>0,'must reach the registered settings/work tools');
 assert.equal(world.published??0,0);
});

for(const [revision,text] of [
 ['cover','重做原封面，不剪辑'],
 ['cover','重做原封面，不剪辑、不生成新视频、不发布'],
 ['cover','重做原封面，不生成新视频、不发布'],
 ['cover','重做原封面，不发布、不生成新视频、不剪辑'],
 ['cover','重做原封面，不剪辑，不生成新视频，不发布'],
 ['subtitle','修正字幕，不重新 ASR、不发布'],
])test('complete non-target restrictions retain bounded revision intent: '+text,()=>{
 assert.equal(newTaskIntent(text,{revision}),true);
});

for(const [revision,text] of [
 ['cover','重做封面，不制作封面、不发布'],
 ['cover','重做封面，不生成新视频、不制作封面、不发布'],
 ['cover','重做封面，不发布、不制作封面'],
 ['cover','重做封面，不制作字幕、封面'],
 ['subtitle','校对字幕，不修改字幕、不生成新视频'],
 ['cover','重做封面，不生成新视频、暂时不要执行'],
 ['cover','如果我同意，重做封面，不剪辑、不生成新视频、不发布'],
 ['cover','他说重做封面，不剪辑、不生成新视频、不发布'],
 ['cover','如何重做封面，不剪辑、不生成新视频、不发布？'],
 [undefined,'制作视频，不剪辑、不生成新视频、不发布'],
])test('parallel restrictions retain target denial and whole-task guards: '+text,()=>{
 assert.equal(newTaskIntent(text,{revision}),false);
});

const original=JSON.parse(readFileSync(new URL('./fixtures/native-revision-intent-20261114.json',import.meta.url)));
const textOf=row=>row.human.content.map(part=>part.text??'').join('');
for(const row of original)test('native revision passes intent and retains source admission: seq '+row.humanSeq,async t=>{
 const world=createWorld(),host=createHost(mod,world,{text:textOf(row)});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const result=await host.call('produce_video',JSON.parse((row.scopedCall??row.call).arguments));
 assert.notEqual(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.notEqual(result.error?.code,'SOURCE_SCOPE_MISMATCH',JSON.stringify(result));
 assert.ok(host.hostCalls('video_settings').length>0,'registered settings consumer receives the explicit revision');
 if(row.scopedCall)assert.equal(world.lastRender?.source.path,JSON.parse(row.scopedCall.arguments).source);
 else assert.equal(host.hostCalls('video_settings_render').length,0,'no original work in this admission fixture');
 assert.equal(world.published??0,0);
});

test('only qualifying the original video reference passes the registered source gate',async t=>{
 const row=original[1],args=JSON.parse(row.scopedCall.arguments),world=createWorld();
 const host=createHost(mod,world,{text:textOf(row).replace('原 edited-final.mp4','原 '+args.source)});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const result=await host.call('produce_video',args);
 assert.notEqual(result.error?.code,'PIPELINE_SOURCE_MISMATCH');
 assert.notEqual(result.error?.code,'SOURCE_SCOPE_MISMATCH');
 assert.ok(host.hostCalls('video_settings').length>0);
 assert.equal(world.lastRender?.source.path,args.source);
 assert.ok(world.lastRender.targets.every(target=>target.kind==='cover'));
 assert.equal(world.published??0,0);
});

for(const [revision,text] of [
 ['cover','帮我剪辑一下这个视频'],
 ['cover','仅重做原封面，不重新生成视频，不重新 ASR，不发布'],
 ['cover','重做原封面，不再生成视频，不提交供应商任务'],
 ['cover','重做原封面，不要修改封面的设置'],
 ['subtitle','只修正字幕，不重新 ASR，不重复提交供应商任务'],
 ['subtitle','仅修正字幕，封面不重做'],
])test('revision restriction is scoped to its action: '+text,()=>{
 assert.equal(newTaskIntent(text,{revision}),true);
 assert.equal(newTaskIntent(text,{tool:'seedance_generate',revision}),false);
});

for(const extra of [{editing:{pause:'preserve'}},{selectionGoal:'重新选段'},{sourcePlan:{mode:'concat',clips:[{path:'/materials/new.mp4'}]}},
 {trim:{start_ms:0,duration_ms:1000}}])test('a cover flag cannot expand revision authority to '+Object.keys(extra)[0],async t=>{
 const row=original[1],world=createWorld(),args={...JSON.parse(row.scopedCall.arguments),...extra};
 const host=createHost(mod,world,{text:textOf(row).replace('原 edited-final.mp4','原 '+args.source)});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const result=await host.call('produce_video',args);
 assert.equal(result.error?.code,'INVALID_REQUEST',JSON.stringify(result));
 assert.equal(host.hostCalls().length,0);
});

for(const extra of [{editing:{pause:'preserve'}},{sourcePlan:{mode:'concat',clips:[{path:'/materials/new.mp4'}]}},
 {subtitleFixes:[{from:'错',to:'正'}]}])test('coverOnly remains exclusive under a short ordinary instruction: '+Object.keys(extra)[0],async t=>{
 const world=createWorld(),host=createHost(mod,world,{text:'重做封面'});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const result=await host.call('produce_video',{source:'/materials/a.mp4',coverOnly:true,...extra});
 assert.equal(result.error?.code,'INVALID_REQUEST',JSON.stringify(result));
 assert.equal(result.error.field,'coverOnly');
 assert.equal(host.hostCalls().length,0);
});

for(const [revision,text] of [
 ['cover','仅修正字幕，不重做封面'],
 ['cover','重做原封面，封面不要重做'],
 ['cover','重做原封面，不要制作封面'],
 ['cover','重做原封面，但不要把原封面重新制作'],
 ['cover','重做原封面，先不要重新生成封面'],
 ['cover','重做原封面，别帮我制作这两个封面'],
 ['subtitle','修正字幕，不修改字幕'],
 ['cover','重做原封面，暂时不要执行'],
 ['cover','重做原封面，先别渲染'],
 ['cover','重做原封面，等待我确认'],
 ['cover','如果我同意，重做原封面'],
 ['cover','他说，重做原封面'],
 ['cover','如何重做原封面？'],
 ['cover','“重做原封面”'],
 ['cover','标题为“重做原封面”'],
 ['cover','封面已经重做完成'],
 ['cover','只查看原封面，不重新生成视频'],
 ['cover','仅修正字幕'],
 ['subtitle','仅重做封面'],
])test('revision still requires its own unconditional human action: '+text,()=>{
 assert.equal(newTaskIntent(text,{revision}),false);
});

test('registered revision consumer does not use human wording as a second permission gate',async t=>{
 for(const mutation of ['inherited','quoted','question','cancel','ordinary-produce'])await t.test(mutation,async t=>{
  const row=original[1],world=createWorld(),host=createHost(mod,world,{text:textOf(row)});
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  const session=host.ctx.sessions.get(SESSION),human=session.snapshotEvents()[1].data;
  if(mutation==='inherited')session.isOwnSeq=()=>false;
  if(mutation==='quoted')human.content=[{type:'text',text:'“'+textOf(row)+'”'}];
  if(mutation==='question')human.content=[{type:'text',text:'是否可以'+textOf(row)+'？'}];
  if(mutation==='cancel')human.content.push({type:'text',text:'，不要重做封面'});
  const args=mutation==='ordinary-produce'?{source:'/materials/new.mp4'}:JSON.parse(row.call.arguments);
  const result=await host.call('produce_video',args);
  assert.notEqual(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
  assert.ok(host.hostCalls('video_settings').length>0);
  assert.equal(host.hostCalls('platform_publish_direct').length,0);
  assert.equal(world.executed??0,0);
 });
});

for(const scenario of ['subtitle', 'covers', 'ambiguous', 'stale'])test('original work beyond the first public card page: '+scenario,async t=>{
 const covers=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({platform,orientation})));
 const task={sessionId:SESSION,taskId:'original-task'},workId='original-work',world=createWorld({task});
 world.baseline={status:'execution',revision:mod.settings.sha256(world.styles)};
 const host=createHost(mod,world);
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 host.human(scenario==='covers'?'沿用上回的六张封面':'把大臣改成大陈');
 const snapshot={task,styles:world.styles,targets:[{kind:'subtitle',ratio:'9:16'},...covers.map(c=>({kind:'cover',...c}))]};
 const row={workId,currentVersion:1,availableVersion:1,sourceSessionId:SESSION,title:'同名作品'};
 const foreign=Array.from({length:30},(_,i)=>({...row,workId:'foreign-'+i,sourceSessionId:'foreign-session'}));
 const calls=[],execute=host.ctx.tools.execute;
 host.ctx.tools.execute=async batch=>{
  const call=batch.calls[0],r=JSON.parse(call.arguments).request;
  if(call.name!=='video_cards')return execute(batch);
  calls.push(r);
  let value;
  if(r.action==='list'){
   if(scenario==='stale'&&r.cursor)return {results:[{callId:call.id,result:{isError:true,content:[{type:'text',text:'PAGE_STALE'}],error:{info:{code:'PAGE_STALE'}}}}],additionalContexts:[],concluded:false};
   value={ok:true,items:r.cursor?[row]:scenario==='ambiguous'?[...foreign.slice(1),{...row,workId:'second-match'}]:foreign,nextCursor:r.cursor?null:'native-next'};
  }else if(r.action==='detail'){
   value={ok:true,work:{workId:r.workId,selectedVersion:r.version,sourceSessionId:SESSION,snapshot,
    proofread:{state:'available',words:[{wordIndex:8,text:'大臣'}]}}};
  }else if(r.action==='files'){
   value={ok:true,files:[{kind:'video',absolutePath:'/test/original.mp4',downloadUrl:'/test/original.mp4'}]};
  }else{
   value={schema_version:'baishang-video-settings-render.v1',work_id:r.workId,session_id:SESSION,task_id:task.taskId,version:2,redo_of_version:1,
    operation_id:r.operationId,reservation_id:'fixture-reservation',request_sha256:'b'.repeat(64),manifest_path:'manifest.json',manifest_sha256:'c'.repeat(64),
    output_root:'/test',artifacts:[{kind:'video',path:'v2.mp4'},...(r.targets??[]).map((_,i)=>({kind:'cover',path:'c'+i+'.png'}))]};
  }
  return {results:[{callId:call.id,result:{value,content:[{type:'text',text:JSON.stringify(value)}]}}],additionalContexts:[],concluded:false};
 };
 const args=scenario==='covers'?{coverOnly:true,covers}:{subtitleFixes:[{from:'大臣',to:'大陈'}]};
 const result=await host.call('produce_video',args);
 assert.ok(calls.some(r=>r.action==='list'&&r.cursor==='native-next'),'read the native continuation page');
 assert.ok(calls.every(r=>!r.workId?.startsWith('foreign-')));
 const writes=calls.filter(r=>r.action==='repair'||r.action==='reviseSubtitle');
 if(scenario==='ambiguous'||scenario==='stale'){
  assert.equal(writes.length,0);
  assert.equal(result.error?.code,scenario==='stale'?'PAGE_STALE':'TASK_HISTORY_UNAVAILABLE');
 }else{
  assert.equal(result.status,'DONE',JSON.stringify(result));
  assert.deepEqual(writes.map(r=>[r.workId,r.version]),[[workId,1]]);
  if(scenario==='covers')assert.deepEqual(writes[0].targets,snapshot.targets.slice(1));
  else assert.deepEqual(writes[0].replacements,[{wordIndex:8,text:'大陈'}]);
 }
 assert.equal(world.published??0,0);
});

