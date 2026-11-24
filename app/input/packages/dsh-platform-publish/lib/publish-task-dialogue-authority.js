import { taskQuestionAnswers, taskQuestionText } from '../../dsh-delivery-results/lib/task-question-source.js';
import {bytesDigest, normalizeHumanCommandText, PlatformBridgeError, isRecord} from './contracts.js';
import {getPlatformRegistration} from './platform-registry.js';

const digest=text=>bytesDigest(Buffer.from(text,'utf8'));
export const publishEventText=event=>normalizeHumanCommandText((Array.isArray(event?.data?.content)?event.data.content:[])
  .filter(p=>p?.type==='text'&&typeof p.text==='string').map(p=>p.text).join('\n'));

// The same occurrence retains its root across native redelivery; a later day
// is a separate run of the approved definition. Other task identities stay byte-identical.
export function publishTaskRootId(authority) {
  const key=['baishang-direct-human-publish-intent.v1',authority.humanMessageId,authority.turn,authority.authorizationText];
  if(authority.planContext?.kind==='schedule')key.push(authority.planContext.id,authority.planContext.execution_id);
  return digest(JSON.stringify(key));
}

// The employee selects meaning and references. Only native session events can
// supply source text, time, turn and question answers; never model arguments.
export function resolvePublishCleanupIntent(events,isDirectHumanSource,currentHuman,request={}) {
  const invalid=()=>{throw new PlatformBridgeError('DIRECT_PUBLISH_RESOLVED_INTENT_INVALID','清理事实必须绑定本会话实际人工消息或已配对的人工问答，不能填写来源证明',409);};
  const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  const keys=(value,allowed)=>record(value)&&Object.keys(value).every(key=>allowed.includes(key));
  const nonempty=value=>typeof value==='string'&&value.length>0;
  const one=values=>{if(values.length!==1)invalid();return values[0];};
  const json=text=>{try{return JSON.parse(text);}catch{invalid();}};
  const iso=time=>{if(!Number.isSafeInteger(time)||time<0||!Number.isFinite(new Date(time).getTime()))invalid();return new Date(time).toISOString();};
  const resolution=request.intentResolution??{cleanupFacts:[],repostDeletedPlatforms:[]};
  if(Object.hasOwn(request,'intentResolution')&&request.intentResolution===null)invalid();
  if(!keys(resolution,['cleanupFacts','repostDeletedPlatforms'])||!Array.isArray(resolution.cleanupFacts)||
      !Array.isArray(resolution.repostDeletedPlatforms))invalid();
  let turn=null,human=null;
  const indexed=events.map((event,index)=>{
    if(event?.type==='turn/start')turn=event.data?.turn;
    if(event?.type==='user/message'&&event.data?.role==='user'&&isDirectHumanSource(event.data.source))human={event,turn};
    return {event,index,turn,human};
  });
  const humanSource=id=>one(indexed.filter(v=>v.event.type==='user/message'&&v.event.data?.role==='user'&&
    isDirectHumanSource(v.event.data.source)&&v.event.data.id===id));
  const facts=resolution.cleanupFacts.map(fact=>{
    if(!keys(fact,['platform','kind','source'])||!getPlatformRegistration(fact.platform)||
        !['DRAFT_ABSENT','PUBLISHED_WORK_DELETED'].includes(fact.kind))invalid();
    const source=Object.hasOwn(fact,'source')?fact.source:{humanMessageId:currentHuman?.data?.id};
    let origin,text,reportedAt,question;
    if(keys(source,['humanMessageId'])&&nonempty(source.humanMessageId)) {
      origin=humanSource(source.humanMessageId);text=publishEventText(origin.event);reportedAt=iso(origin.event.time);
    } else if(keys(source,['callId','questionId'])&&nonempty(source.callId)&&nonempty(source.questionId)) {
      const call=one(indexed.filter(v=>v.event.type==='tool/call'&&v.event.data?.callId===source.callId));
      if(call.event.data.name!=='ask_user_question'||!call.human)invalid();
      const args=json(call.event.data.arguments);
      if(!Array.isArray(args?.questions))invalid();
      const asked=one(args.questions.filter(q=>q?.id===source.questionId));
      if(!nonempty(asked.question))invalid();
      const result=one(indexed.filter(v=>v.event.type==='tool/result'&&v.event.data?.message?.source?.callId===source.callId));
      const message=result.event.data.message;
      if(result.index<=call.index||result.turn!==call.turn||result.event.time<call.event.time||
          message.role!=='user'||!keys(message.source,['kind','callId'])||message.source.kind!=='tool'||
          result.event.data.error||!Array.isArray(message.content)||message.content.length!==1)invalid();
      const block=message.content[0];
      if(block?.type!=='tool-result'||block.toolCallId!==source.callId||block.isError||
          !Array.isArray(block.content)||block.content.length!==1||block.content[0]?.type!=='text')invalid();
      const payload=json(block.content[0].text);
      if(!Array.isArray(payload?.answers))invalid();
      const answer=one(payload.answers.filter(a=>a?.id===source.questionId));
      if(!keys(answer,['id','selected','custom'])||!Array.isArray(answer.selected)||
          new Set(answer.selected).size!==answer.selected.length||answer.selected.some(value=>!nonempty(value)||!asked.options?.some(option=>option.label===value))||
          (answer.custom!==undefined&&typeof answer.custom!=='string')||
          (answer.selected.length===0&&!answer.custom?.trim()))invalid();
      origin=humanSource(call.human.event.data.id);text=JSON.stringify(answer);reportedAt=iso(result.event.time);
      question={call_id:source.callId,question_id:source.questionId,answer_sha256:digest(text)};
    } else invalid();
    if(!text||!Number.isSafeInteger(origin.turn)||origin.turn<0||!nonempty(origin.event.data.id))invalid();
    return {platform:fact.platform,kind:fact.kind,human_message_id:origin.event.data.id,turn:origin.turn,
      text_sha256:digest(text),reported_at:reportedAt,...(question?{question}:{})};
  });
  if(new Set(facts.map(f=>`${f.platform}:${f.kind}`)).size!==facts.length)invalid();
  const repost=resolution.repostDeletedPlatforms;
  if(new Set(repost).size!==repost.length||repost.some(platform=>!getPlatformRegistration(platform)||
      (request.platforms!=null&&!request.platforms.includes(platform))||
      !facts.some(f=>f.platform===platform&&f.kind==='PUBLISHED_WORK_DELETED')))invalid();
  return {schema_version:'publish-intent-resolution.v1',cleanup_facts:facts,repost_deleted_platforms:[...repost]};
}

// The root employee resolves meaning. Host code binds its execution to actual
// user events and existing native task calls, never to a word/phrase classifier.
export function resolvePublishTaskDialogue(events,currentIndex,isDirectHumanSource,{platforms,taskIntentId}={},session) {
  const current=events[currentIndex];
  if(current?.type!=='user/message'||current.data?.role!=='user'||!isDirectHumanSource(current.data?.source))return null;
  const hasTask=taskIntentId!==undefined;
  const unbound=()=>{throw new PlatformBridgeError('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原任务ID必须对应本会话实际人工来源，并由发布器核实持久作品绑定',409);};
  if(hasTask&&(typeof taskIntentId!=='string'||!/^[a-f0-9]{64}$/.test(taskIntentId)))unbound();
  let turn=null,lastHuman=null,previousHuman=null;
  const taskText = (event, turn) => taskQuestionText(publishEventText(event), taskQuestionAnswers(session, events, event, turn));
  const matches=[];
  for(let i=0;i<=currentIndex;i++) {
    const event=events[i],data=event?.data;
    if(event?.type==='turn/start')turn=data?.turn;
    if(event?.type==='user/message'&&data?.role==='user'&&isDirectHumanSource(data.source)) {
      previousHuman=lastHuman;lastHuman={event,turn};
      if(hasTask&&typeof data.id==='string'&&data.id&&Number.isSafeInteger(turn)&&turn>=0&&
          digest(JSON.stringify(['baishang-direct-human-publish-intent.v1',data.id,turn,taskText(event,turn)]))===taskIntentId)
        matches.push(lastHuman);
    }
  }
  if(!lastHuman||!Number.isSafeInteger(lastHuman.turn))return null;
  // A pathname and an attempted tool call prove neither task creation nor a
  // continuation. New work uses the actual current human. Continuations name
  // the returned task root; the publisher validates its durable source next.
  // A scheduled occurrence's root also hashes its schedule, its execution and the plan edits approved before it ran,
  // so no message of this session reproduces it. Name it for the publisher, which admits only its own durable record
  // of a schedule run in this same session. The current human stays the source of this request; no plan authority,
  // and no explicit_task_root_id, is conferred here.
  if(hasTask&&matches.length===0) {
    const text=taskText(lastHuman.event,lastHuman.turn);
    if(!text||typeof lastHuman.event.data.id!=='string'||typeof session?.header?.id!=='string'||!session.header.id)unbound();
    return {authorizationText:text,requestedPlatforms:platforms??[],useDefaultPlatforms:platforms==null,
      dialogueContext:{schema_version:'publish-task-dialogue-authority.v1',inherited:true,
        origin_human_message_id:lastHuman.event.data.id,origin_turn:lastHuman.turn,origin_authorization_text:text,
        origin_text_sha256:digest(text),current_human_message_id:current.data.id,
        scheduled_task_root_id:taskIntentId,session_id:session.header.id,
        question_answers:[],cleanup_facts:[]}};
  }
  if(hasTask&&matches.length!==1)unbound();
  // A short continuation of a submitted form retains that adjacent native
  // request as the first publish source. It still requires the preview card;
  // unrelated history and unpaired/model-provided answers cannot supply it.
  const continuedForm=!hasTask && /^继续[。！!\s]*$/u.test(publishEventText(current))
    && previousHuman && taskQuestionAnswers(session,events,previousHuman.event,previousHuman.turn).length>0;
  const origin=hasTask?matches[0]:continuedForm?previousHuman:lastHuman;
  const text=taskText(origin.event,origin.turn);
  if(!text||typeof origin.event.data.id!=='string')return null;
  return {authorizationText:text,requestedPlatforms:platforms??[],useDefaultPlatforms:platforms==null,
    ...(continuedForm?{sourceHuman:origin.event,sourceTurn:origin.turn}:{}),
    ...(origin.event!==current&&!continuedForm?{dialogueContext:{schema_version:'publish-task-dialogue-authority.v1',inherited:true,
      origin_human_message_id:origin.event.data.id,origin_turn:origin.turn,origin_authorization_text:text,
      origin_text_sha256:digest(text),current_human_message_id:current.data.id,
      explicit_task_root_id:taskIntentId,
      question_answers:[],cleanup_facts:[]}}:{})};
}

// Goal state is supplied by the existing live Host service, not tool arguments,
// browser text, copied user history or the model's own assertion of a plan.
export function resolveGoalPublishAuthority(exec,events,start,sessionAuthority,isDirectHumanSource) {
  const messages=events.slice(start+1).filter(e=>e?.type==='user/message');
  const trigger=messages.findLast(e=>e.data?.role==='user'&&e.data?.source?.kind==='goal');
  if(!trigger)return null;
  if(messages.some(e=>e.seq>trigger.seq&&e.data?.role==='user'&&isDirectHumanSource(e.data.source)))return null;
  const agent=exec.agent,session=agent.session;
  const reject=()=>{throw new PlatformBridgeError('PUBLISH_PLAN_AUTHORITY_INVALID','当前自动轮次与有效Host计划不一致',409);};
  if(typeof session.isOwnSeq!=='function'||!session.isOwnSeq(trigger.seq))reject();
  const goal=sessionAuthority?.currentGoal?.(agent),source=trigger.data.source;
  const valid=current=>current&&typeof source.goalId==='string'&&source.goalId.length>0&&
    Number.isSafeInteger(source.revision)&&source.revision>0&&current.id===source.goalId&&current.revision===source.revision&&
    current.roundsStarted===source.round&&Number.isSafeInteger(source.round)&&source.round>0&&
    current.phase==='active'&&current.activation==='armed'&&typeof current.objective==='string'&&current.objective.length>0;
  if(!valid(goal))reject();
  let turn=null,humans=[],origin=null;
  for(const event of events) {
    if(event.type==='turn/start'){turn=event.data?.turn;humans=[];}
    if(event.type==='user/message'&&event.data?.role==='user'&&isDirectHumanSource(event.data.source)&&session.isOwnSeq(event.seq))humans.push(event);
    if(event.type==='goal/change'&&event.data?.operation==='create'&&event.data.goal?.id===goal.id&&session.isOwnSeq(event.seq)) {
      if(origin||humans.length===0||!Number.isSafeInteger(turn))reject();
      origin={event:humans[0],turn,text:humans.map(publishEventText).join('\n')};
    }
  }
  if(!origin||!origin.text||typeof origin.event.data.id!=='string'||!origin.event.data.id)reject();
  const objectiveDigest=digest(goal.objective),sessionId=session.header?.id;
  if(typeof sessionId!=='string'||!sessionId||session.id!==sessionId||agent.id!==sessionId)reject();
  const assertActivePlan=()=>{
    exec.signal?.throwIfAborted();
    if(agent.session!==session||session.header?.id!==sessionId)reject();
    const latest=sessionAuthority.currentGoal(agent);
    if(!valid(latest)||digest(latest.objective)!==objectiveDigest)reject();
  };
  assertActivePlan();
  return {origin,planContext:{kind:'goal',id:goal.id,revision:goal.revision,round:source.round,
    objective_sha256:objectiveDigest,session_id:sessionId},assertActivePlan};
}

const DIRECT_HUMAN_SOURCE_KEYS = new Set(["kind", "rpcId", "clientTimeZone"]);

export function isDirectHumanSource(source) {
  if (!isRecord(source) || source.kind !== "user") return false;
  if (!Object.keys(source).every((key) => DIRECT_HUMAN_SOURCE_KEYS.has(key))) return false;
  if ("rpcId" in source && (typeof source.rpcId !== "string" || source.rpcId.length < 1 || source.rpcId.length > 256)) return false;
  if ("clientTimeZone" in source &&
      (typeof source.clientTimeZone !== "string" || source.clientTimeZone.length < 1 || source.clientTimeZone.length > 128 ||
       !/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/u.test(source.clientTimeZone))) return false;
  return true;
}

