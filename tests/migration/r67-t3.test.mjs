import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { createLoopGuard } from '../../app/agent-host/lib/loop-guard.mjs';
import { taskProgressFacts, markTaskStopped } from '../../app/agent-host/lib/task-record.mjs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const {createArkSessionAuthority,readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const {taskExecutionFor,sha256:settingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');

import {validateSchema,inputSchemas} from '../../app/input/packages/dsh-reference-media-analysis/lib/contracts.js';
import {authorize as authorizeMediaScope} from '../../app/input/packages/dsh-reference-media-analysis/lib/scope.js';
import yaml from '../../tools/gate-harness/vendor/js-yaml.mjs';
import { PLATFORMS } from '../../app/input/packages/dsh-platform-publish/lib/platform-registry.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),candidate=root;
const repo=root;
const read=relative=>fs.readFileSync(path.join(candidate,relative),'utf8');
const plain=x=>JSON.parse(JSON.stringify(x)),sha=b=>createHash('sha256').update(b).digest('hex');
const roles=['research_agent','fact_check_agent','platform_copy_agent','reference_analysis_agent','prompt_director_agent','av_qc_agent'];
const names=['produce_video','seedance_generate','publish','task_status','video_settings','local_materials_memory','glob','read','read_image','ask_user_question','skill','employee_artifact','media_evidence',...roles,
'browser_list_tabs','browser_follow_tab','browser_snapshot','browser_get_text','browser_wait','browser_click','browser_type','browser_press','browser_scroll','browser_navigate','browser_open_tab','browser_close_tab','browser_back','browser_forward','browser_reload'];
const hostOnly=['video_settings_render','video_cards','delivery_result','baishang_local_exec','ark_generation_execute','platform_publish_direct','baishang_media_prepare','baishang_media_export','baishang_reference_media_wrapper','baishang_prompt_director_wrapper','baishang_av_qc_wrapper'];
function moduleCode(relative,exports,globals={}){
 const source=read(relative).replace(/^import .*;$/gm,'').replace(/\bexport (?=(?:const|function|async function|class)\b)/g,'').replaceAll('import.meta.url',JSON.stringify(new URL('file://'+path.join(candidate,relative)).href));
 return vm.runInNewContext(source+'\n;({'+exports.join(',')+'})',{...path,...fs,fileURLToPath,createHash,Buffer,URL,structuredClone,Set,Map,WeakMap,Date,AbortController,...globals});
}
const views=moduleCode('app/agent-host/lib/tool-views.mjs',['MODEL_TOOL_VIEWS','modelToolView'],{PLATFORMS});
const artifactModule=(globals={})=>moduleCode('app/agent-host/lib/artifacts.mjs',['registerArtifacts'],{validateSchema,inputSchemas,assertUserPath:()=>{},fileProtection:()=>({}),spawn:()=>{throw Error('NO_PROCESS_IN_COMPONENT_TEST')},...globals});
function setup({child=false,headers={},globals={},catalog}={}){
 const registered=new Map([...names,...hostOnly,'bash','write','edit','web_search'].map(name=>[name,{name,parameters:{type:'object',properties:{}}}])),listeners=new Map(),guards=[],calls=[];
 const header={id:'component-session',cwd:repo,...(child?{origin:'subagent',parentSession:'parent',delegationDepth:1}:{}),...headers};
 const session={id:header.id,header,deriveMessages:()=>[]},agent={session},controller=new AbortController();
 const current={id:header.id,cwd:repo,accountOwner:{id:'component-owner'}};
 const bindings={captureOwner:()=>({ownerEpoch:'epoch',accountOwner:current.accountOwner,assertCurrent:()=>{}}),session:()=>current};
 const ctx={get:key=>key==='videoSettingsBindings'?bindings:undefined,sessions:{get:()=>session},
 tools:{register:t=>registered.set(t.name,t),get:(name)=>registered.get(name),schemas:()=>[...registered.values()],guard:f=>guards.push(f),execute:async request=>{calls.push(request);return {value:{status:'COMPONENT_BOUNDARY_RESULT'}};}},
 on:(name,fn)=>{const a=listeners.get(name)??[];a.push(fn);listeners.set(name,a);},systemPrompt:{context(){}},sessionProjections:{stateOf:()=>({latest:{},catalogPublished:false})}};
 agent.ctx=ctx;
 const artifacts=artifactModule(globals);
 const host=moduleCode('app/agent-host/lib/index.mjs',['apply','EMPLOYEE_CATALOG','HOST_ONLY_TOOLS','pickEffort'],{
  normalizeToolResult:({result})=>({text:result.text}),localExecutionFailure:()=>null,ERROR_SHAPE_VERSION:'component',
  createTelemetry:()=>null,sessionHandle:x=>x,shapeResultText:({text})=>({text}),RESULT_LIMIT:2000,
  createTaskRecords:()=>({get:()=>({}),save(){}}),applyResult(){},renderSummary:()=>'',createLoopGuard,
  createArkSessionAuthority,readArkTaskSource,taskExecutionFor,settingsHash,taskProgressFacts,markTaskStopped,
  registerPipelines(){},PIPELINE_TOOLS:['produce_video','seedance_generate','publish','task_status'],
  ...views,authorizeMediaScope,registerArtifacts:artifacts.registerArtifacts,
 });
 host.apply(ctx,{workspace:repo,writeFile(){throw Error('NO_WRITES_IN_COMPONENT_TEST')},...(catalog?{catalog}:{})});
 return {ctx,host,registered,listeners,guards,calls,exec:{agent,signal:controller.signal,callId:'component-call',token:{opaque:true}},controller,session,current,bindings};
}
test('R62 public catalog retains all 34 entries and adds the current architecture audit',()=>{
 const h=setup();assert.deepEqual([...h.host.EMPLOYEE_CATALOG].sort(),[...names,'architecture_audit'].sort());
 for(const name of ['employee_artifact','media_evidence','architecture_audit'])assert.equal(h.registered.get(name)?.name,name);
});
test('main assembly exposes the fixed roles and artifacts without low-level or shell tools',async()=>{
 const h=setup(),assemble=h.listeners.get('system-prompt/assemble')[0],out=await assemble({}, {agent:h.exec.agent},async()=>({tools:[...h.registered.values()]}));
 assert.deepEqual(out.tools.map(t=>t.name).sort(),[...names,'architecture_audit'].sort());
 assert(!out.tools.some(t=>['bash','write','ark_generation_execute'].includes(t.name)));
});
test('child assembly preserves its already restricted role view and refuses nested or malformed lineage',async()=>{
 for(const header of [{origin:'subagent',parentSession:'parent',delegationDepth:1},{origin:'subagent',parentSession:'parent',delegationDepth:2}]){
  const h=setup({headers:header}),assemble=h.listeners.get('system-prompt/assemble')[0];
  const out=await assemble({}, {agent:h.exec.agent},async()=>({tools:[...h.registered.values()].filter(t=>t.name==='web_search')}));
  assert.deepEqual(out.tools.map(t=>t.name),header.delegationDepth===1?['web_search']:[]);
 }
 const h=setup(),assemble=h.listeners.get('system-prompt/assemble')[0];
 assert.deepEqual((await assemble({}, {},async()=>({tools:[...h.registered.values()]}))).tools,[]);
});
test('Host-only wrappers allow only the actual one-wrapper child registry; hostile and nested scope denied',()=>{
 const h=setup(),guard=h.guards.at(-1);assert.match(guard({...h.exec,name:'ark_generation_execute'}),/HOST_ONLY/);
 const child=setup({child:true}),name='baishang_reference_media_wrapper',definition=child.registered.get(name);
 child.ctx.tools.get=n=>n===name?definition:undefined;child.ctx.tools.schemas=()=>[definition];
 assert.equal(child.guards.at(-1)({...child.exec,name}),undefined);
 child.ctx.tools.get=n=>n===name?definition:n==='skill'?{name:'skill'}:undefined;
 assert.match(child.guards.at(-1)({...child.exec,name}),/HOST_ONLY/);
 child.session.header.delegationDepth=2;
 assert.match(child.guards.at(-1)({...child.exec,name}),/HOST_ONLY/);
});
test('compact model fields preserve the registered produce schema and the cover field documentation',()=>{
 const full=fs.readFileSync(path.join(repo,'app/agent-host/lib/pipelines.mjs'),'utf8');
 const part=full.slice(full.indexOf('export const TOOL_DEFS ='),full.indexOf('export const PIPELINE_TOOLS'));
 const defs=vm.runInNewContext(part.replace('export const','const')+';TOOL_DEFS',{PLATFORMS:['douyin','wechat_channels','kuaishou'],S:{str:(description,extra={})=>({type:'string',description,...extra}),platforms:{}},CHOICE_SCHEMA:{},PUBLISH_BINDING_SCHEMA:{}});
 const raw={name:'produce_video',description:defs.produce_video.description,parameters:defs.produce_video.parameters},compact=views.modelToolView(raw);
 assert.deepEqual(Object.keys(compact.parameters.properties).sort(),Object.keys(raw.parameters.properties).sort());
 for(const field of ['coverSubtitle','coverFrameSeconds']){
  assert.deepEqual(plain(compact.parameters.properties[field]),plain(raw.parameters.properties[field]));
  assert(read('app/input/preset/skills/video-ip-editing/references/produce-video-fields.md').includes(field));
 }
 assert.equal(raw.parameters,defs.produce_video.parameters);
 assert.match(compact.parameters.properties.title.description,/本片主题/);
});
test('six existing product roles retain foreground one-shot maxDepth1 exact tool allowlists and F1-F4 personas',()=>{
 const config=yaml.load(fs.readFileSync(path.join(repo,'profile-templates/profile-cordis.patch.yml'),'utf8'));
 const found=[];function visit(v){if(!v||typeof v!=='object')return;if(v.name==='@deepseek-ai/dsh-tool-subagent'&&roles.includes(v.config?.toolName))found.push(v.config);for(const child of Object.values(v))visit(child)}visit(config);
 assert.equal(found.length,6);const expected=[['web_search'],['web_search'],[],['baishang_reference_media_wrapper'],['baishang_prompt_director_wrapper'],['baishang_av_qc_wrapper']];
 for(let i=0;i<roles.length;i++){const c=found.find(r=>r.toolName===roles[i]);assert.equal(c.maxDepth,1);assert.equal(c.enableRunInBackground,false);assert.equal(c.backgroundMode,'one-shot');assert.deepEqual(c.toolFilter.allow,expected[i]);assert.match(c.persona,/不得|不访问|只可|只调用/);}
 for(const c of found.slice(0,2)){assert.match(c.persona,/tool_call_id/);assert.match(c.persona,/UNVERIFIED/);assert.match(c.persona,/excerpt/);}
});
test('all existing active controlled-delivery skill instructions are restored',()=>{
 for(const name of ['baishang-browser-control','new-media-content-qc','new-media-delivery-report','new-media-fact-check','new-media-short-video-script','new-media-topic-research','new-media-visual-intelligence','video-ip-audio-generation','video-ip-diagnostic-dashboard']){
  assert.match(read('app/input/preset/skills/'+name+'/SKILL.md'),/employee_artifact/);
 }
 assert.match(read('app/input/preset/skills/video-ip-editing/SKILL.md'),/references\/produce-video-fields.md/);
});
test('architecture audit is a strict no-argument main-session read; invalid args and cancelled/child scopes reject',async()=>{
 const h=setup(),tool=h.registered.get('architecture_audit');assert(tool);
 for(const args of [{path:'/private'}, {expectedVersion:'PASS'}, {repair:true}])await assert.rejects(tool.execute(args,h.exec),/INVALID|CONTRACT/);
 const child=setup({child:true});await assert.rejects(child.registered.get('architecture_audit').execute({},child.exec),/MAIN_SESSION/);
 const malformed=setup({headers:{delegationDepth:-1}});await assert.rejects(malformed.registered.get('architecture_audit').execute({},malformed.exec),/MAIN_SESSION/);
 h.controller.abort();await assert.rejects(tool.execute({},h.exec),/abort/i);
});
test('media evidence forwards the original bound main call exactly once and refuses bad schema or child',async()=>{
 const h=setup(),tool=h.registered.get('media_evidence'),args={action:'export',input:{artifact_ref:'a'.repeat(48)}};
 const r=await tool.execute(args,h.exec);assert.equal(r.status,'COMPONENT_BOUNDARY_RESULT');assert.equal(h.calls.length,1);assert.equal(h.calls[0].name,'baishang_media_export');assert.equal(h.calls[0].parent,h.exec.token);
 await assert.rejects(tool.execute({...args,input:{...args.input,path:'/private'}},h.exec));assert.equal(h.calls.length,1);
 const c=setup({child:true});await assert.rejects(c.registered.get('media_evidence').execute(args,c.exec),/MAIN_SESSION/);
});

// Existing component-test pattern: bounded in-memory file reads only. No Host,
// product session, provider, fixture directory or media task is created.
function auditSetup(){
 const inventory=JSON.parse(fs.readFileSync(new URL('./helpers/skill-inventory-r67.json',import.meta.url),'utf8')).inventory;
 const bytes=new Map(),reads=[],files=new Map();
 const add=relative=>{
  const file=path.join(candidate,relative),data=fs.readFileSync(fs.existsSync(file)?file:path.join(repo,relative));
  bytes.set(file,data);const row={path:relative,sha256:sha(data),bytes:data.length};files.set(relative,row);return row;
 };
 for(const file of ['app/agent-host/lib/index.mjs','app/agent-host/lib/artifacts.mjs','app/agent-host/lib/tool-views.mjs','app/preset-tools.mjs','app/input/packages/dsh-reference-media-analysis/lib/scope.js','core/packages/skill/tool-skill/lib/index.js'])add(file);
 const skills=inventory.map(({name,path:relative})=>{
  const body=add(relative),front=bytes.get(path.join(candidate,relative)).toString().match(/^---\n([\s\S]*?)\n---/),meta=yaml.load(front[1]);
  const references=(meta.metadata?.executionReferences??[]).map(ref=>{
   const row=add(path.posix.normalize(path.posix.join(path.posix.dirname(relative),ref)));return {path:row.path,sha256:row.sha256};
  });
  const pairs=references.map(r=>[r.path,r.sha256]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  return {name,path:relative,bodySha256:body.sha256,referenceSetSha256:sha(JSON.stringify(pairs)),interfaceVersion:'1',references};
 });
 const setRows=skills.map(s=>[s.path,s.name,s.bodySha256,s.referenceSetSha256,s.interfaceVersion]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 const descriptor={files:[...files.values()],execution:{buildId:'component-build',skills,skillSetSha256:sha(JSON.stringify(setRows))}};
 const save=()=>bytes.set(path.join(candidate,'desktop-runtime.json'),Buffer.from(JSON.stringify(descriptor)));save();
 const h=setup({globals:{realpathSync:p=>p,openSync:p=>{reads.push(p);if(!bytes.has(p))throw Error('ENOENT');return p},
  fstatSync:p=>({isFile:()=>true,nlink:1,size:bytes.get(p).length}),readFileSync:p=>{if(!bytes.has(p))throw Error('ENOENT');return bytes.get(p)},closeSync(){},
  mkdirSync(){throw Error('AUDIT_MUST_NOT_WRITE')},mkdtempSync(){throw Error('AUDIT_MUST_NOT_WRITE')},writeFileSync(){throw Error('AUDIT_MUST_NOT_WRITE')}}});
 h.ctx.tools.execute=async()=>{throw Error('AUDIT_MUST_NOT_DISPATCH')};
 const revision=s=>({bodySha256:s.bodySha256,referenceSetSha256:s.referenceSetSha256,buildId:descriptor.execution.buildId,interfaceVersion:s.interfaceVersion});
 h.session.deriveMessages=()=>[{source:{kind:'skill-catalog',entries:skills.map(s=>({name:s.name,revision:revision(s)}))}}];
 h.ctx.sessionProjections.stateOf=()=>({latest:{'video-ip-cover-packaging':{seq:41,source:{snapshot:{revision:revision(skills.find(s=>s.name==='video-ip-cover-packaging'))}}}}});
 return {...h,bytes,reads,descriptor,save,run:()=>h.registered.get('architecture_audit').execute({},h.exec)};
}
test('ordinary audit reports 29 resource/route rows and existing load evidence without claiming a business call',async()=>{
 const h=auditSetup(),r=await h.run();
 assert.equal(r.checked_status,'MATCH');assert.equal(r.overall_status,'PARTIAL');assert.equal(r.skills.length,29);assert.equal(r.roles.length,6);
 assert.equal(r.skills.find(s=>s.name==='video-ip-cover-packaging').loaded,'LOADED_CURRENT');
 assert.equal(r.skills.find(s=>s.name==='video-ip-cover-packaging').loadSeq,41);
 assert(r.skills.every(s=>s.catalog==='VISIBLE_CURRENT'&&s.normalCall==='NOT_INSPECTED'&&s.resultQuality==='NOT_INSPECTED'));
 assert(r.skills.every(s=>s.registration.every(t=>t.registered&&t.visible)));
 assert.deepEqual(Object.values(r.guarantees),[0,0,0,0,0]);assert.equal(r.profile,'NOT_INSPECTED');assert.equal(h.calls.length,0);
 assert(h.reads.every(p=>p.startsWith(candidate+'/')));
});
test('audit blocks changed or missing packaged resources and missing registered routes',async()=>{
 const h=auditSetup(),relative='app/input/preset/skills/video-ip-cover-packaging/SKILL.md';
 h.bytes.set(path.join(candidate,relative),Buffer.from('changed after the manifest was sealed'));
 h.registered.delete('av_qc_agent');const r=await h.run();
 assert.equal(r.overall_status,'BLOCKED');assert(r.findings.some(f=>f.id==='resource:'+relative));assert(r.findings.some(f=>f.id==='route:av-technical-qc:av_qc_agent'));
 h.bytes.delete(path.join(candidate,'desktop-runtime.json'));const missing=await h.run();assert.equal(missing.overall_status,'BLOCKED');assert(missing.findings.some(f=>f.id==='bundle.descriptor'));
});
test('audit rejects malformed manifest data, inconsistent revision digests and untrusted reference paths',async()=>{
 const h=auditSetup(),s=h.descriptor.execution.skills.find(s=>s.references.length);
 s.referenceSetSha256='0'.repeat(64);h.save();let r=await h.run();assert.equal(r.overall_status,'BLOCKED');
 s.references.push({path:'app/input/preset/skills/../../../../private/probe',sha256:'0'.repeat(64)});h.save();r=await h.run();assert.equal(r.overall_status,'BLOCKED');assert(!h.reads.some(p=>p.includes('private/probe')));
 h.bytes.set(path.join(candidate,'desktop-runtime.json'),Buffer.from('{"files":{},"execution":{"skills":[]}}'));
 r=await h.run();assert.equal(r.overall_status,'BLOCKED');assert(r.findings.some(f=>f.id==='bundle.descriptor'));
});
test('audit distinguishes absent session metadata from a recorded load of an older build',async()=>{
 const h=auditSetup();h.session.deriveMessages=()=>[];h.ctx.sessionProjections.stateOf=()=>undefined;
 let r=await h.run();assert(r.skills.every(s=>s.catalog==='UNKNOWN'&&s.loaded==='UNKNOWN'));
 h.ctx.sessionProjections.stateOf=()=>({latest:{'video-ip-cover-packaging':{seq:2,source:{snapshot:{revision:{buildId:'old'}}}}}});
 r=await h.run();assert.equal(r.skills.find(s=>s.name==='video-ip-cover-packaging').loaded,'LOADED_OTHER_OR_UNVERIFIED_REVISION');
 assert.equal(r.skills.find(s=>s.name==='video-ip-editing').loaded,'NO_RECORDED_LOAD');
});
test('controlled artifact input rejects commands, traversal and reserved result names before writing',async()=>{
 const h=setup(),tool=h.registered.get('employee_artifact');
 for(const args of [{job:'shell',ownerEpoch:'epoch',files:[{name:'note.md',content:'x'}]},{job:'document',ownerEpoch:'epoch',files:[{name:'../note.md',content:'x'}]},{job:'document',ownerEpoch:'epoch',files:[{name:'RESULT.json',content:'{}'}]}])await assert.rejects(tool.execute(args,h.exec));
 h.ctx.tools.execute=async()=>{h.current.accountOwner={id:'other'};return {value:{status:'must not escape'}}};
 await assert.rejects(h.registered.get('media_evidence').execute({action:'export',input:{artifact_ref:'a'.repeat(48)}},h.exec),/OWNER_CHANGED/);
});
test('ordinary document artifact creates a new receipt with honest text-only acceptance',async()=>{
 const files=new Map(),directories=new Set();
 const h=setup({globals:{realpathSync:p=>p,mkdirSync:p=>directories.add(p),mkdtempSync:p=>{directories.add(p+'component');return p+'component'},
  writeFileSync:(p,data,options)=>{assert.equal(options.flag,'wx');assert(!files.has(p));files.set(p,Buffer.from(data))},
  readdirSync:p=>[...new Set([...files.keys(),...directories].filter(x=>x.startsWith(p+'/')).map(x=>x.slice(p.length+1).split('/')[0]))],
  lstatSync:p=>({isDirectory:()=>directories.has(p),isSymbolicLink:()=>false}),openSync:p=>p,
  fstatSync:p=>({isFile:()=>files.has(p),nlink:1,size:files.get(p).length}),readFileSync:p=>files.get(p),closeSync(){}}});
 const r=await h.registered.get('employee_artifact').execute({job:'document',ownerEpoch:'epoch',files:[{name:'report.md',content:'Text data only, including `echo literal`.'}]},h.exec);
 assert.equal(r.status,'FILES_CREATED');assert.equal(r.validation.scope,'TEXT_FILES_ONLY');assert.equal(r.businessAcceptance,'NOT_RUN');
 assert.equal(r.paidGeneration,'NOT_CALLED');assert.equal(r.publication,'NOT_CALLED');assert.equal(r.artifacts.length,1);
 assert.equal(r.artifacts[0].path,'inputs/report.md');assert.equal(files.size,2);assert(files.has(path.join(r.outputRoot,'RESULT.json')));
});

