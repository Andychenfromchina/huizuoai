import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  CURRENT_SESSION_HUMAN_COMMAND_CHANNEL,
  OFFLINE_TEST_CHANNEL,
  PlatformBridgeError,
  PLATFORMS,
  canonicalDigest,
  isRecord
} from "./contracts.js";

const SCHEMA_VERSION = "10";
const ACCOUNT_CHECK_PREVIOUS_SCHEMA_VERSION = "9";
const PREVIOUS_SCHEMA_VERSION = "8";
const RETRY_SCHEMA_VERSION = "7";
const LEGACY_SCHEMA_VERSION = "6";
const LEGACY_ALLOWED_ONCE_CHANNEL = "dsh-user-approval.allowed-once";
const MANAGEMENT_STATUSES = Object.freeze(["PUBLISHED", "UNDER_REVIEW", "REJECTED"]);
const HEX64 = /^[0-9a-f]{64}$/;
const PROCESS_SECURITY_STATES = new Map();
const RUN_STATES = [
  "CONSUMED", "RUNNING", "SUBMITTED_ALL", "FAILED_NO_SUBMISSION",
  "PARTIAL_FAILED", "PARTIAL_UNCERTAIN", "UNCERTAIN_NO_SUBMISSION",
  "RECOVERY_REVIEW_REQUIRED"
];
const ACTION_STATES = [
  "PENDING", "UPLOADING", "UPLOADED", "SUBMITTING", "SUBMITTED",
  "UPLOAD_UNCERTAIN", "SUBMIT_UNCERTAIN", "UPLOAD_FAILED", "SUBMIT_FAILED",
  "NOT_ATTEMPTED_PARTIAL_STOP"
];
const OPERATION_STATES = ["STARTED", "ACCEPTED", "DEFINITIVE_FAILED", "UNCERTAIN"];
const MANUAL_DIAGNOSTIC_STAGES = Object.freeze([
  "VIDEO_FILE_INPUT", "COMPOSE_READY", "COPY_BINDING", "VERTICAL_COVER",
  "HORIZONTAL_COVER", "COVER_QUALITY", "AIGC_DISCLOSURE", "COMPOSE_EVIDENCE"
]);
const MANUAL_DIAGNOSTIC_CODES = new Set(
  MANUAL_DIAGNOSTIC_STAGES.map((stage) => `DOUYIN_UPLOAD_${stage}_UNCERTAIN`)
);
// PB-01: retry and manual-continuation grants were once authorized by an exact
// chat sentence. New grants can no longer be issued (see issueRetryGrant and
// issueManualContinuationGrant). The digest helpers below only fingerprint the
// sentence recorded inside a historical grant for read-only inspection; they do
// not compare it with any required wording.
export function retryAuthorizationCommandDigest({
  normalizedExactCommand, sourceApprovalId, packageId, packageDigest,
  issuanceSessionCallId, issuanceSessionRootCallId
}) {
  if (typeof normalizedExactCommand !== "string" || !normalizedExactCommand) {
    throw new PlatformBridgeError("RECOVERY_GRANT_RECORD_INVALID", "历史恢复grant记录缺少原文", 409);
  }
  requireIdentifier(sourceApprovalId, "prior approval id");
  requireIdentifier(packageId, "package id");
  requireHex64(packageDigest, "package digest");
  requireIdentifier(issuanceSessionCallId, "恢复许可session call id");
  requireIdentifier(issuanceSessionRootCallId, "恢复许可session root call id");
  return sha256Json([
    normalizedExactCommand, sourceApprovalId, packageId, packageDigest,
    issuanceSessionCallId, issuanceSessionRootCallId
  ]);
}

export function manualContinuationAuthorizationCommandDigest({
  normalizedExactCommand, sourceApprovalId, retrySuccessorApprovalId,
  packageId, packageDigest, douyinAccount,
  issuanceSessionCallId, issuanceSessionRootCallId
}) {
  if (typeof normalizedExactCommand !== "string" || !normalizedExactCommand) {
    throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_RECORD_INVALID", "历史续发grant记录缺少原文", 409);
  }
  requireIdentifier(sourceApprovalId, "original approval id");
  requireIdentifier(retrySuccessorApprovalId, "uncertain retry successor approval id");
  requireIdentifier(packageId, "package id");
  requireHex64(packageDigest, "package digest");
  requireIdentifier(douyinAccount, "douyin account");
  requireIdentifier(issuanceSessionCallId, "人工裁决续发许可session call id");
  requireIdentifier(issuanceSessionRootCallId, "人工裁决续发许可session root call id");
  return sha256Json([
    normalizedExactCommand, sourceApprovalId, retrySuccessorApprovalId,
    packageId, packageDigest, douyinAccount,
    issuanceSessionCallId, issuanceSessionRootCallId
  ]);
}

export function validateManagementMetadata(platform, status, summary) {
  const expectedKeys = [
    "schema_version", "platform", "status", "row_digest", "status_text", "adapter_evidence_digest"
  ];
  if (!PLATFORMS.includes(platform) || !MANAGEMENT_STATUSES.includes(status) || !isRecord(summary) ||
      Object.keys(summary).length !== expectedKeys.length || Object.keys(summary).some((key) => !expectedKeys.includes(key)) ||
      summary.schema_version !== "baishang-platform-management-evidence-summary.v1" ||
      summary.platform !== platform || summary.status !== status || !HEX64.test(summary.row_digest ?? "") ||
      typeof summary.status_text !== "string" || summary.status_text.length < 1 || summary.status_text.length > 300 ||
      !HEX64.test(summary.adapter_evidence_digest ?? "")) {
    throw new PlatformBridgeError("MANAGEMENT_EVIDENCE_INVALID", `${platform}管理页状态或证据摘要无效`, 409);
  }
  const serialized = JSON.stringify(summary);
  if (Buffer.byteLength(serialized, "utf8") > 2_048) {
    throw new PlatformBridgeError("MANAGEMENT_EVIDENCE_INVALID", `${platform}管理页证据摘要超限`, 409);
  }
  return { status, summary, serialized };
}

export function deriveSubmittedBatchOutcome(actions) {
  if (!Array.isArray(actions) || actions.length !== PLATFORMS.length ||
      PLATFORMS.some((platform) => !actions.some((row) => row.platform === platform && row.state === "SUBMITTED"))) {
    throw new PlatformBridgeError("LEDGER_STATE", "并非三个平台均收到提交回执", 500);
  }
  for (const row of actions) validateManagementMetadata(row.platform, row.management_status, row.management_evidence_summary);
  if (actions.some((row) => row.management_status === "REJECTED")) return "THREE_PLATFORM_SUBMITTED_WITH_REJECTION";
  if (actions.some((row) => row.management_status === "UNDER_REVIEW")) return "THREE_PLATFORM_SUBMITTED_WITH_REVIEW_PENDING";
  return "THREE_PLATFORM_MANAGEMENT_PUBLISHED_NOT_FINAL_VERIFIED";
}

function validateAssetClaims(assetClaims) {
  if (!Array.isArray(assetClaims) || assetClaims.length !== PLATFORMS.length) {
    throw new PlatformBridgeError("ASSET_CLAIMS_INVALID", "发布消费必须精确携带三个平台的Host资产摘要claim", 409);
  }
  const normalized = assetClaims.map((claim) => {
    const keys = ["platform", "account", "assetSha256"];
    if (!isRecord(claim) || Object.keys(claim).length !== keys.length || Object.keys(claim).some((key) => !keys.includes(key)) ||
        !PLATFORMS.includes(claim.platform) || typeof claim.account !== "string" || claim.account.length < 1 || claim.account.length > 300 ||
        !HEX64.test(claim.assetSha256 ?? "")) {
      throw new PlatformBridgeError("ASSET_CLAIMS_INVALID", "Host资产摘要claim字段无效", 409);
    }
    return claim;
  });
  if (new Set(normalized.map((claim) => claim.platform)).size !== PLATFORMS.length ||
      PLATFORMS.some((platform) => !normalized.some((claim) => claim.platform === platform))) {
    throw new PlatformBridgeError("ASSET_CLAIMS_INVALID", "Host资产摘要claim平台集合无效", 409);
  }
  return PLATFORMS.map((platform) => normalized.find((claim) => claim.platform === platform));
}

function quoteList(values) {
  return values.map((value) => `'${value}'`).join(",");
}

function sha256Json(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function retryRootId(sourceApprovalId, packageId, packageDigest) {
  return sha256Json(["baishang-platform-publish-retry-root.v1", sourceApprovalId, packageId, packageDigest]);
}

function manualContinuationRootId({
  sourceApprovalId, retrySuccessorApprovalId, retryRootId: priorRetryRootId,
  retryGrantId, packageId, packageDigest, douyinAccount, douyinAssetSha256
}) {
  return sha256Json([
    "baishang-platform-publish-manual-continuation-root.v1",
    sourceApprovalId, retrySuccessorApprovalId, priorRetryRootId, retryGrantId,
    packageId, packageDigest, douyinAccount, douyinAssetSha256
  ]);
}

function normalizeManualDiagnostic(value) {
  if (value === null || value === undefined) return { code: null, stage: null };
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "code") || !Object.hasOwn(value, "stage") ||
      !MANUAL_DIAGNOSTIC_STAGES.includes(value.stage) ||
      !MANUAL_DIAGNOSTIC_CODES.has(value.code) || value.code !== `DOUYIN_UPLOAD_${value.stage}_UNCERTAIN`) {
    // Unknown/error text is deliberately reduced to NULL rather than persisted.
    return { code: null, stage: null };
  }
  return value;
}

function validateWorkspaceReceiptPath(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 1_024 ||
      value.includes("\\") || value.includes("\0") || value.startsWith("/") ||
      !value.startsWith("publish-records/") || value.endsWith("/") ||
      value.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new PlatformBridgeError("RETRY_GRANT_INVALID", "恢复取证回执路径必须是publish-records/下的规范workspace相对文件路径", 409);
  }
  return value;
}

function requireHex64(value, label = "摘要") {
  if (!HEX64.test(value ?? "")) throw new PlatformBridgeError("RETRY_GRANT_INVALID", `${label}必须是小写hex64`, 409);
  return value;
}

function requireIdentifier(value, label, maxLength = 300) {
  if (typeof value !== "string" || value.length < 1 || value.length > maxLength || value.includes("\0")) {
    throw new PlatformBridgeError("RETRY_GRANT_INVALID", `${label}无效`, 409);
  }
  return value;
}

function createPlatformPublishRunsSql() {
  return `
    CREATE TABLE IF NOT EXISTS platform_publish_runs (
      approval_id TEXT PRIMARY KEY,
      approval_record_digest TEXT NOT NULL UNIQUE,
      approval_envelope_digest TEXT NOT NULL UNIQUE,
      authorization_id TEXT NOT NULL UNIQUE,
      nonce TEXT NOT NULL UNIQUE,
      job_id TEXT NOT NULL UNIQUE,
      job_digest TEXT NOT NULL UNIQUE,
      package_id TEXT NOT NULL UNIQUE,
      package_digest TEXT NOT NULL UNIQUE,
      output_dir TEXT NOT NULL UNIQUE,
      session_call_id TEXT NOT NULL UNIQUE,
      session_root_call_id TEXT NOT NULL,
      approval_channel TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN (${quoteList(RUN_STATES)})),
      current_platform TEXT CHECK(current_platform IS NULL OR current_platform IN (${quoteList(PLATFORMS)})),
      outcome_code TEXT,
      lease_owner TEXT,
      lease_epoch INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `;
}

const CREATE_RETRY_GRANT_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS platform_publish_retry_roots (
    root_id TEXT PRIMARY KEY CHECK(length(root_id) = 64 AND root_id NOT GLOB '*[^0-9a-f]*'),
    source_approval_id TEXT NOT NULL UNIQUE,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL,
    source_snapshot_digest TEXT NOT NULL,
    recovery_depth INTEGER NOT NULL CHECK(recovery_depth = 1),
    retry_budget INTEGER NOT NULL CHECK(retry_budget = 1),
    created_at TEXT NOT NULL,
    UNIQUE(package_id, package_digest),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_recovery_read_attestations (
    read_id TEXT PRIMARY KEY,
    source_approval_id TEXT NOT NULL,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL,
    recovery_decision TEXT NOT NULL CHECK(recovery_decision IN ('NO_VISIBLE_REMOTE_RESULT','REMOTE_EFFECT_PRESENT','UNRESOLVED')),
    recovery_receipt_path TEXT NOT NULL UNIQUE,
    recovery_receipt_sha256 TEXT NOT NULL UNIQUE,
    recovery_evidence_digest TEXT NOT NULL UNIQUE,
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attestation_mac TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_retry_grants (
    grant_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK(generation >= 1),
    recovery_read_id TEXT NOT NULL UNIQUE,
    source_approval_id TEXT NOT NULL,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL,
    source_snapshot_digest TEXT NOT NULL,
    recovery_decision TEXT NOT NULL CHECK(recovery_decision = 'NO_VISIBLE_REMOTE_RESULT'),
    recovery_receipt_path TEXT NOT NULL UNIQUE,
    recovery_receipt_sha256 TEXT NOT NULL UNIQUE,
    recovery_evidence_digest TEXT NOT NULL UNIQUE,
    authorization_command_digest TEXT NOT NULL UNIQUE,
    issuance_session_call_id TEXT NOT NULL UNIQUE,
    issuance_session_root_call_id TEXT NOT NULL,
    recovery_depth INTEGER NOT NULL CHECK(recovery_depth = 1),
    reissue_budget INTEGER NOT NULL CHECK(reissue_budget = 1),
    issued_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    grant_mac TEXT NOT NULL,
    UNIQUE(root_id, generation),
    FOREIGN KEY (root_id) REFERENCES platform_publish_retry_roots(root_id),
    FOREIGN KEY (recovery_read_id) REFERENCES platform_publish_recovery_read_attestations(read_id),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_retry_successor_runs (
    approval_id TEXT PRIMARY KEY,
    approval_record_digest TEXT NOT NULL UNIQUE,
    approval_envelope_digest TEXT NOT NULL UNIQUE,
    authorization_id TEXT NOT NULL UNIQUE,
    nonce TEXT NOT NULL UNIQUE,
    job_id TEXT NOT NULL UNIQUE,
    job_digest TEXT NOT NULL UNIQUE,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL,
    output_dir TEXT NOT NULL UNIQUE,
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    approval_channel TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN (${quoteList(RUN_STATES)})),
    current_platform TEXT CHECK(current_platform IS NULL OR current_platform IN (${quoteList(PLATFORMS)})),
    outcome_code TEXT,
    lease_owner TEXT,
    lease_epoch INTEGER,
    source_approval_id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_retry_grants(grant_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_retry_actions (
    approval_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    upload_attempts INTEGER NOT NULL DEFAULT 0 CHECK(upload_attempts BETWEEN 0 AND 1),
    submit_attempts INTEGER NOT NULL DEFAULT 0 CHECK(submit_attempts BETWEEN 0 AND 1),
    state TEXT NOT NULL CHECK(state IN (${quoteList(ACTION_STATES)})),
    upload_ref TEXT,
    submission_ref TEXT,
    management_status TEXT CHECK(management_status IS NULL OR management_status IN (${quoteList(MANAGEMENT_STATUSES)})),
    management_evidence_summary TEXT,
    final_publication_verified INTEGER NOT NULL DEFAULT 0 CHECK(final_publication_verified = 0),
    outcome_code TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (approval_id, platform),
    FOREIGN KEY (approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_retry_external_operations (
    operation_id INTEGER PRIMARY KEY,
    approval_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    phase TEXT NOT NULL CHECK(phase IN ('UPLOAD','SUBMIT')),
    attempt INTEGER NOT NULL CHECK(attempt = 1),
    state TEXT NOT NULL CHECK(state IN (${quoteList(OPERATION_STATES)})),
    external_ref TEXT,
    outcome_code TEXT,
    recovery_receipt_path TEXT,
    recovery_receipt_sha256 TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    UNIQUE (approval_id, platform, phase),
    FOREIGN KEY (approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_retry_grant_consumptions (
    grant_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL UNIQUE,
    source_approval_id TEXT NOT NULL UNIQUE,
    successor_approval_id TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL,
    consumption_mac TEXT NOT NULL,
    FOREIGN KEY (grant_id) REFERENCES platform_publish_retry_grants(grant_id),
    FOREIGN KEY (root_id) REFERENCES platform_publish_retry_roots(root_id),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_recovery_read_consumptions (
    read_id TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL,
    consumption_mac TEXT NOT NULL,
    FOREIGN KEY (read_id) REFERENCES platform_publish_recovery_read_attestations(read_id),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_retry_grants(grant_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_claim_transfers (
    grant_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    source_approval_id TEXT NOT NULL,
    successor_approval_id TEXT NOT NULL,
    account TEXT NOT NULL,
    asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256) = 64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
    source_claimed_at TEXT NOT NULL,
    transferred_at TEXT NOT NULL,
    transfer_mac TEXT NOT NULL,
    PRIMARY KEY (grant_id, platform),
    UNIQUE(successor_approval_id, platform),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_retry_grants(grant_id),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (platform, account, asset_sha256) REFERENCES platform_publish_asset_claims(platform, account, asset_sha256)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_retry_resume_authorizations (
    successor_approval_id TEXT PRIMARY KEY,
    human_message_id_sha256 TEXT NOT NULL UNIQUE
      CHECK(length(human_message_id_sha256) = 64 AND human_message_id_sha256 NOT GLOB '*[^0-9a-f]*'),
    authorization_text_sha256 TEXT NOT NULL
      CHECK(length(authorization_text_sha256) = 64 AND authorization_text_sha256 NOT GLOB '*[^0-9a-f]*'),
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    session_binding_digest TEXT NOT NULL UNIQUE
      CHECK(length(session_binding_digest) = 64 AND session_binding_digest NOT GLOB '*[^0-9a-f]*'),
    authorized_at TEXT NOT NULL,
    authorization_mac TEXT NOT NULL,
    FOREIGN KEY (successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_grants_no_update
    BEFORE UPDATE ON platform_publish_retry_grants BEGIN SELECT RAISE(ABORT, 'retry_grants_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_grants_no_delete
    BEFORE DELETE ON platform_publish_retry_grants BEGIN SELECT RAISE(ABORT, 'retry_grants_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_roots_no_update
    BEFORE UPDATE ON platform_publish_retry_roots BEGIN SELECT RAISE(ABORT, 'retry_roots_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_roots_no_delete
    BEFORE DELETE ON platform_publish_retry_roots BEGIN SELECT RAISE(ABORT, 'retry_roots_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_recovery_attestations_no_update
    BEFORE UPDATE ON platform_publish_recovery_read_attestations BEGIN SELECT RAISE(ABORT, 'recovery_attestations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_recovery_attestations_no_delete
    BEFORE DELETE ON platform_publish_recovery_read_attestations BEGIN SELECT RAISE(ABORT, 'recovery_attestations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_recovery_consumptions_no_update
    BEFORE UPDATE ON platform_publish_recovery_read_consumptions BEGIN SELECT RAISE(ABORT, 'recovery_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_recovery_consumptions_no_delete
    BEFORE DELETE ON platform_publish_recovery_read_consumptions BEGIN SELECT RAISE(ABORT, 'recovery_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_consumptions_no_update
    BEFORE UPDATE ON platform_publish_retry_grant_consumptions BEGIN SELECT RAISE(ABORT, 'retry_grant_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_consumptions_no_delete
    BEFORE DELETE ON platform_publish_retry_grant_consumptions BEGIN SELECT RAISE(ABORT, 'retry_grant_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_claim_transfers_no_update
    BEFORE UPDATE ON platform_publish_claim_transfers BEGIN SELECT RAISE(ABORT, 'claim_transfers_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_claim_transfers_no_delete
    BEFORE DELETE ON platform_publish_claim_transfers BEGIN SELECT RAISE(ABORT, 'claim_transfers_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_resume_authorizations_no_update
    BEFORE UPDATE ON platform_publish_retry_resume_authorizations BEGIN SELECT RAISE(ABORT, 'retry_resume_authorizations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_resume_authorizations_no_delete
    BEFORE DELETE ON platform_publish_retry_resume_authorizations BEGIN SELECT RAISE(ABORT, 'retry_resume_authorizations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_successor_identity_guard
    BEFORE INSERT ON platform_publish_retry_successor_runs
    WHEN EXISTS (
      SELECT 1 FROM platform_publish_runs r
      WHERE r.approval_id=NEW.approval_id OR r.approval_record_digest=NEW.approval_record_digest
        OR r.approval_envelope_digest=NEW.approval_envelope_digest OR r.authorization_id=NEW.authorization_id
        OR r.nonce=NEW.nonce OR r.job_id=NEW.job_id OR r.job_digest=NEW.job_digest
        OR r.output_dir=NEW.output_dir OR r.session_call_id=NEW.session_call_id
    )
    BEGIN SELECT RAISE(ABORT, 'retry_successor_identity_conflict'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_primary_identity_guard
    BEFORE INSERT ON platform_publish_runs
    WHEN EXISTS (
      SELECT 1 FROM platform_publish_retry_successor_runs r
      WHERE r.approval_id=NEW.approval_id OR r.approval_record_digest=NEW.approval_record_digest
        OR r.approval_envelope_digest=NEW.approval_envelope_digest OR r.authorization_id=NEW.authorization_id
        OR r.nonce=NEW.nonce OR r.job_id=NEW.job_id OR r.job_digest=NEW.job_digest
        OR r.output_dir=NEW.output_dir OR r.session_call_id=NEW.session_call_id
    )
    BEGIN SELECT RAISE(ABORT, 'primary_identity_conflict_with_retry'); END;
`;

const CREATE_MANUAL_CONTINUATION_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS platform_publish_manual_reconciliation_attestations (
    read_id TEXT PRIMARY KEY,
    source_approval_id TEXT NOT NULL,
    retry_successor_approval_id TEXT NOT NULL,
    retry_grant_id TEXT NOT NULL,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL CHECK(length(package_digest) = 64 AND package_digest NOT GLOB '*[^0-9a-f]*'),
    douyin_account TEXT NOT NULL,
    douyin_asset_sha256 TEXT NOT NULL CHECK(length(douyin_asset_sha256) = 64 AND douyin_asset_sha256 NOT GLOB '*[^0-9a-f]*'),
    lineage_snapshot_digest TEXT NOT NULL CHECK(length(lineage_snapshot_digest) = 64 AND lineage_snapshot_digest NOT GLOB '*[^0-9a-f]*'),
    reconciliation_decision TEXT NOT NULL CHECK(reconciliation_decision = 'NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME'),
    reconciliation_receipt_path TEXT NOT NULL UNIQUE,
    reconciliation_receipt_sha256 TEXT NOT NULL UNIQUE CHECK(length(reconciliation_receipt_sha256) = 64 AND reconciliation_receipt_sha256 NOT GLOB '*[^0-9a-f]*'),
    reconciliation_evidence_digest TEXT NOT NULL CHECK(length(reconciliation_evidence_digest) = 64 AND reconciliation_evidence_digest NOT GLOB '*[^0-9a-f]*'),
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attestation_mac TEXT NOT NULL CHECK(length(attestation_mac) = 64 AND attestation_mac NOT GLOB '*[^0-9a-f]*'),
    created_at TEXT NOT NULL,
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (retry_grant_id) REFERENCES platform_publish_retry_grants(grant_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_continuation_roots (
    root_id TEXT PRIMARY KEY CHECK(length(root_id) = 64 AND root_id NOT GLOB '*[^0-9a-f]*'),
    source_approval_id TEXT NOT NULL UNIQUE,
    retry_successor_approval_id TEXT NOT NULL UNIQUE,
    retry_root_id TEXT NOT NULL UNIQUE,
    retry_grant_id TEXT NOT NULL UNIQUE,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL CHECK(length(package_digest) = 64 AND package_digest NOT GLOB '*[^0-9a-f]*'),
    douyin_account TEXT NOT NULL,
    douyin_asset_sha256 TEXT NOT NULL CHECK(length(douyin_asset_sha256) = 64 AND douyin_asset_sha256 NOT GLOB '*[^0-9a-f]*'),
    lineage_snapshot_digest TEXT NOT NULL CHECK(length(lineage_snapshot_digest) = 64 AND lineage_snapshot_digest NOT GLOB '*[^0-9a-f]*'),
    continuation_depth INTEGER NOT NULL CHECK(continuation_depth = 1),
    lineage_depth INTEGER NOT NULL CHECK(lineage_depth = 2),
    continuation_budget INTEGER NOT NULL CHECK(continuation_budget = 1),
    douyin_upload_budget INTEGER NOT NULL CHECK(douyin_upload_budget = 1),
    douyin_submit_budget INTEGER NOT NULL CHECK(douyin_submit_budget = 1),
    wechat_channels_upload_budget INTEGER NOT NULL CHECK(wechat_channels_upload_budget = 1),
    wechat_channels_submit_budget INTEGER NOT NULL CHECK(wechat_channels_submit_budget = 1),
    kuaishou_upload_budget INTEGER NOT NULL CHECK(kuaishou_upload_budget = 1),
    kuaishou_submit_budget INTEGER NOT NULL CHECK(kuaishou_submit_budget = 1),
    stop_on_any_uncertain INTEGER NOT NULL CHECK(stop_on_any_uncertain = 1),
    created_at TEXT NOT NULL,
    root_mac TEXT NOT NULL CHECK(length(root_mac) = 64 AND root_mac NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(package_id, package_digest, douyin_account),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (retry_root_id) REFERENCES platform_publish_retry_roots(root_id),
    FOREIGN KEY (retry_grant_id) REFERENCES platform_publish_retry_grants(grant_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_continuation_grants (
    grant_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL UNIQUE,
    manual_read_id TEXT NOT NULL UNIQUE,
    source_approval_id TEXT NOT NULL UNIQUE,
    retry_successor_approval_id TEXT NOT NULL UNIQUE,
    retry_grant_id TEXT NOT NULL UNIQUE,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL CHECK(length(package_digest) = 64 AND package_digest NOT GLOB '*[^0-9a-f]*'),
    douyin_account TEXT NOT NULL,
    douyin_asset_sha256 TEXT NOT NULL CHECK(length(douyin_asset_sha256) = 64 AND douyin_asset_sha256 NOT GLOB '*[^0-9a-f]*'),
    lineage_snapshot_digest TEXT NOT NULL CHECK(length(lineage_snapshot_digest) = 64 AND lineage_snapshot_digest NOT GLOB '*[^0-9a-f]*'),
    reconciliation_decision TEXT NOT NULL CHECK(reconciliation_decision = 'NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME'),
    reconciliation_receipt_path TEXT NOT NULL UNIQUE,
    reconciliation_receipt_sha256 TEXT NOT NULL UNIQUE CHECK(length(reconciliation_receipt_sha256) = 64 AND reconciliation_receipt_sha256 NOT GLOB '*[^0-9a-f]*'),
    reconciliation_evidence_digest TEXT NOT NULL CHECK(length(reconciliation_evidence_digest) = 64 AND reconciliation_evidence_digest NOT GLOB '*[^0-9a-f]*'),
    authorization_command_digest TEXT NOT NULL UNIQUE CHECK(length(authorization_command_digest) = 64 AND authorization_command_digest NOT GLOB '*[^0-9a-f]*'),
    issuance_session_call_id TEXT NOT NULL UNIQUE,
    issuance_session_root_call_id TEXT NOT NULL,
    continuation_depth INTEGER NOT NULL CHECK(continuation_depth = 1),
    lineage_depth INTEGER NOT NULL CHECK(lineage_depth = 2),
    continuation_budget INTEGER NOT NULL CHECK(continuation_budget = 1),
    douyin_upload_budget INTEGER NOT NULL CHECK(douyin_upload_budget = 1),
    douyin_submit_budget INTEGER NOT NULL CHECK(douyin_submit_budget = 1),
    wechat_channels_upload_budget INTEGER NOT NULL CHECK(wechat_channels_upload_budget = 1),
    wechat_channels_submit_budget INTEGER NOT NULL CHECK(wechat_channels_submit_budget = 1),
    kuaishou_upload_budget INTEGER NOT NULL CHECK(kuaishou_upload_budget = 1),
    kuaishou_submit_budget INTEGER NOT NULL CHECK(kuaishou_submit_budget = 1),
    stop_on_any_uncertain INTEGER NOT NULL CHECK(stop_on_any_uncertain = 1),
    issued_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    grant_mac TEXT NOT NULL CHECK(length(grant_mac) = 64 AND grant_mac NOT GLOB '*[^0-9a-f]*'),
    FOREIGN KEY (root_id) REFERENCES platform_publish_manual_continuation_roots(root_id),
    FOREIGN KEY (manual_read_id) REFERENCES platform_publish_manual_reconciliation_attestations(read_id),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (retry_grant_id) REFERENCES platform_publish_retry_grants(grant_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_reconciliation_consumptions (
    read_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL UNIQUE,
    retry_successor_approval_id TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL,
    consumption_mac TEXT NOT NULL CHECK(length(consumption_mac) = 64 AND consumption_mac NOT GLOB '*[^0-9a-f]*'),
    FOREIGN KEY (read_id) REFERENCES platform_publish_manual_reconciliation_attestations(read_id),
    FOREIGN KEY (root_id) REFERENCES platform_publish_manual_continuation_roots(root_id),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_manual_continuation_grants(grant_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_successor_runs (
    approval_id TEXT PRIMARY KEY,
    approval_record_digest TEXT NOT NULL UNIQUE,
    approval_envelope_digest TEXT NOT NULL UNIQUE,
    authorization_id TEXT NOT NULL UNIQUE,
    nonce TEXT NOT NULL UNIQUE,
    job_id TEXT NOT NULL UNIQUE,
    job_digest TEXT NOT NULL UNIQUE,
    package_id TEXT NOT NULL,
    package_digest TEXT NOT NULL CHECK(length(package_digest) = 64 AND package_digest NOT GLOB '*[^0-9a-f]*'),
    output_dir TEXT NOT NULL UNIQUE,
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    approval_channel TEXT NOT NULL,
    source_approval_id TEXT NOT NULL UNIQUE,
    retry_successor_approval_id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    identity_mac TEXT NOT NULL CHECK(length(identity_mac) = 64 AND identity_mac NOT GLOB '*[^0-9a-f]*'),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_manual_continuation_grants(grant_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_run_states (
    state_fact_id INTEGER PRIMARY KEY,
    approval_id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence >= 1),
    state TEXT NOT NULL CHECK(state IN (${quoteList(RUN_STATES)})),
    current_platform TEXT CHECK(current_platform IS NULL OR current_platform IN (${quoteList(PLATFORMS)})),
    outcome_code TEXT,
    lease_owner TEXT,
    lease_epoch INTEGER,
    recorded_at TEXT NOT NULL,
    previous_state_mac TEXT,
    state_mac TEXT NOT NULL CHECK(length(state_mac) = 64 AND state_mac NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(approval_id, sequence),
    FOREIGN KEY (approval_id) REFERENCES platform_publish_manual_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_grant_consumptions (
    grant_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL UNIQUE,
    source_approval_id TEXT NOT NULL UNIQUE,
    retry_successor_approval_id TEXT NOT NULL UNIQUE,
    manual_successor_approval_id TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL,
    consumption_mac TEXT NOT NULL CHECK(length(consumption_mac) = 64 AND consumption_mac NOT GLOB '*[^0-9a-f]*'),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_manual_continuation_grants(grant_id),
    FOREIGN KEY (root_id) REFERENCES platform_publish_manual_continuation_roots(root_id),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (manual_successor_approval_id) REFERENCES platform_publish_manual_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_actions (
    approval_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    account TEXT NOT NULL,
    asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256) = 64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
    initial_cumulative_upload_attempts INTEGER NOT NULL
      CHECK((platform='douyin' AND initial_cumulative_upload_attempts=2) OR (platform!='douyin' AND initial_cumulative_upload_attempts=0)),
    initial_cumulative_submit_attempts INTEGER NOT NULL CHECK(initial_cumulative_submit_attempts=0),
    created_at TEXT NOT NULL,
    action_mac TEXT NOT NULL CHECK(length(action_mac) = 64 AND action_mac NOT GLOB '*[^0-9a-f]*'),
    PRIMARY KEY (approval_id, platform),
    FOREIGN KEY (approval_id) REFERENCES platform_publish_manual_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_action_states (
    action_state_id INTEGER PRIMARY KEY,
    approval_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    sequence INTEGER NOT NULL CHECK(sequence >= 1),
    upload_attempts INTEGER NOT NULL CHECK(upload_attempts BETWEEN 0 AND 1),
    submit_attempts INTEGER NOT NULL CHECK(submit_attempts BETWEEN 0 AND 1),
    cumulative_upload_attempts INTEGER NOT NULL CHECK(cumulative_upload_attempts BETWEEN 0 AND 3),
    cumulative_submit_attempts INTEGER NOT NULL CHECK(cumulative_submit_attempts BETWEEN 0 AND 1),
    state TEXT NOT NULL CHECK(state IN (${quoteList(ACTION_STATES)})),
    upload_ref TEXT,
    submission_ref TEXT,
    management_status TEXT CHECK(management_status IS NULL OR management_status IN (${quoteList(MANAGEMENT_STATUSES)})),
    management_evidence_summary TEXT,
    final_publication_verified INTEGER NOT NULL CHECK(final_publication_verified = 0),
    outcome_code TEXT,
    diagnostic_code TEXT,
    diagnostic_stage TEXT,
    recorded_at TEXT NOT NULL,
    previous_state_mac TEXT,
    state_mac TEXT NOT NULL CHECK(length(state_mac) = 64 AND state_mac NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(approval_id, platform, sequence),
    FOREIGN KEY (approval_id, platform) REFERENCES platform_publish_manual_actions(approval_id, platform)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_external_operations (
    operation_id INTEGER PRIMARY KEY,
    approval_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    phase TEXT NOT NULL CHECK(phase IN ('UPLOAD','SUBMIT')),
    attempt INTEGER NOT NULL CHECK(attempt = 1),
    cumulative_attempt_ordinal INTEGER NOT NULL CHECK(
      (platform='douyin' AND phase='UPLOAD' AND cumulative_attempt_ordinal=3) OR
      ((platform!='douyin' OR phase!='UPLOAD') AND cumulative_attempt_ordinal=1)
    ),
    started_at TEXT NOT NULL,
    operation_mac TEXT NOT NULL CHECK(length(operation_mac) = 64 AND operation_mac NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(approval_id, platform, phase),
    FOREIGN KEY (approval_id) REFERENCES platform_publish_manual_successor_runs(approval_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_operation_states (
    operation_state_id INTEGER PRIMARY KEY,
    operation_id INTEGER NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence >= 1),
    state TEXT NOT NULL CHECK(state IN (${quoteList(OPERATION_STATES)})),
    external_ref TEXT,
    outcome_code TEXT,
    recovery_receipt_path TEXT,
    recovery_receipt_sha256 TEXT,
    diagnostic_code TEXT,
    diagnostic_stage TEXT,
    finished_at TEXT,
    recorded_at TEXT NOT NULL,
    previous_state_mac TEXT,
    state_mac TEXT NOT NULL CHECK(length(state_mac) = 64 AND state_mac NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(operation_id, sequence),
    FOREIGN KEY (operation_id) REFERENCES platform_publish_manual_external_operations(operation_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_claim_transfers (
    grant_id TEXT NOT NULL,
    retry_grant_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
    source_approval_id TEXT NOT NULL,
    retry_successor_approval_id TEXT NOT NULL,
    manual_successor_approval_id TEXT NOT NULL,
    account TEXT NOT NULL,
    asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256) = 64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
    source_claimed_at TEXT NOT NULL,
    retry_transferred_at TEXT NOT NULL,
    manual_transferred_at TEXT NOT NULL,
    transfer_mac TEXT NOT NULL CHECK(length(transfer_mac) = 64 AND transfer_mac NOT GLOB '*[^0-9a-f]*'),
    PRIMARY KEY (grant_id, platform),
    UNIQUE(manual_successor_approval_id, platform),
    FOREIGN KEY (grant_id) REFERENCES platform_publish_manual_continuation_grants(grant_id),
    FOREIGN KEY (retry_grant_id, platform) REFERENCES platform_publish_claim_transfers(grant_id, platform),
    FOREIGN KEY (source_approval_id) REFERENCES platform_publish_runs(approval_id),
    FOREIGN KEY (retry_successor_approval_id) REFERENCES platform_publish_retry_successor_runs(approval_id),
    FOREIGN KEY (manual_successor_approval_id) REFERENCES platform_publish_manual_successor_runs(approval_id),
    FOREIGN KEY (platform, account, asset_sha256) REFERENCES platform_publish_asset_claims(platform, account, asset_sha256)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_publish_manual_resume_authorizations (
    manual_successor_approval_id TEXT PRIMARY KEY,
    human_message_id_sha256 TEXT NOT NULL UNIQUE
      CHECK(length(human_message_id_sha256) = 64 AND human_message_id_sha256 NOT GLOB '*[^0-9a-f]*'),
    authorization_text_sha256 TEXT NOT NULL
      CHECK(length(authorization_text_sha256) = 64 AND authorization_text_sha256 NOT GLOB '*[^0-9a-f]*'),
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    session_binding_digest TEXT NOT NULL UNIQUE
      CHECK(length(session_binding_digest) = 64 AND session_binding_digest NOT GLOB '*[^0-9a-f]*'),
    authorized_at TEXT NOT NULL,
    authorization_mac TEXT NOT NULL CHECK(length(authorization_mac) = 64 AND authorization_mac NOT GLOB '*[^0-9a-f]*'),
    FOREIGN KEY (manual_successor_approval_id) REFERENCES platform_publish_manual_successor_runs(approval_id)
  ) STRICT;

  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_reconciliation_attestations_no_update
    BEFORE UPDATE ON platform_publish_manual_reconciliation_attestations BEGIN SELECT RAISE(ABORT, 'manual_reconciliation_attestations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_reconciliation_attestations_no_delete
    BEFORE DELETE ON platform_publish_manual_reconciliation_attestations BEGIN SELECT RAISE(ABORT, 'manual_reconciliation_attestations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_continuation_roots_no_update
    BEFORE UPDATE ON platform_publish_manual_continuation_roots BEGIN SELECT RAISE(ABORT, 'manual_continuation_roots_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_continuation_roots_no_delete
    BEFORE DELETE ON platform_publish_manual_continuation_roots BEGIN SELECT RAISE(ABORT, 'manual_continuation_roots_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_continuation_grants_no_update
    BEFORE UPDATE ON platform_publish_manual_continuation_grants BEGIN SELECT RAISE(ABORT, 'manual_continuation_grants_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_continuation_grants_no_delete
    BEFORE DELETE ON platform_publish_manual_continuation_grants BEGIN SELECT RAISE(ABORT, 'manual_continuation_grants_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_reconciliation_consumptions_no_update
    BEFORE UPDATE ON platform_publish_manual_reconciliation_consumptions BEGIN SELECT RAISE(ABORT, 'manual_reconciliation_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_reconciliation_consumptions_no_delete
    BEFORE DELETE ON platform_publish_manual_reconciliation_consumptions BEGIN SELECT RAISE(ABORT, 'manual_reconciliation_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_successor_runs_no_update
    BEFORE UPDATE ON platform_publish_manual_successor_runs BEGIN SELECT RAISE(ABORT, 'manual_successor_runs_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_successor_runs_no_delete
    BEFORE DELETE ON platform_publish_manual_successor_runs BEGIN SELECT RAISE(ABORT, 'manual_successor_runs_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_run_states_no_update
    BEFORE UPDATE ON platform_publish_manual_run_states BEGIN SELECT RAISE(ABORT, 'manual_run_states_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_run_states_no_delete
    BEFORE DELETE ON platform_publish_manual_run_states BEGIN SELECT RAISE(ABORT, 'manual_run_states_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_grant_consumptions_no_update
    BEFORE UPDATE ON platform_publish_manual_grant_consumptions BEGIN SELECT RAISE(ABORT, 'manual_grant_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_grant_consumptions_no_delete
    BEFORE DELETE ON platform_publish_manual_grant_consumptions BEGIN SELECT RAISE(ABORT, 'manual_grant_consumptions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_actions_no_update
    BEFORE UPDATE ON platform_publish_manual_actions BEGIN SELECT RAISE(ABORT, 'manual_actions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_actions_no_delete
    BEFORE DELETE ON platform_publish_manual_actions BEGIN SELECT RAISE(ABORT, 'manual_actions_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_action_states_no_update
    BEFORE UPDATE ON platform_publish_manual_action_states BEGIN SELECT RAISE(ABORT, 'manual_action_states_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_action_states_no_delete
    BEFORE DELETE ON platform_publish_manual_action_states BEGIN SELECT RAISE(ABORT, 'manual_action_states_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_external_operations_no_update
    BEFORE UPDATE ON platform_publish_manual_external_operations BEGIN SELECT RAISE(ABORT, 'manual_external_operations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_external_operations_no_delete
    BEFORE DELETE ON platform_publish_manual_external_operations BEGIN SELECT RAISE(ABORT, 'manual_external_operations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_operation_states_no_update
    BEFORE UPDATE ON platform_publish_manual_operation_states BEGIN SELECT RAISE(ABORT, 'manual_operation_states_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_operation_states_no_delete
    BEFORE DELETE ON platform_publish_manual_operation_states BEGIN SELECT RAISE(ABORT, 'manual_operation_states_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_claim_transfers_no_update
    BEFORE UPDATE ON platform_publish_manual_claim_transfers BEGIN SELECT RAISE(ABORT, 'manual_claim_transfers_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_claim_transfers_no_delete
    BEFORE DELETE ON platform_publish_manual_claim_transfers BEGIN SELECT RAISE(ABORT, 'manual_claim_transfers_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_resume_authorizations_no_update
    BEFORE UPDATE ON platform_publish_manual_resume_authorizations BEGIN SELECT RAISE(ABORT, 'manual_resume_authorizations_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_resume_authorizations_no_delete
    BEFORE DELETE ON platform_publish_manual_resume_authorizations BEGIN SELECT RAISE(ABORT, 'manual_resume_authorizations_append_only'); END;

  CREATE TRIGGER IF NOT EXISTS platform_publish_manual_successor_identity_guard
    BEFORE INSERT ON platform_publish_manual_successor_runs
    WHEN EXISTS (
      SELECT 1 FROM platform_publish_runs r
      WHERE r.approval_id=NEW.approval_id OR r.approval_record_digest=NEW.approval_record_digest
        OR r.approval_envelope_digest=NEW.approval_envelope_digest OR r.authorization_id=NEW.authorization_id
        OR r.nonce=NEW.nonce OR r.job_id=NEW.job_id OR r.job_digest=NEW.job_digest
        OR r.output_dir=NEW.output_dir OR r.session_call_id=NEW.session_call_id
    ) OR EXISTS (
      SELECT 1 FROM platform_publish_retry_successor_runs r
      WHERE r.approval_id=NEW.approval_id OR r.approval_record_digest=NEW.approval_record_digest
        OR r.approval_envelope_digest=NEW.approval_envelope_digest OR r.authorization_id=NEW.authorization_id
        OR r.nonce=NEW.nonce OR r.job_id=NEW.job_id OR r.job_digest=NEW.job_digest
        OR r.output_dir=NEW.output_dir OR r.session_call_id=NEW.session_call_id
    )
    BEGIN SELECT RAISE(ABORT, 'manual_successor_identity_conflict'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_primary_identity_guard_manual
    BEFORE INSERT ON platform_publish_runs
    WHEN EXISTS (
      SELECT 1 FROM platform_publish_manual_successor_runs r
      WHERE r.approval_id=NEW.approval_id OR r.approval_record_digest=NEW.approval_record_digest
        OR r.approval_envelope_digest=NEW.approval_envelope_digest OR r.authorization_id=NEW.authorization_id
        OR r.nonce=NEW.nonce OR r.job_id=NEW.job_id OR r.job_digest=NEW.job_digest
        OR r.output_dir=NEW.output_dir OR r.session_call_id=NEW.session_call_id
    )
    BEGIN SELECT RAISE(ABORT, 'primary_identity_conflict_with_manual'); END;
  CREATE TRIGGER IF NOT EXISTS platform_publish_retry_identity_guard_manual
    BEFORE INSERT ON platform_publish_retry_successor_runs
    WHEN EXISTS (
      SELECT 1 FROM platform_publish_manual_successor_runs r
      WHERE r.approval_id=NEW.approval_id OR r.approval_record_digest=NEW.approval_record_digest
        OR r.approval_envelope_digest=NEW.approval_envelope_digest OR r.authorization_id=NEW.authorization_id
        OR r.nonce=NEW.nonce OR r.job_id=NEW.job_id OR r.job_digest=NEW.job_digest
        OR r.output_dir=NEW.output_dir OR r.session_call_id=NEW.session_call_id
    )
    BEGIN SELECT RAISE(ABORT, 'retry_identity_conflict_with_manual'); END;
`;

const CREATOR_READ_STORAGE_CHANNELS = [
  CURRENT_SESSION_HUMAN_COMMAND_CHANNEL,
  LEGACY_ALLOWED_ONCE_CHANNEL,
  OFFLINE_TEST_CHANNEL
];

const CREATE_CREATOR_READ_ATTESTATIONS_SQL = `
  CREATE TABLE IF NOT EXISTS platform_creator_read_attestations (
    read_id TEXT PRIMARY KEY,
    package_id TEXT NOT NULL,
    manifest_digest TEXT NOT NULL,
    preflight_binding_digest TEXT NOT NULL,
    session_call_id TEXT NOT NULL UNIQUE,
    session_root_call_id TEXT NOT NULL,
    approval_channel TEXT NOT NULL CHECK(approval_channel IN (${quoteList(CREATOR_READ_STORAGE_CHANNELS)})),
    receipt_path TEXT NOT NULL UNIQUE,
    receipt_sha256 TEXT NOT NULL UNIQUE,
    observed_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_by_approval_id TEXT UNIQUE,
    consumed_at TEXT,
    attestation_mac TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
`;

const CREATE_ACCOUNT_CHECK_INTENTS_SQL = `
  CREATE TABLE IF NOT EXISTS platform_account_check_intents (
    intent_id TEXT PRIMARY KEY,
    intent_kind TEXT NOT NULL CHECK(intent_kind IN ('STANDALONE','COMPOUND_PUBLISH')),
    package_id TEXT NOT NULL,
    manifest_digest TEXT NOT NULL CHECK(length(manifest_digest) = 64 AND manifest_digest NOT GLOB '*[^0-9a-f]*'),
    session_root_call_id TEXT NOT NULL UNIQUE,
    human_message_id_sha256 TEXT NOT NULL CHECK(length(human_message_id_sha256) = 64 AND human_message_id_sha256 NOT GLOB '*[^0-9a-f]*'),
    turn INTEGER NOT NULL CHECK(turn >= 0),
    authorization_text_sha256 TEXT NOT NULL CHECK(length(authorization_text_sha256) = 64 AND authorization_text_sha256 NOT GLOB '*[^0-9a-f]*'),
    claimed_at TEXT NOT NULL,
    UNIQUE(package_id, manifest_digest, human_message_id_sha256, turn)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS platform_account_check_intents_no_update
    BEFORE UPDATE ON platform_account_check_intents BEGIN SELECT RAISE(ABORT, 'account_check_intents_append_only'); END;
  CREATE TRIGGER IF NOT EXISTS platform_account_check_intents_no_delete
    BEFORE DELETE ON platform_account_check_intents BEGIN SELECT RAISE(ABORT, 'account_check_intents_append_only'); END;
`;

function rollback(db) {
  try { db.exec("ROLLBACK"); } catch { /* transaction already closed */ }
}

function checkpointTransactionTime({
  checkpointExpiresAtMs = null,
  checkpointNow = null,
  nowMs,
  at
}) {
  if (checkpointExpiresAtMs === null && checkpointNow === null) return { nowMs, at };
  if (!Number.isSafeInteger(checkpointExpiresAtMs) || checkpointExpiresAtMs < 1 ||
      typeof checkpointNow !== "function") {
    throw new PlatformBridgeError(
      "LOGIN_CHECKPOINT_COMMIT_HANDLE_CLOCK_INVALID",
      "登录checkpoint原子消费缺少Host私有过期时刻或最新时钟",
      409
    );
  }
  const currentNowMs = checkpointNow();
  if (!Number.isSafeInteger(currentNowMs) || currentNowMs < nowMs) {
    throw new PlatformBridgeError(
      "LOGIN_CHECKPOINT_COMMIT_HANDLE_CLOCK_INVALID",
      "登录checkpoint原子消费的Host时钟无效或发生回退",
      409
    );
  }
  if (currentNowMs >= checkpointExpiresAtMs) {
    throw new PlatformBridgeError(
      "LOGIN_CHECKPOINT_COMMIT_HANDLE_EXPIRED",
      "登录checkpoint在取得Host账本写锁后已过期",
      409
    );
  }
  return { nowMs: currentNowMs, at: new Date(currentNowMs).toISOString() };
}

function leaseParts(lease) {
  if (!lease || typeof lease.token !== "string" || !Number.isInteger(lease.epoch) || lease.epoch < 1) {
    throw new PlatformBridgeError("CDP_LEASE_INVALID", "CDP lease token/epoch无效", 409);
  }
  return lease;
}

function newProcessSecurityState() {
  return { secret: randomBytes(32), consumed: new Set() };
}

function processSecurityState(path) {
  if (path === ":memory:") return newProcessSecurityState();
  let state = PROCESS_SECURITY_STATES.get(path);
  if (state === undefined) {
    state = newProcessSecurityState();
    PROCESS_SECURITY_STATES.set(path, state);
  }
  return state;
}

function attestationPayload(row) {
  return JSON.stringify([
    row.read_id, row.package_id, row.manifest_digest, row.preflight_binding_digest,
    row.session_call_id, row.session_root_call_id, row.approval_channel,
    row.receipt_path, row.receipt_sha256, row.observed_at, Number(row.expires_at),
    row.consumed_by_approval_id ?? null, row.consumed_at ?? null
  ]);
}

function retryGrantPayload(row) {
  return JSON.stringify([
    row.grant_id, row.root_id, Number(row.generation), row.recovery_read_id,
    row.source_approval_id, row.package_id, row.package_digest,
    row.source_snapshot_digest, row.recovery_decision, row.recovery_receipt_path,
    row.recovery_receipt_sha256, row.recovery_evidence_digest,
    row.authorization_command_digest, row.issuance_session_call_id,
    row.issuance_session_root_call_id, Number(row.recovery_depth),
    Number(row.reissue_budget), row.issued_at, Number(row.expires_at)
  ]);
}

function recoveryReadAttestationPayload(row) {
  return JSON.stringify([
    row.read_id, row.source_approval_id, row.package_id, row.package_digest,
    row.recovery_decision, row.recovery_receipt_path, row.recovery_receipt_sha256,
    row.recovery_evidence_digest, row.session_call_id, row.session_root_call_id,
    row.observed_at, Number(row.expires_at), row.created_at
  ]);
}

function recoveryReadConsumptionPayload(row) {
  return JSON.stringify([row.read_id, row.grant_id, row.consumed_at]);
}

function retryGrantConsumptionPayload(row) {
  return JSON.stringify([
    row.grant_id, row.root_id, row.source_approval_id, row.successor_approval_id, row.consumed_at
  ]);
}

function claimTransferPayload(row) {
  return JSON.stringify([
    row.grant_id, row.platform, row.source_approval_id, row.successor_approval_id,
    row.account, row.asset_sha256, row.source_claimed_at, row.transferred_at
  ]);
}

function retryResumeAuthorizationPayload(row) {
  return JSON.stringify([
    row.successor_approval_id, row.human_message_id_sha256,
    row.authorization_text_sha256, row.session_call_id,
    row.session_root_call_id, row.session_binding_digest, row.authorized_at
  ]);
}

function manualReconciliationAttestationPayload(row) {
  return JSON.stringify([
    row.read_id, row.source_approval_id, row.retry_successor_approval_id,
    row.retry_grant_id, row.package_id, row.package_digest,
    row.douyin_account, row.douyin_asset_sha256, row.lineage_snapshot_digest,
    row.reconciliation_decision, row.reconciliation_receipt_path,
    row.reconciliation_receipt_sha256, row.reconciliation_evidence_digest,
    row.session_call_id, row.session_root_call_id, row.observed_at,
    Number(row.expires_at), row.created_at
  ]);
}

function manualContinuationRootPayload(row) {
  return JSON.stringify([
    row.root_id, row.source_approval_id, row.retry_successor_approval_id,
    row.retry_root_id, row.retry_grant_id, row.package_id, row.package_digest,
    row.douyin_account, row.douyin_asset_sha256, row.lineage_snapshot_digest,
    Number(row.continuation_depth), Number(row.lineage_depth),
    Number(row.continuation_budget), Number(row.douyin_upload_budget),
    Number(row.douyin_submit_budget), Number(row.wechat_channels_upload_budget),
    Number(row.wechat_channels_submit_budget), Number(row.kuaishou_upload_budget),
    Number(row.kuaishou_submit_budget), Number(row.stop_on_any_uncertain), row.created_at
  ]);
}

function manualContinuationGrantPayload(row) {
  return JSON.stringify([
    row.grant_id, row.root_id, row.manual_read_id, row.source_approval_id,
    row.retry_successor_approval_id, row.retry_grant_id, row.package_id,
    row.package_digest, row.douyin_account, row.douyin_asset_sha256,
    row.lineage_snapshot_digest, row.reconciliation_decision,
    row.reconciliation_receipt_path, row.reconciliation_receipt_sha256,
    row.reconciliation_evidence_digest, row.authorization_command_digest,
    row.issuance_session_call_id, row.issuance_session_root_call_id,
    Number(row.continuation_depth), Number(row.lineage_depth),
    Number(row.continuation_budget), Number(row.douyin_upload_budget),
    Number(row.douyin_submit_budget), Number(row.wechat_channels_upload_budget),
    Number(row.wechat_channels_submit_budget), Number(row.kuaishou_upload_budget),
    Number(row.kuaishou_submit_budget), Number(row.stop_on_any_uncertain),
    row.issued_at, Number(row.expires_at)
  ]);
}

function manualReconciliationConsumptionPayload(row) {
  return JSON.stringify([
    row.read_id, row.root_id, row.grant_id, row.retry_successor_approval_id, row.consumed_at
  ]);
}

function manualSuccessorIdentityPayload(row) {
  return JSON.stringify([
    row.approval_id, row.approval_record_digest, row.approval_envelope_digest,
    row.authorization_id, row.nonce, row.job_id, row.job_digest,
    row.package_id, row.package_digest, row.output_dir, row.session_call_id,
    row.session_root_call_id, row.approval_channel, row.source_approval_id,
    row.retry_successor_approval_id, row.grant_id, row.created_at
  ]);
}

function manualRunStatePayload(row) {
  return JSON.stringify([
    row.approval_id, Number(row.sequence), row.state, row.current_platform ?? null,
    row.outcome_code ?? null, row.lease_owner ?? null,
    row.lease_epoch === null || row.lease_epoch === undefined ? null : Number(row.lease_epoch),
    row.recorded_at, row.previous_state_mac ?? null
  ]);
}

function manualGrantConsumptionPayload(row) {
  return JSON.stringify([
    row.grant_id, row.root_id, row.source_approval_id,
    row.retry_successor_approval_id, row.manual_successor_approval_id, row.consumed_at
  ]);
}

function manualActionPayload(row) {
  return JSON.stringify([
    row.approval_id, row.platform, row.account, row.asset_sha256,
    Number(row.initial_cumulative_upload_attempts),
    Number(row.initial_cumulative_submit_attempts), row.created_at
  ]);
}

function manualActionStatePayload(row) {
  return JSON.stringify([
    row.approval_id, row.platform, Number(row.sequence),
    Number(row.upload_attempts), Number(row.submit_attempts),
    Number(row.cumulative_upload_attempts), Number(row.cumulative_submit_attempts),
    row.state, row.upload_ref ?? null, row.submission_ref ?? null,
    row.management_status ?? null, row.management_evidence_summary ?? null,
    Number(row.final_publication_verified), row.outcome_code ?? null,
    row.diagnostic_code ?? null, row.diagnostic_stage ?? null,
    row.recorded_at, row.previous_state_mac ?? null
  ]);
}

function manualOperationPayload(row) {
  return JSON.stringify([
    row.approval_id, row.platform, row.phase, Number(row.attempt),
    Number(row.cumulative_attempt_ordinal), row.started_at
  ]);
}

function manualOperationStatePayload(row) {
  return JSON.stringify([
    Number(row.operation_id), Number(row.sequence), row.state,
    row.external_ref ?? null, row.outcome_code ?? null,
    row.recovery_receipt_path ?? null, row.recovery_receipt_sha256 ?? null,
    row.diagnostic_code ?? null, row.diagnostic_stage ?? null,
    row.finished_at ?? null, row.recorded_at, row.previous_state_mac ?? null
  ]);
}

function manualClaimTransferPayload(row) {
  return JSON.stringify([
    row.grant_id, row.retry_grant_id, row.platform, row.source_approval_id,
    row.retry_successor_approval_id, row.manual_successor_approval_id,
    row.account, row.asset_sha256, row.source_claimed_at,
    row.retry_transferred_at, row.manual_transferred_at
  ]);
}

function manualResumeAuthorizationPayload(row) {
  return JSON.stringify([
    row.manual_successor_approval_id, row.human_message_id_sha256,
    row.authorization_text_sha256, row.session_call_id,
    row.session_root_call_id, row.session_binding_digest, row.authorized_at
  ]);
}

function publicRetryGrant(row, active = true) {
  return {
    grantId: row.grant_id,
    sourceApprovalId: row.source_approval_id,
    packageId: row.package_id,
    packageDigest: row.package_digest,
    recoveryDecision: row.recovery_decision,
    recoveryReceiptPath: row.recovery_receipt_path,
    recoveryReceiptSha256: row.recovery_receipt_sha256,
    recoveryEvidenceDigest: row.recovery_evidence_digest,
    recoveryDepth: Number(row.recovery_depth),
    reissueBudget: Number(row.reissue_budget),
    authorizationCommandDigest: row.authorization_command_digest,
    issuanceSessionCallId: row.issuance_session_call_id,
    issuanceSessionRootCallId: row.issuance_session_root_call_id,
    issuedAt: row.issued_at,
    expiresAt: new Date(Number(row.expires_at)).toISOString(),
    active
  };
}

function publicManualContinuationGrant(row, retryGrant, active = true) {
  return {
    grantId: row.grant_id,
    rootId: row.root_id,
    sourceApprovalId: row.source_approval_id,
    retrySuccessorApprovalId: row.retry_successor_approval_id,
    packageId: row.package_id,
    packageDigest: row.package_digest,
    douyinAccount: row.douyin_account,
    douyinAssetSha256: row.douyin_asset_sha256,
    manualReadId: row.manual_read_id,
    reconciliationDecision: row.reconciliation_decision,
    reconciliationReceiptPath: row.reconciliation_receipt_path,
    reconciliationReceiptSha256: row.reconciliation_receipt_sha256,
    reconciliationEvidenceDigest: row.reconciliation_evidence_digest,
    continuationDepth: Number(row.continuation_depth),
    lineageDepth: Number(row.lineage_depth),
    continuationBudget: Number(row.continuation_budget),
    platformBudgets: {
      douyin: { upload: Number(row.douyin_upload_budget), submit: Number(row.douyin_submit_budget) },
      wechat_channels: { upload: Number(row.wechat_channels_upload_budget), submit: Number(row.wechat_channels_submit_budget) },
      kuaishou: { upload: Number(row.kuaishou_upload_budget), submit: Number(row.kuaishou_submit_budget) }
    },
    stopOnAnyUncertain: Number(row.stop_on_any_uncertain) === 1,
    retryBinding: {
      retryGrantId: retryGrant.grant_id,
      originalApprovalId: retryGrant.source_approval_id,
      recoveryReceiptPath: retryGrant.recovery_receipt_path,
      recoveryReceiptSha256: retryGrant.recovery_receipt_sha256,
      recoveryEvidenceDigest: retryGrant.recovery_evidence_digest,
      retryDepth: Number(retryGrant.recovery_depth)
    },
    authorizationCommandDigest: row.authorization_command_digest,
    issuanceSessionCallId: row.issuance_session_call_id,
    issuanceSessionRootCallId: row.issuance_session_root_call_id,
    issuedAt: row.issued_at,
    expiresAt: new Date(Number(row.expires_at)).toISOString(),
    active
  };
}

function normalizeRetryGrantReference(value) {
  const keys = [
    "grantId", "sourceApprovalId", "recoveryReceiptPath",
    "recoveryReceiptSha256", "recoveryEvidenceDigest"
  ];
  if (!isRecord(value) || Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new PlatformBridgeError("RETRY_GRANT_INVALID", "retryGrant引用字段不完整或包含额外字段", 409);
  }
  return {
    grantId: requireIdentifier(value.grantId, "retry grant id"),
    sourceApprovalId: requireIdentifier(value.sourceApprovalId, "prior approval id"),
    recoveryReceiptPath: validateWorkspaceReceiptPath(value.recoveryReceiptPath),
    recoveryReceiptSha256: requireHex64(value.recoveryReceiptSha256, "恢复回执sha256"),
    recoveryEvidenceDigest: requireHex64(value.recoveryEvidenceDigest, "恢复证据摘要")
  };
}

function normalizeManualContinuationGrantReference(value) {
  const keys = [
    "grantId", "sourceApprovalId", "retrySuccessorApprovalId",
    "reconciliationReceiptPath", "reconciliationReceiptSha256",
    "reconciliationEvidenceDigest"
  ];
  if (!isRecord(value) || Object.keys(value).length !== keys.length ||
      Object.keys(value).some((key) => !keys.includes(key))) {
    throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_INVALID", "manualContinuationGrant引用字段不完整或包含额外字段", 409);
  }
  return {
    grantId: requireIdentifier(value.grantId, "manual continuation grant id"),
    sourceApprovalId: requireIdentifier(value.sourceApprovalId, "original approval id"),
    retrySuccessorApprovalId: requireIdentifier(value.retrySuccessorApprovalId, "uncertain retry successor approval id"),
    reconciliationReceiptPath: validateWorkspaceReceiptPath(value.reconciliationReceiptPath),
    reconciliationReceiptSha256: requireHex64(value.reconciliationReceiptSha256, "人工对账回执sha256"),
    reconciliationEvidenceDigest: requireHex64(value.reconciliationEvidenceDigest, "人工对账证据摘要")
  };
}

function normalizeRetryResumeAuthorization(value) {
  const keys = [
    "humanMessageIdSha256", "authorizationTextSha256", "sessionCallId",
    "sessionRootCallId", "sessionBindingDigest"
  ];
  if (!isRecord(value) || Object.keys(value).length !== keys.length ||
      Object.keys(value).some((key) => !keys.includes(key))) {
    throw new PlatformBridgeError(
      "ZERO_ACTION_RESUME_AUTH_INVALID",
      "零动作恢复必须携带精确的当前turn人工发布命令Host绑定",
      409
    );
  }
  return {
    humanMessageIdSha256: requireHex64(value.humanMessageIdSha256, "人工消息ID摘要"),
    authorizationTextSha256: requireHex64(value.authorizationTextSha256, "人工发布原话摘要"),
    sessionCallId: requireIdentifier(value.sessionCallId, "resume session call id"),
    sessionRootCallId: requireIdentifier(value.sessionRootCallId, "resume session root call id"),
    sessionBindingDigest: requireHex64(value.sessionBindingDigest, "resume session binding digest")
  };
}

export class PlatformPublishLedger {
  constructor(path) {
    this.processSecurity = processSecurityState(path);
    this.attestationSecret = this.processSecurity.secret;
    this.db = new DatabaseSync(path);
    try {
      // Install the bounded SQLite wait before PRAGMAs that can briefly take a
      // schema/write lock. Concurrent Host workers must fail closed at the
      // resume transaction, not race or intermittently die during open.
      this.db.exec("PRAGMA busy_timeout = 5000");
      this.db.exec("PRAGMA foreign_keys = ON");
      this.db.exec("PRAGMA synchronous = FULL");
      if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");

      const priorObjects = this.db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name LIKE 'platform_%'
      `).all().map((row) => row.name);
      const hasMeta = priorObjects.includes("platform_publish_schema_meta");
      if (priorObjects.length > 0 && !hasMeta) {
        throw new PlatformBridgeError("LEDGER_SCHEMA_UNVERSIONED", "发现无版本旧发布账本，禁止自动迁移或复用", 409);
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS platform_publish_schema_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT;
        ${createPlatformPublishRunsSql()}
        ${CREATE_CREATOR_READ_ATTESTATIONS_SQL}
        ${CREATE_ACCOUNT_CHECK_INTENTS_SQL}
        CREATE TABLE IF NOT EXISTS platform_publish_actions (
          approval_id TEXT NOT NULL,
          platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
          upload_attempts INTEGER NOT NULL DEFAULT 0 CHECK(upload_attempts BETWEEN 0 AND 1),
          submit_attempts INTEGER NOT NULL DEFAULT 0 CHECK(submit_attempts BETWEEN 0 AND 1),
          state TEXT NOT NULL CHECK(state IN (${quoteList(ACTION_STATES)})),
          upload_ref TEXT,
          submission_ref TEXT,
          management_status TEXT CHECK(management_status IS NULL OR management_status IN (${quoteList(MANAGEMENT_STATUSES)})),
          management_evidence_summary TEXT,
          final_publication_verified INTEGER NOT NULL DEFAULT 0 CHECK(final_publication_verified = 0),
          outcome_code TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (approval_id, platform),
          FOREIGN KEY (approval_id) REFERENCES platform_publish_runs(approval_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS platform_publish_asset_claims (
          platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
          account TEXT NOT NULL,
          asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256) = 64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
          approval_id TEXT NOT NULL,
          package_id TEXT NOT NULL,
          claimed_at TEXT NOT NULL,
          PRIMARY KEY (platform, account, asset_sha256),
          UNIQUE (approval_id, platform),
          FOREIGN KEY (approval_id) REFERENCES platform_publish_runs(approval_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS platform_publish_external_operations (
          operation_id INTEGER PRIMARY KEY,
          approval_id TEXT NOT NULL,
          platform TEXT NOT NULL CHECK(platform IN (${quoteList(PLATFORMS)})),
          phase TEXT NOT NULL CHECK(phase IN ('UPLOAD','SUBMIT')),
          attempt INTEGER NOT NULL CHECK(attempt = 1),
          state TEXT NOT NULL CHECK(state IN (${quoteList(OPERATION_STATES)})),
          external_ref TEXT,
          outcome_code TEXT,
          recovery_receipt_path TEXT,
          recovery_receipt_sha256 TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          UNIQUE (approval_id, platform, phase),
          FOREIGN KEY (approval_id) REFERENCES platform_publish_runs(approval_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS platform_publish_events (
          event_id INTEGER PRIMARY KEY,
          approval_id TEXT,
          event_type TEXT NOT NULL,
          platform TEXT,
          phase TEXT,
          outcome_code TEXT,
          recorded_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS platform_cdp_global_lease (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
          owner TEXT NOT NULL,
          lease_token TEXT NOT NULL,
          fencing_epoch INTEGER NOT NULL CHECK(fencing_epoch >= 1),
          expires_at INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
      `);
      this.db.prepare("INSERT OR IGNORE INTO platform_publish_schema_meta(key, value) VALUES('schema_version', ?)").run(SCHEMA_VERSION);
      let version = this.db.prepare("SELECT value FROM platform_publish_schema_meta WHERE key = 'schema_version'").get()?.value;
      if (version === LEGACY_SCHEMA_VERSION) {
        this.db.exec(`
          BEGIN IMMEDIATE;
          ALTER TABLE platform_creator_read_attestations RENAME TO platform_creator_read_attestations_v6;
          ${CREATE_CREATOR_READ_ATTESTATIONS_SQL}
          INSERT INTO platform_creator_read_attestations(
            read_id, package_id, manifest_digest, preflight_binding_digest,
            session_call_id, session_root_call_id, approval_channel,
            receipt_path, receipt_sha256, observed_at, expires_at,
            consumed_by_approval_id, consumed_at, attestation_mac, created_at
          )
          SELECT
            read_id, package_id, manifest_digest, preflight_binding_digest,
            session_call_id, session_root_call_id, approval_channel,
            receipt_path, receipt_sha256, observed_at, expires_at,
            consumed_by_approval_id, consumed_at, attestation_mac, created_at
          FROM platform_creator_read_attestations_v6;
          DROP TABLE platform_creator_read_attestations_v6;
          UPDATE platform_publish_schema_meta SET value='${RETRY_SCHEMA_VERSION}' WHERE key='schema_version';
          COMMIT;
        `);
        version = RETRY_SCHEMA_VERSION;
      }
      if (version === RETRY_SCHEMA_VERSION) {
        this.db.exec(`
          BEGIN IMMEDIATE;
          ${CREATE_RETRY_GRANT_TABLES_SQL}
          UPDATE platform_publish_schema_meta SET value='${PREVIOUS_SCHEMA_VERSION}' WHERE key='schema_version';
          COMMIT;
        `);
        version = PREVIOUS_SCHEMA_VERSION;
      }
      if (version === PREVIOUS_SCHEMA_VERSION) {
        this.db.exec(`
          BEGIN IMMEDIATE;
          ${CREATE_MANUAL_CONTINUATION_TABLES_SQL}
          UPDATE platform_publish_schema_meta SET value='${ACCOUNT_CHECK_PREVIOUS_SCHEMA_VERSION}' WHERE key='schema_version';
          COMMIT;
        `);
        version = ACCOUNT_CHECK_PREVIOUS_SCHEMA_VERSION;
      }
      if (version === ACCOUNT_CHECK_PREVIOUS_SCHEMA_VERSION) {
        this.db.exec(`
          BEGIN IMMEDIATE;
          ${CREATE_ACCOUNT_CHECK_INTENTS_SQL}
          UPDATE platform_publish_schema_meta SET value='${SCHEMA_VERSION}' WHERE key='schema_version';
          COMMIT;
        `);
        version = SCHEMA_VERSION;
      }
      if (version !== SCHEMA_VERSION) throw new PlatformBridgeError("LEDGER_SCHEMA_MISMATCH", `发布账本schema=${version ?? "missing"}，期望${SCHEMA_VERSION}`, 409);
      this.db.exec(CREATE_RETRY_GRANT_TABLES_SQL);
      this.db.exec(CREATE_MANUAL_CONTINUATION_TABLES_SQL);
      this.db.exec(CREATE_ACCOUNT_CHECK_INTENTS_SQL);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  #event(approvalId, eventType, at, platform = null, phase = null, outcomeCode = null) {
    this.db.prepare(`
      INSERT INTO platform_publish_events(approval_id, event_type, platform, phase, outcome_code, recorded_at)
      VALUES(?, ?, ?, ?, ?, ?)
    `).run(approvalId, eventType, platform, phase, outcomeCode, at);
  }

  #attestationMac(row) {
    return createHmac("sha256", this.attestationSecret).update(attestationPayload(row)).digest("hex");
  }

  #assertAttestationMac(row) {
    const actual = typeof row?.attestation_mac === "string" && /^[0-9a-f]{64}$/.test(row.attestation_mac)
      ? Buffer.from(row.attestation_mac, "hex")
      : Buffer.alloc(0);
    const expected = Buffer.from(this.#attestationMac(row), "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new PlatformBridgeError("READ_ATTESTATION_MAC_INVALID", "creator-read Host证明不属于当前Host进程或已被篡改，必须重新只读预检", 409);
    }
  }

  #retryGrantMac(row) {
    return createHmac("sha256", this.attestationSecret).update(retryGrantPayload(row)).digest("hex");
  }

  #recoveryReadAttestationMac(row) {
    return createHmac("sha256", this.attestationSecret).update(recoveryReadAttestationPayload(row)).digest("hex");
  }

  #recoveryReadConsumptionMac(row) {
    return createHmac("sha256", this.attestationSecret).update(recoveryReadConsumptionPayload(row)).digest("hex");
  }

  #retryConsumptionMac(row) {
    return createHmac("sha256", this.attestationSecret).update(retryGrantConsumptionPayload(row)).digest("hex");
  }

  #claimTransferMac(row) {
    return createHmac("sha256", this.attestationSecret).update(claimTransferPayload(row)).digest("hex");
  }

  #retryResumeAuthorizationMac(row) {
    return createHmac("sha256", this.attestationSecret).update(retryResumeAuthorizationPayload(row)).digest("hex");
  }

  #manualReconciliationAttestationMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualReconciliationAttestationPayload(row)).digest("hex");
  }

  #manualContinuationRootMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualContinuationRootPayload(row)).digest("hex");
  }

  #manualContinuationGrantMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualContinuationGrantPayload(row)).digest("hex");
  }

  #manualReconciliationConsumptionMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualReconciliationConsumptionPayload(row)).digest("hex");
  }

  #manualSuccessorIdentityMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualSuccessorIdentityPayload(row)).digest("hex");
  }

  #manualRunStateMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualRunStatePayload(row)).digest("hex");
  }

  #manualGrantConsumptionMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualGrantConsumptionPayload(row)).digest("hex");
  }

  #manualActionMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualActionPayload(row)).digest("hex");
  }

  #manualActionStateMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualActionStatePayload(row)).digest("hex");
  }

  #manualOperationMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualOperationPayload(row)).digest("hex");
  }

  #manualOperationStateMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualOperationStatePayload(row)).digest("hex");
  }

  #manualClaimTransferMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualClaimTransferPayload(row)).digest("hex");
  }

  #manualResumeAuthorizationMac(row) {
    return createHmac("sha256", this.attestationSecret).update(manualResumeAuthorizationPayload(row)).digest("hex");
  }

  #assertMac(actualHex, expectedHex, code, message) {
    const actual = typeof actualHex === "string" && HEX64.test(actualHex) ? Buffer.from(actualHex, "hex") : Buffer.alloc(0);
    const expected = Buffer.from(expectedHex, "hex");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new PlatformBridgeError(code, message, 409);
    }
  }

  #assertRetryGrantMac(row) {
    this.#assertMac(
      row?.grant_mac,
      this.#retryGrantMac(row),
      "RETRY_GRANT_MAC_INVALID",
      "一次性恢复许可不属于当前Host进程或已被篡改，禁止恢复发布"
    );
  }

  #retryRootForSource(sourceApprovalId, packageId, packageDigest) {
    return this.db.prepare(`
      SELECT * FROM platform_publish_retry_roots
      WHERE source_approval_id=? AND package_id=? AND package_digest=?
    `).get(sourceApprovalId, packageId, packageDigest) ?? null;
  }

  #assertRetryRoot(row, source) {
    const expectedRootId = retryRootId(
      source.run.approval_id,
      source.run.package_id,
      source.run.package_digest
    );
    if (!row || row.root_id !== expectedRootId || row.source_approval_id !== source.run.approval_id ||
        row.package_id !== source.run.package_id || row.package_digest !== source.run.package_digest ||
        row.source_snapshot_digest !== source.snapshotDigest || Number(row.recovery_depth) !== 1 ||
        Number(row.retry_budget) !== 1) {
      throw new PlatformBridgeError(
        "RETRY_ROOT_TAMPERED",
        "一次性恢复root与旧run/package/事实快照不一致",
        409
      );
    }
    return row;
  }

  #latestRetryGrant(rootId) {
    return this.db.prepare(`
      SELECT * FROM platform_publish_retry_grants
      WHERE root_id=? ORDER BY generation DESC LIMIT 1
    `).get(rootId) ?? null;
  }

  #isCurrentProcessGrant(row, nowMs) {
    if (!row || Number(row.expires_at) <= nowMs) return false;
    try {
      this.#assertRetryGrantMac(row);
      const recoveryAttestation = this.db.prepare(`
        SELECT * FROM platform_publish_recovery_read_attestations WHERE read_id=?
      `).get(row.recovery_read_id);
      if (!recoveryAttestation || Number(recoveryAttestation.expires_at) <= nowMs) return false;
      this.#assertMac(
        recoveryAttestation.attestation_mac,
        this.#recoveryReadAttestationMac(recoveryAttestation),
        "RECOVERY_READ_ATTESTATION_MAC_INVALID",
        "恢复只读Host证明不属于当前Host进程或已被篡改，必须重新只读核验"
      );
      const recoveryConsumption = this.db.prepare(`
        SELECT * FROM platform_publish_recovery_read_consumptions
        WHERE read_id=? AND grant_id=?
      `).get(row.recovery_read_id, row.grant_id);
      if (!recoveryConsumption) return false;
      this.#assertMac(
        recoveryConsumption.consumption_mac,
        this.#recoveryReadConsumptionMac(recoveryConsumption),
        "RECOVERY_READ_CONSUMPTION_MAC_INVALID",
        "恢复只读Host证明消费记录已被篡改"
      );
      return true;
    } catch (error) {
      if (error instanceof PlatformBridgeError && [
        "RETRY_GRANT_MAC_INVALID",
        "RECOVERY_READ_ATTESTATION_MAC_INVALID",
        "RECOVERY_READ_CONSUMPTION_MAC_INVALID"
      ].includes(error.code)) return false;
      throw error;
    }
  }

  #sourceRetryEligibility(sourceApprovalId, packageId, packageDigest, { allowExistingSuccessor = false } = {}) {
    const run = this.db.prepare(`
      SELECT approval_id, approval_record_digest, approval_envelope_digest, authorization_id, nonce,
        job_id, job_digest, package_id, package_digest, output_dir, session_call_id,
        session_root_call_id, approval_channel, state, current_platform, outcome_code,
        lease_owner, lease_epoch, created_at, updated_at
      FROM platform_publish_runs WHERE approval_id=?
    `).get(sourceApprovalId);
    if (!run || run.package_id !== packageId || run.package_digest !== packageDigest ||
        run.state !== "UNCERTAIN_NO_SUBMISSION" || run.current_platform !== "douyin") {
      throw new PlatformBridgeError("RETRY_GRANT_SOURCE_INELIGIBLE", "旧run不是绑定package的抖音上传不确定终态", 409);
    }
    const actions = this.db.prepare(`
      SELECT approval_id, platform, upload_attempts, submit_attempts, state, upload_ref,
        submission_ref, management_status, management_evidence_summary,
        final_publication_verified, outcome_code, updated_at
      FROM platform_publish_actions WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(sourceApprovalId);
    const douyin = actions.find((row) => row.platform === "douyin");
    const untouched = actions.filter((row) => row.platform !== "douyin");
    const commonEmpty = (row) => row.upload_ref === null && row.submission_ref === null &&
      row.management_status === null && row.management_evidence_summary === null && row.final_publication_verified === 0;
    if (actions.length !== PLATFORMS.length || new Set(actions.map((row) => row.platform)).size !== PLATFORMS.length ||
        !douyin || douyin.upload_attempts !== 1 || douyin.submit_attempts !== 0 || douyin.state !== "UPLOAD_UNCERTAIN" ||
        !commonEmpty(douyin) || untouched.length !== 2 || untouched.some((row) =>
          row.upload_attempts !== 0 || row.submit_attempts !== 0 || row.state !== "NOT_ATTEMPTED_PARTIAL_STOP" || !commonEmpty(row)
        )) {
      throw new PlatformBridgeError("RETRY_GRANT_SOURCE_INELIGIBLE", "旧action不满足唯一抖音UPLOAD_UNCERTAIN且其余平台零尝试", 409);
    }
    const operations = this.db.prepare(`
      SELECT operation_id, approval_id, platform, phase, attempt, state, external_ref,
        outcome_code, recovery_receipt_path, recovery_receipt_sha256, started_at, finished_at
      FROM platform_publish_external_operations WHERE approval_id=? ORDER BY operation_id
    `).all(sourceApprovalId);
    if (operations.length !== 1 || operations[0].platform !== "douyin" || operations[0].phase !== "UPLOAD" ||
        operations[0].attempt !== 1 || operations[0].state !== "UNCERTAIN" || operations[0].external_ref !== null) {
      throw new PlatformBridgeError("RETRY_GRANT_SOURCE_INELIGIBLE", "旧operation不满足唯一douyin UPLOAD attempt=1 UNCERTAIN", 409);
    }
    const claims = this.db.prepare(`
      SELECT platform, account, asset_sha256, approval_id, package_id, claimed_at
      FROM platform_publish_asset_claims WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(sourceApprovalId);
    if (claims.length !== PLATFORMS.length || new Set(claims.map((row) => row.platform)).size !== PLATFORMS.length ||
        claims.some((row) => row.package_id !== packageId || row.approval_id !== sourceApprovalId)) {
      throw new PlatformBridgeError("RETRY_GRANT_SOURCE_INELIGIBLE", "旧run缺少精确三平台Host资产claim", 409);
    }
    if (!allowExistingSuccessor && this.db.prepare("SELECT 1 AS found FROM platform_publish_retry_successor_runs WHERE source_approval_id=?").get(sourceApprovalId)) {
      throw new PlatformBridgeError("RETRY_GRANT_REISSUE_FORBIDDEN", "旧run已存在恢复后继，禁止第二次恢复", 409);
    }
    return {
      run,
      actions,
      operations,
      claims,
      snapshotDigest: sha256Json({ run, actions, operations, claims })
    };
  }

  #manualContinuationEligibility({
    retrySuccessorApprovalId, sourceApprovalId, packageId, packageDigest, douyinAccount
  }) {
    requireIdentifier(retrySuccessorApprovalId, "uncertain retry successor approval id");
    requireIdentifier(sourceApprovalId, "original approval id");
    requireIdentifier(packageId, "package id");
    requireHex64(packageDigest, "package digest");
    requireIdentifier(douyinAccount, "douyin account");
    const retryRun = this.db.prepare(`
      SELECT * FROM platform_publish_retry_successor_runs WHERE approval_id=?
    `).get(retrySuccessorApprovalId);
    if (!retryRun || retryRun.source_approval_id !== sourceApprovalId ||
        retryRun.package_id !== packageId || retryRun.package_digest !== packageDigest ||
        retryRun.state !== "UNCERTAIN_NO_SUBMISSION" || retryRun.current_platform !== "douyin") {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_SOURCE_INELIGIBLE",
        "仅允许绑定package且二次抖音上传不确定的depth1恢复后继进入人工裁决续发",
        409
      );
    }
    const retryActions = this.db.prepare(`
      SELECT * FROM platform_publish_retry_actions WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(retrySuccessorApprovalId);
    const douyin = retryActions.find((row) => row.platform === "douyin");
    const untouched = retryActions.filter((row) => row.platform !== "douyin");
    const emptyRemote = (row) => row && row.upload_ref === null && row.submission_ref === null &&
      row.management_status === null && row.management_evidence_summary === null &&
      row.final_publication_verified === 0;
    if (retryActions.length !== PLATFORMS.length ||
        new Set(retryActions.map((row) => row.platform)).size !== PLATFORMS.length ||
        !douyin || douyin.upload_attempts !== 1 || douyin.submit_attempts !== 0 ||
        douyin.state !== "UPLOAD_UNCERTAIN" || !emptyRemote(douyin) ||
        untouched.length !== 2 || untouched.some((row) =>
          row.upload_attempts !== 0 || row.submit_attempts !== 0 ||
          row.state !== "NOT_ATTEMPTED_PARTIAL_STOP" || !emptyRemote(row)
        )) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_SOURCE_INELIGIBLE",
        "depth1恢复后继必须恰为抖音UPLOAD attempt=1 UNCERTAIN且视频号/快手零尝试",
        409
      );
    }
    const retryOperations = this.db.prepare(`
      SELECT * FROM platform_publish_retry_external_operations
      WHERE approval_id=? ORDER BY operation_id
    `).all(retrySuccessorApprovalId);
    if (retryOperations.length !== 1 || retryOperations[0].platform !== "douyin" ||
        retryOperations[0].phase !== "UPLOAD" || retryOperations[0].attempt !== 1 ||
        retryOperations[0].state !== "UNCERTAIN" || retryOperations[0].external_ref !== null ||
        typeof retryOperations[0].outcome_code !== "string" || retryOperations[0].outcome_code.length < 1 ||
        retryOperations[0].outcome_code !== retryRun.outcome_code ||
        retryOperations[0].outcome_code !== douyin.outcome_code) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_SOURCE_INELIGIBLE",
        "depth1恢复后继必须只有一条抖音UPLOAD attempt=1 UNCERTAIN operation",
        409
      );
    }
    const retryGrant = this.db.prepare(`
      SELECT * FROM platform_publish_retry_grants WHERE grant_id=?
    `).get(retryRun.grant_id);
    const retryConsumption = retryGrant ? this.db.prepare(`
      SELECT * FROM platform_publish_retry_grant_consumptions
      WHERE grant_id=? AND successor_approval_id=?
    `).get(retryGrant.grant_id, retrySuccessorApprovalId) : null;
    const retryRoot = retryGrant ? this.db.prepare(`
      SELECT * FROM platform_publish_retry_roots WHERE root_id=?
    `).get(retryGrant.root_id) : null;
    const source = this.#sourceRetryEligibility(
      sourceApprovalId, packageId, packageDigest, { allowExistingSuccessor: true }
    );
    if (!retryGrant || !retryConsumption || !retryRoot ||
        retryGrant.source_approval_id !== sourceApprovalId ||
        retryGrant.package_id !== packageId || retryGrant.package_digest !== packageDigest ||
        retryGrant.recovery_decision !== "NO_VISIBLE_REMOTE_RESULT" ||
        Number(retryGrant.recovery_depth) !== 1 || Number(retryGrant.reissue_budget) !== 1 ||
        retryRoot.root_id !== retryConsumption.root_id ||
        retryRoot.source_approval_id !== sourceApprovalId ||
        retryRoot.package_id !== packageId || retryRoot.package_digest !== packageDigest ||
        retryRoot.source_snapshot_digest !== source.snapshotDigest ||
        Number(retryRoot.recovery_depth) !== 1 || Number(retryRoot.retry_budget) !== 1 ||
        retryConsumption.source_approval_id !== sourceApprovalId) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_LINEAGE_INVALID",
        "primary→depth1 root/grant/consumption/retry successor谱系不完整或被篡改",
        409
      );
    }
    const transfers = this.db.prepare(`
      SELECT * FROM platform_publish_claim_transfers WHERE successor_approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(retrySuccessorApprovalId);
    if (transfers.length !== PLATFORMS.length ||
        new Set(transfers.map((row) => row.platform)).size !== PLATFORMS.length ||
        PLATFORMS.some((platform) => {
          const claim = source.claims.find((row) => row.platform === platform);
          const transfer = transfers.find((row) => row.platform === platform);
          return !claim || !transfer || transfer.grant_id !== retryGrant.grant_id ||
            transfer.source_approval_id !== sourceApprovalId ||
            transfer.successor_approval_id !== retrySuccessorApprovalId ||
            transfer.account !== claim.account || transfer.asset_sha256 !== claim.asset_sha256 ||
            transfer.source_claimed_at !== claim.claimed_at;
        })) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CLAIM_LINEAGE_INVALID",
        "人工裁决续发缺少完整且逐字段一致的第一段三平台claim transfers",
        409
      );
    }
    const douyinTransfer = transfers.find((row) => row.platform === "douyin");
    if (douyinTransfer.account !== douyinAccount) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_ACCOUNT_MISMATCH",
        "人工裁决续发绑定的稳定抖音号与旧Host claim不一致",
        409
      );
    }
    return {
      source, retryRun, retryActions, retryOperations, retryRoot, retryGrant,
      retryConsumption, transfers, douyinTransfer,
      lineageSnapshotDigest: sha256Json({
        source: { run: source.run, actions: source.actions, operations: source.operations, claims: source.claims },
        retry: { run: retryRun, actions: retryActions, operations: retryOperations },
        retryRoot, retryGrant, retryConsumption, transfers
      })
    };
  }

  #assertManualContinuationRoot(row, lineage) {
    const expectedRootId = manualContinuationRootId({
      sourceApprovalId: lineage.source.run.approval_id,
      retrySuccessorApprovalId: lineage.retryRun.approval_id,
      retryRootId: lineage.retryRoot.root_id,
      retryGrantId: lineage.retryGrant.grant_id,
      packageId: lineage.retryRun.package_id,
      packageDigest: lineage.retryRun.package_digest,
      douyinAccount: lineage.douyinTransfer.account,
      douyinAssetSha256: lineage.douyinTransfer.asset_sha256
    });
    if (!row || row.root_id !== expectedRootId ||
        row.source_approval_id !== lineage.source.run.approval_id ||
        row.retry_successor_approval_id !== lineage.retryRun.approval_id ||
        row.retry_root_id !== lineage.retryRoot.root_id ||
        row.retry_grant_id !== lineage.retryGrant.grant_id ||
        row.package_id !== lineage.retryRun.package_id ||
        row.package_digest !== lineage.retryRun.package_digest ||
        row.douyin_account !== lineage.douyinTransfer.account ||
        row.douyin_asset_sha256 !== lineage.douyinTransfer.asset_sha256 ||
        row.lineage_snapshot_digest !== lineage.lineageSnapshotDigest ||
        Number(row.continuation_depth) !== 1 || Number(row.lineage_depth) !== 2 ||
        Number(row.continuation_budget) !== 1 || Number(row.douyin_upload_budget) !== 1 ||
        Number(row.douyin_submit_budget) !== 1 || Number(row.wechat_channels_upload_budget) !== 1 ||
        Number(row.wechat_channels_submit_budget) !== 1 || Number(row.kuaishou_upload_budget) !== 1 ||
        Number(row.kuaishou_submit_budget) !== 1 || Number(row.stop_on_any_uncertain) !== 1) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_ROOT_TAMPERED",
        "人工裁决续发root与package/account/depth1谱系或固定预算不一致",
        409
      );
    }
    this.#assertMac(
      row.root_mac,
      this.#manualContinuationRootMac(row),
      "MANUAL_CONTINUATION_ROOT_MAC_INVALID",
      "人工裁决续发root不属于当前Host进程或已被篡改"
    );
    return row;
  }

  #isCurrentProcessManualContinuationGrant(row, root, nowMs) {
    if (!row || Number(row.expires_at) <= nowMs) return false;
    try {
      this.#assertMac(
        row.grant_mac,
        this.#manualContinuationGrantMac(row),
        "MANUAL_CONTINUATION_GRANT_MAC_INVALID",
        "人工裁决续发许可不属于当前Host进程或已被篡改"
      );
      if (row.root_id !== root.root_id || row.source_approval_id !== root.source_approval_id ||
          row.retry_successor_approval_id !== root.retry_successor_approval_id ||
          row.retry_grant_id !== root.retry_grant_id || row.package_id !== root.package_id ||
          row.package_digest !== root.package_digest || row.douyin_account !== root.douyin_account ||
          row.douyin_asset_sha256 !== root.douyin_asset_sha256 ||
          row.lineage_snapshot_digest !== root.lineage_snapshot_digest ||
          Number(row.continuation_depth) !== 1 || Number(row.lineage_depth) !== 2 ||
          Number(row.continuation_budget) !== 1 || Number(row.stop_on_any_uncertain) !== 1) return false;
      const attestation = this.db.prepare(`
        SELECT * FROM platform_publish_manual_reconciliation_attestations WHERE read_id=?
      `).get(row.manual_read_id);
      if (!attestation || Number(attestation.expires_at) <= nowMs) return false;
      this.#assertMac(
        attestation.attestation_mac,
        this.#manualReconciliationAttestationMac(attestation),
        "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID",
        "人工对账Host证明不属于当前Host进程或已被篡改"
      );
      if (attestation.session_root_call_id !== row.issuance_session_root_call_id) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_CURRENT_TURN_ROOT_MISMATCH",
          "人工对账与内部续发grant必须来自同一条当前turn发布命令",
          409
        );
      }
      const consumption = this.db.prepare(`
        SELECT * FROM platform_publish_manual_reconciliation_consumptions
        WHERE read_id=? AND root_id=? AND grant_id=?
      `).get(row.manual_read_id, row.root_id, row.grant_id);
      if (!consumption) return false;
      this.#assertMac(
        consumption.consumption_mac,
        this.#manualReconciliationConsumptionMac(consumption),
        "MANUAL_RECONCILIATION_CONSUMPTION_MAC_INVALID",
        "人工对账Host证明消费记录已被篡改"
      );
      return true;
    } catch (error) {
      if (error instanceof PlatformBridgeError && [
        "MANUAL_CONTINUATION_GRANT_MAC_INVALID",
        "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID",
        "MANUAL_RECONCILIATION_CONSUMPTION_MAC_INVALID"
      ].includes(error.code)) return false;
      throw error;
    }
  }

  #tablesForApproval(approvalId) {
    const primary = this.db.prepare("SELECT 1 AS found FROM platform_publish_runs WHERE approval_id=?").get(approvalId)?.found === 1;
    const retry = this.db.prepare("SELECT 1 AS found FROM platform_publish_retry_successor_runs WHERE approval_id=?").get(approvalId)?.found === 1;
    const manual = this.db.prepare("SELECT 1 AS found FROM platform_publish_manual_successor_runs WHERE approval_id=?").get(approvalId)?.found === 1;
    if (Number(primary) + Number(retry) + Number(manual) > 1) {
      throw new PlatformBridgeError("LEDGER_IDENTITY_CONFLICT", "approval同时存在于普通、恢复或人工裁决续发run分区", 500);
    }
    if (manual) {
      return {
        runs: "platform_publish_manual_successor_runs",
        actions: "platform_publish_manual_actions",
        operations: "platform_publish_manual_external_operations",
        retry: false,
        manual: true
      };
    }
    return retry
      ? { runs: "platform_publish_retry_successor_runs", actions: "platform_publish_retry_actions", operations: "platform_publish_retry_external_operations", retry: true, manual: false }
      : { runs: "platform_publish_runs", actions: "platform_publish_actions", operations: "platform_publish_external_operations", retry: false, manual: false };
  }

  #leaseAvailable(nowMs) {
    const lease = this.db.prepare("SELECT expires_at FROM platform_cdp_global_lease WHERE singleton = 1").get();
    if (lease && lease.expires_at > nowMs) {
      throw new PlatformBridgeError("CDP_LEASE_BUSY", "全局CDP会话正被另一个安全任务占用", 409);
    }
  }

  #replaceLease(owner, nowMs, leaseMs, at) {
    const previous = this.db.prepare("SELECT fencing_epoch FROM platform_cdp_global_lease WHERE singleton = 1").get();
    const lease = { token: randomUUID(), epoch: Number(previous?.fencing_epoch ?? 0) + 1 };
    this.db.prepare(`
      INSERT INTO platform_cdp_global_lease(singleton, owner, lease_token, fencing_epoch, expires_at, updated_at)
      VALUES(1, ?, ?, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET owner=excluded.owner, lease_token=excluded.lease_token,
        fencing_epoch=excluded.fencing_epoch, expires_at=excluded.expires_at, updated_at=excluded.updated_at
    `).run(owner, lease.token, lease.epoch, nowMs + leaseMs, at);
    return lease;
  }

  #assertLease(owner, lease, nowMs) {
    leaseParts(lease);
    const row = this.db.prepare(`
      SELECT 1 AS ok FROM platform_cdp_global_lease
      WHERE singleton = 1 AND owner = ? AND lease_token = ? AND fencing_epoch = ? AND expires_at > ?
    `).get(owner, lease.token, lease.epoch, nowMs);
    if (!row) throw new PlatformBridgeError("CDP_LEASE_LOST", "全局CDP lease已过期或fencing token失效，禁止继续外部动作", 409);
  }

  #manualLatestRunState(approvalId) {
    return this.db.prepare(`
      SELECT * FROM platform_publish_manual_run_states
      WHERE approval_id=? ORDER BY sequence DESC LIMIT 1
    `).get(approvalId) ?? null;
  }

  #manualLatestActionState(approvalId, platform) {
    return this.db.prepare(`
      SELECT * FROM platform_publish_manual_action_states
      WHERE approval_id=? AND platform=? ORDER BY sequence DESC LIMIT 1
    `).get(approvalId, platform) ?? null;
  }

  #manualLatestOperationState(operationId) {
    return this.db.prepare(`
      SELECT * FROM platform_publish_manual_operation_states
      WHERE operation_id=? ORDER BY sequence DESC LIMIT 1
    `).get(operationId) ?? null;
  }

  #insertManualRunState({
    approvalId, state, currentPlatform = null, outcomeCode = null,
    leaseOwner = null, leaseEpoch = null, at
  }) {
    const previous = this.#manualLatestRunState(approvalId);
    const row = {
      approval_id: approvalId,
      sequence: Number(previous?.sequence ?? 0) + 1,
      state,
      current_platform: currentPlatform,
      outcome_code: outcomeCode,
      lease_owner: leaseOwner,
      lease_epoch: leaseEpoch,
      recorded_at: at,
      previous_state_mac: previous?.state_mac ?? null
    };
    const mac = this.#manualRunStateMac(row);
    this.db.prepare(`
      INSERT INTO platform_publish_manual_run_states(
        approval_id, sequence, state, current_platform, outcome_code,
        lease_owner, lease_epoch, recorded_at, previous_state_mac, state_mac
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.approval_id, row.sequence, row.state, row.current_platform,
      row.outcome_code, row.lease_owner, row.lease_epoch, row.recorded_at,
      row.previous_state_mac, mac
    );
    return { ...row, state_mac: mac };
  }

  #insertManualActionState({
    approvalId, platform, uploadAttempts, submitAttempts,
    cumulativeUploadAttempts, cumulativeSubmitAttempts, state,
    uploadRef = null, submissionRef = null, managementStatus = null,
    managementEvidenceSummary = null, outcomeCode = null,
    diagnosticCode = null, diagnosticStage = null, at
  }) {
    const previous = this.#manualLatestActionState(approvalId, platform);
    const row = {
      approval_id: approvalId,
      platform,
      sequence: Number(previous?.sequence ?? 0) + 1,
      upload_attempts: uploadAttempts,
      submit_attempts: submitAttempts,
      cumulative_upload_attempts: cumulativeUploadAttempts,
      cumulative_submit_attempts: cumulativeSubmitAttempts,
      state,
      upload_ref: uploadRef,
      submission_ref: submissionRef,
      management_status: managementStatus,
      management_evidence_summary: managementEvidenceSummary,
      final_publication_verified: 0,
      outcome_code: outcomeCode,
      diagnostic_code: diagnosticCode,
      diagnostic_stage: diagnosticStage,
      recorded_at: at,
      previous_state_mac: previous?.state_mac ?? null
    };
    const mac = this.#manualActionStateMac(row);
    this.db.prepare(`
      INSERT INTO platform_publish_manual_action_states(
        approval_id, platform, sequence, upload_attempts, submit_attempts,
        cumulative_upload_attempts, cumulative_submit_attempts, state,
        upload_ref, submission_ref, management_status,
        management_evidence_summary, final_publication_verified,
        outcome_code, diagnostic_code, diagnostic_stage, recorded_at,
        previous_state_mac, state_mac
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
    `).run(
      row.approval_id, row.platform, row.sequence, row.upload_attempts,
      row.submit_attempts, row.cumulative_upload_attempts,
      row.cumulative_submit_attempts, row.state, row.upload_ref,
      row.submission_ref, row.management_status,
      row.management_evidence_summary, row.outcome_code,
      row.diagnostic_code, row.diagnostic_stage, row.recorded_at,
      row.previous_state_mac, mac
    );
    return { ...row, state_mac: mac };
  }

  #insertManualOperation({ approvalId, platform, phase, cumulativeAttemptOrdinal, at }) {
    const row = {
      approval_id: approvalId,
      platform,
      phase,
      attempt: 1,
      cumulative_attempt_ordinal: cumulativeAttemptOrdinal,
      started_at: at
    };
    const mac = this.#manualOperationMac(row);
    const result = this.db.prepare(`
      INSERT INTO platform_publish_manual_external_operations(
        approval_id, platform, phase, attempt, cumulative_attempt_ordinal,
        started_at, operation_mac
      ) VALUES(?, ?, ?, 1, ?, ?, ?)
    `).run(
      row.approval_id, row.platform, row.phase,
      row.cumulative_attempt_ordinal, row.started_at, mac
    );
    return { ...row, operation_id: Number(result.lastInsertRowid), operation_mac: mac };
  }

  #insertManualOperationState({
    operationId, state, externalRef = null, outcomeCode = null,
    recoveryReceiptPath = null, recoveryReceiptSha256 = null,
    diagnosticCode = null, diagnosticStage = null, finishedAt = null, at
  }) {
    const previous = this.#manualLatestOperationState(operationId);
    const row = {
      operation_id: operationId,
      sequence: Number(previous?.sequence ?? 0) + 1,
      state,
      external_ref: externalRef,
      outcome_code: outcomeCode,
      recovery_receipt_path: recoveryReceiptPath,
      recovery_receipt_sha256: recoveryReceiptSha256,
      diagnostic_code: diagnosticCode,
      diagnostic_stage: diagnosticStage,
      finished_at: finishedAt,
      recorded_at: at,
      previous_state_mac: previous?.state_mac ?? null
    };
    const mac = this.#manualOperationStateMac(row);
    this.db.prepare(`
      INSERT INTO platform_publish_manual_operation_states(
        operation_id, sequence, state, external_ref, outcome_code,
        recovery_receipt_path, recovery_receipt_sha256, diagnostic_code,
        diagnostic_stage, finished_at, recorded_at, previous_state_mac, state_mac
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.operation_id, row.sequence, row.state, row.external_ref,
      row.outcome_code, row.recovery_receipt_path,
      row.recovery_receipt_sha256, row.diagnostic_code,
      row.diagnostic_stage, row.finished_at, row.recorded_at,
      row.previous_state_mac, mac
    );
    return { ...row, state_mac: mac };
  }

  #manualComposedRun(approvalId) {
    const identity = this.db.prepare(`
      SELECT * FROM platform_publish_manual_successor_runs WHERE approval_id=?
    `).get(approvalId);
    if (!identity) return null;
    const state = this.#manualLatestRunState(approvalId);
    if (!state) throw new PlatformBridgeError("LEDGER_STATE", "manual successor缺少run state fact", 500);
    return {
      ...identity,
      state: state.state,
      current_platform: state.current_platform,
      outcome_code: state.outcome_code,
      lease_owner: state.lease_owner,
      lease_epoch: state.lease_epoch,
      updated_at: state.recorded_at
    };
  }

  #manualComposedActions(approvalId) {
    const actions = this.db.prepare(`
      SELECT * FROM platform_publish_manual_actions WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    return actions.map((identity) => {
      const state = this.#manualLatestActionState(approvalId, identity.platform);
      if (!state) throw new PlatformBridgeError("LEDGER_STATE", `${identity.platform} manual action缺少state fact`, 500);
      return {
        approval_id: approvalId,
        platform: identity.platform,
        account: identity.account,
        asset_sha256: identity.asset_sha256,
        upload_attempts: state.upload_attempts,
        submit_attempts: state.submit_attempts,
        cumulative_upload_attempts: state.cumulative_upload_attempts,
        cumulative_submit_attempts: state.cumulative_submit_attempts,
        state: state.state,
        upload_ref: state.upload_ref,
        submission_ref: state.submission_ref,
        management_status: state.management_status,
        management_evidence_summary: state.management_evidence_summary,
        final_publication_verified: state.final_publication_verified,
        outcome_code: state.outcome_code,
        diagnostic_code: state.diagnostic_code,
        diagnostic_stage: state.diagnostic_stage,
        updated_at: state.recorded_at
      };
    });
  }

  #manualComposedOperations(approvalId) {
    const operations = this.db.prepare(`
      SELECT * FROM platform_publish_manual_external_operations
      WHERE approval_id=? ORDER BY operation_id
    `).all(approvalId);
    return operations.map((identity) => {
      const state = this.#manualLatestOperationState(identity.operation_id);
      if (!state) throw new PlatformBridgeError("LEDGER_STATE", "manual operation缺少state fact", 500);
      return {
        operation_id: identity.operation_id,
        approval_id: identity.approval_id,
        platform: identity.platform,
        phase: identity.phase,
        attempt: identity.attempt,
        cumulative_attempt_ordinal: identity.cumulative_attempt_ordinal,
        state: state.state,
        external_ref: state.external_ref,
        outcome_code: state.outcome_code,
        recovery_receipt_path: state.recovery_receipt_path,
        recovery_receipt_sha256: state.recovery_receipt_sha256,
        diagnostic_code: state.diagnostic_code,
        diagnostic_stage: state.diagnostic_stage,
        started_at: identity.started_at,
        finished_at: state.finished_at
      };
    });
  }

  externalOperationFenceDigest() {
    return canonicalDigest({
      schema_version: "baishang-platform-external-operation-fence.v2",
      primary: {
        operations: this.db.prepare(
          "SELECT * FROM platform_publish_external_operations ORDER BY operation_id"
        ).all()
      },
      retry: {
        operations: this.db.prepare(
          "SELECT * FROM platform_publish_retry_external_operations ORDER BY operation_id"
        ).all()
      },
      manual: {
        operations: this.db.prepare(
          "SELECT * FROM platform_publish_manual_external_operations ORDER BY operation_id"
        ).all(),
        operation_states: this.db.prepare(`
          SELECT * FROM platform_publish_manual_operation_states
          ORDER BY operation_id, sequence, operation_state_id
        `).all()
      }
    });
  }

  claimAccountCheckIntent({
    intentId, intentKind, packageId, manifestDigest, sessionRootCallId,
    humanMessageIdSha256, turn, authorizationTextSha256, claimedAt
  }) {
    if (!/^human-account-check-intent-v1:[0-9a-f]{64}$/u.test(intentId ?? "") ||
        !["STANDALONE", "COMPOUND_PUBLISH"].includes(intentKind) ||
        typeof packageId !== "string" || packageId.length < 1 || packageId.length > 300 ||
        !/^[0-9a-f]{64}$/u.test(manifestDigest ?? "") ||
        typeof sessionRootCallId !== "string" || sessionRootCallId.length < 1 || sessionRootCallId.length > 300 ||
        !/^[0-9a-f]{64}$/u.test(humanMessageIdSha256 ?? "") ||
        !Number.isSafeInteger(turn) || turn < 0 ||
        !/^[0-9a-f]{64}$/u.test(authorizationTextSha256 ?? "") ||
        typeof claimedAt !== "string" || !Number.isFinite(Date.parse(claimedAt))) {
      throw new PlatformBridgeError("ACCOUNT_CHECK_INTENT_INVALID", "账号核检一次性claim字段无效", 409);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO platform_account_check_intents(
          intent_id, intent_kind, package_id, manifest_digest, session_root_call_id,
          human_message_id_sha256, turn, authorization_text_sha256, claimed_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        intentId, intentKind, packageId, manifestDigest, sessionRootCallId,
        humanMessageIdSha256, turn, authorizationTextSha256, claimedAt
      );
      this.db.exec("COMMIT");
      return { intentId, intentKind, claimedAt };
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError(
          "ACCOUNT_CHECK_INTENT_ALREADY_CONSUMED",
          "这条直接人工账号核检指令已消费；失败、超时、挑战、崩溃或并发调用均不得自动重试",
          409
        );
      }
      throw error;
    }
  }

  verifyAccountCheckIntent({
    intentId, intentKind, packageId, manifestDigest, sessionRootCallId,
    humanMessageIdSha256 = null, turn = null, authorizationTextSha256, claimedAt
  }) {
    const row = this.db.prepare(`
      SELECT intent_id, intent_kind, package_id, manifest_digest, session_root_call_id,
             human_message_id_sha256, turn, authorization_text_sha256, claimed_at
      FROM platform_account_check_intents WHERE intent_id=?
    `).get(intentId);
    if (!row || row.intent_id !== intentId || row.intent_kind !== intentKind ||
        row.package_id !== packageId || row.manifest_digest !== manifestDigest ||
        row.session_root_call_id !== sessionRootCallId ||
        (humanMessageIdSha256 !== null && row.human_message_id_sha256 !== humanMessageIdSha256) ||
        (turn !== null && row.turn !== turn) ||
        row.authorization_text_sha256 !== authorizationTextSha256 || row.claimed_at !== claimedAt) {
      throw new PlatformBridgeError(
        "ACCOUNT_CHECK_INTENT_BINDING_DRIFT",
        "显式账号核检回执未精确绑定Host私有一次性claim事实",
        409
      );
    }
    return row;
  }

  acquireReadLease(owner, nowMs, leaseMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#leaseAvailable(nowMs);
      const lease = this.#replaceLease(owner, nowMs, leaseMs, at);
      this.db.exec("COMMIT");
      return lease;
    } catch (error) {
      rollback(this.db);
      throw error;
    }
  }

  attestCreatorRead({
    readId, packageId, manifestDigest, preflightBindingDigest, sessionCallId,
    sessionRootCallId, approvalChannel, receiptPath, receiptSha256, observedAt,
    expiresAt, owner, lease, nowMs, at
  }) {
    const attestation = {
      read_id: readId,
      package_id: packageId,
      manifest_digest: manifestDigest,
      preflight_binding_digest: preflightBindingDigest,
      session_call_id: sessionCallId,
      session_root_call_id: sessionRootCallId,
      approval_channel: approvalChannel,
      receipt_path: receiptPath,
      receipt_sha256: receiptSha256,
      observed_at: observedAt,
      expires_at: expiresAt,
      consumed_by_approval_id: null,
      consumed_at: null
    };
    const attestationMac = this.#attestationMac(attestation);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      this.db.prepare(`
        INSERT INTO platform_creator_read_attestations(
          read_id, package_id, manifest_digest, preflight_binding_digest,
          session_call_id, session_root_call_id, approval_channel,
          receipt_path, receipt_sha256, observed_at, expires_at, attestation_mac, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        readId, packageId, manifestDigest, preflightBindingDigest, sessionCallId,
        sessionRootCallId, approvalChannel, receiptPath, receiptSha256, observedAt,
        expiresAt, attestationMac, at
      );
      this.db.exec("COMMIT");
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError("READ_ATTESTATION_CONFLICT", "creator-read证明已存在或存在唯一性冲突", 409);
      }
      throw error;
    }
  }

  verifyCreatorReadAttestation({ readId, packageId, manifestDigest, preflightBindingDigest, receiptPath, receiptSha256, nowMs }) {
    if (this.processSecurity.consumed.has(`read:${readId}`)) throw new PlatformBridgeError("READ_ATTESTATION_REQUIRED", "creator-read Host证明已在当前Host进程消费", 409);
    const row = this.db.prepare(`
      SELECT * FROM platform_creator_read_attestations
      WHERE read_id=? AND package_id=? AND manifest_digest=? AND preflight_binding_digest=?
        AND receipt_path=? AND receipt_sha256=?
    `).get(readId, packageId, manifestDigest, preflightBindingDigest, receiptPath, receiptSha256);
    if (!row) throw new PlatformBridgeError("READ_ATTESTATION_REQUIRED", "creator-read回执缺少Host SQLite证明、已过期、已消费或与当前package不一致", 409);
    this.#assertAttestationMac(row);
    if (row.expires_at <= nowMs || row.consumed_by_approval_id !== null) throw new PlatformBridgeError("READ_ATTESTATION_REQUIRED", "creator-read回执缺少Host SQLite证明、已过期、已消费或与当前package不一致", 409);
    return row;
  }

  attestRecoveryRead({
    readId, sourceApprovalId, packageId, packageDigest, recoveryDecision,
    recoveryReceiptPath, recoveryReceiptSha256, recoveryEvidenceDigest,
    sessionCallId, sessionRootCallId, observedAt, expiresAt,
    owner, lease, nowMs, at
  }) {
    requireIdentifier(readId, "recovery read id");
    requireIdentifier(sourceApprovalId, "prior approval id");
    requireIdentifier(packageId, "package id");
    requireHex64(packageDigest, "package digest");
    if (!["NO_VISIBLE_REMOTE_RESULT", "REMOTE_EFFECT_PRESENT", "UNRESOLVED"].includes(recoveryDecision)) {
      throw new PlatformBridgeError("RECOVERY_READ_ATTESTATION_INVALID", "恢复只读decision无效", 409);
    }
    validateWorkspaceReceiptPath(recoveryReceiptPath);
    requireHex64(recoveryReceiptSha256, "恢复回执sha256");
    requireHex64(recoveryEvidenceDigest, "恢复证据摘要");
    requireIdentifier(sessionCallId, "recovery read session call id");
    requireIdentifier(sessionRootCallId, "recovery read session root call id");
    const observedMs = Date.parse(observedAt);
    if (!Number.isInteger(nowMs) || !Number.isInteger(expiresAt) || !Number.isFinite(observedMs) ||
        observedMs > nowMs || nowMs - observedMs > 60_000 || expiresAt <= nowMs ||
        expiresAt > observedMs + 30 * 60_000 || typeof at !== "string" || Date.parse(at) !== nowMs) {
      throw new PlatformBridgeError("RECOVERY_READ_ATTESTATION_INVALID", "恢复只读Host证明时刻无效或超过30分钟窗口", 409);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const source = this.#sourceRetryEligibility(sourceApprovalId, packageId, packageDigest);
      const existingRoot = this.#retryRootForSource(sourceApprovalId, packageId, packageDigest);
      if (existingRoot) {
        this.#assertRetryRoot(existingRoot, source);
        if (this.db.prepare(`
          SELECT 1 AS found FROM platform_publish_retry_grant_consumptions WHERE root_id=?
        `).get(existingRoot.root_id)?.found === 1) {
          throw new PlatformBridgeError("RETRY_GRANT_REISSUE_FORBIDDEN", "一次性恢复root已消费，禁止再次恢复取证", 409);
        }
        const latestGrant = this.#latestRetryGrant(existingRoot.root_id);
        if (latestGrant && this.#isCurrentProcessGrant(latestGrant, nowMs)) {
          throw new PlatformBridgeError(
            "RETRY_GRANT_ALREADY_ACTIVE",
            "该一次性恢复root已有当前Host进程可用且未过期的许可，无需再次恢复取证",
            409
          );
        }
      }
      const row = {
        read_id: readId,
        source_approval_id: sourceApprovalId,
        package_id: packageId,
        package_digest: packageDigest,
        recovery_decision: recoveryDecision,
        recovery_receipt_path: recoveryReceiptPath,
        recovery_receipt_sha256: recoveryReceiptSha256,
        recovery_evidence_digest: recoveryEvidenceDigest,
        session_call_id: sessionCallId,
        session_root_call_id: sessionRootCallId,
        observed_at: observedAt,
        expires_at: expiresAt,
        created_at: at
      };
      const mac = this.#recoveryReadAttestationMac(row);
      this.db.prepare(`
        INSERT INTO platform_publish_recovery_read_attestations(
          read_id, source_approval_id, package_id, package_digest, recovery_decision,
          recovery_receipt_path, recovery_receipt_sha256, recovery_evidence_digest,
          session_call_id, session_root_call_id, observed_at, expires_at, attestation_mac, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.read_id, row.source_approval_id, row.package_id, row.package_digest,
        row.recovery_decision, row.recovery_receipt_path, row.recovery_receipt_sha256,
        row.recovery_evidence_digest, row.session_call_id, row.session_root_call_id,
        row.observed_at, row.expires_at, mac, row.created_at
      );
      this.#event(sourceApprovalId, "RECOVERY_READ_ATTESTED", at, "douyin", "UPLOAD", recoveryDecision);
      this.db.exec("COMMIT");
      return { ...row, attestation_mac: mac };
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError("RECOVERY_READ_ATTESTATION_CONFLICT", "恢复只读Host证明已存在或字段唯一性冲突", 409);
      }
      throw error;
    }
  }

  getRecoveryReadAttestation(readId) {
    requireIdentifier(readId, "recovery read id");
    return this.db.prepare("SELECT * FROM platform_publish_recovery_read_attestations WHERE read_id=?").get(readId) ?? null;
  }

  assertManualReconciliationAvailable({
    retrySuccessorApprovalId, sourceApprovalId, packageId, packageDigest, douyinAccount, nowMs
  }) {
    if (!Number.isInteger(nowMs)) {
      throw new PlatformBridgeError(
        "MANUAL_RECONCILIATION_AVAILABILITY_TIME_INVALID",
        "人工对账前置可用性检查时刻无效",
        409
      );
    }
    const lineage = this.#manualContinuationEligibility({
      retrySuccessorApprovalId, sourceApprovalId, packageId, packageDigest, douyinAccount
    });
    const retryGrantIssuedMs = Date.parse(lineage.retryGrant.issued_at);
    if (!Number.isFinite(retryGrantIssuedMs) || nowMs <= retryGrantIssuedMs) {
      throw new PlatformBridgeError(
        "MANUAL_RECONCILIATION_CAUSAL_ORDER_INVALID",
        "人工对账前置读取时刻必须严格晚于depth1 retry grant签发时刻",
        409
      );
    }
    const permanent = [
      this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_continuation_roots
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found,
      this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_continuation_grants
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found,
      this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_reconciliation_consumptions
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found,
      this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_grant_consumptions
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found,
      this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_successor_runs
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found
    ].some((found) => found === 1);
    if (permanent) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_ALREADY_ISSUED",
        "该depth1恢复后继已存在续发root/grant、消费或manual successor，永久禁止再次平台读取",
        409
      );
    }
    const attestations = this.db.prepare(`
      SELECT * FROM platform_publish_manual_reconciliation_attestations
      WHERE retry_successor_approval_id=? ORDER BY created_at DESC, read_id DESC
    `).all(retrySuccessorApprovalId);
    for (const row of attestations) {
      try {
        this.#assertMac(
          row.attestation_mac,
          this.#manualReconciliationAttestationMac(row),
          "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID",
          "人工对账Host证明不属于当前Host进程或已被篡改"
        );
      } catch (error) {
        if (error instanceof PlatformBridgeError &&
            error.code === "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID") continue;
        throw error;
      }
      if (Number(row.expires_at) > nowMs) {
        throw new PlatformBridgeError(
          "MANUAL_RECONCILIATION_ATTESTATION_ACTIVE",
          "当前Host已有未过期正式人工对账回执，禁止重复平台读取；请复用现有正式回执继续授权",
          409
        );
      }
    }
    return true;
  }

  attestManualReconciliation({
    readId, retrySuccessorApprovalId, sourceApprovalId, packageId, packageDigest,
    douyinAccount, decision, reconciliationReceiptPath,
    reconciliationReceiptSha256, reconciliationEvidenceDigest,
    sessionCallId, sessionRootCallId, observedAt, expiresAt,
    owner, lease, nowMs, at
  }) {
    requireIdentifier(readId, "manual reconciliation read id");
    requireIdentifier(retrySuccessorApprovalId, "uncertain retry successor approval id");
    requireIdentifier(sourceApprovalId, "original approval id");
    requireIdentifier(packageId, "package id");
    requireHex64(packageDigest, "package digest");
    requireIdentifier(douyinAccount, "douyin account");
    if (decision !== "NO_VISIBLE_REMOTE_RESULT_AT_OBSERVATION_TIME") {
      throw new PlatformBridgeError(
        "MANUAL_RECONCILIATION_DECISION_INVALID",
        "人工对账只能记录观察时无可见远端结果，不能清除UPLOAD_UNCERTAIN",
        409
      );
    }
    validateWorkspaceReceiptPath(reconciliationReceiptPath);
    requireHex64(reconciliationReceiptSha256, "人工对账回执sha256");
    requireHex64(reconciliationEvidenceDigest, "人工对账证据摘要");
    requireIdentifier(sessionCallId, "manual reconciliation session call id");
    requireIdentifier(sessionRootCallId, "manual reconciliation session root call id");
    const observedMs = Date.parse(observedAt);
    if (!Number.isInteger(nowMs) || !Number.isInteger(expiresAt) || !Number.isFinite(observedMs) ||
        observedMs > nowMs || nowMs - observedMs > 60_000 || expiresAt <= nowMs ||
        expiresAt > observedMs + 30 * 60_000 || typeof at !== "string" || Date.parse(at) !== nowMs) {
      throw new PlatformBridgeError(
        "MANUAL_RECONCILIATION_ATTESTATION_INVALID",
        "人工对账Host证明时刻无效或超过30分钟窗口",
        409
      );
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const lineage = this.#manualContinuationEligibility({
        retrySuccessorApprovalId, sourceApprovalId, packageId, packageDigest, douyinAccount
      });
      const retryGrantIssuedMs = Date.parse(lineage.retryGrant.issued_at);
      if (!Number.isFinite(retryGrantIssuedMs) || observedMs <= retryGrantIssuedMs) {
        throw new PlatformBridgeError(
          "MANUAL_RECONCILIATION_CAUSAL_ORDER_INVALID",
          "人工对账observed_at必须严格晚于depth1 retry grant签发时刻",
          409
        );
      }
      const existingRoot = this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_continuation_roots
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found === 1;
      const existingSuccessor = this.db.prepare(`
        SELECT 1 AS found FROM platform_publish_manual_successor_runs
        WHERE retry_successor_approval_id=?
      `).get(retrySuccessorApprovalId)?.found === 1;
      if (existingRoot || existingSuccessor) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_ALREADY_ISSUED",
          "该depth1恢复后继已建立人工裁决续发root或manual successor，禁止再次取证",
          409
        );
      }
      const row = {
        read_id: readId,
        source_approval_id: sourceApprovalId,
        retry_successor_approval_id: retrySuccessorApprovalId,
        retry_grant_id: lineage.retryGrant.grant_id,
        package_id: packageId,
        package_digest: packageDigest,
        douyin_account: douyinAccount,
        douyin_asset_sha256: lineage.douyinTransfer.asset_sha256,
        lineage_snapshot_digest: lineage.lineageSnapshotDigest,
        reconciliation_decision: decision,
        reconciliation_receipt_path: reconciliationReceiptPath,
        reconciliation_receipt_sha256: reconciliationReceiptSha256,
        reconciliation_evidence_digest: reconciliationEvidenceDigest,
        session_call_id: sessionCallId,
        session_root_call_id: sessionRootCallId,
        observed_at: observedAt,
        expires_at: expiresAt,
        created_at: at
      };
      const mac = this.#manualReconciliationAttestationMac(row);
      this.db.prepare(`
        INSERT INTO platform_publish_manual_reconciliation_attestations(
          read_id, source_approval_id, retry_successor_approval_id, retry_grant_id,
          package_id, package_digest, douyin_account, douyin_asset_sha256,
          lineage_snapshot_digest, reconciliation_decision, reconciliation_receipt_path,
          reconciliation_receipt_sha256, reconciliation_evidence_digest,
          session_call_id, session_root_call_id, observed_at, expires_at,
          attestation_mac, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.read_id, row.source_approval_id, row.retry_successor_approval_id,
        row.retry_grant_id, row.package_id, row.package_digest, row.douyin_account,
        row.douyin_asset_sha256, row.lineage_snapshot_digest,
        row.reconciliation_decision, row.reconciliation_receipt_path,
        row.reconciliation_receipt_sha256, row.reconciliation_evidence_digest,
        row.session_call_id, row.session_root_call_id, row.observed_at,
        row.expires_at, mac, row.created_at
      );
      this.#event(
        retrySuccessorApprovalId, "MANUAL_RECONCILIATION_ATTESTED", at,
        "douyin", "UPLOAD", decision
      );
      this.db.exec("COMMIT");
      return { ...row, attestation_mac: mac };
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError(
          "MANUAL_RECONCILIATION_ATTESTATION_CONFLICT",
          "人工对账Host证明已存在或字段唯一性冲突",
          409
        );
      }
      throw error;
    }
  }

  getManualReconciliationAttestation(readId) {
    requireIdentifier(readId, "manual reconciliation read id");
    const row = this.db.prepare(`
      SELECT * FROM platform_publish_manual_reconciliation_attestations WHERE read_id=?
    `).get(readId);
    if (!row) return null;
    this.#assertMac(
      row.attestation_mac,
      this.#manualReconciliationAttestationMac(row),
      "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID",
      "人工对账Host证明不属于当前Host进程或已被篡改"
    );
    return row;
  }

  issueManualContinuationGrant({
    grantId, manualReadId, retrySuccessorApprovalId, sourceApprovalId,
    packageId, packageDigest, douyinAccount, decision,
    reconciliationReceiptPath, reconciliationReceiptSha256,
    reconciliationEvidenceDigest, authorizationCommandDigest,
    issuanceSessionCallId, issuanceSessionRootCallId,
    continuationDepth, lineageDepth, continuationBudget,
    nowMs, expiresAt, at
  }) {
    throw Object.assign(new PlatformBridgeError("LEGACY_GRANT_ISSUANCE_RETIRED",
      "旧恢复/续发grant已停用；发布只接受确认卡发布确认或已审批计划", 410),
      { outcome: "DEFINITIVE_NOT_APPLIED", external_writes_performed: false });
  }

  getActiveManualContinuationGrant(packageId, packageDigest, nowMs) {
    requireIdentifier(packageId, "package id");
    requireHex64(packageDigest, "package digest");
    if (!Number.isInteger(nowMs)) {
      throw new PlatformBridgeError("MANUAL_CONTINUATION_GRANT_INVALID", "查询人工裁决续发许可的时刻无效", 409);
    }
    const root = this.db.prepare(`
      SELECT * FROM platform_publish_manual_continuation_roots
      WHERE package_id=? AND package_digest=?
    `).get(packageId, packageDigest);
    if (!root) return null;
    const consumed = this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_manual_grant_consumptions WHERE root_id=?
    `).get(root.root_id)?.found === 1;
    const successorExists = this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_manual_successor_runs
      WHERE retry_successor_approval_id=?
    `).get(root.retry_successor_approval_id)?.found === 1;
    if (consumed || successorExists) return null;
    let lineage;
    try {
      lineage = this.#manualContinuationEligibility({
        retrySuccessorApprovalId: root.retry_successor_approval_id,
        sourceApprovalId: root.source_approval_id,
        packageId, packageDigest,
        douyinAccount: root.douyin_account
      });
      this.#assertManualContinuationRoot(root, lineage);
    } catch (error) {
      if (error instanceof PlatformBridgeError && [
        "MANUAL_CONTINUATION_ROOT_MAC_INVALID"
      ].includes(error.code)) return null;
      throw error;
    }
    const row = this.db.prepare(`
      SELECT * FROM platform_publish_manual_continuation_grants WHERE root_id=?
    `).get(root.root_id);
    if (!row || !this.#isCurrentProcessManualContinuationGrant(row, root, nowMs)) return null;
    return publicManualContinuationGrant(row, lineage.retryGrant, true);
  }

  consumeManualContinuationAndAcquireLease({
    approvalId, approvalRecordDigest, approvalEnvelopeDigest, authorizationId, nonce,
    jobId, jobDigest, packageId, packageDigest, outputDir, sessionCallId,
    sessionRootCallId, approvalChannel, readId, readReceiptPath,
    readReceiptSha256, readPreflightBindingDigest, assetClaims,
    manualContinuationGrant, expectedExternalOperationFenceDigest = null,
    checkpointExpiresAtMs = null, checkpointNow = null,
    owner, nowMs, leaseMs, at
  }) {
    const claims = validateAssetClaims(assetClaims);
    const reference = normalizeManualContinuationGrantReference(manualContinuationGrant);
    const processKeys = [
      `read:${readId}`,
      `approval:${approvalId}`,
      `authorization:${authorizationId}`,
      `nonce:${nonce}`,
      `manual-continuation-grant:${reference.grantId}`
    ];
    if (processKeys.some((key) => this.processSecurity.consumed.has(key))) {
      throw new PlatformBridgeError(
        "SINGLE_USE_OR_UNIQUENESS_CONFLICT",
        "当前Host进程已消费该manual continuation read/approval/authorization/nonce/grant",
        409
      );
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      ({ nowMs, at } = checkpointTransactionTime({
        checkpointExpiresAtMs, checkpointNow, nowMs, at
      }));
      if (expectedExternalOperationFenceDigest !== null &&
          (!HEX64.test(expectedExternalOperationFenceDigest) ||
            this.externalOperationFenceDigest() !== expectedExternalOperationFenceDigest)) {
        throw new PlatformBridgeError(
          "LOGIN_CHECKPOINT_COMMIT_HANDLE_FENCE_CHANGED",
          "登录checkpoint lookup后的外部operation fence在原子消费事务内已漂移",
          409
        );
      }
      this.#leaseAvailable(nowMs);
      const active = this.getActiveManualContinuationGrant(packageId, packageDigest, nowMs);
      if (!active || active.grantId !== reference.grantId ||
          active.sourceApprovalId !== reference.sourceApprovalId ||
          active.retrySuccessorApprovalId !== reference.retrySuccessorApprovalId ||
          active.reconciliationReceiptPath !== reference.reconciliationReceiptPath ||
          active.reconciliationReceiptSha256 !== reference.reconciliationReceiptSha256 ||
          active.reconciliationEvidenceDigest !== reference.reconciliationEvidenceDigest) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_GRANT_REQUIRED",
          "人工裁决续发许可不存在、已过期、已消费或未精确绑定当前manual successor",
          409
        );
      }
      if (approvalId === reference.sourceApprovalId || approvalId === reference.retrySuccessorApprovalId) {
        throw new PlatformBridgeError(
          "MANUAL_SUCCESSOR_IDENTITY_REQUIRED",
          "人工裁决续发必须使用全新的approval标识",
          409
        );
      }
      const internalGrant = this.db.prepare(`
        SELECT * FROM platform_publish_manual_continuation_grants WHERE grant_id=?
      `).get(reference.grantId);
      const root = this.db.prepare(`
        SELECT * FROM platform_publish_manual_continuation_roots WHERE root_id=?
      `).get(internalGrant?.root_id);
      const lineage = this.#manualContinuationEligibility({
        retrySuccessorApprovalId: reference.retrySuccessorApprovalId,
        sourceApprovalId: reference.sourceApprovalId,
        packageId, packageDigest,
        douyinAccount: internalGrant?.douyin_account
      });
      this.#assertManualContinuationRoot(root, lineage);
      if (!internalGrant || internalGrant.root_id !== root.root_id ||
          internalGrant.source_approval_id !== reference.sourceApprovalId ||
          internalGrant.retry_successor_approval_id !== reference.retrySuccessorApprovalId ||
          internalGrant.lineage_snapshot_digest !== lineage.lineageSnapshotDigest ||
          Number(internalGrant.continuation_depth) !== 1 ||
          Number(internalGrant.lineage_depth) !== 2 ||
          Number(internalGrant.continuation_budget) !== 1 ||
          Number(internalGrant.stop_on_any_uncertain) !== 1) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_GRANT_BINDING_MISMATCH",
          "人工裁决续发grant与不可变root/depth1谱系/固定预算不一致",
          409
        );
      }
      this.#assertMac(
        internalGrant.grant_mac,
        this.#manualContinuationGrantMac(internalGrant),
        "MANUAL_CONTINUATION_GRANT_MAC_INVALID",
        "人工裁决续发许可不属于当前Host进程或已被篡改"
      );
      const transfersByPlatform = new Map(lineage.transfers.map((row) => [row.platform, row]));
      if (claims.some((claim) => {
        const prior = transfersByPlatform.get(claim.platform);
        return !prior || prior.account !== claim.account || prior.asset_sha256 !== claim.assetSha256;
      })) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_CLAIM_BINDING_MISMATCH",
          "人工裁决续发的三平台账号/资产摘要与第一段claim transfers不一致",
          409
        );
      }
      const nextEpoch = Number(this.db.prepare(`
        SELECT fencing_epoch FROM platform_cdp_global_lease WHERE singleton=1
      `).get()?.fencing_epoch ?? 0) + 1;
      const identity = {
        approval_id: approvalId,
        approval_record_digest: approvalRecordDigest,
        approval_envelope_digest: approvalEnvelopeDigest,
        authorization_id: authorizationId,
        nonce,
        job_id: jobId,
        job_digest: jobDigest,
        package_id: packageId,
        package_digest: packageDigest,
        output_dir: outputDir,
        session_call_id: sessionCallId,
        session_root_call_id: sessionRootCallId,
        approval_channel: approvalChannel,
        source_approval_id: reference.sourceApprovalId,
        retry_successor_approval_id: reference.retrySuccessorApprovalId,
        grant_id: reference.grantId,
        created_at: at
      };
      this.db.prepare(`
        INSERT INTO platform_publish_manual_successor_runs(
          approval_id, approval_record_digest, approval_envelope_digest,
          authorization_id, nonce, job_id, job_digest, package_id, package_digest,
          output_dir, session_call_id, session_root_call_id, approval_channel,
          source_approval_id, retry_successor_approval_id, grant_id,
          created_at, identity_mac
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.approval_id, identity.approval_record_digest,
        identity.approval_envelope_digest, identity.authorization_id,
        identity.nonce, identity.job_id, identity.job_digest,
        identity.package_id, identity.package_digest, identity.output_dir,
        identity.session_call_id, identity.session_root_call_id,
        identity.approval_channel, identity.source_approval_id,
        identity.retry_successor_approval_id, identity.grant_id,
        identity.created_at, this.#manualSuccessorIdentityMac(identity)
      );
      const readAttestation = this.db.prepare(`
        SELECT * FROM platform_creator_read_attestations
        WHERE read_id=? AND package_id=? AND manifest_digest=?
          AND preflight_binding_digest=? AND receipt_path=? AND receipt_sha256=?
      `).get(
        readId, packageId, packageDigest, readPreflightBindingDigest,
        readReceiptPath, readReceiptSha256
      );
      if (!readAttestation) {
        throw new PlatformBridgeError(
          "READ_ATTESTATION_REQUIRED",
          "manual continuation creator-read Host证明不存在或未绑定当前package",
          409
        );
      }
      this.#assertAttestationMac(readAttestation);
      if (Number(readAttestation.expires_at) <= nowMs || readAttestation.consumed_by_approval_id !== null) {
        throw new PlatformBridgeError(
          "READ_ATTESTATION_REQUIRED",
          "manual continuation creator-read Host证明已过期或已消费",
          409
        );
      }
      const consumedReadMac = this.#attestationMac({
        ...readAttestation,
        consumed_by_approval_id: approvalId,
        consumed_at: at
      });
      const readConsumption = this.db.prepare(`
        UPDATE platform_creator_read_attestations
        SET consumed_by_approval_id=?, consumed_at=?, attestation_mac=?
        WHERE read_id=? AND package_id=? AND manifest_digest=?
          AND preflight_binding_digest=? AND receipt_path=? AND receipt_sha256=?
          AND expires_at>? AND consumed_by_approval_id IS NULL AND attestation_mac=?
      `).run(
        approvalId, at, consumedReadMac, readId, packageId, packageDigest,
        readPreflightBindingDigest, readReceiptPath, readReceiptSha256,
        nowMs, readAttestation.attestation_mac
      );
      if (readConsumption.changes !== 1) {
        throw new PlatformBridgeError(
          "READ_ATTESTATION_REQUIRED",
          "manual continuation creator-read Host证明不存在、已过期、已消费或未绑定当前package",
          409
        );
      }
      const grantConsumption = {
        grant_id: internalGrant.grant_id,
        root_id: root.root_id,
        source_approval_id: reference.sourceApprovalId,
        retry_successor_approval_id: reference.retrySuccessorApprovalId,
        manual_successor_approval_id: approvalId,
        consumed_at: at
      };
      this.db.prepare(`
        INSERT INTO platform_publish_manual_grant_consumptions(
          grant_id, root_id, source_approval_id, retry_successor_approval_id,
          manual_successor_approval_id, consumed_at, consumption_mac
        ) VALUES(?, ?, ?, ?, ?, ?, ?)
      `).run(
        grantConsumption.grant_id, grantConsumption.root_id,
        grantConsumption.source_approval_id,
        grantConsumption.retry_successor_approval_id,
        grantConsumption.manual_successor_approval_id,
        grantConsumption.consumed_at,
        this.#manualGrantConsumptionMac(grantConsumption)
      );
      const insertTransfer = this.db.prepare(`
        INSERT INTO platform_publish_manual_claim_transfers(
          grant_id, retry_grant_id, platform, source_approval_id,
          retry_successor_approval_id, manual_successor_approval_id,
          account, asset_sha256, source_claimed_at, retry_transferred_at,
          manual_transferred_at, transfer_mac
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const prior of lineage.transfers) {
        const transfer = {
          grant_id: internalGrant.grant_id,
          retry_grant_id: prior.grant_id,
          platform: prior.platform,
          source_approval_id: prior.source_approval_id,
          retry_successor_approval_id: prior.successor_approval_id,
          manual_successor_approval_id: approvalId,
          account: prior.account,
          asset_sha256: prior.asset_sha256,
          source_claimed_at: prior.source_claimed_at,
          retry_transferred_at: prior.transferred_at,
          manual_transferred_at: at
        };
        insertTransfer.run(
          transfer.grant_id, transfer.retry_grant_id, transfer.platform,
          transfer.source_approval_id, transfer.retry_successor_approval_id,
          transfer.manual_successor_approval_id, transfer.account,
          transfer.asset_sha256, transfer.source_claimed_at,
          transfer.retry_transferred_at, transfer.manual_transferred_at,
          this.#manualClaimTransferMac(transfer)
        );
      }
      const insertAction = this.db.prepare(`
        INSERT INTO platform_publish_manual_actions(
          approval_id, platform, account, asset_sha256,
          initial_cumulative_upload_attempts,
          initial_cumulative_submit_attempts, created_at, action_mac
        ) VALUES(?, ?, ?, ?, ?, 0, ?, ?)
      `);
      for (const claim of claims) {
        const action = {
          approval_id: approvalId,
          platform: claim.platform,
          account: claim.account,
          asset_sha256: claim.assetSha256,
          initial_cumulative_upload_attempts: claim.platform === "douyin" ? 2 : 0,
          initial_cumulative_submit_attempts: 0,
          created_at: at
        };
        insertAction.run(
          action.approval_id, action.platform, action.account,
          action.asset_sha256, action.initial_cumulative_upload_attempts,
          action.created_at, this.#manualActionMac(action)
        );
        this.#insertManualActionState({
          approvalId,
          platform: claim.platform,
          uploadAttempts: 0,
          submitAttempts: 0,
          cumulativeUploadAttempts: action.initial_cumulative_upload_attempts,
          cumulativeSubmitAttempts: 0,
          state: "PENDING",
          at
        });
      }
      this.#insertManualRunState({
        approvalId,
        state: "CONSUMED",
        leaseOwner: owner,
        leaseEpoch: nextEpoch,
        at
      });
      const leaseResult = this.#replaceLease(owner, nowMs, leaseMs, at);
      if (leaseResult.epoch !== nextEpoch) {
        throw new PlatformBridgeError("CDP_FENCING_INVARIANT", "manual continuation lease epoch分配不一致", 500);
      }
      this.#event(
        approvalId, "MANUAL_CONTINUATION_GRANT_CONSUMED", at,
        null, null, "MANUAL_CONTINUATION_SINGLE_USE"
      );
      this.#event(approvalId, "AUTHORIZATION_CONSUMED", at);
      this.db.exec("COMMIT");
      for (const key of processKeys) this.processSecurity.consumed.add(key);
      return leaseResult;
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("manual_successor_identity_conflict") ||
          String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_ALREADY_CONSUMED",
          "人工裁决续发许可、approval、authorization、nonce、read或manual successor已消费",
          409
        );
      }
      throw error;
    }
  }

  issueRetryGrant({
    grantId, recoveryReadId, sourceApprovalId, packageId, packageDigest, recoveryDecision,
    recoveryReceiptPath, recoveryReceiptSha256, recoveryEvidenceDigest,
    authorizationCommandDigest, issuanceSessionCallId, issuanceSessionRootCallId,
    recoveryDepth, reissueBudget, nowMs, expiresAt, at
  }) {
    throw Object.assign(new PlatformBridgeError("LEGACY_GRANT_ISSUANCE_RETIRED",
      "旧恢复/续发grant已停用；发布只接受确认卡发布确认或已审批计划", 410),
      { outcome: "DEFINITIVE_NOT_APPLIED", external_writes_performed: false });
  }

  getActiveRetryGrant(packageId, packageDigest, nowMs) {
    requireIdentifier(packageId, "package id");
    requireHex64(packageDigest, "package digest");
    if (!Number.isInteger(nowMs)) throw new PlatformBridgeError("RETRY_GRANT_INVALID", "查询恢复许可的时刻无效", 409);
    const root = this.db.prepare(`
      SELECT * FROM platform_publish_retry_roots WHERE package_id=? AND package_digest=?
    `).get(packageId, packageDigest);
    if (!root) return null;

    // Consumption/successor facts are durable and fail-closed. Check them before
    // touching an ephemeral Host-process MAC so a restart can never resurrect a
    // consumed retry or make its package lookup throw on the stale generation.
    const consumed = this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_retry_grant_consumptions WHERE root_id=?
    `).get(root.root_id)?.found === 1;
    const successorExists = this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_retry_successor_runs WHERE source_approval_id=?
    `).get(root.source_approval_id)?.found === 1;
    if (consumed || successorExists) return null;

    const source = this.#sourceRetryEligibility(root.source_approval_id, packageId, packageDigest);
    this.#assertRetryRoot(root, source);
    const row = this.#latestRetryGrant(root.root_id);
    if (!row || row.source_approval_id !== root.source_approval_id ||
        row.package_id !== packageId || row.package_digest !== packageDigest ||
        row.source_snapshot_digest !== source.snapshotDigest || !this.#isCurrentProcessGrant(row, nowMs)) {
      return null;
    }
    return publicRetryGrant(row, true);
  }

  consumeAndAcquireLease({
    approvalId, approvalRecordDigest, approvalEnvelopeDigest, authorizationId, nonce,
    jobId, jobDigest, packageId, packageDigest, outputDir, sessionCallId, sessionRootCallId,
    approvalChannel, readId, readReceiptPath, readReceiptSha256,
    readPreflightBindingDigest, assetClaims, retryGrant = null,
    expectedExternalOperationFenceDigest = null,
    checkpointExpiresAtMs = null, checkpointNow = null,
    owner, nowMs, leaseMs, at
  }) {
    const claims = validateAssetClaims(assetClaims);
    const retryReference = retryGrant === null ? null : normalizeRetryGrantReference(retryGrant);
    const processConsumptionKeys = [
      `read:${readId}`,
      `approval:${approvalId}`,
      `authorization:${authorizationId}`,
      `nonce:${nonce}`,
      ...(retryReference ? [`retry-grant:${retryReference.grantId}`] : [])
    ];
    if (processConsumptionKeys.some((key) => this.processSecurity.consumed.has(key))) {
      throw new PlatformBridgeError("SINGLE_USE_OR_UNIQUENESS_CONFLICT", "当前Host进程已消费该read/approval/authorization/nonce", 409);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      ({ nowMs, at } = checkpointTransactionTime({
        checkpointExpiresAtMs, checkpointNow, nowMs, at
      }));
      if (expectedExternalOperationFenceDigest !== null &&
          (!HEX64.test(expectedExternalOperationFenceDigest) ||
            this.externalOperationFenceDigest() !== expectedExternalOperationFenceDigest)) {
        throw new PlatformBridgeError(
          "LOGIN_CHECKPOINT_COMMIT_HANDLE_FENCE_CHANGED",
          "登录checkpoint lookup后的外部operation fence在原子消费事务内已漂移",
          409
        );
      }
      this.#leaseAvailable(nowMs);
      const nextEpoch = Number(this.db.prepare("SELECT fencing_epoch FROM platform_cdp_global_lease WHERE singleton = 1").get()?.fencing_epoch ?? 0) + 1;
      let source = null;
      let internalGrant = null;
      let actionTable = "platform_publish_actions";
      if (retryReference) {
        const activeGrant = this.getActiveRetryGrant(packageId, packageDigest, nowMs);
        if (!activeGrant || activeGrant.grantId !== retryReference.grantId ||
            activeGrant.sourceApprovalId !== retryReference.sourceApprovalId ||
            activeGrant.recoveryReceiptPath !== retryReference.recoveryReceiptPath ||
            activeGrant.recoveryReceiptSha256 !== retryReference.recoveryReceiptSha256 ||
            activeGrant.recoveryEvidenceDigest !== retryReference.recoveryEvidenceDigest) {
          throw new PlatformBridgeError("RETRY_GRANT_REQUIRED", "一次性恢复许可不存在、已过期、已消费或未精确绑定当前恢复发布", 409);
        }
        if (approvalId === retryReference.sourceApprovalId) {
          throw new PlatformBridgeError("RETRY_SUCCESSOR_IDENTITY_REQUIRED", "恢复发布必须使用全新的approval标识", 409);
        }
        internalGrant = this.db.prepare("SELECT * FROM platform_publish_retry_grants WHERE grant_id=?").get(retryReference.grantId);
        source = this.#sourceRetryEligibility(retryReference.sourceApprovalId, packageId, packageDigest);
        const sourceClaimsByPlatform = new Map(source.claims.map((claim) => [claim.platform, claim]));
        if (claims.some((claim) => {
          const prior = sourceClaimsByPlatform.get(claim.platform);
          return !prior || prior.account !== claim.account || prior.asset_sha256 !== claim.assetSha256;
        })) {
          throw new PlatformBridgeError("RETRY_CLAIM_BINDING_MISMATCH", "恢复发布的三平台账号/资产摘要与旧Host claims不一致", 409);
        }
        actionTable = "platform_publish_retry_actions";
        this.db.prepare(`
          INSERT INTO platform_publish_retry_successor_runs(
            approval_id, approval_record_digest, approval_envelope_digest, authorization_id, nonce,
            job_id, job_digest, package_id, package_digest, output_dir,
            session_call_id, session_root_call_id, approval_channel, state,
            current_platform, outcome_code, lease_owner, lease_epoch, source_approval_id,
            grant_id, created_at, updated_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONSUMED', NULL, NULL, ?, ?, ?, ?, ?, ?)
        `).run(
          approvalId, approvalRecordDigest, approvalEnvelopeDigest, authorizationId, nonce,
          jobId, jobDigest, packageId, packageDigest, outputDir, sessionCallId, sessionRootCallId,
          approvalChannel, owner, nextEpoch, retryReference.sourceApprovalId,
          retryReference.grantId, at, at
        );
      } else {
        this.db.prepare(`
          INSERT INTO platform_publish_runs(
            approval_id, approval_record_digest, approval_envelope_digest, authorization_id, nonce,
            job_id, job_digest, package_id, package_digest, output_dir,
            session_call_id, session_root_call_id, approval_channel, state,
            current_platform, outcome_code, lease_owner, lease_epoch, created_at, updated_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONSUMED', NULL, NULL, ?, ?, ?, ?)
        `).run(
          approvalId, approvalRecordDigest, approvalEnvelopeDigest, authorizationId, nonce,
          jobId, jobDigest, packageId, packageDigest, outputDir, sessionCallId, sessionRootCallId,
          approvalChannel, owner, nextEpoch, at, at
        );
      }
      const readAttestation = this.db.prepare(`
        SELECT * FROM platform_creator_read_attestations
        WHERE read_id=? AND package_id=? AND manifest_digest=? AND preflight_binding_digest=?
          AND receipt_path=? AND receipt_sha256=?
      `).get(readId, packageId, packageDigest, readPreflightBindingDigest, readReceiptPath, readReceiptSha256);
      if (!readAttestation) throw new PlatformBridgeError("READ_ATTESTATION_REQUIRED", "creator-read Host证明不存在或未绑定当前package", 409);
      this.#assertAttestationMac(readAttestation);
      if (readAttestation.expires_at <= nowMs || readAttestation.consumed_by_approval_id !== null) throw new PlatformBridgeError("READ_ATTESTATION_REQUIRED", "creator-read Host证明已过期或已消费", 409);
      const consumedMac = this.#attestationMac({
        ...readAttestation,
        consumed_by_approval_id: approvalId,
        consumed_at: at
      });
      const readConsumption = this.db.prepare(`
        UPDATE platform_creator_read_attestations
        SET consumed_by_approval_id=?, consumed_at=?, attestation_mac=?
        WHERE read_id=? AND package_id=? AND manifest_digest=? AND preflight_binding_digest=?
          AND receipt_path=? AND receipt_sha256=? AND expires_at>? AND consumed_by_approval_id IS NULL AND attestation_mac=?
      `).run(
        approvalId, at, consumedMac, readId, packageId, packageDigest, readPreflightBindingDigest,
        readReceiptPath, readReceiptSha256, nowMs, readAttestation.attestation_mac
      );
      if (readConsumption.changes !== 1) throw new PlatformBridgeError("READ_ATTESTATION_REQUIRED", "creator-read Host证明不存在、已过期、已消费或未绑定当前package", 409);
      if (retryReference) {
        const grantConsumption = {
          grant_id: retryReference.grantId,
          root_id: internalGrant.root_id,
          source_approval_id: retryReference.sourceApprovalId,
          successor_approval_id: approvalId,
          consumed_at: at
        };
        this.db.prepare(`
          INSERT INTO platform_publish_retry_grant_consumptions(
            grant_id, root_id, source_approval_id, successor_approval_id, consumed_at, consumption_mac
          ) VALUES(?, ?, ?, ?, ?, ?)
        `).run(
          grantConsumption.grant_id, grantConsumption.root_id, grantConsumption.source_approval_id,
          grantConsumption.successor_approval_id, grantConsumption.consumed_at,
          this.#retryConsumptionMac(grantConsumption)
        );
        const insertTransfer = this.db.prepare(`
          INSERT INTO platform_publish_claim_transfers(
            grant_id, platform, source_approval_id, successor_approval_id,
            account, asset_sha256, source_claimed_at, transferred_at, transfer_mac
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const claim of source.claims) {
          const transfer = {
            grant_id: internalGrant.grant_id,
            platform: claim.platform,
            source_approval_id: internalGrant.source_approval_id,
            successor_approval_id: approvalId,
            account: claim.account,
            asset_sha256: claim.asset_sha256,
            source_claimed_at: claim.claimed_at,
            transferred_at: at
          };
          insertTransfer.run(
            transfer.grant_id, transfer.platform, transfer.source_approval_id,
            transfer.successor_approval_id, transfer.account, transfer.asset_sha256,
            transfer.source_claimed_at, transfer.transferred_at, this.#claimTransferMac(transfer)
          );
        }
      } else {
        const insertAssetClaim = this.db.prepare(`
          INSERT INTO platform_publish_asset_claims(platform, account, asset_sha256, approval_id, package_id, claimed_at)
          VALUES(?, ?, ?, ?, ?, ?)
        `);
        for (const claim of claims) {
          insertAssetClaim.run(claim.platform, claim.account, claim.assetSha256, approvalId, packageId, at);
        }
      }
      const insertAction = this.db.prepare(`
        INSERT INTO ${actionTable}(approval_id, platform, state, updated_at)
        VALUES(?, ?, 'PENDING', ?)
      `);
      for (const platform of PLATFORMS) insertAction.run(approvalId, platform, at);
      const lease = this.#replaceLease(owner, nowMs, leaseMs, at);
      if (lease.epoch !== nextEpoch) throw new PlatformBridgeError("CDP_FENCING_INVARIANT", "lease epoch分配不一致", 500);
      if (retryReference) this.#event(approvalId, "RETRY_GRANT_CONSUMED", at, null, null, "RETRY_SAFE_WITH_NEW_APPROVAL");
      this.#event(approvalId, "AUTHORIZATION_CONSUMED", at);
      this.db.exec("COMMIT");
      for (const key of processConsumptionKeys) this.processSecurity.consumed.add(key);
      return lease;
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("platform_publish_asset_claims.platform")) {
        throw new PlatformBridgeError("ASSET_DIGEST_ALREADY_CLAIMED", "同平台同账号已消费过该成片摘要；仅覆盖Host受控发布claim，不声称平台历史全量哈希核验", 409);
      }
      if (String(error?.message ?? "").includes("retry_successor_identity_conflict") ||
          String(error?.message ?? "").includes("primary_identity_conflict_with_retry")) {
        throw new PlatformBridgeError("SINGLE_USE_OR_UNIQUENESS_CONFLICT", "新approval/auth/nonce/job/output/session与既有普通或恢复run冲突", 409);
      }
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        if (retryReference) throw new PlatformBridgeError("RETRY_GRANT_ALREADY_CONSUMED", "一次性恢复许可已消费、并发冲突或已存在恢复后继", 409);
        throw new PlatformBridgeError("SINGLE_USE_OR_UNIQUENESS_CONFLICT", "approval/package/job/output已消费或与既有任务冲突", 409);
      }
      throw error;
    }
  }

  #committedZeroActionResumeCandidate(approvalId) {
    requireIdentifier(approvalId, "successor approval id");
    const run = this.db.prepare(`
      SELECT * FROM platform_publish_retry_successor_runs WHERE approval_id=?
    `).get(approvalId);
    if (!run) return null;
    const actions = this.db.prepare(`
      SELECT * FROM platform_publish_retry_actions WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    const operations = this.db.prepare(`
      SELECT * FROM platform_publish_retry_external_operations WHERE approval_id=? ORDER BY operation_id
    `).all(approvalId);
    const cleanAction = (row) => row && row.upload_attempts === 0 && row.submit_attempts === 0 &&
      row.state === "PENDING" && row.upload_ref === null && row.submission_ref === null &&
      row.management_status === null && row.management_evidence_summary === null &&
      row.final_publication_verified === 0 && row.outcome_code === null;
    if (run.state !== "CONSUMED" || run.current_platform !== null || run.outcome_code !== null ||
        operations.length !== 0 || actions.length !== PLATFORMS.length ||
        new Set(actions.map((row) => row.platform)).size !== PLATFORMS.length ||
        PLATFORMS.some((platform) => !cleanAction(actions.find((row) => row.platform === platform)))) {
      throw new PlatformBridgeError(
        "ZERO_ACTION_RESUME_FORBIDDEN_MANUAL_RECONCILIATION",
        "恢复后继已出现operation、attempt、非PENDING动作或非CONSUMED状态；永久禁止resume，必须走UNCERTAIN人工对账",
        409
      );
    }
    if (this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_retry_resume_authorizations
      WHERE successor_approval_id=?
    `).get(approvalId)?.found === 1) {
      throw new PlatformBridgeError(
        "ZERO_ACTION_RESUME_ALREADY_AUTHORIZED",
        "该恢复后继已经消费过唯一一次零动作恢复授权，禁止再次resume",
        409
      );
    }

    const grant = this.db.prepare(`
      SELECT * FROM platform_publish_retry_grants WHERE grant_id=?
    `).get(run.grant_id);
    const consumption = this.db.prepare(`
      SELECT * FROM platform_publish_retry_grant_consumptions
      WHERE grant_id=? AND successor_approval_id=?
    `).get(run.grant_id, approvalId);
    const root = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_retry_roots WHERE root_id=?
    `).get(grant.root_id) : null;
    if (!grant || !consumption || !root ||
        run.source_approval_id !== grant.source_approval_id ||
        run.package_id !== grant.package_id || run.package_digest !== grant.package_digest ||
        consumption.root_id !== grant.root_id || consumption.source_approval_id !== run.source_approval_id ||
        root.source_approval_id !== run.source_approval_id || root.package_id !== run.package_id ||
        root.package_digest !== run.package_digest || root.source_snapshot_digest !== grant.source_snapshot_digest ||
        Number(root.recovery_depth) !== 1 || Number(root.retry_budget) !== 1 ||
        Number(grant.recovery_depth) !== 1 || Number(grant.reissue_budget) !== 1 ||
        grant.recovery_decision !== "NO_VISIBLE_REMOTE_RESULT") {
      throw new PlatformBridgeError(
        "ZERO_ACTION_RESUME_LEDGER_BINDING_MISMATCH",
        "恢复后继的retry root/grant/consumption与run未形成完整单次绑定",
        409
      );
    }

    const sourceRun = this.db.prepare(`
      SELECT * FROM platform_publish_runs WHERE approval_id=?
    `).get(run.source_approval_id);
    const sourceActions = this.db.prepare(`
      SELECT * FROM platform_publish_actions WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(run.source_approval_id);
    const sourceOperations = this.db.prepare(`
      SELECT * FROM platform_publish_external_operations WHERE approval_id=? ORDER BY operation_id
    `).all(run.source_approval_id);
    const sourceClaims = this.db.prepare(`
      SELECT * FROM platform_publish_asset_claims WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(run.source_approval_id);
    const transfers = this.db.prepare(`
      SELECT * FROM platform_publish_claim_transfers WHERE successor_approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    if (!sourceRun || sourceRun.package_id !== run.package_id || sourceRun.package_digest !== run.package_digest ||
        sourceRun.state !== "UNCERTAIN_NO_SUBMISSION" || sourceRun.current_platform !== "douyin" ||
        sourceRun.outcome_code !== "UPLOAD_CALL_UNCERTAIN" ||
        sha256Json({ run: sourceRun, actions: sourceActions, operations: sourceOperations, claims: sourceClaims }) !== root.source_snapshot_digest ||
        sourceClaims.length !== PLATFORMS.length || transfers.length !== PLATFORMS.length ||
        new Set(sourceClaims.map((row) => row.platform)).size !== PLATFORMS.length ||
        new Set(transfers.map((row) => row.platform)).size !== PLATFORMS.length ||
        PLATFORMS.some((platform) => {
          const source = sourceClaims.find((row) => row.platform === platform);
          const transfer = transfers.find((row) => row.platform === platform);
          return !source || !transfer || source.package_id !== run.package_id ||
            transfer.grant_id !== grant.grant_id || transfer.source_approval_id !== run.source_approval_id ||
            transfer.successor_approval_id !== approvalId || transfer.account !== source.account ||
            transfer.asset_sha256 !== source.asset_sha256 || transfer.source_claimed_at !== source.claimed_at;
        })) {
      throw new PlatformBridgeError(
        "ZERO_ACTION_RESUME_CLAIM_TRANSFER_MISMATCH",
        "恢复后继缺少完整的三平台旧claim与append-only transfer链",
        409
      );
    }

    const read = this.db.prepare(`
      SELECT * FROM platform_creator_read_attestations WHERE consumed_by_approval_id=?
    `).get(approvalId);
    if (!read || read.package_id !== run.package_id || read.manifest_digest !== run.package_digest ||
        read.consumed_at === null) {
      throw new PlatformBridgeError(
        "ZERO_ACTION_RESUME_READ_BINDING_MISMATCH",
        "恢复后继缺少与run/package一致且已由该approval消费的creator-read证明",
        409
      );
    }
    return {
      run, grant, root, consumption, sourceRun, sourceActions, sourceOperations,
      sourceClaims, transfers, read, actions
    };
  }

  getCommittedZeroActionResumeCandidate(approvalId) {
    const candidate = this.#committedZeroActionResumeCandidate(approvalId);
    if (candidate === null) return null;
    return {
      approvalId: candidate.run.approval_id,
      approvalRecordDigest: candidate.run.approval_record_digest,
      approvalEnvelopeDigest: candidate.run.approval_envelope_digest,
      authorizationId: candidate.run.authorization_id,
      nonce: candidate.run.nonce,
      jobId: candidate.run.job_id,
      jobDigest: candidate.run.job_digest,
      packageId: candidate.run.package_id,
      packageDigest: candidate.run.package_digest,
      outputDir: candidate.run.output_dir,
      sourceApprovalId: candidate.run.source_approval_id,
      originalSessionCallId: candidate.run.session_call_id,
      originalSessionRootCallId: candidate.run.session_root_call_id,
      retryGrant: publicRetryGrant(candidate.grant, false),
      readAttestation: {
        readId: candidate.read.read_id,
        receiptPath: candidate.read.receipt_path,
        receiptSha256: candidate.read.receipt_sha256,
        preflightBindingDigest: candidate.read.preflight_binding_digest
      },
      assetClaims: candidate.transfers.map((row) => ({
        platform: row.platform,
        account: row.account,
        assetSha256: row.asset_sha256
      }))
    };
  }

  acquireCommittedZeroActionResumeLease({
    approvalId, approvalRecordDigest, approvalEnvelopeDigest, authorizationId, nonce,
    jobId, jobDigest, packageId, packageDigest, outputDir, readId, readReceiptPath,
    readReceiptSha256, readPreflightBindingDigest, assetClaims, retryGrant,
    resumeAuthorization, expectedExternalOperationFenceDigest = null,
    checkpointExpiresAtMs = null, checkpointNow = null,
    owner, nowMs, leaseMs, at
  }) {
    const claims = validateAssetClaims(assetClaims);
    const retryReference = normalizeRetryGrantReference(retryGrant);
    const authorization = normalizeRetryResumeAuthorization(resumeAuthorization);
    if (!Number.isInteger(nowMs) || !Number.isInteger(leaseMs) || leaseMs < 10_000 ||
        typeof at !== "string" || !Number.isFinite(Date.parse(at))) {
      throw new PlatformBridgeError("ZERO_ACTION_RESUME_AUTH_INVALID", "零动作恢复lease时间参数无效", 409);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      ({ nowMs, at } = checkpointTransactionTime({
        checkpointExpiresAtMs, checkpointNow, nowMs, at
      }));
      if (expectedExternalOperationFenceDigest !== null &&
          (!HEX64.test(expectedExternalOperationFenceDigest) ||
            this.externalOperationFenceDigest() !== expectedExternalOperationFenceDigest)) {
        throw new PlatformBridgeError(
          "LOGIN_CHECKPOINT_COMMIT_HANDLE_FENCE_CHANGED",
          "登录checkpoint lookup后的外部operation fence在原子resume事务内已漂移",
          409
        );
      }
      const candidate = this.#committedZeroActionResumeCandidate(approvalId);
      if (candidate === null) {
        throw new PlatformBridgeError(
          "ZERO_ACTION_RESUME_NOT_RETRY_SUCCESSOR",
          "只有已原子消费恢复grant但尚无任何外部动作的恢复后继才允许resume",
          409
        );
      }
      const run = candidate.run;
      const expectedRun = {
        approval_record_digest: approvalRecordDigest,
        approval_envelope_digest: approvalEnvelopeDigest,
        authorization_id: authorizationId,
        nonce,
        job_id: jobId,
        job_digest: jobDigest,
        package_id: packageId,
        package_digest: packageDigest,
        output_dir: outputDir
      };
      if (Object.entries(expectedRun).some(([key, value]) => run[key] !== value) ||
          candidate.read.read_id !== readId || candidate.read.receipt_path !== readReceiptPath ||
          candidate.read.receipt_sha256 !== readReceiptSha256 ||
          candidate.read.preflight_binding_digest !== readPreflightBindingDigest ||
          candidate.grant.grant_id !== retryReference.grantId ||
          candidate.grant.source_approval_id !== retryReference.sourceApprovalId ||
          candidate.grant.recovery_receipt_path !== retryReference.recoveryReceiptPath ||
          candidate.grant.recovery_receipt_sha256 !== retryReference.recoveryReceiptSha256 ||
          candidate.grant.recovery_evidence_digest !== retryReference.recoveryEvidenceDigest) {
        throw new PlatformBridgeError(
          "ZERO_ACTION_RESUME_INPUT_BINDING_MISMATCH",
          "job/approval/manifest/read/grant摘要未与已消费恢复后继账本逐字段一致",
          409
        );
      }
      const transferClaims = new Map(candidate.transfers.map((row) => [row.platform, row]));
      if (claims.some((claim) => {
        const transfer = transferClaims.get(claim.platform);
        return !transfer || transfer.account !== claim.account || transfer.asset_sha256 !== claim.assetSha256;
      })) {
        throw new PlatformBridgeError(
          "ZERO_ACTION_RESUME_CLAIM_BINDING_MISMATCH",
          "当前manifest的三平台账号/资产摘要与已消费claim transfers不一致",
          409
        );
      }
      if (run.session_call_id !== `human-publish-${authorization.humanMessageIdSha256}` ||
          run.session_root_call_id !== authorization.sessionRootCallId) {
        throw new PlatformBridgeError(
          "ZERO_ACTION_RESUME_ORIGINAL_INTENT_REQUIRED",
          "v2零动作恢复必须复用首次commit的同一原始人工发布消息与human-intent-v1",
          409
        );
      }
      this.#leaseAvailable(nowMs);
      const currentLease = this.db.prepare(`
        SELECT owner, fencing_epoch, expires_at FROM platform_cdp_global_lease WHERE singleton=1
      `).get();
      if (!Number.isInteger(run.lease_epoch) || run.lease_epoch < 1 || typeof run.lease_owner !== "string" ||
          !currentLease || currentLease.fencing_epoch < run.lease_epoch ||
          (currentLease.fencing_epoch === run.lease_epoch &&
            (currentLease.owner !== run.lease_owner || currentLease.expires_at > nowMs))) {
        throw new PlatformBridgeError(
          "ZERO_ACTION_RESUME_OLD_LEASE_NOT_EXPIRED",
          "首次commit的fenced lease尚未明确过期或账本epoch不一致，禁止resume",
          409
        );
      }
      const row = {
        successor_approval_id: approvalId,
        human_message_id_sha256: authorization.humanMessageIdSha256,
        authorization_text_sha256: authorization.authorizationTextSha256,
        session_call_id: authorization.sessionCallId,
        session_root_call_id: authorization.sessionRootCallId,
        session_binding_digest: authorization.sessionBindingDigest,
        authorized_at: at
      };
      this.db.prepare(`
        INSERT INTO platform_publish_retry_resume_authorizations(
          successor_approval_id, human_message_id_sha256, authorization_text_sha256,
          session_call_id, session_root_call_id, session_binding_digest,
          authorized_at, authorization_mac
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.successor_approval_id, row.human_message_id_sha256,
        row.authorization_text_sha256, row.session_call_id,
        row.session_root_call_id, row.session_binding_digest,
        row.authorized_at, this.#retryResumeAuthorizationMac(row)
      );
      const lease = this.#replaceLease(owner, nowMs, leaseMs, at);
      this.db.prepare(`
        UPDATE platform_publish_retry_successor_runs
        SET lease_owner=?, lease_epoch=?, updated_at=? WHERE approval_id=?
      `).run(owner, lease.epoch, at, approvalId);
      this.#event(approvalId, "ZERO_ACTION_COMMIT_RESUMED", at, null, null, "SAME_ORIGINAL_HUMAN_INTENT_AUTHORIZED");
      this.db.exec("COMMIT");
      return lease;
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("retry_resume_authorizations_append_only") ||
          String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError(
          "ZERO_ACTION_RESUME_ALREADY_AUTHORIZED",
          "该恢复后继已经消费过唯一一次零动作恢复授权，禁止并发或第二次resume",
          409
        );
      }
      throw error;
    }
  }

  #consumedManualContinuationContext(approvalId) {
    requireIdentifier(approvalId, "manual successor approval id");
    const identity = this.db.prepare(`
      SELECT * FROM platform_publish_manual_successor_runs WHERE approval_id=?
    `).get(approvalId);
    if (!identity) return null;
    this.#assertMac(
      identity.identity_mac,
      this.#manualSuccessorIdentityMac(identity),
      "MANUAL_CONTINUATION_CONTEXT_IDENTITY_MAC_INVALID",
      "manual successor identity不属于当前Host进程或已被篡改"
    );
    const runStates = this.db.prepare(`
      SELECT * FROM platform_publish_manual_run_states
      WHERE approval_id=? ORDER BY sequence
    `).all(approvalId);
    if (runStates.length < 1) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_FACT_CHAIN_INVALID",
        "manual successor缺少run state事实链",
        409
      );
    }
    for (const [index, row] of runStates.entries()) {
      if (row.approval_id !== approvalId || Number(row.sequence) !== index + 1 ||
          row.previous_state_mac !== (index === 0 ? null : runStates[index - 1].state_mac)) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_CONTEXT_FACT_CHAIN_INVALID",
          "manual successor run state append-only链不连续",
          409
        );
      }
      this.#assertMac(
        row.state_mac,
        this.#manualRunStateMac(row),
        "MANUAL_CONTINUATION_CONTEXT_RUN_STATE_MAC_INVALID",
        "manual successor run state不属于当前Host进程或已被篡改"
      );
    }
    const actionIdentities = this.db.prepare(`
      SELECT * FROM platform_publish_manual_actions
      WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    if (actionIdentities.length !== PLATFORMS.length ||
        new Set(actionIdentities.map((row) => row.platform)).size !== PLATFORMS.length) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_ACTIONS_INVALID",
        "manual successor缺少精确三平台action identity",
        409
      );
    }
    for (const identityRow of actionIdentities) {
      this.#assertMac(
        identityRow.action_mac,
        this.#manualActionMac(identityRow),
        "MANUAL_CONTINUATION_CONTEXT_ACTION_MAC_INVALID",
        `${identityRow.platform} manual action identity不属于当前Host进程或已被篡改`
      );
      const states = this.db.prepare(`
        SELECT * FROM platform_publish_manual_action_states
        WHERE approval_id=? AND platform=? ORDER BY sequence
      `).all(approvalId, identityRow.platform);
      if (states.length < 1) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_CONTEXT_FACT_CHAIN_INVALID",
          `${identityRow.platform} manual action缺少state事实链`,
          409
        );
      }
      for (const [index, row] of states.entries()) {
        if (row.approval_id !== approvalId || row.platform !== identityRow.platform ||
            Number(row.sequence) !== index + 1 ||
            row.previous_state_mac !== (index === 0 ? null : states[index - 1].state_mac)) {
          throw new PlatformBridgeError(
            "MANUAL_CONTINUATION_CONTEXT_FACT_CHAIN_INVALID",
            `${identityRow.platform} manual action state append-only链不连续`,
            409
          );
        }
        this.#assertMac(
          row.state_mac,
          this.#manualActionStateMac(row),
          "MANUAL_CONTINUATION_CONTEXT_ACTION_STATE_MAC_INVALID",
          `${identityRow.platform} manual action state不属于当前Host进程或已被篡改`
        );
      }
    }
    const operationIdentities = this.db.prepare(`
      SELECT * FROM platform_publish_manual_external_operations
      WHERE approval_id=? ORDER BY operation_id
    `).all(approvalId);
    for (const operation of operationIdentities) {
      this.#assertMac(
        operation.operation_mac,
        this.#manualOperationMac(operation),
        "MANUAL_CONTINUATION_CONTEXT_OPERATION_MAC_INVALID",
        "manual external operation identity不属于当前Host进程或已被篡改"
      );
      const states = this.db.prepare(`
        SELECT * FROM platform_publish_manual_operation_states
        WHERE operation_id=? ORDER BY sequence
      `).all(operation.operation_id);
      if (states.length < 1) {
        throw new PlatformBridgeError(
          "MANUAL_CONTINUATION_CONTEXT_FACT_CHAIN_INVALID",
          "manual external operation缺少state事实链",
          409
        );
      }
      for (const [index, row] of states.entries()) {
        if (Number(row.operation_id) !== Number(operation.operation_id) ||
            Number(row.sequence) !== index + 1 ||
            row.previous_state_mac !== (index === 0 ? null : states[index - 1].state_mac)) {
          throw new PlatformBridgeError(
            "MANUAL_CONTINUATION_CONTEXT_FACT_CHAIN_INVALID",
            "manual operation state append-only链不连续",
            409
          );
        }
        this.#assertMac(
          row.state_mac,
          this.#manualOperationStateMac(row),
          "MANUAL_CONTINUATION_CONTEXT_OPERATION_STATE_MAC_INVALID",
          "manual operation state不属于当前Host进程或已被篡改"
        );
      }
    }
    const run = this.#manualComposedRun(approvalId);
    const actions = this.#manualComposedActions(approvalId);
    const operations = this.#manualComposedOperations(approvalId);
    const grant = this.db.prepare(`
      SELECT * FROM platform_publish_manual_continuation_grants WHERE grant_id=?
    `).get(identity.grant_id);
    const root = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_continuation_roots WHERE root_id=?
    `).get(grant.root_id) : null;
    const consumption = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_grant_consumptions
      WHERE grant_id=? AND manual_successor_approval_id=?
    `).get(grant.grant_id, approvalId) : null;
    const retryGrant = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_retry_grants WHERE grant_id=?
    `).get(grant.retry_grant_id) : null;
    const reconciliationConsumption = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_reconciliation_consumptions
      WHERE grant_id=? AND root_id=?
    `).get(grant.grant_id, grant.root_id) : null;
    const reconciliationAttestation = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_reconciliation_attestations
      WHERE read_id=?
    `).get(grant.manual_read_id) : null;
    if (!grant || !root || !consumption || !retryGrant || !reconciliationConsumption ||
        !reconciliationAttestation || identity.grant_id !== grant.grant_id ||
        identity.source_approval_id !== grant.source_approval_id ||
        identity.retry_successor_approval_id !== grant.retry_successor_approval_id ||
        identity.package_id !== grant.package_id || identity.package_digest !== grant.package_digest ||
        grant.root_id !== root.root_id || grant.retry_grant_id !== retryGrant.grant_id ||
        consumption.root_id !== root.root_id || consumption.grant_id !== grant.grant_id ||
        consumption.source_approval_id !== identity.source_approval_id ||
        consumption.retry_successor_approval_id !== identity.retry_successor_approval_id ||
        consumption.manual_successor_approval_id !== approvalId ||
        reconciliationConsumption.read_id !== grant.manual_read_id ||
        reconciliationConsumption.root_id !== root.root_id ||
        reconciliationConsumption.grant_id !== grant.grant_id ||
        reconciliationConsumption.retry_successor_approval_id !== identity.retry_successor_approval_id ||
        reconciliationAttestation.source_approval_id !== identity.source_approval_id ||
        reconciliationAttestation.retry_successor_approval_id !== identity.retry_successor_approval_id ||
        reconciliationAttestation.retry_grant_id !== retryGrant.grant_id ||
        reconciliationAttestation.package_id !== identity.package_id ||
        reconciliationAttestation.package_digest !== identity.package_digest ||
        reconciliationAttestation.reconciliation_decision !== grant.reconciliation_decision ||
        reconciliationAttestation.reconciliation_receipt_path !== grant.reconciliation_receipt_path ||
        reconciliationAttestation.reconciliation_receipt_sha256 !== grant.reconciliation_receipt_sha256 ||
        reconciliationAttestation.reconciliation_evidence_digest !== grant.reconciliation_evidence_digest ||
        Number(root.continuation_depth) !== 1 || Number(root.lineage_depth) !== 2 ||
        Number(root.continuation_budget) !== 1 || Number(root.stop_on_any_uncertain) !== 1 ||
        Number(grant.continuation_depth) !== 1 || Number(grant.lineage_depth) !== 2 ||
        Number(grant.continuation_budget) !== 1 || Number(grant.stop_on_any_uncertain) !== 1 ||
        [root, grant].some((row) =>
          Number(row.douyin_upload_budget) !== 1 || Number(row.douyin_submit_budget) !== 1 ||
          Number(row.wechat_channels_upload_budget) !== 1 || Number(row.wechat_channels_submit_budget) !== 1 ||
          Number(row.kuaishou_upload_budget) !== 1 || Number(row.kuaishou_submit_budget) !== 1
        )) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_BINDING_MISMATCH",
        "manual successor缺少完整root/grant/reconciliation/consumption单次绑定",
        409
      );
    }
    const douyinAction = actionIdentities.find((row) => row.platform === "douyin");
    const lineage = this.#manualContinuationEligibility({
      retrySuccessorApprovalId: identity.retry_successor_approval_id,
      sourceApprovalId: identity.source_approval_id,
      packageId: identity.package_id,
      packageDigest: identity.package_digest,
      douyinAccount: douyinAction.account
    });
    this.#assertManualContinuationRoot(root, lineage);
    if (grant.source_approval_id !== root.source_approval_id ||
        grant.retry_successor_approval_id !== root.retry_successor_approval_id ||
        grant.retry_grant_id !== root.retry_grant_id ||
        grant.package_id !== root.package_id || grant.package_digest !== root.package_digest ||
        grant.douyin_account !== root.douyin_account ||
        grant.douyin_asset_sha256 !== root.douyin_asset_sha256 ||
        grant.lineage_snapshot_digest !== root.lineage_snapshot_digest ||
        reconciliationAttestation.douyin_account !== root.douyin_account ||
        reconciliationAttestation.douyin_asset_sha256 !== root.douyin_asset_sha256 ||
        reconciliationAttestation.lineage_snapshot_digest !== root.lineage_snapshot_digest) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_LINEAGE_MISMATCH",
        "manual root/grant/reconciliation与当前不可变primary→retry谱系不一致",
        409
      );
    }
    const retryGrantIssuedMs = Date.parse(retryGrant.issued_at);
    const reconciliationObservedMs = Date.parse(reconciliationAttestation.observed_at);
    const manualGrantIssuedMs = Date.parse(grant.issued_at);
    if (!Number.isFinite(retryGrantIssuedMs) || !Number.isFinite(reconciliationObservedMs) ||
        !Number.isFinite(manualGrantIssuedMs) ||
        !(retryGrantIssuedMs < reconciliationObservedMs &&
          reconciliationObservedMs < manualGrantIssuedMs)) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CAUSAL_ORDER_INVALID",
        "manual continuation必须满足retry grant issued_at < reconciliation observed_at < manual grant issued_at",
        409
      );
    }
    this.#assertMac(
      grant.grant_mac,
      this.#manualContinuationGrantMac(grant),
      "MANUAL_CONTINUATION_GRANT_MAC_INVALID",
      "manual continuation grant不属于当前Host进程或已被篡改"
    );
    this.#assertMac(
      reconciliationAttestation.attestation_mac,
      this.#manualReconciliationAttestationMac(reconciliationAttestation),
      "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID",
      "manual reconciliation Host证明不属于当前Host进程或已被篡改"
    );
    this.#assertMac(
      reconciliationConsumption.consumption_mac,
      this.#manualReconciliationConsumptionMac(reconciliationConsumption),
      "MANUAL_RECONCILIATION_CONSUMPTION_MAC_INVALID",
      "manual reconciliation消费记录已被篡改"
    );
    this.#assertMac(
      consumption.consumption_mac,
      this.#manualGrantConsumptionMac(consumption),
      "MANUAL_CONTINUATION_CONSUMPTION_MAC_INVALID",
      "manual continuation grant消费记录已被篡改"
    );
    const transfers = this.db.prepare(`
      SELECT * FROM platform_publish_manual_claim_transfers
      WHERE manual_successor_approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    if (transfers.length !== PLATFORMS.length ||
        new Set(transfers.map((row) => row.platform)).size !== PLATFORMS.length ||
        PLATFORMS.some((platform) => {
          const action = actions.find((row) => row.platform === platform);
          const prior = lineage.transfers.find((row) => row.platform === platform);
          const transfer = transfers.find((row) => row.platform === platform);
          return !action || !prior || !transfer || transfer.grant_id !== grant.grant_id ||
            transfer.retry_grant_id !== retryGrant.grant_id ||
            transfer.source_approval_id !== identity.source_approval_id ||
            transfer.retry_successor_approval_id !== identity.retry_successor_approval_id ||
            transfer.account !== action.account || transfer.asset_sha256 !== action.asset_sha256 ||
            transfer.account !== prior.account || transfer.asset_sha256 !== prior.asset_sha256 ||
            transfer.source_claimed_at !== prior.source_claimed_at ||
            transfer.retry_transferred_at !== prior.transferred_at;
        })) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_CLAIM_TRANSFER_MISMATCH",
        "manual successor缺少完整且逐字段一致的两段三平台claim transfers",
        409
      );
    }
    for (const transfer of transfers) {
      this.#assertMac(
        transfer.transfer_mac,
        this.#manualClaimTransferMac(transfer),
        "MANUAL_CLAIM_TRANSFER_MAC_INVALID",
        "manual continuation第二段claim transfer已被篡改"
      );
    }
    const read = this.db.prepare(`
      SELECT * FROM platform_creator_read_attestations WHERE consumed_by_approval_id=?
    `).get(approvalId);
    if (!read || read.package_id !== identity.package_id ||
        read.manifest_digest !== identity.package_digest || read.consumed_at === null) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_READ_BINDING_MISMATCH",
        "manual successor缺少与run/package一致且已消费的creator-read Host证明",
        409
      );
    }
    this.#assertAttestationMac(read);
    const creatorReadObservedMs = Date.parse(read.observed_at);
    const creatorReadConsumedMs = Date.parse(read.consumed_at);
    const identityCreatedMs = Date.parse(identity.created_at);
    if (!Number.isFinite(creatorReadObservedMs) || !Number.isFinite(creatorReadConsumedMs) ||
        !Number.isFinite(identityCreatedMs) ||
        creatorReadObservedMs <= manualGrantIssuedMs ||
        creatorReadObservedMs > creatorReadConsumedMs ||
        creatorReadConsumedMs !== identityCreatedMs ||
        !CREATOR_READ_STORAGE_CHANNELS.includes(read.approval_channel)) {
      throw new PlatformBridgeError(
        "MANUAL_CONTINUATION_CONTEXT_CREATOR_READ_CAUSAL_ORDER_INVALID",
        "consumed creator-read必须来自允许通道且满足manual grant issued_at < read observed_at <= consumed_at = successor created_at",
        409
      );
    }
    return {
      identity, run, actions, operations, grant, root, retryGrant,
      consumption, reconciliationConsumption, reconciliationAttestation,
      lineage, transfers, read
    };
  }

  #committedManualZeroActionResumeCandidate(approvalId) {
    requireIdentifier(approvalId, "manual successor approval id");
    const identity = this.db.prepare(`
      SELECT * FROM platform_publish_manual_successor_runs WHERE approval_id=?
    `).get(approvalId);
    if (!identity) return null;
    this.#assertMac(
      identity.identity_mac,
      this.#manualSuccessorIdentityMac(identity),
      "MANUAL_ZERO_ACTION_RESUME_IDENTITY_MAC_INVALID",
      "manual successor identity不属于当前Host进程或已被篡改"
    );
    const runStates = this.db.prepare(`
      SELECT * FROM platform_publish_manual_run_states
      WHERE approval_id=? ORDER BY sequence
    `).all(approvalId);
    const actionIdentities = this.db.prepare(`
      SELECT * FROM platform_publish_manual_actions
      WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    const actionStates = this.db.prepare(`
      SELECT * FROM platform_publish_manual_action_states
      WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END, sequence
    `).all(approvalId);
    const run = this.#manualComposedRun(approvalId);
    const actions = this.#manualComposedActions(approvalId);
    const operations = this.#manualComposedOperations(approvalId);
    const cleanAction = (row) => row && row.upload_attempts === 0 && row.submit_attempts === 0 &&
      row.state === "PENDING" && row.upload_ref === null && row.submission_ref === null &&
      row.management_status === null && row.management_evidence_summary === null &&
      row.final_publication_verified === 0 && row.outcome_code === null &&
      row.diagnostic_code === null && row.diagnostic_stage === null &&
      row.cumulative_submit_attempts === 0 &&
      row.cumulative_upload_attempts === (row.platform === "douyin" ? 2 : 0);
    if (run.state !== "CONSUMED" || run.current_platform !== null || run.outcome_code !== null ||
        operations.length !== 0 || actions.length !== PLATFORMS.length ||
        new Set(actions.map((row) => row.platform)).size !== PLATFORMS.length ||
        PLATFORMS.some((platform) => !cleanAction(actions.find((row) => row.platform === platform)))) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_FORBIDDEN",
        "manual successor已出现operation、attempt、非PENDING动作或非CONSUMED状态；永久禁止zero-action resume",
        409
      );
    }
    if (this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_manual_resume_authorizations
      WHERE manual_successor_approval_id=?
    `).get(approvalId)?.found === 1) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_ALREADY_AUTHORIZED",
        "该manual successor已经消费过唯一一次zero-action resume授权",
        409
      );
    }
    if (runStates.length !== 1 || Number(runStates[0].sequence) !== 1 ||
        runStates[0].previous_state_mac !== null ||
        actionIdentities.length !== PLATFORMS.length ||
        actionStates.length !== PLATFORMS.length ||
        new Set(actionIdentities.map((row) => row.platform)).size !== PLATFORMS.length ||
        new Set(actionStates.map((row) => row.platform)).size !== PLATFORMS.length ||
        actionStates.some((row) => Number(row.sequence) !== 1 || row.previous_state_mac !== null)) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_FACT_CHAIN_INVALID",
        "manual zero-action successor必须仅有初始run/action append-only事实",
        409
      );
    }
    this.#assertMac(
      runStates[0].state_mac,
      this.#manualRunStateMac(runStates[0]),
      "MANUAL_ZERO_ACTION_RESUME_RUN_STATE_MAC_INVALID",
      "manual successor run state不属于当前Host进程或已被篡改"
    );
    for (const row of actionIdentities) {
      this.#assertMac(
        row.action_mac,
        this.#manualActionMac(row),
        "MANUAL_ZERO_ACTION_RESUME_ACTION_MAC_INVALID",
        `${row.platform} manual action identity不属于当前Host进程或已被篡改`
      );
    }
    for (const row of actionStates) {
      this.#assertMac(
        row.state_mac,
        this.#manualActionStateMac(row),
        "MANUAL_ZERO_ACTION_RESUME_ACTION_STATE_MAC_INVALID",
        `${row.platform} manual action state不属于当前Host进程或已被篡改`
      );
    }
    const grant = this.db.prepare(`
      SELECT * FROM platform_publish_manual_continuation_grants WHERE grant_id=?
    `).get(identity.grant_id);
    const root = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_continuation_roots WHERE root_id=?
    `).get(grant.root_id) : null;
    const consumption = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_grant_consumptions
      WHERE grant_id=? AND manual_successor_approval_id=?
    `).get(grant.grant_id, approvalId) : null;
    const retryGrant = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_retry_grants WHERE grant_id=?
    `).get(grant.retry_grant_id) : null;
    const reconciliationConsumption = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_reconciliation_consumptions
      WHERE grant_id=? AND root_id=?
    `).get(grant.grant_id, grant.root_id) : null;
    const reconciliationAttestation = grant ? this.db.prepare(`
      SELECT * FROM platform_publish_manual_reconciliation_attestations
      WHERE read_id=?
    `).get(grant.manual_read_id) : null;
    if (!grant || !root || !consumption || !retryGrant || !reconciliationConsumption ||
        !reconciliationAttestation ||
        identity.source_approval_id !== grant.source_approval_id ||
        identity.retry_successor_approval_id !== grant.retry_successor_approval_id ||
        identity.package_id !== grant.package_id || identity.package_digest !== grant.package_digest ||
        identity.grant_id !== grant.grant_id || grant.root_id !== root.root_id ||
        grant.retry_grant_id !== retryGrant.grant_id ||
        consumption.root_id !== root.root_id ||
        consumption.grant_id !== grant.grant_id ||
        consumption.source_approval_id !== identity.source_approval_id ||
        consumption.retry_successor_approval_id !== identity.retry_successor_approval_id ||
        consumption.manual_successor_approval_id !== identity.approval_id ||
        reconciliationConsumption.read_id !== grant.manual_read_id ||
        reconciliationConsumption.root_id !== root.root_id ||
        reconciliationConsumption.grant_id !== grant.grant_id ||
        reconciliationConsumption.retry_successor_approval_id !== identity.retry_successor_approval_id ||
        reconciliationAttestation.source_approval_id !== identity.source_approval_id ||
        reconciliationAttestation.retry_successor_approval_id !== identity.retry_successor_approval_id ||
        reconciliationAttestation.retry_grant_id !== retryGrant.grant_id ||
        reconciliationAttestation.package_id !== identity.package_id ||
        reconciliationAttestation.package_digest !== identity.package_digest ||
        reconciliationAttestation.reconciliation_decision !== grant.reconciliation_decision ||
        reconciliationAttestation.reconciliation_receipt_path !== grant.reconciliation_receipt_path ||
        reconciliationAttestation.reconciliation_receipt_sha256 !== grant.reconciliation_receipt_sha256 ||
        reconciliationAttestation.reconciliation_evidence_digest !== grant.reconciliation_evidence_digest ||
        Number(root.continuation_depth) !== 1 || Number(root.lineage_depth) !== 2 ||
        Number(root.continuation_budget) !== 1 || Number(root.stop_on_any_uncertain) !== 1 ||
        Number(grant.continuation_depth) !== 1 || Number(grant.lineage_depth) !== 2 ||
        Number(grant.continuation_budget) !== 1 || Number(grant.stop_on_any_uncertain) !== 1 ||
        [root, grant].some((row) =>
          Number(row.douyin_upload_budget) !== 1 || Number(row.douyin_submit_budget) !== 1 ||
          Number(row.wechat_channels_upload_budget) !== 1 || Number(row.wechat_channels_submit_budget) !== 1 ||
          Number(row.kuaishou_upload_budget) !== 1 || Number(row.kuaishou_submit_budget) !== 1
        )) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_LEDGER_BINDING_MISMATCH",
        "manual successor缺少完整root/grant/reconciliation/consumption单次绑定",
        409
      );
    }
    const douyinAction = actionIdentities.find((row) => row.platform === "douyin");
    const lineage = this.#manualContinuationEligibility({
      retrySuccessorApprovalId: identity.retry_successor_approval_id,
      sourceApprovalId: identity.source_approval_id,
      packageId: identity.package_id,
      packageDigest: identity.package_digest,
      douyinAccount: douyinAction.account
    });
    this.#assertManualContinuationRoot(root, lineage);
    if (grant.source_approval_id !== root.source_approval_id ||
        grant.retry_successor_approval_id !== root.retry_successor_approval_id ||
        grant.retry_grant_id !== root.retry_grant_id ||
        grant.package_id !== root.package_id || grant.package_digest !== root.package_digest ||
        grant.douyin_account !== root.douyin_account ||
        grant.douyin_asset_sha256 !== root.douyin_asset_sha256 ||
        grant.lineage_snapshot_digest !== root.lineage_snapshot_digest ||
        reconciliationAttestation.douyin_account !== root.douyin_account ||
        reconciliationAttestation.douyin_asset_sha256 !== root.douyin_asset_sha256 ||
        reconciliationAttestation.lineage_snapshot_digest !== root.lineage_snapshot_digest) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_LINEAGE_MISMATCH",
        "manual root/grant/reconciliation与当前不可变primary→retry谱系不一致",
        409
      );
    }
    this.#assertMac(
      grant.grant_mac,
      this.#manualContinuationGrantMac(grant),
      "MANUAL_CONTINUATION_GRANT_MAC_INVALID",
      "manual continuation grant不属于当前Host进程或已被篡改"
    );
    this.#assertMac(
      reconciliationAttestation.attestation_mac,
      this.#manualReconciliationAttestationMac(reconciliationAttestation),
      "MANUAL_RECONCILIATION_ATTESTATION_MAC_INVALID",
      "manual reconciliation Host证明不属于当前Host进程或已被篡改"
    );
    this.#assertMac(
      reconciliationConsumption.consumption_mac,
      this.#manualReconciliationConsumptionMac(reconciliationConsumption),
      "MANUAL_RECONCILIATION_CONSUMPTION_MAC_INVALID",
      "manual reconciliation消费记录已被篡改"
    );
    this.#assertMac(
      consumption.consumption_mac,
      this.#manualGrantConsumptionMac(consumption),
      "MANUAL_CONTINUATION_CONSUMPTION_MAC_INVALID",
      "manual continuation grant消费记录已被篡改"
    );
    const transfers = this.db.prepare(`
      SELECT * FROM platform_publish_manual_claim_transfers
      WHERE manual_successor_approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
    if (transfers.length !== PLATFORMS.length ||
        new Set(transfers.map((row) => row.platform)).size !== PLATFORMS.length ||
        PLATFORMS.some((platform) => {
          const action = actions.find((row) => row.platform === platform);
          const transfer = transfers.find((row) => row.platform === platform);
          return !action || !transfer || transfer.grant_id !== grant.grant_id ||
            transfer.retry_grant_id !== grant.retry_grant_id ||
            transfer.source_approval_id !== identity.source_approval_id ||
            transfer.retry_successor_approval_id !== identity.retry_successor_approval_id ||
            transfer.account !== action.account || transfer.asset_sha256 !== action.asset_sha256;
        })) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_CLAIM_TRANSFER_MISMATCH",
        "manual successor缺少完整第二段三平台claim transfers",
        409
      );
    }
    for (const transfer of transfers) {
      this.#assertMac(
        transfer.transfer_mac,
        this.#manualClaimTransferMac(transfer),
        "MANUAL_CLAIM_TRANSFER_MAC_INVALID",
        "manual continuation第二段claim transfer已被篡改"
      );
    }
    const read = this.db.prepare(`
      SELECT * FROM platform_creator_read_attestations WHERE consumed_by_approval_id=?
    `).get(approvalId);
    if (!read || read.package_id !== identity.package_id ||
        read.manifest_digest !== identity.package_digest || read.consumed_at === null) {
      throw new PlatformBridgeError(
        "MANUAL_ZERO_ACTION_RESUME_READ_BINDING_MISMATCH",
        "manual successor缺少与run/package一致且已消费的creator-read证明",
        409
      );
    }
    this.#assertAttestationMac(read);
    return {
      identity, run, actions, operations, grant, root, retryGrant,
      consumption, reconciliationConsumption, reconciliationAttestation,
      transfers, read
    };
  }

  getCommittedManualZeroActionResumeCandidate(approvalId) {
    const candidate = this.#committedManualZeroActionResumeCandidate(approvalId);
    if (candidate === null) return null;
    return {
      approvalId: candidate.identity.approval_id,
      approvalRecordDigest: candidate.identity.approval_record_digest,
      approvalEnvelopeDigest: candidate.identity.approval_envelope_digest,
      authorizationId: candidate.identity.authorization_id,
      nonce: candidate.identity.nonce,
      jobId: candidate.identity.job_id,
      jobDigest: candidate.identity.job_digest,
      packageId: candidate.identity.package_id,
      packageDigest: candidate.identity.package_digest,
      outputDir: candidate.identity.output_dir,
      sourceApprovalId: candidate.identity.source_approval_id,
      retrySuccessorApprovalId: candidate.identity.retry_successor_approval_id,
      originalSessionCallId: candidate.identity.session_call_id,
      originalSessionRootCallId: candidate.identity.session_root_call_id,
      manualContinuationGrant: publicManualContinuationGrant(
        candidate.grant, candidate.retryGrant, false
      ),
      readAttestation: {
        readId: candidate.read.read_id,
        receiptPath: candidate.read.receipt_path,
        receiptSha256: candidate.read.receipt_sha256,
        preflightBindingDigest: candidate.read.preflight_binding_digest
      },
      assetClaims: candidate.transfers.map((row) => ({
        platform: row.platform,
        account: row.account,
        assetSha256: row.asset_sha256
      }))
    };
  }

  getConsumedManualContinuationContext(approvalId) {
    const context = this.#consumedManualContinuationContext(approvalId);
    if (context === null) return null;
    const grant = publicManualContinuationGrant(context.grant, context.retryGrant, false);
    return {
      approvalId: context.identity.approval_id,
      approvalRecordDigest: context.identity.approval_record_digest,
      approvalEnvelopeDigest: context.identity.approval_envelope_digest,
      authorizationId: context.identity.authorization_id,
      nonce: context.identity.nonce,
      jobId: context.identity.job_id,
      jobDigest: context.identity.job_digest,
      packageId: context.identity.package_id,
      packageDigest: context.identity.package_digest,
      outputDir: context.identity.output_dir,
      sourceApprovalId: context.identity.source_approval_id,
      retrySuccessorApprovalId: context.identity.retry_successor_approval_id,
      manualContinuationGrant: grant,
      retryBinding: {
        retry_grant_id: grant.retryBinding.retryGrantId,
        prior_approval_id: grant.retryBinding.originalApprovalId,
        recovery_receipt_path: grant.retryBinding.recoveryReceiptPath,
        recovery_receipt_sha256: grant.retryBinding.recoveryReceiptSha256,
        recovery_evidence_digest: grant.retryBinding.recoveryEvidenceDigest,
        recovery_depth: grant.retryBinding.retryDepth
      },
      continuationBinding: {
        manual_continuation_grant_id: grant.grantId,
        uncertain_successor_approval_id: grant.retrySuccessorApprovalId,
        manual_reconciliation_read_id: grant.manualReadId,
        manual_reconciliation_receipt_path: grant.reconciliationReceiptPath,
        manual_reconciliation_receipt_sha256: grant.reconciliationReceiptSha256,
        manual_reconciliation_evidence_digest: grant.reconciliationEvidenceDigest,
        manual_reconciliation_decision: grant.reconciliationDecision,
        continuation_depth: grant.continuationDepth
      },
      run: context.run,
      actions: context.actions,
      operations: context.operations
    };
  }

  acquireCommittedManualZeroActionResumeLease({
    approvalId, approvalRecordDigest, approvalEnvelopeDigest, authorizationId,
    nonce, jobId, jobDigest, packageId, packageDigest, outputDir,
    readId, readReceiptPath, readReceiptSha256, readPreflightBindingDigest,
    assetClaims, manualContinuationGrant, resumeAuthorization,
    expectedExternalOperationFenceDigest = null,
    checkpointExpiresAtMs = null, checkpointNow = null,
    owner, nowMs, leaseMs, at
  }) {
    const claims = validateAssetClaims(assetClaims);
    const reference = normalizeManualContinuationGrantReference(manualContinuationGrant);
    const authorization = normalizeRetryResumeAuthorization(resumeAuthorization);
    if (!Number.isInteger(nowMs) || !Number.isInteger(leaseMs) || leaseMs < 10_000 ||
        typeof at !== "string" || Date.parse(at) !== nowMs) {
      throw new PlatformBridgeError("MANUAL_ZERO_ACTION_RESUME_AUTH_INVALID", "manual zero-action resume lease时间参数无效", 409);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      ({ nowMs, at } = checkpointTransactionTime({
        checkpointExpiresAtMs, checkpointNow, nowMs, at
      }));
      if (expectedExternalOperationFenceDigest !== null &&
          (!HEX64.test(expectedExternalOperationFenceDigest) ||
            this.externalOperationFenceDigest() !== expectedExternalOperationFenceDigest)) {
        throw new PlatformBridgeError(
          "LOGIN_CHECKPOINT_COMMIT_HANDLE_FENCE_CHANGED",
          "登录checkpoint lookup后的外部operation fence在原子resume事务内已漂移",
          409
        );
      }
      const candidate = this.#committedManualZeroActionResumeCandidate(approvalId);
      if (candidate === null) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_NOT_SUCCESSOR",
          "只有已消费manual grant但尚无任何外部动作的同一manual successor允许resume",
          409
        );
      }
      const identity = candidate.identity;
      const expected = {
        approval_record_digest: approvalRecordDigest,
        approval_envelope_digest: approvalEnvelopeDigest,
        authorization_id: authorizationId,
        nonce,
        job_id: jobId,
        job_digest: jobDigest,
        package_id: packageId,
        package_digest: packageDigest,
        output_dir: outputDir
      };
      if (Object.entries(expected).some(([key, value]) => identity[key] !== value) ||
          candidate.read.read_id !== readId || candidate.read.receipt_path !== readReceiptPath ||
          candidate.read.receipt_sha256 !== readReceiptSha256 ||
          candidate.read.preflight_binding_digest !== readPreflightBindingDigest ||
          candidate.grant.grant_id !== reference.grantId ||
          candidate.grant.source_approval_id !== reference.sourceApprovalId ||
          candidate.grant.retry_successor_approval_id !== reference.retrySuccessorApprovalId ||
          candidate.grant.reconciliation_receipt_path !== reference.reconciliationReceiptPath ||
          candidate.grant.reconciliation_receipt_sha256 !== reference.reconciliationReceiptSha256 ||
          candidate.grant.reconciliation_evidence_digest !== reference.reconciliationEvidenceDigest) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_INPUT_BINDING_MISMATCH",
          "manual job/approval/manifest/read/grant未与已消费successor逐字段一致",
          409
        );
      }
      const transferClaims = new Map(candidate.transfers.map((row) => [row.platform, row]));
      if (claims.some((claim) => {
        const transfer = transferClaims.get(claim.platform);
        return !transfer || transfer.account !== claim.account || transfer.asset_sha256 !== claim.assetSha256;
      })) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_CLAIM_BINDING_MISMATCH",
          "当前manifest三平台账号/资产摘要与manual claim transfers不一致",
          409
        );
      }
      if (identity.session_call_id !== `human-publish-${authorization.humanMessageIdSha256}` ||
          identity.session_root_call_id !== authorization.sessionRootCallId) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_ORIGINAL_INTENT_REQUIRED",
          "manual zero-action resume只接受首次commit的同一原始人工消息与human intent绑定",
          409
        );
      }
      this.#leaseAvailable(nowMs);
      const currentLease = this.db.prepare(`
        SELECT owner, fencing_epoch, expires_at FROM platform_cdp_global_lease WHERE singleton=1
      `).get();
      if (!Number.isInteger(candidate.run.lease_epoch) || candidate.run.lease_epoch < 1 ||
          typeof candidate.run.lease_owner !== "string" || !currentLease ||
          currentLease.fencing_epoch < candidate.run.lease_epoch ||
          (currentLease.fencing_epoch === candidate.run.lease_epoch &&
            (currentLease.owner !== candidate.run.lease_owner || currentLease.expires_at > nowMs))) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_OLD_LEASE_NOT_EXPIRED",
          "manual首次commit fenced lease尚未明确过期或账本epoch不一致",
          409
        );
      }
      const row = {
        manual_successor_approval_id: approvalId,
        human_message_id_sha256: authorization.humanMessageIdSha256,
        authorization_text_sha256: authorization.authorizationTextSha256,
        session_call_id: authorization.sessionCallId,
        session_root_call_id: authorization.sessionRootCallId,
        session_binding_digest: authorization.sessionBindingDigest,
        authorized_at: at
      };
      this.db.prepare(`
        INSERT INTO platform_publish_manual_resume_authorizations(
          manual_successor_approval_id, human_message_id_sha256,
          authorization_text_sha256, session_call_id, session_root_call_id,
          session_binding_digest, authorized_at, authorization_mac
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.manual_successor_approval_id, row.human_message_id_sha256,
        row.authorization_text_sha256, row.session_call_id,
        row.session_root_call_id, row.session_binding_digest,
        row.authorized_at, this.#manualResumeAuthorizationMac(row)
      );
      const lease = this.#replaceLease(owner, nowMs, leaseMs, at);
      this.#insertManualRunState({
        approvalId,
        state: "CONSUMED",
        leaseOwner: owner,
        leaseEpoch: lease.epoch,
        at
      });
      for (const action of candidate.actions) {
        this.#insertManualActionState({
          approvalId,
          platform: action.platform,
          uploadAttempts: 0,
          submitAttempts: 0,
          cumulativeUploadAttempts: action.cumulative_upload_attempts,
          cumulativeSubmitAttempts: action.cumulative_submit_attempts,
          state: "PENDING",
          at
        });
      }
      this.#event(
        approvalId, "MANUAL_ZERO_ACTION_COMMIT_RESUMED", at,
        null, null, "SAME_ORIGINAL_HUMAN_INTENT_AUTHORIZED"
      );
      this.db.exec("COMMIT");
      return lease;
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("manual_resume_authorizations_append_only") ||
          String(error?.message ?? "").includes("UNIQUE constraint failed")) {
        throw new PlatformBridgeError(
          "MANUAL_ZERO_ACTION_RESUME_ALREADY_AUTHORIZED",
          "该manual successor已消费过唯一一次zero-action resume授权",
          409
        );
      }
      throw error;
    }
  }

  hasAssetClaim(platform, account, assetSha256) {
    if (!PLATFORMS.includes(platform) || typeof account !== "string" || account.length < 1 || account.length > 300 || !HEX64.test(assetSha256 ?? "")) {
      throw new PlatformBridgeError("ASSET_CLAIM_LOOKUP_INVALID", "Host资产摘要claim查询无效", 409);
    }
    return this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_asset_claims
      WHERE platform = ? AND account = ? AND asset_sha256 = ?
    `).get(platform, account, assetSha256)?.found === 1;
  }

  acquireRecoveryLease(approvalId, owner, nowMs, leaseMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#leaseAvailable(nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const run = this.#manualComposedRun(approvalId);
        if (!run || run.state !== "RUNNING") {
          throw new PlatformBridgeError(
            "MANUAL_CONTINUATION_RECOVERY_FORBIDDEN",
            "manual successor仅RUNNING中断可本地封账；零动作必须走唯一resume，UNCERTAIN永久停机",
            409
          );
        }
        const lease = this.#replaceLease(owner, nowMs, leaseMs, at);
        this.#insertManualRunState({
          approvalId,
          state: run.state,
          currentPlatform: run.current_platform,
          outcomeCode: run.outcome_code,
          leaseOwner: owner,
          leaseEpoch: lease.epoch,
          at
        });
        this.#event(approvalId, "RECOVERY_LEASE_ACQUIRED", at);
        this.db.exec("COMMIT");
        return lease;
      }
      const run = this.db.prepare(`SELECT state FROM ${tables.runs} WHERE approval_id = ?`).get(approvalId);
      if (!run || !["CONSUMED", "RUNNING", "RECOVERY_REVIEW_REQUIRED", "SUBMITTED_ALL"].includes(run.state)) {
        throw new PlatformBridgeError("RECOVERY_NOT_AVAILABLE", "该任务不处于可对账状态", 409);
      }
      const lease = this.#replaceLease(owner, nowMs, leaseMs, at);
      this.db.prepare(`UPDATE ${tables.runs} SET lease_owner = ?, lease_epoch = ?, updated_at = ? WHERE approval_id = ?`).run(owner, lease.epoch, at, approvalId);
      this.#event(approvalId, "RECOVERY_LEASE_ACQUIRED", at);
      this.db.exec("COMMIT");
      return lease;
    } catch (error) {
      rollback(this.db);
      throw error;
    }
  }

  heartbeatLease(owner, lease, nowMs, leaseMs, at) {
    leaseParts(lease);
    const result = this.db.prepare(`
      UPDATE platform_cdp_global_lease SET expires_at = ?, updated_at = ?
      WHERE singleton = 1 AND owner = ? AND lease_token = ? AND fencing_epoch = ? AND expires_at > ?
    `).run(nowMs + leaseMs, at, owner, lease.token, lease.epoch, nowMs);
    if (result.changes !== 1) throw new PlatformBridgeError("CDP_LEASE_LOST", "全局CDP lease已丢失，禁止继续点击", 409);
  }

  releaseLease(owner, lease) {
    leaseParts(lease);
    this.db.prepare(`
      UPDATE platform_cdp_global_lease SET expires_at = 0, updated_at = ?
      WHERE singleton = 1 AND owner = ? AND lease_token = ? AND fencing_epoch = ?
    `).run(new Date().toISOString(), owner, lease.token, lease.epoch);
  }

  beginUpload(approvalId, platform, owner, lease, nowMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const run = this.#manualComposedRun(approvalId);
        const action = this.#manualComposedActions(approvalId).find((row) => row.platform === platform);
        if (!run || run.lease_owner !== owner || run.lease_epoch !== lease.epoch ||
            !["CONSUMED", "RUNNING"].includes(run.state) || !action ||
            action.state !== "PENDING" || action.upload_attempts !== 0 ||
            action.submit_attempts !== 0 ||
            (platform === "douyin" ? action.cumulative_upload_attempts !== 2 : action.cumulative_upload_attempts !== 0)) {
          throw new PlatformBridgeError("UPLOAD_ALREADY_ATTEMPTED", `${platform}人工裁决续发上传动作不可再次执行`, 409);
        }
        const operation = this.#insertManualOperation({
          approvalId,
          platform,
          phase: "UPLOAD",
          cumulativeAttemptOrdinal: action.cumulative_upload_attempts + 1,
          at
        });
        this.#insertManualOperationState({ operationId: operation.operation_id, state: "STARTED", at });
        this.#insertManualActionState({
          approvalId,
          platform,
          uploadAttempts: 1,
          submitAttempts: 0,
          cumulativeUploadAttempts: action.cumulative_upload_attempts + 1,
          cumulativeSubmitAttempts: action.cumulative_submit_attempts,
          state: "UPLOADING",
          at
        });
        this.#insertManualRunState({
          approvalId,
          state: "RUNNING",
          currentPlatform: platform,
          leaseOwner: owner,
          leaseEpoch: lease.epoch,
          at
        });
        this.#event(approvalId, "EXTERNAL_OPERATION_STARTED", at, platform, "UPLOAD");
        this.db.exec("COMMIT");
        return;
      }
      const run = this.db.prepare(`SELECT state, lease_owner, lease_epoch FROM ${tables.runs} WHERE approval_id = ?`).get(approvalId);
      const action = this.db.prepare(`SELECT state, upload_attempts, submit_attempts FROM ${tables.actions} WHERE approval_id = ? AND platform = ?`).get(approvalId, platform);
      if (!run || run.lease_owner !== owner || run.lease_epoch !== lease.epoch || !["CONSUMED", "RUNNING"].includes(run.state) || !action || action.state !== "PENDING" || action.upload_attempts !== 0 || action.submit_attempts !== 0) {
        throw new PlatformBridgeError("UPLOAD_ALREADY_ATTEMPTED", `${platform}上传动作不可再次执行`, 409);
      }
      this.db.prepare(`
        INSERT INTO ${tables.operations}(approval_id, platform, phase, attempt, state, started_at)
        VALUES(?, ?, 'UPLOAD', 1, 'STARTED', ?)
      `).run(approvalId, platform, at);
      this.db.prepare(`UPDATE ${tables.actions} SET upload_attempts = 1, state = 'UPLOADING', updated_at = ? WHERE approval_id = ? AND platform = ?`).run(at, approvalId, platform);
      this.db.prepare(`UPDATE ${tables.runs} SET state = 'RUNNING', current_platform = ?, updated_at = ? WHERE approval_id = ?`).run(platform, at, approvalId);
      this.#event(approvalId, "EXTERNAL_OPERATION_STARTED", at, platform, "UPLOAD");
      this.db.exec("COMMIT");
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) throw new PlatformBridgeError("UPLOAD_ALREADY_ATTEMPTED", `${platform}上传动作不可再次执行`, 409);
      throw error;
    }
  }

  finishUpload(approvalId, platform, uploadRef, recovery, owner, lease, nowMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const operation = this.#manualComposedOperations(approvalId).find((row) =>
          row.platform === platform && row.phase === "UPLOAD" && row.state === "STARTED"
        );
        const action = this.#manualComposedActions(approvalId).find((row) => row.platform === platform);
        if (!operation || !action || action.state !== "UPLOADING" || action.upload_attempts !== 1) {
          throw new PlatformBridgeError("LEDGER_STATE", `${platform}人工裁决续发上传状态转换失败`, 500);
        }
        this.#insertManualOperationState({
          operationId: operation.operation_id,
          state: "ACCEPTED",
          externalRef: uploadRef,
          outcomeCode: "UPLOAD_ACCEPTED",
          recoveryReceiptPath: recovery.path,
          recoveryReceiptSha256: recovery.sha256,
          finishedAt: at,
          at
        });
        this.#insertManualActionState({
          approvalId,
          platform,
          uploadAttempts: action.upload_attempts,
          submitAttempts: action.submit_attempts,
          cumulativeUploadAttempts: action.cumulative_upload_attempts,
          cumulativeSubmitAttempts: action.cumulative_submit_attempts,
          state: "UPLOADED",
          uploadRef,
          outcomeCode: "UPLOAD_ACCEPTED",
          at
        });
        this.#event(approvalId, "EXTERNAL_OPERATION_ACCEPTED", at, platform, "UPLOAD", "UPLOAD_ACCEPTED");
        this.db.exec("COMMIT");
        return;
      }
      const op = this.db.prepare(`
        UPDATE ${tables.operations}
        SET state='ACCEPTED', external_ref=?, outcome_code='UPLOAD_ACCEPTED', recovery_receipt_path=?, recovery_receipt_sha256=?, finished_at=?
        WHERE approval_id=? AND platform=? AND phase='UPLOAD' AND state='STARTED'
      `).run(uploadRef, recovery.path, recovery.sha256, at, approvalId, platform);
      const action = this.db.prepare(`
        UPDATE ${tables.actions} SET state = 'UPLOADED', upload_ref = ?, outcome_code = 'UPLOAD_ACCEPTED', updated_at = ?
        WHERE approval_id = ? AND platform = ? AND state = 'UPLOADING' AND upload_attempts = 1
      `).run(uploadRef, at, approvalId, platform);
      if (op.changes !== 1 || action.changes !== 1) throw new PlatformBridgeError("LEDGER_STATE", `${platform}上传状态转换失败`, 500);
      this.#event(approvalId, "EXTERNAL_OPERATION_ACCEPTED", at, platform, "UPLOAD", "UPLOAD_ACCEPTED");
      this.db.exec("COMMIT");
    } catch (error) { rollback(this.db); throw error; }
  }

  beginSubmit(approvalId, platform, owner, lease, nowMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const run = this.#manualComposedRun(approvalId);
        const action = this.#manualComposedActions(approvalId).find((row) => row.platform === platform);
        if (!run || run.lease_owner !== owner || run.lease_epoch !== lease.epoch ||
            run.state !== "RUNNING" || !action || action.state !== "UPLOADED" ||
            action.upload_attempts !== 1 || action.submit_attempts !== 0 ||
            action.cumulative_submit_attempts !== 0) {
          throw new PlatformBridgeError("SUBMIT_ALREADY_ATTEMPTED", `${platform}人工裁决续发提交动作不可再次执行`, 409);
        }
        const operation = this.#insertManualOperation({
          approvalId,
          platform,
          phase: "SUBMIT",
          cumulativeAttemptOrdinal: 1,
          at
        });
        this.#insertManualOperationState({ operationId: operation.operation_id, state: "STARTED", at });
        this.#insertManualActionState({
          approvalId,
          platform,
          uploadAttempts: action.upload_attempts,
          submitAttempts: 1,
          cumulativeUploadAttempts: action.cumulative_upload_attempts,
          cumulativeSubmitAttempts: 1,
          state: "SUBMITTING",
          uploadRef: action.upload_ref,
          at
        });
        this.#event(approvalId, "EXTERNAL_OPERATION_STARTED", at, platform, "SUBMIT");
        this.db.exec("COMMIT");
        return;
      }
      const run = this.db.prepare(`SELECT lease_owner, lease_epoch FROM ${tables.runs} WHERE approval_id = ?`).get(approvalId);
      if (!run || run.lease_owner !== owner || run.lease_epoch !== lease.epoch) throw new PlatformBridgeError("CDP_LEASE_LOST", "发布任务fencing epoch已变化", 409);
      this.db.prepare(`
        INSERT INTO ${tables.operations}(approval_id, platform, phase, attempt, state, started_at)
        VALUES(?, ?, 'SUBMIT', 1, 'STARTED', ?)
      `).run(approvalId, platform, at);
      const action = this.db.prepare(`
        UPDATE ${tables.actions} SET submit_attempts = 1, state = 'SUBMITTING', updated_at = ?
        WHERE approval_id = ? AND platform = ? AND state = 'UPLOADED' AND upload_attempts = 1 AND submit_attempts = 0
      `).run(at, approvalId, platform);
      if (action.changes !== 1) throw new PlatformBridgeError("SUBMIT_ALREADY_ATTEMPTED", `${platform}提交动作不可再次执行`, 409);
      this.#event(approvalId, "EXTERNAL_OPERATION_STARTED", at, platform, "SUBMIT");
      this.db.exec("COMMIT");
    } catch (error) {
      rollback(this.db);
      if (String(error?.message ?? "").includes("UNIQUE constraint failed")) throw new PlatformBridgeError("SUBMIT_ALREADY_ATTEMPTED", `${platform}提交动作不可再次执行`, 409);
      throw error;
    }
  }

  finishSubmit(approvalId, platform, submissionRef, managementStatus, managementEvidenceSummary, recovery, owner, lease, nowMs, at) {
    const management = validateManagementMetadata(platform, managementStatus, managementEvidenceSummary);
    const submitOutcomeCode = `SUBMIT_MANAGEMENT_${management.status}`;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const operation = this.#manualComposedOperations(approvalId).find((row) =>
          row.platform === platform && row.phase === "SUBMIT" && row.state === "STARTED"
        );
        const action = this.#manualComposedActions(approvalId).find((row) => row.platform === platform);
        if (!operation || !action || action.state !== "SUBMITTING" || action.submit_attempts !== 1) {
          throw new PlatformBridgeError("LEDGER_STATE", `${platform}人工裁决续发提交状态转换失败`, 500);
        }
        this.#insertManualOperationState({
          operationId: operation.operation_id,
          state: "ACCEPTED",
          externalRef: submissionRef,
          outcomeCode: submitOutcomeCode,
          recoveryReceiptPath: recovery.path,
          recoveryReceiptSha256: recovery.sha256,
          finishedAt: at,
          at
        });
        this.#insertManualActionState({
          approvalId,
          platform,
          uploadAttempts: action.upload_attempts,
          submitAttempts: action.submit_attempts,
          cumulativeUploadAttempts: action.cumulative_upload_attempts,
          cumulativeSubmitAttempts: action.cumulative_submit_attempts,
          state: "SUBMITTED",
          uploadRef: action.upload_ref,
          submissionRef,
          managementStatus: management.status,
          managementEvidenceSummary: management.serialized,
          outcomeCode: submitOutcomeCode,
          at
        });
        this.#event(approvalId, "EXTERNAL_OPERATION_ACCEPTED", at, platform, "SUBMIT", submitOutcomeCode);
        this.db.exec("COMMIT");
        return;
      }
      const op = this.db.prepare(`
        UPDATE ${tables.operations}
        SET state='ACCEPTED', external_ref=?, outcome_code=?, recovery_receipt_path=?, recovery_receipt_sha256=?, finished_at=?
        WHERE approval_id=? AND platform=? AND phase='SUBMIT' AND state='STARTED'
      `).run(submissionRef, submitOutcomeCode, recovery.path, recovery.sha256, at, approvalId, platform);
      const action = this.db.prepare(`
        UPDATE ${tables.actions} SET state = 'SUBMITTED', submission_ref = ?, management_status = ?,
          management_evidence_summary = ?, final_publication_verified = 0, outcome_code = ?, updated_at = ?
        WHERE approval_id = ? AND platform = ? AND state = 'SUBMITTING' AND submit_attempts = 1
      `).run(submissionRef, management.status, management.serialized, submitOutcomeCode, at, approvalId, platform);
      if (op.changes !== 1 || action.changes !== 1) throw new PlatformBridgeError("LEDGER_STATE", `${platform}提交状态转换失败`, 500);
      this.#event(approvalId, "EXTERNAL_OPERATION_ACCEPTED", at, platform, "SUBMIT", submitOutcomeCode);
      this.db.exec("COMMIT");
    } catch (error) { rollback(this.db); throw error; }
  }

  markOperationOutcome(approvalId, platform, phase, outcomeCode, certainty, owner, lease, nowMs, at, diagnostic = null) {
    const normalizedPhase = phase === "upload" ? "UPLOAD" : "SUBMIT";
    const definitive = certainty === "DEFINITIVE_NOT_APPLIED";
    const actionState = `${normalizedPhase}_${definitive ? "FAILED" : "UNCERTAIN"}`;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const operation = this.#manualComposedOperations(approvalId).find((row) =>
          row.platform === platform && row.phase === normalizedPhase && row.state === "STARTED"
        );
        const action = this.#manualComposedActions(approvalId).find((row) => row.platform === platform);
        const expectedState = normalizedPhase === "UPLOAD" ? "UPLOADING" : "SUBMITTING";
        if (!operation || !action || action.state !== expectedState) {
          throw new PlatformBridgeError("LEDGER_STATE", `${platform}人工裁决续发外部动作终态转换失败`, 500);
        }
        const safeDiagnostic = !definitive && platform === "douyin" && normalizedPhase === "UPLOAD"
          ? normalizeManualDiagnostic(diagnostic)
          : { code: null, stage: null };
        this.#insertManualOperationState({
          operationId: operation.operation_id,
          state: definitive ? "DEFINITIVE_FAILED" : "UNCERTAIN",
          outcomeCode,
          diagnosticCode: safeDiagnostic.code,
          diagnosticStage: safeDiagnostic.stage,
          finishedAt: at,
          at
        });
        this.#insertManualActionState({
          approvalId,
          platform,
          uploadAttempts: action.upload_attempts,
          submitAttempts: action.submit_attempts,
          cumulativeUploadAttempts: action.cumulative_upload_attempts,
          cumulativeSubmitAttempts: action.cumulative_submit_attempts,
          state: actionState,
          uploadRef: action.upload_ref,
          submissionRef: action.submission_ref,
          outcomeCode,
          diagnosticCode: safeDiagnostic.code,
          diagnosticStage: safeDiagnostic.stage,
          at
        });
        for (const pending of this.#manualComposedActions(approvalId).filter((row) => row.state === "PENDING")) {
          this.#insertManualActionState({
            approvalId,
            platform: pending.platform,
            uploadAttempts: pending.upload_attempts,
            submitAttempts: pending.submit_attempts,
            cumulativeUploadAttempts: pending.cumulative_upload_attempts,
            cumulativeSubmitAttempts: pending.cumulative_submit_attempts,
            state: "NOT_ATTEMPTED_PARTIAL_STOP",
            outcomeCode: "STOP_REMAINING",
            at
          });
        }
        const submitted = this.#manualComposedActions(approvalId)
          .filter((row) => row.state === "SUBMITTED").length;
        const batchState = definitive
          ? (submitted > 0 ? "PARTIAL_FAILED" : "FAILED_NO_SUBMISSION")
          : (submitted > 0 ? "PARTIAL_UNCERTAIN" : "UNCERTAIN_NO_SUBMISSION");
        const run = this.#manualComposedRun(approvalId);
        this.#insertManualRunState({
          approvalId,
          state: batchState,
          currentPlatform: platform,
          outcomeCode,
          leaseOwner: run.lease_owner,
          leaseEpoch: run.lease_epoch,
          at
        });
        this.#event(
          approvalId,
          definitive ? "EXTERNAL_OPERATION_DEFINITIVE_FAILED" : "EXTERNAL_OPERATION_UNCERTAIN",
          at, platform, normalizedPhase, outcomeCode
        );
        this.db.exec("COMMIT");
        return batchState;
      }
      const op = this.db.prepare(`
        UPDATE ${tables.operations} SET state=?, outcome_code=?, finished_at=?
        WHERE approval_id=? AND platform=? AND phase=? AND state='STARTED'
      `).run(definitive ? "DEFINITIVE_FAILED" : "UNCERTAIN", outcomeCode, at, approvalId, platform, normalizedPhase);
      const action = this.db.prepare(`
        UPDATE ${tables.actions} SET state=?, outcome_code=?, updated_at=?
        WHERE approval_id=? AND platform=? AND state=?
      `).run(actionState, outcomeCode, at, approvalId, platform, normalizedPhase === "UPLOAD" ? "UPLOADING" : "SUBMITTING");
      if (op.changes !== 1 || action.changes !== 1) throw new PlatformBridgeError("LEDGER_STATE", `${platform}外部动作终态转换失败`, 500);
      this.db.prepare(`
        UPDATE ${tables.actions} SET state = 'NOT_ATTEMPTED_PARTIAL_STOP', outcome_code = 'STOP_REMAINING', updated_at = ?
        WHERE approval_id = ? AND state = 'PENDING'
      `).run(at, approvalId);
      const submitted = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM ${tables.actions} WHERE approval_id = ? AND state = 'SUBMITTED'`).get(approvalId).count);
      const batchState = definitive
        ? (submitted > 0 ? "PARTIAL_FAILED" : "FAILED_NO_SUBMISSION")
        : (submitted > 0 ? "PARTIAL_UNCERTAIN" : "UNCERTAIN_NO_SUBMISSION");
      this.db.prepare(`
        UPDATE ${tables.runs} SET state = ?, current_platform = ?, outcome_code = ?, updated_at = ?
        WHERE approval_id = ?
      `).run(batchState, platform, outcomeCode, at, approvalId);
      this.#event(approvalId, definitive ? "EXTERNAL_OPERATION_DEFINITIVE_FAILED" : "EXTERNAL_OPERATION_UNCERTAIN", at, platform, normalizedPhase, outcomeCode);
      this.db.exec("COMMIT");
      return batchState;
    } catch (error) { rollback(this.db); throw error; }
  }

  finishRun(approvalId, owner, lease, nowMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      const actions = this.getActions(approvalId);
      const outcomeCode = deriveSubmittedBatchOutcome(actions);
      if (tables.manual) {
        const run = this.#manualComposedRun(approvalId);
        if (!run || run.state !== "RUNNING") {
          throw new PlatformBridgeError("LEDGER_STATE", "人工裁决续发任务终态转换失败", 500);
        }
        this.#insertManualRunState({
          approvalId,
          state: "SUBMITTED_ALL",
          outcomeCode,
          leaseOwner: run.lease_owner,
          leaseEpoch: run.lease_epoch,
          at
        });
        this.#event(approvalId, "BATCH_SUBMITTED_ALL", at, null, null, outcomeCode);
        this.db.exec("COMMIT");
        return outcomeCode;
      }
      const result = this.db.prepare(`
        UPDATE ${tables.runs} SET state = 'SUBMITTED_ALL', current_platform = NULL,
          outcome_code = ?, updated_at = ?
        WHERE approval_id = ? AND state = 'RUNNING'
      `).run(outcomeCode, at, approvalId);
      if (result.changes !== 1) throw new PlatformBridgeError("LEDGER_STATE", "发布任务终态转换失败", 500);
      this.#event(approvalId, "BATCH_SUBMITTED_ALL", at, null, null, outcomeCode);
      this.db.exec("COMMIT");
      return outcomeCode;
    } catch (error) { rollback(this.db); throw error; }
  }

  failBeforeExternal(approvalId, outcomeCode, owner, lease, nowMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const run = this.#manualComposedRun(approvalId);
        if (!run || run.state !== "CONSUMED" || this.#manualComposedOperations(approvalId).length !== 0) {
          throw new PlatformBridgeError("LEDGER_STATE", "人工裁决续发外部动作前失败状态转换失败", 500);
        }
        for (const action of this.#manualComposedActions(approvalId)) {
          if (action.state !== "PENDING") {
            throw new PlatformBridgeError("LEDGER_STATE", "人工裁决续发零动作失败前action非PENDING", 500);
          }
          this.#insertManualActionState({
            approvalId,
            platform: action.platform,
            uploadAttempts: 0,
            submitAttempts: 0,
            cumulativeUploadAttempts: action.cumulative_upload_attempts,
            cumulativeSubmitAttempts: action.cumulative_submit_attempts,
            state: "NOT_ATTEMPTED_PARTIAL_STOP",
            outcomeCode,
            at
          });
        }
        this.#insertManualRunState({
          approvalId,
          state: "FAILED_NO_SUBMISSION",
          outcomeCode,
          leaseOwner: run.lease_owner,
          leaseEpoch: run.lease_epoch,
          at
        });
        this.#event(approvalId, "FAILED_BEFORE_EXTERNAL_OPERATION", at, null, null, outcomeCode);
        this.db.exec("COMMIT");
        return;
      }
      this.db.prepare(`UPDATE ${tables.actions} SET state='NOT_ATTEMPTED_PARTIAL_STOP', outcome_code=?, updated_at=? WHERE approval_id=? AND state='PENDING'`).run(outcomeCode, at, approvalId);
      const result = this.db.prepare(`UPDATE ${tables.runs} SET state='FAILED_NO_SUBMISSION', outcome_code=?, updated_at=? WHERE approval_id=? AND state='CONSUMED'`).run(outcomeCode, at, approvalId);
      if (result.changes !== 1) throw new PlatformBridgeError("LEDGER_STATE", "外部动作前失败状态转换失败", 500);
      this.#event(approvalId, "FAILED_BEFORE_EXTERNAL_OPERATION", at, null, null, outcomeCode);
      this.db.exec("COMMIT");
    } catch (error) { rollback(this.db); throw error; }
  }

  reconcileInterrupted(approvalId, owner, lease, nowMs, at) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.#assertLease(owner, lease, nowMs);
      const tables = this.#tablesForApproval(approvalId);
      if (tables.manual) {
        const operations = this.#manualComposedOperations(approvalId);
        const started = operations.filter((row) => row.state === "STARTED");
        if (started.length === 0) {
          if (operations.length > 0) {
            const actions = this.#manualComposedActions(approvalId);
            if (actions.every((row) => row.state === "SUBMITTED")) {
              const outcomeCode = deriveSubmittedBatchOutcome(actions);
              const run = this.#manualComposedRun(approvalId);
              this.#insertManualRunState({
                approvalId,
                state: "SUBMITTED_ALL",
                outcomeCode,
                leaseOwner: run.lease_owner,
                leaseEpoch: run.lease_epoch,
                at
              });
              this.#event(approvalId, "BATCH_SUBMITTED_ALL", at, null, null, outcomeCode);
              this.db.exec("COMMIT");
              return { state: "SUBMITTED_ALL", outcomeCode, started: [] };
            }
            for (const pending of actions.filter((row) => row.state === "PENDING")) {
              this.#insertManualActionState({
                approvalId,
                platform: pending.platform,
                uploadAttempts: pending.upload_attempts,
                submitAttempts: pending.submit_attempts,
                cumulativeUploadAttempts: pending.cumulative_upload_attempts,
                cumulativeSubmitAttempts: pending.cumulative_submit_attempts,
                state: "NOT_ATTEMPTED_PARTIAL_STOP",
                outcomeCode: "MANUAL_INTERRUPTED_AFTER_ACCEPTED_OPERATION_STOPPED",
                at
              });
            }
            const run = this.#manualComposedRun(approvalId);
            this.#insertManualRunState({
              approvalId,
              state: "PARTIAL_FAILED",
              outcomeCode: "MANUAL_INTERRUPTED_AFTER_ACCEPTED_OPERATION_STOPPED",
              leaseOwner: run.lease_owner,
              leaseEpoch: run.lease_epoch,
              at
            });
            this.#event(
              approvalId, "MANUAL_INTERRUPTED_AFTER_ACCEPTED_OPERATION_STOPPED", at,
              null, null, "MANUAL_INTERRUPTED_AFTER_ACCEPTED_OPERATION_STOPPED"
            );
            this.db.exec("COMMIT");
            return {
              state: "PARTIAL_FAILED",
              outcomeCode: "MANUAL_INTERRUPTED_AFTER_ACCEPTED_OPERATION_STOPPED",
              started: []
            };
          }
          throw new PlatformBridgeError(
            "MANUAL_ZERO_ACTION_RESUME_AUTH_REQUIRED",
            "manual successor尚无外部operation；必须以新的当前turn人工发布原话走唯一zero-action resume",
            409
          );
        }
        for (const operation of started) {
          const action = this.#manualComposedActions(approvalId)
            .find((row) => row.platform === operation.platform);
          const actionState = operation.phase === "UPLOAD" ? "UPLOAD_UNCERTAIN" : "SUBMIT_UNCERTAIN";
          this.#insertManualOperationState({
            operationId: operation.operation_id,
            state: "UNCERTAIN",
            outcomeCode: "PROCESS_INTERRUPTED_RECONCILE_REQUIRED",
            finishedAt: at,
            at
          });
          this.#insertManualActionState({
            approvalId,
            platform: action.platform,
            uploadAttempts: action.upload_attempts,
            submitAttempts: action.submit_attempts,
            cumulativeUploadAttempts: action.cumulative_upload_attempts,
            cumulativeSubmitAttempts: action.cumulative_submit_attempts,
            state: actionState,
            uploadRef: action.upload_ref,
            submissionRef: action.submission_ref,
            outcomeCode: "PROCESS_INTERRUPTED_RECONCILE_REQUIRED",
            at
          });
          this.#event(
            approvalId, "INTERRUPTED_OPERATION_RECONCILED_UNCERTAIN", at,
            operation.platform, operation.phase, "PROCESS_INTERRUPTED_RECONCILE_REQUIRED"
          );
        }
        for (const pending of this.#manualComposedActions(approvalId).filter((row) => row.state === "PENDING")) {
          this.#insertManualActionState({
            approvalId,
            platform: pending.platform,
            uploadAttempts: pending.upload_attempts,
            submitAttempts: pending.submit_attempts,
            cumulativeUploadAttempts: pending.cumulative_upload_attempts,
            cumulativeSubmitAttempts: pending.cumulative_submit_attempts,
            state: "NOT_ATTEMPTED_PARTIAL_STOP",
            outcomeCode: "STOP_REMAINING",
            at
          });
        }
        const submitted = this.#manualComposedActions(approvalId)
          .filter((row) => row.state === "SUBMITTED").length;
        const state = submitted > 0 ? "PARTIAL_UNCERTAIN" : "UNCERTAIN_NO_SUBMISSION";
        const run = this.#manualComposedRun(approvalId);
        this.#insertManualRunState({
          approvalId,
          state,
          outcomeCode: "PROCESS_INTERRUPTED_RECONCILE_REQUIRED",
          leaseOwner: run.lease_owner,
          leaseEpoch: run.lease_epoch,
          at
        });
        this.#event(
          approvalId, "RECOVERY_RECONCILIATION_COMPLETED", at,
          null, null, "PROCESS_INTERRUPTED_RECONCILE_REQUIRED"
        );
        this.db.exec("COMMIT");
        return { state, outcomeCode: "PROCESS_INTERRUPTED_RECONCILE_REQUIRED", started };
      }
      const started = this.db.prepare(`
        SELECT platform, phase FROM ${tables.operations}
        WHERE approval_id = ? AND state = 'STARTED'
      `).all(approvalId);
      for (const operation of started) {
        const actionState = operation.phase === "UPLOAD" ? "UPLOAD_UNCERTAIN" : "SUBMIT_UNCERTAIN";
        const expected = operation.phase === "UPLOAD" ? "UPLOADING" : "SUBMITTING";
        this.db.prepare(`
          UPDATE ${tables.operations} SET state='UNCERTAIN', outcome_code='PROCESS_INTERRUPTED_RECONCILE_REQUIRED', finished_at=?
          WHERE approval_id=? AND platform=? AND phase=? AND state='STARTED'
        `).run(at, approvalId, operation.platform, operation.phase);
        this.db.prepare(`
          UPDATE ${tables.actions} SET state=?, outcome_code='PROCESS_INTERRUPTED_RECONCILE_REQUIRED', updated_at=?
          WHERE approval_id=? AND platform=? AND state=?
        `).run(actionState, at, approvalId, operation.platform, expected);
        this.#event(approvalId, "INTERRUPTED_OPERATION_RECONCILED_UNCERTAIN", at, operation.platform, operation.phase, "PROCESS_INTERRUPTED_RECONCILE_REQUIRED");
      }
      this.db.prepare(`
        UPDATE ${tables.actions} SET state='NOT_ATTEMPTED_PARTIAL_STOP', outcome_code='STOP_REMAINING', updated_at=?
        WHERE approval_id=? AND state='PENDING'
      `).run(at, approvalId);
      const submitted = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM ${tables.actions} WHERE approval_id=? AND state='SUBMITTED'`).get(approvalId).count);
      const state = submitted > 0 ? "PARTIAL_UNCERTAIN" : "UNCERTAIN_NO_SUBMISSION";
      const outcomeCode = started.length > 0 ? "PROCESS_INTERRUPTED_RECONCILE_REQUIRED" : "RECOVERY_REVIEW_REQUIRED";
      this.db.prepare(`
        UPDATE ${tables.runs} SET state=?, outcome_code=?, current_platform=NULL, updated_at=?
        WHERE approval_id=? AND state IN ('CONSUMED','RUNNING','RECOVERY_REVIEW_REQUIRED')
      `).run(started.length > 0 ? state : "RECOVERY_REVIEW_REQUIRED", outcomeCode, at, approvalId);
      this.#event(approvalId, "RECOVERY_RECONCILIATION_COMPLETED", at, null, null, outcomeCode);
      this.db.exec("COMMIT");
      return { state: started.length > 0 ? state : "RECOVERY_REVIEW_REQUIRED", outcomeCode, started };
    } catch (error) { rollback(this.db); throw error; }
  }

  getRun(approvalId) {
    const primary = this.db.prepare("SELECT * FROM platform_publish_runs WHERE approval_id = ?").get(approvalId);
    const retry = this.db.prepare("SELECT * FROM platform_publish_retry_successor_runs WHERE approval_id = ?").get(approvalId);
    const manual = this.#manualComposedRun(approvalId);
    if (Number(Boolean(primary)) + Number(Boolean(retry)) + Number(Boolean(manual)) > 1) {
      throw new PlatformBridgeError("LEDGER_IDENTITY_CONFLICT", "approval同时存在于普通、恢复或人工裁决续发run分区", 500);
    }
    return primary ?? retry ?? manual ?? null;
  }

  getAssetClaims(approvalId) {
    requireIdentifier(approvalId, "approval id");
    return this.db.prepare(`
      SELECT platform, account, asset_sha256, approval_id, package_id, claimed_at
      FROM platform_publish_asset_claims WHERE approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId);
  }

  /**
   * Read-only eligibility projection for the local publish-target resolver.
   * A row in any run identity partition means the package was already
   * consumed. Asset claims remain immutable across retry/manual transfers, so
   * the primary claim table is the authoritative exact account/asset check.
   */
  inspectFreshPublishTarget({ packageId, packageDigest, assetSha256, platformAccounts }) {
    if (!isRecord(platformAccounts) ||
        Object.keys(platformAccounts).length !== PLATFORMS.length ||
        Object.keys(platformAccounts).some((platform) => !PLATFORMS.includes(platform)) ||
        PLATFORMS.some((platform) => typeof platformAccounts[platform] !== "string" || !platformAccounts[platform])) {
      throw new PlatformBridgeError("PUBLISH_TARGET_LEDGER_QUERY_INVALID", "publish target三平台账号绑定无效", 409);
    }
    requireIdentifier(packageId, "publish target package id");
    requireHex64(packageDigest, "publish target package digest");
    requireHex64(assetSha256, "publish target video sha256");
    const consumed = [
      "platform_publish_runs",
      "platform_publish_retry_successor_runs",
      "platform_publish_manual_successor_runs"
    ].some((table) => this.db.prepare(`
      SELECT 1 AS found FROM ${table}
      WHERE package_id=? OR package_digest=? LIMIT 1
    `).get(packageId, packageDigest)?.found === 1);
    const claim = this.db.prepare(`
      SELECT 1 AS found FROM platform_publish_asset_claims
      WHERE platform=? AND account=? AND asset_sha256=? LIMIT 1
    `);
    const assetClaimedPlatforms = PLATFORMS.filter((platform) =>
      claim.get(platform, platformAccounts[platform], assetSha256)?.found === 1
    );
    return {
      packageConsumed: consumed,
      assetClaimedPlatforms,
      ledgerWrites: 0
    };
  }

  getCreatorReadAttestation(readId) {
    return this.db.prepare("SELECT * FROM platform_creator_read_attestations WHERE read_id = ?").get(readId) ?? null;
  }

  getActions(approvalId) {
    const tables = this.#tablesForApproval(approvalId);
    if (tables.manual) {
      return this.#manualComposedActions(approvalId).map((row) => {
        if (row.management_evidence_summary === null) {
          return { ...row, final_publication_verified: false };
        }
        let summary;
        try { summary = JSON.parse(row.management_evidence_summary); }
        catch { throw new PlatformBridgeError("LEDGER_MANAGEMENT_EVIDENCE_INVALID", `${row.platform}账本管理证据摘要损坏`, 409); }
        validateManagementMetadata(row.platform, row.management_status, summary);
        if (row.final_publication_verified !== 0) {
          throw new PlatformBridgeError("LEDGER_MANAGEMENT_EVIDENCE_INVALID", `${row.platform}账本不得宣称最终发布已核验`, 409);
        }
        return { ...row, management_evidence_summary: summary, final_publication_verified: false };
      });
    }
    return this.db.prepare(`
      SELECT approval_id, platform, upload_attempts, submit_attempts, state, upload_ref, submission_ref,
        management_status, management_evidence_summary, final_publication_verified, outcome_code, updated_at
      FROM ${tables.actions} WHERE approval_id = ?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(approvalId).map((row) => {
      if (row.management_evidence_summary === null) return { ...row, final_publication_verified: false };
      let summary;
      try { summary = JSON.parse(row.management_evidence_summary); }
      catch { throw new PlatformBridgeError("LEDGER_MANAGEMENT_EVIDENCE_INVALID", `${row.platform}账本管理证据摘要损坏`, 409); }
      validateManagementMetadata(row.platform, row.management_status, summary);
      if (row.final_publication_verified !== 0) throw new PlatformBridgeError("LEDGER_MANAGEMENT_EVIDENCE_INVALID", `${row.platform}账本不得宣称最终发布已核验`, 409);
      return { ...row, management_evidence_summary: summary, final_publication_verified: false };
    });
  }

  getOperations(approvalId) {
    const tables = this.#tablesForApproval(approvalId);
    if (tables.manual) return this.#manualComposedOperations(approvalId);
    return this.db.prepare(`SELECT * FROM ${tables.operations} WHERE approval_id = ? ORDER BY operation_id`).all(approvalId);
  }

  getRetryGrantConsumption(grantId) {
    requireIdentifier(grantId, "retry grant id");
    const row = this.db.prepare("SELECT * FROM platform_publish_retry_grant_consumptions WHERE grant_id=?").get(grantId);
    if (!row) return null;
    this.#assertMac(
      row.consumption_mac,
      this.#retryConsumptionMac(row),
      "RETRY_GRANT_CONSUMPTION_MAC_INVALID",
      "一次性恢复许可消费记录已被篡改"
    );
    return row;
  }

  getManualContinuationGrantConsumption(grantId) {
    requireIdentifier(grantId, "manual continuation grant id");
    const row = this.db.prepare(`
      SELECT * FROM platform_publish_manual_grant_consumptions WHERE grant_id=?
    `).get(grantId);
    if (!row) return null;
    this.#assertMac(
      row.consumption_mac,
      this.#manualGrantConsumptionMac(row),
      "MANUAL_CONTINUATION_CONSUMPTION_MAC_INVALID",
      "人工裁决续发许可消费记录已被篡改"
    );
    return row;
  }

  getManualClaimTransfers(manualSuccessorApprovalId) {
    requireIdentifier(manualSuccessorApprovalId, "manual successor approval id");
    const rows = this.db.prepare(`
      SELECT * FROM platform_publish_manual_claim_transfers
      WHERE manual_successor_approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(manualSuccessorApprovalId);
    for (const row of rows) {
      this.#assertMac(
        row.transfer_mac,
        this.#manualClaimTransferMac(row),
        "MANUAL_CLAIM_TRANSFER_MAC_INVALID",
        "人工裁决续发第二段claim transfer记录已被篡改"
      );
    }
    return rows;
  }

  getClaimTransfers(successorApprovalId) {
    requireIdentifier(successorApprovalId, "successor approval id");
    const rows = this.db.prepare(`
      SELECT * FROM platform_publish_claim_transfers WHERE successor_approval_id=?
      ORDER BY CASE platform WHEN 'douyin' THEN 1 WHEN 'wechat_channels' THEN 2 ELSE 3 END
    `).all(successorApprovalId);
    for (const row of rows) {
      this.#assertMac(
        row.transfer_mac,
        this.#claimTransferMac(row),
        "CLAIM_TRANSFER_MAC_INVALID",
        "恢复发布claim transfer记录已被篡改"
      );
    }
    return rows;
  }

  getEvents(approvalId) {
    return this.db.prepare("SELECT * FROM platform_publish_events WHERE approval_id = ? ORDER BY event_id").all(approvalId);
  }

  getLease() {
    return this.db.prepare("SELECT * FROM platform_cdp_global_lease WHERE singleton = 1").get() ?? null;
  }
}
