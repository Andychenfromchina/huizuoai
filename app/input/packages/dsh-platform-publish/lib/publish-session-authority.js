import { PlatformBridgeError } from './contracts.js';
import { SessionAccessScope } from '@deepseek-ai/dsh-session-query';

const fail=()=>{throw new PlatformBridgeError('PLATFORM_TOOL_MAIN_AGENT_REQUIRED',
  '平台工具只允许顶层主员工或由当前人工接手的非委派分支；复制的祖先历史不能授权发布',409);};
const identity = value => value?.[Symbol.for('cordis.original')] ?? value;

export function isPublishBranchSession(exec) {
  return exec?.agent?.session?.header?.parentSession!==undefined;
}

// Host 兼容：0.1.2-rc.1 的 Session 类只暴露 snapshotEvents()，普通数组通过
// session.events 提供；两者都缺失时返回 undefined（调用方按既有语义 fail closed）。
export function sessionEvents(session) {
  try {
    const events = session?.events;
    if (Array.isArray(events)) return events;
    const snapshotEvents = session?.snapshotEvents;
    if (typeof snapshotEvents !== 'function') return undefined;
    const snapshot = snapshotEvents.call(session);
    return Array.isArray(snapshot) ? snapshot : undefined;
  } catch {
    return undefined;
  }
}

// The Host creates this closure at registration. Neither a model-supplied tool
// argument nor a copied session header can assert runtime root membership.
export function createPublishSessionAuthority(ctx) {
  let accessScope;
  const isRuntimeRoot=agent=>{
    try {return ctx?.agents?.get?.(agent.id)===agent&&ctx.agents.roots().includes(agent);}
    catch{return false;}
  };
  return Object.freeze({
    isRuntimeRoot,
    captureMember(exec) {
      const agent = exec?.agent, session = agent?.session;
      if (!isRuntimeRoot(agent) || ctx.sessions?.get?.(agent.id) !== session) fail();
      const service = ctx.get('membershipSession');
      const member = service?.captureBusinessSession?.();
      if (!member?.accountOwner?.memberId || !member.accountOwner.platformOrigin || typeof member.assertCurrent !== 'function')
        throw new PlatformBridgeError('MEMBERSHIP_LOGIN_REQUIRED', '请先登录当前汇作账号', 409);
      const access = (accessScope ??= new SessionAccessScope(ctx)).capture(exec.signal);
      const assertCurrent = () => {
        member.assertCurrent();
        access.assertCurrent(session.header);
        if (identity(ctx.get('membershipSession')) !== identity(service) || !isRuntimeRoot(agent) || ctx.sessions.get(agent.id) !== session) fail();
      };
      assertCurrent();
      return Object.freeze({ accountOwner: Object.freeze({ ...member.accountOwner }), assertCurrent });
    },
    currentGoal(agent) {
      if(!isRuntimeRoot(agent)||agent.status!=='running'||ctx.agents.currentInitiator?.()!==agent)
        throw new PlatformBridgeError('PUBLISH_PLAN_OWNER_INVALID','计划只能由其当前Host主员工驱动执行',409);
      return ctx.goals?.get(agent);
    },
    currentScheduleDelivery(agent,messageId) {
      if(!isRuntimeRoot(agent)||ctx.sessions?.get?.(agent.id)!==agent.session||agent.status!=='running'||ctx.agents.currentInitiator?.()!==agent)
        throw new PlatformBridgeError('PUBLISH_PLAN_OWNER_INVALID','定时计划只能由其当前Host主员工驱动执行',409);
      return ctx.get('schedule')?.captureDelivery(agent.id,messageId);
    },
    /**
     * The member-confirmed Channels account of one saved schedule, read from the schedule service's own record under
     * the current member's admission. Tool arguments never supply an account.
     * @param {object} agent The Host main agent driving the delivery.
     * @param {string} scheduleId Schedule the current delivery belongs to.
     * @returns {Promise<{version: string, bindingRevision: string, accountId: string, displayName: string}|null>} The
     *   binding for the current definition version, or null when there is none or it cannot be read.
     */
    async scheduleChannelsAccount(agent,scheduleId) {
      if(!isRuntimeRoot(agent)||ctx.sessions?.get?.(agent.id)!==agent.session||agent.status!=='running'||ctx.agents.currentInitiator?.()!==agent)
        throw new PlatformBridgeError('PUBLISH_PLAN_OWNER_INVALID','定时计划只能由其当前Host主员工驱动执行',409);
      const schedule=ctx.get('schedule'),persistence=ctx.get('sessionPersistence'),admission=persistence?.captureAdmission?.();
      if(typeof schedule?.channelsReadAccount!=='function'||!admission)return null;
      const current=await schedule.channelsReadAccount({id:scheduleId,sessionId:agent.id},undefined,()=>persistence.assertAdmission(admission));
      return current?.code||!current?.accountId||!current.bindingRevision?null
        :{version:current.version,bindingRevision:current.bindingRevision,accountId:current.accountId,displayName:current.displayName};
    },
  });
}

export function publishSessionEvents(exec,authority,isDirectHumanSource) {
  const agent=exec?.agent,session=agent?.session,header=session?.header,events=sessionEvents(session);
  if(!isPublishBranchSession(exec))return events;
  if(!header||![0,3,4].includes(header.version)||typeof header.id!=='string'||!header.id||
    session.id!==header.id||agent.id!==header.id||typeof header.parentSession!=='string'||
    !header.parentSession||header.parentSession===header.id||header.agentPreset!=='new-media'||
    // Host live forks omit depth; JSONL persistence serializes that absence
    // as zero. Neither shape alone proves root status: the registry does.
    header.origin!==undefined||(header.delegationDepth!==undefined&&header.delegationDepth!==0)||
    !Number.isSafeInteger(header.createdAt)||header.createdAt<0||
    !Array.isArray(events)||
    authority?.isRuntimeRoot?.(agent)!==true)fail();

  // RC1, V3 and V4 keep the inherited prefix on Session and return a contiguous full log.
  // Legacy seedLength is an absolute seq boundary, including sparse historical reads.
  const rc1=Object.hasOwn(header,'isSeeded');
  // V3 and V4 never use the legacy seedLength header; do not accept a mixed format.
  if((header.version===3||header.version===4)&&!rc1)fail();
  const inheritedBoundary=rc1?session.inheritedEventCount:header.seedLength;
  if(!Number.isSafeInteger(inheritedBoundary)||inheritedBoundary<0||
    (rc1?(header.isSeeded!==true||Object.hasOwn(header,'seedLength')||inheritedBoundary>events.length):
      session.inheritedEventCount!==undefined))fail();
  const local=[];
  let previous=-1;
  for(const event of events) {
    if(!Number.isSafeInteger(event?.seq)||event.seq<0||event.seq<=previous)fail();
    if(rc1&&event.seq!==previous+1)fail();
    previous=event.seq;
    if(event.seq>=inheritedBoundary) {
      // Never hide a malformed local cancellation or turn/end by filtering it
      // out of history. A local timestamp outside the creation bound is fatal.
      if(!Number.isSafeInteger(event.time)||event.time<header.createdAt)fail();
      local.push(event);
    }
  }
  const start=local.findLastIndex(event=>event.type==='turn/start');
  const turn=local[start]?.data?.turn;
  if(start<0||!Number.isSafeInteger(turn)||turn<0||
    local.slice(start+1).some(event=>event.type==='turn/end'&&event.data?.turn===turn))fail();
  const humans=local.slice(start+1).filter(event=>event.type==='user/message'&&
    event.data?.role==='user'&&isDirectHumanSource(event.data.source));
  if(humans.some(event=>typeof event.data.id!=='string'||!event.data.id))fail();
  return local;
}

export function assertBranchHasLocalPublishTask(exec,dialogue) {
  // The dialogue resolver returns null for a standalone "continue" or legacy
  // resume. A branch must first contain its own explicit human publish request.
  if(isPublishBranchSession(exec)&&!dialogue)fail();
}
