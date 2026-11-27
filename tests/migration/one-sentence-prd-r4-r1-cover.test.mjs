// stage2-r74 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-r4-r1-cover.test.mjs, sha256 b2e1b73b…).
// The only changes are the 2 core/packages→packages locations: the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are otherwise byte-identical to the R71 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {mod,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,classicStyle}=await import('../../packages/settings/video-settings/src/style.ts');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});

async function coverFixture(t,{fonts=true}={}){
 const f=readinessFixture(t,{asr:'missing',autoEditor:'missing',pause:'moderate',text:'修改这个视频的封面，封面标题为新标题',fonts});
 const styles={...createDefaultStyles(),editing:classicStyle({kind:'editing'})};styles.editing.pause='moderate';f.world.styles=styles;
 const font=f.pin('cover-font.ttf','inert font fixture'),catalog=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({fontId,...font,available:true,family:'fixture',style:'regular',faceIndex:0}));
 f.world.fonts=fonts?catalog:[];
 const task={sessionId:SESSION,taskId:'original-master-task'},workId='original-master-work',version=4,outputRoot=join(f.cwd,'existing-work');
 f.world.task=task;f.world.baseline={status:'execution',revision:mod.settings.sha256(styles)};
 const master=f.pin('existing-work/final.mp4','inert completed master'),source={kind:'video',path:master.path,sha256:master.sha256,frameSeconds:0};
 const snapshot={id:'original-snapshot',ownerKey:mod.settings.sha256(OWNER),sessionId:SESSION,taskId:task.taskId,version,styles,defaultsRevision:mod.settings.sha256(styles),
  targets:[{kind:'editing'},{kind:'subtitle'},{kind:'cover',platform:'douyin',orientation:'vertical'}],outputDirectory:f.cwd};
 snapshot.sha256=mod.settings.sha256(snapshot);
 const input={outputRoot,snapshot,source,content:{title:'原标题',subtitle:'原副标题',transcripts:[{path:join(f.cwd,'absent-transcript.json'),sha256:'a'.repeat(64)}]},editing:styles.editing};
 f.pin('existing-work/host-request.json',JSON.stringify(input));const frozen=f.pin('existing-work/snapshot.json',JSON.stringify(snapshot));
 const artifacts=[{kind:'video',role:'final-video',path:master.path,sha256:master.sha256}];
 const clean=f.pin('existing-work/clean-master.mp4','inert bound clean master');
 const cleanArtifact={kind:'master',role:'edited-master',path:'clean-master.mp4',sha256:clean.sha256};
 const bound={task,cwd:f.cwd,snapshot:{source:structuredClone(source)},reservation:{workId,version,status:'COMPLETED'},artifacts:[...artifacts,{...cleanArtifact,path:clean.path}],
  receipt:{session_id:SESSION,task_id:task.taskId,version,output_root:outputRoot,request_sha256:mod.settings.sha256(input),
   snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:'snapshot.json',file_sha256:frozen.sha256},artifacts:[cleanArtifact]}};
 const before=structuredClone(bound),reservations=[],repairs=[],captured={accountOwner:OWNER,ownerEpoch:'epoch-1',assertCurrent(){}};
 const engine=new VideoSettingsEngine({root:join(f.cwd,'cover-consumer'),captureOwner:()=>captured,runtime:{},
  session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:task}:undefined,
  capabilities:async()=>({fonts:catalog,samples:[],rendererIdentity:{fixture:'no-native-execution'}}),assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
  requestSha256:mod.settings.sha256,inspectSource:async()=>({durationSeconds:5}),readTaskDisplayInputs:async()=>null,
  ingestExecution:async()=>{},reserveExecution:async request=>{reservations.push(structuredClone(request));throw Object.assign(Error('T5_COVER_RENDER_BOUNDARY'),{code:'T5_COVER_RENDER_BOUNDARY'});},
 });
 const execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async input=>{
  const batch=result=>({results:[{callId:input.calls[0].id,result}],additionalContexts:[],concluded:false});
  if(input.name==='video_cards'&&input.arguments.request.action==='list')return batch(ok({ok:true,items:[{workId,taskId:task.taskId,sourceSessionId:SESSION,latestVersion:version}]}));
  if(input.name==='video_cards'&&input.arguments.request.action==='repair'){
   const request=input.arguments.request;repairs.push(structuredClone(request));
   try{return batch(ok(await engine.repairWork(request,bound,{sessionId:SESSION},{async assertCurrent(){}})));}
   catch(error){return batch({isError:true,error:{info:{code:error.code}},content:[{type:'text',text:error.stack}]});}
  }
  return execute(input);
 };
 t.after(()=>engine.close());return {...f,bound,before,reservations,repairs,task,workId,version,source};
}

test('R4-04 existing master passes missing ASR/AutoEditor and real repair consumes editing:null',async t=>{
 const f=await coverFixture(t),result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0,covers:[{platform:'douyin',orientation:'vertical'}]});
 assert.equal(f.repairs.length,1,JSON.stringify(result));assert.equal(f.reservations.length,1,JSON.stringify(result));
 const actual=f.reservations[0];assert.deepEqual(actual.task,f.task);assert.equal(actual.baseVersion,f.version);
 assert.equal(actual.identities.workActionRequest.workId,f.workId);assert.equal(actual.identities.workActionRequest.version,f.version);
 assert.equal(actual.snapshot.editing,null);assert.equal(actual.snapshot.styles.editing,undefined);assert.equal(actual.snapshot.asr,undefined);
 assert.deepEqual(actual.snapshot.source,f.source);assert.equal(actual.snapshot.content.title,'新标题');assert.equal(actual.snapshot.content.transcripts,undefined);
 assert.deepEqual(f.bound,f.before);assert.equal(f.world.lastRender,undefined);
 assert.ok(f.observed.some(x=>x.requirements?.fontIds.length>0&&x.requirements.asr===false&&x.requirements.autoEditor===false));
});
test('R4-04 existing master retains font gate before repair',async t=>{
 const f=await coverFixture(t,{fonts:false});await f.host.produce({coverOnly:true,title:'新标题',covers:[{platform:'douyin',orientation:'vertical'}]});
 assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);assert.ok(f.observed.some(x=>x.requirements?.fontIds.length>0));
});
for(const args of [{source:'/materials/new.mp4',coverOnly:true,title:'新封面'},{source:'/materials/new.mp4',subtitleOnly:true,title:'字幕修改'}])
test('R4-04 new material keeps required dependencies: '+(args.coverOnly?'coverOnly':'subtitleOnly'),async t=>{
 const f=readinessFixture(t,{asr:'missing',autoEditor:'missing',pause:'moderate',text:'剪辑这个视频'}),result=await f.host.produce(args);
 assert.ok(f.observed.some(x=>x.requirements?.asr&&x.requirements.autoEditor),JSON.stringify(result));
 assert.equal(f.world.lastRender,undefined);assert.equal(f.world.executed??0,0);
});
