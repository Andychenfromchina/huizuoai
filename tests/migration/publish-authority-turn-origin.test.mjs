// Host notifications carry observations, never a new publish grant. A later human
// continuation may still use its own active scheduled occurrence.
import { apply } from '../../app/agent-host/lib/index.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './scheduled-edit-publish-authority.test.mjs';
import { currentTurnDirectHumanPublishAuthorization } from '../../app/input/packages/dsh-platform-publish/lib/tools.js';

const id = 'schedule-original';
const three = 'DTSTART;TZID=Asia/Shanghai:20261115T110000\nRRULE:FREQ=DAILY;BYHOUR=11,15,20;BYMINUTE=0';
const lastTurn = f => Math.max(...f.events.filter(e => e.type === 'turn/start').map(e => e.data.turn));
const text = value => [{ type: 'text', text: value }];
function nextTurn(f, messageId, source, value) {
  const turn = lastTurn(f);
  f.add('turn/end', { turn });
  f.add('turn/start', { turn: turn + 1 });
  f.add('user/message', { id: messageId, role: 'user', source, content: text(value) });
}
const human = (f, messageId, value) => nextTurn(f, messageId,
  { kind: 'user', rpcId: `${messageId}-rpc`, clientTimeZone: 'Asia/Shanghai' }, value);
const notice = (f, messageId) => nextTurn(f, messageId, { kind: 'publish-followup', followupId: messageId }, '【发布跟进】…');
function editToThreeClocks(f) {
  const turn = lastTurn(f) + 1;
  f.add('turn/start', { turn });
  f.add('user/message', { id: 'human-three', role: 'user',
    source: { kind: 'user', rpcId: 'three-rpc', clientTimeZone: 'Asia/Shanghai' },
    content: text('把自动执行任务改成每天11点，15点，20点各执行一次') });
  const input = { id, action: 'update', rrule: three, expectedUpdatedAt: f.task.updatedAt };
  f.add('assistant/message', { turn, step: 1, message: { role: 'assistant', source: { kind: 'model' },
    content: [{ type: 'tool-call', name: 'schedule_edit', id: 'three-call', arguments: JSON.stringify(input) }] } });
  f.task = { ...f.task, record: { ...f.task.record, rrule: three, scheduledAt: '2026-11-15T03:00:00.000Z' },
    updatedAt: '2026-11-14T05:00:00.000Z' };
  f.add('tool/result', { turn, step: 1, message: { role: 'tool', isError: false, toolCallId: 'three-call',
    source: { kind: 'tool', callId: 'three-call' },
    content: text(JSON.stringify({ ...f.task.record, target: f.task.target, status: 'active', updatedAt: f.task.updatedAt })) } });
  f.add('turn/end', { turn });
}
const authority = f => currentTurnDirectHumanPublishAuthorization(f.exec, f.authority);
const refused = { code: 'DIRECT_PUBLISH_AUTH_SESSION_REQUIRED', message: '未取得当前人工来源或有效Host计划轮次' };

async function withOccurrence(run, beforeDelivery) {
  const saved = Date.now;
  Date.now = () => Date.parse('2026-11-15T03:00:00.000Z');
  const f = fixture();
  try {
    editToThreeClocks(f);
    beforeDelivery?.(f);
    f.runtime.requestDrive();
    await f.runtime.running;
    assert.equal(f.events.at(-1).type, 'user/message');
    assert.equal(f.events.at(-1).data.source.kind, 'schedule');
    await run(f);
  } finally { await f.runtime.dispose(); Date.now = saved; }
}

test('a timed multi-clock occurrence publishes under Host plan authority in its own turn', () => withOccurrence(f => {
  assert.equal(authority(f).planContext?.kind, 'schedule');
}));

test('a notice alone cannot publish but the next human continuation keeps the same active occurrence', () => withOccurrence(f => {
  const original = authority(f);
  notice(f, 'notice-1');
  assert.throws(() => authority(f), {code:'SCHEDULE_TASK_SOURCE_UNBOUND'});
  human(f, 'human-go', '继续');
  const resumed = authority(f);
  assert.equal(resumed.humanMessageId, original.humanMessageId);
  assert.deepEqual(resumed.planContext, original.planContext);
  f.task = {...f.task, status:'paused'};
  assert.throws(() => authority(f), {code:'SCHEDULE_TASK_SOURCE_UNBOUND'});
}));

for (const history of ['请查看本地记录', '每6小时只读查看视频号数据']) {
  test('a follow-up notice permits only observation, independent of earlier text: ' + history, () => withOccurrence(async f => {
    const handlers = new Map();
    apply({get:name=>name==='schedule'?f.runtime:undefined, agents:new Map([[f.agent.id,f.agent]]),
      sessions:new Map([[f.agent.id,f.agent.session]]), on:(name,fn)=>handlers.set(name,fn)}, {diagnostics:'off'});
    notice(f, 'notice-read');
    const calls=[];
    const check=(name,args={})=>handlers.get('tools/pre-execute')({...f.exec,name,arguments:args},()=>{calls.push(name);return {kind:'allow'};});
    assert.equal((await check('task_status')).kind,'allow');
    assert.equal((await check('task_status',{refresh:true})).kind,'deny');
    assert.equal((await check('task_status',{workId:'another-work'})).kind,'deny');
    assert.equal((await check('platform_publish_status_read',{platform:'douyin',manifestPath:'manifest.json'})).kind,'deny');
    assert.equal((await check('platform_publish_status_read',{platform:'wechat_channels'})).kind,'deny');
    assert.equal((await check('platform_publish_direct')).kind,'deny');
    assert.equal((await check('publish')).kind,'deny');
    assert.deepEqual(calls,['task_status']);
  }, f => {
    const turn=lastTurn(f)+1;
    f.add('turn/start',{turn});
    f.add('user/message',{id:'past',role:'user',source:{kind:'user'},content:text(history)});
    f.add('turn/end',{turn});
  }));
}

test('a member-started run publishes under that member message, not under the schedule', () => withOccurrence(f => {
  human(f, 'human-rerun', '重新执行任务');
  const granted = authority(f);
  assert.equal(granted.planContext, undefined);
  assert.equal(granted.humanMessageId, 'human-rerun');
}));

test('a Host notice turn after a member-started run has no publication authority (the 107 evidence case)', () => withOccurrence(f => {
  human(f, 'human-rerun', '重新执行任务');
  notice(f, 'notice-2');
  assert.throws(() => authority(f), refused);
}));

test('the member speaking again restores human authority; the earlier occurrence is not revived', () => withOccurrence(f => {
  human(f, 'human-rerun', '重新执行任务');
  notice(f, 'notice-2');
  human(f, 'human-go2', '继续');
  const granted = authority(f);
  assert.equal(granted.planContext, undefined);
  assert.equal(granted.humanMessageId, 'human-go2');
}));
