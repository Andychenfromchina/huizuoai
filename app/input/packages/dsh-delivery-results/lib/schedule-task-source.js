import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { taskQuestionAnswers, taskQuestionText } from './task-question-source.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const textOf = event => (event?.data?.content ?? []).filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim();
const continuation = text => /^(?:继续(?:完成|执行|运行|发布)?(?:原任务)?|继续吧|接着执行|确认发布|发布|确认发布[，,\s]*记住(?:我的)?发布授权)[。！!\s]*$/u.test(text);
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
const reject = () => { const error = new Error('定时任务缺少未变更的原生投递与原用户授权绑定'); error.code = 'SCHEDULE_TASK_SOURCE_UNBOUND'; throw error; };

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

/** Resolve one saved schedule through its native creation and human-authorized edits. */
export function readScheduledTaskSource(exec, authority, isDirectHumanSource, isContinuation = () => false) {
  const session = exec?.agent?.session, events = session?.snapshotEvents?.() ?? session?.events;
  if (!Array.isArray(events)) return null;
  const trigger = events.findLast(event => event?.type === 'user/message' && event.data?.role === 'user' && event.data.source?.kind === 'schedule'
    && !injectedScheduleContext(events, event, session));
  if (!trigger) return null;
  const isHuman = event => event?.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source);
  const unrelated = event => isHuman(event) && event.seq > trigger.seq && !continuation(textOf(event)) && !isContinuation(textOf(event));
  if (events.some(unrelated)) return null;
  const start = events.findLast(event => event.type === 'turn/start');
  if (!Number.isSafeInteger(start?.data?.turn) || events.some(event => event.seq > start.seq && event.type === 'turn/end' && event.data?.turn === start.data.turn)) reject();
  if (typeof session.isOwnSeq !== 'function' || !session.isOwnSeq(trigger.seq) || session.header?.origin !== undefined
    || session.header?.parentSession !== undefined || session.header?.delegationDepth !== undefined && session.header.delegationDepth !== 0
    || typeof trigger.data.id !== 'string' || !trigger.data.id) reject();
  const delivery = authority?.currentScheduleDelivery?.(exec.agent, trigger.data.id);
  if (!delivery || delivery.messageId !== trigger.data.id || delivery.target?.kind !== 'session' || delivery.target.sessionId !== session.header?.id
    || !/^[a-f0-9]{64}$/u.test(delivery.version ?? '') || typeof delivery.assertCurrent !== 'function') reject();

  // Keep the original human request as the root; later definitions require the
  // same Session's native edit result and a separate human editing instruction.
  const calls = new Map(), results = new Map(), duplicates = new Set();
  for (const event of events) {
    if (event.seq >= trigger.seq || !session.isOwnSeq(event.seq)) continue;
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
  const matches = creations.filter(([, { output }]) => output.id === delivery.record.id);
  if (matches.length !== 1) reject();
  const creation = matches[0][1], created = creation.event;
  let human = events.findLast(event => event.seq < created.seq && isHuman(event));
  while (human && continuation(textOf(human))) human = events.findLast(event => event.seq < human.seq && isHuman(event));
  const turn = events.findLast(event => event.seq <= human?.seq && event.type === 'turn/start')?.data?.turn;
  if (!human || !session.isOwnSeq(human.seq) || !Number.isSafeInteger(turn) || !Number.isSafeInteger(human.time)
    || typeof human.data.id !== 'string' || !human.data.id) reject();
  const questionAnswers = taskQuestionAnswers(session, events, human, turn);
  let text = taskQuestionText(textOf(human), questionAnswers);
  if (!/(?:自动化|定时|每天|每日|schedule)/iu.test(text)) reject();
  // This product path supports the explicitly requested daily clock in the
  // user's zone. The native Schedule parser already owns RRULE validity.
  let clock = dailyClocks(text, '每天|每日')[0], series = clock && clockSeries(text, clock, false), times;
  const checkClock = rrule => {
    const [dtstart, rule] = rrule.split('\n');
    const local = /^DTSTART;TZID=([^:]+):\d{8}T(\d{2})(\d{2})(\d{2})$/u.exec(dtstart);
    const parts = new Map((rule?.replace(/^RRULE:/u, '') ?? '').split(';').map(part => part.split('=')));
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
  let state = creation.output, previousResult = creation.resultEvent, local = checkClock(state.rrule);
  const editTexts = new Map();
  const edits = [...results].filter(([id, value]) => !duplicates.has(id) && value.name === 'schedule_edit'
    && value.input?.id === delivery.record.id && value.output?.kind === 'rrule').map(([, value]) => value)
    .sort((a, b) => a.event.seq - b.event.seq);
  if ([...duplicates].some(id => calls.get(id)?.name === 'schedule_edit' && calls.get(id).input?.id === delivery.record.id)) reject();
  if ([...calls].some(([id, call]) => call.name === 'schedule_edit' && call.input?.id === delivery.record.id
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
    if (output.rrule !== state.rrule && !editedClock) reject();
    if (editedClock) { clock = editedClock; series = clockSeries(editingText, editedClock, true); }
    local = checkClock(output.rrule);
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
  if (state.status !== 'active' || !isDeepStrictEqual(state.target, { kind: 'session', sessionId: session.header.id })
    || !isDeepStrictEqual(state.target, delivery.target) || ['id', 'title', 'prompt', 'rrule'].some(key => state[key] !== delivery.record[key])) reject();
  if (editTexts.size) text += `\n已确认的计划修改（后文覆盖同项旧要求）：\n${[...editTexts.values()].join('\n')}`;
  const objective = `${text}\n执行计划：${delivery.record.prompt}\n执行时间：每天 ${times.map(time => time.map(value => String(value).padStart(2, '0')).join(':')).join('、')}（${local[1]}）`;
  const planContext = { kind: 'schedule', id: `schedule:${delivery.record.id}`, revision: delivery.version,
    objective_sha256: hash([delivery.version, human.data.id, text]), session_id: session.header.id,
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
  return { origin: { event: human, turn, text, questionAnswers }, planContext, objective, assertActivePlan };
}
