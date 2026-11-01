// Author regression: uses the existing R4 cover fixture structure; T5 originals remain unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {mod,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,classicStyle}=await import('../../core/packages/settings/video-settings/src/style.ts');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});

async function coverFixture(t,{fonts=true,orientation='vertical',draft=false}={}){
 const f=readinessFixture(t,{asr:'missing',autoEditor:'missing',pause:'moderate',text:'修改这个视频的封面，封面标题为新标题',fonts});
 const styles={...createDefaultStyles(),editing:classicStyle({kind:'editing'})};styles.editing.pause='moderate';
 styles.covers.douyin.vertical.title.fontId='original-vertical';styles.covers.douyin.horizontal.title.fontId='original-horizontal';
 styles.covers.douyin.vertical.subtitle.enabled=false;styles.covers.douyin.horizontal.subtitle.enabled=false;
 f.world.styles=structuredClone(styles);for(const o of ['vertical','horizontal'])f.world.styles.covers.douyin[o].title.fontId='unrelated-current-default';
 const font=f.pin('cover-font.ttf','inert font fixture'),catalog=['original-vertical','original-horizontal','draft-font'].map(fontId=>({fontId,...font,available:true,family:'fixture',style:'regular',faceIndex:0}));
 f.world.fonts=fonts?catalog:[];
 const task={sessionId:SESSION,taskId:'original-master-task'},workId='original-master-work',version=4,outputRoot=join(f.cwd,'existing-work');
 f.world.task=task;f.world.baseline={status:'execution',revision:mod.settings.sha256(styles)};
 const master=f.pin('existing-work/final.mp4','inert completed master'),source={kind:'video',path:master.path,sha256:master.sha256,frameSeconds:0};
 const snapshot={id:'original-snapshot',ownerKey:mod.settings.sha256(OWNER),sessionId:SESSION,taskId:task.taskId,version,styles,defaultsRevision:mod.settings.sha256(styles),
  targets:[{kind:'editing'},{kind:'subtitle'},{kind:'cover',platform:'douyin',orientation}],outputDirectory:f.cwd};
 snapshot.sha256=mod.settings.sha256(snapshot);
 const input={outputRoot,snapshot,source,content:{title:'原标题',subtitle:'原副标题',transcripts:[{path:join(f.cwd,'absent-transcript.json'),sha256:'a'.repeat(64)}]},editing:styles.editing};
 f.pin('existing-work/host-request.json',JSON.stringify(input));const frozen=f.pin('existing-work/snapshot.json',JSON.stringify(snapshot));
 const artifacts=[{kind:'video',role:'final-video',path:master.path,sha256:master.sha256}];
 const bound={task,cwd:f.cwd,snapshot:{source:structuredClone(source)},reservation:{workId,version,status:'COMPLETED'},artifacts,
  receipt:{session_id:SESSION,task_id:task.taskId,version,output_root:outputRoot,request_sha256:mod.settings.sha256(input),
   snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:'snapshot.json',file_sha256:frozen.sha256},artifacts:[]}};
 const before=structuredClone(bound),reservations=[],repairs=[],captured={accountOwner:OWNER,ownerEpoch:'epoch-1',assertCurrent(){}};
 const engine=new VideoSettingsEngine({root:join(f.cwd,'cover-consumer'),captureOwner:()=>captured,runtime:{},
  session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:task}:undefined,
  capabilities:async()=>({fonts:catalog,samples:[],rendererIdentity:{fixture:'no-native-execution'}}),assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
  requestSha256:mod.settings.sha256,inspectSource:async()=>({durationSeconds:5}),readTaskDisplayInputs:async()=>null,
  ingestExecution:async()=>{},reserveExecution:async request=>{reservations.push(structuredClone(request));throw Object.assign(Error('T5_COVER_RENDER_BOUNDARY'),{code:'T5_COVER_RENDER_BOUNDARY'});},
 });
 const refs=draft?[{draftId:'original-cover-draft',version:1}]:undefined;
 if(draft)await engine.store.update(mod.settings.sha256(OWNER),()=>{},state=>{
  state.drafts['original-cover-draft']={draftId:'original-cover-draft',version:1,baseRevision:mod.settings.sha256(styles),target:{kind:'cover',platform:'douyin',orientation},
   scope:'task',task,style:{...structuredClone(styles.covers.douyin[orientation]),title:{...styles.covers.douyin[orientation].title,fontId:'draft-font'}},preview:null,dirty:true,updatedAt:1};
  state.draftGrants[SESSION]=['original-cover-draft'];
 });
 const execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async input=>{
  if(input.name==='video_settings'&&input.arguments.request.draftId)return ok(await engine.call(input.arguments.request,{sessionId:SESSION}));
  if(input.name==='video_cards'&&input.arguments.request.action==='detail')return ok({ok:true,work:{workId,selectedVersion:version,sourceSessionId:SESSION,snapshot:{task,styles:structuredClone(styles),targets:structuredClone(snapshot.targets)}}});
  if(input.name==='video_cards'&&input.arguments.request.action==='list')return ok({ok:true,items:[{workId,taskId:task.taskId,sourceSessionId:SESSION,latestVersion:version}]});
  if(input.name==='video_cards'&&input.arguments.request.action==='repair'){
   const request=input.arguments.request;repairs.push(structuredClone(request));
   try{return ok(await engine.repairWork(request,bound,{sessionId:SESSION},{async assertCurrent(){}}));}
   catch(error){return {isError:true,error:{info:{code:error.code}},content:[{type:'text',text:error.stack}]};}
  }
  return execute(input);
 };
 t.after(()=>engine.close());return {...f,bound,before,reservations,repairs,task,workId,version,source,refs,engine,styles};
}


for(const orientation of ['vertical','horizontal'])test('R5-02 actual Host and repairWork use original '+orientation+' font/target, not current defaults',async t=>{
 const f=await coverFixture(t,{orientation});const result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0});
 assert.equal(f.repairs.length,1,JSON.stringify(result));assert.equal(f.reservations.length,1,JSON.stringify(result));
 const saved=f.reservations[0].snapshot;
 assert.deepEqual(saved.targets,[{kind:'cover',platform:'douyin',orientation}]);
 assert.deepEqual(saved.fonts.map(x=>x.fontId),['original-'+orientation]);
 assert.ok(f.observed.some(x=>JSON.stringify(x.requirements.fontIds)===JSON.stringify(['original-'+orientation])));
 assert.equal(saved.editing,null);assert.deepEqual(f.bound,f.before);assert.equal(f.world.lastRender,undefined);
});
test('R5-02 explicit cover target uses that original style',async t=>{
 const f=await coverFixture(t,{orientation:'horizontal'});const result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0,covers:[{platform:'douyin',orientation:'vertical'}]});
 assert.equal(f.reservations.length,1,JSON.stringify(result));assert.deepEqual(f.reservations[0].snapshot.fonts.map(x=>x.fontId),['original-vertical']);
 assert.ok(f.observed.some(x=>JSON.stringify(x.requirements.fontIds)===JSON.stringify(['original-vertical'])));
});
test('R5-02 granted exact task cover draft changes the required font',async t=>{
 const f=await coverFixture(t,{draft:true});const result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0,covers:[{platform:'douyin',orientation:'vertical'}],coverDraftRefs:f.refs});
 assert.equal(f.reservations.length,1,JSON.stringify(result));assert.deepEqual(f.reservations[0].snapshot.fonts.map(x=>x.fontId),['draft-font']);
 assert.ok(f.observed.some(x=>JSON.stringify(x.requirements.fontIds)===JSON.stringify(['draft-font'])));
});
test('R5-02 missing actual original font still blocks before repair',async t=>{
 const f=await coverFixture(t,{fonts:false});await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0});
 assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);
 assert.ok(f.observed.some(x=>JSON.stringify(x.requirements.fontIds)===JSON.stringify(['original-vertical'])));
});
for(const reason of ['version','grant','task','target'])test('R5-02 wrong cover draft '+reason+' cannot reach repair',async t=>{
 const f=await coverFixture(t,{draft:true});
 await f.engine.store.update(mod.settings.sha256(OWNER),()=>{},state=>{
  const d=state.drafts[f.refs[0].draftId];if(reason==='version')d.version++;if(reason==='grant')state.draftGrants[SESSION]=[];
  if(reason==='task')d.task={...f.task,taskId:'other-task'};if(reason==='target')d.target.orientation='horizontal';
 });
 await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0,covers:[{platform:'douyin',orientation:'vertical'}],coverDraftRefs:f.refs});assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);
});

const {platform}=await import('./one-sentence-prd-t6-r1-modules.mjs');
const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
const {chatCancellationScope}=await platform('chat-cancellation.js');
const fence=String.fromCharCode(96).repeat(3),withdraw='请不要把这个视频发布到抖音';
for(const mark of [fence,'~~~'])for(const closed of [false,true])test('R5-01 multiline code is data through mounted publisher '+mark+' '+closed,async t=>{
 const text=mark+'text\n'+withdraw+'\n'+(closed?mark:'');
 assert.equal(chatCancellationScope(text),null);
 const f=publishFixture(t,'把这个视频剪好，并发布到抖音和快手',{platforms:['douyin','kuaishou'],onUpload:async({input,host})=>{if(input.platform==='douyin')host.human(text);}});
 const shown=await f.direct();assert.equal(shown.status,'CONFIRMATION_REQUIRED');
    assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);f.host.human('确认发布');
    await f.direct({confirmationId:shown.confirmationId});assert.deepEqual(f.counts.submit.map(x=>x.platform),['douyin','kuaishou']);
});
for(const text of [fence+'\n'+withdraw+'\n'+fence+'\n'+withdraw,withdraw+'\n~~~\n只是代码',
 '> '+withdraw+'\n'+withdraw,'<attachment>'+withdraw+'</attachment>\n'+withdraw])test('R5-01 real withdrawal outside data still scopes platform '+JSON.stringify(text),()=>{
 assert.deepEqual(chatCancellationScope(text),{platforms:['douyin']});
});

test('R5-02 required draft font remains a pre-repair gate',async t=>{
 const f=await coverFixture(t,{draft:true});f.world.fonts=f.world.fonts.filter(font=>font.fontId!=='draft-font');
 const result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0,covers:[{platform:'douyin',orientation:'vertical'}],coverDraftRefs:f.refs});
 assert.equal(result.error.code,'FONT_UNAVAILABLE');assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);
});
for(const changed of ['workId','selectedVersion','task'])test('R5-02 another original '+changed+' cannot supply repair settings',async t=>{
 const f=await coverFixture(t);const execute=f.host.ctx.tools.execute;
 f.host.ctx.tools.execute=async input=>{const result=await execute(input);
  if(input.name==='video_cards'&&input.arguments.request.action==='detail'){
   const value=structuredClone(result.value);if(changed==='task')value.work.snapshot.task.taskId='another-task';
   else value.work[changed]=changed==='workId'?'another-work':99;return ok(value);
  }return result;};
 const result=await f.host.produce({coverOnly:true,title:'新标题',coverFrameSeconds:0});
 assert.equal(result.error.code,'COVER_BASE_REQUIRED');assert.equal(f.repairs.length,0);assert.equal(f.reservations.length,0);
});
