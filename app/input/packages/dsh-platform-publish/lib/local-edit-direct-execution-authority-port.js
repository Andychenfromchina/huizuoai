import { createHash, randomBytes } from "node:crypto";
import {
  constants as fsConstants,
  lstatSync,
  realpathSync,
} from "node:fs";
import {
  open,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";

import {
  LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_REQUEST_SCHEMA,
  LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_SCHEMA,
  LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_SCHEMA,
  LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_VERIFICATION_REQUEST_SCHEMA,
} from "./local-edit-direct-two-platform-executor.js";
import {
  canonicalLocalEditJson,
  localEditCanonicalSha256,
  parseDuplicateSafeJson,
} from "./local-edit-secure-json.js";

export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT_SCHEMA =
  "baishang-local-edit-direct-execution-authority-port-contract.v1";
export const LOCAL_EDIT_DIRECT_CURRENT_HUMAN_AUTHORITY_SCHEMA =
  "baishang-local-edit-direct-current-human-authority.v1";
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_ENTRY_SCHEMA =
  "baishang-local-edit-direct-execution-authority-store-entry.v1";
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_HEAD_SCHEMA =
  "baishang-local-edit-direct-execution-authority-store-head.v1";
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_FILENAME =
  "direct-execution-authority-claims.v1.jsonl";
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_HEAD_FILENAME =
  "direct-execution-authority-head.v1.json";
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_LOCK_FILENAME =
  ".direct-execution-authority-claim.lock";
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_EVENT_AGE_MS = 10 * 60_000;
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_STORE_BYTES = 8 * 1024 * 1024;
export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_ENTRIES = 10_000;

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,255}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const NOFOLLOW = fsConstants.O_NOFOLLOW;
const DIRECTORY = fsConstants.O_DIRECTORY;
const GENESIS_MATERIAL = Object.freeze({
  schema_version: "baishang-local-edit-direct-execution-authority-store-genesis.v1",
  store_filename: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_FILENAME,
  head_filename: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_HEAD_FILENAME,
});

export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_GENESIS_SHA256 =
  localEditCanonicalSha256(GENESIS_MATERIAL, "direct execution authority genesis");

const ATTEMPT_BUDGET = Object.freeze({
  douyin: Object.freeze({ upload: 1, submit: 1 }),
  wechat_channels: Object.freeze({ upload: 1, submit: 1 }),
  kuaishou: Object.freeze({ upload: 0, submit: 0 }),
});
const PLATFORMS = Object.freeze(["douyin", "wechat_channels"]);
const FACTORY_KEYS = Object.freeze([
  "storeRoot",
  "currentHumanAuthority",
  "clock",
  "abortSignal",
]);
const CURRENT_HUMAN_KEYS = Object.freeze([
  "schema_version",
  "status",
  "source_event_sha256",
  "session_id",
  "turn",
  "observed_at",
  "expires_at",
  "direct_human_verified",
  "scope",
  "upload_authorized",
  "submit_authorized",
  "publish_authorized",
  "registration_authority",
  "automatic_retry_authorized",
  "binding",
]);
const VERIFY_REQUEST_KEYS = Object.freeze([
  "schema_version",
  "package_id",
  "target_id",
  "target_sha256",
  "manifest_raw_sha256",
  "manifest_semantic_sha256",
  "asset_closure_sha256",
  "final_video_sha256",
  "eligibility_proof_sha256",
  "platform_preflight_proof_sha256",
  "platform_copy_sha256",
  "covers_sha256",
  "requested_platforms",
  "attempt_budget",
  "atomic_single_use_commit_required",
  "automatic_retry_authorized",
  "upload_authority_requested",
  "submit_authority_requested",
  "publish_authority_requested",
]);
const AUTHORITY_KEYS = Object.freeze([
  "schema_version",
  "status",
  "authority_kind",
  "scope",
  "authority_id",
  "authority_sha256",
  "source_event_sha256",
  "session_id",
  "turn",
  "observed_at",
  "expires_at",
  "package_id",
  "target_id",
  "target_sha256",
  "manifest_raw_sha256",
  "manifest_semantic_sha256",
  "asset_closure_sha256",
  "final_video_sha256",
  "eligibility_proof_sha256",
  "platform_preflight_proof_sha256",
  "platform_copy_sha256",
  "covers_sha256",
  "requested_platforms",
  "attempt_budget",
  "atomic_single_use_commit_required",
  "authority_consumed",
  "automatic_retry_authorized",
  "upload_authorized",
  "submit_authorized",
  "publish_authorized",
  "registration_authority",
]);
const COMMIT_REQUEST_KEYS = Object.freeze([
  "schema_version",
  "authority",
  "authority_sha256",
  "source_event_sha256",
  "package_id",
  "target_id",
  "target_sha256",
  "manifest_semantic_sha256",
  "eligibility_proof_sha256",
  "platform_preflight_proof_sha256",
  "requested_platforms",
  "attempt_budget",
  "atomic_single_use_claim_required",
  "automatic_retry_authorized",
]);
const ENTRY_KEYS = Object.freeze([
  "schema_version",
  "sequence",
  "previous_entry_sha256",
  "authority_sha256",
  "authority_id",
  "source_event_sha256",
  "session_id",
  "turn",
  "target_sha256",
  "manifest_semantic_sha256",
  "eligibility_proof_sha256",
  "platform_preflight_proof_sha256",
  "requested_platforms",
  "attempt_budget",
  "claimed_at",
  "authority_consumed",
  "automatic_retry_authorized",
  "entry_sha256",
]);
const HEAD_KEYS = Object.freeze([
  "schema_version",
  "sequence",
  "head_sha256",
  "store_sha256",
]);

export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT = deepFreeze({
  schema_version: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT_SCHEMA,
  package_version: "0.6.11-source-only",
  scope: "LOCAL_EDIT_DIRECT_TWO_PLATFORM_PUBLISH_EXECUTION",
  requested_platforms: [...PLATFORMS],
  attempt_budget: ATTEMPT_BUDGET,
  current_direct_human_proof_required: true,
  exact_request_binding_required: true,
  atomic_single_use_commit_required: true,
  append_only_hash_chain: true,
  store_root_mode: "0700",
  store_file_mode: "0600",
  nofollow_required: true,
  hardlink_rejected: true,
  preexisting_canonical_store_root_required: true,
  expected_head_cas_required: true,
  fsync_before_success: true,
  readback_before_success: true,
  automatic_retry: false,
  source_only: true,
  host_origin_verified: false,
  runtime_registered: false,
  production_adopted: false,
  durable_receipt_verified: false,
  final_publication_verified: false,
  database_reads: 0,
  database_writes: 0,
  ledger_reads: 0,
  ledger_writes: 0,
  network_calls: 0,
  browser_or_cdp_calls: 0,
  platform_calls: 0,
  uploads: 0,
  submits: 0,
  external_writes: 0,
});

export const LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT_SHA256 =
  localEditCanonicalSha256(
    LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT,
    "direct execution authority port contract",
  );

export class LocalEditDirectExecutionAuthorityPortError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditDirectExecutionAuthorityPortError";
    this.code = code;
    // The port contract forbids automatic retry for every failure class. In
    // particular, a cross-process lock or stale-head loser must not be retried
    // by the direct executor without a fresh current-human authority event.
    this.retrySafe = false;
  }
}

function fail(code, message) {
  throw new LocalEditDirectExecutionAuthorityPortError(code, message);
}

function normalizeOutwardError(error) {
  if (error instanceof LocalEditDirectExecutionAuthorityPortError) return error;
  const wrapped = new LocalEditDirectExecutionAuthorityPortError(
    "LOCAL_EDIT_DIRECT_AUTHORITY_SYSTEM_ERROR",
    `authority port dependency failed closed: ${error?.message ?? "unknown"}`,
  );
  wrapped.cause = error;
  if (typeof error?.code === "string") wrapped.systemCode = error.code;
  return wrapped;
}

function existingCleanupCauses(error) {
  if (error === null || (typeof error !== "object" && typeof error !== "function")) return [];
  if (Array.isArray(error.cleanupCauses)) return [...error.cleanupCauses];
  return error.cleanupCause === undefined ? [] : [error.cleanupCause];
}

function attachCleanupCauses(error, causes, { append = true } = {}) {
  if (error === null || (typeof error !== "object" && typeof error !== "function")) return error;
  const ordered = append ? existingCleanupCauses(error) : [];
  for (const cause of causes) {
    if (cause !== undefined && !ordered.includes(cause)) ordered.push(cause);
  }
  if (ordered.length === 0) return error;
  const cleanupCauses = Object.freeze([...ordered]);
  const cleanupCauseCodes = Object.freeze(cleanupCauses.map((cause) => (
    typeof cause?.code === "string" ? cause.code : "UNKNOWN"
  )));
  try {
    Object.defineProperties(error, {
      cleanupCause: {
        value: cleanupCauses[0],
        configurable: true,
        enumerable: false,
      },
      cleanupCauses: {
        value: cleanupCauses,
        configurable: true,
        enumerable: false,
      },
      cleanupCauseCodes: {
        value: cleanupCauseCodes,
        configurable: true,
        enumerable: true,
      },
    });
  } catch {
    // Never replace the primary failure when a dependency supplies an immutable error.
  }
  return error;
}

function pushCleanupFailure(target, error) {
  if (error === undefined) return;
  target.push(error);
  for (const nested of existingCleanupCauses(error)) {
    if (!target.includes(nested)) target.push(nested);
  }
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label, { ordered = false } = {}) {
  if (!isRecord(value)) fail("LOCAL_EDIT_DIRECT_AUTHORITY_INPUT_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  const valid = ordered
    ? actual.length === expected.length && actual.every((key, index) => key === expected[index])
    : actual.length === expected.length && expected.every((key) => actual.includes(key));
  if (!valid) fail("LOCAL_EDIT_DIRECT_AUTHORITY_INPUT_INVALID", `${label} keys must be exact`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of expected) {
    if (descriptors[key] === undefined || !("value" in descriptors[key])) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_INPUT_INVALID", `${label}.${key} must be a data property`);
    }
  }
  return value;
}

function clone(value, label) {
  try {
    return structuredClone(value);
  } catch {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_INPUT_INVALID", `${label} must be structured-cloneable data`);
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_BINDING_INVALID", `${label} must be a lowercase SHA-256`);
  }
  return value;
}

function assertSafeId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value) || CONTROL.test(value)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_BINDING_INVALID", `${label} must be one safe identifier`);
  }
  return value;
}

function assertIso(value, label) {
  if (typeof value !== "string") {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_TIME_INVALID", `${label} must be an ISO instant`);
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_TIME_INVALID", `${label} must use canonical ISO spelling`);
  }
  return milliseconds;
}

function assertPlatforms(value, label) {
  if (
    !Array.isArray(value)
    || value.length !== PLATFORMS.length
    || value.some((platform, index) => platform !== PLATFORMS[index])
  ) {
    fail(
      "LOCAL_EDIT_DIRECT_AUTHORITY_SCOPE_INVALID",
      `${label} must be exactly ordered douyin,wechat_channels`,
    );
  }
}

function assertAttemptBudget(value, label) {
  // Persisted entries are canonical JSON, so object keys are lexically sorted
  // on readback. Platform *array* order is security-significant; map key order
  // is not, and the full canonical value below still has to match exactly.
  exactKeys(value, ["douyin", "wechat_channels", "kuaishou"], label);
  for (const platform of ["douyin", "wechat_channels", "kuaishou"]) {
    exactKeys(value[platform], ["upload", "submit"], `${label}.${platform}`);
  }
  if (localEditCanonicalSha256(value) !== localEditCanonicalSha256(ATTEMPT_BUDGET)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_SCOPE_INVALID", `${label} drifted from the exact attempt budget`);
  }
}

function canonicalAbsolutePath(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || normalize(value) !== value) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PATH_INVALID", `${label} must be one normalized absolute path`);
  }
  if (value === "/" || dirname(value) === value) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PATH_INVALID", `${label} cannot be a filesystem root`);
  }
  return value;
}

function currentUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function identity(stat) {
  return Object.freeze({ dev: stat.dev, ino: stat.ino });
}

function sameIdentity(left, right) {
  return left?.dev === right?.dev && left?.ino === right?.ino;
}

function assertRootStat(stat, label) {
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700 || stat.nlink < 1) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_INVALID", `${label} must be a 0700 directory`);
  }
  const uid = currentUid();
  if (uid !== null && stat.uid !== uid) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_INVALID", `${label} must be owned by the current uid`);
  }
}

function assertPrivateFile(stat, label, { maxBytes = LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_STORE_BYTES } = {}) {
  if (
    !stat.isFile()
    || stat.nlink !== 1
    || (stat.mode & 0o777) !== 0o600
    || stat.size < 1
    || stat.size > maxBytes
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_INVALID", `${label} must be one bounded 0600 nlink=1 file`);
  }
  const uid = currentUid();
  if (uid !== null && stat.uid !== uid) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_INVALID", `${label} must be owned by the current uid`);
  }
}

function lstatOptional(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILESYSTEM_ERROR", `${path} lstat failed: ${error.message}`);
  }
}

function validateCurrentHumanAuthority(value) {
  exactKeys(value, CURRENT_HUMAN_KEYS, "currentHumanAuthority");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_CURRENT_HUMAN_AUTHORITY_SCHEMA
    || value.status !== "CURRENT_DIRECT_HUMAN_VERIFIED"
    || value.direct_human_verified !== true
    || value.scope !== "LOCAL_EDIT_DIRECT_TWO_PLATFORM_PUBLISH_EXECUTION"
    || value.upload_authorized !== true
    || value.submit_authorized !== true
    || value.publish_authorized !== true
    || value.registration_authority !== false
    || value.automatic_retry_authorized !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_HUMAN_PROOF_INVALID", "current direct-human proof identity drifted");
  }
  assertSha256(value.source_event_sha256, "currentHumanAuthority.source_event_sha256");
  assertSafeId(value.session_id, "currentHumanAuthority.session_id");
  if (!Number.isSafeInteger(value.turn) || value.turn < 1) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_HUMAN_PROOF_INVALID", "currentHumanAuthority.turn is invalid");
  }
  assertIso(value.observed_at, "currentHumanAuthority.observed_at");
  assertIso(value.expires_at, "currentHumanAuthority.expires_at");
  validateVerifyRequest(value.binding);
  return deepFreeze(clone(value, "currentHumanAuthority"));
}

function validateVerifyRequest(value) {
  exactKeys(value, VERIFY_REQUEST_KEYS, "authority verification request");
  if (value.schema_version !== LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_VERIFICATION_REQUEST_SCHEMA) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_REQUEST_INVALID", "authority verification request schema drifted");
  }
  for (const label of [
    "target_sha256",
    "manifest_raw_sha256",
    "manifest_semantic_sha256",
    "asset_closure_sha256",
    "final_video_sha256",
    "eligibility_proof_sha256",
    "platform_preflight_proof_sha256",
  ]) assertSha256(value[label], `authority verification request.${label}`);
  assertSafeId(value.package_id, "authority verification request.package_id");
  assertSafeId(value.target_id, "authority verification request.target_id");
  exactKeys(value.platform_copy_sha256, ["douyin", "wechat_channels"], "authority verification request.platform_copy_sha256", { ordered: true });
  exactKeys(value.covers_sha256, ["portrait_3_4", "landscape_4_3"], "authority verification request.covers_sha256", { ordered: true });
  for (const [key, digest] of Object.entries(value.platform_copy_sha256)) {
    assertSha256(digest, `authority verification request.platform_copy_sha256.${key}`);
  }
  for (const [key, digest] of Object.entries(value.covers_sha256)) {
    assertSha256(digest, `authority verification request.covers_sha256.${key}`);
  }
  assertPlatforms(value.requested_platforms, "authority verification request.requested_platforms");
  assertAttemptBudget(value.attempt_budget, "authority verification request.attempt_budget");
  if (
    value.atomic_single_use_commit_required !== true
    || value.automatic_retry_authorized !== false
    || value.upload_authority_requested !== true
    || value.submit_authority_requested !== true
    || value.publish_authority_requested !== true
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_REQUEST_INVALID", "authority verification request controls drifted");
  }
  return deepFreeze(clone(value, "authority verification request"));
}

function makeAuthority(human, request) {
  const authorityIdDigest = localEditCanonicalSha256({
    schema_version: LOCAL_EDIT_DIRECT_CURRENT_HUMAN_AUTHORITY_SCHEMA,
    source_event_sha256: human.source_event_sha256,
    session_id: human.session_id,
    turn: human.turn,
    target_sha256: request.target_sha256,
    manifest_semantic_sha256: request.manifest_semantic_sha256,
    requested_platforms: request.requested_platforms,
  });
  const material = {
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_SCHEMA,
    status: "CURRENT_DIRECT_HUMAN_VERIFIED_UNCOMMITTED",
    authority_kind: "PUBLISH_EXECUTION",
    scope: "LOCAL_EDIT_DIRECT_TWO_PLATFORM_PUBLISH_EXECUTION",
    authority_id: `local-edit-direct-execution:${authorityIdDigest}`,
    source_event_sha256: human.source_event_sha256,
    session_id: human.session_id,
    turn: human.turn,
    observed_at: human.observed_at,
    expires_at: human.expires_at,
    package_id: request.package_id,
    target_id: request.target_id,
    target_sha256: request.target_sha256,
    manifest_raw_sha256: request.manifest_raw_sha256,
    manifest_semantic_sha256: request.manifest_semantic_sha256,
    asset_closure_sha256: request.asset_closure_sha256,
    final_video_sha256: request.final_video_sha256,
    eligibility_proof_sha256: request.eligibility_proof_sha256,
    platform_preflight_proof_sha256: request.platform_preflight_proof_sha256,
    platform_copy_sha256: clone(request.platform_copy_sha256, "platform copy binding"),
    covers_sha256: clone(request.covers_sha256, "cover binding"),
    requested_platforms: [...PLATFORMS],
    attempt_budget: clone(ATTEMPT_BUDGET, "attempt budget"),
    atomic_single_use_commit_required: true,
    authority_consumed: false,
    automatic_retry_authorized: false,
    upload_authorized: true,
    submit_authorized: true,
    publish_authorized: true,
    registration_authority: false,
  };
  const authoritySha256 = localEditCanonicalSha256(material, "direct execution authority material");
  return deepFreeze({
    ...material,
    authority_sha256: authoritySha256,
  });
}

function validateAuthority(value, expected) {
  exactKeys(value, AUTHORITY_KEYS, "execution authority");
  assertPlatforms(value.requested_platforms, "execution authority.requested_platforms");
  assertAttemptBudget(value.attempt_budget, "execution authority.attempt_budget");
  if (localEditCanonicalSha256(value) !== localEditCanonicalSha256(expected)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_BINDING_MISMATCH", "execution authority differs from the verified candidate");
  }
}

function validateCommitRequest(value, expectedAuthority) {
  exactKeys(value, COMMIT_REQUEST_KEYS, "authority commit request");
  if (value.schema_version !== LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_REQUEST_SCHEMA) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_COMMIT_REQUEST_INVALID", "authority commit request schema drifted");
  }
  validateAuthority(value.authority, expectedAuthority);
  assertPlatforms(value.requested_platforms, "authority commit request.requested_platforms");
  assertAttemptBudget(value.attempt_budget, "authority commit request.attempt_budget");
  if (
    value.authority_sha256 !== expectedAuthority.authority_sha256
    || value.source_event_sha256 !== expectedAuthority.source_event_sha256
    || value.package_id !== expectedAuthority.package_id
    || value.target_id !== expectedAuthority.target_id
    || value.target_sha256 !== expectedAuthority.target_sha256
    || value.manifest_semantic_sha256 !== expectedAuthority.manifest_semantic_sha256
    || value.eligibility_proof_sha256 !== expectedAuthority.eligibility_proof_sha256
    || value.platform_preflight_proof_sha256 !== expectedAuthority.platform_preflight_proof_sha256
    || value.atomic_single_use_claim_required !== true
    || value.automatic_retry_authorized !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_COMMIT_REQUEST_INVALID", "authority commit request binding drifted");
  }
  return deepFreeze(clone(value, "authority commit request"));
}

function authorityIsCurrent(human, now) {
  const observed = assertIso(human.observed_at, "currentHumanAuthority.observed_at");
  const expires = assertIso(human.expires_at, "currentHumanAuthority.expires_at");
  if (
    observed > now
    || expires <= now
    || observed >= expires
    || now - observed > LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_EVENT_AGE_MS
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_EXPIRED", "current direct-human authority is stale, future-dated, or expired");
  }
}

function entryMaterial(entry) {
  const material = { ...entry };
  delete material.entry_sha256;
  return material;
}

function validateEntry(entry, sequence, previousHead, previousClaimedAt) {
  exactKeys(entry, ENTRY_KEYS, `authority store entry ${sequence}`);
  if (
    entry.schema_version !== LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_ENTRY_SCHEMA
    || entry.sequence !== sequence
    || entry.previous_entry_sha256 !== previousHead
    || entry.authority_consumed !== true
    || entry.automatic_retry_authorized !== false
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", `authority store entry ${sequence} binding drifted`);
  }
  for (const key of [
    "previous_entry_sha256",
    "authority_sha256",
    "source_event_sha256",
    "target_sha256",
    "manifest_semantic_sha256",
    "eligibility_proof_sha256",
    "platform_preflight_proof_sha256",
    "entry_sha256",
  ]) assertSha256(entry[key], `authority store entry ${sequence}.${key}`);
  assertSafeId(entry.authority_id, `authority store entry ${sequence}.authority_id`);
  assertSafeId(entry.session_id, `authority store entry ${sequence}.session_id`);
  if (!Number.isSafeInteger(entry.turn) || entry.turn < 1) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", `authority store entry ${sequence}.turn is invalid`);
  }
  assertPlatforms(entry.requested_platforms, `authority store entry ${sequence}.requested_platforms`);
  assertAttemptBudget(entry.attempt_budget, `authority store entry ${sequence}.attempt_budget`);
  const claimedAt = assertIso(entry.claimed_at, `authority store entry ${sequence}.claimed_at`);
  if (claimedAt < previousClaimedAt) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority store claimed_at moved backwards");
  }
  if (entry.entry_sha256 !== localEditCanonicalSha256(entryMaterial(entry))) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", `authority store entry ${sequence} hash drifted`);
  }
  return claimedAt;
}

function parseStore(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_STORE_BYTES) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority store bytes are empty or out of bounds");
  }
  const text = bytes.toString("utf8");
  if (!text.endsWith("\n")) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority store must end with one newline");
  }
  const lines = text.slice(0, -1).split("\n");
  if (lines.length > LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_ENTRIES || lines.some((line) => line.length < 2 || line.length > 64 * 1024)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority store line count or size is invalid");
  }
  const entries = [];
  let head = LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_GENESIS_SHA256;
  let previousClaimedAt = 0;
  for (let index = 0; index < lines.length; index += 1) {
    let entry;
    try {
      entry = parseDuplicateSafeJson(lines[index]);
    } catch (error) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", `authority store JSON is invalid: ${error.message}`);
    }
    if (canonicalLocalEditJson(entry) !== lines[index]) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", `authority store entry ${index + 1} is not canonical JSON`);
    }
    previousClaimedAt = validateEntry(entry, index + 1, head, previousClaimedAt);
    head = entry.entry_sha256;
    entries.push(deepFreeze(clone(entry, "authority store entry")));
  }
  return Object.freeze({
    entries: Object.freeze(entries),
    count: entries.length,
    headSha256: head,
    lastClaimedAtMs: previousClaimedAt,
    storeSha256: sha256(bytes),
    storeSizeBytes: bytes.length,
  });
}

function validateHead(bytes, index) {
  let value;
  try {
    value = parseDuplicateSafeJson(bytes.toString("utf8").replace(/\n$/u, ""));
  } catch (error) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", `authority head JSON is invalid: ${error.message}`);
  }
  const expectedBytes = `${canonicalLocalEditJson(value)}\n`;
  if (bytes.toString("utf8") !== expectedBytes) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority head is not canonical JSON");
  }
  exactKeys(value, HEAD_KEYS, "authority store head");
  if (
    value.schema_version !== LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_HEAD_SCHEMA
    || value.sequence !== index.count
    || value.head_sha256 !== index.headSha256
    || value.store_sha256 !== index.storeSha256
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority head does not bind the JSONL store");
  }
  return deepFreeze(clone(value, "authority store head"));
}

async function readHeldFile(path, label, maxBytes) {
  const pathnameBefore = lstatOptional(path);
  if (pathnameBefore === null) return null;
  assertPrivateFile(pathnameBefore, label, { maxBytes });
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | NOFOLLOW);
    const heldBefore = await handle.stat();
    assertPrivateFile(heldBefore, `held ${label}`, { maxBytes });
    if (!sameIdentity(identity(pathnameBefore), identity(heldBefore))) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_DRIFT", `${label} changed while opening`);
    }
    const bytes = await handle.readFile();
    const heldAfter = await handle.stat();
    const pathnameAfter = lstatOptional(path);
    if (
      pathnameAfter === null
      || !sameIdentity(identity(heldBefore), identity(heldAfter))
      || !sameIdentity(identity(heldBefore), identity(pathnameAfter))
      || bytes.length !== heldBefore.size
    ) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_DRIFT", `${label} changed while reading`);
    }
    return Object.freeze({ bytes, identity: identity(heldBefore) });
  } finally {
    await handle?.close().catch(() => {});
  }
}

function assertNoForeignLock(lockPath, heldLockIdentity = null) {
  const lock = lstatOptional(lockPath);
  if (heldLockIdentity === null) {
    if (lock !== null) fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_LOCKED", "authority store has an active or stale lock");
    return;
  }
  if (lock === null || !sameIdentity(identity(lock), heldLockIdentity)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_LOCK_DRIFT", "held authority lock path drifted");
  }
  assertPrivateFile(lock, "authority lock", { maxBytes: 16 * 1024 });
}

async function openExistingRoot(storeRoot, expectedIdentity = null) {
  const pathname = lstatOptional(storeRoot);
  if (pathname === null) return null;
  assertRootStat(pathname, "authority store root");
  let canonical;
  try {
    canonical = realpathSync(storeRoot);
  } catch (error) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_INVALID", `authority store root realpath failed: ${error.message}`);
  }
  if (canonical !== storeRoot || (expectedIdentity !== null && !sameIdentity(identity(pathname), expectedIdentity))) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_REPLACED", "authority store root identity or canonical path drifted");
  }
  let handle;
  try {
    handle = await open(storeRoot, fsConstants.O_RDONLY | DIRECTORY | NOFOLLOW);
    const held = await handle.stat();
    assertRootStat(held, "held authority store root");
    if (!sameIdentity(identity(pathname), identity(held))) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_REPLACED", "authority store root changed while opening");
    }
    return Object.freeze({ handle, identity: identity(held) });
  } catch (error) {
    await handle?.close().catch(() => {});
    throw error;
  }
}

async function assertRootCurrent(storeRoot, rootLease) {
  const pathname = lstatOptional(storeRoot);
  if (pathname === null) fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_REPLACED", "authority store root disappeared");
  assertRootStat(pathname, "authority store root");
  const held = await rootLease.handle.stat();
  assertRootStat(held, "held authority store root");
  let canonical;
  try {
    canonical = realpathSync(storeRoot);
  } catch (error) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_REPLACED", `authority store root realpath failed: ${error.message}`);
  }
  if (
    canonical !== storeRoot
    || !sameIdentity(rootLease.identity, identity(pathname))
    || !sameIdentity(rootLease.identity, identity(held))
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_REPLACED", "authority store root changed during operation");
  }
}

function inspectCanonicalParent(storeRoot) {
  const parent = dirname(storeRoot);
  const stat = lstatOptional(parent);
  if (stat === null || !stat.isDirectory()) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PARENT_INVALID", "authority store parent must already exist");
  }
  let canonical;
  try {
    canonical = realpathSync(parent);
  } catch (error) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PARENT_INVALID", `authority store parent realpath failed: ${error.message}`);
  }
  if (canonical !== parent) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PARENT_INVALID", "authority store parent must be canonical and not a symlink");
  }
  return Object.freeze({ path: parent, identity: identity(stat) });
}

function assertParentCurrent(parentLease) {
  const stat = lstatOptional(parentLease.path);
  if (stat === null || !stat.isDirectory() || !sameIdentity(identity(stat), parentLease.identity)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PARENT_REPLACED", "authority store parent changed after verification");
  }
  let canonical;
  try {
    canonical = realpathSync(parentLease.path);
  } catch (error) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PARENT_REPLACED", `authority store parent realpath failed: ${error.message}`);
  }
  if (canonical !== parentLease.path) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_PARENT_REPLACED", "authority store parent canonical path drifted");
  }
}

async function readSnapshot(storeRoot, rootLease, heldLockIdentity = null) {
  await assertRootCurrent(storeRoot, rootLease);
  const storePath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_FILENAME);
  const headPath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_HEAD_FILENAME);
  const lockPath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_LOCK_FILENAME);
  assertNoForeignLock(lockPath, heldLockIdentity);
  const store = await readHeldFile(
    storePath,
    "authority JSONL store",
    LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_STORE_BYTES,
  );
  const head = await readHeldFile(headPath, "authority head", 64 * 1024);
  await assertRootCurrent(storeRoot, rootLease);
  assertNoForeignLock(lockPath, heldLockIdentity);
  if (store === null && head === null) {
    return Object.freeze({
      entries: Object.freeze([]),
      count: 0,
      headSha256: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_GENESIS_SHA256,
      lastClaimedAtMs: 0,
      storeSha256: null,
      storeSizeBytes: 0,
    });
  }
  if (store === null || head === null) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority JSONL and head must exist together");
  }
  const index = parseStore(store.bytes);
  validateHead(head.bytes, index);
  return index;
}

function assertUnconsumed(index, authority) {
  if (index.entries.some((entry) => (
    entry.authority_sha256 === authority.authority_sha256
    || entry.authority_id === authority.authority_id
    || entry.source_event_sha256 === authority.source_event_sha256
    || (entry.session_id === authority.session_id && entry.turn === authority.turn)
  ))) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_ALREADY_CONSUMED", "current direct-human execution authority was already consumed");
  }
}

async function acquireLock(storeRoot, rootLease, authority) {
  await assertRootCurrent(storeRoot, rootLease);
  const lockPath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_LOCK_FILENAME);
  assertNoForeignLock(lockPath);
  let handle;
  let created = false;
  try {
    handle = await open(
      lockPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW,
      0o600,
    );
    created = true;
    const body = `${canonicalLocalEditJson({
      schema_version: "baishang-local-edit-direct-execution-authority-lock.v1",
      authority_sha256: authority.authority_sha256,
      process_id: process.pid,
    })}\n`;
    await handle.writeFile(body, "utf8");
    await handle.sync();
    const held = await handle.stat();
    assertPrivateFile(held, "held authority lock", { maxBytes: 16 * 1024 });
    await rootLease.handle.sync();
    await assertRootCurrent(storeRoot, rootLease);
    assertNoForeignLock(lockPath, identity(held));
    return Object.freeze({ handle, path: lockPath, identity: identity(held) });
  } catch (error) {
    const cleanupErrors = [];
    if (created) {
      try {
        const held = await handle.stat();
        const pathname = lstatOptional(lockPath);
        if (pathname === null || !sameIdentity(identity(held), identity(pathname))) {
          fail(
            "LOCAL_EDIT_DIRECT_AUTHORITY_LOCK_DRIFT",
            "partially acquired lock path changed before rollback",
          );
        }
        await unlink(lockPath);
        await rootLease.handle.sync();
        await assertRootCurrent(storeRoot, rootLease);
      } catch (rollbackError) {
        pushCleanupFailure(cleanupErrors, rollbackError);
      }
    }
    try {
      await handle?.close();
    } catch (closeError) {
      pushCleanupFailure(cleanupErrors, closeError);
    }
    if (cleanupErrors.length > 0) {
      const terminal = new LocalEditDirectExecutionAuthorityPortError(
        "LOCAL_EDIT_DIRECT_AUTHORITY_LOCK_ACQUISITION_UNCERTAIN",
        `authority lock acquisition could not be safely rolled back: ${cleanupErrors[0].message}`,
      );
      terminal.cause = error;
      attachCleanupCauses(terminal, cleanupErrors);
      terminal.retrySafe = false;
      terminal.durableReceipt = deepFreeze({
        schema_version: "baishang-local-edit-direct-execution-authority-terminal-receipt.v1",
        status: "LOCK_ACQUISITION_UNCERTAIN",
        authority_sha256: authority.authority_sha256,
        source_event_sha256: authority.source_event_sha256,
        target_sha256: authority.target_sha256,
        manifest_semantic_sha256: authority.manifest_semantic_sha256,
        entry_sha256: null,
        append_fsync_verified: false,
        head_fsync_verified: false,
        final_readback_verified: false,
        authority_consumed: null,
        retry_safe: false,
        automatic_retry_authorized: false,
        source_only: true,
        runtime_registered: false,
        production_adopted: false,
      });
      throw terminal;
    }
    if (error?.code === "EEXIST") {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_LOCKED", "authority claim lock already exists");
    }
    throw error;
  }
}

async function releaseLock(storeRoot, rootLease, lockLease) {
  let primaryError;
  try {
    await assertRootCurrent(storeRoot, rootLease);
    assertNoForeignLock(lockLease.path, lockLease.identity);
    await unlink(lockLease.path);
    await rootLease.handle.sync();
    await assertRootCurrent(storeRoot, rootLease);
  } catch (error) {
    primaryError = error;
  }
  try {
    await lockLease.handle.close();
  } catch (error) {
    if (primaryError === undefined) primaryError = error;
    else attachCleanupCauses(primaryError, [error]);
  }
  if (primaryError !== undefined) throw primaryError;
}

async function appendEntry(storeRoot, rootLease, entry) {
  const storePath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_FILENAME);
  const existing = lstatOptional(storePath);
  if (existing !== null) assertPrivateFile(existing, "authority JSONL store");
  let handle;
  let primaryError;
  try {
    const flags = existing === null
      ? fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW
      : fsConstants.O_WRONLY | fsConstants.O_APPEND | NOFOLLOW;
    handle = await open(storePath, flags, 0o600);
    const heldBefore = await handle.stat();
    if (existing !== null && !sameIdentity(identity(existing), identity(heldBefore))) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_DRIFT", "authority JSONL changed while opening for append");
    }
    const line = `${canonicalLocalEditJson(entry)}\n`;
    await handle.writeFile(line, "utf8");
    await handle.sync();
    const heldAfter = await handle.stat();
    assertPrivateFile(heldAfter, "held authority JSONL store");
    const pathnameAfter = lstatOptional(storePath);
    if (pathnameAfter === null || !sameIdentity(identity(heldAfter), identity(pathnameAfter))) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_DRIFT", "authority JSONL path drifted after append");
    }
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await handle?.close();
    } catch (closeError) {
      if (primaryError === undefined) throw closeError;
      attachCleanupCauses(primaryError, [closeError]);
    }
  }
}

async function replaceHead(storeRoot, rootLease, head) {
  const headPath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_HEAD_FILENAME);
  const existing = lstatOptional(headPath);
  if (existing !== null) assertPrivateFile(existing, "authority head", { maxBytes: 64 * 1024 });
  const temporaryPath = join(
    storeRoot,
    `.direct-execution-authority-head.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  let handle;
  let temporaryCreated = false;
  let renamed = false;
  let primaryError;
  try {
    handle = await open(
      temporaryPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NOFOLLOW,
      0o600,
    );
    temporaryCreated = true;
    await handle.writeFile(`${canonicalLocalEditJson(head)}\n`, "utf8");
    await handle.sync();
    assertPrivateFile(await handle.stat(), "temporary authority head", { maxBytes: 64 * 1024 });
    await handle.close();
    handle = undefined;
    await assertRootCurrent(storeRoot, rootLease);
    if (existing !== null) {
      const current = lstatOptional(headPath);
      if (current === null || !sameIdentity(identity(existing), identity(current))) {
        fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_DRIFT", "authority head changed before replacement");
      }
    } else if (lstatOptional(headPath) !== null) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_FILE_DRIFT", "authority head appeared before first replacement");
    }
    await rename(temporaryPath, headPath);
    renamed = true;
    await rootLease.handle.sync();
    await assertRootCurrent(storeRoot, rootLease);
    assertPrivateFile(lstatSync(headPath), "authority head", { maxBytes: 64 * 1024 });
  } catch (error) {
    primaryError = error;
  }
  const cleanupErrors = [];
  if (handle !== undefined) {
    try {
      await handle.close();
    } catch (error) {
      pushCleanupFailure(cleanupErrors, error);
    }
  }
  if (temporaryCreated && !renamed) {
    try {
      await unlink(temporaryPath);
    } catch (error) {
      pushCleanupFailure(cleanupErrors, error);
    }
  }
  if (primaryError !== undefined) {
    attachCleanupCauses(primaryError, cleanupErrors);
    throw primaryError;
  }
  if (cleanupErrors.length > 0) {
    const [cleanupPrimary, ...additionalCleanupErrors] = cleanupErrors;
    attachCleanupCauses(cleanupPrimary, additionalCleanupErrors);
    throw cleanupPrimary;
  }
}

function makeEntry(index, authority, claimedAt) {
  const material = {
    schema_version: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_ENTRY_SCHEMA,
    sequence: index.count + 1,
    previous_entry_sha256: index.headSha256,
    authority_sha256: authority.authority_sha256,
    authority_id: authority.authority_id,
    source_event_sha256: authority.source_event_sha256,
    session_id: authority.session_id,
    turn: authority.turn,
    target_sha256: authority.target_sha256,
    manifest_semantic_sha256: authority.manifest_semantic_sha256,
    eligibility_proof_sha256: authority.eligibility_proof_sha256,
    platform_preflight_proof_sha256: authority.platform_preflight_proof_sha256,
    requested_platforms: [...PLATFORMS],
    attempt_budget: clone(ATTEMPT_BUDGET, "attempt budget"),
    claimed_at: claimedAt,
    authority_consumed: true,
    automatic_retry_authorized: false,
  };
  return deepFreeze({
    ...material,
    entry_sha256: localEditCanonicalSha256(material, "direct execution authority store entry"),
  });
}

function makeCommitProof(authority, entry) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_DIRECT_TWO_PLATFORM_AUTHORITY_COMMIT_SCHEMA,
    status: "ATOMIC_SINGLE_USE_CLAIM_COMMITTED",
    authority_sha256: authority.authority_sha256,
    source_event_sha256: authority.source_event_sha256,
    authority_store_head_sha256: entry.entry_sha256,
    claimed_at: entry.claimed_at,
    atomic_single_use_claim: true,
    unconsumed_before_claim: true,
    authority_consumed: true,
    automatic_retry_authorized: false,
    target_sha256: authority.target_sha256,
    manifest_semantic_sha256: authority.manifest_semantic_sha256,
    eligibility_proof_sha256: authority.eligibility_proof_sha256,
    platform_preflight_proof_sha256: authority.platform_preflight_proof_sha256,
    requested_platforms: [...PLATFORMS],
    attempt_budget: clone(ATTEMPT_BUDGET, "attempt budget"),
    upload_authorized: true,
    submit_authorized: true,
    publish_authorized: true,
  });
}

function postMutationTerminalError(error, authority, entry, stages) {
  const terminal = new LocalEditDirectExecutionAuthorityPortError(
    "LOCAL_EDIT_DIRECT_AUTHORITY_POST_MUTATION_UNCERTAIN",
    `authority claim crossed its mutation fence and is not retry-safe: ${error?.message ?? "unknown"}`,
  );
  terminal.cause = error;
  attachCleanupCauses(terminal, existingCleanupCauses(error));
  if (error?.priorError !== undefined) terminal.priorError = error.priorError;
  terminal.retrySafe = false;
  terminal.durableReceipt = deepFreeze({
    schema_version: "baishang-local-edit-direct-execution-authority-terminal-receipt.v1",
    status: stages.finalReadbackVerified
      ? "DURABLE_CLAIM_COMMITTED_LATE_FAILURE"
      : "CLAIM_MUTATION_UNCERTAIN",
    authority_sha256: authority.authority_sha256,
    source_event_sha256: authority.source_event_sha256,
    target_sha256: authority.target_sha256,
    manifest_semantic_sha256: authority.manifest_semantic_sha256,
    entry_sha256: entry?.entry_sha256 ?? null,
    append_fsync_verified: stages.appendFsyncVerified,
    head_fsync_verified: stages.headFsyncVerified,
    final_readback_verified: stages.finalReadbackVerified,
    authority_consumed: stages.finalReadbackVerified ? true : null,
    retry_safe: false,
    automatic_retry_authorized: false,
    source_only: true,
    runtime_registered: false,
    production_adopted: false,
  });
  return terminal;
}

/**
 * Source-only durable single-use authority port for the unregistered direct
 * executor. The current-human proof is Host-injected construction data, never
 * a method argument. This module deliberately has no Host, adapter, database,
 * ledger, browser, network, upload or submit integration.
 */
export function createLocalEditDirectExecutionAuthorityPort(options) {
  if (!isRecord(options)) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FACTORY_INVALID", "authority port options must be an object");
  }
  const suppliedKeys = Object.keys(options);
  if (suppliedKeys.some((key) => !FACTORY_KEYS.includes(key))) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FACTORY_INVALID", "authority port option keys drifted");
  }
  for (const key of ["storeRoot", "currentHumanAuthority"]) {
    if (!Object.prototype.hasOwnProperty.call(options, key)) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_FACTORY_INVALID", `authority port option ${key} is required`);
    }
  }
  const storeRoot = canonicalAbsolutePath(options.storeRoot, "storeRoot");
  if (!Number.isInteger(NOFOLLOW) || !Number.isInteger(DIRECTORY)) {
    fail(
      "LOCAL_EDIT_DIRECT_AUTHORITY_RUNTIME_UNSUPPORTED",
      "O_NOFOLLOW and O_DIRECTORY are required for the authority store",
    );
  }
  const currentHumanAuthority = validateCurrentHumanAuthority(options.currentHumanAuthority);
  const clock = options.clock ?? Date.now;
  if (typeof clock !== "function") {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FACTORY_INVALID", "clock must be a function");
  }
  const abortSignal = options.abortSignal ?? null;
  if (
    abortSignal !== null
    && (
      typeof abortSignal !== "object"
      || typeof abortSignal.aborted !== "boolean"
      || typeof abortSignal.addEventListener !== "function"
      || typeof abortSignal.removeEventListener !== "function"
    )
  ) {
    fail("LOCAL_EDIT_DIRECT_AUTHORITY_FACTORY_INVALID", "abortSignal must be null or AbortSignal-like");
  }

  const storePath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_FILENAME);
  const headPath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_HEAD_FILENAME);
  const lockPath = join(storeRoot, LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_LOCK_FILENAME);
  const diagnostics = {
    verify_calls: 0,
    commit_calls: 0,
    successful_commits: 0,
    store_appends: 0,
    database_reads: 0,
    ledger_reads: 0,
    network_calls: 0,
    platform_calls: 0,
  };
  let lifecycle = "NEW";
  let lastClock = -1;
  let verified;
  let activeOperation = null;
  let closePromise;

  const readClock = () => {
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_CLOCK_INVALID", "clock must return a non-negative safe epoch millisecond");
    }
    if (now < lastClock) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_CLOCK_ROLLBACK", "clock moved backwards during authority lifecycle");
    }
    lastClock = now;
    return now;
  };

  const checkAbort = (stage) => {
    if (abortSignal?.aborted === true) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_ABORTED", `authority operation aborted at ${stage}`);
    }
  };

  const run = async (operation) => {
    if (activeOperation !== null) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_PORT_BUSY", "authority port already has an active operation");
    }
    let settle;
    activeOperation = new Promise((resolve) => { settle = resolve; });
    try {
      return await operation();
    } catch (error) {
      if (lifecycle === "VERIFYING" || lifecycle === "COMMITTING") lifecycle = "TERMINAL";
      throw normalizeOutwardError(error);
    } finally {
      const active = activeOperation;
      activeOperation = null;
      settle();
      void active;
    }
  };

  const verifyExecutionAuthority = async (rawRequest) => run(async () => {
    diagnostics.verify_calls += 1;
    if (lifecycle === "CLOSED") {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_PORT_CLOSED", "authority port is closed");
    }
    if (lifecycle !== "NEW") {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_VERIFY_REPLAY", "authority verification is single-use per port instance");
    }
    lifecycle = "VERIFYING";
    checkAbort("verify-start");
    const request = validateVerifyRequest(rawRequest);
    if (
      localEditCanonicalSha256(currentHumanAuthority.binding, "current-human request binding")
      !== localEditCanonicalSha256(request, "executor verification request")
    ) {
      fail(
        "LOCAL_EDIT_DIRECT_AUTHORITY_HUMAN_BINDING_MISMATCH",
        "current direct-human authority is not bound to this exact package, target, assets, platform scope, and attempt budget",
      );
    }
    const now = readClock();
    authorityIsCurrent(currentHumanAuthority, now);
    const authority = makeAuthority(currentHumanAuthority, request);
    const parentLease = inspectCanonicalParent(storeRoot);
    const root = await openExistingRoot(storeRoot);
    try {
      if (root === null) {
        fail(
          "LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_UNAVAILABLE",
          "a pre-existing canonical 0700 authority store root is required",
        );
      }
      const rootIdentity = root.identity;
      const snapshot = await readSnapshot(storeRoot, root);
      assertUnconsumed(snapshot, authority);
      checkAbort("verify-end");
      authorityIsCurrent(currentHumanAuthority, readClock());
      assertParentCurrent(parentLease);
      verified = Object.freeze({
        authority,
        request,
        expectedHeadSha256: snapshot.headSha256,
        rootIdentity,
        parentLease,
      });
      lifecycle = "VERIFIED";
      return authority;
    } catch (error) {
      lifecycle = "TERMINAL";
      throw error;
    } finally {
      await root?.handle.close().catch(() => {});
    }
  });

  const commitAuthority = async (rawRequest) => run(async () => {
    diagnostics.commit_calls += 1;
    if (lifecycle === "CLOSED") {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_PORT_CLOSED", "authority port is closed");
    }
    if (lifecycle !== "VERIFIED" || verified === undefined) {
      fail("LOCAL_EDIT_DIRECT_AUTHORITY_COMMIT_WITHOUT_VERIFY", "exact successful verification is required before commit");
    }
    lifecycle = "COMMITTING";
    checkAbort("commit-start");
    const request = validateCommitRequest(rawRequest, verified.authority);
    void request;
    const beforeCommit = readClock();
    authorityIsCurrent(currentHumanAuthority, beforeCommit);
    assertParentCurrent(verified.parentLease);
    let root;
    let lock;
    let mutationStarted = false;
    let durableEntry;
    const mutationStages = {
      appendFsyncVerified: false,
      headFsyncVerified: false,
      finalReadbackVerified: false,
    };
    let primaryError;
    try {
      root = await openExistingRoot(storeRoot, verified.rootIdentity);
      if (root === null) fail("LOCAL_EDIT_DIRECT_AUTHORITY_ROOT_INVALID", "authority root is unavailable");
      checkAbort("before-lock");
      lock = await acquireLock(storeRoot, root, verified.authority);
      const snapshot = await readSnapshot(storeRoot, root, lock.identity);
      if (snapshot.headSha256 !== verified.expectedHeadSha256) {
        fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CAS_MISMATCH", "authority store head changed after verification");
      }
      assertUnconsumed(snapshot, verified.authority);
      const claimedAtMs = readClock();
      authorityIsCurrent(currentHumanAuthority, claimedAtMs);
      if (claimedAtMs < snapshot.lastClaimedAtMs) {
        fail(
          "LOCAL_EDIT_DIRECT_AUTHORITY_STORE_TIME_ROLLBACK",
          "claim clock predates the durable authority store",
        );
      }
      checkAbort("mutation-fence");
      const claimedAt = new Date(claimedAtMs).toISOString();
      const entry = makeEntry(snapshot, verified.authority, claimedAt);
      const entryBytes = Buffer.byteLength(`${canonicalLocalEditJson(entry)}\n`, "utf8");
      if (
        snapshot.count >= LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_ENTRIES
        || snapshot.storeSizeBytes + entryBytes > LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_STORE_BYTES
      ) {
        fail(
          "LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CAPACITY_EXHAUSTED",
          "authority store has no capacity for one complete canonical entry",
        );
      }
      durableEntry = entry;
      mutationStarted = true;
      await appendEntry(storeRoot, root, entry);
      mutationStages.appendFsyncVerified = true;
      diagnostics.store_appends += 1;
      checkAbort("after-append");
      await assertRootCurrent(storeRoot, root);
      const store = await readHeldFile(
        storePath,
        "authority JSONL store",
        LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_MAX_STORE_BYTES,
      );
      if (store === null) fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "appended authority store disappeared");
      const appendedIndex = parseStore(store.bytes);
      if (
        appendedIndex.count !== snapshot.count + 1
        || appendedIndex.headSha256 !== entry.entry_sha256
      ) {
        fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority append readback drifted");
      }
      await replaceHead(storeRoot, root, {
        schema_version: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_STORE_HEAD_SCHEMA,
        sequence: appendedIndex.count,
        head_sha256: appendedIndex.headSha256,
        store_sha256: appendedIndex.storeSha256,
      });
      mutationStages.headFsyncVerified = true;
      checkAbort("after-head");
      const finalIndex = await readSnapshot(storeRoot, root, lock.identity);
      if (
        finalIndex.count !== appendedIndex.count
        || finalIndex.headSha256 !== entry.entry_sha256
        || finalIndex.entries.at(-1)?.authority_sha256 !== verified.authority.authority_sha256
      ) {
        fail("LOCAL_EDIT_DIRECT_AUTHORITY_STORE_CORRUPT", "authority commit final readback drifted");
      }
      mutationStages.finalReadbackVerified = true;
      authorityIsCurrent(currentHumanAuthority, readClock());
      const proof = makeCommitProof(verified.authority, entry);
      diagnostics.successful_commits += 1;
      lifecycle = "COMMITTED";
      return proof;
    } catch (error) {
      const terminalError = mutationStarted
        ? postMutationTerminalError(error, verified.authority, durableEntry, mutationStages)
        : error;
      primaryError = terminalError;
      lifecycle = mutationStarted ? "TERMINAL_UNCERTAIN" : "TERMINAL";
      throw terminalError;
    } finally {
      const cleanupErrors = [];
      if (lock !== undefined && root !== undefined) {
        try {
          await releaseLock(storeRoot, root, lock);
        } catch (error) {
          pushCleanupFailure(cleanupErrors, error);
        }
      }
      try {
        await root?.handle.close();
      } catch (error) {
        pushCleanupFailure(cleanupErrors, error);
      }
      if (cleanupErrors.length > 0) {
        lifecycle = mutationStarted ? "TERMINAL_UNCERTAIN" : "TERMINAL";
        if (mutationStarted) {
          if (primaryError !== undefined) {
            attachCleanupCauses(primaryError, cleanupErrors);
            throw primaryError;
          }
          const terminal = postMutationTerminalError(
            cleanupErrors[0],
            verified.authority,
            durableEntry,
            mutationStages,
          );
          attachCleanupCauses(terminal, cleanupErrors, { append: false });
          throw terminal;
        }
        const terminal = new LocalEditDirectExecutionAuthorityPortError(
          "LOCAL_EDIT_DIRECT_AUTHORITY_LOCK_RELEASE_UNCERTAIN",
          `authority lock cleanup failed and automatic retry is forbidden: ${cleanupErrors[0].message}`,
        );
        terminal.cause = primaryError ?? cleanupErrors[0];
        attachCleanupCauses(terminal, cleanupErrors);
        terminal.retrySafe = false;
        terminal.durableReceipt = deepFreeze({
          schema_version: "baishang-local-edit-direct-execution-authority-terminal-receipt.v1",
          status: "LOCK_RELEASE_UNCERTAIN",
          authority_sha256: verified.authority.authority_sha256,
          source_event_sha256: verified.authority.source_event_sha256,
          target_sha256: verified.authority.target_sha256,
          manifest_semantic_sha256: verified.authority.manifest_semantic_sha256,
          entry_sha256: null,
          append_fsync_verified: false,
          head_fsync_verified: false,
          final_readback_verified: false,
          authority_consumed: null,
          retry_safe: false,
          automatic_retry_authorized: false,
          source_only: true,
          runtime_registered: false,
          production_adopted: false,
        });
        throw terminal;
      }
    }
  });

  const close = () => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      const active = activeOperation;
      if (active !== null) await active;
      lifecycle = "CLOSED";
    })();
    return closePromise;
  };

  return Object.freeze({
    contract: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT,
    contract_sha256: LOCAL_EDIT_DIRECT_EXECUTION_AUTHORITY_PORT_CONTRACT_SHA256,
    storeRoot,
    storePath,
    headPath,
    lockPath,
    verifyExecutionAuthority,
    commitAuthority,
    diagnostics: () => deepFreeze({ lifecycle, ...diagnostics }),
    close,
  });
}
