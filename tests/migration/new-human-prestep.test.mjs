import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {registerHooks} from 'node:module';
import {loadHost,createHost,createWorld,SESSION} from './helpers/pipeline-fake-host.mjs';
import {sessionHandle} from '../../app/agent-host/lib/telemetry.mjs';
import {ReactLoopInbox,inboxProjectionDefinition} from '../../packages/core/agent-loop/src/inbox.ts';
registerHooks({resolve(s,c,next){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};return next(s,c);}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const actual=JSON.parse(readFileSync(new URL('./fixtures/new-human-inbox-20261115.json',import.meta.url),'utf8'));
const human=actual.events[0].data.inserted[0];

export async function fixture(t,{stopOriginal=true}={}){
 let time=1_000_000;t.mock.method(Date,'now',()=>time);
 const world=createWorld(),h=createHost(mod,world,{text:'按原素材制作视频'});
 t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 const made=await h.produce({source:'/materials/a.mp4',title:'原作品',subtitles:false});assert.equal(made.status,'DONE');
 const session=h.ctx.sessions.get(SESSION),agent={id:SESSION,session},events=session.snapshotEvents();
 const record=h.readRecord();assert.ok(Object.values(record.settingsSnapshots??{}).some(s=>s?.execution),'fixture requires original execution');record.session=sessionHandle(SESSION);for(const [key,snapshot] of Object.entries(record.settingsSnapshots)){snapshot.task.sessionHandle=record.session;delete snapshot.sha256;snapshot.sha256=mod.settings.sha256(snapshot);record.pipelines[key].data.settingsSnapshot.sha256=snapshot.sha256;}delete record.taskRuns;delete record.runReport;writeFileSync(h.userData+'/agent-host/task-records/'+record.session+'.json',JSON.stringify(record));
 h.ctx.agents={get:id=>id===SESSION?agent:undefined,roots:()=>[agent]};
 mod.index.apply(h.ctx,{userData:h.userData,workspace:'/ws',pipelines:'off',catalog:'off',diagnostics:'off',errorFormat:'off',resultLimit:'off'});
 const dispatch=(name,payload)=>{for(const fn of world.handlers?.[name]??[])fn({agent,...payload});};
 const pre=async(messages,{step=1,turn=28,subject=agent}={})=>{
  const args={agent:subject,messages,step,turn,signal:new AbortController().signal};
  const handlers=world.handlers['agent/pre-step'];let n=0;
  const next=async()=>n<handlers.length?handlers[n++](args,next):{kind:'enter',messages};return next();
 };
 let state=inboxProjectionDefinition.init();
 session.append=(type,data)=>{const row={type,seq:events.at(-1).seq+1,time,data:structuredClone(data)};events.push(row);state=inboxProjectionDefinition.apply(state,row);return row;};
 const first=await pre([],{turn:1});assert.equal(first.kind,'enter',JSON.stringify(first));time+=11*60_000;
 if(stopOriginal){
  session.append('turn/end',{turn:1,reason:{kind:'aborted',reason:{kind:'user'}}});
  const oldDecision=await pre([],{turn:1,step:2});
  assert.equal(oldDecision.kind,'reject','original task must be stopped '+JSON.stringify(oldDecision));
 }
 const inbox=new ReactLoopInbox(()=>state,session,{emit:dispatch});
 const claim=(message=structuredClone(human),turn=28)=>{inbox.append('next-turn',message);session.append('turn/start',{turn});return inbox.claim('next-turn',turn);};
 return {world,h,agent,session,events,inbox,pre,claim,dispatch};
}

test('native new human pre-step commits fresh input before applying the previous task stop',async t=>{
 const f=await fixture(t),messages=f.claim(),businessBefore=f.h.hostCalls('video_settings_render').length;
 assert.deepEqual(f.events.slice(-3).map(e=>({type:e.type,data:e.data})),actual.events.slice(0,3).map(e=>({type:e.type,data:e.data})));
 assert.equal(f.events.some(e=>e.type==='user/message'&&e.data.id===human.id),false);
 assert.equal((await f.pre(messages)).kind,'enter');
 assert.equal((await f.pre(messages)).kind,'reject','one native claim is consumed once; the old task remains stopped');
 assert.equal(f.h.hostCalls('video_settings_render').length,businessBefore,'no additional business execution');
});

test('native new human pre-step requires the current native claim and live identity',async t=>{
 for(const mode of ['no-claim','forged-claim','replaced-registry-session','changed-content','changed-source','wrong-turn','later-step','foreign-agent','changed-session','changed-owner','schedule','subagent','already-committed','inherited-claim'])await t.test(mode,async t=>{
  const f=await fixture(t),message=structuredClone(human);
  if(mode==='already-committed')Object.assign(message,structuredClone(f.events.find(e=>e.type==='user/message').data));
  if(mode==='schedule')message.source={kind:'schedule',taskId:'scheduled'};
  if(mode==='subagent')f.session.header.origin='subagent';
  const messages=['no-claim','forged-claim'].includes(mode)?[message]:f.claim(message);
  if(mode==='forged-claim')f.dispatch('agent/inbox/claimed',{message,turn:28});
  if(mode==='replaced-registry-session')f.h.ctx.sessions.get=()=>({...f.session});
  if(mode==='changed-content')messages[0].content[0].text='forged';
  if(mode==='changed-source')messages[0].source.rpcId='forged';
  if(mode==='changed-session')f.agent.session={...f.session};
  if(mode==='changed-owner')f.world.memberChanged=true;
  if(mode==='inherited-claim')f.session.isOwnSeq=()=>false;
  const result=await f.pre(messages,{turn:mode==='wrong-turn'?29:28,step:mode==='later-step'?2:1,subject:mode==='foreign-agent'?{...f.agent}:f.agent});
  assert.equal(result.kind,'reject',mode);
 });
});

test('native claim does not grant tools or clear the original task stop',async t=>{
 for(const stopped of [false,true])await t.test(stopped?'stopped original remains denied':'continuation of the running original',async t=>{
  const f=await fixture(t,{stopOriginal:stopped}),message={...structuredClone(human),content:[{type:'text',text:'继续'}]};
  const messages=f.claim(message);assert.equal((await f.pre(messages)).kind,'enter');
  f.session.append('user/message',message);
  const args={agent:f.agent,name:'produce_video',arguments:{},signal:new AbortController().signal};
  const handlers=f.world.handlers['tools/pre-execute'];let n=0;
  const next=async()=>n<handlers.length?handlers[n++](args,next):{kind:'allow'};
  const result=await next();assert.equal(result.kind,stopped?'deny':'allow');
  if(stopped)assert.equal(result.info.code,'TASK_STOPPED');
 });
});

test('native scheduled first step waits for the receipt of this claimed next-turn message',async t=>{
 for(const mode of ['confirmed','ordinary-reminder','missing','other-message','other-session','changed-turn','changed-member','changed-context'])await t.test(mode,async t=>{
  const f=await fixture(t,{stopOriginal:false}),delivery=Promise.withResolvers(),reads=[];
  const message={id:'current-occurrence',role:'user',source:{kind:'schedule'},content:[{type:'text',text:'本轮计划'}]};
  const context={id:'current-context',role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'当前工作区'}]};
  const previous={...structuredClone(message),id:'previous-occurrence'};
  f.session.append('user/message',previous);
  f.h.services.set('schedule',{
   captureDelivery(_sid,id){return id===previous.id?{messageId:id}:undefined;},
   awaitDelivery(sid,id){reads.push([sid,id]);return delivery.promise;},
  });
  f.inbox.append('next-step',context);
  const messages=f.claim(message);
  if(mode==='changed-context')messages[0]={...context,id:'other-context'};
  const decision=f.pre(messages);
  assert.deepEqual(reads,mode==='changed-context'?[]:[[SESSION,message.id]]);
  if(mode==='changed-turn')f.session.append('turn/start',{turn:29});
  if(mode==='changed-member')f.world.memberChanged=true;
  const targetSessionId=mode==='other-session'?'other-session':SESSION;
  delivery.resolve(mode==='missing'?undefined:{messageId:mode==='other-message'?previous.id:message.id,targetSessionId,
   ...(mode==='ordinary-reminder'?{}:{target:{kind:'session',sessionId:targetSessionId}}),assertCurrent(){}});
  const result=await decision;
  if(mode==='confirmed'||mode==='ordinary-reminder'){
   assert.equal(result.kind,'enter');
   assert.equal((await f.pre(messages)).code,'SCHEDULE_CLAIM_MISMATCH','a consumed native claim cannot open a second first step');
   assert.deepEqual(reads,[[SESSION,message.id]]);
  }
  else {
   assert.equal(result.kind,'reject');
   assert.equal(result.code,({'missing':'SCHEDULE_DELIVERY_UNCONFIRMED','other-message':'SCHEDULE_CLAIM_MISMATCH',
    'other-session':'SCHEDULE_CLAIM_MISMATCH','changed-turn':'SCHEDULE_CLAIM_MISMATCH','changed-member':'MEMBER_CHANGED','changed-context':'SCHEDULE_CLAIM_MISMATCH'})[mode]);
  }
  assert.equal(f.events.some(e=>e.type==='user/message'&&e.data.id===message.id),false);
 });
});
