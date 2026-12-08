// Signed task/plan intent primitive. Production mints it only after native
// dialogue consent or a saved member setting passes the Host consent gate.
import { createHmac, randomBytes as nodeRandomBytes, timingSafeEqual } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { PlatformBridgeError, bytesDigest, canonicalDigest, isRecord } from './contracts.js';
import { getPlatformRegistration } from './platform-registry.js';

export const PUBLISH_INTENT_SCHEMA = 'publish-intent.v2';
export const PUBLISH_CONFIRMATION_CARD_SCHEMA = 'publish-confirmation-card.v1';
export const PUBLISH_CONFIRMATION_REQUIRED = 'CONFIRMATION_REQUIRED';
export const PUBLISH_CANCELLED_IN_CHAT = 'PUBLISH_CANCELLED_IN_CHAT';
const CANCELLED_IN_CHAT_MESSAGE = '用户已在对话中取消本次发布；没有继续上传或提交。要再发布，请重新生成确认卡';
// Product decision (12 Oct 2026): cards and approvals have no time limit. They
// last until the Host restarts (the signing key is per process), a typed cancel,
// or, for a one-publish approval, its single use. A finite window can still be
// configured (intentTtlMs / cardTtlMs) and is then enforced.
export const DEFAULT_INTENT_TTL_MS = null;
export const DEFAULT_CARD_TTL_MS = null;
// How far one Publish click reaches, chosen by the user on the card.
export const APPROVAL_ONCE = 'ONCE';                 // this publish (and its own continuations)
export const APPROVAL_CONVERSATION = 'CONVERSATION'; // every later publish in this conversation, same platforms and visibility

const HEX = /^[0-9a-f]{32,64}$/u;
const SCOPES = new Set(['TASK', 'PLAN']);

function refuse(code, message, status = 409) {
  const error = new PlatformBridgeError(code, message, status);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.external_writes_performed = false;
  throw error;
}

function sortedPlatforms(platforms) {
  if (!Array.isArray(platforms) || platforms.length === 0 || new Set(platforms).size !== platforms.length ||
      platforms.some(p => !getPlatformRegistration(p))) refuse('PUBLISH_INTENT_PLATFORMS_INVALID', '发布确认的平台集合无效', 400);
  return [...platforms].sort();
}

async function privateDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) refuse('PUBLISH_INTENT_STORE_UNSAFE', 'Host发布确认存储不可用', 500);
  await chmod(path, 0o700);
}

async function writeOnce(path, value) {
  const handle = await open(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync(); }
  finally { await handle.close(); }
}

async function replaceJson(path, value) {
  const temporary = `${path}.${nodeRandomBytes(6).toString('hex')}.tmp`;
  await writeOnce(temporary, value);
  await rename(temporary, path);
}

async function readJson(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024) return null;
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function idOf(value, label) {
  if (typeof value !== 'string' || !HEX.test(value)) refuse('PUBLISH_INTENT_REFERENCE_INVALID', `${label}无效`, 400);
  return value;
}

/**
 * Host-side store for work snapshots and their signed task/plan intents.
 *
 * The Host process's memory is authoritative. Files under
 * hostStateRoot/publish-intent are an audit trail only: a process running as the
 * same OS user (for example an employee shell) can write them, so they are never
 * read back as authority. The HMAC key comes from `secretProvider` (e.g. the OS
 * keychain via the desktop shell) or, by default, is random per Host process and
 * never written anywhere. With the default key, approvals do not survive a Host
 * restart. The separate member grant record remembers dialogue consent; the
 * production gate validates it and mints a fresh scoped intent for each task.
 */
export function createPublishIntentAuthority({
  hostStateRoot, clock = Date.now, intentTtlMs = DEFAULT_INTENT_TTL_MS, cardTtlMs = DEFAULT_CARD_TTL_MS,
  randomBytes = nodeRandomBytes, secretProvider = null, planRevocations = null,
} = {}) {
  if (typeof hostStateRoot !== 'string' || !hostStateRoot) throw new TypeError('publish intent authority requires hostStateRoot');
  if (secretProvider !== null && typeof secretProvider !== 'function') throw new TypeError('secretProvider must be a function');
  if (planRevocations !== null && (typeof planRevocations.has !== 'function' || typeof planRevocations.revoke !== 'function')) throw new TypeError('planRevocations must supply has and revoke');
  const root = join(hostStateRoot, 'publish-intent');
  const dirs = { cards: join(root, 'cards'), intents: join(root, 'intents'), decisions: join(root, 'decisions'), plans: join(root, 'plans'),
    revocations: join(root, 'revocations'), clickAccounts: join(root, 'click-accounts') };
  const clickAccounts = new Map(); // intentId -> { platform: { name, id, bound_at } }, bound at the click's first login check
  const bindLocks = new Map(); // intentId -> the last binding call, so binds of one click run one at a time
  const cards = new Map(), decisions = new Map(), intents = new Map(), uses = new Map(), plans = new Map(), revoked = new Map();
  const conversations = new Map(); // sessionId -> [intent ids approved for the whole conversation]
  const taskOwners = new Map();    // task id -> { intent_id, session_id } of the approval it ran under
  const ownTask = (taskId, intentId) => {
    const intent = intents.get(intentId)?.intent;
    if (intent && typeof taskId === 'string' && /^[0-9a-f]{64}$/u.test(taskId) && !taskOwners.has(taskId))
      taskOwners.set(taskId, { intent_id: intentId, session_id: intent.session_id });
  };
  // A continuation under a conversation-wide approval: only a task started in this
  // same conversation under an approval that was not cancelled.
  const taskStartedHere = (taskId, sessionId) => {
    const owner = taskOwners.get(taskId);
    return Boolean(owner && owner.session_id === sessionId && !revoked.has(owner.intent_id));
  };
  const expiresAt = (now, ttl) => (Number.isSafeInteger(ttl) && ttl > 0 ? new Date(now + ttl).toISOString() : null);
  const expired = iso => typeof iso === 'string' && clock() >= Date.parse(iso);
  let secret;

  async function audit(dir, name, value) {
    // Best effort; never consulted for authority.
    try { for (const d of [root, dir]) await privateDir(d); await writeOnce(join(dir, name), value); } catch { /* audit only */ }
  }

  async function key() {
    if (secret && !secretProvider) return secret;
    const bytes = secretProvider ? Buffer.from(await secretProvider()) : randomBytes(32);
    if (bytes.length !== 32) refuse('PUBLISH_INTENT_SECRET_UNSAFE', 'Host发布确认密钥不可用', 500);
    if (!secretProvider) secret = bytes;
    return bytes;
  }

  async function sign(payload) {
    return createHmac('sha256', await key()).update(JSON.stringify(canonicalForm(payload))).digest('hex');
  }

  async function signatureValid(payload, signature, keyBytes) {
    if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/u.test(signature)) return false;
    const expected = Buffer.from(keyBytes ? createHmac('sha256', keyBytes).update(JSON.stringify(canonicalForm(payload))).digest('hex') : await sign(payload), 'hex');
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
  }

  /**
   * Freeze what the user is about to approve. `facts` are produced by the
   * publisher from the manifest, its assets and read-only checks (never chat text).
   */
  async function createCard({ sessionId, origin, scope, request, facts, resolvedIntent = null }) {
    if (typeof sessionId !== 'string' || !sessionId) refuse('PUBLISH_CARD_SESSION_REQUIRED', '发布确认卡需要当前会话', 409);
    if (!isRecord(origin) || typeof origin.humanMessageId !== 'string' || !origin.humanMessageId || !Number.isSafeInteger(origin.turn))
      refuse('PUBLISH_CARD_ORIGIN_REQUIRED', '发布确认卡需要当前任务的会话来源', 409);
    const kind = scope?.kind ?? 'TASK';
    if (!SCOPES.has(kind)) refuse('PUBLISH_CARD_SCOPE_INVALID', '发布确认范围无效', 400);
    if (!isRecord(facts) || typeof facts.manifest_sha256 !== 'string' || typeof facts.manifest_path !== 'string' ||
        typeof facts.content_sha256 !== 'string')
      refuse('PUBLISH_CARD_FACTS_INVALID', '发布确认卡缺少作品事实', 500);
    const platforms = sortedPlatforms(request?.platforms ?? facts.platforms?.map(p => p.platform));
    // P-1 (round 4): which of the card's platforms start ticked. The tool gate passes
    // only platforms the user named in their own message (tools.js); none named =
    // none ticked, so the user chooses on the card. Never a default of every platform.
    // A caller that does not say (legacy/internal) preselects the card's platforms.
    // Platforms to repost after a deletion are part of the request: always ticked.
    let selected = !Array.isArray(request?.selectedPlatforms) ? [...platforms]
      : request.selectedPlatforms.length ? sortedPlatforms(request.selectedPlatforms) : [];
    if (selected.some(p => !platforms.includes(p))) refuse('PUBLISH_CARD_PLATFORMS_INVALID', '预选平台不在确认卡上', 400);
    const repostPlatforms = [...(resolvedIntent?.repost_deleted_platforms ?? [])];
    if (repostPlatforms.some(p => !platforms.includes(p))) refuse('PUBLISH_CARD_PLATFORMS_INVALID', '删除后重发的平台不在确认卡上', 400);
    if (repostPlatforms.some(p => !selected.includes(p))) selected = sortedPlatforms([...new Set([...selected, ...repostPlatforms])]);
    const now = clock();
    const card = {
      schema_version: PUBLISH_CONFIRMATION_CARD_SCHEMA,
      card_id: randomBytes(16).toString('hex'),
      session_id: sessionId,
      origin: { human_message_id: origin.humanMessageId, turn: origin.turn },
      scope: {
        kind,
        task_ref: scope?.taskRef ?? null,
        ...(kind === 'PLAN' || scope?.resume && scope.plan ? { plan: scope.plan } : {}),
        accept_visible_preview: scope?.acceptVisiblePreview === true,
        // Round 5 (A2): a card shown by the resume tool continues that task only.
        ...(scope?.resume === true ? { resume: true } : {}),
      },
      platforms,
      selected_platforms: selected,
      manifest_path: facts.manifest_path,
      manifest_sha256: facts.manifest_sha256,
      content_sha256: facts.content_sha256,
      package_id: facts.package_id ?? null,
      video: facts.video ?? null,
      items: facts.platforms,
      prior_attempts: Array.isArray(facts.prior_attempts) ? facts.prior_attempts : [],
      ...(kind === 'PLAN' ? { plan_objective: typeof scope?.planObjective === 'string' ? scope.planObjective.slice(0, 2000) : null } : {}),
      // Deletion facts and repost selections are part of what the user approves.
      cleanup: resolvedIntent ? {
        repost_deleted_platforms: [...(resolvedIntent.repost_deleted_platforms ?? [])],
        facts: (resolvedIntent.cleanup_facts ?? []).map(f => ({ platform: f.platform, kind: f.kind })),
        resolved_intent_sha256: repostApprovalDigest(resolvedIntent),
      } : null,
      created_at: new Date(now).toISOString(),
      expires_at: expiresAt(now, cardTtlMs),
    };
    const card_sha256 = canonicalDigest(card);
    cards.set(card.card_id, { card, card_sha256 });
    await audit(dirs.cards, `${card.card_id}.json`, { card, card_sha256 });
    return { ...card, card_sha256 };
  }

  function loadCard(cardId) {
    const stored = cards.get(idOf(cardId, '确认卡ID'));
    if (!stored) refuse('PUBLISH_CARD_NOT_FOUND', '确认卡不存在或已失效（Host 重启后需重新生成）', 404);
    return stored;
  }

  /** The card body for the UI: only the Host's own copy, only for its own session. */
  function cardFor(cardId, sessionId) {
    const { card, card_sha256 } = loadCard(cardId);
    if (card.session_id !== sessionId) refuse('PUBLISH_CARD_SESSION_MISMATCH', '确认卡不属于当前会话', 409);
    const decided = decisions.get(card.card_id);
    return { ...card, card_sha256, decision: decided?.decision ?? 'PENDING', ...(decided?.approval_scope ? { approval_scope: decided.approval_scope } : {}),
      ...(Array.isArray(decided?.platforms) ? { confirmed_platforms: decided.platforms } : {}),
      // A cancel typed after Publish: work already started may have reached the platform.
      ...(decided?.cancelled_via === 'chat' ? { cancelled_via: 'chat', cancelled_at: decided.cancelled_at ?? null } : {}) };
  }

  // Exactly one decision per card: the first Publish or Cancel wins.
  function decide(cardId, value) {
    const prior = decisions.get(cardId);
    if (prior) refuse(prior.decision === 'CANCELLED' ? 'PUBLISH_CARD_ALREADY_CANCELLED' : 'PUBLISH_CARD_ALREADY_DECIDED',
      prior.decision === 'CANCELLED' ? '该确认卡已取消，请让员工重新生成确认卡' : '该确认卡已处理', 409);
    decisions.set(cardId, value);
  }

  /** Internal Host mint operation. Production caller first verifies native dialogue/member consent. */
  async function confirm({ cardId, sessionId, clickingUser, approval = APPROVAL_ONCE, platforms: chosenPlatforms = undefined }) {
    const { card, card_sha256 } = loadCard(cardId);
    if (typeof sessionId !== 'string' || sessionId !== card.session_id) refuse('PUBLISH_CARD_SESSION_MISMATCH', '确认卡不属于当前会话', 409);
    if (decisions.has(cardId)) decide(cardId); // already confirmed or cancelled: that answer, before anything about platforms
    // P-1 (round 4): the click binds exactly the platforms the user left ticked on
    // the card (a subset of the card's platforms, at least one). Without a choice
    // from the card, only the platforms preselected on it; none preselected = refuse.
    let chosen;
    if (chosenPlatforms === undefined) chosen = Array.isArray(card.selected_platforms) ? card.selected_platforms : card.platforms;
    else {
      if (!Array.isArray(chosenPlatforms) || chosenPlatforms.some(p => typeof p !== 'string') || new Set(chosenPlatforms).size !== chosenPlatforms.length)
        refuse('PUBLISH_CARD_PLATFORMS_INVALID', '所选平台无效', 400);
      if (chosenPlatforms.some(p => !card.platforms.includes(p))) refuse('PUBLISH_CARD_PLATFORMS_INVALID', '所选平台不在确认卡上', 400);
      chosen = chosenPlatforms.length ? sortedPlatforms(chosenPlatforms) : [];
    }
    if (!chosen.length) refuse('PUBLISH_CARD_PLATFORMS_REQUIRED', '请先在确认卡上勾选要发布的平台', 400);
    // A repost after a deletion is what the user asked for; it cannot be unticked.
    const repostMissing = (card.cleanup?.repost_deleted_platforms ?? []).filter(p => !chosen.includes(p));
    if (repostMissing.length) refuse('PUBLISH_CARD_REPOST_PLATFORMS_REQUIRED', `删除后重发的平台必须勾选：${repostMissing.join('、')}`, 400);
    const onChosen = item => chosen.includes(item.platform);
    if (!isRecord(clickingUser) || typeof clickingUser.id !== 'string' || !clickingUser.id) refuse('PUBLISH_CARD_USER_REQUIRED', '确认点击缺少当前用户', 409);
    const now = clock();
    if (expired(card.expires_at)) refuse('PUBLISH_CARD_EXPIRED', '确认卡已过期，请让员工重新生成确认卡', 409);
    if (![APPROVAL_ONCE, APPROVAL_CONVERSATION].includes(approval)) refuse('PUBLISH_CARD_APPROVAL_INVALID', '确认范围无效', 400);
    // A plan card approves the plan; a conversation-wide choice does not apply to it.
    // A resume card continues one task: a conversation-wide choice does not apply to it either (round 5, A2).
    const scopeOfApproval = card.scope.kind === 'PLAN' || card.scope.resume === true ? APPROVAL_ONCE : approval;
    const intent = {
      schema_version: PUBLISH_INTENT_SCHEMA,
      intent_id: randomBytes(16).toString('hex'),
      card_id: card.card_id,
      card_sha256,
      session_id: card.session_id,
      origin: card.origin,
      scope: card.scope,
      platforms: chosen,
      // The content digest covers every platform shown on the card (what the user saw).
      content_platforms: [...card.platforms],
      account_claims: Object.fromEntries((card.items ?? []).filter(onChosen).map(item => [item.platform, item.account ?? null])),
      // The account name each platform showed on the card (PB-08). A later run on a different logged-in account is refused.
      preflight_accounts: Object.fromEntries((card.items ?? []).filter(onChosen).map(item => [item.platform,
        typeof item.preflight?.account_name === 'string' && item.preflight.account_name ? item.preflight.account_name : null])),
      // Round 5 (A1): and the account ID it showed (抖音号 / 视频号ID; Kuaishou has none). A different ID later is refused.
      preflight_account_ids: Object.fromEntries((card.items ?? []).filter(onChosen).map(item => [item.platform,
        typeof item.preflight?.account_id === 'string' && item.preflight.account_id ? item.preflight.account_id : null])),
      package_id: card.package_id,
      manifest_path: card.manifest_path,
      manifest_sha256: card.manifest_sha256,
      content_sha256: card.content_sha256,
      video_sha256: card.video?.sha256 ?? null,
      visibility: Object.fromEntries((card.items ?? []).filter(onChosen).map(item => [item.platform, item.publication_mode ?? null])),
      resolved_intent_sha256: card.cleanup?.resolved_intent_sha256 ?? null,
      clicking_user: { id: clickingUser.id, channel: clickingUser.channel ?? 'host-ui' },
      approval_scope: scopeOfApproval,
      issued_at: new Date(now).toISOString(),
      // A plan approval lasts for the plan; its objective digest is re-checked on every run.
      expires_at: card.scope.kind === 'PLAN' ? null : expiresAt(now, intentTtlMs),
    };
    const signature = await sign(intent);
    decide(card.card_id, { decision: 'CONFIRMED', intent_id: intent.intent_id, decided_at: intent.issued_at, clicking_user: intent.clicking_user, approval_scope: scopeOfApproval, platforms: [...chosen] });
    intents.set(intent.intent_id, { intent, signature });
    if (scopeOfApproval === APPROVAL_CONVERSATION)
      conversations.set(intent.session_id, [...(conversations.get(intent.session_id) ?? []), intent.intent_id]);
    if (intent.scope.kind === 'PLAN') {
      plans.set(planKey(intent.session_id, intent.scope.plan), intent.intent_id);
      await audit(dirs.plans, `${planKey(intent.session_id, intent.scope.plan)}-${intent.intent_id}.json`, { intent, signature });
    }
    await audit(dirs.intents, `${intent.intent_id}.json`, { intent, signature });
    await audit(dirs.decisions, `${card.card_id}.json`, decisions.get(card.card_id));
    return { status: 'CONFIRMED', card_id: card.card_id, intent_id: intent.intent_id, expires_at: intent.expires_at, approval_scope: scopeOfApproval,
      platforms: [...chosen], plan_card: card.scope.kind === 'PLAN' };
  }

  /** Cancel click. Records the decision only; no other side effect. */
  async function cancel({ cardId, sessionId, clickingUser }) {
    const { card } = loadCard(cardId);
    if (typeof sessionId !== 'string' || sessionId !== card.session_id) refuse('PUBLISH_CARD_SESSION_MISMATCH', '确认卡不属于当前会话', 409);
    const value = { decision: 'CANCELLED', decided_at: new Date(clock()).toISOString(), clicking_user: clickingUser ?? null };
    decide(card.card_id, value);
    await audit(dirs.decisions, `${card.card_id}.json`, value);
    return { status: 'CANCELLED', card_id: card.card_id, external_writes_performed: false };
  }

  function status(cardId, sessionId) {
    const card = cardFor(cardId, sessionId);
    return { card_id: card.card_id, decision: card.decision, expires_at: card.expires_at, ...(card.cancelled_via ? { cancelled_via: card.cancelled_via } : {}) };
  }

  async function loadIntent(intentId) {
    if (revoked.has(intentId)) refuse(PUBLISH_CANCELLED_IN_CHAT, CANCELLED_IN_CHAT_MESSAGE, 409);
    const stored = intents.get(idOf(intentId, '发布确认'));
    const keyBytes = await key();
    if (!stored?.intent || !await signatureValid(stored.intent, stored.signature, keyBytes))
      refuse('PUBLISH_INTENT_INVALID', '发布确认无效或被改动；请让员工重新生成确认卡', 409);
    if (stored.intent.schema_version !== PUBLISH_INTENT_SCHEMA) refuse('PUBLISH_INTENT_INVALID', '发布确认版本无效', 409);
    if (stored.intent.scope.kind === 'PLAN' && planRevocations && await planRevocations.has(stored.intent.intent_id, bytesDigest(keyBytes)))
      refuse(PUBLISH_CANCELLED_IN_CHAT, CANCELLED_IN_CHAT_MESSAGE, 409);
    return stored.intent;
  }

  /** Resolve the card a tool call refers to into its verified intent. */
  async function intentForCard(cardId) {
    const decided = decisions.get(idOf(cardId, '确认卡ID'));
    if (!decided) refuse(PUBLISH_CONFIRMATION_REQUIRED, '等待用户在对话中确认发布或取消', 409);
    if (decided.cancelled_via === 'chat') refuse(PUBLISH_CANCELLED_IN_CHAT, CANCELLED_IN_CHAT_MESSAGE, 409);
    if (decided.decision === 'CANCELLED') refuse('PUBLISH_CARD_CANCELLED', '用户已在确认卡上取消，本次不发布', 409);
    const intent = await loadIntent(decided.intent_id);
    if (intent.card_id !== cardId) refuse('PUBLISH_INTENT_INVALID', '发布确认与确认卡不一致', 409);
    return intent;
  }

  function assertVisibility(intent, platforms, visibility) {
    if (!visibility) return;
    for (const platform of platforms) {
      if (canonicalDigest(visibility[platform] ?? null) !== canonicalDigest(intent.visibility?.[platform] ?? null))
        refuse('PUBLISH_INTENT_CONTENT_CHANGED', `${platform}的可见范围或定时与确认卡不一致；请让员工重新生成确认卡`, 409);
    }
  }

  /**
   * Verify a minted intent against the exact call. Returns the intent and
   * whether it is the first (fresh) use or a continuation of its own task.
   */
  async function verify({ cardId, sessionId, manifestPath, manifestSha256, contentSha256, visibility = null,
    resolvedIntentSha256 = null, platforms, taskRef = null, plan = null }) {
    const intent = await intentForCard(cardId);
    if (intent.session_id !== sessionId) refuse('PUBLISH_INTENT_SESSION_MISMATCH', '发布确认属于其他会话', 409);
    if (intent.manifest_sha256 !== manifestSha256 || intent.content_sha256 !== contentSha256)
      refuse('PUBLISH_INTENT_CONTENT_CHANGED', '确认后作品清单、视频、文案或封面已变化；请让员工重新生成确认卡', 409);
    if ((intent.resolved_intent_sha256 ?? null) !== (resolvedIntentSha256 ?? null))
      refuse('PUBLISH_INTENT_CONTENT_CHANGED', '删除事实或重发选择与确认卡不一致；请让员工重新生成确认卡', 409);
    const requested = sortedPlatforms(platforms);
    if (requested.some(p => !intent.platforms.includes(p))) refuse('PUBLISH_INTENT_PLATFORM_SCOPE', '请求的平台超出确认卡上的平台', 409);
    assertVisibility(intent, requested, visibility);
    if (expired(intent.expires_at)) refuse('PUBLISH_INTENT_EXPIRED', '发布确认已过期；请让员工重新生成确认卡', 409);
    if (intent.scope.kind === 'PLAN' || intent.scope.resume && intent.scope.plan) {
      if (!plan || plan.goal_id !== intent.scope.plan?.goal_id || plan.objective_sha256 !== intent.scope.plan?.objective_sha256)
        refuse('PUBLISH_INTENT_PLAN_MISMATCH', '计划审批与当前计划不一致', 409);
      if (intent.scope.resume && !await verifyPlan({ sessionId, plan, platforms: requested, visibility }))
        refuse('PUBLISH_INTENT_PLAN_MISMATCH', '原计划授权已失效', 409);
    } else if (plan) refuse('PUBLISH_INTENT_PLAN_MISMATCH', '计划执行需要计划创建时的确认', 409);
    // A conversation-wide approval covers new publishes in its session, and
    // continuations only of tasks started in this conversation and not cancelled.
    if (intent.approval_scope === APPROVAL_CONVERSATION && intent.scope.kind === 'TASK') {
      if (taskRef !== null && taskRef !== intent.scope.task_ref && !taskStartedHere(taskRef, sessionId))
        refuse('PUBLISH_INTENT_TASK_MISMATCH', '继续这个发布任务需要它自己的确认卡（它不是本对话里发起的，或已在对话中取消）', 409);
      return { intent, firstUse: !uses.has(intent.intent_id) };
    }
    const use = uses.get(intent.intent_id) ?? null;
    if (intent.scope.task_ref !== null && taskRef !== intent.scope.task_ref && !(use && new Set([use.task_root_id, ...use.task_ids]).has(taskRef)))
      refuse('PUBLISH_INTENT_TASK_MISMATCH', '发布确认属于另一个发布任务', 409);
    if (use && intent.scope.kind === 'TASK') {
      const known = new Set([use.task_root_id, ...use.task_ids]);
      if (taskRef === null || !known.has(taskRef)) refuse('PUBLISH_INTENT_REUSED', '该发布确认已用于另一次发布；请让员工重新生成确认卡', 409);
    } else if (!use && taskRef !== null && intent.scope.task_ref !== taskRef) {
      // A card for new work cannot continue an older task; that needs a card naming the task.
      refuse('PUBLISH_INTENT_TASK_MISMATCH', '继续已有发布任务需要该任务的确认卡', 409);
    }
    return { intent, firstUse: use === null };
  }

  /**
   * A later publish in the same conversation, covered by a conversation-wide
   * click: the newest unrevoked, unexpired approval whose platforms include all
   * requested platforms with the same visibility. Content is not pinned (the
   * user chose to approve every publish here); copy limits and duplicate checks
   * still run. null = show a card.
   */
  async function conversationIntent({ sessionId, platforms, visibility = null, taskRef = null }) {
    const requested = sortedPlatforms(platforms);
    for (const id of [...(conversations.get(sessionId) ?? [])].reverse()) {
      if (revoked.has(id)) continue;
      const stored = intents.get(id);
      if (!stored || !await signatureValid(stored.intent, stored.signature)) continue;
      const intent = stored.intent;
      if (intent.session_id !== sessionId || expired(intent.expires_at)) continue;
      // Continuations: the card's own task, or a task started in this conversation and not cancelled.
      if (taskRef !== null && taskRef !== intent.scope.task_ref && !taskStartedHere(taskRef, sessionId)) continue;
      if (requested.some(p => !intent.platforms.includes(p))) continue;
      if (visibility && requested.some(p => canonicalDigest(visibility[p] ?? null) !== canonicalDigest(intent.visibility?.[p] ?? null))) continue;
      return intent;
    }
    return null;
  }

  function hasConversationApproval(sessionId) {
    return (conversations.get(sessionId) ?? []).some(id => !revoked.has(id));
  }

  /** Plan runs: the saved approval, checked against this run's platforms and visibility. */
  async function verifyPlan({ sessionId, plan, platforms, visibility = null }) {
    const intent = await planIntent({ sessionId, plan });
    if (!intent) return null;
    const requested = sortedPlatforms(platforms ?? intent.platforms);
    if (requested.some(p => !intent.platforms.includes(p))) refuse('PUBLISH_INTENT_PLATFORM_SCOPE', '计划运行的平台超出计划确认卡上的平台', 409);
    assertVisibility(intent, requested, visibility);
    return intent;
  }

  /** Bind the intent to the task it started; a different task can never reuse it. */
  function bindTask(intentId, taskRootId) {
    idOf(taskRootId, '任务ID');
    const prior = uses.get(idOf(intentId, '发布确认'));
    if (prior) {
      if (prior.task_root_id !== taskRootId && !prior.task_ids.includes(taskRootId))
        refuse('PUBLISH_INTENT_REUSED', '该发布确认已用于另一次发布；请让员工重新生成确认卡', 409);
      return;
    }
    uses.set(intentId, { task_root_id: taskRootId, task_ids: [], bound_at: new Date(clock()).toISOString() });
    ownTask(taskRootId, intentId);
  }

  /** Record the task's own per-platform ids, for resume within the window. */
  function recordTaskIds(intentId, ids) {
    for (const id of ids) ownTask(id, intentId);
    const prior = uses.get(intentId);
    if (!prior) return;
    prior.task_ids = [...new Set([...prior.task_ids, ...ids.filter(id => typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id))])].slice(0, 64);
  }

  /** A saved plan's approval, valid while the objective is unchanged. */
  async function planIntent({ sessionId, plan }) {
    if (!plan || typeof plan.goal_id !== 'string' || typeof plan.objective_sha256 !== 'string') return null;
    const lookupKey = planKey(sessionId, plan);
    let id = plans.get(lookupKey);
    if (!id && secretProvider) {
      // With a persistent key, a plan approval survives a Host restart if its signature still verifies.
      try {
        const { readdir } = await import('node:fs/promises');
        for (const name of (await readdir(dirs.plans)).filter(n => n.startsWith(`${lookupKey}-`)).sort().reverse()) {
          const stored = await readJson(join(dirs.plans, name));
          // Revoked (a typed cancel) or unreadable revocation state: never reload. Fail closed.
          const revocation = await readJson(join(dirs.revocations, `${stored?.intent?.intent_id}.json`)).then(value => value, () => 'unreadable');
          if (!stored?.intent || stored.intent.scope?.kind !== 'PLAN' || stored.intent.session_id !== sessionId
            || stored.intent.scope.plan?.goal_id !== plan.goal_id || stored.intent.scope.plan?.objective_sha256 !== plan.objective_sha256
            || revocation !== null) continue;
          const keyBytes = await key();
          if (stored?.intent && await signatureValid(stored.intent, stored.signature, keyBytes)
            && (!planRevocations || !await planRevocations.has(stored.intent.intent_id, bytesDigest(keyBytes)))) {
            intents.set(stored.intent.intent_id, stored); id = stored.intent.intent_id; plans.set(lookupKey, id); break;
          }
        }
      } catch { /* no saved approvals */ }
    }
    if (!id || revoked.has(id)) return null;
    const intent = await loadIntent(id);
    if (intent.scope.kind !== 'PLAN' || intent.session_id !== sessionId || intent.scope.plan?.goal_id !== plan.goal_id ||
        intent.scope.plan?.objective_sha256 !== plan.objective_sha256) return null;
    return intent;
  }

  /**
   * The user typed a cancel in the chat after clicking Publish (product decision,
   * 12 Oct 2026). The approval is revoked for good: its task, its continuations
   * and, for a plan, every later run. A new card is needed to publish again.
   */
  async function revokeInChat({ intentId, messageId = null }) {
    const stored = intents.get(idOf(intentId, '发布确认')), intent = stored?.intent;
    const durablePlan = intent?.scope.kind === 'PLAN' && planRevocations;
    if (!intent || (revoked.has(intentId) && (!durablePlan || revoked.get(intentId).confirmed))) return { status: 'ALREADY_REVOKED', intent_id: intentId };
    const keyBytes = durablePlan ? await key() : null;
    if (durablePlan && !await signatureValid(intent, stored.signature, keyBytes)) refuse('PUBLISH_INTENT_INVALID', '发布确认无效或被改动；请让员工重新生成确认卡', 409);
    const value = { intent_id: intentId, card_id: intent.card_id, revoked_at: new Date(clock()).toISOString(), message_id: messageId };
    revoked.set(intentId, value);
    const prior = decisions.get(intent.card_id);
    decisions.set(intent.card_id, { ...prior, decision: 'CANCELLED', cancelled_via: 'chat', cancelled_at: value.revoked_at, message_id: messageId });
    if (intent.scope.kind === 'PLAN') plans.delete(planKey(intent.session_id, intent.scope.plan));
    conversations.set(intent.session_id, (conversations.get(intent.session_id) ?? []).filter(id => id !== intentId));
    if (durablePlan) {
      // An unconfirmed native write keeps this Host blocked, but is never reported as durable revocation.
      await planRevocations.revoke(intentId, bytesDigest(keyBytes));
      value.confirmed = true;
    }
    await audit(dirs.revocations, `${intentId}.json`, value);
    return { status: 'REVOKED', intent_id: intentId, card_id: intent.card_id };
  }

  /**
   * Round 5 (A1): the account each confirmed platform is bound to: the one the card
   * showed (name and ID), else the one seen at the click's first login check
   * (a platform logged out when the card was made). When the card showed a name but
   * could not read the ID, the ID seen with that same name at the first check is
   * added. Returns { platform: { name, id, source } | null }.
   */
  function boundAccounts(intent) {
    const atClick = clickAccounts.get(intent.intent_id) ?? {};
    return Object.fromEntries(intent.platforms.map(platform => {
      const name = intent.preflight_accounts?.[platform] ?? null, id = intent.preflight_account_ids?.[platform] ?? null;
      const seen = atClick[platform] ?? null;
      if (name !== null || id !== null) {
        const addedId = id === null && seen !== null && seen.name === name ? seen.id ?? null : null;
        return [platform, { name, id: id ?? addedId, source: addedId !== null ? 'CARD_NAME_CLICK_ID' : 'CARD' }];
      }
      return [platform, seen ? { name: seen.name, id: seen.id, source: 'CLICK_LOGIN_CHECK' } : null];
    }));
  }

  // The click-time binding is saved signed with the intent key, so a plan approval
  // reloaded after a restart keeps it. A saved binding that does not verify is refused.
  async function loadClickAccounts(intentId) {
    if (clickAccounts.has(intentId)) return;
    const path = join(dirs.clickAccounts, `${intentId}.json`);
    let stored;
    try {
      // Anything there that is not a plain file (a symlink, a folder) is refused, not read as "no binding".
      const info = await lstat(path);
      stored = info.isFile() && !info.isSymbolicLink() && info.size <= 1024 * 1024 ? JSON.parse(await readFile(path, 'utf8')) : 'unreadable';
    } catch (error) { stored = error?.code === 'ENOENT' ? null : 'unreadable'; }
    if (clickAccounts.has(intentId)) return; // bound meanwhile by this process
    if (stored === null) return;
    if (stored === 'unreadable' || stored?.value?.intent_id !== intentId || !isRecord(stored.value.accounts) ||
        !await signatureValid(stored.value, stored.signature))
      refuse('PUBLISH_INTENT_ACCOUNT_UNVERIFIED', '这次确认绑定的账号记录无法读取或已被改动；没有上传。请重新生成确认卡', 409);
    clickAccounts.set(intentId, stored.value.accounts);
  }

  /** Bind, once per platform, the account seen at the click's first login check. One at a time per click. */
  function bindClickAccounts(intentId, observed) {
    const run = (bindLocks.get(intentId) ?? Promise.resolve()).catch(() => {}).then(() => bindClickAccountsNow(intentId, observed));
    bindLocks.set(intentId, run);
    return run;
  }
  async function bindClickAccountsNow(intentId, observed) {
    const intent = await loadIntent(intentId);
    await loadClickAccounts(intentId);
    const atClick = { ...(clickAccounts.get(intentId) ?? {}) };
    let added = false;
    for (const platform of intent.platforms) {
      const seen = observed?.[platform];
      if (atClick[platform] || !seen || ((seen.name ?? null) === null && (seen.id ?? null) === null)) continue;
      const name = intent.preflight_accounts?.[platform] ?? null, id = intent.preflight_account_ids?.[platform] ?? null;
      // The card bound this platform: only an ID it could not read is added, and only for the same name.
      if ((name !== null || id !== null) && (id !== null || (seen.id ?? null) === null || seen.name !== name)) continue;
      atClick[platform] = { name: seen.name ?? null, id: seen.id ?? null, bound_at: new Date(clock()).toISOString() };
      added = true;
    }
    if (added) {
      // Saved first; only a saved binding is used (a failed save binds nothing, so the next call tries again).
      const value = { intent_id: intentId, accounts: atClick };
      try {
        for (const d of [root, dirs.clickAccounts]) await privateDir(d);
        await replaceJson(join(dirs.clickAccounts, `${intentId}.json`), { value, signature: await sign(value) });
      } catch {
        refuse('PUBLISH_INTENT_ACCOUNT_UNVERIFIED', '无法保存这次确认绑定的账号；没有上传。请稍后重试', 409);
      }
      clickAccounts.set(intentId, atClick);
    }
    return boundAccounts(intent);
  }

  async function readHistoricalChannelsAccount(confirmed, child, sessionId, memberId) {
    const id = confirmed.confirmation_intent_id;
    if (!/^[a-f0-9]{32}$/u.test(id ?? '')) return null;
    const stored = await readJson(join(dirs.intents, id + '.json'));
    const intent = stored?.intent;
    if (intent?.schema_version !== PUBLISH_INTENT_SCHEMA || intent.intent_id !== id ||
        intent.session_id !== sessionId || !memberId || intent.clicking_user?.id !== memberId ||
        intent.scope?.kind !== 'TASK' || !intent.platforms?.includes('wechat_channels') ||
        intent.manifest_path !== child.manifest_path || intent.package_id !== child.package_id ||
        intent.manifest_sha256 !== child.manifest_sha256 || intent.video_sha256 !== child.source_video_sha256 ||
        intent.preflight_account_ids?.wechat_channels !== confirmed.account?.id ||
        intent.preflight_accounts?.wechat_channels !== confirmed.account?.name ||
        canonicalDigest(intent) !== confirmed.confirmation_intent_sha256 || !await signatureValid(intent, stored.signature)) return null;
    return intent;
  }

  // A durable signed account ID is enough even when the original preview supplied no display name.
  // Reading a historical approval for attribution never adds it to the active approval cache.
  async function readHistoricalAccount(id, child, sessionId, memberId, platform) {
    if (!/^[a-f0-9]{32}$/u.test(id ?? '') || !memberId || child.platform !== platform) return null;
    const stored = await readJson(join(dirs.intents, id + '.json'));
    const intent = stored?.intent;
    if (intent?.schema_version !== PUBLISH_INTENT_SCHEMA || intent.intent_id !== id ||
        intent.session_id !== sessionId || intent.clicking_user?.id !== memberId || !intent.platforms?.includes(platform) ||
        intent.manifest_path !== child.manifest_path || intent.package_id !== child.package_id ||
        intent.manifest_sha256 !== child.manifest_sha256 || intent.video_sha256 !== child.source_video_sha256 ||
        !await signatureValid(intent, stored.signature)) return null;
    await loadClickAccounts(id);
    const account = boundAccounts(intent)[platform];
    if (!account?.id && !(platform === 'kuaishou' && account?.name)) return null;
    return {id:account.id, name:account.name, intent_sha256:canonicalDigest(intent)};
  }

  // Historical account facts only. A new exact-content card still authorizes
  // execution; reading this signed record never restores an old intent to memory.
  async function assertHistoricalAccount({currentIntentId,originalIntentId,platform,sessionId,packageId,manifestSha256,videoSha256}) {
    const invalid=()=>refuse('PUBLISH_INTENT_ACCOUNT_UNVERIFIED','原页与新确认的实际账号未形成一致证据；保留原页',409);
    if(platform!=='wechat_channels'||!/^[a-f0-9]{32}$/.test(originalIntentId??''))invalid();
    const current=await loadIntent(currentIntentId);
    if(current.scope.kind!=='TASK'||expired(current.expires_at)||current.session_id!==sessionId||
      current.package_id!==packageId||current.video_sha256!==videoSha256||!current.platforms.includes(platform))invalid();
    const path=join(dirs.intents,originalIntentId+'.json'),info=await lstat(path).catch(()=>null);
    if(!info?.isFile()||info.isSymbolicLink()||info.size>1048576)invalid();
    const stored=JSON.parse(await readFile(path,'utf8')),old=stored?.intent;
    if(!old||!await signatureValid(old,stored.signature)||old.schema_version!==PUBLISH_INTENT_SCHEMA||
      old.intent_id!==originalIntentId||old.session_id!==sessionId||old.package_id!==packageId||
      old.manifest_sha256!==manifestSha256||old.video_sha256!==videoSha256||!old.platforms?.includes(platform))invalid();
    await loadClickAccounts(old.intent_id);await loadClickAccounts(current.intent_id);
    const a=boundAccounts(old)[platform],b=boundAccounts(current)[platform];
    if(!a?.name||!a.id||!b?.name||!b.id||a.name!==b.name||a.id!==b.id)invalid();
    await loadIntent(currentIntentId);
    if(!await signatureValid(old,stored.signature))invalid();
    return {original_intent_sha256:canonicalDigest(old),account:{name:a.name,id:a.id}};
  }

  /** Create a PLAN card directly at plan creation (Host goal service hook). */
  async function createPlanCard({ sessionId, origin, plan, facts }) {
    return createCard({ sessionId, origin, scope: { kind: 'PLAN', plan }, request: { platforms: facts.platforms.map(item => item.platform) }, facts });
  }

  return Object.freeze({ createCard, createPlanCard, confirm, cancel, revokeInChat, status, cardFor, verify, verifyPlan, conversationIntent, hasConversationApproval, bindTask, recordTaskIds, intentForCard, planIntent, loadCard,
    boundAccounts, bindClickAccounts, assertHistoricalAccount, readHistoricalAccount, readHistoricalChannelsAccount });
}

// Must match tools.js repostApproval(): every cleanup fact and repost selection is bound.
function repostApprovalDigest(resolved) {
  const facts = (resolved.cleanup_facts ?? [])
    .map(f => ({ platform: f.platform, kind: f.kind, human_message_id: f.human_message_id, text_sha256: f.text_sha256 }))
    .sort((a, b) => `${a.platform}:${a.kind}`.localeCompare(`${b.platform}:${b.kind}`));
  const repost = [...(resolved.repost_deleted_platforms ?? [])].sort();
  return facts.length || repost.length ? canonicalDigest({ cleanup_facts: facts, repost_deleted_platforms: repost }) : null;
}

function planKey(sessionId, plan) {
  return canonicalDigest(['publish-plan-approval.v1', sessionId, plan.goal_id, plan.objective_sha256]);
}

// Same canonical ordering as canonicalDigest, materialized for HMAC input.
function canonicalForm(value) {
  if (Array.isArray(value)) return value.map(canonicalForm);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalForm(value[key])]));
  return value;
}

/** The task's own ids from a publisher result: its root and its per-platform children only. */
export function collectTaskIds(value) {
  const out = new Set();
  const add = id => { if (typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id)) out.add(id); };
  if (value && typeof value === 'object') {
    add(value.intent_id);
    for (const row of Object.values(value.results ?? {})) if (row && typeof row === 'object') add(row.intent_id);
  }
  return out;
}
