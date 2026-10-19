import { createHash } from "node:crypto";
import { fstatSync, read as readCallback } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import {
  LOCAL_EDIT_MEDIA_REPLAY_FIXED_AUDIO_PROFILE_SHA256,
  LOCAL_EDIT_MEDIA_REPLAY_PROVIDER_SCHEMA,
  LOCAL_EDIT_MEDIA_REPLAY_REQUEST_SCHEMA,
} from "./local-edit-media-replay.js";
import {
  canonicalLocalEditJson,
  localEditCanonicalSha256,
  parseDuplicateSafeJson,
} from "./local-edit-secure-json.js";
import {
  LOCAL_EDIT_FIXED_BINARY_CLEANUP_DEPENDENCY,
  openPinnedExecutableBinding,
} from "./local-edit-fixed-binary-binding.js";
import {
  LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY,
  runFixedProcess,
} from "./local-edit-fixed-process-runner.js";
import {
  BUNDLED_MEDIA_RUNTIME_PINS,
  MEDIA_RUNTIME_PACKAGE,
  resolveBundledMediaRuntime,
} from "./media-runtime.js";

export const LOCAL_EDIT_FIXED_MEDIA_PROVIDER_NAME = "existing-pinned-host-dependency-only";
export const LOCAL_EDIT_FIXED_MEDIA_PROVIDER_VERSION = "not-ffmpeg-m0-m6.0.6.5-source-only";
export const LOCAL_EDIT_FIXED_MEDIA_BINARY_SCOPE = "EXISTING_PINNED_HOST_DEPENDENCY_ONLY";
export const LOCAL_EDIT_FIXED_MEDIA_FFMPEG_PLAN_STATUS = "NOT_FFMPEG_M0_M6";
export const LOCAL_EDIT_FIXED_MEDIA_EDL_SCHEMA = "baishang-local-edit-fixed-edl.v1";

// Product decision (12 Oct 2026): ffmpeg/ffprobe come only from the media runtime
// bundled in the app, pinned to its SHA-256s (see media-runtime.js). The path is
// resolved by the runtime package at use; nothing is read from a user folder.
export const LOCAL_EDIT_FIXED_FFMPEG = Object.freeze({
  source: MEDIA_RUNTIME_PACKAGE,
  sha256: BUNDLED_MEDIA_RUNTIME_PINS.ffmpeg.sha256,
  version: BUNDLED_MEDIA_RUNTIME_PINS.ffmpeg.version,
});
export const LOCAL_EDIT_FIXED_FFPROBE = Object.freeze({
  source: MEDIA_RUNTIME_PACKAGE,
  sha256: BUNDLED_MEDIA_RUNTIME_PINS.ffprobe.sha256,
  version: BUNDLED_MEDIA_RUNTIME_PINS.ffprobe.version,
});
// Every component the fixed templates below use. The bundled LGPL runtime is built
// with --disable-everything; a missing component fails closed before any decode.
export const LOCAL_EDIT_FIXED_MEDIA_RUNTIME_NEEDS = Object.freeze({
  filters: ["trim", "setpts", "fps", "scale", "format", "concat", "atrim", "asetpts", "aresample"],
  encoders: ["rawvideo", "pcm_s16le", "wrapped_avframe"],
  muxers: ["rawvideo", "s16le", "null"],
  demuxers: ["mov"],
});

const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_PROBE_BYTES = 2 * 1024 * 1024;
const MAX_DERIVED_BYTES = 256 * 1024 * 1024;
const MAX_EDIT_PLAN_BYTES = 1024 * 1024;
export const LOCAL_EDIT_FIXED_MEDIA_FD_HASH_CHUNK_BYTES = 1024 * 1024;
const GIBIBYTE = 1024 * 1024 * 1024;
export const LOCAL_EDIT_FIXED_MEDIA_ROLE_MAXIMUM_BYTES = Object.freeze({
  source: 8 * GIBIBYTE,
  clean: 8 * GIBIBYTE,
  final: 8 * GIBIBYTE,
  content_manifest: 8 * 1024 * 1024,
  edit_plan: MAX_EDIT_PLAN_BYTES,
  checksum_manifest: 16 * 1024 * 1024,
  ffprobe: 8 * 1024 * 1024,
  packaging_qc: 8 * 1024 * 1024,
  machine_qc: 8 * 1024 * 1024,
  visual_evidence: 64 * 1024 * 1024,
  human_final_review: 8 * 1024 * 1024,
  rights_attestation: 8 * 1024 * 1024,
  source_edit_lineage: 8 * 1024 * 1024,
  platform_copy_douyin: 1024 * 1024,
  platform_copy_wechat_channels: 1024 * 1024,
  cover_portrait_3_4: 64 * 1024 * 1024,
  cover_landscape_4_3: 64 * 1024 * 1024,
});
const MAX_SEGMENTS = 256;
const DURATION_TOLERANCE_MS = 100;
const VISUAL_WIDTH = 32;
const VISUAL_HEIGHT = 32;
const VISUAL_FPS = 5;
const LINEAGE_WIDTH = 64;
const LINEAGE_HEIGHT = 64;
const LINEAGE_FPS = 10;
const LINEAGE_VIDEO_FRAME_DELTA_MAX = 1;
const LINEAGE_VIDEO_MEAN_ABS_MAX = 18;
const LINEAGE_VIDEO_P95_ABS_MAX = 64;
const LINEAGE_AUDIO_WINDOW_SAMPLES = 1600;
const LINEAGE_AUDIO_SAMPLE_DELTA_MAX = 1600;
const LINEAGE_AUDIO_RMS_MAE_MAX = 0.08;
const LINEAGE_AUDIO_ZCR_MAE_MAX = 0.08;
const LINEAGE_AUDIO_AUTOCORRELATION_LAGS = Object.freeze([1, 2, 4, 8, 16, 32]);
const LINEAGE_AUDIO_AUTOCORRELATION_MAE_MAX = 0.08;
const LINEAGE_AUDIO_AUTOCORRELATION_P95_MAX = 0.25;
const LINEAGE_AUDIO_DIFFERENCE_ENERGY_RATIO_MAE_MAX = 0.03;
const LINEAGE_MEDIA_DURATION_MAX_MS = 10 * 60 * 1000;
const LINEAGE_AUDIO_MAX_SAMPLES = 16_000 * 10 * 60;
const LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE = 8;
const LINEAGE_AUDIO_CROSS_CORRELATION_LAGS = Object.freeze([
  -32, -16, -8, -4, -2, -1, 0, 1, 2, 4, 8, 16, 32,
]);
const LINEAGE_AUDIO_CROSS_CORRELATION_MEAN_MIN = 0.9;
const LINEAGE_AUDIO_CROSS_CORRELATION_P05_MIN = 0.8;
const VISUAL_MEAN_ABS_MAX = 24;
const VISUAL_P95_ABS_MAX = 96;
const HELD_FD_INPUT_PROTOCOLS = "fd";
const HELD_FD_WITH_FIXED_PIPE_OUTPUT_PROTOCOLS = "fd,pipe";
export const LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES = Object.freeze([
  "source",
  "clean",
  "final",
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
  "platform_copy_douyin",
  "platform_copy_wechat_channels",
  "cover_portrait_3_4",
  "cover_landscape_4_3",
]);
const REQUIRED_FILE_ROLES = LOCAL_EDIT_FIXED_MEDIA_REQUIRED_FILE_ROLES;

export const LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE = Object.freeze({
  schema_version: "baishang-local-edit-fixed-audio-perceptual-profile.v1",
  sample_format: "s16le",
  sample_rate_hz: 16000,
  channels: 1,
  window_samples: LINEAGE_AUDIO_WINDOW_SAMPLES,
  maximum_media_duration_ms: LINEAGE_MEDIA_DURATION_MAX_MS,
  maximum_pcm_samples: LINEAGE_AUDIO_MAX_SAMPLES,
  feature_sample_stride: LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE,
  sample_delta_max: LINEAGE_AUDIO_SAMPLE_DELTA_MAX,
  rms_mae_max_scaled_1e9: Math.round(LINEAGE_AUDIO_RMS_MAE_MAX * 1_000_000_000),
  zcr_mae_max_scaled_1e9: Math.round(LINEAGE_AUDIO_ZCR_MAE_MAX * 1_000_000_000),
  autocorrelation_lags: LINEAGE_AUDIO_AUTOCORRELATION_LAGS,
  autocorrelation_mae_max_scaled_1e9: Math.round(
    LINEAGE_AUDIO_AUTOCORRELATION_MAE_MAX * 1_000_000_000,
  ),
  autocorrelation_p95_max_scaled_1e9: Math.round(
    LINEAGE_AUDIO_AUTOCORRELATION_P95_MAX * 1_000_000_000,
  ),
  difference_energy_ratio_mae_max_scaled_1e9: Math.round(
    LINEAGE_AUDIO_DIFFERENCE_ENERGY_RATIO_MAE_MAX * 1_000_000_000,
  ),
  direct_cross_correlation_lags: LINEAGE_AUDIO_CROSS_CORRELATION_LAGS,
  direct_cross_correlation_mean_min_scaled_1e9: Math.round(
    LINEAGE_AUDIO_CROSS_CORRELATION_MEAN_MIN * 1_000_000_000,
  ),
  direct_cross_correlation_p05_min_scaled_1e9: Math.round(
    LINEAGE_AUDIO_CROSS_CORRELATION_P05_MIN * 1_000_000_000,
  ),
});
export const LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE_SHA256 = localEditCanonicalSha256(
  LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE,
  "fixed media audio perceptual profile",
);
if (
  LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE_SHA256
  !== LOCAL_EDIT_MEDIA_REPLAY_FIXED_AUDIO_PROFILE_SHA256
) {
  throw new Error("fixed media audio perceptual profile does not match replay contract");
}

const PROVIDER_CONTRACT = Object.freeze({
  schema_version: "baishang-local-edit-fixed-media-provider-contract.v1",
  provider: {
    name: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_NAME,
    version: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_VERSION,
  },
  binary_dependency_scope: LOCAL_EDIT_FIXED_MEDIA_BINARY_SCOPE,
  ffmpeg_plan_status: LOCAL_EDIT_FIXED_MEDIA_FFMPEG_PLAN_STATUS,
  ffmpeg: LOCAL_EDIT_FIXED_FFMPEG,
  ffprobe: LOCAL_EDIT_FIXED_FFPROBE,
  private_execution_cleanup: LOCAL_EDIT_FIXED_BINARY_CLEANUP_DEPENDENCY,
  held_media_fd_rewind: LOCAL_EDIT_FIXED_MEDIA_FD_REWIND_DEPENDENCY,
  system_tcb: "APPLE_SEALED_SYSTEM_VOLUME_TCB_UNVERIFIED_FOR_PRODUCTION_NOT_PRODUCT_CAPABILITY_NOT_FFMPEG_RUNTIME",
  input_transport: "HELD_REGULAR_FILE_DESCRIPTORS_FD_PROTOCOL_ONLY",
  executable_transport:
    "TEMP_EXECUTION_COPY_ONLY_NOT_DISTRIBUTED_NOT_EMBEDDED_NOT_PRODUCTION_ELIGIBLE",
  argv_policy: "INTERNAL_FIXED_TEMPLATES_ONLY_NO_CALLER_ARGV_NO_ARBITRARY_FILTER",
  threat_model: "TRUSTED_LOCAL_USER_PROCESS_TCB_NO_CONCURRENT_SAME_UID_ADVERSARY",
  same_uid_adversary_resistance: "NOT_CLAIMED_SOURCE_ONLY_UNVERIFIED",
  input_protocols: ["fd"],
  fixed_output_protocols: ["pipe"],
  network_protocols: 0,
  device_inputs: 0,
  external_urls: 0,
  held_fd_hash_chunk_bytes: LOCAL_EDIT_FIXED_MEDIA_FD_HASH_CHUNK_BYTES,
  file_role_maximum_bytes: LOCAL_EDIT_FIXED_MEDIA_ROLE_MAXIMUM_BYTES,
  held_file_closure: "17_UNIQUE_FDS_UNIQUE_DEV_INO_UNIQUE_CANONICAL_PATHS_NLINK_1",
  full_decode_roles: ["source", "clean", "final"],
  exact_stream_profile: "ONE_VIDEO_ONE_AUDIO_ZERO_OTHER",
  pcm_profile:
    "PCM_S16LE_MONO_16000_MAX_600000MS_MAX_9600000_SAMPLES_STRIDE_8_RMS_ZCR_AUTOCORRELATION_LAGS_1_2_4_8_16_32_DIFFERENCE_ENERGY_RATIO_DIRECT_CROSS_CORRELATION_SPARSE_LAGS_V4",
  audio_perceptual_profile: LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE,
  audio_perceptual_profile_sha256: LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE_SHA256,
  lineage_video_profile: `RGB24_${LINEAGE_WIDTH}X${LINEAGE_HEIGHT}_${LINEAGE_FPS}FPS_SHA256_V1`,
  visual_profile: `GRAY8_${VISUAL_WIDTH}X${VISUAL_HEIGHT}_${VISUAL_FPS}FPS_MAD_P95_V1`,
});

export const LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256 = localEditCanonicalSha256(
  PROVIDER_CONTRACT,
  "fixed media provider contract",
);

export class LocalEditFixedMediaProviderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditFixedMediaProviderError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditFixedMediaProviderError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID", `${label} must be an object`);
  const keys = Object.keys(value);
  if (keys.length !== expected.length || !expected.every((key) => keys.includes(key))) {
    fail("LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID", `${label} keys must be exact`);
  }
  return value;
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

function sameIdentity(left, right) {
  return Object.keys(left).every((key) => left[key] === right[key]);
}

function readAt(fd, buffer, length, position) {
  return new Promise((resolveRead, rejectRead) => {
    readCallback(fd, buffer, 0, length, position, (error, bytesRead) => {
      if (error) rejectRead(error);
      else resolveRead(bytesRead);
    });
  });
}

async function digestHeldFd(fd, size, label) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(LOCAL_EDIT_FIXED_MEDIA_FD_HASH_CHUNK_BYTES, size));
  let offset = 0;
  while (offset < size) {
    const bytesRead = await readAt(fd, buffer, Math.min(buffer.length, size - offset), offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_FIXED_MEDIA_FD_DRIFT", `${label} truncated while held`);
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

async function readSmallHeldFdFully(fd, size, label, maximumBytes) {
  if (size > maximumBytes) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_INVALID", `${label} exceeds the fixed byte limit`);
  }
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const bytesRead = await readAt(fd, bytes.subarray(offset), size - offset, offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_FIXED_MEDIA_FD_DRIFT", `${label} truncated while held`);
    offset += bytesRead;
  }
  return bytes;
}

async function bindRequestFiles(files) {
  exactKeys(files, REQUIRED_FILE_ROLES, "request.files");
  const bindings = {};
  for (const role of REQUIRED_FILE_ROLES) {
    const value = files[role];
    exactKeys(value, ["path", "fd", "size", "sha256"], `request.files.${role}`);
    if (
      typeof value.path !== "string"
      || !isAbsolute(value.path)
      || resolve(value.path) !== value.path
      || value.path.includes("\0")
      || !Number.isSafeInteger(value.fd)
      || value.fd < 0
      || !Number.isSafeInteger(value.size)
      || value.size < 1
      || value.size > LOCAL_EDIT_FIXED_MEDIA_ROLE_MAXIMUM_BYTES[role]
      || typeof value.sha256 !== "string"
      || !SHA256.test(value.sha256)
    ) {
      fail(
        "LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID",
        `request.files.${role} binding is invalid or exceeds its fixed role byte limit`,
      );
    }
    const info = fstatSync(value.fd);
    const identity = fileIdentity(info);
    if (!info.isFile() || info.nlink !== 1 || info.size !== value.size) {
      fail("LOCAL_EDIT_FIXED_MEDIA_FD_INVALID", `${role} must be one non-hardlinked held regular file descriptor`);
    }
    const startSha256 = await digestHeldFd(value.fd, value.size, role);
    const afterDigest = fstatSync(value.fd);
    if (
      !afterDigest.isFile()
      || afterDigest.nlink !== 1
      || !sameIdentity(identity, fileIdentity(afterDigest))
      || startSha256 !== value.sha256
    ) {
      fail("LOCAL_EDIT_FIXED_MEDIA_FD_BINDING_MISMATCH", `${role} held bytes do not match request SHA-256`);
    }
    bindings[role] = Object.freeze({ ...value, identity, startSha256 });
  }
  const fileDescriptors = new Set(Object.values(bindings).map((binding) => binding.fd));
  const filesystemObjects = new Set(
    Object.values(bindings).map((binding) => `${binding.identity.dev}:${binding.identity.ino}`),
  );
  const canonicalPaths = new Set(Object.values(bindings).map((binding) => binding.path));
  if (
    fileDescriptors.size !== REQUIRED_FILE_ROLES.length
    || filesystemObjects.size !== REQUIRED_FILE_ROLES.length
    || canonicalPaths.size !== REQUIRED_FILE_ROLES.length
  ) {
    fail(
      "LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID",
      "request.files must bind 17 unique descriptors, filesystem objects and canonical paths",
    );
  }
  return bindings;
}

async function assertRequestFilesEndCas(bindings) {
  for (const [role, binding] of Object.entries(bindings)) {
    const beforeDigest = fstatSync(binding.fd);
    const currentSha256 = await digestHeldFd(binding.fd, binding.size, role);
    const afterDigest = fstatSync(binding.fd);
    if (
      !beforeDigest.isFile()
      || beforeDigest.nlink !== 1
      || afterDigest.nlink !== 1
      || !sameIdentity(binding.identity, fileIdentity(beforeDigest))
      || !sameIdentity(binding.identity, fileIdentity(afterDigest))
      || currentSha256 !== binding.startSha256
    ) {
      fail("LOCAL_EDIT_FIXED_MEDIA_FD_DRIFT", `${role} held descriptor changed at END CAS`);
    }
  }
}

async function validateRequest(request) {
  exactKeys(request, [
    "schema_version",
    "media_kind",
    "requested_platforms",
    "package_id",
    "files",
    "artifact_closure_sha256",
    "edit_plan_sha256",
  ], "request");
  if (
    request.schema_version !== LOCAL_EDIT_MEDIA_REPLAY_REQUEST_SCHEMA
    || request.media_kind !== "HUMAN_REAL_FOOTAGE_EDIT"
    || !SAFE_ID.test(request.package_id)
    || !Array.isArray(request.requested_platforms)
    || request.requested_platforms.length !== 2
    || request.requested_platforms[0] !== "douyin"
    || request.requested_platforms[1] !== "wechat_channels"
    || typeof request.artifact_closure_sha256 !== "string"
    || !SHA256.test(request.artifact_closure_sha256)
    || typeof request.edit_plan_sha256 !== "string"
    || !SHA256.test(request.edit_plan_sha256)
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID", "media replay request identity is invalid");
  }
  const files = await bindRequestFiles(request.files);
  if (files.edit_plan.sha256 !== request.edit_plan_sha256) {
    fail("LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID", "edit-plan request binding drifted");
  }
  return files;
}

function validateEdl(bytes, bindings) {
  if (bytes.length > MAX_EDIT_PLAN_BYTES) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_INVALID", "edit plan exceeds the fixed byte limit");
  }
  let text;
  let value;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    value = parseDuplicateSafeJson(text, { maxDepth: 16, maxNodes: 4_096 });
  } catch (error) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_INVALID", `edit plan is not duplicate-safe UTF-8 JSON: ${error.message}`);
  }
  exactKeys(value, ["schema_version", "source_sha256", "clean_sha256", "segments"], "edit plan");
  if (
    value.schema_version !== LOCAL_EDIT_FIXED_MEDIA_EDL_SCHEMA
    || value.source_sha256 !== bindings.source.sha256
    || value.clean_sha256 !== bindings.clean.sha256
    || !Array.isArray(value.segments)
    || value.segments.length < 1
    || value.segments.length > MAX_SEGMENTS
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_INVALID", "edit plan identity or segment count is invalid");
  }
  let expectedCleanStart = 0;
  const ids = new Set();
  for (const [index, segment] of value.segments.entries()) {
    exactKeys(segment, [
      "id",
      "source_start_ms",
      "source_end_ms",
      "clean_start_ms",
      "clean_end_ms",
    ], `edit plan.segments[${index}]`);
    if (
      !SAFE_ID.test(segment.id)
      || ids.has(segment.id)
      || ![segment.source_start_ms, segment.source_end_ms, segment.clean_start_ms, segment.clean_end_ms]
        .every(Number.isSafeInteger)
      || segment.source_start_ms < 0
      || segment.source_end_ms <= segment.source_start_ms
      || segment.clean_start_ms !== expectedCleanStart
      || segment.clean_end_ms <= segment.clean_start_ms
      || segment.source_end_ms - segment.source_start_ms !== segment.clean_end_ms - segment.clean_start_ms
    ) {
      fail("LOCAL_EDIT_FIXED_MEDIA_EDL_INVALID", `edit plan segment ${index} is not exact and contiguous`);
    }
    ids.add(segment.id);
    expectedCleanStart = segment.clean_end_ms;
  }
  return Object.freeze({ value, durationMs: expectedCleanStart });
}

function fixedInputPrefix(protocolWhitelist = HELD_FD_INPUT_PROTOCOLS) {
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel", "error",
    "-protocol_whitelist", protocolWhitelist,
    "-fd", "3",
    "-i", "fd:",
  ];
}

async function runBoundFixedProcess(binding, invocation) {
  await binding.assertEndCas();
  let result;
  let primaryError;
  try {
    result = await runFixedProcess({ executable: binding.path, ...invocation });
  } catch (error) {
    primaryError = error;
  }
  try {
    await binding.assertEndCas();
  } catch (casError) {
    if (primaryError !== undefined) {
      Object.defineProperty(primaryError, "binaryEndCasError", { value: casError, enumerable: false });
    } else {
      throw casError;
    }
  }
  if (primaryError !== undefined) throw primaryError;
  return result;
}

async function probeMedia(binding, runtime) {
  const result = await runBoundFixedProcess(runtime.ffprobe, {
    mediaFd: binding.fd,
    timeoutMs: runtime.timeoutMs,
    stdoutLimit: MAX_PROBE_BYTES,
    label: `ffprobe-${binding.role}`,
    args: [
      "-v", "error",
      "-protocol_whitelist", HELD_FD_INPUT_PROTOCOLS,
      "-fd", "3",
      "-show_entries", "stream=index,codec_type:format=duration",
      "-of", "json",
      "fd:",
    ],
  });
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout));
  } catch (error) {
    fail("LOCAL_EDIT_FIXED_MEDIA_PROBE_FAILED", `${binding.role} ffprobe JSON is invalid: ${error.message}`);
  }
  if (!isRecord(value) || !Array.isArray(value.streams) || !isRecord(value.format)) {
    fail("LOCAL_EDIT_FIXED_MEDIA_PROBE_FAILED", `${binding.role} ffprobe output shape is invalid`);
  }
  const video = value.streams.filter((stream) => stream?.codec_type === "video").length;
  const audio = value.streams.filter((stream) => stream?.codec_type === "audio").length;
  const other = value.streams.length - video - audio;
  const durationMs = Math.round(Number(value.format.duration) * 1000);
  if (video !== 1 || audio !== 1 || other !== 0 || !Number.isSafeInteger(durationMs) || durationMs < 1) {
    fail("LOCAL_EDIT_FIXED_MEDIA_PROBE_FAILED", `${binding.role} must be exactly one video and one audio stream`);
  }
  return Object.freeze({ video, audio, other, durationMs });
}

async function fullDecode(binding, runtime) {
  await runBoundFixedProcess(runtime.ffmpeg, {
    mediaFd: binding.fd,
    timeoutMs: runtime.timeoutMs,
    stdoutLimit: 1,
    label: `full-decode-${binding.role}`,
    args: [
      ...fixedInputPrefix(),
      "-xerror",
      "-err_detect", "explode",
      "-map", "0",
      "-f", "null",
      "-",
    ],
  });
}

function seconds(milliseconds) {
  return (milliseconds / 1000).toFixed(3);
}

function videoEdlFilter(segments) {
  const filters = segments.map((segment, index) => (
    `[0:v:0]trim=start=${seconds(segment.source_start_ms)}:end=${seconds(segment.source_end_ms)},`
    + `setpts=PTS-STARTPTS,fps=${LINEAGE_FPS},scale=${LINEAGE_WIDTH}:${LINEAGE_HEIGHT}:flags=lanczos,`
    + `format=rgb24[v${index}]`
  ));
  return `${filters.join(";")};${segments.map((_segment, index) => `[v${index}]`).join("")}`
    + `concat=n=${segments.length}:v=1:a=0[outv]`;
}

function audioEdlFilter(segments) {
  const filters = segments.map((segment, index) => (
    `[0:a:0]atrim=start=${seconds(segment.source_start_ms)}:end=${seconds(segment.source_end_ms)},`
    + `asetpts=PTS-STARTPTS[a${index}]`
  ));
  return `${filters.join(";")};${segments.map((_segment, index) => `[a${index}]`).join("")}`
    + `concat=n=${segments.length}:v=0:a=1[outa]`;
}

async function derivedVideo(binding, runtime, mode, segments) {
  const edl = mode === "edl";
  const args = edl
    ? [
        ...fixedInputPrefix(HELD_FD_WITH_FIXED_PIPE_OUTPUT_PROTOCOLS),
        "-filter_complex", videoEdlFilter(segments),
        "-map", "[outv]",
        "-an",
        "-pix_fmt", "rgb24",
        "-f", "rawvideo",
        "pipe:1",
      ]
    : [
        ...fixedInputPrefix(HELD_FD_WITH_FIXED_PIPE_OUTPUT_PROTOCOLS),
        "-map", "0:v:0",
        "-an",
        "-vf", `fps=${LINEAGE_FPS},scale=${LINEAGE_WIDTH}:${LINEAGE_HEIGHT}:flags=lanczos,format=rgb24`,
        "-pix_fmt", "rgb24",
        "-f", "rawvideo",
        "pipe:1",
      ];
  return (await runBoundFixedProcess(runtime.ffmpeg, {
    mediaFd: binding.fd,
    timeoutMs: runtime.timeoutMs,
    stdoutLimit: MAX_DERIVED_BYTES,
    label: `${mode}-video-${binding.role}`,
    args,
  })).stdout;
}

async function derivedPcm(binding, runtime, segments) {
  const edl = Array.isArray(segments);
  const args = [
    ...fixedInputPrefix(HELD_FD_WITH_FIXED_PIPE_OUTPUT_PROTOCOLS),
    ...(edl ? ["-filter_complex", audioEdlFilter(segments), "-map", "[outa]"] : ["-map", "0:a:0"]),
    "-vn",
    "-ac", "1",
    "-ar", "16000",
    "-c:a", "pcm_s16le",
    "-f", "s16le",
    "pipe:1",
  ];
  return (await runBoundFixedProcess(runtime.ffmpeg, {
    mediaFd: binding.fd,
    timeoutMs: runtime.timeoutMs,
    stdoutLimit: MAX_DERIVED_BYTES,
    label: `${edl ? "edl" : "full"}-pcm-${binding.role}`,
    args,
  })).stdout;
}

async function visualFingerprint(binding, runtime) {
  return (await runBoundFixedProcess(runtime.ffmpeg, {
    mediaFd: binding.fd,
    timeoutMs: runtime.timeoutMs,
    stdoutLimit: MAX_DERIVED_BYTES,
    label: `visual-${binding.role}`,
    args: [
      ...fixedInputPrefix(HELD_FD_WITH_FIXED_PIPE_OUTPUT_PROTOCOLS),
      "-map", "0:v:0",
      "-an",
      "-vf", `fps=${VISUAL_FPS},scale=${VISUAL_WIDTH}:${VISUAL_HEIGHT}:flags=area,format=gray`,
      "-pix_fmt", "gray",
      "-f", "rawvideo",
      "pipe:1",
    ],
  })).stdout;
}

function compareVisualDerivation(clean, final) {
  const frameBytes = VISUAL_WIDTH * VISUAL_HEIGHT;
  if (
    clean.length < frameBytes
    || clean.length !== final.length
    || clean.length % frameBytes !== 0
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_VISUAL_DERIVATION_FAILED", "clean/final fixed visual frame counts differ");
  }
  let sum = 0;
  const differences = new Uint8Array(clean.length);
  for (let index = 0; index < clean.length; index += 1) {
    const difference = Math.abs(clean[index] - final[index]);
    differences[index] = difference;
    sum += difference;
  }
  differences.sort();
  const meanAbs = sum / differences.length;
  const p95Abs = differences[Math.min(differences.length - 1, Math.floor(differences.length * 0.95))];
  if (meanAbs > VISUAL_MEAN_ABS_MAX || p95Abs > VISUAL_P95_ABS_MAX) {
    fail("LOCAL_EDIT_FIXED_MEDIA_VISUAL_DERIVATION_FAILED", "clean/final fixed visual derivation exceeds bounds");
  }
  const material = {
    schema_version: "baishang-local-edit-fixed-visual-derivation.v1",
    profile: PROVIDER_CONTRACT.visual_profile,
    clean_fingerprint_sha256: sha256(clean),
    final_fingerprint_sha256: sha256(final),
    frame_count: clean.length / frameBytes,
    mean_abs_scaled_1e6: Math.round(meanAbs * 1_000_000),
    p95_abs: p95Abs,
    mean_abs_max: VISUAL_MEAN_ABS_MAX,
    p95_abs_max: VISUAL_P95_ABS_MAX,
  };
  return localEditCanonicalSha256(material, "visual derivation");
}

function byteDifferenceMetrics(left, right, comparedLength) {
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let index = 0; index < comparedLength; index += 1) {
    const difference = Math.abs(left[index] - right[index]);
    histogram[difference] += 1;
    sum += difference;
  }
  const percentileTarget = Math.max(1, Math.ceil(comparedLength * 0.95));
  let cumulative = 0;
  let p95Abs = 255;
  for (let difference = 0; difference < histogram.length; difference += 1) {
    cumulative += histogram[difference];
    if (cumulative >= percentileTarget) {
      p95Abs = difference;
      break;
    }
  }
  return { meanAbs: sum / comparedLength, p95Abs };
}

function compareEdlVideo(expected, clean) {
  const frameBytes = LINEAGE_WIDTH * LINEAGE_HEIGHT * 3;
  if (
    expected.length < frameBytes
    || clean.length < frameBytes
    || expected.length % frameBytes !== 0
    || clean.length % frameBytes !== 0
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean lineage frames are malformed");
  }
  const expectedFrames = expected.length / frameBytes;
  const cleanFrames = clean.length / frameBytes;
  if (Math.abs(expectedFrames - cleanFrames) > LINEAGE_VIDEO_FRAME_DELTA_MAX) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean lineage frame counts exceed tolerance");
  }
  const comparedFrames = Math.min(expectedFrames, cleanFrames);
  const metrics = byteDifferenceMetrics(expected, clean, comparedFrames * frameBytes);
  if (
    metrics.meanAbs > LINEAGE_VIDEO_MEAN_ABS_MAX
    || metrics.p95Abs > LINEAGE_VIDEO_P95_ABS_MAX
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean perceptual video lineage exceeds tolerance");
  }
  return Object.freeze({
    expected_frames: expectedFrames,
    clean_frames: cleanFrames,
    compared_frames: comparedFrames,
    mean_abs_scaled_1e6: Math.round(metrics.meanAbs * 1_000_000),
    p95_abs: metrics.p95Abs,
    mean_abs_max: LINEAGE_VIDEO_MEAN_ABS_MAX,
    p95_abs_max: LINEAGE_VIDEO_P95_ABS_MAX,
  });
}

function pcmWindowFeatures(bytes) {
  if (bytes.length < 2 || bytes.length % 2 !== 0) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "normalized PCM bytes are malformed");
  }
  const samples = bytes.length / 2;
  const windows = [];
  for (let start = 0; start < samples; start += LINEAGE_AUDIO_WINDOW_SAMPLES) {
    const end = Math.min(samples, start + LINEAGE_AUDIO_WINDOW_SAMPLES);
    const count = end - start;
    if (count <= LINEAGE_AUDIO_AUTOCORRELATION_LAGS.at(-1)) {
      break;
    }
    let energy = 0;
    let crossings = 0;
    let mean = 0;
    for (let index = start; index < end; index += 1) mean += bytes.readInt16LE(index * 2) / 32768;
    mean /= count;
    let previous = bytes.readInt16LE(start * 2);
    for (let index = start; index < end; index += 1) {
      const sample = bytes.readInt16LE(index * 2);
      const normalized = sample / 32768 - mean;
      energy += normalized * normalized;
      if (index > start && ((previous < 0 && sample >= 0) || (previous >= 0 && sample < 0))) crossings += 1;
      previous = sample;
    }
    const silent = energy <= Number.EPSILON;
    const autocorrelation = LINEAGE_AUDIO_AUTOCORRELATION_LAGS.map((lag) => {
      if (silent) return 0;
      let dot = 0;
      let leftEnergy = 0;
      let rightEnergy = 0;
      for (let index = start + lag; index < end; index += LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE) {
        const left = bytes.readInt16LE(index * 2) / 32768 - mean;
        const right = bytes.readInt16LE((index - lag) * 2) / 32768 - mean;
        dot += left * right;
        leftEnergy += left * left;
        rightEnergy += right * right;
      }
      const denominator = Math.sqrt(leftEnergy * rightEnergy);
      return denominator <= Number.EPSILON ? 0 : Math.max(-1, Math.min(1, dot / denominator));
    });
    let differenceEnergy = 0;
    for (let index = start + 1; index < end; index += 1) {
      const current = bytes.readInt16LE(index * 2) / 32768 - mean;
      const prior = bytes.readInt16LE((index - 1) * 2) / 32768 - mean;
      differenceEnergy += (current - prior) ** 2;
    }
    windows.push({
      start,
      count,
      rms: Math.sqrt(energy / count),
      zcr: crossings / Math.max(1, count - 1),
      autocorrelation,
      differenceEnergyRatio: silent ? 0 : differenceEnergy / (2 * energy),
    });
  }
  return { samples, windows };
}

function normalizedCrossCorrelation(leftBytes, rightBytes, leftWindow, rightWindow, lag) {
  const leftOffset = Math.max(0, -lag);
  const rightOffset = Math.max(0, lag);
  const count = Math.min(
    leftWindow.count - leftOffset,
    rightWindow.count - rightOffset,
  );
  if (count <= LINEAGE_AUDIO_AUTOCORRELATION_LAGS.at(-1)) return -1;
  let leftMean = 0;
  let rightMean = 0;
  let sampledCount = 0;
  for (let index = 0; index < count; index += LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE) {
    leftMean += leftBytes.readInt16LE((leftWindow.start + leftOffset + index) * 2) / 32768;
    rightMean += rightBytes.readInt16LE((rightWindow.start + rightOffset + index) * 2) / 32768;
    sampledCount += 1;
  }
  leftMean /= sampledCount;
  rightMean /= sampledCount;
  let dot = 0;
  let leftEnergy = 0;
  let rightEnergy = 0;
  for (let index = 0; index < count; index += LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE) {
    const left = leftBytes.readInt16LE((leftWindow.start + leftOffset + index) * 2) / 32768 - leftMean;
    const right = rightBytes.readInt16LE((rightWindow.start + rightOffset + index) * 2) / 32768 - rightMean;
    dot += left * right;
    leftEnergy += left * left;
    rightEnergy += right * right;
  }
  const denominator = Math.sqrt(leftEnergy * rightEnergy);
  if (denominator <= Number.EPSILON) {
    return leftEnergy <= Number.EPSILON && rightEnergy <= Number.EPSILON ? 1 : -1;
  }
  return Math.max(-1, Math.min(1, dot / denominator));
}

function bestBoundedCrossCorrelation(leftBytes, rightBytes, leftWindow, rightWindow) {
  let best = -1;
  for (const lag of LINEAGE_AUDIO_CROSS_CORRELATION_LAGS) {
    best = Math.max(
      best,
      normalizedCrossCorrelation(leftBytes, rightBytes, leftWindow, rightWindow, lag),
    );
  }
  return best;
}

function compareEdlAudio(expected, clean) {
  if (
    expected.length > LINEAGE_AUDIO_MAX_SAMPLES * 2
    || clean.length > LINEAGE_AUDIO_MAX_SAMPLES * 2
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean PCM exceeds the fixed sample ceiling");
  }
  const left = pcmWindowFeatures(expected);
  const right = pcmWindowFeatures(clean);
  if (Math.abs(left.samples - right.samples) > LINEAGE_AUDIO_SAMPLE_DELTA_MAX) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean PCM duration exceeds tolerance");
  }
  const count = Math.min(left.windows.length, right.windows.length);
  if (count < 1) fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean PCM lineage is empty");
  let rmsDifference = 0;
  let zcrDifference = 0;
  let autocorrelationDifference = 0;
  const autocorrelationDifferences = [];
  let differenceEnergyRatioDifference = 0;
  const directCrossCorrelations = [];
  for (let index = 0; index < count; index += 1) {
    rmsDifference += Math.abs(left.windows[index].rms - right.windows[index].rms);
    zcrDifference += Math.abs(left.windows[index].zcr - right.windows[index].zcr);
    differenceEnergyRatioDifference += Math.abs(
      left.windows[index].differenceEnergyRatio - right.windows[index].differenceEnergyRatio,
    );
    for (let lagIndex = 0; lagIndex < LINEAGE_AUDIO_AUTOCORRELATION_LAGS.length; lagIndex += 1) {
      const difference = Math.abs(
        left.windows[index].autocorrelation[lagIndex] - right.windows[index].autocorrelation[lagIndex],
      );
      autocorrelationDifference += difference;
      autocorrelationDifferences.push(difference);
    }
    directCrossCorrelations.push(bestBoundedCrossCorrelation(
      expected,
      clean,
      left.windows[index],
      right.windows[index],
    ));
  }
  const rmsMae = rmsDifference / count;
  const zcrMae = zcrDifference / count;
  const autocorrelationMae = autocorrelationDifference / autocorrelationDifferences.length;
  autocorrelationDifferences.sort((leftValue, rightValue) => leftValue - rightValue);
  const autocorrelationP95 = autocorrelationDifferences[
    Math.min(autocorrelationDifferences.length - 1, Math.floor(autocorrelationDifferences.length * 0.95))
  ];
  const differenceEnergyRatioMae = differenceEnergyRatioDifference / count;
  const directCrossCorrelationMean = directCrossCorrelations.reduce(
    (sum, value) => sum + value,
    0,
  ) / directCrossCorrelations.length;
  directCrossCorrelations.sort((leftValue, rightValue) => leftValue - rightValue);
  const directCrossCorrelationP05 = directCrossCorrelations[
    Math.min(
      directCrossCorrelations.length - 1,
      Math.floor((directCrossCorrelations.length - 1) * 0.05),
    )
  ];
  if (
    rmsMae > LINEAGE_AUDIO_RMS_MAE_MAX
    || zcrMae > LINEAGE_AUDIO_ZCR_MAE_MAX
    || autocorrelationMae > LINEAGE_AUDIO_AUTOCORRELATION_MAE_MAX
    || autocorrelationP95 > LINEAGE_AUDIO_AUTOCORRELATION_P95_MAX
    || differenceEnergyRatioMae > LINEAGE_AUDIO_DIFFERENCE_ENERGY_RATIO_MAE_MAX
    || directCrossCorrelationMean < LINEAGE_AUDIO_CROSS_CORRELATION_MEAN_MIN
    || directCrossCorrelationP05 < LINEAGE_AUDIO_CROSS_CORRELATION_P05_MIN
  ) {
    fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "source/clean perceptual audio lineage exceeds tolerance");
  }
  return Object.freeze({
    expected_samples: left.samples,
    clean_samples: right.samples,
    compared_windows: count,
    rms_mae_scaled_1e9: Math.round(rmsMae * 1_000_000_000),
    zcr_mae_scaled_1e9: Math.round(zcrMae * 1_000_000_000),
    autocorrelation_lags: LINEAGE_AUDIO_AUTOCORRELATION_LAGS,
    autocorrelation_mae_scaled_1e9: Math.round(autocorrelationMae * 1_000_000_000),
    autocorrelation_p95_scaled_1e9: Math.round(autocorrelationP95 * 1_000_000_000),
    difference_energy_ratio_mae_scaled_1e9: Math.round(differenceEnergyRatioMae * 1_000_000_000),
    direct_cross_correlation_lags: LINEAGE_AUDIO_CROSS_CORRELATION_LAGS,
    direct_cross_correlation_sample_stride: LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE,
    direct_cross_correlation_mean_scaled_1e9: Math.round(
      directCrossCorrelationMean * 1_000_000_000,
    ),
    direct_cross_correlation_p05_scaled_1e9: Math.round(
      directCrossCorrelationP05 * 1_000_000_000,
    ),
    rms_mae_max_scaled_1e9: Math.round(LINEAGE_AUDIO_RMS_MAE_MAX * 1_000_000_000),
    zcr_mae_max_scaled_1e9: Math.round(LINEAGE_AUDIO_ZCR_MAE_MAX * 1_000_000_000),
    autocorrelation_mae_max_scaled_1e9: Math.round(
      LINEAGE_AUDIO_AUTOCORRELATION_MAE_MAX * 1_000_000_000,
    ),
    autocorrelation_p95_max_scaled_1e9: Math.round(
      LINEAGE_AUDIO_AUTOCORRELATION_P95_MAX * 1_000_000_000,
    ),
    difference_energy_ratio_mae_max_scaled_1e9: Math.round(
      LINEAGE_AUDIO_DIFFERENCE_ENERGY_RATIO_MAE_MAX * 1_000_000_000,
    ),
    direct_cross_correlation_mean_min_scaled_1e9: Math.round(
      LINEAGE_AUDIO_CROSS_CORRELATION_MEAN_MIN * 1_000_000_000,
    ),
    direct_cross_correlation_p05_min_scaled_1e9: Math.round(
      LINEAGE_AUDIO_CROSS_CORRELATION_P05_MIN * 1_000_000_000,
    ),
  });
}

function fullDecodeEvidence(bindings) {
  return Object.fromEntries(["source", "clean", "final"].map((role) => [role, {
    input_sha256: bindings[role].sha256,
    status: "PASS_FULL_DECODE",
    decode_errors: 0,
  }]));
}

async function collectCleanupError(errors, operation) {
  try {
    await operation();
  } catch (error) {
    errors.push(error);
  }
}

/**
 * Create an unregistered source-only provider. The only configurable value may
 * lower the fixed timeout; binary paths, SHAs, argv templates and output caps
 * cannot be overridden by a caller.
 */
export function createLocalEditFixedMediaProvider(options = {}) {
  exactKeys(options, Object.keys(options).length === 0 ? [] : ["timeoutMs"], "provider options");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > DEFAULT_TIMEOUT_MS) {
    fail("LOCAL_EDIT_FIXED_MEDIA_INPUT_INVALID", "timeoutMs may only lower the fixed timeout");
  }
  return Object.freeze({
    async verify(request) {
      const bindings = await validateRequest(request);
      for (const role of REQUIRED_FILE_ROLES) bindings[role] = Object.freeze({ role, ...bindings[role] });
      const edl = validateEdl(
        await readSmallHeldFdFully(
          bindings.edit_plan.fd,
          bindings.edit_plan.size,
          "edit_plan",
          MAX_EDIT_PLAN_BYTES,
        ),
        bindings,
      );
      let ffmpeg;
      let ffprobe;
      let ffmpegExecutionCopy;
      let ffprobeExecutionCopy;
      let evidence;
      let primaryError;
      try {
        let bundled;
        try {
          bundled = await resolveBundledMediaRuntime({ needs: LOCAL_EDIT_FIXED_MEDIA_RUNTIME_NEEDS });
        } catch (error) {
          fail("LOCAL_EDIT_FIXED_MEDIA_RUNTIME_UNAVAILABLE", `${error?.code ?? "MEDIA_RUNTIME_UNAVAILABLE"}: ${error?.message ?? "bundled media runtime unavailable"}`);
        }
        ffmpeg = await openPinnedExecutableBinding({ path: bundled.ffmpeg.path, sha256: LOCAL_EDIT_FIXED_FFMPEG.sha256, label: "ffmpeg" });
        ffprobe = await openPinnedExecutableBinding({ path: bundled.ffprobe.path, sha256: LOCAL_EDIT_FIXED_FFPROBE.sha256, label: "ffprobe" });
        ffmpegExecutionCopy = await ffmpeg.createPrivateExecutionCopy();
        ffprobeExecutionCopy = await ffprobe.createPrivateExecutionCopy();
        const runtime = { ffmpeg: ffmpegExecutionCopy, ffprobe: ffprobeExecutionCopy, timeoutMs };
        const probes = {};
        for (const role of ["source", "clean", "final"]) probes[role] = await probeMedia(bindings[role], runtime);
        if (Object.values(probes).some((value) => value.durationMs > LINEAGE_MEDIA_DURATION_MAX_MS)) {
          fail(
            "LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH",
            "source, clean and final must stay within the fixed media duration ceiling",
          );
        }
        if (
          edl.value.segments.some((segment) => segment.source_end_ms > probes.source.durationMs + DURATION_TOLERANCE_MS)
          || Math.abs(edl.durationMs - probes.clean.durationMs) > DURATION_TOLERANCE_MS
          || Math.abs(probes.clean.durationMs - probes.final.durationMs) > DURATION_TOLERANCE_MS
        ) {
          fail("LOCAL_EDIT_FIXED_MEDIA_EDL_MISMATCH", "EDL, source, clean and final durations do not bind");
        }
        for (const role of ["source", "clean", "final"]) await fullDecode(bindings[role], runtime);

        const expectedVideo = await derivedVideo(bindings.source, runtime, "edl", edl.value.segments);
        const cleanVideo = await derivedVideo(bindings.clean, runtime, "full", edl.value.segments);
        const videoLineageMetrics = compareEdlVideo(expectedVideo, cleanVideo);
        const expectedAudio = await derivedPcm(bindings.source, runtime, edl.value.segments);
        const cleanAudio = await derivedPcm(bindings.clean, runtime);
        const audioLineageMetrics = compareEdlAudio(expectedAudio, cleanAudio);
        const finalAudio = await derivedPcm(bindings.final, runtime);
        if (!cleanAudio.equals(finalAudio)) {
          fail("LOCAL_EDIT_FIXED_MEDIA_PCM_MISMATCH", "clean/final normalized PCM differs");
        }
        const cleanVisual = await visualFingerprint(bindings.clean, runtime);
        const finalVisual = await visualFingerprint(bindings.final, runtime);
        const visualDerivationSha256 = compareVisualDerivation(cleanVisual, finalVisual);
        const segmentClosureSha256 = localEditCanonicalSha256(edl.value.segments, "EDL segments");
        const videoLineageSha256 = localEditCanonicalSha256({
          schema_version: "baishang-local-edit-fixed-video-lineage.v1",
          profile: PROVIDER_CONTRACT.lineage_video_profile,
          source_sha256: bindings.source.sha256,
          clean_sha256: bindings.clean.sha256,
          edit_plan_sha256: bindings.edit_plan.sha256,
          segment_closure_sha256: segmentClosureSha256,
          expected_video_sha256: sha256(expectedVideo),
          clean_video_sha256: sha256(cleanVideo),
          perceptual_metrics: videoLineageMetrics,
        }, "video lineage");
        const audioLineageSha256 = localEditCanonicalSha256({
          schema_version: "baishang-local-edit-fixed-audio-lineage.v1",
          profile: PROVIDER_CONTRACT.pcm_profile,
          source_sha256: bindings.source.sha256,
          clean_sha256: bindings.clean.sha256,
          edit_plan_sha256: bindings.edit_plan.sha256,
          segment_closure_sha256: segmentClosureSha256,
          expected_pcm_sha256: sha256(expectedAudio),
          clean_pcm_sha256: sha256(cleanAudio),
          perceptual_metrics: audioLineageMetrics,
        }, "audio lineage");

        await assertRequestFilesEndCas(bindings);
        await ffmpegExecutionCopy.assertEndCas();
        await ffprobeExecutionCopy.assertEndCas();
        await ffmpeg.assertEndCas();
        await ffprobe.assertEndCas();
        evidence = Object.freeze({
          schema_version: LOCAL_EDIT_MEDIA_REPLAY_PROVIDER_SCHEMA,
          provider: {
            name: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_NAME,
            version: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_VERSION,
            sha256: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256,
          },
          inputs: {
            source_sha256: bindings.source.sha256,
            clean_sha256: bindings.clean.sha256,
            final_sha256: bindings.final.sha256,
            edit_plan_sha256: bindings.edit_plan.sha256,
            asset_closure_sha256: request.artifact_closure_sha256,
          },
          final_probe: {
            input_sha256: bindings.final.sha256,
            video_stream_count: probes.final.video,
            audio_stream_count: probes.final.audio,
            other_stream_count: probes.final.other,
            duration_ms: probes.final.durationMs,
          },
          full_decode: fullDecodeEvidence(bindings),
          source_to_clean: {
            source_sha256: bindings.source.sha256,
            clean_sha256: bindings.clean.sha256,
            edit_plan_sha256: bindings.edit_plan.sha256,
            segment_count: edl.value.segments.length,
            video_lineage_sha256: videoLineageSha256,
            audio_lineage_sha256: audioLineageSha256,
            audio_profile_schema_version: LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE.schema_version,
            audio_profile_sha256: LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE_SHA256,
            audio_window_samples: LINEAGE_AUDIO_WINDOW_SAMPLES,
            audio_maximum_media_duration_ms: LINEAGE_MEDIA_DURATION_MAX_MS,
            audio_maximum_pcm_samples: LINEAGE_AUDIO_MAX_SAMPLES,
            audio_direct_cross_correlation_lags: [...LINEAGE_AUDIO_CROSS_CORRELATION_LAGS],
            audio_direct_cross_correlation_sample_stride: LINEAGE_AUDIO_FEATURE_SAMPLE_STRIDE,
            audio_direct_cross_correlation_mean_scaled_1e9:
              audioLineageMetrics.direct_cross_correlation_mean_scaled_1e9,
            audio_direct_cross_correlation_p05_scaled_1e9:
              audioLineageMetrics.direct_cross_correlation_p05_scaled_1e9,
            audio_direct_cross_correlation_mean_min_scaled_1e9:
              LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE
                .direct_cross_correlation_mean_min_scaled_1e9,
            audio_direct_cross_correlation_p05_min_scaled_1e9:
              LOCAL_EDIT_FIXED_MEDIA_AUDIO_PERCEPTUAL_PROFILE
                .direct_cross_correlation_p05_min_scaled_1e9,
            status: "PASS_BOUNDED_PERCEPTUAL_AV_LINEAGE",
          },
          clean_to_final: {
            clean_sha256: bindings.clean.sha256,
            final_sha256: bindings.final.sha256,
            pcm_sha256: sha256(cleanAudio),
            visual_derivation_sha256: visualDerivationSha256,
            status: "PASS_PCM_AND_VISUAL_DERIVATION",
          },
          controls: {
            network_protocols_used: 0,
            device_inputs_used: 0,
            external_urls_used: 0,
            caller_supplied_argv_used: 0,
            production_database_reads: 0,
            production_ledger_reads: 0,
            platform_actions: 0,
          },
        });
      } catch (error) {
        primaryError = error;
      }

      const cleanupErrors = [];
      if (ffprobeExecutionCopy !== undefined) {
        await collectCleanupError(cleanupErrors, () => ffprobeExecutionCopy.cleanup());
      }
      if (ffmpegExecutionCopy !== undefined) {
        await collectCleanupError(cleanupErrors, () => ffmpegExecutionCopy.cleanup());
      }
      if (ffprobe !== undefined) {
        await collectCleanupError(cleanupErrors, () => ffprobe.assertEndCas());
      }
      if (ffmpeg !== undefined) {
        await collectCleanupError(cleanupErrors, () => ffmpeg.assertEndCas());
      }
      if (ffprobe !== undefined) await collectCleanupError(cleanupErrors, () => ffprobe.close());
      if (ffmpeg !== undefined) await collectCleanupError(cleanupErrors, () => ffmpeg.close());
      await collectCleanupError(cleanupErrors, () => assertRequestFilesEndCas(bindings));

      if (primaryError !== undefined) {
        if (cleanupErrors.length > 0) {
          Object.defineProperty(primaryError, "cleanupErrors", {
            value: Object.freeze([...cleanupErrors]),
            enumerable: false,
          });
        }
        throw primaryError;
      }
      if (cleanupErrors.length > 0) throw cleanupErrors[0];
      return evidence;
    },
  });
}

export const LOCAL_EDIT_FIXED_MEDIA_PROVIDER_CONTRACT_JSON = canonicalLocalEditJson(PROVIDER_CONTRACT);
