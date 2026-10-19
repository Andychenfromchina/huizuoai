import { dirname } from "node:path";

import {
  LOCAL_EDIT_PLATFORMS,
  LOCAL_EDIT_PROFILE,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import { openLocalEditCanonicalManifest } from "./local-edit-host-dispatch.js";
import {
  localEditManifestAssetClosureSha256,
  openLocalEditMediaReplayLease,
} from "./local-edit-media-replay.js";
import { localEditCanonicalSha256 } from "./local-edit-secure-json.js";

export const LOCAL_EDIT_DIRECT_TARGET_LEASE_SCHEMA =
  "baishang-local-edit-direct-target-lease.v1";
export const LOCAL_EDIT_DIRECT_TARGET_RESOLUTION_SCHEMA =
  "baishang-platform-publish-target-resolution.v2";
export const LOCAL_EDIT_DIRECT_TARGET_SCHEMA = "baishang-local-edit-direct-target.v1";
export const LOCAL_EDIT_DIRECT_ELIGIBILITY_REQUEST_SCHEMA =
  "baishang-local-edit-direct-eligibility-request.v1";
export const LOCAL_EDIT_DIRECT_ELIGIBILITY_PROOF_SCHEMA =
  "baishang-local-edit-direct-eligibility-proof.v1";
export const LOCAL_EDIT_DIRECT_PREFLIGHT_REQUEST_SCHEMA =
  "baishang-local-edit-direct-platform-preflight-request.v1";
export const LOCAL_EDIT_DIRECT_PREFLIGHT_PROOF_SCHEMA =
  "baishang-local-edit-direct-platform-preflight-proof.v1";
export const LOCAL_EDIT_DIRECT_TARGET_CAS_SCHEMA =
  "baishang-local-edit-direct-target-cas.v1";

const SHA256 = /^[0-9a-f]{64}$/u;
const FACTORY_KEYS = Object.freeze([
  "workspaceRoot",
  "manifestPath",
  "expectedManifestRawSha256",
  "expectedManifestSemanticSha256",
  "requestedPlatforms",
  "trustedSourceRoots",
  "expectedProviderSha256",
  "provider",
  "verifyEligibility",
  "verifyPlatformPreflight",
]);
const ELIGIBILITY_BINDING_KEYS = Object.freeze([
  "package_id",
  "manifest_path",
  "manifest_raw_sha256",
  "manifest_semantic_sha256",
  "asset_closure_sha256",
  "final_video_sha256",
  "requested_platforms",
  "media_replay_receipt_sha256",
]);
const ELIGIBILITY_CHECK_KEYS = Object.freeze([
  "rights",
  "human_final_review",
  "integrity",
  "dedup",
]);
const ELIGIBILITY_CONTROL_KEYS = Object.freeze([
  "ready_index_reads",
  "ready_index_writes",
  "adapter_calls",
  "database_reads",
  "ledger_reads",
  "ledger_writes",
  "external_writes",
]);
const PREFLIGHT_BINDING_KEYS = Object.freeze([
  "package_id",
  "manifest_semantic_sha256",
  "requested_platforms",
  "eligibility_proof_sha256",
]);
const PREFLIGHT_CHECK_KEYS = Object.freeze(["douyin", "wechat_channels"]);
const PREFLIGHT_CONTROL_KEYS = Object.freeze([
  "platform_calls",
  "upload_attempts",
  "submit_attempts",
  "ledger_reads",
  "ledger_writes",
  "external_writes",
]);
const CAS_KEYS = Object.freeze([
  "schema_version",
  "status",
  "lease_nonce",
  "manifest_raw_sha256",
  "manifest_semantic_sha256",
  "asset_closure_sha256",
  "eligibility_proof_sha256",
  "platform_preflight_proof_sha256",
]);

export class LocalEditDirectTargetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditDirectTargetError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditDirectTargetError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactDataKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_DIRECT_INPUT_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  if (actual.length !== expected.length || !expected.every((key) => actual.includes(key))) {
    fail("LOCAL_EDIT_DIRECT_INPUT_INVALID", `${label} keys must be exact`);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of expected) {
    if (descriptors[key] === undefined || !("value" in descriptors[key])) {
      fail("LOCAL_EDIT_DIRECT_INPUT_INVALID", `${label}.${key} must be a data property`);
    }
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_DIRECT_BINDING_INVALID", `${label} must be a lowercase SHA-256`);
  }
  return value;
}

function assertExactPlatforms(value, label) {
  if (
    !Array.isArray(value)
    || value.length !== LOCAL_EDIT_PLATFORMS.length
    || value.some((platform, index) => platform !== LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail(
      "LOCAL_EDIT_DIRECT_SCOPE_INVALID",
      `${label} must be exactly ordered douyin,wechat_channels; kuaishou is forbidden`,
    );
  }
  return [...LOCAL_EDIT_PLATFORMS];
}

function assertZeroControls(value, keys, label) {
  exactDataKeys(value, keys, label);
  for (const key of keys) {
    if (value[key] !== 0) {
      fail("LOCAL_EDIT_DIRECT_SIDE_EFFECT_REPORTED", `${label}.${key} must equal zero`);
    }
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function frozenClone(value, label) {
  try {
    return deepFreeze(structuredClone(value));
  } catch {
    fail("LOCAL_EDIT_DIRECT_INPUT_INVALID", `${label} must be structured-cloneable data`);
  }
}

function expectedEligibilityBinding(context) {
  return {
    package_id: context.manifest.package_id,
    manifest_path: context.manifestPath,
    manifest_raw_sha256: context.rawSha256,
    manifest_semantic_sha256: context.semanticSha256,
    asset_closure_sha256: context.assetClosureSha256,
    final_video_sha256: context.manifest.final_video.sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    media_replay_receipt_sha256: context.mediaReplayReceiptSha256,
  };
}

function assertEligibilityBinding(value, expected) {
  exactDataKeys(value, ELIGIBILITY_BINDING_KEYS, "eligibility proof.binding");
  assertExactPlatforms(value.requested_platforms, "eligibility proof.binding.requested_platforms");
  for (const key of ELIGIBILITY_BINDING_KEYS) {
    if (key === "requested_platforms") continue;
    if (value[key] !== expected[key]) {
      fail("LOCAL_EDIT_DIRECT_BINDING_MISMATCH", `eligibility proof.binding.${key} drifted`);
    }
  }
}

function normalizeEligibilityProof(value, context) {
  exactDataKeys(value, [
    "schema_version",
    "status",
    "authority",
    "binding",
    "checks",
    "controls",
    "ready_registration_performed",
    "upload_authorized",
    "submit_authorized",
    "publish_authorized",
  ], "eligibility proof");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_ELIGIBILITY_PROOF_SCHEMA
    || value.status !== "VERIFIED_DIRECT_LOCAL_EDIT_ELIGIBLE"
    || value.authority !== "HOST_INJECTED_ELIGIBILITY_VERIFIER"
  ) {
    fail("LOCAL_EDIT_DIRECT_ELIGIBILITY_INVALID", "eligibility proof identity is invalid");
  }
  assertEligibilityBinding(value.binding, expectedEligibilityBinding(context));
  exactDataKeys(value.checks, ELIGIBILITY_CHECK_KEYS, "eligibility proof.checks");
  exactDataKeys(value.checks.rights, ["status", "artifact_sha256"], "eligibility proof.checks.rights");
  exactDataKeys(
    value.checks.human_final_review,
    ["status", "artifact_sha256"],
    "eligibility proof.checks.human_final_review",
  );
  exactDataKeys(
    value.checks.integrity,
    ["status", "asset_closure_sha256"],
    "eligibility proof.checks.integrity",
  );
  exactDataKeys(
    value.checks.dedup,
    ["status", "final_video_sha256"],
    "eligibility proof.checks.dedup",
  );
  if (
    value.checks.rights.status !== "PASS"
    || value.checks.rights.artifact_sha256 !== context.manifest.rights_attestation.sha256
    || value.checks.human_final_review.status !== "PASS"
    || value.checks.human_final_review.artifact_sha256
      !== context.manifest.human_final_review.sha256
    || value.checks.integrity.status !== "PASS"
    || value.checks.integrity.asset_closure_sha256 !== context.assetClosureSha256
    || value.checks.dedup.status !== "CLEAR"
    || value.checks.dedup.final_video_sha256 !== context.manifest.final_video.sha256
  ) {
    fail("LOCAL_EDIT_DIRECT_ELIGIBILITY_INVALID", "eligibility proof checks did not all pass exact bindings");
  }
  assertZeroControls(value.controls, ELIGIBILITY_CONTROL_KEYS, "eligibility proof.controls");
  if (
    value.ready_registration_performed !== false
    || value.upload_authorized !== false
    || value.submit_authorized !== false
    || value.publish_authorized !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FORBIDDEN", "eligibility proof must not carry registration or publish authority");
  }
  return frozenClone(value, "eligibility proof");
}

function expectedPreflightBinding(context, eligibilityProofSha256) {
  return {
    package_id: context.manifest.package_id,
    manifest_semantic_sha256: context.semanticSha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    eligibility_proof_sha256: eligibilityProofSha256,
  };
}

function normalizePlatformPreflight(value, context, eligibilityProofSha256) {
  exactDataKeys(value, [
    "schema_version",
    "status",
    "binding",
    "checks",
    "controls",
    "upload_authorized",
    "submit_authorized",
    "publish_authorized",
  ], "platform preflight proof");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_PREFLIGHT_PROOF_SCHEMA
    || value.status !== "BOTH_REQUESTED_PLATFORMS_PASS"
  ) {
    fail("LOCAL_EDIT_DIRECT_PREFLIGHT_INVALID", "platform preflight proof identity is invalid");
  }
  const expected = expectedPreflightBinding(context, eligibilityProofSha256);
  exactDataKeys(value.binding, PREFLIGHT_BINDING_KEYS, "platform preflight proof.binding");
  assertExactPlatforms(value.binding.requested_platforms, "platform preflight proof.binding.requested_platforms");
  for (const key of PREFLIGHT_BINDING_KEYS) {
    if (key === "requested_platforms") continue;
    if (value.binding[key] !== expected[key]) {
      fail("LOCAL_EDIT_DIRECT_BINDING_MISMATCH", `platform preflight proof.binding.${key} drifted`);
    }
  }
  exactDataKeys(value.checks, PREFLIGHT_CHECK_KEYS, "platform preflight proof.checks");
  if (value.checks.douyin !== "PASS" || value.checks.wechat_channels !== "PASS") {
    fail("LOCAL_EDIT_DIRECT_PREFLIGHT_INVALID", "both requested platform checks must pass");
  }
  assertZeroControls(value.controls, PREFLIGHT_CONTROL_KEYS, "platform preflight proof.controls");
  if (
    value.upload_authorized !== false
    || value.submit_authorized !== false
    || value.publish_authorized !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FORBIDDEN", "platform preflight must not grant publish authority");
  }
  return frozenClone(value, "platform preflight proof");
}

async function closeResources(mediaLease, manifestBinding) {
  let firstError;
  try {
    if (mediaLease !== undefined) await mediaLease.close();
  } catch (error) {
    firstError = error;
  }
  try {
    if (manifestBinding !== undefined) await manifestBinding.close();
  } catch (error) {
    firstError ??= error;
  }
  if (firstError !== undefined) throw firstError;
}

function makeCas(prepared) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TARGET_CAS_SCHEMA,
    status: "DIRECT_LOCAL_EDIT_BINDINGS_HELD",
    lease_nonce: prepared.lease_nonce,
    manifest_raw_sha256: prepared.resolution.selected_target.manifest_raw_sha256,
    manifest_semantic_sha256: prepared.resolution.selected_target.manifest_semantic_sha256,
    asset_closure_sha256: prepared.resolution.selected_target.asset_closure_sha256,
    eligibility_proof_sha256: prepared.resolution.eligibility_proof_sha256,
    platform_preflight_proof_sha256: prepared.platform_preflight.proof_sha256,
  });
}

/**
 * Bind one canonical local-edit package directly, without reading or writing a
 * READY index. The returned lease proves selection and file stability only;
 * current single-use upload/submit authority remains a separate concern.
 */
export function createLocalEditDirectTargetLease(options) {
  exactDataKeys(options, FACTORY_KEYS, "direct target factory options");
  const requestedPlatforms = assertExactPlatforms(options.requestedPlatforms, "requestedPlatforms");
  assertSha256(options.expectedManifestRawSha256, "expectedManifestRawSha256");
  assertSha256(options.expectedManifestSemanticSha256, "expectedManifestSemanticSha256");
  assertSha256(options.expectedProviderSha256, "expectedProviderSha256");
  if (!options.provider || typeof options.provider.verify !== "function") {
    fail("LOCAL_EDIT_DIRECT_PROVIDER_INVALID", "provider.verify is required");
  }
  if (typeof options.verifyEligibility !== "function") {
    fail("LOCAL_EDIT_DIRECT_VERIFIER_INVALID", "verifyEligibility must be a function");
  }
  if (typeof options.verifyPlatformPreflight !== "function") {
    fail("LOCAL_EDIT_DIRECT_VERIFIER_INVALID", "verifyPlatformPreflight must be a function");
  }
  if (!Array.isArray(options.trustedSourceRoots) || options.trustedSourceRoots.length < 1) {
    fail("LOCAL_EDIT_DIRECT_INPUT_INVALID", "trustedSourceRoots must be a non-empty array");
  }
  const configured = Object.freeze({
    workspaceRoot: options.workspaceRoot,
    manifestPath: options.manifestPath,
    expectedManifestRawSha256: options.expectedManifestRawSha256,
    expectedManifestSemanticSha256: options.expectedManifestSemanticSha256,
    requestedPlatforms,
    trustedSourceRoots: Object.freeze([...options.trustedSourceRoots]),
    expectedProviderSha256: options.expectedProviderSha256,
    provider: Object.freeze({ verify: options.provider.verify.bind(options.provider) }),
    verifyEligibility: options.verifyEligibility,
    verifyPlatformPreflight: options.verifyPlatformPreflight,
  });

  let lifecycle = "NEW";
  let manifestBinding;
  let mediaLease;
  let prepared;
  let closePromise;

  const assertHeld = async () => {
    if (lifecycle !== "PREPARED") {
      fail("LOCAL_EDIT_DIRECT_LEASE_NOT_OPEN", "direct target lease is not prepared and open");
    }
    await manifestBinding.assertEndCas();
    await mediaLease.assertEndCas();
    await manifestBinding.assertEndCas();
    return makeCas(prepared);
  };

  const prepare = async () => {
    if (lifecycle !== "NEW") {
      fail("LOCAL_EDIT_DIRECT_LEASE_REUSED", "direct target lease prepare is single-use");
    }
    lifecycle = "PREPARING";
    try {
      manifestBinding = await openLocalEditCanonicalManifest(
        configured.workspaceRoot,
        configured.manifestPath,
      );
      if (
        manifestBinding.rawSha256 !== configured.expectedManifestRawSha256
        || manifestBinding.semanticSha256 !== configured.expectedManifestSemanticSha256
      ) {
        fail("LOCAL_EDIT_DIRECT_BINDING_MISMATCH", "manifest raw or semantic SHA-256 drifted");
      }
      const packageDirectoryName = configured.manifestPath.split("/")[1];
      if (manifestBinding.manifest.package_id !== packageDirectoryName) {
        fail("LOCAL_EDIT_DIRECT_BINDING_MISMATCH", "manifest package_id does not match its package directory");
      }
      assertLocalEditPublishManifest(manifestBinding.manifest, {
        package_id: packageDirectoryName,
        source_run_id: packageDirectoryName,
      });
      assertExactPlatforms(manifestBinding.manifest.requested_platforms, "manifest.requested_platforms");
      if (configured.requestedPlatforms.some(
        (platform, index) => platform !== manifestBinding.manifest.requested_platforms[index],
      )) {
        fail("LOCAL_EDIT_DIRECT_SCOPE_INVALID", "requestedPlatforms drifted from the canonical manifest");
      }

      mediaLease = await openLocalEditMediaReplayLease({
        manifest: manifestBinding.manifest,
        packageRoot: dirname(manifestBinding.absolutePath),
        trustedSourceRoots: [...configured.trustedSourceRoots],
        expectedProviderSha256: configured.expectedProviderSha256,
        provider: configured.provider,
      });
      const context = {
        manifest: manifestBinding.manifest,
        manifestPath: manifestBinding.manifestPath,
        rawSha256: manifestBinding.rawSha256,
        semanticSha256: manifestBinding.semanticSha256,
        assetClosureSha256: localEditManifestAssetClosureSha256(manifestBinding.manifest),
        mediaReplayReceiptSha256: localEditCanonicalSha256(
          mediaLease.receipt,
          "local-edit direct media replay receipt",
        ),
      };
      const eligibilityRequest = deepFreeze({
        schema_version: LOCAL_EDIT_DIRECT_ELIGIBILITY_REQUEST_SCHEMA,
        profile: LOCAL_EDIT_PROFILE,
        binding: expectedEligibilityBinding(context),
        rights_attestation_sha256: context.manifest.rights_attestation.sha256,
        human_final_review_sha256: context.manifest.human_final_review.sha256,
        integrity_asset_closure_sha256: context.assetClosureSha256,
        dedup_final_video_sha256: context.manifest.final_video.sha256,
        ready_registration_requested: false,
        upload_authority_requested: false,
        publish_authority_requested: false,
      });
      const eligibilityProof = normalizeEligibilityProof(
        await configured.verifyEligibility(eligibilityRequest),
        context,
      );
      const eligibilityProofSha256 = localEditCanonicalSha256(
        eligibilityProof,
        "local-edit direct eligibility proof",
      );
      const preflightRequest = deepFreeze({
        schema_version: LOCAL_EDIT_DIRECT_PREFLIGHT_REQUEST_SCHEMA,
        binding: expectedPreflightBinding(context, eligibilityProofSha256),
        platform_copy_sha256: {
          douyin: context.manifest.platform_copy.douyin.sha256,
          wechat_channels: context.manifest.platform_copy.wechat_channels.sha256,
        },
        covers_sha256: {
          portrait_3_4: context.manifest.covers.portrait_3_4.sha256,
          landscape_4_3: context.manifest.covers.landscape_4_3.sha256,
        },
        upload_authority_requested: false,
        submit_authority_requested: false,
        publish_authority_requested: false,
      });
      const platformPreflightProof = normalizePlatformPreflight(
        await configured.verifyPlatformPreflight(preflightRequest),
        context,
        eligibilityProofSha256,
      );
      const platformPreflightProofSha256 = localEditCanonicalSha256(
        platformPreflightProof,
        "local-edit direct platform preflight proof",
      );
      await manifestBinding.assertEndCas();
      await mediaLease.assertEndCas();
      await manifestBinding.assertEndCas();

      const targetMaterial = {
        schema_version: LOCAL_EDIT_DIRECT_TARGET_SCHEMA,
        package_id: context.manifest.package_id,
        source_run_id: context.manifest.source_run_id,
        manifest_path: context.manifestPath,
        manifest_raw_sha256: context.rawSha256,
        manifest_semantic_sha256: context.semanticSha256,
        asset_closure_sha256: context.assetClosureSha256,
        final_video_sha256: context.manifest.final_video.sha256,
        requested_platforms: [...LOCAL_EDIT_PLATFORMS],
        selection_source: "DIRECT_MANIFEST_BINDING",
      };
      const targetSha256 = localEditCanonicalSha256(targetMaterial, "local-edit direct target");
      const selectedTarget = deepFreeze({
        ...targetMaterial,
        target_id: `local-edit-direct-${targetSha256}`,
        target_sha256: targetSha256,
      });
      const leaseNonce = `direct-local-edit-${localEditCanonicalSha256({
        target_sha256: targetSha256,
        eligibility_proof_sha256: eligibilityProofSha256,
        platform_preflight_proof_sha256: platformPreflightProofSha256,
      }, "local-edit direct lease nonce")}`;
      prepared = deepFreeze({
        schema_version: LOCAL_EDIT_DIRECT_TARGET_LEASE_SCHEMA,
        status: "LEASED_DIRECT_LOCAL_EDIT",
        lease_nonce: leaseNonce,
        manifest: structuredClone(context.manifest),
        resolution: {
          schema_version: LOCAL_EDIT_DIRECT_TARGET_RESOLUTION_SCHEMA,
          status: "UNIQUE_LOCAL_EDIT",
          reason_codes: ["DIRECT_MANIFEST_BINDING"],
          index_path: null,
          selection_source: "DIRECT_MANIFEST_BINDING",
          selected_target: selectedTarget,
          eligibility_proof: eligibilityProof,
          eligibility_proof_sha256: eligibilityProofSha256,
          ready_registration_performed: false,
          adapter_calls: 0,
          database_reads: 0,
          ledger_reads: 0,
          ledger_writes: 0,
          external_writes: 0,
          upload_authorized: false,
          submit_authorized: false,
          publish_authorized: false,
        },
        platform_preflight: {
          ...platformPreflightProof,
          proof_sha256: platformPreflightProofSha256,
        },
      });
      lifecycle = "PREPARED";
      return prepared;
    } catch (error) {
      lifecycle = "FAILED";
      try {
        await closeResources(mediaLease, manifestBinding);
      } catch {
        // Preserve the direct selection failure after best-effort release.
      }
      throw error;
    }
  };

  const assertEndCas = async (expected) => {
    const observed = await assertHeld();
    if (expected !== undefined) {
      exactDataKeys(expected, CAS_KEYS, "expected direct target CAS");
      if (
        localEditCanonicalSha256(expected, "expected direct target CAS")
        !== localEditCanonicalSha256(observed, "observed direct target CAS")
      ) {
        fail("LOCAL_EDIT_DIRECT_CAS_MISMATCH", "expected direct target CAS drifted");
      }
    }
    return observed;
  };

  const close = async () => {
    if (closePromise !== undefined) return closePromise;
    if (lifecycle === "CLOSED") return undefined;
    if (lifecycle === "PREPARING") {
      fail("LOCAL_EDIT_DIRECT_LEASE_BUSY", "wait for prepare to settle before closing the direct target lease");
    }
    const shouldClose = manifestBinding !== undefined || mediaLease !== undefined;
    lifecycle = "CLOSING";
    closePromise = (shouldClose ? closeResources(mediaLease, manifestBinding) : Promise.resolve())
      .finally(() => { lifecycle = "CLOSED"; });
    return closePromise;
  };

  return Object.freeze({ prepare, assertEndCas, close });
}
