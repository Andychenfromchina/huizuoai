import { isAbsolute, posix } from "node:path";

export const LOCAL_EDIT_MANIFEST_FILENAME = "publish-manifest-local-edit.json";
export const LOCAL_EDIT_MANIFEST_SCHEMA = "local-edit-publish-manifest.v1";
export const LOCAL_EDIT_PROFILE = "HUMAN_REAL_FOOTAGE_EDIT";
export const LOCAL_EDIT_AIGC_DISCLOSURE = "NOT_APPLICABLE_REAL_FOOTAGE";
export const LOCAL_EDIT_PLATFORMS = Object.freeze(["douyin", "wechat_channels"]);
// DJI source masters routinely exceed 8 GiB. Keep a finite, testable ceiling
// while admitting the current 17.2 GB source without weakening any digest,
// trusted-root, held-file, decode, or lineage checks.
export const LOCAL_EDIT_MAX_MEDIA_BYTES = 32 * 1024 * 1024 * 1024;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const TOP_LEVEL_KEYS = Object.freeze([
  "schema_version",
  "package_id",
  "source_run_id",
  "media_kind",
  "requested_platforms",
  "source_video",
  "final_video",
  "clean_video",
  "content_manifest",
  "edit_plan",
  "checksum_manifest",
  "ffprobe",
  "packaging_qc",
  "machine_qc",
  "visual_evidence",
  "human_final_review",
  "rights_attestation",
  "source_edit_lineage",
  "platform_copy",
  "covers",
  "aigc_disclosure",
]);
const ASSET_KEYS = Object.freeze(["path", "sha256"]);
const SOURCE_ASSET_KEYS = Object.freeze(["path", "sha256", "size"]);
const PLATFORM_COPY_KEYS = Object.freeze(["douyin", "wechat_channels"]);
const COVER_KEYS = Object.freeze(["portrait_3_4", "landscape_4_3"]);
const FORBIDDEN_AUTHORITY_KEYS = /(?:authorization|approval|credential|cookie|secret|token|publish_command)/iu;

export const LOCAL_EDIT_ASSET_PATHS = Object.freeze({
  final_video: "final.mp4",
  clean_video: "clean.mp4",
  content_manifest: "content-package.json",
  edit_plan: "edit-plan.json",
  checksum_manifest: "qa/sha256-manifest.txt",
  ffprobe: "qa/ffprobe-final.json",
  packaging_qc: "qa/packaging-qc.json",
  machine_qc: "qa/machine-qc.json",
  visual_evidence: "review/visual.json",
  human_final_review: "qa/human-final-review.json",
  rights_attestation: "qa/local-real-footage-rights.json",
  source_edit_lineage: "qa/source-edit-lineage.json",
});

export const LOCAL_EDIT_PLATFORM_COPY_PATHS = Object.freeze({
  douyin: "package/douyin-copy.txt",
  wechat_channels: "package/wechat-channels-copy.txt",
});

export const LOCAL_EDIT_COVER_PATHS = Object.freeze({
  portrait_3_4: "package/portrait.png",
  landscape_4_3: "package/landscape.png",
});

export class LocalEditContractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditContractError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditContractError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label, { ordered = false } = {}) {
  if (!isRecord(value)) fail("LOCAL_EDIT_CONTRACT_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  const same = ordered
    ? actual.length === expected.length && actual.every((key, index) => key === expected[index])
    : actual.length === expected.length && expected.every((key) => actual.includes(key));
  if (!same) fail("LOCAL_EDIT_CONTRACT_INVALID", `${label} keys must be exact`);
  return value;
}

function assertNoAuthorityFields(value, label = "manifest") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAuthorityFields(item, `${label}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_AUTHORITY_KEYS.test(key)) {
      fail("LOCAL_EDIT_AUTHORITY_FIELD_FORBIDDEN", `${label}.${key} must not store publish authority`);
    }
    if (key === "kuaishou" || child === "kuaishou") {
      fail("LOCAL_EDIT_SCOPE_INVALID", `${label} must not contain kuaishou`);
    }
    assertNoAuthorityFields(child, `${label}.${key}`);
  }
}

function assertId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", `${label} must be a safe identifier`);
  }
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", `${label} must be a lowercase SHA-256`);
  }
}

function assertRelativePath(value, expected, label) {
  if (typeof value !== "string" || value !== expected || posix.normalize(value) !== value) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", `${label} must equal ${expected}`);
  }
}

function assertAsset(value, expectedPath, label) {
  exactKeys(value, ASSET_KEYS, label);
  assertRelativePath(value.path, expectedPath, `${label}.path`);
  assertSha256(value.sha256, `${label}.sha256`);
}

function assertSourceAsset(value) {
  exactKeys(value, SOURCE_ASSET_KEYS, "manifest.source_video");
  if (
    typeof value.path !== "string"
    || value.path.length < 2
    || !isAbsolute(value.path)
    || value.path.includes("\0")
    || value.path.split("/").includes("..")
  ) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", "manifest.source_video.path must be an absolute non-traversing path");
  }
  assertSha256(value.sha256, "manifest.source_video.sha256");
  if (!Number.isSafeInteger(value.size) || value.size < 1 || value.size > LOCAL_EDIT_MAX_MEDIA_BYTES) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", "manifest.source_video.size must be within the fixed local-edit media limit");
  }
}

function assertExpectedBinding(actual, expected, label) {
  if (expected !== undefined && actual !== expected) {
    fail("LOCAL_EDIT_BINDING_MISMATCH", `${label} does not match the expected binding`);
  }
}

/**
 * Validate the source-only local-edit manifest without granting authority.
 *
 * Optional bindings let a SHA-pinned Host caller cross-check the manifest it
 * has already replayed.  This function never consumes an approval or publish
 * instruction and intentionally has no such input.
 */
export function assertLocalEditPublishManifest(manifest, expectedBindings = {}) {
  exactKeys(manifest, TOP_LEVEL_KEYS, "manifest");
  assertNoAuthorityFields(manifest);
  if (!isRecord(expectedBindings)) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", "expectedBindings must be an object");
  }
  const allowedBindings = new Set([
    "package_id",
    "source_run_id",
    "source_video_sha256",
    "final_video_sha256",
    "clean_video_sha256",
  ]);
  for (const key of Object.keys(expectedBindings)) {
    if (!allowedBindings.has(key)) {
      fail("LOCAL_EDIT_CONTRACT_INVALID", `expectedBindings.${key} is not supported`);
    }
  }

  if (manifest.schema_version !== LOCAL_EDIT_MANIFEST_SCHEMA) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", `manifest.schema_version must equal ${LOCAL_EDIT_MANIFEST_SCHEMA}`);
  }
  assertId(manifest.package_id, "manifest.package_id");
  assertId(manifest.source_run_id, "manifest.source_run_id");
  if (manifest.source_run_id !== manifest.package_id) {
    fail("LOCAL_EDIT_BINDING_MISMATCH", "manifest.source_run_id must equal manifest.package_id");
  }
  if (manifest.media_kind !== LOCAL_EDIT_PROFILE) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", `manifest.media_kind must equal ${LOCAL_EDIT_PROFILE}`);
  }
  if (
    !Array.isArray(manifest.requested_platforms)
    || manifest.requested_platforms.length !== LOCAL_EDIT_PLATFORMS.length
    || !manifest.requested_platforms.every((platform, index) => platform === LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail("LOCAL_EDIT_SCOPE_INVALID", "manifest.requested_platforms must be exactly ordered douyin,wechat_channels");
  }
  if (manifest.aigc_disclosure !== LOCAL_EDIT_AIGC_DISCLOSURE) {
    fail("LOCAL_EDIT_CONTRACT_INVALID", `manifest.aigc_disclosure must equal ${LOCAL_EDIT_AIGC_DISCLOSURE}`);
  }

  assertSourceAsset(manifest.source_video);
  for (const [key, expectedPath] of Object.entries(LOCAL_EDIT_ASSET_PATHS)) {
    assertAsset(manifest[key], expectedPath, `manifest.${key}`);
  }

  exactKeys(manifest.platform_copy, PLATFORM_COPY_KEYS, "manifest.platform_copy", { ordered: true });
  for (const platform of LOCAL_EDIT_PLATFORMS) {
    assertAsset(
      manifest.platform_copy[platform],
      LOCAL_EDIT_PLATFORM_COPY_PATHS[platform],
      `manifest.platform_copy.${platform}`,
    );
  }
  if (manifest.platform_copy.douyin.sha256 === manifest.platform_copy.wechat_channels.sha256) {
    fail("LOCAL_EDIT_BINDING_MISMATCH", "the two platform copy digests must be distinct");
  }

  exactKeys(manifest.covers, COVER_KEYS, "manifest.covers", { ordered: true });
  for (const key of COVER_KEYS) {
    assertAsset(manifest.covers[key], LOCAL_EDIT_COVER_PATHS[key], `manifest.covers.${key}`);
  }

  assertExpectedBinding(manifest.package_id, expectedBindings.package_id, "manifest.package_id");
  assertExpectedBinding(manifest.source_run_id, expectedBindings.source_run_id, "manifest.source_run_id");
  assertExpectedBinding(
    manifest.source_video.sha256,
    expectedBindings.source_video_sha256,
    "manifest.source_video.sha256",
  );
  assertExpectedBinding(
    manifest.final_video.sha256,
    expectedBindings.final_video_sha256,
    "manifest.final_video.sha256",
  );
  assertExpectedBinding(
    manifest.clean_video.sha256,
    expectedBindings.clean_video_sha256,
    "manifest.clean_video.sha256",
  );

  return manifest;
}

export const validateLocalEditPublishManifest = assertLocalEditPublishManifest;
