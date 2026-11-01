import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { createLoopGuard } from '../../app/agent-host/lib/loop-guard.mjs';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const { taskProgressFacts, markTaskStopped } = await import('../../app/agent-host/lib/task-record.mjs');

const {createArkSessionAuthority,readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const {taskExecutionFor,captureTaskExecution,sha256:settingsHash}=await import('../../app/agent-host/lib/task-settings.mjs');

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
function setup({child=false,headers={},globals={},catalog,records}={}){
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
  createTaskRecords:()=>records??({get:()=>({}),save(){}}),applyResult(){},renderSummary:()=>'',createLoopGuard,
  createArkSessionAuthority,readArkTaskSource,taskExecutionFor,settingsHash,taskProgressFacts,markTaskStopped,
  registerPipelines(){},PIPELINE_TOOLS:['produce_video','seedance_generate','publish','task_status'],
  // Same-task rule and diagnostics export (28 Oct): component stubs for the two new agent-host imports.
  createSameTaskJournal:()=>({record:()=>false,read:()=>[]}),registerDiagnosticsExport:()=>false,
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
// J: session-controller fork (parentSession, no delegation origin), a live top-level root continued by a direct human.
function userFork(headers={},{root=true,registered=true,agentId,own=[{kind:'user'}],inherited=true}={}){
 let reads=0;const h=setup({headers:{parentSession:'parent-session',isSeeded:true,agentPreset:'new-media',...headers},records:{get:()=>{reads++;return {};},save(){}}});
 const agent=h.exec.agent,session=agent.session;agent.id=agentId??session.header.id;
 const human=(seq,source,text)=>({seq,type:'user/message',data:{id:'m'+seq,role:'user',source,content:[{type:'text',text}]}});
 const events=[...(inherited?[human(0,{kind:'user'},'生成大陈的5秒视频')]:[]),{seq:1,type:'turn/start',data:{turn:1}},...own.map((source,i)=>human(2+i,source,'继续'))];
 session.snapshotEvents=()=>events;session.isOwnSeq=seq=>seq>=1;
 h.ctx.agents={get:id=>registered&&id===agent.id?agent:undefined,roots:()=>root?[agent]:[]};
 return {h,agent,reads:()=>reads};
}
const assembledNames=async(h,agent)=>(await h.listeners.get('system-prompt/assemble')[0]({}, {agent},async()=>({tools:[...h.registered.values()]}))).tools.map(t=>t.name).sort();
test('J user fork continued by a direct human regains the ordinary catalog; paid generation and main execution stay main-only',async()=>{
 let mainReads=0;const main=setup({records:{get:()=>{mainReads++;return {};},save(){}}});
 const expected=await assembledNames(main,main.exec.agent);assert(mainReads>0);
 assert.deepEqual(expected,[...names,'architecture_audit'].sort());
 for(const headers of [{},{delegationDepth:0}])for(const source of [{kind:'user'},{kind:'user',rpcId:'rpc-1',clientTimeZone:'Asia/Shanghai'}]){
  const f=userFork(headers,{own:[source]}),visible=await assembledNames(f.h,f.agent);
  assert.deepEqual(visible,expected.filter(n=>n!=='seedance_generate'),JSON.stringify(headers));
  assert(!visible.some(n=>['seedance_generate','bash','write','ark_generation_execute','ark_generation_paid_authorize','web_search'].includes(n)));
  assert.equal(f.reads(),0);
 }
});
test('J delegated, nested, unregistered, self-parented or inherited-only lineage never receives the fork catalog',async()=>{
 const child=userFork({origin:'subagent',delegationDepth:1});
 assert.deepEqual(await assembledNames(child.h,child.agent),['baishang_av_qc_wrapper','baishang_prompt_director_wrapper','baishang_reference_media_wrapper','web_search']);
 for(const [headers,options] of [[{},{root:false}],[{},{registered:false}],[{},{agentId:'other-agent'}],[{origin:'subagent'},{}],
  [{origin:'subagent',delegationDepth:2},{}],[{delegationDepth:1},{}],[{delegationDepth:-1},{}],[{parentSession:''},{}],[{parentSession:'component-session'},{}],
  [{},{own:[]}],[{},{own:[],inherited:false}],[{},{own:[{kind:'user',forwardedBy:'agent'}]}],[{},{own:[{kind:'goal',goalId:'g'}]}]]){
  const f=userFork(headers,options);
  assert.deepEqual(await assembledNames(f.h,f.agent),[],JSON.stringify([headers,options]));
  assert.equal(f.reads(),0);
 }
 const absent=userFork();delete absent.h.ctx.agents;delete absent.agent.session.isOwnSeq;
 assert.deepEqual(await assembledNames(absent.h,absent.agent),[]);
});
test('J user fork keeps main-only one-sentence paid execution and Host-only paid, publish and render steps',()=>{
 const f=userFork(),settings={enabled:true,revision:'a'.repeat(64),revocationRevision:0,publication:{platforms:[],visibility:[]}};
 let member=0;const authority={captureMember:()=>{member++;throw Error('UNREACHED');},checkCurrent(){}};
 for(const headers of [{},{delegationDepth:0}]){
  const exec={...userFork(headers).h.exec};
  assert.throws(()=>captureTaskExecution(exec,{sessionAuthority:authority,ownerKey:'a'.repeat(64),settings}),e=>e.code==='TASK_EXECUTION_SOURCE_REQUIRED');
 }
 assert.equal(member,0);
 for(const name of ['ark_generation_execute','platform_publish_direct','video_settings_render','video_cards'])
  assert.match(f.h.guards.at(-1)({...f.h.exec,name}),/HOST_ONLY/);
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
 const part=full.slice(full.indexOf('const platformCopyFields ='),full.indexOf('export const PIPELINE_TOOLS'));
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



// T4: real registry/nested dispatch/normalizer with tiny local byte fixtures.
// No App, model, media process, profile or real user material is started here.
async function mediaEvidenceNative(t, hooks={}) {
 const {createRequire}=await import('node:module'),{tmpdir}=await import('node:os');
 const requireCore=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {default:ToolRuntime}=await import('../../core/packages/core/tools/lib/index.js');
 const {default:SystemPrompt}=await import('../../core/packages/core/system-prompt/lib/index.js');
 const {registerArtifacts}=await import('../../app/agent-host/lib/artifacts.mjs');
 const {normalizeToolResult}=await import('../../app/agent-host/lib/tool-errors.mjs');
 const {registerPlanningTools}=await import('../../app/input/packages/dsh-reference-media-analysis/lib/index.js');
 const {localExec}=await import('../../app/input/guard/lib/local-exec.js');
 const {fileProtection}=await import('../../app/input/guard/lib/policy.js');
 const workspace=fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'t4-media-evidence-'))),cwd=path.join(workspace,'session');
 fs.mkdirSync(cwd);const file=path.join(cwd,'片段 1.MP4'),bytes=Buffer.from('T4 original path-only registration: all bytes, no codec claim.\n');
 fs.writeFileSync(file,bytes,{flag:'wx'});
 const ctx=new Context(),controller=new AbortController(),calls=[],caught=[],settled=[];
 let planning;
 t.after(async()=>{controller.abort();planning?.close();await ctx.fiber.dispose();fs.rmSync(workspace,{recursive:true,force:true});});
 await ctx.plugin(SystemPrompt,{});await ctx.plugin(ToolRuntime);
 const header={id:'t4-media-session',cwd},session={id:header.id,header};
 const agent={id:header.id,ctx,session},current={id:header.id,cwd,accountOwner:{id:'t4-owner'}};
 const bindings={captureOwner:()=>({ownerEpoch:'t4-epoch',accountOwner:current.accountOwner,assertCurrent(){}}),session:()=>current};
 ctx.provide('videoSettingsBindings',bindings);ctx.provide('sessions',{get:()=>session});
 const policy={workspace,...fileProtection({},workspace)};
 ctx.tools.register({name:'baishang_local_exec',description:'real source_hash producer; never a shell fixture',
  parameters:{type:'object',additionalProperties:false,required:['source_hash'],properties:{source_hash:{type:'object',additionalProperties:false,required:['path'],properties:{path:{type:'string'}}}}},
  output:{schema:{type:'object'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
  async execute(args,exec){
   assert.deepEqual(Object.keys(args),['source_hash']);const value=await localExec(policy,args,exec.signal);
   return hooks.hashReceipt?hooks.hashReceipt(value):value;
  }});
 planning=registerPlanningTools(ctx,{workspaceRoot:workspace,getRoot:()=>workspace,mediaProcessesAllowed:false,pathProtection:{workspaceRoot:workspace}});
 registerArtifacts(ctx,{workspace});
 // Reuse the actual Host guard captured by the existing registration fixture.
 ctx.tools.guard(setup().guards.at(-1));
 ctx.on('tools/execute',async(exec,next)=>{
  calls.push({name:exec.name,arguments:exec.arguments,callId:exec.callId,rootCallId:exec.rootCallId,parent:exec.parent,token:exec.token,agent:exec.agent,signal:exec.signal});
  const result=await next();
  if(exec.name==='baishang_local_exec')await hooks.afterHash?.({controller,current,session,agent,policy,file,ctx});
  if(exec.name==='baishang_media_prepare')await hooks.afterPrepare?.({controller,current,session,agent,policy,file,ctx});
  return result;
 });
 ctx.on('tools/post-execute',async(exec,result,next)=>{
  const decision=await next();if(decision?.kind==='block')return decision;
  const text=(decision?.content??result.content).filter(b=>b.type==='text').map(b=>b.text).join('');
  const normalized=normalizeToolResult({tool:exec.name,args:exec.arguments,parameters:ctx.tools.get(exec.name,exec.agent)?.parameters,
   result:{isError:result.isError,text,error:result.error,value:result.isError?undefined:result.value}});
  return normalized.text===text?decision:{...decision,kind:'accept',content:[{type:'text',text:normalized.text}]};
 });
 ctx.on('tools/result',(exec,result)=>{settled.push({name:exec.name,result});});
 const definition=ctx.tools.get('media_evidence'),execute=definition.execute;
 definition.execute=async(args,exec)=>{try{return await execute(args,exec);}catch(error){caught.push(error);throw error;}};
 const run=(input,overrides={})=>ctx.tools.execute({name:'media_evidence',arguments:{action:'prepare',input},callId:'t4-original-call',rootCallId:'t4-root-call',agent,signal:controller.signal,...overrides});
 const errorCode=result=>JSON.parse(result.content.find(b=>b.type==='text').text).error.code;
 return {ctx,controller,current,session,agent,policy,file,bytes,cwd,workspace,calls,caught,settled,run,errorCode,
  childCalls:()=>calls.filter(c=>c.name!=='media_evidence')};
}

test('T4 media evidence path-only input hashes actual bytes before the real prepare registration',async t=>{
 for(const relative of [false,true])await t.test(relative?'session-relative':'absolute',async t=>{
  const h=await mediaEvidenceNative(t),media_path=relative?path.basename(h.file):h.file;
  const result=await h.run({media_path});
  assert.equal(result.isError,false,JSON.stringify(result));assert.equal(result.value.status,'LOCAL_INPUTS_BOUND');
  assert.equal(result.value.media_sha256,sha(h.bytes));assert.match(result.value.asset_ref,/^[a-f0-9]{48}$/);
  const outer=h.calls.find(c=>c.name==='media_evidence'),children=h.childCalls();
  assert.deepEqual(children.map(c=>c.name),['baishang_local_exec','baishang_media_prepare']);
  assert.deepEqual(children[0].arguments,{source_hash:{path:h.file}});
  assert.deepEqual(children[1].arguments,{media_path,media_sha256:sha(h.bytes)});
  assert.notEqual(children[0].callId,children[1].callId);
  for(const child of children){assert.equal(child.rootCallId,'t4-root-call');assert.equal(child.parent,outer.token);assert.equal(child.agent,h.agent);assert.equal(child.signal,outer.signal);}
  assert.equal(fs.readFileSync(h.file).equals(h.bytes),true);assert.deepEqual(fs.readdirSync(h.cwd),[path.basename(h.file)]);
 });
});

test('T4 media evidence keeps explicit hashes and real drift failures without hashing them again',async t=>{
 for(const correct of [true,false])await t.test(correct?'matching':'incorrect',async t=>{
  const h=await mediaEvidenceNative(t),digest=correct?sha(h.bytes):'0'.repeat(64);
  const result=await h.run({media_path:h.file,media_sha256:digest});
  assert.deepEqual(h.childCalls().map(c=>c.name),['baishang_media_prepare']);
  assert.equal(h.childCalls()[0].arguments.media_sha256,digest);
  assert.equal(result.isError,!correct);
  if(correct)assert.equal(result.value.media_sha256,digest);else assert.equal(h.errorCode(result),'MEDIA_INPUT_DRIFT');
 });
});

test('T4 media evidence never repairs malformed explicit hashes',async t=>{
 const h=await mediaEvidenceNative(t);
 for(const media_sha256 of ['',null,'short','A'.repeat(64)]){
  const result=await h.run({media_path:h.file,media_sha256});assert.equal(result.isError,true);
 }
 assert.equal(h.childCalls().length,0);
});

test('T4 media evidence rejects incomplete or mismatched actual source-hash receipts before prepare',async t=>{
 const changes={
  status:v=>({...v,status:'FAILED'}),exit:v=>({...v,exit_code:1}),truncated:v=>({...v,truncated:true}),
  missingTruncated:v=>{const {truncated,...rest}=v;return rest;},schema:v=>({...v,schema_version:'other'}),
  shortHash:v=>({...v,stdout:v.stdout.slice(1)}),upperHash:v=>({...v,stdout:v.stdout.slice(0,64).toUpperCase()+v.stdout.slice(64)}),
  wrongPath:v=>({...v,stdout:v.stdout.replace('片段 1.MP4','different.MP4')}),extraLine:v=>({...v,stdout:v.stdout+'unexpected\n'}),
  stderr:v=>({...v,stderr:'unverified producer output'}),signal:v=>({...v,signal:'SIGTERM'}),missingStdout:v=>{const {stdout,...rest}=v;return rest;}
 };
 for(const [name,hashReceipt] of Object.entries(changes))await t.test(name,async t=>{
  const h=await mediaEvidenceNative(t,{hashReceipt}),result=await h.run({media_path:h.file});
  assert.equal(result.isError,true);assert.deepEqual(h.childCalls().map(c=>c.name),['baishang_local_exec']);
  assert.equal(result.value,undefined);assert.equal(h.errorCode(result),'SOURCE_HASH_UNAVAILABLE');
 });
});

test('T4 media evidence rejects traversal and mixed bindings before starting a hash',async t=>{
 const h=await mediaEvidenceNative(t);
 const inputs=['../x.mp4','./x.mp4','x//y.mp4','x/../y.mp4','x\\y.mp4','x:y.mp4','x\0y.mp4','x.txt']
  .map(media_path=>({media_path}));
 inputs.push({media_path:h.file,attachment_id:'sha256:'+'a'.repeat(64)},
  {media_path:h.file,local_exec_call_id:'call-owned',local_exec_media_path:'x.mp4'});
 for(const input of inputs){const result=await h.run(input);assert.equal(result.isError,true);}
 assert.equal(h.childCalls().length,0);
});

test('T4 media evidence preserves attachment and local-exec scope checks without synthesizing their hashes',async t=>{
 for(const input of [{attachment_id:'sha256:'+'a'.repeat(64)},
  {local_exec_call_id:'call-not-owned',local_exec_media_path:'x.mp4',media_sha256:'a'.repeat(64)}])await t.test(Object.keys(input)[0],async t=>{
  const h=await mediaEvidenceNative(t),result=await h.run(input);
  assert.equal(result.isError,true);assert.deepEqual(h.childCalls().map(c=>c.name),['baishang_media_prepare']);
  assert.deepEqual(h.childCalls()[0].arguments,input);assert.match(h.errorCode(result),/^MEDIA_(ATTACHMENT|LOCAL_EXEC)_/);
 });
});

test('T4 media evidence rechecks cancellation, owner, session and cwd across both nested awaits',async t=>{
 const mutations={
  cancelled:h=>h.controller.abort(),owner:h=>{h.current.accountOwner={id:'other-owner'};},
  cwd:h=>{h.current.cwd=path.dirname(h.current.cwd);},header:h=>{h.session.header.cwd=path.dirname(h.session.header.cwd);},
  session:h=>{h.agent.session={...h.session,header:{...h.session.header}};}
 };
 for(const phase of ['afterHash','afterPrepare'])for(const [name,mutate] of Object.entries(mutations))await t.test(phase+'/'+name,async t=>{
  const h=await mediaEvidenceNative(t,{[phase]:mutate}),result=await h.run({media_path:h.file});
  assert.equal(result.isError,true);assert.equal(result.value,undefined);
  assert.equal(h.childCalls().filter(c=>c.name==='baishang_media_prepare').length,phase==='afterHash'?0:1);
 });
});

test('T4 media evidence rejects real source mutation between hashing and prepare',async t=>{
 const h=await mediaEvidenceNative(t,{afterHash:({file})=>fs.appendFileSync(file,'changed after full hash')});
 const result=await h.run({media_path:h.file});assert.equal(result.isError,true);assert.equal(h.errorCode(result),'MEDIA_INPUT_DRIFT');
 assert.deepEqual(h.childCalls().map(c=>c.name),['baishang_local_exec','baishang_media_prepare']);
});

test('T4 media evidence preserves native nested failure identity and cause through the normalizer',async t=>{
 const h=await mediaEvidenceNative(t),result=await h.run({media_path:path.join(h.cwd,'missing.mp4'),media_sha256:'a'.repeat(64)});
 assert.equal(result.isError,true);assert.equal(h.errorCode(result),'MEDIA_PATH_INVALID');
 const inner=h.settled.find(row=>row.name==='baishang_media_prepare').result;
 assert.equal(inner.isError,true);assert.equal(h.errorCode(inner),'MEDIA_PATH_INVALID');
 assert.equal(h.caught.length,1);assert.equal(h.caught[0].cause,inner);
 assert.equal(h.caught[0].code,'MEDIA_PATH_INVALID');
});

test('T4 media evidence preserves typed nested denials and does not expose source_hash directly',async t=>{
 const h=await mediaEvidenceNative(t);
 const direct=await h.ctx.tools.execute({name:'baishang_local_exec',arguments:{source_hash:{path:h.file}},callId:'direct-model-call',agent:h.agent,signal:h.controller.signal});
 assert.equal(direct.isError,true);assert.equal(h.childCalls().length,0);
 h.ctx.on('tools/pre-execute',async(exec,next)=>exec.name==='baishang_local_exec'
  ?{kind:'deny',reason:'nested permission was revoked',info:{name:'HarnessError',code:'MEDIA_SCOPE_DENIED'}}:next());
 const result=await h.run({media_path:h.file});
 assert.equal(result.isError,true);assert.equal(h.errorCode(result),'MEDIA_SCOPE_DENIED');assert.equal(h.childCalls().length,0);
 assert.equal(h.caught.at(-1).cause.error.info.code,'MEDIA_SCOPE_DENIED');
});


// T4 image chain: real emitted components, local serialization only.
// This parent is a fixture of the native nested-tool contract, not T5's unfinished
// produce_video wrapper. No provider/model request or product Host is started.
const IMAGE_CHAIN_ICONS='app/input/packages/dsh-ui-copy/browser-extension/chrome-extension/assets/icons';
async function imageChainFixture(t,normalization={}) {
 const {createRequire}=await import('node:module'),{tmpdir}=await import('node:os');
 const req=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(req.resolve('@deepseek-ai/cordis'));
 const {createScope}=await import(req.resolve('@deepseek-ai/dsh-scope'));
 const {default:SystemPrompt}=await import('../../core/packages/core/system-prompt/lib/index.js');
 const {default:ToolRuntime}=await import('../../core/packages/core/tools/lib/index.js');
 const {default:Agents}=await import('../../core/packages/core/agent/lib/index.js');
 const {Session}=await import('../../core/packages/core/session/lib/index.js');
 const {imageOffloadProjection}=await import('../../core/packages/compaction/compaction-image-offload/lib/types/projection.js');
 const {default:LocalFileSystem}=await import('../../core/packages/fs/fs-local/lib/index.js');
 const {default:LocalAttachmentStore}=await import('../../core/packages/attachment/attachment-local/lib/index.js');
 const {applyReadImageTool}=await import('../../core/packages/fs/tool-fs/lib/types/read-image.js');
 const {executeToolCalls}=await import('../../core/packages/core/agent-loop/lib/types/tool-calls.js');
 const llm=await import('../../core/packages/llm/llm/lib/index.js');
 const {DeepSeekAdapter,resolveAdapterOptions}=await import('../../core/packages/llm/llm-deepseek/lib/index.js');
 const {prepareImages,inlineImages}=await import('../../core/packages/llm/llm-deepseek/lib/types/images.js');
 const {serialize}=await import('../../core/packages/llm/llm-deepseek/lib/types/serialize.js');
 const {toPiContext}=await import('../../core/packages/llm/llm-pi-ai/lib/types/context.js');
 const sharpReq=createRequire(new URL('../../core/packages/attachment/attachment-local/lib/index.js',import.meta.url));
 const sharp=sharpReq('sharp');
 const dir=fs.mkdtempSync(path.join(process.env.T4_IMAGE_FIXTURE_ROOT||tmpdir(),'t4-image-'));
 if(!process.env.T4_IMAGE_FIXTURE_ROOT)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const ctx=new Context();t.after(()=>ctx.fiber.dispose());
 let transports=0;
 const denied=()=>{transports++;throw Error('NO_NETWORK_IN_IMAGE_CHAIN_TEST');};
 t.mock.method(globalThis,'fetch',denied);
 await ctx.plugin(SystemPrompt,{});await ctx.plugin(ToolRuntime);await ctx.plugin(Agents);
 await ctx.plugin(llm.default);
 await ctx.plugin(LocalFileSystem,{cwd:dir,diffBasisMaxBytes:1024*1024});
 await ctx.plugin(LocalAttachmentStore,{dshHome:dir,...normalization});
 const connection=resolveAdapterOptions({baseURL:'https://offline.invalid',models:[
  {id:'image-fixture',inputModalities:['text','image'],imagePixelBudget:4096,imageMaxBytes:1024*1024},
  {id:'text-fixture',inputModalities:['text']},
 ],maxTokens:1024});
 ctx.llm.registerAdapter(['offline'],new DeepSeekAdapter({options:()=>connection,imageTransport:'inline-only',
  resolveAttachments:()=>ctx.attachments,resolveAuth:denied,resolveUserId:denied,messagesFetch:denied}));
 const session=Session.create('t4-image-session',undefined,undefined,undefined,[imageOffloadProjection]);
 session.append('request/header',{reason:'initial',header:{config:{provider:'offline',model:'image-fixture'}}});
 const agent={id:session.id,session,options:{provider:'offline',model:'image-fixture'}};
 let scope;
 // Scheduler input only; the actual executeToolCalls scheduler and Tools remain in use.
 ctx.provide('agentLoop',{config:{maxParallelToolCalls:{get:()=>1}}});
 await ctx.plugin(Object.assign(inner=>{scope=createScope(inner,agent);},{inject:['tools','systemPrompt','agents','agentLoop','fs','attachments','llm']}));
 agent.ctx=scope.ctx;
 applyReadImageTool(scope.ctx);
 const children=[],settled=[];
 scope.ctx.on('tools/result',(exec,result)=>{settled.push({exec,result});});
 scope.ctx.tools.register({name:'t4_image_parent',description:'offline native parent-contract fixture',
  parameters:{type:'object',properties:{paths:{type:'array',items:{type:'string'}}},required:['paths']},
  output:{schema:{type:'object'},render:(_args,value)=>value.content},
  async execute(args,exec){
   const content=[{type:'text',text:'Fixture parent, images follow.'}];
   for(const [index,file_path] of args.paths.entries()){
    const child=await scope.ctx.tools.execute({name:'read_image',arguments:{file_path},
     callId:exec.callId+':image:'+index,rootCallId:exec.rootCallId,parent:exec.token,
     agent:exec.agent,signal:exec.signal});
    children.push(child);assert.equal(child.isError,false,JSON.stringify(child));
    content.push(...child.content);
   }
   return {content};
  }});
 const files=[16,32].map(size=>{
  const relative=IMAGE_CHAIN_ICONS+'/icon'+size+'.png',bytes=fs.readFileSync(path.join(root,relative));
  assert.equal(sha(bytes),size===16?'ba084ba89eea0ccf6314e3ceaa30fa37a8f4d356f794e744562e225ad32aea4f':'3c2124818d584e1be50aeb47fcbcc3fa209648634bdbcbc2dfd69ff81d371766');
  assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);
  const file=path.join(dir,'icon'+size+'.png');fs.writeFileSync(file,bytes,{flag:'wx'});
  return {file,bytes,size};
 });
 const signal=new AbortController().signal;
 async function parent(paths=files.map(f=>f.file),id='parent-image-call'){
  const call={type:'tool-call',id,name:'t4_image_parent',arguments:JSON.stringify({paths})};
  session.append('assistant/message',{turn:1,step:1,stream:[],message:llm.createAssistantMessage({source:{provider:'offline',model:'image-fixture'},content:[call]})},{surfaceOp:'append'});
  await ctx.agents.withInitiator(agent,()=>executeToolCalls(scope.ctx,1,1,[call],signal,()=>{throw Error('unexpected context');}));
  const event=session.snapshotEvents().find(e=>e.type==='tool/result'&&e.data.message.toolCallId===id);
  assert.ok(event);assert.equal(event.data.message.isError,false,JSON.stringify(event));
  return event;
 }
 const access=()=>undefined; // No current execution-world path is asserted by this fixture.
 async function wire(messages=session.deriveMessages(),model='image-fixture'){
  const options={provider:'offline',model,messages,signal};
  const prepared=await prepareImages(messages,connection,model,ctx.attachments,access,signal);
  const body=serialize(options,connection,inlineImages(prepared.messages,prepared.versions,connection),prepared.versions,access);
  const pi=await toPiContext(options,{attachments:ctx.attachments,resolveImageAccess:access,maxRequestImageBytes:1024*1024});
  return {body,pi,versions:prepared.versions};
 }
 t.after(()=>assert.equal(transports,0,'No auth, provider transport or fetch may execute'));
 return {ctx,scope,session,agent,parent,wire,files,children,settled,dir,llm,Session,imageOffloadProjection,sharp,signal,connection,prepareImages};
}
const chainImages=message=>message.content.filter(block=>block.type==='image');
const deepSeekChainImages=body=>body.messages.flatMap(message=>message.content.flatMap(block=>block.type==='tool_result'?block.content:[])).filter(block=>block.type==='image');
const piChainImages=pi=>pi.messages.filter(message=>message.role==='toolResult').flatMap(message=>message.content).filter(block=>block.type==='image');

test('T4 image chain native save nested parent scheduler and both adapter serializers retain the exact raster',async t=>{
 const f=await imageChainFixture(t),event=await f.parent(),images=chainImages(event.data.message);
 assert.equal(images.length,2);assert.deepEqual(images,f.children.flatMap(child=>chainImages(child)));
 assert.deepEqual(event.sourceEventSeqs,[f.session.snapshotEvents().find(e=>e.type==='tool/call').seq]);
 assert.equal(f.session.deriveMessages().find(m=>m.toolCallId==='parent-image-call'),event.data.message);
 const parent=f.settled.find(s=>s.exec.name==='t4_image_parent'),nested=f.settled.filter(s=>s.exec.name==='read_image');
 assert.equal(f.session.snapshotEvents().filter(e=>e.type==='tool/call'&&e.data.name==='read_image').length,0,
  'Generic nested execute has a settled observer outcome, not its own durable tool/call; caller must persist its binding');
 assert.equal(nested.length,2);
 const facts=[];
 for(const [imageIndex,image] of images.entries()){
  assert.equal(nested[imageIndex].exec.parent,parent.exec.token);
  assert.equal(nested[imageIndex].exec.rootCallId,parent.exec.callId);
  const ref=image.attachment,stored=await f.ctx.attachments.readImage(ref),source=f.files[imageIndex];
  assert.deepEqual([ref.width,ref.height],[source.size,source.size]);assert.equal(ref.bytes,stored.data.length);
  assert.equal(ref.attachmentId,'sha256:'+sha(stored.data));
  assert.equal(f.children[imageIndex].value.path,source.file);
  assert.deepEqual(await f.sharp(stored.data).ensureAlpha().raw().toBuffer(),await f.sharp(source.bytes).ensureAlpha().raw().toBuffer());
  facts.push({parentResultSeq:event.seq,imageIndex,readImageCallId:nested[imageIndex].exec.callId,parentCallId:parent.exec.callId,
   png:{sha256:sha(source.bytes),bytes:source.bytes.length,width:source.size,height:source.size},attachment:ref});
 }
 const serialized=await f.wire(),deep=deepSeekChainImages(serialized.body),pi=piChainImages(serialized.pi);
 assert.equal(deep.length,2);assert.equal(pi.length,2);
 for(const [i,image] of images.entries()){
  const request=serialized.versions.get(image.attachment.attachmentId);
  assert.equal(sha(Buffer.from(deep[i].source.data,'base64')),sha(request.data));
  assert.deepEqual(await f.sharp(Buffer.from(deep[i].source.data,'base64')).ensureAlpha().raw().toBuffer(),
   await f.sharp(f.files[i].bytes).ensureAlpha().raw().toBuffer());
  assert.deepEqual(await f.sharp(Buffer.from(pi[i].data,'base64')).ensureAlpha().raw().toBuffer(),
   await f.sharp(f.files[i].bytes).ensureAlpha().raw().toBuffer());
 }
 t.diagnostic(JSON.stringify({fixture:f.dir,facts,nativeEventKinds:f.session.snapshotEvents().map(e=>e.type),deepSeekImages:deep.length,piImages:pi.length,model:'NOT_RUN'}));
});

test('T4 image chain settled content stays authoritative when post-execute removes a child image',async t=>{
 const f=await imageChainFixture(t);
 f.scope.ctx.on('tools/post-execute',async(exec,result,next)=>exec.name==='read_image'
  ?{kind:'accept',content:[{type:'text',text:'Image removed by final policy.'}]}:next());
 const event=await f.parent([f.files[0].file]);
 assert.ok(f.children[0].value.image.attachmentId,'Stored value alone is not returned image content');
 assert.equal(chainImages(f.children[0]).length,0);assert.equal(chainImages(event.data.message).length,0);
 const serialized=await f.wire();
 assert.equal(deepSeekChainImages(serialized.body).length,0);assert.equal(piChainImages(serialized.pi).length,0);
});

test('T4 image chain parent image indexes offload and exact request prefix survive replay without inventing receipt',async t=>{
 const f=await imageChainFixture(t),event=await f.parent(),original=JSON.stringify(event);
 const prefix=f.session.seq,events=f.session.snapshotEvents().slice(0,prefix);
 f.session.append('image/offload',{targets:[{seq:event.seq,imageIndexes:[0]}]});
 assert.equal(JSON.stringify(event),original,'Offload must not rewrite the original final result');
 const projected=f.session.deriveMessages().find(m=>m.toolCallId==='parent-image-call');
 assert.equal(chainImages(projected)[0].offloaded,true);assert.notEqual(chainImages(projected)[1].offloaded,true);
 let serialized=await f.wire();assert.equal(deepSeekChainImages(serialized.body).length,1);assert.equal(piChainImages(serialized.pi).length,1);
 const second=chainImages(projected)[1].attachment,version=serialized.versions.get(second.attachmentId);
 assert.equal(sha(Buffer.from(deepSeekChainImages(serialized.body)[0].source.data,'base64')),sha(version.data));
 assert.throws(()=>f.session.append('image/offload',{targets:[{seq:event.seq,imageIndexes:[7]}]}),/does not exist/);
 f.session.append('request/header',{reason:'change',header:{config:{provider:'offline',model:'text-fixture'}}});
 const replay=f.Session.create(f.session.id,events,f.session.header,undefined,[f.imageOffloadProjection]);
 assert.equal(replay.requestHeader().config.model,'image-fixture');assert.equal(f.session.requestHeader().config.model,'text-fixture');
 serialized=await f.wire(replay.deriveMessages());
 assert.equal(deepSeekChainImages(serialized.body).length,2,'Later offload must not alter the earlier exact request prefix');
 const trace={version:1,sessionId:f.session.id,turn:1,step:2,attemptId:'offline-attempt',canonicalPrefixLength:prefix,transports:[]};
 const options={provider:'offline',model:'image-fixture',messages:replay.deriveMessages()};
 const dispose=f.llm.attachRequestTrace(options,trace);dispose();
 assert.deepEqual(Object.keys(trace).sort(),['version','sessionId','turn','step','attemptId','canonicalPrefixLength','transports'].sort());
 assert.deepEqual(trace.transports,[]);assert.equal(trace.adapterInput,undefined,'Serialization alone cannot record model receipt');
});

test('T4 image chain context replacement and wrong routes do not retain image pixels',async t=>{
 const f=await imageChainFixture(t),event=await f.parent();
 const text=f.llm.projectImagesForTextModel(f.session.deriveMessages());
 const projected=await f.wire(text,'text-fixture');
 assert.equal(deepSeekChainImages(projected.body).length,0);assert.equal(piChainImages(projected.pi).length,0);
 await assert.rejects(()=>f.wire(f.session.deriveMessages(),'text-fixture'),/vision model/);
 f.session.append('request/header',{reason:'change',header:{config:{provider:'offline',model:'text-fixture'}}});
 assert.equal(f.agent.options.model,'image-fixture','Latest routed header must override stale agent options');
 const before=JSON.stringify(f.session.snapshotEvents());
 const denied=await f.scope.ctx.tools.execute({name:'read_image',arguments:{file_path:f.files[0].file},
  agent:f.agent,callId:'wrong-route',signal:f.signal});
 assert.equal(denied.isError,true);assert.match(JSON.stringify(denied),/does not declare image input/);
 assert.equal(JSON.stringify(f.session.snapshotEvents()),before);
 const first=f.session.surface.nodes[0];
 f.session.append('user/message',f.llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Image-free replacement.'}]}),
  {surfaceOp:{op:'replace',startSeq:first,endSeq:event.seq},sourceEventSeqs:[first,event.seq]});
 const cut=await f.wire();assert.equal(deepSeekChainImages(cut.body).length,0);assert.equal(piChainImages(cut.pi).length,0);
 assert.equal(f.session.snapshotEvents()[event.seq],event,'Original result remains in canonical history');
 assert.throws(()=>f.session.append('image/offload',{targets:[{seq:event.seq,imageIndexes:[0]}]}),/not a current surface node/);
});

test('T4 image chain missing corrupt references reject while attachment identity alone cannot bind source or attempt',async t=>{
 const f=await imageChainFixture(t),event=await f.parent(),refs=chainImages(event.data.message).map(b=>b.attachment);
 const bad=structuredClone(f.session.deriveMessages()),tool=bad.find(m=>m.toolCallId==='parent-image-call');
 tool.content.find(b=>b.type==='image').attachment.attachmentId='sha256:'+'0'.repeat(64);
 await assert.rejects(()=>f.wire(bad),/not found|missing|ENOENT/i);
 await assert.rejects(()=>f.ctx.attachments.readImage({...refs[0],width:refs[0].width+1}),/metadata|reference|match|corrupt/i);
 const missing=await f.scope.ctx.tools.execute({name:'read_image',arguments:{file_path:path.join(f.dir,'missing.png')},
  agent:f.agent,callId:'missing-source',signal:f.signal});
 assert.equal(missing.isError,true);assert.equal(chainImages(missing).length,0);
 const repeated=await f.parent([f.files[0].file],'second-parent-attempt');
 assert.equal(chainImages(repeated.data.message)[0].attachment.attachmentId,refs[0].attachmentId);
 assert.notEqual(repeated.seq,event.seq);
 assert.notEqual(refs[0].attachmentId,refs[1].attachmentId,'A different source raster has its own attachment');
 const other=structuredClone(f.session.deriveMessages());
 other.find(m=>m.toolCallId==='second-parent-attempt').content.find(b=>b.type==='image').attachment=refs[1];
 const validOther=await f.wire(other);
 assert.equal(deepSeekChainImages(validOther.body).length,3,'Native adapter accepts a valid different image: task/source/attempt authority belongs to the caller');
 assert.equal(Object.hasOwn(refs[0],'attemptId'),false);assert.equal(Object.hasOwn(refs[0],'operationId'),false);
 t.diagnostic('Native attachment is content identity only; cross-source and old-attempt acceptance must be rejected by T5 shared binding, not claimed here.');
});



test('T4 image chain native normalization separates original PNG hash from attachment and wire bytes',async t=>{
 const f=await imageChainFixture(t,{normalizedImageMaxPixels:64}),event=await f.parent([f.files[0].file]);
 const ref=chainImages(event.data.message)[0].attachment,stored=await f.ctx.attachments.readImage(ref);
 assert.equal(f.children[0].value.path,f.files[0].file);
 assert.deepEqual([ref.width,ref.height],[8,8]);assert.deepEqual(ref.originalDimensions,{width:16,height:16});
 assert.equal(ref.attachmentId,'sha256:'+sha(stored.data));assert.notEqual(ref.attachmentId,'sha256:'+sha(f.files[0].bytes));
 assert.equal(sha(fs.readFileSync(f.files[0].file)),sha(f.files[0].bytes),'Original PNG remains unchanged');
 const wire=await f.wire(),deep=deepSeekChainImages(wire.body),pi=piChainImages(wire.pi);
 assert.equal(deep.length,1);assert.equal(pi.length,1);
 assert.equal(sha(Buffer.from(deep[0].source.data,'base64')),sha(wire.versions.get(ref.attachmentId).data));
 for(const encoded of [deep[0].source.data,pi[0].data]){
  const metadata=await f.sharp(Buffer.from(encoded,'base64')).metadata();assert.deepEqual([metadata.width,metadata.height],[8,8]);
 }
 t.diagnostic(JSON.stringify({sourcePngSha256:sha(f.files[0].bytes),attachment:ref,wireSha256:sha(Buffer.from(deep[0].source.data,'base64')),model:'NOT_RUN'}));
});

// T4 adapter observation: new source-bound behavior; earlier six tests stay intact.
test('T4 adapter observation native session rejects unbound or leaking image evidence',async()=>{
 const {Session}=await import('../../core/packages/core/session/lib/index.js');
 const session=Session.create('image-observation-session');
 assert.throws(()=>session.append('request/images',{rawPrompt:'must-never-persist',data:'base64-pixels'}),/request\/images/);
 assert.equal(session.seq,0,'Rejected evidence must not enter the native log');
});

async function imageObservationLoop(t,{rejectEvidence=false}={}) {
 const {createRequire}=await import('node:module');
 const req=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(req.resolve('@deepseek-ai/cordis'));
 const {mountAgentLoopTestDependencies,mountAgentLoopTestHarness}=await import('../../core/packages/test-support/agent-loop-testkit/lib/index.js');
 const {DeepSeekAdapter,resolveAdapterOptions}=await import('../../core/packages/llm/llm-deepseek/lib/index.js');
 const llm=await import('../../core/packages/llm/llm/lib/index.js');
 const {SessionObservationReader}=await import('../../core/packages/session-query/session-query/lib/types/observation.js');
 const ctx=new Context();t.after(()=>ctx.fiber.dispose());
 t.mock.method(globalThis,'fetch',()=>{throw Error('NETWORK_FORBIDDEN')});
 await mountAgentLoopTestDependencies(ctx);
 const connection=resolveAdapterOptions({baseURL:'https://offline.invalid',models:[{id:'text-fixture',inputModalities:['text']}],maxTokens:64});
 let calls=0;
 ctx.llm.registerAdapter(['observation'],new DeepSeekAdapter({options:()=>connection,imageTransport:'inline-only',prepareExtensions:async()=>({fields:{},accept:async()=>{}}),
  resolveAuth:()=>{throw Error('AUTH_FORBIDDEN')},resolveUserId:()=>{throw Error('AUTH_FORBIDDEN')},
  messagesFetch:async()=>{calls++;return new Response('fixture unavailable',{status:503});}}));
 const harness=await mountAgentLoopTestHarness(ctx),agent=await harness.create('image-loop-session',{provider:'observation',model:'text-fixture'});
 let observed=0;
 if(rejectEvidence){const append=agent.session.append.bind(agent.session);agent.session.append=(type,...args)=>{
  if(type==='request/images'){observed++;throw Error('OPTIONAL_EVIDENCE_WRITE_REJECTED')};return append(type,...args);
 };}
 agent.send(llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Offline settlement fixture'}]}),'next-turn',true);
 await agent.whenIdle();
 const reader=new SessionObservationReader(ctx),cut=await reader.read(agent.session.id,{projectionMode:'none'});
 t.after(()=>cut[Symbol.dispose]());
 return {ctx,agent,events:cut.events,calls,observed};
}
test('T4 adapter observation real native settlement emits independent local evidence through async reader',async t=>{
 const f=await imageObservationLoop(t);
 assert.equal(f.calls,1,'One inert transport seam, no retry authorized');
 const attempt=f.events.find(e=>e.type==='assistant/attempt'),record=f.events.find(e=>e.type==='request/images');
 assert.ok(attempt,'Original request failure still settles');
 assert.ok(record,'Actual adapter consumption must be durably observable');
 assert.equal(record.ignorable,true);assert.equal(record.seq,attempt.seq+1);
 assert.equal(record.data.attemptSeq,attempt.seq);assert.equal(record.data.attemptId,attempt.data.requestTrace.attemptId);
 assert.equal(record.data.canonicalPrefixLength,attempt.data.requestTrace.canonicalPrefixLength);
 assert.deepEqual(record.data.observation,{provider:'observation',model:'text-fixture',dispatch:{state:'observed',images:[]},
  consumption:{state:'observed',images:[]},payloads:[{kind:'deepseek-messages',images:{state:'observed',images:[]}}]});
 assert.equal(Object.hasOwn(attempt.data.requestTrace,'images'),false,'Closed v1 trace is unchanged');
});

async function adapterObservationFixture(t,extensions){
 const f=await imageChainFixture(t),parentEvent=await f.parent();
 const {DeepSeekAdapter}=await import('../../core/packages/llm/llm-deepseek/lib/index.js');
 let dispatched;
 const sent=[];
 const adapter=new DeepSeekAdapter({options:()=>f.connection,imageTransport:'inline-only',prepareExtensions:extensions??(async()=>({fields:{},accept:async()=>{}})),resolveAttachments:()=>f.ctx.attachments,
  resolveAuth:()=>{throw Error('AUTH_FORBIDDEN')},resolveUserId:()=>{throw Error('AUTH_FORBIDDEN')},
  messagesFetch:async args=>{dispatched=args.options;sent.push(JSON.parse(args.payload));return new Response('offline boundary fixture',{status:503});}});
 f.ctx.llm.registerAdapter(['observation'],adapter);
 let ordinal=0;
 async function run({model='image-fixture',messages=f.session.deriveMessages(),mutate,abort=false,iterate=true}={}){
  const controller=new AbortController(),options={provider:'observation',model,messages,signal:controller.signal};
  const trace={version:1,sessionId:f.session.id,turn:1,step:2,attemptId:'image-attempt-'+(++ordinal),canonicalPrefixLength:f.session.seq,transports:[]};
  const detach=f.llm.attachRequestTrace(options,trace);
  if(mutate)mutate(options);
  const stream=f.ctx.llm.stream(options);if(abort)controller.abort();
  const chunks=[];if(iterate)for await(const chunk of stream)chunks.push(chunk);
  detach();
  return {options,trace,chunks,observation:f.llm.getRequestImages(options),detach,controller,dispatched};
 }
 return {...f,parentEvent,adapter,run,sent};
}

test('T4 adapter observation actual DeepSeek dispatch consumption and local JSON bind original occurrences',async t=>{
 const f=await adapterObservationFixture(t),r=await f.run();t.diagnostic(JSON.stringify(r.chunks));
 const images=chainImages(f.parentEvent.data.message).map((block,imageIndex)=>({messageId:f.parentEvent.data.message.id,
  toolCallId:f.parentEvent.data.message.toolCallId,imageIndex,attachmentId:block.attachment.attachmentId}));
 assert.deepEqual(r.observation,{provider:'observation',model:'image-fixture',dispatch:{state:'observed',images},
  consumption:{state:'observed',images},payloads:[{kind:'deepseek-messages',images:{state:'observed',images}}]});
 assert.equal(f.sent.length,1);assert.equal(deepSeekChainImages(f.sent[0]).length,2);
 assert.equal(r.chunks.at(-1).reason.kind,'error','Original inert transport failure is preserved');
 const {validateSessionEventData}=await import('../../core/packages/core/session/lib/types/surface.js');
 assert.doesNotThrow(()=>validateSessionEventData({type:'assistant/attempt',data:{turn:1,step:2,requestTrace:r.trace}},'fixture'));
 assert.throws(()=>validateSessionEventData({type:'assistant/attempt',data:{turn:1,step:2,requestTrace:{...r.trace,images}}},'fixture'),/requestTrace/);
 assert.deepEqual(Object.keys(r.trace.adapterInput).sort(),['model','provider','runtimeContext','system','time','tools']);
 const text=JSON.stringify(r.observation);
 for(const secret of [f.dir,'Fixture parent','base64',f.sent[0].messages.find(m=>m.role==='user').content[0].content.find(b=>b.type==='image').source.data])assert.equal(text.includes(secret),false);
});

test('T4 adapter observation prepared text route offload removal and replacement are observed at the real boundary',async t=>{
 const f=await adapterObservationFixture(t);
 const text=await f.run({model:'text-fixture'});assert.deepEqual(text.observation.dispatch.images,[]);assert.deepEqual(text.observation.payloads[0].images.images,[]);
 f.session.append('image/offload',{targets:[{seq:f.parentEvent.seq,imageIndexes:[0]}]});
 const offload=await f.run();assert.equal(offload.observation.dispatch.images.length,1);assert.equal(offload.observation.dispatch.images[0].imageIndex,1);
 assert.equal(offload.observation.payloads[0].images.images[0].imageIndex,1);
 const removed=await f.run({mutate:options=>{options.messages=options.messages.filter(m=>m.id!==f.parentEvent.data.message.id)}});
 assert.deepEqual(removed.observation.dispatch.images,[]); // Serializer may reject unmatched tools; dispatch remains factual.
 const changed=await f.run({mutate:options=>{
  const copy=structuredClone(options.messages),message=copy.find(m=>m.id===f.parentEvent.data.message.id);
  message.content.find(b=>b.type==='image'&&b.offloaded!==true).attachment=chainImages(f.parentEvent.data.message)[0].attachment;
  options.messages=copy;
 }});
 assert.equal(changed.observation.dispatch.state,'unknown','A valid different image must not inherit the original occurrence');
});

test('T4 adapter observation lazy abort disposal copy and unknown parent cannot inherit evidence',async t=>{
 const f=await adapterObservationFixture(t);
 assert.equal((await f.run({iterate:false})).observation,undefined);
 const aborted=await f.run({abort:true});assert.equal(aborted.observation,undefined);assert.equal(f.sent.length,0);
 const r=await f.run(),frozen=JSON.stringify(r.observation),copy={...r.options};
 f.llm.recordRequestImages(copy,'consumption');assert.equal(f.llm.getRequestImages(copy),undefined);
 f.llm.recordRequestImages(r.options,'consumption');
 f.llm.beginRequestImagePayload(r.options,'deepseek-messages',r.options.messages,f.sent.at(-1))(f.sent.at(-1));
 assert.equal(JSON.stringify(f.llm.getRequestImages(r.options)),frozen);
 const extra=await f.parent([f.files[0].file],'second-parent-call');
 const cross=await f.run({messages:f.session.deriveMessages().filter(m=>m.id!==extra.data.message.id),mutate:options=>{
  options.messages=[...options.messages,extra.data.message];
 }});
 assert.equal(cross.observation.dispatch.state,'unknown','Same attachment in a new parent has a different occurrence');
 const clean=await f.run();
 const copies=clean.observation.dispatch.images.filter(i=>i.attachmentId===chainImages(f.parentEvent.data.message)[0].attachment.attachmentId);
 assert.equal(copies.length,2);assert.notEqual(copies[0].messageId,copies[1].messageId);
});

test('T4 adapter observation local payload changes duplicates and oversized observations fail closed',async t=>{
 const f=await adapterObservationFixture(t),options={provider:'observation',model:'image-fixture',messages:f.session.deriveMessages()};
 const trace={version:1,sessionId:f.session.id,turn:1,step:2,attemptId:'probe-attempt',canonicalPrefixLength:f.session.seq,transports:[]};
 const detach=f.llm.attachRequestTrace(options,trace);
 f.llm.recordRequestImages(options,'dispatch');f.llm.recordRequestImages(options,'consumption');
 const {body}=await f.wire();const altered=structuredClone(body);
 deepSeekChainImages(altered)[0].source.data='changed-local-pixels';
 f.llm.beginRequestImagePayload(options,'deepseek-messages',options.messages,body)(JSON.stringify(altered));
 const record=f.llm.getRequestImages(options);assert.equal(record.payloads[0].images.state,'unknown');detach();
 const duplicate=await f.run({messages:[...f.session.deriveMessages(),f.parentEvent.data.message]});assert.equal(duplicate.observation.dispatch.state,'unknown');
 const oversized=structuredClone(f.session.deriveMessages());oversized.find(m=>m.id===f.parentEvent.data.message.id).content=Array.from({length:65},()=>chainImages(f.parentEvent.data.message)[0]);
 const large=await f.run({messages:oversized});assert.equal(large.observation.dispatch.state,'unknown');
});

test('T4 adapter observation Pi SDK context is local consumption and never a provider receipt',async t=>{
 const f=await imageChainFixture(t),parent=await f.parent();
 const {PiAiAdapter}=await import('../../core/packages/llm/llm-pi-ai/lib/types/adapter.js');
 const {resolveProfiles}=await import('../../core/packages/llm/llm-pi-ai/lib/types/config.js');
 const profiles=resolveProfiles({piobservation:{api:'openai-completions',baseURL:'https://offline.invalid',
  models:[{id:'image-fixture',input:['text','image'],contextWindow:4096,maxTokens:256}]}});
 const profile=profiles.get('piobservation'),contexts=[];
 profile.piProvider={...profile.piProvider,streamSimple:(_model,context)=>{contexts.push(context);throw Error('INERT_SDK_BOUNDARY');},
  stream:()=>{throw Error('UNEXPECTED_STREAM')}};
 const denied=()=>{throw Error('AUTH_FORBIDDEN')};
 const adapter=new PiAiAdapter({profiles:()=>profiles,auth:{credentials:{get:denied,list:denied,set:denied,delete:denied,withLock:denied},authContext:{}},
  resolveApiKey:async()=> 'offline-fixture-token',resolveAttachments:()=>f.ctx.attachments});
 f.ctx.llm.registerAdapter(['piobservation'],adapter);
 const options={provider:'piobservation',model:'image-fixture',messages:f.session.deriveMessages(),signal:f.signal};
 const trace={version:1,sessionId:f.session.id,turn:1,step:2,attemptId:'pi-image-attempt',canonicalPrefixLength:f.session.seq,transports:[]};
 const detach=f.llm.attachRequestTrace(options,trace),chunks=[];
 for await(const chunk of f.ctx.llm.stream(options))chunks.push(chunk);
 detach();const observation=f.llm.getRequestImages(options);
 assert.equal(contexts.length,1,JSON.stringify(chunks));assert.equal(piChainImages(contexts[0]).length,2);
 assert.equal(observation.consumption.state,'observed');assert.equal(observation.payloads[0].kind,'pi-ai-context');
 assert.deepEqual(observation.payloads[0].images,observation.consumption);
 assert.equal(trace.adapterInput,undefined,'Pi observer must not extend or alter the old v1 trace');
 assert.deepEqual(trace.transports,[]);assert.equal(JSON.stringify(observation).includes('offline-fixture-token'),false);
 assert.equal(chunks.at(-1).reason.kind,'error');
});

test('T4 adapter observation native replay binds exact parent attempt and rejects duplicate late or leaking evidence',async t=>{
 const f=await adapterObservationFixture(t),r=await f.run();
 const attempt=f.session.append('assistant/attempt',{turn:1,step:2,stream:[],requestTrace:r.trace});
 const prior=f.session.snapshotEvents(); // Replay fixture only; production consumer uses async reader.
 const event={type:'request/images',seq:attempt.seq+1,time:Date.now(),ignorable:true,data:{sessionId:f.session.id,
  turn:1,step:2,attemptId:r.trace.attemptId,attemptSeq:attempt.seq,canonicalPrefixLength:r.trace.canonicalPrefixLength,observation:r.observation}};
 const replay=events=>f.Session.create(f.session.id,events,f.session.header,undefined,[f.imageOffloadProjection]);
 assert.doesNotThrow(()=>replay([...prior,event]));
 assert.doesNotThrow(()=>replay(prior),'Legacy traces stay readable and carry no inferred image evidence');
 for(const mutate of [e=>{e.data.attemptId='other-attempt'},e=>{e.data.canonicalPrefixLength++},
  e=>{e.data.observation.dispatch.images[0].messageId='other-parent'},e=>{e.data.observation.dispatch.images[0].imageIndex=99},
  e=>{e.data.observation.dispatch.images[0].path='/private/path'},e=>{e.data.observation.provider='other-route'},
  e=>{e.data.observation.dispatch.images.push(e.data.observation.dispatch.images[0])}]){
  const changed=structuredClone(event);mutate(changed);assert.throws(()=>replay([...prior,changed]),/request\/images/);
 }
 const duplicate={...event,seq:event.seq+1};assert.throws(()=>replay([...prior,event,duplicate]),/request\/images/);
 const unrelated={type:'request/context',seq:event.seq,time:Date.now(),data:{provider:'observation',model:'image-fixture'}};
 assert.throws(()=>replay([...prior,unrelated,{...event,seq:event.seq+1}]),/request\/images/);
 const reusedParent=structuredClone(prior),parentIndex=reusedParent.findIndex(e=>e.type==='tool/result');
 // A second occurrence with the same message id must not be resolved just by attachment SHA.
 reusedParent.splice(parentIndex+1,0,{...reusedParent[parentIndex],seq:parentIndex+1});
 for(let i=0;i<reusedParent.length;i++)reusedParent[i]={...reusedParent[i],seq:i};
 const repeated=structuredClone(event);repeated.seq++;repeated.data.attemptSeq++;repeated.data.canonicalPrefixLength++;
 reusedParent.at(-1).data.requestTrace={...r.trace,canonicalPrefixLength:r.trace.canonicalPrefixLength+1};
 assert.throws(()=>replay([...reusedParent,repeated]),/request\/images|duplicate|tool/);
});

test('T4 adapter observation extension mutation cannot relabel changed pixels as the original image',async t=>{
 const f=await adapterObservationFixture(t,async({body})=>{
  deepSeekChainImages(body)[0].source.data='changed-by-extension';
  return {fields:{},accept:async()=>{}};
 });
 const r=await f.run();assert.equal(f.sent.length,1,'Optional observation does not stop the original request');
 assert.equal(r.observation.payloads[0].images.state,'unknown','Compare final payload against serializer output captured before extensions');
 assert.equal(r.chunks.at(-1).reason.failure.status,503);
});

test('T4 adapter observation authorized native append marks evidence ignorable and remains atomic',async t=>{
 const f=await adapterObservationFixture(t),r=await f.run();
 const attempt=f.session.append('assistant/attempt',{turn:1,step:2,stream:[],requestTrace:r.trace});
 const data={sessionId:f.session.id,turn:1,step:2,attemptId:r.trace.attemptId,attemptSeq:attempt.seq,
  canonicalPrefixLength:r.trace.canonicalPrefixLength,observation:r.observation};
 const event=f.session.append('request/images',data);
 assert.equal(event.ignorable,true);assert.equal(event.seq,attempt.seq+1);assert.deepEqual(event.data.observation,r.observation);
 const count=f.session.seq;assert.throws(()=>f.session.append('request/images',data),/request\/images/);assert.equal(f.session.seq,count);
 const changed={...r.trace,images:r.observation};assert.throws(()=>f.session.append('assistant/attempt',{turn:1,step:2,stream:[],requestTrace:changed}),/requestTrace/);
});

test('T4 adapter observation optional persistence rejection preserves native request outcome',async t=>{
 const f=await imageObservationLoop(t,{rejectEvidence:true});
 assert.equal(f.calls,1);assert.equal(f.observed,1);
 assert.ok(f.events.some(e=>e.type==='assistant/attempt'));
 assert.equal(f.events.some(e=>e.type==='request/images'),false);
 assert.equal(f.events.filter(e=>e.type==='turn/end').length,1);
});
