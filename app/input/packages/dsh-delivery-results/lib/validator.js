import {PLATFORMS} from '../../dsh-platform-publish/lib/platform-registry.js';
import { access, lstat, realpath, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHostRuns } from "../../../guard/lib/host-runs.js";
import { validContentBinding, normalizeDeliveryProjectionText, STATUS_CONTINUATION_DETAIL_SUFFIX } from "./projection.js";
import { validVideoIdentity } from "./video-identity.js";
import {
  DeliveryResultError,
  createDeliveryPathPolicy, createDeliveryFileAccess,
  canonicalDeliveryPath,
  deliveryLocator,
  MAX_FILES,
  sha256File
} from "./files.js";

export const TOOL_PAYLOAD_SCHEMA = "baishang-delivery-tool-payload.v1";
export const DEFAULT_VALIDATOR_TIMEOUT_MS = 30_000;
export const DEFAULT_VALIDATOR_MAX_OUTPUT_BYTES = 512 * 1024;

const HEX64 = /^[0-9a-f]{64}$/;
const TOP_KEYS = new Set([
  "schema_version",
  "source_input_path",
  "source_input_sha256",
  "headline",
  "summary",
  "status",
  "platforms",
  "files"
]);
const OPTIONAL_TOP_KEYS = new Set(["video_identity", "content", "task_id"]);
const PLATFORM_KEYS = new Set(["name", "status", "account", "observed_at", "detail"]);
const OPTIONAL_PLATFORM_KEYS = new Set(["account_id", "account_nickname", "published_at", "submitted_video_sha256", "cover"]);
const FILE_KEYS = new Set(["label", "path", "kind", "sha256"]);
const FILE_KINDS = new Set(["video", "master", "audio", "transcript", "subtitle", "receipt", "image", "document", "data", "other"]);
const PLATFORM_LABELS = {douyin:"抖音",wechat_channels:"视频号",kuaishou:"快手",xiaohongshu:"小红书"};
const PLATFORM_NAMES = new Set([...PLATFORMS.map(id=>PLATFORM_LABELS[id]??id), "小红书"]);
const PLATFORM_DETAILS = new Map([
  ["未要求发布", "本报告不包含发布动作。"],
  ["未提交", "未发现已提交或已公开证据。"],
  ["等待人工审批", "尚待人工审批。"],
  ["已提交，非最终公开状态", "仅确认提交，不等于公开发布。"],
  ["审核中，非最终公开状态", "仍在审核，未形成最终公开证据。"],
  ["已发布并完成最终公开核验", "最终公开状态已经固定证据验证器核验。"],
  ["平台已拒绝", "平台拒绝，未形成公开发布。"],
  ["最终状态核验受阻", "最终公开状态无法完成核验。"],
  ["状态未知", "没有足够证据判断最终公开状态。"]
]);
const PUBLISHED_TEXT = "已发布并完成最终公开核验";
const HEADLINES = new Map([
  ["PRODUCED_LOCAL", "视频已产出。"],
  ["SOURCE_MECHANICAL_QC_PASSED", "源视频机械检查已通过，内容质检尚未完成。"],
  ["COMPLETED_LOCAL", "已完成本地内容交付，尚未发布。"],
  ["WAITING_HUMAN_APPROVAL", "内容包已准备完成，等待人工审批。"],
  ["NEEDS_REVISION", "本版需要返修，已停止进入发布。"],
  ["BLOCKED", "当前任务已停在阻断状态。"],
  ["MIXED", "任务已处理，三平台状态不一致。"],
  ["PUBLISHED_VERIFIED", "已完成生成与三平台发布核验。"]
]);
const SUMMARIES = new Map([
  ["PRODUCED_LOCAL", "本地视频文件已验证可交付；质检、字幕、封面和发布状态分别列出。"],
  ["SOURCE_MECHANICAL_QC_PASSED", "仅记录源视频机械检查通过；不代表无字幕母版、口播一致性、包装、内容质检或发布核验通过。"],
  ["COMPLETED_LOCAL", "本地交付文件和质检状态已通过报告校验；未形成三平台最终公开发布结论。"],
  ["WAITING_HUMAN_APPROVAL", "本地内容包已验证，发布仍等待人工审批。"],
  ["NEEDS_REVISION", "质检或任务状态要求返修，未进入最终发布结论。"],
  ["BLOCKED", "任务处于阻断状态；不得据此认定任何平台已最终公开。"],
  ["MIXED", "各平台结构化状态不一致，按平台逐项展示；不得外推为三平台已发布。"],
  ["PUBLISHED_VERIFIED", "抖音、视频号和快手均已通过固定证据验证器的最终公开核验。"]
]);
const SELECTED_PLATFORM_TEXT = new Map([
  ["MIXED", ["任务已处理，所选平台状态不一致。", "所选平台结构化状态不一致，按平台逐项展示；不得外推到未请求平台。"]],
  ["PUBLISHED_VERIFIED", ["已完成所选平台发布核验。", "所有且仅有本次请求的平台已通过固定证据验证器的最终公开核验。"]]
]);

function fail(code, message, status = 422) {
  throw new DeliveryResultError(code, message, status);
}

function exactObject(value, expected, where, optional = new Set()) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("VALIDATOR_SCHEMA_MISMATCH", `${where} 必须是对象`);
  }
  const actual = Object.keys(value);
  const missing = [...expected].filter((key) => !Object.hasOwn(value, key));
  const unknown = actual.filter((key) => !expected.has(key) && !optional.has(key));
  if (missing.length || unknown.length) {
    fail(
      "VALIDATOR_SCHEMA_MISMATCH",
      `${where} 字段不匹配：missing=${JSON.stringify(missing)} unknown=${JSON.stringify(unknown)}`
    );
  }
  return value;
}

function string(value, where, { max = 4096, empty = false } = {}) {
  if (typeof value !== "string" || value.length > max || (!empty && !value.trim())) {
    fail("VALIDATOR_SCHEMA_MISMATCH", `${where} 必须是${empty ? "" : "非空"}字符串且不超过 ${max} 字符`);
  }
  return value;
}

function validIsoTimestamp(value) {
  if (typeof value !== "string" || value.length > 64) return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/u.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day, hour, minute, second] = parts.map((part) => part === undefined ? 0 : Number(part));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && hour <= 23 && minute <= 59 && second <= 59;
}

function observedAt(value, where) {
  const text = string(value, where, { max: 64 });
  if (text === "未核验") return text;
  if (!validIsoTimestamp(text)) {
    fail("VALIDATOR_SCHEMA_MISMATCH", `${where} 必须是带时区的 ISO 8601 时间或“未核验”`);
  }
  return text;
}

function skipWhitespace(text, state) {
  while (/\s/u.test(text[state.index] ?? "")) state.index += 1;
}

function parseJsonStringToken(text, state) {
  const start = state.index;
  if (text[state.index] !== '"') throw new SyntaxError("expected string");
  state.index += 1;
  while (state.index < text.length) {
    const character = text[state.index];
    if (character === '"') {
      state.index += 1;
      return JSON.parse(text.slice(start, state.index));
    }
    if (character === "\\") {
      state.index += 2;
      continue;
    }
    if (character.charCodeAt(0) < 0x20) throw new SyntaxError("control character in string");
    state.index += 1;
  }
  throw new SyntaxError("unterminated string");
}

function scanJsonValue(text, state) {
  skipWhitespace(text, state);
  const character = text[state.index];
  if (character === "{") {
    state.index += 1;
    skipWhitespace(text, state);
    const keys = new Set();
    if (text[state.index] === "}") {
      state.index += 1;
      return;
    }
    for (;;) {
      const key = parseJsonStringToken(text, state);
      if (keys.has(key)) throw new SyntaxError(`duplicate object key ${JSON.stringify(key)}`);
      keys.add(key);
      skipWhitespace(text, state);
      if (text[state.index] !== ":") throw new SyntaxError("expected colon");
      state.index += 1;
      scanJsonValue(text, state);
      skipWhitespace(text, state);
      if (text[state.index] === "}") {
        state.index += 1;
        return;
      }
      if (text[state.index] !== ",") throw new SyntaxError("expected comma");
      state.index += 1;
      skipWhitespace(text, state);
    }
  }
  if (character === "[") {
    state.index += 1;
    skipWhitespace(text, state);
    if (text[state.index] === "]") {
      state.index += 1;
      return;
    }
    for (;;) {
      scanJsonValue(text, state);
      skipWhitespace(text, state);
      if (text[state.index] === "]") {
        state.index += 1;
        return;
      }
      if (text[state.index] !== ",") throw new SyntaxError("expected comma");
      state.index += 1;
    }
  }
  if (character === '"') {
    parseJsonStringToken(text, state);
    return;
  }
  const remainder = text.slice(state.index);
  const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u.exec(remainder)?.[0];
  if (!token) throw new SyntaxError("invalid JSON value");
  state.index += token.length;
}

export function parseStrictJson(text) {
  if (typeof text !== "string") fail("VALIDATOR_INVALID_JSON", "校验器输出不是文本", 502);
  try {
    const state = { index: 0 };
    scanJsonValue(text, state);
    skipWhitespace(text, state);
    if (state.index !== text.length) throw new SyntaxError("trailing content");
    return JSON.parse(text);
  } catch (error) {
    fail("VALIDATOR_INVALID_JSON", `校验器未返回唯一、严格的 JSON 对象：${error.message}`, 502);
  }
}

export function validateToolPayload(value, { sourcePath, sourceSha256, sourceInput }) {
  const payload = exactObject(value, TOP_KEYS, "校验器输出", OPTIONAL_TOP_KEYS);
  if (Object.hasOwn(payload, 'task_id') && (typeof payload.task_id !== 'string' || !payload.task_id.trim() || payload.task_id.length > 512 || (sourceInput && payload.task_id !== sourceInput.task_id))) {
    fail('VALIDATOR_SCHEMA_MISMATCH', 'task_id 与原报告不一致');
  }
  if (payload.schema_version !== TOOL_PAYLOAD_SCHEMA) {
    fail("VALIDATOR_SCHEMA_MISMATCH", `schema_version 必须是 ${TOOL_PAYLOAD_SCHEMA}`);
  }
  if (Object.hasOwn(payload, "video_identity") && payload.video_identity !== null && !validVideoIdentity(payload.video_identity)) {
    fail("VALIDATOR_SCHEMA_MISMATCH", "video_identity 必须是编号一致的旧四字段对象、新六字段成片对象或 null");
  }
  if (string(payload.source_input_path, "source_input_path") !== sourcePath) {
    fail("SOURCE_PATH_MISMATCH", "校验器声明的源输入路径与实际输入不一致", 409);
  }
  if (!HEX64.test(string(payload.source_input_sha256, "source_input_sha256", { max: 64 }))) {
    fail("VALIDATOR_SCHEMA_MISMATCH", "source_input_sha256 必须是 64 位小写十六进制");
  }
  if (payload.source_input_sha256 !== sourceSha256) {
    fail("SOURCE_HASH_MISMATCH", "校验器声明的源输入哈希与实际输入不一致", 409);
  }

  const status = string(payload.status, "status", { max: 64 });
  const selectedText = SELECTED_PLATFORM_TEXT.get(status);
  const selectedScope = selectedText?.[0] === payload.headline;
  const expectedHeadline = payload.content && status === "COMPLETED_LOCAL" ? "已完成本地内容交付。" : selectedScope ? selectedText[0] : HEADLINES.get(status);
  if (!expectedHeadline) fail("VALIDATOR_SCHEMA_MISMATCH", `不支持的交付状态：${status}`);
  if (string(payload.headline, "headline", { max: 300 }) !== expectedHeadline) {
    fail("TRUSTED_STATUS_MISMATCH", "交付标题与校验器状态不一致", 409);
  }
  const fixedSummary = selectedScope ? selectedText[1] : SUMMARIES.get(status);
  const taskSummary = status === "BLOCKED" && typeof sourceInput?.summary === "string"
    ? fixedSummary + "\n任务说明：" + sourceInput.summary.trim() : null;
  if (![fixedSummary, taskSummary].includes(string(payload.summary, "summary", { max: 1300 }))) {
    fail("TRUSTED_STATUS_MISMATCH", "交付摘要不是总体状态的固定派生文本", 409);
  }

  if (!Array.isArray(payload.platforms) || payload.platforms.length > 128) {
    fail("VALIDATOR_SCHEMA_MISMATCH", "platforms 必须是最多 128 项的数组");
  }
  const seenPlatforms = new Set();
  for (const [index, raw] of payload.platforms.entries()) {
    const platform = exactObject(raw, PLATFORM_KEYS, `platforms[${index}]`, OPTIONAL_PLATFORM_KEYS);
    const name = string(platform.name, `platforms[${index}].name`, { max: 32 });
    if (!PLATFORM_NAMES.has(name) || seenPlatforms.has(name)) {
      fail("VALIDATOR_SCHEMA_MISMATCH", `platforms[${index}].name 不受支持或重复`);
    }
    seenPlatforms.add(name);
    const platformStatus = string(platform.status, `platforms[${index}].status`, { max: 64 });
    if (name === "小红书" && !["未要求发布", "未提交", "等待人工审批"].includes(platformStatus)) {
      fail(platformStatus === PUBLISHED_TEXT ? "PLATFORM_PUBLIC_VERIFICATION_UNSUPPORTED" : "PLATFORM_LOCAL_DELIVERY_ONLY", "小红书尚无对应发布证据验证器，不能声明提交或最终公开状态");
    }
    const baseDetail = PLATFORM_DETAILS.get(platformStatus);
    const sourcePlatform = sourceInput?.platforms?.find(item => (PLATFORM_LABELS[item?.platform] ?? item?.platform) === name);
    const continuation = sourcePlatform?.submission?.direct_receipt !== undefined &&
      ["SUBMITTED", "UNDER_REVIEW", "UNKNOWN", "VERIFICATION_BLOCKED"].includes(sourcePlatform?.status);
    const expectedDetail = continuation ? baseDetail + STATUS_CONTINUATION_DETAIL_SUFFIX : baseDetail;
    if (!baseDetail) {
      fail("VALIDATOR_SCHEMA_MISMATCH", `platforms[${index}].status 不受支持`);
    }
    if (string(platform.detail, `platforms[${index}].detail`, { max: 1200 }) !== expectedDetail) {
      fail("TRUSTED_STATUS_MISMATCH", `platforms[${index}] 的详情不是平台状态的固定派生文本`, 409);
    }
    if (continuation && (!HEX64.test(platform.submitted_video_sha256 ?? "") ||
        platform.account_id != null || platform.account_nickname != null)) {
      fail("TRUSTED_STATUS_MISMATCH", "状态续查必须保留原提交视频，且不得声明本次观测账号已核验", 409);
    }
    const account = string(platform.account, `platforms[${index}].account`, { max: 300 });
    const observation = observedAt(platform.observed_at, `platforms[${index}].observed_at`);
    for (const key of ["account_id", "account_nickname"]) {
      if (Object.hasOwn(platform, key) && platform[key] !== null) string(platform[key], `platforms[${index}].${key}`, { max: 300 });
    }
    if (Object.hasOwn(platform, "published_at") && platform.published_at !== null && !validIsoTimestamp(platform.published_at)) {
      fail("VALIDATOR_SCHEMA_MISMATCH", `platforms[${index}].published_at 必须是带时区的 ISO 8601 发布时间或 null`);
    }
    if (platformStatus === PUBLISHED_TEXT) {
      if (account === "UNKNOWN" || observation === "未核验") {
        fail("TRUSTED_STATUS_MISMATCH", `platforms[${index}] 的最终发布状态缺少已验证账号或观察时间`, 409);
      }
    }
  }
  if (seenPlatforms.has("小红书") && (["MIXED", "PUBLISHED_VERIFIED"].includes(status) ||
      payload.platforms.some((item) => !["未要求发布", "未提交", "等待人工审批"].includes(item.status)))) {
    fail("PLATFORM_LOCAL_DELIVERY_ONLY", "含小红书的平台集合仅用于本地、未发布交付");
  }
  const requested = payload.platforms.filter((item) => item.status !== "未要求发布");
  const allRequestedPublished = requested.length > 0 && requested.every((item) => item.status === PUBLISHED_TEXT);
  if (status !== "PRODUCED_LOCAL" && (status === "PUBLISHED_VERIFIED") !== allRequestedPublished) {
    fail("TRUSTED_STATUS_MISMATCH", "所选平台发布状态与总体状态不一致", 409);
  }

  if (status === "SOURCE_MECHANICAL_QC_PASSED" && payload.platforms.some((item) => !["未要求发布", "未提交"].includes(item.status))) {
    fail("TRUSTED_STATUS_MISMATCH", "源视频机械检查不能携带平台提交进度", 409);
  }
  if (sourceInput && Object.hasOwn(sourceInput, "overall_status") && status !== sourceInput.overall_status) {
    fail("TRUSTED_STATUS_MISMATCH", "交付状态与源输入不一致", 409);
  }
  if (status === "SOURCE_MECHANICAL_QC_PASSED" && sourceInput?.qc && !["NOT_RUN", "NOT_APPLICABLE"].includes(sourceInput.qc.status)) {
    fail("TRUSTED_STATUS_MISMATCH", "源视频机械检查不代表内容质检通过", 409);
  }
  if (Array.isArray(sourceInput?.platforms)) {
    const labels = { douyin: "抖音", wechat_channels: "视频号", kuaishou: "快手", xiaohongshu: "小红书" };
    const expected = sourceInput.platforms.map((item) => labels[item?.platform] ?? (PLATFORMS.includes(item?.platform) ? item.platform : null));
    if (expected.some((name) => !name) || new Set(expected).size !== expected.length ||
        expected.length !== seenPlatforms.size || expected.some((name) => !seenPlatforms.has(name))) {
      fail("TRUSTED_STATUS_MISMATCH", "交付平台集合与源输入不一致", 409);
    }
  }

  if (!Array.isArray(payload.files) || payload.files.length < 1 || payload.files.length > MAX_FILES) {
    fail("VALIDATOR_SCHEMA_MISMATCH", `files 必须是 1 至 ${MAX_FILES} 项的数组`);
  }
  const seenPaths = new Set();
  for (const [index, raw] of payload.files.entries()) {
    const file = exactObject(raw, FILE_KEYS, `files[${index}]`);
    string(file.label, `files[${index}].label`, { max: 120 });
    const path = string(file.path, `files[${index}].path`);
    if (seenPaths.has(path)) fail("DUPLICATE_FILE", `交付文件路径重复：${path}`);
    seenPaths.add(path);
    if (!FILE_KINDS.has(string(file.kind, `files[${index}].kind`, { max: 32 }))) {
      fail("VALIDATOR_SCHEMA_MISMATCH", `files[${index}].kind 不受支持`);
    }
    if (!HEX64.test(string(file.sha256, `files[${index}].sha256`, { max: 64 }))) {
      fail("VALIDATOR_SCHEMA_MISMATCH", `files[${index}].sha256 必须是 64 位小写十六进制`);
    }
  }
  if (payload.status === "PRODUCED_LOCAL" && !payload.files.some(f=>f.kind==="video")) fail("VALIDATOR_SCHEMA_MISMATCH", "生产完成需实际视频文件");
  if (!validContentBinding(payload)) fail("CONTENT_BINDING_MISMATCH", "交付内容版本与已验证文件不一致", 409);
  if (payload.content && sourceInput && (payload.content.version !== sourceInput.version || payload.content.qc_status !== sourceInput.qc?.status)) {
    fail("CONTENT_BINDING_MISMATCH", "交付内容版本或QC状态与源报告不一致", 409);
  }
  if (payload.content && sourceInput?.final_video_sha256 !== undefined && payload.content.video_sha256 !== sourceInput.final_video_sha256) {
    fail("CONTENT_BINDING_MISMATCH", "交付成片与报告明确指定的最终视频不一致", 409);
  }
  return normalizeDeliveryProjectionText(payload);
}

async function fixedExecutable(path, where, { rejectSymlink = false, executable = false } = {}) {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) {
    fail("VALIDATOR_CONFIG_INVALID", `${where} 必须是绝对路径`, 500);
  }
  let stat;
  try {
    stat = await lstat(path);
  } catch {
    fail("VALIDATOR_CONFIG_INVALID", `${where} 不存在`, 500);
  }
  if (rejectSymlink && stat.isSymbolicLink()) {
    fail("VALIDATOR_CONFIG_INVALID", `${where} 必须是普通且非符号链接的文件`, 500);
  }
  const resolved = await realpath(path);
  const resolvedStat = await lstat(resolved);
  if (!resolvedStat.isFile() || resolvedStat.isSymbolicLink()) {
    fail("VALIDATOR_CONFIG_INVALID", `${where} 必须解析为普通文件`, 500);
  }
  try {
    await access(resolved, constants.R_OK | (executable ? constants.X_OK : 0));
  } catch {
    fail("VALIDATOR_CONFIG_INVALID", `${where} ${executable ? "不可读或不可执行" : "不可读"}`, 500);
  }
  return resolved;
}

export async function verifyValidatorConfig(config) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    fail("VALIDATOR_CONFIG_INVALID", "交付校验器配置缺失", 500);
  }
  if (!HEX64.test(config.validatorSha256 ?? "")) {
    fail("VALIDATOR_CONFIG_INVALID", "validatorSha256 必须是 64 位小写十六进制", 500);
  }
  const validatorReal = await fixedExecutable(config.validatorPath, "validatorPath", { rejectSymlink: true });
  const pythonReal = await fixedExecutable(config.pythonPath, "pythonPath", { executable: true });
  const actualValidatorSha256 = await sha256File(validatorReal);
  if (actualValidatorSha256 !== config.validatorSha256) {
    fail("VALIDATOR_HASH_MISMATCH", "交付校验器哈希与固定配置不一致", 500);
  }
  return { validatorReal, pythonReal };
}

// These rows come from the checked version authority, after the immutable report and files passed the pinned validator.
export function reportPublicationObservations(input, payload, facts) {
  const result=[];
  for (const item of input.platforms??[]) {
    if (!item.submission?.intent_id) continue;
    const platform=payload.platforms.find(row=>row.name===PLATFORM_LABELS[item.platform]);
    if (!platform) continue;
    const row=facts.find(f=>f.taskId===input.task_id && input.version==='V'+f.version && f.platform===item.platform &&
      f.account===item.account && f.intentId===item.submission.intent_id &&
      (platform.submitted_video_sha256 ? platform.submitted_video_sha256===f.videoSha256 : payload.files.some(file=>file.kind==='video'&&file.sha256===f.videoSha256)));
    if (!row) continue;
    const parts=['提交状态 '+row.submissionState,'当前公开验证 '+row.publicVerification];
    const last=row.lastPublicEvidence;
    if (last?.status==='PUBLISHED_VERIFIED' && last.intentId===row.intentId && last.at && last.evidenceId)
      parts.push('最近核实公开 '+last.at+' ('+last.evidenceId+')');
    for(const report of row.archivedReports??[]){
      const label=report.kind==='FOLLOWUP_STARTED'?'自动跟进开始':'历史查阅';
      const status=report.status==='PUBLISHED_VERIFIED'?'原回执报告公开，账号身份未独立核实':report.status==='NO_MATCH'?'完整列表为空，未匹配到作品':'该次未核实';
      parts.push(label+' '+report.at+' '+status+' ('+report.evidenceId+')');
    }
    if (row.lastObservedAt) parts.push('最近观察 '+row.lastObservedAt);
    if (row.verificationBlockedReason) parts.push('本次核验受阻 '+row.verificationBlockedReason);
    parts.push('原发布意图 '+row.rootIntentId,'平台发布意图 '+row.intentId);
    result.push({platform:row.platform,text:parts.join(' · ')});
  }
  return result;
}

function spawnValidator({ pythonReal, validatorReal, inputReal, cwdReal, timeoutMs, maxOutputBytes, publishReceiptRoot, pathPolicy, reportSource, signal }) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(
      pythonReal,
      ["-I", "-B", validatorReal, inputReal, "--workspace-root", cwdReal, "--tool-payload", "--registered-platforms", JSON.stringify(PLATFORMS),
        ...(publishReceiptRoot ? ["--publish-receipt-root", publishReceiptRoot] : [])],
      {
        cwd: cwdReal,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          BAISHANG_DELIVERY_PATH_POLICY: JSON.stringify({workspace:pathPolicy.workspace??null,internalDataRoot:pathPolicy.internalDataRoot,appDataRoot:pathPolicy.appDataRoot??null,readProtectedPaths:pathPolicy.readProtectedPaths}),
          ...(reportSource ? {BAISHANG_DELIVERY_QC_SOURCE:JSON.stringify(reportSource)} : {}),
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONNOUSERSITE: "1"
        }
      }
    );
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure = null;
    let settled = false;
    const cancel = () => {
      failure = new DeliveryResultError("REQUEST_CANCELLED", "已取消交付报告校验", 499);
      child.kill("SIGKILL");
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const timer = setTimeout(() => {
      failure ??= new DeliveryResultError("VALIDATOR_TIMEOUT", "交付校验器运行超时", 504);
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref?.();

    const collect = (target, chunk, stream) => {
      if (failure !== null) return;
      const bytes = Buffer.byteLength(chunk);
      if (stream === "stdout") stdoutBytes += bytes;
      else stderrBytes += bytes;
      if (stdoutBytes + stderrBytes > maxOutputBytes && failure === null) {
        failure = new DeliveryResultError("VALIDATOR_OUTPUT_TOO_LARGE", "交付校验器输出超过安全上限", 502);
        child.kill("SIGKILL");
        return;
      }
      target.push(Buffer.from(chunk));
    };
    child.stdout.on("data", (chunk) => collect(stdout, chunk, "stdout"));
    child.stderr.on("data", (chunk) => collect(stderr, chunk, "stderr"));
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      reject(failure ?? new DeliveryResultError("VALIDATOR_SPAWN_FAILED", `无法启动交付校验器：${error.code ?? "UNKNOWN"}`, 502));
    });
    child.once("close", (code, exitSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (failure) {
        reject(failure);
        return;
      }
      const stdoutText = Buffer.concat(stdout).toString("utf8");
      const stderrText = Buffer.concat(stderr).toString("utf8").trim();
      if (code !== 0) {
        const suffix = stderrText ? `：${stderrText.slice(0, 600)}` : exitSignal ? `：signal ${exitSignal}` : "";
        reject(new DeliveryResultError("VALIDATOR_REJECTED", `交付报告未通过固定校验器${suffix}`, 422));
        return;
      }
      resolve(stdoutText);
    });
  });
}

export function createValidatorRunner(config = {}, options = {}) {
  const pathPolicy = options.pathPolicy ?? createDeliveryPathPolicy(config);
  const {resolveDeliveryFile,resolveDeliveryFiles,revalidateDeliveryFile} = createDeliveryFileAccess(pathPolicy);
  if (
    typeof config.validatorPath !== "string" || !isAbsolute(config.validatorPath) ||
    typeof config.pythonPath !== "string" || !isAbsolute(config.pythonPath) ||
    !HEX64.test(config.validatorSha256 ?? "")
  ) {
    fail("VALIDATOR_CONFIG_INVALID", "必须固定配置绝对 validatorPath/pythonPath 与 64 位 validatorSha256", 500);
  }
  const pinnedConfig = Object.freeze({
    validatorPath: config.validatorPath,
    validatorSha256: config.validatorSha256,
    pythonPath: config.pythonPath,
    publishReceiptRoot: config.publishReceiptRoot,
    workspaceRoot: config.workspaceRoot
  });
  if (config.workspaceRoot !== undefined && (typeof config.workspaceRoot !== 'string' || !isAbsolute(config.workspaceRoot) || resolve(config.workspaceRoot) !== config.workspaceRoot || config.workspaceRoot.includes('\0')))
    fail('VALIDATOR_CONFIG_INVALID', 'workspaceRoot 必须是 Host 固定规范路径', 500);
  if (config.publishReceiptRoot !== undefined &&
      (typeof config.publishReceiptRoot !== "string" || !isAbsolute(config.publishReceiptRoot) || config.publishReceiptRoot.includes("\0")))
    fail("VALIDATOR_CONFIG_INVALID", "publishReceiptRoot 必须是 Host 配置的绝对路径", 500);
  const timeoutMs = Number.isSafeInteger(options.timeoutMs ?? config.timeoutMs)
    ? options.timeoutMs ?? config.timeoutMs
    : DEFAULT_VALIDATOR_TIMEOUT_MS;
  const maxOutputBytes = Number.isSafeInteger(options.maxOutputBytes ?? config.maxOutputBytes)
    ? options.maxOutputBytes ?? config.maxOutputBytes
    : DEFAULT_VALIDATOR_MAX_OUTPUT_BYTES;
  if (timeoutMs < 100 || timeoutMs > 120_000 || maxOutputBytes < 1024 || maxOutputBytes > 4 * 1024 * 1024) {
    fail("VALIDATOR_CONFIG_INVALID", "校验器 timeout/output 限制超出允许范围", 500);
  }

  return async function validateDeliveryInput(cwd, inputPath, { signal, authorizeReport } = {}) {
    signal?.throwIfAborted();
    if (typeof inputPath !== "string" || extname(inputPath).toLowerCase() !== ".json") {
      fail("INVALID_INPUT_PATH", "inputPath 必须是规范 JSON 绝对路径或会话 cwd 相对路径");
    }
    let input, managedRoot;
    try {input=await resolveDeliveryFile(cwd,inputPath,"data","交付报告输入");}
    catch(error) {
      if(error.code!=='FILE_MISSING'||!pinnedConfig.workspaceRoot||cwd===pinnedConfig.workspaceRoot)throw error;
      const root=pinnedConfig.workspaceRoot, outputRoot=join(root,'media-output');
      if(!/^media-output\/run-[A-Za-z0-9]+\//.test(inputPath)||await realpath(root)!==root)throw error;
      input=await resolveDeliveryFile(root,inputPath,"data","交付报告输入");
      createHostRuns(outputRoot).assertOwned(join(outputRoot,inputPath.split('/')[1]),{finished:true});
      const stat=await lstat(input.realPath);
      if(stat.nlink!==1||input.size>2*1024*1024)fail('ARK_DELIVERY_BINDING_REQUIRED','Ark 交付报告须为已完成 Host run 的单一文件',403);
      managedRoot={workspaceRoot:root,outputRoot};
    }
    // An explicit absolute locator never falls back to another directory. The
    // fixed managed workspace retains its existing Ark task/run authority.
    if (isAbsolute(inputPath) && pinnedConfig.workspaceRoot && cwd !== pinnedConfig.workspaceRoot) {
      const root=pinnedConfig.workspaceRoot, rel=relative(root,input.realPath);
      if (/^media-output\/run-[A-Za-z0-9]+\//.test(rel)) {
        const outputRoot=join(root,'media-output');
        createHostRuns(outputRoot).assertOwned(join(outputRoot,rel.split('/')[1]),{finished:true});
        const stat=await lstat(input.realPath);
        if(stat.nlink!==1||input.size>2*1024*1024)fail('ARK_DELIVERY_BINDING_REQUIRED','Ark 交付报告须为已完成 Host run 的单一文件',403);
        managedRoot={workspaceRoot:root,outputRoot};
      }
    }
    const sourceSha256 = await sha256File(input.realPath,pathPolicy);
    const sourceBytes = await readFile(input.realPath);
    if (createHash("sha256").update(sourceBytes).digest("hex") !== sourceSha256)
      fail("SOURCE_CHANGED", "交付报告输入在读取期间发生变化", 409);
    const sourceInput = parseStrictJson(sourceBytes.toString("utf8"));
    const hasSubmission = Array.isArray(sourceInput?.platforms) && sourceInput.platforms.some(item => item?.submission !== undefined);
    if (hasSubmission && typeof authorizeReport !== 'function')
      fail('PUBLICATION_WORK_BINDING_REQUIRED', '原提交报告需要同作品版本的 Host 关联', 403);
    const reportInput = isAbsolute(inputPath) && Array.isArray(sourceInput?.artifacts)
      ? {...sourceInput,artifacts:sourceInput.artifacts.map(file=>({...file,path:resolve(dirname(input.realPath),canonicalDeliveryPath(file.path))}))}
      : sourceInput;
    const reportAuthority = await authorizeReport?.(reportInput,managedRoot?{...managedRoot,inputPath:deliveryLocator(managedRoot.workspaceRoot,input.realPath),inputSha256:sourceSha256}:undefined);
    if(managedRoot&&typeof reportAuthority?.assertCurrent!=='function')fail('ARK_DELIVERY_BINDING_REQUIRED','Ark 交付缺少原任务关联',403);
    if (hasSubmission && typeof reportAuthority?.assertCurrent !== 'function')
      fail('PUBLICATION_WORK_BINDING_REQUIRED', '原提交报告需要有效的 Host 授权复核', 403);
    await reportAuthority?.assertCurrent();
    const { validatorReal, pythonReal } = await verifyValidatorConfig(pinnedConfig);
    const stdout = await spawnValidator({
      pythonReal,
      validatorReal,
      inputReal: input.relativePath,
      cwdReal: input.cwdReal,
      timeoutMs,
      maxOutputBytes,
      publishReceiptRoot: pinnedConfig.publishReceiptRoot,
      pathPolicy,
      reportSource:reportAuthority?.reportSource,
      signal
    });
    signal?.throwIfAborted();
    const [sourceShaAfter, validatorShaAfter] = await Promise.all([
      revalidateDeliveryFile({...input,sha256:sourceSha256}).then(file=>file.sha256),
      sha256File(validatorReal)
    ]);
    if (sourceShaAfter !== sourceSha256) fail("SOURCE_CHANGED", "交付报告输入在校验期间发生变化", 409);
    if (validatorShaAfter !== pinnedConfig.validatorSha256) fail("VALIDATOR_HASH_MISMATCH", "交付校验器在执行期间发生变化", 500);

    const payload = validateToolPayload(parseStrictJson(stdout), {
      sourcePath: input.relativePath,
      sourceSha256,
      sourceInput
    });
    if (reportAuthority?.publicationFactsForReport) {
      const observations=reportPublicationObservations(sourceInput,payload,await reportAuthority.publicationFactsForReport());
      if (observations.length) payload.publication_observations=observations;
    }
    if(reportAuthority?.filterDeliveryFiles)payload.files=reportAuthority.filterDeliveryFiles(payload.files);
    reportAuthority?.assertFiles?.(payload.files);
    const resolved = await resolveDeliveryFiles(input.cwdReal, payload.files);
    for (let index = 0; index < resolved.length; index += 1) {
      const actual = await sha256File(resolved[index].realPath,pathPolicy);
      if (actual !== payload.files[index].sha256) {
        fail("DELIVERY_FILE_HASH_MISMATCH", `交付文件哈希不一致：${resolved[index].relativePath}`, 409);
      }
      resolved[index].sha256 = actual;
    }
    signal?.throwIfAborted();
    await reportAuthority?.assertCurrent();
    await revalidateDeliveryFile({...input,sha256:sourceSha256});
    reportAuthority?.check?.();
    signal?.throwIfAborted();
    return { payload, files: resolved, reportAuthority };
  };
}

// Only new tool executions prepare a revision. Historical recovery stays read-only.
// No trusted capture-date authority is wired yet: never allocate or accept a number.
export function createDeliveryPreparationRunner(config, validateDeliveryInput) {
  const {resolveDeliveryFile,resolveDeliveryFiles,sha256File} = createDeliveryFileAccess(createDeliveryPathPolicy(config));
  if (config.preparation === undefined) return null;
  const settings = config.preparation;
  if (!settings || typeof settings !== "object" || Array.isArray(settings) ||
      Object.keys(settings).sort().join(",") !== "outputRoot,workspaceRoot" ||
      typeof settings.workspaceRoot !== "string" || !isAbsolute(settings.workspaceRoot) ||
      settings.workspaceRoot !== resolve(settings.workspaceRoot) ||
      settings.outputRoot !== join(settings.workspaceRoot, "media-output")) {
    fail("PREPARATION_CONFIG_INVALID", "准备入口须固定 workspaceRoot 及其 media-output", 500);
  }
  const fixedPreparation = { workspaceRoot: settings.workspaceRoot, outputRoot: settings.outputRoot };
  return async (cwd, inputPath, { signal, authorizeReport } = {}) => {
    signal?.throwIfAborted();
    const input = await resolveDeliveryFile(cwd, inputPath, "data", "交付报告输入");
    if (extname(inputPath).toLowerCase() !== ".json" || input.size > 2 * 1024 * 1024) {
      fail("INVALID_INPUT_PATH", "准备输入须为不超过 2 MiB 的 JSON");
    }
    const source = await readFile(input.realPath);
    const sourceSha256 = createHash("sha256").update(source).digest("hex");
    let sourceText;
    try { sourceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(source); }
    catch { fail("PREPARATION_INVALID_UTF8", "准备输入不是有效 UTF-8"); }
    const data = parseStrictJson(sourceText);
    if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_TOOL_INPUT", "交付报告须为对象");
    // Preserve the original report's path base before moving it to a new run.
    const artifactRoot = isAbsolute(inputPath) ? dirname(input.realPath) : input.cwdReal;
    if (Array.isArray(data.artifacts)) data.artifacts = data.artifacts.map(file =>
      ({ ...file, path: resolve(artifactRoot, canonicalDeliveryPath(file?.path)) }));
    signal?.throwIfAborted();
    const reportAuthority = await authorizeReport?.(data);
    const assertCurrent = async () => {
      signal?.throwIfAborted();
      await reportAuthority?.assertCurrent();
      reportAuthority?.check?.();
      signal?.throwIfAborted();
    };
    const preparation = reportAuthority?.preparation;
    if (preparation !== undefined && (!preparation || typeof preparation !== "object" || Array.isArray(preparation) ||
        Object.keys(preparation).sort().join(",") !== "outputRoot,userSelectedRoot,workspaceRoot" ||
        typeof preparation.workspaceRoot !== "string" || !isAbsolute(preparation.workspaceRoot) ||
        canonicalDeliveryPath(preparation.workspaceRoot) !== resolve(preparation.workspaceRoot) ||
        typeof preparation.outputRoot !== "string" || !isAbsolute(preparation.outputRoot) ||
        canonicalDeliveryPath(preparation.outputRoot) !== resolve(preparation.outputRoot) ||
        typeof preparation.userSelectedRoot !== "boolean" || typeof reportAuthority.assertCurrent !== "function")) {
      fail("PREPARATION_AUTHORITY_INVALID", "准备目录须来自当前作品版本的 Host 授权", 409);
    }
    const { workspaceRoot, outputRoot } = preparation ?? fixedPreparation;
    const userSelectedRoot = preparation?.userSelectedRoot ?? false;
    if (cwd !== workspaceRoot || await realpath(workspaceRoot) !== workspaceRoot) {
      fail("PREPARATION_WORKSPACE_MISMATCH", "当前会话与 Host 授权工作区不一致", 409);
    }
    await assertCurrent();
    const runs = createHostRuns(outputRoot, { userSelectedRoot });
    const assertFinishedFile = async (file,sha256) => {
      if(sha256&&reportAuthority?.assertArtifact?.({path:file.realPath,sha256})){await assertCurrent();return;}
      const parts = relative(outputRoot, file.realPath).split(sep);
      if (parts.length < 2 || !/^run-[A-Za-z0-9]+$/.test(parts[0])) {
        fail("PREPARATION_RUN_REQUIRED", "交付输入与工件必须来自已完成的 Host run", 409);
      }
      runs.assertOwned(join(outputRoot, parts[0]), { finished: true });
      const info = await lstat(file.realPath);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
        fail("PREPARATION_FILE_ALIAS", "交付文件不可具有符号链接或硬链接别名", 409);
      }
    };
    await assertFinishedFile(input);
    for (const item of reportAuthority?.reportArtifacts ?? []) {
      const artifact = { ...item, path: resolve(input.cwdReal, canonicalDeliveryPath(item?.path)) };
      const existing = Array.isArray(data.artifacts) && data.artifacts.filter(item =>
        item.path === artifact.path);
      if (!existing || existing.length > 1 || existing.length === 1 &&
          (existing[0].kind !== artifact.kind || existing[0].sha256 !== artifact.sha256)) {
        fail("RENDER_REPORT_ARTIFACT_CONFLICT", "报告中的渲染结果凭据与已授权作品不一致", 409);
      }
      if (!existing.length) data.artifacts.push(artifact);
    }
    const artifacts = await resolveDeliveryFiles(cwd, data.artifacts);
    for (const [index, file] of artifacts.entries()) {
      await assertFinishedFile(file,data.artifacts[index].sha256);
      if (await sha256File(file.realPath) !== data.artifacts[index].sha256) {
        fail("DELIVERY_FILE_HASH_MISMATCH", "交付工件 SHA 不一致", 409);
      }
    }
    const omittedIdentity = Object.hasOwn(data, "video_source") || Object.hasOwn(data, "video_output");
    delete data.video_source;
    delete data.video_output;
    const preparedBytes = JSON.stringify(data, null, 2) + "\n";
    if (!isDeepStrictEqual(data, parseStrictJson(preparedBytes))) {
      fail("PREPARATION_LOSSY_JSON", "准备输入包含无法无损保留的 JSON 数值");
    }
    await assertCurrent();
    const run = runs.allocate();
    try {
      const preparedPath = join(run, "delivery-report-prepared.json");
      await writeFile(preparedPath, preparedBytes, { flag: "wx", mode: 0o600 });
      await assertCurrent();
      runs.assertOwned(run);
      const hasVideo = artifacts.some(file => file.kind === "video");
      const receipt = {
        schema_version: "baishang-delivery-preparation.v1",
        status: "NUMBERING_NOT_APPLICABLE",
        original_input: { path: input.relativePath, sha256: sourceSha256 },
        prepared_input: { path: deliveryLocator(cwd, preparedPath), sha256: createHash("sha256").update(preparedBytes).digest("hex") },
        video_identity: null,
        numbering: { status: hasVideo ? "BLOCKED" : "NOT_APPLICABLE", reason: hasVideo ? "TRUSTED_SOURCE_DATE_UNAVAILABLE" : "NO_VIDEO_ARTIFACT" },
        untrusted_identity_omitted: omittedIdentity,
        qc_status_preserved: true, publication_effect: "NONE",
        prepared_at: new Date().toISOString()
      };
      await writeFile(join(run, "delivery-preparation-receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await assertCurrent();
      runs.finish(run); // Stop all preparation writes before the read-only validator.
      const result = await validateDeliveryInput(cwd, receipt.prepared_input.path, { signal, authorizeReport });
      await assertCurrent();
      if (result.payload.source_input_path !== receipt.prepared_input.path ||
          result.payload.source_input_sha256 !== receipt.prepared_input.sha256) {
        fail("PREPARED_INPUT_CHANGED", "校验结果不再对应仅移除未验证编号的准备报告", 409);
      }
      await assertFinishedFile(input);
      for (const file of result.files) await assertFinishedFile(file,file.sha256);
      if (await sha256File(input.realPath) !== sourceSha256) fail("SOURCE_CHANGED", "原报告在准备期间发生变化", 409);
      await assertCurrent();
      return result;
    } finally {
      // All child work and writes are awaited; a finished marker is never a QC PASS.
      runs.finish(run);
    }
  };
}
