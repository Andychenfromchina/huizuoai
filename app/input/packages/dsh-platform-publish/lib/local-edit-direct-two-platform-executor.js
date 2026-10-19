import {
  LOCAL_EDIT_PLATFORMS,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import {
  LOCAL_EDIT_DIRECT_ELIGIBILITY_PROOF_SCHEMA,
  LOCAL_EDIT_DIRECT_PREFLIGHT_PROOF_SCHEMA,
  LOCAL_EDIT_DIRECT_TARGET_CAS_SCHEMA,
  LOCAL_EDIT_DIRECT_TARGET_LEASE_SCHEMA,
  LOCAL_EDIT_DIRECT_TARGET_RESOLUTION_SCHEMA,
  LOCAL_EDIT_DIRECT_TARGET_SCHEMA,
} from "./local-edit-direct-target.js";
import { localEditManifestAssetClosureSha256 } from "./local-edit-media-replay.js";
import { localEditCanonicalSha256 } from "./local-edit-secure-json.js";

export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_CONTRACT_SCHEMA =
  "baishang-local-edit-direct-two-platform-executor-contract.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_RECEIPT_SCHEMA =
  "baishang-local-edit-direct-two-platform-executor-receipt.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_RECEIPT_BODY_SCHEMA =
  "baishang-local-edit-direct-two-platform-executor-receipt-body.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_SCHEMA =
  "baishang-local-edit-direct-two-platform-execution-authority.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_VERIFICATION_REQUEST_SCHEMA =
  "baishang-local-edit-direct-two-platform-authority-verification-request.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_REQUEST_SCHEMA =
  "baishang-local-edit-direct-two-platform-authority-commit-request.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_SCHEMA =
  "baishang-local-edit-direct-two-platform-authority-commit.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_PORT_REQUEST_SCHEMA =
  "baishang-local-edit-direct-two-platform-port-request.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_PORT_RESULT_SCHEMA =
  "baishang-local-edit-direct-two-platform-port-result.v1";
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_OPERATION_TIMEOUT_MAX_MS = 120_000;

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,255}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const FACTORY_KEYS = Object.freeze([
  "targetLease",
  "verifyExecutionAuthority",
  "commitAuthority",
  "ports",
  "clock",
  "abortSignal",
  "operationTimeoutMs",
]);
const TARGET_LEASE_KEYS = Object.freeze(["prepare", "assertEndCas", "close"]);
const PORT_KEYS = Object.freeze(["douyin", "wechat_channels"]);
const PORT_OPERATION_KEYS = Object.freeze(["upload", "submit"]);
const PREPARED_KEYS = Object.freeze([
  "schema_version", "status", "lease_nonce", "manifest", "resolution", "platform_preflight",
]);
const RESOLUTION_KEYS = Object.freeze([
  "schema_version", "status", "reason_codes", "index_path", "selection_source",
  "selected_target", "eligibility_proof", "eligibility_proof_sha256",
  "ready_registration_performed", "adapter_calls", "database_reads", "ledger_reads",
  "ledger_writes", "external_writes", "upload_authorized", "submit_authorized",
  "publish_authorized",
]);
const TARGET_KEYS = Object.freeze([
  "schema_version", "package_id", "source_run_id", "manifest_path",
  "manifest_raw_sha256", "manifest_semantic_sha256", "asset_closure_sha256",
  "final_video_sha256", "requested_platforms", "selection_source", "target_id",
  "target_sha256",
]);
const ELIGIBILITY_KEYS = Object.freeze([
  "schema_version", "status", "authority", "binding", "checks", "controls",
  "ready_registration_performed", "upload_authorized", "submit_authorized",
  "publish_authorized",
]);
const ELIGIBILITY_BINDING_KEYS = Object.freeze([
  "package_id", "manifest_path", "manifest_raw_sha256", "manifest_semantic_sha256",
  "asset_closure_sha256", "final_video_sha256", "requested_platforms",
  "media_replay_receipt_sha256",
]);
const ELIGIBILITY_CONTROL_KEYS = Object.freeze([
  "ready_index_reads", "ready_index_writes", "adapter_calls", "database_reads",
  "ledger_reads", "ledger_writes", "external_writes",
]);
const PREFLIGHT_KEYS = Object.freeze([
  "schema_version", "status", "binding", "checks", "controls", "upload_authorized",
  "submit_authorized", "publish_authorized", "proof_sha256",
]);
const PREFLIGHT_BINDING_KEYS = Object.freeze([
  "package_id", "manifest_semantic_sha256", "requested_platforms", "eligibility_proof_sha256",
]);
const PREFLIGHT_CONTROL_KEYS = Object.freeze([
  "platform_calls", "upload_attempts", "submit_attempts", "ledger_reads", "ledger_writes",
  "external_writes",
]);
const CAS_KEYS = Object.freeze([
  "schema_version", "status", "lease_nonce", "manifest_raw_sha256",
  "manifest_semantic_sha256", "asset_closure_sha256", "eligibility_proof_sha256",
  "platform_preflight_proof_sha256",
]);
const AUTHORITY_KEYS = Object.freeze([
  "schema_version", "status", "authority_kind", "scope", "authority_id", "authority_sha256",
  "source_event_sha256", "session_id", "turn", "observed_at", "expires_at", "package_id",
  "target_id", "target_sha256", "manifest_raw_sha256", "manifest_semantic_sha256",
  "asset_closure_sha256", "final_video_sha256", "eligibility_proof_sha256",
  "platform_preflight_proof_sha256", "platform_copy_sha256", "covers_sha256",
  "requested_platforms", "attempt_budget", "atomic_single_use_commit_required",
  "authority_consumed", "automatic_retry_authorized", "upload_authorized",
  "submit_authorized", "publish_authorized", "registration_authority",
]);
const COMMIT_KEYS = Object.freeze([
  "schema_version", "status", "authority_sha256", "source_event_sha256",
  "authority_store_head_sha256", "claimed_at", "atomic_single_use_claim",
  "unconsumed_before_claim", "authority_consumed", "automatic_retry_authorized",
  "target_sha256", "manifest_semantic_sha256", "eligibility_proof_sha256",
  "platform_preflight_proof_sha256", "requested_platforms", "attempt_budget",
  "upload_authorized", "submit_authorized", "publish_authorized",
]);
const PORT_RESULT_KEYS = Object.freeze([
  "schema_version", "status", "operation", "platform", "operation_id", "reference",
  "remote_apply_proven_absent",
]);
const COUNT_KEYS = Object.freeze([
  "upload_attempts", "submit_attempts", "injected_port_calls", "receipts",
]);

const ATTEMPT_BUDGET = Object.freeze({
  douyin: Object.freeze({ upload: 1, submit: 1 }),
  wechat_channels: Object.freeze({ upload: 1, submit: 1 }),
  kuaishou: Object.freeze({ upload: 0, submit: 0 }),
});
const EXECUTION_ORDER = Object.freeze([
  "douyin.upload", "douyin.submit", "wechat_channels.upload", "wechat_channels.submit",
]);
const CONTRACT = Object.freeze({
  schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_CONTRACT_SCHEMA,
  package_version: "0.6.11-source-only",
  requested_platforms: Object.freeze([...LOCAL_EDIT_PLATFORMS]),
  execution_order: EXECUTION_ORDER,
  attempt_budget: ATTEMPT_BUDGET,
  target_source: "LOCAL_EDIT_DIRECT_TARGET_LEASE_ONLY",
  ready_index_compatible: false,
  ready_registration_required: false,
  distinct_atomic_single_use_authority_commit_required: true,
  assert_end_cas_before_and_after_each_port_action: true,
  automatic_retry: false,
  stop_after_first_failed_or_uncertain: true,
  source_only: true,
  runtime_registered: false,
  production_adopted: false,
  authoritative: false,
  final_publication_verified: false,
  durable_receipt_verified: false,
  immutable_in_memory_receipt: true,
  executor_core_database_reads: 0,
  executor_core_ledger_reads: 0,
  executor_core_ledger_writes: 0,
  executor_core_external_writes: 0,
});

export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_CONTRACT = CONTRACT;
export const LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_CONTRACT_SHA256 =
  localEditCanonicalSha256(CONTRACT, "local-edit direct two-platform executor contract");

export class LocalEditDirectTwoPlatformExecutorError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditDirectTwoPlatformExecutorError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditDirectTwoPlatformExecutorError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label, { ordered = false } = {}) {
  if (!isRecord(value)) fail("LOCAL_EDIT_DIRECT_EXECUTOR_INPUT_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  const valid = ordered
    ? actual.length === expected.length && actual.every((key, index) => key === expected[index])
    : actual.length === expected.length && expected.every((key) => actual.includes(key));
  if (!valid) fail("LOCAL_EDIT_DIRECT_EXECUTOR_INPUT_INVALID", `${label} keys must be exact`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of expected) {
    if (descriptors[key] === undefined || !("value" in descriptors[key])) {
      fail("LOCAL_EDIT_DIRECT_EXECUTOR_INPUT_INVALID", `${label}.${key} must be a data property`);
    }
  }
  return value;
}

function clone(value, label) {
  try {
    return structuredClone(value);
  } catch {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_INPUT_INVALID", `${label} must be structured-cloneable plain data`);
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_BINDING_INVALID", `${label} must be a lowercase SHA-256`);
  }
  return value;
}

function assertSafeId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value) || CONTROL.test(value)) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_BINDING_INVALID", `${label} must be a safe identifier`);
  }
  return value;
}

function assertPlatforms(value, label) {
  if (
    !Array.isArray(value)
    || value.length !== LOCAL_EDIT_PLATFORMS.length
    || value.some((platform, index) => platform !== LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail(
      "LOCAL_EDIT_DIRECT_EXECUTOR_SCOPE_INVALID",
      `${label} must be exactly ordered douyin,wechat_channels; kuaishou is forbidden`,
    );
  }
}

function assertAttemptBudget(value, label) {
  exactKeys(value, ["douyin", "wechat_channels", "kuaishou"], label, { ordered: true });
  for (const platform of ["douyin", "wechat_channels", "kuaishou"]) {
    exactKeys(value[platform], ["upload", "submit"], `${label}.${platform}`, { ordered: true });
    if (
      value[platform].upload !== ATTEMPT_BUDGET[platform].upload
      || value[platform].submit !== ATTEMPT_BUDGET[platform].submit
    ) {
      fail("LOCAL_EDIT_DIRECT_EXECUTOR_SCOPE_INVALID", `${label} drifted from the fixed budget`);
    }
  }
}

function assertIso(value, label) {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_INVALID", `${label} must be canonical UTC ISO time`);
  }
  return parsed;
}

function zeroControls(value, keys, label) {
  exactKeys(value, keys, label);
  if (keys.some((key) => value[key] !== 0)) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_SIDE_EFFECT_REPORTED", `${label} must report all-zero effects`);
  }
}

function targetMaterial(target) {
  return {
    schema_version: target.schema_version,
    package_id: target.package_id,
    source_run_id: target.source_run_id,
    manifest_path: target.manifest_path,
    manifest_raw_sha256: target.manifest_raw_sha256,
    manifest_semantic_sha256: target.manifest_semantic_sha256,
    asset_closure_sha256: target.asset_closure_sha256,
    final_video_sha256: target.final_video_sha256,
    requested_platforms: target.requested_platforms,
    selection_source: target.selection_source,
  };
}

function validateEligibilityProof(value, context) {
  exactKeys(value, ELIGIBILITY_KEYS, "direct eligibility proof");
  exactKeys(value.binding, ELIGIBILITY_BINDING_KEYS, "direct eligibility proof.binding");
  assertPlatforms(value.binding.requested_platforms, "direct eligibility proof.binding.requested_platforms");
  for (const label of [
    "manifest_raw_sha256", "manifest_semantic_sha256", "asset_closure_sha256",
    "final_video_sha256", "media_replay_receipt_sha256",
  ]) assertSha256(value.binding[label], `direct eligibility proof.binding.${label}`);
  exactKeys(
    value.checks,
    ["rights", "human_final_review", "integrity", "dedup"],
    "direct eligibility proof.checks",
  );
  exactKeys(value.checks.rights, ["status", "artifact_sha256"], "direct eligibility proof.checks.rights");
  exactKeys(
    value.checks.human_final_review,
    ["status", "artifact_sha256"],
    "direct eligibility proof.checks.human_final_review",
  );
  exactKeys(
    value.checks.integrity,
    ["status", "asset_closure_sha256"],
    "direct eligibility proof.checks.integrity",
  );
  exactKeys(
    value.checks.dedup,
    ["status", "final_video_sha256"],
    "direct eligibility proof.checks.dedup",
  );
  for (const [label, digest] of [
    ["checks.rights.artifact_sha256", value.checks.rights.artifact_sha256],
    ["checks.human_final_review.artifact_sha256", value.checks.human_final_review.artifact_sha256],
    ["checks.integrity.asset_closure_sha256", value.checks.integrity.asset_closure_sha256],
    ["checks.dedup.final_video_sha256", value.checks.dedup.final_video_sha256],
  ]) assertSha256(digest, `direct eligibility proof.${label}`);
  zeroControls(value.controls, ELIGIBILITY_CONTROL_KEYS, "direct eligibility proof.controls");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_ELIGIBILITY_PROOF_SCHEMA
    || value.status !== "VERIFIED_DIRECT_LOCAL_EDIT_ELIGIBLE"
    || value.authority !== "HOST_INJECTED_ELIGIBILITY_VERIFIER"
    || value.binding.package_id !== context.manifest.package_id
    || value.binding.manifest_path !== context.manifestPath
    || value.binding.manifest_raw_sha256 !== context.manifestRawSha256
    || value.binding.manifest_semantic_sha256 !== context.manifestSemanticSha256
    || value.binding.asset_closure_sha256 !== context.assetClosureSha256
    || value.binding.final_video_sha256 !== context.manifest.final_video.sha256
    || value.checks.rights.status !== "PASS"
    || value.checks.rights.artifact_sha256 !== context.manifest.rights_attestation.sha256
    || value.checks.human_final_review.status !== "PASS"
    || value.checks.human_final_review.artifact_sha256 !== context.manifest.human_final_review.sha256
    || value.checks.integrity.status !== "PASS"
    || value.checks.integrity.asset_closure_sha256 !== context.assetClosureSha256
    || value.checks.dedup.status !== "CLEAR"
    || value.checks.dedup.final_video_sha256 !== context.manifest.final_video.sha256
    || value.ready_registration_performed !== false
    || value.upload_authorized !== false
    || value.submit_authorized !== false
    || value.publish_authorized !== false
  ) {
    fail(
      "LOCAL_EDIT_DIRECT_EXECUTOR_ELIGIBILITY_INVALID",
      "direct eligibility proof identity, binding, checks, controls, or zero-authority boundary drifted",
    );
  }
}

function validatePreparedLease(value) {
  exactKeys(value, PREPARED_KEYS, "direct target lease");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_TARGET_LEASE_SCHEMA
    || value.status !== "LEASED_DIRECT_LOCAL_EDIT"
  ) {
    fail(
      "LOCAL_EDIT_DIRECT_EXECUTOR_TARGET_LEASE_INVALID",
      "executor accepts only a direct local-edit lease and never a READY lease",
    );
  }
  assertSafeId(value.lease_nonce, "direct target lease.lease_nonce");
  const manifest = clone(value.manifest, "direct target lease manifest");
  assertLocalEditPublishManifest(manifest);
  assertPlatforms(manifest.requested_platforms, "manifest.requested_platforms");
  const manifestSemanticSha256 = localEditCanonicalSha256(manifest, "direct local-edit manifest");
  const assetClosureSha256 = localEditManifestAssetClosureSha256(manifest);

  const resolution = clone(value.resolution, "direct target resolution");
  exactKeys(resolution, RESOLUTION_KEYS, "direct target resolution");
  if (
    resolution.schema_version !== LOCAL_EDIT_DIRECT_TARGET_RESOLUTION_SCHEMA
    || resolution.status !== "UNIQUE_LOCAL_EDIT"
    || !Array.isArray(resolution.reason_codes)
    || resolution.reason_codes.length !== 1
    || resolution.reason_codes[0] !== "DIRECT_MANIFEST_BINDING"
    || resolution.index_path !== null
    || resolution.selection_source !== "DIRECT_MANIFEST_BINDING"
    || resolution.ready_registration_performed !== false
    || resolution.upload_authorized !== false
    || resolution.submit_authorized !== false
    || resolution.publish_authorized !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_RESOLUTION_INVALID", "resolution is not the zero-authority direct path");
  }
  zeroControls(
    {
      adapter_calls: resolution.adapter_calls,
      database_reads: resolution.database_reads,
      ledger_reads: resolution.ledger_reads,
      ledger_writes: resolution.ledger_writes,
      external_writes: resolution.external_writes,
    },
    ["adapter_calls", "database_reads", "ledger_reads", "ledger_writes", "external_writes"],
    "direct target resolution controls",
  );
  assertSha256(resolution.eligibility_proof_sha256, "resolution.eligibility_proof_sha256");
  if (
    resolution.eligibility_proof_sha256
    !== localEditCanonicalSha256(resolution.eligibility_proof, "direct eligibility proof")
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_BINDING_INVALID", "eligibility proof SHA-256 drifted");
  }

  const target = resolution.selected_target;
  exactKeys(target, TARGET_KEYS, "direct selected target");
  assertPlatforms(target.requested_platforms, "direct selected target.requested_platforms");
  for (const [label, digest] of [
    ["manifest_raw_sha256", target.manifest_raw_sha256],
    ["manifest_semantic_sha256", target.manifest_semantic_sha256],
    ["asset_closure_sha256", target.asset_closure_sha256],
    ["final_video_sha256", target.final_video_sha256],
    ["target_sha256", target.target_sha256],
  ]) assertSha256(digest, `direct selected target.${label}`);
  const computedTargetSha256 = localEditCanonicalSha256(targetMaterial(target), "direct local-edit target");
  const canonicalManifestPath = `packages/${manifest.package_id}/publish-manifest-local-edit.json`;
  if (
    target.schema_version !== LOCAL_EDIT_DIRECT_TARGET_SCHEMA
    || target.selection_source !== "DIRECT_MANIFEST_BINDING"
    || target.package_id !== manifest.package_id
    || target.source_run_id !== manifest.source_run_id
    || target.manifest_path !== canonicalManifestPath
    || target.manifest_semantic_sha256 !== manifestSemanticSha256
    || target.asset_closure_sha256 !== assetClosureSha256
    || target.final_video_sha256 !== manifest.final_video.sha256
    || target.target_sha256 !== computedTargetSha256
    || target.target_id !== `local-edit-direct-${computedTargetSha256}`
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_TARGET_INVALID", "direct selected target binding drifted");
  }
  assertSafeId(target.target_id, "direct selected target.target_id");
  validateEligibilityProof(resolution.eligibility_proof, {
    manifest,
    manifestPath: canonicalManifestPath,
    manifestRawSha256: target.manifest_raw_sha256,
    manifestSemanticSha256,
    assetClosureSha256,
  });

  const preflight = clone(value.platform_preflight, "direct platform preflight");
  exactKeys(preflight, PREFLIGHT_KEYS, "direct platform preflight");
  exactKeys(preflight.binding, PREFLIGHT_BINDING_KEYS, "direct platform preflight.binding");
  assertPlatforms(preflight.binding.requested_platforms, "direct platform preflight.binding.requested_platforms");
  exactKeys(preflight.checks, ["douyin", "wechat_channels"], "direct platform preflight.checks", { ordered: true });
  zeroControls(preflight.controls, PREFLIGHT_CONTROL_KEYS, "direct platform preflight.controls");
  assertSha256(preflight.proof_sha256, "direct platform preflight.proof_sha256");
  const preflightMaterial = { ...preflight };
  delete preflightMaterial.proof_sha256;
  if (
    preflight.schema_version !== LOCAL_EDIT_DIRECT_PREFLIGHT_PROOF_SCHEMA
    || preflight.status !== "BOTH_REQUESTED_PLATFORMS_PASS"
    || preflight.binding.package_id !== manifest.package_id
    || preflight.binding.manifest_semantic_sha256 !== manifestSemanticSha256
    || preflight.binding.eligibility_proof_sha256 !== resolution.eligibility_proof_sha256
    || preflight.checks.douyin !== "PASS"
    || preflight.checks.wechat_channels !== "PASS"
    || preflight.upload_authorized !== false
    || preflight.submit_authorized !== false
    || preflight.publish_authorized !== false
    || preflight.proof_sha256 !== localEditCanonicalSha256(preflightMaterial, "direct platform preflight proof")
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_PREFLIGHT_INVALID", "direct two-platform preflight drifted");
  }

  return deepFreeze({
    lease_nonce: value.lease_nonce,
    manifest,
    resolution,
    target,
    platform_preflight: preflight,
    manifest_raw_sha256: target.manifest_raw_sha256,
    manifest_semantic_sha256: manifestSemanticSha256,
    asset_closure_sha256: assetClosureSha256,
    eligibility_proof_sha256: resolution.eligibility_proof_sha256,
    platform_preflight_proof_sha256: preflight.proof_sha256,
  });
}

function claimBindings(prepared) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_VERIFICATION_REQUEST_SCHEMA,
    package_id: prepared.manifest.package_id,
    target_id: prepared.target.target_id,
    target_sha256: prepared.target.target_sha256,
    manifest_raw_sha256: prepared.manifest_raw_sha256,
    manifest_semantic_sha256: prepared.manifest_semantic_sha256,
    asset_closure_sha256: prepared.asset_closure_sha256,
    final_video_sha256: prepared.manifest.final_video.sha256,
    eligibility_proof_sha256: prepared.eligibility_proof_sha256,
    platform_preflight_proof_sha256: prepared.platform_preflight_proof_sha256,
    platform_copy_sha256: {
      douyin: prepared.manifest.platform_copy.douyin.sha256,
      wechat_channels: prepared.manifest.platform_copy.wechat_channels.sha256,
    },
    covers_sha256: {
      portrait_3_4: prepared.manifest.covers.portrait_3_4.sha256,
      landscape_4_3: prepared.manifest.covers.landscape_4_3.sha256,
    },
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    attempt_budget: ATTEMPT_BUDGET,
    atomic_single_use_commit_required: true,
    automatic_retry_authorized: false,
    upload_authority_requested: true,
    submit_authority_requested: true,
    publish_authority_requested: true,
  });
}

function validateAuthority(value, bindings, nowMs) {
  exactKeys(value, AUTHORITY_KEYS, "execution authority candidate");
  assertPlatforms(value.requested_platforms, "execution authority.requested_platforms");
  assertAttemptBudget(value.attempt_budget, "execution authority.attempt_budget");
  exactKeys(value.platform_copy_sha256, ["douyin", "wechat_channels"], "execution authority.platform_copy_sha256", { ordered: true });
  exactKeys(value.covers_sha256, ["portrait_3_4", "landscape_4_3"], "execution authority.covers_sha256", { ordered: true });
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_SCHEMA
    || value.status !== "CURRENT_DIRECT_HUMAN_VERIFIED_UNCOMMITTED"
    || value.authority_kind !== "PUBLISH_EXECUTION"
    || value.scope !== "LOCAL_EDIT_DIRECT_TWO_PLATFORM_PUBLISH_EXECUTION"
    || value.package_id !== bindings.package_id
    || value.target_id !== bindings.target_id
    || value.target_sha256 !== bindings.target_sha256
    || value.manifest_raw_sha256 !== bindings.manifest_raw_sha256
    || value.manifest_semantic_sha256 !== bindings.manifest_semantic_sha256
    || value.asset_closure_sha256 !== bindings.asset_closure_sha256
    || value.final_video_sha256 !== bindings.final_video_sha256
    || value.eligibility_proof_sha256 !== bindings.eligibility_proof_sha256
    || value.platform_preflight_proof_sha256 !== bindings.platform_preflight_proof_sha256
    || localEditCanonicalSha256(value.platform_copy_sha256) !== localEditCanonicalSha256(bindings.platform_copy_sha256)
    || localEditCanonicalSha256(value.covers_sha256) !== localEditCanonicalSha256(bindings.covers_sha256)
    || value.atomic_single_use_commit_required !== true
    || value.authority_consumed !== false
    || value.automatic_retry_authorized !== false
    || value.upload_authorized !== true
    || value.submit_authorized !== true
    || value.publish_authorized !== true
    || value.registration_authority !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_INVALID", "execution authority is wrong-scope, consumed, or binding-drifted");
  }
  for (const label of [
    "authority_sha256", "source_event_sha256", "target_sha256", "manifest_raw_sha256",
    "manifest_semantic_sha256", "asset_closure_sha256", "final_video_sha256",
    "eligibility_proof_sha256", "platform_preflight_proof_sha256",
  ]) assertSha256(value[label], `execution authority.${label}`);
  for (const [key, digest] of Object.entries(value.platform_copy_sha256)) {
    assertSha256(digest, `execution authority.platform_copy_sha256.${key}`);
  }
  for (const [key, digest] of Object.entries(value.covers_sha256)) {
    assertSha256(digest, `execution authority.covers_sha256.${key}`);
  }
  assertSafeId(value.authority_id, "execution authority.authority_id");
  assertSafeId(value.session_id, "execution authority.session_id");
  if (!Number.isSafeInteger(value.turn) || value.turn < 1) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_INVALID", "execution authority.turn is invalid");
  }
  const observedMs = assertIso(value.observed_at, "execution authority.observed_at");
  const expiresMs = assertIso(value.expires_at, "execution authority.expires_at");
  if (observedMs > nowMs + 1_000 || expiresMs <= nowMs || observedMs >= expiresMs) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_INVALID", "execution authority is not current");
  }
  return deepFreeze(clone(value, "execution authority candidate"));
}

function validateAuthorityCommit(value, authority, bindings, nowMs) {
  exactKeys(value, COMMIT_KEYS, "execution authority commit");
  assertPlatforms(value.requested_platforms, "execution authority commit.requested_platforms");
  assertAttemptBudget(value.attempt_budget, "execution authority commit.attempt_budget");
  for (const label of [
    "authority_sha256", "source_event_sha256", "authority_store_head_sha256", "target_sha256",
    "manifest_semantic_sha256", "eligibility_proof_sha256", "platform_preflight_proof_sha256",
  ]) assertSha256(value[label], `execution authority commit.${label}`);
  const claimedMs = assertIso(value.claimed_at, "execution authority commit.claimed_at");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_SCHEMA
    || value.status !== "ATOMIC_SINGLE_USE_CLAIM_COMMITTED"
    || value.authority_sha256 !== authority.authority_sha256
    || value.source_event_sha256 !== authority.source_event_sha256
    || value.target_sha256 !== bindings.target_sha256
    || value.manifest_semantic_sha256 !== bindings.manifest_semantic_sha256
    || value.eligibility_proof_sha256 !== bindings.eligibility_proof_sha256
    || value.platform_preflight_proof_sha256 !== bindings.platform_preflight_proof_sha256
    || value.atomic_single_use_claim !== true
    || value.unconsumed_before_claim !== true
    || value.authority_consumed !== true
    || value.automatic_retry_authorized !== false
    || value.upload_authorized !== true
    || value.submit_authorized !== true
    || value.publish_authorized !== true
    || claimedMs > nowMs + 1_000
    || claimedMs < Date.parse(authority.observed_at)
    || claimedMs >= Date.parse(authority.expires_at)
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_COMMIT_INVALID", "atomic single-use authority commit drifted");
  }
  return deepFreeze(clone(value, "execution authority commit"));
}

async function claimExecutionAuthority(verify, commit, bindings, clock) {
  let candidate;
  try {
    candidate = validateAuthority(await verify(bindings), bindings, Date.parse(finishClock(clock)));
  } catch (error) {
    if (error instanceof LocalEditDirectTwoPlatformExecutorError) throw error;
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_VERIFY_FAILED", `authority verifier failed: ${error?.message ?? "unknown"}`);
  }
  const commitRequest = deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_REQUEST_SCHEMA,
    authority: candidate,
    authority_sha256: candidate.authority_sha256,
    source_event_sha256: candidate.source_event_sha256,
    package_id: bindings.package_id,
    target_id: bindings.target_id,
    target_sha256: bindings.target_sha256,
    manifest_semantic_sha256: bindings.manifest_semantic_sha256,
    eligibility_proof_sha256: bindings.eligibility_proof_sha256,
    platform_preflight_proof_sha256: bindings.platform_preflight_proof_sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    attempt_budget: ATTEMPT_BUDGET,
    atomic_single_use_claim_required: true,
    automatic_retry_authorized: false,
  });
  let committed;
  try {
    committed = await commit(commitRequest);
  } catch (error) {
    const wrapped = new LocalEditDirectTwoPlatformExecutorError(
      "LOCAL_EDIT_DIRECT_EXECUTOR_AUTHORITY_COMMIT_FAILED",
      `authority commit failed: ${error?.message ?? "unknown"}`,
    );
    wrapped.cause = error;
    if (error?.retrySafe === false) wrapped.retrySafe = false;
    if (error?.durableReceipt !== undefined) {
      wrapped.durableReceipt = deepFreeze(clone(error.durableReceipt, "authority durable terminal receipt"));
    }
    throw wrapped;
  }
  const commitProof = validateAuthorityCommit(
    committed,
    candidate,
    bindings,
    Date.parse(finishClock(clock)),
  );
  return deepFreeze({ candidate, commit: commitProof });
}

function expectedCas(prepared) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TARGET_CAS_SCHEMA,
    status: "DIRECT_LOCAL_EDIT_BINDINGS_HELD",
    lease_nonce: prepared.lease_nonce,
    manifest_raw_sha256: prepared.manifest_raw_sha256,
    manifest_semantic_sha256: prepared.manifest_semantic_sha256,
    asset_closure_sha256: prepared.asset_closure_sha256,
    eligibility_proof_sha256: prepared.eligibility_proof_sha256,
    platform_preflight_proof_sha256: prepared.platform_preflight_proof_sha256,
  });
}

async function assertCas(assertEndCas, expected) {
  const observed = await assertEndCas(expected);
  exactKeys(observed, CAS_KEYS, "direct target CAS result");
  if (localEditCanonicalSha256(observed) !== localEditCanonicalSha256(expected)) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_CAS_DRIFT", "direct package binding changed at a port boundary");
  }
}

function operationId(prepared, authority, platform, operation) {
  return `local-edit-direct:${localEditCanonicalSha256({
    authority_sha256: authority.candidate.authority_sha256,
    target_sha256: prepared.target.target_sha256,
    platform,
    operation,
  }).slice(0, 32)}`;
}

function portRequest(prepared, authority, platform, operation, uploadReference) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_PORT_REQUEST_SCHEMA,
    operation,
    operation_id: operationId(prepared, authority, platform, operation),
    platform,
    package_id: prepared.manifest.package_id,
    target_id: prepared.target.target_id,
    target_sha256: prepared.target.target_sha256,
    manifest_raw_sha256: prepared.manifest_raw_sha256,
    manifest_semantic_sha256: prepared.manifest_semantic_sha256,
    eligibility_proof_sha256: prepared.eligibility_proof_sha256,
    platform_preflight_proof_sha256: prepared.platform_preflight_proof_sha256,
    authority_sha256: authority.candidate.authority_sha256,
    authority_commit_sha256: localEditCanonicalSha256(authority.commit, "direct execution authority commit"),
    final_video: { ...prepared.manifest.final_video },
    platform_copy: { ...prepared.manifest.platform_copy[platform] },
    covers: clone(prepared.manifest.covers, "manifest covers"),
    aigc_disclosure: prepared.manifest.aigc_disclosure,
    upload_reference: uploadReference,
    attempt: 1,
    automatic_retry: false,
  });
}

function validatePortResult(value, request) {
  exactKeys(value, PORT_RESULT_KEYS, "injected port result");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_TWO_PLATFORM_PORT_RESULT_SCHEMA
    || !["ACCEPTED", "FAILED", "UNCERTAIN"].includes(value.status)
    || value.operation !== request.operation
    || value.platform !== request.platform
    || value.operation_id !== request.operation_id
    || typeof value.remote_apply_proven_absent !== "boolean"
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_PORT_RESULT_INVALID", "injected port returned a non-exact result");
  }
  if (value.status === "ACCEPTED") {
    if (
      typeof value.reference !== "string"
      || value.reference.length < 1
      || value.reference.length > 1024
      || CONTROL.test(value.reference)
      || value.remote_apply_proven_absent !== false
    ) {
      fail("LOCAL_EDIT_DIRECT_EXECUTOR_PORT_RESULT_INVALID", "accepted result requires one opaque reference");
    }
  } else if (value.reference !== null || value.remote_apply_proven_absent !== (value.status === "FAILED")) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_PORT_RESULT_INVALID", "failed/uncertain result classification is invalid");
  }
  return deepFreeze(clone(value, "injected port result"));
}

async function invokeWithBoundary(fn, request, timeoutMs, abortSignal) {
  let timer;
  let abortListener;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new LocalEditDirectTwoPlatformExecutorError(
      "LOCAL_EDIT_DIRECT_EXECUTOR_PORT_TIMEOUT",
      `${request.platform}.${request.operation} timed out`,
    )), timeoutMs);
    timer.unref?.();
  });
  const aborted = new Promise((_, reject) => {
    if (abortSignal === null) return;
    abortListener = () => reject(new LocalEditDirectTwoPlatformExecutorError(
      "LOCAL_EDIT_DIRECT_EXECUTOR_ABORTED_DURING_PORT",
      `${request.platform}.${request.operation} was aborted`,
    ));
    abortSignal.addEventListener("abort", abortListener, { once: true });
  });
  try {
    if (abortSignal?.aborted === true) {
      fail("LOCAL_EDIT_DIRECT_EXECUTOR_ABORTED_DURING_PORT", `${request.platform}.${request.operation} was aborted`);
    }
    return validatePortResult(
      await Promise.race([Promise.resolve().then(() => fn(request)), timeout, aborted]),
      request,
    );
  } finally {
    clearTimeout(timer);
    if (abortListener !== undefined) abortSignal.removeEventListener("abort", abortListener);
  }
}

function emptyPlatformResult() {
  return { status: "NOT_ATTEMPTED", upload: null, submit: null };
}

function emptyCounts() {
  return { upload_attempts: 0, submit_attempts: 0, injected_port_calls: 0, receipts: 0 };
}

function finishClock(clock) {
  const value = clock();
  assertIso(value, "clock result");
  return value;
}

function safeFinishClock(clock, fallback) {
  try {
    return { value: finishClock(clock), verified: true };
  } catch {
    return { value: fallback, verified: false };
  }
}

function terminalFromError(error) {
  return error instanceof LocalEditDirectTwoPlatformExecutorError
    ? error.code
    : "LOCAL_EDIT_DIRECT_EXECUTOR_PORT_THROW";
}

function makeReceipt(
  prepared,
  authority,
  startedAt,
  finishedAt,
  finishedAtVerified,
  status,
  reason,
  platformResults,
  counts,
  casChecks,
  targetLeaseReleaseVerified,
) {
  const body = deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_RECEIPT_BODY_SCHEMA,
    contract_sha256: LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_CONTRACT_SHA256,
    status,
    terminal_reason: reason,
    started_at: startedAt,
    finished_at: finishedAt,
    finished_at_verified: finishedAtVerified,
    bindings: {
      lease_nonce: prepared.lease_nonce,
      package_id: prepared.manifest.package_id,
      target_id: prepared.target.target_id,
      target_sha256: prepared.target.target_sha256,
      manifest_raw_sha256: prepared.manifest_raw_sha256,
      manifest_semantic_sha256: prepared.manifest_semantic_sha256,
      asset_closure_sha256: prepared.asset_closure_sha256,
      eligibility_proof_sha256: prepared.eligibility_proof_sha256,
      platform_preflight_proof_sha256: prepared.platform_preflight_proof_sha256,
      ready_registration_performed: false,
      authority_sha256: authority.candidate.authority_sha256,
      source_event_sha256: authority.candidate.source_event_sha256,
      authority_id: authority.candidate.authority_id,
      session_id: authority.candidate.session_id,
      turn: authority.candidate.turn,
      authority_commit_sha256: localEditCanonicalSha256(authority.commit),
      authority_store_head_sha256: authority.commit.authority_store_head_sha256,
      authority_consumed: true,
    },
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    execution_order: [...EXECUTION_ORDER],
    attempt_budget: ATTEMPT_BUDGET,
    platform_results: platformResults,
    platform_counts: counts,
    injected_source_only_port_calls:
      counts.douyin.injected_port_calls + counts.wechat_channels.injected_port_calls,
    cas_checks: casChecks,
    source_only: true,
    runtime_registered: false,
    production_adopted: false,
    final_publication_verified: false,
    published_claimed: false,
    automatic_retry_allowed: false,
    retry_safe: false,
    uncertain_absorbing_terminal: status === "UNCERTAIN",
    durable_receipt_verified: false,
    immutable_in_memory_receipt: true,
    authoritative: false,
    target_lease_release_verified: targetLeaseReleaseVerified,
    real_platform_actions_verified: false,
    real_platform_action_count: null,
    executor_core_browser_or_cdp_actions: 0,
    executor_core_database_reads: 0,
    executor_core_ledger_reads: 0,
    executor_core_ledger_writes: 0,
    executor_core_external_writes: 0,
  });
  return deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_RECEIPT_SCHEMA,
    receipt_body: body,
    receipt_body_sha256: localEditCanonicalSha256(body, "direct executor receipt body"),
  });
}

export function createLocalEditDirectTwoPlatformExecutor(options) {
  exactKeys(options, FACTORY_KEYS, "executor factory options", { ordered: true });
  exactKeys(options.targetLease, TARGET_LEASE_KEYS, "executor targetLease", { ordered: true });
  if (
    typeof options.targetLease.prepare !== "function"
    || typeof options.targetLease.assertEndCas !== "function"
    || typeof options.targetLease.close !== "function"
    || typeof options.verifyExecutionAuthority !== "function"
    || typeof options.commitAuthority !== "function"
    || typeof options.clock !== "function"
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_FACTORY_INVALID", "lease, authority, and clock ports are required functions");
  }
  exactKeys(options.ports, PORT_KEYS, "executor ports", { ordered: true });
  const ports = {};
  for (const platform of LOCAL_EDIT_PLATFORMS) {
    exactKeys(options.ports[platform], PORT_OPERATION_KEYS, `executor ports.${platform}`, { ordered: true });
    if (
      typeof options.ports[platform].upload !== "function"
      || typeof options.ports[platform].submit !== "function"
    ) {
      fail("LOCAL_EDIT_DIRECT_EXECUTOR_FACTORY_INVALID", `executor ports.${platform} are invalid`);
    }
    ports[platform] = Object.freeze({
      upload: options.ports[platform].upload,
      submit: options.ports[platform].submit,
    });
  }
  if (
    options.abortSignal !== null
    && (
      typeof options.abortSignal !== "object"
      || typeof options.abortSignal.addEventListener !== "function"
      || typeof options.abortSignal.removeEventListener !== "function"
      || typeof options.abortSignal.aborted !== "boolean"
    )
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_FACTORY_INVALID", "abortSignal must be null or AbortSignal-like");
  }
  if (
    !Number.isSafeInteger(options.operationTimeoutMs)
    || options.operationTimeoutMs < 1
    || options.operationTimeoutMs > LOCAL_EDIT_DIRECT_TWO_PLATFORM_OPERATION_TIMEOUT_MAX_MS
  ) {
    fail("LOCAL_EDIT_DIRECT_EXECUTOR_FACTORY_INVALID", "operationTimeoutMs is outside the source-only bound");
  }

  const dependencies = Object.freeze({
    prepare: options.targetLease.prepare,
    assertEndCas: options.targetLease.assertEndCas,
    closeLease: options.targetLease.close,
    verifyExecutionAuthority: options.verifyExecutionAuthority,
    commitAuthority: options.commitAuthority,
    ports: Object.freeze(ports),
    clock: options.clock,
    abortSignal: options.abortSignal,
    operationTimeoutMs: options.operationTimeoutMs,
  });
  let state = "READY";

  return Object.freeze({
    contract: CONTRACT,
    contract_sha256: LOCAL_EDIT_DIRECT_TWO_PLATFORM_EXECUTOR_CONTRACT_SHA256,
    async execute(...arguments_) {
      if (arguments_.length !== 0) {
        fail("LOCAL_EDIT_DIRECT_EXECUTOR_CALLER_ARGUMENT_FORBIDDEN", "execute accepts no caller arguments");
      }
      if (state !== "READY") {
        fail("LOCAL_EDIT_DIRECT_EXECUTOR_SINGLE_USE_CONSUMED", "executor instance cannot be retried");
      }
      state = "CLAIMING";
      if (dependencies.abortSignal?.aborted === true) {
        state = "TERMINAL";
        fail("LOCAL_EDIT_DIRECT_EXECUTOR_ABORTED_BEFORE_AUTHORITY", "execution aborted before authority claim");
      }
      const startedAt = finishClock(dependencies.clock);
      let prepared;
      let authority;
      let closeCalls = 0;
      let targetLeaseReleaseVerified = false;
      const closeLease = async () => {
        closeCalls += 1;
        if (closeCalls !== 1) {
          fail("LOCAL_EDIT_DIRECT_EXECUTOR_TARGET_LEASE_RELEASE_INVALID", "target lease close must run once");
        }
        await dependencies.closeLease();
        targetLeaseReleaseVerified = true;
      };
      try {
        prepared = validatePreparedLease(await dependencies.prepare());
        authority = await claimExecutionAuthority(
          dependencies.verifyExecutionAuthority,
          dependencies.commitAuthority,
          claimBindings(prepared),
          dependencies.clock,
        );
      } catch (error) {
        try {
          await closeLease();
        } catch {
          // Preserve the pre-mutation refusal as the primary error.
        }
        state = "TERMINAL";
        throw error;
      }

      state = "EXECUTING";
      const cas = expectedCas(prepared);
      let casChecks = 0;
      let mutationStarted = false;
      let status = "INJECTED_PORTS_ACCEPTED_TWO_PLATFORM_UNVERIFIED";
      let reason = "INJECTED_TWO_PLATFORM_SUBMIT_ACCEPTED_REAL_EFFECTS_UNVERIFIED";
      const platformResults = {
        douyin: emptyPlatformResult(),
        wechat_channels: emptyPlatformResult(),
      };
      const counts = {
        douyin: emptyCounts(),
        wechat_channels: emptyCounts(),
        kuaishou: emptyCounts(),
      };
      const stop = (nextStatus, nextReason) => {
        status = nextStatus;
        reason = nextReason;
      };
      const checkCas = async () => {
        await assertCas(dependencies.assertEndCas, cas);
        casChecks += 1;
      };

      for (const platform of LOCAL_EDIT_PLATFORMS) {
        let uploadReference = null;
        for (const operation of ["upload", "submit"]) {
          if (dependencies.abortSignal?.aborted === true) {
            stop(mutationStarted ? "UNCERTAIN" : "ABORTED", "ABORT_SIGNAL_AT_PORT_BOUNDARY");
            break;
          }
          try {
            await checkCas();
          } catch (error) {
            stop(mutationStarted ? "UNCERTAIN" : "ABORTED", terminalFromError(error));
            break;
          }
          const request = portRequest(prepared, authority, platform, operation, uploadReference);
          counts[platform][`${operation}_attempts`] += 1;
          counts[platform].injected_port_calls += 1;
          mutationStarted = true;
          let result;
          let actionError;
          try {
            result = await invokeWithBoundary(
              dependencies.ports[platform][operation],
              request,
              dependencies.operationTimeoutMs,
              dependencies.abortSignal,
            );
          } catch (error) {
            actionError = error;
          }
          let postCasError;
          try {
            await checkCas();
          } catch (error) {
            postCasError = error;
          }
          if (actionError !== undefined || postCasError !== undefined) {
            platformResults[platform].status = "UNCERTAIN";
            stop("UNCERTAIN", terminalFromError(postCasError ?? actionError));
            break;
          }
          counts[platform].receipts += 1;
          platformResults[platform][operation] = result;
          if (result.status !== "ACCEPTED") {
            platformResults[platform].status = result.status;
            if (result.status === "UNCERTAIN") {
              stop("UNCERTAIN", `${platform}.${operation}.UNCERTAIN`);
            } else {
              const acceptedUploads = LOCAL_EDIT_PLATFORMS.reduce(
                (sum, item) => sum + (platformResults[item].upload?.status === "ACCEPTED" ? 1 : 0),
                0,
              );
              const acceptedSubmits = LOCAL_EDIT_PLATFORMS.reduce(
                (sum, item) => sum + (platformResults[item].submit?.status === "ACCEPTED" ? 1 : 0),
                0,
              );
              stop(
                acceptedSubmits > 0
                  ? "PARTIAL_SUBMITTED_DEFINITIVE_STOP"
                  : acceptedUploads > 0
                    ? "STOPPED_WITH_ACCEPTED_UPLOADS"
                    : "FAILED_BEFORE_ANY_ACCEPTANCE",
                `${platform}.${operation}.FAILED`,
              );
            }
            break;
          }
          platformResults[platform].status = operation === "upload"
            ? "UPLOADED_PENDING_SUBMIT"
            : "SUBMITTED_UNVERIFIED";
          if (operation === "upload") uploadReference = result.reference;
        }
        if (status !== "INJECTED_PORTS_ACCEPTED_TWO_PLATFORM_UNVERIFIED") break;
      }

      try {
        await closeLease();
      } catch {
        targetLeaseReleaseVerified = false;
        stop(mutationStarted ? "UNCERTAIN" : "ABORTED", "TARGET_LEASE_RELEASE_UNVERIFIED");
      }
      const finished = safeFinishClock(dependencies.clock, startedAt);
      if (!finished.verified) {
        stop(mutationStarted ? "UNCERTAIN" : "ABORTED", "FINISH_CLOCK_UNVERIFIED");
      }
      state = "TERMINAL";
      return makeReceipt(
        prepared,
        authority,
        startedAt,
        finished.value,
        finished.verified,
        status,
        reason,
        platformResults,
        counts,
        casChecks,
        targetLeaseReleaseVerified,
      );
    },
  });
}
