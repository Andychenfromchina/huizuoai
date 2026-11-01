import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks, stripTypeScriptTypes} from 'node:module';
import {mkdtempSync, rmSync, realpathSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const root = new URL('../../', import.meta.url);
// Reuse the repository's source-engine migration-test hooks, loading the whole
// real Engine, not an extracted replacement implementation of its projection.
registerHooks({
  resolve(specifier, context, next) {
    const aliases = {'@deepseek-ai/dsh-atomic-write': 'core/packages/util/atomic-write/lib/index.js',
      '@deepseek-ai/dsh-tools': 'core/packages/core/tools/lib/types/json-schema.js'};
    if (aliases[specifier]) return {url: new URL(aliases[specifier], root).href, shortCircuit: true};
    if (specifier === './types.js' && context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
      return {url: new URL('core/packages/settings/video-settings/src/types.ts', root).href, shortCircuit: true};
    return next(specifier, context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    if (url.includes('/video-settings/src/') && url.endsWith('.ts')) return {format: 'module',
      source: stripTypeScriptTypes(Buffer.from(loaded.source).toString(), {mode: 'transform'}), shortCircuit: true};
    return loaded;
  },
});
const {VideoSettingsEngine} = await import(new URL('core/packages/settings/video-settings/src/engine.ts', root));

const hash = c => c.repeat(64), task={sessionId:'session',taskId:'task'};
function fixture(){
 const source={kind:'video',path:'/source/A.mp4',sha256:hash('a')};
 const ingest={originalSource:source,workingSource:{kind:'video',path:'/working/A.mov',sha256:hash('b')},
  clock:{frameRate:{numerator:25,denominator:1},durationSeconds:10}};
 const record={currentAttemptId:'attempt',cancelled:false,render:null,selection:{request:{},selected:{ingest}}};
 const part={operationId:'source-1',attemptId:'attempt',transcriptSha256:hash('c'),ranges:[{startSeconds:1,endSeconds:3}]};
 const request={task,operationId:'composed',selectionSources:[part],sourcePlan:{mode:'concat',clips:[
  {source:{path:source.path,sha256:source.sha256},startSeconds:1,endSeconds:3}]}};
 const words=[{index:0,text:'原始',startSeconds:1,endSeconds:2},{index:1,text:'对白',startSeconds:2.5,endSeconds:3}];
 let reads=0;
 const engine={writerQuiescent:()=>true,async asrRecord(input){reads++;assert.deepEqual(input.task,task);assert.equal(input.operationId,'source-1');return structuredClone(record);},
  async selectionEvidence(){return {context:{transcriptSha256:hash('c')},words};}};
 return {record,request,words,reads:()=>reads,run:()=>VideoSettingsEngine.prototype.checkedSelectionSources.call(engine,request,{check(){}},undefined,new AbortController().signal)};
}
test('actual Engine consumes bounded per-source evidence and retains a live original-record guard',async()=>{
 const f=fixture(),before=structuredClone(f.record),result=await f.run();
 assert.equal(result.clips.length,1);assert.equal(result.clips[0].source.path,'/source/A.mp4');
 assert.deepEqual(f.record,before);assert.equal(f.reads(),2);
 await result.assertCurrent();f.record.cancelled=true;
 await assert.rejects(result.assertCurrent(),e=>e.code==='SELECTION_PREPARATION_CHANGED');
});
test('per-source consumer rejects wrong attempt, transcript, clip, crossed word and changed record before composition',async t=>{
 for(const [name,change,code] of [
  ['attempt',f=>f.request.selectionSources[0].attemptId='other','SELECTION_PREPARATION_CHANGED'],
  ['transcript',f=>f.request.selectionSources[0].transcriptSha256=hash('d'),'SELECTION_TRANSCRIPT_CHANGED'],
  ['clip',f=>f.request.sourcePlan.clips[0].source.sha256=hash('d'),'SELECTION_SOURCE_MISMATCH'],
  ['word',f=>{f.request.selectionSources[0].ranges[0].startSeconds=1.5;f.request.sourcePlan.clips[0].startSeconds=1.5;},'SELECTION_CROSSES_WORD'],
  ['CFR edge',f=>{f.words[0].startSeconds=1.01;f.request.selectionSources[0].ranges[0].startSeconds=1.01;f.request.sourcePlan.clips[0].startSeconds=1.01;},'SELECTION_CROSSES_WORD'],
  ['cancelled',f=>f.record.cancelled=true,'SELECTION_PREPARATION_CHANGED'],
  ['unknown field',f=>f.request.selectionSources[0].trust=true,'INVALID_REQUEST'],
 ])await t.test(name,async()=>{const f=fixture();change(f);await assert.rejects(f.run(),e=>e.code===code);});
});

for(const count of [2,105])test(`whole Engine reads ${count} original transcript files and supplies the actual mixed-FPS compositor`,async t=>{
 const {compositionPlan}=await import('../../app/input/packages/dsh-local-media-drawing/media-composition.mjs');
 const {styleSha256}=await import('../../core/packages/settings/video-settings/src/style.ts');
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'multi-source-engine-')));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const owner={platformOrigin:'https://prd.invalid',memberId:'member'},captured={accountOwner:owner,generation:'generation',ownerEpoch:'epoch',assertCurrent(){}};
 const records=new Map(),runtime={},asrRuntime={};let recoveries=0,ingestChecks=0;
 const engine=new VideoSettingsEngine({root:join(cwd,'settings'),captureOwner:()=>captured,runtime,asrRuntime,assertContentReadPath(path){assert.ok(path.startsWith(cwd+'/'));},
  session:id=>id===task.sessionId?{id,cwd,accountOwner:owner,currentTask:task}:undefined,
  asrPreparation:async input=>{assert.equal(input.action,'read');assert.deepEqual(input.task,task);return structuredClone(records.get(input.operationId));},
  recoverAsr:async(record,control)=>{recoveries++;await control.assertCurrent();return structuredClone(record.attempts[0].result);},
  verifyIngest:async(_ingest,control)=>{ingestChecks++;await control.assertCurrent();}});
 t.after(()=>engine.close());const id=engine.identity();await engine.store.read(id.ownerKey,id.check);
 const pin=(name,body)=>{const path=join(cwd,name);writeFileSync(path,body);return {path,sha256:createHash('sha256').update(body).digest('hex')};};
 const parts=[],clips=[];
 for(const [index,fps,start] of Array.from({length:count},(_,i)=>[i,i%2?30:25,i%2?4:1])){
  const operationId='source-'+index,source={kind:'video',...pin(index+'.mp4','original '+index)},working={kind:'video',...pin(index+'.mov','working '+index)},wav=pin(index+'.wav','settled speech '+index);
  const transcript=pin(index+'.json',JSON.stringify({schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',source:{sha256:wav.sha256,samples:160000},words:[{word:'原始',start,end:start+1},{word:'对白',start:start+1,end:start+2}]}));
  const content={transcriptRefs:[transcript],wav},ingest={originalSource:source,workingSource:working,clock:{id:hash('c'),frameRate:{numerator:fps,denominator:1},frameCount:fps*10,durationSeconds:10},normalization:{parameters:{width:1280,height:720,nativeAudioRate:48000,nativeAudioChannels:2,colorTags:{space:'bt709'}}}};
  const record={ownerKey:id.ownerKey,task,operationId,currentAttemptId:'attempt',cancelled:false,render:null,
   selection:{cwd,sourceBinding:{sessionId:task.sessionId},runtime,asrRuntime,request:{task,operationId,selectionGoal:'保留原对白'},
    selected:{source:working,ingest,fonts:[],editing:{speed:1,targetDuration:{mode:'auto'},audio:{music:{mode:'none'}}}}},
   attempts:[{attemptId:'attempt',status:'TRANSCRIBED_NOT_QC',writer:{pid:process.pid,instanceId:engine.bootId},result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,emptyResult:false,content,request:pin(index+'-request.json','{}')}}]};
  records.set(operationId,record);const range={startSeconds:start,endSeconds:start+2};
  parts.push({operationId,attemptId:'attempt',transcriptSha256:styleSha256(content),ranges:[range]});clips.push({source:{path:source.path,sha256:source.sha256},...range});
 }
 const request={task,operationId:'composed',sourcePlan:{mode:'concat',clips},selectionSources:parts};
 const checked=await engine.checkedSelectionSources(request,id,undefined,new AbortController().signal);
 const actual=compositionPlan({mode:'concat',primary:{source:checked.clips[0].source,ingest:checked.clips[0].ingest},clips:checked.clips});
 assert.equal(actual.frameCount,count*50);assert.deepEqual(actual.clips.map(x=>[x.sourceStartFrame,x.sourceEndFrame,x.outputStartFrame,x.outputEndFrame]),Array.from({length:count},(_,i)=>i%2?[120,180,i*50,(i+1)*50]:[25,75,i*50,(i+1)*50]));
 assert.equal(recoveries,count);assert.ok(ingestChecks>=count*2);
 const activeKey=engine.asrKey(id,task,'source-0');engine.asrOperations.set(activeKey,{});
 await assert.rejects(checked.assertCurrent(),e=>e.code==='SELECTION_PREPARATION_CHANGED');
 await assert.rejects(engine.checkedSelectionSources(request,id,undefined,new AbortController().signal),e=>e.code==='SELECTION_PREPARATION_CHANGED');engine.asrOperations.delete(activeKey);
 const original=records.get('source-1');writeFileSync(original.attempts[0].result.content.transcriptRefs[0].path,'changed');
 await assert.rejects(engine.checkedSelectionSources(request,id,undefined,new AbortController().signal));
});
