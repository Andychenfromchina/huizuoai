import {
  LOCAL_EDIT_PLATFORMS,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import { assertLocalEditMediaReplayReceipt } from "./local-edit-media-replay.js";

export const LOCAL_EDIT_RIGHTS_AUTHORITY_SCHEMA = "baishang-local-edit-rights-authority.v1";
export const LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_SCHEMA = "baishang-local-edit-human-final-review-authority.v1";
export const LOCAL_EDIT_AUTHORITY_BUNDLE_SCHEMA = "baishang-local-edit-authority-bundle.v1";

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;
const MAX_AUTHORITY_AGE_MS = 15 * 60 * 1000;
const RIGHTS_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const HUMAN_REVIEW_MAX_TTL_MS = 4 * 60 * 60 * 1000;

export class LocalEditAuthorityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditAuthorityError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditAuthorityError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  if (actual.length !== expected.length || !expected.every((key) => actual.includes(key))) {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} keys must be exact`);
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} must be a lowercase SHA-256`);
  }
}

function assertId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} must be a safe identifier`);
  }
}

function parseUtc(value, label) {
  if (typeof value !== "string" || !UTC_ISO.test(value)) {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} must be canonical UTC ISO time`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value.replace(/\.000Z$/u, "Z")) {
    // Date#toISOString always includes milliseconds; accept canonical seconds
    // by comparing against the two exact supported serializations.
    const canonicalSeconds = new Date(parsed).toISOString().replace(/\.000Z$/u, "Z");
    if (canonicalSeconds !== value) {
      fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} is not a real canonical UTC time`);
    }
  }
  return parsed;
}

function assertPlatforms(value, label) {
  if (
    !Array.isArray(value)
    || value.length !== LOCAL_EDIT_PLATFORMS.length
    || !value.every((platform, index) => platform === LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail("LOCAL_EDIT_AUTHORITY_SCOPE_INVALID", `${label} must be exactly ordered douyin,wechat_channels`);
  }
}

function assertCommonAuthority(value, {
  label,
  schema,
  manifest,
  expectedExporterSha256,
  observedKey,
  artifactKey,
  expectedArtifactSha256,
  maxTtlMs,
  nowMs,
}) {
  exactKeys(value, [
    "schema_version",
    "status",
    "authority_id",
    "package_id",
    "source_sha256",
    "final_sha256",
    "requested_platforms",
    observedKey,
    "expires_at",
    "revoked",
    "source_event_sha256",
    "exporter_sha256",
    "authority_kind",
    artifactKey,
    ...(label === "rights authority" ? ["rights"] : []),
  ], label);
  if (value.schema_version !== schema || value.status !== "PASS") {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} schema or status drifted`);
  }
  assertId(value.authority_id, `${label}.authority_id`);
  if (
    value.package_id !== manifest.package_id
    || value.source_sha256 !== manifest.source_video.sha256
    || value.final_sha256 !== manifest.final_video.sha256
  ) {
    fail("LOCAL_EDIT_AUTHORITY_BINDING_MISMATCH", `${label} media binding drifted`);
  }
  assertPlatforms(value.requested_platforms, `${label}.requested_platforms`);
  if (value.revoked !== false) fail("LOCAL_EDIT_AUTHORITY_REVOKED", `${label} is revoked`);
  assertSha256(value.source_event_sha256, `${label}.source_event_sha256`);
  assertSha256(value[artifactKey], `${label}.${artifactKey}`);
  if (value[artifactKey] !== expectedArtifactSha256) {
    fail("LOCAL_EDIT_AUTHORITY_BINDING_MISMATCH", `${label} package artifact binding drifted`);
  }
  assertSha256(value.exporter_sha256, `${label}.exporter_sha256`);
  if (value.exporter_sha256 !== expectedExporterSha256) {
    fail("LOCAL_EDIT_AUTHORITY_BINDING_MISMATCH", `${label} exporter is not pinned`);
  }
  if (value.authority_kind !== "DIRECT_HUMAN_HOST_ATTESTATION") {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", `${label} must be a direct-human Host attestation`);
  }
  const observedMs = parseUtc(value[observedKey], `${label}.${observedKey}`);
  const expiresMs = parseUtc(value.expires_at, `${label}.expires_at`);
  if (
    observedMs > nowMs
    || nowMs - observedMs > MAX_AUTHORITY_AGE_MS
    || expiresMs <= observedMs
    || expiresMs - observedMs > maxTtlMs
    || nowMs >= expiresMs
  ) {
    fail("LOCAL_EDIT_AUTHORITY_EXPIRED", `${label} is not currently valid`);
  }
  return value;
}

/**
 * Cross-bind two independent direct-human Host authorities to a replayed
 * local-edit bundle. Offline fixtures can validate this contract but cannot
 * manufacture either authority source event.
 */
export function assertLocalEditAuthorityBundle({
  manifest,
  mediaReplayReceipt,
  expectedMediaProviderSha256,
  rightsAuthority,
  humanReviewAuthority,
  expectedAuthorityExporterSha256,
  now,
}) {
  assertLocalEditPublishManifest(manifest);
  assertSha256(expectedMediaProviderSha256, "expectedMediaProviderSha256");
  assertSha256(expectedAuthorityExporterSha256, "expectedAuthorityExporterSha256");
  const nowMs = parseUtc(now, "now");
  assertLocalEditMediaReplayReceipt(mediaReplayReceipt, manifest, expectedMediaProviderSha256);
  assertCommonAuthority(rightsAuthority, {
    label: "rights authority",
    schema: LOCAL_EDIT_RIGHTS_AUTHORITY_SCHEMA,
    manifest,
    expectedExporterSha256: expectedAuthorityExporterSha256,
    observedKey: "observed_at",
    artifactKey: "attestation_artifact_sha256",
    expectedArtifactSha256: manifest.rights_attestation.sha256,
    maxTtlMs: RIGHTS_MAX_TTL_MS,
    nowMs,
  });
  exactKeys(rightsAuthority.rights, [
    "portrait",
    "voice",
    "public_distribution",
    "third_party_background",
  ], "rights authority.rights");
  if (!Object.values(rightsAuthority.rights).every((value) => value === true)) {
    fail("LOCAL_EDIT_RIGHTS_INCOMPLETE", "all four real-footage rights must be explicitly true");
  }
  assertCommonAuthority(humanReviewAuthority, {
    label: "human review authority",
    schema: LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_SCHEMA,
    manifest,
    expectedExporterSha256: expectedAuthorityExporterSha256,
    observedKey: "reviewed_at",
    artifactKey: "review_artifact_sha256",
    expectedArtifactSha256: manifest.human_final_review.sha256,
    maxTtlMs: HUMAN_REVIEW_MAX_TTL_MS,
    nowMs,
  });
  if (rightsAuthority.authority_id === humanReviewAuthority.authority_id) {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", "rights and human-review authority ids must be distinct");
  }
  if (rightsAuthority.source_event_sha256 === humanReviewAuthority.source_event_sha256) {
    fail("LOCAL_EDIT_AUTHORITY_INVALID", "rights and human-review source events must be distinct");
  }
  return {
    schema_version: LOCAL_EDIT_AUTHORITY_BUNDLE_SCHEMA,
    status: "UNVERIFIED_CONTRACT_SHAPE_ONLY_HOST_EVENT_NOT_OBSERVED",
    authority: "SOURCE_ONLY_SELF_REPORTED_AUTHORITY_CANDIDATE_NO_REGISTRATION_NO_PUBLISH",
    package_id: manifest.package_id,
    source_sha256: manifest.source_video.sha256,
    final_sha256: manifest.final_video.sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    media_replay_receipt_schema: mediaReplayReceipt.schema_version,
    media_provider_sha256: expectedMediaProviderSha256,
    rights_authority_id: rightsAuthority.authority_id,
    rights_source_event_sha256: rightsAuthority.source_event_sha256,
    rights_attestation_artifact_sha256: rightsAuthority.attestation_artifact_sha256,
    rights_observed_at: rightsAuthority.observed_at,
    rights_expires_at: rightsAuthority.expires_at,
    human_review_authority_id: humanReviewAuthority.authority_id,
    human_review_source_event_sha256: humanReviewAuthority.source_event_sha256,
    human_review_artifact_sha256: humanReviewAuthority.review_artifact_sha256,
    human_reviewed_at: humanReviewAuthority.reviewed_at,
    human_review_expires_at: humanReviewAuthority.expires_at,
    authority_exporter_sha256: expectedAuthorityExporterSha256,
    host_source_events_verified: false,
    media_provider_execution_verified: false,
    media_anchored_open_verified: false,
    media_host_worker_timeout_enforced: false,
    ready_registration_performed: false,
    publish_authorized: false,
  };
}
