import {readFileSync} from 'node:fs';
import './one-sentence-prd-t6-r1-modules.mjs';
const {ScheduleRuntime}=await import('../../packages/schedule/schedule/src/runtime.ts');
export const original=JSON.parse(readFileSync(new URL('./fixtures/answered-editing-request.json',import.meta.url),'utf8'));
export const sid='session-scheduled-original',id='schedule-original';
export const prompt='每天20:00从 /Users/andy/Documents/视频素材 最新日期文件夹选素材，剪辑成片后发布抖音、视频号、快手';
export const rrule='DTSTART;TZID=Asia/Shanghai:20261114T200000\nRRULE:FREQ=DAILY';

// Only dependency ports are in memory: real ScheduleRuntime.runNow sends and saves the native schedule message.
// No Host, profile, model, media job or provider is started.
export function fixture(providedAgent) {
  const sessionId=providedAgent?.id??sid;
  let task={record:{id,kind:'rrule',title:'视频剪辑发布计划',prompt,rrule,scheduledAt:'2026-11-14T12:00:00.000Z'},
    target:{kind:'session',sessionId},involvedSessionIds:[sessionId],status:'active',createdAt:'2026-11-14T04:00:00.000Z',
    updatedAt:'2026-11-14T04:00:00.000Z',deliveryHistory:{records:[],earlierRecordsUnavailable:false,earlierRecordsPruned:false}};
  const initial=[{seq:0,time:1794631500000,type:'turn/start',data:{turn:1}},
    {seq:1,time:1794631500001,type:'user/message',data:structuredClone(original.user)},...structuredClone(original.events)];
  const events=providedAgent?.session.snapshotEvents()??[];events.splice(0,events.length,...initial);
  const add=(type,data)=>events.push({seq:events.at(-1).seq+1,time:Date.now(),type,data});
  add('assistant/message',{turn:1,step:9,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name:'schedule_create',id:'schedule-call',arguments:JSON.stringify({title:task.record.title,prompt,rrule,target:'this_session'})}]}});
  add('tool/result',{turn:1,step:9,message:{role:'tool',isError:false,toolCallId:'schedule-call',source:{kind:'tool',callId:'schedule-call'},content:[{type:'text',text:JSON.stringify({...task.record,target:task.target,status:'active',updatedAt:task.updatedAt})}]}});
  add('turn/end',{turn:1});
  const session=providedAgent?.session??{id:sessionId,header:{id:sessionId,version:4},events,isOwnSeq:seq=>events.some(e=>e.seq===seq)};
  const agent=providedAgent??{id:sessionId,session},idle=Promise.withResolvers();
  Object.assign(agent,{status:'running',inbox:{nextTurn:[],nextStep:[]},followup(message){const turn=Math.max(...events.filter(e=>e.type==='turn/start').map(e=>e.data.turn))+1;add('turn/start',{turn});add('user/message',message);},whenIdle:()=>idle.promise});
  const ctx={agents:{withoutInitiator:fn=>fn()},sessions:{flush:async()=>true},get:()=>undefined,
    waterfall:async(_name,_id,next)=>next(),logger:{warn(){}},emit(){}};
  const runtime=new ScheduleRuntime(ctx,()=>[task],async fn=>fn(),async value=>{task=value;},()=>{},
    {retention:{days:30,records:100},newSessionIntervalMs:60000},async()=>agent);
  const authority={checkCurrent(){},currentScheduleDelivery(_agent,messageId){return runtime.captureDelivery(sessionId,messageId);}};
  const exec={agent,signal:new AbortController().signal};
  return {events,add,agent,runtime,authority,exec,ctx,idle,get task(){return task;},set task(value){task=value;}};
}

// Preserve the earlier member preference before the plan creation. Use real native
// delivery and monotonically increasing event identities for each later reply.
export async function startScheduledPublish(t,host,agent){
 const before=agent.session.snapshotEvents().slice();
 const f=fixture(agent);t.after(()=>f.runtime.dispose());
 for(const e of f.events){
  e.seq+=before.at(-1).seq+2;
  if(e.data.turn===1)e.data.turn=2;
 }
 f.events.unshift(...before,{type:'turn/end',seq:before.at(-1).seq+1,time:before.at(-1).time,data:{turn:1}});
 host.ctx.agents.currentInitiator=()=>agent;
 host.services.set('schedule',f.runtime);
 await f.runtime.runNow(id);
 const reply=text=>{
  const turn=f.events.findLast(e=>e.type==='turn/start').data.turn+1;
  f.add('turn/end',{turn:turn-1});f.add('turn/start',{turn});
  f.add('user/message',{id:'human-'+turn,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
 };
 reply.nextOccurrence=async()=>{
  const clock=Date.now,now=clock();
  f.idle.resolve();
  await new Promise(setImmediate);
  Date.now=()=>now+61_000;
  try{return await f.runtime.runNow(id);}finally{Date.now=clock;}
 };
 reply.pause=()=>{f.task={...f.task,status:'paused'};};
 reply.notify=()=>{
  reply('继续');
  f.events.at(-1).data.source={kind:'publish-followup'};
 };
 return reply;
}
