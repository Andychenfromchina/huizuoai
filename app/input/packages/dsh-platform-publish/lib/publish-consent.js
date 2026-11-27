import { randomUUID } from 'node:crypto';
import { canonicalDigest, PlatformBridgeError, isRecord, normalizeHumanCommandText } from './contracts.js';
import { isDirectHumanSource, publishEventText } from './publish-task-dialogue-authority.js';
import { sessionEvents } from './publish-session-authority.js';
import { isChatCancellation, chatCancellationScope } from './chat-cancellation.js';
import { isTaskPublishClause, taskClauses } from '../../dsh-delivery-results/lib/task-language.js';

const SCHEMA = 'publish-user-consent.v1';
const fail = (code, message) => { throw new PlatformBridgeError(code, message, 409); };
const ownerKey = owner => `baishang-platform-publish/member-${canonicalDigest(owner)}`;
const identity = value => value?.[Symbol.for('cordis.original')] ?? value;

// Only a direct command is a decision. Quoted prose, code, attachments and questions
// are not interpreted as a command, even inside a native human message.
export function publishDecisionText(text) {
  if (typeof text !== 'string' || /[`<>\n\r“”「」『』"？?]/u.test(text) || /^\s*[>'‘]/u.test(text)) return '';
  return text.trim().replace(/[。！!，,；;]+$/gu, '').trim();
}

export function publishConsentDecision(text, platforms) {
  let command = publishDecisionText(text);
  // A reply may repeat the destinations on the visible preview. Keep that
  // ordinary wording within the existing card rather than losing the reply.
  const destination = command.match(/^(.*?)(?:到|至)\s*(.+)$/u);
  if (destination) {
    const names = {抖音:'douyin',快手:'kuaishou',视频号:'wechat_channels',微信视频号:'wechat_channels'};
    const selected = destination[2].split(/[、,，和与及/]+/u).map(name => names[name.trim()]);
    if (!platforms?.length || selected.some(name => !platforms.includes(name))
      || platforms.some(name => !selected.includes(name))) return null;
    command = destination[1].trim();
  }
  if (!command) return null;
  if (/^(?:确认发布[，,\s]*)?(?:以后|今后)?(?:记住(?:我的)?发布授权|发布不用再确认|发布无需再次确认)$/u.test(command)) return 'APPROVE_AND_REMEMBER';
  if (/^(?:请)?(?:撤销|取消|收回)(?:我(?:的)?)?(?:已记住的|记住的|自动|长期|所有)?发布授权$/u.test(command)
    || /^(?:请)?(?:以后|今后)(?:每次|每一次)(?:发布)?(?:都)?(?:要|需要|必须)?(?:再次|重新)?确认$/u.test(command)
    || /^(?:请)?(?:不要再|不再)(?:记住|自动)(?:我的)?发布授权$/u.test(command)) return 'REVOKE';
  if (/^(?:(?:好的?|可以|没问题|嗯)[，,\s]*)?(?:请|现在|直接|马上|立即)?(?:确认发布|同意发布|可以发布|可以发了|发布|发|发吧|发出去|开始发布|按上面的发|按这个方案发布|就这样发布|照这个发|确认|同意|可以|好|好的|没问题)(?:吧|了)?$/u.test(command)
    || /^(?:ok[ ,]*)?(?:yes[ ,]*)?(?:go ahead(?: and (?:publish|post)(?: it)?)?|(?:please )?(?:publish|post)(?: it)?(?: now)?)$/iu.test(command)) return 'APPROVE';
  if (isChatCancellation(command)) {const scope=chatCancellationScope(command);return !scope?null:scope.platforms===null?'CANCEL':'CANCEL_PLATFORMS';}
  return null;
}

function humanPublishCommand(text) {
  // The caller has already resolved the native human task source. Inspect its
  // instructions, not the formatting/materials in that message; leave the full
  // original text and digest bound to the task. A short consent reply has a
  // deliberately different grammar (publishConsentDecision stays unchanged).
  return normalizeHumanCommandText(text)
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, ' ')
    .replace(/^\s*>[^\n]*(?:\n|$)/gmu, ' ')
    .replace(/<(attachment|untrusted_text|file|document)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
    .replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|‘[^’]*(?:’|$)|《[^》]*(?:》|$)|"(?:\\.|[^"\\])*(?:"|$)|(?<![\p{L}\p{N}])'[^']*(?:'|$)|`[^`]*(?:`|$)/gu, '\uE000')
    .replace(/(?:^|\n)\s*(?:(?:附件(?:正文|内容)?|原文|引用)\s*[:：]|(?:刚刚|刚才|之前|上次)?(?:你|我|他|她)(?:说过|提到|说)\s*[,，:：]|(?:在)?(?:说明文档|说明|文档|原文|指令)(?:里|中|上)?(?:写着|写道|提到)\s*[,，:：])[\s\S]*$/gmu, '')
    .replace(/(?:^|[\n,，;；。])\s*[^\n,，;；。]*?(?:(?:标题|文案|描述|title|caption)\s*(?:改成|改为|写成|写为|设为|是|为|[:：])|(?:指令|原话|原文|命令)\s*(?:是|为|[:：]))\s*[:：]?\s*(?:\uE000|[^\n]*)/giu, ' ')
    .replace(/\uE000/gu, ' ').trim();
}

// P-1 (round 4, review): which platforms start ticked on a card is the Host's
// reading of the user's own message, never the employee's argument alone. It is
// deliberately narrow: a platform starts ticked only when the user asked to publish
// there (「发到抖音和快手」「发布这条视频到抖音」「快手也发」) or said every platform
// (「三个平台」). A message with a negation or an exclusion ticks nothing. A miss
// only means the user ticks it; a wrong tick is what this must avoid.
const PLATFORM_WORDS = Object.freeze([['wechat_channels', '微信视频号|视频号|wechat[ _]?channels'], ['douyin', '抖音|douyin'], ['kuaishou', '快手|kuaishou']]);
const NAMES = PLATFORM_WORDS.map(([, words]) => words).join('|');
// Names may also be written back to back with no separator (「发布抖音视频号快手」).
const NAME_LIST = `(?:${NAMES})(?:(?:\\s*[、,，和与及跟/]\\s*)?(?:${NAMES}))*`;
const EVERY_PLATFORM = /(?:全部|所有|三个|3个|每个|各个)平台|(?<![安完健齐])全平台/u;
const DESTINATION = `(?:${NAME_LIST}|${EVERY_PLATFORM.source})`;
const PUBLISH_THEN_NAMES = new RegExp(`(?:发布|发|上传|投)(?:[^，。！？,.!?、；;\\n]{0,8}?(?:到|去|在|上))?\\s*(${DESTINATION})`, 'giu');
const NAMES_THEN_PUBLISH = new RegExp(`(${DESTINATION})\\s*(?:都|也|再|上)?\\s*(?:公开)?(?:立即)?(?:发布|发|上传)`, 'giu');
const NOT_THERE = /不要|不用|不发|别发|先别|除了|其他|其它|以外|之外|除去|排除/u;
export function platformsNamedByUser(text, offered, { requireAction = false } = {}) {
  if (typeof text !== 'string' || !Array.isArray(offered)) return [];
  if (requireAction) {
    const commands = [];
    for (const clause of taskClauses(humanPublishCommand(text), { splitDataLabels: false })) {
      const hold = chatCancellationScope(clause);
      if (hold?.platforms === null) return [];
      if (hold) offered = offered.filter(platform => !hold.platforms.includes(platform));
      else if (!NOT_THERE.test(clause) || PLATFORM_WORDS.some(([, words]) => new RegExp(words, 'iu').test(clause))) commands.push(clause);
    }
    text = commands.join('，');
  }
  if (NOT_THERE.test(text)) return [];
  if (!requireAction && EVERY_PLATFORM.test(text)) return [...offered];
  const named = new Set();
  for (const pattern of [PUBLISH_THEN_NAMES, NAMES_THEN_PUBLISH]) for (const match of text.matchAll(pattern)) {
    if (EVERY_PLATFORM.test(match[1])) return [...offered];
    for (const [platform, words] of PLATFORM_WORDS) if (new RegExp(words, 'iu').test(match[1])) named.add(platform);
  }
  return offered.filter(platform => named.has(platform));
}

export function isHumanPublishTask(text) {
  const command = humanPublishCommand(text);
  if (!command || isChatCancellation(command) || publishConsentDecision(command) === 'REVOKE') return false;
  if (/^(?:(?:请|帮我|麻烦|先|仅|只)\s*)*(?:阅读|看看|看一下|查看|查询|查一下|查进度|解释|分析|总结|翻译|告诉我|教我|说明|预览)|^(?:publish|post|upload)\s*\(/iu.test(command)) return false;
  if (/[?？]|(?:如何|怎么|怎样|是否|能否|可否|能不能|要不要|可不可以|需不需要)[^。!！\n]*(?:发布|发到|发出去|上传)|(?:发布|发到|发出去|上传)[^。!！\n]*(?:吗|么|呢)(?:\s|[。!！]|$)/u.test(command)
    || /(?:仅|只)(?:需要|需|要)?(?:准备|生成|制作|预览)|(?:准备|生成|制作)[^。!！\n]*(?:预览|草稿)|\b(?:only\s+(?:prepare|preview|draft)|(?:how|whether|can|should)\b[^.!\n]*\b(?:publish|post|upload))\b/iu.test(command)) return false;
  if (/(?:^|[，,。；;\n])\s*(?:进度|状态|结果)(?:如何|怎样|怎么样|到哪|是什么)|(?:发布|上传|投稿|发到|发抖音|发快手|发视频号)[^，,。；;\n]*了没(?:有)?(?:[呀啊呢]?\s*(?:[，,。！!]|$))|\b(?:publish|post|upload)\s+(?:status|progress|history)\b/iu.test(command)) return false;
  if (/(?:只|仅)(?:要|需|需要)?(?:改|修改|编辑|更新)(?:一下|下)?(?:标题|文案)|(?:发布|上传|投稿)[^，,。；;\n]*前(?:先|只|仅)?(?:改|修改|编辑|更新)(?:一下|下)?(?:标题|文案)/u.test(command)) return false;
  if (publishConsentDecision(command) === 'APPROVE') return /发布|发|\b(?:publish|post)\b/iu.test(command);
  if (/(?:不要|禁止|不能|别|不许|暂不|先不|切勿|请勿|勿)\s*(?:再|自动|直接)?\s*(?:发布|发到|上传|投稿)|\b(?:don't|do not|never)\s+(?:publish|post|upload)\b/iu.test(command)
    || /如果|假如|假设|要是|除非|比如|例如|转述|引用|听说|据说|(?:他|她|客户|老板)(?:说|要求)|\b(?:if|unless|for example)\b/iu.test(command)) return false;
  const clauses = command.split(/[，,；;。\n]+/u).map(clause => clause.trim()).filter(Boolean);
  const sourcePrefix = /^(?:请)?(?:把|将)\s*(?:(?:这|那|该|原)(?:个|条|段|份|些)?)?(?:素材|视频|短片)(?:[甲乙丙丁戊己庚辛壬癸]|[a-z0-9]+)?\s*(?=(?:剪好|做好)(?:再|就)?(?:自动)?(?:发|上传))/iu;
  if (!clauses.some(clause => sourcePrefix.test(clause))) return clauses.some(isTaskPublishClause);
  // Read the full handoff. Anything beyond its destination, an already quoted
  // title, or an explicit waiver may qualify the user's publishing instruction.
  const actions = clauses.filter(clause => !/^(?:标题|文案)(?:用|为|是)$/u.test(clause)
    && !/^(?:不用|无需|不必)(?:再)?等(?:我|我们)?确认$/u.test(clause));
  return actions.length === 1 && isTaskPublishClause(actions[0].replace(sourcePrefix, ''));
}

/** Destinations for a production handoff come from the native instruction and its tool selection. */
export function productionPublishPlatforms(human, requested) {
  const text = human.requirements?.humanMessageId === human.humanMessageId ? human.requirements.text : human.rawText;
  const command = humanPublishCommand(text);
  const hold = chatCancellationScope(command);
  if (hold?.platforms === null) return [];
  const instruction = hold
    ? taskClauses(command, {splitDataLabels:false}).filter(clause => !isChatCancellation(clause)).join('，')
    : command;
  if (!isHumanPublishTask(instruction)) return [];
  const named = platformsNamedByUser(instruction, PLATFORM_WORDS.map(([id]) => id), {requireAction:true});
  return requested.filter(id => !hold?.platforms.includes(id) && (!named.length || named.includes(id)));
}

export function isDirectHumanPublishTask(text) {
  return isHumanPublishTask(text) && /(?:直接|马上|立即)(?:发布|发到|发出去|发)|\b(?:publish|post)\b.*\bnow\b/iu.test(humanPublishCommand(text));
}

/** Uses the existing Host grant-record store, exclusively our non-secret namespace.
 * No credential value, login record, model flag, or global local-member is read.
 * Records are settings; each actual task still mints an in-memory signed intent.
 */
export function createPublishConsent({ ctx, sessionAuthority, intentAuthority }) {
  const pending = new Map(), cards = new Map(), active = new Map(), seen = new Map();
  const queues = new Map(), failures = new Map(), versions = new Map(), cancelled = new Map(), cancelledPlatforms = new Map();
  const epoch = key => versions.get(key) ?? 0;
  const bump = key => versions.set(key, epoch(key) + 1);
  function capture(exec) {
    const member = sessionAuthority.captureMember(exec);
    const store = ctx.get('credentials');
    const registration = ctx.reflect?._getImpl?.('credentials');
    if (typeof store?.readRecord !== 'function' || typeof store?.modifyRecord !== 'function')
      fail('PUBLISH_CONSENT_STORE_UNAVAILABLE', '发布授权记录服务不可用');
    const key = ownerKey(member.accountOwner);
    const assertCurrent = () => {
      member.assertCurrent();
      if (identity(ctx.get('credentials')) !== identity(store) || ctx.reflect?._getImpl?.('credentials') !== registration)
        fail('PUBLISH_CONSENT_STORE_CHANGED', '发布授权记录服务已切换');
    };
    assertCurrent();
    return { ...member, key, store, assertCurrent };
  }
  function enqueue(member, run) {
    const task = (queues.get(member.key) ?? Promise.resolve()).then(run);
    const settled = task.then(() => { failures.delete(member.key); }, error => { failures.set(member.key, error); });
    queues.set(member.key, settled);
    return task;
  }
  async function read(member) {
    member.assertCurrent();
    const record = await member.store.readRecord(member.key);
    member.assertCurrent();
    if (!record) return null;
    const value = record.kind === 'grant' ? record.payload : null;
    if (!value || value.schema !== SCHEMA || !isRecord(value.accountOwner) || canonicalDigest(value.accountOwner) !== canonicalDigest(member.accountOwner)
      || typeof value.enabled !== 'boolean' || typeof value.revision !== 'string'
      || typeof value.ask_each_time !== 'boolean' || !Array.isArray(value.plans)
      || !value.source?.sessionId || !value.source?.messageId || !Number.isSafeInteger(value.source.seq))
      fail('PUBLISH_CONSENT_INVALID', '保存的发布授权无效，请在对话中重新确认');
    return value;
  }
  async function save(member, enabled, session, event, planCard = null, forceRemember = false) {
    const value = { schema: SCHEMA, accountOwner: member.accountOwner, enabled, revision: randomUUID(),
      source: { sessionId: session.id, messageId: event.data.id, seq: event.seq, time: event.time,
        textSha256: canonicalDigest(publishEventText(event)) } };
    await member.store.modifyRecord(member.key, previous => {
      member.assertCurrent();
      value.ask_each_time = !enabled || (!forceRemember && previous?.payload?.enabled !== true);
      value.enabled = enabled && !value.ask_each_time;
      value.plans = enabled && previous?.kind === 'grant' ? previous.payload.plans ?? [] : [];
      if (enabled && planCard?.scope.kind === 'PLAN') value.plans = [...value.plans.filter(p => p.goal_id !== planCard.scope.plan.goal_id),
        { ...planCard.scope.plan, session_id: session.id, platforms: planCard.platforms,
          visibility: Object.fromEntries((planCard.items ?? []).map(item => [item.platform, item.publication_mode ?? null])) }];
      return { kind: 'grant', payload: value };
    });
    member.assertCurrent();
    const persisted = await read(member);
    if (persisted?.revision !== value.revision) fail('PUBLISH_CONSENT_SAVE_UNCONFIRMED', '发布授权保存结果未确认');
    return persisted;
  }
  function nativeEvent(exec, event) {
    const session = exec?.agent?.session;
    const inherited = Object.hasOwn(session?.header ?? {}, 'isSeeded') ? session.inheritedEventCount : session?.header?.seedLength;
    return event?.type === 'user/message' && event.data?.role === 'user' && isDirectHumanSource(event.data.source)
      && typeof event.data.id === 'string' && event.data.id.length > 0 && Number.isSafeInteger(event.seq)
      && Number.isSafeInteger(event.time) && sessionEvents(session)?.some(e => e === event ||
        (e.seq === event.seq && canonicalDigest(e) === canonicalDigest(event)))
      && (session.header.parentSession === undefined || (Number.isSafeInteger(inherited)
        && event.seq >= inherited && event.time >= session.header.createdAt));
  }
  function observe(exec, event) {
    if (!nativeEvent(exec, event)) return Promise.resolve();
    const member = capture(exec), session = exec.agent.session;
    // snapshotEvents may return new objects; the Host's append sequence is stable.
    if (event.seq <= (seen.get(session.id) ?? -1)) return Promise.resolve();
    seen.set(session.id, event.seq);
    const waiting = pending.get(session.id);
    const decision = publishConsentDecision(publishEventText(event), waiting?.card.platforms);
    if(decision==='CANCEL_PLATFORMS'){
      const scope=chatCancellationScope(publishEventText(event));
      const rows=cancelledPlatforms.get(session.id)??new Map();
      for(const platform of scope.platforms)rows.set(platform,event.seq);
      cancelledPlatforms.set(session.id,rows);
      return Promise.resolve();
    }
    if (!decision) {
      // A later reply to an unrelated question must not silently approve an old preview.
      if (waiting && !waiting.confirmed && waiting.key === member.key && event.seq > waiting.afterSeq) pending.delete(session.id);
      return Promise.resolve();
    }
    const approving = decision === 'APPROVE' || decision === 'APPROVE_AND_REMEMBER';
    if (approving && (!waiting || waiting.confirmed || waiting.key !== member.key || event.seq <= waiting.afterSeq)) return Promise.resolve();
    // Revoke synchronously, before any await or store queue, so in-flight writers stop.
    if (!approving) {
      cancelled.set(session.id, event.seq);
      if (decision === 'REVOKE') bump(member.key);
      for (const [id, entry] of cards) if (entry.key === member.key &&
        (decision === 'REVOKE' || entry.card.session_id === session.id)) cards.delete(id);
      for (const [id, entry] of active) if (entry.key === member.key && (decision === 'REVOKE' || entry.sessionId === session.id)) {
        void intentAuthority.revokeInChat({ intentId: id, messageId: event.data.id }).catch(error => failures.set(member.key, error));
      }
    }
    return enqueue(member, async () => {
      member.assertCurrent();
      if (decision === 'REVOKE') {
        await save(member, false, session, event);
        for (const [id, entry] of pending) if (entry.key === member.key) pending.delete(id);
      } else if (decision === 'CANCEL') {
        if (waiting && waiting.key === member.key) {
          try { await intentAuthority.cancel({ cardId: waiting.card.card_id, sessionId: session.id }); }
          catch (error) { if (!['PUBLISH_CARD_ALREADY_DECIDED', 'PUBLISH_CARD_ALREADY_CANCELLED'].includes(error.code)) throw error; }
          pending.delete(session.id);
        }
      } else {
        if (waiting.confirmed) return;
        waiting.member.assertCurrent();
        const remember = decision === 'APPROVE_AND_REMEMBER';
        const remembered = remember || waiting.card.scope.kind === 'PLAN'
          ? await save(member, true, session, event, waiting.card, remember)
          : await read(member);
        waiting.member.assertCurrent();
        await intentAuthority.confirm({ cardId: waiting.card.card_id, sessionId: session.id, platforms: waiting.card.platforms,
          approval: remember ? 'CONVERSATION' : 'ONCE',
          clickingUser: { id: member.accountOwner.memberId, channel: 'native-user-message' } });
        waiting.confirmed = true;
        waiting.confirmationSeq = event.seq;
        waiting.revision = remembered?.revision ?? null;
        cards.set(waiting.card.card_id, waiting);
      }
    });
  }
  async function sync(exec) {
    const member = capture(exec), events = sessionEvents(exec.agent.session);
    if (!Array.isArray(events)) fail('DIRECT_PUBLISH_AUTH_SESSION_REQUIRED', 'Host会话事件不可读取');
    const start = events.findLastIndex(event => event.type === 'turn/start');
    for (const event of events.slice(start + 1)) await observe(exec, event);
    await queues.get(member.key);
    if (failures.has(member.key)) throw failures.get(member.key);
    member.assertCurrent();
    return { member, remembered: await read(member) };
  }
  function rememberPending(exec, member, card, scheduleExecution = null) {
    member.assertCurrent();
    const entry = { key: member.key, member, card, afterSeq: Math.max(-1, ...sessionEvents(exec.agent.session).map(e => e.seq)), confirmed: false,
      scheduleExecution };
    pending.set(exec.agent.id, entry);
    cards.set(card.card_id, entry);
    return entry;
  }
  function pendingCard(exec, member, args) {
    // A later resume/cleanup preview may replace the pending reply, but an
    // explicitly named, already-confirmed task retains its original authority.
    const entry = (args.confirmationId && cards.get(args.confirmationId)) ?? pending.get(exec.agent.id);
    if (!entry) {
      if (args.confirmationId) fail('PUBLISH_CARD_NOT_FOUND', '确认卡不存在或已失效（Host 重启后需重新生成）');
      return null;
    }
    if (entry.key !== member.key || entry.card.session_id !== exec.agent.id) return null;
    entry.member.assertCurrent();
    const latest = sessionEvents(exec.agent.session)?.findLast(e => nativeEvent(exec, e));
    if (entry.confirmed && !args.confirmationId && latest?.seq > entry.confirmationSeq) return null;
    if (args.confirmationId && args.confirmationId !== entry.card.card_id) fail('PUBLISH_CARD_SESSION_MISMATCH', '发布确认不属于当前待发布作品');
    if (!entry.confirmed && pending.get(exec.agent.id) !== entry) {
      // Reopening an original preview only waits for a new reply. It cannot
      // treat an earlier unrelated "yes" as approval of this card.
      entry.afterSeq = Math.max(-1, ...sessionEvents(exec.agent.session).map(e => e.seq));
      pending.set(exec.agent.id, entry);
    }
    return entry;
  }
  async function bind(exec, member, intent, remembered) {
    member.assertCurrent();
    const version = epoch(member.key), sessionId = exec.agent.id, cancelSeq = cancelled.get(sessionId) ?? -1;
    active.set(intent.intent_id, { key: member.key, sessionId });
    const assertCurrent = async ({platform}={}) => {
      member.assertCurrent();
      await queues.get(member.key);
      if (failures.has(member.key)) throw failures.get(member.key);
      if (epoch(member.key) !== version || (cancelled.get(sessionId) ?? -1) > cancelSeq)
        fail('PUBLISH_CANCELLED_IN_CHAT', '用户已取消本次发布或撤销发布授权');
      assertTaskActive(exec,intent.origin.human_message_id,platform);
      const current = await read(member);
      // No saved preference is valid for a direct, task-scoped instruction.
      // A newly saved/revoked preference still invalidates an in-flight binding.
      if ((current?.enabled ?? null) !== (remembered?.enabled ?? null) || (current?.revision ?? null) !== (remembered?.revision ?? null))
        fail('PUBLISH_CONSENT_REVOKED', '记住的发布授权已撤销或变更');
      member.assertCurrent();
    };
    await assertCurrent();
    return assertCurrent;
  }
  function assertTaskActive(exec, humanMessageId, platform) {
    const seq = Math.max(cancelled.get(exec.agent.id)??-1,platform?(cancelledPlatforms.get(exec.agent.id)?.get(platform)??-1):-1);
    if (seq >= 0) {
      const event = sessionEvents(exec.agent.session)?.find(e => e.data?.id === humanMessageId);
      if (!event || event.seq <= seq) fail('PUBLISH_CANCELLED_IN_CHAT', '用户已取消本次任务，请等待新的发布请求');
    }
  }
  return Object.freeze({ capture, sync, observe, rememberPending, pendingCard, bind, assertTaskActive,
    async approvePlan(exec, member, card) {
      const event = sessionEvents(exec.agent.session)?.findLast(e => nativeEvent(exec, e));
      if (!event) fail('PUBLISH_PLAN_OWNER_INVALID', '计划授权需要当前用户消息');
      return save(member, true, exec.agent.session, event, card);
    },
    async drain() { await Promise.all([...queues.values()]); } });
}
