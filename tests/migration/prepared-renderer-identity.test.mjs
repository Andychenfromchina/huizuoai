import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gate2CoverPlan} from './r68-integration.test.mjs';

const actual=JSON.parse(readFileSync(new URL('./fixtures/prepared-renderer-identity-20261114.json',import.meta.url),'utf8'));
const current=structuredClone(actual.original);
for(const change of actual.currentChanges)Object.assign(current.files.find(row=>row.path===change.path),change);

test('prepared speech reservation binds current trusted renderer and retains historical producer',async t=>{
 for(const mode of ['valid','sealed-runtime','foreign-runtime-path','unrecognized-runtime','forged-renderer','changed-asr','changed-source','owner-during-capabilities','cancel-during-capabilities','capabilities-replaced','preparation-changed','forged-producer'])await t.test(mode,async t=>{
  const f=await gate2CoverPlan(t,{configureSelection(selection){selection.rendererIdentity=structuredClone(actual.original);selection.request.dialogueReview=true;}});
  const plan={...f.plan,dialogue:{task:f.task,operationId:f.operationId,sourceSha256:f.selection.selected.source.sha256,wavSha256:f.result.content.wav.sha256,
   coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:0}]}};
  await f.service.asrPreparation({action:'plan',task:f.task,operationId:f.operationId,attemptId:f.attemptId,plan},f.caller);
  const review={operationId:f.operationId,attemptId:f.attemptId,status:'TRANSCRIBED_NOT_QC',semanticQC:'UNVERIFIED',warnings:[],emptyResult:false};
  await f.service.asrPreparation({action:'adopt',task:f.task,operationId:f.operationId,attemptId:f.attemptId,evidence:review},f.caller);
  const before=await f.read(),selected=f.storeModule.selectedRenderInputs(before);
  Object.assign(selected.content,{transcripts:f.result.content.transcriptRefs,wav:f.result.content.wav});
  const {cover,...dialoguePlan}=plan;
  const snapshot={task:f.task,source:selected.source,styles:selected.styles,fonts:selected.fonts,ingest:selected.ingest,composition:null,
   editing:selected.editing,content:selected.content,rendererIdentity:structuredClone(current),runtime:f.selection.runtime,targets:f.selection.request.targets,
   draftRefs:[],outputDirectory:null,redoOfVersion:null,subtitleRevision:null,dialoguePlan,asr:review};
  if(mode==='forged-renderer')snapshot.rendererIdentity=actual.original;
  if(mode==='changed-asr')snapshot.asr={...review,attemptId:'different-attempt'};
  if(mode==='changed-source')snapshot.source={...snapshot.source,sha256:'a'.repeat(64)};
  if(mode==='forged-producer')snapshot.ingest={...snapshot.ingest,clock:{...snapshot.ingest.clock,id:'f'.repeat(64)}};
  let capabilities=0,display=0;
  const run=new AbortController();
  f.bindings.capabilities=async()=>{capabilities++;if(mode==='owner-during-capabilities')f.revoke();if(mode==='cancel-during-capabilities')run.abort();return {rendererIdentity:structuredClone(current)};};
  f.bindings.readTaskDisplayInputs=async(_request,_owner,options)=>{
   display++;assert.deepEqual(options.historicalProducer,{rendererIdentity:actual.original,runtime:f.selection.runtime});
   if(mode==='capabilities-replaced')f.bindings.capabilities=async()=>({rendererIdentity:current});
   if(mode==='preparation-changed')await f.mutate(r=>{r.selection.selected.source.sha256='e'.repeat(64);r.selectionPlan.dialogue.sourceSha256='e'.repeat(64);r.intentDigest=f.digest(r.selection);});
   await options.assertCurrent();return null;
  };
  if(['sealed-runtime','foreign-runtime-path','unrecognized-runtime'].includes(mode)){
   const runtime=Object.fromEntries(Object.entries(f.selection.runtime).map(([role,pin])=>[role,{path:'/signed-desktop/'+role,sha256:'d'.repeat(64)}]));
   f.bindings.runtime=runtime;
   f.bindings.canReadSealedSelection=saved=>mode!=='unrecognized-runtime'&&f.digest(saved)===f.digest(before.selection);
   snapshot.runtime=structuredClone(runtime);
   if(mode==='foreign-runtime-path')snapshot.runtime.ffmpeg.path='/different/ffmpeg';
  }
  const input={task:f.task,operationId:f.operationId,kind:'make',title:plan.cover.title,requestDigest:f.digest(snapshot),snapshot};
  if(['valid','sealed-runtime'].includes(mode)){
   const reservation=await f.service.reserveExecution(input,f.caller,run.signal);
   assert.equal(reservation.replayed,false);assert.equal(capabilities,1);assert.equal(display,1);
   assert.equal((await f.service.reserveExecution(input,f.caller,run.signal)).replayed,true);
   assert.equal(capabilities,1,'exact reserved replay retains its original frozen renderer');
   const after=await f.read();assert.deepEqual(after.attempts,before.attempts);assert.deepEqual(after.selection,before.selection);
   const state=await f.store.read(f.begun.ownerKey,()=>{});assert.deepEqual(state.works[reservation.workId].versions[0].snapshot.rendererIdentity,current);
  }else{
   const expected={'foreign-runtime-path':'ASR_SELECTION_CHANGED','unrecognized-runtime':'ASR_SELECTION_CHANGED','forged-renderer':'RENDERER_CHANGED','changed-asr':'ASR_EVIDENCE_CONFLICT','changed-source':'ASR_SELECTION_CHANGED','owner-during-capabilities':'MEMBER_CHANGED','capabilities-replaced':'RENDERER_CHANGED','preparation-changed':'DISPLAY_INPUT_SOURCE_CHANGED','forged-producer':'ASR_SELECTION_CHANGED'}[mode];
   await assert.rejects(f.service.reserveExecution(input,f.caller,run.signal),error=>expected?error.code===expected:error.name==='AbortError');
   const state=await f.store.read(f.begun.ownerKey,()=>{});assert.equal(Object.keys(state.operations).length,0);
  }
 });
});
