import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkDialoguePlan} from '../../packages/settings/video-settings/src/selection-plan-contract.js';

test('all evidenced context corrections apply in one pre-render review',()=>{
 const words=Array.from({length:216},(_,wordIndex)=>({wordIndex,text:'字',startSeconds:wordIndex,endSeconds:wordIndex+1}));
 const corrections=Array.from({length:15},(_,wordIndex)=>({wordIndex,originalText:'字',text:'好',evidence:{kind:'CONTEXT_ONLY',context:'COMMON_WORD',note:'上下文明确的普通词校正'}}));
 const dialogue={task:{sessionId:'session',taskId:'task'},operationId:'operation',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64),
  coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',coverage:'all-words',contextProposalCount:corrections.length,
  corrections,sentences:[{firstWordIndex:0,lastWordIndex:215}]};
 const replacements=checkDialoguePlan(dialogue,{task:{sessionId:'session',taskId:'task'},operationId:'operation',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64)},words,[{startSeconds:0,endSeconds:216}]);
 assert.equal(replacements.length,corrections.length);
 assert.deepEqual(replacements,corrections.map(({wordIndex,text})=>({wordIndex,text})));
 const ranges=[{startSeconds:0,endSeconds:216}],wav={sha256:dialogue.wavSha256},content={transcripts:[],wav};
 const transcriptSha256=createHash('sha256').update(JSON.stringify({transcriptRefs:[],wav})).digest('hex');
 const plan={attemptId:'attempt',transcriptSha256,ranges,reason:'保留完整口播',dialogue};
 const request={mode:'final',snapshot:{dialoguePlan:plan,...dialogue.task,operationId:dialogue.operationId},source:{sha256:dialogue.sourceSha256},
  content,editing:{selection:{mode:'keep-words',ranges}},subtitleRevision:{replacements}};
 const physical=words.map(w=>({word:w.text,start:w.startSeconds,end:w.endSeconds}));
 const checked=spawnSync('python3',['-B','-c',[
  'import json, sys',
  'from dialogue_plan import validate_dialogue_plan',
  'request, words = json.load(sys.stdin)',
  'validate_dialogue_plan(request, words)',
 ].join('\n')],{cwd:fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url)),input:JSON.stringify([request,physical]),encoding:'utf8'});
 assert.equal(checked.status,0,checked.stderr);
});

test('complete timed transcript is delivered once per turn and an explicitly lost page can be recovered',async t=>{
 const {loadHost,createWorld,createHost}=await import('./helpers/pipeline-fake-host.mjs');
 const {rmSync}=await import('node:fs');
 const w=createWorld(),h=createHost(await loadHost(fileURLToPath(new URL('../../',import.meta.url))),w);
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const words=Array.from({length:316},(_,wordIndex)=>({wordIndex,text:'字',startSeconds:wordIndex/3,endSeconds:(wordIndex+1)/3}));
 const execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  const batch=await execute(input),result=batch.results?.[0]?.result??batch,s=result.value?.selection;
  if(s){
   Object.assign(s,{words:words.slice(s.offset),totalWords:words.length,nextOffset:null});
   result.content=[{type:'text',text:JSON.stringify(result.value)}];
  }
  return batch;
 };
 const call=args=>h.call('produce_video',args);
 const first=await call({source:'/materials/a.mp4',title:'fixture',selectionGoal:'按内容选段'});
 assert.equal(first.selection.words.length,316);assert.equal(first.nextAction,'select_ranges');
 const {operationId,attemptId}=first.selection;
 const reads=()=>h.hostCalls('video_settings').filter(c=>c.args.request.action==='readPreparation').length;
 const before=reads();
 for(const [offset,pin] of [[280,{}],[0,{attemptId}],[36,{}],[72,{}]]){
  const repeat=await call({selectionPage:{offset,operationId,...pin}});
  assert.equal(repeat.action,'selectionAlreadyDelivered');
  assert.equal(repeat.totalWords,316);assert.equal(repeat.nextOffset,null);assert.equal(repeat.nextAction,'select_ranges');
  assert.equal(repeat.selection?.words,undefined);
 }
 assert.equal(reads(),before);assert.match(first.message,/316\s*\/\s*316/);
 const recovered=await call({selectionPage:{operationId,offset:280,reread:true}});
 assert.deepEqual(recovered.selection.words,words.slice(280));assert.equal(reads(),before+1);
 const mixed=await call({selectionPlan:{operationId,dialogue:{contextProposalCount:0,corrections:Array.from({length:111},(_,wordIndex)=>({
  wordIndex,originalText:'字',text:'词',evidence:{kind:'CONTEXT_ONLY',context:'COMMON_WORD',note:'原文明确'}}))}},platforms:['kuaishou']});
 assert.equal(mixed.error.code,'INVALID_REQUEST');assert.match(mixed.error.hint,/111/);
 const schema=h.ctx.tools.get('produce_video').parameters.properties;
 assert.match(schema.platforms.description,/首次制作调用/);
 assert.equal(schema.selectionPage.properties.reread.type,'boolean');
 assert.match(schema.selectionPlan.properties.dialogue.properties.contextProposalCount.description,/可省略/);
 assert.equal(w.published??0,0);
});

test('jumping to the last transcript page still points the editor to the first missing page',async t=>{
 const {loadHost,createWorld,createHost}=await import('./helpers/pipeline-fake-host.mjs');
 const {rmSync}=await import('node:fs');
 const w=createWorld({pages:3}),h=createHost(await loadHost(fileURLToPath(new URL('../../',import.meta.url))),w);
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const call=args=>h.call('produce_video',args);
 const first=await call({source:'/materials/a.mp4',title:'fixture',selectionGoal:'按完整语句选段'});
 const {operationId}=first.selection,read=offset=>call({selectionPage:{operationId,offset}});
 assert.equal(first.nextOffset,1);
 const gap=await read(2);assert.equal(gap.selection.nextOffset,null);assert.equal(gap.nextAction,'read_next_page');assert.equal(gap.nextOffset,1);
 assert.equal((await read(1)).nextOffset,2);
 const done=await read(2);assert.equal(done.nextOffset,null);assert.equal(done.nextAction,'select_ranges');
});

test('transcript page is bound to the requested and still-current preparation',async t=>{
 const {loadHost,createWorld,createHost,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const {rmSync}=await import('node:fs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
 for(const multi of [false,true])for(const variant of ['request','result attempt','result operation','result digest','rebound']){
  await t.test((multi?'multi':'single')+' '+variant,async t=>{
   const w=createWorld({pages:2,...(multi?{engine:{},folders:{'/materials/clips':['A.mp4','B.mp4']}}:{})});
   const h=createHost(mod,w,{text:multi?'按大陈人设剪辑 clips 文件夹':'剪辑视频'});
   t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
   const call=args=>h.call('produce_video',args);
   const first=await call(multi?{sourceFolder:'clips',roles:['大陈']}:{source:'/materials/a.mp4',title:'fixture',selectionGoal:'按完整语句选段'});
   assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
   const pipeline=h.records.get(SID).pipelines[first.pipeline],clip=pipeline.data.multiSource?.clips[0];
   const current=()=>multi?clip.selection:pipeline.data.selectionContext,paging=()=>multi?clip.paging:pipeline.data.selectionPaging;
   const stored=structuredClone(current()),before=structuredClone(paging());
   let reads=0;
   const execute=h.ctx.tools.execute;
   h.ctx.tools.execute=async input=>{
    const batch=await execute(input),result=batch.results?.[0]?.result??batch;
    if(result.value?.selection&&result.value.action==='readPreparation'){
     reads++;const sel=result.value.selection;
     if(variant==='result attempt')sel.attemptId='other-attempt';
     if(variant==='result operation')sel.operationId='other-operation';
     if(variant==='result digest')sel.transcriptSha256='9'.repeat(64);
     if(variant==='rebound')current().attemptId='replacement-attempt';
     result.content=[{type:'text',text:JSON.stringify(result.value)}];
    }
    return batch;
   };
   const result=await call({selectionPage:{operationId:stored.operationId,attemptId:variant==='request'?'foreign':stored.attemptId,offset:1}});
   assert.equal(result.error?.code,'SELECTION_PREPARATION_CHANGED',JSON.stringify(result));
   assert.equal(result.selection,undefined);assert.deepEqual(paging(),before);
   assert.deepEqual(current(),variant==='rebound'?{...stored,attemptId:'replacement-attempt'}:stored);
   assert.equal(reads,variant==='request'?0:1);
  });
 }
});
