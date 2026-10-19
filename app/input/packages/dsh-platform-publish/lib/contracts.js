import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { PLATFORMS, PLATFORM_ORIGINS } from './platform-registry.js';
export { PLATFORMS, PLATFORM_ORIGINS };

export const MAX_READ_EVIDENCE_AGE_MS = 30 * 60_000;
export const CURRENT_SESSION_HUMAN_COMMAND_CHANNEL = "dsh-current-session-human-command";
export const OFFLINE_TEST_CHANNEL = "offline-test-only";
export const CREATOR_IDENTITY_CHECK_MODES = Object.freeze({
  LEGACY_REQUIRED: "LEGACY_REQUIRED",
  SKIPPED_BY_DEFAULT: "SKIPPED_BY_DEFAULT",
  EXPLICIT_SINGLE_USE: "EXPLICIT_SINGLE_USE"
});
export const CREATOR_IDENTITY_MATCH_STATES = Object.freeze({
  SKIPPED_BY_POLICY: "SKIPPED_BY_POLICY",
  MATCHED: "MATCHED",
  MISMATCH: "MISMATCH",
  UNAVAILABLE: "UNAVAILABLE"
});
export const CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM = "CURRENT_AUTHENTICATED_SESSION";
export const MANUAL_CONTINUATION_MECHANISM_AUTHORIZATION_SHA256 = "3911f3d8df77e167d5faa2eee7c5694de1237ffb8521a15fb2a697856d16f3de";

const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SAFE_MANAGEMENT_ROW_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const SAFE_NONCE = /^[A-Za-z0-9._-]{32,128}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SENSITIVE = /cookie|authorization\s*:|bearer\s+|password|api[_-]?key|token\s*[:=]|(?:^|[?&])(?:code|ticket|session|auth)=/i;
// PB-01: the wording of a chat message never grants, denies or scopes publishing.
// Permission comes only from a confirm-card publish-intent.v2 or an approved plan.

const ASSET_KEYS = new Set(["path", "sha256"]);
const MANIFEST_KEYS = new Set(["schema_version", "package_id", "video", "packaging_qc", "content_gate", "platforms"]);
const QC_KEYS = new Set(["status", "report"]);
const CONTENT_GATE_KEYS = new Set(["machine_content_qc", "human_waiver", "effective_local_state", "publish_state"]);
const MACHINE_CONTENT_KEYS = new Set(["status", "report", "rejection"]);
const HUMAN_WAIVER_KEYS = new Set(["status", "record", "scope", "publish_authorized"]);
const WAIVER_V2_KEYS = new Set([
  "schema_version", "task_id", "recorded_at", "user_statement_verbatim", "decision",
  "scope", "publish_authorized", "paid_regeneration_authorized", "do_not_generalize",
  "supersedes", "machine_findings_acknowledged", "bindings", "orthogonal_state",
  "max_final_package_state", "forbidden"
]);
const WAIVER_V3_KEYS = new Set([
  "schema_version", "task_id", "recorded_at", "user_statement_verbatim", "decision",
  "scope", "publish_authorized", "paid_regeneration_authorized", "do_not_generalize",
  "supersedes", "finding_codes", "accepts_all_findings_in_bound_rejection",
  "renamed_or_downgraded", "bindings", "max_final_package_state"
]);
const WAIVER_V2_BINDING_KEYS = new Set([
  "raw_video_sha256", "script_sha256", "prompt_sha256", "machine_qc_report_sha256",
  "machine_rejection_sha256"
]);
const WAIVER_V3_BINDING_KEYS = new Set([
  "source_video_sha256", "final_video_sha256", "machine_qc_report_sha256",
  "machine_rejection_sha256"
]);
const WAIVER_ORTHOGONAL_KEYS = new Set([
  "machine_content_qc", "human_waiver", "effective_local_gate", "publish_authorized"
]);
const PLATFORM_KEYS = new Set(["account", "copy", "covers", "publish_intent", "replace_target", "schedule", "work_match", "aigc_disclosure"]);
const COVERS_KEYS = new Set(["portrait_3_4", "landscape_4_3"]);
const WORK_MATCH_KEYS = new Set(["mode", "text"]);
const JOB_V1_KEYS = new Set([
  "schema_version", "job_id", "operation", "package_id", "manifest_path", "manifest_digest",
  "creator_read_receipt", "gate_approval", "evidence_bindings", "platform_policy_sha256",
  "governance_sha256", "output_dir", "platforms", "execution_policy"
]);
const RETRY_BINDING_KEYS = new Set([
  "retry_grant_id", "prior_approval_id", "recovery_receipt_path",
  "recovery_receipt_sha256", "recovery_evidence_digest", "recovery_depth"
]);
const JOB_V2_KEYS = new Set([...JOB_V1_KEYS, "retry_binding"]);
const CONTINUATION_BINDING_KEYS = new Set([
  "manual_continuation_grant_id", "uncertain_successor_approval_id",
  "manual_reconciliation_read_id", "manual_reconciliation_receipt_path",
  "manual_reconciliation_receipt_sha256", "manual_reconciliation_evidence_digest",
  "manual_reconciliation_decision", "continuation_depth"
]);
const JOB_V3_KEYS = new Set([...JOB_V2_KEYS, "continuation_binding"]);
const POLICY_KEYS = new Set([
  "prepare_may_upload", "max_uploads_per_platform", "max_submits_per_platform",
  "automatic_retry", "cdp_lease", "legacy_scripts_allowed"
]);
const APPROVAL_KEYS = new Set(["schema_version", "approval_record", "approval_record_digest", "one_time_authorization"]);
const APPROVAL_RECORD_V1_KEYS = new Set([
  "approval_id", "job_id", "job_path", "job_digest", "package_id", "package_digest",
  "targets", "gate_approval", "evidence_bindings", "platform_policy_sha256", "output_dir", "governance_sha256"
]);
const APPROVAL_RECORD_V2_KEYS = new Set([...APPROVAL_RECORD_V1_KEYS, "retry_binding"]);
const APPROVAL_RECORD_V3_KEYS = new Set([...APPROVAL_RECORD_V2_KEYS, "continuation_binding"]);
const AUTH_KEYS = new Set([
  "granted", "authorization_id", "authorized_at", "expires_at", "source",
  "authorization_text", "scope", "consumed", "nonce"
]);
const READ_RECEIPT_V1_KEYS = new Set([
  "schema_version", "read_id", "package_id", "manifest_digest", "session_call_id",
  "session_root_call_id", "approval_channel", "preflight_binding_digest", "observed_at", "state", "platforms"
]);
const READ_RECEIPT_V2_KEYS = new Set([
  ...READ_RECEIPT_V1_KEYS, "retry_grant_id", "prior_approval_id", "recovery_evidence_digest"
]);
const READ_RECEIPT_V3_KEYS = new Set([...READ_RECEIPT_V2_KEYS, ...CONTINUATION_BINDING_KEYS]);
const READ_RECEIPT_V4_KEYS = new Set([...READ_RECEIPT_V1_KEYS, "identity_check"]);
const READ_PLATFORM_KEYS = new Set([
  "account", "origin", "account_verified", "session_verified", "operator_verified",
  "duplicate_found", "candidate_asset_sha256", "asset_digest_check", "work_match", "evidence"
]);
const READ_PLATFORM_V4_KEYS = new Set([
  ...READ_PLATFORM_KEYS, "target_account_mode", "identity_match_state", "account_claim_key"
]);
const READ_IDENTITY_CHECK_KEYS = new Set([
  "mode", "state", "intent_id", "authorization_text_sha256", "claimed_at"
]);
const READ_EVIDENCE_KEYS = new Set(["path", "sha256", "observed_at"]);
const READ_EVIDENCE_FILE_KEYS = new Set(["schema_version", "platform", "origin", "account", "observed_at", "snapshot"]);
const CREATOR_READ_NEGATIVE_PROOFS = new Set(["EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"]);
const CREATOR_READ_EVIDENCE_KINDS = Object.freeze({
  douyin: "douyin-management-row-evidence.v1",
  wechat_channels: "wechat-channels-cdp-dom-v1",
  kuaishou: "kuaishou-management-row-v1"
});
const MANUAL_CONTINUATION_SCOPE_KEYS = new Set([
  "packageId", "packageDigest", "originalApprovalId", "uncertainSuccessorApprovalId", "douyinAccountId",
  "mechanismAuthorizationSha256", "maxAdditionalUploadAttempts",
  "maxAdditionalSubmitAttempts", "stopOnAnyUncertain"
]);
const MANUAL_CONTINUATION_BUDGET_KEYS = new Set(PLATFORMS);
const PUBLISH_TARGET_V1_KEYS = new Set([
  "schema_version", "target_id", "sequence", "state", "package_id",
  "manifest_path", "manifest_digest", "video_sha256", "source_run_id",
  "supersedes_target_id", "recorded_at", "reason_code"
]);
const PUBLISH_TARGET_STATES = new Set(["READY", "RETIRED", "TERMINAL"]);
const PUBLISH_TARGET_REASON_CODE = /^[A-Z][A-Z0-9_]{2,127}$/u;

export class PlatformBridgeError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = "PlatformBridgeError";
    this.code = code;
    this.status = status;
  }
}

// Round 6 (CR-PUBLISH-AG02 item 1): a one-sentence Chinese message for every code
// whose thrown message had none (chat C's list of 113, generated from build 31).
export const PUBLISH_CODE_MESSAGES_ZH = Object.freeze({
  ADAPTER_STEP_HOOK_FAILED: "发布状态未能在这一步之前记下；该步操作未执行（或已停在原页面，不会自动重试）。",
  // R12A A12-1 (proposal for the owner): a tab in the publishing Chrome does not answer.
  PUBLISH_BROWSER_TAB_UNRESPONSIVE: "发布浏览器有标签页无响应，请点一下各个标签页或关闭不用的标签页后再试。在此之前不会上传到任何平台。",
  CDP_CONNECT_TIMEOUT: "发布浏览器有标签页无响应，连接超时；请点一下各个标签页或关闭不用的标签页后再试。未开始页面操作。",
  ACCOUNT_CHECK_EXPLICIT_HUMAN_INSTRUCTION_REQUIRED: "核对指定账号需要用户明确说明要用哪个账号；未执行平台操作。",
  ACCOUNT_CHECK_RESULT_INVALID: "账号核对结果无效，无法确认登录的账号；未执行平台操作。",
  ACCOUNT_EVIDENCE_MISMATCH: "页面上的账号与要求的账号不一致；未执行平台操作。",
  ACCOUNT_NOT_VERIFIED: "没有确认当前登录的是要求的账号；未执行平台操作。",
  ACCOUNT_PLACEHOLDER_BLOCKED: "账号是占位值，不能用于发布；请填写真实账号。",
  ACCOUNT_RESERVED_SENTINEL_BLOCKED: "账号使用了保留值，不能用于发布；请填写真实账号。",
  ADAPTER_RESULT_INVALID: "平台适配器返回的结果格式无效；按未确认处理，只做只读核验。",
  ADAPTER_RESULT_UNSAFE: "平台适配器返回的结果含不安全内容，已丢弃；按未确认处理。",
  AIGC_DISCLOSURE_REQUIRED: "这条作品需要声明是否使用了AI生成内容；请先补充声明。",
  APPROVAL_PATH_OUTSIDE_APPROVED: "文件路径不在已确认的范围内；未执行平台操作。",
  ASSET_DIGEST_CHECK_INVALID: "素材摘要校验无效，无法确认素材未被改动；未执行平台操作。",
  CONTINUATION_BINDING_PATH: "续接记录的路径无效；不能继续原任务。",
  CONTINUATION_DECISION_INVALID: "续接决定无效；不能继续原任务。",
  CONTINUATION_DEPTH_INVALID: "续接次数超出允许范围；不能继续原任务。",
  CREATOR_READ_ACCOUNT_EVIDENCE_BINDING_MISMATCH: "后台读取到的账号证据与任务不一致；结果按未确认处理。",
  CREATOR_READ_DUPLICATE_PROOF_REQUIRED: "后台读取缺少查重证据；结果按未确认处理。",
  CREATOR_READ_DUPLICATE_ROW_COUNT_REQUIRED: "后台读取缺少查重行数；结果按未确认处理。",
  CREATOR_READ_EVIDENCE_KIND_MISMATCH: "后台读取的证据类型不符；结果按未确认处理。",
  CREATOR_READ_EXPECTED_ACCOUNT_REQUIRED: "后台读取需要指定预期账号；结果按未确认处理。",
  CREATOR_READ_IDENTITY_SKIP_MISMATCH: "后台读取的账号核对方式与任务不一致；结果按未确认处理。",
  CREATOR_READ_IDENTITY_SKIP_PROOF_REQUIRED: "后台读取缺少跳过账号核对的依据；结果按未确认处理。",
  CREATOR_READ_LIST_SCOPE_PROOF_REQUIRED: "后台读取缺少列表范围证据；结果按未确认处理。",
  CREATOR_READ_MATCH_EVIDENCE_REQUIRED: "后台读取缺少作品匹配证据；结果按未确认处理。",
  CREATOR_READ_NEGATIVE_PROOF_REQUIRED: "后台读取缺少“没有这条作品”的证据；结果按未确认处理。",
  CREATOR_READ_NEGATIVE_ROW_COUNT_REQUIRED: "后台读取缺少列表行数，不能证明没有这条作品；结果按未确认处理。",
  CREATOR_READ_NEGATIVE_STABILITY_PROOF_REQUIRED: "后台列表读取不稳定，不能证明没有这条作品；结果按未确认处理。",
  CREATOR_READ_NEGATIVE_TRUNCATION_PROOF_REQUIRED: "后台列表可能不完整，不能证明没有这条作品；结果按未确认处理。",
  CREATOR_READ_PROOF_CONFLICT: "后台读取的证据互相矛盾；结果按未确认处理。",
  CREATOR_READ_SNAPSHOT_SUMMARY_MISMATCH: "后台读取的快照与摘要不一致；结果按未确认处理。",
  CREATOR_READ_VERIFICATION_BOOLEAN_REQUIRED: "后台读取缺少核验结论；结果按未确认处理。",
  DIRECT_PUBLISH_COMPOSE_BINDING_INVALID: "原发布页面的绑定记录无效；不能在该页面继续。",
  DIRECT_PUBLISH_COPY_FORMAT_INVALID: "文案文件格式无效；请修正文案后再发布。",
  DIRECT_PUBLISH_LOCAL_REVISION_UNPROVEN: "本地修订的视频无法证明与原视频对应；未执行平台操作。",
  DUPLICATE_BLOCKED: "这条作品已经发布或提交过，为避免重复不再发布；只做只读核验。",
  DUPLICATE_JSON_KEY: "配置或清单里有重复的字段；请修正后再试。",
  FRAME_SIZE: "数据帧大小超出限制；未执行平台操作。",
  FRESH_PUBLISH_TARGET_BINDING_MISMATCH: "发布目标与已登记的作品不一致；未执行平台操作。",
  FRESH_PUBLISH_TARGET_REQUIRED: "缺少已登记的发布目标；未执行平台操作。",
  FRESH_PUBLISH_TARGET_SELECTION_DRIFT: "发布目标在选择后发生了变化；未执行平台操作。",
  GATE_CONFIG: "发布检查配置无效；未执行平台操作。",
  GATE_DIGEST_MISMATCH: "发布检查的校验值不一致；未执行平台操作。",
  GOVERNANCE_YAML_DUPLICATE_KEY: "规则配置里有重复的字段；请修正后再试。",
  HOST_RECEIPT_INVALID: "主机回执无效；结果按未确认处理。",
  HUMAN_INSTRUCTION_AMBIGUOUS: "用户的发布指令不明确；请先向用户确认。",
  HUMAN_INSTRUCTION_DENIES_PUBLISH: "用户的消息表示不要发布；未执行平台操作。",
  HUMAN_INSTRUCTION_META_ONLY: "用户的消息只是在讨论发布规则，不是发布请求；未执行平台操作。",
  HUMAN_INSTRUCTION_NONCOMMITTAL: "用户还没有决定要发布；未执行平台操作。",
  HUMAN_INTENT_CAPTURED_AT_DRIFT: "用户消息的时间与记录不一致；未执行平台操作。",
  IDENTITY_CHECK_RESULT_INVALID: "账号核对结果无效；未执行平台操作。",
  IMAGE_WITNESS_DRIFT: "封面图片在核对后发生了变化；未执行平台操作。",
  IMAGE_WITNESS_PRECONDITION: "封面图片核对的前提条件不满足；未执行平台操作。",
  INVALID_BOUND_JSON: "记录文件的内容无效；未执行平台操作。",
  INVALID_CONTRACT: "数据字段与约定不一致；未执行平台操作。",
  INVALID_DIGEST: "校验值格式无效；未执行平台操作。",
  INVALID_FILE: "文件无效或无法读取；请检查文件后再试。",
  INVALID_ID: "标识格式无效；请检查后再试。",
  INVALID_JSON: "JSON 内容无效；请修正后再试。",
  INVALID_PUBLISH_INTENT: "发布意图无效；未执行平台操作。",
  INVALID_REPLACE_TARGET: "替换目标无效；未执行平台操作。",
  INVALID_REQUEST: "请求参数无效；请按要求修正后再试。",
  INVALID_TEXT: "文本内容无效；请修正后再试。",
  INVALID_TIME: "时间格式无效；请修正后再试。",
  INVALID_UTF8: "文件不是有效的 UTF-8 文本；请修正后再试。",
  INVALID_WORK_MATCH: "作品匹配信息无效；未执行平台操作。",
  JOB_PATH_INVALID: "任务路径无效；未执行平台操作。",
  LEDGER_MANAGEMENT_EVIDENCE_INVALID: "发布台账里的后台证据无效；结果按未确认处理。",
  LEDGER_SCHEMA_MISMATCH: "发布台账的版本不匹配；未执行平台操作。",
  LOCAL_EDIT_DIRECT_AUTHORITY_LOCK_ACQUISITION_UNCERTAIN: "本地剪辑授权的锁是否取得不确定；未继续执行。",
  LOCAL_EDIT_DIRECT_AUTHORITY_LOCK_RELEASE_UNCERTAIN: "本地剪辑授权的锁是否释放不确定；未继续执行。",
  LOCAL_EDIT_DIRECT_AUTHORITY_POST_MUTATION_UNCERTAIN: "本地剪辑授权写入后的状态不确定；未继续执行。",
  LOCAL_EDIT_DIRECT_AUTHORITY_SYSTEM_ERROR: "本地剪辑授权出现系统错误；未继续执行。",
  LOCAL_EDIT_DIRECT_EXECUTOR_ABORTED_DURING_PORT: "本地剪辑执行在交接时被中止；未继续执行。",
  LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_COMMIT_FAILED: "本地剪辑执行的授权提交失败；未继续执行。",
  LOCAL_EDIT_DIRECT_EXECUTOR_PORT_TIMEOUT: "本地剪辑执行的交接超时；未继续执行。",
  LOCAL_EDIT_EXECUTOR_ABORTED_DURING_PORT: "本地剪辑执行在交接时被中止；未继续执行。",
  LOCAL_EDIT_EXECUTOR_AUTHORITY_COMMIT_INVALID: "本地剪辑执行的授权提交无效；未继续执行。",
  LOCAL_EDIT_EXECUTOR_PORT_TIMEOUT: "本地剪辑执行的交接超时；未继续执行。",
  LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_LEASE_CLEANUP_FAILED: "本地剪辑授权包的租约清理失败；未继续执行。",
  LOCAL_EDIT_READY_COMMITTED_CLEANUP_TERMINAL: "本地剪辑就绪记录已提交但清理失败；未继续执行。",
  LOCAL_EDIT_READY_LOCK_FENCE_UNCERTAIN_TERMINAL: "本地剪辑就绪记录的锁状态不确定；未继续执行。",
  LOCAL_EDIT_READY_MUTATION_UNCERTAIN_TERMINAL: "本地剪辑就绪记录的写入状态不确定；未继续执行。",
  LOCAL_EDIT_READY_VERIFIER_PROTOCOL_INVALID: "本地剪辑就绪校验器的协议无效；未继续执行。",
  MANAGEMENT_EVIDENCE_INVALID: "后台管理页的证据无效；结果按未确认处理。",
  MANUAL_CONTINUATION_CANONICAL_COMMAND_REQUIRED: "旧的手动续接方式已停用；请通过发布确认卡继续。",
  MANUAL_CONTINUATION_CONTEXT_INVALID: "手动续接的上下文无效；请通过发布确认卡继续。",
  MANUAL_DIAGNOSTIC_INVALID: "手动诊断记录无效；结果按未确认处理。",
  MISSING_ASSET: "缺少需要的素材文件；请补齐后再发布。",
  MISSING_PATH: "缺少需要的文件路径；请补齐后再试。",
  PUBLISH_TARGET_BINDING_MUTATION: "发布目标的绑定被改动；未执行平台操作。",
  PUBLISH_TARGET_PATH_INVALID: "发布目标的路径无效；未执行平台操作。",
  PUBLISH_TARGET_REASON_INVALID: "发布目标的原因字段无效；未执行平台操作。",
  PUBLISH_TARGET_SCHEMA_INVALID: "发布目标记录的格式无效；未执行平台操作。",
  PUBLISH_TARGET_SELF_SUPERSEDES: "发布目标不能替代它自己；未执行平台操作。",
  PUBLISH_TARGET_SEQUENCE_INVALID: "发布目标的顺序无效；未执行平台操作。",
  PUBLISH_TARGET_STATE_INVALID: "发布目标的状态无效；未执行平台操作。",
  PUBLISH_TARGET_STATE_REOPENED: "已结束的发布目标不能重新打开；未执行平台操作。",
  PUBLISH_TARGET_SUPERSEDES_INVALID: "发布目标的替代关系无效；未执行平台操作。",
  PUBLISH_TARGET_TIME_INVALID: "发布目标的时间无效；未执行平台操作。",
  READ_EVIDENCE_MISSING: "缺少读取证据；结果按未确认处理。",
  RECEIPT_CONFLICT: "回执与已有记录冲突；保留原记录，结果按未确认处理。",
  RECOVERY_READ_DECISION_MISMATCH: "恢复时的读取结论与记录不一致；只做只读核验。",
  RECOVERY_RECEIPT_INVALID: "恢复回执无效；只做只读核验。",
  RECOVERY_RECEIPT_TIME: "恢复回执的时间无效；只做只读核验。",
  RETRY_BINDING_PATH: "重试记录的路径无效；不会自动重试。",
  RETRY_DEPTH_INVALID: "重试次数超出允许范围；不会自动重试。",
  SEALED_COPY_INVALID: "封存的文案无效；请重新准备发布清单。",
  SEALED_SOURCE_DRIFT: "封存后素材发生了变化；请重新生成发布确认卡。",
  SEALED_STAGE_UNSAFE: "封存目录不安全；未执行平台操作。",
  SESSION_OR_OPERATOR_NOT_VERIFIED: "没有确认登录状态或运营权限；未执行平台操作。",
  SHARED_COPY_VALUE: "多个平台共用了同一份不允许共用的文案；请分别准备。",
  SUBMIT_ALREADY_ATTEMPTED: "这个平台已经点过一次发布，不会再次点击；只做只读核验。",
  UPLOAD_ALREADY_ATTEMPTED: "这个平台已经上传过一次视频，不会再次上传；请在原页面继续或只读核验。",
  ZERO_ACTION_RESUME_CANONICAL_COMMAND_REQUIRED: "旧的零操作续接方式已停用；请通过发布确认卡继续。",
});

const HAS_CJK = /[\u4e00-\u9fff]/u;
/** The Chinese message for a code: the thrown message if it has one, else the catalog, else a safe generic one. */
export function chineseMessageFor(code, message) {
  if (typeof message === "string" && HAS_CJK.test(message)) return message;
  return PUBLISH_CODE_MESSAGES_ZH[code] ?? "发布操作未完成；原始错误详情未显示给用户。";
}

/**
 * CR-PUBLISH-AG02 item 2: what the model reads for a failure is "CODE：中文说明", so
 * the code survives a Host that renders only the message. The error keeps `code`.
 */
export function codedError(error) {
  if (!error || typeof error !== "object" || typeof error.code !== "string" || !/^[A-Z][A-Z0-9_]{2,80}$/u.test(error.code)) return error;
  const text = chineseMessageFor(error.code, error.message);
  if (typeof error.message === "string" && error.message.startsWith(`${error.code}：`)) return error;
  try { error.message = `${error.code}：${text}`; } catch { /* frozen error: leave it */ }
  return error;
}

export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function exactKeys(value, expected, label) {
  if (!isRecord(value) || Object.keys(value).length !== expected.size || Object.keys(value).some((key) => !expected.has(key))) {
    throw new PlatformBridgeError("INVALID_CONTRACT", `${label}字段与契约不一致`);
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

export function canonicalDigest(value) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export function bytesDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function humanPublishIntentRootCallId(humanMessageId, turn, normalizedAuthorizationText) {
  if (typeof humanMessageId !== "string" || !humanMessageId ||
      !Number.isSafeInteger(turn) || turn < 0 ||
      typeof normalizedAuthorizationText !== "string" || !normalizedAuthorizationText) {
    throw new PlatformBridgeError("PUBLISH_HUMAN_INTENT_INVALID", "发布human intent绑定字段无效", 409);
  }
  const textSha256 = bytesDigest(Buffer.from(normalizedAuthorizationText, "utf8"));
  return `human-intent-v1:${bytesDigest(Buffer.from(JSON.stringify([
    "baishang-platform-publish-human-intent.v1",
    humanMessageId,
    turn,
    textSha256
  ]), "utf8"))}`;
}

export function humanAccountCheckIntentId(humanMessageId, turn, normalizedAuthorizationText) {
  if (typeof humanMessageId !== "string" || !humanMessageId ||
      !Number.isSafeInteger(turn) || turn < 0 ||
      typeof normalizedAuthorizationText !== "string" || !normalizedAuthorizationText) {
    throw new PlatformBridgeError("ACCOUNT_CHECK_HUMAN_INTENT_INVALID", "账号核检human intent绑定字段无效", 409);
  }
  const textSha256 = bytesDigest(Buffer.from(normalizedAuthorizationText, "utf8"));
  return `human-account-check-intent-v1:${bytesDigest(Buffer.from(JSON.stringify([
    "baishang-platform-account-check-human-intent.v1",
    humanMessageId,
    turn,
    textSha256
  ]), "utf8"))}`;
}

export async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export function parseJsonNoDuplicates(text, label) {
  let index = 0;
  const fail = (message) => { throw new PlatformBridgeError("INVALID_JSON", `${label}${message}`); };
  const whitespace = () => { while (index < text.length && /\s/.test(text[index])) index += 1; };
  const stringToken = () => {
    if (text[index] !== '"') fail("不是有效 JSON 字符串");
    const start = index++;
    while (index < text.length) {
      const char = text[index++];
      if (char === '"') {
        try { return JSON.parse(text.slice(start, index)); } catch { fail("包含无效字符串转义"); }
      }
      if (char === "\\") {
        if (index >= text.length) fail("字符串转义不完整");
        if (text[index] === "u") index += 5;
        else index += 1;
      } else if (char.charCodeAt(0) < 0x20) fail("字符串含控制字符");
    }
    fail("字符串未结束");
  };
  const value = () => {
    whitespace();
    const char = text[index];
    if (char === "{") {
      index += 1;
      whitespace();
      const keys = new Set();
      if (text[index] === "}") { index += 1; return; }
      while (index < text.length) {
        whitespace();
        const key = stringToken();
        if (keys.has(key)) throw new PlatformBridgeError("DUPLICATE_JSON_KEY", `${label}包含重复字段 ${key}`);
        keys.add(key);
        whitespace();
        if (text[index++] !== ":") fail("对象缺少冒号");
        value();
        whitespace();
        if (text[index] === "}") { index += 1; return; }
        if (text[index++] !== ",") fail("对象缺少逗号");
      }
      fail("对象未结束");
    }
    if (char === "[") {
      index += 1;
      whitespace();
      if (text[index] === "]") { index += 1; return; }
      while (index < text.length) {
        value();
        whitespace();
        if (text[index] === "]") { index += 1; return; }
        if (text[index++] !== ",") fail("数组缺少逗号");
      }
      fail("数组未结束");
    }
    if (char === '"') { stringToken(); return; }
    const scalar = text.slice(index).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/)?.[0];
    if (!scalar) fail("包含无效值");
    index += scalar.length;
  };
  value();
  whitespace();
  if (index !== text.length) fail("包含额外内容");
  try { return JSON.parse(text); } catch { fail("不是有效 JSON"); }
}

function assertText(value, label, max = 2000) {
  if (typeof value !== "string" || !value.trim() || value.length > max || CONTROL.test(value) || SENSITIVE.test(value)) {
    throw new PlatformBridgeError("INVALID_TEXT", `${label}无效或包含敏感值`);
  }
  return value.trim();
}

export function normalizeHumanCommandText(value) {
  return typeof value === "string"
    ? value.normalize("NFKC").replace(/\r\n?/gu, "\n").trim()
    : "";
}

function assertCopyText(value, label, max = 5000) {
  if (typeof value !== "string") throw new PlatformBridgeError("INVALID_TEXT", `${label}无效或包含敏感值`);
  const normalized = value.trim();
  const forbiddenControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
  if (!normalized || value.length > max || forbiddenControl.test(normalized) || SENSITIVE.test(normalized)) {
    throw new PlatformBridgeError("INVALID_TEXT", `${label}无效或包含敏感值`);
  }
  return normalized;
}

function assertId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new PlatformBridgeError("INVALID_ID", `${label}无效`);
}

function assertHex(value, label) {
  if (typeof value !== "string" || !HEX64.test(value)) throw new PlatformBridgeError("INVALID_DIGEST", `${label}必须为 SHA-256`);
}

function assertIsoTime(value, label) {
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new PlatformBridgeError("INVALID_TIME", `${label}必须是带时区的 ISO 时间`);
  }
  return Date.parse(value);
}

/**
 * Validate one full append-only publish-target fact. Sequence and immutable
 * lineage checks are intentionally performed by the index reader, which has
 * the preceding records available. This contract grants no platform authority.
 */
export function validatePublishTargetRecord(value, label = "publish_target") {
  exactKeys(value, PUBLISH_TARGET_V1_KEYS, label);
  if (value.schema_version !== "publish-target.v1") {
    throw new PlatformBridgeError("PUBLISH_TARGET_SCHEMA_INVALID", `${label}.schema_version必须是publish-target.v1`, 409);
  }
  assertId(value.target_id, `${label}.target_id`);
  if (!Number.isSafeInteger(value.sequence) || value.sequence < 1) {
    throw new PlatformBridgeError("PUBLISH_TARGET_SEQUENCE_INVALID", `${label}.sequence必须是正安全整数`, 409);
  }
  if (!PUBLISH_TARGET_STATES.has(value.state)) {
    throw new PlatformBridgeError("PUBLISH_TARGET_STATE_INVALID", `${label}.state无效`, 409);
  }
  assertId(value.package_id, `${label}.package_id`);
  if (typeof value.manifest_path !== "string" || !value.manifest_path ||
      isAbsolute(value.manifest_path) || CONTROL.test(value.manifest_path) ||
      /(?:^|\/)\.\.(?:\/|$)/u.test(value.manifest_path)) {
    throw new PlatformBridgeError("PUBLISH_TARGET_PATH_INVALID", `${label}.manifest_path必须是工作区内的安全相对路径`, 409);
  }
  assertHex(value.manifest_digest, `${label}.manifest_digest`);
  assertHex(value.video_sha256, `${label}.video_sha256`);
  assertId(value.source_run_id, `${label}.source_run_id`);
  if (value.supersedes_target_id !== null) {
    assertId(value.supersedes_target_id, `${label}.supersedes_target_id`);
    if (value.supersedes_target_id === value.target_id) {
      throw new PlatformBridgeError("PUBLISH_TARGET_SELF_SUPERSEDES", `${label}不得取代自身`, 409);
    }
  }
  assertIsoTime(value.recorded_at, `${label}.recorded_at`);
  if (typeof value.reason_code !== "string" || !PUBLISH_TARGET_REASON_CODE.test(value.reason_code)) {
    throw new PlatformBridgeError("PUBLISH_TARGET_REASON_INVALID", `${label}.reason_code必须是安全大写标识符`, 409);
  }
  return value;
}

function assertPlatformSet(value, label) {
  const actual = Array.isArray(value) ? value : Object.keys(isRecord(value) ? value : {});
  if (actual.length !== PLATFORMS.length || actual.some((name, index) => name !== PLATFORMS[index])) {
    throw new PlatformBridgeError("INVALID_PLATFORM_SET", `${label}必须按固定顺序包含抖音、视频号和快手`);
  }
}

function inside(parent, child) {
  const part = relative(parent, child);
  return part === "" || (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part));
}

export function relativePosix(parent, child) {
  return relative(parent, child).split(sep).join("/");
}

export async function secureWorkspace(root) {
  if (typeof root !== "string" || !isAbsolute(root)) throw new PlatformBridgeError("WORKSPACE_ROOT", "workspaceRoot必须是绝对路径", 500);
  const configured = await lstat(root).catch(() => null);
  if (!configured || !configured.isDirectory() || configured.isSymbolicLink()) throw new PlatformBridgeError("WORKSPACE_ROOT", "workspaceRoot必须是非链接目录", 500);
  const actual = await realpath(root);
  const info = await lstat(actual);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new PlatformBridgeError("WORKSPACE_ROOT", "workspaceRoot不是安全目录", 500);
  return actual;
}

export async function secureExistingPath(root, raw, label, allowedRoot = root) {
  if (typeof raw !== "string" || !raw || isAbsolute(raw) || CONTROL.test(raw)) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}必须是工作区相对路径`);
  const candidate = resolve(root, raw);
  if (!inside(allowedRoot, candidate)) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}超出允许目录`);
  const direct = await lstat(candidate).catch((error) => {
    if (error?.code === "ENOENT") throw new PlatformBridgeError("MISSING_PATH", `${label}不存在`);
    throw error;
  });
  if (direct.isSymbolicLink()) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}不得是符号链接`);
  const actual = await realpath(candidate);
  if (!inside(allowedRoot, actual)) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}解析后超出允许目录`);
  return { actual, info: direct };
}

async function secureAsset(workspace, baseDir, asset, label) {
  exactKeys(asset, ASSET_KEYS, label);
  assertHex(asset.sha256, `${label}.sha256`);
  if (typeof asset.path !== "string" || !asset.path || isAbsolute(asset.path) || CONTROL.test(asset.path)) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}.path必须是相对路径`);
  const candidate = resolve(baseDir, asset.path);
  if (!inside(workspace, candidate)) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}.path超出工作区`);
  const direct = await lstat(candidate).catch((error) => {
    if (error?.code === "ENOENT") throw new PlatformBridgeError("MISSING_ASSET", `${label}.path不存在`);
    throw error;
  });
  if (!direct.isFile() || direct.isSymbolicLink()) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}.path必须是非链接常规文件`);
  const actual = await realpath(candidate);
  if (!inside(workspace, actual)) throw new PlatformBridgeError("UNTRUSTED_PATH", `${label}.path解析后超出工作区`);
  if (await fileDigest(actual) !== asset.sha256) throw new PlatformBridgeError("DIGEST_MISMATCH", `${label}.sha256与文件不一致`, 409);
  return actual;
}

async function validateCopy(workspace, baseDir, copy, label) {
  if (!isRecord(copy)) throw new PlatformBridgeError("INVALID_CONTRACT", `${label}必须是对象`);
  const keys = Object.keys(copy);
  // The representation is intentionally not part of the comparison key.  An
  // inline value and a file containing the same text are still the same copy
  // and must not bypass the per-platform de-duplication gate.
  if (keys.length === 1 && keys[0] === "inline") return assertCopyText(copy.inline, `${label}.inline`, 5000);
  if (keys.length === 2 && keys.includes("path") && keys.includes("sha256")) {
    const actual = await secureAsset(workspace, baseDir, copy, label);
    const bytes = await readFile(actual);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return assertCopyText(text, label, 5000);
  }
  throw new PlatformBridgeError("INVALID_CONTRACT", `${label}只允许 inline 或 path+sha256`);
}

async function boundJsonAsset(workspace, baseDir, asset, label) {
  const actual = await secureAsset(workspace, baseDir, asset, label);
  const bytes = await readFile(actual);
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new PlatformBridgeError("INVALID_BOUND_JSON", `${label}不是 UTF-8 JSON`, 409); }
  const value = parseJsonNoDuplicates(text, label);
  if (!isRecord(value)) throw new PlatformBridgeError("INVALID_BOUND_JSON", `${label} JSON根必须是对象`, 409);
  return value;
}

function collectVerdicts(value, result = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectVerdicts(item, result);
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === "verdict" && typeof item === "string" && item.trim()) result.add(item.trim());
      else collectVerdicts(item, result);
    }
  }
  return result;
}

function validateWaiverBindings(record, manifest, machine, { version, rejectionSourceVideoSha = null }) {
  const expected = version === "v2" ? WAIVER_V2_BINDING_KEYS : WAIVER_V3_BINDING_KEYS;
  exactKeys(record.bindings, expected, "waiver_record.bindings");
  for (const key of expected) assertHex(record.bindings[key], `waiver_record.bindings.${key}`);
  if (record.bindings.machine_qc_report_sha256 !== machine.report.sha256 ||
      record.bindings.machine_rejection_sha256 !== machine.rejection.sha256) {
    throw new PlatformBridgeError("WAIVER_BINDING_DRIFT", "waiver未精确绑定机器QC报告和不可变拒绝记录", 409);
  }
  if (version === "v3" && (record.bindings.final_video_sha256 !== manifest.video.sha256 || record.bindings.source_video_sha256 !== rejectionSourceVideoSha)) {
    throw new PlatformBridgeError("WAIVER_VIDEO_DRIFT", "waiver v3未分别精确绑定拒绝记录的源视频与manifest最终视频", 409);
  }
}

function validateWaiverCommon(record, manifest, wrapper, machine, options) {
  assertText(record.task_id, "waiver_record.task_id", 200);
  if (!(manifest.package_id === record.task_id || manifest.package_id.startsWith(`${record.task_id}-`))) throw new PlatformBridgeError("WAIVER_TASK_BINDING", "waiver task_id未绑定package_id", 409);
  assertIsoTime(record.recorded_at, "waiver_record.recorded_at");
  assertText(record.user_statement_verbatim, "waiver_record.user_statement_verbatim", 20_000);
  if (record.decision !== "ACCEPT_KNOWN_DEFECTS" || record.scope !== wrapper.scope || record.publish_authorized !== wrapper.publish_authorized ||
      record.paid_regeneration_authorized !== false || record.do_not_generalize !== true) {
    throw new PlatformBridgeError("WAIVER_CONTRACT", "waiver决策、作用域、发布权或非泛化约束与manifest不一致", 409);
  }
  assertHex(record.supersedes, "waiver_record.supersedes");
  validateWaiverBindings(record, manifest, machine, options);
}

async function validateBoundWaiver(workspace, baseDir, manifest, machine, wrapper) {
  const rejection = await boundJsonAsset(workspace, baseDir, machine.rejection, "manifest.content_gate.machine_content_qc.rejection");
  const rejectionCodes = [...collectVerdicts(rejection)].sort();
  if (rejectionCodes.length === 0) throw new PlatformBridgeError("REJECTION_NO_VERDICTS", "机器拒绝记录中没有可绑定的verdict", 409);
  const record = await boundJsonAsset(workspace, baseDir, wrapper.record, "manifest.content_gate.human_waiver.record");
  if (record.schema_version === "human-content-qc-waiver.v2") {
    exactKeys(record, WAIVER_V2_KEYS, "waiver_record");
    // v2 is an existing local-packaging record.  Its raw_video binding may
    // intentionally name the pre-repair source; it can never authorize a
    // publish exception and is still blocked below.
    validateWaiverCommon(record, manifest, wrapper, machine, { version: "v2" });
    if (record.scope !== "LOCAL_PACKAGING_ONLY" || record.publish_authorized !== false) throw new PlatformBridgeError("WAIVER_V2_SCOPE_UNSUPPORTED", "waiver v2仅允许LOCAL_PACKAGING_ONLY，不得授权发布例外", 409);
    if (!isRecord(record.machine_findings_acknowledged)) throw new PlatformBridgeError("WAIVER_FINDINGS_TYPE", "waiver v2 machine_findings_acknowledged必须是对象", 409);
    const acknowledged = [...collectVerdicts(record.machine_findings_acknowledged)].sort();
    if (JSON.stringify(acknowledged) !== JSON.stringify(rejectionCodes)) throw new PlatformBridgeError("WAIVER_FINDING", "waiver v2未逐项绑定拒绝记录verdict", 409);
    exactKeys(record.orthogonal_state, WAIVER_ORTHOGONAL_KEYS, "waiver_record.orthogonal_state");
    if (record.orthogonal_state.machine_content_qc !== "BLOCKED" || record.orthogonal_state.human_waiver !== "VALID" ||
        record.orthogonal_state.effective_local_gate !== "PACKAGING_ALLOWED_WITH_WAIVER" || record.orthogonal_state.publish_authorized !== false ||
        record.max_final_package_state !== "PACKAGED_WITH_WAIVER / PUBLISH_BLOCKED" || record.forbidden !== "禁止写 QC_PASSED") {
      throw new PlatformBridgeError("WAIVER_V2_STATE", "waiver v2不符合仅本地包装的正交状态", 409);
    }
    return { schema: record.schema_version, findingCodes: rejectionCodes };
  }
  if (record.schema_version === "human-content-qc-waiver.v3") {
    exactKeys(record, WAIVER_V3_KEYS, "waiver_record");
    // A v3 publish exception must bind the exact final package video, not an
    // earlier source artifact.
    if (typeof rejection.video_sha256 !== "string" || !HEX64.test(rejection.video_sha256)) throw new PlatformBridgeError("REJECTION_VIDEO_SHA", "waiver v3要求拒绝记录绑定源视频video_sha256", 409);
    validateWaiverCommon(record, manifest, wrapper, machine, { version: "v3", rejectionSourceVideoSha: rejection.video_sha256 });
    if (!Array.isArray(record.finding_codes) || record.finding_codes.length === 0 || record.finding_codes.some((code) => typeof code !== "string" || !code.trim()) || new Set(record.finding_codes).size !== record.finding_codes.length || JSON.stringify(record.finding_codes) !== JSON.stringify([...record.finding_codes].sort())) {
      throw new PlatformBridgeError("WAIVER_CODES_TYPE", "waiver v3 finding_codes必须是非空、无重复的字符串数组", 409);
    }
    if (JSON.stringify([...record.finding_codes].sort()) !== JSON.stringify(rejectionCodes)) throw new PlatformBridgeError("WAIVER_CODES_DRIFT", "waiver v3 finding_codes必须精确等于拒绝记录verdict集合", 409);
    if (record.accepts_all_findings_in_bound_rejection !== true || record.renamed_or_downgraded !== false) throw new PlatformBridgeError("WAIVER_ACCEPTANCE", "waiver v3必须接受全部绑定缺陷且不得改名或降级", 409);
    const expectedMax = record.scope === "PUBLISH_WITH_KNOWN_DEFECTS"
      ? "PACKAGED_WITH_WAIVER / PUBLISH_APPROVAL_REQUIRED"
      : "PACKAGED_WITH_WAIVER / PUBLISH_BLOCKED";
    if (![["LOCAL_PACKAGING_ONLY", false], ["PUBLISH_WITH_KNOWN_DEFECTS", true]].some(([scope, allowed]) => record.scope === scope && record.publish_authorized === allowed) || record.max_final_package_state !== expectedMax) {
      throw new PlatformBridgeError("WAIVER_V3_STATE", "waiver v3 scope、publish_authorized与max_final_package_state不一致", 409);
    }
    return { schema: record.schema_version, findingCodes: rejectionCodes };
  }
  throw new PlatformBridgeError("WAIVER_SCHEMA", "waiver只允许human-content-qc-waiver.v2或v3", 409);
}

export async function readJsonFile(workspace, raw, label, allowedRoot = workspace) {
  const file = await secureExistingPath(workspace, raw, label, allowedRoot);
  if (!file.info.isFile()) throw new PlatformBridgeError("INVALID_FILE", `${label}必须是常规文件`);
  const bytes = await readFile(file.actual);
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new PlatformBridgeError("INVALID_UTF8", `${label}不是 UTF-8`); }
  return { ...file, bytes, value: parseJsonNoDuplicates(text, label) };
}

export async function validateManifest(workspace, manifest, manifestPath) {
  if (!isRecord(manifest) || manifest.schema_version !== "tri-platform-package.v2") throw new PlatformBridgeError("LEGACY_CONTENT_GATE_UNBOUND", "只接受权威tri-platform-package.v2；旧qc-only包禁止发布", 409);
  exactKeys(manifest, MANIFEST_KEYS, "manifest");
  assertId(manifest.package_id, "manifest.package_id");
  const baseDir = dirname(manifestPath);
  await secureAsset(workspace, baseDir, manifest.video, "manifest.video");
  exactKeys(manifest.packaging_qc, QC_KEYS, "manifest.packaging_qc");
  if (manifest.packaging_qc.status !== "PASS") throw new PlatformBridgeError("PACKAGING_QC_NOT_PASSED", "manifest.packaging_qc.status必须是PASS", 409);
  await secureAsset(workspace, baseDir, manifest.packaging_qc.report, "manifest.packaging_qc.report");
  exactKeys(manifest.content_gate, CONTENT_GATE_KEYS, "manifest.content_gate");
  const machine = manifest.content_gate.machine_content_qc;
  exactKeys(machine, MACHINE_CONTENT_KEYS, "manifest.content_gate.machine_content_qc");
  if (!["PASS", "BLOCKED"].includes(machine.status)) throw new PlatformBridgeError("MACHINE_STATUS", "machine_content_qc.status无效", 409);
  await secureAsset(workspace, baseDir, machine.report, "manifest.content_gate.machine_content_qc.report");
  if (machine.status === "PASS") {
    if (machine.rejection !== null) throw new PlatformBridgeError("MACHINE_REJECTION_CONFLICT", "机器内容QC通过时rejection必须为null", 409);
  } else {
    if (!isRecord(machine.rejection)) throw new PlatformBridgeError("MACHINE_REJECTION_MISSING", "机器内容QC阻断时必须绑定不可变拒绝记录", 409);
    await secureAsset(workspace, baseDir, machine.rejection, "manifest.content_gate.machine_content_qc.rejection");
  }
  const waiver = manifest.content_gate.human_waiver;
  exactKeys(waiver, HUMAN_WAIVER_KEYS, "manifest.content_gate.human_waiver");
  if (!["VALID", "NONE"].includes(waiver.status) || !["LOCAL_PACKAGING_ONLY", "PUBLISH_WITH_KNOWN_DEFECTS", "NONE"].includes(waiver.scope) || typeof waiver.publish_authorized !== "boolean") throw new PlatformBridgeError("WAIVER_CONTRACT", "human_waiver字段无效", 409);
  if (waiver.status === "VALID") {
    if (!isRecord(waiver.record)) throw new PlatformBridgeError("WAIVER_RECORD_MISSING", "有效waiver必须绑定文件", 409);
    await secureAsset(workspace, baseDir, waiver.record, "manifest.content_gate.human_waiver.record");
  } else if (waiver.record !== null || waiver.scope !== "NONE" || waiver.publish_authorized !== false) {
    throw new PlatformBridgeError("WAIVER_CONTRACT", "无waiver时必须使用NONE/null/false", 409);
  }
  if (machine.status === "PASS") {
    if (waiver.status !== "NONE" || manifest.content_gate.effective_local_state !== "QC_PASSED" || manifest.content_gate.publish_state !== "READY") throw new PlatformBridgeError("CONTENT_GATE_DRIFT", "机器内容QC通过时必须是无waiver的QC_PASSED/READY", 409);
  } else if (waiver.status !== "VALID") {
    throw new PlatformBridgeError("CONTENT_NOT_READY_FOR_PUBLISH", "机器内容QC阻断时必须绑定有效waiver", 409);
  } else if ((await validateBoundWaiver(workspace, baseDir, manifest, machine, waiver)).schema === "human-content-qc-waiver.v2") {
    throw new PlatformBridgeError("CONTENT_WAIVER_NOT_AUTHORIZED_FOR_PUBLISH", "LOCAL_PACKAGING_ONLY/publish_authorized=false只允许本地包装，禁止进入账号预检或发布", 409);
  } else if (waiver.scope === "LOCAL_PACKAGING_ONLY" && waiver.publish_authorized === false) {
    throw new PlatformBridgeError("CONTENT_WAIVER_NOT_AUTHORIZED_FOR_PUBLISH", "LOCAL_PACKAGING_ONLY/publish_authorized=false只允许本地包装，禁止进入账号预检或发布", 409);
  } else if (!(waiver.scope === "PUBLISH_WITH_KNOWN_DEFECTS" && waiver.publish_authorized === true && manifest.content_gate.effective_local_state === "PACKAGED_WITH_WAIVER" && manifest.content_gate.publish_state === "EXCEPTION_APPROVAL_REQUIRED")) {
    throw new PlatformBridgeError("CONTENT_NOT_READY_FOR_PUBLISH", "机器内容QC阻断时缺少发布级明确缺陷豁免", 409);
  }
  if (!isRecord(manifest.platforms) || Object.keys(manifest.platforms).join(",") !== PLATFORMS.join(",")) throw new PlatformBridgeError("INVALID_PLATFORM_SET", "manifest.platforms必须按固定顺序包含三个平台");
  const copyValues = new Set();
  for (const platform of PLATFORMS) {
    const value = manifest.platforms[platform];
    exactKeys(value, PLATFORM_KEYS, `manifest.platforms.${platform}`);
    assertText(value.account, `manifest.platforms.${platform}.account`, 200);
    if (value.account === CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM) {
      throw new PlatformBridgeError("ACCOUNT_RESERVED_SENTINEL_BLOCKED", `${platform}.account不得使用Host内部当前会话claim保留值`, 409);
    }
    if (/^(?:UNKNOWN|UNVERIFIED|PENDING|TBD|待核验|未核验|须[^，。]*核验)$/i.test(value.account.trim())) throw new PlatformBridgeError("ACCOUNT_PLACEHOLDER_BLOCKED", `${platform}.account仍是未核验占位值`, 409);
    const copyValue = await validateCopy(workspace, baseDir, value.copy, `manifest.platforms.${platform}.copy`);
    if (copyValues.has(copyValue)) throw new PlatformBridgeError("SHARED_COPY_VALUE", `${platform}不得复用其他平台文案`);
    copyValues.add(copyValue);
    exactKeys(value.covers, COVERS_KEYS, `manifest.platforms.${platform}.covers`);
    await secureAsset(workspace, baseDir, value.covers.portrait_3_4, `manifest.platforms.${platform}.covers.portrait_3_4`);
    await secureAsset(workspace, baseDir, value.covers.landscape_4_3, `manifest.platforms.${platform}.covers.landscape_4_3`);
    if (!['NEW', 'REPLACE'].includes(value.publish_intent)) throw new PlatformBridgeError("INVALID_PUBLISH_INTENT", `${platform}.publish_intent无效`);
    if (value.publish_intent === "NEW" && value.replace_target !== "") throw new PlatformBridgeError("INVALID_REPLACE_TARGET", `${platform}新发不得填写replace_target`);
    if (value.publish_intent === "REPLACE") assertText(value.replace_target, `${platform}.replace_target`, 300);
    if (value.schedule !== "IMMEDIATE") assertIsoTime(value.schedule, `${platform}.schedule`);
    if (value.aigc_disclosure !== "PLATFORM_UI_REQUIRED") {
      throw new PlatformBridgeError("AIGC_DISCLOSURE_REQUIRED", `${platform}.aigc_disclosure必须显式绑定PLATFORM_UI_REQUIRED`, 409);
    }
    exactKeys(value.work_match, WORK_MATCH_KEYS, `manifest.platforms.${platform}.work_match`);
    if (!['title_contains', 'description_contains'].includes(value.work_match.mode)) throw new PlatformBridgeError("INVALID_WORK_MATCH", `${platform}.work_match.mode无效`);
    assertText(value.work_match.text, `${platform}.work_match.text`, 300);
  }
  return canonicalDigest(manifest);
}

export async function validateGateApprovalContentException(workspace, manifest, manifestPath, gateApproval) {
  if (!isRecord(gateApproval)) throw new PlatformBridgeError("INVALID_GATE_APPROVAL", "权威gate approval必须是对象", 409);
  const exception = gateApproval.content_exception_authorization;
  const machine = manifest.content_gate.machine_content_qc;
  if (machine.status === "PASS") {
    if (exception !== null && exception !== "NONE") throw new PlatformBridgeError("CONTENT_EXCEPTION_UNEXPECTED", "机器内容QC通过时不得附加缺陷例外", 409);
    return null;
  }
  const wrapper = manifest.content_gate.human_waiver;
  const baseDir = dirname(manifestPath);
  const waiver = await validateBoundWaiver(workspace, baseDir, manifest, machine, wrapper);
  if (waiver.schema !== "human-content-qc-waiver.v3" || wrapper.scope !== "PUBLISH_WITH_KNOWN_DEFECTS" || wrapper.publish_authorized !== true) {
    throw new PlatformBridgeError("CONTENT_EXCEPTION_NOT_APPLICABLE", "只有发布级waiver v3才能绑定内容缺陷例外", 409);
  }
  const fields = new Set([
    "allow_publish_with_known_defects", "package_digest", "waiver_sha256",
    "rejection_sha256", "accepted_finding_codes", "authorization_text"
  ]);
  exactKeys(exception, fields, "gate_approval.content_exception_authorization");
  const manifestDigest = canonicalDigest(manifest);
  if (exception.allow_publish_with_known_defects !== true || exception.package_digest !== manifestDigest ||
      exception.waiver_sha256 !== wrapper.record.sha256 || exception.rejection_sha256 !== machine.rejection.sha256) {
    throw new PlatformBridgeError("CONTENT_EXCEPTION_BINDING_DRIFT", "内容缺陷例外未精确绑定当前包、waiver与rejection", 409);
  }
  const codes = exception.accepted_finding_codes;
  if (!Array.isArray(codes) || codes.length === 0 || codes.some((code) => typeof code !== "string" || !code.trim()) || new Set(codes).size !== codes.length || JSON.stringify(codes) !== JSON.stringify([...codes].sort()) ||
      JSON.stringify([...codes].sort()) !== JSON.stringify(waiver.findingCodes)) {
    throw new PlatformBridgeError("CONTENT_EXCEPTION_CODES", "accepted_finding_codes必须非空且精确等于绑定拒绝记录的verdict集合", 409);
  }
  const text = assertText(exception.authorization_text, "gate_approval.content_exception_authorization.authorization_text", 20_000);
  const markers = [manifestDigest, ...waiver.findingCodes, "接受已知缺陷", "发布", "SINGLE_USE", "不自动重试"];
  if (markers.some((marker) => !text.includes(marker))) throw new PlatformBridgeError("CONTENT_EXCEPTION_TEXT", "缺陷例外授权原文未逐项绑定package、全部verdict、SINGLE_USE与不自动重试", 409);
  return {
    allow_publish_with_known_defects: true,
    accepted_finding_codes: [...waiver.findingCodes],
    waiver_sha256: wrapper.record.sha256,
    rejection_sha256: machine.rejection.sha256
  };
}

export function validateRetryBinding(binding, label = "retry_binding") {
  exactKeys(binding, RETRY_BINDING_KEYS, label);
  assertId(binding.retry_grant_id, `${label}.retry_grant_id`);
  assertId(binding.prior_approval_id, `${label}.prior_approval_id`);
  assertText(binding.recovery_receipt_path, `${label}.recovery_receipt_path`, 1000);
  if (isAbsolute(binding.recovery_receipt_path) || CONTROL.test(binding.recovery_receipt_path) ||
      !/^publish-records\//u.test(binding.recovery_receipt_path) ||
      /(?:^|\/)\.\.(?:\/|$)/u.test(binding.recovery_receipt_path)) {
    throw new PlatformBridgeError("RETRY_BINDING_PATH", `${label}.recovery_receipt_path必须是publish-records/内的安全工作区相对路径`, 409);
  }
  assertHex(binding.recovery_receipt_sha256, `${label}.recovery_receipt_sha256`);
  assertHex(binding.recovery_evidence_digest, `${label}.recovery_evidence_digest`);
  if (binding.recovery_depth !== 1) throw new PlatformBridgeError("RETRY_DEPTH_INVALID", `${label}.recovery_depth必须严格等于1`, 409);
  return binding;
}

export function validateContinuationBinding(binding, label = "continuation_binding") {
  exactKeys(binding, CONTINUATION_BINDING_KEYS, label);
  assertId(binding.manual_continuation_grant_id, `${label}.manual_continuation_grant_id`);
  assertId(binding.uncertain_successor_approval_id, `${label}.uncertain_successor_approval_id`);
  assertId(binding.manual_reconciliation_read_id, `${label}.manual_reconciliation_read_id`);
  assertText(binding.manual_reconciliation_receipt_path, `${label}.manual_reconciliation_receipt_path`, 1000);
  if (isAbsolute(binding.manual_reconciliation_receipt_path) || CONTROL.test(binding.manual_reconciliation_receipt_path) ||
      !/^publish-records\//u.test(binding.manual_reconciliation_receipt_path) ||
      /(?:^|\/)\.\.(?:\/|$)/u.test(binding.manual_reconciliation_receipt_path)) {
    throw new PlatformBridgeError("CONTINUATION_BINDING_PATH", `${label}.manual_reconciliation_receipt_path必须是publish-records/内的安全工作区相对路径`, 409);
  }
  assertHex(binding.manual_reconciliation_receipt_sha256, `${label}.manual_reconciliation_receipt_sha256`);
  assertHex(binding.manual_reconciliation_evidence_digest, `${label}.manual_reconciliation_evidence_digest`);
  if (binding.manual_reconciliation_decision !== "NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME") {
    throw new PlatformBridgeError("CONTINUATION_DECISION_INVALID", `${label}.manual_reconciliation_decision必须是受限的观察时点阴性结论`, 409);
  }
  if (binding.continuation_depth !== 1) {
    throw new PlatformBridgeError("CONTINUATION_DEPTH_INVALID", `${label}.continuation_depth必须严格等于1`, 409);
  }
  return binding;
}

export function validateManualContinuationScope(scope) {
  if (scope === undefined || scope === null) return null;
  try {
    exactKeys(scope, MANUAL_CONTINUATION_SCOPE_KEYS, "manualContinuationScope");
    assertId(scope.packageId, "manualContinuationScope.packageId");
    assertHex(scope.packageDigest, "manualContinuationScope.packageDigest");
    assertId(scope.originalApprovalId, "manualContinuationScope.originalApprovalId");
    assertId(scope.uncertainSuccessorApprovalId, "manualContinuationScope.uncertainSuccessorApprovalId");
    assertId(scope.douyinAccountId, "manualContinuationScope.douyinAccountId");
    assertHex(scope.mechanismAuthorizationSha256, "manualContinuationScope.mechanismAuthorizationSha256");
    if (scope.mechanismAuthorizationSha256 !== MANUAL_CONTINUATION_MECHANISM_AUTHORIZATION_SHA256) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_INVALID", "manualContinuationScope未绑定本次用户机制授权原话", 409);
    }
    for (const [label, budget] of [
      ["maxAdditionalUploadAttempts", scope.maxAdditionalUploadAttempts],
      ["maxAdditionalSubmitAttempts", scope.maxAdditionalSubmitAttempts]
    ]) {
      exactKeys(budget, MANUAL_CONTINUATION_BUDGET_KEYS, `manualContinuationScope.${label}`);
      if (PLATFORMS.some((platform) => budget[platform] !== 1)) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_INVALID", `manualContinuationScope.${label}三平台预算必须全部严格等于1`, 409);
      }
    }
    if (scope.stopOnAnyUncertain !== true) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_INVALID", "manualContinuationScope.stopOnAnyUncertain必须严格为true", 409);
    }
    return Object.freeze({
      ...scope,
      maxAdditionalUploadAttempts: Object.freeze({ ...scope.maxAdditionalUploadAttempts }),
      maxAdditionalSubmitAttempts: Object.freeze({ ...scope.maxAdditionalSubmitAttempts })
    });
  } catch (error) {
    if (error instanceof PlatformBridgeError && error.code === "MANUAL_CONTINUATION_SCOPE_INVALID") throw error;
    throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_INVALID", "manualContinuationScope字段、类型或绑定无效", 409);
  }
}

export function validateJob(job) {
  const version = job?.schema_version;
  const retry = ["baishang-platform-publish-job.v2", "baishang-platform-publish-job.v3"].includes(version);
  const manual = version === "baishang-platform-publish-job.v3";
  exactKeys(job, manual ? JOB_V3_KEYS : retry ? JOB_V2_KEYS : JOB_V1_KEYS, "job");
  if (!["baishang-platform-publish-job.v1", "baishang-platform-publish-job.v2", "baishang-platform-publish-job.v3"].includes(version) || job.operation !== "TRI_PLATFORM_PUBLISH") throw new PlatformBridgeError("INVALID_JOB", "job schema或operation无效");
  if (retry) validateRetryBinding(job.retry_binding, "job.retry_binding");
  if (manual) validateContinuationBinding(job.continuation_binding, "job.continuation_binding");
  assertId(job.job_id, "job.job_id");
  assertId(job.package_id, "job.package_id");
  assertText(job.manifest_path, "job.manifest_path", 1000);
  assertHex(job.manifest_digest, "job.manifest_digest");
  exactKeys(job.creator_read_receipt, ASSET_KEYS, "job.creator_read_receipt");
  assertHex(job.creator_read_receipt.sha256, "job.creator_read_receipt.sha256");
  exactKeys(job.gate_approval, ASSET_KEYS, "job.gate_approval");
  assertHex(job.gate_approval.sha256, "job.gate_approval.sha256");
  exactKeys(job.evidence_bindings, ASSET_KEYS, "job.evidence_bindings");
  assertHex(job.evidence_bindings.sha256, "job.evidence_bindings.sha256");
  assertHex(job.platform_policy_sha256, "job.platform_policy_sha256");
  assertHex(job.governance_sha256, "job.governance_sha256");
  assertText(job.output_dir, "job.output_dir", 1000);
  assertPlatformSet(job.platforms, "job.platforms");
  exactKeys(job.execution_policy, POLICY_KEYS, "job.execution_policy");
  const expected = {
    prepare_may_upload: false,
    max_uploads_per_platform: 1,
    max_submits_per_platform: 1,
    automatic_retry: false,
    cdp_lease: "GLOBAL",
    legacy_scripts_allowed: false
  };
  if (JSON.stringify(job.execution_policy) !== JSON.stringify(expected)) throw new PlatformBridgeError("UNSAFE_EXECUTION_POLICY", "job.execution_policy必须是固定安全策略");
}

export function validateApproval(approval, job, jobPath, manifest, manifestDigest, governanceSha, nowMs) {
  exactKeys(approval, APPROVAL_KEYS, "approval");
  const retry = ["baishang-platform-publish-job.v2", "baishang-platform-publish-job.v3"].includes(job.schema_version);
  const manual = job.schema_version === "baishang-platform-publish-job.v3";
  const expectedApprovalSchema = manual ? "baishang-platform-publish-approval.v3" : retry ? "baishang-platform-publish-approval.v2" : "baishang-platform-publish-approval.v1";
  if (approval.schema_version !== expectedApprovalSchema) throw new PlatformBridgeError("INVALID_APPROVAL", "approval schema必须与job恢复版本精确一致");
  exactKeys(approval.approval_record, manual ? APPROVAL_RECORD_V3_KEYS : retry ? APPROVAL_RECORD_V2_KEYS : APPROVAL_RECORD_V1_KEYS, "approval.approval_record");
  const record = approval.approval_record;
  if (retry) {
    validateRetryBinding(record.retry_binding, "approval.approval_record.retry_binding");
    if (canonicalDigest(record.retry_binding) !== canonicalDigest(job.retry_binding)) {
      throw new PlatformBridgeError("RETRY_BINDING_DRIFT", "approval与job的retry_binding不一致", 409);
    }
  }
  if (manual) {
    validateContinuationBinding(record.continuation_binding, "approval.approval_record.continuation_binding");
    if (canonicalDigest(record.continuation_binding) !== canonicalDigest(job.continuation_binding)) {
      throw new PlatformBridgeError("CONTINUATION_BINDING_DRIFT", "approval与job的continuation_binding不一致", 409);
    }
  }
  assertId(record.approval_id, "approval_record.approval_id");
  assertId(record.job_id, "approval_record.job_id");
  assertText(record.job_path, "approval_record.job_path", 1000);
  assertHex(record.job_digest, "approval_record.job_digest");
  assertId(record.package_id, "approval_record.package_id");
  assertHex(record.package_digest, "approval_record.package_digest");
  assertText(record.output_dir, "approval_record.output_dir", 1000);
  assertHex(record.governance_sha256, "approval_record.governance_sha256");
  exactKeys(record.gate_approval, ASSET_KEYS, "approval_record.gate_approval");
  assertHex(record.gate_approval.sha256, "approval_record.gate_approval.sha256");
  exactKeys(record.evidence_bindings, ASSET_KEYS, "approval_record.evidence_bindings");
  assertHex(record.evidence_bindings.sha256, "approval_record.evidence_bindings.sha256");
  assertHex(record.platform_policy_sha256, "approval_record.platform_policy_sha256");
  if (!isRecord(record.targets) || Object.keys(record.targets).join(",") !== PLATFORMS.join(",")) throw new PlatformBridgeError("INVALID_TARGETS", "approval_record.targets平台集合无效");
  if (record.job_id !== job.job_id || record.job_path !== jobPath || record.job_digest !== canonicalDigest(job)) throw new PlatformBridgeError("APPROVAL_DRIFT", "批准未精确绑定job", 409);
  if (record.package_id !== manifest.package_id || record.package_id !== job.package_id || record.package_digest !== manifestDigest || record.package_digest !== job.manifest_digest) throw new PlatformBridgeError("APPROVAL_DRIFT", "批准未精确绑定manifest", 409);
  if (record.output_dir !== job.output_dir || record.platform_policy_sha256 !== job.platform_policy_sha256 || record.governance_sha256 !== job.governance_sha256 || record.governance_sha256 !== governanceSha) throw new PlatformBridgeError("APPROVAL_DRIFT", "批准的platform-policy、输出目录或治理摘要漂移", 409);
  if (canonicalDigest(record.gate_approval) !== canonicalDigest(job.gate_approval) || canonicalDigest(record.evidence_bindings) !== canonicalDigest(job.evidence_bindings)) throw new PlatformBridgeError("APPROVAL_DRIFT", "批准未绑定权威gate approval或evidence-bindings", 409);
  if (canonicalDigest(record.targets) !== canonicalDigest(manifest.platforms)) throw new PlatformBridgeError("APPROVAL_TARGETS_MISMATCH", "批准targets必须逐字段等于manifest.platforms", 409);
  assertHex(approval.approval_record_digest, "approval.approval_record_digest");
  if (approval.approval_record_digest !== canonicalDigest(record)) throw new PlatformBridgeError("APPROVAL_RECORD_DIGEST_MISMATCH", "approval_record_digest不匹配", 409);
  exactKeys(approval.one_time_authorization, AUTH_KEYS, "approval.one_time_authorization");
  const auth = approval.one_time_authorization;
  if (auth.granted !== true || auth.scope !== "SINGLE_USE" || auth.consumed !== false || auth.source !== "current_session_user_explicit_confirmation") throw new PlatformBridgeError("AUTHORIZATION_NOT_GRANTED", "必须是当前会话未消费的SINGLE_USE批准", 409);
  assertId(auth.authorization_id, "authorization.authorization_id");
  if (typeof auth.nonce !== "string" || !SAFE_NONCE.test(auth.nonce)) throw new PlatformBridgeError("INVALID_NONCE", "authorization.nonce无效");
  const authorizedAt = assertIsoTime(auth.authorized_at, "authorization.authorized_at");
  const expiresAt = assertIsoTime(auth.expires_at, "authorization.expires_at");
  if (authorizedAt > nowMs || expiresAt <= nowMs || expiresAt <= authorizedAt || expiresAt - authorizedAt > 24 * 60 * 60_000) throw new PlatformBridgeError("AUTHORIZATION_EXPIRED", "批准时间窗无效或已过期", 409);
  // Read-only parsing of historical approval records: the stored sentence is
  // data bound by its digest, not a permission check.
  const authorizationText = assertText(auth.authorization_text, "authorization.authorization_text", 20_000);
  // The human sentence is the authority source. Package/account/assets/AIGC,
  // SINGLE_USE and retry limits remain exact structured machine bindings above;
  // the user is not required to recite those implementation details.
  return {
    record,
    auth,
    authorizationText,
    retryBinding: retry ? job.retry_binding : null,
    continuationBinding: manual ? job.continuation_binding : null
  };
}

export async function validateCreatorReadReceipt(workspace, receipt, manifest, manifestDigest, nowMs) {
  const version = receipt?.schema_version;
  const current = version === "baishang-platform-creator-read-receipt.v4";
  const retry = ["baishang-platform-creator-read-receipt.v2", "baishang-platform-creator-read-receipt.v3"].includes(version);
  const manual = version === "baishang-platform-creator-read-receipt.v3";
  exactKeys(receipt, current ? READ_RECEIPT_V4_KEYS : manual ? READ_RECEIPT_V3_KEYS : retry ? READ_RECEIPT_V2_KEYS : READ_RECEIPT_V1_KEYS, "creator_read_receipt");
  if (!["baishang-platform-creator-read-receipt.v1", "baishang-platform-creator-read-receipt.v2", "baishang-platform-creator-read-receipt.v3", "baishang-platform-creator-read-receipt.v4"].includes(version)) throw new PlatformBridgeError("INVALID_READ_RECEIPT", "creator read receipt schema无效");
  if (retry) {
    assertId(receipt.retry_grant_id, "creator_read_receipt.retry_grant_id");
    assertId(receipt.prior_approval_id, "creator_read_receipt.prior_approval_id");
    assertHex(receipt.recovery_evidence_digest, "creator_read_receipt.recovery_evidence_digest");
  }
  if (manual) {
    validateContinuationBinding({
      manual_continuation_grant_id: receipt.manual_continuation_grant_id,
      uncertain_successor_approval_id: receipt.uncertain_successor_approval_id,
      manual_reconciliation_read_id: receipt.manual_reconciliation_read_id,
      manual_reconciliation_receipt_path: receipt.manual_reconciliation_receipt_path,
      manual_reconciliation_receipt_sha256: receipt.manual_reconciliation_receipt_sha256,
      manual_reconciliation_evidence_digest: receipt.manual_reconciliation_evidence_digest,
      manual_reconciliation_decision: receipt.manual_reconciliation_decision,
      continuation_depth: receipt.continuation_depth
    }, "creator_read_receipt.continuation_binding");
  }
  assertId(receipt.read_id, "creator_read_receipt.read_id");
  assertText(receipt.session_call_id, "creator_read_receipt.session_call_id", 300);
  assertText(receipt.session_root_call_id, "creator_read_receipt.session_root_call_id", 300);
  assertHex(receipt.preflight_binding_digest, "creator_read_receipt.preflight_binding_digest");
  if (![CURRENT_SESSION_HUMAN_COMMAND_CHANNEL, OFFLINE_TEST_CHANNEL].includes(receipt.approval_channel)) throw new PlatformBridgeError("READ_APPROVAL_CHANNEL", "creator read receipt当前会话指令通道无效", 409);
  if (receipt.package_id !== manifest.package_id || receipt.manifest_digest !== manifestDigest || receipt.state !== "VERIFIED") throw new PlatformBridgeError("READ_EVIDENCE_DRIFT", "账号查重证据未绑定当前manifest", 409);
  const observedAt = assertIsoTime(receipt.observed_at, "creator_read_receipt.observed_at");
  if (observedAt > nowMs || nowMs - observedAt > MAX_READ_EVIDENCE_AGE_MS) throw new PlatformBridgeError("READ_EVIDENCE_STALE", "账号查重证据超过30分钟", 409);
  if (current) {
    exactKeys(receipt.identity_check, READ_IDENTITY_CHECK_KEYS, "creator_read_receipt.identity_check");
    const identity = receipt.identity_check;
    if (identity.mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT) {
      if (identity.state !== CREATOR_IDENTITY_MATCH_STATES.SKIPPED_BY_POLICY || identity.intent_id !== null ||
          identity.authorization_text_sha256 !== null || identity.claimed_at !== null) {
        throw new PlatformBridgeError("IDENTITY_CHECK_CONTRACT_INVALID", "默认发布必须把账号身份匹配明确记录为SKIPPED_BY_POLICY", 409);
      }
    } else if (identity.mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE) {
      if (identity.state !== "CLAIMED_ONCE" || !/^human-account-check-intent-v1:[0-9a-f]{64}$/u.test(identity.intent_id ?? "")) {
        throw new PlatformBridgeError("IDENTITY_CHECK_CONTRACT_INVALID", "显式账号核检必须绑定已原子消费的human-account-check-intent-v1", 409);
      }
      assertHex(identity.authorization_text_sha256, "creator_read_receipt.identity_check.authorization_text_sha256");
      const claimedAt = assertIsoTime(identity.claimed_at, "creator_read_receipt.identity_check.claimed_at");
      if (claimedAt > observedAt) throw new PlatformBridgeError("IDENTITY_CHECK_CAUSAL_ORDER_INVALID", "账号核检claim必须不晚于creator-read观察", 409);
    } else {
      throw new PlatformBridgeError("IDENTITY_CHECK_CONTRACT_INVALID", "creator-read v4账号核检模式无效", 409);
    }
  }
  if (!isRecord(receipt.platforms) || Object.keys(receipt.platforms).join(",") !== PLATFORMS.join(",")) throw new PlatformBridgeError("INVALID_PLATFORM_SET", "creator read receipt平台集合无效");
  for (const platform of PLATFORMS) {
    const row = receipt.platforms[platform];
    exactKeys(row, current ? READ_PLATFORM_V4_KEYS : READ_PLATFORM_KEYS, `creator_read_receipt.platforms.${platform}`);
    if (row.account !== manifest.platforms[platform].account || row.origin !== PLATFORM_ORIGINS[platform]) throw new PlatformBridgeError("ACCOUNT_EVIDENCE_MISMATCH", `${platform}账号或固定origin不匹配`, 409);
    if (current) {
      const explicit = receipt.identity_check.mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE;
      const expectedTargetMode = explicit ? "EXACT_EXPECTED_ACCOUNT" : "CURRENT_AUTHENTICATED_SESSION";
      const expectedIdentityState = explicit ? CREATOR_IDENTITY_MATCH_STATES.MATCHED : CREATOR_IDENTITY_MATCH_STATES.SKIPPED_BY_POLICY;
      const expectedClaimKey = explicit ? row.account : CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM;
      if (row.target_account_mode !== expectedTargetMode || row.identity_match_state !== expectedIdentityState ||
          row.account_verified !== explicit || row.account_claim_key !== expectedClaimKey) {
        throw new PlatformBridgeError("IDENTITY_CHECK_RESULT_INVALID", `${platform}账号核检结果与v4策略不一致`, 409);
      }
      if (row.session_verified !== true || row.operator_verified !== true) {
        throw new PlatformBridgeError("SESSION_OR_OPERATOR_NOT_VERIFIED", `${platform}登录会话或运营权限未核验`, 409);
      }
    } else if (row.account_verified !== true || row.session_verified !== true || row.operator_verified !== true) {
      throw new PlatformBridgeError("ACCOUNT_NOT_VERIFIED", `${platform}账号、会话或运营权限未核验`, 409);
    }
    if (row.duplicate_found !== false) throw new PlatformBridgeError("DUPLICATE_BLOCKED", `${platform}当天查重不通过`, 409);
    const expectedAssetCheck = manual
      ? "HOST_LEDGER_MANUAL_CONTINUATION_GRANT_BOUND_PRIOR_CLAIM"
      : retry ? "HOST_LEDGER_RETRY_GRANT_BOUND_PRIOR_CLAIM" : "HOST_LEDGER_NO_PRIOR_MATCH";
    if (row.asset_digest_check !== expectedAssetCheck) throw new PlatformBridgeError("ASSET_DIGEST_CHECK_INVALID", `${platform}未通过Host私有账本的精确视频摘要查重`, 409);
    if (row.candidate_asset_sha256 !== manifest.video.sha256 || canonicalDigest(row.work_match) !== canonicalDigest(manifest.platforms[platform].work_match)) throw new PlatformBridgeError("READ_EVIDENCE_DRIFT", `${platform}查重候选与manifest不一致`, 409);
    exactKeys(row.evidence, READ_EVIDENCE_KEYS, `${platform}.evidence`);
    assertHex(row.evidence.sha256, `${platform}.evidence.sha256`);
    const evidenceAt = assertIsoTime(row.evidence.observed_at, `${platform}.evidence.observed_at`);
    if (evidenceAt > nowMs || nowMs - evidenceAt > MAX_READ_EVIDENCE_AGE_MS) throw new PlatformBridgeError("READ_EVIDENCE_STALE", `${platform}证据超过30分钟`, 409);
    const evidence = await readJsonFile(workspace, row.evidence.path, `${platform}.evidence`);
    if (bytesDigest(evidence.bytes) !== row.evidence.sha256) throw new PlatformBridgeError("READ_EVIDENCE_DRIFT", `${platform}证据文件摘要不匹配`, 409);
    exactKeys(evidence.value, READ_EVIDENCE_FILE_KEYS, `${platform}.evidence_file`);
    if (evidence.value.schema_version !== "baishang-platform-read-evidence.v1" || evidence.value.platform !== platform ||
        evidence.value.origin !== row.origin || evidence.value.account !== row.account || evidence.value.observed_at !== row.evidence.observed_at ||
        !isRecord(evidence.value.snapshot)) {
      throw new PlatformBridgeError("READ_EVIDENCE_DRIFT", `${platform}证据JSON未绑定当前平台、origin、账号和observed_at`, 409);
    }
    validateCreatorReadManagementProof({
      accountVerified: row.account_verified,
      ...(current ? { identityMatchState: row.identity_match_state } : {}),
      sessionVerified: row.session_verified,
      operatorVerified: row.operator_verified,
      duplicateFound: row.duplicate_found,
      evidence: evidence.value.snapshot
    }, platform, row.account);
  }
  return manual ? {
    retry_grant_id: receipt.retry_grant_id,
    prior_approval_id: receipt.prior_approval_id,
    recovery_evidence_digest: receipt.recovery_evidence_digest,
    manual_continuation_grant_id: receipt.manual_continuation_grant_id,
    uncertain_successor_approval_id: receipt.uncertain_successor_approval_id,
    manual_reconciliation_read_id: receipt.manual_reconciliation_read_id,
    manual_reconciliation_receipt_path: receipt.manual_reconciliation_receipt_path,
    manual_reconciliation_receipt_sha256: receipt.manual_reconciliation_receipt_sha256,
    manual_reconciliation_evidence_digest: receipt.manual_reconciliation_evidence_digest,
    manual_reconciliation_decision: receipt.manual_reconciliation_decision,
    continuation_depth: receipt.continuation_depth
  } : retry ? {
    retry_grant_id: receipt.retry_grant_id,
    prior_approval_id: receipt.prior_approval_id,
    recovery_evidence_digest: receipt.recovery_evidence_digest
  } : null;
}

export function creatorReadAccountPolicy(receipt) {
  if (!isRecord(receipt) || !isRecord(receipt.platforms)) {
    throw new PlatformBridgeError("INVALID_READ_RECEIPT", "creator read receipt缺少账号策略", 409);
  }
  if (receipt.schema_version === "baishang-platform-creator-read-receipt.v4") {
    const mode = receipt.identity_check?.mode;
    if (![CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT, CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE].includes(mode)) {
      throw new PlatformBridgeError("IDENTITY_CHECK_CONTRACT_INVALID", "creator-read v4账号策略无效", 409);
    }
    const claimAccounts = Object.fromEntries(PLATFORMS.map((platform) => [platform, receipt.platforms[platform]?.account_claim_key]));
    for (const platform of PLATFORMS) {
      const expected = mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE
        ? receipt.platforms[platform]?.account
        : CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM;
      if (claimAccounts[platform] !== expected) {
        throw new PlatformBridgeError("IDENTITY_CHECK_CONTRACT_INVALID", `${platform}账号claim key与creator-read v4策略不一致`, 409);
      }
    }
    return {
      mode,
      identityCheck: receipt.identity_check,
      targetAccountMode: mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE
        ? "EXACT_EXPECTED_ACCOUNT"
        : "CURRENT_AUTHENTICATED_SESSION",
      claimAccounts
    };
  }
  return {
    mode: CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED,
    identityCheck: null,
    targetAccountMode: "EXACT_EXPECTED_ACCOUNT",
    claimAccounts: Object.fromEntries(PLATFORMS.map((platform) => [platform, receipt.platforms[platform]?.account]))
  };
}

function stripYamlComment(line) {
  let single = false;
  let double = false;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (double && escaped) { escaped = false; continue; }
    if (double && char === "\\") { escaped = true; continue; }
    if (!double && char === "'") { single = !single; continue; }
    if (!single && char === '"') { double = !double; continue; }
    if (!single && !double && char === "#" && (index === 0 || /\s/.test(line[index - 1]))) return line.slice(0, index);
  }
  if (single || double) throw new PlatformBridgeError("GOVERNANCE_YAML_INVALID", "governance包含未闭合引号", 409);
  return line;
}

function validYamlScalar(value) {
  if (/^(?:true|false|null|[-+]?\d+(?:\.\d+)?)$/.test(value)) return true;
  if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
    try { JSON.parse(value); return true; } catch { return false; }
  }
  if (/^'(?:[^']|'')*'$/.test(value)) return true;
  return /^[A-Za-z0-9_./-]+$/.test(value);
}

export function parseGovernancePublishing(text) {
  if (typeof text !== "string" || text.includes("\t") || text.includes("\u0000")) throw new PlatformBridgeError("GOVERNANCE_YAML_INVALID", "governance必须是无Tab的UTF-8 YAML子集", 409);
  const parentAtIndent = new Map([[0, []]]);
  const keysByParent = new Map();
  const scalarByPath = new Map();
  for (const [lineIndex, raw] of text.split(/\r?\n/).entries()) {
    const stripped = stripYamlComment(raw).replace(/\s+$/, "");
    if (!stripped.trim()) continue;
    const indent = stripped.length - stripped.trimStart().length;
    if (indent % 2 !== 0 || !parentAtIndent.has(indent)) throw new PlatformBridgeError("GOVERNANCE_YAML_INVALID", `governance第${lineIndex + 1}行缩进无效`, 409);
    const body = stripped.trimStart();
    const parent = parentAtIndent.get(indent);
    for (const key of [...parentAtIndent.keys()]) if (key > indent) parentAtIndent.delete(key);
    if (body.startsWith("- ")) {
      if (!validYamlScalar(body.slice(2).trim())) throw new PlatformBridgeError("GOVERNANCE_YAML_INVALID", `governance第${lineIndex + 1}行列表值无效`, 409);
      continue;
    }
    const match = body.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!match) throw new PlatformBridgeError("GOVERNANCE_YAML_INVALID", `governance第${lineIndex + 1}行不是受支持的映射`, 409);
    const [, key, value] = match;
    const parentKey = parent.join("/");
    const siblings = keysByParent.get(parentKey) ?? new Set();
    if (siblings.has(key)) throw new PlatformBridgeError("GOVERNANCE_YAML_DUPLICATE_KEY", `governance重复字段 ${[...parent, key].join(".")}`, 409);
    siblings.add(key);
    keysByParent.set(parentKey, siblings);
    const path = [...parent, key];
    if (value === "") parentAtIndent.set(indent + 2, path);
    else {
      if (!validYamlScalar(value)) throw new PlatformBridgeError("GOVERNANCE_YAML_INVALID", `governance第${lineIndex + 1}行标量无效`, 409);
      scalarByPath.set(path.join("/"), value);
    }
  }
  const found = {};
  for (const key of ["enabled", "require_explicit_human_approval", "require_one_time_authorization", "allow_unattended_publish"]) {
    const raw = scalarByPath.get(`permissions/publishing/${key}`);
    if (raw === "true") found[key] = true;
    else if (raw === "false") found[key] = false;
  }
  const safe = found.enabled === true && found.require_explicit_human_approval === true && found.require_one_time_authorization === true && found.allow_unattended_publish === false;
  if (!safe) throw new PlatformBridgeError("PUBLISHING_DISABLED", "governance未显式允许受控人工单次发布", 409);
  return found;
}

export function sanitizeAdapterResult(value, label) {
  if (!isRecord(value)) throw new PlatformBridgeError("ADAPTER_RESULT_INVALID", `${label}回包无效`, 409);
  const serialized = JSON.stringify(value);
  if (serialized.length > 20_000 || CONTROL.test(serialized) || SENSITIVE.test(serialized)) throw new PlatformBridgeError("ADAPTER_RESULT_UNSAFE", `${label}回包含敏感或超限内容`, 409);
  return value;
}

function safeManagementRowReference(value) {
  return typeof value === "string" && SAFE_MANAGEMENT_ROW_REF.test(value);
}

function safeCreatorReadMatchCount(evidence, platform) {
  if (platform === "douyin") {
    if (!Array.isArray(evidence.matchingRows)) return 0;
    return evidence.matchingRows.filter((row) =>
      isRecord(row) && (safeManagementRowReference(row.rowKey) || safeManagementRowReference(row.hrefPath))
    ).length;
  }
  if (platform === "wechat_channels") {
    if (!Array.isArray(evidence.duplicate_row_digests)) return 0;
    return evidence.duplicate_row_digests.filter((row) => isRecord(row) && HEX64.test(row.digest ?? "")).length;
  }
  if (platform === "kuaishou") {
    if (!Number.isSafeInteger(evidence.duplicate_match_count) || evidence.duplicate_match_count <= 0 ||
        !Array.isArray(evidence.duplicate_rows)) return 0;
    const safeRows = evidence.duplicate_rows.filter((row) =>
      isRecord(row) && safeManagementRowReference(row.row_key)
    ).length;
    return safeRows === evidence.duplicate_match_count ? safeRows : 0;
  }
  return 0;
}

function hasStrictlyEmptyCreatorReadMatchEvidence(evidence, platform) {
  if (platform === "douyin") return Array.isArray(evidence.matchingRows) && evidence.matchingRows.length === 0;
  if (platform === "wechat_channels") {
    return Array.isArray(evidence.duplicate_row_digests) && evidence.duplicate_row_digests.length === 0;
  }
  if (platform === "kuaishou") {
    return evidence.duplicate_match_count === 0 &&
      Array.isArray(evidence.duplicate_rows) && evidence.duplicate_rows.length === 0;
  }
  return false;
}

function assertCreatorReadSnapshotSummary(result, evidence, platform) {
  const accountMatches = platform === "douyin"
    ? evidence.accountIdentity?.stableIdMatch === true
    : platform === "wechat_channels"
      ? evidence.account_id_matched === true
      : evidence.display_name_matched === true;
  const sessionMatches = platform === "douyin"
    ? evidence.sessionVerified === true && evidence.loginBlocked === false
    : platform === "wechat_channels"
      ? evidence.login_blocked === false
      : evidence.login_marker_present === false;
  const operatorMatches = platform === "douyin"
    ? evidence.operatorVerified === true && evidence.operatorBlocked === false
    : platform === "wechat_channels"
      ? evidence.operator_blocked === false &&
        evidence.publish_entry_visible === true && evidence.publish_entry_candidate_count === 1 &&
        evidence.publish_entry_disabled === false && (
          (evidence.publish_entry_scope === "SAME_ORIGIN_EXACT_CREATE_PATH" &&
            evidence.publish_entry_path === "/platform/post/create") ||
          (evidence.publish_entry_scope === "PLATFORM_EXACT_CREATE_ACTION_SLOT" &&
            evidence.publish_entry_path === null) ||
          (evidence.publish_entry_scope === "PLATFORM_VERIFIED_LIST_TOOLBAR" &&
            evidence.publish_entry_path === null)
        )
      : evidence.operator_surface_matched === true && evidence.operator_blocked === false;
  if ((result.accountVerified === true && !accountMatches) ||
      (result.sessionVerified === true && !sessionMatches) ||
      (result.operatorVerified === true && !operatorMatches)) {
    throw new PlatformBridgeError(
      "CREATOR_READ_SNAPSHOT_SUMMARY_MISMATCH",
      `${platform}.readCreator的账号、会话或权限summary与平台证据snapshot矛盾`,
      409
    );
  }
}

function assertCreatorReadExpectedAccount(result, evidence, platform, expectedAccount) {
  if (typeof expectedAccount !== "string" || expectedAccount.length === 0) {
    throw new PlatformBridgeError("CREATOR_READ_EXPECTED_ACCOUNT_REQUIRED", `${platform}.readCreator缺少Host预期账号绑定`, 409);
  }
  if (result.accountVerified !== true) return;
  const exact = platform === "douyin"
    ? evidence.accountIdentity?.expectedStableId === expectedAccount &&
      evidence.accountIdentity?.observedStableId === expectedAccount
    : platform === "wechat_channels"
      ? evidence.expected_account_id === expectedAccount && evidence.observed_account_id === expectedAccount
      : evidence.expected_display_name === expectedAccount && evidence.observed_display_name === expectedAccount;
  if (!exact) {
    throw new PlatformBridgeError(
      "CREATOR_READ_ACCOUNT_EVIDENCE_BINDING_MISMATCH",
      `${platform}.readCreator的账号证据未精确绑定Host预期账号`,
      409
    );
  }
}

/**
 * Pure Host invariant for one creator-management snapshot. Visible work text
 * is never an authority input: only fixed enums, bounded counters and opaque
 * row references/digests can establish the positive or negative proof.
 */
export function validateCreatorReadManagementProof(result, platform, expectedAccount) {
  const evidence = result?.evidence;
  if (!PLATFORMS.includes(platform) || !isRecord(evidence)) {
    throw new PlatformBridgeError("READ_EVIDENCE_MISSING", `${platform ?? "unknown"}适配器未返回可验证的管理页证据`, 409);
  }
  if (evidence.kind !== CREATOR_READ_EVIDENCE_KINDS[platform]) {
    throw new PlatformBridgeError(
      "CREATOR_READ_EVIDENCE_KIND_MISMATCH",
      `${platform}.readCreator的管理页证据kind与平台不匹配`,
      409
    );
  }
  const identitySkipped = result.identityMatchState === CREATOR_IDENTITY_MATCH_STATES.SKIPPED_BY_POLICY;
  if (identitySkipped && result.accountVerified !== false) {
    throw new PlatformBridgeError("CREATOR_READ_IDENTITY_SKIP_MISMATCH", `${platform}.readCreator跳过账号核检时不得声称accountVerified`, 409);
  }
  if (identitySkipped) {
    const commonSkipProof = evidence.identity_check_mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT &&
      evidence.identity_check_performed === false && evidence.identity_surface_visited === false;
    const platformSkipProof = platform === "douyin"
      ? isRecord(evidence.accountIdentity) &&
        evidence.accountIdentity.expectedStableId === null &&
        evidence.accountIdentity.observedStableId === null &&
        evidence.accountIdentity.stableIdMatch === false
      : platform === "wechat_channels"
        ? evidence.expected_account_id === null &&
          evidence.observed_account_id === null &&
          evidence.account_id_matched === false
        : evidence.expected_display_name === null &&
          evidence.observed_display_name === null &&
          evidence.display_name_matched === false;
    if (!commonSkipProof || !platformSkipProof) {
      throw new PlatformBridgeError(
        "CREATOR_READ_IDENTITY_SKIP_PROOF_REQUIRED",
        `${platform}.readCreator默认跳过账号核检时必须证明零身份页、零身份解析和零账号比较`,
        409
      );
    }
  }
  if (!identitySkipped) assertCreatorReadExpectedAccount(result, evidence, platform, expectedAccount);
  assertCreatorReadSnapshotSummary(result, evidence, platform);
  if (result.duplicateFound === true) {
    if (evidence.management_negative_proof !== null) {
      throw new PlatformBridgeError(
        "CREATOR_READ_PROOF_CONFLICT",
        `${platform}.readCreator的重复命中证明与负向证明互相矛盾`,
        409
      );
    }
    if (evidence.management_duplicate_proof !== "MATCH_LATCHED") {
      throw new PlatformBridgeError(
        "CREATOR_READ_DUPLICATE_PROOF_REQUIRED",
        `${platform}.readCreator的重复命中必须由Host允许的稳定匹配证明绑定`,
        409
      );
    }
    const matchCount = safeCreatorReadMatchCount(evidence, platform);
    if (matchCount < 1) {
      throw new PlatformBridgeError(
        "CREATOR_READ_MATCH_EVIDENCE_REQUIRED",
        `${platform}.readCreator的重复命中缺少非空且安全的行级匹配证据`,
        409
      );
    }
    if (!Number.isSafeInteger(evidence.management_row_count) || evidence.management_row_count < matchCount) {
      throw new PlatformBridgeError(
        "CREATOR_READ_DUPLICATE_ROW_COUNT_REQUIRED",
        `${platform}.readCreator的重复命中必须绑定与匹配证据一致的非零管理列表行数`,
        409
      );
    }
    if (evidence.list_root_verified !== true || evidence.rows_scoped_to_list !== true) {
      throw new PlatformBridgeError(
        "CREATOR_READ_LIST_SCOPE_PROOF_REQUIRED",
        `${platform}.readCreator的重复命中必须来自唯一管理列表根节点内的行级证据`,
        409
      );
    }
    return result;
  }
  if (evidence.management_duplicate_proof !== null || !hasStrictlyEmptyCreatorReadMatchEvidence(evidence, platform)) {
    throw new PlatformBridgeError(
      "CREATOR_READ_PROOF_CONFLICT",
      `${platform}.readCreator的未命中结论与重复匹配证据互相矛盾`,
      409
    );
  }
  if ((result.accountVerified === true || identitySkipped) && result.sessionVerified === true && result.operatorVerified === true) {
    if (!CREATOR_READ_NEGATIVE_PROOFS.has(evidence.management_negative_proof)) {
      throw new PlatformBridgeError(
        "CREATOR_READ_NEGATIVE_PROOF_REQUIRED",
        `${platform}.readCreator只有稳定显式空列表或稳定非目标行才能证明未命中重复`,
        409
      );
    }
    if (!Number.isSafeInteger(evidence.management_proof_samples) || evidence.management_proof_samples < 3 ||
        !Number.isFinite(evidence.management_proof_span_ms) || evidence.management_proof_span_ms < 2_000) {
      throw new PlatformBridgeError(
        "CREATOR_READ_NEGATIVE_STABILITY_PROOF_REQUIRED",
        `${platform}.readCreator的负向证明必须包含至少三次且跨越两秒的稳定观测`,
        409
      );
    }
    if (!Number.isSafeInteger(evidence.management_row_count) || evidence.management_row_count < 0 ||
        (evidence.management_negative_proof === "EXPLICIT_EMPTY_STABLE" && evidence.management_row_count !== 0) ||
        (evidence.management_negative_proof === "NON_TARGET_ROWS_STABLE" && evidence.management_row_count < 1)) {
      throw new PlatformBridgeError(
        "CREATOR_READ_NEGATIVE_ROW_COUNT_REQUIRED",
        `${platform}.readCreator的稳定负向证明与管理列表行数不一致`,
        409
      );
    }
    if (evidence.rows_truncated !== false ||
        !Number.isSafeInteger(evidence.raw_visible_row_count) || evidence.raw_visible_row_count < 0 ||
        evidence.raw_visible_row_count > 100 || evidence.raw_visible_row_count !== evidence.management_row_count) {
      throw new PlatformBridgeError(
        "CREATOR_READ_NEGATIVE_TRUNCATION_PROOF_REQUIRED",
        `${platform}.readCreator的负向证明必须覆盖完整且未截断的管理列表可见行`,
        409
      );
    }
    const scoped = evidence.list_root_verified === true && (
      evidence.management_negative_proof === "EXPLICIT_EMPTY_STABLE"
        ? evidence.empty_scoped_to_list === true
        : evidence.rows_scoped_to_list === true
    );
    if (!scoped) {
      throw new PlatformBridgeError(
        "CREATOR_READ_LIST_SCOPE_PROOF_REQUIRED",
        `${platform}.readCreator的负向证明必须绑定唯一管理列表根节点内的空态或非目标行`,
        409
      );
    }
  }
  return result;
}
