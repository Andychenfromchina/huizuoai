// stage2-r74 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-r5-r1-cover-fixture.mjs, sha256 32b3e75a…).
// The only changes are the 2 core/packages→packages locations: the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are otherwise byte-identical to the R71 test.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mod,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,classicStyle}=await import('../../packages/settings/video-settings/src/style.ts');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
const target=orientation=>({kind:'cover',platform:'douyin',orientation});

export async function coverFixture(t,{orientation='vertical',available=['original-A','original-H','draft-C']}={}){
 const f=readinessFixture(t,{asr:'missing',autoEditor:'missing',pause:'moderate',text:'修改这个视频的封面，封面标题为新标题'});
 const styles={...createDefaultStyles(),editing:classicStyle({kind:'editing'})};styles.editing.pause='moderate';
 for(const [side,id] of [['vertical','original-A'],['horizontal','original-H']]){
  styles.covers.douyin[side].title.fontId=id;styles.covers.douyin[side].subtitle.enabled=false;
 }
 // Host defaults deliberately differ from the retained work. Both consumers
 // get the same physical catalog, never a mocked list of required fonts.
 f.world.styles=structuredClone(styles);
 for(const side of ['vertical','horizontal'])f.world.styles.covers.douyin[side].title.fontId='current-B';
 const font=f.pin('font.fixture','inert font bytes, no native rendering');
 const catalog=available.map(fontId=>({fontId,...font,available:true,family:'fixture',style:'regular',faceIndex:0}));f.world.fonts=catalog;
 const task={sessionId:SESSION,taskId:'original-master-task'},workId='original-master-work',version=4,outputRoot=join(f.cwd,'existing-work');
 f.world.task=task;f.world.baseline={status:'execution',revision:mod.settings.sha256(f.world.styles)};
 const master=f.pin('existing-work/final.mp4','inert completed master'),source={kind:'video',path:master.path,sha256:master.sha256,frameSeconds:0};
 const snapshot={id:'original-snapshot',ownerKey:mod.settings.sha256(OWNER),sessionId:SESSION,taskId:task.taskId,version,styles,
  defaultsRevision:mod.settings.sha256(styles),targets:[{kind:'editing'},{kind:'subtitle'},target(orientation)],outputDirectory:f.cwd};snapshot.sha256=mod.settings.sha256(snapshot);
 const input={outputRoot,snapshot,source,content:{title:'原标题',subtitle:'原副标题'},editing:styles.editing};
 f.pin('existing-work/host-request.json',JSON.stringify(input));const frozen=f.pin('existing-work/snapshot.json',JSON.stringify(snapshot));
 const clean=f.pin('existing-work/clean-master.mp4','inert bound clean master');
 const cleanArtifact={kind:'master',role:'edited-master',path:'clean-master.mp4',sha256:clean.sha256};
 const bound={task,cwd:f.cwd,snapshot:{source:structuredClone(source)},reservation:{workId,version,status:'COMPLETED'},
  artifacts:[{kind:'video',role:'final-video',path:master.path,sha256:master.sha256},{...cleanArtifact,path:clean.path}],
  receipt:{session_id:SESSION,task_id:task.taskId,version,output_root:outputRoot,request_sha256:mod.settings.sha256(input),
   snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:'snapshot.json',file_sha256:frozen.sha256},artifacts:[cleanArtifact]}};
 const before=structuredClone(bound),reservations=[],repairs=[],captured={accountOwner:OWNER,ownerEpoch:'epoch-1',assertCurrent(){}};
 const workBindings={root:join(f.cwd,'original-card-store'),captureOwner:()=>captured,
  session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:task}:undefined};
 const store=new VideoWorkStore(join(workBindings.root,'video-works'));
 await store.update(digest(OWNER),()=>{},state=>{state.works[workId]={workId,displayId:'original-card',task,cwd:f.cwd,
  grants:{[SESSION]:{enabled:true,revision:1}},versions:[{version,kind:'make',status:'COMPLETED',operationId:'original-render',
   requestDigest:mod.settings.sha256(input),reservationId:'original-reservation',artifacts:[],
   snapshot:{task,styles:structuredClone(snapshot.styles),targets:structuredClone(snapshot.targets)},receipt:bound.receipt}]};});
 const works=createVideoWorks({getBindings:()=>workBindings,workspaceRoot:f.cwd});t.after(()=>works.close());
 const engine=new VideoSettingsEngine({root:join(f.cwd,'cover-consumer'),captureOwner:()=>captured,runtime:{},
  session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:task}:undefined,
  capabilities:async()=>({fonts:catalog,samples:[],rendererIdentity:{fixture:'no-native-execution'}}),assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
  taskHistory:async()=>({exists:true,frozen:{version,styles,revision:mod.settings.sha256(styles)}}),
  requestSha256:mod.settings.sha256,inspectSource:async()=>({durationSeconds:5}),readTaskDisplayInputs:async()=>null,
  ingestExecution:async()=>{},reserveExecution:async request=>{reservations.push(structuredClone(request));throw Object.assign(Error('T5_COVER_RENDER_BOUNDARY'),{code:'T5_COVER_RENDER_BOUNDARY'});},
 });
 const execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async batch=>{
  if(batch.calls.length!==1)return execute(batch);
  const [call]=batch.calls;
  const input={name:call.name,arguments:JSON.parse(call.arguments)};
  const settle=result=>({results:[{callId:call.id,result}],additionalContexts:[],concluded:false});
  if(input.name==='video_cards'&&input.arguments.request.action==='list')return settle(ok({ok:true,items:[{workId,taskId:task.taskId,sourceSessionId:SESSION,latestVersion:version}]}));
  if(input.name==='video_cards'&&input.arguments.request.action==='detail')
   return settle(ok(await works.call(input.arguments.request,{sessionId:SESSION})));
  if(input.name==='video_settings'&&input.arguments.request.action==='read'&&input.arguments.request.draftId)
   return settle(ok(await engine.call(input.arguments.request,{sessionId:SESSION})));
  if(input.name==='video_cards'&&input.arguments.request.action==='repair'){
   const request=input.arguments.request;repairs.push(structuredClone(request));
   try{return settle(ok(await engine.repairWork(request,bound,{sessionId:SESSION},{async assertCurrent(){}})));}
   catch(error){return settle({isError:true,error:{info:{code:error.code}},content:[{type:'text',text:error.stack}]});}
  }
  return execute(batch);
 };
 const draft=async({side=orientation,scope='task'}={})=>{
  const opened=await engine.call({action:'openDraft',ownerEpoch:'epoch-1',target:target(side),scope,
   ...(scope==='task'?{task}:{})},{sessionId:SESSION});
  assert.equal(opened.ok,true,JSON.stringify(opened));
  if(scope==='defaults')return {draftId:opened.draft.draftId,version:opened.draft.version};
  const changed=await engine.call({action:'patchDraft',ownerEpoch:'epoch-1',ref:{draftId:opened.draft.draftId,version:opened.draft.version},
   patch:{title:{fontId:'draft-C'}}},{sessionId:SESSION});assert.equal(changed.ok,true,JSON.stringify(changed));
  return {draftId:changed.draft.draftId,version:changed.draft.version};
 };
 t.after(()=>engine.close());return {...f,bound,before,reservations,repairs,task,workId,version,source,engine,draft,target};
}
