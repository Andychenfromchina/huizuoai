import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const root=process.env.R39_SOURCE_ROOT;
const {mod,createWorld,createHost,SESSION,SID}=await import(pathToFileURL(root+'/tests/migration/one-sentence-prd-t6-r1-modules.mjs'));
const native=JSON.parse(readFileSync(process.env.R39_FIXTURE_PATH??new URL('./fixtures/pending-source-native-20261116.json',import.meta.url)));
const event=seq=>structuredClone(native.events.find(e=>e.seq===seq));
const initial=JSON.parse(event(731).data.arguments),supplement=JSON.parse(event(767).data.arguments);
async function fixture(t,text){
 const world=createWorld(),host=createHost(mod,world,{text:event(711).data.content[0].text,workspace:'/Users/andy/Documents/视频素材'});
 t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const events=host.ctx.sessions.get(SESSION).snapshotEvents();events.splice(0,events.length,event(708),event(711));
 world.folders[initial.sourceFolder]=Array.from({length:100},(_,i)=>'folder-'+i);
 world.folders[supplement.sourceFolder]=['generated.mp4'];
 const before=await host.call('produce_video',initial);
 assert.equal(before.error?.code,'SOURCE_FOLDER_TOO_LARGE',JSON.stringify(before));
 const record=host.records.get(SID),pipeline=Object.values(record.pipelines).find(p=>p.kind==='produce');
 assert.equal(pipeline.stage,'source-folder');assert.equal(host.hostCalls('video_settings_render').length,0);
 const saved=structuredClone(pipeline),snapshot=structuredClone(record.settingsSnapshots[pipeline.id]);
 events.push(event(749),event(753));if(text!==undefined)events.at(-1).data.content[0].text=text;
 return {world,host,events,record,pipeline,saved,snapshot};
}
test('real native folder supplement completes the already authorised edit with the original settings and six covers',async t=>{
 const f=await fixture(t);
 const old={id:'produce:older-unknown',kind:'produce',status:'NEEDS_ATTENTION',stage:'recovery-read',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',
   data:{args:{source:'/old/generated.mp4'},lastError:{code:'TASK_BASELINE_MIGRATION_REQUIRED',execution:{state:'UNKNOWN'},retryable:false}},steps:[{stage:'render',state:'STARTED'}]};
 f.record.pipelines[old.id]=structuredClone(old);f.host.records.save(SID,f.record);
 const result=await f.host.produce(supplement);
 assert.equal(result.status,'DONE',JSON.stringify(result));
 const p=f.host.readRecord().pipelines[f.pipeline.id];
 assert.equal(result.pipeline,f.pipeline.id);assert.equal(Object.values(f.host.readRecord().pipelines).filter(p=>p.kind==='produce').length,2);
 assert.deepEqual(f.host.readRecord().pipelines[old.id],old);
 assert.deepEqual(f.host.readRecord().settingsSnapshots[f.pipeline.id],f.snapshot);
 assert.equal(p.data.originalRequestText,f.saved.data.originalRequestText);
 assert.equal(p.data.humanSource,f.saved.data.humanSource);
 const render=f.host.hostCalls('video_settings_render').at(-1).args.request;
 assert.equal(render.source.path,supplement.sourceFolder+'/generated.mp4');
 assert.equal(render.content.title,initial.title);assert.equal(render.content.subtitle,initial.coverSubtitle);
 assert.equal(render.source.frameSeconds,8);assert.equal(render.targets.filter(t=>t.kind==='cover').length,6);
 const count=f.host.hostCalls('video_settings_render').length;await f.host.produce(supplement);
 assert.equal(f.host.hostCalls('video_settings_render').length,count);
 assert.equal(f.host.hostCalls('seedance_generate').length,0);assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
});

for(const text of ['20261116','素材在20261116目录','已经放在20261116。沿用原来的要求。','继续，已经放在20261116']){
 test('pending source accepts a supplementary answer without another creation verb: '+text,async t=>{
  const f=await fixture(t,text);const result=await f.host.produce(supplement);
  assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(result.pipeline,f.pipeline.id);
  assert.equal(f.host.hostCalls('seedance_generate').length,0);
 });
}
for(const text of ['已经放在20261116，只查看状态','已经放在20261116，先别执行','已经放在20261116，暂停任务',
 '如果我同意，已经放在20261116','已经放在20261116，等我确认','已经放在20261116，可以开始吗？',
 '“已经放在20261116”','他说已经放在20261116','已经放在20261116，不允许扣款','已经放在20261116，只核对文件，不制作']){
 test('pending source keeps the existing hold or non-instruction boundary: '+text,async t=>{
  const f=await fixture(t,text),calls=f.host.hostCalls().length;
  const result=await f.host.call('produce_video',supplement);
  assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
  assert.equal(f.host.hostCalls().length,calls);assert.deepEqual(f.host.readRecord().pipelines[f.pipeline.id].data.args,initial);
 });
}
for(const [label,change] of [
 ['different child folder',args=>args.sourceFolder+='/other'],
 ['same folder name outside the original root',args=>args.sourceFolder='/other/20261116'],
 ['different title',args=>args.title='另一条作品'],['disabled subtitles',args=>args.subtitles=false],
 ['removed cover',args=>args.covers.pop()],['added publication',args=>args.platforms=['douyin']],
 ['new version',args=>args.newVersion=true],['changed selection',args=>args.selectionGoal='删掉一半'],
 ['actual stripped second call',args=>{for(const k of Object.keys(args))delete args[k];Object.assign(args,JSON.parse(event(774).data.arguments));}],
])test('source answer cannot replace the original requirements: '+label,async t=>{
 const f=await fixture(t),args=structuredClone(supplement),calls=f.host.hostCalls().length;change(args);
 const result=await f.host.call('produce_video',args);
 assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.host.hostCalls().length,calls);assert.deepEqual(f.host.readRecord().pipelines[f.pipeline.id].data.args,initial);
});
for(const [label,change] of [
 ['stopped',f=>f.pipeline.data.stop={requestedAt:'2026-11-15T17:00:00Z'}],
 ['already selected',f=>f.pipeline.data.folderSource='/old/generated.mp4'],
 ['source preparation',f=>f.pipeline.steps.push({stage:'source-prepare',state:'DONE'})],
 ['unknown render',f=>f.pipeline.steps.push({stage:'render',state:'STARTED'})],
 ['finished',f=>f.pipeline.status='DONE'],
])test('source answer cannot restart an attempted or stopped operation: '+label,async t=>{
 const f=await fixture(t);change(f);f.host.records.save(SID,f.record);const before=JSON.parse(JSON.stringify(f.pipeline)),calls=f.host.hostCalls().length;
 const result=await f.host.call('produce_video',supplement);
 assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.host.hostCalls().length,calls);assert.deepEqual(f.host.readRecord().pipelines[f.pipeline.id],before);
});
test('source answer preserves the current membership check',async t=>{
 const f=await fixture(t);f.world.memberChanged=true;const count=f.host.hostCalls().length;
 const result=await f.host.call('produce_video',supplement);assert.equal(result.error?.code,'MEMBER_CHANGED',JSON.stringify(result));
 assert.equal(f.host.hostCalls().length,count);
});
test('source answer cannot use a changed frozen settings snapshot',async t=>{
 const f=await fixture(t);f.record.settingsSnapshots[f.pipeline.id]={...f.record.settingsSnapshots[f.pipeline.id],capturedAt:'changed'};f.host.records.save(SID,f.record);
 const count=f.host.hostCalls().length,result=await f.host.call('produce_video',supplement);
 assert.notEqual(result.status,'DONE');assert.equal(f.host.hostCalls().length,count);
});
test('source answer cannot borrow another session owner',async t=>{
 const f=await fixture(t);f.host.ctx.sessions.get(SESSION).header.accountOwner.memberId='other';const count=f.host.hostCalls().length;
 const result=await f.host.call('produce_video',supplement);assert.notEqual(result.status,'DONE');assert.equal(f.host.hostCalls().length,count);
});
test('a folder answer without any original pending task does not create an edit',async t=>{
 const world=createWorld(),host=createHost(mod,world,{text:event(753).data.content[0].text});t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const result=await host.call('produce_video',supplement);assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH');assert.equal(host.hostCalls().length,0);
});

test('a restarted Host resumes the durably saved pending task without recapturing settings',async t=>{
 const f=await fixture(t),reopened=createHost(mod,f.world,{userData:f.host.userData,workspace:'/Users/andy/Documents/视频素材'});
 const events=reopened.ctx.sessions.get(SESSION).snapshotEvents();events.splice(0,events.length,event(708),event(711),event(749),event(753));
 const captures=f.pipeline.steps.filter(s=>s.stage==='settings-capture').length;
 const result=await reopened.produce(supplement);assert.equal(result.status,'DONE',JSON.stringify(result));
 assert.equal(result.pipeline,f.pipeline.id);assert.deepEqual(reopened.readRecord().settingsSnapshots[f.pipeline.id],f.snapshot);
 assert.equal(reopened.readRecord().pipelines[f.pipeline.id].steps.filter(s=>s.stage==='settings-capture').length,captures);
});
test('runtime context cannot replace the original human while source discovery reuses the pending task',async t=>{
 const f=await fixture(t);f.events.at(-1).data.source.kind='runtime-context';
 const prior=f.host.readRecord(),original=structuredClone(prior.pipelines[f.pipeline.id]),captures=original.steps.filter(s=>s.stage==='settings-capture').length;
 const result=await f.host.call('produce_video',supplement);
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));assert.equal(result.pipeline,f.pipeline.id);
 const after=f.host.readRecord(),p=after.pipelines[f.pipeline.id];
 assert.equal(Object.values(after.pipelines).filter(p=>p.kind==='produce').length,1);
 assert.equal(p.data.humanSource,original.data.humanSource);assert.equal(p.data.originalRequestText,event(711).data.content[0].text);
 assert.equal(p.data.sourceContinuation.humanSource,original.data.humanSource);
 assert.deepEqual(p.data.args,supplement);assert.deepEqual({...p.data.args,sourceFolder:null},{...original.data.args,sourceFolder:null});
 assert.deepEqual(after.settingsSnapshots[f.pipeline.id],f.snapshot);assert.equal(p.steps.filter(s=>s.stage==='settings-capture').length,captures);
 const render=f.host.hostCalls('video_settings_render');assert.equal(render.length,1);assert.equal(render[0].args.request.dialogueReview,true);
 assert.equal(render[0].args.request.selectionPlan,undefined);assert.equal(render[0].args.request.source.path,supplement.sourceFolder+'/generated.mp4');
 assert.equal(render[0].args.request.content.title,initial.title);assert.equal(render[0].args.request.content.subtitle,initial.coverSubtitle);
 assert.equal(render[0].args.request.targets.filter(t=>t.kind==='cover').length,6);assert.equal(f.world.nextVersion,1);
 assert.equal(f.host.hostCalls('seedance_generate').length,0);assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
 await f.host.call('produce_video',supplement);assert.equal(f.host.hostCalls('video_settings_render').length,1);
 assert.equal(Object.values(f.host.readRecord().pipelines).filter(p=>p.kind==='produce').length,1);
});

test('a new human production command remains a new request rather than a pending source answer',async t=>{
 const f=await fixture(t,'制作一个新视频，添加字幕和六封面'),original=structuredClone(f.host.readRecord().pipelines[f.pipeline.id]);
 const result=await f.host.call('produce_video',supplement);assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.notEqual(result.pipeline,f.pipeline.id);const after=f.host.readRecord();
 assert.deepEqual(after.pipelines[f.pipeline.id],original);assert.equal(Object.values(after.pipelines).filter(p=>p.kind==='produce').length,2);
 assert.notEqual(after.pipelines[result.pipeline].data.humanSource,original.data.humanSource);
 assert.equal(after.pipelines[result.pipeline].data.sourceContinuation,undefined);assert.equal(f.world.nextVersion,1);
 assert.equal(f.host.hostCalls('seedance_generate').length,0);assert.equal(f.host.hostCalls('platform_publish_direct').length,0);
});

test('a folder answer shared by two waiting tasks must identify the original task',async t=>{
 const f=await fixture(t);
 const nested=initial.sourceFolder+'/project', sourceFolder=nested+'/day';
 f.events.at(-1).data.content[0].text='在新目录制作一个新视频，添加字幕和六封面';
 f.world.folders[nested]=f.world.folders[initial.sourceFolder];
 const second=await f.host.call('produce_video',{...initial,sourceFolder:nested});
 assert.equal(second.error?.code,'SOURCE_FOLDER_TOO_LARGE',JSON.stringify(second));
 assert.equal(Object.values(f.host.readRecord().pipelines).filter(p=>p.stage==='source-folder').length,2);
 const start=event(749),reply=event(753);
 start.seq=800;start.data.turn=12;start.time+=1000;
 reply.seq=801;reply.time+=1000;reply.data.id='8dbd81cd-236a-4aca-ac54-5b5db26da3ed';
 reply.data.content[0].text='已经放在'+sourceFolder;
 f.events.push(start,reply);f.world.folders[sourceFolder]=['generated.mp4'];
 const calls=f.host.hostCalls().length,previous=structuredClone(f.host.readRecord().pipelines);
 const result=await f.host.call('produce_video',{...supplement,sourceFolder});
 assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.host.hostCalls().length,calls);assert.deepEqual(f.host.readRecord().pipelines,previous);
});

for(const text of ['只查看状态','不允许扣款','等我确认'])test('a folder named like a hold cannot authorize preparation: '+text,async t=>{
 const f=await fixture(t,text),sourceFolder=initial.sourceFolder+'/'+text,calls=f.host.hostCalls().length;
 f.world.folders[sourceFolder]=['generated.mp4'];
 const result=await f.host.call('produce_video',{...supplement,sourceFolder});
 assert.equal(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.host.hostCalls().length,calls);assert.deepEqual(f.host.readRecord().pipelines[f.pipeline.id].data.args,initial);
});
