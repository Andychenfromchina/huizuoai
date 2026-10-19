import {
  LOCAL_EDIT_PLATFORMS,
  LOCAL_EDIT_PROFILE,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import { LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256 } from "./local-edit-fixed-media-provider.js";
import { localEditManifestAssetClosureSha256 } from "./local-edit-media-replay.js";
import { localEditCanonicalSha256 } from "./local-edit-secure-json.js";

export const LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_CONTRACT_SCHEMA =
  "baishang-local-edit-exact-two-platform-executor-contract.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_RECEIPT_SCHEMA =
  "baishang-local-edit-exact-two-platform-executor-receipt.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_RECEIPT_BODY_SCHEMA =
  "baishang-local-edit-exact-two-platform-executor-receipt-body.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_TARGET_LEASE_SCHEMA =
  "baishang-local-edit-exact-two-platform-target-lease.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_READY_PROOF_SCHEMA =
  "baishang-platform-local-edit-ready-proof.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_AUTHORITY_SCHEMA =
  "baishang-local-edit-publish-execution-authority.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_AUTHORITY_COMMIT_SCHEMA =
  "baishang-local-edit-publish-execution-authority-commit.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_CAS_SCHEMA =
  "baishang-local-edit-exact-two-platform-cas.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_PORT_REQUEST_SCHEMA =
  "baishang-local-edit-exact-two-platform-port-request.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_PORT_RESULT_SCHEMA =
  "baishang-local-edit-exact-two-platform-port-result.v1";
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_OPERATION_TIMEOUT_MAX_MS = 120_000;

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,255}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const FACTORY_KEYS = Object.freeze([
  "targetLease",
  "verifyExecutionAuthority",
  "ports",
  "clock",
  "abortSignal",
  "operationTimeoutMs",
]);
const TARGET_LEASE_KEYS = Object.freeze(["prepare", "assertEndCas", "close"]);
const PORT_KEYS = Object.freeze(["douyin", "wechat_channels"]);
const PORT_OPERATION_KEYS = Object.freeze(["upload", "submit"]);
const PREPARED_LEASE_KEYS = Object.freeze([
  "schema_version", "status", "lease_nonce", "manifest", "resolution", "platform_preflight",
]);
const PREFLIGHT_KEYS = Object.freeze([
  "schema_version", "status", "requested_platforms", "checks", "checked_at",
  "proof_sha256", "platform_calls", "upload_attempts", "submit_attempts",
]);
const RESOLUTION_KEYS = Object.freeze([
  "schema_version", "status", "reason_codes", "index_path", "adapter_calls",
  "ledger_writes", "external_writes", "selected_target", "fresh_ready_proof",
]);
const TARGET_KEYS = Object.freeze([
  "schema_version", "target_id", "sequence", "state", "package_id",
  "manifest_path", "manifest_digest", "video_sha256", "source_run_id",
  "supersedes_target_id", "recorded_at", "reason_code",
]);
const READY_PROOF_KEYS = Object.freeze([
  "schema_version", "status", "profile", "requested_platforms",
  "record_sha256", "index_sha256", "manifest_semantic_sha256",
  "asset_closure_sha256", "fixed_media_provider_sha256",
  "authority_store_head_sha256", "preview_sha256",
  "ready_registration_performed", "upload_authorized", "publish_authorized",
  "platform_calls", "database_reads", "ledger_reads", "ledger_writes",
  "external_writes",
]);
const AUTHORITY_KEYS = Object.freeze([
  "schema_version", "status", "authority_kind", "scope", "authority_id",
  "authority_sha256", "source_event_sha256", "session_id", "turn",
  "observed_at", "claimed_at", "expires_at", "package_id", "target_id",
  "manifest_semantic_sha256", "asset_closure_sha256", "final_video_sha256", "platform_copy_sha256",
  "covers_sha256", "ready_proof_sha256", "target_sha256", "index_sha256",
  "platform_preflight_proof_sha256",
  "requested_platforms", "attempt_budget", "atomic_single_use_claim",
  "unconsumed_before_claim", "authority_consumed", "automatic_retry_authorized",
  "upload_authorized", "submit_authorized", "publish_authorized",
  "registration_authority", "rights_authority", "human_review_authority",
  "authority_store_head_sha256",
]);
const AUTHORITY_COMMIT_KEYS = Object.freeze([
  "schema_version", "status", "authority_sha256", "authority_store_head_sha256",
  "target_sha256", "ready_proof_sha256", "index_sha256",
  "platform_preflight_proof_sha256",
]);
const CAS_KEYS = Object.freeze([
  "schema_version", "status", "lease_nonce", "manifest_semantic_sha256",
  "target_sha256", "ready_proof_sha256", "index_sha256", "asset_closure_sha256",
  "platform_preflight_proof_sha256", "authority_sha256", "authority_store_head_sha256",
]);
const PORT_RESULT_KEYS = Object.freeze([
  "schema_version", "status", "operation", "platform", "operation_id",
  "reference", "remote_apply_proven_absent",
]);
const PLATFORM_RESULT_KEYS = Object.freeze(["status", "upload", "submit"]);
const COUNT_KEYS = Object.freeze([
  "upload_attempts", "submit_attempts", "injected_port_calls", "receipts",
]);

const ATTEMPT_BUDGET = Object.freeze({
  douyin: Object.freeze({ upload: 1, submit: 1 }),
  wechat_channels: Object.freeze({ upload: 1, submit: 1 }),
  kuaishou: Object.freeze({ upload: 0, submit: 0 }),
});

const EXECUTOR_CONTRACT = Object.freeze({
  schema_version: LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_CONTRACT_SCHEMA,
  package_version: "0.6.8",
  profile: LOCAL_EDIT_PROFILE,
  requested_platforms: [...LOCAL_EDIT_PLATFORMS],
  execution_order: [
    "douyin.upload", "douyin.submit", "wechat_channels.upload", "wechat_channels.submit",
  ],
  attempt_budget: ATTEMPT_BUDGET,
  caller_arguments: [],
  target_source: "REQUIRED_INJECTED_TARGET_LEASE_PREPARE_ASSERT_END_CAS_AND_CLOSE",
  preflight:
    "BOTH_PLATFORMS_MUST_PASS_IN_TARGET_LEASE_BEFORE_AUTHORITY_CLAIM_OR_ANY_MUTATION",
  ready_proof_role: "ELIGIBILITY_ONLY_UPLOAD_AND_PUBLISH_FALSE",
  execution_authority:
    "DISTINCT_CURRENT_ATOMIC_SINGLE_USE_PUBLISH_EXECUTION_AUTHORITY_REQUIRED",
  authority_commit_calls: 1,
  automatic_retry: false,
  uncertain_is_absorbing_terminal: true,
  stop_after_first_non_success: true,
  source_only: true,
  runtime_registered: false,
  production_adopted: false,
  final_publication_verified: false,
  durable_receipt_verified: false,
  immutable_in_memory_receipt: true,
  authoritative: false,
  trusted_target_lease_branding_verified: false,
  trusted_authority_verifier_branding_verified: false,
  current_direct_human_authority_verified: false,
  shared_durable_single_winner_verified: false,
  shared_uncertainty_fence_verified: false,
  injected_dependency_effects_verified: false,
  injected_port_effects_verified: false,
  cross_legacy_coordination_verified: false,
  real_adapter_compatibility_verified: false,
  aigc_policy_compatibility_verified: false,
});

export const LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_CONTRACT = EXECUTOR_CONTRACT;
export const LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_CONTRACT_SHA256 =
  localEditCanonicalSha256(EXECUTOR_CONTRACT, "local-edit exact two-platform executor contract");

export class LocalEditExactTwoPlatformExecutorError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditExactTwoPlatformExecutorError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditExactTwoPlatformExecutorError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label, { ordered = false } = {}) {
  if (!isRecord(value)) fail("LOCAL_EDIT_EXECUTOR_INPUT_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  const valid = ordered
    ? actual.length === expected.length && actual.every((key, index) => key === expected[index])
    : actual.length === expected.length && expected.every((key) => actual.includes(key));
  if (!valid) fail("LOCAL_EDIT_EXECUTOR_INPUT_INVALID", `${label} keys must be exact`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of expected) {
    if (descriptors[key] === undefined || !("value" in descriptors[key])) {
      fail("LOCAL_EDIT_EXECUTOR_INPUT_INVALID", `${label}.${key} must be a data property`);
    }
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_EXECUTOR_BINDING_INVALID", `${label} must be a lowercase SHA-256`);
  }
  return value;
}

function assertSafeId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value) || CONTROL.test(value)) {
    fail("LOCAL_EDIT_EXECUTOR_BINDING_INVALID", `${label} must be a safe identifier`);
  }
  return value;
}

function assertExactPlatforms(value, label) {
  if (
    !Array.isArray(value)
    || value.length !== LOCAL_EDIT_PLATFORMS.length
    || value.some((platform, index) => platform !== LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail("LOCAL_EDIT_EXECUTOR_SCOPE_INVALID", `${label} must be exactly ordered douyin,wechat_channels`);
  }
}

function assertIso(value, label) {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_INVALID", `${label} must be canonical UTC ISO time`);
  }
  return parsed;
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function clone(value, label) {
  try {
    return structuredClone(value);
  } catch {
    fail("LOCAL_EDIT_EXECUTOR_INPUT_INVALID", `${label} must be structured-cloneable plain data`);
  }
}

function assertAttemptBudget(value) {
  exactKeys(value, ["douyin", "wechat_channels", "kuaishou"], "authority.attempt_budget", { ordered: true });
  for (const platform of ["douyin", "wechat_channels", "kuaishou"]) {
    exactKeys(value[platform], ["upload", "submit"], `authority.attempt_budget.${platform}`, { ordered: true });
    const expected = ATTEMPT_BUDGET[platform];
    if (value[platform].upload !== expected.upload || value[platform].submit !== expected.submit) {
      fail("LOCAL_EDIT_EXECUTOR_SCOPE_INVALID", "authority attempt budget drifted from exact two-platform scope");
    }
  }
}

function platformPreflightMaterial(value) {
  return {
    schema_version: value.schema_version,
    status: value.status,
    requested_platforms: value.requested_platforms,
    checks: value.checks,
    checked_at: value.checked_at,
    platform_calls: value.platform_calls,
    upload_attempts: value.upload_attempts,
    submit_attempts: value.submit_attempts,
  };
}

function validatePreparedLease(value) {
  exactKeys(value, PREPARED_LEASE_KEYS, "target lease result");
  if (
    value.schema_version !== LOCAL_EDIT_EXACT_TWO_PLATFORM_TARGET_LEASE_SCHEMA
    || value.status !== "LEASED_UNIQUE_READY"
  ) {
    fail("LOCAL_EDIT_EXECUTOR_TARGET_LEASE_INVALID", "target lease did not prepare one UNIQUE_READY target");
  }
  assertSafeId(value.lease_nonce, "target lease result.lease_nonce");
  const manifest = clone(value.manifest, "target lease manifest");
  const resolution = clone(value.resolution, "target lease resolution");
  const platformPreflight = clone(value.platform_preflight, "target lease platform preflight");
  assertLocalEditPublishManifest(manifest);
  exactKeys(resolution, RESOLUTION_KEYS, "target lease resolution");
  if (
    resolution.schema_version !== "baishang-platform-publish-target-resolution.v1"
    || resolution.status !== "UNIQUE_READY"
    || !Array.isArray(resolution.reason_codes)
    || resolution.reason_codes.length !== 1
    || resolution.reason_codes[0] !== "UNIQUE_READY_TARGET"
    || resolution.index_path !== "memory/video-ip/publish-targets/index.jsonl"
    || resolution.adapter_calls !== 0
    || resolution.ledger_writes !== 0
    || resolution.external_writes !== 0
  ) {
    fail("LOCAL_EDIT_EXECUTOR_RESOLUTION_INVALID", "resolver result is not the exact zero-action UNIQUE_READY result");
  }

  const target = resolution.selected_target;
  exactKeys(target, TARGET_KEYS, "selected target");
  if (
    target.schema_version !== "publish-target.v1"
    || target.state !== "READY"
    || target.supersedes_target_id !== null
    || target.package_id !== manifest.package_id
    || target.source_run_id !== manifest.source_run_id
    || target.video_sha256 !== manifest.final_video.sha256
    || target.manifest_digest !== localEditCanonicalSha256(manifest, "local-edit publish manifest")
    || !/^LOCAL_EDIT_HOST_READY_[0-9A-F]{64}$/u.test(target.reason_code)
  ) {
    fail("LOCAL_EDIT_EXECUTOR_TARGET_INVALID", "selected target is not the exact canonical local-edit READY target");
  }
  assertSafeId(target.target_id, "selected target.target_id");
  if (!Number.isSafeInteger(target.sequence) || target.sequence < 1) {
    fail("LOCAL_EDIT_EXECUTOR_TARGET_INVALID", "selected target.sequence is invalid");
  }
  assertSha256(target.manifest_digest, "selected target.manifest_digest");
  assertSha256(target.video_sha256, "selected target.video_sha256");
  assertIso(target.recorded_at, "selected target.recorded_at");

  const proof = resolution.fresh_ready_proof;
  exactKeys(proof, READY_PROOF_KEYS, "fresh READY proof");
  assertExactPlatforms(proof.requested_platforms, "fresh READY proof.requested_platforms");
  const targetSha256 = localEditCanonicalSha256(target, "local-edit selected target");
  const assetClosureSha256 = localEditManifestAssetClosureSha256(manifest);
  const previewSha256 = target.reason_code.slice("LOCAL_EDIT_HOST_READY_".length).toLowerCase();
  if (
    proof.schema_version !== LOCAL_EDIT_EXACT_TWO_PLATFORM_READY_PROOF_SCHEMA
    || proof.status !== "VERIFIED_EXISTING_LOCAL_EDIT_READY"
    || proof.profile !== LOCAL_EDIT_PROFILE
    || proof.record_sha256 !== targetSha256
    || proof.manifest_semantic_sha256 !== target.manifest_digest
    || proof.asset_closure_sha256 !== assetClosureSha256
    || proof.fixed_media_provider_sha256 !== LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256
    || proof.preview_sha256 !== previewSha256
    || proof.ready_registration_performed !== true
    || proof.upload_authorized !== false
    || proof.publish_authorized !== false
    || ["platform_calls", "database_reads", "ledger_reads", "ledger_writes", "external_writes"]
      .some((key) => proof[key] !== 0)
  ) {
    fail("LOCAL_EDIT_EXECUTOR_READY_PROOF_INVALID", "fresh READY proof binding or zero-authority boundary drifted");
  }
  for (const [label, digest] of [
    ["fresh READY proof.record_sha256", proof.record_sha256],
    ["fresh READY proof.index_sha256", proof.index_sha256],
    ["fresh READY proof.manifest_semantic_sha256", proof.manifest_semantic_sha256],
    ["fresh READY proof.asset_closure_sha256", proof.asset_closure_sha256],
    ["fresh READY proof.fixed_media_provider_sha256", proof.fixed_media_provider_sha256],
    ["fresh READY proof.authority_store_head_sha256", proof.authority_store_head_sha256],
    ["fresh READY proof.preview_sha256", proof.preview_sha256],
  ]) assertSha256(digest, label);

  exactKeys(platformPreflight, PREFLIGHT_KEYS, "target lease platform preflight");
  assertExactPlatforms(
    platformPreflight.requested_platforms,
    "target lease platform preflight.requested_platforms",
  );
  exactKeys(
    platformPreflight.checks,
    ["douyin", "wechat_channels"],
    "target lease platform preflight.checks",
    { ordered: true },
  );
  if (
    platformPreflight.schema_version !== "baishang-local-edit-two-platform-preflight-proof.v1"
    || platformPreflight.status !== "BOTH_PLATFORMS_PASS"
    || platformPreflight.checks.douyin !== "PASS"
    || platformPreflight.checks.wechat_channels !== "PASS"
    || platformPreflight.platform_calls !== 0
    || platformPreflight.upload_attempts !== 0
    || platformPreflight.submit_attempts !== 0
  ) {
    fail(
      "LOCAL_EDIT_EXECUTOR_PREFLIGHT_INVALID",
      "both injected platform preflights must PASS before authority claim or mutation",
    );
  }
  assertIso(platformPreflight.checked_at, "target lease platform preflight.checked_at");
  assertSha256(platformPreflight.proof_sha256, "target lease platform preflight.proof_sha256");
  if (
    platformPreflight.proof_sha256
    !== localEditCanonicalSha256(
      platformPreflightMaterial(platformPreflight),
      "target lease platform preflight material",
    )
  ) {
    fail(
      "LOCAL_EDIT_EXECUTOR_PREFLIGHT_INVALID",
      "platform preflight proof SHA-256 does not bind its exact material",
    );
  }

  return deepFreeze({
    lease_nonce: value.lease_nonce,
    manifest,
    resolution,
    target,
    proof,
    platform_preflight: platformPreflight,
    manifest_semantic_sha256: target.manifest_digest,
    target_sha256: targetSha256,
    ready_proof_sha256: localEditCanonicalSha256(proof, "local-edit READY proof"),
    index_sha256: proof.index_sha256,
    asset_closure_sha256: assetClosureSha256,
  });
}

function claimBindings(prepared) {
  return deepFreeze({
    schema_version: "baishang-local-edit-publish-execution-claim-request.v1",
    package_id: prepared.manifest.package_id,
    target_id: prepared.target.target_id,
    manifest_semantic_sha256: prepared.manifest_semantic_sha256,
    asset_closure_sha256: prepared.asset_closure_sha256,
    final_video_sha256: prepared.manifest.final_video.sha256,
    platform_copy_sha256: {
      douyin: prepared.manifest.platform_copy.douyin.sha256,
      wechat_channels: prepared.manifest.platform_copy.wechat_channels.sha256,
    },
    covers_sha256: {
      portrait_3_4: prepared.manifest.covers.portrait_3_4.sha256,
      landscape_4_3: prepared.manifest.covers.landscape_4_3.sha256,
    },
    ready_proof_sha256: prepared.ready_proof_sha256,
    target_sha256: prepared.target_sha256,
    index_sha256: prepared.index_sha256,
    platform_preflight_proof_sha256: prepared.platform_preflight.proof_sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    attempt_budget: ATTEMPT_BUDGET,
    automatic_retry_authorized: false,
  });
}

function validateAuthority(value, bindings, nowMs) {
  exactKeys(value, AUTHORITY_KEYS, "execution authority");
  assertExactPlatforms(value.requested_platforms, "execution authority.requested_platforms");
  assertAttemptBudget(value.attempt_budget);
  exactKeys(value.platform_copy_sha256, ["douyin", "wechat_channels"], "execution authority.platform_copy_sha256", { ordered: true });
  exactKeys(value.covers_sha256, ["portrait_3_4", "landscape_4_3"], "execution authority.covers_sha256", { ordered: true });
  if (
    value.schema_version !== LOCAL_EDIT_EXACT_TWO_PLATFORM_AUTHORITY_SCHEMA
    || value.status !== "ATOMIC_SINGLE_USE_CLAIMED"
    || value.authority_kind !== "PUBLISH_EXECUTION"
    || value.scope !== "LOCAL_EDIT_EXACT_TWO_PLATFORM_PUBLISH_EXECUTION"
    || value.package_id !== bindings.package_id
    || value.target_id !== bindings.target_id
    || value.manifest_semantic_sha256 !== bindings.manifest_semantic_sha256
    || value.asset_closure_sha256 !== bindings.asset_closure_sha256
    || value.final_video_sha256 !== bindings.final_video_sha256
    || localEditCanonicalSha256(value.platform_copy_sha256, "authority platform copy")
      !== localEditCanonicalSha256(bindings.platform_copy_sha256, "claim platform copy")
    || localEditCanonicalSha256(value.covers_sha256, "authority covers")
      !== localEditCanonicalSha256(bindings.covers_sha256, "claim covers")
    || value.ready_proof_sha256 !== bindings.ready_proof_sha256
    || value.target_sha256 !== bindings.target_sha256
    || value.index_sha256 !== bindings.index_sha256
    || value.platform_preflight_proof_sha256 !== bindings.platform_preflight_proof_sha256
    || value.atomic_single_use_claim !== true
    || value.unconsumed_before_claim !== true
    || value.authority_consumed !== true
    || value.automatic_retry_authorized !== false
    || value.upload_authorized !== true
    || value.submit_authorized !== true
    || value.publish_authorized !== true
    || value.registration_authority !== false
    || value.rights_authority !== false
    || value.human_review_authority !== false
  ) {
    fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_INVALID", "execution authority is stale, wrong-scope, consumed, or binding-drifted");
  }
  for (const label of [
    "authority_sha256", "source_event_sha256", "manifest_semantic_sha256", "asset_closure_sha256",
    "final_video_sha256", "ready_proof_sha256", "target_sha256", "index_sha256",
    "platform_preflight_proof_sha256",
    "authority_store_head_sha256",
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
    fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_INVALID", "execution authority.turn is invalid");
  }
  const observedMs = assertIso(value.observed_at, "execution authority.observed_at");
  const claimedMs = assertIso(value.claimed_at, "execution authority.claimed_at");
  const expiresMs = assertIso(value.expires_at, "execution authority.expires_at");
  if (observedMs > claimedMs || claimedMs > nowMs + 1000 || expiresMs <= nowMs || claimedMs >= expiresMs) {
    fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_INVALID", "execution authority is not current at atomic claim");
  }
  return deepFreeze(clone(value, "execution authority"));
}

async function claimExecutionAuthority(verifier, bindings, clock) {
  let calls = 0;
  let awaited = 0;
  let settled = 0;
  let gateOpen = true;
  let authority;
  let expectedResult;
  const commit = (candidate) => {
    calls += 1;
    if (!gateOpen || calls !== 1) {
      fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_COMMIT_INVALID", "authority commit must occur exactly once before verifier settles");
    }
    const commitNowMs = Date.parse(finishClock(clock));
    authority = validateAuthority(candidate, bindings, commitNowMs);
    expectedResult = deepFreeze({
      schema_version: LOCAL_EDIT_EXACT_TWO_PLATFORM_AUTHORITY_COMMIT_SCHEMA,
      status: "ATOMIC_SINGLE_USE_CLAIM_COMMITTED",
      authority_sha256: authority.authority_sha256,
      authority_store_head_sha256: authority.authority_store_head_sha256,
      target_sha256: bindings.target_sha256,
      ready_proof_sha256: bindings.ready_proof_sha256,
      index_sha256: bindings.index_sha256,
      platform_preflight_proof_sha256: bindings.platform_preflight_proof_sha256,
    });
    let thenCalled = false;
    return Object.freeze({
      then(resolve, reject) {
        if (thenCalled) {
          reject(new LocalEditExactTwoPlatformExecutorError(
            "LOCAL_EDIT_EXECUTOR_AUTHORITY_COMMIT_INVALID",
            "authority commit thenable may settle only once",
          ));
          return;
        }
        thenCalled = true;
        awaited += 1;
        queueMicrotask(() => {
          settled += 1;
          resolve(expectedResult);
        });
      },
    });
  };
  let result;
  try {
    result = await verifier(Object.freeze({ ...bindings, commit }));
  } catch (error) {
    gateOpen = false;
    if (error instanceof LocalEditExactTwoPlatformExecutorError) throw error;
    fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_CLAIM_FAILED", `authority verifier refused the atomic claim: ${error?.message ?? "unknown"}`);
  }
  gateOpen = false;
  if (calls !== 1 || awaited !== 1 || settled !== 1 || authority === undefined) {
    fail("LOCAL_EDIT_EXECUTOR_AUTHORITY_COMMIT_INVALID", "authority verifier must call and await commit exactly once");
  }
  exactKeys(result, AUTHORITY_COMMIT_KEYS, "authority verifier result");
  if (result !== expectedResult) {
    fail(
      "LOCAL_EDIT_EXECUTOR_AUTHORITY_COMMIT_INVALID",
      "authority verifier must return the exact awaited commit result object",
    );
  }
  return authority;
}

function expectedCas(prepared, authority) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_EXACT_TWO_PLATFORM_CAS_SCHEMA,
    status: "STABLE",
    lease_nonce: prepared.lease_nonce,
    manifest_semantic_sha256: prepared.manifest_semantic_sha256,
    target_sha256: prepared.target_sha256,
    ready_proof_sha256: prepared.ready_proof_sha256,
    index_sha256: prepared.index_sha256,
    asset_closure_sha256: prepared.asset_closure_sha256,
    platform_preflight_proof_sha256: prepared.platform_preflight.proof_sha256,
    authority_sha256: authority.authority_sha256,
    authority_store_head_sha256: authority.authority_store_head_sha256,
  });
}

async function assertCas(assertEndCas, expected) {
  const observed = await assertEndCas(expected);
  exactKeys(observed, CAS_KEYS, "target lease CAS result");
  if (localEditCanonicalSha256(observed, "observed target lease CAS") !== localEditCanonicalSha256(expected, "expected target lease CAS")) {
    fail("LOCAL_EDIT_EXECUTOR_CAS_DRIFT", "manifest/target/READY/index/asset/authority CAS drifted");
  }
}

function operationId(bindings, authority, platform, operation) {
  return `local-edit:${localEditCanonicalSha256({
    authority_sha256: authority.authority_sha256,
    target_sha256: bindings.target_sha256,
    platform,
    operation,
  }, "local-edit operation id").slice(0, 32)}`;
}

function portRequest(prepared, authority, platform, operation, uploadReference) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_EXACT_TWO_PLATFORM_PORT_REQUEST_SCHEMA,
    operation,
    operation_id: operationId(prepared, authority, platform, operation),
    platform,
    package_id: prepared.manifest.package_id,
    target_id: prepared.target.target_id,
    manifest_semantic_sha256: prepared.manifest_semantic_sha256,
    ready_proof_sha256: prepared.ready_proof_sha256,
    authority_sha256: authority.authority_sha256,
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
    value.schema_version !== LOCAL_EDIT_EXACT_TWO_PLATFORM_PORT_RESULT_SCHEMA
    || !["ACCEPTED", "FAILED", "UNCERTAIN"].includes(value.status)
    || value.operation !== request.operation
    || value.platform !== request.platform
    || value.operation_id !== request.operation_id
    || typeof value.remote_apply_proven_absent !== "boolean"
  ) {
    fail("LOCAL_EDIT_EXECUTOR_PORT_RESULT_INVALID", "injected port returned a non-exact result");
  }
  if (value.status === "ACCEPTED") {
    if (
      typeof value.reference !== "string"
      || value.reference.length < 1
      || value.reference.length > 1024
      || CONTROL.test(value.reference)
      || value.remote_apply_proven_absent !== false
    ) {
      fail("LOCAL_EDIT_EXECUTOR_PORT_RESULT_INVALID", "accepted port result requires one opaque reference");
    }
  } else if (value.reference !== null || value.remote_apply_proven_absent !== (value.status === "FAILED")) {
    fail("LOCAL_EDIT_EXECUTOR_PORT_RESULT_INVALID", "failed/uncertain port result classification is invalid");
  }
  return deepFreeze(clone(value, "injected port result"));
}

async function invokeWithBoundary(fn, request, timeoutMs, abortSignal) {
  let timer;
  let abortListener;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new LocalEditExactTwoPlatformExecutorError(
      "LOCAL_EDIT_EXECUTOR_PORT_TIMEOUT",
      `${request.platform}.${request.operation} timed out`,
    )), timeoutMs);
    timer.unref?.();
  });
  const aborted = new Promise((_, reject) => {
    if (abortSignal === null) return;
    abortListener = () => reject(new LocalEditExactTwoPlatformExecutorError(
      "LOCAL_EDIT_EXECUTOR_ABORTED_DURING_PORT",
      `${request.platform}.${request.operation} was aborted`,
    ));
    abortSignal.addEventListener("abort", abortListener, { once: true });
  });
  try {
    if (abortSignal?.aborted === true) {
      fail("LOCAL_EDIT_EXECUTOR_ABORTED_DURING_PORT", `${request.platform}.${request.operation} was aborted`);
    }
    const value = await Promise.race([Promise.resolve().then(() => fn(request)), timeout, aborted]);
    return validatePortResult(value, request);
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

function receipt(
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
  for (const platform of LOCAL_EDIT_PLATFORMS) {
    exactKeys(platformResults[platform], PLATFORM_RESULT_KEYS, `platform_results.${platform}`);
    exactKeys(counts[platform], COUNT_KEYS, `platform_counts.${platform}`);
  }
  exactKeys(counts.kuaishou, COUNT_KEYS, "platform_counts.kuaishou");
  const injectedPortCalls = LOCAL_EDIT_PLATFORMS.reduce(
    (sum, platform) => sum + counts[platform].injected_port_calls,
    0,
  );
  const body = deepFreeze({
    schema_version: LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_RECEIPT_BODY_SCHEMA,
    contract_sha256: LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_CONTRACT_SHA256,
    status,
    terminal_reason: reason,
    started_at: startedAt,
    finished_at: finishedAt,
    finished_at_verified: finishedAtVerified,
    bindings: {
      lease_nonce: prepared.lease_nonce,
      package_id: prepared.manifest.package_id,
      target_id: prepared.target.target_id,
      manifest_semantic_sha256: prepared.manifest_semantic_sha256,
      target_sha256: prepared.target_sha256,
      ready_proof_sha256: prepared.ready_proof_sha256,
      index_sha256: prepared.index_sha256,
      asset_closure_sha256: prepared.asset_closure_sha256,
      platform_preflight_proof_sha256: prepared.platform_preflight.proof_sha256,
      authority_sha256: authority.authority_sha256,
      authority_id: authority.authority_id,
      source_event_sha256: authority.source_event_sha256,
      session_id: authority.session_id,
      turn: authority.turn,
      authority_consumed: true,
      authority_store_head_sha256: authority.authority_store_head_sha256,
    },
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    execution_order: [
      "douyin.upload", "douyin.submit", "wechat_channels.upload", "wechat_channels.submit",
    ],
    attempt_budget: ATTEMPT_BUDGET,
    platform_results: platformResults,
    platform_counts: counts,
    injected_source_only_port_calls: injectedPortCalls,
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
    trusted_target_lease_branding_verified: false,
    trusted_authority_verifier_branding_verified: false,
    current_direct_human_authority_verified: false,
    shared_durable_single_winner_verified: false,
    shared_uncertainty_fence_verified: false,
    injected_dependency_effects_verified: false,
    injected_port_effects_verified: false,
    target_lease_release_verified: targetLeaseReleaseVerified,
    cross_legacy_coordination_verified: false,
    real_adapter_compatibility_verified: false,
    aigc_policy_compatibility_verified: false,
    real_platform_actions_verified: false,
    real_platform_action_count: null,
    executor_core_browser_or_cdp_actions: 0,
    executor_core_database_reads: 0,
    executor_core_ledger_reads: 0,
    executor_core_ledger_writes: 0,
    executor_core_external_writes: 0,
  });
  return deepFreeze({
    schema_version: LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_RECEIPT_SCHEMA,
    receipt_body: body,
    receipt_body_sha256: localEditCanonicalSha256(body, "local-edit executor receipt body"),
  });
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
  return error instanceof LocalEditExactTwoPlatformExecutorError ? error.code : "LOCAL_EDIT_EXECUTOR_PORT_THROW";
}

export function createLocalEditExactTwoPlatformExecutor(options) {
  exactKeys(options, FACTORY_KEYS, "executor factory options", { ordered: true });
  exactKeys(options.targetLease, TARGET_LEASE_KEYS, "executor targetLease", { ordered: true });
  if (
    typeof options.targetLease.prepare !== "function"
    || typeof options.targetLease.assertEndCas !== "function"
    || typeof options.targetLease.close !== "function"
  ) {
    fail("LOCAL_EDIT_EXECUTOR_FACTORY_INVALID", "targetLease must provide prepare, assertEndCas, and close functions");
  }
  if (typeof options.verifyExecutionAuthority !== "function" || typeof options.clock !== "function") {
    fail("LOCAL_EDIT_EXECUTOR_FACTORY_INVALID", "authority verifier and clock must be functions");
  }
  exactKeys(options.ports, PORT_KEYS, "executor ports", { ordered: true });
  const ports = {};
  for (const platform of LOCAL_EDIT_PLATFORMS) {
    exactKeys(options.ports[platform], PORT_OPERATION_KEYS, `executor ports.${platform}`, { ordered: true });
    if (
      typeof options.ports[platform].upload !== "function"
      || typeof options.ports[platform].submit !== "function"
    ) {
      fail("LOCAL_EDIT_EXECUTOR_FACTORY_INVALID", `executor ports.${platform} must provide upload and submit`);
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
    fail("LOCAL_EDIT_EXECUTOR_FACTORY_INVALID", "abortSignal must be null or an AbortSignal-like object");
  }
  if (
    !Number.isSafeInteger(options.operationTimeoutMs)
    || options.operationTimeoutMs < 1
    || options.operationTimeoutMs > LOCAL_EDIT_EXACT_TWO_PLATFORM_OPERATION_TIMEOUT_MAX_MS
  ) {
    fail("LOCAL_EDIT_EXECUTOR_FACTORY_INVALID", "operationTimeoutMs is outside the fixed source-only bound");
  }

  const dependencies = Object.freeze({
    prepare: options.targetLease.prepare,
    assertEndCas: options.targetLease.assertEndCas,
    closeLease: options.targetLease.close,
    verifyExecutionAuthority: options.verifyExecutionAuthority,
    ports: Object.freeze(ports),
    clock: options.clock,
    abortSignal: options.abortSignal,
    operationTimeoutMs: options.operationTimeoutMs,
  });
  let state = "READY";

  return Object.freeze({
    contract: EXECUTOR_CONTRACT,
    contract_sha256: LOCAL_EDIT_EXACT_TWO_PLATFORM_EXECUTOR_CONTRACT_SHA256,
    async execute(...arguments_) {
      if (arguments_.length !== 0) {
        fail("LOCAL_EDIT_EXECUTOR_CALLER_ARGUMENT_FORBIDDEN", "executor.execute accepts no caller arguments");
      }
      if (state !== "READY") {
        fail("LOCAL_EDIT_EXECUTOR_SINGLE_USE_CONSUMED", "this executor instance is single-use and cannot be retried");
      }
      state = "CLAIMING";
      if (dependencies.abortSignal?.aborted === true) {
        state = "TERMINAL";
        fail("LOCAL_EDIT_EXECUTOR_ABORTED_BEFORE_AUTHORITY", "execution aborted before authority claim");
      }

      let startedAt;
      try {
        startedAt = finishClock(dependencies.clock);
      } catch (error) {
        state = "TERMINAL";
        throw error;
      }
      let prepared;
      let authority;
      let leaseCloseCalls = 0;
      let targetLeaseReleaseVerified = false;
      const closeLease = async () => {
        leaseCloseCalls += 1;
        if (leaseCloseCalls !== 1) {
          fail("LOCAL_EDIT_EXECUTOR_TARGET_LEASE_RELEASE_INVALID", "target lease close must run exactly once");
        }
        await dependencies.closeLease();
        targetLeaseReleaseVerified = true;
      };
      try {
        prepared = validatePreparedLease(await dependencies.prepare());
        const bindings = claimBindings(prepared);
        authority = await claimExecutionAuthority(
          dependencies.verifyExecutionAuthority,
          bindings,
          dependencies.clock,
        );
      } catch (error) {
        try {
          await closeLease();
        } catch {
          // The original pre-mutation refusal remains primary; the instance is terminal either way.
        }
        state = "TERMINAL";
        throw error;
      }
      state = "EXECUTING";
      const cas = expectedCas(prepared, authority);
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

      try {
        await checkCas();
        for (const platform of LOCAL_EDIT_PLATFORMS) {
          let uploadReference = null;
          for (const operation of ["upload", "submit"]) {
            if (dependencies.abortSignal?.aborted === true) {
              stop(mutationStarted ? "UNCERTAIN" : "ABORTED", "ABORT_SIGNAL_AT_PORT_BOUNDARY");
              break;
            }
            await checkCas();
            const request = portRequest(prepared, authority, platform, operation, uploadReference);
            counts[platform][`${operation}_attempts`] += 1;
            counts[platform].injected_port_calls += 1;
            mutationStarted = true;
            let result;
            try {
              result = await invokeWithBoundary(
                dependencies.ports[platform][operation],
                request,
                dependencies.operationTimeoutMs,
                dependencies.abortSignal,
              );
            } catch (error) {
              platformResults[platform][operation] = null;
              platformResults[platform].status = "UNCERTAIN";
              stop("UNCERTAIN", terminalFromError(error));
              break;
            }
            counts[platform].receipts += 1;
            platformResults[platform][operation] = result;
            if (result.status !== "ACCEPTED") {
              platformResults[platform].status = result.status;
              if (result.status === "UNCERTAIN") {
                stop("UNCERTAIN", `${platform}.${operation}.UNCERTAIN`);
              } else {
                const acceptedSubmits = LOCAL_EDIT_PLATFORMS.reduce(
                  (sum, item) => sum + (platformResults[item].submit?.status === "ACCEPTED" ? 1 : 0),
                  0,
                );
                const acceptedUploads = LOCAL_EDIT_PLATFORMS.reduce(
                  (sum, item) => sum + (platformResults[item].upload?.status === "ACCEPTED" ? 1 : 0),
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
            try {
              await checkCas();
            } catch (error) {
              platformResults[platform].status = "UNCERTAIN";
              stop("UNCERTAIN", terminalFromError(error));
              break;
            }
          }
          if (status !== "INJECTED_PORTS_ACCEPTED_TWO_PLATFORM_UNVERIFIED") break;
        }
      } catch (error) {
        stop(mutationStarted ? "UNCERTAIN" : "ABORTED", terminalFromError(error));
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
      return receipt(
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
