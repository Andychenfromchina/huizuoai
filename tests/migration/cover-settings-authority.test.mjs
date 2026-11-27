import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// Reuse the existing same-source loader and native card consumer fixture.
import {cardScopeFixture} from './generation-cover-input.test.mjs';
const {registerHooks}=await import('node:module');
registerHooks({resolve(specifier,context,next){
 if(specifier==='../../../../../core/packages/settings/video-settings/src/selection-plan-contract.js'&&['work-store.js','work-service.js','visual-preparation-recovery.js'].some(file=>context.parentURL?.endsWith('/dsh-delivery-results/lib/'+file)))
  return {url:new URL('../../packages/settings/video-settings/src/selection-plan-contract.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const {fixture:workFixture}=await import('./r71-generation-card-recovery.test.mjs');
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/src/engine.ts');
const {styleSha256}=await import('../../packages/settings/video-settings/src/style.ts');
const source=await readFile(new URL('../../packages/settings/video-settings/src/index.ts',import.meta.url),'utf8');
const start=source.indexOf('        execute: async (args, exec) => {'),end=source.indexOf('\n        },',start);
const {stripTypeScriptTypes}=await import('node:module');
const body=source.slice(start+'        execute: async (args, exec) => {'.length,end);
const nativeExecute=new Function(stripTypeScriptTypes('async function native(args,exec,name,safeError,RequestValidationError){'+body+'}')+';return native')();
async function fixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'cover-settings-authority-'))),owner={memberId:'member',accountId:'account'},task={sessionId:'session',taskId:'task'};
 const captured={accountOwner:owner,ownerEpoch:'epoch',assertCurrent(){}};
 const engine=new VideoSettingsEngine({root,captureOwner:()=>captured,session:id=>({id,cwd:root,accountOwner:owner,currentTask:task}),
  taskHistory:async()=>({exists:false}),capabilities:async()=>({fonts:[],samples:[]})});
 t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});
 const {safeError,RequestValidationError}=await import('../../packages/settings/video-settings/src/validation.ts');
 const dispatch=(request,name='video_settings',receiver={engine})=>nativeExecute.call(receiver,{request},{agent:{session:{id:'session'}},callId:'native-call',signal:new AbortController().signal},name,safeError,RequestValidationError);
 return {engine,task,dispatch,ownerKey:styleSha256(owner)};
}
for(const action of ['patchDraft','resetDraft','copyStyle','saveDefault','applyTask'])test('cover model authority rejects '+action+' while UI remains usable',async t=>{
 const f=await fixture(t),target={kind:'cover',platform:'douyin',orientation:'vertical'};
 const opened=await f.dispatch({action:'openDraft',ownerEpoch:'epoch',target,scope:action==='applyTask'?'task':'defaults',...(action==='applyTask'?{task:f.task}:{})});
 assert.equal(opened.ok,true,JSON.stringify(opened));
 const patched=await f.engine.call({action:'patchDraft',ownerEpoch:'epoch',ref:{draftId:opened.draft.draftId,version:opened.draft.version},patch:{title:{y:.61,fontSizePx:131}}});
 assert.equal(patched.ok,true,JSON.stringify(patched));const draft=patched.draft,ref={draftId:draft.draftId,version:draft.version};
 const request={action,ownerEpoch:'epoch',ref,...(action==='patchDraft'?{patch:{title:{y:.24,stroke:{widthPx:3}}}}:{}),...(action==='copyStyle'?{targets:[{...target,orientation:'horizontal'}]}:{}),...(action==='saveDefault'?{expectedRevision:draft.baseRevision}:{}),...(action==='applyTask'?{task:f.task}:{})};
 const before=await f.engine.store.read(f.ownerKey,()=>{}),denied=await f.dispatch(request);
 assert.equal(denied.ok,false,'native model action must reject');assert.equal(denied.error.code,'COVER_SETTINGS_UI_REQUIRED');
 assert.deepEqual(await f.engine.store.read(f.ownerKey,()=>{}),before,'rejected model request must not write');
 const allowed=await f.engine.call(request);assert.equal(allowed.ok,true,JSON.stringify(allowed));
});
test('cover model authority keeps native subtitle draft edits and saves',async t=>{
 const f=await fixture(t),opened=await f.dispatch({action:'openDraft',ownerEpoch:'epoch',target:{kind:'subtitle'},scope:'defaults'});
 assert.equal(opened.ok,true);const patched=await f.dispatch({action:'patchDraft',ownerEpoch:'epoch',ref:{draftId:opened.draft.draftId,version:opened.draft.version},patch:{fontSizePx:47}});
 assert.equal(patched.ok,true,JSON.stringify(patched));const saved=await f.dispatch({action:'saveDefault',ownerEpoch:'epoch',ref:{draftId:patched.draft.draftId,version:patched.draft.version},expectedRevision:patched.draft.baseRevision});
 assert.equal(saved.ok,true,JSON.stringify(saved));assert.equal(saved.styles.subtitle.fontSizePx,47);
});
test('cover model authority native video_cards preserves its caller tool provenance',async t=>{
 const f=await fixture(t),request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'same-operation'};let seen;
 await f.dispatch(request,'video_cards',{engine:f.engine,async workCall(_request,caller){seen=caller;return {ok:true,action:'repair'};}});
 assert.equal(seen.sessionId,'session');assert.deepEqual(seen.tool,{name:'video_cards',args:{request}});
});
for(const mode of ['unchanged','changed','none','ui-changed'])test('cover model authority repair preserves saved style with '+mode+' refs',async t=>{
 const f=await cardScopeFixture(t),{getStyle,createDefaultStyles}=await import('../../packages/settings/video-settings/src/style.ts');
 const target={kind:'cover',platform:'wechat_channels',orientation:'vertical'};
 const finalPath=join(f.bound.receipt.output_root,'subtitled-final.mp4'),finalBytes=Buffer.from('separate subtitle-only output bytes');
 await f.f.fs.writeFile(finalPath,finalBytes);
 f.bound.artifacts.push({kind:'video',path:finalPath,sha256:f.f.hash(finalBytes)});
 f.state.works.work.versions[0].artifacts=f.bound.artifacts;
 const style=getStyle(createDefaultStyles(),target);if(mode.includes('changed')&&mode!=='unchanged')style.title.y=.68;
 const draft={draftId:'cover-task-draft',version:2,target,style,scope:'task',task:structuredClone(f.bound.task)};
 f.engineState.drafts[draft.draftId]=draft;f.engineState.draftGrants={[f.bound.task.sessionId]:[draft.draftId]};
 Object.assign(f.request,{coverRevision:{title:'当前素材',subtitle:'封面副标题',frameSeconds:0},targets:[target],...(mode==='none'?{}:{draftRefs:[{draftId:draft.draftId,version:draft.version}]})});
 const before=structuredClone({draft,source:f.bound.snapshot.source,base:f.state.works.work.versions[0]});
 const caller=mode==='ui-changed'?undefined:{sessionId:f.bound.task.sessionId,tool:{name:'video_cards',args:{request:f.request}}};
 const run=()=>f.services.videoWorks.call(f.request,caller,f.f.signal.signal);
 await assert.rejects(run(),{code:mode==='changed'?'COVER_SETTINGS_UI_REQUIRED':'CONTROLLED_BEFORE_MEDIA'});
 assert.equal(f.stats().allocations,mode==='changed'?0:1);
 assert.deepEqual({draft,source:f.bound.snapshot.source,base:f.state.works.work.versions[0]},before);
});
async function publicationFixture(t){
 const f=await fixture(t),fs=await import('node:fs/promises'),{createHash}=await import('node:crypto'),{canonicalJson}=await import('../../packages/settings/video-settings/src/style.ts');
 const hash=b=>createHash('sha256').update(b).digest('hex'),root=f.engine.bindings.root,run=join(root,'new-cover'),old=join(root,'old-video');
 await fs.mkdir(run);await fs.mkdir(old);const path=join(old,'final.mp4');await fs.writeFile(path,'already produced fixture bytes');
 const video={path,sha256:hash(await fs.readFile(path))},target={kind:'cover',platform:'douyin',orientation:'vertical'};
 const id=f.engine.identity(),reservation={workId:'work',displayId:'display',version:2,operationId:'cover-op',reservationId:'reservation'};
 const snapshot={id:'snapshot',sha256:'a'.repeat(64),ownerKey:id.ownerKey,sessionId:f.task.sessionId,taskId:f.task.taskId,workId:'work',version:2,operationId:reservation.operationId,reservationId:reservation.reservationId,targets:[target]};
 const input={mode:'final',snapshot,outputRoot:run,source:{kind:'video',...video},content:{title:'新封面'}};
 await fs.writeFile(join(run,'snapshot.json'),canonicalJson(snapshot));
 const artifacts=[{kind:'cover',role:'portrait_3_4',platform:'douyin',orientation:'vertical',path:'cover.png',sha256:'c'.repeat(64)}];
 // Artifact verification is the already-covered renderer boundary, not a fabricated full render.
 f.engine.verifyResult=async()=>structuredClone(artifacts);f.engine.bindings.requestSha256=()=> 'b'.repeat(64);
 const request={action:'render',task:f.task,targets:[target],redoOfVersion:1},result={measurements:{},warnings:[],evidence:{sha256:'d'.repeat(64)},requestFileSha256:'b'.repeat(64)};
 let checks=0;const trusted={publicationVideo:{...video,workId:'work',version:1},async assertCurrent(){checks++;}};
 const generate=()=>f.engine.publicationReceipt(request,reservation,input,result,'request-digest',undefined,id,undefined,undefined,trusted);
 return {...f,fs,run,video,id,reservation,input,request,result,trusted,generate,checks:()=>checks};
}
test('cover publication inherits only the proven prior completed video without fabricating new artifacts',async t=>{
 const f=await publicationFixture(t),out=await f.generate(),manifest=JSON.parse(out.manifest);
 assert.deepEqual(manifest.video,{path:'../old-video/final.mp4',sha256:f.video.sha256});
 assert.equal(manifest.work_id,'work');assert.equal(manifest.version,2);assert.equal(manifest.redo_of_version,1);
 assert.equal(manifest.platforms.douyin.covers.portrait_3_4.sha256,'c'.repeat(64));assert.equal(out.receipt.artifacts.length,1);assert.equal(out.receipt.artifacts[0].kind,'cover');assert.ok(f.checks()>=2);
});
for(const kind of ['wrong-work','wrong-version','changed-pin','changed-file','new-video','revoked'])test('cover publication rejects '+kind+' inheritance',async t=>{
 const f=await publicationFixture(t);
 if(kind==='wrong-work')f.trusted.publicationVideo.workId='different';
 if(kind==='wrong-version')f.trusted.publicationVideo.version=2;
 if(kind==='changed-pin')f.trusted.publicationVideo.sha256='e'.repeat(64);
 if(kind==='changed-file')await f.fs.writeFile(f.video.path,'changed bytes');
 if(kind==='new-video')f.engine.verifyResult=async()=>[{kind:'video',path:'different.mp4',sha256:'f'.repeat(64)}];
 if(kind==='revoked'){let count=0;f.trusted.assertCurrent=async()=>{if(++count>1)throw Object.assign(Error(),{code:'SOURCE_CHANGED'});};}
 await assert.rejects(f.generate());
});
test('cover publication does not promote an ordinary source video without an inherited proof',async t=>{
 const f=await publicationFixture(t);delete f.trusted.publicationVideo;
 const out=await f.generate();assert.equal(JSON.parse(out.manifest).video,undefined);
});
test('cover publication recovery forwards the revalidated original output proof to receipt preparation',async t=>{
 const f=await publicationFixture(t);let prepared;
 f.engine.captureCommitAuthority=async()=>({id:f.id,guard:{}});f.engine.inputAccess=async()=>{};
 f.engine.bindings.ingestExecution=async()=>{throw Error('must stop before commit')};
 f.engine.bindings.recoverArtifactPublication=async(_reservation,options)=>{prepared=await options.prepare(f.input,f.result);throw Object.assign(Error(),{code:'CONTROLLED_AFTER_PREPARE'});};
 await assert.rejects(f.engine.recoverPublication(f.request,f.reservation,'request-digest',undefined,f.id,undefined,new AbortController().signal,f.trusted,undefined,0),{code:'CONTROLLED_AFTER_PREPARE'});
 assert.deepEqual(JSON.parse(prepared.manifest).video,{path:'../old-video/final.mp4',sha256:f.video.sha256});
});
for(const action of ['list','detail','files','resumeGeneration','reviseSubtitle'])test('cover caller provenance keeps native '+action+' request and original session',async t=>{
 const f=await fixture(t),request={action,ownerEpoch:'epoch',...(action==='list'?{}:{workId:'work',version:1}),...(action==='reviseSubtitle'?{operationId:'same-operation',replacements:[{wordIndex:0,text:'文字'}]}:{})};let seen;
 const response=await f.dispatch(request,'video_cards',{engine:f.engine,async workCall(actual,caller){seen={actual,caller};return {ok:true,action};}});
 assert.equal(response.ok,true);assert.deepEqual(seen.actual,request);assert.deepEqual(seen.caller,{sessionId:'session',tool:{name:'video_cards',args:{request}}});
});
test('cover caller provenance keeps the actual original reviseSubtitle authority and renderer path',async t=>{
 const f=await cardScopeFixture(t,'reviseSubtitle'),{safeError,RequestValidationError}=await import('../../packages/settings/video-settings/src/validation.ts');
 const receiver={engine:f.engine,workCall:(request,caller,signal)=>f.services.videoWorks.call(request,caller,signal)};
 await assert.rejects(nativeExecute.call(receiver,{request:f.request},{agent:{session:{id:f.bound.task.sessionId}},callId:'native-revise',signal:f.f.signal.signal},'video_cards',safeError,RequestValidationError),{code:'CONTROLLED_BEFORE_MEDIA'});
 assert.equal(f.stats().allocations,1);
});
test('cover caller provenance keeps real work detail and files owner/session authorization',async t=>{
 const f=await workFixture(t,{registry:true}),n=await fixture(t);
 for(const action of ['detail','files']){
  const request={action,ownerEpoch:'epoch',workId:'work',version:1};
  const result=await n.dispatch(request,'video_cards',{engine:n.engine,workCall:(r,caller,signal)=>f.service.call(r,caller,signal)});
  assert.equal(result.ok,true,JSON.stringify(result));
 }
 assert.equal(f.paidCalls(),0);
});
