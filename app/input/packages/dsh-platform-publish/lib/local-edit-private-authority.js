import { createHash, randomBytes } from "node:crypto";
import {
  constants as fsConstants,
  lstatSync,
  realpathSync,
} from "node:fs";
import { open, unlink } from "node:fs/promises";
import {
  isAbsolute,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_SCHEMA,
  LOCAL_EDIT_RIGHTS_AUTHORITY_SCHEMA,
} from "./local-edit-authority.js";
import {
  LOCAL_EDIT_ASSET_PATHS,
  LOCAL_EDIT_COVER_PATHS,
  LOCAL_EDIT_MANIFEST_FILENAME,
  LOCAL_EDIT_PLATFORM_COPY_PATHS,
  LOCAL_EDIT_PLATFORMS,
} from "./local-edit-contracts.js";
import {
  LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES,
  LOCAL_EDIT_FIXED_MEDIA_ROLE_MAXIMUM_BYTES,
} from "./local-edit-fixed-media-provider.js";
import {
  LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS,
  LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
  LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_TTL_MS,
  LOCAL_EDIT_RIGHTS_AUTHORITY_TTL_MS,
  createLocalEditHostEventCandidateParser,
} from "./local-edit-host-authority.js";
import { openLocalEditCanonicalManifest } from "./local-edit-host-dispatch.js";
import {
  canonicalLocalEditJson,
  localEditCanonicalSha256,
  parseDuplicateSafeJson,
} from "./local-edit-secure-json.js";

export const LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME = "platform_local_edit_authority_capture";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_FILENAME = "local-edit-authorities.v1.jsonl";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_ENTRY_SCHEMA =
  "baishang-local-edit-private-authority-store-entry.v1";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_RECEIPT_SCHEMA =
  "baishang-local-edit-private-authority-capture-receipt.v1";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_SCHEMA =
  "baishang-local-edit-private-authority-bundle.v1";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_STATUS =
  "VERIFIED_PRIVATE_AUTHORITY_BUNDLE";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_GENESIS_SHA256 = "0".repeat(64);
export const LOCAL_EDIT_PRIVATE_AUTHORITY_BOUNDARY =
  "AUTHORITATIVE_WITHIN_DSH_TRUSTED_PLUGIN_TCB";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_THREAT_BOUNDARY =
  "NO_RESISTANCE_CLAIM_AGAINST_MALICIOUS_TRUSTED_SAME_PROCESS_PLUGIN";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_LOCAL_PROCESS_BOUNDARY =
  "TRUSTED_LOCAL_USER_PROCESS_TCB_NO_CONCURRENT_SAME_UID_ADVERSARY";
export const LOCAL_EDIT_PRIVATE_AUTHORITY_CONTRACT = Object.freeze({
  schema_version: "baishang-local-edit-private-authority-contract.v1",
  authority_boundary: LOCAL_EDIT_PRIVATE_AUTHORITY_BOUNDARY,
  threat_boundary: LOCAL_EDIT_PRIVATE_AUTHORITY_THREAT_BOUNDARY,
  local_process_boundary: LOCAL_EDIT_PRIVATE_AUTHORITY_LOCAL_PROCESS_BOUNDARY,
  origin_gate:
    "PRIVATE_TOOLS_EXECUTE_AROUND_GATE_EXACT_EXEC_IDENTITY_CURRENT_INITIATOR_AND_LIVE_REGISTRIES",
  lineage:
    "ROOT_TOP_LEVEL_NEW_MEDIA_CURRENT_OPEN_TURN_STEP_UNRESOLVED_EXACT_TOOL_CALL_NAME_AND_ARGUMENTS",
  file_closure:
    "MANIFEST_PLUS_17_UNIQUE_HELD_REGULAR_FILES_CANONICAL_NLINK_1_SHA256_END_CAS",
  persistence:
    "PRIVATE_APPEND_ONLY_DENIAL_ONLY_EXPECTED_HEAD_CAS_LOCK_FSYNC_DIRECTORY_FSYNC_READBACK",
  store_root_separation:
    "CONFIGURED_CANONICAL_PATH_TREES_LEXICALLY_DISJOINT_WITH_FIRST_IO_IDENTITY_FENCES_NOT_PHYSICAL_DOMAIN_PROOF",
  uncertainty_fence:
    "ANY_LOCK_PATH_MEANS_STORE_WIDE_UNCERTAINTY_AND_FUTURE_CONSUMERS_MUST_REJECT_ALL_ENTRIES",
  outward_result_atomicity:
    "DURABLE_STORE_AND_RETAINED_LOCK_FENCE_ARE_AUTHORITATIVE_LATE_TOOLRUNTIME_ABORT_MAY_HIDE_A_RETURNED_RECEIPT",
  distinct_authorities:
    "RIGHTS_AND_HUMAN_FINAL_REVIEW_REQUIRE_DISTINCT_DIRECT_HUMAN_EVENTS_AND_TURNS",
  catalog_visibility:
    "ALPHA1_AGENT_CREATED_COMPOSEFROM_SIBLING_ELIGIBLE_ROOT_EXACT_SCOPE_ONLY_ANOMALOUS_ANCESTRY_MASKED_CREATION_FAILURE_VETOES_AGENT",
  host_origin_claim_scope: "TRUSTED_PLUGIN_TCB_LINEAGE_BOUND_NOT_ABSOLUTE_AUTHENTICATION",
  presentation_requirement:
    "NATIVE_DIRECT_ROOT_ONLY_CODE_MODE_NESTED_DISPATCH_IS_REJECTED",
  ready_registration: false,
  upload_authorized: false,
  publish_authorized: false,
});
export const LOCAL_EDIT_PRIVATE_AUTHORITY_EXPORTER_SHA256 = localEditCanonicalSha256(
  LOCAL_EDIT_PRIVATE_AUTHORITY_CONTRACT,
  "private authority contract",
);

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_PATH_COMPONENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const STORE_MAX_BYTES = 32 * 1024 * 1024;
const STORE_MAX_RECORDS = 10_000;
const HASH_CHUNK_BYTES = 1024 * 1024;
export const LOCAL_EDIT_PRIVATE_AUTHORITY_INELIGIBLE_CATALOG_GUARD_REASON =
  "LOCAL_EDIT_PRIVATE_AUTHORITY_INELIGIBLE_CATALOG_MASKED";
const INSTALL_OPTION_KEYS = new Set([
  "workspaceRoot",
  "storeRoot",
  "trustedSourceRoot",
  "clock",
]);
const storeInstances = new WeakSet();

export class LocalEditPrivateAuthorityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditPrivateAuthorityError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditPrivateAuthorityError(code, message);
}

function attachCleanupCause(primary, cleanup) {
  if (
    primary !== null
    && (typeof primary === "object" || typeof primary === "function")
  ) {
    try {
      Object.defineProperty(primary, "cleanupCause", {
        value: cleanup,
        configurable: true,
        enumerable: false,
      });
    } catch {
      // Preserve the callback's original thrown value even when it is frozen.
    }
  }
  return primary;
}

function bundleLeaseCleanupFailure(cleanup, scope = "store") {
  const error = new LocalEditPrivateAuthorityError(
    "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_LEASE_CLEANUP_FAILED",
    `${scope} stable-bundle callback completed but lease cleanup failed; retry safety is unknown`,
  );
  Object.defineProperties(error, {
    cause: { value: cleanup, enumerable: false },
    cleanupCause: { value: cleanup, enumerable: false },
    causeCode: { value: cleanup?.code ?? "UNKNOWN", enumerable: true },
    retrySafe: { value: false, enumerable: true },
    cleanupFailed: { value: true, enumerable: true },
  });
  return error;
}

/** @internal Error-fidelity primitive shared by the store and owner lease scopes. */
export async function settleLocalEditPrivateAuthorityBundleLease({
  operation,
  cleanup,
  scope = "store",
}) {
  if (
    typeof operation !== "function"
    || typeof cleanup !== "function"
    || !["store", "owner"].includes(scope)
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OPTIONS_INVALID",
      "bundle lease settlement requires operation, cleanup and a known scope",
    );
  }
  let operationSucceeded = false;
  let operationResult;
  let primaryError;
  try {
    operationResult = await operation();
    operationSucceeded = true;
  } catch (error) {
    primaryError = error;
  }
  let cleanupError;
  try {
    await cleanup();
  } catch (error) {
    cleanupError = error;
  }
  if (!operationSucceeded) {
    if (cleanupError !== undefined) attachCleanupCause(primaryError, cleanupError);
    throw primaryError;
  }
  if (cleanupError !== undefined) throw bundleLeaseCleanupFailure(cleanupError, scope);
  return operationResult;
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", `${label} must be an object`);
  const keys = Object.keys(value);
  if (keys.length !== expected.length || !expected.every((key) => keys.includes(key))) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", `${label} keys must be exact`);
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", `${label} must be a lowercase SHA-256`);
  }
}

function canonicalAbsolutePath(value, label) {
  if (
    typeof value !== "string"
    || !isAbsolute(value)
    || value.includes("\0")
    || resolve(value) !== value
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_PATH_INVALID", `${label} must be one canonical absolute path`);
  }
  return value;
}

function assertContained(root, child, label, { allowSame = false } = {}) {
  const rel = relative(root, child);
  if (
    (!allowSame && rel.length === 0)
    || rel === ".."
    || rel.startsWith(`..${sep}`)
    || isAbsolute(rel)
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_PATH_INVALID", `${label} escapes its trusted root`);
  }
}

function pathsOverlap(left, right) {
  const leftToRight = relative(left, right);
  const rightToLeft = relative(right, left);
  const isContained = (value) => (
    value.length === 0
    || (value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value))
  );
  return isContained(leftToRight) || isContained(rightToLeft);
}

function assertManifestPath(value) {
  if (
    typeof value !== "string"
    || value.includes("\0")
    || value.includes("\\")
    || isAbsolute(value)
    || posix.normalize(value) !== value
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_PATH_INVALID", "manifestPath must be canonical relative POSIX");
  }
  const parts = value.split("/");
  if (
    parts.length !== 3
    || parts[0] !== "packages"
    || parts.at(-1) !== LOCAL_EDIT_MANIFEST_FILENAME
    || parts.some((part) => !SAFE_PATH_COMPONENT.test(part) || part === "." || part === "..")
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_PATH_INVALID",
      `manifestPath must equal packages/<package_id>/${LOCAL_EDIT_MANIFEST_FILENAME}`,
    );
  }
  return { value, packageDirectoryName: parts[1] };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fileIdentity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    nlink: info.nlink,
    uid: info.uid,
    gid: info.gid,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
  };
}

function permissionBits(info) {
  return info.mode & 0o777;
}

function processUid() {
  if (typeof process.getuid !== "function") {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_UNSUPPORTED", "POSIX uid support is required");
  }
  return process.getuid();
}

function assertPrivateDirectory(info, label) {
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== processUid() || permissionBits(info) !== 0o700) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID",
      `${label} must be owned by the current uid with exact mode 0700`,
    );
  }
}

function assertPrivateFile(info, label, code = "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID") {
  if (
    !info.isFile()
    || info.isSymbolicLink()
    || info.nlink !== 1
    || info.uid !== processUid()
    || permissionBits(info) !== 0o600
  ) {
    fail(code, `${label} must be current-uid, exact mode 0600, regular and nlink=1`);
  }
}

function directoryIdentity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    uid: info.uid,
    gid: info.gid,
  };
}

function sameIdentity(left, right) {
  return Object.keys(left).every((key) => left[key] === right[key]);
}

function noFollowFlags(flags) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return flags | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function directoryFlags() {
  if (!Number.isInteger(fsConstants.O_DIRECTORY)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_UNSUPPORTED", "O_DIRECTORY is required");
  }
  return noFollowFlags(fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
}

async function readHandleFully(handle, size, label) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead < 1) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", `${label} truncated while held`);
    }
    offset += bytesRead;
  }
  return bytes;
}

async function digestHandle(handle, size, label) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(HASH_CHUNK_BYTES, Math.max(1, size)));
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, size - offset),
      offset,
    );
    if (bytesRead < 1) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", `${label} truncated while hashed`);
    }
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

async function openHeldFile(path, expectedSha256, maximumBytes, label) {
  canonicalAbsolutePath(path, label);
  assertSha256(expectedSha256, `${label}.sha256`);
  let before;
  let canonical;
  try {
    before = lstatSync(path);
    canonical = realpathSync(path);
  } catch (error) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_INVALID", `${label} is unavailable: ${error.message}`);
  }
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.nlink !== 1
    || before.size < 1
    || before.size > maximumBytes
    || canonical !== path
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_INVALID",
      `${label} must be one canonical bounded non-hardlinked regular file`,
    );
  }
  const handle = await open(path, noFollowFlags(fsConstants.O_RDONLY));
  try {
    const held = await handle.stat();
    const identity = fileIdentity(held);
    if (
      !held.isFile()
      || held.nlink !== 1
      || !sameIdentity(fileIdentity(before), identity)
    ) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", `${label} changed while opened`);
    }
    const observedSha256 = await digestHandle(handle, held.size, label);
    const pathname = lstatSync(path);
    const afterDigest = await handle.stat();
    if (
      pathname.nlink !== 1
      || afterDigest.nlink !== 1
      || !sameIdentity(identity, fileIdentity(pathname))
      || !sameIdentity(identity, fileIdentity(afterDigest))
      || observedSha256 !== expectedSha256
    ) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", `${label} SHA or identity drifted`);
    }
    let closed = false;
    return Object.freeze({
      role: label,
      path,
      fd: handle.fd,
      size: held.size,
      sha256: observedSha256,
      identity,
      async assertEndCas() {
        if (closed) fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_CLOSED", `${label} binding is closed`);
        let currentPathname;
        let currentCanonical;
        try {
          currentPathname = lstatSync(path);
          currentCanonical = realpathSync(path);
        } catch (error) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", `${label} pathname vanished: ${error.message}`);
        }
        const heldBefore = await handle.stat();
        const currentSha256 = await digestHandle(handle, held.size, label);
        const heldAfter = await handle.stat();
        if (
          currentCanonical !== path
          || currentPathname.nlink !== 1
          || heldBefore.nlink !== 1
          || heldAfter.nlink !== 1
          || !sameIdentity(identity, fileIdentity(currentPathname))
          || !sameIdentity(identity, fileIdentity(heldBefore))
          || !sameIdentity(identity, fileIdentity(heldAfter))
          || currentSha256 !== observedSha256
        ) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", `${label} failed END CAS`);
        }
      },
      async close() {
        if (!closed) {
          closed = true;
          await handle.close();
        }
      },
    });
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function manifestRoleAssets(manifest, packageDirectory) {
  return {
    source: {
      path: manifest.source_video.path,
      sha256: manifest.source_video.sha256,
      declaredSize: manifest.source_video.size,
    },
    clean: { path: resolve(packageDirectory, manifest.clean_video.path), sha256: manifest.clean_video.sha256 },
    final: { path: resolve(packageDirectory, manifest.final_video.path), sha256: manifest.final_video.sha256 },
    content_manifest: {
      path: resolve(packageDirectory, manifest.content_manifest.path),
      sha256: manifest.content_manifest.sha256,
    },
    edit_plan: { path: resolve(packageDirectory, manifest.edit_plan.path), sha256: manifest.edit_plan.sha256 },
    checksum_manifest: {
      path: resolve(packageDirectory, manifest.checksum_manifest.path),
      sha256: manifest.checksum_manifest.sha256,
    },
    ffprobe: { path: resolve(packageDirectory, manifest.ffprobe.path), sha256: manifest.ffprobe.sha256 },
    packaging_qc: {
      path: resolve(packageDirectory, manifest.packaging_qc.path),
      sha256: manifest.packaging_qc.sha256,
    },
    machine_qc: {
      path: resolve(packageDirectory, manifest.machine_qc.path),
      sha256: manifest.machine_qc.sha256,
    },
    visual_evidence: {
      path: resolve(packageDirectory, manifest.visual_evidence.path),
      sha256: manifest.visual_evidence.sha256,
    },
    human_final_review: {
      path: resolve(packageDirectory, manifest.human_final_review.path),
      sha256: manifest.human_final_review.sha256,
    },
    rights_attestation: {
      path: resolve(packageDirectory, manifest.rights_attestation.path),
      sha256: manifest.rights_attestation.sha256,
    },
    source_edit_lineage: {
      path: resolve(packageDirectory, manifest.source_edit_lineage.path),
      sha256: manifest.source_edit_lineage.sha256,
    },
    platform_copy_douyin: {
      path: resolve(packageDirectory, manifest.platform_copy.douyin.path),
      sha256: manifest.platform_copy.douyin.sha256,
    },
    platform_copy_wechat_channels: {
      path: resolve(packageDirectory, manifest.platform_copy.wechat_channels.path),
      sha256: manifest.platform_copy.wechat_channels.sha256,
    },
    cover_portrait_3_4: {
      path: resolve(packageDirectory, manifest.covers.portrait_3_4.path),
      sha256: manifest.covers.portrait_3_4.sha256,
    },
    cover_landscape_4_3: {
      path: resolve(packageDirectory, manifest.covers.landscape_4_3.path),
      sha256: manifest.covers.landscape_4_3.sha256,
    },
  };
}

function assertRolePathContract(manifest) {
  const rolePaths = {
    clean: LOCAL_EDIT_ASSET_PATHS.clean_video,
    final: LOCAL_EDIT_ASSET_PATHS.final_video,
    content_manifest: LOCAL_EDIT_ASSET_PATHS.content_manifest,
    edit_plan: LOCAL_EDIT_ASSET_PATHS.edit_plan,
    checksum_manifest: LOCAL_EDIT_ASSET_PATHS.checksum_manifest,
    ffprobe: LOCAL_EDIT_ASSET_PATHS.ffprobe,
    packaging_qc: LOCAL_EDIT_ASSET_PATHS.packaging_qc,
    machine_qc: LOCAL_EDIT_ASSET_PATHS.machine_qc,
    visual_evidence: LOCAL_EDIT_ASSET_PATHS.visual_evidence,
    human_final_review: LOCAL_EDIT_ASSET_PATHS.human_final_review,
    rights_attestation: LOCAL_EDIT_ASSET_PATHS.rights_attestation,
    source_edit_lineage: LOCAL_EDIT_ASSET_PATHS.source_edit_lineage,
    platform_copy_douyin: LOCAL_EDIT_PLATFORM_COPY_PATHS.douyin,
    platform_copy_wechat_channels: LOCAL_EDIT_PLATFORM_COPY_PATHS.wechat_channels,
    cover_portrait_3_4: LOCAL_EDIT_COVER_PATHS.portrait_3_4,
    cover_landscape_4_3: LOCAL_EDIT_COVER_PATHS.landscape_4_3,
  };
  const actual = manifestRoleAssets(manifest, "/package-root-placeholder");
  for (const [role, expected] of Object.entries(rolePaths)) {
    const relativePath = actual[role].path.slice("/package-root-placeholder/".length);
    if (relativePath !== expected) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", `${role} path contract drifted`);
    }
  }
}

async function openAssetClosure({ workspaceRoot, trustedSourceRoot, manifestPath, boundManifest }) {
  const parsedManifestPath = assertManifestPath(manifestPath);
  const packageDirectory = resolve(workspaceRoot, "packages", parsedManifestPath.packageDirectoryName);
  if (parsedManifestPath.packageDirectoryName !== boundManifest.manifest.package_id) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_PATH_INVALID", "manifest package directory must equal package_id");
  }
  assertContained(workspaceRoot, packageDirectory, "package directory");
  assertRolePathContract(boundManifest.manifest);
  const roleAssets = manifestRoleAssets(boundManifest.manifest, packageDirectory);
  assertContained(trustedSourceRoot, roleAssets.source.path, "source video", { allowSame: false });
  for (const role of LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES) {
    if (role !== "source") assertContained(packageDirectory, roleAssets[role].path, role);
  }
  const bindings = {};
  try {
    for (const role of LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES) {
      const asset = roleAssets[role];
      const binding = await openHeldFile(
        asset.path,
        asset.sha256,
        LOCAL_EDIT_FIXED_MEDIA_ROLE_MAXIMUM_BYTES[role],
        role,
      );
      if (role === "source" && binding.size !== asset.declaredSize) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_DRIFT", "source declared size drifted");
      }
      bindings[role] = binding;
    }
    const descriptors = new Set(Object.values(bindings).map((binding) => binding.fd));
    const filesystemObjects = new Set(
      Object.values(bindings).map((binding) => `${binding.identity.dev}:${binding.identity.ino}`),
    );
    const paths = new Set(Object.values(bindings).map((binding) => binding.path));
    if (
      descriptors.size !== LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES.length
      || filesystemObjects.size !== LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES.length
      || paths.size !== LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES.length
    ) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_INVALID", "17 asset bindings must be unique");
    }
    const files = LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES.map((role) => ({
      role,
      path: bindings[role].path,
      size: bindings[role].size,
      sha256: bindings[role].sha256,
    }));
    const closureSha256 = localEditCanonicalSha256(files, "17-file asset closure");
    let closed = false;
    return Object.freeze({
      fileCount: files.length,
      files: Object.freeze(files.map((value) => Object.freeze(value))),
      closureSha256,
      async assertEndCas() {
        if (closed) fail("LOCAL_EDIT_PRIVATE_AUTHORITY_FILE_CLOSED", "asset closure is closed");
        for (const role of LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES) {
          await bindings[role].assertEndCas();
        }
      },
      async close() {
        if (!closed) {
          closed = true;
          await closeLocalEditPrivateAuthorityResources(
            [...LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES]
              .reverse()
              .map((role) => bindings[role]),
          );
        }
      },
    });
  } catch (error) {
    for (const role of [...LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES].reverse()) {
      await bindings[role]?.close().catch(() => {});
    }
    throw error;
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** @internal Best-effort close primitive used by every private-authority FD owner. */
export async function closeLocalEditPrivateAuthorityResources(resources) {
  let firstError;
  for (const resource of resources) {
    if (typeof resource?.close !== "function") continue;
    try {
      await resource.close();
    } catch (error) {
      if (firstError === undefined) firstError = error;
    }
  }
  if (firstError !== undefined) throw firstError;
}

function authorityObservedKey(authorityType) {
  return authorityType === "RIGHTS" ? "observed_at" : "reviewed_at";
}

function authorityArtifactKey(authorityType) {
  return authorityType === "RIGHTS"
    ? "attestation_artifact_sha256"
    : "review_artifact_sha256";
}

function authoritySchema(authorityType) {
  return authorityType === "RIGHTS"
    ? LOCAL_EDIT_RIGHTS_AUTHORITY_SCHEMA
    : LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_SCHEMA;
}

function validateAuthorityRecord(authority, authorityType) {
  const observedKey = authorityObservedKey(authorityType);
  const artifactKey = authorityArtifactKey(authorityType);
  exactKeys(authority, [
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
    ...(authorityType === "RIGHTS" ? ["rights"] : []),
  ], "authority");
  if (
    authority.schema_version !== authoritySchema(authorityType)
    || authority.status !== "PASS"
    || typeof authority.authority_id !== "string"
    || authority.authority_id.length < 3
    || authority.authority_id.length > 127
    || authority.revoked !== false
    || authority.exporter_sha256 !== LOCAL_EDIT_PRIVATE_AUTHORITY_EXPORTER_SHA256
    || authority.authority_kind !== "DIRECT_HUMAN_HOST_ATTESTATION"
    || !Array.isArray(authority.requested_platforms)
    || authority.requested_platforms.length !== 2
    || authority.requested_platforms[0] !== LOCAL_EDIT_PLATFORMS[0]
    || authority.requested_platforms[1] !== LOCAL_EDIT_PLATFORMS[1]
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authority identity or scope drifted");
  }
  for (const key of [
    "source_sha256",
    "final_sha256",
    "source_event_sha256",
    "exporter_sha256",
    artifactKey,
  ]) assertSha256(authority[key], `authority.${key}`);
  for (const key of [observedKey, "expires_at"]) {
    const milliseconds = Date.parse(authority[key]);
    if (
      !Number.isSafeInteger(milliseconds)
      || new Date(milliseconds).toISOString() !== authority[key]
    ) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", `authority.${key} must be canonical UTC ISO`);
    }
  }
  const observedAt = Date.parse(authority[observedKey]);
  const expiresAt = Date.parse(authority.expires_at);
  const expectedTtl = authorityType === "RIGHTS"
    ? LOCAL_EDIT_RIGHTS_AUTHORITY_TTL_MS
    : LOCAL_EDIT_HUMAN_REVIEW_AUTHORITY_TTL_MS;
  if (expiresAt - observedAt !== expectedTtl) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID",
      `authority.expires_at must equal ${observedKey} plus the exact authority TTL`,
    );
  }
  if (authorityType === "RIGHTS") {
    exactKeys(authority.rights, [
      "portrait",
      "voice",
      "public_distribution",
      "third_party_background",
    ], "authority.rights");
    if (!Object.values(authority.rights).every((value) => value === true)) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "all rights must be true");
    }
  }
  return authority;
}

function derivePrivateAuthorityId({
  authorityType,
  manifestRawSha256,
  manifestSemanticSha256,
  assetClosureSha256,
  packageId,
  sourceEventSha256,
}) {
  const idMaterial = {
    schema_version: "baishang-local-edit-private-authority-id.v1",
    authority_type: authorityType,
    exporter_sha256: LOCAL_EDIT_PRIVATE_AUTHORITY_EXPORTER_SHA256,
    parser_exporter_sha256: LOCAL_EDIT_HOST_AUTHORITY_EXPORTER_SHA256,
    manifest_raw_sha256: manifestRawSha256,
    manifest_semantic_sha256: manifestSemanticSha256,
    asset_closure_sha256: assetClosureSha256,
    package_id: packageId,
    source_event_sha256: sourceEventSha256,
  };
  const digest = localEditCanonicalSha256(idMaterial, "private authority id");
  const prefix = authorityType === "RIGHTS"
    ? "local-edit-rights-authority-"
    : "local-edit-human-review-authority-";
  return `${prefix}${digest}`;
}

function buildAuthority({ authorityType, parserCandidate, manifestBinding, assetClosureSha256 }) {
  const candidate = parserCandidate.authority_candidate;
  const observedKey = authorityObservedKey(authorityType);
  const artifactKey = authorityArtifactKey(authorityType);
  const authorityId = derivePrivateAuthorityId({
    authorityType,
    manifestRawSha256: manifestBinding.rawSha256,
    manifestSemanticSha256: manifestBinding.semanticSha256,
    assetClosureSha256,
    packageId: candidate.package_id,
    sourceEventSha256: candidate.source_event_candidate_sha256,
  });
  const authority = {
    schema_version: authoritySchema(authorityType),
    status: "PASS",
    authority_id: authorityId,
    package_id: candidate.package_id,
    source_sha256: candidate.source_sha256,
    final_sha256: candidate.final_sha256,
    requested_platforms: [...LOCAL_EDIT_PLATFORMS],
    [observedKey]: candidate.observed_at_candidate,
    expires_at: candidate.proposed_expires_at_candidate,
    revoked: false,
    source_event_sha256: candidate.source_event_candidate_sha256,
    exporter_sha256: LOCAL_EDIT_PRIVATE_AUTHORITY_EXPORTER_SHA256,
    authority_kind: "DIRECT_HUMAN_HOST_ATTESTATION",
    [artifactKey]: authorityType === "RIGHTS"
      ? candidate.attestation_artifact_sha256
      : candidate.review_artifact_sha256,
    ...(authorityType === "RIGHTS" ? {
      rights: {
        portrait: true,
        voice: true,
        public_distribution: true,
        third_party_background: true,
      },
    } : {}),
  };
  validateAuthorityRecord(authority, authorityType);
  return deepFreeze(authority);
}

function storeEntryHashMaterial(entry) {
  return {
    schema_version: entry.schema_version,
    sequence: entry.sequence,
    previous_entry_sha256: entry.previous_entry_sha256,
    appended_at: entry.appended_at,
    authority_type: entry.authority_type,
    authority_id: entry.authority_id,
    authority_sha256: entry.authority_sha256,
    manifest_raw_sha256: entry.manifest_raw_sha256,
    manifest_semantic_sha256: entry.manifest_semantic_sha256,
    asset_closure_sha256: entry.asset_closure_sha256,
    session_id: entry.session_id,
    session_first_live_seq: entry.session_first_live_seq,
    turn: entry.turn,
    turn_start_seq: entry.turn_start_seq,
    source_event_seq: entry.source_event_seq,
    source_event_time_ms: entry.source_event_time_ms,
    human_message_id_sha256: entry.human_message_id_sha256,
    step: entry.step,
    step_start_seq: entry.step_start_seq,
    call_id: entry.call_id,
    root_call_id: entry.root_call_id,
    call_event_seq: entry.call_event_seq,
    tool_name: entry.tool_name,
    source_event_sha256: entry.source_event_sha256,
    authority: entry.authority,
  };
}

function validateStoredEntry(entry, index, previousHead, previousAppendedAt) {
  exactKeys(entry, [
    "schema_version",
    "sequence",
    "previous_entry_sha256",
    "appended_at",
    "authority_type",
    "authority_id",
    "authority_sha256",
    "manifest_raw_sha256",
    "manifest_semantic_sha256",
    "asset_closure_sha256",
    "session_id",
    "session_first_live_seq",
    "turn",
    "turn_start_seq",
    "source_event_seq",
    "source_event_time_ms",
    "human_message_id_sha256",
    "step",
    "step_start_seq",
    "call_id",
    "root_call_id",
    "call_event_seq",
    "tool_name",
    "source_event_sha256",
    "authority",
    "entry_sha256",
  ], `authority store line ${index + 1}`);
  if (
    entry.schema_version !== LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_ENTRY_SCHEMA
    || entry.sequence !== index + 1
    || entry.previous_entry_sha256 !== previousHead
    || !["RIGHTS", "HUMAN_FINAL_REVIEW"].includes(entry.authority_type)
    || entry.authority_id !== entry.authority?.authority_id
    || entry.source_event_sha256 !== entry.authority?.source_event_sha256
    || !Number.isSafeInteger(entry.turn)
    || entry.turn < 0
    || typeof entry.session_id !== "string"
    || entry.session_id.length < 1
    || entry.tool_name !== LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME
    || entry.call_id !== entry.root_call_id
    || typeof entry.call_id !== "string"
    || entry.call_id.length < 1
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store line ${index + 1} identity drifted`);
  }
  for (const key of [
    "previous_entry_sha256",
    "authority_sha256",
    "manifest_raw_sha256",
    "manifest_semantic_sha256",
    "asset_closure_sha256",
    "human_message_id_sha256",
    "source_event_sha256",
    "entry_sha256",
  ]) assertSha256(entry[key], `authority store line ${index + 1}.${key}`);
  validateAuthorityRecord(entry.authority, entry.authority_type);
  for (const key of [
    "session_first_live_seq",
    "turn",
    "turn_start_seq",
    "source_event_seq",
    "source_event_time_ms",
    "step",
    "step_start_seq",
    "call_event_seq",
  ]) {
    if (!Number.isSafeInteger(entry[key]) || entry[key] < 0) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store line ${index + 1}.${key} invalid`);
    }
  }
  if (
    entry.turn_start_seq < entry.session_first_live_seq
    || entry.step_start_seq <= entry.turn_start_seq
    || entry.source_event_seq <= entry.step_start_seq
    || entry.call_event_seq <= entry.source_event_seq
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store line ${index + 1} lineage order drifted`);
  }
  if (
    entry.source_event_time_ms
    !== Date.parse(entry.authority[authorityObservedKey(entry.authority_type)])
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT",
      `authority store line ${index + 1} source-event time binding drifted`,
    );
  }
  const expectedAuthorityId = derivePrivateAuthorityId({
    authorityType: entry.authority_type,
    manifestRawSha256: entry.manifest_raw_sha256,
    manifestSemanticSha256: entry.manifest_semantic_sha256,
    assetClosureSha256: entry.asset_closure_sha256,
    packageId: entry.authority.package_id,
    sourceEventSha256: entry.source_event_sha256,
  });
  if (
    expectedAuthorityId !== entry.authority_id
    ||
    localEditCanonicalSha256(entry.authority, "stored authority") !== entry.authority_sha256
    || localEditCanonicalSha256(storeEntryHashMaterial(entry), "authority store entry")
      !== entry.entry_sha256
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store line ${index + 1} digest drifted`);
  }
  const appendedAt = Date.parse(entry.appended_at);
  const authorityObservedAt = Date.parse(
    entry.authority[authorityObservedKey(entry.authority_type)],
  );
  if (
    !Number.isSafeInteger(appendedAt)
    || new Date(appendedAt).toISOString() !== entry.appended_at
    || appendedAt < authorityObservedAt
    || appendedAt < previousAppendedAt
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store line ${index + 1} time drifted`);
  }
  return entry;
}

function parseAuthorityStore(bytes) {
  if (bytes.length === 0) {
    return {
      count: 0,
      headSha256: LOCAL_EDIT_PRIVATE_AUTHORITY_GENESIS_SHA256,
      entries: [],
    };
  }
  if (bytes.at(-1) !== 0x0a) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", "authority store must end in LF");
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store UTF-8 invalid: ${error.message}`);
  }
  const lines = text.slice(0, -1).split("\n");
  if (lines.length > STORE_MAX_RECORDS) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_LIMIT", "authority store record limit exceeded");
  }
  let headSha256 = LOCAL_EDIT_PRIVATE_AUTHORITY_GENESIS_SHA256;
  let previousAppendedAt = 0;
  const entries = [];
  const ids = new Set();
  const events = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    let entry;
    try {
      entry = parseDuplicateSafeJson(lines[index]);
    } catch (error) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", `authority store line ${index + 1}: ${error.message}`);
    }
    validateStoredEntry(entry, index, headSha256, previousAppendedAt);
    if (ids.has(entry.authority_id) || events.has(entry.source_event_sha256)) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CORRUPT", "authority store repeats an id or source event");
    }
    ids.add(entry.authority_id);
    events.add(entry.source_event_sha256);
    entries.push(entry);
    headSha256 = entry.entry_sha256;
    previousAppendedAt = Date.parse(entry.appended_at);
  }
  return { count: entries.length, headSha256, entries };
}

function isPrivateAuthorityStore(value) {
  return storeInstances.has(value);
}

function createPrivateAuthorityStore({ storeRoot, clock }) {
  canonicalAbsolutePath(storeRoot, "storeRoot");
  if (typeof clock !== "function") {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OPTIONS_INVALID", "clock must be a function");
  }
  const storePath = resolve(storeRoot, LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_FILENAME);
  const lockPath = resolve(storeRoot, `${LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_FILENAME}.lock`);
  assertContained(storeRoot, storePath, "authority store path");
  assertContained(storeRoot, lockPath, "authority store lock path");
  const diagnostics = {
    append_calls: 0,
    open_attempts: 0,
    successful_appends: 0,
    durable_terminal_appends: 0,
  };
  const trackedOpen = async (...args) => {
    diagnostics.open_attempts += 1;
    return open(...args);
  };

  const readClock = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOCK_INVALID", "clock must return epoch-ms");
    }
    return value;
  };

  const openRoot = async () => {
    let before;
    let canonical;
    try {
      before = lstatSync(storeRoot);
      canonical = realpathSync(storeRoot);
    } catch (error) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID", `store root unavailable: ${error.message}`);
    }
    assertPrivateDirectory(before, "store root");
    if (canonical !== storeRoot) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID", "store root must be canonical directory");
    }
    const handle = await trackedOpen(storeRoot, directoryFlags());
    try {
      const held = await handle.stat();
      assertPrivateDirectory(held, "held store root");
      if (!sameIdentity(directoryIdentity(before), directoryIdentity(held))) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_ROOT_DRIFT", "store root changed while opened");
      }
      return { handle, identity: directoryIdentity(held) };
    } catch (error) {
      await handle.close();
      throw error;
    }
  };

  const assertRoot = async (root, stage) => {
    let pathname;
    let canonical;
    try {
      pathname = lstatSync(storeRoot);
      canonical = realpathSync(storeRoot);
    } catch (error) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_ROOT_DRIFT", `${stage}: ${error.message}`);
    }
    const held = await root.handle.stat();
    assertPrivateDirectory(pathname, `${stage} store root pathname`);
    assertPrivateDirectory(held, `${stage} held store root`);
    if (
      canonical !== storeRoot
      || !sameIdentity(root.identity, directoryIdentity(pathname))
      || !sameIdentity(root.identity, directoryIdentity(held))
    ) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_ROOT_DRIFT", `${stage}: store root drifted`);
    }
  };

  const syncRoot = async (root, stage) => {
    await assertRoot(root, `${stage}-before-fsync`);
    await root.handle.sync();
    await assertRoot(root, `${stage}-after-fsync`);
  };

  const assertLock = async (root, lock, stage) => {
    await assertRoot(root, `${stage}-root`);
    let pathname;
    try {
      pathname = lstatSync(lockPath);
    } catch (error) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST", `${stage}: lock path unavailable: ${error.message}`);
    }
    const held = await lock.handle.stat();
    assertPrivateFile(pathname, `${stage} lock pathname`, "LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST");
    assertPrivateFile(held, `${stage} held lock`, "LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST");
    if (
      !sameIdentity(lock.identity, fileIdentity(pathname))
      || !sameIdentity(lock.identity, fileIdentity(held))
    ) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST", `${stage}: lock inode or nlink drifted`);
    }
    const claim = await readHandleFully(lock.handle, lock.claim.length, "authority lock");
    if (!claim.equals(lock.claim)) {
      fail("LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST", `${stage}: lock claim drifted`);
    }
  };

  const releaseLock = async (root, lock) => {
    await assertLock(root, lock, "lock-release");
    await unlink(lockPath);
    await syncRoot(root, "lock-unlink");
    try {
      lstatSync(lockPath);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_CLEANUP_RACE",
      "replacement lock appeared after unlink and was preserved",
    );
  };

  const assertNoLock = () => {
    let lock;
    try {
      lock = lstatSync(lockPath);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_UNCERTAIN",
        `authority lock state is unreadable: ${error.message}`,
      );
    }
    if (lock !== undefined) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_UNCERTAIN",
        "authority store has a lock fence; every entry is uncertain until the fence is resolved",
      );
    }
  };

  const compactAuthority = (entry) => Object.freeze({
    authority_id: entry.authority_id,
    authority_sha256: entry.authority_sha256,
    entry_sha256: entry.entry_sha256,
    source_event_sha256: entry.source_event_sha256,
    session_id: entry.session_id,
    turn: entry.turn,
    observed_at: entry.authority[authorityObservedKey(entry.authority_type)],
    expires_at: entry.authority.expires_at,
  });

  // One closure-private cooperative lane is shared by readers that need a
  // stable bundle and by the sole append path.  It deliberately makes no
  // claim against a different process or a malicious same-uid writer.
  let cooperativeTail = Promise.resolve();
  const runCooperatively = async (operation) => {
    let release;
    const predecessor = cooperativeTail;
    cooperativeTail = new Promise((resolveRelease) => {
      release = resolveRelease;
    });
    await predecessor;
    try {
      return await operation();
    } finally {
      release();
    }
  };

  const validateBundleBindings = (bindings, { expectedHeadRequired = false } = {}) => {
    const requiredKeys = [
      "manifestRawSha256",
      "manifestSemanticSha256",
      "assetClosureSha256",
      "packageId",
      "sourceSha256",
      "finalSha256",
    ];
    const hasExpectedHead = isRecord(bindings)
      && Object.prototype.hasOwnProperty.call(bindings, "expectedHeadSha256");
    if (expectedHeadRequired && !hasExpectedHead) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OPTIONS_INVALID",
        "stable authority bundle bindings require expectedHeadSha256",
      );
    }
    exactKeys(
      bindings,
      hasExpectedHead ? [...requiredKeys, "expectedHeadSha256"] : requiredKeys,
      "authority bundle bindings",
    );
    for (const key of [
      "manifestRawSha256",
      "manifestSemanticSha256",
      "assetClosureSha256",
      "sourceSha256",
      "finalSha256",
    ]) assertSha256(bindings[key], `authority bundle bindings.${key}`);
    if (
      typeof bindings.packageId !== "string"
      || !SAFE_PATH_COMPONENT.test(bindings.packageId)
      || bindings.packageId === "."
      || bindings.packageId === ".."
    ) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID",
        "authority bundle bindings.packageId must be one safe package id",
      );
    }
    if (hasExpectedHead) {
      assertSha256(bindings.expectedHeadSha256, "authority bundle bindings.expectedHeadSha256");
    }
    return hasExpectedHead;
  };

  const selectBundleEntries = (index, bindings, now) => {
    const active = index.entries.filter((entry) => (
      entry.manifest_raw_sha256 === bindings.manifestRawSha256
      && entry.manifest_semantic_sha256 === bindings.manifestSemanticSha256
      && entry.asset_closure_sha256 === bindings.assetClosureSha256
      && entry.authority.package_id === bindings.packageId
      && entry.authority.source_sha256 === bindings.sourceSha256
      && entry.authority.final_sha256 === bindings.finalSha256
      && Date.parse(entry.appended_at) <= now
      && Date.parse(entry.authority[authorityObservedKey(entry.authority_type)]) <= now
      && Date.parse(entry.authority.expires_at) > now
      && entry.authority.revoked === false
    ));
    const rights = active.filter((entry) => entry.authority_type === "RIGHTS");
    const reviews = active.filter((entry) => entry.authority_type === "HUMAN_FINAL_REVIEW");
    if (rights.length !== 1 || reviews.length !== 1) {
      fail(
        rights.length > 1 || reviews.length > 1
          ? "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_AMBIGUOUS"
          : "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_INCOMPLETE",
        "authority bundle requires exactly one active rights and one active human-final-review entry",
      );
    }
    if (
      rights[0].source_event_sha256 === reviews[0].source_event_sha256
      || rights[0].human_message_id_sha256 === reviews[0].human_message_id_sha256
      || (
        rights[0].session_id === reviews[0].session_id
        && rights[0].turn === reviews[0].turn
      )
    ) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_DISTINCT_TURN_REQUIRED",
        "rights and human review must come from different direct-human turns and events",
      );
    }
    return { rights: rights[0], review: reviews[0] };
  };

  const openStableBundle = async (bindings) => {
    const hasExpectedHead = validateBundleBindings(bindings, { expectedHeadRequired: true });
    const openedAt = readClock();
    assertNoLock();
    let root;
    let handle;
    try {
      root = await openRoot();
      await assertRoot(root, "bundle-open");
      assertNoLock();

      let before;
      let canonical;
      try {
        before = lstatSync(storePath);
        canonical = realpathSync(storePath);
      } catch (error) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_UNAVAILABLE",
          `authority store is unavailable: ${error.message}`,
        );
      }
      assertPrivateFile(before, "authority bundle store");
      if (canonical !== storePath || before.size < 1 || before.size > STORE_MAX_BYTES) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID",
          "authority bundle store must be canonical, nonempty and bounded",
        );
      }

      handle = await trackedOpen(storePath, noFollowFlags(fsConstants.O_RDONLY));
      const heldIdentity = fileIdentity(await handle.stat());
      assertPrivateFile(await handle.stat(), "held authority bundle store");
      if (!sameIdentity(fileIdentity(before), heldIdentity)) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "authority store changed during bundle open");
      }
      const bytes = await readHandleFully(handle, heldIdentity.size, "authority bundle store");

      const assertStableBytes = async (stage) => {
        assertNoLock();
        await assertRoot(root, `${stage}-root`);
        let pathname;
        let pathnameCanonical;
        try {
          pathname = lstatSync(storePath);
          pathnameCanonical = realpathSync(storePath);
        } catch (error) {
          fail(
            "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT",
            `${stage}: authority store path changed: ${error.message}`,
          );
        }
        const heldBefore = await handle.stat();
        assertPrivateFile(pathname, `${stage} authority store pathname`);
        assertPrivateFile(heldBefore, `${stage} held authority store`);
        if (
          pathnameCanonical !== storePath
          || !sameIdentity(heldIdentity, fileIdentity(pathname))
          || !sameIdentity(heldIdentity, fileIdentity(heldBefore))
        ) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", `${stage}: authority store identity drifted`);
        }
        const reread = await readHandleFully(handle, heldIdentity.size, `${stage} authority store`);
        const heldAfter = await handle.stat();
        if (
          !sameIdentity(heldIdentity, fileIdentity(heldAfter))
          || !bytes.equals(reread)
        ) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", `${stage}: authority store bytes drifted`);
        }
        const currentIndex = parseAuthorityStore(reread);
        assertNoLock();
        await assertRoot(root, `${stage}-verified`);
        return currentIndex;
      };

      const index = await assertStableBytes("bundle-read");
      if (hasExpectedHead && index.headSha256 !== bindings.expectedHeadSha256) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CAS_MISMATCH", "expected authority head drifted");
      }
      const selected = selectBundleEntries(index, bindings, openedAt);
      const bundle = deepFreeze({
        schema_version: LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_SCHEMA,
        status: LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_STATUS,
        store_head_sha256: index.headSha256,
        store_sha256: sha256(bytes),
        manifest_raw_sha256: bindings.manifestRawSha256,
        manifest_semantic_sha256: bindings.manifestSemanticSha256,
        asset_closure_sha256: bindings.assetClosureSha256,
        package_id: bindings.packageId,
        source_sha256: bindings.sourceSha256,
        final_sha256: bindings.finalSha256,
        rights: compactAuthority(selected.rights),
        human_final_review: compactAuthority(selected.review),
      });
      let closed = false;
      const assertCurrent = Object.freeze(async () => {
        if (closed) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_LEASE_CLOSED", "authority bundle lease is closed");
        }
        const now = readClock();
        if (now < openedAt) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOCK_ROLLBACK", "clock moved backwards during bundle lease");
        }
        const currentIndex = await assertStableBytes("bundle-lease-current");
        if (currentIndex.headSha256 !== bundle.store_head_sha256) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CAS_MISMATCH", "authority head drifted during bundle lease");
        }
        selectBundleEntries(currentIndex, bindings, now);
        return bundle;
      });
      await assertCurrent();
      return Object.freeze({
        bundle,
        assertCurrent,
        async close() {
          if (closed) return;
          closed = true;
          await closeLocalEditPrivateAuthorityResources([handle, root?.handle]);
          handle = undefined;
          root = undefined;
        },
      });
    } catch (error) {
      await closeLocalEditPrivateAuthorityResources([handle, root?.handle]).catch(() => {});
      throw error;
    }
  };

  const store = {
    storeRoot,
    storePath,
    async readBundle(bindings) {
      const requiredKeys = [
        "manifestRawSha256",
        "manifestSemanticSha256",
        "assetClosureSha256",
        "packageId",
        "sourceSha256",
        "finalSha256",
      ];
      const hasExpectedHead = isRecord(bindings)
        && Object.prototype.hasOwnProperty.call(bindings, "expectedHeadSha256");
      exactKeys(
        bindings,
        hasExpectedHead ? [...requiredKeys, "expectedHeadSha256"] : requiredKeys,
        "authority bundle bindings",
      );
      for (const key of [
        "manifestRawSha256",
        "manifestSemanticSha256",
        "assetClosureSha256",
        "sourceSha256",
        "finalSha256",
      ]) assertSha256(bindings[key], `authority bundle bindings.${key}`);
      if (
        typeof bindings.packageId !== "string"
        || !SAFE_PATH_COMPONENT.test(bindings.packageId)
        || bindings.packageId === "."
        || bindings.packageId === ".."
      ) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID",
          "authority bundle bindings.packageId must be one safe package id",
        );
      }
      if (hasExpectedHead) {
        assertSha256(bindings.expectedHeadSha256, "authority bundle bindings.expectedHeadSha256");
      }

      const now = readClock();
      assertNoLock();
      let root;
      let handle;
      try {
        root = await openRoot();
        await assertRoot(root, "bundle-open");
        assertNoLock();

        let before;
        let canonical;
        try {
          before = lstatSync(storePath);
          canonical = realpathSync(storePath);
        } catch (error) {
          fail(
            "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_UNAVAILABLE",
            `authority store is unavailable: ${error.message}`,
          );
        }
        assertPrivateFile(before, "authority bundle store");
        if (
          canonical !== storePath
          || before.size < 1
          || before.size > STORE_MAX_BYTES
        ) {
          fail(
            "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID",
            "authority bundle store must be canonical, nonempty and bounded",
          );
        }

        handle = await trackedOpen(storePath, noFollowFlags(fsConstants.O_RDONLY));
        const heldBefore = await handle.stat();
        assertPrivateFile(heldBefore, "held authority bundle store");
        if (!sameIdentity(fileIdentity(before), fileIdentity(heldBefore))) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "authority store changed during bundle open");
        }

        const bytes = await readHandleFully(handle, heldBefore.size, "authority bundle store");
        assertNoLock();
        await assertRoot(root, "bundle-read");
        const reread = await readHandleFully(handle, heldBefore.size, "authority bundle store reread");
        const heldAfter = await handle.stat();
        let pathnameAfter;
        let canonicalAfter;
        try {
          pathnameAfter = lstatSync(storePath);
          canonicalAfter = realpathSync(storePath);
        } catch (error) {
          fail(
            "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT",
            `authority store path changed during bundle read: ${error.message}`,
          );
        }
        assertPrivateFile(pathnameAfter, "authority bundle store pathname");
        assertPrivateFile(heldAfter, "held authority bundle store after read");
        if (
          canonicalAfter !== storePath
          || !sameIdentity(fileIdentity(heldBefore), fileIdentity(heldAfter))
          || !sameIdentity(fileIdentity(heldBefore), fileIdentity(pathnameAfter))
          || !bytes.equals(reread)
        ) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "authority store changed during bundle read");
        }
        assertNoLock();
        await assertRoot(root, "bundle-verified");

        const index = parseAuthorityStore(bytes);
        if (hasExpectedHead && index.headSha256 !== bindings.expectedHeadSha256) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CAS_MISMATCH", "expected authority head drifted");
        }
        const active = index.entries.filter((entry) => (
          entry.manifest_raw_sha256 === bindings.manifestRawSha256
          && entry.manifest_semantic_sha256 === bindings.manifestSemanticSha256
          && entry.asset_closure_sha256 === bindings.assetClosureSha256
          && entry.authority.package_id === bindings.packageId
          && entry.authority.source_sha256 === bindings.sourceSha256
          && entry.authority.final_sha256 === bindings.finalSha256
          && Date.parse(entry.appended_at) <= now
          && Date.parse(entry.authority[authorityObservedKey(entry.authority_type)]) <= now
          && Date.parse(entry.authority.expires_at) > now
          && entry.authority.revoked === false
        ));
        const rights = active.filter((entry) => entry.authority_type === "RIGHTS");
        const reviews = active.filter((entry) => entry.authority_type === "HUMAN_FINAL_REVIEW");
        if (rights.length !== 1 || reviews.length !== 1) {
          fail(
            rights.length > 1 || reviews.length > 1
              ? "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_AMBIGUOUS"
              : "LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_INCOMPLETE",
            "authority bundle requires exactly one active rights and one active human-final-review entry",
          );
        }
        if (
          rights[0].source_event_sha256 === reviews[0].source_event_sha256
          || rights[0].human_message_id_sha256 === reviews[0].human_message_id_sha256
          || (
            rights[0].session_id === reviews[0].session_id
            && rights[0].turn === reviews[0].turn
          )
        ) {
          fail(
            "LOCAL_EDIT_PRIVATE_AUTHORITY_DISTINCT_TURN_REQUIRED",
            "rights and human review must come from different direct-human turns and events",
          );
        }

        assertNoLock();
        await assertRoot(root, "bundle-return");
        const finalHeld = await handle.stat();
        if (!sameIdentity(fileIdentity(heldBefore), fileIdentity(finalHeld))) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "authority store changed before bundle return");
        }
        assertNoLock();
        return deepFreeze({
          schema_version: LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_SCHEMA,
          status: LOCAL_EDIT_PRIVATE_AUTHORITY_BUNDLE_STATUS,
          store_head_sha256: index.headSha256,
          store_sha256: sha256(bytes),
          manifest_raw_sha256: bindings.manifestRawSha256,
          manifest_semantic_sha256: bindings.manifestSemanticSha256,
          asset_closure_sha256: bindings.assetClosureSha256,
          package_id: bindings.packageId,
          source_sha256: bindings.sourceSha256,
          final_sha256: bindings.finalSha256,
          rights: compactAuthority(rights[0]),
          human_final_review: compactAuthority(reviews[0]),
        });
      } finally {
        await closeLocalEditPrivateAuthorityResources([handle, root?.handle]);
      }
    },
    async withStableBundle(bindings, callback) {
      validateBundleBindings(bindings, { expectedHeadRequired: true });
      if (typeof callback !== "function") {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OPTIONS_INVALID",
          "withStableBundle callback must be a function",
        );
      }
      return runCooperatively(async () => {
        const lease = await openStableBundle(bindings);
        return settleLocalEditPrivateAuthorityBundleLease({
          operation: () => callback(deepFreeze({
            bundle: lease.bundle,
            assertCurrent: lease.assertCurrent,
          })),
          cleanup: () => lease.close(),
          scope: "store",
        });
      });
    },
    diagnostics() {
      return Object.freeze({ ...diagnostics });
    },
    async append(record, {
      expectedHeadSha256,
      preCommitCheck,
      mutationFenceCheck,
      postCommitCheck,
    }) {
      return runCooperatively(async () => {
      diagnostics.append_calls += 1;
      assertSha256(expectedHeadSha256, "expectedHeadSha256");
      if (
        typeof preCommitCheck !== "function"
        || typeof mutationFenceCheck !== "function"
        || typeof postCommitCheck !== "function"
      ) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OPTIONS_INVALID",
          "preCommitCheck, mutationFenceCheck and postCommitCheck are mandatory",
        );
      }
      exactKeys(record, [
        "authority_type",
        "manifest_raw_sha256",
        "manifest_semantic_sha256",
        "asset_closure_sha256",
        "session_id",
        "session_first_live_seq",
        "turn",
        "turn_start_seq",
        "source_event_seq",
        "source_event_time_ms",
        "human_message_id_sha256",
        "step",
        "step_start_seq",
        "call_id",
        "root_call_id",
        "call_event_seq",
        "tool_name",
        "source_event_sha256",
        "authority",
      ], "authority append record");
      if (
        !["RIGHTS", "HUMAN_FINAL_REVIEW"].includes(record.authority_type)
        || !Number.isSafeInteger(record.turn)
        || record.turn < 0
        || typeof record.session_id !== "string"
        || record.session_id.length < 1
        || record.tool_name !== LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME
        || typeof record.call_id !== "string"
        || record.call_id.length < 1
        || record.root_call_id !== record.call_id
      ) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authority append identity invalid");
      }
      for (const key of [
        "manifest_raw_sha256",
        "manifest_semantic_sha256",
        "asset_closure_sha256",
        "human_message_id_sha256",
        "source_event_sha256",
      ]) assertSha256(record[key], `authority append record.${key}`);
      for (const key of [
        "session_first_live_seq",
        "turn",
        "turn_start_seq",
        "source_event_seq",
        "source_event_time_ms",
        "step",
        "step_start_seq",
        "call_event_seq",
      ]) {
        if (!Number.isSafeInteger(record[key]) || record[key] < 0) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", `authority append record.${key} invalid`);
        }
      }
      if (
        record.turn_start_seq < record.session_first_live_seq
        || record.step_start_seq <= record.turn_start_seq
        || record.source_event_seq <= record.step_start_seq
        || record.call_event_seq <= record.source_event_seq
      ) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authority append lineage order invalid");
      }
      validateAuthorityRecord(record.authority, record.authority_type);
      if (record.source_event_sha256 !== record.authority.source_event_sha256) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authority event binding drifted");
      }
      if (
        record.source_event_time_ms
        !== Date.parse(record.authority[authorityObservedKey(record.authority_type)])
      ) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authority source-event time binding drifted");
      }
      if (derivePrivateAuthorityId({
        authorityType: record.authority_type,
        manifestRawSha256: record.manifest_raw_sha256,
        manifestSemanticSha256: record.manifest_semantic_sha256,
        assetClosureSha256: record.asset_closure_sha256,
        packageId: record.authority.package_id,
        sourceEventSha256: record.source_event_sha256,
      }) !== record.authority.authority_id) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authority closure binding drifted");
      }
      const snapshot = deepFreeze(parseDuplicateSafeJson(
        canonicalLocalEditJson(record, "authority append record"),
      ));
      const startClock = readClock();
      let root;
      let lock;
      let result;
      let primaryError;
      let durableReceipt;
      let mutationStarted = false;
      let fenceCreated = false;
      let lockFenceState = "NOT_CREATED";
      try {
        root = await openRoot();
        let lockHandle;
        try {
          lockHandle = await trackedOpen(
            lockPath,
            noFollowFlags(fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL),
            0o600,
          );
          fenceCreated = true;
          lockFenceState = "RETAINED_UNVERIFIED";
        } catch (error) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_LOCKED", `exclusive lock unavailable: ${error.message}`);
        }
        try {
          const opened = await lockHandle.stat();
          const pathname = lstatSync(lockPath);
          assertPrivateFile(opened, "new held authority lock", "LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST");
          assertPrivateFile(pathname, "new authority lock pathname", "LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST");
          if (
            opened.size !== 0
            || !sameIdentity(fileIdentity(opened), fileIdentity(pathname))
          ) {
            fail("LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST", "new lock identity invalid");
          }
          const claim = Buffer.from(
            `baishang-local-edit-private-authority-lock.v1:${randomBytes(32).toString("hex")}\n`,
            "utf8",
          );
          const wrote = await lockHandle.write(claim, 0, claim.length, 0);
          if (wrote.bytesWritten !== claim.length) {
            fail("LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_LOST", "lock claim short write");
          }
          await lockHandle.sync();
          await syncRoot(root, "lock-create");
          lock = { handle: lockHandle, claim, identity: fileIdentity(await lockHandle.stat()) };
          await assertLock(root, lock, "lock-acquired");
          lockFenceState = "RETAINED_OWNED";
        } catch (error) {
          if (lock === undefined) await lockHandle.close();
          throw error;
        }

        let before;
        let existingBytes = Buffer.alloc(0);
        await assertRoot(root, "store-preindex");
        try {
          before = lstatSync(storePath);
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
          before = undefined;
        }
        if (before !== undefined) {
          assertPrivateFile(before, "authority store");
          if (
            before.size > STORE_MAX_BYTES
          ) {
            fail(
              "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_PATH_INVALID",
              "authority store must be bounded regular nlink=1",
            );
          }
          const readHandle = await trackedOpen(storePath, noFollowFlags(fsConstants.O_RDONLY));
          try {
            const held = await readHandle.stat();
            assertPrivateFile(held, "held authority store");
            if (
              !sameIdentity(fileIdentity(before), fileIdentity(held))
            ) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "store changed during index open");
            }
            existingBytes = await readHandleFully(readHandle, held.size, "authority store");
            const pathname = lstatSync(storePath);
            assertPrivateFile(pathname, "authority store pathname");
            if (
              !sameIdentity(fileIdentity(held), fileIdentity(pathname))
            ) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "store changed during index read");
            }
          } finally {
            await readHandle.close();
          }
        }
        const index = parseAuthorityStore(existingBytes);
        if (index.headSha256 !== expectedHeadSha256) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_CAS_MISMATCH", "expected authority head drifted");
        }
        if (index.count >= STORE_MAX_RECORDS) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_LIMIT", "authority store record limit reached");
        }
        for (const existing of index.entries) {
          if (
            existing.authority_id === snapshot.authority.authority_id
            || existing.source_event_sha256 === snapshot.source_event_sha256
          ) {
            fail("LOCAL_EDIT_PRIVATE_AUTHORITY_REPLAY_REJECTED", "authority id or event already captured");
          }
          if (
            existing.authority.package_id === snapshot.authority.package_id
            && existing.session_id === snapshot.session_id
            && existing.turn === snapshot.turn
          ) {
            fail(
              "LOCAL_EDIT_PRIVATE_AUTHORITY_DISTINCT_TURN_REQUIRED",
              "rights and human review must come from different current direct-human turns",
            );
          }
        }
        await preCommitCheck();
        const appendClock = readClock();
        const previousAppendClock = index.count === 0
          ? 0
          : Date.parse(index.entries.at(-1).appended_at);
        if (appendClock < startClock || appendClock < previousAppendClock) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOCK_ROLLBACK", "clock moved backwards");
        }
        for (const existing of index.entries) {
          if (
            existing.authority.package_id === snapshot.authority.package_id
            && existing.authority_type === snapshot.authority_type
            && Date.parse(existing.authority.expires_at) > appendClock
            && existing.authority.revoked === false
          ) {
            fail(
              "LOCAL_EDIT_PRIVATE_AUTHORITY_KIND_ALREADY_ACTIVE",
              "an unexpired authority kind is already active for package; expired history remains append-only",
            );
          }
        }
        const observedAt = Date.parse(snapshot.authority[authorityObservedKey(snapshot.authority_type)]);
        if (
          observedAt > appendClock
          || appendClock - observedAt > LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS
        ) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_EVENT_STALE", "authority event became stale before commit");
        }
        await assertRoot(root, "store-preappend");
        await assertLock(root, lock, "store-preappend");
        const authoritySha256 = localEditCanonicalSha256(snapshot.authority, "authority");
        const entry = {
          schema_version: LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_ENTRY_SCHEMA,
          sequence: index.count + 1,
          previous_entry_sha256: index.headSha256,
          appended_at: new Date(appendClock).toISOString(),
          authority_type: snapshot.authority_type,
          authority_id: snapshot.authority.authority_id,
          authority_sha256: authoritySha256,
          manifest_raw_sha256: snapshot.manifest_raw_sha256,
          manifest_semantic_sha256: snapshot.manifest_semantic_sha256,
          asset_closure_sha256: snapshot.asset_closure_sha256,
          session_id: snapshot.session_id,
          session_first_live_seq: snapshot.session_first_live_seq,
          turn: snapshot.turn,
          turn_start_seq: snapshot.turn_start_seq,
          source_event_seq: snapshot.source_event_seq,
          source_event_time_ms: snapshot.source_event_time_ms,
          human_message_id_sha256: snapshot.human_message_id_sha256,
          step: snapshot.step,
          step_start_seq: snapshot.step_start_seq,
          call_id: snapshot.call_id,
          root_call_id: snapshot.root_call_id,
          call_event_seq: snapshot.call_event_seq,
          tool_name: snapshot.tool_name,
          source_event_sha256: snapshot.source_event_sha256,
          authority: snapshot.authority,
        };
        entry.entry_sha256 = localEditCanonicalSha256(
          storeEntryHashMaterial(entry),
          "authority store entry",
        );
        const line = Buffer.from(`${canonicalLocalEditJson(entry, "authority store entry")}\n`, "utf8");
        if (existingBytes.length + line.length > STORE_MAX_BYTES) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_LIMIT", "authority store byte limit reached");
        }
        if (before !== undefined) {
          const current = lstatSync(storePath);
          assertPrivateFile(current, "authority store before append");
          if (
            !sameIdentity(fileIdentity(before), fileIdentity(current))
          ) {
            fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "store changed before append");
          }
        }
        const flags = before === undefined
          ? fsConstants.O_RDWR | fsConstants.O_APPEND | fsConstants.O_CREAT | fsConstants.O_EXCL
          : fsConstants.O_RDWR | fsConstants.O_APPEND;
        mutationFenceCheck();
        // Creating the first journal file is itself a mutation; an open failure
        // after this boundary is not assumed retry-safe.
        if (before === undefined) mutationStarted = true;
        const storeHandle = await trackedOpen(storePath, noFollowFlags(flags), 0o600);
        try {
          const held = await storeHandle.stat();
          const pathname = lstatSync(storePath);
          assertPrivateFile(held, "held authority store append");
          assertPrivateFile(pathname, "authority store append pathname");
          if (
            held.size !== existingBytes.length
            || !sameIdentity(fileIdentity(held), fileIdentity(pathname))
            || (before !== undefined && !sameIdentity(fileIdentity(before), fileIdentity(held)))
          ) {
            fail("LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_DRIFT", "store append CAS failed");
          }
          await assertLock(root, lock, "store-opened");
          mutationFenceCheck();
          mutationStarted = true;
          const write = await storeHandle.write(line, 0, line.length, null);
          if (write.bytesWritten !== line.length) {
            fail(
              "LOCAL_EDIT_PRIVATE_AUTHORITY_MUTATION_UNCERTAIN_TERMINAL",
              "authority store short append is terminal and must not be retried",
            );
          }
          await storeHandle.sync();
          await syncRoot(root, before === undefined ? "store-create" : "store-append");
          const readback = Buffer.alloc(line.length);
          const read = await storeHandle.read(readback, 0, line.length, existingBytes.length);
          if (read.bytesRead !== line.length || !readback.equals(line)) {
            fail(
              "LOCAL_EDIT_PRIVATE_AUTHORITY_MUTATION_UNCERTAIN_TERMINAL",
              "authority store readback is ambiguous and terminal",
            );
          }
          const after = await storeHandle.stat();
          const pathnameAfter = lstatSync(storePath);
          assertPrivateFile(after, "held authority store after append");
          assertPrivateFile(pathnameAfter, "authority store pathname after append");
          if (
            after.size !== existingBytes.length + line.length
            || !sameIdentity(fileIdentity(after), fileIdentity(pathnameAfter))
          ) {
            fail(
              "LOCAL_EDIT_PRIVATE_AUTHORITY_MUTATION_UNCERTAIN_TERMINAL",
              "authority store post-append identity is ambiguous and terminal",
            );
          }
          durableReceipt = Object.freeze({
            sequence: entry.sequence,
            previous_head_sha256: entry.previous_entry_sha256,
            entry_sha256: entry.entry_sha256,
            authority_sha256: entry.authority_sha256,
            append_performed: true,
            fsync_performed: true,
            directory_fsync_performed: true,
            readback_verified: true,
          });
          await postCommitCheck();
          await assertRoot(root, "store-postcheck");
          await assertLock(root, lock, "store-postcheck");
          result = durableReceipt;
        } finally {
          await storeHandle.close();
        }
      } catch (error) {
        primaryError = error;
      }

      try {
        if (
          root !== undefined
          && lock !== undefined
          && (primaryError === undefined || mutationStarted === false)
        ) {
          await releaseLock(root, lock);
          lockFenceState = "REMOVED_DURABLE";
        }
      } catch (error) {
        if (lockFenceState !== "REMOVED_DURABLE") {
          lockFenceState = lock === undefined
            ? "RETAINED_UNVERIFIED"
            : "UNKNOWN_OR_REPLACEMENT_PRESERVED";
        }
        if (primaryError === undefined) primaryError = error;
      }
      try {
        if (lock !== undefined) await lock.handle.close();
      } catch (error) {
        if (primaryError === undefined) primaryError = error;
      }
      try {
        if (root !== undefined) await root.handle.close();
      } catch (error) {
        if (primaryError === undefined) primaryError = error;
      }

      if (primaryError !== undefined) {
        if (
          mutationStarted
          || (fenceCreated && lockFenceState !== "REMOVED_DURABLE")
        ) {
          diagnostics.durable_terminal_appends += 1;
          const terminal = new LocalEditPrivateAuthorityError(
            durableReceipt !== undefined
              ? "LOCAL_EDIT_PRIVATE_AUTHORITY_DURABLE_APPEND_TERMINAL"
              : mutationStarted
                ? "LOCAL_EDIT_PRIVATE_AUTHORITY_MUTATION_UNCERTAIN_TERMINAL"
                : "LOCAL_EDIT_PRIVATE_AUTHORITY_LOCK_FENCE_UNCERTAIN_TERMINAL",
            durableReceipt !== undefined
              ? "authority append is durable; later verification or cleanup failed and retry is forbidden"
              : mutationStarted
                ? "authority store mutation began but durability is uncertain; retry is forbidden"
                : "authority lock fence creation began but ownership or durability is uncertain; retry is forbidden",
          );
          Object.defineProperties(terminal, {
            cause: { value: primaryError, enumerable: false },
            causeCode: { value: primaryError?.code ?? "UNKNOWN", enumerable: true },
            ...(durableReceipt === undefined
              ? {}
              : { durableReceipt: { value: durableReceipt, enumerable: true } }),
            retrySafe: { value: false, enumerable: true },
            lockFenceState: { value: lockFenceState, enumerable: true },
            lockFenceRetained: {
              value: lockFenceState.startsWith("RETAINED_"),
              enumerable: true,
            },
          });
          throw terminal;
        }
        throw primaryError;
      }
      diagnostics.successful_appends += 1;
      return result;
      });
    },
  };
  storeInstances.add(store);
  return Object.freeze(store);
}

function toolResultCallId(event) {
  if (event?.type !== "tool/result" || !Array.isArray(event?.data?.message?.content)) return null;
  const blocks = event.data.message.content.filter((block) => block?.type === "tool-result");
  if (blocks.length !== 1 || typeof blocks[0].toolCallId !== "string") return null;
  return blocks[0].toolCallId;
}

function currentLineage(ctx, tool, exec) {
  if (exec === null || typeof exec !== "object") {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_REGISTRY_EXEC_REQUIRED", "registry execution object required");
  }
  const agent = exec.agent;
  const session = agent?.session;
  if (
    typeof exec.token !== "symbol"
    || typeof exec.callId !== "string"
    || exec.callId.length < 1
    || exec.rootCallId !== exec.callId
    || exec.parent !== undefined
    || exec.name !== LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME
    || !Object.isFrozen(exec.arguments)
    || !(exec.signal instanceof AbortSignal)
    || agent === null
    || typeof agent !== "object"
    || session === null
    || typeof session !== "object"
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_REGISTRY_EXEC_REQUIRED",
      "root registry-minted tool execution shape required",
    );
  }
  if (
    ctx.agents?.currentInitiator?.() !== agent
    || ctx.agents?.get?.(agent.id) !== agent
    || ctx.sessions?.get?.(session.id) !== session
    || agent.session !== session
    || agent.id !== session.id
    || agent.status !== "running"
    || !Array.isArray(ctx.agents?.roots?.())
    || !ctx.agents.roots().includes(agent)
    || ctx.tools?.get?.(exec.name, agent) !== tool
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_LIVE_REGISTRY_REQUIRED",
      "exact current initiator, root agent, session and tool registry identities are required",
    );
  }
  const header = session.header;
  const firstLiveSeq = session.firstLiveSeq;
  if (
    !isRecord(header)
    || header.id !== session.id
    || header.version !== 0
    || header.agentPreset !== "new-media"
    || header.cwd === undefined
    || header.origin !== undefined
    || header.parentSession !== undefined
    || (header.delegationDepth !== undefined && header.delegationDepth !== 0)
    || !Number.isSafeInteger(firstLiveSeq)
    || firstLiveSeq < 0
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_TOP_LEVEL_NEW_MEDIA_REQUIRED",
      "current root top-level new-media session header is required",
    );
  }
  canonicalAbsolutePath(header.cwd, "session.header.cwd");
  const events = session.events;
  if (!Array.isArray(events)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_OPEN_LINEAGE_REQUIRED", "live session events required");
  }
  if (events.some((event, index) => event?.seq !== index)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_OPEN_LINEAGE_REQUIRED", "live session seq continuity drifted");
  }
  let turnStartIndex = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === "turn/start") {
      turnStartIndex = index;
      break;
    }
  }
  const turn = events[turnStartIndex]?.data?.turn;
  if (turnStartIndex < 0 || !Number.isSafeInteger(turn) || turn < 0) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_OPEN_LINEAGE_REQUIRED", "current open turn required");
  }
  const turnStart = events[turnStartIndex];
  if (turnStart.seq < firstLiveSeq) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_REPLAYED_LINEAGE_REJECTED", "turn/start came from seed or replay history");
  }
  const turnTail = events.slice(turnStartIndex + 1);
  if (turnTail.some((event) => event?.type === "turn/end")) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED_LINEAGE", "closed turn cannot capture authority");
  }
  const directHumanEvents = turnTail.filter((event) => (
    event?.type === "user/message" && event?.data?.source?.kind === "user"
  ));
  if (
    directHumanEvents.length !== 1
    || directHumanEvents[0].seq < firstLiveSeq
    || directHumanEvents[0].seq <= turnStart.seq
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_CURRENT_DIRECT_HUMAN_REQUIRED",
      "exactly one current-process direct-human event is required in the open turn",
    );
  }
  const sourceEvent = directHumanEvents[0];
  const sourceKeys = isRecord(sourceEvent.data?.source)
    ? Object.keys(sourceEvent.data.source)
    : [];
  if (
    !Number.isSafeInteger(sourceEvent.time)
    || sourceEvent.time < 0
    || sourceEvent.surfaceOp !== "append"
    || typeof sourceEvent.data?.id !== "string"
    || sourceEvent.data.id.length < 1
    || sourceEvent.data.role !== "user"
    || !Array.isArray(sourceEvent.data.content)
    || sourceEvent.data.content.length !== 1
    || sourceEvent.data.content[0]?.type !== "text"
    || typeof sourceEvent.data.content[0]?.text !== "string"
    || typeof sourceEvent.data.source?.rpcId !== "string"
    || sourceEvent.data.source.rpcId.length < 1
    || sourceKeys.length < 2
    || !sourceKeys.includes("kind")
    || !sourceKeys.includes("rpcId")
    || sourceKeys.some((key) => !["kind", "rpcId", "clientTimeZone"].includes(key))
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_CURRENT_DIRECT_HUMAN_REQUIRED",
      "current-process direct-human event shape is invalid",
    );
  }
  if (sourceEvent.data.source.clientTimeZone !== undefined) {
    let canonicalTimeZone;
    try {
      canonicalTimeZone = new Intl.DateTimeFormat("en-US", {
        timeZone: sourceEvent.data.source.clientTimeZone,
      }).resolvedOptions().timeZone;
    } catch {
      canonicalTimeZone = undefined;
    }
    if (canonicalTimeZone !== sourceEvent.data.source.clientTimeZone) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_CURRENT_DIRECT_HUMAN_REQUIRED",
        "direct-human clientTimeZone must be absent or canonical IANA spelling",
      );
    }
  }
  let stepStartIndex = -1;
  for (let index = events.length - 1; index > turnStartIndex; index -= 1) {
    if (events[index]?.type === "step/start") {
      stepStartIndex = index;
      break;
    }
  }
  const step = events[stepStartIndex]?.data?.step;
  if (
    stepStartIndex < 0
    || events[stepStartIndex]?.data?.turn !== turn
    || !Number.isSafeInteger(step)
    || step < 0
    || events[stepStartIndex].seq < firstLiveSeq
    || events[stepStartIndex].seq <= turnStart.seq
    || sourceEvent.seq <= events[stepStartIndex].seq
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_OPEN_LINEAGE_REQUIRED", "current open step required");
  }
  const stepTail = events.slice(stepStartIndex + 1);
  if (stepTail.some((event) => event?.type === "step/end")) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED_LINEAGE", "closed step cannot capture authority");
  }
  const matchingCalls = stepTail.filter((event) => (
    event?.type === "tool/call" && event?.data?.callId === exec.callId
  ));
  if (matchingCalls.length !== 1) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_UNRESOLVED_CALL_REQUIRED",
      "exactly one current tool/call must bind callId",
    );
  }
  const call = matchingCalls[0];
  if (
    call.data.turn !== turn
    || call.data.step !== step
    || call.data.name !== exec.name
    || typeof call.data.arguments !== "string"
    || call.seq < firstLiveSeq
    || call.seq <= sourceEvent.seq
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CALL_LINEAGE_MISMATCH", "tool call lineage drifted");
  }
  let callArgs;
  try {
    callArgs = parseDuplicateSafeJson(call.data.arguments);
  } catch (error) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CALL_LINEAGE_MISMATCH", `tool call arguments invalid: ${error.message}`);
  }
  if (
    canonicalLocalEditJson(callArgs, "tool/call arguments")
    !== canonicalLocalEditJson(exec.arguments, "registry execution arguments")
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CALL_LINEAGE_MISMATCH", "tool call arguments do not bind exec.arguments");
  }
  if (stepTail.some((event) => toolResultCallId(event) === exec.callId)) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_UNRESOLVED_CALL_REQUIRED",
      "tool call already has a result and cannot be replayed",
    );
  }
  return Object.freeze({
    agent,
    session,
    header,
    events,
    firstLiveSeq,
    turn,
    turnStart,
    sourceEvent,
    step,
    stepStart: events[stepStartIndex],
    call,
  });
}

function validateToolArgs(args) {
  exactKeys(args, [
    "manifestPath",
    "authorityType",
    "expectedAuthorityHeadSha256",
  ], "tool arguments");
  assertManifestPath(args.manifestPath);
  if (!['RIGHTS', 'HUMAN_FINAL_REVIEW'].includes(args.authorityType)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INVALID", "authorityType is unsupported");
  }
  assertSha256(args.expectedAuthorityHeadSha256, "expectedAuthorityHeadSha256");
  return args;
}

function toolOutputSchema() {
  const string = { type: "string" };
  const boolean = { type: "boolean" };
  const integer = { type: "integer" };
  const properties = {
    schema_version: string,
    status: string,
    authority_boundary: string,
    threat_boundary: string,
    local_process_boundary: string,
    authority_type: string,
    authority_id: string,
    authority_sha256: string,
    authority: { type: "object", additionalProperties: true },
    manifest_path: string,
    manifest_raw_sha256: string,
    manifest_semantic_sha256: string,
    asset_closure_sha256: string,
    asset_file_count: integer,
    session_id: string,
    session_first_live_seq: integer,
    turn: integer,
    turn_start_seq: integer,
    source_event_seq: integer,
    source_event_time_ms: integer,
    human_message_id_sha256: string,
    step: integer,
    step_start_seq: integer,
    call_id: string,
    root_call_id: string,
    call_event_seq: integer,
    tool_name: string,
    source_event_sha256: string,
    host_origin_verified: boolean,
    host_origin_verification_scope: string,
    absolute_host_origin_authenticated: boolean,
    wire_human_identity_authenticated: boolean,
    same_process_adversary_resistant: boolean,
    private_agent_catalog_scoped: boolean,
    registry_exec_identity_verified: boolean,
    current_open_lineage_verified: boolean,
    persistence_performed: boolean,
    store_sequence: integer,
    store_previous_head_sha256: string,
    store_entry_sha256: string,
    store_fsync_performed: boolean,
    store_directory_fsync_performed: boolean,
    store_readback_verified: boolean,
    ready_registration_performed: boolean,
    upload_authorized: boolean,
    publish_authorized: boolean,
    production_adopted: boolean,
  };
  return {
    type: "object",
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}

/**
 * Install the sole private 0.6.6 authority capture entry.  The around listener
 * and its WeakMap ticket are closure-private: a raw ToolDefinition.execute,
 * copied exec object, or caller-shaped JSON cannot reach any filesystem work.
 */
export function installLocalEditPrivateAuthorityCapture(ctx, options) {
  if (
    !isRecord(options)
    || Object.keys(options).some((key) => !INSTALL_OPTION_KEYS.has(key))
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INSTALL_INVALID", "install options keys drifted");
  }
  const workspaceRoot = canonicalAbsolutePath(options.workspaceRoot, "workspaceRoot");
  const storeRoot = canonicalAbsolutePath(options.storeRoot, "storeRoot");
  const trustedSourceRoot = canonicalAbsolutePath(options.trustedSourceRoot, "trustedSourceRoot");
  if (
    pathsOverlap(storeRoot, workspaceRoot)
    || pathsOverlap(storeRoot, trustedSourceRoot)
  ) {
    fail(
      "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OVERLAP",
      "private authority store path must be lexically disjoint from workspace and trusted-source trees",
    );
  }
  const clock = options.clock ?? Date.now;
  if (
    typeof clock !== "function"
    || typeof ctx?.on !== "function"
    || typeof ctx?.tools?.register !== "function"
    || typeof ctx?.tools?.get !== "function"
    || typeof ctx?.tools?.schemas !== "function"
    || typeof ctx?.agents?.currentInitiator !== "function"
    || typeof ctx?.agents?.get !== "function"
    || typeof ctx?.agents?.list !== "function"
    || typeof ctx?.agents?.roots !== "function"
    || typeof ctx?.sessions?.get !== "function"
  ) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INSTALL_INVALID", "Host registries and clock are required");
  }
  const store = createPrivateAuthorityStore({ storeRoot, clock });
  if (!isPrivateAuthorityStore(store)) {
    fail("LOCAL_EDIT_PRIVATE_AUTHORITY_INSTALL_INVALID", "private store brand missing");
  }
  const parser = createLocalEditHostEventCandidateParser({ clock });
  const tickets = new WeakMap();
  const consumed = new WeakSet();
  const activeCaptures = new Set();
  let closed = false;
  let tool;
  tool = Object.freeze({
    name: LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME,
    description:
      "Capture one manifest-and-17-file-bound local-edit rights or human-final-review authority from the exact current direct-human DSH turn. This private Host-TCB entry never registers READY, uploads or publishes.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        manifestPath: { type: "string" },
        authorityType: { type: "string", enum: ["RIGHTS", "HUMAN_FINAL_REVIEW"] },
        expectedAuthorityHeadSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      },
      required: ["manifestPath", "authorityType", "expectedAuthorityHeadSha256"],
    },
    output: {
      schema: toolOutputSchema(),
      render: (_args, value) => [{
        type: "text",
        text: `Captured ${value.authority_type} authority ${value.authority_id} within the trusted DSH plugin TCB. READY, upload and publish remain false.`,
      }],
    },
    isConcurrencySafe: () => false,
    async execute(rawArgs, exec) {
      if (closed) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner is closed");
      }
      const ticket = tickets.get(exec);
      if (
        ticket === undefined
        || ticket.exec !== exec
        || ticket.args !== rawArgs
        || exec.arguments !== rawArgs
        || consumed.has(exec)
      ) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_AROUND_GATE_REQUIRED",
          "exact private tools/execute around-gate ticket is required before filesystem access",
        );
      }
      consumed.add(exec);
      let settleActive;
      const active = new Promise((resolveActive) => {
        settleActive = resolveActive;
      });
      activeCaptures.add(active);
      try {
        const args = validateToolArgs(rawArgs);
        const live = currentLineage(ctx, tool, exec);
      if (live.header.cwd !== workspaceRoot) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_WORKSPACE_MISMATCH", "current session cwd is not bound workspace");
      }
      const lineageNow = clock();
      if (
        !Number.isSafeInteger(lineageNow)
        || lineageNow < 0
        || live.sourceEvent.time > lineageNow
        || lineageNow - live.sourceEvent.time > LOCAL_EDIT_AUTHORITY_MAX_EVENT_AGE_MS
      ) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_EVENT_STALE",
          "current direct-human event is stale, future-dated or the Host clock is invalid",
        );
      }
      if (exec.signal.aborted) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_ABORTED", "authority capture aborted before filesystem access");
      }
        const boundManifest = await openLocalEditCanonicalManifest(workspaceRoot, args.manifestPath);
        let closure;
        try {
        closure = await openAssetClosure({
          workspaceRoot,
          trustedSourceRoot,
          manifestPath: args.manifestPath,
          boundManifest,
        });
        await boundManifest.assertEndCas();
        await closure.assertEndCas();
        const fixtureExec = {
          agent: {
            session: {
              id: live.session.id,
              header: live.session.header,
              events: live.session.events,
            },
          },
        };
        const parserCandidate = args.authorityType === "RIGHTS"
          ? parser.parseRightsCandidate(fixtureExec, boundManifest.manifest)
          : parser.parseHumanFinalReviewCandidate(fixtureExec, boundManifest.manifest);
        const authority = buildAuthority({
          authorityType: args.authorityType,
          parserCandidate,
          manifestBinding: boundManifest,
          assetClosureSha256: closure.closureSha256,
        });
        const sourceEventSha256 = authority.source_event_sha256;
        const receipt = await store.append({
          authority_type: args.authorityType,
          manifest_raw_sha256: boundManifest.rawSha256,
          manifest_semantic_sha256: boundManifest.semanticSha256,
          asset_closure_sha256: closure.closureSha256,
          session_id: live.session.id,
          session_first_live_seq: live.firstLiveSeq,
          turn: live.turn,
          turn_start_seq: live.turnStart.seq,
          source_event_seq: live.sourceEvent.seq,
          source_event_time_ms: live.sourceEvent.time,
          human_message_id_sha256: sha256(Buffer.from(live.sourceEvent.data.id, "utf8")),
          step: live.step,
          step_start_seq: live.stepStart.seq,
          call_id: exec.callId,
          root_call_id: exec.rootCallId,
          call_event_seq: live.call.seq,
          tool_name: exec.name,
          source_event_sha256: sourceEventSha256,
          authority,
        }, {
          expectedHeadSha256: args.expectedAuthorityHeadSha256,
          preCommitCheck: async () => {
            if (closed) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner closed before append");
            }
            if (exec.signal.aborted) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_ABORTED", "authority capture aborted before append");
            }
            currentLineage(ctx, tool, exec);
            await boundManifest.assertEndCas();
            await closure.assertEndCas();
          },
          mutationFenceCheck: () => {
            if (closed) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner closed at mutation fence");
            }
            if (exec.signal.aborted) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_ABORTED", "authority capture aborted at mutation fence");
            }
          },
          postCommitCheck: async () => {
            if (exec.signal.aborted) {
              fail("LOCAL_EDIT_PRIVATE_AUTHORITY_ABORTED", "authority capture aborted after append");
            }
            currentLineage(ctx, tool, exec);
            await boundManifest.assertEndCas();
            await closure.assertEndCas();
          },
        });
        return deepFreeze({
          schema_version: LOCAL_EDIT_PRIVATE_AUTHORITY_RECEIPT_SCHEMA,
          status: LOCAL_EDIT_PRIVATE_AUTHORITY_BOUNDARY,
          authority_boundary: LOCAL_EDIT_PRIVATE_AUTHORITY_BOUNDARY,
          threat_boundary: LOCAL_EDIT_PRIVATE_AUTHORITY_THREAT_BOUNDARY,
          local_process_boundary: LOCAL_EDIT_PRIVATE_AUTHORITY_LOCAL_PROCESS_BOUNDARY,
          authority_type: args.authorityType,
          authority_id: authority.authority_id,
          authority_sha256: receipt.authority_sha256,
          authority,
          manifest_path: args.manifestPath,
          manifest_raw_sha256: boundManifest.rawSha256,
          manifest_semantic_sha256: boundManifest.semanticSha256,
          asset_closure_sha256: closure.closureSha256,
          asset_file_count: closure.fileCount,
          session_id: live.session.id,
          session_first_live_seq: live.firstLiveSeq,
          turn: live.turn,
          turn_start_seq: live.turnStart.seq,
          source_event_seq: live.sourceEvent.seq,
          source_event_time_ms: live.sourceEvent.time,
          human_message_id_sha256: sha256(Buffer.from(live.sourceEvent.data.id, "utf8")),
          step: live.step,
          step_start_seq: live.stepStart.seq,
          call_id: exec.callId,
          root_call_id: exec.rootCallId,
          call_event_seq: live.call.seq,
          tool_name: exec.name,
          source_event_sha256: sourceEventSha256,
          host_origin_verified: true,
          host_origin_verification_scope: "TRUSTED_PLUGIN_TCB_LINEAGE_BOUND",
          absolute_host_origin_authenticated: false,
          wire_human_identity_authenticated: false,
          same_process_adversary_resistant: false,
          private_agent_catalog_scoped: true,
          registry_exec_identity_verified: true,
          current_open_lineage_verified: true,
          persistence_performed: true,
          store_sequence: receipt.sequence,
          store_previous_head_sha256: receipt.previous_head_sha256,
          store_entry_sha256: receipt.entry_sha256,
          store_fsync_performed: receipt.fsync_performed,
          store_directory_fsync_performed: receipt.directory_fsync_performed,
          store_readback_verified: receipt.readback_verified,
          ready_registration_performed: false,
          upload_authorized: false,
          publish_authorized: false,
          production_adopted: false,
        });
        } finally {
          await closeLocalEditPrivateAuthorityResources([closure, boundManifest]);
        }
      } finally {
        activeCaptures.delete(active);
        settleActive();
      }
    },
  });

  const registrations = new Map();
  const catalogMasks = new Map();
  const disposeRegistration = (registration) => {
    let firstError;
    try {
      if (typeof registration.disposeAround === "function") registration.disposeAround();
    } catch (error) {
      firstError = error;
    }
    try {
      if (typeof registration.disposeTool === "function") registration.disposeTool();
    } catch (error) {
      if (firstError === undefined) firstError = error;
    }
    if (firstError !== undefined) throw firstError;
  };
  const eligibleCatalogAgent = (agent) => {
    const session = agent?.session;
    const header = session?.header;
    return agent !== null
      && typeof agent === "object"
      && session !== null
      && typeof session === "object"
      && isRecord(header)
      && header.id === session.id
      && agent.id === session.id
      && header.version === 0
      && header.agentPreset === "new-media"
      && header.cwd === workspaceRoot
      && header.origin === undefined
      && header.parentSession === undefined
      && (header.delegationDepth === undefined || header.delegationDepth === 0)
      && Number.isSafeInteger(session.firstLiveSeq)
      && session.firstLiveSeq >= 0
      && ctx.agents.get(agent.id) === agent
      && ctx.sessions.get(session.id) === session
      && ctx.agents.roots().includes(agent);
  };

  const inspectCatalog = (agent) => {
    let visible;
    let schemas;
    try {
      visible = ctx.tools.get(LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME, agent);
      schemas = ctx.tools.schemas(agent);
    } catch (error) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
        `agent catalog could not be verified: ${error.message}`,
      );
    }
    if (!Array.isArray(schemas)) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
        "agent catalog schemas must be an array",
      );
    }
    return Object.freeze({
      definition_visible: visible !== undefined,
      schema_visible: schemas.some(
        (schema) => schema?.name === LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME,
      ),
    });
  };

  const assertIneligibleCatalogInvisible = (agent) => {
    if (eligibleCatalogAgent(agent)) return;
    const visibility = inspectCatalog(agent);
    if (visibility.definition_visible || visibility.schema_visible) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
        "ineligible child, fork or other agent must not inherit the private authority tool",
      );
    }
  };

  const disposeCatalogMask = (mask) => {
    let firstError;
    try {
      if (typeof mask.disposeRestriction === "function") mask.disposeRestriction();
    } catch (error) {
      firstError = error;
    }
    try {
      if (typeof mask.disposeGuard === "function") mask.disposeGuard();
    } catch (error) {
      if (firstError === undefined) firstError = error;
    }
    if (firstError !== undefined) throw firstError;
  };

  const maskAnomalousIneligibleCatalog = (agent) => {
    if (eligibleCatalogAgent(agent)) return false;
    const visibility = inspectCatalog(agent);
    if (!visibility.definition_visible && !visibility.schema_visible) return false;
    if (
      typeof agent?.ctx?.tools?.guard !== "function"
      || typeof agent?.ctx?.tools?.restrict !== "function"
    ) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
        "an inherited private catalog requires scoped guard and restriction support",
      );
    }
    if (catalogMasks.has(agent)) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
        "anomalous catalog mask already exists but the private tool is still visible",
      );
    }
    const mask = {
      disposeGuard: undefined,
      disposeRestriction: undefined,
    };
    catalogMasks.set(agent, mask);
    try {
      mask.disposeGuard = agent.ctx.tools.guard((exec) => (
        exec?.name === LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME
          ? LOCAL_EDIT_PRIVATE_AUTHORITY_INELIGIBLE_CATALOG_GUARD_REASON
          : undefined
      ));
      mask.disposeRestriction = agent.ctx.tools.restrict({
        deny: [LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME],
      });
      assertIneligibleCatalogInvisible(agent);
      return true;
    } catch (error) {
      catalogMasks.delete(agent);
      try {
        disposeCatalogMask(mask);
      } catch {
        // Preserve the mask installation failure; both disposers were attempted.
      }
      throw error;
    }
  };

  const registerEligibleAgent = (agent) => {
    if (closed || !eligibleCatalogAgent(agent) || registrations.has(agent)) return false;
    if (
      typeof agent.ctx?.tools?.register !== "function"
      || typeof agent.ctx?.on !== "function"
      || ctx.tools.get(LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME) !== undefined
    ) {
      fail(
        "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
        "authority tool requires an unshadowed agent-scoped catalog and listener",
      );
    }
    let disposeTool;
    let disposeAround;
    try {
      disposeTool = agent.ctx.tools.register(tool);
      disposeAround = agent.ctx.on("tools/execute", async (exec, next) => {
        if (exec?.name !== LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME) return next();
        if (exec.agent !== agent) {
          fail(
            "LOCAL_EDIT_PRIVATE_AUTHORITY_SCOPE_MISMATCH",
            "private authority around listener only accepts its exact registered root agent",
          );
        }
        if (closed) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner is closed");
        }
        const live = currentLineage(ctx, tool, exec);
        if (live.agent !== agent || live.header.cwd !== workspaceRoot) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_WORKSPACE_MISMATCH", "scoped agent or workspace drifted");
        }
        if (tickets.has(exec) || consumed.has(exec)) {
          fail("LOCAL_EDIT_PRIVATE_AUTHORITY_EXEC_REPLAY", "registry execution ticket replay rejected");
        }
        const ticket = Object.freeze({ exec, args: exec.arguments, token: exec.token });
        tickets.set(exec, ticket);
        try {
          return await next();
        } finally {
          tickets.delete(exec);
        }
      });
      if (
        ctx.tools.get(LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME) !== undefined
        || ctx.tools.get(LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME, agent) !== tool
      ) {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_PRIVATE_CATALOG_REQUIRED",
          "authority tool leaked globally or failed exact scoped registration",
        );
      }
      registrations.set(agent, { disposeAround, disposeTool });
      return true;
    } catch (error) {
      try {
        disposeRegistration({ disposeAround, disposeTool });
      } catch {
        // Preserve the registration failure; both disposers were attempted.
      }
      throw error;
    }
  };

  const disposeAgentState = (agent) => {
    const registration = registrations.get(agent);
    const mask = catalogMasks.get(agent);
    if (registration !== undefined) registrations.delete(agent);
    if (mask !== undefined) catalogMasks.delete(agent);
    let firstError;
    try {
      if (registration !== undefined) disposeRegistration(registration);
    } catch (error) {
      firstError = error;
    }
    try {
      if (mask !== undefined) disposeCatalogMask(mask);
    } catch (error) {
      if (firstError === undefined) firstError = error;
    }
    if (firstError !== undefined) throw firstError;
  };

  let disposeAgentCreated;
  let disposeAgentDisposed;
  const rollbackBootstrap = () => {
    closed = true;
    try {
      if (typeof disposeAgentCreated === "function") disposeAgentCreated();
    } catch {}
    try {
      if (typeof disposeAgentDisposed === "function") disposeAgentDisposed();
    } catch {}
    for (const [agent, registration] of registrations) {
      registrations.delete(agent);
      try {
        disposeRegistration(registration);
      } catch {}
    }
    for (const [agent, mask] of catalogMasks) {
      catalogMasks.delete(agent);
      try {
        disposeCatalogMask(mask);
      } catch {}
    }
  };
  try {
    disposeAgentCreated = ctx.on("agent/created", ({ agent, signal }) => {
      if (closed) return;
      signal?.throwIfAborted?.();
      try {
        if (eligibleCatalogAgent(agent)) registerEligibleAgent(agent);
        else maskAnomalousIneligibleCatalog(agent);
        signal?.throwIfAborted?.();
      } catch (error) {
        try {
          disposeAgentState(agent);
        } catch {
          // Preserve the creation failure; both agent-scoped disposers ran.
        }
        throw error;
      }
    }, { prepend: true });
    disposeAgentDisposed = ctx.on("agent/disposed", ({ agent }) => {
      disposeAgentState(agent);
    });
    for (const agent of ctx.agents.roots()) registerEligibleAgent(agent);
    for (const agent of ctx.agents.list()) {
      if (!registrations.has(agent)) assertIneligibleCatalogInvisible(agent);
    }
  } catch (error) {
    rollbackBootstrap();
    throw error;
  }

  let closePromise;
  const closeOwner = () => {
    if (closePromise !== undefined) return closePromise;
    closed = true;
    closePromise = (async () => {
      let firstError;
      try {
        if (typeof disposeAgentCreated === "function") disposeAgentCreated();
      } catch (error) {
        firstError = error;
      }
      try {
        if (typeof disposeAgentDisposed === "function") disposeAgentDisposed();
      } catch (error) {
        if (firstError === undefined) firstError = error;
      }
      for (const [agent, registration] of registrations) {
        registrations.delete(agent);
        try {
          disposeRegistration(registration);
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      for (const [agent, mask] of catalogMasks) {
        catalogMasks.delete(agent);
        try {
          disposeCatalogMask(mask);
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      await Promise.all([...activeCaptures]);
      if (firstError !== undefined) throw firstError;
    })();
    return closePromise;
  };

  return Object.freeze({
    toolName: LOCAL_EDIT_PRIVATE_AUTHORITY_TOOL_NAME,
    authorityBoundary: LOCAL_EDIT_PRIVATE_AUTHORITY_BOUNDARY,
    threatBoundary: LOCAL_EDIT_PRIVATE_AUTHORITY_THREAT_BOUNDARY,
    localProcessBoundary: LOCAL_EDIT_PRIVATE_AUTHORITY_LOCAL_PROCESS_BOUNDARY,
    catalogScope:
      "ALPHA1_AGENT_CREATED_SIBLING_ROOT_ONLY_ANOMALOUS_ANCESTRY_MASKED_CREATION_FAILURE_VETOES_AGENT",
    async readBundle(bindings) {
      if (closed) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner is closed");
      }
      let settleActive;
      const active = new Promise((resolveActive) => {
        settleActive = resolveActive;
      });
      activeCaptures.add(active);
      try {
        return await store.readBundle(bindings);
      } finally {
        activeCaptures.delete(active);
        settleActive();
      }
    },
    async withStableBundle(bindings, callback) {
      if (closed) {
        fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner is closed");
      }
      if (typeof callback !== "function") {
        fail(
          "LOCAL_EDIT_PRIVATE_AUTHORITY_STORE_OPTIONS_INVALID",
          "withStableBundle callback must be a function",
        );
      }
      let settleActive;
      const active = new Promise((resolveActive) => {
        settleActive = resolveActive;
      });
      activeCaptures.add(active);
      return settleLocalEditPrivateAuthorityBundleLease({
        operation: () => store.withStableBundle(bindings, async (lease) => {
          if (closed) {
            fail("LOCAL_EDIT_PRIVATE_AUTHORITY_CLOSED", "authority capture owner closed before bundle lease");
          }
          return callback(lease);
        }),
        cleanup: () => {
          activeCaptures.delete(active);
          settleActive();
        },
        scope: "owner",
      });
    },
    diagnostics: () => store.diagnostics(),
    close: closeOwner,
  });
}
