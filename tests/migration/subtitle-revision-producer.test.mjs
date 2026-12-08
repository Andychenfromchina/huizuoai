import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {cardScopeFixture} from './generation-cover-input.test.mjs';
import {gate2CoverPlan} from './r68-integration.test.mjs';
import {canonicalJson,styleSha256} from '../../packages/settings/video-settings/src/style.ts';

test('subtitle revision producer: completed new version reads the original ingest receipt',async t=>{
 for(const mode of ['valid','failed-receipt','missing','wrong-owner','wrong-task','wrong-ingest','changed-during-read'])await t.test(mode,async t=>{
  const f=await cardScopeFixture(t,'reviseSubtitle'),input=structuredClone(f.originalInput),oldRenderer={schemaVersion:1,files:[{path:'old-renderer',sha256:'a'.repeat(64),bytes:1}]};
  const currentRenderer={schemaVersion:1,files:[{path:'current-renderer',sha256:'b'.repeat(64),bytes:1}]};
  const ingest={originalSource:structuredClone(input.source),workingSource:structuredClone(input.source),normalization:{mode:'none',implementationSha256:'c'.repeat(64)}};
  input.snapshot.ingest=ingest;input.snapshot.rendererIdentity=currentRenderer;input.snapshot.operationId='new-subtitle';input.snapshot.version=3;
  delete input.snapshot.sha256;input.snapshot.sha256=styleSha256(input.snapshot);
  Object.assign(f.bound.reservation,{operationId:'new-subtitle',version:3});
  Object.assign(f.bound.receipt,{operation_id:'new-subtitle',version:3,request_sha256:styleSha256(input),facts:{asr:{operationId:'original',attemptId:'original-attempt'}}});
  Object.assign(f.bound.receipt.snapshot,{sha256:input.snapshot.sha256,file_sha256:styleSha256(input.snapshot)});
  await f.f.fs.writeFile(join(input.outputRoot,'host-request.json'),canonicalJson(input));
  await f.f.fs.writeFile(join(input.outputRoot,'snapshot.json'),canonicalJson(input.snapshot));
  const task=f.bound.task,ownerKey=styleSha256(f.f.captured.accountOwner),cwd=f.bound.cwd;
  const prep={ownerKey,task,operationId:'original',cwd,selection:{cwd,request:{task,operationId:'original'},sourceBinding:{sessionId:task.sessionId},runtime:{},rendererIdentity:oldRenderer,selected:{source:input.source,ingest}}};
  if(mode==='wrong-owner')prep.ownerKey='other';
  if(mode==='wrong-task')prep.task={...task,taskId:'other'};
  if(mode==='wrong-ingest')prep.selection.selected.ingest={...ingest,normalization:{...ingest.normalization,implementationSha256:'d'.repeat(64)}};
  f.engine.store.readAuthority=async()=>f.engineState;
  const reads=[];
  f.f.bindings.asrPreparation=async request=>{reads.push(request.operationId);return mode==='missing'||request.operationId!=='original'?null:structuredClone(prep);};
  let verified=0;
  f.f.bindings.verifyIngest=async(value,options)=>{
   assert.deepEqual(value,ingest);if(canonicalJson(options.historicalProducer??null)!==canonicalJson({rendererIdentity:oldRenderer,runtime:{}}))throw Object.assign(Error('EDIT_INGEST_CONTRACT_INVALID'),{code:'EDIT_INGEST_CONTRACT_INVALID'});assert.deepEqual(options.historicalProducer,{rendererIdentity:oldRenderer,runtime:{}});verified++;
   if(mode==='changed-during-read')prep.selection.rendererIdentity=currentRenderer;
   await options.assertCurrent();
   if(mode==='failed-receipt')throw Object.assign(Error('FAILURE_INGEST_VERIFIED'),{code:'FAILURE_INGEST_VERIFIED'});
  };
  const id={ownerKey,captured:f.f.captured,check:()=>f.f.captured.assertCurrent()},before=canonicalJson(input);
  const run=()=>f.engine.readWork(f.bound,id,undefined,{async assertCurrent(){}},new AbortController().signal,true,true);
  if(mode==='valid'){
   const result=await run();assert.ok(result);assert.equal(verified,1);assert.ok(reads.length>1);assert.ok(reads.every(value=>value==='original'));
   assert.equal(canonicalJson(input),before);assert.deepEqual(input.snapshot.rendererIdentity,currentRenderer);assert.equal(f.stats().allocations,0);
  }else if(mode==='failed-receipt'){
   const failure={status:'FAILED_NOT_ACCEPTED',code:'INVALID_STYLE',message:'controlled renderer failure',stage:'editing',snapshotId:input.snapshot.id,snapshotSha256:input.snapshot.sha256,requestSha256:styleSha256(input),requestFileSha256:styleSha256(input)};
   const error=Object.assign(Error('INVALID_STYLE'),{details:{renderFailure:failure,mediaStages:[]}});
   await assert.rejects(f.engine.mediaFailure(error,input,id,undefined,undefined,'original'),{code:'FAILURE_INGEST_VERIFIED'});assert.equal(verified,1);
  }else if(mode==='missing')await assert.rejects(run(),{code:'EDIT_INGEST_CONTRACT_INVALID'});
  else await assert.rejects(run(),{code:'INGEST_PRODUCER_BINDING_CHANGED'});
 });
});

test('subtitle revision producer: independent repair reservation retains original preparation',async t=>{
 for(const mode of ['valid','sentences','retimed-cover','other-media','tampered-sentence','wrong-attempt','changed-during-display','wrong-producer'])await t.test(mode,async t=>{
  const f=await gate2CoverPlan(t),plan=f.plan;
  await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan},f.caller);
  const review={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
  await f.service.asrPreparation({action:'adopt',task:f.task,operationId:f.operationId,attemptId:f.attemptId,evidence:review},f.caller);
  const selected=f.storeModule.selectedRenderInputs(await f.read());Object.assign(selected.content,{transcripts:f.result.content.transcriptRefs,wav:f.result.content.wav});
  const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,composition:null,editing:selected.editing,content:selected.content,rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime,targets:[],draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan:null,asr:review};
  const initial=await f.service.reserveExecution({task:f.task,operationId:f.operationId,kind:'make',title:'original',requestDigest:f.digest(snapshot),snapshot},f.caller);
  await f.store.update(f.begun.ownerKey,()=>{},state=>{const v=state.works[initial.workId].versions[0];v.status='COMPLETED';v.receipt={facts:{asr:review}};});
  const current={schemaVersion:1,files:[{path:'current-renderer',sha256:'b'.repeat(64),bytes:1}]};
  const revised={...structuredClone(snapshot),rendererIdentity:current,redoOfVersion:1,subtitleRevision:{originalMaster:{path:selected.source.path,sha256:selected.source.sha256},baseTranscriptRefs:selected.content.transcripts,replacements:[{wordIndex:0,text:'修订'}]},sourceBinding:structuredClone(f.selection.sourceBinding)};
  if(mode==='wrong-attempt')revised.asr.attemptId='other';
  if(mode==='wrong-producer')await f.mutate(record=>{record.selection.sourceBinding={sessionId:'other-session'};record.intentDigest=f.digest(record.selection);});
  let displays=0;
  f.bindings.capabilities=async()=>({rendererIdentity:current});
  f.bindings.readTaskDisplayInputs=async(_request,_owner,options)=>{displays++;if(!options.historicalProducer)throw Object.assign(Error('EDIT_INGEST_CONTRACT_INVALID'),{code:'EDIT_INGEST_CONTRACT_INVALID'});assert.deepEqual(options.historicalProducer,{rendererIdentity:f.selection.rendererIdentity,runtime:f.selection.runtime});if(mode==='changed-during-display')await f.mutate(record=>{record.selection.rendererIdentity=current;record.intentDigest=f.digest(record.selection);});await options.assertCurrent();return null;};
  const input={task:f.task,operationId:'subtitle-revision',kind:'repair',baseVersion:1,title:'revision',requestDigest:f.digest(revised),snapshot:revised};
  if(['sentences','retimed-cover','other-media','tampered-sentence'].includes(mode)){
   const edits=[{wordIndex:0,endWordIndex:1,text:'剪辑视频、发布视频'}];
   input.identities={workActionRequest:{action:'reviseSubtitle',workId:initial.workId,version:1,operationId:input.operationId,replacements:edits}};
   revised.cueEdits=structuredClone(edits);revised.subtitleRevision=null;
   if(mode==='retimed-cover'||mode==='other-media'){
    const coverTitles={title:'一个AI员工',subtitle:'24小时的新媒体部门'};
    input.identities.workActionRequest.coverTitles=coverTitles;
    revised.content={...revised.content,...coverTitles};
    revised.source={...revised.source,frameSeconds:(revised.source.frameSeconds??0)+0.5};
    if(mode==='other-media')revised.source.sha256='d'.repeat(64);
   }
   if(mode==='tampered-sentence')revised.cueEdits[0].text='未经确认';
   input.requestDigest=f.digest(revised);
   if(mode==='other-media'){
    await assert.rejects(f.service.reserveExecution(input,f.caller),{code:'EDIT_INGEST_CONTRACT_INVALID'});
    assert.equal((await f.store.read(f.begun.ownerKey,()=>{})).works[initial.workId].versions.length,1);
   }else if(mode==='tampered-sentence')await assert.rejects(f.service.reserveExecution(input,f.caller),{code:'SUBTITLE_CUE_BINDING_INVALID'});
   else{
    const res=await f.service.reserveExecution(input,f.caller);assert.equal(res.version,2);
    assert.equal((await f.service.reserveExecution(input,f.caller)).replayed,true);
    const saved=await f.store.read(f.begun.ownerKey,()=>{});assert.deepEqual(saved.works[res.workId].versions[1].snapshot.cueEdits,edits);
    await f.store.update(f.begun.ownerKey,()=>{},state=>{const v=state.works[res.workId].versions[1];v.status='COMPLETED';v.receipt={facts:{asr:review}};});
    const again=structuredClone(input);again.operationId='edit-again';again.baseVersion=2;again.snapshot.redoOfVersion=2;
    const retry=again.identities.workActionRequest;retry.version=2;retry.operationId=again.operationId;
    retry.replacements=[{wordIndex:0,endWordIndex:0,text:'剪辑视频'},{wordIndex:1,endWordIndex:1,text:'发布视频'}];
    again.snapshot.cueEdits=structuredClone(retry.replacements);again.requestDigest=f.digest(again.snapshot);
    assert.equal((await f.service.reserveExecution(again,f.caller)).version,3);
    const final=await f.store.read(f.begun.ownerKey,()=>{});
    assert.deepEqual(final.works[res.workId].versions.map(v=>v.snapshot.cueEdits??null),[null,edits,retry.replacements]);
   }
  }else if(mode==='valid'){
   const reservation=await f.service.reserveExecution(input,f.caller);assert.equal(reservation.version,2);assert.equal(displays,1);
   assert.equal((await f.service.reserveExecution(input,f.caller)).replayed,true);
   assert.deepEqual((await f.read()).selection.rendererIdentity,f.selection.rendererIdentity);
  }else await assert.rejects(f.service.reserveExecution(input,f.caller),error=>['ASR_EVIDENCE_CONFLICT','ASR_SELECTION_CHANGED','DISPLAY_INPUT_SOURCE_CHANGED'].includes(error.code));
 });
});
