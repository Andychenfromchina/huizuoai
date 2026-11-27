// stage2-r75 migration note: adapted from the R71 source tree
// (tests/migration/one-sentence-prd-t6-r1-multi-source.test.mjs, sha256 16b5675b…).
// Use the repository package layout and the current Host batch tool envelope.
import {root,mod,createHost,createWorld,SESSION,SID,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const {VideoSettingsEngine}=await import(new URL('packages/settings/video-settings/src/engine.ts',root));
const {compositionPlan}=await import(new URL('app/input/packages/dsh-local-media-drawing/media-composition.mjs',root));
const hash=b=>createHash('sha256').update(b).digest('hex');
const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});

async function fixture(t){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-t6-r1-selection-'))),folder=join(cwd,'clips');mkdirSync(folder);
 const world=createWorld({engine:{},pages:1,materialsRoot:cwd,folders:{[folder]:['A.mp4','B.mp4']}});
 const host=createHost(mod,world,{workspace:cwd,text:'按大陈人设剪辑 clips 文件夹'}),records=new Map(),admissions=[];
 const runtime={},asrRuntime={},counts={prepared:0,recoveredReads:0,renderRequests:0};
 const captured={accountOwner:OWNER,ownerEpoch:'epoch-1',generation:'fixture-owner',assertCurrent(){if(world.memberChanged)throw Object.assign(Error('member changed'),{code:'MEMBER_CHANGED'});}};
 const pin=(name,bytes)=>{const path=join(cwd,name);writeFileSync(path,bytes);return {path,sha256:hash(bytes)};};
 pin('clips/A.mp4','source A');pin('clips/B.mp4','source B');
 const engine=new VideoSettingsEngine({root:join(cwd,'settings'),captureOwner:()=>captured,runtime,asrRuntime,
  session:id=>id===SESSION?{id,cwd,accountOwner:OWNER,currentTask:world.task}:undefined,
  capabilities:async()=>({}),fontCatalog:async()=>({fonts:world.fonts,samples:[]}),assertContentReadPath(path){assert.ok(path.startsWith(cwd+'/'));},
  asrPreparation:async input=>{assert.equal(input.action,'read');return structuredClone(records.get(input.operationId)??null);},
  recoverAsr:async(record,control)=>{counts.recoveredReads++;await control.assertCurrent();return structuredClone(record.attempts[0].result);},
  verifyIngest:async(_ingest,control)=>{await control.assertCurrent();},
  reserveExecution:async()=>{throw Error('native rendering excluded');},ingestExecution:async()=>{throw Error('native rendering excluded');},
  checkRenderAdmission:async request=>{
   // This callback is reached only after the whole Engine's original
   // checkedSelectionSources, before native composition/admission starts.
   const clips=request.selectionSources.flatMap(part=>part.ranges.map(range=>({source:records.get(part.operationId).selection.selected.ingest.originalSource,
    ingest:records.get(part.operationId).selection.selected.ingest,...range})));
   admissions.push({request:structuredClone(request),plan:compositionPlan({mode:'concat',primary:{source:clips[0].source,ingest:clips[0].ingest},clips})});
   throw Error('T5_NATIVE_RENDER_BOUNDARY_NOT_EXECUTED');
  },
 });
 const id=engine.identity();await engine.store.read(id.ownerKey,id.check);
 t.after(async()=>{await engine.close();rmSync(host.userData,{recursive:true,force:true});rmSync(cwd,{recursive:true,force:true});});
 const execute=host.ctx.tools.execute;
 host.ctx.tools.execute=async batch=>{
  if(batch.calls.length!==1)return execute(batch);
  const [call]=batch.calls,input={name:call.name,arguments:JSON.parse(call.arguments)};
  const settle=result=>({results:[{callId:call.id,result}],additionalContexts:[],concluded:false});
  const request=input.arguments?.request;
  if(input.name==='baishang_local_exec'&&input.arguments.source_hash){const path=input.arguments.source_hash.path;return settle(ok({status:'COMPLETED',exit_code:0,stdout:hash(readFileSync(path))+'  '+path}));}
  if(input.name==='video_settings'&&['openDraft','patchDraft'].includes(request?.action))return settle(ok(await engine.call(request,{sessionId:SESSION})));
  if(input.name==='video_settings'&&request?.action==='readPreparation'&&records.has(request.operationId))
   return settle(ok(await engine.call(request,{sessionId:SESSION})));
  if(input.name==='video_settings_render'&&request.selectionGoal&&!request.selectionSources){
   assert.equal(records.has(request.operationId),false,'same source preparation must not restart');counts.prepared++;
   const name=String(counts.prepared),source={kind:'video',...request.source},working={kind:'video',...pin(name+'.mov','working '+name)},wav=pin(name+'.wav','settled speech '+name);
   const transcript=pin(name+'.json',JSON.stringify({schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',source:{sha256:wav.sha256,samples:160000},words:[{word:'原始',start:1,end:2},{word:'对白',start:2.5,end:3}]}));
   const ingest={originalSource:source,workingSource:working,clock:{id:'c'.repeat(64),frameRate:{numerator:25,denominator:1},frameCount:250,durationSeconds:10},normalization:{parameters:{width:1280,height:720,nativeAudioRate:48000,nativeAudioChannels:2,colorTags:{space:'bt709'}}}};
   const record={ownerKey:id.ownerKey,task:request.task,operationId:request.operationId,currentAttemptId:'attempt-'+name,cancelled:false,render:null,
    selection:{cwd,sourceBinding:{sessionId:SESSION},runtime,asrRuntime,request:structuredClone(request),
     selected:{source:working,ingest,fonts:[],editing:{speed:1,targetDuration:{mode:'auto'},audio:{music:{mode:'none'}}}}},
    attempts:[{attemptId:'attempt-'+name,status:'TRANSCRIBED_NOT_QC',writer:{pid:process.pid,instanceId:engine.bootId},
     result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content:{transcriptRefs:[transcript],wav},request:pin(name+'-request.json',JSON.stringify(request))}}]};
   records.set(request.operationId,record);
   const {context}=await engine.selectionEvidence(record,id,{sessionId:SESSION},new AbortController().signal);
   return settle(ok({action:'selectionPrepared',selection:context}));
  }
  if(input.name==='video_settings_render'&&request.selectionSources){counts.renderRequests++;return settle(ok(await engine.call(request,{sessionId:SESSION})))}
  return execute(batch);
 };
 const first=await host.call('produce_video',{sourceFolder:'clips',roles:['大陈']});
 assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
 const p=host.records.get(SID).pipelines[first.pipeline],ms=p.data.multiSource;
 for(const c of ms.clips)await host.call('produce_video',{selectionPage:{operationId:c.operationId,attemptId:c.selection.attemptId,offset:0}});
 const plan=start=>({operationId:ms.planOperationId,reason:'按原对白边界保留相关片段',parts:ms.clips.map(c=>{
  const r=records.get(c.operationId);
  return {operationId:c.operationId,...c.selection,ranges:[{startSeconds:start,endSeconds:3}],dialogue:{task:r.task,operationId:r.operationId,
   sourceSha256:r.selection.selected.source.sha256,wavSha256:r.attempts[0].result.content.wav.sha256,
   coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:1}]}};
 })});
 return {host,world,records,engine,id,counts,admissions,p,ms,first,plan};
}

test('PRD-T6-02 actual Host corrects only a proven pre-compose word rejection under the same task',async t=>{
 const f=await fixture(t),bad=await f.host.call('produce_video',{selectionPlan:f.plan(1.5)});
 assert.equal(bad.error?.code,'SELECTION_CROSSES_WORD',JSON.stringify(bad));assert.equal(bad.error.execution.state,'NOT_STARTED');
 assert.equal(f.admissions.length,0);assert.equal(f.counts.prepared,2);
 const prior=structuredClone(f.p.steps.findLast(s=>s.stage==='render'));
 const corrected=await f.host.call('produce_video',{selectionPlan:f.plan(1)});
 assert.equal(f.admissions.length,1,JSON.stringify(corrected));assert.equal(f.counts.prepared,2);
 assert.equal(corrected.pipeline,f.first.pipeline);assert.equal(f.admissions[0].request.operationId,f.ms.planOperationId);
 assert.equal(f.admissions[0].plan.frameCount,100);assert.deepEqual(f.p.steps.find(s=>s.callId===prior.callId),prior);
 assert.ok(f.ms.rejectedPlans.some(r=>r.callId===prior.callId&&r.code==='SELECTION_CROSSES_WORD'));
 assert.equal(f.world.executed??0,0);assert.equal(f.world.published??0,0);
});

for(const change of ['unknown','writer-active','already-composed','already-rendered','source-drift','member-change'])test('PRD-T6-02 correction cannot restart '+change,async t=>{
 const f=await fixture(t);await f.host.call('produce_video',{selectionPlan:f.plan(1.5)});
 const prior=f.p.steps.findLast(s=>s.stage==='render'),record=f.records.values().next().value;
 if(change==='unknown')prior.execution={state:'UNKNOWN'};
 if(change==='writer-active')f.engine.asrOperations.set(f.engine.asrKey(f.id,record.task,record.operationId),{controller:new AbortController()});
 if(change==='already-composed')f.ms.state='COMPOSED';
 if(change==='already-rendered')record.render={version:1};
 if(change==='source-drift')writeFileSync(record.selection.selected.source.path,'changed working source');
 if(change==='member-change')f.world.memberChanged=true;
 await f.host.call('produce_video',{selectionPlan:f.plan(1)}).catch(()=>{});
 f.engine.asrOperations.clear();
 assert.equal(f.admissions.length,0);assert.equal(f.counts.prepared,2);assert.equal(f.world.executed??0,0);assert.equal(f.world.lastRender,undefined);
});
