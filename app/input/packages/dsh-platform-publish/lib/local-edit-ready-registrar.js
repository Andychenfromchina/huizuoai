import { createHash, randomBytes } from "node:crypto";
import { constants as fsConstants, lstatSync, realpathSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import {
  LOCAL_EDIT_MANIFEST_FILENAME,
  LOCAL_EDIT_PLATFORMS,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import {
  LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256,
  createLocalEditFixedMediaProvider,
} from "./local-edit-fixed-media-provider.js";
import { openLocalEditCanonicalManifest } from "./local-edit-host-dispatch.js";
import {
  localEditManifestAssetClosureSha256,
  openLocalEditMediaReplayLease,
} from "./local-edit-media-replay.js";
import {
  LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_SCHEMA,
  LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_STATUS,
} from "./local-edit-private-authority.js";
import {
  canonicalLocalEditJson,
  localEditCanonicalSha256,
  parseDuplicateSafeJson,
} from "./local-edit-secure-json.js";

export const LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH =
  "memory/video-ip/publish-targets/index.jsonl";
export const LOCAL_EDIT_READY_REGISTRAR_LOCK_FILENAME =
  ".local-edit-ready-registrar.v1.lock";
export const LOCAL_EDIT_READY_REGISTRAR_HISTORY_DIRECTORY =
  ".local-edit-ready-history-claims";
export const LOCAL_EDIT_READY_REGISTRAR_REASON_PREFIX = "LOCAL_EDIT_HOST_READY_";
export const LOCAL_EDIT_READY_REGISTRAR_PREVIEW_SCHEMA =
  "baishang-local-edit-ready-registration-preview.v1";
export const LOCAL_EDIT_READY_REGISTRAR_RESULT_SCHEMA =
  "baishang-local-edit-ready-registration-result.v1";
export const LOCAL_EDIT_READY_REGISTRAR_PROOF_SCHEMA =
  "baishang-local-edit-ready-trusted-proof.v1";
export const LOCAL_EDIT_READY_REGISTRAR_HISTORY_CLAIM_SCHEMA =
  "baishang-local-edit-ready-history-claim.v1";
export const LOCAL_EDIT_READY_REGISTRAR_HOST_WORKER_TIMEOUT_MS = 16_200_000;
export const LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY =
  "TRUSTED_COOPERATIVE_SAME_PROCESS_PLUGIN_TCB_NO_MALICIOUS_CONCURRENT_SAME_UID_CAS_CLAIM";

const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_INDEX_RECORDS = 4096;
const MAX_RECORD_BYTES = 4096;
const MAX_INTEGRITY_BYTES = 256 * 1024;
const MAX_HISTORY_CLAIM_BYTES = 16 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const INTEGRITY_FRESHNESS_MS = 2 * 60 * 60 * 1000;
const PROOF_FRESHNESS_MS = 5 * 60 * 1000;
const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const REASON_CODE = /^[A-Z][A-Z0-9_]{2,127}$/u;
const LOCAL_REASON = /^LOCAL_EDIT_HOST_READY_([0-9A-F]{64})$/u;
const RECORD_KEYS = Object.freeze([
  "schema_version",
  "target_id",
  "sequence",
  "state",
  "package_id",
  "manifest_path",
  "manifest_digest",
  "video_sha256",
  "source_run_id",
  "supersedes_target_id",
  "recorded_at",
  "reason_code",
]);
const IMMUTABLE_RECORD_KEYS = Object.freeze([
  "package_id",
  "manifest_path",
  "manifest_digest",
  "video_sha256",
  "source_run_id",
  "supersedes_target_id",
]);
const INTEGRITY_KEYS = Object.freeze([
  "schema_version", "package_id", "checked_at", "publish_manifest_sha256",
  "content_manifest_sha256", "source_video_sha256", "final_video_sha256",
  "clean_video_sha256", "edit_plan_sha256", "checksum_manifest_sha256",
  "ffprobe_sha256", "packaging_qc_sha256", "machine_qc_sha256",
  "visual_evidence_sha256", "human_final_review_sha256",
  "rights_attestation_sha256", "source_edit_lineage_sha256",
  "requested_platforms", "result",
]);
const TRUSTED_PROOF_KEYS = Object.freeze([
  "schema_version", "status", "profile", "package_id", "manifest_path",
  "manifest_raw_sha256", "manifest_semantic_sha256", "integrity_sha256",
  "requested_platforms", "verified_at", "fixed_media",
  "authority_store_head_sha256", "authorities", "dedup", "history",
  "index_write_authorized", "upload_authorized", "publish_authorized",
  "platform_calls", "browser_or_cdp_actions", "model_calls", "database_reads",
  "ledger_reads", "ledger_writes", "external_writes",
]);
const FIXED_MEDIA_PROOF_KEYS = Object.freeze([
  "provider_sha256", "provider_execution_verified", "anchored_open",
  "host_worker_timeout_ms", "source_sha256", "clean_sha256", "final_sha256",
  "media_evidence_sha256",
]);
const TRUSTED_AUTHORITY_KEYS = Object.freeze([
  "authority_id", "authority_sha256", "entry_sha256", "source_event_sha256",
  "session_id", "turn", "observed_at", "expires_at", "scope",
  "index_append_authorized", "upload_authorized", "publish_authorized",
]);
const DEDUP_KEYS = Object.freeze([
  "exact_final_sha256", "source_selection_sha256", "pcm_audio_sha256",
  "perceptual_av_sha256", "edl_sha256", "manifest_identity_sha256",
]);
const DEDUP_RESULT_KEYS = Object.freeze(["status", "fingerprint_sha256"]);
const TRUSTED_HISTORY_KEYS = Object.freeze([
  "scan_sha256", "claim_id", "claim_binding_sha256", "resources_held",
  "denial_first",
]);

const REGISTRAR_CONTRACT = Object.freeze({
  schema_version: "baishang-local-edit-ready-registrar-contract.v1",
  package_version: "0.6.7",
  profile: "HUMAN_REAL_FOOTAGE_EDIT",
  requested_platforms: [...LOCAL_EDIT_PLATFORMS],
  canonical_manifest: LOCAL_EDIT_MANIFEST_FILENAME,
  canonical_index: LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
  operations: ["NON_AUTHORITATIVE_PREVIEW", "TRUSTED_VERIFIER_SINGLE_COMMIT_APPEND"],
  caller_arguments: [
    "manifestPath",
    "expectedIndexSha256",
    "expectedIntegritySha256",
    "expectedAuthorityHeadSha256",
  ],
  canonical_integrity: "qa/local-edit-ready-integrity.json",
  verifier_commit_calls: 1,
  append_record_schema: "publish-target.v1",
  append_record_state: "READY",
  append_record_sequence: 1,
  append_record_supersedes_target_id: null,
  historical_dedup: [...DEDUP_KEYS],
  authority_types: ["RIGHTS", "HUMAN_FINAL_REVIEW", "REGISTRATION"],
  history_claim: "DENIAL_FIRST_DURABLE_BEFORE_INDEX_APPEND",
  authority_must_be_current_at_registration: true,
  source_only: true,
  runtime_registered: false,
  registration_authority_verified: false,
  verifier_assembly:
    "CALLER_ASSEMBLED_SOURCE_ONLY_FACTORY_DEPENDENCIES_NOT_HOST_BRANDED_OR_RUNTIME_ADOPTED",
  upload_authorized: false,
  publish_authorized: false,
  production_adopted: false,
  threat_boundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
});

export const LOCAL_EDIT_READY_REGISTRAR_CONTRACT_SHA256 =
  localEditCanonicalSha256(REGISTRAR_CONTRACT, "local-edit ready registrar contract");

export class LocalEditReadyRegistrarError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditReadyRegistrarError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditReadyRegistrarError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_READY_INPUT_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  if (actual.length !== expected.length || !expected.every((key) => actual.includes(key))) {
    fail("LOCAL_EDIT_READY_INPUT_INVALID", `${label} keys must be exact`);
  }
  return value;
}

function exactDataKeys(value, expected, label, code = "LOCAL_EDIT_READY_INPUT_INVALID") {
  if (!isRecord(value)) fail(code, `${label} must be an object`);
  const actual = Object.keys(value);
  if (actual.length !== expected.length || !expected.every((key) => actual.includes(key))) {
    fail(code, `${label} keys must be exact`);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of expected) {
    if (descriptors[key] === undefined || !("value" in descriptors[key])) {
      fail(code, `${label}.${key} must be a plain data property`);
    }
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_READY_INPUT_INVALID", `${label} must be a lowercase SHA-256`);
  }
  return value;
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

function readClock(clock) {
  const value = clock();
  if (!Number.isSafeInteger(value) || value < 0) {
    fail("LOCAL_EDIT_READY_CLOCK_INVALID", "clock must return epoch milliseconds");
  }
  return value;
}

function canonicalRoot(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0") || resolve(value) !== value) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} must be a canonical absolute path`);
  }
  let info;
  let canonical;
  try {
    info = lstatSync(value);
    canonical = realpathSync(value);
  } catch (error) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} is unavailable: ${error.message}`);
  }
  if (!info.isDirectory() || info.isSymbolicLink() || canonical !== value) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} must be a canonical non-symlink directory`);
  }
  return value;
}

function assertRootSyntax(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0") || resolve(value) !== value) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} must be a canonical absolute path`);
  }
  return value;
}

function inside(root, child) {
  const rel = relative(root, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function assertManifestPath(value) {
  if (
    typeof value !== "string"
    || value.includes("\0")
    || value.includes("\\")
    || isAbsolute(value)
    || posix.normalize(value) !== value
  ) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", "manifestPath must be canonical relative POSIX");
  }
  const parts = value.split("/");
  if (
    parts.length !== 3
    || parts[0] !== "packages"
    || parts[2] !== LOCAL_EDIT_MANIFEST_FILENAME
    || !SAFE_ID.test(parts[1])
  ) {
    fail(
      "LOCAL_EDIT_READY_PATH_INVALID",
      `manifestPath must equal packages/<package_id>/${LOCAL_EDIT_MANIFEST_FILENAME}`,
    );
  }
  return value;
}

function parseTime(value, label) {
  if (typeof value !== "string") fail("LOCAL_EDIT_READY_INDEX_INVALID", `${label} must be ISO-8601`);
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds) || new Date(milliseconds).toISOString() !== value) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", `${label} must be canonical UTC ISO-8601`);
  }
  return milliseconds;
}

function assertSafeRelativePath(value, label) {
  if (
    typeof value !== "string"
    || value.length < 1
    || value.includes("\0")
    || value.includes("\\")
    || isAbsolute(value)
    || posix.normalize(value) !== value
    || value.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", `${label} must be canonical workspace-relative POSIX`);
  }
  return value;
}

function validateRecord(record, label) {
  exactKeys(record, RECORD_KEYS, label);
  if (
    record.schema_version !== "publish-target.v1"
    || !SAFE_ID.test(record.target_id)
    || !Number.isSafeInteger(record.sequence)
    || record.sequence < 1
    || !["READY", "RETIRED", "TERMINAL"].includes(record.state)
    || !SAFE_ID.test(record.package_id)
    || !SAFE_ID.test(record.source_run_id)
    || !SHA256.test(record.manifest_digest)
    || !SHA256.test(record.video_sha256)
    || !REASON_CODE.test(record.reason_code)
  ) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", `${label} identity is invalid`);
  }
  assertSafeRelativePath(record.manifest_path, `${label}.manifest_path`);
  if (
    record.supersedes_target_id !== null
    && (!SAFE_ID.test(record.supersedes_target_id) || record.supersedes_target_id === record.target_id)
  ) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", `${label}.supersedes_target_id is invalid`);
  }
  parseTime(record.recorded_at, `${label}.recorded_at`);
  return record;
}

function parseIndexBytes(raw) {
  if (!Buffer.isBuffer(raw) || raw.length < 2 || raw.length > MAX_INDEX_BYTES || raw.at(-1) !== 0x0a) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", "publish target index must be bounded non-empty LF JSONL");
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch (error) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index UTF-8 invalid: ${error.message}`);
  }
  if (text.includes("\r")) fail("LOCAL_EDIT_READY_INDEX_INVALID", "publish target index must use LF only");
  const lines = text.slice(0, -1).split("\n");
  if (lines.length > MAX_INDEX_RECORDS || lines.some((line) => line.length === 0)) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", "publish target index record count or blank-line rule failed");
  }
  const records = lines.map((line, index) => {
    let value;
    try {
      value = parseDuplicateSafeJson(line);
    } catch (error) {
      fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index line ${index + 1}: ${error.message}`);
    }
    return validateRecord(value, `publish target index line ${index + 1}`);
  });
  const latest = new Map();
  const introduced = new Set();
  for (const [offset, record] of records.entries()) {
    const previous = latest.get(record.target_id) ?? null;
    if (previous === null) {
      if (record.sequence !== 1) {
        fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index line ${offset + 1} must begin at sequence 1`);
      }
      if (record.supersedes_target_id !== null) {
        const predecessor = latest.get(record.supersedes_target_id) ?? null;
        if (!introduced.has(record.supersedes_target_id) || predecessor?.state !== "TERMINAL") {
          fail(
            "LOCAL_EDIT_READY_INDEX_INVALID",
            `publish target index line ${offset + 1} successor predecessor was not already TERMINAL`,
          );
        }
      }
    } else {
      if (record.sequence !== previous.sequence + 1) {
        fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index line ${offset + 1} sequence is not contiguous`);
      }
      if (IMMUTABLE_RECORD_KEYS.some((key) => record[key] !== previous[key])) {
        fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index line ${offset + 1} mutates bindings`);
      }
      if (parseTime(record.recorded_at, "recorded_at") <= parseTime(previous.recorded_at, "recorded_at")) {
        fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index line ${offset + 1} time is not increasing`);
      }
      if (previous.state === "TERMINAL" || (previous.state === "RETIRED" && record.state === "READY")) {
        fail("LOCAL_EDIT_READY_INDEX_INVALID", `publish target index line ${offset + 1} reopens a closed target`);
      }
    }
    latest.set(record.target_id, record);
    introduced.add(record.target_id);
  }
  return Object.freeze({
    raw,
    sha256: sha256(raw),
    records: Object.freeze(records),
    latest,
  });
}

function fileIdentity(info) {
  return Object.freeze({
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    nlink: info.nlink,
    uid: info.uid,
    gid: info.gid,
  });
}

function directoryIdentity(info) {
  return Object.freeze({
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    uid: info.uid,
    gid: info.gid,
  });
}

function sameIdentity(left, right) {
  return Object.keys(left).every((key) => left[key] === right[key]);
}

function noFollowFlags(flags) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail("LOCAL_EDIT_READY_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return flags | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function assertCanonicalChain(root, relativePath, label) {
  const parts = relativePath.split("/");
  let current = root;
  const rootInfo = lstatSync(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || realpathSync(root) !== root) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} root drifted`);
  }
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} unavailable: ${error.message}`);
    }
    if (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) {
      fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} must not traverse symlinks or special files`);
    }
  }
  if (!inside(root, current) || realpathSync(current) !== current) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} escapes its canonical root`);
  }
  return current;
}

async function readHeld(handle, size, label, maximum = MAX_INDEX_BYTES) {
  if (!Number.isSafeInteger(size) || size < 1 || size > maximum) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", `${label} size is invalid`);
  }
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, Math.min(READ_CHUNK_BYTES, size - offset), offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_READY_INDEX_DRIFT", `${label} truncated while held`);
    offset += bytesRead;
  }
  return bytes;
}

async function openIndexBinding(workspaceRoot, { writable = false } = {}) {
  const indexPath = assertCanonicalChain(
    workspaceRoot,
    LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
    "publish target index",
  );
  const before = lstatSync(indexPath);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_INDEX_BYTES) {
    fail("LOCAL_EDIT_READY_INDEX_INVALID", "publish target index must be bounded regular and nlink=1");
  }
  const flags = writable
    ? fsConstants.O_RDWR | fsConstants.O_APPEND
    : fsConstants.O_RDONLY;
  const handle = await open(indexPath, noFollowFlags(flags));
  try {
    const held = await handle.stat();
    const identity = fileIdentity(held);
    if (!held.isFile() || held.nlink !== 1 || !sameIdentity(fileIdentity(before), identity)) {
      fail("LOCAL_EDIT_READY_INDEX_DRIFT", "publish target index changed during open");
    }
    const raw = await readHeld(handle, held.size, "publish target index");
    const parsed = parseIndexBytes(raw);
    const assert = async (expectedRaw = raw) => {
      const heldNow = await handle.stat();
      const pathname = lstatSync(indexPath);
      assertCanonicalChain(workspaceRoot, LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH, "publish target index");
      if (
        heldNow.nlink !== 1
        || pathname.nlink !== 1
        || heldNow.size !== expectedRaw.length
        || pathname.size !== expectedRaw.length
        || !sameIdentity(identity, fileIdentity(heldNow))
        || !sameIdentity(identity, fileIdentity(pathname))
      ) {
        fail("LOCAL_EDIT_READY_INDEX_DRIFT", "publish target index identity drifted");
      }
      const current = await readHeld(handle, expectedRaw.length, "publish target index");
      if (!current.equals(expectedRaw)) {
        fail("LOCAL_EDIT_READY_INDEX_DRIFT", "publish target index bytes drifted");
      }
      return current;
    };
    return Object.freeze({ indexPath, handle, identity, raw, parsed, assert });
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function authorityMember(value, label) {
  const keys = [
    "authority_id",
    "authority_sha256",
    "entry_sha256",
    "source_event_sha256",
    "session_id",
    "turn",
    "observed_at",
    "expires_at",
  ];
  if (!isRecord(value)) fail("LOCAL_EDIT_READY_AUTHORITY_INVALID", `${label} is missing`);
  exactKeys(value, keys, label);
  for (const key of ["authority_sha256", "entry_sha256", "source_event_sha256"]) {
    assertSha256(value[key], `${label}.${key}`);
  }
  if (
    typeof value.authority_id !== "string"
    || value.authority_id.length < 3
    || typeof value.session_id !== "string"
    || value.session_id.length < 1
    || !Number.isSafeInteger(value.turn)
    || value.turn < 0
  ) {
    fail("LOCAL_EDIT_READY_AUTHORITY_INVALID", `${label} identity is invalid`);
  }
  parseTime(value.observed_at, `${label}.observed_at`);
  parseTime(value.expires_at, `${label}.expires_at`);
  return value;
}

function validateAuthorityBundle(bundle, bindings, expectedHeadSha256, nowMs) {
  const keys = [
    "schema_version",
    "status",
    "store_head_sha256",
    "store_sha256",
    "manifest_raw_sha256",
    "manifest_semantic_sha256",
    "asset_closure_sha256",
    "package_id",
    "source_sha256",
    "final_sha256",
    "rights",
    "human_final_review",
  ];
  if (!isRecord(bundle)) fail("LOCAL_EDIT_READY_AUTHORITY_INVALID", "authority bundle is missing");
  exactKeys(bundle, keys, "authority bundle");
  for (const key of [
    "store_head_sha256",
    "store_sha256",
    "manifest_raw_sha256",
    "manifest_semantic_sha256",
    "asset_closure_sha256",
    "source_sha256",
    "final_sha256",
  ]) assertSha256(bundle[key], `authority bundle.${key}`);
  if (
    bundle.schema_version !== LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_SCHEMA
    || bundle.status !== LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_STATUS
    || bundle.manifest_raw_sha256 !== bindings.manifestRawSha256
    || bundle.manifest_semantic_sha256 !== bindings.manifestSemanticSha256
    || bundle.asset_closure_sha256 !== bindings.assetClosureSha256
    || bundle.package_id !== bindings.packageId
    || bundle.source_sha256 !== bindings.sourceSha256
    || bundle.final_sha256 !== bindings.finalSha256
    || (expectedHeadSha256 !== undefined && bundle.store_head_sha256 !== expectedHeadSha256)
  ) {
    fail("LOCAL_EDIT_READY_AUTHORITY_INVALID", "authority bundle binding or head CAS drifted");
  }
  const rights = authorityMember(bundle.rights, "authority bundle.rights");
  const review = authorityMember(bundle.human_final_review, "authority bundle.human_final_review");
  if (
    rights.authority_id === review.authority_id
    || rights.source_event_sha256 === review.source_event_sha256
    || (rights.session_id === review.session_id && rights.turn === review.turn)
    || parseTime(rights.observed_at, "rights.observed_at") > nowMs
    || parseTime(review.observed_at, "human_final_review.observed_at") > nowMs
    || parseTime(rights.expires_at, "rights.expires_at") <= nowMs
    || parseTime(review.expires_at, "human_final_review.expires_at") <= nowMs
  ) {
    fail(
      "LOCAL_EDIT_READY_AUTHORITY_INVALID",
      "rights and human review must be distinct current direct-human authorities",
    );
  }
  return bundle;
}

function mediaFingerprints(manifest, receipt) {
  const perceptualAvSha256 = localEditCanonicalSha256({
    schema_version: "baishang-local-edit-perceptual-av-dedup.v1",
    video_lineage_sha256: receipt.source_to_clean.video_lineage_sha256,
    audio_lineage_sha256: receipt.source_to_clean.audio_lineage_sha256,
    visual_derivation_sha256: receipt.clean_to_final.visual_derivation_sha256,
  }, "local-edit perceptual AV dedup");
  return deepFreeze({
    exact_final_sha256: manifest.final_video.sha256,
    pcm_audio_sha256: receipt.clean_to_final.pcm_sha256,
    perceptual_av_sha256: perceptualAvSha256,
    edl_sha256: manifest.edit_plan.sha256,
  });
}

function duplicateFingerprintKeys(left, right) {
  return Object.keys(left).filter((key) => left[key] === right[key]);
}

async function acquireLock(workspaceRoot) {
  const indexPath = assertCanonicalChain(
    workspaceRoot,
    LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
    "publish target index",
  );
  const parentPath = dirname(indexPath);
  const lockPath = join(parentPath, LOCAL_EDIT_READY_REGISTRAR_LOCK_FILENAME);
  const parentBefore = lstatSync(parentPath);
  if (!parentBefore.isDirectory() || parentBefore.isSymbolicLink() || realpathSync(parentPath) !== parentPath) {
    fail("LOCAL_EDIT_READY_LOCK_INVALID", "index parent must be canonical before lock creation");
  }
  const parentHandle = await open(
    parentPath,
    noFollowFlags(fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0)),
  );
  let handle;
  let identity;
  let created = false;
  const parentIdentity = directoryIdentity(parentBefore);
  try {
    const token = Buffer.from(
      `${process.pid}:${randomBytes(32).toString("hex")}\n`,
      "utf8",
    );
    try {
      handle = await open(
        lockPath,
        noFollowFlags(fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL),
        0o600,
      );
      created = true;
    } catch (error) {
      fail("LOCAL_EDIT_READY_LOCKED", `registrar lock is unavailable: ${error.message}`);
    }
    const createdHeld = await handle.stat();
    const createdPath = lstatSync(lockPath);
    identity = fileIdentity(createdHeld);
    if (
      !createdHeld.isFile()
      || createdHeld.nlink !== 1
      || createdHeld.size !== 0
      || (createdHeld.mode & 0o777) !== 0o600
      || !sameIdentity(identity, fileIdentity(createdPath))
      || !sameIdentity(parentIdentity, directoryIdentity(await parentHandle.stat()))
    ) {
      fail("LOCAL_EDIT_READY_LOCK_INVALID", "registrar lock identity invalid immediately after O_EXCL");
    }
    const write = await handle.write(token, 0, token.length, 0);
    if (write.bytesWritten !== token.length) fail("LOCAL_EDIT_READY_LOCK_INVALID", "registrar lock short write");
    await handle.sync();
    await parentHandle.sync();
    const held = await handle.stat();
    const pathname = lstatSync(lockPath);
    if (
      !held.isFile()
      || held.nlink !== 1
      || held.size !== token.length
      || pathname.size !== token.length
      || (held.mode & 0o777) !== 0o600
      || !sameIdentity(identity, fileIdentity(pathname))
      || !sameIdentity(parentIdentity, directoryIdentity(await parentHandle.stat()))
      || realpathSync(parentPath) !== parentPath
    ) {
      fail("LOCAL_EDIT_READY_LOCK_INVALID", "registrar lock or parent identity drifted");
    }
    const readback = await readHeld(handle, token.length, "registrar lock");
    if (!readback.equals(token)) fail("LOCAL_EDIT_READY_LOCK_INVALID", "registrar lock claim drifted");
    return Object.freeze({
      lockPath, parentPath, parentHandle, handle, token, identity, parentIdentity,
    });
  } catch (error) {
    let cleanupProven = !created;
    if (created && handle !== undefined && identity !== undefined) {
      try {
        const held = await handle.stat();
        const pathname = lstatSync(lockPath);
        if (sameIdentity(identity, fileIdentity(held)) && sameIdentity(identity, fileIdentity(pathname))) {
          await unlink(lockPath);
          await parentHandle.sync();
          cleanupProven = true;
        }
      } catch (cleanupError) {
        if (cleanupError?.code === "ENOENT") cleanupProven = true;
      }
    }
    if (handle !== undefined) await handle.close().catch(() => {});
    await parentHandle.close().catch(() => {});
    if (created && !cleanupProven) {
      const terminal = new LocalEditReadyRegistrarError(
        "LOCAL_EDIT_READY_LOCK_FENCE_UNCERTAIN_TERMINAL",
        "registrar lock creation began; exact lock re-read is required and automatic retry is forbidden",
      );
      Object.defineProperties(terminal, {
        cause: { value: error, enumerable: false },
        causeCode: { value: error?.code ?? "UNKNOWN", enumerable: true },
        retrySafe: { value: false, enumerable: true },
        lockFenceStatus: {
          value: "PRESENT_OR_UNCERTAIN_REQUIRES_EXACT_RECONCILIATION",
          enumerable: true,
        },
      });
      throw terminal;
    }
    throw error;
  }
}

async function assertLock(lock, stage) {
  let pathname;
  try {
    pathname = lstatSync(lock.lockPath);
  } catch (error) {
    fail("LOCAL_EDIT_READY_LOCK_LOST", `${stage}: registrar lock disappeared: ${error.message}`);
  }
  const held = await lock.handle.stat();
  const parentHeld = await lock.parentHandle.stat();
  if (
    held.nlink !== 1
    || pathname.nlink !== 1
    || held.size !== lock.token.length
    || pathname.size !== lock.token.length
    || (held.mode & 0o777) !== 0o600
    || (pathname.mode & 0o777) !== 0o600
    || !sameIdentity(lock.identity, fileIdentity(held))
    || !sameIdentity(lock.identity, fileIdentity(pathname))
    || !sameIdentity(lock.parentIdentity, directoryIdentity(parentHeld))
    || !sameIdentity(lock.parentIdentity, directoryIdentity(lstatSync(lock.parentPath)))
    || realpathSync(lock.parentPath) !== lock.parentPath
  ) {
    fail("LOCAL_EDIT_READY_LOCK_LOST", `${stage}: registrar lock identity drifted`);
  }
  const claim = await readHeld(lock.handle, lock.token.length, "registrar lock");
  if (!claim.equals(lock.token)) fail("LOCAL_EDIT_READY_LOCK_LOST", `${stage}: registrar lock claim drifted`);
}

async function releaseLock(lock) {
  await assertLock(lock, "release");
  await unlink(lock.lockPath);
  await lock.parentHandle.sync();
  try {
    lstatSync(lock.lockPath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  fail("LOCAL_EDIT_READY_LOCK_CLEANUP_RACE", "a replacement registrar lock appeared after unlink");
}

async function closeLock(lock) {
  let firstError;
  try {
    await lock.handle.close();
  } catch (error) {
    firstError = error;
  }
  try {
    await lock.parentHandle.close();
  } catch (error) {
    if (firstError === undefined) firstError = error;
  }
  if (firstError !== undefined) throw firstError;
}

export async function closeReleasedLocalEditReadyRegistrarLock(
  lock,
  committedResult,
  mutationStage,
) {
  try {
    await closeLock(lock);
  } catch (closeError) {
    const terminal = terminalRegistrarError(
      "LOCAL_EDIT_READY_COMMITTED_CLEANUP_TERMINAL",
      "READY append committed and lock pathname removal was verified, but lock handle cleanup failed",
      closeError,
      "ABSENT_VERIFIED_AFTER_COMMIT",
      false,
      mutationStage,
    );
    Object.defineProperty(terminal, "committedResult", {
      value: committedResult,
      enumerable: true,
    });
    throw terminal;
  }
}

function registrationResultBase() {
  return {
    source_only: true,
    runtime_registered: false,
    registration_authority_verified: false,
    trusted_verifier_branding_verified: false,
    platform_calls: 0,
    browser_or_cdp_actions: 0,
    model_calls: 0,
    database_reads: 0,
    ledger_reads: 0,
    ledger_writes: 0,
    upload_authorized: false,
    publish_authorized: false,
    production_adopted: false,
    external_writes: 0,
  };
}

function createLegacyLocalEditReadyRegistrar(options) {
  exactKeys(
    options,
    ["workspaceRoot", "trustedSourceRoots", "authorityReader", "provider", "clock"],
    "registrar options",
  );
  const workspaceRoot = canonicalRoot(options.workspaceRoot, "workspaceRoot");
  if (!Array.isArray(options.trustedSourceRoots) || options.trustedSourceRoots.length < 1) {
    fail("LOCAL_EDIT_READY_INPUT_INVALID", "trustedSourceRoots must be a non-empty fixed array");
  }
  const trustedSourceRoots = options.trustedSourceRoots.map((root, index) => (
    canonicalRoot(root, `trustedSourceRoots[${index}]`)
  ));
  if (new Set(trustedSourceRoots).size !== trustedSourceRoots.length) {
    fail("LOCAL_EDIT_READY_INPUT_INVALID", "trustedSourceRoots must be unique");
  }
  if (
    !isRecord(options.authorityReader)
    || typeof options.authorityReader.readBundle !== "function"
    || typeof options.authorityReader.withStableBundle !== "function"
  ) {
    fail(
      "LOCAL_EDIT_READY_INPUT_INVALID",
      "authorityReader.readBundle and authorityReader.withStableBundle are required",
    );
  }
  if (!isRecord(options.provider) || typeof options.provider.verify !== "function") {
    fail("LOCAL_EDIT_READY_INPUT_INVALID", "the fixed media provider is required");
  }
  if (typeof options.clock !== "function") fail("LOCAL_EDIT_READY_INPUT_INVALID", "clock is required");
  const authorityReader = Object.freeze({
    readBundle: options.authorityReader.readBundle.bind(options.authorityReader),
    withStableBundle: options.authorityReader.withStableBundle.bind(options.authorityReader),
  });
  const provider = Object.freeze({
    verify: options.provider.verify.bind(options.provider),
  });
  const clock = options.clock;
  let lastClockMs = -1;
  const readMonotonicClock = () => {
    const value = readClock(clock);
    if (value < lastClockMs) {
      fail("LOCAL_EDIT_READY_CLOCK_ROLLBACK", "clock moved backwards during registrar use");
    }
    lastClockMs = value;
    return value;
  };

  const replayManifest = async (manifestPath) => {
    const bound = await openLocalEditCanonicalManifest(workspaceRoot, assertManifestPath(manifestPath));
    let mediaLease;
    try {
      assertLocalEditPublishManifest(bound.manifest);
      const packageRoot = dirname(bound.absolutePath);
      mediaLease = await openLocalEditMediaReplayLease({
        manifest: bound.manifest,
        packageRoot,
        trustedSourceRoots,
        expectedProviderSha256: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256,
        provider,
      });
      await bound.assertEndCas();
      return Object.freeze({
        bound,
        receipt: mediaLease.receipt,
        fingerprints: mediaFingerprints(bound.manifest, mediaLease.receipt),
        assetClosureSha256: localEditManifestAssetClosureSha256(bound.manifest),
        async assertEndCas() {
          await mediaLease.assertEndCas();
          await bound.assertEndCas();
          await mediaLease.assertEndCas();
        },
        async close() {
          let firstError;
          try {
            await mediaLease.close();
          } catch (error) {
            firstError = error;
          }
          try {
            await bound.close();
          } catch (error) {
            if (firstError === undefined) firstError = error;
          }
          if (firstError !== undefined) throw firstError;
        },
      });
    } catch (error) {
      if (mediaLease !== undefined) await mediaLease.close().catch(() => {});
      await bound.close().catch(() => {});
      throw error;
    }
  };

  const plan = async ({ manifestPath, expectedAuthorityHeadSha256, retainResources = false }) => {
    const current = await replayManifest(manifestPath);
    let index;
    let retained = false;
    let planError;
    try {
      index = await openIndexBinding(workspaceRoot);
      const manifest = current.bound.manifest;
      if (manifest.package_id !== manifestPath.split("/")[1]) {
        fail("LOCAL_EDIT_READY_BINDING_MISMATCH", "manifest package id does not match its canonical directory");
      }
      const effectiveReady = [...index.parsed.latest.values()]
        .filter((record) => record.state === "READY")
        .map((record) => record.target_id)
        .sort();
      if (effectiveReady.length > 0) {
        fail(
          "LOCAL_EDIT_READY_EXISTING_TARGET",
          `effective READY targets require append-only retirement first: ${effectiveReady.join(",")}`,
        );
      }
      const targetId = `publish-target-${manifest.package_id}`;
      if (!SAFE_ID.test(targetId)) {
        fail("LOCAL_EDIT_READY_BINDING_MISMATCH", "derived target id exceeds the canonical identifier limit");
      }
      const historical = [];
      const seenHistoryTargets = new Set();
      for (const record of index.parsed.records) {
        if (!LOCAL_REASON.test(record.reason_code) || seenHistoryTargets.has(record.target_id)) continue;
        seenHistoryTargets.add(record.target_id);
        const replay = await replayManifest(record.manifest_path);
        try {
          if (
            replay.bound.semanticSha256 !== record.manifest_digest
            || replay.bound.manifest.final_video.sha256 !== record.video_sha256
          ) {
            fail("LOCAL_EDIT_READY_HISTORY_INVALID", "historical local-edit target manifest binding drifted");
          }
          const duplicates = duplicateFingerprintKeys(current.fingerprints, replay.fingerprints);
          if (duplicates.length > 0) {
            fail(
              "LOCAL_EDIT_READY_HISTORY_DUPLICATE",
              `historical local-edit dedup blocked: ${duplicates.sort().join(",")}`,
            );
          }
          historical.push({
            target_id: record.target_id,
            manifest_digest: record.manifest_digest,
            fingerprints: replay.fingerprints,
          });
        } finally {
          await replay.close();
        }
      }
      const collisionFields = {
        target_id: targetId,
        package_id: manifest.package_id,
        manifest_path: manifestPath,
        manifest_digest: current.bound.semanticSha256,
        video_sha256: manifest.final_video.sha256,
        source_run_id: manifest.source_run_id,
      };
      const collisions = new Set();
      for (const record of index.parsed.records) {
        for (const [key, value] of Object.entries(collisionFields)) {
          if (record[key] === value) collisions.add(key);
        }
      }
      if (collisions.size > 0) {
        fail(
          "LOCAL_EDIT_READY_HISTORY_COLLISION",
          `target history collision requires an explicit successor policy: ${[...collisions].sort().join(",")}`,
        );
      }
      const authorityBindings = {
        manifestRawSha256: current.bound.rawSha256,
        manifestSemanticSha256: current.bound.semanticSha256,
        assetClosureSha256: current.assetClosureSha256,
        packageId: manifest.package_id,
        sourceSha256: manifest.source_video.sha256,
        finalSha256: manifest.final_video.sha256,
        ...(expectedAuthorityHeadSha256 === undefined
          ? {}
          : { expectedHeadSha256: assertSha256(expectedAuthorityHeadSha256, "expectedAuthorityHeadSha256") }),
      };
      const authorityBundle = await authorityReader.readBundle(authorityBindings);
      const authority = validateAuthorityBundle(
        authorityBundle,
        authorityBindings,
        expectedAuthorityHeadSha256,
        readMonotonicClock(),
      );
      await current.assertEndCas();
      await index.assert();
      validateAuthorityBundle(
        authorityBundle,
        authorityBindings,
        expectedAuthorityHeadSha256,
        readMonotonicClock(),
      );
      const authorityValidUntil = new Date(Math.min(
        parseTime(authority.rights.expires_at, "rights.expires_at"),
        parseTime(authority.human_final_review.expires_at, "human_final_review.expires_at"),
      )).toISOString();
      const proofMaterial = {
        schema_version: "baishang-local-edit-ready-proof-material.v1",
        registrar_contract_sha256: LOCAL_EDIT_READY_REGISTRAR_CONTRACT_SHA256,
        threat_boundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
        requested_platforms: [...LOCAL_EDIT_PLATFORMS],
        manifest_path: manifestPath,
        manifest_raw_sha256: current.bound.rawSha256,
        manifest_semantic_sha256: current.bound.semanticSha256,
        asset_closure_sha256: current.assetClosureSha256,
        package_id: manifest.package_id,
        source_run_id: manifest.source_run_id,
        source_sha256: manifest.source_video.sha256,
        final_sha256: manifest.final_video.sha256,
        fixed_media_provider_sha256: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256,
        media_evidence_sha256: localEditCanonicalSha256({
          provider: current.receipt.provider,
          inputs: current.receipt.inputs,
          final_probe: current.receipt.final_probe,
          full_decode: current.receipt.full_decode,
          source_to_clean: current.receipt.source_to_clean,
          clean_to_final: current.receipt.clean_to_final,
          controls: current.receipt.controls,
        }, "local-edit fixed media evidence"),
        dedup_fingerprints: current.fingerprints,
        authority_store_head_sha256: authority.store_head_sha256,
        authority_store_sha256: authority.store_sha256,
        rights_authority_entry_sha256: authority.rights.entry_sha256,
        human_final_review_authority_entry_sha256: authority.human_final_review.entry_sha256,
        authority_valid_until: authorityValidUntil,
        index_sha256_before: index.parsed.sha256,
        historical_scan_sha256: localEditCanonicalSha256(historical, "local-edit historical dedup scan"),
      };
      const previewSha256 = localEditCanonicalSha256(proofMaterial, "local-edit ready preview");
      const candidate = deepFreeze({
        schema_version: "publish-target.v1",
        target_id: targetId,
        sequence: 1,
        state: "READY",
        package_id: manifest.package_id,
        manifest_path: manifestPath,
        manifest_digest: current.bound.semanticSha256,
        video_sha256: manifest.final_video.sha256,
        source_run_id: manifest.source_run_id,
        supersedes_target_id: null,
        reason_code: `${LOCAL_EDIT_READY_REGISTRAR_REASON_PREFIX}${previewSha256.toUpperCase()}`,
      });
      const previewResult = deepFreeze({
        schema_version: LOCAL_EDIT_READY_REGISTRAR_PREVIEW_SCHEMA,
        status: "PREVIEW_READY_NO_WRITE",
        authoritative_within_trusted_plugin_tcb: false,
        verifier_assembly_boundary:
          "CALLER_ASSEMBLED_SOURCE_ONLY_FACTORY_DEPENDENCIES_NOT_HOST_BRANDED_OR_RUNTIME_ADOPTED",
        append_allowed_with_matching_cas_only: true,
        threat_boundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
        requested_platforms: [...LOCAL_EDIT_PLATFORMS],
        manifest_path: manifestPath,
        index_path: LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
        index_sha256_before: index.parsed.sha256,
        authority_store_head_sha256: authority.store_head_sha256,
        preview_sha256: previewSha256,
        proof_material: proofMaterial,
        candidate_bindings: candidate,
        historical_local_edit_targets_scanned: historical.length,
        write_performed: false,
        ...registrationResultBase(),
      });
      retained = retainResources;
      return Object.freeze({
        preview: previewResult,
        resources: retainResources ? current : null,
      });
    } catch (error) {
      planError = error;
      throw error;
    } finally {
      let cleanupError;
      try {
        if (index !== undefined) await index.handle.close();
      } catch (error) {
        cleanupError = error;
      }
      if (!retained || cleanupError !== undefined) {
        try {
          await current.close();
        } catch (error) {
          if (cleanupError === undefined) cleanupError = error;
        }
      }
      if (cleanupError !== undefined && planError === undefined) throw cleanupError;
    }
  };

  const preview = async (args) => {
    exactKeys(args, ["manifestPath"], "preview arguments");
    return (await plan({
      manifestPath: args.manifestPath,
      expectedAuthorityHeadSha256: undefined,
    })).preview;
  };

  const append = async (args, runtime = {}) => {
    exactKeys(
      args,
      ["manifestPath", "expectedIndexSha256", "expectedAuthorityHeadSha256", "expectedPreviewSha256"],
      "append arguments",
    );
    assertManifestPath(args.manifestPath);
    assertSha256(args.expectedIndexSha256, "expectedIndexSha256");
    assertSha256(args.expectedAuthorityHeadSha256, "expectedAuthorityHeadSha256");
    assertSha256(args.expectedPreviewSha256, "expectedPreviewSha256");
    if (!isRecord(runtime) || Object.keys(runtime).some((key) => key !== "signal")) {
      fail("LOCAL_EDIT_READY_INPUT_INVALID", "append runtime options are invalid");
    }
    const signal = runtime.signal ?? new AbortController().signal;
    if (!(signal instanceof AbortSignal)) fail("LOCAL_EDIT_READY_INPUT_INVALID", "signal must be AbortSignal");
    if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted before lock creation");

    let lock;
    let index;
    let appendAttempted = false;
    let appendedResult;
    let heldResources;
    let primaryError;
    let releaseOnFailure = true;
    let lockReleaseAttempted = false;
    let lockReleased = false;
    try {
      lock = await acquireLock(workspaceRoot);
      await assertLock(lock, "post-acquire");
      const planned = await plan({
        manifestPath: args.manifestPath,
        expectedAuthorityHeadSha256: args.expectedAuthorityHeadSha256,
        retainResources: true,
      });
      const fresh = planned.preview;
      heldResources = planned.resources;
      if (
        fresh.index_sha256_before !== args.expectedIndexSha256
        || fresh.preview_sha256 !== args.expectedPreviewSha256
      ) {
        fail("LOCAL_EDIT_READY_CAS_MISMATCH", "index, authority or preview proof changed after PREVIEW");
      }
      const stableAuthorityBindings = Object.freeze({
        manifestRawSha256: fresh.proof_material.manifest_raw_sha256,
        manifestSemanticSha256: fresh.proof_material.manifest_semantic_sha256,
        assetClosureSha256: fresh.proof_material.asset_closure_sha256,
        packageId: fresh.proof_material.package_id,
        sourceSha256: fresh.proof_material.source_sha256,
        finalSha256: fresh.proof_material.final_sha256,
        expectedHeadSha256: args.expectedAuthorityHeadSha256,
      });
      await authorityReader.withStableBundle(
        stableAuthorityBindings,
        async ({ bundle, assertCurrent }) => {
          const stableAuthority = validateAuthorityBundle(
            bundle,
            stableAuthorityBindings,
            args.expectedAuthorityHeadSha256,
            readMonotonicClock(),
          );
          const stableValidUntil = new Date(Math.min(
            parseTime(stableAuthority.rights.expires_at, "rights.expires_at"),
            parseTime(stableAuthority.human_final_review.expires_at, "human_final_review.expires_at"),
          )).toISOString();
          if (
            stableAuthority.store_sha256 !== fresh.proof_material.authority_store_sha256
            || stableAuthority.rights.entry_sha256
              !== fresh.proof_material.rights_authority_entry_sha256
            || stableAuthority.human_final_review.entry_sha256
              !== fresh.proof_material.human_final_review_authority_entry_sha256
            || stableValidUntil !== fresh.proof_material.authority_valid_until
          ) {
            fail("LOCAL_EDIT_READY_CAS_MISMATCH", "stable authority bundle changed after PREVIEW");
          }
          await assertCurrent();
          if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted before index mutation");
          await assertLock(lock, "pre-index-open");
          index = await openIndexBinding(workspaceRoot, { writable: true });
          if (index.parsed.sha256 !== args.expectedIndexSha256) {
            fail("LOCAL_EDIT_READY_CAS_MISMATCH", "publish target index changed before append");
          }
          await index.assert();
          await assertLock(lock, "mutation-fence");
          await assertCurrent();
          if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted at mutation fence");
          const recordedAt = new Date(readMonotonicClock()).toISOString();
          const record = validateRecord({
            ...fresh.candidate_bindings,
            recorded_at: recordedAt,
          }, "local-edit READY record");
          const line = Buffer.from(
            `${canonicalLocalEditJson(record, "local-edit READY record")}\n`,
            "utf8",
          );
          if (line.length > MAX_RECORD_BYTES) {
            fail("LOCAL_EDIT_READY_RECORD_TOO_LARGE", "READY record exceeds the fixed append limit");
          }
          const prospective = Buffer.concat([index.raw, line]);
          parseIndexBytes(prospective);
          await index.assert(index.raw);
          await assertLock(lock, "last-prewrite");
          await heldResources.assertEndCas();
          await assertCurrent();
          if (signal.aborted) {
            fail("LOCAL_EDIT_READY_ABORTED", "append aborted at the last prewrite fence");
          }
          if (
            readMonotonicClock()
            >= parseTime(fresh.proof_material.authority_valid_until, "authority_valid_until")
          ) {
            fail("LOCAL_EDIT_READY_AUTHORITY_INVALID", "authority expired before the mutation fence");
          }
          appendAttempted = true;
          releaseOnFailure = false;
          const write = await index.handle.write(line, 0, line.length, null);
          if (write.bytesWritten !== line.length) {
            fail("LOCAL_EDIT_READY_APPEND_SHORT_WRITE", "publish target index append was short");
          }
          await index.handle.sync();
          const afterStat = await index.handle.stat();
          const after = await readHeld(index.handle, afterStat.size, "publish target index after append");
          if (!after.equals(prospective)) {
            fail("LOCAL_EDIT_READY_APPEND_READBACK_MISMATCH", "publish target append prefix/readback is ambiguous");
          }
          parseIndexBytes(after);
          await heldResources.assertEndCas();
          await assertCurrent();
          await assertLock(lock, "post-append");
          if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted after durable write");
          appendedResult = deepFreeze({
            schema_version: LOCAL_EDIT_READY_REGISTRAR_RESULT_SCHEMA,
            status: "APPENDED_LOCAL_READY_ONLY",
            record,
            record_sha256: localEditCanonicalSha256(record, "local-edit READY record"),
            preview_sha256: fresh.preview_sha256,
            index_path: LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
            index_sha256_before: index.parsed.sha256,
            index_sha256_after: sha256(after),
            authority_store_head_sha256: fresh.authority_store_head_sha256,
            write_performed: true,
            ready_registration_performed: true,
            retry_safe: false,
            threat_boundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
            ...registrationResultBase(),
          });
          lockReleaseAttempted = true;
          await releaseLock(lock);
          lockReleased = true;
          releaseOnFailure = false;
        },
      );
    } catch (error) {
      primaryError = error;
      if (appendAttempted) {
        const terminal = new LocalEditReadyRegistrarError(
          "LOCAL_EDIT_READY_MUTATION_UNCERTAIN_TERMINAL",
          "READY append began; exact index re-read is required and automatic retry is forbidden",
        );
        Object.defineProperties(terminal, {
          cause: { value: error, enumerable: false },
          causeCode: { value: error?.code ?? "UNKNOWN", enumerable: true },
          retrySafe: { value: false, enumerable: true },
          lockFenceRetained: {
            value: lockReleased ? false : (lockReleaseAttempted ? null : true),
            enumerable: true,
          },
          lockFenceStatus: {
            value: lockReleased
              ? "ABSENT_VERIFIED_AFTER_COMMIT"
              : lockReleaseAttempted
              ? "UNKNOWN_AFTER_RELEASE_ATTEMPT_REQUIRES_EXACT_RECONCILIATION"
              : "RETAINED_WITHIN_TRUSTED_COOPERATIVE_PLUGIN_TCB",
            enumerable: true,
          },
        });
        primaryError = terminal;
      } else if (lock !== undefined && releaseOnFailure) {
        try {
          await releaseLock(lock);
          releaseOnFailure = false;
        } catch (releaseError) {
          const terminal = new LocalEditReadyRegistrarError(
            "LOCAL_EDIT_READY_LOCK_FENCE_UNCERTAIN_TERMINAL",
            "registrar lock cleanup is uncertain; automatic retry is forbidden",
          );
          Object.defineProperties(terminal, {
            cause: { value: primaryError, enumerable: false },
            cleanupCause: { value: releaseError, enumerable: false },
            retrySafe: { value: false, enumerable: true },
            lockFenceRetained: { value: null, enumerable: true },
            lockFenceStatus: {
              value: "UNKNOWN_AFTER_RELEASE_ATTEMPT_REQUIRES_EXACT_RECONCILIATION",
              enumerable: true,
            },
          });
          primaryError = terminal;
        }
      }
    }
    let closeError;
    try {
      if (index !== undefined) await index.handle.close();
    } catch (error) {
      closeError = error;
    }
    try {
      if (heldResources !== undefined) await heldResources.close();
    } catch (error) {
      if (closeError === undefined) closeError = error;
    }
    try {
      if (lock !== undefined) await closeLock(lock);
    } catch (error) {
      if (closeError === undefined) closeError = error;
    }
    if (primaryError !== undefined) throw primaryError;
    if (closeError !== undefined && appendedResult !== undefined) {
      const terminal = new LocalEditReadyRegistrarError(
        "LOCAL_EDIT_READY_COMMITTED_CLEANUP_TERMINAL",
        "READY append committed but resource cleanup failed; automatic retry is forbidden",
      );
      Object.defineProperties(terminal, {
        cause: { value: closeError, enumerable: false },
        committedResult: { value: appendedResult, enumerable: true },
        retrySafe: { value: false, enumerable: true },
        lockFenceRetained: { value: false, enumerable: true },
        lockFenceStatus: { value: "ABSENT_VERIFIED_AFTER_COMMIT", enumerable: true },
      });
      throw terminal;
    }
    if (closeError !== undefined) throw closeError;
    return appendedResult;
  };

  return Object.freeze({
    contractSha256: LOCAL_EDIT_READY_REGISTRAR_CONTRACT_SHA256,
    threatBoundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
    preview,
    append,
  });
}

function createLegacyDefaultLocalEditReadyRegistrar(options) {
  exactKeys(
    options,
    ["workspaceRoot", "trustedSourceRoots", "authorityReader", "clock"],
    "default registrar options",
  );
  return createLegacyLocalEditReadyRegistrar({
    ...options,
    provider: createLocalEditFixedMediaProvider(),
  });
}

export const LOCAL_EDIT_READY_REGISTRAR_CONTRACT_JSON =
  canonicalLocalEditJson(REGISTRAR_CONTRACT, "local-edit ready registrar contract");

const HISTORY_BINDING_KEYS = Object.freeze([
  "package_id", "source_run_id", "manifest_path", "manifest_raw_sha256",
  "manifest_semantic_sha256", "integrity_sha256", "source_sha256",
  "final_sha256", "index_sha256_before", "authority_store_head_sha256",
  "requested_platforms", "dedup", "history_scan_sha256",
]);

function parseTrustedTime(value, label, code = "LOCAL_EDIT_READY_PROOF_INVALID") {
  if (typeof value !== "string") fail(code, `${label} must be canonical UTC ISO-8601`);
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds) || new Date(milliseconds).toISOString() !== value) {
    fail(code, `${label} must be canonical UTC ISO-8601`);
  }
  return milliseconds;
}

function assertExactPlatforms(value, label, code = "LOCAL_EDIT_READY_PROOF_INVALID") {
  if (
    !Array.isArray(value)
    || value.length !== LOCAL_EDIT_PLATFORMS.length
    || value.some((platform, index) => platform !== LOCAL_EDIT_PLATFORMS[index])
  ) {
    fail(code, `${label} must equal the exact ordered douyin,wechat_channels set`);
  }
  return value;
}

function assertTrustedSha(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", `${label} must be one lowercase SHA-256`);
  }
  return value;
}

export function localEditReadyHistoryClaimIdentity(material) {
  exactDataKeys(
    material,
    HISTORY_BINDING_KEYS,
    "history claim binding material",
    "LOCAL_EDIT_READY_PROOF_INVALID",
  );
  for (const key of [
    "manifest_raw_sha256", "manifest_semantic_sha256", "integrity_sha256",
    "source_sha256", "final_sha256", "index_sha256_before",
    "authority_store_head_sha256", "history_scan_sha256",
  ]) assertTrustedSha(material[key], `history claim binding material.${key}`);
  assertExactPlatforms(material.requested_platforms, "history claim binding material.requested_platforms");
  exactKeys(material.dedup, DEDUP_KEYS, "history claim binding material.dedup");
  for (const key of DEDUP_KEYS) {
    exactKeys(material.dedup[key], DEDUP_RESULT_KEYS, `history claim binding material.dedup.${key}`);
    assertTrustedSha(
      material.dedup[key].fingerprint_sha256,
      `history claim binding material.dedup.${key}.fingerprint_sha256`,
    );
  }
  const claimBindingSha256 = localEditCanonicalSha256(
    {
      schema_version: "baishang-local-edit-ready-history-claim-binding.v1",
      ...material,
    },
    "local-edit ready history claim binding",
  );
  return deepFreeze({
    claim_id: `local-edit-ready-${claimBindingSha256.slice(0, 32)}`,
    claim_binding_sha256: claimBindingSha256,
  });
}

function integrityClosure(manifest, rawSha256) {
  return Object.freeze({
    publish_manifest_sha256: rawSha256,
    content_manifest_sha256: manifest.content_manifest.sha256,
    source_video_sha256: manifest.source_video.sha256,
    final_video_sha256: manifest.final_video.sha256,
    clean_video_sha256: manifest.clean_video.sha256,
    edit_plan_sha256: manifest.edit_plan.sha256,
    checksum_manifest_sha256: manifest.checksum_manifest.sha256,
    ffprobe_sha256: manifest.ffprobe.sha256,
    packaging_qc_sha256: manifest.packaging_qc.sha256,
    machine_qc_sha256: manifest.machine_qc.sha256,
    visual_evidence_sha256: manifest.visual_evidence.sha256,
    human_final_review_sha256: manifest.human_final_review.sha256,
    rights_attestation_sha256: manifest.rights_attestation.sha256,
    source_edit_lineage_sha256: manifest.source_edit_lineage.sha256,
  });
}

function validateHeldIntegrity(integrity, manifestBinding, rawSha256, nowMs) {
  exactDataKeys(
    integrity,
    INTEGRITY_KEYS,
    "local-edit ready integrity",
    "LOCAL_EDIT_READY_INTEGRITY_INVALID",
  );
  if (
    integrity.schema_version !== "local-edit-ready-integrity.v1"
    || integrity.package_id !== manifestBinding.manifest.package_id
    || integrity.result !== "PASS"
  ) {
    fail("LOCAL_EDIT_READY_INTEGRITY_INVALID", "integrity identity or result is invalid");
  }
  assertExactPlatforms(
    integrity.requested_platforms,
    "integrity.requested_platforms",
    "LOCAL_EDIT_READY_INTEGRITY_INVALID",
  );
  for (const [key, expected] of Object.entries(
    integrityClosure(manifestBinding.manifest, manifestBinding.rawSha256),
  )) {
    if (integrity[key] !== expected) {
      fail("LOCAL_EDIT_READY_INTEGRITY_INVALID", `integrity.${key} does not bind the held closure`);
    }
  }
  const checkedAt = parseTrustedTime(
    integrity.checked_at,
    "integrity.checked_at",
    "LOCAL_EDIT_READY_INTEGRITY_INVALID",
  );
  if (checkedAt > nowMs || nowMs - checkedAt > INTEGRITY_FRESHNESS_MS) {
    fail("LOCAL_EDIT_READY_INTEGRITY_STALE", "integrity.checked_at must be current within two hours");
  }
  assertTrustedSha(rawSha256, "integrity raw SHA");
  return integrity;
}

async function openHeldIntegrity(workspaceRoot, manifestBinding, nowMs) {
  const relativePath = posix.join(
    posix.dirname(manifestBinding.manifestPath),
    "qa/local-edit-ready-integrity.json",
  );
  const absolutePath = assertCanonicalChain(workspaceRoot, relativePath, "local-edit ready integrity");
  const before = lstatSync(absolutePath);
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.nlink !== 1
    || before.size < 2
    || before.size > MAX_INTEGRITY_BYTES
  ) {
    fail("LOCAL_EDIT_READY_INTEGRITY_INVALID", "integrity must be one bounded regular nlink=1 file");
  }
  const handle = await open(absolutePath, noFollowFlags(fsConstants.O_RDONLY));
  try {
    const opened = await handle.stat();
    const identity = fileIdentity(opened);
    if (!opened.isFile() || opened.nlink !== 1 || !sameIdentity(fileIdentity(before), identity)) {
      fail("LOCAL_EDIT_READY_INTEGRITY_DRIFT", "integrity changed during anchored open");
    }
    const raw = await readHeld(handle, opened.size, "local-edit ready integrity", MAX_INTEGRITY_BYTES);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch (error) {
      fail("LOCAL_EDIT_READY_INTEGRITY_INVALID", `integrity UTF-8 invalid: ${error.message}`);
    }
    let value;
    try {
      value = parseDuplicateSafeJson(text);
    } catch (error) {
      fail("LOCAL_EDIT_READY_INTEGRITY_INVALID", `integrity JSON invalid: ${error.message}`);
    }
    const rawSha256 = sha256(raw);
    validateHeldIntegrity(value, manifestBinding, rawSha256, nowMs);
    const assertEndCas = async (currentNowMs) => {
      const held = await handle.stat();
      const pathname = lstatSync(absolutePath);
      assertCanonicalChain(workspaceRoot, relativePath, "local-edit ready integrity");
      if (
        held.nlink !== 1
        || pathname.nlink !== 1
        || held.size !== raw.length
        || pathname.size !== raw.length
        || !sameIdentity(identity, fileIdentity(held))
        || !sameIdentity(identity, fileIdentity(pathname))
      ) {
        fail("LOCAL_EDIT_READY_INTEGRITY_DRIFT", "integrity identity or size drifted");
      }
      const reread = await readHeld(handle, raw.length, "local-edit ready integrity", MAX_INTEGRITY_BYTES);
      if (!reread.equals(raw)) fail("LOCAL_EDIT_READY_INTEGRITY_DRIFT", "integrity bytes drifted");
      validateHeldIntegrity(value, manifestBinding, rawSha256, currentNowMs);
      return true;
    };
    return Object.freeze({
      relativePath,
      absolutePath,
      value,
      raw,
      rawSha256,
      handle,
      assertEndCas,
      close: () => handle.close(),
    });
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

function assertTrustedAuthority(value, label, scope, indexAppendAuthorized, nowMs) {
  exactDataKeys(
    value,
    TRUSTED_AUTHORITY_KEYS,
    label,
    "LOCAL_EDIT_READY_PROOF_INVALID",
  );
  for (const key of ["authority_sha256", "entry_sha256", "source_event_sha256"]) {
    assertTrustedSha(value[key], `${label}.${key}`);
  }
  if (
    typeof value.authority_id !== "string"
    || !SAFE_ID.test(value.authority_id)
    || typeof value.session_id !== "string"
    || !SAFE_ID.test(value.session_id)
    || !Number.isSafeInteger(value.turn)
    || value.turn < 0
    || value.scope !== scope
    || value.index_append_authorized !== indexAppendAuthorized
    || value.upload_authorized !== false
    || value.publish_authorized !== false
  ) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", `${label} identity or scope is invalid`);
  }
  const observedAt = parseTrustedTime(value.observed_at, `${label}.observed_at`);
  const expiresAt = parseTrustedTime(value.expires_at, `${label}.expires_at`);
  if (observedAt > nowMs || expiresAt <= nowMs) {
    fail("LOCAL_EDIT_READY_AUTHORITY_STALE", `${label} must be current at commit`);
  }
  return value;
}

function historyBindingMaterial(context, proof) {
  return {
    package_id: context.manifest.manifest.package_id,
    source_run_id: context.manifest.manifest.source_run_id,
    manifest_path: context.manifest.manifestPath,
    manifest_raw_sha256: context.manifest.rawSha256,
    manifest_semantic_sha256: context.manifest.semanticSha256,
    integrity_sha256: context.integrity.rawSha256,
    source_sha256: context.manifest.manifest.source_video.sha256,
    final_sha256: context.manifest.manifest.final_video.sha256,
    index_sha256_before: context.index.parsed.sha256,
    authority_store_head_sha256: proof.authority_store_head_sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    dedup: proof.dedup,
    history_scan_sha256: proof.history.scan_sha256,
  };
}

function validateTrustedProof(input, context, expectedAuthorityHeadSha256, nowMs) {
  exactDataKeys(
    input,
    TRUSTED_PROOF_KEYS,
    "trusted verifier proof",
    "LOCAL_EDIT_READY_PROOF_INVALID",
  );
  let proof;
  try {
    proof = parseDuplicateSafeJson(canonicalLocalEditJson(input, "trusted verifier proof"));
  } catch (error) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", `trusted verifier proof is not plain JSON data: ${error.message}`);
  }
  exactKeys(proof, TRUSTED_PROOF_KEYS, "trusted verifier proof");
  const manifest = context.manifest.manifest;
  if (
    proof.schema_version !== LOCAL_EDIT_READY_REGISTRAR_PROOF_SCHEMA
    || proof.status !== "VERIFIED_HELD_RESOURCES_READY"
    || proof.profile !== "HUMAN_REAL_FOOTAGE_EDIT"
    || proof.package_id !== manifest.package_id
    || proof.manifest_path !== context.manifest.manifestPath
    || proof.manifest_raw_sha256 !== context.manifest.rawSha256
    || proof.manifest_semantic_sha256 !== context.manifest.semanticSha256
    || proof.integrity_sha256 !== context.integrity.rawSha256
    || proof.authority_store_head_sha256 !== expectedAuthorityHeadSha256
    || proof.index_write_authorized !== true
    || proof.upload_authorized !== false
    || proof.publish_authorized !== false
  ) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", "trusted proof bindings or authority head drifted");
  }
  assertExactPlatforms(proof.requested_platforms, "proof.requested_platforms");
  const verifiedAt = parseTrustedTime(proof.verified_at, "proof.verified_at");
  if (verifiedAt > nowMs || nowMs - verifiedAt > PROOF_FRESHNESS_MS) {
    fail("LOCAL_EDIT_READY_PROOF_STALE", "trusted proof must be current within five minutes");
  }
  exactKeys(proof.fixed_media, FIXED_MEDIA_PROOF_KEYS, "proof.fixed_media");
  if (
    proof.fixed_media.provider_sha256 !== LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256
    || proof.fixed_media.provider_execution_verified !== true
    || proof.fixed_media.anchored_open !== true
    || proof.fixed_media.host_worker_timeout_ms !== LOCAL_EDIT_READY_REGISTRAR_HOST_WORKER_TIMEOUT_MS
    || proof.fixed_media.source_sha256 !== manifest.source_video.sha256
    || proof.fixed_media.clean_sha256 !== manifest.clean_video.sha256
    || proof.fixed_media.final_sha256 !== manifest.final_video.sha256
  ) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", "fixed-media provider, anchored-open or timeout proof drifted");
  }
  assertTrustedSha(proof.fixed_media.media_evidence_sha256, "proof.fixed_media.media_evidence_sha256");
  exactKeys(proof.authorities, ["rights", "human_final_review", "registration"], "proof.authorities");
  const authorities = [
    assertTrustedAuthority(
      proof.authorities.rights,
      "proof.authorities.rights",
      "LOCAL_EDIT_RIGHTS_ONLY",
      false,
      nowMs,
    ),
    assertTrustedAuthority(
      proof.authorities.human_final_review,
      "proof.authorities.human_final_review",
      "LOCAL_EDIT_HUMAN_FINAL_REVIEW_ONLY",
      false,
      nowMs,
    ),
    assertTrustedAuthority(
      proof.authorities.registration,
      "proof.authorities.registration",
      "LOCAL_EDIT_READY_INDEX_APPEND_ONLY",
      true,
      nowMs,
    ),
  ];
  if (
    new Set(authorities.map((authority) => authority.authority_id)).size !== 3
    || new Set(authorities.map((authority) => authority.authority_sha256)).size !== 3
    || new Set(authorities.map((authority) => authority.entry_sha256)).size !== 3
    || new Set(authorities.map((authority) => authority.source_event_sha256)).size !== 3
    || new Set(authorities.map((authority) => `${authority.session_id}:${authority.turn}`)).size !== 3
  ) {
    fail(
      "LOCAL_EDIT_READY_AUTHORITY_NOT_DISTINCT",
      "rights, human review and registration must be three distinct current authorities",
    );
  }
  exactKeys(proof.dedup, DEDUP_KEYS, "proof.dedup");
  for (const key of DEDUP_KEYS) {
    exactKeys(proof.dedup[key], DEDUP_RESULT_KEYS, `proof.dedup.${key}`);
    if (proof.dedup[key].status !== "CLEAR") {
      fail("LOCAL_EDIT_READY_HISTORY_DUPLICATE", `proof.dedup.${key} must be CLEAR`);
    }
    assertTrustedSha(proof.dedup[key].fingerprint_sha256, `proof.dedup.${key}.fingerprint_sha256`);
  }
  if (
    proof.dedup.exact_final_sha256.fingerprint_sha256 !== manifest.final_video.sha256
    || proof.dedup.edl_sha256.fingerprint_sha256 !== manifest.edit_plan.sha256
    || proof.dedup.manifest_identity_sha256.fingerprint_sha256 !== context.manifest.semanticSha256
  ) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", "dedup final, EDL or manifest identity binding drifted");
  }
  exactKeys(proof.history, TRUSTED_HISTORY_KEYS, "proof.history");
  assertTrustedSha(proof.history.scan_sha256, "proof.history.scan_sha256");
  assertTrustedSha(proof.history.claim_binding_sha256, "proof.history.claim_binding_sha256");
  if (
    typeof proof.history.claim_id !== "string"
    || !SAFE_ID.test(proof.history.claim_id)
    || proof.history.resources_held !== true
    || proof.history.denial_first !== true
  ) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", "history proof must bind held denial-first resources");
  }
  const expectedClaim = localEditReadyHistoryClaimIdentity(historyBindingMaterial(context, proof));
  if (
    proof.history.claim_id !== expectedClaim.claim_id
    || proof.history.claim_binding_sha256 !== expectedClaim.claim_binding_sha256
  ) {
    fail("LOCAL_EDIT_READY_PROOF_INVALID", "history claim identity binding drifted");
  }
  for (const key of [
    "platform_calls", "browser_or_cdp_actions", "model_calls", "database_reads",
    "ledger_reads", "ledger_writes", "external_writes",
  ]) {
    if (proof[key] !== 0) fail("LOCAL_EDIT_READY_PROOF_INVALID", `proof.${key} must be zero`);
  }
  return deepFreeze(proof);
}

function assertNoReadyOrCollision(index, manifestBinding) {
  const effectiveReady = [...index.parsed.latest.values()]
    .filter((record) => record.state === "READY")
    .map((record) => record.target_id)
    .sort();
  if (effectiveReady.length > 0) {
    fail(
      "LOCAL_EDIT_READY_EXISTING_TARGET",
      `effective READY targets require append-only retirement first: ${effectiveReady.join(",")}`,
    );
  }
  const manifest = manifestBinding.manifest;
  const targetId = `publish-target-${manifest.package_id}`;
  if (!SAFE_ID.test(targetId)) {
    fail("LOCAL_EDIT_READY_BINDING_MISMATCH", "derived target id exceeds the canonical identifier limit");
  }
  const collisionFields = {
    target_id: targetId,
    package_id: manifest.package_id,
    manifest_path: manifestBinding.manifestPath,
    manifest_digest: manifestBinding.semanticSha256,
    video_sha256: manifest.final_video.sha256,
    source_run_id: manifest.source_run_id,
  };
  const collisions = new Set();
  for (const record of index.parsed.records) {
    for (const [key, value] of Object.entries(collisionFields)) {
      if (record[key] === value) collisions.add(key);
    }
  }
  if (collisions.size > 0) {
    fail(
      "LOCAL_EDIT_READY_HISTORY_COLLISION",
      `target history collision requires an explicit successor policy: ${[...collisions].sort().join(",")}`,
    );
  }
  return targetId;
}

function assertCanonicalDirectory(root, relativePath, label) {
  const parts = relativePath.split("/");
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} unavailable: ${error.message}`);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} must contain only canonical directories`);
    }
  }
  if (!inside(root, current) || realpathSync(current) !== current) {
    fail("LOCAL_EDIT_READY_PATH_INVALID", `${label} escapes its canonical root`);
  }
  return current;
}

function buildHistoryClaim(context, proof) {
  return deepFreeze({
    schema_version: LOCAL_EDIT_READY_REGISTRAR_HISTORY_CLAIM_SCHEMA,
    status: "DENIAL_FIRST_DURABLE",
    claim_id: proof.history.claim_id,
    claim_binding_sha256: proof.history.claim_binding_sha256,
    history_scan_sha256: proof.history.scan_sha256,
    package_id: context.manifest.manifest.package_id,
    source_run_id: context.manifest.manifest.source_run_id,
    manifest_path: context.manifest.manifestPath,
    manifest_raw_sha256: context.manifest.rawSha256,
    manifest_semantic_sha256: context.manifest.semanticSha256,
    integrity_sha256: context.integrity.rawSha256,
    source_sha256: context.manifest.manifest.source_video.sha256,
    final_sha256: context.manifest.manifest.final_video.sha256,
    index_sha256_before: context.index.parsed.sha256,
    authority_store_head_sha256: proof.authority_store_head_sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    dedup: proof.dedup,
    verified_at: proof.verified_at,
    index_write_authorized: true,
    upload_authorized: false,
    publish_authorized: false,
  });
}

async function persistDenialFirstClaim(workspaceRoot, context, proof, markMutation) {
  const claimDirectoryRelative = posix.join(
    posix.dirname(LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH),
    LOCAL_EDIT_READY_REGISTRAR_HISTORY_DIRECTORY,
  );
  const claimDirectory = assertCanonicalDirectory(
    workspaceRoot,
    claimDirectoryRelative,
    "local-edit READY history claim directory",
  );
  const directoryBefore = lstatSync(claimDirectory);
  const directoryId = directoryIdentity(directoryBefore);
  const directoryHandle = await open(
    claimDirectory,
    noFollowFlags(fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0)),
  );
  const claim = buildHistoryClaim(context, proof);
  const raw = Buffer.from(`${canonicalLocalEditJson(claim, "local-edit READY history claim")}\n`, "utf8");
  if (raw.length > MAX_HISTORY_CLAIM_BYTES) {
    await directoryHandle.close();
    fail("LOCAL_EDIT_READY_HISTORY_CLAIM_INVALID", "history claim exceeds the fixed size limit");
  }
  const claimPath = join(claimDirectory, `${proof.history.claim_id}.json`);
  let handle;
  try {
    try {
      handle = await open(
        claimPath,
        noFollowFlags(fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL),
        0o600,
      );
    } catch (error) {
      if (error?.code === "EEXIST") {
        fail("LOCAL_EDIT_READY_HISTORY_CLAIM_EXISTS", "a denial-first history claim already exists");
      }
      throw error;
    }
    markMutation("HISTORY_CLAIM_CREATED");
    const created = await handle.stat();
    const identity = fileIdentity(created);
    const pathname = lstatSync(claimPath);
    if (
      !created.isFile()
      || created.nlink !== 1
      || created.size !== 0
      || (created.mode & 0o777) !== 0o600
      || !sameIdentity(identity, fileIdentity(pathname))
      || !sameIdentity(directoryId, directoryIdentity(await directoryHandle.stat()))
    ) {
      fail("LOCAL_EDIT_READY_HISTORY_CLAIM_INVALID", "history claim identity invalid after O_EXCL");
    }
    const write = await handle.write(raw, 0, raw.length, 0);
    if (write.bytesWritten !== raw.length) {
      fail("LOCAL_EDIT_READY_HISTORY_CLAIM_SHORT_WRITE", "history claim write was short");
    }
    await handle.sync();
    await directoryHandle.sync();
    markMutation("HISTORY_CLAIM_DURABLE");
    const assertEndCas = async () => {
      const held = await handle.stat();
      const currentPath = lstatSync(claimPath);
      if (
        held.nlink !== 1
        || currentPath.nlink !== 1
        || held.size !== raw.length
        || currentPath.size !== raw.length
        || !sameIdentity(identity, fileIdentity(held))
        || !sameIdentity(identity, fileIdentity(currentPath))
        || !sameIdentity(directoryId, directoryIdentity(await directoryHandle.stat()))
        || !sameIdentity(directoryId, directoryIdentity(lstatSync(claimDirectory)))
        || realpathSync(claimDirectory) !== claimDirectory
      ) {
        fail("LOCAL_EDIT_READY_HISTORY_CLAIM_DRIFT", "history claim identity drifted");
      }
      const reread = await readHeld(
        handle,
        raw.length,
        "local-edit READY history claim",
        MAX_HISTORY_CLAIM_BYTES,
      );
      if (!reread.equals(raw)) fail("LOCAL_EDIT_READY_HISTORY_CLAIM_DRIFT", "history claim bytes drifted");
      return true;
    };
    await assertEndCas();
    return Object.freeze({
      claim,
      raw,
      sha256: sha256(raw),
      claimPath,
      assertEndCas,
      async close() {
        let first;
        try {
          await handle.close();
        } catch (error) {
          first = error;
        }
        try {
          await directoryHandle.close();
        } catch (error) {
          if (first === undefined) first = error;
        }
        if (first !== undefined) throw first;
      },
    });
  } catch (error) {
    await handle?.close().catch(() => {});
    await directoryHandle.close().catch(() => {});
    throw error;
  }
}

function registrarResultBase({ injectedRegistrationProofValidated = false } = {}) {
  return {
    source_only: true,
    runtime_registered: false,
    registration_authority_verified: false,
    registration_authority_proof_validated_within_injected_tcb:
      injectedRegistrationProofValidated,
    trusted_verifier_branding_verified: false,
    platform_calls: 0,
    browser_or_cdp_actions: 0,
    model_calls: 0,
    database_reads: 0,
    ledger_reads: 0,
    ledger_writes: 0,
    upload_authorized: false,
    publish_authorized: false,
    production_adopted: false,
    external_writes: 0,
  };
}

function terminalRegistrarError(code, message, cause, status, retained, stage) {
  const terminal = new LocalEditReadyRegistrarError(code, message);
  Object.defineProperties(terminal, {
    cause: { value: cause, enumerable: false },
    causeCode: { value: cause?.code ?? "UNKNOWN", enumerable: true },
    retrySafe: { value: false, enumerable: true },
    lockFenceRetained: { value: retained, enumerable: true },
    lockFenceStatus: { value: status, enumerable: true },
    ...(stage === undefined ? {} : { mutationStage: { value: stage, enumerable: true } }),
  });
  return terminal;
}

async function closeRegistrarResources(resources) {
  let first;
  for (const resource of resources) {
    if (resource === undefined || resource === null) continue;
    try {
      await resource.close();
    } catch (error) {
      if (first === undefined) first = error;
    }
  }
  if (first !== undefined) throw first;
}

function validateRegistrarFactoryOptions(options) {
  exactDataKeys(options, ["workspaceRoot", "trustedVerifier", "clock"], "registrar options");
  assertRootSyntax(options.workspaceRoot, "workspaceRoot");
  exactDataKeys(options.trustedVerifier, ["verifyCandidate"], "trustedVerifier");
  if (typeof options.trustedVerifier.verifyCandidate !== "function") {
    fail("LOCAL_EDIT_READY_INPUT_INVALID", "trustedVerifier.verifyCandidate is required");
  }
  if (typeof options.clock !== "function") fail("LOCAL_EDIT_READY_INPUT_INVALID", "clock is required");
  return Object.freeze({
    workspaceRoot: options.workspaceRoot,
    verifyCandidate: options.trustedVerifier.verifyCandidate.bind(options.trustedVerifier),
    clock: options.clock,
  });
}

function sourceOnlyPreviewSha256(context) {
  return localEditCanonicalSha256({
    schema_version: "baishang-local-edit-ready-source-only-preview-binding.v1",
    registrar_contract_sha256: LOCAL_EDIT_READY_REGISTRAR_CONTRACT_SHA256,
    threat_boundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    manifest_path: context.manifest.manifestPath,
    manifest_raw_sha256: context.manifest.rawSha256,
    manifest_semantic_sha256: context.manifest.semanticSha256,
    package_id: context.manifest.manifest.package_id,
    source_run_id: context.manifest.manifest.source_run_id,
    source_sha256: context.manifest.manifest.source_video.sha256,
    clean_sha256: context.manifest.manifest.clean_video.sha256,
    final_sha256: context.manifest.manifest.final_video.sha256,
    integrity_sha256: context.integrity.rawSha256,
    index_sha256_before: context.index.parsed.sha256,
  }, "local-edit source-only READY preview binding");
}

export function createLocalEditReadyRegistrar(options) {
  const configured = validateRegistrarFactoryOptions(options);
  const workspaceRootSyntax = configured.workspaceRoot;
  let lastClockMs = -1;
  const readRegistrarClock = () => {
    const value = readClock(configured.clock);
    if (value < lastClockMs) {
      fail("LOCAL_EDIT_READY_CLOCK_ROLLBACK", "clock moved backwards during registrar use");
    }
    lastClockMs = value;
    return value;
  };

  const openContext = async ({ manifestPath, writable }) => {
    const workspaceRoot = canonicalRoot(workspaceRootSyntax, "workspaceRoot");
    const nowMs = readRegistrarClock();
    const manifest = await openLocalEditCanonicalManifest(
      workspaceRoot,
      assertManifestPath(manifestPath),
    );
    let integrity;
    let index;
    try {
      assertLocalEditPublishManifest(manifest.manifest);
      if (manifest.manifest.package_id !== manifestPath.split("/")[1]) {
        fail("LOCAL_EDIT_READY_BINDING_MISMATCH", "manifest package id does not match its canonical directory");
      }
      integrity = await openHeldIntegrity(workspaceRoot, manifest, nowMs);
      index = await openIndexBinding(workspaceRoot, { writable });
      await manifest.assertEndCas();
      await integrity.assertEndCas(nowMs);
      await index.assert();
      return { workspaceRoot, nowMs, manifest, integrity, index };
    } catch (error) {
      await closeRegistrarResources([index?.handle, integrity, manifest]).catch(() => {});
      throw error;
    }
  };

  const preview = async (args) => {
    exactDataKeys(args, ["manifestPath"], "preview arguments");
    const context = await openContext({ manifestPath: args.manifestPath, writable: false });
    try {
      assertNoReadyOrCollision(context.index, context.manifest);
      const previewSha256 = sourceOnlyPreviewSha256(context);
      return deepFreeze({
        schema_version: LOCAL_EDIT_READY_REGISTRAR_PREVIEW_SCHEMA,
        status: "BLOCKED_HOST_ADOPTION_REQUIRED",
        authoritative: false,
        append_allowed: false,
        requested_platforms: [...LOCAL_EDIT_PLATFORMS],
        manifest_path: context.manifest.manifestPath,
        manifest_raw_sha256: context.manifest.rawSha256,
        manifest_semantic_sha256: context.manifest.semanticSha256,
        integrity_path: context.integrity.relativePath,
        expected_integrity_sha256: context.integrity.rawSha256,
        preview_sha256: previewSha256,
        index_path: LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
        expected_index_sha256: context.index.parsed.sha256,
        expected_authority_head_required: true,
        write_performed: false,
        ...registrarResultBase(),
      });
    } finally {
      await closeRegistrarResources([context.index.handle, context.integrity, context.manifest]);
    }
  };

  const append = async (args, runtime = {}) => {
    exactDataKeys(
      args,
      [
        "manifestPath",
        "expectedIndexSha256",
        "expectedIntegritySha256",
        "expectedAuthorityHeadSha256",
      ],
      "append arguments",
    );
    assertManifestPath(args.manifestPath);
    assertSha256(args.expectedIndexSha256, "expectedIndexSha256");
    assertSha256(args.expectedIntegritySha256, "expectedIntegritySha256");
    assertSha256(args.expectedAuthorityHeadSha256, "expectedAuthorityHeadSha256");
    if (!isRecord(runtime) || Object.keys(runtime).some((key) => key !== "signal")) {
      fail("LOCAL_EDIT_READY_INPUT_INVALID", "append runtime options are invalid");
    }
    const signal = runtime.signal ?? new AbortController().signal;
    if (!(signal instanceof AbortSignal)) fail("LOCAL_EDIT_READY_INPUT_INVALID", "signal must be AbortSignal");
    if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted before lock creation");

    const workspaceRoot = canonicalRoot(workspaceRootSyntax, "workspaceRoot");
    let lock;
    let context;
    let historyClaim;
    let mutationStarted = false;
    let mutationStage = "NONE";
    let lockReleased = false;
    let lockReleaseAttempted = false;
    let commitCalls = 0;
    let commitSettled = false;
    let commitResult;
    let commitPromise;
    let verifierWindowOpen = true;
    let protocolError;

    const markMutation = (stage) => {
      mutationStarted = true;
      mutationStage = stage;
    };

    const performCommit = async (inputProof) => {
      const proofNow = readRegistrarClock();
      const proof = validateTrustedProof(
        inputProof,
        context,
        args.expectedAuthorityHeadSha256,
        proofNow,
      );
      if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted before denial-first claim");
      await assertLock(lock, "pre-history-claim");
      await context.manifest.assertEndCas();
      await context.integrity.assertEndCas(proofNow);
      await context.index.assert(context.index.raw);
      const targetId = assertNoReadyOrCollision(context.index, context.manifest);

      historyClaim = await persistDenialFirstClaim(
        workspaceRoot,
        context,
        proof,
        markMutation,
      );
      await historyClaim.assertEndCas();
      await assertLock(lock, "post-history-claim");
      const afterClaimNow = readRegistrarClock();
      validateTrustedProof(proof, context, args.expectedAuthorityHeadSha256, afterClaimNow);
      await context.manifest.assertEndCas();
      await context.integrity.assertEndCas(afterClaimNow);
      await context.index.assert(context.index.raw);
      if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted after durable history claim");

      const record = validateRecord({
        schema_version: "publish-target.v1",
        target_id: targetId,
        sequence: 1,
        state: "READY",
        package_id: context.manifest.manifest.package_id,
        manifest_path: context.manifest.manifestPath,
        manifest_digest: context.manifest.semanticSha256,
        video_sha256: context.manifest.manifest.final_video.sha256,
        source_run_id: context.manifest.manifest.source_run_id,
        supersedes_target_id: null,
        recorded_at: new Date(afterClaimNow).toISOString(),
        reason_code: `${LOCAL_EDIT_READY_REGISTRAR_REASON_PREFIX}${sourceOnlyPreviewSha256(context).toUpperCase()}`,
      }, "local-edit READY record");
      const line = Buffer.from(`${canonicalLocalEditJson(record, "local-edit READY record")}\n`, "utf8");
      if (line.length > MAX_RECORD_BYTES) {
        fail("LOCAL_EDIT_READY_RECORD_TOO_LARGE", "READY record exceeds the fixed append limit");
      }
      const prospective = Buffer.concat([context.index.raw, line]);
      parseIndexBytes(prospective);
      await assertLock(lock, "last-prewrite");
      await historyClaim.assertEndCas();
      await context.manifest.assertEndCas();
      await context.integrity.assertEndCas(afterClaimNow);
      await context.index.assert(context.index.raw);
      if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted at index mutation fence");

      markMutation("INDEX_APPEND_STARTED");
      const write = await context.index.handle.write(line, 0, line.length, null);
      if (write.bytesWritten !== line.length) {
        fail("LOCAL_EDIT_READY_APPEND_SHORT_WRITE", "publish target index append was short");
      }
      await context.index.handle.sync();
      await lock.parentHandle.sync();
      markMutation("INDEX_APPEND_DURABLE");
      const after = await context.index.assert(prospective);
      parseIndexBytes(after);
      await historyClaim.assertEndCas();
      await assertLock(lock, "post-append");
      const endNow = readRegistrarClock();
      validateTrustedProof(proof, context, args.expectedAuthorityHeadSha256, endNow);
      await context.manifest.assertEndCas();
      await context.integrity.assertEndCas(endNow);
      await context.index.assert(prospective);
      await historyClaim.assertEndCas();
      if (signal.aborted) fail("LOCAL_EDIT_READY_ABORTED", "append aborted after durable index mutation");

      return deepFreeze({
        schema_version: LOCAL_EDIT_READY_REGISTRAR_RESULT_SCHEMA,
        status: "APPENDED_LOCAL_READY_ONLY",
        record,
        record_sha256: localEditCanonicalSha256(record, "local-edit READY record"),
        index_path: LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
        index_sha256_before: context.index.parsed.sha256,
        index_sha256_after: sha256(after),
        integrity_sha256: context.integrity.rawSha256,
        preview_sha256: sourceOnlyPreviewSha256(context),
        authority_store_head_sha256: proof.authority_store_head_sha256,
        history_claim_id: historyClaim.claim.claim_id,
        history_claim_sha256: historyClaim.sha256,
        history_claim_status: "DENIAL_FIRST_DURABLE",
        verifier_commit_calls: 1,
        write_performed: true,
        ready_registration_performed: true,
        retry_safe: false,
        threat_boundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
        ...registrarResultBase({ injectedRegistrationProofValidated: true }),
      });
    };

    const commit = (proof) => {
      if (!verifierWindowOpen || commitCalls !== 0) {
        protocolError = new LocalEditReadyRegistrarError(
          "LOCAL_EDIT_READY_VERIFIER_PROTOCOL_INVALID",
          "trusted verifier must call commit exactly once inside its held-resource window",
        );
        return Promise.reject(protocolError);
      }
      commitCalls += 1;
      commitPromise = performCommit(proof).then((value) => {
        commitResult = value;
        return value;
      }).finally(() => {
        commitSettled = true;
      });
      return commitPromise;
    };

    let primaryError;
    try {
      lock = await acquireLock(workspaceRoot);
      await assertLock(lock, "post-acquire");
      context = await openContext({ manifestPath: args.manifestPath, writable: true });
      if (
        context.index.parsed.sha256 !== args.expectedIndexSha256
        || context.integrity.rawSha256 !== args.expectedIntegritySha256
      ) {
        fail("LOCAL_EDIT_READY_CAS_MISMATCH", "index or integrity expected SHA changed before verifier");
      }
      assertNoReadyOrCollision(context.index, context.manifest);
      const request = deepFreeze({
        schema_version: "baishang-local-edit-ready-verifier-request.v1",
        profile: "HUMAN_REAL_FOOTAGE_EDIT",
        manifest_path: context.manifest.manifestPath,
        manifest: context.manifest.manifest,
        manifest_raw_sha256: context.manifest.rawSha256,
        manifest_semantic_sha256: context.manifest.semanticSha256,
        integrity_path: context.integrity.relativePath,
        integrity: context.integrity.value,
        integrity_sha256: context.integrity.rawSha256,
        index_path: LOCAL_EDIT_READY_REGISTRAR_INDEX_PATH,
        index_sha256: context.index.parsed.sha256,
        expected_authority_head_sha256: args.expectedAuthorityHeadSha256,
        requested_platforms: [...LOCAL_EDIT_PLATFORMS],
        upload_authorized: false,
        publish_authorized: false,
      });
      let verifierResult;
      try {
        verifierResult = await configured.verifyCandidate(request, commit);
      } finally {
        verifierWindowOpen = false;
      }
      if (commitPromise !== undefined && !commitSettled) {
        protocolError = new LocalEditReadyRegistrarError(
          "LOCAL_EDIT_READY_VERIFIER_PROTOCOL_INVALID",
          "trusted verifier returned before its commit settled",
        );
        await commitPromise.catch(() => {});
      }
      if (protocolError !== undefined) throw protocolError;
      if (commitCalls !== 1 || commitResult === undefined || verifierResult !== commitResult) {
        fail(
          "LOCAL_EDIT_READY_VERIFIER_PROTOCOL_INVALID",
          "trusted verifier must return the exact result of exactly one awaited commit",
        );
      }

      await closeRegistrarResources([
        historyClaim,
        context.index.handle,
        context.integrity,
        context.manifest,
      ]);
      historyClaim = undefined;
      context = undefined;
      lockReleaseAttempted = true;
      await releaseLock(lock);
      lockReleased = true;
      try {
        await closeReleasedLocalEditReadyRegistrarLock(lock, commitResult, mutationStage);
        lock = undefined;
      } catch (error) {
        lock = undefined;
        throw error;
      }
      return commitResult;
    } catch (error) {
      if (commitPromise !== undefined && !commitSettled) await commitPromise.catch(() => {});
      primaryError = error;
      const releaseFenceUncertain = lockReleaseAttempted && !lockReleased;
      let mutationFenceRetained = null;
      let mutationFenceStatus = "UNKNOWN_AFTER_MUTATION_REQUIRES_EXACT_RECONCILIATION";
      if (mutationStarted) {
        if (lockReleased) {
          mutationFenceRetained = false;
          mutationFenceStatus = "ABSENT_VERIFIED_AFTER_COMMIT";
        } else if (releaseFenceUncertain) {
          mutationFenceStatus = "UNKNOWN_AFTER_RELEASE_ATTEMPT_REQUIRES_EXACT_RECONCILIATION";
        } else if (lock !== undefined) {
          try {
            await assertLock(lock, "terminal-receipt-readonly-reassert");
            mutationFenceRetained = true;
            mutationFenceStatus = "RETAINED_WITHIN_TRUSTED_COOPERATIVE_PLUGIN_TCB";
          } catch {
            mutationFenceStatus = "UNKNOWN_AFTER_MUTATION_REQUIRES_EXACT_RECONCILIATION";
          }
        }
      }
      if (
        mutationStarted
        && error?.code !== "LOCAL_EDIT_READY_MUTATION_UNCERTAIN_TERMINAL"
        && error?.code !== "LOCAL_EDIT_READY_COMMITTED_CLEANUP_TERMINAL"
      ) {
        primaryError = terminalRegistrarError(
          "LOCAL_EDIT_READY_MUTATION_UNCERTAIN_TERMINAL",
          "a denial-first or READY mutation began; exact claim/index reread is required and automatic retry is forbidden",
          error,
          mutationFenceStatus,
          mutationFenceRetained,
          mutationStage,
        );
      }
      try {
        await closeRegistrarResources([
          historyClaim,
          context?.index?.handle,
          context?.integrity,
          context?.manifest,
        ]);
      } catch (closeError) {
        if (mutationStarted) {
          primaryError = terminalRegistrarError(
            "LOCAL_EDIT_READY_MUTATION_UNCERTAIN_TERMINAL",
            "mutation resources could not be closed; lock fence is retained",
            closeError,
            mutationFenceStatus,
            mutationFenceRetained,
            mutationStage,
          );
        }
      }
      if (lock !== undefined && !mutationStarted && !lockReleased) {
        try {
          await releaseLock(lock);
          lockReleased = true;
        } catch (releaseError) {
          primaryError = terminalRegistrarError(
            "LOCAL_EDIT_READY_LOCK_FENCE_UNCERTAIN_TERMINAL",
            "pre-mutation lock cleanup is uncertain; automatic retry is forbidden",
            releaseError,
            "UNKNOWN_AFTER_RELEASE_ATTEMPT_REQUIRES_EXACT_RECONCILIATION",
            null,
          );
        }
      }
      if (lock !== undefined) await closeLock(lock).catch(() => {});
      throw primaryError;
    }
  };

  return Object.freeze({
    contractSha256: LOCAL_EDIT_READY_REGISTRAR_CONTRACT_SHA256,
    threatBoundary: LOCAL_EDIT_READY_REGISTRAR_THREAT_BOUNDARY,
    preview,
    append,
  });
}

export function createDefaultLocalEditReadyRegistrar(options) {
  return createLocalEditReadyRegistrar(options);
}
