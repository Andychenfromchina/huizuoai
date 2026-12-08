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
for (const orientation of ['vertical', 'horizontal']) {
  test(`cover copy saves and reopens only the selected ${orientation} drafts`, async t => {
    const { engine } = await fixture(t);
    const ownerEpoch = 'epoch';
    const source = { kind: 'cover', platform: 'douyin', orientation };
    const opened = await engine.call({ action: 'openDraft', ownerEpoch, target: source, scope: 'defaults' });
    assert.equal(opened.ok, true);
    const edited = await engine.call({
      action: 'patchDraft', ownerEpoch,
      ref: { draftId: opened.draft.draftId, version: opened.draft.version },
      patch: { title: { y: 0.61 } },
    });
    assert.equal(edited.ok, true);
    const targets = ['wechat_channels', 'kuaishou'].map(platform => ({ ...source, platform }));
    const before = await engine.call({ action: 'read' });
    assert.equal(before.ok, true);
    const previous = await engine.call({ action: 'openDraft', ownerEpoch, target: targets[0], scope: 'defaults' });
    assert.equal(previous.ok, true);
    const copied = await engine.call({
      action: 'copyStyle', ownerEpoch, ref: { draftId: edited.draft.draftId, version: edited.draft.version }, targets,
    });
    assert.equal(copied.ok, true);
    assert.deepEqual(copied.drafts.map(draft => draft.target), targets);
    const subtitle = await engine.call({ action: 'openDraft', ownerEpoch, target: { kind: 'subtitle' }, scope: 'defaults' });
    const subtitleEdit = await engine.call({
      action: 'patchDraft', ownerEpoch, ref: { draftId: subtitle.draft.draftId, version: subtitle.draft.version },
      patch: { fontSizePx: 47 },
    });
    const subtitleSave = await engine.call({
      action: 'saveDefault', ownerEpoch, ref: { draftId: subtitleEdit.draft.draftId, version: subtitleEdit.draft.version },
      expectedRevision: subtitleEdit.draft.baseRevision,
    });
    assert.equal(subtitleSave.ok, true, JSON.stringify(subtitleSave.error));
    for (const draft of copied.drafts) {
      const saved = await engine.call({
        action: 'saveDefault', ownerEpoch, ref: { draftId: draft.draftId, version: draft.version },
        expectedRevision: draft.baseRevision,
      });
      assert.equal(saved.ok, true, JSON.stringify(saved.error));
      const reopened = await engine.call({ action: 'openDraft', ownerEpoch, target: draft.target, scope: 'defaults' });
      assert.equal(reopened.ok, true);
      assert.equal(reopened.draft.style.title.y, 0.61);
      assert.deepEqual(reopened.draft.style.canvas, before.styles.covers[draft.target.platform][orientation].canvas);
    }
    const stale = await engine.call({
      action: 'saveDefault', ownerEpoch, ref: { draftId: previous.draft.draftId, version: previous.draft.version },
      expectedRevision: previous.draft.baseRevision,
    });
    assert.equal(stale.error.code, 'DEFAULTS_CONFLICT');
    const after = await engine.call({ action: 'read' });
    assert.equal(after.ok, true);
    assert.equal(after.styles.subtitle.fontSizePx, 47);
    const other = orientation === 'vertical' ? 'horizontal' : 'vertical';
    for (const { platform } of targets) assert.deepEqual(after.styles.covers[platform][other], before.styles.covers[platform][other]);
    assert.deepEqual(after.styles.covers.douyin, before.styles.covers.douyin);
  });
}

test('an unchanged cover draft saved by Build 109 can still be committed', async t => {
  const { engine, ownerKey } = await fixture(t);
  const ownerEpoch = 'epoch';
  const opened = await engine.call({ action: 'openDraft', ownerEpoch, target: { kind: 'cover', platform: 'douyin', orientation: 'vertical' }, scope: 'defaults' });
  assert.equal(opened.ok, true);
  const edited = await engine.call({
    action: 'patchDraft', ownerEpoch, ref: { draftId: opened.draft.draftId, version: opened.draft.version }, patch: { title: { y: 0.62 } },
  });
  assert.equal(edited.ok, true);
  const ref = { draftId: edited.draft.draftId, version: edited.draft.version };
  const save = { action: 'saveDefault', ownerEpoch, ref, expectedRevision: opened.defaultsRevision };
  assert.notEqual(edited.draft.baseRevision, opened.defaultsRevision);
  assert.equal((await engine.call(save)).error.code, 'DEFAULTS_CONFLICT');
  // Build 109 stored the entire defaults hash on each cover draft.
  await engine.store.update(ownerKey, () => {}, state => { state.drafts[ref.draftId].baseRevision = opened.defaultsRevision; });
  const saved = await engine.call(save);
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  assert.equal(saved.styles.covers.douyin.vertical.title.y, 0.62);
});

test('cover model authority keeps native subtitle draft edits and saves',async t=>{
 const f=await fixture(t),opened=await f.dispatch({action:'openDraft',ownerEpoch:'epoch',target:{kind:'subtitle'},scope:'defaults'});
 assert.equal(opened.ok,true);const patched=await f.dispatch({action:'patchDraft',ownerEpoch:'epoch',ref:{draftId:opened.draft.draftId,version:opened.draft.version},patch:{fontSizePx:47}});
 assert.equal(patched.ok,true,JSON.stringify(patched));const saved=await f.dispatch({action:'saveDefault',ownerEpoch:'epoch',ref:{draftId:patched.draft.draftId,version:patched.draft.version},expectedRevision:patched.draft.baseRevision});
 assert.equal(saved.ok,true,JSON.stringify(saved));assert.equal(saved.styles.subtitle.fontSizePx,47);
});
test('cover model authority native video_cards preserves its originating tool call',async t=>{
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
for(const action of ['list','detail','files','resumeGeneration','reviseSubtitle'])test('cover caller binding keeps native '+action+' request and original session',async t=>{
 const f=await fixture(t),request={action,ownerEpoch:'epoch',...(action==='list'?{}:{workId:'work',version:1}),...(action==='reviseSubtitle'?{operationId:'same-operation',replacements:[{wordIndex:0,text:'文字'}]}:{})};let seen;
 const response=await f.dispatch(request,'video_cards',{engine:f.engine,async workCall(actual,caller){seen={actual,caller};return {ok:true,action};}});
 assert.equal(response.ok,true);assert.deepEqual(seen.actual,request);assert.deepEqual(seen.caller,{sessionId:'session',tool:{name:'video_cards',args:{request}}});
});
test('cover caller binding keeps the actual original reviseSubtitle authority and renderer path',async t=>{
 const f=await cardScopeFixture(t,'reviseSubtitle'),{safeError,RequestValidationError}=await import('../../packages/settings/video-settings/src/validation.ts');
 const receiver={engine:f.engine,workCall:(request,caller,signal)=>f.services.videoWorks.call(request,caller,signal)};
 await assert.rejects(nativeExecute.call(receiver,{request:f.request},{agent:{session:{id:f.bound.task.sessionId}},callId:'native-revise',signal:f.f.signal.signal},'video_cards',safeError,RequestValidationError),{code:'CONTROLLED_BEFORE_MEDIA'});
 assert.equal(f.stats().allocations,1);
});
test('cover caller binding keeps real work detail and files owner/session authorization',async t=>{
 const f=await workFixture(t,{registry:true}),n=await fixture(t);
 for(const action of ['detail','files']){
  const request={action,ownerEpoch:'epoch',workId:'work',version:1};
  const result=await n.dispatch(request,'video_cards',{engine:n.engine,workCall:(r,caller,signal)=>f.service.call(r,caller,signal)});
  assert.equal(result.ok,true,JSON.stringify(result));
 }
 assert.equal(f.paidCalls(),0);
});


test('the normal works service returns the known local binding and preserves member refusal',async t=>{
 const start=source.indexOf('  private async workCall('),end=source.indexOf('\n  /**',start);
 assert.ok(start>=0 && end>start);
 const method=source.slice(start,end).replace('private async workCall','async workCall');
 const {safeError}=await import('../../packages/settings/video-settings/src/validation.ts');
 const {VideoSettingsStoreError}=await import('../../packages/settings/video-settings/src/store.ts');
 const Service=new Function('safeError','VideoSettingsStoreError','return '+stripTypeScriptTypes('class Service {'+method+'}'))(safeError,VideoSettingsStoreError);
 const service=new Service(),request={action:'repair'};
 for(const [code,missingBinding,field] of [['LOCAL_RENDER_BINDING_UNAVAILABLE','writer','binding.writer'],['MEMBERSHIP_LOGIN_REQUIRED',undefined,'binding.member'],
  ['MEMBER_CHANGED',undefined,'binding.member'],['LOCAL_RENDER_BINDING_UNAVAILABLE','unexpected',undefined]]){
  service.engine={bindings:{works(){throw Object.assign(Error(),{code,missingBinding});}}};
  const r=await service.workCall(request);assert.equal(r.error.code,code);assert.equal(r.error.field,field);
  if(missingBinding==='writer')assert.match(r.error.message,/写入器/);
 }
 for(const phase of ['mismatched-existing-manifest','lost-registration-ack'])await t.test(phase,async t=>{
  const f=await cardScopeFixture(t);f.request.recoveryOnly=true;
  const code=phase==='lost-registration-ack'?'RENDER_COMMIT_UNKNOWN':'RENDER_COMMIT_EVIDENCE_MISMATCH';
  let recoveries=0,registrations=0;
  f.engine.bindings.lookupExecution=async input=>({reservation:{workId:'work',version:2,operationId:input.operationId,
    reservationId:'original',status:'PROCESSING'},requestDigest:'a'.repeat(64),snapshot:{task:f.bound.task},
    inputAuthorityRevision:0,inputUploadBindings:[],inputAuthorityDependencies:[],assertCurrent:async()=>{}});
  f.engine.bindings.recoverArtifactPublication=async()=>{
    recoveries++;
    if(phase==='mismatched-existing-manifest')throw Object.assign(Error(),{code});
    return {receipt:{work_id:'work'},artifactPublication:{}};
  };
  f.engine.bindings.ingestExecution=async()=>{registrations++;throw Error('acknowledgement lost');};
  service.engine={bindings:{works:()=>f.run()}};
  const response=await service.workCall(f.request);assert.equal(response.error.code,code);
  assert.match(response.error.message,phase==='lost-registration-ack'?/尚未确认/:/清单.*不符/);
  assert.equal(recoveries,1);assert.equal(registrations,phase==='lost-registration-ack'?1:0);
  assert.equal(f.stats().allocations,0);assert.equal(f.reserveInput,undefined);
 });
});

for (const [label, title, ready] of [
  ['cover title only', undefined, false],
  ['four-character placeholder', '客户到了', false],
  ['punctuated draft', '陈总，客户到了', false],
  ['explicit short title', '陈总客户到了', true],
]) test('registration of an independent video channel short title: '+label, async t => {
  const f = await publicationFixture(t);
  f.input.content.title = '客户到了';
  const cover = {kind:'cover', role:'portrait_3_4', platform:'wechat_channels', orientation:'vertical', path:'cover.png', sha256:'c'.repeat(64)};
  const artifacts = [cover];
  if (title !== undefined) {
    const copy = {title, description:'陈总，客户到了。好，我马上过去。'};
    f.input.content.platformCopy = {wechat_channels: copy};
    const path = 'wechat_channels-copy.json';
    await f.fs.writeFile(join(f.run,path), JSON.stringify(copy));
    const {createHash} = await import('node:crypto');
    const sha256 = createHash('sha256').update(await f.fs.readFile(join(f.run,path))).digest('hex');
    artifacts.push({kind:'text', role:'platform-copy', platform:'wechat_channels', path, sha256});
  }
  f.engine.verifyResult = async () => structuredClone(artifacts);
  const output = await f.generate();
  const manifest = JSON.parse(output.manifest);
  const channel = manifest.platforms.wechat_channels;
  assert.deepEqual(channel.copy, ready ? {path: artifacts[1].path, sha256:artifacts[1].sha256} : undefined);
  assert.equal(channel.short_title_status, ready ? undefined : 'NEEDS_INPUT');
  assert.equal(manifest.video.sha256, f.video.sha256);
  assert.equal(channel.covers.portrait_3_4.sha256, cover.sha256);
  assert.deepEqual(output.receipt.artifacts, artifacts);
});

test('explicit copy-only revision adds a missing platform to its exact registered work version', async t => {
  const f = await cardScopeFixture(t);
  const path = join(f.bound.receipt.output_root, 'subtitled-final.mp4');
  const bytes = Buffer.from('registered local film');
  await f.f.fs.writeFile(path, bytes);
  const video = {kind:'video', path, sha256:f.f.hash(bytes)};
  f.bound.artifacts.push(video);
  const original = structuredClone(f.bound);
  const copy = {wechat_channels:{title:'客户到了大陈马上来',description:'陈总，客户到了。好，我马上过去。'}};
  const request = {...f.request, coverRevision:{platformCopy:copy}};
  const render = [];
  f.engine.render = async (request, _id, _caller, _signal, trusted) => {
    render.push({request, trusted});
    return {action:'render', render:{version:2}};
  };
  const repair = req => f.engine.repairWork(req, f.bound, undefined, {async assertCurrent() {}});
  await assert.rejects(repair({...request,version:2}), {code:'EXECUTION_BINDING_UNAVAILABLE'});
  assert.equal(render.length,0);
  const result = await repair(request);
  assert.equal(result.version,2);
  assert.equal(render.length,1);
  assert.equal(render[0].request.redoOfVersion, request.version);
  assert.deepEqual(render[0].trusted.content.platformCopy, copy);
  assert.deepEqual(render[0].trusted.publicationVideo, {workId:request.workId,version:request.version,path,sha256:video.sha256});
  assert.deepEqual(f.bound, original);
});

for (const [title, draft] of [['客户到了',false],['客户，到了',true]]) {
  test('subtitle correction keeps the bound local draft and the old short title: '+title, async t => {
    const f = await cardScopeFixture(t,'reviseSubtitle');
    const {canonicalJson} = await import('../../packages/settings/video-settings/src/style.ts');
    const input = structuredClone(f.originalInput);
    input.content.platformCopy = {wechat_channels:{title,description:'原作品文案'}};
    if (draft) input.content.wechatTitleDraft = true;
    const bytes = canonicalJson(input);
    await f.f.fs.writeFile(join(f.bound.receipt.output_root,'host-request.json'),bytes);
    f.bound.receipt.request_sha256 = f.f.hash(bytes);
    const before = structuredClone(f.bound);
    let selected;
    f.engine.render = async (req, _id, _caller, _signal, trusted) => {
      selected = {req,trusted};
      return {action:'render',render:{version:2}};
    };
    const response = await f.engine.repairWork(f.request,f.bound,undefined,{async assertCurrent() {}});
    assert.equal(response.version,2);
    assert.deepEqual(selected.trusted.content.platformCopy,input.content.platformCopy);
    assert.equal(selected.trusted.content.wechatTitleDraft,input.content.wechatTitleDraft);
    assert.equal(selected.trusted.workActionRequest.action,'reviseSubtitle');
    assert.deepEqual(selected.trusted.workActionRequest.replacements,f.request.replacements);
    assert.deepEqual(f.bound,before);
  });
}

for (const selectedCopy of ['absent','draft','authored']) {
  test('subtitle correction with an earlier video reads copy from the selected version: '+selectedCopy, async t => {
    const f = await cardScopeFixture(t,'reviseSubtitle');
    const {canonicalJson} = await import('../../packages/settings/video-settings/src/style.ts');
    const input=structuredClone(f.originalInput);
    const oldCopy={wechat_channels:{title:'原版独立短标题',description:'祖先版本正文'}};
    input.content.platformCopy=oldCopy;
    const raw=canonicalJson(input);f.bound.receipt.request_sha256=f.f.hash(raw);
    await f.f.fs.writeFile(join(f.bound.receipt.output_root,'host-request.json'),raw);
    const selected=structuredClone(f.bound), version=2;
    selected.reservation.version=version;
    selected.subtitleSourceVersion=1;
    const content={title:'客户到了',subtitle:'大陈马上来'};
    if(selectedCopy!=='absent')content.platformCopy={wechat_channels:{title:selectedCopy==='draft'?'客户，到了':'客户到了大陈马上来',description:'所选版本正文'}};
    if(selectedCopy==='draft')content.wechatTitleDraft=true;
    selected.snapshot.content=content;
    const original=structuredClone(selected);
    let rendered;
    f.engine.render=async (_req,_id,_caller,_signal,trusted)=>{
      rendered=trusted.content;
      return {action:'render',render:{version:3}};
    };
    const result=await f.engine.repairWork({...f.request,version},selected,undefined,{async assertCurrent(){},async readBase(v){assert.equal(v,1);return f.bound;}});
    assert.equal(result.version,3);
    assert.deepEqual(rendered.platformCopy,content.platformCopy);
    assert.equal(rendered.wechatTitleDraft,content.wechatTitleDraft);
    assert.deepEqual(selected,original);
  });
}

for (const title of ['客户到了吗','客 户 到 了','客'.repeat(17)]) {
  test('explicit short title correction rejects an unusable replacement before saving: '+title, async t=>{
    const f=await cardScopeFixture(t);
    const request={...f.request,coverRevision:{platformCopy:{wechat_channels:{title,description:'原独立正文'}}}};
    const path=join(f.bound.receipt.output_root,'subtitled-final.mp4');
    const bytes=Buffer.from('registered local film');
    await f.f.fs.writeFile(path,bytes);
    f.bound.artifacts.push({kind:'video',path,sha256:f.f.hash(bytes)});
    const original=structuredClone(f.bound);
    let rendered=0;
    f.engine.render=async()=>{rendered++;return {action:'render',render:{version:2}};};
    await assert.rejects(f.engine.repairWork(request,f.bound,undefined,{async assertCurrent(){}}), err=>
      err.code==='INVALID_REQUEST'&&err.field==='request.coverRevision.platformCopy.wechat_channels.title'&&err.expected.includes('6'));
    assert.equal(rendered,0);
    assert.equal(f.stats().allocations,0);
    assert.deepEqual(f.bound,original);
  });
}

test('confirmed publication checks the original font against the current package', async t => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { createDefaultStyles } = await import('../../packages/settings/video-settings/src/style.ts');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'publication-fonts-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pin = async (filename, contents) => {
    await mkdir(dirname(filename), { recursive: true });
    await writeFile(filename, contents);
    return { path: filename, sha256: createHash('sha256').update(contents).digest('hex') };
  };
  const bundle = async name => {
    const app = join(root, name, '汇作AI.app/Contents/Resources/baishang-entry/app/input');
    const bin = join(app, 'packages/dsh-media-runtime-darwin-arm64/bin');
    const path = join(app, 'preset/skills/video-ip-cover-packaging/assets/fonts/Black.otf');
    return {
      runtime: { ffmpeg: await pin(join(bin, 'ffmpeg'), 'encoder'), ffprobe: await pin(join(bin, 'ffprobe'), 'probe') },
      font: { fontId: 'classic-cover-title', faceIndex: 0, family: 'Example', style: 'Black', ...await pin(path, 'font') },
    };
  };
  const old = await bundle('old'), active = await bundle('current');
  const styles = createDefaultStyles();
  styles.subtitle.fontId = old.font.fontId;
  styles.subtitle.enabled = true;
  const rendererIdentity = { schemaVersion: 1, files: [] };
  const engine = Object.create(VideoSettingsEngine.prototype);
  const caps = { fonts: [active.font], rendererIdentity };
  engine.bindings = { runtime: active.runtime, capabilities: async () => caps };
  const input = {
    snapshot: { styles, targets: [{ kind: 'subtitle' }], fonts: [old.font], rendererIdentity },
    content: {}, runtime: old.runtime, source: await pin(join(root, 'source'), 'source'),
  };
  const ordinary = { check() {} };
  const confirmed = { ...ordinary, confirmedWriter: { rendererSha256: styleSha256(rendererIdentity) } };
  const verify = (request, id) => engine.verifyInput(request, id, undefined, async () => {});
  const withFont = font => ({ ...input, snapshot: { ...input.snapshot, fonts: [font] } });
  await t.test('checked package relocation', () => verify(input, confirmed));
  await t.test('ordinary input remains path bound', () => assert.rejects(verify(input, ordinary), { code: 'FONT_CHANGED' }));
  await t.test('wrong historical renderer', () => assert.rejects(verify(input, { ...confirmed, confirmedWriter: { rendererSha256: '0'.repeat(64) } }), { code: 'RENDERER_CHANGED' }));
  await t.test('mismatched face metadata', () => assert.rejects(verify(withFont({ ...old.font, faceIndex: 1 }), confirmed), { code: 'FONT_CHANGED' }));
  await t.test('external font with identical bytes', async () => {
    const other = await pin(join(root, 'outside', 'Black.otf'), 'font');
    await assert.rejects(verify(withFont({ ...old.font, ...other }), confirmed), { code: 'FONT_CHANGED' });
  });
  await t.test('unrelated runtime root with identical binary', async () => {
    const ffmpeg = await pin(join(root, 'ffmpeg'), 'encoder');
    await assert.rejects(verify({ ...input, runtime: { ...old.runtime, ffmpeg } }, confirmed), { code: 'FONT_CHANGED' });
  });
  await t.test('tampered original bytes', async () => {
    await writeFile(old.font.path, 'altered');
    await assert.rejects(verify(input, confirmed), { code: 'SOURCE_CHANGED' });
  });
});
