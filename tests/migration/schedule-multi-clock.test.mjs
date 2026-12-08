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
import {isChannelsReadPlanDefinition, readScheduledTaskSource} from '../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js';

const sid='session-multi-clock',id='schedule-multi-clock',zone='Asia/Shanghai';
const prompt='生成大陈和助理苏菲15秒的竖版视频，做完后发布抖音视频号快手。';
const created='DTSTART;TZID=Asia/Shanghai:20261122T200000\nRRULE:FREQ=DAILY';
const three='DTSTART;TZID=Asia/Shanghai:20261123T110000\nRRULE:FREQ=DAILY;BYHOUR=11,15,20;BYMINUTE=0';
const fieldEdit='把自动执行任务改成每天11点，15点，20点各执行一次';

// One session: the member creates a daily 20:00 plan, optionally edits it once in chat, then one occurrence arrives.
function arrange({createText='每天20:00自动生成大陈和助理苏菲15秒的竖版视频并发布三平台',createRule=created,createFirst,createPrompt=prompt,edit}={}) {
  const events=[];let time=1795300000000;
  const add=(type,data)=>{events.push({seq:events.length,time:time+=1000,type,data});return events.at(-1);};
  const human=(tag,text)=>add('user/message',{id:'human-'+tag,role:'user',source:{kind:'user',rpcId:tag+'-rpc',clientTimeZone:zone},content:[{type:'text',text}]});
  const tool=(turn,name,callId,input,output)=>{
    add('assistant/message',{turn,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name,id:callId,arguments:JSON.stringify(input)}]}});
    add('tool/result',{turn,step:1,message:{role:'tool',isError:false,toolCallId:callId,source:{kind:'tool',callId},content:[{type:'text',text:JSON.stringify(output)}]}});
  };
  const target={kind:'session',sessionId:sid};
  let record={id,kind:'rrule',title:'每日生成并发布',prompt:createPrompt,rrule:createRule,...(createFirst?{scheduledAt:createFirst}:{})},updatedAt='2026-11-22T04:00:00.000Z';
  add('turn/start',{turn:1});human('create',createText);
  tool(1,'schedule_create','create-call',{title:record.title,prompt:createPrompt,rrule:createRule,target:'this_session'},{...record,target,status:'active',updatedAt});
  add('turn/end',{turn:1});
  if(edit){
    add('turn/start',{turn:2});human('edit',edit.text);
    const input={id,action:'update',rrule:edit.rule,expectedUpdatedAt:updatedAt,...(edit.title?{title:edit.title}:{})};
    record={...record,rrule:edit.rule,...(edit.first?{scheduledAt:edit.first}:{}),...(edit.title?{title:edit.title}:{})};updatedAt='2026-11-23T02:34:00.000Z';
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

// Original authorized schedule, native receipt and tool call. Replay ends before any platform I/O.
import {readFileSync} from 'node:fs';
import {createArkSessionAuthority, readArkTaskSource} from '../../app/input/packages/dsh-ark-generation/lib/tools.js';
import {ScheduleRuntime} from '../../packages/schedule/schedule/lib/types/runtime.js';
const originalRead = JSON.parse(readFileSync(new URL('./fixtures/scheduled-channels-read-20261130.json', import.meta.url)));
function readOriginal(change = () => {}) {
  const {header, events, receipt, createdAt} = structuredClone(originalRead);
  const originalCall = events.find(e => e.seq === 4743).data.message.content[0];
  const creation = events.find(e => e.seq === 4746).data.message.content[0];
  const input = JSON.parse(originalCall.arguments), output = JSON.parse(creation.text);
  const human = events.find(e => e.seq === 4736).data, originalResult = events.pop();
  const {id, kind, title, prompt, rrule, scheduledAt, status, target, updatedAt} = output;
  const owner = {memberId:'fixture-5923', platformOrigin:'https://fixture.invalid'};
  header.accountOwner = {...owner};
  const task = {accountOwner:{...owner}, record:{id, kind, title, prompt, rrule, scheduledAt}, target, createdAt, updatedAt, status,
    deliveryHistory:{records:[{...receipt, prompt}]}};
  change({human, input, output, task, header, receipt:task.deliveryHistory.records[0]});
  originalCall.arguments = JSON.stringify(input);
  creation.text = JSON.stringify(output);
  const session = {header, events, isOwnSeq:seq => events.some(event => event.seq === seq)};
  const agent = {id:header.id, session};
  const capture = () => ({accountOwner:owner, assertCurrent() {}});
  const services = {videoSettingsBindings:{captureGenerationOwner:capture}, sessionPersistence:{
    captureAdmission:capture, assertAdmission:(admission, current) => assert.deepEqual(current.accountOwner, admission.accountOwner),
  }};
  const ctx = {get:name => services[name], agents:new Map([[agent.id,agent]]), sessions:new Map([[agent.id,session]])};
  let currentTask = task;
  services.schedule = new ScheduleRuntime(ctx, () => [currentTask]);
  const authority = createArkSessionAuthority(ctx);

  const call = events.at(-1);
  assert.equal(call.seq, 4762);
  assert.equal(originalResult.data.error.code, 'SCHEDULE_TASK_SOURCE_UNBOUND');
  const result = readScheduledTaskSource({agent}, authority, source => source?.kind === 'user');
  const pause = () => { currentTask = {...currentTask, status: 'paused'}; };
  return {result, pause, call, hostSource:readArkTaskSource({agent},authority)};
}
test('Nov 30 original 4736→4745/4746→4758→4762 authorizes only the six-hour Channels read', () => {
  const {result, pause, call, hostSource} = readOriginal();
  const args = JSON.parse(call.data.arguments);
  assert.equal(args.manifestPath, 'media-output/publish-manual-202611300001-v2/manifest.json');
  assert.deepEqual(result.planContext.read_scope, {tool:call.data.name, platform:args.platform});
  assert.deepEqual(hostSource.planContext, result.planContext);
  assert.equal(hostSource.scheduleMessageId, originalRead.receipt.messageId);
  assert.equal(result.origin.event.seq, 4736);
  assert.equal(result.messageId, originalRead.receipt.messageId);
  assert.equal(result.planContext.scheduled_at, originalRead.receipt.scheduledAt);
  assert.equal(result.planContext.session_id, originalRead.header.id);
  assert.match(result.objective, /每6小时/);
  result.assertActivePlan();
  pause();
  assert.throws(result.assertActivePlan);
});
for (const [name, change] of [
  ['interval', ({input, output, task}) => {input.rrule = output.rrule = task.record.rrule = input.rrule.replace('INTERVAL=6','INTERVAL=3');}],
  ['rule restriction', ({input, output, task}) => {input.rrule = output.rrule = task.record.rrule += ';COUNT=1';}],
  ['time zone', ({human}) => {human.source.clientTimeZone = 'UTC';}],
  ['original submitted anchor', ({input}) => {input.rrule = input.rrule.replace('T180000','T120000');}],
  ['native first occurrence', ({output}) => {output.scheduledAt = '2026-11-30T11:00:00.000Z';}],
  ['off-grid delivery', ({receipt}) => {receipt.scheduledAt = '2026-11-30T11:00:00.000Z';}],
  ['delivery before creation', ({receipt}) => {receipt.scheduledAt = '2026-11-30T04:00:00.000Z';}],
  ['foreign session', ({task}) => {task.target.sessionId = 'session-other';}],
  ['inactive plan', ({task}) => {task.status = 'paused';}],
  ['changed definition', ({task}) => {task.record.title += ' edited';}],
  ['unrelated human purpose', ({human}) => {human.content[0].text = '制定一个自动化任务每6小时发布视频号作品';}],
  ['negated instruction', ({human}) => {human.content[0].text = '不要制定一个自动化任务每6小时执行一次视频号的数据查阅';}],
]) test('six-hour read refuses '+name, () => {
  assert.throws(() => readOriginal(change), error => error.code === 'SCHEDULE_TASK_SOURCE_UNBOUND');
});

test('the original Host source refuses a different current member', () => {
  assert.throws(() => readOriginal(({header}) => {header.accountOwner.memberId = 'other';}), error => error.code === 'MEMBER_CHANGED');
});
const hourlyCreate = {createText:'每6小时执行一次视频号的数据查阅', createRule:created.replace('DAILY','HOURLY;INTERVAL=6'),
  createFirst:'2026-11-22T12:00:00.000Z'};
const threeHours = hourlyCreate.createRule.replace('INTERVAL=6','INTERVAL=3');
const intervalEdit = text => arrange({...hourlyCreate, edit:{text,rule:threeHours,first:'2026-11-23T03:00:00.000Z'}});
test('an explicitly edited hourly read remains restricted to the same read tool', () => {
  const result = read(intervalEdit('把定时计划改为每3小时一次'));
  assert.match(result.objective,/执行时间：每3小时/);
  assert.deepEqual(result.planContext.read_scope,{tool:'platform_publish_status_read',platform:'wechat_channels'});
});
for (const text of ['不要把定时计划改为每3小时','定时计划改为每2小时或者改为每3小时'])
  test('hourly read interval requires an affirmative single edit: '+text, () => refused(intervalEdit(text)));
test('explicit start edit retains the interval and a changed time still has to match the named clock', () => {
  const startEdit = hours => arrange({...hourlyCreate,edit:{text:'把定时计划的起算时间改为11:00',
    rule:hourlyCreate.createRule.replace('T200000','T'+hours+'0000'),first:'2026-11-23T03:00:00.000Z'}});
  assert.match(read(startEdit('11')).objective,/执行时间：每6小时/);
  refused(startEdit('12'));
});

test('a completed creation authorizes its Channels definition before any delivery', () => {
  const {header, events} = structuredClone(originalRead);
  const journal = events.filter(e => e.seq <= 4752);
  const session = {header, snapshotEvents: () => journal, isOwnSeq: seq => journal.some(e => e.seq === seq)};
  const {id, kind, title, prompt, rrule, scheduledAt} = JSON.parse(journal.find(e => e.seq === 4746).data.message.content[0].text);
  const record = {id, kind, title, prompt, rrule, scheduledAt};
  const eligible = () => isChannelsReadPlanDefinition(session, record, source => source?.kind === 'user');
  assert.equal(eligible(), true);
  record.id += '-other';
  assert.equal(eligible(), false);
  record.id = id;
  record.scheduledAt = '2026-12-01T10:00:00.000Z'; // next delivery can advance without editing the definition
  assert.equal(eligible(), true);
  record.prompt += ' changed';
  assert.equal(eligible(), false);
  record.prompt = prompt;
  session.isOwnSeq = seq => seq !== 4736;
  assert.equal(eligible(), false);
  session.isOwnSeq = () => true;
  journal.find(e => e.seq === 4736).data.content[0].text = '每6小时检查本地任务';
  assert.equal(eligible(), false);
});

test('a local sibling of a plain Chinese read in the same creation turn gets no account binding', () => {
  const {header, events} = structuredClone(originalRead);
  const journal = events.filter(e => e.seq <= 4752);
  journal.find(e => e.seq === 4736).data.content[0].text = '每6小时查阅视频号；每日本地检查和查阅同时执行。';
  const create = journal.find(e => e.seq === 4743).data.message.content[0];
  const result = journal.find(e => e.seq === 4746);
  const input = JSON.parse(create.arguments), output = JSON.parse(result.data.message.content[0].text);
  input.prompt = output.prompt = '只读查阅视频号后台';
  create.arguments = JSON.stringify(input);
  result.data.message.content[0].text = JSON.stringify(output);
  const local = {...output, id: 'schedule-local-sibling', prompt: '检查本地任务，不要调用 platform_publish_status_read 读取 wechat_channels'};
  const siblingCall = {...create, id: 'local-create', arguments: JSON.stringify({...input, prompt: local.prompt})};
  journal.find(e => e.seq === 4743).data.message.content.push(siblingCall);
  const siblingResult = structuredClone(result);
  siblingResult.seq = 4747;
  siblingResult.data.message.toolCallId = siblingResult.data.message.source.callId = siblingCall.id;
  siblingResult.data.message.content[0].text = JSON.stringify(local);
  journal.splice(journal.indexOf(result) + 1, 0, siblingResult);
  const session = {header, snapshotEvents: () => journal, isOwnSeq: seq => journal.some(e => e.seq === seq)};
  const eligible = ({id, kind, title, prompt, rrule, scheduledAt}) => isChannelsReadPlanDefinition(
    session, {id, kind, title, prompt, rrule, scheduledAt}, source => source?.kind === 'user');
  assert.equal(eligible(output), true);
  assert.equal(eligible(local), false);
  const human = journal.find(e => e.seq === 4736);
  human.data.source.kind = 'schedule';
  assert.equal(eligible(output), false);
});

test('the saved definition follows a confirmed native interval edit and refuses an unauthorised edit', () => {
  for (const [text, expected] of [['把定时计划改为每3小时一次', true], ['不要把定时计划改为每3小时', false]]) {
    const f = arrange({...hourlyCreate, createPrompt:'只读查阅视频号后台', edit:{text, rule:threeHours, first:'2026-11-23T03:00:00.000Z'}});
    const live = f.exec.agent.session;
    const journal = live.events.slice(0, live.events.findIndex(e => e.type === 'turn/start' && e.data.turn === 3));
    const session = {header:live.header, snapshotEvents:() => journal, isOwnSeq:seq => journal.some(e => e.seq === seq)};
    const record = f.authority.currentScheduleDelivery(f.exec.agent, 'occurrence-1').record;
    assert.equal(isChannelsReadPlanDefinition(session, record, source => source?.kind === 'user'), expected);
  }
});
