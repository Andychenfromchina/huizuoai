// D2 / TECH-DT-2 (parent TECH-DEPT-PARALLEL-20260916-001) candidate.
//
// Minimal governed Host H.264 encoding channel for the local-edit pipeline.
// Internal module: never exported by index.js and it never receives caller argv.
//
// What this channel guarantees:
//   * one Host-pinned ffmpeg/ffprobe pair, held-FD bound, identity and SHA-256
//     re-checked around every spawn;
//   * one fixed argv template per step; input only through held FD 3 ("fd:"),
//     no filter graph, no caller text, no arbitrary option, no arbitrary path;
//   * exactly ONE encode attempt per request: no parameter retry, no input
//     pixel-format probe (-allow_sw / input nv12 are known-invalid and are not
//     replayed), no encoder fallback chain;
//   * a non-H.264 result is a hard failure: mpeg4 is never reported as H.264;
//   * output is confined to a fresh Host-owned run directory (mode 0700);
//   * success is reported only after ffprobe proves codec_name === "h264" and a
//     full "-xerror -err_detect explode" decode of the written file succeeds.
//
// Local SDK VTErrors.h identifies -12908 as kVTCouldNotFindVideoEncoderErr.
// This does not establish why an employee sandbox cannot find the encoder.

import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, lstatSync, realpathSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, dirname, parse } from "node:path";

import { openPinnedExecutableBinding, invokePinnedMediaHelper } from "../../dsh-reference-media-analysis/lib/reused/local-edit-fixed-binary-binding.js";
import { runFixedProcess } from "../../dsh-reference-media-analysis/lib/reused/local-edit-fixed-process-runner.js";

import { runOwnedProcess, assertNotCancelled } from "../../dsh-reference-media-analysis/lib/reused/local-edit-process-lifecycle.js";

// Retain descriptors if the shared lifecycle cannot confirm process termination.
const unresolvedResources = new Set();

export const LOCAL_EDIT_FIXED_H264_WORKER_SCHEMA = "baishang-local-edit-fixed-h264-worker.v1";
export const LOCAL_EDIT_FIXED_H264_REQUEST_SCHEMA = "baishang-local-edit-fixed-h264-request.v2";
export const LOCAL_EDIT_FIXED_H264_RECEIPT_SCHEMA = "baishang-local-edit-fixed-h264-receipt.v1";

const SHA256 = /^[0-9a-f]{64}$/u;
const FINITE_CODEC_NAME = /^[a-z0-9_]{1,32}$/u;
const OUTPUT_FILE_NAME = "out.mp4";
const READ_SIZE = 1024 * 1024;
const MEGABYTE = 1024 * 1024;

export const LOCAL_EDIT_FIXED_H264_PROFILE = Object.freeze({
  contract: "ONE_PINNED_BINARY_ONE_TEMPLATE_ONE_ATTEMPT",
  codec: "h264",
  video_profile: "high",
  container_format: "mp4",
  output_pixel_format: "yuv420p",
  video_bitrate_kbps: 6_000,
  video_maxrate_kbps: 8_000,
  video_bufsize_kbps: 12_000,
  audio_codec: "aac",
  audio_bitrate_kbps: 128,
  audio_channels: 2,
  max_edit_duration_ms: 180_000,
  max_source_offset_ms: 3_600_000,
  max_input_bytes: 4 * 1024 * MEGABYTE,
  max_output_bytes: 512 * MEGABYTE,
  reserved_moov_bytes: 8 * MEGABYTE,
  output_check_interval_ms: 25,
  duration_tolerance_ms: 100,
  encode_timeout_ms: 600_000,
  probe_timeout_ms: 60_000,
  decode_timeout_ms: 600_000,
  probe_stdout_limit: 2 * MEGABYTE,
  process_stdout_limit: 64 * 1024,
});

export const LOCAL_EDIT_FIXED_H264_PROFILE_SHA256 = createHash("sha256")
  .update(JSON.stringify(LOCAL_EDIT_FIXED_H264_PROFILE))
  .digest("hex");

// Software, non-GPL H.264 encoders only. libx264 (GPL) is deliberately absent:
// this candidate may not introduce a GPL dependency or install an encoder.
export const LOCAL_EDIT_FIXED_H264_ENCODERS = Object.freeze([
  Object.freeze({
    name: "libopenh264",
    hardware: false,
    scope: "BUNDLED_BUILD_ONLY_BSD_2_CLAUSE_NO_GPL_DEPENDENCY",
  }),
  Object.freeze({
    name: "h264_videotoolbox",
    hardware: true,
    scope: "SYSTEM_FRAMEWORK_ONE_ATTEMPT_REQUIRES_EXPLICIT_HOST_ACKNOWLEDGEMENT",
  }),
]);
// No default: the Host must explicitly select a supported encoder.
export const LOCAL_EDIT_FIXED_H264_DEFAULT_ENCODER = null;

export class LocalEditFixedH264Error extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditFixedH264Error";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditFixedH264Error(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected, label) {
  if (!isRecord(value)) fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", `${label} must be an object`);
  const keys = Object.keys(value);
  if (keys.length !== expected.length || !expected.every((key) => keys.includes(key))) {
    fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", `${label} keys must be exact`);
  }
  return value;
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

function noFollowReadFlags() {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail("LOCAL_EDIT_FIXED_H264_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function isInside(root, candidate) {
  const value = relative(root, candidate);
  return value === "" || (value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value));
}

async function digestHandle(handle, size, label, signal) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(READ_SIZE, Math.max(size, 1)));
  let offset = 0;
  while (offset < size) {
    assertNotCancelled(signal);
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    assertNotCancelled(signal);
    if (bytesRead < 1) fail("LOCAL_EDIT_FIXED_H264_INPUT_DRIFT", `${label} truncated while held`);
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

function assertCanonicalDirectory(directoryPath, label) {
  if (typeof directoryPath !== "string" || !isAbsolute(directoryPath) || directoryPath.includes("\0")) {
    fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", `${label} must be an absolute path`);
  }
  const absolute = resolve(directoryPath);
  let info;
  try {
    info = lstatSync(absolute);
  } catch (error) {
    fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", `${label} is unavailable: ${error.code ?? "unknown"}`);
  }
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(absolute) !== absolute) {
    fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", `${label} must be one canonical non-symlink directory`);
  }
  return absolute;
}

function assertPinnedBinary(value, label) {
  exactKeys(value, ["path", "sha256"], `${label} pin`);
  if (
    typeof value.sha256 !== "string"
    || !SHA256.test(value.sha256)
    || typeof value.path !== "string"
    || !isAbsolute(value.path)
    || resolve(value.path) !== value.path
    || value.path.includes("\0")
  ) {
    fail("LOCAL_EDIT_FIXED_H264_SPEC_INVALID", `${label} pin must be a canonical absolute path with a SHA-256`);
  }
  return Object.freeze({ path: value.path, sha256: value.sha256 });
}

function validateWorkerOptions(options) {
  if (!isRecord(options)) fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", "worker options must be an object");
  const keys = Object.keys(options);
  const required = ["ffmpeg", "ffprobe", "sourceRoots", "runRoot", "encoder"];
  const optional = ["hardwareEncoderAck", "confinement"];
  if (
    !required.every((key) => keys.includes(key))
    || keys.some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", "worker options keys must be exact");
  }
  const ffmpeg = assertPinnedBinary(options.ffmpeg, "ffmpeg");
  const ffprobe = assertPinnedBinary(options.ffprobe, "ffprobe");
  if (!Array.isArray(options.sourceRoots) || options.sourceRoots.length < 1) {
    fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", "sourceRoots must contain at least one fixed trusted root");
  }
  const sourceRoots = Object.freeze(
    options.sourceRoots.map((root, index) => assertCanonicalDirectory(root, `sourceRoots[${index}]`)),
  );
  if (new Set(sourceRoots).size !== sourceRoots.length) {
    fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", "sourceRoots must be unique");
  }
  const encoderName = options.encoder;
  const encoder = LOCAL_EDIT_FIXED_H264_ENCODERS.find((entry) => entry.name === encoderName);
  if (encoder === undefined) {
    fail("LOCAL_EDIT_FIXED_H264_SPEC_INVALID", "encoder is not in the fixed allowlist");
  }
  const hardwareEncoderAck = options.hardwareEncoderAck === true;
  if (encoder.hardware && !hardwareEncoderAck) {
    fail(
      "LOCAL_EDIT_FIXED_H264_SPEC_INVALID",
      "a hardware encoder requires an explicit Host acknowledgement for one recorded attempt",
    );
  }
  const runRoot = assertCanonicalDirectory(options.runRoot, "Host run root");
  let confinement;
  if (options.confinement !== undefined) {
    exactKeys(options.confinement, ["profile", "assertOwned"], "Host confinement");
    if (typeof options.confinement.profile !== "string" || options.confinement.profile.length < 1
        || typeof options.confinement.assertOwned !== "function")
      fail("LOCAL_EDIT_FIXED_H264_SPEC_INVALID", "Host confinement is invalid");
    confinement = Object.freeze({ ...options.confinement });
    confinement.assertOwned();
  }
  const rootPins = [...sourceRoots, runRoot].map(path => {
    const info = lstatSync(path);
    if (path === runRoot && (info.uid !== process.getuid() || (info.mode & 0o022) !== 0)) fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", "Host output root must be owned and not writable by other users");
    return {path, identity: directoryIdentity(info)};
  });
  return Object.freeze({
    runRoot, rootPins, confinement,
    ffmpeg,
    ffprobe,
    sourceRoots,
    encoder: encoder.name,
    hardwareEncoder: encoder.hardware,
    hardwareEncoderAck,
  });
}

function validateRequest(config, request) {
  exactKeys(request, ["schema_version", "asset", "edit"], "request");
  if (request.schema_version !== LOCAL_EDIT_FIXED_H264_REQUEST_SCHEMA) {
    fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", "request schema is unsupported");
  }
  exactKeys(request.asset, ["path", "sha256", "size"], "request.asset");
  exactKeys(request.edit, ["start_ms", "duration_ms"], "request.edit");
  const profile = LOCAL_EDIT_FIXED_H264_PROFILE;
  if (
    typeof request.asset.path !== "string"
    || !isAbsolute(request.asset.path)
    || resolve(request.asset.path) !== request.asset.path
    || request.asset.path.includes("\0")
    || typeof request.asset.sha256 !== "string"
    || !SHA256.test(request.asset.sha256)
    || !Number.isSafeInteger(request.asset.size)
    || request.asset.size < 1
    || request.asset.size > profile.max_input_bytes
  ) {
    fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", "request.asset binding is invalid");
  }
  if (!config.sourceRoots.some((root) => isInside(root, request.asset.path))) {
    fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", "asset path is outside every fixed trusted root");
  }
  const { start_ms: startMs, duration_ms: durationMs } = request.edit;
  if (
    !Number.isSafeInteger(startMs)
    || !Number.isSafeInteger(durationMs)
    || startMs < 0
    || startMs > profile.max_source_offset_ms
    || durationMs < 1
    || durationMs > profile.max_edit_duration_ms
  ) {
    fail(
      "LOCAL_EDIT_FIXED_H264_EDIT_LIMIT",
      "bounded edit parameters are outside the fixed channel limits",
    );
  }
  return Object.freeze({
    assetPath: request.asset.path,
    assetSha256: request.asset.sha256,
    assetSize: request.asset.size,
    edit: Object.freeze({ start_ms: startMs, duration_ms: durationMs }),
    runRoot: config.runRoot,
    runId: randomUUID(),
  });
}

function millisecondsToSeconds(milliseconds) {
  return (milliseconds / 1000).toFixed(3);
}

/**
 * Pure, exported for review: the only argv this channel can build for encoding.
 * No caller text, no filter graph, no hardware-acceleration switch, no input
 * pixel-format conversion, no non-H.264 encoder.
 */
export function localEditFixedH264EncodeArgs({ profile, encoder, edit }) {
  return Object.freeze([
    "-nostdin",
    "-hide_banner",
    "-loglevel", "error",
    "-protocol_whitelist", "fd",
    "-enable_drefs", "0",
    "-fd", "3",
    "-ss", millisecondsToSeconds(edit.start_ms),
    "-i", "fd:",
    "-t", millisecondsToSeconds(edit.duration_ms),
    "-map", "0:V:0",
    "-map", "0:a:0",
    "-c:v", encoder,
    "-profile:v", profile.video_profile,
    "-pix_fmt", profile.output_pixel_format,
    "-b:v", `${profile.video_bitrate_kbps}k`,
    "-maxrate", `${profile.video_maxrate_kbps}k`,
    "-bufsize", `${profile.video_bufsize_kbps}k`,
    "-c:a", profile.audio_codec,
    "-b:a", `${profile.audio_bitrate_kbps}k`,
    "-ac", String(profile.audio_channels),
    "-fs", String(profile.max_output_bytes),
    "-y",
    "-protocol_whitelist", "fd",
    "-fd", "4",
    // MP4 otherwise creates a third tmcd track from inherited timecode metadata.
    "-write_tmcd", "0",
    "-moov_size", String(profile.reserved_moov_bytes),
    "-f", profile.container_format,
    "fd:",
  ]);
}

export function localEditFixedH264ProbeArgs() {
  return Object.freeze([
    "-v", "error",
    "-protocol_whitelist", "fd",
    "-fd", "3",
    "-show_entries", "stream=index,codec_type,codec_name,profile,level,pix_fmt,extradata,extradata_size:format=duration,format_name",
    "-show_data",
    "-of", "json",
    "fd:",
  ]);
}

export function localEditFixedH264DecodeArgs() {
  return Object.freeze([
    "-nostdin",
    "-hide_banner",
    "-loglevel", "error",
    "-protocol_whitelist", "fd",
    "-fd", "3",
    "-i", "fd:",
    "-xerror",
    "-err_detect", "explode",
    "-map", "0",
    "-f", "null",
    "-",
  ]);
}

const ENCODER_FAILURE_PATTERNS = Object.freeze([
  Object.freeze(["VIDEOTOOLBOX_COMPRESSION_SESSION", /cannot create compression session/iu]),
  Object.freeze(["ENCODER_NOT_FOUND", /unknown encoder|encoder '[^']*' not found|not currently supported/iu]),
  Object.freeze(["INPUT_OPEN_OR_DECODE", /error opening input|invalid data found|error while decoding/iu]),
  Object.freeze(["OUTPUT_WRITE_FAILED", /could not write header|error writing trailer|permission denied/iu]),
]);

/**
 * Finite classification only. Returns class names plus at most one integer
 * session code; raw stderr, paths, URLs and media bytes are never propagated.
 */
export function classifyLocalEditFixedH264Failure(stderrText) {
  const text = typeof stderrText === "string" ? stderrText : "";
  const classes = ENCODER_FAILURE_PATTERNS
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
  const sessionCode = text.match(/cannot create compression session:\s*(-?\d{1,9})/u);
  return Object.freeze({
    classes: Object.freeze(classes),
    session_error_code: sessionCode === null ? null : Number(sessionCode[1]),
  });
}

function encoderFailureCode(failure) {
  if (failure.session_error_code !== null || failure.classes.includes("VIDEOTOOLBOX_COMPRESSION_SESSION")) {
    return "LOCAL_EDIT_FIXED_H264_ENCODER_SESSION_UNAVAILABLE";
  }
  if (failure.classes.includes("ENCODER_NOT_FOUND")) {
    return "LOCAL_EDIT_FIXED_H264_ENCODER_UNAVAILABLE";
  }
  return "LOCAL_EDIT_FIXED_H264_ENCODE_FAILED";
}

function boundedFailure(code, message, failure) {
  const error = new LocalEditFixedH264Error(code, message);
  Object.defineProperty(error, "detail", {
    value: Object.freeze({
      classes: failure.classes,
      session_error_code: failure.session_error_code,
      attempts: 1,
      encoder_retries: 0,
      parameter_variants: 0,
      mpeg4_fallbacks: 0,
    }),
    enumerable: false,
  });
  return error;
}

async function createRunDirectory(runRoot, runId) {
  const runDirectory = join(runRoot, runId);
  try {
    await mkdir(runDirectory, { mode: 0o700 });
  } catch (error) {
    fail("LOCAL_EDIT_FIXED_H264_RUN_EXISTS", `run directory is not fresh: ${error.code ?? "unknown"}`);
  }
  const created = lstatSync(runDirectory);
  if (!created.isDirectory() || created.isSymbolicLink() || (created.mode & 0o777) !== 0o700) {
    fail("LOCAL_EDIT_FIXED_H264_RUN_INVALID", "run directory identity or mode is invalid");
  }
  return runDirectory;
}

// Directory timestamps change when children are created; identity and permissions do not.
function directoryIdentity(s) { return {dev:s.dev, ino:s.ino, mode:s.mode, uid:s.uid, gid:s.gid}; }
async function bindDirectoryChain(path, bindings, holdDescriptors = true) {
  const paths = []; for(let at=path;;at=dirname(at)){ paths.unshift(at); if(at===parse(at).root)break; }
  for(const path of paths) {
    const existing = bindings.find(b=>b.path===path);
    if(existing && (!holdDescriptors || existing.handle))continue;
    const before=lstatSync(path);
    if(!before.isDirectory() || before.isSymbolicLink() || realpathSync(path)!==path)
      fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", "directory chain must be canonical");
    const identity=directoryIdentity(before);
    if(existing && !sameIdentity(existing.identity,identity))fail("LOCAL_EDIT_FIXED_H264_PATH_DRIFT", "directory changed before binding");
    // Reading a known input needs ancestor traversal, not directory listing.
    // Output ancestors still hold directory FDs for their original write binding.
    const handle=holdDescriptors ? await open(path, noFollowReadFlags() | fsConstants.O_DIRECTORY) : undefined;
    if(existing)existing.handle=handle; else bindings.push({path,handle,identity});
    if(handle && !sameIdentity(identity,directoryIdentity(await handle.stat())))fail("LOCAL_EDIT_FIXED_H264_PATH_INVALID", "directory changed during open");
  }
}
async function checkDirectories(bindings) {
  for(const b of bindings) {
    if(!sameIdentity(b.identity,directoryIdentity(lstatSync(b.path))) || (b.handle && !sameIdentity(b.identity,directoryIdentity(await b.handle.stat()))))
      fail("LOCAL_EDIT_FIXED_H264_PATH_DRIFT", "bound directory changed");
  }
}
async function runBoundProcess(binding, invocation) {
  const { outputHandle, check, confinement, privateRoot, ...processInvocation } = invocation;
  let copy, result, problem;
  try {
    assertNotCancelled(invocation.signal);
    await check(); await binding.assertEndCas();
    copy = await binding.createPrivateExecutionCopy(confinement ? {tempRoot: privateRoot} : undefined);
    const executable = confinement ? "/usr/bin/sandbox-exec" : copy.path;
    const args = confinement ? ["-p", confinement.profile, copy.path, ...processInvocation.args] : processInvocation.args;
    await copy.assertEndCas(); await check(); assertNotCancelled(invocation.signal);
    if (outputHandle) {
      // Both descriptors are already held. The encoder never opens a user/run path.
      await invokePinnedMediaHelper({operation:"rewind-fd3",fds:[invocation.mediaFd],signal:invocation.signal});
      const controller=new AbortController();
      const cancel=()=>controller.abort(); invocation.signal?.addEventListener("abort",cancel,{once:true});
      if(invocation.signal?.aborted)controller.abort();
      let monitorError, checking=false;
      const timer=setInterval(async()=>{
        if(checking)return; checking=true;
        try { if((await outputHandle.stat()).size>LOCAL_EDIT_FIXED_H264_PROFILE.max_output_bytes)
          fail("LOCAL_EDIT_FIXED_H264_OUTPUT_LIMIT", "output exceeded the fixed byte ceiling"); }
        catch(e){monitorError=e;controller.abort();} finally{checking=false;}
      },LOCAL_EDIT_FIXED_H264_PROFILE.output_check_interval_ms);
      try {
        result=await runOwnedProcess({...processInvocation,executable,args,fds:[invocation.mediaFd,outputHandle.fd],signal:controller.signal});
      } catch(e) { throw e.code?.includes("KILL_FAILED") ? e : monitorError ?? e; }
      finally {clearInterval(timer);invocation.signal?.removeEventListener("abort",cancel);while(checking)await new Promise(r=>setTimeout(r,1));}
      if(monitorError)throw monitorError;
    } else result=await runFixedProcess({...processInvocation,executable,args});
    await copy.assertEndCas(); await binding.assertEndCas(); await check(); assertNotCancelled(invocation.signal);
  } catch(e){problem=e;}
  // runOwnedProcess/runFixedProcess only resolve cancellation after close + group reap.
  if(problem?.code?.includes("KILL_FAILED")) {
    unresolvedResources.add({binding,copy,invocation});
    throw problem;
  }
  try {if(copy)await copy.assertEndCas(); await binding.assertEndCas();} catch(e){problem=e;}
  try {await copy?.cleanup();} catch(e){problem=e;}
  if(problem)throw problem;
  return result;
}

async function probeOutput(ffprobeBinding, mediaFd, signal, check, config) {
  const result = await runBoundProcess(ffprobeBinding, {
    mediaFd,
    timeoutMs: LOCAL_EDIT_FIXED_H264_PROFILE.probe_timeout_ms,
    stdoutLimit: LOCAL_EDIT_FIXED_H264_PROFILE.probe_stdout_limit,
    label: "h264-output-probe", signal, check, confinement: config.confinement, privateRoot: config.runRoot,
    args: localEditFixedH264ProbeArgs(),
  });
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout));
  } catch {
    fail("LOCAL_EDIT_FIXED_H264_PROBE_FAILED", "ffprobe JSON is invalid");
  }
  return localEditFixedH264ValidateProbe(value, config.encoder);
}

// Shared by the worker and single-attempt sandbox harness. Validate actual SPS
// bytes from the pinned probe; a codec name or requested profile is insufficient.
export function localEditFixedH264ValidateProbe(value, encoder) {
  if (!isRecord(value) || !Array.isArray(value.streams) || !isRecord(value.format)) {
    fail("LOCAL_EDIT_FIXED_H264_PROBE_FAILED", "ffprobe output shape is invalid");
  }
  const videoStreams = value.streams.filter((stream) => stream?.codec_type === "video");
  const audioStreams = value.streams.filter((stream) => stream?.codec_type === "audio");
  const otherStreams = value.streams.length - videoStreams.length - audioStreams.length;
  const durationMs = Math.round(Number(value.format.duration) * 1000);
  if (
    videoStreams.length !== 1
    || audioStreams.length !== 1
    || otherStreams !== 0
    || !Number.isSafeInteger(durationMs)
    || durationMs < 1
  ) {
    fail("LOCAL_EDIT_FIXED_H264_PROBE_FAILED", "encoded output must be exactly one video and one audio stream");
  }
  const codecName = videoStreams[0].codec_name;
  // Hard stop: a non-H.264 codec (for example mpeg4) is never accepted or
  // relabelled. There is no fallback path that could return here.
  if (codecName !== LOCAL_EDIT_FIXED_H264_PROFILE.codec) {
    fail(
      "LOCAL_EDIT_FIXED_H264_CODEC_MISMATCH",
      `encoded video codec is not ${LOCAL_EDIT_FIXED_H264_PROFILE.codec}`,
    );
  }
  const video = videoStreams[0];
  if (video.profile !== "High" || video.pix_fmt !== "yuv420p"
      || !Number.isInteger(video.level) || video.level < 1
      || audioStreams[0].codec_name !== "aac") {
    fail("LOCAL_EDIT_FIXED_H264_PROFILE_MISMATCH", "output must be High yuv420p H.264 and AAC");
  }
  // FFprobe's fixed hex dump uses an 8-digit offset and a 39-column hex field.
  if (typeof video.extradata !== "string" || video.extradata.length > 65536
      || !Number.isInteger(video.extradata_size) || video.extradata_size < 8) {
    fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "missing bounded AVC configuration");
  }
  const chunks = [];
  let count = 0;
  for (const line of video.extradata.split("\n").filter(Boolean)) {
    const hex = line.slice(10, 49).replaceAll(" ", "");
    if (!/^[0-9a-f]{8}: /u.test(line) || parseInt(line.slice(0, 8), 16) !== count
        || !/^(?:[0-9a-f]{2}){1,16}$/u.test(hex)) {
      fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "invalid AVC hex dump");
    }
    const chunk = Buffer.from(hex, "hex"); chunks.push(chunk); count += chunk.length;
  }
  const avc = Buffer.concat(chunks);
  if (avc.length !== video.extradata_size || avc.length < 8 || avc[0] !== 1
      || avc[1] !== 100 || avc[3] !== video.level || (avc[4] & 3) !== 3
      || (avc[5] & 31) === 0) {
    fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "AVC configuration is not the required High profile");
  }
  let at = 6;
  const sps = [];
  for (let i = 0; i < (avc[5] & 31); i++) {
    if (at + 2 > avc.length) fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "truncated SPS length");
    const length = avc.readUInt16BE(at); at += 2;
    if (length < 4 || at + length > avc.length || avc[at] !== 0x67
        || avc[at + 1] !== 100 || avc[at + 2] !== avc[2] || avc[at + 3] !== video.level
        || (avc[at + 2] & 3) !== 0
        || (encoder === "libopenh264" && (avc[at + 2] & 12) !== 12)) {
      fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "SPS profile, constraints or level mismatch");
    }
    sps.push(Object.freeze({profile_idc: avc[at + 1], constraints: avc[at + 2], level_idc: avc[at + 3]}));
    at += length;
  }
  if (at >= avc.length || avc[at] === 0) fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "missing PPS");
  const ppsCount = avc[at++];
  for (let i = 0; i < ppsCount; i++) {
    if (at + 2 > avc.length) fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "truncated PPS length");
    const length = avc.readUInt16BE(at); at += 2;
    if (length < 1 || at + length > avc.length || avc[at] !== 0x68)
      fail("LOCAL_EDIT_FIXED_H264_SPS_INVALID", "invalid PPS");
    at += length;
  }

  const formatName = typeof value.format.format_name === "string"
    ? value.format.format_name.slice(0, 64)
    : null;
  return Object.freeze({
    video_codec_name: FINITE_CODEC_NAME.test(codecName) ? codecName : "unknown",
    video_profile: video.profile, level: video.level, pixel_format: video.pix_fmt, sps: Object.freeze(sps),
    video_stream_count: videoStreams.length,
    audio_stream_count: audioStreams.length,
    other_stream_count: otherStreams,
    duration_ms: durationMs,
    format_name: formatName,
  });
}

/**
 * Host-owned factory. Only Host bootstrap may supply the pinned binary pair and
 * the trusted source roots; model or caller arguments never reach this function.
 */
export function createLocalEditFixedH264Worker(options) {
  const config = validateWorkerOptions(options);
  return Object.freeze({
    profile: LOCAL_EDIT_FIXED_H264_PROFILE,
    encoder: config.encoder,
    hardwareEncoder: config.hardwareEncoder,
    /**
     * Encode one bounded edit of one bound asset into one fresh run directory.
     * Request and asset are Host-selected references; nothing else is accepted.
     */
    async encode(request, {signal} = {}) {
      if(signal !== undefined && !(signal instanceof AbortSignal)) fail("LOCAL_EDIT_FIXED_H264_INPUT_INVALID", "Host signal must be AbortSignal");
      assertNotCancelled(signal);
      const plan = validateRequest(config, request);
      const outputPath = join(plan.runRoot, plan.runId, OUTPUT_FILE_NAME);
      let inputHandle;
      let outputHandle;
      let inputIdentity;
      let ffmpegBinding;
      let ffprobeBinding;
      let primaryError;
      let receipt;
      const directories = [];
      let outputIdentity;
      const check = async () => {
        assertNotCancelled(signal);
        config.confinement?.assertOwned();
        for(const pin of config.rootPins) if(!sameIdentity(pin.identity,directoryIdentity(lstatSync(pin.path)))) fail("LOCAL_EDIT_FIXED_H264_PATH_DRIFT","Host root changed");
        await checkDirectories(directories);
        if(inputHandle && inputIdentity && (!sameIdentity(inputIdentity,fileIdentity(lstatSync(plan.assetPath))) || !sameIdentity(inputIdentity,fileIdentity(await inputHandle.stat())) || await digestHandle(inputHandle,plan.assetSize,"asset",signal)!==plan.assetSha256)) fail("LOCAL_EDIT_FIXED_H264_INPUT_DRIFT","source binding changed");
        if(outputHandle && outputIdentity && (!sameIdentity(outputIdentity,fileIdentity(lstatSync(outputPath))) || !sameIdentity(outputIdentity,fileIdentity(await outputHandle.stat())))) fail("LOCAL_EDIT_FIXED_H264_OUTPUT_DRIFT","output binding changed");
      };
      try {
        for(const pin of config.rootPins) if(!sameIdentity(pin.identity,directoryIdentity(lstatSync(pin.path)))) fail("LOCAL_EDIT_FIXED_H264_PATH_DRIFT","Host root changed since factory creation");
        await bindDirectoryChain(dirname(plan.assetPath), directories, false);
        await bindDirectoryChain(plan.runRoot, directories);
        await check();
        const runDirectory=await createRunDirectory(plan.runRoot, plan.runId);
        await bindDirectoryChain(runDirectory,directories); await check();
        outputHandle=await open(outputPath,fsConstants.O_CREAT|fsConstants.O_EXCL|fsConstants.O_RDWR|fsConstants.O_NOFOLLOW,0o600);
        const initialOutput=await outputHandle.stat();
        const checkOutputInode=async()=>{const p=lstatSync(outputPath),h=await outputHandle.stat();if(!p.isFile()||p.isSymbolicLink()||p.nlink!==1||h.nlink!==1||(p.mode & 0o777)!==0o600||p.uid!==process.getuid()||p.dev!==initialOutput.dev||p.ino!==initialOutput.ino||h.dev!==initialOutput.dev||h.ino!==initialOutput.ino)fail("LOCAL_EDIT_FIXED_H264_OUTPUT_DRIFT","output inode changed");};
        await checkOutputInode();
        const beforeOpen = lstatSync(plan.assetPath);
        if (
          !beforeOpen.isFile()
          || beforeOpen.isSymbolicLink()
          || beforeOpen.size !== plan.assetSize
        ) {
          fail(
            "LOCAL_EDIT_FIXED_H264_INPUT_INVALID",
            "asset must be one regular file of the declared size",
          );
        }
        inputHandle = await open(plan.assetPath, noFollowReadFlags());
        const openedInput = await inputHandle.stat();
        inputIdentity = fileIdentity(openedInput);
        if (
          !openedInput.isFile()
          || !sameIdentity(fileIdentity(beforeOpen), inputIdentity)
          || await digestHandle(inputHandle, openedInput.size, "asset",signal) !== plan.assetSha256
        ) {
          fail("LOCAL_EDIT_FIXED_H264_BINDING_MISMATCH", "asset bytes do not match the declared SHA-256");
        }
        ffmpegBinding = await openPinnedExecutableBinding({ ...config.ffmpeg, label: "ffmpeg" });
        ffprobeBinding = await openPinnedExecutableBinding({ ...config.ffprobe, label: "ffprobe" });

        // Exactly one fixed encode attempt. A failure ends this request: the
        // channel never replays it with different parameters or a fallback codec.
        try {
          await runBoundProcess(ffmpegBinding, {
            mediaFd: inputHandle.fd,
            timeoutMs: LOCAL_EDIT_FIXED_H264_PROFILE.encode_timeout_ms,
            stdoutLimit: LOCAL_EDIT_FIXED_H264_PROFILE.process_stdout_limit,
            label: "h264-encode", signal, outputHandle, confinement: config.confinement, privateRoot: config.runRoot,
            check: async()=>{await check();await checkOutputInode();},
            args: localEditFixedH264EncodeArgs({
              profile: LOCAL_EDIT_FIXED_H264_PROFILE,
              encoder: config.encoder,
              edit: plan.edit,
              outputPath,
            }),
          });
        } catch (error) {
          if(error.code !== "LOCAL_EDIT_FIXED_MEDIA_PROCESS_FAILED") throw error;
          const failure = classifyLocalEditFixedH264Failure(error?.message);
          throw boundedFailure(
            encoderFailureCode(failure),
            "the single fixed encode attempt failed and is not retried",
            failure,
          );
        }

        const afterEncode = await inputHandle.stat();
        if (
          !sameIdentity(inputIdentity, fileIdentity(afterEncode))
          || await digestHandle(inputHandle, afterEncode.size, "asset",signal) !== plan.assetSha256
        ) {
          fail("LOCAL_EDIT_FIXED_H264_INPUT_DRIFT", "asset descriptor changed during encoding");
        }

        let outputStat;
        try {
          outputStat = lstatSync(outputPath);
        } catch {
          fail("LOCAL_EDIT_FIXED_H264_OUTPUT_INVALID", "the fixed encode produced no output file");
        }
        if (
          !outputStat.isFile()
          || outputStat.isSymbolicLink()
          || outputStat.nlink !== 1
          || outputStat.size < 1
          || outputStat.size > LOCAL_EDIT_FIXED_H264_PROFILE.max_output_bytes
        ) {
          fail("LOCAL_EDIT_FIXED_H264_OUTPUT_INVALID", "encoded output must be one bounded regular file");
        }
        await checkOutputInode();
        const openedOutput = await outputHandle.stat();
        outputIdentity = fileIdentity(openedOutput);
        if (
          !openedOutput.isFile()
          || openedOutput.nlink !== 1
          || !sameIdentity(fileIdentity(outputStat), outputIdentity)
        ) {
          fail("LOCAL_EDIT_FIXED_H264_OUTPUT_DRIFT", "encoded output changed while opened");
        }
        const outputSha256 = await digestHandle(outputHandle, openedOutput.size, "output",signal);
        const probe = await probeOutput(ffprobeBinding, outputHandle.fd, signal, check, config);
        if(Math.abs(probe.duration_ms-plan.edit.duration_ms)>LOCAL_EDIT_FIXED_H264_PROFILE.duration_tolerance_ms) fail("LOCAL_EDIT_FIXED_H264_DURATION_MISMATCH","output duration differs from request by more than 100ms");
        await runBoundProcess(ffmpegBinding, {
          mediaFd: outputHandle.fd,
          timeoutMs: LOCAL_EDIT_FIXED_H264_PROFILE.decode_timeout_ms,
          stdoutLimit: LOCAL_EDIT_FIXED_H264_PROFILE.process_stdout_limit,
          label: "h264-output-decode", signal, check, confinement: config.confinement, privateRoot: config.runRoot,
          args: localEditFixedH264DecodeArgs(),
        });
        const finalOutput = fileIdentity(await outputHandle.stat());
        if (!sameIdentity(outputIdentity, finalOutput)) {
          fail("LOCAL_EDIT_FIXED_H264_OUTPUT_DRIFT", "encoded output changed during verification");
        }

        await check();
        if(await digestHandle(outputHandle,openedOutput.size,"output",signal)!==outputSha256) fail("LOCAL_EDIT_FIXED_H264_OUTPUT_DRIFT","output SHA changed during verification");
        await check();

        receipt = Object.freeze({
          schema_version: LOCAL_EDIT_FIXED_H264_RECEIPT_SCHEMA,
          status: "ENCODED_H264_PENDING_HOST_ACCEPTANCE",
          authority: "INTERNAL_WORKER_SELF_REPORT_NO_PUBLISH_AUTHORITY_NO_REGISTRATION",
          worker: Object.freeze({
            schema: LOCAL_EDIT_FIXED_H264_WORKER_SCHEMA,
            profile_sha256: LOCAL_EDIT_FIXED_H264_PROFILE_SHA256,
            encoder: config.encoder,
            confinement: config.confinement ? "HOST_SEATBELT_EVERY_MEDIA_STAGE" : "MACOS_NATIVE_PERMISSIONS",
            hardware_encoder: config.hardwareEncoder,
            hardware_encoder_ack: config.hardwareEncoderAck,
            ffmpeg_sha256: config.ffmpeg.sha256,
            ffprobe_sha256: config.ffprobe.sha256,
          }),
          run: Object.freeze({
            id: plan.runId,
            output_file_name: OUTPUT_FILE_NAME,
          }),
          edit: plan.edit,
          input: Object.freeze({
            sha256: plan.assetSha256,
            size: plan.assetSize,
          }),
          output: Object.freeze({
            sha256: outputSha256,
            size: openedOutput.size,
            codec: probe.video_codec_name,
            profile: probe.video_profile, level: probe.level, pixel_format: probe.pixel_format, sps: probe.sps,
            video_stream_count: probe.video_stream_count,
            audio_stream_count: probe.audio_stream_count,
            other_stream_count: probe.other_stream_count,
            duration_ms: probe.duration_ms,
            format_name: probe.format_name,
            duration_tolerance_ms: LOCAL_EDIT_FIXED_H264_PROFILE.duration_tolerance_ms,
            runtime_limit: "FFMPEG_FS_PLUS_25MS_MONITOR_NOT_OS_DISK_QUOTA",
          }),
          full_decode: Object.freeze({ status: "PASS_FULL_DECODE", decode_errors: 0 }),
          attempts: Object.freeze({
            encode_invocations: 1,
            encoder_retries: 0,
            parameter_variants: 0,
            mpeg4_fallbacks: 0,
          }),
          controls: Object.freeze({
            caller_supplied_argv_used: 0,
            network_protocols_used: 0,
            external_urls_used: 0,
            device_inputs_used: 0,
            platform_actions: 0,
            production_database_reads: 0,
            production_ledger_reads: 0,
          }),
          host_acceptance_required: Object.freeze([
            "H264_REAL_ACCEPTANCE_BY_COORDINATOR_WITH_FFPROBE_AND_DECODE_EVIDENCE",
            "CONFIRM_PINNED_RUNTIME_BINARY_SOURCE_AND_SHA256",
            "CONFIRM_VIDEOTOOLBOX_SESSION_CODE_SYMBOL_IF_HARDWARE_ENCODER_USED",
          ]),
        });
      } catch (error) {
        primaryError = error;
      }

      if(primaryError?.code?.includes("KILL_FAILED")){unresolvedResources.add({inputHandle,outputHandle,directories,ffmpegBinding,ffprobeBinding});throw primaryError;}
      const cleanupErrors = [];
      const attempt = async (operation) => {
        try {
          await operation();
        } catch (error) {
          cleanupErrors.push(error);
        }
      };
      for(const directory of directories.reverse()) await attempt(()=>directory.handle?.close());
      if (outputHandle !== undefined) await attempt(() => outputHandle.close());
      if (inputHandle !== undefined) await attempt(() => inputHandle.close());
      if (ffprobeBinding !== undefined) await attempt(() => ffprobeBinding.close());
      if (ffmpegBinding !== undefined) await attempt(() => ffmpegBinding.close());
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
      assertNotCancelled(signal);
      return receipt;
    },
  });
}
