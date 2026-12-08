import { PLATFORMS, PLATFORM_ORIGINS, getPlatformRegistration } from './platform-registry.js';
import { publishTaskRootId } from './publish-task-dialogue-authority.js';
import { wechatRenderSource, wechatRenderCopySource, copyAssetText, readStructuredPublishCopy, assertPublishCopyFields, checkCopyLimits, copyLimitError, effectiveCopyLimits } from './publish-copy.js';
import { readMp4DurationSeconds } from './media-facts.js';
import { verifiedApprovalOf } from './intent-brand.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { guardAdapterWithTaskState, createPublishTaskStateStore, admitTaskAction, DESIGNED_REPAIRS, WECHAT_COVER_PIXELS_UNVERIFIED, readPublishEffectInventory } from './publish-task-state.js';
import { createPublishOperationLifecycle } from "./publish-operation-lifecycle.js";
import { validateLocalSubtitleRevision, validatePngSubtitleRevision } from './local-subtitle-revision.js';
import { randomUUID } from "node:crypto";
import { readResolvedCleanupIntent, hasAuthorityCleanupFact, hasAuthorityRepost, hasAuthorityRepublish } from './deleted-draft-facts.js';
import { reconcileDeletedPublishedWork, isPublishedRepostReceipt, releaseSubmittedPageForRepublish } from './deleted-published-reconciliation.js';
import { assertPublishContinuationScope } from './publish-dialogue.js';
import { inferRealFootageEvidence } from './real-footage-evidence.js';
import { normalizePublicationMode, assertRequestedPublicationModes, assertManifestPublicationModes, publicationModeDigest,
  publicationModeFromChoice, PUBLICATION_CHOICE_SCHEDULES } from './publication-mode.js';
import { constants as fsConstants, readFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { types as utilTypes } from "node:util";
import { sanitizeCoverDomDiagnostics } from './adapters/cover-dom-diagnostics.js';
import { parseApprovedCopy } from './adapters/douyin.js';
import { parseWechatCopy, WECHAT_CONFIRMED_RESUME_STATE_SCHEMA } from './adapters/wechat-channels.js';
import { parseKuaishouCopy, managementTimeMatchesSubmission } from './adapters/kuaishou.js';
import { currentAdapterVersions } from './adapters/adapter-bundle.js';
import { DIRECT_IDENTITY_POLICY_SCHEMA, identityPolicyDigest, makeDirectIdentityPolicy, parseDirectIdentityPolicy,
  persistDirectIdentityPolicy, ensureExplicitIdentityOnce, loadDirectIdentityPolicyForResume } from './direct-identity-policy.js';

import {
  CREATOR_IDENTITY_CHECK_MODES,
  PlatformBridgeError,
  bytesDigest,
  canonicalDigest,
  fileDigest,
  isRecord,
} from "./contracts.js";
import { AdapterOperationError } from "./executor.js";
import {
  COMPOSE_PAGE_BINDING_STATES,
  ComposePageBindingError,
  createComposePageBindingStore,
} from "./compose-page-bindings.js";

export const DIRECT_HUMAN_PUBLISH_TOOL = "platform_publish_direct";
export const DIRECT_HUMAN_RESUME_COMPOSE_TOOL = "platform_publish_resume_compose";
export const DIRECT_HUMAN_PUBLISH_MODE = "DIRECT_HUMAN_IMMEDIATE";
export const DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA = "baishang-direct-human-publish-receipt.v3";
export const DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA = "baishang-direct-human-compose-resume-receipt.v1";
export const PUBLISH_STATUS_READ_RECEIPT_SCHEMA = "baishang-publish-status-read-receipt.v1";
const MAX_SUBMIT_CONTROL_CLICKS_BY_PLATFORM = Object.freeze(Object.fromEntries(
  PLATFORMS.map(platform => [platform, getPlatformRegistration(platform).submitControlClickLimit]),
));
const DIRECT_HUMAN_ADAPTER_SAFETY_CHECKS = Object.freeze([
  "CURRENT_SESSION_AND_OPERATOR",
  "EXPLICIT_ACCOUNT_IDENTITY_ONCE",
  "MANAGEMENT_DUPLICATE",
  "EXISTING_DRAFT",
  "SEALED_SOURCE_AND_COPY_BINDING",
  "SUBMIT_IDEMPOTENCY",
  "FINAL_MANAGEMENT_ROW",
]);
export const DIRECT_HUMAN_PUBLISH_CONTRACT = Object.freeze({
  schema_version: "baishang-direct-human-publish-contract.v1",
  package_version: "0.8.3",
  authority: "CURRENT_DIRECT_HUMAN_DIALOGUE",
  approval_file_required: false,
  job_file_required: false,
  ready_registration_required: false,
  qc_gate_required: false,
  rights_gate_required: false,
  direct_human_relaxation_scope: "READY_REGISTRATION_ONLY",
  account_identity_check_required: false,
  default_account_target: "CURRENT_AUTHENTICATED_SESSION",
  explicit_account_identity_check_required: true,
  explicit_account_identity_max_reads: 1,
  legacy_resume_policy_preserved: true,
  duplicate_check_blocks_execution: true,
  draft_check_blocks_execution: true,
  sealed_source_and_copy_binding_required: true,
  submit_idempotency_required: true,
  final_management_row_required: true,
  adapter_safety_checks_required: DIRECT_HUMAN_ADAPTER_SAFETY_CHECKS,
  requested_platform_subset_allowed: true,
  continue_other_platforms_after_failure: true,
  automatic_external_retry: false,
  max_video_upload_attempts_per_platform: 1,
  // Backward-compatible scalar ceiling. The immutable map is the exact
  // platform split, and every platform still gets one submit transaction.
  max_submit_clicks_per_platform: 2,
  max_submit_transactions_per_platform: 1,
  max_submit_control_clicks_by_platform: MAX_SUBMIT_CONTROL_CLICKS_BY_PLATFORM,
  second_file_selection_forbidden: true,
  public_success_requires_platform_evidence: true,
  dialogue_workflow_version: '0.8.138',
  exact_resume_phrase_required: false,
  second_human_confirmation_required: false,
  same_turn_publish_authority_allows_bound_resume: true,
  natural_douyin_resume_preview_policy: 'VISIBLE_PREVIEW_DEFAULT',
});

const DEFAULT_ACCOUNTS = Object.freeze(Object.fromEntries(
  PLATFORMS.map(platform => [platform, platform === 'kuaishou' ? '当前会话' : 'current_session']),
));
const CONTROL = /[\u0000-\u001f\u007f]/u;
const HEX64 = /^[0-9a-f]{64}$/u;
const SAFE_OPERATION_CODE = /^[A-Z][A-Z0-9_]{2,127}$/u;
// Error codes are operational metadata, not an escape hatch for arbitrary
// adapter strings. Keep an exact release-bound vocabulary so a hostile or
// malformed adapter cannot smuggle paths, account state, copy, or tokens into
// the returned/persisted receipt through an otherwise syntactically valid code.
const SAFE_OPERATION_CODES = new Set(`
PUBLISH_INTENT_CONTENT_CHANGED PUBLISH_COPY_LIMIT_EXCEEDED PUBLISH_CANCELLED_IN_CHAT
PUBLISH_PLAN_AUTHORITY_INVALID PUBLISH_PLAN_OWNER_INVALID PLATFORM_PUBLISH_CANCELLED
PUBLICATION_MODE_INVALID PUBLICATION_MODE_MISMATCH PUBLICATION_MODE_READBACK_UNVERIFIED
BLOCKED_SCHEDULE_UNSUPPORTED BLOCKED_VISIBILITY_UNSUPPORTED
DELETED_DRAFT_ORIGINAL_PAGE_PRESENT
DELETED_DRAFT_FACT_PRECEDES_ORIGINAL_PAGE DIRECT_PUBLISH_TASK_SOURCE_UNBOUND
ACTION_PAGE_BINDING_NOT_FOUND ACTION_PAGE_BINDING_DRIFT
DELETED_PUBLISHED_FACT_REQUIRED DELETED_PUBLISHED_PUBLISH_AUTHORITY_REQUIRED DELETED_PUBLISHED_INPUT_INVALID
DELETED_PUBLISHED_WORK_MATCH_INVALID DELETED_PUBLISHED_PRIOR_BINDING_MISMATCH DELETED_PUBLISHED_CLOCK_INVALID
DELETED_PUBLISHED_OBSERVATION_STALE DELETED_PUBLISHED_ABSENCE_UNVERIFIED DELETED_PUBLISHED_PROOF_NOT_PERSISTED
DELETED_PUBLISHED_TERMINAL_UNVERIFIED
DIRECT_IDENTITY_AUTHORITY_INVALID DIRECT_IDENTITY_TARGET_UNBOUND DIRECT_IDENTITY_STORAGE_UNSAFE
DIRECT_IDENTITY_ALREADY_CONSUMED DIRECT_IDENTITY_POLICY_INVALID DIRECT_IDENTITY_PRIOR_CHECK_UNPROVEN
DIRECT_IDENTITY_CAPABILITY_UNAVAILABLE DIRECT_IDENTITY_RESULT_INVALID DIRECT_IDENTITY_NOT_VERIFIED DIRECT_IDENTITY_POLICY_DRIFT
CDP_CONNECT_FAILED CDP_CONNECT_TIMEOUT CDP_CONTEXT_AMBIGUOUS CDP_DISCONNECTED CDP_FILE_BINDING_AMBIGUOUS
CDP_FILE_BINDING_DETACHED CDP_FILE_BINDING_READ_FAILED CDP_FILE_INPUT_AMBIGUOUS CDP_FILE_INPUT_DETACHED
CDP_FILE_INPUT_INVALID CDP_FILE_INPUT_NOT_EMPTY CDP_FILE_INPUT_NOT_FOUND CDP_FILE_INPUT_PREPARE_FAILED
CDP_FILE_INPUT_RESOLUTION_FAILED CDP_FILE_INPUT_SET_UNCONFIRMED CDP_NAVIGATION_ORIGIN_DRIFT
CDP_NAVIGATION_TIMEOUT CDP_NAVIGATION_DISCONNECTED CDP_NAVIGATION_FAILED CDP_NAVIGATION_ROUTE_DRIFT
CDP_FILE_INPUT_BINDING_MISMATCH CDP_FILE_INPUT_POST_GUARD_UNCONFIRMED CDP_FILE_INPUT_BINDING_DRIFT
CDP_ORIGIN_BLOCKED CDP_URL_BLOCKED CDP_URL_INVALID
WECHAT_CREATE_SNAPSHOT_FAILED
WECHAT_CONTROL_CLICK_UNCERTAIN
WECHAT_DEFAULT_CONTEXT_EVALUATION_FAILED
DIRECT_PUBLISH_ADAPTER_UNAVAILABLE DIRECT_PUBLISH_ASSET_MISSING DIRECT_PUBLISH_AUTHORITY_INVALID
DIRECT_PUBLISH_COPY_EMPTY DIRECT_PUBLISH_COPY_FORMAT_INVALID DIRECT_PUBLISH_DISCLOSURE_INVALID DIRECT_PUBLISH_INPUT_INVALID
DIRECT_PUBLISH_MANIFEST_INVALID DIRECT_PUBLISH_MANIFEST_MISSING DIRECT_PUBLISH_MANIFEST_PATH_INVALID
DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED DIRECT_PUBLISH_OPERATION_FAILED DIRECT_PUBLISH_PLATFORM_ADAPTER_UNAVAILABLE
DIRECT_PUBLISH_PLATFORM_SCOPE_MISMATCH DIRECT_PUBLISH_PLATFORM_SET_INVALID DIRECT_PUBLISH_STAGING_DRIFT
DIRECT_PUBLISH_STAGING_UNSAFE DIRECT_PUBLISH_COMPOSE_BINDING_INVALID DIRECT_PUBLISH_COMPOSE_LIFECYCLE_INCOMPLETE
DIRECT_PUBLISH_RESUME_ADAPTER_UNAVAILABLE DIRECT_PUBLISH_RESUME_AUTHORITY_INVALID DIRECT_PUBLISH_RESUME_BINDING_INVALID
DIRECT_PUBLISH_RESUME_SOURCE_DRIFT DIRECT_PUBLISH_RESUME_STATE_INVALID DIRECT_PUBLISH_RESUME_SUBMIT_ALREADY_CLAIMED
DOUYIN_ACCOUNT_CHECK_EXPLICIT_INTENT_REQUIRED DOUYIN_ACCOUNT_CLAIM_POLICY_MISMATCH DOUYIN_ACCOUNT_CONTRACT
DOUYIN_ACCOUNT_NOT_VERIFIED DOUYIN_AIGC_DISCLOSURE_REQUIRED DOUYIN_AI_DECLARATION_DRIFT
DOUYIN_APPROVED_COPY_INVISIBLE_CHAR DOUYIN_COMPOSE_COPY_DRIFT DOUYIN_COMPOSE_COVER_DRIFT
DOUYIN_COMPOSE_COVER_PREVIEW_DRIFT DOUYIN_COMPOSE_STATE_LOST DOUYIN_COMPOSE_VIDEO_BINDING_DRIFT
DOUYIN_COMPOSE_VIDEO_BINDING_UNVERIFIED DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED
DOUYIN_COPY_BINDING_DRIFT DOUYIN_COVER_BINDING_DRIFT DOUYIN_DUPLICATE_BLOCKED
DOUYIN_IDENTITY_CHECK_MODE_INVALID DOUYIN_INSPECTION_ORIGIN_DRIFT DOUYIN_INVALID_INPUT
DOUYIN_MANAGEMENT_BINDING_INVALID DOUYIN_MANAGEMENT_LIST_READ_UNCERTAIN DOUYIN_MULTIPLE_COMPOSE_PAGES
DOUYIN_ORIGIN_MISMATCH DOUYIN_PACKAGING_GUARD DOUYIN_PREVIEW_MEDIA_TIMEOUT
PUBLISH_TASK_ALREADY_SUBMITTED PUBLISH_TASK_READ_ONLY PUBLISH_TASK_ACTION_REFUSED PUBLISH_TASK_STATE_UNAUTHORIZED
PUBLISH_TASK_STATE_MISSING PUBLISH_TASK_STATE_UNREADABLE PUBLISH_TASK_STATE_TRANSITION_REFUSED PUBLISH_TASK_ATTEMPTS_EXHAUSTED
PUBLISH_TASK_STATE_STORE_UNSAFE PUBLISH_TASK_STATE_CONFLICT PUBLISH_TASK_ACTION_INVALID PUBLISH_TASK_STATE_KEY_INVALID PUBLISH_TASK_NEEDS_SUPPORT PUBLISH_TASK_REPAIR_USED
ADAPTER_STEP_HOOK_FAILED
DOUYIN_PLAN_ASSETS_INVALID DOUYIN_PLAN_MISSING DOUYIN_PREPARED_UPLOAD_MISMATCH DOUYIN_READ_BINDING_INVALID
DOUYIN_RECOVERY_BINDING_INVALID DOUYIN_RECOVERY_FENCE_BLOCKED
DOUYIN_COLLISION_CLEANUP_BINDING_INVALID DOUYIN_COLLISION_CLEANUP_NOT_EMPTY DOUYIN_COLLISION_CLEANUP_PROOF_MISSING
DOUYIN_RESUME_AI_DECLARATION_DRIFT DOUYIN_RESUME_ALREADY_ACTIVE DOUYIN_RESUME_BINDING_INVALID
DOUYIN_RESUME_CAPABILITY_MISSING DOUYIN_RESUME_COPY_DRIFT DOUYIN_RESUME_COVER_DRIFT
DOUYIN_RESUME_COVER_PREVIEW_DRIFT DOUYIN_RESUME_CREATOR_RECHECK_UNVERIFIED
DOUYIN_RESUME_DRAFT_BINDING_DRIFT DOUYIN_RESUME_NOT_APPLIED DOUYIN_RESUME_PAGE_INVENTORY_UNVERIFIED
DOUYIN_RESUME_STATE_DRIFT DOUYIN_RESUME_STATE_INVALID DOUYIN_RESUME_TARGET_DRIFT
DOUYIN_RESUME_TARGET_INVALID DOUYIN_RESUME_VIDEO_BINDING_DRIFT
DOUYIN_SEALED_ASSETS_MISSING DOUYIN_SEALED_ASSET_DRIFT DOUYIN_SEALED_ASSET_INVALID
DOUYIN_SUBMIT_BINDING_INVALID DOUYIN_SUBMIT_CONTROL_AMBIGUOUS DOUYIN_SUBMIT_CONTROL_DRIFT
DOUYIN_SUBMIT_CONTROL_UNRESOLVABLE DOUYIN_SUBMIT_CREATOR_RECHECK_FAILED
DOUYIN_SUBMIT_CREATOR_RECHECK_UNVERIFIED DOUYIN_SUBMIT_DUPLICATE_RECHECK_BLOCKED
DOUYIN_SUBMIT_INSPECTION_CAPABILITY_MISSING DOUYIN_SUBMIT_INSPECTION_CLOSE_FAILED
DOUYIN_SUBMIT_INSPECTION_PAGE_INVALID DOUYIN_SUBMIT_REPLAY_BLOCKED DOUYIN_SUBMIT_RESULT_UNCERTAIN
DOUYIN_UNSUPPORTED_PUBLISH_PLAN DOUYIN_UPLOAD_BINDING_INVALID DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN
DOUYIN_UPLOAD_NOT_APPLIED DOUYIN_UPLOAD_PAGE_AMBIGUOUS DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN
DOUYIN_UPLOAD_REPLAY_BLOCKED DOUYIN_UPLOAD_SURFACE_NOT_CLEAN DOUYIN_UPLOAD_VIDEO_FILE_INPUT_UNCERTAIN
DOUYIN_UPLOAD_COMPOSE_READY_UNCERTAIN DOUYIN_UPLOAD_VERTICAL_COVER_UNCERTAIN
DOUYIN_MODERN_COVER_SELECTION_UNCERTAIN DOUYIN_MODERN_COVER_INPUT_NOT_READY
DOUYIN_ACCEPTED_PORTRAIT_INVALID DOUYIN_ACCEPTED_COVERS_INVALID DOUYIN_COVER_REPAIR_COPY_DRIFT DOUYIN_VIDEO_PREVIEW_TAB_UNAVAILABLE DOUYIN_UPLOAD_BOUND_COMPOSE_PROOF_UNCERTAIN
DOUYIN_UPLOAD_COVER_BASELINE_UNCERTAIN
DOUYIN_UPLOAD_HORIZONTAL_COVER_UNCERTAIN DOUYIN_UPLOAD_COVER_QUALITY_UNCERTAIN
DOUYIN_UPLOAD_AIGC_DISCLOSURE_UNCERTAIN DOUYIN_UPLOAD_COMPOSE_EVIDENCE_UNCERTAIN
DOUYIN_VIDEO_FILE_INPUT_NOT_APPLIED DOUYIN_WORK_MATCH_COPY_DRIFT DOUYIN_WORK_MATCH_INVALID
FRAME_CONTEXT_INVALID FRAME_EXPRESSION_INVALID INSPECTION_PAGE_OWNERSHIP_INVALID SCREENSHOT_ORIGIN_BLOCKED
TEXT_INPUT_AMBIGUOUS TEXT_INPUT_BINDING_DRIFT TEXT_INPUT_INVALID TEXT_INPUT_MISSING
UPLOAD_FILE_COUNT_INVALID UPLOAD_PATH_INVALID
KUAISHOU_ACCOUNT_CLAIM_KEY_INVALID KUAISHOU_ACCOUNT_IDENTITY_EXPLICIT_SINGLE_USE_REQUIRED
KUAISHOU_ACCOUNT_OR_SESSION_BLOCKED KUAISHOU_AIGC_DISCLOSURE_CONTROL_MISSING
KUAISHOU_AIGC_DISCLOSURE_DRIFT KUAISHOU_AIGC_DISCLOSURE_NOT_APPLIED KUAISHOU_AIGC_DISCLOSURE_REQUIRED
KUAISHOU_AIGC_DISCLOSURE_UNVERIFIABLE KUAISHOU_COMPOSE_ACCESS_DRIFT KUAISHOU_COMPOSE_COVER_DRIFT
KUAISHOU_COMPOSE_VIDEO_BINDING_DRIFT KUAISHOU_COMPOSE_VIDEO_NOT_READY KUAISHOU_COPY_BINDING_DRIFT
KUAISHOU_COMPOSE_EXISTING_EDITS_BLOCKED
KUAISHOU_COPY_EDITOR_MISSING KUAISHOU_COPY_FIELDS_MISSING KUAISHOU_COPY_LENGTH KUAISHOU_COPY_NOT_PERSISTED
KUAISHOU_COVER_BINDING_DRIFT KUAISHOU_COVER_BINDING_UNVERIFIED KUAISHOU_COVER_CONFIRM_MISSING
KUAISHOU_COVER_UPLOAD_TAB_UNCERTAIN KUAISHOU_COVER_UPLOAD_PANEL_NOT_READY
KUAISHOU_COVER_DIALOG_MISSING KUAISHOU_COVER_DIALOG_NOT_CLOSED KUAISHOU_COVER_DIALOG_PREEXISTING
KUAISHOU_COVER_INPUT_MISSING KUAISHOU_COVER_NOT_BOUND KUAISHOU_COVER_REGION_MISSING
KUAISHOU_DRAFT_BINDING_MISSING KUAISHOU_DRAFT_COPY_DRIFT KUAISHOU_DUPLICATE_WORK_FOUND
KUAISHOU_EXISTING_DRAFT_REQUIRES_REVIEW KUAISHOU_EXPECTED_DISPLAY_NAME_INVALID
KUAISHOU_IDENTITY_CHECK_MODE_INVALID KUAISHOU_INSPECTION_CAPABILITY_MISSING KUAISHOU_INSPECTION_CLOSE_FAILED
KUAISHOU_INSPECTION_PAGE_INVALID KUAISHOU_MANAGEMENT_INSPECTION_CAPABILITY_MISSING
KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN KUAISHOU_MANAGEMENT_ROUTE_INVALID
KUAISHOU_MANAGEMENT_ROW_UNCONFIRMED KUAISHOU_MANAGEMENT_THUMBNAIL_UNCONFIRMED KUAISHOU_ORIGIN_MISMATCH
KUAISHOU_POST_SUBMIT_IDENTITY_UNVERIFIED KUAISHOU_SEALED_ASSETS_REQUIRED KUAISHOU_SEALED_ASSET_DRIFT
KUAISHOU_SEALED_ASSET_INVALID KUAISHOU_SEALED_COPY_DRIFT KUAISHOU_SUBMIT_BASELINE_UNBOUND
KUAISHOU_SUBMIT_CONTROL_AMBIGUOUS KUAISHOU_SUBMIT_CONTROL_DISABLED KUAISHOU_SUBMIT_CONTROL_MISSING
KUAISHOU_SUBMIT_CONTROL_UNRESOLVABLE KUAISHOU_SUBMIT_CREATOR_RECHECK_UNVERIFIED
KUAISHOU_SUBMIT_RESULT_UNCERTAIN KUAISHOU_TOPIC_LIMIT KUAISHOU_UNSUPPORTED_PUBLISH_PLAN
KUAISHOU_UPLOAD_CALL_UNCERTAIN KUAISHOU_UPLOAD_DRAFT_BINDING_AMBIGUOUS
KUAISHOU_UPLOAD_DRAFT_BINDING_UNVERIFIED KUAISHOU_UPLOAD_NOT_READY KUAISHOU_UPLOAD_REUSE
KUAISHOU_VIDEO_BINDING_UNVERIFIED KUAISHOU_VIDEO_INPUT_NOT_UNIQUE KUAISHOU_WORK_MATCH_COPY_DRIFT
KUAISHOU_WORK_MATCH_REQUIRED PLATFORM_ADAPTER_CLOSED PLATFORM_ADAPTER_INVALID PLATFORM_ADAPTER_UNAVAILABLE
WECHAT_ACCOUNT_CLAIM_KEY_INVALID WECHAT_ACCOUNT_INVALID WECHAT_ACCOUNT_MISMATCH WECHAT_ACCOUNT_UNVERIFIED
WECHAT_AIGC_DISCLOSURE_CONTROL_MISSING WECHAT_AIGC_DISCLOSURE_NOT_APPLIED WECHAT_AIGC_DISCLOSURE_REQUIRED
WECHAT_AMBIGUOUS_MANAGEMENT_ROWS WECHAT_COMPOSE_ACCESS_DRIFT WECHAT_COMPOSE_COVER_PREVIEW_DRIFT
WECHAT_COMPOSE_FORM_MISSING WECHAT_COMPOSE_MICROAPP_NOT_MOUNTED WECHAT_COMPOSE_ORIGIN_DRIFT WECHAT_COMPOSE_STATE_LOST
WECHAT_COMPOSE_VIDEO_BINDING_DRIFT WECHAT_CONTENT_FRAME_AMBIGUOUS WECHAT_CONTENT_FRAME_MISSING WECHAT_COPY_BINDING_DRIFT WECHAT_COPY_EMPTY
WECHAT_COPY_FIELDS_MISSING WECHAT_COPY_INVALID WECHAT_COVER_BINDING_DRIFT WECHAT_COVER_BINDING_UNVERIFIED
WECHAT_COVER_BIND_UNCERTAIN WECHAT_COVER_CONFIRM_MISSING WECHAT_COVER_DIALOG_UNCERTAIN
WECHAT_COVER_PREVIEW_UNVERIFIED WECHAT_DEFAULT_CONTEXT_MISSING WECHAT_DESCRIPTION_LENGTH
WECHAT_COVER_MUTATION_SCOPE_DRIFT WECHAT_FINAL_MANAGEMENT_ENVELOPE_INVALID
WECHAT_COMPOSE_LIFECYCLE_INVALID WECHAT_COMPOSE_BINDING_INVALID WECHAT_COMPOSE_BINDING_DRIFT
WECHAT_COVER_BASELINE_UNVERIFIED WECHAT_COVER_BASELINE_READ_UNCERTAIN WECHAT_COVER_SELECTION_UNVERIFIED
WECHAT_COVER_PREVIEW_READ_UNCERTAIN ${WECHAT_COVER_PIXELS_UNVERIFIED}
WECHAT_COVER_PERSISTED_PROOF_REQUIRED WECHAT_COVER_STAGE_ALREADY_ATTEMPTED
WECHAT_DIRECT_PUBLISH_CONTROL_AMBIGUOUS WECHAT_DIRECT_PUBLISH_CONTROL_DRIFT WECHAT_DUPLICATE_WORK_FOUND
WECHAT_EXPECTED_ACTION_MISSING WECHAT_EXPLICIT_IDENTITY_CHECK_REQUIRED WECHAT_FIELD_READBACK_MISMATCH WECHAT_SHORT_TITLE_CHARACTERS
WECHAT_FORM_NOT_READY WECHAT_IDEMPOTENCY_KEY_REQUIRED WECHAT_IDENTITY_CHECK_MODE_INVALID WECHAT_INSPECTION_CLOSE_FAILED
WECHAT_INSPECTION_PAGE_INVALID WECHAT_LOGIN_REQUIRED WECHAT_MANAGEMENT_LIST_READ_UNCERTAIN
WECHAT_MANAGEMENT_ROW_IDENTITY_UNCONFIRMED WECHAT_MANAGEMENT_THUMBNAIL_UNCONFIRMED
WECHAT_MULTIPLE_CREATE_PAGES WECHAT_NONEMPTY_DRAFT WECHAT_OPERATOR_PERMISSION_REQUIRED
WECHAT_ORIGINALITY_DECISION_REQUIRED WECHAT_ORIGIN_MISMATCH WECHAT_PAGE_MISSING WECHAT_PAGE_ORIGIN_DRIFT
WECHAT_PLATFORM_MISMATCH WECHAT_REAL_TYPING_FAILED WECHAT_SEALED_ASSETS_REQUIRED WECHAT_SEALED_ASSET_DRIFT
WECHAT_SEALED_ASSET_INVALID WECHAT_SEALED_ASSET_WRITABLE WECHAT_SESSION_CAPABILITY_MISSING
WECHAT_RESUME_ALREADY_ACTIVE WECHAT_RESUME_CREATOR_RECHECK_UNVERIFIED WECHAT_RESUME_DRAFT_BINDING_DRIFT
WECHAT_RESUME_NOT_APPLIED WECHAT_RESUME_STATE_DRIFT WECHAT_RESUME_STATE_INVALID WECHAT_RESUME_TARGET_INVALID
WECHAT_SESSION_REQUIRED WECHAT_SHORT_TITLE_LENGTH WECHAT_SHORT_TITLE_UNSAFE
WECHAT_SUBMISSION_STATE_UNCONFIRMED WECHAT_SUBMISSION_UNCONFIRMED WECHAT_SUBMIT_ALREADY_ATTEMPTED
WECHAT_SUBMIT_CLICK_MISSING WECHAT_SUBMIT_CONTROL_AMBIGUOUS WECHAT_SUBMIT_CONTROL_UNRESOLVABLE
WECHAT_SUBMIT_CREATOR_RECHECK_UNVERIFIED WECHAT_SUBMIT_DUPLICATE_RECHECK_BLOCKED WECHAT_SUBMIT_NOT_READY
WECHAT_SUBMIT_RESULT_UNCERTAIN WECHAT_UNSUPPORTED_PUBLISH_PLAN WECHAT_UPLOAD_ALREADY_ATTEMPTED
WECHAT_UPLOAD_BINDING_MISSING WECHAT_UPLOAD_CALL_UNCERTAIN WECHAT_UPLOAD_DRAFT_BINDING_AMBIGUOUS
WECHAT_UPLOAD_DRAFT_BINDING_UNVERIFIED WECHAT_UPLOAD_NOT_APPLIED WECHAT_VIDEO_BINDING_UNVERIFIED
WECHAT_VIDEO_UPLOAD_UNCERTAIN WECHAT_WORK_MATCH_COPY_DRIFT WECHAT_WORK_MATCH_INVALID WECHAT_TEXT_INPUT_NOT_READY
`.trim().split(/\s+/u));
const SAFE_PERSIST_ERROR_CODES = new Set(["EACCES", "EDQUOT", "EEXIST", "EIO", "EISDIR", "ELOOP", "EMFILE", "ENFILE", "ENOENT", "ENOSPC", "ENOTDIR", "EPERM", "EROFS"]);
const SAFE_OPERATION_MESSAGES = Object.freeze({
  WECHAT_SHORT_TITLE_CHARACTERS: '请修改视频号短标题，其中含有平台不支持的特殊字符。',
  DOUYIN_UPLOAD_SURFACE_NOT_CLEAN: "抖音上传入口预检未通过；本次未选择视频、未开始上传或提交，具体原因见诊断快照",
  DELETED_PUBLISHED_PRIOR_BINDING_MISMATCH: "旧提交记录与本次作品不一致，保留旧记录；尚未开始新上传",
  DELETED_PUBLISHED_ABSENCE_UNVERIFIED: "尚不能确认已删除的作品从当前后台列表消失；未开始新上传",
  DELETED_PUBLISHED_PUBLISH_AUTHORITY_REQUIRED: "已收到删除事实，但当前任务未要求在此平台重新发布",
  DELETED_PUBLISHED_PROOF_NOT_PERSISTED: "删除对账结果保存失败，旧提交记录保持不变；未开始新上传",
  DOUYIN_UPLOAD_VIDEO_FILE_INPUT_UNCERTAIN: "抖音密封视频绑定未确认；请查看脱敏诊断快照",
  DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN: "抖音批准文案回读未确认；请查看脱敏诊断快照",
  DOUYIN_UPLOAD_COMPOSE_READY_UNCERTAIN: "抖音合成页就绪状态未确认；请查看脱敏计数与状态快照；未自动重试",
  DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN: "抖音上传区域报告失败或证据冲突；未自动重试",
  // Round 5 (A6, owner 14 Oct 01:55): chat B's round 6 preview timeout, shown to the user as itself.
  DOUYIN_PREVIEW_MEDIA_TIMEOUT: "抖音预览视频未能播放（媒体加载失败或超时）；未点击发布；未自动重试",
  // Round 6 (PB-09): the per-platform state machine's refusals (nothing reached the platform in this call).
  PUBLISH_TASK_ALREADY_SUBMITTED: "这条作品在该平台已由另一任务提交过（或可能已提交）；未再次选择视频、上传或点击发布，只做只读核验",
  PUBLISH_TASK_READ_ONLY: "该平台可能已经提交；不再选择视频、上传、填写或点击发布，只做只读核验",
  PUBLISH_TASK_ACTION_REFUSED: "该平台当前发布状态不允许这一步（已选过视频只在原页面继续；未写入的尝试已结束需新确认）；未执行平台操作",
  PUBLISH_TASK_STATE_UNAUTHORIZED: "没有用户在确认卡上的点击或已批准的计划；未开始发布",
  PUBLISH_TASK_STATE_MISSING: "该平台没有经确认的发布状态；未执行平台操作",
  PUBLISH_TASK_STATE_UNREADABLE: "发布状态记录不可读取；为避免重复操作，只做只读核验",
  PUBLISH_TASK_STATE_TRANSITION_REFUSED: "发布状态不允许这一步；未执行平台操作",
  PUBLISH_TASK_ATTEMPTS_EXHAUSTED: "该平台已用完三次无写入重试；请生成新的发布确认卡",
  PUBLISH_TASK_STATE_CONFLICT: "发布状态已被另一操作更新；为避免重复操作，未执行",
  PUBLISH_TASK_ACTION_INVALID: "发布动作无效；未执行平台操作",
  PUBLISH_TASK_STATE_KEY_INVALID: "发布任务或平台标识无效；未执行平台操作",
  PUBLISH_TASK_NEEDS_SUPPORT: "该平台同一错误已出现两次，已停止；未再选择视频、上传、填写或点击发布，请联系技术支持",
  PUBLISH_TASK_REPAIR_USED: "这条作品在该平台已经用过这次设计好的修复，不会再试；未再选择视频、上传、填写或点击发布",
  ADAPTER_STEP_HOOK_FAILED: "发布状态未能在这一步之前记下；该步操作未执行（或已停在原页面，不会自动重试）",
  PUBLISH_TASK_STATE_STORE_UNSAFE: "发布状态存储不可用；未执行平台操作",
  WECHAT_COMPOSE_MICROAPP_NOT_MOUNTED: "视频号发表微应用在有限恢复后仍未挂载；未开始输入、上传或提交",
  WECHAT_FORM_NOT_READY: "视频号发表微应用已挂载，但标题、描述或唯一空视频输入框未就绪",
  WECHAT_TEXT_INPUT_NOT_READY: "视频号文本输入框在首次变更前的有界重绑后仍未就绪；未选择文件、上传或提交",
});

function fail(code, message, status = 409) {
  throw new PlatformBridgeError(code, message, status);
}

function normalizePlatforms(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    fail("DIRECT_PUBLISH_PLATFORM_SET_INVALID", `${label}必须是非空平台数组`, 400);
  }
  const result = [];
  for (const platform of value) {
    if (typeof platform !== "string" || !/^[a-z][a-z0-9_]{1,63}$/u.test(platform)) {
      fail("DIRECT_PUBLISH_PLATFORM_SET_INVALID", `${label}包含无效平台标识`, 400);
    }
    if (!result.includes(platform)) result.push(platform);
  }
  return result;
}

function samePlatforms(left, right) {
  return left.length === right.length && left.every((platform) => right.includes(platform));
}

// A current tool call may narrow the platforms named by the human message.
// It may never add a platform outside that authority, and an empty request is
// rejected by normalizePlatforms before this relation is evaluated.
function platformSubset(requested, authorized) {
  return requested.length > 0 && requested.every((platform) => authorized.includes(platform));
}

function safeRelativeManifestPath(value) {
  if (typeof value !== "string" || !value || value.length > 2048 || CONTROL.test(value) || isAbsolute(value)) {
    fail("DIRECT_PUBLISH_MANIFEST_PATH_INVALID", "manifestPath必须是工作区内相对路径", 400);
  }
  const normalized = value.split("/").filter(Boolean);
  if (normalized.length < 2 || normalized.some((part) => part === "." || part === "..")) {
    fail("DIRECT_PUBLISH_MANIFEST_PATH_INVALID", "manifestPath不得逃逸工作区", 400);
  }
  return normalized.join("/");
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

async function readManifest(workspaceRoot, manifestPath, frozenBytes = null, hostAccess = null) {
  const relativePath = hostAccess?.translateAbsolute?.(manifestPath) ?? safeRelativeManifestPath(manifestPath);
  const bound = await hostAccess?.resolve(relativePath, frozenBytes);
  const path = bound?.path ?? resolve(workspaceRoot, relativePath);
  if (!bound && !inside(workspaceRoot, path)) fail("DIRECT_PUBLISH_MANIFEST_PATH_INVALID", "manifestPath逃逸工作区", 400);
  const info = !bound && frozenBytes === null ? await lstat(path).catch(() => null) : null;
  if (!bound && frozenBytes === null && (!info || !info.isFile() || info.isSymbolicLink())) {
    fail("DIRECT_PUBLISH_MANIFEST_MISSING", "当前内容清单不存在或不是常规文件", 404);
  }
  let value;
  const bytes = bound?.bytes ?? frozenBytes ?? await readFile(path);
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    fail("DIRECT_PUBLISH_MANIFEST_INVALID", "当前内容清单不是有效UTF-8 JSON", 400);
  }
  if (!isRecord(value) || typeof value.package_id !== "string" || !value.package_id) {
    fail("DIRECT_PUBLISH_MANIFEST_INVALID", "当前内容清单缺少package_id", 400);
  }
  // Its publication_modes contract already covers every platform it lists (per-platform entries are checked per request).
  assertSchedulesOffered({ publication_modes: value.publication_modes });
  assertManifestPublicationModes(value);
  if (bound && frozenBytes === null) {
    for (const platform of PLATFORMS) for (const kind of ['video','copy','portrait','landscape']) {
      const asset = sourceAsset(value, platform, kind);
      if (typeof asset?.path === 'string' && !asset[wechatRenderSource]) bound.assertAssetPath(resolve(dirname(path), asset.path));
    }
    await bound.assertCurrent();
  }
  return {
    path,
    relativePath,
    baseDir: dirname(path),
    bytes,
    manifest: value,
    digest: bytesDigest(bytes),
    ...(bound ? { assertCurrent:bound.assertCurrent, assertAssetPath:bound.assertAssetPath, hostBound:true, workRevision:bound.workRevision } : {}),
  };
}

// Owner decision (14 Oct 08:24; R7A B1.1): the agent chooses visibility and 定时 from the
// conversation and passes them as the publish tool's publicationModes. On a call that may
// show a card (no confirmationId) the Host validates the choice against what each platform
// offers and writes it into the manifest, so the card shows it and the click binds it (the
// manifest digest changes, so an older card for other modes can no longer be confirmed).
// On the confirming call the choice must match what the card showed. Never substituted.
const MODE_KEYS = ['schedule', 'visibility', 'schedule_policy', 'schedule_frozen_at'];
const SHORT_SCHEDULES = Object.keys(PUBLICATION_CHOICE_SCHEDULES);
function scheduleKindOf(mode) {
  if (!isRecord(mode) || mode.schedule === undefined || mode.schedule === 'IMMEDIATE') return 'IMMEDIATE';
  return Object.entries(PUBLICATION_CHOICE_SCHEDULES).find(([, policy]) => policy && policy === mode.schedule_policy)?.[0] ?? 'UNKNOWN';
}
function choiceMismatch(code, message) {
  const error = new PlatformBridgeError(code, message, 409);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.external_writes_performed = false;
  throw error;
}
// A frozen 定时 older than this is refreshed on the next card call (a stale time would be refused by the
// platform only after the upload); a fresh one is kept, so repeated card calls show the same time.
const FROZEN_SCHEDULE_REFRESH_MS = 30 * 60_000;
async function applyPublicationChoiceToManifest(workspaceRoot, clock, { manifestPath, platforms = null, publicationModes, confirming = false, write = true },
  { locked = null, loadManifest = readManifest } = {}) {
  if (publicationModes === undefined) return { applied: [], unchanged: [] };
  if (!isRecord(publicationModes) || !Object.keys(publicationModes).length)
    choiceMismatch('PUBLICATION_MODE_INVALID', 'publicationModes必须是按平台的发布方式；未生成确认卡');
  const loaded = await loadManifest(workspaceRoot, manifestPath);
  const entries = isRecord(loaded.manifest.platforms) ? loaded.manifest.platforms : {};
  const changed = {}, unchanged = [];
  for (const [platform, value] of Object.entries(publicationModes)) {
    if (!PLATFORMS.includes(platform) || !isRecord(entries[platform]) || (Array.isArray(platforms) && !platforms.includes(platform)))
      choiceMismatch('PUBLICATION_MODE_INVALID', `publicationModes的平台${platform}不在本次发布的平台中；未生成确认卡`);
    if (!isRecord(value) || Object.keys(value).some(key => !MODE_KEYS.includes(key)))
      choiceMismatch('PUBLICATION_MODE_INVALID', `${platform}的发布方式只含 visibility 与 schedule；未生成确认卡`);
    const current = entries[platform];
    const exact = value.schedule_policy !== undefined || value.schedule_frozen_at !== undefined ||
      (typeof value.schedule === 'string' && !SHORT_SCHEDULES.includes(value.schedule));
    // Validate as a choice first: a platform that does not offer it gets the clear coded refusal.
    const choice = { ...(value.visibility !== undefined ? { visibility: value.visibility } : {}),
      ...(value.schedule !== undefined ? { schedule: exact ? scheduleKindOf(value) : value.schedule } : {}) };
    if (choice.schedule === 'UNKNOWN') choiceMismatch('PUBLICATION_MODE_INVALID', `${platform}的定时策略不受支持；未生成确认卡`);
    publicationModeFromChoice(platform, choice, { now: clock() });
    const sameKind = exact ? publicationModeDigest(platform, value) === publicationModeDigest(platform, current)
      : (choice.visibility === undefined || (current.visibility ?? 'PUBLIC') === choice.visibility) &&
        (choice.schedule === undefined || scheduleKindOf(current) === choice.schedule);
    if (confirming) {
      if (!sameKind) choiceMismatch('PUBLICATION_MODE_MISMATCH',
        `${platform}的发布方式与用户确认卡上显示的不同；未执行。要改可见范围或定时，请重新生成确认卡`);
      unchanged.push(platform); continue;
    }
    // Before a card: an exact time must still lie ahead; a short choice whose frozen time is stale is refrozen now.
    if (exact && value.schedule !== 'IMMEDIATE' && !(Date.parse(value.schedule) > clock() + FROZEN_SCHEDULE_REFRESH_MS))
      choiceMismatch('PUBLICATION_MODE_INVALID', `${platform}的定时时间已过或太近；未生成确认卡。请重新选择定时`);
    const stale = !exact && scheduleKindOf(current) !== 'IMMEDIATE' && (choice.schedule === undefined || choice.schedule === scheduleKindOf(current)) &&
      !(Date.parse(current.schedule_frozen_at ?? '') > clock() - FROZEN_SCHEDULE_REFRESH_MS);
    if (sameKind && !stale) { unchanged.push(platform); continue; }
    // Never for a platform where this work already has a publish record (PB-09 or an earlier claim): the
    // status reads and continuations of that task check the post against the mode it was published with.
    if (typeof locked === 'function' && await locked(platform))
      choiceMismatch('PUBLICATION_MODE_LOCKED', `这条作品在${platform}已有发布记录；发布方式不能再改，未生成确认卡。要换可见范围或定时，请用新的作品版本`);
    // A partial choice keeps the rest of what the manifest says (never more public by omission).
    const merged = { visibility: choice.visibility ?? current.visibility, schedule: choice.schedule ?? scheduleKindOf(current) };
    if (merged.visibility === undefined) delete merged.visibility;
    changed[platform] = exact ? normalizePublicationMode(platform, value) : publicationModeFromChoice(platform, merged, { now: clock() });
  }
  if (!Object.keys(changed).length) return { applied: [], unchanged };
  if (!write) return { applied: [], pending: Object.keys(changed), unchanged };
  if (loaded.hostBound) choiceMismatch('PUBLICATION_MODE_MISMATCH', '发布方式必须沿原Host任务派生新清单；未修改原作品清单');
  // The manifest's folder, resolved, must be inside the workspace (no symlinked folder out of it).
  const [realBase, realRoot] = await Promise.all([realpath(loaded.baseDir), realpath(workspaceRoot)]);
  if (!inside(realRoot, realBase)) choiceMismatch('DIRECT_PUBLISH_MANIFEST_PATH_INVALID', 'manifestPath逃逸工作区；未写入发布方式');
  const manifest = structuredClone(loaded.manifest);
  for (const [platform, mode] of Object.entries(changed)) {
    for (const key of MODE_KEYS) delete manifest.platforms[platform][key];
    Object.assign(manifest.platforms[platform], mode);
    if (isRecord(manifest.publication_modes) && Object.hasOwn(manifest.publication_modes, platform)) manifest.publication_modes[platform] = { ...mode };
  }
  assertManifestPublicationModes(manifest);
  // Atomic replace in the manifest's own folder; the original was a regular file (loadManifest).
  const target = join(realBase, basename(loaded.path));
  const originalMode = ((await lstat(loaded.path)).mode & 0o777) || 0o600;
  const replaceWith = async bytes => {
    const temporary = join(realBase, `.${randomUUID()}.manifest.tmp`);
    const handle = await open(temporary, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
    try {
      try { await handle.writeFile(bytes); await handle.chmod(originalMode); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, target);
    } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
  };
  const written = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await replaceWith(written);
  // R8A B2.1: a check that refuses after the write (copy limits, assets, the card itself) puts the
  // original bytes back, so a refused card call leaves the manifest byte-identical. Only if nobody
  // changed the file since.
  const restore = async () => {
    const now = await readFile(target).catch(() => null);
    if (now && now.equals(written)) await replaceWith(loaded.bytes);
  };
  return { applied: Object.keys(changed), unchanged, modes: changed, restore };
}

function manifestPlatforms(manifest, adapterPlatforms) {
  let candidates = [];
  if (isRecord(manifest.platforms)) candidates = Object.keys(manifest.platforms);
  else if (Array.isArray(manifest.requested_platforms)) candidates = manifest.requested_platforms;
  return normalizePlatforms(candidates.length > 0 ? candidates : adapterPlatforms, "manifest requested platforms");
}

function sourceAsset(manifest, platform, kind, validatePublication = false) {
  if (kind === "video") return manifest.video ?? manifest.final_video ?? null;
  if (kind === "copy") {
    const row = manifest.platforms?.[platform];
    const requireChannelsCopy = validatePublication && platform === 'wechat_channels';
    if (requireChannelsCopy && row?.short_title_status === 'NEEDS_INPUT')
      fail('DIRECT_PUBLISH_ASSET_MISSING', '请在原作品修订视频号短标题。', 409);
    const copy = row?.copy ?? manifest.platform_copy?.[platform];
    if (copy != null) return copy;
    const rendered = wechatRenderCopySource(manifest,platform);
    if (rendered) return rendered;
    if (requireChannelsCopy)
      fail('DIRECT_PUBLISH_ASSET_MISSING', '该版本缺少视频号专用发布文案。', 409);
    return Object.values(manifest.platform_copy ?? {})[0] ?? null;
  }
  if (kind === "portrait") {
    return manifest.platforms?.[platform]?.covers?.portrait_3_4
      ?? manifest.covers?.portrait_3_4
      ?? null;
  }
  if (kind === "landscape") {
    // New settings manifests bind each direction independently. An absent
    // horizontal output must reach the existing missing-asset error.
    if (manifest.schema_version === 'baishang-video-settings-manifest.v1')
      return manifest.platforms?.[platform]?.covers?.landscape_4_3 ?? null;
    return manifest.platforms?.[platform]?.covers?.landscape_4_3
      ?? manifest.covers?.landscape_4_3
      ?? sourceAsset(manifest, platform, "portrait");
  }
  return null;
}

async function resolveManifestAsset(loaded, platform, kind, validatePublication = false) {
  await loaded.assertCurrent?.();
  const sealed = loaded.snapshotAssets?.[kind];
  if (!loaded.snapshotAssets) {
    const source = sourceAsset(loaded.manifest, platform, kind, validatePublication);
    if (typeof source?.path === 'string') loaded.assertAssetPath?.(resolve(loaded.baseDir, source.path));
    const asset = await resolveAsset(loaded.baseDir, source, `${platform}.${kind}`);
    loaded.assertAssetPath?.(asset.path); await loaded.assertCurrent?.();
    return asset;
  }
  if (loaded.snapshotPlatform !== platform || !sealed || !HEX64.test(sealed.sha256 ?? '') ||
      !Number.isSafeInteger(sealed.byteSize) || sealed.byteSize < 0 || typeof sealed.path !== 'string' || !inside(loaded.snapshotRoot, sealed.path) ||
      await realpath(sealed.path) !== join(await realpath(loaded.snapshotRoot), relative(loaded.snapshotRoot, sealed.path)))
    fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原平台封存素材无效，未恢复或提交', 409);
  const asset = await resolveAsset(loaded.baseDir, sealed, `${platform}.${kind}`);
  if (asset.sha256 !== sealed.sha256 || asset.size !== sealed.byteSize)
    fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原平台封存素材摘要变化，未恢复或提交', 409);
  return asset;
}

async function resolveAsset(baseDir, asset, label) {
  if (!isRecord(asset) || typeof asset.path !== "string" || !asset.path || CONTROL.test(asset.path)) {
    fail("DIRECT_PUBLISH_ASSET_MISSING", `${label}缺少可用文件路径`);
  }
  const candidate = isAbsolute(asset.path) ? resolve(asset.path) : resolve(baseDir, asset.path);
  const info = await lstat(candidate).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink()) {
    fail("DIRECT_PUBLISH_ASSET_MISSING", `${label}文件不存在或不是常规文件`);
  }
  const actualPath = await realpath(candidate);
  const actualSha256 = await fileDigest(actualPath);
  return {
    path: actualPath,
    sha256: actualSha256,
    ...(asset[wechatRenderSource] ? {[wechatRenderSource]:asset[wechatRenderSource]} : {}),
    declaredSha256: typeof asset.sha256 === "string" ? asset.sha256 : null,
    size: info.size,
  };
}

function firstMeaningfulLine(text) {
  return text.replace(/\r\n?/gu, "\n").split("\n").map((line) => line.trim()).find(Boolean) ?? "";
}

function labelled(text, labels) {
  const escaped = labels.join("|");
  return text.match(new RegExp(`(?:^|\\n)\\s*(?:${escaped})\\s*[:：]\\s*([^\\n]+)`, "u"))?.[1]?.trim() ?? "";
}

function cleanCopyText(text) {
  return text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").trim();
}

function copyDiagnosticBinding(value, normalizationVersion) {
  let canonical = String(value ?? "").normalize("NFC").replace(/\s+/gu, " ").trim();
  if (normalizationVersion === 'douyin-copy-nfc-whitespace-zwsp-topic-boundary.v2') {
    canonical = canonical.replace(/^([^#]*。) ?(?=#[^#\s]+(?: #[^#\s]+)*$)/u, '$1 ');
  }
  return {
    sha256: bytesDigest(Buffer.from(canonical, "utf8")),
    codepointLength: Array.from(canonical).length,
  };
}

function serializeDirectCopy(fields, labelledCopy) {
  // Labels inside field values are content. Use the existing typed transport
  // only when the legacy line format would parse that content as another field.
  const multilineHeading = [fields.title, fields.lead].some(value => /[\r\n]/u.test(value ?? ''));
  const labelledBody = /^\s*(?:标题|短标题|首句|描述|正文)\s*[:：]/mu.test(fields.description.replace(/\r\n?/gu, '\n'));
  return multilineHeading || labelledBody ? JSON.stringify(fields) : labelledCopy;
}

// Historical reads still validate field shape and sealed bytes; only new publication policy is omitted.
function normalizeDirectCopy(platform, raw, { validatePublication = true } = {}) {
  const text = cleanCopyText(raw);
  if (!text) fail("DIRECT_PUBLISH_COPY_EMPTY", `${platform}文案为空`);
  const structured = readStructuredPublishCopy(platform, text, { validatePublication });
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const labelledTitle = labelled(text, ["标题", "短标题"]);
  const labelledDescription = text.match(/(?:^|\n)\s*(?:描述|正文)\s*[:：]\s*([\s\S]+)$/u)?.[1]?.trim() ?? "";
  const title = structured?.title ?? (labelledTitle || lines[0] || "发布内容");
  const description = structured?.description ?? (labelledDescription || lines.slice(1).join("\n") || title);
  assertPublishCopyFields({ title, description }, validatePublication ? platform : undefined);
  if (platform === "douyin") {
    const explicitLead = structured?.lead ?? labelled(text, ["首句"]);
    // Product decision (12 Oct 2026): never derive a 首句. Without an explicit one
    // the caption is the description exactly as written (no cut-off duplicate line).
    const lead = explicitLead || "";
    assertPublishCopyFields({ title, ...(lead ? { lead } : {}), description }, validatePublication ? platform : undefined);
    const normalized = serializeDirectCopy(lead ? {title,lead,description} : {title,description},
      `标题：${title}\n${lead ? `首句：${lead}\n` : ""}描述：${description}`);
    const hashtagSearch = [...description.matchAll(/#([^#\s]{2,20})/gu)]
      .map((match) => match[1])
      .find((value) => Array.from(value).length >= 2);
    const titleSearch = Array.from(title.replace(/\s+/gu, "")).slice(0, 6).join("");
    return {
      text: normalized,
      fields: { title, ...(lead ? { lead } : {}), description },
      workMatch: { mode: "title_contains", text: title },
      searchQuery: hashtagSearch ?? titleSearch,
      diagnosticCopyFields: {
        title,
        caption: lead ? `${lead}\n${description}` : description,
      },
    };
  }
  if (platform === "wechat_channels") {
    const normalized = serializeDirectCopy({title,description}, `短标题：${title}\n描述：${description}`);
    // Channels management renders the description, not the short title.
    // Use the sealed description for conservative deduplication; matching a
    // row still grants neither publication evidence nor retry permission.
    return { text: normalized, fields: { short_title: title, description }, workMatch: { mode: "description_contains", text: [...description].slice(0,32).join('') } };
  }
  if (platform === "kuaishou") {
    const normalized = serializeDirectCopy({title,description}, `标题：${title}\n描述：${description}`);
    const match = [...description].slice(0, 24).join("") || title;
    return { text: normalized, fields: { title, description }, workMatch: { mode: "description_contains", text: match } };
  }
  return { text, workMatch: { mode: "description_contains", text: firstMeaningfulLine(text) } };
}

async function ensurePrivateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700) {
    fail("DIRECT_PUBLISH_STAGING_UNSAFE", "Host直发临时目录不可用", 500);
  }
}

async function sealedCopy(source, destination) {
  await copyFile(source.path, destination, fsConstants.COPYFILE_EXCL);
  await chmod(destination, 0o400);
  const actual = await fileDigest(destination);
  if (actual !== source.sha256) fail("DIRECT_PUBLISH_STAGING_DRIFT", "Host直发密封副本摘要不一致", 500);
  return { path: destination, sha256: actual, byteSize: source.size };
}

async function sealedText(text, destination) {
  const bytes = Buffer.from(text, "utf8");
  await writeFile(destination, bytes, { flag: "wx", mode: 0o400 });
  await chmod(destination, 0o400);
  return { path: destination, sha256: bytesDigest(bytes), byteSize: bytes.length, text };
}

/**
 * A platform result may be reconciled on a user cleanup fact only when it is
 * definitely unsubmitted: either no submit was attempted, or a submit attempt
 * was recorded as DEFINITIVE not-applied (external_effect NOT_APPLIED, zero
 * platform writes). An attempted submit with any possible platform effect
 * (UNKNOWN / UNCONFIRMED / PLATFORM_ACCEPTED) keeps the old intent in place so
 * the click is never replayed without confirmed absence.
 */
export function isDefinitelyUnsubmittedForCleanup(result) {
  // Missing or malformed results are not proof of zero external effect.
  // Keep cleanup fail-closed until an explicit result is recorded.
  if (!result || typeof result !== "object") return false;
  if (result.submit_attempted === false) return true;
  return result.submit_attempted === true && result.external_effect === "NOT_APPLIED";
}

/**
 * true only for errors created by notApplied()/AdapterOperationError with a
 * DEFINITIVE_NOT_APPLIED outcome. Preflight failures in the adapter always
 * use this shape; throwing them through preserves the exact diagnosed stage
 * (copy/cover/video drift, duplicate recheck, control ambiguity, creator
 * access) instead of collapsing everything into one catch-all code.
 */
export function isDefinitePreflightError(error) {
  return error instanceof AdapterOperationError && error.outcome === "DEFINITIVE_NOT_APPLIED";
}

export async function loadDisclosureCorrection(loaded,platform,videoSha256) {
  const path=join(loaded.baseDir,'publish-metadata-correction.json');
  const readBounded=async file=>{
    if(await realpath(file)!==file) fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','披露纠正证据不允许链接');
    const handle=await open(file,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
    try{const info=await handle.stat();if(!info.isFile()||info.size>262144) fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','披露纠正证据超限');return await handle.readFile();}
    finally{await handle.close();}
  };
  let bytes;
  try{bytes=await readBounded(path);}catch(error){if(error.code==='ENOENT')return inferRealFootageEvidence(loaded,platform,videoSha256);throw error;}
  const rawCorrection=JSON.parse(bytes);
  if(rawCorrection?.schema_version==='local-real-footage-disclosure-correction.v2') {
    const c=exactPlainObject(rawCorrection,['schema_version','package_id','manifest_sha256','final_video_sha256','platforms','from','to','edit_plan','content_qc']);
    const edit=exactPlainObject(c?.edit_plan,['path','sha256']),qc=exactPlainObject(c?.content_qc,['path','sha256']);
    const declaredQc=loaded.manifest.content_gate?.machine_content_qc?.report;
    if(!c||c.package_id!==loaded.manifest.package_id||c.manifest_sha256!==loaded.digest||c.final_video_sha256!==videoSha256||
      c.from!=='PLATFORM_UI_REQUIRED'||c.to!=='NOT_APPLICABLE_REAL_FOOTAGE'||!Array.isArray(c.platforms)||!c.platforms.length||
      new Set(c.platforms).size!==c.platforms.length||c.platforms.some(p=>!Object.hasOwn(PLATFORM_ORIGINS,p))||
      !edit||edit.path!=='edit-plan.json'||!HEX64.test(edit.sha256??'')||!qc||qc.path!==declaredQc?.path||qc.sha256!==declaredQc?.sha256||
      !HEX64.test(qc.sha256??'')||loaded.manifest.platforms?.[platform]?.aigc_disclosure!==c.from)
      fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','真人披露纠正未绑定原作品、剪辑计划及既有QC');
    if(!c.platforms.includes(platform))return null;
    const planBytes=await readBounded(join(loaded.baseDir,edit.path));
    const qcBytes=await readBounded(resolve(loaded.baseDir,qc.path));
    if(bytesDigest(planBytes)!==edit.sha256||bytesDigest(qcBytes)!==qc.sha256)fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','真人剪辑来源证据发生变化');
    const plan=JSON.parse(planBytes),report=qcBytes.toString('utf8');
    if(plan.run_id!==c.package_id||!HEX64.test(plan.source_sha256??'')||typeof plan.source!=='string'||
      !/DJI_[^/]+\.(?:MP4|MOV)$/i.test(plan.source)||!Array.isArray(plan.slices)||!plan.slices.length||
      !plan.slices.every(s=>Number.isFinite(s.source_start)&&s.source_start>=0&&s.source_end>s.source_start)||
      !report.includes(plan.source_sha256)||!report.includes('真人实拍')||!report.includes('非 AI 生成'))
      fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','既有剪辑计划和内容QC不能证明本片为真人实拍剪辑');
    return {schema_version:c.schema_version,correction_sha256:bytesDigest(bytes),evidence_sha256:qc.sha256,
      edit_plan_sha256:edit.sha256,manifest_sha256:loaded.digest,final_video_sha256:videoSha256,from:c.from,to:c.to};
  }
  const correction=exactPlainObject(JSON.parse(bytes),['schema_version','package_id','manifest_sha256','final_video_sha256','platforms','from','to','evidence']);
  const evidence=exactPlainObject(correction?.evidence,['path','sha256']);
  if(!correction||correction.schema_version!=='local-real-footage-disclosure-correction.v1'||correction.package_id!==loaded.manifest.package_id||
    correction.manifest_sha256!==loaded.digest||correction.final_video_sha256!==videoSha256||
    correction.from!=='PLATFORM_UI_REQUIRED'||correction.to!=='NOT_APPLICABLE_REAL_FOOTAGE'||
    !Array.isArray(correction.platforms)||correction.platforms.length===0||new Set(correction.platforms).size!==correction.platforms.length||
    correction.platforms.some(p=>!Object.hasOwn(PLATFORM_ORIGINS,p))||!evidence||evidence.path!=='publish-manifest-local-edit.json'||!HEX64.test(evidence.sha256??''))
    fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','披露纠正未精确绑定原清单、成片与固定本地真人剪辑证据');
  if(!correction.platforms.includes(platform))return null;
  const evidenceBytes=await readBounded(join(loaded.baseDir,evidence.path));
  if(bytesDigest(evidenceBytes)!==evidence.sha256)fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','真人剪辑清单SHA漂移');
  const local=JSON.parse(evidenceBytes);
  if(local.schema_version!=='local-edit-publish-manifest.v1'||local.package_id!==loaded.manifest.package_id||
    local.media_kind!=='HUMAN_REAL_FOOTAGE_EDIT'||local.aigc_disclosure!==correction.to||local.final_video?.sha256!==videoSha256||
    ['portrait_3_4','landscape_4_3'].some(role=>local.covers?.[role]?.sha256!==loaded.manifest.platforms?.[platform]?.covers?.[role]?.sha256)||
    loaded.manifest.platforms?.[platform]?.aigc_disclosure!==correction.from)
    fail('DIRECT_PUBLISH_DISCLOSURE_INVALID','真人剪辑来源、封面或披露字段不一致');
  return {schema_version:correction.schema_version,correction_sha256:bytesDigest(bytes),evidence_sha256:evidence.sha256,
    manifest_sha256:loaded.digest,final_video_sha256:videoSha256,from:correction.from,to:correction.to};
}

function basePlan(manifest, platform, copy, covers, workMatch, searchQuery = null,disclosureCorrection=null) {
  const supplied = isRecord(manifest.platforms?.[platform]) ? manifest.platforms[platform] : {};
  const disclosure = disclosureCorrection?.to ?? supplied.aigc_disclosure ?? manifest.aigc_disclosure ?? "PLATFORM_UI_REQUIRED";
  if (!["PLATFORM_UI_REQUIRED", "NOT_APPLICABLE_REAL_FOOTAGE"].includes(disclosure)) {
    fail("DIRECT_PUBLISH_DISCLOSURE_INVALID", `${platform}.aigc_disclosure不受直发适配器支持`, 400);
  }
  return Object.freeze({
    ...supplied,
    account: typeof supplied.account === "string" && supplied.account
      ? supplied.account
      : DEFAULT_ACCOUNTS[platform] ?? "current_session",
    copy: { path: copy.path, sha256: copy.sha256, inline: copy.text },
    covers: {
      portrait_3_4: { path: covers.portrait_3_4.path, sha256: covers.portrait_3_4.sha256 },
      landscape_4_3: { path: covers.landscape_4_3.path, sha256: covers.landscape_4_3.sha256 },
    },
    publish_intent: "NEW",
    replace_target: "",
    ...normalizePublicationMode(platform, supplied),
    aigc_disclosure: disclosure,
    work_match: workMatch,
    ...(platform === "douyin" && typeof searchQuery === "string" && searchQuery
      ? { work_search_query: searchQuery }
      : {}),
  });
}

function restrictedPublicationMode(platform, plan) {
  const mode = normalizePublicationMode(platform, plan);
  return mode.visibility === 'ONLY_SELF' || mode.schedule !== 'IMMEDIATE';
}

function publicationModesForReceipt(manifest, platforms) {
  return Object.fromEntries(platforms.map(platform => {
    try {
      const mode = normalizePublicationMode(platform, manifest.platforms?.[platform] ?? {});
      return [platform, { ...mode, sha256: publicationModeDigest(platform, mode) }];
    } catch { return [platform, { status: 'INVALID' }]; }
  }));
}

function assertHistoricalPublicationModes(record, manifest, platforms) {
  if (!record) return;
  for (const platform of platforms) {
    if (!Object.hasOwn(PLATFORM_ORIGINS,platform) ||
        !(record.platform === platform || record.requested_platforms?.includes(platform))) continue;
    const current = normalizePublicationMode(platform, manifest.platforms?.[platform] ?? {});
    const previous = record.requested_publication_modes?.[platform];
    // Legacy receipts cannot prove private/scheduled intent even if a formerly
    // ignored field was already in their manifest. Never relabel old success.
    if (previous ? previous.sha256 !== publicationModeDigest(platform,current) :
        restrictedPublicationMode(platform,current) || Object.hasOwn(current,'visibility'))
      fail('PUBLICATION_MODE_MISMATCH','原任务冻结模式缺失或已变化；保留旧结果，不重标成功或重新提交',409);
  }
}

function constrainModeStatusRead(inspection, platform, plan, now = null) {
  if (!restrictedPublicationMode(platform, plan)) return;
  // Round 3: a public 定时 post is no longer "future" once its time has passed;
  // a published row read after that time is a real public publication.
  const mode = normalizePublicationMode(platform, plan);
  if ((mode.visibility ?? 'PUBLIC') === 'PUBLIC' && mode.schedule !== 'IMMEDIATE' && Number.isFinite(now) &&
      Number.isFinite(Date.parse(mode.schedule)) && now >= Date.parse(mode.schedule)) return;
  inspection.final_publication_verified = false;
  inspection.publication_mode_verification = 'UNVERIFIED';
  if (inspection.visible_result_status === 'PUBLISHED_VERIFIED') inspection.visible_result_status = 'SUBMITTED_PRESENT';
}

async function checkPublicationModeCapability(adapter, input) {
  if (!restrictedPublicationMode(input.platform, input.plan)) return;
  const code = input.plan.schedule !== 'IMMEDIATE' ? 'BLOCKED_SCHEDULE_UNSUPPORTED' : 'BLOCKED_VISIBILITY_UNSUPPORTED';
  const result = typeof adapter.checkPublicationMode === 'function' ? await adapter.checkPublicationMode(input) : null;
  if (result?.supported !== true || result.external_writes_performed !== false) {
    const error = new PlatformBridgeError(code, '当前适配器没有可验证的指定发布模式能力；未降级为公开或即时', 409);
    error.outcome = 'DEFINITIVE_NOT_APPLIED';
    throw error;
  }
}

// Only adapter observations are accepted here, never a model/manifest PASS flag.
// The existing prepared-page binding and manifest digest bind the mode to the
// original work. UI implementations remain blocked until real controls are known.
export function validatePublicationModeReadback(value, { platform, plan, intentId, packageDigest,
  sourceVideoSha256, targetId, uploadRef, phase, now, notBefore }) {
  const mode = normalizePublicationMode(platform, plan);
  if (!restrictedPublicationMode(platform, mode)) return null;
  const evidence = exactPlainObject(value, ['schema_version','platform','phase','intent_id','manifest_sha256',
    'source_video_sha256','target_id','upload_ref','mode_sha256','visibility','schedule','observed_at',
    'selection_verified','readback_count']);
  const observedAt = typeof evidence?.observed_at === 'string' ? Date.parse(evidence.observed_at) : NaN;
  if (!evidence || !['PRE_SUBMIT','MANAGEMENT'].includes(phase) ||
      evidence.schema_version !== 'baishang-publication-mode-readback.v1' || evidence.phase !== phase ||
      evidence.platform !== platform || evidence.intent_id !== intentId || evidence.manifest_sha256 !== packageDigest ||
      evidence.source_video_sha256 !== sourceVideoSha256 || !HEX64.test(packageDigest ?? '') || !HEX64.test(sourceVideoSha256 ?? '') ||
      typeof targetId !== 'string' || !targetId || evidence.target_id !== targetId ||
      typeof uploadRef !== 'string' || !uploadRef || evidence.upload_ref !== uploadRef ||
      evidence.mode_sha256 !== publicationModeDigest(platform, mode) ||
      evidence.visibility !== (mode.visibility ?? null) || evidence.schedule !== mode.schedule ||
      evidence.selection_verified !== true || evidence.readback_count !== 1 ||
      !Number.isFinite(now) || !Number.isFinite(notBefore) || !Number.isFinite(observedAt) ||
      evidence.observed_at !== new Date(observedAt).toISOString() ||
      observedAt < notBefore || observedAt > now || now - observedAt > 120000 ||
      mode.schedule !== 'IMMEDIATE' && Date.parse(mode.schedule) <= now) return null;
  return evidence;
}

async function publicationPreflight(adapter, operationBase, binding, uploadRef, clock) {
  const restricted = restrictedPublicationMode(operationBase.platform, operationBase.plan);
  if (typeof adapter.preflightSubmit !== 'function') {
    if (!restricted) return null;
    fail('PUBLICATION_MODE_READBACK_UNVERIFIED', '缺少提交前模式回读；未消费提交机会', 409);
  }
  const notBefore = clock();
  const preflight = await adapter.preflightSubmit({ ...operationBase, uploadRef,
    idempotencyKey: `${operationBase.intentId}:${operationBase.platform}:submit` });
  if (preflight?.ready !== true || preflight.external_writes_performed !== false)
    fail('DIRECT_PUBLISH_RESUME_STATE_INVALID', '提交前只读检查未明确通过');
  if (!restricted) return null;
  const evidence = validatePublicationModeReadback(preflight.publicationModeEvidence, {
    ...operationBase, sourceVideoSha256: binding.owner.source_video_sha256, targetId: binding.owner.target_id,
    phase: 'PRE_SUBMIT', uploadRef, now: clock(), notBefore,
  });
  if (!evidence) fail('PUBLICATION_MODE_READBACK_UNVERIFIED', '提交前模式/精确时间回读未绑定当前作品与原页；未消费提交机会', 409);
  return evidence;
}

function publicationOutcome(submission, operationBase, binding, uploadRef, notBefore, now, finalEnvelope, preflightEvidence) {
  if (!restrictedPublicationMode(operationBase.platform, operationBase.plan)) return {};
  const evidence = validatePublicationModeReadback(submission?.publicationModeEvidence, {
    ...operationBase, sourceVideoSha256: binding.owner.source_video_sha256, targetId: binding.owner.target_id,
    phase: 'MANAGEMENT', uploadRef, now, notBefore,
  });
  const verified = finalEnvelope !== null && finalEnvelope.platformRejected !== true && evidence !== null;
  return {
    status: finalEnvelope?.platformRejected ? 'PLATFORM_REJECTED' : verified ? 'SUBMITTED' : 'SUBMISSION_UNCONFIRMED',
    publication_mode_verification: verified
      ? operationBase.plan.schedule !== 'IMMEDIATE' ? 'SCHEDULED_SUBMITTED_VERIFIED' : 'PRIVATE_SUBMITTED_VERIFIED'
      : 'UNVERIFIED',
    publication_mode_preflight: preflightEvidence,
    publication_mode_management: evidence,
    // Private and future scheduled entries are never public publication proof.
    final_publication_verified: false,
  };
}

function exactDiagnosticKeys(value, expected) {
  return isRecord(value) && Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key));
}

function ownDataValue(value, key) {
  if ((typeof value !== "object" && typeof value !== "function") || value === null || utilTypes.isProxy(value)) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function plainOwnDataSnapshot(value) {
  if (utilTypes.isProxy(value) || !isRecord(value)) return null;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const snapshot = Object.create(null);
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (!Object.hasOwn(descriptor, "value")) return null;
      snapshot[key] = descriptor.value;
    }
    return Object.freeze(snapshot);
  } catch {
    return null;
  }
}

const STATUS_RECOVERY_STATES = new Set([
  "MANAGEMENT_PUBLISHED",
  "MANAGEMENT_UNDER_REVIEW",
  "MANAGEMENT_REJECTED",
  "MANAGEMENT_DRAFT",
  "MANAGEMENT_EFFECT_PRESENT",
  "UPLOAD_ACTIVE",
  "UPLOAD_FAILED_CONFIRMED_CANDIDATE",
  "COMPOSE_READY",
  "NO_VISIBLE_REMOTE_RESULT",
  "AMBIGUOUS",
  "UNRESOLVED",
]);
const STATUS_REMOTE_EFFECTS = new Set(["PRESENT", "PROVEN_ABSENT", "UNKNOWN"]);
const STATUS_DECISIONS = new Set([
  "REMOTE_EFFECT_PRESENT",
  "NO_VISIBLE_REMOTE_RESULT",
  "RETRY_SAFE_CONFIRMED_NO_REMOTE_EFFECT",
  "UNRESOLVED",
]);
const STATUS_BOOLEAN_EVIDENCE = new Set([
  "account_verified", "session_verified", "operator_verified", "complete",
  "empty_uploader_marker", "staged_or_progress_visible", "work_marker_visible",
  "management_binding_provided", "management_binding_verified",
  "failed_surface_bound_to_current_attempt", "canonical_upload_clean_empty",
]);
const STATUS_INTEGER_EVIDENCE = new Set([
  "management_matching_rows", "bound_management_rows", "draft_matching_rows", "existing_compose_pages",
  "video_files_selected", "failure_surface_count", "owned_failure_surface_count", "failure_region_count",
  "unowned_failure_surface_count", "active_surface_count", "progress_surface_count",
  "blocked_surface_count", "other_effect_surface_count", "old_draft_prompt_count",
]);
const STATUS_STRING_EVIDENCE = new Set([
  "schema_version", "management_negative_proof", "identity_check_mode",
  "bound_management_row_identity",
]);

function safeKuaishouManagementViews(value,hostStateRoot) {
  const text=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/gu,' ').replace(/https?:\/\/\S+/g,'[URL]').slice(0,max):null;
  const classes=v=>typeof v==='string'&&/^[A-Za-z0-9_ -]{0,160}$/.test(v)?v:null;
  const tag=v=>typeof v==='string'&&/^[A-Z]{1,12}$/.test(v)?v:null;
  const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
  const attrs=v=>(Array.isArray(v)?v:[]).filter(s=>typeof s==='string'&&/^[a-z0-9_-]{1,80}$/.test(s)).slice(0,24);
  return (Array.isArray(value)?value:[]).slice(0,2).filter(v=>['BEFORE_FILTER','AFTER_FILTER','AFTER_FILTER_UNCERTAIN','AFTER_INITIAL_MATCH'].includes(v?.stage)).map(v=>{
    const s=v.snapshot??{};
    return {stage:v.stage,root_count:count(s.root_count),list_count:count(s.list_count),row_count:count(s.row_count),
      row_samples:(Array.isArray(s.row_samples)?s.row_samples:[]).slice(0,5).map(r=>({
        row_id:typeof r.row_id==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(r.row_id)?r.row_id:null,
        text:text(r.text,700),text_truncated:r.text_truncated===true||(typeof r.text==='string'&&r.text.length>700),
        classes:classes(r.classes),matches_needle:r.matches_needle===true,thumbnail_present:r.thumbnail_present===true,attribute_names:attrs(r.attribute_names)})),
      other_children:(Array.isArray(s.other_children)?s.other_children:[]).slice(0,8).map(n=>({
        tag:tag(n.tag),classes:classes(n.classes),child_count:count(n.child_count),text_length:count(n.text_length),text:text(n.text,100),
        attribute_names:attrs(n.attribute_names),child_tags:(Array.isArray(n.child_tags)?n.child_tags:[]).slice(0,8).map(c=>({tag:tag(c.tag),classes:classes(c.classes)}))})),
      screenshot_evidence:safeScreenshotReference(v.screenshot_evidence,hostStateRoot),
      screenshot_status:['CAPTURED','CAPTURE_FAILED','SNAPSHOT_UNAVAILABLE','CAPABILITY_MISSING','BLOCKED_SENSITIVE'].includes(v.screenshot_status)?v.screenshot_status:'SNAPSHOT_UNAVAILABLE',
      row_samples_are_untrusted_page_content:true,diagnostic_only:true,publication_or_retry_permission:false};
  });
}

function safeScreenshotReference(value, hostStateRoot) {
  const shot = plainOwnDataSnapshot(value);
  if (!shot || !HEX64.test(shot.sha256 ?? "") || typeof shot.label !== "string" ||
      typeof shot.observedAt !== "string") return null;
  const result = {
    label: shot.label.slice(0, 160),
    sha256: shot.sha256,
    observed_at: shot.observedAt,
  };
  if (typeof shot.path === "string" && isAbsolute(shot.path) && inside(hostStateRoot, resolve(shot.path))) {
    result.path = resolve(shot.path);
  }
  return result;
}

function safeObservedPageUrl(value) {
  if (typeof value !== "string" || value.length > 1_000 || CONTROL.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.origin !== PLATFORM_ORIGINS.douyin) return null;
    // Query strings and fragments can contain transient tokens, search copy, or
    // account context. Status receipts need only the fixed origin and route.
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function safeStatusInspection(value, hostStateRoot) {
  const raw = plainOwnDataSnapshot(value);
  if (!raw) return {
    decision: "UNRESOLVED",
    recovery_state: "UNRESOLVED",
    remote_effect: "UNKNOWN",
    evidence: {},
  };
  const rawEvidence = plainOwnDataSnapshot(raw.evidence);
  const evidence = {};
  if (rawEvidence) {
    if(rawEvidence.existing_draft_inspection) {
      const d=rawEvidence.existing_draft_inspection;
      evidence.existing_draft_inspection={
        status:typeof d.status==='string'&&/^[A-Z_]{1,64}$/.test(d.status)?d.status:'READ_UNCERTAIN',
        navigation_click_attempted:typeof d.navigation_click_attempted==='boolean'?d.navigation_click_attempted:null,
        page_path:['/creator-micro/content/upload','/creator-micro/content/post/video'].includes(d.page_path)?d.page_path:null,
        title_candidates:(Array.isArray(d.title_candidates)?d.title_candidates:[]).slice(0,4).filter(v=>typeof v==='string').map(v=>v.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,100)),
        description_candidates:(Array.isArray(d.description_candidates)?d.description_candidates:[]).slice(0,4).filter(v=>typeof v==='string').map(v=>v.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,2000)),
        videos:(Array.isArray(d.videos)?d.videos:[]).slice(0,4).map(v=>Object.fromEntries(['duration','width','height'].map(k=>[k,Number.isFinite(v?.[k])?v[k]:null]))),
        source_bytes_verified:false,publication_or_retry_permission:false,
      };
    }
    if(Array.isArray(rawEvidence.inspection_failures)) evidence.inspection_failures=rawEvidence.inspection_failures.slice(0,16)
      .filter(item=>['UPLOAD_SURFACE','MANAGEMENT_READ','CANONICAL_UPLOAD_READ','SURFACE_CONTRACT_MISMATCH'].includes(item?.stage))
      .map(item=>{
        const filterUnexhausted = item.stage === 'MANAGEMENT_READ' && item.filter_reason === 'RESULTS_NOT_EXHAUSTED';
        const lastFilterSample = filterUnexhausted && Array.isArray(item.filter_observations)
          ? plainOwnDataSnapshot(item.filter_observations.slice(0, 2).at(-1)) : null;
        const managementRead = filterUnexhausted ? plainOwnDataSnapshot(ownDataValue(item, 'management_read_observation')) : null;
        const accountIdentity = item.stage === 'MANAGEMENT_READ' ? plainOwnDataSnapshot(ownDataValue(item, 'account_identity')) : null;
        const accountChecks = plainOwnDataSnapshot(ownDataValue(accountIdentity, 'checks'));
        const accountShape = plainOwnDataSnapshot(ownDataValue(accountIdentity, 'label_structure'));
        let exhaustionDetail = 'UNKNOWN';
        if (lastFilterSample?.inputBound === true && lastFilterSample.listRootVerified === true &&
            lastFilterSample.empty === false && lastFilterSample.exhausted === false) {
          if (lastFilterSample.noMore === false) exhaustionDetail = 'END_MARKER_NOT_OBSERVED';
          else if (lastFilterSample.noMore === true && lastFilterSample.filteredRowsMatch === false &&
              Number.isSafeInteger(lastFilterSample.cardCount) && lastFilterSample.cardCount > 0 &&
              lastFilterSample.cardCount <= 1_000_000_000 && Number.isSafeInteger(lastFilterSample.matchingCardCount) &&
              lastFilterSample.matchingCardCount >= 0 && lastFilterSample.matchingCardCount < lastFilterSample.cardCount) {
            exhaustionDetail = 'END_MARKER_WITH_MIXED_RESULTS';
          }
        }
        return {stage:item.stage,error_type:['TypeError','ReferenceError','SyntaxError','Error','ContractMismatch'].includes(item.error_type)?item.error_type:'Error',
        ...(filterUnexhausted ? {filter_exhaustion_detail: exhaustionDetail} : {}),
        ...(accountIdentity ? {account_identity: {
          diagnostic_only:true, publication_or_retry_permission:false,
          reason:['HOME_URL_MISMATCH','BODY_TEXT_UNAVAILABLE','BODY_LIMIT_EXCEEDED','LOGIN_MARKER_PRESENT',
            'BODY_LABEL_NOT_UNIQUE','VISIBLE_LABEL_NOT_UNIQUE','VALUE_NOT_DD','VALUE_NOT_VISIBLE','VALUE_ASSOCIATION_INVALID',
            'ID_FORMAT_INVALID','ID_MISMATCH','HOME_URL_CHANGED','LOGIN_MARKER_VISIBLE','EVALUATE_UNAVAILABLE','IDENTITY_FIELD_READ']
            .includes(accountIdentity.reason) ? accountIdentity.reason : null,
          ...(['loading','interactive','complete'].includes(accountIdentity.document_ready_state) ? {document_ready_state:accountIdentity.document_ready_state} : {}),
          ...(['0','1','2+'].includes(accountIdentity.body_label_count) ? {body_label_count:accountIdentity.body_label_count} : {}),
          checks:Object.fromEntries(['home_url_matches','body_present','body_text_available','body_text_empty','body_within_limit','login_marker','body_label_unique',
            'visible_label_unique','value_is_dd','value_visible','value_association_valid','id_format_valid','id_matches',
            'current_home_url_matches','visible_login_marker']
            .filter(key=>typeof accountChecks?.[key]==='boolean').map(key=>[key,accountChecks[key]])),
          ...(accountShape ? {label_structure:{
            ...(typeof accountShape.scan_complete === 'boolean' ? {scan_complete:accountShape.scan_complete} : {}),
            ...Object.fromEntries(['scanned_nodes','strict_dt_nodes','strict_visible_labels','label_nodes']
              .filter(key=>Number.isSafeInteger(accountShape[key]) && accountShape[key]>=0 && accountShape[key]<=2000)
              .map(key=>[key,accountShape[key]])),
            candidates:(Array.isArray(accountShape.candidates)?accountShape.candidates:[]).slice(0,8)
              .map(value=>plainOwnDataSnapshot(value)).filter(Boolean).map(value=>({
                ...Object.fromEntries(['tag','parent_tag','ancestor_tag','next_tag'].map(key=>[key,
                  ['DL','DT','DD','DIV','SPAN','LABEL','P','LI','UL','SECTION','BODY','TD','TH','A','STRONG','B','OTHER'].includes(value[key])?value[key]:null])),
                ...Object.fromEntries(['exact_label','matches_dt_selector','visible','next_is_dd','next_visible','direct_inline_format','whole_cell_inline_format','direct_matches_cell','direct_id_matches']
                  .filter(key=>typeof value[key]==='boolean'||key==='next_visible'&&value[key]===null).map(key=>[key,value[key]]))
              }))
          }} : {})
        }} : {}),
        ...(managementRead ? {management_read_observation: {
          scope: 'LAST_MANAGEMENT_SAMPLE', diagnostic_only: true, publication_or_retry_permission: false,
          ...Object.fromEntries([
            ...['rowsTruncated','readinessKnown','listRootVerified','rowsScopedToList','listReady',
              'loadingVisible','loginBlocked','operatorBlocked','errorVisible','matchingRowLatched']
              .filter(key => typeof managementRead[key] === 'boolean').map(key => [key, managementRead[key]]),
            ...['rowCount','matchingRowCount','rawVisibleRowCount']
              .filter(key => Number.isSafeInteger(managementRead[key]) && managementRead[key] >= 0 && managementRead[key] <= 1_000_000_000)
              .map(key => [key, managementRead[key]])
          ]),
          ...(['MATCH_LATCHED','BLOCKED','UNKNOWN','FILTERED_EMPTY_STABLE','FILTERED_NON_TARGET_ROWS_EXHAUSTED_STABLE',
            'EXPLICIT_EMPTY_STABLE','NON_TARGET_ROWS_STABLE'].includes(managementRead.proofKind) ? {proofKind: managementRead.proofKind} : {})
        }} : {}),
        ...(['INPUT_CENSUS_INVALID','INPUT_AMBIGUOUS','INPUT_NOT_READY','LIVE_INPUT_NOT_UNIQUE','INPUT_PREFIX_DRIFT','COMPLETED_INPUT_DRIFT',
          'SEARCH_ICON_NOT_UNIQUE','SEARCH_ICON_NOT_VISIBLE','SEARCH_ACTION_ERROR','REBOUND_INPUT_NOT_UNIQUE','REBOUND_QUERY_DRIFT','RESULTS_NOT_EXHAUSTED'].includes(item.filter_reason)
          ?{filter_reason:item.filter_reason}:{}),
        ...(item.stage === 'MANAGEMENT_READ' && item.filter_reason === 'RESULTS_NOT_EXHAUSTED' && Array.isArray(item.filter_observations)
          ? { filter_observations: item.filter_observations.slice(0, 2).map(value => {
              const sample = plainOwnDataSnapshot(value);
              return Object.fromEntries([
              ...['inputBound','listRootVerified','exhausted','empty','noMore','filteredRowsMatch','scrollAttempted','evaluationFailed']
                .filter(key => typeof sample?.[key] === 'boolean').map(key => [key, sample[key]]),
              ...['sample','inputCount','shellCount','scrollCount','cardCount','matchingCardCount','scrollTop','scrollHeight','clientHeight',
                'documentScrollTop','documentScrollHeight','documentClientHeight']
                .filter(key => Number.isFinite(sample?.[key]) && sample[key] >= 0 && sample[key] <= 1_000_000_000)
                .map(key => [key, sample[key]])
            ]);
            }) } : {}),
        source_locations:(Array.isArray(item.source_locations)?item.source_locations:[]).filter(s=>/^(?:cdp-session|douyin)\.js:\d+:\d+$/.test(s)).slice(0,6)};
      });
    for (const key of STATUS_BOOLEAN_EVIDENCE) {
      if (typeof rawEvidence[key] === "boolean") evidence[key] = rawEvidence[key];
    }
    for (const key of STATUS_INTEGER_EVIDENCE) {
      if (Number.isSafeInteger(rawEvidence[key]) && rawEvidence[key] >= 0) evidence[key] = rawEvidence[key];
    }
    for (const key of STATUS_STRING_EVIDENCE) {
      if (typeof rawEvidence[key] === "string" && rawEvidence[key].length <= 200 && !CONTROL.test(rawEvidence[key])) {
        evidence[key] = rawEvidence[key];
      }
    }
    if (Array.isArray(rawEvidence.screenshot_digests)) {
      evidence.screenshot_digests = [...new Set(rawEvidence.screenshot_digests.filter((item) => HEX64.test(item)))].slice(0, 64);
    }
    if (Array.isArray(rawEvidence.screenshot_evidence)) {
      evidence.screenshot_evidence = rawEvidence.screenshot_evidence
        .map((item) => safeScreenshotReference(item, hostStateRoot))
        .filter(Boolean)
        .slice(0, 64);
    }
    if (Array.isArray(rawEvidence.observed_page_urls)) {
      evidence.observed_page_urls = [...new Set(rawEvidence.observed_page_urls
        .map((item) => safeObservedPageUrl(item))
        .filter(Boolean))].slice(0, 64);
    }
  }
  const decision = STATUS_DECISIONS.has(raw.decision) ? raw.decision : "UNRESOLVED";
  const recoveryState = STATUS_RECOVERY_STATES.has(raw.recoveryState)
    ? raw.recoveryState
    : (STATUS_RECOVERY_STATES.has(raw.recovery_state) ? raw.recovery_state : "UNRESOLVED");
  const remoteEffect = STATUS_REMOTE_EFFECTS.has(raw.remoteEffect)
    ? raw.remoteEffect
    : (STATUS_REMOTE_EFFECTS.has(raw.remote_effect) ? raw.remote_effect : "UNKNOWN");
  return { decision, recovery_state: recoveryState, remote_effect: remoteEffect, evidence };
}

function statusFromInspection(inspection, managementBinding) {
  const state = inspection.recovery_state;
  const evidence = inspection?.evidence ?? {};
  const coherentManagementRead = inspection?.decision === "REMOTE_EFFECT_PRESENT" &&
    inspection?.remote_effect === "PRESENT" && evidence.complete === true &&
    evidence.session_verified === true && evidence.operator_verified === true &&
    evidence.identity_check_mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT &&
    evidence.management_matching_rows === 1;
  const bound = managementBinding !== null &&
    coherentManagementRead && evidence.management_binding_provided === true &&
    evidence.management_binding_verified === true && evidence.bound_management_rows === 1 &&
    evidence.bound_management_row_identity === managementBinding.rowIdentity;
  if (state === "MANAGEMENT_PUBLISHED") return bound ? "PUBLISHED_VERIFIED" : "REMOTE_EFFECT_PRESENT";
  if (state === "MANAGEMENT_UNDER_REVIEW") return bound ? "SUBMITTED_UNDER_REVIEW" : "REMOTE_EFFECT_PRESENT";
  if (state === "MANAGEMENT_REJECTED") return bound ? "PLATFORM_REJECTED" : "REMOTE_EFFECT_PRESENT";
  if (state === "MANAGEMENT_DRAFT" || state === "MANAGEMENT_EFFECT_PRESENT" || state === "COMPOSE_READY") {
    return "REMOTE_EFFECT_PRESENT";
  }
  if (state === "UPLOAD_ACTIVE") return "UPLOAD_ACTIVE";
  if (state === "UPLOAD_FAILED_CONFIRMED_CANDIDATE") return "UPLOAD_FAILED_CONFIRMED";
  if (state === "NO_VISIBLE_REMOTE_RESULT") return "NO_VISIBLE_REMOTE_RESULT";
  return "UNRESOLVED";
}

function shouldRetryIncompleteStatusInspection(inspection) {
  return inspection?.decision === "UNRESOLVED" &&
    inspection?.recovery_state === "UNRESOLVED" &&
    inspection?.remote_effect === "UNKNOWN" &&
    inspection?.evidence?.complete === false;
}

function safeManagementRow(value) {
  const row = plainOwnDataSnapshot(value);
  if (!row) return null;
  const result = {};
  for (const key of [
    "rowKey", "title", "description", "statusText", "publishedAtText", "thumbnailToken", "hrefPath", "text", "status",
  ]) {
    if (typeof row[key] === "string" && row[key].length <= 1_200 && !CONTROL.test(row[key])) result[key] = row[key];
  }
  if (HEX64.test(row.digest ?? "")) result.digest = row.digest;
  if (Number.isSafeInteger(row.index) && row.index >= 0 && row.index <= 100_000) result.index = row.index;
  // Only-me rows (round 3): the row's own privacy mark and how many status nodes it has.
  if (typeof row.privacyText === "string" && row.privacyText.length <= 40 && !CONTROL.test(row.privacyText)) result.privacyText = row.privacyText;
  if (Number.isSafeInteger(row.statusNodeCount) && row.statusNodeCount >= 0 && row.statusNodeCount <= 1_000) result.statusNodeCount = row.statusNodeCount;
  if (typeof row.thumbnailPresent === "boolean") result.thumbnailPresent = row.thumbnailPresent;
  return Object.keys(result).length > 0 ? result : null;
}

function safeCoverEvidence(platform, sealedAssets, upload, submission = null) {
  const requiredRoles = getPlatformRegistration(platform)?.coverRoles ?? [];
  const singlePortrait = requiredRoles.length === 1 && requiredRoles[0] === "portrait_3_4";
  const uploaded = plainOwnDataSnapshot(upload);
  const submitted = plainOwnDataSnapshot(submission);
  const assets = plainOwnDataSnapshot(sealedAssets);
  const covers = plainOwnDataSnapshot(assets?.covers);
  const portrait = plainOwnDataSnapshot(covers?.portrait_3_4);
  const landscape = plainOwnDataSnapshot(covers?.landscape_4_3);
  const resumeState = plainOwnDataSnapshot(uploaded?.resumeState);
  const previewDigest = platform === "douyin"
    ? (uploaded?.coverPreviewDigest ?? resumeState?.applied_cover_preview_sha256)
    : uploaded?.custom_cover_preview_digest;
  const composeBound = platform === "douyin"
    ? uploaded?.dualCoversBound === true || (
      HEX64.test(resumeState?.portrait_cover_file_binding_sha256 ?? "") &&
      HEX64.test(resumeState?.landscape_cover_file_binding_sha256 ?? "")
    )
    : singlePortrait && uploaded?.custom_cover_bound === true;
  const defaultPreviewReplaced = platform === "douyin"
    ? uploaded?.coverDefaultPreviewsReplaced === true || (
      resumeState?.initial_cover_preview_status === "EXPLICIT_EMPTY" ||
      resumeState?.initial_cover_preview_status === "VERIFIED" &&
      HEX64.test(resumeState?.initial_portrait_cover_preview_sha256 ?? "") &&
      HEX64.test(resumeState?.initial_landscape_cover_preview_sha256 ?? "") &&
      HEX64.test(resumeState?.portrait_cover_preview_sha256 ?? "") &&
      HEX64.test(resumeState?.landscape_cover_preview_sha256 ?? "") &&
      (resumeState.initial_portrait_cover_preview_sha256 !== resumeState.portrait_cover_preview_sha256 ||
       resumeState.initial_landscape_cover_preview_sha256 !== resumeState.landscape_cover_preview_sha256)
    )
    : singlePortrait && uploaded?.custom_cover_default_preview_replaced === true;
  const managementThumbnailPresent = submitted?.managementThumbnailPresent === true ||
    plainOwnDataSnapshot(submitted?.managementRow)?.thumbnailPresent === true;
  return {
    schema_version: "baishang-cover-execution-evidence.v1",
    required_roles: [...requiredRoles],
    requested_cover_sha256: {
      portrait_3_4: HEX64.test(portrait?.sha256 ?? "") ? portrait.sha256 : null,
      landscape_4_3: requiredRoles.includes("landscape_4_3") && HEX64.test(landscape?.sha256 ?? "")
        ? landscape.sha256
        : null,
    },
    compose_custom_cover_bound: composeBound,
    default_preview_replaced: defaultPreviewReplaced,
    ...(platform==='kuaishou'?{compose_applied_cover_retained:uploaded?.custom_cover_bound===true &&
      ['OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW','ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW'].includes(uploaded?.cover_preview_scope) && HEX64.test(previewDigest??'')}:{}),
    compose_source_render_verified: platform==='wechat_channels' && uploaded?.custom_cover_source_render_verified===true &&
      resumeState?.schema_version==='wechat-compose-resume-state.v5-applied-render-proof' &&
      resumeState.cover_sha256===portrait?.sha256 && HEX64.test(resumeState.cover_file_binding_sha256??'') &&
      resumeState.initial_cover_preview_sha256===resumeState.applied_cover_preview_sha256 &&
      resumeState.selected_cover_preview_sha256===resumeState.applied_cover_preview_sha256 &&
      resumeState.applied_cover_preview_sha256===previewDigest,
    compose_preview_sha256: HEX64.test(previewDigest ?? "") ? previewDigest : null,
    management_thumbnail_present: managementThumbnailPresent,
    // The management thumbnail is a platform rendition. Until a pixel or
    // asset-identity matcher binds it to the sealed source, presence alone is
    // not proof that the published custom cover is the requested image.
    published_custom_cover_verified: false,
  };
}

const FINAL_MANAGEMENT_STATUSES = new Set(["PUBLISHED", "UNDER_REVIEW", "REJECTED"]);
const FINAL_MANAGEMENT_EVIDENCE_SCHEMA = "baishang-final-management-row-evidence.v1";
const FINAL_MANAGEMENT_EVIDENCE_KEYS = Object.freeze([
  "schema_version", "platform", "row_identity", "row_digest", "management_status", "thumbnail_present",
  "published_at_text",
]);

function safeManagementRowIdentity(value) {
  if (typeof value !== "string" || value.length > 600 || CONTROL.test(value) ||
      !/^(?:href|key|composite):.+/u.test(value)) return null;
  return value;
}

// Chat B's only-me rule (douyinPrivateRowListed): on Douyin's list a 仅自己可见
// work has its own 私密 mark on the cover and no status node at all. Accepted only
// for the submit of an only-me plan; a public plan never gets a published status
// from it, and a row with any status node or status text is judged as usual.
function privateOnlyMeRowListed(row) {
  return (typeof row?.statusText !== "string" || row.statusText.trim() === "") && row?.statusNodeCount === 0 &&
    /^(?:仅自己可见|私密)$/u.test(typeof row?.privacyText === "string" ? row.privacyText.trim() : "");
}

function boundedManagementRowStatus(row, { onlySelf = false } = {}) {
  if (FINAL_MANAGEMENT_STATUSES.has(row?.status)) return row.status;
  if (FINAL_MANAGEMENT_STATUSES.has(row?.statusText)) return row.statusText;
  if (onlySelf === true && privateOnlyMeRowListed(row)) return "PUBLISHED";
  if (typeof row?.statusText !== "string" || !row.statusText ||
      row.title?.includes(row.statusText) || row.description?.includes(row.statusText)) return "UNKNOWN";
  if (/^(?:审核未通过|发布失败|已下架|违规)$/u.test(row.statusText)) return "REJECTED";
  if (/^(?:已发布|已发表|发布成功)$/u.test(row.statusText)) return "PUBLISHED";
  if (/^(?:审核中|处理中|待审核|原创审核中)$/u.test(row.statusText)) return "UNDER_REVIEW";
  return "UNKNOWN";
}

function validClock(hour, minute, second = "0") {
  return Number(hour) >= 0 && Number(hour) <= 23 && Number(minute) >= 0 && Number(minute) <= 59 &&
    Number(second) >= 0 && Number(second) <= 59;
}

function validMonthDay(year, month, day) {
  const numericYear = year === null ? 2000 : Number(year);
  const numericMonth = Number(month);
  const numericDay = Number(day);
  if (!Number.isInteger(numericYear) || numericYear < 2000 || numericYear > 2999 ||
      !Number.isInteger(numericMonth) || !Number.isInteger(numericDay)) return false;
  const instant = new Date(Date.UTC(numericYear, numericMonth - 1, numericDay));
  return instant.getUTCFullYear() === numericYear && instant.getUTCMonth() === numericMonth - 1 &&
    instant.getUTCDate() === numericDay;
}

function safePublishedAtText(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 120 || CONTROL.test(value) ||
      value.trim() !== value) return null;
  if (value === "刚刚" || /^\d{1,3}(?:秒|分钟|小时|天)前$/u.test(value)) return value;
  let match = /^(?:今天|昨日|昨天)(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) return match[1] === undefined || validClock(match[1], match[2], match[3]) ? value : null;
  match = /^(\d{4})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) {
    return validMonthDay(match[1], match[2], match[3]) &&
      (match[4] === undefined || validClock(match[4], match[5], match[6])) ? value : null;
  }
  match = /^(\d{1,2})(?:[-/]|月)(\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) {
    return validMonthDay(null, match[1], match[2]) &&
      (match[3] === undefined || validClock(match[3], match[4], match[5])) ? value : null;
  }
  return null;
}

function finalManagementRowDigest(platform, rowIdentity, managementStatus, publishedAtText) {
  return bytesDigest(Buffer.from(JSON.stringify([
    FINAL_MANAGEMENT_EVIDENCE_SCHEMA,
    platform,
    rowIdentity,
    managementStatus,
    true,
    publishedAtText,
  ]), "utf8"));
}

function managementIdentityMatchesRow(identity, row) {
  if (identity.startsWith("key:")) return row.rowKey === identity.slice(4);
  if (identity.startsWith("href:")) return row.hrefPath === identity.slice(5);
  if (!identity.startsWith("composite:") || !HEX64.test(identity.slice(10))) return false;
  const title = typeof row.title === "string" ? row.title : "";
  const description = typeof row.description === "string" ? row.description : "";
  const publishedAtText = typeof row.publishedAtText === "string" ? row.publishedAtText : "";
  const thumbnailToken = typeof row.thumbnailToken === "string" ? row.thumbnailToken : "";
  if ((!title && !description) || !publishedAtText || !thumbnailToken) return false;
  return bytesDigest(Buffer.from(JSON.stringify([
    title, description, publishedAtText, thumbnailToken,
  ]), "utf8")) === identity.slice(10);
}

function safeStructuredManagementEvidence(value, expected) {
  const evidence = plainOwnDataSnapshot(value);
  if (!evidence || Object.keys(evidence).length !== FINAL_MANAGEMENT_EVIDENCE_KEYS.length ||
      !FINAL_MANAGEMENT_EVIDENCE_KEYS.every((key) => Object.hasOwn(evidence, key)) ||
      evidence.schema_version !== FINAL_MANAGEMENT_EVIDENCE_SCHEMA ||
      evidence.platform !== expected.platform || evidence.row_identity !== expected.rowIdentity ||
      evidence.row_digest !== expected.row.digest || evidence.management_status !== expected.managementStatus ||
      evidence.thumbnail_present !== true || evidence.published_at_text !== expected.publishedAtText ||
      !HEX64.test(evidence.row_digest ?? "") || evidence.row_digest !== finalManagementRowDigest(
        expected.platform,
        expected.rowIdentity,
        expected.managementStatus,
        expected.publishedAtText,
      )) return null;
  return Object.fromEntries(FINAL_MANAGEMENT_EVIDENCE_KEYS.map((key) => [key, evidence[key]]));
}

function completeCoverEvidence(platform, evidence) {
  if (evidence?.compose_custom_cover_bound !== true || !(evidence.default_preview_replaced === true ||
      platform==='wechat_channels'&&evidence.compose_source_render_verified===true ||
      platform==='kuaishou'&&evidence.compose_applied_cover_retained===true) ||
      evidence.management_thumbnail_present !== true || !HEX64.test(evidence.compose_preview_sha256 ?? "") ||
      !HEX64.test(evidence.requested_cover_sha256?.portrait_3_4 ?? "")) return false;
  if (platform === "douyin") {
    return evidence.required_roles.length === 2 && evidence.required_roles[0] === "portrait_3_4" &&
      evidence.required_roles[1] === "landscape_4_3" &&
      HEX64.test(evidence.requested_cover_sha256?.landscape_4_3 ?? "");
  }
  const roles = getPlatformRegistration(platform)?.coverRoles;
  return roles?.length === 1 && roles[0] === "portrait_3_4" &&
    evidence.required_roles.length === 1 && evidence.required_roles[0] === "portrait_3_4" &&
    evidence.requested_cover_sha256?.landscape_4_3 === null;
}

// A visible management row is a separate proof scope, not a fabricated
// platform identifier or a claim of source-byte/pixel equality.
export function validateVisibleManagementEvidence(value, { platform, workMatchText, source, now = Date.now() } = {}) {
  const e = plainOwnDataSnapshot(value);
  const registration = getPlatformRegistration(platform);
  const clean = v => typeof v === 'string' ? v.normalize('NFKC').replace(/\s+/gu,' ').trim() : '';
  const processing = e?.proof_scope === 'SUBMITTED_PROCESSING_ROW';
  if (!e || e.schema_version !== 'baishang-visible-management-evidence.v1' ||
      e.platform !== platform || !registration || (!processing && e.proof_scope !== 'VISIBLE_MANAGEMENT_ROW') ||
      e.row_identity !== null || e.match_count !== 1 || e.thumbnail_present !== true ||
      !['PUBLISHED','UNDER_REVIEW','REJECTED','UNKNOWN'].includes(e.management_status) ||
      e.source !== source || !['STATUS_READ','POST_SUBMIT'].includes(source) ||
      typeof e.row_text !== 'string' || e.row_text.length > 12000 || CONTROL.test(e.row_text) ||
      !clean(workMatchText) || clean(e.work_match_text) !== clean(workMatchText) || !clean(e.row_text).includes(clean(workMatchText)) ||
      !HEX64.test(e.row_text_sha256 ?? '') || bytesDigest(Buffer.from(e.row_text,'utf8')) !== e.row_text_sha256 ||
      e.page_url !== registration.origin + registration.managementPath ||
      typeof e.observed_at !== 'string' || !Number.isFinite(Date.parse(e.observed_at)) ||
      Date.parse(e.observed_at) > now + 5000 || now - Date.parse(e.observed_at) > 120000) return null;
  if (processing) {
    if (!['douyin','wechat_channels','kuaishou'].includes(platform) || (source !== 'POST_SUBMIT'&&platform!=='kuaishou') || e.management_status !== 'UNDER_REVIEW' ||
        e.published_at_text !== null || e.published_at_candidate_count !== 0) return null;
  } else if (e.published_at_candidate_count !== 1 || safePublishedAtText(e.published_at_text) === null) return null;
  let correlation = null;
  if (source === 'POST_SUBMIT') {
    const c = plainOwnDataSnapshot(e.submission_correlation);
    if (!c || typeof c.submitted_at !== 'string' || !Number.isFinite(Date.parse(c.submitted_at)) ||
        c.baseline_match_count !== 0 || c.baseline_negative_proof !== true || c.timestamp_matches_submission !== !processing ||
        Date.parse(c.submitted_at) > Date.parse(e.observed_at) + 1000 ||
        Date.parse(e.observed_at) - Date.parse(c.submitted_at) > 120000) return null;
    if (processing && (c.click_confirmed !== true || c.baseline_inspection_complete !== true || c.post_submit_inspection_complete !== true)) return null;
    correlation = { submitted_at:c.submitted_at, baseline_match_count:0, baseline_negative_proof:true, timestamp_matches_submission:!processing,
      ...(processing ? { click_confirmed:true, baseline_inspection_complete:true, post_submit_inspection_complete:true } : {}) };
  } else if (e.submission_correlation !== null) return null;
  return { schema_version:e.schema_version, platform, proof_scope:e.proof_scope, row_identity:null,
    management_status:e.management_status, work_match_text:e.work_match_text, row_text:e.row_text,
    row_text_sha256:e.row_text_sha256, thumbnail_present:true, published_at_text:e.published_at_text,
    published_at_candidate_count:processing ? 0 : 1, observed_at:e.observed_at, page_url:e.page_url, match_count:1, source,
    submission_correlation:correlation };
}

function visibleEvidenceStatus(e) {
  return e?.proof_scope === 'SUBMITTED_PROCESSING_ROW' ? 'SUBMITTED_PROCESSING'
    : e?.management_status === 'PUBLISHED' ? 'PUBLISHED_VERIFIED'
    : e?.management_status === 'UNDER_REVIEW' ? 'SUBMITTED_UNDER_REVIEW'
    : e?.management_status === 'REJECTED' ? 'PLATFORM_REJECTED'
    : e ? 'SUBMITTED_PRESENT' : null;
}

function visibleSubmissionEnvelope(platform, submission, sealedAssets, upload, workMatchText, now) {
  const evidence = validateVisibleManagementEvidence(submission?.visibleManagementEvidence,
    { platform, workMatchText, source:'POST_SUBMIT', now });
  if (!evidence || (evidence.management_status !== 'REJECTED' && submission?.accepted !== true)) return null;
  const coverEvidence = safeCoverEvidence(platform,sealedAssets,upload,submission);
  const processing = evidence.proof_scope === 'SUBMITTED_PROCESSING_ROW';
  if (processing && !completeCoverEvidence(platform, coverEvidence)) return null;
  return { managementStatus:evidence.management_status, managementRow:null, managementRowIdentity:null,
    managementEvidence:null, visibleManagementEvidence:evidence,
    coverEvidence, ...(processing ? { processing:true } : {}),
    platformRejected:evidence.management_status === 'REJECTED' };
}

function safeFinalManagementEnvelope(platform, submissionValue, sealedAssets, upload, _hostStateRoot = null, { onlySelf = false } = {}) {
  const submission = plainOwnDataSnapshot(submissionValue);
  if (!submission) return null;
  const statusCandidates = [submission.managementStatus, submission.platformState]
    .filter((value) => typeof value === "string");
  if (statusCandidates.length === 0 || new Set(statusCandidates).size !== 1) return null;
  const managementStatus = statusCandidates[0];
  if (!FINAL_MANAGEMENT_STATUSES.has(managementStatus) ||
      (managementStatus !== "REJECTED" && submission.accepted !== true)) return null;
  const rowIdentity = safeManagementRowIdentity(submission.managementRowIdentity);
  const row = safeManagementRow(submission.managementRow);
  const publishedAtText = safePublishedAtText(row?.publishedAtText);
  if (rowIdentity === null || row === null || row.thumbnailPresent !== true ||
      publishedAtText === null || row.digest !== finalManagementRowDigest(
        platform,
        rowIdentity,
        managementStatus,
        publishedAtText,
      ) || !managementIdentityMatchesRow(rowIdentity, row) ||
      boundedManagementRowStatus(row, { onlySelf: onlySelf === true && platform === "douyin" }) !== managementStatus) return null;
  const structuredEvidence = safeStructuredManagementEvidence(submission.managementEvidence, {
    platform,
    rowIdentity,
    row,
    managementStatus,
    publishedAtText,
  });
  if (structuredEvidence === null) return null;
  const coverEvidence = safeCoverEvidence(platform, sealedAssets, upload, submission);
  if (!completeCoverEvidence(platform, coverEvidence)) return null;
  return Object.freeze({
    managementStatus,
    managementRow: row,
    managementRowIdentity: rowIdentity,
    managementEvidence: structuredEvidence,
    coverEvidence,
    platformRejected: managementStatus === "REJECTED",
  });
}

export function validateFinalManagementEnvelope({
  platform,
  submission,
  sealedAssets,
  upload,
  onlySelf = false,
} = {}) {
  if (!Object.hasOwn(PLATFORM_ORIGINS, platform)) return null;
  return safeFinalManagementEnvelope(platform, submission, sealedAssets, upload, null, { onlySelf });
}

// Round 3: which selector-map strategy matched each target (chat B's rt.evidence()),
// kept in the receipt as a bounded projection: map version and SHA-256, then per
// step and target only {index, kind, count}. Anything else is dropped.
const SELECTOR_STRATEGY_KINDS = new Set(["role", "label", "attr", "text", "partial_class", "hashed_class"]);
const SELECTOR_NAME = /^[a-z][a-z0-9_]{0,63}$/u;
export function safeSelectorStrategies(value) {
  const evidence = plainOwnDataSnapshot(value);
  if (!evidence || typeof evidence.map_version !== "string" || !/^[a-z_]{1,40}\.v\d{1,4}$/u.test(evidence.map_version) ||
      !HEX64.test(evidence.map_sha256 ?? "")) return null;
  const stepsIn = plainOwnDataSnapshot(evidence.steps) ?? {};
  const steps = {};
  for (const [step, targetsValue] of Object.entries(stepsIn).slice(0, 64)) {
    const targets = plainOwnDataSnapshot(targetsValue);
    if (!SELECTOR_NAME.test(step) || !targets) continue;
    const kept = {};
    for (const [target, usedValue] of Object.entries(targets).slice(0, 64)) {
      const used = plainOwnDataSnapshot(usedValue);
      if (!SELECTOR_NAME.test(target) || !used) continue;
      const matched = Number.isSafeInteger(used.index) && used.index >= 0 && used.index < 64 && SELECTOR_STRATEGY_KINDS.has(used.kind);
      kept[target] = { index: matched ? used.index : null, kind: matched ? used.kind : null,
        count: Number.isSafeInteger(used.count) && used.count >= 0 && used.count <= 10_000 ? used.count : null };
    }
    if (Object.keys(kept).length) steps[step] = kept;
  }
  return { map_version: evidence.map_version, map_sha256: evidence.map_sha256, steps };
}

function boundedInteger(value, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

// Round 5 (A6): chat B's douyin-preview-media-diagnostic.v1 (round 6, lib/adapters/douyin.js),
// rebuilt from fixed keys only: unknown keys are dropped, arrays keep at most 10
// entries, and request URLs keep only origin and path (no query or fragment).
const PREVIEW_DIAGNOSTIC_ENTRIES = 10;
function safePreviewMediaDiagnostic(value) {
  if (value.submit_attempted !== false) return null;
  const count = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max ? v : null;
  // Nested values are read as plain own data only (no getters, no proxies).
  const v = plainOwnDataSnapshot(value.video);
  const video = v ? {
    video_count: count(v.video_count, 1000), visible_video_count: count(v.visible_video_count, 1000),
    ready_state: count(v.ready_state, 4), network_state: count(v.network_state, 3),
    media_error_code: count(v.media_error_code, 4),
    has_source: typeof v.has_source === 'boolean' ? v.has_source : null } : null;
  const originAndPath = raw => {
    try {
      const url = new URL(String(raw));
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
      return `${url.origin}${url.pathname}`.slice(0, 240);
    } catch { return null; }
  };
  const entry = raw => {
    const e = plainOwnDataSnapshot(raw);
    if (!e || !['requestfailed', 'response'].includes(e.kind)) return null;
    const out = { kind: e.kind,
      resource_type: typeof e.resource_type === 'string' && /^[a-z]{1,20}$/u.test(e.resource_type) ? e.resource_type : null,
      method: typeof e.method === 'string' && /^[A-Z]{1,10}$/u.test(e.method) ? e.method : null,
      url: originAndPath(e.url) };
    if (e.kind === 'response') out.status = Number.isSafeInteger(e.status) && e.status >= 100 && e.status <= 599 ? e.status : null;
    else out.error_text = typeof e.error_text === 'string' && /^net::ERR_[A-Z0-9_]{1,60}$/u.test(e.error_text) ? e.error_text : null;
    out.at = typeof e.at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(e.at) ? e.at : null;
    return out;
  };
  const list = value.network_errors;
  const errors = Array.isArray(list) && !utilTypes.isProxy(list)
    ? Array.from({ length: Math.min(list.length, PREVIEW_DIAGNOSTIC_ENTRIES) }, (_, i) => Object.getOwnPropertyDescriptor(list, i))
      .map(d => (d && Object.hasOwn(d, 'value') ? entry(d.value) : null)).filter(Boolean) : [];
  return { schema_version: 'douyin-preview-media-diagnostic.v1', wait_ms: count(value.wait_ms, 600_000), submit_attempted: false,
    video, network_error_count: count(value.network_error_count, 1_000_000), network_errors: errors };
}

function safeAdapterReceiptDiagnostic(error, operationCode, expected = {}) {
  const value = plainOwnDataSnapshot(ownDataValue(error, "receiptDiagnostic"));
  if(expected.platform==='kuaishou'&&isRecord(value)&&value.schema_version==='kuaishou-before-file-diagnostic.v1') {
    const keys=['schema_version','stage','resuming_bound','action_page_created','file_selection_attempted',
      'upload_started','submit_attempted','source_video_sha256','source_video_byte_size'];
    if(operationCode!=='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN'||!exactDiagnosticKeys(value,keys)||
      value.stage!=='INITIAL_MANAGEMENT_READ'||keys.slice(2,7).some(k=>value[k]!==false)||
      value.source_video_sha256!==expected.video?.sha256||value.source_video_byte_size!==expected.video?.byteSize)return null;
    return Object.fromEntries(keys.map(k=>[k,value[k]]));
  }
  if(expected.platform==='douyin'&&isRecord(value)&&value.schema_version==='douyin-preview-media-diagnostic.v1')
    return operationCode==='DOUYIN_PREVIEW_MEDIA_TIMEOUT'?safePreviewMediaDiagnostic(value):null;
  if(expected.platform==='douyin'&&isRecord(value)&&value.schema_version==='douyin-compose-stage-diagnostic.v1') {
    const keys=['schema_version','stage','substage','resuming_bound','video_file_selection_attempted',
      'cover_file_selection_attempted','compose_mutation_attempted','safe_reason'];
    const reasons={VIDEO_PREVIEW_READY:'VIDEO_PREVIEW_UNAVAILABLE',VIDEO_BINDING:'VIDEO_BINDING_UNVERIFIED',
      COVER_DONE:'COVER_CONFIRMATION_UNCERTAIN',COVER_QUALITY_WAIT:'COVER_QUALITY_UNCONFIRMED',
      COVER_PREVIEW_BINDING:'COVER_PREVIEW_UNVERIFIED',null:'BOUND_COMPOSE_UNVERIFIED'};
    if(!exactDiagnosticKeys(value,keys)||!['BOUND_COMPOSE_PROOF','COVER_QUALITY'].includes(value.stage)||
      !(value.substage===null||typeof value.substage==='string'&&value.substage!=='null')||
      !Object.hasOwn(reasons,String(value.substage))||value.safe_reason!==reasons[String(value.substage)]||
      (value.stage==='COVER_QUALITY'?!['COVER_DONE','COVER_QUALITY_WAIT','COVER_PREVIEW_BINDING'].includes(value.substage):
        ![null,'VIDEO_PREVIEW_READY','VIDEO_BINDING'].includes(value.substage))||
      keys.slice(3,7).some(k=>typeof value[k]!=='boolean'))return null;
    return Object.fromEntries(keys.map(k=>[k,value[k]]));
  }
  if (expected.platform === "wechat_channels") {
    if (isRecord(value) && value.schema_version === 'wechat-before-file-diagnostic.v1') {
      const keys = ['schema_version', 'stage', 'resuming_bound', 'file_selection_attempted', 'upload_started', 'submit_attempted'];
      if (ownDataValue(error, 'outcome') !== 'DEFINITIVE_NOT_APPLIED' || !exactDiagnosticKeys(value, keys) ||
          value.stage !== 'BEFORE_FILE_SELECTION' || keys.slice(2).some(key => value[key] !== false)) return null;
      return Object.fromEntries(keys.map(key => [key, value[key]]));
    }
    if(isRecord(value)&&value.schema_version==='wechat-compose-execution-diagnostic.v1') {
      const keys=['schema_version','stage','error_class','source_file','source_line','source_column'];
      const sourceAbsent=value.source_file===null&&value.source_line===null&&value.source_column===null;
      if(operationCode!=='WECHAT_UPLOAD_CALL_UNCERTAIN'||!exactDiagnosticKeys(value,keys)||
        !['VIDEO_BINDING','VIDEO_READY','FIELDS','COVER_BASELINE','COVER_EDIT','COVER_FILE_SELECTION','COVER_FINALIZATION'].includes(value.stage)||
        !['Error','TypeError','ReferenceError','SyntaxError','RangeError','TimeoutError','AbortError','OTHER'].includes(value.error_class)||
        !(sourceAbsent||['wechat-channels.js','cdp-session.js'].includes(value.source_file)&&
          ['source_line','source_column'].every(k=>Number.isSafeInteger(value[k])&&value[k]>0&&value[k]<=99999)))return null;
      return Object.fromEntries(keys.map(k=>[k,value[k]]));
    }

    if(isRecord(value)&&value.schema_version==='wechat-submit-preflight-diagnostic.v1') {
      if(!exactDiagnosticKeys(value,['schema_version','stage','underlying_code','actual_click_attempted'])||
        !['COMPOSE_PROOF','CREATOR_ATTESTATION','DRAFT_BINDING','CONTROL_BINDING','FINAL_COVER_GUARD','SUBMIT_STEP_CLAIM'].includes(value.stage)||value.actual_click_attempted!==false)return null;
      return {...value,underlying_code:SAFE_OPERATION_CODES.has(value.underlying_code)?value.underlying_code:'UNCLASSIFIED'};
    }
    if (isRecord(value) && value.schema_version === 'wechat-expression-diagnostic.v1') {
      const keys = ['schema_version','expression_stage','error_class','exception_present','result_type','result_has_value','redacted_error'];
      if (operationCode !== 'WECHAT_DEFAULT_CONTEXT_EVALUATION_FAILED' || !exactDiagnosticKeys(value,keys) ||
          !['wechat.list.snapshot','wechat.create.snapshot','wechat.file.binding','wechat.cover.baseline.snapshot','wechat.cover.applied.snapshot','OTHER_FIXED_EXPRESSION'].includes(value.expression_stage) ||
          !['TypeError','ReferenceError','SyntaxError','EvalError','SecurityError','Error'].includes(value.error_class) ||
          !['undefined','object','string','number','boolean','function','UNKNOWN'].includes(value.result_type) ||
          typeof value.exception_present !== 'boolean' || typeof value.result_has_value !== 'boolean' || typeof value.redacted_error !== 'string') return null;
      const raw = value.redacted_error;
      const redacted_error = /cookie|token|password|secret|authorization|api.?key/i.test(raw) ? '[REDACTED_SENSITIVE_ERROR]' : raw
        .replace(/https?:[^\s]+/g,'[URL]').replace(/\/(?:Users|private|var|tmp)\/[^\s]+/g,'[PATH]').replace(/[A-Za-z0-9_+-]{20,}/g,'[OPAQUE]').replace(/[\r\n\t]/g,' ').slice(0,160);
      return {...value,redacted_error};
    }
    if (isRecord(value) && value.schema_version === "wechat-text-binding-diagnostic.v1") {
      const keys = [
        "schema_version", "stage", "field_kind", "attempt_count", "max_attempts",
        "iframe_reacquired_count", "candidate_count", "eligible_count", "reason",
        "page_owned_by_host", "upload_idempotency_consumed", "effect_started",
        "file_selection_attempted", "upload_started", "submit_attempted", "screenshot_evidence"
      ];
      const reasons = new Set([
        "AMBIGUOUS", "BINDING_DRIFT_BEFORE_MUTATION", "CANDIDATE_READ_FAILED",
        "CLICK_BEFORE_MUTATION_FAILED", "DETACHED_BEFORE_BIND", "DETACHED_OR_HIDDEN",
        "FOCUS_DRIFT", "FRAME_NOT_READY", "MARKER_CONFLICT", "MARKER_WRITE_FAILED",
        "NO_ELIGIBLE", "NOT_EDITABLE", "READ_FAILED", "TOKEN_DRIFT", "TOO_MANY_CANDIDATES"
      ]);
      const countsConsistent = value.candidate_count === -1 || value.eligible_count === -1 ||
        value.eligible_count <= value.candidate_count;
      if (operationCode !== "WECHAT_TEXT_INPUT_NOT_READY" || !exactDiagnosticKeys(value, keys) ||
          value.stage !== "TEXT_BINDING" || !["DESCRIPTION", "SHORT_TITLE"].includes(value.field_kind) ||
          !boundedInteger(value.attempt_count, 1, 4) || value.max_attempts !== 4 ||
          !boundedInteger(value.iframe_reacquired_count, 0, 3) ||
          value.iframe_reacquired_count > value.attempt_count - 1 ||
          !boundedInteger(value.candidate_count, -1, 65) ||
          !boundedInteger(value.eligible_count, -1, 65) || !countsConsistent ||
          !reasons.has(value.reason) || value.page_owned_by_host !== true ||
          value.upload_idempotency_consumed !== false || value.effect_started !== false ||
          value.file_selection_attempted !== false || value.upload_started !== false ||
          value.submit_attempted !== false || value.screenshot_evidence !== null) return null;
      if (["AMBIGUOUS", "TOO_MANY_CANDIDATES"].includes(value.reason) && value.attempt_count !== 1) return null;
      return {
        ...Object.fromEntries(keys.map((key) => [key, value[key]]))
      };
    }
    if (!isRecord(value) || value.schema_version !== "wechat-compose-recovery-diagnostic.v1") return null;
    const keys = [
      "schema_version", "stage", "outer_path", "iframe_state", "iframe_paths",
      "content_frame_count", "create_page_count", "host_owned_action_page_count",
      "file_input_count", "video_file_input_count", "title_field_count", "description_field_count",
      "reload_count", "reopen_count", "recovery_count", "elapsed_ms",
      "page_owned_by_host", "upload_idempotency_consumed", "effect_started"
    ];
    const allowedPaths = new Set([
      "/platform/post/create", "/platform/post/list", "/login.html", "/empty.html",
      "/micro/content/post/create", "/micro/content/post/list", "/origin-drift", "/unreadable"
    ]);
    const expectedStage = operationCode === "WECHAT_COMPOSE_MICROAPP_NOT_MOUNTED" ? "MICROAPP_MOUNT"
      : (operationCode === "WECHAT_FORM_NOT_READY" ? "FORM_READY" : null);
    const pathsValid = Array.isArray(value.iframe_paths) && value.iframe_paths.length <= 8 &&
      value.iframe_paths.every((path) => typeof path === "string" && allowedPaths.has(path)) &&
      new Set(value.iframe_paths).size === value.iframe_paths.length &&
      [...value.iframe_paths].sort().every((path, index) => path === value.iframe_paths[index]);
    const countsValid = [
      "content_frame_count", "create_page_count", "host_owned_action_page_count",
      "file_input_count", "video_file_input_count", "title_field_count", "description_field_count"
    ].every((key) => boundedInteger(value[key], -1, 64));
    if (!exactDiagnosticKeys(value, keys) || value.stage !== expectedStage ||
        !allowedPaths.has(value.outer_path) ||
        !["MISSING", "EMPTY", "CREATE_MOUNTED", "OTHER", "UNREADABLE"].includes(value.iframe_state) ||
        !pathsValid || !countsValid ||
        !boundedInteger(value.reload_count, 0, 1) || !boundedInteger(value.reopen_count, 0, 1) ||
        !boundedInteger(value.recovery_count, 0, 2) ||
        value.recovery_count !== value.reload_count + value.reopen_count ||
        !boundedInteger(value.elapsed_ms, 0, 300_000) || value.page_owned_by_host !== true ||
        value.upload_idempotency_consumed !== false || value.effect_started !== false) return null;
    if (expectedStage === "MICROAPP_MOUNT" &&
        (value.reload_count !== 1 || value.reopen_count !== 1 || value.recovery_count !== 2)) return null;
    return Object.fromEntries(keys.map((key) => [key, value[key]]));
  }
  if (expected.platform !== "douyin") return null;
  if (isRecord(value) && value.schema_version === 'douyin-upload-surface-preflight-diagnostic.v1') {
    const booleans=['login_blocked','old_draft_prompt','loading_or_error_visible','compose_content_present',
      'cover_state_present','submit_state_present','progress_state_present','active_upload_state_present','empty_uploader_marker',
      'upload_activity_ambiguous','upload_failure_visible','work_marker_visible'];
    const keys=['schema_version','stage','outcome','reason','candidate_input_count','selected_file_count',
      'upload_failure_region_count','surface_complete',...booleans,'page_owned_by_host',
      'file_selection_attempted','upload_started','submit_attempted','screenshot_evidence'];
    const reasons=['SURFACE_READ_FAILED','SURFACE_NOT_READY','LOGIN_REQUIRED','OLD_DRAFT_PROMPT',
      'PREEXISTING_SELECTED_FILES','UPLOAD_ACTIVITY_AMBIGUOUS','UPLOAD_ACTIVITY_PRESENT','COMPOSE_CONTENT_PRESENT',
      'UPLOAD_FAILURE_PRESENT','SURFACE_BLOCKED','VIDEO_INPUT_COUNT_NOT_UNIQUE'];
    if(operationCode!=='DOUYIN_UPLOAD_SURFACE_NOT_CLEAN'||!exactDiagnosticKeys(value,keys)||
      value.stage!=='UPLOAD_SURFACE_PREFLIGHT'||!['CLEAN_EMPTY_STABLE','REMOTE_EFFECT_PRESENT','BLOCKED','TIMEOUT','READ_FAILED','UNKNOWN'].includes(value.outcome)||
      !reasons.includes(value.reason)||!['candidate_input_count','selected_file_count','upload_failure_region_count'].every(k=>boundedInteger(value[k],-1,64))||
      typeof value.surface_complete!=='boolean'||typeof value.page_owned_by_host!=='boolean'||
      !booleans.every(k=>value.surface_complete?typeof value[k]==='boolean':value[k]===null)||
      value.file_selection_attempted!==false||value.upload_started!==false||value.submit_attempted!==false||value.screenshot_evidence!==null)return null;
    return Object.fromEntries(keys.map(k=>[k,value[k]]));
  }
  if (!isRecord(value) || value.schema_version !== "douyin-upload-diagnostic.v1") return null;
  if (operationCode === "DOUYIN_UPLOAD_VIDEO_FILE_INPUT_UNCERTAIN" && value.kind === "FILE_BINDING") {
    const keys = [
      "schema_version", "stage", "kind", "proof_scope", "observation_status",
      "candidate_input_count", "selected_input_count", "selected_file_count",
      "expected_size", "observed_size", "expected_sha256", "observed_sha256",
      "name_match", "size_match", "sha256_match"
    ];
    if (!exactDiagnosticKeys(value, keys) || value.stage !== "VIDEO_FILE_INPUT" ||
        !["EXACT_MARKED_NODE_POST_DOM_SET", "POST_MUTATION_SELECTOR_SCAN", "UNAVAILABLE"].includes(value.proof_scope) ||
        !["READ", "READ_UNCERTAIN"].includes(value.observation_status) ||
        !boundedInteger(value.candidate_input_count, -1, 64) ||
        !boundedInteger(value.selected_input_count, -1, 64) ||
        !boundedInteger(value.selected_file_count, -1, 16) ||
        !boundedInteger(value.expected_size, 0, Number.MAX_SAFE_INTEGER) ||
        !boundedInteger(value.observed_size, -1, Number.MAX_SAFE_INTEGER) ||
        !HEX64.test(value.expected_sha256) || !(value.observed_sha256 === null || HEX64.test(value.observed_sha256)) ||
        typeof value.name_match !== "boolean" || typeof value.size_match !== "boolean" ||
        typeof value.sha256_match !== "boolean") return null;
    if (!isRecord(expected.video) || value.expected_size !== expected.video.byteSize ||
        value.expected_sha256 !== expected.video.sha256) return null;
    const readCardinalityConsistent = value.candidate_input_count >= value.selected_input_count &&
      ((value.selected_input_count === 0 && value.selected_file_count === 0) ||
       (value.selected_input_count > 0 && value.selected_file_count >= value.selected_input_count));
    const singleObservedFile = value.selected_input_count === 1 && value.selected_file_count === 1;
    const readObservationConsistent = singleObservedFile
      ? value.observed_size >= 0 && HEX64.test(value.observed_sha256 ?? "") &&
        value.size_match === (value.observed_size === value.expected_size) &&
        value.sha256_match === (value.observed_sha256 === value.expected_sha256)
      : value.observed_size === -1 && value.observed_sha256 === null && value.name_match === false &&
        value.size_match === false && value.sha256_match === false;
    const readScopeConsistent = value.proof_scope === "EXACT_MARKED_NODE_POST_DOM_SET"
      ? value.candidate_input_count === 1
      : value.proof_scope === "POST_MUTATION_SELECTOR_SCAN" && value.candidate_input_count >= 0;
    const failedBinding = !singleObservedFile || !value.name_match || !value.size_match || !value.sha256_match;
    const readConsistent = value.observation_status === "READ" && readScopeConsistent &&
      readCardinalityConsistent && readObservationConsistent && failedBinding;
    const unreadBase = value.observed_size === -1 && value.observed_sha256 === null && value.name_match === false &&
      value.size_match === false && value.sha256_match === false;
    const unreadExactAmbiguous = value.proof_scope === "EXACT_MARKED_NODE_POST_DOM_SET" &&
      value.candidate_input_count >= 2 && value.selected_input_count === 0 && value.selected_file_count === 0;
    const unreadUnavailable = ["POST_MUTATION_SELECTOR_SCAN", "UNAVAILABLE"].includes(value.proof_scope) &&
      value.candidate_input_count === -1 && value.selected_input_count === -1 && value.selected_file_count === -1;
    const unreadConsistent = value.observation_status === "READ_UNCERTAIN" && unreadBase &&
      (unreadExactAmbiguous || unreadUnavailable);
    if (!readConsistent && !unreadConsistent) return null;
    return Object.fromEntries(keys.map((key) => [key, value[key]]));
  }
  if (operationCode === "DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN" && value.kind === "COPY_READBACK") {
    const keys = [
      "schema_version", "stage", "kind", "field", "normalization_version",
      "expected_sha256", "observed_sha256", "expected_codepoint_length", "observed_codepoint_length",
      "first_difference_index", "editor_candidate_count", "visible_editor_candidate_count",
      "stable_read_count", "rewrite_count", "observation_status"
    ];
    if (!exactDiagnosticKeys(value, keys) || value.stage !== "COPY_BINDING" ||
        !["title", "caption"].includes(value.field) ||
        !["douyin-copy-nfc-whitespace-zwsp.v1", "douyin-copy-nfc-whitespace-zwsp-topic-boundary.v2"].includes(value.normalization_version) ||
        !HEX64.test(value.expected_sha256) ||
        !boundedInteger(value.expected_codepoint_length, 0, 10_000) ||
        !boundedInteger(value.editor_candidate_count, -1, 64) ||
        !boundedInteger(value.visible_editor_candidate_count, -1, 64) ||
        !boundedInteger(value.stable_read_count, 0, 8) ||
        !boundedInteger(value.rewrite_count, 0, 1) ||
        !["READ", "READ_UNCERTAIN"].includes(value.observation_status)) return null;
    const expectedCopy = expected.copyFields?.[value.field];
    const expectedField = typeof expectedCopy === 'string' ? copyDiagnosticBinding(expectedCopy, value.normalization_version) : null;
    if (!isRecord(expectedField) || value.expected_sha256 !== expectedField.sha256 ||
        value.expected_codepoint_length !== expectedField.codepointLength) return null;
    const editorCountsConsistent = value.field === "title"
      ? value.editor_candidate_count === -1 && value.visible_editor_candidate_count === -1
      : ((value.editor_candidate_count === -1 && value.visible_editor_candidate_count === -1) ||
         (value.editor_candidate_count >= 0 && value.visible_editor_candidate_count >= 0 &&
          value.visible_editor_candidate_count <= value.editor_candidate_count));
    if (!editorCountsConsistent) return null;
    const observedHashMatches = value.observed_sha256 === value.expected_sha256;
    const observedLengthMatches = value.observed_codepoint_length === value.expected_codepoint_length;
    const maximumDifferenceIndex = Number.isInteger(value.observed_codepoint_length)
      ? Math.min(value.expected_codepoint_length, value.observed_codepoint_length)
      : -1;
    const differenceConsistent = observedHashMatches
      ? observedLengthMatches && value.first_difference_index === -1
      : Number.isInteger(value.first_difference_index) && value.first_difference_index >= 0 &&
        value.first_difference_index <= maximumDifferenceIndex;
    const readConsistent = value.observation_status === "READ" && HEX64.test(value.observed_sha256 ?? "") &&
      boundedInteger(value.observed_codepoint_length, 0, 10_000) &&
      boundedInteger(value.first_difference_index, -1, 10_000) &&
      differenceConsistent && (!observedHashMatches || (value.field === "caption" && value.stable_read_count < 3)) &&
      (value.field === "title"
        ? value.stable_read_count === 1 && value.rewrite_count === 0
        : value.editor_candidate_count >= 1 && value.visible_editor_candidate_count === 1 && value.rewrite_count === 1);
    const unreadConsistent = value.observation_status === "READ_UNCERTAIN" &&
      value.observed_sha256 === null && value.observed_codepoint_length === null &&
      value.first_difference_index === null && value.field === "caption" && value.stable_read_count === 0 &&
      value.visible_editor_candidate_count !== 1;
    if (!readConsistent && !unreadConsistent) return null;
    return Object.fromEntries(keys.map((key) => [key, value[key]]));
  }
  if (operationCode === "DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN" && value.kind === "PLATFORM_UPLOAD_FAILURE") {
    const keys = ["schema_version", "stage", "kind", "failure_marker"];
    if (!exactDiagnosticKeys(value, keys) || value.stage !== "COMPOSE_READY" ||
        !["UPLOAD_FAILED_REUPLOAD_VISIBLE", "UPLOAD_FAILURE_REGION_AMBIGUOUS"].includes(value.failure_marker)) return null;
    return Object.fromEntries(keys.map((key) => [key, value[key]]));
  }
  if (operationCode === "DOUYIN_UPLOAD_COMPOSE_READY_UNCERTAIN" && value.kind === "COMPOSE_READINESS") {
    const keys = [
      "schema_version", "stage", "kind", "observation_count",
      "video_file_input_count", "selected_video_file_count",
      "editor_candidate_count", "visible_editor_candidate_count", "editor_accepted",
      "compose_content_present", "cover_state_present", "submit_state_present",
      "progress_state_present", "active_upload_state_present", "upload_activity_ambiguous", "work_marker_visible",
      "empty_uploader_marker", "login_blocked", "loading_or_error_visible",
      "upload_failure_visible", "upload_failure_region_count"
    ];
    if (!exactDiagnosticKeys(value, keys) || value.stage !== "COMPOSE_READY" ||
        !boundedInteger(value.observation_count, 1, 256) ||
        !boundedInteger(value.video_file_input_count, -1, 64) ||
        !boundedInteger(value.selected_video_file_count, -1, 16) ||
        !boundedInteger(value.editor_candidate_count, -1, 64) ||
        !boundedInteger(value.visible_editor_candidate_count, -1, 64) ||
        typeof value.editor_accepted !== "boolean" ||
        typeof value.compose_content_present !== "boolean" ||
        typeof value.cover_state_present !== "boolean" ||
        typeof value.submit_state_present !== "boolean" ||
        typeof value.progress_state_present !== "boolean" ||
        typeof value.active_upload_state_present !== "boolean" ||
        typeof value.upload_activity_ambiguous !== "boolean" ||
        typeof value.work_marker_visible !== "boolean" ||
        typeof value.empty_uploader_marker !== "boolean" ||
        typeof value.login_blocked !== "boolean" ||
        typeof value.loading_or_error_visible !== "boolean" ||
        typeof value.upload_failure_visible !== "boolean" ||
        !boundedInteger(value.upload_failure_region_count, 0, 64)) return null;
    const fileCountsConsistent =
      (value.video_file_input_count === -1 && value.selected_video_file_count === -1) ||
      (value.video_file_input_count > 0 && value.selected_video_file_count >= -1) ||
      (value.video_file_input_count === 0 && value.selected_video_file_count === 0);
    const editorCountsConsistent =
      (value.editor_candidate_count === -1 && value.visible_editor_candidate_count === -1 &&
       value.editor_accepted === false) ||
      (value.editor_candidate_count >= 0 && value.visible_editor_candidate_count >= 0 &&
       value.visible_editor_candidate_count <= value.editor_candidate_count &&
       value.editor_accepted === (value.visible_editor_candidate_count === 1));
    const uploadFailureConsistent = value.upload_failure_visible === false &&
      value.upload_failure_region_count === 0;
    const uploadActivityConsistent = value.upload_activity_ambiguous === false ||
      (value.progress_state_present === false && value.active_upload_state_present === false);
    if (!fileCountsConsistent || !editorCountsConsistent || !uploadFailureConsistent || !uploadActivityConsistent) return null;
    return Object.fromEntries(keys.map((key) => [key, value[key]]));
  }
  return null;
}

function failureBundleReference(error) {
  const bundle = ownDataValue(error, 'failure_bundle');
  if (!isRecord(bundle) || typeof bundle.path !== 'string' || !/^failure-bundles\/[a-z_]+\/[A-Za-z0-9._-]+\/bundle\.json$/u.test(bundle.path) ||
      !HEX64.test(bundle.sha256 ?? '') || typeof bundle.step !== 'string') return null;
  return { failure_bundle: { path: bundle.path, sha256: bundle.sha256, step: bundle.step } };
}

function safeKuaishouManagementRead(error) {
  const list=plainOwnDataSnapshot(ownDataValue(error,'list_read')), sample=plainOwnDataSnapshot(ownDataValue(error,'managementReadObservation'));
  if(list?.schema_version!=='huizuo-list-read.v1'||list.complete!==false||!['SEARCH','FULL_LIST'].includes(list.method)||list.range!=='LAST_365_DAYS')return null;
  const reason=['READ_FAILED','LOGIN_PROMPT','BLOCKED_UI','PAGE_ERROR','AMBIGUOUS_PAGE','ROWS_TRUNCATED','LIST_NOT_EXHAUSTED','FILTER_NOT_APPLIED','NO_STABLE_PROOF','TIMEOUT','SCOPE_UNVERIFIED','ACCOUNT_UNVERIFIED','PAGE_CHANGED'].includes(list.reason)?list.reason:'READ_FAILED';
  return {list_read:{schema_version:list.schema_version,complete:false,method:list.method,range:list.range,reason,
    ...Object.fromEntries(['items_seen','matches'].map(k=>[k,Number.isSafeInteger(list[k])&&list[k]>=0&&list[k]<=1000000?list[k]:null]))},
    last_sample:sample?{
      ...Object.fromEntries(['readinessKnown', 'listRootVerified', 'rowsScopedToList', 'emptyScopedToList', 'rowDomMounted', 'emptyStateVisible', 'loginBlocked', 'loadingOrErrorVisible', 'loadingVisible', 'errorVisible', 'operatorBlocked', 'listReady', 'resultSetComplete', 'filterQueryBound', 'rowsTruncated'].map(k=>[k,typeof sample[k]==='boolean'?sample[k]:null])),
      ...Object.fromEntries(['rawVisibleRowCount', 'totalResultCount', 'rowCount', 'sampleCount', 'stableNegativeSamples', 'stableSpanMs'].map(k=>[k,Number.isSafeInteger(sample[k])&&sample[k]>=0&&sample[k]<=(k==='stableSpanMs'?86400000:1000000)?sample[k]:null]))
    }:null,diagnostic_only:true,publication_or_retry_permission:false};
}

export function operationFailure(error, expected = {}) {
  const rawCode = ownDataValue(error, "code");
  const rawOutcome = ['PUBLISH_PLAN_AUTHORITY_INVALID','PUBLISH_PLAN_OWNER_INVALID'].includes(rawCode)
    ? 'UNCERTAIN' : ownDataValue(error, "outcome");
  const rawStatus = rawOutcome === "UNCERTAIN" ? "UNCERTAIN" : "FAILED";
  const prefixPlatform = typeof rawCode === "string" && rawCode.startsWith("DOUYIN_") ? "douyin"
    : (typeof rawCode === "string" && rawCode.startsWith("WECHAT_") ? "wechat_channels"
      : (typeof rawCode === "string" && rawCode.startsWith("KUAISHOU_") ? "kuaishou" : null));
  const platformConsistent = prefixPlatform === null || expected.platform === undefined || expected.platform === prefixPlatform;
  const code = typeof rawCode === "string" && SAFE_OPERATION_CODE.test(rawCode) &&
      SAFE_OPERATION_CODES.has(rawCode) && platformConsistent
    ? rawCode
    : "DIRECT_PUBLISH_OPERATION_FAILED";
  const diagnosticSnapshot = safeAdapterReceiptDiagnostic(error, code, expected);
  const managementRead=diagnosticSnapshot?.schema_version==='kuaishou-before-file-diagnostic.v1'
    ?safeKuaishouManagementRead(error):null;
  const strictWechatZeroWriteDiagnosticMissing = code === "WECHAT_TEXT_INPUT_NOT_READY" &&
    diagnosticSnapshot === null;
  const strictKuaishouZeroWriteDiagnosticMissing=code==='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN'&&
    rawOutcome==='DEFINITIVE_NOT_APPLIED'&&diagnosticSnapshot?.schema_version!=='kuaishou-before-file-diagnostic.v1';
  const missingZeroWriteProof=strictWechatZeroWriteDiagnosticMissing||strictKuaishouZeroWriteDiagnosticMissing;
  const wechatBeforeFile = expected.platform === 'wechat_channels' &&
    diagnosticSnapshot?.schema_version === 'wechat-before-file-diagnostic.v1' &&
    diagnosticSnapshot.file_selection_attempted === false && diagnosticSnapshot.upload_started === false;
  const status = missingZeroWriteProof ? "UNCERTAIN" : code.startsWith('BLOCKED_') ? 'BLOCKED' : rawStatus;
  const diagnosticMessage = SAFE_OPERATION_MESSAGES[code];
  const diagnosticUnavailableMessage = code.startsWith("DOUYIN_")
    ? "抖音操作未确认；诊断快照不可用，原始错误详情未写入回执"
    : (code.startsWith("WECHAT_")
      ? "视频号操作未确认；诊断快照不可用，原始错误详情未写入回执"
      : "平台操作未确认；诊断快照不可用，原始错误详情未写入回执");
  return {
    status,
    code,
    message: diagnosticMessage && (diagnosticSnapshot !== null || code === 'WECHAT_SHORT_TITLE_CHARACTERS' || code.startsWith('DELETED_PUBLISHED_') || code.startsWith('PUBLISH_TASK_'))
      ? diagnosticMessage
      : (diagnosticMessage
        ? diagnosticUnavailableMessage
        : (status === "UNCERTAIN"
          ? "平台适配器未确认本次操作；原始错误详情未写入回执"
          : "平台适配器操作失败；原始错误详情未写入回执")),
    external_effect: missingZeroWriteProof || rawOutcome === "UNCERTAIN" ? "UNKNOWN"
      : (rawOutcome === "DEFINITIVE_NOT_APPLIED" ? "NOT_APPLIED" : "NOT_CONFIRMED"),
    ...(diagnosticSnapshot === null ? {} : { diagnostic_snapshot: diagnosticSnapshot }),
    ...(managementRead?{management_read:managementRead}:{}),
    // PB-03: the receipt references the failure bundle by host-relative path and SHA-256.
    ...(failureBundleReference(error) ?? {}),
    ...(wechatBeforeFile || ['douyin-upload-surface-preflight-diagnostic.v1','kuaishou-before-file-diagnostic.v1'].includes(diagnosticSnapshot?.schema_version)?
      {file_selection_attempted:false,upload_started:false}:{}),
  };
}

function sanitizeModernCoverEditor(raw) {
  const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=100000?v:null;
  const shape=v=>({tag:typeof v?.tag==='string'&&/^[A-Za-z]{1,20}$/.test(v.tag)?v.tag:null,
    classes:Array.isArray(v?.classes)?v.classes.filter(x=>typeof x==='string'&&/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(x)).slice(0,8):[]});
  const reasons=['WRONG_PAGE','INVALID_ROLE','REGION_COUNT','ROLE_SCOPE','INPUT_COUNT','CLOSE_NOT_UNIQUE_OR_NOT_EMPTY','CLOSE_OCCLUDED','READY'];
  return {supported:raw?.supported===true,ready:raw?.ready===true,reason:reasons.includes(raw?.reason)?raw.reason:'UNKNOWN',
    ...Object.fromEntries(['input_count','selected_count','close_count','close_scope_depth'].map(k=>[k,count(raw?.[k])])),
    close_controls:Array.isArray(raw?.close_controls)?raw.close_controls.slice(0,4).map(v=>({...shape(v),
      rect:Object.fromEntries(['x','y','width','height'].map(k=>[k,Number.isSafeInteger(v?.rect?.[k])&&Math.abs(v.rect[k])<=100000?v.rect[k]:null])),
      disabled:v?.disabled===true,hit_owned:v?.hit_owned===true,
      pointer_events:['auto','none','all','visible','visiblePainted','painted','fill','stroke','visibleFill','visibleStroke','bounding-box'].includes(v?.pointer_events)?v.pointer_events:null,
      hit:shape(v?.hit),parent:shape(v?.parent)})):[],publication_or_retry_permission:false};
}

// Round 3 (PB-05, chat B touch): publish and status-read receipts name the
// adapter version that ran (shipped or signed bundle) and its selector map, per
// platform. Resume receipts are left as they are: some carry proofs whose bytes
// the reconciliation helper hashes before the Host writes them.
// Round 4 (A5): when a signed bundle was refused or failed to load, the receipt
// also says so (`adapter_bundle_problems`, e.g. ADAPTER_BUNDLE_LOAD_FAILED); the
// shipped adapter ran. The adapter the open publisher last bound is kept per Host
// state root (removed when that publisher closes), so the module-level writers can
// ask it. Only the receipt's own platforms are reported.
const BOUND_ADAPTERS = new Map();
function adapterBundleProblems(hostStateRoot, platforms = null) {
  try {
    const problems = BOUND_ADAPTERS.get(hostStateRoot)?.adapter?.adapterVersions?.()?.bundle_problems;
    if (!problems || typeof problems !== "object") return null;
    const kept = Object.entries(problems).filter(([platform]) => !Array.isArray(platforms) || platforms.includes(platform));
    return kept.length ? JSON.parse(JSON.stringify(Object.fromEntries(kept))) : null;
  } catch { return null; }
}
function receiptPlatforms(receipt) {
  if (typeof receipt?.platform === "string") return [receipt.platform];
  if (receipt?.results && typeof receipt.results === "object" && !Array.isArray(receipt.results)) return Object.keys(receipt.results);
  return null;
}
function withAdapterVersions(receipt, hostStateRoot = null) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || Object.hasOwn(receipt, "adapter_versions")) return receipt;
  const problems = hostStateRoot === null ? null : adapterBundleProblems(hostStateRoot, receiptPlatforms(receipt));
  return { ...receipt, adapter_versions: currentAdapterVersions(), ...(problems ? { adapter_bundle_problems: problems } : {}) };
}

async function persistReceipt(hostStateRoot, receipt) {
  try {
    const root = join(hostStateRoot, "direct-human-receipts");
    await ensurePrivateDirectory(root);
    const path = join(root, `${receipt.intent_id}.json`);
    const bytes = Buffer.from(`${JSON.stringify(withAdapterVersions(receipt, hostStateRoot), null, 2)}\n`, "utf8");
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    await chmod(path, 0o400);
    return { persisted: true, path, sha256: bytesDigest(bytes) };
  } catch (error) {
    const rawCode = ownDataValue(error, "code");
    const code = typeof rawCode === "string" && SAFE_PERSIST_ERROR_CODES.has(rawCode)
      ? rawCode
      : "DIRECT_RECEIPT_PERSIST_FAILED";
    return { persisted: false, code };
  }
}

export async function persistBoundCoverImages(hostStateRoot, details) {
  if (!Array.isArray(details) || details.length>16) return [];
  const images=details.filter(item=>['uploaded-cover','vertical-crop','applied-cover'].includes(item?.diagnostic_kind));
  if(images.length>2 || new Set(images.map(item=>item.diagnostic_kind)).size!==images.length) return [];
  const result=[];
  for(const item of images) {
    const source=item.diagnostic_source;
    if(typeof source!=='string' || source.length>12000000) continue;
    const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
    if(!match) continue;
    const bytes=Buffer.from(match[2],'base64');
    if(bytes.length<12 || bytes.length>8388608 || bytes.toString('base64')!==match[2]) continue;
    const valid=match[1]==='png'?bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')):
      match[1]==='jpeg'?bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')):
      bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
    if(!valid) continue;
    const root=join(hostStateRoot,'status-read-cover-images');await ensurePrivateDirectory(root);
    const path=join(root,`${item.diagnostic_kind}-${randomUUID()}.${match[1]}`);
    await writeFile(path,bytes,{flag:'wx',mode:0o600});await chmod(path,0o400);
    result.push({kind:item.diagnostic_kind,path,sha256:bytesDigest(bytes),byte_size:bytes.length});
  }
  return result;
}

export async function loadBoundCoverCrop(hostStateRoot,{intentId,manifestSha256,sourceVideoSha256}) {
  const root=await realpath(hostStateRoot),receipts=join(root,'status-read-receipts'),images=join(root,'status-read-cover-images');
  const names=(await readdir(receipts).catch(()=>[])).filter(name=>/^[A-Za-z0-9-]+\.json$/.test(name)).sort().reverse().slice(0,100);
  const readPrivate=async path=>{if(await realpath(path)!==path)return null;const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
    try{const info=await handle.stat();if(!info.isFile()||info.size>8388608)return null;return await handle.readFile();}finally{await handle.close();}};
  for(const name of names) try {
    const bytes=await readPrivate(join(receipts,name));if(!bytes||bytes.length>262144)continue;const receipt=JSON.parse(bytes);
    if(receipt.schema_version!=='baishang-bound-compose-status-read.v1'||receipt.intent_id!==intentId||receipt.manifest_sha256!==manifestSha256||
      receipt.source_video_sha256!==sourceVideoSha256||receipt.inspection?.cover_dialog_open!==true||receipt.inspection?.submit_attempt_count!==0)continue;
    const details=receipt.inspection.cover_preview_details;
    if(!Array.isArray(details)||!details.some(item=>item.pixel_comparison==='EXACT'&&item.parent_classes==='finish-wrap'))continue;
    const crops=details.filter(item=>String(item.element_classes).split(' ').includes('vertical-preview-image')&&
      (item.scaled_pixel_comparison==='EXACT'||item.scaled_pixel_comparison==='BILINEAR_QUANTIZATION_BOUNDED'&&item.quantization_outliers===0&&
        Number.isSafeInteger(item.quantization_samples)&&item.quantization_samples>0&&item.quantization_samples===item.natural_width*item.natural_height*4));
    const artifacts=receipt.inspection.cover_preview_artifacts?.filter(item=>item.kind==='vertical-crop')??[];
    if(crops.length!==1||artifacts.length!==1||!HEX64.test(artifacts[0].sha256??''))continue;
    const artifact=artifacts[0];if(typeof artifact.path!=='string'||dirname(artifact.path)!==images)continue;
    const image=await readPrivate(artifact.path);if(!image||bytesDigest(image)!==artifact.sha256||!image.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))continue;
    return {sha256:artifact.sha256,dataUrl:'data:image/png;base64,'+image.toString('base64')};
  }catch{}
  return null;
}

async function persistStatusReceipt(hostStateRoot, receipt) {
  try {
    const root = join(hostStateRoot, "status-read-receipts");
    await ensurePrivateDirectory(root);
    const path = join(root, `${receipt.observed_at.replace(/[:.]/gu, "-")}-${randomUUID()}.json`);
    const bytes = Buffer.from(`${JSON.stringify(withAdapterVersions(receipt, hostStateRoot), null, 2)}\n`, "utf8");
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    await chmod(path, 0o400);
    return { persisted: true, path, sha256: bytesDigest(bytes) };
  } catch (error) {
    const rawCode = ownDataValue(error, "code");
    const code = typeof rawCode === "string" && SAFE_PERSIST_ERROR_CODES.has(rawCode)
      ? rawCode
      : "DIRECT_RECEIPT_PERSIST_FAILED";
    return { persisted: false, code };
  }
}

async function latestDouyinManagementBinding(hostStateRoot, {
  manifestSha256,
  sourceVideoSha256,
} = {}) {
  const root = join(hostStateRoot, "direct-human-receipts");
  let rootReal;
  let names;
  try {
    rootReal = await realpath(root);
    names = await readdir(rootReal);
  } catch {
    return null;
  }
  let latest = null;
  for (const name of names) {
    if (!/^[0-9a-f]{64}\.json$/u.test(name)) continue;
    const path = join(rootReal, name);
    try {
      const metadata = await lstat(path);
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size <= 0 || metadata.size > 1_000_000) continue;
      const canonical = await realpath(path);
      if (!inside(rootReal, canonical)) continue;
      const parsed = JSON.parse(await readFile(canonical, "utf8"));
      const result = isRecord(parsed?.results?.douyin) ? parsed.results.douyin : null;
      if (parsed?.schema_version !== DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA ||
          parsed?.manifest_sha256 !== manifestSha256 || parsed?.source_video_sha256 !== sourceVideoSha256 ||
          result?.status !== "SUBMITTED" || typeof result.management_row_identity !== "string" ||
          !/^(?:href|key|composite):/.test(result.management_row_identity) ||
          result.management_row_identity.length > 600 || CONTROL.test(result.management_row_identity) ||
          typeof parsed.finished_at !== "string" || !Number.isFinite(Date.parse(parsed.finished_at))) continue;
      const observed = Date.parse(parsed.finished_at);
      if (latest === null || observed > latest.observed) {
        latest = {
          observed,
          rowIdentity: result.management_row_identity,
          submittedAt: parsed.finished_at,
        };
      }
    } catch {
      // A malformed or concurrently unavailable historical receipt grants no
      // binding authority and is ignored rather than weakening status checks.
    }
  }
  return latest === null
    ? null
    : { rowIdentity: latest.rowIdentity, submittedAt: latest.submittedAt };
}

async function claimIntent(hostStateRoot, intentId, claim) {
  const root = join(hostStateRoot, "direct-human-claims");
  await ensurePrivateDirectory(root);
  const path = join(root, `${intentId}.json`);
  const bytes = Buffer.from(`${JSON.stringify(claim, null, 2)}\n`, "utf8");
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST") {
      fail("DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED", "同一人工消息已经进入平台执行，禁止重复提交", 409);
    }
    throw error;
  }
  await chmod(path, 0o400);
  return { path, sha256: bytesDigest(bytes) };
}

async function claimResumeAuthority(hostStateRoot, resumeId, claim) {
  const root = join(hostStateRoot, "direct-human-resume-claims");
  await ensurePrivateDirectory(root);
  const path = join(root, `${resumeId}.json`);
  const bytes = Buffer.from(`${JSON.stringify(claim, null, 2)}\n`, "utf8");
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST") {
      fail("DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED", "同一人工恢复消息已经执行，禁止重放", 409);
    }
    throw error;
  }
  await chmod(path, 0o400);
  return { path, sha256: bytesDigest(bytes) };
}

// v1 reserved this action before pixel inspection. A failed read must not be
// called a consumed human message. Keep that historical record immutable; only
// its exact, persisted pre-confirm failure can justify the v2 action claim.
export async function claimKuaishouCoverConfirmation(hostStateRoot, {intentId,manifestSha256,sourceVideoSha256,directReceiptSha256}) {
  const root=await realpath(hostStateRoot);
  const readPrivate=async path=>{
    if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面继续记录不允许链接',409);
    const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
    try {const s=await h.stat();if(!s.isFile()||s.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面继续记录无效',409);
      const bytes=await h.readFile();return {value:JSON.parse(bytes),sha256:bytesDigest(bytes)};
    }finally{await h.close();}
  };
  const legacyId=bytesDigest(Buffer.from('kuaishou-cover-confirm-uploaded-once:'+intentId));
  let legacy=null;
  try{legacy=await readPrivate(join(root,'direct-human-resume-claims',legacyId+'.json'));}catch(e){if(e.code!=='ENOENT')throw e;}
  let priorReceiptSha256=null;
  if(legacy) {
    if(legacy.value.schema_version!=='kuaishou-cover-confirm-uploaded-once.v1'||legacy.value.intent_id!==intentId||
      legacy.value.platform!=='kuaishou'||legacy.value.prior_receipt_sha256!==directReceiptSha256)
      fail('DIRECT_PUBLISH_COVER_CONFIRM_STATE_UNKNOWN','既有封面确认记录不匹配，保留原页核查',409);
    const receiptRoot=join(root,'direct-human-resume-receipts');
    const names=await readdir(receiptRoot).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    if(names.length>10000)fail('DIRECT_PUBLISH_COVER_CONFIRM_STATE_UNKNOWN','封面恢复记录超出检索上限',409);
    const matches=[];
    for(const name of names.filter(n=>/^[a-f0-9]{64}\.json$/.test(n))) {
      const item=await readPrivate(join(receiptRoot,name)),r=item.value;
      if(r.cover_continuation_proof?.claim?.sha256!==legacy.sha256)continue;
      if(r.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA||r.intent_id!==intentId||r.platform!=='kuaishou'||
        r.manifest_sha256!==manifestSha256||r.source_video_sha256!==sourceVideoSha256||
        r.cover_continuation_proof?.kind!=='KUAISHOU_DIRECT_EXISTING_UPLOAD_CONFIRM_ONCE'||
        r.result?.phase!=='RESUME_COMPOSE'||r.result?.code!=='KUAISHOU_COVER_BINDING_UNVERIFIED'||
        r.submit_attempted!==false||r.result?.submit_attempted!==false||r.file_selection_attempted!==false||
        r.result?.cover_file_selection_attempted!==false)
        fail('DIRECT_PUBLISH_COVER_CONFIRM_STATE_UNKNOWN','既有封面确认可能已执行，先核查当前页面',409);
      matches.push(item.sha256);
    }
    if(matches.length!==1)fail('DIRECT_PUBLISH_COVER_CONFIRM_STATE_UNKNOWN','缺少唯一的封面点击前失败记录',409);
    priorReceiptSha256=matches[0];
  }
  try{return await claimResumeAuthority(root,bytesDigest(Buffer.from('kuaishou-cover-confirm-mutation-v2:'+intentId)),{
    schema_version:'kuaishou-cover-confirm-mutation.v2',intent_id:intentId,platform:'kuaishou',manifest_sha256:manifestSha256,
    source_video_sha256:sourceVideoSha256,legacy_preconfirm_receipt_sha256:priorReceiptSha256});
  }catch(e){if(e.code==='DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED')fail('DIRECT_PUBLISH_COVER_CONFIRM_ALREADY_ATTEMPTED','封面确认点击已开始；核查弹窗是否关闭，不需新的授权消息',409);throw e;}
}

async function persistResumeReceipt(hostStateRoot, resumeId, receipt) {
  try {
    const root = join(hostStateRoot, "direct-human-resume-receipts");
    await ensurePrivateDirectory(root);
    const path = join(root, `${resumeId}.json`);
    const bytes = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`, "utf8");
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    await chmod(path, 0o400);
    const sha256 = bytesDigest(bytes);
    // Round 4 (A2): the adapter versions go in a sidecar bound to the receipt's
    // SHA-256, in a separate folder. The receipt bytes (which proofs hash and
    // readers scan by exact shape) stay exactly as before.
    const versions = await persistResumeAdapterVersions(hostStateRoot, resumeId, sha256, receiptPlatforms(receipt));
    return { persisted: true, path, sha256, ...(versions ? { adapter_versions_path: versions.path, adapter_versions: versions.adapter_versions } : {}) };
  } catch (error) {
    const rawCode = ownDataValue(error, "code");
    const code = typeof rawCode === "string" && SAFE_PERSIST_ERROR_CODES.has(rawCode)
      ? rawCode
      : "DIRECT_RECEIPT_PERSIST_FAILED";
    return { persisted: false, code };
  }
}

export const RESUME_ADAPTER_VERSIONS_SCHEMA = "baishang-resume-adapter-versions.v1";
async function persistResumeAdapterVersions(hostStateRoot, resumeId, receiptSha256, platforms = null) {
  try {
    const root = join(hostStateRoot, "direct-human-resume-adapter-versions");
    await ensurePrivateDirectory(root);
    const path = join(root, `${resumeId}.json`);
    const value = { schema_version: RESUME_ADAPTER_VERSIONS_SCHEMA, resume_id: resumeId, receipt_sha256: receiptSha256,
      adapter_versions: currentAdapterVersions() };
    const problems = adapterBundleProblems(hostStateRoot, platforms);
    if (problems) value.adapter_bundle_problems = problems;
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await chmod(path, 0o400);
    return { path, adapter_versions: value.adapter_versions };
  } catch {
    return null; // best effort: a missing sidecar never changes the resume outcome
  }
}

async function loadDouyinCoverEntryProof(hostStateRoot,{intentId,manifestSha256,packageId}) {
  const root=await realpath(hostStateRoot);
  const readBound=async(folder,id)=>{
    const path=join(root,folder,id+'.json');
    if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面入口证据不能是链接',409);
    const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
    try{const s=await h.stat();if(!s.isFile()||s.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面入口证据形状无效',409);bytes=await h.readFile();}finally{await h.close();}
    return {value:JSON.parse(bytes),sha256:bytesDigest(bytes)};
  };
  const claim=await readBound('direct-human-resume-claims',bytesDigest(Buffer.from('douyin-cover-upload-entry:'+intentId)));
  if(claim.value.schema_version!=='douyin-cover-upload-entry-once.v1'||claim.value.intent_id!==intentId||typeof claim.value.human_message_id!=='string'||!claim.value.human_message_id)
    fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','缺少同意图真实封面点击claim',409);
  const receiptId=bytesDigest(Buffer.from('cover-entry-result:'+intentId+':'+claim.value.human_message_id));
  const receipt=await readBound('direct-human-resume-receipts',receiptId),r=receipt.value;
  if(r.schema_version!=='baishang-douyin-cover-upload-entry.v1'||r.intent_id!==intentId||r.platform!=='douyin'||r.package_id!==packageId||r.manifest_sha256!==manifestSha256||
    r.status!=='FILE_CHOOSER_REQUEST_OBSERVED'||r.click_attempted!==true||r.file_chooser_observed!==true||r.chooser_input_bound!==true||
    r.file_selection_attempted!==false||r.video_file_selection_attempted!==false||r.submit_attempted!==false||r.claim?.sha256!==claim.sha256)
    fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','双封面续接必须来自同包同意图成功且未选文件的入口回执',409);
  return {kind:'DOUYIN_CONFIRMED_ENTRY_DUAL_COVER_CONTINUATION',entry_receipt_id:receiptId,receipt_sha256:receipt.sha256,entry_claim_sha256:claim.sha256};
}

const COMPOSE_PAGE_RESUME_BINDING_SCHEMA = "baishang-compose-page-resume-binding.v1";
const COMPOSE_DESCRIPTOR_KEYS = Object.freeze(["target_id", "origin", "path"]);
const COMPOSE_OWNER_PROJECTION_KEYS = Object.freeze([
  "intent_id", "package_id", "source_video_sha256", "platform", "target_id", "origin", "path",
  "upload_idempotency_key",
]);
const COMPOSE_STATE_PROJECTION_KEYS = Object.freeze([
  "revision", "state", "video_file_binding_sha256", "resume_state_sha256", "submit_attempt_count",
]);

function exactPlainObject(value, keys) {
  const snapshot = plainOwnDataSnapshot(value);
  return snapshot !== null && Object.keys(snapshot).length === keys.length &&
    keys.every((key) => Object.hasOwn(snapshot, key)) ? snapshot : null;
}

function planContextFromAuthority(authority) {
  const raw = ownDataValue(authority, 'planContext');
  const check = ownDataValue(authority, 'assertActivePlan');
  if (raw === undefined && check === undefined) return null;
  const timed = ['kind','id','revision','objective_sha256','session_id','scheduled_at','execution_id'];
  // A Run now delivery also names its action; a timed occurrence carries no run_id and keeps its three-field identity.
  const scheduled = exactPlainObject(raw, timed) ?? exactPlainObject(raw, [...timed, 'run_id']);
  if (scheduled?.kind === 'schedule') {
    const action = Object.hasOwn(scheduled, 'run_id') ? ['run_id'] : [];
    if (typeof check !== 'function' || !['id','session_id',...action].every(key => typeof scheduled[key] === 'string'
        && scheduled[key].length > 0 && scheduled[key].length <= 256 && !CONTROL.test(scheduled[key]))
      || !scheduled.id.startsWith('schedule:') || !HEX64.test(scheduled.revision ?? '') || !HEX64.test(scheduled.objective_sha256 ?? '')
      || typeof scheduled.scheduled_at !== 'string' || !Number.isFinite(Date.parse(scheduled.scheduled_at))
      || scheduled.execution_id !== bytesDigest(Buffer.from(JSON.stringify([scheduled.id.slice('schedule:'.length), scheduled.revision, scheduled.scheduled_at, ...action.map(key => scheduled[key])]))))
      fail('DIRECT_PUBLISH_AUTHORITY_INVALID', '定时任务需要真实投递身份与当前定义校验', 409);
    return scheduled;
  }
  const plan = exactPlainObject(raw, ['kind','id','revision','round','objective_sha256','session_id']);
  if (!plan || plan.kind !== 'goal' || typeof check !== 'function' ||
      !['id','session_id'].every(key => typeof plan[key] === 'string' && plan[key].length > 0 && plan[key].length <= 256 && !CONTROL.test(plan[key])) ||
      !Number.isSafeInteger(plan.revision) || plan.revision < 0 || !Number.isSafeInteger(plan.round) || plan.round < 0 ||
      !HEX64.test(plan.objective_sha256 ?? '')) {
    fail('DIRECT_PUBLISH_AUTHORITY_INVALID', '自动任务需要真实计划来源与当前状态校验', 409);
  }
  return plan;
}

function assertStoredPlan(plan, record) {
  const previous = record?.plan_context;
  if (plan && previous && ['kind','id','session_id'].some(key => plan[key] !== previous[key]))
    fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '原任务属于另一计划或会话', 409);
  if (plan?.kind === 'schedule' && previous && ['revision','scheduled_at','execution_id','run_id'].some(key => plan[key] !== previous[key]))
    fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '原任务属于另一条定时执行或计划定义', 409);
}

function activePlanCheck(authority) {
  const plan = planContextFromAuthority(authority) ? ownDataValue(authority, 'assertActivePlan') : undefined;
  // A cancel typed in chat after the click stops the run before its next adapter step.
  const cancel = verifiedApprovalOf(authority)?.assertNotCancelled;
  if (typeof cancel !== 'function') return plan;
  return async (platform) => { await plan?.(); await cancel({platform}); };
}

function stablePlainJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value))) return value;
  if (Array.isArray(value)) return value.map(stablePlainJson);
  const snapshot = plainOwnDataSnapshot(value);
  if (snapshot === null) throw new TypeError("not plain JSON");
  return Object.fromEntries(Object.keys(snapshot).sort().map((key) => [key, stablePlainJson(snapshot[key])]));
}

function samePlainJson(left, right) {
  try {
    return JSON.stringify(stablePlainJson(left)) === JSON.stringify(stablePlainJson(right));
  } catch {
    return false;
  }
}

function bindingInputFromOwner(owner) {
  return Object.fromEntries(COMPOSE_OWNER_PROJECTION_KEYS.map((key) => [key, owner[key]]));
}

function composePageBindingProjection(record) {
  return Object.freeze({
    schema_version: COMPOSE_PAGE_RESUME_BINDING_SCHEMA,
    owner: Object.freeze(Object.fromEntries(
      COMPOSE_OWNER_PROJECTION_KEYS.map((key) => [key, record.owner[key]]),
    )),
    state: Object.freeze(Object.fromEntries(
      COMPOSE_STATE_PROJECTION_KEYS.map((key) => [key, record.state[key]]),
    )),
  });
}

function lifecycleFailure(message, outcome = "DEFINITIVE_NOT_APPLIED") {
  const error = new PlatformBridgeError("DIRECT_PUBLISH_COMPOSE_BINDING_INVALID", message, 409);
  error.outcome = outcome;
  return error;
}

function createComposePageLifecycle({ store, intentId, packageId, sourceVideoSha256, platform, initialRecord = null }) {
  let binding = initialRecord === null ? null : bindingInputFromOwner(initialRecord.owner);
  let current = initialRecord;
  if (binding && (binding.intent_id!==intentId || binding.package_id!==packageId ||
      binding.source_video_sha256!==sourceVideoSha256 || binding.platform!==platform)) throw lifecycleFailure('原页恢复生命周期scope漂移');

  async function recordOwned(rawDescriptor) {
    const descriptor = exactPlainObject(rawDescriptor, COMPOSE_DESCRIPTOR_KEYS);
    if (descriptor === null || descriptor.origin !== PLATFORM_ORIGINS[platform]) {
      throw lifecycleFailure("适配器页面归属描述必须仅含固定target/origin/path");
    }
    const candidate = {
      intent_id: intentId,
      package_id: packageId,
      source_video_sha256: sourceVideoSha256,
      platform,
      target_id: descriptor.target_id,
      origin: descriptor.origin,
      path: descriptor.path,
      upload_idempotency_key: `${intentId}:${platform}:upload`,
    };
    if (binding !== null) {
      if (!samePlainJson(candidate, binding)) throw lifecycleFailure("适配器重复声明了不同的页面归属", "UNCERTAIN");
      return composePageBindingProjection(current);
    }
    try {
      current = await store.create(candidate);
      binding = candidate;
      return composePageBindingProjection(current);
    } catch (error) {
      if (error instanceof ComposePageBindingError) {
        throw lifecycleFailure("页面归属原记录未能唯一创建");
      }
      throw error;
    }
  }

  async function recordFileBound(options) {
    const normalized = exactPlainObject(options, ["video_file_binding_sha256"]);
    if (binding === null || current === null || normalized === null ||
        !HEX64.test(normalized.video_file_binding_sha256 ?? "")) {
      throw lifecycleFailure("视频文件绑定必须在唯一页面归属之后以单一SHA记录");
    }
    if ((current.state.state === COMPOSE_PAGE_BINDING_STATES.FILE_BOUND ||
         (current.state.state === COMPOSE_PAGE_BINDING_STATES.PREPARED && current.state.submit_attempt_count === 0)) &&
        current.state.video_file_binding_sha256 === normalized.video_file_binding_sha256) {
      return composePageBindingProjection(current);
    }
    if (current.state.state !== COMPOSE_PAGE_BINDING_STATES.OWNED) {
      throw lifecycleFailure("视频文件绑定回调顺序或摘要不一致", "UNCERTAIN");
    }
    try {
      current = await store.compareAndSwapState(binding, {
        expected_revision: current.state.revision,
        expected_state: COMPOSE_PAGE_BINDING_STATES.OWNED,
        next_state: COMPOSE_PAGE_BINDING_STATES.FILE_BOUND,
        video_file_binding_sha256: normalized.video_file_binding_sha256,
      });
      return composePageBindingProjection(current);
    } catch (error) {
      if (error instanceof ComposePageBindingError) {
        throw lifecycleFailure("视频文件绑定CAS未通过", "UNCERTAIN");
      }
      throw error;
    }
  }

  async function recordPrepared(resumeState) {
    if (binding === null || current === null || plainOwnDataSnapshot(resumeState) === null) {
      throw lifecycleFailure("恢复状态必须在唯一文件绑定后以plain JSON记录", "UNCERTAIN");
    }
    if (current.state.state === COMPOSE_PAGE_BINDING_STATES.PREPARED &&
        current.state.submit_attempt_count === 0 &&
        samePlainJson(current.prepared_state, resumeState)) {
      return composePageBindingProjection(current);
    }
    if (current.state.state !== COMPOSE_PAGE_BINDING_STATES.FILE_BOUND) {
      throw lifecycleFailure("恢复状态回调顺序或内容不一致", "UNCERTAIN");
    }
    try {
      current = await store.recordPrepared(binding, {
        expected_revision: current.state.revision,
        video_file_binding_sha256: current.state.video_file_binding_sha256,
        resume_state: resumeState,
      });
      return composePageBindingProjection(current);
    } catch (error) {
      if (error instanceof ComposePageBindingError) {
        throw lifecycleFailure("恢复状态持久化CAS未通过", "UNCERTAIN");
      }
      throw error;
    }
  }

  async function recordTerminal(options) {
    const normalized = exactPlainObject(options, ["video_file_binding_sha256"]);
    if (binding === null || current === null || normalized === null ||
        !(normalized.video_file_binding_sha256 === null || HEX64.test(normalized.video_file_binding_sha256))) {
      throw lifecycleFailure("terminal回调必须绑定原页面及当前文件摘要", "UNCERTAIN");
    }
    if (current.state.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) {
      if (current.state.video_file_binding_sha256 !== normalized.video_file_binding_sha256) {
        throw lifecycleFailure("terminal回调文件摘要漂移", "UNCERTAIN");
      }
      return composePageBindingProjection(current);
    }
    if (current.state.video_file_binding_sha256 !== normalized.video_file_binding_sha256) {
      throw lifecycleFailure("terminal回调与当前文件绑定不一致", "UNCERTAIN");
    }
    try {
      current = await store.markTerminal(binding, {
        expected_revision: current.state.revision,
        video_file_binding_sha256: normalized.video_file_binding_sha256,
      });
      return composePageBindingProjection(current);
    } catch (error) {
      if (error instanceof ComposePageBindingError) {
        throw lifecycleFailure("terminal CAS未通过", "UNCERTAIN");
      }
      throw error;
    }
  }

  const api = Object.freeze({ recordOwned, recordFileBound, recordPrepared, recordTerminal });
  return Object.freeze({
    api,
    binding: () => binding,
    current: () => current,
    async claimSubmitAttempt() {
      if (binding === null || current?.state?.state !== COMPOSE_PAGE_BINDING_STATES.PREPARED ||
          current.state.submit_attempt_count !== 0) {
        throw lifecycleFailure("submit之前的PREPARED状态不唯一或已消费", "UNCERTAIN");
      }
      try {
        current = await store.claimSubmitAttempt(binding, {
          expected_revision: current.state.revision,
          video_file_binding_sha256: current.state.video_file_binding_sha256,
        });
        return composePageBindingProjection(current);
      } catch (error) {
        if (error instanceof ComposePageBindingError) {
          throw lifecycleFailure("submit CAS未通过", "UNCERTAIN");
        }
        throw error;
      }
    },
    async terminalizeDefinitive(error) {
      if (ownDataValue(error, "outcome") !== "DEFINITIVE_NOT_APPLIED" ||
          ownDataValue(error, "code") === "DOUYIN_RESUME_ALREADY_ACTIVE" || current === null ||
          current.state.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) return;
      await recordTerminal({ video_file_binding_sha256: current.state.video_file_binding_sha256 });
    },
  });
}

function safeDouyinVideoVerification(value, sourceSha256) {
  // UPLOAD_TIME_FILE_LIST (round 2 decision 1): the FileList byte proof made at
  // upload, accepted after Douyin emptied the input.
  if(!isRecord(value)||!['FILE_LIST','UPLOAD_TIME_FILE_LIST','SAME_ORIGIN_BLOB','BROWSER_CURRENT_SOURCE_BYTES',
    'TRANSCODE_FULL_TIMELINE_AV','HUMAN_ACCEPTED_VISIBLE_PREVIEW'].includes(value.scope)||
    value.source_sha256!==sourceSha256||value.byte_identity!==!['TRANSCODE_FULL_TIMELINE_AV','HUMAN_ACCEPTED_VISIBLE_PREVIEW','UPLOAD_TIME_FILE_LIST'].includes(value.scope))return null;
  return {scope:value.scope,byte_identity:value.byte_identity,source_sha256:sourceSha256,
    proof_sha256:HEX64.test(value.proof_sha256??'')?value.proof_sha256:null};
}

export function matchesDouyinResumeCollision({stored, priorState, direct, resume, manifestSha256, sourceVideoSha256}) {
  const o=stored?.owner,s=stored?.state,p=stored?.prepared_state,r=direct?.results?.douyin;
  return !!(o&&s&&p&&priorState&&resume&&r&&o.platform==='douyin'&&o.origin===PLATFORM_ORIGINS.douyin&&
    s.state==='TERMINAL'&&s.revision===3&&s.submit_attempt_count===0&&
    priorState.state==='PREPARED'&&priorState.revision===2&&priorState.submit_attempt_count===0&&
    priorState.binding_id===s.binding_id&&o.binding_id===s.binding_id&&
    priorState.video_file_binding_sha256===s.video_file_binding_sha256&&
    priorState.resume_state_sha256===s.resume_state_sha256&&stored.prepared_state_sha256===s.resume_state_sha256&&
    p.intent_id===o.intent_id&&p.platform==='douyin'&&p.target_id===o.target_id&&
    p.origin===o.origin&&p.path==='/creator-micro/content/post/video'&&
    p.upload_idempotency_key===o.upload_idempotency_key&&o.upload_idempotency_key===o.intent_id+':douyin:upload'&&
    p.package_id===o.package_id&&p.package_digest===manifestSha256&&p.video_sha256===sourceVideoSha256&&
    p.video_file_binding_sha256===s.video_file_binding_sha256&&o.source_video_sha256===sourceVideoSha256&&
    direct.schema_version===DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA&&direct.intent_id===o.intent_id&&
    direct.package_id===o.package_id&&direct.manifest_sha256===manifestSha256&&direct.source_video_sha256===sourceVideoSha256&&
    r.phase==='SUBMIT_PREFLIGHT'&&r.code==='DOUYIN_COMPOSE_VIDEO_BINDING_DRIFT'&&r.external_effect==='NOT_APPLIED'&&
    r.upload_attempted===true&&r.upload_attempt_count===1&&r.submit_attempted===false&&r.upload_ref===p.upload_ref&&
    resume.schema_version===DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA&&resume.intent_id===o.intent_id&&resume.platform==='douyin'&&
    resume.package_id===o.package_id&&resume.manifest_sha256===manifestSha256&&resume.source_video_sha256===sourceVideoSha256&&
    resume.result?.phase==='RESUME_COMPOSE'&&resume.result.code==='DOUYIN_RESUME_ALREADY_ACTIVE'&&
    resume.result.external_effect==='NOT_APPLIED'&&resume.result.upload_attempted===false&&
    resume.result.submit_attempted===false&&resume.submit_attempted===false&&resume.upload_attempted===false&&
    resume.file_selection_attempted===false&&resume.result.file_selection_attempted===false&&
    resume.result.video_file_selection_attempted===false&&resume.result.cover_file_selection_attempted===false&&
    resume.final_publication_verified===false&&direct.final_publication_verified===false&&
    Date.parse(direct.finished_at)<=Date.parse(resume.started_at)&&
    Date.parse(resume.started_at)<=Date.parse(s.updated_at)&&Date.parse(s.updated_at)<=Date.parse(resume.finished_at));
}

// A one-incident migration: the reviewed old transport persisted ownership
// before its first file command. Do not generalize this to other UNKNOWNs.
export async function recoverKuaishouPrefileFailure({hostStateRoot,composeBindings,child,loaded,inputs,
  authority,executorRevision,successor=null,clock=Date.now}) {
  const oldIntent='651c3b5e4717084a2f18c67c7603b601db61759923fc66667c84b6891c87e71e';
  if(child?.intent_id!==oldIntent)return null;
  const reject=()=>fail('KUAISHOU_PREFILE_RECOVERY_UNPROVEN','历史上传前失败证据不完整或已变化，保留UNKNOWN',409);
  const oldExecutor='866c5f7422d82092caf98da7c8a27b07293b6b26b95400da9b99efb2e2920a72';
  const transport='95e47ee5ae1b04c2749cceae162534c276d0af0142af261c68b12c4bb3c6b850';
  const currentTransport=await fileDigest(new URL('./adapters/cdp-session.js',import.meta.url));
  const reviewedTransports=[transport,'5175bce0a402a08e02c09c8527a467633770e5a01ea876a97065091161d4645e'];
  const rootId='769b3f567ea9e7f504631e05f3ddbae5ac1d75d6072330d28536532e3db192f1';
  const schema='baishang-kuaishou-prefile-recovery.v1';
  const originalRootSha='a5839dd7c3f8cc528f528d16e4731396e7e77b6230155e2156441fa9d92f29c5';
  const pins={
    [`publish-task-children/${rootId}/kuaishou-1.json`]:'078dd928226287f2f9cdbbbb6feeac4a917b75e2128ff1da56c9f657138c1283',
    [`direct-human-claims/${oldIntent}.json`]:'7f63a21a19fe783d32cb31f350c57a75119385a04040b12e467841c6ce3ba41b',
    [`direct-human-receipts/${oldIntent}.json`]:'a30e1bcc19106e278e148e580bb09f120abb62424c1ed3480d06b2779356e947',
    [`direct-human-account-policies/${oldIntent}.json`]:'7c10cf938284c008c852f5714bea70e8abd30973a296a91dd4a7ca90963ae2ff',
  };
  if(child.platform!=='kuaishou'||child.attempt!==1||child.root_id!==rootId||child.executor_revision!==oldExecutor||
    !HEX64.test(executorRevision??'')||executorRevision===oldExecutor||
    authority?.dialogueContext?.explicit_task_root_id!==rootId||
    child.manifest_path!==loaded.relativePath||child.manifest_sha256!==loaded.digest||child.package_id!==loaded.manifest.package_id||
    child.source_video_sha256!==inputs.video.sha256||child.input_digest!==inputs.inputDigest||child.content_digest!==inputs.contentDigest||
    !reviewedTransports.includes(currentTransport))reject();
  assertPublishContinuationScope(authority,{platform:'kuaishou'});
  const root=await realpath(hostStateRoot);
  const read=async path=>{
    try {
      if(await realpath(path)!==path)reject();
      const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
      try {const st=await h.stat();if(!st.isFile()||st.size>2097152)reject();
        const bytes=await h.readFile('utf8');return {value:JSON.parse(bytes),bytes,sha256:bytesDigest(Buffer.from(bytes))};
      }finally{await h.close();}
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
  };
  const names=async path=>{
    try {if(await realpath(path)!==path||!(await lstat(path)).isDirectory())reject();
      const entries=await readdir(path);if(entries.length>10000)reject();return entries;
    }catch(error){if(error.code==='ENOENT')return [];throw error;}
  };
  const id=canonicalDigest({schema,intent_id:oldIntent,original_receipt_sha256:pins[`direct-human-receipts/${oldIntent}.json`]});
  const path=join(root,'direct-human-resume-receipts',id+'.json');
  let completed=await read(path);
  const currentRoot=await read(join(root,'publish-task-results',rootId+'.json'));
  let originalBytes=completed?.value.original_task_bytes??currentRoot?.bytes;
  if(typeof originalBytes!=='string'||bytesDigest(Buffer.from(originalBytes))!==originalRootSha)reject();
  const original=JSON.parse(originalBytes),oldResult=original.results.kuaishou;
  if(!currentRoot||currentRoot.value.intent_id!==rootId||currentRoot.value.package_id!==child.package_id||
    currentRoot.value.source_video_sha256!==child.source_video_sha256||
    canonicalDigest(currentRoot.value.results?.kuaishou)!==canonicalDigest(oldResult))reject();
  const successorId=canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:rootId,platform:'kuaishou',attempt:2});
  const ownerKey=bytesDigest(Buffer.from(oldIntent+'\nkuaishou\n'));
  const evidence={schema_version:schema,intent_id:oldIntent,root_id:rootId,platform:'kuaishou',
    historical_executor_revision:oldExecutor,historical_transport_sha256:transport,
    reviewed_evidence_sha256:'d564031d16a3749cdbccd16de8d0d23738ee5e17e487f609af9dca0fee151b5e',
    original_file_sha256:pins,original_task_sha256:originalRootSha,original_result_digest:canonicalDigest(oldResult),
    manifest_sha256:loaded.digest,source_video_sha256:inputs.video.sha256,input_digest:inputs.inputDigest,
    content_digest:inputs.contentDigest,owner_key:ownerKey,owner_absent:true,scope_status:'CLEAR_AT_OBSERVATION',
    conclusion:'KNOWN_INITIAL_MANAGEMENT_FAILURE_BEFORE_FILE_COMMAND',external_effect:'NOT_APPLIED',
    historical_outcome_unchanged:true,file_selection_attempted:false,submit_attempted:false,
    successor_intent_id:successorId,successor_attempt:2,fresh_management_preflight_required:true};
  if(completed&&(canonicalDigest(Object.fromEntries(Object.keys(evidence).map(k=>[k,completed.value[k]])))!==canonicalDigest(evidence)||
    !reviewedTransports.includes(completed.value.current_transport_sha256)||
    !HEX64.test(completed.value.executor_revision??'')||completed.value.executor_revision===oldExecutor||
    !Number.isFinite(Date.parse(completed.value.observed_at??''))))reject();
  const verify=async()=>{
    for(const [relative,sha] of Object.entries(pins)){
      const record=await read(join(root,relative));if(record?.sha256!==sha)reject();
      if(relative.startsWith('publish-task-children/')&&canonicalDigest(record.value)!==canonicalDigest(child))reject();
    }
    const bindingNames=await names(join(root,'compose-page-bindings'));
    if(bindingNames.some(n=>n.startsWith(ownerKey+'.')))reject();
    const scope=await composeBindings.inspectScope({intent_id:oldIntent,platform:'kuaishou',
      package_id:child.package_id,source_video_sha256:child.source_video_sha256});
    if(scope.status!=='CLEAR_AT_OBSERVATION'||scope.blocker)reject();
    // Resume claims are writes too. An absent owner alone cannot excuse later
    // action claims or incomplete continuations. The proof itself is read-only.
    for(const directory of ['direct-human-resume-claims','direct-human-resume-receipts'])
      for(const name of await names(join(root,directory))){
        if(!name.endsWith('.json'))reject();
        if(directory==='direct-human-resume-receipts'&&name===id+'.json')continue;
        const record=await read(join(root,directory,name));if(!record)reject();
        if(record.value.intent_id===oldIntent||record.value.prior_intent_id===oldIntent)reject();
      }
    const childrenRoot=join(root,'publish-task-children',rootId);
    if((await names(childrenRoot)).some(n=>/^kuaishou-/.test(n)&&!['kuaishou-1.json','kuaishou-2.json'].includes(n)))reject();
    const next=await read(join(childrenRoot,'kuaishou-2.json'));
    if(next){
      if(!completed||!successor||canonicalDigest(next.value)!==canonicalDigest(successor)||
        successor.root_id!==rootId||successor.intent_id!==successorId||successor.platform!=='kuaishou'||successor.attempt!==2||
        successor.prefile_predecessor!==oldIntent||successor.prefile_proof_sha256!==completed.sha256||
        successor.source_video_sha256!==child.source_video_sha256||successor.manifest_sha256!==loaded.digest||
        successor.input_digest!==inputs.inputDigest||successor.content_digest!==inputs.contentDigest)reject();
    }else if(successor)reject();
    for(const dir of ['direct-human-claims','direct-human-receipts'])
      if(await read(join(root,dir,successorId+'.json')))reject();
  };
  await verify();
  if(!completed){
    if(successor)reject();
    const proof={...evidence,original_task_bytes:originalBytes,executor_revision:executorRevision,current_transport_sha256:currentTransport,
      observed_at:new Date(clock()).toISOString()};
    await ensurePrivateDirectory(dirname(path));
    let h;
    try{h=await open(path,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_NOFOLLOW,0o400);}
    catch(error){if(error.code==='EEXIST')reject();throw error;}
    try{await h.writeFile(JSON.stringify(proof)+'\n');await h.sync();}finally{await h.close();}
    const dir=await open(dirname(path),fsConstants.O_RDONLY);try{await dir.sync();}finally{await dir.close();}
    completed=await read(path);
  }
  await verify();
  return {path,sha256:completed.sha256,persisted:true,successor_intent_id:successorId};
}

// PB-06: read every selected platform's final copy and compare it with the
// registry limits. Runs before any adapter call; never truncates.
async function readPlatformCopy(loaded, platform, { validatePublication = true } = {}) {
  const source = await resolveManifestAsset(loaded, platform, "copy", validatePublication);
  const bytes = await readFile(source.path);
  if ((loaded.assertAssetPath || !validatePublication) && source.declaredSha256 && bytesDigest(bytes) !== source.declaredSha256)
    fail("DIRECT_PUBLISH_ASSET_HASH_MISMATCH", "文案与作品清单不一致", 409);
  const text = copyAssetText(source, bytes, { validatePublication });
  // The identity projection returns only the verified video digest. No copy from it can authorize a write.
  return validatePublication ? normalizeDirectCopy(platform, text) : { text };
}

// Blocking violations throw before any page opens; warn-only ones are returned
// (shown on the confirm card) and never stop publishing.
export async function assertCopyWithinLimits(loaded, platforms, overrides = undefined) {
  const issues = [];
  for (const platform of platforms) {
    const normalized = await readPlatformCopy(loaded, platform);
    issues.push(...checkCopyLimits(platform, normalized.fields ?? {}, effectiveCopyLimits(platform, overrides)));
  }
  const blocking = issues.filter(issue => issue.severity !== 'warn');
  if (blocking.length) throw copyLimitError(blocking);
  return issues.filter(issue => issue.severity === 'warn');
}

// Round 5 (A3, owner 13 Oct): 定时 is offered on WeChat Channels only, 24 hours or
// one calendar month ahead. Douyin and Kuaishou get a clear refusal, never an
// immediate publish in its place.
const SCHEDULE_PLATFORM_NAMES = { douyin: '抖音', kuaishou: '快手', wechat_channels: '视频号' };
function assertScheduleOffered(platform, supplied) {
  const schedule = isRecord(supplied) ? supplied.schedule : undefined;
  if (schedule === undefined || schedule === 'IMMEDIATE') return;
  const offered = getPlatformRegistration(platform)?.publicationModes?.schedulePolicies ?? [];
  if (offered.includes(supplied.schedule_policy)) return;
  const error = new PlatformBridgeError('PUBLISH_SCHEDULE_NOT_OFFERED', offered.length
    ? `${SCHEDULE_PLATFORM_NAMES[platform] ?? platform}只支持 24 小时后或一个月后的定时发布；没有上传。请改成其中一种，或改为立即发布。`
    : `${SCHEDULE_PLATFORM_NAMES[platform] ?? platform}不支持定时发布（目前只有视频号可以定时，24 小时后或一个月后）；没有上传。请改为立即发布，或只在视频号上定时。`, 409);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.external_writes_performed = false;
  throw error;
}

// Every place a schedule can come from: the manifest's per-platform entries, its
// publication_modes, and the tool's publicationModes assertions.
function assertSchedulesOffered(manifest, modes = undefined) {
  for (const source of [manifest?.platforms, manifest?.publication_modes, modes])
    if (isRecord(source)) for (const [platform, supplied] of Object.entries(source))
      if (getPlatformRegistration(platform)) assertScheduleOffered(platform, supplied);
}

const EXPLICIT_ACCOUNT = account => typeof account === 'string' && account && !['current_session', '当前会话'].includes(account);

// PB-01 card facts: everything the user approves, read from the manifest and
// read-only checks. No page is opened unless the manifest names an explicit
// account, and then only the existing read-only identity check.
// Earlier publish attempts of the same work (same manifest path or bytes). The
// card shows them so a second fresh task is never confirmed unknowingly.
async function priorPublishAttempts(hostStateRoot, loaded, videoSha256 = null) {
  const root = join(hostStateRoot, "direct-human-claims");
  let names = [];
  try { names = (await readdir(root)).filter(name => /^[0-9a-f]{64}\.json$/u.test(name)).slice(0, 5000); } catch { return []; }
  const found = [];
  for (const name of names) {
    try {
      const claim = JSON.parse(await readFile(join(root, name), "utf8"));
      const sameVideo = Boolean(videoSha256 && claim?.source_video_sha256 === videoSha256);
      if (claim?.manifest_sha256 !== loaded.digest && claim?.manifest_path !== loaded.relativePath && !sameVideo) continue;
      found.push({ intent_id: claim.task_root_id ?? claim.intent_id, claimed_at: claim.claimed_at ?? null,
        platforms: Array.isArray(claim.requested_platforms) ? claim.requested_platforms : [], same_bytes: claim.manifest_sha256 === loaded.digest,
        same_video: sameVideo });
    } catch { /* unreadable claims are not evidence either way */ }
  }
  const unique = [...new Map(found.map(item => [item.intent_id, item])).values()];
  return unique.sort((a, b) => String(b.claimed_at).localeCompare(String(a.claimed_at))).slice(0, 10);
}

// PB-01: everything that will reach the platforms, as digests. The card and the
// intent carry content_sha256; the publisher re-checks each sealed byte stream.
async function approvedContent(loaded, platforms, { validatePublication = true } = {}) {
  const video = await resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, platforms[0], "video"), "video");
  const perPlatform = {}, normalizedByPlatform = {};
  for (const platform of [...platforms].sort()) {
    const normalized = await readPlatformCopy(loaded, platform, { validatePublication: validatePublication || platform !== 'wechat_channels' });
    const portrait = await resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, platform, "portrait"), `${platform}.portrait_cover`);
    const landscape = await resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, platform, "landscape"), `${platform}.landscape_cover`);
    const supplied = isRecord(loaded.manifest.platforms?.[platform]) ? loaded.manifest.platforms[platform] : {};
    assertScheduleOffered(platform, supplied);
    if ((loaded.assertAssetPath || !validatePublication) && [video,portrait,landscape].some(asset => asset.declaredSha256 && asset.sha256 !== asset.declaredSha256))
      fail('DIRECT_PUBLISH_ASSET_HASH_MISMATCH','成片或封面与作品清单不一致',409);
    normalizedByPlatform[platform] = normalized;
    perPlatform[platform] = {
      copy_text_sha256: bytesDigest(Buffer.from(normalized.text, "utf8")),
      portrait_sha256: portrait.sha256,
      landscape_sha256: landscape.sha256,
      publication_mode: { visibility: 'PUBLIC', ...normalizePublicationMode(platform, supplied) },
    };
  }
  const content = { manifest_sha256: loaded.digest, video_sha256: video.sha256, platforms: perPlatform };
  return { video, content, content_sha256: canonicalDigest(content), normalizedByPlatform };
}

async function confirmationCardFacts(loaded, platforms, adapter, hostStateRoot = null) {
  const { video, content_sha256, normalizedByPlatform } = await approvedContent(loaded, platforms);
  const items = [];
  for (const platform of platforms) {
    const normalized = normalizedByPlatform[platform];
    const covers = [];
    for (const [role, kind] of [['portrait_3_4', 'portrait'], ['landscape_4_3', 'landscape']]) {
      if (!getPlatformRegistration(platform).coverRoles.includes(role)) continue;
      const asset = await resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, platform, kind), `${platform}.${kind}_cover`);
      covers.push({ role, sha256: asset.sha256, byte_size: asset.size, workspace_path: relative(dirname(loaded.path), asset.path) });
    }
    const supplied = isRecord(loaded.manifest.platforms?.[platform]) ? loaded.manifest.platforms[platform] : {};
    const account = typeof supplied.account === 'string' && supplied.account ? supplied.account : DEFAULT_ACCOUNTS[platform];
    items.push({
      platform,
      ...normalized.fields,
      topics: [...String(normalized.fields?.description ?? '').matchAll(/#([^#\s]+)/gu)].map(match => `#${match[1]}`),
      covers,
      publication_mode: { visibility: 'PUBLIC', ...normalizePublicationMode(platform, supplied) },
      account: { expected: account, status: EXPLICIT_ACCOUNT(account) ? 'NOT_CHECKED' : 'CURRENT_SESSION_NAME_NOT_READ' },
      // Fields read from the copy that the platform form never receives (not shown as published copy).
      ...(platform === 'kuaishou' ? { not_sent: ['title'] } : {}),
    });
  }
  // Read-only account check, after copy limits passed and only for explicit accounts.
  for (const item of items) {
    if (!EXPLICIT_ACCOUNT(item.account.expected) || typeof adapter?.readAccountIdentity !== 'function') continue;
    try {
      const observed = await adapter.readAccountIdentity({ platform: item.platform, origin: PLATFORM_ORIGINS[item.platform],
        account: item.account.expected, identityCheckMode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE });
      item.account.status = observed?.sessionVerified !== true ? 'NOT_LOGGED_IN'
        : observed?.accountVerified === true ? 'MATCHED' : 'MISMATCH';
    } catch (error) {
      item.account.status = 'UNKNOWN';
      item.account.reason_code = typeof error?.code === 'string' && SAFE_OPERATION_CODE.test(error.code) ? error.code : 'ACCOUNT_READ_FAILED';
    }
  }
  return {
    manifest_path: loaded.relativePath,
    manifest_sha256: loaded.digest,
    content_sha256,
    package_id: loaded.manifest.package_id,
    video: { sha256: video.sha256, byte_size: video.size, duration_seconds: await readMp4DurationSeconds(video.path) },
    platforms: items,
    prior_attempts: hostStateRoot ? await priorPublishAttempts(hostStateRoot, loaded, video.sha256) : [],
  };
}

export function createDirectHumanPublisher({ workspaceRoot, hostStateRoot, adapter: adapterOrGetter, clock = Date.now, copyLimits = undefined,
  requireVerifiedIntent = true, taskStates: suppliedTaskStates = undefined } = {}) {
  let hostManifestAccess = null;
  const loadManifest = (root, path, frozenBytes = null) => readManifest(root, path, frozenBytes, hostManifestAccess);
  const readOriginal = run => hostManifestAccess ? hostManifestAccess.readOnly(run) : run();
  for (const platform of PLATFORMS) effectiveCopyLimits(platform, copyLimits);
  if (typeof workspaceRoot !== "string" || !isAbsolute(workspaceRoot) ||
      typeof hostStateRoot !== "string" || !isAbsolute(hostStateRoot) ||
      (!isRecord(adapterOrGetter) && typeof adapterOrGetter !== "function") || typeof clock !== "function") {
    throw new TypeError("createDirectHumanPublisher requires absolute roots, adapter, and clock");
  }
  // PB-09 (round 6): the state machine is on by default (its store is created lazily
  // on the first write); only a test that must see the executor alone passes `taskStates: false`.
  const taskStates = suppliedTaskStates === false ? null : (suppliedTaskStates ?? createPublishTaskStateStore({ hostStateRoot, clock }));
  const operations = createPublishOperationLifecycle();
  const effectObservers = new Set(), effectSourceId = randomUUID();
  let effectSequence = 0, pendingEffects = 0, pendingOperations = 0, effectsClosed = false, effectsDrained = false;
  let operationSequence = 0;
  let effectAdapter, effectAdapterSeen = false, effectSourceChanged = false;
  function runEffectOperation(signal, operation, assertActivePlan) {
    pendingOperations++; operationSequence++;
    const result = operations.run(signal, operation, async platform => {
      await assertActivePlan?.(platform);
      await hostManifestAccess?.assertCurrent();
    });
    result.then(() => { pendingOperations--; operationSequence++; }, () => { pendingOperations--; operationSequence++; });
    return result;
  }
  function observeEffects(callback) {
    if (typeof callback !== 'function') throw new TypeError('observeEffects requires a synchronous callback');
    const installedAt = new Date().toISOString(), observerId = randomUUID();
    const initialSequence = effectSequence, initialPending = pendingOperations + pendingEffects;
    let moduleSha256 = null, guardModuleSha256 = null;
    const observer = { callback, failed: false, active: true, sequence: initialSequence };
    try {
      moduleSha256 = bytesDigest(readFileSync(new URL(import.meta.url)));
      guardModuleSha256 = bytesDigest(readFileSync(new URL('./publish-task-state.js', import.meta.url)));
    } catch { observer.failed = true; }
    effectObservers.add(observer);
    const read = () => {
        const active = observer.active && !effectsClosed;
        return Object.freeze({ active, failed: observer.failed, sequence: effectSequence, initialSequence,
          sourceId: effectSourceId, observerId, moduleSha256, guardModuleSha256, installedAt,
          pending: pendingOperations, pendingEffects, initialPending, drained: effectsDrained, observedSequence: observer.sequence, operationSequence,
          sourceChanged: effectSourceChanged, historicalPending: 'UNKNOWN',
          coverage: active && !observer.failed && Number.isSafeInteger(effectSequence) && observer.sequence === effectSequence && taskStates && !effectSourceChanged
            && initialPending === 0 && pendingOperations === 0 && pendingEffects === 0 ? 'KNOWN' : 'UNKNOWN',
          scope: 'CURRENT_SOURCE_INVOCATIONS' });
      };
    return Object.freeze({
      // r15 read() remains synchronous. Inventory is an explicit awaited read.
      read: options => options?.inventory === true ? (async () => {
        const before = read();
        const inventoryStore = await readPublishEffectInventory({ hostStateRoot, workspaceRoot });
        try {
          if (bytesDigest(readFileSync(new URL(import.meta.url))) !== moduleSha256
            || bytesDigest(readFileSync(new URL('./publish-task-state.js', import.meta.url))) !== guardModuleSha256) effectSourceChanged = true;
        } catch { effectSourceChanged = true; }
        const after = read();
        if (typeof taskStates?.root !== 'string' || resolve(taskStates.root) !== resolve(join(hostStateRoot, 'publish-task-state'))
          || before.coverage !== 'KNOWN' || after.coverage !== 'KNOWN' || before.sequence !== after.sequence
          || before.operationSequence !== after.operationSequence || !Number.isSafeInteger(operationSequence)) inventoryStore.completeness = 'UNKNOWN';
        return Object.freeze({ ...after, inventoryStore: Object.freeze(inventoryStore) });
      })() : read(),
      dispose: () => { observer.active = false; effectObservers.delete(observer); },
    });
  }
  function observeAdapterInvocation(method, request, task) {
    effectSequence++; pendingEffects++;
    const intentId = HEX64.test(task?.intentId ?? '') ? task.intentId : null;
    const platform = PLATFORMS.includes(task?.platform) ? task.platform : null;
    const requestId = intentId && platform && request?.idempotencyKey === intentId + ':' + platform + ':' + method
      ? request.idempotencyKey : null;
    const event = Object.freeze({ sourceId: effectSourceId, sequence: effectSequence,
      kind: method === 'upload' ? 'uploads' : 'posts', intentId, platform, requestId,
      taskId: HEX64.test(task?.taskId ?? '') ? task.taskId : null,
      ownerKey: null, sessionId: null, binding: 'UNKNOWN', outcome: 'INVOKED' });
    for (const observer of [...effectObservers]) {
      if (observer.sequence + 1 !== effectSequence) observer.failed = true;
      observer.sequence = effectSequence;
      try {
        const returned = observer.callback(event);
        if (returned !== undefined) {
          observer.failed = true;
          void Promise.resolve(returned).catch(() => {});
        }
      } catch { observer.failed = true; }
    }
    return () => { pendingEffects--; };
  }
  const boundAdapterOwner = Symbol("bound adapter owner");
  const rawAdapter = adapterOrGetter;
  adapterOrGetter = async () => {
    operations.check();
    const adapter = typeof rawAdapter === "function" ? await rawAdapter() : rawAdapter;
    operations.check();
    if (effectAdapterSeen && effectAdapter !== adapter) effectSourceChanged = true;
    effectAdapter = adapter; effectAdapterSeen = true;
    if (adapter && typeof adapter.adapterVersions === "function") BOUND_ADAPTERS.set(hostStateRoot, { owner: boundAdapterOwner, adapter });
    // PB-09 (round 6): every write goes through the per-task, per-platform state machine.
    return operations.bindAdapter(taskStates ? guardAdapterWithTaskState(adapter, taskStates, resolveTaskForRequest, observeAdapterInvocation) : adapter);
  };
  // PB-09: which task and platform an adapter request belongs to, and the click (or plan) that allows it.
  const taskStateContext = new AsyncLocalStorage();
  // PB-09 for the two Douyin page actions whose adapter request has no intent id
  // (the cover-tile click and the failed-upload close): admitted on the task's record
  // like any page continuation, so a stopped or possibly submitted platform refuses them.
  // R7A B2: chat B's adapter step hook (interface v2.2 §7) feeds PB-09. Claims
  // (FILE_SELECTED, SUBMIT_CLICKED) were already written by the guard before the adapter
  // call; the hook confirms the record holds them, or the adapter does not act. Facts
  // (UPLOADED, COVERS_APPLIED, FORM_FILLED) move the record forward (never back). A
  // bundle without the hook (step_hook null) keeps today's progress source: the
  // executor's own compose-page record, which is still read after each step.
  const stepHookSupported = (adapter, platform) => {
    if (typeof adapter?.adapterVersions !== 'function') return true; // shipped drivers and test fakes
    try { return adapter.adapterVersions()?.versions?.[platform]?.step_hook === 'huizuo-adapter-step.v1'; } catch { return false; }
  };
  const onStepFor = (adapter, intentId, platform) => {
    if (!taskStates || !stepHookSupported(adapter, platform)) return {};
    return { onStep: async event => {
      const task = await resolveTaskForRequest({ intentId, platform });
      const record = task ? await taskStates.get(task.taskId, platform) : null;
      if (!record) fail('PUBLISH_TASK_STATE_MISSING', '该平台没有经确认的发布状态；未执行平台操作', 409);
      if (event?.step === 'FILE_SELECTED' || event?.step === 'SUBMIT_CLICKED') {
        if (record.state !== event.step) fail('PUBLISH_TASK_STATE_TRANSITION_REFUSED', '发布状态没有预先记录这一步；未执行平台操作', 409);
        return;
      }
      if (!['UPLOADED', 'COVERS_APPLIED', 'FORM_FILLED'].includes(event?.step)) return;
      await taskStates.advanceTo(task.taskId, platform, event.step, { reason: `ADAPTER_STEP:${event.step}` });
    } };
  };
  // R7A B1.1 review: a platform where this work already has a publish record (PB-09 or an earlier claim) keeps its mode.
  const modeLocked = async (manifestPath, platform) => {
    const binding = await api.readManifestBinding(manifestPath, [platform]).catch(() => null);
    if (!binding?.package_id || !binding.content?.video_sha256) return true;
    const work = { package_id: binding.package_id, video_sha256: binding.content.video_sha256 };
    if (taskStates && (await taskStates.recordsForWork(work, platform)).length) return true;
    const loaded = await loadManifest(workspaceRoot, manifestPath);
    return (await priorPublishAttempts(hostStateRoot, loaded, work.video_sha256)).some(a => (a.platforms ?? []).includes(platform));
  };
  const admitPageAction = async (intentId, platform) => {
    if (!taskStates) return;
    await admitTaskAction(taskStates, await resolveTaskForRequest({ intentId, platform }), 'CONTINUE_COMPOSE');
  };
  const withTaskStateContext = (authority, fn) => taskStateContext.run({ approval: verifiedApprovalOf(authority) ?? null, authority }, fn);
  async function resolveTaskForRequest(request) {
    const intentId = request?.intentId, platform = request?.platform;
    if (!HEX64.test(intentId ?? '') || !PLATFORMS.includes(platform)) return null;
    let claim = null;
    try { claim = JSON.parse(await readFile(join(await realpath(hostStateRoot), 'direct-human-claims', `${intentId}.json`), 'utf8')); } catch { claim = null; }
    const approval = taskStateContext.getStore()?.approval ?? null;
    const authorization = approval ? { kind: approval.plan ? 'PLAN' : approval.conversation ? 'CONVERSATION' : 'CARD', intent_id: approval.intent_id }
      : (requireVerifiedIntent ? null : { kind: 'TEST' });
    const videoSha256 = request?.sealedAssets?.video?.sha256 ?? claim?.source_video_sha256 ?? null;
    // Only a page record that does not exist is "no page"; an unreadable or drifted one is { unreadable: true } (fail closed).
    const binding = async id => {
      try { return await composeBindings.loadByIntentPlatform({ intent_id: id, platform }); }
      catch (error) {
        if (error?.code === 'COMPOSE_PAGE_BINDING_NOT_FOUND') return null;
        if (error?.code === 'COMPOSE_PAGE_BINDING_ROOT_UNSAFE' && !(await lstat(join(hostStateRoot, 'compose-page-bindings')).then(() => true, () => false))) return null;
        return { unreadable: true };
      }
    };
    const context = taskStateContext.getStore();
    return { taskId: HEX64.test(claim?.task_root_id ?? '') ? claim.task_root_id : intentId, intentId, platform, authorization,
      // A repost after the user's deleted-published-work fact, or an outright republication instruction, may publish the same work again.
      allowSameWork: context?.authority ? hasAuthorityRepost(context.authority, platform) || hasAuthorityRepublish(context.authority, platform) : false,
      work: { package_id: request?.packageId ?? null, video_sha256: videoSha256 },
      composeState: async () => {
        const stored = await binding(intentId);
        return stored?.state?.state === COMPOSE_PAGE_BINDING_STATES.PREPARED ? 'FORM_FILLED'
          : stored?.state?.state === COMPOSE_PAGE_BINDING_STATES.FILE_BOUND ? 'UPLOADED' : null;
      },
      // The executor's own durable proof that an earlier attempt had no effect: its
      // receipt is zero-effect (no submit, nothing applied), or its page was retired
      // with no submit (the user's deletion fact and a read-only absence proof).
      retired: async id => {
        if (!HEX64.test(id ?? '')) return false;
        const stored = await binding(id);
        if (stored?.unreadable) return false;
        if (stored?.state && stored.state.submit_attempt_count !== 0) return false;
        if (stored?.state?.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) return true;
        // A page that is still open (OWNED, FILE_BOUND, PREPARED) is never retired by a receipt alone.
        if (stored?.state) return false;
        const receipt = await taskReceipt(id).catch(() => null);
        return Boolean(receipt?.results?.[platform]) && taskZeroEffect(receipt.results[platform]);
      },
      // R9A C1: a designed repair's try (set by the resume path below), recorded once on its first guarded action.
      useRepair: async () => {
        const tryNow = context?.repairTry;
        if (!taskStates || !tryNow || tryNow.platform !== platform) return;
        // A refused try stays refused for every later action of this resume.
        if (tryNow.refused) throw tryNow.refused;
        if (tryNow.used) return;
        try { await taskStates.useRepair(HEX64.test(claim?.task_root_id ?? '') ? claim.task_root_id : intentId, platform, tryNow.kind); }
        catch (error) { if (error?.code === 'PUBLISH_TASK_REPAIR_USED') tryNow.refused = error; throw error; }
        tryNow.used = true;
      },
      // A page started before PB-09 (no record yet): its state from the executor's records.
      bootstrapState: async () => {
        if (!claim) return null;
        const stored = await binding(intentId);
        if (stored?.unreadable) return 'UNKNOWN_AFTER_SUBMIT';
        const page = stored?.state;
        if (!page) return 'FILE_SELECTED';
        if (page.submit_attempt_count !== 0 || page.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) return 'UNKNOWN_AFTER_SUBMIT';
        if (page.state === COMPOSE_PAGE_BINDING_STATES.PREPARED) return 'FORM_FILLED';
        if (page.state === COMPOSE_PAGE_BINDING_STATES.FILE_BOUND) return 'UPLOADED';
        return 'FILE_SELECTED';
      } };
  }
  const consumed = new Set();
  const taskSubsetToken = Symbol('internal authorized task subset');
  const activeTasks = new Map();
  let recoveryCodeDigest;
  const recoveryRevision = () => recoveryCodeDigest ??= Promise.all([
    './direct-human-publisher.js','./publication-mode.js','./adapters/douyin.js','./adapters/wechat-channels.js','./adapters/kuaishou.js',
  ].map(file=>fileDigest(new URL(file,import.meta.url)))).then(values=>canonicalDigest(values));
  const composeBindings = createComposePageBindingStore({
    rootDir: join(hostStateRoot, "compose-page-bindings"),
    clock,
  });

  async function openCoverUploadChooser(input,authority) {
    const args=exactPlainObject(input,['manifestPath','platform','intentId','coverAction']);
    const auth=exactPlainObject(authority,['humanMessageId','turn','authorizationText','capturedAt']);
    if(!args||args.platform!=='douyin'||!['OPEN_UPLOAD_CHOOSER','SWITCH_LANDSCAPE_TAB'].includes(args.coverAction)||typeof args.manifestPath!=='string'||!HEX64.test(args.intentId??''))fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面入口需要原意图四参数',400);
    const landscapeTab=args.coverAction==='SWITCH_LANDSCAPE_TAB';
    if(!auth||typeof auth.humanMessageId!=='string'||!auth.humanMessageId||!Number.isSafeInteger(auth.turn)||auth.turn<0||!Number.isFinite(Date.parse(auth.capturedAt)))fail('DIRECT_PUBLISH_RESUME_AUTHORITY_INVALID','需要已确认的发布任务来源绑定',409);
    assertPublishContinuationScope(authority,input);
    const loaded=await loadManifest(workspaceRoot,args.manifestPath);
    const video=await resolveAsset(loaded.baseDir,sourceAsset(loaded.manifest,'douyin','video'),'video');
    const stored=await composeBindings.loadByIntentPlatform({intent_id:args.intentId,platform:'douyin'});
    const check=s=>s.owner.package_id===loaded.manifest.package_id&&s.owner.source_video_sha256===video.sha256&&s.owner.origin===PLATFORM_ORIGINS.douyin&&s.owner.upload_idempotency_key===`${args.intentId}:douyin:upload`&&s.state.state==='FILE_BOUND'&&s.state.revision===1&&s.state.submit_attempt_count===0;
    if(!check(stored))fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','只允许原FILE_BOUND未提交页面点击封面入口',409);
    const adapter=typeof adapterOrGetter==='function'?await adapterOrGetter():adapterOrGetter;
    if(!adapter?.platforms?.includes('douyin')||typeof adapter.openCoverUploadChooser!=='function')fail('DIRECT_PUBLISH_RESUME_ADAPTER_UNAVAILABLE','Host缺少封面入口点击能力',503);
    let claim=null;
    await admitPageAction(args.intentId,'douyin');
    const raw=await adapter.openCoverUploadChooser({platform:'douyin',origin:PLATFORM_ORIGINS.douyin,coverAction:args.coverAction,
      composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
      beforeClick:async()=>{
        const fresh=await composeBindings.loadByIntentPlatform({intent_id:args.intentId,platform:'douyin'});
        if(!check(fresh)||fresh.owner.target_id!==stored.owner.target_id)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','点击前原页状态漂移',409);
        claim=await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from((landscapeTab?'douyin-top-landscape-tab:':'douyin-cover-upload-entry:')+args.intentId)),{schema_version:landscapeTab?'douyin-top-landscape-tab-once.v1':'douyin-cover-upload-entry-once.v1',intent_id:args.intentId,human_message_id:auth.humanMessageId});
      }});
    const result={schema_version:landscapeTab?'baishang-douyin-top-landscape-tab.v1':'baishang-douyin-cover-upload-entry.v1',intent_id:args.intentId,platform:'douyin',package_id:loaded.manifest.package_id,manifest_sha256:loaded.digest,
      status:['TOP_TAB_NOT_READY','TOP_TAB_CLICK_UNCERTAIN','LANDSCAPE_TAB_ACTIVE','ENTRY_NOT_UNIQUE_OR_NOT_READY','ENTRY_DRIFT_BEFORE_CLICK','CLICK_UNCERTAIN','FILE_CHOOSER_REQUEST_OBSERVED','CHOOSER_UNCONFIRMED'].includes(raw?.status)?raw.status:'CHOOSER_UNCONFIRMED',
      ...(landscapeTab?{landscape_ready:raw?.landscape_ready===true}:{}),
      click_attempted:raw?.click_attempted===true,file_chooser_observed:raw?.file_chooser_observed===true,chooser_input_bound:raw?.chooser_input_bound===true,
      entry_diagnostic:{ready:raw?.entry_diagnostic?.ready===true,reason:['WRONG_PAGE','TILE_COUNT','TILE_SHAPE','PORTRAIT_SCOPE','NORMAL_INPUT','OCCLUDED','READY'].includes(raw?.entry_diagnostic?.reason)?raw.entry_diagnostic.reason:null,
        ...Object.fromEntries(['tile_count','normal_input_count','scope_depth'].map(k=>[k,Number.isSafeInteger(raw?.entry_diagnostic?.[k])&&raw.entry_diagnostic[k]>=0&&raw.entry_diagnostic[k]<=1000?raw.entry_diagnostic[k]:null]))},
      file_selection_attempted:false,video_file_selection_attempted:false,submit_attempted:false,final_publication_verified:false,
      screenshot_evidence:safeScreenshotReference(raw?.screenshot_evidence,hostStateRoot),claim,observed_at:new Date(clock()).toISOString()};
    if(result.status==='FILE_CHOOSER_REQUEST_OBSERVED'&&(!claim||!result.click_attempted||!result.file_chooser_observed||!result.chooser_input_bound))result.status='CHOOSER_UNCONFIRMED';
    if(result.status==='LANDSCAPE_TAB_ACTIVE'&&(!claim||!result.click_attempted||!result.landscape_ready))result.status='TOP_TAB_CLICK_UNCERTAIN';
    const receipt=await persistResumeReceipt(hostStateRoot,bytesDigest(Buffer.from((landscapeTab?'cover-landscape-tab-result:':'cover-entry-result:')+args.intentId+':'+auth.humanMessageId)),result);
    return {...result,receipt};
  }

  async function reconcileAbsentKuaishou(input,authority) {
    const args=exactPlainObject(input,['manifestPath','platform','intentId']);
    if(args.platform!=='kuaishou'||!HEX64.test(args.intentId??'')||typeof args.manifestPath!=='string')
      fail('DELETED_DRAFT_INPUT_INVALID','快手收口需要精确旧意图',400);
    if(!isRecord(authority)||typeof authority.humanMessageId!=='string'||!authority.humanMessageId||
      !Number.isSafeInteger(authority.turn)||!hasAuthorityCleanupFact(authority,'kuaishou','DRAFT_ABSENT'))
      fail('DELETED_DRAFT_ACK_REQUIRED','缺少当前人工对快手没有旧上传的事实说明',409);
    const loaded=await loadManifest(workspaceRoot,args.manifestPath);
    const video=await resolveAsset(loaded.baseDir,sourceAsset(loaded.manifest,'kuaishou','video'),'video');
    const stored=await composeBindings.loadByIntentPlatform({intent_id:args.intentId,platform:'kuaishou'});
    if(stored.owner.package_id!==loaded.manifest.package_id||stored.owner.source_video_sha256!==video.sha256||
      stored.owner.origin!==PLATFORM_ORIGINS.kuaishou||stored.owner.path!=='/article/publish/video'||
      stored.owner.upload_idempotency_key!==`${args.intentId}:kuaishou:upload`||stored.state.state!==COMPOSE_PAGE_BINDING_STATES.OWNED||
      stored.state.revision!==0||stored.state.submit_attempt_count!==0||stored.state.video_file_binding_sha256!==null)
      fail('DELETED_DRAFT_BINDING_REFUSED','仅收口同包同源OWNED/rev0/submit0快手旧占用',409);
    const cleanupSource=readResolvedCleanupIntent(authority) ? await boundDraftCleanupSource(authority,stored) : null;
    const adapter=typeof adapterOrGetter==='function'?await adapterOrGetter():adapterOrGetter;
    if(!adapter?.platforms?.includes('kuaishou')||['inspectBoundCompose','readCreator','inspectUploadReadiness'].some(k=>typeof adapter[k]!=='function'))
      fail('DELETED_DRAFT_INSPECTION_MISSING','缺少快手精确原页和当前空态核验能力',503);
    let absent=false;
    try {await adapter.inspectBoundCompose({platform:'kuaishou',origin:PLATFORM_ORIGINS.kuaishou,
      composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
      sourceVideo:{path:'video.mp4',sha256:video.sha256,byteSize:video.size}});}
    catch(error){absent=ownDataValue(error,'code')==='ACTION_PAGE_BINDING_NOT_FOUND';}
    if(!absent)fail('DELETED_DRAFT_CURRENT_STATE_UNCERTAIN','旧原target仍存在或缺失证据不确定',409);
    const copy=await resolveAsset(loaded.baseDir,sourceAsset(loaded.manifest,'kuaishou','copy'),'kuaishou.copy');
    const normalized=normalizeDirectCopy('kuaishou',new TextDecoder('utf-8',{fatal:true}).decode(await readFile(copy.path)));
    const observed=await adapter.readCreator({platform:'kuaishou',origin:PLATFORM_ORIGINS.kuaishou,
      account:loaded.manifest.platforms?.kuaishou?.account??DEFAULT_ACCOUNTS.kuaishou,
      identityCheckMode:CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED,candidate:{assetSha256:video.sha256,workMatch:normalized.workMatch}});
    const e=observed?.evidence;
    if(observed?.accountVerified!==true||observed?.sessionVerified!==true||observed?.operatorVerified!==true||observed?.duplicateFound!==false||
      e?.result_set_complete!==true||e.filter_query_bound!==true||e.total_result_count!==0||e.management_row_count!==0||
      e.management_negative_proof!=='EXPLICIT_EMPTY_STABLE'||!Number.isSafeInteger(e.management_proof_samples)||e.management_proof_samples<3||
      !Number.isFinite(e.management_proof_span_ms)||e.management_proof_span_ms<2000)
      fail('DELETED_DRAFT_CURRENT_STATE_UNCERTAIN','快手当前账号及完整稳定空搜索证明不足',409);
    const readiness=await adapter.inspectUploadReadiness({platform:'kuaishou',origin:PLATFORM_ORIGINS.kuaishou});
    const ex=readiness?.existing_compose;
    const cleanPage=p=>['selected_video_count','editor_count','editable_editor_count','video_element_count'].every(k=>p?.[k]===0)&&
      ['old_draft_prompt','busy_text_present','cover_text_present'].every(k=>p?.[k]===false)&&
      ['selected_video_sizes','cover_control_labels','failure_markers','percentage_values'].every(k=>Array.isArray(p?.[k])&&p[k].length===0);
    if(readiness?.form_ready!==true||readiness.video_candidate_count!==1||readiness.empty_video_candidate_count!==1||
      readiness.file_selection_attempted!==false||readiness.submit_attempted!==false||!ex||ex.truncated!==false||
      !Number.isSafeInteger(ex.page_count)||ex.page_count<0||ex.page_count>8||!Array.isArray(ex.pages)||ex.pages.length!==ex.page_count||!ex.pages.every(cleanPage))
      fail('DELETED_DRAFT_CURRENT_STATE_UNCERTAIN','快手新预检或既有发表页不是完整空态',409);
    const proof={schema_version:'baishang-user-absent-upload-proof.v1',platform:'kuaishou',intent_id:args.intentId,
      package_id:loaded.manifest.package_id,source_video_sha256:video.sha256,authorization_sha256:bytesDigest(Buffer.from(authority.authorizationText)),
      ...(cleanupSource?{cleanup_fact_source:cleanupSource}:{}),
      user_report:'NO_OLD_UPLOAD',historical_outcome_unchanged:true,prior_state_revision:0,original_target_not_found:true,
      current_account_verified:true,filtered_empty_verified:true,empty_upload_surfaces_verified:true,
      observed_at:new Date(clock()).toISOString(),external_writes_performed:false};
    const id=bytesDigest(Buffer.from('user-absent-kuaishou:'+args.intentId+':0'));
    const proofReceipt=await persistResumeReceipt(hostStateRoot,id,proof);
    if(!proofReceipt.persisted)fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','快手收口证明未固定',409);
    const file=await open(proofReceipt.path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);try{await file.sync();}finally{await file.close();}
    const directory=await open(dirname(proofReceipt.path),fsConstants.O_RDONLY);try{await directory.sync();}finally{await directory.close();}
    const terminal=await composeBindings.markTerminal(bindingInputFromOwner(stored.owner),{expected_revision:0,video_file_binding_sha256:null});
    const result={schema_version:'baishang-user-absent-upload-reconciliation.v1',status:'USER_REPORTED_ABSENCE_RECONCILED',platform:'kuaishou',
      intent_id:args.intentId,state:terminal.state.state,revision:terminal.state.revision,submit_attempt_count:0,proof:proofReceipt,
      historical_outcome_unchanged:true,upload_attempted:false,submit_attempted:false,external_writes_performed:false,automatic_retry_performed:false};
    return {...result,receipt:await persistResumeReceipt(hostStateRoot,bytesDigest(Buffer.from('user-absent-kuaishou-result:'+id)),result)};
  }

  const abandonmentProofId = (stored, revision) => canonicalDigest({
    kind:'abandoned-unsubmitted-page',binding_id:stored.owner.binding_id,revision});


  async function readAbandonmentProof(stored, revision) {
    const id=abandonmentProofId(stored,revision);
    const path=join(await realpath(hostStateRoot),'direct-human-resume-receipts',id+'.json');
    try {
      if(await realpath(path)!==path)fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','旧页收口证明不得是链接',409);
      const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
      try {const info=await handle.stat();if(!info.isFile()||info.size>65536)
        fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','旧页收口证明无效',409);bytes=await handle.readFile();}
      finally {await handle.close();}
      const proof=JSON.parse(bytes);
      const absentProof=proof.schema_version==='baishang-abandoned-unsubmitted-page-proof.v1' &&
        proof.original_target_not_found===true;
      const emptyProof=proof.schema_version==='baishang-abandoned-unsubmitted-page-proof.v2' &&
        proof.platform==='douyin' && proof.prior_state==='FILE_BOUND' &&
        proof.original_target_not_found===false && proof.original_empty_uploader_verified===true &&
        proof.independent_publication_policy==='CURRENT_HUMAN_PRESERVE_PUBLISHED_WORKS' &&
        proof.management_negative_proof===null;
      if((!absentProof&&!emptyProof)||
          proof.binding_id!==stored.owner.binding_id||proof.intent_id!==stored.owner.intent_id||
          proof.platform!==stored.owner.platform||proof.package_id!==stored.owner.package_id||
          proof.source_video_sha256!==stored.owner.source_video_sha256||proof.target_id!==stored.owner.target_id||
          proof.prior_state_revision!==revision||proof.submit_attempt_count!==0||proof.submit_attempted!==false||
          proof.manual_cleanup!=='USER_REPORTED'||
          proof.remote_draft_absence_verified!==false||proof.historical_outcome_unchanged!==true||
          proof.cleanup_fact_source?.platform!==stored.owner.platform||
          typeof proof.cleanup_fact_source?.human_message_id!=='string'||!proof.cleanup_fact_source.human_message_id||
          !Number.isSafeInteger(proof.cleanup_fact_source?.turn)||!HEX64.test(proof.cleanup_fact_source?.text_sha256??'')||
          !HEX64.test(proof.prior_state_sha256??'')||!HEX64.test(proof.authorization_text_sha256??'')||
          !Number.isFinite(Date.parse(proof.observed_at)))
        fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','旧页收口证明与原页面不一致',409);
      return {value:proof,persisted:true,path,sha256:bytesDigest(bytes)};
    } catch(error) {if(error.code==='ENOENT')return null;throw error;}
  }

  async function abandonedTaskPage(intentId, platform, packageId, sourceSha) {
    let stored;
    try {stored=await composeBindings.loadByIntentPlatform({intent_id:intentId,platform});}
    catch(error){if(error.code==='COMPOSE_PAGE_BINDING_NOT_FOUND')return null;throw error;}
    if(stored.owner.package_id!==packageId||stored.owner.source_video_sha256!==sourceSha||
        stored.state.state!==COMPOSE_PAGE_BINDING_STATES.TERMINAL||stored.state.submit_attempt_count!==0)return null;
    const proof=await readAbandonmentProof(stored,stored.state.revision-1);
    if(!proof)return null;
    if(proof.value.prior_state_sha256!==stored.state.previous_state_sha256)
      fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','收口证明未绑定最终状态前态',409);
    return {persisted:true,path:proof.path,sha256:proof.sha256};
  }

  // Read through the publisher's existing index and receipts. This is neither
  // absence evidence nor retry permission; reconcileDeletedDraft still owns both.
  async function readReuploadBinding(input) {
    const args=exactPlainObject(input,['manifestPath','platform',...(Object.hasOwn(input??{},'intentId')?['intentId']:[])]);
    if(!args||typeof args.manifestPath!=='string'||!getPlatformRegistration(args.platform)
      ||args.intentId!==undefined&&!HEX64.test(args.intentId))fail('REUPLOAD_BINDING_INVALID','需要原作品和平台绑定',400);
    operations.check();
    if(pendingOperations)fail('REUPLOAD_EXECUTION_ACTIVE','原发布调用尚未终结，不能重传',409);
    const loaded=await loadManifest(workspaceRoot,args.manifestPath);
    const video=await resolveManifestAsset(loaded,args.platform,'video');
    let intentId=args.intentId;
    if(!intentId){
      const scope=await composeBindings.inspectScope({intent_id:'0'.repeat(64),platform:args.platform,
        package_id:loaded.manifest.package_id,source_video_sha256:video.sha256});
      if(scope.code!=='COMPOSE_PAGE_BINDING_SCOPE_UNRESOLVED'||scope.blocker?.platform!==args.platform
        ||!HEX64.test(scope.blocker.intent_id??''))fail('REUPLOAD_ORIGINAL_BINDING_REQUIRED','未找到唯一可核对的原页面绑定',409);
      intentId=scope.blocker.intent_id;
    }
    const stored=await composeBindings.loadByIntentPlatform({intent_id:intentId,platform:args.platform});
    const original=await taskReceipt(intentId),child=original?.task_child;
    const rootId=child?.root_id??intentId;
    if(!original||!HEX64.test(rootId)||original.intent_id!==intentId||original.manifest_sha256!==loaded.digest
      ||original.package_id!==loaded.manifest.package_id||original.source_video_sha256!==video.sha256
      ||!original.requested_platforms?.includes(args.platform)||original.results?.[args.platform]?.submit_attempted!==false
      ||child&&(child.intent_id!==intentId||child.platform!==args.platform||child.manifest_sha256!==loaded.digest
        ||child.package_id!==loaded.manifest.package_id||child.source_video_sha256!==video.sha256)
      ||stored.owner.package_id!==loaded.manifest.package_id||stored.owner.source_video_sha256!==video.sha256
      ||stored.owner.origin!==PLATFORM_ORIGINS[args.platform]||stored.state.submit_attempt_count!==0)
      fail('REUPLOAD_BINDING_REFUSED','原作品版本或明确未提交证明不符，保留原状态',409);
    const row=await taskStates?.get(rootId,args.platform);
    if(!row||row.intent_id!==intentId||row.submit_actions!==0||row.publication!=='NOT_SUBMITTED'||row.needs_support
      ||!['PREFLIGHT','FILE_SELECTED','UPLOADED','FORM_FILLED','FAILED_NO_WRITE'].includes(row.state)
      ||row.work?.package_id!==loaded.manifest.package_id||row.work?.video_sha256!==video.sha256)
      fail('REUPLOAD_TASK_NOT_UNSUBMITTED','原平台仍有未决提交、停止或任务绑定缺失',409);
    const closed=stored.state.state==='TERMINAL'
      ?await abandonedTaskPage(intentId,args.platform,loaded.manifest.package_id,video.sha256):null;
    if(!closed&&!['OWNED','FILE_BOUND','PREPARED'].includes(stored.state.state))
      fail('REUPLOAD_BINDING_REFUSED','原页面尚不能按未提交方式收口',409);
    operations.check();
    const confirmed = original.confirmed_accounts?.[args.platform];
    if (confirmed) assertConfirmedPublicationAccount(confirmed,loaded,args.platform,video.sha256);
    return {schema_version:'baishang-reupload-binding.v1',platform:args.platform,intent_id:intentId,task_intent_id:rootId,
      confirmed_account:confirmed ? {name:confirmed.account.name,id:confirmed.account.id} : null,
      manifest_sha256:loaded.digest,package_id:loaded.manifest.package_id,source_video_sha256:video.sha256,
      state:stored.state.state,revision:stored.state.revision,abandonment_proof:closed,
      upload_attempted:false,submit_attempted:false,external_writes_performed:false,publication_or_retry_permission:false};
  }

  async function boundDraftCleanupSource(authority,stored,original=null) {
    original ??= await taskReceipt(stored.owner.intent_id);
    const resolved=readResolvedCleanupIntent(authority);
    if(resolved && original?.results?.[stored.owner.platform]?.submit_attempted!==false)
      fail('DELETED_DRAFT_BINDING_REFUSED','结构化清理必须有原回执明确未提交的证明',409);
    if(!original || original.package_id!==stored.owner.package_id || original.source_video_sha256!==stored.owner.source_video_sha256 ||
        !original.requested_platforms?.includes(stored.owner.platform) || !isDefinitelyUnsubmittedForCleanup(original.results?.[stored.owner.platform]) ||
        stored.state.submit_attempt_count!==0)
      fail('DELETED_DRAFT_BINDING_REFUSED','原回执和页面未证明同一作品未提交，不能使用清理事实',409);
    const claimPath=join(await realpath(hostStateRoot),'direct-human-claims',stored.owner.intent_id+'.json');
    if(await realpath(claimPath)!==claimPath)
      fail('DELETED_DRAFT_BINDING_REFUSED','原任务授权记录不能是链接',409);
    const claimFile=await open(claimPath,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let claimBytes;
    try {const info=await claimFile.stat();if(!info.isFile()||info.size>65536)
      fail('DELETED_DRAFT_BINDING_REFUSED','原任务授权记录无效',409);claimBytes=await claimFile.readFile();}
    finally {await claimFile.close();}
    const claim=JSON.parse(claimBytes);
    if(claim.intent_id!==stored.owner.intent_id||claim.schema_version!=='baishang-direct-human-publish-claim.v1'||
        bytesDigest(claimBytes)!==original.durable_single_message_claim?.sha256)
      fail('DELETED_DRAFT_BINDING_REFUSED','原任务授权摘要不一致',409);
    const facts=resolved ? resolved.cleanup_facts.filter(f=>f.kind==='DRAFT_ABSENT') : authority.dialogueContext?.cleanup_facts;
    let cleanupSource;
    if(Array.isArray(facts)) {
      const matches=facts.filter(f=>f?.platform===stored.owner.platform);
      if(matches.length!==1||typeof matches[0].human_message_id!=='string'||!matches[0].human_message_id||
          !Number.isSafeInteger(matches[0].turn)||!HEX64.test(matches[0].text_sha256??'')||
          !Number.isFinite(Date.parse(matches[0].reported_at))||
          Date.parse(matches[0].reported_at)<=Date.parse(stored.owner.created_at)||
          resolved && (!Number.isFinite(Number(clock())) || Date.parse(matches[0].reported_at)>Number(clock())))
        fail('DELETED_DRAFT_FACT_PRECEDES_ORIGINAL_PAGE','清理事实早于该上传页，保留新页面不复用旧事实',409);
      cleanupSource=matches[0];
    } else {
      // Legacy direct callers have no event-time projection. Different later
      // turns can reconcile an older receipt, never their own newly made page.
      if(authority.humanMessageId===claim.human_message_id||authority.turn<=claim.turn)
        fail('DELETED_DRAFT_FACT_PRECEDES_ORIGINAL_PAGE','该清理事实不晚于原任务，不能用于放弃新上传页',409);
      cleanupSource={platform:stored.owner.platform,human_message_id:authority.humanMessageId,turn:authority.turn,
        reported_at:null,text_sha256:bytesDigest(Buffer.from(authority.authorizationText))};
    }
    return cleanupSource;
  }

  async function reconcileAbsentCompose(input, authority) {
    const args=exactPlainObject(input,['manifestPath','platform','intentId']);
    if(!args||!getPlatformRegistration(args.platform)||
        !HEX64.test(args.intentId??'')||typeof args.manifestPath!=='string')
      fail('DELETED_DRAFT_INPUT_INVALID','原页收口需要当前作品与平台旧意图',400);
    if(!isRecord(authority)||typeof authority.humanMessageId!=='string'||!authority.humanMessageId||
        !Number.isSafeInteger(authority.turn)||!hasAuthorityCleanupFact(authority,args.platform,'DRAFT_ABSENT'))
      fail('DELETED_DRAFT_ACK_REQUIRED','缺少当前任务中用户已清理或重启旧发布页的事实',409);
    const loaded=await loadManifest(workspaceRoot,args.manifestPath);
    const video=await resolveAsset(loaded.baseDir,sourceAsset(loaded.manifest,args.platform,'video'),'video');
    const stored=await composeBindings.loadByIntentPlatform({intent_id:args.intentId,platform:args.platform});
    const original=await taskReceipt(args.intentId);
    if(stored.owner.package_id!==loaded.manifest.package_id||stored.owner.source_video_sha256!==video.sha256||
        stored.owner.origin!==PLATFORM_ORIGINS[args.platform]||
        stored.owner.upload_idempotency_key!==`${args.intentId}:${args.platform}:upload`||
        ![COMPOSE_PAGE_BINDING_STATES.OWNED,COMPOSE_PAGE_BINDING_STATES.FILE_BOUND,
          COMPOSE_PAGE_BINDING_STATES.PREPARED].includes(stored.state.state)||stored.state.submit_attempt_count!==0||
        !original||original.package_id!==loaded.manifest.package_id||original.source_video_sha256!==video.sha256||
        !original.requested_platforms.includes(args.platform)||!isDefinitelyUnsubmittedForCleanup(original.results?.[args.platform]))
      fail('DELETED_DRAFT_BINDING_REFUSED','仅收口同包同源、原回执明确未提交的旧页面',409);
    const cleanupSource=await boundDraftCleanupSource(authority,stored,original);
    const adapter=typeof adapterOrGetter==='function'?await adapterOrGetter():adapterOrGetter;
    if(!adapter?.platforms?.includes(args.platform)||typeof adapter.inspectBoundCompose!=='function')
      fail('DELETED_DRAFT_INSPECTION_MISSING','缺少精确原页缺失核验能力',503);
    let proofReceipt,emptyOriginal=false;
    const terminal=await composeBindings.abandonAbsentUnsubmitted(bindingInputFromOwner(stored.owner),{
      expected_revision:stored.state.revision,video_file_binding_sha256:stored.state.video_file_binding_sha256,
      verifyAbsentAndPersistProof:async()=>{
        let missing=false,empty=false;
        try {const observed=await adapter.inspectBoundCompose({platform:args.platform,origin:PLATFORM_ORIGINS[args.platform],
          workText:loaded.manifest.package_id,
          composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
          sourceVideo:{path:video.path,sha256:video.sha256,byteSize:video.size}});
          // PB-01: a retained page is never closed on the strength of message wording.
          // The Douyin empty-uploader case takes the strict read-only path in reconcileDeletedDraft.
          void observed;
        }
        catch(error){if(ownDataValue(error,'code')==='ACTION_PAGE_BINDING_NOT_FOUND')missing=true;
          else fail('DELETED_DRAFT_CURRENT_STATE_UNCERTAIN','原target缺失尚未确认，保留旧页占用',409);}
        if(!missing&&!empty)fail('DELETED_DRAFT_ORIGINAL_PAGE_PRESENT','原页面仍在，沿用现有页面继续而非重传',409);
        emptyOriginal=empty;
        const existing=await readAbandonmentProof(stored,stored.state.revision);
        if(existing) {
          if(existing.value.prior_state_sha256!==stored.state_sha256)
            fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','已存在的收口证明与当前前态不同',409);
          proofReceipt={persisted:true,path:existing.path,sha256:existing.sha256};
        } else {
          const proof={schema_version:empty?'baishang-abandoned-unsubmitted-page-proof.v2':'baishang-abandoned-unsubmitted-page-proof.v1',
            binding_id:stored.owner.binding_id,intent_id:args.intentId,platform:args.platform,
            package_id:loaded.manifest.package_id,manifest_sha256:loaded.digest,source_video_sha256:video.sha256,
            target_id:stored.owner.target_id,prior_state:stored.state.state,prior_state_revision:stored.state.revision,
            prior_state_sha256:stored.state_sha256,submit_attempt_count:0,submit_attempted:false,
            original_receipt_content_sha256:canonicalDigest(original),original_target_not_found:missing,
            ...(empty?{original_empty_uploader_verified:true,
              independent_publication_policy:'CURRENT_HUMAN_PRESERVE_PUBLISHED_WORKS',management_negative_proof:null}:{}),
            human_message_id:authority.humanMessageId,authorization_text_sha256:bytesDigest(Buffer.from(authority.authorizationText)),
            cleanup_fact_source:cleanupSource,
            manual_cleanup:'USER_REPORTED',remote_draft_absence_verified:false,historical_outcome_unchanged:true,
            observed_at:new Date(clock()).toISOString(),external_writes_performed:false};
          proofReceipt=await persistResumeReceipt(hostStateRoot,abandonmentProofId(stored,stored.state.revision),proof);
        }
        if(!proofReceipt.persisted)fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','旧页收口证据未固定，保留占用',409);
        const file=await open(proofReceipt.path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
        try {await file.sync();} finally {await file.close();}
        const directory=await open(dirname(proofReceipt.path),fsConstants.O_RDONLY);
        try {await directory.sync();} finally {await directory.close();}
        return true;
      }});
    return {schema_version:'baishang-abandoned-unsubmitted-page-reconciliation.v1',status:'ABANDONED_UNSUBMITTED_PAGE',
      platform:args.platform,intent_id:args.intentId,state:terminal.state.state,revision:terminal.state.revision,
      submit_attempt_count:0,proof:proofReceipt,historical_outcome_unchanged:true,remote_draft_absence_verified:false,
      original_empty_uploader_verified:emptyOriginal,
      upload_attempted:false,submit_attempted:false,external_writes_performed:false};
  }

  // The human authorizes a task, not a single HTTP/tool invocation. Keep the
  // low-level upload claims unchanged; route a repeated call to its original
  // compose page or receipt instead of asking for another human message.
  async function taskReceipt(intentId, taskResult = false, expectedSha256 = null) {
    try {
      const path = join(await realpath(hostStateRoot), taskResult?'publish-task-results':'direct-human-receipts', `${intentId}.json`);
      if (await realpath(path) !== path) fail('DIRECT_PUBLISH_TASK_RECORD_INVALID', '任务记录不允许链接', 409);
      const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > 1048576) fail('DIRECT_PUBLISH_TASK_RECORD_INVALID', '任务记录无效', 409);
        const bytes = await handle.readFile();
        if (expectedSha256 !== null && bytesDigest(bytes) !== expectedSha256)
          fail('DIRECT_PUBLISH_TASK_RECORD_INVALID', '原任务记录摘要不一致', 409);
        const receipt = JSON.parse(bytes.toString('utf8'));
        if (receipt.schema_version !== (taskResult?'baishang-publish-task-result.v1':DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA) || receipt.intent_id !== intentId)
          fail('DIRECT_PUBLISH_TASK_RECORD_INVALID', '任务记录身份不一致', 409);
        return receipt;
      } finally { await handle.close(); }
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  async function originalTaskManifest(original, platform, { validatePublication = true } = {}) {
    const snapshot = original.manifest_snapshot;
    if (!snapshot) {
      const current = await loadManifest(workspaceRoot, original.manifest_path);
      if (current.digest !== original.manifest_sha256)
        fail('DIRECT_PUBLISH_TASK_CONTENT_UNVERIFIED', '原清单已变化且没有封存快照，不能猜测恢复', 409);
      return current;
    }
    const root = original.retained_staging_path;
    if (typeof root !== 'string' || !inside(hostStateRoot, root) ||
        await realpath(root) !== join(await realpath(hostStateRoot), relative(hostStateRoot, root)) ||
        snapshot.sha256 !== original.manifest_sha256 || !Number.isSafeInteger(snapshot.byte_size) || snapshot.byte_size < 0 ||
        !HEX64.test(snapshot.platforms?.[platform]?.content_digest ?? ''))
      fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原清单快照归属无效，未恢复或提交', 409);
    const path = join(root, 'manifest.json');
    const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    let bytes;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== snapshot.byte_size)
        fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原清单快照字节数变化', 409);
      bytes = await handle.readFile();
    } finally { await handle.close(); }
    if (bytesDigest(bytes) !== original.manifest_sha256)
      fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原清单快照摘要变化', 409);
    const loaded = await loadManifest(workspaceRoot, original.manifest_path, bytes);
    loaded.snapshotAssets = snapshot.platforms[platform].assets;
    loaded.snapshotPlatform = platform;
    loaded.snapshotRoot = root;
    if (!loaded.snapshotAssets || loaded.manifest.package_id !== original.package_id)
      fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原清单快照平台或内容不一致', 409);
    const inputs = await taskInputs(loaded, platform, null, { validatePublication });
    if (inputs.video.sha256 !== original.source_video_sha256 ||
        inputs.contentDigest !== snapshot.platforms[platform].content_digest ||
        original.task_child && inputs.contentDigest !== original.task_child.content_digest)
      fail('DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID', '原平台封存内容与冻结摘要不一致', 409);
    return loaded;
  }

  // A failed initial management read never acquired an action page. Keep the
  // original intent for attribution, but inspect management instead of a missing
  // compose target. This is read-only and cannot authorize another upload.
  async function beforeFileManagementRead(input, internalToken, repairingSupport = false) {
    if(input.platform!=='kuaishou'||!Object.hasOwn(input,'intentId'))return null;
    const loaded=await taskInputManifest(input.manifestPath,internalToken);
    const video=await resolveManifestAsset(loaded,input.platform,'video');
    const original=await taskReceipt(input.intentId),child=original?.task_child,r=original?.results?.kuaishou;
    if(!child||!HEX64.test(child.root_id??'')||!Number.isSafeInteger(child.attempt)||child.attempt<1||
      child.intent_id!==input.intentId||child.platform!=='kuaishou'||child.package_id!==loaded.manifest.package_id||
      child.manifest_sha256!==loaded.digest||child.source_video_sha256!==video.sha256||
      original.manifest_sha256!==loaded.digest||original.package_id!==loaded.manifest.package_id||original.source_video_sha256!==video.sha256||
      original.requested_platforms?.length!==1||original.requested_platforms[0]!=='kuaishou'||original.submit_attempted!==false||
      r?.phase!=='UPLOAD'||r.status!=='FAILED'||r.code!=='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN'||r.external_effect!=='NOT_APPLIED'||
      r.submit_attempted!==false||r.file_selection_attempted!==false||r.upload_started!==false||r.upload_attempt_count!==1||
      r.automatic_external_retry_performed!==false||!safeAdapterReceiptDiagnostic({receiptDiagnostic:r.diagnostic_snapshot},r.code,
        {platform:'kuaishou',video:{sha256:video.sha256,byteSize:video.size}}))return null;
    const latest=await taskStates?.get(child.root_id,'kuaishou');
    let current=null,currentAttempt=child.attempt;
    if(latest?.intent_id!==input.intentId){
      if(!HEX64.test(latest?.intent_id??''))return null;
      const successor=await taskReceipt(latest?.intent_id),next=successor?.task_child;
      if(!next||next.root_id!==child.root_id||!Number.isSafeInteger(next.attempt)||next.attempt!==latest.attempt||next.attempt!==child.attempt+1||
        next.intent_id!==latest.intent_id||!HEX64.test(child.content_digest??'')||next.content_digest!==child.content_digest||
        next.input_digest!==child.input_digest)return null;
      // A gap would leave the effects of an intervening attempt unaccounted for.
      // The current durable row selects the successor; no page or business call is made here.
      current=await beforeFileManagementRead({...input,intentId:next.intent_id},internalToken,repairingSupport);
      if(!current)return null;
      currentAttempt=next.attempt;
    }
    let completedCall=current?.completedCall??null,confirmationPin=null;
    if(!current&&original.confirmed_accounts?.kuaishou) {
      const account=await verifiedOriginalAccount({platform:'kuaishou',intentId:input.intentId,manifestSha256:loaded.digest,videoSha256:video.sha256},original,loaded);
      const path=join(await realpath(hostStateRoot),'publish-intent','intents',account.confirmation_intent_id+'.json');
      const bytes=await readPreclaimFile(path),intent=bytes===null?null:JSON.parse(bytes).intent;
      if(intent&&canonicalDigest(intent)===account.confirmation_intent_sha256&&intent.intent_id===latest?.authorization?.intent_id&&
        latest.authorization.kind==='CARD'&&intent.scope?.kind==='TASK'&&intent.scope.task_ref===child.root_id&&
        intent.session_id===loaded.manifest.session_id&&intent.package_id===loaded.manifest.package_id&&intent.manifest_sha256===loaded.digest&&
        intent.platforms?.length===1&&intent.platforms[0]==='kuaishou'&&/^[a-f0-9]{32}$/.test(intent.card_id??'')&&
        Number.isFinite(Date.parse(original.started_at))&&Number.isFinite(Date.parse(original.finished_at))&&Date.parse(original.finished_at)>=Date.parse(original.started_at)) {
        confirmationPin={path,sha256:bytesDigest(Buffer.from(bytes))};
        completedCall={schema_version:'baishang-completed-before-file-call.v1',session_id:intent.session_id,card_id:intent.card_id,
          task_root_id:child.root_id,intent_id:input.intentId,manifest_sha256:loaded.digest,version:loaded.manifest.version,
          started_at:original.started_at,finished_at:original.finished_at,
          receipt_sha256:await fileDigest(join(hostStateRoot,'direct-human-receipts',input.intentId+'.json'))};
      }
    }
    const read=async()=>{
      const receipt=await taskReceipt(input.intentId),recordedChild=await taskChild(child.root_id,'kuaishou',child.attempt);
      const row=await taskStates?.get(child.root_id,'kuaishou');
      if(canonicalDigest(recordedChild)!==canonicalDigest(child)||row?.intent_id!==(current?.intentId??input.intentId)||row.state!=='FAILED_NO_WRITE'||
        row.attempt!==currentAttempt||row.submit_actions!==0||row.publication!=='NOT_SUBMITTED'||
        row.needs_support&&(!repairingSupport||row.needs_support.code!=='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN')||
        row.work?.package_id!==loaded.manifest.package_id||row.work?.video_sha256!==video.sha256||
        confirmationPin&&canonicalDigest(row.authorization)!==canonicalDigest(latest.authorization))return null;
      try {await composeBindings.loadByIntentPlatform({intent_id:input.intentId,platform:'kuaishou'});return null;}
      catch(error){if(!(error instanceof ComposePageBindingError)||error.code!=='COMPOSE_PAGE_BINDING_NOT_FOUND')throw error;}
      const scope=await composeBindings.inspectScope({intent_id:input.intentId,platform:'kuaishou',package_id:loaded.manifest.package_id,source_video_sha256:video.sha256});
      if(scope.status!=='CLEAR_AT_OBSERVATION')return null;
      await current?.assertCurrent();
      await loaded.assertCurrent?.();
      if(confirmationPin){const bytes=await readPreclaimFile(confirmationPin.path);if(bytes===null||bytesDigest(Buffer.from(bytes))!==confirmationPin.sha256)return null;}
      return canonicalDigest([receipt,recordedChild,row]);
    };
    const observed=await read();
    if(observed===null||canonicalDigest(await taskReceipt(input.intentId))!==canonicalDigest(original))return null;
    return {intentId:input.intentId,completedCall,originalExecution:{schema_version:'baishang-before-file-status-proof.v1',
      ...(current ? {superseded_by: {
        task_id: child.root_id, intent_id: current.intentId, attempt: currentAttempt,
        receipt_sha256: current.originalExecution.original_receipt_sha256, row_sha256: canonicalDigest(latest),
      }} : {}),
      ...(completedCall?{completed_call:completedCall}:{}),
      intent_id:input.intentId,stage:'INITIAL_MANAGEMENT_READ',state:'FAILED_NO_WRITE',publication:'NOT_SUBMITTED',
      submit_actions:0,file_selection_attempted:false,upload_started:false,
      original_receipt_sha256:await fileDigest(join(hostStateRoot,'direct-human-receipts',input.intentId+'.json'))},async assertCurrent(){
      if(await read()!==observed)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','原上传前失败记录已变化，只读结果未采用',409);
    }};
  }

  // A Host projection can still name a completed, zero-effect historical child
  // after a later native attempt selected the video. PB09 selects the current
  // child; immutable child/receipt identities bind the read to the same task.
  async function platformPageInput(input, internalToken) {
    if (input?.platform !== 'kuaishou' || !HEX64.test(input.intentId ?? '')) return input;
    const root = await taskReceipt(input.intentId, true);
    if (!root) return input;
    const link = root.child_intents?.kuaishou;
    const child = Number.isSafeInteger(link?.attempt) && link.attempt > 0 && await taskChild(input.intentId, 'kuaishou', link.attempt);
    const loaded = await taskInputManifest(input.manifestPath, internalToken);
    if (!child || child.root_id !== input.intentId || child.platform !== 'kuaishou'
      || child.intent_id !== link.intent_id || child.intent_id !== root.results?.kuaishou?.intent_id
      || child.manifest_sha256 !== loaded.digest || child.package_id !== loaded.manifest.package_id
      || child.source_video_sha256 !== root.source_video_sha256 || link.input_digest !== child.input_digest)
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','快手原任务与平台回执不一致',409);
    return {...input,intentId:child.intent_id};
  }

  async function currentTaskPageRead(input, internalToken) {
    if(input.platform!=='kuaishou'||!input.intentId)return null;
    const original=await taskReceipt(input.intentId),child=original?.task_child;
    if(!child||child.intent_id!==input.intentId||child.platform!==input.platform||!HEX64.test(child.root_id??''))return null;
    const row=await taskStates?.get(child.root_id,input.platform);
    if(!row||row.intent_id===input.intentId||!HEX64.test(row.intent_id??''))return null;
    if(!taskZeroEffect(original.results?.[input.platform])||original.submit_attempted!==false||
      !['FILE_SELECTED','UPLOADED','COVERS_APPLIED','FORM_FILLED'].includes(row.state)||row.submit_actions!==0||row.publication!=='NOT_SUBMITTED')return null;
    const loaded=await taskInputManifest(input.manifestPath,internalToken),video=await resolveManifestAsset(loaded,input.platform,'video');
    const current=await taskReceipt(row.intent_id),next=current?.task_child;
    if(!next||next.root_id!==child.root_id||next.intent_id!==row.intent_id||next.platform!==input.platform||
      next.attempt!==row.attempt||next.attempt<=child.attempt||!HEX64.test(child.content_digest??'')||
      next.content_digest!==child.content_digest||next.input_digest!==child.input_digest||
      [original,current].some(r=>r.manifest_sha256!==loaded.digest||r.package_id!==loaded.manifest.package_id||r.source_video_sha256!==video.sha256)||
      [child,next].some(c=>c.manifest_sha256!==loaded.digest||c.package_id!==loaded.manifest.package_id||c.source_video_sha256!==video.sha256)||
      row.work?.package_id!==loaded.manifest.package_id||row.work?.video_sha256!==video.sha256||
      current.results?.[input.platform]?.submit_attempted!==false||current.submit_attempted!==false||
      !Number.isFinite(Date.parse(current.finished_at)))
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','当前原页与原任务记录不一致',409);
    const check=async()=>{
      await loaded.assertCurrent?.();
      if(canonicalDigest(await taskReceipt(input.intentId))!==canonicalDigest(original)||
        canonicalDigest(await taskReceipt(row.intent_id))!==canonicalDigest(current)||
        canonicalDigest(await taskChild(child.root_id,input.platform,child.attempt))!==canonicalDigest(child)||
        canonicalDigest(await taskChild(next.root_id,input.platform,next.attempt))!==canonicalDigest(next)||
        canonicalDigest(await taskStates.get(child.root_id,input.platform))!==canonicalDigest(row))
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','当前原页读取期间原任务记录已变化',409);
    };
    await check();
    const read=await api.readStatus({...input,intentId:row.intent_id},internalToken);
    await check();
    return {...read,requested_intent_id:input.intentId,task_intent_id:child.root_id};
  }

  async function soleCopyTask(rootId, packageId, videoSha256, platform) {
    if (typeof taskStates?.recordsForWork !== 'function')
      fail('DIRECT_PUBLISH_TASK_CONTENT_CHANGED','无法核对该视频在此平台的唯一原发布任务，未继续',409);
    const records = await taskStates.recordsForWork({package_id:packageId,video_sha256:videoSha256}, platform);
    if (records.length > 1 || records.some(record => record.unreadable))
      fail('DIRECT_PUBLISH_TASK_SOURCE_AMBIGUOUS','该视频在此平台对应多个或不可核对的发布任务，未继续',409);
    return records[0]?.task_id === rootId ? records[0] : null;
  }

  // A selected completed work version continues the already-bound WC video.
  // Native work access and the current publish authority bind its copy and covers.
  async function boundCopyRevision(loaded, originalLoaded, original, platform, authority, prepared) {
    const reject=()=>fail('DIRECT_PUBLISH_TASK_CONTENT_CHANGED','新文案未绑定原作品修订、确认账号和未提交原页；保留旧任务',409);
    const next=loaded.workRevision,base=originalLoaded.workRevision,r=next?.request,declared=r?.coverRevision?.platformCopy;
    const old=originalLoaded.manifest,now=loaded.manifest,child=original.task_child,approval=verifiedApprovalOf(authority);
    if(platform!=='wechat_channels'||!loaded.hostBound||!originalLoaded.hostBound||!next||!base||
      next.workId!==base.workId||canonicalDigest(next.task)!==canonicalDigest(base.task)||
      now.version!==next.version||old.version!==base.version||
      [old,now].some(m=>m.work_id!==next.workId||m.task_id!==next.task.taskId||m.session_id!==next.task.sessionId||m.package_id!==next.task.taskId)||
      (r&&(r.operationId!==now.operation_id||(r.workId!==undefined&&r.workId!==next.workId)||
        (r.action==='repair'&&r.version!==next.baseVersion)))||
      !child||child.platform!==platform||child.intent_id!==original.intent_id||child.manifest_sha256!==original.manifest_sha256||
      child.manifest_path!==original.manifest_path||!approval||approval.plan)reject();
    const oldChild=await taskChild(child.root_id,platform,child.attempt);
    if(!oldChild||canonicalDigest(oldChild)!==canonicalDigest(child))reject();
    const oldInputs=await taskInputs(originalLoaded,platform,null,{validatePublication:false});
    if(declared?.[platform]&&prepared.plan.copy.inline!==normalizeDirectCopy(platform,JSON.stringify(declared[platform])).text)reject();
    const retained=i=>({video:{sha256:i.video.sha256,byte_size:i.video.size},
      plan:Object.fromEntries(Object.entries(i.plan).filter(([k])=>!['copy','covers','work_match','search_query'].includes(k))),disclosure:i.disclosure});
    if(canonicalDigest(retained(oldInputs))!==canonicalDigest(retained(prepared)))reject();
    const content=(await approvedContent(loaded,[platform])).content;
    if(approval.content&&(approval.content.manifest_sha256!==loaded.digest||approval.content.video_sha256!==content.video_sha256||
      canonicalDigest(approval.content.platforms?.[platform])!==canonicalDigest(content.platforms[platform])))reject();
    const currentTask=()=>soleCopyTask(child.root_id,now.package_id,content.video_sha256,platform);
    const record=await currentTask();
    if(!record?.authorization?.intent_id)reject();
    const accountBinding={originalIntentId:record.authorization.intent_id,platform,sessionId:next.task.sessionId,
      packageId:now.package_id,manifestSha256:original.manifest_sha256,videoSha256:original.source_video_sha256};
    const account=typeof approval.assertHistoricalAccount==='function'?await approval.assertHistoricalAccount(accountBinding):
      await verifiedOriginalAccount({intentId:original.intent_id,platform,videoSha256:original.source_video_sha256,manifestSha256:original.manifest_sha256},original,originalLoaded);
    const currentAccount=approval.publicationAccounts?.[platform];
    if(currentAccount){assertConfirmedPublicationAccount(currentAccount,loaded,platform,content.video_sha256);if(canonicalDigest(currentAccount.account)!==canonicalDigest(account.account))reject();}
    else if(typeof approval.assertHistoricalAccount!=='function')reject();
    const stored=await composeBindings.loadByIntentPlatform({intent_id:original.intent_id,platform});
    const preparedTitleOnly=stored.state.state===COMPOSE_PAGE_BINDING_STATES.PREPARED && stored.prepared_state &&
      canonicalDigest(oldInputs.plan.covers)===canonicalDigest(prepared.plan.covers) &&
      canonicalDigest(oldInputs.plan.work_match)===canonicalDigest(prepared.plan.work_match) &&
      parseWechatCopy(oldInputs.plan.copy.inline,{validatePublication:false}).description===parseWechatCopy(prepared.plan.copy.inline).description;
    if((!preparedTitleOnly && (stored.state.state!==COMPOSE_PAGE_BINDING_STATES.FILE_BOUND || stored.state.revision!==1 || stored.prepared_state!==null)) ||
      stored.state.submit_attempt_count!==0||!HEX64.test(stored.state.video_file_binding_sha256??'')||
      stored.owner.package_id!==now.package_id||stored.owner.source_video_sha256!==content.video_sha256||
      stored.owner.upload_idempotency_key!==original.intent_id+':'+platform+':upload'||stored.owner.origin!==PLATFORM_ORIGINS[platform])reject();
    await loaded.assertCurrent();await originalLoaded.assertCurrent();
    const proof={schema_version:'baishang-bound-copy-revision.v1',platform,intent_id:original.intent_id,work_id:next.workId,task:next.task,
      from_version:base.version,to_version:next.version,work_action_request_sha256:canonicalDigest(r),original_child_sha256:canonicalDigest(child),
      original_receipt_sha256:await fileDigest(join(hostStateRoot,'direct-human-receipts',original.intent_id+'.json')),
      from:{manifest_path:original.manifest_path,manifest_sha256:original.manifest_sha256,content_digest:oldInputs.contentDigest},
      to:{manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,content_digest:prepared.contentDigest},
      source_video_sha256:content.video_sha256,original_owner_sha256:canonicalDigest(stored.owner),original_revision:stored.state.revision,
      original_video_binding_sha256:stored.state.video_file_binding_sha256,new_confirmation_intent_id:approval.intent_id,account};
    return {proof,originalLoaded,oldPlan:oldInputs.plan,oldFields:parseWechatCopy(oldInputs.plan.copy.inline,{validatePublication:false}),stored,
      async assertCurrent(){await loaded.assertCurrent();await originalLoaded.assertCurrent();await approval.assertNotCancelled?.({platform});
        const current = await currentTask();
        if (!current || canonicalDigest(current.authorization) !== canonicalDigest(record.authorization)) reject();
        if(typeof approval.assertHistoricalAccount==='function')await approval.assertHistoricalAccount(accountBinding);
        else await verifiedOriginalAccount({intentId:original.intent_id,platform,videoSha256:original.source_video_sha256,manifestSha256:original.manifest_sha256},original,originalLoaded);
        if(canonicalDigest(await composeBindings.loadByIntentPlatform({intent_id:original.intent_id,platform}))!==canonicalDigest(stored))reject();
        if(this.child&&canonicalDigest(await taskChild(this.child.root_id,platform,this.child.attempt))!==canonicalDigest(this.child))reject();}};
  }

  // A new work version gets its own receipt; the original upload/UNKNOWN and
  // its child remain immutable. This is a continuation audit, never an upload.
  async function copyRevisionChild(rootId, platform, loaded, inputs, authority, revision, executorRevision) {
    let attempt=1,child,reusable;
    for(;attempt<=3;attempt++) {
      child=await taskChild(rootId,platform,attempt);
      if(!child)break;
      if(child.manifest_sha256===loaded.digest){
        // A content audit is stable across fresh approvals of later page stages.
        if(child.copy_revision_sha256===canonicalDigest(revision.proof)){reusable=child;break;}
        const receipt=await taskReceipt(child.intent_id);
        const prior=receipt&&await verifyCopyRevisionReceipt(receipt,loaded);
        const {new_confirmation_intent_id:oldApproval,...oldProof}=prior??{};
        const {new_confirmation_intent_id:newApproval,...newProof}=revision.proof;
        if(!receipt||child.input_digest!==inputs.inputDigest||receipt.submit_attempted!==false||receipt.results?.[platform]?.submit_attempted!==false||
          canonicalDigest(receipt.task_child)!==canonicalDigest(child)||!oldApproval||oldApproval===newApproval||
          canonicalDigest(oldProof)!==canonicalDigest(newProof))
          fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','既有修订子任务未证明同内容的未提交续作',409);
        reusable=child;
      }
    }
    if(reusable){revision.child=reusable;return reusable;}
    if(attempt>3)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订收录已达原任务子记录上限，未继续原页',409);
    child=await taskChild(rootId,platform,attempt,{
      package_id:loaded.manifest.package_id,source_video_sha256:inputs.video.sha256,input_digest:inputs.inputDigest,
      content_digest:inputs.contentDigest,disclosure:inputs.disclosure,executor_revision:executorRevision,
      manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,
      requested_publication_modes:publicationModesForReceipt(loaded.manifest,[platform]),
      human_message_id:authority.humanMessageId,turn:authority.turn,
      authorization_text_sha256:bytesDigest(Buffer.from(authority.authorizationText,'utf8')),
      continuation_of:revision.proof.intent_id,copy_revision_sha256:canonicalDigest(revision.proof)});
    if(child.manifest_sha256!==loaded.digest||child.input_digest!==inputs.inputDigest||
      child.copy_revision_sha256!==canonicalDigest(revision.proof))fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订子任务不一致',409);
    revision.child=child;
    return child;
  }

  async function recordCopyRevisionResult(child, platform, loaded, inputs, revision, resumed) {
    if(resumed.receipt?.persisted!==true || !HEX64.test(resumed.resume_id??''))
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原页继续回执未持久化，不能收录新版本',409);
    const path=join(await realpath(hostStateRoot),'direct-human-resume-receipts',resumed.resume_id+'.json');
    if(await realpath(resumed.receipt.path)!==path || await fileDigest(path)!==resumed.receipt.sha256)
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原页继续回执绑定变化',409);
    await loaded.assertCurrent();await revision.originalLoaded.assertCurrent();
    if(canonicalDigest(await taskChild(child.root_id,platform,child.attempt))!==canonicalDigest(child))
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订子任务已变化，保留原页结果',409);
    const receipt={schema_version:DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA,execution_kind:'BOUND_COPY_REVISION',
      status:resumed.status,intent_id:child.intent_id,task_child:child,package_id:loaded.manifest.package_id,
      manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,source_video_sha256:inputs.video.sha256,
      requested_platforms:[platform],requested_publication_modes:publicationModesForReceipt(loaded.manifest,[platform]),
      results:{[platform]:resumed.result},copy_revision:revision.proof,
      resume_receipt:{resume_id:resumed.resume_id,sha256:resumed.receipt.sha256},
      upload_attempted:false,video_file_selection_attempted:false,submit_attempted:resumed.submit_attempted===true,
      automatic_external_retry_performed:false,final_publication_verified:resumed.final_publication_verified===true,
      started_at:resumed.started_at,finished_at:resumed.finished_at};
    const prior=await taskReceipt(child.intent_id);
    if(prior){
      const {new_confirmation_intent_id:oldApproval,...oldContent}=await verifyCopyRevisionReceipt(prior,loaded);
      const {new_confirmation_intent_id:newApproval,...newContent}=revision.proof;
      if(canonicalDigest(oldContent)!==canonicalDigest(newContent))
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订收录与既有回执冲突',409);
      // Keep the immutable audit anchor; TASK results carry this resume receipt.
    }
    else if(!(await persistReceipt(hostStateRoot,receipt)).persisted)
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订收录未完成，保留原页结果',409);
    return child;
  }

  async function verifyCopyRevisionReceipt(receipt, loaded) {
    const p=receipt.copy_revision,r=loaded.workRevision,child=receipt.task_child;
    const reject=()=>fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','文案修订继续记录未绑定原页和新版本',409);
    if(receipt.execution_kind!=='BOUND_COPY_REVISION'||p?.schema_version!=='baishang-bound-copy-revision.v1'||
      p.platform!=='wechat_channels'||receipt.requested_platforms?.length!==1||receipt.requested_platforms[0]!==p.platform||
      !loaded.hostBound||p.work_id!==r?.workId||canonicalDigest(p.task)!==canonicalDigest(r?.task)||
      p.to_version!==r.version||canonicalDigest(r.request)!==p.work_action_request_sha256||
      p.to.manifest_path!==loaded.relativePath||p.to.manifest_sha256!==loaded.digest||p.source_video_sha256!==receipt.source_video_sha256||
      child?.continuation_of!==p.intent_id||child.copy_revision_sha256!==canonicalDigest(p)||
      !HEX64.test(receipt.resume_receipt?.resume_id??'')||!HEX64.test(receipt.resume_receipt?.sha256??''))reject();
    const root=await realpath(hostStateRoot),read=async(folder,id,hash)=>{
      if(!HEX64.test(id??'')||!HEX64.test(hash??''))reject();
      const bytes=await readPreclaimFile(join(root,folder,id+'.json'));if(bytes===null||bytesDigest(Buffer.from(bytes))!==hash)reject();
      return JSON.parse(bytes);
    };
    const resume=await read('direct-human-resume-receipts',receipt.resume_receipt.resume_id,receipt.resume_receipt.sha256);
    const original=await read('direct-human-receipts',p.intent_id,p.original_receipt_sha256);
    const claim=await read('direct-human-resume-claims',resume.resume_id,resume.durable_resume_message_claim?.sha256);
    if(resume.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA||resume.resume_id!==receipt.resume_receipt.resume_id||
      resume.intent_id!==p.intent_id||resume.platform!==p.platform||resume.manifest_sha256!==loaded.digest||
      canonicalDigest(resume.copy_revision)!==canonicalDigest(p)||canonicalDigest(claim.copy_revision)!==canonicalDigest(p)||
      claim.intent_id!==p.intent_id||claim.manifest_sha256!==loaded.digest||
      canonicalDigest(resume.result)!==canonicalDigest(receipt.results[p.platform])||
      original.manifest_sha256!==p.from.manifest_sha256||original.source_video_sha256!==receipt.source_video_sha256||
      canonicalDigest(original.task_child)!==p.original_child_sha256||canonicalDigest(resume.task_child)!==p.original_child_sha256||
      typeof p.account?.account?.id!=='string'||!p.account.account.id||typeof p.account.account.name!=='string'||!p.account.account.name)reject();
    const prior=await readOriginal(()=>originalTaskManifest(original,p.platform,{validatePublication:false}));
    if(prior.workRevision?.workId!==r.workId||prior.workRevision.version!==p.from_version||canonicalDigest(prior.workRevision.task)!==canonicalDigest(r.task))reject();
    const inputs=await taskInputs(loaded,p.platform);
    if(inputs.contentDigest!==p.to.content_digest||inputs.video.sha256!==p.source_video_sha256)reject();
    await loaded.assertCurrent();await prior.assertCurrent();
    return p;
  }

  function taskInputManifest(manifestPath, internalToken) {
    const loaded = internalToken?.token === taskSubsetToken ? internalToken.loaded : null;
    return loaded && loaded.relativePath === manifestPath
      ? loaded : loadManifest(workspaceRoot, manifestPath);
  }

  function taskContentDigest(packageId,assets,plan) {
    const {aigc_disclosure,...contentPlan}=plan;
    return canonicalDigest({package_id:packageId,assets,plan:{...contentPlan,
      copy:{...contentPlan.copy,path:'copy'},covers:{portrait_3_4:{path:'portrait',sha256:assets.portrait.sha256},
        landscape_4_3:{path:'landscape',sha256:assets.landscape.sha256}}}});
  }

  async function taskInputs(loaded, platform, retainedStaging=null, { validatePublication = true } = {}) {
    const video=await resolveManifestAsset(loaded,platform,'video');
    const assets={video:{sha256:video.sha256,byte_size:video.size}};
    let copy;
    for(const kind of ['copy','portrait','landscape']) {
      const declared=sourceAsset(loaded.manifest,platform,kind,validatePublication);
      const sealedPath=retainedStaging ? join(retainedStaging,platform,kind==='copy'?'copy.txt':`${kind}${extname(declared?.path??'')||'.png'}`) : null;
      const asset=sealedPath && !loaded.snapshotAssets ? await resolveAsset(loaded.baseDir,{path:sealedPath},`${platform}.${kind}`) :
        await resolveManifestAsset(loaded,platform,kind,validatePublication);
      if(kind==='copy') {
        copy=normalizeDirectCopy(platform,copyAssetText(asset,await readFile(asset.path),{ validatePublication }), { validatePublication });
        // Run the same pure parser used by upload before any task child or
        // upload claim. Local copy repair must not spend an external retry.
        if(platform==='douyin')parseApprovedCopy(copy.text,copy.workMatch);
        else if(platform==='wechat_channels')parseWechatCopy(copy.text, { validatePublication });
        else if(platform==='kuaishou')parseKuaishouCopy(copy.text);
        assets.copy={sha256:bytesDigest(Buffer.from(copy.text,'utf8'))};
      } else assets[kind]={sha256:asset.sha256,byte_size:asset.size};
    }
    const correction=await loadDisclosureCorrection(loaded,platform,video.sha256);
    const plan=basePlan(loaded.manifest,platform,{path:'copy',sha256:assets.copy.sha256,text:copy.text},
      {portrait_3_4:{path:'portrait',sha256:assets.portrait.sha256},landscape_4_3:{path:'landscape',sha256:assets.landscape.sha256}},
      copy.workMatch,copy.searchQuery??null,correction);
    const disclosure=plan.aigc_disclosure;
    const contentDigest=taskContentDigest(loaded.manifest.package_id,assets,plan);
    return {video,plan,contentDigest,disclosure,inputDigest:canonicalDigest({contentDigest,disclosure}),
      nonVideoDigest:canonicalDigest({contentDigest:taskContentDigest(loaded.manifest.package_id,
        {...assets,video:{sha256:'0'.repeat(64),byte_size:0}},plan),disclosure})};
  }

  // The old terminal state stays absorbing. Only its proven local-resume
  // collision can close its exact unsubmitted page and use the existing child retry.
  async function abandonDouyinResumeCollision(child,loaded,inputs,authority,executorRevision,adapter) {
    const reject=()=>fail('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','旧页不符合未提交恢复冲突的精确证据，未清理或重传',409);
    if(child.attempt!==1||child.executor_revision===executorRevision||child.manifest_sha256!==loaded.digest||
      child.source_video_sha256!==inputs.video.sha256||child.input_digest!==inputs.inputDigest||
      child.content_digest!==inputs.contentDigest||typeof adapter.abandonResumeCollision!=='function')reject();
    assertPublishContinuationScope(authority,{platform:'douyin'});
    const root=await realpath(hostStateRoot);
    const readPrivate=async path=>{
      if(await realpath(path)!==path)reject();
      const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
      try {const stat=await handle.stat();if(!stat.isFile()||stat.size>1048576)reject();
        const bytes=await handle.readFile();return {value:JSON.parse(bytes),sha256:bytesDigest(bytes),path};
      }finally{await handle.close();}
    };
    const stored=await composeBindings.loadByIntentPlatform({intent_id:child.intent_id,platform:'douyin'});
    if(stored.state.state!=='TERMINAL'||stored.state.revision!==3||
      stored.prepared_state?.copy_sha256!==inputs.plan.copy.sha256||
      stored.prepared_state?.portrait_cover_sha256!==inputs.plan.covers.portrait_3_4.sha256||
      stored.prepared_state?.landscape_cover_sha256!==inputs.plan.covers.landscape_4_3.sha256)reject();
    const prior=await readPrivate(stored.state_path.replace(/\.000003\.json$/u,'.000002.json'));
    if(prior.sha256!==stored.state.previous_state_sha256)reject();
    const direct=await readPrivate(join(root,'direct-human-receipts',child.intent_id+'.json'));
    const names=await readdir(join(root,'direct-human-resume-receipts'));
    if(names.length>10000)reject();
    const matches=[];
    for(const name of names.filter(n=>/^[a-f0-9]{64}\.json$/u.test(n))) {
      const item=await readPrivate(join(root,'direct-human-resume-receipts',name));
      if(item.value.intent_id!==child.intent_id||item.value.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA)continue;
      // No later/other resume with a possible effect can be ignored.
      if(item.value.submit_attempted!==false||item.value.result?.external_effect!=='NOT_APPLIED')reject();
      if(matchesDouyinResumeCollision({stored,priorState:prior.value,direct:direct.value,resume:item.value,
          manifestSha256:loaded.digest,sourceVideoSha256:inputs.video.sha256}))matches.push(item);
    }
    if(matches.length!==1)reject();
    const resume=matches[0];
    const originalClaim=await readPrivate(join(root,'direct-human-resume-claims',resume.value.resume_id+'.json'));
    if(originalClaim.sha256!==resume.value.durable_resume_message_claim?.sha256||
      originalClaim.value.schema_version!=='baishang-direct-human-compose-resume-claim.v1'||
      originalClaim.value.resume_id!==resume.value.resume_id||originalClaim.value.intent_id!==child.intent_id||
      originalClaim.value.platform!=='douyin'||originalClaim.value.manifest_sha256!==loaded.digest||
      originalClaim.value.source_video_sha256!==inputs.video.sha256)reject();
    const staged=direct.value.retained_staging_path;
    if(direct.value.staging_retained!==true||typeof staged!=='string'||!inside(root,staged)||await realpath(staged)!==staged)reject();
    const stagedVideo=join(staged,'video'+(extname(inputs.video.path)||'.mp4'));
    if(await realpath(stagedVideo)!==stagedVideo||await fileDigest(stagedVideo)!==inputs.video.sha256)reject();
    const identity=await loadDirectIdentityPolicyForResume(hostStateRoot,{intentId:child.intent_id,
      packageId:loaded.manifest.package_id,manifestSha256:loaded.digest,platform:'douyin',
      expectedAccount:inputs.plan.account,preparedState:stored.prepared_state});
    if(!identity.legacy)await ensureExplicitIdentityOnce(hostStateRoot,identity.policy,'douyin',adapter,{resume:true});
    const id=canonicalDigest({kind:'douyin-terminal-resume-collision-cleanup.v1',intent_id:child.intent_id,state_sha256:stored.state_sha256});
    const proofPath=join(root,'direct-human-resume-receipts',id+'.json');
    let completed=null;
    try{completed=await readPrivate(proofPath);}catch(error){if(error.code!=='ENOENT')throw error;}
    const evidence={schema_version:'douyin-terminal-resume-collision-cleanup.v1',intent_id:child.intent_id,
      root_id:child.root_id,platform:'douyin',manifest_sha256:loaded.digest,source_video_sha256:inputs.video.sha256,
      binding_id:stored.owner.binding_id,target_id:stored.owner.target_id,state_sha256:stored.state_sha256,
      direct_receipt_sha256:direct.sha256,resume_receipt_sha256:resume.sha256,executor_revision:executorRevision};
    if(completed && (Object.entries(evidence).some(([key,value])=>completed.value[key]!==value)||
      completed.value.original_target_absent!==true||completed.value.submit_attempted!==false))reject();
    const syncRecord=async path=>{
      const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
      try{await handle.sync();}finally{await handle.close();}
      const directory=await open(dirname(path),fsConstants.O_RDONLY);
      try{await directory.sync();}finally{await directory.close();}
    };
    if(!completed){const claim=await claimResumeAuthority(hostStateRoot,id,{...evidence,human_message_id:authority.humanMessageId});await syncRecord(claim.path);}
    const managementClear=m=>m?.matching_rows===0&&m.session_verified===true&&m.operator_verified===true&&
      ['EXPLICIT_EMPTY_STABLE','NON_TARGET_ROWS_STABLE'].includes(m.management_negative_proof);
    const unchanged=async()=>{
      const current=await composeBindings.loadByIntentPlatform({intent_id:child.intent_id,platform:'douyin'});
      if(current.state_sha256!==stored.state_sha256||current.owner_sha256!==stored.owner_sha256)reject();
    };
    await unchanged();
    const result=await adapter.abandonResumeCollision({platform:'douyin',origin:PLATFORM_ORIGINS.douyin,
      plan:inputs.plan,intentId:child.intent_id,packageId:loaded.manifest.package_id,packageDigest:loaded.digest,
      directHumanExecution:true,identityCheckMode:identity.mode,accountClaimKey:identity.accountClaimKey,
      sourceVideo:{path:stagedVideo,sha256:inputs.video.sha256,byteSize:inputs.video.size},
      resumeState:stored.prepared_state,composePageBinding:{target_id:stored.owner.target_id,
        origin:stored.owner.origin,path:stored.prepared_state.path},beforeClose:async observed=>{
        if(completed)reject();
        await unchanged();
        const screenshot=safeScreenshotReference(observed?.screenshot_evidence,hostStateRoot);
        if(!screenshot||!managementClear(observed.management))reject();
        const preclose=await persistResumeReceipt(hostStateRoot,id+'-before-close',{...evidence,
          screenshot_evidence:screenshot,management:observed.management,observed_at:new Date(clock()).toISOString()});
        if(!preclose.persisted)fail('DOUYIN_COLLISION_CLEANUP_PROOF_MISSING','关闭前证据未固定',409);
        await syncRecord(preclose.path);
      }});
    await unchanged();
    if(result?.original_target_absent!==true||result.compose_pages!==0||!managementClear(result.management)||
      result.source_video_sha256!==inputs.video.sha256||result.target_id!==stored.owner.target_id||
      result.upload_attempted!==false||result.submit_attempted!==false)reject();
    if(completed)return {path:completed.path,sha256:completed.sha256,persisted:true};
    const receipt=await persistResumeReceipt(hostStateRoot,id,{...evidence,...result,
      historical_outcome_unchanged:true,terminal_state_unchanged:true,observed_at:new Date(clock()).toISOString()});
    if(!receipt.persisted)fail('DOUYIN_COLLISION_CLEANUP_PROOF_MISSING','清理证明未固定，禁止新上传',409);
    await syncRecord(receipt.path);
    return receipt;
  }

  async function taskChild(rootId, platform, attempt, create=null) {
    const id=canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:rootId,platform,attempt});
    const root=join(await realpath(hostStateRoot),'publish-task-children',rootId),path=join(root,`${platform}-${attempt}.json`);
    if(create) {
      await ensurePrivateDirectory(root);
      const value={schema_version:'baishang-publish-task-child.v1',root_id:rootId,intent_id:id,platform,attempt,...create};
      try {
        const h=await open(path,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_NOFOLLOW,0o400);
        try{await h.writeFile(`${JSON.stringify(value,null,2)}\n`);await h.sync();}finally{await h.close();}
      } catch(error) {if(error.code!=='EEXIST')throw error;}
    }
    try {
      if(await realpath(path)!==path)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','子任务记录不允许链接',409);
      const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let value;
      try{const info=await h.stat();if(!info.isFile()||info.size>65536)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','子任务记录无效',409);
        value=JSON.parse(await h.readFile('utf8'));}finally{await h.close();}
      if(value.schema_version!=='baishang-publish-task-child.v1'||value.root_id!==rootId||value.intent_id!==id||
          value.platform!==platform||value.attempt!==attempt||!HEX64.test(value.input_digest??''))
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','子任务记录身份不一致',409);
      return value;
    } catch(error){if(error.code==='ENOENT')return null;throw error;}
  }

  const taskResultAbsorbed = result => result && (result.submit_attempted===true ||
    /^(?:SUBMITTED|PUBLISHED|PLATFORM_REJECTED)(?:_|$)/.test(result.status??'') ||
    result.external_effect==='UNKNOWN' || result.status==='UNCERTAIN');
  const taskZeroEffect = result => result?.submit_attempted===false &&
    (result.external_effect==='NOT_APPLIED' || result.external_effect==='NOT_ATTEMPTED' ||
      result.upload_attempted===false && ['PREPARE_SOURCE','PREPARE_ASSETS','LOCAL_INPUT'].includes(result.phase));

  // This revision emitted this identity error before claimIntent, but its task
  // wrapper journaled it as UNKNOWN. No other executor/error pair is migrated.
  const preclaimLegacyRevision='ea3994a8fbcc8b761865b653d24408d7e6fb2561bb7f62fd691496bb860ed87d';
  const preclaimSchema='baishang-preclaim-local-rejection.v1';
  async function readPreclaimFile(path) {
    try {
      if(await realpath(path)!==path)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','收口证据不允许链接',409);
      const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
      try {const info=await h.stat();if(!info.isFile()||info.size>2097152)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','收口证据无效',409);
        return await h.readFile('utf8');}finally{await h.close();}
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
  }
  async function preclaimMarker(child) {
    const path=join(await realpath(hostStateRoot),'direct-human-claims',child.intent_id+'.json');
    const bytes=await readPreclaimFile(path);if(bytes===null)return null;
    const proof=JSON.parse(bytes);if(proof.schema_version!==preclaimSchema)return null;
    if(proof.intent_id!==child.intent_id||proof.root_id!==child.root_id||proof.child_digest!==canonicalDigest(child)||
        proof.executor_revision!==preclaimLegacyRevision||proof.failure_code!=='DIRECT_IDENTITY_TARGET_UNBOUND'||
        typeof proof.original_task_bytes!=='string'||bytesDigest(Buffer.from(proof.original_task_bytes))!==proof.original_task_sha256)
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','claim前收口证明与原子任务不一致',409);
    const original=JSON.parse(proof.original_task_bytes),result=original.results?.[child.platform];
    if(original.intent_id!==child.root_id||original.schema_version!=='baishang-publish-task-result.v1'||
        original.package_id!==child.package_id||original.source_video_sha256!==child.source_video_sha256||
        original.child_intents?.[child.platform]?.intent_id!==child.intent_id||
        canonicalDigest(result)!==proof.original_result_digest||result?.intent_id!==child.intent_id||
        result.status!=='IN_PROGRESS'||result.code!=='DIRECT_PUBLISH_TASK_IN_PROGRESS'||
        result.external_effect!=='UNKNOWN'||result.submit_attempted!==false||result.failure_code!==proof.failure_code)
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原错误回执无法证明已知claim前拒绝',409);
    return {path,sha256:bytesDigest(Buffer.from(bytes)),proof};
  }
  async function assertPreclaimNoExecution(child) {
    const root=await realpath(hostStateRoot);
    for(const directory of ['direct-human-receipts','direct-human-account-policies','direct-human-account-check-claims','direct-human-account-check-results']) {
      const parent=join(root,directory),info=await lstat(parent).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(info&&(!info.isDirectory()||info.isSymbolicLink()||await realpath(parent)!==parent))
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','执行证据目录不安全',409);
      const key=directory.includes('account-check-')?`${child.intent_id}-${child.platform}`:child.intent_id;
      const path=join(root,directory,key+'.json');
      const exists=await lstat(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(exists)fail('DIRECT_PUBLISH_PRECLAIM_UNPROVEN','存在执行证据，保留UNKNOWN',409);
    }
    const staging=join(root,'direct-human-staging');
    let entries=[];
    try {const info=await lstat(staging);
      if(!info.isDirectory()||info.isSymbolicLink()||await realpath(staging)!==staging)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','staging目录不允许链接',409);
      entries=await readdir(staging);}catch(error){if(error.code!=='ENOENT')throw error;}
    if(entries.length>4096||entries.some(name=>name===child.intent_id||name.startsWith(child.intent_id+'-')))
      fail('DIRECT_PUBLISH_PRECLAIM_UNPROVEN','存在staging或无法完整检查，保留UNKNOWN',409);
    try {await composeBindings.loadByIntentPlatform({intent_id:child.intent_id,platform:child.platform});
      fail('DIRECT_PUBLISH_PRECLAIM_UNPROVEN','存在原页面归属，保留UNKNOWN',409);
    }catch(error){if(error.code!=='COMPOSE_PAGE_BINDING_NOT_FOUND')throw error;}
    const scope=await composeBindings.inspectScope({intent_id:child.intent_id,platform:child.platform,
      package_id:child.package_id,source_video_sha256:child.source_video_sha256});
    if(scope.status!=='CLEAR_AT_OBSERVATION')fail('DIRECT_PUBLISH_PRECLAIM_UNPROVEN','原作品作用域不明确，保留UNKNOWN',409);
  }
  const preclaimIdentityEligible=(child,result,authority)=>!!child&&child.executor_revision===preclaimLegacyRevision&&child.attempt<3&&
        authority.dialogueContext?.explicit_task_root_id===child.root_id&&
        result?.intent_id===child.intent_id&&result.status==='IN_PROGRESS'&&result.code==='DIRECT_PUBLISH_TASK_IN_PROGRESS'&&
        result.external_effect==='UNKNOWN'&&result.submit_attempted===false&&result.failure_code==='DIRECT_IDENTITY_TARGET_UNBOUND';
  async function retirePreclaimIdentity(child,result,previousTask,authority) {
    if(!preclaimIdentityEligible(child,result,authority))return null;
    const existing=await preclaimMarker(child);
    if(existing){await assertPreclaimNoExecution(child);return existing;}
    const root=await realpath(hostStateRoot),claimRoot=join(root,'direct-human-claims'),claimPath=join(claimRoot,child.intent_id+'.json');
    const claim=await lstat(claimPath).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(claim)return null;
    const originalBytes=await readPreclaimFile(join(root,'publish-task-results',child.root_id+'.json'));
    if(originalBytes===null||canonicalDigest(JSON.parse(originalBytes))!==canonicalDigest(previousTask)||
        previousTask?.child_intents?.[child.platform]?.intent_id!==child.intent_id||
        previousTask.package_id!==child.package_id||previousTask.source_video_sha256!==child.source_video_sha256)return null;
    await assertPreclaimNoExecution(child);
    const proof={schema_version:preclaimSchema,intent_id:child.intent_id,root_id:child.root_id,
      child_digest:canonicalDigest(child),executor_revision:child.executor_revision,failure_code:result.failure_code,
      original_task_bytes:originalBytes,original_task_sha256:bytesDigest(Buffer.from(originalBytes)),
      original_result_digest:canonicalDigest(result),conclusion:'PRECLAIM_LOCAL_REJECTION',
      external_effect:'NOT_ATTEMPTED',historical_result_preserved:true,retired_at:new Date(clock()).toISOString()};
    await ensurePrivateDirectory(claimRoot);
    // All old publishers use this same O_EXCL claim path. A terminal marker
    // wins against late old execution; if an uploader won first, do not retry.
    let handle;
    try {handle=await open(claimPath,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_NOFOLLOW,0o400);}
    catch(error){if(error.code==='EEXIST')return null;throw error;}
    try{await handle.writeFile(JSON.stringify(proof)+'\n');await handle.sync();}finally{await handle.close();}
    const parent=await open(claimRoot,fsConstants.O_RDONLY);try{await parent.sync();}finally{await parent.close();}
    await assertPreclaimNoExecution(child);
    return preclaimMarker(child);
  }

  async function localVideoRevision(rootId,loaded,source,authority,requested) {
    const context=authority.dialogueContext,authorization=context?.local_revision;
    const refuse=message=>fail('DIRECT_PUBLISH_LOCAL_REVISION_UNPROVEN',message,409);
    let root;try{root=await realpath(hostStateRoot);}catch(error){if(error.code==='ENOENT'&&!authorization)return null;throw error;}
    const claimRoot=join(root,'direct-human-claims'),path=join(claimRoot,rootId+'.json');
    const reservedBytes=await readPreclaimFile(path);
    if(!authorization) {
      if(reservedBytes&&JSON.parse(reservedBytes).schema_version==='baishang-preclaim-local-revision.v1')refuse('修订任务必须沿已授权的冻结版本接续');
      return null;
    }
    if(context.explicit_task_root_id!==rootId||!HEX64.test(authorization.sha256??''))refuse('缺少原任务明确修订授权');
    const workspace=await realpath(workspaceRoot);
    const declarationBytes=await readPreclaimFile(join(await realpath(loaded.baseDir),'publish-local-revision.json'));
    if(!declarationBytes||bytesDigest(Buffer.from(declarationBytes))!==authorization.sha256)refuse('修订声明不是人工指令绑定的字节');
    const d=JSON.parse(declarationBytes);
    if(d.schema_version!=='baishang-local-subtitle-revision.v1'||d.kind!=='SUBTITLE_TIMING_CORRECTION'||
        d.root_id!==rootId||d.package_id!==loaded.manifest.package_id||d.manifest_path!==loaded.relativePath||
        d.to?.video_sha256!==source?.sha256||d.to?.manifest_sha256!==loaded.digest||
        !HEX64.test(d.from?.video_sha256??'')||d.from.video_sha256===d.to.video_sha256)
      refuse('仅支持同包同清单路径的明确字幕时码修订');
    const assertRevisionHistory=(original,children)=>{
      const rootKeys=['schema_version','intent_id','package_id','source_video_sha256','manifest_path','manifest_sha256',
        'requested_publication_modes','requested_platforms','results','execution_trace','status','final_publication_verified',
        'child_intents','additional_human_confirmation_requested','repeated_upload_performed','user_cleared_page_restart_performed','recovery_policy'];
      const childResultKeys=['status','code','submit_attempted','external_effect','intent_id','next_action','failure_code','additional_human_confirmation_required'];
      const localResultKeys=['status','code','message','external_effect','phase','upload_attempted','submit_attempted',
        'additional_human_confirmation_required','next_action','effective_manifest_path','effective_manifest_sha256'];
      if(original.schema_version!=='baishang-publish-task-result.v1'||original.intent_id!==rootId||original.package_id!==d.package_id||
          original.manifest_path!==d.manifest_path||original.source_video_sha256!==d.from.video_sha256||
          Object.keys(original).some(k=>!rootKeys.includes(k))||original.status!=='TASK_REQUIRES_REPAIR'||original.final_publication_verified!==false||
          original.repeated_upload_performed!==false||original.user_cleared_page_restart_performed!==false||
          !Array.isArray(original.execution_trace)||original.execution_trace.length||!Object.keys(children??{}).length||
          !samePlatforms(Object.keys(original.results??{}),original.requested_platforms)||
          !samePlatforms(Object.keys(original.child_intents??{}),Object.keys(children)))refuse('原报告包含未归因执行、费用或子任务记录');
      for(const platform of original.requested_platforms) {
        const child=children[platform],result=original.results[platform];
        if(child) {
          if(child.root_id!==rootId||child.package_id!==d.package_id||child.manifest_path!==d.manifest_path||child.attempt!==1||
              child.source_video_sha256!==d.from.video_sha256||!preclaimIdentityEligible(child,result,authority)||
              original.child_intents[platform].intent_id!==child.intent_id||Object.keys(result).some(k=>!childResultKeys.includes(k)))
            refuse('原子任务不是精确无外部效果的身份拒绝');
        }else if(platform!=='wechat_channels'||result?.status!=='FAILED'||result.phase!=='LOCAL_INPUT'||result.code!=='WECHAT_SHORT_TITLE_UNSAFE'||
            result.external_effect!=='NOT_ATTEMPTED'||result.upload_attempted!==false||result.submit_attempted!==false||
            result.effective_manifest_path!==original.manifest_path||result.effective_manifest_sha256!==original.manifest_sha256||
            Object.keys(result).some(k=>!localResultKeys.includes(k)))
          refuse('无child平台没有精确的本地拒绝记录');
      }
    };
    const previous=await loadManifest(workspaceRoot,d.from.manifest.path);
    if(previous.digest!==d.from.manifest.sha256||previous.manifest.package_id!==d.package_id)refuse('修订前冻结清单不匹配');
    const oldVideo=await resolveAsset(previous.baseDir,sourceAsset(previous.manifest,requested[0],'video'),'revision.old_video');
    if(oldVideo.sha256!==d.from.video_sha256||oldVideo.declaredSha256&&oldVideo.declaredSha256!==oldVideo.sha256||
        source.declaredSha256&&source.declaredSha256!==source.sha256)refuse('旧新成片必须仍可读取并匹配声明');
    const bound=async (asset,workspaceOnly=true)=>{
      if(!HEX64.test(asset?.sha256??''))refuse('修订证据缺少冻结摘要');
      const result=await resolveAsset(loaded.baseDir,asset,'revision.evidence');
      if(result.sha256!==asset.sha256||workspaceOnly&&!inside(workspace,result.path))refuse('修订证据越界或已变化');
      return result;
    };
    // The original material may live in the user's configured external material
    // directory, like the sourceAsset already accepted by this publisher.
    const originalSource=await bound(d.source,false);
    if(d.from.source_sha256!==originalSource.sha256||d.to.source_sha256!==originalSource.sha256)refuse('旧新版本没有绑定同一原素材身份');
    const beforeSub=await bound(d.subtitles?.before),afterSub=await bound(d.subtitles?.after);
    if(beforeSub.sha256===afterSub.sha256||beforeSub.size>1048576||afterSub.size>1048576)refuse('缺少有界字幕时码差异');
    if(extname(beforeSub.path)!==extname(afterSub.path))refuse('旧新字幕格式必须相同');
    const pngTimeline=extname(beforeSub.path)==='.json';
    const asrFile=await bound(d.timeline?.asr),edlFile=pngTimeline?null:await bound(d.timeline?.edit_plan);
    if(asrFile.size>1048576||edlFile?.size>1048576||
        d.from.asr_sha256!==asrFile.sha256||d.to.asr_sha256!==asrFile.sha256||
        !pngTimeline&&(d.from.edit_plan_sha256!==edlFile.sha256||d.to.edit_plan_sha256!==edlFile.sha256))
      refuse('旧新版本必须冻结同一原ASR与保留/跳过片段');
    if(pngTimeline&&(!d.timeline.trim||d.from.trim_start_seconds!==d.timeline.trim.start_seconds||
        d.to.trim_start_seconds!==d.timeline.trim.start_seconds||d.from.trim_end_seconds!==d.timeline.trim.end_seconds||
        d.to.trim_end_seconds!==d.timeline.trim.end_seconds))refuse('旧新连续裁剪范围不一致');
    const receipts=context.local_revision_tool_receipts??[];
    const receipt=(id,name)=>{const matches=receipts.filter(r=>r.call_id===id&&r.name===name);
      if(matches.length!==1)refuse('缺少真实会话制作或终版QC回执');return matches[0].value;};
    const execution=receipt(d.evidence?.local_exec_call_id,'baishang_local_exec');
    const runRoot=typeof execution.output_root==='string'?await realpath(execution.output_root):null;
    if(execution.schema_version!=='baishang-local-exec.v1'||execution.status!=='COMPLETED'||execution.exit_code!==0||
        execution.cleanup_status!=='OWNED_GROUP_STOPPED'||execution.confinement!=='MACOS_SEATBELT_ALWAYS_ON'||
        execution.retry_unconfined!==false||typeof execution.output_root!=='string'||
        !runRoot||!inside(join(workspace,'media-output'),runRoot)||!/^run-[A-Za-z0-9]+$/.test(runRoot.split('/').at(-1))||
        !inside(runRoot,source.path)||!inside(runRoot,afterSub.path))refuse('新成片和新字幕未绑定已完成的本地制作run');
    const qc=receipt(d.evidence.qc_call_id,'baishang_av_qc_wrapper'),reference=receipt(d.evidence.reference_call_id,'baishang_reference_media_wrapper');
    const qcFile=await bound(d.evidence.qc),referenceFile=await bound(d.evidence.reference);
    if(qc.status!=='LOCAL_TECHNICAL_QC_ONLY'||qc.report?.schema_version!=='av-qc-report.v1'||
        qc.report.media_sha256!==source.sha256||qc.report.technical_status!=='PASS'||qc.report.human_qc!=='UNVERIFIED'||
        qc.artifact?.sha256!==qcFile.sha256||reference.status!=='LOCAL_REFERENCE_ANALYZED'||
        reference.manifest?.schema_version!=='reference-media-evidence-manifest.v1'||reference.manifest.media_sha256!==source.sha256||reference.manifest_artifact?.sha256!==referenceFile.sha256||
        qc.report.manifest_sha256!==referenceFile.sha256||canonicalDigest(JSON.parse(await readFile(qcFile.path,'utf8')))!==canonicalDigest(qc.report)||
        canonicalDigest(JSON.parse(await readFile(referenceFile.path,'utf8')))!==canonicalDigest(reference.manifest)||
        !['full_decode','duration_limit','minimum_dimensions','audio_present'].every(name=>qc.report.checks?.filter(c=>c.name===name&&c.status==='PASS').length===1))
      refuse('实际终版QC/参考证据没有绑定新视频');
    const originalReference=receipt(d.evidence.source_reference_call_id,'baishang_reference_media_wrapper');
    const originalReferenceFile=await bound(d.evidence.source_reference);
    const asrTimeMapping=originalReference.manifest?.asr_provenance?.time_mapping;
    if(originalReference.status!=='LOCAL_REFERENCE_ANALYZED'||
        originalReference.manifest?.schema_version!=='reference-media-evidence-manifest.v1'||
        originalReference.manifest.media_sha256!==originalSource.sha256||
        originalReference.manifest.transcript_sha256!==asrFile.sha256||
        originalReference.manifest_artifact?.sha256!==originalReferenceFile.sha256||
        canonicalDigest(JSON.parse(await readFile(originalReferenceFile.path,'utf8')))!==canonicalDigest(originalReference.manifest)||
        asrTimeMapping?.kind!=='CONTIGUOUS_1X_DECLARED_NOT_VERIFIED'||
        asrTimeMapping.media_offset_seconds!==d.timeline.asr_media_offset_seconds)
      refuse('原素材和原ASR缺少真实参考分析回执绑定');
    const decode=async asset=>new TextDecoder('utf-8',{fatal:true}).decode(await readFile(asset.path));
    const subtitleInputs={before:await decode(beforeSub),after:await decode(afterSub),asr:JSON.parse(await decode(asrFile)),
      offsetSeconds:d.timeline.asr_media_offset_seconds,durationSeconds:reference.manifest.measured?.duration,
      sourceDurationSeconds:originalReference.manifest.measured?.duration};
    const subtitleProof=pngTimeline?validatePngSubtitleRevision({...subtitleInputs,trim:d.timeline.trim}):
      validateLocalSubtitleRevision({...subtitleInputs,format:extname(beforeSub.path),edl:JSON.parse(await decode(edlFile)),sourceSha:originalSource.sha256});
    if(pngTimeline) {
      const contract=d.subtitles.render_contract;
      const expected={wrapper:'b9c8387544650c9b8664e68c32159eeede0b9251b92b844f0aa6a83e6dec425a',
        renderer:'d2c44db9a25593189646a20d6ec47cbab9a353b0e314bc4076bb2d7038b3fc79',
        font:'9ff3ce9439fe285cdabb46f9ceb46b1ac58f1ca07e6f4a764e8286db621a0af9'};
      if(!contract||contract.width!==1080||contract.height!==1920||Object.keys(contract).some(k=>!['width','height',...Object.keys(expected)].includes(k)))
        refuse('PNG字幕缺少原固定渲染器/字体/尺寸契约');
      if(reference.manifest.measured.width!==contract.width||reference.manifest.measured.height!==contract.height)
        refuse('新成片尺寸与原字幕渲染契约不匹配');
      for(const [name,sha] of Object.entries(expected))if((await bound(contract[name],false)).sha256!==sha)refuse('PNG字幕渲染器或字体不是原固定版本');
      const oldPngs=new Map();
      for(const [version,asset] of [['before',beforeSub],['after',afterSub]]) {
        const timeline=subtitleProof[version==='before'?'old':'next'],pngs=d.subtitles.pngs?.[version];
        if(timeline.source_transcript&&await realpath(resolve(dirname(asset.path),timeline.source_transcript))!==asrFile.path)
          refuse('PNG时间轴转写路径与冻结原ASR不一致');
        if(!Array.isArray(pngs)||pngs.length!==timeline.cues.length)refuse('PNG字幕资产清单不完整');
        for(const [index,cue] of timeline.cues.entries()) {
          const png=await bound(pngs[index]);
          if(png.path!==await realpath(resolve(dirname(asset.path),cue.png))||png.size>16777216||
              version==='after'&&!inside(runRoot,png.path))refuse('PNG字幕资产路径或制作run不匹配');
          const header=(await readFile(png.path)).subarray(0,24);
          if(header.length!==24||header.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||header.toString('ascii',12,16)!=='IHDR'||
              header.readUInt32BE(16)!==1080||header.readUInt32BE(20)!==1920)refuse('字幕PNG尺寸或格式不符');
          if(version==='before') {
            if(oldPngs.has(cue.text)&&oldPngs.get(cue.text)!==png.sha256)refuse('旧稿同文字PNG样式不唯一');
            oldPngs.set(cue.text,png.sha256);
          } else if(oldPngs.has(cue.text)&&oldPngs.get(cue.text)!==png.sha256)refuse('未改文字的PNG样式字节发生变化');
        }
      }
      delete subtitleProof.old;delete subtitleProof.next;
      subtitleProof.render_contract_sha256=canonicalDigest(contract);
      subtitleProof.unchanged_text_pngs='EXACT_BYTES_PRESERVED';
      subtitleProof.repartitioned_png_style='DECLARED_FIXED_RENDERER_NOT_INDEPENDENTLY_ATTESTED';
    }
    for(const platform of requested) {
      parseDirectIdentityPolicy(authority.authorizationText,{[platform]:loaded.manifest.platforms?.[platform]?.account||DEFAULT_ACCOUNTS[platform]},[platform],
        {[platform]:loaded.manifest.platforms?.[platform]?.identity_check_mode});
      if((await taskInputs(previous,platform)).nonVideoDigest!==(await taskInputs(loaded,platform)).nonVideoDigest)
        refuse('修订改变了文案、封面、身份或发布模式');
    }
    let reservation=reservedBytes?JSON.parse(reservedBytes):null;
    if(reservation&&(reservation.schema_version!=='baishang-preclaim-local-revision.v1'||reservation.root_id!==rootId||
        reservation.declaration_sha256!==authorization.sha256||reservation.declaration_bytes!==declarationBytes))refuse('原root已冻结另一版本或存在正常执行claim');
    if(!reservation) {
      const originalBytes=await readPreclaimFile(join(root,'publish-task-results',rootId+'.json'));
      if(!originalBytes)refuse('缺少完整原任务持久回执');
      const original=JSON.parse(originalBytes),children={};
      if(original.schema_version!=='baishang-publish-task-result.v1'||original.intent_id!==rootId||original.package_id!==d.package_id||
          original.manifest_path!==d.manifest_path||original.source_video_sha256!==oldVideo.sha256||
          !Array.isArray(original.requested_platforms)||!requested.length||
          requested.some(p=>!original.requested_platforms.includes(p)))refuse('原任务范围或旧视频证据不一致');
      assertHistoricalPublicationModes(original,loaded.manifest,original.requested_platforms);
      for(const platform of PLATFORMS) {
        for(let attempt=1;attempt<=3;attempt++) {
          const child=await taskChild(rootId,platform,attempt);
          if(child) {
            if(attempt!==1||!original.requested_platforms.includes(platform)||child.source_video_sha256!==oldVideo.sha256||child.package_id!==d.package_id||
                child.manifest_path!==d.manifest_path||!preclaimIdentityEligible(child,original.results?.[platform],authority)||
                original.child_intents?.[platform]?.intent_id!==child.intent_id)refuse('已有历史不是精确已审preclaim身份拒绝');
            assertHistoricalPublicationModes(child,loaded.manifest,[platform]);
            const claim=await readPreclaimFile(join(claimRoot,child.intent_id+'.json'));
            if(claim&&!await preclaimMarker(child))refuse('旧子任务存在普通claim');
            children[platform]=child;
          } else {
            const fake={intent_id:canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:rootId,platform,attempt}),platform,
              package_id:d.package_id,source_video_sha256:oldVideo.sha256};
            if(await lstat(join(claimRoot,fake.intent_id+'.json')).catch(e=>{if(e.code==='ENOENT')return null;throw e;}))refuse('缺child却有执行claim');
            await assertPreclaimNoExecution(fake);
          }
        }
        if(original.requested_platforms.includes(platform)&&!children[platform]) {
          const local=original.results?.[platform];
          if(platform!=='wechat_channels'||original.child_intents?.[platform]||local?.status!=='FAILED'||local.phase!=='LOCAL_INPUT'||
              local.code!=='WECHAT_SHORT_TITLE_UNSAFE'||local.external_effect!=='NOT_ATTEMPTED'||local.upload_attempted!==false||local.submit_attempted!==false)
            refuse('无child平台没有精确持久化的微信本地短标题拒绝证据');
        }
        await assertPreclaimNoExecution({intent_id:rootId,platform,package_id:d.package_id,source_video_sha256:oldVideo.sha256});
      }
      assertRevisionHistory(original,children);
      const childDirectory=join(root,'publish-task-children',rootId);
      if((await readdir(childDirectory)).some(name=>!Object.keys(children).some(p=>name===p+'-1.json')))refuse('存在未归因的子任务记录');
      for(const child of Object.values(children))await assertPreclaimNoExecution(child);
      reservation={schema_version:'baishang-preclaim-local-revision.v1',root_id:rootId,declaration_sha256:authorization.sha256,
        declaration_bytes:declarationBytes,authorization,original_task_bytes:originalBytes,original_task_sha256:bytesDigest(Buffer.from(originalBytes)),
        children,old_evidence_digests:[canonicalDigest(original),...Object.values(children).map(canonicalDigest)],
        subtitle_proof:subtitleProof,asr_sha256:asrFile.sha256,edit_plan_sha256:edlFile?.sha256??null,
        local_execution_receipt:execution,terminal_qc_sha256:qcFile.sha256,source_identity_sha256:originalSource.sha256,
        render_source_relation:'DECLARED_SOURCE_AND_TIMING_DIFF_NOT_INDEPENDENT_PIXEL_ATTESTATION',reserved_at:new Date(clock()).toISOString()};
      await ensurePrivateDirectory(claimRoot);
      let handle;try{handle=await open(path,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_NOFOLLOW,0o400);}
      catch(error){if(error.code==='EEXIST')refuse('另一执行者已冻结原root，请只核对现有记录');throw error;}
      try{await handle.writeFile(JSON.stringify(reservation)+'\n');await handle.sync();}finally{await handle.close();}
      const parent=await open(claimRoot,fsConstants.O_RDONLY);try{await parent.sync();}finally{await parent.close();}
    }
    if(bytesDigest(Buffer.from(reservation.original_task_bytes??''))!==reservation.original_task_sha256)refuse('原回执冻结字节已变化');
    const original=JSON.parse(reservation.original_task_bytes);
    assertRevisionHistory(original,reservation.children);
    if(original.intent_id!==rootId||original.source_video_sha256!==d.from.video_sha256||original.package_id!==d.package_id||
        requested.some(p=>!original.requested_platforms.includes(p)))refuse('冻结后的范围或旧来源不一致');
    const expectedDigests=[canonicalDigest(original),...Object.values(reservation.children).map(canonicalDigest)];
    if(canonicalDigest(expectedDigests)!==canonicalDigest(reservation.old_evidence_digests))refuse('旧来源证据集合不一致');
    for(const [platform,child] of Object.entries(reservation.children)) {
      if(canonicalDigest(await taskChild(rootId,platform,1))!==canonicalDigest(child)||!preclaimIdentityEligible(child,original.results[platform],authority))refuse('旧child或拒绝证明已变化');
      const marker=await preclaimMarker(child)??await retirePreclaimIdentity(child,original.results[platform],original,authority);
      if(!marker)refuse('旧任务尚未完成排他终止');
    }
    return {from:d.from.video_sha256,to:d.to.video_sha256,sha256:authorization.sha256,oldEvidenceDigests:expectedDigests,originalTask:original};
  }

  function assertStructuredRepost(authority,platform) {
    const resolved=readResolvedCleanupIntent(authority);
    if(resolved && (resolved.repost_deleted_platforms.includes(platform) ||
        resolved.cleanup_facts.some(f=>f.platform===platform&&f.kind==='PUBLISHED_WORK_DELETED')) && !hasAuthorityRepost(authority,platform))
      fail('DELETED_PUBLISHED_PUBLISH_AUTHORITY_REQUIRED','删除事实本身不授予该平台重新上传权限',409);
  }

  async function publishedRepostReceipt(intentId,platform,loaded,sourceSha) {
    try {
    const expected={intentId,platform,packageId:loaded.manifest.package_id,sourceVideoSha256:sourceSha,manifestSha256:loaded.digest};
    const direct=await taskReceipt(intentId);
    if(isPublishedRepostReceipt(direct,expected))return direct;
    let rootId=direct?.task_child?.root_id??intentId;
    if(!direct) {
      const claim=JSON.parse(await readPreclaimFile(join(await realpath(hostStateRoot),'direct-human-claims',intentId+'.json'))??'null');
      if(claim?.schema_version!=='baishang-direct-human-publish-claim.v1' || claim.intent_id!==intentId ||
          !HEX64.test(claim.task_root_id??'') || ![1,2,3].includes(claim.task_child_attempt) ||
          claim.manifest_sha256!==loaded.digest || !claim.requested_platforms?.includes(platform))return null;
      const child=await taskChild(claim.task_root_id,platform,claim.task_child_attempt);
      if(child?.intent_id!==intentId || child.package_id!==loaded.manifest.package_id ||
          child.source_video_sha256!==sourceSha || child.manifest_sha256!==loaded.digest)return null;
      rootId=claim.task_root_id;
    }
    const summary=await taskReceipt(rootId,true);
    const result=summary?.results?.[platform],ref=result?.status_receipt;
    if(result?.intent_id!==intentId || result.status!=='PUBLISHED_VERIFIED' || !ref?.persisted ||
        typeof ref.path!=='string' || !HEX64.test(ref.sha256??''))return null;
    const root=join(await realpath(hostStateRoot),'status-read-receipts');
    let path;
    try {path=await realpath(ref.path);}catch(error){if(error.code==='ENOENT')return null;throw error;}
    if(dirname(path)!==root || (await lstat(ref.path)).isSymbolicLink())return null;
    const bytes=await readPreclaimFile(path);
    if(bytes===null || bytesDigest(Buffer.from(bytes))!==ref.sha256)return null;
    const receipt=JSON.parse(bytes);
    return isPublishedRepostReceipt(receipt,expected)?receipt:null;
    } catch { return null; } // Unavailable evidence never grants a repost.

  }

  // Bounded scan of earlier receipts for the same package, source video and
  // platform whose external effect is UNKNOWN and which have no page binding
  // (the binding scope decides every case that has one). A receipt that cannot
  // be read is not proof of absence.
  async function unresolvedPriorUpload(platform, packageId, sourceSha256, ownRootId) {
    if (!HEX64.test(sourceSha256 ?? '')) return null;
    const dir = join(await realpath(hostStateRoot), 'direct-human-receipts');
    let names;
    try { names = (await readdir(dir)).filter(name => /^[0-9a-f]{64}\.json$/u.test(name)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (names.length > 5000) return { intent_id: null };
    for (const name of names) {
      const id = name.slice(0, 64);
      if (id === ownRootId) continue;
      let receipt;
      try { receipt = await taskReceipt(id); } catch { return { intent_id: id }; }
      const row = receipt?.results?.[platform];
      if (!receipt || receipt.package_id !== packageId || receipt.source_video_sha256 !== sourceSha256 ||
          row?.external_effect !== 'UNKNOWN' || row.upload_attempted !== true) continue;
      if (receipt.task_child?.root_id === ownRootId) continue;
      try { await composeBindings.loadByIntentPlatform({ intent_id: id, platform }); continue; }
      catch (error) { if (!(error instanceof ComposePageBindingError && error.code === 'COMPOSE_PAGE_BINDING_NOT_FOUND')) throw error; }
      return { intent_id: id };
    }
    return null;
  }

  async function saveTaskResult(intentId, result) {
    const root=join(hostStateRoot,'publish-task-results');await ensurePrivateDirectory(root);
    const path=join(root,`${intentId}.json`),temp=join(root,`${intentId}-${randomUUID()}.tmp`);
    await writeFile(temp,`${JSON.stringify(result,null,2)}\n`,{flag:'wx',mode:0o600});await rename(temp,path);return path;
  }

  async function executeTask(input, authority) {
    operations.check();
    const planContext = planContextFromAuthority(authority);
    await ensurePrivateDirectory(hostStateRoot);
    if (!isRecord(input) || typeof input.manifestPath !== 'string' ||
        Object.keys(input).some(k => !['manifestPath', 'platforms', 'publicationModes'].includes(k)) ||
        !isRecord(authority) || typeof authority.humanMessageId !== 'string' || !authority.humanMessageId ||
        !Number.isSafeInteger(authority.turn) || typeof authority.authorizationText !== 'string' ||
        !Array.isArray(authority.requestedPlatforms) || typeof authority.useDefaultPlatforms !== 'boolean')
      fail('DIRECT_PUBLISH_INPUT_INVALID', '需要当前发布任务和素材清单', 400);
    const adapter = typeof adapterOrGetter === 'function' ? await adapterOrGetter() : adapterOrGetter;
    const loaded = await loadManifest(workspaceRoot, input.manifestPath);
    const requested = input.platforms === null ? manifestPlatforms(loaded.manifest, adapter?.platforms ?? [])
      : normalizePlatforms(input.platforms, 'platforms');
    if (!authority.useDefaultPlatforms && !platformSubset(requested, authority.requestedPlatforms))
      fail('DIRECT_PUBLISH_PLATFORM_SCOPE_MISMATCH', '工具平台集合超出当前人工指令授权范围', 409);
    readResolvedCleanupIntent(authority,requested);
    assertSchedulesOffered({ platforms: Object.fromEntries(requested.map(p => [p, loaded.manifest.platforms?.[p]])) }, input.publicationModes); assertRequestedPublicationModes(loaded.manifest, requested, input.publicationModes);
    let intentId = publishTaskRootId(authority);
    const source = await resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, requested[0], 'video'), 'video').catch(()=>null);
    let revision=null;
    const taskSourceMatches=async record=>{
      if(record.source_video_sha256===source?.sha256||revision&&source?.sha256===revision.to&&
          record.source_video_sha256===revision.from&&revision.oldEvidenceDigests.includes(canonicalDigest(record)))return true;
      const current=loaded.workRevision;
      if(!current?.sourceSha256)return false;
      const original=await readOriginal(()=>originalTaskManifest(record,
        record.platform??Object.keys(record.manifest_snapshot?.platforms??{})[0]??requested[0],{validatePublication:false}));
      const previous=original.workRevision;
      return original.digest===record.manifest_sha256&&sourceAsset(original.manifest,requested[0],'video')?.sha256===record.source_video_sha256&&
        previous?.workId===current.workId&&canonicalDigest(previous.task)===canonicalDigest(current.task)&&
        previous.sourceSha256===current.sourceSha256;
    };
    if(authority.dialogueContext) {
      const context=authority.dialogueContext;
      if(typeof context.origin_human_message_id!=='string'||!context.origin_human_message_id||
          !Number.isSafeInteger(context.origin_turn)||context.origin_turn<0||typeof context.origin_authorization_text!=='string'||
          bytesDigest(Buffer.from(context.origin_authorization_text))!==context.origin_text_sha256)
        fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','任务接续缺少原始人工指令绑定',409);
      if(context.inherited!==true&&(context.origin_human_message_id!==authority.humanMessageId||context.origin_turn!==authority.turn))
        fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','首轮任务来源必须是当前人工消息',409);
      const originId=bytesDigest(Buffer.from(JSON.stringify(['baishang-direct-human-publish-intent.v1',
        context.origin_human_message_id,context.origin_turn,context.origin_authorization_text]),'utf8'));
      const originEvidence=[await taskReceipt(originId),await taskReceipt(originId,true)].filter(Boolean);
      for(const platform of requested)for(let attempt=1;;attempt++) {
        const child=await taskChild(originId,platform,attempt);if(!child)break;
        originEvidence.push(child);
      }
      const originRoots=new Set(originEvidence.length?[originId]:[]);
      // A trusted human answer can add cleanup facts before the very first
      // tool call. Older task roots hash that effective text rather than the
      // original utterance. Recover its sealed children by the exact source
      // message/turn, never by a title or by the model's supplied manifest.
      // A canonical local-only result does not rule out a later legacy root.
      {
        const childRoot=join(await realpath(hostStateRoot),'publish-task-children');
        let entries=[];
        try {if(await realpath(childRoot)!==childRoot)fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原任务子目录不能是链接',409);
          entries=await readdir(childRoot,{withFileTypes:true});}
        catch(error){if(error.code!=='ENOENT')throw error;}
        if(entries.length>1024)fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原任务索引超出唯一核查范围',409);
        for(const entry of entries) {
          if(!HEX64.test(entry.name))continue;
          if(!entry.isDirectory()||entry.isSymbolicLink())fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原任务索引类型无效',409);
          for(const platform of PLATFORMS) {
            const child=await taskChild(entry.name,platform,1);
            if(child&&(child.origin_human_message_id??child.human_message_id)===context.origin_human_message_id&&
                (child.origin_turn??child.turn)===context.origin_turn&&
                (child.origin_text_sha256===undefined||child.origin_text_sha256===context.origin_text_sha256)) {
              originEvidence.push(child);
              originRoots.add(child.root_id);
            }
          }
        }
      }
      // A later human turn may name the root of a schedule occurrence that already ran in this session. That root
      // cannot be re-derived from today's text or schedule definition; its own durable records, written when it ran,
      // prove the occurrence. They are not reuse authority: on every requested platform a child of this very root
      // must already be the unsubmitted page that this request's own DRAFT_ABSENT fact closed, by its persisted proof,
      // and that fact must come from the human message that initiated this request (the origin a confirmed card keeps).
      // Another occurrence of the same work, a page closed on other evidence, or an older fact nominated together with
      // its own older root is refused before anything runs.
      if(context.inherited===true&&context.scheduled_task_root_id!==undefined) {
        const named=HEX64.test(context.scheduled_task_root_id??'')
          ? [await taskReceipt(context.scheduled_task_root_id),await taskReceipt(context.scheduled_task_root_id,true)].filter(Boolean) : [];
        if(!named.length||planContext||typeof context.session_id!=='string'||!context.session_id||
            named.some(record=>record.plan_context?.kind!=='schedule'||record.plan_context.session_id!==context.session_id))
          fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原发布任务尚无持久作品绑定或有效计划来源',409);
        originEvidence.push(...named);
        for(const platform of requested) {
          let closed=false;
          for(let attempt=1;;attempt++) {
            const child=await taskChild(context.scheduled_task_root_id,platform,attempt);if(!child)break;
            originEvidence.push(child);
            if(closed||!await abandonedTaskPage(child.intent_id,platform,loaded.manifest.package_id,source?.sha256))continue;
            const page=await composeBindings.loadByIntentPlatform({intent_id:child.intent_id,platform});
            const proof=(await readAbandonmentProof(page,page.state.revision-1)).value;
            closed=proof.intent_id===child.intent_id&&proof.platform===platform&&(context.cleanup_facts??[]).some(fact=>
              fact.platform===platform&&fact.kind==='DRAFT_ABSENT'&&fact.human_message_id===context.origin_human_message_id&&
              fact.turn===context.origin_turn&&canonicalDigest(fact)===canonicalDigest(proof.cleanup_fact_source??null));
          }
          if(!closed)fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','所指原定时任务在该平台没有由本次清理事实收口的原页面，未沿用',409);
        }
        originRoots.add(context.scheduled_task_root_id);
      }
      for (const record of originEvidence) assertStoredPlan(planContext, record);
      if(originEvidence.length===0&&context.inherited===true&&!planContext)
        fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND','原发布任务尚无持久作品绑定或有效计划来源',409);
      if(originEvidence.length===0)originRoots.add(originId);
      if(originRoots.size!==1)
        fail('DIRECT_PUBLISH_TASK_SOURCE_AMBIGUOUS','原人工消息对应多个历史任务，不能猜测或重新上传',409);
      revision=await localVideoRevision([...originRoots][0],loaded,source,authority,requested);
      for(const original of originEvidence)if(original.package_id!==loaded.manifest.package_id||
          original.source_video_sha256&&source&&!await taskSourceMatches(original)||
          !original.source_video_sha256&&original.manifest_path!==loaded.relativePath)
        fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','继续或清理回答只能沿用原任务的同一作品与源视频',409);
      // Continuation keeps the durable task/child claims, even after the old
      // compose page has reached a terminal state and no longer blocks scope.
      intentId=[...originRoots][0];
    }
    const prior = await taskReceipt(intentId);
    const previousTask = await taskReceipt(intentId, true);
    const rootClaimBytes = prior ? null : await readPreclaimFile(join(await realpath(hostStateRoot),'direct-human-claims',intentId+'.json')).catch(async error=>{
      // A regular file at the directory path prevents every claim from being
      // created. Preserve the existing pre-claim failure/recovery path.
      if(error.code==='ENOTDIR' && (await lstat(join(hostStateRoot,'direct-human-claims'))).isFile())return null;
      throw error;
    });
    const rootClaim = rootClaimBytes === null ? null : JSON.parse(rootClaimBytes);
    if (rootClaimBytes !== null && (!isRecord(rootClaim) || rootClaim.schema_version !== 'baishang-direct-human-publish-claim.v1' ||
        rootClaim.intent_id !== intentId || !Array.isArray(rootClaim.requested_platforms) ||
        rootClaim.requested_platforms.length===0 ||
        rootClaim.requested_platforms.some(platform=>!PLATFORMS.includes(platform))))
      fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原任务占用记录无效，不能重新上传',409);
    for (const record of [prior, previousTask, rootClaim]) assertStoredPlan(planContext, record);
    // Continuing an existing task never widens it: every requested platform must
    // already belong to that task (its task record, root claim or a child journal).
    // Another platform is new work with its own confirm card and duplicate checks.
    if (prior || previousTask || rootClaim) {
      const known = new Set([prior, previousTask, rootClaim].flatMap(record =>
        Array.isArray(record?.requested_platforms) ? record.requested_platforms : []));
      for (const platform of PLATFORMS) if (!known.has(platform) && await taskChild(intentId, platform, 1)) known.add(platform);
      if (requested.some(platform => !known.has(platform)))
        fail('DIRECT_PUBLISH_PLATFORM_SCOPE_MISMATCH', '继续原任务不能扩大其平台范围；新增平台需要新的发布确认', 409);
    }
    for (const previous of [prior,previousTask]) assertHistoricalPublicationModes(previous,loaded.manifest,requested);
    for(const old of [prior,previousTask])if(old&&(old.package_id!==loaded.manifest.package_id ||
        source&&old.source_video_sha256&&!await taskSourceMatches(old)))
      fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','同一消息不能替换为另一条视频',409);
    await ensurePrivateDirectory(join(hostStateRoot, 'compose-page-bindings'));
    const approval=verifiedApprovalOf(authority);
    const waiting={...approval?.deferred_platforms, ...(approval?.copyRepair ? {wechat_channels:approval.copyRepair} : {})};
    const originalPlatforms=revision?.originalTask.requested_platforms??previousTask?.requested_platforms??prior?.requested_platforms
      ??(Object.keys(waiting).length?[...new Set([...approval.platforms,...(approval.copyRepair?['wechat_channels']:[])])]:requested);
    if(!Array.isArray(originalPlatforms)||!platformSubset(requested,originalPlatforms)
      ||Object.keys(waiting).some(p=>!originalPlatforms.includes(p)||requested.includes(p)))
      fail('DIRECT_PUBLISH_PLATFORM_SCOPE_MISMATCH','预检平台范围与原授权不一致',409);
    const waitingResult=platform=>platform==='wechat_channels' && approval?.copyRepair ? approval.copyRepair : ({status:waiting[platform]??'LOGIN_REQUIRED',code:waiting[platform]??'LOGIN_REQUIRED',
      external_effect:'NOT_ATTEMPTED',upload_attempted:false,submit_attempted:false,next_action:'WAIT_FOR_LOGIN'});
    // Persist the full original task before any ready platform can write. A
    // crash cannot forget its deferred platforms or turn a prior UNKNOWN into 0.
    if(!previousTask&&Object.keys(waiting).length)await saveTaskResult(intentId,{
      schema_version:'baishang-publish-task-result.v1',intent_id:intentId,package_id:loaded.manifest.package_id,
      ...(planContext?{plan_context:planContext}:{}),source_video_sha256:source?.sha256??null,
      manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,requested_platforms:originalPlatforms,
      requested_publication_modes:publicationModesForReceipt(loaded.manifest,originalPlatforms),
      results:Object.fromEntries(Object.keys(waiting).map(p=>[p,waitingResult(p)])),status:'PREFLIGHT_PARTIAL',child_intents:{}});
    const results = {}, scopes = {}, trace = [], fresh = [], prepared={},children={},abandoned={},retired={},prefile={};
    let effectObservationIncomplete = false;
    const stageEffects = result => Object.fromEntries(['upload_attempted','submit_attempted'].map(key =>
      [key, typeof result?.[key] === 'boolean' ? result[key] : null]));
    const executorRevision=await recoveryRevision();
    const inspect = platform => composeBindings.inspectScope({intent_id:'0'.repeat(64), platform,
      package_id:loaded.manifest.package_id, source_video_sha256:source?.sha256??previousTask?.source_video_sha256??prior?.source_video_sha256});
    const statusReads = new Set();
    async function observeTaskStatus(platform, previous, original = null) {
      statusReads.add(platform);
      const child = children[platform];
      const originalIntent = previous?.intent_id ?? child?.intent_id ?? prior?.intent_id;
      let observed, readAttempted = false, statusLoaded, submitAttempted = previous?.submit_attempted ?? null;
      try {
        if (!HEX64.test(originalIntent ?? ''))
          fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND', '状态读回缺少原任务意图', 409);
        original ??= await taskReceipt(originalIntent);
        assertStoredPlan(planContext, original);
        if (original) {
          if (original.package_id !== loaded.manifest.package_id ||
              source && original.source_video_sha256 !== source.sha256 || !original.requested_platforms?.includes(platform))
            fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '状态读回必须绑定原任务和原作品', 409);
          statusLoaded = await readOriginal(()=>originalTaskManifest(original, platform, { validatePublication: false }));
          if (!original.manifest_snapshot) {
            const boundChild = original.task_child ?? child;
            const inputs = await taskInputs(statusLoaded,platform,null, { validatePublication: false });
            if (!boundChild || boundChild.intent_id !== originalIntent ||
                boundChild.manifest_sha256 !== original.manifest_sha256 ||
                inputs.video.sha256 !== original.source_video_sha256 ||
                inputs.contentDigest !== boundChild.content_digest || inputs.inputDigest !== boundChild.input_digest)
              fail('DIRECT_PUBLISH_TASK_CONTENT_UNVERIFIED','原作品没有快照且内容摘要未确认，不能按新内容读取旧任务',409);
          }
        } else {
          // A lost ACK may leave only the durable child and claim. They bind a
          // read against unchanged inputs, never a new upload or submit attempt.
          submitAttempted = submitAttempted === true ? true : null;
          assertStoredPlan(planContext, child);
          const claim = JSON.parse(await readPreclaimFile(join(await realpath(hostStateRoot),'direct-human-claims',originalIntent+'.json')) ?? 'null');
          if (!child || child.intent_id !== originalIntent || child.manifest_sha256 !== loaded.digest ||
              child.manifest_path !== loaded.relativePath ||
              child.package_id !== loaded.manifest.package_id || child.source_video_sha256 !== source?.sha256 ||
              claim?.schema_version !== 'baishang-direct-human-publish-claim.v1' || claim.intent_id !== originalIntent ||
              claim.manifest_sha256 !== child.manifest_sha256 || claim.task_root_id !== intentId ||
              !claim.requested_platforms?.includes(platform) || (await taskInputs(loaded,platform)).inputDigest !== child.input_digest)
            fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND', 'ACK丢失后的原清单及任务绑定未确认', 409);
          statusLoaded = loaded;
        }
        const binding = await composeBindings.loadByIntentPlatform({intent_id:originalIntent,platform}).catch(error=>{
          if(error.code==='COMPOSE_PAGE_BINDING_NOT_FOUND')return null;throw error;
        });
        if(binding) {
          if(binding.owner.package_id!==statusLoaded.manifest.package_id || binding.owner.origin!==PLATFORM_ORIGINS[platform] ||
              binding.owner.upload_idempotency_key!==`${originalIntent}:${platform}:upload` ||
              binding.owner.source_video_sha256!==(original?.source_video_sha256??child?.source_video_sha256))
            fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','状态读回的原页面归属不一致',409);
          submitAttempted = submitAttempted === true || binding.state.submit_attempt_count > 0;
        }
        await operations.checkActive();
        readAttempted = true;
        observed = await api.readStatus({manifestPath:statusLoaded.relativePath,platform},
          {token:taskSubsetToken,loaded:statusLoaded,statusIntentId:originalIntent});
      } catch (error) {
        observed = {schema_version:PUBLISH_STATUS_READ_RECEIPT_SCHEMA,status:'READ_UNCERTAIN',
          platform,intent_id:originalIntent ?? null,package_id:loaded.manifest.package_id,
          manifest_path:original?.manifest_path ?? child?.manifest_path ?? loaded.relativePath,
          manifest_sha256:original?.manifest_sha256 ?? child?.manifest_sha256 ?? loaded.digest,
          source_video_sha256:original?.source_video_sha256 ?? child?.source_video_sha256 ?? source?.sha256 ?? null,
          inspection:{read_completed:false,code:operationFailure(error,{platform}).code,
            failed_stage:readAttempted?'MANAGEMENT_READ':'ORIGINAL_TASK_BINDING',final_publication_verified:false},
          observed_at:new Date(clock()).toISOString(),external_writes_performed:false,upload_attempted:false,submit_attempted:false};
        observed.receipt = await persistStatusReceipt(hostStateRoot,observed);
      }
      const resolved = observed.receipt?.persisted === true &&
        ['PUBLISHED_VERIFIED','SUBMITTED_UNDER_REVIEW','PLATFORM_REJECTED'].includes(observed.status);
      results[platform] = {...previous,intent_id:originalIntent,submit_attempted:submitAttempted,
        status:resolved?observed.status:(previous?.status ?? 'UNCERTAIN'),
        external_effect:resolved?(observed.status==='PLATFORM_REJECTED'?'PLATFORM_REJECTED':'PLATFORM_ACCEPTED'):'UNKNOWN',
        final_publication_verified:resolved && observed.inspection?.final_publication_verified === true,
        readback_status:observed.status,status_read_attempted:readAttempted,status_receipt:observed.receipt,
        ...(resolved?{management_status:observed.inspection?.management_visible_evidence?.management_status ??
          (observed.status==='PUBLISHED_VERIFIED'?'PUBLISHED':observed.status==='SUBMITTED_UNDER_REVIEW'?'UNDER_REVIEW':'REJECTED'),
          management_visible_evidence:observed.inspection?.management_visible_evidence ?? null}:{}),
        next_action:resolved?null:submitAttempted===true?'OBSERVE_SUBMITTED_WORK':'OBSERVE_EXISTING_TASK',
        ...(statusLoaded?{effective_manifest_path:statusLoaded.relativePath,effective_manifest_sha256:statusLoaded.digest}:{}),
        ...(statusLoaded && restrictedPublicationMode(platform,statusLoaded.manifest.platforms?.[platform] ?? {}) ? {
          publication_mode_verification:'UNVERIFIED',publication_mode_management:null}:{}),
      };
      const auditChild=child?.continuation_of===originalIntent&&child.manifest_sha256===loaded.digest&&HEX64.test(child.copy_revision_sha256??'')?child:null;
      trace.push({action:'STATUS_ONLY',platform,intent_id:auditChild?.intent_id??originalIntent,
        ...(auditChild?{original_page_intent_id:originalIntent}:{}),receipt:observed.receipt,
        read_attempted:readAttempted,status:observed.status,stage_effects:{upload_attempted:false,submit_attempted:false}});
    }
    for (const platform of requested) {
      // A failed local package or missing platform adapter must not prevent
      // another requested platform from completing. No upload claim is taken.
      let oldResult=previousTask?.results?.[platform]??prior?.results?.[platform];
      // A root summary may be missing after a crash. Read the durable child
      // and its execution evidence before classifying any new local input.
      for(let attempt=1;;attempt++) {
        const child=await taskChild(intentId,platform,attempt);if(!child)break;
        assertStoredPlan(planContext, child);
        assertHistoricalPublicationModes(child,loaded.manifest,[platform]);
        if(child.package_id!==loaded.manifest.package_id||source&&!await taskSourceMatches(child))
          fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','子任务与当前视频不一致',409);
        children[platform]=child;
      }
      if(children[platform]) {
        const child=children[platform],receipt=await taskReceipt(child.intent_id);
        const claimed=await lstat(join(hostStateRoot,'direct-human-claims',`${child.intent_id}.json`))
          .catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(receipt?.results?.[platform]&&(oldResult?.intent_id!==child.intent_id||!taskResultAbsorbed(oldResult)))
          oldResult={...receipt.results[platform],intent_id:child.intent_id,
            effective_manifest_path:receipt.manifest_path,effective_manifest_sha256:receipt.manifest_sha256};
        if(claimed&&!receipt&&!taskResultAbsorbed(oldResult))oldResult={status:'IN_PROGRESS',
          code:'DIRECT_PUBLISH_TASK_IN_PROGRESS',external_effect:'UNKNOWN',submit_attempted:null,
          intent_id:child.intent_id,next_action:'OBSERVE_EXISTING_TASK'};
      }
      if (rootClaim?.requested_platforms.includes(platform)) {
        results[platform] = taskResultAbsorbed(oldResult) && (!oldResult.intent_id || oldResult.intent_id===intentId) ? {...oldResult,intent_id:intentId} : {
          status:'IN_PROGRESS',code:'DIRECT_PUBLISH_TASK_IN_PROGRESS',external_effect:'UNKNOWN',submit_attempted:null,
          intent_id:intentId,next_action:'OBSERVE_EXISTING_TASK'};
        continue;
      }
      if(!source&&taskResultAbsorbed(oldResult)){results[platform]=oldResult;continue;}
      try {
        if(!getPlatformRegistration(platform)||!adapter?.platforms?.includes(platform)||typeof adapter.upload!=='function'||typeof adapter.submit!=='function')
          fail('DIRECT_PUBLISH_PLATFORM_ADAPTER_UNAVAILABLE',`${platform}未安装Host发布适配器`,503);
        assertStructuredRepost(authority,platform);
        // Pure identity validation belongs before the child journal and upload
        // claim, just like copy validation. Keep publish()'s post-load recheck.
        parseDirectIdentityPolicy(authority.authorizationText,
          {[platform]:loaded.manifest.platforms?.[platform]?.account || DEFAULT_ACCOUNTS[platform]},[platform],
          {[platform]:loaded.manifest.platforms?.[platform]?.identity_check_mode});
        prepared[platform]=await taskInputs(loaded,platform);
        // PB-06 limits are local content, checked before the child journal like the
        // copy parser above: a REPAIR_LOCAL_INPUT row, never an unknown submission.
        await assertCopyWithinLimits(loaded,[platform],copyLimits);
        if (source && prepared[platform].video.sha256 !== source.sha256)
          fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','同一任务各平台应发布同一条视频',409);
      } catch(error) {
        results[platform]=taskResultAbsorbed(oldResult)?oldResult:{...operationFailure(error,{platform}),
          phase:'LOCAL_INPUT',code:error.code??'DIRECT_PUBLISH_LOCAL_INPUT_INVALID',external_effect:'NOT_ATTEMPTED',
          upload_attempted:false,submit_attempted:false,additional_human_confirmation_required:false,next_action:'REPAIR_LOCAL_INPUT',
          effective_manifest_path:loaded.relativePath,effective_manifest_sha256:loaded.digest};
        continue;
      }
      let scope = await inspect(platform);
      if(scope.blocker?.submit_attempt_count===0 && hasAuthorityCleanupFact(authority,platform,'DRAFT_ABSENT')) {
        try {
          const closed=await reconcileAbsentCompose({manifestPath:loaded.relativePath,platform,intentId:scope.blocker.intent_id},authority);
          abandoned[platform]=closed.proof;
          trace.push({action:closed.original_empty_uploader_verified?'RECONCILE_EMPTY_ORIGINAL_PAGE':'RECONCILE_ABSENT_ORIGINAL_PAGE',platform,intent_id:scope.blocker.intent_id,
            proof:closed.proof,remote_draft_absence_verified:false});
          scope=await inspect(platform);
        } catch(error) {
          // A still-open page continues in place. Neither a failed read nor a
          // missing cleanup fact is permission to open another uploader.
          if(error.code!=='DELETED_DRAFT_ORIGINAL_PAGE_PRESENT') {
            results[platform]={...operationFailure(error),code:error.code??'DIRECT_PUBLISH_OPERATION_FAILED',
              intent_id:scope.blocker.intent_id,submit_attempted:false,next_action:'REPAIR_ABSENT_PAGE_EVIDENCE',
              additional_human_confirmation_required:false};
            continue;
          }
        }
      }
      if (scope.blocker?.submit_attempt_count>0 && hasAuthorityRepost(authority,platform) &&
          await publishedRepostReceipt(scope.blocker.intent_id,platform,loaded,source.sha256) &&
          !prior&&!children[platform]&&!previousTask?.results?.[platform])
        fresh.push(platform); // publish() owns the verified deletion/repost transition.
      // One intentional republication per human message: this root has no child or result on the platform yet.
      // publish() releases the earlier page and keeps its submission recorded as attempted with an unknown outcome.
      else if (scope.blocker?.submit_attempt_count>0 && hasAuthorityRepublish(authority,platform) &&
          !prior&&!children[platform]&&!previousTask?.results?.[platform])
        fresh.push(platform);
      else if (scope.blocker) scopes[platform] = scope.blocker;
      else if (scope.status !== 'CLEAR_AT_OBSERVATION') results[platform] = {
        status:'BLOCKED', code:scope.code, submit_attempted:false, next_action:'REPAIR_TASK_STATE', additional_human_confirmation_required:false};
      else {
        const child=children[platform];
        if(!child&&!oldResult&&!prior) {
          // An earlier task's UNKNOWN upload of this same work leaves no page
          // binding when the adapter failed before recording one, so the scope
          // check above cannot see it. Unknown is never a reason to upload again.
          const unresolved=hasAuthorityRepublish(authority,platform)?null
            :await unresolvedPriorUpload(platform,loaded.manifest.package_id,source?.sha256??null,intentId);
          if(unresolved){results[platform]={status:'BLOCKED',code:'DIRECT_PUBLISH_PRIOR_ATTEMPT_UNRESOLVED',
            external_effect:'NOT_ATTEMPTED',upload_attempted:false,submit_attempted:false,prior_intent_id:unresolved.intent_id,
            next_action:'CONTINUE_OR_RECONCILE_PRIOR_TASK',additional_human_confirmation_required:false};continue;}
        }
        const lastReceipt=child?await taskReceipt(child.intent_id):prior;
        let lastResult=oldResult?.intent_id===child?.intent_id&&child?oldResult:lastReceipt?.results?.[platform]??oldResult;
        try {
          if(child?.preclaim_predecessor&&lastResult?.intent_id===child.preclaim_predecessor&&!lastReceipt) {
            const predecessor=await taskChild(intentId,platform,child.attempt-1),marker=predecessor&&await preclaimMarker(predecessor);
            if(!marker||marker.sha256!==child.preclaim_proof_sha256||predecessor.intent_id!==child.preclaim_predecessor||
                canonicalDigest(lastResult)!==marker.proof.original_result_digest)
              fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','后继子任务缺少原拒绝证明',409);
            await assertPreclaimNoExecution(predecessor);
            lastResult=null; // Crash after successor journal, before its claim.
          } else retired[platform]=await retirePreclaimIdentity(child,lastResult,previousTask,authority);
        }catch(error) {
          results[platform]={...(lastResult??oldResult),next_action:'REPAIR_PRECLAIM_EVIDENCE',recovery_error:error.code??'DIRECT_PUBLISH_PRECLAIM_UNPROVEN'};
          continue;
        }
        if(platform==='kuaishou'&&child&&(child.intent_id==='651c3b5e4717084a2f18c67c7603b601db61759923fc66667c84b6891c87e71e'||
          child.prefile_predecessor&&!lastReceipt)) {
          try {
            const predecessor=child.prefile_predecessor?await taskChild(intentId,platform,1):child;
            const proof=await recoverKuaishouPrefileFailure({hostStateRoot,composeBindings,child:predecessor,
              loaded,inputs:prepared[platform],authority,executorRevision,clock,
              successor:child.prefile_predecessor?child:null});
            if(!proof)fail('KUAISHOU_PREFILE_RECOVERY_UNPROVEN','缺少精确历史上传前证明',409);
            if(child.prefile_predecessor)lastResult=null; // Reuse unclaimed attempt 2 after a crash.
            else prefile[platform]=proof;
          } catch(error) {
            results[platform]={...lastResult,next_action:'REPAIR_PREFILE_EVIDENCE',
              recovery_error:error.code??'KUAISHOU_PREFILE_RECOVERY_UNPROVEN'};
            continue;
          }
        }
        if(platform==='douyin'&&child&&lastReceipt?.results?.douyin?.code==='DOUYIN_COMPOSE_VIDEO_BINDING_DRIFT'&&
          lastReceipt.results.douyin.upload_attempted===true&&taskZeroEffect(lastReceipt.results.douyin)&&
          child.executor_revision!==executorRevision) {
          try {
            const proof=await abandonDouyinResumeCollision(child,loaded,prepared[platform],authority,executorRevision,adapter);
            trace.push({action:'ABANDON_RESUME_COLLISION',platform,intent_id:child.intent_id,proof});
          }catch(error){
            results[platform]={...lastResult,next_action:'REPAIR_COLLISION_CLEANUP_EVIDENCE',
              recovery_error:error.code??'DOUYIN_COLLISION_CLEANUP_BINDING_INVALID'};
            continue;
          }
        }
        // The durable abandonment survives a Host restart after terminal CAS
        // but before this task could journal/start its replacement child.
        if(!abandoned[platform]&&(child?.intent_id||lastResult?.intent_id))
          abandoned[platform]=await abandonedTaskPage(child?.intent_id??lastResult.intent_id,platform,
            loaded.manifest.package_id,prepared[platform].video.sha256);
        if(retired[platform]||prefile[platform]||abandoned[platform])fresh.push(platform);
        else if(taskResultAbsorbed(lastResult))results[platform]=lastResult;
        else if(child&&!lastReceipt) {
          // A durable upload claim with no completed receipt is unknown, not
          // proof of zero effect. Re-enter only the same child if unclaimed.
          const claimed=await lstat(join(hostStateRoot,'direct-human-claims',`${child.intent_id}.json`)).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
          if(claimed)results[platform]={status:'IN_PROGRESS',code:'DIRECT_PUBLISH_TASK_IN_PROGRESS',external_effect:'UNKNOWN',
            submit_attempted:null,intent_id:child.intent_id,next_action:'OBSERVE_EXISTING_TASK'};
          else if(child.input_digest===prepared[platform].inputDigest)fresh.push(platform);
          else results[platform]={status:'BLOCKED',code:'DIRECT_PUBLISH_TASK_INPUT_CHANGED',external_effect:'NOT_ATTEMPTED',
            submit_attempted:false,next_action:'RESOLVE_UNSTARTED_CHILD'};
        } else if(lastResult && !taskZeroEffect(lastResult))results[platform]=lastResult;
        else if(lastResult&&child&&child.input_digest===prepared[platform].inputDigest&&child.executor_revision===executorRevision)
          results[platform]={...lastResult,next_action:'REPAIR_INPUT_OR_EXECUTOR'};
        else fresh.push(platform);
      }
    }
    for(const platform of fresh) {
      const previousChild=children[platform];
      const previousReceipt=previousChild?await taskReceipt(previousChild.intent_id):null;
      const attempt=previousChild?(previousReceipt||retired[platform]?previousChild.attempt+1:previousChild.attempt):1;
      const child=await taskChild(intentId,platform,attempt,{
        ...(planContext ? {plan_context:planContext} : {}),
        package_id:loaded.manifest.package_id,source_video_sha256:source.sha256,input_digest:prepared[platform].inputDigest,
        content_digest:prepared[platform].contentDigest,disclosure:prepared[platform].disclosure,executor_revision:executorRevision,
        manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,
        requested_publication_modes:publicationModesForReceipt(loaded.manifest,[platform]),
        human_message_id:authority.humanMessageId,turn:authority.turn,
        origin_human_message_id:authority.dialogueContext?.origin_human_message_id??authority.humanMessageId,
        origin_turn:authority.dialogueContext?.origin_turn??authority.turn,
        origin_text_sha256:authority.dialogueContext?.origin_text_sha256??bytesDigest(Buffer.from(authority.authorizationText,'utf8')),
        authorization_text_sha256:bytesDigest(Buffer.from(authority.authorizationText,'utf8')),
        ...(prefile[platform]?{prefile_predecessor:previousChild.intent_id,prefile_proof_sha256:prefile[platform].sha256}:{}),
        ...(retired[platform]?{preclaim_predecessor:previousChild.intent_id,preclaim_proof_sha256:retired[platform].sha256}:{}),
        ...(revision?{local_revision_sha256:revision.sha256}:{})});
      assertStoredPlan(planContext, child);
      children[platform]=child;
      if(child.input_digest!==prepared[platform].inputDigest || child.manifest_sha256!==loaded.digest){
        results[platform]={status:'BLOCKED',code:'DIRECT_PUBLISH_TASK_INPUT_CHANGED',submit_attempted:false};continue;}
      try {
        if(child.prefile_predecessor)await recoverKuaishouPrefileFailure({hostStateRoot,composeBindings,
          child:await taskChild(intentId,platform,1),loaded,inputs:prepared[platform],authority,executorRevision,
          successor:child,clock});
        const initial = await api.publish({manifestPath:input.manifestPath, platforms:[platform],
          ...(input.publicationModes === undefined ? {} : {publicationModes:{[platform]:input.publicationModes[platform]}})}, authority,
          {token:taskSubsetToken,child,rootIntentId:intentId,
            reuseUnclaimedChild:previousChild?.intent_id===child.intent_id&&!previousReceipt});
        results[platform]={...initial.results[platform],intent_id:child.intent_id,
          effective_manifest_path:initial.manifest_path,effective_manifest_sha256:initial.manifest_sha256};
        trace.push({action:prefile[platform]?'CONTINUE_PROVEN_PREFILE_FAILURE':retired[platform]?'CONTINUE_PRECLAIM_REJECTION':abandoned[platform]?'RESTART_CLEARED_ORIGINAL_PAGE':attempt===1?'INITIAL_PUBLISH':'RETRY_PROVEN_ZERO_EFFECT',
          platform,intent_id:initial.intent_id,receipt:initial.receipt,attempt,stage_effects:stageEffects(initial.results[platform])});
      } catch (error) {
        effectObservationIncomplete = true;
        const completed = await taskReceipt(child.intent_id);
        const claimed = await lstat(join(hostStateRoot,'direct-human-claims',child.intent_id+'.json'))
          .catch(error=>error.code==='ENOENT'?null:undefined);
        results[platform] = completed?.results?.[platform] ?? {
          status:'IN_PROGRESS', code:'DIRECT_PUBLISH_TASK_IN_PROGRESS', submit_attempted:claimed===null?false:null,
          external_effect:'UNKNOWN',intent_id:child.intent_id,next_action:'OBSERVE_EXISTING_TASK',
          failure_code:error.code??'DIRECT_PUBLISH_OPERATION_FAILED',additional_human_confirmation_required:false};
      }
      const scope = await inspect(platform);
      if (results[platform]?.code === 'WECHAT_EXPECTED_ACTION_MISSING') {
        // No mutation was accepted, so the original page is observed, not resumed.
        await observeTaskStatus(platform,results[platform]);
      } else if (scope.blocker?.intent_id===child.intent_id) scopes[platform] = scope.blocker;
      else if(scope.blocker) results[platform] = {...results[platform],
        next_action:'RECONCILE_PREVIOUS_WORK', prior_intent_id:scope.blocker.intent_id};
    }
    const continuationAuthority = {humanMessageId:authority.humanMessageId, turn:authority.turn,
      authorizationText:authority.authorizationText, capturedAt:authority.capturedAt ?? new Date(clock()).toISOString(),
      ...(planContext ? {planContext,assertActivePlan:authority.assertActivePlan} : {})};
    for (const [platform, scope] of Object.entries(scopes)) {
      try {
        const original = await taskReceipt(scope.intent_id);
        assertStoredPlan(planContext, original);
        if (!original && children[platform]?.intent_id === scope.intent_id) {
          await observeTaskStatus(platform,{...results[platform],intent_id:scope.intent_id,external_effect:'UNKNOWN',
            submit_attempted:scope.submit_attempt_count>0?true:results[platform]?.submit_attempted ?? null});
          continue;
        }
        if (!original || original.package_id !== loaded.manifest.package_id || original.source_video_sha256 !== source.sha256 ||
            !original.requested_platforms.includes(platform))
          fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '原页面与当前视频不一致，不能自动接管', 409);
        assertHistoricalPublicationModes(original,loaded.manifest,[platform]);
        // A consumed submit is observed once; its claim is never reopened.
        if (scope.submit_attempt_count > 0 || original.results[platform]?.submit_attempted === true) {
          await observeTaskStatus(platform,{...original.results[platform],intent_id:scope.intent_id,submit_attempted:true},original);
          continue;
        }
        const copyRequested=platform==='wechat_channels'&&loaded.workRevision?.request?.coverRevision?.platformCopy!==undefined;
        const originalLoaded=await readOriginal(()=>originalTaskManifest(original,platform,{validatePublication:platform!=='wechat_channels'}));
        let contentDigest=original.task_child?.content_digest ?? original.manifest_snapshot?.platforms?.[platform]?.content_digest;
        if(!HEX64.test(contentDigest??'')) {
          const staged=original.retained_staging_path;
          if(typeof staged!=='string'||!inside(hostStateRoot,staged)||
              await realpath(staged)!==join(await realpath(hostStateRoot),relative(hostStateRoot,staged)))
            fail('DIRECT_PUBLISH_TASK_CONTENT_UNVERIFIED','缺少原页封存内容，不能自动提交',409);
          contentDigest=(await taskInputs(originalLoaded,platform,staged)).contentDigest;
        }
        // The same sealed historical copy can acquire a shorter platform field
        // after an upgrade. Keep its existing child and uploaded media.
        const sameWechatCopy = platform==='wechat_channels' && loaded.digest===original.manifest_sha256 &&
          contentDigest!==prepared[platform].contentDigest &&
          (await taskInputs(loaded,platform,null,{validatePublication:false})).contentDigest===contentDigest;
        const copyRevision=platform==='wechat_channels'&&!sameWechatCopy&&(copyRequested||contentDigest!==prepared[platform].contentDigest)
          ?await boundCopyRevision(loaded,originalLoaded,original,platform,authority,prepared[platform]):null;
        if(!copyRevision && original.results[platform]?.code==='WECHAT_EXPECTED_ACTION_MISSING') {
          // No dialog mutation was accepted; do not invoke the mutating resume path again.
          await observeTaskStatus(platform,original.results[platform],original);
          continue;
        }
        const originalToken={token:taskSubsetToken,loaded:copyRevision?loaded:originalLoaded,copyRevision};
        const revisionChild=copyRevision?await copyRevisionChild(intentId,platform,loaded,prepared[platform],authority,copyRevision,executorRevision):null;
        if(!copyRevision&&!sameWechatCopy&&contentDigest!==prepared[platform].contentDigest)
          fail('DIRECT_PUBLISH_TASK_CONTENT_CHANGED','新清单的视频、文案、封面或账号与原页不同，未提交旧内容',409);
        const originalCorrection=await loadDisclosureCorrection(originalLoaded,platform,source.sha256);
        const originalDisclosure=originalCorrection?.to??originalLoaded.manifest.platforms?.[platform]?.aigc_disclosure??
          originalLoaded.manifest.aigc_disclosure??'PLATFORM_UI_REQUIRED';
        if(originalDisclosure!==prepared[platform].disclosure)
          fail('DIRECT_PUBLISH_TASK_DISCLOSURE_CHANGED','新旧清单的有效披露设置不同，保留原页且不忽略用户设置',409);
        const seen = new Set();
        // The adapter finishes distinct UI stages itself. One further pass is
        // allowed when that changed the dialog but failed the following read.
        for (let step = 0; step < 2; step++) {
          const resumed = await api.resumeCompose({manifestPath:copyRevision?loaded.relativePath:original.manifest_path, platform, intentId:scope.intent_id}, continuationAuthority,originalToken);
          if(copyRevision)children[platform]=await recordCopyRevisionResult(revisionChild,platform,loaded,prepared[platform],copyRevision,resumed);
          results[platform] = {...resumed.result, intent_id:scope.intent_id, receipt:resumed.receipt,
            final_publication_verified:resumed.final_publication_verified === true,
            effective_manifest_path:copyRevision?loaded.relativePath:original.manifest_path,effective_manifest_sha256:copyRevision?loaded.digest:original.manifest_sha256,
            requested_manifest_path:loaded.relativePath,requested_manifest_sha256:loaded.digest,
            disclosure_metadata_differs:originalLoaded.manifest.platforms?.[platform]?.aigc_disclosure!==loaded.manifest.platforms?.[platform]?.aigc_disclosure,
            additional_human_confirmation_required:false};
          if(resumed.result?.code==='ACTION_PAGE_BINDING_NOT_FOUND')
            results[platform].next_action='RECONCILE_MISSING_ORIGINAL_PAGE';
          trace.push({action:'RESUME_ORIGINAL_PAGE', platform, intent_id:revisionChild?.intent_id??scope.intent_id,
            ...(revisionChild?{original_page_intent_id:scope.intent_id}:{}),receipt:resumed.receipt,stage_effects:stageEffects(resumed.result)});
          if (copyRevision || resumed.submit_attempted || resumed.result?.submit_attempted) break;
          const fingerprint = `${resumed.resume_id}:${resumed.result?.code}`;
          const failureCode = String(resumed.result?.code ?? '');
          const coverPixelFailure = WECHAT_COVER_PIXELS_UNVERIFIED.slice('WECHAT_'.length);
          if (seen.has(fingerprint) || (!failureCode.endsWith(coverPixelFailure) &&
              !/(?:COVER_(?:DIALOG_NOT_CLOSED|APPLY_UNVERIFIED)|AIGC_DISCLOSURE_CONTROL_MISSING)$/.test(failureCode))) break;
          seen.add(fingerprint);
        }
      } catch (error) {
        effectObservationIncomplete = true;
        const currentScope=await inspect(platform);
        const submitAttempted=currentScope.blocker ? currentScope.blocker.submit_attempt_count>0
          : results[platform]?.submit_attempted===true ? true : null;
        results[platform] = {...(results[platform] ?? {}), ...operationFailure(error), intent_id:scope.intent_id,
          code:error.code??'DIRECT_PUBLISH_OPERATION_FAILED',
          submit_attempted:submitAttempted, next_action:submitAttempted===false
            ? error.code==='ACTION_PAGE_BINDING_NOT_FOUND'?'RECONCILE_MISSING_ORIGINAL_PAGE':'REPAIR_ORIGINAL_PAGE'
            :'OBSERVE_EXISTING_TASK', additional_human_confirmation_required:false};
        trace.push({action:'RECOVERY_REQUIRED', platform, code:error.code ?? 'UNKNOWN'});
      }
    }
    // Finish the existing consumer's readback before returning UNKNOWN.
    // One management read per selected platform per invocation; no retry loop.
    for (const platform of requested) {
      const result = results[platform];
      if (!statusReads.has(platform) && (result?.external_effect === 'UNKNOWN' ||
          result?.status === 'UNCERTAIN' || result?.next_action === 'OBSERVE_EXISTING_TASK'))
        await observeTaskStatus(platform,result);
    }
    // A narrowed execution does not shrink the durable original task. Retain
    // omitted platforms' observed results; deferral is scope, not a new claim
    // that an earlier submit/UNKNOWN did not happen. These reads use no adapter.
    const taskPlatforms=originalPlatforms;
    const deferred=taskPlatforms.filter(p=>!requested.includes(p));
    const latestTask=deferred.length?await taskReceipt(intentId,true):null;
    assertStoredPlan(planContext, latestTask);
    if(latestTask&&(latestTask.package_id!==loaded.manifest.package_id||!await taskSourceMatches(latestTask)))
      fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','待续平台的原任务来源不一致',409);
    for(const platform of deferred) {
      let retained=latestTask?.results?.[platform]??previousTask?.results?.[platform]??revision?.originalTask.results[platform]??waitingResult(platform);
      for(let attempt=1;;attempt++) {
        const child=await taskChild(intentId,platform,attempt);if(!child)break;
        assertStoredPlan(planContext, child);
        if(child.package_id!==loaded.manifest.package_id||!await taskSourceMatches(child))
          fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH','待续平台的子任务来源不一致',409);
        children[platform]=child;
      }
      const child=children[platform],receipt=child?await taskReceipt(child.intent_id):null;
      if(receipt?.results?.[platform]&&(retained?.intent_id!==child.intent_id||!taskResultAbsorbed(retained)))
        retained={...receipt.results[platform],intent_id:child.intent_id,
          effective_manifest_path:receipt.manifest_path,effective_manifest_sha256:receipt.manifest_sha256};
      if(child&&!receipt&&!taskResultAbsorbed(retained)&&
          await lstat(join(hostStateRoot,'direct-human-claims',`${child.intent_id}.json`)).catch(e=>{if(e.code==='ENOENT')return null;throw e;}))
        retained={status:'IN_PROGRESS',code:'DIRECT_PUBLISH_TASK_IN_PROGRESS',external_effect:'UNKNOWN',submit_attempted:null,
          intent_id:child.intent_id,next_action:'OBSERVE_EXISTING_TASK'};
      const observed=await taskStates?.get(intentId,platform).catch(()=>null);
      if(observed?.state==='VERIFIED'&&observed.publication==='PUBLISHED'&&receipt&&child&&
          observed.intent_id===child.intent_id&&retained.intent_id===child.intent_id&&
          observed.work?.package_id===receipt.package_id&&observed.work?.video_sha256===receipt.source_video_sha256&&
          retained.effective_manifest_sha256===receipt.manifest_sha256) {
        retained={...retained,status:'PUBLISHED_VERIFIED',management_status:'PUBLISHED',external_effect:'PLATFORM_ACCEPTED',
          final_publication_verified:true,readback_status:'PUBLISHED_VERIFIED',next_action:null};
        delete retained.status_receipt; // The old attempt's read is not this persisted publication observation.
        delete retained.code;delete retained.message;
      }
      results[platform]=retained;
    }
    const submitted = taskPlatforms.filter(p => /^(?:SUBMITTED|PUBLISHED)(?:_|$)/.test(results[p]?.status ?? ''));
    // Results describe the latest platform stage. Keep this invocation's earlier
    // upload when a later resume reports upload_attempted=false; no retry policy
    // consumes this reporting-only summary. Unknown observations never become 0.
    const effectStages = trace.filter(stage => stage.stage_effects);
    const invocationEffects = effectStages.length ? {
      scope:'CURRENT_INVOCATION', complete:!effectObservationIncomplete &&
        effectStages.every(stage => Object.values(stage.stage_effects).every(value => typeof value === 'boolean')),
      ...Object.fromEntries(['upload_attempted','submit_attempted'].map(key => [key,
        effectStages.some(stage => stage.stage_effects[key] === true) ? true :
        effectObservationIncomplete || effectStages.some(stage => stage.stage_effects[key] === null) ? null : false])),
    } : null;
    const taskResult = {schema_version:'baishang-publish-task-result.v1', intent_id:intentId, package_id:loaded.manifest.package_id,
      ...(planContext ? {plan_context:planContext} : {}),
      ...(revision?{local_video_revision:{sha256:revision.sha256,from_video_sha256:revision.from,to_video_sha256:revision.to}}:{}),
      source_video_sha256:source?.sha256??previousTask?.source_video_sha256??prior?.source_video_sha256??null,
      manifest_path:loaded.relativePath, manifest_sha256:loaded.digest,
      requested_publication_modes:publicationModesForReceipt(loaded.manifest,taskPlatforms),
      requested_platforms:taskPlatforms, results, execution_trace:trace,
      ...(invocationEffects?{current_invocation_effects:invocationEffects}:{}),
      ...(revision?{execution_requested_platforms:requested,deferred_platforms:deferred}:{}),
      status:submitted.length === taskPlatforms.length ? 'SUBMITTED_ALL_REQUESTED' : submitted.length ? 'PARTIAL_SUBMITTED' : 'TASK_REQUIRES_REPAIR',
      final_publication_verified:taskPlatforms.every(p => results[p]?.final_publication_verified === true),
      child_intents:Object.fromEntries(Object.entries(children).map(([platform,child])=>[platform,
        {intent_id:child.intent_id,attempt:child.attempt,input_digest:child.input_digest,executor_revision:child.executor_revision}])),
      additional_human_confirmation_requested:false, repeated_upload_performed:trace.some(item=>item.action==='RETRY_PROVEN_ZERO_EFFECT'),
      user_cleared_page_restart_performed:trace.some(item=>item.action==='RESTART_CLEARED_ORIGINAL_PAGE'),
      recovery_policy:'RESUME_ORIGINAL_PAGE_NO_REPEATED_SUBMIT'};
    const resultPath=await saveTaskResult(intentId,taskResult);
    return {...taskResult,task_result_path:resultPath};
  }

  // Host follow-ups read the original attempt, never whatever now occupies its
  // manifest path. Reuse the same sealed-input reader as task status recovery.
  async function readFollowupStatus(input) {
    const binding = exactPlainObject(input, ['rootIntentId','childIntentId','platform','manifestPath']);
    if (!binding || !HEX64.test(binding.rootIntentId ?? '') ||
        !(binding.childIntentId === null || HEX64.test(binding.childIntentId ?? '')) ||
        !Object.hasOwn(PLATFORM_ORIGINS, binding.platform) || typeof binding.manifestPath !== 'string')
      fail('PUBLISH_STATUS_READ_INPUT_INVALID', '跟进需要原任务及平台绑定', 400);
    const { rootIntentId, childIntentId, platform, manifestPath } = binding;
    const intentId = childIntentId ?? rootIntentId;
    try {
      const original = await taskReceipt(intentId);
      if (!original || original.manifest_path !== manifestPath || !original.requested_platforms?.includes(platform))
        fail('DIRECT_PUBLISH_TASK_SOURCE_UNBOUND', '原发布回执未确认，不能按当前清单猜测', 409);
      const child = original.task_child;
      if (childIntentId && (!child || child.root_id !== rootIntentId || child.intent_id !== intentId || child.platform !== platform))
        fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '原发布子任务归属不一致', 409);
      if (child) {
        if (child.root_id !== rootIntentId || !HEX64.test(child.root_id ?? '') || ![1, 2, 3].includes(child.attempt))
          fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '原发布子任务身份无效', 409);
        const stored = await taskChild(child.root_id, platform, child.attempt);
        if (!stored || canonicalDigest(stored) !== canonicalDigest(child) || child.intent_id !== intentId ||
            child.package_id !== original.package_id || child.manifest_sha256 !== original.manifest_sha256 ||
            child.source_video_sha256 !== original.source_video_sha256)
          fail('DIRECT_PUBLISH_TASK_SOURCE_MISMATCH', '原发布子任务记录不一致', 409);
      }
      const loaded = await originalTaskManifest(original, platform, { validatePublication: false });
      if(original.execution_kind==='BOUND_COPY_REVISION')await verifyCopyRevisionReceipt(original,loaded);
      if (!original.manifest_snapshot) {
        const inputs = await taskInputs(loaded, platform, null, { validatePublication: false });
        if (!child || inputs.video.sha256 !== original.source_video_sha256 ||
            inputs.contentDigest !== child.content_digest || inputs.inputDigest !== child.input_digest)
          fail('DIRECT_PUBLISH_TASK_CONTENT_UNVERIFIED', '没有封存快照且原内容绑定未确认', 409);
      }
      await operations.checkActive();
      return await api.readStatus({ manifestPath: loaded.relativePath, platform },
        { token: taskSubsetToken, loaded, statusIntentId: intentId });
    } catch (error) {
      operations.check();
      return { schema_version: PUBLISH_STATUS_READ_RECEIPT_SCHEMA, status: 'READ_UNCERTAIN',
        platform, intent_id: intentId, manifest_path: manifestPath,
        inspection: { read_completed: false, final_publication_verified: false,
          code: operationFailure(error, { platform }).code, failed_stage: 'ORIGINAL_TASK_BINDING_OR_READ' },
        upload_attempted: false, submit_attempted: false, external_writes_performed: false };
    }
  }

  // T3 owns the record, CAS and event. This port only reads the exact historical
  // attempt; it never invokes executeTask or creates a claim/result record.
  function assertConfirmedPublicationAccount(account,loaded,platform,videoSha256) {
    if(account?.schema_version!=='baishang-confirmed-publication-account.v1'||account.platform!==platform||
      account.package_id!==loaded.manifest.package_id||account.manifest_sha256!==loaded.digest||
      account.source_video_sha256!==videoSha256||account.session_id!==loaded.manifest.session_id||
      !/^[0-9a-f]{32}$/u.test(account.confirmation_intent_id??'')||!HEX64.test(account.confirmation_intent_sha256??'')||
      !['name',...(platform==='kuaishou'&&account.account?.id===null?[]:['id'])].every(k=>typeof account.account?.[k]==='string'&&account.account[k].length>0&&account.account[k].length<=300&&!CONTROL.test(account.account[k])))
      fail('PUBLICATION_READ_BINDING_INVALID','实际确认账号与作品不一致',409);
  }
  async function verifiedOriginalAccount(binding,original,loaded) {
    const account=original.confirmed_accounts[binding.platform];
    assertConfirmedPublicationAccount(account,loaded,binding.platform,binding.videoSha256);
    const root=await realpath(hostStateRoot),claimRef=original.durable_single_message_claim;
    if(claimRef?.path!==join(root,'direct-human-claims',binding.intentId+'.json')||!HEX64.test(claimRef.sha256??''))
      fail('PUBLICATION_READ_BINDING_INVALID','原发布声明无效',409);
    const bytes=await readPreclaimFile(claimRef.path),claim=bytes===null?null:JSON.parse(bytes);
    if(bytes===null||bytesDigest(Buffer.from(bytes))!==claimRef.sha256||claim.schema_version!=='baishang-direct-human-publish-claim.v1'||
      claim.intent_id!==binding.intentId||claim.manifest_path!==original.manifest_path||claim.manifest_sha256!==binding.manifestSha256||
      claim.source_video_sha256!==binding.videoSha256||!claim.requested_platforms?.includes(binding.platform))
      fail('PUBLICATION_READ_BINDING_INVALID','原发布声明与实际回执不一致',409);
    const child=original.task_child;
    if(child&&canonicalDigest(await taskChild(child.root_id,binding.platform,child.attempt))!==canonicalDigest(child))
      fail('PUBLICATION_READ_BINDING_INVALID','原发布子任务不一致',409);
    return account;
  }

  // Candidate discovery reads original signed facts only. It never restores an approval.
  async function listChannelsAccountCandidates(sessionId, memberId, humanTurns, intentAuthority) {
    const platform = 'wechat_channels', accounts = new Map();
    const directory = join(hostStateRoot, 'direct-human-receipts');
    const files = await readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files.sort()) {
      if (!/^[0-9a-f]{64}\.json$/u.test(file)) continue;
      const intentId = file.slice(0, -5);
      try {
        const receipt = await taskReceipt(intentId);
        const confirmed = receipt?.confirmed_accounts?.[platform], child = receipt?.task_child;
        if (confirmed?.session_id !== sessionId || !child || child.platform !== platform ||
            child.intent_id !== intentId || !HEX64.test(child.root_id ?? '') || ![1, 2, 3].includes(child.attempt) ||
            !receipt.requested_platforms?.includes(platform) || child.manifest_path !== receipt.manifest_path ||
            child.package_id !== receipt.package_id || child.manifest_sha256 !== receipt.manifest_sha256 ||
            child.source_video_sha256 !== receipt.source_video_sha256) continue;
        const signed = await intentAuthority.readHistoricalChannelsAccount(confirmed, child, sessionId, memberId);
        const origin = signed?.origin;
        if (!origin || !Number.isSafeInteger(origin.turn) || !humanTurns.get(origin.human_message_id)?.has(origin.turn) ||
            origin.human_message_id !== child.origin_human_message_id || origin.turn !== child.origin_turn) continue;
        const { account } = await verifiedOriginalAccount({platform, intentId, manifestSha256:child.manifest_sha256,
          videoSha256:child.source_video_sha256}, receipt, {manifest:signed, digest:signed.manifest_sha256});
        if (!accounts.has(account.id)) accounts.set(account.id, {platform, accountId: account.id, accountName: account.name,
          sourceSessionId: sessionId, sourceIntentId: confirmed.confirmation_intent_id, sourceReceiptId: intentId});
      } catch (error) {
        if (!(error instanceof SyntaxError) && !['PUBLICATION_READ_BINDING_INVALID','DIRECT_PUBLISH_TASK_RECORD_INVALID','ENOENT'].includes(error?.code)) throw error;
      }
    }
    return [...accounts.values()];
  }

  // Only a native-harvested, byte-pinned successful continuation supplies this
  // historical account fact. It grants no new upload, submit or approval.
  async function verifiedOriginalResume(binding, original, loaded) {
    const reject=()=>fail('PUBLICATION_READ_BINDING_INVALID','原续办回执与作品绑定不一致',409);
    const root=await realpath(hostStateRoot),ref=binding.resume;
    const read=async(folder,id,hash)=>{
      if(!HEX64.test(id??'')||!HEX64.test(hash??''))reject();
      const text=await readPreclaimFile(join(root,folder,id+'.json'));
      if(text===null||bytesDigest(Buffer.from(text))!==hash)reject();
      return JSON.parse(text);
    };
    const resume=await read('direct-human-resume-receipts',ref.id,ref.sha256),account=resume.confirmed_account;
    const claim=await read('direct-human-resume-claims',ref.id,resume.durable_resume_message_claim?.sha256);
    const revision=original.execution_kind==='BOUND_COPY_REVISION'?await verifyCopyRevisionReceipt(original,loaded):null;
    if(revision){
      const {new_confirmation_intent_id:oldApproval,...oldContent}=revision;
      const {new_confirmation_intent_id:newApproval,...newContent}=resume.copy_revision??{};
      if(!/^[0-9a-f]{32}$/u.test(newApproval??'')||canonicalDigest(oldContent)!==canonicalDigest(newContent)||
        (resume.original_receipt_sha256!==undefined&&resume.original_receipt_sha256!==revision.original_receipt_sha256)||
        canonicalDigest(claim.copy_revision)!==canonicalDigest(resume.copy_revision))reject();
    }
    const pageIntent=revision?.intent_id??binding.intentId;
    if(resume.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA||resume.resume_id!==ref.id||
      resume.intent_id!==pageIntent||resume.platform!==binding.platform||resume.package_id!==binding.packageId||
      resume.manifest_path!==original.manifest_path||resume.manifest_sha256!==binding.manifestSha256||
      resume.source_video_sha256!==binding.videoSha256||(!revision&&(resume.original_receipt_sha256!==binding.originalReceiptSha256||resume.copy_revision))||
      resume.upload_attempted!==false||resume.video_file_selection_attempted!==false||
      resume.automatic_external_retry_performed!==false||resume.maximum_submit_transactions!==1||
      resume.submit_attempted!==true||resume.result?.submit_attempted!==true||
      !['SUBMITTED','SUBMITTED_PROCESSING','PLATFORM_REJECTED'].includes(resume.result.status)||
      canonicalDigest(resume.task_child)!==(revision?.original_child_sha256??canonicalDigest(original.task_child))||
      (!revision&&(account?.schema_version!=='baishang-confirmed-resume-account.v1'||account.intent_id!==binding.intentId||
      account.platform!==binding.platform||account.package_id!==binding.packageId||
      account.manifest_sha256!==binding.manifestSha256||account.source_video_sha256!==binding.videoSha256||
      account.session_id!==loaded.manifest.session_id||!/^[0-9a-f]{32}$/u.test(account.confirmation_intent_id??'')||
      !HEX64.test(account.confirmation_intent_sha256??'')||
       !['name',...(binding.platform==='kuaishou'&&account.account?.id===null?[]:['id'])].every(k=>typeof account.account?.[k]==='string'&&account.account[k].length>0&&account.account[k].length<=300&&!CONTROL.test(account.account[k]))))||
      claim.schema_version!=='baishang-direct-human-compose-resume-claim.v1'||claim.resume_id!==ref.id||
      claim.intent_id!==pageIntent||claim.platform!==binding.platform||claim.manifest_path!==original.manifest_path||
      claim.manifest_sha256!==binding.manifestSha256||claim.source_video_sha256!==binding.videoSha256||(!revision&&claim.copy_revision)||
      resume.durable_resume_message_claim.path!==join(root,'direct-human-resume-claims',ref.id+'.json'))reject();
    const child=original.task_child;
    if(child&&canonicalDigest(await taskChild(child.root_id,binding.platform,child.attempt))!==canonicalDigest(child))reject();
    return resume;
  }

  // Old Host journals did not retain the resume locator. Reconcile only this
  // exact terminal page; never select the newest receipt or dispatch a resume.
  async function completedOriginalResume(input,loaded,stored) {
    if(stored.state.state!=='TERMINAL'||stored.state.submit_attempt_count!==1)return null;
    const m=loaded.manifest,platform=input.platform,root=await realpath(hostStateRoot);
    if(m.schema_version!=='baishang-video-settings-manifest.v1'||typeof m.work_id!=='string'||
      typeof m.task_id!=='string'||typeof m.session_id!=='string'||!Number.isSafeInteger(m.version))return null;
    const original=await taskReceipt(input.intentId),originalPath=join(root,'direct-human-receipts',input.intentId+'.json');
    if(!original||original.package_id!==m.package_id||original.manifest_sha256!==loaded.digest||
      original.source_video_sha256!==stored.owner.source_video_sha256)return null;
    const originalSha=await fileDigest(originalPath),snapshot=await originalTaskManifest(original,platform,{validatePublication:false});
    const inputs=await taskInputs(snapshot,platform,null,{validatePublication:false}),prepared=stored.prepared_state;
    if(!prepared||prepared.intent_id!==input.intentId||prepared.package_digest!==loaded.digest||
      prepared.video_sha256!==inputs.video.sha256||prepared.copy_sha256!==inputs.plan.copy.sha256||
      (platform==='kuaishou'?prepared.cover_sha256!==inputs.plan.covers.portrait_3_4.sha256:
        prepared.portrait_cover_sha256!==inputs.plan.covers.portrait_3_4.sha256||
        prepared.landscape_cover_sha256!==inputs.plan.covers.landscape_4_3.sha256))
      fail('PUBLICATION_READ_BINDING_INVALID','原提交页面与冻结文件不一致',409);
    const directory=join(root,'direct-human-resume-receipts'),names=await readdir(directory).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    if(names.length>10000)fail('PUBLICATION_READ_BINDING_INVALID','原续办记录无法完整核对',409);
    const matches=[];
    for(const name of names.filter(name=>/^[a-f0-9]{64}\.json$/u.test(name))) {
      operations.check();const bytes=await readPreclaimFile(join(directory,name));if(bytes===null)continue;
      const value=JSON.parse(bytes);
      if(value.intent_id!==input.intentId||value.platform!==platform||value.manifest_sha256!==loaded.digest||value.submit_attempted!==true)continue;
      const resume={id:name.slice(0,-5),sha256:bytesDigest(Buffer.from(bytes))};
      const binding={workId:m.work_id,taskId:m.task_id,rootIntentId:original.task_child?.root_id??input.intentId,
        intentId:input.intentId,platform,account:inputs.plan.account,version:m.version,packageId:m.package_id,
        manifestSha256:loaded.digest,videoSha256:inputs.video.sha256,originalReceiptSha256:originalSha,resume};
      await verifiedOriginalResume(binding,original,snapshot);matches.push({resume,value,binding});
    }
    if(matches.length>1)fail('PUBLICATION_READ_BINDING_INVALID','原操作存在多份提交证据，保留未知状态',409);
    if(!matches.length)return null;
    const selected=matches[0],latest=await composeBindings.loadByIntentPlatform({intent_id:input.intentId,platform});
    await hostManifestAccess?.assertCurrent?.();operations.check();
    if(canonicalDigest(latest)!==canonicalDigest(stored)||await fileDigest(originalPath)!==originalSha||
      await fileDigest(join(directory,selected.resume.id+'.json'))!==selected.resume.sha256)
      fail('PUBLICATION_READ_BINDING_INVALID','原续办证据读取期间变化',409);
    await verifiedOriginalResume(selected.binding,original,snapshot);operations.check();
    return selected;
  }

  async function inspectOriginalBrowser(binding, inspection, action, check) {
    const result = { ...inspection, accountMatch: 'UNKNOWN' };
    if (inspection.status !== 'READY') return result;
    const platform = 'wechat_channels';
    if (binding.platform !== platform || !HEX64.test(binding.originalReceiptSha256 ?? '')) return result;
    const original = await taskReceipt(binding.intentId, false, binding.originalReceiptSha256);
    if (!original || original.package_id !== binding.packageId || original.manifest_sha256 !== binding.manifestSha256 ||
        original.source_video_sha256 !== binding.videoSha256 || !original.requested_platforms?.includes(platform)) return result;
    const loaded = await originalTaskManifest(original, platform, {validatePublication:false});
    if (loaded.digest !== binding.manifestSha256 || loaded.manifest.task_id !== binding.taskId || loaded.manifest.version !== binding.version) return result;
    const confirmed = original.confirmed_accounts?.[platform] ? (await verifiedOriginalAccount(binding, original, loaded)).account : null;
    const wanted = confirmed?.id ?? confirmed?.name ?? (EXPLICIT_ACCOUNT(binding.account) ? binding.account : null);
    result.expectedAccount = wanted;
    if (wanted) {
      const observed = (confirmed?.id ? [inspection.accountId] : [inspection.accountId,inspection.accountName]).filter(Boolean);
      result.accountMatch = observed.includes(wanted) ? 'MATCH' : observed.length ? 'MISMATCH' : 'UNKNOWN';
    } else result.accountMatch = 'UNBOUND';
    check();
    if (result.accountMatch !== 'MATCH') return result;
    const unsubmitted = isDefinitelyUnsubmittedForCleanup(original.results?.[platform]);
    const owner = {intent_id:binding.intentId, platform};
    const stored = unsubmitted ? await composeBindings.loadByIntentPlatform(owner).catch(async error => {
      if (error.code === 'COMPOSE_PAGE_BINDING_NOT_FOUND' || error.code === 'ENOENT') return null;
      if (error.code === 'COMPOSE_PAGE_BINDING_ROOT_UNSAFE' && !(await lstat(join(hostStateRoot,'compose-page-bindings')).then(()=>true,()=>false))) return null;
      throw error;
    }) : null;
    if (!unsubmitted || (stored && stored.state.submit_attempt_count !== 0)) {
      result.draft = 'MANAGEMENT';
      if (action === 'checkManagement') {
        const record = await readOriginalPublicationStatus(binding);
        result.publicationStatus = record.status;
      }
    } else if (stored && ['OWNED','FILE_BOUND','PREPARED'].includes(stored.state.state) &&
        stored.owner.package_id === binding.packageId && stored.owner.source_video_sha256 === binding.videoSha256 &&
        stored.owner.origin === PLATFORM_ORIGINS[platform] && stored.owner.upload_idempotency_key === binding.intentId + ':' + platform + ':upload') {
      result.draft = 'BOUND';
      if (action === 'openDraft') {
        const checkDraft = async () => {
          check();
          const current = await composeBindings.loadByIntentPlatform(owner);
          if (current.state.revision !== stored.state.revision || current.state.submit_attempt_count !== 0)
            fail('COMPOSE_PAGE_BINDING_DRIFT','原稿状态已变化，请重新检查',409);
          check();
        };
        const video = await resolveManifestAsset(loaded, platform, 'video');
        check();
        const adapter = await adapterOrGetter();
        const state = await adapter.openOriginalWechatDraft({ target_id:stored.owner.target_id, origin:stored.owner.origin, path:stored.owner.path },
          { sha256:binding.videoSha256, byteSize:video.size }, checkDraft);
        result.draft = state;
        const draftId = stored.prepared_state?.bound_self_draft_identity;
        if (state === 'PAGE_LOST' && typeof draftId === 'string' && wanted) {
          const ref = await resolveManifestAsset(loaded, platform, 'copy');
          const bytes = await readFile(ref.path);
          if (bytesDigest(bytes)!==ref.sha256) fail('DIRECT_PUBLISH_ASSET_HASH_MISMATCH','原稿文案已发生变化',409);
          const { workMatch } = normalizeDirectCopy(platform,copyAssetText(ref,bytes),{validatePublication:false});
          check();
          const observed = await adapter.readCreator({ platform,origin:PLATFORM_ORIGINS[platform],account:wanted,
            identityCheckMode:CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED,candidate:{assetSha256:binding.videoSha256,workMatch},
            locateWorkDraft:{id:draftId,check:checkDraft} });
          if (observed.evidence?.original_draft_located) result.draft='MANAGEMENT_DRAFT';
        }
      }
    } else result.draft = 'LOCAL';
    check();
    return result;
  }

  async function readOriginalPublicationStatus(input, observedAccount = null) {
    const manualObservation = Boolean(observedAccount);
    const binding = exactPlainObject(input, ['workId','taskId','rootIntentId','intentId','platform','account',
      'version','packageId','manifestSha256','videoSha256','originalReceiptSha256',...(Object.hasOwn(input??{},'resume')?['resume']:[])]);
    if (!binding || !['workId','taskId','account','packageId'].every(k => typeof binding[k] === 'string' &&
        binding[k].length > 0 && binding[k].length <= 300 && !CONTROL.test(binding[k])) ||
        !['rootIntentId','intentId','manifestSha256','videoSha256'].every(k => HEX64.test(binding[k])) ||
        !(binding.originalReceiptSha256 === null || HEX64.test(binding.originalReceiptSha256)) ||
        (binding.resume!==undefined && (!exactPlainObject(binding.resume,['id','sha256']) || !HEX64.test(binding.resume.id??'') || !HEX64.test(binding.resume.sha256??''))) ||
        !getPlatformRegistration(binding.platform) || !Number.isSafeInteger(binding.version) || binding.version < 1)
      fail('PUBLICATION_READ_BINDING_INVALID', '查询需要完整的原任务冻结绑定', 400);
    const platform = binding.platform;
    const result = {schema_version:'baishang-original-publication-read.v1', binding, status:'UNKNOWN',
      reason_code:'ORIGINAL_TASK_BINDING_UNVERIFIED', binding_verified:false, read_attempts:0,
      upload_attempted:false, resume_attempted:false, submit_attempted:false,
      external_writes_performed:false, publication_or_retry_permission:false,
      final_publication_verified:false, observed_at:new Date(clock()).toISOString(), evidence:null};
    if (binding.originalReceiptSha256 === null) {
      result.reason_code = 'ORIGINAL_RECEIPT_UNAVAILABLE';
      return result;
    }
    let original, loaded, video, copy, workMatch, rowIdentity, receiptPath, revisionProof, resumed, expectedAccount, initialAccount, submittedAt, originalVisible;
    try {
      operations.check();
      receiptPath = join(await realpath(hostStateRoot),'direct-human-receipts',binding.intentId+'.json');
      original = await taskReceipt(binding.intentId, false, binding.originalReceiptSha256);
      if (!original || await fileDigest(receiptPath) !== binding.originalReceiptSha256 ||
          original.package_id !== binding.packageId || original.manifest_sha256 !== binding.manifestSha256 ||
          original.source_video_sha256 !== binding.videoSha256 || !original.requested_platforms?.includes(platform))
        return result;
      const child = original.task_child;
      if (child ? child.root_id !== binding.rootIntentId || child.intent_id !== binding.intentId ||
          child.platform !== platform || child.package_id !== binding.packageId ||
          child.manifest_sha256 !== binding.manifestSha256 || child.source_video_sha256 !== binding.videoSha256
        : binding.rootIntentId !== binding.intentId) return result;
      loaded = await originalTaskManifest(original, platform, { validatePublication: false });
      if (loaded.digest !== binding.manifestSha256 || loaded.manifest.package_id !== binding.packageId ||
          loaded.manifest.task_id !== binding.taskId || loaded.manifest.version !== binding.version ||
          (loaded.manifest.platforms?.[platform]&&!Object.hasOwn(loaded.manifest.platforms[platform],'account')
            ?'current_session':loaded.manifest.platforms?.[platform]?.account) !== binding.account) return result;
      video = await resolveManifestAsset(loaded, platform, 'video');
      copy = await resolveManifestAsset(loaded, platform, 'copy');
      if (video.sha256 !== binding.videoSha256 || video.declaredSha256 !== binding.videoSha256 ||
          !HEX64.test(copy.declaredSha256 ?? '') || copy.sha256 !== copy.declaredSha256) return result;
      const copyBytes = await readFile(copy.path);
      if (bytesDigest(copyBytes) !== copy.sha256) return result;
      workMatch = normalizeDirectCopy(platform, copyAssetText(copy,copyBytes), { validatePublication: false }).workMatch;
      // A manifest's account label cannot prove which logged-in account sent it.
      if(original.execution_kind==='BOUND_COPY_REVISION')revisionProof=await verifyCopyRevisionReceipt(original,loaded);
      if(binding.resume)resumed=await verifiedOriginalResume(binding,original,loaded);
      if(!resumed&&original.confirmed_accounts?.[platform])initialAccount=await verifiedOriginalAccount(binding,original,loaded);
      expectedAccount=observedAccount?.id??observedAccount?.name??revisionProof?.account.account.id??resumed?.confirmed_account?.account.id??initialAccount?.account.id??initialAccount?.account.name??binding.account;
      if(!observedAccount&&!revisionProof&&!resumed&&!initialAccount){
      const policy = await loadDirectIdentityPolicyForResume(hostStateRoot, {intentId:binding.intentId,
        packageId:binding.packageId,manifestSha256:binding.manifestSha256,platform,expectedAccount:binding.account});
      if (policy.legacy || policy.mode !== CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE ||
          original.identity_policy?.sha256 !== identityPolicyDigest(policy.policy)) {
        result.reason_code = 'ORIGINAL_ACCOUNT_UNVERIFIED';
        return result;
      }
      await ensureExplicitIdentityOnce(hostStateRoot, policy.policy, platform, null, {resume:true});
      }
      const submitted = resumed?.result??original.results?.[platform];
      const sealedVisible = submitted?.management_visible_evidence;
      originalVisible = validateVisibleManagementEvidence(sealedVisible, {platform,workMatchText:workMatch.text,
        source:'POST_SUBMIT',now:Date.parse(sealedVisible?.observed_at)});
      submittedAt = Date.parse(originalVisible?.submission_correlation.submitted_at ?? submitted?.submitted_at ??
        resumed?.finished_at ?? original.finished_at ?? original.checked_at ?? original.created_at ?? '');
      rowIdentity = safeManagementRowIdentity(submitted?.management_row_identity);
      const row = safeManagementRow(submitted?.management_row);
      const publishedAtText = safePublishedAtText(row?.publishedAtText);
      const legacyRowBound = submitted?.submit_attempted === true && rowIdentity && row && row.thumbnailPresent === true && publishedAtText &&
        managementIdentityMatchesRow(rowIdentity,row) && boundedManagementRowStatus(row,{onlySelf:platform==='douyin'&&original.requested_publication_modes?.[platform]?.visibility==='ONLY_SELF'}) === submitted.management_status &&
        safeStructuredManagementEvidence(submitted.management_evidence, {platform,rowIdentity,row,
          managementStatus:submitted.management_status,publishedAtText});
      if (!manualObservation && (submitted?.submit_attempted !== true || !legacyRowBound && !originalVisible && platform !== 'wechat_channels')) {
        result.reason_code = 'ORIGINAL_ROW_UNBOUND';
        return result;
      }
      result.binding_verified = true;
    } catch {
      return result;
    }
    try {
      await operations.checkActive();
      const adapter = await adapterOrGetter();
      const method = platform === 'douyin' ? 'inspectUncertainUpload' : 'readCreator';
      if (!adapter?.platforms?.includes(platform) || typeof adapter[method] !== 'function') {
        if(platform==='wechat_channels'&&!rowIdentity){result.status='NOT_READ';result.reason_code='NOT_READ';return result;}
        result.reason_code = 'MANAGEMENT_READ_UNAVAILABLE';
        return result;
      }
      result.read_attempts = 1;
      if (!manualObservation && platform === 'wechat_channels' && Number.isFinite(submittedAt)) {
        const titlePrefix = [...workMatch.text].slice(0,12).join('');
        workMatch = {...workMatch,text:rowIdentity?workMatch.text:titlePrefix,titlePrefix,submittedAt,observedAt:clock()};
      }
      const raw = await adapter[method]({platform,origin:PLATFORM_ORIGINS[platform],account:expectedAccount,
        intentId:binding.intentId,identityCheckMode:CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED,
        candidate:{assetSha256:binding.videoSha256,workMatch,
          ...(platform==='wechat_channels'?{...(!manualObservation ? {submittedAt}:{}),statusRead:true}:{})},
        ...(platform === 'douyin' ? {inspectAccountManagement:true} : {diagnosticRead:true})});
      operations.check();
      // Re-read the pinned attempt and source after the awaited observation.
      if ((initialAccount && canonicalDigest(await verifiedOriginalAccount(binding,original,loaded))!==canonicalDigest(initialAccount)) ||
          (resumed && canonicalDigest(await verifiedOriginalResume(binding,original,loaded))!==canonicalDigest(resumed)) ||
          await fileDigest(receiptPath) !== binding.originalReceiptSha256 ||
          (await originalTaskManifest(original,platform, { validatePublication: false })).digest !== binding.manifestSha256 ||
          (await resolveManifestAsset(loaded,platform,'video')).sha256 !== binding.videoSha256 ||
          await fileDigest(copy.path) !== copy.sha256) {
        result.reason_code = 'ORIGINAL_TASK_BINDING_CHANGED';
        result.binding_verified = false;
        return result;
      }
      const e = raw?.evidence;
      const accountVerified = platform === 'douyin'
        ? e?.inspection_scope === 'ACCOUNT_MANAGEMENT_ONLY' && e.complete === true &&
          e.identity_check_mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED &&
          e.account_verified === true && e.session_verified === true && e.operator_verified === true
        : raw?.accountVerified === true && raw.sessionVerified === true && raw.operatorVerified === true;
      const managementFallback = !manualObservation && platform === 'wechat_channels' && !rowIdentity;
      if (raw?.origin !== PLATFORM_ORIGINS[platform] || raw.account !== expectedAccount || !accountVerified) {
        if(managementFallback){
          result.status=raw?.sessionVerified===false?'LOGIN_REQUIRED':'ACCOUNT_MISMATCH';
          result.reason_code=result.status;
          result.evidence={account:raw?.account??null,expected_account:expectedAccount,page_url:'https://channels.weixin.qq.com/platform/post/list'};
          return result;
        }
        result.reason_code = 'CURRENT_ACCOUNT_UNVERIFIED';
        // Diagnostic evidence uses the existing App observation channel; it grants no readback or retry success.
        const boolean = value => typeof value === 'boolean' ? value : null;
        const matches = (value, expected) => typeof value === 'string' ? value === expected : null;
        const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000 ? value : null;
        const checks = {origin_matches:matches(raw?.origin,PLATFORM_ORIGINS[platform]),account_matches:matches(raw?.account,expectedAccount),
          ...(platform === 'douyin' ? {
            inspection_scope_matches:matches(e?.inspection_scope,'ACCOUNT_MANAGEMENT_ONLY'),complete:boolean(e?.complete),
            identity_check_mode_matches:matches(e?.identity_check_mode,CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED),
            account_verified:boolean(e?.account_verified),session_verified:boolean(e?.session_verified),operator_verified:boolean(e?.operator_verified)
          } : {account_verified:boolean(raw?.accountVerified),session_verified:boolean(raw?.sessionVerified),operator_verified:boolean(raw?.operatorVerified)})};
        const safe = safeStatusInspection(raw,hostStateRoot).evidence;
        const list = plainOwnDataSnapshot(e?.list_read);
        result.evidence = {diagnostic_only:true,publication_or_retry_permission:false,read_diagnostics:{
          first_unverified:Object.keys(checks).find(key=>checks[key]!==true)??null,checks,
          management_matching_rows:count(e?.management_matching_rows),
          screenshot_count:Array.isArray(e?.screenshot_digests)?(safe.screenshot_digests??[]).length:null,
          inspection_failures:Array.isArray(e?.inspection_failures)?safe.inspection_failures??[]:null,
          list_read:list?.schema_version==='huizuo-list-read.v1'?{
            complete:boolean(list.complete),method:['SEARCH','FULL_LIST'].includes(list.method)?list.method:null,
            range:list.range==='ALL'?'ALL':null,items_seen:count(list.items_seen),matches:count(list.matches),
            reason:['READ_FAILED','ACCOUNT_UNVERIFIED','PAGE_CHANGED','TIMEOUT','LOGIN_PROMPT','BLOCKED_UI','FILTER_NOT_APPLIED',
              'PAGE_ERROR','AMBIGUOUS_PAGE','ROWS_TRUNCATED','LIST_NOT_EXHAUSTED','SCOPE_UNVERIFIED','NO_STABLE_PROOF'].includes(list.reason)?list.reason:null
          }:null
        }};
        return result;
      }
      const visible = validateVisibleManagementEvidence(platform === 'douyin' ? raw.visibleManagementEvidence : e?.management_visible_evidence,
        {platform,workMatchText:workMatch.text,source:'STATUS_READ',now:clock()});
      if (manualObservation) {
        // A manually completed work has no Host submit timestamp. Use the original operation's
        // creation time as the lower bound and require a single stable row in a complete current list.
        const id = safeManagementRowIdentity(e?.management_row_identity);
        const list = plainOwnDataSnapshot(e?.list_read);
        if (!visible || !id || list?.schema_version !== 'huizuo-list-read.v1' || list.complete !== true || list.matches !== 1 ||
            !['PUBLISHED','UNDER_REVIEW'].includes(visible.management_status) ||
            !managementTimeMatchesSubmission(visible.published_at_text, Date.parse(original.started_at ?? original.created_at), Date.parse(visible.observed_at))) {
          if (list?.schema_version === 'huizuo-list-read.v1' && list.complete === true && list.matches === 0 &&
              !visible && (platform === 'douyin' ? e?.management_matching_rows === 0 : raw.duplicateFound === false))
            result.evidence = {complete_list_without_match:true, account_verified:true};
          result.reason_code = 'MANAGEMENT_ROW_UNVERIFIED';
          return result;
        }
        result.evidence = {management_row_identity:id, management_visible_evidence:visible, account_verified:true};
      } else if(managementFallback){
        const samples=Array.isArray(e?.management_match_samples)?e.management_match_samples.map(plainOwnDataSnapshot).filter(Boolean):[],listRead=plainOwnDataSnapshot(e?.list_read);
        const evidence={page_url:'https://channels.weixin.qq.com/platform/post/list',observed_at:new Date(clock()).toISOString(),
          list_read:listRead,rows:samples,screenshot:plainOwnDataSnapshot(e?.management_screenshot_evidence)??null};
        if(samples.length>1){
          result.status='AMBIGUOUS';result.reason_code='AMBIGUOUS';result.evidence={management_list:evidence};return result;
        }
        if(!visible){
          result.status=listRead?.complete===true&&listRead.matches===0?'NOT_FOUND_IN_WINDOW':'PARTIAL_SCAN';
          result.reason_code=result.status;
          if(result.status==='NOT_FOUND_IN_WINDOW')result.next_review_at=new Date(clock()+600000).toISOString();
          result.evidence={management_list:evidence};return result;
        }
        result.evidence={management_list:{...evidence,row:visible},account_verified:true};
      } else {
        if (!visible || (rowIdentity ? e?.management_row_identity !== rowIdentity :
            !managementTimeMatchesSubmission(visible.published_at_text, submittedAt, Date.parse(visible.observed_at), Date.parse(originalVisible?.observed_at)))) {
          result.reason_code = 'ORIGINAL_ROW_NOT_VERIFIED';
          return result;
        }
        result.evidence={management_row_identity:rowIdentity,management_visible_evidence:visible,account_verified:true};
      }
      Object.assign(result.evidence,{source_video_binding:manualObservation?'ORIGINAL_PUBLISH_INTENT':resumed?'ORIGINAL_RESUME_RECEIPT':'ORIGINAL_SUBMISSION_RECEIPT',
        ...(resumed?{resume_receipt_sha256:binding.resume.sha256}:{}),original_receipt_sha256:binding.originalReceiptSha256});
      if (restrictedPublicationMode(platform,loaded.manifest.platforms[platform])) {
        result.reason_code = 'PUBLICATION_MODE_UNVERIFIED';
        return result;
      }
      result.status = visibleEvidenceStatus(visible);
      result.final_publication_verified = result.status === 'PUBLISHED_VERIFIED';
      result.reason_code = null;
      result.observed_at = visible.observed_at;
      return result;
    } catch {
      result.reason_code = 'MANAGEMENT_READ_UNCERTAIN';
      return result;
    }
  }

  async function observeOriginalOperation(input, context) {
    const {manifestPath, platform, intentId} = input;
    const {sessionId, verifyAccount, assertCurrent, humanMessageId} = context;
    const unavailable = reason_code => ({status:'UNKNOWN', reason_code, read_attempts:0, external_writes_performed:false});
    if (!HEX64.test(intentId ?? '') || !PLATFORMS.includes(platform) || !taskStates) return unavailable('ORIGINAL_TASK_BINDING_UNVERIFIED');
    const loaded = await loadManifest(workspaceRoot, manifestPath);
    const m = loaded.manifest;
    const original = await taskReceipt(intentId);
    const child = original?.task_child;
    if (!child || child.platform !== platform || child.intent_id !== intentId || !HEX64.test(child.root_id ?? '') ||
        m.session_id !== sessionId || original.manifest_sha256 !== loaded.digest || m.package_id !== original.package_id ||
        canonicalDigest(await taskChild(child.root_id,platform,child.attempt)) !== canonicalDigest(child)) return unavailable('ORIGINAL_ACCOUNT_UNVERIFIED');
    const binding = {workId:m.work_id, taskId:m.task_id, rootIntentId:child.root_id, intentId, platform,
      version:m.version, account:m.platforms?.[platform]?.account ?? 'current_session', packageId:m.package_id,
      manifestSha256:loaded.digest, videoSha256:original.source_video_sha256,
      originalReceiptSha256:await fileDigest(join(await realpath(hostStateRoot),'direct-human-receipts',intentId+'.json'))};
    const record = await taskStates.get(child.root_id, platform);
    if (!record || record.intent_id !== intentId) return unavailable('ORIGINAL_TASK_BINDING_UNVERIFIED');
    const approvalId = record.authorization?.intent_id;
    const account = await verifyAccount(approvalId, child);
    if (!account) return unavailable('ORIGINAL_ACCOUNT_UNVERIFIED');
    if (original.confirmed_accounts?.[platform]) {
      const confirmed = await verifiedOriginalAccount(binding, original, loaded);
      if (confirmed.confirmation_intent_id !== approvalId || confirmed.confirmation_intent_sha256 !== account.intent_sha256 ||
          confirmed.account.id !== account.id || confirmed.account.name !== account.name) return unavailable('ORIGINAL_ACCOUNT_UNVERIFIED');
    }
    assertCurrent();
    if (context.localRecordOnly) {
      if (!original.confirmed_accounts?.[platform] || !m.work_id || !Number.isSafeInteger(m.version) ||
          original.manifest_path !== loaded.relativePath || child.manifest_path !== loaded.relativePath)
        return unavailable('ORIGINAL_ACCOUNT_UNVERIFIED');
      await loaded.assertCurrent?.();
      assertCurrent();
      return {status:'ORIGINAL_TASK_RECORD', record, read_attempts:0, external_writes_performed:false};
    }
    if (humanMessageId && record.manual_completion) return {status:'MANUAL_COMPLETION_RECORDED', record, read_attempts:0};
    // If Host never submitted, only a real user report and a fresh management observation can
    // establish a manual completion. An ordinary UNKNOWN check never changes the operation.
    if (humanMessageId && ['SUBMITTED','VERIFIED'].includes(record.state)) return {status:'ALREADY_SUBMITTED', record, read_attempts:0};
    const observed = await readOriginalPublicationStatus(binding, account);
    await loaded.assertCurrent?.();
    assertCurrent();
    if (canonicalDigest(await verifyAccount(approvalId, child)) !== canonicalDigest(account)) return unavailable('ORIGINAL_ACCOUNT_CHANGED');
    if (!humanMessageId) {
      if (observed.evidence?.complete_list_without_match && record.state === 'UNKNOWN_AFTER_SUBMIT' &&
          record.history?.length === 1 && record.history[0].reason === 'BOOTSTRAPPED_FROM_EXECUTOR_RECORDS' &&
          original.results?.[platform]?.submit_attempted === false) {
        // The legacy bootstrap conservatively reserved a submit even if the page was unreadable.
        // A complete empty list alone cannot release it. The original intent's sealed live-page
        // state is monotonic and its submit counter was advanced before every dispatch.
        const key = {intent_id:intentId,platform};
        const page = await composeBindings.loadByIntentPlatform(key).catch(() => null);
        const stage = {OWNED:'FILE_SELECTED',FILE_BOUND:'UPLOADED',PREPARED:'FORM_FILLED'}[page?.state?.state];
        if (stage && page.state.submit_attempt_count === 0 && page.owner.intent_id === intentId &&
            page.owner.origin === PLATFORM_ORIGINS[platform] && page.owner.package_id === binding.packageId &&
            page.owner.source_video_sha256 === binding.videoSha256 && page.owner.upload_idempotency_key === `${intentId}:${platform}:upload`) {
          const claimPath = join(await realpath(hostStateRoot),'direct-human-claims',intentId+'.json');
          const claimBytes = await readPreclaimFile(claimPath);
          const claim = claimBytes && JSON.parse(claimBytes);
          if (claim?.intent_id === intentId && claim.task_root_id === child.root_id &&
              claim.manifest_sha256 === binding.manifestSha256 && claim.source_video_sha256 === binding.videoSha256 &&
              original.durable_single_message_claim?.sha256 === bytesDigest(Buffer.from(claimBytes)) &&
              canonicalDigest(await composeBindings.loadByIntentPlatform(key)) === canonicalDigest(page)) {
            const recovered = await taskStates.reconcileBootstrap(child.root_id,platform,record.revision,{
              intent_id:intentId, recovered_stage:stage, page_revision:page.state.revision, page_sha256:canonicalDigest(page),
              original_receipt_sha256:binding.originalReceiptSha256, observed_at:observed.observed_at,
            },assertCurrent);
            if (recovered) return {...observed,status:'ORIGINAL_NOT_SUBMITTED',reason_code:null,recovered_stage:stage};
          }
        }
      }
      // A matching title on the same account is a management observation; it does not
      // establish which pending submit caused the row or authorize another submission.
      return {...observed, status:'UNKNOWN', reason_code:observed.reason_code ?? 'ORIGINAL_SUBMISSION_UNCONFIRMED',
        final_publication_verified:false, publication_or_retry_permission:false};
    }
    if (!observed.evidence?.account_verified || !['PUBLISHED_VERIFIED','SUBMITTED_UNDER_REVIEW'].includes(observed.status))
      return {...observed, status:'MANUAL_COMPLETION_UNVERIFIED'};
    const stored = await taskStates.registerManualCompletion(child.root_id, platform, record.revision, {
      intent_id:intentId, human_message_id:humanMessageId, confirmation_intent_id:approvalId,
      original_receipt_sha256:binding.originalReceiptSha256, account_id:account.id, account_name:account.name,
      row_identity:observed.evidence.management_row_identity, evidence:observed.evidence.management_visible_evidence,
      observed_at:observed.observed_at, publication:observed.status==='PUBLISHED_VERIFIED'?'PUBLISHED':'UNDER_REVIEW',
    }, assertCurrent);
    if (!stored) return {...observed,status:'MANUAL_COMPLETION_UNVERIFIED',reason_code:'MANUAL_COMPLETION_ATTEMPT_AMBIGUOUS',
      final_publication_verified:false};
    return {status:'MANUAL_COMPLETION_RECORDED', record:stored, read_attempts:observed.read_attempts};
  }

  // PB-01: in production (requireVerifiedIntent) every write entry needs an
  // authority marked by the confirm-card gate in tools.js.
  function assertVerified(authority, platforms = undefined) {
    const approval = verifiedApprovalOf(authority);
    if (requireVerifiedIntent && !approval)
      fail('PUBLISH_INTENT_REQUIRED', '发布需要用户在确认卡上点击“发布”或已审批计划', 409);
    // P-1 (round 4), second line of defence: the executor itself runs only platforms
    // the click covered. The tool layer refuses first; this catches any other caller.
    // In production an approval without its platforms fails closed.
    if (approval && requireVerifiedIntent && platforms !== undefined && !Array.isArray(approval.platforms))
      fail('PUBLISH_INTENT_PLATFORM_SCOPE', '确认记录缺少用户确认的平台；未执行', 409);
    if (approval && Array.isArray(approval.platforms) && platforms !== undefined &&
        (!Array.isArray(platforms) || !platforms.length || platforms.some(p => !approval.platforms.includes(p))))
      fail('PUBLISH_INTENT_PLATFORM_SCOPE', '请求的平台超出用户在确认卡上确认的平台；未执行', 409);
  }

  const api = Object.freeze({
    contract: DIRECT_HUMAN_PUBLISH_CONTRACT,
    // PB-01/PB-06: facts for the confirm card. Copy limits are checked first,
    // before any adapter is touched; nothing is uploaded or submitted here.
    // The session message that started an existing task (for a continuation card).
    // PB-07 (round 2): after a run that ended in an error, which platforms of this
    // task may have been submitted. Read-only: it lists the task's child journals and
    // reports a platform only when its page binding durably claimed a submit
    // (submit_attempt_count > 0, written before the click) and its receipt does not
    // already prove publication. It never opens a page or writes anything.
    async possibleSubmissions(rootIntentId) {
      if (!HEX64.test(rootIntentId ?? '')) return [];
      let root;
      try { root = await realpath(hostStateRoot); } catch { return []; }
      let names = [];
      try { names = (await readdir(join(root, 'publish-task-children', rootIntentId))).filter(n => /^[a-z_]+-\d+\.json$/u.test(n)); }
      catch { names = []; }
      const latest = new Map();
      for (const name of names) {
        const [, platform, attempt] = name.match(/^([a-z_]+)-(\d+)\.json$/u);
        if (!Object.hasOwn(PLATFORM_ORIGINS, platform)) continue;
        if (!latest.has(platform) || latest.get(platform) < Number(attempt)) latest.set(platform, Number(attempt));
      }
      const candidates = latest.size ? [...latest].map(([platform, attempt]) => ({ platform, attempt })) :
        Object.keys(PLATFORM_ORIGINS).map(platform => ({ platform, attempt: null }));
      const found = [];
      for (const { platform, attempt } of candidates) {
        const child = attempt === null ? null : await taskChild(rootIntentId, platform, attempt).catch(() => null);
        const intentId = child?.intent_id ?? (attempt === null ? rootIntentId : null);
        if (!intentId) continue;
        let stored = null;
        try { stored = await composeBindings.loadByIntentPlatform({ intent_id: intentId, platform }); } catch { stored = null; }
        if (!(Number.isSafeInteger(stored?.state?.submit_attempt_count) && stored.state.submit_attempt_count > 0)) continue;
        const receipt = await taskReceipt(intentId).catch(() => null);
        const row = receipt?.results?.[platform] ?? null;
        if (row?.final_publication_verified === true || receipt?.final_publication_verified === true) continue;
        found.push({ platform, child_intent_id: intentId === rootIntentId ? null : intentId, submit_claimed: true });
      }
      return found;
    },
    async taskOrigin(intentId) {
      if (!HEX64.test(intentId ?? '')) return null;
      let root;
      try { root = await realpath(hostStateRoot); } catch { return null; }
      const origin = record => typeof record?.human_message_id === 'string' && Number.isSafeInteger(record.turn)
        ? { human_message_id: record.human_message_id, turn: record.turn } : null;
      // A per-platform child id has a claim; a task root id has child journals.
      try { return origin(JSON.parse(await readFile(join(root, 'direct-human-claims', `${intentId}.json`), 'utf8'))); } catch { /* try root */ }
      const audit = await taskReceipt(intentId);
      if (audit?.execution_kind === 'BOUND_COPY_REVISION') return origin(audit.task_child);
      try {
        const dir = join(root, 'publish-task-children', intentId);
        for (const name of (await readdir(dir)).filter(n => /^[a-z_]+-\d+\.json$/u.test(n)).sort()) {
          const found = origin(JSON.parse(await readFile(join(dir, name), 'utf8')));
          if (found) return found;
        }
      } catch { /* unknown task */ }
      return null;
    },
    // Round 5 (A2): the platforms a task's own records name (its claim, or its
    // per-platform child journals), or null when this Host has no record of it.
    async taskPlatforms(intentId) {
      if (!HEX64.test(intentId ?? '')) return null;
      let root;
      try { root = await realpath(hostStateRoot); } catch { return null; }
      const valid = list => [...new Set(list.filter(p => typeof p === 'string' && getPlatformRegistration(p)))].sort();
      try {
        const claim = JSON.parse(await readFile(join(root, 'direct-human-claims', `${intentId}.json`), 'utf8'));
        if (Array.isArray(claim?.requested_platforms) && claim.requested_platforms.length) return valid(claim.requested_platforms);
      } catch { /* try root */ }
      // A copy revision continues the existing upload and therefore has a receipt, not an upload claim.
      const audit = await taskReceipt(intentId);
      if (audit?.execution_kind === 'BOUND_COPY_REVISION') return valid(audit.requested_platforms ?? []);
      const original=await taskReceipt(intentId,true);
      if(Array.isArray(original?.requested_platforms)&&original.requested_platforms.length)return valid(original.requested_platforms);
      try {
        const names = (await readdir(join(root, 'publish-task-children', intentId))).filter(n => /^[a-z_]+-\d+\.json$/u.test(n));
        const found = valid(names.map(n => n.replace(/-\d+\.json$/u, '')));
        if (found.length) return found;
      } catch { /* unknown task */ }
      return null;
    },
    async readManifestBinding(manifestPath, platforms = null, { workIdentityOnly = false } = {}) {
      const loaded = await loadManifest(workspaceRoot, manifestPath);
      const binding = { manifest_path: loaded.relativePath, manifest_sha256: loaded.digest, package_id: loaded.manifest.package_id,
        // Routing only: runTask still verifies the complete original/new work proof.
        ...(loaded.hostBound && loaded.workRevision?.request?.coverRevision?.platformCopy !== undefined ? {copyRevision:true} : {}) };
      // 'manifest': the platforms the manifest itself lists (for a call without a platform list).
      if (platforms === 'manifest') return { ...binding, platforms: manifestPlatforms(loaded.manifest, PLATFORMS) };
      if (!Array.isArray(platforms)) return binding;
      const { content, content_sha256 } = await approvedContent(loaded, platforms, { validatePublication: !workIdentityOnly });
      if (workIdentityOnly) return { ...binding, content: { video_sha256: content.video_sha256 } };
      // Same video already published (or same manifest bytes for claims without a video digest).
      const prior = await priorPublishAttempts(hostStateRoot, loaded, content.video_sha256);
      return { ...binding, content_sha256, content, prior_same_work: prior.some(attempt => attempt.same_video || attempt.same_bytes),
        visibility: Object.fromEntries(Object.entries(content.platforms).map(([platform, value]) => [platform, value.publication_mode])) };
    },
    async prepareConfirmationCard(input) {
      if (!isRecord(input) || typeof input.manifestPath !== 'string' || !Object.hasOwn(input, 'platforms') ||
          Object.keys(input).some(key => !['manifestPath', 'platforms', 'publicationModes'].includes(key)))
        fail('DIRECT_PUBLISH_INPUT_INVALID', '确认卡只接受清单、平台及可选的冻结发布模式断言', 400);
      const loaded = await loadManifest(workspaceRoot, input.manifestPath);
      const requested = input.platforms === null
        ? manifestPlatforms(loaded.manifest, PLATFORMS)
        : normalizePlatforms(input.platforms, 'platforms');
      assertSchedulesOffered({ platforms: Object.fromEntries(requested.map(p => [p, loaded.manifest.platforms?.[p]])) }, input.publicationModes); assertRequestedPublicationModes(loaded.manifest, requested, input.publicationModes);
      const copyWarnings = await assertCopyWithinLimits(loaded, requested, copyLimits);
      let adapter;
      const lazyAdapter = { readAccountIdentity: async request => {
        adapter ??= typeof adapterOrGetter === 'function' ? await adapterOrGetter() : adapterOrGetter;
        if (typeof adapter?.readAccountIdentity !== 'function') fail('DIRECT_IDENTITY_CAPABILITY_UNAVAILABLE', '适配器缺少只读账号核检', 503);
        return adapter.readAccountIdentity(request);
      } };
      const facts = await confirmationCardFacts(loaded, requested, lazyAdapter, hostStateRoot);
      for (const item of facts.platforms) {
        const warnings = copyWarnings.filter(issue => issue.platform === item.platform);
        if (warnings.length) item.copy_warnings = warnings;
      }
      return facts;
    },
    async runTask(input, authority) {
      const origin=authority?.dialogueContext;
      const key = canonicalDigest([origin?.origin_human_message_id??authority?.humanMessageId,
        origin?.origin_turn??authority?.turn]);
      // Serialize the original task, not each continuation message. Re-run
      // validation after the prior call: a narrower request must not receive
      // another call's wider cached result or bypass its own input checks.
      const previous=activeTasks.get(key);
      const task = previous ? previous.catch(()=>{}).then(()=>executeTask(input,authority)) : executeTask(input, authority);
      activeTasks.set(key, task);
      try { return await task; } finally { if(activeTasks.get(key)===task)activeTasks.delete(key); }
    },
    async reconcileDeletedDraft(input, authority) {
      const resolved=readResolvedCleanupIntent(authority);
      // A structured Douyin fact takes the same route a text fact took before
      // PB-01: the exact original page first and, only if that page is still
      // present (retained empty uploader), the strict read-only inspection below.
      if(input?.platform==='wechat_channels')return reconcileAbsentCompose(input,authority);
      if(input?.platform==='kuaishou'&&HEX64.test(input?.intentId??'')) {
        const stored=await composeBindings.loadByIntentPlatform({intent_id:input.intentId,platform:'kuaishou'});
        if(['FILE_BOUND','PREPARED'].includes(stored.state.state))return reconcileAbsentCompose(input,authority);
      }
      if(input?.platform==='kuaishou')return reconcileAbsentKuaishou(input,authority);
      const adapterForAbsence=typeof adapterOrGetter==='function'?await adapterOrGetter():adapterOrGetter;
      if(input?.platform==='douyin'&&typeof adapterForAbsence?.inspectBoundCompose==='function') {
        try {return await reconcileAbsentCompose(input,authority);}
        catch(error){if(error.code!=='DELETED_DRAFT_ORIGINAL_PAGE_PRESENT')throw error;}
      }
      const args=exactPlainObject(input,['manifestPath','platform','intentId']);
      if(args.platform!=='douyin'||!HEX64.test(args.intentId??'')||typeof args.manifestPath!=='string')
        fail('DELETED_DRAFT_INPUT_INVALID','仅支持精确抖音旧意图',400);
      if(!isRecord(authority)||typeof authority.humanMessageId!=='string'||!authority.humanMessageId||
        !Number.isSafeInteger(authority.turn)||!hasAuthorityCleanupFact(authority,'douyin','DRAFT_ABSENT'))
        fail('DELETED_DRAFT_ACK_REQUIRED','缺少当前人工对抖音草稿已删除的事实说明',409);
      const loaded=await loadManifest(workspaceRoot,args.manifestPath);
      const video=await resolveAsset(loaded.baseDir,sourceAsset(loaded.manifest,'douyin','video'),'video');
      const stored=await composeBindings.loadByIntentPlatform({intent_id:args.intentId,platform:'douyin'});
      if(stored.owner.package_id!==loaded.manifest.package_id||stored.owner.source_video_sha256!==video.sha256||
        stored.owner.origin!==PLATFORM_ORIGINS.douyin||stored.owner.upload_idempotency_key!==`${args.intentId}:douyin:upload`||
        stored.state.state!==COMPOSE_PAGE_BINDING_STATES.FILE_BOUND||stored.state.submit_attempt_count!==0)
        fail('DELETED_DRAFT_BINDING_REFUSED','只收口同包同源FILE_BOUND且submit未消费的抖音旧草稿',409);
      // Structured facts stay bound to their source and must postdate the page,
      // checked before any read.
      const cleanupSource=resolved?await boundDraftCleanupSource(authority,stored):null;
      const adapter=typeof adapterOrGetter==='function'?await adapterOrGetter():adapterOrGetter;
      if(typeof adapter?.inspectUncertainUpload!=='function')fail('DELETED_DRAFT_INSPECTION_MISSING','缺少只读核验',503);
      const copy=await resolveAsset(loaded.baseDir,sourceAsset(loaded.manifest,'douyin','copy'),'douyin.copy');
      const normalized=normalizeDirectCopy('douyin',new TextDecoder('utf-8',{fatal:true}).decode(await readFile(copy.path)));
      const expectedAccount=loaded.manifest.platforms?.douyin?.account??DEFAULT_ACCOUNTS.douyin;
      const identity=await loadDirectIdentityPolicyForResume(hostStateRoot,{
        intentId:args.intentId,packageId:loaded.manifest.package_id,manifestSha256:loaded.digest,
        platform:'douyin',expectedAccount,preparedState:stored.prepared_state});
      const observed=await adapter.inspectUncertainUpload({platform:'douyin',origin:PLATFORM_ORIGINS.douyin,
        account:expectedAccount,identityCheckMode:identity.mode,
        candidate:{assetSha256:video.sha256,workMatch:normalized.workMatch,...(normalized.searchQuery?{searchQuery:normalized.searchQuery}:{})}});
      const inspection=safeStatusInspection(observed,hostStateRoot),e=inspection.evidence;
      const zeros=['management_matching_rows','draft_matching_rows','existing_compose_pages','video_files_selected',
        'failure_surface_count','blocked_surface_count','active_surface_count','progress_surface_count','other_effect_surface_count','old_draft_prompt_count'];
      const failedGates=[
        ...(inspection.decision==='NO_VISIBLE_REMOTE_RESULT'?[]:['decision']),
        ...(identity.mode===CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT
          ? e?.identity_check_mode===identity.mode?[]:['identity_check_mode']
          : e?.account_verified===true?[]:['account_verified']),
        ...['complete','session_verified','operator_verified','canonical_upload_clean_empty','empty_uploader_marker'].filter(k=>e?.[k]!==true),
        ...['staged_or_progress_visible','work_marker_visible'].filter(k=>e?.[k]!==false),
        ...(e?.management_negative_proof==='FILTERED_EMPTY_STABLE'?[]:['management_negative_proof']),
        ...(Array.isArray(e?.inspection_failures)&&e.inspection_failures.length===0?[]:['inspection_failures']),
        ...zeros.filter(k=>e?.[k]!==0)];
      if(failedGates.length)fail('DELETED_DRAFT_CURRENT_STATE_UNCERTAIN',
        `账号或当前作品/草稿/上传页未形成严格清空证据；未通过项：${failedGates.join(',')}`,409);
      // Seal current negative evidence BEFORE the append-only terminal CAS. A
      // submitted/PREPARED or concurrently changed binding can never be reset.
      const proof={schema_version:'baishang-deleted-draft-reconciliation-proof.v1',intent_id:args.intentId,platform:'douyin',
        package_id:loaded.manifest.package_id,manifest_sha256:loaded.digest,source_video_sha256:video.sha256,
        human_message_id:authority.humanMessageId,authorization_text_sha256:bytesDigest(Buffer.from(authority.authorizationText)),
        ...(cleanupSource?{cleanup_fact_source:cleanupSource}:{}),
        manual_deletion:'USER_REPORTED',historical_outcome_unchanged:true,prior_state_revision:stored.state.revision,
        inspection,observed_at:new Date(clock()).toISOString(),external_writes_performed:false};
      const id=bytesDigest(Buffer.from('deleted-draft:'+args.intentId+':'+stored.state.revision));
      const proofReceipt=await persistResumeReceipt(hostStateRoot,id,proof);
      if(!proofReceipt.persisted)fail('DELETED_DRAFT_PROOF_NOT_PERSISTED','收口证据未固定，保持占用',409);
      const proofHandle=await open(proofReceipt.path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
      try {await proofHandle.sync();} finally {await proofHandle.close();}
      const proofDirectory=await open(dirname(proofReceipt.path),fsConstants.O_RDONLY);
      try {await proofDirectory.sync();} finally {await proofDirectory.close();}
      const terminal=await composeBindings.markTerminal(bindingInputFromOwner(stored.owner),{
        expected_revision:stored.state.revision,video_file_binding_sha256:stored.state.video_file_binding_sha256});
      const result={schema_version:'baishang-deleted-draft-reconciliation.v1',status:'DELETED_DRAFT_RECONCILED',
        intent_id:args.intentId,platform:'douyin',state:terminal.state.state,revision:terminal.state.revision,
        submit_attempt_count:terminal.state.submit_attempt_count,proof:proofReceipt,historical_outcome_unchanged:true,
        upload_attempted:false,submit_attempted:false,external_writes_performed:false,automatic_retry_performed:false};
      const receipt=await persistResumeReceipt(hostStateRoot,bytesDigest(Buffer.from('deleted-draft-result:'+id)),result);
      return {...result,receipt};
    },
    /**
     * Read-only census of the management list of one member-confirmed account, for a saved schedule. No manifest and no
     * work is involved. The caller resolves the account and the schedule from the Host's own records; nothing here
     * signs in, opens a compose page, uploads, submits, deletes or changes visibility.
     * @param {{platform: string, account: {id: string, displayName: string|null}, schedule: object}} input The bound
     *   account and the schedule locator (id, definition version, binding revision, scheduled time, optional run id).
     * @returns {Promise<object>} `baishang-account-management-read.v1`: account, login state, observation time, rows,
     *   list completeness and an evidence digest. A read that could not be made is READ_UNCERTAIN with login state
     *   UNKNOWN, never an empty list.
     */
    async readAccountManagement(input) {
      const schedule = isRecord(input) ? input.schedule : null, account = isRecord(input) ? input.account : null;
      if (!isRecord(input) || Object.keys(input).some(key => !["platform", "account", "schedule"].includes(key)) || input.platform !== "wechat_channels" ||
          !isRecord(account) || typeof account.id !== "string" || !/^[A-Za-z0-9_.-]{2,64}$/u.test(account.id) ||
          !(account.displayName === null || typeof account.displayName === "string" && account.displayName.length <= 120) ||
          !isRecord(schedule) || typeof schedule.id !== "string" || !schedule.id || !HEX64.test(schedule.definitionVersion ?? "") ||
          typeof schedule.bindingRevision !== "string" || !schedule.bindingRevision || typeof schedule.scheduledAt !== "string" ||
          !(schedule.runId === undefined || typeof schedule.runId === "string" && schedule.runId)) {
        fail("PUBLISH_ACCOUNT_READ_INPUT_INVALID", "账号管理页查阅需要已绑定的视频号账号与计划定位", 400);
      }
      const platform = input.platform;
      const adapter = typeof adapterOrGetter === "function" ? await adapterOrGetter() : adapterOrGetter;
      if (!adapter?.platforms?.includes(platform) || typeof adapter.readAccountManagement !== "function") {
        fail("PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE", "当前发布适配器不含账号管理页只读查阅", 503);
      }
      const base = {
        schema_version: "baishang-account-management-read.v1", mode: "ACCOUNT_MANAGEMENT", platform,
        schedule: { id: schedule.id, definition_version: schedule.definitionVersion, binding_revision: schedule.bindingRevision,
          scheduled_at: schedule.scheduledAt, ...(schedule.runId === undefined ? {} : { run_id: schedule.runId }) },
        account: { id: account.id, display_name: account.displayName, display_name_source: "SCHEDULE_BINDING" },
        external_writes_performed: false, upload_attempted: false, submit_attempted: false, login_attempted: false,
        publication_or_retry_permission: false,
      };
      let observed = null, failure = null;
      try {
        observed = await adapter.readAccountManagement({ platform, origin: PLATFORM_ORIGINS[platform], account: account.id,
          identityCheckMode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE });
      } catch (error) {
        failure = { code: typeof error?.code === "string" ? error.code : "PUBLISH_ACCOUNT_READ_FAILED", list_read: error?.list_read ?? null };
      }
      const read = failure || !isRecord(observed) || !Array.isArray(observed.rows) || !isRecord(observed.evidence)
        ? { status: "READ_UNCERTAIN", login_state: "UNKNOWN", account_verified: false, rows: [], row_count: null,
          list_complete: false, visible_rows_complete: false, observed_at: new Date(clock()).toISOString(),
          failure: failure ?? { code: "PUBLISH_ACCOUNT_READ_RESULT_INVALID", list_read: null }, evidence: null }
        : { status: observed.accountVerified === true ? "ACCOUNT_MANAGEMENT_READ" : observed.sessionVerified === true ? "ACCOUNT_MISMATCH" : "LOGIN_REQUIRED",
          login_state: observed.loginState, account_verified: observed.accountVerified === true,
          rows: observed.accountVerified === true ? observed.rows : [], row_count: observed.accountVerified === true ? observed.rows.length : null,
          list_complete: observed.listComplete === true, visible_rows_complete: observed.visibleRowsComplete === true,
          observed_at: observed.observedAt, evidence: observed.evidence };
      const receipt = { ...base, ...read, evidence_sha256: canonicalDigest({ account: base.account.id, rows: read.rows, evidence: read.evidence, observed_at: read.observed_at }) };
      const persisted = await persistStatusReceipt(hostStateRoot, receipt);
      return { ...receipt, receipt_persisted: persisted.persisted === true, receipt: persisted };
    },
    async readStatus(input, internalToken = null) {
      if (!isRecord(input) || typeof input.manifestPath !== "string" || !Object.hasOwn(PLATFORM_ORIGINS, input.platform) ||
          ![2,3,4].includes(Object.keys(input).length) || Object.keys(input).some((key) => !["manifestPath", "platform", "intentId", "inspectVisibility", "inspectExistingDraft", "inspectCurrentPreview", "inspectAccountManagement"].includes(key)) ||
          (Object.hasOwn(input,'inspectAccountManagement')&&(input.inspectAccountManagement!==true||input.platform!=='douyin'||Object.keys(input).length!==3)) ||
          (Object.hasOwn(input,'inspectCurrentPreview')&&(input.inspectCurrentPreview!==true||input.platform!=='douyin'||!Object.hasOwn(input,'intentId')||Object.keys(input).length!==4)) ||
          (Object.keys(input).length===4&&!Object.hasOwn(input,'inspectCurrentPreview')) ||
          (Object.hasOwn(input,'inspectExistingDraft')&&(input.inspectExistingDraft!==true||input.platform!=='douyin')) ||
          (Object.hasOwn(input,'inspectVisibility')&&(input.inspectVisibility!==true||input.platform!=='wechat_channels'||Object.hasOwn(input,'intentId'))) ||
          (Object.hasOwn(input,'intentId') && !HEX64.test(input.intentId ?? ''))) {
        fail("PUBLISH_STATUS_READ_INPUT_INVALID", "只读发布状态核验只接受manifestPath与固定三平台之一", 400);
      }
      input=await platformPageInput(input,internalToken);
      const currentRead=await currentTaskPageRead(input,internalToken);
      if(currentRead)return currentRead;
      const adapter = typeof adapterOrGetter === "function" ? await adapterOrGetter() : adapterOrGetter;
      const beforeFileRead=await beforeFileManagementRead(input,internalToken);
      if(['douyin','kuaishou'].includes(input.platform)&&Object.hasOwn(input,'intentId')&&!beforeFileRead) {
        const platform=input.platform;
        if(!adapter?.platforms?.includes(platform)||typeof adapter.inspectBoundCompose!=='function')
          fail('PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE','Host缺少原页只读诊断能力',503);
        const loaded=await taskInputManifest(input.manifestPath, internalToken);
        const video=await resolveManifestAsset(loaded, platform, 'video');
        const sourceCover=await resolveManifestAsset(loaded, platform, 'portrait');
        let coverReference=null;
        if(sourceCover&&sourceCover.size<=8388608&&extname(sourceCover.path).toLowerCase()==='.png'){
          const bytes=await readFile(sourceCover.path);if(bytesDigest(bytes)!==sourceCover.sha256)fail('DIRECT_PUBLISH_RESUME_SOURCE_DRIFT','封面读取时发生漂移',409);
          coverReference='data:image/png;base64,'+bytes.toString('base64');
        }
        const stored=await composeBindings.loadByIntentPlatform({intent_id:input.intentId,platform});
        if(stored.owner.package_id!==loaded.manifest.package_id||stored.owner.source_video_sha256!==video.sha256||
          stored.owner.origin!==PLATFORM_ORIGINS[platform]||stored.owner.upload_idempotency_key!==`${input.intentId}:${platform}:upload`)
          fail('DIRECT_PUBLISH_RESUME_SOURCE_DRIFT','原页与当前包不同',409);
        const completed=await completedOriginalResume(input,loaded,stored);
        if(completed){
          let current=null;
          if(['SUBMITTED','SUBMITTED_PROCESSING'].includes(completed.value.result.status)&&completed.value.result.final_publication_verified!==true){
            current=await api.readStatus({manifestPath:loaded.relativePath,platform},{token:taskSubsetToken,loaded,statusIntentId:input.intentId});
            if(canonicalDigest(await completedOriginalResume(input,loaded,stored))!==canonicalDigest(completed))
              fail('PUBLICATION_READ_BINDING_INVALID','原续办证据读取期间变化',409);
          }
          const receipt={schema_version:`baishang-${platform}-bound-status-read.v1`,status:current?.status??completed.value.result.status,
            platform,intent_id:input.intentId,package_id:loaded.manifest.package_id,manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,source_video_sha256:video.sha256,
            binding_state:{state:stored.state.state,revision:stored.state.revision,submit_attempt_count:1},
            publication_resume:completed.resume,inspection:{...current?.inspection,publication_or_retry_permission:false},
            observed_at:new Date(clock()).toISOString(),external_writes_performed:false,upload_attempted:false,submit_attempted:false};
          return {...receipt,receipt:await persistStatusReceipt(hostStateRoot,receipt)};
        }
        if(stored.state.submit_attempt_count>0)return api.readStatus({manifestPath:loaded.relativePath,platform},
          {token:taskSubsetToken,loaded,statusIntentId:input.intentId});
        let inspection;
        try {
          const raw=await adapter.inspectBoundCompose({platform,origin:PLATFORM_ORIGINS[platform],
            composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
            workText:loaded.manifest.package_id,inspectCurrentPreview:input.inspectCurrentPreview===true,
            ...(sourceCover?{sourceCover:{sha256:sourceCover.sha256,byteSize:sourceCover.size,dataUrl:coverReference}}:{}),
            sourceVideo:{path:input.inspectCurrentPreview===true&&platform==='douyin'?video.path:`video${extname(video.path)||'.mp4'}`,sha256:video.sha256,byteSize:video.size}});
          const o=raw.observation??{};
          inspection={bound_page_verified:raw.bound_page_verified===true,
            video_file_sha256_matched:raw.video_file_sha256_matched===true,
            ...Object.fromEntries(['video_candidate_count','empty_video_candidate_count'].map(k=>[k,Number.isSafeInteger(raw[k])?raw[k]:null])),
            observation:{...Object.fromEntries(['selected_video_count','editor_count','editable_editor_count','video_element_count'].map(k=>[k,Number.isSafeInteger(o[k])?o[k]:null])),
              ...Object.fromEntries(['old_draft_prompt','busy_text_present','cover_text_present'].map(k=>[k,typeof o[k]==='boolean'?o[k]:null])),
              failure_markers:Array.isArray(o.failure_markers)?o.failure_markers.filter(v=>['上传失败','重新上传','网络异常','格式不支持','上传出错','视频上传失败'].includes(v)):[]},
            screenshot_evidence:safeScreenshotReference(raw.screenshot_evidence,hostStateRoot),publication_or_retry_permission:false};
          inspection.cover_dom=sanitizeCoverDomDiagnostics(raw.cover_dom);
          if(platform==='douyin')inspection.modern_cover_editor=sanitizeModernCoverEditor(raw.modern_cover_editor);
          if(platform==='douyin'){
            const p=raw.loaded_portrait_cover??{},count=n=>Number.isSafeInteger(n)&&n>=0&&n<=100?n:null;
            const statuses=['UNAVAILABLE','REGION_NOT_UNIQUE','REGION_TOO_LARGE','TOO_MANY_IMAGES','IMAGE_DRIFT','LOCAL_IMAGE_EXACT_SHA','IMAGE_UNVERIFIED','NO_BACKGROUND_IMAGE'];
            inspection.loaded_portrait_cover={status:statuses.includes(p.status)?p.status:'UNAVAILABLE',candidate_count:count(p.candidate_count),matched_count:count(p.matched_count),
              candidates:Array.isArray(p.candidates)?p.candidates.slice(0,4).map(c=>({classes:Array.isArray(c.classes)?c.classes.filter(x=>typeof x==='string'&&/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(x)).slice(0,8):[],
                source_kind:['DATA','BLOB','REMOTE','OTHER'].includes(c.source_kind)?c.source_kind:'OTHER',
                status:['NOT_READ','NONLOCAL_NOT_READ','LOCAL_BYTES_MATCHED','LOCAL_BYTES_DIFFER','LOCAL_READ_FAILED'].includes(c.status)?c.status:'NOT_READ',
                observed_size:Number.isSafeInteger(c.observed_size)&&c.observed_size>=0&&c.observed_size<=8388608?c.observed_size:null,sha256_matched:c.sha256_matched===true})):[],external_requests_sent:0,publication_or_retry_permission:false};
          }
          if(platform==='kuaishou') {
            const sc=raw.submit_control;
            inspection.submit_control=sc?{candidate_count:Number.isSafeInteger(sc.candidateCount)?sc.candidateCount:null,
              ...Object.fromEntries(['connected','visible','disabled','textMatched'].map(k=>[k,typeof sc[k]==='boolean'?sc[k]:null])),publication_or_retry_permission:false}:null;
            const p=raw.preview??{};
            const cb=raw.cover_bytes??{};
            const uc=raw.uploaded_cover_pixels??{};
            inspection.uploaded_cover_pixels={status:['UNAVAILABLE','MAIN_NOT_UNIQUE','IMAGE_NOT_UNIQUE','REFERENCE_DRIFT','ASPECT_MISMATCH','IMAGE_DRIFT','EXACT_PIXELS','PIXELS_DIFFER','PIXEL_READ_FAILED'].includes(uc.status)?uc.status:'UNAVAILABLE',
              ...Object.fromEntries(['main_count','image_count','width','height'].map(k=>[k,Number.isSafeInteger(uc[k])&&uc[k]>=0&&uc[k]<=100000?uc[k]:null])),
              source_kind:['DATA','BLOB','REMOTE','CANVAS','OTHER'].includes(uc.source_kind)?uc.source_kind:null,checked:uc.checked===true,exact:uc.checked===true&&uc.exact===true&&uc.status==='EXACT_PIXELS',
              candidates:Array.isArray(uc.candidates)?uc.candidates.slice(0,4).map(x=>({tag:['IMG','CANVAS'].includes(x.tag)?x.tag:null,
                status:['UNAVAILABLE','REFERENCE_DRIFT','ASPECT_MISMATCH','IMAGE_DRIFT','EXACT_PIXELS','PIXELS_DIFFER','PIXEL_READ_FAILED'].includes(x.status)?x.status:null,
                source_kind:['DATA','BLOB','REMOTE','CANVAS','OTHER'].includes(x.source_kind)?x.source_kind:null,checked:x.checked===true,exact:x.checked===true&&x.exact===true&&x.status==='EXACT_PIXELS',
                width:Number.isSafeInteger(x.width)&&x.width>=0&&x.width<=100000?x.width:null,height:Number.isSafeInteger(x.height)&&x.height>=0&&x.height<=100000?x.height:null,
                ...Object.fromEntries(['classes','parent_classes'].map(k=>[k,Array.isArray(x[k])?x[k].filter(v=>typeof v==='string'&&/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8):[]]))})):[],publication_or_retry_permission:false};
            inspection.cover_bytes={...Object.fromEntries(['candidate_count','local_candidate_count','matched_count','read_count','pixel_checked_count','pixel_exact_count'].map(k=>[k,Number.isSafeInteger(cb[k])&&cb[k]>=0?cb[k]:null])),
              pixel_reasons:Array.isArray(cb.pixel_reasons)?cb.pixel_reasons.filter(x=>['IMAGE_DRIFT','EXACT_RESAMPLED_PIXELS','PIXELS_DIFFER','ASPECT_OR_SIZE_MISMATCH','PIXEL_READ_FAILED'].includes(x)).slice(0,8):[],
              reasons:Array.isArray(cb.reasons)?cb.reasons.filter(x=>['TOO_MANY_LOCAL_IMAGES','SIZE_MISMATCH','READ_FAILED','IMAGE_DRIFT','SOURCE_BYTES_MATCHED','SHA_MISMATCH'].includes(x)).slice(0,8):[],publication_or_retry_permission:false};
            inspection.cover_region_count=Number.isSafeInteger(raw.cover_region_count)?raw.cover_region_count:null;
            const entries=raw.cover_entries??{};
            inspection.cover_entries={count:Number.isSafeInteger(entries.count)?entries.count:null,truncated:entries.truncated===true,
              items:Array.isArray(entries.items)?entries.items.slice(0,16).map(x=>({tag:/^[A-Z]{1,20}$/.test(x.tag??'')?x.tag:null,
                classes:Array.isArray(x.classes)?x.classes.filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8):[],
                label:['上传新封面','上传封面','更换封面','编辑封面','封面设置'].includes(x.label)?x.label:null,pointer:x.pointer===true,semantic_leaf:x.semantic_leaf===true,
                ancestors:Array.isArray(x.ancestors)?x.ancestors.slice(0,4).map(a=>({tag:/^[A-Z]{1,20}$/.test(a.tag??'')?a.tag:null,
                  classes:Array.isArray(a.classes)?a.classes.filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8):[],
                  image_count:Number.isSafeInteger(a.image_count)?a.image_count:null,video_count:Number.isSafeInteger(a.video_count)?a.video_count:null})):[]})):[]};
            inspection.preview={count:Number.isSafeInteger(p.count)?p.count:null,
              source_kind:['NONE','BLOB','REMOTE','OTHER'].includes(p.source_kind)?p.source_kind:'UNKNOWN',
              sha256_matched:p.sha256_matched===true,
              reason:['NO_UNIQUE_VISIBLE_PREVIEW','NOT_SAME_ORIGIN_BLOB','BLOB_READ_FAILED','SIZE_MISMATCH','PREVIEW_DRIFT','SOURCE_BYTES_MATCHED','SHA_MISMATCH'].includes(p.reason)?p.reason:'UNKNOWN'};
          }
          if(platform==='douyin') {
            const t=raw.transcode;
            const d=t?.read_diagnostics,v=d?.video,r=v?.resource_timing;
            const integer=(x,max,min=0)=>Number.isSafeInteger(x)&&x>=min&&x<=max?x:null;
            inspection.transcode=t?{
              status:['UNVERIFIED','CONTENT_CORRESPONDENCE_VERIFIED'].includes(t.status)?t.status:'UNVERIFIED',
              reason:typeof t.reason==='string'&&/^[A-Z_]{3,80}$/.test(t.reason)?t.reason:null,
              scope:t.scope==='ORIGINAL_UPLOAD_SHA_AND_FULL_TIMELINE_AV'?t.scope:null,byte_identity:false,
              http_status:Number.isInteger(t.http_status)&&t.http_status>=100&&t.http_status<=599?t.http_status:null,
              read_diagnostics:d?{stage:['INITIAL_RANGE','CONTINUATION_RANGE','WHOLE'].includes(d.stage)?d.stage:null,
                ...Object.fromEntries(['initial_http_status','continuation_http_status','whole_http_status'].map(k=>[k,integer(d[k],599,100)])),
                continuation_reads:integer(d.continuation_reads,64),content_range_exposed:typeof d.content_range_exposed==='boolean'?d.content_range_exposed:null,
                error_name:['AbortError','TypeError','OTHER'].includes(d.error_name)?d.error_name:null,
                video:v?{ready_state:integer(v.ready_state,4),network_state:integer(v.network_state,3),error_code:integer(v.error_code,4,1),
                  cross_origin:['anonymous','use-credentials'].includes(v.cross_origin)?v.cross_origin:null,
                  buffered:Array.isArray(v.buffered)?v.buffered.slice(0,8).filter(x=>Number.isFinite(x?.start)&&Number.isFinite(x?.end)&&x.start>=0&&x.end>=x.start).map(x=>({start:x.start,end:x.end})):[],
                  buffered_range_count:integer(v.buffered_range_count,Number.MAX_SAFE_INTEGER),src_sha256:typeof v.src_sha256==='string'&&/^[a-f0-9]{64}$/.test(v.src_sha256)?v.src_sha256:null,
                  resource_timing:r?{matching_video_entries:integer(r.matching_video_entries,Number.MAX_SAFE_INTEGER),response_status:integer(r.response_status,599,100),
                    ...Object.fromEntries(['transfer_size','encoded_body_size','decoded_body_size'].map(k=>[k,integer(r[k],Number.MAX_SAFE_INTEGER)]))}:null}:null}:null,
              decode_diagnostics:t.decode_diagnostics?{
                input:['SOURCE','PREVIEW'].includes(t.decode_diagnostics.input)?t.decode_diagnostics.input:null,
                stage:['VIDEO','AUDIO'].includes(t.decode_diagnostics.stage)?t.decode_diagnostics.stage:null,
                error:['DECODER_PROCESS_FAILED','AUDIO_TIMESTAMPS_INVALID','INPUT_STREAM_COUNT','VIDEO_TIMESTAMPS_OR_SHAPE_INVALID'].includes(t.decode_diagnostics.error)?t.decode_diagnostics.error:null,
                error_classes:Array.isArray(t.decode_diagnostics.error_classes)?t.decode_diagnostics.error_classes.filter(v=>['MOOV_MISSING','PARTIAL_FILE','INVALID_DATA','UNKNOWN_DECODER','UNSUPPORTED_CODEC','INVALID_NAL','MISSING_PARAMETER_SET','ENCRYPTED_MEDIA','INVALID_DIMENSIONS','INPUT_OPEN_FAILED','DECODING_FAILED'].includes(v)):[],
                container:t.decode_diagnostics.container?{
                  format:['ISOBMFF','HTML','EBML','UNKNOWN'].includes(t.decode_diagnostics.container.format)?t.decode_diagnostics.container.format:'UNKNOWN',
                  ...Object.fromEntries(['ftyp','moov','mdat','moof'].map(k=>[k,Number.isSafeInteger(t.decode_diagnostics.container[k])?t.decode_diagnostics.container[k]:null])),
                  declared_box_exceeds_body:t.decode_diagnostics.container.declared_box_exceeds_body===true,
                  complete_top_level:t.decode_diagnostics.container.complete_top_level===true}:null,
                ...Object.fromEntries(['exit_code','output_bytes','pts_count','stream_count','duration','first_pts','last_pts'].map(k=>[k,Number.isFinite(t.decode_diagnostics[k])?t.decode_diagnostics[k]:null]))}:null,
              ...Object.fromEntries(['source_sha256','preview_sha256','contract_sha256','decoder_sha256','proof_sha256'].map(k=>[k,/^[a-f0-9]{64}$/.test(t[k]??'')?t[k]:null])),
              ...Object.fromEntries(['preview_size','frames_compared','frame'].map(k=>[k,Number.isSafeInteger(t[k])&&t[k]>=0?t[k]:null])),
              ...Object.fromEntries(['first_pts','last_pts','min_ssim','max_mae','max_tile_mae'].map(k=>[k,Number.isFinite(t[k])?t[k]:null])),
              metrics:t.metrics?Object.fromEntries(['ssim','mae','tileMae'].map(k=>[k,Number.isFinite(t.metrics[k])?t.metrics[k]:null])):null,
              audio:t.audio?{passed:t.audio.passed===true,...Object.fromEntries(['windows','samplesCompared','minCorrelation','maxRelativeError','window','channel','correlation','relativeError','ratio'].map(k=>[k,Number.isFinite(t.audio[k])?t.audio[k]:null]))}:null,
              publication_or_retry_permission:false}:null;
            const a=raw.activity??{};
            const p=raw.preview??{};
            const cover=raw.cover_baseline??{};
            inspection.cover_baseline={status:['VERIFIED','SHARED_PREVIEW','EXPLICIT_EMPTY','AMBIGUOUS','PARTIAL','READ_UNCERTAIN'].includes(cover.status)?cover.status:'UNKNOWN',
              roles:Object.fromEntries(['portrait_3_4','landscape_4_3'].map(role=>{const r=cover.roleObservations?.[role]??{};return [role,{
                state:['ABSENT','EMPTY','PRESENT','UNRESOLVED','AMBIGUOUS'].includes(r.state)?r.state:'UNKNOWN',
                ...Object.fromEntries(['regionCount','distinctObservationCount','tokenCount'].map(k=>[k,Number.isSafeInteger(r[k])?r[k]:null])),explicit_empty:r.explicitEmpty===true}];}))};
            const c=raw.cached;
            inspection.cached=c?{status:['REF_UNAVAILABLE','RESOURCE_NOT_FOUND','RESOURCE_NOT_UNIQUE','BODY_UNAVAILABLE','SOURCE_DRIFT','SOURCE_BYTES_MATCHED','CACHED_BYTES_DIFFER','CACHE_READ_UNAVAILABLE','PREVIEW_URL_BLOCKED','PREVIEW_READ_UNAVAILABLE','PREVIEW_BYTES_DIFFER','PREVIEW_PARTIAL_RANGE','BROWSER_PREVIEW_CORS_OR_NETWORK_UNAVAILABLE'].includes(c.status)?c.status:'UNKNOWN',
              transport:['HTTPS_CURRENT_VIDEO','BROWSER_CURRENT_VIDEO'].includes(c.transport)?c.transport:null,
              range_header_visible:typeof c.range_header_visible==='boolean'?c.range_header_visible:null,
              source_host:typeof c.source_host==='string'&&/^[a-z0-9.-]{1,120}$/.test(c.source_host)?c.source_host:null,
              network_read_attempted:c.network_read_attempted===true,sha256_matched:c.sha256_matched===true,size_matched:c.size_matched===true,
              http_status:Number.isInteger(c.http_status)&&c.http_status>=100&&c.http_status<=599?c.http_status:null,
              read_stage:['FETCH','BODY'].includes(c.read_stage)?c.read_stage:null,redirect_blocked:c.redirect_blocked===true,
              network_error:['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(c.network_error)?c.network_error:null,
              ...Object.fromEntries(['matching_count','observed_size','duration_ms'].map(k=>[k,Number.isSafeInteger(c[k])?c[k]:null]))}:null;
            inspection.preview={count:Number.isSafeInteger(p.count)?p.count:null,
              source_kind:['NONE','BLOB','REMOTE','OTHER'].includes(p.source_kind)?p.source_kind:'UNKNOWN',
              sha256_matched:p.sha256_matched===true,
              reason:['NO_UNIQUE_VISIBLE_PREVIEW','NOT_SAME_ORIGIN_BLOB','BLOB_READ_FAILED','SIZE_MISMATCH','PREVIEW_DRIFT','SOURCE_BYTES_MATCHED','SHA_MISMATCH'].includes(p.reason)?p.reason:'UNKNOWN'};
            inspection.observation={...Object.fromEntries(['video_file_inputs','video_files_selected','upload_failure_region_count'].map(k=>[k,Number.isSafeInteger(o[k])?o[k]:null])),
              ...Object.fromEntries(['compose_content_present','cover_state_present','submit_state_present','progress_state_present','active_upload_state_present','upload_activity_ambiguous','old_draft_prompt','login_blocked','loading_or_error_visible'].map(k=>[k,typeof o[k]==='boolean'?o[k]:null]))};
            inspection.activity={state:['ACTIVE','INACTIVE','AMBIGUOUS'].includes(a.state)?a.state:'UNKNOWN',
              region_count:Number.isSafeInteger(a.region_count)?a.region_count:null,
              signal_kind:['PROGRESS_BAR','UNIQUE_PERCENT','BOUND_STATUS'].includes(a.signal_kind)?a.signal_kind:null,
              bound_to_current_video_card:a.bound_to_current_video_card===true,
              current_operation_page:a.current_operation_page===true,help_text_excluded:a.help_text_excluded===true};
          }
        } catch(error) {
          const code=operationFailure(error,{platform}).code;
          inspection={bound_page_verified:false,code:code==='DIRECT_PUBLISH_OPERATION_FAILED'?'BOUND_COMPOSE_READ_UNCERTAIN':code,publication_or_retry_permission:false};
        }
        const receipt={schema_version:`baishang-${platform}-bound-status-read.v1`,status:inspection.bound_page_verified?'BOUND_COMPOSE_INSPECTED':'READ_UNCERTAIN',
          platform,intent_id:input.intentId,package_id:loaded.manifest.package_id,manifest_path:loaded.relativePath,manifest_sha256:loaded.digest,source_video_sha256:video.sha256,
          binding_state:{state:stored.state.state,revision:stored.state.revision,submit_attempt_count:stored.state.submit_attempt_count},inspection,
          observed_at:new Date(clock()).toISOString(),external_writes_performed:false,upload_attempted:false,submit_attempted:false};
        return {...receipt,receipt:await persistStatusReceipt(hostStateRoot,receipt)};
      }
      if (Object.hasOwn(input,'intentId')&&!beforeFileRead) {
        if (!adapter?.platforms?.includes('wechat_channels') || typeof adapter.inspectBoundCompose !== 'function') {
          fail('PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE','Host缺少原视频号页面只读诊断能力',503);
        }
        const loaded = await taskInputManifest(input.manifestPath, internalToken);
        const video = await resolveManifestAsset(loaded, input.platform, 'video');
        const cover = await resolveManifestAsset(loaded, input.platform, 'portrait');
        const revisionReceipt=await taskReceipt(input.intentId);
        const copyRevision=revisionReceipt?.execution_kind==='BOUND_COPY_REVISION'
          ?await verifyCopyRevisionReceipt(revisionReceipt,loaded):null;
        const pageIntentId=copyRevision?.intent_id??input.intentId;
        if(copyRevision) {
          const child=revisionReceipt.task_child;
          if(revisionReceipt.package_id!==loaded.manifest.package_id||revisionReceipt.manifest_sha256!==loaded.digest||
            revisionReceipt.source_video_sha256!==video.sha256||child?.intent_id!==input.intentId||child.platform!==input.platform||
            child.package_id!==revisionReceipt.package_id||child.manifest_sha256!==loaded.digest||child.source_video_sha256!==video.sha256||!HEX64.test(child.root_id??'')||
            ![1,2,3].includes(child.attempt)||canonicalDigest(await taskChild(child.root_id,child.platform,child.attempt))!==canonicalDigest(child))
            fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原页只读修订子任务绑定无效',409);
        }
        let coverDataUrl=null;
        if(cover.size<=8388608) {
          const bytes=await readFile(cover.path);
          if(bytesDigest(bytes)!==cover.sha256) fail('DIRECT_PUBLISH_RESUME_SOURCE_DRIFT','封面诊断读取期间字节漂移',409);
          coverDataUrl='data:image/png;base64,'+bytes.toString('base64');
        }
        const stored = await composeBindings.loadByIntentPlatform({intent_id:pageIntentId,platform:input.platform});
        if (stored.owner.package_id !== loaded.manifest.package_id || stored.owner.source_video_sha256 !== video.sha256 ||
            stored.owner.origin !== PLATFORM_ORIGINS[input.platform] || stored.owner.upload_idempotency_key !== `${pageIntentId}:${input.platform}:upload`) {
          fail('DIRECT_PUBLISH_RESUME_SOURCE_DRIFT','当前内容包与原页面归属不一致',409);
        }
        let inspection;
        try {
          const sourceCrop=await loadBoundCoverCrop(hostStateRoot,{intentId:input.intentId,manifestSha256:loaded.digest,sourceVideoSha256:video.sha256});
          const raw = await adapter.inspectBoundCompose({platform:input.platform,origin:PLATFORM_ORIGINS[input.platform],
            composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
            sourceVideo:{sha256:video.sha256,byteSize:video.size},sourceCover:{sha256:cover.sha256,byteSize:cover.size,dataUrl:coverDataUrl},sourceCrop});
          inspection = {read_completed:raw?.bound_page_verified===true,binding_state:stored.state.state,
            submit_attempt_count:stored.state.submit_attempt_count,publication_or_retry_permission:false};
          const coverControl=raw?.cover_control_observation;
          inspection.cover_control_observation=coverControl?{
            action_key:coverControl.action_key==='compose.cover_edit_button'?coverControl.action_key:null,
            default_context_verified:coverControl.default_context_verified===true,
            frame_name:coverControl.frame_name==='content'?'content':null,
            frame_path:coverControl.frame_path==='/micro/content/post/create'?coverControl.frame_path:null,
            selector_keys:['cover_edit_button','cover_edit_button_wrap'],
            selector_counts:Array.isArray(coverControl.selector_counts)&&coverControl.selector_counts.length===2?coverControl.selector_counts.map(v=>boundedInteger(v,0,10000)?v:null):null,
            ...Object.fromEntries(['total_count','matched_count','eligible_count'].map(k=>[k,boundedInteger(coverControl[k],0,10000)?coverControl[k]:null])),
            ...Object.fromEntries(['visible','enabled','pointer_hit','marker_conflict'].map(k=>[k,typeof coverControl[k]==='boolean'?coverControl[k]:null])),
            pointer_surface:['DOCUMENT','SHADOW_ROOT'].includes(coverControl.pointer_surface)?coverControl.pointer_surface:null,
            first_failed_check:coverControl.first_failed_check===null?null:['CANDIDATE_LIMIT','AMBIGUOUS','NO_ELIGIBLE','MARKER_CONFLICT','POINTER_OBSCURED','HIT_TEST_UNAVAILABLE'].includes(coverControl.first_failed_check)?coverControl.first_failed_check:'UNAVAILABLE'
          }:null;
          const control=raw?.publish_control_observation;
          inspection.publish_control_observation=control?{
            ...Object.fromEntries(['total_count','matched_count','eligible_count'].map(key=>[key,boundedInteger(control[key],0,10000)?control[key]:null])),
            marker_conflict:control.marker_conflict===true,
            reason:['CANDIDATE_LIMIT','UNIQUE','AMBIGUOUS','NO_ELIGIBLE','MARKER_CONFLICT'].includes(control.reason)?control.reason:'UNAVAILABLE'
          }:null;
          for (const key of ['bound_page_verified','microapp_mounted','upload_ready','cover_edit_ready','video_sha256_matched',
            'description_present','short_title_present','publish_button_enabled','login_blocked','operator_blocked','preview_sha256_matched','cover_dialog_open','cover_file_sha256_matched']) inspection[key] = raw?.[key]===true;
          for (const key of ['selected_video_file_count','publish_button_count','preview_video_count','selected_cover_file_count','cover_dialog_count','cover_thumbnail_count']) inspection[key] = boundedInteger(raw?.[key],0,65)?raw[key]:null;
          for (const key of ['preview_duration_ms','preview_width','preview_height']) inspection[key] = boundedInteger(raw?.[key],0,86400000)?raw[key]:null;
          inspection.preview_source_kind=['NONE','BLOB','REMOTE','OTHER'].includes(raw?.preview_source_kind)?raw.preview_source_kind:'UNKNOWN';
          inspection.preview_reason=['NO_UNIQUE_VISIBLE_PREVIEW','PREVIEW_SOURCE_UNAVAILABLE','NOT_SAME_ORIGIN_BLOB','SOURCE_BOUND_INVALID',
            'BLOB_READ_FAILED','BLOB_STREAM_UNAVAILABLE','BLOB_SIZE_MISMATCH','PREVIEW_DRIFT','SOURCE_BYTES_MATCHED','BLOB_SHA_MISMATCH'].includes(raw?.preview_reason)?raw.preview_reason:'UNKNOWN';
          inspection.cover_preview_details=Array.isArray(raw?.cover_preview_details)&&raw.cover_preview_details.length<=16
            ? raw.cover_preview_details.map(item=>({source_kind:['BLOB','DATA','REMOTE','OTHER'].includes(item?.source_kind)?item.source_kind:'UNKNOWN',
              byte_read_status:['NOT_READ','SIZE_MISMATCH','MATCHED','MISMATCHED','READ_FAILED'].includes(item?.byte_read_status)?item.byte_read_status:'UNKNOWN',
              pixel_comparison:['NOT_READ','SIZE_MISMATCH','EXACT','MISMATCH','READ_FAILED'].includes(item?.pixel_comparison)?item.pixel_comparison:'UNKNOWN',
              cached_resource_bound:item?.cached_resource_bound===true,
              scaled_pixel_comparison:['NOT_READ','EXACT','BILINEAR_QUANTIZATION_BOUNDED','EXACT_JPEG_70_REPLAY','MISMATCH','READ_FAILED'].includes(item?.scaled_pixel_comparison)?item.scaled_pixel_comparison:'UNKNOWN',
              scaled_pixel_algorithm:['low','medium','high','nearest','rational-bilinear-u8','canvas-jpeg-70'].includes(item?.scaled_pixel_algorithm)?item.scaled_pixel_algorithm:null,
              source_crop_sha256:HEX64.test(item?.source_crop_sha256??'')?item.source_crop_sha256:null,
              ...Object.fromEntries(['quantization_outliers','quantization_samples'].map(key=>[key,boundedInteger(item?.[key],0,67108864)?item[key]:null])),
              ...Object.fromEntries(['element_classes','parent_classes'].map(key=>[key,typeof item?.[key]==='string'&&/^[A-Za-z0-9_ -]{0,160}$/.test(item[key])?item[key]:null])),
              source_sha256_matched:item?.source_sha256_matched===true,...Object.fromEntries(['width','height','natural_width','natural_height'].map(key=>[key,boundedInteger(item?.[key],0,65536)?item[key]:null]))})) : [];
          inspection.cover_preview_artifacts=await persistBoundCoverImages(hostStateRoot,raw?.cover_preview_details);
          const resource=raw?.cover_resource_diagnostic;
          inspection.cover_resource_diagnostic={status:['NOT_APPLIED_SURFACE','REF_UNAVAILABLE','RESOURCE_NOT_UNIQUE','BODY_UNAVAILABLE','SOURCE_DRIFT','BOUND','CDP_ERROR',
            'COVER_RESOURCE_URL_BLOCKED','COVER_RESOURCE_READ_FAILED','COVER_RESOURCE_TOO_LARGE','COVER_RESOURCE_NOT_IMAGE'].includes(resource?.status)?resource.status:'UNAVAILABLE',
            transport:['CDP_LOADED_RESOURCE','HTTPS_CURRENT_COVER'].includes(resource?.transport)?resource.transport:null,
            source_host:typeof resource?.source_host==='string'&&/^[a-z0-9.-]{1,253}$/.test(resource.source_host)?resource.source_host:null,
            remote_read_attempted:resource?.remote_read_attempted===true,
            stage:['SESSION','RESOURCE_TREE','RESOURCE_CONTENT','POSTCHECK'].includes(resource?.stage)?resource.stage:null,
            ...Object.fromEntries(['resource_count','matching_count'].map(key=>[key,boundedInteger(resource?.[key],0,100000)?resource[key]:null]))};
          inspection.cover_screenshot_evidence=safeScreenshotReference(raw?.cover_screenshot_evidence,hostStateRoot);
          inspection.cover_view_adjusted=raw?.cover_view_adjusted===true;
        } catch (error) {
          const code=operationFailure(error,{platform:input.platform}).code;
          inspection={read_completed:false,binding_state:stored.state.state,submit_attempt_count:stored.state.submit_attempt_count,
            code:code==='DIRECT_PUBLISH_OPERATION_FAILED'?'PUBLISH_BOUND_PAGE_READ_UNCERTAIN':code,publication_or_retry_permission:false};
        }
        if(copyRevision) {
          await verifyCopyRevisionReceipt(revisionReceipt,loaded);
          const child=revisionReceipt.task_child;
          if(canonicalDigest(await taskReceipt(input.intentId))!==canonicalDigest(revisionReceipt)||
            canonicalDigest(await taskChild(child.root_id,child.platform,child.attempt))!==canonicalDigest(child)||
            canonicalDigest(await composeBindings.loadByIntentPlatform({intent_id:pageIntentId,platform:input.platform}))!==canonicalDigest(stored))
            fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','原页只读期间修订绑定已变化',409);
          operations.check();
        }
        const receipt={schema_version:'baishang-bound-compose-status-read.v1',status:inspection.read_completed?'BOUND_COMPOSE_INSPECTED':'READ_UNCERTAIN',
          platform:input.platform,intent_id:input.intentId,package_id:loaded.manifest.package_id,manifest_path:loaded.relativePath,
          manifest_sha256:loaded.digest,source_video_sha256:video.sha256,inspection,observed_at:new Date(clock()).toISOString(),
          external_writes_performed:false,upload_attempted:false,submit_attempted:false};
        const persisted=await persistStatusReceipt(hostStateRoot,receipt);
        return {...receipt,receipt_persisted:persisted.persisted,receipt:persisted};
      }
      const statusIntentId = beforeFileRead?.intentId ?? (internalToken?.token === taskSubsetToken && HEX64.test(internalToken.statusIntentId ?? '')
        ? internalToken.statusIntentId : null);
      if (input.platform !== "douyin") {
        if (!adapter?.platforms?.includes(input.platform) || typeof adapter.readCreator !== "function") {
          fail("PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE", "Host未装配该平台只读管理页核验能力", 503);
        }
        const loaded = await taskInputManifest(input.manifestPath, internalToken);
        const platform = input.platform;
        const video = await resolveManifestAsset(loaded, platform, "video");
        const copy = await resolveManifestAsset(loaded, platform, "copy");
        const normalized = normalizeDirectCopy(platform, copyAssetText(copy,await readFile(copy.path)), { validatePublication: false });
        const supplied = loaded.manifest.platforms?.[platform];
        let inspection;
        let inspectionStage = "MANAGEMENT_READ";
        try {
          const raw = await adapter.readCreator({
            platform, origin: PLATFORM_ORIGINS[platform], account: supplied?.account ?? DEFAULT_ACCOUNTS[platform],
            identityCheckMode: CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT,
            candidate: { assetSha256: video.sha256, workMatch: normalized.workMatch },
            diagnosticRead: true,
            ...(statusIntentId ? {intentId:statusIntentId} : {}),
            ...(input.inspectVisibility===true?{inspectVisibility:true}:{}),
          });
          const evidence = raw?.evidence ?? {};
          // Editions can share cover text. A matching description still blocks a duplicate, but cannot identify the published cut.
          const visibleEvidence = !copy[wechatRenderSource] && raw?.sessionVerified === true && raw?.operatorVerified === true && raw?.duplicateFound === true
            ? validateVisibleManagementEvidence(evidence.management_visible_evidence,
              {platform,workMatchText:normalized.workMatch.text,source:'STATUS_READ',now:clock()}) : null;
          inspection = {
            read_completed: true,
            session_verified: raw?.sessionVerified === true,
            operator_verified: raw?.operatorVerified === true,
            duplicate_found: raw?.duplicateFound === true,
            identity_verified: raw?.accountVerified === true,
            identity_check_mode: CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT,
            target_account_mode: "CURRENT_AUTHENTICATED_SESSION",
            management_row_count: Number.isSafeInteger(evidence.management_row_count) ? evidence.management_row_count : null,
            list_root_verified: evidence.list_root_verified === true,
            // PB-07: completeness of an absent read (a follow-up calls a post removed only on a complete list).
            rows_truncated: typeof evidence.rows_truncated === 'boolean' ? evidence.rows_truncated : null,
            management_proof_samples: Number.isSafeInteger(evidence.management_proof_samples) ? evidence.management_proof_samples : null,
            management_negative_proof: ['EXPLICIT_EMPTY_STABLE', 'NON_TARGET_ROWS_STABLE'].includes(evidence.management_negative_proof) ? evidence.management_negative_proof : null,
            // This is an inspection, never a publication or retry authorization.
            final_publication_verified: visibleEvidence?.management_status === 'PUBLISHED',
            management_visible_evidence: visibleEvidence,
            visible_result_status: visibleEvidenceStatus(visibleEvidence),
          };
          if(platform==='kuaishou') {
            inspection.result_set_complete=evidence.result_set_complete===true;
            inspection.management_views=safeKuaishouManagementViews(evidence.management_views,hostStateRoot);
            inspection.management_read_strategy=['INITIAL_MATCH_LATCHED','FULL_LIST_CENSUS_STABLE','FILTERED_OR_LEGACY'].includes(evidence.management_read_strategy)?evidence.management_read_strategy:null;
            inspection.work_match_used={...normalized.workMatch};
            inspection.filter_query_bound=evidence.filter_query_bound===true;
            inspection.total_result_count=Number.isSafeInteger(evidence.total_result_count)?evidence.total_result_count:null;
            const c=evidence.management_controls;
            const safe=v=>typeof v==='string'&&v.length<=160&&!/[\u0000-\u001f\u007f]/.test(v)?v:null;
            inspection.management_controls=c?{root_count:Number.isSafeInteger(c.root_count)?c.root_count:null,
              total_counts:(Array.isArray(c.total_counts)?c.total_counts:[]).filter(Number.isSafeInteger).slice(0,4),
              inputs:(Array.isArray(c.inputs)?c.inputs:[]).slice(0,16).map(i=>({tag:safe(i.tag),type:safe(i.type),placeholder:safe(i.placeholder),classes:safe(i.classes),enabled:i.enabled===true,empty:i.empty===true})),
              children:(Array.isArray(c.children)?c.children:[]).slice(0,16).map(i=>({tag:safe(i.tag),classes:safe(i.classes)})),
              filter_controls:(Array.isArray(c.filter_controls)?c.filter_controls:[]).slice(0,32).filter(i=>['全部作品','365天','近7天','近30天','搜索','已发布','审核中','草稿'].includes(i.label))
                .map(i=>({tag:safe(i.tag),classes:safe(i.classes),label:i.label,aria_selected:['true','false'].includes(i.aria_selected)?i.aria_selected:null})),
              filter_labels:(Array.isArray(c.filter_labels)?c.filter_labels:[]).filter(s=>['全部作品','365天','近7天','近30天','暂无相关搜索结果','暂无作品'].includes(s)),
              diagnostic_only:true,publication_or_retry_permission:false}:null;
          }
          if(platform==='wechat_channels') {
            inspection.work_match_used={...normalized.workMatch};
            inspection.management_row_samples=(Array.isArray(evidence.management_row_samples)?evidence.management_row_samples:[])
              .slice(0,5).map(row=>({
                row_identity:typeof row?.row_identity==='string'&&/^[^\u0000-\u001f\u007f]{1,600}$/u.test(row.row_identity)?row.row_identity:null,
                text:typeof row?.text==='string'?row.text.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,500):null,
                text_truncated:row?.text_truncated===true||(typeof row?.text==='string'&&row.text.length>500),
                digest:HEX64.test(row?.digest??'')?row.digest:null,
                status:['PUBLISHED','UNDER_REVIEW','REJECTED','DRAFT','UNKNOWN'].includes(row?.status)?row.status:'UNKNOWN',
                published_at_text:typeof row?.published_at_text==='string'&&row.published_at_text.length<=120&&!/[\u0000-\u001f\u007f]/u.test(row.published_at_text)?row.published_at_text:null,
                thumbnail_present:row?.thumbnail_present===true,
              }));
            inspection.management_screenshot_evidence=safeScreenshotReference(evidence.management_screenshot_evidence,hostStateRoot);
            inspection.management_screenshot_stage='BEFORE_OPTIONAL_PANEL_OPEN';
            inspection.row_samples_are_untrusted_page_content=true;
            const controls=evidence.management_target_controls;
            const safeClasses=v=>typeof v==='string'&&/^[A-Za-z0-9_ -]{0,1000}$/.test(v)?v:null;
            inspection.management_target_controls=controls?{
              status:['LIST_NOT_UNIQUE','ROW_NOT_UNIQUE','NODE_LIMIT','BOUND_ROW_INSPECTED','READ_UNCERTAIN'].includes(controls.status)?controls.status:'READ_UNCERTAIN',
              row_classes:safeClasses(controls.row_classes),
              row_attribute_names:(Array.isArray(controls.row_attribute_names)?controls.row_attribute_names:[]).filter(s=>typeof s==='string'&&/^[a-z0-9_-]{1,80}$/.test(s)).slice(0,24),
              controls:(Array.isArray(controls.controls)?controls.controls:[]).slice(0,16).filter(c=>['分享','可见权限','修改描述和封面','查看','查看详情'].includes(c?.label)).map(c=>({
                tag:typeof c.tag==='string'&&/^[A-Z]{1,16}$/.test(c.tag)?c.tag:null,classes:safeClasses(c.classes),parent_classes:safeClasses(c.parent_classes),
                label:c.label,visible:c.visible===true,disabled:c.disabled===true,
              })),
            }:null;
            if(input.inspectVisibility===true) {
              const observed=evidence.visibility_read;
              inspection.visibility_read={
                status:['LIST_NOT_UNIQUE','ROW_NOT_UNIQUE','DIALOG_ALREADY_OPEN','CONTROL_NOT_UNIQUE','CONTROL_NOT_VISIBLE','CONTROL_BINDING_DRIFT','OPEN_REQUESTED','DIALOG_NOT_UNIQUE',
                  'DIALOG_NOT_VERIFIED','VISIBILITY_DIALOG_READ','READ_UNCERTAIN','TARGET_NOT_UNIQUE'].includes(observed?.status)?observed.status:'READ_UNCERTAIN',
                ui_inspection_click_attempted:typeof observed?.ui_inspection_click_attempted==='boolean'?observed.ui_inspection_click_attempted:null,
                control_candidate_count:Number.isSafeInteger(observed?.control_candidate_count)?observed.control_candidate_count:null,
                hover_status:typeof observed?.hover_status==='string'&&/^[A-Z_]{1,60}$/.test(observed.hover_status)?observed.hover_status:null,
                hover_attempted:typeof observed?.hover_attempted==='boolean'?observed.hover_attempted:null,
                hover_phase:['ROW','MENU'].includes(observed?.hover_phase)?observed.hover_phase:null,
                hover_candidate_count:Number.isSafeInteger(observed?.hover_candidate_count)?observed.hover_candidate_count:null,
                hover_raw_candidate_count:Number.isSafeInteger(observed?.hover_raw_candidate_count)?observed.hover_raw_candidate_count:null,
                hover_points:(Array.isArray(observed?.hover_points)?observed.hover_points:[]).slice(0,2).map(p=>({
                  phase:['ROW','MENU'].includes(p?.phase)?p.phase:null,x:Number.isFinite(p?.x)?p.x:null,y:Number.isFinite(p?.y)?p.y:null,
                  viewport:{width:Number.isFinite(p?.viewport?.width)?p.viewport.width:null,height:Number.isFinite(p?.viewport?.height)?p.viewport.height:null},
                  frame_offset:{x:Number.isFinite(p?.frame_offset?.x)?p.frame_offset.x:null,y:Number.isFinite(p?.frame_offset?.y)?p.frame_offset.y:null},
                  child_point:{x:Number.isFinite(p?.child_point?.x)?p.child_point.x:null,y:Number.isFinite(p?.child_point?.y)?p.child_point.y:null},
                  coordinate_space:['TOP','DRIVER_PROTOCOL'].includes(p?.coordinate_space)?p.coordinate_space:null,
                  protocol_box:p?.protocol_box?Object.fromEntries(['x','y','width','height'].map(k=>[k,Number.isFinite(p.protocol_box[k])?p.protocol_box[k]:null])):null,
                })),
                hover_candidates:(Array.isArray(observed?.hover_candidates)?observed.hover_candidates:[]).slice(0,4).map(c=>({
                  rect:Object.fromEntries(['left','top','width','height'].map(k=>[k,Number.isFinite(c?.rect?.[k])?c.rect[k]:null])),
                  ancestors:(Array.isArray(c?.ancestors)?c.ancestors:[]).slice(0,12).map(a=>Object.fromEntries(['tag','classes','display','visibility','opacity'].map(k=>
                    [k,typeof a?.[k]==='string'&&/^[A-Za-z0-9_. -]{0,160}$/.test(a[k])?a[k]:null]))),
                })),
                dialog_count:Number.isSafeInteger(observed?.dialog_count)&&observed.dialog_count>=0?observed.dialog_count:null,
                permission_panel_count:Number.isSafeInteger(observed?.permission_panel_count)&&observed.permission_panel_count>=0?observed.permission_panel_count:null,
                document_count:Number.isSafeInteger(observed?.document_count)?observed.document_count:null,
                popup_count:Number.isSafeInteger(observed?.popup_count)?observed.popup_count:null,
                panel_census_truncated:typeof observed?.panel_census_truncated==='boolean'?observed.panel_census_truncated:null,
                screenshot_stage:observed?.screenshot_stage==='AFTER_OPTIONAL_PANEL_OPEN'?observed.screenshot_stage:null,
                panel_census:(Array.isArray(observed?.panel_census)?observed.panel_census:[]).slice(0,16).map(p=>({
                  classes:typeof p?.classes==='string'&&/^[A-Za-z0-9_ -]{0,300}$/.test(p.classes)?p.classes:null,
                  markers:(Array.isArray(p?.markers)?p.markers:[]).filter(m=>['可见权限','谁可以看','可见范围','公开','私密','仅自己可见','所有人','部分可见'].includes(m)),
                })),
                text:typeof observed?.text==='string'?observed.text.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,2000):null,
                text_truncated:observed?.text_truncated===true,
                choices:(Array.isArray(observed?.choices)?observed.choices:[]).slice(0,12).map(c=>({
                  label:typeof c?.label==='string'?c.label.replace(/[\u0000-\u001f\u007f]/gu,' ').slice(0,150):null,checked:c?.checked===true,
                })),
                visibility_changed:false,publication_or_retry_permission:false,
              };
              inspection.visibility_screenshot_evidence=safeScreenshotReference(evidence.visibility_screenshot_evidence,hostStateRoot);
            }
          }
          // Status reads inspect management only; never open an upload page.
        } catch (error) {
          const rawCode = ownDataValue(error, "code");
          const message = ownDataValue(error, "message");
          let stack = null;
          // V8 exposes Error.stack through a lazy accessor. Read once, guard
          // failures, and never persist the string itself.
          try { if (error instanceof Error) stack = error.stack; } catch {}
          const diagnosticText = `${typeof message === "string" ? message : ""}\n${typeof stack === "string" ? stack : ""}`;
          const errorHints = ["TypeError", "SyntaxError", "ReferenceError", "EvalError", "SecurityError", "RangeError", "InvalidStateError", "NotSupportedError", "InvalidAccessError", "NotFoundError", "WrongDocumentError", "DataCloneError", "Maximum call stack size exceeded", "visible text census limit",
            "Illegal invocation", "is not a function", "Cannot read properties of null", "Cannot read properties of undefined",
            "Object couldn't be returned by value", "Execution context was destroyed", "Target closed", "Target page, context or browser has been closed",
            "Failed to execute", "Object reference chain is too long", "Converting circular structure", "Unexpected token", "Unexpected identifier",
            "CREATE_BODY", "CREATE_TITLE_FIELDS", "CREATE_DESCRIPTION_FIELDS", "CREATE_COVERS", "CREATE_FILE_INPUTS", "CREATE_DISCLOSURE", "CREATE_RESULT"]
            .filter(hint => diagnosticText.includes(hint));
          inspection = {
            read_completed: false,
            failed_stage: inspectionStage,
            code: SAFE_OPERATION_CODES.has(rawCode) ? rawCode : "DIRECT_PUBLISH_OPERATION_FAILED",
            failure_kind: /SyntaxError/.test(diagnosticText) ? "EXPRESSION_SYNTAX"
                : /ReferenceError|is not defined/.test(diagnosticText) ? "EXPRESSION_REFERENCE"
                  : /unsafe-eval|Content Security Policy|EvalError/.test(diagnosticText) ? "CSP_EVAL_BLOCKED"
                    : /TypeError|Illegal invocation/.test(diagnosticText) ? "EXPRESSION_TYPE"
                      : /No dialog is showing/.test(diagnosticText) ? "DIALOG_RACE"
                        : /context.*destroyed|Target.*closed/i.test(diagnosticText) ? "CONTEXT_LOST" : "UNCLASSIFIED",
            error_hints: errorHints,
            ...(rawCode==='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN'?{management_read:safeKuaishouManagementRead(error)}:{}),
            ...(rawCode==='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN'&&isRecord(ownDataValue(error,'managementDiagnostics'))?{
              management_diagnostics:(()=>{
                const d=ownDataValue(error,'managementDiagnostics'),out={};
                for(const key of ['root_count','total_result_count','list_count','visible_row_count'])out[key]=Number.isSafeInteger(d[key])&&d[key]>=0?d[key]:null;
                for(const key of ['filtered_empty_label','search_nonempty'])out[key]=d[key]===true;
                const safeClass=s=>typeof s==='string'&&/^[A-Za-z0-9_ -]{0,160}$/.test(s)?s:'[REDACTED]';
                out.root_children=(Array.isArray(d.root_children)?d.root_children:[]).slice(0,16).map(n=>({tag:/^[A-Z]{1,12}$/.test(n?.tag??'')?n.tag:null,
                  classes:safeClass(n?.classes),children:(Array.isArray(n?.children)?n.children:[]).slice(0,8).map(safeClass),
                  child_shapes:(Array.isArray(n?.child_shapes)?n.child_shapes:[]).slice(0,8).map(c=>({
                    tag:/^[A-Z]{1,12}$/.test(c?.tag??'')?c.tag:null,classes:safeClass(c?.classes),
                    ...Object.fromEntries(['child_count','text_length','interactive_count','media_count'].map(k=>[k,Number.isSafeInteger(c?.[k])&&c[k]>=0?c[k]:null])),
                    attribute_names:(Array.isArray(c?.attribute_names)?c.attribute_names:[]).filter(s=>typeof s==='string'&&/^[a-z0-9_-]{1,80}$/.test(s)).slice(0,24),
                  }))}));out.diagnostic_only=true;return out;
              })(),
              management_screenshot_evidence:safeScreenshotReference(ownDataValue(error,'managementScreenshot'),hostStateRoot),
              management_views:safeKuaishouManagementViews(ownDataValue(error,'managementViews'),hostStateRoot),
            }:{}),
            ...(rawCode === 'WECHAT_CREATE_SNAPSHOT_FAILED' && typeof ownDataValue(error, 'safeSnapshotErrorExcerpt') === 'string' ? {
              redacted_expression_error: /cookie|token|password|secret|authorization|api.?key/i.test(ownDataValue(error, 'safeSnapshotErrorExcerpt')) ? '[REDACTED_SENSITIVE_ERROR]' : ownDataValue(error, 'safeSnapshotErrorExcerpt').replace(/https?:[^\s]+/g,'[URL]').replace(/\/(?:Users|private|var|tmp)\/[^\s]+/g,'[PATH]').replace(/[A-Za-z0-9_+-]{20,}/g,'[OPAQUE]').replace(/[\r\n\t]/g,' ').slice(0,160),
            } : {}),
            error_words: (Array.isArray(ownDataValue(error, 'snapshotErrorWords')) ? ownDataValue(error, 'snapshotErrorWords') : (diagnosticText.match(/SAFEWORDS\[([A-Za-z_$ ]{0,600})\]/)?.[1] ?? '').split(' '))
              .filter(word => 'document body innerText createTreeWalker String normalize querySelectorAll getComputedStyle undefined null function is not defined Cannot read properties property get set getter access denied Permission permission Illegal invocation Invalid State The provided root must be Node execution context destroyed detached closed blocked a constructor Maximum call stack size exceeded too many parameters Unexpected token value source TrustedHTML trusted script object toString called incompatible receiver Protocol Argument expression Error Security Failed execute eval custom frame iterator isConnected Proxy proxy sandbox unsafe operation Unsupported unserializable integer number Symbol Symbol_toPrimitive convert primitive conversion string'.split(' ').includes(word)).slice(0,24),
            error_type: error instanceof SyntaxError ? "SyntaxError" : error instanceof ReferenceError ? "ReferenceError"
              : error instanceof TypeError ? "TypeError" : "Error",
            // Only fixed module basenames and line numbers leave the Host;
            // exception messages, URLs, HTML, credentials and paths do not.
            source_locations: typeof stack === "string"
              ? [...new Set(stack.match(/(?:wechat-channels|kuaishou|cdp-session)\.js:\d+:\d+/gu) ?? [])].slice(0, 6) : [],
            final_publication_verified: false,
          };
        }
        constrainModeStatusRead(inspection, platform, loaded.manifest.platforms?.[platform] ?? {}, clock());
        const receipt = {
          schema_version: "baishang-management-status-read.v1",
          ...(statusIntentId ? {intent_id:statusIntentId} : {}),
          status: inspection.read_completed ? (inspection.visible_result_status ?? (inspection.duplicate_found ? "MATCH_REQUIRES_REVIEW" : "MANAGEMENT_INSPECTED")) : "READ_UNCERTAIN",
          platform, package_id: loaded.manifest.package_id, manifest_path: loaded.relativePath,
          manifest_sha256: loaded.digest, source_video_sha256: video.sha256, inspection,
          ...(beforeFileRead?{original_execution:beforeFileRead.originalExecution}:{}),
          publication_mode: publicationModesForReceipt(loaded.manifest,[platform])[platform],
          compose_scope: await composeBindings.inspectScope({intent_id:'0'.repeat(64),package_id:loaded.manifest.package_id,
            source_video_sha256:video.sha256,platform}),
          observed_at: new Date(clock()).toISOString(), external_writes_performed: false,
          upload_attempted: false, submit_attempted: false,
        };
        await beforeFileRead?.assertCurrent();
        const persisted = await persistStatusReceipt(hostStateRoot, receipt);
        return { ...receipt, receipt_persisted: persisted.persisted, receipt: persisted };
      }
      if (!Array.isArray(adapter?.platforms) || !adapter.platforms.includes("douyin") ||
          typeof adapter.inspectUncertainUpload !== "function") {
        fail("PUBLISH_STATUS_READ_CAPABILITY_UNAVAILABLE", "Host未装配抖音只读截图/状态核验能力", 503);
      }
      const loaded = await taskInputManifest(input.manifestPath, internalToken);
      const [video, copySource] = await Promise.all([
        resolveManifestAsset(loaded, "douyin", "video"),
        resolveManifestAsset(loaded, "douyin", "copy"),
      ]);
      const copyText = copyAssetText(copySource,await readFile(copySource.path));
      const normalizedCopy = normalizeDirectCopy("douyin", copyText);
      const supplied = isRecord(loaded.manifest.platforms?.douyin) ? loaded.manifest.platforms.douyin : {};
      const account = typeof supplied.account === "string" && supplied.account
        ? supplied.account
        : DEFAULT_ACCOUNTS.douyin;
      const managementBinding = await latestDouyinManagementBinding(hostStateRoot, {
        manifestSha256: loaded.digest,
        sourceVideoSha256: video.sha256,
      });
      const inspectionRequest = {
        ...(statusIntentId ? {intentId:statusIntentId} : {}),
        platform: "douyin",
        origin: PLATFORM_ORIGINS.douyin,
        account,
        identityCheckMode: input.inspectExistingDraft===true||input.inspectAccountManagement===true?CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED:CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT,
        ...(input.inspectAccountManagement===true?{inspectAccountManagement:true}:{}),
        ...(input.inspectExistingDraft===true?{inspectExistingDraft:true}:{}),
        candidate: {
          assetSha256: video.sha256,
          workMatch: normalizedCopy.workMatch,
          ...(normalizedCopy.searchQuery ? { searchQuery: normalizedCopy.searchQuery } : {}),
          ...(managementBinding === null ? {} : { managementBinding }),
        },
      };
      const inspectionAttemptCount = 1;
      const rawInspection = await adapter.inspectUncertainUpload(inspectionRequest);
      const inspection = safeStatusInspection(rawInspection, hostStateRoot);
      const accountManagementOnly = input.inspectAccountManagement === true;
      const accountReadModeVerified = rawInspection?.evidence?.inspection_scope === 'ACCOUNT_MANAGEMENT_ONLY' &&
        rawInspection.evidence.identity_check_mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
      const accountVerified = accountReadModeVerified && rawInspection.evidence.account_verified === true;
      const verifiedAccountManagement = accountVerified && rawInspection.evidence.complete === true &&
        rawInspection.evidence.management_matching_rows === 1;
      const visibleEvidence = (!accountManagementOnly || verifiedAccountManagement) &&
        rawInspection?.evidence?.session_verified === true && rawInspection?.evidence?.operator_verified === true
        ? validateVisibleManagementEvidence(rawInspection?.visibleManagementEvidence,
          {platform:'douyin',workMatchText:normalizedCopy.workMatch.text,source:'STATUS_READ',now:clock()}) : null;
      inspection.management_visible_evidence = visibleEvidence;
      let resolvedStatus = visibleEvidenceStatus(visibleEvidence) ??
        (accountManagementOnly ? 'UNRESOLVED' : statusFromInspection(inspection, managementBinding));
      if (accountManagementOnly) {
        // Missing upload/draft observations can never become absence or retry proof.
        inspection.scope = 'ACCOUNT_MANAGEMENT_ONLY';
        inspection.account_row_binding = visibleEvidence ? 'SEQUENTIAL_SAME_CALL' : 'NOT_VERIFIED';
        inspection.evidence = Object.fromEntries(Object.entries(inspection.evidence).filter(([key]) => [
          'complete', 'session_verified', 'operator_verified', 'management_matching_rows',
          'inspection_failures', 'observed_page_urls', 'screenshot_digests', 'screenshot_evidence',
        ].includes(key)));
        inspection.evidence.schema_version = 'douyin-account-management-read.v1';
        inspection.evidence.identity_check_mode = accountReadModeVerified ? CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED : 'UNKNOWN';
        inspection.evidence.account_verified = accountVerified;
        inspection.upload_observation = 'NOT_OBSERVED';
        inspection.compose_observation = 'NOT_OBSERVED';
        inspection.existing_draft_observation = 'NOT_OBSERVED';
        inspection.publication_or_retry_permission = false;
        inspection.decision = visibleEvidence ? 'REMOTE_EFFECT_PRESENT' : 'UNRESOLVED';
        inspection.recovery_state = visibleEvidence ? 'MANAGEMENT_EFFECT_PRESENT' : 'UNRESOLVED';
        inspection.remote_effect = visibleEvidence ? 'PRESENT' : 'UNKNOWN';
      }
      inspection.final_publication_verified = resolvedStatus === 'PUBLISHED_VERIFIED';
      constrainModeStatusRead(inspection, 'douyin', supplied, clock());
      if (restrictedPublicationMode('douyin', supplied) && resolvedStatus === 'PUBLISHED_VERIFIED') resolvedStatus = 'SUBMITTED_PRESENT';
      const observedAt = new Date(clock()).toISOString();
      const receipt = {
        schema_version: PUBLISH_STATUS_READ_RECEIPT_SCHEMA,
        ...(statusIntentId ? {intent_id:statusIntentId} : {}),
        status: resolvedStatus,
        platform: "douyin",
        package_id: loaded.manifest.package_id,
        manifest_path: loaded.relativePath,
        manifest_sha256: loaded.digest,
        source_video_sha256: video.sha256,
        management_binding_available: managementBinding !== null,
        publication_mode: publicationModesForReceipt(loaded.manifest,['douyin']).douyin,
        compose_scope: await composeBindings.inspectScope({intent_id:'0'.repeat(64),package_id:loaded.manifest.package_id,
          source_video_sha256:video.sha256,platform:'douyin'}),
        inspection_attempt_count: inspectionAttemptCount,
        inspection,
        observed_at: observedAt,
        external_writes_performed: false,
        upload_attempted: false,
        submit_attempted: false,
      };
      const persisted = await persistStatusReceipt(hostStateRoot, receipt);
      return { ...receipt, receipt_persisted: persisted.persisted, receipt: persisted };
    },
    async resumeCompose(input, authority, internalToken = null) {
      input=await platformPageInput(input,internalToken);
      const planContext = planContextFromAuthority(authority);
      if (planContext && HEX64.test(ownDataValue(input, 'intentId') ?? ''))
        assertStoredPlan(planContext, await taskReceipt(input.intentId));
      if(Object.hasOwn(input??{},'retireFailedUpload')) {
        const args=exactPlainObject(input,['manifestPath','platform','intentId','retireFailedUpload']);
        const auth=exactPlainObject(authority,['humanMessageId','turn','authorizationText','capturedAt']);
        if(!args||args.platform!=='douyin'||args.retireFailedUpload!==true||!HEX64.test(args.intentId??'')||
            typeof args.manifestPath!=='string'||!auth||typeof auth.humanMessageId!=='string'||!auth.humanMessageId||!Number.isSafeInteger(auth.turn)||
            !Number.isFinite(Date.parse(auth.capturedAt)))
          fail('FAILED_UPLOAD_RETIRE_AUTHORITY_INVALID','需要当前任务指令以收口失败上传页',409);
        assertPublishContinuationScope(authority,args);
        const loaded=await taskInputManifest(args.manifestPath, internalToken);
        const video=await resolveManifestAsset(loaded, 'douyin', 'video');
        const stored=await composeBindings.loadByIntentPlatform({intent_id:args.intentId,platform:'douyin'});
        if(stored.owner.package_id!==loaded.manifest.package_id||stored.owner.source_video_sha256!==video.sha256||
            stored.owner.origin!==PLATFORM_ORIGINS.douyin||stored.owner.upload_idempotency_key!==`${args.intentId}:douyin:upload`||
            stored.state.state!=='FILE_BOUND'||stored.state.revision!==1||stored.state.submit_attempt_count!==0||stored.prepared_state!==null)
          fail('FAILED_UPLOAD_RETIRE_BINDING_INVALID','仅同包同源且从未准备/提交的原FILE_BOUND页可以收口',409);
        const adapter=typeof adapterOrGetter==='function'?await adapterOrGetter():adapterOrGetter;
        if(typeof adapter?.retireFailedUpload!=='function')fail('FAILED_UPLOAD_RETIRE_UNAVAILABLE','Host缺少失败页收口能力',503);
        await admitPageAction(args.intentId,'douyin');
        const id=bytesDigest(Buffer.from('douyin-failed-upload-retirement-once:'+args.intentId));
        const claim=await claimResumeAuthority(hostStateRoot,id,{schema_version:'douyin-failed-upload-retirement-claim.v1',
          intent_id:args.intentId,human_message_id:auth.humanMessageId,manifest_sha256:loaded.digest,source_video_sha256:video.sha256});
        // Share the pre-compose mutation reservation: retirement cannot race
        // an ordinary FILE_BOUND resume into filling copy or selecting covers.
        await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from('douyin-bound-copy-cover:'+args.intentId)),{
          schema_version:'douyin-failed-upload-retirement-reservation.v1',intent_id:args.intentId});
        let proof=null;
        const terminal=await composeBindings.retireFailedFileBound(bindingInputFromOwner(stored.owner),{
          expected_revision:1,video_file_binding_sha256:stored.state.video_file_binding_sha256,
          closeVerifiedFailure:async()=>{
            const result=await adapter.retireFailedUpload({platform:'douyin',origin:PLATFORM_ORIGINS.douyin,
              composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
              workText:loaded.manifest.package_id,beforeClose:async evidence=>{
                const screenshot=safeScreenshotReference(evidence?.screenshot_evidence,hostStateRoot);
                if(!screenshot||!Array.isArray(evidence.samples)||evidence.samples.length!==2||evidence.samples.some(s=>
                  s.failure_region_count!==1||s.video_count!==0||s.selected_video_count!==0||s.activity!=='INACTIVE'||s.copy_empty!==true))
                  fail('FAILED_UPLOAD_RETIRE_PROOF_INVALID','失败页证据不完整',409);
                proof=await persistResumeReceipt(hostStateRoot,id+'-proof',{schema_version:'douyin-failed-upload-retirement-proof.v1',
                  intent_id:args.intentId,manifest_sha256:loaded.digest,source_video_sha256:video.sha256,
                  samples:evidence.samples,screenshot_evidence:screenshot,observed_at:new Date(clock()).toISOString(),
                  historical_outcome_unchanged:true,publication_or_retry_permission:false});
                if(!proof.persisted)fail('FAILED_UPLOAD_RETIRE_PROOF_NOT_PERSISTED','收口证据未固定',409);
                const handle=await open(proof.path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
                try{await handle.sync();}finally{await handle.close();}
                const directory=await open(dirname(proof.path),fsConstants.O_RDONLY);
                try{await directory.sync();}finally{await directory.close();}
              }});
            return proof?.persisted===true&&result?.closed===true&&result.upload_attempted===false&&result.submit_attempted===false;
          }});
        const result={schema_version:'douyin-failed-upload-retirement-receipt.v1',status:'FAILED_UPLOAD_RETIRED',
          intent_id:args.intentId,platform:'douyin',state:terminal.state.state,revision:terminal.state.revision,
          submit_attempt_count:0,page_closed:true,proof,claim,historical_outcome_unchanged:true,
          upload_attempted:false,submit_attempted:false,automatic_retry_performed:false,publication_or_retry_permission:false};
        return {...result,receipt:await persistResumeReceipt(hostStateRoot,id,result)};
      }
      if(Object.hasOwn(input??{},'coverAction'))return openCoverUploadChooser(input,authority);
      const normalizedInput = exactPlainObject(input, Object.hasOwn(input??{},'confirmUploadedCover')&&!Object.hasOwn(input??{},'priorResumeId') ? ['manifestPath','platform','intentId','confirmUploadedCover'] : Object.hasOwn(input??{},'confirmVisibleCovers') ? ['manifestPath','platform','intentId','confirmVisibleCovers'] : Object.hasOwn(input??{},'priorResumeId')
        ? (Object.hasOwn(input??{},'preservePortrait') ? ['manifestPath','platform','intentId','priorResumeId','preservePortrait'] : Object.hasOwn(input??{},'confirmUploadedCover') ? ['manifestPath','platform','intentId','priorResumeId','confirmUploadedCover'] : Object.hasOwn(input??{},'rebindCover') ? ["manifestPath","platform","intentId","priorResumeId","rebindCover"] : ["manifestPath","platform","intentId","priorResumeId"]) : Object.hasOwn(input??{},'finishCover')
          ? ['manifestPath','platform','intentId','finishCover'] : Object.hasOwn(input??{},'finalizeAppliedCover')
            ? ['manifestPath','platform','intentId','finalizeAppliedCover'] : Object.hasOwn(input??{},'repairCoverTab')
              ? ['manifestPath','platform','intentId','repairCoverTab'] : ["manifestPath", "platform", "intentId"]);
      if (normalizedInput === null || typeof normalizedInput.manifestPath !== "string" ||
          !Object.hasOwn(PLATFORM_ORIGINS, normalizedInput.platform) ||
          !HEX64.test(normalizedInput.intentId ?? "") ||
          (Object.hasOwn(normalizedInput,'priorResumeId') && !HEX64.test(normalizedInput.priorResumeId??'')) ||
          (Object.hasOwn(normalizedInput,'confirmVisibleCovers') && (normalizedInput.confirmVisibleCovers!==true || normalizedInput.platform!=='douyin')) ||
          (Object.hasOwn(normalizedInput,'preservePortrait') && (normalizedInput.preservePortrait!==true || normalizedInput.platform!=='douyin')) ||
          (Object.hasOwn(normalizedInput,'rebindCover') && (normalizedInput.rebindCover!==true || normalizedInput.platform!=='kuaishou')) ||
          (Object.hasOwn(normalizedInput,'confirmUploadedCover') && (normalizedInput.confirmUploadedCover!==true || normalizedInput.platform!=='kuaishou')) ||
          (Object.hasOwn(normalizedInput,'repairCoverTab') && (normalizedInput.repairCoverTab!==true || normalizedInput.platform!=='kuaishou')) ||
          (Object.hasOwn(normalizedInput,'finishCover') && normalizedInput.finishCover!==true) ||
          (Object.hasOwn(normalizedInput,'finalizeAppliedCover') && normalizedInput.finalizeAppliedCover!==true)) {
        fail("DIRECT_PUBLISH_RESUME_BINDING_INVALID", "恢复只允许manifestPath/platform/intentId的精确绑定", 400);
      }
      const normalizedAuthority = exactPlainObject(
        authority,
        ["humanMessageId", "turn", "authorizationText", "capturedAt", ...(planContext ? ['planContext','assertActivePlan'] : [])],
      );
      if (normalizedAuthority === null || typeof normalizedAuthority.humanMessageId !== "string" ||
          !normalizedAuthority.humanMessageId || !Number.isSafeInteger(normalizedAuthority.turn) ||
          typeof normalizedAuthority.capturedAt !== "string" ||
          !Number.isFinite(Date.parse(normalizedAuthority.capturedAt))) {
        fail("DIRECT_PUBLISH_RESUME_AUTHORITY_INVALID", "缺少已确认发布任务的来源绑定（Host 内部错误）", 409);
      }
      const dialogue = assertPublishContinuationScope(authority, normalizedInput);

      const adapter = typeof adapterOrGetter === "function" ? await adapterOrGetter() : adapterOrGetter;
      if (!Array.isArray(adapter?.platforms) || !adapter.platforms.includes(normalizedInput.platform) ||
          typeof adapter.resumeCompose !== "function" || typeof adapter.submit !== "function") {
        fail("DIRECT_PUBLISH_RESUME_ADAPTER_UNAVAILABLE", "Host未装配目标平台的原页面恢复适配器", 503);
      }

      let stored;
      try {
        stored = await composeBindings.loadByIntentPlatform({
          intent_id: normalizedInput.intentId,
          platform: normalizedInput.platform,
        });
      } catch (error) {
        if(error instanceof ComposePageBindingError&&error.code==='COMPOSE_PAGE_BINDING_NOT_FOUND'&&
          normalizedInput.platform==='douyin'&&dialogue.acceptPreview===true&&Object.keys(normalizedInput).length===3&&
          typeof adapter.inspectOrphanCompose==='function') {
          const loaded=await taskInputManifest(normalizedInput.manifestPath, internalToken);
          const video=await resolveManifestAsset(loaded, 'douyin', 'video');
          const path=join(await realpath(hostStateRoot),'direct-human-receipts',normalizedInput.intentId+'.json');
          if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','原任务回执不允许链接',409);
          const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
          try{const stat=await handle.stat();if(!stat.isFile()||stat.size>262144)throw Error('invalid receipt');bytes=await handle.readFile();}finally{await handle.close();}
          const prior=JSON.parse(bytes),result=prior.results?.douyin;
          if(prior.schema_version!==DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA||prior.intent_id!==normalizedInput.intentId||
            prior.package_id!==loaded.manifest.package_id||prior.manifest_sha256!==loaded.digest||prior.source_video_sha256!==video.sha256||
            !prior.requested_platforms?.includes('douyin')||result?.phase!=='UPLOAD'||
            !['DOUYIN_UPLOAD_PAGE_AMBIGUOUS','DOUYIN_UPLOAD_SURFACE_NOT_CLEAN'].includes(result?.code)||
            result?.external_effect!=='NOT_APPLIED'||result?.submit_attempted!==false)
            fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','仅采用原任务因已有编辑页而零写拒绝的页面，保留其他任务',409);
          const copy=await resolveManifestAsset(loaded, 'douyin', 'copy');
          const normalizedCopy=normalizeDirectCopy('douyin',new TextDecoder('utf-8',{fatal:true}).decode(await readFile(copy.path)));
          const proof=await adapter.inspectOrphanCompose({platform:'douyin',origin:PLATFORM_ORIGINS.douyin,
            intentId:normalizedInput.intentId,sourceVideoSha256:video.sha256,workText:normalizedCopy.workMatch.text,acceptVisiblePreview:true});
          const descriptor=exactPlainObject(proof?.descriptor,COMPOSE_DESCRIPTOR_KEYS);
          if(!descriptor||descriptor.origin!==PLATFORM_ORIGINS.douyin||descriptor.path!=='/creator-micro/content/post/video'||
            proof?.scope!=='HUMAN_ACCEPTED_VISIBLE_PREVIEW'||proof.byte_identity_verified!==false||proof.external_writes_performed!==false||
            !HEX64.test(proof.preview_sha256??'')||!proof.screenshot_evidence)
            fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','真实编辑页的预览采用证据无效',409);
          // Append a new association under the existing CAS scope lock. Never
          // delete old owners or manufacture FileList/source-byte evidence.
          const lifecycle=createComposePageLifecycle({store:composeBindings,intentId:normalizedInput.intentId,
            packageId:loaded.manifest.package_id,sourceVideoSha256:video.sha256,platform:'douyin'});
          const adoption=await persistResumeReceipt(hostStateRoot,canonicalDigest({kind:'douyin-existing-compose-adoption',
            intent:normalizedInput.intentId,message:normalizedAuthority.humanMessageId,descriptor}),{
            schema_version:'douyin-existing-compose-adoption.v1',intent_id:normalizedInput.intentId,package_id:loaded.manifest.package_id,
            manifest_sha256:loaded.digest,source_video_sha256:video.sha256,prior_receipt_sha256:bytesDigest(bytes),
            human_message_id:normalizedAuthority.humanMessageId,proof,upload_attempted:false,submit_attempted:false});
          if(!adoption.persisted)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','原页采用记录未能保存',409);
          await lifecycle.api.recordOwned(descriptor);stored=lifecycle.current();
        } else if (error instanceof ComposePageBindingError) {
          fail("DIRECT_PUBLISH_RESUME_BINDING_INVALID", "未找到唯一且完整的原intent/platform页面归属", 409);
        } else throw error;
      }
      const copyRevision=internalToken?.token===taskSubsetToken?internalToken.copyRevision:null;
      if(copyRevision)await copyRevision.assertCurrent();
      let continueCover=normalizedInput.platform==='wechat_channels' && stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND &&
        stored.state.submit_attempt_count===0 && stored.prepared_state===null && HEX64.test(stored.state.video_file_binding_sha256??'') &&
        HEX64.test(normalizedInput.priorResumeId??'') && typeof adapter.completeBoundCompose==='function';
      const automaticUiContinuation=!copyRevision && !dialogue.legacy && Object.keys(normalizedInput).length===3;
      let automaticCoverDialogClosed=false, selectFirstCover=false, directCoverProof=null, boundComposeGuide=false;
      const inspectAutomaticCover=!copyRevision && automaticUiContinuation && ['wechat_channels','kuaishou'].includes(normalizedInput.platform) &&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND && stored.state.submit_attempt_count===0 &&
        stored.prepared_state===null && HEX64.test(stored.state.video_file_binding_sha256??'') &&
        typeof adapter.completeBoundCompose==='function' && typeof adapter.inspectBoundCompose==='function';
      if(inspectAutomaticCover) {
        // Inspect only the original target. This selects a continuation path;
        // the adapter still rechecks the current UI immediately before acting.
        const coverLoaded=await taskInputManifest(normalizedInput.manifestPath, internalToken);
        if(normalizedInput.platform==='wechat_channels')await assertCopyWithinLimits(coverLoaded,['wechat_channels'],copyLimits);
        const coverVideo=await resolveManifestAsset(coverLoaded,normalizedInput.platform,'video');
        if(stored.owner.package_id!==coverLoaded.manifest.package_id || stored.owner.source_video_sha256!==coverVideo.sha256 ||
          stored.owner.platform!==normalizedInput.platform || stored.owner.origin!==PLATFORM_ORIGINS[normalizedInput.platform] ||
          stored.owner.upload_idempotency_key!==`${normalizedInput.intentId}:${normalizedInput.platform}:upload`)
          fail('DIRECT_PUBLISH_RESUME_SOURCE_DRIFT','当前素材与原页面归属不一致',409);
        const inspected=await adapter.inspectBoundCompose({platform:normalizedInput.platform,origin:stored.owner.origin,
          composePageBinding:{target_id:stored.owner.target_id,origin:stored.owner.origin,path:stored.owner.path},
          inspectCoverContinuation:true,sourceVideo:{sha256:coverVideo.sha256,byteSize:coverVideo.size}});
        if(inspected?.bound_page_verified!==true)
          fail('DIRECT_PUBLISH_RESUME_COVER_STATE_UNCERTAIN','原页封面状态尚未读清，保留当前页面',409);
        const coverState=inspected.cover_resume_state;
        if (normalizedInput.platform==='kuaishou' && inspected.compose_guide===true && coverState?.dialog_count===0 && stored.state.revision===1) {
          const previous=await taskReceipt(normalizedInput.intentId), original=previous?.results?.kuaishou;
          boundComposeGuide=previous?.manifest_sha256===coverLoaded.digest && previous.package_id===coverLoaded.manifest.package_id
            && previous.source_video_sha256===coverVideo.sha256 && previous.staging_retained===true && previous.submit_attempted===false
            && original?.phase==='UPLOAD' && original.code==='KUAISHOU_UPLOAD_CALL_UNCERTAIN' && original.upload_attempt_count===1
            && original.submit_attempted===false;
        }
        if(coverState!==undefined && coverState!==null) {
          const open=coverState.stable===true && coverState.dialog_open===true && coverState.dialog_count===1;
          automaticCoverDialogClosed=coverState.stable===true && coverState.dialog_open===false && coverState.dialog_count===0 &&
            coverState.applied_preview_count===1 && HEX64.test(coverState.applied_preview_sha256??'');
          if(automaticCoverDialogClosed && normalizedInput.platform==='wechat_channels' &&
            !await loadBoundCoverCrop(hostStateRoot,{intentId:normalizedInput.intentId,
              manifestSha256:coverLoaded.digest,sourceVideoSha256:coverVideo.sha256}))
          {
            automaticCoverDialogClosed=false;continueCover=true;
            directCoverProof={kind:'COVER_OPENER',direct_receipt_sha256:await fileDigest(join(hostStateRoot,'direct-human-receipts',normalizedInput.intentId+'.json')),claim:null};
          }
          if(open && normalizedInput.platform==='wechat_channels' && coverState.empty_upload?.verified===true && coverState.empty_upload.dialog_count===1 &&
            coverState.empty_upload.image_input_count===1 && coverState.empty_upload.selected_file_count===0 && coverState.empty_upload.uploaded_image_count===0) {
            const previous=await taskReceipt(normalizedInput.intentId),r=previous?.results?.wechat_channels;
            const executor=previous?.task_child?.executor_revision;
            // r14 is the audited historical implementation: both occurrences of
            // this error precede cover setFile. New task receipts bind this code.
            if(r?.code==='WECHAT_COVER_DIALOG_UNCERTAIN') {
              if(previous.package_id!==coverLoaded.manifest.package_id || previous.manifest_sha256!==coverLoaded.digest ||
                previous.source_video_sha256!==coverVideo.sha256 || previous.requested_platforms?.length!==1 ||
                previous.requested_platforms[0]!=='wechat_channels' || previous.submit_attempted!==false ||
                r.phase!=='UPLOAD' || r.status!=='UNCERTAIN' || r.external_effect!=='UNKNOWN' ||
                r.upload_attempt_count!==1 || r.upload_attempted!==true || r.submit_attempted!==false ||
                stored.state.revision!==1 ||
                !['df18d50940bb0ded5df9cd1a3976e0be77bd9063fb62775fc2a0f750c9ed4b66',await recoveryRevision()].includes(executor))
                fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','原封面入口失败回执不满足首次选图边界',409);
              const claimPath=join(hostStateRoot,'direct-human-resume-claims',bytesDigest(Buffer.from('wechat-first-cover-selection:'+normalizedInput.intentId))+'.json');
              if(await lstat(claimPath).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))
                fail('DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED','原封面首次选图已消费，不能因空输入再次选图',409);
              selectFirstCover=true;
              directCoverProof={kind:'WECHAT_DIRECT_OPENER_FIRST_COVER',direct_receipt_sha256:await fileDigest(join(hostStateRoot,'direct-human-receipts',normalizedInput.intentId+'.json')),
                original_executor_revision:executor,owner_target:stored.owner.target_id,original_revision:1,empty_upload:coverState.empty_upload,claim:null};
            }
          }
          if(!open&&!automaticCoverDialogClosed&&!continueCover)
            fail('DIRECT_PUBLISH_RESUME_COVER_STATE_UNCERTAIN','原页封面弹窗或已应用预览不唯一、尚不稳定，保留当前页面',409);
        }
      }
      const confirmedWechatPrepared=normalizedInput.platform==='wechat_channels' &&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.PREPARED && stored.state.submit_attempt_count===0 &&
        stored.prepared_state?.schema_version===WECHAT_CONFIRMED_RESUME_STATE_SCHEMA;
      let finishExisting=!selectFirstCover && !continueCover && (normalizedInput.finishCover===true || automaticUiContinuation&&!automaticCoverDialogClosed) && normalizedInput.platform==='wechat_channels' &&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND && stored.state.submit_attempt_count===0 && stored.prepared_state===null &&
        HEX64.test(stored.state.video_file_binding_sha256??'') && typeof adapter.completeBoundCompose==='function';
      if(Object.hasOwn(normalizedInput,'finishCover')&&!finishExisting&&!confirmedWechatPrepared&&normalizedInput.platform!=='douyin') fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','封面继续只允许未提交的原页',409);
      const finalizeApplied=(normalizedInput.finalizeAppliedCover===true || automaticCoverDialogClosed) && normalizedInput.platform==='wechat_channels' &&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND && stored.state.submit_attempt_count===0 && stored.prepared_state===null &&
        HEX64.test(stored.state.video_file_binding_sha256??'') && typeof adapter.completeBoundCompose==='function';
      const continueDouyinOwned=normalizedInput.platform==='douyin'&&dialogue.acceptPreview&&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.OWNED&&stored.state.revision===0&&
        stored.state.submit_attempt_count===0&&stored.prepared_state===null&&stored.state.video_file_binding_sha256===null&&
        typeof adapter.completeBoundCompose==='function';
      const continueDouyin=continueDouyinOwned || normalizedInput.platform==='douyin'&&stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND&&
        stored.state.revision===1&&stored.state.submit_attempt_count===0&&stored.prepared_state===null&&
        HEX64.test(stored.state.video_file_binding_sha256??'')&&typeof adapter.completeBoundCompose==='function';
      const acceptHumanPreview=dialogue.legacy ? dialogue.acceptPreview : normalizedInput.platform==='douyin'&&continueDouyin&&dialogue.acceptPreview;
      const finalizeDouyin=acceptHumanPreview&&continueDouyin&&normalizedInput.finalizeAppliedCover===true;
      const finalizeKuaishou=!boundComposeGuide&&normalizedInput.platform==='kuaishou'&&(normalizedInput.finalizeAppliedCover===true||automaticCoverDialogClosed)&&(dialogue.acceptPreview||automaticCoverDialogClosed)&&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND&&stored.state.revision===1&&stored.state.submit_attempt_count===0&&
        stored.prepared_state===null&&HEX64.test(stored.state.video_file_binding_sha256??'')&&typeof adapter.completeBoundCompose==='function';
      if(Object.hasOwn(normalizedInput,'finalizeAppliedCover')&&!finalizeApplied&&!finalizeDouyin&&!finalizeKuaishou&&!confirmedWechatPrepared)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','已应用封面继续仅限未提交的原页，并使用已接受的可见预览',409);
      const confirmVisibleCovers=acceptHumanPreview&&continueDouyin&&normalizedInput.confirmVisibleCovers===true;
      if(Object.hasOwn(normalizedInput,'confirmVisibleCovers')&&!confirmVisibleCovers)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','保存现有双封面只允许人工预览验收的原抖音FILE_BOUND任务',409);
      const preserveDouyinPortrait=acceptHumanPreview&&continueDouyin&&normalizedInput.preservePortrait===true&&HEX64.test(normalizedInput.priorResumeId??'');
      if(Object.hasOwn(normalizedInput,'preservePortrait')&&!preserveDouyinPortrait)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','保留竖封面只允许预览验收后的抖音原页',409);
      const finishDouyinEditor=acceptHumanPreview&&continueDouyin&&normalizedInput.finishCover===true;
      if(normalizedInput.platform==='douyin'&&Object.hasOwn(normalizedInput,'finishCover')&&!finishDouyinEditor)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','抖音双封面续接要求原FILE_BOUND和人工预览验收命令',409);
      const repairDouyinEntry=acceptHumanPreview&&continueDouyin&&!preserveDouyinPortrait&&HEX64.test(normalizedInput.priorResumeId??'');
      if(acceptHumanPreview&&(!continueDouyin||!([3,4].includes(Object.keys(normalizedInput).length)||preserveDouyinPortrait)))
        fail('DIRECT_PUBLISH_PREVIEW_ACCEPTANCE_SCOPE','预览页验收只用于抖音原FILE_BOUND且从未提交的任务，不重传视频',409);
      const continueKuaishou=normalizedInput.platform==='kuaishou'&&stored.state.state===COMPOSE_PAGE_BINDING_STATES.OWNED&&stored.state.revision===0&&
        stored.state.submit_attempt_count===0&&stored.prepared_state===null&&stored.state.video_file_binding_sha256===null&&typeof adapter.completeBoundCompose==='function';
      const continueKuaishouCover=normalizedInput.platform==='kuaishou'&&stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND&&stored.state.revision===1&&
        stored.state.submit_attempt_count===0&&stored.prepared_state===null&&HEX64.test(stored.state.video_file_binding_sha256??'')&&HEX64.test(normalizedInput.priorResumeId??'')&&typeof adapter.completeBoundCompose==='function';
      const rebindKuaishouCover=continueKuaishouCover&&normalizedInput.rebindCover===true;
      const confirmDirectKuaishouCover=!boundComposeGuide&&normalizedInput.platform==='kuaishou'&&(normalizedInput.confirmUploadedCover===true||automaticUiContinuation&&!automaticCoverDialogClosed)&&
        !Object.hasOwn(normalizedInput,'priorResumeId')&&stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND&&
        stored.state.revision===1&&stored.state.submit_attempt_count===0&&stored.prepared_state===null&&
        HEX64.test(stored.state.video_file_binding_sha256??'')&&typeof adapter.completeBoundCompose==='function';
      const confirmKuaishouCover=confirmDirectKuaishouCover||continueKuaishouCover&&normalizedInput.confirmUploadedCover===true;
      if(Object.hasOwn(normalizedInput,'confirmUploadedCover')&&!confirmKuaishouCover)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','已有封面确认只允许快手未提交的FILE_BOUND原页',409);
      const repairKuaishouTab=normalizedInput.repairCoverTab===true&&normalizedInput.platform==='kuaishou'&&
        stored.state.state===COMPOSE_PAGE_BINDING_STATES.FILE_BOUND&&stored.state.revision===1&&stored.state.submit_attempt_count===0&&
        stored.prepared_state===null&&HEX64.test(stored.state.video_file_binding_sha256??'')&&typeof adapter.completeBoundCompose==='function';
      if(Object.hasOwn(normalizedInput,'repairCoverTab')&&!repairKuaishouTab)fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','页签修复只允许未提交的快手FILE_BOUND原页',409);
      if(Object.hasOwn(normalizedInput,'rebindCover')&&!rebindKuaishouCover) fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','封面重绑只允许快手未提交的FILE_BOUND原页',409);
      const continueOwned = boundComposeGuide || (copyRevision && stored.prepared_state===null) || selectFirstCover || finalizeKuaishou || confirmDirectKuaishouCover || repairKuaishouTab || continueKuaishouCover || continueKuaishou || continueDouyin || finalizeApplied || finishExisting || continueCover || (normalizedInput.platform==='wechat_channels' && stored.state.state===COMPOSE_PAGE_BINDING_STATES.OWNED &&
        stored.state.submit_attempt_count===0 && stored.prepared_state===null && stored.state.video_file_binding_sha256===null &&
        typeof adapter.completeBoundCompose==='function');
      if(Object.hasOwn(normalizedInput,'priorResumeId')&&!continueCover&&!continueKuaishouCover&&!repairDouyinEntry&&!preserveDouyinPortrait) fail('DIRECT_PUBLISH_RESUME_STATE_INVALID','priorResumeId只允许封面前的精确FILE_BOUND继续',409);
      if (!continueOwned && (stored.state.state !== COMPOSE_PAGE_BINDING_STATES.PREPARED ||
          stored.state.submit_attempt_count !== 0 || stored.prepared_state === null ||
          !HEX64.test(stored.state.video_file_binding_sha256 ?? ""))) {
        fail(
          stored.state.submit_attempt_count === 1
            ? "DIRECT_PUBLISH_RESUME_SUBMIT_ALREADY_CLAIMED"
            : "DIRECT_PUBLISH_RESUME_STATE_INVALID",
          "恢复要求PREPARED且未消费的唯一submit机会",
          409,
        );
      }

      const loaded = await taskInputManifest(normalizedInput.manifestPath, internalToken);
      const platform = normalizedInput.platform;
      const publicationMode = normalizePublicationMode(platform, loaded.manifest.platforms?.[platform] ?? {});
      const original = await taskReceipt(normalizedInput.intentId).catch(error => {
        if (restrictedPublicationMode(platform, publicationMode)) throw error;
        return null; // Optional follow-up binding must not introduce a publish gate.
      });
      if (restrictedPublicationMode(platform,publicationMode)) {
        if (!original || !Array.isArray(original.requested_platforms) || !original.requested_platforms.includes(platform) ||
            !original.requested_publication_modes?.[platform])
          fail('PUBLICATION_MODE_MISMATCH','原 intent 缺少当前平台的私密/定时冻结回执，不能迁移旧页面模式',409);
        assertHistoricalPublicationModes(original,loaded.manifest,[platform]);
      }
      const sourceVideo = await resolveManifestAsset(loaded, platform, "video");
      const expectedUploadKey = `${normalizedInput.intentId}:${platform}:upload`;
      if (stored.owner.package_id !== loaded.manifest.package_id ||
          stored.owner.source_video_sha256 !== sourceVideo.sha256 || stored.owner.platform !== platform ||
          stored.owner.origin !== PLATFORM_ORIGINS[platform] ||
          stored.owner.upload_idempotency_key !== expectedUploadKey) {
        fail("DIRECT_PUBLISH_RESUME_SOURCE_DRIFT", "当前manifest/package/视频字节与原页面归属不一致", 409);
      }

      const confirmedAccount=verifiedApprovalOf(authority)?.resumeAccount??null;
      if(confirmedAccount && (confirmedAccount.schema_version!=='baishang-confirmed-resume-account.v1' ||
        confirmedAccount.intent_id!==normalizedInput.intentId || confirmedAccount.platform!==platform ||
        confirmedAccount.package_id!==loaded.manifest.package_id || confirmedAccount.manifest_sha256!==loaded.digest ||
        confirmedAccount.source_video_sha256!==sourceVideo.sha256 ||
        ((platform!=='kuaishou'||loaded.manifest.session_id!==undefined)&&confirmedAccount.session_id!==loaded.manifest.session_id)))
        fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','当前确认账号与原页面作品绑定不一致',409);

      // Capture before any mutation. The flat resume receipt can carry only a
      // proven original child; never perform a new binding read after submit.
      let followupChild = null;
      const child = original?.task_child;
      if (child && HEX64.test(child.root_id ?? '') && [1, 2, 3].includes(child.attempt) &&
          child.intent_id === normalizedInput.intentId && child.platform === platform &&
          original.requested_platforms?.includes(platform) && original.manifest_path === loaded.relativePath &&
          child.manifest_path === loaded.relativePath && child.manifest_sha256 === loaded.digest && original.manifest_sha256 === loaded.digest &&
          child.package_id === loaded.manifest.package_id && original.package_id === loaded.manifest.package_id &&
          child.source_video_sha256 === sourceVideo.sha256 && original.source_video_sha256 === sourceVideo.sha256) {
        try {
          const recorded = await taskChild(child.root_id, platform, child.attempt);
          if (recorded && canonicalDigest(recorded) === canonicalDigest(child)) followupChild = child;
        } catch { /* Missing proof leaves follow-up uncertain; it grants no write. */ }
      }

      if(copyRevision && original?.task_child && canonicalDigest(original.task_child)===copyRevision.proof.original_child_sha256)followupChild=original.task_child;
      const initialDouyinCovers=continueDouyinOwned&&original?.results?.douyin?.code==='DOUYIN_UPLOAD_VIDEO_FILE_INPUT_UNCERTAIN';
      if(initialDouyinCovers){
        const r=original.results.douyin;
        // This audited failure precedes COMPOSE_READY, copy and every cover
        // selection. A current page's default thumbnails are not our PNGs.
        if(!followupChild||original.submit_attempted!==false||original.requested_platforms?.length!==1||r.phase!=='UPLOAD'||r.status!=='UNCERTAIN'
          ||r.external_effect!=='UNKNOWN'||r.upload_attempted!==true||r.upload_attempt_count!==1||r.submit_attempted!==false||r.automatic_external_retry_performed!==false
          ||!['bc1d14b33b7326dfa638b86a23c14a2767e347bd21089a908a483e1c8b7307ce',await recoveryRevision()].includes(followupChild.executor_revision))
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','原视频选择失败缺少封面前的固定执行回执，保留原页',409);
        const priorClaim=join(await realpath(hostStateRoot),'direct-human-resume-claims',bytesDigest(Buffer.from('douyin-bound-copy-cover:'+normalizedInput.intentId))+'.json');
        if(await lstat(priorClaim).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))
          fail('DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED','原页字段或封面动作已有执行记录，保留原页核查',409);
      }
      const sourceCrop=platform==='wechat_channels'?await loadBoundCoverCrop(hostStateRoot,{intentId:normalizedInput.intentId,
        manifestSha256:loaded.digest,sourceVideoSha256:sourceVideo.sha256}):null;
      const disclosureCorrection=await loadDisclosureCorrection(loaded,platform,sourceVideo.sha256);
      // A closed editor can still show the default video frame. A continuation
      // authorizes progress, not a human attestation that this is the requested cover.
      if(finalizeApplied&&!sourceCrop) fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','已应用封面恢复缺少同任务持久裁剪证据，保留原页且不发表',409);
      let continuationProof=finalizeApplied
        ? {kind:'APPLIED_COVER_EXACT_JPEG_REPLAY_REQUIRED',source_crop_sha256:sourceCrop.sha256}
        : directCoverProof,confirmExistingCoverOnly=false;
      if(confirmedWechatPrepared)continuationProof={kind:'WECHAT_PERSISTED_CONFIRMED_COVER',
        prepared_state_sha256:stored.state.resume_state_sha256,cover_preview_scope:'VERIFIED_COVER_CONFIRMATION_PATH',
        cover_byte_identity_verified:false,file_selection_allowed:false,cover_confirmation_allowed:false};
      if(finalizeKuaishou)continuationProof={kind:'KUAISHOU_RETAIN_APPLIED_VISIBLE_COVER',cover_preview_scope:'ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW',
        cover_byte_identity_verified:false,file_selection_allowed:false,cover_confirmation_allowed:false};
      if(finalizeDouyin){
        const path=join(hostStateRoot,'direct-human-resume-claims',bytesDigest(Buffer.from('douyin-confirm-visible-covers-once:'+normalizedInput.intentId))+'.json');
        const stat=await lstat(path).catch(()=>null);
        if(!stat?.isFile()||stat.isSymbolicLink()) {
          // The normal direct path also uploads both covers and clicks Done.
          // It may stop while the main-page quality result is still updating.
          // Bind only that exact immutable receipt; fresh closed-editor, dual
          // preview/copy/quality/video checks still run in the adapter.
          const directPath=join(await realpath(hostStateRoot),'direct-human-receipts',normalizedInput.intentId+'.json');
          const info=await lstat(directPath).catch(()=>null);
          if(!info?.isFile()||info.isSymbolicLink()||info.size>262144)
            fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','缺少原intent完成步骤或固定质量阶段回执',409);
          const handle=await open(directPath,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
          let bytes;try{bytes=await handle.readFile();}finally{await handle.close();}
          const prior=JSON.parse(bytes),r=prior.results?.douyin;
          if(prior.schema_version!==DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA||prior.intent_id!==normalizedInput.intentId||
              prior.package_id!==loaded.manifest.package_id||prior.manifest_sha256!==loaded.digest||
              prior.source_video_sha256!==sourceVideo.sha256||prior.submit_attempted!==false||
              r?.phase!=='UPLOAD'||r.status!=='UNCERTAIN'||r.code!=='DOUYIN_UPLOAD_COVER_QUALITY_UNCERTAIN'||
              r.upload_attempt_count!==1||r.submit_attempted!==false)
            fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','回执不是同包同源且未提交的双封面质量阶段',409);
          continuationProof={kind:'DOUYIN_DIRECT_APPLIED_COVER_QUALITY_CONTINUATION',direct_receipt_sha256:bytesDigest(bytes)};
        }
        const sourceProof=continuationProof;
        continuationProof={kind:'DOUYIN_RETAIN_ALREADY_APPLIED_COVERS',cover_preview_scope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',cover_byte_identity_verified:false,file_selection_allowed:false,cover_confirmation_allowed:false};
        if(sourceProof)continuationProof.source_proof=sourceProof;
        continuationProof.claim=await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from('douyin-retain-applied-covers-once:'+normalizedInput.intentId)),{
          schema_version:'douyin-retain-applied-covers-once.v1',intent_id:normalizedInput.intentId,manifest_sha256:loaded.digest});
      }
      if(confirmVisibleCovers){
        const priorClaim=join(hostStateRoot,'direct-human-resume-claims',bytesDigest(Buffer.from('douyin-confirm-visible-covers-once:'+normalizedInput.intentId))+'.json');
        if(await lstat(priorClaim).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))fail('DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED','当前双封面完成步骤已执行，禁止重放',409);
        continuationProof={kind:'DOUYIN_CONFIRM_ACCEPTED_VISIBLE_COVERS',cover_preview_scope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',cover_byte_identity_verified:false,file_selection_allowed:false};
      }
      if(finishDouyinEditor){
        // Refuse a replay before adopting/closing any editor. Empty FileList is
        // not evidence that an already selected image may be discarded.
        const priorClaim=join(hostStateRoot,'direct-human-resume-claims',bytesDigest(Buffer.from('douyin-confirmed-entry-dual-covers:'+normalizedInput.intentId))+'.json');
        const exists=await lstat(priorClaim).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
        if(exists)fail('DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED','双封面步骤已执行，禁止关闭或重选当前封面',409);
        continuationProof=await loadDouyinCoverEntryProof(hostStateRoot,{intentId:normalizedInput.intentId,manifestSha256:loaded.digest,packageId:loaded.manifest.package_id});
      }
      if(preserveDouyinPortrait){
        const path=join(await realpath(hostStateRoot),'direct-human-resume-receipts',normalizedInput.priorResumeId+'.json');
        if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面续接回执不能是链接',409);
        const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
        try{const s=await h.stat();if(!s.isFile()||s.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面续接回执无效',409);bytes=await h.readFile();}finally{await h.close();}
        const previous=JSON.parse(bytes);
        if(previous.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA||previous.resume_id!==normalizedInput.priorResumeId||previous.intent_id!==normalizedInput.intentId||
          previous.platform!=='douyin'||previous.package_id!==loaded.manifest.package_id||previous.manifest_sha256!==loaded.digest||previous.source_video_sha256!==sourceVideo.sha256||
          previous.result?.phase!=='RESUME_COMPOSE'||previous.result?.cover_file_selection_attempted!==true||previous.cover_file_selection_attempted!==true||
          previous.video_file_selection_attempted!==false||previous.result?.video_file_selection_attempted!==false||previous.submit_attempted!==false||previous.result?.submit_attempted!==false||
          previous.cover_continuation_proof?.kind!=='DOUYIN_CONFIRMED_ENTRY_DUAL_COVER_CONTINUATION'||previous.video_verification_policy?.scope!=='HUMAN_ACCEPTED_VISIBLE_PREVIEW')
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','必须绑定已选封面、未提交的原双封面回执；不能递归重试',409);
        const claimPath=join(hostStateRoot,'direct-human-resume-claims',bytesDigest(Buffer.from('douyin-preserve-portrait-once:'+normalizedInput.intentId))+'.json');
        const claimed=await lstat(claimPath).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
        if(claimed)fail('DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED','保留竖封面的横封面步骤已经消费',409);
        continuationProof={kind:'DOUYIN_PRESERVE_ACCEPTED_PORTRAIT',prior_resume_id:previous.resume_id,receipt_sha256:bytesDigest(bytes),
          portrait_preview_scope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',portrait_byte_identity_verified:false};
      }
      if(repairDouyinEntry) {
        const path=join(await realpath(hostStateRoot),'direct-human-resume-receipts',normalizedInput.priorResumeId+'.json');
        if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面入口修复回执不允许链接',409);
        const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
        try{const info=await h.stat();if(!info.isFile()||info.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面回执无效',409);bytes=await h.readFile();}finally{await h.close();}
        const previous=JSON.parse(bytes);
        const headingRepair=previous.cover_continuation_proof?.kind==='DOUYIN_COVER_ENTRY_REPAIR_ONCE'&&
          previous.cover_file_selection_attempted===false&&previous.result?.cover_file_selection_attempted===false&&
          previous.result?.video_file_selection_attempted===false;
        if(previous.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA||previous.resume_id!==normalizedInput.priorResumeId||previous.intent_id!==normalizedInput.intentId||
          previous.platform!=='douyin'||previous.package_id!==loaded.manifest.package_id||previous.manifest_sha256!==loaded.digest||previous.source_video_sha256!==sourceVideo.sha256||
          previous.result?.phase!=='RESUME_COMPOSE'||previous.result?.code!=='DOUYIN_UPLOAD_VERTICAL_COVER_UNCERTAIN'||previous.video_file_selection_attempted!==false||
          previous.submit_attempted!==false||previous.result?.submit_attempted!==false||(previous.cover_continuation_proof!==null&&!headingRepair)||
          previous.video_verification_policy?.scope!=='HUMAN_ACCEPTED_VISIBLE_PREVIEW')
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','只允许预览验收后原始竖封面入口失败的一次修复，不能递归或重复提交',409);
        // A new explicit human continuation permits one cover-only repair.
        // Do not rewrite the original null selection evidence or reuse its claim.
        const claim=await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from((headingRepair?'douyin-cover-heading-repair-once:':'douyin-cover-entry-repair-once:')+normalizedInput.intentId)),{
          schema_version:'douyin-cover-entry-repair-once.v1',intent_id:normalizedInput.intentId,platform,prior_receipt_sha256:bytesDigest(bytes),human_message_id:normalizedAuthority.humanMessageId});
        continuationProof={kind:headingRepair?'DOUYIN_COVER_HEADING_REPAIR_ONCE':'DOUYIN_COVER_ENTRY_REPAIR_ONCE',prior_resume_id:previous.resume_id,receipt_sha256:bytesDigest(bytes),claim};
      }
      if(repairKuaishouTab||confirmDirectKuaishouCover) {
        const path=join(await realpath(hostStateRoot),'direct-human-receipts',normalizedInput.intentId+'.json');
        if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','原始直发回执不允许链接',409);
        const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
        try{const info=await handle.stat();if(!info.isFile()||info.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','直发回执无效',409);bytes=await handle.readFile();}finally{await handle.close();}
        const previous=JSON.parse(bytes),result=previous.results?.kuaishou;
        if(previous.schema_version!==DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA||previous.intent_id!==normalizedInput.intentId||
          previous.package_id!==loaded.manifest.package_id||previous.manifest_sha256!==loaded.digest||previous.source_video_sha256!==sourceVideo.sha256||
          !previous.requested_platforms?.includes('kuaishou')||previous.staging_retained!==true||
          result?.phase!=='UPLOAD'||!(confirmDirectKuaishouCover?['KUAISHOU_COVER_BINDING_UNVERIFIED','KUAISHOU_COVER_CONFIRM_MISSING'].includes(result?.code):result?.code==='KUAISHOU_COVER_CONFIRM_MISSING')||result?.upload_attempt_count!==1||result?.submit_attempted!==false)
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','页签修复必须绑定原始直发封面确认失败、保留原页且快手未提交的回执',409);
        const claim=confirmDirectKuaishouCover?null:await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from('kuaishou-cover-rebind-once:'+normalizedInput.intentId)),{
          schema_version:confirmDirectKuaishouCover?'kuaishou-cover-confirm-uploaded-once.v1':'kuaishou-upload-tab-repair-once.v1',intent_id:normalizedInput.intentId,platform,prior_receipt_sha256:bytesDigest(bytes)});
        continuationProof={kind:confirmDirectKuaishouCover?'KUAISHOU_DIRECT_EXISTING_UPLOAD_CONFIRM_ONCE':'KUAISHOU_UPLOAD_TAB_REPAIR_ONCE',receipt_sha256:bytesDigest(bytes),claim};
      }
      if(continueKuaishouCover) {
        const path=join(await realpath(hostStateRoot),'direct-human-resume-receipts',normalizedInput.priorResumeId+'.json');
        if(await realpath(path)!==path)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','恢复证明不允许链接',409);
        const h=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let bytes;
        try{const info=await h.stat();if(!info.isFile()||info.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','恢复证明无效',409);bytes=await h.readFile();}finally{await h.close();}
        const previous=JSON.parse(bytes);
        if(previous.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA||previous.resume_id!==normalizedInput.priorResumeId||previous.intent_id!==normalizedInput.intentId||
          previous.platform!==platform||previous.package_id!==loaded.manifest.package_id||previous.manifest_sha256!==loaded.digest||previous.source_video_sha256!==sourceVideo.sha256||
          previous.result?.phase!=='RESUME_COMPOSE'||previous.result?.code!==((rebindKuaishouCover||confirmKuaishouCover)?'KUAISHOU_COVER_BINDING_UNVERIFIED':'KUAISHOU_COVER_INPUT_MISSING')||previous.result?.video_file_selection_attempted!==false||
          previous.submit_attempted!==false||previous.result?.submit_attempted!==false)
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','快手只接受首次封面选文件前的精确失败回执',409);
        if(rebindKuaishouCover&&(previous.cover_file_selection_attempted!==true||previous.result?.cover_file_selection_attempted!==true||previous.cover_continuation_proof?.kind==='KUAISHOU_COVER_REBIND_ONCE'))
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','封面重绑必须绑定已选择图片但未确认字节的原始回执，不允许递归重绑',409);
        if(confirmKuaishouCover&&(previous.cover_file_selection_attempted!==true||previous.result?.cover_file_selection_attempted!==true||previous.cover_continuation_proof?.kind!=='KUAISHOU_UPLOAD_TAB_REPAIR_ONCE'))
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','只确认必须绑定唯一上传页签修复的封面绑定失败，不允许递归确认或重新选文件',409);
        if(!rebindKuaishouCover&&!confirmKuaishouCover&&previous.cover_continuation_proof!==null) {
          const proof=previous.cover_continuation_proof;
          if(proof?.kind!=='KUAISHOU_COVER_INPUT_NOT_SELECTED'||!HEX64.test(proof.prior_resume_id??'')||!HEX64.test(proof.receipt_sha256??''))
            fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','快手封面继续链不合法',409);
          const parentPath=join(await realpath(hostStateRoot),'direct-human-resume-receipts',proof.prior_resume_id+'.json');
          if(await realpath(parentPath)!==parentPath)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','恢复证明不允许链接',409);
          const parentHandle=await open(parentPath,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);let parentBytes;
          try{const info=await parentHandle.stat();if(!info.isFile()||info.size>262144)fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','恢复证明无效',409);parentBytes=await parentHandle.readFile();}finally{await parentHandle.close();}
          const parent=JSON.parse(parentBytes);
          if(bytesDigest(parentBytes)!==proof.receipt_sha256||parent.resume_id!==proof.prior_resume_id||parent.intent_id!==previous.intent_id||
            parent.platform!==platform||parent.manifest_sha256!==loaded.digest||parent.source_video_sha256!==sourceVideo.sha256||
            parent.result?.code!=='KUAISHOU_COVER_INPUT_MISSING'||parent.result?.video_file_selection_attempted!==false||parent.submit_attempted!==false||
            parent.result?.submit_attempted!==false||parent.cover_continuation_proof!==null)
            fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','快手封面最多两段选文件前继续，链必须哈希绑定首次失败',409);
        }
        // Replacement of a draft cover is distinct from re-uploading a video.
        // One durable claim per intent (not per message/receipt) bounds this repair.
        const claim=await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from(confirmKuaishouCover?'kuaishou-cover-confirm-uploaded-once:'+normalizedInput.intentId:rebindKuaishouCover?'kuaishou-cover-rebind-once:'+normalizedInput.intentId:'kuaishou-cover-input-proof:'+normalizedInput.priorResumeId)),{
          schema_version:confirmKuaishouCover?'kuaishou-cover-confirm-uploaded-once.v1':rebindKuaishouCover?'kuaishou-cover-rebind-once.v1':'kuaishou-cover-input-continuation-proof.v1',prior_resume_id:previous.resume_id,prior_receipt_sha256:bytesDigest(bytes),intent_id:previous.intent_id,platform});
        continuationProof={kind:confirmKuaishouCover?'KUAISHOU_EXISTING_UPLOAD_CONFIRM_ONCE':rebindKuaishouCover?'KUAISHOU_COVER_REBIND_ONCE':'KUAISHOU_COVER_INPUT_NOT_SELECTED',prior_resume_id:previous.resume_id,receipt_sha256:bytesDigest(bytes),claim};
      }
      if(finishExisting) {
        continuationProof={kind:'EXISTING_COVER_EXACT_PIXEL_CHECK_REQUIRED',claim:null};
      }
      if(continueCover&&normalizedInput.priorResumeId) {
        const receiptRoot=join(await realpath(hostStateRoot),'direct-human-resume-receipts');
        const path=join(receiptRoot,normalizedInput.priorResumeId+'.json');
        if(await realpath(path)!==path) fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','恢复回执不允许链接',409);
        const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
        let bytes;
        try {const info=await handle.stat();if(!info.isFile()||info.size>262144) fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','恢复回执大小不合法',409);bytes=await handle.readFile();}
        finally {await handle.close();}
        const previous=JSON.parse(bytes);
        const existingCropFailure=previous.result?.code===WECHAT_COVER_PIXELS_UNVERIFIED &&
          previous.cover_continuation_proof?.kind==='EXISTING_COVER_EXACT_PIXEL_CHECK_REQUIRED' &&
          previous.file_selection_attempted===false && previous.result?.file_selection_attempted===false &&
          previous.cover_file_selection_attempted===false && previous.result?.cover_file_selection_attempted===false;
        if(previous.schema_version!==DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA || previous.resume_id!==normalizedInput.priorResumeId ||
          previous.intent_id!==normalizedInput.intentId || previous.platform!==platform || previous.package_id!==loaded.manifest.package_id ||
          previous.manifest_sha256!==loaded.digest || previous.source_video_sha256!==sourceVideo.sha256 ||
          previous.result?.phase!=='RESUME_COMPOSE' || !(previous.result?.code==='WECHAT_EXPECTED_ACTION_MISSING'||existingCropFailure) ||
          previous.result?.video_file_selection_attempted!==false || previous.submit_attempted!==false || previous.result?.submit_attempted!==false) {
          fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','没有封面入口点击前的精确失败回执，禁止猜测继续',409);
        }
        // In the fixed WeChat preparation path, this code with FILE_BOUND can
        // only be emitted by the required Edit opener, before cover selection.
        // Consume that evidence once across all human messages and processes.
        if(existingCropFailure) {finishExisting=true;confirmExistingCoverOnly=true;}
        const proofId=bytesDigest(Buffer.from((existingCropFailure?'wechat-cover-confirm-only-proof:':'wechat-cover-opener-proof:')+normalizedInput.priorResumeId));
        const claim=await claimResumeAuthority(hostStateRoot,proofId,{schema_version:'wechat-cover-opener-continuation-proof.v1',
          prior_resume_id:previous.resume_id,prior_receipt_sha256:bytesDigest(bytes),intent_id:previous.intent_id,platform});
        continuationProof={kind:existingCropFailure?'EXISTING_COVER_CONFIRM_ONLY':'COVER_OPENER',prior_resume_id:previous.resume_id,receipt_sha256:bytesDigest(bytes),claim};
      }

      // R9A C1: this resume is a designed repair's try when its continuation proof is one of the listed kinds.
      { const ctx=taskStateContext.getStore(); if(ctx) ctx.repairTry=continuationProof?.kind&&Object.hasOwn(DESIGNED_REPAIRS,continuationProof.kind)
        &&[platform,'*'].includes(DESIGNED_REPAIRS[continuationProof.kind].platform)?{kind:continuationProof.kind,platform,used:false}:null; }
      let firstCoverSelectionAttempted=false;
      let shortTitleReadback;
      const startedAt = new Date(clock()).toISOString();
      const coverStages = [];
      if(finishExisting)for(const stage of ['crop_confirm','cover_confirm']) {
        const path=join(hostStateRoot,'direct-human-resume-claims',bytesDigest(Buffer.from('wechat-cover-stage:'+normalizedInput.intentId+':'+stage))+'.json');
        try { coverStages.push(await fileDigest(path)); }
        catch(error) { if(error.code==='ENOENT')coverStages.push(null);else throw error; }
      }
      const resumeId = bytesDigest(Buffer.from(JSON.stringify([
        "baishang-direct-human-compose-resume-intent.v1",
        normalizedAuthority.humanMessageId,
        normalizedAuthority.turn,
        normalizedAuthority.authorizationText,
        normalizedInput.intentId,
        platform,
        // A verified plan round may repeat a read of the same original page.
        // Upload identity and the durable submit CAS stay bound to the old intent.
        ...(planContext ? [canonicalDigest(planContext)] : []),
        // A new stage is not a new human authorization. Keep old receipt IDs
        // stable, but let one natural-language task advance distinct stages.
        ...(!dialogue.legacy ? [canonicalDigest({input:normalizedInput,revision:stored.state.revision,
          cover_stage:automaticUiContinuation?(automaticCoverDialogClosed?'APPLIED':'CONFIRM'):null,
          cover_action_claims:coverStages, executor_revision:await recoveryRevision()})] : []),
        // An explicit user continuation is a new attempt at the unfinished stage, not a new authorization. The
        // original message stays the authority; a replay under the same continuation repeats this identifier.
        ...(dialogue.recoveryMessageId ? ['recovery', dialogue.recoveryMessageId] : []),
      ]), "utf8"));
      const stagingRoot = join(hostStateRoot, "direct-human-resume-staging", `${resumeId}-${randomUUID()}`);
      let result;
      let claim = null;
      try {
        await ensurePrivateDirectory(stagingRoot);
        const commonVideo = await sealedCopy(
          sourceVideo,
          join(stagingRoot, `video${extname(sourceVideo.path) || ".mp4"}`),
        );
        const platformRoot = join(stagingRoot, platform);
        await ensurePrivateDirectory(platformRoot);
        const [copySource, portraitSource, landscapeSource] = await Promise.all([
          resolveManifestAsset(loaded, platform, "copy", true),
          resolveManifestAsset(loaded, platform, "portrait"),
          resolveManifestAsset(loaded, platform, "landscape"),
        ]);
        const sourceText = copyAssetText(copySource,await readFile(copySource.path),{ validatePublication: true });
        const normalizedCopy = normalizeDirectCopy(platform, sourceText);
        const historicalCopy=platform==='wechat_channels' && stored.prepared_state
          ? normalizeDirectCopy(platform,sourceText,{validatePublication:false}) : null;
        const priorCopy=copyRevision?.oldPlan.copy.inline ?? historicalCopy?.text;
        const preparedTitleRevision=priorCopy && priorCopy!==normalizedCopy.text ? {
          oldFields:parseWechatCopy(priorCopy,{validatePublication:false}),
          oldCopySha256:bytesDigest(Buffer.from(priorCopy,'utf8')),
          oldPackageDigest:copyRevision?.proof.from.manifest_sha256 ?? loaded.digest,
          oldWorkMatch:copyRevision?.oldPlan.work_match ?? historicalCopy?.workMatch,
          assertCurrent:async()=>{await copyRevision?.assertCurrent();await operations.checkActive(platform);}
        } : null;
        const copy = await sealedText(normalizedCopy.text, join(platformRoot, "copy.txt"));
        const portrait = await sealedCopy(
          portraitSource,
          join(platformRoot, `portrait${extname(portraitSource.path) || ".png"}`),
        );
        const landscape = await sealedCopy(
          landscapeSource,
          join(platformRoot, `landscape${extname(landscapeSource.path) || ".png"}`),
        );
        const sealedAssets = {
          video: commonVideo,
          copy,
          covers: { portrait_3_4: portrait, landscape_4_3: landscape },
        };
        const plan = basePlan(
          loaded.manifest,
          platform,
          copy,
          sealedAssets.covers,
          normalizedCopy.workMatch,
          normalizedCopy.searchQuery ?? null,
          disclosureCorrection,
        );
        const resumeIdentity = await loadDirectIdentityPolicyForResume(hostStateRoot, {
          intentId: normalizedInput.intentId, packageId: loaded.manifest.package_id,
          manifestSha256: copyRevision?.proof.from.manifest_sha256??loaded.digest, platform, expectedAccount: plan.account, preparedState: stored.prepared_state,
        });
        await checkPublicationModeCapability(adapter, {platform, plan});
        if (!resumeIdentity.legacy) await ensureExplicitIdentityOnce(hostStateRoot, resumeIdentity.policy, platform, adapter, { resume: true });
        const operationBase = {
          platform,
          origin: PLATFORM_ORIGINS[platform],
          plan,
          intentId: normalizedInput.intentId,
          packageId: loaded.manifest.package_id,
          packageDigest: loaded.digest,
          identityCheckMode: resumeIdentity.mode,
          accountClaimKey: resumeIdentity.accountClaimKey,
          directHumanExecution: true,
          ...onStepFor(adapter, normalizedInput.intentId, platform),
          ...(continueDouyinOwned?{acceptOwnedVisiblePreview:true}:{}),
          ...(initialDouyinCovers?{selectInitialDouyinCovers:true}:{}),
          ...(repairDouyinEntry?{repairDouyinCoverEntry:true}:{}),
          ...(finishDouyinEditor?{completeDouyinCoversFromEntry:true,repairDouyinCoverEntry:true}:{}),
          ...(preserveDouyinPortrait?{preserveAcceptedDouyinPortrait:true,repairDouyinCoverEntry:true}:{}),
          ...(confirmVisibleCovers?{confirmVisibleDouyinCovers:true,repairDouyinCoverEntry:true}:{}),
          ...(finalizeDouyin?{retainAppliedDouyinCovers:true,repairDouyinCoverEntry:true}:{}),
          ...(acceptHumanPreview?{humanPreviewAcceptanceDigest:canonicalDigest({
            scope:'HUMAN_ACCEPTED_VISIBLE_PREVIEW',human_message_id:normalizedAuthority.humanMessageId,
            authorization_text:normalizedAuthority.authorizationText,intent_id:normalizedInput.intentId,
            manifest_sha256:loaded.digest,source_video_sha256:sourceVideo.sha256,target_id:stored.owner.target_id
          })}:{}),
        };
        claim = await claimResumeAuthority(hostStateRoot, resumeId, {
          schema_version: "baishang-direct-human-compose-resume-claim.v1",
          ...(planContext ? {plan_context:planContext} : {}),
          resume_id: resumeId,
          intent_id: normalizedInput.intentId,
          platform,
          human_message_id: normalizedAuthority.humanMessageId,
          turn: normalizedAuthority.turn,
          authorization_text_sha256: bytesDigest(Buffer.from(normalizedAuthority.authorizationText, "utf8")),
          manifest_path: loaded.relativePath,
          manifest_sha256: loaded.digest,
          source_video_sha256: commonVideo.sha256,
          claimed_at: new Date(clock()).toISOString(),
          ...(copyRevision?{copy_revision:copyRevision.proof}:{}),
        });

        // A new chat message can resume a later verified stage, but cannot
        // re-enter the adapter for the same ordinary WeChat draft stage.
        if (platform === 'wechat_channels' && automaticUiContinuation && continueOwned && !planContext) {
          await operations.checkActive(platform);
          const stage = selectFirstCover ? 'SELECT_FIRST_COVER'
            : finalizeApplied ? 'FINALIZE_APPLIED_COVER'
            : finishExisting ? 'FINISH_EXISTING_COVER' : stored.state.state;
          const stageClaim = {
            schema_version: 'baishang-wechat-draft-stage-entry.v1',
            intent_id: normalizedInput.intentId,
            platform,
            stage,
            binding_revision: stored.state.revision,
          };
          await claimResumeAuthority(hostStateRoot, canonicalDigest(stageClaim), {
            ...stageClaim,
            resume_id: resumeId,
            manifest_sha256: loaded.digest,
          });
        }

        let resumed;
        const continuationLifecycle=continueOwned ? createComposePageLifecycle({store:composeBindings,
          intentId:normalizedInput.intentId,packageId:loaded.manifest.package_id,sourceVideoSha256:sourceVideo.sha256,
          platform,initialRecord:stored}) : null;
        try {
          const resumeRequest={
            ...operationBase,
            manifestPath: loaded.path,
            sealedAssets,
            idempotencyKey: expectedUploadKey,
            resumeState: stored.prepared_state,
            composePageBinding: composePageBindingProjection(stored),
            sourceCrop,
          };
          if (continueOwned) {
            resumed=await adapter.completeBoundCompose({...resumeRequest,boundComposeGuide,coverContinuationVerified:finalizeKuaishou||continueCover||continueKuaishouCover||repairKuaishouTab||confirmDirectKuaishouCover,
              retainAppliedKuaishouCover:finalizeKuaishou,
              ...(copyRevision?{copyRevision:{oldFields:copyRevision.oldFields,proof:copyRevision.proof}}:{}),
              selectFirstCoverInOpenDialog:selectFirstCover,
              beforeBoundComposeMutation:copyRevision?async evidence=>{
                if(!(evidence?.stage==='copy_revision'&&evidence.proof_scope==='ORIGINAL_FIELDS_SOURCE_BYTES_MATCHED') &&
                  !(evidence?.stage==='cover_select'&&evidence.proof_scope==='OPEN_EMPTY_COVER_DIALOG'&&evidence.source_cover_sha256===sealedAssets.covers.portrait_3_4.sha256))fail('DIRECT_PUBLISH_RESUME_BINDING_INVALID','修订步骤不属于已确认原页',409);
                await copyRevision.assertCurrent();
                await claimResumeAuthority(hostStateRoot,canonicalDigest({kind:'wc-copy-revision-stage',intent:normalizedInput.intentId,
                  manifest:loaded.digest,stage:evidence.stage}),{schema_version:'baishang-bound-copy-revision-stage.v1',copy_revision:copyRevision.proof,stage:evidence.stage});
              }:(selectFirstCover||continueCover)?async evidence=>{
                if(evidence?.stage!=='cover_select' || evidence.proof_scope!=='OPEN_EMPTY_COVER_DIALOG' ||
                  evidence.source_cover_sha256!==sealedAssets.covers.portrait_3_4.sha256)
                  fail('DIRECT_PUBLISH_COVER_STAGE_PROOF_INVALID','首次选图需要当前唯一空上传窗口证明',409);
                const current=await composeBindings.loadByIntentPlatform({intent_id:normalizedInput.intentId,platform});
                if(canonicalDigest(current)!==canonicalDigest(stored))
                  fail('DIRECT_PUBLISH_RESUME_SOURCE_DRIFT','选图紧前原页面归属变化',409);
                continuationProof.claim=await claimResumeAuthority(hostStateRoot,
                  bytesDigest(Buffer.from('wechat-first-cover-selection:'+normalizedInput.intentId)),{
                    schema_version:'wechat-first-cover-selection.v1',intent_id:normalizedInput.intentId,platform,
                    manifest_sha256:loaded.digest,source_video_sha256:sourceVideo.sha256,
                    source_cover_sha256:sealedAssets.covers.portrait_3_4.sha256,
                    owner:stored.owner,original_revision:stored.state.revision,
                    direct_receipt_sha256:continuationProof.direct_receipt_sha256});
                const handle=await open(continuationProof.claim.path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
                try{await handle.sync();}finally{await handle.close();}
                const directory=await open(dirname(continuationProof.claim.path),fsConstants.O_RDONLY);
                try{await directory.sync();}finally{await directory.close();}
                firstCoverSelectionAttempted=true;
              }:finalizeDouyin||finalizeKuaishou?async()=>{}:confirmVisibleCovers?async()=>{
                continuationProof.claim=await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from('douyin-confirm-visible-covers-once:'+normalizedInput.intentId)),{
                  schema_version:'douyin-confirm-visible-covers-once.v1',intent_id:normalizedInput.intentId,manifest_sha256:loaded.digest,human_message_id:normalizedAuthority.humanMessageId});
              }:preserveDouyinPortrait?async()=>{
                continuationProof.claim=await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from('douyin-preserve-portrait-once:'+normalizedInput.intentId)),{
                  schema_version:'douyin-preserve-portrait-once.v1',intent_id:normalizedInput.intentId,prior_receipt_sha256:continuationProof.receipt_sha256,human_message_id:normalizedAuthority.humanMessageId});
              }:finishDouyinEditor?async()=>{
                await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from('douyin-confirmed-entry-dual-covers:'+normalizedInput.intentId)),{
                  schema_version:'douyin-confirmed-entry-dual-covers-once.v1',intent_id:normalizedInput.intentId,entry_receipt_sha256:continuationProof.receipt_sha256,
                  manifest_sha256:loaded.digest,human_message_id:normalizedAuthority.humanMessageId});
              }:repairDouyinEntry?async()=>{}:(continueDouyin||continueKuaishou||boundComposeGuide)?async()=>{
                await claimResumeAuthority(hostStateRoot,bytesDigest(Buffer.from(platform+'-bound-copy-cover:'+normalizedInput.intentId)),{
                  schema_version:platform+'-bound-copy-cover-claim.v1',intent_id:normalizedInput.intentId,platform,
                  manifest_sha256:loaded.digest,source_video_sha256:sourceVideo.sha256,original_revision:stored.state.revision});
              }:confirmDirectKuaishouCover?async()=>{
                continuationProof.claim=await claimKuaishouCoverConfirmation(hostStateRoot,{
                  intentId:normalizedInput.intentId,manifestSha256:loaded.digest,sourceVideoSha256:sourceVideo.sha256,
                  directReceiptSha256:continuationProof.receipt_sha256});
              }:(continueKuaishouCover||repairKuaishouTab)?async()=>{}:finishExisting?async evidence=>{
                const stage=evidence?.stage;
                if(!['crop_confirm','cover_confirm'].includes(stage)||evidence.proof_scope!=='CURRENT_COVER_DIALOG'||
                  !HEX64.test(evidence.preview_sha256??'')||evidence.source_cover_sha256!==sealedAssets.covers.portrait_3_4.sha256)
                  fail('DIRECT_PUBLISH_COVER_STAGE_PROOF_INVALID','封面确认需要当前弹窗和当前封面证据',409);
                const stageClaim=await claimResumeAuthority(hostStateRoot,
                  bytesDigest(Buffer.from('wechat-cover-stage:'+normalizedInput.intentId+':'+stage)),{
                    schema_version:'wechat-cover-stage-claim.v2',intent_id:normalizedInput.intentId,platform,stage,
                    source_video_sha256:sourceVideo.sha256,manifest_sha256:loaded.digest,...evidence});
                (continuationProof.stage_claims??=[]).push(stageClaim);
                continuationProof.claim=stageClaim;
              }:undefined,
              finishExistingCover:finishExisting,
              confirmUploadedCover:confirmKuaishouCover,
              finalizeAppliedCover:finalizeApplied,
              confirmExistingCoverOnly,
              composePageLifecycle:continuationLifecycle.api});
            stored=continuationLifecycle.current();
            if (stored?.state?.state!==COMPOSE_PAGE_BINDING_STATES.PREPARED || stored.state.submit_attempt_count!==0 || !stored.prepared_state) {
              throw lifecycleFailure('原页继续未完成有证据的PREPARED转换','UNCERTAIN');
            }
          } else resumed=await adapter.resumeCompose({...resumeRequest,preparedTitleRevision});
          if(resumed?.short_title_readback)shortTitleReadback=resumed.short_title_readback;
          if (!isRecord(resumed) || resumed.accepted !== true || typeof resumed.uploadRef !== "string" ||
              !resumed.uploadRef ||
              (typeof stored.prepared_state.upload_ref === "string" &&
               resumed.uploadRef !== stored.prepared_state.upload_ref)) {
            fail("DIRECT_PUBLISH_RESUME_STATE_INVALID", "适配器未读取并绑定原PREPARED uploadRef", 409);
          }
        } catch (error) {
          if (continueOwned) stored=continuationLifecycle.current();
          // A failed readback is not a failed upload. Keep the verified original
          // PREPARED state so the next read can recover without any cover replay.
          if (!continueOwned && !confirmedWechatPrepared && ownDataValue(error, "outcome") === "DEFINITIVE_NOT_APPLIED" &&
              ownDataValue(error, "code") !== "DOUYIN_RESUME_ALREADY_ACTIVE") {
            try {
              stored = await composeBindings.markTerminal(bindingInputFromOwner(stored.owner), {
                expected_revision: stored.state.revision,
                video_file_binding_sha256: stored.state.video_file_binding_sha256,
              });
            } catch (terminalError) {
              error = lifecycleFailure("resume terminal CAS未通过", "UNCERTAIN");
            }
          }
          result = {
            phase: "RESUME_COMPOSE",
            ...operationFailure(error, { platform }),
            upload_attempted: false,
            file_selection_attempted: selectFirstCover ? firstCoverSelectionAttempted : continueOwned && !finishExisting && !finalizeApplied && !confirmKuaishouCover && !confirmVisibleCovers && !finalizeDouyin && !finalizeKuaishou ? null : false,
            video_file_selection_attempted: false,
            cover_file_selection_attempted: selectFirstCover ? firstCoverSelectionAttempted : ['douyin','kuaishou'].includes(platform)&&typeof ownDataValue(error,'cover_file_selection_attempted')==='boolean'
              ?ownDataValue(error,'cover_file_selection_attempted'):continueOwned && !finishExisting && !finalizeApplied && !confirmKuaishouCover && !confirmVisibleCovers && !finalizeDouyin && !finalizeKuaishou ? null : false,
            submit_attempted: false,
            automatic_external_retry_performed: false,
          };
        }

        let publicationModePreflight = null;
        if(result===undefined && getPlatformRegistration(platform)) {
          try {
            operations.check();
            publicationModePreflight = await publicationPreflight(adapter, operationBase, stored, resumed?.uploadRef, clock);
          } catch(error) {
            result={phase:'SUBMIT_PREFLIGHT',...operationFailure(error,{platform}),upload_attempted:false,
              file_selection_attempted:continueOwned&&!finishExisting&&!finalizeApplied&&!confirmKuaishouCover&&!confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              video_file_selection_attempted:false,cover_file_selection_attempted:continueOwned&&!finishExisting&&!finalizeApplied&&!confirmKuaishouCover&&!confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              submit_attempted:false,automatic_external_retry_performed:false,cover_evidence:safeCoverEvidence(platform,sealedAssets,resumed)};
          }
        }
        if (result === undefined) {
          try {
            await operations.checkActive(platform);
            stored = await composeBindings.claimSubmitAttempt(bindingInputFromOwner(stored.owner), {
              expected_revision: stored.state.revision,
              video_file_binding_sha256: stored.state.video_file_binding_sha256,
            });
          } catch (error) {
            if (error instanceof ComposePageBindingError) {
              error = Object.assign(new Error("恢复submit机会未获确认"), {
                code: "DIRECT_PUBLISH_RESUME_SUBMIT_ALREADY_CLAIMED", outcome: "UNCERTAIN",
              });
            }
            result={phase:'SUBMIT_PREFLIGHT',...operationFailure(error,{platform}),upload_attempted:false,
              file_selection_attempted:selectFirstCover?firstCoverSelectionAttempted:continueOwned&&!finishExisting&&!finalizeApplied&&!confirmKuaishouCover&&!confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              video_file_selection_attempted:false,cover_file_selection_attempted:selectFirstCover?firstCoverSelectionAttempted:continueOwned&&!finishExisting&&!finalizeApplied&&!confirmKuaishouCover&&!confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              submit_attempted:false,automatic_external_retry_performed:false,cover_evidence:safeCoverEvidence(platform,sealedAssets,resumed)};
          }
        }
        if (result === undefined) {
          try {
            const submitStartedAt = clock();
            const submission = await adapter.submit({
              ...operationBase,
              uploadRef: resumed.uploadRef,
              idempotencyKey: `${normalizedInput.intentId}:${platform}:submit`,
            });
            const finalEnvelope = safeFinalManagementEnvelope(
              platform,
              submission,
              sealedAssets,
              resumed,
              hostStateRoot,
              { onlySelf: normalizePublicationMode(platform, plan).visibility === 'ONLY_SELF' },
            ) ?? visibleSubmissionEnvelope(platform,submission,sealedAssets,resumed,normalizedCopy.workMatch.text,clock());
            if (finalEnvelope !== null) {
              stored = await composeBindings.markTerminal(bindingInputFromOwner(stored.owner), {
                expected_revision: stored.state.revision,
                video_file_binding_sha256: stored.state.video_file_binding_sha256,
              });
            }
            result = {
              status: finalEnvelope?.platformRejected === true
                ? "PLATFORM_REJECTED"
                : (finalEnvelope?.processing ? "SUBMITTED_PROCESSING" : finalEnvelope !== null ? "SUBMITTED" : "SUBMISSION_UNCONFIRMED"),
              upload_ref: resumed.uploadRef,
              submission_ref: typeof submission?.submissionRef === "string" &&
                  submission.submissionRef.length <= 600 && !CONTROL.test(submission.submissionRef)
                ? submission.submissionRef
                : null,
              management_status: finalEnvelope?.managementStatus ?? "UNKNOWN",
              management_row: finalEnvelope?.managementRow ?? null,
              management_row_identity: finalEnvelope?.managementRowIdentity ?? null,
              management_evidence: finalEnvelope?.managementEvidence ?? null,
              management_visible_evidence: finalEnvelope?.visibleManagementEvidence ?? null,
              management_screenshot_evidence: safeScreenshotReference(
                submission?.managementScreenshotEvidence,
                hostStateRoot,
              ),
              cover_evidence: finalEnvelope?.coverEvidence ?? safeCoverEvidence(platform, sealedAssets, resumed, submission),
              selector_strategies: safeSelectorStrategies(submission?.selectorStrategies ?? resumed?.selectorStrategies),
              ...(platform==='douyin'?{video_verification_policy:safeDouyinVideoVerification(submission?.videoVerification,sealedAssets.video.sha256)}:{}),
              upload_attempted: false,
              file_selection_attempted: selectFirstCover ? firstCoverSelectionAttempted : continueOwned && !finishExisting && !finalizeApplied && !confirmKuaishouCover && !confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              video_file_selection_attempted: false,
              cover_file_selection_attempted: continueOwned && !finishExisting && !finalizeApplied && !confirmKuaishouCover && !confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              submit_attempted: true,
              automatic_external_retry_performed: false,
              final_publication_verified: finalEnvelope?.managementStatus === 'PUBLISHED',
              external_effect: finalEnvelope?.platformRejected === true
                ? "PLATFORM_REJECTED"
                : (finalEnvelope !== null ? "PLATFORM_ACCEPTED" : "UNKNOWN"),
              ...publicationOutcome(submission, operationBase, stored, resumed.uploadRef,
                submitStartedAt, clock(), finalEnvelope, publicationModePreflight),
            };
          } catch (error) {
            if (ownDataValue(error, "outcome") === "DEFINITIVE_NOT_APPLIED") {
              try {
                stored = await composeBindings.markTerminal(bindingInputFromOwner(stored.owner), {
                  expected_revision: stored.state.revision,
                  video_file_binding_sha256: stored.state.video_file_binding_sha256,
                });
              } catch {
                error = lifecycleFailure("submit terminal CAS未通过", "UNCERTAIN");
              }
            }
            result = {
              phase: "SUBMIT",
              upload_ref: resumed.uploadRef,
              upload_attempted: false,
              file_selection_attempted: selectFirstCover ? firstCoverSelectionAttempted : continueOwned && !finishExisting && !finalizeApplied && !confirmKuaishouCover && !confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              video_file_selection_attempted: false,
              cover_file_selection_attempted: continueOwned && !finishExisting && !finalizeApplied && !confirmKuaishouCover && !confirmVisibleCovers&&!finalizeDouyin&&!finalizeKuaishou,
              submit_attempted: true,
              automatic_external_retry_performed: false,
              cover_evidence: safeCoverEvidence(platform, sealedAssets, resumed),
              ...operationFailure(error, { platform }),
            };
          }
        }
      } finally {
        if (stored?.state?.state===COMPOSE_PAGE_BINDING_STATES.TERMINAL) {
          await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
        }
      }

      const receipt = {
        schema_version: DIRECT_HUMAN_RESUME_RECEIPT_SCHEMA,
        ...(planContext ? {plan_context:planContext} : {}),
        status: result.status ?? "RESUME_NOT_CONFIRMED",
        resume_id: resumeId,
        intent_id: normalizedInput.intentId,
        ...(followupChild ? { task_child: followupChild } : {}),
        package_id: loaded.manifest.package_id,
        platform,
        manifest_path: loaded.relativePath,
        manifest_sha256: loaded.digest,
        publication_mode: {...publicationMode, sha256:publicationModeDigest(platform,publicationMode)},
        source_video_sha256: sourceVideo.sha256,
        result,
        started_at: startedAt,
        finished_at: new Date(clock()).toISOString(),
        upload_attempted: false,
        file_selection_attempted: result.file_selection_attempted,
        video_file_selection_attempted: false,
        cover_file_selection_attempted: result.cover_file_selection_attempted ?? (continueOwned ? null : false),
        submit_attempted: result.submit_attempted === true,
        automatic_external_retry_performed: false,
        maximum_submit_transactions: 1,
        durable_resume_message_claim: claim,
        ...(confirmedAccount?{confirmed_account:confirmedAccount,original_receipt_sha256:await fileDigest(join(await realpath(hostStateRoot),'direct-human-receipts',normalizedInput.intentId+'.json'))}:{}),
        cover_continuation_proof:continuationProof,
        ...(shortTitleReadback?{short_title_readback:shortTitleReadback}:{}),
        ...(copyRevision?{copy_revision:copyRevision.proof}:{}),
        video_verification_policy:acceptHumanPreview?{
          scope:'HUMAN_ACCEPTED_VISIBLE_PREVIEW',authorization_source:'CURRENT_HUMAN_MESSAGE',
          historical_upload_sha_retained:true,current_preview_bytes_verified:false,full_av_verified:false,
          public_status_verified:false}:null,
        disclosure_correction:disclosureCorrection,
        final_publication_verified: result.final_publication_verified === true,
      };
      const persisted = await persistResumeReceipt(hostStateRoot, resumeId, receipt);
      return { ...receipt, receipt_persisted: persisted.persisted, receipt: persisted };
    },
    async publish(input, authority, internalToken) {
      const planContext = planContextFromAuthority(authority);
      if (!isRecord(input) || !["manifestPath", "platforms"].every((key) => Object.hasOwn(input, key)) ||
          Object.keys(input).some((key) => !["manifestPath", "platforms", "publicationModes"].includes(key))) {
        fail("DIRECT_PUBLISH_INPUT_INVALID", "仅接受清单、平台及可选的冻结发布模式断言", 400);
      }
      if (!isRecord(authority) || typeof authority.humanMessageId !== "string" || !authority.humanMessageId ||
          !Number.isSafeInteger(authority.turn) || typeof authority.authorizationText !== "string" ||
          !Array.isArray(authority.requestedPlatforms) || typeof authority.useDefaultPlatforms !== "boolean") {
        fail("DIRECT_PUBLISH_AUTHORITY_INVALID", "缺少已确认发布任务的来源绑定（Host 内部错误）", 409);
      }
      const child=internalToken?.token===taskSubsetToken?internalToken.child:null;
      const rootIntentId = child ? internalToken.rootIntentId : publishTaskRootId(authority);
      const currentChildAuthority=child&&child.human_message_id===authority.humanMessageId&&child.turn===authority.turn&&
        child.authorization_text_sha256===bytesDigest(Buffer.from(authority.authorizationText,'utf8'));
      // Only executeTask can issue this token after locating the exact durable
      // child, matching current assets/scope and finding no upload claim. Keep
      // that child's original human message and turn; claimIntent below still wins once.
      if(child&&(!HEX64.test(rootIntentId??'')||child.root_id!==rootIntentId||
          typeof child.human_message_id!=='string'||!child.human_message_id||!Number.isSafeInteger(child.turn)||child.turn<0||
          !HEX64.test(child.authorization_text_sha256??'')||
          (!currentChildAuthority&&internalToken.reuseUnclaimedChild!==true)||
          child.intent_id!==canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:rootIntentId,platform:child.platform,attempt:child.attempt})))
        fail('DIRECT_PUBLISH_AUTHORITY_INVALID','内部子任务必须保留原人工消息身份',409);
      const intentId=child?.intent_id??rootIntentId;
      if (consumed.has(intentId)) fail("DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED", "同一人工消息已执行，禁止工具重复提交", 409);

      const adapter = typeof adapterOrGetter === "function" ? await adapterOrGetter() : adapterOrGetter;
      const supportedPlatforms = Array.isArray(adapter?.platforms) ? adapter.platforms.filter(p => getPlatformRegistration(p)) : [];
      if (typeof adapter?.upload !== "function" || typeof adapter?.submit !== "function") {
        fail("DIRECT_PUBLISH_ADAPTER_UNAVAILABLE", "Host未装配发布适配器", 503);
      }
      const loaded = await loadManifest(workspaceRoot, input.manifestPath);
      const requested = input.platforms === null
        ? manifestPlatforms(loaded.manifest, supportedPlatforms)
        : normalizePlatforms(input.platforms, "platforms");
      // PB-06 safety net for every path (fresh, plan, child): before the claim and any page.
      // A platform without an installed adapter is reported CAPABILITY_UNAVAILABLE below;
      // its missing copy must not stop the platforms that can run.
      await assertCopyWithinLimits(loaded, requested.filter(p => supportedPlatforms.includes(p)), copyLimits);
      if(child&&(requested.length!==1||requested[0]!==child.platform||loaded.digest!==child.manifest_sha256))
        fail('DIRECT_PUBLISH_PLATFORM_SCOPE_MISMATCH','内部子任务仅执行已绑定平台和清单',409);
      if (!authority.useDefaultPlatforms && !platformSubset(requested, authority.requestedPlatforms)) {
        fail("DIRECT_PUBLISH_PLATFORM_SCOPE_MISMATCH", "工具平台集合超出当前人工指令授权范围", 409);
      }
      readResolvedCleanupIntent(authority,child?null:requested);
      for(const platform of requested)assertStructuredRepost(authority,platform);
    assertSchedulesOffered({ platforms: Object.fromEntries(requested.map(p => [p, loaded.manifest.platforms?.[p]])) }, input.publicationModes); assertRequestedPublicationModes(loaded.manifest, requested, input.publicationModes);

      // A local manifest/source mistake has not created a platform page or an
      // external effect. Validate it before consuming the task's durable claim.
      // sealedCopy still verifies these bytes again after the claim.
      const sourceVideo = await resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, requested[0], "video"), "video");

      const publicationAccounts=loaded.manifest.schema_version==='baishang-video-settings-manifest.v1' &&
        typeof loaded.manifest.work_id==='string'&&typeof loaded.manifest.session_id==='string'
        ?verifiedApprovalOf(authority)?.publicationAccounts:null;
      if(publicationAccounts)for(const platform of requested)if(publicationAccounts[platform])assertConfirmedPublicationAccount(publicationAccounts[platform],loaded,platform,sourceVideo.sha256);

      const identityPolicy = makeDirectIdentityPolicy({ intentId, packageId: loaded.manifest.package_id,
        manifestSha256: loaded.digest, authorizationText: authority.authorizationText,
        identityModes: Object.fromEntries(requested.map(p => [p, loaded.manifest.platforms?.[p]?.identity_check_mode])),
        accounts: Object.fromEntries(requested.map(p => [p, loaded.manifest.platforms?.[p]?.account || DEFAULT_ACCOUNTS[p] || "current_session"])), platforms: requested });

      await operations.checkActive();
      const claim = await claimIntent(hostStateRoot, intentId, {
        schema_version: "baishang-direct-human-publish-claim.v1",
        ...(planContext ? {plan_context:planContext} : {}),
        intent_id: intentId,
        human_message_id: authority.humanMessageId,
        turn: authority.turn,
        authorization_text_sha256: bytesDigest(Buffer.from(authority.authorizationText, "utf8")),
        manifest_path: loaded.relativePath,
        manifest_sha256: loaded.digest,
        // Lets a later publish recognise the same video even when the manifest file changed.
        source_video_sha256: sourceVideo.sha256,
        identity_policy_schema: DIRECT_IDENTITY_POLICY_SCHEMA,
        identity_policy_sha256: identityPolicyDigest(identityPolicy),
        requested_platforms: requested,
        requested_publication_modes: publicationModesForReceipt(loaded.manifest, requested),
        ...(child?{task_root_id:rootIntentId,task_child_attempt:child.attempt}:{}),
        claimed_at: new Date(clock()).toISOString(),
      });
      consumed.add(intentId);
      await persistDirectIdentityPolicy(hostStateRoot, identityPolicy);

      const startedAt = new Date(clock()).toISOString();
      const stagingRoot = join(hostStateRoot, "direct-human-staging", `${intentId}-${randomUUID()}`);
      const results = {};
      const disclosureCorrections={};
      const snapshotPlatforms={};
      const deletedPublishedReconciliations={},republishReleases={};
      const uploadLifecycles = [];
      let stagingRetained = false;
      let sourceVideoSha256 = null;
      const warnings = [
        "READY_REGISTRATION_NOT_USED_AS_A_DIRECT_HUMAN_PRECONDITION",
      ];
      try {
        await ensurePrivateDirectory(stagingRoot);
        const manifestHandle=await open(join(stagingRoot,'manifest.json'),fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_NOFOLLOW,0o400);
        try {await manifestHandle.writeFile(loaded.bytes);await manifestHandle.sync();} finally {await manifestHandle.close();}
        let commonVideo = null;
        try {
          if (sourceVideo.declaredSha256 && sourceVideo.declaredSha256 !== sourceVideo.sha256) {
            warnings.push("DECLARED_VIDEO_SHA_DRIFT_OVERRIDDEN_BY_CURRENT_HUMAN_COMMAND");
          }
          commonVideo = await sealedCopy(sourceVideo, join(stagingRoot, `video${extname(sourceVideo.path) || ".mp4"}`));
          sourceVideoSha256 = commonVideo.sha256;
        } catch (error) {
          const failure = operationFailure(error);
          for (const platform of requested) {
            results[platform] = {
              phase: "PREPARE_SOURCE",
              ...failure,
              upload_attempted: false,
              submit_attempted: false,
              upload_attempt_count: 0,
              automatic_external_retry_performed: false,
            };
          }
        }

        if (commonVideo !== null) {
          for (const platform of requested) {
            if (!supportedPlatforms.includes(platform)) {
              results[platform] = {
                status: "CAPABILITY_UNAVAILABLE",
                code: "DIRECT_PUBLISH_PLATFORM_ADAPTER_UNAVAILABLE",
                message: `${platform}未安装Host发布适配器`,
                external_effect: "NOT_ATTEMPTED",
                upload_attempted: false,
                submit_attempted: false,
                upload_attempt_count: 0,
                automatic_external_retry_performed: false,
              };
              continue;
            }
            const platformRoot = join(stagingRoot, platform);
            try {
              await ensurePrivateDirectory(platformRoot);
              const [copySource, portraitSource, landscapeSource] = await Promise.all([
                resolveManifestAsset(loaded, platform, "copy", true),
                resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, platform, "portrait"), `${platform}.portrait_cover`),
                resolveAsset(loaded.baseDir, sourceAsset(loaded.manifest, platform, "landscape"), `${platform}.landscape_cover`),
              ]);
              const sourceText = copyAssetText(copySource,await readFile(copySource.path),{ validatePublication: true });
              const normalizedCopy = normalizeDirectCopy(platform, sourceText);
              if (normalizedCopy.text !== cleanCopyText(sourceText)) warnings.push(`${platform.toUpperCase()}_COPY_NORMALIZED_FOR_DIRECT_EXECUTION`);
              const copy = await sealedText(normalizedCopy.text, join(platformRoot, "copy.txt"));
              const portrait = await sealedCopy(portraitSource, join(platformRoot, `portrait${extname(portraitSource.path) || ".png"}`));
              const landscape = await sealedCopy(landscapeSource, join(platformRoot, `landscape${extname(landscapeSource.path) || ".png"}`));
              // PB-01: what is sealed for upload must be exactly what the user approved.
              const approved = verifiedApprovalOf(authority)?.content;
              if (approved) {
                const expected = approved.platforms?.[platform];
                if (!expected || approved.video_sha256 !== commonVideo.sha256 || expected.copy_text_sha256 !== copy.sha256 ||
                    expected.portrait_sha256 !== portrait.sha256 || expected.landscape_sha256 !== landscape.sha256)
                  fail('PUBLISH_INTENT_CONTENT_CHANGED', '确认后视频、文案或封面已变化，未上传；请重新生成确认卡', 409);
              }
              disclosureCorrections[platform]=await loadDisclosureCorrection(loaded,platform,commonVideo.sha256);
              const plan = basePlan(loaded.manifest, platform, copy, {
                portrait_3_4: portrait,
                landscape_4_3: landscape,
              }, normalizedCopy.workMatch, normalizedCopy.searchQuery ?? null,
                disclosureCorrections[platform]);
              const contentDigest=taskContentDigest(loaded.manifest.package_id,{
                video:{sha256:commonVideo.sha256,byte_size:commonVideo.byteSize},copy:{sha256:copy.sha256},
                portrait:{sha256:portrait.sha256,byte_size:portrait.byteSize},landscape:{sha256:landscape.sha256,byte_size:landscape.byteSize}},plan);
              if(child && contentDigest!==child.content_digest)
                fail('DIRECT_PUBLISH_TASK_CONTENT_CHANGED','封存期间素材变化，未执行平台上传',409);
              snapshotPlatforms[platform] = {
                content_digest: contentDigest,
                assets: Object.fromEntries(Object.entries({video:commonVideo,copy,portrait,landscape})
                  .map(([kind,asset])=>[kind,{path:asset.path,sha256:asset.sha256,byteSize:asset.byteSize}]))
              };
              const diagnosticExpected = {
                platform,
                video: { byteSize: commonVideo.byteSize, sha256: commonVideo.sha256 },
                copyFields: normalizedCopy.diagnosticCopyFields ?? null,
                hostStateRoot,
              };
              const operationBase = {
                platform,
                origin: PLATFORM_ORIGINS[platform],
                plan,
                intentId,
                packageId: loaded.manifest.package_id,
                packageDigest: loaded.digest,
                identityCheckMode: identityPolicy.policies[platform].mode,
                accountClaimKey: identityPolicy.policies[platform].accountClaimKey,
                directHumanExecution: true,
                ...onStepFor(adapter, intentId, platform),
              };
              await checkPublicationModeCapability(adapter, operationBase);
              await ensureExplicitIdentityOnce(hostStateRoot, identityPolicy, platform, adapter);
              let upload = null;
              const uploadAttemptCount = 1;
              const sealedAssets = {
                video: commonVideo,
                copy,
                covers: { portrait_3_4: portrait, landscape_4_3: landscape },
              };
              try {
                await composeBindings.assertNoUnresolvedScopes({
                  intent_id: intentId,
                  package_id: loaded.manifest.package_id,
                  source_video_sha256: commonVideo.sha256,
                  platform,
                });
              } catch (error) {
                const persistProof=async(id,proof)=>{
                  const receipt=await persistResumeReceipt(hostStateRoot,id,proof);
                  if(!receipt.persisted)return receipt;
                  for(const path of [receipt.path,dirname(receipt.path)]) {
                    const handle=await open(path,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);
                    try{await handle.sync();}finally{await handle.close();}
                  }
                  return receipt;
                };
                if (error instanceof ComposePageBindingError && error.scopeBlocker?.submit_attempt_count === 1 &&
                    hasAuthorityRepost(authority,platform)) {
                  const previous=await composeBindings.loadByIntentPlatform({intent_id:error.scopeBlocker.intent_id,platform});
                  const originalReceipt=await publishedRepostReceipt(previous.owner.intent_id,platform,loaded,commonVideo.sha256);
                  deletedPublishedReconciliations[platform]=await reconcileDeletedPublishedWork({
                    stored:previous,authority,originalReceipt,packageId:loaded.manifest.package_id,
                    sourceVideoSha256:commonVideo.sha256,manifestSha256:loaded.digest,platform,
                    identityCheckMode:operationBase.identityCheckMode,workMatch:normalizedCopy.workMatch,
                    adapter,composeBindings,clock,persistProof,
                  });
                  await composeBindings.assertNoUnresolvedScopes({intent_id:intentId,
                    package_id:loaded.manifest.package_id,source_video_sha256:commonVideo.sha256,platform});
                } else if (error instanceof ComposePageBindingError && error.scopeBlocker?.submit_attempt_count === 1 &&
                    hasAuthorityRepublish(authority,platform)) {
                  const previous=await composeBindings.loadByIntentPlatform({intent_id:error.scopeBlocker.intent_id,platform});
                  republishReleases[platform]=await releaseSubmittedPageForRepublish({
                    stored:previous,authority,newIntentId:intentId,packageId:loaded.manifest.package_id,
                    sourceVideoSha256:commonVideo.sha256,manifestSha256:loaded.digest,platform,composeBindings,clock,persistProof,
                  });
                  await composeBindings.assertNoUnresolvedScopes({intent_id:intentId,
                    package_id:loaded.manifest.package_id,source_video_sha256:commonVideo.sha256,platform});
                } else if (error instanceof ComposePageBindingError) {
                  throw lifecycleFailure("同平台同源视频或同package已有未决页面归属，禁止启动新upload");
                } else {
                  throw error;
                }
              }
              const lifecycle = createComposePageLifecycle({
                store: composeBindings,
                intentId,
                packageId: loaded.manifest.package_id,
                sourceVideoSha256: commonVideo.sha256,
                platform,
              });
              uploadLifecycles.push(lifecycle);
              try {
                upload = await adapter.upload({
                  ...operationBase,
                  manifestPath: loaded.path,
                  sealedAssets,
                  idempotencyKey: `${intentId}:${platform}:upload`,
                  composePageLifecycle: lifecycle.api,
                });
              } catch (error) {
                try {
                  await lifecycle.terminalizeDefinitive(error);
                } catch (terminalError) {
                  error = terminalError;
                }
                const failure = operationFailure(error, diagnosticExpected);
                const noWechatFileSelection = platform === 'wechat_channels' && failure.external_effect === 'NOT_APPLIED' &&
                  failure.file_selection_attempted === false && failure.upload_started === false;
                results[platform] = {
                  phase: "UPLOAD",
                  ...failure,
                  upload_attempted: !noWechatFileSelection,
                  submit_attempted: false,
                  upload_attempt_count: uploadAttemptCount,
                  automatic_external_retry_performed: false,
                };
              }
              if (upload === null) continue;
              const preparedBinding = lifecycle.current();
              if (preparedBinding?.state?.state !== COMPOSE_PAGE_BINDING_STATES.PREPARED ||
                  preparedBinding.state.submit_attempt_count !== 0 ||
                  preparedBinding.prepared_state === null) {
                const error = lifecycleFailure(
                  "适配器返回上传成功前未持久化PREPARED页面归属",
                  "UNCERTAIN",
                );
                results[platform] = {
                  phase: "UPLOAD",
                  ...operationFailure(error, diagnosticExpected),
                  upload_attempted: true,
                  submit_attempted: false,
                  upload_attempt_count: uploadAttemptCount,
                  automatic_external_retry_performed: false,
                };
                continue;
              }
              let publicationModePreflight = null;
              if (getPlatformRegistration(platform)) {
                try {
                  await operations.checkActive(platform);
                  publicationModePreflight = await publicationPreflight(adapter, operationBase, preparedBinding, upload.uploadRef, clock);
                } catch (error) {
                  results[platform] = {
                    phase: 'SUBMIT_PREFLIGHT', ...operationFailure(error, diagnosticExpected),
                    upload_ref: upload.uploadRef ?? null, upload_attempted: true, submit_attempted: false,
                    upload_attempt_count: uploadAttemptCount, automatic_external_retry_performed: false,
                    cover_evidence: safeCoverEvidence(platform, sealedAssets, upload)
                  };
                  continue;
                }
              }
              let submitClaimed = false;
              try {
                await operations.checkActive(platform);
                await lifecycle.claimSubmitAttempt();
                submitClaimed = true;
                const submitStartedAt = clock();
                const submission = await adapter.submit({
                  ...operationBase,
                  uploadRef: upload.uploadRef,
                  idempotencyKey: `${intentId}:${platform}:submit`,
                });
                const finalEnvelope = safeFinalManagementEnvelope(
                  platform,
                  submission,
                  sealedAssets,
                  upload,
                  hostStateRoot,
                  { onlySelf: normalizePublicationMode(platform, plan).visibility === 'ONLY_SELF' },
                ) ?? visibleSubmissionEnvelope(platform,submission,sealedAssets,upload,plan.work_match.text,clock());
                if (finalEnvelope !== null) {
                  await lifecycle.api.recordTerminal({
                    video_file_binding_sha256: preparedBinding.state.video_file_binding_sha256,
                  });
                }
                results[platform] = {
                  status: finalEnvelope?.platformRejected === true
                    ? "PLATFORM_REJECTED"
                    : (finalEnvelope?.processing ? "SUBMITTED_PROCESSING" : finalEnvelope !== null ? "SUBMITTED" : "SUBMISSION_UNCONFIRMED"),
                  upload_ref: upload.uploadRef ?? null,
                  submission_ref: typeof submission?.submissionRef === "string" &&
                      submission.submissionRef.length <= 600 && !CONTROL.test(submission.submissionRef)
                    ? submission.submissionRef
                    : null,
                  management_status: finalEnvelope?.managementStatus ?? "UNKNOWN",
                  management_row: finalEnvelope?.managementRow ?? null,
                  management_row_identity: finalEnvelope?.managementRowIdentity ?? null,
                  management_evidence: finalEnvelope?.managementEvidence ?? null,
                  management_visible_evidence: finalEnvelope?.visibleManagementEvidence ?? null,
                  management_screenshot_evidence: safeScreenshotReference(
                    submission?.managementScreenshotEvidence,
                    hostStateRoot,
                  ),
                  cover_evidence: finalEnvelope?.coverEvidence ?? safeCoverEvidence(platform, sealedAssets, upload, submission),
                  selector_strategies: safeSelectorStrategies(submission?.selectorStrategies ?? upload?.selectorStrategies),
                  ...(platform==='douyin'?{video_verification_policy:safeDouyinVideoVerification(submission?.videoVerification,sealedAssets.video.sha256)}:{}),
                  upload_attempted: true,
                  submit_attempted: true,
                  upload_attempt_count: uploadAttemptCount,
                  automatic_external_retry_performed: false,
                  // A submit click is not proof. A newly observed matching
                  // management row with explicit published state is.
                  final_publication_verified: finalEnvelope?.managementStatus === 'PUBLISHED',
                  external_effect: finalEnvelope?.platformRejected === true
                    ? "PLATFORM_REJECTED"
                    : (finalEnvelope !== null ? "PLATFORM_ACCEPTED" : "UNKNOWN"),
                  ...publicationOutcome(submission, operationBase, preparedBinding, upload.uploadRef,
                    submitStartedAt, clock(), finalEnvelope, publicationModePreflight),
                };
              } catch (error) {
                try {
                  if (submitClaimed) await lifecycle.terminalizeDefinitive(error);
                } catch (terminalError) {
                  error = terminalError;
                }
                results[platform] = {
                  phase: submitClaimed ? "SUBMIT" : "SUBMIT_PREFLIGHT",
                  upload_ref: upload.uploadRef ?? null,
                  upload_attempted: true,
                  submit_attempted: submitClaimed,
                  upload_attempt_count: uploadAttemptCount,
                  automatic_external_retry_performed: false,
                  cover_evidence: safeCoverEvidence(platform, sealedAssets, upload),
                  selector_strategies: safeSelectorStrategies(isRecord(error?.selector_strategy?.steps) ? error.selector_strategy : upload?.selectorStrategies),
                  ...operationFailure(error, diagnosticExpected),
                };
              }
            } catch (error) {
              results[platform] = {
                phase: "PREPARE_ASSETS",
                ...operationFailure(error, { platform }),
                upload_attempted: false,
                submit_attempted: false,
                upload_attempt_count: 0,
                automatic_external_retry_performed: false,
              };
            }
          }
        }
      } finally {
        // A retained compose page can still be streaming a File, and resume
        // must be able to hash that same File. Never unlink its backing bytes
        // merely because this tool call returned an uncertain result.
        stagingRetained = uploadLifecycles.some(lifecycle => {
          const current = lifecycle.current();
          return current !== null && current.state.state !== COMPOSE_PAGE_BINDING_STATES.TERMINAL;
        });
        if (!stagingRetained) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
      }

      const submitted = requested.filter((platform) => ['SUBMITTED','SUBMITTED_PROCESSING'].includes(results[platform]?.status));
      const uploadAttempted = requested.some((platform) => results[platform]?.upload_attempted === true);
      const submitAttempted = requested.some((platform) => results[platform]?.submit_attempted === true);
      const receipt = {
        schema_version: DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA,
        ...(planContext ? {plan_context:planContext} : {}),
        status: submitted.length === requested.length
          ? "SUBMITTED_ALL_REQUESTED"
          : submitted.length > 0 ? "PARTIAL_SUBMITTED" : "NO_PLATFORM_CONFIRMED_SUBMITTED",
        intent_id: intentId,
        package_id: loaded.manifest.package_id,
        manifest_path: loaded.relativePath,
        manifest_sha256: loaded.digest,
        source_video_sha256: sourceVideoSha256,
        ...(child?{task_child:child}:{}),
        ...(publicationAccounts?{confirmed_accounts:Object.fromEntries(requested.filter(p=>publicationAccounts[p]).map(p=>[p,publicationAccounts[p]]))}:{}),
        identity_policy: { schema_version: DIRECT_IDENTITY_POLICY_SCHEMA, sha256: identityPolicyDigest(identityPolicy),
          platforms: Object.fromEntries(requested.map(p => [p, { mode: identityPolicy.policies[p].mode,
            target_account_mode: identityPolicy.policies[p].mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT
              ? "CURRENT_AUTHENTICATED_SESSION" : "EXACT_EXPECTED_ACCOUNT" }])) },
        requested_platforms: requested,
        requested_publication_modes: publicationModesForReceipt(loaded.manifest, requested),
        results,
        disclosure_corrections:disclosureCorrections,
        deleted_published_reconciliations:deletedPublishedReconciliations,
        ...(Object.keys(republishReleases).length?{intentional_republish_releases:republishReleases}:{}),
        staging_retained: stagingRetained,
        staging_retention_reason: stagingRetained ? "UNRESOLVED_OWNED_COMPOSE" : null,
        retained_staging_path: stagingRetained ? stagingRoot : null,
        manifest_snapshot: stagingRetained ? {sha256:loaded.digest,byte_size:loaded.bytes.length,platforms:snapshotPlatforms} : null,
        warnings: [...new Set(warnings)],
        started_at: startedAt,
        finished_at: new Date(clock()).toISOString(),
        internal_governance_preconditions_used: true,
        ready_registration_precondition_used: false,
        adapter_safety_checks_required: DIRECT_HUMAN_ADAPTER_SAFETY_CHECKS,
        additional_human_confirmation_requested: false,
        continued_after_platform_failure: true,
        upload_attempted: uploadAttempted,
        submit_attempted: submitAttempted,
        automatic_external_retry_performed: false,
        maximum_video_upload_attempts_per_platform: 1,
        maximum_submit_clicks_per_platform: 2,
        maximum_submit_transactions_per_platform: 1,
        maximum_submit_control_clicks_by_platform: MAX_SUBMIT_CONTROL_CLICKS_BY_PLATFORM,
        durable_single_message_claim: { path: claim.path, sha256: claim.sha256 },
        final_publication_verified: requested.length > 0 && requested.every(p => results[p]?.final_publication_verified === true),
      };
      const persisted = await persistReceipt(hostStateRoot, receipt);
      return { ...receipt, receipt_persisted: persisted.persisted, receipt: persisted };
    },
  });
  return Object.freeze({
    ...api,
    bindHostManifestAccess(access) {
      if (hostManifestAccess || typeof access?.resolve !== 'function' || typeof access?.readOnly !== 'function')
        throw new TypeError('Host manifest access may be bound only once');
      hostManifestAccess = access;
    },
    observeEffects,
    prepareConfirmationCard: (input, { signal } = {}) => operations.run(signal, () => api.prepareConfirmationCard(input)),
    readManifestBinding: (...args) => api.readManifestBinding(...args),
    applyPublicationChoice: (input) => applyPublicationChoiceToManifest(workspaceRoot, clock, input, { loadManifest, locked: platform => modeLocked(input?.manifestPath, platform) }),
    taskOrigin: (intentId) => api.taskOrigin(intentId),
    taskPlatforms: (intentId) => api.taskPlatforms(intentId),
    runTask: (input, authority, { signal } = {}) => runEffectOperation(signal, () => (assertVerified(authority, input?.platforms ?? null), withTaskStateContext(authority, () => api.runTask(input, authority))), activePlanCheck(authority)),
    reconcileDeletedDraft: (input, authority, { signal } = {}) => operations.run(signal, () => api.reconcileDeletedDraft(input, authority), activePlanCheck(authority)),
    readStatus: (input, { signal } = {}) => operations.run(signal, () => api.readStatus(input)),
    readFollowupStatus: (input, { signal } = {}) => operations.run(signal, () => readOriginal(() => readFollowupStatus(input))),
    inspectOriginalBrowser: (...args) => operations.run(undefined, () => readOriginal(() => inspectOriginalBrowser(...args))),
    listChannelsAccountCandidates,
    observeOriginalOperation: (input, context, {signal} = {}) => operations.run(signal, () => observeOriginalOperation(input, context)),
    readOriginalPublicationStatus: (input, { signal } = {}) => operations.run(signal, () => readOriginal(() => readOriginalPublicationStatus(input))),
    readReuploadBinding: (input, {signal} = {}) => operations.run(signal, () => readReuploadBinding(input)),
    resumeCompose: (input, authority, { signal } = {}) => runEffectOperation(signal, () => (assertVerified(authority, [input?.platform]), withTaskStateContext(authority, () => api.resumeCompose(input, authority))), activePlanCheck(authority)),
    publish: (input, authority, internalToken, { signal } = {}) => runEffectOperation(signal, () => (assertVerified(authority, input?.platforms ?? null), withTaskStateContext(authority, () => api.publish(input, authority, internalToken))), activePlanCheck(authority)),
    // Repaired pre-file failures have no upload to resume. Lift only that exact
    // task's obsolete same-error stop; the ordinary card and claim still follow.
    recoverBeforeFileSupport: ({manifestPath,taskId,platform}) => readOriginal(async()=>{
      if(platform!=='kuaishou')return false;
      const row=await taskStates?.get(taskId,platform);
      if(row?.needs_support?.code!=='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN')return false;
      const receipt=await taskReceipt(row.intent_id);
      if(!HEX64.test(receipt?.task_child?.executor_revision??'')||receipt.task_child.executor_revision===await recoveryRevision())return false;
      const proof=await beforeFileManagementRead({manifestPath,platform,intentId:row.intent_id},undefined,true);
      if(!proof)return false;
      await taskStates.clearSupportHold(row.work,platform,{taskId,reason:'REPAIRED_BEFORE_FILE_EXECUTOR',assertCurrent:()=>proof.assertCurrent()});
      return true;
    }),
    taskStates,
    // A read of the parent page can locate its existing task for a copy-only work revision.
    // A new confirmation still checks the revision content, account and original page before any mutation.
    async parentTaskForCopyRead(manifestPath, read) {
      const platform = 'wechat_channels';
      if (read?.platform !== platform || read.external_writes_performed !== false ||
          read.submit_attempted !== false || read.upload_attempted !== false) return null;
      const boundRead = read.schema_version === 'baishang-bound-compose-status-read.v1';
      if (read.receipt_persisted !== true || (boundRead
        ? !['READ_UNCERTAIN','BOUND_COMPOSE_INSPECTED'].includes(read.status) || read.inspection?.submit_attempt_count !== 0
        : read.schema_version !== 'baishang-management-status-read.v1' ||
          read.inspection?.read_completed !== true || read.compose_scope?.code !== 'COMPOSE_PAGE_BINDING_SCOPE_UNRESOLVED')) return null;
      let intentId = boundRead ? read.intent_id : read.compose_scope.blocker?.intent_id;
      if (!HEX64.test(intentId ?? '')) return null;
      const loaded = await loadManifest(workspaceRoot, manifestPath);
      const revision = loaded.workRevision, request = revision?.request;
      if (!loaded.hostBound || request?.action !== 'repair' || !request.coverRevision?.platformCopy?.[platform] ||
          request.workId !== revision.workId || request.operationId !== loaded.manifest.operation_id ||
          request.version !== revision.baseVersion || revision.version <= request.version ||
          read.package_id !== revision.task.taskId || read.manifest_sha256 !== loaded.digest || read.manifest_path !== loaded.relativePath ||
          !HEX64.test(read.source_video_sha256 ?? '')) return null;
      let original = await taskReceipt(intentId);
      if (original?.execution_kind === 'BOUND_COPY_REVISION') {
        const audit = original;
        if (audit.submit_attempted !== false || audit.results?.[platform]?.submit_attempted !== false) return null;
        const proof = await verifyCopyRevisionReceipt(audit, loaded);
        intentId = proof.intent_id;
        original = await taskReceipt(intentId, false, proof.original_receipt_sha256);
        if (!audit.task_child || !original?.task_child || audit.task_child.root_id !== original.task_child.root_id ||
            canonicalDigest(await taskChild(audit.task_child.root_id,platform,audit.task_child.attempt)) !== canonicalDigest(audit.task_child)) return null;
      }
      const child = original?.task_child;
      if (child?.platform !== platform || child.intent_id !== intentId || original.plan_context ||
          !HEX64.test(child.root_id ?? '') || original.package_id !== read.package_id ||
          original.source_video_sha256 !== read.source_video_sha256 || original.submit_attempted !== false ||
          original.results?.[platform]?.submit_attempted !== false ||
          child.manifest_sha256 !== original.manifest_sha256 || child.manifest_path !== original.manifest_path ||
          child.package_id !== read.package_id || child.source_video_sha256 !== read.source_video_sha256 ||
          canonicalDigest(await taskChild(child.root_id, platform, child.attempt)) !== canonicalDigest(child)) return null;
      const base = await readOriginal(() => loadManifest(workspaceRoot, original.manifest_path));
      if (!base.hostBound || base.digest !== original.manifest_sha256 ||
          [base,loaded].some(m => m.manifest.work_id !== revision.workId || m.manifest.session_id !== revision.task.sessionId ||
            m.manifest.task_id !== revision.task.taskId || m.manifest.package_id !== revision.task.taskId ||
            m.manifest.version !== m.workRevision?.version) ||
          base.workRevision?.workId !== revision.workId || base.workRevision?.version !== request.version ||
          canonicalDigest(base.workRevision?.task) !== canonicalDigest(revision.task)) return null;
      const page = await composeBindings.loadByIntentPlatform({intent_id:intentId, platform});
      const row = await soleCopyTask(child.root_id,read.package_id,read.source_video_sha256,platform);
      if (!row || row.intent_id !== intentId ||
          page.owner.upload_idempotency_key !== intentId + ':' + platform + ':upload' ||
          page.owner.origin !== PLATFORM_ORIGINS[platform] || page.state.video_file_binding_sha256 !== read.source_video_sha256 ||
          !['FILE_BOUND','PREPARED'].includes(page.state.state) || page.state.submit_attempt_count !== 0 ||
          page.owner.package_id !== read.package_id || page.owner.source_video_sha256 !== read.source_video_sha256 ||
          row.submit_actions !== 0 || row.publication !== 'NOT_SUBMITTED') return null;
      if (!original.confirmed_accounts?.[platform])
        fail('PUBLICATION_READ_BINDING_INVALID','原任务缺少已确认的视频号账号，未继续',409);
      const account = await verifiedOriginalAccount({platform,intentId,manifestSha256:original.manifest_sha256,videoSha256:read.source_video_sha256}, original, base);
      if (account.confirmation_intent_id !== row.authorization?.intent_id ||
          canonicalDigest(await soleCopyTask(child.root_id,read.package_id,read.source_video_sha256,platform)) !== canonicalDigest(row))
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','读取期间原发布任务或确认授权与当前记录不一致，未继续',409);
      await base.assertCurrent();
      await loaded.assertCurrent();
      return row;
    },
    async matchesOriginalSubmission(intentId, read) {
      if (!HEX64.test(intentId ?? '') || (read.intent_id != null && read.intent_id !== intentId) ||
          !HEX64.test(read.manifest_sha256 ?? '') || !HEX64.test(read.source_video_sha256 ?? '')) return false;
      const original = await taskReceipt(intentId).catch(() => null);
      if (!original) return null;
      return original.requested_platforms?.includes(read.platform) === true && original.manifest_path === read.manifest_path &&
        original.package_id === read.package_id && original.manifest_sha256 === read.manifest_sha256 &&
        original.source_video_sha256 === read.source_video_sha256;
    },
    // PB-09: the task (root intent) a per-platform intent belongs to, from its claim.
    taskRootOf: async (intentId) => {
      if (!HEX64.test(intentId ?? '')) return null;
      try { const claim = JSON.parse(await readFile(join(await realpath(hostStateRoot), 'direct-human-claims', `${intentId}.json`), 'utf8'));
        return HEX64.test(claim?.task_root_id ?? '') ? claim.task_root_id : intentId; } catch (error) { if(error.code!=='ENOENT')return intentId; }
      // Copy revisions audit the original page and intentionally have no upload claim.
      const receipt=await taskReceipt(intentId);
      if(receipt?.execution_kind!=='BOUND_COPY_REVISION')return intentId;
      const child=receipt.task_child;
      if(child?.intent_id!==intentId||child.platform!=='wechat_channels'||!HEX64.test(child.root_id??'')||
        !Number.isSafeInteger(child.attempt)||child.attempt<1||child.attempt>3)
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订子任务根绑定无效',409);
      await readOriginal(async()=>{
        const loaded=await originalTaskManifest(receipt,child.platform);
        await verifyCopyRevisionReceipt(receipt,loaded);
        await loaded.assertCurrent();
      });
      await hostManifestAccess?.assertCurrent?.();
      if(canonicalDigest(await taskReceipt(intentId))!==canonicalDigest(receipt)||
        canonicalDigest(await taskChild(child.root_id,child.platform,child.attempt))!==canonicalDigest(child))
        fail('DIRECT_PUBLISH_TASK_RECORD_INVALID','修订子任务根绑定已变化',409);
      return child.root_id;
    },
    close: (...args) => {
      effectsClosed = true;
      if (BOUND_ADAPTERS.get(hostStateRoot)?.owner === boundAdapterOwner) BOUND_ADAPTERS.delete(hostStateRoot);
      const result = operations.close(...args);
      result.then(() => { effectsDrained = true; }, () => {});
      return result;
    },
  });
}
