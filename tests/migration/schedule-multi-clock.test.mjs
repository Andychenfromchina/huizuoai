/**
 * A daily plan the member moved to several clocks in one instruction (每天11点，15点，20点各执行一次) keeps its
 * scheduled-task authority: every clock of the saved rule must be one the member named, and nothing else.
 * Field case 2026-11-23: plan edited at 10:34 (+08:00) to FREQ=DAILY;BYHOUR=11,15,20;BYMINUTE=0; the 11:00 occurrence
 * was refused with 任务身份或快照无法核对.
 * Only the real readScheduledTaskSource runs, on an in-memory session journal and delivery. No Host, model or provider.
 * Run: node --test tests/migration/schedule-multi-clock.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readScheduledTaskSource} from '../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js';

const sid='session-multi-clock',id='schedule-multi-clock',zone='Asia/Shanghai';
const prompt='生成大陈和助理苏菲15秒的竖版视频，做完后发布抖音视频号快手。';
const created='DTSTART;TZID=Asia/Shanghai:20261122T200000\nRRULE:FREQ=DAILY';
const three='DTSTART;TZID=Asia/Shanghai:20261123T110000\nRRULE:FREQ=DAILY;BYHOUR=11,15,20;BYMINUTE=0';
const fieldEdit='把自动执行任务改成每天11点，15点，20点各执行一次';

// One session: the member creates a daily 20:00 plan, optionally edits it once in chat, then one occurrence arrives.
function arrange({createText='每天20:00自动生成大陈和助理苏菲15秒的竖版视频并发布三平台',createRule=created,edit}={}) {
  const events=[];let time=1795300000000;
  const add=(type,data)=>{events.push({seq:events.length,time:time+=1000,type,data});return events.at(-1);};
  const human=(tag,text)=>add('user/message',{id:'human-'+tag,role:'user',source:{kind:'user',rpcId:tag+'-rpc',clientTimeZone:zone},content:[{type:'text',text}]});
  const tool=(turn,name,callId,input,output)=>{
    add('assistant/message',{turn,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name,id:callId,arguments:JSON.stringify(input)}]}});
    add('tool/result',{turn,step:1,message:{role:'tool',isError:false,toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',text:JSON.stringify(output)}]}});
  };
  const target={kind:'session',sessionId:sid};
  let record={id,kind:'rrule',title:'每日生成并发布',prompt,rrule:createRule},updatedAt='2026-11-22T04:00:00.000Z';
  add('turn/start',{turn:1});human('create',createText);
  tool(1,'schedule_create','create-call',{title:record.title,prompt,rrule:createRule,target:'this_session'},{...record,target,status:'active',updatedAt});
  add('turn/end',{turn:1});
  if(edit){
    add('turn/start',{turn:2});human('edit',edit.text);
    const input={id,action:'update',rrule:edit.rule,expectedUpdatedAt:updatedAt,...(edit.title?{title:edit.title}:{})};
    record={...record,rrule:edit.rule,...(edit.title?{title:edit.title}:{})};updatedAt='2026-11-23T02:34:00.000Z';
    tool(2,'schedule_edit','edit-call',input,{...record,target,status:'active',updatedAt});
    add('turn/end',{turn:2});
  }
  add('turn/start',{turn:3});
  add('user/message',{id:'occurrence-1',role:'user',source:{kind:'schedule'},content:[{type:'text',text:prompt}]});
  const session={id:sid,header:{id:sid,version:4},events,isOwnSeq:seq=>events.some(event=>event.seq===seq)};
  const agent={id:sid,session};
  const delivery={messageId:'occurrence-1',target,version:'a'.repeat(64),record,scheduledAt:'2026-11-23T03:00:00.000Z',assertCurrent(){}};
  const authority={checkCurrent(){},currentScheduleDelivery:(_agent,messageId)=>messageId===delivery.messageId?delivery:undefined};
  return {exec:{agent,signal:new AbortController().signal},authority};
}
const read=f=>readScheduledTaskSource(f.exec,f.authority,source=>source?.kind==='user');
const refused=f=>assert.throws(()=>read(f),error=>error?.code==='SCHEDULE_TASK_SOURCE_UNBOUND');

test('field case: 改成每天11点，15点，20点各执行一次 with BYHOUR=11,15,20 keeps the scheduled authority',()=>{
  const value=read(arrange({edit:{text:fieldEdit,rule:three,title:'每日11点15点20点生成大陈苏菲15秒竖版视频并发布三平台'}}));
  assert.equal(value.planContext.kind,'schedule');
  assert.equal(value.planContext.id,'schedule:'+id);
  assert.equal(value.planContext.scheduled_at,'2026-11-23T03:00:00.000Z');
  assert.match(value.objective,/执行时间：每天 11:00、15:00、20:00（Asia\/Shanghai）/);
  value.assertActivePlan();
});
test('spoken clocks joined by 、 and 和 are the same list',()=>{
  const value=read(arrange({edit:{text:'把定时计划改为每天上午11点、下午3点和晚上8点',rule:three}}));
  assert.match(value.objective,/每天 11:00、15:00、20:00/);
});
test('a plan created with several daily clocks is bound the same way',()=>{
  const value=read(arrange({createText:'每天11:00、15:00、20:00自动生成大陈和助理苏菲的竖版视频并发布三平台',createRule:three}));
  assert.match(value.objective,/每天 11:00、15:00、20:00/);
});
for(const [name,rule] of [
  ['an hour the member did not name',three.replace('11,15,20','11,15,21')],
  ['one more hour than named',three.replace('11,15,20','11,15,20,22')],
  ['a named hour missing',three.replace('11,15,20','11,15')],
  ['a different minute',three.replace('BYMINUTE=0','BYMINUTE=30')],
  ['minutes multiplying the named clocks',three.replace('BYMINUTE=0','BYMINUTE=0,30')],
  ['a first run at a clock nobody named',three.replace('T110000','T090000')],
  ['a second other than zero',three+';BYSECOND=30'],
  ['a weekday restriction',three+';BYDAY=MO'],
  ['every other day',three+';INTERVAL=2'],
  ['a repeated hour',three.replace('11,15,20','11,15,20,20')],
  ['an hour outside the dial',three.replace('11,15,20','11,15,20,24')],
])test(`several named clocks do not authorize ${name}`,()=>refused(arrange({edit:{text:fieldEdit,rule}})));
test('alternatives still authorize nothing',()=>refused(arrange({edit:{text:'把定时计划改成每天11点或者改为15点',rule:three.replace('11,15,20','11,15')}})));

// Unchanged single-clock behaviour.
test('one named clock: the same result and wording as before',()=>{
  const value=read(arrange({edit:{text:'把定时计划改为每天08:00',rule:'DTSTART;TZID=Asia/Shanghai:20261123T080000\nRRULE:FREQ=DAILY'}}));
  assert.match(value.objective,/执行时间：每天 08:00（Asia\/Shanghai）$/);
});
test('one named clock still refuses another saved hour',()=>refused(arrange({edit:{text:'把定时计划改为每天08:00',rule:'DTSTART;TZID=Asia/Shanghai:20261123T090000\nRRULE:FREQ=DAILY'}})));
test('one named clock still refuses a rule with several hours',()=>refused(arrange({edit:{text:'把定时计划改为每天08:00',rule:'DTSTART;TZID=Asia/Shanghai:20261123T080000\nRRULE:FREQ=DAILY;BYHOUR=8,15;BYMINUTE=0'}})));
test('a rule saved for only the first of several named clocks is accepted as before',()=>{
  const value=read(arrange({edit:{text:fieldEdit,rule:'DTSTART;TZID=Asia/Shanghai:20261123T110000\nRRULE:FREQ=DAILY'}}));
  assert.match(value.objective,/执行时间：每天 11:00（Asia\/Shanghai）$/);
});
test('the unedited plan is unchanged',()=>assert.match(read(arrange()).objective,/执行时间：每天 20:00（Asia\/Shanghai）$/));
