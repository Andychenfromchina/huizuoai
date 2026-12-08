import { isHumanPublishTask, platformsNamedByUser, publishConsentDecision, intentionalRepublishPlatforms, isExplicitPublishContinuation, matchesContinuationPlatform, requestsPublishPreview } from './publish-consent.js';
export { platformsNamedByUser };
import { readScheduledTaskSource } from '../../dsh-delivery-results/lib/schedule-task-source.js';
import { publishTaskRootId } from './publish-task-dialogue-authority.js';
import { isDirectHumanSource } from './publish-task-dialogue-authority.js';
import { isAbsolute, resolve } from "node:path";
import { PLATFORMS, getPlatformRegistration } from './platform-registry.js';
import { hasAuthorityRepublish } from './deleted-draft-facts.js';
import { resolvePublishTaskDialogue, resolveGoalPublishAuthority, resolvePublishCleanupIntent, publishEventText } from './publish-task-dialogue-authority.js';
import { publishSessionEvents, assertBranchHasLocalPublishTask, isPublishBranchSession } from './publish-session-authority.js';
import { bindContinuationScope } from './publish-dialogue.js';
import { PUBLISH_CONFIRMATION_REQUIRED, collectTaskIds } from './publish-intent.js';
import { brandVerifiedAuthority, verifiedApprovalOf } from './intent-brand.js';
import { chatCancellationAfterClick, chatCancellationScope } from './chat-cancellation.js';
import { EXTENSION_DISCONNECTED_CODE, PREFLIGHT_STATUSES, preflightMessage } from './publish-preflight.js';
import { absorbPlatformResult, publishTaskResult, listReadObservation } from './publish-task-state.js';
import { codedError } from './contracts.js';
const PREFLIGHT_RESULT_SCHEMA = 'publish-preflight-result.v1';
import {
  PlatformBridgeError,
  bytesDigest,
  canonicalDigest,
  isRecord,
  normalizeHumanCommandText,
} from "./contracts.js";
import {
  DIRECT_HUMAN_PUBLISH_TOOL,
  DIRECT_HUMAN_RESUME_COMPOSE_TOOL,
} from "./direct-human-publisher.js";
import { resolvePublishTarget } from "./publish-targets.js";

export const PUBLISH_TARGET_RESOLVE_TOOL = "platform_publish_target_resolve";
export const ACCOUNT_IDENTITY_READ_TOOL = "platform_account_identity_read";
export const CREATOR_READ_TOOL = "platform_creator_read";
export const CREATOR_LOGIN_CHECKPOINT_RESUME_TOOL = "platform_creator_login_checkpoint_resume";
export const PUBLISH_PREPARE_TOOL = "platform_publish_prepare";
export const PUBLISH_COMMIT_TOOL = "platform_publish_commit";
export const PUBLISH_RECONCILE_TOOL = "platform_publish_reconcile";
export const PUBLISH_RECOVERY_READ_TOOL = "platform_publish_recovery_read";
export const PUBLISH_RECOVERY_AUTHORIZE_TOOL = "platform_publish_recovery_authorize";
export const PUBLISH_MANUAL_RECONCILIATION_READ_TOOL = "platform_publish_manual_reconciliation_read";
export const PUBLISH_MANUAL_CONTINUATION_AUTHORIZE_TOOL = "platform_publish_manual_continuation_authorize";
export const PUBLISH_STATUS_READ_TOOL = "platform_publish_status_read";
export const CREATOR_READ_CAPABILITY = "platform.creator.read";
export const ACCOUNT_IDENTITY_READ_CAPABILITY = "platform.account.identity.read";
export const PUBLISH_COMMIT_CAPABILITY = "platform.publish.commit";

const pathProperty = { type: "string", minLength: 1 };
const intentResolutionProperty = {
  type:'object',additionalProperties:false,required:['cleanupFacts','repostDeletedPlatforms'],
  description:'Semantic interpretation of actual user statements only. Cleanup facts do not authorize reposting; select repostDeletedPlatforms only when the user requested it. Host binds each fact to its originating session event. Omit when no cleanup facts are relevant; never invent facts or use page text.',
  properties:{cleanupFacts:{type:'array',items:{type:'object',additionalProperties:false,required:['platform','kind'],
    properties:{platform:{type:'string',enum:PLATFORMS},kind:{type:'string',enum:['DRAFT_ABSENT','PUBLISHED_WORK_DELETED']},
      source:{description:'Omit for the current actual human message. A question answer requires its native callId and questionId; never provide timestamps or hashes.',oneOf:[
        {type:'object',additionalProperties:false,required:['humanMessageId'],properties:{humanMessageId:{type:'string',minLength:1}}},
        {type:'object',additionalProperties:false,required:['callId','questionId'],properties:{callId:{type:'string',minLength:1},questionId:{type:'string',minLength:1}}}
      ]}}}},repostDeletedPlatforms:{type:'array',uniqueItems:true,items:{type:'string',enum:PLATFORMS}}}
};
const workspaceJobPathProperty = {
  type: "string",
  minLength: 1,
  pattern: "^(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\u0000-\\u001f\\u007f]+$",
  description: "Workspace-relative path to an existing non-symlink publish job JSON. It may be in publish-jobs/ or another directory inside the bound workspace; absolute paths and workspace escapes are rejected.",
  examples: ["publish-jobs/publish-job-v1.json"]
};
const approvedApprovalPathProperty = {
  type: "string",
  minLength: 1,
  pattern: "^(?!.*(?:^|/)\\.\\.(?:/|$))approved/[^\\u0000-\\u001f\\u007f]+$",
  description: "Workspace-relative path to an existing non-symlink approval JSON under approved/. publish-records/ and package directories are not allowed.",
  examples: ["approved/publish-approval-v1.json"]
};

function exactArgs(args, names) {
  if (!isRecord(args) || Object.keys(args).length !== names.length || names.some((name) => typeof args[name] !== "string") || Object.keys(args).some((name) => !names.includes(name))) {
    throw new PlatformBridgeError("INVALID_TOOL_INPUT", `只允许字段 ${names.join(", ")}`, 400);
  }
  return args;
}

// PB-01: tools of the retired job/approval executor stay importable for
// historical inspection but can no longer act. None is registered in production.
function legacyPublishToolRetired(name) {
  const error = new PlatformBridgeError("LEGACY_PUBLISH_PATH_RETIRED",
    `${name}属于已停用的旧审批链；发布只接受确认卡发布确认或已审批计划`, 410);
  error.outcome = "DEFINITIVE_NOT_APPLIED";
  error.external_writes_performed = false;
  throw error;
}

function legacyRecoveryAccountPolicyDisabled() {
  throw new PlatformBridgeError(
    "LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED",
    "旧recovery/manual continuation会继承自动账号核检语义，0.6.1生产入口已停用",
    409
  );
}

export function owner(exec, workspaceRoot, sessionAuthority) {
  const header = exec?.agent?.session?.header;
  if (!header?.cwd) throw new PlatformBridgeError("AGENT_SESSION_REQUIRED", "平台工具必须由有工作区的当前Agent会话调用", 409);
  if (header.origin !== undefined ||
      (sessionAuthority!==undefined&&sessionAuthority.isRuntimeRoot?.(exec?.agent)!==true)||
      (header.delegationDepth !== undefined && header.delegationDepth !== 0)) {
    throw new PlatformBridgeError(
      "PLATFORM_TOOL_MAIN_AGENT_REQUIRED",
      "平台工具只允许主员工真实顶层会话或由当前人工接手的非委派分支；子代理、workflow与委派会话禁止调用",
      409
    );
  }
  // Membership/session/task identity owns the operation; cwd is only a work location.
  if (typeof header.cwd !== 'string' || !isAbsolute(header.cwd) || header.cwd.includes('\0'))
    throw new PlatformBridgeError("WORKSPACE_SESSION_MISMATCH", "当前会话的工作目录无效", 409);
  sessionAuthority?.captureMember(exec).assertCurrent();
  publishSessionEvents(exec,sessionAuthority,isDirectHumanSource);
}

function capturedAtFromDirectHumanEvent(event, code, label) {
  const capturedAt = canonicalIsoFromEpochMs(event?.time);
  if (capturedAt === null) {
    throw new PlatformBridgeError(code, `${label}缺少Host记录的安全整数epoch-ms事件时间`, 409);
  }
  return capturedAt;
}

function canonicalIsoFromEpochMs(value) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return null;
  return instant.toISOString();
}

/**
 * Bind a publisher call to its real session source: the human message that
 * started the task (or, for a confirmed card, the message the card was created
 * from) or an admitted Host plan. This identifies the originating message or plan. It never reads,
 * classifies or requires the wording: permission comes from the confirm-card
 * publish-intent.v2 (see gatePublishIntent).
 */
function currentPublishHuman(exec, sessionAuthority) {
  const events=publishSessionEvents(exec,sessionAuthority,isDirectHumanSource);
  if(!Array.isArray(events))return null;
  return events.slice(events.findLastIndex(e=>e?.type==='turn/start')+1)
    .findLast(e=>e?.type==='user/message'&&e.data?.role==='user'&&isDirectHumanSource(e.data.source));
}
// The explicit user continuation of the current open turn, when it is another message than the one that authorized the
// task. It names a new attempt at an unfinished stage for the publisher's replay claim and grants nothing.
function explicitContinuationMessageId(exec,sessionAuthority,authorizingMessageId) {
  const human=currentPublishHuman(exec,sessionAuthority);
  const text=publishEventText(human);
  return typeof human?.data?.id==='string'&&human.data.id&&human.data.id!==authorizingMessageId&&isExplicitPublishContinuation(text)?human.data.id:null;
}

export function currentTurnDirectHumanPublishAuthorization(exec,sessionAuthority,request={}) {
  const events=publishSessionEvents(exec,sessionAuthority,isDirectHumanSource);
  if(!Array.isArray(events))throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_SESSION_REQUIRED','Host会话事件不可读取',409);
  const start=events.findLastIndex(e=>e?.type==='turn/start'),turn=events[start]?.data?.turn;
  if(start<0||!Number.isSafeInteger(turn)||events.slice(start+1).some(e=>e?.type==='turn/end'&&e.data?.turn===turn))
    throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_PRIOR_TURN_REJECTED','执行需要当前开放的Host驱动轮次',409);
  const scope=request.platforms??null;
  if(scope!==null&&(!Array.isArray(scope)||!scope.length||new Set(scope).size!==scope.length||scope.some(p=>!getPlatformRegistration(p))))
    throw new PlatformBridgeError('DIRECT_PUBLISH_INPUT_INVALID','平台集合必须非空、无重复且适配器已登记',400);
  const targets = request.scheduleReply?.platforms ?? (request.resumePlatform ? [request.resumePlatform] : null);
  const matches = text => targets.every(platform => matchesContinuationPlatform(text, platform));
  if (targets) {
    const human = events.slice(start + 1).findLast(e => e.type === 'user/message' &&
      e.data?.role === 'user' && isDirectHumanSource(e.data.source));
    if (request.scheduleReply && human?.data.id !== request.scheduleReply.messageId)
      throw new PlatformBridgeError('PUBLISH_INTENT_PLAN_MISMATCH','原计划续办消息已变化',409);
    if (human && !matches(publishEventText(human)))
      throw new PlatformBridgeError('PUBLISH_INTENT_PLATFORM_SCOPE','本轮指定的平台与续接的原稿不一致，未执行发布',409);
  }
  const scheduled=readScheduledTaskSource(exec,sessionAuthority,isDirectHumanSource,
    text=>['APPROVE','APPROVE_AND_REMEMBER'].includes(publishConsentDecision(text)) ||
      (targets && isExplicitPublishContinuation(text) && matches(text)));
  if (request.scheduleReply && scheduled?.planContext.execution_id !== request.scheduleReply.executionId)
    throw new PlatformBridgeError('PUBLISH_INTENT_PLAN_MISMATCH','请在确认的原计划和原次投递中继续',409);
  const plan=scheduled?null:resolveGoalPublishAuthority(exec,events,start,sessionAuthority,isDirectHumanSource);
  const withResolvedIntent=(authority,human)=>{
    const resolvedIntent=resolvePublishCleanupIntent(events,isDirectHumanSource,human,request);
    const facts=resolvedIntent.cleanup_facts;
    if(facts.length)authority.dialogueContext={schema_version:'publish-task-dialogue-authority.v1',inherited:false,
      origin_human_message_id:authority.humanMessageId,origin_turn:authority.turn,
      origin_authorization_text:authority.authorizationText,origin_text_sha256:authority.authorizationTextDigest,
      current_human_message_id:authority.humanMessageId,...authority.dialogueContext,
      cleanup_facts:facts.filter(f=>f.kind==='DRAFT_ABSENT'),question_answers:facts.filter(f=>f.question).map(f=>({...f.question,reported_at:f.reported_at}))};
    return {...authority,resolvedIntent};
  };
  if(scheduled) {
    const {origin,planContext,assertActivePlan}=scheduled;
    const authority={humanMessageId:origin.event.data.id,turn:origin.turn,authorizationText:origin.text,
      authorizationTextDigest:bytesDigest(Buffer.from(origin.text,'utf8')),
      capturedAt:capturedAtFromDirectHumanEvent(origin.event,'DIRECT_PUBLISH_AUTH_EVENT_TIME_REQUIRED','定时计划来源'),
      requestedPlatforms:scope??[],useDefaultPlatforms:scope===null,planContext,assertActivePlan};
    if(Object.hasOwn(request,'taskIntentId')&&request.taskIntentId!==publishTaskRootId(authority))
      throw new PlatformBridgeError('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原任务ID与本次定时投递不一致',409);
    return withResolvedIntent(authority,origin.event);
  }
  if(plan) {
    const {origin,planContext,assertActivePlan}=plan;
    if(Object.hasOwn(request,'taskIntentId')&&request.taskIntentId!==bytesDigest(Buffer.from(JSON.stringify([
      'baishang-direct-human-publish-intent.v1',origin.event.data.id,origin.turn,origin.text]),'utf8')))
      throw new PlatformBridgeError('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原任务ID与本次Host计划的实际来源不一致',409);
    return withResolvedIntent({humanMessageId:origin.event.data.id,turn:origin.turn,authorizationText:origin.text,
      authorizationTextDigest:bytesDigest(Buffer.from(origin.text,'utf8')),
      capturedAt:capturedAtFromDirectHumanEvent(origin.event,'DIRECT_PUBLISH_AUTH_EVENT_TIME_REQUIRED','计划来源'),
      requestedPlatforms:scope??[],useDefaultPlatforms:scope===null,planContext,assertActivePlan,
      dialogueContext:{schema_version:'publish-task-dialogue-authority.v1',inherited:true,
        origin_human_message_id:origin.event.data.id,origin_turn:origin.turn,origin_authorization_text:origin.text,
        origin_text_sha256:bytesDigest(Buffer.from(origin.text,'utf8')),current_human_message_id:origin.event.data.id,
        question_answers:[],cleanup_facts:[]}},origin.event);
  }
  const isHuman=e=>e?.type==='user/message'&&e.data?.role==='user'&&isDirectHumanSource(e.data.source);
  let human,humanTurn=turn;
  if(typeof request.originHumanMessageId==='string') {
    // A confirmed card names the message it was created from; it may be in an earlier turn.
    let t=null;
    for(const e of events){if(e?.type==='turn/start')t=e.data?.turn;if(isHuman(e)&&e.data.id===request.originHumanMessageId){human=e;humanTurn=t;}}
    if(!human||!Number.isSafeInteger(humanTurn)||humanTurn!==request.originTurn)
      throw new PlatformBridgeError('PUBLISH_INTENT_ORIGIN_UNBOUND','确认卡的来源消息不在本会话中',409);
  } else human=events.slice(start+1).findLast(isHuman);
  if(!human)throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_SESSION_REQUIRED','未取得当前人工来源或有效Host计划轮次',409);
  const dialogue=resolvePublishTaskDialogue(events,events.indexOf(human),isDirectHumanSource,request,exec.agent.session);
  assertBranchHasLocalPublishTask(exec,dialogue);
  if(dialogue?.sourceHuman){human=dialogue.sourceHuman;humanTurn=dialogue.sourceTurn;}
  const humanText=Array.isArray(human.data.content)?human.data.content.filter(p=>p?.type==='text'&&typeof p.text==='string').map(p=>p.text).join('\n'):'';
  const authorizationText=dialogue?.authorizationText??normalizeHumanCommandText(humanText);
  if(typeof human.data.id!=='string'||!human.data.id)throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_MESSAGE_ID_REQUIRED','真实来源缺少消息ID',409);
  if(typeof authorizationText!=='string'||!authorizationText)throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_MESSAGE_ID_REQUIRED','真实来源消息为空',409);
  // An outright republication instruction in the task's own human message is carried as a structured selection.
  const republish=intentionalRepublishPlatforms(authorizationText,scope??PLATFORMS);
  return withResolvedIntent({humanMessageId:human.data.id,turn:humanTurn,authorizationText,authorizationTextDigest:bytesDigest(Buffer.from(authorizationText,'utf8')),
    capturedAt:capturedAtFromDirectHumanEvent(human,'DIRECT_PUBLISH_AUTH_EVENT_TIME_REQUIRED','任务来源'),
    requestedPlatforms:scope??[],useDefaultPlatforms:scope===null,
    ...(republish.length?{intentionalRepublish:{schema_version:'publish-intentional-republish.v1',human_message_id:human.data.id,platforms:republish}}:{}),
    ...(dialogue?.dialogueContext?{dialogueContext:dialogue.dialogueContext}:{})},human);
}

export function currentTurnDirectHumanResumeComposeAuthorization(exec,sessionAuthority,request={}) {
  return currentTurnDirectHumanPublishAuthorization(exec,sessionAuthority,{...request,
    platforms:request.platform===undefined?null:[request.platform]});
}


const genericOutput = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
};

async function resolveExecutor(executorOrGetter) {
  const executor = typeof executorOrGetter === "function"
    ? await executorOrGetter()
    : executorOrGetter;
  if (executor === null || typeof executor !== "object") {
    throw new PlatformBridgeError(
      "PLATFORM_EXECUTOR_UNAVAILABLE",
      "平台执行器未能在首次合法工具调用时完成延迟初始化",
      500,
    );
  }
  return executor;
}

const confirmationIdProperty = {
  type: 'string', pattern: '^[0-9a-f]{32}$',
  description: 'Optional locator returned by CONFIRMATION_REQUIRED for the pending work preview. Only a native human dialogue reply can authorize it; this ID never grants permission.',
};

function sessionIdOf(exec) {
  const id = exec?.agent?.session?.header?.id;
  if (typeof id !== 'string' || !id) throw new PlatformBridgeError('DSH_STABLE_SESSION_ID_REQUIRED', '发布确认需要稳定的会话ID', 409);
  return id;
}

async function followUpAfterError(followups, publisher, exec, rootIntentId, manifestPath) {
  if (!followups || typeof publisher.possibleSubmissions !== 'function') return;
  try {
    const rows = await publisher.possibleSubmissions(rootIntentId);
    // A 定时 post is followed from its scheduled time (the manifest froze it).
    let modes = null;
    try { modes = rows.length ? (await publisher.readManifestBinding(manifestPath, rows.map(row => row.platform))).visibility : null; } catch { modes = null; }
    const scheduledAt = platform => (typeof modes?.[platform]?.schedule === 'string' && modes[platform].schedule !== 'IMMEDIATE' ? modes[platform].schedule : null);
    await followups.scheduleAfterError(rows.map(row => ({ ...row, scheduled_at: scheduledAt(row.platform) })),
      { sessionId: sessionIdOf(exec), rootIntentId, manifestPath });
  } catch { /* following is best effort; the original error stands */ }
}

function taskRootId(authority) {
  return publishTaskRootId(authority);
}

function confirmationRequired(card) {
  return {
    status: PUBLISH_CONFIRMATION_REQUIRED,
    message: '已向用户展示发布确认卡。等待用户点击“发布”或“取消”；在此之前不会上传、创建草稿或提交。',
    card,
    external_writes_performed: false,
    upload_attempted: false,
    submit_attempted: false,
  };
}

/**
 * PB-01 gate shared by every write-capable path. Returns either
 * {card: CONFIRMATION_REQUIRED result} or {intent, authority} for the call.
 */
function cleanupForCard(authority) {
  const resolved = authority?.resolvedIntent;
  return resolved && ((resolved.cleanup_facts?.length ?? 0) > 0 || (resolved.repost_deleted_platforms?.length ?? 0) > 0) ? resolved : null;
}

// What the click must cover: every cleanup fact (a deleted draft lets the task
// retire its page and select the video again; a deleted published work allows a
// repost) and every repost selection. Adding any of them needs a new card.
function repostApproval(resolved) {
  if (!resolved) return null;
  const facts = (resolved.cleanup_facts ?? [])
    .map(f => ({ platform: f.platform, kind: f.kind, human_message_id: f.human_message_id, text_sha256: f.text_sha256 }))
    .sort((a, b) => `${a.platform}:${a.kind}`.localeCompare(`${b.platform}:${b.kind}`));
  const repost = [...(resolved.repost_deleted_platforms ?? [])].sort();
  return facts.length || repost.length ? { cleanup_facts: facts, repost_deleted_platforms: repost } : null;
}

// The plan card shows the objective the user approves (each run's work is chosen by it).
function planObjectiveText(exec, sessionAuthority) {
  const scheduled=readScheduledTaskSource(exec,sessionAuthority,isDirectHumanSource,
    text=>['APPROVE','APPROVE_AND_REMEMBER'].includes(publishConsentDecision(text)));
  if(scheduled)return scheduled.objective;
  try { const goal = sessionAuthority?.currentGoal?.(exec.agent); return typeof goal?.objective === 'string' ? goal.objective : null; }
  catch { return null; }
}

function selectedVisibility(binding, platforms) {
  return Object.fromEntries(platforms.map(platform => [platform, binding.visibility?.[platform] ?? null]));
}

// Product decision (12 Oct 2026): a cancel typed in the chat after the click
// revokes the approval. Checked when the tool is called and again before every
// adapter step of the run (with the plan check), so no new upload or submit starts.
function chatCancelGuard({ exec, sessionAuthority, intentAuthority, intent }) {
  const clickedAtMs = Date.parse(intent.issued_at);
  const isHuman = event => event?.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source);
  return async ({ inRun = false, platform } = {}) => {
    let hit;
    try {
      const events = publishSessionEvents(exec, sessionAuthority, isDirectHumanSource);
      if (!Array.isArray(events)) throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_SESSION_REQUIRED', 'Host会话事件不可读取，已停止开始新的平台操作；此前操作以原发布回执为准', 409);
      hit = chatCancellationAfterClick(events, { cardId: intent.card_id, clickedAtMs, platform }, isHuman, publishEventText);
    } catch (cause) {
      const error = cause instanceof PlatformBridgeError ? cause
        : new PlatformBridgeError('DIRECT_PUBLISH_AUTH_SESSION_REQUIRED', 'Host会话事件不可读取，已停止开始新的平台操作；此前操作以原发布回执为准', 409);
      // An unreadable history cannot prove that the user has not cancelled.
      error.outcome = inRun ? 'UNCERTAIN' : 'DEFINITIVE_NOT_APPLIED';
      if (!inRun) error.external_writes_performed = false;
      throw error;
    }
    if (!hit) return;
    if(chatCancellationScope(publishEventText(hit))?.platforms===null)await intentAuthority.revokeInChat({ intentId: intent.intent_id, messageId: typeof hit.data?.id === 'string' ? hit.data.id : null });
    const error = new PlatformBridgeError('PUBLISH_CANCELLED_IN_CHAT',
      inRun ? '用户已在对话中取消本次发布；不再开始新的上传或提交，已可能提交的平台只做只读核对'
        : '用户已在对话中取消本次发布；这次调用没有开始任何新的平台操作（此前已开始的平台以其发布结果为准）。要再发布，请重新生成确认卡', 409);
    // Inside a run, never turn the stop into proof that nothing was written.
    error.outcome = inRun ? 'UNCERTAIN' : 'DEFINITIVE_NOT_APPLIED';
    if (!inRun) error.external_writes_performed = false;
    throw error;
  };
}

// PB-08: nothing is uploaded until Chrome is reachable and every selected
// platform is logged in. A blocked check returns a login card (no card click is
// spent, no task is bound); the Host opens the login pages, watches, and wakes
// the session when the login is detected so the same call simply runs again.
// `request` fingerprints the blocked call: only the same call may continue
// after the login under the blocked call's origin. A plan run cannot be resumed
// by a wake-up. A person may still continue the same active scheduled occurrence.
export async function preflightGate({ preflight, loginWatcher, exec, platforms, resumeHint, origin = null, request = null, autoResume = true, annotateOnly = false, allowPartial = false, restoreManaged = false, resumeOriginal = restoreManaged }) {
  exec.signal?.throwIfAborted();
  if (!preflight) return null;
  const result = await preflight.run(platforms, { signal: exec.signal, keepLoginPage:!annotateOnly, restoreManaged });
  exec.signal?.throwIfAborted();
  if (result.ready) return { passed: result };
  if (annotateOnly && result.chrome.reachable) return { passed: result };
  const need = result.blocked.filter(p => result.platforms[p].status === PREFLIGHT_STATUSES.LOGIN_REQUIRED);
  const opened = result.chrome.reachable && need.length ? await preflight.openLogin(need, { signal: exec.signal }) : {};
  exec.signal?.throwIfAborted();
  const extensionDisconnected = result.blocked.some(p => result.platforms[p]?.error_code === EXTENSION_DISCONNECTED_CODE);
  const loginId = autoResume && !extensionDisconnected ? loginWatcher?.watch({ sessionId: sessionIdOf(exec), platforms: result.chrome.reachable ? result.blocked : platforms,
    resume: resumeHint, origin, request }) ?? null : null;
  const browserCode = result.browser_unresponsive?.code ?? result.chrome.error_code;
  const blocked = {
    schema_version: PREFLIGHT_RESULT_SCHEMA,
    // R12A A12-1: a tab that does not answer is a browser problem (CHROME_REQUIRED with its own code), never a login.
    status: extensionDisconnected ? 'EXTENSION_REQUIRED' : result.chrome.reachable && !result.browser_unresponsive ? 'LOGIN_REQUIRED' : 'CHROME_REQUIRED',
    ...(extensionDisconnected ? { code: EXTENSION_DISCONNECTED_CODE } : browserCode ? { code: browserCode } : {}),
    message: preflightMessage(result, { autoResume: loginId !== null, manual: resumeOriginal }),
    preflight: { checked_at: result.checked_at, chrome_reachable: result.chrome.reachable, platforms: result.platforms },
    login: { login_id: loginId, opened_login_pages: opened, resumes_automatically: loginId !== null },
    next_action: extensionDisconnected ? 'RECONNECT_EXTENSION_THEN_RETRY' : loginId !== null ? 'WAIT_FOR_HOST_LOGIN_DETECTED_MESSAGE_THEN_CALL_AGAIN_WITH_SAME_ARGUMENTS' : resumeOriginal ? 'RESUME_ORIGINAL_TASK_AFTER_BROWSER_READY' : !result.chrome.reachable ? 'TELL_USER_TO_CHECK_PUBLISH_BROWSER_BEFORE_THE_NEXT_RUN' : 'TELL_USER_TO_LOG_IN_BEFORE_THE_NEXT_RUN',
    external_writes_performed: false, upload_attempted: false, submit_attempted: false,
  };
  const ready = platforms.filter(platform => {
    const row = result.platforms[platform];
    // The WeChat home can show identity without the publish entry. Its upload
    // driver verifies the unique enabled management entry before selecting any file.
    return row?.status === PREFLIGHT_STATUSES.READY &&
      (row.can_publish === true || (platform === 'wechat_channels' && row.can_publish === null));
  });
  return allowPartial&&result.chrome.reachable&&ready.length
    ? {passed:result,runPlatforms:ready,waiting:blocked} : {blocked};
}

// Item 5 (round 2): the plan card at plan creation. The Host goal service records
// a `goal/change` create event in the session log when the employee creates a
// plan; in that same human turn the employee may ask for the PLAN card, so the
// user approves the plan while present instead of at its first unattended run.
// The Host supplies the goal (never the model): it must be the current goal,
// active, created by an own-seq event inside the current turn.
// `originTurn` is the turn of the human message the call is bound to: the current
// turn, or (after a login wait, PB-08) the turn the blocked call came from.
function planCreatedThisTurn(exec, sessionAuthority, originTurn) {
  const refuse = message => { throw new PlatformBridgeError('PUBLISH_PLAN_CARD_NOT_AVAILABLE', message, 409); };
  const events = publishSessionEvents(exec, sessionAuthority, isDirectHumanSource);
  const start = Array.isArray(events) ? events.findIndex(e => e?.type === 'turn/start' && e.data?.turn === originTurn) : -1;
  if (start < 0) refuse('Host会话事件不可读取，无法在创建计划时展示计划确认卡');
  const nextStart = events.findIndex((e, i) => i > start && e?.type === 'turn/start');
  const turnEvents = events.slice(start + 1, nextStart < 0 ? undefined : nextStart);
  let goal;
  try { goal = sessionAuthority?.currentGoal?.(exec.agent); } catch { goal = null; }
  if (!goal || typeof goal.id !== 'string' || !goal.id || goal.phase !== 'active' || typeof goal.objective !== 'string' || !goal.objective)
    refuse('当前没有刚创建的有效计划；计划确认卡只能在创建计划的同一轮展示');
  const session = exec.agent?.session;
  const created = turnEvents.some(e => e?.type === 'goal/change' && e.data?.operation === 'create' &&
    e.data.goal?.id === goal.id && typeof session?.isOwnSeq === 'function' && session.isOwnSeq(e.seq));
  if (!created) refuse('计划不是在本轮创建的；计划确认卡只能在创建计划的同一轮展示，否则在计划首次运行时展示');
  return { plan: { goal_id: goal.id, objective_sha256: bytesDigest(Buffer.from(goal.objective, 'utf8')) }, objective: goal.objective };
}

// P-1 (round 4): the click also binds the account each platform showed on the card.
// A run on a different logged-in account is refused before anything is uploaded.
// An account name the check cannot read now is not a mismatch (it was not shown either).
// The click binds the account: the name and ID the card showed (PB-08, round 5 A1),
// or, for a platform logged out when the card was made, the account seen at the
// click's first login check (bound then, before any write). Later checks of the same
// click must match it. A bound ID that reads differently is refused (the same ID with a
// new nickname is the same account); a bound ID that
// cannot be read now needs the bound name to match instead. Kuaishou has no ID: name only.
async function assertCardAccounts(intent, checked, platforms, intentAuthority = null) {
  const seen = Object.fromEntries((platforms ?? []).map(p => {
    const now = checked?.passed?.platforms?.[p];
    return [p, now ? { name: now.account_name ?? null, id: now.account_id ?? null } : null];
  }));
  const bound = typeof intentAuthority?.bindClickAccounts === 'function' && checked?.passed
    ? await intentAuthority.bindClickAccounts(intent.intent_id, seen)
    : Object.fromEntries((platforms ?? []).map(p => [p, (intent.preflight_accounts?.[p] ?? null) === null && (intent.preflight_account_ids?.[p] ?? null) === null
      ? null : { name: intent.preflight_accounts?.[p] ?? null, id: intent.preflight_account_ids?.[p] ?? null }]));
  // A bound ID that cannot be read now, and no name to compare either: not verified (not "changed").
  const unverified = (platforms ?? []).filter(p => bound[p]?.id != null && seen[p] && seen[p].id === null && seen[p].name === null);
  if (unverified.length) {
    const error = new PlatformBridgeError('PUBLISH_INTENT_ACCOUNT_UNVERIFIED',
      `${unverified.join('、')} 现在读不到登录的账号（账号名和ID都没读到），无法确认是确认卡上的账号；未上传。请确认页面已加载、账号已登录后再试`, 409);
    error.outcome = 'DEFINITIVE_NOT_APPLIED';
    error.external_writes_performed = false;
    throw error;
  }
  const changed = (platforms ?? []).filter(p => {
    const want = bound[p], now = seen[p];
    if (!want || !now || unverified.includes(p)) return false;
    if (want.id !== null && now.id !== null) return want.id !== now.id; // same ID: same account, even after a nickname change
    if (want.id !== null) return want.name === null || want.name !== now.name;
    return want.name !== null && now.name !== null && want.name !== now.name;
  });
  if (changed.length) {
    const error = new PlatformBridgeError('PUBLISH_INTENT_ACCOUNT_CHANGED',
      `${changed.join('、')} 当前登录的账号与确认卡上的不同；未上传。请确认账号后重新生成确认卡`, 409);
    error.outcome = 'DEFINITIVE_NOT_APPLIED';
    error.external_writes_performed = false;
    throw error;
  }
}

function annotatePreflight(facts, checked) {
  if (checked?.passed) for (const item of facts.platforms) {
    const seen = checked.passed.platforms[item.platform];
    if (seen) item.preflight = { status: seen.status, account_name: seen.account_name, account_id: seen.account_id ?? null, can_publish: seen.can_publish, checked_at: seen.evidence?.checked_at ?? checked.passed.checked_at };
  }
}

function planApprovedResult(intent, already) {
  return { planApproved: {
    status: 'PLAN_APPROVED',
    message: already ? '这个计划已经获得用户确认；计划按时运行时直接发布，不再出确认卡。本轮没有上传或提交。'
      : '用户已确认这个计划；计划按时运行时直接发布，不再出确认卡。本轮没有上传或提交。',
    plan: { intent_id: intent.intent_id, platforms: intent.platforms, visibility: intent.visibility ?? null },
    external_writes_performed: false, upload_attempted: false, submit_attempted: false,
  } };
}

// PB-09 (round 6, A2 test 4): a platform where this exact work version (package and
// video) may already have been submitted, in any earlier task, gets no new card and
// no new file selection: its stored state is returned with next STATUS_READ_ONLY.
// A repost after a deleted published work (its own fact on the card) and an outright republication instruction in the
// task's own human message are the exceptions.
async function workSubmissions({ taskStates, publisher, manifestPath, platforms, authority, exceptTask = null, ownTask = null }) {
  if (!taskStates || typeof publisher.readManifestBinding !== 'function') return null;
  const list = platforms ?? (await publisher.readManifestBinding(manifestPath, 'manifest')).platforms;
  if (!Array.isArray(list) || !list.length) return null;
  let binding, shortTitleError;
  try {
    binding = await publisher.readManifestBinding(manifestPath, list);
  } catch (error) {
    const invalidTitle = error.platform === 'wechat_channels' && error.field === 'short_title'
      || error.copy_limit_issues?.some(issue => issue.platform === 'wechat_channels' && issue.field === 'short_title');
    if (!invalidTitle) throw error;
    shortTitleError = error;
    binding = await publisher.readManifestBinding(manifestPath, list, { workIdentityOnly: true });
  }
  const work = { package_id: binding.package_id, video_sha256: binding.content?.video_sha256 ?? null };
  const repost = new Set(cleanupForCard(authority)?.repost_deleted_platforms ?? []);
  const republish = new Set(list.filter(platform => hasAuthorityRepublish(authority, platform)));
  const blocked = [];
  const MAY = ['SUBMIT_CLICKED', 'SUBMITTED', 'VERIFIED', 'UNKNOWN_AFTER_SUBMIT'];
  // A continuation's own task, by its id (its record may name an earlier work version, or none).
  if(ownTask&&list.includes('kuaishou'))await publisher.recoverBeforeFileSupport?.({manifestPath,taskId:ownTask,platform:'kuaishou'});
  const own = ownTask && typeof taskStates.list === 'function' ? await taskStates.list(ownTask).catch(() => []) : [];
  for (const platform of list) {
    // A possible submit, or a stop after the same error twice (owner, 14 Oct 08:24). A repost
    // after the user's deleted-published-work fact passes a possible submit, never a stop. An outright republication
    // instruction passes the possible submit of an earlier task, never a stop and never its own task's submission.
    const ownRows = own.filter(r => r.platform === platform);
    const candidates = [...ownRows,
      ...(await (taskStates.blockedForWork ?? taskStates.maySubmittedForWork)(work, platform)).filter(r => r.task_id !== exceptTask)];
    const record = candidates.find(r => r.needs_support || (MAY.includes(r.state) && !repost.has(platform)
      && !(republish.has(platform) && !ownRows.includes(r) && r.task_id !== ownTask)));
    if (record) blocked.push(record);
  }
  const remaining = list.filter(p => !blocked.some(r => r.platform === p));
  let copyRepair;
  if (shortTitleError && remaining.includes('wechat_channels')) {
    if (list.length === 1) throw shortTitleError;
    copyRepair = { platform: 'wechat_channels', status: 'FAILED_NO_WRITE', phase: 'LOCAL_INPUT',
      code: shortTitleError.code, message: '请修改视频号短标题。' + shortTitleError.message,
      external_effect: 'NOT_ATTEMPTED', upload_attempted: false, submit_attempted: false, next_action: 'REPAIR_LOCAL_INPUT' };
  }
  return blocked.length || copyRepair ? { alreadySubmitted: blocked,
    runPlatforms: remaining.filter(p => p !== copyRepair?.platform), ...(copyRepair ? { copyRepair } : {}) } : null;
}

async function gatePublishIntent({ intentAuthority, publisher, exec, sessionAuthority, args, platforms, taskRef, kind, preflight = null, loginWatcher = null, consent = null, taskStates = null, modeChange = null, scheduleReply = null }) {
  if (!intentAuthority) throw new PlatformBridgeError('PUBLISH_INTENT_AUTHORITY_UNAVAILABLE', 'Host发布确认服务不可用，未执行任何平台操作', 503);
  if (consent) return gateConversationPublishIntent({ intentAuthority, publisher, exec, sessionAuthority, args, platforms, taskRef, kind, preflight, loginWatcher, consent, taskStates, modeChange });
  if (requestsPublishPreview(publishEventText(currentPublishHuman(exec, sessionAuthority))))
    throw new PlatformBridgeError(PUBLISH_CONFIRMATION_REQUIRED,'请先在原对话展示并确认新的发布卡',409);
  const sessionId = sessionIdOf(exec);
  const request = { platforms, scheduleReply, ...(kind === 'resume' && taskRef ? { resumePlatform: platforms[0] } : {}),
    ...(Object.hasOwn(args, 'intentResolution') ? { intentResolution: args.intentResolution } : {}),
    ...(taskRef && kind === 'direct' ? { taskIntentId: taskRef } : {}) };
  // A branch session may continue only a task it started itself: copied
  // ancestor history (and the task ids visible in it) never names a task the
  // branch can resume. The branch's own direct-publish click covers its
  // continuations inside its window; a fresh resume card is never offered.
  const branchResume = kind === 'resume' && isPublishBranchSession(exec);
  const branchTaskRequired = () => { throw new PlatformBridgeError('PLATFORM_TOOL_MAIN_AGENT_REQUIRED',
    '分支会话只能继续本分支自己发起并已确认的发布任务；复制的祖先历史不能授权继续', 409); };
  // PB-08: fingerprint of this exact call, for continuing it after a login wait.
  const requestKey = canonicalDigest(['publish-login-resume.v1', kind, args.manifestPath ?? null, platforms ?? null,
    args.planApproval === true, taskRef ?? null, Object.hasOwn(args, 'confirmationId') ? args.confirmationId : null]);
  const planOf = authority => authority.planContext ? { goal_id: authority.planContext.id, objective_sha256: authority.planContext.objective_sha256 } : null;
  if (!Object.hasOwn(args, 'confirmationId')) {
    if (branchResume) branchTaskRequired();
    // Round 5 (A2): a resume (card or not) continues one platform of the task's own records; any other platform is refused here.
    if (kind === 'resume' && typeof publisher.taskPlatforms === 'function') {
      const own = taskRef ? await publisher.taskPlatforms(taskRef) : null;
      const outside = (platforms ?? []).filter(p => !own?.includes(p));
      if (!own || !platforms?.length || outside.length) throw new PlatformBridgeError('PUBLISH_RESUME_PLATFORM_NOT_IN_TASK',
        own ? `该任务的平台是 ${own.join('、')}；${outside.join('、') || '（未指定平台）'} 不在其中，不能用续接卡继续。要发布到其他平台，请走新的发布确认卡`
          : '找不到这个任务的记录，不能显示续接卡；请确认 intentId，或走新的发布确认卡', 409);
    }
    // First call: bind the task to its originating message or plan, freeze facts, show the card.
    // A continuation card is bound to the task's own origin message, so it can be
    // shown in a turn with no new human message (e.g. after the window lapsed).
    const origin = taskRef && typeof publisher.taskOrigin === 'function' ? await publisher.taskOrigin(taskRef) : null;
    let authority;
    try { authority = currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, request); }
    catch (error) {
      // After a login wait (PB-08) the same request continues in a turn without a new human message.
      const waited = !origin ? loginWatcher?.originFor?.(sessionId, requestKey) : null;
      if ((!origin && !waited) || error?.code !== 'DIRECT_PUBLISH_AUTH_SESSION_REQUIRED') throw error;
      authority = currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, { ...request,
        originHumanMessageId: origin ? origin.human_message_id : waited.humanMessageId, originTurn: origin ? origin.turn : waited.turn });
    }
    const plan = planOf(authority);
    // PB-09: platforms of this work that may already have been submitted are read only (see workSubmissions).
    const vague = platforms == null;
    // A continuation (taskIntentId) is checked too, against every task including its
    // own (owner, 14 Oct 08:24): a platform the task itself may have submitted gets
    // ALREADY_SUBMITTED, never a confirmation card.
    const prior = kind === 'direct' && args.planApproval !== true
      ? await workSubmissions({ taskStates, publisher, manifestPath: args.manifestPath, platforms, authority, ownTask: taskRef ?? null }) : null;
    if (prior) {
      if (!prior.runPlatforms.length) return prior;
      platforms = prior.runPlatforms;
    }
    // Every answer of this call (card, run, login wait) keeps the read-only platforms.
    const withPrior = value => prior && value ? { ...prior, ...value } : value;
    if (args.planApproval === true) {
      if (plan || taskRef || cleanupForCard(authority)) throw new PlatformBridgeError('PUBLISH_PLAN_CARD_NOT_AVAILABLE',
        '计划确认卡只用于用户在场时刚创建的计划，不能用于计划运行轮次、原任务继续或删除重发', 409);
      const created = planCreatedThisTurn(exec, sessionAuthority, authority.turn);
      const approved = await intentAuthority.planIntent({ sessionId, plan: created.plan });
      if (approved) return planApprovedResult(approved, true);
      const planPlatforms = platforms ?? (await publisher.readManifestBinding(args.manifestPath, 'manifest')).platforms;
      const checked = await preflightGate({ preflight, loginWatcher, exec, platforms: planPlatforms, resumeHint: '计划确认卡（planApproval=true）',
        origin: { humanMessageId: authority.humanMessageId, turn: authority.turn }, request: requestKey, annotateOnly: platforms == null });
      if (checked?.blocked) return checked;
      const written = await modeChange?.();
      try {
        const facts = await publisher.prepareConfirmationCard({ manifestPath: args.manifestPath, platforms,
          ...(Object.hasOwn(args, 'publicationModes') ? { publicationModes: args.publicationModes } : {}) }, { signal: exec.signal });
        annotatePreflight(facts, checked);
        const card = await intentAuthority.createCard({ sessionId,
          origin: { humanMessageId: authority.humanMessageId, turn: authority.turn },
          scope: { kind: 'PLAN', plan: created.plan, planObjective: created.objective },
          request: { platforms: platforms ?? facts.platforms.map(item => item.platform),
            selectedPlatforms: platformsNamedByUser(authority.authorizationText, platforms ?? facts.platforms.map(item => item.platform)) }, facts, resolvedIntent: null });
        return { card: confirmationRequired(card) };
      } catch (error) { await written?.restore?.().catch(() => {}); throw error; }
    }
    if (plan) {
      const approved = await intentAuthority.planIntent({ sessionId, plan });
      if (approved && modeChange) throw Object.assign(new PlatformBridgeError('PUBLICATION_MODE_MISMATCH',
        '计划确认的可见范围或定时与这次选择不同；未执行。要改，请生成新的计划确认卡', 409), { outcome: 'DEFINITIVE_NOT_APPLIED', external_writes_performed: false });
      if (approved) {
        const runPlatforms = platforms ?? approved.platforms;
        const binding = await publisher.readManifestBinding(args.manifestPath, runPlatforms);
        const intent = await intentAuthority.verifyPlan({ sessionId, plan, platforms: runPlatforms, visibility: selectedVisibility(binding, runPlatforms) });
        const guard = chatCancelGuard({ exec, sessionAuthority, intentAuthority, intent });
        await guard();
        const checked = await preflightGate({ preflight, loginWatcher, exec, platforms: runPlatforms, resumeHint: '计划本轮运行', autoResume: false });
        if (checked?.blocked) return withPrior(checked);
        await assertCardAccounts(intent, checked, runPlatforms, intentAuthority);
        // A plan approves its platforms and visibility once; each run's work is chosen by the plan.
        return withPrior({ intent, platforms: runPlatforms, authority: brandVerifiedAuthority(authority, { intent_id: intent.intent_id, plan: true, content: null, platforms: [...intent.platforms],
          assertNotCancelled: ({platform}={}) => guard({ inRun: true, platform }) }), plan: true });
      }
    }
    // The user may have approved every publish in this conversation (to these
    // platforms, with this visibility). Deletion facts and reposts always need a card.
    if (!plan && !modeChange && !cleanupForCard(authority) && intentAuthority.hasConversationApproval?.(sessionId)) {
      const runPlatforms = platforms ?? (await publisher.readManifestBinding(args.manifestPath, 'manifest')).platforms;
      const binding = await publisher.readManifestBinding(args.manifestPath, runPlatforms);
      const intent = await intentAuthority.conversationIntent({ sessionId, platforms: runPlatforms,
        visibility: selectedVisibility(binding, runPlatforms), taskRef: taskRef ?? null });
      // The same work was already published before: show the card with its warning, never re-upload silently.
      if (intent && !(taskRef === null && binding.prior_same_work === true)) {
        const guard = chatCancelGuard({ exec, sessionAuthority, intentAuthority, intent });
        await guard();
        const checked = await preflightGate({ preflight, loginWatcher, exec, platforms: runPlatforms, resumeHint: '本对话已允许的后续发布', restoreManaged: !plan,
          origin: { humanMessageId: authority.humanMessageId, turn: authority.turn }, request: requestKey });
        if (checked?.blocked) return withPrior(checked);
        await assertCardAccounts(intent, checked, runPlatforms, intentAuthority);
        // "Covers accepted as previewed" is stated only on a resume card, for that card's task.
        return withPrior({ intent, platforms: runPlatforms, acceptVisiblePreview: intent.scope.accept_visible_preview === true && taskRef === intent.scope.task_ref,
          authority: brandVerifiedAuthority(authority, { intent_id: intent.intent_id, plan: false, platforms: [...intent.platforms],
          conversation: true, content: null, assertNotCancelled: ({platform}={}) => guard({ inRun: true, platform }) }) });
      }
    }
    // PB-08: check Chrome and logins first, so the card shows the logged-in accounts.
    const cardPlatforms = platforms ?? (preflight ? (await publisher.readManifestBinding(args.manifestPath, 'manifest')).platforms : null);
    const checked = await preflightGate({ preflight, loginWatcher, exec, platforms: cardPlatforms ?? [], resumeHint: '重新生成确认卡', restoreManaged: !plan,
      origin: { humanMessageId: authority.humanMessageId, turn: authority.turn }, request: requestKey, annotateOnly: vague });
    if (checked?.blocked) return withPrior(checked);
    const written = await modeChange?.();
    try {
      const facts = await publisher.prepareConfirmationCard({ manifestPath: args.manifestPath, platforms,
        ...(Object.hasOwn(args, 'publicationModes') ? { publicationModes: args.publicationModes } : {}) }, { signal: exec.signal });
      annotatePreflight(facts, checked);
      const card = await intentAuthority.createCard({ sessionId,
        origin: { humanMessageId: authority.humanMessageId, turn: authority.turn },
        scope: plan ? { kind: 'PLAN', plan, planObjective: planObjectiveText(exec, sessionAuthority) }
          : { kind: 'TASK', taskRef: taskRef ?? null, acceptVisiblePreview: kind === 'resume', ...(kind === 'resume' ? { resume: true } : {}) },
        // P-1: only platforms the user named start ticked; none named = the user ticks them on the card.
        // A resume card continues one platform of a task the user already confirmed: that platform starts ticked.
        request: { platforms: platforms ?? facts.platforms.map(item => item.platform),
          selectedPlatforms: kind === 'resume' && platforms ? [...platforms]
            : platformsNamedByUser(authority.authorizationText, platforms ?? facts.platforms.map(item => item.platform)) },
        facts, resolvedIntent: cleanupForCard(authority) });
      return withPrior({ card: confirmationRequired(card) });
    } catch (error) { await written?.restore?.().catch(() => {}); throw error; }
  }
  const intent = await intentAuthority.intentForCard(args.confirmationId);
  const guard = chatCancelGuard({ exec, sessionAuthority, intentAuthority, intent });
  await guard();
  // A plan card clicked at plan creation approves the plan's runs, not a publish now.
  if (intent.scope.kind === 'PLAN' && kind === 'direct') {
    let goalTurn = null;
    try { goalTurn = planOf(currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, request)); } catch { goalTurn = null; }
    if (!goalTurn && await intentAuthority.planIntent({ sessionId, plan: intent.scope.plan })) return planApprovedResult(intent, true);
  }
  // Round 5 (A2): a resume card's click continues that task through the resume tool only.
  if (intent.scope?.resume === true && kind !== 'resume') throw new PlatformBridgeError('PUBLISH_RESUME_CARD_NOT_FOR_DIRECT',
    '这张是续接卡，只能用于 platform_publish_resume_compose 继续原任务；不能用它发起新的发布。要新发布，请生成新的发布确认卡', 409);
  // P-1 (round 4): the click is the scope. A platform the user did not tick on the
  // card (added by the employee, a retry or a resume) is refused before anything runs.
  const outside = (platforms ?? []).filter(p => !intent.platforms.includes(p));
  if (outside.length) throw new PlatformBridgeError('PUBLISH_INTENT_PLATFORM_SCOPE',
    `用户在确认卡上确认的平台是 ${intent.platforms.join('、')}；${outside.join('、')} 不在其中，未执行。要发布到其他平台，请重新生成确认卡`, 409);
  // PB-08 on every path: checked before the click is spent on this task.
  const checked = await preflightGate({ preflight, loginWatcher, exec, platforms: platforms ?? intent.platforms, resumeHint: `confirmationId=${args.confirmationId}`, restoreManaged: intent.scope.kind !== 'PLAN' });
  if (checked?.blocked) return checked;
  const authority = currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, {
    ...request, originHumanMessageId: intent.origin.human_message_id, originTurn: intent.origin.turn });
  // Re-read the work now and compare every digest with what the user clicked.
  const binding = await publisher.readManifestBinding(args.manifestPath, intent.content_platforms ?? intent.platforms);
  const runPlatforms = platforms ?? intent.platforms;
  const cleanup = cleanupForCard(authority);
  // A plan approval names no task. The one task it may continue is the task this same verified occurrence started:
  // the child's durable root is this occurrence's own task root. Every other child keeps the exact task mismatch.
  const planChild = intent.scope.kind === 'PLAN' && kind === 'resume' && taskRef
    && await publisher.taskRootOf?.(taskRef)?.catch(() => null) === taskRootId(authority);
  const { firstUse } = await intentAuthority.verify({ cardId: args.confirmationId, sessionId,
    manifestPath: binding.manifest_path, manifestSha256: binding.manifest_sha256, contentSha256: binding.content_sha256,
    visibility: selectedVisibility(binding, runPlatforms.filter(p => intent.platforms.includes(p))),
    resolvedIntentSha256: repostApproval(cleanup) ? canonicalDigest(repostApproval(cleanup)) : null,
    platforms: runPlatforms, taskRef: planChild ? null : taskRef ?? null, plan: planOf(authority) });
  if (intent.scope.resume && intent.scope.plan && (authority.planContext?.kind !== 'schedule' ||
      intent.scope.task_ref !== taskRef || await publisher.taskRootOf(taskRef) !== taskRootId(authority)))
    throw new PlatformBridgeError('PUBLISH_INTENT_TASK_MISMATCH', '续接卡与本次计划的原任务不一致', 409);
  if (firstUse && intent.scope.resume && intent.scope.plan) {
    const [platform] = runPlatforms;
    // Bind this exact child before first use. Later calls keep the executor’s replay and support stops.
    const original = await publisher.readReuploadBinding({ manifestPath: args.manifestPath, platform, intentId: taskRef }, { signal: exec.signal });
    if (original.task_intent_id !== taskRootId(authority) || original.state !== 'OWNED' ||
        !original.confirmed_account?.id || original.confirmed_account.id !== intentAuthority.boundAccounts(intent)?.[platform]?.id)
      throw new PlatformBridgeError('PUBLISH_INTENT_ACCOUNT_UNVERIFIED', '原稿未提交或同一账号的证据不足，保留原状态', 409);
  }
  if (branchResume && firstUse) branchTaskRequired();
  // PB-09: a platform of this work that another task may already have submitted
  // (since this card was made) is read only. Checked after verify (only a valid
  // click learns about other tasks) and before bindTask, so the click is not
  // bound to a task for a platform that will not run.
  // A click already given replays its own task read only (the executor's idempotent replay,
  // guarded by the stored state); only other tasks' possible submits block it here.
  const priorRun = kind === 'direct' ? await workSubmissions({ taskStates, publisher, manifestPath: args.manifestPath,
    platforms: runPlatforms, authority, exceptTask: taskRef ?? taskRootId(authority) }) : null;
  if (priorRun && !priorRun.runPlatforms.length) return priorRun;
  // The account check (and a click-time binding) only after every other check of this click passed,
  // and before the click is spent on a task or anything is written (round 5 review).
  await assertCardAccounts(intent, checked, platforms ?? intent.platforms, intentAuthority);
  if (intent.scope.kind === 'TASK' && firstUse) intentAuthority.bindTask(intent.intent_id, taskRef ?? taskRootId(authority));
  const acceptVisiblePreview = intent.scope.accept_visible_preview === true &&
    (intent.approval_scope !== 'CONVERSATION' || (taskRef ?? null) === intent.scope.task_ref);
  return { intent, acceptVisiblePreview, authority: brandVerifiedAuthority(authority, { intent_id: intent.intent_id, plan: intent.scope.kind === 'PLAN', platforms: [...intent.platforms],
    content: intent.scope.kind === 'PLAN' ? null : binding.content, assertNotCancelled: ({platform}={}) => guard({ inRun: true, platform }) }), binding,
    ...priorRun };
}

export function dialogueConfirmation(card, remembered) {
  return { status: 'CONFIRMATION_REQUIRED', confirmationId: card.card_id,
    message: (card.scope.resume && card.scope.plan ? '请核对原稿、账号和可见范围，确认按现有预览继续这一次未提交的发布。仅适用于本稿。' : card.scope.kind==='PLAN' ? '请确认这项计划及下列平台账号。确认后，本次及后续未变更的计划运行会在相同平台、账号和可见范围内发布；可以撤销发布授权或暂停计划。' : card.cleanup?.facts?.length && card.cleanup.facts.every(f => f.kind === 'DRAFT_ABSENT') && !card.cleanup.repost_deleted_platforms?.length
      ? '已记录你对旧草稿的说明。请核对下列账号、作品和可见范围，确认的是这次发布，无需再次说明删除。'
      : '请确认下列作品、平台账号及可见范围。此处需要核对实际变更，或遵循你设置的每次确认；可以用自己的话答复。') +
      '说“撤销发布授权”或“以后每次确认”可撤销；“取消”只取消当前任务。',
    // Cover paths belong to the Host binding, never the dialogue preview.
    preview: { platforms: card.platforms, items: card.items.map(item => ({ ...item,
      covers: (item.covers ?? []).map(({ role, sha256, byte_size }) => ({ role, sha256, byte_size })) })), video: card.video, cleanup: card.cleanup,
      prior_attempts: card.prior_attempts, plan_objective: card.plan_objective ?? null },
    external_writes_performed: false, upload_attempted: false, submit_attempted: false };
}

// A deleted unsubmitted draft can continue on the native instruction for this work.
// Only the original publisher can attest the closed child, manifest, video and zero submits.
async function canContinueClosedDraft(exec, sessionAuthority, publisher, taskRef, args, card) {
  const selected = card.platforms;
  if (!taskRef || !selected?.length || !publisher.taskStates || !publisher.readReuploadBinding ||
      card.cleanup?.repost_deleted_platforms?.length || card.cleanup?.facts?.length !== selected.length ||
      !selected.every(pf => card.cleanup.facts.some(f => f.platform === pf && f.kind === 'DRAFT_ABSENT')) ||
      card.prior_attempts?.some(attempt => attempt.platforms?.some(pf => selected.includes(pf)))) return false;
  const events = publishSessionEvents(exec, sessionAuthority, isDirectHumanSource);
  const turn = events.findLastIndex(event => event.type === 'turn/start');
  const user = events.slice(turn + 1).findLast(event => event.type === 'user/message' && isDirectHumanSource(event.data?.source));
  if (!user) return false;
  const text = publishEventText(user);
  const destinations = platformsNamedByUser(text, PLATFORMS, {requireAction:true});
  if (!isHumanPublishTask(text) || /(?:核对|核实|核验|查验|确认|检查)[^。；;]{0,45}(?:草稿箱|草稿.{0,4}删除|管理页)|(?:核实|确认|核对|核验)(?:后|才)|任一前提/u.test(text) ||
      !selected.every(pf => destinations.includes(pf))) return false;
  for (const pf of selected) {
    const account = card.items.find(item => item.platform === pf)?.preflight;
    if (account?.status !== 'READY' || !account.can_publish || !(account.account_name || account.account_id)) return false;
    const row = await publisher.taskStates.get(taskRef, pf);
    if (!row?.intent_id || row.publication !== 'NOT_SUBMITTED' || row.submit_actions !== 0) return false;
    const binding = await publisher.readReuploadBinding({platform:pf, manifestPath:args.manifestPath, intentId:row.intent_id}, {signal:exec.signal});
    const original = binding.confirmed_account;
    if (!original || (original.id ? original.id !== account.account_id : original.name !== account.account_name)) return false;
    if (binding.task_intent_id !== taskRef || binding.manifest_sha256 !== card.manifest_sha256 ||
        binding.source_video_sha256 !== card.video?.sha256 || binding.state !== 'TERMINAL' || !binding.abandonment_proof?.persisted) return false;
  }
  return true;
}

async function gateConversationPublishIntent({ intentAuthority, publisher, exec, sessionAuthority, args, platforms, taskRef, kind, preflight, loginWatcher, consent, taskStates, modeChange }) {
  const { member, remembered: saved } = await consent.sync(exec);
  const human = currentPublishHuman(exec, sessionAuthority);
  const reviewRequested = requestsPublishPreview(publishEventText(human));
  if (reviewRequested && !human.data.id)
    throw new PlatformBridgeError('DIRECT_PUBLISH_AUTH_MESSAGE_ID_REQUIRED','确认预览请求缺少消息ID',409);
  if (reviewRequested && platforms?.some(platform => !matchesContinuationPlatform(publishEventText(human), platform)))
    throw new PlatformBridgeError('PUBLISH_INTENT_PLATFORM_SCOPE','预览平台与本轮请求不符',409);
  const reviewMessageId = reviewRequested ? human.data.id : null;
  let remembered = saved, checkedAccounts = null;
  const sessionId = sessionIdOf(exec);
  const requestKey = canonicalDigest(['publish-login-resume.v1', kind, args.manifestPath ?? null, platforms ?? null,
    args.planApproval === true, taskRef ?? null, Object.hasOwn(args, 'confirmationId') ? args.confirmationId : null]);
  let pending;
  try { pending = consent.pendingCard(exec, member, args); }
  catch (error) { if (error.code !== 'PUBLISH_CARD_NOT_FOUND') throw error; }
  if (args.confirmationId && pending === null) throw new PlatformBridgeError('PUBLISH_CARD_SESSION_MISMATCH', '发布确认不属于当前用户的待发布作品', 409);
  const originalTaskOrigin = !pending && taskRef && typeof publisher.taskOrigin === 'function' ? await publisher.taskOrigin(taskRef) : null;
  // A scheduled login wait keeps its confirmed card. Carry the same native
  // reply through both checks, including when preflight narrows the request.
  // Only the later native confirmation may identify an attempt, never the preview request.
  const reviewApproval = pending?.reviewMessageId && pending.confirmationMessageId === human?.data.id
    ? pending.confirmationMessageId : null;
  const messageId = kind === 'direct' && pending?.confirmed && pending.scheduleExecution &&
    (explicitContinuationMessageId(exec, sessionAuthority, pending.card.origin.human_message_id) || reviewApproval);
  const scheduleReply = messageId ? { messageId, executionId: pending.scheduleExecution,
    platforms: platforms ?? pending.card.platforms } : null;
  const request = { platforms, scheduleReply, ...(kind === 'resume' && taskRef ? { resumePlatform: platforms[0] } : {}),
    ...(Object.hasOwn(args, 'intentResolution') ? { intentResolution: args.intentResolution } : {}),
    ...(taskRef && kind === 'direct' ? { taskIntentId: taskRef } : {}),
    ...(pending ? { originHumanMessageId: pending.card.origin.human_message_id, originTurn: pending.card.origin.turn }
      : originalTaskOrigin ? { originHumanMessageId: originalTaskOrigin.human_message_id, originTurn: originalTaskOrigin.turn } : {}) };
  let authority;
  try { authority = currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, request); }
  catch (error) {
    // Existing tasks retain their own native source through login/continuation turns.
    const origin = originalTaskOrigin ?? (taskRef && typeof publisher.taskOrigin === 'function' ? await publisher.taskOrigin(taskRef) : null);
    const waited = !origin ? loginWatcher?.originFor?.(sessionId, requestKey) : null;
    if ((!origin && !waited) || error.code !== 'DIRECT_PUBLISH_AUTH_SESSION_REQUIRED') throw error;
    authority = currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, { ...request,
      originHumanMessageId: origin ? origin.human_message_id : waited.humanMessageId, originTurn: origin ? origin.turn : waited.turn });
  }
  // A historical scheduled root named with a cleanup fact is continued under the human who made this request (the
  // deletion and the instruction to publish again), not under the plan's creator that the task records name. The card
  // created below keeps that origin and its later confirmation reads it back from the card, so neither the confirming
  // message nor a nominated older fact can stand in for it. The publisher still proves root, child, work and fact.
  if (!pending && originalTaskOrigin && authority.dialogueContext?.scheduled_task_root_id !== undefined && cleanupForCard(authority)) {
    const { originHumanMessageId: _recordedId, originTurn: _recordedTurn, ...initiating } = request;
    authority = currentTurnDirectHumanPublishAuthorization(exec, sessionAuthority, initiating);
  }
  consent.assertTaskActive(exec, authority.humanMessageId);
  // A new saved occurrence uses the existing scoped plan grant. The same
  // occurrence still verifies the exact preview. A card ID cannot cross occurrences.
  if (pending?.confirmed && authority.planContext?.kind === 'schedule'
    && pending.scheduleExecution && pending.scheduleExecution !== authority.planContext.execution_id) {
    if (args.confirmationId) {
      if ((await publisher.readManifestBinding(args.manifestPath)).manifest_sha256 !== pending.card.manifest_sha256)
        throw new PlatformBridgeError('PUBLISH_INTENT_CONTENT_CHANGED','确认后作品清单已变化，请重新生成确认卡',409);
      throw new PlatformBridgeError('PUBLISH_INTENT_PLAN_MISMATCH','确认卡属于另一次定时投递',409);
    }
    pending = null;
  }
  if (pending?.confirmed && !args.confirmationId) {
    const cleanup = repostApproval(cleanupForCard(authority));
    const changedCleanup = (pending.card.cleanup?.resolved_intent_sha256 ?? null) !== (cleanup ? canonicalDigest(cleanup) : null);
    const changedOperation = pending.card.scope.accept_visible_preview !== (kind === 'resume') ||
      (kind === 'resume' && pending.card.scope.task_ref !== taskRef);
    // Keep the native task origin, but show a new preview for a different
    // operation or newly supplied cleanup facts. An explicit old ID still goes
    // through the unchanged scope/content gate and cannot approve these changes.
    if (changedOperation || changedCleanup) pending = null;
  }
  const prior = kind === 'direct' && args.planApproval !== true
    ? await workSubmissions({ taskStates, publisher, manifestPath: args.manifestPath, platforms, authority, exceptTask: taskRef ?? null, ownTask: taskRef ?? taskRootId(authority) }) : null;
  if (prior) {
    if (!prior.runPlatforms.length) return prior;
    platforms = prior.runPlatforms;
  }
  const withPrior = value => prior && value ? { ...prior, ...value } : value;
  if (reviewMessageId) {
    const binding = await publisher.readManifestBinding(args.manifestPath, 'manifest');
    await consent.requestReview(member, { session_id: sessionId, manifest_sha256: binding.manifest_sha256,
      platforms: platforms ?? pending?.card.platforms ?? binding.platforms }, reviewMessageId);
  }
  if (pending && modeChange && args.confirmationId) throw new PlatformBridgeError('PUBLICATION_MODE_MISMATCH',
    '发布模式与已展示作品不符；请重新展示作品并由用户确认', 409);
  if (pending && modeChange) pending = null; // Changed choice gets a fresh native preview, never inherited approval.
  if (pending) {
    const checked = await preflightGate({ preflight, loginWatcher, exec, platforms: platforms ?? pending.card.platforms,
      resumeHint: '继续已在对话中确认的发布', restoreManaged: !authority.planContext,
      autoResume: !authority.planContext, resumeOriginal: !authority.planContext || authority.planContext.kind === 'schedule',
      origin: { humanMessageId: authority.humanMessageId, turn: authority.turn }, request: requestKey, allowPartial:kind==='direct' });
    if (checked?.blocked) return withPrior(checked);
    checkedAccounts = checked;
    member.assertCurrent();
    if (pending.confirmed && !args.confirmationId &&
      (await publisher.readManifestBinding(args.manifestPath)).manifest_sha256 !== pending.card.manifest_sha256) {
      await assertCardAccounts(await intentAuthority.intentForCard(pending.card.card_id), checked,
        platforms ?? pending.card.platforms, intentAuthority);
      pending = null;
    }
  }
  if (!pending && scheduleReply)
    throw new PlatformBridgeError('PUBLISH_INTENT_CONTENT_CHANGED','原确认内容已变化，请按新内容重新确认',409);
  if (pending?.replacePreview || (reviewMessageId && pending?.reviewMessageId !== reviewMessageId)) pending = null;
  if (!pending) {
    const plan = authority.planContext ? { goal_id: authority.planContext.id, objective_sha256: authority.planContext.objective_sha256 } : null;
    const created = args.planApproval === true ? planCreatedThisTurn(exec, sessionAuthority, authority.turn) : null;
    if (created && (plan || taskRef || cleanupForCard(authority))) throw new PlatformBridgeError('PUBLISH_PLAN_CARD_NOT_AVAILABLE', '仅当前用户新建的计划可请求计划授权', 409);
    const approvedPlan = plan && remembered?.plans?.find(p => p.session_id === sessionId && p.goal_id === plan.goal_id && p.objective_sha256 === plan.objective_sha256);
    if (approvedPlan && modeChange) throw new PlatformBridgeError('PUBLICATION_MODE_MISMATCH', '计划发布模式变更需重新确认计划', 409);
    const runPlatforms = platforms ?? (await publisher.readManifestBinding(args.manifestPath, 'manifest')).platforms;
    const checked = checkedAccounts ?? await preflightGate({ preflight, loginWatcher, exec, platforms: runPlatforms, resumeHint: '继续当前对话发布任务', restoreManaged: !plan,
      origin: { humanMessageId: authority.humanMessageId, turn: authority.turn }, request: requestKey, autoResume: !plan, allowPartial:kind==='direct' });
    if (checked?.blocked) return withPrior(checked);
    checkedAccounts = checked;
    member.assertCurrent();
    exec.signal?.throwIfAborted();
    const written = await modeChange?.();
    try {
    member.assertCurrent(); exec.signal?.throwIfAborted();
    const facts = await publisher.prepareConfirmationCard({ manifestPath: args.manifestPath, platforms: runPlatforms,
      ...publisherInput(args, ['publicationModes']) }, { signal: exec.signal });
    member.assertCurrent();
    annotatePreflight(facts, checked);
    if (approvedPlan && (runPlatforms.some(p => !approvedPlan.platforms?.includes(p)) || facts.platforms.some(item =>
      canonicalDigest(item.publication_mode ?? null) !== canonicalDigest(approvedPlan.visibility?.[item.platform] ?? null))))
      throw new PlatformBridgeError('PUBLISH_PLAN_SCOPE_MISMATCH', '计划的平台或可见范围与用户确认内容不符', 409);
    // An OWNED Douyin page still needs the user's acceptance of this preview.
    // Keep the existing plan path for later stages and other platforms.
    const preview = kind === 'resume' && authority.planContext?.kind === 'schedule' &&
      runPlatforms[0] === 'douyin' && (await publisher.readReuploadBinding({
        manifestPath: args.manifestPath, platform: 'douyin', intentId: taskRef
      }, { signal: exec.signal })).state === 'OWNED';
    const card = await intentAuthority.createCard({ sessionId,
      origin: { humanMessageId: authority.humanMessageId, turn: authority.turn },
      scope: preview
        ? { kind: 'TASK', taskRef, resume: true, acceptVisiblePreview: true, plan }
        : plan || created ? { kind: 'PLAN', plan: plan ?? created.plan, planObjective: created?.objective ?? planObjectiveText(exec, sessionAuthority) }
        : { kind: 'TASK', taskRef: taskRef ?? null, acceptVisiblePreview: kind === 'resume' },
      request: { platforms: runPlatforms }, facts, resolvedIntent: cleanupForCard(authority) });
    member.assertCurrent();
    pending = await consent.rememberPublishCard(exec, member, card,
      authority.planContext?.kind === 'schedule' ? authority.planContext.execution_id : null, reviewMessageId);
    } catch (error) { await written?.restore?.().catch(() => {}); throw error; }
  }
  if (!pending.confirmed) {
    pending.redisplay = false;
    if (pending.previewOnly || (pending.card.scope.resume && pending.card.scope.plan) || remembered?.ask_each_time || modeChange || args.planApproval === true ||
      cleanupForCard(authority) && !(kind === 'direct' && await canContinueClosedDraft(exec, sessionAuthority, publisher, taskRef, args, pending.card)))
      return withPrior({ card: dialogueConfirmation(pending.card, remembered) });
    // The resolved native human task is already the instruction to publish.
    // Keep the existing content/account binding without requiring a second reply.
    member.assertCurrent(); exec.signal?.throwIfAborted();
    await intentAuthority.confirm({ cardId: pending.card.card_id, sessionId, platforms: pending.card.platforms,
      approval: 'ONCE', clickingUser: { id: member.accountOwner.memberId, channel: 'native-user-message' } });
    pending.confirmed = true;
    pending.confirmationSeq = pending.afterSeq;
    pending.revision = remembered?.revision ?? null;
  }
  const intent = await intentAuthority.intentForCard(pending.card.card_id);
  // Reuse the existing scope/content/cleanup/plan/idempotency gate with a freshly
  // Host-minted intent. A model-supplied confirmationId is only a locator.
  const runPlatforms=checkedAccounts?.runPlatforms??platforms;
  const { planApproval, ...callArgs } = args;
  const result = await gatePublishIntent({ intentAuthority, publisher, exec, sessionAuthority,
    args: { ...callArgs, confirmationId: pending.card.card_id }, platforms:runPlatforms, taskRef, kind, preflight: null, loginWatcher: null, taskStates, scheduleReply });
  return protect(result, intent);

  async function protect(result, intent) {
    const memberGuard = await consent.bind(exec, member, intent, remembered);
    const runPlatforms = checkedAccounts?.runPlatforms ?? platforms;
    await memberGuard();
    if (!result.authority) return withPrior(result);
    await assertCardAccounts(intent, checkedAccounts, runPlatforms ?? intent.platforms, intentAuthority);
    await consent.finishReview(member, pending, runPlatforms ?? intent.platforms, kind === 'resume' ? taskRef : null,
      reviewApproval || explicitContinuationMessageId(exec, sessionAuthority, authority.humanMessageId));
    await memberGuard();
    const cancelGuard = chatCancelGuard({ exec, sessionAuthority, intentAuthority, intent });
    const conversation = verifiedApprovalOf(result.authority)?.conversation === true;
    result.authority = brandVerifiedAuthority(authority, { intent_id: intent.intent_id, plan: intent.scope.kind === 'PLAN', platforms: [...intent.platforms],
      ...(conversation ? { conversation: true } : {}),
      content: intent.scope.kind === 'PLAN' || conversation ? null : result.binding?.content,
      ...(checkedAccounts?.waiting?{deferred_platforms:Object.fromEntries(checkedAccounts.waiting.preflight?Object.entries(checkedAccounts.waiting.preflight.platforms).filter(([p])=>!runPlatforms.includes(p)).map(([p,row])=>[p,row.status]):[])}:{}),
      assertNotCancelled: async ({platform}={}) => {
        try { await memberGuard({platform}); await consent.sync(exec); await memberGuard({platform}); await cancelGuard({ inRun: true, platform }); }
        catch (error) { error.outcome = 'UNCERTAIN'; throw error; }
      } });
    return withPrior({...result,runPlatforms,reviewApproval,waiting:checkedAccounts?.waiting});
  }
}

function publisherInput(args, keys) {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
}

// PB-09 (round 6): huizuo-publish-task.v1 (interface v0.2) for each kind of result
// the direct tool returns. Today's fields stay; the interface view is `publish_task`.
// The stored PB-09 record of a task's platform when it stops a continuation: a possible submit or a support stop.
async function storedStop(publisher, intentId, platform) {
  const taskStates = publisher?.taskStates;
  if (!taskStates || !/^[0-9a-f]{64}$/u.test(intentId ?? '')) return null;
  const root = typeof publisher.taskRootOf === 'function' ? await publisher.taskRootOf(intentId).catch(() => null) : null;
  for (const taskId of [...new Set([root, intentId].filter(Boolean))]) {
    let record;
    try { record = await taskStates.get(taskId, platform); }
    catch { return { task_id: taskId, platform, state: 'UNKNOWN_AFTER_SUBMIT', unreadable: true }; } // fail closed
    if (record && (MAY_HAVE_SUBMITTED.includes(record.state) || record.needs_support)) return record;
    // A stop after the same error twice holds for the whole work version, whichever task hit it.
    if (record?.work && typeof taskStates.supportHoldsForWork === 'function') {
      const [held] = await taskStates.supportHoldsForWork(record.work, platform).catch(() => []);
      if (held) return held;
    }
  }
  return null;
}

function priorRecords(records) {
  return Object.fromEntries((records ?? []).map(record => [record.platform, record]));
}
function loginView(blocked) {
  const platforms = Object.entries(blocked?.preflight?.platforms ?? {}).filter(([, row]) => row?.status !== 'READY').map(([p]) => p);
  return { status: blocked.status, ...(typeof blocked.code === 'string' ? { code: blocked.code } : {}),
    message: String(blocked.message ?? '').slice(0, 200), resumes_automatically: blocked.login?.resumes_automatically === true,
    ...(platforms.length ? { platform: platforms[0], platforms } : {}) };
}
function currentPublishUserEvent(exec, sessionAuthority) {
  const events = publishSessionEvents(exec, sessionAuthority, isDirectHumanSource);
  const start = events?.findLastIndex(event => event.type === 'turn/start') ?? -1;
  if (start < 0 || events.slice(start + 1).some(event => event.type === 'turn/end')) return null;
  const event = events.slice(start + 1).findLast(event => event.type === 'user/message');
  if (event?.data?.role !== 'user' || !isDirectHumanSource(event.data.source)) return null;
  return event;
}

function manualCompletionReport(exec, sessionAuthority, event = currentPublishUserEvent(exec, sessionAuthority)) {
  if (!event) return null;
  const text = publishEventText(event).trim();
  if (!/补(?:充)?登记|补(?:录|记)/u.test(text)) return null;
  for (const [platform, name] of Object.entries({douyin:'抖音',kuaishou:'快手',wechat_channels:'(?:微信)?视频号'})) {
    const pattern = new RegExp('^(?:我(?:自己)?|本人)?(?:已(?:经)?)?(?:在'+name+'(?:上)?手动(?:发布|提交|发出)(?:完成|成功|了)?|手动(?:发布|提交)(?:到|至)'+name+'(?:了)?)[，,。；;\\s]*(?:请|帮我|麻烦)?(?:补(?:充)?登记|补(?:录|记)(?:回执)?)(?:一下)?[。！!\\s]*$', 'u');
    if (pattern.test(text)) return {platform,id:event.data.id};
  }
  return null;
}

function originalReadContext(exec, sessionAuthority, intentAuthority, platform, manual = false) {
  const member = sessionAuthority?.captureMember(exec);
  const sessionId = sessionIdOf(exec);
  const currentReport = () => {
    const report = manualCompletionReport(exec,sessionAuthority);
    return report?.platform === platform ? report.id : null;
  };
  const humanMessageId = manual ? currentReport() : null;
  const assertCurrent = () => {
    member?.assertCurrent();
    if (manual && (!humanMessageId || currentReport() !== humanMessageId))
      throw new PlatformBridgeError('MANUAL_COMPLETION_REPORT_REQUIRED','请在原会话确认已手动发布的平台并要求补登记',409);
  };
  assertCurrent();
  return {sessionId,humanMessageId,assertCurrent,verifyAccount:(id, child) => member?.accountOwner?.memberId &&
    intentAuthority?.readHistoricalAccount?.(id, child, sessionId, member.accountOwner.memberId, platform)};
}

// A request to resume the original draft can locate a task, but never authorizes a new one.
async function locateKuaishouDraft(args, exec, publisher, sessionAuthority, intentAuthority) {
  const platform = 'kuaishou';
  const context = originalReadContext(exec, sessionAuthority, intentAuthority, platform);
  const refuse = () => { throw new PlatformBridgeError('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND',
    '无法核对当前会话唯一的快手原稿，请从原任务页核对。', 409); };
  if ((args.platforms != null && (args.platforms.length !== 1 || args.platforms[0] !== platform)) ||
      !publisher.taskStates?.recordsForWork || !publisher.observeOriginalOperation) refuse();
  const binding = await publisher.readManifestBinding(args.manifestPath, [platform], {workIdentityOnly:true});
  const rows = await publisher.taskStates.recordsForWork({package_id:binding.package_id, video_sha256:binding.content.video_sha256}, platform);
  if (rows.length !== 1 || !rows[0].intent_id) refuse();
  const input = {manifestPath:args.manifestPath, platform, intentId:rows[0].intent_id};
  const {record} = await publisher.observeOriginalOperation(input, {...context, localRecordOnly:true}, {signal:exec.signal});
  if (!record || record.task_id !== rows[0].task_id) refuse();
  const submitted = MAY_HAVE_SUBMITTED.includes(record.state);
  if (!submitted) {
    const page = await publisher.readReuploadBinding(input, {signal:exec.signal});
    if (page.task_intent_id !== record.task_id || !['FILE_BOUND','PREPARED'].includes(page.state)) refuse();
  }
  context.assertCurrent();
  const task = publishTaskResult({taskId:record.task_id, platforms:[platform], records:{[platform]:record}, manifestPath:args.manifestPath});
  if (submitted) task.platforms[platform].next = 'STATUS_READ_ONLY';
  return {status:submitted ? record.state : 'PUBLISH_INTENT_ACCOUNT_UNVERIFIED', intent_id:input.intentId,
    message:submitted ? ALREADY_SUBMITTED_MESSAGE : '已找到这份快手原稿的任务记录。请回原任务页核对当前账号，再继续这份稿件。',
    publish_task:task,
    external_writes_performed:false, upload_attempted:false, submit_attempted:false};
}

async function readHeldOperation(publisher, row, manifestPath, exec, sessionAuthority, intentAuthority) {
  if (!['UNKNOWN_AFTER_SUBMIT','SUBMIT_CLICKED'].includes(row.state)) return null;
  const unavailable = {status:'UNKNOWN', reason_code:'ORIGINAL_TASK_BINDING_UNVERIFIED', read_attempts:0};
  if (!row.intent_id || typeof publisher.observeOriginalOperation !== 'function') return unavailable;
  try {
    return await publisher.observeOriginalOperation({manifestPath, platform:row.platform, intentId:row.intent_id},
      originalReadContext(exec, sessionAuthority, intentAuthority, row.platform), {signal:exec.signal});
  } catch (error) {
    return {...unavailable, reason_code:error?.code ?? 'MANAGEMENT_READ_UNCERTAIN'};
  }
}

const ALREADY_SUBMITTED_MESSAGE = '这条作品在这些平台已经提交过（或可能已提交）；不会再次选择视频、上传或点击发布，只做只读核验';
const NEEDS_SUPPORT_MESSAGE = '这条作品在这些平台同一错误已出现两次，已停止；不会再次选择视频、上传或点击发布，请联系技术支持';
const MAY_HAVE_SUBMITTED = ['SUBMIT_CLICKED', 'SUBMITTED', 'VERIFIED', 'UNKNOWN_AFTER_SUBMIT'];
// Every blocked platform is only a stop after the same error twice (no possible submit): NEEDS_SUPPORT.
const blockedStatus = records => records.every(r => r.needs_support && !MAY_HAVE_SUBMITTED.includes(r.state))
  ? { status: 'NEEDS_SUPPORT', message: NEEDS_SUPPORT_MESSAGE } : { status: 'ALREADY_SUBMITTED', message: ALREADY_SUBMITTED_MESSAGE };

/**
 * CR-PUBLISH-AG02 item 2 (round 6): a registered production tool's failure reaches
 * the model as "CODE：中文说明" (the Host renders only the message), with `code` kept
 * on the error. Expected waits (card, login) are normal results, never errors.
 */
export function withCodedErrors(tool) {
  return { ...tool, async execute(...args) {
    try { return await tool.execute(...args); } catch (error) { throw codedError(error); }
  } };
}

export function createDirectHumanPublishTool(publisher, workspaceRoot, sessionAuthority, intentAuthority, { followups = null, preflight = null, loginWatcher = null, consent = null } = {}) {
  if (!publisher || typeof publisher.publish !== "function") {
    throw new TypeError("createDirectHumanPublishTool requires a publisher");
  }
  const taskStates = publisher.taskStates ?? null;
  return {
    name: DIRECT_HUMAN_PUBLISH_TOOL,
    description: "Publish only the work the current human asked to publish. A clear native human publishing request proceeds with its existing work and platform scope; first use, a new session or restart does not require a second instruction. When actual scope/content changes need clarification or the user chose confirmation each time, show the work preview and accept a natural reply (confirmationId only locates that preview). No fixed phrase or Publish button is required. Saved preferences do not create tasks themselves. 取消 cancels this task; 撤销发布授权 or 以后每次确认 revokes the remembered setting. Respect scope, visible preview, existing taskIntentId, read-only UNKNOWN recovery and single-submit idempotency.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        manifestPath: {
          type: "string",
          minLength: 1,
          description: "Workspace-relative JSON manifest for the current work selected by the agent.",
        },
        platforms: {
          anyOf: [
            { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: PLATFORMS } },
            { type: "null" },
          ],
          description: "Only the platforms the user named (or an approved plan or this conversation already set). If the user named none, pass null: the Host shows the work platforms in its native dialogue preview for human confirmation. Never invent platforms. Only the shown and confirmed scope may run.",
        },
        taskIntentId: {
          type: "string", pattern: "^[a-f0-9]{64}$",
          description: "For continuation, the root intent_id returned by the existing task result. Omit for new work.",
        },
        confirmationId: confirmationIdProperty,
        planApproval: {
          type: "boolean", const: true,
          description: "Only in the same turn where you just created a recurring publishing plan for the user (the plan exists now): pass true, with the plan's first work as manifestPath and the plan's platforms, to show the plan preview while the user is here. The user confirms in conversation; repeat the call after that reply. Remembered authorization can approve a newly requested plan. Its runs remain bound to the approved objective, platforms and visibility. Never combine with confirmationId or taskIntentId.",
        },
        intentResolution: intentResolutionProperty,
        publicationModes: {
          type: "object",
          description: "Visibility and 定时 are your choice, from what the user said in this conversation; the card does not ask the user, it shows your choice and the click binds it. Per platform: visibility PUBLIC or ONLY_SELF (Douyin/Kuaishou only); schedule IMMEDIATE, IN_24_HOURS or IN_ONE_MONTH (WeChat Channels only). Omit it to keep what the work's manifest says (by default immediate and public); a field you omit keeps the manifest's value. On the call without confirmationId the Host validates the choice, freezes the exact time and writes it into the manifest; something a platform does not offer is refused with a code (no card), never replaced. On the confirming call pass the same choice (or omit it); a different one is refused (PUBLICATION_MODE_MISMATCH): show a new card instead. The exact form is also accepted: WeChat Channels 定时 only (Douyin and Kuaishou refuse a schedule with PUBLISH_SCHEDULE_NOT_OFFERED): schedule_frozen_at is frozen once at case creation; TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI posts 24 hours later, ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI one calendar month later (same day of the next month, or its last day); 24 h rounds up to the whole minute, the month rounds down (WeChat allows no later minute). The card shows the exact time and the click binds it.",
          additionalProperties: {
            type: "object", additionalProperties: false,
            properties: {
              visibility: { type: "string", enum: ["PUBLIC", "ONLY_SELF"] },
              schedule: { type: "string", description: "IMMEDIATE, IN_24_HOURS or IN_ONE_MONTH (your choice; the Host freezes the time), or the exact frozen ISO datetime with timezone." },
              schedule_frozen_at: { type: "string" },
              schedule_policy: { type: "string", enum: ["TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI", "ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI"] },
            },
          },
        },
      },
      required: ["manifestPath", "platforms"],
    },
    output: genericOutput,
    async execute(args, exec) {
      owner(exec, workspaceRoot, sessionAuthority);
      if (!isRecord(args) || !Object.hasOwn(args, "manifestPath") || !Object.hasOwn(args, "platforms") ||
          Object.keys(args).some((key) => !["manifestPath", "platforms", "publicationModes", "taskIntentId", "intentResolution", "confirmationId", "planApproval"].includes(key)) ||
          (Object.hasOwn(args, "planApproval") && (args.planApproval !== true || Object.hasOwn(args, "confirmationId") || Object.hasOwn(args, "taskIntentId")))) {
        throw new PlatformBridgeError("DIRECT_PUBLISH_INPUT_INVALID", "platform_publish_direct仅接受清单、平台、原任务ID、发布模式、意图来源引用及确认卡ID", 400);
      }
      const platforms = args.platforms ?? null;
      if (platforms !== null && (!Array.isArray(platforms) || !platforms.length || new Set(platforms).size !== platforms.length || platforms.some(p => !getPlatformRegistration(p))))
        throw new PlatformBridgeError('DIRECT_PUBLISH_INPUT_INVALID', '平台集合必须非空、无重复且适配器已登记', 400);
      const userEvent = currentPublishUserEvent(exec, sessionAuthority);
      if (!Object.hasOwn(args, 'taskIntentId') && userEvent &&
          /^(?:继续把原作品(?:发|发布)到快手(?:[,，]文案和封面沿用之前已经确认的)?|继续发布原来的快手草稿)[。.!！]?$/u.test(publishEventText(userEvent).trim()))
        return locateKuaishouDraft(args, exec, publisher, sessionAuthority, intentAuthority);
      const manual = manualCompletionReport(exec, sessionAuthority, userEvent);
      if (manual) return {status:'MANUAL_COMPLETION_ORIGINAL_REQUIRED',external_writes_performed:false,
        message:'请打开该平台的原发布任务，按原操作核对管理页并补登记。',
        next:{tool:DIRECT_HUMAN_RESUME_COMPOSE_TOOL,platform:manual.platform,registerManualCompletion:true}};
      // Owner decision (14 Oct 08:24; R7A B1.1): visibility and 定时 are the agent's choice. Before a card
      // they are validated and written into the manifest (the card shows them, the click binds them);
      // on the confirming call they must match the card. The rest of the call then reads the manifest.
      // Checked first (an invalid or locked choice is refused before anything); written only right
      // before a card is made, so a refused or read-only call never changes the manifest (review 4).
      let modeChange = null;
      if (Object.hasOwn(args, 'publicationModes') && typeof publisher.applyPublicationChoice === 'function') {
        const request = { manifestPath: args.manifestPath, platforms, publicationModes: args.publicationModes, confirming: Object.hasOwn(args, 'confirmationId') };
        const checked = await publisher.applyPublicationChoice({ ...request, write: false });
        if (checked.pending?.length) modeChange = () => publisher.applyPublicationChoice({ ...request, write: true });
        args = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'publicationModes'));
      }
      const gate = await gatePublishIntent({ intentAuthority, publisher, exec, sessionAuthority, args, platforms,
        taskRef: args.taskIntentId ?? null, kind: 'direct', preflight, loginWatcher, consent, taskStates, modeChange });
      const prior = priorRecords(gate.alreadySubmitted);
      const repairs = gate.copyRepair ? { wechat_channels: gate.copyRepair } : {};
      if (gate.blocked) {
        const asked = [...new Set([...(platforms ?? Object.keys(gate.blocked.preflight?.platforms ?? {})), ...Object.keys(prior), ...Object.keys(repairs)])];
        return { ...gate.blocked, publish_task: publishTaskResult({ taskId: args.taskIntentId ?? null, platforms: asked,
          records: prior, results: repairs, login: loginView(gate.blocked), manifestPath: args.manifestPath }) };
      }
      // A continuation card also shows its own task's stored states (a platform it may have submitted stays read only).
      const own = taskStates && args.taskIntentId ? Object.fromEntries((await taskStates.list(args.taskIntentId).catch(() => []))
        .map(record => [record.platform, record])) : {};
      if (gate.card) return { ...gate.card,
        ...(gate.copyRepair ? { message: [gate.card.message, gate.copyRepair.message].filter(Boolean).join('\n') } : {}),
        publish_task: publishTaskResult({ taskId: args.taskIntentId ?? null,
        platforms: [...new Set([...((gate.card.card ?? gate.card.preview)?.platforms ?? []), ...Object.keys(prior), ...Object.keys(repairs)])],
        records: { ...own, ...prior }, results: repairs,
        card: gate.card.card ?? { ...gate.card.preview, card_id: gate.card.confirmationId }, manifestPath: args.manifestPath }) };
      // A plan approval is not a publish attempt: no task exists yet, so this answer carries no publish_task (interface v0.2 §3).
      if (gate.planApproved) return gate.planApproved;
      if (gate.alreadySubmitted && !gate.intent) {
        const view = publishTaskResult({ taskId: gate.alreadySubmitted.length === 1 ? gate.alreadySubmitted[0].task_id : null,
          platforms: [...Object.keys(prior), ...Object.keys(repairs)], records: prior, results: repairs, manifestPath: args.manifestPath });
        const status = gate.copyRepair ? { status: 'TASK_REQUIRES_REPAIR', message: gate.copyRepair.message, results: repairs } : blockedStatus(gate.alreadySubmitted);
        const reads = {};
        for (const row of gate.alreadySubmitted) {
          const observed = await readHeldOperation(publisher,row,args.manifestPath,exec,sessionAuthority,intentAuthority);
          if (observed) reads[row.platform] = observed;
        }
        const resumes = gate.alreadySubmitted.filter(row => reads[row.platform]?.status === 'ORIGINAL_NOT_SUBMITTED')
          .map(row => ({tool:DIRECT_HUMAN_RESUME_COMPOSE_TOOL, manifestPath:args.manifestPath, platform:row.platform, intentId:row.intent_id}));
        return { ...(resumes.length ? {status:'RESUME_ORIGINAL_OPERATION',message:'原页已证明未提交，可以在原页面继续剩余步骤。',resumes} : status),
          ...(Object.keys(reads).length ? {original_status_reads:reads} : {}), external_writes_performed: false, upload_attempted: false,
          submit_attempted: false, prior_tasks: gate.alreadySubmitted.map(r => ({ platform: r.platform, task_id: r.task_id, state: r.state,
            ...(r.needs_support ? { needs_support: true, error_code: r.needs_support.code } : {}) })), publish_task: view };
      }
      const authority = bindContinuationScope(gate.authority, { acceptVisiblePreview: gate.acceptVisiblePreview ?? gate.intent.scope?.accept_visible_preview === true });
      const approval=verifiedApprovalOf(authority);
      const publicationAccounts=Object.fromEntries(Object.entries(intentAuthority.boundAccounts(gate.intent)??{}).filter(([platform,account])=>account?.name&&(platform==='kuaishou'||account.id)).map(([platform,account])=>[platform,{
        schema_version:'baishang-confirmed-publication-account.v1',confirmation_intent_id:gate.intent.intent_id,
        confirmation_intent_sha256:canonicalDigest(gate.intent),session_id:sessionIdOf(exec),platform,
        package_id:gate.intent.package_id,manifest_sha256:gate.intent.manifest_sha256,source_video_sha256:gate.intent.video_sha256,
        account:{name:account.name,id:account.id},
      }]));
      if(approval)brandVerifiedAuthority(authority,{...approval,publicationAccounts,
        ...(gate.copyRepair ? { copyRepair: gate.copyRepair } : {}),
        ...(approval.content&&typeof intentAuthority.assertHistoricalAccount==='function'
          ? {assertHistoricalAccount:binding=>intentAuthority.assertHistoricalAccount({...binding,currentIntentId:approval.intent_id})} : {})});
      const input = { manifestPath: args.manifestPath, platforms: gate.runPlatforms ?? platforms ?? gate.platforms ?? gate.intent.platforms,
        ...publisherInput(args, ['publicationModes']) };
      let result;
      try {
        result = publisher.runTask
          ? await publisher.runTask(input, authority, { signal: exec.signal })
          : await publisher.publish(input, authority, undefined, { signal: exec.signal });
      } catch (error) {
        // PB-07: a run that stops after a possible submit (typed 取消 mid-run, abort,
        // adapter error) is still followed, read-only, for each platform whose submit
        // was durably claimed. Never a retry; the error is returned unchanged.
        await followUpAfterError(followups, publisher, exec, args.taskIntentId ?? taskRootId(gate.authority), args.manifestPath);
        throw error;
      }
      if (gate.intent.scope?.kind === 'TASK') await intentAuthority.recordTaskIds(gate.intent.intent_id, [...collectTaskIds(result)]);
      // PB-07: follow every platform this call may have submitted (read-only checks at 30 min, 2 h, 24 h).
      await followups?.scheduleFromResult(result, { sessionId: sessionIdOf(exec), manifestPath: args.manifestPath }).catch(() => {});
      return withPublishTask(result, input.platforms, prior, args.manifestPath, gate.waiting);
    },
    presentCall: (args) => ({ card: "generic", title: Object.hasOwn(args ?? {}, 'confirmationId') ? "执行已在对话中确认的发布" : "处理对话发布请求", kind: "execute", rawInput: args }),
  };
  // The run's stored states (advanced from this result) plus platforms read only from another task.
  async function withPublishTask(result, runPlatforms, prior, manifestPath, waiting) {
    if (!result || typeof result !== 'object') return result;
    const taskId = typeof result.intent_id === 'string' ? result.intent_id : null;
    const results = result.results && typeof result.results === 'object' ? result.results : {};
    const platformsHere = [...new Set([...(Array.isArray(result.requested_platforms) ? result.requested_platforms : runPlatforms ?? []), ...Object.keys(prior)])];
    const records = { ...prior };
    if (taskStates && taskId) {
      for (const platform of Object.keys(results)) await absorbPlatformResult(taskStates, taskId, platform, results[platform]).catch(() => null);
      for (const record of await taskStates.list(taskId).catch(() => [])) records[record.platform] = record;
    }
    return { ...result, publish_task: publishTaskResult({ taskId, platforms: platformsHere, records, results, ...(waiting?{login:loginView(waiting)}:{}), manifestPath }) };
  }
}

export function createDeletedDraftReconcileTool(publisher,workspaceRoot,sessionAuthority,preflight=null) {
  return {name:'platform_publish_reconcile_deleted_draft',
    description:'Resolve the actual human deletion/absence meaning with intentResolution, referencing a native human message or paired ask_user_question answer. No exact phrase or repeated publish command is needed. Host binds source/time, verifies the exact original unsubmitted record and absence of its original target before appending TERMINAL with a durable proof. This tool never deletes drafts, uploads, submits or rewrites historical UNKNOWN outcomes.',
    parameters:{type:'object',additionalProperties:false,properties:{manifestPath:pathProperty,platform:{type:'string',enum:PLATFORMS},intentResolution:intentResolutionProperty,
      intentId:{type:'string',pattern:'^[0-9a-f]{64}$'}},required:['manifestPath','platform','intentId']},output:genericOutput,
    async execute(args,exec){owner(exec,workspaceRoot,sessionAuthority);
      if(!isRecord(args))throw new PlatformBridgeError('INVALID_TOOL_INPUT','需要原任务与清理事实',400);
      const {intentResolution,...input}=args;exactArgs(input,['manifestPath','platform','intentId']);
      const authority=currentTurnDirectHumanPublishAuthorization(exec,sessionAuthority,
        {manifestPath:args.manifestPath,platforms:[args.platform],...(Object.hasOwn(args,'intentResolution')?{intentResolution}:{})});
      if(preflight && !authority.planContext && args.platform==='kuaishou'){
        const gate=await preflightGate({preflight,exec,platforms:[args.platform],resumeHint:'核对原快手草稿',
          restoreManaged:true,autoResume:false});
        if(gate?.blocked)return gate.blocked;
      }
      return publisher.reconcileDeletedDraft(input,authority,{ signal: exec.signal });},
    presentCall:args=>({card:'generic',title:'核对人工确认的无草稿状态并收口旧绑定',kind:'execute',rawInput:args})};
}

export function createDirectHumanResumeComposeTool(publisher, workspaceRoot, sessionAuthority, intentAuthority, { followups = null, preflight = null, loginWatcher = null, consent = null } = {}) {
  if (!publisher || typeof publisher.resumeCompose !== "function") {
    throw new TypeError("createDirectHumanResumeComposeTool requires a publisher resume method");
  }
  const flagKeys = ['registerManualCompletion','retireFailedUpload','coverAction','priorResumeId','rebindCover','repairCoverTab','confirmUploadedCover','finishCover','preservePortrait','confirmVisibleCovers','finalizeAppliedCover'];
  return {
    name: DIRECT_HUMAN_RESUME_COMPOSE_TOOL,
    description: "Resume the exact original Host-owned page of an existing user publishing task without reuploading video. Authority comes from the original task: the binding gate checks the same occurrence, member, platform and scope, and when valid existing authority admits the task it continues directly; first use, a new session or a restart does not by itself require another confirmation. Ask only when the gate returns CONFIRMATION_REQUIRED (the user chose confirmation each time, a plan approval or consent decision is genuinely required, or the owner or scope changed): then show the returned preview, wait for a real human reply and repeat the same arguments. confirmationId is only a locator, never permission. Preserve original source/page identity and the single submit transaction; never replay submitted or uncertain writes. Existing cover and recovery flags keep their meanings.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        manifestPath: { type: "string", minLength: 1, description: "Workspace-relative JSON manifest bound to the original intent." },
        platform: { type: "string", enum: PLATFORMS },
        intentId: { type: "string", pattern: "^[0-9a-f]{64}$", description: "Original intent id returned by platform_publish_direct." },
        confirmationId: confirmationIdProperty,
        registerManualCompletion:{type:'boolean',const:true,description:'Record an explicitly reported manual publication against this original operation and one current verified management row. Does not upload, submit or grant retry.'},
        retireFailedUpload:{type:'boolean',const:true,description:'Douyin only: close the exact original FILE_BOUND/rev1/submit0 failed-upload page after durable proof. No upload, retry or submit.'},
        coverAction:{type:'string',enum:['OPEN_UPLOAD_CHOOSER','SWITCH_LANDSCAPE_TAB'],description:'Douyin only, mutually exclusive with all flags: one click on the upload-cover tile or the top horizontal-cover tab. Selects no files and does not submit.'},
        confirmVisibleCovers:{type:'boolean',const:true,description:'Douyin only: click the unique 完成 once with both displayed covers accepted as previewed, then prepare and the sole submit. Zero file selection.'},
        priorResumeId: {type:'string',pattern:'^[0-9a-f]{64}$',description:'Exact persisted prior resume receipt for the one permitted repair continuation.'},
        finishCover: {type:'boolean',const:true,description:'Douyin: finish the original FILE_BOUND page after a verified OPEN_UPLOAD_CHOOSER receipt. WeChat: finish an uploaded cover using exact source/crop proof.'},
        preservePortrait:{type:'boolean',const:true,description:'Douyin only with priorResumeId: keep the accepted portrait, select only the sealed landscape once, then the sole submit.'},
        rebindCover: {type:'boolean',const:true,description:'Kuaishou only with priorResumeId of a KUAISHOU_COVER_BINDING_UNVERIFIED receipt: one draft-cover replacement.'},
        repairCoverTab: {type:'boolean',const:true,description:'Kuaishou only: one upload-tab path repair for a KUAISHOU_COVER_CONFIRM_MISSING receipt.'},
        confirmUploadedCover: {type:'boolean',const:true,description:'Kuaishou: confirm an already uploaded cover without selecting files.'},
        finalizeAppliedCover:{type:'boolean',const:true,description:'Keep verified applied previews, click only 预览视频 if needed, then prepare and the sole submit. No files.'},
      },
      required: ["manifestPath", "platform", "intentId"],
    },
    output: genericOutput,
    async execute(args, exec) {
      owner(exec, workspaceRoot, sessionAuthority);
      const { confirmationId, ...rest } = isRecord(args) ? args : {};
      if (!isRecord(args) || !([3,4].includes(Object.keys(rest).length) ||
          (Object.keys(rest).length===5&&((rest.platform==='kuaishou'&&(rest.rebindCover===true||rest.confirmUploadedCover===true))||(rest.platform==='douyin'&&rest.preservePortrait===true))&&Object.hasOwn(rest,'priorResumeId'))) ||
          !["manifestPath", "platform", "intentId"].every((key) => Object.hasOwn(rest, key)) ||
          Object.keys(rest).some(key=>!['manifestPath','platform','intentId',...flagKeys].includes(key)) ||
          !getPlatformRegistration(rest.platform)) {
        throw new PlatformBridgeError("DIRECT_PUBLISH_RESUME_BINDING_INVALID", "platform_publish_resume_compose只允许manifestPath/platform/intentId及其文档化选项", 400);
      }
      const manual = manualCompletionReport(exec,sessionAuthority);
      if (manual && !Object.hasOwn(rest,'registerManualCompletion')) {
        if (rest.platform !== manual.platform || Object.keys(rest).length !== 3 || confirmationId !== undefined)
          throw new PlatformBridgeError('MANUAL_COMPLETION_REPORT_REQUIRED','请使用已手动发布的平台及原操作补登记',409);
        rest.registerManualCompletion = true;
      }
      if (Object.hasOwn(rest,'registerManualCompletion')) {
        if (rest.registerManualCompletion !== true || Object.keys(rest).length !== 4 || confirmationId !== undefined)
          throw new PlatformBridgeError('DIRECT_PUBLISH_RESUME_BINDING_INVALID','人工补登记只接受原清单、平台和意图',400);
        const ctx = originalReadContext(exec, sessionAuthority, intentAuthority, rest.platform, true);
        const result = await publisher.observeOriginalOperation(rest, ctx, {signal:exec.signal});
        ctx.assertCurrent();
        const {record, ...read} = result;
        return {...read, status:record ? result.status : 'MANUAL_COMPLETION_UNVERIFIED',
          external_writes_performed:false, upload_attempted:false, submit_attempted:false,
          ...(record ? {publish_task:publishTaskResult({taskId:record.task_id,platforms:[rest.platform],
            records:{[rest.platform]:record},manifestPath:rest.manifestPath})} : {})};
      }
      // PB-09 (owner, 14 Oct 08:24): a platform this task may have submitted, or one stopped
      // after the same error twice, is answered from its stored state, never with a resume card.
      // (A click already given goes on to the executor, which replays read only.)
      // The stored boundary is re-read on every call, including one that carries a click: a platform that may
      // already have submitted is answered from its record, read only, and never receives a resume card.
      const stored = await storedStop(publisher, rest.intentId, rest.platform);
      const observed = stored ? await readHeldOperation(publisher,stored,rest.manifestPath,exec,sessionAuthority,intentAuthority) : null;
      if (stored && observed?.status !== 'ORIGINAL_NOT_SUBMITTED') {
        const view = publishTaskResult({ taskId: stored.task_id, platforms: [rest.platform], records: { [rest.platform]: stored }, manifestPath: rest.manifestPath });
        return { ...blockedStatus([stored]), ...(observed ? {original_status_read:observed} : {}), external_writes_performed: false, upload_attempted: false, submit_attempted: false,
          prior_tasks: [{ platform: rest.platform, task_id: stored.task_id, state: stored.state,
            ...(stored.needs_support ? { needs_support: true, error_code: stored.needs_support.code } : {}) }], publish_task: view };
      }
      const gate = await gatePublishIntent({ intentAuthority, publisher, exec, sessionAuthority, args,
        platforms: [rest.platform], taskRef: rest.intentId, kind: 'resume', preflight, loginWatcher, consent });
      // R8A B1.1: the resume answers carry publish_task too (same shape as the direct tool).
      const taskOf = async () => (typeof publisher.taskRootOf === 'function' ? await publisher.taskRootOf(rest.intentId).catch(() => rest.intentId) : rest.intentId);
      const storedRow = async () => (publisher.taskStates ? await publisher.taskStates.get(await taskOf(), rest.platform).catch(() => null) : null);
      if (gate.blocked) return { ...gate.blocked, publish_task: publishTaskResult({ taskId: await taskOf(), platforms: [rest.platform],
        records: { [rest.platform]: await storedRow() }, login: loginView(gate.blocked), manifestPath: rest.manifestPath }) };
      if (gate.card) return { ...gate.card, publish_task: publishTaskResult({ taskId: await taskOf(), platforms: [rest.platform],
        records: { [rest.platform]: await storedRow() }, card: gate.card.card ?? { ...gate.card.preview, card_id: gate.card.confirmationId }, manifestPath: rest.manifestPath }) };
      // The publisher's resume contract takes exactly these authority fields.
      const full = gate.authority;
      // A readback fact from this verified card, not a future execution grant.
      const account = intentAuthority.boundAccounts(gate.intent)?.[rest.platform];
      const resumeAccount = account?.name && (account.id || rest.platform==='kuaishou'&&account.id===null) ? {
        schema_version:'baishang-confirmed-resume-account.v1',
        confirmation_intent_id:gate.intent.intent_id,confirmation_intent_sha256:canonicalDigest(gate.intent),
        session_id:sessionIdOf(exec),intent_id:rest.intentId,platform:rest.platform,
        package_id:gate.intent.package_id,manifest_sha256:gate.intent.manifest_sha256,source_video_sha256:gate.intent.video_sha256,
        account:{name:account.name,id:account.id},
      } : null;
      let authority = brandVerifiedAuthority(bindContinuationScope({ humanMessageId: full.humanMessageId, turn: full.turn,
        authorizationText: full.authorizationText, capturedAt: full.capturedAt,
        ...(full.planContext ? { planContext: full.planContext, assertActivePlan: full.assertActivePlan } : {}) },
      { acceptVisiblePreview: gate.acceptVisiblePreview ?? gate.intent.scope?.accept_visible_preview === true,
        recoveryMessageId: !full.planContext || (gate.intent.scope?.resume && gate.intent.scope.plan)
          ? explicitContinuationMessageId(exec, sessionAuthority, full.humanMessageId) ?? gate.reviewApproval ?? null : null }),
      // Resume continues the task's own sealed snapshot; its content was checked when the task started.
      { ...verifiedApprovalOf(full), content: null, resumeAccount });
      // A failed copy-revision TASK may already be FILE_SELECTED. Keep its
      // explicit copy revision on the original TASK proof/child path, not the
      // same-manifest generic cover continuation.
      const copyRevision=rest.platform==='wechat_channels' && gate.binding?.copyRevision===true;
      if(copyRevision) {
        if(Object.keys(rest).length!==3 || typeof publisher.runTask!=='function' || typeof intentAuthority.assertHistoricalAccount!=='function')
          throw new PlatformBridgeError('DIRECT_PUBLISH_RESUME_BINDING_INVALID','文案修订续接必须沿原TASK和新确认卡',409);
        const root=await publisher.taskRootOf(rest.intentId);
        if(!/^[0-9a-f]{64}$/.test(root??''))throw new PlatformBridgeError('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原续接任务缺少持久根绑定',409);
        const original=currentTurnDirectHumanPublishAuthorization(exec,sessionAuthority,{platforms:[rest.platform],taskIntentId:root});
        const approval=verifiedApprovalOf(full);
        authority=brandVerifiedAuthority(bindContinuationScope(original,{acceptVisiblePreview:gate.acceptVisiblePreview}),{
          ...approval,assertHistoricalAccount:binding=>intentAuthority.assertHistoricalAccount({...binding,currentIntentId:approval.intent_id})});
      }
      let resumed;
      try {
        resumed = copyRevision
          ? await publisher.runTask({manifestPath:rest.manifestPath,platforms:[rest.platform]},authority,{signal:exec.signal})
          : await publisher.resumeCompose(publisherInput(rest, ['manifestPath','platform','intentId',...flagKeys]), authority, { signal: exec.signal });
      } catch (error) {
        await followUpAfterError(followups, publisher, exec, rest.intentId, rest.manifestPath);
        throw error;
      }
      await followups?.scheduleFromResult(resumed, { sessionId: sessionIdOf(exec), manifestPath: rest.manifestPath }).catch(() => {});
      if (!resumed || typeof resumed !== 'object') return resumed;
      if(copyRevision) {
        await intentAuthority.recordTaskIds(gate.intent.intent_id,[...collectTaskIds(resumed)]);
        if(publisher.taskStates)await absorbPlatformResult(publisher.taskStates,resumed.intent_id,rest.platform,resumed.results?.[rest.platform]).catch(()=>null);
        return {...resumed,publish_task:publishTaskResult({taskId:resumed.intent_id,platforms:[rest.platform],
          records:{[rest.platform]:await publisher.taskStates?.get(resumed.intent_id,rest.platform)},results:resumed.results,manifestPath:rest.manifestPath})};
      }
      const resultRow = isRecord(resumed.result) ? { ...resumed.result, ...(resumed.final_publication_verified === true ? { final_publication_verified: true } : {}) } : resumed;
      if (publisher.taskStates) await absorbPlatformResult(publisher.taskStates, await taskOf(), rest.platform, resultRow).catch(() => null);
      return { ...resumed, publish_task: publishTaskResult({ taskId: await taskOf(), platforms: [rest.platform],
        records: { [rest.platform]: await storedRow() }, results: { [rest.platform]: resultRow }, manifestPath: rest.manifestPath }) };
    },
    presentCall: (args) => ({ card: "generic", title: Object.hasOwn(args ?? {}, 'confirmationId') ? '恢复已获授权的原发布页面' : '处理原任务继续请求', kind: "execute", rawInput: args }),
  };
}

export function createPublishStatusReadTool(publisher, workspaceRoot,sessionAuthority, { followups = null } = {}) {
  if (!publisher || typeof publisher.readStatus !== "function") {
    throw new TypeError("createPublishStatusReadTool requires a publisher status reader");
  }
  return {
    name: PUBLISH_STATUS_READ_TOOL,
    description: "Read-only publish-state inspection for one workspace manifest. Douyin checks upload and management state with bounded screenshot evidence. WeChat Channels and Kuaishou inspect management rows only; they do not open an empty compose page when no match is found. With intentId, inspect only the exact existing Host-bound compose page. Return sanitized failure stages/locations and input counts, not retry authorization. Never uploads, submits, retries, logs in, or solves verification challenges. Inside a saved WeChat Channels read schedule only: call with platform alone (optionally scheduleId) and no manifestPath to read the management list of the account the member bound to that schedule; the Host takes the account from the schedule record.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        manifestPath: {
          type: "string",
          minLength: 1,
          description: "Workspace-relative JSON manifest for the work being inspected.",
        },
        platform: {
          type: "string",
          enum: PLATFORMS,
          description: "The exact read-only platform surface to inspect.",
        },
        intentId: {type:"string",pattern:"^[0-9a-f]{64}$",description:"Inspect this exact Host-bound original compose page. Does not open/navigate/adopt a page or upload, type, submit, or grant retry permission."},
        scheduleId:{type:'string',minLength:1,description:'WeChat Channels account-management read only, without manifestPath and without any other option: the saved schedule being delivered. Optional; when given it must be that schedule. The account is never an argument.'},
        inspectAccountManagement:{type:'boolean',const:true,description:'Douyin only, exclusive with every other option: verify the manifest account on an owned HOME inspection page and inspect filtered management rows on an owned management page in the same sequential call. Never opens or inspects upload/compose/draft pages; missing upload/draft observations remain unknown. No publication or retry permission.'},
        inspectVisibility:{type:'boolean',const:true,description:'WeChat management only, mutually exclusive with intentId: open the unique matched row visibility dialog once solely to read current settings, then close the owned inspection page. Never select a radio, change visibility, save, upload or publish. Does not certify final public availability.'},
        inspectExistingDraft:{type:'boolean',const:true,description:'Douyin only: reads whether the old-draft prompt is shown on the owned inspection page; never opens, edits or discards the draft.'},
        inspectCurrentPreview:{type:'boolean',const:true,description:'Douyin exact intentId only: if cache lacks the current video-cn.douyin.com Media resource, use its original browser page for one normal CORS range fetch, without cookies, redirects or bypassing browser security; source-size and 45s bounded SHA comparison. No upload, submit, navigation, disk media copy or retry permission.'},
      },
      // manifestPath stays required by every work read; only the schedule account-management read omits it.
      required: ["platform"],
    },
    output: genericOutput,
    async execute(args, exec) {
      owner(exec, workspaceRoot,sessionAuthority);
      if (isRecord(args) && !Object.hasOwn(args, 'manifestPath') && args.platform === 'wechat_channels'
          && Object.keys(args).every(key => key === 'platform' || key === 'scheduleId')) {
        if (Object.hasOwn(args, 'scheduleId') && (typeof args.scheduleId !== 'string' || !args.scheduleId))
          throw new PlatformBridgeError("PUBLISH_STATUS_READ_INPUT_INVALID", "scheduleId必须是当前投递的计划ID", 400);
        // The plan, its definition version and its bound account come from the schedule service's delivery record.
        const scheduled = readScheduledTaskSource(exec, sessionAuthority, isDirectHumanSource);
        const scope = scheduled?.planContext.read_scope;
        if (!scope || scope.tool !== PUBLISH_STATUS_READ_TOOL || scope.platform !== args.platform)
          throw new PlatformBridgeError("PUBLISH_ACCOUNT_READ_SCHEDULE_REQUIRED", "账号管理页查阅只在已保存的视频号查阅计划投递中可用；核对某条作品请提供manifestPath", 409);
        const bound = scheduled.readAccount;
        // The Host gates refuse an unbound plan with SCHEDULE_PLATFORM_ACCOUNT_UNBOUND before this point; without them the read still needs the binding.
        if (!bound) throw new PlatformBridgeError("PUBLISH_ACCOUNT_READ_BINDING_REQUIRED", "此查阅计划缺少已确认的视频号目标账号，本次未读取管理页。", 409);
        if (Object.hasOwn(args, 'scheduleId') && args.scheduleId !== bound.scheduleId)
          throw new PlatformBridgeError("SCHEDULE_TOOL_OUT_OF_SCOPE", "所给计划不是本次投递的计划，本次未读取管理页。", 409);
        const binding = await sessionAuthority.scheduleChannelsAccount?.(exec.agent, bound.scheduleId);
        scheduled.assertActivePlan();
        if (!binding || binding.accountId !== bound.accountId || binding.version !== bound.definitionVersion)
          throw new PlatformBridgeError("SCHEDULE_PLATFORM_ACCOUNT_CHANGED", "计划绑定的视频号账号或计划版本已变化，本次未读取管理页。", 409);
        if (typeof publisher.readAccountManagement !== 'function')
          throw new PlatformBridgeError("PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE", "当前发布服务不含账号管理页只读查阅", 503);
        const read = await publisher.readAccountManagement({ platform: args.platform,
          account: { id: binding.accountId, displayName: binding.displayName ?? null },
          schedule: { id: bound.scheduleId, definitionVersion: bound.definitionVersion, bindingRevision: binding.bindingRevision,
            scheduledAt: bound.scheduledAt, ...(bound.runId === undefined ? {} : { runId: bound.runId }) } });
        scheduled.assertActivePlan();
        return read;
      }
      if (!isRecord(args) || typeof args.manifestPath !== "string" || !getPlatformRegistration(args.platform) ||
          ![2,3,4].includes(Object.keys(args).length) || Object.keys(args).some((key) => !["manifestPath", "platform", "intentId", "inspectVisibility", "inspectExistingDraft", "inspectCurrentPreview", "inspectAccountManagement"].includes(key)) ||
          (Object.hasOwn(args,'inspectAccountManagement')&&(args.inspectAccountManagement!==true||args.platform!=='douyin'||Object.keys(args).length!==3)) ||
          (Object.hasOwn(args,'inspectCurrentPreview')&&(args.inspectCurrentPreview!==true||args.platform!=='douyin'||!Object.hasOwn(args,'intentId')||Object.keys(args).length!==4)) ||
          (Object.keys(args).length===4&&!Object.hasOwn(args,'inspectCurrentPreview')) ||
          (Object.hasOwn(args,'inspectExistingDraft')&&(args.inspectExistingDraft!==true||args.platform!=='douyin')) ||
          (Object.hasOwn(args,'inspectVisibility')&&(args.inspectVisibility!==true||args.platform!=='wechat_channels'||Object.hasOwn(args,'intentId'))) ||
          (Object.hasOwn(args,'intentId') && !/^[0-9a-f]{64}$/.test(args.intentId ?? ''))) {
        throw new PlatformBridgeError(
          "PUBLISH_STATUS_READ_INPUT_INVALID",
          "platform_publish_status_read需要manifestPath、已登记的平台及其支持的读取选项",
          400,
        );
      }
      const read = await publisher.readStatus({ manifestPath: args.manifestPath, platform: args.platform,
        ...(Object.hasOwn(args,'intentId')?{intentId:args.intentId}:{}),...(args.inspectVisibility===true?{inspectVisibility:true}:{}),
        ...(args.inspectCurrentPreview===true?{inspectCurrentPreview:true}:{}),
        ...(args.inspectAccountManagement===true?{inspectAccountManagement:true}:{}),
        ...(args.inspectExistingDraft===true?{inspectExistingDraft:true}:{}) }, { signal: exec.signal });
      const original = read?.original_execution;
      const successor = original?.superseded_by;
      if (successor) {
        // This is a read of the old attempt. Never absorb it into the active row or its follow-ups.
        const root = await publisher.taskRootOf(args.intentId);
        const current = await publisher.taskStates.get(root, args.platform);
        if (!current || args.platform !== 'kuaishou' || read.platform !== args.platform ||
            read.intent_id !== args.intentId || original.intent_id !== args.intentId ||
            root !== successor.task_id || current.intent_id !== successor.intent_id || current.attempt !== successor.attempt ||
            current.state !== 'FAILED_NO_WRITE' || current.publication !== 'NOT_SUBMITTED' || current.submit_actions !== 0 ||
            canonicalDigest(current) !== successor.row_sha256) {
          throw new PlatformBridgeError('DIRECT_PUBLISH_RESUME_BINDING_INVALID', '读取期间原任务记录已变化，请重新核验。', 409);
        }
        const task = publishTaskResult({taskId: root, platforms: [args.platform],
          records: {kuaishou: {state: original.state, publication: original.publication}}, manifestPath: args.manifestPath});
        Object.assign(task.platforms.kuaishou, {intent_id: args.intentId, next: 'STATUS_READ_ONLY'});
        return {...read, publish_task: task};
      }
      // PB-09: a read can move a stored state forward (submitted, published); never back.
      // It never writes to the platform; in the Host store it only moves a record forward
      // and records list-read observations for the REMOVED rule (R8A B3).
      let row = null, ambiguous = false;
      if (publisher.taskStates && read?.platform === args.platform) {
        let candidates = [];
        if (Object.hasOwn(args, 'intentId') && typeof publisher.taskRootOf === 'function') {
          const rootId = await publisher.taskRootOf(args.intentId);
          // Kuaishou can return the current child after proving a zero-effect retry of the requested one.
          if (read.intent_id === args.intentId || (args.platform === 'kuaishou' && read.requested_intent_id === args.intentId && read.task_intent_id === rootId)) {
            const current = await publisher.taskStates.get(rootId, args.platform).catch(() => null);
            if (current && (current.intent_id ?? current.task_id) === read.intent_id) candidates = [current];
          }
        } else if (!Object.hasOwn(args, 'intentId') && typeof publisher.readManifestBinding === 'function' &&
            typeof publisher.taskStates.recordsForWork === 'function') {
          const binding = await publisher.readManifestBinding(args.manifestPath, [args.platform], {
            workIdentityOnly: args.platform === 'wechat_channels',
          }).catch(() => null);
          if (binding && read.package_id === binding.package_id && read.manifest_sha256 === binding.manifest_sha256 &&
              read.source_video_sha256 === binding.content?.video_sha256) {
            candidates = await publisher.taskStates.recordsForWork({ package_id: binding.package_id,
              video_sha256: read.source_video_sha256 }, args.platform).catch(() => []);
          }
        }
        // The work index groups revisions sharing the same video. Only one original submission may own a read.
        for (const candidate of candidates) {
          if (candidate.work && !candidate.unreadable && (candidate.work.package_id !== read.package_id ||
              candidate.work.video_sha256 !== read.source_video_sha256)) continue;
          const matches = candidate.unreadable ? null : await publisher.matchesOriginalSubmission?.(candidate.intent_id ?? candidate.task_id, read);
          if (matches === false) continue;
          if (matches !== true || row) { ambiguous = true; row = null; break; }
          row = candidate;
        }
        if (row) {
          const visible = read.inspection?.management_visible_evidence;
          const result = { ...read, final_publication_verified: read.final_publication_verified === true || read.status === 'PUBLISHED_VERIFIED'
            && read.inspection?.final_publication_verified === true,
            management_status: visible?.management_status ?? read.management_status,
            management_visible_evidence: visible ?? read.management_visible_evidence };
          row = await absorbPlatformResult(publisher.taskStates, row.task_id, args.platform, result).catch(() => null) ?? row;
          const observation = listReadObservation(read);
          if (observation && typeof publisher.taskStates.observeListRead === 'function')
            row = await publisher.taskStates.observeListRead(row.task_id, args.platform, observation).catch(() => row);
        }
      }
      const annotated = followups && !ambiguous ? await followups.annotateRemoval(read, { manifestPath: args.manifestPath,
        platform: args.platform, matchesOriginal: publisher.matchesOriginalSubmission }) : read;
      if (!publisher.taskStates || !annotated || typeof annotated !== 'object') return annotated;
      const parent = !row && args.platform === 'wechat_channels' && typeof publisher.parentTaskForCopyRead === 'function'
        ? await publisher.parentTaskForCopyRead(args.manifestPath, read) : null;
      if (parent && args.intentId && read.schema_version === 'baishang-bound-compose-status-read.v1') row = parent;
      const task = publishTaskResult({ taskId: row?.task_id ?? parent?.task_id ?? null, platforms: [args.platform],
        records: row ? { [args.platform]: row } : {}, results: row ? {} : { [args.platform]: read }, manifestPath: args.manifestPath });
      if (parent && read.status === 'READ_UNCERTAIN') task.platforms[args.platform].next = 'STATUS_READ_ONLY';
      return { ...annotated, publish_task: task };
    },
    presentCall: (args) => ({ card: "generic", title: "只读核验平台发布状态", kind: "read", rawInput: args }),
  };
}

export function createPublishTargetResolveTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_TARGET_RESOLVE_TOOL,
    description: "Resolve the single explicit fresh publish target from the fixed append-only workspace index. The Host invokes the SHA-pinned existing-READY validator under a no-network, write-denied sandbox and fully replays fresh/content/source/ledger checks; a workspace READY or PASS receipt alone is never trusted. It grants no publish authority and performs zero adapter, CDP, upload, submit or ledger-write operations.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {},
      required: []
    },
    output: genericOutput,
    async execute(args, exec) {
      owner(exec, workspaceRoot);
      if (!isRecord(args) || Object.keys(args).length !== 0) {
        throw new PlatformBridgeError("INVALID_TOOL_INPUT", "platform_publish_target_resolve不接受模型提供的路径、账号或资产绑定", 400);
      }
      const runtimeExecutor = await resolveExecutor(executor);
      return resolvePublishTarget({
        workspaceRoot,
        inspectLedgerEligibility: (input) => runtimeExecutor.inspectPublishTargetEligibility(input)
      });
    },
    presentCall: () => ({ card: "generic", title: "Resolve one fresh local publish target", kind: "read", rawInput: {} })
  };
}

export function prepareAccountIdentityRead(args) {
  void args;
  throw new PlatformBridgeError(
    "LEGACY_ACCOUNT_IDENTITY_INPUT_BLOCKED",
    "模型提供平台或expected账号的旧身份探查入口已永久关闭；仅允许当前人工显式指令触发Host绑定的三平台单次核检",
    409
  );
}

export function createAccountIdentityReadTool(executor, workspaceRoot) {
  return {
    name: ACCOUNT_IDENTITY_READ_TOOL,
    description: "Run one explicitly human-requested, single-use tri-platform account identity check against the sole current fresh target. The Host derives all expected accounts from the validated target; the model cannot provide platform or account values. This diagnostic grants no publish authority and never uploads or submits.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {},
      required: []
    },
    output: genericOutput,
    async execute() {
      legacyPublishToolRetired("platform_account_identity_read");
    },
    presentCall: () => ({ card: "generic", title: "人工显式单次三平台账号核检", kind: "read", rawInput: {} })
  };
}

export function createCreatorReadTool(executor, workspaceRoot) {
  return {
    name: CREATOR_READ_TOOL,
    description: "Safely read the three creator-management sessions and same-day duplicate evidence through the Host-controlled adapter. This tool never uploads, submits, publishes, or reads credentials from files. Inputs are only final manifestPath and a new read-evidence outputDir inside publish-records.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { manifestPath: pathProperty, outputDir: pathProperty },
      required: ["manifestPath", "outputDir"]
    },
    output: genericOutput,
    async execute() {
      legacyPublishToolRetired("platform_creator_read");
    },
    presentCall: (args) => ({ card: "generic", title: "后台自动防误发与查重", kind: "read", rawInput: args })
  };
}

export function createCreatorLoginCheckpointResumeTool(executor, workspaceRoot) {
  return {
    name: CREATOR_LOGIN_CHECKPOINT_RESUME_TOOL,
    description: "Resume only a task-bound, same-process ordinary creator-read v4 checkpoint after a human completes an explicit login, QR scan or verification-code challenge. The acknowledgement is a capability signal, not publish authority. The Host re-checks sessions, operator permissions and same-day duplicate evidence with zero upload/submit calls while retaining the original human-intent-v1 authorization. Default account identity remains skipped; an interrupted explicit single-use account check is consumed and cannot resume. Legacy manual-v3 checkpoints are production-disabled.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { checkpointId: pathProperty, manifestPath: pathProperty, outputDir: pathProperty },
      required: ["checkpointId", "manifestPath", "outputDir"]
    },
    output: genericOutput,
    async execute() {
      legacyPublishToolRetired("platform_creator_login_checkpoint_resume");
    },
    presentCall: (args) => ({ card: "generic", title: "登录后恢复后台防误发与查重", kind: "read", rawInput: args })
  };
}

export function createPublishPrepareTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_PREPARE_TOOL,
    description: "Offline-only final publish preflight. jobPath is a workspace-relative existing job JSON; approvalPath must be an existing approval JSON under workspace approved/. Revalidates the exact manifest, fresh creator-read receipt, job, approval record digest, current-session SINGLE_USE authorization, governance digest, immutable assets and output directory, and independently repeats the sandboxed existing-READY fresh/content/source/ledger replay before and after the authoritative gate. It performs zero adapter calls, zero uploads, zero submits and does not consume authorization.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { jobPath: workspaceJobPathProperty, approvalPath: approvedApprovalPathProperty },
      required: ["jobPath", "approvalPath"]
    },
    output: genericOutput,
    async execute(args, exec) {
      owner(exec, workspaceRoot);
      const input = exactArgs(args, ["jobPath", "approvalPath"]);
      const runtimeExecutor = await resolveExecutor(executor);
      return runtimeExecutor.prepare(input);
    },
    presentCall: (args) => ({ card: "generic", title: "Offline publish preflight", kind: "read", rawInput: args })
  };
}

export function createPublishCommitTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_COMMIT_TOOL,
    description: "Consume one exact current-session SINGLE_USE approval and execute the immutable tri-platform plan through the Host-controlled adapter. jobPath is a workspace-relative existing job JSON; approvalPath must be an existing approval JSON under workspace approved/. The Host repeats the pinned sandboxed existing-READY replay at the pre-seal and final pre-consume fences before any external action. Each platform is limited to one upload call and one submit call; clicks/POSTs are never retried. Any ambiguous result becomes UNCERTAIN and stops remaining platforms. A successful result is only SUBMITTED, never proof of public publication.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { jobPath: workspaceJobPathProperty, approvalPath: approvedApprovalPathProperty },
      required: ["jobPath", "approvalPath"]
    },
    output: genericOutput,
    async execute() {
      legacyPublishToolRetired("platform_publish_commit");
    },
    presentCall: (args) => ({ card: "generic", title: "Execute direct SINGLE_USE tri-platform publish", kind: "execute", rawInput: args })
  };
}

export function createPublishReconcileTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_RECONCILE_TOOL,
    description: "Local fail-closed crash reconciliation. It never opens a platform, uploads, submits or retries. A STARTED operation without a completed ledger transition becomes an absorbing UNCERTAIN state for manual management-page reconciliation.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { approvalId: pathProperty },
      required: ["approvalId"]
    },
    output: genericOutput,
    async execute(args, exec) {
      owner(exec, workspaceRoot);
      const input = exactArgs(args, ["approvalId"]);
      const runtimeExecutor = await resolveExecutor(executor);
      return runtimeExecutor.reconcile(input);
    },
    presentCall: (args) => ({ card: "generic", title: "Reconcile interrupted publish ledger", kind: "execute", rawInput: args })
  };
}

export function createPublishRecoveryReadTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_RECOVERY_READ_TOOL,
    description: "Production-disabled historical recovery entry. 0.6.1 always fails closed with LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED before owner, session, argument, authority, adapter or ledger processing; it performs no platform read or write.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        approvalId: pathProperty,
        jobPath: workspaceJobPathProperty,
        outputDir: pathProperty
      },
      required: ["approvalId", "jobPath", "outputDir"]
    },
    output: genericOutput,
    async execute(_args, _exec) {
      legacyRecoveryAccountPolicyDisabled();
    },
    presentCall: (args) => ({ card: "generic", title: "Inspect uncertain Douyin upload without mutation", kind: "read", rawInput: args })
  };
}

export function createPublishRecoveryAuthorizeTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_RECOVERY_AUTHORIZE_TOOL,
    description: "Production-disabled historical recovery-grant entry. 0.6.1 always fails closed with LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED before owner, session, argument, authority, adapter or ledger processing and cannot sign a grant.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        approvalId: pathProperty,
        jobPath: workspaceJobPathProperty,
        recoveryReceiptPath: pathProperty
      },
      required: ["approvalId", "jobPath", "recoveryReceiptPath"]
    },
    output: genericOutput,
    async execute(_args, _exec) {
      legacyRecoveryAccountPolicyDisabled();
    },
    presentCall: (args) => ({ card: "generic", title: "Authorize one Host-only recovery attempt", kind: "execute", rawInput: args })
  };
}

export function createPublishManualReconciliationReadTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_MANUAL_RECONCILIATION_READ_TOOL,
    description: "Production-disabled historical manual-reconciliation entry. 0.6.1 always fails closed with LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED before owner, session, argument, authority, adapter or ledger processing; it performs no platform read or write.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        approvalId: pathProperty,
        jobPath: workspaceJobPathProperty,
        outputDir: pathProperty
      },
      required: ["approvalId", "jobPath", "outputDir"]
    },
    output: genericOutput,
    async execute(_args, _exec) {
      legacyRecoveryAccountPolicyDisabled();
    },
    presentCall: (args) => ({ card: "generic", title: "Read-only manual reconciliation of uncertain Douyin upload", kind: "read", rawInput: args })
  };
}

export function createPublishManualContinuationAuthorizeTool(executor, workspaceRoot) {
  return {
    name: PUBLISH_MANUAL_CONTINUATION_AUTHORIZE_TOOL,
    description: "Production-disabled historical manual-continuation grant entry. 0.6.1 always fails closed with LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED before owner, session, argument, authority, adapter or ledger processing and cannot sign a continuation grant.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        approvalId: pathProperty,
        jobPath: workspaceJobPathProperty,
        manualReconciliationReceiptPath: pathProperty
      },
      required: ["approvalId", "jobPath", "manualReconciliationReceiptPath"]
    },
    output: genericOutput,
    async execute(_args, _exec) {
      legacyRecoveryAccountPolicyDisabled();
    },
    presentCall: (args) => ({ card: "generic", title: "Authorize one task-scoped manual continuation grant", kind: "execute", rawInput: args })
  };
}
