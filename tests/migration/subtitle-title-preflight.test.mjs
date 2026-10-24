import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isAbsolute,resolve} from 'node:path';
import vm from 'node:vm';
import {registerHooks} from 'node:module';
// Same workspace module resolution as the existing task-settings/Host tests.
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {verifyTaskSettingsSnapshot,taskExecutionFor,sha256:settingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');

const source=readFileSync(new URL('../../app/agent-host/lib/pipelines.mjs',import.meta.url),'utf8');
// Evaluate the actual snapshot/execution helpers; legacy fixtures have no execution snapshot.
const executionHelpers=source.slice(source.indexOf('  function snapshotOf('),source.indexOf('  function taskReportFor('))
  + source.match(/  const currentOwner = [^\n]+/)[0];
const start=source.indexOf('  async function produceVideo(args, exec) {');
const end=source.indexOf('    if (!p) {',start);
function run(args,existing){
 const rec={pipelines:existing?{'produce:key':existing}:{}};
 const before=JSON.stringify(rec);
 const produce=vm.runInNewContext(executionHelpers+'\n('+source.slice(start,end)+'return {continued:true};})',{
  verifyTaskSettingsSnapshot,taskExecutionFor,settingsHash,ctx:{},originalCalls:new Map(),
  sidOf:()=> 'session',records:{get:()=>rec},isAbsolute,resolve,digest:()=> 'key',
  humanRequestSource:()=> 'human',latest:()=>undefined,DRIFT_CODES:new Set(),
  fail:(code,message,field)=>({status:'NEEDS_INPUT',error:{code,message,field}}),
  reply:p=>({pipeline:p.id,status:p.status}),
 });
 return produce(args,{}).then(result=>{assert.equal(JSON.stringify(rec),before);return result;});
}
test('new combined title and subtitle correction fails before pipeline allocation',async()=>{
 const result=await run({title:'new title',subtitleFixes:[{wordIndex:0,to:'word'}],newVersion:true});
 assert.equal(result.status,'NEEDS_INPUT');assert.equal(result.error.code,'SUBTITLE_FIXES_TITLE_UNSUPPORTED');assert.equal(result.error.field,'title');
});
test('subtitle-only correction and title-only revisions keep their existing path',async()=>{
 for(const args of [{subtitleFixes:[{wordIndex:0,to:'word'}],newVersion:true},{title:'new title',newVersion:true}])assert.equal((await run(args)).continued,true);
});
test('existing combined request keeps its recorded outcome and original continuation',async()=>{
 const args={title:'title',subtitleFixes:[{wordIndex:0,to:'word'}],newVersion:true};
 assert.equal((await run(args,{id:'original',status:'DONE',data:{humanSource:'human',version:1}})).pipeline,'original');
 assert.equal((await run(args,{id:'original',status:'NEEDS_ATTENTION',steps:[],data:{humanSource:'human',lastError:{execution:{state:'UNKNOWN'}}}})).continued,true);
});
