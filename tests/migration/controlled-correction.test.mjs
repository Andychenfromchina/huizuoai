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
registerHooks({load(url,context,next){
 if(process.env.HUIZUO_TEST_PIPELINES_BEFORE&&url===new URL('../../app/agent-host/lib/pipelines.mjs',import.meta.url).href)
  return {format:'module',source:readFileSync(process.env.HUIZUO_TEST_PIPELINES_BEFORE,'utf8'),shortCircuit:true};
 return next(url,context);
},resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const args={source:'/ws/source.mp4',title:'标题草案',coverSubtitle:'本片说明',coverFrameSeconds:0,coverOnly:true};
function harness(options={}) {
 const files=options.files??new Map(),world=options.world??createWorld(),renders=[];
 const records={...mod.records,createTaskRecords:({userDataRoot})=>mod.records.createTaskRecords({userDataRoot,fsImpl:{
  mkdirSync(){},readFileSync(p){if(!files.has(p))throw Object.assign(Error('absent'),{code:'ENOENT'});return files.get(p);},
  writeFileSync(p,b){if(options.refuseSave?.(JSON.parse(b)))throw Error('disk write failed');files.set(p,b);},renameSync(a,b){files.set(b,files.get(a));files.delete(a);options.afterSave?.(JSON.parse(files.get(b)),files);}
 }})};
 const h=createHost({...mod,records},world,{userData:'unit-records',text:options.text??'给这个视频做一张封面，标题写本片主题'}),execute=h.ctx.tools.execute;
 if(world.cgWorks)h.services.set('videoWorks',world.cgWorks);
 h.ctx.tools.execute=async input=>{
  world.cgAgent=input.agent;
  if(input.name==='video_settings_render'){
   if(options.prepareSources&&input.arguments.request.selectionGoal&&!input.arguments.request.selectionSources)return execute(input);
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
  if(options.onTool){const result=await options.onTool(input,world);if(result!==undefined)return result;}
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
 assert.equal(before.settingsSnapshots[first.pipeline].schema,'huizuo-task-settings.v3');
 const corrected=await h.call('produce_video',{...args,title:'准确的本片主题'});
 assert.equal(corrected.status,'DONE',JSON.stringify(corrected));assert.equal(corrected.pipeline,first.pipeline);
 assert.equal(h.renders.length,2);assert.equal(h.renders[1].operationId,h.renders[0].operationId);
 assert.equal(h.renders[1].content.title,'准确的本片主题');
 const p=h.records.get(SID).pipelines[first.pipeline];assert.equal(p.data.corrections.length,1);
 assert.deepEqual(Object.keys(h.records.get(SID).pipelines),Object.keys(before.pipelines));
 assert.equal(p.data.inputRequestKey,before.pipelines[first.pipeline].data.inputRequestKey);
 assert.deepEqual(p.data.task,before.pipelines[first.pipeline].data.task);
 assert.deepEqual(h.records.get(SID).settingsSnapshots,before.settingsSnapshots);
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
 const h=harness();const first=await h.call('produce_video',args);
 const resumed=harness({files:h.files,world:h.world,success:true});const r=await resumed.call('produce_video',{...args,title:'准确的本片主题'});
 assert.equal(r.status,'DONE',JSON.stringify(r));assert.equal(resumed.renders.length,1);
 assert.equal(r.pipeline,first.pipeline);
 assert.equal(resumed.renders[0].operationId,h.renders[0].operationId);
 await resumed.call('produce_video',{...args,title:'准确的本片主题'});assert.equal(resumed.renders.length,1);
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

test('returned font failure stays UNKNOWN without being described as a missing return or retried',async()=>{
 const h=harness({error:{code:'FONT_UNAVAILABLE',execution:{state:'UNKNOWN'},retryable:false}});
 const first=await h.call('produce_video',args);
 const saved=h.records.get(SID).pipelines[first.pipeline];
 const failed=structuredClone(saved.steps.find(s=>s.stage==='render'));
 assert.ok(failed.end);assert.equal(failed.code,'FONT_UNAVAILABLE');assert.equal(failed.state,'STARTED');
 const resumed=harness({files:h.files,world:h.world,success:true});
 const next=await resumed.call('produce_video',args);
 assert.equal(next.error.code,'OUTCOME_UNKNOWN');
 assert.match(next.error.message,/FONT_UNAVAILABLE/);assert.doesNotMatch(next.error.message,/返回前中断/);
 assert.equal(next.error.execution.state,'UNKNOWN');
 assert.equal(resumed.renders.length,0);assert.equal(h.renders.length,1);
 assert.deepEqual(resumed.records.get(SID).pipelines[first.pipeline].steps.find(s=>s.stage==='render'),failed);
});

test('a render that actually lost its reply still reports interruption and remains query-only',async()=>{
 const h=harness({onRender(){throw Error('transport gone');}});
 const first=await h.call('produce_video',args);
 const resumed=harness({files:h.files,world:h.world,success:true});
 const next=await resumed.call('produce_video',args);
 assert.equal(next.error.code,'OUTCOME_UNKNOWN');assert.match(next.error.message,/返回前中断/);
 assert.equal(resumed.renders.length,0);assert.equal(h.renders.length,1);
});

for(const [label,reply,code,rejected] of [
 ['resolved TOOL_ERROR',{isError:true,error:{info:{code:'TOOL_ERROR'}},content:[{type:'text',text:'generic tool failure'}]},'TOOL_ERROR',false],
 ['resolved error without code',{isError:true,content:[{type:'text',text:'generic tool failure'}]},'TOOL_ERROR',false],
 ['coded rejected promise',null,'ETIMEDOUT',true],
])test(label+' records return provenance without replay or rewriting the failed step',async()=>{
 const h=harness(rejected?{onRender(){throw Object.assign(Error('transport gone'),{code});}}:{ownerResult:()=>reply});
 const first=await h.call('produce_video',args),failed=structuredClone(h.records.get(SID).pipelines[first.pipeline].steps.find(s=>s.stage==='render'));
 assert.equal(failed.code,code);assert.ok(failed.end);assert.equal(failed.state,'STARTED');
 const resumed=harness({files:h.files,world:h.world,success:true}),next=await resumed.call('produce_video',args);
 assert.equal(next.pipeline,first.pipeline);assert.equal(next.error.code,'OUTCOME_UNKNOWN');assert.equal(next.error.execution.state,'UNKNOWN');
 if(rejected)assert.match(next.error.message,/返回前中断/);
 else {assert.doesNotMatch(next.error.message,/返回前中断/);assert.match(next.error.message,/已返回/);}
 assert.match(next.error.message,new RegExp(code));
 assert.equal(resumed.renders.length,0);assert.equal(h.renders.length,1);
 assert.deepEqual(resumed.records.get(SID).pipelines[first.pipeline].steps.find(s=>s.stage==='render'),failed);
});

test('legacy ended TOOL_ERROR has unknown return provenance and gets neutral wording',async()=>{
 const h=harness({onRender(){throw Error('lost');}});const first=await h.call('produce_video',args);
 // Old journal format has end/code but no actual return/rejection provenance.
 for(const [path,bytes] of h.files){const row=JSON.parse(bytes);for(const p of Object.values(row.pipelines??{}))for(const s of p.steps)delete s.toolOutcome;h.files.set(path,JSON.stringify(row));}
 const resumed=harness({files:h.files,world:h.world,success:true}),before=structuredClone(resumed.records.get(SID).pipelines[first.pipeline].steps);
 const next=await resumed.call('produce_video',args);
 assert.equal(next.error.execution.state,'UNKNOWN');assert.doesNotMatch(next.error.message,/返回前中断|已返回/);assert.match(next.error.message,/TOOL_ERROR/);
 assert.equal(resumed.renders.length,0);assert.deepEqual(resumed.records.get(SID).pipelines[first.pipeline].steps.filter(s=>s.stage==='render'),before.filter(s=>s.stage==='render'));
});

test('multi-source recovery reads the render journal after step save but before attention save',async()=>{
 const world=createWorld({engine:{},pages:1,folders:{'/materials/clips':['A.mp4','B.mp4']}});
 let refuse=false;
 const h=harness({world,text:'按大陈人设剪辑 clips 文件夹',prepareSources:true,
  error:{code:'FONT_UNAVAILABLE',execution:{state:'UNKNOWN'},retryable:false},
  refuseSave:row=>refuse&&Object.values(row.pipelines).some(p=>p.status==='NEEDS_ATTENTION'&&p.steps.some(s=>s.stage==='render'&&s.end))});
 let first=await h.call('produce_video',{sourceFolder:'clips',roles:['大陈']});
 assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
 for(const s of first.sources)if(s.nextOffset!==null)await h.call('produce_video',{selectionPage:{operationId:s.operationId,offset:0}});
 const p=h.records.get(SID).pipelines[first.pipeline],ms=p.data.multiSource;
 const selectionPlan={operationId:ms.planOperationId,reason:'保留各素材开场',parts:ms.clips.map(c=>({operationId:c.operationId,...c.selection,ranges:[{startSeconds:0,endSeconds:1}]}))};
 refuse=true;await h.call('produce_video',{selectionPlan}).catch(()=>{});
 const resumed=harness({files:h.files,world:h.world,success:true,text:'按大陈人设剪辑 clips 文件夹'}),saved=resumed.records.get(SID).pipelines[first.pipeline];
 assert.equal(saved.status,'RUNNING');const failed=structuredClone(saved.steps.find(s=>s.stage==='render'));
 assert.equal(failed.code,'FONT_UNAVAILABLE');assert.ok(failed.end);assert.equal(failed.state,'STARTED');
 const next=await resumed.call('produce_video',{selectionPlan});
 assert.equal(next.pipeline,first.pipeline);assert.equal(next.error.code,'OUTCOME_UNKNOWN');assert.equal(next.error.execution.state,'UNKNOWN');
 assert.match(next.error.message,/多素材合成/);assert.match(next.error.message,/FONT_UNAVAILABLE/);assert.doesNotMatch(next.error.message,/返回前中断/);
 assert.equal(resumed.renders.length,0);assert.equal(h.renders.length,1);
 assert.deepEqual(resumed.records.get(SID).pipelines[first.pipeline].steps.find(s=>s.stage==='render'),failed);
});


test('a returned durable pre-media proof resumes one changed input while retaining the original UNKNOWN step',async()=>{
 const {sha256:settingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');
 const {stepTools}=await import('./helpers/pipeline-fake-host.mjs');let calls=0;
 const h=harness({ownerResult:request=>{
  if(++calls>1)return cgCommit(h,request);
  const {ownerEpoch,continuation,...input}=request;
  return {value:{ok:false,action:'render',error:{code:'FONT_UNAVAILABLE',retryable:false,stage:'render',operationId:request.operationId,
   execution:{state:'UNKNOWN'},preMediaRejection:{revision:2,inputDigest:settingsHash(input),inputRevision:h.world.revision()}}}};
 }});
 const first=await h.call('produce_video',args),p=h.records.get(SID).pipelines[first.pipeline];
 const failed=structuredClone(p.steps.findLast(s=>s.stage==='render'));
 assert.equal(failed.execution.state,'UNKNOWN');assert.ok(failed.preMediaRejection,'real structured proof retained after the actual return');
 const second=await h.call('produce_video',{...args,title:'修后同素材标题'});
 assert.equal(second.status,'DONE',JSON.stringify(second));assert.equal(second.pipeline,first.pipeline);
 assert.equal(h.renders.length,2);assert.equal(h.renders[1].operationId,h.renders[0].operationId);
 assert.deepEqual(p.steps.find(s=>s.callId===failed.callId),failed);
 const {ownerEpoch,continuation,...next}=h.renders[1];
 assert.equal(continuation.originalInputDigest,failed.preMediaRejection.proof.inputDigest);
 assert.equal(continuation.successorInputDigest,settingsHash(next));
 assert.equal(next.content.title,'修后同素材标题');assert.deepEqual(p.data.args,args);
 await h.call('produce_video',{...args,title:'再一次修改不可重放'});assert.equal(h.renders.length,2);
});

function durableFailure(request,revision) {
 const {ownerEpoch,continuation,...input}=request;
 return {value:{ok:false,action:'render',error:{code:'FONT_UNAVAILABLE',retryable:false,stage:'render',operationId:request.operationId,
  execution:{state:'UNKNOWN'},preMediaRejection:{revision:2,inputDigest:canonicalSettingsHash(input),inputRevision:revision}}}};
}
const {sha256:canonicalSettingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');
test('pre-media consumer rejects text-only, thrown, malformed, and isError proofs',async()=>{
 for(const kind of ['text','throw','extra','digest','revision','isError']){
  const h=harness({ownerResult:request=>{
   const r=durableFailure(request,h.world.revision());
   if(kind==='text')return {content:[{type:'text',text:JSON.stringify(r.value)}]};
   if(kind==='throw')throw Object.assign(Error('lost return'),r.value.error);
   if(kind==='extra')r.value.error.preMediaRejection.extra=true;
   if(kind==='digest')r.value.error.preMediaRejection.inputDigest='f'.repeat(64);
   if(kind==='revision')r.value.error.preMediaRejection.revision=3;
   if(kind==='isError')r.isError=true;
   return r;
  }});
  const first=await h.call('produce_video',args),p=h.records.get(SID).pipelines[first.pipeline];
  assert.equal(p.steps.findLast(s=>s.stage==='render').preMediaRejection,undefined,kind);
  await h.call('produce_video',{...args,title:'修后同素材标题'});assert.equal(h.renders.length,1,kind);
 }
});
test('pre-media consumer keeps unchanged requests blocked and resumes a changed defaults revision once',async()=>{
 const {stepTools}=await import('./helpers/pipeline-fake-host.mjs');let calls=0;
 const h=harness({ownerResult:request=>++calls===1?durableFailure(request,h.world.revision()):cgCommit(h,request)});
 const first=await h.call('produce_video',args),p=h.records.get(SID).pipelines[first.pipeline];
 await h.call('produce_video',args);assert.equal(h.renders.length,1);assert.equal(p.data.preMediaRecovery,undefined);
 h.world.styles={...h.world.styles,fixtureRevision:'changed'};
 const r=await h.call('produce_video',args);assert.equal(r.status,'DONE',JSON.stringify(r));assert.equal(h.renders.length,2);
 assert.equal(h.renders[1].continuation.inputRevision,h.world.revision());
 await h.call('produce_video',args);assert.equal(h.renders.length,2);
});
test('pre-media consumer checks saved request and current owner and does not replay after a lost return',async()=>{
 for(const mode of ['digest','owner','source','lost-return']){
  let calls=0;const h=harness({ownerResult:request=>{if(++calls>1)throw Error('lost second reply');return durableFailure(request,h.world.revision());}});
  const first=await h.call('produce_video',args),p=h.records.get(SID).pipelines[first.pipeline],step=p.steps.findLast(s=>s.stage==='render');
  if(mode==='digest')step.renderInput.request.content.title='tampered';
  if(mode==='owner')step.renderInput.ownerKey='f'.repeat(64);
  const next={...args,title:'修后同素材标题',...(mode==='source'?{source:'/ws/different.mp4'}:{})};
  await h.call('produce_video',next);assert.equal(h.renders.length,mode==='lost-return'?2:1,mode);
  await h.call('produce_video',next);assert.equal(h.renders.length,mode==='lost-return'?2:1,mode);
  assert.equal(step.execution.state,'UNKNOWN');
 }
});

test('pre-media proof survives a normal journal reopen and serializes competing successors',async()=>{
 const {stepTools}=await import('./helpers/pipeline-fake-host.mjs');
 const first=harness({ownerResult:request=>durableFailure(request,first.world.revision())});
 const failed=await first.call('produce_video',args),saved=structuredClone(first.records.get(SID).pipelines[failed.pipeline].steps.findLast(s=>s.stage==='render'));
 const resumed=harness({files:first.files,world:first.world,ownerResult:request=>cgCommit(resumed,request)});
 const results=await Promise.all([resumed.call('produce_video',{...args,title:'一次改正'}),resumed.call('produce_video',{...args,title:'竞争请求'})]);
 assert.equal(resumed.renders.length,1,JSON.stringify(results));
 assert.deepEqual(resumed.records.get(SID).pipelines[failed.pipeline].steps.find(s=>s.callId===saved.callId),saved);
 const restart=harness({files:first.files,world:first.world,ownerResult:()=>{throw Error('must not dispatch');}});
 await restart.call('produce_video',{...args,title:'迟到请求'});assert.equal(restart.renders.length,0);
});
test('lost pre-media intent save stops before the successor dispatch',async()=>{
 let deny=false;const h=harness({refuseSave:r=>deny&&Object.values(r.pipelines??{}).some(p=>p.data?.preMediaRecovery),ownerResult:request=>durableFailure(request,h.world.revision())});
 await h.call('produce_video',args);deny=true;await h.call('produce_video',{...args,title:'改正'});assert.equal(h.renders.length,1);
});

test('pre-media waiting selection consumes only its own formal receipt and never masks a failed plan',async()=>{
 for(const bad of [false,true]){
  const {stepTools}=await import('./helpers/pipeline-fake-host.mjs');let count=0;
  const h=harness({ownerResult:async request=>{
   if(++count===1)return durableFailure(request,h.world.revision());
   if(count===2)return {value:{ok:true,action:'selectionPrepared',selection:{task:request.task,operationId:request.operationId,
    attemptId:'prepared-original',request,transcriptSha256:'a'.repeat(64),segments:[],offset:0,nextOffset:null}}};
   const r=await cgCommit(h,request);if(bad)r.value.task_id='other-task';return r;
  }});
  const first=await h.call('produce_video',args),p=h.records.get(SID).pipelines[first.pipeline];
  const waiting=await h.call('produce_video',{...args,title:'改正'});assert.equal(waiting.action,'selectionPrepared');assert.notEqual(waiting.status,'DONE');
  const result=await h.call('produce_video',{selectionPlan:{operationId:waiting.selection.operationId,attemptId:waiting.selection.attemptId,
   transcriptSha256:waiting.selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'原片完整范围'}});
  assert.equal(result.status==='DONE',!bad,JSON.stringify(result));
  assert.equal(p.data.preMediaRecovery.state,bad?'UNKNOWN':'COMPLETED');
  const again=await h.call('produce_video',{...args,title:'改正'});assert.notEqual(again.action,'selectionPrepared');assert.equal(h.renders.length,3);
 }
});


// CG regressions use the original physical WorkStore and actual service reader.
// The inert renderer commits a completed record before returning a separately
// mutable reply. Readback never echoes the candidate response under test.
const cgCleanups=[];
const {after:cgAfter}=await import('node:test');
cgAfter(async()=>{for(const close of cgCleanups)await close();});
async function cgCommit(h,request) {
 const {stepTools,OWNER}=await import('./helpers/pipeline-fake-host.mjs');
 if(!h.world.cgWorks){
  const {mkdtemp,chmod,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
  const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
  const root=await mkdtemp(join(tmpdir(),'cg-record-'));await chmod(root,0o700);
  const bindings={root,captureOwner:()=>({accountOwner:OWNER,ownerEpoch:'fixture',assertCurrent(){if(h.world.memberChanged)throw Error('MEMBER_CHANGED');}}),
   session:id=>({id,cwd:'/ws',accountOwner:OWNER})};
  const service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:'/ws'});
  h.world.cgWorks=service;h.world.cgStore=new VideoWorkStore(join(root,'video-works'));h.world.cgOwner=digest(OWNER);
  cgCleanups.push(async()=>{await service.close();await rm(root,{recursive:true,force:true});});
 }
 h.services.set('videoWorks',h.world.cgWorks);
 const result=stepTools(h.world).video_settings_render({request});
 Object.assign(result.value,{session_id:request.task.sessionId,reservation_id:'reservation-'+result.value.version});
 const receipt=structuredClone(result.value);
 await h.world.cgStore.update(h.world.cgOwner,()=>{},state=>{state.works[receipt.work_id]={workId:receipt.work_id,displayId:'fixture',task:structuredClone(request.task),cwd:'/ws',grants:{[request.task.sessionId]:{enabled:true,revision:1}},
  versions:[{version:receipt.version,kind:'make',status:'COMPLETED',operationId:request.operationId,reservationId:receipt.reservation_id,requestDigest:canonicalSettingsHash(request),snapshot:structuredClone(request),artifacts:[],receipt}]};});
 return {value:structuredClone(receipt)};
}
function cgPlan(selection,reason='original plan') {return {selectionPlan:{operationId:selection.operationId,attemptId:selection.attemptId,transcriptSha256:selection.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason}};}
async function cgStart(options={}) {
 let calls=0;const h=harness({...options,ownerResult:async request=>{
  calls++;if(calls===1)return durableFailure(request,h.world.revision());
  if(options.selection&&calls===2)return {value:{ok:true,action:'selectionPrepared',selection:{task:request.task,operationId:request.operationId,attemptId:'cg-attempt',request,transcriptSha256:'a'.repeat(64),segments:[],offset:0,nextOffset:null}}};
  const result=await cgCommit(h,request);return options.changeReply?options.changeReply(result,h):result;
 }});
 const input={...args,...options.input},first=await h.call('produce_video',input),failed=structuredClone(h.records.get(SID).pipelines[first.pipeline].steps.findLast(s=>s.stage==='render'));
 const next=()=>h.call('produce_video',{...input,title:'修正标题'});
 return {h,input,first,failed,next};
}
test('CG-F01 consumed selection intent rejects restarted same changed and page-then-plan entries',async()=>{
 let captured;const f=await cgStart({selection:true,afterSave:(row,files)=>{
  if(!captured&&Object.values(row.pipelines).some(p=>p.status==='RUNNING'&&p.data.preMediaRecovery?.state==='REQUESTED'&&p.data.selectionContext))captured=new Map(files);
 }});
 const waiting=await f.next();await f.h.call('produce_video',cgPlan(waiting.selection));assert.ok(captured);
 for(const variant of ['same','changed','page']){
  const h=harness({files:new Map(captured),world:f.h.world,ownerResult:request=>cgCommit(h,request)});
  if(variant==='page')await h.call('produce_video',{selectionPage:{operationId:waiting.selection.operationId,offset:0}});
  await h.call('produce_video',cgPlan(waiting.selection,variant==='changed'?'other plan':'original plan'));
  assert.equal(h.renders.length,0,variant+' must not redispatch a consumed intent');
 }
});
test('CG-F02 direct and selection require actual structured receipt and original authoritative record',async()=>{
 for(const selection of [false,true])for(const change of ['work','version','session','missing-session','op','text','isError','throw','reader-throw','missing-reader','different-record']){
  const f=await cgStart({selection,changeReply:async(r,h)=>{
   if(change==='work')r.value.work_id='wrong';if(change==='version')r.value.version++;
   if(change==='session')r.value.session_id='wrong';if(change==='missing-session')delete r.value.session_id;
   if(change==='op')r.value.operation_id='wrong';if(change==='missing-reader')h.services.delete('videoWorks');
   if(change==='different-record')await h.world.cgStore.update(h.world.cgOwner,()=>{},s=>{s.works['work-1'].versions[0].receipt.checks=[];});
   if(change==='isError')r.isError=true;if(change==='throw')throw Error('lost return');
   if(change==='reader-throw')cgReader(h,()=>{throw Error('read unavailable');});
   return change==='text'?{content:[{type:'text',text:JSON.stringify(r.value)}]}:r;
  }});
  const next=await f.next(),result=selection?await f.h.call('produce_video',cgPlan(next.selection)):next;
  assert.notEqual(result.status,'DONE',selection+':'+change);assert.equal(f.h.records.get(SID).pipelines[f.first.pipeline].data.version,undefined);
  const before=f.h.renders.length;await f.next();if(selection)await f.h.call('produce_video',cgPlan(next.selection));assert.equal(f.h.renders.length,before);
  assert.deepEqual(f.h.records.get(SID).pipelines[f.first.pipeline].steps.find(s=>s.callId===f.failed.callId),f.failed);
 }
});
test('CG-F03 direct recovery retains requested publishing and does not declare local render the whole request',async()=>{
 const f=await cgStart({input:{platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},platforms:['douyin'],publicationModes:{douyin:{visibility:'PUBLIC'}}}});
 const result=await f.next();const p=f.h.records.get(SID).pipelines[f.first.pipeline];
 assert.notEqual(p.status,'DONE',JSON.stringify(result));assert.equal(p.data.preMediaRecovery.state,'COMPLETED');
 assert.deepEqual(p.data.args.publicationModes,f.input.publicationModes);assert.equal(f.h.renders.length,2);
});

function cgReader(h,after) {
 const base=h.world.cgWorks;
 h.services.set('videoWorks',new Proxy(base,{get(target,key){
  if(key===Symbol.for('cordis.original'))return target;
  if(key==='getBoundExecution')return async(...args)=>{const result=await target.getBoundExecution(...args);await after(result);return result;};
  return Reflect.get(target,key);
 }}));
}
test('CG-F02 actual reader rechecks owner human task settings cancellation and service across await',async()=>{
 for(const selection of [false,true])for(const change of ['owner','human','task','settings','service','args','source','stop','ledger','abort','wrapper']){
  const controller=new AbortController();
  const f=await cgStart({selection,onTool:(input,world)=>{
   if(change==='source'&&world.cgWorks&&input.arguments.source_hash)return {value:{status:'COMPLETED',exit_code:0,stdout:'f'.repeat(64)}};
  },changeReply:(r,h)=>{
   cgReader(h,async()=>{
    if(change==='owner')h.world.memberChanged=true;
    if(change==='human')h.human('这是另一条原始请求');
    if(change==='task')h.world.task={...h.world.task,taskId:'changed'};
    if(change==='settings')h.world.styles={...h.world.styles,changed:true};
    if(change==='service')h.services.set('videoWorks',{});
    if(change==='args')Object.values(h.records.get(SID).pipelines).find(p=>p.kind==='produce').data.args.title='unrelated';
    if(change==='stop')Object.values(h.records.get(SID).pipelines).find(p=>p.kind==='produce').data.stop={requested:true};
    if(change==='ledger')await h.world.cgStore.update(h.world.cgOwner,()=>{},state=>{state.works['work-1'].grants[SESSION].enabled=false;});
    if(change==='abort')controller.abort();
    if(change==='wrapper')cgReader(h,()=>{}); // new Cordis wrapper, same implementation
   });return r;
  }});
  let waiting;if(selection)waiting=await f.next();
  const input=selection?cgPlan(waiting.selection):{...f.input,title:'修正标题'};
  const result=await f.h.ctx.tools.get('produce_video').execute(input,{callId:'cg-controlled',agent:f.h.world.cgAgent,token:{},signal:controller.signal});
  const p=f.h.records.get(SID).pipelines[f.first.pipeline];
  assert.equal(result.status==='DONE',change==='wrapper',selection+':'+change+':'+JSON.stringify(result));
  assert.equal(p.data.version!==undefined,change==='wrapper');
  const count=f.h.renders.length;if(change!=='human')await f.next();assert.equal(f.h.renders.length,count,change);
  assert.deepEqual(p.steps.find(s=>s.callId===f.failed.callId),f.failed);
 }
});
test('CG-F01 plan intent save failure, cancelled return and parallel calls retain once consumption',async()=>{
 for(const mode of ['save','abort','owner','parallel']){
  let deny=false;const controller=new AbortController();
  const f=await cgStart({selection:true,refuseSave:row=>deny&&Object.values(row.pipelines).some(p=>p.data.preMediaRecovery?.selectionIntent),
   onRender:(_input,count)=>{if(count===3){if(mode==='abort')controller.abort();if(mode==='owner')f.h.world.memberChanged=true;}}
  });
  const waiting=await f.next(),plan=cgPlan(waiting.selection);deny=mode==='save';
  const invoke=()=>f.h.ctx.tools.get('produce_video').execute(plan,{callId:'cg-plan',agent:f.h.world.cgAgent,token:{},signal:controller.signal});
  if(mode==='parallel')await Promise.all([invoke(),invoke()]);else await invoke();
  assert.equal(f.h.renders.length,mode==='save'?2:3,mode);
  f.h.world.memberChanged=false;
  const reopened=harness({files:f.h.files,world:f.h.world,ownerResult:request=>cgCommit(reopened,request)});
  await reopened.call('produce_video',plan);
  if(mode==='save')assert.equal(reopened.renders.length,1,'no persisted intent, so first dispatch is still allowed');
  else assert.equal(reopened.renders.length,0,mode);
  assert.deepEqual(reopened.records.get(SID).pipelines[f.first.pipeline].steps.find(s=>s.callId===f.failed.callId),f.failed);
 }
});
test('CG-F02 persisted actual structured receipt reconciles after restart without another render',async()=>{
 for(const selection of [false,true]){
  let snapshot;
  const f=await cgStart({selection,afterSave:(row,files)=>{
   if(!snapshot&&Object.values(row.pipelines).some(p=>p.data.preMediaRecovery&&p.steps.some(s=>s.structuredReceipt)))snapshot=new Map(files);
  }});
  const waiting=await f.next();if(selection)await f.h.call('produce_video',cgPlan(waiting.selection));
  const h=harness({files:snapshot,world:f.h.world,ownerResult:()=>{throw Error('must not render');}});
  const result=await h.call('produce_video',selection?cgPlan(waiting.selection):f.input);
  assert.equal(result.status,'DONE',JSON.stringify(result));assert.equal(h.renders.length,0);
  assert.deepEqual(h.records.get(SID).pipelines[f.first.pipeline].steps.find(s=>s.callId===f.failed.callId),f.failed);
 }
});
test('CG-F03 publication follows original journal once and interrupted submit stays read-only',async()=>{
 for(const selection of [false,true])for(const outcome of ['submitted','interrupted','confirmation','already-submitted']){
  const calls=[];let captured;
  const onTool=input=>{
   if(!input.name.startsWith('platform_publish_'))return;
   calls.push({name:input.name,args:structuredClone(input.arguments)});
   if(input.name==='platform_publish_status_read')return {value:{state:outcome==='already-submitted'?'SUBMITTED':'NOT_SUBMITTED'}};
   if(input.name==='platform_publish_direct'){
    if(outcome==='interrupted')throw Error('reply lost after possible submit');
    if(outcome==='confirmation')return {value:{status:'CONFIRMATION_REQUIRED',card:{card_id:'fixture-card',platforms:['douyin']}}};
    return {value:{platforms:{douyin:{state:'SUBMITTED'}}}};
   }
  };
  const f=await cgStart({selection,input:{platformCopy:{douyin:{title:'本片主题',description:'依据保留素材撰写的发布正文'}},platforms:['douyin'],publicationModes:{douyin:{visibility:'PUBLIC'}}},onTool,
   afterSave:(row,files)=>{if(!captured&&Object.values(row.pipelines).some(p=>p.kind==='publish'&&p.steps.some(s=>s.name==='platform_publish_direct'&&s.state==='STARTED'&&!s.end)))captured=new Map(files);}
  });
  const waiting=await f.next(),result=selection?await f.h.call('produce_video',cgPlan(waiting.selection)):waiting;
  const p=f.h.records.get(SID).pipelines[f.first.pipeline];
  assert.equal(p.data.preMediaRecovery.state,'COMPLETED',JSON.stringify(result));
  assert.equal(p.status==='DONE',['submitted','already-submitted'].includes(outcome),JSON.stringify(result));
  assert.equal(calls.filter(c=>c.name==='platform_publish_direct').length,outcome==='already-submitted'?0:1);
  const publication=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='publish');
  assert.deepEqual(publication.data.choices,f.input.publicationModes);
  const h=harness({files:outcome==='interrupted'?new Map(captured):f.h.files,world:f.h.world,onTool,ownerResult:()=>{throw Error('no render');}});
  const count=calls.length;const resumed=await h.call('produce_video',selection?cgPlan(waiting.selection):f.input);
  assert.equal(h.renders.length,0);
  if(outcome!=='confirmation')assert.equal(calls.slice(count).filter(c=>c.name==='platform_publish_direct').length,0);
  if(outcome==='interrupted'){
   // The original publication binding is written at return. A crash before it
   // leaves the existing guard closed; do not reconstruct it from a pathname.
   assert.equal(resumed.error?.code,'PUBLISH_BINDING_REQUIRED',JSON.stringify(resumed));
   assert.notEqual(h.records.get(SID).pipelines[f.first.pipeline].status,'DONE');
  }
  assert.deepEqual(h.records.get(SID).pipelines[f.first.pipeline].steps.find(s=>s.callId===f.failed.callId),f.failed);
 }
});

test('CG-F01 waiting context cannot substitute its task operation attempt or request after reopen',async()=>{
 for(const field of ['task','operationId','attemptId','request']){
  const f=await cgStart({selection:true});const waiting=await f.next();
  const files=new Map(f.h.files);
  for(const [path,bytes]of files){const row=JSON.parse(bytes),p=row.pipelines[f.first.pipeline],selection=p.data.selectionContext;
   if(field==='task')selection.task={...selection.task,taskId:'substitute'};
   if(field==='operationId')selection.operationId='substitute';if(field==='attemptId')selection.attemptId='substitute';
   if(field==='request')selection.request.content.title='substitute';files.set(path,JSON.stringify(row));
  }
  const h=harness({files,world:f.h.world,ownerResult:()=>{throw Error('must not dispatch');}});
  await h.call('produce_video',cgPlan(waiting.selection));assert.equal(h.renders.length,0,field);
 }
});
test('CG-F03 no-platform completion never invokes any publication tool',async()=>{
 for(const selection of [false,true]){
  let publishes=0;const f=await cgStart({selection,onTool:input=>{if(input.name.startsWith('platform_publish_'))publishes++;}});
  const waiting=await f.next(),result=selection?await f.h.call('produce_video',cgPlan(waiting.selection)):waiting;
  assert.equal(result.status,'DONE',JSON.stringify(result));await f.next();assert.equal(publishes,0);
 }
});

test('CG-F02 receipt mutation after authoritative read cannot change the adopted output',async()=>{
 for(const selection of [false,true]){
  const f=await cgStart({selection,onTool:(input,world)=>{
   if(world.cgWorks&&input.arguments.source_hash){
    const p=Object.values(f.h.records.get(SID).pipelines).find(p=>p.kind==='produce');
    p.steps.findLast(s=>s.stage==='render').structuredReceipt.work_id='changed-after-read';
   }
  }});
  const waiting=await f.next(),result=selection?await f.h.call('produce_video',cgPlan(waiting.selection)):waiting;
  assert.notEqual(result.status,'DONE');assert.equal(f.h.records.get(SID).pipelines[f.first.pipeline].data.version,undefined);
 }
});
