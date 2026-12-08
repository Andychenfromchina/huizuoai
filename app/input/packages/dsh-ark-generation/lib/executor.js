import { execFile } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { constants, closeSync, createReadStream, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, unlinkSync } from "node:fs";
import { chmod, link, lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { validateProviderBinding } from "./provider-config.js";
import { createDurableGenerationStore, createDurableCollector, effectiveConcurrency, redactProviderDiagnostic } from './durable-generation.mjs';
import { watchdogVerdict, SINGLE_SUBMISSION_RETRY } from './seedance-queue.mjs';
import { checkOriginalCreate, originalCheckInput, requestSeed } from './original-check.mjs';
import { buildArkPayloadV6, validateJobV6,
  validatePromptV6, adaptUnsubmittedJobV7, preparationInputV7 } from './seedance-contract-v6.js';
import {originalVideoReference} from './original-video-reference.mjs';
import {readBundledCatalog} from './seedance-catalog.js';
import { projectCostJob } from '../../dsh-delivery-results/lib/cost-job.js';
import { withMediaHeartbeat, downloadMedia as downloadDurableMedia, verifyDownload,
  commitDownloads as commitDurableDownloads, mediaResultUrl } from './download-media.js';

export const ARK_ORIGIN = "https://ark.cn-beijing.volces.com";
export const ARK_CREATE_URL = `${ARK_ORIGIN}/api/v3/contents/generations/tasks`;
export const REFERENCE_RATE_VERIFIED_AT = "2026-09-15T13:20:35.079081+00:00";
export const DEFAULT_MAX_AMOUNT_CNY = null; // Cancelled pilot limit; null is unbounded, never zero cost.
export const ARK_PRICE_URL = "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/1544106?lang=zh";
export const ARK_PRODUCT_PRICE_URL = "https://www.volcengine.com/product/ark";
export const ARK_MEDIA_HOSTS = Object.freeze([
  "ark-content-generation-v2-cn-beijing.tos-cn-beijing.volces.com",
  "ark-content-generation-cn-beijing.tos-cn-beijing.volces.com",
  "ark-acg-cn-beijing.tos-cn-beijing.volces.com"
]);
export const ARK_MEDIA_HOST = ARK_MEDIA_HOSTS[2];

// 受治理规格必须同时绑定 model + duration，绝不能只按时长选价格。
// token 估算按官方公式 (输入视频秒数 + 输出秒数) × 宽 × 高 × fps ÷ 1024 派生。
// max_amount_cny is retained as null for schema compatibility; cancelled pilot caps never gate this path.
export const SEEDANCE_25_MODEL = "doubao-seedance-2-5-260628";
export const SEEDANCE_20_MODEL = "doubao-seedance-2-0-260128";
export const SEEDANCE_FLASH_MODEL = "doubao-seedance-2-5-flash-261115";
export const ARK_JOB_SCHEMA_VERSION = "ark-human-video-job.v2";
export const ARK_DUAL_JOB_SCHEMA_VERSION = "ark-human-video-job.v3";
export const ARK_PROVIDER_JOB_SCHEMA_VERSION = "ark-human-video-job.v4";
export const ARK_PROVIDER_DUAL_JOB_SCHEMA_VERSION = "ark-human-video-job.v5";
export const isDualJob = job => job?.schema_version === ARK_DUAL_JOB_SCHEMA_VERSION || job?.schema_version === ARK_PROVIDER_DUAL_JOB_SCHEMA_VERSION;
const isProviderBoundJob = job => job?.schema_version === ARK_PROVIDER_JOB_SCHEMA_VERSION || job?.schema_version === ARK_PROVIDER_DUAL_JOB_SCHEMA_VERSION;

export function validateArkProviderBinding(binding, model, options) {
  try {
    validateProviderBinding(binding, model, options);
    return Object.freeze({ ...binding });
  } catch {
    throw new ArkBridgeError("PROVIDER_BINDING_INVALID", "Ark 配置身份无效或与任务模型不匹配", 409);
  }
}

export function legacyProviderBinding(model) {
  return validateArkProviderBinding({ schemaVersion: 1, configId: "legacy-ark", revision: "legacy",
    kind: "volcengine-ark", baseUrl: `${ARK_ORIGIN}/api/v3`, model, endpointId: null, credentialRef: "ARK_API_KEY" }, model);
}

function publicProviderBinding(binding) {
  const { credentialRef, ...publicBinding } = binding;
  return publicBinding;
}
export const VIDEO_GENERATION_POLICY_PATH = "config/contracts/video-generation-policy.v1.json";
export const VIDEO_GENERATION_POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349";
export const VIDEO_GENERATION_POLICY_SCHEMA_VERSION = "baishang-video-production-policy.v1";
export const VIDEO_GENERATION_POLICY_ID = "baishang-text-free-master";
export const VIDEO_GENERATION_POLICY_VERSION = "1.0.0";
export const LOCKED_DIALOGUE_PATH = "locked-dialogue.v1.json";
export const LOCKED_DIALOGUE_SCHEMA_VERSION = "locked-dialogue.v1";
export const SOURCE_MECHANICAL_QC_PASSED = "SOURCE_MECHANICAL_QC_PASSED";
export const SOURCE_MECHANICAL_QC_FAILED = "SOURCE_MECHANICAL_QC_FAILED";
export const REQUIRED_TEXT_FREE_PROMPT_MARKERS = Object.freeze([
  "无模型字幕",
  "无标题卡",
  "画面中不得出现任何可读文字",
  "字幕与封面由后期本地制作"
]);
export const TEXT_FREE_PROMPT_TAIL = `【机器策略固定约束，不得改写】
${REQUIRED_TEXT_FREE_PROMPT_MARKERS.map((marker) => `${marker}。`).join("\n")}`;
export const FORBIDDEN_POSITIVE_SUBTITLE_PHRASES = Object.freeze([
  "字幕必须由模型生成",
  "字幕由模型生成",
  "模型生成中文字幕",
  "画面内生成字幕",
  "视频内直接生成字幕",
  "do not use a no-subtitle master",
  "subtitles must be generated by the model",
  "generate subtitles in-model"
]);
const profile = ({ duration, unitPrice, promptMarkers }) => Object.freeze({
  duration_seconds: duration,
  estimated_completion_tokens: (duration * 720 * 1280 * 24) / 1024,
  estimated_amount_cny: Number((((duration * 720 * 1280 * 24) / 1024) * unitPrice / 1_000_000).toFixed(6)),
  max_amount_cny: null,
  prompt_markers: promptMarkers
});
export const SUPPORTED_RATIOS = Object.freeze(["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]);
export const GOVERNED_MODEL_PROFILES = Object.freeze({
  [SEEDANCE_FLASH_MODEL]: Object.freeze({
    model: SEEDANCE_FLASH_MODEL,
    duration_min: 4,
    duration_max: 30,
    resolutions: Object.freeze(["480p", "720p"]),
    unit_price_per_million_tokens: 46,
    pricing_source_url: ARK_PRICE_URL,
    create_omni_reference_task_type: "auto",
    durations: Object.freeze({
      ...Object.fromEntries(Array.from({ length: 27 }, (_, i) => [i + 4, profile({ duration: i + 4, unitPrice: 46, promptMarkers: [] })]))
    })
  }),
  [SEEDANCE_25_MODEL]: Object.freeze({
    model: SEEDANCE_25_MODEL,
    duration_min: 4,
    duration_max: 30,
    resolutions: Object.freeze(["480p", "720p", "1080p"]),
    unit_price_per_million_tokens: 70,
    pricing_source_url: ARK_PRICE_URL,
    create_omni_reference_task_type: "auto",
    durations: Object.freeze({
      ...Object.fromEntries(Array.from({ length: 27 }, (_, i) => [i + 4, profile({ duration: i + 4, unitPrice: 70, promptMarkers: [] })]))
    })
  }),
  [SEEDANCE_20_MODEL]: Object.freeze({
    model: SEEDANCE_20_MODEL,
    duration_min: 4,
    duration_max: 15,
    resolutions: Object.freeze(["480p", "720p", "1080p", "4k"]),
    unit_price_per_million_tokens: 46,
    pricing_source_url: ARK_PRICE_URL,
    create_omni_reference_task_type: null,
    durations: Object.freeze({
      ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 4, profile({ duration: i + 4, unitPrice: 46, promptMarkers: [] })]))
    })
  })
});
// 保留 2.5 时长索引导出，避免破坏既有 15/20s 调用方；新验证一律使用 model + duration。
export const GOVERNED_PROFILES = GOVERNED_MODEL_PROFILES[SEEDANCE_25_MODEL].durations;
export const GOVERNED_UNIT_PRICE_PER_MILLION_TOKENS = GOVERNED_MODEL_PROFILES[SEEDANCE_25_MODEL].unit_price_per_million_tokens;
export const GOVERNED_BASE_PROMPT_MARKERS = Object.freeze(["图片1", "音频1"]);
export function governedModelProfile(model) {
  return typeof model === "string" ? GOVERNED_MODEL_PROFILES[model] ?? null : null;
}
export function governedProfile(modelOrDuration, durationSeconds, settings = {}) {
  const model = durationSeconds === undefined ? SEEDANCE_25_MODEL : modelOrDuration;
  const duration = durationSeconds === undefined ? modelOrDuration : durationSeconds;
  const modelProfile = governedModelProfile(model);
  if (modelProfile === null || !Number.isInteger(duration)) return null;
  if (duration !== -1 && (duration < modelProfile.duration_min || duration > modelProfile.duration_max)) return null;
  const resolution = settings.resolution === undefined ? "720p" : settings.resolution, ratio = settings.ratio === undefined ? "9:16" : settings.ratio;
  if (!modelProfile.resolutions.includes(resolution) || !SUPPORTED_RATIOS.includes(ratio)) return null;
  const classic = resolution === "720p" && ratio === "9:16" && duration !== -1;
  const known = modelProfile.durations[duration];
  return Object.freeze({ duration_seconds: duration, max_amount_cny: null, prompt_markers: [],
    unit_price_per_million_tokens: classic ? modelProfile.unit_price_per_million_tokens : null,
    estimated_completion_tokens: classic ? known.estimated_completion_tokens : null,
    estimated_amount_cny: classic ? known.estimated_amount_cny : null });
}
const execFileAsync = promisify(execFile);
// Abort can reject execFile's promise before the child emits close. Keep the
// original worker alive until stdio/process closure, including spawn failures.
export async function waitForMediaProcess(pending) {
  const closed=new Promise(resolveClose=>pending.child.once('close',resolveClose));
  const result=await pending.then(value=>({value}),error=>({error}));
  await closed;
  if(Object.hasOwn(result,'error'))throw result.error;
  return result.value;
}

const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SAFE_ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SENSITIVE = /asset:\/\/|\basset[-_][A-Za-z0-9][A-Za-z0-9._:-]{7,}\b|authorization\s*:\s*bearer|(?:api|secret)[_-]?key\s*[:=]|\bAKLT[A-Za-z0-9_-]{8,}/i;
const JOB_KEYS = new Set([
  "schema_version", "job_id", "version", "topic", "provider", "docs_snapshot",
  "character_binding", "policy_binding", "locked_dialogue", "prompt", "settings", "rights_attestation", "output_dir",
  "cost", "approval", "retry"
]);
const POLICY_BINDING_KEYS = new Set(["path", "sha256", "schema_version", "version"]);
const LOCKED_DIALOGUE_BINDING_KEYS = new Set(["path", "sha256"]);
const LOCKED_DIALOGUE_KEYS = new Set(["schema_version", "job_id", "version", "lines"]);
const LOCKED_DIALOGUE_LINE_KEYS = new Set(["line_id", "start_ms", "end_ms", "expected_text"]);
const POLICY_TOP_LEVEL_KEYS = new Set([
  "schema_version", "policy_id", "version", "master_video", "final_video",
  "vision", "prompt_contract", "findings"
]);
export const GOVERNED_SOURCES = Object.freeze([
  { doc_id: "2607688", title: "Doubao Seedance 2.5 教程", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2607688?lang=zh", purpose: "model capability and parameter limits" },
  { doc_id: "2607689", title: "Doubao Seedance 2.5 提示词指南", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2607689?lang=zh", purpose: "reference binding and prompt structure" },
  { doc_id: "2291680", title: "Doubao Seedance 2.0 快速入门", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2291680?lang=zh", purpose: "2.0 compatibility boundary" },
  { doc_id: "2222480", title: "Doubao Seedance 2.0 提示词指南", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2222480?lang=zh", purpose: "legacy prompt compatibility boundary" },
  { doc_id: "2298881", title: "视频生成入门使用教程", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2298881?lang=zh", purpose: "asynchronous create and query lifecycle" },
  { doc_id: "2608626", title: "Doubao Seedance 肖像视频便利创作指南", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2608626?lang=zh", purpose: "authorized portrait material boundary" },
  { doc_id: "1520757", title: "创建视频生成任务", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/1520757?lang=zh", purpose: "create request contract" },
  { doc_id: "1521309", title: "查询视频生成任务", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/1521309?lang=zh", purpose: "query response contract" },
  { doc_id: "2315856", title: "录入真人形象素材", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/2315856?lang=zh", purpose: "specific image and audio Asset ID semantics" },
  { doc_id: "1299023", title: "视频生成错误码", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/1299023?lang=zh", purpose: "error handling" },
  { doc_id: "1544106", title: "模型价格", url: "https://console.volcengine.com/ark/region:cn-beijing/docs/82379/1544106?lang=zh", purpose: "current token price and billing formula" },
  { doc_id: "ark-product", title: "火山方舟产品页", url: ARK_PRODUCT_PRICE_URL, purpose: "current Seedance 2.0 no-video-input token price" }
]);
const GOVERNED_SOURCE_IDS = Object.freeze(GOVERNED_SOURCES.map((entry) => entry.doc_id));
export const USER_SOURCE_IDS = Object.freeze(GOVERNED_SOURCE_IDS.slice(0, 6));
const sourceModelFact = (modelProfile) => ({
  model: modelProfile.model,
  duration_seconds: { min: modelProfile.duration_min, max: modelProfile.duration_max, adaptive: -1 },
  resolutions: modelProfile.resolutions, ratios: SUPPORTED_RATIOS,
  create_payload: {
    omni_reference_task_type: modelProfile.create_omni_reference_task_type ?? "omitted"
  },
  governed_profiles: Object.values(modelProfile.durations).map((durationProfile) => ({
    resolution: "720p",
    ratio: "9:16",
    duration_seconds: durationProfile.duration_seconds,
    fps_assumption: 24,
    input_video_seconds: 0,
    generate_audio: true,
    return_last_frame: true,
    price: {
      currency: "CNY",
      unit: "per_million_completion_tokens",
      amount: modelProfile.unit_price_per_million_tokens,
      source_url: modelProfile.pricing_source_url,
      estimated_completion_tokens: durationProfile.estimated_completion_tokens,
      estimated_amount: durationProfile.estimated_amount_cny,
      actual_by_usage: true
    }
  }))
});
export const GOVERNED_SOURCE_FACTS = Object.freeze({
  models: Object.freeze([
    sourceModelFact(GOVERNED_MODEL_PROFILES[SEEDANCE_25_MODEL]),
    sourceModelFact(GOVERNED_MODEL_PROFILES[SEEDANCE_20_MODEL])
  ]),
  create_endpoint: ARK_CREATE_URL,
  post_auto_retry_allowed: false
});

export class ArkBridgeError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = "ArkBridgeError";
    this.code = code;
    this.status = status;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value, expected, label) {
  if (!isRecord(value) || Object.keys(value).length !== expected.size || Object.keys(value).some((key) => !expected.has(key))) {
    throw new ArkBridgeError("INVALID_CONTRACT", `${label}字段与契约不一致`);
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

export function parseJsonNoDuplicates(text, label) {
  let index = 0;
  const fail = (message) => {
    throw new ArkBridgeError("INVALID_JSON", `${label}${message}`);
  };
  const whitespace = () => {
    while (index < text.length && /\s/.test(text[index])) index += 1;
  };
  const stringToken = () => {
    if (text[index] !== '"') fail("不是有效 JSON 字符串");
    const start = index++;
    while (index < text.length) {
      const char = text[index++];
      if (char === '"') {
        try {
          return JSON.parse(text.slice(start, index));
        } catch {
          fail("包含无效字符串转义");
        }
      }
      if (char === "\\") {
        if (index >= text.length) fail("字符串转义不完整");
        if (text[index] === "u") index += 5;
        else index += 1;
      } else if (char.charCodeAt(0) < 0x20) {
        fail("字符串含控制字符");
      }
    }
    fail("字符串未结束");
  };
  const value = () => {
    whitespace();
    const char = text[index];
    if (char === "{") {
      index += 1;
      whitespace();
      const keys = new Set();
      if (text[index] === "}") {
        index += 1;
        return;
      }
      while (index < text.length) {
        whitespace();
        const key = stringToken();
        if (keys.has(key)) throw new ArkBridgeError("DUPLICATE_JSON_KEY", `${label}包含重复字段 ${key}`);
        keys.add(key);
        whitespace();
        if (text[index++] !== ":") fail("对象缺少冒号");
        value();
        whitespace();
        if (text[index] === "}") {
          index += 1;
          return;
        }
        if (text[index++] !== ",") fail("对象缺少逗号");
      }
      fail("对象未结束");
    }
    if (char === "[") {
      index += 1;
      whitespace();
      if (text[index] === "]") {
        index += 1;
        return;
      }
      while (index < text.length) {
        value();
        whitespace();
        if (text[index] === "]") {
          index += 1;
          return;
        }
        if (text[index++] !== ",") fail("数组缺少逗号");
      }
      fail("数组未结束");
    }
    if (char === '"') {
      stringToken();
      return;
    }
    const tail = text.slice(index);
    const scalar = tail.match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/)?.[0];
    if (!scalar) fail("包含无效值");
    index += scalar.length;
  };
  value();
  whitespace();
  if (index !== text.length) fail("包含额外内容");
  try {
    return JSON.parse(text);
  } catch {
    fail("不是有效 JSON");
  }
}

export function canonicalDigest(value) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function fileDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function decodeUtf8(bytes, label) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ArkBridgeError("INVALID_UTF8", `${label}不是有效 UTF-8`);
  }
}

function qcProcessFailure(error, rejectedCode) {
  const code=['ENOENT','EACCES','ENOEXEC'].includes(error?.code)?'QC_TOOL_UNAVAILABLE':
    Number.isInteger(error?.code)&&error.code!==0&&!error.signal?rejectedCode:'QC_TOOL_EXECUTION_FAILED';
  return new ArkBridgeError(code,'本地质检未完成，请保留同一文件并核对原质检操作',409);
}
export async function defaultProbeVideo(binary, path, signal) {
  let stdout;
  try {
    ({ stdout } = await waitForMediaProcess(execFileAsync(binary, [
      "-v", "error", "-show_entries", "format=duration:stream=index,codec_type,width,height,avg_frame_rate:stream_disposition=attached_pic,default",
      "-of", "json", path
    ], { signal, encoding: "utf8", maxBuffer: 1024 * 1024, killSignal: "SIGKILL" })));
  } catch(error) { throw qcProcessFailure(error,'QC_MEDIA_PROBE_REJECTED'); }
  try { return parseJsonNoDuplicates(stdout, "ffprobe_output"); }
  catch { throw new ArkBridgeError('QC_TOOL_OUTPUT_INVALID','质检工具没有返回有效测量结果',409); }
}

export async function defaultDecodeVideo(binary, path, signal) {
  try {
    await waitForMediaProcess(execFileAsync(binary, ["-v", "error", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file", "-i", path, "-map", "0:V:0", "-map", "0:a?", "-f", "null", "-"], { signal, encoding: "utf8", maxBuffer: 1024 * 1024, killSignal: "SIGKILL" }));
  } catch(error) {
    throw qcProcessFailure(error,'QC_MEDIA_DECODE_REJECTED');
  }
}

function lastFrameFormat(bytes) {
  // Same PNG/JPEG magic checks as role-store and cdp-session; no plugin dependency.
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return { mime: "image/png", extension: "png", decoder: "png" };
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return { mime: "image/jpeg", extension: "jpg", decoder: "mjpeg" };
  return null;
}

async function defaultVerifyImage(binary, path, signal) {
  try {
    const bytes = await readFile(path, { signal });
    const format = lastFrameFormat(bytes);
    const end = format?.decoder === "png" ? Buffer.from("0000000049454e44ae426082", "hex") : Buffer.from("ffd9", "hex");
    if (!format || !bytes.subarray(-end.length).equals(end)) throw new Error("Invalid image framing");
    await waitForMediaProcess(execFileAsync(binary, ["-v", "error", "-xerror", "-abort_on", "empty_output", "-protocol_whitelist", "file",
      "-f", "image2pipe", "-c:v", format.decoder, "-err_detect", "explode", "-i", path, "-frames:v", "1", "-f", "null", "-"], { signal, encoding: "utf8", maxBuffer: 1024 * 1024, killSignal: "SIGKILL" }));
  } catch {
    throw new ArkBridgeError("LAST_FRAME_DECODE_FAILED", "末帧图像解码失败", 409);
  }
}

async function digestFilePath(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function validateExecutableTool(path, expectedSha256, label) {
  if (typeof path !== "string" || !isAbsolute(path) || CONTROL.test(path)) {
    throw new ArkBridgeError("QC_TOOL_UNAVAILABLE", `${label}必须配置为绝对路径`, 409);
  }
  const direct = await lstat(path).catch(() => null);
  if (direct === null || direct.isSymbolicLink() || !direct.isFile() || (direct.mode & 0o111) === 0) {
    throw new ArkBridgeError("QC_TOOL_UNAVAILABLE", `${label}必须是可执行的非链接常规文件`, 409);
  }
  const actual = await realpath(path);
  if (expectedSha256 !== undefined) {
    assertHex(expectedSha256, `${label}Sha256`);
    if (await digestFilePath(actual) !== expectedSha256) throw new ArkBridgeError("QC_TOOL_DIGEST_MISMATCH", `${label}摘要不匹配`, 409);
  }
  return actual;
}

async function responseBytes(response, limit, label) {
  if (!response?.body || typeof response.body.getReader !== "function") {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > limit) throw new ArkBridgeError("RESPONSE_TOO_LARGE", `${label}超过大小上限`);
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new ArkBridgeError("RESPONSE_TOO_LARGE", `${label}超过大小上限`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function responseJson(response, limit, label) {
  return parseJsonNoDuplicates(decodeUtf8(await responseBytes(response, limit, label), label), label);
}

function safeMediaUrl(raw, label) {
  if (typeof raw !== "string" || raw.length > 8192 || CONTROL.test(raw)) throw new ArkBridgeError("UNTRUSTED_MEDIA_URL", `${label}无效`, 409);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ArkBridgeError("UNTRUSTED_MEDIA_URL", `${label}无效`, 409);
  }
  if (url.protocol !== "https:" || !ARK_MEDIA_HOSTS.includes(url.hostname) || url.port || url.username || url.password) {
    throw new ArkBridgeError("UNTRUSTED_MEDIA_URL", `${label}不是固定方舟媒体存储地址`, 409);
  }
  return url.toString();
}

// Official Create API pixel table: docs.volcengine.com/docs/82379/1520757.
// Ordered ratios: 16:9, 4:3, 1:1, 3:4, 9:16, 21:9. Adaptive reference generation selects one of these.
const VIDEO_PIXEL_SPECS = Object.freeze({
  "480p": [[854,480],[752,560],[640,640],[560,752],[480,854],[992,432]],
  "720p": [[1280,720],[1112,834],[960,960],[834,1112],[720,1280],[1470,630]],
  "1080p": [[1920,1080],[1664,1248],[1440,1440],[1248,1664],[1080,1920],[2206,946]],
  "4k": [[3840,2160],[3326,2494],[2880,2880],[2494,3326],[2160,3840],[4398,1886]]
});
export function videoDimensionsMatch(width, height, settings) {
  const model = settings.model === undefined ? SEEDANCE_25_MODEL : settings.model;
  const resolution = settings.resolution === undefined ? "720p" : settings.resolution;
  const ratio = settings.ratio === undefined ? "9:16" : settings.ratio;
  if (!governedModelProfile(model)?.resolutions.includes(resolution)) return false;
  const pixels = VIDEO_PIXEL_SPECS[resolution];
  const ratios = SUPPORTED_RATIOS.filter(value => value !== "adaptive");
  return pixels.some(([w,h], index) => {
    if (model === SEEDANCE_20_MODEL && resolution === "480p") {
      if (index === 0) [w,h] = [864,496];
      if (index === 4) [w,h] = [496,864];
    }
    return (ratio === "adaptive" || ratio === ratios[index]) && width === w && height === h;
  });
}

export function videoQc(probe, expectedDuration, settings = { ratio: "9:16", generate_audio: true }) {
  const streams=Array.isArray(probe?.streams)?probe.streams:[];
  const videos=streams.filter(s=>s?.codec_type==='video'&&!s.disposition?.attached_pic);
  const audios=streams.filter(s=>s?.codec_type==='audio');
  const video=videos[0],duration=Number(probe?.format?.duration);
  const errors=[],warnings=[];
  if(!video||!Number.isSafeInteger(video.width)||!Number.isSafeInteger(video.height)||video.width<=0||video.height<=0)errors.push('VIDEO_DIMENSIONS_INVALID');
  if(!Number.isFinite(duration)||duration<=0)errors.push('VIDEO_DURATION_INVALID');
  if(settings.generate_audio===true&&!audios.length)errors.push('AUDIO_TRACK_MISSING');
  if(video&&typeof settings.ratio==='string'&&/^\d+:\d+$/.test(settings.ratio)){
    const [w,h]=settings.ratio.split(':').map(Number);
    if(w>0&&h>0&&Math.abs(video.width-video.height*w/h)>2)errors.push('VIDEO_ASPECT_RATIO_MISMATCH');
  }
  if(video&&!videoDimensionsMatch(video.width,video.height,settings))warnings.push('VIDEO_PIXEL_SPEC_DIFFERENCE');
  if(Number.isFinite(expectedDuration)&&expectedDuration>0&&Number.isFinite(duration)&&duration!==expectedDuration)warnings.push('VIDEO_DURATION_DIFFERENCE');
  return {scope:'SOURCE_MECHANICAL_QC',passed:errors.length===0,duration_seconds:Number.isFinite(duration)?duration:null,
    expected_duration_seconds:Number.isFinite(expectedDuration)?expectedDuration:null,width:video?.width??null,height:video?.height??null,
    audio_track_present:audios.length>0,video_streams:videos.length,audio_streams:audios.length,total_streams:streams.length,
    stream_types:streams.map(s=>s?.codec_type??'unknown').sort(),avg_frame_rate:video?.avg_frame_rate??null,
    checks:{voiceIdentity:'NOT_RUN',speechContent:'NOT_RUN',lipSync:'NOT_RUN',ocr:'NOT_RUN'},errors,warnings};
}

// Jobs pin their estimate and price version before dispatch. A catalog update during download cannot re-price an old job.
export function flashUsageCost(job,completionTokens) {
  const {settings,cost}=job;
  const rate=cost?.rate_micro_cny_per_million;
  if (settings.model!=='doubao-seedance-2-5-flash-261115'||typeof rate!=='string'||!/^\d{1,20}$/u.test(rate)
      ||!Number.isSafeInteger(cost.catalog_revision)||cost.catalog_revision<1||!/^[a-f0-9]{64}$/u.test(cost.catalog_sha256??'')
      ||!Number.isSafeInteger(completionTokens)||completionTokens<0) return null;
  return {schema_version:'ark-usage-cost.v1',catalog_revision:cost.catalog_revision,catalog_sha256:cost.catalog_sha256,
    model:settings.model,resolution:settings.resolution,input_video_ms:settings.input_video_ms??0,completion_tokens:String(completionTokens),
    rate_micro_cny_per_million:rate,currency:'CNY',amount_scale:1000000,
    amount_units:((BigInt(completionTokens)*BigInt(rate)+999999n)/1000000n).toString(),rounding:'CEILING_MICRO_CNY',
    basis:'USAGE_AT_FROZEN_RATE',scope:'VIDEO_TOKENS_ONLY',provider_bill:'UNKNOWN'};
}

/** A read may outlive the informational price window. Never change the original job or its frozen rate. */
export function currentQuoteEstimate(card, time = Date.now()) {
  if (!card || !card.expiresAt || Date.parse(card.expiresAt) > time) return card;
  return {...card, estimate:{...card.estimate, minUnits:null, maxUnits:null, basis:'UNKNOWN'}};
}

export function projectInformationalQuote(job) {
  const units=value=>typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)?value:null;
  const min=units(job.cost?.estimated_min_units),max=units(job.cost?.estimated_max_units);
  const known=min!==null&&max!==null&&BigInt(max)>=BigInt(min);
  return Object.freeze({
    schemaVersion:1,kind:'seedance_quote',jobId:job.job_id,jobVersion:job.version,model:job.settings.model,
    provider:Object.freeze({displayName:'火山方舟'}),
    spec:Object.freeze({resolution:job.settings.resolution,ratio:job.settings.ratio,durationSeconds:job.settings.duration_seconds,generateAudio:job.settings.generate_audio}),
    characters:Object.freeze(characterBindings(job).map(c=>Object.freeze({name:c.character_name,usesVoice:c.uses_voice===true}))),
    estimate:Object.freeze({currency:'CNY',scale:1000000,minUnits:known?min:null,maxUnits:known?max:null,basis:known?'ESTIMATE_ONLY':'UNKNOWN'}),
    expiresAt:typeof job.cost?.expires_at==='string'?job.cost.expires_at:null,
    requiresNativePaidConfirmation:false,providerBill:'UNKNOWN',memberCharge:'UNKNOWN'
  });
}

function assertSafeText(value, label, max = 1000) {
  if (typeof value !== "string" || !value.trim() || value.length > max || CONTROL.test(value) || SENSITIVE.test(value)) {
    throw new ArkBridgeError("INVALID_TEXT", `${label}无效或包含敏感值`);
  }
  return value.trim();
}

function assertHex(value, label) {
  if (typeof value !== "string" || !HEX64.test(value)) throw new ArkBridgeError("INVALID_DIGEST", `${label}必须为 SHA-256`);
}

function assertSafeId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new ArkBridgeError("INVALID_ID", `${label}无效`);
}

function inside(parent, child) {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

function relativePosix(parent, child) {
  return relative(parent, child).split(sep).join("/");
}

async function secureRoot(root) {
  if (typeof root !== "string" || !isAbsolute(root)) throw new ArkBridgeError("WORKSPACE_ROOT", "workspaceRoot必须为绝对路径", 500);
  const actual = await realpath(root);
  const info = await lstat(actual);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ArkBridgeError("WORKSPACE_ROOT", "workspaceRoot不是安全目录", 500);
  return actual;
}

async function secureExistingPath(root, raw, kind, allowedRoot = root) {
  if (typeof raw !== "string" || !raw || isAbsolute(raw) || CONTROL.test(raw)) {
    throw new ArkBridgeError("UNTRUSTED_PATH", `${kind}必须是工作区内的相对路径`);
  }
  const candidate = resolve(root, raw);
  if (!inside(allowedRoot, candidate)) throw new ArkBridgeError("UNTRUSTED_PATH", `${kind}超出允许目录`);
  const direct = await lstat(candidate).catch((error) => {
    if (error?.code === "ENOENT") throw new ArkBridgeError("MISSING_PATH", `${kind}不存在`);
    throw error;
  });
  if (direct.isSymbolicLink()) throw new ArkBridgeError("UNTRUSTED_PATH", `${kind}不得是符号链接`);
  const actual = await realpath(candidate);
  if (!inside(allowedRoot, actual)) throw new ArkBridgeError("UNTRUSTED_PATH", `${kind}解析后超出允许目录`);
  return { actual, info: direct };
}

async function readJsonFile(root, raw, label, allowedRoot = root) {
  const { actual, info } = await secureExistingPath(root, raw, label, allowedRoot);
  if (!info.isFile() || info.size < 2 || info.size > 512 * 1024) throw new ArkBridgeError("INVALID_FILE", `${label}必须是有限大小的常规 JSON 文件`);
  const bytes = await readFile(actual);
  return { actual, bytes, value: parseJsonNoDuplicates(decodeUtf8(bytes, label), label) };
}

async function readHashedReference(workspace, jobDir, descriptor, label) {
  exactKeys(descriptor, new Set(["path", "sha256"]), label);
  assertHex(descriptor.sha256, `${label}.sha256`);
  const raw = relativePosix(workspace, resolve(jobDir, descriptor.path));
  const result = await readJsonFile(workspace, raw, label);
  if (fileDigest(result.bytes) !== descriptor.sha256) throw new ArkBridgeError("DIGEST_MISMATCH", `${label}的文件摘要已变更`, 409);
  return result;
}

export function assertProductionPolicyContract(policy) {
  try {
    exactKeys(policy, POLICY_TOP_LEVEL_KEYS, "machine_policy");
    if (policy.schema_version !== VIDEO_GENERATION_POLICY_SCHEMA_VERSION ||
        policy.policy_id !== VIDEO_GENERATION_POLICY_ID ||
        policy.version !== VIDEO_GENERATION_POLICY_VERSION) {
      throw new Error("identity drift");
    }
    exactKeys(policy.master_video, new Set(["readable_text", "model_subtitles", "title_cards", "watermarks", "allowed_text_regions"]), "machine_policy.master_video");
    if (policy.master_video.readable_text !== "FORBID_ALL" ||
        policy.master_video.model_subtitles !== "FORBIDDEN" ||
        policy.master_video.title_cards !== "FORBIDDEN" ||
        policy.master_video.watermarks !== "FORBIDDEN" ||
        !Array.isArray(policy.master_video.allowed_text_regions) ||
        policy.master_video.allowed_text_regions.length !== 0) {
      throw new Error("master video policy drift");
    }
    exactKeys(policy.final_video, new Set(["subtitle_source", "subtitle_render"]), "machine_policy.final_video");
    if (policy.final_video.subtitle_source !== "LOCKED_SCRIPT_ONLY" || policy.final_video.subtitle_render !== "LOCAL_DETERMINISTIC_BURN_IN_ONLY") {
      throw new Error("final video policy drift");
    }
    exactKeys(policy.vision, new Set(["authority"]), "machine_policy.vision");
    if (policy.vision.authority !== "ADVISORY_ONLY") throw new Error("vision authority drift");
    exactKeys(policy.prompt_contract, new Set(["required_markers", "forbidden_positive_subtitle_phrases"]), "machine_policy.prompt_contract");
    if (JSON.stringify(policy.prompt_contract.required_markers) !== JSON.stringify(REQUIRED_TEXT_FREE_PROMPT_MARKERS) ||
        JSON.stringify(policy.prompt_contract.forbidden_positive_subtitle_phrases) !== JSON.stringify(FORBIDDEN_POSITIVE_SUBTITLE_PHRASES)) {
      throw new Error("prompt contract drift");
    }
    exactKeys(policy.findings, new Set(["non_waivable", "waiver_behavior", "blocked_status", "status_semantics"]), "machine_policy.findings");
    if (JSON.stringify(policy.findings.non_waivable) !== JSON.stringify(["MODEL_RENDERED_SUBTITLE", "GENERATED_MASTER_TEXT_PRESENT", "OCR_UNCERTAIN", "AUDIO_SCRIPT_MISMATCH"]) ||
        policy.findings.waiver_behavior !== "ALWAYS_BLOCK" ||
        policy.findings.blocked_status !== "MASTER_CONTENT_POLICY_BLOCKED" ||
        !isRecord(policy.findings.status_semantics)) {
      throw new Error("findings policy drift");
    }
  } catch (error) {
    if (error instanceof ArkBridgeError && error.code === "MACHINE_POLICY_CONTRACT") throw error;
    throw new ArkBridgeError("MACHINE_POLICY_CONTRACT", "固定 machine policy 内容与不可放宽的生产契约不一致", 409);
  }
}

export function containsPositiveSubtitleIntent(prompt, forbiddenPhrases) {
  const normalized = prompt.normalize("NFKC").toLowerCase();
  if (forbiddenPhrases.some((phrase) => normalized.includes(phrase.normalize("NFKC").toLowerCase()))) return true;

  const chineseVerbBeforeText = /(?:生成|添加|显示|出现|呈现|包含|带上|带有|内嵌|嵌入|烧录|制作)[^。！？!\n；;]{0,16}(?:中文字幕|字幕|标题卡|可读文字|文字叠加|文本叠加)/gu;
  for (const match of normalized.matchAll(chineseVerbBeforeText)) {
    const prefix = normalized.slice(Math.max(0, match.index - 16), match.index);
    if (!/(?:不得|不要|禁止|严禁|避免|不可|不能|无需|不应|不允许|不)[^。！？!\n；;]{0,10}$/u.test(prefix)) return true;
  }
  if (/(?:中文字幕|字幕|标题卡|可读文字|文字叠加|文本叠加)[^。！？!\n；;]{0,20}(?:必须|需要|应当|由模型|模型来)[^。！？!\n；;]{0,8}(?:生成|添加|显示|呈现|内嵌|嵌入|烧录|制作)/u.test(normalized)) return true;

  const englishIntent = /(?:generate|add|render|show|display|include|embed|burn(?:-|\s)?in)[^.\n]{0,24}(?:subtitles?|captions?|title cards?|readable text|text overlays?)/giu;
  for (const match of normalized.matchAll(englishIntent)) {
    const prefix = normalized.slice(Math.max(0, match.index - 16), match.index);
    if (!/(?:do not|don't|never|without|no)\s*$/u.test(prefix)) return true;
  }
  return /model[-\s]+generated[^.\n]{0,12}(?:subtitles?|captions?|title cards?|text overlays?)/u.test(normalized);
}

async function validateLockedDialogue(workspace, jobDir, job) {
  exactKeys(job.locked_dialogue, LOCKED_DIALOGUE_BINDING_KEYS, "locked_dialogue");
  assertHex(job.locked_dialogue.sha256, "locked_dialogue.sha256");
  if (job.locked_dialogue.path !== LOCKED_DIALOGUE_PATH) throw new ArkBridgeError("LOCKED_DIALOGUE_BINDING", `locked_dialogue.path 必须逐字等于 ${LOCKED_DIALOGUE_PATH}`, 409);
  const raw = relativePosix(workspace, resolve(jobDir, job.locked_dialogue.path));
  let file;
  try {
    file = await readJsonFile(workspace, raw, "locked_dialogue");
  } catch (error) {
    if (error instanceof ArkBridgeError && error.code === "MISSING_PATH") {
      throw new ArkBridgeError("LOCKED_DIALOGUE_MISSING", "locked dialogue 文件不存在，禁止付费批准或执行", 409);
    }
    throw error;
  }
  if (fileDigest(file.bytes) !== job.locked_dialogue.sha256) {
    throw new ArkBridgeError("LOCKED_DIALOGUE_DIGEST_MISMATCH", "locked dialogue 文件 SHA-256 已漂移", 409);
  }
  const dialogue = file.value;
  try {
    exactKeys(dialogue, LOCKED_DIALOGUE_KEYS, "locked_dialogue_file");
    if (![LOCKED_DIALOGUE_SCHEMA_VERSION, "locked-dialogue.v2"].includes(dialogue.schema_version) || dialogue.job_id !== job.job_id || dialogue.version !== job.version || !Array.isArray(dialogue.lines) || dialogue.lines.length < 1 || dialogue.lines.length > 100) {
      throw new Error("identity or line count drift");
    }
    const lineIds = new Set();
    const expectedTexts = new Set();
    let previousEnd = 0;
    for (const [index, line] of dialogue.lines.entries()) {
      exactKeys(line, dialogue.schema_version === "locked-dialogue.v2" ? new Set([...LOCKED_DIALOGUE_LINE_KEYS, "character_name"]) : LOCKED_DIALOGUE_LINE_KEYS, `locked_dialogue_file.lines[${index}]`);
      if (dialogue.schema_version === "locked-dialogue.v2" && !characterBindings(job).some(role => role.character_name === line.character_name)) throw new Error("unknown speaker");
      if (typeof line.line_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(line.line_id) || lineIds.has(line.line_id)) throw new Error("line id invalid");
      if (!Number.isInteger(line.start_ms) || !Number.isInteger(line.end_ms) || line.start_ms < previousEnd || line.start_ms < 0 || line.end_ms <= line.start_ms || line.end_ms > (job.settings.duration_seconds === -1 ? governedModelProfile(job.settings.model).duration_max : job.settings.duration_seconds) * 1000) throw new Error("timeline invalid");
      if (typeof line.expected_text !== "string" || line.expected_text !== line.expected_text.trim() || line.expected_text.length < 1 || line.expected_text.length > 500 || CONTROL.test(line.expected_text) || SENSITIVE.test(line.expected_text) || expectedTexts.has(line.expected_text)) throw new Error("expected text invalid");
      lineIds.add(line.line_id);
      expectedTexts.add(line.expected_text);
      previousEnd = line.end_ms;
    }
  } catch (error) {
    if (error instanceof ArkBridgeError && error.code === "LOCKED_DIALOGUE_CONTRACT") throw error;
    throw new ArkBridgeError("LOCKED_DIALOGUE_CONTRACT", "locked dialogue 必须逐字绑定 job/version、唯一台词与有序毫秒时间线", 409);
  }
  return { dialogue, sha256: job.locked_dialogue.sha256 };
}

// Stable Chinese labels map to the provider's ordered image/audio arrays.
export function speakerPromptMarkers(dialogue, names) {
  const secondary = dialogue.lines.some(line => line.character_name !== names[0]);
  const markers = names.map((name, i) => `图片${i+1}定义角色${name}。`);
  names.slice(0, secondary ? 2 : 1).forEach((name, i) => markers.push(`音频${i+1}是${name}的参考声音。`));
  for (const line of dialogue.lines) {
    const i = names.indexOf(line.character_name);
    if (i < 0) throw new ArkBridgeError("LOCKED_DIALOGUE_CONTRACT", "台词角色不在当前冻结角色中", 409);
    markers.push(`${line.start_ms}–${line.end_ms}毫秒，图片${i+1}角色${line.character_name}使用音频${i+1}说：${line.expected_text}`);
  }
  return markers;
}
export function compileSpeakerPrompt(bytes, dialogue, names) {
  if (dialogue?.schema_version !== "locked-dialogue.v2") return bytes;
  if (!Array.isArray(dialogue.lines) || !dialogue.lines.length || dialogue.lines.some(line => !isRecord(line) || typeof line.expected_text !== "string" || !line.expected_text)) throw new ArkBridgeError("LOCKED_DIALOGUE_CONTRACT", "台词行结构无效", 409);
  let base = decodeUtf8(bytes, "base_prompt");
  const markers = speakerPromptMarkers(dialogue, names);
  const split = markers.length - dialogue.lines.length;
  const appended = markers.slice(0, split);
  for (const [i, line] of dialogue.lines.entries()) {
    const count = base.split(line.expected_text).length - 1;
    if (count > 1) throw new ArkBridgeError("PROMPT_DIALOGUE_MISMATCH", `prompt 重复包含 ${line.line_id} 台词`, 409);
    if (count === 1) base = base.replace(line.expected_text, () => markers[split+i]);
    else appended.push(markers[split+i]);
  }
  return Buffer.from(base + "\n\n" + appended.join("\n"));
}

export async function validateProductionPolicyAndPrompt({ workspace, jobDir, job }) {
  if (typeof workspace !== "string" || !isAbsolute(workspace) || typeof jobDir !== "string" || !isAbsolute(jobDir) || !inside(workspace, jobDir)) {
    throw new ArkBridgeError("MACHINE_POLICY_CONFIG", "machine policy 本地复核缺少安全 workspace/jobDir", 500);
  }
  exactKeys(job.policy_binding, POLICY_BINDING_KEYS, "policy_binding");
  if (job.policy_binding.path !== VIDEO_GENERATION_POLICY_PATH ||
      job.policy_binding.sha256 !== VIDEO_GENERATION_POLICY_SHA256 ||
      job.policy_binding.schema_version !== VIDEO_GENERATION_POLICY_SCHEMA_VERSION ||
      job.policy_binding.version !== VIDEO_GENERATION_POLICY_VERSION) {
    throw new ArkBridgeError("MACHINE_POLICY_BINDING", "job 未逐字绑定固定 machine policy path/SHA/schema/version", 409);
  }

  let policyFile;
  try {
    policyFile = await secureExistingPath(workspace, VIDEO_GENERATION_POLICY_PATH, "machine_policy");
  } catch (error) {
    if (error instanceof ArkBridgeError && error.code === "MISSING_PATH") {
      throw new ArkBridgeError("MACHINE_POLICY_MISSING", "固定 machine policy 不存在，禁止付费批准或执行", 409);
    }
    throw new ArkBridgeError("MACHINE_POLICY_PATH_UNTRUSTED", "固定 machine policy 路径不安全", 409);
  }
  const statedPolicyPath = resolve(workspace, VIDEO_GENERATION_POLICY_PATH);
  if (policyFile.actual !== statedPolicyPath || !policyFile.info.isFile() || policyFile.info.size < 2 || policyFile.info.size > 512 * 1024) {
    throw new ArkBridgeError("MACHINE_POLICY_PATH_UNTRUSTED", "固定 machine policy 必须是 canonical 常规文件", 409);
  }
  const policyBytes = await readFile(policyFile.actual);
  const policySha256 = fileDigest(policyBytes);
  if (policySha256 !== VIDEO_GENERATION_POLICY_SHA256 || policySha256 !== job.policy_binding.sha256) {
    throw new ArkBridgeError("MACHINE_POLICY_DIGEST_MISMATCH", "固定 machine policy SHA-256 已漂移", 409);
  }
  let policy;
  try {
    policy = parseJsonNoDuplicates(decodeUtf8(policyBytes, "machine_policy"), "machine_policy");
  } catch {
    throw new ArkBridgeError("MACHINE_POLICY_CONTRACT", "固定 machine policy 不是严格 UTF-8 JSON", 409);
  }
  assertProductionPolicyContract(policy);

  const lockedDialogue = await validateLockedDialogue(workspace, jobDir, job);

  const promptRaw = relativePosix(workspace, resolve(jobDir, job.prompt.path));
  const promptFile = await secureExistingPath(workspace, promptRaw, "prompt");
  if (!promptFile.info.isFile() || promptFile.info.size < 1 || promptFile.info.size > 64 * 1024) throw new ArkBridgeError("INVALID_PROMPT", "prompt 文件无效");
  const promptBytes = await readFile(promptFile.actual);
  if (fileDigest(promptBytes) !== job.prompt.sha256) throw new ArkBridgeError("DIGEST_MISMATCH", "prompt 摘要已变更", 409);
  const prompt = decodeUtf8(promptBytes, "prompt");
  const missingPolicyMarkers = policy.prompt_contract.required_markers.filter((marker) => !prompt.includes(marker));
  if (missingPolicyMarkers.length > 0) {
    throw new ArkBridgeError("PROMPT_POLICY_MISSING", `prompt 缺少固定无文字母版约束：${missingPolicyMarkers.join("、")}`, 409);
  }
  const repeatedPolicyMarkers = policy.prompt_contract.required_markers.filter((marker) => prompt.split(marker).length !== 2);
  if (repeatedPolicyMarkers.length > 0 || !prompt.trimEnd().endsWith(TEXT_FREE_PROMPT_TAIL)) {
    throw new ArkBridgeError("PROMPT_POLICY_TAIL", "prompt 必须以不可改写固定策略块结尾，且每个策略 marker 恰好出现一次", 409);
  }
  if (containsPositiveSubtitleIntent(prompt, policy.prompt_contract.forbidden_positive_subtitle_phrases)) {
    throw new ArkBridgeError("PROMPT_POSITIVE_SUBTITLE_INTENT", "prompt 含模型生成字幕、标题卡或可读文字的正向意图", 409);
  }
  const dialogueDrift = lockedDialogue.dialogue.lines.find((line) => prompt.split(line.expected_text).length !== 2);
  if (dialogueDrift !== undefined) {
    throw new ArkBridgeError("PROMPT_DIALOGUE_MISMATCH", `prompt 未逐字且唯一包含 locked dialogue ${dialogueDrift.line_id}`, 409);
  }

  if (lockedDialogue.dialogue.schema_version === "locked-dialogue.v2") {
    for (const marker of speakerPromptMarkers(lockedDialogue.dialogue, characterBindings(job).map(role => role.character_name))) {
      if (prompt.split(marker).length !== 2) throw new ArkBridgeError("PROMPT_DIALOGUE_MISMATCH", "prompt 的角色、声音索引或台词时间与冻结输入不一致", 409);
    }
  }
  const selectedProfile = governedProfile(job.settings.model, job.settings.duration_seconds, job.settings);
  const promptMarkers = [...GOVERNED_BASE_PROMPT_MARKERS, ...selectedProfile.prompt_markers];
  const timelineInvalid = [...prompt.matchAll(/(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)\s*秒/gu)]
    .some((match) => Number(match[1]) < 0 || Number(match[2]) <= Number(match[1]) || Number(match[2]) > (job.settings.duration_seconds === -1 ? governedModelProfile(job.settings.model).duration_max : job.settings.duration_seconds));
  if (SENSITIVE.test(prompt) || ["编辑", "替换", "延长", "续写"].some((word) => prompt.includes(word)) || promptMarkers.some((marker) => !prompt.includes(marker)) || timelineInvalid) {
    throw new ArkBridgeError("INVALID_PROMPT", "prompt 未脱敏、含编辑类意图、缺少角色索引或含越界时长标记");
  }
  return Object.freeze({
    prompt,
    policy_sha256: policySha256,
    policy_schema_version: policy.schema_version,
    policy_version: policy.version,
    locked_dialogue_sha256: lockedDialogue.sha256,
    secondaryVoice: lockedDialogue.dialogue.schema_version === "locked-dialogue.v2" && lockedDialogue.dialogue.lines.some(line => line.character_name !== characterBindings(job)[0].character_name)
  });
}

function parseTime(value, label) {
  if (typeof value !== "string") throw new ArkBridgeError("INVALID_TIME", `${label}无效`);
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds) || !/[zZ]|[+-]\d\d:\d\d$/.test(value)) throw new ArkBridgeError("INVALID_TIME", `${label}必须包含时区`);
  return milliseconds;
}

// Legacy dialogue keeps primary-only audio. Content v2 binds every line to its ordered role.
export function characterBindings(job) {
  if(['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job?.schema_version))return job.characters;
  return isDualJob(job) ? job.character_bindings : [job.character_binding];
}
export function characterIdentities(job) {
  return characterBindings(job).map(({character_name,catalog_revision})=>({character_name,catalog_revision}));
}
export function validateCharacterIdentities(characters) {
  if (!Array.isArray(characters) || characters.length !== 2) throw new ArkBridgeError("INVALID_BINDING", "Exactly two ordered characters required", 409);
  for (const character of characters) {
    exactKeys(character,new Set(["character_name","catalog_revision"]),"characters");
    assertSafeText(character.character_name,"character_name",64);
    if (!character.character_name || character.character_name !== character.character_name.normalize('NFKC').trim()) throw new ArkBridgeError("INVALID_BINDING", "Noncanonical character name", 409);
    assertHex(character.catalog_revision,"catalog_revision");
  }
  if (characters[0].character_name.toLocaleLowerCase('zh-CN') === characters[1].character_name.toLocaleLowerCase('zh-CN') || characters[0].catalog_revision !== characters[1].catalog_revision) throw new ArkBridgeError("INVALID_BINDING", "Duplicate characters or inconsistent catalog revision",409);
}
// R69 / UR-12 (C §1): an already-sent approval-era row is read for its identity only. It is never an authority to
// send: nothing in this module creates, checks or renews an approval, a nonce, a budget or a consent.
function legacyApprovalIdentity(approval) {
  if (!isRecord(approval) || !['ark-paid-approval.v1','ark-paid-approval.v2'].includes(approval.schema_version)) throw new ArkBridgeError('RESUME_INPUT_DRIFT', '旧任务原记录格式不符', 409);
  assertSafeId(approval.approval_id, 'approval_id');
  assertSafeId(approval.job_id, 'approval.job_id');
  assertHex(approval.job_digest, 'approval.job_digest');
  for (const key of ['job_path', 'output_dir', 'model', 'resolution', 'ratio', 'character_name']) assertSafeText(approval[key], 'approval.' + key, 512);
  if (!Number.isSafeInteger(approval.duration_seconds)) throw new ArkBridgeError('RESUME_INPUT_DRIFT', '旧任务原记录格式不符', 409);
  return approval;
}
function approvalCharactersMatch(approval,job) {
  const primary=characterBindings(job)[0];
  return approval.character_name === primary.character_name && approval.character_catalog_revision === primary.catalog_revision &&
    (isDualJob(job) ? canonicalDigest(approval.characters??null) === canonicalDigest(characterIdentities(job)) : approval.characters === undefined);
}

// Only the explicit second-role branch may carry this public metadata.
export function validateLocalImageSource(source) {
  exactKeys(source,new Set(["kind","sha256","mime_type","size_bytes"]),"image_source");
  if (source.kind!=="local_reference_image" || typeof source.sha256!=="string" || !HEX64.test(source.sha256) || source.mime_type!=="image/png" || !Number.isSafeInteger(source.size_bytes) || source.size_bytes<45 || source.size_bytes>=30_000_000) throw new ArkBridgeError("LOCAL_REFERENCE_INVALID","本地参考图元数据无效",409);
}
export function validateLocalReferenceImage(value,characterName,catalogRevision,expectedImage) {
  if (!isRecord(value) || value.characterName!==characterName || value.catalogRevision!==catalogRevision || !Buffer.isBuffer(value.bytes)) throw new ArkBridgeError("LOCAL_REFERENCE_INVALID","本地参考图身份或字节无效",409);
  const source={kind:"local_reference_image",sha256:value.sha256,mime_type:value.mimeType,size_bytes:value.size};
  validateLocalImageSource(source);
  if (value.bytes.length!==source.size_bytes) throw new ArkBridgeError("LOCAL_REFERENCE_INVALID","本地参考图大小不匹配",409);
  const bytes=Buffer.from(value.bytes);
  if (bytes.length!==source.size_bytes || fileDigest(bytes)!==source.sha256 || !bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) || bytes.readUInt32BE(8)!==13 || bytes.toString('ascii',12,16)!=="IHDR" || !bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex'))) throw new ArkBridgeError("LOCAL_REFERENCE_INVALID","本地参考图 SHA、大小或 PNG 签名不匹配",409);
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if (width<300 || width>6000 || height<300 || height>6000 || width/height<0.4 || width/height>2.5) throw new ArkBridgeError("LOCAL_REFERENCE_INVALID","本地参考图尺寸超出供应商契约",409);
  if (expectedImage!==undefined) {
    validateLocalImageSource(expectedImage);
    if (canonicalDigest(source)!==canonicalDigest(expectedImage)) throw new ArkBridgeError("LOCAL_REFERENCE_DRIFT","本地参考图与冻结 SHA 不一致",409);
  }
  return {characterName,catalogRevision,sha256:source.sha256,mimeType:source.mime_type,size:source.size_bytes,bytes};
}
export async function readLocalReferenceImage(resolver,characterName,catalogRevision,expectedImage) {
  if (typeof resolver!=="function") throw new ArkBridgeError("LOCAL_REFERENCE_UNAVAILABLE","Host 本地参考图读取器未接线",409);
  let value;
  try { value=await resolver(characterName,catalogRevision,expectedImage); }
  catch { throw new ArkBridgeError("LOCAL_REFERENCE_UNAVAILABLE","Host 本地参考图读取失败",409); }
  return validateLocalReferenceImage(value,characterName,catalogRevision,expectedImage);
}
export function portraitBindingFact(local) {
  return local ? "authorized primary image/audio Asset IDs and SHA-pinned secondary local reference image resolved only inside DSH Host" : "authorized concrete image/audio Asset IDs resolved only inside DSH Host";
}
// Used by the actual executor after source/rights validation, before its unique POST.
export function buildArkPayload({ job, providerBinding, prompt, bindings, secondaryImage, secondaryVoice = false, v6Validation, lockedDialogueBytes, localImages }) {
  if(['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job?.schema_version)) {
    if(!v6Validation)throw new ArkBridgeError('V6_VALIDATION_REQUIRED','缺少受信模型目录与规范',409);
    return buildArkPayloadV6({job,providerBinding,prompt,bindings,lockedDialogueBytes,localImages,...v6Validation});
  }
  if (bindings.length !== characterBindings(job).length || (secondaryVoice && bindings.length !== 2)) throw new ArkBridgeError("INVALID_BINDING", "声音和角色数量不一致", 409);
  if (secondaryVoice && bindings[0].voiceAssetId === bindings[1].voiceAssetId) throw new ArkBridgeError("INVALID_BINDING", "两名发声角色必须绑定各自不同的参考声音", 409);
  const payload = {
    model: providerBinding.endpointId ?? job.settings.model,
    content: [
      { type: "text", text: prompt },
      ...bindings.map((role,i)=>({ type: "image_url", image_url: { url: i===1 && secondaryImage ? `data:image/png;base64,${secondaryImage.bytes.toString("base64")}` : `asset://${role.personAssetId}` }, role: "reference_image" })),
      ...bindings.slice(0, secondaryVoice ? 2 : 1).map(role => ({ type: "audio_url", audio_url: { url: `asset://${role.voiceAssetId}` }, role: "reference_audio" }))
    ],
    resolution: job.settings.resolution,
    ratio: job.settings.ratio,
    duration: job.settings.duration_seconds,
    generate_audio: job.settings.generate_audio,
    return_last_frame: job.settings.return_last_frame,
    watermark: job.settings.watermark
  };
  const selectedModelProfile = governedModelProfile(job.settings.model);
  if (selectedModelProfile.create_omni_reference_task_type !== null) {
    payload.omni_reference_task_type = selectedModelProfile.create_omni_reference_task_type;
  }
  return payload;
}

export function serializeArkPayload(payload) {
  const body=JSON.stringify(payload);
  // Decimal MB is the conservative interpretation of the provider's 64 MB limit.
  if (Buffer.byteLength(body,"utf8")>64_000_000) throw new ArkBridgeError("ARK_REQUEST_TOO_LARGE","最终请求体超过 64 MB",409);
  return body;
}

export function validateJob(job, v6Validation) {
  if(['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job?.schema_version)) {
    if(!v6Validation)throw new ArkBridgeError('V6_VALIDATION_REQUIRED','缺少受信模型目录与规范',409);
    return validateJobV6(job,v6Validation);
  }
  const dual = isDualJob(job), bound = isProviderBoundJob(job);
  if (!isRecord(job) || ![ARK_JOB_SCHEMA_VERSION, ARK_DUAL_JOB_SCHEMA_VERSION, ARK_PROVIDER_JOB_SCHEMA_VERSION, ARK_PROVIDER_DUAL_JOB_SCHEMA_VERSION].includes(job.schema_version)) throw new ArkBridgeError("INVALID_JOB", "job 版本或 provider 无效");
  if (Object.hasOwn(job, "provider_binding") !== bound) throw new ArkBridgeError("PROVIDER_BINDING_SCHEMA", "新格式 Ark 任务必须固定配置身份；旧格式不得附带新配置", 409);
  const keys = new Set([...JOB_KEYS].map(key => dual && key === "character_binding" ? "character_bindings" : key));
  if (bound) keys.add("provider_binding");
  exactKeys(job, keys, "job");
  if (job.provider !== "volcengine-ark" || !/^V[1-9][0-9]{0,3}$/.test(job.version)) {
    throw new ArkBridgeError("INVALID_JOB", "job 版本或 provider 无效");
  }
  assertSafeId(job.job_id, "job_id");
  assertSafeText(job.topic, "topic", 200);
  exactKeys(job.docs_snapshot, new Set(["index_path", "index_sha256", "captured_at", "runtime_verification_required"]), "docs_snapshot");
  assertHex(job.docs_snapshot.index_sha256, "docs_snapshot.index_sha256");
  if (job.docs_snapshot.runtime_verification_required !== true) throw new ArkBridgeError("RUNTIME_CHECK", "job 必须保留提交时运行核验门");
  const settings = job.settings;
  if (!isRecord(settings)) throw new ArkBridgeError("INVALID_CONTRACT", "settings字段与契约不一致");
  const modelProfile = governedModelProfile(settings.model);
  if (modelProfile === null) throw new ArkBridgeError("UNAPPROVED_PROFILE", "settings.model不是受治理的 Seedance 2.0/2.5 模型");
  if (Object.hasOwn(job, "provider_binding")) validateArkProviderBinding(job.provider_binding, settings.model);
  const settingsKeys = new Set(["model", "resolution", "ratio", "duration_seconds", "fps_assumption", "generate_audio", "return_last_frame", "output_format", "watermark"]);
  if (modelProfile.create_omni_reference_task_type !== null) settingsKeys.add("omni_reference_task_type");
  exactKeys(settings, settingsKeys, "settings");
  const duration = settings.duration_seconds;
  if (!Number.isInteger(duration)) throw new ArkBridgeError("UNAPPROVED_PROFILE", "settings.duration_seconds必须是受治理的整数时长（不接受字符串）");
  const selectedProfile = governedProfile(settings.model, duration, settings);
  if (selectedProfile === null) throw new ArkBridgeError("UNAPPROVED_PROFILE", "duration 超出已记录的供应商模型范围：2.0 4–15 秒，2.5 4–30 秒");
  const expectedSettings = {
    model: modelProfile.model, resolution: settings.resolution, ratio: settings.ratio,
    duration_seconds: duration, fps_assumption: 24, generate_audio: settings.generate_audio,
    return_last_frame: settings.return_last_frame, output_format: "mp4", watermark: false
  };
  if (modelProfile.create_omni_reference_task_type !== null) expectedSettings.omni_reference_task_type = modelProfile.create_omni_reference_task_type;
  if (typeof settings.generate_audio !== "boolean" || typeof settings.return_last_frame !== "boolean") throw new ArkBridgeError("UNAPPROVED_PROFILE", "音轨与末帧参数必须是布尔值");
  for (const [key, expected] of Object.entries(expectedSettings)) {
    if (settings[key] !== expected) throw new ArkBridgeError("UNAPPROVED_PROFILE", `settings.${key}不符合当前消费者规格`);
  }
  if (dual) {
    if (!Array.isArray(job.character_bindings) || job.character_bindings.length!==2 || job.character_bindings.some(c=>!isRecord(c))) throw new ArkBridgeError("INVALID_BINDING","Exactly two character bindings required",409);
    validateCharacterIdentities(characterIdentities(job));
  }
  for (const [index,character] of characterBindings(job).entries()) {
  const keys=new Set(["character_name", "status_path", "status_sha256", "catalog_revision", "required_capabilities", "raw_asset_ids_in_job"]);
  if (dual && index===1 && Object.hasOwn(character,"image_source")) { validateLocalImageSource(character.image_source); keys.add("image_source"); }
  exactKeys(character, keys, "character_binding");
  assertSafeText(character.character_name, "character_name", 64);
  assertHex(character.catalog_revision, "catalog_revision");
  if (JSON.stringify(character.required_capabilities) !== JSON.stringify(["ark_person", "ark_video_voice"]) || character.raw_asset_ids_in_job !== false) {
    throw new ArkBridgeError("INVALID_BINDING", "角色能力或脱敏契约无效");
  }
  assertHex(character.status_sha256, "character_binding.status_sha256");
  }
  if (dual && new Set(characterBindings(job).map(c=>c.status_path)).size !== 2) throw new ArkBridgeError("INVALID_BINDING","Status files must be distinct",409);
  exactKeys(job.policy_binding, POLICY_BINDING_KEYS, "policy_binding");
  if (job.policy_binding.path !== VIDEO_GENERATION_POLICY_PATH ||
      job.policy_binding.sha256 !== VIDEO_GENERATION_POLICY_SHA256 ||
      job.policy_binding.schema_version !== VIDEO_GENERATION_POLICY_SCHEMA_VERSION ||
      job.policy_binding.version !== VIDEO_GENERATION_POLICY_VERSION) {
    throw new ArkBridgeError("MACHINE_POLICY_BINDING", "job 未逐字绑定固定 machine policy path/SHA/schema/version", 409);
  }
  exactKeys(job.locked_dialogue, LOCKED_DIALOGUE_BINDING_KEYS, "locked_dialogue");
  assertHex(job.locked_dialogue.sha256, "locked_dialogue.sha256");
  exactKeys(job.prompt, new Set(["path", "sha256"]), "prompt");
  assertHex(job.prompt.sha256, "prompt.sha256");
  exactKeys(job.rights_attestation, new Set(["path", "sha256", "status"]), "rights_attestation");
  assertHex(job.rights_attestation.sha256, "rights_attestation.sha256");
  exactKeys(job.retry, new Set(["max_paid_submissions", "automatic_post_retry", "poll_get_retry", "reuse_successful_task"]), "retry");
  if (job.retry.max_paid_submissions !== SINGLE_SUBMISSION_RETRY.max_paid_submissions || job.retry.automatic_post_retry !== false || job.retry.poll_get_retry !== true || job.retry.reuse_successful_task !== true) {
    throw new ArkBridgeError("RETRY_POLICY", "UNKNOWN 可显式再次提交，禁止 POST 自动重试");
  }
  exactKeys(job.cost, new Set(["currency", "unit_price_per_million_tokens", "estimated_completion_tokens", "estimated_amount", "max_amount", "actual_by_usage", "approval_required"]), "cost");
  // New BYOK jobs carry no local pricing. Keep exact legacy values readable for original-job recovery.
  const directBilling = job.cost.unit_price_per_million_tokens === null && job.cost.estimated_completion_tokens === null && job.cost.estimated_amount === null;
  const legacyReference = job.cost.unit_price_per_million_tokens === selectedProfile.unit_price_per_million_tokens && job.cost.estimated_completion_tokens === selectedProfile.estimated_completion_tokens && job.cost.estimated_amount === selectedProfile.estimated_amount_cny;
  if (job.cost.currency !== "CNY" || (!directBilling && !legacyReference) || job.cost.max_amount !== selectedProfile.max_amount_cny || job.cost.actual_by_usage !== true || job.cost.approval_required !== true) {
    throw new ArkBridgeError("COST_CONTRACT", `费用契约与受治理 ${settings.model}/720p/${duration}s 规格不一致`);
  }
  exactKeys(job.approval, new Set(["status", "approval_id"]), "job.approval");
  if (job.approval.status !== "PENDING" || job.approval.approval_id !== null) throw new ArkBridgeError("MUTATED_JOB", "付费批准必须使用独立文件，不得改写 job");
  const serialized = JSON.stringify(job);
  if (SENSITIVE.test(serialized)) throw new ArkBridgeError("SENSITIVE_JOB", "job 不得包含凭据或原始 Asset ID");
}

class SubmissionLedger {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
    this.db.exec(`CREATE TABLE IF NOT EXISTS ark_submissions (
      approval_id TEXT PRIMARY KEY,
      nonce TEXT NOT NULL UNIQUE,
      job_id TEXT NOT NULL,
      job_digest TEXT NOT NULL,
      output_dir TEXT NOT NULL,
      state TEXT NOT NULL,
      task_id TEXT,
      http_status INTEGER,
      outcome_code TEXT,
      poll_lease_token TEXT,
      poll_lease_expires_at INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT`);
    const columns = new Set(this.db.prepare("PRAGMA table_info(ark_submissions)").all().map((entry) => entry.name));
    if (!["output_dir", "poll_lease_token", "poll_lease_expires_at"].every((name) => columns.has(name))) throw new ArkBridgeError("LEDGER_SCHEMA", "SQLite 状态库版本过旧，已安全停止", 500);
    if(!columns.has('sd_media'))this.db.exec('ALTER TABLE ark_submissions ADD COLUMN sd_media TEXT');
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ark_submissions_job_digest_uq ON ark_submissions(job_digest)");
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ark_submissions_output_dir_uq ON ark_submissions(output_dir)");
    // R69 / UR-12: historical budget tables of earlier builds are kept as they are; nothing reads or writes them.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ark_budget_admission_policy (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1), controller_id TEXT NOT NULL,
        authorization_sha256 TEXT NOT NULL, issued_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL,
        binding_sha256 TEXT NOT NULL, stage INTEGER NOT NULL CHECK(stage IN (0,1,2)), acceptance_sha256 TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ark_budget_admissions (
        operation_id TEXT PRIMARY KEY, stage INTEGER NOT NULL CHECK(stage IN (1,2)),
        estimated_cost_fen INTEGER NOT NULL, evidence_sha256 TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ark_budget_grants (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1), grant_id TEXT NOT NULL UNIQUE,
        cap_fen INTEGER NOT NULL CHECK(cap_fen > 0 AND cap_fen <= 10000),
        authorization_sha256 TEXT NOT NULL, source_id TEXT NOT NULL, registration_proof_sha256 TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('ACTIVE', 'REVOKED', 'BREACHED')),
        revocation_proof_sha256 TEXT, created_at_ms INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ark_budget_quotes (
        quote_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
        job_digest TEXT NOT NULL, max_cost_fen INTEGER NOT NULL CHECK(max_cost_fen > 0 AND max_cost_fen <= 10000),
        price_evidence_sha256 TEXT NOT NULL, operator_proof_sha256 TEXT NOT NULL,
        valid_until_ms INTEGER NOT NULL, UNIQUE(provider, job_digest)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ark_budget_reservations (
        operation_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, quote_id TEXT NOT NULL UNIQUE,
        provider TEXT NOT NULL, model TEXT NOT NULL, job_digest TEXT NOT NULL,
        max_cost_fen INTEGER NOT NULL CHECK(max_cost_fen > 0 AND max_cost_fen <= 10000),
        state TEXT NOT NULL CHECK(state IN ('RESERVED', 'UNCERTAIN', 'SETTLED')),
        actual_cost_fen INTEGER CHECK(actual_cost_fen >= 0 AND actual_cost_fen <= 1000000000),
        provider_task_id TEXT, billing_receipt_sha256 TEXT UNIQUE, settlement_proof_sha256 TEXT,
        dispatched_at_ms INTEGER, created_at_ms INTEGER NOT NULL,
        UNIQUE(provider, job_digest)
      ) STRICT;
    `);
  }

  conflict({ approvalId, nonce, jobDigest, outputDir }) {
    const existing = this.db.prepare("SELECT approval_id, nonce, job_digest, output_dir, state, task_id FROM ark_submissions WHERE approval_id = ? OR nonce = ? OR job_digest = ? OR output_dir = ?").get(approvalId, nonce, jobDigest, outputDir);
    if (!existing) return null;
    const code = existing.job_digest === jobDigest && existing.approval_id !== approvalId ? "JOB_ALREADY_CONSUMED" : existing.output_dir === outputDir && existing.approval_id !== approvalId ? "OUTPUT_ALREADY_CLAIMED" : "APPROVAL_ALREADY_CONSUMED";
    return { ...existing, code };
  }

  get(approvalId) {
    return this.db.prepare("SELECT approval_id, job_id, job_digest, output_dir, state, task_id, http_status, outcome_code, created_at, updated_at FROM ark_submissions WHERE approval_id = ?").get(approvalId);
  }

  close() {
    this.db.close();
  }
}

// Host bootstrap API, deliberately not a model tool or HTTP route. The callback
// must verify an authenticated operator handoff, not a flag in tool input or a
// fabricated DSH message. No production callback is supplied by this candidate.
// Optional Host-only observation. Observer failure never changes a business operation.
function createEffectObservers(captureSource) {
  const observers = new Set(), sourceInstanceId = randomUUID();
  let closed = false;
  const moduleHash = () => createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex');
  return {
    observe(callback) {
      if (typeof callback !== 'function') throw new TypeError('Effect observer must be a function');
      const row = { callback, sequence: 0, failed: false, active: !closed, installedAt: new Date().toISOString() };
      let readSource, moduleSha256, lastSource = { inventoryStatus: 'UNKNOWN', reason: 'ORIGINAL_SOURCE_UNAVAILABLE' };
      try { moduleSha256 = moduleHash(); readSource = captureSource(); lastSource = readSource(); } catch { row.failed = true; }
      observers.add(row);
      return Object.freeze({
        read() {
          try {
            if (!closed && row.active && readSource) lastSource = readSource();
            if (moduleHash() !== moduleSha256) row.failed = true;
          } catch { row.failed = true; }
          return { ...structuredClone(lastSource), active: row.active && !closed, failed: row.failed, sequence: row.sequence,
            sourceInstanceId, moduleSha256: moduleSha256 ?? null, installedAt: row.installedAt };
        },
        dispose() { row.active = false; observers.delete(row); }
      });
    },
    emit(makeEvent) {
      if (!observers.size) return;
      let event;
      try { event = makeEvent(); } catch { for (const row of observers) row.failed = true; return; }
      for (const row of [...observers]) {
        if (!row.active) continue;
        try {
          const result = row.callback(Object.freeze({ ...event, sourceInstanceId, sequence: ++row.sequence }));
          if (result?.then) { row.failed = true; Promise.resolve(result).catch(() => {}); }
        } catch { row.failed = true; }
      }
    },
    close() { closed = true; }
  };
}

async function openLedger(workspace, configuredPath) {
  const approvedRoot = resolve(workspace, "approved");
  await mkdir(approvedRoot, { recursive: true, mode: 0o700 });
  const approvedInfo = await lstat(approvedRoot);
  if (!approvedInfo.isDirectory() || approvedInfo.isSymbolicLink()) throw new ArkBridgeError("UNTRUSTED_PATH", "approved 目录不安全", 500);
  await chmod(approvedRoot, 0o700);
  let path = configuredPath ?? resolve(approvedRoot, ".ark-generation-consumption.sqlite");
  if (path !== ":memory:") {
    if (!isAbsolute(path)) throw new ArkBridgeError("LEDGER_PATH", "SQLite 状态库必须位于 workspace/approved", 500);
    const parent = await realpath(dirname(path)).catch(() => null);
    if (parent === null || !inside(approvedRoot, parent)) throw new ArkBridgeError("LEDGER_PATH", "SQLite 状态库必须位于 workspace/approved", 500);
    path = resolve(parent, basename(path));
  }
  if (path !== ":memory:") {
    try {
      const existing = await lstat(path);
      if (existing.isSymbolicLink() || !existing.isFile()) throw new ArkBridgeError("LEDGER_PATH", "SQLite 状态库必须是非链接常规文件", 500);
      const actual = await realpath(path);
      if (!inside(approvedRoot, actual)) throw new ArkBridgeError("LEDGER_PATH", "SQLite 状态库解析后超出 workspace/approved", 500);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  const ledger = new SubmissionLedger(path);
  if (path !== ":memory:") await chmod(path, 0o600);
  return ledger;
}

async function writeReceipt(outputDir, receipt, fileName = "ark-submission-receipt.json", assertCurrent) {
  if (!/^[a-z0-9][a-z0-9._-]{2,127}\.json$/.test(fileName)) throw new ArkBridgeError("RECEIPT_PATH", "回执文件名无效", 500);
  const destination = resolve(outputDir, fileName);
  const temp = resolve(outputDir, `.ark-receipt-${process.pid}-${randomUUID()}.tmp`);
  const step=async action=>{assertCurrent?.();const value=await action();assertCurrent?.();return value;};
  let owned;
  try {
    await step(()=>writeFile(temp, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx", flush:typeof assertCurrent==='function' }));
    if(assertCurrent)owned=lstatSync(temp);
    try {
      await step(()=>link(temp, destination));
    } catch (error) {
      if (error?.code === "EEXIST") throw new ArkBridgeError("RECEIPT_EXISTS", `${fileName}已存在，禁止覆盖`, 409);
      throw error;
    }
    await step(()=>chmod(destination, 0o600));
    return destination;
  } finally {
    if(!assertCurrent)await rm(temp, { force: true }).catch(() => {});
    else if(owned){
      const current=lstatSync(temp,{throwIfNoEntry:false});
      if(current?.isFile()&&!current.isSymbolicLink()&&current.dev===owned.dev&&current.ino===owned.ino)unlinkSync(temp);
    }
  }
}

async function confirmOutputClaim(workspace, outputDir, approval) {
  const claimPath = relativePosix(workspace, resolve(outputDir, "ark-output-claim.json"));
  const claim = (await readJsonFile(workspace, claimPath, "output_claim", outputDir)).value;
  exactKeys(claim, new Set(["schema_version", "approval_id", "job_id", "job_digest", "output_dir", "claimed_at", "immutable"]), "output_claim");
  parseTime(claim.claimed_at, "output_claim.claimed_at");
  if (claim.schema_version !== "ark-output-claim.v1" || claim.approval_id !== approval.approval_id || claim.job_id !== approval.job_id || claim.job_digest !== approval.job_digest || claim.output_dir !== approval.output_dir || claim.immutable !== true) {
    throw new ArkBridgeError("OUTPUT_CLAIM_DRIFT", "输出目录的不可变任务占位与批准不匹配", 409);
  }
}

async function writeOrConfirmReceipt(workspace, outputDir, receipt, fileName, assertCurrent) {
  assertCurrent?.();
  try {
    await writeReceipt(outputDir, receipt, fileName, assertCurrent);assertCurrent?.();
    return true;
  } catch (error) {
    assertCurrent?.();
    if (!(error instanceof ArkBridgeError) || error.code !== "RECEIPT_EXISTS") throw error;
    const existingPath = relativePosix(workspace, resolve(outputDir, fileName));
    const existing = (await readJsonFile(workspace, existingPath, "existing_receipt", outputDir)).value;assertCurrent?.();
    if (canonicalDigest(existing) !== canonicalDigest(receipt)) throw new ArkBridgeError("RECEIPT_CONFLICT", `${fileName}与当前任务终态冲突`, 409);
    return true;
  }
}

async function downloadMedia(options) {
  return downloadDurableMedia(options);
}

async function cleanupDownloads(downloads) {
  await Promise.all(downloads.filter(Boolean).map((item) => rm(item.temp, { force: true }).catch(() => {})));
}

async function commitDownloads(workspace, downloads, assertCurrent) {
  const committed = [];
  try {
    for (const item of downloads.filter(Boolean)) {
      assertCurrent?.();
      try {
        await link(item.temp, item.destination);
      } catch (error) {
        if (error?.code === "EEXIST") throw new ArkBridgeError("OUTPUT_CONFLICT", `${basename(item.destination)}已存在，不得覆盖`, 409);
        throw error;
      }
      committed.push(item.destination);
      assertCurrent?.();
      await chmod(item.destination, 0o600);
      const info = await lstat(item.destination);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== item.size || await digestFilePath(item.destination) !== item.sha256) {
        throw new ArkBridgeError("OUTPUT_COMMIT_FAILED", `${basename(item.destination)}原子提交后校验失败`, 409);
      }
      assertCurrent?.();
    }
    await cleanupDownloads(downloads);
    assertCurrent?.();
    return downloads.filter(Boolean).map((item) => ({
      path: relativePosix(workspace, item.destination),
      sha256: item.sha256,
      size_bytes: item.size,
      mime_type: item.mime_type,
      ...(Object.hasOwn(item, "response_mime_type") ? { response_mime_type: item.response_mime_type } : {})
    }));
  } catch (error) {
    await Promise.all(committed.map((path) => rm(path, { force: true }).catch(() => {})));
    await cleanupDownloads(downloads);
    if (error instanceof ArkBridgeError) throw error;
    throw new ArkBridgeError("OUTPUT_COMMIT_FAILED", "媒体文件无法原子提交", 409);
  }
}

function safeProviderField(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !CONTROL.test(value) && !SENSITIVE.test(value) ? value : "UNKNOWN";
}
function controlledProviderUsage(value) {
  if(!Number.isSafeInteger(value?.completion_tokens)||value.completion_tokens<0)return null;
  return {completion_tokens:value.completion_tokens,...(Number.isSafeInteger(value.total_tokens)&&value.total_tokens>=value.completion_tokens?{total_tokens:value.total_tokens}:{})};
}

export function generationProviderEvidence(approval, usage, providerResult = null, requestId = "UNKNOWN") {
  return {
    usage: usage ?? "UNKNOWN", usage_source: usage == null ? "UNKNOWN" : "ARK_TASK_QUERY_USAGE",
    request_id: safeProviderField(requestId), request_id_source: safeProviderField(requestId) === "UNKNOWN" ? "UNKNOWN" : "ARK_QUERY_RESPONSE_HEADER",
    api_model: safeProviderField(providerResult?.model), requested_model: approval.model,
    billing: "ARK_DIRECT", billing_notice: "方舟直接计费，费用请到方舟查看"
  };
}
// Retain the old import name for callers; it no longer computes or returns costs.
export { generationProviderEvidence as generationCostEvidence };

function completionReceipt({ approval, request, approvalDigest, taskId, state, at, lockedDialogueSha256, voiceCharacters, usage = null, providerEvidence = null, video = null, lastFrame = null, qc = null, outcomeCode = null }) {
  return {
    schema_version: request?'ark-generation-completion.v2':'ark-generation-completion.v1',
    ...(voiceCharacters ? {voice_characters:voiceCharacters} : {}),
    ...(request?{request_id:request.request_id}:{approval_id:approval.approval_id,approval_digest:approvalDigest}),
    job_id: (request??approval).job_id,
    job_digest: (request??approval).job_digest,
    locked_dialogue_sha256: lockedDialogueSha256,
    provider: "volcengine-ark",
    task_id: taskId,
    state,
    outcome_code: outcomeCode,
    checked_at: at,
    usage,
    provider_evidence: providerEvidence ?? generationProviderEvidence(request??approval, usage),
    video,
    last_frame: lastFrame,
    qc,
    paid_post_attempts: 1,
    automatic_post_retries: 0,
    cloud_hard_spend_cap_enforced: false,
    signed_urls_persisted: false,
    contains_credentials_or_asset_ids: false
  };
}

// Private Host record projection, never model arguments or a new source of state.
function resumeBinding(input) {
  exactKeys(input, new Set(["schemaVersion", "jobPath", "jobSha256", "jobDigest", "jobId", "version",
    "approvalPath", "approvalSha256", "approvalId", "taskId", "providerBinding"]), "resume_binding");
  if (input.schemaVersion !== 1 || !/^V[1-9][0-9]{0,3}$/.test(input.version)) throw new ArkBridgeError("RESUME_BINDING_INVALID", "续接记录版本无效", 409);
  if (typeof input.taskId !== "string" || !SAFE_ID.test(input.taskId) || input.taskId === "UNKNOWN") {
    throw new ArkBridgeError("RESUME_TASK_ID_REQUIRED", "不确定提交缺少已登记 task ID，禁止重建任务", 409);
  }
  for (const key of ["jobId", "approvalId"]) assertSafeId(input[key], key);
  for (const key of ["jobSha256", "jobDigest", "approvalSha256"]) assertHex(input[key], key);
  for (const key of ["jobPath", "approvalPath"]) {
    const value = input[key];
    if (typeof value !== "string" || !value || isAbsolute(value) || CONTROL.test(value) ||
        value.split(/[\\/]/u).some(part => !part || part === "." || part === "..")) {
      throw new ArkBridgeError("RESUME_BINDING_INVALID", "续接文件必须为原工作区内相对路径", 409);
    }
  }
  if (!input.approvalPath.startsWith("approved/")) throw new ArkBridgeError("RESUME_BINDING_INVALID", "批准文件必须位于 approved", 409);
  const providerBinding = validateArkProviderBinding(input.providerBinding, input.providerBinding?.model);
  return Object.freeze({ ...input, providerBinding });
}

export async function createArkExecutor({
  workspaceRoot,
  resolveCredential,
  resolveProviderBinding = null,
  captureModelVerification = null,
  assertEndpointModel = null,
  resolveVideoBinding,
  readCharacterCatalogFingerprint = null,
  assertCharacterAuthority = null,
  revalidateCharacterAuthority = null,
  resolveLocalReferenceImage = null,
  // R69 (E §2.4): the selected role's own portrait as stored, { roleId, catalogRevision, sha256, bytes }, for the identity
  // check of a fitted portrait at submit.
  readCharacterReferenceSource = null,
  fetchImpl = globalThis.fetch,
  ledgerPath,
  durableHost = null,
  requestTimeoutMs = 30_000,
  pollAttempts = 60,
  queryRetries = 3,
  mediaRetries = 2,
  pollLeaseMs = 5 * 60_000,
  sleep = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds)),
  probeVideo,
  decodeVideo,
  verifyImage,
  ffprobePath,
  ffprobeSha256,
  ffmpegPath,
  ffmpegSha256,
  now = () => Date.now()
}) {
  const workspace = await secureRoot(workspaceRoot);
  if (typeof resolveCredential !== "function" || typeof resolveVideoBinding !== "function" || typeof fetchImpl !== "function") throw new ArkBridgeError("EXECUTOR_CONFIG", "执行桥依赖不完整", 500);
  if (resolveProviderBinding !== null && typeof resolveProviderBinding !== "function") throw new ArkBridgeError("EXECUTOR_CONFIG", "Ark 配置身份解析未接线", 500);
  if (captureModelVerification !== null && typeof captureModelVerification !== "function") throw new ArkBridgeError("EXECUTOR_CONFIG", "模型验证回执接线无效", 500);
  if (assertCharacterAuthority !== null && typeof assertCharacterAuthority !== "function") throw new ArkBridgeError("EXECUTOR_CONFIG", "会员角色归属核验未接线", 500);
  if (revalidateCharacterAuthority !== null && typeof revalidateCharacterAuthority !== "function") throw new ArkBridgeError("EXECUTOR_CONFIG", "原任务归属复核未接线", 500);
  async function providerForJob(job,check=()=>assertCharacterAuthority?.(),validation) {
    check();
    const options=['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job?.schema_version)?{catalog:(validation??await generationValidation(check)).catalog}:undefined;
    const bound = Object.hasOwn(job, "provider_binding");
    const expected = bound ? validateArkProviderBinding(job.provider_binding, job.settings.model,options) : legacyProviderBinding(job.settings.model);
    if (resolveProviderBinding === null) {
      if (bound) throw new ArkBridgeError("PROVIDER_RESOLVER_REQUIRED", "已绑定的 Ark 任务缺少 Host 配置解析", 409);
      return expected;
    }
    let actual;
    try { actual = validateArkProviderBinding(await resolveProviderBinding(job), job.settings.model,options); }
    catch { throw new ArkBridgeError("PROVIDER_BINDING_UNAVAILABLE", "任务原 Ark 配置身份不可用", 409); }
    check();
    const semantic=({revision,...value})=>value;
    if (canonicalDigest(semantic(actual)) !== canonicalDigest(semantic(expected))) throw new ArkBridgeError("PROVIDER_BINDING_DRIFT", "任务原 Ark 配置身份已变化，禁止切换配置", 409);
    return expected;
  }
  async function credentialForProvider(binding) {
    let value;
    try { value = await resolveCredential(binding); }
    catch { throw new ArkBridgeError("CREDENTIAL_UNAVAILABLE", "任务原 Ark 配置凭据不可用", 409); }
    if (typeof value !== "string" || !value.trim() || CONTROL.test(value)) throw new ArkBridgeError("CREDENTIAL_UNAVAILABLE", "任务原 Ark 配置凭据不可用", 409);
    return value;
  }
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1_000 || requestTimeoutMs > 120_000) throw new ArkBridgeError("EXECUTOR_CONFIG", "requestTimeoutMs 必须在 1-120 秒之间", 500);
  if (!Number.isInteger(pollAttempts) || pollAttempts < 1 || pollAttempts > 180 || !Number.isInteger(queryRetries) || queryRetries < 0 || queryRetries > 5 || !Number.isInteger(mediaRetries) || mediaRetries < 0 || mediaRetries > 3 || !Number.isInteger(pollLeaseMs) || pollLeaseMs < 5 * 60_000 || pollLeaseMs > 30 * 60_000) throw new ArkBridgeError("EXECUTOR_CONFIG", "查询、租约与下载重试上限无效", 500);
  if (typeof sleep !== "function" || typeof now !== "function") throw new ArkBridgeError("EXECUTOR_CONFIG", "时钟与有界查询依赖不完整", 500);
  const customQc = [probeVideo, decodeVideo, verifyImage].every((entry) => typeof entry === "function");
  if (!customQc && [probeVideo, decodeVideo, verifyImage].some((entry) => entry !== undefined)) throw new ArkBridgeError("EXECUTOR_CONFIG", "自定义 QC 依赖必须完整注入", 500);
  const customQcFunctions = customQc ? { probeVideo, decodeVideo, verifyImage } : null;
  const ensureQc = async () => {
    if (customQcFunctions !== null) return customQcFunctions;
    const ffprobe = await validateExecutableTool(ffprobePath, ffprobeSha256, "ffprobePath");
    const ffmpeg = await validateExecutableTool(ffmpegPath, ffmpegSha256, "ffmpegPath");
    return {
      probeVideo: (path, signal) => defaultProbeVideo(ffprobe, path, signal),
      decodeVideo: (path, signal) => defaultDecodeVideo(ffmpeg, path, signal),
      verifyImage: (path, signal) => defaultVerifyImage(ffmpeg, path, signal)
    };
  };
  if(durableHost!==null && (['captureScope','captureAuthority','runCollection','registerCompletion','verifyRegistration','notify'].some(key=>typeof durableHost[key]!=='function')||
    typeof durableHost.collectMedia!=='function'&&typeof durableHost.resolveMediaHosts!=='function')) {
    throw new ArkBridgeError('DURABLE_HOST_REQUIRED','持久生成必须由既有 Host 服务接线',409);
  }
  const ledger = await openLedger(workspace, ledgerPath);
  const durableStore=durableHost===null?null:createDurableGenerationStore(ledger,{now,readRetryPolicy:readFrozenRetryPolicy});
  const captureOriginalScope=selector=>typeof durableHost.captureOwnerScope==='function'
    ?durableStore.originalScope(durableHost.captureOwnerScope(),selector):durableHost.captureScope();
  const assertOriginalScope=original=>{
    if(typeof durableHost.captureOwnerScope!=='function')return;
    const restored=durableHost.captureScope();
    if(['ownerKey','providerKey','accountKey','recoveryScope'].some(key=>restored[key]!==original[key]))
      throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原持久范围与恢复的私有绑定不一致',409);
    restored.assertCurrent();original.assertCurrent?.();
  };
  const originalCollectionRecord=record=>{
    const scope=captureOriginalScope({durableJobId:record.durableJobId});
    const prepared=durableStore.preparationSource(scope,{durableJobId:record.durableJobId});
    return {...record,binding:{...record.binding,sourceRoot:prepared?.hostBinding?.sourceRoot??record.sourceRoot??workspace}};
  };
  const deliveryContexts=new AsyncLocalStorage();
  const stoppedMediaWriters=new Set();
  const queuedDurableJobs=new Map();
  let durableClosed=false,closePromise;
  let durableCollector=null,admissionsDrain=null;
  const pendingDispatches=new Map(),admissionDispatches=new Map(),confirmationOperations=new Set(),durableAbort=new AbortController();
  const effectIdentity = record => ({ ownerKey: record.ownerKey ?? null, sessionId: record.binding?.sessionId ?? null,
    requestId: record.requestId ?? record.approvalId ?? null, durableJobId: record.durableJobId ?? null,
    intentId: record.requestIntent?.source?.humanMessageId ?? null, providerTaskId: record.taskId ?? null });
  const effects = createEffectObservers(() => {
    // Capture the original owner capability once; replacement owners never rebind this observer.
    const owner = durableHost?.captureOwnerScope?.();
    const read = () => {
      if (!owner || !durableStore) return { inventoryStatus: 'UNKNOWN', ownerKey: null,
        reason: 'ORIGINAL_OWNER_INVENTORY_UNAVAILABLE', coverage: { providerSubmissions: { status: 'UNKNOWN' },
          charges: { status: 'UNKNOWN', reason: 'AUTHORITATIVE_MEDIA_SETTLEMENT_COVERAGE_UNAVAILABLE' } } };
      owner.assertCurrent();
      const rows = durableStore.listOriginal(owner);
      // Legacy records lack a trustworthy session/owner mapping. Do not assign them to the current probe.
      const unbound = ledger.db.prepare('SELECT approval_id FROM ark_submissions WHERE sd_id IS NULL').all();
      const pendingOperations = confirmationOperations.size + admissionDispatches.size;
      const complete = rows.length <= 200 && unbound.length === 0 && pendingOperations === 0;
      const entries = rows.slice(0, 200).map(record => ({ ...effectIdentity(record), phase: record.phase,
        sendFact: record.sendFact, billing: 'UNKNOWN' }));
      owner.assertCurrent();
      return { inventoryStatus: complete ? 'KNOWN' : 'UNKNOWN', ownerKey: owner.ownerKey,
        sourceEpoch: owner.recoveryScope, initialInventoryComplete: complete, pendingOperations,
        pending: entries.filter(row => !['DELIVERED','FAILED','QC_FAILED','CANCELLED'].includes(row.phase)),
        unreconciled: entries.filter(row => row.sendFact !== 'NOT_SENT'),
        unboundRequestIds: unbound.slice(0, 200).map(row => row.approval_id),
        reason: complete ? null : 'UNBOUND_TRUNCATED_OR_ACTIVE_ORIGINAL_INVENTORY',
        coverage: { providerSubmissions: { status: complete ? 'KNOWN' : 'UNKNOWN', source: 'Ark.CreatePOST' },
          charges: { status: 'UNKNOWN', reason: 'AUTHORITATIVE_MEDIA_SETTLEMENT_COVERAGE_UNAVAILABLE' } },
        legacySettlement: null };
    };
    const initial = read();
    return () => ({ ...read(), initialPending: initial.pending ?? null, initialUnreconciled: initial.unreconciled ?? null,
      initialInventoryComplete: initial.initialInventoryComplete === true });
  });
  // R69 (C §4.2 v1.2, D §2): the status the card reads carries chat D's CostJob, derived from the same status and the
  // frozen job's model and spec. Never an amount (owner O12-A). A job file that cannot be read leaves `cost` out.
  function statusWithCost(scope,durableJobId,status){
    let facts;
    try{facts=durableStore.costFacts(scope,durableJobId);}catch{return status;}
    if(!facts)return status;
    try{
      const pin=pinDeliveryFile(facts.jobPath,'job',facts.jobSha256),job=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'job'),'job'),s=job.settings??{};
      return Object.freeze({...status,cost:projectCostJob({status,quote:{model:s.model,spec:{resolution:s.resolution,ratio:s.ratio,durationSeconds:s.duration_seconds}},
        resubmissions:facts.resubmissions})});
    }catch{return status;}
  }
  function trackConfirmation(pending) {
    confirmationOperations.add(pending);pending.then(()=>confirmationOperations.delete(pending),()=>confirmationOperations.delete(pending));return pending;
  }
  async function captureQueuePolicy(scope,control={}) {
    const check=()=>{scope.assertCurrent();control.signal?.throwIfAborted();control.assertCurrent?.();};
    check();
    const captured=durableHost.captureQueuePolicy?await durableHost.captureQueuePolicy(scope,{...control,assertCurrent:check}):
      {configured:durableHost.configured??2,verifiedLimit:durableHost.verifiedLimit??null,check,assertCurrent:async()=>check()};
    check();effectiveConcurrency(captured?.configured,captured?.verifiedLimit);
    if(typeof captured.check!=='function'||typeof captured.assertCurrent!=='function')throw new ArkBridgeError('QUEUE_POLICY_UNAVAILABLE','并发设置缺少当前归属',409);
    const checked=()=>{check();const value=captured.check();if(value===false||value?.then){value?.catch?.(()=>{});throw new ArkBridgeError('QUEUE_POLICY_CHANGED','并发设置已变化',409);}};
    checked();await captured.assertCurrent();checked();
    return {...captured,check:checked};
  }
  function drainAdmissions() {
    if(durableClosed||admissionsDrain)return;
    admissionsDrain=trackConfirmation(runAdmissions());
    void admissionsDrain.finally(()=>{admissionsDrain=null;}).catch(()=>{});
  }
  async function runAdmissions() {
    // Reuse the Host collector timer so a lost progress notification cannot stall the queue.
    for(const id of pendingDispatches.keys()) {
      try{await dispatchOriginal(id);}catch{/* Original state records suspension; other original jobs remain eligible. */}
    }
    if(durableClosed)return;
    const owner=durableHost.captureOwnerScope?.(),scope=owner?null:durableHost.captureScope();
    for(const row of owner?durableStore.listOriginal(owner):durableStore.list(scope)) {
      if(row.phase==='QUEUED'&&row.requestIntent&&!pendingDispatches.has(row.durableJobId)){
        try{await dispatchOriginal(row.durableJobId);}catch{/* Keep original durable facts for the next ordinary recovery. */}
      }
    }
    // The watchdog only reads and annotates; a failure there never blocks dispatch.
    if(!durableClosed){try{await queueWatchdog(owner,scope);}catch{/* next drain */}}
  }
  // C-9 SD-11 watchdog: every QUEUED job still unsent after this drain gets a stored, visible reason. A job queued for
  // more than 2 minutes while capacity is free is QUEUE_BLOCKED:<predicate> on the card and in task_status; waiting
  // for capacity shows its position and the jobs holding it. Read-only towards the provider; never sends.
  async function queueWatchdog(owner,selected) {
    for(const row of owner?durableStore.listOriginal(owner):durableStore.list(selected)) {
      if(row.phase!=='QUEUED'||row.sendFact!=='NOT_SENT'||durableClosed)continue;
      try{
        const scope=owner?durableStore.originalScope(owner,{durableJobId:row.durableJobId}):selected;
        let capacity,policyError=null;
        try{const queue=await captureQueuePolicy(scope,{signal:durableAbort.signal});capacity=effectiveConcurrency(queue.configured,queue.verifiedLimit);}
        catch(error){policyError=/^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code??'')?error.code:'QUEUE_POLICY_UNAVAILABLE';capacity=1;}
        if(durableClosed)return;
        const d=durableStore.queueDiagnosis(scope,row.durableJobId,{capacity});
        if(!d)continue;
        // The member's queue setting cannot be read: nothing can be sent, and that is said, not hidden.
        const verdict=policyError?watchdogVerdict({...d,reason:'QUEUE_POLICY_UNAVAILABLE',lastError:policyError,capacityFree:true}):watchdogVerdict(d);
        durableStore.noteQueue(scope,row.durableJobId,verdict);
      }catch{/* A revoked owner or a concurrent transition: the next drain looks again. */}
    }
  }
  async function generationValidation(check=()=>assertCharacterAuthority?.()) {
    check();
    const contracts=await durableHost?.readContracts?.();check();
    return {catalog:contracts?.catalog,policySha256:contracts?.policy?.sha256,docsSha256:contracts?.index?.sha256,now:now()};
  }
  function persistPreparation(input,verify) {
    if(typeof verify!=='function'||typeof durableHost.capturePreparation!=='function')throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','原作品准备归属未接线',409);
    const scope=durableHost.captureScope(),captured=durableHost.capturePreparation();
    const check=()=>{scope.assertCurrent();captured.assertCurrent();const value=verify();
      if(value?.then){Promise.resolve(value).catch(()=>{});throw new ArkBridgeError('PREPARE_CURRENT_BINDING_REQUIRED','准备归属核验必须同步完成',409);}
      if(value===false)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原准备归属已失效',409);};check();
    const b=captured.binding,s=input.snapshot;
    if(b.task?.sessionId!==input.sessionId||b.task.taskId!==s.job_id||'V'+b.version!==s.job_version||s.owner_id!==scope.ownerKey||
      canonicalDigest(s)!==input.preparationSha256||canonicalDigest(b.providerBinding)!==scope.providerKey)
      throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','准备记录不属于原作品与配置',409);
    const pin=pinDeliveryFile(input.descriptorPath,'preparation',input.descriptorSha256),descriptor=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'preparation'),'preparation');
    if(descriptor.session_id!==input.sessionId||canonicalDigest(descriptor.job?.preparation)!==input.preparationSha256)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','准备快照不一致',409);
    const original={sourceRoot:input.sourceRoot,sessionId:input.sessionId,taskId:s.job_id,version:s.job_version,
      workId:b.workId,reservationId:b.reservationId,operationId:b.operationId};
    const hostBinding={...original,jobPath:input.jobPath??null,jobSha256:input.jobSha256??null};
    const old=durableStore.preparationSource(scope,{descriptorPath:input.descriptorPath});
    const current=()=>{check();pin.check();};current();
    if(input.step==='PREPARED_OFFLINE'&&s.schema_version!=='ark-preparation.v2'){
      const jobPin=pinDeliveryFile(input.jobPath,'job',input.jobSha256),job=parseJsonNoDuplicates(decodeUtf8(jobPin.bytes,'job'),'job');
      if(canonicalDigest(job.preparation)!==input.preparationSha256||job.rights_attestation?.sha256!==input.rightsSha256)
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','冻结任务与准备记录不一致',409);
      const finalCheck=()=>{current();jobPin.check();};
      if(!old||canonicalDigest(original)!==canonicalDigest(Object.fromEntries(Object.keys(original).map(k=>[k,old.hostBinding?.[k]])))||
        old.input.preparationSha256!==input.preparationSha256||old.input.descriptorSha256!==input.descriptorSha256)
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','冻结任务缺少原持久准备',409);
      if(old.input.step==='PREPARED_OFFLINE'){
        if(canonicalDigest(old.hostBinding)!==canonicalDigest(hostBinding)||old.input.rightsSha256!==input.rightsSha256)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','已冻结任务不允许替换',409);
        finalCheck();return {durableJobId:old.durableJobId,revision:old.revision};
      }
      return durableStore.advancePreparation(scope,old.input.preparationId,old.revision,{step:input.step,rightsSha256:input.rightsSha256},finalCheck,hostBinding);
    }
    if(old&&canonicalDigest(old.hostBinding)!==canonicalDigest(hostBinding))throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原准备来源已变化',409);
    const durableJobId=old?.durableJobId??'prep-'+randomUUID();
    const saved=durableStore.savePreparation(scope,{preparationId:durableJobId,durableJobId,sessionId:input.sessionId,taskId:s.job_id,version:b.version,
      descriptorPath:input.descriptorPath,descriptorSha256:input.descriptorSha256,inputSha256:s.input_sha256,policySha256:s.policy_sha256??null,catalogSha256:s.catalog_sha256??null,
      rolesSha256:s.characters_sha256,rightsSha256:input.rightsSha256??null,step:input.step,workId:b.workId,snapshot:s,preparationSha256:input.preparationSha256},current,hostBinding);
    return {durableJobId:saved.durableJobId,revision:saved.revision};
  }
  // R69 / UR-15 + UR-16 (chat E §2.4): a fitted portrait is sent from the freeze folder (its sha256 is the job's
  // reference_sha256), never re-fitted; identity: the selected role's own portrait still hashes to source_sha256, at the
  // plan's role and catalog revision. The submit-time contract check stays (the fitted file is always a PNG in range).
  async function readFittedReferenceImage(files,c){
    const fitted=files.fittedRoleImages?.get(c.character_id);
    if(!fitted||fitted.sha256!==c.image.reference_sha256||fitted.item.source?.sha256!==c.image.source_sha256)
      throw new ArkBridgeError('CHARACTER_DRIFT','角色参考图适配记录与冻结任务不一致',409);
    if(typeof readCharacterReferenceSource!=='function')throw new ArkBridgeError('LOCAL_REFERENCE_UNAVAILABLE','Host 角色参考图读取器未接线',409);
    let source;
    try{source=await readCharacterReferenceSource(c.character_name,c.catalog_revision);}
    catch{throw new ArkBridgeError('LOCAL_REFERENCE_UNAVAILABLE','Host 角色参考图读取失败',409);}
    if(source?.roleId!==c.character_id||source.catalogRevision!==c.catalog_revision||!Buffer.isBuffer(source.bytes)||fileDigest(source.bytes)!==c.image.source_sha256)
      throw new ArkBridgeError('CHARACTER_DRIFT','角色参考图不是所选角色自己的文件',409);
    return validateLocalReferenceImage({characterName:c.character_name,catalogRevision:c.catalog_revision,sha256:fitted.sha256,mimeType:'image/png',
      size:fitted.bytes.length,bytes:fitted.bytes},c.character_name,c.catalog_revision);
  }
  async function v6Files(jobPin,check,{forDispatch=false}={}) {
    const validation=await generationValidation(check);check();jobPin.check();
    const job=parseJsonNoDuplicates(decodeUtf8(jobPin.bytes,'job'),'job');validateJob(job,{...validation,forDispatch});
    const pins=[jobPin],dir=dirname(jobPin.actual);
    const read=(descriptor,label)=>{
      const pin=pinDeliveryFile(resolve(dir,descriptor.path),label,descriptor.sha256);pins.push(pin);return pin;
    };
    const prompt=read(job.prompt,'prompt');
    // R69 (E §2.4): a fitted role portrait is a frozen file of this job, pinned like the prompt (sha256 from media_fit).
    const fittedRoleImages=new Map();
    for(const item of job.media_fit?.items??[]){
      if(typeof item?.subject!=='string'||!item.subject.startsWith('character:')||item.omitted||!item.fitted)continue;
      const pin=read({path:item.fitted.path,sha256:item.fitted.sha256},'character-image');
      fittedRoleImages.set(item.subject.slice('character:'.length),{bytes:pin.bytes,sha256:pin.sha256,item});
    }
    const locked=job.locked_dialogue?read(job.locked_dialogue,'dialogue'):null;
    const dialogue=locked?parseJsonNoDuplicates(decodeUtf8(locked.bytes,'dialogue'),'dialogue'):null;
    validatePromptV6(decodeUtf8(prompt.bytes,'prompt'),dialogue,job,validation);
    const current=()=>{check();for(const pin of pins)pin.check();};current();
    return {job,validation,prompt:decodeUtf8(prompt.bytes,'prompt'),lockedDialogueBytes:locked?.bytes??null,rights:null,check:current,fittedRoleImages,
      references:pins.map(pin=>({path:pin.actual,sha256:pin.sha256}))};
  }
  async function readCharacterStatuses(job,jobDir) {
    const files=[];
    for (const character of characterBindings(job)) {
      const file=await readHashedReference(workspace,jobDir,{path:character.status_path,sha256:character.status_sha256},"character_status");
      const status=file.value;
      exactKeys(status,new Set(["schema_version","captured_at","catalog_revision","character_name","person_configured","ark_human_voice_configured","video_ready","credential_configured"]),"character_status");
      // Timestamp records the frozen baseline; it does not expire character bindings.
      parseTime(status.captured_at,"character_status.captured_at");
      if (status.schema_version!=="baishang-character-status.v1" || status.catalog_revision!==character.catalog_revision || status.character_name!==character.character_name || status.person_configured!==true || status.ark_human_voice_configured!==true || status.video_ready!==true || status.credential_configured!==true || SENSITIVE.test(JSON.stringify(status))) throw new ArkBridgeError("CHARACTER_DRIFT","Character snapshot mismatch",409);
      files.push(file);
    }
    return files;
  }
  function characterCatalogFingerprint() {
    let value;
    try { value=readCharacterCatalogFingerprint?.(); }
    catch { throw new ArkBridgeError("CHARACTER_CATALOG_UNAVAILABLE","角色库身份无法安全核验",409); }
    if (typeof value!=="string" || !HEX64.test(value)) throw new ArkBridgeError("CHARACTER_CATALOG_UNAVAILABLE","缺少 Host 同步角色库身份核验",409);
    return value;
  }
  function assertCharacterCatalogUnchanged(expected) {
    assertCharacterAuthority?.();
    if (characterCatalogFingerprint()!==expected) throw new ArkBridgeError("CHARACTER_DRIFT","角色库在生成提交前发生变化",409);
  }
  async function resolveCharacters(job,signal,providerBinding) {
    const bindings=[];
    for (const character of characterBindings(job)) {
      signal?.throwIfAborted();
      const binding=await resolveVideoBinding(character.character_name,character.catalog_revision,providerBinding);
      signal?.throwIfAborted();
      const v6=['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job.schema_version);
      if (!isRecord(binding) || binding.catalogRevision!==character.catalog_revision || binding.characterName!==character.character_name ||
        (v6?binding.characterId!==character.character_id||character.image.kind==='ark_person'&&!SAFE_ASSET_ID.test(binding.personAssetId)||character.uses_voice&&!SAFE_ASSET_ID.test(binding.voiceAssetId):!SAFE_ASSET_ID.test(binding.personAssetId)||!SAFE_ASSET_ID.test(binding.voiceAssetId))) throw new ArkBridgeError("INVALID_BINDING","Character binding drift",409);
      bindings.push(binding);
    }
    return bindings;
  }
  async function resolveSecondaryImage(job,signal) {
    const character=characterBindings(job)[1];
    if (!character?.image_source) return null;
    signal?.throwIfAborted();
    const image=await readLocalReferenceImage(resolveLocalReferenceImage,character.character_name,character.catalog_revision,character.image_source);
    signal?.throwIfAborted();
    return image;
  }
  let executeTail = Promise.resolve();
  // Registration requires a live collector lease. Delivered artifacts reopen
  // their immutable original binding read-only, without creating a new lease.
  function pinDeliveryFile(raw,label,expectedSha256=null) {
    if(typeof raw!=='string'||!raw||raw.includes('\0'))throw new ArkBridgeError('DELIVERY_FILE_DRIFT',label+'路径无效',409);
    const actual=resolve(workspace,raw);
    const read=()=>{
      const st=lstatSync(realpathSync(actual));
      if(!st.isFile())throw new ArkBridgeError('DELIVERY_FILE_DRIFT',label+'不是常规文件',409);
      return readFileSync(actual);
    };
    let bytes;
    try{bytes=read();}catch(error){if(error instanceof ArkBridgeError)throw error;throw new ArkBridgeError('DELIVERY_FILE_DRIFT',label+'无法读取',409);}
    const sha256=fileDigest(bytes);
    if(expectedSha256!==null&&sha256!==expectedSha256)throw new ArkBridgeError('DELIVERY_FILE_DRIFT',label+'内容已变化',409);
    const check=()=>{if(fileDigest(read())!==sha256)throw new ArkBridgeError('DELIVERY_FILE_DRIFT',label+'内容已变化',409);};
    return {actual,bytes,sha256,check};
  }
  // Use the original frozen job, not mutable UI/config policy, before each Create claim and dispatch intent.
  function readFrozenRetryPolicy(record) {
    const pin=pinDeliveryFile(record.binding.jobPath,'job',record.binding.jobSha256);
    const job=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'job'),'job');
    if(job.job_id!==record.jobId||job.version!==record.binding.version||canonicalDigest(job)!==record.jobDigest)
      throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原任务身份与冻结文件不一致',409);
    pin.check();return job.retry;
  }
  function sameDeliveryFacts(current,original) {
    return ['durableJobId','approvalId','requestId','jobId','jobDigest','taskId','outputDir',
      'ownerKey','providerKey','accountKey','recoveryScope'].every(key=>current[key]===original[key])&&
      ['requestIntent','binding','delivery'].every(key=>canonicalDigest(current[key])===canonicalDigest(original[key]));
  }
  async function captureDurableDelivery(durableJobId,{signal,assertCurrent:callerCurrent}={}) {
    // Only the actual registration call inherits its writer lease. A concurrent
    // public reader captures original durable facts, never another call's token.
    const context=deliveryContexts.getStore();
    if(context){
      if(context.durableJobId!==durableJobId)throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','登记请求不是当前收集任务',409);
      return captureDeliveryContext(context,{signal,callerCurrent});
    }
    if(!durableStore||durableClosed)throw new ArkBridgeError('DELIVERY_CAPTURE_UNAVAILABLE','原任务交付服务不可用',409);
    const scope=captureOriginalScope({durableJobId}),original=durableStore.get(scope,durableJobId);
    const retained=original.phase==='COLLECTION_STOPPED'&&original.resumePhase==='DELIVERY_PENDING'&&original.delivery;
    if(!retained&&!['DELIVERED','DELIVERY_PENDING'].includes(original.phase))throw new ArkBridgeError('DELIVERY_CAPTURE_UNAVAILABLE','原任务尚未处于有效登记租约',409);
    const phases=retained?['COLLECTION_STOPPED']:original.phase==='DELIVERY_PENDING'?['DELIVERY_PENDING','DELIVERED']:['DELIVERED'];
    const control={signal,assertCurrent(){
      signal?.throwIfAborted();
      if(durableClosed)throw new ArkBridgeError('DELIVERY_CAPTURE_UNAVAILABLE','原交付服务已关闭',409);
      scope.assertCurrent();const current=durableStore.get(scope,durableJobId);
      if(!phases.includes(current.phase)||!sameDeliveryFacts(current,original))throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','原已交付记录已变化',409);
      return current;
    }};
    return durableHost.runCollection(originalCollectionRecord(original),control,async()=>captureDeliveryContext({control,
      checkCharacter:durableHost.captureAuthority(),
      revalidateCharacter:durableHost.captureRevalidation?.()??revalidateCharacterAuthority},{signal,callerCurrent,readOnly:true}));
  }
  async function captureDeliveryContext(context,{signal,callerCurrent,readOnly=false}) {
    const {control,checkCharacter,revalidateCharacter}=context;
    const initial=control.assertCurrent();
    const retained=readOnly&&initial.phase==='COLLECTION_STOPPED'&&initial.resumePhase==='DELIVERY_PENDING';
    if(!retained&&!['DELIVERY_PENDING','DELIVERED'].includes(initial.phase)||!initial.delivery)throw new ArkBridgeError('DELIVERY_CAPTURE_UNAVAILABLE','原任务尚无持久 QC 交付证据',409);
    const pins=[];
    let value,valueDigest;
    const check=()=>{
      signal?.throwIfAborted();control.signal?.throwIfAborted();
      const current=control.assertCurrent();checkCharacter();
      const completed=readOnly&&initial.phase==='DELIVERY_PENDING'&&current.phase==='DELIVERED';
      if(current.phase!==initial.phase&&!completed||!sameDeliveryFacts(current,initial))
        throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','原登记绑定已变化',409);
      for(const pin of pins)pin.check();
      if(value&&canonicalDigest(value)!==valueDigest)throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','交付回执视图已变化',409);
    };
    const assertCurrent=async()=>{
      check();await callerCurrent?.();check();await revalidateCharacter?.();check();
    };
    await assertCurrent();
    const ordinary=initial.requestIntent!==null;
    pins.push(pinDeliveryFile(initial.binding.jobPath,'job',initial.binding.jobSha256));
    if(!ordinary)pins.push(pinDeliveryFile(initial.binding.approvalPath,'approval',initial.binding.approvalSha256));
    const job=parseJsonNoDuplicates(decodeUtf8(pins[0].bytes,'job'),'job');
    if(job.job_id!==initial.jobId||job.version!==initial.binding.version||canonicalDigest(job)!==initial.jobDigest)
      throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','交付不属于原任务',409);
    const output=resolve(workspace,initial.outputDir);
    const claimPin=pinDeliveryFile(resolve(output,'ark-output-claim.json'),'output claim');pins.push(claimPin);
    const claim=parseJsonNoDuplicates(decodeUtf8(claimPin.bytes,'output_claim'),'output_claim');
    if(!originalClaimMatches(claim,initial))
      throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','原输出请求不一致',409);
    const receiptPin=pinDeliveryFile(relativePosix(workspace,resolve(output,'ark-completion-receipt.json')),'completion receipt',initial.delivery.receiptSha256,output);
    pins.push(receiptPin);value=parseJsonNoDuplicates(decodeUtf8(receiptPin.bytes,'completion_receipt'),'completion_receipt');valueDigest=canonicalDigest(value);
    if(value.schema_version!==(ordinary?'ark-generation-completion.v2':'ark-generation-completion.v1')||value.provider!=='volcengine-ark'||value.state!=='SUCCEEDED'||
      value.qc?.passed!==true||value.qc.probe_passed!==true||value.qc.complete_decode_passed!==true||value.qc.errors?.length!==0||
      value.last_frame&&value.qc.last_frame_decode_passed!==true||
      (ordinary?value.request_id!==initial.requestId:value.approval_id!==initial.approvalId||value.approval_digest!==initial.binding.approvalSha256)||
      value.job_id!==initial.jobId||value.job_digest!==initial.jobDigest||value.task_id!==initial.taskId||
      value.video?.sha256!==initial.delivery.artifactSha256||value.video?.size_bytes!==initial.delivery.bytes) {
      throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','实际回执未命中原持久 QC 证据',409);
    }
    const expected=[value.video,value.last_frame].filter(Boolean);
    const verified=new Map();
    function verifyArtifact(bound) {
      check();const path=resolve(workspace,bound.path),fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK);
      try {
        const before=fstatSync(fd,{bigint:true});
        if(!before.isFile()||before.size!==BigInt(bound.size_bytes))throw new ArkBridgeError('DELIVERY_FILE_DRIFT','产物不是预期常规文件',409);
        const actual=realpathSync(path),previous=verified.get(path);
        const facts=['dev','ino','size','mtimeNs','ctimeNs'];
        // Metadata only invalidates this content cache; changed metadata is not a product gate.
        if(!previous||previous.actual!==actual||facts.some(k=>previous.stat[k]!==before[k])) {
          const hash=createHash('sha256'),buffer=Buffer.alloc(1024*1024);let length;
          while((length=readSync(fd,buffer,0,buffer.length,null))!==0){check();hash.update(buffer.subarray(0,length));}
          if(hash.digest('hex')!==bound.sha256)throw new ArkBridgeError('DELIVERY_FILE_DRIFT','产物摘要已变化',409);
          const after=fstatSync(fd,{bigint:true});
          if(facts.some(k=>before[k]!==after[k])||realpathSync(path)!==actual)throw new ArkBridgeError('DELIVERY_FILE_DRIFT','读取过程中产物已变化',409);
          verified.set(path,{bound,actual,stat:after});
        }
        const named=lstatSync(realpathSync(path),{bigint:true});
        if(named.dev!==before.dev||named.ino!==before.ino)throw new ArkBridgeError('DELIVERY_FILE_DRIFT','读取过程中产物已替换',409);
      }finally{closeSync(fd);}
      check();
    }
    async function assertFiles(files=expected) {
      await assertCurrent();
      if(!Array.isArray(files)||files.length<1||files.length>expected.length)throw new ArkBridgeError('DELIVERY_FILE_DRIFT','交付文件集合不一致',409);
      const seen=new Set();
      for(const file of files) {
        const bound=expected.find(item=>item.sha256===file.sha256&&realpathSync(resolve(workspace,item.path))===realpathSync(resolve(workspace,file.path)));
        if(!bound||seen.has(bound.path))throw new ArkBridgeError('DELIVERY_FILE_DRIFT','文件不是原登记产物',409);
        seen.add(bound.path);assertHex(bound.sha256,'artifact.sha256');
        if(!Number.isSafeInteger(bound.size_bytes)||bound.size_bytes<1)throw new ArkBridgeError('DELIVERY_FILE_DRIFT','文件大小无效',409);
        verifyArtifact(bound);await assertCurrent();
      }
    }
    await assertFiles();
    const currentCheck=()=>{check();for(const {bound} of verified.values())verifyArtifact(bound);};
    currentCheck();
    return Object.freeze({record:Object.freeze({...initial,outputDir:output,outputClaimSha256:claimPin.sha256}),
      receipt:Object.freeze({receiptPath:relativePosix(workspace,receiptPin.actual),receiptSha256:receiptPin.sha256,value}),
      check:currentCheck,assertCurrent:async()=>{currentCheck();await assertCurrent();currentCheck();},assertFiles});
  }


  async function collectDurableMedia(record,context,control) {
    const {job,approval,request,provider,output}=context;
    const check=()=>{control.signal.throwIfAborted();control.assertCurrent();};
    const checked=async operation=>{check();const value=await operation();check();return value;};
    const allowedHosts=await checked(()=>durableHost.resolveMediaHosts(job,provider));
    if(control.current().phase==='GENERATING')await checked(()=>control.checkpoint('DOWNLOADING'));
    const files=[],errors=[],warnings=[];
    let result=context.result;
    const writerKey=progress=>canonicalDigest({jobId:record.durableJobId,temp:progress.partPath??progress.temp,identity:progress.identity});
    async function downloadResource(resourceId,fileName,signal,optional=false){
      const rawUrl=mediaResultUrl(result,record.taskId,resourceId);
      if(rawUrl===null)return null;
      const previous=control.current().media.resources[resourceId];
      let resume=previous;
      if(previous){
        const stopped=stoppedMediaWriters.has(writerKey(previous))||
          (typeof durableHost.verifyMediaWriterStopped==='function'&&await checked(()=>durableHost.verifyMediaWriterStopped(record,previous))===true);
        if(stopped)resume={...previous,writerStopped:true};
      }
      const item=await checked(()=>downloadDurableMedia({rawUrl,outputDir:output,fileName,kind:resourceId,
        allowedHosts,signal,assertCurrent:control.assertCurrent,heartbeat:control.heartbeat,now,sleep,
        // The durable collector owns the bounded recovery round. No nested retry
        // may hide another failed transfer or outlive its stop decision.
        retries:0,...(durableHost.mediaFetch?{fetchImpl:durableHost.mediaFetch}:{}),
        collection:{taskId:record.taskId,resourceId,deadlineAt:control.current().deadlineAt,resume,
          checkpoint:state=>control.saveDownloadProgress(state),
          refreshUrl:async()=>{result=await checked(context.refreshResult);return mediaResultUrl(result,record.taskId,resourceId);}}}));
      stoppedMediaWriters.add(writerKey(item.progress));return item;
    }
    files.push(await downloadResource('video','generated.'+(job.settings.output_format??'mp4'),control.signal));
    if(control.current().phase==='DOWNLOADING')await checked(()=>control.checkpoint('QC'));
    const qcFunctions=await checked(ensureQc),duration=Number(result.duration);
    if(result.resolution!==job.settings.resolution||(job.settings.ratio!=='adaptive'&&result.ratio!==job.settings.ratio)||
      !Number.isFinite(duration)||(job.settings.duration_seconds!==-1&&duration!==job.settings.duration_seconds))
      warnings.push('PROVIDER_METADATA_DIFFERENCE');
    let probe,probePassed=false,decodePassed=false,framePassed=false,optionalDone=false,optionalError=null;
    const optionalAbort=new AbortController(),optionalSignal=AbortSignal.any([control.signal,optionalAbort.signal]);
    // Optional work shares the main-QC window. It cannot extend main delivery.
    const optional=Promise.resolve().then(async()=>{
      const item=await downloadResource('last_frame','last-frame.png',optionalSignal,true);
      if(!item){warnings.push('LAST_FRAME_UNAVAILABLE');return null;}
      await verifyDownload(item,control.assertCurrent,optionalSignal);
      await qcFunctions.verifyImage(item.temp,optionalSignal);
      await verifyDownload(item,control.assertCurrent,optionalSignal);
      framePassed=true;return item;
    }).catch(error=>{
      if(/OWNER|MEMBER|TASK|BINDING|PROVIDER.*DRIFT/.test(error?.code??''))optionalError=error;
      else if(optionalAbort.signal.aborted&&!control.signal.aborted)warnings.push('LAST_FRAME_NOT_COLLECTED');
      else if(/CANCEL|ABORT/.test(error?.code??'')||control.signal.aborted)optionalError=error;
      else warnings.push('LAST_FRAME_NOT_COLLECTED');
      return null;
    }).finally(()=>{optionalDone=true;});
    const decode=async(item,operation,code)=>{
      await checked(()=>verifyDownload(item,control.assertCurrent,control.signal));
      try{await checked(operation);}catch(error){check();errors.push(error instanceof ArkBridgeError?error.code:'QC_TOOL_EXECUTION_FAILED');}
      await checked(()=>verifyDownload(item,control.assertCurrent,control.signal));
    };
    try{
      await decode(files[0],async()=>{probe=await qcFunctions.probeVideo(files[0].temp,control.signal);probePassed=true;},'VIDEO_QC_FAILED');
      await decode(files[0],async()=>{await qcFunctions.decodeVideo(files[0].temp,control.signal);decodePassed=true;},'VIDEO_DECODE_FAILED');
    }finally{
      if(!optionalDone)optionalAbort.abort(new ArkBridgeError('OPTIONAL_MEDIA_NOT_READY','Main video is ready',409));
      const frame=await optional;if(frame)files.push(frame);
    }
    check();if(optionalError)throw optionalError;
    const mechanical=probePassed?videoQc(probe,job.settings.duration_seconds===-1?duration:job.settings.duration_seconds,job.settings):{errors:[],warnings:[]};
    errors.push(...mechanical.errors);
    const qc={...mechanical,passed:errors.length===0,probe_passed:probePassed,complete_decode_passed:decodePassed,
      last_frame_decode_passed:framePassed,errors:[...new Set(errors)],warnings:[...new Set([...mechanical.warnings??[],...warnings])]};
    if(!qc.passed){
      // A tool failure, a rejected media read and a measured specification mismatch
      // are different outcomes. Preserve the complete original download for recovery.
      const code=errors.find(code=>code.startsWith('QC_'))??'QC_SPEC_MISMATCH';
      throw new ArkBridgeError(code,'原视频本地质检未通过，已保留原文件和原任务',409);
    }
    const artifacts=await checked(()=>commitDurableDownloads(workspace,files,control.assertCurrent,
      {qc,signal:control.signal,checkpoint:state=>control.saveMediaArtifacts(state)}));
    const receipt=completionReceipt({approval,request,approvalDigest:record.binding.approvalSha256,taskId:record.taskId,state:'SUCCEEDED',
      at:new Date(now()).toISOString(),lockedDialogueSha256:job.locked_dialogue?.sha256??null,
      voiceCharacters:characterBindings(job).filter(role=>['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job.schema_version)?role.uses_voice:context.rights?.voice_characters?.includes(role.character_name)).map(role=>role.character_name),
      usage:controlledProviderUsage(result.usage),video:artifacts[0],lastFrame:artifacts[1]??null,qc,outcomeCode:SOURCE_MECHANICAL_QC_PASSED});
    const receiptPath=relativePosix(workspace,resolve(output,'ark-completion-receipt.json'));
    try{
      const existing=pinDeliveryFile(receiptPath,'completion receipt',null,output);
      const value=parseJsonNoDuplicates(decodeUtf8(existing.bytes,'completion_receipt'),'completion_receipt');
      // Recovery preserves the already committed receipt time and provider facts;
      // immutable task, artifact and QC identities must still match this result.
      for(const key of [request?'request_id':'approval_id',...(request?[]:['approval_digest']),'job_id','job_digest','task_id','state','video','last_frame','qc','locked_dialogue_sha256'])
        if(canonicalDigest(value[key])!==canonicalDigest(receipt[key]))throw new ArkBridgeError('RECEIPT_CONFLICT','原媒体回执与本次原任务证据不一致',409);
    }catch(error){
      if(error.code!=='ENOENT'&&!(error.code==='DELIVERY_FILE_DRIFT'&&!lstatSync(resolve(output,'ark-completion-receipt.json'),{throwIfNoEntry:false})))throw error;
      await checked(()=>writeOrConfirmReceipt(workspace,output,receipt,'ark-completion-receipt.json',check));
    }
    const pin=pinDeliveryFile(receiptPath,'completion receipt',null,output);check();
    await checked(()=>control.checkpoint('DELIVERY_PENDING',{taskId:record.taskId,artifactSha256:artifacts[0].sha256,
      receiptSha256:pin.sha256,bytes:artifacts[0].size_bytes,qcPassed:true,registrationKey:record.approvalId}));
    return {};
  }
  async function collectDurableTask(record,control) {
    return withMediaHeartbeat(control,media=>collectDurableTaskActive(record,Object.freeze({...control,signal:media.signal,
      assertCurrent:()=>{media.assertCurrent();return control.assertCurrent();},heartbeat:media.heartbeat})));
  }
  async function collectDurableTaskActive(record,control) {
    const check=()=>{control.assertCurrent();assertCharacterAuthority?.();control.signal?.throwIfAborted();};
    const checked=async operation=>{check();const value=await operation();check();return value;};
    return durableHost.runCollection(originalCollectionRecord(record),control,async()=>{
      check();
      const jobPin=pinDeliveryFile(record.binding.jobPath,'job',record.binding.jobSha256);
      const ordinary=record.requestIntent!==null;
      const approvalPin=ordinary?null:pinDeliveryFile(record.binding.approvalPath,'approval',record.binding.approvalSha256);
      const job=parseJsonNoDuplicates(decodeUtf8(jobPin.bytes,'job'),'job');
      const originalApproval=approvalPin?parseJsonNoDuplicates(decodeUtf8(approvalPin.bytes,'approval'),'approval'):null;
      const v6=['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job.schema_version);
      // Capture the original member before any provider/config await. Only an attributed provider success writes proof.
      const verifyModel=record.phase!=='DELIVERY_PENDING'&&job.provider_binding&&job.provider_binding.configId!=='legacy-ark'
        ? captureModelVerification?.() : null;
      const files=v6?await v6Files(jobPin,check,record):null;
      if(v6&&job.preparation.owner_id!==record.ownerKey)throw new ArkBridgeError('OWNER_CHANGED','任务所属会员不同',409);
      if(!v6)validateJob(job);
      const request=ordinary?{request_id:record.requestId,job_id:record.jobId,job_digest:record.jobDigest,output_dir:record.outputDir,model:job.settings.model}:null;
      const approval=ordinary?null:v6?{...originalApproval,output_dir:record.outputDir,model:job.settings.model}:originalApproval;
      const sourceCheck=()=>{check();jobPin.check();approvalPin?.check();files?.check();};
      if(canonicalDigest(job)!==record.jobDigest||job.job_id!==record.jobId||job.version!==record.binding.version||
        !ordinary&&(approval.approval_id!==record.approvalId||approval.job_digest!==record.jobDigest||approval.job_id!==record.jobId||
        approval.output_dir!==record.outputDir))throw new ArkBridgeError('RESUME_INPUT_DRIFT','持久任务与原文件内容不一致',409);
      const output=resolve(workspace,record.outputDir);
      if(resolve(dirname(jobPin.actual),job.output_dir)!==output)throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','原输出目录已变化',409);
      const claimPin=pinDeliveryFile(resolve(output,'ark-output-claim.json'),'output claim');
      if(ordinary){
        const claim=JSON.parse(decodeUtf8(claimPin.bytes,'output claim'));
        if(!originalClaimMatches(claim,record))throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','输出属于其他请求',409);
      }else await checked(()=>confirmOutputClaim(workspace,output,approval));
      sourceCheck();
      const verifyMedia=media=>{
        sourceCheck();claimPin.check();
        for(const progress of Object.values(media.resources))for(const path of [progress.temp,progress.partPath].filter(Boolean)){
          if(!isAbsolute(path)||resolve(path)!==path||dirname(path)!==output||realpathSync(dirname(path))!==output)throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','媒体进度不属于原输出占位',409);
        }
        for(const item of media.artifacts?.artifacts??[]){
          if(typeof item.destination!=='string'||!isAbsolute(item.destination)||resolve(item.destination)!==item.destination||dirname(item.destination)!==output)throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','媒体提交不属于原输出占位',409);
        }
        return true;
      };
      if(record.phase!=='DELIVERY_PENDING'){
        const provider=await checked(()=>providerForJob(job,sourceCheck,files?.validation));sourceCheck();
        if(canonicalDigest(provider)!==record.providerKey)throw new ArkBridgeError('RESUME_PROVIDER_DRIFT','持久任务不属于当前原配置',409);
        // Existing submitted jobs recover from their actual account, request and task ID.
        // Historical quote/rights files are not new collection prerequisites.
        const rights={value:null};
        await checked(()=>revalidateCharacterAuthority?.());sourceCheck();
        const credential=await checked(()=>credentialForProvider(provider));sourceCheck();
        let response;
        try{
          response=await checked(()=>fetchImpl(provider.baseUrl+'/contents/generations/tasks/'+encodeURIComponent(record.taskId),{
            method:'GET',redirect:'error',headers:{authorization:'Bearer '+credential},
            signal:AbortSignal.any([control.signal,AbortSignal.timeout(requestTimeoutMs)])}));
        }catch(error){sourceCheck();return {error:{code:'QUERY_NETWORK_ERROR',field:'collection',retryable:true}};}
        sourceCheck();
        if(!response?.ok){
          const seconds=Number(response?.headers?.get?.('retry-after'));
          const retryAfterMs=Number.isFinite(seconds)&&seconds>=0?Math.min(86_400_000,Math.ceil(seconds*1000)):0;
          return {error:{code:'QUERY_UNAVAILABLE',field:'collection',retryable:true},retryAfterMs};
        }
        let result;
        try{result=await checked(()=>responseJson(response,1024*1024,'task_query'));}catch(error){sourceCheck();return {error:{code:'QUERY_INVALID_JSON',field:'collection',retryable:true}};}
        sourceCheck();
        if(!isRecord(result)||result.id!==record.taskId)throw new ArkBridgeError('TASK_RESPONSE_DRIFT','查询结果不属于原 task ID',409);
        const recordModel=async status=>{
          if(!verifyModel)return;
          try { await verifyModel({binding:provider,operationId:record.binding.operationId,verifiedAt:now(),actualModel:result.model,status}); }
          catch { sourceCheck(); } // A superseded configuration cannot take proof from another connection.
          sourceCheck();
        };
        if(result.model!==undefined&&result.model!==job.settings.model&&result.model!==provider.endpointId) {
          if(provider.endpointId&&files?.validation?.catalog?.catalog?.models.some(item=>item.id===result.model))await recordModel('failed');
          throw new ArkBridgeError('TASK_RESPONSE_DRIFT','查询结果不属于原模型',409);
        }
        const status=String(result.status??'').toLowerCase();
        if(['queued','running'].includes(status))return {};
        if(['failed','expired','cancelled'].includes(status)){
          const code=result.error?.code;
          const known=['TaskTypeMismatch','InvalidParameter','InvalidParameterValue','ModelNotOpen','ResourceNotFound','AccessDenied'].includes(code)
            ||typeof code==='string'&&/^(Input|Output)(Text|Video|Image|Audio)SensitiveContentDetected$/.test(code);
          return {outcome:status.toUpperCase(),...(known?{providerFailure:{code,field:'provider',retryable:false}}:{})};
        }
        if(status!=='succeeded')return {error:{code:'ARK_UNKNOWN_STATUS',field:'collection',retryable:false}};
        if(result.model===provider.model)await recordModel('passed');
        const providerUsage=controlledProviderUsage(result.usage);
        if(providerUsage) {
          const usage={completionTokens:providerUsage.completion_tokens,totalTokens:providerUsage.total_tokens??null};
          control.saveUsage(usage,flashUsageCost(job,usage.completionTokens));
        }
        const mediaControl=Object.freeze({...control,assertCurrent:sourceCheck,
          current:()=>{sourceCheck();return control.assertCurrent();},
          heartbeat:()=>{sourceCheck();return control.heartbeat();},
          saveDownloadProgress:progress=>{sourceCheck();claimPin.check();return control.saveDownloadProgress(progress,verifyMedia);},
          saveMediaArtifacts:evidence=>{sourceCheck();claimPin.check();return control.saveMediaArtifacts(evidence,verifyMedia);},
          checkpoint:async(...args)=>{sourceCheck();const value=await control.checkpoint(...args);sourceCheck();return value;}});
        const refreshResult=async()=>{
          sourceCheck();const refreshed=await checked(()=>fetchImpl(provider.baseUrl+'/contents/generations/tasks/'+encodeURIComponent(record.taskId),{
            method:'GET',redirect:'error',headers:{authorization:'Bearer '+credential},signal:AbortSignal.any([control.signal,AbortSignal.timeout(requestTimeoutMs)])}));
          if(!refreshed?.ok)throw new ArkBridgeError('QUERY_UNAVAILABLE','原任务媒体地址刷新失败',409);
          const value=await checked(()=>responseJson(refreshed,1024*1024,'task_query'));sourceCheck();
          if(value?.id!==record.taskId||value.status!=='succeeded'||value.model!==undefined&&value.model!==job.settings.model&&value.model!==provider.endpointId)throw new ArkBridgeError('TASK_RESPONSE_DRIFT','地址刷新未命中原任务',409);
          return value;
        };
        const collected=await checked(()=>(durableHost.collectMedia??collectDurableMedia)(record,{workspace,job,approval,request,provider,result,output,rights:rights.value,refreshResult},mediaControl));
        sourceCheck();
        if(collected?.outcome==='QC_FAILED')return {outcome:'QC_FAILED'};
        if(control.assertCurrent().phase!=='DELIVERY_PENDING')throw new ArkBridgeError('DELIVERY_EVIDENCE_INVALID','媒体收集未持久化 QC 与实际回执',409);
      }
      sourceCheck();
      const checkCharacter=durableHost.captureAuthority();
      if(typeof checkCharacter!=='function')throw new ArkBridgeError('CHARACTER_AUTHORITY_REQUIRED','原任务权限未捕获',409);
      const context={control,checkCharacter,revalidateCharacter:durableHost.captureRevalidation?.()??revalidateCharacterAuthority};
      return deliveryContexts.run({...context,durableJobId:record.durableJobId},async()=>{
        const registration=await checked(()=>durableHost.registerCompletion(record.durableJobId,{signal:control.signal}));
        sourceCheck();
        return {outcome:'DELIVERED',registration};
      });
    });
  }

  async function reconcileOriginal(record,control) {
    return durableHost.runCollection(originalCollectionRecord(record),control,async()=>{
      control.assertCurrent();
      const scope=captureOriginalScope({durableJobId:record.durableJobId});assertOriginalScope(scope);
      // Check the original at Ark. A bounded proof of absence records NOT_ACCEPTED without another Create;
      // only the request's own seed adopts a task. Anything else stays UNKNOWN and is reported.
      // A legacy approval-era row is never checked or resent.
      if(!record.requestIntent||typeof durableStore.originalCheckRow!=='function')
        return {limitation:{code:'ORIGINAL_CHECK_NOT_APPLICABLE',field:'submission',retryable:false}};
      const row=durableStore.originalCheckRow(scope,record.durableJobId);control.assertCurrent();
      const jobPin=pinDeliveryFile(record.binding.jobPath,'job',record.binding.jobSha256);
      const job=parseJsonNoDuplicates(decodeUtf8(jobPin.bytes,'job'),'job'),s=job.settings??{};
      const dispatch=originalCheckInput(row,{requestTimeoutMs,spec:{resolution:s.resolution,ratio:s.ratio,duration:s.duration_seconds,generate_audio:s.generate_audio}});
      const check=()=>{control.assertCurrent();jobPin.check();};
      const provider=await providerForJob(job,check);check();
      if(canonicalDigest(provider)!==scope.providerKey)throw new ArkBridgeError('PROVIDER_BINDING_DRIFT','原配置范围不一致',409);
      const credential=await credentialForProvider(provider);check();
      let skewMs=null;
      // Ark's List: unfiltered (never by model: an endpoint ID or another spelling must still be seen), paged, last 7 days.
      const listTasks=async({page_num,page_size})=>{
        check();
        const url=new URL(provider.baseUrl+'/contents/generations/tasks');
        url.searchParams.set('page_num',String(page_num));url.searchParams.set('page_size',String(page_size));
        const response=await fetchImpl(url.href,{method:'GET',redirect:'error',headers:{authorization:'Bearer '+credential},
          signal:AbortSignal.any([control.signal??durableAbort.signal,AbortSignal.timeout(requestTimeoutMs)])});
        const date=Date.parse(response.headers?.get?.('date')??'');if(skewMs===null&&Number.isFinite(date))skewMs=date-Date.now();
        if(response.status!==200)throw new ArkBridgeError('QUERY_UNAVAILABLE','原任务列表暂不可读',409);
        const value=await responseJson(response,8*1024*1024,'list_response');check();
        return {total:value?.total,items:Array.isArray(value?.items)?value.items:null};
      };
      const now=Date.now(),held=durableStore.accountTasks(scope);
      const previous=durableStore.originalCheck(scope,record.durableJobId);
      const result=await checkOriginalCreate({dispatch,listTasks,boundTaskIds:new Set(held.map(x=>x.taskId)),
        knownTaskIds:new Set(held.filter(x=>now-x.sentAtMs>=3_600_000&&now-x.sentAtMs<6*86_400_000).map(x=>x.taskId)),
        previous,now,clockSkewMs:Number.isFinite(previous?.evidence?.clockSkewMs)?previous.evidence.clockSkewMs:0});
      check();
      result.evidence={...result.evidence,clockSkewMs:skewMs??0};
      if(result.verdict==='ACCEPTED')return {...result,matches:[{id:result.taskId}],verifyCorrelation:()=>({approvalId:row.approval_id,jobDigest:row.job_digest,
        providerKey:row.sd_provider,accountKey:row.sd_account,evidenceSha256:createHash('sha256').update(JSON.stringify(result.evidence)).digest('hex'),taskId:result.taskId})};
      return result;
    });
  }
  function originalControl(control={}) {
    const signal=control.signal?AbortSignal.any([control.signal,durableAbort.signal]):durableAbort.signal;
    if(typeof control.assertCurrent!=='function')throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','缺少原作品当前权限',409);
    const check=()=>{if(durableClosed)throw new ArkBridgeError('DURABLE_SERVICE_CLOSED','生成服务已关闭',409);
      signal.throwIfAborted();const value=control.assertCurrent();
      if(value===false||value?.then){value?.catch?.(()=>{});throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原作品权限已失效',409);}};
    check();return {signal,assertCurrent:check};
  }
  async function readJobOriginal(input,control) {
    exactKeys(input,new Set(isRecord(input)&&Object.hasOwn(input,'afterRevision')?['jobId','afterRevision']:['jobId']),'original_job_status');
    if(Object.hasOwn(input,'afterRevision')&&(!Number.isSafeInteger(input.afterRevision)||input.afterRevision<1))
      throw new ArkBridgeError('INVALID_TOOL_INPUT','原状态 revision 无效',400);
    const current=originalControl(control),jobId=input.jobId,scope=captureOriginalScope({durableJobId:jobId});
    // Host-only immutable previous observation for this one call; never a model parameter, never kept, never persisted.
    const previousObservation=typeof control?.previousObservation==='string'&&control.previousObservation?control.previousObservation:undefined;
    const held=durableStore.preparationSource(scope,{durableJobId:jobId});
    const record=held?.hostBinding?{durableJobId:jobId,ownerKey:scope.ownerKey,binding:held.hostBinding}:durableStore.get(scope,jobId);
    const check=()=>{current.assertCurrent();scope.assertCurrent();};
    return durableHost.runCollection(originalCollectionRecord(record),{signal:current.signal,assertCurrent:check},async()=>{
      check();assertOriginalScope(scope);
      if(held)pinDeliveryFile(held.input.descriptorPath,'preparation',held.input.descriptorSha256).check();
      const status=input.afterRevision===undefined
        ? durableStore.status(scope,jobId)
        : await durableCollector.waitForRevision(scope,jobId,input.afterRevision,{signal:current.signal,assertCurrent:check,previousObservation});
      check();assertOriginalScope(scope);
      if(held)pinDeliveryFile(held.input.descriptorPath,'preparation',held.input.descriptorSha256).check();
      check();return {...durableStore.originalLocator(scope,jobId),status};
    });
  }
  async function resumeOriginal(input,control) {
    exactKeys(input,new Set(['workId','version','durableJobId','expectedRevision']),'original_generation');
    const current=originalControl(control),scope=captureOriginalScope({durableJobId:input.durableJobId});
    const locator=durableStore.originalLocator(scope,input.durableJobId);
    if(input.workId!==locator.workId||input.version!==locator.version)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','恢复必须定位原作品版本',409);
    const record=durableStore.get(scope,input.durableJobId);
    const check=()=>{current.assertCurrent();scope.assertCurrent();};
    return durableHost.runCollection(originalCollectionRecord(record),{signal:current.signal,assertCurrent:check},async()=>{
      check();assertOriginalScope(scope);return {...locator,status:durableStore.resume(scope,input.durableJobId,input.expectedRevision)};
    });
  }
  async function adoptLegacyOriginal(input,control) {
    exactKeys(input,new Set(['workId','version']),'original_legacy_generation');
    if(typeof input.version!=='string'||!/^V[1-9][0-9]{0,3}$/.test(input.version)||typeof durableHost.runLegacyOriginal!=='function')
      throw new ArkBridgeError('LEGACY_BINDING_MISMATCH','旧任务恢复入口尚未绑定',409);
    const current=originalControl(control);
    return durableHost.runLegacyOriginal(input,current,async({record,executionBinding})=>{
      const bound=resumeBinding(executionBinding),scope=durableHost.captureScope();
      const jobPin=pinDeliveryFile(bound.jobPath,'job',bound.jobSha256),approvalPin=pinDeliveryFile(bound.approvalPath,'approval',bound.approvalSha256,resolve(workspace,'approved'));
      const check=()=>{current.assertCurrent();scope.assertCurrent();assertCharacterAuthority?.();jobPin.check();approvalPin.check();};
      const checked=async fn=>{check();const result=await fn();check();return result;};
      const job=parseJsonNoDuplicates(decodeUtf8(jobPin.bytes,'job'),'job'),approval=parseJsonNoDuplicates(decodeUtf8(approvalPin.bytes,'approval'),'approval');
      if(['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job.schema_version))throw new ArkBridgeError('LEGACY_BINDING_MISMATCH','新任务必须使用原持久入口',409);
      validateJob(job);legacyApprovalIdentity(approval);check();
      if(job.job_id!==bound.jobId||job.version!==input.version||canonicalDigest(job)!==bound.jobDigest||
          approval.approval_id!==bound.approvalId||approval.job_path!==bound.jobPath||approval.job_id!==job.job_id||approval.job_digest!==bound.jobDigest||
          !approvalCharactersMatch(approval,job)||approval.model!==job.settings.model||approval.resolution!==job.settings.resolution||
          approval.ratio!==job.settings.ratio||approval.duration_seconds!==job.settings.duration_seconds||approval.max_amount_cny!==job.cost.max_amount)
        throw new ArkBridgeError('RESUME_INPUT_DRIFT','旧任务与原批准不一致',409);
      const provider=await checked(()=>providerForJob(job,check));
      if(canonicalDigest(provider)!==canonicalDigest(bound.providerBinding)||canonicalDigest(provider)!==scope.providerKey)
        throw new ArkBridgeError('RESUME_PROVIDER_DRIFT','旧任务供应商绑定已变化',409);
      const output=relativePosix(workspace,resolve(dirname(jobPin.actual),job.output_dir));
      if(output!==approval.output_dir)throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','原输出占位不一致',409);
      await checked(()=>confirmOutputClaim(workspace,resolve(workspace,output),approval));
      await checked(()=>revalidateCharacterAuthority?.());
      const {sourceRoot,...binding}=record.binding;
      const durableJobId='legacy-'+canonicalDigest({approvalId:bound.approvalId,jobDigest:bound.jobDigest});
      durableStore.adoptLegacy(scope,{durableJobId,approvalId:bound.approvalId,jobDigest:bound.jobDigest,taskId:bound.taskId,binding},row=>{
        check();return row.job_id===bound.jobId&&row.output_dir===output;
      },sourceRoot);
      check();return {...durableStore.originalLocator(scope,durableJobId),status:durableStore.status(scope,durableJobId)};
    });
  }
  async function prepareCreate(jobPin,scope,check,signal,record=null) {
    assertOriginalScope(scope);
    const files=await v6Files(jobPin,check,{forDispatch:true});files.check();const {job}=files;
    const owner=durableHost.readOwner?.();
    if(owner?.ownerId!==scope.ownerKey||owner.ownerId!==job.preparation.owner_id)
      throw new ArkBridgeError('OWNER_CHANGED','原会员代次已变化',409);
    const checked=async fn=>{files.check();const value=await fn();files.check();return value;};
    const provider=await checked(()=>providerForJob(job,files.check));
    if(canonicalDigest(provider)!==scope.providerKey)throw new ArkBridgeError('PROVIDER_BINDING_DRIFT','原配置范围不一致',409);
    const bindings=[];const localImages=new Map();
    for(const c of job.characters){
      const bound=await checked(()=>resolveVideoBinding(c.character_name,c.catalog_revision,provider,{includeVoiceReference:c.uses_voice&&job.settings.generate_audio}));bindings.push(bound);
      if(c.image?.kind==='local_reference_image')localImages.set(c.character_id,await checked(()=>c.image.source_sha256
        ?readFittedReferenceImage(files,c):readLocalReferenceImage(resolveLocalReferenceImage,c.character_name,c.catalog_revision)));
    }
    const payload=buildArkPayload({job,providerBinding:provider,prompt:files.prompt,lockedDialogueBytes:files.lockedDialogueBytes,
      bindings,localImages,v6Validation:files.validation});
    // R69 / UR-02 (C §5.3, owner O2): a task-intent request carries its own fixed seed. After a lost answer, a listed task
    // is adopted only by this seed; the same request resent after a proven absence sends the same bytes.
    const seed=record?.requestIntent&&typeof record.approvalId==='string'?requestSeed(record.approvalId):null;
    if(seed!==null)payload.seed=seed;
    const body=serializeArkPayload(payload);
    const requestEvidence={bodySha256:createHash('sha256').update(body).digest('hex'),model:payload.model,
      content:payload.content.map((item,index)=>({index,type:item.type,role:item.role??null})),...(seed===null?{}:{seed})};
    const diagnosticPrivateValues=payload.content.flatMap(item=>{
      const value=item.type==='text'?item.text:item[item.type]?.url;
      return typeof value==='string'?[value,...(value.startsWith('asset://')?[value.slice(8)]:[])]:[];
    });
    signal?.throwIfAborted();files.check();return {...files,provider,body,requestEvidence,diagnosticPrivateValues};
  }
  function dispatchOriginal(durableJobId) {
    const pending=admissionDispatches.get(durableJobId);if(pending)return pending;
    if(durableClosed)return Promise.resolve();
    const running=Promise.resolve().then(()=>dispatchAdmission(durableJobId));
    admissionDispatches.set(durableJobId,running);
    void running.finally(()=>{if(admissionDispatches.get(durableJobId)===running)admissionDispatches.delete(durableJobId);}).catch(()=>{});
    return running;
  }
  async function dispatchAdmission(durableJobId) {
    const scope=captureOriginalScope({durableJobId}),record=durableStore.get(scope,durableJobId);
    if(record.phase!=='QUEUED'||!record.requestIntent)return;
    const signal=durableAbort.signal;
    const jobPin=pinDeliveryFile(record.binding.jobPath,'job',record.binding.jobSha256);
    const before=()=>{signal.throwIfAborted();scope.assertCurrent();jobPin.check();};
    let queue,token,outcome,dispatchIntent=false,transportInvoked=false;
    // Per-invocation authority: tool JSON and exception text cannot create this proof.
    const notInvoked=Object.freeze({});
    const verifyNotSent=proof=>proof===notInvoked?!transportInvoked:durableHost.verifyNotSent?.(proof)??false;
    const check=()=>{before();queue.check();durableStore.assertCurrent(scope,token);};
    try {
      queue=await captureQueuePolicy(scope,{signal,assertCurrent:before});before();
      token=durableStore.claim(scope,durableJobId,'create-'+randomUUID(),{dispatch:true,configured:queue.configured,verifiedLimit:queue.verifiedLimit,checkPolicy:queue.check});
      if(!token)return;
      await durableHost.runCollection(originalCollectionRecord(record),{signal,assertCurrent:check},async()=>{
        check();const ready=await prepareCreate(jobPin,scope,check,signal,record);check();
        if(ready.provider.endpointId&&assertEndpointModel){await assertEndpointModel(ready.provider);check();}
        const credential=await credentialForProvider(ready.provider);check();
        await revalidateCharacterAuthority?.();check();await queue.assertCurrent();check();
        if(typeof durableHost.assertPreparationPlanCurrent!=='function')throw new ArkBridgeError('WORK_PLAN_CHECK_UNAVAILABLE','原作品方案核对不可用',409);
        const deadline=new AbortController(),timeout=new ArkBridgeError('WORK_PLAN_CHECK_TIMEOUT','原作品方案核对超时',409);
        const timer=setTimeout(()=>deadline.abort(timeout),Math.min(requestTimeoutMs,10_000));
        const planSignal=AbortSignal.any([signal,deadline.signal]);let abort;
        let planCheck;
        try {
          planSignal.throwIfAborted();
          planCheck=await Promise.race([Promise.resolve().then(()=>durableHost.assertPreparationPlanCurrent(record,{signal:planSignal,assertCurrent:check})),
            new Promise((_,reject)=>{abort=()=>reject(planSignal.reason);planSignal.addEventListener('abort',abort,{once:true});})]);
          planSignal.throwIfAborted();check();
        } finally {clearTimeout(timer);if(abort)planSignal.removeEventListener('abort',abort);}
        if(typeof planCheck!=='function')throw new ArkBridgeError('WORK_PLAN_CHECK_UNAVAILABLE','原作品方案核对未返回归属',409);
        const verify=()=>{
          check();ready.check();planCheck();
          if(ready.job.references?.some(ref=>ref.originalDelivery && !(ref.originalDelivery.expiresAt>now())))
            throw new ArkBridgeError('ORIGINAL_VIDEO_REFERENCE_EXPIRED','原生成视频参考地址已过期，请更新素材。',409);
        };
        const createUrl=ready.provider.baseUrl+'/contents/generations/tasks',createOptions={method:'POST',redirect:'error',
          headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:ready.body,
          signal:AbortSignal.any([signal,AbortSignal.timeout(requestTimeoutMs)])};
        durableStore.beginDispatch(scope,token,verify,ready.requestEvidence);
        dispatchIntent=true;
        // Durable dispatch fact precedes the only POST. Never retry an ambiguous result.
        let result={};
        try {
          verify();
          effects.emit(() => ({ kind: 'providerSubmissions', ...effectIdentity(record), evidence: 'CREATE_TRANSPORT_INVOKED', outcome: 'UNKNOWN' }));
          transportInvoked=true;
          const response=await fetchImpl(createUrl,createOptions);
          result={httpStatus:response.status,requestId:response.headers?.get?.('x-request-id')??null};
          try{const value=await responseJson(response,1024*1024,'create_response');result={...result,taskId:value?.id,providerCode:value?.error?.code,providerField:value?.error?.param,
            providerDiagnostic:redactProviderDiagnostic(value?.error?.message,[credential,...ready.diagnosticPrivateValues])};}catch{}
        }catch(error){
          // Before invocation we know the local boundary was not crossed. Once
          // invoked, only the existing transport verifier can prove zero bytes.
          if(!transportInvoked)result={invocationEvidence:notInvoked};
          else if(error?.transportEvidence)result={transportEvidence:error.transportEvidence};
        }
        outcome=result;return result;
      });
      // Preserve a received task ID before reporting local cancellation/service stop.
      scope.assertCurrent();
      durableStore.recordOutcome(scope,token,outcome,verifyNotSent);
      pendingDispatches.delete(durableJobId);queuedDurableJobs.delete(durableJobId);
    }catch(error){
      try{
        if(token&&dispatchIntent&&!transportInvoked&&!outcome)outcome={invocationEvidence:notInvoked};
        if(token&&outcome)durableStore.recordOutcome(scope,token,outcome,verifyNotSent);
        else if(token&&error?.code==='API_PARAMETER_UNSUPPORTED'&&error.field==='reference.durationSeconds'&&error.retryable===false)
          durableStore.rejectQueuedInput(scope,token,{code:error.code,field:error.field,retryable:false});
        else if(token)durableStore.suspend(scope,token);
        durableStore.deferQueued(scope,durableJobId,{code:/^[A-Za-z0-9._:-]{1,199}$/.test(error?.code??'')?error.code:'GENERATION_UNAVAILABLE',field:'submission',retryable:true});
      }catch{}
      pendingDispatches.delete(durableJobId);queuedDurableJobs.delete(durableJobId);throw error;
    }
  }
  // Informational projection only: reading price never reserves or submits a request.
  async function readOriginalQuote(input,control={}) {
    exactKeys(input,new Set(['workId','version','durableJobId','expectedRevision']),'original_generation_quote');
    const current=originalControl(control),scope=captureOriginalScope({durableJobId:input.durableJobId});
    const locator=durableStore.originalLocator(scope,input.durableJobId);
    if(input.workId!==locator.workId||input.version!==locator.version)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','Quote belongs to another work',409);
    const held=durableStore.preparationSource(scope,{durableJobId:input.durableJobId});
    const record=held?.hostBinding?{durableJobId:input.durableJobId,ownerKey:scope.ownerKey,binding:held.hostBinding}:durableStore.get(scope,input.durableJobId);
    const check=()=>{current.assertCurrent();scope.assertCurrent();};
    return durableHost.runCollection(originalCollectionRecord(record),{signal:current.signal,assertCurrent:check},async()=>{
      check();const pin=pinDeliveryFile(record.binding.jobPath,'job',record.binding.jobSha256);
      const job=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'job'),'job');
      if(job.job_id!==record.binding.taskId||job.version!==locator.version)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','Quote task changed',409);
      const status=durableStore.status(scope,input.durableJobId), frozen=projectInformationalQuote(job);
      const quoteCard=status.taskIdKnown?frozen:currentQuoteEstimate(frozen,now());
      pin.check();check();
      return {...locator,status,quoteCard};
    });
  }
  function originalClaimMatches(claim,record) {
    const historical=record.legacySource,approvalId=historical?.approvalId??(record.requestId?null:record.approvalId);
    const identity=claim.schema_version==='ark-output-claim.v2'
      ?claim.request_id===record.requestId&&(claim.job_digest===record.jobDigest||
        historical?.retryPolicyUpgrade===true&&claim.job_digest===historical.jobDigest&&canonicalDigest(claim)===canonicalDigest(historical.claim))
      :claim.schema_version==='ark-output-claim.v1'&&typeof approvalId==='string'&&claim.approval_id===approvalId&&
        claim.job_digest===(historical?.jobDigest??record.jobDigest)&&claim.immutable===true;
    return identity&&claim.job_id===record.jobId&&resolve(workspace,claim.output_dir)===resolve(workspace,record.outputDir);
  }
  function needsRetryPolicyUpgrade(held) {
    if(held?.input.snapshot.schema_version!=='ark-preparation.v2'||!held.hostBinding?.jobPath)return false;
    const pin=pinDeliveryFile(held.hostBinding.jobPath,'job',held.hostBinding.jobSha256);
    const job=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'job'),'job');
    return job.schema_version==='ark-human-video-job.v7'&&!Object.hasOwn(job,'retry');
  }
  async function convertOriginalUnsent(scope,held,revision,intent,check,retryPolicyUpgrade=false) {
    check();
    if(durableStore.status(scope,held.durableJobId).revision!==revision)throw new ArkBridgeError('DURABLE_STATE_CONFLICT','原任务状态已变化',409);
    const rows=ledger.db.prepare('SELECT sd_id,task_id,sd_send_fact,sd_phase,poll_lease_token,sd_request_intent,sd_dispatches,sd_first_intent,sd_dispatch_token,sd_journal FROM ark_submissions WHERE job_id=?').all(held.input.taskId);
    if(rows.some(r=>{
      if(retryPolicyUpgrade){
        let journal;try{journal=JSON.parse(r.sd_journal??'[]');}catch{return true;}
        if(r.sd_dispatches!==0||r.sd_first_intent!==null||r.sd_dispatch_token!==null||
          !Array.isArray(journal)||journal.some(e=>e?.code==='CREATE_DISPATCH_INTENT'))return true;
      }
      return r.sd_id!==held.durableJobId||r.task_id!==null||r.sd_send_fact!=='NOT_SENT'||(!retryPolicyUpgrade&&r.sd_request_intent!==null)||
        !['QUEUED','NEEDS_CONFIRMATION'].includes(r.sd_phase)||r.poll_lease_token!==null;
    }))throw new ArkBridgeError('CREATE_ALREADY_DISPATCHED','原请求不能再次提交',409);
    const enrolled=rows.length?durableStore.get(scope,held.durableJobId):null;
    const descriptorPin=pinDeliveryFile(held.input.descriptorPath,'preparation',held.input.descriptorSha256);
    const descriptor=parseJsonNoDuplicates(decodeUtf8(descriptorPin.bytes,'preparation'),'preparation');
    const oldPin=held.hostBinding.jobPath?pinDeliveryFile(held.hostBinding.jobPath,'job',held.hostBinding.jobSha256):null;
    const old=oldPin?parseJsonNoDuplicates(decodeUtf8(oldPin.bytes,'job'),'job'):descriptor.job;
    const dir=oldPin?dirname(oldPin.actual):resolve(workspace,descriptor.freeze_dir);
    if(old?.job_id!==held.input.taskId||old.version!==held.hostBinding.version||canonicalDigest(old.preparation)!==held.input.preparationSha256)
      throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','旧输入不属于原任务',409);
    if(retryPolicyUpgrade&&(held.input.snapshot.schema_version!=='ark-preparation.v2'||old.schema_version!=='ark-human-video-job.v7'||Object.hasOwn(old,'retry')))
      throw new ArkBridgeError('RETRY_POLICY','仅未发送且缺少旧策略的 v7 请求可重新确认',409);
    const prompt=pinDeliveryFile(resolve(dir,old.prompt.path),'prompt',old.prompt.sha256);
    const dialogue=old.locked_dialogue?pinDeliveryFile(resolve(dir,old.locked_dialogue.path),'dialogue',old.locked_dialogue.sha256):null;
    const pins=[descriptorPin,oldPin,prompt,dialogue].filter(Boolean);
    const current=()=>{check();for(const pin of pins)pin.check();};current();
    const provider=await providerForJob(old,current);current();
    const adapted=retryPolicyUpgrade?{job:{...old,retry:{...SINGLE_SUBMISSION_RETRY},preparation:{...old.preparation}}}:
      adaptUnsubmittedJobV7({job:old,prompt:decodeUtf8(prompt.bytes,'prompt'),lockedDialogueBytes:dialogue?.bytes,
        ownerId:scope.ownerKey,providerBinding:provider});
    const job=adapted.job;
    if(!retryPolicyUpgrade){job.prompt.path='prompt.v7.txt';job.locked_dialogue.path='locked-dialogue.v7.json';}
    job.preparation.input_sha256=canonicalDigest(preparationInputV7(job));
    const output=resolve(dir,old.output_dir),originalJobDigest=canonicalDigest(old);
    let outputClaim=null;
    try{const pin=pinDeliveryFile(resolve(output,'ark-output-claim.json'),'output claim');
      outputClaim=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'output claim'),'output claim');pins.push(pin);
    }catch(error){if(lstatSync(resolve(output,'ark-output-claim.json'),{throwIfNoEntry:false}))throw error;}
    if(outputClaim&&!originalClaimMatches(outputClaim,{requestId:retryPolicyUpgrade?(enrolled?.requestId??'request-'+held.durableJobId):null,
      jobId:old.job_id,jobDigest:originalJobDigest,approvalId:enrolled?.approvalId??outputClaim.approval_id,outputDir:relativePosix(workspace,output)}))
      throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','旧输出不属于原请求',409);
    const files=[];
    const save=async(name,bytes,json=false)=>{
      current();const path=resolve(dir,name);
      try{await writeFile(path,bytes,{flag:'wx',mode:0o600,flush:true});}catch(error){if(error.code!=='EEXIST')throw error;}
      current();const pin=pinDeliveryFile(path,name,fileDigest(bytes));pins.push(pin);
      const binding={path:relativePosix(workspace,path),sha256:pin.sha256,json};files.push(binding);return binding;
    };
    if(!retryPolicyUpgrade){await save(job.prompt.path,Buffer.from(adapted.prompt));await save(job.locked_dialogue.path,adapted.lockedDialogueBytes,true);}
    const jobFile=await save(retryPolicyUpgrade?'job.retry-policy.v7.json':'job.v7.json',Buffer.from(JSON.stringify(job,null,2)+'\n'),true);
    const nextDescriptor={...(retryPolicyUpgrade?descriptor:{}),schema_version:'ark-generation-preparation.v3',session_id:held.input.sessionId,job,job_path:jobFile.path,
      freeze_dir:relativePosix(workspace,dir),files:retryPolicyUpgrade?descriptor.files:files.slice(0,2),source_inputs:descriptor.source_inputs??{},
      ...(descriptor.generation_digest?{generation_digest:descriptor.generation_digest}:{})};
    const next=await save(retryPolicyUpgrade?'preparation.retry-policy.v3.json':'preparation.v3.json',Buffer.from(JSON.stringify(nextDescriptor,null,2)+'\n'),true);
    const {approvalPath,approvalSha256,...source}=held.hostBinding;
    const hostBinding={...source,jobPath:jobFile.path,jobSha256:jobFile.sha256};
    const {sourceRoot,...binding}=hostBinding;
    if(enrolled&&!outputClaim){
      await writeReceipt(output,{schema_version:'ark-output-claim.v2',request_id:enrolled.approvalId,job_id:job.job_id,
        job_digest:canonicalDigest(job),output_dir:enrolled.outputDir},'ark-output-claim.json',current);
    }
    const result=durableStore.convertUnsent(scope,held.durableJobId,revision,{descriptorPath:next.path,descriptorSha256:next.sha256,
      preparationSha256:canonicalDigest(job.preparation),snapshot:job.preparation,hostBinding,binding,jobDigest:canonicalDigest(job),originalJobDigest,outputClaim,intent,retryPolicyUpgrade},current);
    return result;
  }
  async function submitOriginal(input,{signal,assertCurrent:callerCurrent=()=>{},readTaskIntent}={}) {
    signal=signal?AbortSignal.any([signal,durableAbort.signal]):durableAbort.signal;
    exactKeys(input,new Set(['workId','version','durableJobId','expectedRevision']),'original_generation');
    const scope=captureOriginalScope({durableJobId:input.durableJobId});
    const locator=durableStore.originalLocator(scope,input.durableJobId);
    if(locator.workId!==input.workId||locator.version!==input.version)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','请求不属于原作品',409);
    const currentStatus=durableStore.status(scope,input.durableJobId);
    let held=durableStore.preparationSource(scope,{durableJobId:input.durableJobId});
    const legacy=held?.input.snapshot.schema_version==='ark-preparation.v1';
    const check=()=>{signal.throwIfAborted();scope.assertCurrent();if(durableClosed)throw new ArkBridgeError('DURABLE_SERVICE_CLOSED','生成服务已关闭',409);
      const value=callerCurrent();if(value===false||value?.then){value?.catch?.(()=>{});throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','当前任务已失效',409);}};
    check();
    const intent=typeof readTaskIntent==='function'?readTaskIntent():null;check();
    if(intent?.mode==='cancel'){durableCollector.cancel(scope,input.durableJobId);return {...locator,status:durableStore.status(scope,input.durableJobId)};}
    // Repeated generation is a read; explicit cancellation still stops queued or collecting work.
    // R69 (C §4.2): an unsent legacy original is shown as CANCELLED / LEGACY_JOB_NOT_SENT; a generate request still converts it.
    const shownPhase=currentStatus.code==='LEGACY_JOB_NOT_SENT'&&currentStatus.taskIdKnown===false?'NEEDS_CONFIRMATION':currentStatus.phase;
    const retryPolicyUpgrade=['READY','WAITING_FOR_PAYMENT','QUEUED','NEEDS_CONFIRMATION'].includes(shownPhase)&&needsRetryPolicyUpgrade(held);
    const allowedPhases=legacy?['READY','PREPARING','QUEUED','NEEDS_CONFIRMATION']:
      retryPolicyUpgrade?['READY','WAITING_FOR_PAYMENT','QUEUED','NEEDS_CONFIRMATION']:['READY','WAITING_FOR_PAYMENT'];
    if(!allowedPhases.includes(shownPhase)||currentStatus.submission?.attemptCount>0)return {...locator,status:currentStatus};
    if(!held?.hostBinding||!legacy&&held.input.step!=='PREPARED_OFFLINE')throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原准备尚未完成',409);
    let source=held.hostBinding;
    if(typeof readTaskIntent!=='function')throw new ArkBridgeError('TASK_CONTEXT_REQUIRED','缺少实际用户任务来源',409);
    if(intent?.mode!=='generate')return {...locator,status:currentStatus};
    return durableHost.runCollection(originalCollectionRecord({durableJobId:input.durableJobId,ownerKey:scope.ownerKey,binding:source}),{signal,assertCurrent:check},async()=>{
      check();
      const sourcePin=pinDeliveryFile(held.input.descriptorPath,'preparation',held.input.descriptorSha256);
      const descriptor=parseJsonNoDuplicates(decodeUtf8(sourcePin.bytes,'preparation'),'preparation');
      if((descriptor.human_source||intent.source?.requirementsSha256)&&canonicalDigest(descriptor.human_source??null)!==canonicalDigest(intent.source))
        throw new ArkBridgeError('TASK_SOURCE_CHANGED','TASK_SOURCE_CHANGED: 原准备与当前实际用户请求不一致',409);
      const intentCheck=()=>{check();sourcePin.check();const live=readTaskIntent();if(live?.mode!=='generate'||canonicalDigest(live)!==canonicalDigest(intent))throw new ArkBridgeError('TASK_INTENT_CHANGED','生成指示已变化',409);};
      let revision=input.expectedRevision,converted=null;
      if(legacy||retryPolicyUpgrade){converted=await convertOriginalUnsent(scope,held,revision,intent,intentCheck,retryPolicyUpgrade);held=converted.preparation;source=held.hostBinding;
        revision=durableStore.status(scope,input.durableJobId).revision;}
      const jobPin=pinDeliveryFile(source.jobPath,'job',source.jobSha256);
      let ready;
      try { ready=await prepareCreate(jobPin,scope,intentCheck,signal);check(); }
      catch(error) {
        intentCheck();
        if(!legacy&&error?.code==='API_PARAMETER_UNSUPPORTED'&&error.field==='reference.durationSeconds'&&error.retryable===false)
          durableStore.rejectPreparationInput(scope,held.input.preparationId,revision,intentCheck);
        throw error;
      }
      const current=()=>{check();ready.check();const live=readTaskIntent();
        if(live?.mode!=='generate'||canonicalDigest(live)!==canonicalDigest(intent))throw new ArkBridgeError('TASK_INTENT_CHANGED','生成指示已变化',409);};
      current();
      if(durableStore.status(scope,input.durableJobId).revision!==revision)throw new ArkBridgeError('DURABLE_STATE_CONFLICT','任务状态已变化',409);
      const output=resolve(dirname(jobPin.actual),ready.job.output_dir),outputDir=relativePosix(workspace,output);
      const requestId=converted?.submission?.requestId??held.legacySource?.approvalId??'request-'+input.durableJobId,jobDigest=canonicalDigest(ready.job);
      const claim={schema_version:'ark-output-claim.v2',request_id:requestId,job_id:ready.job.job_id,job_digest:jobDigest,output_dir:outputDir};
      const claimPath=resolve(output,'ark-output-claim.json');
      try{
        const previous=JSON.parse(await readFile(claimPath,'utf8'));current();
        if(!originalClaimMatches(previous,{requestId,jobId:ready.job.job_id,jobDigest,outputDir,legacySource:held.legacySource}))throw new ArkBridgeError('OUTPUT_CLAIM_DRIFT','输出属于其他请求',409);
      }catch(error){if(error.code!=='ENOENT')throw error;await writeReceipt(output,claim,'ark-output-claim.json',current);}
      current();
      const binding={sessionId:source.sessionId,taskId:source.taskId,version:source.version,workId:source.workId,
        reservationId:source.reservationId,operationId:source.operationId,jobPath:source.jobPath,jobSha256:source.jobSha256};
      if(!converted?.submission)durableStore.enqueue(scope,{durableJobId:input.durableJobId,requestId,requestKey:'intent-'+input.durableJobId,jobId:ready.job.job_id,jobDigest,
        outputDir,binding,preparationId:held.input.preparationId,intent,...(descriptor.batch?{batch:descriptor.batch}:{})},current);
      queuedDurableJobs.set(input.durableJobId,scope);pendingDispatches.set(input.durableJobId,true);
      await dispatchOriginal(input.durableJobId);
      return {...locator,status:durableStore.status(scope,input.durableJobId)};
    });
  }

  const executor = {
    async resumeExistingTask(input, { signal } = {}) {
      signal?.throwIfAborted();
      const bound = resumeBinding(input);
      const receipt = await executor.pollAndFinalize({ jobPath: bound.jobPath, approvalPath: bound.approvalPath }, { signal, boundResume: bound });
      signal?.throwIfAborted();
      if (["SUCCEEDED", "QC_FAILED", "FAILED", "EXPIRED", "CANCELLED"].includes(receipt.state) && receipt.receipt_persisted !== true) {
        throw new ArkBridgeError("RESUME_COMPLETION_RECEIPT_MISSING", "原任务已终态但回执未可靠落盘，保留输出等待共享记录恢复", 409);
      }
      return { ...receipt, resume: { schemaVersion: 1, taskId: bound.taskId, paid_post_attempts: 0, automatic_post_retries: 0 } };
    },
    async inspectGenerationPlan({ jobPath }, { signal } = {}) {
      signal?.throwIfAborted();
      const jobFile = await readJsonFile(workspace, jobPath, "job");
      const job = jobFile.value;
      if(['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job.schema_version)){
        if(!durableStore)throw new ArkBridgeError('DURABLE_HOST_REQUIRED','v6 持久生成服务未挂载',409);
        const scope=durableHost.captureScope(),check=()=>{signal?.throwIfAborted();scope.assertCurrent();assertCharacterAuthority?.();};
        const pin=pinDeliveryFile(jobPath,'job',fileDigest(jobFile.bytes)),files=await v6Files(pin,check);files.check();
        const provider=await providerForJob(job,files.check);files.check();
        return {jobId:job.job_id,jobDigest:canonicalDigest(job),jobPath,providerBinding:publicProviderBinding(provider),topic:job.topic,version:job.version,
          settings:job.settings,characterName:job.characters[0]?.character_name??null,characterRevision:job.characters[0]?.catalog_revision??null,
          characters:job.characters.map(c=>({character_name:c.character_name,catalog_revision:c.catalog_revision})),
          voiceCharacters:job.characters.filter(c=>c.uses_voice).map(c=>c.character_name),prompt:files.prompt,references:files.references,
          outputDir:relativePosix(workspace,resolve(dirname(pin.actual),job.output_dir))};
      }
      validateJob(job);
      const jobDir = dirname(jobFile.actual);
      const providerBinding = await providerForJob(job);
      const prior = ledger.conflict({ approvalId: `ark-paid-${canonicalDigest(job).slice(0,32)}`, nonce: "READ_ONLY_PLAN", jobDigest: canonicalDigest(job), outputDir: relativePosix(workspace, resolve(jobDir, job.output_dir)) });
      if (prior) throw new ArkBridgeError("GENERATION_ALREADY_SUBMITTED", `该方案已进入 ${prior.state}，请查询已有任务${prior.task_id ? ` ${prior.task_id}` : "，结果未知时不得重发"}`, 409);
      const { prompt, secondaryVoice } = await validateProductionPolicyAndPrompt({ workspace, jobDir, job });
      const dual=isDualJob(job);
      const statuses = dual ? await readCharacterStatuses(job,jobDir) : [await readHashedReference(workspace,jobDir,{path:job.character_binding.status_path,sha256:job.character_binding.status_sha256},"character_status")];
      const rights = await readHashedReference(workspace, jobDir, { path: job.rights_attestation.path, sha256: job.rights_attestation.sha256 }, "rights_attestation");
      const docs = await readHashedReference(workspace, jobDir, { path: job.docs_snapshot.index_path, sha256: job.docs_snapshot.index_sha256 }, "docs_snapshot");
      const roleFingerprint=characterCatalogFingerprint();
      const bindings=await resolveCharacters(job,signal,providerBinding), binding=bindings[0];
      const secondaryImage=await resolveSecondaryImage(job,signal);
      assertCharacterCatalogUnchanged(roleFingerprint);
      const references = [
        [jobFile.actual, fileDigest(jobFile.bytes)],
        [resolve(jobDir, job.prompt.path), job.prompt.sha256],
        [resolve(jobDir, job.locked_dialogue.path), job.locked_dialogue.sha256],
        [resolve(workspace, VIDEO_GENERATION_POLICY_PATH), job.policy_binding.sha256],
        ...statuses.map((status,i)=>[status.actual,characterBindings(job)[i].status_sha256]),
        [rights.actual, job.rights_attestation.sha256],
        [docs.actual, job.docs_snapshot.index_sha256]
      ].map(([path, sha256]) => ({path,sha256}));
      // Read-only plan snapshot. No credential, approval, nonce, admission or ledger write.
      return { jobId: job.job_id, jobDigest: canonicalDigest(job), jobPath: relativePosix(workspace, jobFile.actual),
        providerBinding: publicProviderBinding(providerBinding),
        topic: job.topic, version: job.version, settings: job.settings, characterName: binding.characterName,
        characterRevision: binding.catalogRevision,
        voiceCharacters: characterBindings(job).slice(0,secondaryVoice?2:1).map(role=>role.character_name),
        ...(isDualJob(job) ? {characters:characterBindings(job).map(({character_name,catalog_revision,image_source})=>({character_name,catalog_revision,...(image_source?{image_source}:{})}))} : {}),
        referenceIdentitySha256: canonicalDigest(secondaryImage ? bindings.map((role,i)=>({...role,...(i===1?{image_source:characterBindings(job)[1].image_source}:{})})) : bindings.length===1?binding:bindings), prompt,
        references, outputDir: relativePosix(workspace, resolve(jobDir, job.output_dir)) };
    },
    async execute(input, _unused = null, control = {}) {
      const {signal}=control;
      signal?.throwIfAborted();
      if(durableStore){
        exactKeys(input,new Set(['jobPath']),'generation_request');
        const scope=durableHost.captureScope(),captured=durableHost.capturePreparation();captured.assertCurrent();scope.assertCurrent();
        const held=durableStore.preparationSource(scope,{descriptorPath:captured.binding.preparationPath});
        if(!held?.hostBinding)throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','找不到原准备请求',409);
        const previous=held.legacySource?.preparation.hostBinding;
        const original=previous&&resolve(workspace,input.jobPath)===resolve(workspace,previous.jobPath)?previous:held.hostBinding;
        const job=pinDeliveryFile(input.jobPath,'job',original.jobSha256);
        const value=parseJsonNoDuplicates(decodeUtf8(job.bytes,'job'),'job'),locator=durableStore.originalLocator(scope,held.durableJobId);
        const current=()=>{scope.assertCurrent();captured.assertCurrent();job.check();
          const value=control.assertCurrent?.();if(value===false||value?.then){value?.catch?.(()=>{});throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','Current task changed',409);}};
        const result=await executor.durable.submitOriginal({...locator,expectedRevision:durableStore.status(scope,held.durableJobId).revision},
          {...control,assertCurrent:current});
        return {schema_version:'ark-durable-generation-receipt.v1',...result.status,workId:locator.workId,version:locator.version,task_id:value.job_id,job_path:input.jobPath};
      }
      // R69 / UR-12 (C §1): a paid request is only the durable task intent above; the approval-file path is removed.
      throw new ArkBridgeError('DURABLE_HOST_REQUIRED', '付费生成只经由原持久任务入口', 409);
    },
    async pollAndFinalize(input, { signal, boundResume = null } = {}) {
      if(durableStore!==null){
        signal?.throwIfAborted();assertCharacterAuthority?.();
        const scope=durableHost.captureScope();scope.assertCurrent();
        const jobFile=await readJsonFile(workspace,input.jobPath,'job');scope.assertCurrent();
        const prior=ledger.db.prepare('SELECT sd_id,sd_owner,sd_provider,sd_account,sd_scope,sd_binding FROM ark_submissions WHERE job_digest=?').get(canonicalDigest(jobFile.value));
        if(!prior?.sd_id)throw new ArkBridgeError('DURABLE_JOB_NOT_ENROLLED','原任务尚未显式纳入 Host 收集',409);
        const binding=JSON.parse(prior.sd_binding);
        if(fileDigest(jobFile.bytes)!==binding.jobSha256||binding.approvalPath&&input.approvalPath!==undefined&&input.approvalPath!==binding.approvalPath)throw new ArkBridgeError('RESUME_INPUT_DRIFT','状态查询与原任务绑定不一致',409);
        return durableStore.status(scope,prior.sd_id);
      }
      // R69 / UR-12 (C §1): an already-sent approval-era task is adopted into the durable collector
      // (adoptLegacyOriginal) and collected there; there is no approval-file collection path.
      throw new ArkBridgeError('DURABLE_HOST_REQUIRED', '原任务只经由持久收集读取', 409);
    },
    getSubmission(approvalId) {
      assertSafeId(approvalId, "approval_id");
      return ledger.get(approvalId) ?? null;
    },
    captureDelivery: captureDurableDelivery,
    observeEffects(callback) {
      return effects.observe(callback);
    },
    hasActiveWork(){
      if(confirmationOperations.size>0)return true;
      if(durableCollector?.hasActiveWork())return true;
      if(durableClosed)return false;
      for(const [jobId,scope] of queuedDurableJobs){
        try{if(['QUEUED','SUBMITTING'].includes(durableStore.get(scope,jobId).phase))return true;}
        catch{ /* A revoked queued admission cannot dispatch. */ }
      }
      return false;
    },
    close() {
      if(closePromise)return closePromise;
      effects.close();
      durableClosed=true;durableAbort.abort();
      const finish=()=>{deliveryContexts.disable();ledger.close();};
      if(durableCollector)return closePromise=executor.durable.stop().finally(finish);
      finish();return closePromise=Promise.resolve();
    }
  };
  if(durableStore!==null){
    durableCollector=createDurableCollector({store:durableStore,captureScope:()=>durableHost.captureScope(),
      ...(durableHost.captureOwnerScope?{captureOwnerScope:()=>durableHost.captureOwnerScope()}:{}),
      collect:collectDurableTask,reconcile:durableHost.reconcile??reconcileOriginal,
      beforeDrain:drainAdmissions,captureQueuePolicy:scope=>captureQueuePolicy(scope,{signal:durableAbort.signal}),
      verifyRegistration:(registration,record,scope)=>durableHost.verifyRegistration(registration,{...record,outputDir:resolve(workspace,record.outputDir)},scope),
      notify:async(event,scope)=>{
        await durableHost.notify(event,scope);
        // C-9: dispatch after every transition that can free capacity (anything that no longer occupies), not only on
        // the terminal four, and for every queued original job, not only the ones this process admitted.
        if(event.lifecycle&&event.lifecycle.occupiesCapacity===false&&event.phase!=='QUEUED'&&!durableClosed)drainAdmissions();
        else if(['DELIVERED','FAILED','QC_FAILED','CANCELLED'].includes(event.phase)&&pendingDispatches.size&&!durableClosed)
          void trackConfirmation(Promise.resolve().then(async()=>{for(const id of pendingDispatches.keys())await dispatchOriginal(id);})).catch(()=>{});
      },
      configured:durableHost.configured??2,verifiedLimit:durableHost.verifiedLimit??null});
    const originalScope=(input,cancel=false)=>{
      exactKeys(input,new Set(['workId','version','durableJobId',...(cancel?['expectedRevision']:[])]),'original_generation');
      const scope=captureOriginalScope({durableJobId:input.durableJobId}),bound=durableStore.originalLocator(scope,input.durableJobId);
      if(input.workId!==bound.workId||input.version!==bound.version)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','状态定位不属于原作品版本',409);
      return scope;
    };
    executor.durable=Object.freeze({
      start:()=>durableCollector.start(),stop:async()=>{
        effects.close();
        durableClosed=true;durableAbort.abort();
        try{await durableCollector.stop();}
        catch(error){if(error!==durableAbort.signal.reason)throw error;}
        finally{await Promise.allSettled([...confirmationOperations]);}
      },
      tick:()=>durableCollector.tick(),idle:async()=>{await admissionsDrain;await durableCollector.idle();},
      status:jobId=>durableStore.status(captureOriginalScope({durableJobId:jobId}),jobId),
      readOriginal:input=>{const scope=originalScope(input);return {...durableStore.originalLocator(scope,input.durableJobId),
        status:statusWithCost(scope,input.durableJobId,durableStore.status(scope,input.durableJobId))};},
      readJobOriginal:(input,control)=>trackConfirmation(readJobOriginal(input,control)),
      resumeOriginal:(input,control)=>trackConfirmation(resumeOriginal(input,control)),
      adoptLegacyOriginal:(input,control)=>trackConfirmation(adoptLegacyOriginal(input,control)),
      readOriginalQuote:(input,control)=>trackConfirmation(readOriginalQuote(input,control)),
      // Explicit UI request only. Reuse the original provider/credential and one bounded List GET; never query price/balance.
      readAccountOriginal:async(input,control)=>{
        const scope=originalScope(input),check=()=>{
          control.signal?.throwIfAborted();control.assertCurrent();scope.assertCurrent?.();assertOriginalScope(scope);
        };
        check();
        const facts=durableStore.costFacts(scope,input.durableJobId);
        const prepared=facts?null:durableStore.preparationSource(scope,{durableJobId:input.durableJobId});
        if(!facts&&!prepared)throw new ArkBridgeError('QUERY_UNAVAILABLE','原任务配置暂不可读',409);
        const pin=facts?pinDeliveryFile(facts.jobPath,'job',facts.jobSha256)
          :pinDeliveryFile(prepared.input.descriptorPath,'preparation',prepared.input.descriptorSha256);
        const data=parseJsonNoDuplicates(decodeUtf8(pin.bytes,'account_source'),'account_source');
        const job=facts?data:data.job;
        const jobPin=facts?pin:pinDeliveryFile(data.job_path,'job');
        if(!facts&&canonicalDigest(parseJsonNoDuplicates(decodeUtf8(jobPin.bytes,'job'),'job'))!==canonicalDigest(job))
          throw new ArkBridgeError('PREPARATION_DRIFT','原任务文件与准备不一致',409);
        const current=()=>{check();pin.check();jobPin.check();};
        const provider=await providerForJob(job,current);current();
        if(canonicalDigest(provider)!==scope.providerKey)throw new ArkBridgeError('PROVIDER_BINDING_DRIFT','原配置范围不一致',409);
        const credential=await credentialForProvider(provider);current();
        const to=now(),from=to-7*86400000,tasks=[];
        let complete=false,reason=null;
        const text=(value,max)=>typeof value==='string'&&value.length>0&&value.length<=max&&!CONTROL.test(value);
        const id=value=>text(value,200)&&/^[A-Za-z0-9._:-]+$/.test(value);
        try{
          const url=new URL(provider.baseUrl+'/contents/generations/tasks');
          url.searchParams.set('page_num','1');url.searchParams.set('page_size','100');
          const response=await fetchImpl(url.href,{method:'GET',redirect:'error',headers:{authorization:'Bearer '+credential},
            signal:AbortSignal.any([control.signal??durableAbort.signal,AbortSignal.timeout(Math.min(requestTimeoutMs,15000))])});
          current();
          if(response.status!==200)throw new Error('ACCOUNT_QUERY_UNAVAILABLE');
          const value=await responseJson(response,2*1024*1024,'account_response');current();
          if(!Array.isArray(value?.items)||value.items.length>100||!Number.isSafeInteger(value.total)||value.total<value.items.length)
            throw new Error('ACCOUNT_QUERY_INVALID');
          complete=value.total===value.items.length;
          const seen=new Set();
          for(const row of value.items){
            if(!id(row?.id)||seen.has(row.id)||!Number.isSafeInteger(row.created_at)||row.created_at<0||!text(row.model,200)
              ||!['queued','running','cancelled','succeeded','failed','expired'].includes(row.status)){complete=false;continue;}
            seen.add(row.id);
            const created=row.created_at*1000;
            if(created<from||created>=to)continue;
            let usage=null;
            if(row.usage!=null){
              if(['completion_tokens','total_tokens'].every(key=>Number.isSafeInteger(row.usage[key])&&row.usage[key]>=0))
                usage={completionTokens:row.usage.completion_tokens,totalTokens:row.usage.total_tokens};
              else complete=false;
            }
            tasks.push({providerTaskId:row.id,createdAt:new Date(created).toISOString(),status:row.status,model:row.model,usage,jobId:null,runId:null});
          }
          const bound=new Map(durableStore.accountTaskBindings(scope,tasks.map(task=>task.providerTaskId)).map(row=>[row.taskId,row.jobId]));
          for(const task of tasks)task.jobId=bound.get(task.providerTaskId)??null;
          tasks.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.providerTaskId.localeCompare(b.providerTaskId));
        }catch{
          current();complete=false;
          reason={reasonId:'NETWORK_OFFLINE',text:'最近的生成任务暂时无法完整读取。',nextAction:'可稍后手动重新读取，费用以火山引擎账单为准。',nextActionKind:'NONE'};
        }
        current();
        return {schema_version:'huizuo-seedance-account-view.v1',readAt:new Date(to).toISOString(),
          window:{from:new Date(from).toISOString(),to:new Date(to).toISOString()},complete,tasks,
          billingCentre:{label:'火山引擎费用中心',url:'https://console.volcengine.com/finance/account-overview'},reason};
      },
      cancelOriginalAndWait:async input=>{
        const scope=originalScope(input,true);
        await durableCollector.cancelAndWait(scope,input.durableJobId,input.expectedRevision);
        scope.assertCurrent?.();
        return {...durableStore.originalLocator(scope,input.durableJobId),status:durableStore.status(scope,input.durableJobId)};
      },
      cancelOriginal:input=>{const scope=originalScope(input,true);durableCollector.cancel(scope,input.durableJobId,input.expectedRevision);return {...durableStore.originalLocator(scope,input.durableJobId),status:durableStore.status(scope,input.durableJobId)};},
      submitOriginal:(input,control)=>{
        const pending=executeTail.then(()=>submitOriginal(input,control));executeTail=pending.catch(()=>{});
        return trackConfirmation(pending);
      },
      // Compatibility callable only: performs the same task-intent submit, with no confirmation producer.
      confirmOriginal:(input,control)=>executor.durable.submitOriginal(input,control),
      async resolveOriginalVideo(ref,provider,control,onGet){
        const scope=durableHost.captureScope();
        if(canonicalDigest(provider)!==scope.providerKey)throw new ArkBridgeError('PROVIDER_BINDING_DRIFT','参考素材配置已变化',409);
        const check=()=>{scope.assertCurrent();control.signal?.throwIfAborted();control.assertPreparationAuthority();};
        check();
        const rows=durableStore.listOriginal(scope);
        const resolved=await originalVideoReference(ref,rows,scope.accountKey,
          id=>captureDurableDelivery(id,{signal:control.signal,assertCurrent:check}),
          async taskId=>{
            const credential=await credentialForProvider(provider);check();
            const response=await fetchImpl(provider.baseUrl+'/contents/generations/tasks/'+encodeURIComponent(taskId),{
              method:'GET',redirect:'error',headers:{authorization:'Bearer '+credential},
              signal:AbortSignal.any([control.signal??durableAbort.signal,AbortSignal.timeout(requestTimeoutMs)])});
            check();
            if(!response.ok)throw new ArkBridgeError('ORIGINAL_VIDEO_REFERENCE_UNAVAILABLE','原生成视频查询不可用',409);
            const result=await responseJson(response,1024*1024,'task_query');
            onGet();return result;
          },now);
        check();return resolved;
      },
      persistPreparation,
      locatePreparation:(taskId,version)=>durableStore.locatePreparation(durableHost.captureOwnerScope?.()??durableHost.captureScope(),taskId,version),
      loadPreparation:descriptorPath=>{
        const scope=captureOriginalScope({descriptorPath}),held=durableStore.preparationSource(scope,{descriptorPath});
        if(!held?.hostBinding)return null;
        if(held.input.step==='CANCELLED')throw new ArkBridgeError('PREPARATION_CANCELLED','原准备已取消',409);
        const captured=durableHost.capturePreparation(),b=captured.binding,owner=durableHost.readOwner();captured.assertCurrent();scope.assertCurrent();
        if(b.workId!==held.hostBinding.workId||'V'+b.version!==held.hostBinding.version||b.task?.sessionId!==held.input.sessionId||
          b.task.taskId!==held.input.taskId||b.reservationId!==held.hostBinding.reservationId||b.operationId!==held.hostBinding.operationId||
          owner.ownerId!==held.input.snapshot.owner_id)
          throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','持久准备不属于当前原作品与会员代次',409);
        return {durableJobId:held.durableJobId,revision:held.revision,sha256:held.input.descriptorSha256,descriptorSha256:held.input.descriptorSha256,
          sessionId:held.input.sessionId,sourceRoot:held.hostBinding.sourceRoot,snapshot:held.input.snapshot,
          preparationSha256:held.input.preparationSha256,step:held.input.step};
      },
      cancel:jobId=>durableCollector.cancel(captureOriginalScope({durableJobId:jobId}),jobId),
      savePreparation:(input,verify)=>durableStore.savePreparation(durableHost.captureScope(),input,verify),
      advancePreparation:(...args)=>durableStore.advancePreparation(captureOriginalScope({preparationId:args[0]}),...args),
      enqueue:(input,verify)=>{const scope=captureOriginalScope({durableJobId:input.durableJobId}),result=durableStore.enqueue(scope,input,verify);queuedDurableJobs.set(result.durableJobId,scope);return result;},
      adoptLegacy:(input,verify)=>durableStore.adoptLegacy(durableHost.captureScope(),input,verify)
    });
  }
  return executor;
}
