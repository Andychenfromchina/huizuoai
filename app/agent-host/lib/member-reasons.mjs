// R69 / UR-24 — member-facing reasons (candidate, chat A; design and tests only, not merged).
// v1.1 alignment, 26 Oct 2026 (R69-ALIGNMENT-20261026.md, items 1, 2, 4, 6 and owner O8):
//   - D's Reason gains an optional `requestRef` (the kept original request ID, UR-02) for RESULT_UNCERTAIN and
//     SERVICE_BUSY, and the nextActionKind CONTINUE (the member says the phrase in nextAction in the chat);
//   - the 12 r6 codes chat B found outside the table, C's §6.1 removals and §6.3 additions are mapped;
//   - the table includes every EXPLICIT code, also one the catalog generator does not reach;
//   - publish consent codes map to PUBLISH_NOT_DONE: the remembered publish consent check stays until R70 (owner,
//     R69-OWNER-DECISIONS-20261029-r1; this replaces O8's REMOVED); publish approvals keep their publish reason too;
//   - ADAPTATION_WHY / adaptationWhy(): member text for E's and C's adaptation codes, MEDIA_UNDECODABLE included.
// One short list of reasons for the R69 run report (D's R69-REPORT-CONTRACT.md `Reason`):
//   { reasonId, text, nextAction, nextActionKind }
// Internal codes never reach the member; they go to logs. Every code in the regenerated catalog maps
// to exactly one reason through EXPLICIT, then the ordered RULES, then the family default (first match
// wins, so "exactly one" holds by construction). gen-member-reasons.mjs precomputes the table into
// member-reasons.generated.json. A code the table does not know maps to GENERIC and is logged once
// per process.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MEMBER_REASONS_CONTRACT = 'huizuo-member-reasons.v1';
/**
 * D's nextActionKind values (R69-REPORT-CONTRACT.md §2, v1.1). CONTINUE: the next action is a phrase the member says in
 * the chat (「继续」, 「继续发布」, 「查看结果」); the Host resumes from where the step stopped, with the original request.
 */
export const NEXT_ACTION_KINDS = Object.freeze(['NONE', 'AUTO', 'CONTINUE', 'REGENERATE', 'OPEN_SETTINGS', 'RECHARGE', 'LOGIN', 'CONTACT_SUPPORT']);

/** The reasons. `text` is one plain sentence; `nextAction` is one action. Neither contains a code. */
export const REASONS = Object.freeze({
  AUTO_RETRIED:        { text: '遇到临时故障，已自动重试并完成。', nextAction: '无需操作。', nextActionKind: 'AUTO' },
  SERVICE_BUSY:        { text: '服务暂时繁忙或连不上，这一步没有完成；已完成的部分都已保留，没有重复扣费。', nextAction: '稍后说「继续」，会按原请求接着做。', nextActionKind: 'CONTINUE' },
  MEMBER_IN_FLIGHT:   { text: '会员账号当前的处理中请求已达到并发上限，本次请求未获准开始。', nextAction: '等正在处理的请求结束后，再继续原请求。', nextActionKind: 'CONTINUE' },
  NETWORK_OFFLINE:     { text: '网络连接中断，这一步没有完成；已完成的部分都已保留。', nextAction: '检查网络后说「继续」。', nextActionKind: 'CONTINUE' },
  RESULT_UNCERTAIN:    { text: '这一步的结果暂时无法确认，已保留原请求编号，不会重复提交或重复扣费。', nextAction: '稍后说「查看结果」，会按原编号核对。', nextActionKind: 'CONTINUE' },
  ALREADY_DONE:        { text: '这一步之前已经完成，沿用了已有结果，没有重复操作或扣费。', nextAction: '无需操作。', nextActionKind: 'NONE' },
  BALANCE_LOW:         { text: '会员余额不足，需要付费的步骤没有开始。', nextAction: '充值后说「继续」。', nextActionKind: 'RECHARGE' },
  MEMBERSHIP_SIGNIN:   { text: '汇作会员登录已失效。', nextAction: '重新登录会员后说「继续」。', nextActionKind: 'LOGIN' },
  MEMBERSHIP_ACCOUNT:  { text: '会员账号当前不可用（未开通、已到期或受限）。', nextAction: '在会员中心查看账号状态，处理后说「继续」。', nextActionKind: 'OPEN_SETTINGS' },
  PLATFORM_LOGIN:      { text: '发布平台需要重新登录或验证，或当前登录的不是要发布的账号。', nextAction: '在浏览器里登录正确的账号并完成验证后说「继续发布」。', nextActionKind: 'LOGIN' },
  BROWSER_CLOSED:      { text: '发布用的浏览器没有打开或连接已断开。', nextAction: '打开 Chrome 后说「继续发布」。', nextActionKind: 'CONTINUE' },
  PUBLISH_NOT_DONE:    { text: '发布没有完成，已填写的页面和完成的步骤都已保留。', nextAction: '沿原发布请求和已有页面继续，已提交的平台核对原结果。', nextActionKind: 'CONTINUE' },
  GENERATION_NOT_DONE: { text: '视频生成没有完成，已核对原任务，不会重复扣费。', nextAction: '说「重新生成」。', nextActionKind: 'REGENERATE' },
  SOURCE_MISSING:      { text: '当前路径下找不到要用的素材或文件。', nextAction: '按原任务或作品记录重新定位素材后继续。', nextActionKind: 'CONTINUE' },
  SOURCE_CHANGED:      { text: '素材在处理过程中被改动了，为避免用错版本已停下。', nextAction: '确认素材不再改动后说「继续」。', nextActionKind: 'CONTINUE' },
  INPUT_UNSUPPORTED:   { text: '素材或内容不符合要求（格式、时长、大小或生成服务的内容要求）。', nextAction: '换一个符合要求的素材或修改描述后再试。', nextActionKind: 'REGENERATE' },
  DISK_FULL:           { text: '电脑存储空间不足。', nextAction: '清理磁盘空间后说「继续」。', nextActionKind: 'CONTINUE' },
  EDIT_NOT_DONE:       { text: '剪辑、字幕或封面处理没有完成，原素材和已有版本都已保留。', nextAction: '说「重新剪辑」。', nextActionKind: 'REGENERATE' },
  STOPPED:             { text: '这一步已停止，已完成的部分都已保留。', nextAction: '需要时说「继续」。', nextActionKind: 'CONTINUE' },
  OUT_OF_SCOPE:        { text: '这个操作超出了汇作可以代你执行的范围（例如改动原始素材或受保护的文件）。', nextAction: '换一种方式描述目标，或自己完成这一步。', nextActionKind: 'NONE' },
  APP_PROBLEM:         { text: '汇作内部检查没有通过，这一步已停下，已有结果都已保留。', nextAction: '把这份报告发给客服。', nextActionKind: 'CONTACT_SUPPORT' },
  REMOVED:             { text: '这一步已不再需要（付费确认、授权和同意环节已取消）。', nextAction: '无需操作。', nextActionKind: 'NONE' },
  GENERIC:             { text: '这一步没有完成，原因已记录。', nextAction: '把这份报告发给客服。', nextActionKind: 'CONTACT_SUPPORT' },
  // The request was refused before sending and after the automatic compaction retry; nothing was uploaded, submitted or charged for it.
  CONVERSATION_TOO_LONG: { text: '这段对话的内容超出单次可发送的上限，本轮没有发出；原请求和已成功的部分已保留。', nextAction: '先使用现有压缩机制整理当前对话，再按原任务继续；不要重复上传、提交或扣费。', nextActionKind: 'CONTINUE' },
  // R71 (PRD v0.2 R6 and §5, §6; R71-REASONS-ADDENDUM.md). No new nextActionKind: D's client list is unchanged.
  PLAN_NEEDS_FIX:      { text: '剪辑方案有一处不符合要求，转写和素材都已保留。', nextAction: '在原任务里修正后继续，沿用已有素材和转写。', nextActionKind: 'CONTINUE' },
  CUT_INSIDE_WORD:     { text: '有个切点落在一句话的词中间，转写和素材都已保留。', nextAction: '说「继续」，会把切点移到词与词之间。', nextActionKind: 'CONTINUE' },
  COVER_TITLE_MISSING: { text: '封面还缺主标题，视频和已完成的步骤都已保留。', nextAction: '说「继续」，会按本片内容补上标题。', nextActionKind: 'CONTINUE' },
  POST_COPY_MISSING:   { text: '发布用的标题和正文还没写齐，素材和剪辑方案都已保留。', nextAction: '说「继续」，会按素材内容补齐。', nextActionKind: 'CONTINUE' },
  SOURCE_RECORD_NEEDS_FIX: { text: '原素材处理记录与当前任务或运行组件未对应。', nextAction: '核对原操作和素材处理记录，修正后沿原任务继续。', nextActionKind: 'CONTINUE' },
  PREVIEW_QUERY_NEEDS_FIX: { text: '本次抖音发布预览查询的参数不完整或不匹配。', nextAction: '按原发布记录修正查询参数，重新读取已有预览。', nextActionKind: 'CONTINUE' },
  SHORT_TITLE_NEEDS_FIX: { text: '视频号短标题含有标点，需要去掉标点。', nextAction: '去掉短标题中的标点，保留原任务和其他文案继续。', nextActionKind: 'CONTINUE' },
  READINESS_SLOW:      { text: '开工前的检查超过了10秒，这次还没开始。', nextAction: '稍后再说一次同样的要求。', nextActionKind: 'CONTINUE' },
  READINESS_UNVERIFIED:{ text: '开工前没能确认字体、语音识别或剪辑组件可用，这次还没开始。', nextAction: '稍后再说一次同样的要求。', nextActionKind: 'CONTINUE' },
  RECORD_NOT_SAVED:    { text: '任务记录没能保存，后面的步骤没有继续，已完成的部分都已保留。', nextAction: '说「继续」再试一次，仍不行就把报告发给客服。', nextActionKind: 'CONTINUE' },
  RECORD_NO_ACCESS:    { text: '汇作没有权限写入任务记录，后面的步骤没有继续。', nextAction: '检查汇作数据文件夹的权限后说「继续」。', nextActionKind: 'CONTINUE' },
  PARTIAL_DELIVERY:    { text: '部分交付：视频可以播放，要求的字幕或封面还打不开。', nextAction: '说「继续」补做缺少的部分。', nextActionKind: 'CONTINUE' },
  PARTIAL_DELIVERY_COVER:    { text: '部分交付：视频可以播放，封面还打不开。', nextAction: '说「继续」补做封面。', nextActionKind: 'CONTINUE' },
  PARTIAL_DELIVERY_SUBTITLE: { text: '部分交付：视频可以播放，字幕还打不开。', nextAction: '说「继续」补做字幕。', nextActionKind: 'CONTINUE' },
  DELIVERY_UNVERIFIED: { text: '待核实：成片文件缺失、损坏或与原任务对不上，没有补卡。', nextAction: '在作品页查看这条任务后说「重新核对」。', nextActionKind: 'CONTINUE' },
  DELIVERY_CHECK_SLOW: { text: '待核实：核对成片超过了60秒，还没有补卡。', nextAction: '无需操作，下次打开作品页会再核对。', nextActionKind: 'AUTO' },
  ORDER_PENDING:       { text: '原订单结果待核实，可在此查看进度。', nextAction: '说「查看结果」，只查原订单，不会重新下单。', nextActionKind: 'CONTINUE' },
  TASK_HALTED:         { text: '此任务已停止，可查看已有结果。', nextAction: '需要时在作品页查看已有结果。', nextActionKind: 'NONE' },
  CHOOSE_TASK:         { text: '有几个任务都可以继续，请选择要继续的任务。', nextAction: '在列表里选一个，只会继续所选的任务。', nextActionKind: 'CONTINUE' },
  NO_TASK_TO_CONTINUE: { text: '当前会话没有可继续的任务。', nextAction: '说出要做的事，会作为新任务开始。', nextActionKind: 'NONE' },
  CONTINUE_REQUIRED:   { text: '原任务已保留，启动或唤醒不会自动继续制作。', nextAction: '在原会话或作品页明确说「继续」。', nextActionKind: 'CONTINUE' },
});
/** Reasons that come from a step's outcome rather than from a code (UR-14), and the fallback. */
export const OUTCOME_ONLY = Object.freeze(['AUTO_RETRIED']);
export const FALLBACK = 'GENERIC';

const ANY = null;
const fam = (...names) => names;
/**
 * Ordered rules: [reason, code pattern, families the code must appear in (any of), { notOnly }].
 * First match wins. Families are the catalog's (gen-member-catalog.mjs).
 */
export const RULES = Object.freeze([
  // 0. Owner, 29 Oct (R69-OWNER-DECISIONS-20261029-r1): the publish consent check stays until R70, so its codes are a publish
  //    step that did not complete, never REMOVED. Publish approvals (posting, R70) keep their publish reason as well.
  ['PUBLISH_NOT_DONE', /^PUBLISH_CONSENT_/u, fam('publish')],
  // 1. Owner decisions of 24 Oct: UR-12 (no native paid confirmation, no approval file, no member budget)
  //    and UR-16 (no rights or consent check). Generation side only: publish consent and approval are not
  //    part of those decisions (owner question Q3; O8 above). Kept, so not removed: billing authorizations
  //    (membership holds) and status consistency checks.
  //    v1.1 (C §6.1): every BUDGET_ code of the generation side belongs to the removed host budget controller, the
  //    settlement and ledger codes included (executor.js hostBudgetControllers); the generation cost ledger UR-12 keeps
  //    (profile ledgerPath) has no BUDGET_ code. Also removed: Ark governance, the member cost policy, the quote gates.
  ['REMOVED', /^PAID_|NATIVE_PAID|PAID_CONFIRMATION|DIRECT_HUMAN_APPROVAL|^APPROVAL_|_APPROVAL$|^UNAPPROVED_|RIGHTS|CONSENT|^BUDGET_|^COST_CAP$|^GOVERNANCE_|COST_POLICY|^COST_QUOTE_INVALID$|^QUOTE_EXPIRED$|^QUOTE_BINDING_REQUIRED$/u,
    fam('ark', 'host', 'agent', 'delivery', 'video', 'local'), { notOnly: fam('publish', 'membership') }],
  // 2. Stopped: the member's stop, or a cancellation. Internal aborts fall to their family.
  ['STOPPED', /CANCELL?ED$|CANCELL?ED_|^ABORTED$|^TASK_STOPPED$|STOP_REQUESTED|ABORTED_BEFORE_START/u, ANY],
  // 3. Money and the member account (server codes from harness-membership `membershipApiCodes`).
  ['BALANCE_LOW', /INSUFFICIENT_MEMBER_BALANCE|RECHARGE_REQUIRED|_BALANCE_|^BALANCE_|WALLET_EMPTY/u, ANY],
  ['MEMBERSHIP_ACCOUNT', /^MEMBERSHIP_NOT_ACTIVE$|ACCOUNT_RESTRICTED|ACCOUNT_FROZEN|^WALLET_NOT_FOUND$|^MEMBER_NOT_FOUND$/u, ANY],
  ['MEMBERSHIP_SIGNIN', /^MEMBERSHIP_LOGIN_REQUIRED$|^MEMBERSHIP_SESSION_REQUIRED$|^MEMBER_REQUIRED$|MEMBER_CREDENTIALS_INVALID|PASSWORD_LOGIN|PASSWORD_SETUP_REQUIRED|^SMS_CODE_INVALID$|^AUTH$|MEMBERSHIP_SESSION_CHANGED|MEMBERSHIP_READ_SESSION_CHANGED|MEMBERSHIP_SIGNED_OUT|MEMBERSHIP_TURN_OWNER_CHANGED/u, ANY],
  // 4. Already done: reuse the result.
  ['ALREADY_DONE', /ALREADY_(SUBMITTED|PUBLISHED|DONE|COMPLETED|SETTLED|CONSUMED|CONFIRMED|EXISTS)|DUPLICATE_WORK_FOUND|ALREADY_ATTEMPTED/u, ANY],
  // 5. The publish browser.
  ['BROWSER_CLOSED', /^CDP_(CONNECT|DISCONNECTED|NAVIGATION_DISCONNECTED|SESSION_CLOSED|TARGET_CLOSED)|CHROME_(REQUIRED|NOT_|UNAVAILABLE|CLOSED)|BROWSER_(REQUIRED|CLOSED|NOT_|UNAVAILABLE)/u, fam('publish', 'guard', 'agent', 'host')],
  // 6. Not known yet: keep the original and check it (UR-02).
  ['RESULT_UNCERTAIN', /UNKNOWN|UNCERTAIN|UNCONFIRMED|IN_PROGRESS|IN_FLIGHT(?!_LIMIT)|ALREADY_ACTIVE|NOT_RESUMABLE|PENDING|TIMEOUT|TIMED_OUT|^ETIMEDOUT$|DEADLINE|SETTLEMENT|RECOVERY_REQUIRED/u, ANY],
  // 7. Service trouble. The text does not claim a retry: the report shows autoRetries separately.
  ['SERVICE_BUSY', /RATE_LIMIT|TOO_MANY_REQUESTS|^SERVER$|^HTTP_5\d\d$|^HTTP_429$|SERVICE_NOT_READY|^(GENERATION_READ|ARK|PROVIDER|BILLING|MEMBERSHIP|UPSTREAM)\w*_UNAVAILABLE$|PROXY_UPSTREAM|^INTERNAL_ERROR$|STREAM_CLOSED|EMPTY_RESPONSE|MALFORMED_RESPONSE|IN_FLIGHT_LIMIT|RISK_LIMIT|^QUOTA$|UPSTREAM_FUNDS|^MEMBERSHIP_API_FAILED$|^PROXY_API_FAILED$|BILLING_UNREACHABLE|BILLING_NO_REPLY|GENERATION_CONCURRENCY/u, ANY],
  ['NETWORK_OFFLINE', /^ECONN|^ENOTFOUND$|^EPIPE$|^EAI_AGAIN$|^UND_ERR|SOCKET|NETWORK|^DNS|OFFLINE/u, ANY],
  // 8. Publishing platform login (not the Host's own login-checkpoint bookkeeping).
  ['PLATFORM_LOGIN', /^(?!LOGIN_CHECKPOINT_COMMIT_HANDLE_)\w*(LOGIN|CHECKPOINT|CAPTCHA|SLIDER|VERIFICATION_REQUIRED|VERIFY_REQUIRED|QR_CODE|ACCOUNT_MISMATCH|IDENTITY_MISMATCH|ORIGIN_MISMATCH|ACCOUNT_UNBOUND|NOT_LOGGED)/u, fam('publish')],
  // 9. The member's files and inputs. (UR-16 keeps the right-role / right-file checks: they land here.)
  ['DISK_FULL', /DISK_FULL|DISK_SPACE|ENOSPC|NO_SPACE|STORAGE_FULL/u, ANY],
  ['SOURCE_MISSING', /(FILE|SOURCE|MEDIA|INPUT|ASSET|VIDEO|AUDIO|IMAGE|REFERENCE|MATERIAL|ARTIFACT|SUBTITLE|ROLE|WORK|ATTACHMENT|FONT)\w*(NOT_FOUND|MISSING|GONE|DELETED|ABSENT)|^ENOENT$/u, ANY],
  ['SOURCE_CHANGED', /^(?!ADAPTER_|BUNDLE_|COMPOSE_PAGE_|AUTHORIZATION_|CATALOG_|PROFILE_|CONFIG_|PACKAGE_|ORIGINAL_TASK_)\w*(FILE|SOURCE|MEDIA|INPUT|ASSET|VIDEO|AUDIO|IMAGE|REFERENCE|MATERIAL|ORIGINAL|ATTACHMENT)\w*(CHANGED|DRIFT|MODIFIED|STALE|MISMATCH)/u, ANY],
  ['INPUT_UNSUPPORTED', /REJECT|SENSITIVE|MODERATION|CONTENT_(POLICY|FILTER|RISK|VIOLATION)|AUDIT_FAILED/u, fam('ark')],
  ['INPUT_UNSUPPORTED', /UNSUPPORTED_(FORMAT|CODEC|CONTAINER|MEDIA|FILE|CONTENT)|FORMAT|CODEC|TOO_LARGE|TOO_LONG|TOO_SHORT|SIZE_LIMIT|DURATION|RESOLUTION|ASPECT|FRAME_RATE|NO_AUDIO|NO_VIDEO|SENSITIVE_(CONTENT|WORD|IMAGE)|ROLE_|SPEAKER|DIALOGUE_|PROMPT_|LIMIT_EXCEEDED/u, ANY],
  // 10. Guard: outside what the employee may do for the member.
  ['OUT_OF_SCOPE', /^EMPLOYEE_|PROTECTED|READ_ONLY|OUTSIDE_WORKSPACE|FORBIDDEN|NOT_ALLOWED|OUT_OF_SCOPE|SYMLINK|HARDLINK|NOT_AUTHORIZED|UNAUTHORIZED|OUTSIDE_/u, ANY],
]);

/**
 * Codes whose rule reading would mislead the member. Checked before the rules.
 * - Billing holds that expired or vanished are re-made by UR-14's automatic retry; if one still reaches
 *   the report, the service did not come back in time.
 * - A transport failure after the model was contacted is "uncertain" in UR-14, not a network problem.
 * - Certificate and TLS failures are not fixed by the member's network.
 */
export const EXPLICIT = Object.freeze({
  NO_WORD_EVIDENCE: 'SOURCE_RECORD_NEEDS_FIX', RENDER_REQUEST_CHANGED: 'EDIT_NOT_DONE',
  REQUEST_INPUT_BUDGET_EXCEEDED: 'CONVERSATION_TOO_LONG',
  PIPELINE_SOURCE_MISMATCH: 'PLAN_NEEDS_FIX', SELECTION_FRAME_USE_UNVERIFIED: 'PLAN_NEEDS_FIX',
  TASK_EXECUTION_UNTRUSTED: 'PLAN_NEEDS_FIX', DIRECT_PUBLISH_TASK_REQUIRED: 'PUBLISH_NOT_DONE',
  INGEST_PRODUCER_BINDING_CHANGED: 'SOURCE_RECORD_NEEDS_FIX', TASK_STATUS_PREVIEW_ARGUMENTS: 'PREVIEW_QUERY_NEEDS_FIX',
  WECHAT_SHORT_TITLE_PUNCTUATION_INVALID: 'SHORT_TITLE_NEEDS_FIX',
  CREATE_RATE_LIMITED: 'SERVICE_BUSY',
  AUTHORIZATION_EXPIRED: 'SERVICE_BUSY', AUTHORIZATION_NOT_FOUND: 'SERVICE_BUSY', REQUEST_NOT_FOUND: 'SERVICE_BUSY',
  AUTHORIZATION_PROFILE_CHANGED: 'SERVICE_BUSY', MEMBERSHIP_DIRECT_STREAM_FAILED: 'SERVICE_BUSY', MEMBER_IN_FLIGHT_LIMIT_EXCEEDED: 'MEMBER_IN_FLIGHT',
  REQUEST_ID_REUSED: 'APP_PROBLEM', REQUEST_STATE_CONFLICT: 'RESULT_UNCERTAIN', USAGE_EVIDENCE_INCOMPLETE: 'RESULT_UNCERTAIN',
  PROXY_SETTLEMENT_NOT_FINAL: 'RESULT_UNCERTAIN',
  MEMBERSHIP_PROVIDER_TRANSPORT_FAILED: 'RESULT_UNCERTAIN', TRANSPORT: 'RESULT_UNCERTAIN',
  MEMBERSHIP_NATIVE_TRANSPORT_CONFLICT: 'APP_PROBLEM', METHOD_NOT_ALLOWED: 'APP_PROBLEM',
  CERT_HAS_EXPIRED: 'APP_PROBLEM', DEPTH_ZERO_SELF_SIGNED_CERT: 'APP_PROBLEM', ERR_TLS_CERT_ALTNAME_INVALID: 'APP_PROBLEM', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'APP_PROBLEM',
  TASK_STEP_BUDGET_EXHAUSTED: 'APP_PROBLEM', CURRENT_TASK_ADMISSION_REQUIRED: 'RESULT_UNCERTAIN',
  // Ark's paid-approval text check (dsh-ark-generation executor assertAuthorizationText): part of the removed approval.
  INVALID_AUTHORIZATION_TEXT: 'REMOVED',
  // A generation-status consistency check, not a paid confirmation.
  GENERATION_CONFIRMATION_CHANGED: 'RESULT_UNCERTAIN',
  // Chat E's UR-15 refusals (dev-e-r69, not yet in the code): the rules already give POSTPROCESS_SOURCE_CHANGED
  // -> SOURCE_CHANGED and POSTPROCESS_TOOL_NOT_ALLOWED -> OUT_OF_SCOPE. MEDIA_UNDECODABLE is normally an omission
  // (owner Q3: the file is left out and listed; its member text is ADAPTATION_WHY below); this entry is for the rare
  // step that stops on it.
  MEDIA_UNDECODABLE: 'INPUT_UNSUPPORTED', REQUEST_UNFITTABLE: 'INPUT_UNSUPPORTED',
  // v1.1, B -> A: codes the r6 code produces outside the v2 generator's reach (client message tables, `failed(...)`).
  ASR_EMPTY_RESULT: 'INPUT_UNSUPPORTED', ASR_RESULT_QUERY_REQUIRED: 'RESULT_UNCERTAIN', CONTEXT_BIND_FAILED: 'APP_PROBLEM',
  COVER_FRAME_MAPPING_INVALID: 'APP_PROBLEM', DEFAULTS_CONFLICT: 'EDIT_NOT_DONE', DRAFT_METADATA_TIMEOUT: 'SERVICE_BUSY',
  LOCAL_RECOVERY_STOPPED: 'EDIT_NOT_DONE', POSTPROCESS_OUTCOME_UNKNOWN: 'RESULT_UNCERTAIN', SETTINGS_METADATA_TIMEOUT: 'SERVICE_BUSY',
  SETTINGS_RESOURCE_TIMEOUT: 'SERVICE_BUSY', VIDEO_SETTINGS_FAILED: 'EDIT_NOT_DONE', WRITE_UNCERTAIN: 'RESULT_UNCERTAIN',
  // v1.1, C -> A (§6.1): removed generation codes that today's catalog lacks (no family, so no rule can name them).
  JOB_ALREADY_CONSUMED: 'REMOVED', MEMBER_COST_POLICY_CHANGED: 'REMOVED', MEMBER_COST_POLICY_REPREPARE_REQUIRED: 'REMOVED',
  QUOTE_BINDING_REQUIRED: 'REMOVED',
  // Kept by C §6.1 as the duplicate-enqueue guard (durable-generation.mjs): a duplicate, not an approval.
  APPROVAL_ALREADY_CONSUMED: 'ALREADY_DONE',
  // v1.1, C -> A (§6.3): the new codes. Progress codes reach a report only when a step ends on them.
  ORIGINAL_CHECK_PENDING: 'RESULT_UNCERTAIN', ORIGINAL_CHECKED_ACCEPTED: 'RESULT_UNCERTAIN', ORIGINAL_CHECK_UNKNOWN: 'RESULT_UNCERTAIN',
  ORIGINAL_CHECKED_NOT_ACCEPTED: 'GENERATION_NOT_DONE', PAID_RESUBMIT_LIMIT: 'GENERATION_NOT_DONE', LEGACY_JOB_NOT_SENT: 'GENERATION_NOT_DONE',
  PLAN_FIT_INVARIANT: 'APP_PROBLEM', MODEL_CAPABILITY_UNVERIFIED: 'APP_PROBLEM', UNBOUND_PROVIDER_TASK: 'APP_PROBLEM',
  ROLE_NOT_FOUND: 'SOURCE_MISSING', ROLE_AMBIGUOUS: 'INPUT_UNSUPPORTED', ROLE_NOT_READY: 'INPUT_UNSUPPORTED', ROLE_CAPACITY_EXCEEDED: 'INPUT_UNSUPPORTED',
  // R71 (PRD v0.2 R6): the refusals of the 3 Nov live tests. A plan the model can fix before any work is AUTO; the cause
  // of a readiness or record failure refines the reason at runtime (CAUSES below).
  DIALOGUE_PLAN_INVALID: 'PLAN_NEEDS_FIX', SELECTION_PLAN_INVALID: 'PLAN_NEEDS_FIX', SELECTION_PLAN_EMPTY_SPEECH: 'PLAN_NEEDS_FIX',
  SELECTION_CROSSES_WORD: 'CUT_INSIDE_WORD', COVER_TITLE_REQUIRED: 'COVER_TITLE_MISSING', PLATFORM_COPY_REQUIRED: 'POST_COPY_MISSING',
  TASK_READINESS_UNVERIFIED: 'READINESS_UNVERIFIED', READINESS_TIMEOUT: 'READINESS_SLOW', TASK_RECORD_UNAVAILABLE: 'RECORD_NOT_SAVED',
  // R71 (PRD §5, §6): chat D's delivery-check outcomes and chat C's resolver, by the codes proposed in R71-REASONS-ADDENDUM.md.
  DELIVERY_PARTIAL: 'PARTIAL_DELIVERY', DELIVERY_NEEDS_REVIEW: 'DELIVERY_UNVERIFIED', DELIVERY_CHECK_TIMEOUT: 'DELIVERY_CHECK_SLOW',
  DELIVERY_OUTSIDE_PENDING: 'ORDER_PENDING', DELIVERY_TASK_ENDED: 'TASK_HALTED',
  CARD_EVIDENCE_SAVE_FAILED: 'RECORD_NOT_SAVED', DELIVERY_TRIGGER_FAILED: 'DELIVERY_UNVERIFIED',
  // Chat C's resolver (R71-RESUME-CONTRACT §1, §7): its codes as C names them.
  RESUME_CHOICE_REQUIRED: 'CHOOSE_TASK', RESUME_CHOICE_UNCLEAR: 'CHOOSE_TASK', RESUME_NO_TASK: 'NO_TASK_TO_CONTINUE',
  CARD_TASK_STOPPED: 'TASK_HALTED', CARD_TASK_FINISHED: 'ALREADY_DONE', CARD_NOT_IN_SESSION: 'NO_TASK_TO_CONTINUE', RESUME_AGENT_UNAVAILABLE: 'STOPPED',
  ORIGINAL_CONFIRMATION_REQUIRED: 'CONTINUE_REQUIRED',
  DELIVERY_MODE_CHANGED: 'DELIVERY_UNVERIFIED', DELIVERY_MODE_OFF: 'DELIVERY_UNVERIFIED',
  TASK_RECORD_UNREADABLE: 'APP_PROBLEM', TASK_RECORD_VERSION_UNSUPPORTED: 'APP_PROBLEM',
  // The table shipped with build 109 mapped the codes below. The catalog generator no longer reaches a definition of
  // them, so without an entry here they would read as GENERIC. Each keeps the reason it had. The first group still
  // occurs in current source; the second does not, and no record of its retirement was found.
  DELIVERY_TASK_ID_INVALID: 'OUT_OF_SCOPE', EMPLOYEE_H264_FILE_DRIFT: 'SOURCE_CHANGED', EMPLOYEE_LOCAL_EXEC_ABORTED_BEFORE_START: 'STOPPED',
  EMPLOYEE_LOCAL_EXEC_INVALID_ARGUMENTS: 'OUT_OF_SCOPE', EMPLOYEE_LOCAL_EXEC_INVALID_TIMEOUT: 'RESULT_UNCERTAIN',
  EMPLOYEE_LOCAL_EXEC_UNAVAILABLE: 'OUT_OF_SCOPE', EMPLOYEE_SCOPED_RUNTIME_GUARD_REQUIRED: 'OUT_OF_SCOPE',
  MAINTENANCE_CALL_NOT_PERSISTED: 'OUT_OF_SCOPE', MAINTENANCE_MAIN_SESSION_REQUIRED: 'OUT_OF_SCOPE', MAINTENANCE_SOURCE_UNAVAILABLE: 'OUT_OF_SCOPE',
  MCP_TOOL_GRANTS_UNSUPPORTED: 'OUT_OF_SCOPE', SERVER: 'SERVICE_BUSY', TASK_NO_PROGRESS: 'APP_PROBLEM', UNDER_REVIEW: 'PUBLISH_NOT_DONE',
  EMPLOYEE_H264_DIRECTORY_INVALID: 'OUT_OF_SCOPE', EMPLOYEE_H264_FAILED: 'OUT_OF_SCOPE', EMPLOYEE_H264_FILE_INVALID: 'OUT_OF_SCOPE',
  EMPLOYEE_H264_FRONT_MOOV_REQUIRED: 'OUT_OF_SCOPE', EMPLOYEE_H264_MP4_INVALID: 'OUT_OF_SCOPE', EMPLOYEE_H264_NONCANONICAL_PATH: 'OUT_OF_SCOPE',
  EMPLOYEE_H264_OUTPUT_BINDING_MISMATCH: 'OUT_OF_SCOPE', EMPLOYEE_H264_RECEIPT_INVALID: 'OUT_OF_SCOPE', EMPLOYEE_H264_SOURCE_DRIFT: 'SOURCE_CHANGED',
  EMPLOYEE_LOCAL_EDIT_INVALID_ARGUMENTS: 'OUT_OF_SCOPE', GENERATION_COUNT_UNIMPLEMENTED: 'GENERATION_NOT_DONE', LEDGER_LIMIT: 'APP_PROBLEM',
  LOCAL_EDIT_FIXED_MEDIA_RUNTIME_UNAVAILABLE: 'PUBLISH_NOT_DONE', PUBLISH_BINDING_REQUIRED: 'APP_PROBLEM', RECORDED_RESULT_MISMATCH: 'APP_PROBLEM',
  SUBTITLE_RESULT_UNCONFIRMED: 'RESULT_UNCERTAIN', TASK_QUESTION_DISABLED: 'APP_PROBLEM',
  // Both codes are still in the catalog, in other families than when the build-109 table was made, so the rules would
  // now give them another reason. They keep the reason they had.
  PUBLICATION_BINDING_UNAVAILABLE: 'APP_PROBLEM', TASK_INTENT_UNCLEAR: 'GENERATION_NOT_DONE',
  // B110 clipfix (P1-5): the rule reading would tell the member the wrong thing.
  // - The two ASR runtime codes are reached in the `local` family, so the rules read them as an unfinished edit
  //   (「重新剪辑」); the packaged interpreter failed its signature or probe check, which is an app-side problem.
  // - PUBLISH_FAILED is reached in `agent`, whose family default is APP_PROBLEM (「发给客服」); it is the publish
  //   step that did not complete, so the publish reason applies.
  // - DIRECT_PUBLISH_MANIFEST_PATH_INVALID is the model's own input, not a publish step that stopped half-way.
  // - DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED matches the ALREADY_DONE rule (「无需操作」); the member has to say
  //   「继续」 for the original task to resume.
  ASR_RUNTIME_CODESIGN_BLOCKED: 'APP_PROBLEM', ASR_RUNTIME_PROBE_FAILED: 'APP_PROBLEM',
  PUBLISH_FAILED: 'PUBLISH_NOT_DONE', DIRECT_PUBLISH_MANIFEST_PATH_INVALID: 'INPUT_UNSUPPORTED',
  DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED: 'CONTINUE_REQUIRED',
});

/**
 * R71: a cause refines the reason of a code (TASK_READINESS_UNVERIFIED, TASK_RECORD_UNAVAILABLE, DELIVERY_PARTIAL). The
 * cause is the bounded `{ code }` the Host carries (tool-errors.mjs r6Cause), or D's `missing` list; never a path.
 */
export const CAUSES = Object.freeze({
  TASK_READINESS_UNVERIFIED: cause => cause?.code === 'READINESS_TIMEOUT' ? 'READINESS_SLOW' : 'READINESS_UNVERIFIED',
  TASK_RECORD_UNAVAILABLE: cause => {
    const c = String(cause?.code ?? '');
    if (/^(ENOSPC|EDQUOT)$|DISK_FULL|NO_SPACE/u.test(c)) return 'DISK_FULL';
    if (/^(EACCES|EPERM|EROFS)$|PERMISSION|READ_ONLY/u.test(c)) return 'RECORD_NO_ACCESS';
    if (/^TASK_RECORD_(?:UNREADABLE|VERSION_UNSUPPORTED)$/u.test(c)) return 'APP_PROBLEM';
    if (/_INVALID$|_MISMATCH$|_CONFLICT$/u.test(c)) return 'APP_PROBLEM';
    return 'RECORD_NOT_SAVED';
  },
  DELIVERY_PARTIAL: (cause, { missing } = {}) => {
    const set = new Set(Array.isArray(missing) ? missing : []);
    return set.size === 1 && set.has('cover') ? 'PARTIAL_DELIVERY_COVER' : set.size === 1 && set.has('subtitle') ? 'PARTIAL_DELIVERY_SUBTITLE' : 'PARTIAL_DELIVERY';
  },
});
/**
 * Reasons that never stand for a step whose execution state is UNKNOWN (UR-02): the readiness reasons say the task did
 * not start, and the plan reasons say the plan can be fixed in place. With UNKNOWN they read RESULT_UNCERTAIN. Their
 * texts make no claim about execution otherwise, so a caller that passes no state still gets a true sentence.
 */
export const NOT_STARTED_REASONS = Object.freeze(['MEMBER_IN_FLIGHT', 'PLAN_NEEDS_FIX', 'CUT_INSIDE_WORD', 'POST_COPY_MISSING', 'COVER_TITLE_MISSING', 'READINESS_SLOW', 'READINESS_UNVERIFIED',
  'SOURCE_RECORD_NEEDS_FIX', 'PREVIEW_QUERY_NEEDS_FIX', 'SHORT_TITLE_NEEDS_FIX']);

/**
 * v1.1 (E -> A, C -> A): member text for the plan's adaptation codes (E DESIGN §2.5, C §3.2 and §3.4). They are not
 * failure reasons: the Host writes adaptationWhy(record.reasons) into D's filled.adaptations[].why, shown in （…）.
 * MEDIA_UNDECODABLE is an omission (owner Q3, 24 Oct): the file is left out of the request and listed.
 * MODEL_SWITCHED_FOR_DURATION is proposed for owner O5 (switch to 2.5 when allowed); C confirms the name.
 */
export const ADAPTATION_WHY = Object.freeze({
  DURATION_NOT_WHOLE_SECONDS: '生成时长须为整秒', DURATION_ABOVE_MODEL_MAX: '超过模型支持的最长时长',
  DURATION_BELOW_MODEL_MIN: '低于模型支持的最短时长', DURATION_FROM_DEFAULTS: '没有说时长，用了默认时长',
  MODEL_SWITCHED_FOR_DURATION: '原模型不支持这个时长，换用了支持的模型',
  FORMAT_UNSUPPORTED: '格式不受支持，已转换', FORMAT_MISLABELED: '扩展名与实际格式不符，已按实际格式处理',
  LONG_EDGE_ABOVE_MAX: '图片太大，已等比缩小', SHORT_EDGE_BELOW_MIN: '图片太小，已等比放大',
  RATIO_OUTSIDE_RANGE: '画面比例超出范围，已补白边', FILE_ABOVE_MAX: '文件太大，已压缩',
  REQUEST_ABOVE_MAX: '提交内容太大，已压缩参考素材', MEDIA_UNDECODABLE: '文件无法读取，已跳过，没有用于生成',
  PROMPT_SCREEN_TEXT_REMOVED: '生成的画面不带文字，已从描述中去掉', MODEL_SUBTITLES_TO_LOCAL: '字幕改为生成后另加',
  TITLE_CARDS_TO_COVER: '标题卡改为封面标题', TITLE_TEXT_TO_COVER: '标题文字改为封面标题',
  DIALOGUE_SPEAKERS_ASSIGNED: '没标说话人的台词按角色轮流分配', VOICE_REFERENCE_UNAVAILABLE: '角色没有声音样本，台词不用参考声音',
  REFERENCES_TRIMMED: '参考素材超过数量上限，多出的没有使用', SNAPSHOT_SPLIT: '设置内容较多，已分开保存',
  SELECTION_GOAL_SPLIT: '描述较长，已分段处理', SOURCES_BATCHED: '素材较多，已分批处理', READINESS_ROLES_BATCHED: '角色较多，已分批检查',
});
export const ADAPTATION_FALLBACK = '已自动调整';

/** The reason of a code that no rule names, by the first family it appears in (FAMILY_ORDER). */
export const FAMILY_ORDER = Object.freeze(['membership', 'ark', 'publish', 'delivery', 'video', 'local', 'media', 'guard', 'agent', 'host']);
export const FAMILY_DEFAULT = Object.freeze({
  membership: 'APP_PROBLEM', ark: 'GENERATION_NOT_DONE', publish: 'PUBLISH_NOT_DONE', delivery: 'APP_PROBLEM',
  video: 'EDIT_NOT_DONE', local: 'EDIT_NOT_DONE', media: 'EDIT_NOT_DONE', guard: 'OUT_OF_SCOPE', agent: 'APP_PROBLEM', host: 'APP_PROBLEM',
});

/** Pure: the one reason for `code`, given the families it appears in. */
export function ruleReason(code, families) {
  if (Object.hasOwn(EXPLICIT, code)) return EXPLICIT[code];
  const set = new Set(families);
  for (const [reason, rx, inFamilies, extra] of RULES) {
    if (!rx.test(code)) continue;
    if (inFamilies && !inFamilies.some(f => set.has(f))) continue;
    if (extra?.notOnly && [...set].every(f => extra.notOnly.includes(f))) continue;
    return reason;
  }
  const first = FAMILY_ORDER.find(f => set.has(f));
  return first ? FAMILY_DEFAULT[first] : FALLBACK;
}

/** Build the code -> reason table from a regenerated catalog (schema v2, or v1 without `codes`). */
export function computeReasonTable(catalog) {
  const families = {};
  for (const [f, codes] of Object.entries(catalog.families ?? {})) for (const c of Object.keys(codes)) (families[c] ??= []).push(f);
  const byCode = {};
  // v1.1: every EXPLICIT code is in the table, also one the catalog generator does not reach (B's harvest).
  for (const code of [...new Set([...Object.keys(families), ...Object.keys(EXPLICIT)])].sort()) byCode[code] = ruleReason(code, families[code] ?? []);
  return byCode;
}

let table = null;
const here = dirname(fileURLToPath(import.meta.url));
function loadTable() {
  if (table) return table;
  try { table = JSON.parse(readFileSync(join(here, 'member-reasons.generated.json'), 'utf8')).byCode ?? {}; }
  catch { table = {}; }
  return table;
}
const logged = new Set();
/** Unknown codes are logged once per process: the code only, never member content. */
export const defaultLog = record => { try { process.emitWarning(JSON.stringify(record), { code: 'HUIZUO_MEMBER_REASON' }); } catch { /* never throw from logging */ } };
/** v1.1: the reasons that may carry the kept original request ID (UR-02: keep the original ID and report it). */
export const REQUEST_REF_REASONS = Object.freeze(['RESULT_UNCERTAIN', 'SERVICE_BUSY', 'MEMBER_IN_FLIGHT']);
export const REQUEST_REF_RE = /^[A-Za-z0-9._:-]{1,200}$/u;
const view = (id, requestRef) => Object.freeze(REQUEST_REF_REASONS.includes(id) && typeof requestRef === 'string' && REQUEST_REF_RE.test(requestRef)
  ? { reasonId: id, ...REASONS[id], requestRef } : { reasonId: id, ...REASONS[id] });

/**
 * The member-facing Reason for a code: { reasonId, text, nextAction, nextActionKind, requestRef? }. Unknown or
 * missing codes map to GENERIC and are logged once as { event: 'member_reason_unknown_code', code }.
 * `requestRef` (v1.1) is kept only for REQUEST_REF_REASONS and only when it has the ID shape.
 */
export function reasonFor(code, { log = defaultLog, byCode = loadTable(), requestRef, cause, execution, missing } = {}) {
  // R71: EXPLICIT is the source the table is computed from; reading it first keeps a new entry effective before T5
  // regenerates member-reasons.generated.json.
  let known = typeof code === 'string' && Object.hasOwn(EXPLICIT, code) ? EXPLICIT[code]
    : typeof code === 'string' && Object.hasOwn(byCode, code) ? byCode[code] : undefined;
  if (known && typeof code === 'string' && Object.hasOwn(CAUSES, code)) known = CAUSES[code](cause, { missing }) ?? known;
  const state = typeof execution === 'string' ? execution : execution?.state;
  if (known && state === 'UNKNOWN' && NOT_STARTED_REASONS.includes(known)) known = 'RESULT_UNCERTAIN';
  // R69 (C §1, §2): a historical generation row may carry a code of the removed paid-path machinery (approval, native
  // confirmation, budget, rights). Current code no longer produces it, so the table does not list it; it reads as removed.
  if (known === undefined && typeof code === 'string' && ruleReason(code, ['ark']) === 'REMOVED') known = 'REMOVED';
  const id = known && REASONS[known] ? known : FALLBACK;
  if (id === FALLBACK) {
    const key = typeof code === 'string' ? code.slice(0, 128) : `<${typeof code}>`;
    if (!logged.has(key)) { logged.add(key); log({ event: 'member_reason_unknown_code', code: typeof code === 'string' ? key : null }); }
  }
  if (code === 'NO_WORD_EVIDENCE' && id === 'SOURCE_RECORD_NEEDS_FIX') {
    return Object.freeze({ ...view(id, requestRef), text: '此处缺少可核对的逐词时间，暂时无法按光标分行。',
      nextAction: '可继续查看本版字幕。', nextActionKind: 'NONE' });
  }
  return view(id, requestRef);
}

/**
 * UR-14: the Reason of a step's automatic-retry outcome. A step that recovered by itself is DONE and
 * carries no Reason in D's report (the report shows `autoRetries`); this returns AUTO_RETRIED for other
 * surfaces. A stopped step uses the outcome's reason, else the code's.
 */
export function reasonForOutcome({ recovered, code, reason, requestRef, requestId } = {}, options = {}) {
  const ref = requestRef ?? requestId;   // UR-14's step outcome is { requestId, attempts, recovered, closed[], reason, code, ref } (DESIGN.md)
  if (recovered) return view('AUTO_RETRIED');
  if (reason && REASONS[reason]) return view(reason, ref);
  return reasonFor(code, { ...options, requestRef: ref });
}

/**
 * v1.1: D's `why` for one adaptation record: the texts of its reason codes, in order, joined by 「；」. An unknown code
 * gives ADAPTATION_FALLBACK and is logged once as { event: 'member_adaptation_unknown_code', code }.
 */
export function adaptationWhy(reasons, { log = defaultLog } = {}) {
  const texts = [];
  for (const code of (Array.isArray(reasons) ? reasons : [reasons])) {
    const known = typeof code === 'string' && Object.hasOwn(ADAPTATION_WHY, code);
    if (!known) { const key = `adapt:${typeof code === 'string' ? code.slice(0, 128) : typeof code}`;
      if (!logged.has(key)) { logged.add(key); log({ event: 'member_adaptation_unknown_code', code: typeof code === 'string' ? code.slice(0, 128) : null }); } }
    const t = known ? ADAPTATION_WHY[code] : ADAPTATION_FALLBACK;
    if (!texts.includes(t)) texts.push(t);
  }
  return texts.length ? texts.join('；') : ADAPTATION_FALLBACK;
}
export function _resetForTests() { table = null; logged.clear(); }

/**
 * R71 (PRD v0.2 §5): what the member sees when 「继续」 or the delivery check settles a task. These are status lines,
 * not failure reasons; chat C (resume replies) and chat D (视频卡片, 「需要你处理」) show `text` word for word.
 * RESUMING is composed from fixed step words only: feedbackFor('RESUMING', { kept: ['subtitle', 'plan'], next: 'cover' })
 * gives 「字幕和剪辑方案已保留，正在继续制作封面。」.
 */
export const MEMBER_FEEDBACK = Object.freeze({
  OPENED_LAST:   { text: '已打开上次的成片。' },
  CARD_RESTORED: { text: '成片已找回，已补上视频卡片。' },
  RESUMING:      { text: null },
  ORDER_PENDING: { text: '原订单结果待核实，可在此查看进度。', reasonId: 'ORDER_PENDING' },
  TASK_HALTED:   { text: '此任务已停止，可查看已有结果。', reasonId: 'TASK_HALTED' },
  PARTIAL:       { text: null, reasonId: 'PARTIAL_DELIVERY' },
  NEEDS_REVIEW:  { text: null, reasonId: 'DELIVERY_UNVERIFIED' },
  CHOOSE_TASK:   { text: '请选择要继续的任务。', reasonId: 'CHOOSE_TASK' },
  NO_TASK:       { text: '当前会话没有可继续的任务。', reasonId: 'NO_TASK_TO_CONTINUE' },
});
/**
 * Step words for RESUMING: what was kept (noun) and what continues (verb phrase). The keys are C's stepOutcomes steps
 * (R71-RESUME-CONTRACT §3: asr, cutPlan, render, subtitles, cover; seedance prepare, collect, postprocess) plus card,
 * and the short aliases transcript, plan, subtitle.
 */
export const STEP_KEPT = Object.freeze({ asr: '转写', cutPlan: '剪辑方案', subtitles: '字幕', cover: '封面', render: '成片', card: '视频卡片',
  prepare: '生成准备', collect: '取回的视频', postprocess: '后期处理', transcript: '转写', plan: '剪辑方案', subtitle: '字幕' });
export const STEP_NEXT = Object.freeze({ asr: '转写', cutPlan: '确定剪辑方案', subtitles: '制作字幕', cover: '制作封面', render: '制作成片', card: '补上视频卡片',
  prepare: '生成准备', collect: '取回视频', postprocess: '后期处理', transcript: '转写', plan: '确定剪辑方案', subtitle: '制作字幕' });
const joinZh = words => words.length <= 1 ? (words[0] ?? '') : words.length === 2 ? `${words[0]}和${words[1]}` : `${words.slice(0, -1).join('、')}和${words.at(-1)}`;
/**
 * The member text of one feedback state: { feedbackId, text, reason? }. PARTIAL and NEEDS_REVIEW carry their Reason
 * (D's `Outcome.reason`), so the text is the reason's own text. An unknown state or step returns null; it never invents text.
 */
export function feedbackFor(state, { kept = [], next, missing } = {}) {
  if (!Object.hasOwn(MEMBER_FEEDBACK, state)) return null;
  if (state === 'RESUMING') {
    const keptWords = [...new Set((Array.isArray(kept) ? kept : []).map(k => STEP_KEPT[k] ?? null))];
    if (!keptWords.length || keptWords.some(w => !w) || !Object.hasOwn(STEP_NEXT, next) || keptWords.includes(STEP_KEPT[next])) return null;
    return Object.freeze({ feedbackId: state, text: `${joinZh(keptWords)}已保留，正在继续${STEP_NEXT[next]}。` });
  }
  const entry = MEMBER_FEEDBACK[state];
  const reasonId = state === 'PARTIAL' ? CAUSES.DELIVERY_PARTIAL(null, { missing }) : entry.reasonId;
  const reason = reasonId ? { reasonId, ...REASONS[reasonId] } : undefined;
  return Object.freeze({ feedbackId: state, text: entry.text ?? reason.text, ...(reason ? { reason: Object.freeze(reason) } : {}) });
}
/** R71: D's delivery-check outcome kinds (R71-DELIVERY-QUEUE-CONTRACT §3) to the Reason D stores in `Outcome.reason`. */
export const DELIVERY_OUTCOME_REASON = Object.freeze({ PARTIAL: 'DELIVERY_PARTIAL', NEEDS_REVIEW: 'DELIVERY_NEEDS_REVIEW', OUTSIDE_PENDING: 'DELIVERY_OUTSIDE_PENDING', ENDED: 'DELIVERY_TASK_ENDED' });
export function deliveryReason(kind, { missing, cause, timeout = false, log } = {}) {
  if (kind === 'NEEDS_REVIEW' && timeout) return reasonFor('DELIVERY_CHECK_TIMEOUT', { ...(log ? { log } : {}) });
  const code = DELIVERY_OUTCOME_REASON[kind];
  return code ? reasonFor(code, { missing, cause, ...(log ? { log } : {}) }) : null;
}
