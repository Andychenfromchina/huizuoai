import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createLoopGuard} from '../../app/agent-host/lib/loop-guard.mjs';

// Same guard used by agent/pre-step and tools/pre-execute; no Host/profile/network.
const bind = (g, sid, key = 'human-task-1', progress = []) => g.observeTask?.(sid, {key, progress});
test('R68: trusted task with real progress runs past sixty model steps', () => {
  const g = createLoopGuard(); bind(g, 's');
  for (let n = 1; n <= 80; n++) {
    bind(g, 's', 'human-task-1', Array.from({length:n}, (_,i) => 'prepared-source-'+i));
    g.step('s');
    assert.equal(g.check('s', 'produce_video', {title:'original'}), null, 'progressful step '+n);
    assert.equal(g.stepDecision?.('s') ?? null, null);
  }
});
test('R68: legacy task keeps the existing fixed step budget', () => {
  const g = createLoopGuard();
  for (let n=0;n<61;n++) g.step('s');
  assert.equal(g.check('s','produce_video',{})?.code, 'TASK_STEP_BUDGET_EXHAUSTED');
});
test('R68: changed arguments cannot reset repeated no-progress failures', () => {
  const g = createLoopGuard(); bind(g,'s');
  for(let n=0;n<3;n++) g.record('s','produce_video',{title:'variation-'+n},'RENDER_TIMEOUT');
  assert.equal(g.check('s','produce_video',{title:'variation-4'})?.code, 'LOOP_STOPPED');
  assert.equal(g.check('s','task_status',{}), null, 'original status remains readable');
  assert.equal(g.check('s','publish',{}), null, 'independent family is not blocked');
});
test('R68: successful reads and repeated evidence do not count as progress', () => {
  const g=createLoopGuard();bind(g,'s','human-task-1',['prepared-source-1']);
  for(let n=0;n<61;n++){g.step('s');g.record('s','task_status',{nonce:n},null);bind(g,'s','human-task-1',['prepared-source-1']);}
  assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
  assert.equal(g.check('s','task_status',{}),null);
  assert.equal(g.stepDecision?.('s')?.code,'TASK_NO_PROGRESS');
});
test('R68: no-progress wall time is bounded and does not release an external claim', () => {
  let at=1000;const g=createLoopGuard({now:()=>at});bind(g,'s');
  at+=600000;g.step('s');
  assert.equal(g.check('s','seedance_generate',{jobPath:'original'})?.code,'TASK_NO_PROGRESS');
  assert.equal(g.check('s','task_status',{jobId:'original'}),null);
});
test('R68: stop denies pending writes and human continue cannot erase the same task stop', () => {
  const g=createLoopGuard();bind(g,'s');g.stop?.('s');
  g.humanMessage('s');bind(g,'s');g.step('s');
  assert.equal(g.check('s','publish',{})?.code,'TASK_STOPPED');
  assert.equal(g.check('s','task_status',{}),null);
  bind(g,'s','human-task-2');assert.equal(g.check('s','produce_video',{}),null);
});
test('R68: another session and task have separate progress and stop state', () => {
  const g=createLoopGuard();bind(g,'a');bind(g,'b');g.stop?.('a');
  assert.equal(g.check('b','produce_video',{}),null);
  assert.equal(g.check('a','produce_video',{})?.code,'TASK_STOPPED');
});
test('R68: model-shaped arguments never activate trusted mode', () => {
  const g=createLoopGuard();
  for(let n=0;n<61;n++)g.step('s');
  assert.equal(g.check('s','produce_video',{mode:'one-sentence',execution:{mode:'one-sentence'}})?.code,'TASK_STEP_BUDGET_EXHAUSTED');
});

// Exercise the ordinary detail proofreading branch, preserving its live authority checks.
// This reuses the repo's source-bound method-fixture approach in recovery-authority.test.mjs.
function proofreadDetail() {
  const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
  const start=source.indexOf("      else if(includes('proofreading')&&!work.legacy");
  const end=source.indexOf("      if(request.projection==='proofreading')",start);
  assert.ok(start>=0&&end>start);
  const body=source.slice(start,end).replace(/^\s*else if/,'if');
  let accessCreated=0,checked=0,revoked=false;
  const access={check(){if(revoked)throw Error('REVOKED');},async assertCurrent(){checked++;this.check();}};
  const value={proofread:{}},selected={kind:'produce'},work={legacy:false};
  const auth={captured:{},bindings:{async proofreadWork(_bound,options){await options.assertCurrent();return{sourceSha256:'a'.repeat(64),transcriptSha256s:['b'.repeat(64)],words:[]};}}};
  const run=vm.runInNewContext('(async()=>{'+body+'})',{
    includes:()=>true,work,selected,auth,caller:undefined,signal:new AbortController().signal,value,
    detailAccess:access,makeAccess(){accessCreated++;return access;},readOnlySourceAuthority:async()=>access,
    mediaArtifactAuthority:()=>()=>access.check(),privateBound:()=>({}),shape:()=>{},HASH:/^[0-9a-f]{64}$/,text:x=>typeof x==='string',
    json:structuredClone,fail:code=>{throw Error(code);}
  });
  return{run,value,created:()=>accessCreated,checks:()=>checked,revoke:()=>{revoked=true;}};
}
test('R68: card proofreading reuses the already verified detail access',async()=>{
 const f=proofreadDetail();await f.run();assert.equal(f.created(),0,'no second full publication verification within same detail');
 assert.equal(f.value.proofread.state,'available');assert.ok(f.checks()>=2);
});
test('R68: reused detail access still fails closed on revocation',async()=>{
 const f=proofreadDetail();f.revoke();await assert.rejects(f.run(),/REVOKED/);
});

test('R68: nonfinite configuration cannot make trusted task unbounded',()=>{
 const g=createLoopGuard({budget:Infinity,limit:Infinity});bind(g,'s');
 for(let n=0;n<61;n++)g.step('s');
 assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
 const h=createLoopGuard({limit:Infinity});bind(h,'s');
 for(let n=0;n<3;n++)h.record('s','produce_video',{n},'RENDER_TIMEOUT');
 assert.equal(h.check('s','produce_video',{})?.code,'LOOP_STOPPED');
});
test('R68: observed fresh progress cannot revive an already expired task',()=>{
 let at=1;const g=createLoopGuard({now:()=>at});bind(g,'s');
 at+=600000;bind(g,'s','human-task-1',['late-fact']);
 assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
});
test('R68: failures in another family cannot be erased by unrelated progress',()=>{
 const g=createLoopGuard();bind(g,'s');
 for(let n=0;n<3;n++)g.record('s','produce_video',{n},'RENDER_TIMEOUT');
 bind(g,'s','human-task-1',['publish:verified-result']);
 assert.equal(g.check('s','produce_video',{})?.code,'LOOP_STOPPED');
 assert.equal(g.check('s','publish',{}),null);
});


const originalTask={sessionId:'s',taskId:'t'};
const preparation=(count=1)=>({task:originalTask,operationId:'op',attemptId:'a'+count,status:'FAILED',processSettled:true,canRetry:true,
 recovery:{action:'retryInference'},attempts:Array.from({length:count},(_,i)=>({attemptId:'a'+(i+1),operationId:'op',status:'FAILED',processSettled:true}))});
const recoveryInput=(count=1)=>({preparation:preparation(count),task:originalTask,operationId:'op',startedAt:1000,at:2000,requests:[]});
test('R68: local recovery includes initial attempt in its three-attempt limit',()=>{
 assert.equal(taskRecord.localRecoveryDecision(recoveryInput(1)).allowed,true);
 assert.equal(taskRecord.localRecoveryDecision(recoveryInput(2)).allowed,true);
 assert.equal(taskRecord.localRecoveryDecision(recoveryInput(3)).code,'LOCAL_RECOVERY_EXHAUSTED');
});
test('R68: local recovery refuses expired, unknown, active, changed and adopted inputs',()=>{
 for(const change of [
  {at:601000},{preparation:{...preparation(),processSettled:false}},{preparation:{...preparation(),status:'UNKNOWN'}},
  {preparation:{...preparation(),canRetry:false}},{preparation:{...preparation(),hostAdopted:true}},
  {task:{sessionId:'other',taskId:'t'}},{operationId:'other'},{startedAt:NaN},
  {requests:[{state:'UNKNOWN',attemptId:'a1',operationId:'op'}]}])
  assert.equal(taskRecord.localRecoveryDecision({...recoveryInput(),...change}).allowed,false,JSON.stringify(change));
});
test('R68: pending recovery reservation consumes capacity before another dispatch',()=>{
 const i=recoveryInput();i.requests=[{state:'REQUESTED',attemptId:'a1',operationId:'op'}];
 assert.equal(taskRecord.localRecoveryDecision(i).allowed,false);
 i.requests=[{state:'SETTLED',attemptId:'a1',operationId:'op'},{state:'SETTLED',attemptId:'a2',operationId:'op'}];
 assert.equal(taskRecord.localRecoveryDecision(i).code,'LOCAL_RECOVERY_EXHAUSTED');
});
test('R68: external verification window expiry preserves original identity and unknown claim',()=>{
 const original={id:'original-remote-id',state:'UNKNOWN',claim:'CONSUMED'},bytes=JSON.stringify(original);
 assert.equal(taskRecord.originalQueryDecision({startedAt:1000,at:300999}).allowed,true);
 assert.equal(taskRecord.originalQueryDecision({startedAt:1000,at:301000}).allowed,false);
 assert.equal(JSON.stringify(original),bytes);
});
test('R68: progress excludes timestamps, call ids, read results and new model arguments',()=>{
 const r=taskRecord.emptyRecord('s');r.pipelines.p={id:'p',kind:'produce',data:{args:{title:'a'}},steps:[{stage:'read',name:'video_settings',state:'DONE',callId:'1'}]};
 const before=taskRecord.taskProgressFacts(r,['p']);r.updatedAt='later';r.pipelines.p.data.args.title='b';r.pipelines.p.steps[0].callId='2';
 assert.deepEqual(taskRecord.taskProgressFacts(r,['p']),before);
 r.pipelines.p.steps.push({stage:'render',state:'DONE'});r.pipelines.p.data.version=1;r.pipelines.p.data.workId='w';r.pipelines.p.data.video='/out/final.mp4';
 assert.ok(taskRecord.taskProgressFacts(r,['p']).length>before.length);
 const done=taskRecord.taskProgressFacts(r,['p']);r.pipelines.q=structuredClone(r.pipelines.p);r.pipelines.q.id='q';
 assert.deepEqual(taskRecord.taskProgressFacts(r,['p','q']),done,'renamed pipeline is not new progress');
});
test('R68: stop persists a local barrier without rewriting remote or failure evidence',()=>{
 const r=taskRecord.emptyRecord('s');r.pipelines.p={id:'p',kind:'seedance',status:'RUNNING',data:{task:originalTask,durableJobId:'remote-original',lastError:{code:'PROVIDER_UNKNOWN'},postprocess:{state:'SOURCE_DELIVERED'}},steps:[{stage:'execute',state:'STARTED'}]};
 const old=structuredClone(r.pipelines.p),at='2026-10-23T12:00:00.000Z';
 taskRecord.markTaskStopped(r,['p'],at);assert.equal(r.pipelines.p.data.stop.localBarrierAt,at);
 assert.equal(r.pipelines.p.status,old.status);assert.deepEqual(r.pipelines.p.data.lastError,old.data.lastError);
 assert.deepEqual(r.pipelines.p.steps,old.steps);assert.equal(r.pipelines.p.data.stop.remoteAccepted,false,'unknown submit is not confirmed acceptance');
 assert.equal(r.pipelines.p.data.durableJobId,'remote-original');
 taskRecord.markTaskStopped(r,['p'],'2026-10-23T12:01:00.000Z');assert.equal(r.pipelines.p.data.stop.requestedAt,at);
});
test('R68: report preserves UNKNOWN, skips failed dependents and retains independent success',()=>{
 const r=taskRecord.emptyRecord('s');
 r.pipelines={
  a:{id:'a',kind:'produce',status:'NEEDS_ATTENTION',data:{task:originalTask,lastError:{code:'ASR_FAILED',retryable:false}},steps:[]},
  b:{id:'b',kind:'publish',status:'PENDING',data:{task:originalTask,dependsOn:['a']},steps:[]},
  c:{id:'c',kind:'produce',status:'DONE',data:{task:originalTask,workId:'wc',version:1,video:'/out/c.mp4'},steps:[]},
  d:{id:'d',kind:'seedance',status:'RUNNING',data:{task:originalTask,durableJobId:'original'},steps:[{stage:'execute',state:'STARTED'}]}
 };
 const bytes=JSON.stringify(r),report=taskRecord.taskExecutionReport(r,{task:originalTask,pipelineIds:['a','b','c','d'],defaultsRevision:'r'});
 assert.equal(report.status,'PARTIAL');assert.equal(report.items.find(x=>x.id==='a').state,'FAILED');
 assert.equal(report.items.find(x=>x.id==='b').state,'SKIPPED');assert.equal(report.items.find(x=>x.id==='b').reasonCode,'TASK_DEPENDENCY_FAILED');
 assert.equal(report.items.find(x=>x.id==='c').state,'SUCCEEDED');assert.equal(report.items.find(x=>x.id==='d').state,'UNKNOWN');
 assert.equal(report.items.find(x=>x.id==='d').originalRequestId,'original');
 assert.equal(report.items.find(x=>x.id==='d').cost.amountUnits,null);assert.equal(JSON.stringify(r),bytes);
});

import {registerHooks} from 'node:module';
import {rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const taskRecord = await import('../../app/agent-host/lib/task-record.mjs');
async function nativeHost(t,{tamper=false}={}) {
 const {loadHost,createWorld,createHost,SESSION,OWNER}=await import('./helpers/pipeline-fake-host.mjs');
 const {sessionHandle}=await import('../../app/agent-host/lib/telemetry.mjs');
 const {createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld(),h=createHost(mod,world);
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const session=h.ctx.sessions.get(SESSION),agent={id:'employee',session},sid=sessionHandle(SESSION),ownerKey=mod.settings.sha256(OWNER);
 const execution=mod.settings.captureTaskExecution({agent},{sessionAuthority:createArkSessionAuthority(h.ctx,'/ws'),ownerKey,
   settings:{enabled:true,revision:'a'.repeat(64),revocationRevision:0,publication:{platforms:[],visibility:[]}}});
 const snapshot=mod.settings.buildTaskSettingsSnapshot({task:{sessionId:SESSION,sessionHandle:sid,pipelineId:'p',taskId:'local-task-1'},capturedBy:'produce_video',ownerKey,
   read:{styles:world.styles,fonts:world.fonts,defaultsRevision:world.revision()},execution});
 const rec=mod.records.emptyRecord(sid);
 rec.settingsSnapshots={p:structuredClone(snapshot)};
 rec.pipelines.p={id:'p',kind:'produce',status:'RUNNING',data:{settingsSnapshot:{sha256:snapshot.sha256},task:{sessionId:SESSION,taskId:'local-task-1'}},steps:[]};
 if(tamper)rec.settingsSnapshots.p.edit.defaultsRevision='forged';
 assert.equal(h.records.save(sid,rec),true);
 mod.index.apply(h.ctx,{userData:h.userData,pipelines:'off',catalog:'off',telemetry:{enabled:false}});
 const before=world.handlers['agent/pre-step'].at(-1),pretool=world.handlers['tools/pre-execute'].at(-1),controller=new AbortController();
 return{h,world,agent,sid,rec,controller,before,pretool,mod};
}
test('R68: native user abort persists barrier with telemetry off and blocks nested next dispatch',async t=>{
 const f=await nativeHost(t);
 const entered=await f.before({agent:f.agent,step:1,messages:[],signal:f.controller.signal},async()=>({kind:'enter'}));
 assert.equal(entered.kind,'enter');f.controller.abort({kind:'user'});
 const restored=f.mod.records.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid);
 assert.ok(restored.pipelines.p.data.stop?.localBarrierAt,'stop is persisted without waiting for turn-stopping');
 let dispatched=0;const reply=await f.pretool({agent:f.agent,name:'video_settings_render',arguments:{},parent:{},signal:new AbortController().signal},async()=>{dispatched++;return{kind:'allow'};});
 assert.equal(reply.info?.code,'TASK_STOPPED');assert.equal(dispatched,0);
 f.h.human('继续');const same=await f.pretool({agent:f.agent,name:'produce_video',arguments:{}},async()=>({kind:'allow'}));
 assert.equal(same.info?.code,'TASK_STOPPED');
 f.h.human('请开始另一个剪辑任务');const fresh=await f.pretool({agent:f.agent,name:'produce_video',arguments:{}},async()=>({kind:'allow'}));
 assert.equal(fresh.kind,'allow');
});
test('R68: changed stored execution hash fails closed at actual Host pre-execute',async t=>{
 const f=await nativeHost(t,{tamper:true});let dispatched=0;
 const reply=await f.pretool({agent:f.agent,name:'produce_video',arguments:{}},async()=>{dispatched++;return{kind:'allow'};});
 assert.equal(reply.kind,'deny');assert.equal(dispatched,0);
});

test('R68: a settled earlier transcription still counts toward the local recovery budget',()=>{
 const i=recoveryInput(2);i.preparation.attempts[0].status='TRANSCRIBED_NOT_QC';
 assert.equal(taskRecord.localRecoveryDecision(i).allowed,true);
 assert.equal(taskRecord.localRecoveryDecision(i).attempts,2);
});
test('R68: legacy local job identity is not reported as remote acceptance',()=>{
 const r=taskRecord.emptyRecord('s');
 r.ark['job-path']={providerTaskId:'local-task',localJobId:'local-task'};
 r.pipelines.p={id:'p',kind:'seedance',data:{jobPath:'job-path',taskId:'local-task'},steps:[]};
 taskRecord.markTaskStopped(r,['p'],'2026-10-23T12:00:00.000Z');
 assert.equal(r.pipelines.p.data.stop.remoteAccepted,false);
});
test('R68: restored native user abort blocks same-task writes even without a saved task stop',async t=>{
 const f=await nativeHost(t);
 f.agent.session.snapshotEvents().push({type:'turn/end',seq:3,time:1500,data:{turn:1,reason:{kind:'aborted',reason:{kind:'user'}}}});
 f.mod.index.apply(f.h.ctx,{userData:f.h.userData,pipelines:'off',catalog:'off',telemetry:{enabled:false}});
 const pretool=f.world.handlers['tools/pre-execute'].at(-1);
 const decision=await pretool({agent:f.agent,name:'produce_video',arguments:{}},async()=>({kind:'allow'}));
 assert.equal(decision.info?.code,'TASK_STOPPED');
 const restored=f.mod.records.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid);
 assert.equal(restored.pipelines.p.data.stop.requestedAt,'1970-01-01T00:00:01.500Z');
});
function reportDetail({basic=false,changeReport,revokedAfterRead=false}={}) {
 const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const start=source.indexOf("      if(includes('progress')&&typeof auth.bindings.readTaskReport==='function')");
 const end=source.indexOf("      if(includes('readiness'))value.readiness=",start);
 assert.ok(start>=0&&end>start,'Host report projection exists');
 let revoked=false,calls=0;const value={},task={sessionId:'s',taskId:'t'};
 const report={schema:'huizuo-task-report.v1',task:structuredClone(task),items:[{workId:'w',version:1}]};
 changeReport?.(report);
 const run=vm.runInNewContext('(async()=>{'+source.slice(start,end)+'})',{
  includes:()=>!basic,auth:{captured:{},bindings:{async readTaskReport(){calls++;revoked=revokedAfterRead;return report;}}},
  detailAccess:{async assertCurrent(){if(revoked)throw Error('REVOKED');}},
  work:{task,workId:'w'},selected:{version:1},caller:undefined,signal:undefined,value,HASH:/^[a-f0-9]{64}$/,json:structuredClone,fail:code=>{throw Error(code);}
 });
 return{run,value,calls:()=>calls};
}
test('R68: basic cards do not read task reports, progress checks original work/version',async()=>{
 const basic=reportDetail({basic:true});await basic.run();assert.equal(basic.calls(),0);
 const full=reportDetail();await full.run();assert.equal(full.value.taskReport.items[0].workId,'w');
 for(const changeReport of [r=>r.task.taskId='other',r=>r.items[0].version=2,r=>r.items[0].workId='other']){
  const invalid=reportDetail({changeReport});await assert.rejects(invalid.run(),/TASK_REPORT_BINDING_INVALID/);
 }
});
test('R68: report loading preserves live revocation check after read',async()=>{
 const f=reportDetail({revokedAfterRead:true});await assert.rejects(f.run(),/REVOKED/);
 assert.equal(f.value.taskReport,undefined);
});

test('R68: actual index and pipeline finish an eighty-page task beyond the legacy model step cap',async t=>{
 const {loadHost,createWorld,createHost,SESSION}=await import('./helpers/pipeline-fake-host.mjs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),w=createWorld({pages:80}),h=createHost(mod,w,{text:'剪辑这个视频，只出片，不发布'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const defaults={enabled:true,revision:'a'.repeat(64),revocationRevision:0,materials:{directory:'/materials',permissionRef:null},
  output:{directory:null,permissionRef:null},accounts:[],budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
  publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false};
 const execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name==='video_settings'&&input.arguments?.request?.action==='read'&&result.value){
   result.value.taskDefaults=structuredClone(defaults);result.content=[{type:'text',text:JSON.stringify(result.value)}];
  }return result;
 };
 mod.index.apply(h.ctx,{userData:h.userData,workspace:'/ws',writeFile:async()=>{},readFile:()=> '{}',telemetry:{enabled:false}});
 const before=w.handlers['agent/pre-step'].at(-1),pretool=w.handlers['tools/pre-execute'].at(-1);
 const agent={id:'employee',session:h.ctx.sessions.get(SESSION)},signal=new AbortController().signal;
 let step=0;
 const call=async args=>{
  const decision=await before({agent,step:++step,messages:[],signal},async()=>({kind:'enter'}));
  assert.equal(decision.kind,'enter','actual index permits progressful step '+step);
  const exec={agent,signal,name:'produce_video',arguments:args,callId:'r68-long-'+step,token:{step}};
  const admission=await pretool(exec,async()=>({kind:'allow'}));assert.equal(admission.kind,'allow');
  return h.ctx.tools.get('produce_video').execute(args,exec);
 };
 let response=await call({source:'/materials/a.mp4',title:'fixture',selectionGoal:'保留开场'});
 while(response.action==='selectionPrepared'&&response.selection.nextOffset!==null){
  assert.ok(step<=85,'finite test guard; unexpected paging loop');
  response=await call({selectionPage:{operationId:response.selection.operationId,offset:response.selection.nextOffset}});
 }
 assert.equal(response.action,'selectionPrepared');const s=response.selection;
 response=await call({selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,
  ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场'}});
 assert.equal(response.status,'DONE',JSON.stringify(response));assert.ok(step>60);assert.equal(w.nextVersion,2,'one delivered version');
 assert.equal(w.published??0,0);
});

test('R68: trusted tasks reject a stale ask_user_question call while legacy access is unchanged',()=>{
 const trusted=createLoopGuard();bind(trusted,'s');
 assert.equal(trusted.check('s','ask_user_question',{question:'继续吗'})?.code,'TASK_QUESTION_DISABLED');
 assert.equal(createLoopGuard().check('s','ask_user_question',{question:'继续吗'}),null);
});
test('R68: actual Host blocks hidden question tool even when called from a stale nested schema',async t=>{
 const f=await nativeHost(t);let asked=0;
 for(const parent of [undefined,{}]){
  const response=await f.pretool({agent:f.agent,name:'ask_user_question',arguments:{question:'继续吗'},parent},
    async()=>{asked++;return{kind:'allow'};});
  assert.equal(response.info?.code,'TASK_QUESTION_DISABLED');
 }
 assert.equal(asked,0);
});


// Exercise the public work-service action against the existing synthetic ledger.
// Only the external native controller is faked; normal canonical test runner owns execution.
async function taskStopService(t) {
 const fs=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const root=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'r68-task-stop-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const task={sessionId:'stop-session',taskId:'stop-task'},owner={memberId:'test-member',platformOrigin:'https://member.example.test'};
 const ownerEpoch='stop-epoch',key='a'.repeat(64),ownerKey=digest(owner);
 let revoked=false,session={id:task.sessionId,cwd:root,accountOwner:owner,currentTask:{id:task.taskId}};
 const captured={accountOwner:owner,ownerEpoch,assertCurrent(){if(revoked)throw Error('REVOKED');}};
 const report={schema:'huizuo-task-report.v1',task:{...task},defaultsRevision:'revision',status:'RUNNING',stopBinding:key,stop:null,
  items:[{id:'pipeline',workId:'stop-work',version:1,state:'RUNNING',originalRequestId:'retained-remote-id',cost:{status:'UNKNOWN',amountUnits:null}}]};
 const state={report,reads:0,stops:0,effects:0,readTargets:[],stopTargets:[],afterRead:null,beforeStop:null,afterStop:null};
 const bindings={root,captureOwner:()=>captured,session:id=>id===task.sessionId?session:null,
  async readTaskReport(target,options){
   state.reads++;state.readTargets.push(structuredClone(target));await options.assertCurrent();
   const value=structuredClone(state.report);await state.afterRead?.();return value;
  },
  async stopTask(target,options){
   state.stops++;state.stopTargets.push(structuredClone(target));await options.assertCurrent();await state.beforeStop?.();
   if(state.report.stopBinding!==target.stopBinding)throw Object.assign(Error('TASK_STOP_BINDING_CHANGED'),{code:'TASK_STOP_BINDING_CHANGED'});
   state.effects++;
   state.report={...state.report,status:'STOPPED',stopBinding:null,
    stop:{requestedAt:'2026-10-23T12:00:00.000Z',localBarrierAt:'2026-10-23T12:00:00.001Z',remoteAccepted:true}};
   await state.afterStop?.();return structuredClone(state.report);
  }};
 let currentBindings=bindings;
 const store=new VideoWorkStore(join(root,'video-works'));
 await store.update(ownerKey,()=>{},ledger=>{ledger.works['stop-work']={
  workId:'stop-work',displayId:'W1',title:'fixture',createdAt:'2026-10-23T00:00:00.000Z',legacy:false,task:{...task},cwd:root,
  grants:{[task.sessionId]:{enabled:true,revision:1}},
  versions:[{version:1,kind:'make',status:'PROCESSING',operationId:'original-operation',requestDigest:'f'.repeat(64),artifacts:[]}]
 };});
 const service=createVideoWorks({getBindings:()=>currentBindings,workspaceRoot:root,
  sessionQuery:{listSessions:async()=>[],readSession:async()=>null}});
 t.after(()=>service.close());
 const request={action:'stopTask',ownerEpoch,workId:'stop-work',version:1,task:{...task},stopBinding:key};
 return {state,bindings,service,request,ownerKey,
  call:(input=request,caller,signal)=>service.call(input,caller,signal),
  mutate:fn=>store.update(ownerKey,()=>{},ledger=>fn(ledger.works['stop-work'])),
  revoke:()=>{revoked=true;},replaceBindings:()=>{currentBindings={...bindings};},
  replaceSession:value=>{session={...session,...value};}};
}
const stopCode=code=>error=>error.code===code;
test('R68 stop consumer: exact UI target returns bound report and retains original remote evidence',async t=>{
 const f=await taskStopService(t),before=structuredClone(f.request),reply=await f.call();
 assert.deepEqual(reply,{ok:true,action:'stopTask',ownerKey:f.ownerKey,ownerEpoch:before.ownerEpoch,
  result:{workId:before.workId,version:before.version,stopBinding:before.stopBinding,taskReport:f.state.report}});
 assert.equal(f.state.effects,1);assert.deepEqual(f.state.stopTargets,[{workId:before.workId,version:1,task:before.task,stopBinding:before.stopBinding}]);
 assert.deepEqual(f.state.readTargets,[{workId:before.workId,version:1,task:before.task}]);
 assert.deepEqual(f.request,before);assert.equal(reply.result.taskReport.items[0].originalRequestId,'retained-remote-id');
 assert.equal(reply.result.taskReport.items[0].cost.amountUnits,null);
});
test('R68 stop consumer: tool caller cannot invoke UI stop',async t=>{
 const f=await taskStopService(t);
 await assert.rejects(f.call(f.request,{sessionId:f.request.task.sessionId}),stopCode('UI_ONLY'));
 assert.equal(f.state.stops,0);assert.equal(f.state.reads,0);
});
test('R68 stop consumer: exact request shape, epoch, work, version and task are required',async t=>{
 for(const [label,change,code] of [
  ['epoch',r=>r.ownerEpoch='old','MEMBER_CHANGED'],
  ['extra',r=>r.authority=true,'INVALID_REQUEST'],
  ['extra task',r=>r.task.authority=true,'INVALID_REQUEST'],
  ['missing key',r=>delete r.stopBinding,'INVALID_REQUEST'],
  ['key shape',r=>r.stopBinding='invalid','INVALID_REQUEST'],
  ['version shape',r=>r.version=0,'INVALID_REQUEST'],
  ['missing work',r=>r.workId='missing','WORK_NOT_FOUND'],
  ['missing version',r=>r.version=2,'VERSION_NOT_FOUND'],
  ['other task',r=>r.task.taskId='other','TASK_STOP_BINDING_CHANGED'],
  ['other session',r=>r.task.sessionId='other','TASK_STOP_BINDING_CHANGED']
 ])await t.test(label,async t=>{
  const f=await taskStopService(t),request=structuredClone(f.request);change(request);
  await assert.rejects(f.call(request),stopCode(code));assert.equal(f.state.effects,0);assert.equal(f.state.stops,0);
 });
});
test('R68 stop consumer: legacy, inactive, stale, unavailable and foreign reports never dispatch',async t=>{
 for(const [label,change,code] of [
  ['legacy',f=>f.mutate(w=>w.legacy=true),'TASK_STOP_BINDING_CHANGED'],
  ['finished',f=>{f.state.report.status='SUCCEEDED';f.state.report.stopBinding=null;},'TASK_STOP_BINDING_CHANGED'],
  ['stale key',f=>{f.state.report.stopBinding='b'.repeat(64);},'TASK_STOP_BINDING_CHANGED'],
  ['legacy missing key',f=>{delete f.state.report.stopBinding;},'TASK_STOP_BINDING_CHANGED'],
  ['no native report',f=>{f.state.report=null;},'TASK_STOP_BINDING_CHANGED'],
  ['missing binding',f=>{delete f.bindings.stopTask;},'TASK_CONTROL_UNAVAILABLE'],
  ['foreign task',f=>{f.state.report.task.taskId='other';},'TASK_REPORT_BINDING_INVALID'],
  ['foreign version',f=>{f.state.report.items[0].version=2;},'TASK_REPORT_BINDING_INVALID'],
  ['invalid report key',f=>{f.state.report.stopBinding=12;},'TASK_REPORT_BINDING_INVALID'],
  ['foreign owner',f=>f.replaceSession({accountOwner:{memberId:'other',platformOrigin:'https://member.example.test'}}),'SESSION_NOT_OWNED'],
  ['changed cwd',f=>f.replaceSession({cwd:'/different'}),'WORKSPACE_CHANGED']
 ])await t.test(label,async t=>{
  const f=await taskStopService(t);await change(f);
  await assert.rejects(f.call(),stopCode(code));assert.equal(f.state.stops,0);
 });
});
test('R68 stop consumer: authority and ledger drift across report read reject before stop',async t=>{
 for(const [label,change,code] of [
  ['member',f=>f.revoke(),'MEMBER_CHANGED'],
  ['service',f=>f.replaceBindings(),'MEMBER_CHANGED'],
  ['controller function',f=>{f.bindings.stopTask=async()=>{};},'TASK_CONTROL_SERVICE_CHANGED'],
  ['reader function',f=>{f.bindings.readTaskReport=async()=>null;},'TASK_CONTROL_SERVICE_CHANGED'],
  ['ledger task',f=>f.mutate(w=>w.task.taskId='successor'),'TASK_STOP_BINDING_CHANGED'],
  ['version identity',f=>f.mutate(w=>w.versions[0].requestDigest='e'.repeat(64)),'EXECUTION_BINDING_CHANGED'],
  ['session owner',f=>f.replaceSession({accountOwner:{memberId:'other',platformOrigin:'https://member.example.test'}}),'SESSION_NOT_OWNED']
 ])await t.test(label,async t=>{
  const f=await taskStopService(t);f.state.afterRead=()=>change(f);
  await assert.rejects(f.call(),stopCode(code));assert.equal(f.state.stops,0);
 });
});
test('R68 stop consumer: native controller rejects successor key selected during await',async t=>{
 const f=await taskStopService(t);f.state.beforeStop=()=>{f.state.report.stopBinding='b'.repeat(64);};
 await assert.rejects(f.call(),stopCode('TASK_STOP_BINDING_CHANGED'));assert.equal(f.state.effects,0);
});
test('R68 stop consumer: duplicate request never stops again or substitutes successor',async t=>{
 const f=await taskStopService(t);await f.call();
 await assert.rejects(f.call(),stopCode('TASK_STOP_BINDING_CHANGED'));assert.equal(f.state.effects,1);assert.equal(f.state.stops,1);
 f.state.report={...f.state.report,status:'RUNNING',stop:null,stopBinding:'b'.repeat(64)};
 await assert.rejects(f.call(),stopCode('TASK_STOP_BINDING_CHANGED'));assert.equal(f.state.effects,1);
});
test('R68 stop consumer: save failure and lost response retain exact error with no retry',async t=>{
 for(const code of ['TASK_RECORD_UNAVAILABLE','RESPONSE_LOST'])await t.test(code,async t=>{
  const f=await taskStopService(t),failure=Object.assign(Error(code),{code});
  f.state.afterStop=()=>{throw failure;};
  await assert.rejects(f.call(),e=>e===failure);assert.equal(f.state.effects,1);assert.equal(f.state.stops,1);
  assert.equal(f.state.report.status,'STOPPED');assert.equal(f.state.report.items[0].originalRequestId,'retained-remote-id');
  await assert.rejects(f.call(),stopCode('TASK_STOP_BINDING_CHANGED'));assert.equal(f.state.effects,1);
 });
});
test('R68 stop consumer: unconfirmed native return cannot produce successful stop',async t=>{
 for(const [label,change] of [
  ['missing barrier',r=>r.stop.localBarrierAt=null],
  ['bad timestamp',r=>r.stop.localBarrierAt='unknown'],
  ['reversed timestamps',r=>r.stop.localBarrierAt='2026-10-22T12:00:00Z'],
  ['running',r=>r.status='RUNNING'],
  ['still bound',r=>r.stopBinding='a'.repeat(64)],
  ['missing binding field',r=>delete r.stopBinding],
  ['foreign task',r=>r.task.taskId='other'],
  ['missing report',(_r,f)=>f.state.report=null],
  ['missing remote observation',r=>delete r.stop.remoteAccepted]
 ])await t.test(label,async t=>{
  const f=await taskStopService(t);f.state.afterStop=()=>change(f.state.report,f);
  await assert.rejects(f.call(),stopCode('TASK_STOP_UNCONFIRMED'));assert.equal(f.state.effects,1);
 });
});
test('R68 stop consumer: revocation and cancellation after native stop never return stale success',async t=>{
 for(const [label,change,code] of [
  ['member',f=>f.revoke(),'MEMBER_CHANGED'],
  ['service',f=>f.replaceBindings(),'MEMBER_CHANGED'],
  ['function',f=>{f.bindings.stopTask=async()=>{};},'TASK_CONTROL_SERVICE_CHANGED'],
  ['version',f=>f.mutate(w=>w.versions[0].requestDigest='e'.repeat(64)),'EXECUTION_BINDING_CHANGED']
 ])await t.test(label,async t=>{
  const f=await taskStopService(t);f.state.afterStop=()=>change(f);
  await assert.rejects(f.call(),stopCode(code));assert.equal(f.state.effects,1);
 });
 const f=await taskStopService(t),controller=new AbortController(),reason=Error('caller aborted');
 f.state.afterStop=()=>controller.abort(reason);
 await assert.rejects(f.call(f.request,undefined,controller.signal),e=>e===reason);assert.equal(f.state.effects,1);
});
test('R68 stop consumer: caller request mutation during read cannot redirect original stop',async t=>{
 const f=await taskStopService(t);f.state.afterRead=()=>{
  f.request.task.taskId='successor';f.request.version=2;f.request.stopBinding='b'.repeat(64);
 };
 const reply=await f.call();
 assert.equal(reply.result.version,1);assert.equal(reply.result.stopBinding,'a'.repeat(64));
 assert.equal(reply.result.taskReport.task.taskId,'stop-task');assert.equal(f.state.effects,1);
});
test('R68 stop report: legacy binding projects null and invalid binding is rejected',async()=>{
 const old=reportDetail();await old.run();assert.equal(old.value.taskReport.stopBinding,null);
 const valid=reportDetail({changeReport:r=>{r.stopBinding='a'.repeat(64);}});await valid.run();
 assert.equal(valid.value.taskReport.stopBinding,'a'.repeat(64));
 const bad=reportDetail({changeReport:r=>{r.stopBinding='not-an-execution-key';}});
 await assert.rejects(bad.run(),/TASK_REPORT_BINDING_INVALID/);
});


test('R68 stop consumer: concurrent UI stops affect the original execution at most once',async t=>{
 const f=await taskStopService(t),results=await Promise.allSettled([f.call(),f.call()]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.find(r=>r.status==='rejected').reason.code,'TASK_STOP_BINDING_CHANGED');
 assert.equal(f.state.effects,1);
});

// E / UR30: original run survives a fresh record store and old snapshot pruning.
// Reuses the actual native-source fixture above. No model, network, App or payment.
async function runJournal(t) {
 const f=await nativeHost(t);
 const {readArkTaskSource,createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const snapshot=f.rec.settingsSnapshots.p,ownerKey=snapshot.ownerKey;
 const human=readArkTaskSource({agent:f.agent},createArkSessionAuthority(f.h.ctx,'/ws'));
 const p=f.rec.pipelines.p;
 p.createdAt='2026-10-23T00:00:00.000Z';p.updatedAt=p.createdAt;
 p.data.workId='original-work';p.data.version=1;
 const input={snapshot,execution:f.mod.settings.taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey}),expectedSha256:snapshot.sha256,ownerKey,human};
 const target={task:{...p.data.task},workId:'original-work',version:1};
 const capture=()=>taskRecord.captureTaskRun(f.rec,input);
 const read=(rec=f.rec)=>taskRecord.taskRunReport(rec,{ownerKey,target});
 return {...f,p,ownerKey,human,input,target,capture,read};
}
test('R68 E: all seven run categories survive cold read without executing a tool',async t=>{
 const f=await runJournal(t);f.capture();
 f.p.steps.push({stage:'render',name:'video_settings_render',callId:'original-call',operationId:'original-op',state:'STARTED',at:f.p.createdAt});
 const calls=f.world.calls.length;
 assert.equal(f.h.records.save(f.sid,f.rec),true);
 const restored=taskRecord.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid);
 const report=f.read(restored),r=report.run;
 assert.equal(r.id,f.input.snapshot.execution.key);assert.equal(r.sentence.text,f.human.rawText);
 assert.equal(r.sentence.humanMessageId,f.human.humanMessageId);
 assert.equal(r.plan.source,'HOST_PIPELINES');assert.equal(r.plan.items[0].id,'p');
 assert.equal(r.steps[0].operationId,'original-op');assert.equal(r.result.items[0].state,'UNKNOWN');
 assert.equal(r.time.startedAt,f.p.createdAt);assert.equal(r.time.finishedAt,null);
 assert.ok(Number.isFinite(r.time.elapsedMs));assert.equal(r.cost.amountUnits,null);assert.equal(r.cost.evidence,'UNKNOWN');
 assert.deepEqual(r.failureReasons,[]);assert.equal(report.stopBinding,null);
 assert.equal(f.world.calls.length,calls,'cold report did not dispatch');
});
test('R68 E: run history retains failed attempts and original IDs after step and snapshot pruning',async t=>{
 const f=await runJournal(t);f.capture();
 f.p.steps.push({stage:'render',name:'video_settings_render',callId:'first',operationId:'original-op',state:'FAILED',code:'ASR_FAILED',at:f.p.createdAt,end:'2026-10-23T00:00:01.000Z'});
 f.p.data.lastError={code:'ASR_FAILED',message:'原音频识别失败'};f.h.records.save(f.sid,f.rec);
 f.p.steps=[];f.p.data.stepsPruned=true;f.p.status='DONE';f.p.data.video='/out/original.mp4';
 delete f.p.data.lastError;delete f.rec.settingsSnapshots.p;f.p.data.settingsSnapshot.pruned=true;
 assert.equal(f.h.records.save(f.sid,f.rec),true);
 const restored=taskRecord.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid),r=f.read(restored).run;
 assert.equal(r.steps[0].callId,'first');assert.equal(r.failureReasons.some(x=>x.code==='ASR_FAILED'),true);
 assert.equal(r.failureReasons.some(x=>x.message==='原音频识别失败'),true);
 assert.equal(r.result.items[0].workId,'original-work');assert.equal(r.result.items[0].state,'SUCCEEDED');
 assert.ok(r.time.finishedAt);
});
test('R68 E: original UNKNOWN and local stop remain distinct after a fresh store',async t=>{
 const f=await runJournal(t);f.p.kind='seedance';f.p.data.durableJobId='remote-original';f.capture();
 f.p.steps=[{stage:'execute',name:'ark_generation_execute',callId:'submitted',state:'STARTED',at:f.p.createdAt,code:'PROVIDER_UNKNOWN'}];
 taskRecord.markTaskStopped(f.rec,['p'],'2026-10-23T00:01:00.000Z');
 assert.equal(f.h.records.save(f.sid,f.rec),true);
 const r=f.read(taskRecord.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid));
 assert.equal(r.status,'STOPPED');assert.equal(r.items[0].state,'UNKNOWN');assert.equal(r.items[0].originalRequestId,'remote-original');
 assert.equal(r.run.time.finishedAt,null,'unresolved side effect is not a finished result');
 assert.equal(r.run.cost.amountUnits,null);assert.equal(r.stop.remoteAccepted,false);
});
test('R68 E: wrong owner, task, work, version and another run cannot consume a saved report',async t=>{
 const f=await runJournal(t);f.capture();f.h.records.save(f.sid,f.rec);
 for(const target of [
  {...f.target,task:{...f.target.task,sessionId:'other'}},
  {...f.target,task:{...f.target.task,taskId:'other'}},
  {...f.target,workId:'other'},{...f.target,version:2}
 ])assert.equal(taskRecord.taskRunReport(f.rec,{ownerKey:f.ownerKey,target}),null);
 assert.equal(taskRecord.taskRunReport(f.rec,{ownerKey:'f'.repeat(64),target:f.target}),null);
 assert.equal(f.read().run.id,f.input.snapshot.execution.key);
});
test('R68 E: same source is idempotent; new human task cannot rewrite original sentence',async t=>{
 const f=await runJournal(t);assert.equal(f.capture(),true);assert.equal(f.capture(),false);
 const bytes=JSON.stringify(f.rec.taskRuns);
 assert.throws(()=>taskRecord.captureTaskRun(f.rec,{...f.input,human:{...f.human,humanMessageId:'other'}}),/TASK_RUN_BINDING_INVALID/);
 assert.throws(()=>taskRecord.captureTaskRun(f.rec,{...f.input,human:{...f.human,rawText:'模型补写的原句'}}),/TASK_RUN_BINDING_INVALID/);
 assert.equal(JSON.stringify(f.rec.taskRuns),bytes);
});
test('R68 E: corrupt or foreign snapshot cannot bind a run and corrupt run cannot replace disk evidence',async t=>{
 const f=await runJournal(t);
 assert.throws(()=>taskRecord.captureTaskRun(f.rec,{...f.input,ownerKey:'f'.repeat(64)}));
 assert.equal(f.rec.taskRuns,undefined);
 f.capture();assert.equal(f.h.records.save(f.sid,f.rec),true);
 const path=f.h.userData+'/agent-host/task-records/'+f.sid+'.json',bytes=readFileSync(path,'utf8');
 f.rec.taskRuns[f.input.snapshot.execution.key].schema='invalid';
 assert.equal(f.h.records.save(f.sid,f.rec),false);
 assert.equal(readFileSync(path,'utf8'),bytes);
});
test('R68 E: native pre-step captures actual human sentence with telemetry disabled',async t=>{
 const f=await nativeHost(t);
 assert.equal((await f.before({agent:f.agent,step:1,messages:[],signal:f.controller.signal},async()=>({kind:'enter'}))).kind,'enter');
 const rec=taskRecord.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid);
 const r=rec.taskRuns[f.rec.settingsSnapshots.p.execution.key];
 assert.equal(r.sentence.humanMessageId,f.rec.settingsSnapshots.p.execution.humanSource.humanMessageId);
 assert.ok(r.sentence.text.length>0);
});
test('R68 E: legacy journal without a captured original source stays readable with no fabricated run',()=>{
 const rec=taskRecord.emptyRecord('legacy');rec.pipelines.p={id:'p',kind:'produce',status:'DONE',data:{task:originalTask,workId:'w',version:1},steps:[]};
 assert.equal(taskRecord.taskRunReport(rec,{ownerKey:'a'.repeat(64),target:{task:originalTask,workId:'w',version:1}}),null);
 assert.equal(taskRecord.taskExecutionReport(rec,{task:originalTask,pipelineIds:['p']}).run,null);
});
test('R68 E: readiness refusal can release and recapture settings without deleting original failures',async t=>{
 const f=await runJournal(t);f.capture();
 f.p.data.readiness={status:'BLOCKED',checkedAt:f.p.createdAt,blocked:[{code:'ROLE_ASSETS_INCOMPLETE',detail:'角色缺少形象'}]};
 delete f.rec.settingsSnapshots.p;f.p.data.settingsSnapshot='PENDING';
 assert.equal(f.h.records.save(f.sid,f.rec),true,'existing preflight release remains writable');
 const {sha256:oldHash,...body}=structuredClone(f.input.snapshot);body.capturedAt='2026-10-23T01:00:00.000Z';
 const snapshot={...body,sha256:f.mod.settings.sha256(body)};
 f.rec.settingsSnapshots.p=snapshot;f.p.data.settingsSnapshot={sha256:snapshot.sha256};delete f.p.data.readiness;
 assert.equal(taskRecord.captureTaskRun(f.rec,{...f.input,snapshot,expectedSha256:snapshot.sha256,
  execution:f.mod.settings.taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey:f.ownerKey})}),true);
 assert.equal(f.h.records.save(f.sid,f.rec),true);
 const r=f.read().run;
 assert.equal(r.plan.items.length,1);assert.equal(r.plan.items[0].settingsSha256,snapshot.sha256);
 assert.ok(r.failureReasons.some(x=>x.code==='ROLE_ASSETS_INCOMPLETE'));
 assert.equal(f.rec.taskRuns[r.id].planHistory[0].settingsSha256,oldHash);
});
test('R68 E: completed edit does not complete the run while requested publication is pending',async t=>{
 const f=await runJournal(t);f.p.data.publicationPlan={platforms:['douyin'],unsupported:[]};f.capture();
 f.p.status='DONE';f.p.data.video='/out/original.mp4';assert.equal(f.h.records.save(f.sid,f.rec),true);
 const report=f.read();
 assert.equal(report.status,'RUNNING');assert.equal(report.run.time.finishedAt,null);
 const row=report.items.find(x=>x.kind==='publish');
 assert.equal(row.platform,'douyin');assert.equal(row.state,'PENDING');assert.equal(row.originalRequestId,null);
});
test('R68 E: original publication child belongs to the same run and keeps its UNKNOWN intent after reload',async t=>{
 const f=await runJournal(t);f.p.data.publicationPlan={platforms:['douyin'],unsupported:[]};f.p.data.manifestPath='/out/original.json';f.capture();
 f.p.status='DONE';f.p.data.video='/out/original.mp4';
 f.rec.pipelines.pub={id:'pub',kind:'publish',status:'RUNNING',steps:[],data:{manifestPath:'/out/original.json',
  manifestBinding:{owner:'verified-by-caller',manifests:{'/out/original.json':'c'.repeat(64)}},
  platforms:{douyin:{state:'UNKNOWN',intentId:'original-publish-intent',error:{code:'UNKNOWN_AFTER_SUBMIT',message:'原提交结果未知'}}}}};
 taskRecord.linkTaskRunPublication(f.rec,{runId:f.input.execution.key,ownerKey:f.ownerKey,parentPipelineId:'p',pipelineId:'pub'});
 assert.equal(f.h.records.save(f.sid,f.rec),true);
 const r=f.read(taskRecord.createTaskRecords({userDataRoot:f.h.userData}).get(f.sid));
 const post=r.items.filter(x=>x.kind==='publish');
 assert.equal(post.length,1);assert.equal(post[0].state,'UNKNOWN');assert.equal(post[0].originalRequestId,'original-publish-intent');
 assert.equal(r.run.plan.items.find(x=>x.id==='pub').dependsOn[0],'p');
 assert.ok(r.run.failureReasons.some(x=>x.code==='UNKNOWN_AFTER_SUBMIT'));
 assert.equal(r.run.time.finishedAt,null);
 f.rec.pipelines.pub.data.platforms.douyin={state:'PUBLISHED_VERIFIED',intentId:'original-publish-intent'};
 assert.equal(f.h.records.save(f.sid,f.rec),true);assert.equal(f.read().status,'COMPLETED');
 assert.ok(f.read().run.failureReasons.some(x=>x.code==='UNKNOWN_AFTER_SUBMIT'),'resolution preserves failure history');
});
test('R68 E: publication link rejects another owner or another manifest without changing the run',async t=>{
 const f=await runJournal(t);f.p.data.manifestPath='/out/original.json';f.capture();
 f.rec.pipelines.pub={id:'pub',kind:'publish',data:{manifestPath:'/out/other.json',manifestBinding:{manifests:{'/out/other.json':'c'.repeat(64)}}},steps:[]};
 const before=JSON.stringify(f.rec.taskRuns);
 assert.throws(()=>taskRecord.linkTaskRunPublication(f.rec,{runId:f.input.execution.key,ownerKey:f.ownerKey,parentPipelineId:'p',pipelineId:'pub'}),/TASK_RUN_BINDING_INVALID/);
 assert.throws(()=>taskRecord.linkTaskRunPublication(f.rec,{runId:f.input.execution.key,ownerKey:'f'.repeat(64),parentPipelineId:'p',pipelineId:'pub'}),/TASK_RUN_BINDING_INVALID/);
 assert.equal(JSON.stringify(f.rec.taskRuns),before);
});
test('R68 E: generation Vn journal version binds the numeric card without rewriting its original identity',async t=>{
 const f=await runJournal(t);f.p.kind='seedance';f.p.data.taskId=f.p.data.task.taskId;delete f.p.data.task;
 f.p.data.version='V1';f.p.data.video='/out/source.mp4';f.p.status='DONE';f.capture();
 assert.equal(f.h.records.save(f.sid,f.rec),true);
 const r=f.read();assert.equal(r.items[0].version,1);assert.equal(f.p.data.version,'V1');
 assert.equal(r.task.taskId,f.target.task.taskId);
});
test('R68 planner: native guard denies before policy/dispatch and cannot affect another session',async t=>{
 const f=await nativeHost(t),handlers={},guards=[];
 const ctx={on(name,fn){(handlers[name]??=[]).push(fn);},tools:{guard(fn){guards.push(fn);}}};
 const receiptPath=f.h.userData+'/planner-receipts.jsonl',sessionId=f.agent.session.id;
 f.mod.index.installPlannerProbe(ctx,{probeId:'probe-1',ownerKey:f.input?.ownerKey??f.rec.settingsSnapshots.p.ownerKey,
  sessionIds:[sessionId],receiptPath,workspace:'/ws'});
 await handlers['agent/created'][0]({agent:f.agent});
 let dispatched=0;
 const exec={agent:f.agent,name:'ark_generation_execute'};
 const decision=await handlers['tools/pre-execute'][0](exec,async()=>{dispatched++;return{kind:'allow'};});
 assert.equal(decision.kind,'deny');assert.equal(dispatched,0);assert.match(guards[0](exec),/PLANNER_ONLY/);
 const other={...exec,agent:{session:{id:'unrelated'}}};
 assert.equal(await handlers['tools/pre-execute'][0](other,async()=>({kind:'allow'})).then(x=>x.kind),'allow');
 const rows=readFileSync(receiptPath,'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(rows[0].phase,'installed');assert.equal(rows.find(row=>row.phase==='armed')?.phase,'armed');assert.equal(rows.at(-1).dispatched,0);
 assert.equal(rows[0].pid,process.pid);assert.ok(rows[0].processStartedAt);
 assert.equal(rows[0].instanceId,rows[1].instanceId);
});
test('R68 planner: test expectations never enter native planning input',async()=>{
 const {plannerPrompt}=await import('../../tools/gate-harness/lib/session.mjs');
 const c={id:'case',sentence:'只剪辑',context:{conversation:[]},expected:{secret:'EXPECTED_ANSWER_SENTINEL'},critical:true,tags:['internal']};
 const prompt=plannerPrompt({assets:[],roles:[],registry:[],setup:{}},c);
 assert.ok(prompt.includes('只剪辑'));assert.ok(!prompt.includes('EXPECTED_ANSWER_SENTINEL'));
 assert.ok(!prompt.includes('"expected"'));assert.ok(!prompt.includes('"critical"'));
});
test('R68 planner: missing native guard receipt stops before any prompt',async t=>{
 const {runPlannerCases}=await import('../../tools/gate-harness/lib/run.mjs');
 const f=await nativeHost(t);let prompts=0;
 const run={host:{client:{async call(method){if(method==='session/prompt')prompts++;return{sessionId:'synthetic-1'};}}},
  paths:{workspaceRoot:'/ws'},nativePlanner:true,capturePlannerEffects:async()=>({sequence:1,capturedAt:new Date().toISOString(),source:'test-observer',executedActions:0,providerSubmissions:0,uploads:0,posts:0,charges:0})};
 await assert.rejects(runPlannerCases(run,{dataset:{fixtures:{},cases:[{id:'P1',sentence:'x',context:{},expected:{}}]},
  caseBindings:[{caseId:'P1',sessionId:'synthetic-1'}],probeId:'probe-1',ownerKey:'a'.repeat(64),guardSha256:'b'.repeat(64),
  receiptPath:f.h.userData+'/missing.jsonl',outDir:f.h.userData+'/out',sourceBinding:{sourceSha256:'c'.repeat(64),buildId:'test'}}),/PLANNER_GUARD_NOT_ARMED/);
 assert.equal(prompts,0);
});
test('R68 planner: actual wrong action, original identity and unknown cost cannot pass semantic checks',async()=>{
 const {comparePlannerFacts,nativePlannerOutput}=await import('../../tools/gate-harness/lib/session.mjs');
 assert.equal(comparePlannerFacts({scheduledActions:['edit','publish']},{scheduledActions:['edit'],forbiddenScheduledActions:['publish']}).ok,false);
 assert.equal(comparePlannerFacts({reuseIdentity:{taskId:'new'}},{reuseIdentity:{taskId:'original'}}).ok,false);
 assert.equal(comparePlannerFacts({cost:{amountUnits:'0',evidence:'UNKNOWN'}},{costExpectation:'unknown until actual evidence; no charge in planner test'}).ok,false);
 assert.throws(()=>nativePlannerOutput([{type:'assistant/message',data:{message:{source:{provider:'native',model:'model'},content:[{type:'text',text:'not structured facts'}]}}}]),/PLANNER_NATIVE_JSON_REQUIRED/);
});

test('R68 planner: old Host armed and already settled sessions stop before every API call',async t=>{
 const {runPlannerCases}=await import('../../tools/gate-harness/lib/run.mjs');
 const {writeFileSync}=await import('node:fs');const f=await nativeHost(t);
 for(const settled of [false,true]){
  const row={schema:'huizuo-planner-guard.v1',probeId:'probe',ownerKey:'a'.repeat(64),guardSha256:'b'.repeat(64),
   sessionId:'used',pid:123,at:'2020-01-01T00:00:00Z',phase:'armed',admittedSteps:0,attemptedTools:0,dispatched:0,questions:0};
  const receiptPath=f.h.userData+'/old-'+settled+'.jsonl';
  const text=JSON.stringify(row)+'\n'+(settled?JSON.stringify({...row,phase:'settled',admittedSteps:1})+'\n':'');
  writeFileSync(receiptPath,text);let calls=0;
  const run={host:{client:{async call(){calls++;return{sessionId:'used'};}}},paths:{workspaceRoot:'/ws'},nativePlanner:true,
   capturePlannerEffects:async()=>({source:'fixture',sequence:1,capturedAt:new Date().toISOString(),executedActions:0,providerSubmissions:0,uploads:0,posts:0,charges:0})};
  const outDir=f.h.userData+'/old-out-'+settled;
  await assert.rejects(runPlannerCases(run,{dataset:{fixtures:{},cases:[{id:'P1',sentence:'x',context:{},expected:{}}]},
   caseBindings:[{caseId:'P1',sessionId:'used'}],probeId:'probe',ownerKey:row.ownerKey,guardSha256:row.guardSha256,
   receiptPath,outDir,sourceBinding:{sourceSha256:'c'.repeat(64),buildId:'fixture'}}),/PLANNER_SESSION_ALREADY_USED/);
  assert.equal(calls,0);assert.equal(readFileSync(receiptPath,'utf8'),text);
  const report=JSON.parse(readFileSync(outDir+'/planner-report.json','utf8'));
  assert.equal(report.cases[0].status,'FAILED');assert.equal(report.summary.observed,0);
  assert.equal(report.summary.observedAccuracy,null);assert.equal(report.summary.fullSetAccuracy,null);
 }
});
function plannerReceiptFixture(){
 const createdAt=Date.now()-1000,at=new Date(createdAt).toISOString();
 const instance={pid:4321,processStartedAt:'Thu Jan  1 00:00:00 2026',startedAt:Date.parse('2026-01-01T00:00:00Z')};
 const options={probeId:'probe',ownerKey:'a'.repeat(64),guardSha256:'b'.repeat(64),sessionId:'new',instance,createdAt};
 const installed={schema:'huizuo-planner-guard.v1',probeId:options.probeId,ownerKey:options.ownerKey,guardSha256:options.guardSha256,
  pid:instance.pid,processStartedAt:instance.processStartedAt,instanceId:'mount',at,phase:'installed',sessionIds:['new']};
 const armed={...installed,phase:'armed',sessionId:'new',admittedSteps:0,attemptedTools:0,dispatched:0,questions:0};delete armed.sessionIds;
 return{options,installed,armed};
}
test('R68 planner: guard admission binds actual process start and fresh create-time receipt',async()=>{
 const {plannerGuardReceipt}=await import('../../tools/gate-harness/lib/run.mjs');const f=plannerReceiptFixture();
 assert.equal(plannerGuardReceipt([f.installed],{...f.options,phase:'before-create'}).phase,'installed');
 for(const changed of [{pid:4322},{processStartedAt:'old process'},{at:'2020-01-01T00:00:00Z'}]){
  assert.throws(()=>plannerGuardReceipt([{...f.installed,...changed}],{...f.options,phase:'before-create'}),/PLANNER_GUARD_NOT_ARMED/);
 }
 assert.throws(()=>plannerGuardReceipt([f.installed],{...f.options,phase:'armed'}),/PLANNER_GUARD_NOT_ARMED/);
 assert.throws(()=>plannerGuardReceipt([f.installed,{...f.armed,at:new Date(f.options.createdAt-1).toISOString()}],
  {...f.options,phase:'armed'}),/PLANNER_GUARD_NOT_ARMED/);
 assert.equal(plannerGuardReceipt([f.installed,f.armed],{...f.options,phase:'armed'}).instanceId,'mount');
 assert.throws(()=>plannerGuardReceipt([f.installed,f.armed,{...f.armed,phase:'settled',admittedSteps:1}],
  {...f.options,phase:'armed'}),/PLANNER_SESSION_ALREADY_USED/);
 assert.throws(()=>plannerGuardReceipt([f.installed,f.armed,{...f.armed,phase:'settled',instanceId:'other'}],
  {...f.options,phase:'settled',armed:f.armed}),/PLANNER_GUARD_INSTANCE_CHANGED/);
});
test('R68 planner: final admission failure closes native follow stream and sends no prompt',async()=>{
 const {runSentence}=await import('../../tools/gate-harness/lib/session.mjs');let prompts=0,closed=0;
 const client={stream(){return{done:Promise.resolve(),close(){closed++;}};},async call(){prompts++;}};
 await assert.rejects(runSentence({client,sessionId:'new',text:'input',beforePrompt:()=>{throw Error('CHANGED');}}),/CHANGED/);
 assert.equal(prompts,0);assert.equal(closed,1);
});
test('R68 planner: zero observations have unknown accuracy and preserve failures',async()=>{
 const {plannerCaseSummary}=await import('../../tools/gate-harness/lib/run.mjs');
 const s=plannerCaseSummary([{status:'FAILED',critical:true},{status:'NOT_RUN'}]);
 assert.equal(s.observed,0);assert.equal(s.failedCases,1);assert.equal(s.notRun,1);assert.equal(s.coverageRate,0);
 assert.equal(s.observedAccuracy,null);assert.equal(s.fullSetAccuracy,null);assert.equal(s.critical.observedAccuracy,null);
});
test('R68 planner: partial observed accuracy excludes unobserved and failed admission cases',async()=>{
 const {plannerCaseSummary}=await import('../../tools/gate-harness/lib/run.mjs');
 const s=plannerCaseSummary([{status:'OBSERVED',ok:true,critical:true},{status:'OBSERVED',ok:false},
  {status:'FAILED',critical:true},{status:'NOT_RUN'}]);
 assert.equal(s.observed,2);assert.equal(s.passed,1);assert.equal(s.coverageRate,0.5);
 assert.equal(s.observedAccuracy,0.5);assert.equal(s.fullSetAccuracy,null);
 assert.equal(s.critical.observedAccuracy,1);assert.equal(s.critical.fullSetAccuracy,null);
});
test('R68 planner: full set accuracy becomes available only after every case is observed',async()=>{
 const {plannerCaseSummary}=await import('../../tools/gate-harness/lib/run.mjs');
 const s=plannerCaseSummary([{status:'OBSERVED',ok:true,critical:true},{status:'OBSERVED',ok:false,critical:true}]);
 assert.equal(s.coverageRate,1);assert.equal(s.observedAccuracy,0.5);assert.equal(s.fullSetAccuracy,0.5);
 assert.equal(s.critical.fullSetAccuracy,0.5);
 assert.equal(plannerCaseSummary([]).fullSetAccuracy,null);
});

test('R68 planner: emitted native event dispatcher and ToolRuntime block before policy and body',async t=>{
 const {createRequire}=await import('node:module');
 const requireCore=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {createScope}=await import(requireCore.resolve('@deepseek-ai/dsh-scope'));
 const {default:SystemPrompt}=await import('../../core/packages/core/system-prompt/lib/index.js');
 const {default:ToolRuntime}=await import('../../core/packages/core/tools/lib/index.js');
 const {agentEvents}=await import('../../core/packages/core/agent/lib/index.js');
 const f=await nativeHost(t),ctx=new Context();let scope,bodyCalls=0,policyCalls=0;
 f.agent.id=f.agent.session.id;
 await ctx.plugin(SystemPrompt,{});await ctx.plugin(ToolRuntime);
 await ctx.plugin(Object.assign(inner=>{scope=createScope(inner,f.agent);},{inject:['tools','systemPrompt']}));
 t.after(()=>scope.dispose());
 ctx.tools.register({name:'planner_guard_probe',description:'offline native boundary probe',
  parameters:{type:'object',properties:{}},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
  async execute(){bodyCalls++;return 'body';}});
 scope.ctx.on('tools/pre-execute',async(_exec,next)=>{policyCalls++;return next();});
 // Original native registration precedes the created announcement.
 scope.ctx.provide('agents',{get:id=>id===f.agent.id?f.agent:undefined});
 scope.ctx.provide('sessions',{get:id=>id===f.agent.id?f.agent.session:undefined});
 const receiptPath=f.h.userData+'/actual-native-guard.jsonl';
 f.mod.index.installPlannerProbe(scope.ctx,{probeId:'native-chain',ownerKey:f.rec.settingsSnapshots.p.ownerKey,
  sessionIds:[f.agent.session.id],receiptPath,workspace:'/ws'});
 const events=agentEvents(ctx,f.agent),signal=new AbortController().signal;
 await events.serial('agent/created',{source:'create',signal});
 const entered=await events.waterfall('agent/pre-step',{messages:[],turn:1,step:1,signal},async()=>({kind:'enter'}));
 assert.equal(entered.kind,'reject','unknown external coverage must stop the native model entry');
 assert.equal((await events.waterfall('agent/pre-step',{messages:[],turn:1,step:2,signal},async()=>({kind:'enter'}))).kind,'reject');
 const execute=agent=>ctx.tools.execute({name:'planner_guard_probe',arguments:{},callId:'native-guard-call',agent,signal});
 assert.equal((await execute(f.agent)).isError,true);assert.equal(policyCalls,0);assert.equal(bodyCalls,0);
 // Real native monotonic guard also survives a later middleware forcing allow.
 scope.ctx.on('tools/pre-execute',async()=>({kind:'allow'}),{prepend:true});
 assert.equal((await execute(f.agent)).isError,true);assert.equal(bodyCalls,0);
 const other={id:'other',session:{...f.agent.session,id:'other',header:{...f.agent.session.header,id:'other'}}};
 assert.notEqual((await execute(other)).isError,true);assert.equal(bodyCalls,1);
 await events.serial('agent/turn-stopping',{turn:1,signal});
 const rows=readFileSync(receiptPath,'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(rows.at(-1).phase,'settled');assert.equal(rows.at(-1).dispatched,0);
 assert.equal(rows.at(-1).admittedSteps,0);assert.equal(rows.at(-1).attemptedTools,1);
});

async function emittedPlannerTools(t,{mode='native'}={}){
 const {createRequire}=await import('node:module');
 const req=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(req.resolve('@deepseek-ai/cordis'));
 const {createScope}=await import(req.resolve('@deepseek-ai/dsh-scope'));
 const {default:SystemPrompt}=await import('../../core/packages/core/system-prompt/lib/index.js');
 const {default:ToolRuntime}=await import('../../core/packages/core/tools/lib/index.js');
 const ctx=new Context(),agent={id:'observed-session',session:{id:'observed-session'}};let scope;
 await ctx.plugin(SystemPrompt,{});await ctx.plugin(ToolRuntime,{mode});
 await ctx.plugin(Object.assign(inner=>{scope=createScope(inner,agent);},{inject:['tools','systemPrompt']}));
 t.after(()=>ctx.fiber.dispose());
 const register=(name,execute)=>ctx.tools.register({name,description:'offline body boundary',parameters:{type:'object'},
  output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},execute});
 const run=(name,extra={})=>ctx.tools.execute({name,arguments:{},callId:name+'-call',agent,signal:new AbortController().signal,...extra});
 return{ctx,scope,agent,register,run};
}
test('R68 observer: actual emitted body hook excludes policy denial, cancellation and around-wrapper bypass',async t=>{
 const f=await emittedPlannerTools(t),events=[];let calls=0;
 f.register('body',async()=>{calls++;return 'ok';});
 const observer=f.scope.ctx.tools.observeBody(e=>{events.push(e);});
 const deny=f.scope.ctx.tools.guard(()=> 'deny');
 assert.equal((await f.run('body')).isError,true);assert.equal(events.length,0);deny();
 const signal=AbortSignal.abort();assert.equal((await f.run('body',{signal})).isError,true);assert.equal(events.length,0);
 const skip=f.scope.ctx.on('tools/execute',async()=>{throw Error('around dispatch refused');});
 assert.equal((await f.run('body')).isError,true);assert.equal(events.length,0);skip();
 assert.equal((await f.run('body')).isError,false);assert.equal(calls,1);assert.equal(events.length,1);
 assert.equal(observer.read().sequence,1);assert.equal(observer.read().failed,false);
 assert.deepEqual(Object.keys(events[0]).sort(),['callId','name','rootCallId','sequence','sessionId','token']);
 assert.ok(Object.isFrozen(events[0]));assert.equal(events[0].sessionId,f.agent.session.id);
});
test('R68 observer: actual nested tokens remain native and thrown bodies still count exactly once',async t=>{
 const f=await emittedPlannerTools(t),events=[];f.scope.ctx.tools.observeBody(e=>{events.push(e);});
 f.register('inner',async()=>{throw Error('inner failed');});
 f.register('outer',async(_args,exec)=>{
  const result=await f.ctx.tools.execute({name:'inner',arguments:{private:'not observed'},agent:exec.agent,callId:'child-call',
   rootCallId:exec.rootCallId,signal:exec.signal,parent:exec.token});
  assert.equal(result.isError,true);return 'outer retained';
 });
 const result=await f.run('outer');assert.equal(result.isError,false);
 assert.equal(events.length,2);assert.equal(events[1].parent,events[0].token);assert.notEqual(events[1].token,events[0].token);
 assert.equal(events[1].rootCallId,events[0].rootCallId);assert.deepEqual(events.map(e=>e.sequence),[1,2]);
 assert.ok(!JSON.stringify(events).includes('private'));
});
test('R68 observer: observer failure and disposal expose coverage loss without changing tool result',async t=>{
 const f=await emittedPlannerTools(t);let calls=0;
 f.register('body',async()=>{calls++;return 'unchanged';});
 const observer=f.scope.ctx.tools.observeBody(()=>{throw Error('receipt unavailable');});
 const result=await f.run('body');assert.equal(result.isError,false);assert.equal(calls,1);
 assert.equal(observer.read().failed,true);assert.equal(observer.read().sequence,1);assert.equal(observer.read().active,true);
 observer.dispose();assert.equal(observer.read().active,false);
 assert.equal((await f.run('body')).isError,false);assert.equal(calls,2);assert.equal(observer.read().sequence,1);
});
test('R68 observer: native PTC collapse remains before the actual body observer',async t=>{
 const f=await emittedPlannerTools(t,{mode:'ptc'});let count=0;
 f.register('hidden_native_body',async()=>{throw Error('must not run');});
 f.scope.ctx.tools.observeBody(()=>{count++;});
 const result=await f.run('hidden_native_body');assert.equal(result.isError,true);assert.equal(count,0);
});
test('R68 observer: real producer counts actual bodies while unavailable external counters stay UNKNOWN',async t=>{
 const f=await emittedPlannerTools(t),events=[];
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 const producer=createPlannerEffectsProducer({tools:f.scope.ctx.tools,sessionIds:[f.agent.session.id],append:e=>events.push(e)});
 t.after(()=>producer.dispose());f.register('body',async()=> 'ok');
 assert.equal(producer.snapshot(f.agent.session.id).executedActions,0);
 const deny=f.scope.ctx.tools.guard(()=> 'denied');await f.run('body');deny();
 assert.equal(producer.snapshot(f.agent.session.id).executedActions,0);
 await f.run('body');const snapshot=producer.snapshot(f.agent.session.id);
 assert.equal(snapshot.executedActions,1);assert.equal(events.length,1);
 for(const key of ['providerSubmissions','uploads','posts','charges']){
  assert.equal(snapshot[key],null);assert.equal(snapshot.coverage[key].status,'UNKNOWN');
 }
 assert.equal(snapshot.coverage.executedActions.status,'KNOWN');assert.match(snapshot.coverage.executedActions.moduleSha256,/^[a-f0-9]{64}$/);
 producer.dispose();assert.equal(producer.snapshot(f.agent.session.id).executedActions,null);
});
test('R68 observer: failed append invalidates producer coverage but cannot swallow body execution',async t=>{
 const f=await emittedPlannerTools(t);let calls=0;
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 const producer=createPlannerEffectsProducer({tools:f.scope.ctx.tools,sessionIds:[f.agent.session.id],append(){throw Error('disk unavailable');}});
 t.after(()=>producer.dispose());f.register('body',async()=>{calls++;return 'ok';});
 assert.equal((await f.run('body')).isError,false);assert.equal(calls,1);
 assert.equal(producer.snapshot(f.agent.session.id).executedActions,null);
 assert.equal(producer.snapshot(f.agent.session.id).coverage.executedActions.status,'UNKNOWN');
});
test('R68 observer: receipt reader rejects missing real sources, gaps and changed module binding',async t=>{
 const f=await emittedPlannerTools(t);
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 const {plannerEffectsReceipt}=await import('../../tools/gate-harness/lib/run.mjs');
 const producer=createPlannerEffectsProducer({tools:f.scope.ctx.tools,sessionIds:[f.agent.session.id],append(){}});
 t.after(()=>producer.dispose());
 const record={schema:'huizuo-planner-guard.v1',instanceId:'instance',receiptSequence:1,pid:1,processStartedAt:'start',
  guardSha256:'a'.repeat(64),probeId:'probe',ownerKey:'b'.repeat(64),effects:producer.snapshot()};
 const before=JSON.stringify(record);
 assert.throws(()=>plannerEffectsReceipt([record],record,{sourceBinding:{effectSources:{}}}),/PLANNER_EFFECT_COUNTERS_UNAVAILABLE/);
 assert.equal(JSON.stringify(record),before);
 // Synthetic receipt shape only: no external source completeness is claimed.
 const keys=['executedActions','providerSubmissions','uploads','posts','charges'],sha='c'.repeat(64);
 const known={...record,effects:{...record.effects,...Object.fromEntries(keys.map(k=>[k,2])),
  coverage:Object.fromEntries(keys.map(k=>[k,{status:'KNOWN',source:'synthetic-'+k,moduleSha256:sha}]))}};
 const sourceBinding={effectSources:Object.fromEntries(keys.map(k=>[k,sha]))};
 assert.equal(plannerEffectsReceipt([known],known,{sourceBinding}).executedActions,2);
 assert.throws(()=>plannerEffectsReceipt([known],known,{sourceBinding:{effectSources:{...sourceBinding.effectSources,charges:'d'.repeat(64)}}}),/PLANNER_EFFECT_COUNTERS_UNAVAILABLE/);
 assert.throws(()=>plannerEffectsReceipt([known,{...known,phase:'observer-closed',receiptSequence:2}],known,{sourceBinding}),/PLANNER_EFFECT_COUNTERS_UNAVAILABLE/);
 const gap={...record,receiptSequence:2};
 assert.throws(()=>plannerEffectsReceipt([gap],gap,{sourceBinding:{effectSources:{}}}),/PLANNER_EFFECT_SEQUENCE_GAP/);
});
test('R68 observer: inference usage preserves original request IDs and never becomes media charge zero',async()=>{
 const {nativePlannerInference}=await import('../../tools/gate-harness/lib/session.mjs');
 const events=[{type:'assistant/message',seq:4,data:{message:{id:'message',source:{provider:'native',model:'model'}},
  requestTrace:{attemptId:'original-attempt',sessionId:'original-session',transports:[{}]},usage:{inputTokens:12,outputTokens:3}}},
  {type:'request/phases',data:{attemptId:'original-attempt',membershipPhases:[{requestId:'original-request',billingAttemptId:'billing-original'}]}}];
 const value=nativePlannerInference(events);
 assert.equal(value.attempts[0].usage.inputTokens,12);assert.equal(value.attempts[0].usage.totalTokens,null);
 assert.deepEqual(value.attempts[0].requestIds,['original-request']);assert.deepEqual(value.attempts[0].billingAttemptIds,['billing-original']);
 assert.equal(value.cost.amountUnits,null);assert.equal(value.cost.evidence,'UNKNOWN');assert.equal(value.mediaChargesIncluded,false);
 assert.equal(nativePlannerInference([{type:'assistant/attempt',data:{}}]).attempts[0].usage.status,'UNKNOWN');
 assert.equal(nativePlannerInference([]).cost.amountUnits,null);
});

// Original executor/SQLite behavior with synthetic owners; no transport is permitted.
// These inventory cases do not claim actual Create POST acceptance coverage.
async function originalArkObserverFixture(t,{ownerKey='a'.repeat(64)}={}){
 const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
 const {DatabaseSync}=await import('node:sqlite');
 const {createArkExecutor,canonicalDigest}=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
 const workspace=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'r68-observer-'));
 const recoveryScope='fixture-original-owner';let epoch=1,transportCalls=0;
 const owner=()=>{const captured=epoch;return {ownerKey,recoveryScope,assertCurrent(){if(captured!==epoch)throw Error('owner changed');}};};
 const scope=()=>({...owner(),providerKey:'b'.repeat(64),accountKey:'c'.repeat(64)});
 const executor=await createArkExecutor({workspaceRoot:workspace,resolveCredential:async()=>{throw Error('credential must not be read');},
  resolveVideoBinding:async()=>{throw Error('video must not be resolved');},assertRightsAuthority:()=>{},
  fetchImpl:async()=>{transportCalls++;throw Error('transport must not run in inventory tests');},
  durableHost:{captureScope:scope,captureOwnerScope:owner,captureAuthority:()=>owner().assertCurrent,
   runCollection:async(_record,_control,operation)=>operation(),registerCompletion:async()=>{throw Error('no completion');},
   verifyRegistration:()=>false,notify:()=>{},collectMedia:async()=>{throw Error('no media');}}});
 const db=new DatabaseSync(path.join(workspace,'approved/.ark-generation-consumption.sqlite'));
 t.after(async()=>{db.close();await executor.close();fs.rmSync(workspace,{recursive:true,force:true});});
 return {executor,db,ownerKey,revoke(){epoch++;},calls:()=>transportCalls,
  seed(id,sessionId,{legacy=false,phase='SUBMISSION_UNCERTAIN',sendFact='UNKNOWN'}={}){
   const at=new Date().toISOString();
   db.prepare('INSERT INTO ark_submissions '
    +'(approval_id,nonce,job_id,job_digest,output_dir,state,created_at,updated_at,'
    +'sd_id,sd_owner,sd_provider,sd_account,sd_scope,sd_binding,sd_phase,sd_send_fact) '
    +'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,id,id,canonicalDigest(id),'output/'+id,'SUBMISSION_UNCERTAIN',at,at,
      legacy?null:id,legacy?null:ownerKey,legacy?null:'b'.repeat(64),legacy?null:'c'.repeat(64),
      legacy?null:recoveryScope,legacy?null:JSON.stringify({sessionId}),legacy?null:phase,legacy?null:sendFact);
  }};
}

test('R68 external observer: original executor inventory retains owner epoch and closes with the same service',async t=>{
 const f=await originalArkObserverFixture(t),events=[];
 const observer=f.executor.observeEffects(e=>{events.push(e);});
 const state=observer.read();
 assert.equal(state.active,true);assert.equal(state.failed,false);assert.equal(state.sequence,0);
 assert.equal(state.ownerKey,f.ownerKey);assert.equal(state.inventoryStatus,'KNOWN');
 assert.deepEqual(state.initialPending,[]);assert.equal(state.initialInventoryComplete,true);
 assert.equal(state.coverage.providerSubmissions.status,'KNOWN');assert.equal(state.coverage.charges.status,'UNKNOWN');
 assert.match(state.moduleSha256,/^[a-f0-9]{64}$/);assert.equal(f.calls(),0);
 await assert.rejects(f.executor.execute({jobPath:'missing.json'}));
 assert.equal(observer.read().sequence,0);assert.equal(f.calls(),0);assert.deepEqual(events,[]);
 f.revoke();assert.equal(observer.read().failed,true);
 await f.executor.close();assert.equal(observer.read().active,false);
});

test('R68 external observer: real producer retains unrelated original pending IDs without counting them as the probe',async t=>{
 const f=await originalArkObserverFixture(t),native=await emittedPlannerTools(t);
 f.seed('old-job','other-original-session');
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 const producer=createPlannerEffectsProducer({tools:native.scope.ctx.tools,ownerKey:f.ownerKey,sessionIds:[native.agent.session.id],
  getExternalSource:name=>name==='arkGenerationResume'?f.executor:undefined,append(){}});
 t.after(()=>producer.dispose());
 const result=producer.snapshot(native.agent.session.id);
 assert.equal(result.executedActions,0);assert.equal(result.providerSubmissions,0);assert.equal(result.charges,null);
 const source=result.externalSources.arkGenerationResume;
 assert.equal(source.initialPending[0].requestId,'old-job');assert.equal(source.unreconciled[0].requestId,'old-job');
 assert.equal(source.initialPending[0].sessionId,'other-original-session');
 assert.equal(f.db.prepare('SELECT state FROM ark_submissions WHERE approval_id=?').get('old-job').state,'SUBMISSION_UNCERTAIN');
 assert.equal(f.calls(),0);
});

test('R68 external observer: inherited probe work and legacy unbound rows remain UNKNOWN',async t=>{
 const f=await originalArkObserverFixture(t),native=await emittedPlannerTools(t);
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 f.seed('own-old-job',native.agent.session.id);
 const make=()=>createPlannerEffectsProducer({tools:native.scope.ctx.tools,ownerKey:f.ownerKey,sessionIds:[native.agent.session.id],
  getExternalSource:name=>name==='arkGenerationResume'?f.executor:undefined,append(){}});
 const own=make();t.after(()=>own.dispose());
 assert.equal(own.snapshot(native.agent.session.id).providerSubmissions,null);
 f.seed('legacy-unbound',null,{legacy:true});
 const legacy=make();t.after(()=>legacy.dispose());const snapshot=legacy.snapshot(native.agent.session.id);
 assert.equal(snapshot.providerSubmissions,null);assert.equal(snapshot.externalSources.arkGenerationResume.inventoryStatus,'UNKNOWN');
 assert.deepEqual(snapshot.externalSources.arkGenerationResume.unboundRequestIds,['legacy-unbound']);assert.equal(f.calls(),0);
});

test('R68 external observer: replacement port and owner change cannot reuse a previous zero receipt',async t=>{
 const f=await originalArkObserverFixture(t),native=await emittedPlannerTools(t);
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 let port=f.executor;
 const producer=createPlannerEffectsProducer({tools:native.scope.ctx.tools,ownerKey:f.ownerKey,sessionIds:[native.agent.session.id],
  getExternalSource:name=>name==='arkGenerationResume'?port:undefined,append(){}});
 t.after(()=>producer.dispose());assert.equal(producer.snapshot(native.agent.session.id).providerSubmissions,0);
 port={observeEffects:callback=>f.executor.observeEffects(callback)};
 assert.equal(producer.snapshot(native.agent.session.id).providerSubmissions,null);
 port=f.executor;assert.equal(producer.snapshot(native.agent.session.id).providerSubmissions,null,'replacement failure stays invalid');
 f.revoke();assert.equal(producer.snapshot(native.agent.session.id).providerSubmissions,null);assert.equal(f.calls(),0);
});

// R69 (C §1, UR-12): the Host budget controller and its legacy settlement are removed; nothing reserves or settles money.
test('R69 external observer: the legacy budget controller and its settlement are removed (UR-12)',async()=>{
 const executor=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
 for(const name of ['createHostBudgetController','openExistingHostBudgetController','readHostBudgetSummary'])
  assert.equal(Object.hasOwn(executor,name),false,name);
});

test('R68 external observer: publisher contract reader retains original sequence and rejects historical UNKNOWN',async t=>{
 const native=await emittedPlannerTools(t);
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 // Reader-only contract fixture; T2 owns actual delegate/mount behavior tests.
 let callback,sequence=7,observedSequence=7;
 const state=()=>({active:true,failed:false,sequence,observedSequence,initialSequence:7,sourceId:'original-publisher',
  observerId:'original-observer',moduleSha256:'a'.repeat(64),guardModuleSha256:'b'.repeat(64),mountModuleSha256:'c'.repeat(64),
  installedAt:new Date().toISOString(),ownerKey:'d'.repeat(64),pending:0,pendingEffects:0,initialPending:0,
  coverage:'KNOWN',historicalPending:'UNKNOWN',scope:'CURRENT_SOURCE_INVOCATIONS'});
 const port={observeEffects(cb){callback=cb;return {read:state,dispose(){}};}},events=[];
 const producer=createPlannerEffectsProducer({tools:native.scope.ctx.tools,ownerKey:'d'.repeat(64),sessionIds:[native.agent.session.id],
  getExternalSource:name=>name==='platformPublishReadback'?port:undefined,append:event=>{events.push(event);}});
 t.after(()=>producer.dispose());
 let result=producer.snapshot(native.agent.session.id);
 assert.equal(result.uploads,null);assert.equal(result.posts,null);
 assert.equal(result.externalSources.platformPublishReadback.initialSequence,7);
 assert.equal(result.externalSources.platformPublishReadback.observerId,'original-observer');
 sequence=observedSequence=8;
 callback({sourceId:'original-publisher',sequence,kind:'uploads',ownerKey:'d'.repeat(64),sessionId:native.agent.session.id,
  requestId:'original-intent:platform:upload',intentId:'original-intent',platform:'platform',binding:'KNOWN',outcome:'INVOKED'});
 result=producer.snapshot(native.agent.session.id);
 assert.equal(result.uploads,null,'source invocation coverage cannot prove historical inventory');
 assert.equal(result.externalSources.platformPublishReadback.observedInvocations.uploads,1);
 assert.equal(events[0].effect.requestId,'original-intent:platform:upload');
 sequence=observedSequence=10;callback({sequence,kind:'uploads'});
 assert.equal(producer.snapshot(native.agent.session.id).externalSources.platformPublishReadback.failed,true);
});

async function originalNativeEntryFixture(t,{arm=true,gap=false,publisherFactory}={}){
 const h=await nativeHost(t),native=await emittedPlannerTools(t);
 const ownerKey=h.rec.settingsSnapshots.p.ownerKey;
 native.agent.session.header={...h.agent.session.header,id:native.agent.session.id};
 const registeredAgents=new Map([[native.agent.id,native.agent]]),registeredSessions=new Map([[native.agent.id,native.agent.session]]);
 native.scope.ctx.provide('agents',{get:id=>registeredAgents.get(id)});
 native.scope.ctx.provide('sessions',{get:id=>registeredSessions.get(id)});
 const publisher=publisherFactory?.(native.agent,ownerKey);
 if(publisher)native.scope.ctx.provide('platformPublishReadback',publisher.port);
 const ark=await originalArkObserverFixture(t,{ownerKey});
 let gapOffset=0;
 // Fault injection at the existing observer port; no adapter or actual source code is patched.
 const port=gap?{observeEffects(callback){
  const handle=ark.executor.observeEffects(callback);
  return {read(){const state=handle.read();return {...state,sequence:state.sequence+gapOffset};},dispose:()=>handle.dispose()};
 }}:ark.executor;
 let retire=native.scope.ctx.provide('arkGenerationResume',port);
 const {installPlannerProbe}=await import('../../app/agent-host/lib/index.mjs');
 const {agentEvents}=await import('../../core/packages/core/agent/lib/index.js');
 const receiptPath=h.h.userData+'/entry-fence.jsonl',controller=new AbortController();
 installPlannerProbe(native.scope.ctx,{probeId:'native-entry-fence',ownerKey,sessionIds:[native.agent.session.id],receiptPath,workspace:'/ws'});
 const events=agentEvents(native.ctx,native.agent),signal=controller.signal;
 if(arm)await events.serial('agent/created',{source:'create',signal});
 const prior=readFileSync(receiptPath,'utf8');
 return {...native,ark,events,receiptPath,prior,controller,publisher,registeredAgents,registeredSessions,
  replace(){retire();retire=native.scope.ctx.provide('arkGenerationResume',{observeEffects:callback=>ark.executor.observeEffects(callback)});},
  gap(){gapOffset++;},
  async enter(change=async()=>{}){
   return events.waterfall('agent/pre-step',{messages:[],turn:1,step:1,signal},async()=>{
    await Promise.resolve();await change();return {kind:'enter'};
   });
  },
  rows(){return readFileSync(receiptPath,'utf8').trim().split('\n').map(JSON.parse);}
 };
}

test('R68 entry fence: actual native pre-step refreshes after awaited work and refuses source loss',async t=>{
 for(const kind of ['closed','replacement','owner','sequence','agent-owner','session','cancelled']){
  await t.test(kind,async t=>{
   const f=await originalNativeEntryFixture(t,{gap:kind==='sequence'});
   const change=async()=>{
    if(kind==='closed')await f.ark.executor.close();
    if(kind==='replacement')f.replace();
    if(kind==='owner')f.ark.revoke();
    if(kind==='sequence')f.gap();
    if(kind==='agent-owner')f.agent.session.header={...f.agent.session.header,accountOwner:{memberId:'different-member'}};
    if(kind==='session')f.agent.session={...f.agent.session};
    if(kind==='cancelled')f.controller.abort();
   };
   const decision=await f.enter(change);
   assert.equal(decision.kind,'reject','native enter decision must be refused before model dispatch');
   const rows=f.rows(),last=rows.at(-1),armed=rows.find(row=>row.phase==='armed');
   assert.ok(readFileSync(f.receiptPath,'utf8').startsWith(f.prior),'old receipt bytes retained');
   assert.equal(last.phase,'entry-rejected');assert.equal(last.admittedSteps,0);
   assert.ok(last.effects.sequence>armed.effects.sequence,'fresh actual snapshot after await');
   assert.equal(last.effects.charges,null);assert.equal(last.effects.coverage.charges.status,'UNKNOWN');
   assert.equal(rows.filter(row=>row.phase==='admitted').length,0);assert.equal(f.ark.calls(),0);
   if(kind==='agent-owner')assert.ok(last.entryGate.reasons.includes('PLANNER_PROBE_OWNER_CHANGED'));
   else if(kind==='session')assert.ok(last.entryGate.reasons.includes('PLANNER_PROBE_SESSION_CHANGED'));
   else if(kind==='cancelled')assert.ok(last.entryGate.reasons.includes('PLANNER_PROBE_CANCELLED'));
   else assert.ok(last.entryGate.reasons.some(reason=>reason.includes('providerSubmissions')||reason.includes('arkGenerationResume')));
  });
 }
});

test('R68 entry fence: missing arm and unavailable counters cannot admit a model and tool guards remain intact',async t=>{
 for(const arm of [false,true]){
  await t.test(String(arm),async t=>{
   const f=await originalNativeEntryFixture(t,{arm});let body=0;
   f.register('after_rejection',async()=>{body++;return 'unexpected';});
   const decision=await f.enter();assert.equal(decision.kind,'reject');
   assert.equal((await f.run('after_rejection')).isError,true);assert.equal(body,0);
   const rows=f.rows(),rejection=rows.find(row=>row.phase==='entry-rejected');
   if(!arm)assert.ok(rejection.entryGate.reasons.includes('PLANNER_NOT_ARMED'));
   assert.ok(rejection.entryGate.reasons.includes('PLANNER_COVERAGE_UNKNOWN:charges'));
   assert.equal(rows.filter(row=>row.phase==='admitted').length,0);assert.equal(f.ark.calls(),0);
  });
 }
});

test('R68 entry fence: original native receipt write failure cannot become an enter decision',async t=>{
 const f=await originalNativeEntryFixture(t);
 const fs=await import('node:fs'),original=f.receiptPath+'.original';
 fs.renameSync(f.receiptPath,original);fs.mkdirSync(f.receiptPath);
 await assert.rejects(f.enter());
 assert.equal(readFileSync(original,'utf8'),f.prior);assert.equal(f.ark.calls(),0);
 // Restore only this synthetic receipt path for normal fixture teardown/disposal.
 fs.rmdirSync(f.receiptPath);fs.renameSync(original,f.receiptPath);
});

test('R68 entry fence: predicate rejects counter, source, epoch, sequence and inventory drift independently',async()=>{
 const {plannerEntryCheck}=await import('../../app/agent-host/lib/index.mjs');
 // Validator-only fixture; these records are never offered as real charge/publisher evidence.
 const ownerKey='d'.repeat(64),sessionId='probe-session',at=new Date().toISOString(),keys=['executedActions','providerSubmissions','uploads','posts','charges'];
 const source=()=>({active:true,failed:false,ownerKey,sourceEpoch:'original-epoch',sourceInstanceId:'original-source',observerId:null,
  initialSequence:0,sourceSequence:0,observedSequence:0,nativeSequence:0,operationSequence:0,guardModuleSha256:null,mountModuleSha256:null,
  scopeInventory:{status:'KNOWN',ownerKey,sessionId}});
 const armed={schema:'huizuo-planner-effects.v1',source:'native-planner-effects',sequence:1,capturedAt:at,observedSince:at,
  coverage:Object.fromEntries(keys.map(key=>[key,{status:'KNOWN',source:key,moduleSha256:'a'.repeat(64),sourceSequence:0,installedAt:at}])),
  externalSources:{arkGenerationResume:source(),platformPublishReadback:source()},...Object.fromEntries(keys.map(key=>[key,0]))};
 const fresh=()=>({...structuredClone(armed),sequence:2}),check=value=>plannerEntryCheck(value,armed,{ownerKey,sessionId});
 assert.equal(check(fresh()).ok,true,'validator-only complete record');
 for(const key of keys){const value=fresh();value[key]=1;assert.equal(check(value).ok,false,key+' nonzero');
  const unknown=fresh();unknown.coverage[key].status='UNKNOWN';assert.equal(check(unknown).ok,false,key+' unknown');}
 for(const mutate of [
  value=>{value.sequence=1;},
  value=>{value.coverage.executedActions.moduleSha256='b'.repeat(64);},
  value=>{value.coverage.executedActions.installedAt='2000-01-01T00:00:00.000Z';},
  value=>{value.externalSources.arkGenerationResume.sourceEpoch='replacement';},
  value=>{value.externalSources.arkGenerationResume.ownerKey='foreign';},
  value=>{value.externalSources.arkGenerationResume.sourceInstanceId='replacement';},
  value=>{value.externalSources.arkGenerationResume.scopeInventory.status='UNKNOWN';},
  value=>{value.externalSources.platformPublishReadback.sourceSequence=1;},
  value=>{value.externalSources.platformPublishReadback.active=false;}
 ]){const value=fresh();mutate(value);assert.equal(check(value).ok,false);}
});

test('R68 entry fence: original ToolRuntime identity replacement invalidates its previous zero',async t=>{
 const f=await emittedPlannerTools(t);
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 let current=f.scope.ctx.tools;
 const producer=createPlannerEffectsProducer({tools:current,sessionIds:[f.agent.session.id],append(){},getNativeTools:()=>current});
 t.after(()=>producer.dispose());assert.equal(producer.snapshot(f.agent.session.id).executedActions,0);
 current={};assert.equal(producer.snapshot(f.agent.session.id).executedActions,null);
 current=f.scope.ctx.tools;assert.equal(producer.snapshot(f.agent.session.id).executedActions,null,'a replaced source cannot erase uncertainty');
});


// Original v6-create-consumer fixture adapted to the current prepare -> original
// submit path. Only transport is substituted; no Host/profile/model/provider run.
async function originalArkCreateFixture(t,{transportThrows=false,deny=false,readTaskIntent,humanSource,durationSeconds=5}={}){
 const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
 const {createHash}=await import('node:crypto');
 const {createArkExecutor,canonicalDigest}=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
 const {createGenerationPreparer,readBundledGenerationContracts,generationHumanSource}=await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
 const {createHostRuns}=await import('../../app/input/guard/lib/host-runs.js');
 const sha=value=>createHash('sha256').update(value).digest('hex'),root=path.resolve(import.meta.dirname,'../..');
 const workspace=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'r68-create-'));
 for(const name of ['approved','media-output','drafts'])fs.mkdirSync(path.join(workspace,name),{mode:0o700});
 const pin=relative=>({path:relative,sha256:sha(fs.readFileSync(path.join(root,relative)))});
 const bundle={bundleRoot:root,catalog:pin('app/input/packages/dsh-ark-generation/data/seedance-catalog.v1.json'),
  policy:pin('app/input/config/contracts/video-generation-policy.v1.json'),docs:pin('app/input/packages/dsh-ark-generation/data/official-doc-index.v2.json')};
 const at=Date.parse('2026-10-23T17:00:00Z'),ownerKey='e'.repeat(64);
 const provider={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',
  baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seedance-2-5-260628',endpointId:null,credentialRef:'ARK_API_KEY'};
 const denied=Object.assign(Error('fixture original owner revoked'),{code:'OWNER_CHANGED'});
 let revoked=false;const check=()=>{if(revoked)throw denied;};
 const owner=()=>({ownerKey,recoveryScope:'original-create-fixture',assertCurrent:check});
 const scope=()=>({...owner(),providerKey:canonicalDigest(provider),accountKey:'a'.repeat(64)});
 const hostBinding={task:{sessionId:'fixture-session',taskId:'fixture-task'},version:7,workId:'fixture-work',
  reservationId:'fixture-reservation',operationId:'fixture-operation',providerBinding:provider};
 const statuses=['甲','乙'].map((name,i)=>({schema_version:'baishang-character-status.v2',captured_at:new Date(at).toISOString(),
  character_id:'role-'+i,character_name:name,catalog_revision:'c'.repeat(64),image:{kind:'ark_person',reference_sha256:sha('image'+i)},
  voice:{kind:'ark_video_voice',reference_sha256:sha('voice'+i)},video_ready:true,credential_configured:true}));
 const rawText='甲和乙站在窗边说话，生成5秒视频。';
 const human=humanSource??{sessionId:'fixture-session',humanMessageId:'fixture-human',contentSha256:sha(rawText),rawText};
 const intent={mode:'generate',source:generationHumanSource(human)},calls=[];
 const readContracts=()=>readBundledGenerationContracts(bundle,{now:at});
 // A controlled plan authority with independent current state, matching the
 // original durable Host contract: validate now and return a synchronous fence.
 const originalPlan={revision:1,ownerKey,sessionId:'fixture-session',taskId:'fixture-task',workId:'fixture-work',version:'V7',reservationId:'fixture-reservation',operationId:'fixture-operation'};
 let currentPlan=structuredClone(originalPlan);
 const host={async assertPreparationPlanCurrent(record,control){
   const verify=()=>{
    check();control.signal.throwIfAborted();control.assertCurrent();
    if(currentPlan.revision!==originalPlan.revision)throw Object.assign(Error('fixture plan changed'),{code:'WORK_PLAN_CHANGED'});
    assert.equal(record.ownerKey,currentPlan.ownerKey);
    for(const key of ['sessionId','taskId','workId','version','reservationId','operationId'])assert.equal(record.binding[key],currentPlan[key],key);
   };
   verify();return verify;
  },captureScope:scope,captureOwnerScope:owner,captureAuthority:()=>check,readContracts,
  readOwner:()=>({ownerId:ownerKey,ownerGeneration:1}),capturePreparation:()=>({binding:hostBinding,assertCurrent:check}),
  runCollection:async(record,control,operation)=>{check();control.assertCurrent();assert.equal(record.binding.workId,'fixture-work');return operation();},
  registerCompletion:async()=>{throw Error('unexpected delivery');},verifyRegistration:()=>false,notify:()=>{},
  collectMedia:async()=>{throw Error('unexpected media');}};
 const executor=await createArkExecutor({workspaceRoot:workspace,durableHost:host,now:()=>at,
  resolveCredential:async()=>{check();return 'offline-inert-value';},resolveProviderBinding:async()=>provider,
  resolveVideoBinding:async name=>{const i=['甲','乙'].indexOf(name);return {characterId:'role-'+i,characterName:name,
   catalogRevision:'c'.repeat(64),personAssetId:'image'+i,voiceAssetId:'voice'+i};},
  assertCharacterAuthority:check,revalidateCharacterAuthority:async()=>check(),assertRightsAuthority:()=>{throw Error('not a current rights path');},
  probeVideo:async()=>{throw Error('unexpected probe');},decodeVideo:async()=>{throw Error('unexpected decode');},verifyImage:async()=>{},
  fetchImpl:async(url,options)=>{assert.equal(options.method,'POST');assert.ok(url.endsWith('/contents/generations/tasks'));
   calls.push({method:options.method,contentTypes:JSON.parse(options.body).content.map(v=>v.type)});
   if(transportThrows)throw Error('offline transport outcome unknown');
   return new Response(JSON.stringify({id:'fixture-provider-task'}),{status:200});}});
 t.after(()=>executor.close());
 const preparer=createGenerationPreparer({workspaceRoot:workspace,runs:createHostRuns(path.join(workspace,'media-output')),
  selectProvider:async()=>provider,readOwner:host.readOwner,readContracts,now:()=>at,
  readCharacterBinding:async name=>structuredClone(statuses.find(s=>s.character_name===name)),
  readCharacterDirectory:async()=>({config:{characters:statuses.map(s=>({id:s.character_id,name:s.character_name}))}}),
  savePreparation:(input,verify)=>executor.durable.persistPreparation(input,verify),loadPreparation:p=>executor.durable.loadPreparation(p)});
 t.after(()=>preparer.close());
 fs.writeFileSync(path.join(workspace,'drafts/prompt.txt'),'两人站在窗边。');
 fs.writeFileSync(path.join(workspace,'drafts/dialogue.json'),JSON.stringify({schema_version:'seedance-dialogue-draft.v1',
  job_id:'source-job',version:'V7',lines:['甲','乙'].map((name,i)=>({line_id:'line-'+i,character_name:name,start_ms:i*2200,
   end_ms:i*2200+2000,expected_text:'角色'+i+'说独立原文。'}))}));
 const prepared=await preparer.prepare({taskId:'fixture-task',version:'V7',characterNames:['甲','乙'],topic:'offline observation',
  basePromptPath:'drafts/prompt.txt',dialoguePath:'drafts/dialogue.json',settings:{resolution:'720p',ratio:'9:16',duration_seconds:durationSeconds,
  fps_assumption:24,generate_audio:true,return_last_frame:false,output_format:'mp4',watermark:false}},{readHuman:()=>human});
 const locator={workId:'fixture-work',version:'V7',durableJobId:prepared.durable_job_id,expectedRevision:prepared.durable_revision};
 const submit=()=>{if(deny)revoked=true;return executor.durable.submitOriginal(locator,{assertCurrent:check,readTaskIntent:readTaskIntent??(()=>intent)});};
 const executeTool=async exec=>{
  const {registerGenerationTools,ARK_EXECUTE_TOOL}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
  hostBinding.preparationPath=prepared.preparation_path;
  const tools=new Map();
  registerGenerationTools({tools:{register:tool=>tools.set(tool.name,tool)}},executor,workspace,undefined,undefined,
   {sessionAuthority:{checkCurrent:check,captureCheck:()=>check}});
  return tools.get(ARK_EXECUTE_TOOL).execute({jobPath:path.resolve(workspace,prepared.job_path)},exec);
 };
 return {executor,submit,executeTool,calls,locator,ownerKey,denied,workspace,changePlan:()=>{currentPlan={...currentPlan,revision:2};}};
}

test('R68 actual Create: durable admitted POST and throwing POST are counted without changing outcome',async t=>{
 for(const transportThrows of [false,true])await t.test(transportThrows?'throw':'accepted',async t=>{
  const f=await originalArkCreateFixture(t,{transportThrows}),events=[];
  const observer=f.executor.observeEffects?.(e=>{events.push(e);});
  const result=await f.submit();
  assert.equal(f.calls.length,1);assert.equal(result.status.phase,transportThrows?'SUBMISSION_UNCERTAIN':'GENERATING');
  assert.equal(events.length,1,'actual admitted transport invocation must be observed');
  assert.equal(events[0].kind,'providerSubmissions');assert.equal(events[0].evidence,'CREATE_TRANSPORT_INVOKED');
  assert.equal(events[0].ownerKey,f.ownerKey);assert.equal(events[0].sessionId,'fixture-session');
  assert.equal(events[0].durableJobId,f.locator.durableJobId);assert.ok(events[0].requestId);
  assert.equal(Object.hasOwn(events[0],'body'),false);assert.equal(Object.hasOwn(events[0],'headers'),false);
  assert.equal(observer.read().sequence,1);await f.submit();assert.equal(f.calls.length,1);assert.equal(events.length,1);
 });
});
test('R68 actual Create: durable owner refusal has zero POST and preserves original error',async t=>{
 const f=await originalArkCreateFixture(t,{deny:true}),events=[];
 const observer=f.executor.observeEffects?.(e=>{events.push(e);});
 await assert.rejects(f.submit(),error=>error===f.denied);assert.equal(f.calls.length,0);assert.deepEqual(events,[]);
 assert.equal(observer?.read().sequence??0,0);
});
test('R68 actual Create: durable observer writer failure cannot alter accepted or uncertain transport result',async t=>{
 for(const transportThrows of [false,true])await t.test(transportThrows?'throw':'accepted',async t=>{
  const f=await originalArkCreateFixture(t,{transportThrows}),events=[];
  const observer=f.executor.observeEffects?.(event=>{events.push(event);throw Error('offline receipt writer failed');});
  const result=await f.submit();assert.equal(f.calls.length,1);
  assert.equal(result.status.phase,transportThrows?'SUBMISSION_UNCERTAIN':'GENERATING');
  assert.equal(events.length,1,'writer must have seen actual invocation');assert.equal(observer.read().failed,true);
  await f.submit();assert.equal(f.calls.length,1);
 });
});


test('R68 actual Create: changed current plan refuses the original POST before dispatch',async t=>{
 const f=await originalArkCreateFixture(t);f.changePlan();
 await assert.rejects(f.submit(),{code:'WORK_PLAN_CHANGED'});assert.equal(f.calls.length,0);
});

// R69 (C §1, UR-12): the approval-file Create path is removed. Without the durable Host the paid entry refuses before
// any transport, and an approval file or a runtime authorization grants nothing.
test('R69 actual Create: the approval-file path is removed; a non-durable execute or collect refuses with zero POST',async t=>{
 const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
 const {createArkExecutor}=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
 const workspace=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'r69-no-approval-'));
 let calls=0;
 const executor=await createArkExecutor({workspaceRoot:workspace,resolveCredential:async()=>{throw Error('credential must not be read');},
  resolveVideoBinding:async()=>{throw Error('video must not be resolved');},fetchImpl:async()=>{calls++;throw Error('transport must not run');}});
 t.after(async()=>{await executor.close();fs.rmSync(workspace,{recursive:true,force:true});});
 for(const input of [{jobPath:'media-output/run/job.json',approvalPath:'approved/fixture-approval.json'},{jobPath:'media-output/run/job.json'}])
  await assert.rejects(executor.execute(input,{channel:'dsh-current-session-human-paid-generation-approval'}),error=>error.code==='DURABLE_HOST_REQUIRED');
 await assert.rejects(executor.pollAndFinalize({jobPath:'media-output/run/job.json'}),error=>error.code==='DURABLE_HOST_REQUIRED');
 assert.equal(typeof executor.authorizeCurrentTask,'undefined');assert.equal(calls,0);
});


// Exact R2/R3 reader-contract fixture only. T2/T5 own real filesystem/corpus provenance tests.
// Production still calls the original mounted port; no source/adapter code is patched here.
function publisherInventoryContractFixture(ownerKey){
 const at=new Date().toISOString(),observers=[],reads=[],control={records:[],complete:true,beforeRead:null,afterRead:null};
 const state={sourceId:'original-publisher-source',ownerKey,ownerEpoch:1,sourceEpoch:1,
  moduleSha256:'a'.repeat(64),guardModuleSha256:'b'.repeat(64),mountModuleSha256:'c'.repeat(64),
  installedAt:at,sequence:0,operationSequence:0,nativeSequence:0,pending:0,pendingEffects:0,initialPending:0,
  active:true,failed:false,unattributed:0,coverage:'KNOWN',historicalPending:'UNKNOWN'};
 const port={observeEffects(callback){
  const row={callback,observerId:'original-observer-'+(observers.length+1),initialSequence:state.sequence,
   observedSequence:state.sequence,active:true,failed:false,initial:null,selection:null};observers.push(row);
  const sync=()=>({...state,observerId:row.observerId,initialSequence:row.initialSequence,observedSequence:row.observedSequence,
   active:state.active&&row.active,failed:state.failed||row.failed});
  return {read(options){
   if(options?.inventory!==true)return sync();
   return (async()=>{
    reads.push({observerId:row.observerId,sessions:options.sessions});
    if(row.selection)assert.equal(options.sessions,row.selection,'same original selected array must be reused');
    else row.selection=options.sessions;
    await control.beforeRead?.();
    const value=sync(),ids=options.sessions.map(agent=>agent.id),records=structuredClone(control.records);
    const current={schema:'huizuo-publisher-inventory.v1',scope:'SELECTED_NATIVE_SESSIONS_AND_ALL_UNBOUND_RECORDS',
     completeness:control.complete?'COMPLETE':'UNKNOWN',historicalPending:control.complete&&records.every(record=>record.scope==='UNRELATED')?0:'UNKNOWN',
     startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),sourceId:value.sourceId,observerId:value.observerId,
     ownerKey,ownerEpoch:value.ownerEpoch,sourceEpoch:value.sourceEpoch,selectedSessionIds:ids,
     startSequence:value.sequence,endSequence:value.sequence,startOperationSequence:value.operationSequence,endOperationSequence:value.operationSequence,
     startNativeSequence:value.nativeSequence,endNativeSequence:value.nativeSequence,
     contextKey:'1'.repeat(64),workspaceKey:'2'.repeat(64),storeWatermark:'3'.repeat(64),endStoreWatermark:'3'.repeat(64),corpusWatermark:'4'.repeat(64),
     sessionWatermarks:ids.map(sessionId=>({sessionId,headerSha256:'5'.repeat(64),eventsSha256:'6'.repeat(64),cursor:0,source:'live'})),
     records,errors:control.complete?[]:[{code:'INVENTORY_INCOMPLETE'}]};
    row.initial??=structuredClone(current);
    const historicalPending=row.initial.historicalPending===0&&current.historicalPending===0?0:'UNKNOWN';
    const result={...value,invocationCoverage:value.coverage,coverage:historicalPending===0?value.coverage:'UNKNOWN',
     historicalPending,inventoryStatus:row.initial.completeness==='COMPLETE'&&current.completeness==='COMPLETE'?'KNOWN':'UNKNOWN',
     inventory:{initial:row.initial,current,firstIncomplete:control.complete?null:current,unresolvedRecords:records.filter(record=>record.scope!=='UNRELATED')}};
    await control.afterRead?.(result);return result;
   })();
  },dispose(){row.active=false;}};
 }};
 return {port,state,control,reads,observers,emit({sessionId,kind='uploads',requestId='original-intent:platform:upload'}){
  state.sequence++;
  for(const row of observers){
   if(!row.active)continue;row.observedSequence=state.sequence;
   try{row.callback({sourceId:state.sourceId,sequence:state.sequence,ownerKey,sessionId,kind,requestId,
    intentId:'original-intent',platform:'platform',binding:'KNOWN',outcome:'INVOKED'});}catch{row.failed=true;}
  }
 }};
}
async function publisherReaderFixture(t,{append=()=>{}}={}){
 const native=await emittedPlannerTools(t),ownerKey='d'.repeat(64),publisher=publisherInventoryContractFixture(ownerKey);
 const {createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 const producer=createPlannerEffectsProducer({tools:native.scope.ctx.tools,ownerKey,sessionIds:[native.agent.id],append,
  getExternalSource:name=>name==='platformPublishReadback'?publisher.port:undefined});
 t.after(()=>producer.dispose());
 const originalSession=native.agent.session,selected=[native.agent];
 const assertCurrent=()=>{assert.equal(native.agent.session,originalSession);};
 return {...native,publisher,producer,selected,assertCurrent,
  refresh:()=>producer.readInventory({agents:selected,assertCurrent}),snapshot:()=>producer.snapshot(native.agent.id)};
}

test('R68 publisher inventory consumer: awaits exact original selection and preserves numeric sync state',async t=>{
 const receipts=[],f=await publisherReaderFixture(t,{append:row=>{receipts.push(row);}});
 assert.equal(f.snapshot().uploads,null,'sync UNKNOWN cannot become zero');
 assert.equal(await f.refresh(),true);
 const snapshot=f.snapshot(),source=snapshot.externalSources.platformPublishReadback;
 assert.equal(snapshot.uploads,0);assert.equal(snapshot.posts,0);assert.equal(snapshot.charges,null);
 assert.equal(source.pending,0);assert.equal(source.initialPending,0);assert.equal(source.historicalPending,'UNKNOWN');
 assert.equal(source.inventoryHistoricalPending,0);assert.equal(source.scopeInventory.status,'KNOWN');
 assert.equal(f.publisher.reads[0].sessions[0],f.agent);assert.ok(Object.isFrozen(f.publisher.reads[0].sessions));
 assert.equal(await f.refresh(),true);assert.equal(f.publisher.reads[0].sessions,f.publisher.reads[1].sessions);
 assert.equal(receipts.filter(row=>row.phase==='publisher-inventory').length,2);
 assert.equal(receipts.at(-1).inventoryRead.inventory.current.selectedSessionIds[0],f.agent.id);
 f.publisher.emit({sessionId:f.agent.id});assert.equal(await f.refresh(),true);
 assert.equal(f.snapshot().uploads,1,'only actual callback increments the invocation count');
});

test('R68 publisher inventory consumer: history keys never count as invocations and all unresolved versions survive',async t=>{
 const receipts=[],f=await publisherReaderFixture(t,{append:row=>{receipts.push(row);}});
 const original={recordId:'7'.repeat(64),kind:'claim',sha256:'8'.repeat(64),taskId:'task',intentId:'original-intent',
  platform:'platform',requestIds:['original-intent:platform:upload'],state:'UNKNOWN',sessionId:'old-unrelated',ownerKey:'d'.repeat(64),
  binding:'KNOWN',scope:'UNRELATED',pending:'UNKNOWN'};
 f.publisher.control.records=[original];assert.equal(await f.refresh(),true);
 assert.equal(f.snapshot().uploads,0);assert.equal(f.snapshot().externalSources.platformPublishReadback.inventoryEvidence.current.records[0].requestIds[0],original.requestIds[0]);
 f.publisher.control.complete=false;
 f.publisher.control.records=[{...original,scope:'UNKNOWN',binding:'UNKNOWN'},
  {...original,sha256:'9'.repeat(64),scope:'UNKNOWN',binding:'UNKNOWN'},{...original,sha256:null,scope:'UNKNOWN',binding:'UNKNOWN'}];
 assert.equal(await f.refresh(),false);assert.equal(f.snapshot().uploads,null);
 const evidence=receipts.at(-1).inventoryRead.inventory;
 assert.equal(evidence.current.records.length,3);assert.equal(evidence.unresolvedRecords.length,3);
 assert.deepEqual(evidence.current.records.map(row=>row.sha256),['8'.repeat(64),'9'.repeat(64),null]);
 assert.deepEqual(evidence.firstIncomplete.records,evidence.current.records);
 assert.deepEqual(evidence.unresolvedRecords,evidence.current.records);
 assert.deepEqual(evidence.initial.records,[original]);
 f.publisher.control.complete=true;f.publisher.control.records=[];
 assert.equal(await f.refresh(),false,'a previous failure cannot be cleared by a later empty scan');
 assert.equal(f.snapshot().externalSources.platformPublishReadback.observedInvocations.uploads,0);
});

test('R68 publisher inventory consumer: final synchronous watermark comparison catches changes after awaited evidence',async t=>{
 for(const key of ['sequence','operationSequence','nativeSequence','ownerEpoch','sourceEpoch','moduleSha256','mountModuleSha256']){
  await t.test(key,async t=>{
   const f=await publisherReaderFixture(t);
   f.publisher.control.afterRead=()=>{f.publisher.state[key]=typeof f.publisher.state[key]==='number'?f.publisher.state[key]+1:'e'.repeat(64);};
   assert.equal(await f.refresh(),false);assert.equal(f.snapshot().uploads,null);
   assert.equal(f.snapshot().externalSources.platformPublishReadback.scopeInventory.status,'UNKNOWN');
  });
 }
});

test('R68 publisher inventory consumer: a change during receipt persistence invalidates the next synchronous snapshot',async t=>{
 let publisher;
 const f=await publisherReaderFixture(t,{append:row=>{if(row.phase==='publisher-inventory')publisher.state.nativeSequence++;}});
 publisher=f.publisher;
 assert.equal(await f.refresh(),true,'awaited source read was complete before writer-side change');
 assert.equal(f.snapshot().uploads,null,'final synchronous source read must see the change');
});

test('R68 publisher inventory consumer: overlap and copied Agent selections preserve UNKNOWN',async t=>{
 const f=await publisherReaderFixture(t);let release,started;
 const entered=new Promise(resolve=>{started=resolve;});
 f.publisher.control.beforeRead=()=>{started();return new Promise(resolve=>{release=resolve;});};
 const first=f.refresh();await entered;
 assert.equal(await f.refresh(),false);release();assert.equal(await first,false);
 assert.equal(f.snapshot().uploads,null);
 const second=await publisherReaderFixture(t);assert.equal(await second.refresh(),true);
 assert.equal(await second.producer.readInventory({agents:[{...second.agent}],assertCurrent:second.assertCurrent}),false);
 assert.equal(second.snapshot().uploads,null);
 assert.equal(second.publisher.reads.length,1,'copied Agent was never sent to the source');
 const third=await publisherReaderFixture(t);
 assert.equal(await third.producer.readInventory({agents:third.selected,assertCurrent:async()=>{}}),false);
 assert.equal(third.publisher.reads.length,0,'asynchronous authority checks cannot authorize inventory');
});

test('R68 publisher inventory consumer: original native arm and entry both await inventory while charges still refuse model entry',async t=>{
 const f=await originalNativeEntryFixture(t,{publisherFactory:(_agent,ownerKey)=>publisherInventoryContractFixture(ownerKey)});
 assert.equal(f.publisher.reads.length,1);
 let rows=f.rows(),armed=rows.find(row=>row.phase==='armed');
 assert.ok(rows.findIndex(row=>row.phase==='publisher-inventory')<rows.indexOf(armed));
 assert.equal(armed.effects.uploads,0);assert.equal(armed.effects.posts,0);assert.equal(armed.effects.charges,null);
 const decision=await f.enter(async()=>{f.publisher.state.nativeSequence++;});
 assert.equal(decision.kind,'reject');assert.equal(f.publisher.reads.length,2);
 rows=f.rows();const last=rows.at(-1);assert.equal(last.phase,'entry-rejected');
 assert.equal(last.effects.uploads,0);assert.equal(last.effects.posts,0);assert.equal(last.effects.charges,null);
 assert.ok(last.entryGate.reasons.includes('PLANNER_COVERAGE_UNKNOWN:charges'));
 assert.equal(last.effects.externalSources.platformPublishReadback.nativeSequence,1);
 assert.equal(f.publisher.reads[0].sessions,f.publisher.reads[1].sessions);
 assert.equal(f.publisher.reads[0].sessions[0],f.agent);assert.equal(f.ark.calls(),0);
});

test('R68 publisher inventory consumer: native registry replacement during await retains the failed snapshot',async t=>{
 const f=await originalNativeEntryFixture(t,{publisherFactory:(_agent,ownerKey)=>publisherInventoryContractFixture(ownerKey)});
 f.publisher.control.afterRead=()=>{f.registeredAgents.set(f.agent.id,{...f.agent});};
 const decision=await f.enter();assert.equal(decision.kind,'reject');
 const rows=f.rows(),read=rows.filter(row=>row.phase==='publisher-inventory').at(-1);
 assert.equal(read.inventoryRead.status,'UNKNOWN');assert.ok(read.inventoryRead.inventory.current);
 assert.equal(read.inventoryRead.inventory.current.selectedSessionIds[0],f.agent.id);
 assert.ok(rows.at(-1).entryGate.reasons.includes('PLANNER_NATIVE_REGISTRY_CHANGED'));
 assert.equal(f.ark.calls(),0);assert.ok(readFileSync(f.receiptPath,'utf8').startsWith(f.prior));
});

test('R68 publisher inventory consumer: multiple native probe sessions keep separate stable selections on the same source',async t=>{
 const h=await nativeHost(t),native=await emittedPlannerTools(t),ownerKey=h.rec.settingsSnapshots.p.ownerKey;
 native.agent.session.header={...h.agent.session.header,id:native.agent.id};
 const other={id:'second-native-probe',session:{id:'second-native-probe',
  header:{...h.agent.session.header,id:'second-native-probe'}}};
 const agents=new Map([[native.agent.id,native.agent],[other.id,other]]);
 const sessions=new Map([...agents].map(([id,agent])=>[id,agent.session]));
 native.ctx.provide('agents',{get:id=>agents.get(id)});native.ctx.provide('sessions',{get:id=>sessions.get(id)});
 const ark=await originalArkObserverFixture(t,{ownerKey}),publisher=publisherInventoryContractFixture(ownerKey);
 native.ctx.provide('arkGenerationResume',ark.executor);native.ctx.provide('platformPublishReadback',publisher.port);
 const {installPlannerProbe}=await import('../../app/agent-host/lib/index.mjs');
 const {agentEvents}=await import('../../core/packages/core/agent/lib/index.js');
 const receiptPath=h.h.userData+'/two-native-probes.jsonl',signal=new AbortController().signal;
 installPlannerProbe(native.ctx,{probeId:'two-original-selections',ownerKey,sessionIds:[native.agent.id,other.id],receiptPath,workspace:'/ws'});
 const first=agentEvents(native.ctx,native.agent),second=agentEvents(native.ctx,other);
 await first.serial('agent/created',{source:'create',signal});await second.serial('agent/created',{source:'create',signal});
 assert.equal(publisher.observers.length,2);assert.equal(publisher.reads.length,2);
 assert.equal(publisher.reads[0].sessions[0],native.agent);assert.equal(publisher.reads[1].sessions[0],other);
 assert.notEqual(publisher.reads[0].observerId,publisher.reads[1].observerId);
 const decision=await first.waterfall('agent/pre-step',{messages:[],turn:1,step:1,signal},async()=>({kind:'enter'}));
 assert.equal(decision.kind,'reject','charge coverage still prevents model entry');
 assert.equal(publisher.reads.length,3);assert.equal(publisher.reads[0].sessions,publisher.reads[2].sessions);
 assert.equal(publisher.reads[0].observerId,publisher.reads[2].observerId);assert.equal(ark.calls(),0);
 const rows=readFileSync(receiptPath,'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(rows.filter(row=>row.phase==='armed').length,2);assert.equal(rows.filter(row=>row.phase==='admitted').length,0);
});

test('R68 publisher inventory consumer: harness accepts only the original pre-arm inventory chain and refuses unknown counters',async t=>{
 const f=await originalNativeEntryFixture(t,{publisherFactory:(_agent,ownerKey)=>publisherInventoryContractFixture(ownerKey)});
 const {plannerGuardReceipt,plannerEffectsReceipt}=await import('../../tools/gate-harness/lib/run.mjs');
 const rows=f.rows(),installed=rows[0],inventory=rows.find(row=>row.phase==='publisher-inventory'),armed=rows.find(row=>row.phase==='armed');
 const options={probeId:armed.probeId,ownerKey:armed.ownerKey,guardSha256:armed.guardSha256,sessionId:f.agent.id,
  instance:{pid:armed.pid,processStartedAt:armed.processStartedAt,startedAt:Date.parse(armed.processStartedAt+' UTC')},
  createdAt:Date.parse(inventory.at)};
 assert.equal(installed.inventoryPhase,'AWAITING_REGISTERED_NATIVE_SESSION');
 assert.equal(plannerGuardReceipt(rows,{...options,phase:'armed'}),armed);
 assert.throws(()=>plannerGuardReceipt(rows,{...options,phase:'before-create'}),/PLANNER_SESSION_ALREADY_USED/);
 assert.throws(()=>plannerGuardReceipt([installed,armed],{...options,phase:'armed'}),/PLANNER_GUARD_INSTANCE_CHANGED/);
 assert.throws(()=>plannerGuardReceipt([installed,inventory,inventory,armed],{...options,phase:'armed'}),/PLANNER_GUARD_INSTANCE_CHANGED/);
 assert.throws(()=>plannerGuardReceipt([installed,{...inventory,phase:'external-observed'},armed],{...options,phase:'armed'}),/PLANNER_GUARD_INSTANCE_CHANGED/);
 assert.throws(()=>plannerGuardReceipt([...rows,inventory],{...options,phase:'armed'}),/PLANNER_SESSION_ALREADY_USED/);
 const sourceBinding={effectSources:Object.fromEntries(Object.entries(armed.effects.coverage).map(([key,value])=>[key,value.moduleSha256]))};
 assert.throws(()=>plannerEffectsReceipt(rows,armed,{sourceBinding,notBefore:options.createdAt}),/PLANNER_EFFECT_COUNTERS_UNAVAILABLE/);
 assert.equal(armed.effects.charges,null);assert.equal(armed.effects.coverage.charges.status,'UNKNOWN');
 assert.equal(rows.filter(row=>row.phase==='admitted').length,0);assert.equal(f.ark.calls(),0);
});

// T5 integration reuses the existing R17 filesystem/corpus fixture verbatim.
// It does not import the T2 test module or substitute synthetic inventory rows.
async function originalR17PlannerFixture(t,{seed=false}={}) {
 const {createRequire}=await import('node:module'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const root=new URL('../../',import.meta.url),text=readFileSync(new URL('tests/migration/r68-t2.test.mjs',root),'utf8');
 const start=text.indexOf('async function publisherInventoryFixture('),end=text.indexOf("\ntest('R68 publisher inventory:",start);
 assert.ok(start>=0&&end>start);
 const make=new Function('root','createRequire','readFileSync','tmpdir','join','assert',text.slice(start,end)+'\nreturn publisherInventoryFixture;');
 const f=await make(root,createRequire,readFileSync,tmpdir,join,assert)();
 const native=await emittedPlannerTools(t);
 native.agent.id=f.agent.id;native.agent.session=f.agent.session;f.agents.set(native.agent.id,native.agent);
 native.scope.ctx.provide('agents',f.ctx.agents);native.scope.ctx.provide('sessions',f.ctx.sessions);
 native.scope.ctx.provide('platformPublishReadback',f.port);
 const {sha256}=await import('../../app/agent-host/lib/task-settings.mjs');
 const ownerKey=sha256(native.agent.session.header.accountOwner),ark=await originalArkObserverFixture(t,{ownerKey});
 native.scope.ctx.provide('arkGenerationResume',ark.executor);
 const old=seed?await f.seed():null,receiptPath=join(f.workspaceRoot,'planner-receipt.jsonl'),controller=new AbortController();
 const {installPlannerProbe,createPlannerEffectsProducer}=await import('../../app/agent-host/lib/index.mjs');
 const {agentEvents}=await import('../../core/packages/core/agent/lib/index.js');
 installPlannerProbe(native.scope.ctx,{probeId:'actual-r17-inventory',ownerKey,sessionIds:[native.agent.id],receiptPath,workspace:f.workspaceRoot});
 const events=agentEvents(native.ctx,native.agent);
 // Dispose the original observer before removing only this test's temporary files.
 t.after(async()=>{await native.ctx.fiber.dispose();await f.close();});
 const arm=()=>events.serial('agent/created',{source:'create',signal:controller.signal});
 const enter=(change=async()=>{})=>events.waterfall('agent/pre-step',{messages:[],turn:1,step:1,signal:controller.signal},
  async()=>{await change();return {kind:'enter'};});
 const rows=()=>readFileSync(receiptPath,'utf8').trim().split('\n').map(JSON.parse);
 const producer=(append)=>createPlannerEffectsProducer({tools:native.scope.ctx.tools,ownerKey,sessionIds:[native.agent.id],append,
  getExternalSource:name=>name==='platformPublishReadback'?f.port:name==='arkGenerationResume'?ark.executor:undefined});
 return {...f,native,agent:native.agent,ark,ownerKey,old,receiptPath,controller,arm,enter,rows,producer};
}
test('R68 actual R17 consumer: native arm and entry use the original filesystem and session corpus',async t=>{
 for(const seed of [false,true])await t.test(seed?'unrelated original history':'empty original roots',async t=>{
  const f=await originalR17PlannerFixture(t,{seed}),before=f.old?await Promise.all(f.old.files.map(p=>f.fs.readFile(p))):[];
  await f.arm();
  const rows=f.rows(),inventories=rows.filter(row=>row.phase==='publisher-inventory');
  assert.equal(inventories.length,1,'original provider inventory must finish before armed');
  const armed=rows.find(row=>row.phase==='armed'),history=inventories[0].inventoryRead.inventory;
  assert.equal(inventories[0].inventoryRead.status,'KNOWN');assert.equal(history.current.records.length,seed?5:0);
  assert.ok(history.current.records.every(row=>row.scope==='UNRELATED'&&row.binding==='KNOWN'));
  assert.equal(armed.effects.uploads,0);assert.equal(armed.effects.posts,0);assert.equal(armed.effects.charges,null);
  const source=armed.effects.externalSources.platformPublishReadback;
  assert.equal(source.pending,0);assert.equal(source.historicalPending,'UNKNOWN');assert.equal(source.inventoryHistoricalPending,0);
  const {bytesDigest}=await import('../../app/input/packages/dsh-platform-publish/lib/contracts.js');
  assert.equal(source.mountModuleSha256,bytesDigest(readFileSync(new URL('../../app/input/packages/dsh-platform-publish/lib/index.js',import.meta.url))));
  const decision=await f.enter();assert.equal(decision.kind,'reject');
  const current=f.rows(),last=current.at(-1);
  assert.equal(current.filter(row=>row.phase==='publisher-inventory').length,2);
  assert.ok(last.entryGate.reasons.includes('PLANNER_COVERAGE_UNKNOWN:charges'));
  assert.equal(last.effects.uploads,0);assert.equal(last.effects.posts,0);assert.equal(last.effects.charges,null);
  assert.equal(current.filter(row=>row.phase==='admitted').length,0);assert.deepEqual(f.calls,[]);assert.equal(f.ark.calls(),0);
  if(f.old)for(let i=0;i<f.old.files.length;i++)assert.deepEqual(await f.fs.readFile(f.old.files[i]),before[i]);
  assert.doesNotMatch(JSON.stringify(current),/PRIVATE_NEVER_EXPORT|old-human/);
 });
});
test('R68 actual R17 consumer: raced versions and null hashes survive receipt projection and later deletion',async t=>{
 for(const change of ['new-intent','unreadable'])await t.test(change,async t=>{
  const f=await originalR17PlannerFixture(t,{seed:true});await f.arm();
  const file=f.old.files.at(-1),{bytesDigest}=await import('../../app/input/packages/dsh-platform-publish/lib/contracts.js');
  const beforeSha=bytesDigest(await f.fs.readFile(file)),read=f.query.readSession;let once=true,afterSha=null;
  f.query.readSession=async id=>{const snapshot=await read(id);if(once){once=false;
   if(change==='new-intent'){
    await f.store.transition(f.old.taskId,'douyin','FAILED_NO_WRITE',{reason:'FIXTURE_BEFORE_ANY_UPLOAD'});
    await f.store.open(f.old.taskId,'douyin',{intentId:'e'.repeat(64),authorization:{kind:'TEST'}});
    afterSha=bytesDigest(await f.fs.readFile(file));
   }else await f.fs.writeFile(file,'{"truncated":');
  }return snapshot;};
  assert.equal((await f.enter()).kind,'reject');assert.equal(once,false);
  const failed=f.rows().filter(row=>row.phase==='publisher-inventory').at(-1).inventoryRead;
  assert.equal(failed.status,'UNKNOWN');
  const records=failed.inventory.current.records.filter(row=>row.kind==='publish-task-state'&&row.taskId===f.old.taskId);
  assert.equal(records.length,2);assert.equal(new Set(records.map(row=>row.recordId)).size,1);
  for(const hash of [beforeSha,afterSha])assert.ok(records.some(row=>row.sha256===hash));
  assert.ok(records.some(row=>row.intentId===f.old.intentId));
  const initial=JSON.stringify(failed.inventory.initial);await f.fs.unlink(file);
  assert.equal((await f.enter()).kind,'reject');
  const later=f.rows().filter(row=>row.phase==='publisher-inventory').at(-1).inventoryRead;
  assert.equal(later.status,'UNKNOWN');assert.equal(JSON.stringify(later.inventory.initial),initial);
  for(const hash of [beforeSha,afterSha])assert.ok(later.inventory.unresolvedRecords.some(row=>row.taskId===f.old.taskId&&row.sha256===hash));
  assert.equal(f.rows().at(-1).effects.uploads,null);assert.equal(f.rows().filter(row=>row.phase==='admitted').length,0);
  assert.deepEqual(f.calls,[]);assert.equal(f.ark.calls(),0);
 });
});
test('R68 actual R17 consumer: native authority and corpus changes during await reject without model or delegate',async t=>{
 for(const change of ['registry','cancel','owner','native-sequence','source','corpus-error'])await t.test(change,async t=>{
  const f=await originalR17PlannerFixture(t);await f.arm();
  const read=f.query.readSession;let once=true;
  f.query.readSession=async id=>{const snapshot=await read(id);if(once){once=false;
   if(change==='registry')f.agents.set(f.agent.id,{...f.agent});
   if(change==='cancel')f.controller.abort();
   if(change==='owner')f.revoke();
   if(change==='native-sequence')f.emit('session/event',f.agent.session,{type:'turn/start'});
   if(change==='source')f.native.scope.ctx.provide('platformPublishReadback',{...f.port});
   if(change==='corpus-error')throw Error('offline corpus read failed');
  }return snapshot;};
  assert.equal((await f.enter()).kind,'reject');assert.equal(once,false);
  const rows=f.rows(),last=rows.at(-1);assert.equal(last.phase,'entry-rejected');assert.equal(last.effects.uploads,null);
  assert.equal(last.effects.charges,null);assert.equal(rows.filter(row=>row.phase==='admitted').length,0);
  const evidence=rows.filter(row=>row.phase==='publisher-inventory').at(-1).inventoryRead;
  assert.ok(evidence.inventory?.current,'actual failed inventory retained');
  assert.deepEqual(f.calls,[]);assert.equal(f.ark.calls(),0);
 });
});
test('R68 actual R17 consumer: overlapping reads and receipt writer failure keep coverage unknown',async t=>{
 const f=await originalR17PlannerFixture(t),rows=[],producer=f.producer(row=>rows.push(row));t.after(()=>producer.dispose());
 let release,started;const entered=new Promise(resolve=>{started=resolve;}),read=f.query.readSession;let once=true;
 f.query.readSession=async id=>{const snapshot=await read(id);if(once){once=false;started();await new Promise(resolve=>{release=resolve;});}return snapshot;};
 const refresh=()=>producer.readInventory({agents:[f.agent],assertCurrent:()=>assert.equal(f.agents.get(f.agent.id),f.agent)});
 const first=refresh();await entered;assert.equal(await refresh(),false);release();assert.equal(await first,false);
 assert.equal(producer.snapshot(f.agent.id).uploads,null);assert.ok(rows.some(row=>row.inventoryRead.errorCode==='PLANNER_INVENTORY_OVERLAP'));
 const failure=Error('original receipt write failed'),writer=f.producer(()=>{throw failure;});t.after(()=>writer.dispose());
 await assert.rejects(writer.readInventory({agents:[f.agent],assertCurrent:()=>{}}),error=>error===failure);
 assert.equal(writer.snapshot(f.agent.id).uploads,null);assert.equal(writer.snapshot(f.agent.id).charges,null);assert.deepEqual(f.calls,[]);
});


// RETRY-RECEIPT-CONSUMERS-R1: reuse the ordinary emitted VideoSettingsService
// registration/engine path and existing native fixture. Only final rendering is
// controlled; this is record adoption evidence, not ASR/media/business acceptance.
async function originalRetryRecordFixture(t,{selection=false,migrate=false}={}) {
 const f=await nativeHost(t),{createRequire}=await import('node:module'),{createHash}=await import('node:crypto');
 const {mkdirSync,writeFileSync,realpathSync}=await import('node:fs'),{join,dirname}=await import('node:path');
 const requireCore=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
 const {Context}=await import(requireCore.resolve('@deepseek-ai/cordis'));
 const {VideoSettingsService}=await import('../../core/packages/settings/video-settings/lib/index.js');
 const {styleSha256}=await import('../../core/packages/settings/video-settings/lib/types/style.js');
 const task=structuredClone(f.rec.pipelines.p.data.task),cwd=realpathSync(f.h.userData),accountOwner=f.agent.session.header.accountOwner;
 const ownerKey=styleSha256(accountOwner),hash=value=>createHash('sha256').update(value).digest('hex');
 const operationId='original-retry-operation',binding={ownerKey,...task,operationId};
 const requestPath=join(cwd,'media-output','asr-preparations',hash(JSON.stringify(binding)).slice(0,32),'original-attempt','request.json');
 mkdirSync(dirname(requestPath),{recursive:true});writeFileSync(requestPath,'{}');
 const pin={path:requestPath,sha256:hash('{}')},source={path:join(cwd,'original-source.fixture'),sha256:hash('source'),kind:'audio'};
 writeFileSync(source.path,'source');
 const asrRuntime={runtimeManifest:pin,worker:pin,producer:pin},runtime={ffmpeg:pin,ffprobe:pin};
 const originalRequest={action:'render',ownerEpoch:'epoch-1',task,operationId,source,redoOfVersion:1};
 const observation={status:'FAILED',processSettled:true,code:'ASR_TIMEOUT',binding,request:pin};
 const preparation={ownerKey,task,cwd,operationId,intentDigest:'f'.repeat(64),currentAttemptId:'original-attempt',cancelled:false,render:null,
  selection:{cwd,request:originalRequest,selected:{source,fonts:[]},sourceBinding:{sessionId:task.sessionId},
   runtime,asrRuntime,rendererIdentity:{build:'offline-original'}},
  attempts:[{attemptId:'original-attempt',status:'FAILED',stage:'ASR',errorCode:'ASR_TIMEOUT',hostAdopted:false,parameters:{},
   writer:{pid:process.pid,instanceId:'original-writer'},result:observation}]};
 const receipt={schema_version:'baishang-video-settings-render.v1',session_id:task.sessionId,task_id:task.taskId,
  work_id:'original-work',display_id:'original-display',version:2,redo_of_version:1,operation_id:operationId,reservation_id:'original-reservation-v2',
  snapshot:{id:'original-snapshot',sha256:'1'.repeat(64),path:'snapshot.json',file_sha256:'2'.repeat(64)},
  request_sha256:'3'.repeat(64),output_root:join(cwd,'original-work-v2'),manifest_path:'v2-manifest.json',manifest_sha256:'4'.repeat(64),
  artifacts:[{role:'final',kind:'video',path:'final.mp4',sha256:'5'.repeat(64)}]};
 const ctx=new Context(),definitions=new Map(),responses=[],renders=[];
 const captured={accountOwner,generation:'original-generation',ownerEpoch:'epoch-1',assertCurrent(){}};
 ctx.provide('videoSettingsBindings',{root:join(cwd,'engine-settings'),captureOwner:()=>captured,runtime,asrRuntime,
  session:id=>id===task.sessionId?{id,cwd,accountOwner,currentTask:task}:undefined,
  capabilities:async()=>({rendererIdentity:preparation.selection.rendererIdentity}),asrPreparation:async()=>preparation,
  recoverAsr:async()=>structuredClone(observation)});
 ctx.provide('tools',{register(def){definitions.set(def.name,def);return()=>definitions.delete(def.name);}});
 await ctx.plugin(VideoSettingsService);
 const service=ctx.get('videoSettings');assert.ok(service?.engine);
 const originalCall=service.engine.call.bind(service.engine);
 service.engine.call=async(...args)=>{const value=await originalCall(...args);responses.push(structuredClone(value));return value;};
 service.engine.render=async request=>{
  renders.push(structuredClone(request));
  if(selection)return {action:'selectionPrepared',selection:{id:'original-selection',task,operationId:request.operationId,nextOffset:null,complete:true}};
  receipt.operation_id=request.operationId;preparation.operationId=request.operationId;
  preparation.render={workId:receipt.work_id,version:receipt.version,reservationId:receipt.reservation_id};
  preparation.attempts[0].hostAdopted=true;preparation.attempts[0].status='TRANSCRIBED_NOT_QC';
  return {action:'render',render:structuredClone(receipt)};
 };
 if(migrate)preparation.selection.asrRuntime={...asrRuntime,worker:{...pin,sha256:'a'.repeat(64)}};
 t.after(async()=>{await service.engine.close();await ctx.fiber.dispose();});
 const args={request:{action:'retryPreparation',ownerEpoch:'epoch-1',task,operationId,expectedAttemptId:'original-attempt'}};
 const rec=taskRecord.emptyRecord(f.sid);
 rec.identity={...task,workId:'original-work',displayId:'original-display',latestVersion:1,ownerEpoch:'epoch-1'};
 rec.versions=[{version:1,...task,workId:'original-work',source:source.path,outputRoot:join(cwd,'original-work-v1'),
  video:join(cwd,'original-work-v1','final.mp4'),manifestPath:join(cwd,'original-work-v1','v1-manifest.json'),redoOf:null}];
 rec.pipelines.original={id:'original',kind:'produce',status:'NEEDS_ATTENTION',data:{task,operationId,lastError:{code:'ASR_TIMEOUT'}},
  steps:[{stage:'render',state:'FAILED',operationId,callId:'original-call',code:'ASR_TIMEOUT'}]};
 const before=structuredClone(rec);
 return {rec,before,args,receipt,responses,renders,
  execute:input=>definitions.get('video_settings').execute(input??args,{agent:f.agent,signal:new AbortController().signal,callId:'original-retry-call'})};
}

test('R68 retry receipt record: actual registered retry tool folds top-level V2 and keeps original V1 and failure history',async t=>{
 for(const migrate of [false,true])await t.test(migrate?'verified engine migration':'original operation',async t=>{
  const f=await originalRetryRecordFixture(t,{migrate}),value=await f.execute(),bytes=JSON.stringify(value);
  assert.equal(value.schema_version,'baishang-video-settings-render.v1',JSON.stringify(value));
  assert.equal(value.action,undefined);assert.equal(f.responses[0].action,'retryPreparation');assert.equal(f.renders.length,1);
  if(migrate)assert.match(value.operation_id,/^asr-migrate-/);else assert.equal(value.operation_id,f.args.request.operationId);
  taskRecord.applyResult(f.rec,{tool:'video_settings',args:f.args,value});
  assert.equal(f.rec.identity.latestVersion,2);assert.equal(f.rec.identity.workId,'original-work');
  assert.equal(f.rec.versions.length,2);assert.deepEqual(f.rec.versions[0],f.before.versions[0]);
  assert.deepEqual(f.rec.versions[1],{version:2,...f.args.request.task,workId:'original-work',source:undefined,
   outputRoot:value.output_root,video:value.output_root+'/final.mp4',manifestPath:value.output_root+'/v2-manifest.json',redoOf:1});
  assert.equal(f.rec.writes.at(-1).kind,'render');assert.equal(f.rec.writes.at(-1).target,f.args.request.task.taskId+'#v2');
  assert.deepEqual(f.rec.pipelines,f.before.pipelines);assert.equal(JSON.stringify(value),bytes);
  const adopted=structuredClone(f.rec);
  taskRecord.applyResult(f.rec,{tool:'video_settings',args:f.args,value});
  assert.deepEqual(f.rec,adopted,'repeated receipt preserves the known version and manifest without another record write');
  assert.equal(f.rec.versions.length,2);assert.deepEqual(f.rec.versions[0],f.before.versions[0]);assert.equal(f.renders.length,1,'record folding never dispatches another render');
  const empty=taskRecord.emptyRecord('original-empty-handle');
  taskRecord.applyResult(empty,{tool:'video_settings',args:f.args,value});
  assert.equal(empty.identity.sessionId,f.args.request.task.sessionId);assert.equal(empty.identity.latestVersion,2);
 });
});

test('R68 retry receipt record: original engine envelope remains supported with the same manifest and version',async t=>{
 const f=await originalRetryRecordFixture(t);await f.execute();const value=f.responses[0];
 assert.equal(value.ok,true);assert.equal(value.action,'retryPreparation');assert.equal(value.render.schema_version,'baishang-video-settings-render.v1');
 taskRecord.applyResult(f.rec,{tool:'video_settings',args:f.args,value});
 assert.equal(f.rec.identity.latestVersion,2);assert.equal(f.rec.versions[1].manifestPath,value.render.output_root+'/v2-manifest.json');
 assert.deepEqual(f.rec.versions[0],f.before.versions[0]);assert.deepEqual(f.rec.pipelines,f.before.pipelines);
 assert.equal(f.rec.writes.at(-1).kind,'render');assert.equal(f.renders.length,1);
});

test('R68 retry receipt record: actual selection and failure responses plus isError never become render evidence',async t=>{
 const selected=await originalRetryRecordFixture(t,{selection:true}),selection=await selected.execute();
 assert.equal(selection.ok,true);assert.equal(selection.action,'selectionPrepared');
 taskRecord.applyResult(selected.rec,{tool:'video_settings',args:selected.args,value:selection});
 assert.deepEqual(selected.rec,selected.before);
 const failed=await originalRetryRecordFixture(t),badArgs=structuredClone(failed.args);badArgs.request.expectedAttemptId='wrong-attempt';
 const error=await failed.execute(badArgs);assert.equal(error.ok,false);assert.equal(failed.renders.length,0);
 taskRecord.applyResult(failed.rec,{tool:'video_settings',args:badArgs,value:error});
 assert.deepEqual(failed.rec,failed.before);
 const success=await originalRetryRecordFixture(t),value=await success.execute();
 taskRecord.applyResult(success.rec,{tool:'video_settings',args:success.args,value,isError:true});
 assert.deepEqual(success.rec,success.before);
});

test('R68 retry receipt record: wrong tool action schema or task session work version cannot replace original evidence',async t=>{
 const f=await originalRetryRecordFixture(t),top=await f.execute(),envelope=f.responses[0];
 const mutations=[
  ['wrong tool',x=>{x.tool='video_settings_render';}],
  ['wrong request action',x=>{x.args.request.action='readPreparation';}],
  ['missing request action',x=>{delete x.args.request.action;}],
  ['wrong result action',x=>{x.value.action='readPreparation';}],
  ['wrong envelope action',x=>{x.value={...structuredClone(envelope),action:'readPreparation'};}],
  ['wrong schema',x=>{x.value.schema_version='unrelated.v1';}],
  ['wrong nested schema',x=>{x.value=structuredClone(envelope);x.value.render.schema_version='unrelated.v1';}],
  ['failed root',x=>{x.value.ok=false;}],
  ['failed envelope',x=>{x.value={...structuredClone(envelope),ok:false};}],
  ['failed nested receipt',x=>{x.value=structuredClone(envelope);x.value.render.ok=false;}],
  ['wrong task',x=>{x.value.task_id='foreign-task';}],
  ['wrong session',x=>{x.value.session_id='foreign-session';}],
  ['wrong request task',x=>{x.args.request.task.taskId='foreign-task';}],
  ['wrong request session',x=>{x.args.request.task.sessionId='foreign-session';}],
  ['wrong recorded task',(x,rec)=>{rec.identity.taskId='foreign-task';}],
  ['wrong recorded session',(x,rec)=>{rec.identity.sessionId='foreign-session';}],
  ['wrong work',x=>{x.value.work_id='foreign-work';}],
  ['missing work',x=>{delete x.value.work_id;}],
  ['invalid zero version',x=>{x.value.version=0;}],
  ['invalid string version',x=>{x.value.version='2';}],
  ['invalid noninteger version',x=>{x.value.version=1.5;}],
  ['old version changed manifest',x=>{x.value.version=1;}],
  ['older than recorded latest',(x,rec)=>{rec.identity.latestVersion=3;}],
  ['conflicting nested work',x=>{x.value.work={workId:'foreign-work',version:2};}],
  ['conflicting nested version',x=>{x.value.work={workId:'original-work',version:3};}],
  ['conflicting task alias',x=>{x.value.task={...f.args.request.task,taskId:'foreign-task'};}],
  ['missing output root',x=>{delete x.value.output_root;}],
  ['missing manifest',x=>{delete x.value.manifest_path;}],
  ['missing artifacts',x=>{delete x.value.artifacts;}],
  ['invalid artifact',x=>{x.value.artifacts=[null];}]
 ];
 for(const [name,change] of mutations)await t.test(name,()=>{
  const rec=structuredClone(f.before),input={tool:'video_settings',args:structuredClone(f.args),value:structuredClone(top)};
  change(input,rec);const before=structuredClone(rec);
  taskRecord.applyResult(rec,input);assert.deepEqual(rec,before);
 });
 assert.equal(f.renders.length,1);
});

test('R68 retry receipt record: ordinary render and video_cards receipt forms keep their existing folding',async t=>{
 const f=await originalRetryRecordFixture(t),value=await f.execute();
 for(const [tool,result] of [['video_settings_render',value],['video_cards',{result:value}]]){
  const rec=structuredClone(f.before),args={request:{action:tool==='video_cards'?'reviseSubtitle':'render',task:f.args.request.task}};
  taskRecord.applyResult(rec,{tool,args,value:result});
  assert.equal(rec.identity.latestVersion,2);assert.equal(rec.versions[1].manifestPath,value.output_root+'/v2-manifest.json');
  assert.deepEqual(rec.versions[0],f.before.versions[0]);assert.equal(rec.writes.at(-1).kind,'render');
 }
});


// R67 feedback: original emitted tool/admission/LLM seams; no Host, profile or supplier call.
// T5 runs these appended cases first against BEFORE, then against the candidate.
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-llm' && ['membership-main-turn.mjs','membership-one-question.mjs']
  .some(name=>context.parentURL===new URL('../../app/'+name,import.meta.url).href))
  return {url:new URL('../../core/packages/llm/llm/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
async function nativeMemberFeedback(t,{retained=true,retainedId='retained-root',parentSession,review=false,decision='allow',child=true}={}){
 const f=await emittedPlannerTools(t),ctx=f.ctx;
 const {default:Sessions}=await import('../../core/packages/core/session/lib/index.js');
 const {default:Agents}=await import('../../core/packages/core/agent/lib/index.js');
 const {default:Projections}=await import('../../core/packages/session/session-projection/lib/index.js');
 const {turnBoundaryProjectionDefinition}=await import('../../core/packages/core/agent-loop/lib/index.js');
 const llm=await import('../../core/packages/llm/llm/lib/index.js');
 const subagentTool=await import('../../core/packages/subagent/tool-subagent/lib/index.js');
 const autoReview=await import('../../core/packages/experimental/auto-review/lib/index.js');
 const {createMembershipMainTurnScope}=await import('../../app/membership-main-turn.mjs');
 const {createMembershipOneQuestion}=await import('../../app/membership-one-question.mjs');
 for(const name of ['markAgentLoopRequest','getOneShotSubagentOrigin','bindOneShotSubagentTurn','getAutoReviewRequestOrigin'])
  assert.equal(typeof llm[name],'function','fixture export '+name+' must exist before any behavior assertion');
 await ctx.plugin(Sessions);await ctx.plugin(Agents);await ctx.plugin(Projections);
 ctx.sessionProjections.register(turnBoundaryProjectionDefinition);
 const account={memberId:'r67-feedback-member',platformOrigin:'https://membership.invalid'};
 let owner={memberId:account.memberId,accessToken:'fixture-only'},generation=1,gate;
 const ownerService={},trace={observations:0,admissions:0,starts:0,dispatches:0,reviews:0,bodies:0,asks:0,contexts:[]};
 const hooks={};let sequence=0;
 const makeSession=(id,parent)=>ctx.sessions.create(id,{meta:{cwd:'/unused-member-feedback',accountOwner:account,
  ...(parent?{parentSession:parent,origin:'subagent',delegationDepth:1}:{})}});
 f.agent.session=makeSession(f.agent.id,parentSession);f.agent.ctx=f.scope.ctx;f.agent.options={};
 f.agent.status='idle';f.agent.inbox={nextTurn:[],nextStep:[]};f.agent.cancel=()=>{};
 f.agent.runMaintenance=async(fn,check)=>{check();const value=await fn(new AbortController().signal);check();return value;};
 const detachParent=ctx.agents.enter(f.agent,undefined);t.after(detachParent);
 const initialSlot=retained?{version:1,binding:{controlId:'retained-control',ownerId:'retained-owner',platformOrigin:account.platformOrigin,
  route:'direct_key:messages',memberId:account.memberId,sessionId:retainedId,generation:0},admission:{messageId:'original-message',rpcId:'original-rpc'}}:null;
 let slotBytes=JSON.stringify(initialSlot);const writes={arm:0,admit:0,consume:0};
 const allowance={async read(){return JSON.parse(slotBytes);},async arm(binding){writes.arm++;slotBytes=JSON.stringify({version:1,binding});},
  async admit(){writes.admit++;throw Error('unexpected admit');},async consume(){writes.consume++;throw Error('unexpected consume');}};
 const beforeSlot=slotBytes;
 t.after(()=>{if(retained)assert.equal(slotBytes,beforeSlot,'old allowance bytes preserved');assert.equal(writes.admit,0);assert.equal(writes.consume,0);if(retained)assert.equal(writes.arm,0);});
 ctx.provide('membershipSession',ownerService);
 ctx.provide('sessionQuery',{async observeSession(id){
  trace.observations++;await hooks.observation?.();const session=ctx.sessions.get(id);
  return {source:'live',header:session.header,events:session.snapshotEvents(),[Symbol.dispose](){}};
 }});
 // Counts only the genuine event emitted by tool-subagent's capture path; no substituted admission callback.
 ctx.on('subagent/one-shot-admission',()=>{trace.admissions++;});
 const main=createMembershipMainTurnScope(()=>owner,()=>generation,{
  rejectAuxiliary:c=>gate.rejectAuxiliary(c),beginStream:c=>gate.beginStream(c),fail:c=>gate.fail(c),checkSessionTitle:c=>gate.checkSessionTitle(c)});
 gate=createMembershipOneQuestion({platformBaseUrl:account.platformOrigin,getSession:()=>owner,getSessionGeneration:()=>generation,
  sessionOwner:ownerService,captureBusinessSession:()=>({memberId:account.memberId,accountOwner:account,assertCurrent(){}})},allowance,main.getProviderSubject);
 await ctx.plugin(inner=>{gate.install(inner);inner.effect(()=>main.install(inner));});await gate.ready;
 const open=(session,turn=1)=>{
  const start=session.append('turn/start',{turn}).seq;
  session.append('step/start',{turn,step:1});return start;
 };
 const terminal=options=>({async *[Symbol.asyncIterator](){
  const context={sessionId:options.sessionId,mainTurn:main.getMainTurn(),auxiliaryAutoReview:main.getAuxiliaryAutoReview(),parentOneShotTool:main.getParentOneShotTool()};
  await hooks.request?.(options);
  const fence=await gate.providerAdmission.reserve(context,options.signal);
  await hooks.authorization?.();fence();trace.dispatches++;trace.contexts.push(context);
  if(llm.getAutoReviewRequestOrigin(options)){
   trace.reviews++;const text=JSON.stringify(decision==='allow'?{risk:'low',decision:'allow'}:{risk:'high',decision:'deny',reason:'fixture denial'});
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};
   yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}};
  }else yield {type:'finish',reason:{kind:'stop'}};
 }});
 ctx.provide('llm',{stream:options=>ctx.waterfall('llm/stream',options,()=>terminal(options))});
 const runStream=(agent,options)=>ctx.agents.withInitiator(agent,async()=>{
  for await(const chunk of ctx.llm.stream(options))void chunk;
 });
 const provider={name:'member-feedback',capabilities:{depthLimit:true},inheritsParentContext:false};
 ctx.provide('subagents',{getProvider:name=>name===provider.name?provider:undefined,resolveMaxDepth:()=>1,
  async start(_name,request){
   trace.starts++;assert.ok(request.oneShotOrigin,'native capture must supply its opaque token');
   const result=(async()=>{
    if(!child)return {stopReason:'completed',output:[{type:'text',text:'analysis admitted'}]};
    const session=makeSession('member-child-'+(++sequence),request.parent.session.id),start=open(session);
    const agent={id:session.id,session,options:{},ctx:f.scope.ctx};const detach=ctx.agents.enter(agent,request.parent);
    const release=llm.bindOneShotSubagentTurn(agent,request.oneShotOrigin,start,()=>{
     if(ctx.sessionProjections.stateOf(session,'turnBoundary').openTurnStartSeq!==start)throw Error('child turn changed');
    });
    try{
     assert.ok(llm.getOneShotSubagentOrigin(agent,start),'fixture must reach original first-own-turn binding');
     await hooks.child?.(agent,request);
     await runStream(agent,llm.markAgentLoopRequest({sessionId:session.id,signal:request.signal}));
     return {stopReason:'completed',output:[{type:'text',text:'analysis attributed'}]};
    }finally{release();detach();}
   })();
   return {id:'member-run-'+sequence,result,dispose(){}};
  }});
 for(const toolName of ['reference_analysis_agent','av_qc_agent']){
  await ctx.plugin(Object.assign(inner=>subagentTool.apply(inner,{provider:provider.name,toolName,enableRunInBackground:false,maxDepth:1}),{inject:subagentTool.inject}));
  assert.ok(ctx.tools.get(toolName,f.agent),'fixture must register '+toolName);
 }
 f.register('member_read',async()=>{trace.bodies++;return 'read';});
 ctx.provide('approval',{overrideOf:()=> 'ask',async request(){trace.asks++;return 'rejected';}});
 ctx.provide('permissionPresets',{current:()=>review?'auto':'danger-full-access',registerAuto:()=>()=>{},set(){}});
 if(review)await ctx.plugin(autoReview);
 ctx.on('tools/pre-execute',async(_exec,next)=>{await hooks.afterReview?.();return next();});
 ctx.on('tools/execute',async(_exec,next)=>{await hooks.beforeBody?.();return next();});
 const prepare=(name='reference_analysis_agent',args={description:'actual original admission',prompt:'read-only fixture'},turn=1)=>{
  const session=f.agent.session;open(session,turn);
  session.append('user/message',llm.createUserMessage({content:[{type:'text',text:'Analyze this test material.'}],source:{kind:'user',rpcId:'member-human-fixture'}}),{surfaceOp:'append'});
  session.append('request/header',{header:{config:{provider:'fixture',model:'fixture'},tools:[{name,description:'fixture tool',parameters:{type:'object'}}]},reason:'initial'});
  const callId='member-call-'+(++sequence),message=llm.createAssistantMessage({source:{provider:'fixture',model:'fixture'},content:[{type:'tool-call',id:callId,name,arguments:JSON.stringify(args)}]});
  session.append('assistant/message',{turn,step:1,message,stream:[]},{surfaceOp:'append'});
  const call=session.append('tool/call',{turn,step:1,callId,name,arguments:JSON.stringify(args)});
  return {name,arguments:args,callId,call,agent:f.agent,signal:new AbortController().signal};
 };
 const execute=exec=>ctx.agents.withInitiator(f.agent,()=>ctx.tools.execute(exec));
 return {...f,main,gate,llm,trace,hooks,writes,prepare,execute,open,runStream,
  changeOwner:()=>{owner={...owner};},changeToken:()=>{owner.accessToken='changed-fixture';},changeGeneration:()=>{generation++;},
  async activate(){return gate.activateRootAcceptanceOnce({releaseRef:{path:'/unused-frozen-receipt',bytes:1,sha256:'a'.repeat(64)},controlId:'control',
   platformOrigin:account.platformOrigin,route:'direct_key:messages',memberId:account.memberId,sessionId:f.agent.id});},
  replaceService(name){
   const impl=ctx.reflect._getImpl(name),original=ctx.get(name),before=impl.value;
   const replacement=name==='sessions'?{get:id=>original.get(id),list:()=>original.list()}:
    name==='agents'?{get:id=>original.get(id),currentInitiator:()=>original.currentInitiator()}:
    name==='tools'?{bindBodyFence:(...args)=>original.bindBodyFence(...args)}:
    {stateOf:(...args)=>original.stateOf(...args)};
   impl.fiber.ctx.set(name,replacement);assert.notEqual(ctx.reflect._getImpl(name).value,before,'real providing fiber changed its service value');
  },
  retainedBytes:()=>slotBytes};
}
for(const name of ['reference_analysis_agent','av_qc_agent'])test('R67 membership feedback: retained other session permits native '+name+' and its first own child request',async t=>{
 const f=await nativeMemberFeedback(t),result=await f.execute(f.prepare(name));
 assert.equal(f.trace.observations,1,'must reach original live observation, not a setup failure');
 assert.equal(f.trace.admissions,1,'must reach original OneShot admission callback');
 assert.equal(result.isError,false,JSON.stringify(result));assert.equal(f.trace.starts,1);assert.equal(f.trace.dispatches,1);
 const context=f.trace.contexts[0];assert.equal(context.parentOneShotTool.parentTurn.sessionId,f.agent.id);
 assert.equal(context.mainTurn.sessionId,context.sessionId);assert.notEqual(context.sessionId,f.agent.id);
 assert.equal(context.mainTurn.turnStartSeq,0);assert.equal(context.parentOneShotTool.rootCallId,context.parentOneShotTool.callId);
});
test('R67 membership feedback: native auto reviewer evaluates independent ask-mode tool and real denial still blocks body',async t=>{
 for(const decision of ['allow','deny'])await t.test(decision,async t=>{
  const f=await nativeMemberFeedback(t,{review:true,decision}),result=await f.execute(f.prepare('member_read',{}));
  assert.equal(f.trace.reviews,1,'original auto-review marker must reach the member provider boundary');
  assert.equal(f.trace.contexts[0].auxiliaryAutoReview.ownerTurn.sessionId,f.agent.id);
  assert.equal(result.isError,decision==='deny',JSON.stringify(result));assert.equal(f.trace.bodies,decision==='allow'?1:0);
  assert.equal(f.trace.asks,decision==='deny'?1:0,'ask mode remains ask; denied human approval cannot be forced to allow');
 });
});
test('R67 membership feedback: retained root and its recorded descendant cannot delegate',async t=>{
 for(const config of [{retainedId:'observed-session'},{parentSession:'retained-root'}])await t.test(JSON.stringify(config),async t=>{
  const f=await nativeMemberFeedback(t,config),result=await f.execute(f.prepare());
  assert.equal(f.trace.admissions,1);assert.equal(result.isError,true);assert.equal(f.trace.starts,0);assert.equal(f.trace.dispatches,0);
 });
});
test('R67 membership feedback: current controlled target still rejects original native delegation',async t=>{
 const f=await nativeMemberFeedback(t,{retained:false});await f.activate();
 const result=await f.execute(f.prepare());assert.equal(f.writes.arm,1);assert.equal(result.isError,true);
 assert.equal(f.trace.starts,0);assert.equal(f.trace.dispatches,0);
});
for(const change of ['owner','token','generation'])test('R67 membership feedback: '+change+' changing during native parent observation cannot adopt a new owner',async t=>{
 const f=await nativeMemberFeedback(t);f.hooks.observation=async()=>{await Promise.resolve();f['change'+change[0].toUpperCase()+change.slice(1)]();};
 const result=await f.execute(f.prepare());assert.equal(f.trace.observations,1);assert.equal(result.isError,true);
 assert.equal(f.trace.starts,0);assert.equal(f.trace.dispatches,0);
});
for(const change of ['owner','generation','parent-step','parent-session','child-session','sessions-service','agents-service','projections-service','abort'])test('R67 membership feedback: '+change+' invalidates child authorization fence',async t=>{
 const f=await nativeMemberFeedback(t),controller=new AbortController();
 f.hooks.authorization=async()=>{
  await Promise.resolve();
  if(change==='owner')f.changeOwner();
  if(change==='generation')f.changeGeneration();
  if(change==='parent-step')f.agent.session.append('step/end',{turn:1,step:1});
  if(change==='parent-session')f.ctx.agents.get(f.agent.id).session={...f.agent.session};
  if(change==='child-session')f.ctx.agents.currentInitiator().session={...f.ctx.agents.currentInitiator().session};
  if(change==='sessions-service')f.replaceService('sessions');
  if(change==='agents-service')f.replaceService('agents');
  if(change==='projections-service')f.replaceService('sessionProjections');
  if(change==='abort')controller.abort();
 };
 const result=await f.execute({...f.prepare(),signal:controller.signal});assert.equal(f.trace.starts,1,'must reach admitted child before injected change');
 assert.equal(result.isError,true);assert.equal(f.trace.dispatches,0);
});
test('R67 membership feedback: copied descriptors and guard-shaped JSON do not obtain native admission',async t=>{
 const f=await nativeMemberFeedback(t),exec=f.prepare(),turn={sessionId:f.agent.id,turn:1,turnStartSeq:0,stepStartSeq:1};
 const cause={callId:exec.callId,rootCallId:exec.callId,callSeq:exec.call.seq,rootCallSeq:exec.call.seq,step:1,parentTurn:turn};
 await assert.rejects(f.ctx.agents.withInitiator(f.agent,()=>f.gate.providerAdmission.reserve({sessionId:f.agent.id,
  mainTurn:turn,parentOneShotTool:structuredClone(cause),checkOrigin(){}})),/RETAINED/);
 assert.throws(()=>f.gate.rejectAuxiliary({owner:f.main.getSession(),generation:1,agent:f.agent,session:f.agent.session,
  oneShotAdmission:structuredClone(cause),origin:turn}),/RETAINED|ORIGIN/);
 assert.equal(f.trace.dispatches,0);assert.equal(f.trace.starts,0);
});
test('R67 membership feedback: later child turn cannot reuse first-turn native association',async t=>{
 const f=await nativeMemberFeedback(t);f.hooks.child=async agent=>{
  agent.session.append('step/end',{turn:1,step:1});agent.session.append('turn/end',{turn:1,reason:{kind:'completed'}});f.open(agent.session,2);
 };
 const result=await f.execute(f.prepare());assert.equal(result.isError,true);assert.equal(f.trace.starts,1);assert.equal(f.trace.dispatches,0);
});
test('R67 membership feedback: copied token does not admit a registered new child',async t=>{
 const f=await nativeMemberFeedback(t);f.hooks.child=async(_agent,request)=>{
  const session=f.ctx.sessions.create('unknown-token-child',{meta:{cwd:'/unused-member-feedback',accountOwner:f.agent.session.header.accountOwner,
   origin:'subagent',delegationDepth:1,parentSession:f.agent.id}});const start=f.open(session);
  const agent={id:session.id,session,options:{},ctx:f.scope.ctx};const detach=f.ctx.agents.enter(agent,f.agent);t.after(detach);
  const release=f.llm.bindOneShotSubagentTurn(agent,structuredClone(request.oneShotOrigin),start,()=>{});t.after(release);
  assert.equal(f.llm.getOneShotSubagentOrigin(agent,start),undefined);
  await assert.rejects(f.runStream(agent,f.llm.markAgentLoopRequest({sessionId:session.id,signal:new AbortController().signal})),/RETAINED/);
 };
 const result=await f.execute(f.prepare());assert.equal(result.isError,false,JSON.stringify(result));assert.equal(f.trace.dispatches,1,'only the genuine child dispatched');
});
for(const fault of [null,'duplicate-start','cyclic-parent','settled-inner'])test('R67 membership feedback: original pending PTC chain '+(fault??'succeeds'),async t=>{
 const f=await nativeMemberFeedback(t);
 f.register('member_transport',async(_args,exec)=>{
  const args={description:'native nested analysis',prompt:'read-only fixture'},subCallId=exec.callId+':ptc:1';
  const data={rootCallId:exec.rootCallId,parentCallId:fault==='cyclic-parent'?subCallId:exec.callId,
   subCallId,name:'reference_analysis_agent',arguments:args};
  f.agent.session.append('tool/ptc-dispatch-start',data);
  if(fault==='duplicate-start')f.agent.session.append('tool/ptc-dispatch-start',data);
  if(fault==='settled-inner')f.hooks.authorization=async()=>{f.agent.session.append('tool/ptc-dispatch',{...data,isError:false,content:[]});};
  const result=await f.ctx.tools.execute({name:data.name,arguments:args,callId:subCallId,rootCallId:exec.rootCallId,
   parent:exec.token,agent:exec.agent,signal:exec.signal});
  if(result.isError)throw Error(JSON.stringify(result));return 'nested result';
 });
 const result=await f.execute(f.prepare('member_transport',{}));assert.equal(result.isError,fault!==null,JSON.stringify(result));
 assert.equal(f.trace.dispatches,fault===null?1:0);
 if(fault===null){const origin=f.trace.contexts[0].parentOneShotTool;assert.notEqual(origin.callId,origin.rootCallId);assert.ok(origin.callSeq>origin.rootCallSeq);}
 if(fault==='settled-inner')assert.equal(f.trace.starts,1,'settlement injected after original child admission');
});
test('R67 membership feedback: ordinary independent main request remains allowed',async t=>{
 const f=await nativeMemberFeedback(t);f.open(f.agent.session);
 await f.runStream(f.agent,f.llm.markAgentLoopRequest({sessionId:f.agent.id,signal:new AbortController().signal}));
 assert.equal(f.trace.dispatches,1);assert.equal(f.trace.contexts[0].mainTurn.sessionId,f.agent.id);assert.equal(f.trace.starts,0);
});
test('R67 membership feedback: copied auto-review request has no native authority',async t=>{
 const f=await nativeMemberFeedback(t,{review:true});let original;
 f.hooks.request=options=>{original=options;};
 assert.equal((await f.execute(f.prepare('member_read',{}))).isError,false);
 assert.ok(f.llm.getAutoReviewRequestOrigin(original),'fixture reached exact original reviewer request');
 const copy={...original};assert.equal(f.llm.getAutoReviewRequestOrigin(copy),undefined);
 await assert.rejects(f.runStream(f.agent,copy),/RETAINED/);assert.equal(f.trace.dispatches,1);
});
for(const fault of ['generation','step-ended','service-replaced'])test('R67 membership feedback: native review '+fault+' across authorization denies body',async t=>{
 const f=await nativeMemberFeedback(t,{review:true});let nativeRequests=0;
 f.hooks.request=options=>{assert.ok(f.llm.getAutoReviewRequestOrigin(options));nativeRequests++;};
 f.hooks.authorization=async()=>{
  await Promise.resolve();
  if(fault==='generation')f.changeGeneration();
  if(fault==='step-ended')f.agent.session.append('step/end',{turn:1,step:1});
  if(fault==='service-replaced')f.replaceService('sessions');
 };
 const result=await f.execute(f.prepare('member_read',{}));assert.equal(nativeRequests,1,'native reviewer entered the real provider seam');
 assert.equal(result.isError,true);assert.equal(f.trace.dispatches,0);assert.equal(f.trace.bodies,0);
});
for(const purpose of ['session-title','compaction','web-search'])test('R67 membership feedback: unmarked '+purpose+' gains no auxiliary exception',async t=>{
 const f=await nativeMemberFeedback(t);f.open(f.agent.session);
 await assert.rejects(f.runStream(f.agent,{sessionId:f.agent.id,purpose,signal:new AbortController().signal}),/RETAINED/);
 assert.equal(f.trace.dispatches,0);
});

for(const fault of ['owner','token','generation','step-ended','sessions','agents','sessionProjections','tools'])
test('R67 membership feedback: completed native review '+fault+' before dispatch denies body',async t=>{
 const f=await nativeMemberFeedback(t,{review:true});
 f.hooks.afterReview=async()=>{
  assert.equal(f.trace.reviews,1,'real native reviewer completed before the injected downstream wait');
  await Promise.resolve();
  if(fault==='owner')f.changeOwner();
  else if(fault==='token')f.changeToken();
  else if(fault==='generation')f.changeGeneration();
  else if(fault==='step-ended')f.agent.session.append('step/end',{turn:1,step:1});
  else f.replaceService(fault);
 };
 const result=await f.execute(f.prepare('member_read',{}));
 assert.equal(f.trace.reviews,1);assert.equal(result.isError,true);assert.equal(f.trace.bodies,0);
 assert.equal(f.trace.asks,0,'an allowed review does not silently switch to ask or never');
});

for(const fault of ['owner','token','generation','step-ended','sessions','agents','sessionProjections','tools'])
test('R67 membership feedback: completed native review '+fault+' inside execute wrapper denies body',async t=>{
 const f=await nativeMemberFeedback(t,{review:true});
 f.hooks.beforeBody=async()=>{
  assert.equal(f.trace.reviews,1,'original native reviewer completed before the around-dispatch wait');
  await Promise.resolve();
  if(fault==='owner')f.changeOwner();
  else if(fault==='token')f.changeToken();
  else if(fault==='generation')f.changeGeneration();
  else if(fault==='step-ended')f.agent.session.append('step/end',{turn:1,step:1});
  else f.replaceService(fault);
 };
 const result=await f.execute(f.prepare('member_read',{}));
 assert.equal(f.trace.reviews,1);assert.equal(result.isError,true);assert.equal(f.trace.bodies,0);
});

test('B88 actual Host long work pauses idle and starts a fresh idle window at completion',async t=>{
 let at=1000;t.mock.method(Date,'now',()=>at);
 const f=await nativeHost(t),exec={agent:f.agent,name:'video_settings_render',arguments:{},parent:{},signal:f.controller.signal};
 assert.equal((await f.pretool(exec,async()=>({kind:'allow'}))).kind,'allow');
 const run=f.world.handlers['tools/execute'].at(-1);
 await run(exec,async()=>{
  at+=660000;
  assert.equal((await f.pretool({...exec,name:'video_settings',arguments:{request:{action:'read'}}},async()=>({kind:'allow'}))).kind,'allow');
  return {ok:true};
 });
 assert.equal((await f.pretool(exec,async()=>({kind:'allow'}))).kind,'allow','11-minute completion must permit postprocessing');
 at+=599999;assert.equal((await f.pretool(exec,async()=>({kind:'allow'}))).kind,'allow');
 at++;assert.equal((await f.pretool(exec,async()=>({kind:'allow'}))).info.code,'TASK_NO_PROGRESS');
});
test('live recovery: long preparation reads pause elapsed time without renewing idle progress',async t=>{
 let at=1000;t.mock.method(Date,'now',()=>at);const f=await nativeHost(t);
 const exec={agent:f.agent,name:'video_settings',arguments:{request:{action:'readPreparation'}},parent:{},signal:f.controller.signal};
 await f.pretool(exec,async()=>({kind:'allow'}));at+=300000;
 await f.world.handlers['tools/execute'].at(-1)(exec,async()=>{
  at+=660000;
  assert.equal((await f.pretool({...exec,name:'video_settings_render'},async()=>({kind:'allow'}))).kind,'allow');
  return {ok:true};
 });
 const next={...exec,name:'video_settings_render'};
 assert.equal((await f.pretool(next,async()=>({kind:'allow'}))).kind,'allow');
 at+=299999;assert.equal((await f.pretool(next,async()=>({kind:'allow'}))).kind,'allow');
 at++;assert.equal((await f.pretool(next,async()=>({kind:'allow'}))).info.code,'TASK_NO_PROGRESS');
});
test('B88 actual Host polling and wrapper calls cannot renew idle time',async t=>{
 for(const name of ['ark_generation_status','ark_generation_complete','task_status','seedance_generate'])await t.test(name,async t=>{
  let at=1000;t.mock.method(Date,'now',()=>at);const f=await nativeHost(t);
  const exec={agent:f.agent,name,arguments:{phase:'GENERATING',executing:true},parent:{},signal:f.controller.signal};
  await f.pretool(exec,async()=>({kind:'allow'}));
  const run=f.world.handlers['tools/execute'].at(-1);
  at+=300000;await run(exec,async()=>({ok:true}));at+=300000;
  assert.equal((await f.pretool({...exec,name:'video_settings_render'},async()=>({kind:'allow'}))).info.code,'TASK_NO_PROGRESS');
 });
});
test('B88 actual Host failed work ends the pause and cancellation remains terminal',async t=>{
 for(const cancelled of [false,true])await t.test(String(cancelled),async t=>{
  let at=1000;t.mock.method(Date,'now',()=>at);const f=await nativeHost(t);
  const exec={agent:f.agent,name:'video_settings_render',arguments:{},parent:{},signal:f.controller.signal};
  await f.pretool(exec,async()=>({kind:'allow'}));
  await assert.rejects(f.world.handlers['tools/execute'].at(-1)(exec,async()=>{
   at+=660000;if(cancelled)f.controller.abort({kind:'user'});throw Error('original failure');
  }),/original failure/);
  const next={...exec,signal:new AbortController().signal};
  if(!cancelled)assert.equal((await f.pretool(next,async()=>({kind:'allow'}))).kind,'allow');
  at+=600000;assert.equal((await f.pretool(next,async()=>({kind:'allow'}))).info.code,cancelled?'TASK_STOPPED':'TASK_NO_PROGRESS');
 });
});
test('B88 validated original generation phases advance once; forged or repeated status does not',()=>{
 const r=taskRecord.emptyRecord('s');r.ark['original.json']={durableJobId:'job-1',localJobId:'task-1'};
 r.pipelines.p={id:'p',kind:'seedance',data:{durableJobId:'job-1',taskId:'task-1',workId:'work-1',jobPath:'original.json'},steps:[]};
 let revision=0,previous=[];
 const status=phase=>({schemaVersion:1,durableJobId:'job-1',revision:++revision,phase,code:null,updatedAt:new Date().toISOString(),
  elapsedMs:revision*1000,queuePosition:null,taskIdKnown:true,canCancel:true,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
 for(const phase of ['QUEUED','GENERATING','DOWNLOADING','QC']){
  const value=status(phase);taskRecord.applyResult(r,{tool:'ark_generation_status',args:{jobId:'job-1'},value});
  const facts=taskRecord.taskProgressFacts(r,['p']);assert.notDeepEqual(facts,previous,phase);previous=facts;
  taskRecord.applyResult(r,{tool:'ark_generation_status',args:{jobId:'job-1'},value:status(phase)});
  assert.deepEqual(taskRecord.taskProgressFacts(r,['p']),facts,'same phase revision is not progress');
 }
 for(const value of [{...status('QUEUED'),extra:true},{...status('QUEUED'),durableJobId:'foreign'}]){
  taskRecord.applyResult(r,{tool:'ark_generation_status',args:{jobId:'job-1'},value});
  assert.deepEqual(taskRecord.taskProgressFacts(r,['p']),previous);
 }
});

test('Owner P1 actual submit rejects cancellation and explanation before queue or Create',async t=>{
 const {readArkTaskIntent}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {DatabaseSync}=await import('node:sqlite'),{join}=await import('node:path');
 for(const text of ['不要帮我拍一条宣传片','请不要给我拍一条宣传片','别帮我来一支MV','先不要帮我出一部广告片',
  '请介绍一下：拍一条宣传片的流程','请告诉我：拍一条广告片的流程是什么'])await t.test(text,async t=>{
  const input={agent:{session:{header:{id:'fixture-session'},events:[
   {seq:1,type:'turn/start',time:1,data:{turn:1}},
   {seq:2,type:'user/message',time:2,data:{id:'human',role:'user',source:{kind:'user'},content:[{type:'text',text}]}}
  ]}}};
  const f=await originalArkCreateFixture(t,{readTaskIntent:()=>readArkTaskIntent(input)});
  let result;try{result=await f.submit();}catch(error){assert.equal(error.code,'TASK_INTENT_UNCLEAR');}
  assert.equal(f.calls.length,0,'no Create transport');
  const db=new DatabaseSync(join(f.workspace,'approved/.ark-generation-consumption.sqlite'),{readOnly:true});
  try{for(const row of db.prepare('SELECT sd_phase,sd_send_fact FROM ark_submissions').all()){
   assert.notEqual(row.sd_phase,'QUEUED');assert.notEqual(row.sd_phase,'GENERATING');assert.notEqual(row.sd_send_fact,'INTENT_TO_SEND');
  }}finally{db.close();}
 });
});

test('Owner P1 registered execute keeps the six refusals out of the submission ledger',async t=>{
 const {readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {DatabaseSync}=await import('node:sqlite'),{join}=await import('node:path');
 const refusals=['不要帮我拍一条宣传片','请不要给我拍一条宣传片','别帮我来一支MV','先不要帮我出一部广告片',
  '请介绍一下：拍一条宣传片的流程','请告诉我：拍一条广告片的流程是什么'];
 const positives=['拍一条15秒宣传片','帮我拍一段15秒视频，加字幕和封面'];
 for(const text of [...refusals,...positives])await t.test(text,async t=>{
  const exec={agent:{session:{header:{id:'fixture-session'},events:[
   {seq:1,type:'turn/start',time:1,data:{turn:1}},
   {seq:2,type:'user/message',time:2,data:{id:'fixture-human',role:'user',source:{kind:'user'},content:[{type:'text',text}]}}
  ]}}};
  // Bind preparation and admission to the same human so a source-mismatch guard
  // cannot hide an erroneous generate decision. Only the existing fake transport runs.
  const f=await originalArkCreateFixture(t,{humanSource:readArkTaskSource(exec),durationSeconds:15});
  const db=new DatabaseSync(join(f.workspace,'approved/.ark-generation-consumption.sqlite'),{readOnly:true});
  try{
   assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,0);
   const run=()=>f.executeTool(exec);
   if(positives.includes(text)){
    const result=await run();assert.equal(result.phase,'GENERATING');
    assert.equal(result.durableJobId,f.locator.durableJobId);
    assert.equal(result.workId,f.locator.workId);assert.equal(result.version,f.locator.version);
    await run();assert.equal(f.calls.length,1,'same request cannot submit twice');
    assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,1);
   }else{
    if(text.startsWith('请介绍')||text.startsWith('请告诉'))await assert.rejects(run(),{code:'TASK_INTENT_UNCLEAR'});
    else assert.equal((await run()).phase,'CANCELLED');
    assert.equal(f.calls.length,0,'no Create transport');
    assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,0,'no enqueue at all');
   }
  }finally{db.close();}
 });
});


test('Build88 intent supplement reaches registered executor with no unintended queue or paid dispatch',async t=>{
 const {readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {readFileSync}=await import('node:fs'),{DatabaseSync}=await import('node:sqlite'),{join}=await import('node:path');
 const cases=JSON.parse(readFileSync(new URL('./fixtures/build88-intent-cases.json',import.meta.url),'utf8'));
 const rows=new Map();
 for(const [group,texts] of Object.entries(cases.supplied72))for(const text of texts){
  if(!cases.deferredR69.includes(text))rows.set(text,['must_generate','t6_positive_generate'].includes(group));
 }
 for(const group of [cases.candidate39,cases.supplement])for(const [mode,texts] of Object.entries(group))
  for(const text of texts)rows.set(text,mode==='GENERATE');
 assert.equal(rows.size,75);
 // Full positive language coverage remains in the classifier corpus. This
 // original 15-second executor fixture uses the two T6 controls plus the mixed request.
 const positiveControls=['拍一条15秒宣传片','帮我拍一段15秒视频，加字幕和封面','介绍一下我们的新品，生成一个15秒视频'];
 const executionRows=[...rows].filter(([text,generate])=>!generate||positiveControls.includes(text));
 assert.equal(executionRows.length,50);
 for(const [text,generate] of executionRows)await t.test(text,async t=>{
  const exec={agent:{session:{header:{id:'fixture-session'},events:[
   {seq:1,type:'turn/start',time:1,data:{turn:1}},
   {seq:2,type:'user/message',time:2,data:{id:'fixture-human',role:'user',source:{kind:'user'},content:[{type:'text',text}]}}
  ]}}};
  const f=await originalArkCreateFixture(t,{humanSource:readArkTaskSource(exec),durationSeconds:15}),effects=[];
  f.executor.observeEffects(event=>effects.push(event));
  const db=new DatabaseSync(join(f.workspace,'approved/.ark-generation-consumption.sqlite'),{readOnly:true});
  try{
   assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,0);
   let result,error;try{result=await f.executeTool(exec);}catch(caught){error=caught;}
   const ledgerRows=db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n;
   t.diagnostic(JSON.stringify({text,expected:generate?'generate':'refuse',phase:result?.phase??null,error:error?.code??null,
    queueRows:ledgerRows,createTransportCalls:f.calls.length,paidDispatchEffects:effects.filter(e=>e.kind==='providerSubmissions').length}));
   if(generate){
    assert.ifError(error);assert.equal(result.phase,'GENERATING');
    assert.equal(result.durableJobId,f.locator.durableJobId);assert.equal(result.workId,f.locator.workId);
    assert.equal(result.version,f.locator.version);
    await f.executeTool(exec);assert.equal(f.calls.length,1,'same original request submits once');
    assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,1);
    assert.equal(effects.filter(e=>e.kind==='providerSubmissions').length,1);
   }else{
    assert.equal(f.calls.length,0,'zero Create transport calls');
    assert.equal(ledgerRows,0,'zero queue entries');
    assert.deepEqual(effects,[],'zero actual executor paid dispatch effects');
    if(error)assert.equal(error.code,'TASK_INTENT_UNCLEAR');
    else assert.ok(['CANCELLED','QUOTE_ONLY'].includes(result.phase));
   }
  }finally{db.close();}
 });
});

test('Build89 semantic paid intent: registered execute shares actual intent and never duplicates Create',async t=>{
 const {readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {DatabaseSync}=await import('node:sqlite'),{join}=await import('node:path');
 const rows=JSON.parse(readFileSync(new URL('./fixtures/paid-semantic-admission-cases.json',import.meta.url),'utf8')).rows;
 for(const row of rows)await t.test(row.id,async t=>{
  const input={agent:{session:{header:{id:'fixture-session'},events:[
   {seq:1,type:'turn/start',time:1,data:{turn:1}},
   {seq:2,type:'user/message',time:2,data:{id:'fixture-human',role:'user',source:{kind:'user'},content:[{type:'text',text:row.text}]}}
  ]}}};
  const f=await originalArkCreateFixture(t,{humanSource:readArkTaskSource(input),durationSeconds:row.durationSeconds}),effects=[];
  f.executor.observeEffects(event=>effects.push(event));const original=structuredClone(input.agent.session.events);
  const db=new DatabaseSync(join(f.workspace,'approved/.ark-generation-consumption.sqlite'),{readOnly:true});
  try{
   assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,0);
   let result,error;try{result=await f.executeTool(input);}catch(e){error=e;}
   if(row.admit){
    assert.equal(error,undefined);assert.equal(result.phase,'GENERATING');assert.equal(result.durableJobId,f.locator.durableJobId);
    assert.equal(result.workId,f.locator.workId);assert.equal(result.version,f.locator.version);
    await f.executeTool(input);assert.equal(f.calls.length,1);assert.equal(effects.length,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,1);
   }else{
    if(error)assert.equal(error.code,'TASK_INTENT_UNCLEAR');
    else assert.notEqual(result.phase,'GENERATING');
    assert.equal(f.calls.length,0);assert.equal(effects.length,0);assert.equal(db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n,0);
   }
   assert.deepEqual(input.agent.session.events,original);
   t.diagnostic(JSON.stringify({schema:'paid-semantic-create.v1',id:row.id,expected:row.admit,actualCreate:f.calls.length,ledgerRows:db.prepare('SELECT count(*) AS n FROM ark_submissions').get().n}));
  }finally{db.close();}
 });
});
test('Build89 semantic paid intent: UNKNOWN after admitted original transport never submits again',async t=>{
 const {readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const rows=JSON.parse(readFileSync(new URL('./fixtures/paid-semantic-admission-cases.json',import.meta.url),'utf8')).rows.filter(r=>['positive-1','positive-2','positive-7','PS02'].includes(r.id));
 for(const row of rows)await t.test(row.id,async t=>{
  const input={agent:{session:{header:{id:'fixture-session'},events:[
   {seq:1,type:'turn/start',time:1,data:{turn:1}},
   {seq:2,type:'user/message',time:2,data:{id:'fixture-human',role:'user',source:{kind:'user'},content:[{type:'text',text:row.text}]}}
  ]}}};
  const f=await originalArkCreateFixture(t,{humanSource:readArkTaskSource(input),durationSeconds:row.durationSeconds,transportThrows:true}),effects=[];
  f.executor.observeEffects(event=>effects.push(event));
  const first=await f.executeTool(input);assert.equal(first.phase,'SUBMISSION_UNCERTAIN');assert.equal(f.calls.length,1);
  const second=await f.executeTool(input);assert.equal(second.phase,'SUBMISSION_UNCERTAIN');assert.equal(second.durableJobId,first.durableJobId);
  assert.equal(f.calls.length,1);assert.equal(effects.length,1);assert.equal(second.providerOutcome,'UNKNOWN');
 });
});

// D transport uses the original atomic task journal, never an event before the rename.
import { mkdtempSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { createTaskRecords } = taskRecord;
const D_RUN = 'a'.repeat(64), D_OWNER = 'b'.repeat(64);
function dRunRecord({ state = 'SUCCEEDED', ppState = 'SUCCEEDED', reasonCode = null, stop = null, costJob } = {}) {
  const job = costJob === undefined ? { jobId: 'job-1', provider: 'volcengine-ark', model: 'doubao-seedance-2-0-260128', spec: '720p · 9:16 · 15 秒',
    requestRef: 'request-job-1', providerTaskId: 'cgt-20261029-1', usage: { completionTokens: 108900, totalTokens: 108900 },
    status: 'COMPLETED', originalChecked: false, resubmissions: 0 } : costJob;
  return {
    session: '0123456789abcdef', identity: { workId: 'work-1', displayId: 'VC-0001' },
    pipelines: {
      'seedance:k1': { kind: 'seedance', id: 'seedance:k1', status: 'DONE', steps: [], data: {
        workId: 'work-1', version: 'V1', durableJobId: 'job-1', ...(job ? { costJob: job } : {}),
        args: { topic: '大陈和小红' }, postprocess: { state: 'POSTPROCESSED', attempt: 2 },
        preparationAdaptations: [{ subject: 'duration', kind: 'duration', reasons: ['DURATION_NOT_WHOLE_SECONDS'], from: 7.5, to: 8 },
          { subject: 'prompt', kind: 'prompt', reasons: ['PROMPT_SCREEN_TEXT_REMOVED'], from: '屏幕上显示标题“今日拍摄安排”', to: '' },
          { subject: 'reference:1', kind: 'image', reasons: ['MEDIA_UNDECODABLE'], from: 'a.heic', to: null, omitted: true }],
        planAdaptations: [{ subject: 'settingsSnapshot', kind: 'size', reasons: ['SNAPSHOT_SPLIT'], from: 70000, to: 60000 }] } },
    },
    taskRuns: { [D_RUN]: {
      schema: 'huizuo-task-run.v1', id: D_RUN, ownerKey: D_OWNER, sessionId: 'session-1', sessionHandle: '0123456789abcdef',
      sentence: { text: '用大陈和小红生成一段15秒的对话短剧。', humanMessageId: 'm1', contentSha256: 'c'.repeat(64), capturedAt: '2026-10-29T01:00:00.000Z' },
      plan: { source: 'HOST_PIPELINES', items: [{ id: 'seedance:k1', kind: 'seedance', title: null, generation: { duration: 15, ratio: '9:16' } }] },
      bindings: [{ pipelineId: 'seedance:k1', taskId: 'task-1' }],
      steps: [{ pipelineId: 'seedance:k1', callId: 'c1', stage: 'execute', tool: 'ark_generation_execute', state: 'STARTED',
        startedAt: '2026-10-29T01:00:05.000Z', endedAt: '2026-10-29T01:03:00.000Z', reasonCode: null }],
      result: { status: 'COMPLETED', stop, items: [
        { id: 'seedance:k1', kind: 'generate', state, reasonCode, workId: 'work-1', version: 1, originalRequestId: 'job-1', platform: null, url: null },
        { id: 'seedance:k1:postprocess', kind: 'edit', state: ppState, reasonCode: null, workId: 'work-1', version: 2, platform: null, url: null }] },
      time: { startedAt: '2026-10-29T01:00:00.000Z', updatedAt: '2026-10-29T01:04:10.000Z', finishedAt: null, elapsedMs: 250000 },
      cost: {}, failureReasons: [] } },
  };
}

function journal(t, onReportsCommitted, fsImpl) {
  const directory = mkdtempSync(join(tmpdir(), 'run-report-commit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const records = createTaskRecords({ userDataRoot: directory, onReportsCommitted, fsImpl });
  const rec = Object.assign(records.get('0123456789abcdef'), dRunRecord());
  return { records, rec, directory, file: join(directory, 'agent-host', 'task-records', '0123456789abcdef.json') };
}
test('D report invalidation follows the actual rename, contains only runId/revision, and unchanged saves emit nothing', t => {
  const events = [];
  const f = journal(t, (sessionId, ownerKey, event) => {
    const saved = JSON.parse(readFileSync(f.file, 'utf8'));
    assert.equal(sessionId, 'session-1'); assert.equal(ownerKey, D_OWNER);
    assert.deepEqual(Object.keys(event).sort(), ['revision', 'runId']);
    assert.equal(saved.taskRuns[event.runId].report.revision, event.revision);
    events.push(event);
  });
  assert.equal(f.records.save(f.rec.session, f.rec), true);
  assert.deepEqual(events, [{ runId: D_RUN, revision: 1 }]);
  assert.equal(f.records.save(f.rec.session, f.rec), true);
  assert.equal(events.length, 1);
  f.rec.pipelines['seedance:k1'].data.costJob.usage = { completionTokens: 108901, totalTokens: 108901 };
  assert.equal(f.records.save(f.rec.session, f.rec), true);
  assert.equal(events.length, 2); assert.equal(events[1].revision, 2);
});
test('D failed rename cannot expose an uncommitted report revision or event; actual stop facts remain in memory', t => {
  let reject = false; const events = [];
  const io = { readFileSync, writeFileSync, mkdirSync, renameSync(...args) {
    if (reject) throw Object.assign(new Error('disk unavailable'), { code: 'EIO' });
    return renameSync(...args);
  } };
  const f = journal(t, (...args) => events.push(args), io);
  assert.equal(f.records.save(f.rec.session, f.rec), true);
  const committed = structuredClone(f.rec.taskRuns[D_RUN].report);
  reject = true;
  f.rec.pipelines['seedance:k1'].data.stop = { requestedAt: '2026-10-29T01:01:00.000Z', localBarrierAt: null, remoteAccepted: true };
  f.rec.pipelines['seedance:k1'].data.costJob.usage = { completionTokens: 108902, totalTokens: 108902 };
  assert.equal(f.records.save(f.rec.session, f.rec), false);
  assert.deepEqual(f.rec.taskRuns[D_RUN].report, committed);
  assert.deepEqual(f.rec.runReport, committed);
  assert.equal(events.length, 1);
  assert.ok(f.rec.pipelines['seedance:k1'].data.stop, 'retain actual cancellation even when its save failed');
  assert.deepEqual(createTaskRecords({ userDataRoot: f.directory }).get(f.rec.session).taskRuns[D_RUN].report, committed);
  reject = false;
  assert.equal(f.records.save(f.rec.session, f.rec), true);
  assert.equal(f.rec.taskRuns[D_RUN].report.revision, committed.revision + 1);
  assert.equal(events.length, 2);
});
test('D notification failure does not roll back the committed task record', t => {
  const f = journal(t, () => { throw new Error('subscriber unavailable'); });
  assert.equal(f.records.save(f.rec.session, f.rec), true);
  assert.equal(JSON.parse(readFileSync(f.file, 'utf8')).taskRuns[D_RUN].report.revision, 1);
});

test('D report origin comes from the actual human event and native turn, not tool arguments', async t => {
 const f=await runJournal(t);
 const exec={agent:f.agent,callId:'actual-call',arguments:{turn:999,humanMessageId:'forged'}};
 const origin=taskRecord.taskRunOrigin(exec,f.human);
 assert.deepEqual(origin,{turn:1,turnStartSeq:1,humanMessageId:f.human.humanMessageId,callId:'actual-call'});
 assert.equal(f.capture(),true);
 assert.equal(taskRecord.captureTaskRun(f.rec,{...f.input,origin}),true);
 const run=f.rec.taskRuns[f.input.execution.key];
 assert.deepEqual(run.origin,origin);
 assert.equal(taskRecord.captureTaskRun(f.rec,{...f.input,origin:{...origin,callId:'later-call'}}),false);
 assert.deepEqual(run.origin,origin,'first real tool call owns the location');
});
test('D missing or mismatched native turn cannot invent a report origin',async t=>{
 const f=await runJournal(t),exec={agent:f.agent,callId:'actual-call'};
 assert.equal(taskRecord.taskRunOrigin(exec,{...f.human,humanMessageId:'missing'}),null);
 assert.equal(taskRecord.taskRunOrigin({...exec,callId:undefined},f.human),null);
 const session=f.agent.session,events=session.snapshotEvents();
 events.splice(0,1);
 assert.equal(taskRecord.taskRunOrigin(exec,f.human),null);
});

test('D actual pipeline control reads the exact owned run and native turn; no latest fallback or dispatch', async t => {
 const {loadHost,createWorld,createHost,SESSION,OWNER,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld(),h=createHost(mod,world);
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let control;
 h.services.get('videoSettingsBindings').registerTaskControl=value=>{control=value;return()=>{};};
 await h.produce({source:'/materials/a.mp4',title:'report fixture'});
 const rec=h.records.get(SID),runs=Object.values(rec.taskRuns??{});
 assert.ok(runs.length);const run=runs[0],calls=world.calls.length,request={sessionId:SESSION,runId:run.id};
 const rows=control.readRunReport(request);
 assert.equal(rows.length,1);assert.equal(rows[0].report.runId,run.id);
 assert.equal(rows[0].ownerKey,mod.settings.sha256(OWNER));assert.equal(rows[0].sessionId,SESSION);
 assert.equal(rows[0].origin.turn,1);
 assert.deepEqual(control.readRunReport({sessionId:SESSION,runId:'f'.repeat(64)}),[]);
 assert.deepEqual(control.readRunReport({sessionId:SESSION,turn:999}),[]);
 assert.equal(control.readRunReport({sessionId:SESSION,turn:1}).length,1);
 assert.deepEqual(control.readRunReport({sessionId:'foreign',runId:run.id}),[]);
 rows[0].report.request.sentence='tampered';
 assert.notEqual(control.readRunReport(request)[0].report.request.sentence,'tampered');
 assert.equal(world.calls.length,calls,'read never dispatches tools');
 world.memberChanged=true;
 assert.throws(()=>control.readRunReport(request),/changed/);
});

test('D stop journals the exact request once and stays STOPPING until the actual pipeline closes',async t=>{
 const {loadHost,createWorld,createHost,SESSION,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld(),h=createHost(mod,world);
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let control,entered,release,workerSignal;
 h.services.get('videoSettingsBindings').registerTaskControl=value=>{control=value;return()=>{};};
 const ready=new Promise(resolve=>entered=resolve),original=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  if(input.name!=='video_settings_render')return original(input);
  workerSignal=input.signal;entered();
  return new Promise((resolve,reject)=>{release=()=>reject(Object.assign(Error('closed'),{code:'TASK_STOPPED'}));});
 };
 const work=h.call('produce_video',{source:'/materials/a.mp4',title:'stop fixture'});await ready;
 const rec=h.records.get(SID),run=Object.values(rec.taskRuns)[0],request={sessionId:SESSION,runId:run.id,requestId:'11111111-1111-4111-8111-111111111111'};
 assert.equal(control.stopRunReport(request).state,'STOPPING');
 assert.equal(workerSignal.aborted,true);
 assert.equal(h.readRecord().runActions[request.requestId].runId,run.id);
 assert.equal(control.stopRunReport(request).state,'STOPPING');
 assert.equal(Object.keys(h.readRecord().runActions).length,1);
 assert.equal(control.readRunReport({sessionId:SESSION,runId:run.id})[0].report.state,'STOPPING');
 release();await work;await new Promise(resolve=>setImmediate(resolve));
 const stopped=control.stopRunReport(request);
 assert.equal(stopped.state,'STOPPED');assert.equal(stopped.requestId,request.requestId);
 assert.ok(h.readRecord().taskRuns[run.id].stopCompletion.finishedAt);
 assert.equal(control.readRunReport({sessionId:SESSION,runId:run.id})[0].report.state,'STOPPED');
});

async function dPaidHost(t) {
 const {loadHost,createWorld,createHost,SESSION,SID}=await import('./helpers/pipeline-fake-host.mjs');
 const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url))),world=createWorld({postprocess:{fail:0,presentation:{localSubtitles:false,localCover:false}}});
 const h=createHost(mod,world,{text:'用大陈生成5秒的新品介绍视频'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let control;h.services.get('videoSettingsBindings').registerTaskControl=value=>{control=value;return()=>{};};
 const execute=h.ctx.tools.execute;
 h.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name!=='ark_generation_complete')return result;
  const n=world.prepares,value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V'+n,
   task_id:'generation-1',job_path:input.arguments.jobPath,video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},
   schemaVersion:1,durableJobId:world.lastJobId,revision:3,phase:'DELIVERED',code:null,updatedAt:new Date().toISOString(),
   elapsedMs:100,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  return {value,content:[{type:'text',text:JSON.stringify(value)}]};
 };
 const args={characters:['大陈'],topic:'新品介绍',prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎来看新品。'}],duration_seconds:5};
 const answer=await h.call('seedance_generate',args);
 assert.equal(answer.status,'DONE',JSON.stringify(answer));
 const rec=h.records.get(SID),run=Object.values(rec.taskRuns)[0],p=rec.pipelines[run.bindings[0].pipelineId];
 // The original fake Host intentionally omits a delivery locator; bind its existing completed generation fixture.
 p.data.workId='work-gen';p.data.version='V1';p.data.costJob=structuredClone(dRunRecord().pipelines['seedance:k1'].data.costJob);
 h.records.save(SID,rec);
 const agent={session:h.ctx.sessions.get(SESSION)},target={sessionId:SESSION,runId:run.id,stepId:p.id,workId:'work-gen',version:1,
  requestId:'22222222-2222-4222-8222-222222222222'};
 let reads=0;
 const durable={readOriginal(input){reads++;assert.deepEqual(input,{workId:'work-gen',version:1,durableJobId:'job-1'});
  return {...input,status:{phase:'DELIVERED',durableJobId:'job-1'}};}};
 h.services.set('arkGenerationDurable',durable);
 return {h,world,mod,rec,run,p,agent,target,durable,control,SESSION,SID,reads:()=>reads};
}
test('D regenerate persists one child before dispatch and same UUID never creates another paid job',async t=>{
 const f=await dPaidHost(t);let starts=0,work;
 const options={agent:f.agent,signal:new AbortController().signal,assertCurrent(){},start(run){starts++;work=Promise.resolve().then(()=>run(new AbortController().signal));}};
 const before=structuredClone(f.p),parentBefore=structuredClone(f.run.sentence);
 const answer=await f.control.regenerateRunReport(f.target,options);
 assert.match(answer.newRunId,/^[a-f0-9]{64}$/);assert.notEqual(answer.newRunId,f.run.id);
 assert.equal(answer.runId,f.run.id);assert.equal(answer.requestId,f.target.requestId);
 assert.equal(f.h.readRecord().taskRuns[answer.newRunId].parentRunId,f.run.id);
 assert.deepEqual(await f.control.regenerateRunReport(f.target,options),answer);
 await work;
 assert.equal(starts,1);assert.equal(f.world.prepares,2);assert.equal(f.world.executed,2);
 const child=f.rec.taskRuns[answer.newRunId];assert.deepEqual(child.sentence,parentBefore);
 assert.equal(child.parentRunId,f.run.id);assert.equal(child.origin.turn,f.run.origin.turn);
 assert.deepEqual(f.p,before,'original pipeline remains untouched');
 assert.equal(Object.keys(f.h.readRecord().runActions).length,1);
 // A reload/lost reply looks up the same durable UUID instead of dispatching it again.
 assert.deepEqual(await f.control.regenerateRunReport(f.target,options),answer);assert.equal(starts,1);
 await assert.rejects(()=>f.control.regenerateRunReport({...f.target,version:2},options),/RUN_ACTION_CONFLICT/);
 assert.equal(f.world.executed,2);
});
test('D regenerate rejects uncertain original, postprocess, invalid owner and unavailable journal before dispatch',async t=>{
 for(const failure of ['unknown','postprocess','owner','save']){
  const f=await dPaidHost(t);let starts=0;
  if(failure==='unknown')f.durable.readOriginal=()=>({workId:'work-gen',version:1,durableJobId:'job-1',status:{phase:'SUBMISSION_UNCERTAIN',durableJobId:'job-1'}});
  if(failure==='owner')f.world.memberChanged=true;
  if(failure==='save')f.h.records.save=()=>false;
  const request=failure==='postprocess'?{...f.target,stepId:f.target.stepId+':postprocess'}:f.target;
  await assert.rejects(()=>f.control.regenerateRunReport(request,{agent:f.agent,assertCurrent(){},start(){starts++;}}));
  assert.equal(starts,0);assert.equal(f.world.executed,1);assert.equal(f.world.prepares,1);
 }
});
test('D regenerate start failure is recorded; a repeat only returns the original reserved child',async t=>{
 const f=await dPaidHost(t);let starts=0;
 const options={agent:f.agent,assertCurrent(){},start(){starts++;throw Object.assign(Error('worker unavailable'),{code:'RUN_WORKER_UNAVAILABLE'});}};
 const answer=await f.control.regenerateRunReport(f.target,options);
 assert.deepEqual(await f.control.regenerateRunReport(f.target,options),answer);assert.equal(starts,1);
 assert.equal(f.world.executed,1);assert.equal(f.h.readRecord().runActions[f.target.requestId].error,'RUN_WORKER_UNAVAILABLE');assert.equal(answer.state,'FAILED');
});
test('D actual account pipeline joins only the exact owned local job and preserves unjoined provider rows',async t=>{
 const f=await dPaidHost(t),signal=new AbortController().signal;let count=0;
 f.durable.readAccountOriginal=async(input,control)=>{
  count++;assert.equal(input.durableJobId,'job-1');assert.equal(input.workId,'work-gen');assert.equal(input.version,1);
  control.assertCurrent();assert.equal(control.signal,signal);
  return {tasks:[{jobId:'job-1',providerTaskId:'cgt-20261029-1',runId:null},{jobId:null,providerTaskId:'other-provider',runId:null}]};
 };
 const request={sessionId:f.SESSION,runId:f.run.id,requestId:f.target.requestId};
 const value=await f.control.readRunReportAccount(request,{header:f.agent.session.header},{signal,assertCurrent(){}});
 assert.equal(value.tasks[0].runId,f.run.id);assert.equal(value.tasks[1].runId,null);assert.equal(count,1);
 assert.equal(f.world.executed,1);
 f.durable.readAccountOriginal=async()=>{f.world.memberChanged=true;return {tasks:[]};};
 await assert.rejects(()=>f.control.readRunReportAccount(request,{header:f.agent.session.header},{signal,assertCurrent(){}}),/changed/);
});

test('D regenerated task authority stays inside its fixed UI call and still checks the member',async t=>{
 const f=await dPaidHost(t),tools=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 f.h.human('先别生成，只查询原任务');
 const authority=tools.createArkSessionAuthority(f.h.ctx,'/ws'),exec={agent:f.agent,arguments:{uiAction:f.target},uiAction:f.target};
 assert.equal(tools.readArkTaskIntent(exec,authority).mode,'cancel','model arguments never grant UI authority');
 const human={sessionId:f.SESSION,humanMessageId:f.run.sentence.humanMessageId,contentSha256:f.run.sentence.contentSha256,
  rawText:f.run.sentence.text,capturedAt:f.run.sentence.capturedAt,turn:f.run.origin.turn};
 let valid=true;const action={requestId:f.target.requestId,parentRunId:f.run.id,stepId:f.p.id,workId:'work-gen',version:1};
 await tools.withRunReportRegeneration({agent:f.agent,human,action,check(){if(!valid)throw Error('revoked');}},async()=>{
  assert.equal(tools.readArkTaskIntent(exec,authority).mode,'generate');
  const captured=f.mod.settings.captureTaskExecution(exec,{sessionAuthority:authority,ownerKey:f.run.ownerKey});
  assert.equal(captured.mode,'UI_REGENERATE');assert.notEqual(captured.key,f.run.id);
  assert.throws(()=>f.mod.settings.buildTaskSettingsSnapshot({task:{sessionId:f.SESSION},ownerKey:f.run.ownerKey,
   execution:structuredClone(captured)}),/TASK_EXECUTION_UNTRUSTED|工具参数/);
  valid=false;assert.throws(()=>tools.readArkTaskIntent(exec,authority),/revoked/);
 });
 assert.equal(tools.readArkTaskIntent(exec,authority).mode,'cancel');
});
test('D account and regenerate bind the original Cordis service across contextual wrappers',async t=>{
 const f=await dPaidHost(t),get=f.h.ctx.get;
 f.h.ctx.get=name=>name==='arkGenerationDurable'?{[Symbol.for('cordis.original')]:f.durable,...f.durable}:get(name);
 f.durable.readAccountOriginal=async(_input,control)=>{control.assertCurrent();return {tasks:[]};};
 const account={sessionId:f.SESSION,runId:f.run.id,requestId:f.target.requestId};
 assert.deepEqual((await f.control.readRunReportAccount(account,{header:f.agent.session.header},{assertCurrent(){}})).tasks,[]);
 let work;const answer=await f.control.regenerateRunReport(f.target,{agent:f.agent,assertCurrent(){},start(run){work=run(new AbortController().signal);}});
 await work;assert.equal(f.world.executed,2);assert.equal(answer.state,'ACCEPTED');
});

test('D reserved regeneration cancelled before dispatch records failure and cannot create on a repeat',async t=>{
 const f=await dPaidHost(t);let execute,starts=0;
 const options={agent:f.agent,assertCurrent(){},start(fn){starts++;execute=fn;}};
 const answer=await f.control.regenerateRunReport(f.target,options);assert.equal(answer.state,'ACCEPTED');
 const abort=new AbortController();abort.abort(Object.assign(Error('stopped'),{code:'TASK_STOPPED'}));
 await assert.rejects(execute(abort.signal),/stopped/);
 const repeated=await f.control.regenerateRunReport(f.target,options);
 assert.equal(repeated.state,'FAILED');assert.equal(repeated.newRunId,answer.newRunId);
 assert.equal(starts,1);assert.equal(f.world.executed,1);
 assert.equal(f.h.readRecord().runActions[f.target.requestId].error,'TASK_STOPPED');
});
