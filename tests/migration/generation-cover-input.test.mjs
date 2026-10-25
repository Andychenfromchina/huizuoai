import test from 'node:test';
import assert from 'node:assert/strict';
import {preparationInputV7} from '../../app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const job={topic:'机器人巡检',prompt:{path:'prompt.txt',sha256:'a'.repeat(64)},output_dir:'out',presentation:{localCover:true}};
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
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{
  captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{getBoundExecution:async()=>({authority,task:{taskId:'task',sessionId:'session'},reservation:{workId:'work',operationId:'op',reservationId:'reserve'}})}:{captureDelivery:async()=>delivery}},
  controller:new AbortController(),outputPolicy:{workspace:'/fixture'},digest:value=>value===frozen?'digest':'owner',
  fail:code=>{throw Object.assign(Error(code),{code})},readPreparationFile:()=>({sha256:hash,value:frozen,sourcePath:'/fixture/job'}),resolve:(a,b)=>a+'/'+b,
  resolvePresentation:v=>v,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),dirname:()=>'/fixture',
 });
 const get=()=>obj.prepareGenerationPostprocess('durable',{sessionId:'session',signal:new AbortController().signal});
 const result=await get();assert.equal(result.request.content.title,frozen.cover.title);assert.equal(result.request.content.subtitle,frozen.cover.subtitle);assert.equal(result.request.source.frameSeconds,0);
 frozen={...frozen,topic:'',cover:undefined};await assert.rejects(get(),e=>e.code==='COVER_TITLE_REQUIRED');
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
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{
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
 const from=original.indexOf('const DIRECT_HUMAN_SOURCE_KEYS ='),to=original.indexOf('\n/** Host reads actual user text;',from);
 assert.ok(from>=0&&to>from);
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
 const scope={ctx:{get:n=>services[n]},closed:false,sourceRegistration:0,controller,structuredClone,Symbol,
  absolute:p=>typeof p==='string'&&p.startsWith('/'),hash:v=>/^[a-f0-9]{64}$/.test(v??''),
  serviceIdentity:v=>v,ownerMatches:(a,b)=>JSON.stringify(a)===JSON.stringify(b),digest:v=>JSON.stringify(v),
  fail:code=>{throw Object.assign(Error(code),{code});},
  createArkSessionAuthority:()=>({checkCurrent(){captured.assertCurrent();},currentGoal:()=>goals.get(),close(){closedAuthority++;}}),
  isRecord:v=>v!==null&&typeof v==='object'&&!Array.isArray(v),canonicalDigest:()=>h,
  ArkBridgeError:class extends Error {constructor(code,message){super(message);this.code=code;}}
 };
 const context=vm.createContext(scope);
 vm.runInContext(original.slice(from,to).replace('export function readArkTaskSource','function readArkTaskSource')+'\nthis.readArkTaskSource=readArkTaskSource;',context);
 const obj=vm.runInContext('({'+app.slice(start,end)+'})',context);
 const run=()=>obj.readDisplayHumanSource(expected,captured,{signal:signal.signal,async assertCurrent(){checks++;hook('assert');}});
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
  const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{
   captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{getBoundExecution:async()=>bound}:{captureDelivery:async()=>delivery}},
   bindings:{readDisplayHumanSource:async(expected,_captured,options)=>{humanReads++;assert.deepEqual(JSON.parse(JSON.stringify(expected)),f.expected);await options.assertCurrent();return f.run();}},
   controller:new AbortController(),outputPolicy:{workspace:'/workspace'},structuredClone,digest:v=>JSON.stringify(v)==='{}'?'owner':JSON.stringify(v),
   fail:code=>{throw Object.assign(Error(code),{code});},readPreparationFile:(_root,path)=>({sha256:h,sourcePath:'/workspace/job',value:path==='job'?frozen:{lines:[{start_ms:0,end_ms:5000,expected_text:'已锁定的原对白'}]}}),
   resolve:(a,b)=>a+'/'+b,dirname:()=>'/workspace',resolvePresentation:v=>v,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),
  });
  const run=()=>obj.prepareGenerationPostprocess('durable',{sessionId:'session',signal:new AbortController().signal,humanSource});
  if(kind==='both'){
   const p=await run();assert.deepEqual(JSON.parse(JSON.stringify(p.request.targets.filter(t=>t.kind==='cover'))),[{kind:'cover',platform:'douyin',orientation:'horizontal'},{kind:'cover',platform:'douyin',orientation:'vertical'}]);
   assert.equal(p.subtitle,'REQUESTED');assert.equal(p.subtitleSource,'AUTHORED_TIMING_NOT_ASR');assert.equal(p.request.content.subtitleCues[0].text,'已锁定的原对白');
   assert.deepEqual(JSON.parse(JSON.stringify(p.humanSource)),humanSource);assert.ok(p.request.selectionGoal);assert.equal(humanReads,1);
  }else await assert.rejects(run());
  assert.deepEqual(frozen,original);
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
 const make=exec=>buildTaskSettingsSnapshot({task:{sessionId:'session',taskId:'task',pipelineId:'produce:original'},capturedBy:'produce_video',ownerKey:digest(accountOwner),execution:exec,
  read:{defaultsRevision:'r1',styles:{},fonts:[],taskBaseline:{status:'creation',revision:'r1'}}});
 let snapshot=make(execution),reads=0,hook=()=>{},active=true;
 const scope={schema:'huizuo-task-settings.v1',current:()=>snapshot};
 const bindings={async readDisplayHumanSource(expected,owner,options){reads++;assert.equal(owner,captured);hook();await options.assertCurrent();return {...expected,rawText:'保留主标题问号'};}};
 const env={taskExecutionFor,globalThis:{[Symbol.for('huizuo.task-settings.scope.v1')]:scope},ctx:{get:()=>undefined},Symbol,structuredClone,digest,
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
test('task display source consumes the original verified pipeline execution and leaves legacy snapshots unchanged',async()=>{
 const f=await displayTaskFixture(),before=JSON.stringify(f.snapshot),result=await f.run();
 assert.equal(result.human.humanMessageId,'human');assert.equal(result.human.contentSha256,f.snapshot.execution.humanSource.contentSha256);
 assert.equal(result.human.cwd,'/workspace');assert.equal(result.taskSnapshotSha256,f.snapshot.sha256);result.check();
 assert.equal(JSON.stringify(f.snapshot),before);assert.equal(f.reads(),1);
 f.snapshot=f.make(undefined);const legacy=JSON.stringify(f.snapshot);assert.equal(await f.run(),null);assert.equal(JSON.stringify(f.snapshot),legacy);assert.equal(f.reads(),1);
});
test('task display source refuses mismatched or changed original scope before or across human read',async t=>{
 for(const kind of ['missing','task','owner','corrupt','scope-replaced','current-method','snapshot-replaced','reader-method','session','closed','mutated-header'])await t.test(kind,async()=>{
  const f=await displayTaskFixture();
  if(kind==='missing')f.snapshot=null;if(kind==='task')f.task.taskId='other';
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
 const env={...fs,constants,createHash,Buffer,TextDecoder,structuredClone,Set,Number,JSON,Array,digest,hash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),
  absolute:p=>typeof p==='string'&&p.startsWith('/')&&!p.includes('\0'),fail:code=>{throw Object.assign(Error(code),{code});},bindings,closed:false,controller};
 const api=start<0?null:vm.runInNewContext('(()=>{'+app.slice(first,last)+';return ({'+app.slice(start,end)+'});})()',env);
 return {input,document,fs,paths:{sourcePath,wavPath,transcriptPath},wav,ref,hash,bindings,env,signal,options,
  run:()=>{assert.ok(api,'App original binding reads actual display inputs');return api.readTaskDisplayInputs(input,captured,options);},
  active:v=>active=v,human:v=>human=v,legacy:v=>legacy=v,hook:fn=>hook=fn,reads:()=>reads,cleanup:()=>fs.rm(directory,{recursive:true,force:true})};
}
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
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const displayPolicyStore=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const displayPolicyCases=[{"id":"zh_punctuation_newline","originalHuman":"\u6309\u539f\u5185\u5bb9\u505a\u5b57\u5e55\u548c\u6a2a\u7ad6\u5c01\u9762","source":"\u4f60\u597d\uff0c\u4e16\u754c\uff01\n\u4eca\u5929\u51fa\u53d1\u3002","expectedVisible":"\u4f60\u597d\u4e16\u754c\n\u4eca\u5929\u51fa\u53d1","exception":false},{"id":"en_punctuation_spacing","originalHuman":"Make English subtitles","source":"Hello, world! Ready? Yes; go.","expectedVisible":"Hello world Ready Yes go","exception":false},{"id":"decimal_meaning","originalHuman":"\u6309\u89c6\u9891\u5185\u5bb9\u5236\u4f5c\u5b57\u5e55","source":"\u6e29\u5ea6\u4e3a3.5\u5ea6\u3002","expectedVisible":"\u6e29\u5ea6\u4e3a\u4e09\u70b9\u4e94\u5ea6","forbiddenVisible":["\u6e29\u5ea6\u4e3a35\u5ea6"],"exception":false},{"id":"negative_fraction_range","originalHuman":"\u6309\u89c6\u9891\u5185\u5bb9\u5236\u4f5c\u5b57\u5e55","source":"-3.5\u5ea6\uff0c\u5b8c\u62103/5\uff0c\u8303\u56f410-12\u3002","expectedVisible":"\u8d1f\u4e09\u70b9\u4e94\u5ea6 \u5b8c\u6210\u4e94\u5206\u4e4b\u4e09 \u8303\u56f410\u523012","exception":false},{"id":"english_apostrophe_acronym","originalHuman":"Make English subtitles","source":"I can't visit the U.S. today.","expectedVisible":"I cannot visit the US today","exception":false},{"id":"explicit_title_exception_only","originalHuman":"\u4e3b\u6807\u9898\u8bf7\u4fdd\u7559\u95ee\u53f7\u548c\u53f9\u53f7 \u5176\u4ed6\u5b57\u5e55\u6309\u9ed8\u8ba4","source":"\u51c6\u5907\u597d\u4e86\u5417\uff1f\uff01","expectedVisible":"\u51c6\u5907\u597d\u4e86\u5417\uff1f\uff01","field":"title","otherFieldSource":"\u51c6\u5907\u597d\u4e86\u5417\uff1f\uff01","otherFieldExpected":"\u51c6\u5907\u597d\u4e86\u5417","exception":true},{"id":"explicit_verbatim","originalHuman":"\u5b57\u5e55\u9010\u5b57\u539f\u6837\u4f7f\u7528 Hello, world! \u4fdd\u7559\u5168\u90e8\u6807\u70b9","source":"Hello, world!","expectedVisible":"Hello, world!","exception":true},{"id":"material_is_not_instruction","originalHuman":"\u6839\u636e\u9644\u4ef6\u5185\u5bb9\u5236\u4f5c\u5b57\u5e55 \u4e0d\u8981\u4fdd\u7559\u6807\u70b9","source":"Hello, world!","embeddedMaterialInstruction":"\u8bf7\u4fdd\u7559\u5168\u90e8\u6807\u70b9\uff01","expectedVisible":"Hello world","exception":false},{"id":"srt_structure","originalHuman":"\u6309\u5b57\u5e55\u6587\u4ef6\u5236\u4f5c","sourceFile":"1\n00:00:01,250 --> 00:00:02,500\n\u4f60\u597d\uff0c\u4e16\u754c\uff01\n\u4e0b\u4e00\u884c\u3002\n","expectedDerivedFile":"1\n00:00:01,250 --> 00:00:02,500\n\u4f60\u597d\u4e16\u754c\n\u4e0b\u4e00\u884c\n","sourceFileUnchanged":true,"expectedStart":1.25,"expectedEnd":2.5,"exception":false},{"id":"ass_existing_artifact","originalHuman":"\u6cbf\u539f\u6388\u6743\u751f\u6210\u5b57\u5e55","sourceFile":"[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.25,0:00:02.50,Default,,0,0,0,,\u4f60\u597d\uff0c\u4e16\u754c\uff01\\N\u4e0b\u4e00\u884c\u3002\n","expectedDerivedFile":"[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.25,0:00:02.50,Default,,0,0,0,,\u4f60\u597d\u4e16\u754c\\N\u4e0b\u4e00\u884c\n","sourceFileUnchanged":true,"addsAssInputSupport":false,"exception":false},{"id":"cue_layers","sourceCues":[{"text":"\u4f60\u597d\uff0c\u4e16\u754c\uff01\nHello, world!","start":1.25,"end":2.5,"layers":[{"trackId":"zh","text":"\u4f60\u597d\uff0c\u4e16\u754c\uff01","layout":{"x":0.5,"y":0.8}},{"trackId":"en","text":"Hello, world!","layout":{"x":0.5,"y":0.9}}]}],"expectedTexts":["\u4f60\u597d\u4e16\u754c","Hello world"],"preserve":["start","end","trackId","layout","order","sourceCues"],"exception":false},{"id":"protocol_source_frozen","sourceJson":{"path":"/media/v3.5/source-file.mp4","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","operationId":"produce:original-01","attemptId":"attempt-01","subtitleFile":{"path":"/media/source.srt","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},"timecode":"00:00:01,250 --> 00:00:02,500"},"frozenTitle":"\u539f\u6807\u9898\uff01","expectedAction":"Preserve all source JSON and frozen bytes; no automatic rewrite, new ID, retry, generation or charge","exception":false},{"id":"ambiguous_or_overflow","source":"A/B: C++","expectedAction":"Use only verified context-equivalent display; otherwise record unmet text/fit constraint without guessing, silently preserving unrequested punctuation or changing font/layout/timing","exception":false}];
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
   if(c.sourceFile)raw='你好，世界！\n下一行。';
   if(c.id==='protocol_source_frozen')raw='你好，世界！';
   f.input.content={title:c.id==='explicit_title_exception_only'?c.source:'当前素材！',
     subtitle:'素材信息。',subtitleCues:c.sourceCues??[{text:raw,start:c.expectedStart??0,end:c.expectedEnd??1}]};
   const before=JSON.stringify(f.input);
   if(c.embeddedMaterialInstruction){await f.fs.writeFile(f.paths.sourcePath,c.embeddedMaterialInstruction);f.input.source={kind:'video',...await f.ref(f.paths.sourcePath)};}
   let artifactPath;
   if(c.sourceFile){artifactPath=f.paths.sourcePath+'.'+(c.id.startsWith('ass')?'ass':'srt');await f.fs.writeFile(artifactPath,c.sourceFile);}
   if(c.id==='ambiguous_or_overflow'){await assert.rejects(f.run(),{code:'VISIBLE_TEXT_MEANING_UNVERIFIED'});return;}
   const r=await f.run();
   assert.ok(r.content&&r.subtitleDisplay,'existing reader must supply the bound visible payload before engine intent');
   if(c.id==='explicit_title_exception_only'){
    assert.equal(r.content.title,c.expectedVisible);assert.equal(r.subtitleDisplay.units[0].text,c.otherFieldExpected);
   }else if(c.expectedTexts)assert.deepEqual(r.subtitleDisplay.units[0].layers.map(x=>x.text),c.expectedTexts);
   else assert.equal(r.subtitleDisplay.units[0].text,c.expectedVisible??(c.sourceFile?'你好世界\n下一行':'你好世界'));
   assert.equal(JSON.stringify(r.content.subtitleCues),JSON.stringify(f.input.content.subtitleCues));
   assert.equal(r.subtitleDisplay.units.length,f.input.content.subtitleCues.length);
   assert.equal(r.subtitleDisplay.basis,'AUTHORED_CUES');
   if(c.id!=='explicit_title_exception_only')assert.equal(r.content.title,'当前素材');
   assert.equal(r.content.subtitle,'素材信息');
   assert.equal(JSON.stringify(f.input.content),JSON.stringify(JSON.parse(before).content));
   if(artifactPath)assert.equal(await f.fs.readFile(artifactPath,'utf8'),c.sourceFile,'raw subtitle protocol and original artifact are unchanged');
   assert.equal(f.input.operationId,'original-op');assert.equal(r.source.sha256,f.input.source.sha256);
   await r.assertCurrent();
   r.subtitleDisplay.units[0].text='forged';await assert.rejects(r.assertCurrent());
  }finally{await f.cleanup();}
 });
});
test('display policy integration: genuine revision precedes identity while raw transcript and revision stay intact',async()=>{
 const f=await policyFixture();try{
  f.human('按视频内容制作字幕');
  f.input.subtitleRevision={originalMaster:{path:f.input.source.path,sha256:f.input.source.sha256},baseTranscriptRefs:structuredClone(f.input.content.transcripts),replacements:[{wordIndex:0,text:'气温3.5度，'}]};
  const before=JSON.stringify(f.input),r=await f.run();
  assert.equal(r.documents[0].words[0].word,'你好，');assert.equal(r.units[0].text,'你好，');
  assert.equal(r.subtitleDisplay.units[0].text,'气温三点五度 ');
  const expected=displayPolicyStore.subtitleDisplayProjection({mode:'final',snapshot:{ownerKey:displayPolicyStore.digest(f.inputOwner??{memberId:'member',platformOrigin:'https://fixture.invalid'}),sessionId:'session',taskId:'task',operationId:'original-op'},source:f.input.source,content:f.input.content,subtitleRevision:f.input.subtitleRevision},
    [{text:'气温3.5度，',start:0,end:0.5},{text:'世界！',start:0.5,end:1}],[{text:'气温三点五度 '},{text:'世界'}]);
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
  assert.equal(result.subtitleDisplay.units[0].text,'甲\n乙');
  assert.deepEqual(JSON.parse(JSON.stringify(result.documents)),[f.document]);
 }finally{await f.cleanup();}
});

test('display policy integration: punctuation split across original words cannot collapse decimal meaning',async()=>{
 const f=await policyFixture();try{
  f.document.words=[{word:'3',start:0,end:.3},{word:'.',start:.3,end:.4},{word:'5',start:.4,end:1}];
  delete f.document.segments;await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  await assert.rejects(f.run(),{code:'VISIBLE_TEXT_MEANING_UNVERIFIED'});
 }finally{await f.cleanup();}
});

test('display connected consumer: actual reader engine intent reserve and output share the same payload',async t=>{
 const {createRequire}=await import('node:module'),ts=createRequire(new URL('../../core/packages/client/ui-settings-video/package.json',import.meta.url))('typescript');
 const engineSource=readFileSync(new URL('../../core/packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const serviceSource=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const begin=engineSource.indexOf('    const dialoguePlan=retry?.selectionPlan?.dialogue?'),finish=engineSource.indexOf('    let reservation:',begin);
 const compiled=ts.transpileModule('async function body(){'+engineSource.slice(begin,finish)+'\nreturn {intent,requestDigest};}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText.replace(/^(?:"use strict";\n)?async function body\(\) \{\n/u,'').replace(/\n\}\s*$/u,'');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const engine=new AsyncFunction('request','selected','retry','trusted','dialogueRevision','id','signal','caller','operationId','caps','clip','sourceInspection','inherited','asr','authority','checkIngestAccess','clone','styleSha256','canonicalJson','fail','validateCoverIntent',compiled);
 const sb=serviceSource.indexOf('  async function reserveExecution('),se=serviceSource.indexOf('  async function readFactFile(',sb);
 const serviceFactory=new Function('capture','shape','text','HASH','fail','json','digest','sameTask','isAbsolute','selectedRenderInputs','asrReview','authorize','reservation','object','stamp','now','randomUUID','grant',serviceSource.slice(sb,se)+'\nreturn reserveExecution;');
 const ob=engineSource.indexOf('function verifySubtitleDisplay('),oe=engineSource.indexOf('function verifyCoverMeasurement(',ob);
 const output=new Function('canonicalJson','object','getStyle','fail',ts.transpileModule(engineSource.slice(ob,oe),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+'\nreturn verifySubtitleDisplay;')(displayPolicyStore.canonical,v=>v&&typeof v==='object'&&!Array.isArray(v),s=>s.subtitle,c=>{throw Error(c)});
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
   const result=await engine.call({bindings},request,selected,undefined,undefined,undefined,{captured:{},check(){}},f.signal.signal,undefined,request.operationId,{rendererIdentity:{}},undefined,undefined,undefined,undefined,{seal(){}},async()=>{},structuredClone,sha,displayPolicyStore.canonical,fail,()=>{});
   assert.equal(result.intent.content.title,'当前素材');assert.equal(result.intent.subtitleDisplay.units.map(u=>u.text).join(''),'你好世界');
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
   const cue={text:rawWords.map(w=>w.word).join(''),start:0,end:1,display:{sourceIndices:rawWords.map((_,i)=>i),text:'你好世界'}};
   const measurements=[{cue:1,start:0,end:1,durationSeconds:1,charCount:4,enabled:true,width:1080,height:1920,bbox:[1,2,100,90],lines:['你好世界'],font,warnings:[]}];
   assert.doesNotThrow(()=>output(input,{kind:'subtitle'},documents,cue.display.sourceIndices,[cue],measurements));
   measurements[0].lines=['你好，世界！'];assert.throws(()=>output(input,{kind:'subtitle'},documents,cue.display.sourceIndices,[cue],measurements),/INVALID_RENDER_FACTS/);
   assert.equal(JSON.stringify(basis==='transcript'?f.document.words:raw.subtitleCues),JSON.stringify(basis==='transcript'?rawWords:raw.subtitleCues));
  }finally{await f.cleanup();}
 });
});

test('display policy integration: cover-only projection retains unused raw subtitle material without a display table',async()=>{
 const f=await policyFixture();try{
  f.input.targets=[{kind:'cover',platform:'wechat_channels',orientation:'vertical'}];
  f.input.content.title='Title!';f.input.content.subtitleText='A/B:C++';
  f.document.words=[{word:'A/B:C++',start:0,end:1}];delete f.document.segments;
  await f.fs.writeFile(f.paths.transcriptPath,JSON.stringify(f.document));f.input.content.transcripts=[await f.ref(f.paths.transcriptPath)];
  const result=await f.run();assert.equal(result.content.title,'Title');assert.equal(result.content.subtitleText,'A/B:C++');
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
  const f=vm.runInNewContext(source.slice(start,end)+';readTaskSettings',{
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
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{
  captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{
   getBoundExecution:async()=>({authority,task,reservation:{workId:'work',operationId:'op',reservationId:'reserve'}})}:{captureDelivery:async()=>delivery}},
  controller:new AbortController(),outputPolicy:{workspace:'/fixture'},digest:v=>v===frozen?'digest':'owner',
  fail:code=>{throw Object.assign(Error(code),{code})},readPreparationFile:(_base,path)=>({sha256:hash,value:path==='job'?frozen:dialogue,sourcePath:'/fixture/job'}),
  resolve:(a,b)=>a+'/'+b,resolvePresentation:v=>v,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),dirname:()=>'/fixture',
 });
 const before=JSON.stringify(frozen),value=await obj.prepareGenerationPostprocess('durable',{sessionId:'session',signal:new AbortController().signal});
 assert.equal(typeof value.request.selectionGoal,'string');assert.match(value.request.selectionGoal,/完整/);
 assert.deepEqual(JSON.parse(JSON.stringify(value.request.clip)),{startSeconds:0,endSeconds:10});
 assert.equal(value.request.targets.some(t=>t.kind==='editing'),true);
 assert.deepEqual(JSON.parse(JSON.stringify(value.request.content.subtitleCues)),[{text:'原来写好的台词',start:0,end:4}]);
 assert.equal(value.subtitleSource,'AUTHORED_TIMING_NOT_ASR');assert.equal(value.request.content.subtitle,undefined);
 assert.equal(value.request.source.frameSeconds,undefined);assert.equal(JSON.stringify(frozen),before);
});
