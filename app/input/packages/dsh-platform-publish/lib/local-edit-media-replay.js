import { constants as fsConstants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, parse, relative, resolve, sep } from "node:path";

import {
  LOCAL_EDIT_PLATFORMS,
  LOCAL_EDIT_PROFILE,
  LOCAL_EDIT_MAX_MEDIA_BYTES,
  assertLocalEditPublishManifest,
} from "./local-edit-contracts.js";
import { localEditCanonicalSha256 } from "./local-edit-secure-json.js";

export const LOCAL_EDIT_MEDIA_REPLAY_REQUEST_SCHEMA = "baishang-local-edit-media-replay-request.v1";
export const LOCAL_EDIT_MEDIA_REPLAY_PROVIDER_SCHEMA = "baishang-local-edit-media-replay-provider.v1";
export const LOCAL_EDIT_MEDIA_REPLAY_RECEIPT_SCHEMA = "baishang-local-edit-media-replay-receipt.v1";
export const LOCAL_EDIT_MEDIA_REPLAY_FIXED_AUDIO_PROFILE = Object.freeze({
  schema_version: "baishang-local-edit-fixed-audio-perceptual-profile.v1",
  sample_format: "s16le",
  sample_rate_hz: 16000,
  channels: 1,
  window_samples: 1600,
  maximum_media_duration_ms: 600_000,
  maximum_pcm_samples: 9_600_000,
  feature_sample_stride: 8,
  sample_delta_max: 1600,
  rms_mae_max_scaled_1e9: 80_000_000,
  zcr_mae_max_scaled_1e9: 80_000_000,
  autocorrelation_lags: Object.freeze([1, 2, 4, 8, 16, 32]),
  autocorrelation_mae_max_scaled_1e9: 80_000_000,
  autocorrelation_p95_max_scaled_1e9: 250_000_000,
  difference_energy_ratio_mae_max_scaled_1e9: 30_000_000,
  direct_cross_correlation_lags: Object.freeze([
    -32, -16, -8, -4, -2, -1, 0, 1, 2, 4, 8, 16, 32,
  ]),
  direct_cross_correlation_mean_min_scaled_1e9: 900_000_000,
  direct_cross_correlation_p05_min_scaled_1e9: 800_000_000,
});
export const LOCAL_EDIT_MEDIA_REPLAY_FIXED_AUDIO_PROFILE_SHA256 = localEditCanonicalSha256(
  LOCAL_EDIT_MEDIA_REPLAY_FIXED_AUDIO_PROFILE,
  "fixed media audio perceptual profile",
);

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;
const READ_SIZE = 1024 * 1024;

const PACKAGE_ASSETS = Object.freeze([
  ["clean", "clean_video"],
  ["final", "final_video"],
  ["content_manifest", "content_manifest"],
  ["edit_plan", "edit_plan"],
  ["checksum_manifest", "checksum_manifest"],
  ["ffprobe", "ffprobe"],
  ["packaging_qc", "packaging_qc"],
  ["machine_qc", "machine_qc"],
  ["visual_evidence", "visual_evidence"],
  ["human_final_review", "human_final_review"],
  ["rights_attestation", "rights_attestation"],
  ["source_edit_lineage", "source_edit_lineage"],
]);

export class LocalEditMediaReplayError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditMediaReplayError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditMediaReplayError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function deepFreeze(value) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_MEDIA_REPLAY_INVALID", `${label} must be an object`);
  const actual = Object.keys(value);
  if (actual.length !== expected.length || !expected.every((key) => actual.includes(key))) {
    fail("LOCAL_EDIT_MEDIA_REPLAY_INVALID", `${label} keys must be exact`);
  }
  return value;
}

function assertSha256(value, label) {
  if (typeof value !== "string" || !SHA256.test(value)) {
    fail("LOCAL_EDIT_MEDIA_REPLAY_INVALID", `${label} must be a lowercase SHA-256`);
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

function noFollowFlags(flags) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail("LOCAL_EDIT_MEDIA_PATH_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return flags | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function directoryFlags() {
  if (!Number.isInteger(fsConstants.O_DIRECTORY)) {
    fail("LOCAL_EDIT_MEDIA_PATH_UNSUPPORTED", "O_DIRECTORY is required");
  }
  return noFollowFlags(fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
}

async function assertDirectoryBindings(directories, label) {
  for (const directory of directories) {
    let pathname;
    let canonical;
    try {
      pathname = lstatSync(directory.path);
      canonical = realpathSync(directory.path);
    } catch (error) {
      fail("LOCAL_EDIT_MEDIA_DIRECTORY_DRIFT", `${label} directory disappeared: ${error.message}`);
    }
    const held = await directory.handle.stat();
    if (
      !pathname.isDirectory()
      || pathname.isSymbolicLink()
      || !held.isDirectory()
      || canonical !== directory.path
      || !sameIdentity(directory.identity, directoryIdentity(pathname))
      || !sameIdentity(directory.identity, directoryIdentity(held))
    ) {
      fail("LOCAL_EDIT_MEDIA_DIRECTORY_DRIFT", `${label} root or parent identity changed`);
    }
  }
}

async function closeDirectoryBindings(directories) {
  let firstError;
  for (const directory of [...directories].reverse()) {
    try {
      await directory.handle.close();
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) throw firstError;
}

async function openDirectoryBindings(paths, label) {
  const directories = [];
  try {
    for (const directoryPath of paths) {
      let before;
      let canonical;
      try {
        before = lstatSync(directoryPath);
        canonical = realpathSync(directoryPath);
      } catch (error) {
        fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label} directory is unavailable: ${error.message}`);
      }
      if (!before.isDirectory() || before.isSymbolicLink() || canonical !== directoryPath) {
        fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label} directory chain must be canonical and non-symlink`);
      }
      const handle = await open(directoryPath, directoryFlags());
      const held = await handle.stat();
      const expected = directoryIdentity(before);
      if (!held.isDirectory() || !sameIdentity(expected, directoryIdentity(held))) {
        await handle.close();
        fail("LOCAL_EDIT_MEDIA_DIRECTORY_DRIFT", `${label} directory changed while opened`);
      }
      directories.push({ path: directoryPath, handle, identity: directoryIdentity(held) });
      await assertDirectoryBindings(directories, `${label} START CAS`);
    }
    return {
      directories,
      async assert(stage) {
        await assertDirectoryBindings(directories, `${label} ${stage}`);
      },
      async close() {
        await closeDirectoryBindings(directories);
      },
    };
  } catch (error) {
    try {
      await closeDirectoryBindings(directories);
    } catch {
      // Preserve the open/binding failure after best-effort cleanup.
    }
    throw error;
  }
}

function ancestorDirectoryPaths(path) {
  const root = parse(path).root;
  const paths = [root];
  let current = root;
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    current = resolve(current, part);
    paths.push(current);
  }
  return paths;
}

async function openCanonicalDirectory(path, label) {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) {
    fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label} must be an absolute path`);
  }
  const absolute = resolve(path);
  const chain = await openDirectoryBindings(ancestorDirectoryPaths(absolute), label);
  return Object.freeze({ path: absolute, chain });
}

function isInside(root, candidate) {
  const value = relative(root, candidate);
  return value === "" || (value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value));
}

async function openRelativeParentBinding(path, rootBinding, label) {
  if (!isInside(rootBinding.path, path)) {
    fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label} escapes its trusted root`);
  }
  await rootBinding.chain.assert(`${label} root pre-parent-open`);
  const relativeParent = relative(rootBinding.path, dirname(path));
  const paths = [];
  let current = rootBinding.path;
  for (const part of relativeParent === "" ? [] : relativeParent.split(sep)) {
    current = resolve(current, part);
    paths.push(current);
  }
  const childChain = await openDirectoryBindings(paths, `${label} relative parent`);
  return {
    async assert(stage) {
      await rootBinding.chain.assert(`${label} ${stage}`);
      await childChain.assert(stage);
    },
    async close() {
      await childChain.close();
    },
  };
}

function identity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    size: info.size,
    uid: info.uid,
    gid: info.gid,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
  };
}

function sameIdentity(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.size === right.size
    && left.uid === right.uid
    && left.gid === right.gid
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

async function digestHandle(handle, size, label) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(READ_SIZE, Math.max(1, size)));
  let position = 0;
  while (position < size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position);
    if (bytesRead < 1) fail("LOCAL_EDIT_MEDIA_DRIFT", `${label} was truncated while held`);
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return hash.digest("hex");
}

async function openBoundMediaFile(path, expectedSha256, allowedRoot, label, expectedSize) {
  assertSha256(expectedSha256, `${label}.sha256`);
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) {
    fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label}.path must be absolute`);
  }
  const absolute = resolve(path);
  const parentBinding = await openRelativeParentBinding(absolute, allowedRoot, label);
  let before;
  let handle;
  try {
    await parentBinding.assert("pre-leaf-open");
    try {
      before = lstatSync(absolute);
    } catch (error) {
      fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label} is unavailable: ${error.message}`);
    }
    if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > LOCAL_EDIT_MAX_MEDIA_BYTES) {
      fail("LOCAL_EDIT_MEDIA_PATH_INVALID", `${label} must be a non-empty bounded regular file`);
    }
    const flags = noFollowFlags(fsConstants.O_RDONLY);
    handle = await open(absolute, flags);
    const opened = await handle.stat();
    if (!opened.isFile() || !sameIdentity(identity(before), identity(opened))) {
      fail("LOCAL_EDIT_MEDIA_DRIFT", `${label} changed while opened`);
    }
    if (expectedSize !== undefined && opened.size !== expectedSize) {
      fail("LOCAL_EDIT_MEDIA_BINDING_MISMATCH", `${label} size does not match the manifest`);
    }
    const sha256 = await digestHandle(handle, opened.size, label);
    if (sha256 !== expectedSha256) {
      fail("LOCAL_EDIT_MEDIA_BINDING_MISMATCH", `${label} SHA-256 does not match the manifest`);
    }
    return {
      role: label,
      path: absolute,
      handle,
      fd: handle.fd,
      sha256,
      size: opened.size,
      identity: identity(opened),
      parentBinding,
    };
  } catch (error) {
    if (handle !== undefined) await handle.close();
    await parentBinding.close();
    throw error;
  }
}

async function assertHeldFileUnchanged(bound) {
  await bound.parentBinding.assert("END-start");
  const held = identity(await bound.handle.stat());
  let pathname;
  try {
    pathname = identity(lstatSync(bound.path));
  } catch (error) {
    fail("LOCAL_EDIT_MEDIA_DRIFT", `${bound.role} pathname disappeared: ${error.message}`);
  }
  if (!sameIdentity(bound.identity, held) || !sameIdentity(bound.identity, pathname)) {
    fail("LOCAL_EDIT_MEDIA_DRIFT", `${bound.role} identity changed during replay`);
  }
  if (await digestHandle(bound.handle, bound.size, bound.role) !== bound.sha256) {
    fail("LOCAL_EDIT_MEDIA_DRIFT", `${bound.role} bytes changed during replay`);
  }
  await bound.parentBinding.assert("END-complete");
}

async function assertHeldReplayResources({ files, sourceRoots, canonicalPackageRoot }) {
  for (const file of files) await assertHeldFileUnchanged(file);
  for (const [index, root] of sourceRoots.entries()) {
    await root.chain.assert(`trustedSourceRoots[${index}] END CAS`);
  }
  await canonicalPackageRoot.chain.assert("packageRoot END CAS");
}

async function closeHeldReplayResources({ files, sourceRoots, canonicalPackageRoot }) {
  let firstError;
  const attempt = async (operation) => {
    try {
      await operation();
    } catch (error) {
      firstError ??= error;
    }
  };
  for (const file of [...files].reverse()) {
    await attempt(() => file.handle.close());
    await attempt(() => file.parentBinding.close());
  }
  for (const root of [...sourceRoots].reverse()) {
    await attempt(() => root.chain.close());
  }
  if (canonicalPackageRoot !== undefined) {
    await attempt(() => canonicalPackageRoot.chain.close());
  }
  if (firstError !== undefined) throw firstError;
}

function packageAssetRows(manifest) {
  const rows = PACKAGE_ASSETS.map(([role, key]) => ({ role, ...manifest[key] }));
  for (const platform of LOCAL_EDIT_PLATFORMS) {
    rows.push({ role: `platform_copy_${platform}`, ...manifest.platform_copy[platform] });
  }
  for (const key of ["portrait_3_4", "landscape_4_3"]) {
    rows.push({ role: `cover_${key}`, ...manifest.covers[key] });
  }
  return rows;
}

export function localEditManifestAssetClosureSha256(manifest) {
  assertLocalEditPublishManifest(manifest);
  const rows = packageAssetRows(manifest)
    .map((asset) => ({ role: asset.role, path: asset.path, sha256: asset.sha256 }))
    .sort((left, right) => left.role.localeCompare(right.role));
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function validateProviderEvidence(value, bindings, expectedProviderSha256) {
  exactKeys(value, [
    "schema_version",
    "provider",
    "inputs",
    "final_probe",
    "full_decode",
    "source_to_clean",
    "clean_to_final",
    "controls",
  ], "provider evidence");
  if (value.schema_version !== LOCAL_EDIT_MEDIA_REPLAY_PROVIDER_SCHEMA) {
    fail("LOCAL_EDIT_MEDIA_REPLAY_INVALID", "provider evidence schema is unsupported");
  }

  exactKeys(value.provider, ["name", "version", "sha256"], "provider evidence.provider");
  if (!SAFE_PROVIDER.test(value.provider.name) || !SAFE_PROVIDER.test(value.provider.version)) {
    fail("LOCAL_EDIT_MEDIA_REPLAY_INVALID", "provider identity is invalid");
  }
  assertSha256(value.provider.sha256, "provider evidence.provider.sha256");
  if (value.provider.sha256 !== expectedProviderSha256) {
    fail("LOCAL_EDIT_MEDIA_BINDING_MISMATCH", "provider SHA-256 is not the pinned provider");
  }

  exactKeys(value.inputs, [
    "source_sha256",
    "clean_sha256",
    "final_sha256",
    "edit_plan_sha256",
    "asset_closure_sha256",
  ], "provider evidence.inputs");
  for (const [key, expected] of Object.entries(bindings)) {
    if (value.inputs[key] !== expected) {
      fail("LOCAL_EDIT_MEDIA_BINDING_MISMATCH", `provider evidence.inputs.${key} drifted`);
    }
  }

  exactKeys(value.final_probe, ["input_sha256", "video_stream_count", "audio_stream_count", "other_stream_count", "duration_ms"], "provider evidence.final_probe");
  if (
    value.final_probe.input_sha256 !== bindings.final_sha256
    || value.final_probe.video_stream_count !== 1
    || value.final_probe.audio_stream_count !== 1
    || value.final_probe.other_stream_count !== 0
    || !Number.isSafeInteger(value.final_probe.duration_ms)
    || value.final_probe.duration_ms < 1
  ) {
    fail("LOCAL_EDIT_MEDIA_PROBE_FAILED", "final media must have exactly one video and one audio stream");
  }

  exactKeys(value.full_decode, ["source", "clean", "final"], "provider evidence.full_decode");
  for (const role of ["source", "clean", "final"]) {
    exactKeys(value.full_decode[role], ["input_sha256", "status", "decode_errors"], `provider evidence.full_decode.${role}`);
    if (
      value.full_decode[role].input_sha256 !== bindings[`${role}_sha256`]
      || value.full_decode[role].status !== "PASS_FULL_DECODE"
      || value.full_decode[role].decode_errors !== 0
    ) {
      fail("LOCAL_EDIT_MEDIA_DECODE_FAILED", `${role} media did not pass full decode`);
    }
  }

  exactKeys(value.source_to_clean, [
    "source_sha256",
    "clean_sha256",
    "edit_plan_sha256",
    "segment_count",
    "video_lineage_sha256",
    "audio_lineage_sha256",
    "audio_profile_schema_version",
    "audio_profile_sha256",
    "audio_window_samples",
    "audio_maximum_media_duration_ms",
    "audio_maximum_pcm_samples",
    "audio_direct_cross_correlation_lags",
    "audio_direct_cross_correlation_sample_stride",
    "audio_direct_cross_correlation_mean_scaled_1e9",
    "audio_direct_cross_correlation_p05_scaled_1e9",
    "audio_direct_cross_correlation_mean_min_scaled_1e9",
    "audio_direct_cross_correlation_p05_min_scaled_1e9",
    "status",
  ], "provider evidence.source_to_clean");
  assertSha256(value.source_to_clean.video_lineage_sha256, "provider evidence.source_to_clean.video_lineage_sha256");
  assertSha256(value.source_to_clean.audio_lineage_sha256, "provider evidence.source_to_clean.audio_lineage_sha256");
  assertSha256(value.source_to_clean.audio_profile_sha256, "provider evidence.source_to_clean.audio_profile_sha256");
  if (
    value.source_to_clean.source_sha256 !== bindings.source_sha256
    || value.source_to_clean.clean_sha256 !== bindings.clean_sha256
    || value.source_to_clean.edit_plan_sha256 !== bindings.edit_plan_sha256
    || !Number.isSafeInteger(value.source_to_clean.segment_count)
    || value.source_to_clean.segment_count < 1
    || value.source_to_clean.audio_profile_schema_version
      !== "baishang-local-edit-fixed-audio-perceptual-profile.v1"
    || value.source_to_clean.audio_profile_sha256
      !== LOCAL_EDIT_MEDIA_REPLAY_FIXED_AUDIO_PROFILE_SHA256
    || value.source_to_clean.audio_window_samples !== 1600
    || value.source_to_clean.audio_maximum_media_duration_ms !== 600_000
    || value.source_to_clean.audio_maximum_pcm_samples !== 9_600_000
    || !Array.isArray(value.source_to_clean.audio_direct_cross_correlation_lags)
    || value.source_to_clean.audio_direct_cross_correlation_lags.length !== 13
    || ![-32, -16, -8, -4, -2, -1, 0, 1, 2, 4, 8, 16, 32].every(
      (lag, index) => value.source_to_clean.audio_direct_cross_correlation_lags[index] === lag,
    )
    || value.source_to_clean.audio_direct_cross_correlation_sample_stride !== 8
    || !Number.isSafeInteger(value.source_to_clean.audio_direct_cross_correlation_mean_scaled_1e9)
    || !Number.isSafeInteger(value.source_to_clean.audio_direct_cross_correlation_p05_scaled_1e9)
    || value.source_to_clean.audio_direct_cross_correlation_mean_scaled_1e9 > 1_000_000_000
    || value.source_to_clean.audio_direct_cross_correlation_p05_scaled_1e9 > 1_000_000_000
    || value.source_to_clean.audio_direct_cross_correlation_mean_min_scaled_1e9 !== 900_000_000
    || value.source_to_clean.audio_direct_cross_correlation_p05_min_scaled_1e9 !== 800_000_000
    || value.source_to_clean.audio_direct_cross_correlation_mean_scaled_1e9
      < value.source_to_clean.audio_direct_cross_correlation_mean_min_scaled_1e9
    || value.source_to_clean.audio_direct_cross_correlation_p05_scaled_1e9
      < value.source_to_clean.audio_direct_cross_correlation_p05_min_scaled_1e9
    || value.source_to_clean.status !== "PASS_BOUNDED_PERCEPTUAL_AV_LINEAGE"
  ) {
    fail("LOCAL_EDIT_MEDIA_LINEAGE_FAILED", "source to clean bounded perceptual lineage is invalid");
  }

  exactKeys(value.clean_to_final, [
    "clean_sha256",
    "final_sha256",
    "pcm_sha256",
    "visual_derivation_sha256",
    "status",
  ], "provider evidence.clean_to_final");
  assertSha256(value.clean_to_final.pcm_sha256, "provider evidence.clean_to_final.pcm_sha256");
  assertSha256(value.clean_to_final.visual_derivation_sha256, "provider evidence.clean_to_final.visual_derivation_sha256");
  if (
    value.clean_to_final.clean_sha256 !== bindings.clean_sha256
    || value.clean_to_final.final_sha256 !== bindings.final_sha256
    || value.clean_to_final.status !== "PASS_PCM_AND_VISUAL_DERIVATION"
  ) {
    fail("LOCAL_EDIT_MEDIA_LINEAGE_FAILED", "clean to final derivation is not exact");
  }

  exactKeys(value.controls, [
    "network_protocols_used",
    "device_inputs_used",
    "external_urls_used",
    "caller_supplied_argv_used",
    "production_database_reads",
    "production_ledger_reads",
    "platform_actions",
  ], "provider evidence.controls");
  if (!Object.values(value.controls).every((entry) => entry === 0)) {
    fail("LOCAL_EDIT_MEDIA_PROVIDER_SCOPE_VIOLATION", "provider evidence contains a forbidden side effect");
  }
  return value;
}

export function assertLocalEditMediaReplayReceipt(receipt, manifest, expectedProviderSha256) {
  assertLocalEditPublishManifest(manifest);
  assertSha256(expectedProviderSha256, "expectedProviderSha256");
  exactKeys(receipt, [
    "schema_version",
    "status",
    "authority",
    "package_id",
    "media_kind",
    "requested_platforms",
    "provider",
    "inputs",
    "final_probe",
    "full_decode",
    "source_to_clean",
    "clean_to_final",
    "controls",
    "provider_execution_verified",
    "anchored_open_verified",
    "host_worker_timeout_enforced",
    "rights_authority_verified",
    "human_final_review_verified",
    "ready_registration_performed",
    "publish_authorized",
  ], "media replay receipt");
  if (
    receipt.schema_version !== LOCAL_EDIT_MEDIA_REPLAY_RECEIPT_SCHEMA
    || receipt.status !== "UNVERIFIED_FILE_BINDINGS_ONLY_PROVIDER_EVIDENCE_UNTRUSTED"
    || receipt.authority !== "SOURCE_ONLY_PROVIDER_SELF_REPORT_NO_HOST_AUTHORITY_NO_REGISTRATION"
    || receipt.package_id !== manifest.package_id
    || receipt.media_kind !== LOCAL_EDIT_PROFILE
    || !Array.isArray(receipt.requested_platforms)
    || !receipt.requested_platforms.every((platform, index) => platform === LOCAL_EDIT_PLATFORMS[index])
    || receipt.requested_platforms.length !== LOCAL_EDIT_PLATFORMS.length
    || receipt.provider_execution_verified !== false
    || receipt.anchored_open_verified !== false
    || receipt.host_worker_timeout_enforced !== false
    || receipt.rights_authority_verified !== false
    || receipt.human_final_review_verified !== false
    || receipt.ready_registration_performed !== false
    || receipt.publish_authorized !== false
  ) {
    fail("LOCAL_EDIT_MEDIA_REPLAY_INVALID", "media replay receipt identity or authority boundary drifted");
  }
  const bindings = {
    source_sha256: manifest.source_video.sha256,
    clean_sha256: manifest.clean_video.sha256,
    final_sha256: manifest.final_video.sha256,
    edit_plan_sha256: manifest.edit_plan.sha256,
    asset_closure_sha256: localEditManifestAssetClosureSha256(manifest),
  };
  validateProviderEvidence({
    schema_version: LOCAL_EDIT_MEDIA_REPLAY_PROVIDER_SCHEMA,
    provider: receipt.provider,
    inputs: receipt.inputs,
    final_probe: receipt.final_probe,
    full_decode: receipt.full_decode,
    source_to_clean: receipt.source_to_clean,
    clean_to_final: receipt.clean_to_final,
    controls: receipt.controls,
  }, bindings, expectedProviderSha256);
  return receipt;
}

/**
 * Replay immutable media and package artifacts while retaining every held
 * descriptor and directory binding for a later registration END CAS.
 *
 * Until the fixed worker/provider slice exists, its returned probe/decode
 * fields remain explicitly self-reported and cannot grant Host authority.
 */
export async function openLocalEditMediaReplayLease({
  manifest,
  packageRoot,
  trustedSourceRoots,
  expectedProviderSha256,
  provider,
}) {
  assertLocalEditPublishManifest(manifest);
  assertSha256(expectedProviderSha256, "expectedProviderSha256");
  if (!provider || typeof provider.verify !== "function") {
    fail("LOCAL_EDIT_MEDIA_PROVIDER_UNAVAILABLE", "a SHA-pinned media replay provider is required");
  }
  if (!Array.isArray(trustedSourceRoots) || trustedSourceRoots.length < 1) {
    fail("LOCAL_EDIT_MEDIA_PATH_INVALID", "trustedSourceRoots must contain at least one fixed root");
  }
  let canonicalPackageRoot;
  const sourceRoots = [];
  const files = [];
  try {
    canonicalPackageRoot = await openCanonicalDirectory(packageRoot, "packageRoot");
    for (const [index, root] of trustedSourceRoots.entries()) {
      sourceRoots.push(await openCanonicalDirectory(root, `trustedSourceRoots[${index}]`));
    }
    if (new Set(sourceRoots.map((root) => root.path)).size !== sourceRoots.length) {
      fail("LOCAL_EDIT_MEDIA_PATH_INVALID", "trustedSourceRoots must be unique");
    }
    const sourcePath = resolve(manifest.source_video.path);
    const sourceRoot = sourceRoots.find((root) => isInside(root.path, sourcePath));
    if (!sourceRoot) {
      fail("LOCAL_EDIT_MEDIA_PATH_INVALID", "source media is outside all fixed trusted roots");
    }
    files.push(await openBoundMediaFile(
      sourcePath,
      manifest.source_video.sha256,
      sourceRoot,
      "source",
      manifest.source_video.size,
    ));
    for (const asset of packageAssetRows(manifest)) {
      files.push(await openBoundMediaFile(
        resolve(canonicalPackageRoot.path, asset.path),
        asset.sha256,
        canonicalPackageRoot,
        asset.role,
      ));
    }

    const byRole = Object.fromEntries(files.map((file) => [file.role, file]));
    const closureSha256 = localEditManifestAssetClosureSha256(manifest);
    const bindings = {
      source_sha256: byRole.source.sha256,
      clean_sha256: byRole.clean.sha256,
      final_sha256: byRole.final.sha256,
      edit_plan_sha256: manifest.edit_plan.sha256,
      asset_closure_sha256: closureSha256,
    };
    const evidence = await provider.verify({
      schema_version: LOCAL_EDIT_MEDIA_REPLAY_REQUEST_SCHEMA,
      media_kind: LOCAL_EDIT_PROFILE,
      requested_platforms: [...LOCAL_EDIT_PLATFORMS],
      package_id: manifest.package_id,
      files: Object.fromEntries(files.map((file) => [file.role, {
        path: file.path,
        fd: file.fd,
        size: file.size,
        sha256: file.sha256,
      }])),
      artifact_closure_sha256: closureSha256,
      edit_plan_sha256: manifest.edit_plan.sha256,
    });
    validateProviderEvidence(evidence, bindings, expectedProviderSha256);
    await assertHeldReplayResources({ files, sourceRoots, canonicalPackageRoot });

    const receipt = deepFreeze({
      schema_version: LOCAL_EDIT_MEDIA_REPLAY_RECEIPT_SCHEMA,
      status: "UNVERIFIED_FILE_BINDINGS_ONLY_PROVIDER_EVIDENCE_UNTRUSTED",
      authority: "SOURCE_ONLY_PROVIDER_SELF_REPORT_NO_HOST_AUTHORITY_NO_REGISTRATION",
      package_id: manifest.package_id,
      media_kind: LOCAL_EDIT_PROFILE,
      requested_platforms: [...LOCAL_EDIT_PLATFORMS],
      provider: structuredClone(evidence.provider),
      inputs: structuredClone(evidence.inputs),
      final_probe: structuredClone(evidence.final_probe),
      full_decode: structuredClone(evidence.full_decode),
      source_to_clean: structuredClone(evidence.source_to_clean),
      clean_to_final: structuredClone(evidence.clean_to_final),
      controls: structuredClone(evidence.controls),
      provider_execution_verified: false,
      anchored_open_verified: false,
      host_worker_timeout_enforced: false,
      rights_authority_verified: false,
      human_final_review_verified: false,
      ready_registration_performed: false,
      publish_authorized: false,
    });
    assertLocalEditMediaReplayReceipt(receipt, manifest, expectedProviderSha256);

    const resources = { files, sourceRoots, canonicalPackageRoot };
    let lifecycle = "OPEN";
    let operationTail = Promise.resolve();
    let closePromise;
    const enqueue = (operation) => {
      const result = operationTail.then(operation);
      operationTail = result.catch(() => {});
      return result;
    };
    const assertEndCas = async () => {
      if (lifecycle !== "OPEN") {
        fail("LOCAL_EDIT_MEDIA_LEASE_CLOSED", "media replay lease is no longer open");
      }
      return enqueue(() => assertHeldReplayResources(resources));
    };
    const close = async () => {
      if (closePromise !== undefined) return closePromise;
      lifecycle = "CLOSING";
      closePromise = enqueue(() => closeHeldReplayResources(resources))
        .finally(() => { lifecycle = "CLOSED"; });
      return closePromise;
    };
    return deepFreeze({ receipt, assertEndCas, close });
  } catch (error) {
    try {
      await closeHeldReplayResources({ files, sourceRoots, canonicalPackageRoot });
    } catch {
      // Preserve the validation/opening error after best-effort resource cleanup.
    }
    throw error;
  }
}

/**
 * Replay immutable media and package artifacts through an injected provider,
 * then immediately release the held-resource lease.
 */
export async function verifyLocalEditMediaReplay(options) {
  const lease = await openLocalEditMediaReplayLease(options);
  try {
    return lease.receipt;
  } finally {
    await lease.close();
  }
}
