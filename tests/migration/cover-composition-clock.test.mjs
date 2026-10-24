import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
const root=new URL('../../',import.meta.url).pathname.replace(/\/$/,'');
const source=readFileSync(root+'/core/packages/settings/video-settings/src/engine.ts','utf8');
const start=source.indexOf('    if (request.sourcePlan && !selected.composition) {');
const end=source.indexOf('    await checkIngestAccess()',start);
assert.ok(start>0&&end>start);
const validationStart=source.indexOf('export function validateCoverIntent('),validationEnd=source.indexOf('\nfunction verifySubtitleDisplay(',validationStart);
assert.ok(validationStart >= 0 && validationEnd > validationStart);
const globals={clone:structuredClone,canonicalJson:JSON.stringify,fail:code=>{throw Error(code)},
 finiteRange:(v,a,b)=>typeof v==='number'&&Number.isFinite(v)&&v>=a&&v<=b,
 getStyle:()=>({subtitle:{enabled:true}})};
const validate=vm.runInNewContext('('+stripTypeScriptTypes(source.slice(validationStart,validationEnd).replace('export ',''))+')',globals);
const C=vm.runInNewContext(stripTypeScriptTypes('class C {async run(request,selected) { const retry=null,migration=false,trusted=null,signal=new AbortController().signal,operationId="unit-concat",checkIngestAccess=async()=>{},tickIngestAccess=()=>{},id={ownerKey:"unit",check(){}},caps={},caller=undefined,session={id:"unit"};'+source.slice(start,end)+';return selected;}};C'),{...globals,AbortController});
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
const py=String.raw`import ast,json,sys,math
from pathlib import Path
request=json.loads(sys.argv[2]);snapshot=request['snapshot']
tree=ast.parse(Path(sys.argv[1]).read_text())
exec(compile(ast.Module(body=[next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='number')],type_ignores=[]),'<number>','exec'),globals())
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='validate_request')
node=[n for n in fn.body if isinstance(n,ast.If) and isinstance(n.test,ast.Compare) and ast.unparse(n.test)=="request['mode'] == 'final'"][-1]
try:exec(compile(ast.Module(body=[node],type_ignores=[]),sys.argv[1],'exec'),globals())
except ValueError as e:print(str(e))
`;
const worker=spawnSync('python3',['-B','-',root+'/app/input/packages/dsh-local-media-drawing/render_settings.py',JSON.stringify({mode:'final',source:result.source,content:result.content,snapshot:{targets,styles:{covers:{douyin:{vertical:{subtitle:{enabled:true}}}}}}})],{input:py,encoding:'utf8'});
assert.equal(worker.status,0,worker.stderr);assert.equal(worker.stdout.trim(),'');
console.log('actual composition → ingest → final worker cover contract PASS');

// The migration restores original inputs and then enters the same composition/ingest block.
const migrationStart=source.indexOf('    if(migration) {'),migrationEnd=source.indexOf('    assertOriginalColor(',migrationStart);
const migrate=vm.runInNewContext(stripTypeScriptTypes('(async function(selected){const migration=true,request={targets:[]},caps={};'+source.slice(migrationStart,migrationEnd)+'return selected})'),{clone:structuredClone,executionAudio(){},validateStyles(){},fail:globals.fail});
for(const prior of [{ingest:{originalSource:first}},{composition:{source:first,output}}]){
 const restored=await migrate.call({fonts:async()=>[]},{source:{...output,frameSeconds:12},styles:{},...prior});
 assert.equal(restored.source.frameSeconds,12);assert.equal(restored.source.path,first.path);
 assert.equal(restored.ingest,undefined);assert.equal(restored.composition,undefined);
 if(prior.composition){const next=await instance.run(request,restored);assert.equal(next.source.frameSeconds,12);}
}

const broll=structuredClone(request);broll.sourcePlan.mode='broll';broll.sourcePlan.clips=[{source:second,startSeconds:0,endSeconds:10,atSeconds:0}];
assert.equal((await instance.run(broll,{source:{...first,frameSeconds:12},content:{title:'画面主题',subtitle:'具体说明'},styles:{}})).source.frameSeconds,12);
