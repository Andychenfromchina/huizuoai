// stage2-r79 migration note: adapted from the R71 source tree
// (tests/migration/cover-composition-clock.test.mjs, sha256 0c11e11a0b99d86a14b65653ce24fa56d3d4b6a712a9e2f4998a1e005eeecf66).
// The only executable change is the video-settings engine path:
// core/packages/settings/video-settings/src/engine.ts (R71 layout) ->
// packages/settings/video-settings/src/engine.ts (candidate layout).
// Assertions and all other bytes are unchanged.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/\/$/,'');
const source=readFileSync(root+'/packages/settings/video-settings/src/engine.ts','utf8');
const start=source.indexOf('    if (request.sourcePlan && !selected.composition) {');
const end=source.indexOf('    await checkIngestAccess()',start);
assert.ok(start>0&&end>start);
const validationStart=source.indexOf('export function validateCoverIntent('),validationEnd=source.indexOf('\nfunction verifySubtitleDisplay(',validationStart);
assert.ok(validationStart >= 0 && validationEnd > validationStart);
const globals={clone:structuredClone,canonicalJson:JSON.stringify,fail:code=>{throw Error(code)},
 finiteRange:(v,a,b)=>typeof v==='number'&&Number.isFinite(v)&&v>=a&&v<=b,
 getStyle:()=>({subtitle:{enabled:true}})};
const validate=vm.runInNewContext('('+stripTypeScriptTypes(source.slice(validationStart,validationEnd).replace('export ',''))+')',globals);
const C=vm.runInNewContext(stripTypeScriptTypes('class C {async run(request,selected) { const retry=null,migration=false,trusted=null,signal=new AbortController().signal,operationId="unit-concat",sourceSelections=undefined,checkIngestAccess=async()=>{},tickIngestAccess=()=>{},id={ownerKey:"unit",check(){}},caps={},caller=undefined,session={id:"unit"};'+source.slice(start,end)+';return selected;}};C'),{...globals,AbortController});
const instance=new C();
const first={kind:'video',path:'/unit/first.mp4',sha256:'a'.repeat(64)},second={kind:'video',path:'/unit/second.mp4',sha256:'b'.repeat(64)};
const output={kind:'video',path:'/unit/composed.mp4',sha256:'c'.repeat(64)};
const targets=[{kind:'editing'},{kind:'cover',platform:'douyin',orientation:'vertical'}];
const request={task:{sessionId:'unit',taskId:'unit'},targets,sourcePlan:{mode:'concat',clips:[{source:first,startSeconds:0,endSeconds:10},{source:second,startSeconds:0,endSeconds:10}]}};
const selected={source:{...first,frameSeconds:12},content:{title:'拼接画面主题',subtitle:'对应原片画面'},styles:{}};
let compositionCalls=0;
instance.store={read:async()=>({})};instance.source=async(_state,value)=>structuredClone(value);
instance.bindings={inspectSource:async()=>({durationSeconds:20}),prepareIngest:async value=>({workingSource:{kind:value.kind,path:value.path,sha256:value.sha256},clock:{frameCount:600,durationSeconds:20}}),
 prepareComposition:async()=>{compositionCalls++;return {source:first,output:structuredClone(output),plan:{frameCount:600,durationSeconds:20}}},verifyComposition:async()=>{}};
validate(selected.content,selected.source,selected.styles,targets);
const result=await instance.run(request,selected);
assert.equal(compositionCalls,1);assert.equal(result.source.frameSeconds,12);
let post;try{validate(result.content,result.source,result.styles,targets)}catch(e){post=e.message;}
assert.equal(post,undefined);
// Execute the exact final-cover branch of the existing worker validation, not a renderer.
const py=String.raw`import ast,json,sys,math,re
from pathlib import Path
request=json.loads(sys.argv[2]);snapshot=request['snapshot']
tree=ast.parse(Path(sys.argv[1]).read_text())
exec(compile(ast.Module(body=[next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='number')],type_ignores=[]),'<number>','exec'),globals())
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='validate_request')
nodes=[n for n in fn.body if isinstance(n,ast.If) and (ast.unparse(n.test)=="request['mode'] == 'final'" or ast.unparse(n.test).startswith("request['mode'] == 'final' and "))]
assert len(nodes)==2
try:exec(compile(ast.Module(body=nodes,type_ignores=[]),sys.argv[1],'exec'),globals())
except ValueError as e:print(str(e))
`;
const formalSnapshot={id:'unit-snapshot',ownerKey:'unit',sessionId:'unit',taskId:'unit',workId:'unit-work',operationId:'unit-operation',reservationId:'unit-reservation',version:1,sha256:'d'.repeat(64),defaultsRevision:'e'.repeat(64),targets,styles:{covers:{douyin:{vertical:{subtitle:{enabled:true}}}}}};
const workerCheck=request=>{
 const worker=spawnSync('python3',['-B','-',root+'/app/input/packages/dsh-local-media-drawing/render_settings.py',JSON.stringify(request)],{input:py,encoding:'utf8'});
 assert.equal(worker.status,0,worker.stderr);return worker.stdout.trim();
};
const finalRequest={mode:'final',source:result.source,content:result.content,snapshot:formalSnapshot};
assert.equal(workerCheck(finalRequest),'');
for(const key of ['id','ownerKey','sessionId','taskId','workId','operationId','reservationId','version','sha256','defaultsRevision']){
 const missing=structuredClone(finalRequest);delete missing.snapshot[key];
 assert.equal(workerCheck(missing),'FORMAL_SNAPSHOT_REQUIRED: '+key);
}
for(const [key,value]of [['ownerKey',' '],['version',true],['sha256','bad'],['defaultsRevision','bad']]){
 const invalid=structuredClone(finalRequest);invalid.snapshot[key]=value;
 assert.equal(workerCheck(invalid),'FORMAL_SNAPSHOT_REQUIRED: '+key);
}
for(const [key,code]of [['title','COVER_TITLE_REQUIRED'],['subtitle','COVER_SUBTITLE_REQUIRED'],['frameSeconds','COVER_FRAME_REQUIRED']]){
 const invalid=structuredClone(finalRequest);delete (key==='frameSeconds'?invalid.source:invalid.content)[key];
 assert.equal(workerCheck(invalid),code);
}
console.log('actual composition → ingest → final worker cover contract PASS');

// The migration restores original inputs and then enters the same composition/ingest block.
const migrationStart=source.indexOf('    if(migration) {'),migrationEnd=source.indexOf('    assertOriginalColor(',migrationStart);
const migrate=vm.runInNewContext(stripTypeScriptTypes('(async function(selected,retry=null,failureObservation=undefined){const migration=true,request={targets:[]},caps={}; retry??={selection:{asrRuntime:{}}};'+source.slice(migrationStart,migrationEnd)+'return selected})'),{...globals,executionAudio(){},validateStyles(){}});
for(const prior of [{ingest:{originalSource:first}},{composition:{source:first,output}}]){
 const restored=await migrate.call({fonts:async()=>[],bindings:{}},{source:{...output,frameSeconds:12},styles:{},...prior});
 assert.equal(restored.source.frameSeconds,12);assert.equal(restored.source.path,first.path);
 assert.equal(restored.ingest,undefined);assert.equal(restored.composition,undefined);
 if(prior.composition){const next=await instance.run(request,restored);assert.equal(next.source.frameSeconds,12);}
}

const broll=structuredClone(request);broll.sourcePlan.mode='broll';broll.sourcePlan.clips=[{source:second,startSeconds:0,endSeconds:10,atSeconds:0}];
assert.equal((await instance.run(broll,{source:{...first,frameSeconds:12},content:{title:'画面主题',subtitle:'具体说明'},styles:{}})).source.frameSeconds,12);

// A corrected ASR manifest does not invalidate a successfully verified media ingest.
const pin={path:'/unit/runtime',sha256:'1'.repeat(64)},mediaRuntime={ffmpeg:pin,ffprobe:pin};
const oldAsr={worker:pin,producer:pin,runtimeManifest:{path:'/unit/asr.json',sha256:'2'.repeat(64)}};
const newAsr={...oldAsr,runtimeManifest:{...oldAsr.runtimeManifest,sha256:'3'.repeat(64)}};
const priorIngest={originalSource:first,workingSource:output,clock:{frameCount:600,durationSeconds:20}};
for(const variant of ['corrected','changed-media','changed-worker','changed-producer','changed-path','unchanged-manifest','different-failure']){
 const bindings={runtime:structuredClone(mediaRuntime),asrRuntime:structuredClone(newAsr)};
 if(variant==='changed-media')bindings.runtime.ffmpeg.sha256='4'.repeat(64);
 if(variant==='changed-worker')bindings.asrRuntime.worker={...pin,sha256:'4'.repeat(64)};
 if(variant==='changed-producer')bindings.asrRuntime.producer={...pin,sha256:'4'.repeat(64)};
 if(variant==='changed-path')bindings.asrRuntime.runtimeManifest.path='/unit/other.json';
 if(variant==='unchanged-manifest')bindings.asrRuntime=oldAsr;
 const recovered=await migrate.call({fonts:async()=>[],bindings},{source:{...output,frameSeconds:12},styles:{},ingest:structuredClone(priorIngest)},
  {selection:{runtime:mediaRuntime,asrRuntime:oldAsr}}, {result:{code:variant==='different-failure'?'ASR_TIMEOUT':'ASR_RESOURCE_CHANGED'}});
 if(variant==='corrected'){
  assert.deepEqual(recovered.ingest,priorIngest);assert.equal(recovered.source.path,output.path);
  let verifies=0,prepares=0;
  const verifying=new C();verifying.bindings={verifyIngest:async ingest=>{verifies++;assert.deepEqual(ingest,priorIngest);},prepareIngest:async()=>{prepares++;throw Error('DUPLICATE_INGEST');}};
  await verifying.run({targets,task:request.task},structuredClone(recovered));assert.equal(verifies,1);assert.equal(prepares,0);
  verifying.bindings.verifyIngest=async()=>{throw Error('SOURCE_CHANGED')};
  await assert.rejects(verifying.run({targets,task:request.task},structuredClone(recovered)),{message:'SOURCE_CHANGED'});assert.equal(prepares,0);
 }else{assert.equal(recovered.ingest,undefined,variant);assert.equal(recovered.source.path,first.path,variant);}
}
console.log('corrected ASR manifest retains and verifies original ingest without relaunch PASS');
