import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionHandle } from '../../app/agent-host/lib/telemetry.mjs';
import { createTaskRecords } from '../../app/agent-host/lib/task-record.mjs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadHost } from './helpers/pipeline-fake-host.mjs';

// The native scheduler consumes the Session surface from this same source revision.
registerHooks({ resolve(name, context, next) {
  return name === '@deepseek-ai/dsh-session/surface'
    ? { url: new URL('../../packages/core/session/src/surface.ts', import.meta.url).href, shortCircuit: true }
    : next(name, context);
} });
const { ScheduleRuntime } = await import('../../packages/schedule/schedule/src/runtime.ts');
const { scheduleVersion } = await import('../../packages/schedule/schedule/src/delivery-history.ts');
const { index: host } = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const original = JSON.parse(readFileSync(new URL('./fixtures/scheduled-channels-read-20261130.json', import.meta.url)));

// Replay through the registered tool gate. No pipeline snapshot exists and no platform tool body is called.
function setup({ daily = false, ordinaryKind, group, bound = false, userData } = {}) {
  const { header, events, receipt, createdAt } = structuredClone(original);
  assert.equal(events.pop().data.error.code, 'SCHEDULE_TASK_SOURCE_UNBOUND');
  const call = events.at(-1).data;
  const creation = events.find(e => e.seq === 4743).data.message.content[0];
  const creationResult = events.find(e => e.seq === 4746).data.message.content[0];
  const input = JSON.parse(creation.arguments);
  const output = JSON.parse(creationResult.text);
  if (daily) {
    const text = '每天18:00核对原任务';
    events.find(e => e.seq === 4736).data.content[0].text = text;
    input.rrule = output.rrule = output.rrule.replace('HOURLY;INTERVAL=6', 'DAILY');
    input.prompt = output.prompt = text;
    creation.arguments = JSON.stringify(input);
    creationResult.text = JSON.stringify(output);
  }
  const { id, kind, title, prompt, rrule, scheduledAt, target, status, updatedAt } = output;
  const owner = { memberId: 'fixture-5923', platformOrigin: 'https://fixture.invalid' };
  header.accountOwner = { ...owner };
  const session = { id: header.id, header, snapshotEvents: () => events, isOwnSeq: seq => events.some(e => e.seq === seq) };
  const agent = { id: session.id, session };
  const task = { accountOwner: { ...owner }, record: { id, kind, title, prompt, rrule, scheduledAt }, target, status, createdAt, updatedAt,
    deliveryHistory: { records: [{ ...receipt, prompt }] } };
  // The member-confirmed Channels account of this exact definition, as the schedule service stores it.
  if (bound) task.channelsReadAccount = { version: scheduleVersion(task), revision: '0b0e7a4e-6c1c-4a53-9d5a-2f1f6f0c9a11',
    accountId: 'sphFixtureAccount01', displayName: '智者大陈', sourceIntentId: 'fixture-intent', sourceReceiptId: 'fixture-receipt' };
  const tasks = [task];
  if (ordinaryKind) {
    // A separate normal reminder is created in the same Session after the Channels plan.
    const human = structuredClone(events.find(e => e.seq === 4736));
    human.data.id = 'local-reminder-user';
    human.data.content[0].text = '提醒我查看本地任务状态';
    const localCreate = structuredClone(events.find(e => e.seq === 4743));
    const block = localCreate.data.message.content[0];
    block.id = 'local-reminder-create';
    const localId = 'schedule-local-reminder';
    const timing = ordinaryKind === 'at' ? {at: scheduledAt} : {everySeconds: 600};
    block.arguments = JSON.stringify({ prompt: '查看本地任务状态', target: 'this_session', ...timing });
    const localResult = structuredClone(events.find(e => e.seq === 4746));
    const msg = localResult.data.message;
    msg.toolCallId = msg.source.callId = block.id;
    const localRecord = { id: localId, kind: ordinaryKind, title: '本地提醒', prompt: '查看本地任务状态', scheduledAt, ...timing };
    msg.content[0].text = JSON.stringify({ ...localRecord, target, status:'active', updatedAt });
    const inserted = events.findIndex(e => e.seq === 4752);
    events.splice(inserted, 0, ...[human,localCreate,localResult].map((e, i) => ({...e,seq:4748+i})));
    const localTask = { ...task, record: localRecord, status: ordinaryKind === 'at' ? 'ended' : 'active',
      deliveryHistory:{records:[{...receipt,prompt:localRecord.prompt,...(group ? {batchSize:2} : {})}]} };
    tasks.push(localTask);
    task.deliveryHistory.records = group === 'mixed' ? [{...receipt,prompt,batchSize:2}] : [];
    const relatedTasks = group === 'mixed' ? [task,localTask] : [localTask];
    if (group === 'ordinary') {
      const second = structuredClone(localTask);
      second.record.id = 'schedule-another-local-reminder';
      tasks.push(second);
      relatedTasks.push(second);
    }
    const items = relatedTasks.map(t => ({
      schedule_id:t.record.id, occurrence_at:receipt.scheduledAt, reminder_prompt:t.record.prompt }));
    const text = '[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: '+JSON.stringify(items);
    events.find(e=>e.seq===4758).data.content[0].text=text;
    events.find(e=>e.type==='agent/inbox/spliced' && e.data.inserted.length).data.inserted[0].content[0].text=text;
  }
  const capture = () => ({ accountOwner: { ...owner }, assertCurrent() {} });
  const sessions = new Map([[session.id, session]]);
  const persistence = {captureAdmission: capture, assertAdmission(admission, targetHeader) {
    assert.deepEqual(targetHeader.accountOwner, admission.accountOwner);
  }};
  const schedule = new ScheduleRuntime({ sessions, get: name => name === 'sessionPersistence' ? persistence : undefined }, () => tasks);
  const services = { schedule, videoSettingsBindings: { captureGenerationOwner: capture } };
  const handlers = new Map();
  host.apply({ get: name => services[name], sessions, agents: new Map([[agent.id, agent]]),
    on(name, fn) { handlers.set(name, fn); } }, { diagnostics: 'off', userData });

  let dispatches = 0;
  const check = (name = call.name, args = JSON.parse(call.arguments), parent) => handlers.get('tools/pre-execute')(
    { agent, name, arguments: args, parent, signal: new AbortController().signal },
    () => { dispatches++; return { kind: 'allow' }; });
  return { check, dispatches: () => dispatches, events, task, handlers, agent, schedule };
}

const ACCOUNT_READ = { platform: 'wechat_channels' };

test('the original call named an unrelated manifest: the plan covers the account read only, so it stops before the platform', async () => {
  for (const bound of [false, true]) {
    const f = setup({ bound });
    const decision = await f.check();
    assert.deepEqual([decision.kind, decision.info?.code], ['deny', 'SCHEDULE_TOOL_OUT_OF_SCOPE']);
    assert.match(decision.reason, /只传 platform/u);
    assert.equal(f.dispatches(), 0);
  }
});

test('the plan\'s own account read is admitted once the member has bound a Channels account, with or without the schedule id', async () => {
  const f = setup({ bound: true });
  assert.equal((await f.check('platform_publish_status_read', ACCOUNT_READ)).kind, 'allow');
  assert.equal((await f.check('platform_publish_status_read', { ...ACCOUNT_READ, scheduleId: f.task.record.id })).kind, 'allow');
  assert.equal(f.dispatches(), 2);
});

test('without a bound account the same read is refused as unbound, not as an unavailable entry', async () => {
  const f = setup();
  const decision = await f.check('platform_publish_status_read', ACCOUNT_READ);
  assert.deepEqual([decision.kind, decision.info?.code], ['deny', 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND']);
  assert.equal(f.dispatches(), 0);
});

test('an account bound to another version of the definition is not this plan\'s account', async () => {
  const f = setup({ bound: true });
  f.task.channelsReadAccount.version = 'f'.repeat(64);
  const decision = await f.check('platform_publish_status_read', ACCOUNT_READ);
  assert.deepEqual([decision.kind, decision.info?.code], ['deny', 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND']);
  assert.equal(f.dispatches(), 0);
});

test('the read scope denies a different platform, other tools, other read options and nested calls, bound or not', async () => {
  for (const bound of [false, true]) {
    const f = setup({ bound });
    for (const [name, args, parent] of [
      ['platform_publish_status_read', { platform: 'douyin' }], ['publish', {}], ['task_status', {}],
      ['platform_publish_status_read', { ...ACCOUNT_READ, intentId: 'a'.repeat(64) }], ['platform_publish_status_read', { ...ACCOUNT_READ, inspectVisibility: true }],
      ['platform_publish_direct', { manifestPath: 'm.json', platforms: ['wechat_channels'] }],
      ['browser_snapshot', {}, 'parent-call'], ['platform_publish_status_read', ACCOUNT_READ, 'parent-call'],
    ]) {
      const decision = await f.check(name, args, parent);
      assert.deepEqual([decision.kind, decision.info?.code], ['deny', 'SCHEDULE_TOOL_OUT_OF_SCOPE'], `${name} ${JSON.stringify(args)} ${parent ?? ''}`);
    }
    assert.equal(f.dispatches(), 0);
  }
});

test('pause invalidates the native receipt even when no pipeline snapshot exists', async () => {
  for (const bound of [false, true]) {
    const f = setup({ bound });
    f.task.status = 'paused';
    assert.equal((await f.check('platform_publish_status_read', ACCOUNT_READ)).info?.code, 'SCHEDULE_TASK_SOURCE_UNBOUND');
    assert.equal(f.dispatches(), 0);
  }
});

test('a new direct human request and a confirmed daily plan keep their ordinary tool admission', async () => {
  const human = setup();
  const now = human.events.at(-1).time + 1;
  human.events.push({ seq: 4764, time: now, type: 'turn/start', data: { turn: 75 } },
    { seq: 4765, time: now, type: 'user/message', data: { id: 'fresh-user', role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: '查看本地任务状态' }] } });
  for (const f of [human, setup({ daily: true })]) {
    assert.equal((await f.check('task_status', {})).kind, 'allow');
    assert.equal(f.dispatches(), 1);
  }
});

test('a completed one-shot and an active fixed-interval reminder in the same Session keep their local tools', async () => {
  for (const ordinaryKind of ['at', 'every']) {
    const f = setup({ ordinaryKind });
    assert.equal((await f.check('task_status', {})).kind, 'allow', ordinaryKind);
    assert.equal(f.dispatches(), 1);
  }
});

test('a shared notification containing the read plan has no independent business authority, even with a bound account', async () => {
  for (const bound of [false, true]) {
    const f = setup({ ordinaryKind:'every', group:'mixed', bound });
    assert.equal((await f.check('platform_publish_status_read', ACCOUNT_READ)).kind, 'deny');
    assert.equal(f.dispatches(), 0);
  }
});

test('a complete batch of other reminders keeps its local tool and an incomplete batch grants no authority', async () => {
  const other = setup({ ordinaryKind: 'every', group: 'ordinary' });
  assert.equal((await other.check('task_status', {})).kind, 'allow');
  assert.equal(other.dispatches(), 1);
  const incomplete = setup({ ordinaryKind: 'every', group: 'partial' });
  assert.equal((await incomplete.check('task_status', {})).kind, 'deny');
  assert.equal(incomplete.dispatches(), 0);
});

test('the delivery is admitted at its first step for a bound account and rejected as unbound without one', async () => {
  for (const [bound, expected] of [[true, ['enter', undefined]], [false, ['reject', 'SCHEDULE_PLATFORM_ACCOUNT_UNBOUND']]]) {
    const f = setup({ bound });
    // The state when the first step is about to start: the scheduled message is claimed and nothing has run yet.
    const delivered = f.events.find(e => e.seq === 4754).data.inserted[0];
    f.events.splice(f.events.findIndex(e => e.seq === 4757));
    // The schedule service confirms a delivery by returning the runtime's capture once the receipt is recorded.
    f.schedule.awaitDelivery = async (sessionId, messageId) => f.schedule.captureInboxDelivery(sessionId, messageId);
    f.handlers.get('agent/inbox/claimed')({ agent: f.agent, message: delivered, turn: 74 });
    const decision = await f.handlers.get('agent/pre-step')({ agent: f.agent, step: 1, turn: 74, messages: [delivered] }, () => ({ kind: 'enter' }));
    assert.deepEqual([decision.kind, decision.code], expected, JSON.stringify(decision));
  }
});

test('a notice in the current restricted delivery cannot open ordinary read tools or remove its platform restriction',async()=>{
  const f=setup({bound:true});
  f.events.push({type:'user/message',seq:f.events.at(-1).seq+1,data:{id:'notice',role:'user',
    source:{kind:'publish-followup',followupId:'notice'},content:[{type:'text',text:'【发布跟进】'}]}});
  for(const [name,args] of [['task_status',{}],['publish',{}],['platform_publish_status_read',{platform:'douyin',manifestPath:'other'}]])
    assert.equal((await f.check(name,args)).info?.code,'SCHEDULE_TOOL_OUT_OF_SCOPE');
  assert.equal(f.dispatches(),0);
});

test('a later notification reads past a stale pipeline from claim through dispatch without granting writes',async t=>{
  const userData=mkdtempSync(join(tmpdir(),'notice-read-'));
  t.after(()=>rmSync(userData,{recursive:true,force:true}));
  const {agent,events,handlers,check}=setup({bound:true,userData});
  const records=createTaskRecords({userDataRoot:userData}),sid=sessionHandle(agent.id);
  const rec=records.get(sid);
  // A stale row forces the ordinary binding lookup. It must never supply authority.
  rec.pipelines={old:{id:'old'}};
  rec.settingsSnapshots={old:{execution:{humanSource:{}}}};
  assert.notEqual(records.save(sid,rec),false);
  const add=(type,data)=>events.push({type,seq:events.at(-1).seq+1,time:Date.now(),data});
  const message={id:'notice',role:'user',source:{kind:'publish-followup',followupId:'notice'},content:[{type:'text',text:'发布跟进'}]};
  add('turn/end',{turn:74});
  add('agent/inbox/spliced',{target:'next-turn',start:0,removedCount:0,inserted:[message]});
  add('turn/start',{turn:75});
  add('agent/inbox/spliced',{target:'next-turn',start:0,removedCount:1,inserted:[]});
  handlers.get('agent/inbox/claimed')({agent,message,turn:75});
  const step=()=>({kind:'enter'});
  const admitted=await handlers.get('agent/pre-step')({agent,turn:75,step:1,messages:[message]},step);
  assert.equal(admitted.kind,'enter',JSON.stringify(admitted));
  add('user/message',message);
  assert.equal((await check('task_status',{})).kind,'allow');
  const exec={agent,name:'task_status',arguments:{},signal:new AbortController().signal};
  assert.equal(await handlers.get('tools/execute')(exec,()=>42),42);
  assert.equal((await check('platform_publish_resume_compose',{})).kind,'deny');
});

test('an ambiguous notification without a verified current schedule cannot read or write',async()=>{
  const f=setup({bound:true}),events=f.events;
  const add=(type,data)=>events.push({type,seq:events.at(-1).seq+1,time:Date.now(),data});
  add('turn/end',{turn:74});
  add('turn/start',{turn:75});
  for(const kind of ['publish-followup','schedule'])add('user/message',{id:kind,role:'user',source:{kind},content:[]});
  for(const name of ['task_status','publish'])assert.equal((await f.check(name,{})).kind,'deny');
  assert.equal(f.dispatches(),0);
});
