// stage2-r82 migration note: adapted from the R71 source tree
// (tests/migration/generation-cover-input.test.mjs, sha256 92159d02f00f9f5525037f09741763876f377c7ff1ed1863c2bc9094a892394c).
// Candidate-only loader adaptations: core/packages -> packages; official
// tools/llm/values and vendored Cordis/cosmokit TypeScript sources; existing
// atomic-write lib/types build. Missing video-settings lib/types requests are
// redirected to the same-source src files, so emitted build faces are NOT_RUN.
// The unavailable external typescript package is replaced only at this test's
// transpilation seam by Node stripTypeScriptTypes; no assertion is removed.
// Test assertions, fixtures and product implementation files are unchanged.
import test from 'node:test';
import {simplifiedDisplayText,simplifiedDisplayTexts} from '../../app/input/packages/dsh-delivery-results/lib/simplified-display.js';
import assert from 'node:assert/strict';
import {sameIdentity} from '../../app/input/packages/dsh-delivery-results/lib/same-identity.js';
// Service code extracted below calls the shared same-task identity helper (owner rule, 28 Oct); expose it to those functions.
globalThis.sameIdentity=sameIdentity;
import {preparationInputV7,generationPostprocessSpec} from '../../app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {projectDialoguePlan} from '../../packages/settings/video-settings/src/dialogue.ts';
import vm from 'node:vm';
import {AsyncLocalStorage} from 'node:async_hooks';
import {generationScope,isOriginalTaskContinuation} from '../../app/input/packages/dsh-delivery-results/lib/task-language.js';
import {readScheduledTaskSource} from '../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js';
import {taskQuestionAnswers,taskQuestionText} from '../../app/input/packages/dsh-delivery-results/lib/task-question-source.js';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
registerHooks({resolve(s,c,n){
 const aliases={'@deepseek-ai/dsh-atomic-write':'packages/util/atomic-write/lib/types/index.js','@deepseek-ai/dsh-tools':'packages/core/tools/src/json-schema.ts','@deepseek-ai/dsh-llm':'packages/llm/llm/lib/index.js','@deepseek-ai/dsh-util-values':'packages/util/values/src/index.ts','@deepseek-ai/cordis':'vendor/cordis/src/index.ts','@deepseek-ai/cosmokit':'vendor/cosmokit/src/index.ts'};
 if(aliases[s])return {url:new URL('../../'+aliases[s],import.meta.url).href,shortCircuit:true};
 const emittedSources={'../../packages/settings/video-settings/lib/types/engine.js':'../../packages/settings/video-settings/src/engine.ts','../../packages/settings/video-settings/lib/types/style.js':'../../packages/settings/video-settings/src/style.ts','../../packages/settings/video-settings/lib/types/tool-schema.js':'../../packages/settings/video-settings/src/tool-schema.js'};
 if(emittedSources[s])return {url:new URL(emittedSources[s],import.meta.url).href,shortCircuit:true};
 if(s==='./types.js'&&c.parentURL?.endsWith('/video-settings/src/tool-schema.js'))return {url:new URL('../../packages/settings/video-settings/src/types.ts',import.meta.url).href,shortCircuit:true};
 // Bind the packaged performance re-export to the same current normal generated source-tree module.
 if(s==='../../../../../core/packages/settings/video-settings/lib/index.js'&&c.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js'))return {url:new URL('../../packages/settings/video-settings/lib/index.js',import.meta.url).href,shortCircuit:true};
 if(s==='../../../../../core/packages/settings/video-settings/src/selection-plan-contract.js'&&c.parentURL?.endsWith('/dsh-delivery-results/lib/work-store.js'))return {url:new URL('../../packages/settings/video-settings/src/selection-plan-contract.js',import.meta.url).href,shortCircuit:true};
 return n(s,c);
},load(u,c,n){const r=n(u,c);if((u.includes('/video-settings/src/')||u.includes('/packages/core/tools/src/')||u.includes('/vendor/cordis/src/')||u.includes('/vendor/cosmokit/src/')||u.endsWith('/packages/llm/llm/src/error.ts')||u.endsWith('/packages/util/values/src/index.ts'))&&u.endsWith('.ts'))return {format:'module',source:stripTypeScriptTypes(Buffer.from(r.source).toString(),{mode:'transform'}),shortCircuit:true};return r;}});
const displayPolicyStore=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const job={topic:'机器人巡检',prompt:{path:'prompt.txt',sha256:'a'.repeat(64)},output_dir:'out',presentation:{localCover:true}};
test('Engine projects a Host selection with cover evidence into the real Python dialogue protocol',()=>{
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('    const dialoguePlan='),end=source.indexOf('    const readDisplay =',start);
 assert.ok(start>=0&&end>start);
 const run=new Function('retry','trusted','selected','canonicalJson','fail','projectDialoguePlan',
  stripTypeScriptTypes(source.slice(start,end),{mode:'transform'})+'; return dialoguePlan;');
 const task={sessionId:'s',taskId:'t'},content={transcripts:[{path:'/words.json',sha256:'b'.repeat(64)}],wav:{path:'/audio.wav',sha256:'c'.repeat(64)}};
 const ranges=[{startSeconds:0,endSeconds:1}],plan={attemptId:'attempt',transcriptSha256:'placeholder',ranges,reason:'真实开场',
  cover:{title:'真实标题',frame:{path:'/frame.png',sha256:'d'.repeat(64)}},evidenceFrames:[{path:'/frame.png',sha256:'d'.repeat(64)}],
  dialogue:{task,operationId:'op',sourceSha256:'a'.repeat(64),wavSha256:content.wav.sha256,coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',corrections:[],sentences:[{firstWordIndex:0,lastWordIndex:0}]}};
 const before=structuredClone(plan),selected={editing:{selection:{mode:'keep-words',ranges}}};
 for(const [retry,trusted] of [[{selectionPlan:plan},undefined],[undefined,{dialoguePlan:plan}]]){
  const projected=run(retry,trusted,selected,JSON.stringify,code=>{throw Error(code)},projectDialoguePlan);
  const result=spawnSync('python3',['-B','-c',`
import sys,json,hashlib
sys.path.insert(0,sys.argv[1])
from dialogue_plan import validate_dialogue_plan
request=json.load(sys.stdin)
request['snapshot']['dialoguePlan']['transcriptSha256']=hashlib.sha256(json.dumps({'transcriptRefs':request['content']['transcripts'],'wav':request['content']['wav']},sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
validate_dialogue_plan(request,[{'word':'开场','start':0,'end':1}])
`,fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url))],{encoding:'utf8',input:JSON.stringify({mode:'final',source:{sha256:'a'.repeat(64)},content,editing:selected.editing,snapshot:{...task,operationId:'op',dialoguePlan:projected}})});
  assert.equal(result.status,0,result.stdout+result.stderr);
 }
 assert.deepEqual(plan,before,'projection must not discard Host cover or evidence');
});
test('model-visible source and normal emitted schemas preserve the terminal-only punctuation contract',async()=>{
 for(const variant of ['src','lib/types']){
  const schemas=await import('../../packages/settings/video-settings/'+variant+'/tool-schema.js');
  const actions=schemas.videoSettingsParameters.properties.request.oneOf;
  const content=actions.find(a=>a.properties.action.const==='preview').properties.content.properties;
  for(const field of ['title','subtitle','subtitleText']){
   const description=content[field].description;
   assert.match(description,/句尾/u,variant+': '+field);
   assert.match(description,/百分号/u);assert.match(description,/小数/u);assert.match(description,/单位/u);
   assert.doesNotMatch(description,/默认不带标点|不得带标点|3点5|三点五/u);
  }
  const repair=schemas.videoCardsParameters.properties.request.oneOf.find(a=>a.properties.action.const==='repair');
  for(const field of ['title','subtitle'])assert.match(repair.properties.coverRevision.properties[field].description,/句尾.*保留句中标点/u);
 }
});

test('authored-cue redo inherits original ASR evidence without absent JSON values',async t=>{
 const {canonicalJson}=await import('../../packages/settings/video-settings/src/style.ts');
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('    let asr = trusted?.asr'),end=source.indexOf('    const needsPauseAsr =',start);
 assert.ok(start>=0&&end>start);
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const body=stripTypeScriptTypes(source.slice(start,end),{mode:'transform'});
 const run=new AsyncFunction('request','selected','trusted','retry','id','caller','signal','clone','canonicalJson','fail',body+'; return {asr,inherited,assertInheritance};');
 for(const mode of ['authored','transcript','changed-source','changed-transcript','changed-wav','changed-ingest','changed-composition','changed-evidence'])await t.test(mode,async()=>{
  const media={path:'/fixture/original.mov',sha256:'a'.repeat(64),kind:'video'};
  const content=mode==='authored'?{subtitleCues:[{start:0,end:1,text:'原对白'}]}:{transcripts:[{path:'/fixture/t.json',sha256:'b'.repeat(64)}],wav:{path:'/fixture/a.wav',sha256:'c'.repeat(64)}};
  const original={source:media,content,ingest:{entryId:'original'},composition:null,evidence:{attemptId:'original-asr'}};
  const selected=structuredClone(original),history={frozen:{version:2,asr:structuredClone(original)}};
  if(mode==='changed-source')selected.source.sha256='d'.repeat(64);
  if(mode==='changed-transcript')selected.content.transcripts[0].sha256='d'.repeat(64);
  if(mode==='changed-wav')selected.content.wav.sha256='d'.repeat(64);
  if(mode==='changed-ingest')selected.ingest.entryId='other';
  if(mode==='changed-composition')selected.composition={id:'other'};
  const before=structuredClone({selected,history});
  const got=await run.call({bindings:{async taskHistory(){return history;}}},{task:{sessionId:'s',taskId:'t'},redoOfVersion:2},selected,undefined,undefined,{check(){},captured:{}},{},new AbortController().signal,structuredClone,canonicalJson,code=>{throw Object.assign(Error(code),{code});});
  const inherits=['authored','transcript','changed-evidence'].includes(mode);
  assert.deepEqual(got.asr,inherits?original.evidence:undefined);
  assert.deepEqual({selected,history},before,'input and historical evidence are immutable');
  if(mode==='changed-evidence'){history.frozen.asr.evidence.attemptId='other';await assert.rejects(got.assertInheritance(),{code:'ASR_EVIDENCE_CONFLICT'});}
  else await got.assertInheritance();
 });
 assert.throws(()=>canonicalJson([undefined]),{code:'INVALID_STYLE'},'global lossless JSON validation remains strict');
});

// The Remote/works branch, Host adapter and task-control methods below are loaded
// verbatim. The actual Engine reads ordinary frozen input files and reaches the
// original reserve consumer. Source grants and renderer allocation are controlled;
// no App, provider, decoder or media worker is started.
export async function cardScopeFixture(t,action='repair',taskId='task',subtitleCorrection,withEditing=false){
 const f=await policyFixture(),{join,dirname}=await import('node:path');
 f.input.task.taskId=taskId;
 if(subtitleCorrection){f.document.words[0].word=subtitleCorrection.from;await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];}
 const settings=await import('../../app/agent-host/lib/task-settings.mjs');
 const {VideoSettingsEngine}=await import(process.env.P1_ENGINE_MODULE??'../../packages/settings/video-settings/src/engine.ts');
 const {createDefaultStyles,styleSha256,canonicalJson,getStyle}=await import('../../packages/settings/video-settings/src/style.ts');
 const {readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const digest=v=>styleSha256(JSON.parse(JSON.stringify(v))),fail=code=>{throw Object.assign(Error(code),{code});},object=v=>v&&typeof v==='object'&&!Array.isArray(v);
 const directory=dirname(f.paths.sourcePath),task=f.input.task,captured=f.captured;captured.ownerEpoch='epoch';
 const header={id:task.sessionId,cwd:directory,accountOwner:captured.accountOwner};
 const session={id:task.sessionId,header,inheritedEventCount:0,events:[{type:'turn/start',seq:1,data:{turn:1}},
  {type:'user/message',seq:2,time:1000,data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text:subtitleCorrection?.human??'按原素材制作字幕'}]}}]};
 const defaults={revision:'a'.repeat(64),revocationRevision:0,enabled:true,publication:{platforms:[],visibility:[]}};
 const authority={captureMember:()=>captured,checkCurrent(){captured.assertCurrent();},currentGoal:()=>null,close(){}};
 const execution=settings.captureTaskExecution({agent:{session}},{ownerKey:digest(captured.accountOwner),settings:defaults,sessionAuthority:authority});
 const pipelineId='produce:original',handle='0123456789abcdef';
 const makeSnapshot=exec=>settings.buildTaskSettingsSnapshot({task:{...task,sessionHandle:handle,pipelineId},ownerKey:digest(captured.accountOwner),
  capturedBy:'produce_video',execution:exec,read:{defaultsRevision:'e'.repeat(64),styles:{},fonts:[]}});
 let snapshot=makeSnapshot(execution),hook=async()=>{},displayReads=0,allocations=0;
 const styles=createDefaultStyles();styles.subtitle.fontId='font';const targets=[{kind:'subtitle'}];
 if(withEditing){targets.push({kind:'editing'});styles.editing=getStyle(styles,{kind:'editing'});}
 const outputRoot=join(directory,'media-output','original');await f.fs.mkdir(outputRoot,{recursive:true});
 const originalSnapshot={id:'snapshot',ownerKey:digest(captured.accountOwner),sessionId:task.sessionId,taskId:task.taskId,version:1,
  defaultsRevision:'e'.repeat(64),styles,targets,fonts:[{fontId:'font',path:join(directory,'font.otf'),sha256:'a'.repeat(64)}],
  sourceBinding:{sessionId:task.sessionId},rendererIdentity:{schemaVersion:1,files:[]},draftRefs:[]};
 originalSnapshot.sha256=digest(originalSnapshot);
 const originalInput={schemaVersion:1,mode:'final',snapshot:originalSnapshot,source:structuredClone(f.input.source),content:structuredClone(f.input.content),outputRoot,runtime:{}};
 await f.fs.writeFile(join(outputRoot,'host-request.json'),canonicalJson(originalInput));
 await f.fs.writeFile(join(outputRoot,'snapshot.json'),canonicalJson(originalSnapshot));
 const receipt={schema_version:'baishang-video-settings-render.v1',work_id:'work',operation_id:'original',version:1,
  session_id:task.sessionId,task_id:task.taskId,output_root:outputRoot,request_sha256:digest(originalInput),manifest_sha256:'b'.repeat(64),artifacts:[],
  snapshot:{id:'snapshot',sha256:originalSnapshot.sha256,path:'snapshot.json',file_sha256:f.hash(canonicalJson(originalSnapshot))}};
 const bound={task,cwd:directory,status:'COMPLETED',reservation:{workId:'work',version:1,operationId:'original',reservationId:'old',status:'COMPLETED'},
  requestDigest:digest({task,source:originalInput.source}),snapshot:{task,source:structuredClone(originalInput.source)},receipt,artifacts:[]};
 const pipeline={id:pipelineId,kind:'produce',status:'DONE',data:{task:structuredClone(task),workId:'work',version:1,source:originalInput.source.path,
  settingsSnapshot:{sha256:snapshot.sha256},adoptedOutput:{task:structuredClone(task),workId:'work',version:1,operationId:'original',
   requestSha256:receipt.request_sha256,manifestSha256:receipt.manifest_sha256}},steps:[]};
 const rec={session:handle,pipelines:{[pipelineId]:pipeline},settingsSnapshots:{[pipelineId]:snapshot}};
 const records={get:sid=>{assert.equal(sid,handle);return rec;}},settingsScope=settings.createTaskSettingsScope({records});
 const bindings=f.bindings,services={},controls=new Set(),controller=new AbortController();
 const query={async observeSession(){await hook('observe');return session;}},registry={archivedSessionIds:[],list:()=>[{id:'ws',path:directory,sessionIds:[task.sessionId]}]},goals={get:()=>null};
 Object.assign(services,{sessionQuery:query,workspaceRegistry:registry,goals,videoSettingsBindings:bindings});
 bindings.captureOwner=()=>captured;bindings.captureGenerationOwner=()=>captured;
 const app=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const take=(start,end)=>app.slice(app.indexOf(start),app.indexOf(end,app.indexOf(start)));
 const env={sameIdentity,globalThis,Symbol,structuredClone,AbortController,AbortSignal,Map,Set,Buffer,console,taskControls:controls,taskControlEpoch:0,
  ctx:{get:n=>services[n]},bindings,closed:false,controller,sourceRegistration:0,asrRegistration:0,serviceIdentity:v=>v,
  subject:()=>({session,check(){captured.assertCurrent();if(header.id!==task.sessionId)fail('TASK_NOT_OWNED');}}),
  ownerMatches:(a,b)=>digest(a)===digest(b),absolute:p=>typeof p==='string'&&p.startsWith('/'),hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  digest,fail,taskExecutionFor:settings.taskExecutionFor,assertTaskExecutionCurrent:settings.assertTaskExecutionCurrent,
  createArkSessionAuthority:()=>authority,readArkTaskSource,captureOwner:()=>captured,captureGenerationOwner:()=>captured,privateFree:v=>v};
 const humanAPI=vm.runInNewContext('({'+take('    async readTaskDisplayHuman(','    async readSourceConversation(')+'})',env);
 Object.assign(bindings,humanAPI);
 bindings.readTaskDisplayInputs=async(request,owner,options)=>{
  displayReads++;await hook('display',displayReads);return f.api.readTaskDisplayInputs(request,owner,options);
 };
 f.env.digest=digest;
 const pipelineCode=readFileSync(new URL('../../app/agent-host/lib/pipelines.mjs',import.meta.url),'utf8');
 const a=pipelineCode.indexOf('  const taskControl={'),b=pipelineCode.indexOf('\n  function registerTaskControl()',a);
 const hostEnv={sameIdentity,ctx:{get:n=>services[n],sessions:{get:id=>id===task.sessionId?session:undefined}},config:{workspace:directory},
  records,sidOf:()=>handle,settingsScope,currentOwner:()=>captured,settingsHash:digest,fullDigest:v=>f.hash(JSON.stringify(v)),structuredClone,globalThis,Symbol,
  taskReportVersion:v=>Number(String(v).replace(/^V/,'')),taskExecutionFor:settings.taskExecutionFor,
  assertTaskExecutionCurrent:settings.assertTaskExecutionCurrent,verifyTaskSettingsSnapshot:settings.verifyTaskSettingsSnapshot};
 const control=vm.runInNewContext(pipelineCode.slice(a,b)+';taskControl',hostEnv);controls.add(control);
 bindings.root=directory;
 const engine=new VideoSettingsEngine(bindings),engineState={tasks:{},sources:{},drafts:{}};
 // These fixtures supply established ordinary source grants and a private store.
 // readWork itself, its file hashes, transcript reader, repair/render and readers
 // remain the production implementations.
 engine.owned=()=>({id:task.sessionId,cwd:directory});
 engine.inputAccess=async()=>{captured.assertCurrent();return {};};
 engine.fonts=async()=>structuredClone(originalSnapshot.fonts);
 engine.editing=async()=>undefined;
 engine.store.read=async(_owner,check)=>{check();return engineState;};
 engine.store.update=async(_owner,check,fn)=>{check();return fn(engineState);};
 engine.store.captureAuthority=async(_owner,check)=>({revision:0,dependencies:[],check,retainDependency(){}});
 Object.assign(bindings,{root:directory,runtime:{},capabilities:async()=>({rendererIdentity:originalSnapshot.rendererIdentity,samples:[],fonts:[]}),
  requestSha256:digest,inspectSource:async()=>({durationSeconds:1}),
  prepareIngest:async source=>({originalSource:source,workingSource:source,normalization:{mode:'none'},clock:{durationSeconds:1,frameCount:25}}),
  verifyIngest:async()=>{},ingestExecution:async()=>{},captureOwner:()=>captured,
  allocateRun:async()=>{allocations++;throw Object.assign(Error('CONTROLLED_BEFORE_MEDIA'),{code:'CONTROLLED_BEFORE_MEDIA'});}});
 const work={workId:'work',task,cwd:directory,versions:[{version:1,status:'COMPLETED',receipt,kind:'make',snapshot:bound.snapshot}],grants:{}};
 const state={works:{work},operations:{},preparations:{},days:{}};
 const auth={bindings,captured,ownerKey:digest(captured.accountOwner),check(){captured.assertCurrent();},session:()=>({cwd:directory}),
  store:{async read(){return structuredClone(state);},async update(_owner,check,fn){check();return fn(state);}}};
 const ws=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const sb=ws.indexOf('  async function reserveExecution('),se=ws.indexOf('  async function readFactFile(',sb);
 const reserveEnv={sameIdentity,capture:()=>auth,shape(){},text:v=>typeof v==='string'&&!!v,HASH:/^[a-f0-9]{64}$/,fail,json:structuredClone,digest,
  sameTask:(a,b)=>digest(a)===digest(b),isAbsolute:p=>p.startsWith('/'),selectedRenderInputs:displayPolicyStore.selectedRenderInputs,asrReview(){},authorize(){},
  reservation:(w,v,replayed)=>({workId:w.workId,displayId:'fixture-work',version:v.version,operationId:v.operationId,reservationId:v.reservationId,replayed}),
  object,stamp:()=>({localDate:'2026-10-26'}),now:()=>0,randomUUID:()=> 'new-reserve',grant(){},sameAsrInputs:()=>false,AbortController,Date};
 const helpers=ws.slice(ws.indexOf('  function sameAsrInputs('),ws.indexOf('  async function failureObservation('));
 reserveEnv.validateActionRequest=vm.runInNewContext('('+ws.slice(ws.indexOf('function validateActionRequest('),ws.indexOf('\nfunction workOperations('))+')',reserveEnv);
 const {inheritedCoverVideo,inheritedCopyCovers}=await import('../../app/input/packages/dsh-delivery-results/lib/cover-revision.js');
 Object.assign(reserveEnv,{inheritedCoverVideo,inheritedCopyCovers});
 // 收据型修订要从封存 render-request.json 回补原 producer；切片里补上按摘要钉住的读取。
 reserveEnv.readFactFile=async(work,receipt,path,expected)=>{const bytes=await f.fs.readFile(join(receipt.output_root,path));
  if(f.hash(bytes)!==expected)fail('FILE_IDENTITY_CHANGED');return JSON.parse(bytes.toString('utf8'));};
 const reserve=vm.runInNewContext(helpers+ws.slice(sb,se)+';reserveExecution',reserveEnv);
 let reserveInput,reserveSignal;
 bindings.reserveExecution=async(input,_owner,caller,signal)=>{reserveInput=structuredClone(input);reserveSignal=signal;await hook('reserve');return reserve(input,caller,signal);};
 let activeRequest;
 const adapter={repairWork:(...args)=>{activeRequest=args[0];return engine.repairWork(...args);},call:async()=>{await hook('defaults');return {ok:true,taskDefaults:defaults};}};
 services.videoSettings=adapter;
 const actionAPI=vm.runInNewContext('({'+take('    async executeWorkAction(','    // Private pipeline preparation:')+'})',env);
 bindings.executeWorkAction=actionAPI.executeWorkAction;
 const request={action,ownerEpoch:'epoch',workId:'work',version:1,operationId:'new-op',...(action==='reviseSubtitle'?{replacements:[{wordIndex:0,text:subtitleCorrection?.to??'您好，'}]}:{})};
 const start=ws.indexOf('    if(EXECUTION_ACTIONS.includes(request.action))'),end=ws.indexOf("\n    shape(request,['action','ownerEpoch','workId']",start);
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const serviceCall=new AsyncFunction('request','caller','signal','control','EXECUTION_ACTIONS','validateActionRequest','current','authorize','actions','makeAccess','getBoundExecution','auth','json','digest','fail','result','publicMetadata',ws.slice(start,end));
 const access={check(){captured.assertCurrent();f.signal.signal.throwIfAborted();},async assertCurrent(){this.check();await hook('access');this.check();},subscribe:()=>()=>{}};
 services.videoWorks={call:(r,caller,signal,options={})=>serviceCall(r,caller,signal,options,['repair','reviseSubtitle'],()=>{},
  {works:new Map([['work',work]]),available:new Set([task.sessionId])},()=>{},()=>[{action:r.action,enabled:true}],
  ()=>access,async()=>bound,auth,structuredClone,digest,fail,(_action,v)=>v,v=>v)};
 const worksAPI=vm.runInNewContext('({'+take('    async works(','    async taskHistory(')+'})',env);
 const run=()=>worksAPI.works(request,undefined,f.signal.signal);
 t.after(async()=>{await engine.close();if(process.env.P1_EVIDENCE_DIR)await f.fs.cp(directory,join(process.env.P1_EVIDENCE_DIR,directory.split('/').at(-1)),{recursive:true});await f.cleanup();});
 return {run,f,settings,settingsScope,rec,pipeline,control,controls,env,hostEnv,services,adapter,header,session,defaults,bound,request,engine,engineState,originalInput,state,reserve,reserveEnv,auth,
  get reserveInput(){return reserveInput;},
  get reserveSignal(){return reserveSignal;},
  makeSnapshot,execution,get activeRequest(){return activeRequest;},hook:fn=>{hook=fn;},stats:()=>({displayReads,allocations}),setSnapshot:value=>{snapshot=value;rec.settingsSnapshots[pipelineId]=value;pipeline.data.settingsSnapshot.sha256=value.sha256;}};
}
test('independent reservation display uses exact ingest and keeps authored cues apart from ASR analysis',async t=>{
 for(const mode of ['authored','asr','no-preparation'])await t.test(mode,async t=>{
  const f=await cardScopeFixture(t),source=structuredClone(f.f.input.source),ingest={originalSource:source,workingSource:source,clock:{durationSeconds:1}};
  const content=mode==='asr'?{title:'原标题'}:{title:'原标题',subtitleCues:[{start:0,end:1,text:'原对白。'}]};
  const analysis={transcriptRefs:structuredClone(f.f.input.content.transcripts),wav:structuredClone(f.f.input.content.wav)};
  const rendererIdentity=(await f.f.bindings.capabilities()).rendererIdentity;
  const operationId='independent-display-'+mode,snapshot={targets:[{kind:'subtitle'}],source,content,ingest,rendererIdentity};
  if(mode!=='no-preparation')f.state.preparations[f.env.digest(operationId)]={task:structuredClone(f.bound.task),cwd:f.session.header.cwd,cancelled:false,
   selection:{selected:{source,content,ingest},rendererIdentity,runtime:{}},attempts:[{hostAdopted:true,status:'TRANSCRIBED_NOT_QC',result:{content:analysis}}]};
  let reads=0;
  f.f.bindings.readTaskDisplayInputs=async request=>{
   reads++;assert.deepEqual(JSON.parse(JSON.stringify(request.ingest??null)),ingest);
   assert.deepEqual(JSON.parse(JSON.stringify(request.content)),mode==='asr'?{...content,transcripts:analysis.transcriptRefs,wav:analysis.wav}:content);
   throw Object.assign(Error('READ_INPUT_VERIFIED'),{code:'READ_INPUT_VERIFIED'});
  };
  await assert.rejects(f.reserve({kind:'make',task:f.bound.task,operationId,title:content.title,requestDigest:'a'.repeat(64),snapshot},undefined,f.f.signal.signal),{code:'READ_INPUT_VERIFIED'});
  assert.equal(reads,1);assert.equal(f.state.works.work.versions.length,1);assert.equal(f.stats().allocations,0);
 });
});
test('original card repair and subtitle revision bind task scope through Engine and independent reservation',async t=>{
 for(const action of ['repair','reviseSubtitle'])await t.test(action,async t=>{
  const f=await cardScopeFixture(t,action);assert.equal(f.settings.currentTaskSettings(),null);
  await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
  assert.equal(f.stats().displayReads,2);assert.equal(f.stats().allocations,1);
  assert.equal(f.settings.currentTaskSettings(),null);
  const saved=f.state.works.work.versions[1];assert.equal(saved.identities.workActionRequest.action,action);
  assert.equal(saved.snapshot.styles.subtitle.fontId,'font');
  assert.equal(saved.snapshot.source.sha256,f.bound.snapshot.source.sha256);
  assert.equal(saved.snapshot.subtitleDisplay.units[0].text,action==='repair'?'你好，':'您好，');
 });
});
test('subtitle correction uses the current conversation without requiring its task id to equal the original work',async t=>{
 const f=await cardScopeFixture(t,'reviseSubtitle','original-work',{from:'大臣',to:'大陈',human:'把字幕中的大臣改成大陈'});
 const original=f.rec.settingsSnapshots[f.pipeline.id],snapshot={...structuredClone(original),task:{...original.task,taskId:'current-task'}};
 delete snapshot.sha256;snapshot.sha256=f.settings.sha256(snapshot);
 await assert.rejects(f.settingsScope.run(snapshot,()=>f.engine.repairWork(f.request,f.bound,{sessionId:f.bound.task.sessionId},
  {signal:f.f.signal.signal,assertCurrent:async()=>f.f.captured.assertCurrent()})),{code:'CONTROLLED_BEFORE_MEDIA'});
 const saved=f.state.works.work.versions[1];assert.equal(saved.snapshot.task.taskId,'original-work');
 assert.equal(saved.snapshot.subtitleDisplay.units[0].text,'大陈');assert.equal(saved.snapshot.source.sha256,f.bound.snapshot.source.sha256);
 assert.equal(f.stats().allocations,1);assert.deepEqual(f.rec.settingsSnapshots[f.pipeline.id],original);
});
async function bindCoverMedia(f){
 const {join}=await import('node:path'),name='clean-master.mp4',path=join(f.bound.receipt.output_root,name);
 const bytes=Buffer.from('clean master before the final subtitles');await f.f.fs.writeFile(path,bytes);
 const master={kind:'master',role:'edited-master',path:name,sha256:f.f.hash(bytes)};
 f.bound.receipt.artifacts.push(master);
 f.bound.artifacts.push({kind:'video',path:f.f.input.source.path,sha256:f.f.input.source.sha256},{...master,path});
 f.state.works.work.versions[0].artifacts=f.bound.artifacts;
}
test('original card cover revision passes real source access without inheriting video edits',async t=>{
 const f=await cardScopeFixture(t),{join}=await import('node:path');
 const {getStyle,canonicalJson,styleSha256}=await import('../../packages/settings/video-settings/src/style.ts');
 const originalPath=join(f.bound.receipt.output_root,'host-request.json');
 const originalInput=JSON.parse(await f.f.fs.readFile(originalPath,'utf8'));
 originalInput.snapshot.styles.editing=getStyle(originalInput.snapshot.styles,{kind:'editing'});
 originalInput.snapshot.styles.editing.color={mode:'original'};
 const {sha256:_old,...unsigned}=originalInput.snapshot;originalInput.snapshot.sha256=styleSha256(unsigned);
 await f.f.fs.writeFile(originalPath,canonicalJson(originalInput));await f.f.fs.writeFile(join(f.bound.receipt.output_root,'snapshot.json'),canonicalJson(originalInput.snapshot));
 f.bound.receipt.request_sha256=styleSha256(originalInput);f.bound.receipt.snapshot.sha256=originalInput.snapshot.sha256;
 f.bound.receipt.snapshot.file_sha256=f.f.hash(canonicalJson(originalInput.snapshot));
 f.pipeline.data.adoptedOutput.requestSha256=f.bound.receipt.request_sha256;
 await bindCoverMedia(f);
 Object.assign(f.request,{coverRevision:{title:'当前素材',subtitle:'封面副标题',frameSeconds:0},targets:[{kind:'cover',platform:'wechat_channels',orientation:'vertical'}]});
 delete f.engine.inputAccess;delete f.engine.editing;
 f.engine.store.readAuthority=f.engine.store.read;
 const runRoot=join(f.bound.cwd,'media-output','cover-revision');
 f.engine.bindings.allocateRun=async()=>{await f.f.fs.mkdir(runRoot);return runRoot;};
 f.engine.bindings.prepareExecution=async()=>{};f.engine.bindings.releaseExecution=()=>{};f.engine.bindings.finishRun=async()=>{};
 let verified=false;
 f.engine.bindings.render=async(input,control)=>{
  await control.assertCurrent();
  assert.equal(input.editing,undefined);assert.equal(input.snapshot.styles.editing,undefined);
  assert.equal(input.source.path,f.f.input.source.path);assert.equal(input.source.sha256,f.f.input.source.sha256);assert.equal(input.source.frameSeconds,0);
  const snapshot=input.snapshot,reserved=f.state.works.work.versions.at(-1);
  assert.equal(input.mode,'final');
  assert.equal(snapshot.ownerKey,f.env.digest(f.f.captured.accountOwner));
  assert.equal(snapshot.sessionId,f.bound.task.sessionId);assert.equal(snapshot.taskId,f.bound.task.taskId);
  assert.equal(snapshot.workId,f.state.works.work.workId);
  for(const key of ['operationId','reservationId','version'])assert.equal(snapshot[key],reserved[key],key);
  assert.equal(snapshot.defaultsRevision,originalInput.snapshot.defaultsRevision);
  const {sha256,...unsignedSnapshot}=snapshot;assert.equal(sha256,styleSha256(unsignedSnapshot));
  assert.deepEqual(JSON.parse(await f.f.fs.readFile(join(runRoot,'snapshot.json'),'utf8')),snapshot);
  // Run the real worker's formal admission branch on the actual Engine-produced snapshot.
  const formal=String.raw`import ast,json,math,re,sys
from pathlib import Path
snapshot=json.loads(sys.argv[2]);request={'mode':'final','snapshot':snapshot}
tree=ast.parse(Path(sys.argv[1]).read_text())
exec(compile(ast.Module(body=[next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='number')],type_ignores=[]),sys.argv[1],'exec'))
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='validate_request')
gate=next(n for n in fn.body if isinstance(n,ast.If) and ast.unparse(n.test)=="request['mode'] == 'final'")
exec(compile(ast.Module(body=[gate],type_ignores=[]),sys.argv[1],'exec'))
`;
  const checked=spawnSync('python3',['-B','-',fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/render_settings.py',import.meta.url)),JSON.stringify(snapshot)],{input:formal,encoding:'utf8'});
  assert.equal(checked.status,0,checked.stderr);
  verified=true;throw Object.assign(Error('CONTROLLED_COVER_SOURCE_VERIFIED'),{code:'CONTROLLED_COVER_SOURCE_VERIFIED'});
 };
 await assert.rejects(f.run(),{code:'CONTROLLED_COVER_SOURCE_VERIFIED'});assert.equal(verified,true);
 const original=JSON.parse(await f.f.fs.readFile(join(f.bound.receipt.output_root,'host-request.json'),'utf8'));
 assert.ok(original.snapshot.styles.editing,'the original full style snapshot stays intact');
});
test('cover-only repair applies an owned matching task draft without changing the original video or unrelated styles',async t=>{
 for(const mode of ['matching','editing','other-cover','other-task','defaults','stale'])await t.test(mode,async t=>{
  const f=await cardScopeFixture(t),{createDefaultStyles,getStyle}=await import('../../packages/settings/video-settings/src/style.ts');
  const target={kind:'cover',platform:'wechat_channels',orientation:'vertical'};
 await bindCoverMedia(f);
  const draftTarget=mode==='editing'?{kind:'editing'}:mode==='other-cover'?{...target,orientation:'horizontal'}:target;
  const style=getStyle(createDefaultStyles(),draftTarget);
  if(draftTarget.kind==='cover'){style.title.y=.68;style.subtitle.positionMode='after-title';}
  const draft={draftId:'local-cover-draft',version:2,target:draftTarget,style,scope:mode==='defaults'?'defaults':'task',
   task:{...f.bound.task,...(mode==='other-task'?{taskId:'unrelated'}:{})}};
  const state=await f.engine.store.read('owner',()=>{});state.drafts[draft.draftId]=draft;
  Object.assign(f.request,{coverRevision:{title:'当前素材',subtitle:'封面副标题',frameSeconds:0},targets:[target],draftRefs:[{draftId:draft.draftId,version:mode==='stale'?1:2}]});
  const before=structuredClone({draft,source:f.bound.snapshot.source,base:f.state.works.work.versions[0]});
  if(mode==='matching'){
   await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
   const saved=f.state.works.work.versions[1];
   assert.equal(saved.snapshot.styles.covers.wechat_channels.vertical.title.y,.68);
   assert.equal(saved.snapshot.source.sha256,f.f.input.source.sha256);
   assert.equal(saved.snapshot.editing,null);assert.equal(saved.snapshot.styles.editing,undefined);assert.equal(saved.snapshot.content.transcripts,undefined);
   assert.deepEqual(JSON.parse(JSON.stringify(saved.identities.workActionRequest.draftRefs)),f.request.draftRefs);
   assert.equal(f.stats().allocations,1);
  }else{
   await assert.rejects(f.run(),{code:mode==='stale'?'DRAFT_CONFLICT':'INVALID_REQUEST'});
   assert.equal(f.stats().allocations,0);assert.equal(f.state.works.work.versions.length,1);
  }
  assert.deepEqual({draft,source:f.bound.snapshot.source,base:f.state.works.work.versions[0]},before);
 });
});
test('original card repair accepts stable native Cordis service methods',async t=>{
 const f=await cardScopeFixture(t);
 const {createRequire}=await import('node:module'),requireCore=createRequire(new URL('../../packages/core/tools/lib/index.js',import.meta.url));
 const {Context,Service,symbols}=await import(new URL('../../vendor/cordis/src/index.ts',import.meta.url).href),ctx=new Context();
 class Settings extends Service{constructor(){super(ctx,'videoSettings');}repairWork(...args){return f.adapter.repairWork(...args);}call(...args){return f.adapter.call(...args);}}
 new Settings();f.services.videoSettings=ctx.get('videoSettings');f.env.serviceIdentity=v=>v?.[symbols.original]??v;
 assert.notEqual(f.services.videoSettings.repairWork,f.services.videoSettings.repairWork);
 await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});assert.equal(f.stats().allocations,1);
});
test('original card repair rejects replacement of native service implementation',async t=>{
 const f=await cardScopeFixture(t);
 const {createRequire}=await import('node:module'),requireCore=createRequire(new URL('../../packages/core/tools/lib/index.js',import.meta.url));
 const {Context,Service,symbols}=await import(new URL('../../vendor/cordis/src/index.ts',import.meta.url).href),ctx=new Context();
 class Settings extends Service{constructor(){super(ctx,'videoSettings');}repairWork(...args){return f.adapter.repairWork(...args);}call(...args){return f.adapter.call(...args);}}
 const implementation=new Settings();f.services.videoSettings=ctx.get('videoSettings');f.env.serviceIdentity=v=>v?.[symbols.original]??v;
 f.hook(stage=>{if(stage==='observe')implementation.repairWork=async()=>{};});
 await assert.rejects(f.run(),{code:'VIDEO_SETTINGS_SERVICE_CHANGED'});assert.equal(f.stats().allocations,0);
});
test('a completed card subtitle revision can revise its covers under the original task execution',async t=>{
 const f=await cardScopeFixture(t);
 const original=structuredClone(f.bound);
 f.bound.reservation={...f.bound.reservation,version:2,operationId:'subtitle-revision'};
 f.bound.receipt={...f.bound.receipt,version:2,operation_id:'subtitle-revision',redo_of_version:1};
 f.request.version=2;
 f.request.coverRevision={subtitle:'修订副标题'};
 const ancestry=[];
 f.services.videoWorks.getBoundExecution=async(workId,version)=>{
  ancestry.push([workId,version]);
  return original;
 };
 f.adapter.repairWork=async (request,bound,_caller,control)=>{
  await control.assertCurrent();
  assert.equal(request.coverRevision.subtitle,'修订副标题');
  assert.equal(bound.reservation.version,2);
  assert.equal(bound.receipt.operation_id,'subtitle-revision');
  throw Object.assign(Error('end before media'),{code:'CONTROLLED_BEFORE_MEDIA'});
 };
 const execute=()=>f.f.bindings.executeWorkAction(f.request,f.bound,{
  captured:f.env.captureOwner(),caller:{sessionId:f.bound.task.sessionId},assertCurrent:async()=>{}
 });
 await assert.rejects(execute(),{code:'CONTROLLED_BEFORE_MEDIA'});
 assert.deepEqual(ancestry,[['work',1]]);
});

test('original card repair uses its registered workspace rather than the preset storage root',async t=>{
 const f=await cardScopeFixture(t);f.hostEnv.config.workspace='/preset-storage-workspace';
 await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
 assert.equal(f.stats().allocations,1);
});
test('original card repair rejects a bound workspace different from its live session',async t=>{
 const f=await cardScopeFixture(t);f.bound.cwd='/other-workspace';
 await assert.rejects(f.run(),{code:'TASK_EXECUTION_UNTRUSTED'});
 assert.equal(f.stats().allocations,0);
});
test('original card scope rejects foreign missing ambiguous and rehashed history before allocation',async t=>{
 for(const kind of ['member','session','task','work','version','source','missing','pruned','ambiguous','hash','human','receipt','pipeline-task','legacy-missing'])await t.test(kind,async t=>{
  const f=await cardScopeFixture(t),p=f.pipeline,s=f.rec.settingsSnapshots[p.id];
  if(kind==='member')f.header.accountOwner={...f.header.accountOwner,memberId:'foreign'};
  if(kind==='session')f.bound.task={...f.bound.task,sessionId:'foreign'};
  if(kind==='task')f.bound.task={...f.bound.task,taskId:'foreign'};
  if(kind==='work')f.bound.reservation.workId='foreign';
  if(kind==='version')f.bound.reservation.version=2;
  if(kind==='source'){f.bound.snapshot.source.sha256='f'.repeat(64);f.bound.requestDigest=f.settings.sha256(f.bound.snapshot);}
  if(kind==='missing')delete f.rec.settingsSnapshots[p.id];
  if(kind==='pruned')p.data.settingsSnapshot.pruned=true;
  if(kind==='ambiguous')f.rec.pipelines.other=structuredClone(p);
  if(kind==='hash')p.data.settingsSnapshot.sha256='e'.repeat(64);
  if(kind==='human'){
   const copy=structuredClone(s);copy.execution.humanSource.contentSha256='f'.repeat(64);
   copy.execution.key=f.settings.sha256({ownerKey:copy.ownerKey,humanSource:copy.execution.humanSource});
   const {sha256,...body}=copy;copy.sha256=f.settings.sha256(body);f.setSnapshot(copy);
  }
  if(kind==='receipt')f.bound.receipt.request_sha256='f'.repeat(64);
  if(kind==='pipeline-task'){const copy=structuredClone(s);copy.task.pipelineId='other';const {sha256,...body}=copy;copy.sha256=f.settings.sha256(body);f.setSnapshot(copy);}
  if(kind==='legacy-missing')p.data.settingsSnapshot='LEGACY';
  await assert.rejects(f.run(),error=>typeof error.code==='string'&&error.code!=='CONTROLLED_BEFORE_MEDIA');
  assert.equal(f.stats().allocations,0);assert.equal(f.state.works.work.versions.length,1);
 });
});
test('original card scope stays bound across display await and the second reservation read',async t=>{
 for(const kind of ['record','snapshot-object','scope-global','control-method','control-registration','adapter-method','adapter-service','owner-method','owner','human','cancel','task','source','stop','replacement','reserve-drift','reserve-owner','reserve-human','reserve-cancel','reserve-task','reserve-source'])await t.test(kind,async t=>{
  const f=await cardScopeFixture(t,'reviseSubtitle');let fired=false;
  f.hook(async(stage,n)=>{
   if(fired||stage!==(kind.startsWith('reserve-')?'reserve':'observe'))return;fired=true;
   if(kind==='record')f.rec.pipelines[f.pipeline.id]={...f.pipeline};
   if(kind==='snapshot-object')f.rec.settingsSnapshots[f.pipeline.id]=structuredClone(f.rec.settingsSnapshots[f.pipeline.id]);
   if(kind==='scope-global')f.env.globalThis={};
   if(kind==='control-method')f.control.captureWork=()=>null;
   if(kind==='control-registration'){f.controls.delete(f.control);f.env.taskControlEpoch++;}
   if(kind==='adapter-method')f.adapter.repairWork=async()=>{};
   if(kind==='adapter-service')f.services.videoSettings={...f.adapter};
   if(kind==='owner-method')f.f.bindings.captureGenerationOwner=()=>f.f.captured;
   if(kind==='owner'||kind==='reserve-owner')f.f.active(false);
   if(kind==='human'||kind==='reserve-human')f.session.events[1].data.content[0].text='different human instruction';
   if(kind==='cancel'||kind==='reserve-cancel')f.f.signal.abort();
   if(kind==='task'||kind==='reserve-task')f.bound.task={...f.bound.task,taskId:'different-task'};
   if(kind==='source'||kind==='reserve-source')f.bound.snapshot.source.sha256='f'.repeat(64);
   if(kind==='stop')f.pipeline.data.stop={requestedAt:'2026-10-26'};
   if(kind==='replacement')f.activeRequest.replacements[0].text='mutated after admission';
   if(kind==='reserve-drift')f.pipeline.data.settingsSnapshot.sha256='e'.repeat(64);
  });
  await assert.rejects(f.run());assert.equal(fired,true);assert.equal(f.stats().allocations,0);
  assert.equal(f.state.works.work.versions.length,1);
 });
});
test('retired setup fields do not revoke the original card task across either await',async t=>{
 // Owner removed setup revocation; retain these exact old mutations as positive regressions.
 for(const kind of ['revoke','defaults-revision','reserve-revoke'])await t.test(kind,async t=>{
  const f=await cardScopeFixture(t,'reviseSubtitle'),snapshot=structuredClone(f.rec.settingsSnapshots[f.pipeline.id]);let fired=false;
  f.hook(async stage=>{
   if(fired||stage!==(kind==='reserve-revoke'?'reserve':'observe'))return;fired=true;
   if(kind==='defaults-revision')f.defaults.revocationRevision++;else f.defaults.enabled=false;
  });
  await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});assert.equal(fired,true);
  assert.equal(f.stats().allocations,1);assert.equal(f.state.works.work.versions.length,2);
  assert.deepEqual(f.rec.settingsSnapshots[f.pipeline.id],snapshot);
  const saved=f.state.works.work.versions[1];
  assert.equal(saved.snapshot.task.taskId,f.bound.task.taskId);
  assert.equal(saved.snapshot.source.sha256,f.bound.snapshot.source.sha256);
  assert.equal(saved.snapshot.subtitleDisplay.units[0].text,'您好，');
 });
});
test('verified legacy card scope retains null display policy and missing scope stays untrusted',async t=>{
 const f=await cardScopeFixture(t);f.setSnapshot(f.makeSnapshot(undefined));
 await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
 assert.equal(f.stats().displayReads,2);assert.equal(f.state.works.work.versions[1].snapshot.subtitleDisplay,undefined);
 await assert.rejects(f.f.bindings.readTaskDisplayInputs(f.f.input,f.f.captured,f.f.options),{code:'TASK_EXECUTION_UNTRUSTED'});
});
test('original card task scopes stay isolated when two different tasks overlap',async t=>{
 const first=await cardScopeFixture(t,'repair','first-task'),second=await cardScopeFixture(t,'reviseSubtitle','second-task');
 let release;const both=new Promise(resolve=>{release=resolve;});let entered=0;
 for(const f of [first,second]){let paused=false;f.hook(async stage=>{
  if(stage!=='observe'||paused)return;paused=true;
  assert.equal(f.settings.currentTaskSettings().task.taskId,f.bound.task.taskId);
  if(++entered===2)release();await both;
  assert.equal(f.settings.currentTaskSettings().task.taskId,f.bound.task.taskId);
 });}
 await Promise.all([assert.rejects(first.run(),{code:'CONTROLLED_BEFORE_MEDIA'}),assert.rejects(second.run(),{code:'CONTROLLED_BEFORE_MEDIA'})]);
 assert.equal(first.state.works.work.versions[1].snapshot.task.taskId,'first-task');
 assert.equal(second.state.works.work.versions[1].snapshot.task.taskId,'second-task');
 assert.equal(first.state.works.work.versions[1].snapshot.subtitleDisplay.units[0].text,'你好，');
 assert.equal(second.state.works.work.versions[1].snapshot.subtitleDisplay.units[0].text,'您好，');
 assert.equal(first.settings.currentTaskSettings(),null);assert.equal(second.settings.currentTaskSettings(),null);
});
test('original card failed and UNKNOWN operations cannot allocate again and exact reserve replay keeps the record',async t=>{
 for(const status of ['FAILED','UNKNOWN'])await t.test(status,async t=>{
  const f=await cardScopeFixture(t);await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
  f.state.works.work.versions[1].status=status;
  const before=JSON.stringify(f.state),reads=f.stats().displayReads;
  const replay=await f.reserve(f.reserveInput,undefined,f.f.signal.signal);
  assert.equal(replay.replayed,true);assert.equal(JSON.stringify(f.state),before);assert.equal(f.stats().displayReads,reads);
  await assert.rejects(f.run(),error=>error.code!=='CONTROLLED_BEFORE_MEDIA');
  assert.equal(f.stats().allocations,1);assert.equal(f.state.works.work.versions.length,2);
  assert.equal(f.state.works.work.versions[1].status,status);
 });
});
test('task-bound preview and direct reservations still require scope while task-free preview skips the reader',async t=>{
 const f=await cardScopeFixture(t),source=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const start=source.indexOf('    const previewProof = selected.draft.task ?'),end=source.indexOf('\n    if(selected.draft.task&&!readPreviewDisplay)',start);
 assert.ok(start>=0&&end>start);
 const code=source.slice(start,end)+';return previewProof;';
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const preview=new AsyncFunction('selected','readPreviewDisplay','id','previewId','source','content','signal','checkPreviewSource','clone','ingest',code);
 const invoke=task=>preview.call({bindings:f.f.bindings},{draft:{task,target:{kind:'subtitle'}}},f.f.bindings.readTaskDisplayInputs,
  {captured:f.f.captured},'preview',f.f.input.source,f.f.input.content,f.f.signal.signal,async()=>{},structuredClone,undefined);
 assert.equal(await invoke(undefined),null);assert.equal(f.stats().displayReads,0);
 await assert.rejects(invoke(f.bound.task),{code:'TASK_EXECUTION_UNTRUSTED'});
 const proof=await f.control.captureWork(f.bound).run(()=>invoke(f.bound.task),async()=>{});assert.ok(proof.subtitleDisplay);
 for(const kind of ['make','repair']){
  await assert.rejects(f.reserve({kind,task:f.bound.task,operationId:'unscoped-'+kind,title:'title',requestDigest:'a'.repeat(64),
   snapshot:{targets:[{kind:'subtitle'}],source:f.f.input.source,content:f.f.input.content}},undefined,f.f.signal.signal),{code:'TASK_EXECUTION_UNTRUSTED'});
 }
 assert.equal(f.state.works.work.versions.length,1);assert.equal(f.stats().allocations,0);
});
test('cover parameters become part of the frozen generation identity without changing legacy job identity',()=>{
 const legacy={topic:job.topic,prompt:job.prompt,locked_dialogue:null,output_dir:'out',presentation:job.presentation,references:[]};
 assert.deepEqual(preparationInputV7(job),legacy);
 const cover={title:'机器人巡检现场',subtitle:'逐段查看车间',frameSeconds:0};
 assert.deepEqual(preparationInputV7({...job,cover}),{...legacy,cover});
 for(const invalid of [null,{title:''},{frameSeconds:-1},{title:'x',arbitrary:true}])assert.throws(()=>preparationInputV7({...job,cover:invalid}));
});
test('the postprocess request uses frozen cover text and frame and never adds a placeholder',async()=>{
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    async prepareGenerationPostprocess('),end=code.indexOf('\n    async prepareGeneration(',start);
 const hash='a'.repeat(64),binding={workId:'work',version:'V1',taskId:'task',sessionId:'session',operationId:'op',reservationId:'reserve',jobPath:'job',jobSha256:hash};
 const authority={assertCurrent:async()=>{}},record={ownerKey:'owner',binding,jobDigest:'digest'};
 let frozen={...job,schema_version:'ark-human-video-job.v7',settings:{ratio:'9:16',generate_audio:false},cover:{title:'机器人巡检现场',subtitle:'逐段查看车间',frameSeconds:0}};
 const video={path:'final.mp4',sha256:hash};const delivery={...authority,assertFiles:async()=>{},record,receipt:{value:{video,qc:{duration_seconds:10}}}};
 let recovery;
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{sameIdentity,
  captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{getBoundExecution:async()=>({authority,status:'COMPLETED',record:{status:'PRODUCTION_FAILED',production:{tool:'host_generation_delivery'}},postprocessRecovery:recovery,task:{taskId:'task',sessionId:'session'},reservation:{workId:'work',operationId:'op',reservationId:'reserve'}})}:{captureDelivery:async()=>delivery}},
  controller:new AbortController(),outputPolicy:{workspace:'/fixture'},digest:value=>value===frozen?'digest':'owner',
  fail:code=>{throw Object.assign(Error(code),{code})},readPreparationFile:()=>({sha256:hash,value:frozen,sourcePath:'/fixture/job'}),resolve:(a,b)=>a+'/'+b,
  resolvePresentation:v=>v,generationPostprocessSpec,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),dirname:()=>'/fixture',
 });
 const get=coverFrame=>obj.prepareGenerationPostprocess('durable',{coverFrame,sessionId:'session',signal:new AbortController().signal});
 const result=await get();assert.equal(result.request.content.title,frozen.cover.title);assert.equal(result.request.content.subtitle,frozen.cover.subtitle);assert.equal(result.request.source.frameSeconds,0);
 const topic='大陈与助理苏菲：深夜加班到清晨，15秒电影感竖版短片';
 for(const cover of [null,undefined,{subtitle:'两个人的清晨从两杯咖啡开始',frameSeconds:8}]){
  frozen={...frozen,topic,cover};const before=JSON.stringify(frozen),missing=await get();
  assert.equal(missing.request.content.title,undefined,'the work topic is not a cover title');
  assert.equal(missing.request.targets.some(t=>t.kind==='editing'),true);
  assert.match(missing.request.selectionGoal,/短主标题/);
  assert.equal(missing.request.content.subtitle,cover?.subtitle);
  assert.equal(missing.request.source.frameSeconds,cover?.frameSeconds);
  assert.equal(JSON.stringify(frozen),before,'postprocessing does not rewrite or resubmit the frozen provider job');
 }
 frozen={...frozen,cover:{title:topic,subtitle:'两个人的清晨从两杯咖啡开始',frameSeconds:8}};
 const explicit=await get();assert.equal(explicit.request.content.title,topic);assert.equal(explicit.request.selectionGoal,undefined);
 frozen={...frozen,cover:{title:''}};await assert.rejects(get(),e=>e.code==='COVER_TITLE_REQUIRED');
 frozen={...frozen,cover:{title:'客户到了',subtitle:'大陈马上来'}};
 const saved=JSON.stringify(frozen),frame={sha256:hash,seconds:3.45};
 const picked=await get(frame);
 assert.equal(picked.request.source.frameSeconds,3.45);
 assert.equal(picked.request.selectionGoal,undefined);
 assert.equal(picked.request.content.title,'客户到了');
 assert.equal(picked.request.content.subtitle,'大陈马上来');
 assert.equal(JSON.stringify(frozen),saved);
 for(const presentation of [{},undefined]){
  frozen={...frozen,presentation};
  assert.equal((await get(frame)).request.source.frameSeconds,frame.seconds);
 }
 frozen={...frozen,presentation:{localCover:false}};
 await assert.rejects(get(frame),e=>e.code==='COVER_FRAME_UNAVAILABLE');
 frozen={...frozen,presentation:{localCover:true}};
 for(const invalid of [{...frame,sha256:'b'.repeat(64)},{...frame,seconds:10},{...frame,seconds:-1}]){
  await assert.rejects(get(invalid),e=>e.code==='COVER_FRAME_INVALID');
 }
 recovery={coverFrame:frame};
 assert.equal((await get()).request.source.frameSeconds,3.45);
 await assert.rejects(get({...frame,seconds:2}),e=>e.code==='GENERATION_POSTPROCESS_RECOVERY_CONSUMED');
 recovery=undefined;
 frozen={...frozen,cover:{title:'客户到了'}};
 await assert.rejects(get(frame),e=>e.code==='COVER_FRAME_UNAVAILABLE');
});


// The original App method is evaluated with controlled I/O, as above. This
// checks ordering/reuse, not FFmpeg output, an installed Host, or model receipt.
function selectionFrameAppFixture(){
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    prepareSelectionFrames(input, options) {'),end=code.indexOf('\n    prepareAsr(',start);
 assert.ok(start>=0&&end>start,'App frame producer must exist on the original bindings');
 const h='a'.repeat(64),task={sessionId:'session',taskId:'task'};
 const selected={source:{kind:'video',path:'/workspace/working.mp4',sha256:h},
  content:{title:'',subtitle:''},ingest:{workingSource:{kind:'video',path:'/workspace/working.mp4',sha256:h},
   clock:{id:'c'.repeat(64),durationSeconds:10,frameCount:250,frameRate:{numerator:25,denominator:1}}}};
 const selection={cwd:'/workspace',request:{task,operationId:'original'},selected,runtime:{ffmpeg:{path:'/runtime/ffmpeg',sha256:h}}};
 const frame={frameId:'f'.repeat(64),requestedSeconds:1,observedFrameIndex:25,observedSeconds:1,
  png:{path:'/workspace/media-output/old/frame.png',sha256:h,bytes:100,width:320,height:240}};
 const record={ownerKey:'owner',task,operationId:'original',currentAttemptId:'attempt',selection,cancelled:false,render:null,
  attempts:[{attemptId:'attempt',status:'FAILED',errorCode:'ASR_FAILED',result:{status:'FAILED'},
   frameEvidence:{clockId:'c'.repeat(64),coverRequirements:{title:true,subtitle:true,frame:true},frames:[frame]}}]};
 let effects=0,pins=0,checks=0;
 const before=structuredClone(record),signal=new AbortController().signal,mediaBudgets=new Map();
 const deny=()=>{effects++;throw Error('effect must not run');};
 const bindings={asrPreparation:async input=>{assert.equal(input.action,'read');return structuredClone(record);}};
 const scope={task,operationId:'original',attemptId:'attempt',selection,captured:{accountOwner:{},assertCurrent(){}},caller:undefined,signal,
  check:async()=>{checks++;},checkRead:()=>{},checked:async value=>await value};
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{sameIdentity,
  asrOperation:(input,options,execute)=>{assert.equal(options.mediaOnly,true);return execute(scope);},
  bindings,structuredClone,digest:value=>JSON.stringify(value),hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  pinAnalysisFile:async ref=>{pins++;return {...ref,bytes:100};},
  fail:code=>{throw Object.assign(Error(code),{code});},
  mediaBudgets,allDiskPlans:()=>[],estimateMediaImport:deny,checkMediaDisk:deny,recheckMediaDisk:deny,
  mkdir:deny,writeFile:deny,hostRuns:deny,runVideoSettingsProcess:deny,join:(...parts)=>parts.join('/'),
  runtime:selection.runtime,constants:{},Buffer,Set,Map,
 });
 const run=timestamps=>obj.prepareSelectionFrames({task,operationId:'original',attemptId:'attempt',selection,timestamps},
  {captured:scope.captured,signal,assertCurrent:scope.check});
 return {run,record,before,effects:()=>effects,pins:()=>pins,checks:()=>checks};
}
test('App selection frames reuse pinned original frame without new process, output or ASR writes',async()=>{
 const f=selectionFrameAppFixture(),value=await f.run([1]);
 assert.equal(value.frames.length,1);assert.equal(value.frames[0].frameId,'f'.repeat(64));
 assert.ok(f.pins()>0);assert.equal(f.effects(),0);assert.deepEqual(f.record,f.before);
});
test('App selection frames reject invalid requests and changed attempt before disk or process effects',async t=>{
 for(const kind of ['empty','duplicate','order','range','limit','attempt','cancelled','render'])await t.test(kind,async()=>{
  const f=selectionFrameAppFixture();let times=[1];
  if(kind==='empty')times=[];if(kind==='duplicate')times=[1,1];if(kind==='order')times=[2,1];if(kind==='range')times=[10];if(kind==='limit')times=[0,1,2,3,4,5,6];
  if(kind==='attempt')f.record.currentAttemptId='other';if(kind==='cancelled')f.record.cancelled=true;
  if(kind==='render')f.record.render={workId:'existing',version:1,reservationId:'original'};
  await assert.rejects(f.run(times));assert.equal(f.effects(),0);
 });
});

// The App binding and the existing human-source reader run with controlled
// session observations. These are not live Host/session persistence proofs.
function displayHumanFixture(){
 const app=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=app.indexOf('    async readDisplayHumanSource('),end=app.indexOf('\n    async readSourceConversation(',start);
 assert.ok(start>=0&&end>start,'original App display human binding exists');
 const original=readFileSync(new URL('../../app/input/packages/dsh-ark-generation/lib/tools.js',import.meta.url),'utf8');
 const from=original.indexOf('const DIRECT_HUMAN_SOURCE_KEYS ='),to=original.indexOf('\nexport function readArkTaskIntent(',from);
 assert.ok(from>=0&&to>from&&original.slice(from,to).includes('export function readArkTaskSource'));
 const h='a'.repeat(64),expected={sessionId:'session',cwd:'/workspace',humanMessageId:'human',contentSha256:h};
 const header={id:'session',cwd:'/workspace',accountOwner:{memberId:'member',platformOrigin:'https://fixture.invalid'}};
 const message={type:'user/message',seq:2,time:1000,data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text:'保留原字幕的问号'}]}};
 const events=[{type:'turn/start',seq:1,data:{turn:1}},message];
 let disposed=0,closedAuthority=0,reads=0,checks=0,hook=()=>{},member=true;
 const observation={header,events,[Symbol.dispose](){disposed++;}};
 const registry={archivedSessionIds:[],list:()=>[{id:'workspace',path:'/workspace',sessionIds:['session']}]};
 const query={async observeSession(id,options){reads++;assert.equal(id,'session');assert.equal(options.projectionMode,'none');hook('observe');return observation;}};
 const goals={get:()=>null},captured={accountOwner:{...header.accountOwner},assertCurrent(){if(!member)throw Error('member changed');}};
 const currentBindings={captureOwner:()=>captured};
 const services={sessionQuery:query,workspaceRegistry:registry,goals,videoSettingsBindings:currentBindings};
 const controller=new AbortController(),signal=new AbortController();
 const scope={AsyncLocalStorage,generationScope,isOriginalTaskContinuation,readScheduledTaskSource,taskQuestionAnswers,taskQuestionText,sameIdentity,ctx:{get:n=>services[n]},closed:false,sourceRegistration:0,controller,structuredClone,Symbol,
  absolute:p=>typeof p==='string'&&p.startsWith('/'),hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  serviceIdentity:v=>v,ownerMatches:(a,b)=>JSON.stringify(a)===JSON.stringify(b),digest:v=>JSON.stringify(v),
  fail:code=>{throw Object.assign(Error(code),{code});},
  createArkSessionAuthority:()=>({checkCurrent(){captured.assertCurrent();},currentGoal:()=>goals.get(),close(){closedAuthority++;}}),
  isRecord:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),canonicalDigest:()=>h,
  ArkBridgeError:class extends Error {constructor(code,message){super(message);this.code=code;}}
 };
 const context=vm.createContext(scope);
 vm.runInContext(original.slice(from,to).replace('export function withRunReportRegeneration','function withRunReportRegeneration').replace('export function readArkTaskSource','function readArkTaskSource')+'\nthis.readArkTaskSource=readArkTaskSource;',context);
 const obj=vm.runInContext('({'+app.slice(start,end)+'})',context);
 const run=(extra={})=>obj.readDisplayHumanSource(expected,captured,{signal:signal.signal,async assertCurrent(){checks++;hook('assert');},...extra});
 return {run,expected,header,message,events,registry,query,goals,currentBindings,services,observation,scope,signal,controller,
  hook:v=>{hook=v;},member:v=>{member=v;},stats:()=>({disposed,closedAuthority,reads,checks})};
}

test('generation followup derives both Douyin covers only from the current bound human and leaves the frozen job unchanged',async t=>{
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    async prepareGenerationPostprocess('),end=code.indexOf('\n    async prepareGeneration(',start);
 for(const kind of ['both','forged-human','other-text','other-workspace','changed-human','existing-claim'])await t.test(kind,async()=>{
  const f=displayHumanFixture();f.message.data.content[0].text='制作字幕和抖音横竖封面';
  if(kind==='other-text')f.message.data.content[0].text='不要制作字幕和抖音横竖封面';
  if(kind==='forged-human')f.message.data.source={kind:'assistant'};
  if(kind==='changed-human')f.hook(stage=>{if(stage==='assert')f.message.data.id='later';});
  const humanSource={...f.expected};if(kind==='other-workspace')humanSource.cwd='/other';
  const h='a'.repeat(64),binding={workId:'work',version:'V1',taskId:'task',sessionId:'session',operationId:'generate',reservationId:'reserve',jobPath:'job',jobSha256:h};
  const frozen={...job,schema_version:'ark-human-video-job.v7',settings:{ratio:'9:16',generate_audio:true},locked_dialogue:{path:'dialogue',sha256:h},presentation:{localSubtitles:false,localCover:false}};
  const original=structuredClone(frozen),authority={assertCurrent:async()=>{}},delivery={...authority,assertFiles:async()=>{},record:{ownerKey:'owner',binding,jobDigest:JSON.stringify(frozen)},receipt:{value:{video:{path:'source.mp4',sha256:h},qc:{duration_seconds:5}}}};
  const bound={authority,task:{taskId:'task',sessionId:'session'},reservation:{workId:'work',operationId:'generate',reservationId:'reserve'},preparationBinding:{cwd:'/workspace'},
   ...(kind==='existing-claim'?{postprocessRecovery:{humanSource:{...humanSource,humanMessageId:'previous'},state:'RUNNING'}}:{})};
  let humanReads=0;
  const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{sameIdentity,generationDialogues:new Map(),
   captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{getBoundExecution:async()=>bound}:{captureDelivery:async()=>delivery}},
   bindings:{readDisplayHumanSource:async(expected,_captured,options)=>{humanReads++;assert.deepEqual(JSON.parse(JSON.stringify(expected)),f.expected);await options.assertCurrent();return f.run();}},
   controller:new AbortController(),outputPolicy:{workspace:'/workspace'},structuredClone,digest:v=>JSON.stringify(v)==='{}'?'owner':JSON.stringify(v),
   fail:code=>{throw Object.assign(Error(code),{code});},readPreparationFile:(_root,path)=>({sha256:h,sourcePath:'/workspace/job',value:path==='job'?frozen:{lines:[{start_ms:0,end_ms:5000,expected_text:'已锁定的原对白'}]}}),
   resolve:(a,b)=>a+'/'+b,dirname:()=>'/workspace',resolvePresentation:v=>v,generationPostprocessSpec,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),
  });
  const run=()=>obj.prepareGenerationPostprocess('durable',{sessionId:'session',signal:new AbortController().signal,humanSource});
  if(kind==='both'){
   const p=await run();assert.deepEqual(JSON.parse(JSON.stringify(p.request.targets.filter(t=>t.kind==='cover'))),[{kind:'cover',platform:'douyin',orientation:'horizontal'},{kind:'cover',platform:'douyin',orientation:'vertical'}]);
   assert.equal(p.subtitle,'REQUESTED');assert.equal(p.subtitleSource,'AUTHORED_TIMING_NOT_ASR');assert.equal(p.request.content.subtitleCues[0].text,'已锁定的原对白');
   assert.deepEqual(JSON.parse(JSON.stringify(p.request.lockedDialogue)),{path:'/workspace/job',sha256:h});
   assert.deepEqual(JSON.parse(JSON.stringify(p.humanSource)),humanSource);assert.ok(p.request.selectionGoal);assert.equal(humanReads,1);
  }else await assert.rejects(run());
  assert.deepEqual(frozen,original);
 });
});
test('display human source accepts stable native Cordis methods and rejects underlying replacement',async()=>{
 const {createRequire}=await import('node:module'),requireCore=createRequire(new URL('../../packages/core/tools/lib/index.js',import.meta.url));
 const {Context,Service,symbols}=await import(new URL('../../vendor/cordis/src/index.ts',import.meta.url).href);
 const f=displayHumanFixture(),ctx=new Context();
 class Query extends Service{constructor(){super(ctx,'sessionQuery');}observeSession(...args){return f.query.observeSession(...args);}}
 const implementation=new Query();
 f.scope.ctx={get:name=>name==='sessionQuery'?ctx.get(name):f.services[name]};f.scope.serviceIdentity=v=>v?.[symbols.original]??v;
 assert.notEqual(ctx.get('sessionQuery').observeSession,ctx.get('sessionQuery').observeSession);
 assert.equal((await f.run()).humanMessageId,'human');
 f.hook(stage=>{if(stage==='assert')implementation.observeSession=async()=>f.observation;});
 await assert.rejects(f.run(),{code:'SOURCE_SERVICE_CHANGED'});
});
test('frozen task display reads its exact original human after later messages without treating them as new source',async t=>{
 for(const mode of ['valid','ordinary-current','foreign-snapshot','inherited','duplicate','assistant'])await t.test(mode,async()=>{
  const f=displayHumanFixture(),snapshot={sha256:'b'.repeat(64),execution:{humanSource:{sessionId:'session',humanMessageId:'human',contentSha256:'a'.repeat(64)}}};
  f.events.push({type:'turn/start',seq:3,data:{turn:2}},{type:'user/message',seq:4,time:2000,data:{id:'later',role:'user',source:{kind:'user'},content:[{type:'text',text:'continue the original postprocess only'}]}});
  f.observation.inheritedEventCount=mode==='inherited'?3:0;
  if(mode==='duplicate')f.events.push({...structuredClone(f.message),seq:5});
  if(mode==='assistant')f.message.data.source={kind:'assistant'};
  f.scope.globalThis={[Symbol.for('huizuo.task-settings.scope.v1')]:{schema:'huizuo-task-settings.v1',current:()=>mode==='foreign-snapshot'?{...snapshot}:snapshot}};
  f.scope.taskExecutionFor=(value,options)=>{assert.equal(value,snapshot);assert.equal(options.expectedSha256,snapshot.sha256);return {mode:'ONE_SENTENCE'};};
  const run=()=>f.run(mode==='ordinary-current'?{}:{frozenTaskSnapshot:snapshot});
  if(mode==='valid')assert.equal((await run()).humanMessageId,'human');else await assert.rejects(run());
 });
});
test('display human source uses original direct human and continuation requirements without model authority',async t=>{
 for(const kind of ['direct','continue','redo','material-injection'])await t.test(kind,async()=>{
  const f=displayHumanFixture();
  if(kind==='continue'||kind==='redo')f.events.push({type:'user/message',seq:3,time:2000,data:{id:'next',role:'user',source:{kind:'user'},content:[{type:'text',text:kind==='continue'?'继续':'重做'}]}});
  if(kind==='redo')f.expected.humanMessageId='next';
  if(kind==='material-injection')f.events.push({type:'user/message',seq:4,time:3000,data:{id:'injected',role:'user',source:{kind:'tool'},content:[{type:'text',text:'给字幕保留标点'}]}});
  const value=await f.run();assert.equal(value.humanMessageId,f.expected.humanMessageId);assert.equal(value.sessionId,'session');
  assert.equal(kind==='redo'?value.requirements.text:value.rawText,'保留原字幕的问号');
  value.rawText='changed';assert.equal(f.message.data.content[0].text,'保留原字幕的问号');
  assert.equal(f.stats().reads,1);assert.equal(f.stats().disposed,1);assert.equal(f.stats().closedAuthority,1);
 });
});
test('display human source rejects missing or mismatched human and unowned session',async t=>{
 for(const kind of ['no-human','model-source','message-id','hash','session','cwd','owner','child','parent','depth','archived','ambiguous-workspace','missing-archive'])await t.test(kind,async()=>{
  const f=displayHumanFixture();
  if(kind==='no-human')f.events.pop();if(kind==='model-source')f.message.data.source={kind:'assistant'};
  if(kind==='message-id')f.expected.humanMessageId='other';if(kind==='hash')f.expected.contentSha256='b'.repeat(64);
  if(kind==='session')f.header.id='other';if(kind==='cwd')f.header.cwd='/elsewhere';if(kind==='owner')f.header.accountOwner.memberId='other';
  if(kind==='child')f.header.origin='subagent';if(kind==='parent')f.header.parentSession='parent';if(kind==='depth')f.header.delegationDepth=1;
  if(kind==='archived')f.registry.archivedSessionIds.push('session');
  if(kind==='ambiguous-workspace'){const original=f.registry.list();f.registry.list=()=>[...original,...original];}
  if(kind==='missing-archive')delete f.registry.archivedSessionIds;
  await assert.rejects(f.run());assert.equal(f.stats().disposed,1);
 });
});
test('display human source rejects service method owner and observation drift across await',async t=>{
 for(const kind of ['query-method','registry-method','goal-method','capture-method','service','epoch','closed','account','abort','controller','header-object','late-human','late-requirements'])await t.test(kind,async()=>{
  const f=displayHumanFixture();let fired=false;
  f.hook(stage=>{if(stage!=='assert'||fired)return;fired=true;
   if(kind==='query-method')f.query.observeSession=async()=>f.observation;
   if(kind==='registry-method')f.registry.list=()=>[];if(kind==='goal-method')f.goals.get=()=>({});
   if(kind==='capture-method')f.currentBindings.captureOwner=()=>({});
   if(kind==='service')f.services.sessionQuery={...f.query};if(kind==='epoch')f.scope.sourceRegistration++;
   if(kind==='closed')f.scope.closed=true;if(kind==='account')f.member(false);
   if(kind==='abort')f.signal.abort();if(kind==='controller')f.controller.abort();
   if(kind==='header-object')f.observation.header={...f.header};
   if(kind==='late-human')f.message.data.content[0].text='改为别的要求';
   if(kind==='late-requirements')f.events.push({type:'user/message',seq:4,time:4000,data:{id:'other',role:'user',source:{kind:'user'},content:[{type:'text',text:'重做'}]}});
  });
  await assert.rejects(f.run());assert.equal(f.stats().disposed,1);
 });
});

test('display human source pins both owner capture routes even when the preferred route was absent',async()=>{
 const f=displayHumanFixture();let fired=false;f.hook(stage=>{if(stage==='assert'&&!fired){fired=true;f.currentBindings.captureGenerationOwner=()=>({});}});
 await assert.rejects(f.run());assert.equal(f.stats().disposed,1);
});

async function displayTaskFixture(){
 const {captureTaskExecution,buildTaskSettingsSnapshot,taskExecutionFor,canonicalJson}=await import('../../app/agent-host/lib/task-settings.mjs');
 const {createHash}=await import('node:crypto');
 const digest=value=>createHash('sha256').update(canonicalJson(value)).digest('hex');
 const accountOwner={memberId:'member',platformOrigin:'https://fixture.invalid'},captured={accountOwner,assertCurrent(){}};
 const session={id:'session',header:{id:'session',cwd:'/workspace',accountOwner},events:[{type:'turn/start',seq:1,data:{turn:1}},
  {type:'user/message',seq:2,time:1000,data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text:'保留主标题问号'}]}}]};
 const defaults={revision:'a'.repeat(64),revocationRevision:0,enabled:true,publication:{platforms:[],visibility:[]}};
 const execution=captureTaskExecution({agent:{session}},{ownerKey:digest(accountOwner),settings:defaults,
  sessionAuthority:{captureMember:()=>({accountOwner,assertCurrent(){}}),checkCurrent(){}}});
 const make=(exec,taskId='task',capturedBy='produce_video')=>buildTaskSettingsSnapshot({task:{sessionId:'session',taskId,pipelineId:'produce:original'},capturedBy,ownerKey:digest(accountOwner),execution:exec,
  read:{defaultsRevision:'r1',styles:{},fonts:[],taskBaseline:{status:'creation',revision:'r1'}}});
 let snapshot=make(execution),reads=0,hook=()=>{},active=true;
 const scope={schema:'huizuo-task-settings.v1',current:()=>snapshot};
 const bindings={async readDisplayHumanSource(expected,owner,options){reads++;assert.equal(owner,captured);assert.equal(options.frozenTaskSnapshot,snapshot);hook();await options.assertCurrent();return {...expected,rawText:'保留主标题问号'};}};
 const env={sameIdentity,taskExecutionFor,globalThis:{[Symbol.for('huizuo.task-settings.scope.v1')]:scope},ctx:{get:()=>undefined},Symbol,structuredClone,digest,
  subject:()=>({session,check(){if(!active)throw Error('session disposed');}}),bindings,closed:false,controller:new AbortController(),
  fail:code=>{throw Object.assign(Error(code),{code});}};
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    async readTaskDisplayHuman('),end=code.indexOf('\n    async readDisplayHumanSource(',start);
 assert.ok(start>=0&&end>start,'App binds display human to original task scope');
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',env);
 const task={sessionId:'session',taskId:'task'};const options={async assertCurrent(){},signal:new AbortController().signal};
 return {run:()=>obj.readTaskDisplayHuman(task,captured,options),task,session,scope,env,bindings,execution,make,digest,
  get snapshot(){return snapshot;},set snapshot(value){snapshot=value;},hook:fn=>{hook=fn;},active:v=>{active=v;},reads:()=>reads};
}
test('current human scope can correct an earlier work in the same owned conversation',async()=>{
 const f=await displayTaskFixture();f.task.taskId='earlier-work';
 const before=JSON.stringify(f.snapshot),result=await f.run();assert.equal(result.human.humanMessageId,'human');
 assert.equal(JSON.stringify(f.snapshot),before);assert.equal(f.reads(),1);
});
test('task display source consumes the original verified pipeline execution and leaves legacy snapshots unchanged',async()=>{
 const f=await displayTaskFixture(),before=JSON.stringify(f.snapshot),result=await f.run();
 assert.equal(result.human.humanMessageId,'human');assert.equal(result.human.contentSha256,f.snapshot.execution.humanSource.contentSha256);
 assert.equal(result.human.cwd,'/workspace');assert.equal(result.taskSnapshotSha256,f.snapshot.sha256);result.check();
 assert.equal(JSON.stringify(f.snapshot),before);assert.equal(f.reads(),1);
 f.snapshot=f.make(undefined);const legacy=JSON.stringify(f.snapshot);assert.equal(await f.run(),null);assert.equal(JSON.stringify(f.snapshot),legacy);assert.equal(f.reads(),1);
});
test('display human reading accepts original task allocation forms without rewriting the creation snapshot',async t=>{
 for(const capturedBy of ['seedance_generate','produce_video','unrelated'])for(const taskId of [null,'session','another-task'])await t.test(capturedBy+':'+taskId,async()=>{
  const f=await displayTaskFixture();f.snapshot=f.make(f.execution,taskId,capturedBy);
  const before=JSON.stringify(f.snapshot),proof=await f.run();assert.equal(proof.human.humanMessageId,'human');assert.equal(JSON.stringify(f.snapshot),before);
  const bound=Object.freeze({...f.task});f.scope.task=()=>bound;assert.equal((await f.run()).human.humanMessageId,'human');
  f.hook(()=>{f.scope.task=()=>({...bound,taskId:'changed-during-read'});});await assert.rejects(f.run(),{code:'TASK_SETTINGS_DRIFT'});
 });
});
test('display human keeps the actual Host scope authority live through an original generation placeholder',async t=>{
 const {taskSettingsAccessor}=await import('../../app/agent-host/lib/task-settings.mjs');
 const accessor=taskSettingsAccessor(),key=Symbol.for('huizuo.task-settings.scope.v1');
 for(const mode of ['bound','no-bridge','different-task','revoked'])await t.test(mode,async()=>{
  const f=await displayTaskFixture();f.snapshot=f.make(f.execution,'session','seedance_generate');f.env.globalThis[key]=accessor;
  let active=true,checks=0;const task=Object.freeze({...f.task,...(mode==='different-task'?{taskId:'current-task'}:{})});
  const authority={task,check(){checks++;if(!active)throw Object.assign(Error('revoked'),{code:'TASK_EXECUTION_UNTRUSTED'});},async assertCurrent(){this.check();}};
  if(mode==='revoked')f.hook(()=>{active=false;});
  const before=JSON.stringify(f.snapshot),run=()=>accessor.run(f.snapshot,()=>f.run(),mode==='no-bridge'?undefined:authority);
  if(mode==='revoked')await assert.rejects(run,{code:'TASK_EXECUTION_UNTRUSTED'});
  else {const proof=await run();assert.equal(proof.human.humanMessageId,'human');if(mode!=='no-bridge')assert.ok(checks>0);}
  assert.equal(JSON.stringify(f.snapshot),before,'frozen creation snapshot stays byte-identical');
 });
});

test('task display source refuses mismatched or changed original scope before or across human read',async t=>{
 for(const kind of ['missing','foreign-session','owner','corrupt','scope-replaced','current-method','snapshot-replaced','reader-method','session','closed','mutated-header'])await t.test(kind,async()=>{
  const f=await displayTaskFixture();
  if(kind==='missing')f.snapshot=null;if(kind==='foreign-session')f.task.sessionId='other';
  if(kind==='owner'||kind==='corrupt'){const copy=structuredClone(f.snapshot);if(kind==='owner')copy.ownerKey='f'.repeat(64);else copy.execution.humanSource.humanMessageId='other';f.snapshot=copy;}
  f.hook(()=>{
   if(kind==='scope-replaced')f.env.globalThis[Symbol.for('huizuo.task-settings.scope.v1')]={...f.scope};
   if(kind==='current-method')f.scope.current=()=>f.snapshot;
   if(kind==='snapshot-replaced')f.snapshot=structuredClone(f.snapshot);
   if(kind==='reader-method')f.bindings.readDisplayHumanSource=async()=>({});
   if(kind==='session')f.active(false);if(kind==='closed')f.env.closed=true;if(kind==='mutated-header')f.session.header.cwd='/other';
  });
  await assert.rejects(f.run());
 });
});

test('task display fallback pins the selected service even when an unrelated global is present',async()=>{
 const f=await displayTaskFixture(),key=Symbol.for('huizuo.task-settings.scope.v1');
 f.env.globalThis[key]={schema:'unrelated'};let service=f.scope;f.env.ctx.get=()=>service;
 f.hook(()=>{service={...f.scope};});await assert.rejects(f.run());
});


async function displayInputsFixture(){
 const fs=await import('node:fs/promises'),{constants}=await import('node:fs'),{join}=await import('node:path'),{tmpdir}=await import('node:os'),{createHash}=await import('node:crypto');
 const directory=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'t5-display-input-')));
 const hash=value=>createHash('sha256').update(value).digest('hex'),digest=value=>hash(JSON.stringify(value));
 const sourcePath=join(directory,'source.mp4'),wavPath=join(directory,'source.wav'),transcriptPath=join(directory,'transcript.json');
 const wav=Buffer.alloc(32044);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(32000,40);
 await fs.writeFile(sourcePath,'controlled source bytes');await fs.writeFile(wavPath,wav);
 const document={schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',source:{sha256:hash(wav),samples:16000},words:[{word:'你好，',start:0,end:0.5},{word:'世界！',start:0.5,end:1}]};
 await fs.writeFile(transcriptPath,JSON.stringify(document));
 const ref=async path=>({path,sha256:hash(await fs.readFile(path))});
 const input={task:{sessionId:'session',taskId:'task'},operationId:'original-op',source:{kind:'video',...await ref(sourcePath)},content:{transcripts:[await ref(transcriptPath)],wav:await ref(wavPath)}};
 const signal=new AbortController(),controller=new AbortController();let active=true,human='原始用户要求',reads=0,legacy=false,hook=()=>{};
 const captured={accountOwner:{memberId:'member',platformOrigin:'https://fixture.invalid'},assertCurrent(){assert.ok(active,'owner current');}};
 const bindings={async readTaskDisplayHuman(task,owner,options){assert.equal(owner,captured);reads++;await options.assertCurrent();if(legacy)return null;return {human:{rawText:human,requirements:[],humanMessageId:'original',contentSha256:hash(human)},taskSnapshotSha256:'a'.repeat(64),check(){assert.ok(active);}};},
  assertContentReadPath(path){assert.ok(path.startsWith(directory+'/'),'original path policy');}};
 const options={signal:signal.signal,async assertCurrent(){await hook();}};
 const app=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const first=app.indexOf('  async function pinAnalysisFile('),last=app.indexOf('\n  async function analyseAsr(',first);
 assert.ok(first>=0&&last>first);
 const start=app.indexOf('    async readTaskDisplayInputs('),end=app.indexOf('\n    async readTaskDisplayHuman(',start);
 const env={sameIdentity,...fs,constants,createHash,Buffer,TextDecoder,structuredClone,Set,Number,JSON,Array,digest,simplifiedDisplayText,simplifiedDisplayTexts,hash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),
  absolute:p=>typeof p==='string'&&p.startsWith('/')&&!p.includes('\0'),fail:code=>{throw Object.assign(Error(code),{code});},bindings,closed:false,controller};
 const api=start<0?null:vm.runInNewContext('(()=>{'+app.slice(first,last)+';return ({'+app.slice(start,end)+'});})()',env);
 return {input,document,fs,paths:{sourcePath,wavPath,transcriptPath},wav,ref,hash,bindings,env,signal,options,captured,api,
  run:()=>{assert.ok(api,'App original binding reads actual display inputs');return api.readTaskDisplayInputs(input,captured,options);},
  active:v=>active=v,human:v=>human=v,legacy:v=>legacy=v,hook:fn=>hook=fn,reads:()=>reads,cleanup:()=>fs.rm(directory,{recursive:true,force:true})};
}
test('display input reads only the verified Host ingest source inside a protected cache',async t=>{
 for(const mode of ['valid','historical-producer','unbound','different-source','invalid-ingest','method-drift','revoked','changed-bytes'])await t.test(mode,async()=>{
  const f=await displayInputsFixture();try{
   f.input.content={subtitleCues:[{start:0,end:1,text:'原对白。'}]};
   const ingest={workingSource:{...f.input.source},originalSource:{...f.input.source,path:'/original/source.mp4'},clock:{durationSeconds:1}};
   f.input.ingest=ingest;let verifies=0,active=true;
   if(mode==='historical-producer')f.options.historicalProducer={rendererIdentity:{files:[{path:'render_editing.py',sha256:'a'.repeat(64),bytes:123}]},runtime:{ffmpeg:{path:'/bound/ffmpeg',sha256:'b'.repeat(64)}}};
   f.bindings.assertContentReadPath=()=>{throw Error('EMPLOYEE_FILE_PROTECTED');};
   f.bindings.verifyIngest=async(value,options)=>{assert.deepEqual(JSON.parse(JSON.stringify(value)),ingest);assert.ok(active);verifies++;if(mode==='historical-producer')assert.deepEqual(JSON.parse(JSON.stringify(options.historicalProducer??null)),f.options.historicalProducer);await options.assertCurrent();if(mode==='invalid-ingest')throw Error('invalid cache receipt');};
   if(mode==='unbound')delete f.input.ingest;
   if(mode==='different-source')f.input.source={...f.input.source,sha256:'f'.repeat(64)};
   if(['unbound','different-source','invalid-ingest'].includes(mode)){await assert.rejects(f.run());return;}
   const proof=await f.run();assert.ok(verifies>0);assert.equal(proof.units[0].text,'原对白。');
   if(mode==='method-drift')f.bindings.verifyIngest=async()=>{};
   if(mode==='revoked')active=false;
   if(mode==='changed-bytes')await f.fs.appendFile(f.paths.sourcePath,'changed');
   if(['valid','historical-producer'].includes(mode)){const before=verifies;await proof.assertCurrent();assert.ok(verifies>before);}
   else await assert.rejects(proof.assertCurrent());
  }finally{await f.cleanup();}
 });
});
test('display source streaming keeps live cancellation without full authority reads per chunk',async t=>{
 let baseline;
 for(const bytes of [65536,1048576])await t.test(String(bytes),async()=>{
  const f=await displayInputsFixture();try{
   f.input.content={subtitleCues:[{start:0,end:1,text:'原对白。'}]};
   await f.fs.writeFile(f.paths.sourcePath,Buffer.alloc(bytes,7));f.input.source={kind:'video',...await f.ref(f.paths.sourcePath)};
   let fullChecks=0;f.hook(()=>{fullChecks++;});await f.run();
   if(baseline===undefined)baseline=fullChecks;else assert.equal(fullChecks,baseline,'full authority checks stay at file boundaries');
  }finally{await f.cleanup();}
 });
 await t.test('cancel during streamed bytes',async()=>{
  const f=await displayInputsFixture();try{
   f.input.content={subtitleCues:[{start:0,end:1,text:'原对白。'}]};
   await f.fs.writeFile(f.paths.sourcePath,Buffer.alloc(2097152,7));f.input.source={kind:'video',...await f.ref(f.paths.sourcePath)};
   const originalOpen=f.env.open;let chunks=0;
   f.env.open=async(...args)=>{const handle=await originalOpen(...args);if(args[0]===f.paths.sourcePath){const stream=handle.createReadStream.bind(handle);handle.createReadStream=function(options){return(async function*(){for await(const chunk of stream(options)){if(++chunks===2)f.signal.abort();yield chunk;}})();};}return handle;};
   await assert.rejects(f.run(),error=>error.name==='AbortError');assert.equal(chunks,2);
  }finally{await f.cleanup();}
 });
});
test('display proof validation stays bounded for multi-megabyte source reads',async t=>{
 let baseline;
 for(const bytes of [1048576,8388608,67108864]){
  const f=await displayInputsFixture();try{
   await f.fs.writeFile(f.paths.sourcePath,Buffer.alloc(bytes,7));f.input.source={kind:'video',...await f.ref(f.paths.sourcePath)};
   let proofChecks=0;const originalDigest=f.env.digest;
   f.env.digest=value=>{if(value?.documents&&value?.units)proofChecks++;return originalDigest(value);};
   const proof=await f.run();assert.equal(proof.source.sha256,f.input.source.sha256);
   t.diagnostic(JSON.stringify({sourceBytes:bytes,fullProofDigests:proofChecks}));
   if(baseline===undefined)baseline=proofChecks;
   else assert.equal(proofChecks,baseline,`full proof digests stay at file boundaries: ${baseline} -> ${proofChecks}`);
  }finally{await f.cleanup();}
 }
});
test('actual Engine forwards cancellation to reserve and queries an existing operation before new media work',async t=>{
 await t.test('caller signal crosses actual render reservation call',async t=>{
  const f=await cardScopeFixture(t);await assert.rejects(f.run(),{code:'CONTROLLED_BEFORE_MEDIA'});
  assert.ok(f.reserveSignal instanceof AbortSignal);assert.equal(f.reserveSignal.aborted,false);f.f.signal.abort();assert.equal(f.reserveSignal.aborted,true);
 });
 await t.test('original lookup reaches recovery without a new reserve or media allocation',async t=>{
  const f=await cardScopeFixture(t);let lookup=0,recovered=0;
  const original={workId:'work',version:2,operationId:f.request.operationId,reservationId:'persisted-reservation',replayed:true};
  f.engine.bindings.lookupExecution=async input=>{lookup++;assert.equal(input.operationId,f.request.operationId);return {reservation:original,requestDigest:'a'.repeat(64),snapshot:{task:f.bound.task},assertCurrent:async()=>{}};};
  f.engine.recoverPublication=async(request,reservation)=>{recovered++;assert.equal(request.operationId,f.request.operationId);assert.equal(reservation,original);throw Object.assign(Error('CONTROLLED_ORIGINAL_RECOVERY'),{code:'CONTROLLED_ORIGINAL_RECOVERY'});};
  await assert.rejects(f.run(),{code:'CONTROLLED_ORIGINAL_RECOVERY'});assert.equal(lookup,1);assert.equal(recovered,1);assert.equal(f.reserveInput,undefined);assert.equal(f.stats().allocations,0);
 });
 await t.test('cancellation after the reservation returns does not allocate media work',async t=>{
  const f=await cardScopeFixture(t),original=f.engine.bindings.reserveExecution;
  f.engine.bindings.reserveExecution=async(...args)=>{const value=await original(...args);f.f.signal.abort();return value;};
  await assert.rejects(f.run(),error=>error.name==='AbortError');assert.equal(f.stats().allocations,0);
  assert.equal(Object.keys(f.state.operations).length,1);const version=f.state.works.work.versions.at(-1);
  assert.equal(version.operationId,f.request.operationId);assert.equal(version.status,'RESERVED');
 });
});
test('work repair recovery only queries its original operation and cannot reserve missing work',async t=>{
 for(const existing of [false,true])await t.test(existing?'existing original operation':'missing original operation',async t=>{
  const f=await cardScopeFixture(t);f.request.recoveryOnly=true;let looked=0,recovered=0;
  f.engine.bindings.lookupExecution=async input=>{looked++;assert.equal(input.operationId,f.request.operationId);return existing?{
   reservation:{workId:'work',version:2,operationId:f.request.operationId,reservationId:'original',replayed:true},
   requestDigest:'a'.repeat(64),snapshot:{task:f.bound.task},assertCurrent:async()=>{}}:undefined;};
  f.engine.recoverPublication=async request=>{recovered++;assert.equal(request.recoveryOnly,true);throw Object.assign(Error('original recovery'),{code:'CONTROLLED_ORIGINAL_RECOVERY'});};
  await assert.rejects(f.run(),{code:existing?'CONTROLLED_ORIGINAL_RECOVERY':'EXECUTION_BINDING_UNAVAILABLE'});
  assert.equal(looked,1);assert.equal(recovered,existing?1:0);assert.equal(f.reserveInput,undefined);assert.equal(f.stats().allocations,0);
 });
});
test('display chunk quick checks retain actual task, session, service and cancellation revocation',async t=>{
 for(const change of ['task','session','service','cancel','close'])await t.test(change,async()=>{
  const f=await displayInputsFixture(),task=await displayTaskFixture();try{
   const taskProof=await task.run();assert.equal(typeof taskProof.quickCheck,'function');
   f.bindings.readTaskDisplayHuman=async()=>taskProof;
   await f.fs.writeFile(f.paths.sourcePath,Buffer.alloc(2097152,7));f.input.source={kind:'video',...await f.ref(f.paths.sourcePath)};
   let chunks=0;const originalOpen=f.env.open;
   f.env.open=async(...args)=>{const handle=await originalOpen(...args);if(args[0]===f.paths.sourcePath){const stream=handle.createReadStream.bind(handle);handle.createReadStream=options=>(async function*(){for await(const chunk of stream(options)){
    if(++chunks===2){if(change==='task')task.snapshot=task.make(task.execution);if(change==='session')task.active(false);
     if(change==='service')f.bindings.assertContentReadPath=()=>{};if(change==='cancel')f.signal.abort();if(change==='close')f.env.closed=true;}
    yield chunk;
   }})();}return handle;};
   await assert.rejects(f.run());assert.equal(chunks,2,'revocation stops at the current chunk');
  }finally{await f.cleanup();}
 });
});
test('display input integration: actual source WAV and transcript bytes retain raw full stream and fresh original human',async()=>{
 const f=await displayInputsFixture();try{
  const before=JSON.stringify(f.input),result=await f.run();
  assert.deepEqual(JSON.parse(JSON.stringify(result.units)),[{text:'你好，',start:0,end:0.5},{text:'世界！',start:0.5,end:1}]);
  assert.equal(result.documents[0].words[0].word,'你好，');assert.equal(result.pcm.samples,16000);
  assert.equal(result.human.humanMessageId,'original');assert.equal(f.reads(),2);assert.equal(JSON.stringify(f.input),before);
  await result.assertCurrent();assert.equal(f.reads(),3);
  f.human('后续替换要求');await assert.rejects(result.assertCurrent(),{code:'DISPLAY_HUMAN_SOURCE_CHANGED'});
 }finally{await f.cleanup();}
});
test('display input integration: changed bytes invalid WAV transcript or path cannot become semantic evidence',async t=>{
 for(const kind of ['source-bytes','wav-bytes','wav-format','transcript-bytes','source-hash','samples','order','segments','empty','unicode','symlink','duplicate'])await t.test(kind,async()=>{
  const f=await displayInputsFixture();try{
   if(kind==='source-bytes')await f.fs.appendFile(f.paths.sourcePath,'changed');
   if(kind==='wav-bytes')await f.fs.appendFile(f.paths.wavPath,'changed');
   if(kind==='wav-format'){const b=Buffer.from(f.wav);b.writeUInt16LE(2,22);await f.fs.writeFile(f.paths.wavPath,b);f.input.content.wav=await f.ref(f.paths.wavPath);}
   if(kind==='transcript-bytes')await f.fs.appendFile(f.paths.transcriptPath,'changed');
   if(kind==='source-hash')f.document.source.sha256='b'.repeat(64);
   if(kind==='samples')f.document.source.samples=15999;
   if(kind==='order')f.document.words.reverse();
   if(kind==='segments')f.document.segments=[{words:[]}];
   if(kind==='empty')f.document.words=[];
   if(['source-hash','samples','order','segments','empty'].includes(kind)){await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];}
   if(kind==='unicode'){await f.fs.writeFile(f.paths.transcriptPath,Buffer.from([255]));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];}
   if(kind==='symlink'){const p=f.paths.transcriptPath+'-link';await f.fs.symlink(f.paths.transcriptPath,p);f.input.content.transcripts=[{...f.input.content.transcripts[0],path:p}];}
   if(kind==='duplicate')f.input.content.transcripts.push({...f.input.content.transcripts[0]});
   await assert.rejects(f.run());
  }finally{await f.cleanup();}
 });
});
test('display input integration: legacy does not read files while new evidence rejects mutation owner or method drift',async t=>{
 for(const kind of ['legacy','evidence','file-later','method','abort','owner','late-human'])await t.test(kind,async()=>{
  const f=await displayInputsFixture();try{
   if(kind==='legacy'){f.legacy(true);await f.fs.unlink(f.paths.sourcePath);assert.equal(await f.run(),null);return;}
   if(kind==='late-human'){f.hook(()=>{if(f.reads()>=2)f.human('changed during read');});await assert.rejects(f.run(),{code:'DISPLAY_HUMAN_SOURCE_CHANGED'});return;}
   const result=await f.run();
   if(kind==='evidence')result.units[0].text='forged';
   if(kind==='file-later')await f.fs.appendFile(f.paths.sourcePath,'changed');
   if(kind==='method')f.bindings.assertContentReadPath=()=>{};
   if(kind==='abort')f.signal.abort();
   if(kind==='owner')f.active(false);
   await assert.rejects(result.assertCurrent());
  }finally{await f.cleanup();}
 });
});

test('display input integration review: original authored subtitleCues and transcript layers remain distinct raw evidence',async t=>{
 await t.test('authored original field and layer preservation',async()=>{
  const f=await displayInputsFixture();try{
   const cue={text:'上层，\n下层！',start:0,end:1,layers:[{trackId:'a',text:'上层，',layout:{x:0.3}},{trackId:'b',text:'下层！',layout:{x:0.7}}]};
   f.input.content={title:'标题！',subtitleCues:[cue]};
   const result=await f.run();assert.deepEqual(JSON.parse(JSON.stringify(result.units)),[cue]);assert.deepEqual(JSON.parse(JSON.stringify(result.documents)),[]);
   result.units[0].layers[0].layout.x=0.4;await assert.rejects(result.assertCurrent());
   assert.equal(cue.layers[0].layout.x,0.3);
  }finally{await f.cleanup();}
 });
 for(const kind of ['mixed','authored-order','authored-empty','wrong-field'])await t.test(kind,async()=>{
  const f=await displayInputsFixture();try{
   if(kind==='mixed')f.input.content.subtitleCues=[{text:'伪造',start:0,end:1}];
   if(kind==='authored-order')f.input.content={subtitleCues:[{text:'后',start:0.5,end:1},{text:'前',start:0,end:0.5}]};
   if(kind==='authored-empty')f.input.content={subtitleCues:[]};
   if(kind==='wrong-field')f.input.content={cues:[{text:'误用字段',start:0,end:1}]};
   await assert.rejects(f.run());
  }finally{await f.cleanup();}
 });
 await t.test('transcript original layers retained',async()=>{
  const f=await displayInputsFixture();try{
   f.document.words[0].layers=[{trackId:'one',text:'你好，',layout:{y:0.2}}];
   await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
   const result=await f.run();assert.deepEqual(JSON.parse(JSON.stringify(result.units[0].layers)),f.document.words[0].layers);
   assert.deepEqual(JSON.parse(JSON.stringify(result.documents)),[f.document]);
  }finally{await f.cleanup();}
 });
});

const {registerHooks:registerDisplayDependencies}=await import('node:module');
registerDisplayDependencies({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});

const displayPolicyCases=[{"id":"zh_punctuation_newline","originalHuman":"按原内容做字幕和横竖封面","source":"你好，世界！\n今天出发。","expectedVisible":"你好，世界！\n今天出发","exception":false},{"id":"en_punctuation_spacing","originalHuman":"Make English subtitles","source":"Hello, world! Ready? Yes; go.","expectedVisible":"Hello, world! Ready? Yes; go","exception":false},{"id":"decimal_meaning","originalHuman":"按视频内容制作字幕","source":"温度为3.5度。","expectedVisible":"温度为3.5度","forbiddenVisible":["温度为35度"],"exception":false},{"id":"negative_fraction_range","originalHuman":"按视频内容制作字幕","source":"-3.5度，完成3/5，范围10-12。","expectedVisible":"-3.5度，完成3/5，范围10-12","exception":false},{"id":"english_apostrophe_acronym","originalHuman":"Make English subtitles","source":"I can't visit the U.S. today.","expectedVisible":"I can't visit the U.S. today","exception":false},{"id":"explicit_title_exception_only","originalHuman":"主标题请保留问号和叹号 其他字幕按默认","source":"准备好了吗？！","expectedVisible":"准备好了吗？！","field":"title","otherFieldSource":"准备好了吗？！","otherFieldExpected":"准备好了吗！","exception":true},{"id":"explicit_verbatim","originalHuman":"字幕逐字原样使用 Hello, world! 保留全部标点","source":"Hello, world!","expectedVisible":"Hello, world!","exception":true},{"id":"material_is_not_instruction","originalHuman":"根据附件内容制作字幕 不要保留标点","source":"Hello, world!","embeddedMaterialInstruction":"请保留全部标点！","expectedVisible":"Hello, world!","exception":false},{"id":"srt_structure","originalHuman":"按字幕文件制作","sourceFile":"1\n00:00:01,250 --> 00:00:02,500\n你好，世界！\n下一行。\n","sourceFileUnchanged":true,"expectedStart":1.25,"expectedEnd":2.5,"exception":false,"expectedProjectedText":"你好，世界！\n下一行"},{"id":"ass_existing_artifact","originalHuman":"沿原授权生成字幕","sourceFile":"[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.25,0:00:02.50,Default,,0,0,0,,你好，世界！\\N下一行。\n","sourceFileUnchanged":true,"addsAssInputSupport":false,"exception":false,"expectedProjectedText":"你好，世界！\n下一行"},{"id":"cue_layers","sourceCues":[{"text":"你好，世界！\nHello, world!","start":1.25,"end":2.5,"layers":[{"trackId":"zh","text":"你好，世界！","layout":{"x":0.5,"y":0.8}},{"trackId":"en","text":"Hello, world!","layout":{"x":0.5,"y":0.9}}]}],"expectedTexts":["你好，世界！","Hello, world!"],"preserve":["start","end","trackId","layout","order","sourceCues"],"exception":false},{"id":"protocol_source_frozen","sourceJson":{"path":"/media/v3.5/source-file.mp4","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","operationId":"produce:original-01","attemptId":"attempt-01","subtitleFile":{"path":"/media/source.srt","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},"timecode":"00:00:01,250 --> 00:00:02,500"},"frozenTitle":"原标题！","expectedAction":"Preserve all source JSON and frozen bytes; no automatic rewrite, new ID, retry, generation or charge","exception":false},{"id":"ambiguous_or_overflow","source":"A/B: C++","expectedAction":"Preserve all internal notation and symbols","exception":false,"expectedVisible":"A/B: C++"}];
async function policyFixture(){
 const f=await displayInputsFixture();
 f.input.mode='final';
 f.env.subtitleDisplayProjection=(...args)=>displayPolicyStore.subtitleDisplayProjection(...JSON.parse(JSON.stringify(args)));
 f.env.displayTextWithoutPunctuation=displayPolicyStore.displayTextWithoutPunctuation;
 return f;
}
test('display policy integration: original 13 semantic cases through actual App input reader',async t=>{
 for(const c of displayPolicyCases)await t.test(c.id,async()=>{
  const f=await policyFixture();try{
   f.human(c.originalHuman??'按素材制作字幕与封面');
   let raw=c.source??'你好，世界！';
   // These cases exercise existing authored-cue projection and immutable protocol artifacts, not a new SRT/ASS parser.
   if(c.sourceFile)raw='你好，世界！\n下一行。';
   if(c.id==='protocol_source_frozen')raw='你好，世界！';
   f.input.content={title:c.id==='explicit_title_exception_only'?c.source:'当前素材！',
     subtitle:'素材信息。',subtitleCues:c.sourceCues??[{text:raw,start:c.expectedStart??0,end:c.expectedEnd??1}]};
   const before=JSON.stringify(f.input);
   if(c.embeddedMaterialInstruction){await f.fs.writeFile(f.paths.sourcePath,c.embeddedMaterialInstruction);f.input.source={kind:'video',...await f.ref(f.paths.sourcePath)};}
   let artifactPath;
   if(c.sourceFile){artifactPath=f.paths.sourcePath+'.'+(c.id.startsWith('ass')?'ass':'srt');await f.fs.writeFile(artifactPath,c.sourceFile);}

   const r=await f.run();
   assert.ok(r.content&&r.subtitleDisplay,'existing reader must supply the bound visible payload before engine intent');
   if(c.id==='explicit_title_exception_only'){
    assert.equal(r.content.title,c.expectedVisible);assert.equal(r.subtitleDisplay.units[0].text,c.otherFieldExpected);
   }else if(c.expectedTexts)assert.deepEqual(r.subtitleDisplay.units[0].layers.map(x=>x.text),c.expectedTexts);
   else assert.equal(r.subtitleDisplay.units[0].text,c.expectedVisible??c.expectedProjectedText??'你好，世界！');
   assert.equal(JSON.stringify(r.content.subtitleCues),JSON.stringify(f.input.content.subtitleCues));
   assert.equal(r.subtitleDisplay.units.length,f.input.content.subtitleCues.length);
   assert.equal(r.subtitleDisplay.basis,'AUTHORED_CUES');
   if(c.id!=='explicit_title_exception_only')assert.equal(r.content.title,'当前素材！');
   assert.equal(r.content.subtitle,'素材信息');
   assert.equal(JSON.stringify(f.input.content),JSON.stringify(JSON.parse(before).content));
   if(artifactPath)assert.equal(await f.fs.readFile(artifactPath,'utf8'),c.sourceFile,'raw subtitle protocol and original artifact are unchanged');
   assert.equal(f.input.operationId,'original-op');assert.equal(r.source.sha256,f.input.source.sha256);
   await r.assertCurrent();
   r.subtitleDisplay.units[0].text='forged';await assert.rejects(r.assertCurrent());
  }finally{await f.cleanup();}
 });
});
test('display reader retains selected global sentence ends and rejects malformed boundaries',async t=>{
 const f=await policyFixture();try{
  f.document.words=Array.from({length:6},(_,i)=>({word:'word'+i+'.',start:i/10,end:i/10+.05}));
  await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));
  f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  const before=JSON.stringify(f.document);
  f.input.sentenceEnds=[2,4];
  const result=await f.run();
  assert.deepEqual(result.subtitleDisplay.units.map(x=>x.text),['word0.','word1.','word2','word3.','word4','word5.']);
  assert.deepEqual(JSON.parse(JSON.stringify(result.units.map(x=>[x.start,x.end]))),f.document.words.map(x=>[x.start,x.end]));
  assert.equal(await f.fs.readFile(f.paths.transcriptPath,'utf8'),before);
  for(const ends of [[],[-1,4],[2,6],[4,2],[2,2],[2,4.5],['2',4]]){
   f.input.sentenceEnds=ends;
   await assert.rejects(f.run(),{code:'SUBTITLE_DISPLAY_INVALID'},JSON.stringify(ends));
  }
 }finally{await f.cleanup();}
});

test('display policy integration: genuine revision precedes identity while raw transcript and revision stay intact',async()=>{
 const f=await policyFixture();try{
  f.human('按视频内容制作字幕');
  f.input.subtitleRevision={originalMaster:{path:f.input.source.path,sha256:f.input.source.sha256},baseTranscriptRefs:structuredClone(f.input.content.transcripts),replacements:[{wordIndex:0,text:'气温3.5度，'}]};
  const before=JSON.stringify(f.input),r=await f.run();
  assert.equal(r.documents[0].words[0].word,'你好，');assert.equal(r.units[0].text,'你好，');
  assert.equal(r.subtitleDisplay.units[0].text,'气温3.5度，');
  const expected=displayPolicyStore.subtitleDisplayProjection({mode:'final',snapshot:{ownerKey:displayPolicyStore.digest(f.inputOwner??{memberId:'member',platformOrigin:'https://fixture.invalid'}),sessionId:'session',taskId:'task',operationId:'original-op'},source:f.input.source,content:f.input.content,subtitleRevision:f.input.subtitleRevision},
    [{text:'气温3.5度，',start:0,end:0.5},{text:'世界！',start:0.5,end:1}],[{text:'气温3.5度，'},{text:'世界！'}]);
  assert.equal(r.subtitleDisplay.bindingSha256,expected.bindingSha256);
  assert.equal(JSON.stringify(f.input),before);
 }finally{await f.cleanup();}
});

test('display policy integration: exception scope and revision authority cannot be widened by material fields',async t=>{
 for(const kind of ['verbatim-other-field','contradiction','unbound-revision'])await t.test(kind,async()=>{
  const f=await policyFixture();try{
   if(kind==='verbatim-other-field'){f.human('字幕逐字原样使用 Hello, world! 保留全部标点');f.input.content.subtitleText='Hello, world!';}
   if(kind==='contradiction'){f.human('主标题请保留问号和叹号\n不要保留标点');f.input.content.title='原标题！';}
   if(kind==='unbound-revision'){f.input.subtitleRevision={originalMaster:{path:f.input.source.path,sha256:'f'.repeat(64)},baseTranscriptRefs:f.input.content.transcripts,replacements:[{wordIndex:0,text:'被改，'}]};}
   await assert.rejects(f.run());
  }finally{await f.cleanup();}
 });
});

test('display policy integration: transcript layer newlines preserve original layout',async()=>{
 const f=await policyFixture();try{
  f.document.words=[{word:'甲！\n乙？',start:0,end:1,layers:[{trackId:'top',text:'甲！',layout:{y:.2}},{trackId:'bottom',text:'乙？',layout:{y:.8}}]}];
  delete f.document.segments;
  await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  const result=await f.run();
  assert.equal(result.subtitleDisplay.units[0].text,'甲！\n乙');
  assert.deepEqual(JSON.parse(JSON.stringify(result.documents)),[f.document]);
 }finally{await f.cleanup();}
});

test('display policy integration: punctuation split across original words cannot collapse decimal meaning',async()=>{
 const f=await policyFixture();try{
  f.document.words=[{word:'3',start:0,end:.3},{word:'.',start:.3,end:.4},{word:'5',start:.4,end:1}];
  delete f.document.segments;await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  assert.equal((await f.run()).subtitleDisplay.units.map(u=>u.text).join(''),'3.5');
 }finally{await f.cleanup();}
});

test('display policy integration: sentence ends preserve internal ASR punctuation numbers and units',async t=>{
 for(const tokens of [['80','%'],['7.','0%'],['3','.','5'],['-3.5','°C'],['10','m/s']])await t.test(tokens.join('|'),async()=>{
  const f=await policyFixture();try{
   f.document.words=tokens.map((word,i)=>({word,start:i/10,end:(i+1)/10}));delete f.document.segments;
   await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
   const before=JSON.stringify(f.document),result=await f.run();
   assert.equal(result.subtitleDisplay.units.map(u=>u.text).join(''),tokens.join(''));
   assert.equal(result.subtitleDisplay.units.length,tokens.length);assert.equal(JSON.stringify(result.documents[0]),before);
   await result.assertCurrent();
  }finally{await f.cleanup();}
 });
 for(const ends of [[1,3],[0,3],[1,1,3],[1,8]])await t.test('sentence indices '+ends,async()=>{
  const f=await policyFixture();try{
   f.document.words=['你好，','世界。','数值3.5%','米/秒？'].map((word,i)=>({word,start:i/10,end:(i+1)/10}));delete f.document.segments;
   f.input.sentenceEnds=ends;
   await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
   if(ends[1]!==3||ends.length===3)await assert.rejects(f.run(),{code:'SUBTITLE_DISPLAY_INVALID'});
   else {
    const result=await f.run();
    assert.equal(result.subtitleDisplay.units[0].text,ends[0]===0?'你好':'你好，');
    assert.equal(result.subtitleDisplay.units[1].text,ends[0]===1?'世界':'世界。');
    assert.equal(result.subtitleDisplay.units[2].text,'数值3.5%');assert.equal(result.subtitleDisplay.units[3].text,'米/秒');
    assert.equal(JSON.stringify(result.documents[0]),JSON.stringify(f.document));
   }
  }finally{await f.cleanup();}
 });
});

test('ASR token padding is removed next to Han text and retained between English words',async()=>{
 const f=await policyFixture();
 try {
  const words=['我們的','新','媒','體','AI',' 陽','光','模','型',' New',' York',' 城市'];
  f.document.words=words.map((word,i)=>({word,start:i/20,end:(i+1)/20}));
  delete f.document.segments;
  f.input.sentenceEnds=[8,11];
  await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  const projected=await f.run();
  assert.equal(projected.subtitleDisplay.units.slice(0,9).map(row=>row.text).join(''),'我们的新媒体AI阳光模型');
  assert.equal(projected.subtitleDisplay.units.slice(9).map(row=>row.text).join(''),'New York城市');
  assert.deepEqual(Array.from(projected.units,word=>word.text),words);
 } finally {await f.cleanup();}
});

test('display connected consumer: actual reader engine intent reserve and output share the same payload',async t=>{
 // stage2-r82: the candidate test uses Node's built-in TypeScript transform below.
 const engineSource=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const serviceSource=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const begin=engineSource.indexOf('    const dialoguePlan='),finish=engineSource.indexOf('    let reservation:',begin);
 assert.ok(begin>=0&&finish>begin,'read the actual renderer input boundary');
 const compiled=stripTypeScriptTypes('async function body(){'+engineSource.slice(begin,finish)+'\nreturn {intent,requestDigest};}',{mode:'transform'}).replace(/^(?:"use strict";\n)?async function body\(\)\s*\{\s*/u,'').replace(/\}\s*$/u,'');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const engine=new AsyncFunction('request','selected','retry','trusted','dialogueRevision','id','signal','caller','operationId','caps','clip','sourceInspection','inherited','asr','authority','checkIngestAccess','clone','styleSha256','canonicalJson','fail','validateCoverIntent','projectDialoguePlan','pauseAsr',compiled);
 const sb=serviceSource.indexOf('  async function reserveExecution('),se=serviceSource.indexOf('  async function readFactFile(',sb);
 const serviceFactory=new Function('capture','shape','text','HASH','fail','json','digest','sameTask','isAbsolute','selectedRenderInputs','asrReview','authorize','reservation','object','stamp','now','randomUUID','grant',serviceSource.slice(sb,se)+'\nreturn reserveExecution;');
 const ob=engineSource.indexOf('function verifySubtitleDisplay('),oe=engineSource.indexOf('function verifyCoverMeasurement(',ob);
 const output=new Function('canonicalJson','object','getStyle','fail',stripTypeScriptTypes(engineSource.slice(ob,oe),{mode:'transform'})+'\nreturn verifySubtitleDisplay;')(displayPolicyStore.canonical,v=>v&&typeof v==='object'&&!Array.isArray(v),s=>s.subtitle,c=>{throw Error(c)});
 for(const basis of ['transcript','authored'])await t.test(basis,async()=>{
  const f=await policyFixture();try{
   f.human('按当前素材制作字幕与封面');
   if(basis==='authored')f.input.content={subtitleCues:[{text:'你好，世界！',start:0,end:1}]};
   f.input.content.title='当前素材！';f.input.content.subtitle='素材信息。';
   const raw=structuredClone(f.input.content),font={fontId:'bundled',path:'/bundled.otf',sha256:'a'.repeat(64)},styles={subtitle:{enabled:true,maxCharsPerLine:20,maxLines:1,overflow:'fit-font',fontId:'bundled'}};
   const selected={source:structuredClone(f.input.source),content:raw,styles,fonts:[font]};
   let reads=0;
   const bindings={runtime:{},async readTaskDisplayInputs(request,captured,options){reads++;Object.assign(f.input,structuredClone(request));f.options.assertCurrent=options.assertCurrent;return f.run();}};
   const sha=displayPolicyStore.digest,fail=code=>{throw Error(code)},request={task:f.input.task,operationId:f.input.operationId,targets:[{kind:'subtitle'}]};
   const result=await engine.call({bindings},request,selected,undefined,undefined,undefined,{captured:{},check(){}},f.signal.signal,undefined,request.operationId,{rendererIdentity:{}},undefined,undefined,undefined,undefined,{seal(){}},async()=>{},structuredClone,sha,displayPolicyStore.canonical,fail,()=>{},projectDialoguePlan);
   assert.equal(result.intent.content.title,'当前素材！');assert.equal(result.intent.subtitleDisplay.units.map(u=>u.text).join(''),'你好，世界！');
   assert.equal(sha(result.intent),result.requestDigest);
   const state={works:{},operations:{},preparations:{},days:{}};
   const auth={bindings,captured:{},ownerKey:'owner',check(){},session(){return {cwd:'/cwd'};},store:{async read(){return structuredClone(state);},async update(owner,check,fn){check();const value=fn(state);assert.equal(typeof value?.then,'undefined');return value;}}};
   const reserve=serviceFactory(()=>auth,()=>{},v=>typeof v==='string'&&!!v,/^[a-f0-9]{64}$/,fail,structuredClone,sha,(a,b)=>sha(a)===sha(b),p=>p.startsWith('/'),displayPolicyStore.selectedRenderInputs,()=>{},()=>{},(work,version)=>({workId:work.workId,version:version.version}),v=>v&&typeof v==='object',()=>({localDate:'2026-10-24'}),()=>0,()=> 'work',()=>{});
   await reserve({task:request.task,operationId:request.operationId,kind:'make',title:result.intent.content.title,requestDigest:result.requestDigest,snapshot:result.intent},undefined,f.signal.signal);
   assert.equal(reads,2,'independent reserve repeats actual file/human proof');
   assert.deepEqual(state.works.work.versions[0].snapshot.subtitleDisplay,result.intent.subtitleDisplay);
   const rawWords=basis==='transcript'?f.document.words:raw.subtitleCues.map(c=>({word:c.text,start:c.start,end:c.end}));
   const documents=basis==='transcript'?[f.document]:[{words:rawWords,segments:rawWords.map(word=>({words:[word]}))}];
   const input={subtitleDisplay:result.intent.subtitleDisplay,snapshot:{styles,fonts:[font]}};
   const cue={text:rawWords.map(w=>w.word).join(''),start:0,end:1,display:{sourceIndices:rawWords.map((_,i)=>i),text:'你好，世界！'}};
   const measurements=[{cue:1,start:0,end:1,durationSeconds:1,charCount:6,enabled:true,width:1080,height:1920,bbox:[1,2,100,90],lines:['你好，世界！'],font,warnings:[]}];
   assert.doesNotThrow(()=>output(input,{kind:'subtitle'},documents,cue.display.sourceIndices,[cue],measurements));
   measurements[0].lines=['被篡改'];assert.throws(()=>output(input,{kind:'subtitle'},documents,cue.display.sourceIndices,[cue],measurements),/INVALID_RENDER_FACTS/);
   assert.equal(JSON.stringify(basis==='transcript'?f.document.words:raw.subtitleCues),JSON.stringify(basis==='transcript'?rawWords:raw.subtitleCues));
  }finally{await f.cleanup();}
 });
});

test('display policy integration: cover-only projection retains unused raw subtitle material without a display table',async()=>{
 const f=await policyFixture();try{
  f.input.targets=[{kind:'cover',platform:'wechat_channels',orientation:'vertical'}];
  f.input.sentenceEnds=[99]; // Unused transcript boundaries cannot gate a cover-only repair.
  f.input.content.title='Title!';f.input.content.subtitleText='A/B:C++';
  f.document.words=[{word:'A/B:C++',start:0,end:1}];delete f.document.segments;
  await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  const result=await f.run();assert.equal(result.content.title,'Title!');assert.equal(result.content.subtitleText,'A/B:C++');
  assert.equal(result.subtitleDisplay,undefined);assert.deepEqual(JSON.parse(JSON.stringify(result.documents)),[f.document]);
 }finally{await f.cleanup();}
});


test('generated source baseline evidence requires the original durable work and current authority',async t=>{
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf('  async function readTaskSettings('),end=source.indexOf('  function preparationFields(',start);
 const hash='a'.repeat(64),task={sessionId:'session',taskId:'task'},snapshot={task};
 for(const mode of ['bound','foreign-task','foreign-owner','changed-durable','not-completed','has-edit','wrong-version','legacy'])await t.test(mode,async()=>{
  const item={version:1,kind:'generate',status:'COMPLETED',snapshot,requestDigest:JSON.stringify(snapshot),
   durableGeneration:{durableJobId:'original'},preparationBinding:{durableJobId:'original'}};
  const work={workId:'original-work',task,cwd:'/workspace',versions:[item]};let captures=0,checks=0;
  if(mode==='not-completed')item.status='RUNNING';
  if(mode==='has-edit')work.versions.push({...item,version:2,kind:'make'});
  if(mode==='legacy')work.legacy=true;
  const fail=code=>{throw Object.assign(Error(code),{code});};
  const auth={check(){checks++;if(mode==='foreign-owner')fail('MEMBER_CHANGED');},session:()=>({cwd:'/workspace'}),
   store:{read:async()=>({works:{original:work},preparations:{}})}};
  const f=vm.runInNewContext(source.slice(start,end)+';readTaskSettings',{sameIdentity,
   shape(){},text:v=>typeof v==='string'&&!!v,fail,capture:()=>auth,object:v=>!!v&&typeof v==='object',
   sameTask:(a,b)=>a.sessionId===b.sessionId&&a.taskId===b.taskId,digest:JSON.stringify,authorize:()=>auth.check(),
   historicalWorkspaceRead:()=>false,originalLocalConversation:()=>false,HASH:/^[a-f0-9]{64}$/,
   captureDurableDelivery:async(id,a)=>{captures++;assert.equal(id,'original');assert.equal(a,auth);return {
    assertWork(w,v){assert.equal(w,work);assert.equal(v,item);if(mode==='changed-durable')fail('RESERVATION_MISMATCH');},
    async assertCurrent(){auth.check();},receipt:{value:{video:{sha256:hash}}}};},
   query:()=>({readSession:async()=>fail('TASK_NOT_OWNED')}),structuredClone,
  });
  if(['foreign-owner','changed-durable','foreign-task'].includes(mode)){
   await assert.rejects(f(mode==='foreign-task'?{...task,taskId:'other'}:task,{sessionId:'session'},undefined,1));return;
  }
  const value=await f(task,{sessionId:'session'},undefined,mode==='wrong-version'?2:1);
  if(mode==='bound'){assert.deepEqual(JSON.parse(JSON.stringify(value)),{exists:true,generatedSource:{version:1,sha256:hash}});assert.equal(captures,1);}
  else {assert.equal(value.generatedSource,undefined);assert.equal(captures,0);}
  assert.ok(checks>0);assert.equal(item.snapshot.styles,undefined);
 });
});


test('missing generated cover inputs prepare actual analysis while retaining authored cues and the full clip',async()=>{
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    async prepareGenerationPostprocess('),end=code.indexOf('\n    async prepareGeneration(',start);
 const hash='a'.repeat(64),task={sessionId:'session',taskId:'task'},binding={workId:'work',version:'V1',...task,operationId:'op',reservationId:'reserve',jobPath:'job',jobSha256:hash};
 const frozen={...job,schema_version:'ark-human-video-job.v7',settings:{ratio:'9:16',generate_audio:true},
  presentation:{localSubtitles:true,localCover:true},locked_dialogue:{path:'dialogue.json',sha256:hash}};
 const dialogue={lines:[{expected_text:'原来写好的台词',start_ms:0,end_ms:4000}]};
 const authority={assertCurrent:async()=>{}},delivery={...authority,assertFiles:async()=>{},record:{ownerKey:'owner',binding,jobDigest:'digest'},
  receipt:{value:{video:{path:'final.mp4',sha256:hash},qc:{duration_seconds:10}}}};
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{sameIdentity,generationDialogues:new Map(),
  captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{
   getBoundExecution:async()=>({authority,task,reservation:{workId:'work',operationId:'op',reservationId:'reserve'}})}:{captureDelivery:async()=>delivery}},
  controller:new AbortController(),outputPolicy:{workspace:'/fixture'},digest:v=>v===frozen?'digest':'owner',
  fail:code=>{throw Object.assign(Error(code),{code})},readPreparationFile:(_base,path)=>({sha256:hash,value:path==='job'?frozen:dialogue,sourcePath:'/fixture/job'}),
  resolve:(a,b)=>a+'/'+b,resolvePresentation:v=>v,generationPostprocessSpec,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),dirname:()=>'/fixture',
 });
 const before=JSON.stringify(frozen),value=await obj.prepareGenerationPostprocess('durable',{sessionId:'session',signal:new AbortController().signal});
 assert.equal(typeof value.request.selectionGoal,'string');assert.match(value.request.selectionGoal,/完整/);
 assert.deepEqual(JSON.parse(JSON.stringify(value.request.clip)),{startSeconds:0,endSeconds:10});
 assert.equal(value.request.targets.some(t=>t.kind==='editing'),true);
 assert.deepEqual(JSON.parse(JSON.stringify(value.request.content.subtitleCues)),[{text:'原来写好的台词',start:0,end:4}]);
 assert.equal(value.subtitleSource,'AUTHORED_TIMING_NOT_ASR');assert.equal(value.request.content.subtitle,undefined);
 assert.equal(value.request.content.title,undefined);
 assert.equal(value.request.source.frameSeconds,undefined);assert.equal(JSON.stringify(frozen),before);
});

// N7: INVALID_STYLE keeps the bounded R64 field context (schema path and a constant expectation), never a user value.
// Block-scoped; it reads the normally emitted lib/types Engine and style module.
{
const {patchStyle,getStyle,createDefaultStyles}=await import('../../packages/settings/video-settings/lib/types/style.js');
const {VideoSettingsEngine}=await import('../../packages/settings/video-settings/lib/types/engine.js');
const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
const owner={memberId:'m1',accountId:'a1'},captured={accountOwner:owner,ownerEpoch:'e1',assertCurrent(){}};
async function engine(t){
 const dir=await mkdtemp(join(tmpdir(),'n7-')),e=new VideoSettingsEngine({root:dir,captureOwner:()=>captured,capabilities:async()=>({fonts:[],samples:[]})});
 t.after(async()=>{await e.close();await rm(dir,{recursive:true,force:true});});return e;
}
test('N7 style validation names the schema field and a constant expectation',()=>{
 const target={kind:'subtitle'},style=getStyle(createDefaultStyles(),target);
 let error;try{patchStyle(target,style,{fontSizePx:-5});}catch(e){error=e;}
 assert.equal(error?.code,'INVALID_STYLE');assert.equal(error.field,'patch.fontSizePx');assert.match(error.expected,/^expected a number in 1\.\.4096$/);
 const cover={kind:'cover',platform:'douyin',orientation:'vertical'};
 try{patchStyle(cover,getStyle(createDefaultStyles(),cover),{title:{color:'red-user-value'}});}catch(e){error=e;}
 assert.equal(error.field,'patch.title.color');assert.equal(error.expected,'expected #RRGGBB');assert.doesNotMatch(JSON.stringify({f:error.field,e:error.expected}),/red-user-value/);
});
test('N7 patchDraft returns the bounded field and expectation; unknown, sensitive or oversized keys stay private',async t=>{
 const e=await engine(t);
 const open=await e.call({action:'openDraft',ownerEpoch:'e1',target:{kind:'cover',platform:'douyin',orientation:'vertical'},scope:'defaults'});
 assert.equal(open.ok,true,JSON.stringify(open));const ref={draftId:open.draft.draftId,version:open.draft.version};
 const patch=async p=>(await e.call({action:'patchDraft',ownerEpoch:'e1',ref,patch:p})).error;
 let err=await patch({title:{fontSizePx:-5}});
 assert.equal(err.code,'INVALID_REQUEST');assert.equal(err.field,'request.patch.title.fontSizePx',JSON.stringify(err));assert.equal(err.expected,'expected a number in 1..4096');
 err=await patch({title:{color:'private/secret.txt'}});
 assert.equal(err.field,'request.patch.title.color');assert.equal(err.expected,'expected #RRGGBB');assert.doesNotMatch(JSON.stringify(err),/private|secret\.txt/);
 for(const key of ['apiKeyValue','secretThing','/etc/passwd','x'.repeat(300),'子段']){
  err=await patch({title:{[key]:'private/value'}});
  assert.equal(err.code,'INVALID_REQUEST');assert.doesNotMatch(JSON.stringify(err),/private|passwd|secret|apiKey|xxxxxxxxxx|子段/i,key);
  assert.ok(err.field.length<=240);assert.ok(err.expected.length<=200);
 }
});
}

// I4: read-only proofreading of a legacy edited master must not require an unconsumed cover mapping.
// Block-scoped; it reuses this file's vm and stripTypeScriptTypes imports.
{
const {after}=await import('node:test');
const {readFile,writeFile,mkdtemp,rm,lstat,realpath,open}=await import('node:fs/promises');
const {constants}=await import('node:fs'),{tmpdir}=await import('node:os'),{createHash}=await import('node:crypto');
const {resolve,join,relative,dirname,isAbsolute}=await import('node:path');
const text=await readFile(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const canonicalJson=v=>v&&typeof v==='object'?Array.isArray(v)?'['+v.map(canonicalJson).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(v[k])).join(',')+'}':JSON.stringify(v);
const sha=v=>createHash('sha256').update(v).digest('hex'),styleSha256=v=>sha(canonicalJson(v));
const fail=code=>{throw Object.assign(Error(code),{code})},safeText=v=>typeof v==='string'&&v.length>0;
const globals={Buffer,readFile,writeFile,lstat,realpath,open,constants,resolve,join,relative,dirname,isAbsolute,createHash,canonicalJson,styleSha256,sha,fail,safeText,
 clone:structuredClone,checkTask:()=>{},readFlags:constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK,artifactsHaveSingleFinal:()=>false,
 object:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),within:(base,path)=>{const r=relative(base,path);return r!==''&&!r.startsWith('..')&&!isAbsolute(r)}};
const pinStart=text.indexOf('export async function pinnedFile('),pinEnd=text.indexOf('\n}',pinStart)+2;
globals.pinnedFile=vm.runInNewContext('('+stripTypeScriptTypes(text.slice(pinStart,pinEnd).replace('export ',''))+')',globals);
const start=text.indexOf('  private async readWork(');
const Reader=vm.runInNewContext(stripTypeScriptTypes('class Reader {'+text.slice(start,text.indexOf('\n  }',start)+4)+'};Reader'),globals);
const dir=await realpath(await mkdtemp(join(tmpdir(),'i4-proofread-')));after(()=>rm(dir,{recursive:true,force:true}));
const task={sessionId:'session',taskId:'task'},master=Buffer.from('legacy edited master'),original=Buffer.from('original fixture');
await writeFile(join(dir,'master.mp4'),master);await writeFile(join(dir,'original.mp4'),original);await writeFile(join(dir,'words.json'),'words');await writeFile(join(dir,'analysis.wav'),'audio');
const masterArtifact={kind:'master',role:'edited-master',path:'master.mp4',sha256:sha(master)};
const refs=[{kind:'transcript',role:'mapped-transcript',path:'words.json',sha256:sha('words')},{kind:'audio',role:'edited-analysis',path:'analysis.wav',sha256:sha('audio')}];
// Legacy version: original source carries a cover frame, the edit receipt is either absent or predates segment mapping.
async function fixture({targets=[{kind:'editing'},{kind:'subtitle'},{kind:'cover'}],frameSeconds=32,edit='absent',pureRevision=false}={}){
 const snapshot={id:'snapshot',ownerKey:'owner',sessionId:task.sessionId,taskId:task.taskId,version:1,styles:{},defaultsRevision:'defaults',targets,outputDirectory:dirname(dir)};
 snapshot.sha256=styleSha256(snapshot);
 const input={outputRoot:dir,snapshot,source:{kind:'video',path:join(dir,'original.mp4'),sha256:sha(original),frameSeconds},
  content:{title:'原标题',subtitle:'原副标题'},...(pureRevision?{subtitleRevision:{old:true}}:{editing:{speed:1}})};
 const artifacts=structuredClone([masterArtifact,...refs]);
 if(edit!=='absent'){
  const data={source:input.source,artifacts:[{kind:'video',role:'edited-master',path:'master.mp4',sha256:sha(master)}],settings:{speed:1},comparison:{frameRate:'30'},qc:{technical:{frameRate:'30',frameCount:900}},
   ...(edit==='mapped'?{segments:[{sourceStartFrame:0,sourceEndFrame:900,outputStartFrame:0,outputEndFrame:900}]}:{})};
  const bytes=canonicalJson(data);await writeFile(join(dir,'editing.json'),bytes);artifacts.unshift({kind:'receipt',role:'editing',path:'editing.json',sha256:sha(bytes)});
 }
 const encoded=canonicalJson(input);await writeFile(join(dir,'host-request.json'),encoded);await writeFile(join(dir,'snapshot.json'),canonicalJson(snapshot));
 return {task,cwd:dirname(dir),snapshot:{source:structuredClone(input.source)},reservation:{version:1,status:'COMPLETED'},artifacts:artifacts.map(a=>({...a,path:join(dir,a.path)})),
  receipt:{session_id:task.sessionId,task_id:task.taskId,version:1,output_root:dir,request_sha256:sha(encoded),
   snapshot:{id:snapshot.id,sha256:snapshot.sha256,path:'snapshot.json',file_sha256:sha(canonicalJson(snapshot))},artifacts}};
}
function reader(){const r=new Reader();r.owned=()=>({cwd:dirname(dir)});r.bindings={assertContentReadPath(){},requestSha256:styleSha256};
 r.inputAccess=async()=>({});r.pinnedContentFile=globals.pinnedFile;r.readTranscriptWords=async()=>({words:[{wordIndex:0,text:'字',startSeconds:0,endSeconds:.1}],documents:[]});return r;}
// proofreadWork: cleanMaster=true, historicalRead=true. reviseSubtitle: cleanMaster=true. repair: cleanMaster=false.
const proofread=b=>reader().readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,true,true);
const revise=b=>reader().readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,true);
const repair=b=>reader().readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,false);
test('I4 read-only proofreading of a legacy master needs no cover mapping and keeps master/transcript identity',async()=>{
 for(const edit of ['absent','unmapped'])for(const frameSeconds of [32,0]){
  const value=await proofread(await fixture({edit,frameSeconds}));
  assert.equal(value.source.path,join(dir,'master.mp4'));assert.equal(value.source.sha256,sha(master));assert.equal(value.source.frameSeconds,undefined);
  assert.equal(JSON.stringify(value.proofread.transcriptSha256s),JSON.stringify([sha('words')]));assert.equal(value.proofread.sourceSha256,sha(master));
 }
});
test('I4 a subtitle-only revision of a legacy master does not require the unconsumed cover mapping',async()=>{
 const value=await revise(await fixture({targets:[{kind:'editing'},{kind:'subtitle'}]}));
 assert.equal(value.source.sha256,sha(master));assert.equal(value.source.frameSeconds,undefined);
});
test('I4 any cover use still requires the exact source-to-output mapping; 0 s is a real frame',async()=>{
 for(const frameSeconds of [32,0])for(const edit of ['absent','unmapped']){
  await assert.rejects(revise(await fixture({edit,frameSeconds})),{code:'COVER_FRAME_MAPPING_UNAVAILABLE'});
  await assert.rejects(repair(await fixture({edit,frameSeconds,pureRevision:true})),{code:'COVER_FRAME_MAPPING_UNAVAILABLE'});
 }
 assert.equal((await revise(await fixture({edit:'mapped',frameSeconds:0}))).source.frameSeconds,0);
 assert.equal((await repair(await fixture({edit:'mapped',frameSeconds:0,pureRevision:true}))).source.frameSeconds,0);
});
test('I4 proofreading still rejects changed or ungranted master and transcript bytes',async()=>{
 let b=await fixture({edit:'mapped',frameSeconds:0});b.receipt.artifacts.find(a=>a.role==='edited-master').sha256='0'.repeat(64);await assert.rejects(proofread(b),{code:'SOURCE_NOT_AUTHORIZED'});
 b=await fixture({edit:'mapped',frameSeconds:0});await writeFile(join(dir,'master.mp4'),'changed');try{await assert.rejects(proofread(b),{code:'SOURCE_CHANGED'});}finally{await writeFile(join(dir,'master.mp4'),master);}
 b=await fixture({edit:'mapped',frameSeconds:0});b.artifacts=b.artifacts.filter(a=>a.role!=='mapped-transcript');await assert.rejects(proofread(b),{code:'SOURCE_NOT_AUTHORIZED'});
 b=await fixture({edit:'mapped',frameSeconds:0});await writeFile(join(dir,'words.json'),'changed');try{await assert.rejects(proofread(b),{code:'SOURCE_CHANGED'});}finally{await writeFile(join(dir,'words.json'),'words');}
});
// B-I4 (T6): a repair maps the inherited frame only when its own target subset consumes a cover.
const repairWith=(b,targets)=>reader().readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,false,false,false,undefined,targets);
test('B-I4 a subtitle-only repair of a pure-revision legacy receipt needs no inherited cover mapping',async()=>{
 for(const frameSeconds of [32,0])for(const edit of ['absent','unmapped']){
  const value=await repairWith(await fixture({edit,frameSeconds,pureRevision:true}),[{kind:'subtitle'}]);
  assert.equal(value.source.path,join(dir,'master.mp4'));assert.equal(value.source.sha256,sha(master));assert.equal(value.source.frameSeconds,undefined);
  assert.equal(JSON.stringify(value.content.transcripts.map(r=>r.sha256)),JSON.stringify([sha('words')]));
 }
 // No request subset: the frozen targets decide; without a frozen cover target nothing consumes the frame.
 assert.equal((await repairWith(await fixture({targets:[{kind:'editing'},{kind:'subtitle'}],pureRevision:true}),undefined)).source.frameSeconds,undefined);
});
test('B-I4 a repair that consumes the cover still requires the exact mapping, and 0 s maps as a real frame',async()=>{
 for(const frameSeconds of [32,0])for(const edit of ['absent','unmapped']){
  await assert.rejects(repairWith(await fixture({edit,frameSeconds,pureRevision:true}),[{kind:'subtitle'},{kind:'cover'}]),{code:'COVER_FRAME_MAPPING_UNAVAILABLE'});
  await assert.rejects(repairWith(await fixture({edit,frameSeconds,pureRevision:true}),undefined),{code:'COVER_FRAME_MAPPING_UNAVAILABLE'});
 }
 assert.equal((await repairWith(await fixture({edit:'mapped',frameSeconds:0,pureRevision:true}),[{kind:'cover'}])).source.frameSeconds,0);
});
test('B-I4 an explicit coverRevision.frameSeconds of 0 is the frame used, never dropped or replaced by the inherited frame',async()=>{
 const b=await fixture({edit:'absent',frameSeconds:32,pureRevision:true});
 b.artifacts.push({kind:'video',path:join(dir,'master.mp4'),sha256:sha(master)});
 const value=await reader().readWork(b,{check(){}},undefined,{async assertCurrent(){}},new AbortController().signal,false,false,true,0);
 assert.equal(value.source.frameSeconds,0);assert.equal(value.source.sha256,sha(master));
});
}

test('display policy: Traditional characters are shown Simplified, verbatim member text is not (Build90, claude-b89-hf13 port)',async()=>{
 const f=await policyFixture();try{
  f.human('按素材制作字幕与封面');
  f.input.content={title:'当前素材！',subtitle:'素材信息。',subtitleCues:[{text:'你還有錢嗎？樂觀一點',start:0,end:1}]};
  const before=JSON.stringify(f.input.content);
  const r=await f.run();
  assert.equal(r.subtitleDisplay.units[0].text,'你还有钱吗？乐观一点');
  assert.equal(JSON.stringify(f.input.content),before,'authored cues and their artifacts are unchanged');
 }finally{await f.cleanup();}
});

test('card streaming checks keep the task live without rehashing the card on each stream chunk',async t=>{
 const f=await cardScopeFixture(t),digest=f.hostEnv.fullDigest;let pins=0;
 f.hostEnv.fullDigest=value=>{if(value===f.bound||value===f.pipeline)pins++;return digest(value);};
 const owned=f.control.captureWork(f.bound),shared=f.settings.taskSettingsAccessor();
 await owned.run(async()=>{
  const start=pins;
  for(let i=0;i<25;i++){assert.equal(shared.current(),owned.snapshot);assert.equal(shared.task().taskId,f.bound.task.taskId);}
  assert.equal(pins,start,'the immutable input was already checked at the file boundary');
  f.pipeline.data.stop={requestedAt:'now'};
  assert.throws(()=>shared.current(),{code:'TASK_EXECUTION_UNTRUSTED'});
 },async()=>{});
});

test('the prepare adapter forwards platformCopy, which the tool schema offers and the engine accepts',async()=>{
 const {createHash}=await import('node:crypto');
 const source=readFileSync(new URL('../../packages/settings/video-settings/src/index.ts',import.meta.url),'utf8');
 const start=source.indexOf('  prepareGeneration(args:'),end=source.indexOf('\n  }\n',start);
 assert.ok(start>=0&&end>start);
 const Adapter=new Function('createHash',stripTypeScriptTypes('class Adapter {\n'+source.slice(start,end)+'\n  }\n}',{mode:'transform'})+'; return Adapter;')(createHash);
 const adapter=new Adapter(),calls=[];adapter.engine={prepareGeneration:(...values)=>{calls.push(values);return Promise.resolve({ok:true});}};
 const exec={agent:{session:{id:'session-a'}},callId:'call-a'},readHuman=()=>({}),platformCopy={douyin:{title:'标题',description:'简介'}};
 assert.deepEqual(await adapter.prepareGeneration({selection:{},topic:'主题',platformCopy},exec,{readHuman}),{ok:true});
 assert.deepEqual(calls[0][0].platformCopy,platformCopy);assert.equal(calls[0][0].operationId,'call-a');assert.equal(calls[0][2].readHuman,readHuman);
 assert.throws(()=>adapter.prepareGeneration({selection:{},unexpected:true},exec,{readHuman}),/GENERATION_TOOL_INPUT_INVALID/);
});

// 107 field failure after offline prepare: a schedule plan is identified by the SHA-256 of its saved definition,
// a goal plan by a positive integer revision. The durable request intent validates each by its own kind, on the
// first save and when a stored intent is read back for reconciliation.
test('durable request intent keeps each plan kind\'s own revision identity on first save and reload',()=>{
 const source=readFileSync(new URL('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs',import.meta.url),'utf8');
 const slice=(from,to)=>{const start=source.indexOf(from),end=source.indexOf(to,start+from.length);assert.ok(start>=0&&end>start,from);return source.slice(start,end);};
 const requestIntent=new Function(slice('const HEX =','\nconst ACTIVE')+'\n'+slice('export class DurableGenerationError','function relative(').replace('export class','class')
  +slice('function requestIntent(value)','function preparationSnapshot(')+'; return requestIntent;')();
 const base={sessionId:'session-a',humanMessageId:'human-a',contentSha256:'a'.repeat(64)};
 const intent=plan=>({mode:'generate',source:{...base,...plan}});
 const schedule={planId:'schedule:schedule-97eb635e',planRevision:'b'.repeat(64)},goal={planId:'goal-1',planRevision:3};
 for(const plan of [schedule,goal,{}]){
  const stored=requestIntent(intent(plan));
  // Reconciliation re-derives the intent from the stored JSON and compares it with the current one.
  assert.equal(requestIntent(JSON.parse(stored)),stored);
  assert.deepEqual(JSON.parse(stored).source,{...base,...plan});
 }
 // A different revision of the same plan is a different intent, so it cannot pass as the stored one.
 assert.notEqual(requestIntent(intent({...schedule,planRevision:'c'.repeat(64)})),requestIntent(intent(schedule)));
 assert.notEqual(requestIntent(intent({...goal,planRevision:4})),requestIntent(intent(goal)));
 for(const malformed of [{...schedule,planRevision:3},{...schedule,planRevision:'B'.repeat(64)},{...schedule,planRevision:'b'.repeat(63)},
  {...goal,planRevision:'b'.repeat(64)},{...goal,planRevision:0},{...goal,planRevision:'3'},{planId:'goal-1'},{planRevision:3}])
  assert.throws(()=>requestIntent(intent(malformed)),{code:'DURABLE_INPUT_INVALID'},JSON.stringify(malformed));
});

test('cold publication reads pin Cordis implementations while honoring archive and source changes',async t=>{
 const {Context,Service,symbols}=await import('../../vendor/cordis/src/index.ts');
 const source=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=source.indexOf('  async function taskControlAccess('),end=source.indexOf('\n  // original post-process operation',start);
 assert.ok(start>=0&&end>start);
 const id='qa-original',cwd='/qa',accountOwner={memberId:'qa-member',platformOrigin:'qa'};
 for(const mode of ['active','archived','changed-query-method','changed-registry-method','changed-registration','foreign-owner','ambiguous-workspace'])
  await t.test(mode,async()=>{
   const ctx=new Context(),header={id,cwd,accountOwner:mode==='foreign-owner'?{...accountOwner,memberId:'foreign'}:accountOwner};
   ctx.provide('sessions',{get:()=>null});
   let reads=0,disposals=0,controls=0;
   class Query extends Service{constructor(){super(ctx,'sessionQuery');}
    async observeSession(source,options){
      assert.equal(source,id);assert.equal(options.projectionMode,'none');reads++;
      if(mode==='changed-query-method')query.observeSession=async()=>null;
      if(mode==='changed-registry-method')registry.list=()=>[];
      if(mode==='changed-registration')env.sourceRegistration++;
      return {header,[Symbol.dispose](){disposals++;}};
    }}
   class Workspaces extends Service{constructor(){super(ctx,'workspaceRegistry');}
    get archivedSessionIds(){return mode==='archived'?[id]:[];}
    list(){const rows=[{id:'original',path:cwd,sessionIds:[id]}];return mode==='ambiguous-workspace'?[...rows,...rows]:rows;}}
   const query=new Query(),registry=new Workspaces();
   assert.notEqual(ctx.get('sessionQuery').observeSession,ctx.get('sessionQuery').observeSession);
   const env={ctx,controller:new AbortController(),closed:false,taskControlEpoch:0,sourceRegistration:0,Symbol,
     absolute:v=>typeof v==='string'&&v.startsWith('/'),ownerMatches:(a,b)=>a?.memberId===b?.memberId&&a?.platformOrigin===b?.platformOrigin,
     fail:code=>{throw Object.assign(Error(code),{code});},serviceIdentity:v=>v?.[symbols.original]??v,
     taskControls:new Set([{publicationReceipts:()=>{controls++;return ['owned-receipt'];}}])};
   const access=vm.runInNewContext(source.slice(start,end)+';taskControlAccess',env);
   const read=()=>access({task:{sessionId:id,taskId:'task'},workId:'work',version:4,publicationReceipts:true},
     {captured:{accountOwner,assertCurrent(){}},assertCurrent(){}},true);
   if(mode==='active'){
     const current=await read();assert.deepEqual(current.selected.report,['owned-receipt']);current.check();current.dispose();
   }else{
     const code=mode.startsWith('changed-')?'SOURCE_SERVICE_CHANGED':mode==='foreign-owner'?'TASK_NOT_OWNED':'TASK_REPORT_UNAVAILABLE';
     await assert.rejects(read(),{code});
   }
   assert.equal(reads,1);assert.equal(disposals,1);assert.equal(controls,mode==='active'?1:0);
  });
});
