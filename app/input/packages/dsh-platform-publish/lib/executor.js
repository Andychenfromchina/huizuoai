import { randomUUID } from "node:crypto";
import { chmod, copyFile, link, lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CREATOR_IDENTITY_CHECK_MODES, CREATOR_IDENTITY_MATCH_STATES,
  CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM, CURRENT_SESSION_HUMAN_COMMAND_CHANNEL,
  MAX_READ_EVIDENCE_AGE_MS, OFFLINE_TEST_CHANNEL,
  PlatformBridgeError, PLATFORMS, PLATFORM_ORIGINS, bytesDigest, canonicalDigest,
  creatorReadAccountPolicy, exactKeys, fileDigest, humanAccountCheckIntentId,
  humanPublishIntentRootCallId, isRecord, normalizeHumanCommandText, parseGovernancePublishing,
  parseJsonNoDuplicates, readJsonFile, relativePosix,
  sanitizeAdapterResult, secureExistingPath, secureWorkspace, validateApproval,
  validateCreatorReadManagementProof, validateCreatorReadReceipt, validateGateApprovalContentException, validateJob, validateManifest,
  validateContinuationBinding, validateManualContinuationScope, validateRetryBinding
} from "./contracts.js";
import {
  PlatformPublishLedger, deriveSubmittedBatchOutcome, validateManagementMetadata
} from "./ledger.js";
import { createGateRunner } from "./gate.js";
import { resolvePublishTarget } from "./publish-targets.js";

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_RECEIPT_BYTES = 256 * 1024;
const READ_RECEIPT_NAME = "platform-creator-read-receipt.json";
const ACCOUNT_IDENTITY_DIAGNOSTIC_DIRECTORY = "account-identity-diagnostics";
const RECOVERY_READ_RECEIPT_NAME = "platform-publish-recovery-read-receipt.json";
const RETRY_GRANT_RECEIPT_NAME = "platform-publish-retry-grant.json";
const MANUAL_RECONCILIATION_READ_RECEIPT_NAME = "platform-publish-manual-reconciliation-read-receipt.json";
const MANUAL_CONTINUATION_GRANT_RECEIPT_NAME = "platform-publish-manual-continuation-grant.json";
const CREATOR_LOGIN_CHECKPOINT_TTL_MS = 10 * 60_000;
const CREATOR_LOGIN_CHALLENGE_CODES = new Set([
  "DOUYIN_LOGIN_REQUIRED",
  "WECHAT_LOGIN_REQUIRED",
  "KUAISHOU_LOGIN_REQUIRED"
]);
const PUBLISH_CLAIM_NAME = "platform-publish-output-claim.json";
const PUBLISH_RECEIPT_NAME = "platform-publish-receipt.json";
// PB-01: the legacy job/approval executor (creator read, account identity read,
// commit, recovery and manual-continuation grants, login-checkpoint resume) was
// authorized by one exact chat sentence. It has not been registered as a Host
// tool since 0.8.3 and is now retired: every write-capable entry fails closed.
// Read-only parsing of its historical receipts, ledgers and grants remains.
export function retiredLegacyPublishPath(label) {
  const error = new PlatformBridgeError("LEGACY_PUBLISH_PATH_RETIRED",
    `${label}属于已停用的旧审批链；发布只接受确认卡发布确认或已审批计划`, 410);
  error.outcome = "DEFINITIVE_NOT_APPLIED";
  error.external_writes_performed = false;
  throw error;
}
const PATH_CONTROL = /[\u0000-\u001f\u007f]/;
const JOB_PATH_POLICY_MESSAGE = "jobPath 必须是工作区内的相对路径（可位于 publish-jobs/ 等工作区目录）";
const APPROVAL_PATH_POLICY_MESSAGE = "approvalPath 必须位于工作区 approved/ 目录（例如 approved/publish-approval-v1.json）；publish-records/ 和内容包目录不允许存放批准记录";
const RECOVERY_RECEIPT_KEYS = new Set([
  "schema_version", "read_id", "approval_id", "prior_run_state", "prior_operation_state", "job_id", "job_digest",
  "package_id", "package_digest", "platform", "account", "decision", "evidence", "evidence_digest",
  "observed_at", "session_call_id", "session_root_call_id", "adapter_calls", "retry_grant_issued",
  "claim_bypass_enabled", "automatic_retry_performed", "external_write_performed",
  "final_publication_verified", "next_action"
]);
const RECOVERY_ADAPTER_CALL_KEYS = new Set(["inspect_uncertain_upload", "read_creator", "upload", "submit"]);
const RETRY_GRANT_PUBLIC_KEYS = new Set([
  "grantId", "sourceApprovalId", "packageId", "packageDigest", "recoveryDecision",
  "recoveryReceiptPath", "recoveryReceiptSha256", "recoveryEvidenceDigest", "recoveryDepth",
  "reissueBudget", "authorizationCommandDigest", "issuanceSessionCallId", "issuanceSessionRootCallId",
  "issuedAt", "expiresAt", "active"
]);
const MANUAL_RECONCILIATION_RECEIPT_KEYS = new Set([
  "schema_version", "read_id", "uncertain_successor_approval_id", "original_approval_id",
  "prior_run_state", "prior_operation_state", "job_id", "job_digest", "package_id",
  "package_digest", "platform", "account", "decision", "evidence", "evidence_digest",
  "observed_at", "session_call_id", "session_root_call_id", "adapter_calls",
  "does_not_prove_never_applied", "does_not_clear_upload_uncertain", "authorizes_retry",
  "authorizes_publish", "external_write_performed", "final_publication_verified", "next_action"
]);
const MANUAL_CONTINUATION_GRANT_PUBLIC_KEYS = new Set([
  "grantId", "rootId", "sourceApprovalId", "retrySuccessorApprovalId", "packageId",
  "packageDigest", "douyinAccount", "douyinAssetSha256", "manualReadId",
  "reconciliationDecision", "reconciliationReceiptPath", "reconciliationReceiptSha256",
  "reconciliationEvidenceDigest", "continuationDepth", "lineageDepth",
  "continuationBudget", "platformBudgets", "stopOnAnyUncertain", "retryBinding",
  "authorizationCommandDigest", "issuanceSessionCallId", "issuanceSessionRootCallId",
  "issuedAt", "expiresAt", "active"
]);
const MANUAL_PLATFORM_BUDGET_KEYS = new Set(PLATFORMS);
const MANUAL_PLATFORM_PHASE_BUDGET_KEYS = new Set(["upload", "submit"]);
const MANUAL_RETRY_BINDING_PUBLIC_KEYS = new Set([
  "retryGrantId", "originalApprovalId", "recoveryReceiptPath", "recoveryReceiptSha256",
  "recoveryEvidenceDigest", "retryDepth"
]);
const MANUAL_OUTPUT_CLAIM_KEYS = new Set([
  "schema_version", "approval_id", "approval_record_digest", "session_call_id",
  "session_root_call_id", "approval_channel", "preflight_binding_digest", "job_id",
  "job_digest", "package_id", "package_digest", "sealed_staging_digest", "claimed_at",
  "retry_binding", "continuation_binding"
]);
const MANUAL_UPLOAD_DIAGNOSTIC_BY_CODE = new Map([
  "VIDEO_FILE_INPUT", "COMPOSE_READY", "COPY_BINDING", "VERTICAL_COVER",
  "HORIZONTAL_COVER", "COVER_QUALITY", "AIGC_DISCLOSURE", "COMPOSE_EVIDENCE"
].map((stage) => [`DOUYIN_UPLOAD_${stage}_UNCERTAIN`, stage]));
MANUAL_UPLOAD_DIAGNOSTIC_BY_CODE.set("DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN", "COMPOSE_READY");

export class AdapterOperationError extends Error {
  constructor(message, { outcome = "UNCERTAIN", code = "ADAPTER_CALL_UNCERTAIN" } = {}) {
    super(message);
    this.name = "AdapterOperationError";
    this.outcome = outcome;
    this.code = code;
  }
}

const DEFAULT_HOST_STATE_ROOT = join(homedir(), ".dsh", "host-state", "baishang-platform-publish");

function inside(parent, child) {
  const part = relative(parent, child);
  return part === "" || (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part));
}

function exactInput(value, fields, label) {
  if (!isRecord(value) || Object.keys(value).length !== fields.length || fields.some((key) => typeof value[key] !== "string") || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new PlatformBridgeError("INVALID_REQUEST", `${label}只允许字段 ${fields.join(", ")}`, 400);
  }
  return value;
}

function assertPublishRequestPathPolicy(workspace, { jobPath, approvalPath }) {
  if (typeof jobPath !== "string" || !jobPath || isAbsolute(jobPath) || PATH_CONTROL.test(jobPath) || !inside(workspace, resolve(workspace, jobPath))) {
    throw new PlatformBridgeError("JOB_PATH_INVALID", JOB_PATH_POLICY_MESSAGE, 400);
  }
  const approvedRoot = resolve(workspace, "approved");
  const approvalCandidate = typeof approvalPath === "string" && approvalPath && !isAbsolute(approvalPath) && !PATH_CONTROL.test(approvalPath)
    ? resolve(workspace, approvalPath)
    : null;
  if (approvalCandidate === null || approvalCandidate === approvedRoot || !inside(approvedRoot, approvalCandidate)) {
    throw new PlatformBridgeError("APPROVAL_PATH_OUTSIDE_APPROVED", APPROVAL_PATH_POLICY_MESSAGE, 400);
  }
}

function assertWorkspaceJobPathPolicy(workspace, jobPath) {
  if (typeof jobPath !== "string" || !jobPath || isAbsolute(jobPath) || PATH_CONTROL.test(jobPath) || !inside(workspace, resolve(workspace, jobPath))) {
    throw new PlatformBridgeError("JOB_PATH_INVALID", JOB_PATH_POLICY_MESSAGE, 400);
  }
}

function safeRef(value, label) {
  if (typeof value !== "string" || !SAFE_REF.test(value)) throw new PlatformBridgeError("ADAPTER_RESULT_INVALID", `${label}无效`, 409);
  return value;
}

function canonicalManagementStatus(value) {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(text)) return text;
  if (/审核未通过|未通过|已驳回|驳回|发布失败|已下架|违规/.test(text)) return "REJECTED";
  if (/审核中|处理中|待审核|待发布|原创审核中|审核通过待发布/.test(text)) return "UNDER_REVIEW";
  if (/已发布|发布成功|发表成功|已发表/.test(text)) return "PUBLISHED";
  return null;
}

function managementMetadata(platform, submission) {
  if (submission.finalPublicationVerified === true) {
    throw new Error(`${platform} adapter不得把管理页行状态宣称为最终发布核验`);
  }
  const candidates = [
    submission.managementStatus,
    submission.platformState,
    isRecord(submission.evidence) ? submission.evidence.management_state : undefined
  ];
  const statuses = [...new Set(candidates.map(canonicalManagementStatus).filter(Boolean))];
  if (statuses.length !== 1) throw new Error(`${platform}管理页状态缺失、未知或互相矛盾`);
  const status = statuses[0];
  const evidenceEntries = Object.entries({
    managementStatus: submission.managementStatus,
    platformState: submission.platformState,
    managementRowDigest: submission.managementRowDigest,
    managementRow: submission.managementRow,
    managementEvidence: submission.managementEvidence,
    evidence: submission.evidence
  }).filter(([, value]) => value !== undefined);
  const adapterEvidence = Object.fromEntries(evidenceEntries);
  const rowDigest = HEX64.test(submission.managementRowDigest ?? "")
    ? submission.managementRowDigest
    : canonicalDigest(submission.managementRow ?? submission.evidence?.row_text ?? adapterEvidence);
  const statusTextSource = submission.managementRow?.statusText ?? submission.evidence?.management_state ??
    submission.managementStatus ?? submission.platformState ?? status;
  const statusText = String(statusTextSource).replace(/\s+/g, " ").trim().slice(0, 300) || status;
  const summary = {
    schema_version: "baishang-platform-management-evidence-summary.v1",
    platform,
    status,
    row_digest: rowDigest,
    status_text: statusText,
    adapter_evidence_digest: canonicalDigest(adapterEvidence)
  };
  return validateManagementMetadata(platform, status, summary);
}

async function safeOutputDir(workspace, raw, { empty = true } = {}) {
  const publishRoot = resolve(workspace, "publish-records");
  const rootInfo = await lstat(publishRoot).catch(() => null);
  if (!rootInfo || !rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new PlatformBridgeError("PUBLISH_ROOT_UNAVAILABLE", "publish-records必须是安全目录", 500);
  const output = await secureExistingPath(workspace, raw, "output_dir", publishRoot);
  if (!output.info.isDirectory()) throw new PlatformBridgeError("INVALID_OUTPUT", "output_dir必须是目录");
  if (empty && (await readdir(output.actual)).length !== 0) throw new PlatformBridgeError("OUTPUT_NOT_EMPTY", "output_dir必须是全新空目录", 409);
  return output.actual;
}

async function assertJsonSnapshot(workspace, record, label, allowedRoot = workspace) {
  const current = await readJsonFile(workspace, relativePosix(workspace, record.actual), label, allowedRoot);
  if (bytesDigest(current.bytes) !== bytesDigest(record.bytes)) {
    throw new PlatformBridgeError("PREFLIGHT_INPUT_DRIFT", `${label}在权威gate执行期间发生变化，必须重新预检与审批`, 409);
  }
  return current;
}

async function assertFileSnapshot(path, expectedDigest, label) {
  const info = await lstat(path).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || await realpath(path) !== path) {
    throw new PlatformBridgeError("PREFLIGHT_INPUT_DRIFT", `${label}路径在权威gate执行期间发生变化`, 409);
  }
  const bytes = await readFile(path);
  if (bytesDigest(bytes) !== expectedDigest) {
    throw new PlatformBridgeError("PREFLIGHT_INPUT_DRIFT", `${label}在权威gate执行期间发生变化，必须重新预检与审批`, 409);
  }
  return bytes;
}

async function noClobberJson(outputDir, fileName, value) {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  if (bytes.length > MAX_RECEIPT_BYTES) throw new PlatformBridgeError("RECEIPT_TOO_LARGE", "回执超限", 500);
  const destination = resolve(outputDir, fileName);
  if (!inside(outputDir, destination) || basename(destination) !== fileName) throw new PlatformBridgeError("UNTRUSTED_PATH", "回执路径无效", 500);
  const temp = resolve(outputDir, `.platform-receipt-${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
    await link(temp, destination);
    const info = await lstat(destination);
    if (!info.isFile() || info.isSymbolicLink() || await fileDigest(destination) !== bytesDigest(bytes)) throw new PlatformBridgeError("RECEIPT_COMMIT_FAILED", "回执原子提交校验失败", 500);
    return { path: destination, sha256: bytesDigest(bytes) };
  } catch (error) {
    if (error?.code === "EEXIST") throw new PlatformBridgeError("RECEIPT_CONFLICT", `${fileName}已存在，不得覆盖`, 409);
    throw error;
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

async function persistRetryGrantReceipt(workspace, recoveryReceiptFile, grantReceipt, beforePersist = null) {
  const outputDir = await safeOutputDir(workspace, relativePosix(workspace, dirname(recoveryReceiptFile.actual)), { empty: false });
  if (beforePersist) await beforePersist({
    outputDir,
    path: resolve(outputDir, RETRY_GRANT_RECEIPT_NAME),
    grantReceipt: structuredClone(grantReceipt)
  });
  try {
    const persisted = await noClobberJson(outputDir, RETRY_GRANT_RECEIPT_NAME, grantReceipt);
    return { ...persisted, recovered: false };
  } catch (error) {
    if (error?.code !== "RECEIPT_CONFLICT") throw error;
    const expectedBytes = Buffer.from(`${JSON.stringify(grantReceipt, null, 2)}\n`);
    const existing = await readJsonFile(
      workspace,
      relativePosix(workspace, resolve(outputDir, RETRY_GRANT_RECEIPT_NAME)),
      "retry grant receipt",
      outputDir
    );
    if (bytesDigest(existing.bytes) !== bytesDigest(expectedBytes)) {
      throw new PlatformBridgeError("RETRY_GRANT_RECEIPT_CONFLICT", "既有retry grant回执与Host active grant不一致，不得覆盖", 409);
    }
    return { path: existing.actual, sha256: bytesDigest(existing.bytes), recovered: true };
  }
}

async function persistManualContinuationGrantReceipt(workspace, reconciliationReceiptFile, grantReceipt, beforePersist = null) {
  const outputDir = dirname(reconciliationReceiptFile.actual);
  const expectedBytes = Buffer.from(`${JSON.stringify(grantReceipt, null, 2)}\n`);
  await beforePersist?.({ outputDir, grantReceipt });
  try {
    const persisted = await noClobberJson(outputDir, MANUAL_CONTINUATION_GRANT_RECEIPT_NAME, grantReceipt);
    return { ...persisted, recovered: false };
  } catch (error) {
    if (error?.code !== "RECEIPT_CONFLICT") throw error;
    const existing = await readJsonFile(
      workspace,
      relativePosix(workspace, resolve(outputDir, MANUAL_CONTINUATION_GRANT_RECEIPT_NAME)),
      "manual continuation grant receipt",
      resolve(workspace, "publish-records")
    );
    if (bytesDigest(existing.bytes) !== bytesDigest(expectedBytes)) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_RECEIPT_CONFLICT", "既有manual continuation grant回执与Host active grant不一致，不得覆盖", 409);
    }
    return { path: existing.actual, sha256: bytesDigest(existing.bytes), recovered: true };
  }
}

function readReceiptBase({
  readId, manifest, manifestDigest, runtimeApproval, observedAt, state, platforms,
  retryGrant = null, manualGrant = null, identityCheck = null
}) {
  return {
    schema_version: identityCheck !== null
      ? "baishang-platform-creator-read-receipt.v4"
      : manualGrant !== null
      ? "baishang-platform-creator-read-receipt.v3"
      : retryGrant === null ? "baishang-platform-creator-read-receipt.v1" : "baishang-platform-creator-read-receipt.v2",
    read_id: readId,
    package_id: manifest.package_id,
    manifest_digest: manifestDigest,
    session_call_id: runtimeApproval.callId,
    session_root_call_id: runtimeApproval.rootCallId,
    approval_channel: runtimeApproval.channel,
    preflight_binding_digest: runtimeApproval.preflightBindingDigest,
    observed_at: observedAt,
    state,
    platforms,
    ...(identityCheck === null ? {} : { identity_check: identityCheck }),
    ...(manualGrant !== null ? manualReadFields(manualGrant) : retryGrant === null ? {} : retryReadFields(retryGrant))
  };
}

function publishReceipt({ context, state, outcomeCode, at, actions, receiptPersisted = undefined }) {
  const receipt = {
    schema_version: context.manualGrant !== null
      ? "baishang-platform-publish-receipt.v3"
      : "baishang-platform-publish-receipt.v2",
    approval_id: context.approvalRecord.approval_id,
    approval_record_digest: context.approval.approval_record_digest,
    approval_envelope_digest: context.approvalEnvelopeDigest,
    authorization_id: context.authorization.authorization_id,
    session_call_id: context.runtimeApprovalBinding.callId,
    session_root_call_id: context.runtimeApprovalBinding.rootCallId,
    approval_channel: context.runtimeApprovalBinding.channel,
    preflight_binding_digest: context.runtimeApprovalBinding.preflightBindingDigest,
    job_id: context.job.job_id,
    job_digest: context.jobDigest,
    package_id: context.manifest.package_id,
    package_digest: context.manifestDigest,
    output_dir: context.job.output_dir,
    state,
    outcome_code: outcomeCode,
    platform_states: Object.fromEntries(PLATFORMS.map((platform) => {
      const row = actions.find((entry) => entry.platform === platform);
      return [platform, row ? {
        state: row.state,
        upload_attempts: row.upload_attempts,
        submit_attempts: row.submit_attempts,
        upload_ref: row.upload_ref ?? null,
        submission_ref: row.submission_ref ?? null,
        management_status: row.management_status ?? null,
        management_evidence_summary: row.management_evidence_summary ?? null,
        final_publication_verified: false,
        outcome_code: row.outcome_code ?? null,
        ...(context.manualGrant !== null ? {
          cumulative_upload_attempts: row.cumulative_upload_attempts,
          cumulative_submit_attempts: row.cumulative_submit_attempts,
          adapter_failure_code: row.diagnostic_code ?? null,
          diagnostic_stage: row.diagnostic_stage ?? null
        } : {})
      } : {
        state: "PENDING", upload_attempts: 0, submit_attempts: 0, upload_ref: null, submission_ref: null,
        management_status: null, management_evidence_summary: null, final_publication_verified: false, outcome_code: null,
        ...(context.manualGrant !== null ? {
          cumulative_upload_attempts: platform === "douyin" ? 2 : 0,
          cumulative_submit_attempts: 0,
          adapter_failure_code: null,
          diagnostic_stage: null
        } : {})
      }];
    })),
    ...(context.manualGrant !== null ? {
      retry_binding: retryBindingFromManualGrant(context.manualGrant),
      continuation_binding: continuationBindingFromGrant(context.manualGrant)
    } : {}),
    recorded_at: at,
    final_publication_verified: false,
    publication_status_note: outcomeCode === "THREE_PLATFORM_SUBMITTED_WITH_REJECTION"
      ? "三个提交动作已执行，但至少一个平台管理页显示拒绝；不得称为三平台发布成功"
      : outcomeCode === "THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING"
        ? "三个提交动作已执行，但至少一个平台仍在审核；不得称为最终发布成功"
        : outcomeCode === "THREE_PLATFORM_MANAGEMENT_PUBLISHED_NOT_FINAL_VERIFIED"
          ? "三个平台管理页均显示已发布，但尚未完成独立最终核验，final_publication_verified保持false"
          : state === "SUBMITTED_ALL"
            ? "三个提交动作已有管理页回执，但尚未完成独立最终核验"
            : "外部结果不确定或未完成，禁止自动重试"
  };
  return receiptPersisted === undefined ? receipt : { ...receipt, receipt_persisted: receiptPersisted };
}

function manualPublicDiagnostic(row, label) {
  const code = row?.diagnostic_code ?? null;
  const stage = row?.diagnostic_stage ?? null;
  if (code === null && stage === null) return { adapter_failure_code: null, diagnostic_stage: null };
  if (typeof code !== "string" || MANUAL_UPLOAD_DIAGNOSTIC_BY_CODE.get(code) !== stage) {
    throw new PlatformBridgeError(
      "MANUAL_DIAGNOSTIC_INVALID",
      `${label}包含非白名单或不一致的人工续发诊断字段`,
      409
    );
  }
  return { adapter_failure_code: code, diagnostic_stage: stage };
}

function manualPublicPlatformStates(actions) {
  return Object.fromEntries(PLATFORMS.map((platform) => {
    const row = actions.find((entry) => entry.platform === platform);
    if (!row) throw new PlatformBridgeError("MANUAL_CONTINUATION_CONTEXT_INVALID", `${platform}缺少人工续发action`, 409);
    return [platform, {
      state: row.state,
      upload_attempts: row.upload_attempts,
      submit_attempts: row.submit_attempts,
      cumulative_upload_attempts: row.cumulative_upload_attempts,
      cumulative_submit_attempts: row.cumulative_submit_attempts,
      upload_ref: row.upload_ref ?? null,
      submission_ref: row.submission_ref ?? null,
      management_status: row.management_status ?? null,
      management_evidence_summary: row.management_evidence_summary ?? null,
      final_publication_verified: false,
      outcome_code: row.outcome_code ?? null,
      ...manualPublicDiagnostic(row, `manual action ${platform}`)
    }];
  }));
}

function manualPublicOperationStates(operations) {
  return operations.map((row) => ({
    platform: row.platform,
    phase: row.phase,
    attempt: row.attempt,
    cumulative_attempt_ordinal: row.cumulative_attempt_ordinal,
    state: row.state,
    outcome_code: row.outcome_code ?? null,
    recovery_receipt_path: row.recovery_receipt_path ?? null,
    recovery_receipt_sha256: row.recovery_receipt_sha256 ?? null,
    ...manualPublicDiagnostic(row, `manual operation ${row.platform}/${row.phase}`)
  }));
}

function manualReconcileReceipt(context, reconciledAt) {
  const operationStates = manualPublicOperationStates(context.operations);
  const submittedAll = context.run.state === "SUBMITTED_ALL";
  return {
    schema_version: "baishang-platform-publish-reconcile-receipt.v3",
    approval_id: context.approvalId,
    approval_record_digest: context.approvalRecordDigest,
    approval_envelope_digest: context.approvalEnvelopeDigest,
    authorization_id: context.authorizationId,
    job_id: context.jobId,
    job_digest: context.jobDigest,
    package_id: context.packageId,
    package_digest: context.packageDigest,
    output_dir: context.outputDir,
    retry_binding: context.retryBinding,
    continuation_binding: context.continuationBinding,
    state: context.run.state,
    outcome_code: context.run.outcome_code,
    recovered_from_immutable_receipts: operationStates.filter((row) =>
      row.state === "ACCEPTED" && row.recovery_receipt_path !== null && row.recovery_receipt_sha256 !== null
    ).map((row) => ({
      platform: row.platform,
      phase: row.phase,
      attempt: row.attempt,
      cumulative_attempt_ordinal: row.cumulative_attempt_ordinal,
      recovery_receipt_path: row.recovery_receipt_path,
      recovery_receipt_sha256: row.recovery_receipt_sha256
    })),
    interrupted_operations: operationStates.filter((row) => row.state === "UNCERTAIN").map((row) => ({
      platform: row.platform,
      phase: row.phase,
      attempt: row.attempt,
      cumulative_attempt_ordinal: row.cumulative_attempt_ordinal,
      outcome_code: row.outcome_code,
      adapter_failure_code: row.adapter_failure_code,
      diagnostic_stage: row.diagnostic_stage
    })),
    operation_states: operationStates,
    platform_states: manualPublicPlatformStates(context.actions),
    reconciled_at: reconciledAt,
    adapter_calls: 0,
    automatic_retry_performed: false,
    external_write_performed: false,
    authorizes_retry: false,
    authorizes_publish: false,
    final_publication_verified: false,
    next_action: submittedAll
      ? "INDEPENDENT_FINAL_PUBLICATION_VERIFICATION_REQUIRED"
      : "PERMANENT_STOP_NO_FURTHER_MANUAL_CONTINUATION"
  };
}

async function persistManualReconcileReceipt(outputDir, receipt) {
  const expected = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
  const fileName = `platform-publish-reconcile-${canonicalDigest(receipt)}.json`;
  try {
    const file = await noClobberJson(outputDir, fileName, receipt);
    return { ...file, recovered: false };
  } catch (error) {
    if (error?.code !== "RECEIPT_CONFLICT") throw error;
    const destination = resolve(outputDir, fileName);
    const info = await lstat(destination).catch(() => null);
    if (!info?.isFile() || info.isSymbolicLink() || await realpath(destination) !== destination) {
      throw new PlatformBridgeError("MANUAL_RECONCILE_RECEIPT_CONFLICT", "既有manual reconcile回执不是安全常规文件", 409);
    }
    const bytes = await readFile(destination);
    if (bytesDigest(bytes) !== bytesDigest(expected)) {
      throw new PlatformBridgeError("MANUAL_RECONCILE_RECEIPT_CONFLICT", "既有manual reconcile回执与Host终态不一致", 409);
    }
    return { path: destination, sha256: bytesDigest(bytes), recovered: true };
  }
}

function publishOutputClaim(context, sealedStagingDigest, claimedAt) {
  return {
    schema_version: context.manualGrant !== null
      ? "baishang-platform-publish-output-claim.v3"
      : context.retryGrant === null ? "baishang-platform-publish-output-claim.v1" : "baishang-platform-publish-output-claim.v2",
    approval_id: context.approvalRecord.approval_id,
    approval_record_digest: context.approval.approval_record_digest,
    session_call_id: context.runtimeApprovalBinding.callId,
    session_root_call_id: context.runtimeApprovalBinding.rootCallId,
    approval_channel: context.runtimeApprovalBinding.channel,
    preflight_binding_digest: context.runtimeApprovalBinding.preflightBindingDigest,
    job_id: context.job.job_id,
    job_digest: context.jobDigest,
    package_id: context.manifest.package_id,
    package_digest: context.manifestDigest,
    sealed_staging_digest: sealedStagingDigest,
    claimed_at: claimedAt,
    ...(context.manualGrant !== null ? {
      retry_binding: retryBindingFromManualGrant(context.manualGrant),
      continuation_binding: continuationBindingFromGrant(context.manualGrant)
    } : context.retryGrant === null ? {} : { retry_binding: retryBindingFromGrant(context.retryGrant) })
  };
}

function validateExistingManualOutputClaim(value, context, sealedStagingDigest = null, nowMs = Date.now()) {
  exactKeys(value, MANUAL_OUTPUT_CLAIM_KEYS, "manual_resume.output_claim");
  if (value.schema_version !== "baishang-platform-publish-output-claim.v3" ||
      value.approval_id !== context.approvalRecord.approval_id ||
      value.approval_record_digest !== context.approval.approval_record_digest ||
      value.approval_channel !== CURRENT_SESSION_HUMAN_COMMAND_CHANNEL ||
      value.preflight_binding_digest !== publishBindingDigest(context) ||
      value.job_id !== context.job.job_id || value.job_digest !== context.jobDigest ||
      value.package_id !== context.manifest.package_id || value.package_digest !== context.manifestDigest ||
      canonicalDigest(value.retry_binding) !== canonicalDigest(retryBindingFromManualGrant(context.manualGrant)) ||
      canonicalDigest(value.continuation_binding) !== canonicalDigest(continuationBindingFromGrant(context.manualGrant)) ||
      !HEX64.test(value.sealed_staging_digest ?? "") ||
      (sealedStagingDigest !== null && value.sealed_staging_digest !== sealedStagingDigest) ||
      typeof value.session_call_id !== "string" || !value.session_call_id ||
      typeof value.session_root_call_id !== "string" || !value.session_root_call_id ||
      !Number.isFinite(Date.parse(value.claimed_at)) || Date.parse(value.claimed_at) > nowMs) {
    throw new PlatformBridgeError(
      "MANUAL_ZERO_ACTION_RESUME_OUTPUT_CLAIM_DRIFT",
      "零动作resume输出目录中的既有v3 claim未精确绑定同一manual successor、批准、job、package、资产密封摘要与两段谱系",
      409
    );
  }
  return value;
}

async function persistPublishReceipt(outputDir, receipt) {
  const eventName = `platform-publish-event-${receipt.state.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}-${randomUUID()}.json`;
  const event = await noClobberJson(outputDir, eventName, receipt);
  let primary = null;
  try { primary = await noClobberJson(outputDir, PUBLISH_RECEIPT_NAME, receipt); }
  catch (error) { if (error?.code !== "RECEIPT_CONFLICT") throw error; }
  return { event, primary };
}

function operationCertainty(error) {
  if ((error instanceof AdapterOperationError || error instanceof Error) && error.outcome === "DEFINITIVE_NOT_APPLIED") {
    return { certainty: "DEFINITIVE_NOT_APPLIED", code: error.code || "ADAPTER_DEFINITIVE_NOT_APPLIED" };
  }
  return { certainty: "UNCERTAIN", code: typeof error?.code === "string" ? error.code : "ADAPTER_CALL_UNCERTAIN" };
}

const SAFE_CREATOR_READ_FAILURE_CODE = /^(?:(?:CDP|DOUYIN|WECHAT|KUAISHOU|ADAPTER|ERR)_[A-Z0-9_]{1,79}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/;
const CREATOR_READ_TRANSPORT_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN"]);

function creatorReadFailureDiagnostic(error) {
  const candidateCode = typeof error?.code === "string" ? error.code.trim() : "";
  const failureCode = SAFE_CREATOR_READ_FAILURE_CODE.test(candidateCode)
    ? candidateCode
    : error?.name === "TimeoutError"
      ? "ADAPTER_READ_TIMEOUT"
      : error instanceof TypeError
        ? "ADAPTER_READ_TYPE_ERROR"
        : error instanceof Error
          ? "ADAPTER_READ_FAILED"
          : "ADAPTER_READ_NON_ERROR_THROWN";
  let failureClass;
  if (failureCode.startsWith("CDP_") || CREATOR_READ_TRANSPORT_CODES.has(failureCode)) failureClass = "TRANSPORT_ERROR";
  else if (error instanceof PlatformBridgeError) failureClass = "HOST_VALIDATION_ERROR";
  else if (error instanceof AdapterOperationError) failureClass = "ADAPTER_OPERATION_ERROR";
  else if (error?.name === "TimeoutError") failureClass = "TIMEOUT_ERROR";
  else if (error instanceof TypeError) failureClass = "ADAPTER_CONTRACT_ERROR";
  else if (error instanceof Error) failureClass = "ADAPTER_EXCEPTION";
  else failureClass = "NON_ERROR_THROWN";
  return { failure_code: failureCode, failure_class: failureClass };
}

function validateCreatorReadVerificationBooleans(result, platform) {
  const fields = ["accountVerified", "sessionVerified", "operatorVerified", "duplicateFound"];
  const invalid = fields.filter((field) => typeof result[field] !== "boolean");
  if (invalid.length !== 0) {
    throw new PlatformBridgeError(
      "CREATOR_READ_VERIFICATION_BOOLEAN_REQUIRED",
      `${platform}.readCreator必须为${fields.join("/")}分别返回严格boolean；未知或缺失字段禁止落盘`,
      409
    );
  }
  return result;
}

function productionIdentityCheckRequest() {
  return retiredLegacyPublishPath("creator-read账号核检");
}

function identityMatchState(mode, accountVerified) {
  if (mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT) {
    return CREATOR_IDENTITY_MATCH_STATES.SKIPPED_BY_POLICY;
  }
  return accountVerified === true
    ? CREATOR_IDENTITY_MATCH_STATES.MATCHED
    : CREATOR_IDENTITY_MATCH_STATES.MISMATCH;
}

function accountClaimKey(mode, expectedAccount) {
  return mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT
    ? CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM
    : expectedAccount;
}

async function ensurePrivateDirectory(path, label) {
  const info = await lstat(path).catch(() => null);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!info || !info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path ||
      (uid !== null && info.uid !== uid) || (info.mode & 0o777) !== 0o700) {
    throw new PlatformBridgeError("SEALED_STAGE_UNSAFE", `${label}必须是Host拥有的0700真实目录`, 500);
  }
}

async function copySealed(source, destination, expectedSha, label) {
  const info = await lstat(source).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || await realpath(source) !== source) {
    throw new PlatformBridgeError("SEALED_SOURCE_DRIFT", `${label}源文件不是安全常规文件`, 409);
  }
  if (await fileDigest(source) !== expectedSha) throw new PlatformBridgeError("SEALED_SOURCE_DRIFT", `${label}源摘要已漂移`, 409);
  await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
  await chmod(destination, 0o400);
  const sealedInfo = await lstat(destination);
  if (!sealedInfo.isFile() || sealedInfo.isSymbolicLink() || await realpath(destination) !== destination || (sealedInfo.mode & 0o777) !== 0o400 || await fileDigest(destination) !== expectedSha) {
    throw new PlatformBridgeError("SEALED_STAGE_FAILED", `${label}密封副本校验失败`, 500);
  }
  return { path: destination, sha256: expectedSha, size: sealedInfo.size };
}

async function writeSealedText(destination, text, label) {
  const bytes = Buffer.from(text, "utf8");
  if (!bytes.length || bytes.length > 64 * 1024) throw new PlatformBridgeError("SEALED_COPY_INVALID", `${label}文案为空或超限`, 409);
  await writeFile(destination, bytes, { flag: "wx", mode: 0o400 });
  const info = await lstat(destination);
  const sha256 = bytesDigest(bytes);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(destination) !== destination || (info.mode & 0o777) !== 0o400 || await fileDigest(destination) !== sha256) {
    throw new PlatformBridgeError("SEALED_STAGE_FAILED", `${label}密封文案校验失败`, 500);
  }
  return { path: destination, sha256, size: info.size, text };
}

async function sealApprovedAssets(context, hostStateRoot) {
  const stagingRoot = join(hostStateRoot, "sealed-staging");
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  await chmod(stagingRoot, 0o700);
  await ensurePrivateDirectory(stagingRoot, "sealed-staging");
  const runDir = join(stagingRoot, `${context.approvalRecord.approval_id}-${randomUUID()}`);
  await mkdir(runDir, { mode: 0o700 });
  await ensurePrivateDirectory(runDir, "sealed run");
  const baseDir = dirname(context.manifestPath);
  try {
    const videoSource = resolve(baseDir, context.manifest.video.path);
    const video = await copySealed(videoSource, join(runDir, "video.mp4"), context.manifest.video.sha256, "video");
    const platforms = {};
    for (const platform of PLATFORMS) {
      const plan = context.manifest.platforms[platform];
      const platformDir = join(runDir, platform);
      await mkdir(platformDir, { mode: 0o700 });
      await ensurePrivateDirectory(platformDir, `${platform} sealed assets`);
      let copy;
      if (typeof plan.copy.inline === "string") {
        copy = await writeSealedText(join(platformDir, "copy.txt"), plan.copy.inline, `${platform}.copy`);
      } else {
        const source = resolve(baseDir, plan.copy.path);
        const sealed = await copySealed(source, join(platformDir, "copy.txt"), plan.copy.sha256, `${platform}.copy`);
        const bytes = await readFile(sealed.path);
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { throw new PlatformBridgeError("SEALED_COPY_INVALID", `${platform}.copy不是UTF-8`, 409); }
        copy = { ...sealed, text };
      }
      const portrait = await copySealed(
        resolve(baseDir, plan.covers.portrait_3_4.path),
        join(platformDir, "cover-portrait-3x4.png"),
        plan.covers.portrait_3_4.sha256,
        `${platform}.portrait_3_4`
      );
      const landscape = await copySealed(
        resolve(baseDir, plan.covers.landscape_4_3.path),
        join(platformDir, "cover-landscape-4x3.png"),
        plan.covers.landscape_4_3.sha256,
        `${platform}.landscape_4_3`
      );
      platforms[platform] = { video, copy, covers: { portrait_3_4: portrait, landscape_4_3: landscape } };
    }
    const record = {
      schema_version: "baishang-platform-sealed-staging.v1",
      approval_id: context.approvalRecord.approval_id,
      approval_record_digest: context.approval.approval_record_digest,
      job_digest: context.jobDigest,
      package_digest: context.manifestDigest,
      platforms: Object.fromEntries(PLATFORMS.map((platform) => [platform, {
        video_sha256: platforms[platform].video.sha256,
        copy_sha256: platforms[platform].copy.sha256,
        portrait_sha256: platforms[platform].covers.portrait_3_4.sha256,
        landscape_sha256: platforms[platform].covers.landscape_4_3.sha256
      }]))
    };
    const recordBytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
    const recordPath = join(runDir, "sealed-staging.json");
    await writeFile(recordPath, recordBytes, { flag: "wx", mode: 0o400 });
    if (await fileDigest(recordPath) !== bytesDigest(recordBytes)) throw new PlatformBridgeError("SEALED_STAGE_FAILED", "密封清单摘要不匹配", 500);
    return { root: runDir, recordPath, recordSha256: bytesDigest(recordBytes), platforms };
  } catch (error) {
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function privateApprovalDirectory(hostStateRoot, approvalId) {
  if (basename(approvalId) !== approvalId) throw new PlatformBridgeError("HOST_RECEIPT_PATH", "approval_id不能形成子路径", 500);
  const recoveryRoot = join(hostStateRoot, "operation-recovery");
  await mkdir(recoveryRoot, { recursive: true, mode: 0o700 });
  await chmod(recoveryRoot, 0o700);
  await ensurePrivateDirectory(recoveryRoot, "operation-recovery");
  const approvalRoot = join(recoveryRoot, approvalId);
  await mkdir(approvalRoot, { recursive: true, mode: 0o700 });
  await chmod(approvalRoot, 0o700);
  await ensurePrivateDirectory(approvalRoot, "approval recovery root");
  return approvalRoot;
}

async function noClobberHostJson(hostStateRoot, approvalId, fileName, value) {
  const approvalRoot = await privateApprovalDirectory(hostStateRoot, approvalId);
  const written = await noClobberJson(approvalRoot, fileName, value);
  await chmod(written.path, 0o400);
  const info = await lstat(written.path);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!info.isFile() || info.isSymbolicLink() || await realpath(written.path) !== written.path ||
      (uid !== null && info.uid !== uid) || (info.mode & 0o777) !== 0o400 || await fileDigest(written.path) !== written.sha256) {
    throw new PlatformBridgeError("HOST_RECEIPT_COMMIT_FAILED", "Host私有恢复回执提交校验失败", 500);
  }
  return {
    ...written,
    ledgerPath: `host-private/operation-recovery/${approvalId}/${fileName}`
  };
}

async function persistAccountIdentityDiagnostic(hostStateRoot, intentId, value) {
  const normalizedRoot = resolve(hostStateRoot);
  await mkdir(normalizedRoot, { recursive: true, mode: 0o700 });
  await chmod(normalizedRoot, 0o700);
  await ensurePrivateDirectory(normalizedRoot, "Host state root");
  const diagnosticRoot = join(normalizedRoot, ACCOUNT_IDENTITY_DIAGNOSTIC_DIRECTORY);
  await mkdir(diagnosticRoot, { recursive: true, mode: 0o700 });
  await chmod(diagnosticRoot, 0o700);
  await ensurePrivateDirectory(diagnosticRoot, ACCOUNT_IDENTITY_DIAGNOSTIC_DIRECTORY);
  const intentDigest = bytesDigest(Buffer.from(intentId, "utf8"));
  const fileName = `platform-account-identity-diagnostic-${intentDigest}.json`;
  const written = await noClobberJson(diagnosticRoot, fileName, value);
  await chmod(written.path, 0o400);
  const info = await lstat(written.path);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!info.isFile() || info.isSymbolicLink() || await realpath(written.path) !== written.path ||
      (uid !== null && info.uid !== uid) || (info.mode & 0o777) !== 0o400 ||
      await fileDigest(written.path) !== written.sha256) {
    throw new PlatformBridgeError("ACCOUNT_CHECK_RECEIPT_COMMIT_FAILED", "Host私有账号核检回执提交校验失败", 500);
  }
  return {
    path: written.path,
    sha256: written.sha256,
    ledgerPath: `host-private/${ACCOUNT_IDENTITY_DIAGNOSTIC_DIRECTORY}/${fileName}`
  };
}

async function readHostJson(hostStateRoot, approvalId, fileName, label) {
  const approvalRoot = await privateApprovalDirectory(hostStateRoot, approvalId);
  const path = join(approvalRoot, fileName);
  const info = await lstat(path).catch(() => null);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path || info.size > MAX_RECEIPT_BYTES ||
      (uid !== null && info.uid !== uid) || (info.mode & 0o777) !== 0o400) {
    throw new PlatformBridgeError("HOST_RECEIPT_INVALID", `${label}不是Host私有只读常规文件`, 409);
  }
  const bytes = await readFile(path);
  let value;
  try { value = parseJsonNoDuplicates(new TextDecoder("utf-8", { fatal: true }).decode(bytes), label); }
  catch (error) {
    if (error instanceof PlatformBridgeError) throw error;
    throw new PlatformBridgeError("HOST_RECEIPT_INVALID", `${label}不是有效UTF-8 JSON`, 409);
  }
  return { path, ledgerPath: `host-private/operation-recovery/${approvalId}/${fileName}`, sha256: bytesDigest(bytes), bytes, value };
}

function operationRecoveryRecord(context, platform, phase, acceptedRef, at, management = null) {
  return {
    schema_version: "baishang-platform-operation-recovery.v3",
    approval_id: context.approvalRecord.approval_id,
    approval_record_digest: context.approval.approval_record_digest,
    job_digest: context.jobDigest,
    package_digest: context.manifestDigest,
    platform,
    phase,
    accepted_ref: acceptedRef,
    accepted_at: at,
    management_status: management?.status ?? null,
    management_evidence_summary: management?.summary ?? null,
    final_publication_verified: false
  };
}

async function writeOperationRecovery(context, hostStateRoot, platform, phase, acceptedRef, at, management = null) {
  const approvalId = context.approvalRecord.approval_id;
  const fileName = `platform-operation-${platform}-${phase.toLowerCase()}-accepted.json`;
  const record = operationRecoveryRecord(context, platform, phase, acceptedRef, at, management);
  const host = await noClobberHostJson(hostStateRoot, approvalId, fileName, record);
  const mirror = await noClobberJson(context.outputDir, fileName, record);
  return { host, mirror };
}

async function readOperationRecovery(hostStateRoot, run, operation) {
  const fileName = `platform-operation-${operation.platform}-${operation.phase.toLowerCase()}-accepted.json`;
  const record = await readHostJson(hostStateRoot, run.approval_id, fileName, "operation_recovery");
  if (!record) return null;
  const expected = [
    "schema_version", "approval_id", "approval_record_digest", "job_digest", "package_digest", "platform", "phase",
    "accepted_ref", "accepted_at", "management_status", "management_evidence_summary", "final_publication_verified"
  ];
  const value = record.value;
  if (!isRecord(value) || Object.keys(value).length !== expected.length || Object.keys(value).some((key) => !expected.includes(key)) ||
      value.schema_version !== "baishang-platform-operation-recovery.v3" || value.approval_id !== run.approval_id ||
      value.approval_record_digest !== run.approval_record_digest || value.job_digest !== run.job_digest || value.package_digest !== run.package_digest ||
      value.platform !== operation.platform || value.phase !== operation.phase || value.final_publication_verified !== false ||
      !Number.isFinite(Date.parse(value.accepted_at))) {
    throw new PlatformBridgeError("RECOVERY_RECEIPT_INVALID", `${operation.platform}/${operation.phase}私有恢复回执未绑定当前账本`, 409);
  }
  let management = null;
  if (operation.phase === "UPLOAD") {
    if (value.management_status !== null || value.management_evidence_summary !== null) {
      throw new PlatformBridgeError("RECOVERY_RECEIPT_INVALID", `${operation.platform}/UPLOAD恢复回执不应包含管理页终态`, 409);
    }
  } else {
    management = validateManagementMetadata(operation.platform, value.management_status, value.management_evidence_summary);
  }
  return {
    ref: safeRef(value.accepted_ref, `${operation.platform}.${operation.phase}.accepted_ref`),
    path: record.ledgerPath,
    sha256: record.sha256,
    managementStatus: management?.status ?? null,
    managementEvidenceSummary: management?.summary ?? null,
    finalPublicationVerified: false
  };
}

function terminalRecoveryRecord(context, actions, at) {
  const batchOutcomeCode = deriveSubmittedBatchOutcome(actions);
  return {
    schema_version: "baishang-platform-terminal-recovery.v2",
    approval_id: context.approvalRecord.approval_id,
    approval_record_digest: context.approval.approval_record_digest,
    job_digest: context.jobDigest,
    package_digest: context.manifestDigest,
    actions_digest: canonicalDigest(actions),
    batch_outcome_code: batchOutcomeCode,
    terminal_state: "SUBMITTED_ALL",
    submitted_at: at,
    final_publication_verified: false
  };
}

async function readTerminalRecovery(hostStateRoot, run, actions) {
  const record = await readHostJson(hostStateRoot, run.approval_id, "terminal-submitted-all.json", "terminal_recovery");
  if (!record) return null;
  const expected = [
    "schema_version", "approval_id", "approval_record_digest", "job_digest", "package_digest", "actions_digest",
    "batch_outcome_code", "terminal_state", "submitted_at", "final_publication_verified"
  ];
  const value = record.value;
  if (!isRecord(value) || Object.keys(value).length !== expected.length || Object.keys(value).some((key) => !expected.includes(key)) ||
      value.schema_version !== "baishang-platform-terminal-recovery.v2" || value.approval_id !== run.approval_id ||
      value.approval_record_digest !== run.approval_record_digest || value.job_digest !== run.job_digest || value.package_digest !== run.package_digest ||
      value.actions_digest !== canonicalDigest(actions) || value.batch_outcome_code !== deriveSubmittedBatchOutcome(actions) ||
      value.terminal_state !== "SUBMITTED_ALL" || value.final_publication_verified !== false ||
      !Number.isFinite(Date.parse(value.submitted_at))) {
    throw new PlatformBridgeError("TERMINAL_RECEIPT_INVALID", "Host私有三平台终态回执未绑定当前账本", 409);
  }
  return record;
}

async function withLeaseHeartbeat(call, heartbeat, intervalMs) {
  let heartbeatError = null;
  let heartbeatInFlight = false;
  const timer = setInterval(() => {
    if (heartbeatInFlight || heartbeatError) return;
    heartbeatInFlight = true;
    Promise.resolve().then(heartbeat).catch((error) => { heartbeatError = error; }).finally(() => { heartbeatInFlight = false; });
  }, intervalMs);
  timer.unref?.();
  try {
    const value = await call();
    if (heartbeatError) throw heartbeatError;
    await heartbeat();
    return value;
  } finally { clearInterval(timer); }
}

function ensureAdapter(adapter) {
  if (!isRecord(adapter) || typeof adapter.readCreator !== "function" || typeof adapter.upload !== "function" || typeof adapter.submit !== "function") {
    throw new PlatformBridgeError("CAPABILITY_UNAVAILABLE", "未装配受控平台DOM/CDP适配器；真实读取、上传与发布均不可用", 409);
  }
}

function ensureIdentityAdapter(adapter) {
  if (!isRecord(adapter) || typeof adapter.readAccountIdentity !== "function") {
    throw new PlatformBridgeError("ACCOUNT_CHECK_CAPABILITY_UNAVAILABLE", "未装配受控三平台账号核检适配器", 409);
  }
}

function ensureRecoveryReadAdapter(adapter) {
  if (!isRecord(adapter) || typeof adapter.inspectUncertainUpload !== "function") {
    throw new PlatformBridgeError("RECOVERY_READ_CAPABILITY_UNAVAILABLE", "未装配抖音不确定上传只读核验适配器", 409);
  }
}

function validateUncertainUploadInspection(raw, expectedAccount) {
  const result = sanitizeAdapterResult(raw, "douyin.inspectUncertainUpload");
  const topKeys = ["origin", "account", "decision", "evidence"];
  if (!isRecord(result) || Object.keys(result).length !== topKeys.length || Object.keys(result).some((key) => !topKeys.includes(key)) ||
      result.origin !== PLATFORM_ORIGINS.douyin || result.account !== expectedAccount ||
      !["NO_VISIBLE_REMOTE_RESULT", "REMOTE_EFFECT_PRESENT", "UNRESOLVED"].includes(result.decision)) {
    throw new PlatformBridgeError("RECOVERY_READ_RESULT_INVALID", "抖音不确定上传核验回包未绑定目标账号或决策无效", 409);
  }
  const evidenceKeys = [
    "schema_version", "account_verified", "session_verified", "operator_verified",
    "management_matching_rows", "draft_matching_rows", "existing_compose_pages", "video_files_selected",
    "empty_uploader_marker", "staged_or_progress_visible", "work_marker_visible",
    "observed_page_urls", "screenshot_digests"
  ];
  const evidence = result.evidence;
  const integerFields = ["management_matching_rows", "draft_matching_rows", "existing_compose_pages"];
  const booleanFields = [
    "account_verified", "session_verified", "operator_verified", "empty_uploader_marker",
    "staged_or_progress_visible", "work_marker_visible"
  ];
  if (!isRecord(evidence) || Object.keys(evidence).length !== evidenceKeys.length || Object.keys(evidence).some((key) => !evidenceKeys.includes(key)) ||
      evidence.schema_version !== "douyin-uncertain-outcome-evidence.v1" ||
      booleanFields.some((key) => typeof evidence[key] !== "boolean") ||
      integerFields.some((key) => !Number.isInteger(evidence[key]) || evidence[key] < 0) ||
      !(evidence.video_files_selected === null || (Number.isInteger(evidence.video_files_selected) && evidence.video_files_selected >= 0)) ||
      !Array.isArray(evidence.observed_page_urls) || evidence.observed_page_urls.length < 3 ||
      evidence.observed_page_urls.some((value) => {
        if (typeof value !== "string" || value.length > 2_000) return true;
        try { return new URL(value).origin !== PLATFORM_ORIGINS.douyin; } catch { return true; }
      }) ||
      new Set(evidence.observed_page_urls).size !== evidence.observed_page_urls.length ||
      !Array.isArray(evidence.screenshot_digests) || evidence.screenshot_digests.length < 2 ||
      evidence.screenshot_digests.some((value) => !HEX64.test(value ?? ""))) {
    throw new PlatformBridgeError("RECOVERY_READ_EVIDENCE_INVALID", "抖音不确定上传只读证据字段不完整或包含非官方页面", 409);
  }
  const identityVerified = evidence.account_verified && evidence.session_verified && evidence.operator_verified;
  const positiveRemoteEffect = (
    evidence.management_matching_rows > 0 || evidence.draft_matching_rows > 0 || evidence.existing_compose_pages > 0 ||
    (evidence.video_files_selected ?? 0) > 0 || evidence.staged_or_progress_visible || evidence.work_marker_visible
  );
  const strictNoVisibleResult = identityVerified &&
    evidence.management_matching_rows === 0 && evidence.draft_matching_rows === 0 && evidence.existing_compose_pages === 0 &&
    evidence.video_files_selected === 0 && evidence.empty_uploader_marker === true &&
    evidence.staged_or_progress_visible === false && evidence.work_marker_visible === false;
  const expectedDecision = positiveRemoteEffect
    ? "REMOTE_EFFECT_PRESENT"
    : strictNoVisibleResult
      ? "NO_VISIBLE_REMOTE_RESULT"
      : "UNRESOLVED";
  if (result.decision !== expectedDecision) {
    throw new PlatformBridgeError("RECOVERY_READ_DECISION_MISMATCH", `抖音不确定上传决策应为${expectedDecision}`, 409);
  }
  return result;
}

function assertUncertainUploadRecoveryShape(run, actions, operations) {
  if (!run || run.state !== "UNCERTAIN_NO_SUBMISSION" || run.current_platform !== "douyin" || run.outcome_code !== "UPLOAD_CALL_UNCERTAIN") {
    throw new PlatformBridgeError("RECOVERY_READ_NOT_ELIGIBLE", "仅允许核验唯一抖音上传不确定且零提交的旧run", 409);
  }
  if (!Array.isArray(actions) || actions.length !== PLATFORMS.length || !Array.isArray(operations) || operations.length !== 1) {
    throw new PlatformBridgeError("RECOVERY_READ_NOT_ELIGIBLE", "旧run的三平台动作集合或外部操作数量不符合恢复合同", 409);
  }
  for (const platform of PLATFORMS) {
    const action = actions.find((row) => row.platform === platform);
    const commonClean = action && action.submit_attempts === 0 && action.submission_ref === null &&
      action.management_status === null && action.management_evidence_summary === null && action.final_publication_verified === false;
    if (!commonClean) throw new PlatformBridgeError("RECOVERY_READ_NOT_ELIGIBLE", `${platform}已有提交或管理页状态，禁止走上传未应用核验`, 409);
    if (platform === "douyin") {
      if (action.upload_attempts !== 1 || action.state !== "UPLOAD_UNCERTAIN" || action.upload_ref !== null || action.outcome_code !== "UPLOAD_CALL_UNCERTAIN") {
        throw new PlatformBridgeError("RECOVERY_READ_NOT_ELIGIBLE", "抖音动作不是唯一一次UPLOAD_UNCERTAIN", 409);
      }
    } else if (action.upload_attempts !== 0 || action.state !== "NOT_ATTEMPTED_PARTIAL_STOP" || action.upload_ref !== null || action.outcome_code !== "STOP_REMAINING") {
      throw new PlatformBridgeError("RECOVERY_READ_NOT_ELIGIBLE", `${platform}不是零动作partial-stop状态`, 409);
    }
  }
  const operation = operations[0];
  if (operation.platform !== "douyin" || operation.phase !== "UPLOAD" || operation.attempt !== 1 || operation.state !== "UNCERTAIN" ||
      operation.external_ref !== null || operation.outcome_code !== "UPLOAD_CALL_UNCERTAIN" ||
      operation.recovery_receipt_path !== null || operation.recovery_receipt_sha256 !== null) {
    throw new PlatformBridgeError("RECOVERY_READ_NOT_ELIGIBLE", "抖音外部操作并非无接受回执的唯一不确定上传", 409);
  }
}

function isoMillis(value, label) {
  const parsed = typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(parsed)) throw new PlatformBridgeError("RECOVERY_RECEIPT_TIME", `${label}必须是带时区的ISO时间`, 409);
  return parsed;
}

function validateCurrentTurnCanonicalAuthority(_runtime, _code, label) {
  return retiredLegacyPublishPath(label);
}

function validateCurrentTurnOrdinaryV1Authority(_runtime, _code, label) {
  return retiredLegacyPublishPath(label);
}

function validateRecoveryReceipt(receipt, { approvalId, run, operation, job, manifest, manifestDigest, nowMs }) {
  exactKeys(receipt, RECOVERY_RECEIPT_KEYS, "recovery_receipt");
  safeRef(receipt.read_id, "recovery_receipt.read_id");
  if (receipt.schema_version !== "baishang-platform-publish-recovery-read-receipt.v2" ||
      receipt.approval_id !== approvalId || receipt.prior_run_state !== "UNCERTAIN_NO_SUBMISSION" ||
      receipt.prior_operation_state !== "UNCERTAIN" || receipt.job_id !== run.job_id ||
      receipt.job_digest !== run.job_digest || (job !== null && (receipt.job_id !== job.job_id || receipt.job_digest !== canonicalDigest(job))) ||
      receipt.package_id !== manifest.package_id || receipt.package_id !== run.package_id ||
      receipt.package_digest !== manifestDigest || receipt.package_digest !== run.package_digest ||
      receipt.platform !== "douyin" || receipt.account !== manifest.platforms.douyin.account ||
      receipt.decision !== "NO_VISIBLE_REMOTE_RESULT" || ![
        "EXPLICIT_SINGLE_USE_RECOVERY_AUTHORIZATION_REQUIRED",
        "CONTINUE_CURRENT_TURN_CANONICAL_PUBLISH_FLOW"
      ].includes(receipt.next_action)) {
    throw new PlatformBridgeError("RECOVERY_RECEIPT_BINDING_DRIFT", "恢复只读回执未精确绑定旧run、job、manifest、抖音账号和NO_VISIBLE_REMOTE_RESULT决策", 409);
  }
  if (operation.platform !== "douyin" || operation.phase !== "UPLOAD" || operation.state !== "UNCERTAIN") {
    throw new PlatformBridgeError("RECOVERY_RECEIPT_BINDING_DRIFT", "恢复只读回执对应的旧operation已漂移", 409);
  }
  if (!isRecord(receipt.evidence) || receipt.evidence_digest !== canonicalDigest(receipt.evidence)) {
    throw new PlatformBridgeError("RECOVERY_EVIDENCE_DIGEST_MISMATCH", "恢复只读回执的evidence_digest不匹配", 409);
  }
  validateUncertainUploadInspection({
    origin: PLATFORM_ORIGINS.douyin,
    account: receipt.account,
    decision: receipt.decision,
    evidence: receipt.evidence
  }, receipt.account);
  const observedMs = isoMillis(receipt.observed_at, "recovery_receipt.observed_at");
  if (observedMs > nowMs || nowMs - observedMs > MAX_READ_EVIDENCE_AGE_MS) {
    throw new PlatformBridgeError("RECOVERY_RECEIPT_STALE", "恢复只读回执超过30分钟，必须重新执行只读核验", 409);
  }
  if (typeof receipt.session_call_id !== "string" || !receipt.session_call_id ||
      typeof receipt.session_root_call_id !== "string" || !receipt.session_root_call_id) {
    throw new PlatformBridgeError("RECOVERY_RECEIPT_SESSION_BINDING", "恢复只读回执缺少原始会话调用绑定", 409);
  }
  exactKeys(receipt.adapter_calls, RECOVERY_ADAPTER_CALL_KEYS, "recovery_receipt.adapter_calls");
  if (receipt.adapter_calls.inspect_uncertain_upload !== 1 || receipt.adapter_calls.read_creator !== 0 ||
      receipt.adapter_calls.upload !== 0 || receipt.adapter_calls.submit !== 0 ||
      receipt.retry_grant_issued !== false || receipt.claim_bypass_enabled !== false ||
      receipt.automatic_retry_performed !== false || receipt.external_write_performed !== false ||
      receipt.final_publication_verified !== false) {
    throw new PlatformBridgeError("RECOVERY_RECEIPT_UNSAFE", "恢复只读回执必须证明仅一次inspect、零creator-read/upload/submit、零grant/claim bypass/外部写入", 409);
  }
  return { observedMs, evidenceDigest: receipt.evidence_digest };
}

function validateManualReconciliationReceipt(receipt, {
  retrySuccessorApprovalId, sourceApprovalId, run, operation, job,
  manifest, manifestDigest, nowMs
}) {
  exactKeys(receipt, MANUAL_RECONCILIATION_RECEIPT_KEYS, "manual_reconciliation_receipt");
  safeRef(receipt.read_id, "manual_reconciliation_receipt.read_id");
  if (receipt.schema_version !== "baishang-platform-publish-manual-reconciliation-read-receipt.v1" ||
      receipt.uncertain_successor_approval_id !== retrySuccessorApprovalId ||
      receipt.original_approval_id !== sourceApprovalId ||
      receipt.prior_run_state !== "UNCERTAIN_NO_SUBMISSION" ||
      receipt.prior_operation_state !== "UNCERTAIN" ||
      receipt.job_id !== run.job_id || receipt.job_digest !== run.job_digest ||
      (job !== null && (receipt.job_id !== job.job_id || receipt.job_digest !== canonicalDigest(job))) ||
      receipt.package_id !== run.package_id || receipt.package_id !== manifest.package_id ||
      receipt.package_digest !== run.package_digest || receipt.package_digest !== manifestDigest ||
      receipt.platform !== "douyin" || receipt.account !== manifest.platforms.douyin.account ||
      receipt.decision !== "NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME" ||
      ![
        "EXPLICIT_MANUAL_CONTINUATION_AUTHORIZATION_REQUIRED",
        "CONTINUE_CURRENT_TURN_CANONICAL_PUBLISH_FLOW"
      ].includes(receipt.next_action)) {
    throw new PlatformBridgeError("MANUAL_RECONCILIATION_BINDING_DRIFT", "人工对账回执未精确绑定depth-1不确定后继、job、manifest和抖音账号", 409);
  }
  if (operation.platform !== "douyin" || operation.phase !== "UPLOAD" || operation.state !== "UNCERTAIN") {
    throw new PlatformBridgeError("MANUAL_RECONCILIATION_BINDING_DRIFT", "人工对账对应的depth-1 operation已漂移", 409);
  }
  if (!isRecord(receipt.evidence) || receipt.evidence_digest !== canonicalDigest(receipt.evidence)) {
    throw new PlatformBridgeError("MANUAL_RECONCILIATION_EVIDENCE_DIGEST_MISMATCH", "人工对账evidence_digest不匹配", 409);
  }
  validateUncertainUploadInspection({
    origin: PLATFORM_ORIGINS.douyin,
    account: receipt.account,
    decision: "NO_VISIBLE_REMOTE_RESULT",
    evidence: receipt.evidence
  }, receipt.account);
  const observedMs = isoMillis(receipt.observed_at, "manual_reconciliation_receipt.observed_at");
  if (observedMs > nowMs || nowMs - observedMs > MAX_READ_EVIDENCE_AGE_MS) {
    throw new PlatformBridgeError("MANUAL_RECONCILIATION_RECEIPT_STALE", "人工对账回执超过30分钟，必须重新执行正式只读裁决", 409);
  }
  if (typeof receipt.session_call_id !== "string" || !receipt.session_call_id ||
      typeof receipt.session_root_call_id !== "string" || !receipt.session_root_call_id) {
    throw new PlatformBridgeError("MANUAL_RECONCILIATION_SESSION_BINDING", "人工对账回执缺少原始会话调用绑定", 409);
  }
  exactKeys(receipt.adapter_calls, RECOVERY_ADAPTER_CALL_KEYS, "manual_reconciliation_receipt.adapter_calls");
  if (receipt.adapter_calls.inspect_uncertain_upload !== 1 || receipt.adapter_calls.read_creator !== 0 ||
      receipt.adapter_calls.upload !== 0 || receipt.adapter_calls.submit !== 0 ||
      receipt.does_not_prove_never_applied !== true || receipt.does_not_clear_upload_uncertain !== true ||
      receipt.authorizes_retry !== false || receipt.authorizes_publish !== false ||
      receipt.external_write_performed !== false || receipt.final_publication_verified !== false) {
    throw new PlatformBridgeError("MANUAL_RECONCILIATION_RECEIPT_UNSAFE", "人工对账回执必须保留旧不确定事实且证明零平台写入、零重试与零发布授权", 409);
  }
  return { observedMs, evidenceDigest: receipt.evidence_digest };
}

function validatePublicRetryGrant(grant, { packageId, packageDigest, nowMs }) {
  exactKeys(grant, RETRY_GRANT_PUBLIC_KEYS, "retry_grant");
  for (const [value, label] of [
    [grant.grantId, "retry_grant.grantId"],
    [grant.sourceApprovalId, "retry_grant.sourceApprovalId"],
    [grant.packageId, "retry_grant.packageId"]
  ]) safeRef(value, label);
  if (!HEX64.test(grant.packageDigest ?? "") || !HEX64.test(grant.recoveryReceiptSha256 ?? "") ||
      !HEX64.test(grant.recoveryEvidenceDigest ?? "") || !HEX64.test(grant.authorizationCommandDigest ?? "")) {
    throw new PlatformBridgeError("RETRY_GRANT_INVALID", "恢复grant摘要字段无效", 409);
  }
  if (grant.packageId !== packageId || grant.packageDigest !== packageDigest ||
      grant.recoveryDecision !== "NO_VISIBLE_REMOTE_RESULT" || grant.recoveryDepth !== 1 ||
      grant.reissueBudget !== 1 || grant.active !== true ||
      typeof grant.recoveryReceiptPath !== "string" || !grant.recoveryReceiptPath.startsWith("publish-records/") ||
      typeof grant.issuanceSessionCallId !== "string" || !grant.issuanceSessionCallId ||
      typeof grant.issuanceSessionRootCallId !== "string" || !grant.issuanceSessionRootCallId) {
    throw new PlatformBridgeError("RETRY_GRANT_INVALID", "恢复grant结构、package、决策、depth或active状态无效", 409);
  }
  const issuedMs = isoMillis(grant.issuedAt, "retry_grant.issuedAt");
  const expiresMs = isoMillis(grant.expiresAt, "retry_grant.expiresAt");
  if (issuedMs > nowMs || expiresMs <= nowMs || expiresMs <= issuedMs || expiresMs - issuedMs > MAX_READ_EVIDENCE_AGE_MS) {
    throw new PlatformBridgeError("RETRY_GRANT_EXPIRED", "恢复grant时间窗无效或已过期", 409);
  }
  return grant;
}

function retryBindingFromGrant(grant) {
  return {
    retry_grant_id: grant.grantId,
    prior_approval_id: grant.sourceApprovalId,
    recovery_receipt_path: grant.recoveryReceiptPath,
    recovery_receipt_sha256: grant.recoveryReceiptSha256,
    recovery_evidence_digest: grant.recoveryEvidenceDigest,
    recovery_depth: grant.recoveryDepth
  };
}

function retryReadFields(grant) {
  return {
    retry_grant_id: grant.grantId,
    prior_approval_id: grant.sourceApprovalId,
    recovery_evidence_digest: grant.recoveryEvidenceDigest
  };
}

function retryGrantReceipt(grant) {
  return {
    schema_version: "baishang-platform-publish-retry-grant.v1",
    retry_grant_id: grant.grantId,
    prior_approval_id: grant.sourceApprovalId,
    package_id: grant.packageId,
    package_digest: grant.packageDigest,
    recovery_decision: grant.recoveryDecision,
    recovery_receipt_path: grant.recoveryReceiptPath,
    recovery_receipt_sha256: grant.recoveryReceiptSha256,
    recovery_evidence_digest: grant.recoveryEvidenceDigest,
    recovery_depth: grant.recoveryDepth,
    reissue_budget: grant.reissueBudget,
    authorization_command_digest: grant.authorizationCommandDigest,
    issuance_session_call_id: grant.issuanceSessionCallId,
    issuance_session_root_call_id: grant.issuanceSessionRootCallId,
    issued_at: grant.issuedAt,
    expires_at: grant.expiresAt,
    active: grant.active
  };
}

function validatePublicManualContinuationGrant(grant, { packageId, packageDigest, nowMs, allowConsumed = false }) {
  exactKeys(grant, MANUAL_CONTINUATION_GRANT_PUBLIC_KEYS, "manual_continuation_grant");
  for (const [value, label] of [
    [grant.grantId, "manual_continuation_grant.grantId"],
    [grant.rootId, "manual_continuation_grant.rootId"],
    [grant.sourceApprovalId, "manual_continuation_grant.sourceApprovalId"],
    [grant.retrySuccessorApprovalId, "manual_continuation_grant.retrySuccessorApprovalId"],
    [grant.packageId, "manual_continuation_grant.packageId"],
    [grant.douyinAccount, "manual_continuation_grant.douyinAccount"],
    [grant.manualReadId, "manual_continuation_grant.manualReadId"]
  ]) safeRef(value, label);
  for (const [value, label] of [
    [grant.packageDigest, "manual_continuation_grant.packageDigest"],
    [grant.douyinAssetSha256, "manual_continuation_grant.douyinAssetSha256"],
    [grant.reconciliationReceiptSha256, "manual_continuation_grant.reconciliationReceiptSha256"],
    [grant.reconciliationEvidenceDigest, "manual_continuation_grant.reconciliationEvidenceDigest"],
    [grant.authorizationCommandDigest, "manual_continuation_grant.authorizationCommandDigest"]
  ]) if (!HEX64.test(value ?? "")) throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_INVALID", `${label}必须是SHA-256`, 409);
  if (grant.packageId !== packageId || grant.packageDigest !== packageDigest ||
      grant.reconciliationDecision !== "NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME" ||
      grant.continuationDepth !== 1 || grant.lineageDepth !== 2 || grant.continuationBudget !== 1 ||
      grant.stopOnAnyUncertain !== true || (allowConsumed ? grant.active !== false : grant.active !== true) ||
      typeof grant.reconciliationReceiptPath !== "string" || !grant.reconciliationReceiptPath.startsWith("publish-records/") ||
      typeof grant.issuanceSessionCallId !== "string" || !grant.issuanceSessionCallId ||
      typeof grant.issuanceSessionRootCallId !== "string" || !grant.issuanceSessionRootCallId) {
    throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_INVALID", "人工裁决续发grant的package、decision、depth、budget、stop或active绑定无效", 409);
  }
  exactKeys(grant.platformBudgets, MANUAL_PLATFORM_BUDGET_KEYS, "manual_continuation_grant.platformBudgets");
  for (const platform of PLATFORMS) {
    exactKeys(grant.platformBudgets[platform], MANUAL_PLATFORM_PHASE_BUDGET_KEYS, `manual_continuation_grant.platformBudgets.${platform}`);
    if (grant.platformBudgets[platform].upload !== 1 || grant.platformBudgets[platform].submit !== 1) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_INVALID", `${platform}人工续发upload/submit预算必须各为1`, 409);
    }
  }
  exactKeys(grant.retryBinding, MANUAL_RETRY_BINDING_PUBLIC_KEYS, "manual_continuation_grant.retryBinding");
  for (const [value, label] of [
    [grant.retryBinding.retryGrantId, "retryBinding.retryGrantId"],
    [grant.retryBinding.originalApprovalId, "retryBinding.originalApprovalId"]
  ]) safeRef(value, label);
  if (!HEX64.test(grant.retryBinding.recoveryReceiptSha256 ?? "") ||
      !HEX64.test(grant.retryBinding.recoveryEvidenceDigest ?? "") ||
      typeof grant.retryBinding.recoveryReceiptPath !== "string" ||
      !grant.retryBinding.recoveryReceiptPath.startsWith("publish-records/") ||
      grant.retryBinding.retryDepth !== 1) {
    throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_INVALID", "人工续发grant未保留完整depth-1 retry binding", 409);
  }
  if (grant.retryBinding.originalApprovalId !== grant.sourceApprovalId) {
    throw new PlatformBridgeError("MANUAL_CONTINUATION_LINEAGE_INVALID", "人工续发grant的原始approval与retry lineage不一致", 409);
  }
  const issuedMs = isoMillis(grant.issuedAt, "manual_continuation_grant.issuedAt");
  const expiresMs = isoMillis(grant.expiresAt, "manual_continuation_grant.expiresAt");
  if (issuedMs > nowMs || (!allowConsumed && expiresMs <= nowMs) || expiresMs <= issuedMs || expiresMs - issuedMs > MAX_READ_EVIDENCE_AGE_MS) {
    throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_EXPIRED", "人工裁决续发grant时间窗无效或已过期", 409);
  }
  return grant;
}

async function validateConsumedManualContinuationGrant({
  ledger, workspace, manifest, manifestDigest, grant, manualResumeCandidate
}) {
  if (grant.douyinAccount !== manifest.platforms.douyin.account ||
      grant.douyinAssetSha256 !== manifest.video.sha256 ||
      !HEX64.test(grant.authorizationCommandDigest ?? "")) {
    throw new PlatformBridgeError(
      "MANUAL_ZERO_ACTION_RESUME_GRANT_AUTHORITY_DRIFT",
      "已消费人工续发grant未绑定任务、抖音账号、视频摘要或唯一人工许可原话",
      409
    );
  }
  validateRetryBinding(retryBindingFromManualGrant(grant), "consumed_manual_grant.retry_binding");
  validateContinuationBinding(continuationBindingFromGrant(grant), "consumed_manual_grant.continuation_binding");
  const retryRun = ledger.getRun(grant.retrySuccessorApprovalId);
  const retryActions = ledger.getActions(grant.retrySuccessorApprovalId);
  const retryOperations = ledger.getOperations(grant.retrySuccessorApprovalId);
  if (retryRun?.source_approval_id !== grant.sourceApprovalId) {
    throw new PlatformBridgeError("MANUAL_ZERO_ACTION_RESUME_LINEAGE_MISMATCH", "已消费人工续发grant的depth-1谱系已漂移", 409);
  }
  assertUncertainUploadRecoveryShape(retryRun, retryActions, retryOperations);
  const reconciliationFile = await readJsonFile(
    workspace,
    grant.reconciliationReceiptPath,
    "consumed manual continuation reconciliation receipt",
    resolve(workspace, "publish-records")
  );
  if (basename(reconciliationFile.actual) !== MANUAL_RECONCILIATION_READ_RECEIPT_NAME ||
      relativePosix(workspace, reconciliationFile.actual) !== grant.reconciliationReceiptPath ||
      bytesDigest(reconciliationFile.bytes) !== grant.reconciliationReceiptSha256) {
    throw new PlatformBridgeError(
      "MANUAL_ZERO_ACTION_RESUME_RECONCILIATION_DRIFT",
      "已消费人工续发grant绑定的正式人工对账回执路径或字节摘要已漂移",
      409
    );
  }
  const issuedMs = isoMillis(grant.issuedAt, "consumed_manual_grant.issuedAt");
  const validated = validateManualReconciliationReceipt(reconciliationFile.value, {
    retrySuccessorApprovalId: grant.retrySuccessorApprovalId,
    sourceApprovalId: grant.sourceApprovalId,
    run: retryRun,
    operation: retryOperations[0],
    job: null,
    manifest,
    manifestDigest,
    nowMs: issuedMs
  });
  if (reconciliationFile.value.read_id !== grant.manualReadId ||
      validated.evidenceDigest !== grant.reconciliationEvidenceDigest ||
      issuedMs <= validated.observedMs ||
      isoMillis(grant.expiresAt, "consumed_manual_grant.expiresAt") > validated.observedMs + MAX_READ_EVIDENCE_AGE_MS) {
    throw new PlatformBridgeError(
      "MANUAL_ZERO_ACTION_RESUME_RECONCILIATION_DRIFT",
      "已消费人工续发grant未严格晚于并精确绑定正式人工对账证据",
      409
    );
  }
  const candidateClaims = new Map(manualResumeCandidate.assetClaims.map((row) => [row.platform, row]));
  if (candidateClaims.size !== PLATFORMS.length || PLATFORMS.some((platform) => {
    const row = candidateClaims.get(platform);
    return !row || row.account !== manifest.platforms[platform].account || row.assetSha256 !== manifest.video.sha256;
  })) {
    throw new PlatformBridgeError(
      "MANUAL_ZERO_ACTION_RESUME_CLAIM_BINDING_MISMATCH",
      "已消费manual successor的三平台claim transfer与当前manifest不一致",
      409
    );
  }
  return reconciliationFile;
}

function retryBindingFromManualGrant(grant) {
  return {
    retry_grant_id: grant.retryBinding.retryGrantId,
    prior_approval_id: grant.retryBinding.originalApprovalId,
    recovery_receipt_path: grant.retryBinding.recoveryReceiptPath,
    recovery_receipt_sha256: grant.retryBinding.recoveryReceiptSha256,
    recovery_evidence_digest: grant.retryBinding.recoveryEvidenceDigest,
    recovery_depth: grant.retryBinding.retryDepth
  };
}

// Historical grants stay readable; their sentence digests are not re-derived.
// None can authorize new work, so every stored grant is treated as legacy.
function retryGrantUsesCanonicalAuthority(_grant) {
  return false;
}

function retryGrantUsesLegacyAuthority(grant) {
  return grant !== null && HEX64.test(grant.authorizationCommandDigest ?? "");
}

function continuationBindingFromGrant(grant) {
  return {
    manual_continuation_grant_id: grant.grantId,
    uncertain_successor_approval_id: grant.retrySuccessorApprovalId,
    manual_reconciliation_read_id: grant.manualReadId,
    manual_reconciliation_receipt_path: grant.reconciliationReceiptPath,
    manual_reconciliation_receipt_sha256: grant.reconciliationReceiptSha256,
    manual_reconciliation_evidence_digest: grant.reconciliationEvidenceDigest,
    manual_reconciliation_decision: grant.reconciliationDecision,
    continuation_depth: grant.continuationDepth
  };
}

function manualReadFields(grant) {
  return {
    ...retryReadFields({
      grantId: grant.retryBinding.retryGrantId,
      sourceApprovalId: grant.retryBinding.originalApprovalId,
      recoveryEvidenceDigest: grant.retryBinding.recoveryEvidenceDigest
    }),
    ...continuationBindingFromGrant(grant)
  };
}

function manualContinuationGrantReceipt(grant) {
  return {
    schema_version: "baishang-platform-publish-manual-continuation-grant.v1",
    manual_continuation_grant_id: grant.grantId,
    root_id: grant.rootId,
    original_approval_id: grant.sourceApprovalId,
    uncertain_successor_approval_id: grant.retrySuccessorApprovalId,
    package_id: grant.packageId,
    package_digest: grant.packageDigest,
    douyin_account: grant.douyinAccount,
    douyin_asset_sha256: grant.douyinAssetSha256,
    manual_reconciliation_read_id: grant.manualReadId,
    manual_reconciliation_decision: grant.reconciliationDecision,
    manual_reconciliation_receipt_path: grant.reconciliationReceiptPath,
    manual_reconciliation_receipt_sha256: grant.reconciliationReceiptSha256,
    manual_reconciliation_evidence_digest: grant.reconciliationEvidenceDigest,
    continuation_depth: grant.continuationDepth,
    lineage_depth: grant.lineageDepth,
    continuation_budget: grant.continuationBudget,
    platform_budgets: grant.platformBudgets,
    stop_on_any_uncertain: grant.stopOnAnyUncertain,
    retry_binding: retryBindingFromManualGrant(grant),
    authorization_command_digest: grant.authorizationCommandDigest,
    issuance_session_call_id: grant.issuanceSessionCallId,
    issuance_session_root_call_id: grant.issuanceSessionRootCallId,
    issued_at: grant.issuedAt,
    expires_at: grant.expiresAt,
    active: grant.active,
    external_write_authorized: false,
    publish_authorized: false
  };
}

function manualDiagnostic(error) {
  const code = typeof error?.code === "string" && MANUAL_UPLOAD_DIAGNOSTIC_BY_CODE.has(error.code)
    ? error.code
    : null;
  return code === null ? null : { code, stage: MANUAL_UPLOAD_DIAGNOSTIC_BY_CODE.get(code) };
}

function creatorReadBindingDigest(workspace, manifestFile, manifest, manifestDigest, outputDir, retryGrant = null, manualGrant = null) {
  return canonicalDigest({
    schema_version: manualGrant !== null
      ? "baishang-platform-creator-read-binding.v3"
      : retryGrant === null ? "baishang-platform-creator-read-binding.v1" : "baishang-platform-creator-read-binding.v2",
    manifest_path: relativePosix(workspace, manifestFile.actual),
    output_dir: relativePosix(workspace, outputDir),
    package_id: manifest.package_id,
    package_digest: manifestDigest,
    targets: Object.fromEntries(PLATFORMS.map((platform) => [platform, {
      account: manifest.platforms[platform].account,
      origin: PLATFORM_ORIGINS[platform],
      work_match: manifest.platforms[platform].work_match
    }])),
    ...(manualGrant !== null ? {
      retry_binding: retryBindingFromManualGrant(manualGrant),
      continuation_binding: continuationBindingFromGrant(manualGrant)
    } : retryGrant === null ? {} : { retry_binding: retryBindingFromGrant(retryGrant) })
  });
}

function publishBindingDigest(context) {
  const retryGrant = context.retryGrant ?? null;
  const manualGrant = context.manualGrant ?? null;
  return canonicalDigest({
    schema_version: manualGrant !== null
      ? "baishang-platform-publish-binding.v3"
      : retryGrant === null ? "baishang-platform-publish-binding.v1" : "baishang-platform-publish-binding.v2",
    job_path: context.jobPath,
    job_digest: context.jobDigest,
    approval_path: context.approvalPath,
    approval_envelope_digest: context.approvalEnvelopeDigest,
    approval_record_digest: context.approval.approval_record_digest,
    package_id: context.manifest.package_id,
    package_digest: context.manifestDigest,
    targets: context.approvalRecord.targets,
    account_policy: context.readAccountPolicy,
    content_exception: context.contentExceptionAuthorization,
    ...(manualGrant !== null ? {
      retry_binding: retryBindingFromManualGrant(manualGrant),
      continuation_binding: continuationBindingFromGrant(manualGrant)
    } : retryGrant === null ? {} : { retry_binding: retryBindingFromGrant(retryGrant) })
  });
}

export async function createPlatformExecutor(options = {}) {
  const workspace = await secureWorkspace(options.workspaceRoot);
  const now = typeof options.now === "function" ? options.now : Date.now;
  const leaseMs = Number.isInteger(options.leaseMs) && options.leaseMs >= 10_000 ? options.leaseMs : 60_000;
  const adapter = options.adapter ?? null;
  const afterRecoveryReceipt = typeof options.afterRecoveryReceipt === "function" ? options.afterRecoveryReceipt : null;
  const afterTerminalReceipt = typeof options.afterTerminalReceipt === "function" ? options.afterTerminalReceipt : null;
  const beforeRetryGrantReceipt = typeof options.beforeRetryGrantReceipt === "function" ? options.beforeRetryGrantReceipt : null;
  const beforeManualContinuationGrantReceipt = typeof options.beforeManualContinuationGrantReceipt === "function"
    ? options.beforeManualContinuationGrantReceipt
    : null;
  const beforeCheckpointCommitConsume = typeof options.beforeCheckpointCommitConsume === "function"
    ? options.beforeCheckpointCommitConsume
    : null;
  const afterAuthorizationConsumed = typeof options.afterAuthorizationConsumed === "function" ? options.afterAuthorizationConsumed : null;
  const afterOutputClaim = typeof options.afterOutputClaim === "function" ? options.afterOutputClaim : null;
  const afterReconcileLedgerMutation = typeof options.afterReconcileLedgerMutation === "function"
    ? options.afterReconcileLedgerMutation
    : null;
  const manualContinuationScope = validateManualContinuationScope(options.manualContinuationScope);
  // Historical option name retained for API compatibility. In production this
  // requires the tool-owned current-session direct-command binding; it does not
  // register or require a second ApprovalService ask.
  const requireRuntimeApproval = options.requireRuntimeApproval === true;
  const governanceConfigured = options.governancePath ?? join(workspace, "config", "governance.yaml");
  if (!isAbsolute(governanceConfigured)) throw new PlatformBridgeError("GOVERNANCE_PATH", "governancePath必须是绝对路径", 500);
  const governanceConfiguredInfo = await lstat(governanceConfigured).catch(() => null);
  if (!governanceConfiguredInfo || !governanceConfiguredInfo.isFile() || governanceConfiguredInfo.isSymbolicLink()) throw new PlatformBridgeError("GOVERNANCE_PATH", "governancePath必须是非链接常规文件", 500);
  const governancePath = await realpath(governanceConfigured);
  if (!inside(workspace, governancePath)) throw new PlatformBridgeError("GOVERNANCE_PATH", "governancePath必须位于工作区", 500);
  const governanceInfo = await lstat(governancePath);
  if (!governanceInfo.isFile() || governanceInfo.isSymbolicLink()) throw new PlatformBridgeError("GOVERNANCE_PATH", "governancePath必须是非链接常规文件", 500);
  const policyConfigured = options.policyPath ?? join(workspace, "config", "agent-presets", "new-media", "platform-policy.json");
  if (!isAbsolute(policyConfigured)) throw new PlatformBridgeError("POLICY_PATH", "policyPath必须是绝对路径", 500);
  const policyConfiguredInfo = await lstat(policyConfigured).catch(() => null);
  if (!policyConfiguredInfo || !policyConfiguredInfo.isFile() || policyConfiguredInfo.isSymbolicLink()) throw new PlatformBridgeError("POLICY_PATH", "policyPath必须是非链接常规文件", 500);
  const policyPath = await realpath(policyConfigured);
  if (!inside(workspace, policyPath)) throw new PlatformBridgeError("POLICY_PATH", "policyPath必须位于工作区", 500);
  const policyInfo = await lstat(policyPath);
  if (!policyInfo.isFile() || policyInfo.isSymbolicLink()) throw new PlatformBridgeError("POLICY_PATH", "policyPath必须是非链接常规文件", 500);
  let hostStateRoot = options.hostStateRoot ?? (options.ledgerPath === ":memory:" ? join(workspace, ".test-host-state") : DEFAULT_HOST_STATE_ROOT);
  let ledgerPath = options.ledgerPath ?? join(DEFAULT_HOST_STATE_ROOT, ".baishang-platform-publish.sqlite");
  if (ledgerPath !== ":memory:") {
    const hostStateConfigured = hostStateRoot;
    if (!isAbsolute(hostStateConfigured) || !isAbsolute(ledgerPath)) throw new PlatformBridgeError("HOST_STATE_PATH", "Host state与ledgerPath必须是绝对路径", 500);
    const hostStateResolved = resolve(hostStateConfigured);
    await mkdir(hostStateResolved, { recursive: true, mode: 0o700 });
    const hostStateInfo = await lstat(hostStateResolved).catch(() => null);
    if (!hostStateInfo || !hostStateInfo.isDirectory() || hostStateInfo.isSymbolicLink()) throw new PlatformBridgeError("HOST_STATE_PATH", "Host state必须是非链接目录", 500);
    hostStateRoot = await realpath(hostStateResolved);
    if (hostStateRoot !== hostStateResolved || inside(workspace, hostStateRoot)) throw new PlatformBridgeError("HOST_STATE_PATH", "Host state必须是工作区外的真实路径", 500);
    const currentUid = typeof process.getuid === "function" ? process.getuid() : null;
    if ((currentUid !== null && hostStateInfo.uid !== currentUid) || (hostStateInfo.mode & 0o777) !== 0o700) {
      throw new PlatformBridgeError("HOST_STATE_PERMISSIONS", "Host state必须由当前Host用户拥有且权限为0700", 500);
    }
    const configuredParent = await realpath(dirname(resolve(ledgerPath))).catch(() => null);
    if (configuredParent !== hostStateRoot) throw new PlatformBridgeError("LEDGER_PATH", "ledgerPath必须直接位于Host私有状态目录", 500);
    ledgerPath = join(hostStateRoot, basename(ledgerPath));
    let ledgerInfo = await lstat(ledgerPath).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (ledgerInfo === null) {
      const handle = await open(ledgerPath, "wx", 0o600).catch((error) => {
        if (error?.code === "EEXIST") return null;
        throw error;
      });
      await handle?.close();
      ledgerInfo = await lstat(ledgerPath).catch(() => null);
    }
    if (!ledgerInfo || !ledgerInfo.isFile() || ledgerInfo.isSymbolicLink() || await realpath(ledgerPath) !== ledgerPath) {
      throw new PlatformBridgeError("LEDGER_PATH", "ledgerPath不得是链接且必须是真实常规文件", 500);
    }
    if ((currentUid !== null && ledgerInfo.uid !== currentUid) || (ledgerInfo.mode & 0o777) !== 0o600) {
      throw new PlatformBridgeError("LEDGER_PERMISSIONS", "Host ledger必须由当前Host用户拥有且权限为0600", 500);
    }
  }
  const ledger = new PlatformPublishLedger(ledgerPath);
  const publishTargetResolver = typeof options.publishTargetResolver === "function"
    ? options.publishTargetResolver
    : resolvePublishTarget;
  const requireFreshPublishTarget = async ({ manifestPathInput, manifestFile, manifest, manifestDigest }, label) => {
    const resolved = await publishTargetResolver({
      workspaceRoot: workspace,
      inspectLedgerEligibility: (input) => ledger.inspectFreshPublishTarget(input)
    });
    if (!isRecord(resolved) || resolved.status !== "UNIQUE_READY" || !isRecord(resolved.selected_target)) {
      const reasons = Array.isArray(resolved?.reason_codes)
        ? resolved.reason_codes.filter((reason) => typeof reason === "string").join(",")
        : "RESOLVER_RESULT_INVALID";
      throw new PlatformBridgeError(
        "FRESH_PUBLISH_TARGET_REQUIRED",
        `${label}必须绑定Host固定索引当前唯一READY的fresh publish target${reasons ? ` (${reasons})` : ""}`,
        409
      );
    }
    const selected = resolved.selected_target;
    const actualManifestPath = relativePosix(workspace, manifestFile.actual);
    if (manifestPathInput !== selected.manifest_path ||
        actualManifestPath !== selected.manifest_path ||
        manifest.package_id !== selected.package_id ||
        manifestDigest !== selected.manifest_digest ||
        manifest.video?.sha256 !== selected.video_sha256) {
      throw new PlatformBridgeError(
        "FRESH_PUBLISH_TARGET_BINDING_MISMATCH",
        `${label}的manifest路径、摘要、package或视频摘要与Host选中的唯一fresh target不一致`,
        409
      );
    }
    return selected;
  };
  const assertSameFreshTarget = (expected, current, label) => {
    if (!isRecord(expected) || !isRecord(current) || canonicalDigest(expected) !== canonicalDigest(current)) {
      throw new PlatformBridgeError(
        "FRESH_PUBLISH_TARGET_SELECTION_DRIFT",
        `${label}期间Host选中的fresh target记录发生变化，必须重新从creator-read开始`,
        409
      );
    }
    return current;
  };
  const creatorLoginCheckpoints = new Map();
  const creatorLoginCheckpointCommitHandles = new Map();
  const humanIntentCapturedAtByRoot = new Map();
  const bindCapturedHumanIntent = (validated, label) => {
    const capturedAt = humanIntentCapturedAtByRoot.get(validated.rootCallId);
    if (capturedAt !== undefined && capturedAt !== validated.capturedAt) {
      throw new PlatformBridgeError("HUMAN_INTENT_CAPTURED_AT_DRIFT", `${label}的原始人工事件时间发生漂移`, 409);
    }
    humanIntentCapturedAtByRoot.set(validated.rootCallId, validated.capturedAt);
    return validated;
  };
  const bindCurrentTurnCanonicalAuthority = (runtime, code, label) => bindCapturedHumanIntent(
    validateCurrentTurnCanonicalAuthority(runtime, code, label),
    label
  );
  const bindCurrentTurnOrdinaryV1Authority = (runtime, code, label) => bindCapturedHumanIntent(
    validateCurrentTurnOrdinaryV1Authority(runtime, code, label),
    label
  );
  const externalOperationFenceDigest = () => ledger.externalOperationFenceDigest();
  const authorityFromCreatorRuntime = (prepared, runtimeApproval) => {
    const ordinaryFreshV1 = prepared.retryGrant === null && prepared.manualGrant === null;
    const bindAuthority = ordinaryFreshV1
      ? bindCurrentTurnOrdinaryV1Authority
      : bindCurrentTurnCanonicalAuthority;
    bindAuthority({
      callId: runtimeApproval?.callId,
      rootCallId: runtimeApproval?.rootCallId,
      authorizationText: runtimeApproval?.authorizationText,
      humanMessageId: runtimeApproval?.humanMessageId,
      turn: runtimeApproval?.turn,
      capturedAt: runtimeApproval?.capturedAt
    }, "LOGIN_CHECKPOINT_ORIGINAL_INTENT_REQUIRED", "登录checkpoint原始发布意图");
    return {
      authorizationText: runtimeApproval.authorizationText,
      authorizationTextDigest: bytesDigest(Buffer.from(runtimeApproval.authorizationText, "utf8")),
      humanMessageId: runtimeApproval.humanMessageId,
      turn: runtimeApproval.turn,
      capturedAt: runtimeApproval.capturedAt,
      intentRootCallId: runtimeApproval.rootCallId
    };
  };
  const withCreatorLoginCheckpoint = ({ response, prepared, runtimeApproval, platform, challenged }) => {
    const ordinaryFreshV1 = prepared.retryGrant === null && prepared.manualGrant === null;
    const manualV3 = prepared.manualGrant !== null;
    // Login capability checkpoints are deliberately limited to the ordinary
    // fresh-v1 path and the pre-existing task-scoped manual-v3 path.  A v2
    // recovery grant retains its absorbing recovery contract and cannot acquire
    // this continuation surface by accident.
    if (!challenged || (!ordinaryFreshV1 && !manualV3) ||
        typeof runtimeApproval?.sessionIdentity !== "string" || !runtimeApproval.sessionIdentity) return response;
    let authority;
    try {
      authority = authorityFromCreatorRuntime(prepared, runtimeApproval);
    } catch {
      return response;
    }
    if (manualV3) {
      requireManualScope(
        prepared.manifest,
        prepared.manifestDigest,
        prepared.manualGrant.retrySuccessorApprovalId,
        prepared.manualGrant.sourceApprovalId
      );
    }
    const inherited = typeof runtimeApproval?.checkpointId === "string"
      ? creatorLoginCheckpoints.get(runtimeApproval.checkpointId)
      : null;
    const issuedExpiresMs = manualV3 ? Date.parse(prepared.manualGrant.expiresAt) : Number.POSITIVE_INFINITY;
    const expiresAtMs = Math.min(
      now() + CREATOR_LOGIN_CHECKPOINT_TTL_MS,
      issuedExpiresMs,
      Number.isFinite(inherited?.expiresAtMs) ? inherited.expiresAtMs : Number.POSITIVE_INFINITY
    );
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now()) return response;
    const checkpointId = inherited?.checkpointId ?? `login-checkpoint-${randomUUID()}`;
    for (const [existingId, existing] of creatorLoginCheckpoints) {
      if (existingId !== checkpointId && existing.packageId === prepared.manifest.package_id &&
          existing.packageDigest === prepared.manifestDigest) {
        if (existing.commitHandle?.id) creatorLoginCheckpointCommitHandles.delete(existing.commitHandle.id);
        creatorLoginCheckpoints.delete(existingId);
      }
    }
    creatorLoginCheckpoints.set(checkpointId, {
      checkpointId,
      packageId: prepared.manifest.package_id,
      packageDigest: prepared.manifestDigest,
      manifestPath: relativePosix(workspace, prepared.manifestPath),
      publishFlow: ordinaryFreshV1 ? "ORDINARY_FRESH_V1" : "MANUAL_CONTINUATION_V3",
      manualContinuationGrantId: manualV3 ? prepared.manualGrant.grantId : null,
      freshTargetDigest: ordinaryFreshV1 ? canonicalDigest(prepared.freshTarget) : null,
      authority,
      sessionIdentity: typeof runtimeApproval.sessionIdentity === "string" ? runtimeApproval.sessionIdentity : null,
      platform,
      state: "WAITING_FOR_LOGIN_CAPABILITY",
      expiresAtMs,
      externalOperationFenceDigest: externalOperationFenceDigest(),
      acknowledgement: null,
      commitHandle: null,
      consumedCommitHandleDigest: null
    });
    return {
      ...response,
      login_checkpoint: {
        state: "WAITING_FOR_LOGIN_CAPABILITY",
        checkpoint_id: checkpointId,
        package_id: prepared.manifest.package_id,
        package_digest: prepared.manifestDigest,
        failed_platform: platform,
        publish_flow: ordinaryFreshV1 ? "ORDINARY_FRESH_V1" : "MANUAL_CONTINUATION_V3",
        expires_at: new Date(expiresAtMs).toISOString(),
        acknowledgement_is_publish_authority: false,
        next_tool: "platform_creator_login_checkpoint_resume"
      }
    };
  };
  const runAuthoritativeGate = options.gateRunner ?? await createGateRunner({
    pythonPath: options.pythonPath,
    pythonSha256: options.pythonSha256,
    validatorPath: options.validatorPath,
    validatorSha256: options.validatorSha256,
    policyPath,
    policySha256: options.policySha256
  });

  function requireManualScope(manifest, manifestDigest, retrySuccessorApprovalId, originalApprovalId) {
    if (manualContinuationScope === null) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_DISABLED", "本Host未配置任务级人工裁决续发scope，默认永久停止", 409);
    }
    if (manualContinuationScope.packageId !== manifest.package_id ||
        manualContinuationScope.packageDigest !== manifestDigest ||
        manualContinuationScope.originalApprovalId !== originalApprovalId ||
        manualContinuationScope.uncertainSuccessorApprovalId !== retrySuccessorApprovalId ||
        manualContinuationScope.douyinAccountId !== manifest.platforms.douyin.account) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_MISMATCH", "人工裁决续发scope未精确绑定当前R6 package、depth-1 successor或抖音号ID", 409);
    }
    return manualContinuationScope;
  }

  function requireRecoverySingleCommandScope(manifest, manifestDigest, originalApprovalId) {
    if (manualContinuationScope === null ||
        manualContinuationScope.packageId !== manifest.package_id ||
        manualContinuationScope.packageDigest !== manifestDigest ||
        manualContinuationScope.originalApprovalId !== originalApprovalId ||
        manualContinuationScope.douyinAccountId !== manifest.platforms.douyin.account) {
      throw new PlatformBridgeError(
        "RECOVERY_SINGLE_COMMAND_SCOPE_UNAVAILABLE",
        "canonical depth-1恢复仅允许Host九字段scope锁定的旧primary/package/抖音账号；不得索取旧恢复口令",
        409
      );
    }
    return manualContinuationScope;
  }

  function assertRecoveryAccountLineageSupported(approvalId) {
    const claims = ledger.getAssetClaims(approvalId);
    if (claims.some((row) => row.account === CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM)) {
      throw new PlatformBridgeError(
        "CURRENT_SESSION_ACCOUNT_RECOVERY_UNSUPPORTED",
        "默认跳过账号核检的current-session claim不得进入旧v2/v3恢复谱系；禁止对manifest账号做误导性远程检查",
        409
      );
    }
    return claims;
  }

  async function activeManualContinuationGrant(manifest, manifestDigest, nowMs = now()) {
    const raw = ledger.getActiveManualContinuationGrant(manifest.package_id, manifestDigest, nowMs);
    if (raw === null) return null;
    const grant = validatePublicManualContinuationGrant(raw, {
      packageId: manifest.package_id,
      packageDigest: manifestDigest,
      nowMs
    });
    requireManualScope(manifest, manifestDigest, grant.retrySuccessorApprovalId, grant.sourceApprovalId);
    if (grant.douyinAccount !== manifest.platforms.douyin.account ||
        grant.douyinAssetSha256 !== manifest.video.sha256 ||
        !HEX64.test(grant.authorizationCommandDigest ?? "")) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_AUTHORITY_DRIFT", "人工裁决续发grant未绑定任务、抖音账号、视频摘要或唯一人工许可原话", 409);
    }
    validateRetryBinding(retryBindingFromManualGrant(grant), "manual_continuation_grant.retry_binding");
    validateContinuationBinding(continuationBindingFromGrant(grant), "manual_continuation_grant.continuation_binding");
    const retryRun = ledger.getRun(grant.retrySuccessorApprovalId);
    const retryActions = ledger.getActions(grant.retrySuccessorApprovalId);
    const retryOperations = ledger.getOperations(grant.retrySuccessorApprovalId);
    if (retryRun?.source_approval_id !== grant.sourceApprovalId) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_LINEAGE_DRIFT", "depth-1 successor未绑定原始approval", 409);
    }
    assertUncertainUploadRecoveryShape(retryRun, retryActions, retryOperations);
    const reconciliationFile = await readJsonFile(
      workspace,
      grant.reconciliationReceiptPath,
      "manual_continuation_grant.reconciliation_receipt",
      resolve(workspace, "publish-records")
    );
    if (basename(reconciliationFile.actual) !== MANUAL_RECONCILIATION_READ_RECEIPT_NAME ||
        relativePosix(workspace, reconciliationFile.actual) !== grant.reconciliationReceiptPath ||
        bytesDigest(reconciliationFile.bytes) !== grant.reconciliationReceiptSha256) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_RECEIPT_DRIFT", "人工裁决续发grant绑定的正式对账回执路径或字节摘要已漂移", 409);
    }
    const validated = validateManualReconciliationReceipt(reconciliationFile.value, {
      retrySuccessorApprovalId: grant.retrySuccessorApprovalId,
      sourceApprovalId: grant.sourceApprovalId,
      run: retryRun,
      operation: retryOperations[0],
      job: null,
      manifest,
      manifestDigest,
      nowMs
    });
    if (reconciliationFile.value.read_id !== grant.manualReadId ||
        reconciliationFile.value.session_root_call_id !== grant.issuanceSessionRootCallId ||
        validated.evidenceDigest !== grant.reconciliationEvidenceDigest ||
        Date.parse(grant.issuedAt) <= validated.observedMs ||
        Date.parse(grant.expiresAt) > validated.observedMs + MAX_READ_EVIDENCE_AGE_MS) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_EVIDENCE_DRIFT", "人工裁决续发grant未严格晚于并精确绑定fresh正式人工对账证据", 409);
    }
    return grant;
  }

  async function assertActiveManualContinuationGrant(manifest, manifestDigest, expectedGrant) {
    const current = await activeManualContinuationGrant(manifest, manifestDigest, now());
    if (current === null || canonicalDigest(current) !== canonicalDigest(expectedGrant)) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_TOCTOU", "人工裁决续发grant在执行前已消费、过期或发生漂移", 409);
    }
    return current;
  }

  async function activeRetryGrant(manifest, manifestDigest, nowMs = now()) {
    const raw = ledger.getActiveRetryGrant(manifest.package_id, manifestDigest, nowMs);
    if (raw === null) return null;
    const grant = validatePublicRetryGrant(raw, {
      packageId: manifest.package_id,
      packageDigest: manifestDigest,
      nowMs
    });
    if (!retryGrantUsesCanonicalAuthority(grant) && !retryGrantUsesLegacyAuthority(grant)) {
      throw new PlatformBridgeError("RETRY_GRANT_AUTHORITY_DRIFT", "恢复grant未绑定唯一允许的人工恢复原话", 409);
    }
    const binding = retryBindingFromGrant(grant);
    validateRetryBinding(binding, "retry_grant.binding");
    const sourceRun = ledger.getRun(grant.sourceApprovalId);
    const sourceActions = ledger.getActions(grant.sourceApprovalId);
    const sourceOperations = ledger.getOperations(grant.sourceApprovalId);
    assertUncertainUploadRecoveryShape(sourceRun, sourceActions, sourceOperations);
    const publishRoot = resolve(workspace, "publish-records");
    const recoveryFile = await readJsonFile(
      workspace,
      grant.recoveryReceiptPath,
      "retry_grant.recovery_receipt",
      publishRoot
    );
    if (basename(recoveryFile.actual) !== RECOVERY_READ_RECEIPT_NAME ||
        relativePosix(workspace, recoveryFile.actual) !== grant.recoveryReceiptPath ||
        bytesDigest(recoveryFile.bytes) !== grant.recoveryReceiptSha256) {
      throw new PlatformBridgeError("RETRY_GRANT_RECEIPT_DRIFT", "恢复grant绑定的只读回执路径或摘要已漂移", 409);
    }
    const validated = validateRecoveryReceipt(recoveryFile.value, {
      approvalId: grant.sourceApprovalId,
      run: sourceRun,
      operation: sourceOperations[0],
      job: null,
      manifest,
      manifestDigest,
      nowMs
    });
    if (validated.evidenceDigest !== grant.recoveryEvidenceDigest ||
        Date.parse(grant.issuedAt) <= validated.observedMs ||
        Date.parse(grant.expiresAt) > validated.observedMs + MAX_READ_EVIDENCE_AGE_MS) {
      throw new PlatformBridgeError("RETRY_GRANT_EVIDENCE_DRIFT", "恢复grant未精确绑定fresh recovery evidence时间窗", 409);
    }
    return grant;
  }

  async function assertActiveRetryGrant(manifest, manifestDigest, expectedGrant) {
    const current = await activeRetryGrant(manifest, manifestDigest, now());
    if (current === null || canonicalDigest(current) !== canonicalDigest(expectedGrant)) {
      throw new PlatformBridgeError("RETRY_GRANT_TOCTOU", "恢复grant在执行前已消费、过期或发生漂移", 409);
    }
    return current;
  }

  async function loadPublishContext({ jobPath, approvalPath }, { requireEmptyOutput = true } = {}) {
    exactInput({ jobPath, approvalPath }, ["jobPath", "approvalPath"], "publish request");
    assertPublishRequestPathPolicy(workspace, { jobPath, approvalPath });
    const approvedRoot = resolve(workspace, "approved");
    const jobFile = await readJsonFile(workspace, jobPath, "jobPath");
    const approvalFile = await readJsonFile(workspace, approvalPath, "approvalPath", approvedRoot);
    const job = jobFile.value;
    const approval = approvalFile.value;
    validateJob(job);
    const manifestFile = await readJsonFile(workspace, job.manifest_path, "manifest");
    const manifest = manifestFile.value;
    const manifestDigest = await validateManifest(workspace, manifest, manifestFile.actual);
    if (job.package_id !== manifest.package_id || job.manifest_digest !== manifestDigest) throw new PlatformBridgeError("JOB_DRIFT", "job未绑定当前manifest", 409);
    // Ordinary v1 is allowed to start only from the one Host-selected fresh
    // target. Retry/manual v2/v3 retain their separate immutable recovery
    // lineage and deliberately do not consult the fresh-target selector.
    let freshTarget = null;
    if (job.schema_version === "baishang-platform-publish-job.v1") {
      freshTarget = await requireFreshPublishTarget({
        manifestPathInput: job.manifest_path,
        manifestFile,
        manifest,
        manifestDigest
      }, "publish v1");
    }
    for (const platform of PLATFORMS) {
      const plan = manifest.platforms[platform];
      if (plan.publish_intent === "REPLACE") throw new PlatformBridgeError("REPLACE_CAPABILITY_UNAVAILABLE", "安全适配器尚未实现原作品身份复核，禁止REPLACE", 409);
      if (plan.schedule !== "IMMEDIATE") throw new PlatformBridgeError("SCHEDULE_CAPABILITY_UNAVAILABLE", "allow_unattended_publish=false时只允许当前会话立即提交", 409);
    }
    const governanceBytes = await readFile(governancePath);
    const governanceSha = bytesDigest(governanceBytes);
    const policyBytes = await readFile(policyPath);
    const policySha = bytesDigest(policyBytes);
    if (job.platform_policy_sha256 !== policySha) throw new PlatformBridgeError("POLICY_DRIFT", "job绑定的platform-policy摘要已变化，必须重新审批", 409);
    if (job.governance_sha256 !== governanceSha) throw new PlatformBridgeError("GOVERNANCE_DRIFT", "job绑定的governance摘要已变化，必须重新审批", 409);
    parseGovernancePublishing(new TextDecoder("utf-8", { fatal: true }).decode(governanceBytes));
    const [activeGrant, activeManualGrant] = await Promise.all([
      activeRetryGrant(manifest, manifestDigest, now()),
      activeManualContinuationGrant(manifest, manifestDigest, now())
    ]);
    if (activeGrant !== null && activeManualGrant !== null) {
      throw new PlatformBridgeError("RECOVERY_GRANT_CONFLICT", "同一package不得同时存在depth-1恢复grant与人工裁决续发grant", 409);
    }
    let retryGrant = null;
    let manualGrant = null;
    let resumeCandidate = null;
    let manualResumeCandidate = null;
    let manualResumeReconciliationFile = null;
    if (job.schema_version === "baishang-platform-publish-job.v3") {
      if (activeGrant !== null) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_JOB_REQUIRED", "人工裁决续发链不得绑定未消费的depth-1普通恢复grant", 409);
      }
      if (activeManualGrant === null) {
        const candidateApprovalId = approval?.approval_record?.approval_id;
        if (typeof candidateApprovalId === "string" && candidateApprovalId) {
          manualResumeCandidate = ledger.getCommittedManualZeroActionResumeCandidate(candidateApprovalId);
        }
        if (manualResumeCandidate === null) {
          throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_REQUIRED", "v3 job必须绑定active人工续发grant或严格零外部动作的已消费manual successor", 409);
        }
        manualGrant = validatePublicManualContinuationGrant(manualResumeCandidate.manualContinuationGrant, {
          packageId: manifest.package_id,
          packageDigest: manifestDigest,
          nowMs: now(),
          allowConsumed: true
        });
        manualResumeReconciliationFile = await validateConsumedManualContinuationGrant({
          ledger,
          workspace,
          manifest,
          manifestDigest,
          grant: manualGrant,
          manualResumeCandidate
        });
      } else manualGrant = activeManualGrant;
      requireManualScope(manifest, manifestDigest, manualGrant.retrySuccessorApprovalId, manualGrant.sourceApprovalId);
      if (canonicalDigest(job.retry_binding) !== canonicalDigest(retryBindingFromManualGrant(manualGrant)) ||
          canonicalDigest(job.continuation_binding) !== canonicalDigest(continuationBindingFromGrant(manualGrant))) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_BINDING_DRIFT", "job v3的retry_binding或continuation_binding与Host grant不一致", 409);
      }
      if (manualResumeCandidate !== null && (
        manualResumeCandidate.sourceApprovalId !== manualGrant.sourceApprovalId ||
        manualResumeCandidate.retrySuccessorApprovalId !== manualGrant.retrySuccessorApprovalId
      )) {
        throw new PlatformBridgeError("MANUAL_ZERO_ACTION_RESUME_LINEAGE_MISMATCH", "已消费manual successor的谱系与job v3不一致", 409);
      }
    } else if (job.schema_version === "baishang-platform-publish-job.v2") {
      if (activeManualGrant !== null) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_JOB_REQUIRED", "该package存在active人工续发grant，v2 job不得绕过continuation_binding", 409);
      }
      if (activeGrant === null) {
        const candidateApprovalId = approval?.approval_record?.approval_id;
        if (typeof candidateApprovalId === "string" && candidateApprovalId) {
          resumeCandidate = ledger.getCommittedZeroActionResumeCandidate(candidateApprovalId);
        }
        if (resumeCandidate === null) {
          throw new PlatformBridgeError("RETRY_GRANT_REQUIRED", "恢复job必须绑定active grant或严格零外部动作的已消费恢复后继", 409);
        }
        retryGrant = resumeCandidate.retryGrant;
      } else retryGrant = activeGrant;
      if (canonicalDigest(job.retry_binding) !== canonicalDigest(retryBindingFromGrant(retryGrant))) {
        throw new PlatformBridgeError("RETRY_BINDING_DRIFT", "job.retry_binding与当前active grant不一致", 409);
      }
      if (resumeCandidate !== null) {
        const recoveryFile = await readJsonFile(
          workspace,
          retryGrant.recoveryReceiptPath,
          "consumed_retry_grant.recovery_receipt",
          resolve(workspace, "publish-records")
        );
        if (relativePosix(workspace, recoveryFile.actual) !== retryGrant.recoveryReceiptPath ||
            bytesDigest(recoveryFile.bytes) !== retryGrant.recoveryReceiptSha256 ||
            recoveryFile.value?.schema_version !== "baishang-platform-publish-recovery-read-receipt.v2" ||
            recoveryFile.value?.approval_id !== retryGrant.sourceApprovalId ||
            recoveryFile.value?.package_id !== manifest.package_id ||
            recoveryFile.value?.package_digest !== manifestDigest ||
            recoveryFile.value?.decision !== "NO_VISIBLE_REMOTE_RESULT" ||
            recoveryFile.value?.evidence_digest !== retryGrant.recoveryEvidenceDigest ||
            canonicalDigest(recoveryFile.value?.evidence) !== retryGrant.recoveryEvidenceDigest) {
          throw new PlatformBridgeError(
            "ZERO_ACTION_RESUME_RECOVERY_EVIDENCE_DRIFT",
            "已消费grant的NO_VISIBLE_REMOTE_RESULT回执字节、路径或证据摘要已漂移",
            409
          );
        }
      }
    } else if (activeGrant !== null || activeManualGrant !== null) {
      throw new PlatformBridgeError(
        activeManualGrant !== null ? "MANUAL_CONTINUATION_JOB_REQUIRED" : "RETRY_JOB_REQUIRED",
        activeManualGrant !== null ? "该package存在active人工续发grant，普通v1 job不得绕过v3绑定" : "该package存在active恢复grant，普通v1 job不得绕过恢复绑定",
        409
      );
    }
    const readFileRecord = await readJsonFile(workspace, job.creator_read_receipt.path, "creator_read_receipt");
    if (bytesDigest(readFileRecord.bytes) !== job.creator_read_receipt.sha256) throw new PlatformBridgeError("DIGEST_MISMATCH", "creator read receipt摘要不匹配", 409);
    const readRecoveryBinding = await validateCreatorReadReceipt(workspace, readFileRecord.value, manifest, manifestDigest, now());
    const readAccountPolicy = creatorReadAccountPolicy(readFileRecord.value);
    if (requireRuntimeApproval && readAccountPolicy.mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED) {
      throw new PlatformBridgeError(
        "LEGACY_CREATOR_READ_ACCOUNT_POLICY_UNSUPPORTED",
        "升级前creator-read会在外部写前自动核检账号，已按当前人工显式单次核检规则停用；必须生成新的v4回执",
        409
      );
    }
    if (readAccountPolicy.mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE) {
      ledger.verifyAccountCheckIntent({
        intentId: readFileRecord.value.identity_check.intent_id,
        intentKind: "COMPOUND_PUBLISH",
        packageId: manifest.package_id,
        manifestDigest,
        sessionRootCallId: readFileRecord.value.session_root_call_id,
        authorizationTextSha256: readFileRecord.value.identity_check.authorization_text_sha256,
        claimedAt: readFileRecord.value.identity_check.claimed_at
      });
    }
    if (manualGrant !== null) {
      if (canonicalDigest(readRecoveryBinding) !== canonicalDigest(manualReadFields(manualGrant))) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_READ_BINDING_DRIFT", "creator-read v3未精确绑定job的人工续发grant与正式裁决回执", 409);
      }
      if (readFileRecord.value.session_root_call_id !== manualGrant.issuanceSessionRootCallId) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_CURRENT_TURN_ROOT_MISMATCH", "creator-read v3与内部grant不属于同一human-intent-v1", 409);
      }
    } else if ((retryGrant === null && readRecoveryBinding !== null) ||
        (retryGrant !== null && canonicalDigest(readRecoveryBinding) !== canonicalDigest(retryReadFields(retryGrant)))) {
      throw new PlatformBridgeError("RETRY_READ_BINDING_DRIFT", "creator-read回执未精确绑定job的active恢复grant", 409);
    }
    if (retryGrantUsesCanonicalAuthority(retryGrant) &&
        readFileRecord.value.session_root_call_id !== retryGrant.issuanceSessionRootCallId) {
      throw new PlatformBridgeError("RECOVERY_CURRENT_TURN_ROOT_MISMATCH", "creator-read v2与canonical内部grant不属于同一human-intent-v1", 409);
    }
    if (requireRuntimeApproval && readFileRecord.value.approval_channel !== CURRENT_SESSION_HUMAN_COMMAND_CHANNEL) throw new PlatformBridgeError("READ_CURRENT_SESSION_COMMAND_REQUIRED", "creator read receipt未绑定DSH当前会话发布指令", 409);
    const readReceiptPath = relativePosix(workspace, readFileRecord.actual);
    const readReceiptSha256 = bytesDigest(readFileRecord.bytes);
    const anyResumeCandidate = manualResumeCandidate ?? resumeCandidate;
    const readAttestation = anyResumeCandidate === null
      ? ledger.verifyCreatorReadAttestation({
          readId: readFileRecord.value.read_id,
          packageId: manifest.package_id,
          manifestDigest,
          preflightBindingDigest: readFileRecord.value.preflight_binding_digest,
          receiptPath: readReceiptPath,
          receiptSha256: readReceiptSha256,
          nowMs: now()
        })
      : (() => {
          const expected = anyResumeCandidate.readAttestation;
          if (expected.readId !== readFileRecord.value.read_id ||
              expected.receiptPath !== readReceiptPath || expected.receiptSha256 !== readReceiptSha256 ||
              expected.preflightBindingDigest !== readFileRecord.value.preflight_binding_digest) {
            throw new PlatformBridgeError(
              "ZERO_ACTION_RESUME_READ_BINDING_MISMATCH",
              "creator-read回执与已消费恢复后继账本不一致",
              409
            );
          }
          return {
            read_id: expected.readId,
            receipt_path: expected.receiptPath,
            receipt_sha256: expected.receiptSha256,
            preflight_binding_digest: expected.preflightBindingDigest
          };
        })();
    const gateApprovalFile = await readJsonFile(workspace, job.gate_approval.path, "gate_approval", approvedRoot);
    if (bytesDigest(gateApprovalFile.bytes) !== job.gate_approval.sha256) throw new PlatformBridgeError("DIGEST_MISMATCH", "gate approval摘要不匹配", 409);
    const contentExceptionAuthorization = await validateGateApprovalContentException(workspace, manifest, manifestFile.actual, gateApprovalFile.value);
    const evidenceFile = await readJsonFile(workspace, job.evidence_bindings.path, "evidence_bindings");
    if (bytesDigest(evidenceFile.bytes) !== job.evidence_bindings.sha256) throw new PlatformBridgeError("DIGEST_MISMATCH", "evidence-bindings摘要不匹配", 409);
    if (manualGrant !== null) {
      exactKeys(evidenceFile.value, new Set(["schema_version", "video_sha256", "authoritative_state", "retry_binding", "continuation_binding"]), "evidence_bindings");
      if (evidenceFile.value.schema_version !== "packaging-evidence-bindings.v3") {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_EVIDENCE_BINDING_DRIFT", "人工续发job必须使用packaging-evidence-bindings.v3", 409);
      }
      validateRetryBinding(evidenceFile.value.retry_binding, "evidence_bindings.retry_binding");
      validateContinuationBinding(evidenceFile.value.continuation_binding, "evidence_bindings.continuation_binding");
      if (canonicalDigest(evidenceFile.value.retry_binding) !== canonicalDigest(retryBindingFromManualGrant(manualGrant)) ||
          canonicalDigest(evidenceFile.value.continuation_binding) !== canonicalDigest(continuationBindingFromGrant(manualGrant))) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_EVIDENCE_BINDING_DRIFT", "evidence-bindings v3与Host人工续发grant不一致", 409);
      }
    } else if (retryGrant !== null) {
      exactKeys(evidenceFile.value, new Set(["schema_version", "video_sha256", "authoritative_state", "retry_binding"]), "evidence_bindings");
      if (evidenceFile.value.schema_version !== "packaging-evidence-bindings.v2") {
        throw new PlatformBridgeError("RETRY_EVIDENCE_BINDING_DRIFT", "恢复job必须使用packaging-evidence-bindings.v2", 409);
      }
      validateRetryBinding(evidenceFile.value.retry_binding, "evidence_bindings.retry_binding");
      if (canonicalDigest(evidenceFile.value.retry_binding) !== canonicalDigest(retryBindingFromGrant(retryGrant))) {
        throw new PlatformBridgeError("RETRY_EVIDENCE_BINDING_DRIFT", "evidence-bindings与当前active grant不一致", 409);
      }
    } else if (!isRecord(evidenceFile.value) || evidenceFile.value.schema_version !== "packaging-evidence-bindings.v1" || Object.hasOwn(evidenceFile.value, "retry_binding")) {
      throw new PlatformBridgeError("EVIDENCE_BINDINGS_DRIFT", "普通job必须使用不含恢复字段的packaging-evidence-bindings.v1", 409);
    }
    const authoritative = evidenceFile.value?.authoritative_state;
    if (!isRecord(authoritative)) throw new PlatformBridgeError("EVIDENCE_BINDINGS_DRIFT", "evidence-bindings缺少权威内容门状态", 409);
    exactKeys(authoritative, new Set(["machine_content_qc", "human_waiver", "effective_local_gate", "publish_authorized"]), "evidence_bindings.authoritative_state");
    if (evidenceFile.value.video_sha256 !== manifest.video.sha256 ||
        authoritative.machine_content_qc !== manifest.content_gate.machine_content_qc.status ||
        authoritative.human_waiver !== manifest.content_gate.human_waiver.status ||
        authoritative.effective_local_gate !== manifest.content_gate.effective_local_state ||
        authoritative.publish_authorized !== manifest.content_gate.human_waiver.publish_authorized) {
      throw new PlatformBridgeError("EVIDENCE_BINDINGS_DRIFT", "evidence-bindings未精确绑定视频与内容门状态", 409);
    }
    const jobRelative = relativePosix(workspace, jobFile.actual);
    const { record: approvalRecord, auth: authorization, authorizationText } = validateApproval(approval, job, jobRelative, manifest, manifestDigest, governanceSha, now());
    if (job.schema_version === "baishang-platform-publish-job.v2") {
      if (retryGrantUsesLegacyAuthority(retryGrant)) {
        throw new PlatformBridgeError("RECOVERY_LEGACY_GRANT_READ_ONLY", "旧phrase签发的legacy grant仅兼容读取，不得构建或提交新successor", 409);
      }
      if (retryGrantUsesCanonicalAuthority(retryGrant)) {
        const scope = requireRecoverySingleCommandScope(manifest, manifestDigest, retryGrant.sourceApprovalId);
        if (approvalRecord.approval_id !== scope.uncertainSuccessorApprovalId) {
          throw new PlatformBridgeError("RECOVERY_SUCCESSOR_SCOPE_MISMATCH", "v2 successor approval未精确等于九字段scope绑定ID", 409);
        }
      }
    }
    if (manualGrant !== null) {
      const manualGrantIssuedMs = Date.parse(manualGrant.issuedAt);
      const creatorReadObservedMs = Date.parse(readFileRecord.value.observed_at);
      if (!Number.isFinite(manualGrantIssuedMs) || !Number.isFinite(creatorReadObservedMs) ||
          creatorReadObservedMs <= manualGrantIssuedMs) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_CAUSAL_ORDER_INVALID",
          "人工续发必须满足grant签发 < creator-read v3观察；发布权威由同一当前open turn直接人工命令在commit时证明",
          409
        );
      }
    }
    if (resumeCandidate !== null && (
      resumeCandidate.approvalId !== approvalRecord.approval_id ||
      resumeCandidate.approvalRecordDigest !== approval.approval_record_digest ||
      resumeCandidate.approvalEnvelopeDigest !== bytesDigest(approvalFile.bytes) ||
      resumeCandidate.authorizationId !== authorization.authorization_id ||
      resumeCandidate.nonce !== authorization.nonce ||
      resumeCandidate.jobId !== job.job_id || resumeCandidate.jobDigest !== canonicalDigest(job) ||
      resumeCandidate.packageId !== manifest.package_id || resumeCandidate.packageDigest !== manifestDigest ||
      resumeCandidate.outputDir !== job.output_dir
    )) {
      throw new PlatformBridgeError(
        "ZERO_ACTION_RESUME_INPUT_BINDING_MISMATCH",
        "job/approval/manifest与已消费恢复后继账本run不一致",
        409
      );
    }
    if (manualResumeCandidate !== null && (
      manualResumeCandidate.approvalId !== approvalRecord.approval_id ||
      manualResumeCandidate.approvalRecordDigest !== approval.approval_record_digest ||
      manualResumeCandidate.approvalEnvelopeDigest !== bytesDigest(approvalFile.bytes) ||
      manualResumeCandidate.authorizationId !== authorization.authorization_id ||
      manualResumeCandidate.nonce !== authorization.nonce ||
      manualResumeCandidate.jobId !== job.job_id || manualResumeCandidate.jobDigest !== canonicalDigest(job) ||
      manualResumeCandidate.packageId !== manifest.package_id || manualResumeCandidate.packageDigest !== manifestDigest ||
      manualResumeCandidate.outputDir !== job.output_dir
    )) {
      throw new PlatformBridgeError("MANUAL_ZERO_ACTION_RESUME_INPUT_BINDING_MISMATCH", "job/approval/manifest与已消费manual successor账本run不一致", 409);
    }
    const gateResult = await runAuthoritativeGate({ stage: "publish", manifestPath: manifestFile.actual, approvalPath: gateApprovalFile.actual, governancePath });
    if (!isRecord(gateResult) || gateResult.manifest_digest !== manifestDigest) throw new PlatformBridgeError("AUTHORITATIVE_GATE_DIGEST_DRIFT", "权威gate回包未绑定Host已验证的manifest digest", 409);
    // The authoritative gate necessarily re-opens path-based inputs.  Re-pin
    // every approved input afterwards and re-hash all manifest/read-evidence
    // assets before authorization can be consumed.  A concurrent rewrite is
    // therefore a fail-closed new-approval event, never an external action.
    const [jobAfter, approvalAfter, manifestAfter, readAfter, gateApprovalAfter, evidenceAfter] = await Promise.all([
      assertJsonSnapshot(workspace, jobFile, "job"),
      assertJsonSnapshot(workspace, approvalFile, "approval", approvedRoot),
      assertJsonSnapshot(workspace, manifestFile, "manifest"),
      assertJsonSnapshot(workspace, readFileRecord, "creator_read_receipt"),
      assertJsonSnapshot(workspace, gateApprovalFile, "gate_approval", approvedRoot),
      assertJsonSnapshot(workspace, evidenceFile, "evidence_bindings")
    ]);
    await Promise.all([
      assertFileSnapshot(governancePath, governanceSha, "governance"),
      assertFileSnapshot(policyPath, policySha, "platform-policy")
    ]);
    if (manualResumeReconciliationFile !== null) {
      await assertJsonSnapshot(
        workspace,
        manualResumeReconciliationFile,
        "consumed manual continuation reconciliation receipt",
        resolve(workspace, "publish-records")
      );
    }
    validateJob(jobAfter.value);
    const manifestDigestAfter = await validateManifest(workspace, manifestAfter.value, manifestAfter.actual);
    if (manifestDigestAfter !== manifestDigest) throw new PlatformBridgeError("PREFLIGHT_INPUT_DRIFT", "manifest在权威gate执行期间发生变化", 409);
    if (jobAfter.value.schema_version === "baishang-platform-publish-job.v1") {
      // The index is append-only but another actor can retire/select a target
      // while the authoritative gate is running. Re-resolve after every
      // approved snapshot and before even inspecting the output destination.
      const postGateTarget = await requireFreshPublishTarget({
        manifestPathInput: jobAfter.value.manifest_path,
        manifestFile: manifestAfter,
        manifest: manifestAfter.value,
        manifestDigest: manifestDigestAfter
      }, "publish v1 post-gate");
      freshTarget = assertSameFreshTarget(freshTarget, postGateTarget, "publish v1 gate");
    }
    await validateGateApprovalContentException(workspace, manifestAfter.value, manifestAfter.actual, gateApprovalAfter.value);
    await validateCreatorReadReceipt(workspace, readAfter.value, manifestAfter.value, manifestDigestAfter, now());
    validateApproval(approvalAfter.value, jobAfter.value, jobRelative, manifestAfter.value, manifestDigestAfter, governanceSha, now());
    if (retryGrant !== null && resumeCandidate === null) await assertActiveRetryGrant(manifestAfter.value, manifestDigestAfter, retryGrant);
    if (manualGrant !== null && manualResumeCandidate === null) await assertActiveManualContinuationGrant(manifestAfter.value, manifestDigestAfter, manualGrant);
    // Keep references alive and explicitly prove the gate/evidence bytes were
    // part of the post-gate snapshot even though their values were validated
    // against the identical pre-gate bytes above.
    void gateApprovalAfter.value;
    void evidenceAfter.value;
    const outputDir = await safeOutputDir(workspace, job.output_dir, {
      empty: requireEmptyOutput && manualResumeCandidate === null
    });
    const context = {
      workspace, job, jobPath: jobRelative, jobDigest: canonicalDigest(job), manifest, manifestDigest,
      manifestPath: manifestFile.actual, approval, approvalRecord, authorization,
      approvalPath: relativePosix(workspace, approvalFile.actual),
      approvalEnvelopeDigest: bytesDigest(approvalFile.bytes), outputDir, governanceSha, policySha,
      contentExceptionAuthorization, authorizationText,
      retryGrant, manualGrant, resumeCandidate, manualResumeCandidate, freshTarget, readAccountPolicy,
      readAttestation: {
        readId: readAttestation.read_id,
        receiptPath: readAttestation.receipt_path,
        receiptSha256: readAttestation.receipt_sha256,
        preflightBindingDigest: readAttestation.preflight_binding_digest,
        sessionRootCallId: readFileRecord.value.session_root_call_id
      }
    };
    context.resumeOutputClaim = null;
    if (manualResumeCandidate !== null) {
      const entries = await readdir(outputDir);
      if (entries.length > 1 || (entries.length === 1 && entries[0] !== PUBLISH_CLAIM_NAME)) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_OUTPUT_DIR_DRIFT",
          "manual zero-action resume只允许空outputDir或仅含同一successor的不可变v3 output claim",
          409
        );
      }
      if (entries.length === 1) {
        const claimFile = await readJsonFile(
          workspace,
          relativePosix(workspace, resolve(outputDir, PUBLISH_CLAIM_NAME)),
          "manual zero-action resume output claim",
          outputDir
        );
        validateExistingManualOutputClaim(claimFile.value, context, null, now());
        context.resumeOutputClaim = claimFile;
      }
    }
    return context;
  }

  async function accountIdentityRead() {
    return retiredLegacyPublishPath("accountIdentityRead");
  }

  async function prepareCreatorRead(input) {
    exactInput(input, ["manifestPath", "outputDir"], "creator read request");
    const manifestFile = await readJsonFile(workspace, input.manifestPath, "manifest");
    const manifest = manifestFile.value;
    const manifestDigest = await validateManifest(workspace, manifest, manifestFile.actual);
    const [retryGrant, manualGrant] = await Promise.all([
      activeRetryGrant(manifest, manifestDigest, now()),
      activeManualContinuationGrant(manifest, manifestDigest, now())
    ]);
    if (retryGrant !== null && manualGrant !== null) {
      throw new PlatformBridgeError("RECOVERY_GRANT_CONFLICT", "同一package不得同时存在depth-1恢复grant与人工裁决续发grant", 409);
    }
    if (requireRuntimeApproval && (retryGrant !== null || manualGrant !== null)) {
      throw new PlatformBridgeError(
        "LEGACY_CREATOR_READ_ACCOUNT_POLICY_UNSUPPORTED",
        "历史v2/v3 creator-read会自动核检账号，已按当前人工显式单次核检规则停用；不得访问平台或生成新恢复发布谱系",
        409
      );
    }
    let freshTarget = retryGrant === null && manualGrant === null
      ? await requireFreshPublishTarget({
        manifestPathInput: input.manifestPath,
        manifestFile,
        manifest,
        manifestDigest
      }, "creator-read v1")
      : null;
    const governanceSha = bytesDigest(await readFile(governancePath));
    const policySha = bytesDigest(await readFile(policyPath));
    const gateResult = await runAuthoritativeGate({ stage: "package", manifestPath: manifestFile.actual, governancePath });
    if (!isRecord(gateResult) || gateResult.manifest_digest !== manifestDigest) throw new PlatformBridgeError("AUTHORITATIVE_GATE_DIGEST_DRIFT", "权威gate回包未绑定Host已验证的manifest digest", 409);
    const manifestAfter = await assertJsonSnapshot(workspace, manifestFile, "manifest");
    await Promise.all([
      assertFileSnapshot(governancePath, governanceSha, "governance"),
      assertFileSnapshot(policyPath, policySha, "platform-policy")
    ]);
    if (await validateManifest(workspace, manifestAfter.value, manifestAfter.actual) !== manifestDigest) {
      throw new PlatformBridgeError("PREFLIGHT_INPUT_DRIFT", "manifest在权威gate执行期间发生变化", 409);
    }
    if (freshTarget !== null) {
      const postGateTarget = await requireFreshPublishTarget({
        manifestPathInput: input.manifestPath,
        manifestFile: manifestAfter,
        manifest: manifestAfter.value,
        manifestDigest
      }, "creator-read v1 post-gate");
      freshTarget = assertSameFreshTarget(freshTarget, postGateTarget, "creator-read v1 gate");
    }
    const outputDir = await safeOutputDir(workspace, input.outputDir);
    const bindingDigest = creatorReadBindingDigest(
      workspace, manifestFile, manifest, manifestDigest, outputDir, retryGrant, manualGrant
    );
    return {
      manifest, manifestDigest, manifestPath: manifestFile.actual, outputDir, retryGrant, manualGrant, freshTarget,
      preflight: {
        decision: adapter === null ? "CAPABILITY_UNAVAILABLE" : "READY_FOR_CREATOR_READ",
        package_id: manifest.package_id,
        package_digest: manifestDigest,
        execution_binding_digest: bindingDigest,
        targets: Object.fromEntries(PLATFORMS.map((platform) => [platform, {
          account: manifest.platforms[platform].account,
          origin: PLATFORM_ORIGINS[platform],
          work_match: manifest.platforms[platform].work_match
        }])),
        ...(manualGrant !== null ? {
          retry_binding: retryBindingFromManualGrant(manualGrant),
          continuation_binding: continuationBindingFromGrant(manualGrant)
        } : retryGrant === null ? {} : { retry_binding: retryBindingFromGrant(retryGrant) }),
        performs_uploads: false,
        performs_submits: false
      }
    };
  }

  async function creatorRead() {
    return retiredLegacyPublishPath("creatorRead");
  }

  function assertCreatorLoginCheckpointSession() {
    return retiredLegacyPublishPath("登录checkpoint恢复");
  }


  async function resumeCreatorLoginCheckpoint() {
    return retiredLegacyPublishPath("resumeCreatorLoginCheckpoint");
  }

  function loginCheckpointPublishAuthority() {
    return retiredLegacyPublishPath("loginCheckpointPublishAuthority");
  }

  function consumeLoginCheckpointCommitHandle(handleId, context, runtimeApproval) {
    const checkpointId = creatorLoginCheckpointCommitHandles.get(handleId);
    const checkpoint = typeof checkpointId === "string" ? creatorLoginCheckpoints.get(checkpointId) : null;
    const invalidate = (code, message) => {
      if (checkpoint) {
        checkpoint.state = "COMMIT_HANDLE_INVALIDATED";
        if (checkpoint.commitHandle?.id) creatorLoginCheckpointCommitHandles.delete(checkpoint.commitHandle.id);
      }
      throw new PlatformBridgeError(code, message, 409);
    };
    if (!checkpoint || checkpoint.state !== "COMMIT_HANDLE_ISSUED" || checkpoint.commitHandle?.id !== handleId) {
      throw new PlatformBridgeError("LOGIN_CHECKPOINT_COMMIT_HANDLE_NOT_AVAILABLE", "登录checkpoint commit handle不存在、已消费或不属于当前Host进程", 409);
    }
    if (now() >= checkpoint.expiresAtMs) {
      invalidate("LOGIN_CHECKPOINT_COMMIT_HANDLE_EXPIRED", "登录checkpoint在Host账本消费前已过期");
    }
    if (externalOperationFenceDigest() !== checkpoint.externalOperationFenceDigest) {
      invalidate("LOGIN_CHECKPOINT_COMMIT_HANDLE_FENCE_CHANGED", "登录checkpoint lookup后出现外部operation，禁止消费发布批准");
    }
    if (!checkpoint.acknowledgement ||
        checkpoint.commitHandle.acknowledgementDigest !== canonicalDigest(checkpoint.acknowledgement) ||
        checkpoint.commitHandle.authorityDigest !== canonicalDigest(checkpoint.authority)) {
      invalidate("LOGIN_CHECKPOINT_COMMIT_HANDLE_ACK_DRIFT", "登录checkpoint ack或原始发布intent绑定已漂移");
    }
    const runtimeAuthority = {
      authorizationText: runtimeApproval.authorizationText,
      authorizationTextDigest: runtimeApproval.authorizationTextDigest,
      humanMessageId: runtimeApproval.humanMessageId,
      turn: runtimeApproval.turn,
      capturedAt: runtimeApproval.capturedAt,
      intentRootCallId: runtimeApproval.rootCallId
    };
    const ordinaryFreshV1 = checkpoint.publishFlow === "ORDINARY_FRESH_V1";
    const manualV3 = checkpoint.publishFlow === "MANUAL_CONTINUATION_V3";
    const flowMatches = ordinaryFreshV1
      ? context.job.schema_version === "baishang-platform-publish-job.v1" &&
        context.retryGrant === null && context.manualGrant === null &&
        checkpoint.manualContinuationGrantId === null &&
        canonicalDigest(context.freshTarget) === checkpoint.freshTargetDigest
      : manualV3 && context.job.schema_version === "baishang-platform-publish-job.v3" &&
        context.manualGrant?.grantId === checkpoint.manualContinuationGrantId &&
        checkpoint.freshTargetDigest === null;
    if (!flowMatches ||
        checkpoint.packageId !== context.manifest.package_id ||
        checkpoint.packageDigest !== context.manifestDigest ||
        checkpoint.manifestPath !== relativePosix(workspace, context.manifestPath) ||
        checkpoint.readId !== context.readAttestation.readId ||
        checkpoint.readReceiptPath !== context.readAttestation.receiptPath ||
        checkpoint.readReceiptSha256 !== context.readAttestation.receiptSha256 ||
        checkpoint.commitHandle.preflightBindingDigest !== publishBindingDigest(context) ||
        checkpoint.commitHandle.authorityDigest !== canonicalDigest(runtimeAuthority)) {
      invalidate("LOGIN_CHECKPOINT_COMMIT_HANDLE_BINDING_MISMATCH", "登录checkpoint在Host账本消费前的flow/read/target/intent绑定不一致");
    }
    const validatedAtMs = now();
    if (validatedAtMs >= checkpoint.expiresAtMs) {
      invalidate("LOGIN_CHECKPOINT_COMMIT_HANDLE_EXPIRED", "登录checkpoint在Host账本消费前已过期");
    }
    if (externalOperationFenceDigest() !== checkpoint.externalOperationFenceDigest) {
      invalidate("LOGIN_CHECKPOINT_COMMIT_HANDLE_FENCE_CHANGED", "登录checkpoint lookup后出现外部operation，禁止消费发布批准");
    }
    checkpoint.state = "CONSUMED";
    checkpoint.consumedCommitHandleDigest = bytesDigest(Buffer.from(handleId, "utf8"));
    creatorLoginCheckpointCommitHandles.delete(handleId);
    checkpoint.commitHandle = null;
    return {
      checkpoint,
      validatedAtMs,
      checkpointExpiresAtMs: checkpoint.expiresAtMs,
      expectedExternalOperationFenceDigest: checkpoint.externalOperationFenceDigest
    };
  }

  async function recoveryRead(input, runtimeContext = null) {
    if (requireRuntimeApproval) {
      throw new PlatformBridgeError(
        "LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED",
        "旧recovery会读取manifest账号并可能建立自动核检谱系，已按当前显式单次账号核检规则停用",
        409
      );
    }
    exactInput(input, ["approvalId", "jobPath", "outputDir"], "recovery read request");
    const hasCanonicalRuntime = isRecord(runtimeContext) && Object.hasOwn(runtimeContext, "authorizationText");
    const canonicalRuntime = hasCanonicalRuntime || requireRuntimeApproval
      ? bindCurrentTurnCanonicalAuthority(
          runtimeContext,
          "RECOVERY_CURRENT_TURN_COMMAND_REQUIRED",
          "depth-1恢复只读"
        )
      : null;
    const approvalId = safeRef(input.approvalId, "approvalId");
    assertWorkspaceJobPathPolicy(workspace, input.jobPath);
    ensureRecoveryReadAdapter(adapter);
    const run = ledger.getRun(approvalId);
    const actions = ledger.getActions(approvalId);
    const operations = ledger.getOperations(approvalId);
    if (run?.source_approval_id !== undefined && run.source_approval_id !== null) {
      throw new PlatformBridgeError("RETRY_DEPTH_EXCEEDED", "恢复后继run再次不确定时不可执行第二层恢复核验或签发grant", 409);
    }
    assertUncertainUploadRecoveryShape(run, actions, operations);
    assertRecoveryAccountLineageSupported(approvalId);

    const jobFile = await readJsonFile(workspace, input.jobPath, "recovery jobPath");
    const job = jobFile.value;
    validateJob(job);
    const jobDigest = canonicalDigest(job);
    if (jobDigest !== run.job_digest || job.job_id !== run.job_id || job.package_id !== run.package_id || job.output_dir !== run.output_dir) {
      throw new PlatformBridgeError("RECOVERY_JOB_DRIFT", "recovery job未精确绑定旧Host run", 409);
    }
    const manifestFile = await readJsonFile(workspace, job.manifest_path, "recovery manifest");
    const manifest = manifestFile.value;
    const manifestDigest = await validateManifest(workspace, manifest, manifestFile.actual);
    if (manifest.package_id !== run.package_id || manifestDigest !== run.package_digest || job.manifest_digest !== manifestDigest) {
      throw new PlatformBridgeError("RECOVERY_PACKAGE_DRIFT", "recovery manifest未精确绑定旧Host run", 409);
    }
    if (canonicalRuntime !== null) {
      requireRecoverySingleCommandScope(manifest, manifestDigest, approvalId);
      if (Date.parse(canonicalRuntime.capturedAt) >= now()) {
        throw new PlatformBridgeError("RECOVERY_CAUSAL_ORDER_INVALID", "人工发布event必须严格早于fresh recovery read机器观察", 409);
      }
    }
    const governanceSha = bytesDigest(await readFile(governancePath));
    const policySha = bytesDigest(await readFile(policyPath));
    if (job.governance_sha256 !== governanceSha || job.platform_policy_sha256 !== policySha) {
      throw new PlatformBridgeError("RECOVERY_POLICY_DRIFT", "旧job绑定的governance或platform-policy已漂移", 409);
    }
    parseGovernancePublishing(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(governancePath)));
    const gateResult = await runAuthoritativeGate({ stage: "package", manifestPath: manifestFile.actual, governancePath });
    if (!isRecord(gateResult) || gateResult.manifest_digest !== manifestDigest) {
      throw new PlatformBridgeError("AUTHORITATIVE_GATE_DIGEST_DRIFT", "恢复核验的权威gate未绑定旧package", 409);
    }
    await Promise.all([
      assertJsonSnapshot(workspace, jobFile, "recovery job"),
      assertJsonSnapshot(workspace, manifestFile, "recovery manifest"),
      assertFileSnapshot(governancePath, governanceSha, "governance"),
      assertFileSnapshot(policyPath, policySha, "platform-policy")
    ]);
    const outputDir = await safeOutputDir(workspace, input.outputDir);
    if (outputDir === resolve(workspace, run.output_dir)) {
      throw new PlatformBridgeError("RECOVERY_OUTPUT_REUSE", "恢复只读证据必须使用全新outputDir，禁止改写旧发布回执", 409);
    }

    const readId = `recovery-read-${randomUUID()}`;
    const owner = `recovery-read:${approvalId}:${readId}`;
    const acquiredMs = now();
    const lease = ledger.acquireReadLease(owner, acquiredMs, leaseMs, new Date(acquiredMs).toISOString());
    try {
      const plan = manifest.platforms.douyin;
      const raw = await withLeaseHeartbeat(
        () => adapter.inspectUncertainUpload({
          platform: "douyin",
          origin: PLATFORM_ORIGINS.douyin,
          account: plan.account,
          candidate: { assetSha256: manifest.video.sha256, workMatch: plan.work_match }
        }),
        () => {
          const heartbeatMs = now();
          ledger.heartbeatLease(owner, lease, heartbeatMs, leaseMs, new Date(heartbeatMs).toISOString());
        },
        Math.max(1_000, Math.floor(leaseMs / 3))
      );
      const inspection = validateUncertainUploadInspection(raw, plan.account);
      await Promise.all([
        assertJsonSnapshot(workspace, jobFile, "recovery job"),
        assertJsonSnapshot(workspace, manifestFile, "recovery manifest"),
        assertFileSnapshot(governancePath, governanceSha, "governance"),
        assertFileSnapshot(policyPath, policySha, "platform-policy")
      ]);
      const observedAt = new Date(now()).toISOString();
      const receipt = {
        schema_version: "baishang-platform-publish-recovery-read-receipt.v2",
        read_id: readId,
        approval_id: approvalId,
        prior_run_state: run.state,
        prior_operation_state: operations[0].state,
        job_id: run.job_id,
        job_digest: run.job_digest,
        package_id: run.package_id,
        package_digest: run.package_digest,
        platform: "douyin",
        account: plan.account,
        decision: inspection.decision,
        evidence: inspection.evidence,
        evidence_digest: canonicalDigest(inspection.evidence),
        observed_at: observedAt,
        session_call_id: typeof runtimeContext?.callId === "string" ? runtimeContext.callId : `offline-test:recovery-read:${approvalId}`,
        session_root_call_id: typeof runtimeContext?.rootCallId === "string" ? runtimeContext.rootCallId : `offline-test:recovery-read:${approvalId}`,
        adapter_calls: { inspect_uncertain_upload: 1, read_creator: 0, upload: 0, submit: 0 },
        retry_grant_issued: false,
        claim_bypass_enabled: false,
        automatic_retry_performed: false,
        external_write_performed: false,
        final_publication_verified: false,
        next_action: inspection.decision === "NO_VISIBLE_REMOTE_RESULT"
          ? "CONTINUE_CURRENT_TURN_CANONICAL_PUBLISH_FLOW"
          : inspection.decision === "REMOTE_EFFECT_PRESENT"
            ? "MANUAL_REMOTE_EFFECT_RECONCILIATION_REQUIRED"
            : "MANUAL_OUTCOME_RECONCILIATION_REQUIRED"
      };
      const persisted = await noClobberJson(outputDir, RECOVERY_READ_RECEIPT_NAME, receipt);
      if (inspection.decision === "NO_VISIBLE_REMOTE_RESULT") {
        const attestationMs = now();
        ledger.heartbeatLease(owner, lease, attestationMs, leaseMs, new Date(attestationMs).toISOString());
        ledger.attestRecoveryRead({
          readId,
          sourceApprovalId: approvalId,
          packageId: manifest.package_id,
          packageDigest: manifestDigest,
          recoveryDecision: inspection.decision,
          recoveryReceiptPath: relativePosix(workspace, persisted.path),
          recoveryReceiptSha256: persisted.sha256,
          recoveryEvidenceDigest: receipt.evidence_digest,
          sessionCallId: receipt.session_call_id,
          sessionRootCallId: receipt.session_root_call_id,
          observedAt,
          expiresAt: Date.parse(observedAt) + MAX_READ_EVIDENCE_AGE_MS,
          owner,
          lease,
          nowMs: attestationMs,
          at: new Date(attestationMs).toISOString()
        });
      }
      return {
        ...receipt,
        ...(canonicalRuntime === null ? {} : { human_authorized_at: canonicalRuntime.capturedAt }),
        receipt_persisted: true,
        receipt_path: relativePosix(workspace, persisted.path),
        receipt_sha256: persisted.sha256
      };
    } finally {
      ledger.releaseLease(owner, lease);
    }
  }

  async function authorizeRecovery() {
    return retiredLegacyPublishPath("authorizeRecovery");
  }

  async function manualReconciliationRead(input, runtimeContext = null) {
    if (requireRuntimeApproval) {
      throw new PlatformBridgeError(
        "LEGACY_RECOVERY_ACCOUNT_POLICY_UNSUPPORTED",
        "旧manual continuation会读取manifest账号并建立legacy核检谱系，已按当前规则停用",
        409
      );
    }
    if (manualContinuationScope === null) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_DISABLED", "本Host未配置任务级人工裁决续发scope，禁止读取或建立新续发链", 409);
    }
    const manualAuthority = bindCurrentTurnCanonicalAuthority(
      runtimeContext,
      "MANUAL_RECONCILIATION_CURRENT_TURN_COMMAND_REQUIRED",
      "人工对账只读"
    );
    if (Date.parse(manualAuthority.capturedAt) >= now()) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CAUSAL_ORDER_INVALID",
        "原始人工发布event必须严格早于正式人工对账机器观察",
        409
      );
    }
    exactInput(input, ["approvalId", "jobPath", "outputDir"], "manual reconciliation read request");
    const approvalId = safeRef(input.approvalId, "approvalId");
    if (approvalId !== manualContinuationScope.uncertainSuccessorApprovalId) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_MISMATCH", "人工对账只允许scope绑定的depth-1不确定successor", 409);
    }
    assertWorkspaceJobPathPolicy(workspace, input.jobPath);
    const run = ledger.getRun(approvalId);
    const actions = ledger.getActions(approvalId);
    const operations = ledger.getOperations(approvalId);
    if (!run?.source_approval_id) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_SOURCE_INELIGIBLE", "人工裁决续发只允许depth-1恢复后继，不允许primary run", 409);
    }
    assertUncertainUploadRecoveryShape(run, actions, operations);

    const jobFile = await readJsonFile(workspace, input.jobPath, "manual reconciliation jobPath");
    const job = jobFile.value;
    validateJob(job);
    if (job.schema_version !== "baishang-platform-publish-job.v2") {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_SOURCE_INELIGIBLE", "人工裁决必须绑定depth-1 baishang-platform-publish-job.v2", 409);
    }
    const jobDigest = canonicalDigest(job);
    if (jobDigest !== run.job_digest || job.job_id !== run.job_id || job.package_id !== run.package_id || job.output_dir !== run.output_dir) {
      throw new PlatformBridgeError("MANUAL_RECONCILIATION_JOB_DRIFT", "人工对账job未精确绑定depth-1 Host run", 409);
    }
    const manifestFile = await readJsonFile(workspace, job.manifest_path, "manual reconciliation manifest");
    const manifest = manifestFile.value;
    const manifestDigest = await validateManifest(workspace, manifest, manifestFile.actual);
    if (manifest.package_id !== run.package_id || manifestDigest !== run.package_digest || job.manifest_digest !== manifestDigest) {
      throw new PlatformBridgeError("MANUAL_RECONCILIATION_PACKAGE_DRIFT", "人工对账manifest未精确绑定depth-1 Host run", 409);
    }
    requireManualScope(manifest, manifestDigest, approvalId, run.source_approval_id);
    ledger.assertManualReconciliationAvailable({
      retrySuccessorApprovalId: approvalId,
      sourceApprovalId: run.source_approval_id,
      packageId: manifest.package_id,
      packageDigest: manifestDigest,
      douyinAccount: manifest.platforms.douyin.account,
      nowMs: now()
    });
    const governanceBytes = await readFile(governancePath);
    const governanceSha = bytesDigest(governanceBytes);
    const policyBytes = await readFile(policyPath);
    const policySha = bytesDigest(policyBytes);
    if (job.governance_sha256 !== governanceSha || job.platform_policy_sha256 !== policySha) {
      throw new PlatformBridgeError("MANUAL_RECONCILIATION_POLICY_DRIFT", "人工对账时depth-1 job绑定的治理或平台策略已漂移", 409);
    }
    parseGovernancePublishing(new TextDecoder("utf-8", { fatal: true }).decode(governanceBytes));
    const gateResult = await runAuthoritativeGate({ stage: "package", manifestPath: manifestFile.actual, governancePath });
    if (!isRecord(gateResult) || gateResult.manifest_digest !== manifestDigest) {
      throw new PlatformBridgeError("AUTHORITATIVE_GATE_DIGEST_DRIFT", "人工对账的权威gate未绑定scope内R6 package", 409);
    }
    await Promise.all([
      assertJsonSnapshot(workspace, jobFile, "manual reconciliation job"),
      assertJsonSnapshot(workspace, manifestFile, "manual reconciliation manifest"),
      assertFileSnapshot(governancePath, governanceSha, "governance"),
      assertFileSnapshot(policyPath, policySha, "platform-policy")
    ]);
    ensureRecoveryReadAdapter(adapter);
    const outputDir = await safeOutputDir(workspace, input.outputDir);
    if (outputDir === resolve(workspace, run.output_dir)) {
      throw new PlatformBridgeError("MANUAL_RECONCILIATION_OUTPUT_REUSE", "人工对账必须使用全新outputDir，禁止改写任何旧不确定回执", 409);
    }
    const readId = `manual-reconciliation-read-${randomUUID()}`;
    const owner = `manual-reconciliation-read:${approvalId}:${readId}`;
    const acquiredMs = now();
    const manualReadLeaseMs = Math.max(leaseMs, 120_000);
    const lease = ledger.acquireReadLease(owner, acquiredMs, manualReadLeaseMs, new Date(acquiredMs).toISOString());
    try {
      const plan = manifest.platforms.douyin;
      const raw = await withLeaseHeartbeat(
        () => adapter.inspectUncertainUpload({
          platform: "douyin",
          origin: PLATFORM_ORIGINS.douyin,
          account: plan.account,
          candidate: { assetSha256: manifest.video.sha256, workMatch: plan.work_match }
        }),
        () => {
          const heartbeatMs = now();
          ledger.heartbeatLease(owner, lease, heartbeatMs, manualReadLeaseMs, new Date(heartbeatMs).toISOString());
        },
        Math.max(1_000, Math.floor(manualReadLeaseMs / 3))
      );
      const inspection = validateUncertainUploadInspection(raw, plan.account);
      if (inspection.decision !== "NO_VISIBLE_REMOTE_RESULT") {
        throw new PlatformBridgeError(
          inspection.decision === "REMOTE_EFFECT_PRESENT" ? "MANUAL_RECONCILIATION_REMOTE_EFFECT_PRESENT" : "MANUAL_RECONCILIATION_UNRESOLVED",
          "正式人工对账未得到严格的观察时无可见远端结果，禁止签发续发许可",
          409
        );
      }
      await Promise.all([
        assertJsonSnapshot(workspace, jobFile, "manual reconciliation job"),
        assertJsonSnapshot(workspace, manifestFile, "manual reconciliation manifest"),
        assertFileSnapshot(governancePath, governanceSha, "governance"),
        assertFileSnapshot(policyPath, policySha, "platform-policy")
      ]);
      requireManualScope(manifest, manifestDigest, approvalId, run.source_approval_id);
      const observedAt = new Date(now()).toISOString();
      const receipt = {
        schema_version: "baishang-platform-publish-manual-reconciliation-read-receipt.v1",
        read_id: readId,
        uncertain_successor_approval_id: approvalId,
        original_approval_id: run.source_approval_id,
        prior_run_state: run.state,
        prior_operation_state: operations[0].state,
        job_id: run.job_id,
        job_digest: run.job_digest,
        package_id: run.package_id,
        package_digest: run.package_digest,
        platform: "douyin",
        account: plan.account,
        decision: "NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME",
        evidence: inspection.evidence,
        evidence_digest: canonicalDigest(inspection.evidence),
        observed_at: observedAt,
        session_call_id: typeof runtimeContext?.callId === "string" ? runtimeContext.callId : `offline-test:manual-reconciliation:${approvalId}`,
        session_root_call_id: typeof runtimeContext?.rootCallId === "string" ? runtimeContext.rootCallId : `offline-test:manual-reconciliation:${approvalId}`,
        adapter_calls: { inspect_uncertain_upload: 1, read_creator: 0, upload: 0, submit: 0 },
        does_not_prove_never_applied: true,
        does_not_clear_upload_uncertain: true,
        authorizes_retry: false,
        authorizes_publish: false,
        external_write_performed: false,
        final_publication_verified: false,
        next_action: "CONTINUE_CURRENT_TURN_CANONICAL_PUBLISH_FLOW"
      };
      const persisted = await noClobberJson(outputDir, MANUAL_RECONCILIATION_READ_RECEIPT_NAME, receipt);
      const attestationMs = now();
      ledger.heartbeatLease(owner, lease, attestationMs, manualReadLeaseMs, new Date(attestationMs).toISOString());
      ledger.attestManualReconciliation({
        readId,
        retrySuccessorApprovalId: approvalId,
        sourceApprovalId: run.source_approval_id,
        packageId: manifest.package_id,
        packageDigest: manifestDigest,
        douyinAccount: plan.account,
        decision: receipt.decision,
        reconciliationReceiptPath: relativePosix(workspace, persisted.path),
        reconciliationReceiptSha256: persisted.sha256,
        reconciliationEvidenceDigest: receipt.evidence_digest,
        sessionCallId: receipt.session_call_id,
        sessionRootCallId: receipt.session_root_call_id,
        observedAt,
        expiresAt: Date.parse(observedAt) + MAX_READ_EVIDENCE_AGE_MS,
        owner,
        lease,
        nowMs: attestationMs,
        at: new Date(attestationMs).toISOString()
      });
      return {
        ...receipt,
        receipt_persisted: true,
        receipt_path: relativePosix(workspace, persisted.path),
        receipt_sha256: persisted.sha256
      };
    } finally {
      ledger.releaseLease(owner, lease);
    }
  }

  async function authorizeManualContinuation() {
    return retiredLegacyPublishPath("authorizeManualContinuation");
  }

  async function prepare(input) {
    const context = await loadPublishContext(exactInput(input, ["jobPath", "approvalPath"], "prepare request"));
    const bindingDigest = publishBindingDigest(context);
    const checkpointReadBinding = context.job.schema_version === "baishang-platform-publish-job.v1" || context.manualGrant !== null
      ? {
          creator_read_id: context.readAttestation.readId,
          creator_read_receipt_path: context.readAttestation.receiptPath,
          creator_read_receipt_sha256: context.readAttestation.receiptSha256,
          ...(context.job.schema_version === "baishang-platform-publish-job.v1"
            ? { fresh_publish_target_digest: canonicalDigest(context.freshTarget) }
            : {})
        }
      : {};
    const approvalRequest = {
      authorization_basis: "CURRENT_SESSION_HUMAN_INSTRUCTION",
      human_instruction: context.authorizationText,
      human_instruction_sha256: bytesDigest(Buffer.from(context.authorizationText, "utf8")),
      approval_id: context.approvalRecord.approval_id,
      approval_record_digest: context.approval.approval_record_digest,
      job_id: context.job.job_id,
      job_digest: context.jobDigest,
      package_id: context.manifest.package_id,
      package_digest: context.manifestDigest,
      account_policy: {
        identity_check_mode: context.readAccountPolicy.mode,
        target_account_mode: context.readAccountPolicy.targetAccountMode,
        warning: context.readAccountPolicy.targetAccountMode === "CURRENT_AUTHENTICATED_SESSION"
          ? "账号身份匹配按规则默认跳过；将发布到提交时的当前已登录会话，不声称等于manifest预期账号"
          : "账号身份已由当前人工显式单次核检并精确匹配manifest预期账号"
      },
      targets: Object.fromEntries(PLATFORMS.map((platform) => [platform, {
        account: context.manifest.platforms[platform].account,
        expected_account: context.manifest.platforms[platform].account,
        account_claim_key: context.readAccountPolicy.claimAccounts[platform],
        schedule: context.manifest.platforms[platform].schedule,
        publish_intent: context.manifest.platforms[platform].publish_intent,
        aigc_disclosure: context.manifest.platforms[platform].aigc_disclosure
      }])),
      scope: "SINGLE_USE",
      max_uploads_per_platform: 1,
      max_submits_per_platform: 1,
      automatic_retry: false,
      final_publication_verified: false,
      ...(context.manualGrant !== null ? {
        retry_binding: retryBindingFromManualGrant(context.manualGrant),
        continuation_binding: continuationBindingFromGrant(context.manualGrant)
      } : context.retryGrant === null ? {} : { retry_binding: retryBindingFromGrant(context.retryGrant) })
    };
    if (context.contentExceptionAuthorization !== null && context.contentExceptionAuthorization !== "NONE") {
      approvalRequest.content_exception = {
        allow_publish_with_known_defects: context.contentExceptionAuthorization.allow_publish_with_known_defects,
        accepted_finding_codes: context.contentExceptionAuthorization.accepted_finding_codes,
        waiver_sha256: context.contentExceptionAuthorization.waiver_sha256,
        rejection_sha256: context.contentExceptionAuthorization.rejection_sha256
      };
    } else approvalRequest.content_exception = null;
    if (adapter === null) {
      return {
        schema_version: context.manualGrant !== null
          ? "baishang-platform-publish-preflight.v3"
          : context.retryGrant === null ? "baishang-platform-publish-preflight.v1" : "baishang-platform-publish-preflight.v2",
        decision: "CAPABILITY_UNAVAILABLE",
        job_id: context.job.job_id,
        job_digest: context.jobDigest,
        package_id: context.manifest.package_id,
        package_digest: context.manifestDigest,
        ...checkpointReadBinding,
        approval_record_digest: context.approval.approval_record_digest,
        execution_binding_digest: bindingDigest,
        governance_allows_publish: true,
        prepare_performed_uploads: false,
        ready_for_external_write: false,
        approval_request: approvalRequest
      };
    }
    ensureAdapter(adapter);
    return {
      schema_version: context.manualGrant !== null
        ? "baishang-platform-publish-preflight.v3"
        : context.retryGrant === null ? "baishang-platform-publish-preflight.v1" : "baishang-platform-publish-preflight.v2",
      decision: "READY_FOR_SINGLE_USE_COMMIT",
      job_id: context.job.job_id,
      job_digest: context.jobDigest,
      package_id: context.manifest.package_id,
      package_digest: context.manifestDigest,
      ...checkpointReadBinding,
      approval_record_digest: context.approval.approval_record_digest,
      execution_binding_digest: bindingDigest,
      governance_allows_publish: true,
      prepare_performed_uploads: false,
      ready_for_external_write: true,
      approval_request: approvalRequest
    };
  }

  async function commit() {
    return retiredLegacyPublishPath("commit");
  }

  async function reconcile(input) {
    exactInput(input, ["approvalId"], "reconcile request");
    const approvalId = safeRef(input.approvalId, "approvalId");
    const run = ledger.getRun(approvalId);
    if (!run) throw new PlatformBridgeError("RECOVERY_NOT_AVAILABLE", "账本中不存在该approval", 404);
    const manualBefore = ledger.getConsumedManualContinuationContext(approvalId);
    if (manualBefore !== null) {
      if (manualContinuationScope === null) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_DISABLED", "本Host未配置任务级人工裁决续发scope，禁止manual reconcile", 409);
      }
      const grant = manualBefore.manualContinuationGrant;
      if (manualContinuationScope.packageId !== manualBefore.packageId ||
          manualContinuationScope.packageDigest !== manualBefore.packageDigest ||
          manualContinuationScope.uncertainSuccessorApprovalId !== manualBefore.retrySuccessorApprovalId ||
          manualContinuationScope.douyinAccountId !== grant.douyinAccount ||
          run.approval_id !== manualBefore.approvalId || run.job_id !== manualBefore.jobId ||
          run.job_digest !== manualBefore.jobDigest || run.package_id !== manualBefore.packageId ||
          run.package_digest !== manualBefore.packageDigest || run.output_dir !== manualBefore.outputDir ||
          canonicalDigest(manualBefore.retryBinding) !== canonicalDigest(retryBindingFromManualGrant(grant)) ||
          canonicalDigest(manualBefore.continuationBinding) !== canonicalDigest(continuationBindingFromGrant(grant))) {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_SCOPE_MISMATCH", "manual reconcile未精确绑定任务scope、run或两段不可变谱系", 409);
      }
      if (manualBefore.operations.length === 0 && manualBefore.run.state === "CONSUMED") {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_AUTH_REQUIRED",
          "manual successor尚无外部operation；必须以新的当前turn人工发布原话走唯一zero-action resume",
          409
        );
      }
      if (manualBefore.operations.length === 0 && manualBefore.run.state === "RUNNING") {
        throw new PlatformBridgeError("MANUAL_CONTINUATION_RECOVERY_FORBIDDEN", "manual successor出现无operation的RUNNING异常状态，禁止对账或续发", 409);
      }
      if (manualBefore.run.state !== "RUNNING") {
        if (!["FAILED_NO_SUBMISSION", "UNCERTAIN_NO_SUBMISSION", "PARTIAL_FAILED", "PARTIAL_UNCERTAIN", "SUBMITTED_ALL"].includes(manualBefore.run.state)) {
          throw new PlatformBridgeError("MANUAL_CONTINUATION_RECOVERY_FORBIDDEN", "manual successor当前状态不可本地封账或物化回执", 409);
        }
        const terminalOutputDir = await safeOutputDir(workspace, manualBefore.outputDir, { empty: false });
        const terminalReceipt = manualReconcileReceipt(manualBefore, manualBefore.run.updated_at);
        const terminalPersisted = await persistManualReconcileReceipt(terminalOutputDir, terminalReceipt);
        return {
          ...terminalReceipt,
          receipt_persisted: true,
          receipt_event_path: relativePosix(workspace, terminalPersisted.path),
          receipt_event_sha256: terminalPersisted.sha256,
          receipt_recovered: terminalPersisted.recovered
        };
      }
    }
    const outputDir = await safeOutputDir(workspace, run.output_dir, { empty: false });
    const owner = `reconcile:${approvalId}`;
    const reconcileMs = now();
    const lease = ledger.acquireRecoveryLease(approvalId, owner, reconcileMs, leaseMs, new Date(reconcileMs).toISOString());
    try {
      const recovered = [];
      for (const operation of ledger.getOperations(approvalId).filter((row) => row.state === "STARTED")) {
        const recovery = await readOperationRecovery(hostStateRoot, run, operation);
        if (!recovery) continue;
        const recoveryMs = now();
        const recoveryAt = new Date(recoveryMs).toISOString();
        if (operation.phase === "UPLOAD") ledger.finishUpload(approvalId, operation.platform, recovery.ref, recovery, owner, lease, recoveryMs, recoveryAt);
        else ledger.finishSubmit(
          approvalId, operation.platform, recovery.ref, recovery.managementStatus, recovery.managementEvidenceSummary,
          recovery, owner, lease, recoveryMs, recoveryAt
        );
        recovered.push({ platform: operation.platform, phase: operation.phase, recovery_receipt_path: recovery.path, recovery_receipt_sha256: recovery.sha256 });
      }
      const at = new Date(now()).toISOString();
      const actions = ledger.getActions(approvalId);
      const allSubmitted = actions.length === PLATFORMS.length && actions.every((row) => row.state === "SUBMITTED");
      let result;
      if (allSubmitted) {
        const batchOutcomeCode = deriveSubmittedBatchOutcome(actions);
        const terminal = await readTerminalRecovery(hostStateRoot, run, actions);
        if (!terminal) throw new PlatformBridgeError("TERMINAL_RECEIPT_MISSING", "三个提交动作已接受但缺少Host私有终态锚点，禁止自行宣称完成", 409);
        if (run.state !== "SUBMITTED_ALL") {
          const recordedOutcomeCode = ledger.finishRun(approvalId, owner, lease, now(), at);
          if (recordedOutcomeCode !== batchOutcomeCode) throw new PlatformBridgeError("LEDGER_STATE", "恢复终态与管理页批次结果不一致", 500);
        } else if (run.outcome_code !== batchOutcomeCode) {
          throw new PlatformBridgeError("LEDGER_STATE", "既有终态未绑定当前管理页批次结果", 409);
        }
        result = { state: "SUBMITTED_ALL", outcomeCode: batchOutcomeCode, started: [] };
      } else {
        result = ledger.reconcileInterrupted(approvalId, owner, lease, now(), at);
      }
      if (manualBefore !== null) {
        await afterReconcileLedgerMutation?.({
          approvalId,
          state: result.state,
          outcomeCode: result.outcomeCode
        });
        const manualAfter = ledger.getConsumedManualContinuationContext(approvalId);
        if (manualAfter === null || manualAfter.approvalId !== manualBefore.approvalId ||
            manualAfter.approvalRecordDigest !== manualBefore.approvalRecordDigest ||
            manualAfter.approvalEnvelopeDigest !== manualBefore.approvalEnvelopeDigest ||
            manualAfter.authorizationId !== manualBefore.authorizationId ||
            manualAfter.jobId !== manualBefore.jobId || manualAfter.jobDigest !== manualBefore.jobDigest ||
            manualAfter.packageId !== manualBefore.packageId || manualAfter.packageDigest !== manualBefore.packageDigest ||
            manualAfter.outputDir !== manualBefore.outputDir ||
            manualAfter.sourceApprovalId !== manualBefore.sourceApprovalId ||
            manualAfter.retrySuccessorApprovalId !== manualBefore.retrySuccessorApprovalId ||
            canonicalDigest(manualAfter.retryBinding) !== canonicalDigest(manualBefore.retryBinding) ||
            canonicalDigest(manualAfter.continuationBinding) !== canonicalDigest(manualBefore.continuationBinding) ||
            manualAfter.run.state !== result.state || manualAfter.run.outcome_code !== result.outcomeCode) {
          throw new PlatformBridgeError("MANUAL_RECONCILE_CONTEXT_DRIFT", "manual reconcile封账后的Host谱系、身份或终态发生漂移", 409);
        }
        const manualReceipt = manualReconcileReceipt(manualAfter, manualAfter.run.updated_at);
        const manualPersisted = await persistManualReconcileReceipt(outputDir, manualReceipt);
        return {
          ...manualReceipt,
          receipt_persisted: true,
          receipt_event_path: relativePosix(workspace, manualPersisted.path),
          receipt_event_sha256: manualPersisted.sha256,
          receipt_recovered: manualPersisted.recovered
        };
      }
      const receipt = {
        schema_version: "baishang-platform-publish-reconcile-receipt.v2",
        approval_id: approvalId,
        job_id: run.job_id,
        job_digest: run.job_digest,
        package_id: run.package_id,
        package_digest: run.package_digest,
        state: result.state,
        outcome_code: result.outcomeCode,
        recovered_from_immutable_receipts: recovered,
        interrupted_operations: result.started,
        platform_states: ledger.getActions(approvalId),
        reconciled_at: at,
        adapter_calls: 0,
        automatic_retry_performed: false,
        final_publication_verified: false
      };
      const persisted = await persistPublishReceipt(outputDir, receipt);
      return {
        ...receipt,
        receipt_persisted: true,
        receipt_event_path: relativePosix(workspace, persisted.event.path),
        receipt_event_sha256: persisted.event.sha256
      };
    } finally { ledger.releaseLease(owner, lease); }
  }

  return {
    accountIdentityRead,
    creatorRead,
    resumeCreatorLoginCheckpoint,
    loginCheckpointPublishAuthority,
    prepareCreatorRead: async (input) => (await prepareCreatorRead(input)).preflight,
    recoveryRead,
    authorizeRecovery,
    manualReconciliationRead,
    authorizeManualContinuation,
    prepare,
    commit,
    reconcile,
    getRun: (approvalId) => ledger.getRun(approvalId),
    getActions: (approvalId) => ledger.getActions(approvalId),
    getOperations: (approvalId) => ledger.getOperations(approvalId),
    getEvents: (approvalId) => ledger.getEvents(approvalId),
    getLease: () => ledger.getLease(),
    inspectPublishTargetEligibility: (input) => ledger.inspectFreshPublishTarget(input),
    close: async () => {
      creatorLoginCheckpointCommitHandles.clear();
      creatorLoginCheckpoints.clear();
      ledger.close();
      await adapter?.close?.();
    }
  };
}
