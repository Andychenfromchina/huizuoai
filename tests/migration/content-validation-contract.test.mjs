// stage2-r76 migration note: adapted from the R71 source tree
// (tests/migration/content-validation-contract.test.mjs, sha256 d616eafa…).
// The only change is the 1 core/packages→packages location(s): the R71 tree keeps
// them under core/, the candidate keeps them at the repository root (no core/ layer).
// All assertions, fixtures and imports are otherwise byte-identical to the R71 test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {perform,validator} from './helpers/video-validation-boundary.mjs';
import {stripTypeScriptTypes} from 'node:module';
const request={action:'render',ownerEpoch:'epoch',operationId:'original',task:{sessionId:'session',taskId:'task'},
 targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],source:{path:'/fixture/source.mp4',sha256:'a'.repeat(64),frameSeconds:12},content:{title:'标题'}};
for(const action of ['render','preview'])for(const field of ['title','subtitle','subtitleText'])test(action+' '+field+' uses 4096 Unicode scalar values, LF only, before dispatch',async()=>{
 for(const [text,allowed] of [['字'.repeat(4096),true],['字'.repeat(4097),false],['😀'.repeat(4096),true],['😀'.repeat(4097),false],['一\n二',true],['一\t二',false],['一\r二',false],['一\u007f二',false],['一\ud800二',false]]){
  const r=action==='render'?structuredClone(request):{action:'preview',ownerEpoch:'epoch',ref:{draftId:'draft',version:1},content:{}};
  r.content[field]=text;let dispatched=0;
  const out=await perform(r,async()=>{dispatched++;return {action}});
  assert.equal(out.value.ok,allowed,JSON.stringify({action,field,length:[...text].length,error:out.value.error}));
  assert.equal(dispatched,allowed?1:0);
  if(!allowed){assert.equal(out.value.error.field,'request.content.'+field);assert.equal(out.value.error.received_type,'string');assert.equal(out.value.error.execution.state,'NOT_STARTED');assert.equal(out.value.error.retryable,true);}
 }
});
test('real semantic and schema errors carry only their bounded value type through normalization',async()=>{
 for(const [patch,field,type] of [[{clip:{startSeconds:4,endSeconds:3}},'request.clip','object'],[{sourceTracks:{}},'request.sourceTracks','object'],[{content:{title:42}},'request.content.title','integer']]){
  let calls=0;const out=await perform({...request,...patch},async()=>{calls++;return {action:'render'}});
  assert.equal(calls,0);assert.equal(out.value.error.field,field);assert.equal(out.value.error.received_type,type);
  assert.equal(out.value.error.execution.state,'NOT_STARTED');assert.equal(out.value.error.raw,undefined);
 }
 const out=await perform(request,async()=>{throw Object.assign(Error('private-secret'),{code:'INVALID_REQUEST',field:'request.content.title',expected:'safe text',received_type:'string'});});
 assert.equal(out.value.error.execution.state,'UNKNOWN');assert.equal(out.value.error.retryable,false);assert.doesNotMatch(out.text,/private-secret/);
});

import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const storeSource=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-store.js',import.meta.url),'utf8');
const VideoWorksError=vm.runInNewContext('('+storeSource.slice(storeSource.indexOf('export class VideoWorksError'),storeSource.indexOf('export const fail')).replace('export ','')+')');
const boundaryRoot=process.env.R67_CONTRACT_BASELINE;
const boundaryPath=path=>boundaryRoot?boundaryRoot+'/'+path:new URL('../../'+path,import.meta.url);
const workSource=readFileSync(boundaryPath('app/input/packages/dsh-delivery-results/lib/work-service.js'),'utf8');
const action=workSource.slice(workSource.indexOf('function validateActionRequest('),workSource.indexOf('function workOperations('));
const validateWork=vm.runInNewContext('('+action+')',{VideoWorksError,fail:code=>{throw Error(code)},shape:()=>{},text:v=>typeof v==='string'&&!!v.trim()});
test('actual work-action preflight rejects unsupported cover text before invoking a renderer',()=>{
 for(const key of ['title','subtitle'])for(const [value,allowed] of [['字'.repeat(4096),true],['字'.repeat(4097),false],['😀'.repeat(4096),true],['😀'.repeat(4097),false],['一\n二',true],['一\t二',false],['一\r二',false],['一\u007f二',false],['一\ud800二',false]]){
  const request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'same-op',coverRevision:{[key]:value}};
  if(allowed)validateWork(request);else assert.throws(()=>validateWork(request));
 }
});
test('actual worker content gate has the same Unicode and control-character boundary',()=>{
 const py=String.raw`import ast,sys
from pathlib import Path
t=ast.parse(Path(sys.argv[1]).read_text());fn=next(n for n in t.body if isinstance(n,ast.FunctionDef) and n.name=='render')
gate=next(n for n in fn.body if isinstance(n,ast.For) and ast.unparse(n.target)=='name' and 'subtitleText' in ast.unparse(n.iter))
code=compile(ast.Module(body=[gate],type_ignores=[]),'<worker-content>','exec')
for name in ['title','subtitle','subtitleText']:
 for value,allowed in [('字'*4096,True),('字'*4097,False),('😀'*4096,True),('😀'*4097,False),('一\n二',True),('一\t二',False),('一\r二',False),('一\x7f二',False),('一\ud800二',False)]:
  content={name:value}
  try:exec(code,globals())
  except ValueError:assert not allowed,(name,len(value))
  else:assert allowed,(name,len(value))
`;
 const r=spawnSync('python3',['-B','-',boundaryRoot?boundaryPath('app/input/packages/dsh-local-media-drawing/render_settings.py'):fileURLToPath(boundaryPath('app/input/packages/dsh-local-media-drawing/render_settings.py'))],{input:py,encoding:'utf8'});
 assert.equal(r.status,0,r.stderr+r.stdout);
});

test('actual core cover repair preflight matches public render and work-service text limits',async()=>{
 const engine=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=engine.indexOf('  private async repairWorkInternal('),end=engine.indexOf('    const { task, input, source, content',start);
 const C=vm.runInNewContext(stripTypeScriptTypes('class C {'+engine.slice(start,end)+'};};C'),{AbortSignal,validateContentText:validator.validateContentText,
  safeText:v=>typeof v==='string'&&!!v.trim(),exact(){},fail:code=>{throw Error(code)}});
 const c=new C();c.identity=()=>({ownerEpoch:'epoch'});c.controller=new AbortController();c.bindings={reserveExecution(){},ingestExecution(){}};
 let calls=0;c.repairGeneratedCover=async()=>{calls++;return {ok:true}};
 for(const key of ['title','subtitle'])for(const [value,allowed] of [['字'.repeat(4096),true],['字'.repeat(4097),false],['😀'.repeat(4096),true],['😀'.repeat(4097),false],['一\n二',true],['一\t二',false],['一\u007f二',false]]){
  const before=calls,request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'original',coverRevision:{[key]:value}};
  const run=()=>c.repairWorkInternal(request,{reservation:{workId:'work',version:1}},undefined,{});
  if(allowed)await run();else await assert.rejects(run);
  assert.equal(calls-before,allowed?1:0);
 }
});
