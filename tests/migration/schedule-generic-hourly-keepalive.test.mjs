/**
 * 通用每小时保活计划必须通过同一来源绑定。
 * 现场：plan schedule-86875467-80e8-454f-8457-af54b6c8003e，标题「刷新视频号后台保持登录」，
 * 原真人指令「制定自动化任务：每四个小时打开刷新视频号后台保存登录活跃状态，第一次从今天3点开始执行。」，
 * RRULE=DTSTART;TZID=Asia/Shanghai:20261204T030000 + FREQ=HOURLY;INTERVAL=4。
 * 03/07/11 三次自然投递（19:00Z/23:00Z/03:00Z）都被 SCHEDULE_TASK_SOURCE_UNBOUND 拒绝：
 * readHours 只认专用查阅语法，readHours 为空后又只接受每日时点。
 * 只运行真实 readScheduledTaskSource，内存会话日志与投递；无 Host、模型或提供方，不做任何浏览器或平台动作。
 * Run: node --test tests/migration/schedule-generic-hourly-keepalive.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isChannelsReadPlanDefinition, readScheduledTaskSource } from '../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js';

const sid = 'session-21e8b692-c195-4a44-892a-22274de61a09';
const id = 'schedule-86875467-80e8-454f-8457-af54b6c8003e';
const zone = 'Asia/Shanghai';
const instruction = '制定自动化任务：每四个小时打开刷新视频号后台保存登录活跃状态，第一次从今天3点开始执行。';
const prompt = '打开刷新视频号后台，保持登录活跃状态。只读刷新，不上传、不提交、不改设置。';
const rule = 'DTSTART;TZID=Asia/Shanghai:20261204T030000\nRRULE:FREQ=HOURLY;INTERVAL=4';
const first = '2026-12-03T19:00:00.000Z';
const updatedAt = '2026-12-03T10:00:00.000Z';
// 界面 03:00 / 07:00 / 11:00 Asia/Shanghai（2026-12-05），即真实三次投递的 19:00Z / 23:00Z / 03:00Z。
const occurrences = ['2026-12-04T19:00:00.000Z', '2026-12-04T23:00:00.000Z', '2026-12-05T03:00:00.000Z'];
const version = 'a'.repeat(64);

function arrange({ createText = instruction, createRule = rule, createPrompt = prompt, title = '刷新视频号后台保持登录',
  firstAt = first, deliveryAt = occurrences[0], delivery = {}, record: recordOverride, deliveryTarget } = {}) {
  const events = []; let time = 1795300000000;
  const add = (type, data) => { events.push({ seq: events.length, time: time += 1000, type, data }); return events.at(-1); };
  const human = (tag, text) => add('user/message', { id: 'human-' + tag, role: 'user', source: { kind: 'user', rpcId: tag + '-rpc', clientTimeZone: zone }, content: [{ type: 'text', text }] });
  const tool = (turn, name, callId, input, output) => {
    add('assistant/message', { turn, step: 1, message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', name, id: callId, arguments: JSON.stringify(input) }] } });
    add('tool/result', { turn, step: 1, message: { role: 'tool', isError: false, toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text: JSON.stringify(output) }] } });
  };
  const target = { kind: 'session', sessionId: sid };
  const record = { id, kind: 'rrule', title, prompt: createPrompt, rrule: createRule, scheduledAt: firstAt, ...(recordOverride ?? {}) };
  add('turn/start', { turn: 1 }); human('create', createText);
  tool(1, 'schedule_create', 'create-call', { title: record.title, prompt: createPrompt, rrule: createRule, target: 'this_session' }, { ...record, target, status: 'active', updatedAt });
  add('turn/end', { turn: 1 });
  add('turn/start', { turn: 3 });
  add('user/message', { id: 'occurrence-1', role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: prompt }] });
  const session = { id: sid, header: { id: sid, version: 4 }, events, snapshotEvents: () => events, isOwnSeq: seq => events.some(event => event.seq === seq) };
  const agent = { id: sid, session };
  const value = { messageId: 'occurrence-1', target: deliveryTarget ?? target, version, record, scheduledAt: deliveryAt,
    assertCurrent() { if (this.version !== version) throw Object.assign(new Error('定义已变更'), { code: 'SCHEDULE_TASK_SOURCE_UNBOUND' }); },
    ...delivery };
  const authority = { checkCurrent() {}, currentScheduleDelivery: (_agent, messageId) => messageId === value.messageId ? value : undefined };
  return { exec: { agent, signal: new AbortController().signal }, authority, session, record, value };
}
const read = f => readScheduledTaskSource(f.exec, f.authority, source => source?.kind === 'user');
const refused = f => assert.throws(() => read(f), error => error?.code === 'SCHEDULE_TASK_SOURCE_UNBOUND');

test('现场：三次自然投递都沿原计划绑定，且不成为平台管理页 readScope', () => {
  for (const at of occurrences) {
    const value = read(arrange({ deliveryAt: at }));
    assert.equal(value.planContext.kind, 'schedule');
    assert.equal(value.planContext.id, 'schedule:' + id);
    assert.equal(value.planContext.scheduled_at, at);
    assert.equal(value.planContext.read_scope, undefined, '通用保活不得获得视频号管理页 readScope');
    assert.match(value.objective, /执行时间：每4小时（Asia\/Shanghai）$/);
    assert.match(value.objective, /每四个小时打开刷新视频号后台保存登录活跃状态/);
    value.assertActivePlan();
  }
});

test('现场：它不是视频号查阅计划，专用 readScope 判定不变', () => {
  const f = arrange();
  assert.equal(isChannelsReadPlanDefinition(f.session, f.record, source => source?.kind === 'user'), false);
});

test('专用视频号查阅计划仍获得 readScope（每六个小时查阅视频号后台数据）', () => {
  const f = arrange({ createText: '制定自动化任务：每六个小时查阅视频号后台数据。',
    createRule: 'DTSTART;TZID=Asia/Shanghai:20261204T030000\nRRULE:FREQ=HOURLY;INTERVAL=6',
    createPrompt: '查阅视频号后台数据', title: '每六小时查阅视频号后台数据' });
  const value = read(f);
  assert.deepEqual(value.planContext.read_scope, { tool: 'platform_publish_status_read', platform: 'wechat_channels' });
  assert.match(value.objective, /执行时间：每6小时（Asia\/Shanghai）$/);
  assert.equal(isChannelsReadPlanDefinition(f.session, f.record, source => source?.kind === 'user'), true);
});

test('每日计划行为不变（每天20:00 仍按每日时点绑定）', () => {
  const value = read(arrange({ createText: '每天20:00打开刷新视频号后台保存登录活跃状态',
    createRule: 'DTSTART;TZID=Asia/Shanghai:20261204T200000\nRRULE:FREQ=DAILY',
    firstAt: '2026-12-04T12:00:00.000Z', deliveryAt: '2026-12-04T12:00:00.000Z' }));
  assert.match(value.objective, /执行时间：每天 20:00（Asia\/Shanghai）$/);
  assert.equal(value.planContext.read_scope, undefined);
});

// 拒绝面：只放行原真人指令授权的那一个间隔、那一个时区、那一条原生规则与自然 occurrence。
test('其他间隔被拒（指令每四个小时，规则 INTERVAL=6）', () =>
  refused(arrange({ createRule: 'DTSTART;TZID=Asia/Shanghai:20261204T030000\nRRULE:FREQ=HOURLY;INTERVAL=6' })));
test('其他间隔被拒（指令每四个小时，规则 INTERVAL=2）', () =>
  refused(arrange({ createRule: 'DTSTART;TZID=Asia/Shanghai:20261204T030000\nRRULE:FREQ=HOURLY;INTERVAL=2' })));
test('其他时区被拒', () =>
  refused(arrange({ createRule: 'DTSTART;TZID=UTC:20261203T190000\nRRULE:FREQ=HOURLY;INTERVAL=4', firstAt: '2026-12-03T19:00:00.000Z' })));
test('非自然时点被拒（04:00 +08:00 不是四小时周期的 occurrence）', () =>
  refused(arrange({ deliveryAt: '2026-12-04T20:00:00.000Z' })));
test('早于原计划首次时点的投递被拒', () =>
  refused(arrange({ deliveryAt: '2026-12-03T15:00:00.000Z' })));
test('其他会话的投递被拒', () =>
  refused(arrange({ deliveryTarget: { kind: 'session', sessionId: 'session-other' } })));
test('伪造投递被拒（messageId 与本轮领取不符）', () =>
  refused(arrange({ delivery: { messageId: 'forged-occurrence' } })));
test('投递版本与原用户确认的计划定义不符被拒', () =>
  refused(arrange({ record: { prompt: '上传并发布视频号内容' } })));
test('无任何定时语义的原话被拒（不猜配置）', () =>
  refused(arrange({ createText: '打开刷新视频号后台保存登录活跃状态' })));
test('指令同时给出每日时点时仍按每日规则校验，不改走通用小时分支', () =>
  refused(arrange({ createText: '每天20:00打开刷新视频号后台，并且每四个小时检查一次',
    createRule: 'DTSTART;TZID=Asia/Shanghai:20261204T030000\nRRULE:FREQ=HOURLY;INTERVAL=4' })));
test('版本漂移被拒（定义已变更，read 内部的 assertActivePlan 即拒绝）', () =>
  refused(arrange({ delivery: { version: 'b'.repeat(64) } })));
