// stage2-r69 migration note: adapted from the R71 source tree
// (tests/migration/r71-c-host.test.mjs, sha256 73c9ee52…, P0 overlay per R71-P0-SOURCE-MANIFEST).
// The only change is the atomic-write resolve-hook target: the R71 tree maps the bare specifier
// to the tsdown bundle core/packages/util/atomic-write/lib/index.js; the candidate maps it to the
// candidate-local tsc emit packages/util/atomic-write/lib/types/index.js (golden-works-recovery
// precedent; offline no pnpm/tsdown). All assertions and flows are byte-identical to the R71 test.
// R71 chat C — the Host side of PRD v0.2 (R71-RESUME-CONTRACT.md): C1 (R1.1 save cause, no wedge), C2 (one resolver for
// 「继续」 and D's queue entries), C3 (step outcomes), C4 (B33: a NOT_STARTED plan rejection stays correctable), C5 (A2b: a
// human message renews the idle window), C6 (R6: input refusals say NOT_STARTED; the dialogue schema field E's contract needs).
// Offline: the controlled fake Host of tests/migration/helpers, no model, no provider, no render, no network.
// Before the fix except the tests named "guard"; GREEN with PATCH-R71-C.
// Run from the app test tree: node --test tests/migration/r71-c-host.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadHost,createWorld,createHost,SID,SESSION,OWNER} from './helpers/pipeline-fake-host.mjs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {rmSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const root=new URL('../../',import.meta.url);
const mod=await loadHost(fileURLToPath(root));
const TR=await import(new URL('app/agent-host/lib/task-record.mjs',root));
const PL=await import(new URL('app/agent-host/lib/pipelines.mjs',root));
const LG=await import(new URL('app/agent-host/lib/loop-guard.mjs',root));
const TS=await import(new URL('app/agent-host/lib/task-settings.mjs',root));
const {continuationIntent}=await import(new URL('app/agent-host/lib/same-task.mjs',root));

test('a stopped edit can be the source of a newly requested repair, never a different or read-only task',()=>{
 for(const [text,bound,expected] of [
  ['接着把刚才那条做完，按原设置发三个平台',false,true],
  ['只停旧版，装好后接着做并发布',false,true],
  ['重新剪辑出一个新版本，沿用原来的字幕和封面要求',true,true],
  ['重新剪辑出一个新版本，沿用原来的字幕和封面要求',false,false],
  ['用 /素材/原片.mp4 重新剪辑成片，只发视频号','/素材/原片.mp4',true],
  ['用同一条 原片.mp4 重新剪辑成片，只发视频号','/素材/原片.mp4',true],
  ['用 /其他/原片.mp4 重新剪辑成片，只发视频号','/素材/原片.mp4',false],
  ['用 /素材/20260804 重新剪辑成片','/素材/20260804',true],
  ['用 /素材/20260804-2 重新剪辑成片','/素材/20260804',false],
  ['用 /素材/20260804备份 重新剪辑成片','/素材/20260804',false],
  ['用 /素材/原片.mp4.backup 重新剪辑成片','/素材/原片.mp4',false],
  ['用 /素材 A/原片.mp4 重新剪辑成片','/素材 A/原片.mp4',true],
  ['用新素材剪辑成片，加字幕、制作六张封面',false,false],
  ['请制作一个新视频，做完只发快手',true,false],
  ['谢谢',true,false],['只查看状态',true,false],['停止剪辑',true,false],
 ])assert.equal(continuationIntent(text,{boundStoppedSource:bound}),expected,text);
});

test('continuing production honors only the publication clause and keeps the editing instruction',()=>{
 const original='接着把刚才那条做完。请用制作视频的流程修复原作品上次失败的版本，直接沿用已经校好的31句字幕、15处纠错和六套封面预设，字幕单行最多12字。这一步只做成片和六张封面，先不要发布。';
 for(const ending of ['先不要发布。','先不要上传。','先不要发布到抖音。','请不要把这条视频发布。','不要重复上传。','三平台各发一次，不要重复投稿。','不必重新发布。'])
  assert.equal(continuationIntent(original.replace('先不要发布。',ending),{boundStoppedSource:false}),true,ending);
 for(const ending of ['先不要发布，也不要剪辑。','先不要发布也不要剪辑。','不要发布，先不要加字幕。','先不要发布，暂停执行。'])
  assert.equal(continuationIntent(original.replace('先不要发布。',ending),{boundStoppedSource:false}),false,ending);
});

const host=(t,options,world={})=>{const w=createWorld(world),h=createHost(mod,w,options);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));return {w,h};};
const renders=h=>h.hostCalls('video_settings_render').length;
// Start an edit that stops at its selection plan (ASR prepared, all pages read), as a real 「根据人设剪辑」 does.
async function selecting(h,args){
 let r=await h.call('produce_video',args);
 for(let i=0;i<50&&r?.action==='selectionPrepared'&&r.selection.nextOffset!==null&&r.selection.nextOffset!==undefined;i++)
  r=await h.call('produce_video',{selectionPage:{operationId:r.selection.operationId,offset:r.selection.nextOffset}});
 assert.equal(r.action,'selectionPrepared',JSON.stringify(r));
 return r.selection;
}

// ------------------------------------------------------------------ C1: R1.1 / R1.2
test('C1 a save refused by the record invariants names its cause, and the next get() resets the record to the durable one in place (no wedged session)',t=>{
 const dir=mkdtempSync(join(tmpdir(),'r71c-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const records=TR.createTaskRecords({userDataRoot:dir}),handle='0123456789abcdef';
 assert.equal(typeof records.lastSaveFailure,'function','createTaskRecords has no lastSaveFailure(): the cause of a false save is lost');
 const rec=records.get(handle);
 rec.pipelines['produce:one']={id:'produce:one',kind:'produce',status:'RUNNING',steps:[],data:{args:{source:'/m/a.mp4'}}};
 assert.equal(records.save(handle,rec),true);
 rec.pipelines['produce:one'].data.stop={requestedAt:'2026-11-03T12:00:00.000Z',localBarrierAt:'2026-11-03T12:00:00.000Z',remoteAccepted:false};
 rec.taskRuns={broken:{}};
 assert.equal(records.save(handle,rec),false);
 const why=records.lastSaveFailure(handle);
 assert.equal(why.code,'TASK_RUN_BINDING_INVALID');assert.match(why.frames,/task-record\.mjs:\d+/);
const held=rec.pipelines['produce:one'];
 const next=records.get(handle);
 assert.equal(next,rec,'the reset is in place: every holder of the record object sees it, so no stale copy can be saved over it');
 assert.equal(next.taskRuns,undefined,'the wedged cached record is returned again: every later save of the session fails');
 assert.notEqual(next.pipelines['produce:one'],held);
 assert.equal(next.pipelines['produce:one'].data.stop.requestedAt,'2026-11-03T12:00:00.000Z','a stop barrier is never lost by the reload');
 assert.equal(records.lastRecovery(handle).reloaded,true);assert.equal(records.lastRecovery(handle).cause,'TASK_RUN_BINDING_INVALID');
 assert.equal(records.save(handle,next),true);assert.equal(records.lastSaveFailure(handle),null);
});
test('C1 a good save clears a pending reset, and a copy the cache does not hold can never be saved over the record',t=>{
 const dir=mkdtempSync(join(tmpdir(),'r71c-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const records=TR.createTaskRecords({userDataRoot:dir}),handle='0123456789abcdef',rec=records.get(handle);
 rec.pipelines['produce:one']={id:'produce:one',kind:'produce',status:'RUNNING',steps:[],data:{}};assert.equal(records.save(handle,rec),true);
 rec.taskRuns={broken:{}};assert.equal(records.save(handle,rec),false);
 delete rec.taskRuns;rec.pipelines['produce:one'].data.note='kept';assert.equal(records.save(handle,rec),true);
 const again=records.get(handle);
 assert.equal(again.pipelines['produce:one'].data.note,'kept','a good save must clear the pending reset');assert.equal(records.lastRecovery(handle),null);
 const copy=structuredClone(again);delete copy.pipelines['produce:one'];
 assert.equal(records.save(handle,copy),false);assert.equal(records.lastSaveFailure(handle).code,'TASK_RECORD_STALE');
 assert.ok(records.get(handle).pipelines['produce:one']);
});
test('C1 an I/O failure keeps the valid cached record and its cause',t=>{
 const dir=mkdtempSync(join(tmpdir(),'r71c-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 let fail=true;
 const fsImpl={readFileSync:(...a)=>{throw Object.assign(new Error('no file'),{code:'ENOENT'});},mkdirSync:()=>{},renameSync:()=>{},
  writeFileSync:()=>{if(fail)throw Object.assign(new Error('disk full'),{code:'ENOSPC'});}};
 const records=TR.createTaskRecords({userDataRoot:dir,fsImpl}),handle='0123456789abcdef',rec=records.get(handle);
 assert.equal(records.save(handle,rec),false);
 assert.equal(records.lastSaveFailure?.(handle)?.code,'ENOSPC');
 assert.equal(records.get(handle),rec,'an I/O failure is not a record fault: keep the record');
 fail=false;assert.equal(records.save(handle,rec),true);
});
test('C1 TASK_RECORD_UNAVAILABLE carries the save cause to the member and the model',async t=>{
 const {h}=host(t);
 mkdirSync(dirname(h.recordFile),{recursive:true});writeFileSync(h.recordFile,'{not json');
 const r=await h.call('produce_video',{source:'/materials/a.mp4',title:'fixture'});
 assert.equal(r.error?.code,'TASK_RECORD_UNAVAILABLE',JSON.stringify(r));
 assert.equal(r.error.saveFailure?.code,'TASK_RECORD_UNREADABLE',JSON.stringify(r));
 assert.match(r.error.message,/诊断 TASK_RECORD_UNREADABLE/);
});
test('P0 an unsupported old record is reported and preserved, never presented as empty history',async t=>{
 const {h}=host(t),original=JSON.stringify({schema:'huizuo-task-record.v0',session:SID,versions:[],pipelines:{legacy:{status:'RUNNING'}}});
 mkdirSync(dirname(h.recordFile),{recursive:true});writeFileSync(h.recordFile,original);
 const r=await h.call('task_status',{});
 assert.equal(r.error?.code,'TASK_RECORD_UNAVAILABLE',JSON.stringify(r));
 assert.equal(r.error.saveFailure?.code,'TASK_RECORD_VERSION_UNSUPPORTED',JSON.stringify(r));
 assert.equal(h.records.lastReadFailure?.(SID)?.code,'TASK_RECORD_VERSION_UNSUPPORTED');
 assert.match(TR.renderSummary(h.records.get(SID),{readFailure:h.records.lastReadFailure(SID)}),/需要技术核对/);
 assert.equal(readFileSync(h.recordFile,'utf8'),original);
});

// ------------------------------------------------------------------ C2: one resolver for 「继续」 (PRD §5)
test('a resume choice identifies each original operation and its recorded results before the person chooses',async t=>{
 const {h}=host(t);
 await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 h.human('帮我剪辑另一个视频');
 await selecting(h,{source:'/materials/b.mp4',title:'second',selectionGoal:'开场'});
 h.human('继续');
 const count=renders(h);
 const listed=await h.call('produce_video',{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 assert.equal(listed.error?.code,'RESUME_CHOICE_REQUIRED');
 assert.equal(listed.candidates.length,2);
 const record=h.readRecord();
 for(const candidate of listed.candidates){
  const run=record.taskRuns[candidate.runId];
  const pipeline=record.pipelines[run.plan.items.find(item=>record.pipelines[item.id]?.kind==='produce').id];
  assert.equal(candidate.operationId,pipeline.data.selectionContext.operationId);
  assert.equal(candidate.state,pipeline.status);
  assert.equal(candidate.outputEvidence.find(row=>row.step==='asr')?.evidence.transcriptSha256,pipeline.data.selectionContext.transcriptSha256);
  assert.equal(candidate.outputEvidence.some(row=>row.step==='render'),false);
 }
 assert.match(listed.error.hint,/新版本/);
 assert.equal(renders(h),count);
});
async function listedLocalChoices(h) {
  const first={source:'/materials/a.mp4',title:'first',selectionGoal:'开场'};
  const second={source:'/materials/b.mp4',title:'second',selectionGoal:'开场'};
  await selecting(h,first);
  h.human('帮我剪辑另一个视频');
  await selecting(h,second);
  h.human('继续');
  const response=await h.call('produce_video',second);
  assert.equal(response.error?.code,'RESUME_CHOICE_REQUIRED');
  assert.deepEqual(response.candidates.map(row=>row.materialName),['b.mp4','a.mp4']);
  const chosen=response.candidates[1];
  const parent=Object.values(h.readRecord().pipelines).find(p=>p.data.args?.source===first.source);
  assert.equal(parent.data.selectionContext.operationId,chosen.operationId);
  return {first,second,chosen,parent};
}
test('P0-03 named choice lists the two local actions and resumes only the chosen original',async t=>{
  const {h}=host(t),{chosen,parent,second}=await listedLocalChoices(h);
  assert.deepEqual(chosen.availableActions,['RESUME_ORIGINAL','NEW_LOCAL_VERSION']);
  const count=renders(h);
  h.human('第2项，补缺');
  for(let i=0;i<2;i++){
    const result=await h.call('produce_video',second);
    assert.equal(result.resume?.pipeline,parent.id,JSON.stringify({result:result.error??result.resume}));
    assert.equal(result.resume.operationId,chosen.operationId);
  }
  assert.equal(renders(h),count);
  assert.equal(Object.keys(h.readRecord().pipelines).length,2);
});
test('P0-03 named choice makes one local child of the selected earlier task on repeated calls',async t=>{
  const {h}=host(t),{parent,second}=await listedLocalChoices(h);
  h.human('第2项，另做一版本');
  const first=await h.call('produce_video',{...second,newVersion:true});
  assert.equal(first.action,'selectionPrepared',JSON.stringify({error:first.error,action:first.action}));
  const secondRead=await h.call('produce_video',{...second,newVersion:true});
  assert.equal(secondRead.selection?.operationId,first.selection.operationId,JSON.stringify({error:secondRead.error}));
  const rows=Object.values(h.readRecord().pipelines);
  const children=rows.filter(p=>p.data.parentPipeline===parent.id);
  assert.equal(children.length,1);
  assert.equal(rows.length,3);
  assert.equal(children[0].data.args.source,parent.data.args.source);
  assert.notEqual(children[0].data.selectionContext.operationId,parent.data.selectionContext.operationId);
  assert.deepEqual(children[0].data.args.platforms,[]);
  const completed=await h.produce({...second,newVersion:true});
  assert.equal(completed.status,'DONE',JSON.stringify({error:completed.error,action:completed.action}));
  const count=renders(h);
  const read=await h.call('produce_video',{...second,newVersion:true,platforms:['kuaishou']});
  assert.equal(read.pipeline,children[0].id);
  assert.equal(read.version,completed.version);
  assert.equal(renders(h),count);
  assert.equal(h.hostCalls().filter(c=>/ark_generation_execute|publish|upload/.test(c.name)).length,0);
});
test('P0-03 named choice precludes unrelated operation and refused active task before a local render',async t=>{
  const {h,w}=host(t),{parent,second}=await listedLocalChoices(h);
  w.task={sessionId:SESSION,taskId:'another-task'};
  const before=renders(h);
  h.human('第2项，另做一版本');
  const out=await h.call('produce_video',{...second,newVersion:true});
  assert.equal(out.error?.code,'ORIGINAL_RENDER_BINDING_INVALID',JSON.stringify({error:out.error,action:out.action}));
  const wrong=Object.values(h.readRecord().pipelines).find(p=>p.id!==parent.id&&p.data.args?.source===second.source);
  const page=await h.call('produce_video',{selectionPage:{operationId:wrong.data.selectionContext.operationId,offset:0}});
  assert.equal(page.error?.code,'RESUME_CHOICE_UNCLEAR',JSON.stringify({error:page.error,action:page.action}));
  assert.equal(renders(h),before);
  assert.equal(h.hostCalls().filter(c=>/ark_generation_execute|publish|upload/.test(c.name)).length,0);
});
for(const field of ['operation','work','version','snapshot'])test('P0-03 named choice rejects changed displayed '+field+' before stepping',async t=>{
  const {h}=host(t),{parent,second}=await listedLocalChoices(h);
  const rec=h.records.get(SID),p=rec.pipelines[parent.id];
  if(field==='operation')p.data.selectionContext.operationId='other-operation';
  if(field==='work')p.data.workId='other-work';
  if(field==='version')p.data.version=42;
  if(field==='snapshot'){
    // The current record is valid; the list was displayed against an older snapshot.
    (rec.resumeChoice.pins??=[null,null])[1]='b'.repeat(64);
  }
  assert.equal(h.records.save(SID,rec),true);
  const count=renders(h);
  h.human('第2项，另做一版本');
  const out=await h.call('produce_video',{...second,newVersion:true});
  assert.equal(out.error?.code,'RESUME_CHOICE_UNCLEAR',JSON.stringify({code:out.error?.code,action:out.action}));
  assert.equal(renders(h),count);
  assert.equal(Object.keys(h.readRecord().pipelines).length,2);
});
test('C2 two open tasks: a plain 「继续」 lists them once and runs nothing; the person\'s pick selects only that task',async t=>{
 const {h}=host(t);
 await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 h.human('帮我剪辑另一个视频');
 await selecting(h,{source:'/materials/b.mp4',title:'second',selectionGoal:'开场'});
 const before=renders(h);
 h.human('继续');
 const listed=await h.call('produce_video',{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 assert.equal(listed.error?.code,'RESUME_CHOICE_REQUIRED',JSON.stringify(listed));
 assert.deepEqual(listed.error.execution,{state:'NOT_STARTED'});
 assert.deepEqual(listed.candidates.map(c=>c.materialName),['b.mp4','a.mp4']);
 for(const c of listed.candidates){assert.ok(c.runId&&c.startedAt);assert.deepEqual(c.progress,{done:['asr'],next:'cutPlan',resumeAction:'RUN_LOCAL',nextAction:'cutPlan'});}
 h.human('1');
 const picked=await h.call('produce_video',{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 assert.equal(picked.sameTask,'RESUME_TARGET',JSON.stringify(picked));
 assert.equal(picked.resume.runId,listed.candidates[0].runId);assert.equal(picked.resume.resumeFrom,'cutPlan');
 assert.equal(renders(h),before,'choosing never renders');
 assert.equal(h.readRecord().resumeChoice,undefined,'the choice is consumed');
 assert.match(picked.message,/selectionPage/);
 // In the same human turn the model continues the chosen task with its own ids, and it renders that task only.
 const b=listed.candidates[0],ctx=h.readRecord().pipelines[picked.pipeline].data.selectionContext;
 let page=await h.call('produce_video',{selectionPage:{operationId:ctx.operationId,offset:0}});
 for(let i=0;i<50&&page?.selection?.nextOffset!=null;i++)page=await h.call('produce_video',{selectionPage:{operationId:ctx.operationId,offset:page.selection.nextOffset}});
 assert.equal(page.action,'selectionPrepared',JSON.stringify(page));
 const done=await h.call('produce_video',{selectionPlan:{operationId:ctx.operationId,attemptId:ctx.attemptId,transcriptSha256:ctx.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场'}});
 assert.equal(done.status,'DONE',JSON.stringify(done));assert.equal(done.pipeline,picked.pipeline);assert.equal(renders(h),before+1);
 assert.equal(h.readRecord().pipelines[picked.pipeline].data.args.source,'/materials/b.mp4');
 assert.equal(b.materialName,'b.mp4');
 const other=Object.values(h.readRecord().pipelines).find(p=>p.data.args?.source==='/materials/a.mp4');
 assert.equal(other.status,'RUNNING');assert.equal(other.data.version,undefined,'the task not picked is not rendered');
});
test('C2 a pick is read against the list the person saw; a listed task that has since stopped cannot be picked; another message drops the choice',async t=>{
 const {h}=host(t);
 await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 h.human('再剪辑一个视频');await selecting(h,{source:'/materials/b.mp4',title:'second',selectionGoal:'开场'});
 h.human('帮我剪辑第三个视频');await selecting(h,{source:'/materials/c.mp4',title:'third',selectionGoal:'开场'});
 const args={source:'/materials/a.mp4',title:'first',selectionGoal:'开场'},idOf=src=>Object.values(h.readRecord().pipelines).find(p=>p.data.args?.source===src).id;
 h.human('继续');const listed=await h.call('produce_video',args);
 assert.deepEqual(listed.candidates.map(c=>c.materialName),['c.mp4','b.mp4','a.mp4']);
 const rec=h.records.get(SID);rec.pipelines[idOf('/materials/c.mp4')].data.stop={requestedAt:'2026-11-03T12:00:00.000Z'};h.records.save(SID,rec);
 h.human('1');const stopped=await h.call('produce_video',args);
 assert.equal(stopped.error?.code,'RESUME_CHOICE_UNCLEAR','「1」 was c.mp4, now stopped: never another task in its place: '+JSON.stringify(stopped));
 h.human('2');const second=await h.call('produce_video',args);
 assert.equal(second.resume?.pipeline,idOf('/materials/b.mp4'),'「2」 must be b.mp4, the second task the person saw: '+JSON.stringify(second));
 h.human('继续');await h.call('produce_video',args);
 assert.ok(h.readRecord().resumeChoice);
 h.human('先看看状态吧');await h.call('produce_video',args);
 assert.equal(h.readRecord().resumeChoice,undefined,'a message that is not a pick drops the pending choice');
});
test('C2 one open task: 「继续」 needs no full sentence and reports where the original resumes',async t=>{
 const {h}=host(t);
 const s=await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 h.human('继续');
 const r=await h.call('produce_video',{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 assert.notEqual(r.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(r));
 assert.equal(r.resume?.resumeFrom,'cutPlan',JSON.stringify(r));assert.equal(r.resume.resumeAction,'RUN_LOCAL');
 assert.equal(r.resume.operationId,s.operationId);
});
test('C2 no open task: 「继续」 says so, and runs nothing',async t=>{
 const {h}=host(t,{text:'继续'});
 const r=await h.call('produce_video',{source:'/materials/a.mp4',title:'fixture'});
 assert.equal(r.error?.code,'RESUME_NO_TASK',JSON.stringify(r));assert.deepEqual(r.error.execution,{state:'NOT_STARTED'});
 assert.equal(renders(h),0);
});
test('C2 continues the active revision of the same editing task while keeping other tasks and historical cards selectable',()=>{
 const task={taskId:'task-a',sessionId:'s'},base={ownerKey:'owner',sessionHandle:'h',sessionId:'s'};
 const rec={pipelines:{},taskRuns:{}};
 for(const [id,at] of [['older','01'],['newer','02']]){
  rec.taskRuns[id]={...base,id,sentence:{capturedAt:'2026-11-21T10:00:'+at+'Z'},plan:{items:[{id}]},time:{},result:{}};
  rec.pipelines[id]={id,kind:'produce',status:'NEEDS_ATTENTION',data:{task:{...task},source:'/materials/film.mp4',
   args:{selectionGoal:'剪辑成片'},selectionContext:{sourceSha256:'a'.repeat(64),operationId:'op-'+id,attemptId:id,transcriptSha256:'b'.repeat(64)}},steps:[]};
 }
 const before=rec.pipelines.older,after=rec.pipelines.newer;
 after.data.parentPipeline=before.id;
 const human={...base,rawText:'接着把刚才那条做完，按原设置发三个平台'};
 assert.equal(PL.resolveResumeTarget(rec,{...base,human}).pipelineId,after.id);
 assert.equal(PL.resolveResumeTarget(rec,{...base,card:{runId:'older'}}).pipelineId,before.id);
 after.data.task.taskId='another-task';
 assert.equal(PL.resolveResumeTarget(rec,{...base,human}).decision,'CHOOSE');
 after.data.task.taskId=task.taskId;
 after.data.selectionContext.sourceSha256='c'.repeat(64);
 assert.equal(PL.resolveResumeTarget(rec,{...base,human}).decision,'CHOOSE');
 after.data.selectionContext.sourceSha256=before.data.selectionContext.sourceSha256;
 before.data.workId='first-work';after.data.workId='second-work';
 assert.equal(PL.resolveResumeTarget(rec,{...base,human}).decision,'CHOOSE');
 after.data.workId=before.data.workId;
 after.data.stop={requestedAt:'2026-11-21T10:01:00Z'};
 assert.equal(PL.resolveResumeTarget(rec,{...base,human}).decision,'NONE');
 assert.equal(PL.resolveResumeTarget(rec,{...base,card:{runId:'older'}}).pipelineId,before.id);
 delete after.data.stop;
 delete after.data.parentPipeline;
 assert.equal(PL.resolveResumeTarget(rec,{...base,human}).decision,'CHOOSE');
});
test('C2 the resolver is pure: card-bound, stopped and another account',()=>{
 assert.equal(typeof PL.resolveResumeTarget,'function','pipelines.mjs exports no resolveResumeTarget()');
 const run=(id,pipelineId,at)=>({id,ownerKey:'owner',sessionHandle:'h',sessionId:'s',sentence:{capturedAt:at},plan:{items:[{id:pipelineId}]},time:{},result:{}});
 const pipe=(id,data={})=>({id,kind:'produce',status:'RUNNING',steps:[],data:{args:{selectionGoal:'x'},selectionContext:{operationId:'op-'+id,attemptId:'a',transcriptSha256:'f'.repeat(64)},...data}});
 const rec={taskRuns:{r1:run('r1','p1','2026-11-03T10:00:00Z'),r2:run('r2','p2','2026-11-03T11:00:00Z')},
  pipelines:{p1:pipe('p1',{workId:'w1',version:1}),p2:pipe('p2')}};
 const base={ownerKey:'owner',sessionHandle:'h',sessionId:'s'};
 const card=PL.resolveResumeTarget(rec,{...base,card:{workId:'w1',version:1}});
 assert.equal(card.decision,'BOUND');assert.equal(card.runId,'r1');
 assert.equal(PL.resolveResumeTarget(rec,base).decision,'CHOOSE');
 rec.pipelines.p2.data.stop={requestedAt:'2026-11-03T11:30:00Z'};
 const one=PL.resolveResumeTarget(rec,base);assert.equal(one.decision,'ONE');assert.equal(one.runId,'r1');
 assert.equal(PL.resolveResumeTarget(rec,{...base,card:{runId:'r2'}}).reason,'CARD_TASK_STOPPED');
 assert.equal(PL.resolveResumeTarget(rec,{...base,ownerKey:'other'}).reason,'NO_OPEN_TASK','another account sees nothing');
 assert.equal(PL.resumeChoiceOf('继续第2个',[{material:'a'},{material:'b'}]).material,'b');
 assert.equal(PL.resumeChoiceOf('第一个',[{material:'a'},{material:'b'}]).material,'a');
 assert.equal(PL.resumeChoiceOf('都要',[{material:'a'},{material:'b'}]),null);
});
test('C2 D\'s queue entries (taskControl): same account only, read-only, and requestContinue never launches a non-local step',async t=>{
 const {h}=host(t);let control=null;
 h.services.get('videoSettingsBindings').registerTaskControl=c=>{control=c;return ()=>{};};
 await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 assert.ok(control,'task control not registered');
 assert.equal(typeof control.resolveOriginalTask,'function','taskControl has no resolveOriginalTask()');
 const p=Object.values(h.readRecord().pipelines).find(x=>x.kind==='produce'),taskId=p.data.task?.taskId??p.data.taskId;
 const accountKey=TS.sha256({...OWNER});
 const found=control.resolveOriginalTask({accountKey,sessionId:SESSION,taskId});
 assert.equal(found?.action,'CONTINUE',JSON.stringify(found));assert.equal(found.stepOutcomes.resumeFrom,'cutPlan');
 assert.equal(control.resolveOriginalTask({accountKey:'f'.repeat(64),sessionId:SESSION,taskId}),null,'another account gets nothing');
 const before=renders(h);
 const cont=await control.requestContinue({accountKey,sessionId:SESSION,taskId,from:'delivery-check',missing:['cover']});
 assert.equal(cont.accepted,false);assert.equal(cont.reason,'MISSING_STEP_NOT_LOCAL');
 assert.equal(control.readOriginalOrder({accountKey,sessionId:SESSION,taskId,durableJobId:'job-none'}).state,'UNKNOWN');
 assert.equal(renders(h),before);assert.equal(h.hostCalls('ark_generation_execute').length,0);
});

test('C2 D continuation: the exact proven local step resumes only its original run',async t=>{
 const {h}=host(t);let control=null;
 const bindings=h.services.get('videoSettingsBindings');bindings.registerTaskControl=c=>{control=c;return ()=>{};};
 await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 const p=Object.values(h.records.get(SID).pipelines).find(x=>x.kind==='produce'),taskId=p.data.task.taskId,accountKey=TS.sha256({...OWNER});
 Object.assign(p.data,{workId:'work-1',version:1,manifestPath:'/ws/m.json',video:'/ws/v.mp4',cover:undefined,
  selectionPlan:{attemptId:p.data.selectionContext.attemptId},lastError:{retryable:true},
  deliveryCard:{workId:'work-1',version:1,operationId:'op',recordDigest:'a'.repeat(64),recordedAt:'2026-11-03T12:00:00Z'}});
 p.data.args.cover={title:'cover'};p.status='RUNNING';
 const found=control.resolveOriginalTask({accountKey,sessionId:SESSION,taskId});
 assert.equal(found.action,'CONTINUE',JSON.stringify(found));
 assert.equal(found.stepOutcomes.resumeFrom,'cover',JSON.stringify(found.stepOutcomes));
 let target;
 bindings.resumeOriginalRuns=async options=>{target=options.target;options.assertCurrent();return {status:'OBSERVED',results:[{sessionId:SESSION,runId:found.runId,status:'STARTED',jobId:'job-local-recovery'}]};};
 const accepted=await control.requestContinue({accountKey,sessionId:SESSION,taskId,from:'delivery-check',missing:['cover']});
 assert.equal(accepted.accepted,true,JSON.stringify(accepted));
 assert.deepEqual(target,{runId:found.runId,sessionId:SESSION,taskId});
 assert.equal(accepted.jobId,'job-local-recovery');
 assert.equal(h.hostCalls('ark_generation_execute').length,0);
});

// ------------------------------------------------------------------ C3: step outcomes (R3)
test('C3 step outcomes: proven steps are reused; an unknown render commit or paid order can run again',()=>{
 assert.equal(typeof TR.stepOutcomes,'function','task-record.mjs exports no stepOutcomes()');
 const rec={taskRuns:{},pipelines:{
  'produce:r':{id:'produce:r',kind:'produce',status:'RUNNING',steps:[{stage:'render',state:'PREPARED'},{stage:'render',state:'STARTED',at:'2026-11-03T12:00:00Z'}],
   data:{args:{selectionGoal:'x'},selectionContext:{operationId:'op',attemptId:'a',transcriptSha256:'f'.repeat(64)},selectionPlan:{attemptId:'a'}}},
  'seedance:s':{id:'seedance:s',kind:'seedance',status:'RUNNING',steps:[{stage:'prepare',state:'DONE'},{stage:'freeze',state:'DONE'},{stage:'execute',state:'STARTED'}],
   data:{jobPath:'ark/job.json',durableJobId:'job-1'}},
  'produce:d':{id:'produce:d',kind:'produce',status:'DONE',steps:[{stage:'render',state:'DONE'}],
   data:{args:{},workId:'w',version:2,manifestPath:'/ws/m.json',video:'/ws/v.mp4',deliveryCard:{workId:'w',version:2,operationId:'op',recordDigest:'d'.repeat(64),recordedAt:'2026-11-03T12:00:00Z'}}},
  'produce:n':{id:'produce:n',kind:'produce',status:'NEEDS_INPUT',steps:[{stage:'render',state:'FAILED',execution:{state:'NOT_STARTED'}}],
   data:{args:{selectionGoal:'x'},selectionContext:{operationId:'op',attemptId:'a',transcriptSha256:'f'.repeat(64)}}}}};
 const r=TR.stepOutcomes(rec,'produce:r'),state=(o,s)=>o.steps.find(x=>x.step===s).state;
 assert.equal(state(r,'asr'),'DONE');assert.equal(state(r,'cutPlan'),'DONE');assert.equal(state(r,'render'),'UNKNOWN');
 assert.equal(r.resumeFrom,'render');assert.equal(r.resumeAction,'READ_ORIGINAL');
 const s=TR.stepOutcomes(rec,'seedance:s');
 assert.equal(state(s,'prepare'),'DONE');assert.equal(state(s,'order'),'UNKNOWN');assert.equal(s.resumeAction,'READ_ORIGINAL');
 const d=TR.stepOutcomes(rec,'produce:d');assert.equal(d.resumeAction,'NONE');assert.equal(d.resumeFrom,null);
 const n=TR.stepOutcomes(rec,'produce:n');assert.equal(state(n,'render'),'NOT_STARTED');assert.equal(n.resumeAction,'NEEDS_PERSON');
});
test('C3 a pruned journal never turns an order with a durable id into "not started", and a delivered video is not reopened by a warning',()=>{
 const rec={taskRuns:{},pipelines:{
  'seedance:p':{id:'seedance:p',kind:'seedance',status:'RUNNING',steps:Array.from({length:80},()=>({stage:'status',state:'DONE'})),data:{jobPath:'ark/job.json',durableJobId:'job-9',stepsPruned:true}},
  'produce:w':{id:'produce:w',kind:'produce',status:'DONE',steps:[{stage:'render',state:'DONE'}],
   data:{args:{cover:{title:'t'}},workId:'w',version:1,manifestPath:'/ws/m.json',checks:'subtitles:WARN audio:pass',deliveryCard:{workId:'w',version:1,operationId:'op',recordDigest:'e'.repeat(64),recordedAt:'2026-11-03T12:00:00Z'}}}}};
 const state=(o,s)=>o.steps.find(x=>x.step===s).state;
 const p=TR.stepOutcomes(rec,'seedance:p');
 assert.equal(state(p,'prepare'),'DONE');assert.equal(state(p,'order'),'UNKNOWN');assert.equal(p.resumeAction,'READ_ORIGINAL');
 assert.equal(TR.stepOutcomes(rec,'produce:w').resumeAction,'NONE');
});
test('C4 guard: an UNKNOWN, a stateless, or a non-plan-field render rejection stays closed with one render',async t=>{
 for(const [label,execution,field] of [['UNKNOWN',{state:'UNKNOWN'},'selectionPlan.ranges'],['no-state',undefined,'selectionPlan.ranges'],['non-plan field',{state:'NOT_STARTED'},'source']]){
  const {h}=host(t);const s=await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
  const execute=h.ctx.tools.execute;let n=0;
  h.ctx.tools.execute=async input=>{
   if(input.name==='video_settings_render'&&input.arguments.request.selectionPlan){n++;
    const value={ok:false,action:'render',error:{code:'SELECTION_PLAN_INVALID',field,message:'x',hint:'y',retryable:true,...(execution?{execution}:{})}};
    return {isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]};}
   return execute(input);};
  const plan=end=>({selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:end}],reason:'保留开场'}});
  const first=await h.call('produce_video',plan(5));assert.notEqual(first.status,'NEEDS_INPUT',label+' '+JSON.stringify(first));
  await h.call('produce_video',plan(1));assert.equal(n,1,label+': the closed task rendered again');
 }
});

test('F05 an unsettled selection writer keeps its original operation and failure',async t=>{
 const {h}=host(t);const s=await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 const execute=h.ctx.tools.execute;let n=0;const operationIds=[];
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'&&input.arguments.request.selectionPlan){
   n++;operationIds.push(input.arguments.request.operationId);
   if(n===1){const value={ok:false,action:'render',error:{code:'RENDER_COMMIT_UNKNOWN',message:'commit unknown',execution:{state:'UNKNOWN'},retryable:false}};
    return {results:[{callId:input.calls[0].id,result:{isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]}}],additionalContexts:[],concluded:false};}
  }
  return execute(input);
 };
 const args={selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场'}};
 const first=await h.call('produce_video',args);
 assert.equal(first.error?.code,'RENDER_COMMIT_UNKNOWN',JSON.stringify(first));assert.equal(first.error.retryable,false);
 const second=await h.call('produce_video',args);
 assert.equal(second.error?.code,'RENDER_COMMIT_UNKNOWN',JSON.stringify(second));
 assert.deepEqual(operationIds,[s.operationId]);assert.equal(n,1);
 const saved=Object.values(h.readRecord().pipelines).find(p=>p.kind==='produce');
 assert.equal(saved.data.unknownRetryAttempt,undefined);
 assert.ok(saved.steps.some(step=>step.code==='RENDER_COMMIT_UNKNOWN'&&step.operationId===s.operationId&&!step.retrySuperseded));
});

test('P0-02 an unknown local writer stays intact when a human requests one independent local version',async t=>{
 const {h}=host(t),edit={source:'/materials/a.mp4',title:'first',selectionGoal:'开场'};
 const original=await selecting(h,edit);
 const invoke=h.ctx.tools.execute;
 let attempts=0;
 h.ctx.tools.execute=async input=>{
   if(input.name==='video_settings_render'&&input.arguments.request.selectionPlan){
     attempts++;
     assert.equal(input.arguments.request.operationId,original.operationId);
     const value={ok:false,action:'render',error:{code:'RENDER_COMMIT_UNKNOWN',execution:{state:'UNKNOWN'},retryable:false}};
     return {results:[{callId:input.calls[0].id,result:{isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]}}],additionalContexts:[],concluded:false};
   }
   return invoke(input);
 };
 const failed=await h.call('produce_video',{selectionPlan:{operationId:original.operationId,attemptId:original.attemptId,transcriptSha256:original.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场'}});
 assert.equal(failed.error?.code,'RENDER_COMMIT_UNKNOWN');
 const parent=Object.values(h.readRecord().pipelines)[0],originalSteps=structuredClone(parent.steps);
 h.human('继续');await h.call('produce_video',{...edit,newVersion:true});
 assert.equal(attempts,1);assert.equal(Object.keys(h.readRecord().pipelines).length,1,'model-only newVersion cannot create a child');
 h.human('用 /materials/a.mp4 按原要求另做一个新的本地剪辑版本，仅制作，不发布。');
 const next=await h.call('produce_video',{...edit,newVersion:true});
 assert.equal(next.action,'selectionPrepared',JSON.stringify({error:next.error,status:next.status}));
 const repeated=await h.call('produce_video',{...edit,newVersion:true});
 assert.equal(repeated.selection.operationId,next.selection.operationId);
 assert.notEqual(next.selection.operationId,original.operationId);
 const rec=h.readRecord(),children=Object.values(rec.pipelines).filter(row=>row.data.parentPipeline===parent.id);
 assert.equal(children.length,1);assert.deepEqual(rec.pipelines[parent.id].steps,originalSteps);
 assert.equal(attempts,1);
 assert.equal(h.hostCalls().filter(c=>/ark_generation_execute|publish|upload/.test(c.name)).length,0);
});

// ------------------------------------------------------------------ C4: B33 / A6
test('C4 a plan the render tool rejects as NOT_STARTED keeps the task open; the corrected plan renders in the same task',async t=>{
 const {w,h}=host(t);
 const s=await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 const execute=h.ctx.tools.execute;let rejected=0;
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'&&input.arguments.request.selectionPlan&&!rejected){rejected++;
   const value={ok:false,action:'render',error:{code:'SELECTION_PLAN_INVALID',field:'selectionPlan.ranges[0].endSeconds',
    message:'选段计划未通过校验：ranges[0] 的结束超出素材时长',hint:'未开始制作。只按上述规则修正 selectionPlan，再提交同一 operationId。',retryable:true,execution:{state:'NOT_STARTED'}}};
   return {results:[{callId:input.calls[0].id,result:{isError:false,value,content:[{type:'text',text:JSON.stringify(value)}]}}],additionalContexts:[],concluded:false};}
  return execute(input);
 };
 const plan=end=>({selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:end}],reason:'保留开场'}});
 const first=await h.call('produce_video',plan(999));
 assert.equal(first.status,'NEEDS_INPUT',JSON.stringify(first));
 assert.equal(first.error.retryable,true);assert.deepEqual(first.error.execution,{state:'NOT_STARTED'});
 assert.equal(first.error.field,'selectionPlan.ranges[0].endSeconds');
 const second=await h.call('produce_video',plan(1));
 assert.equal(second.status,'DONE',JSON.stringify(second));
 assert.equal(second.pipeline,first.pipeline,'the same task, not a new one');
 assert.equal(Object.values(h.readRecord().pipelines).filter(p=>p.kind==='produce').length,1);
});

// ------------------------------------------------------------------ C5: A2b / B20
test('C5 guard: idle time and UNKNOWN never block another model call',()=>{
 let now=0;const g=LG.createLoopGuard({now:()=>now});
 g.observeTask('s',{key:'task-1',progress:['produce:render:']});
 now+=11*60_000;
 assert.equal(g.check('s','produce_video',{}),null);
 g.humanMessage('s',{key:'task-1',messageId:'human-2',originMessageId:'human-1'});
 assert.equal(g.check('s','produce_video',{}),null);
});
test('C5 guard: only an explicit stop blocks calls; replay, another task and spent budgets do not',()=>{
 for(const kind of ['replay','other','stopped','steps']){
  let now=0;const g=LG.createLoopGuard({now:()=>now,budget:2});
  g.observeTask('s',{key:'task-1',progress:['x']});
  if(kind==='stopped')g.stop('s');
  if(kind==='steps')for(let i=0;i<4;i++)g.step('s');
  now+=11*60_000;
  g.humanMessage('s',{key:kind==='other'?'task-2':'task-1',messageId:kind==='replay'?'human-1':'human-2',originMessageId:'human-1'});
  assert.equal(g.check('s','produce_video',{})!==null,kind==='stopped',kind);
 }
});

// ------------------------------------------------------------------ C6: R6 on Host input refusals, and E's schema field
test('C6 a Host input refusal says NOT_STARTED, with its field and what is expected',async t=>{
 const {h}=host(t);
 const s=await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 const r=await h.call('produce_video',{selectionPlan:{operationId:s.operationId,attemptId:'stale-attempt',transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场'}});
 assert.equal(r.error?.code,'SELECTION_PLAN_INVALID',JSON.stringify(r));
 assert.deepEqual(r.error.execution,{state:'NOT_STARTED'});assert.equal(r.error.field,'selectionPlan');assert.ok(r.error.expected);
 assert.equal(r.error.retryable,true);
});
test('C6 a selectionPlan without the outer operationId continues the preparation its dialogue names',async t=>{
 const {h}=host(t);
 const s=await selecting(h,{source:'/materials/a.mp4',title:'first',selectionGoal:'开场'});
 const plan={attemptId:'stale-attempt',transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场'};
 // The nested identity locates the original preparation, whose existing attempt check then answers.
 const nested=await h.call('produce_video',{selectionPlan:{...plan,dialogue:{operationId:s.operationId}}});
 assert.equal(nested.error?.code,'SELECTION_PLAN_INVALID',JSON.stringify(nested));assert.equal(nested.error.field,'selectionPlan');
 // An explicit outer locator stays authoritative.
 const conflict=await h.call('produce_video',{selectionPlan:{...plan,operationId:'produce-other',dialogue:{operationId:s.operationId}}});
 assert.equal(conflict.error?.code,'SELECTION_PREPARATION_UNAVAILABLE',JSON.stringify(conflict));
 // With no locator at all the refusal names the missing field and never proposes a preparation of its own choosing.
 const missing=await h.call('produce_video',{selectionPlan:plan});
 assert.equal(missing.error?.code,'INVALID_REQUEST',JSON.stringify(missing));assert.equal(missing.error.field,'selectionPlan.operationId');
 assert.ok(!JSON.stringify(missing).includes(s.operationId),JSON.stringify(missing));assert.deepEqual(missing.error.execution,{state:'NOT_STARTED'});
});
test('C6 the produce_video selectionPlan.dialogue schema carries contextProposalCount (chat E contract r71-e4.1 §6.1)',async t=>{
 const {h}=host(t);
 const dialogue=h.ctx.tools.get('produce_video').parameters.properties.selectionPlan.properties.dialogue;
 assert.deepEqual({type:dialogue.properties.contextProposalCount?.type,minimum:dialogue.properties.contextProposalCount?.minimum,maximum:dialogue.properties.contextProposalCount?.maximum},
  {type:'integer',minimum:0,maximum:1000});
});

test('REP-14: an open work reference in the current human message selects the earlier original edit',async t=>{
 const {h}=host(t,{}, {engine:{preps:new Map()}}),{parent,second,chosen}=await listedLocalChoices(h);
 const rec=h.records.get(SID);
 // These are registered local work/version identities as read by the full card.
 const first=rec.pipelines[parent.id];
 first.data.workId='work-earlier';first.data.version=2;
 const later=Object.values(rec.pipelines).find(p=>p.kind==='produce'&&p.id!==parent.id);
 later.data.workId='work-later';later.data.version=1;
 assert.equal(h.records.save(SID,rec),true);
 const pin=(work,version)=>{
  h.human('继续剪辑');
  h.ctx.sessions.get(SESSION).snapshotEvents().at(-1).data.content.push({type:'text',text:'当前作品：'+work+' V'+version});
 };
 const before=renders(h);
 pin('work-earlier',2);
 const selected=await h.call('produce_video',second);
 assert.equal(selected.resume?.pipeline,parent.id,JSON.stringify(selected.error??selected.resume));
 assert.equal(selected.resume.operationId,chosen.operationId);
 const page=await h.call('produce_video',{selectionPage:{operationId:chosen.operationId,offset:0}});
 assert.equal(page.selection?.operationId,chosen.operationId,JSON.stringify(page.error??page.selection));
 const mismatch=await h.call('produce_video',{selectionPage:{operationId:later.data.selectionContext.operationId,offset:0}});
 assert.equal(mismatch.error?.code,'RESUME_CHOICE_UNCLEAR');
 pin('work-earlier',9);
 const unknown=await h.call('produce_video',second);
 assert.equal(unknown.error?.code,'RESUME_CHOICE_UNCLEAR');
 assert.equal(renders(h),before);
});
