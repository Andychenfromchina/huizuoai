import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isFourDigitYearInstant, RRule } from '@deepseek-ai/dsh-util-time';
import { isOriginalTaskContinuation } from './task-language.js';
import { taskQuestionAnswers, taskQuestionText } from './task-question-source.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const textOf = event => (event?.data?.content ?? []).filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim();
const continuation = text => isOriginalTaskContinuation(text)
  || /^(?:继续发布(?:原任务)?|确认发布|发布|确认发布[，,\s]*记住(?:我的)?发布授权)[。！!\s]*$/u.test(text);
// The daily clocks a human names after one of the given lead-ins, numeric (07:30) or spoken (早上7点, 晚上8点半),
// each as [text, hour, minute] on the 24-hour dial; a day word (今天/明天) may sit between the lead-in and the clock.
// A clock outside the dial is null.
function dailyClocks(text, leadIn) {
  const clock = new RegExp(`(?:${leadIn})\\s*(?:北京时间\\s*)?(今天|今日|明天|明日)?\\s*(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|夜里|夜间)?\\s*(\\d{1,2})(?:[:：](\\d{2})|\\s*[点时](?:(半)|(\\d{1,2})分?)?)`, 'gu');
  return [...text.matchAll(clock)].map(([found, , period, hour, colon, half, spoken]) => {
    let h = Number(hour);
    const m = colon !== undefined ? Number(colon) : half ? 30 : Number(spoken ?? 0);
    if (['下午', '傍晚', '晚上', '夜里', '夜间'].includes(period) && h < 12 || period === '中午' && h < 11) h += 12;
    else if (['晚上', '夜里', '夜间', '凌晨'].includes(period) && h === 12) h = 0;
    return h <= 23 && m <= 59 ? [found, String(h), String(m).padStart(2, '0')] : null;
  });
}
// The clocks a human lists right after a named one (每天11点，15点，20点; 上午11点、下午3点和晚上8点), the named one first,
// each as [hour, minute]. A listed clock outside the dial makes the whole list null.
function clockSeries(text, clock, last) {
  const series = [[Number(clock[1]), Number(clock[2])]];
  let rest = text.slice((last ? text.lastIndexOf(clock[0]) : text.indexOf(clock[0])) + clock[0].length);
  for (;;) {
    const joined = /^\s*(?:[，,、]|和|及|与|以及)\s*/u.exec(rest);
    const next = joined ? dailyClocks(rest.slice(joined[0].length), '^')[0] : undefined;
    if (next === null) return null;
    if (!next) return series;
    series.push([Number(next[1]), Number(next[2])]);
    rest = rest.slice(joined[0].length + next[0].length);
  }
}
// Match the affirmative scheduling clause in the original human instruction. A timeout mentioned as background is not a cadence.
const channelsReadOperation = /(?:视频号(?:后台)?的?(?:数据)?(?:只读)?(?:查阅|查看)|(?:只读)?(?:查阅|查看|读取)视频号(?:后台)?(?:的?数据)?)(?=$|[，,。；;！!\s])/u;
const channelsReadCadence = new RegExp(String.raw`(?:^|[，,。；;：:\n])\s*(?:请)?(?:(?:制定|创建|设置|安排)(?:一个)?(?:自动化|定时)(?:任务|计划)[：:\s]*)?每(?:隔)?\s*([1-9]\d*|六)\s*个?小时\s*(?:(?:执行|进行)?一次)?\s*${channelsReadOperation.source}`, 'u');
const savedReadClause = new RegExp(String.raw`(?:^|[，,。；;：:\n])\s*(?:【[^】\n]+】\s*)?(?:请)?(?:在本次投递中做一次)?(?:${channelsReadOperation.source}|(?:使用|调用)\s+platform_publish_status_read\s+只读(?:复查|查阅|查看)\s+wechat_channels\b)`, 'u');
function channelsReadInterval(text) {
  const clause = channelsReadCadence.exec(text);
  if (!clause || [...text.matchAll(/每(?:隔)?\s*(?:\d+|[一二三四五六七八九十]+)\s*个?小时/gu)].length !== 1) return undefined;
  return clause[1] === '六' ? 6 : Number(clause[1]);
}
// A general hourly plan names its own interval without the Channels read operation (每四个小时打开刷新视频号后台保存登录活跃状态).
// It keeps the affirmative-clause shape of the read cadence, so a timeout mentioned as background is still not a cadence,
// and it never becomes a read-scope plan: only the interval, the timezone and the native rule are bound.
const genericHourlyCadence = new RegExp(String.raw`(?:^|[，,。；;：:\n])\s*(?:请)?(?:(?:制定|创建|设置|安排)(?:一个)?(?:自动化|定时)(?:任务|计划)[：:\s]*)?每(?:隔)?\s*([1-9]\d*|[一二两三四五六七八九十])\s*个?小时`, 'u');
const spokenHours = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
// A general hourly plan binds a read-only cadence only: an instruction whose purpose authorizes a write stays unbound,
// so a publish-purpose hourly plan is never admitted through this path.
const writePurpose = /发布|上传|提交|删除|修改|发帖|发评论|回复评论|群发|私信发送|下单|支付|充值|付费/u;
function genericHourlyInterval(text) {
  const clause = genericHourlyCadence.exec(text);
  if (!clause || [...text.matchAll(/每(?:隔)?\s*(?:\d+|[一二两三四五六七八九十]+)\s*个?小时/gu)].length !== 1) return undefined;
  const named = clause[1];
  // A negated clause (不要发布任何内容) authorizes nothing, so it is removed before the purpose is read.
  const affirmative = text.replace(/(?:不要|别|勿|不需要|无需|不用|不得|禁止)[^，,。；;\n]*/gu, ' ');
  if (writePurpose.test(affirmative)) return undefined;
  return /^\d+$/u.test(named) ? Number(named) : spokenHours[named];
}
const reject = (reason = '定时任务缺少未变更的原生投递与原用户授权绑定') => { const error = new Error(reason); error.code = 'SCHEDULE_TASK_SOURCE_UNBOUND'; throw error; };

// Claim events store the removed index, while the original insertion stores the message.
// Read the actual waking item even if Core has not committed its user/message yet.
export function claimedScheduleMessage(session, events, start) {
  if (!start || !session?.isOwnSeq?.(start.seq)) return;
  const claim = events.find(row => row.seq > start.seq && row.type === 'agent/inbox/spliced'
    && row.data?.target === 'next-turn' && row.data.start === 0 && row.data.removedCount === 1
    && row.data.inserted?.length === 0 && row.data.outcome === undefined && session.isOwnSeq(row.seq));
  if (!claim) return;
  const queue = [];
  for (const row of events) {
    if (row.seq >= claim.seq) break;
    if (row.type !== 'agent/inbox/spliced' || row.data?.target !== 'next-turn' || !session.isOwnSeq(row.seq)) continue;
    const { start, removedCount = 0, inserted } = row.data;
    if (!Number.isSafeInteger(start) || start < 0 || start > queue.length || !Number.isSafeInteger(removedCount)
      || removedCount < 0 || start + removedCount > queue.length || !Array.isArray(inserted)) return;
    queue.splice(start, removedCount, ...inserted);
  }
  if (queue[0]?.source?.kind === 'schedule') return { seq: claim.seq, message: queue[0] };
}

// Native management notices use inject()/next-step; occurrences use
// followup()/next-turn. Prove the saved queue consumption, never a text prefix.
function injectedScheduleContext(events, event, session) {
  if (typeof session.isOwnSeq !== 'function' || !session.isOwnSeq(event.seq)) return false;
  const same = message => message?.id === event.data.id && JSON.stringify(message) === JSON.stringify(event.data);
  const queue = []; let inserted = 0, consumedAt;
  for (const entry of events) {
    if (entry.seq >= event.seq || !session.isOwnSeq(entry.seq) || entry.type !== 'agent/inbox/spliced') continue;
    const data = entry.data;
    if (data?.target === 'next-turn' && data.inserted?.some(same)) return false;
    if (data?.target !== 'next-step') continue;
    const count = data.removedCount ?? 0;
    if (!Array.isArray(data.inserted) || !Number.isSafeInteger(data.start) || data.start < 0 || data.start > queue.length
      || !Number.isSafeInteger(count) || count < 0 || count > queue.length - data.start) return false;
    inserted += data.inserted.filter(same).length;
    if (queue.splice(data.start, count, ...data.inserted).some(same)) consumedAt = entry.seq;
  }
  return inserted === 1 && consumedAt !== undefined
    && events.some(entry => entry.seq > consumedAt && entry.seq < event.seq && entry.type === 'step/start' && session.isOwnSeq(entry.seq));
}

function scheduleHistory(session, events, isHuman, before = Infinity) {
  const creatorOf = created => events.findLast(event => event.seq < created.seq && isHuman(event) && !continuation(textOf(event)));
  // Keep the original human request as the root; later definitions require the
  // same Session's native edit result and a separate human editing instruction.
  const calls = new Map(), results = new Map(), duplicates = new Set();
  for (const event of events) {
    if (event.seq >= before || !session.isOwnSeq(event.seq)) continue;
    const message = event.data?.message;
    if (event.type === 'assistant/message' && message?.role === 'assistant' && message.source?.kind === 'model') {
      for (const call of message.content ?? []) {
        if (call?.type !== 'tool-call' || !['schedule_create', 'schedule_edit'].includes(call.name) || typeof call.id !== 'string') continue;
        if (calls.has(call.id)) { duplicates.add(call.id); continue; }
        let input; try { input = JSON.parse(call.arguments); } catch { continue; }
        calls.set(call.id, { event, name: call.name, input });
      }
    }
    if (event.type !== 'tool/result' || message?.role !== 'tool' || message.isError !== false
      || message.source?.kind !== 'tool' || message.source.callId !== message.toolCallId) continue;
    const call = calls.get(message.toolCallId);
    if (!call || duplicates.has(message.toolCallId) || event.seq <= call.event.seq
      || event.data.turn !== call.event.data.turn || event.data.step !== call.event.data.step) continue;
    if (results.has(message.toolCallId)) { duplicates.add(message.toolCallId); continue; }
    if (!Array.isArray(message.content) || message.content.length !== 1 || message.content[0]?.type !== 'text') continue;
    let output; try { output = JSON.parse(message.content[0].text); } catch { continue; }
    results.set(message.toolCallId, { ...call, output, resultEvent: event });
  }
  const creations = [...results].filter(([id, { name, input, output }]) => !duplicates.has(id) && name === 'schedule_create'
    && input?.target === 'this_session' && input.prompt === output?.prompt && typeof input.rrule === 'string'
    && typeof output?.id === 'string' && output.kind === 'rrule' && typeof output.rrule === 'string'
    && output.target?.kind === 'session' && output.target.sessionId === session.header.id && output.status === 'active');
  return { calls, results, duplicates, creations, creatorOf };
}

function savedReadOperation(prompt) {
  return typeof prompt === 'string' && (savedReadClause.test(prompt) || Boolean(channelsReadInterval(prompt)));
}

/** Resolve one saved schedule through its native creation and human-authorized edits. */
export function readScheduledTaskSource(exec, authority, isDirectHumanSource, isContinuation = () => false, captureToolInbox, admittingDelivery) {
  const session = exec?.agent?.session, events = session?.snapshotEvents?.() ?? session?.events;
  if (!Array.isArray(events)) return null;
  const start = events.findLast(event => event.type === 'turn/start');
  const claimed = claimedScheduleMessage(session, events, start);
  // At first-step admission the native next-turn splice is durable, and user/message has not been committed.
  const trigger = admittingDelivery ? claimed : events.findLast(event => event?.type === 'user/message' && event.data?.role === 'user' && event.data.source?.kind === 'schedule'
    && !injectedScheduleContext(events, event, session));
  const messageId = admittingDelivery ? claimed?.message.id : trigger?.data.id;
  const isHuman = event => event?.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source);
  // Admission and the tool restriction both need to distinguish unrelated reminders in the same Session.
  const scopedHumans = new Set();
  if ((captureToolInbox || admittingDelivery) && (claimed || trigger)) {
    const askedTurns = new Set(events.filter(row => row.type === 'assistant/message' && row.data?.message?.content
      ?.some(block => block.type === 'tool-call' && block.name === 'ask_user_question')).map(row => row.data.turn));
    let turn;
    for (const event of events) {
      if (event.type === 'turn/start') turn = event.data.turn;
      if (!isHuman(event)) continue;
      const text = textOf(event);
      const answers = askedTurns.has(turn) ? taskQuestionAnswers(session, events, event, turn) : [];
      if (channelsReadInterval(taskQuestionText(text, answers))) scopedHumans.add(event);
    }
    if (!scopedHumans.size) return null;
  }
  if (admittingDelivery ? !claimed || admittingDelivery.messageId !== messageId
    : claimed && (!trigger || trigger.seq <= claimed.seq || !isDeepStrictEqual(trigger.data, claimed.message)))
    throw Object.assign(new Error('已提交的定时消息与本轮领取不符'), { code: 'SCHEDULE_CLAIM_MISMATCH' });
  if (!trigger) return null;
  const unrelated = event => isHuman(event) && event.seq > trigger.seq && !continuation(textOf(event)) && !isContinuation(textOf(event));
  if (events.some(unrelated)) return null;
  if (!Number.isSafeInteger(start?.data?.turn) || events.some(event => event.seq > start.seq && event.type === 'turn/end' && event.data?.turn === start.data.turn)) reject();
  if (trigger.seq < start.seq && !events.some(event => event.seq > start.seq && isHuman(event) && session.isOwnSeq?.(event.seq))) reject();
  if (typeof session.isOwnSeq !== 'function' || !session.isOwnSeq(trigger.seq) || session.header?.origin !== undefined
    || session.header?.parentSession !== undefined || session.header?.delegationDepth !== undefined && session.header.delegationDepth !== 0
    || typeof messageId !== 'string' || !messageId) reject();
  const history = scheduleHistory(session, events, isHuman, trigger.seq);
  const { calls, results, duplicates, creations, creatorOf } = history;
  if (captureToolInbox || admittingDelivery) {
    // A notice can combine several plans; the scheduler supplies their IDs from its persisted receipt, never tool arguments.
    const inbox = admittingDelivery ?? captureToolInbox(session.header.id, messageId);
    if (inbox?.messageId === messageId && inbox.targetSessionId === session.header.id
      && Array.isArray(inbox.planIds) && inbox.planIds.length && typeof inbox.assertCurrent === 'function') {
      // Both gates use the original person's own native creations. A saved operation distinguishes siblings;
      // its cadence need not be repeated in the prompt because the native rule carries it.
      const scopedCalls = [...calls].filter(([, call]) => call.name === 'schedule_create' && scopedHumans.has(creatorOf(call.event)));
      const verified = new Map(creations);
      // Tool mentions also restrict an ambiguous delivery. A task-card binding requires an affirmative saved operation.
      const mentionsRead = ({ output: { prompt } }) => savedReadOperation(prompt)
        || (/\bplatform_publish_status_read\b/u.test(prompt) && /\bwechat_channels\b/u.test(prompt));
      let includesRead = false, uncertain = false;
      for (const [id, call] of scopedCalls) {
        const planId = !duplicates.has(id) && results.get(id)?.output?.id;
        if (typeof planId !== 'string' || !planId) { uncertain = true; continue; }
        if (!inbox.planIds.includes(planId)) continue;
        const creation = verified.get(id), human = creatorOf(call.event);
        if (!creation || !session.isOwnSeq(human.seq)) { uncertain = true; continue; }
        const siblings = creations.filter(([, other]) => other !== creation && other.event.data.turn === call.event.data.turn
          && creatorOf(other.event) === human);
        if (!siblings.length || mentionsRead(creation)) { includesRead = true; break; }
        if (!siblings.some(([, other]) => mentionsRead(other))) uncertain = true;
      }
      if (!includesRead && (admittingDelivery || scopedCalls.length && !uncertain && inbox.planIds.every(id => typeof id === 'string' && id))) {
        inbox.assertCurrent();
        return null;
      }
      if (admittingDelivery && includesRead && inbox.planIds.length > 1) {
        inbox.assertCurrent();
        throw Object.assign(new Error('视频号查阅与其他计划共用本次投递，无法分别核验操作范围。'), { code: 'SCHEDULE_BATCH_SCOPE_AMBIGUOUS' });
      }
    }
  }
  const delivery = authority?.currentScheduleDelivery?.(exec.agent, messageId);
  if (!delivery || delivery.messageId !== messageId || !isDeepStrictEqual(delivery.target, { kind: 'session', sessionId: session.header?.id })
    || !/^[a-f0-9]{64}$/u.test(delivery.version ?? '') || typeof delivery.assertCurrent !== 'function') reject();
  const { origin, readScope, hourlyRule, firstScheduledAt, cadence } = confirmedScheduleDefinition(session, events, delivery.record, isHuman, history);
  const { event: human, text } = origin;
  // A natural occurrence must be the rule's own next time. A Run now action has its own run identity and no occurrence
  // to compare; every other check of the definition, member, session and binding still applies to it.
  if (hourlyRule && delivery.runId === undefined) {
    const at = Date.parse(delivery.scheduledAt);
    if (!isFourDigitYearInstant(at - 1) || at < Date.parse(firstScheduledAt)
      || hourlyRule.next(at - 1) !== delivery.scheduledAt) reject('投递时点与原计划的自然查阅周期不符');
  }
  if (hourlyRule && delivery.runId !== undefined && (typeof delivery.runId !== 'string' || !delivery.runId)) reject();
  const objective = `${text}\n执行计划：${delivery.record.prompt}\n执行时间：${cadence}`;
  const planContext = { kind: 'schedule', id: `schedule:${delivery.record.id}`, revision: delivery.version,
    objective_sha256: hash([delivery.version, human.data.id, text]), session_id: session.header.id,
    ...(readScope ? { read_scope: readScope } : {}),
    ...(delivery.generationBinding?.version === delivery.version && !readScope
      ? {generation_binding: authorizedGenerationBinding(delivery.generationBinding, text)} : {}),
    scheduled_at: delivery.scheduledAt, // Two Run now actions can share a timestamp; the action identity keeps their business executions apart.
    ...(typeof delivery.runId === 'string' ? { run_id: delivery.runId } : {}),
    execution_id: hash([delivery.record.id, delivery.version, delivery.scheduledAt, ...(typeof delivery.runId === 'string' ? [delivery.runId] : [])]) };
  const assertActivePlan = () => {
    exec.signal?.throwIfAborted();
    if (exec.agent.session !== session || !session.isOwnSeq(trigger.seq)) reject();
    const current = session.snapshotEvents?.() ?? session.events;
    if (current.findLast(event => event.type === 'turn/start')?.seq !== start.seq
      || current.some(unrelated) || current.some(event => event.seq > start.seq && event.type === 'turn/end' && event.data?.turn === start.data.turn)) reject();
    delivery.assertCurrent();
  };
  assertActivePlan();
  // The bound account travels beside the plan context, from the schedule service's own delivery record.
  const readAccount = readScope && typeof delivery.channelsReadAccountId === 'string' && delivery.channelsReadAccountId
    ? { scheduleId: delivery.record.id, definitionVersion: delivery.version, accountId: delivery.channelsReadAccountId,
      scheduledAt: delivery.scheduledAt, ...(typeof delivery.runId === 'string' ? { runId: delivery.runId } : {}) } : null;
  return { origin, planContext, objective, assertActivePlan, messageId, ...(readAccount ? { readAccount } : {}) };
}

// Only the confirmed human instruction orders alternatives. The saved tool prompt grants no additional options.
function authorizedGenerationBinding(binding, original) {
  const instruction = original.replace(/`{3}[^]*?`{3}|“[^”]*”|「[^」]*」|^\s*>[^\n]*/gmu,' ');
  const clauses = [...instruction.matchAll(/(?:^|[；;。！？\n])\s*(?:我)?(?:授权|允许|可以)[，,：:\s]*(?:按顺序|依次)(?:使用|尝试)?(?:以下)?(?:方舟)?(?:候选)?配置[：:\s]+([^。；;！？\n]+)/gu)];
  const named = [...instruction.matchAll(/(?:^|[；;。！？\n])\s*(?:我)?(?:指定使用|只用|只使用|仅使用|使用)(?:方舟)?配置[：:\s]+([^。；;！？\n]+)/gu)];
  let profiles = [binding.profiles.find(profile => profile.id === binding.defaultId)];
  if (clauses.length + named.length > 1) profiles = [];
  else if (clauses.length || named.length) {
    const names = clauses.length ? clauses[0][1].split(/[、，,]|\s*→\s*/u) : [named[0][1]];
    profiles = names.map(name => {
      const matches = binding.profiles.filter(profile => profile.name === name.trim());
      return matches.length === 1 ? matches[0] : undefined;
    });
    if (new Set(profiles).size !== profiles.length) profiles = [];
  }
  return {version:binding.version, profiles:profiles.every(Boolean) ? profiles : [], roles:binding.roles};
}

// The definition is shared by active deliveries and the original task card. Only delivery admission checks the occurrence.
function confirmedScheduleDefinition(session, events, record, isHuman, { calls, results, duplicates, creations, creatorOf }) {
  const matches = creations.filter(([, { output }]) => output.id === record.id);
  if (matches.length !== 1) reject();
  const creation = matches[0][1], created = creation.event;
  const human = creatorOf(created);
  const turn = events.findLast(event => event.seq <= human?.seq && event.type === 'turn/start')?.data?.turn;
  if (!human || !session.isOwnSeq(human.seq) || !Number.isSafeInteger(turn) || !Number.isSafeInteger(human.time)
    || typeof human.data.id !== 'string' || !human.data.id) reject();
  const questionAnswers = taskQuestionAnswers(session, events.filter(event => event.seq < created.seq), human, turn);
  let text = taskQuestionText(textOf(human), questionAnswers);
  let readHours = channelsReadInterval(text);
  const genericHours = readHours ? undefined : genericHourlyInterval(text);
  if (!readHours && !/(?:自动化|定时|每天|每日|schedule)/iu.test(text)) reject();
  const readScope = readHours ? { tool: 'platform_publish_status_read', platform: 'wechat_channels' } : undefined;
  let hourlyRule;
  let clock = dailyClocks(text, '每天|每日')[0], series = clock && clockSeries(text, clock, false), times;
  const checkClock = (record, submitted, recompute) => {
    const parsed = RRule.parse(record.rrule);
    if (parsed.kind !== 'accepted') reject('计划周期规则无效');
    const [dtstart, rule] = parsed.rule.expression.split('\n');
    const local = /^DTSTART;TZID=([^:]+):\d{8}T(\d{2})(\d{2})(\d{2})$/u.exec(dtstart);
    const parts = new Map((rule?.replace(/^RRULE:/u, '') ?? '').split(';').map(part => part.split('=')));
    if (readHours) {
      if (!local || parsed.rule.timeZone !== human.data.source.clientTimeZone) reject('计划时区与原用户时区不符');
      if (parts.size !== 2 || parts.get('FREQ') !== 'HOURLY' || Number(parts.get('INTERVAL')) !== readHours)
        reject('计划周期与原用户授权的查阅间隔不符');
      if (submitted !== undefined) {
        const requested = RRule.parse(submitted);
        if (requested.kind !== 'accepted' || requested.rule.expression !== parsed.rule.expression) reject('计划起算时点或规则与原调用不符');
      }
      if (recompute) {
        const reference = Date.parse(record.updatedAt);
        if (!isFourDigitYearInstant(reference) || parsed.rule.next(reference) !== record.scheduledAt) reject('计划首次时点与原生规则不符');
      }
      hourlyRule = parsed.rule;
      return local;
    }
    // A named daily clock keeps its own daily rule; only an instruction that names no clock binds a general hourly interval.
    if (genericHours && !clock) {
      if (!local || parsed.rule.timeZone !== human.data.source.clientTimeZone) reject('计划时区与原用户时区不符');
      if (parts.size !== 2 || parts.get('FREQ') !== 'HOURLY' || Number(parts.get('INTERVAL')) !== genericHours)
        reject('计划周期与原用户授权的小时间隔不符');
      if (submitted !== undefined) {
        const requested = RRule.parse(submitted);
        if (requested.kind !== 'accepted' || requested.rule.expression !== parsed.rule.expression) reject('计划起算时点或规则与原调用不符');
      }
      if (recompute) {
        const reference = Date.parse(record.updatedAt);
        if (!isFourDigitYearInstant(reference) || parsed.rule.next(reference) !== record.scheduledAt) reject('计划首次时点与原生规则不符');
      }
      hourlyRule = parsed.rule;
      return local;
    }
    if (!clock || !local || local[1] !== human.data.source.clientTimeZone || parts.get('FREQ') !== 'DAILY'
      || parts.has('INTERVAL') && parts.get('INTERVAL') !== '1'
      || [...parts.keys()].some(key => !['FREQ','INTERVAL','BYHOUR','BYMINUTE','BYSECOND'].includes(key))
      || Number(parts.get('BYSECOND') ?? local[4]) !== 0) reject();
    if (Number(parts.get('BYHOUR') ?? local[2]) === Number(clock[1]) && Number(parts.get('BYMINUTE') ?? local[3]) === Number(clock[2])) {
      times = [[Number(clock[1]), Number(clock[2])]];
      return local;
    }
    // Several clocks named in one instruction: the saved rule runs at exactly those clocks, its first run among them.
    const list = key => (parts.get(key) ?? local[key === 'BYHOUR' ? 2 : 3]).split(',');
    const hours = list('BYHOUR'), minutes = list('BYMINUTE'), minute = time => time[0] * 60 + time[1];
    const saved = hours.flatMap(hour => minutes.map(value => [Number(hour), Number(value)]));
    if (!series || series.length < 2 || [...hours, ...minutes].some(value => !/^\d{1,2}$/u.test(value))
      || saved.some(time => time[0] > 23 || time[1] > 59) || new Set(saved.map(minute)).size !== saved.length
      || new Set(series.map(minute)).size !== series.length || saved.length !== series.length
      || saved.some(time => !series.some(named => minute(named) === minute(time)))
      || !saved.some(time => time[0] === Number(local[2]) && time[1] === Number(local[3]))) reject();
    times = series.toSorted((a, b) => minute(a) - minute(b));
    return local;
  };
  let state = creation.output, previousResult = creation.resultEvent, local = checkClock(state, creation.input.rrule, true);
  const editTexts = new Map();
  const edits = [...results].filter(([id, value]) => !duplicates.has(id) && value.name === 'schedule_edit'
    && value.input?.id === record.id && value.output?.kind === 'rrule').map(([, value]) => value)
    .sort((a, b) => a.event.seq - b.event.seq);
  if ([...duplicates].some(id => calls.get(id)?.name === 'schedule_edit' && calls.get(id).input?.id === record.id)) reject();
  if ([...calls].some(([id, call]) => call.name === 'schedule_edit' && call.input?.id === record.id
    && call.input.target !== undefined && !results.has(id))) reject();
  for (const edit of edits) {
    const { input, output, event, resultEvent } = edit;
    const editor = events.findLast(candidate => candidate.seq < event.seq && isHuman(candidate));
    const editTurn = events.findLast(candidate => candidate.seq <= editor?.seq && candidate.type === 'turn/start')?.data?.turn;
    if (!editor || !session.isOwnSeq(editor.seq) || editTurn !== event.data.turn || !Number.isSafeInteger(editor.time)
      || typeof editor.data.id !== 'string' || !editor.data.id || event.seq <= previousResult.seq
      || input.action !== 'update' || output.id !== state.id
      || !['active', 'paused'].includes(output.status)
      || !Number.isFinite(Date.parse(output.updatedAt)) || !(Date.parse(output.updatedAt) > Date.parse(state.updatedAt))) reject();
    // Replay a native destination edit, but grant execution only after the final
    // definition returns to this Session. A new-Session delivery is not bridged.
    const target = output.target;
    if (input.target === undefined) {
      if (!isDeepStrictEqual(target, state.target)) reject();
    } else if (input.target === 'this_session') {
      if (!isDeepStrictEqual(target, { kind: 'session', sessionId: session.header.id })) reject();
    } else if (input.target === 'new' || input.target === 'new_once') {
      const create = target?.create;
      if (!create || typeof create !== 'object' || Array.isArray(create)
        || Object.keys(create).some(key => !['cwd', 'agentPreset'].includes(key) || typeof create[key] !== 'string' || !create[key])
        || input.target === 'new_once' && (typeof target.sessionId !== 'string' || !target.sessionId || target.sessionId === session.header.id)
        || !isDeepStrictEqual(target, { kind: input.target, ...(input.target === 'new_once' ? { sessionId: target.sessionId } : {}), create })) reject();
    } else reject();
    if (state.target.kind !== 'session' && !isDeepStrictEqual(output.lastDelivery ?? null, state.lastDelivery ?? null)) reject();
    const editingText = taskQuestionText(textOf(editor), taskQuestionAnswers(session, events.filter(candidate => candidate.seq < event.seq), editor, editTurn));
    const explicitIds = editingText.match(/\bschedule-[\w-]+\b/gu) ?? [];
    const priorPlans = creations.filter(([, value]) => value.resultEvent.seq < event.seq);
    const namesThisPlan = explicitIds.length ? explicitIds.every(id => id === state.id)
      : new Set(priorPlans.map(([, value]) => value.output.id)).size === 1
        || typeof state.title === 'string' && editingText.includes(state.title)
          && priorPlans.filter(([, value]) => value.output.title === state.title).length === 1;
    // The last named clock is the destination: 从早上7点改为早上8点 changes to 08:00.
    const editedClock = dailyClocks(editingText, '每天|每日|改(?:成|为|到)?|调整为|设(?:置)?(?:为|在|到|成)|定在').at(-1);
    // The sentence naming the destination is one instruction: its comma-separated clauses that carry a clock or
    // a start date (开始日改为昨天) name its day, wherever the verb sits (明天调整为08:00). Alternatives
    // (今天调整为09:00，或者改为08:00) authorize nothing, unlike 从7点改为8点; an earlier sentence is not part of it.
    const sentence = editedClock && editingText.split(/[。！？!?；;\n]/u).findLast(part => part.includes(editedClock[0]));
    const days = (sentence?.split(/[，,]/u) ?? []).flatMap(part => dailyClocks(part, '').length || /开始|起始|首次|第一次|日期/u.test(part)
      ? part.match(/昨天|昨日|今天|今日|明天|明日/gu) ?? [] : []);
    if (/或|还是|要么/u.test(sentence ?? '') && (new Set(dailyClocks(sentence, '').map(value => value?.slice(1).join(':'))).size > 1
      || new Set(days.map(day => day[0])).size > 1)) reject();
    // A short affirmative follow-up such as 设在今天 08:00 carries no plan or edit wording. It is authority only for
    // the Session's single plan, and only when the native result moved nothing but the rule to the clock and day it names.
    const timeOnly = editedClock && !explicitIds.length && new Set(priorPlans.map(([, value]) => value.output.id)).size === 1
      && editingText.split(/[，。；;,\n]/u).filter(part => part.trim()).length === 1 && !/不|别|勿|没/u.test(editingText)
      && output.rrule !== state.rrule && ['title', 'prompt', 'status'].every(key => output[key] === state[key])
      && isDeepStrictEqual(target, state.target);
    if (!namesThisPlan || !timeOnly && (!/(?:修改|更新|调整|编辑|改成|改为|改一下|改下|变更|修正|修订|\b(?:edit|update|change|modify)\b)/iu.test(editingText)
      || !explicitIds.length && !/(?:计划|定时|自动化|每天|每日|schedule)/iu.test(editingText))) reject();
    for (const key of ['title', 'prompt']) if (output[key] !== (input[key] ?? state[key])) reject();
    // The native result is the trimmed newline-separated form of the submitted rule.
    if (input.rrule !== undefined && output.rrule !== input.rrule.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).join('\n')) reject();
    if (output.status !== (input.active === undefined ? state.status : input.active ? 'active' : 'paused')) reject();
    // The UI may already have saved this clock before the chat updates the
    // prompt. Its native full result still needs the human's explicit clock.
    if (readScope && output.rrule !== state.rrule) {
      if (/不|别|勿|没|或|还是|要么|[？?]/u.test(editingText)) reject('计划周期修改需要单一肯定的原用户指令');
      const hours = /(?:改成|改为|调整为|变更为)每(?:隔)?\s*([1-9]\d*|六)\s*个?小时(?:一次)?[。！!\s]*$/u.exec(editingText)?.[1];
      const [before] = state.rrule.split('\n'), [after] = output.rrule.split('\n');
      if (hours !== undefined) readHours = hours === '六' ? 6 : Number(hours);
      if (before !== after) {
        const clockAtStart = editedClock && editedClock[1].padStart(2, '0') + editedClock[2] + '00';
        if (!clockAtStart || !after.endsWith('T' + clockAtStart) || !days.length && before.slice(0, -6) !== after.slice(0, -6))
          reject('计划起算时点与原用户确认的日期或时钟不符');
      } else if (hours === undefined) reject('计划间隔修改缺少原用户确认');
    } else if (output.rrule !== state.rrule && !editedClock) reject();
    if (editedClock) { clock = editedClock; series = clockSeries(editingText, editedClock, true); }
    local = checkClock(output, input.rrule, output.rrule !== state.rrule);
    if (days.length) {
      // 昨天/今天/明天 is counted from the editor's own calendar day in the plan's zone; the saved rule must start on it.
      const [year, month, date] = new Intl.DateTimeFormat('en-CA', { timeZone: local[1], year: 'numeric', month: '2-digit', day: '2-digit' })
        .format(editor.time).split('-').map(Number);
      const day = new Date(Date.UTC(year, month - 1, date + { 昨: -1, 今: 0, 明: 1 }[days.at(-1)[0]])).toISOString().slice(0, 10).replaceAll('-', '');
      if (!output.rrule.startsWith(`DTSTART;TZID=${local[1]}:${day}T`)) reject();
    }
    editTexts.set(editor.data.id, editingText);
    state = output; previousResult = resultEvent;
  }
  if (state.status !== 'active') reject('计划已暂停或停止');
  if (!isDeepStrictEqual(state.target, { kind: 'session', sessionId: session.header.id })) reject('计划目标与原会话不符');
  if (['id', 'title', 'prompt', 'rrule'].some(key => state[key] !== record[key])) reject('投递版本与原用户确认的计划定义不符');
  if (editTexts.size) text += `\n已确认的计划修改（后文覆盖同项旧要求）：\n${[...editTexts.values()].join('\n')}`;
  const cadence = hourlyRule ? `每${readHours ?? genericHours}小时` : `每天 ${times.map(time => time.map(value => String(value).padStart(2, '0')).join(':')).join('、')}`;
  return { origin: { event: human, turn, text, questionAnswers }, creation, readScope, hourlyRule,
    firstScheduledAt: state.scheduledAt, cadence: `${cadence}（${local[1]}）` };
}

/** Verify a stored read plan in its owner's original Session, before or between natural deliveries. */
export function isChannelsReadPlanDefinition(session, record, isDirectHumanSource) {
  if (record?.kind !== 'rrule' || !savedReadOperation(record.prompt) || !session?.header?.id
    || typeof session.isOwnSeq !== 'function' || session.header.origin !== undefined || session.header.parentSession !== undefined
    || session.header.delegationDepth !== undefined && session.header.delegationDepth !== 0) return false;
  try {
    const events = session.snapshotEvents();
    const isHuman = event => event?.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source);
    const { origin, creation, readScope } = confirmedScheduleDefinition(session, events, record, isHuman, scheduleHistory(session, events, isHuman));
    return Boolean(readScope) && creation.event.data.turn === origin.turn && savedReadOperation(creation.output.prompt);
  } catch {
    return false;
  }
}
