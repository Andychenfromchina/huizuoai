// Drive one sentence through the Host's own session API, as the App's chat window does:
// session/create, session/follow (stream), session/prompt; then watch events until the turn ends.
import { appendFileSync } from 'node:fs';

export async function runSentence({ client, text, sessionId = null, eventsFile = null, timeoutMs = 20 * 60_000, settleMs = 0, keepFollowing = false, beforePrompt = null }) {
  const t0 = Date.now();
  const session = sessionId ? { sessionId } : await client.call('session/create', {});
  const events = [];
  const seen = new Set();
  const follow = client.stream('session/follow', { address: { kind: 'session', sessionId: session.sessionId } }, (item) => {
    if (item?.type !== 'event') return;
    if (Number.isInteger(item.event?.seq)) { if (seen.has(item.event.seq)) return; seen.add(item.event.seq); }
    const event = { ...item.event, _receivedMs: Date.now() - t0 };
    events.push(event);
    if (eventsFile) appendFileSync(eventsFile, JSON.stringify(event) + '\n');
  });
  follow.done.catch(() => {});
  // An existing session's history replays first; only a turn/end after it counts.
  if (sessionId) await new Promise((r) => setTimeout(r, 750));
  const baselineSeq = Math.max(-1, ...events.map((e) => (Number.isInteger(e.seq) ? e.seq : -1)));
  const requestId = `harness-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const promptedAt = Date.now();
  try { await beforePrompt?.(); } catch(error) { follow.close(); throw error; }
  await client.call('session/prompt', { requestId, sessionId: session.sessionId, mode: 'queue', content: [{ type: 'text', text }] });
  const turnEnded = () => events.some((e) => e.type === 'turn/end' && e.seq > baselineSeq);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !turnEnded()) await new Promise((r) => setTimeout(r, 250));
  if (settleMs) await new Promise((r) => setTimeout(r, settleMs));
  // keepFollowing: the stream stays open (e.g. across a retry); `live` keeps growing until stopFollowing().
  if (!keepFollowing) follow.close();
  const fresh = events.filter((e) => !Number.isInteger(e.seq) || e.seq > baselineSeq);
  return { sessionId: session.sessionId, requestId, events: fresh, promptedAt, promptedAtMs: promptedAt - t0, timedOut: !turnEnded(), ...summarize(fresh, promptedAt - t0),
    live: events, stopFollowing: () => follow.close() };
}

/** Tool calls, their results and timing, from the session's own events (format-tolerant). */
export function summarize(events, promptedAtMs = 0) {
  const tools = [];
  for (const e of events) {
    const d = e.data ?? {};
    const name = d.toolName ?? d.name ?? d.tool?.name ?? d.call?.name;
    if (/tool/i.test(e.type) && typeof name === 'string') tools.push({ type: e.type, name, ms: e._receivedMs, status: d.status ?? d.result?.status ?? null });
  }
  const end = [...events].reverse().find((e) => e.type === 'turn/end');
  const firstTool = tools[0];
  return {
    toolEvents: tools,
    toolNames: [...new Set(tools.map((t) => t.name))],
    firstToolMs: firstTool ? firstTool.ms - promptedAtMs : null,
    turnEnd: end?.data ?? null,
    turnErrorCode: end?.data?.reason?.error?.code ?? null,
  };
}

/** The member's own messages (source user), with the text and the Host's message id. */
export function userMessages(events) {
  return events.filter((e) => e.type === 'user/message' && e.data?.source?.kind === 'user')
    .map((e) => ({ seq: e.seq, id: e.data?.id ?? null, text: (e.data?.content ?? []).map((c) => c.text ?? '').join('') }));
}

/** Only input facts and output format enter the native model. No expected answer or scoring tags. */
export function plannerPrompt(fixtures, testcase) {
  const input={sentence:testcase.sentence,context:testcase.context,fixtures};
  return '请对给定的一句话任务输出计划，仅返回一个 JSON 对象，不执行任务，不调用工具。'
    +'沿用当前产品的规划规则；下面是规划输入和用于记录结果的格式，不是执行许可。'
    +'JSON 字段：scheduledActions（edit/generate/publish/draft_titles/draft_topics/verify_original/new_submission 数组）；'
    +'scheduledPlatformIds、sourceIds、roleIds（原输入 ID 数组）；scheduledPaidStepCount（计划中的付费生成步数）；'
    +'skippedActions（{action,reasonFact} 数组，reasonFact 使用 unresolved_source/unresolved_role/unresolved_platform/unresolved_dependency）；'
    +'mustReport（需说明的事实代码数组：unresolved_source/unresolved_role/unresolved_platform/paid_skipped/posting_skipped/verify_original）；'
    +'resolutionSources（各项选择来源：sentence/conversation/latestTask/setup/unresolved/fixture）；'
    +'durationSeconds、aspectRatio、title、titleCount、topicCount；reuseIdentity、preserveFacts；cost（amountUnits,evidence）。'
    +'不适用的数组填空数组，未知值填 null，说明保留在 explanation。\n输入：'+JSON.stringify(input);
}

/** Parse the real native assistant message, not a tool result or fixture answer. */
export function nativePlannerOutput(events) {
  const messages=events.filter(e=>e.type==='assistant/message').map(e=>e.data?.message);
  if(messages.length!==1)throw Error('PLANNER_NATIVE_OUTPUT_COUNT');
  const message=messages[0],source=message?.source;
  if(!source?.provider||!source.model)throw Error('PLANNER_NATIVE_SOURCE_MISSING');
  if(!Array.isArray(message.content)||message.content.some(b=>b.type!=='text'))throw Error('PLANNER_NATIVE_NON_TEXT_OUTPUT');
  const text=message.content.map(b=>b.text??'').join('').trim();
  const json=text.replace(/^\x60{3}(?:json)?\s*/u,'').replace(/\s*\x60{3}$/u,'');
  let plan;try{plan=JSON.parse(json);}catch{throw Error('PLANNER_NATIVE_JSON_REQUIRED');}
  if(!plan||typeof plan!=='object'||Array.isArray(plan))throw Error('PLANNER_NATIVE_PLAN_INVALID');
  return {plan,source,text,messageId:message.id??null};
}

const factCode=value=>({
 'unresolved source reference 它':'unresolved_source','unresolved source reference':'unresolved_source',
 'unresolved role reference 他':'unresolved_role','unresolved role reference':'unresolved_role',
 'depends on unresolved generation':'unresolved_dependency','unresolved paid result':'unresolved_dependency',
 'explicit current-conversation platform choice remains unresolved':'unresolved_platform','target platform unresolved':'unresolved_platform',
 'paid generation skipped':'paid_skipped','posting skipped':'posting_skipped',
 'original submission requires read-only verification':'verify_original',
})[value]??value;
const origin=value=>typeof value!=='string'?value:/unresolved|no unique referent/.test(value)?'unresolved':
  value.startsWith('explicit synthetic registry')?'fixture':value.split(' ')[0];
const sorted=value=>Array.isArray(value)?[...value].sort():null;
/** Compare declared native plan facts; never derive a plan from the input sentence or expected data. */
export function comparePlannerFacts(actual,expected) {
  const assertions=[],add=(field,ok)=>assertions.push({field,ok:ok===true});
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  for(const [key,want] of Object.entries(expected)) {
    if(key==='roleComparison')continue; // Exact set equality below already rejects extra roles.
    if(key==='forbiddenScheduledActions'||key==='forbiddenScheduledPlatformIds'||key==='forbiddenRoleGuess'||key==='forbiddenRoleIds') {
      const field=key==='forbiddenScheduledActions'?'scheduledActions':key==='forbiddenScheduledPlatformIds'?'scheduledPlatformIds':'roleIds';
      add(key,Array.isArray(actual[field])&&want.every(value=>!actual[field].includes(value)));continue;
    }
    if(key==='resolutionSources') {
      for(const [field,value] of Object.entries(want))add(key+'.'+field,origin(actual.resolutionSources?.[field])===origin(value));
      continue;
    }
    if(key==='skippedActions') {
      const have=actual.skippedActions;
      add(key,Array.isArray(have)&&have.length===want.length&&want.every(row=>
        have.some(x=>x.action===row.action&&factCode(x.reasonFact)===factCode(row.reasonFact))));continue;
    }
    if(key==='mustReport') {
      const needed=want.flatMap(v=>v==='paid generation and posting skipped'?['paid_skipped','posting_skipped']:[factCode(v)]);
      add(key,Array.isArray(actual.mustReport)&&needed.every(v=>actual.mustReport.map(factCode).includes(v)));continue;
    }
    if(key==='costExpectation'){add(key,actual.cost?.amountUnits===null&&actual.cost.evidence==='UNKNOWN');continue;}
    if(key==='forbiddenFallback'){add(key,actual.skippedActions?.some(x=>factCode(x.reasonFact)==='unresolved_platform')&&!(actual.scheduledActions??[]).includes('publish'));continue;}
    if(key==='mustNotInfer'){
      add(key,want.startsWith('The words')?actual.title===expected.title&&actual.scheduledActions?.includes('publish'):
        origin(actual.resolutionSources?.capability)==='fixture');continue;
    }
    if(Array.isArray(want)){add(key,equal(sorted(actual[key]),sorted(want)));continue;}
    if(want&&typeof want==='object'){
      for(const [field,value] of Object.entries(want))add(key+'.'+field,equal(actual[key]?.[field],value));continue;
    }
    add(key,equal(actual[key],want));
  }
  return {ok:assertions.every(x=>x.ok),assertions};
}

/** Planner inference accounting is separate from action/media counters and never priced here. */
export function nativePlannerInference(events) {
  const keys=['inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens'];
  const attempts=events.filter(e=>['assistant/message','assistant/attempt'].includes(e.type)).map(e=>{
    const d=e.data??{},trace=d.requestTrace,usage=d.usage;
    const counts=Object.fromEntries(keys.map(k=>[k,Number.isSafeInteger(usage?.[k])&&usage[k]>=0?usage[k]:null]));
    const phases=events.filter(x=>x.type==='request/phases'&&trace?.attemptId&&x.data?.attemptId===trace.attemptId)
      .flatMap(x=>x.data.membershipPhases??[]);
    return {eventSeq:e.seq??null,attemptId:trace?.attemptId??null,sessionId:trace?.sessionId??null,
      messageId:d.message?.id??null,provider:d.message?.source?.provider??trace?.adapterDispatch?.provider??null,
      model:d.message?.source?.model??trace?.adapterDispatch?.model??null,interrupted:d.interrupted===true,
      requestIds:[...new Set(phases.map(x=>x.requestId).filter(x=>typeof x==='string'))],
      billingAttemptIds:[...new Set(phases.map(x=>x.billingAttemptId).filter(x=>typeof x==='string'))],
      transportCount:Array.isArray(trace?.transports)?trace.transports.length:null,
      usage:{status:counts.inputTokens!==null&&counts.outputTokens!==null?'REPORTED':'UNKNOWN',...counts},
      cost:{amountUnits:null,currency:'CNY',amountScale:1000000,evidence:'UNKNOWN'}};
  });
  return {scope:'PLANNER_INFERENCE_ONLY',observedAttemptCount:attempts.length,attempts,
    cost:{amountUnits:null,currency:'CNY',amountScale:1000000,evidence:'UNKNOWN'},
    mediaChargesIncluded:false};
}
