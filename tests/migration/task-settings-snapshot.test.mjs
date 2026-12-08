// stage2-r76 migration note: adapted from the R71 source tree
// (tests/migration/task-settings-snapshot.test.mjs, sha256 fe394520…).
// The only change is the 1 core/packages→packages location(s): the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are otherwise byte-identical to the R71 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sameIdentity} from '../../app/input/packages/dsh-delivery-results/lib/same-identity.js';
// Service code extracted below calls the shared same-task identity helper (owner rule, 28 Oct); expose it to those functions.
globalThis.sameIdentity=sameIdentity;
import {registerHooks} from 'node:module';
// Match the existing canonical Host tests' workspace dependency resolution.
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier.replace('core/packages/','packages/').replace('core/vendor/','vendor/'),context);
}});
const {buildTaskSettingsSnapshot,canonicalJson,verifyTaskSettingsSnapshot}=await import('../../app/agent-host/lib/task-settings.mjs');

const selected = ['face:0', 'ratio16:0', 'ratio1:0', 'ratio4:0', 'ratio3:0', 'ratio21:0', 'classic-cover-title', 'classic-cover-subtitle', 'custom-cover:2'];
function input() {
  const fonts = Array.from({ length: 788 }, (_, i) => ({ fontId: selected[i] ?? `unrelated-${i}`, family: 'Family '.repeat(16) + i, available: true }));
  return { task: { sessionId: 's', taskId: 't' }, capturedBy: 'produce_video', now: () => new Date('2026-10-19T00:00:00Z'),
    read: { defaultsRevision: 'r1', taskBaseline: { status: 'creation', revision: 'r1' }, fonts,
      styles: { subtitle: { fontId: selected[0] }, subtitleRatios: Object.fromEntries(['16:9','1:1','4:3','3:4','21:9'].map((r,i) => [r, { fontId: selected[i+1] }])),
        covers: { douyin: { vertical: { title: { fontId: selected[6] }, subtitle: { fontId: selected[7] } }, horizontal: { title: { fontId: selected[8] }, subtitle: { fontId: selected[7] } } }, custom: { vertical: { title: { fontId: selected[8] } } } } } } };
}
test('output aspect ratio can be applied and cleared without changing a captured task or other editing settings', async () => {
  const {classicEditing,validateEditing,patchPreferences}=await import('../../packages/settings/video-settings/src/editing.js');
  const legacy=classicEditing(), i=input();
  for(const ratio of ['4:3','9:16']){
    const editing=patchPreferences(legacy,{outputAspectRatio:ratio},validateEditing);
    i.read.styles.editing=editing;
    const captured=buildTaskSettingsSnapshot(i), original=canonicalJson(captured);
    assert.equal(captured.edit.editing.outputAspectRatio,ratio);
    assert.deepEqual(patchPreferences(editing,{outputAspectRatio:null},validateEditing),legacy);
    i.read.styles.editing=legacy;
    assert.equal(canonicalJson(captured),original);
    assert.equal(verifyTaskSettingsSnapshot(captured,captured.sha256),true);
    assert.ok(!Object.hasOwn(buildTaskSettingsSnapshot(i).edit.editing,'outputAspectRatio'));
  }
  for(const value of ['1:1',null])assert.throws(()=>validateEditing({...legacy,outputAspectRatio:value}),{code:'INVALID_STYLE',field:'outputAspectRatio'});
});
test('788 full catalog entries: capture all six ratios, covers, aliases and custom face, only once', () => {
  const i = input(), before = structuredClone(i.read), s = buildTaskSettingsSnapshot(i);
  assert.deepEqual(s.edit.fonts.map(f => f.fontId), [...selected].sort());
  assert.ok(Buffer.byteLength(canonicalJson(s)) < 65536);
  assert.deepEqual(i.read, before, 'full UI and renderer catalog is not changed');
});
test('catalog order, duplicate identical entries and unrelated fonts do not change a task snapshot', () => {
  const i = input(), s = buildTaskSettingsSnapshot(i);
  i.read.fonts.reverse(); i.read.fonts.push(structuredClone(i.read.fonts.at(-1)));
  i.read.fonts.push({ fontId: 'another-unused', family: 'unused', available: true });
  assert.equal(buildTaskSettingsSnapshot(i).sha256, s.sha256);
});
test('missing and unavailable selected fonts remain explicit; conflicting selected entries fail closed', () => {
  const i = input(); i.read.fonts = i.read.fonts.filter(f => f.fontId !== selected[0]); i.read.fonts[0].available = false;
  const s = buildTaskSettingsSnapshot(i);
  assert.deepEqual(s.edit.fonts.find(f => f.fontId === selected[0]), { fontId: selected[0], family: null, available: false });
  assert.equal(s.edit.fonts.find(f => f.fontId === selected[1]).available, false);
  i.read.fonts.push({ ...i.read.fonts[0], family: 'changed-face' });
  assert.throws(() => buildTaskSettingsSnapshot(i), { code: 'TASK_SETTINGS_UNAVAILABLE' });
});
test('old task and disk reload retain frozen metadata; a new task sees the changed selected family', () => {
  const i = input(), s = buildTaskSettingsSnapshot(i), bytes = canonicalJson(s);
  i.read.fonts[0].family = 'changed'; i.read.styles.subtitle.fontId = selected[1];
  assert.equal(canonicalJson(s), bytes);
  assert.equal(verifyTaskSettingsSnapshot(JSON.parse(bytes), s.sha256), true);
  assert.notEqual(buildTaskSettingsSnapshot(i).sha256, s.sha256);
  const corrupt = JSON.parse(bytes); corrupt.edit.fonts[0].family = 'changed';
  assert.throws(() => verifyTaskSettingsSnapshot(corrupt, s.sha256), { code: 'TASK_SETTINGS_DRIFT' });
  assert.throws(() => verifyTaskSettingsSnapshot(null, s.sha256), { code: 'TASK_SETTINGS_UNAVAILABLE' });
});
// R69 / UR-10 (C §3.4): over 64 KiB is fitted (a <= 64 KiB core plus content-addressed parts), never refused, never truncated.
test('actual selected settings over 64 KiB are fitted within 64 KiB (covers of platforms the product does not publish to are dropped), never truncated or refused', async () => {
  const { taskSettingsAdaptations } = await import('../../app/agent-host/lib/task-settings.mjs');
  const i = input();
  for (let n=0;n<788;n++) i.read.styles.covers['platform'+n] = { vertical: { title: { fontId: i.read.fonts[n].fontId } } };
  const s = buildTaskSettingsSnapshot(i);
  // R69 (B's G-SIZE): the cover styles of platforms the product does not publish to are dropped, with their fonts.
  assert.ok(Buffer.byteLength(canonicalJson(s)) <= 64 * 1024);
  assert.equal(verifyTaskSettingsSnapshot(s, s.sha256), true);
  assert.ok(taskSettingsAdaptations(s).some(a => a.reasons.includes('SNAPSHOT_SPLIT')));
});


// R67 feedback: preparation ledger validates actual frame receipts and preserves
// the original frozen request. These tests exercise the existing store validator.
const selectionStore=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
function framePlanFixture({speech=false}={}) {
  const content={wav:{sha256:'b'.repeat(64)},transcriptRefs:[]};
  const record={ownerKey:'a'.repeat(64),task:{sessionId:'original-session',taskId:'original-task'},operationId:'original-operation',
    currentAttemptId:'attempt-original',cancelled:false,render:null,
    selection:{request:{selectionGoal:'按当前素材选段与封面'},selected:{source:{path:'/original/source.mp4',sha256:'c'.repeat(64)},
      content:{title:'',subtitle:''},ingest:{workingSource:{path:'/original/source.mp4',sha256:'c'.repeat(64)},
        clock:{id:'original-clock',frameRate:{numerator:25,denominator:1},frameCount:250,durationSeconds:10}}}},
    attempts:[{attemptId:'attempt-original',status:speech?'TRANSCRIBED_NOT_QC':'FAILED',hostAdopted:false,
      result:speech?{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content}:{status:'FAILED',processSettled:true,code:'ASR_FAILED'}}]};
  const frame={requestedSeconds:1,observedFrameIndex:25,observedSeconds:1,
    png:{path:'/original/frames/25.png',sha256:'d'.repeat(64),bytes:68,width:1,height:1}};
  frame.frameId=selectionStore.digest({ownerKey:record.ownerKey,task:record.task,operationId:record.operationId,
    attemptId:record.currentAttemptId,workingSource:record.selection.selected.ingest.workingSource,
    clockId:'original-clock',requestedSeconds:frame.requestedSeconds,observedFrameIndex:frame.observedFrameIndex,
    observedSeconds:frame.observedSeconds,png:frame.png});
  frame.readImage={callId:'read-image-call',parentCallId:'produce-frames-call',attachment:{attachmentId:'native-normalized-image',
    mediaType:'image/png',bytes:64,width:1,height:1}};
  frame.presentation={parentResultSeq:30,imageIndex:0};
  record.attempts[0].frameEvidence={clockId:'original-clock',coverRequirements:{title:true,subtitle:true,frame:true},frames:[frame],
    planUse:{callId:'select-call',assistantMessageSeq:40}};
  const plan={attemptId:record.currentAttemptId,ranges:[{startSeconds:0,endSeconds:2}],reason:'当前素材人物正面可见',
    cover:{title:'从实际素材提炼的标题',subtitle:'当前素材信息',frame:{operationId:record.operationId,attemptId:record.currentAttemptId,frameId:frame.frameId}},
    ...(speech?{transcriptSha256:selectionStore.digest(content)}:{basis:'VISUAL_FRAMES',evidenceFrames:[{operationId:record.operationId,attemptId:record.currentAttemptId,frameId:frame.frameId}]})};
  return {record,plan,frame};
}
test('original preparation accepts bound speech/visual cover plans without changing frozen input or failed ASR',()=>{
  for(const speech of [false,true]){
    const {record,plan}=framePlanFixture({speech}),before=structuredClone(record);
    assert.doesNotThrow(()=>selectionStore.validateSelectionPlan(record,plan));
    assert.deepEqual(record,before);
    assert.equal(record.attempts[0].hostAdopted,false);
  }
});
test('bound frame plans use source evidence without presentation or plan-use admission',()=>{
  for(const speech of [false,true]){
    const {record,plan,frame}=framePlanFixture({speech});
    delete record.attempts[0].frameEvidence.planUse;delete frame.readImage;delete frame.presentation;
    const before=structuredClone(record);
    assert.doesNotThrow(()=>selectionStore.validateSelectionPlan(record,plan));
    assert.deepEqual(record,before);
  }
});
test('another bound frame can be appended after legacy plan-use metadata',()=>{
  const {record,frame}=framePlanFixture(),attempt=record.attempts[0],before=structuredClone(attempt.frameEvidence);
  const next=structuredClone(frame);next.requestedSeconds=next.observedSeconds=2;next.observedFrameIndex=50;
  next.png.path='/original/frames/50.png';next.png.sha256='e'.repeat(64);delete next.readImage;delete next.presentation;
  next.frameId=selectionStore.digest({ownerKey:record.ownerKey,task:record.task,operationId:record.operationId,
    attemptId:attempt.attemptId,workingSource:record.selection.selected.ingest.workingSource,clockId:'original-clock',
    requestedSeconds:next.requestedSeconds,observedFrameIndex:next.observedFrameIndex,observedSeconds:next.observedSeconds,png:next.png});
  attempt.frameEvidence.frames.push(next);
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(record,attempt,attempt.frameEvidence,before));
});
test('visual plan ignores presentation bookkeeping but rejects wrong source identity, time and content',async t=>{
  const changes={
    noReadImage:({frame})=>delete frame.readImage,
    noParentResult:({frame})=>delete frame.presentation,
    noPlanUse:({record})=>delete record.attempts[0].frameEvidence.planUse,
    parentAfterPlan:({frame})=>frame.presentation.parentResultSeq=41,
    wrongOperation:({plan})=>plan.evidenceFrames[0].operationId='another',
    wrongAttempt:({plan})=>plan.attemptId='another',
    wrongFrame:({plan})=>plan.cover.frame.frameId='e'.repeat(64),
    outsideKeptRange:({plan})=>plan.ranges=[{startSeconds:2,endSeconds:4}],
    mixedTranscript:({plan})=>plan.transcriptSha256='b'.repeat(64),
    mixedDialogue:({plan})=>plan.dialogue={},
    unknownField:({plan})=>plan.fake=true,
    changedPng:({frame})=>frame.png.sha256='f'.repeat(64),
    changedClock:({record})=>record.attempts[0].frameEvidence.clockId='other',
    duplicateEvidence:({plan})=>plan.evidenceFrames.push(structuredClone(plan.evidenceFrames[0])),
    fakeZeroFee:({frame})=>frame.readImage.attachment.providerBill=0,
    speechCannotSwitch:({record})=>record.attempts[0].result={status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content:{words:['real']}}
  };
  for(const [name,mutate] of Object.entries(changes))await t.test(name,()=>{
    const f=framePlanFixture();mutate(f);const before=structuredClone(f.record);
    if(['noReadImage','noParentResult','noPlanUse','parentAfterPlan','fakeZeroFee'].includes(name))
      assert.doesNotThrow(()=>selectionStore.validateSelectionPlan(f.record,f.plan));
    else assert.throws(()=>selectionStore.validateSelectionPlan(f.record,f.plan));
    assert.deepEqual(f.record,before);
  });
});
test('explicit original cover copy and frame override cannot be replaced by a model plan',()=>{
  for(const key of ['title','subtitle','frame']){
    const {record,plan}=framePlanFixture();record.attempts[0].frameEvidence.coverRequirements[key]=false;
    if(key==='frame')record.selection.selected.source.frameSeconds=0;
    else record.selection.selected.content[key]='原用户明确文本';
    assert.throws(()=>selectionStore.validateSelectionPlan(record,plan));
  }
});
test('frame source facts stay append-only while presentation metadata does not freeze execution',()=>{
  const {record,frame}=framePlanFixture(),attempt=record.attempts[0],all=structuredClone(attempt.frameEvidence);
  const pending=structuredClone(all);delete pending.planUse;delete pending.frames[0].readImage;delete pending.frames[0].presentation;
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(record,attempt,pending));
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(record,attempt,all,pending));
  for(const change of [
    e=>e.coverRequirements.title=false,e=>e.frames[0].png.path='/another/frame.png',e=>e.frames.push(structuredClone(frame))
  ]){
    const invalid=structuredClone(all);change(invalid);
    assert.throws(()=>selectionStore.validateFrameEvidence(record,attempt,invalid,all));
  }
  for(const change of [
    e=>delete e.frames[0].readImage,e=>delete e.frames[0].presentation,e=>delete e.planUse,
    e=>e.frames[0].readImage.callId='changed',e=>e.frames[0].presentation.imageIndex=1,
    e=>e.planUse.callId='changed'
  ]){
    const updated=structuredClone(all);change(updated);
    assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(record,attempt,updated,all));
  }
});



// Existing private persistence path: pending PNG evidence is durable data, not
// image presentation or permission to render. No media process is launched here.
async function framePersistenceFixture(t) {
  const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
  const root=await mkdtemp(join(tmpdir(),'selection-frame-ledger-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const accountOwner={platformOrigin:'https://frames.invalid',memberId:'original-member'};
  let active=true;
  const bindings={root,captureOwner:()=>({accountOwner,ownerEpoch:'original-epoch',assertCurrent(){
    if(!active)throw Object.assign(Error('revoked'),{code:'MEMBER_CHANGED'});
  }}),session:id=>id==='original-session'?{id,cwd:root,accountOwner}:undefined};
  const service=createVideoWorks({getBindings:()=>bindings});
  const {record}=framePlanFixture();record.ownerKey=selectionStore.digest(accountOwner);
  const selection={cwd:root,request:{action:'render',task:record.task,operationId:record.operationId,selectionGoal:'从当前素材选择'},
    selected:{...record.selection.selected,styles:{},fonts:[],defaultsRevision:'original-default'},
    sourceBinding:{sessionId:record.task.sessionId},rendererIdentity:{build:'controlled'},runtime:{},asrRuntime:{}};
  const identity={task:record.task,operationId:record.operationId},caller={sessionId:record.task.sessionId};
  const begun=await service.asrPreparation({action:'begin',...identity,attemptId:record.currentAttemptId,
    selection,intentDigest:selectionStore.digest(selection)},caller);
  const frame=structuredClone(record.attempts[0].frameEvidence.frames[0]);delete frame.readImage;delete frame.presentation;
  frame.frameId=selectionStore.digest({ownerKey:begun.ownerKey,task:begun.task,operationId:begun.operationId,
    attemptId:begun.currentAttemptId,workingSource:begun.selection.selected.ingest.workingSource,
    clockId:begun.selection.selected.ingest.clock.id,requestedSeconds:frame.requestedSeconds,
    observedFrameIndex:frame.observedFrameIndex,observedSeconds:frame.observedSeconds,png:frame.png});
  const evidence={clockId:begun.selection.selected.ingest.clock.id,coverRequirements:{title:true,subtitle:true,frame:true},frames:[frame]};
  return {service,bindings,begun,evidence,identity,caller,revoke(){active=false;},
    update:(value,extra={},signal)=>service.asrPreparation({action:'update',...identity,attemptId:begun.currentAttemptId,frameEvidence:value,...extra},caller,signal),
    read:()=>service.asrPreparation({action:'read',...identity},caller)};
}
test('original preparation private update persists pending frames and keeps ASR and frozen selection unchanged',async t=>{
  const f=await framePersistenceFixture(t),before=structuredClone(f.begun);
  const result=await f.update(f.evidence),loaded=await f.read();
  assert.deepEqual(result,loaded);assert.deepEqual(loaded.selection,before.selection);
  assert.equal(loaded.intentDigest,before.intentDigest);assert.equal(loaded.currentAttemptId,before.currentAttemptId);
  assert.deepEqual(loaded.attempts[0].frameEvidence,f.evidence);
  for(const key of ['status','stage','errorCode','hostAdopted','result','evidence'])
    assert.deepEqual(loaded.attempts[0][key],before.attempts[0][key]);
  assert.equal(loaded.render,null);assert.equal(loaded.selectionPlan,undefined);
  assert.equal(loaded.attempts[0].frameEvidence.frames[0].presentation,undefined);
  await f.update(structuredClone(f.evidence));
  assert.deepEqual((await f.read()).attempts[0].frameEvidence,f.evidence,'identical receipt is idempotent');
});
test('private frame updates reject changed pins, stale attempts, cancellation and owner revocation',async t=>{
  for(const kind of ['changed','stale','cancelled','aborted','revoked'])await t.test(kind,async t=>{
    const f=await framePersistenceFixture(t);await f.update(f.evidence);
    const before=await f.read(),evidence=structuredClone(f.evidence);
    if(kind==='changed'){
      evidence.frames[0].png.sha256='e'.repeat(64);
      await assert.rejects(f.update(evidence),{code:'SELECTION_FRAME_EVIDENCE_INVALID'});
    }else if(kind==='stale')await assert.rejects(f.update(evidence,{attemptId:'wrong-attempt'}),{code:'ASR_ATTEMPT_CONFLICT'});
    else if(kind==='cancelled'){
      await f.service.asrPreparation({action:'cancel',...f.identity,attemptId:f.begun.currentAttemptId},f.caller);
      const cancelled=await f.read();
      await assert.rejects(f.update(evidence),{code:'SELECTION_PREPARATION_UNAVAILABLE'});
      assert.deepEqual(await f.read(),cancelled);return;
    }else if(kind==='aborted'){
      const controller=new AbortController();controller.abort();await assert.rejects(f.update(evidence,{},controller.signal));
    }else {f.revoke();await assert.rejects(f.update(evidence),{code:'MEMBER_CHANGED'});return;}
    assert.deepEqual(await f.read(),before);
  });
});


// Independent original reservation checks use controlled ledger seeds. They do
// not prove ASR, image presentation, model receipt or installed media acceptance.
function derivedSelectionFixture(options={}) {
  const f=framePlanFixture(options),selected=f.record.selection.selected;
  selected.editing={selection:{mode:'keep-words',ranges:[{startSeconds:5,endSeconds:6}]},speed:1,
    audio:{music:{mode:'none'},loudness:{enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11}}};
  selected.styles={editing:structuredClone(selected.editing),covers:{vertical:{title:{fontId:'saved-font',size:42}}}};
  selected.fonts=[{fontId:'saved-font',sha256:'e'.repeat(64)}];selected.defaultsRevision='saved-default';
  f.record.selectionPlan=structuredClone(f.plan);return f;
}
test('derived cover and keep ranges use committed original frame evidence without rewriting defaults or input',()=>{
  for(const speech of [false,true]){
    const f=derivedSelectionFixture({speech}),before=structuredClone(f.record);
    const derived=selectionStore.selectedRenderInputs(f.record);
    assert.deepEqual(derived.content,{...before.selection.selected.content,title:f.plan.cover.title,subtitle:f.plan.cover.subtitle});
    assert.equal(derived.source.frameSeconds,1);
    assert.deepEqual(derived.editing.selection,{mode:speech?'keep-words':'keep',ranges:f.plan.ranges});
    assert.deepEqual(derived.styles.editing.selection,derived.editing.selection);
    assert.deepEqual(derived.styles.covers,before.selection.selected.styles.covers);
    assert.deepEqual(derived.fonts,before.selection.selected.fonts);
    assert.equal(derived.defaultsRevision,'saved-default');
    assert.deepEqual(f.record,before);
    derived.content.title='local mutation';derived.editing.selection.ranges[0].endSeconds=9;
    assert.deepEqual(f.record,before,'derived objects share no mutable fields with the saved request');
    assert.equal(f.record.attempts[0].hostAdopted,false);
  }
});
test('derivation keeps explicit user copy and uses observed working frame time, never caller seconds',()=>{
  const f=derivedSelectionFixture({speech:true});
  f.record.selection.selected.content.title='原用户标题';
  f.record.attempts[0].frameEvidence.coverRequirements.title=false;
  f.record.selectionPlan.cover.title='原用户标题';
  assert.equal(selectionStore.selectedRenderInputs(f.record).content.title,'原用户标题');
  f.record.selectionPlan.cover.title='模型替换';
  assert.throws(()=>selectionStore.selectedRenderInputs(f.record),{code:'SELECTION_COVER_INVALID'});
  delete f.record.selectionPlan.cover.title;
  f.record.selectionPlan.cover.frame.frameSeconds=3;
  assert.throws(()=>selectionStore.selectedRenderInputs(f.record),{code:'SELECTION_FRAME_BINDING_MISMATCH'});
});
test('old preparations without a plan retain an independent unchanged input clone',()=>{
  const f=derivedSelectionFixture();delete f.record.selectionPlan;
  const derived=selectionStore.selectedRenderInputs(f.record);
  assert.deepEqual(derived,f.record.selection.selected);
  derived.content.title='changed';
  assert.equal(f.record.selection.selected.content.title,'');
});

async function derivedReservationFixture(t,{speech=true}={}) {
  const f=await framePersistenceFixture(t),{join}=await import('node:path');
  // This original reservation fixture has no bound execution/human source.
  // Model the App reader's legacy null result without asserting display authority.
  f.bindings.readTaskDisplayInputs=async(input,captured,options)=>{
    assert.deepEqual(input.targets,[]);assert.deepEqual(input.task,f.identity.task);
    await options.assertCurrent();return null;
  };
  const record=structuredClone(f.begun),base=derivedSelectionFixture({speech});
  record.selection.selected.editing=structuredClone(base.record.selection.selected.editing);
  record.selection.selected.styles=structuredClone(base.record.selection.selected.styles);
  record.selection.selected.fonts=structuredClone(base.record.selection.selected.fonts);
  record.intentDigest=selectionStore.digest(record.selection);
  const attempt=record.attempts[0],frame=structuredClone(f.evidence.frames[0]);
  frame.readImage=structuredClone(base.frame.readImage);frame.presentation=structuredClone(base.frame.presentation);
  attempt.frameEvidence={...structuredClone(f.evidence),frames:[frame],planUse:{callId:'select-call',assistantMessageSeq:40}};
  const plan=structuredClone(base.plan);
  plan.cover.frame={operationId:record.operationId,attemptId:record.currentAttemptId,frameId:frame.frameId};
  if(!speech)plan.evidenceFrames=[structuredClone(plan.cover.frame)];
  record.selectionPlan=plan;
  attempt.result=structuredClone(base.record.attempts[0].result);
  attempt.status=speech?'TRANSCRIBED_NOT_QC':'FAILED';attempt.stage=speech?'ADOPTED':'STOPPED';
  attempt.hostAdopted=speech;
  if(speech)attempt.evidence={operationId:record.operationId,attemptId:record.currentAttemptId,
    status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
  const store=new selectionStore.VideoWorkStore(join(record.cwd,'video-works')),check=()=>{};
  await store.update(record.ownerKey,check,state=>{state.preparations[selectionStore.digest(record.operationId)]=structuredClone(record);});
  // Expected request is written independently of the implementation helper.
  const selected=structuredClone(record.selection.selected);
  selected.content.title=plan.cover.title;selected.content.subtitle=plan.cover.subtitle;selected.source.frameSeconds=frame.observedSeconds;
  selected.editing.selection={mode:speech?'keep-words':'keep',ranges:structuredClone(plan.ranges)};selected.styles.editing.selection=structuredClone(selected.editing.selection);
  if(speech)Object.assign(selected.content,{transcripts:attempt.result.content.transcriptRefs,wav:attempt.result.content.wav});
  const snapshot={task:record.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,
    ingest:selected.ingest,composition:null,editing:selected.editing,content:selected.content,
    rendererIdentity:record.selection.rendererIdentity,runtime:record.selection.runtime,targets:[],
    draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null,
    ...(speech?{asr:attempt.evidence}:{})};
  // The saved request is the original one used by the independent service.
  f.bindings.capabilities=async()=>({rendererIdentity:structuredClone(record.selection.rendererIdentity)});
  record.selection.request.targets=speech?[]:[{kind:'subtitle'}];record.intentDigest=selectionStore.digest(record.selection);
  await store.update(record.ownerKey,check,state=>{state.preparations[selectionStore.digest(record.operationId)]=structuredClone(record);});
  const reserve=(value=snapshot)=>f.service.reserveExecution({task:record.task,operationId:record.operationId,kind:'make',
    title:plan.cover.title,requestDigest:selectionStore.digest(value),snapshot:value},f.caller);
  return {record,store,snapshot,reserve,state:()=>store.read(record.ownerKey,check)};
}
test('original reserveExecution independently binds derived cover/defaults and retains exact original preparation',async t=>{
  const f=await derivedReservationFixture(t),before=await f.state(),result=await f.reserve(),after=await f.state();
  const saved=after.preparations[selectionStore.digest(f.record.operationId)];
  assert.deepEqual(saved.selection,f.record.selection);assert.deepEqual(saved.attempts,f.record.attempts);
  assert.equal(saved.intentDigest,f.record.intentDigest);assert.deepEqual(saved.selectionPlan,f.record.selectionPlan);
  assert.equal(Object.keys(before.works).length,0);assert.equal(Object.keys(after.works).length,1);
  const version=after.works[result.workId].versions.find(v=>v.version===result.version);
  assert.deepEqual(version.snapshot,f.snapshot);
  await f.reserve();assert.equal(Object.keys((await f.state()).works).length,1);
});
test('original reservation accepts relocated runtime and font paths while preserving content identity',async t=>{
  const f=await derivedReservationFixture(t);
  f.record.selection.runtime={ffmpeg:{path:'/Volumes/old-app/ffmpeg',sha256:'a'.repeat(64)},
    ffprobe:{path:'/Volumes/old-app/ffprobe',sha256:'b'.repeat(64)}};
  Object.assign(f.record.selection.selected.fonts[0],{path:'/Volumes/old-app/saved-font.otf',faceIndex:0,family:'Saved',style:'Regular'});
  f.record.intentDigest=selectionStore.digest(f.record.selection);
  await f.store.update(f.record.ownerKey,()=>{},state=>{
    state.preparations[selectionStore.digest(f.record.operationId)]=structuredClone(f.record);
  });
  f.snapshot.runtime=structuredClone(f.record.selection.runtime);
  for(const [role,pin] of Object.entries(f.snapshot.runtime))pin.path='/Applications/current-app/'+role;
  f.snapshot.fonts=structuredClone(f.record.selection.selected.fonts);
  f.snapshot.fonts[0].path='/Applications/current-app/saved-font.otf';
  const before=await f.state();
  for(const mutate of [
    value=>{value.runtime.ffmpeg.sha256='c'.repeat(64);},
    value=>{value.runtime.ffprobe=value.runtime.ffmpeg;},
    value=>{delete value.runtime.ffprobe;},
    value=>{value.runtime.other=structuredClone(value.runtime.ffprobe);},
    value=>{value.fonts[0].sha256='c'.repeat(64);},
    value=>{value.fonts[0].fontId='another-font';},
    value=>{value.fonts[0].faceIndex=1;},
    value=>{value.fonts=[];},
  ]){
    const changed=structuredClone(f.snapshot);mutate(changed);
    await assert.rejects(f.reserve(changed),{code:'ASR_SELECTION_CHANGED'});
    assert.deepEqual(await f.state(),before);
  }
  const result=await f.reserve(),after=await f.state();
  const original=before.preparations[selectionStore.digest(f.record.operationId)],saved=after.preparations[selectionStore.digest(f.record.operationId)];
  for(const key of ['selection','selectionPlan','attempts','intentDigest'])assert.deepEqual(saved[key],original[key]);
  assert.equal(saved.render.workId,result.workId);assert.equal(saved.render.version,result.version);
  assert.deepEqual(after.works[result.workId].versions.find(v=>v.version===result.version).snapshot,f.snapshot);
  await f.reserve();assert.equal(Object.keys((await f.state()).works).length,1);
});
test('reservation keeps selected-range dialogue binding while excluding cover planning metadata',async t=>{
  const f=await derivedReservationFixture(t,{speech:true}),plan=f.record.selectionPlan;
  const content=f.record.attempts[0].result.content;
  plan.dialogue={task:f.record.task,operationId:f.record.operationId,
    sourceSha256:f.record.selection.selected.source.sha256,wavSha256:content.wav.sha256,
    coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',coverage:'selected-ranges',corrections:[],
    sentences:[{firstWordIndex:0,lastWordIndex:0}]};
  plan.platformCopy={douyin:{title:'本片主题',description:'依据最终保留内容撰写的发布正文'}};
  f.snapshot.content.platformCopy=structuredClone(plan.platformCopy);
  f.snapshot.dialoguePlan={attemptId:plan.attemptId,transcriptSha256:plan.transcriptSha256,
    ranges:structuredClone(plan.ranges),reason:plan.reason,dialogue:structuredClone(plan.dialogue)};
  await f.store.update(f.record.ownerKey,()=>{},state=>{
    state.preparations[selectionStore.digest(f.record.operationId)]=structuredClone(f.record);
  });
  const before=await f.state();
  for(const mutate of [
    snapshot=>{snapshot.dialoguePlan.ranges[0].endSeconds=3;},
    snapshot=>{snapshot.dialoguePlan.dialogue.sentences[0].lastWordIndex=1;},
    snapshot=>{snapshot.dialoguePlan.dialogue.coverage='all-words';},
    snapshot=>{snapshot.dialoguePlan.dialogue.sourceSha256='0'.repeat(64);},
    snapshot=>{snapshot.content.platformCopy.douyin.description='未经原计划确认的改动';},
  ]) {
    const changed=structuredClone(f.snapshot);mutate(changed);
    await assert.rejects(f.reserve(changed),{code:'ASR_SELECTION_CHANGED'});
    assert.deepEqual(await f.state(),before);
  }
  const result=await f.reserve(),after=await f.state();
  const version=after.works[result.workId].versions.find(item=>item.version===result.version);
  assert.deepEqual(version.snapshot.dialoguePlan,f.snapshot.dialoguePlan);
  assert.deepEqual(version.snapshot.content.platformCopy,plan.platformCopy);
  assert.equal(version.snapshot.dialoguePlan.dialogue.coverage,'selected-ranges');
  assert.deepEqual(after.preparations[selectionStore.digest(f.record.operationId)].selectionPlan,plan,
    'cover stays planning metadata; the raw preparation is not rewritten');
});

test('derived reservation rejects changed copy/frame/styles/clock and cannot promote unresolved visual speech',async t=>{
  for(const kind of ['title','frame','style','clock','visual'])await t.test(kind,async t=>{
    const f=await derivedReservationFixture(t,{speech:kind!=='visual'}),before=await f.state(),snapshot=structuredClone(f.snapshot);
    if(kind==='title')snapshot.content.title='caller invented title';
    if(kind==='frame')snapshot.source.frameSeconds=2;
    if(kind==='style')snapshot.styles.covers.vertical.title.size=99;
    if(kind==='clock')snapshot.ingest.clock.durationSeconds=99;
    await assert.rejects(f.reserve(snapshot),{code:kind==='visual'?'SELECTION_VISUAL_SPEECH_REQUIRED':'ASR_SELECTION_CHANGED'});
    assert.deepEqual(await f.state(),before,'rejected snapshot allocates no work/version and changes no saved evidence');
  });
});

// R8 controlled ledger records exercise append/freeze rules, not real native
// calls, lost-parent recovery, offload eligibility or a model choosing request.
function representedFrameFixture() {
  const f=framePlanFixture(),evidence=f.record.attempts[0].frameEvidence;
  delete evidence.planUse;delete f.frame.presentation;
  f.frame.additionalPresentations=[{parentCallId:'second-frames-parent'}];
  return {...f,evidence,attempt:f.record.attempts[0]};
}
function settleFramePresentation(frame,index=0,seq=31) {
  const entry=frame.additionalPresentations[index];
  entry.readImage={...structuredClone(frame.readImage),callId:'additional-image-'+index,parentCallId:entry.parentCallId};
  entry.presentation={parentResultSeq:seq,imageIndex:0};
}
test('additional presentation history has no execution-count cap',()=>{
  const f=representedFrameFixture(),validate=(next,previous)=>selectionStore.validateFrameEvidence(f.record,f.attempt,next,previous);
  const original=structuredClone(f.evidence);delete original.frames[0].additionalPresentations;
  assert.doesNotThrow(()=>validate(f.evidence,original));
  const pending=structuredClone(f.evidence);
  f.frame.additionalPresentations.push({parentCallId:'third-frames-parent'});
  assert.doesNotThrow(()=>validate(f.evidence,pending));
  assert.doesNotThrow(()=>validate(structuredClone(f.evidence),f.evidence),'same-parent replay retains the same slot');
  const atCap=structuredClone(f.evidence);
  f.frame.additionalPresentations.push({parentCallId:'fourth-frames-parent'});
  assert.doesNotThrow(()=>validate(f.evidence,atCap));
});
test('presentation history does not override the real frame operation and attempt',async t=>{
  const changes={
    originalParent:f=>f.frame.additionalPresentations[0].parentCallId=f.frame.readImage.parentCallId,
    repeatedParent:f=>f.frame.additionalPresentations.push(structuredClone(f.frame.additionalPresentations[0])),
    childWithoutParent:f=>delete f.frame.additionalPresentations[0].parentCallId,
    missingOriginalRead:f=>delete f.frame.readImage,
    wrongReadParent:f=>{settleFramePresentation(f.frame);f.frame.additionalPresentations[0].readImage.parentCallId='unrelated-parent';},
    sameChild:f=>{settleFramePresentation(f.frame);f.frame.additionalPresentations[0].readImage.callId=f.frame.readImage.callId;},
    presentationWithoutRead:f=>f.frame.additionalPresentations[0].presentation={parentResultSeq:31,imageIndex:0},
    inventedStatus:f=>f.frame.additionalPresentations[0].status='NOT_STARTED',
    invalidImage:f=>{settleFramePresentation(f.frame);f.frame.additionalPresentations[0].readImage.attachment.bytes=0;},
    wrongAttempt:f=>f.attempt.attemptId='other-attempt',
    wrongOperation:f=>f.record.operationId='other-operation'
  };
  for(const [name,change] of Object.entries(changes))await t.test(name,()=>{
    const f=representedFrameFixture();change(f);
    if(['wrongAttempt','wrongOperation'].includes(name))
      assert.throws(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,f.evidence),{code:'SELECTION_FRAME_EVIDENCE_INVALID'});
    else assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,f.evidence));
  });
});
test('presentation history may be completed or reordered without changing frame content',async t=>{
  const f=representedFrameFixture(),pending=structuredClone(f.evidence);
  settleFramePresentation(f.frame);
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,f.evidence,pending));
  const settled=structuredClone(f.evidence);
  for(const change of [
    e=>delete e.frames[0].additionalPresentations,
    e=>e.frames[0].additionalPresentations.splice(0,1),
    e=>e.frames[0].additionalPresentations[0].parentCallId='replacement-parent',
    e=>delete e.frames[0].additionalPresentations[0].readImage,
    e=>delete e.frames[0].additionalPresentations[0].presentation,
    e=>e.frames[0].additionalPresentations[0].readImage.callId='replacement-child',
    e=>e.frames[0].additionalPresentations[0].presentation.imageIndex=1
  ]){
    const changed=structuredClone(settled);change(changed);
    assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,changed,settled));
  }
  f.frame.additionalPresentations.push({parentCallId:'third-frames-parent'});
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,f.evidence,settled));
  const two=structuredClone(f.evidence),swapped=structuredClone(two);swapped.frames[0].additionalPresentations.reverse();
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,swapped,two));
});
test('legacy plan-use markers do not freeze later presentation history',()=>{
  const f=representedFrameFixture();settleFramePresentation(f.frame);
  f.frame.additionalPresentations.push({parentCallId:'third-frames-parent'});
  const beforePlan=structuredClone(f.evidence);
  f.evidence.planUse={callId:'original-plan-call',assistantMessageSeq:40};
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,f.evidence,beforePlan));
  assert.doesNotThrow(()=>selectionStore.validateSelectionPlan(f.record,f.plan));
  const frozen=structuredClone(f.evidence);
  assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,structuredClone(frozen),frozen));
  for(const change of [
    e=>e.frames[0].presentation={parentResultSeq:30,imageIndex:0},
    e=>settleFramePresentation(e.frames[0],1,32),
    e=>e.frames[0].additionalPresentations[1].readImage={...structuredClone(e.frames[0].readImage),callId:'late-child',parentCallId:'third-frames-parent'},
    e=>delete e.planUse,
    e=>e.planUse.assistantMessageSeq=41
  ]){
    const changed=structuredClone(frozen);change(changed);
    assert.doesNotThrow(()=>selectionStore.validateFrameEvidence(f.record,f.attempt,changed,frozen));
  }
  const late=representedFrameFixture();settleFramePresentation(late.frame,0,41);
  late.evidence.planUse={callId:'original-plan-call',assistantMessageSeq:40};
  assert.doesNotThrow(()=>selectionStore.validateSelectionPlan(late.record,late.plan));
});
test('private ledger reload allows presentation updates without rewriting ASR or selection',async t=>{
  const f=await framePersistenceFixture(t),original=structuredClone(f.evidence);
  const {frame:receiptFrame}=framePlanFixture();
  f.evidence.frames[0].readImage=structuredClone(receiptFrame.readImage);
  await f.update(f.evidence);
  f.evidence.frames[0].additionalPresentations=[{parentCallId:'second-frames-parent'}];
  await f.update(f.evidence);
  const pending=await f.read();
  assert.deepEqual(pending.attempts[0].frameEvidence,f.evidence);
  assert.equal(pending.attempts[0].frameEvidence.frames[0].additionalPresentations[0].readImage,undefined);
  settleFramePresentation(f.evidence.frames[0]);
  await f.update(f.evidence);
  f.evidence.planUse={callId:'original-plan-call',assistantMessageSeq:40};
  await f.update(f.evidence);
  const frozen=await f.read();
  const late=structuredClone(f.evidence);late.frames[0].presentation={parentResultSeq:30,imageIndex:0};
  await f.update(late);
  assert.deepEqual((await f.read()).attempts[0].frameEvidence,late);
  assert.deepEqual(frozen.selection,f.begun.selection);
  assert.equal(frozen.intentDigest,f.begun.intentDigest);
  for(const key of ['status','stage','errorCode','hostAdopted','result','evidence'])
    assert.deepEqual(frozen.attempts[0][key],f.begun.attempts[0][key]);
  assert.deepEqual(frozen.attempts[0].frameEvidence.frames[0].png,original.frames[0].png);
  assert.equal(frozen.render,null);assert.equal(frozen.selectionPlan,undefined);
});


const r10IdentityVectors={"fixtures":[{"id":"transcript_unicode","mode":"final","snapshot":{"ownerKey":"fixture-owner","sessionId":"fixture-session","taskId":"fixture-task","operationId":"fixture-operation"},"source":{"path":"/fixture/\u4e3b\u89c6\u9891.mp4","sha256":"1111111111111111111111111111111111111111111111111111111111111111","kind":"video"},"basis":"TRANSCRIPT_WORDS","transcripts":[{"path":"/fixture/transcript-1.json","sha256":"2222222222222222222222222222222222222222222222222222222222222222"},{"path":"/fixture/transcript-2.json","sha256":"3333333333333333333333333333333333333333333333333333333333333333"}],"wav":{"path":"/fixture/source.wav","sha256":"4444444444444444444444444444444444444444444444444444444444444444"},"effectiveSourceUnits":[{"text":"\u6e29\u5ea63.5\u2103\u3002\nHello, \"world\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\end","start":0,"end":1.25},{"text":"\uff01","start":1.25,"end":2.5}]},{"id":"authored_layers","mode":"final","snapshot":{"ownerKey":"fixture-owner","sessionId":"fixture-session","taskId":"fixture-task","operationId":"fixture-operation"},"source":{"path":"/fixture/\u4e3b\u89c6\u9891.mp4","sha256":"1111111111111111111111111111111111111111111111111111111111111111","kind":"video"},"basis":"AUTHORED_CUES","effectiveSourceUnits":[{"text":"\u4f60\u597d\uff0c\nHello!","start":1.25,"end":2.5,"layers":[{"trackId":"zh","text":"\u4f60\u597d\uff0c","layout":{"x":0.5,"y":0.8,"fontSizePx":32,"color":"#FFFFFF","maxLines":2,"maxCharsPerLine":18,"lineSpacingPx":0,"align":"center"}},{"trackId":"en","text":"Hello!","layout":{"x":0.5,"y":0.9}}]}]},{"id":"real_revision_effective_text","mode":"final","snapshot":{"ownerKey":"fixture-owner","sessionId":"fixture-session","taskId":"fixture-task","operationId":"fixture-operation"},"source":{"path":"/fixture/\u4e3b\u89c6\u9891.mp4","sha256":"1111111111111111111111111111111111111111111111111111111111111111","kind":"video"},"basis":"TRANSCRIPT_WORDS","transcripts":[{"path":"/fixture/transcript-1.json","sha256":"2222222222222222222222222222222222222222222222222222222222222222"},{"path":"/fixture/transcript-2.json","sha256":"3333333333333333333333333333333333333333333333333333333333333333"}],"wav":{"path":"/fixture/source.wav","sha256":"4444444444444444444444444444444444444444444444444444444444444444"},"effectiveSourceUnits":[{"text":"\u4e09\u70b9\u4e94","start":0,"end":1.25},{"text":"\uff01","start":1.25,"end":2.5}],"subtitleRevision":{"originalMaster":{"path":"/fixture/\u4e3b\u89c6\u9891.mp4","sha256":"1111111111111111111111111111111111111111111111111111111111111111"},"baseTranscriptRefs":[{"path":"/fixture/transcript-1.json","sha256":"2222222222222222222222222222222222222222222222222222222222222222"},{"path":"/fixture/transcript-2.json","sha256":"3333333333333333333333333333333333333333333333333333333333333333"}],"replacements":[{"wordIndex":0,"text":"\u4e09\u70b9\u4e94"}]}},{"id":"authored_no_unicode_normalization","mode":"final","snapshot":{"ownerKey":"fixture-owner","sessionId":"fixture-session","taskId":"fixture-task","operationId":"fixture-operation"},"source":{"path":"/fixture/\u4e3b\u89c6\u9891.mp4","sha256":"1111111111111111111111111111111111111111111111111111111111111111","kind":"video"},"basis":"AUTHORED_CUES","effectiveSourceUnits":[{"text":"e\u0301","start":0,"end":0.1},{"text":"\u00e9","start":0.1,"end":0.2}]},{"id":"preview_without_operation","mode":"preview","snapshot":{"ownerKey":"fixture-owner","sessionId":"fixture-session","taskId":"fixture-task"},"source":{"path":"/fixture/\u4e3b\u89c6\u9891.mp4","sha256":"1111111111111111111111111111111111111111111111111111111111111111","kind":"video"},"basis":"TRANSCRIPT_WORDS","transcripts":[{"path":"/fixture/transcript-1.json","sha256":"2222222222222222222222222222222222222222222222222222222222222222"},{"path":"/fixture/transcript-2.json","sha256":"3333333333333333333333333333333333333333333333333333333333333333"}],"wav":{"path":"/fixture/source.wav","sha256":"4444444444444444444444444444444444444444444444444444444444444444"},"effectiveSourceUnits":[{"text":"\u6e29\u5ea63.5\u2103\u3002\nHello, \"world\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\end","start":0,"end":1.25},{"text":"\uff01","start":1.25,"end":2.5}]}],"vectors":[{"id":"transcript_unicode","units":[{"json":"[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u6e29\u5ea63.5\u2103\u3002\\nHello, \\\"world\\\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\\\end\",\"0000000000000000\",\"3ff4000000000000\",null]","sha256":"d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3"},{"json":"[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\uff01\",\"3ff4000000000000\",\"4004000000000000\",null]","sha256":"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15"}],"binding":{"json":"[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"TRANSCRIPT_WORDS\",[[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[\"/fixture/source.wav\",\"4444444444444444444444444444444444444444444444444444444444444444\"]],null,[\"d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3\",\"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15\"]]","sha256":"06cff24842bfc8fd2ee448483ea9e026f9c2d02748d4e221a259f421a6aaca3e"}},{"id":"authored_layers","units":[{"json":"[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u4f60\u597d\uff0c\\nHello!\",\"3ff4000000000000\",\"4004000000000000\",[[\"zh\",\"\u4f60\u597d\uff0c\",[\"3fe0000000000000\",\"3fe999999999999a\",\"4040000000000000\",\"#FFFFFF\",\"4000000000000000\",\"4032000000000000\",\"0000000000000000\",\"center\"]],[\"en\",\"Hello!\",[\"3fe0000000000000\",\"3feccccccccccccd\",null,null,null,null,null,null]]]]","sha256":"7431f22258d8a3546d42d118a0dde7f682d98f9b3611bed75e40d1cdc8818733"}],"binding":{"json":"[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"AUTHORED_CUES\",null,null,[\"7431f22258d8a3546d42d118a0dde7f682d98f9b3611bed75e40d1cdc8818733\"]]","sha256":"8fc19c3d6f5d8a7cb05d429b66a5b7c434211d2b5df0180472aaa13fd6b34369"}},{"id":"real_revision_effective_text","units":[{"json":"[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u4e09\u70b9\u4e94\",\"0000000000000000\",\"3ff4000000000000\",null]","sha256":"a7ab7e66f25209de575fb06de66f64f3a9d30cd462a3539c3baf47c5de4c4916"},{"json":"[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\uff01\",\"3ff4000000000000\",\"4004000000000000\",null]","sha256":"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15"}],"binding":{"json":"[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"TRANSCRIPT_WORDS\",[[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[\"/fixture/source.wav\",\"4444444444444444444444444444444444444444444444444444444444444444\"]],[[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\"],[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[[\"0\",\"\u4e09\u70b9\u4e94\"]]],[\"a7ab7e66f25209de575fb06de66f64f3a9d30cd462a3539c3baf47c5de4c4916\",\"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15\"]]","sha256":"7446f7d0459522df93f5d7ba1e6ee2870a8906dc7ff48efcf3ec9d1e57b422e8"}},{"id":"authored_no_unicode_normalization","units":[{"json":"[\"huizuo-subtitle-display-unit.v1\",\"0\",\"e\u0301\",\"0000000000000000\",\"3fb999999999999a\",null]","sha256":"7beed9ad5f4235d9643b084d12cf5409e9654e89b61cef04ea7c6ff639b3e8d2"},{"json":"[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\u00e9\",\"3fb999999999999a\",\"3fc999999999999a\",null]","sha256":"6b22c55abb39e3bc295f5a3ea954149ec2e35b2ba1ac3132eb53b4bd2ad9f411"}],"binding":{"json":"[\"huizuo-subtitle-display-binding.v1\",\"final\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",\"fixture-operation\",[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"AUTHORED_CUES\",null,null,[\"7beed9ad5f4235d9643b084d12cf5409e9654e89b61cef04ea7c6ff639b3e8d2\",\"6b22c55abb39e3bc295f5a3ea954149ec2e35b2ba1ac3132eb53b4bd2ad9f411\"]]","sha256":"8cb7300e161b5a3b6d91c5978ea752c09d1942c0e649715c767203ea75b0bf34"}},{"id":"preview_without_operation","units":[{"json":"[\"huizuo-subtitle-display-unit.v1\",\"0\",\"\u6e29\u5ea63.5\u2103\u3002\\nHello, \\\"world\\\" \ud83d\udc4b\u2028\u7b2c\u4e8c\u884c\\\\end\",\"0000000000000000\",\"3ff4000000000000\",null]","sha256":"d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3"},{"json":"[\"huizuo-subtitle-display-unit.v1\",\"1\",\"\uff01\",\"3ff4000000000000\",\"4004000000000000\",null]","sha256":"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15"}],"binding":{"json":"[\"huizuo-subtitle-display-binding.v1\",\"preview\",\"fixture-owner\",\"fixture-session\",\"fixture-task\",null,[\"/fixture/\u4e3b\u89c6\u9891.mp4\",\"1111111111111111111111111111111111111111111111111111111111111111\",\"video\"],\"TRANSCRIPT_WORDS\",[[[\"/fixture/transcript-1.json\",\"2222222222222222222222222222222222222222222222222222222222222222\"],[\"/fixture/transcript-2.json\",\"3333333333333333333333333333333333333333333333333333333333333333\"]],[\"/fixture/source.wav\",\"4444444444444444444444444444444444444444444444444444444444444444\"]],null,[\"d9b6504010501dbefb3f2d70874584f282e1766881acd1120c8fd2f7a0a075f3\",\"a889a7859b2270525b076af2a9874fb6c183aaaf732c63de014adaaf8ae57f15\"]]","sha256":"5346e44476e2c2db8b33e908d5bcd5ffee912aaf1681cb76871ac38ae29c33d7"}}]};


// R10 private source-identity builder. These controlled semantic inputs do not
// stand in for source-file validation, original-human authority or rendering.
function r10Request(f) {
  return {mode:f.mode,snapshot:structuredClone(f.snapshot),source:structuredClone(f.source),
    content:f.basis==='TRANSCRIPT_WORDS'
      ? {transcripts:structuredClone(f.transcripts),wav:structuredClone(f.wav)}
      : {subtitleCues:structuredClone(f.effectiveSourceUnits)},
    ...(f.subtitleRevision?{subtitleRevision:structuredClone(f.subtitleRevision)}:{})};
}
function r10Display(source) {
  return source.map(u=>({text:u.text,...(u.layers?{layers:u.layers.map(l=>({trackId:l.trackId,text:l.text}))}:{})}));
}
test('R10 private display identity: fixed cross-language vectors and source immutability',()=>{
  assert.equal(typeof selectionStore.subtitleDisplayProjection,'function');
  for(const [i,f] of r10IdentityVectors.fixtures.entries()){
    const request=r10Request(f),source=structuredClone(f.effectiveSourceUnits),display=r10Display(source);
    const before=structuredClone({request,source,display});
    const got=selectionStore.subtitleDisplayProjection(request,source,display);
    assert.deepEqual(got.units.map(u=>u.sourceSha256),r10IdentityVectors.vectors[i].units.map(u=>u.sha256));
    assert.equal(got.bindingSha256,r10IdentityVectors.vectors[i].binding.sha256);
    assert.deepEqual({request,source,display},before);
    assert.deepEqual(got.units.map(u=>u.sourceIndex),source.map((_,n)=>n));
    got.units[0].text='changed output';
    assert.deepEqual({request,source,display},before,'output aliases neither semantic source nor display input');
  }
});
test('R10 private display identity: display changes outer identity while source binding stays fixed',()=>{
  assert.equal(typeof selectionStore.subtitleDisplayProjection,'function');
  const f=r10IdentityVectors.fixtures[0],r=r10Request(f),u=structuredClone(f.effectiveSourceUnits),d=r10Display(u);
  const a=selectionStore.subtitleDisplayProjection(r,u,d);
  d[0].text='温度三点五度';d[1].text='';
  const b=selectionStore.subtitleDisplayProjection(r,u,d);
  assert.equal(a.bindingSha256,b.bindingSha256);
  assert.notEqual(selectionStore.digest({subtitleDisplay:a}),selectionStore.digest({subtitleDisplay:b}));
  assert.equal(b.units[1].text,'');assert.equal(b.units.length,u.length);
  u[0].start=-0;
  assert.equal(selectionStore.subtitleDisplayProjection(r,u,d).bindingSha256,b.bindingSha256);
  r.snapshot.operationId='different-operation';
  assert.notEqual(selectionStore.subtitleDisplayProjection(r,u,d).bindingSha256,b.bindingSha256);
});
test('R10 private display identity: malformed coverage layout revision and Unicode reject',()=>{
  assert.equal(typeof selectionStore.subtitleDisplayProjection,'function');
  const reject=(i,mutate)=>{
    const f=r10IdentityVectors.fixtures[i],r=r10Request(f),u=structuredClone(f.effectiveSourceUnits),d=r10Display(u);
    mutate(r,u,d);assert.throws(()=>selectionStore.subtitleDisplayProjection(r,u,d),{code:'SUBTITLE_DISPLAY_INVALID'});
  };
  for(const mutate of [
    (r,u,d)=>d.pop(),(r,u,d)=>d.push({text:'extra'}),(r,u,d)=>d[0].sourceIndex=0,
    (r,u,d)=>d[0].text='\ud800',(r,u,d)=>u[0].text='\udfff',
    (r,u,d)=>u[0].start=NaN,(r,u,d)=>u[0].end=Infinity,(r,u,d)=>u[0].start=true,
    (r,u,d)=>u[0].end=-1,(r,u,d)=>d[0].text='😀'.repeat(4097),
    (r,u,d)=>delete r.snapshot.operationId,(r,u,d)=>r.content.wav.sha256='wrong',
    (r,u,d)=>d[0].layers=[],
  ])reject(0,mutate);
  reject(1,(r,u,d)=>d[0].layers.reverse());
  reject(1,(r,u,d)=>d[0].layers[0].x=0.5);
  reject(1,(r,u,d)=>d[0].text='does not match layers');
  reject(1,(r,u,d)=>u[0].layers[0].layout.x=NaN);
  reject(1,(r,u,d)=>r.content.wav={path:'/fake',sha256:'a'.repeat(64)});
  reject(1,(r,u,d)=>u[0].text='source mismatch');
  reject(2,(r,u,d)=>r.subtitleRevision.replacements[0].text='unapplied revision');
  reject(2,(r,u,d)=>r.subtitleRevision.baseTranscriptRefs.reverse());
  reject(2,(r,u,d)=>r.subtitleRevision.replacements.push({...r.subtitleRevision.replacements[0]}));
  reject(2,(r,u,d)=>r.subtitleRevision.originalMaster.sha256='a'.repeat(64));
});
test('R10 private display identity: layer layout and absent optional values remain source identities',()=>{
  assert.equal(typeof selectionStore.subtitleDisplayProjection,'function');
  const f=r10IdentityVectors.fixtures[1],r=r10Request(f),u=structuredClone(f.effectiveSourceUnits),d=r10Display(u);
  d[0]={text:'\nHello',layers:[{trackId:'zh',text:''},{trackId:'en',text:'Hello'}]};
  const a=selectionStore.subtitleDisplayProjection(r,u,d);
  assert.equal(a.units[0].text,'\nHello');assert.equal(a.units[0].layers[0].text,'');
  u[0].layers[1].layout.lineSpacingPx=0;r.content.subtitleCues=structuredClone(u);
  const b=selectionStore.subtitleDisplayProjection(r,u,d);
  assert.notEqual(a.units[0].sourceSha256,b.units[0].sourceSha256);
  assert.notEqual(a.bindingSha256,b.bindingSha256);
});

test('R10 private display identity: sparse semantic or display arrays and null layout cannot bind',()=>{
  const f=r10IdentityVectors.fixtures[0];
  for(const which of ['source','display']){
    const r=r10Request(f),u=structuredClone(f.effectiveSourceUnits),d=r10Display(u);
    delete (which==='source'?u:d)[1];
    assert.throws(()=>selectionStore.subtitleDisplayProjection(r,u,d),{code:'SUBTITLE_DISPLAY_INVALID'});
  }
  const l=r10IdentityVectors.fixtures[1],r=r10Request(l),u=structuredClone(l.effectiveSourceUnits),d=r10Display(u);
  u[0].layers[1].layout=null;r.content.subtitleCues=structuredClone(u);
  assert.throws(()=>selectionStore.subtitleDisplayProjection(r,u,d),{code:'SUBTITLE_DISPLAY_INVALID'});
});


// Only the default text semantics here; human exceptions, file reads and
// intent/reserve consumers are separate required integration checks.
test('visible text semantics: Owner sentence-ending punctuation policy preserves numbers and symbols',async t=>{
 const cases=[
  ['你好，世界。','你好，世界'],['Hello, world?','Hello, world'],
  ['温度-3.5°C，完成3/5，80%，速度10m/s。','温度-3.5°C，完成3/5，80%，速度10m/s'],
  ["I can't visit the U.S. today.","I can't visit the U.S. today"],
  ['你好？！','你好！'],['A/B: C++','A/B: C++'],['1,000','1,000'],['v3.5','v3.5'],
  ['你好。\n下一行？','你好\n下一行'],['百分比80%','百分比80%'],['完成12/25。','完成12/25'],
  ['10-12。','10-12'],['3.5.','3.5'],['a.b','a.b'],['Hello,world','Hello,world'],
  ['1，０００','1，０００'],['“你好？”','“你好”'],['测试：80%。','测试：80%'],
  ['foo@example.com','foo@example.com'],["it's ready", "it's ready"],['！','！'],['……','……'],
 ];
 for(const [raw,expected] of cases)await t.test(raw,()=>assert.equal(selectionStore.displayTextWithoutPunctuation(raw),expected));
});
test('visible text semantics: invalid Unicode controls and overflow remain rejected',()=>{
 for(const raw of ['😀'.repeat(4097),'\ud800','a\rb',null])
  assert.throws(()=>selectionStore.displayTextWithoutPunctuation(raw),{code:'VISIBLE_TEXT_MEANING_UNVERIFIED'});
});

test('display reserve consumer: independently derives projection before synchronous CAS',async t=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('  async function reserveExecution('),end=source.indexOf('  async function readFactFile(',start);
 assert.ok(start>=0&&end>start);
 const factory=new Function('capture','shape','text','HASH','fail','json','digest','sameTask','isAbsolute','selectedRenderInputs','asrReview','authorize','reservation','object','stamp','now','randomUUID','grant',
  source.slice(start,end)+'\nreturn reserveExecution;');
 const sha=selectionStore.digest;
 for(const kind of ['valid','altered-display','altered-title','altered-label','forged-raw-pin','changed-file','changed-preparation','changed-reader','changed-body','legacy-replay','display-replay','cover-replay'])await t.test(kind,async()=>{
  const task={sessionId:'s',taskId:'t'},op='same-operation',raw={title:'标题！',subtitleCues:[{text:'你好，',start:0,end:1}]};
  const selected={source:{kind:'video',path:'/original.mp4',sha256:'a'.repeat(64)},content:raw,styles:{},fonts:[]};
  const display={schemaVersion:1,basis:'AUTHORED_CUES',bindingSha256:'b'.repeat(64),units:[{sourceIndex:0,sourceSha256:'c'.repeat(64),text:'你好'}]};
  const expected={...structuredClone(raw),title:'标题'},wav={path:'/original.wav',sha256:'d'.repeat(64)};
  const attempt={hostAdopted:true,status:'TRANSCRIBED_NOT_QC',evidence:{original:true},result:{content:{transcriptRefs:[],wav}}};
  const preparation={task,cwd:'/cwd',cancelled:false,attempts:[attempt],selection:{selected,rendererIdentity:{},runtime:{},request:{targets:[]}}};
  const snapshot={task,source:selected.source,styles:{},fonts:[],content:expected,rendererIdentity:{},runtime:{},targets:[],draftRefs:[],asr:attempt.evidence,subtitleDisplay:display};
  if(kind==='altered-display')snapshot.subtitleDisplay={...display,units:[{...display.units[0],text:'tampered'}]};
  if(kind==='altered-title')snapshot.content={...expected,title:'forged'};
  if(kind==='legacy-replay'){snapshot.content={...raw,transcripts:[],wav};delete snapshot.subtitleDisplay;}
  if(kind==='cover-replay')delete snapshot.subtitleDisplay;
  const input={task,operationId:op,kind:'make',title:kind==='altered-label'?'forged-label':snapshot.content.title,requestDigest:sha(snapshot),snapshot};
  if(kind==='forged-raw-pin')input.identities={displayOriginalContentSha256:sha(raw)};
  const replay=['legacy-replay','display-replay','cover-replay'].includes(kind);
  const state={preparations:{[sha(op)]:preparation},operations:replay?{[sha(op)]:{digest:sha(input),workId:'w',version:1}}:{},works:{w:{workId:'w',task,cwd:'/cwd',versions:replay?[{version:1,snapshot:structuredClone(snapshot)}]:[]}},days:{}};
  if(kind==='cover-replay')state.works.w.versions[0].identities={displayOriginalContentSha256:sha(raw)};
  let reads=0,writes=0,asserts=0,checks=0,readBody;
  const bindings={capabilities:async()=>({rendererIdentity:{}}),async readTaskDisplayInputs(request,captured,options){
   reads++;readBody=structuredClone(request);await options.assertCurrent();
   if(kind==='changed-body')input.snapshot.content.title='changed-after-await';
   return {content:structuredClone(expected),subtitleDisplay:structuredClone(display),check(){checks++;},
    async assertCurrent(){asserts++;if(kind==='changed-file')throw Error('file-drift');if(kind==='changed-preparation')preparation.cancelled=true;
     if(kind==='changed-reader')bindings.readTaskDisplayInputs=async()=>null;}};
  }};
  const auth={bindings,captured:{},ownerKey:'owner',check(){},session(){return {cwd:'/cwd'};},
   store:{async read(){return structuredClone(state);},async update(owner,check,fn){writes++;check();const result=fn(state);assert.equal(typeof result?.then,'undefined','CAS callback stays synchronous');return result;}}};
  const run=factory(()=>auth,()=>{},x=>typeof x==='string'&&!!x,/^[a-f0-9]{64}$/,code=>{throw Error(code);},structuredClone,sha,(a,b)=>sha(a)===sha(b),x=>x.startsWith('/'),p=>structuredClone(p.selection.selected),()=>{},()=>{},(work,version,replayed)=>({replayed:!!replayed}),x=>x&&typeof x==='object',()=>({localDate:'2026-10-24'}),()=>0,()=> 'reservation',()=>{});
  if(['valid','legacy-replay','display-replay','cover-replay'].includes(kind)){
   assert.deepEqual(await run(input,undefined,new AbortController().signal),{replayed:replay});
   if(kind==='valid')assert.equal(state.works.w.versions[0].identities.displayOriginalContentSha256,sha(raw));
   if(kind==='valid'){assert.equal(reads,1);assert.ok(asserts&&checks);assert.deepEqual(readBody.content,raw,'reserve retains original authored cues without ASR analysis files');}
   else assert.equal(reads,0,'historical same-operation replay stays frozen');
  }else{
   await assert.rejects(run(input,undefined,new AbortController().signal),/DISPLAY_|ASR_|file-drift|OPERATION_/);
   assert.ok(reads>0,'candidate projection must not bypass independent read');
  }
 });
});

test('display reserve consumer: receipt comparison binds full display and inherited raw preparation remains immutable',async()=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const line=source.split('\n').find(line=>line.includes("for(const key of ['source','content','editing','runtime','subtitleRevision'"));
 assert.ok(line);
 const compare=new Function('request','version','fact','digest',line);
 const display={units:[{sourceIndex:0,text:'visible'}]},snapshot={content:{title:'visible'},subtitleDisplay:display};
 assert.throws(()=>compare({...snapshot,subtitleDisplay:{units:[]}}, {snapshot},v=>{if(!v)throw Error('facts')},selectionStore.digest),/facts/);
 const start=source.indexOf('    const selected=selectedRenderInputs(record),source=selected.source,'),end=source.indexOf('    const sourceBinding=',start);
 assert.ok(start>=0&&end>start);
 const inherited=new Function('record','attempt','original','selectedRenderInputs','digest','fail',source.slice(start,end));
 const content={title:'raw！',subtitle:'raw，',transcripts:[],wav:{path:'/wav',sha256:'a'.repeat(64)}};
 const record={selection:{selected:{source:{path:'/source'},content:{title:content.title,subtitle:content.subtitle}}}},attempt={result:{content:{transcriptRefs:[],wav:content.wav}}};
 const original={snapshot:{source:{path:'/source'},content:{...content,title:'raw',subtitle:'raw'},subtitleDisplay:display},identities:{displayOriginalContentSha256:selectionStore.digest(content)}};
 assert.doesNotThrow(()=>inherited(record,attempt,original,r=>structuredClone(r.selection.selected),selectionStore.digest,c=>{throw Error(c)}));
 delete original.snapshot.subtitleDisplay;
 assert.doesNotThrow(()=>inherited(record,attempt,original,r=>structuredClone(r.selection.selected),selectionStore.digest,c=>{throw Error(c)}));
 original.identities.displayOriginalContentSha256='b'.repeat(64);
 assert.throws(()=>inherited(record,attempt,original,r=>structuredClone(r.selection.selected),selectionStore.digest,c=>{throw Error(c)}),/ASR_SELECTION_CHANGED/);
});


test('file redo inherits pinned authored cues without requiring analysis files and retains legacy ASR records',async t=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('  function sameAsrInputs('),end=source.indexOf('  async function failureObservation(',start);
 const sha=selectionStore.digest,fail=code=>{throw Object.assign(Error(code),{code});};
 const inherit=new Function('digest','asrReview','sameTask','selectedRenderInputs','preparationFields','object','text','fail',source.slice(start,end)+';return inheritedAsr;')(
  sha,()=>{},(a,b)=>sha(a)===sha(b),r=>structuredClone(r.selection.selected),()=>{},v=>v&&typeof v==='object',v=>typeof v==='string'&&!!v,fail);
 for(const kind of ['authored','legacy-authored','transcript','raw-pin','cue','source','asr','cancelled','unadopted','operation'])await t.test(kind,()=>{
  const task={sessionId:'session',taskId:'task'},operationId='original',opKey=sha(operationId);
  const media={kind:'video',path:'/source.mp4',sha256:'a'.repeat(64)},ingest={originalSource:media,workingSource:media};
  const raw={title:'原题！',...(kind==='transcript'?{}:{subtitleCues:[{start:0,end:1,text:'原对白。'}]})};
  const analysis={transcriptRefs:[{path:'/transcript.json',sha256:'b'.repeat(64)}],wav:{path:'/analysis.wav',sha256:'c'.repeat(64)}};
  const content=['legacy-authored','transcript'].includes(kind)?{...raw,transcripts:analysis.transcriptRefs,wav:analysis.wav}:raw;
  const evidence={operationId,attemptId:'attempt',warnings:[],status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',emptyResult:false};
  const record={ownerKey:'owner',task,cwd:'/cwd',operationId,currentAttemptId:'attempt',cancelled:false,
   selection:{cwd:'/cwd',request:{task,operationId},sourceBinding:{sessionId:task.sessionId},selected:{source:media,content:raw,ingest}},
   attempts:[{attemptId:'attempt',stage:'ADOPTED',status:'TRANSCRIBED_NOT_QC',hostAdopted:true,evidence,
    result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,warnings:[],content:analysis}}],
   render:{workId:'work',version:1,reservationId:'reserved'}};
  record.intentDigest=sha(record.selection);
  const snapshot={task,source:media,content:{...content,title:'原题'},ingest,asr:evidence};
  const original={version:1,operationId,reservationId:'reserved',snapshot,requestDigest:sha(snapshot),identities:{displayOriginalContentSha256:sha(content)}};
  const work={workId:'work',task,cwd:'/cwd',versions:[original]},state={operations:{[opKey]:{workId:'work',version:1}},preparations:{[opKey]:record}};
  if(kind==='raw-pin')original.identities.displayOriginalContentSha256='f'.repeat(64);
  if(kind==='cue'){original.snapshot.content.subtitleCues=[{start:0,end:1,text:'伪造对白'}];original.requestDigest=sha(original.snapshot);}
  if(kind==='source'){record.selection.selected.source={...media,sha256:'f'.repeat(64)};record.intentDigest=sha(record.selection);}
  if(kind==='asr')record.attempts[0].evidence={...evidence,attemptId:'changed'};
  if(kind==='cancelled')record.cancelled=true;
  if(kind==='unadopted')record.attempts[0].hostAdopted=false;
  if(kind==='operation')state.operations[opKey].workId='other';
  const before=structuredClone({state,work});
  const run=()=>inherit(state,work,original,{ownerKey:'owner',check(){}},structuredClone(snapshot));
  if(['authored','legacy-authored','transcript'].includes(kind))assert.deepEqual(run().content,content);
  else assert.throws(run,/ASR_(SELECTION_CHANGED|EVIDENCE_CONFLICT|PREPARATION_NOT_ADOPTED)/);
  assert.deepEqual({state,work},before,'inheritance cannot rewrite historical evidence');
 });
});

test('legacy authored reservation replay binds the original snapshot and synchronous current authority',async t=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('  async function reserveExecution('),end=source.indexOf('  async function readFactFile(',start);
 assert.ok(start>=0&&end>start);
 const factory=new Function('capture','shape','text','HASH','fail','json','digest','sameTask','isAbsolute','selectedRenderInputs','asrReview','authorize','reservation','object','stamp','now','randomUUID','grant',source.slice(start,end)+'\nreturn reserveExecution;');
 const sha=selectionStore.digest;
 const cases=['legacy','authored-new','authored-replay','raw-title','raw-cue','source','asr','extra-content','frozen-content','frozen-operation','frozen-digest','frozen-kind','missing-snapshot','request-digest','operation-digest','task','version','cancelled','unadopted','preparation-drift','frozen-drift','operation-drift','owner-revoked','aborted','session-moved','reader-changed'];
 for(const kind of cases)await t.test(kind,async()=>{
  const task={sessionId:'original-session',taskId:'original-task'},op='original-operation',opKey=sha(op);
  const raw={title:'原标题',subtitleCues:[{text:'原字幕',start:0,end:1}]};
  const selected={source:{kind:'video',path:'/original.mp4',sha256:'a'.repeat(64)},content:structuredClone(raw),styles:{},fonts:[]};
  const wav={path:'/original.wav',sha256:'b'.repeat(64)},asr={original:true};
  const attempt={hostAdopted:true,status:'TRANSCRIBED_NOT_QC',evidence:asr,result:{content:{transcriptRefs:[],wav}}};
  const preparation={task:structuredClone(task),cwd:'/cwd',cancelled:false,attempts:[attempt],selection:{selected,rendererIdentity:{},runtime:{},request:{targets:[]}}};
  const authored=kind.startsWith('authored-');
  const snapshot={task:structuredClone(task),source:structuredClone(selected.source),styles:{},fonts:[],content:authored?structuredClone(raw):{...structuredClone(raw),transcripts:[],wav},rendererIdentity:{},runtime:{},targets:[],draftRefs:[],asr:structuredClone(asr)};
  const input={task:structuredClone(task),operationId:op,kind:'make',title:raw.title,requestDigest:sha(snapshot),snapshot};
  const version={version:1,reservationId:'original-reservation',operationId:op,requestDigest:input.requestDigest,kind:'make',status:'RESERVED',snapshot:structuredClone(snapshot)};
  const state={preparations:{[opKey]:preparation},operations:{[opKey]:{digest:sha(input),workId:'w',version:1}},works:{w:{workId:'w',task:structuredClone(task),cwd:'/cwd',versions:[version]}},days:{}};
  if(kind==='authored-new'){delete state.operations[opKey];state.works.w.versions=[];}
  if(kind==='raw-title')selected.content.title='changed';
  if(kind==='raw-cue')selected.content.subtitleCues[0].text='changed';
  if(kind==='source')selected.source.sha256='c'.repeat(64);
  if(kind==='asr')attempt.evidence={different:true};
  if(kind==='extra-content'){
   snapshot.content.extra='not-original';input.requestDigest=sha(snapshot);
   version.snapshot=structuredClone(snapshot);version.requestDigest=input.requestDigest;state.operations[opKey].digest=sha(input);
  }
  if(kind==='frozen-content')version.snapshot.content.title='different-frozen';
  if(kind==='frozen-operation')version.operationId='another-operation';
  if(kind==='frozen-digest')version.requestDigest='f'.repeat(64);
  if(kind==='frozen-kind')version.kind='repair';
  if(kind==='missing-snapshot')delete version.snapshot;
  if(kind==='request-digest'){input.requestDigest='d'.repeat(64);state.operations[opKey].digest=sha(input);}
  if(kind==='operation-digest')state.operations[opKey].digest='e'.repeat(64);
  if(kind==='task')state.works.w.task.taskId='foreign-task';
  if(kind==='version')state.operations[opKey].version=2;
  if(kind==='cancelled')preparation.cancelled=true;
  if(kind==='unadopted')attempt.hostAdopted=false;
  const before=structuredClone(state),controller=new AbortController();
  let reads=0,allocations=0,updates=0,authority=true,cwd='/cwd';
  const bindings={capabilities:async()=>({rendererIdentity:{}}),async readTaskDisplayInputs(){reads++;return null;}};
  const auth={bindings,captured:{},ownerKey:'original-owner',check(){if(!authority)throw Error('AUTHORITY_CHANGED');},session(){return {cwd};},
   store:{async read(){const observed=structuredClone(state);
     if(kind==='preparation-drift')preparation.selection.selected.content.title='late';
     if(kind==='frozen-drift')version.snapshot.content.title='late';
     if(kind==='operation-drift')state.operations[opKey].version=2;
     if(kind==='owner-revoked')authority=false;
     if(kind==='aborted')controller.abort(Error('ABORTED'));
     if(kind==='session-moved')cwd='/another';
     if(kind==='reader-changed')bindings.readTaskDisplayInputs=async()=>null;
     return observed;},async update(owner,check,fn){updates++;check();const result=fn(state);assert.equal(typeof result?.then,'undefined');return result;}}};
  const run=factory(()=>auth,()=>{},x=>typeof x==='string'&&!!x,/^[a-f0-9]{64}$/,code=>{throw Error(code);},structuredClone,sha,(a,b)=>sha(a)===sha(b),x=>x.startsWith('/'),selectionStore.selectedRenderInputs,()=>{},work=>{auth.check();assert.deepEqual(work.task,task);},
   (work,v,replayed)=>({workId:work.workId,version:v.version,reservationId:v.reservationId,replayed}),x=>x&&typeof x==='object',()=>({localDate:'2026-10-25'}),()=>0,()=>{allocations++;return 'new-reservation';},()=>{});
  if(['legacy','authored-new','authored-replay'].includes(kind)){
   const result=await run(input,undefined,controller.signal);
   assert.deepEqual(result,{workId:'w',version:1,reservationId:kind==='authored-new'?'new-reservation':'original-reservation',replayed:kind!=='authored-new'});
   assert.equal(updates,1);assert.equal(reads,kind==='authored-new'?1:0);assert.equal(allocations,kind==='authored-new'?1:0);
   if(kind==='authored-new'){assert.deepEqual(state.works.w.versions[0].snapshot.content,raw);assert.equal(state.works.w.versions[0].snapshot.content.wav,undefined);}
   else assert.deepEqual(state,before,'replay must preserve the entire original frozen ledger');
  }else{
   const atUpdate=structuredClone(state);
   await assert.rejects(run(input,undefined,controller.signal),/ASR_|SNAPSHOT_|DISPLAY_|OPERATION_|AUTHORITY_|ABORTED|WORKSPACE_/);
   assert.equal(allocations,0);assert.deepEqual(state.days,before.days);assert.equal(state.works.w.versions.length,1);
   if(!kind.endsWith('-drift'))assert.deepEqual(state,atUpdate,'refusal cannot backfill the original ledger');
  }
 });
});
