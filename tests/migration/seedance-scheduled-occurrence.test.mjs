// Two verified schedule occurrences with identical generation arguments are two jobs; a retry and a Host restart of
// one occurrence reuse its job. Built on the operator's offline probe (real registered seedance_generate, real schedule
// capture, fake media provider): the fixture lines are unchanged, only the checkout root and the assertions differ.
import test from 'node:test';import assert from 'node:assert/strict';import {fileURLToPath} from 'node:url';
import {createRequire,registerHooks} from 'node:module';import{pathToFileURL}from'node:url';import{join}from'node:path';import{rmSync}from'node:fs';import{createHash}from'node:crypto';
const C=fileURLToPath(new URL('../../',import.meta.url)),url=f=>pathToFileURL(join(C,f)).href;registerHooks({resolve(s,c,n){if(s==='@deepseek-ai/dsh-atomic-write')return {url:url('packages/util/atomic-write/lib/types/index.js'),shortCircuit:true};return n(s.replace('core/packages/','packages/').replace('core/vendor/','vendor/'),c)}});
const {loadHost,createHost,createWorld,SESSION,SID}=await import(url('tests/migration/helpers/pipeline-fake-host.mjs'));const {readArkTaskSource,createArkSessionAuthority}=await import(url('app/input/packages/dsh-ark-generation/lib/tools.js'));const {ScheduleRuntime}=await import(url('packages/schedule/schedule/lib/types/runtime.js'));const mod=await loadHost(C);
const spec={mode:'generate',characters:['大陈'],prompt:'大陈介绍新品',topic:'新品介绍',duration_seconds:5,presentation:{localSubtitles:false,localCover:false}};const rule='DTSTART;TZID=Asia/Shanghai:20261122T080000\nRRULE:FREQ=DAILY';const req='每天08:00用大陈生成5秒的新品介绍视频';const day1='2026-11-22T00:00:00.000Z',day2='2026-11-23T00:00:00.000Z';
const task={record:{id:'schedule-case-107',kind:'rrule',title:'每天08:00制作新品短片',prompt:req,rrule:rule,scheduledAt:day1},target:{kind:'session',sessionId:SESSION},status:'active',createdAt:'2026-11-21T01:00:00.000Z',updatedAt:'2026-11-21T01:00:00.000Z',deliveryHistory:{records:[]}};
const rt=Object.create(ScheduleRuntime.prototype);rt.tasks=()=>[task];let events=[];let n=0;function ev(type,data){events.push({seq:n,time:Date.parse('2026-11-21T01:00:00Z')+n++,type,data})}
ev('turn/start',{turn:1});ev('user/message',{role:'user',id:'human-schedule-create',source:{kind:'user',clientTimeZone:'Asia/Shanghai'},content:[{type:'text',text:req}]});ev('assistant/message',{turn:1,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name:'schedule_create',id:'create',arguments:JSON.stringify({title:task.record.title,prompt:req,rrule:rule,target:'this_session'})}]}});ev('tool/result',{turn:1,step:1,message:{role:'tool',isError:false,toolCallId:'create',source:{kind:'tool',callId:'create'},content:[{type:'text',text:JSON.stringify({...task.record,target:task.target,status:'active',updatedAt:task.updatedAt})}]}});ev('turn/end',{turn:1});
function due(date,turn){const id='native-'+turn;task.deliveryHistory.records.push({scheduledAt:date,deliveredAt:date,messageId:id,targetSessionId:SESSION,prompt:req});ev('turn/start',{turn});ev('user/message',{role:'user',id,source:{kind:'schedule'},content:[{type:'text',text:req}]})}
const w=createWorld({postprocess:{fail:0,presentation:{localSubtitles:false,localCover:false}}});Object.defineProperty(w,'completeReceipt',{get(){return {schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V'+w.prepares,task_id:'generation-1',job_path:w.prepares===1?'ark/job.json':'ark/job-'+w.prepares+'.json',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5},schemaVersion:1,durableJobId:w.lastJobId,revision:3,phase:'DELIVERED',code:null,updatedAt:'2026-11-22T00:01:00.000Z',elapsedMs:100,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'}}});let h=createHost(mod,w);const dir=h.userData;function bind(){const s=h.ctx.sessions.get(SESSION);s.snapshotEvents=()=>events;s.isOwnSeq=seq=>events.some(x=>x.seq===seq);let a={id:SESSION,session:s};h.ctx.agents={get:id=>id===SESSION?a:undefined};h.services.set('schedule',rt);return a}
let agent=bind(),seq=0;async function run(label){const human=readArkTaskSource({agent},createArkSessionAuthority(h.ctx,'/ws'));const res=await h.ctx.tools.get('seedance_generate').execute(spec,{agent,token:{call:++seq},callId:'fixture-call-'+seq});const p=Object.values(h.records.get(SID).pipelines).find(p=>p.id===res.pipeline)||Object.values(h.records.get(SID).pipelines).at(-1);return {label,validSchedule:human.planContext.kind==='schedule',occurrence:human.planContext.execution_id,scheduledAt:human.planContext.scheduled_at,status:res.status,code:res.error?.code,id:p?.id,responseJob:res.jobPath,jobPath:p?.data.jobPath??null,prepares:w.prepares??0,executes:w.executed??0,snapshot:p?.data.settingsSnapshot?.sha256}}
test('identical arguments on two schedule occurrences start two jobs; one occurrence reuses its own across retry and restart',async()=>{
 try{
  due(day1,2);const first=await run('first'),retry=await run('same occurrence retry');
  h=createHost(mod,w,{userData:dir});agent=bind();const restart=await run('same occurrence restart');
  ev('turn/end',{turn:2});due(day2,3);const next=await run('next day');
  for(const row of [first,retry,restart,next]){assert.equal(row.validSchedule,true,row.label);assert.equal(row.status,'DONE',row.label);}
  assert.deepEqual([first.prepares,first.executes],[1,1]);
  for(const row of [retry,restart]){
   assert.equal(row.occurrence,first.occurrence,row.label);assert.equal(row.id,first.id,row.label);assert.equal(row.jobPath,first.jobPath,row.label);
   assert.deepEqual([row.prepares,row.executes],[1,1],row.label);
  }
  assert.notEqual(next.occurrence,first.occurrence);assert.notEqual(next.id,first.id);assert.notEqual(next.jobPath,first.jobPath);
  assert.deepEqual([next.prepares,next.executes],[2,2]);

  // Day three. Day one's record stands as a plan stopped before submission with a stale card plan.
  const pipelines=h.records.get(SID).pipelines,dayOne=pipelines[first.id],dayTwo=pipelines[next.id];
  dayOne.status='NEEDS_ATTENTION';Object.assign(dayOne.data,{planStale:true,planWorkId:'work-day-one'});
  ev('turn/end',{turn:3});due('2026-11-24T00:00:00.000Z',4);
  const call=args=>h.ctx.tools.get('seedance_generate').execute(args,{agent,token:{call:++seq},callId:'fixture-call-'+seq}).catch(error=>({thrown:error}));
  // An empty request continues only its own occurrence; here it has none, so no earlier day's job is returned.
  const empty=await call({mode:'generate'});
  assert.notEqual(empty.status,'DONE');assert.equal(empty.jobPath,undefined);assert.notEqual(empty.pipeline,first.id);assert.notEqual(empty.pipeline,next.id);
  assert.deepEqual([w.prepares,w.executed],[2,2]);
  // New arguments on day three neither supersede day one's stopped plan nor take its card plan.
  const other=await call({...spec,topic:'另一个主题'});
  assert.equal(dayOne.status,'NEEDS_ATTENTION');assert.equal(dayOne.data.supersededBy,undefined);
  assert.equal(dayTwo.status,'DONE');assert.equal(dayTwo.data.supersededBy,undefined);
  const dayThree=Object.values(pipelines).filter(p=>p.kind==='seedance'&&![first.id,next.id].includes(p.id));
  assert.ok(dayThree.length>=1,JSON.stringify(other.thrown?.message??other));
  for(const p of dayThree)assert.equal(p.data.planWorkId,undefined);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
