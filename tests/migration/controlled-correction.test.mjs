import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {safeError} from '../../core/packages/settings/video-settings/lib/types/validation.js';
import {videoErrorDetails as compiledDisplay} from '../../core/packages/client/ui-settings-video/lib/types/client/video-error-messages.js';
import {normalizeToolResult} from '../../app/agent-host/lib/tool-errors.mjs';
import {createWorld,createHost,loadHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';
import {perform} from './helpers/video-validation-boundary.mjs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const args={source:'/ws/source.mp4',title:'标题草案',coverSubtitle:'本片说明',coverFrameSeconds:0,coverOnly:true};
function harness(options={}) {
 const files=options.files??new Map(),world=options.world??createWorld(),renders=[];
 const records={...mod.records,createTaskRecords:({userDataRoot})=>mod.records.createTaskRecords({userDataRoot,fsImpl:{
  mkdirSync(){},readFileSync(p){if(!files.has(p))throw Object.assign(Error('absent'),{code:'ENOENT'});return files.get(p);},
  writeFileSync(p,b){if(options.refuseSave?.(JSON.parse(b)))throw Error('disk write failed');files.set(p,b);},renameSync(a,b){files.set(b,files.get(a));files.delete(a);}
 }})};
 const h=createHost({...mod,records},world,{userData:'unit-records',text:'给这个视频做一张封面，标题写本片主题'}),execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   renders.push(structuredClone(input.arguments.request));
   if(options.onRender)await options.onRender(input,renders.length);
   if(options.ownerResult)return options.ownerResult(input.arguments.request);
   if(options.realValidation){
    const checked=await perform(input.arguments.request,async()=>({action:'render',render:{version:1}}));
    if(!checked.value.ok)return checked;
    return execute(input);
   }
   if(renders.length===1&&!options.success){
    const error={code:'INVALID_REQUEST',field:'content.title',expected:'valid title',received_type:'string',stage:'render',operationId:input.arguments.request.operationId,execution:{state:'NOT_STARTED'},retryable:true,...options.error};
    return {value:{ok:false,error}};
   }
  }
  return execute(input);
 };
 return {...h,files,world,renders};
}
test('actual validator, perform and normalizer permit one same-operation correction and preserve the real rejection',async()=>{
 for(const [bad,good,field,type] of [
  [{title:'题'.repeat(10001)},{title:'本片的真实主题'},'request.content.title','string'],
 ]){
  const h=harness({realValidation:true}),initial={...args,...bad};
  const first=await h.call('produce_video',initial);
  assert.equal(first.error.code,'INVALID_REQUEST');assert.equal(first.error.execution?.state,'NOT_STARTED',JSON.stringify({bad,first}));
  assert.ok(first.error.field.startsWith(field));assert.equal(first.error.received_type,type);
  const changed=await h.call('produce_video',{...initial,...good});
  assert.equal(changed.status,'DONE',JSON.stringify(changed));assert.equal(changed.pipeline,first.pipeline);
  assert.equal(h.renders.length,2);assert.equal(h.renders[0].operationId,h.renders[1].operationId);
  const p=h.records.get(SID).pipelines[first.pipeline];assert.equal(p.data.corrections.length,1);
  assert.equal(p.data.corrections[0].originalError.field,first.error.field);
  await h.call('produce_video',{...initial,...good});assert.equal(h.renders.length,2);
 }
});
test('a proven pre-dispatch correction preserves original identity, rejection and arguments',async()=>{
 const h=harness();const first=await h.call('produce_video',args);const before=structuredClone(h.records.get(SID));
 const corrected=await h.call('produce_video',{...args,title:'准确的本片主题'});
 assert.equal(corrected.status,'DONE',JSON.stringify(corrected));assert.equal(corrected.pipeline,first.pipeline);
 assert.equal(h.renders.length,2);assert.equal(h.renders[1].operationId,h.renders[0].operationId);
 assert.equal(h.renders[1].content.title,'准确的本片主题');
 const p=h.records.get(SID).pipelines[first.pipeline];assert.equal(p.data.corrections.length,1);
 assert.deepEqual(p.data.corrections[0].originalArgs,args);
 assert.deepEqual(p.data.corrections[0].originalError,before.pipelines[first.pipeline].data.lastError);
 assert.equal(p.data.corrections[0].operationId,h.renders[0].operationId);
 assert.ok(p.steps.some(s=>s.state==='FAILED'&&s.rejection?.execution.state==='NOT_STARTED'));
 await h.call('produce_video',{...args,title:'准确的本片主题'});assert.equal(h.renders.length,2);
});
test('unchanged arguments never replay a rejected call',async()=>{
 const h=harness();await h.call('produce_video',args);await h.call('produce_video',args);assert.equal(h.renders.length,1);
});
test('a correction does not depend on JSON object property order',async()=>{
 const h=harness();await h.call('produce_video',args);
 const reordered=Object.fromEntries(Object.entries({...args,title:'准确的本片主题'}).reverse());
 assert.equal((await h.call('produce_video',reordered)).status,'DONE');assert.equal(h.renders.length,2);
});
for(const [name,error] of [
 ['unknown',{execution:{state:'UNKNOWN'}}],['missing execution',{execution:undefined}],
 ['wrong operation',{operationId:'another-operation'}],['wrong stage',{stage:'read'}],
 ['not retryable',{retryable:false}],['no actionable field',{field:undefined}],
])test(name+' cannot authorize a corrected dispatch',async()=>{
 const h=harness({error});await h.call('produce_video',args);const r=await h.call('produce_video',{...args,title:'准确的本片主题'});
 assert.notEqual(r.status,'DONE');assert.equal(h.renders.length,1);
});
test('a correction cannot also change source, identity or unrelated requested behavior',async()=>{
 for(const patch of [{source:'/ws/other.mp4'},{coverSubtitle:'另一个主题'},{newVersion:true}]){
  const h=harness();await h.call('produce_video',args);await h.call('produce_video',{...args,title:'准确的本片主题',...patch});assert.equal(h.renders.length,1);
 }
});
test('persisted rejection survives a restart, while a crashed dispatch stays query-only',async()=>{
 const h=harness();await h.call('produce_video',args);
 const resumed=harness({files:h.files,world:h.world,success:true});const r=await resumed.call('produce_video',{...args,title:'准确的本片主题'});
 assert.equal(r.status,'DONE',JSON.stringify(r));assert.equal(resumed.renders.length,1);
 const crashed=harness({onRender(){throw Error('connection disappeared');}});await crashed.call('produce_video',args);
 const unknown=harness({files:crashed.files,world:crashed.world,success:true});await unknown.call('produce_video',{...args,title:'准确的本片主题'});assert.equal(unknown.renders.length,0);
});
test('concurrent corrected calls dispatch once',{timeout:1000},async()=>{
 let release,entered;const waiting=new Promise(r=>{entered=r});
 const h=harness({async onRender(_input,n){if(n===2){entered();await new Promise(r=>{release=r});}}});
 await h.call('produce_video',args);const one=h.call('produce_video',{...args,title:'准确的本片主题'});
 await waiting;const two=await h.call('produce_video',{...args,title:'准确的本片主题'});assert.equal(two.error.code,'PIPELINE_BUSY');release();assert.equal((await one).status,'DONE');assert.equal(h.renders.length,2);
});
test('correction persistence failure stops before dispatch and keeps the durable original',async()=>{
 let refuse=false;const h=harness({refuseSave:r=>refuse&&Object.values(r.pipelines).some(p=>p.data.corrections?.length)});
 const first=await h.call('produce_video',args);refuse=true;
 const result=await h.call('produce_video',{...args,title:'准确的本片主题'});assert.notEqual(result.status,'DONE');assert.equal(h.renders.length,1);
 const restarted=harness({files:h.files,world:h.world,success:true});
 assert.deepEqual(restarted.records.get(SID).pipelines[first.pipeline].data.args,args);
 assert.equal((await restarted.call('produce_video',{...args,title:'准确的本片主题'})).status,'DONE');
});
test('revoked source access is checked again through the real tool guard',async()=>{
 const h=harness();await h.call('produce_video',args);
 h.ctx.tools.guard(input=>input.name==='baishang_local_exec'?'source grant revoked':undefined);
 const result=await h.call('produce_video',{...args,title:'准确的本片主题'});
 assert.notEqual(result.status,'DONE');assert.equal(h.renders.length,1);
});
test('owner revocation or cancellation during a return cannot create a safe-correction proof',async()=>{
 for(const kind of ['owner','cancel']){
  const controller=new AbortController();
  const h=harness({onRender(){if(kind==='owner')h.world.memberChanged=true;else controller.abort();}});
  const registered=h.ctx.tools.get('produce_video');
  await registered.execute(args,{callId:'cancel-original',agent:{id:'employee',session:h.ctx.sessions.get(SESSION)},token:{},signal:controller.signal});h.world.memberChanged=false;
  const p=Object.values(h.records.get(SID).pipelines)[0];assert.equal(p.steps.findLast(s=>s.stage==='render').rejection,undefined);
  await h.call('produce_video',{...args,title:'准确的本片主题'});assert.equal(h.renders.length,1);
 }
});
test('correction retains the original task and stops after task or epoch drift',async()=>{
 for(const kind of ['task','epoch']){
  const h=harness();await h.call('produce_video',args);
  if(kind==='task')h.world.task={sessionId:SESSION,taskId:'another-task'};
  else {const execute=h.ctx.tools.execute;h.ctx.tools.execute=async input=>{
   const r=await execute(input);if(input.name==='video_settings'&&input.arguments.request.action==='read')r.value.ownerEpoch='epoch-2';return r;
  };}
  const r=await h.call('produce_video',{...args,title:'准确的本片主题'});
  assert.equal(r.error.code,'MEMBER_CHANGED');assert.equal(h.renders.length,1);
 }
});
test('subtitle and frame corrections update their exact fields, and repeated validation failures retain the chain',async()=>{
 for(const [field,key,value] of [['content.subtitle','coverSubtitle','准确副标题'],['source.frameSeconds','coverFrameSeconds',12]]){
  const h=harness({error:{field}});const original=await h.call('produce_video',args);
  const r=await h.call('produce_video',{...args,[key]:value});assert.equal(r.status,'DONE');assert.equal(r.pipeline,original.pipeline);
  assert.equal(key==='coverSubtitle'?h.renders[1].content.subtitle:h.renders[1].source.frameSeconds,value);
 }
 const h=harness();const original=await h.call('produce_video',args);
 const execute=h.ctx.tools.execute;h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'&&input.arguments.request.content.title==='第二草案')return {value:{ok:false,error:{code:'INVALID_REQUEST',field:'content.title',expected:'valid title',execution:{state:'NOT_STARTED'},retryable:true,stage:'render',operationId:input.arguments.request.operationId}}};
  return execute(input);
 };
 await h.call('produce_video',{...args,title:'第二草案'});
 const r=await h.call('produce_video',{...args,title:'最终主题'});assert.equal(r.status,'DONE');
 const p=h.records.get(SID).pipelines[original.pipeline];assert.equal(p.data.corrections.length,2);
 assert.deepEqual(p.data.corrections.map(c=>c.originalArgs.title),[args.title,'第二草案']);
});

test('real semantic errors survive read-only task_status and Chinese UI projection',async()=>{
 const h=harness({realValidation:true});const first=await h.call('produce_video',{...args,title:'题'.repeat(4097)});
 const renders=h.renders.length;const status=await h.call('task_status',{jobId:first.pipeline});
 assert.equal(h.renders.length,renders);assert.equal(status.pipelineStatus.error.received_type,'string');
 const {readFileSync}=await import('node:fs'),{stripTypeScriptTypes}=await import('node:module'),vm=await import('node:vm');
 const dir=new URL('../../core/packages/client/ui-settings-video/src/client/',import.meta.url);
 const source=readFileSync(new URL('video-error-contract.ts',dir),'utf8')+readFileSync(new URL('video-error-messages.ts',dir),'utf8').replace(/^import .*\n/gm,'');
 const display=vm.runInNewContext(stripTypeScriptTypes(source.replace(/^export /gm,''))+'; (value)=>videoErrorDetails(JSON.parse(value))');
 const shown=display(JSON.stringify(status.pipelineStatus.error));
 assert.equal(shown.received_type,'string');assert.match(shown.expected,/4096/);assert.equal(shown.field,'request.content.title');
 const unknown=display(JSON.stringify({...status.pipelineStatus.error,execution:{state:'UNKNOWN'}}));
 assert.equal(unknown.correctable,false);assert.doesNotMatch(unknown.hint,/重新调用/);
});

test('the actual model-facing compact schema documents all three cover clocks and text limits',()=>{
 const view=mod.views.modelToolView({name:'produce_video',...mod.pipelines.TOOL_DEFS.produce_video});
 for(const word of ['原素材','组合源','已有成片'])assert.match(view.parameters.properties.coverFrameSeconds.description,new RegExp(word));
 assert.match(view.parameters.properties.title.description,/4096/);
 assert.match(view.parameters.properties.coverSubtitle.description,/4096/);
});

test('known request roots and subfields map narrowly; unknown namespaces cannot authorize a correction',async()=>{
 for(const [field,initial,patch] of [
  ['request.sourceTracks',{sourceTracks:{video:1}},{sourceTracks:{video:2}}],
  ['request.sourceTracks.video',{sourceTracks:{video:1}},{sourceTracks:{video:2}}],
  ['request.clip',{coverOnly:false,covers:[{platform:'douyin',orientation:'vertical'}],trim:{start_ms:0,duration_ms:2000}},{trim:{start_ms:1000,duration_ms:2000}}],
  ['request.clip.endSeconds',{coverOnly:false,covers:[{platform:'douyin',orientation:'vertical'}],trim:{start_ms:0,duration_ms:2000}},{trim:{start_ms:0,duration_ms:3000}}],
 ]){
  const h=harness({error:{field}});await h.call('produce_video',{...args,...initial});
  const r=await h.call('produce_video',{...args,...initial,...patch});
  assert.equal(r.status,'DONE',JSON.stringify({field,r}));assert.equal(h.renders.length,2);
  assert.equal(h.renders[0].operationId,h.renders[1].operationId);
 }
 for(const field of ['request.request.content.title','unexpected.content.title','request.sourceTracks.path']){
  const h=harness({error:{field}});await h.call('produce_video',args);await h.call('produce_video',{...args,title:'另一个合法标题'});assert.equal(h.renders.length,1);
 }
});


const readSource=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const uiRoot='core/packages/client/ui-settings-video/src/client/';
const display=vm.runInNewContext(stripTypeScriptTypes((readSource(uiRoot+'video-error-contract.ts')+readSource(uiRoot+'video-error-messages.ts').replace(/^import .*\n/gm,'')).replace(/^export /gm,''))+';(s)=>videoErrorDetails(JSON.parse(s))');
let clientFactory;
new Function('window',readSource('app/input/packages/dsh-delivery-results/lib/client.js').replace('return module.exports;','module.exports.__errors=VideoErrorPresentation;return module.exports;'))({__ModuleLoader__:{load(entry){clientFactory=entry.factory}}});
const delivery=clientFactory(id=>id==='@deepseek-ai/dsh-client-store'?{defineStore:x=>x}:{}).__errors;
const displays=[e=>display(JSON.stringify(e)),compiledDisplay,e=>delivery.videoErrorDetails(e)];
const work=readSource('app/input/packages/dsh-delivery-results/lib/work-service.js'),store=readSource('app/input/packages/dsh-delivery-results/lib/work-store.js');
const VideoWorksError=new Function('return ('+store.slice(store.indexOf('export class VideoWorksError'),store.indexOf('export const fail')).replace('export ','')+')')();
const workText=work.slice(work.indexOf('const text ='),work.indexOf('\n\n',work.indexOf('const text =')));
const workShape=work.slice(work.indexOf('function shape('),work.indexOf('function json('));
const workPreflight=work.slice(work.indexOf('function validateActionRequest('),work.indexOf('function workOperations('));
const validateWork=new Function('VideoWorksError','object','fail',workText+workShape+workPreflight+';return validateActionRequest')(VideoWorksError,v=>v!==null&&typeof v==='object'&&!Array.isArray(v),code=>{throw new VideoWorksError(code)});
const engine=readSource('core/packages/settings/video-settings/src/engine.ts');
const coverIntent=new Function('getStyle','finiteRange','fail',stripTypeScriptTypes(engine.slice(engine.indexOf('export function validateCoverIntent('),engine.indexOf('\nfunction verifyCoverMeasurement(')).replace('export ',''))+';return validateCoverIntent')(()=>({subtitle:{enabled:false}}),(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b,code=>{throw Object.assign(Error(code),{code})});
const normalizedOwner=(request,fn)=>{
 let caught;try{fn()}catch(e){caught=e}assert.ok(caught,'actual owner must reject');
 const error=caught instanceof VideoWorksError?caught:safeError(caught);
 const result=normalizeToolResult({tool:'video_settings_render',args:{request},result:{isError:false,value:{ok:false,error},text:''}});
 return {...result,value:JSON.parse(result.text)};
};
for(const [name,patch,field,type,expected] of [
 ['normal title control',{content:{title:'题'.repeat(4097)}},'request.content.title','string',/4096/],
 ['sourceTracks parent',{sourceTracks:{}},'request.sourceTracks','object',/video 或 audio/],
 ['sourceTracks video',{sourceTracks:{video:'wrong'}},'request.sourceTracks.video','string',/^整数$/],
 ['sourceTracks audio',{sourceTracks:{audio:1.5}},'request.sourceTracks.audio','number',/^整数$/],
 ['clip order',{clip:{startSeconds:4,endSeconds:3}},'request.clip','object',/^0 <= startSeconds < endSeconds，均为有限秒数且范围位于实际素材内$/],
])test('actual '+name+' survives perform, normalizer, task_status and both UI consumers',async()=>{
 const h=harness({realValidation:true,onRender(input){Object.assign(input.arguments.request,patch)}});
 const first=await h.call('produce_video',args),status=await h.call('task_status',{jobId:first.pipeline});
 assert.equal(h.renders.length,1);const error=status.pipelineStatus.error;
 assert.equal(error.field,field);assert.equal(error.received_type,type);
 for(const show of displays){const shown=show(error);assert.equal(shown.field,field);assert.equal(shown.received_type,type);assert.match(shown.expected,expected);
  const unknown=show({...error,retryable:true,execution:{state:'UNKNOWN'}});assert.equal(unknown.correctable,false);assert.doesNotMatch(unknown.hint,/重新调用|可修正/);}
});
test('actual missing-cover intent retains its three-clock guidance through status and both displays',async()=>{
 const h=harness({ownerResult:request=>normalizedOwner(request,()=>coverIntent({title:'真实标题'},{kind:'video'}, {},[{kind:'cover'}]))});
 const first=await h.call('produce_video',args),status=await h.call('task_status',{jobId:first.pipeline});
 assert.equal(h.renders.length,1);const error=status.pipelineStatus.error;assert.equal(error.code,'COVER_FRAME_REQUIRED');
 for(const show of displays){const shown=show(error);assert.equal(shown.field,'source.frameSeconds',JSON.stringify({error,shown}));assert.match(shown.expected,/原素材.*组合源.*已有成片/);assert.doesNotMatch(shown.message,/未识别/);assert.equal(shown.correctable,false);}
});
for(const [key,value,type,expected] of [['title','题'.repeat(4097),'string',/4096/],['subtitle',['not text'],'array',/4096/],['frameSeconds',-1,'integer',/大于或等于 0 的有限秒数/]])test('actual work '+key+' preflight retains its public context through status and both displays',async()=>{
 const h=harness({ownerResult:request=>normalizedOwner(request,()=>validateWork({action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:request.operationId,coverRevision:{[key]:value}}))});
 const first=await h.call('produce_video',args),status=await h.call('task_status',{jobId:first.pipeline});const error=status.pipelineStatus.error;
 assert.equal(h.renders.length,1);assert.equal(error.received_type,type);
 for(const show of displays){const shown=show(error);assert.equal(shown.field,'request.coverRevision.'+key);assert.equal(shown.received_type,type);assert.match(shown.expected,expected);assert.equal(shown.correctable,false);}
});
test('new diagnostics keep the closed projection and never expose arbitrary context or enable unknown retry',()=>{
 for(const field of ['request.coverRevision.secret','request.sourceTracks.apiKey','request.coverRevision.title\nsecret','/private/source.mov','unknown.publicField'])for(const show of displays){
  const shown=show({code:'INVALID_REQUEST',field,expected:'private worker text',received_type:'credential',execution:{state:'UNKNOWN'},retryable:true,message:'secret input'});
  assert.equal(shown.field,undefined);assert.equal(shown.expected,undefined);assert.equal(shown.received_type,undefined);assert.equal(shown.correctable,false);assert.doesNotMatch(JSON.stringify(shown),/secret|credential|private/);
 }
 for(const show of displays){const shown=show({code:'INVALID_REQUEST',field:'request.sourceTracks.unregistered',expected:'private worker text'});assert.notEqual(shown.field,'request.sourceTracks.unregistered');assert.equal(shown.expected,undefined);}
});
