import { validProductionRecord, productionRecordFromEvent } from './production-record.js';
import { PLATFORMS } from '../../dsh-platform-publish/lib/platform-registry.js';
export const DELIVERY_PROJECTION_KEY = "baishangDeliveryResults";
export const MAX_PROJECTED_TURNS = 64;
export const STATUS_CONTINUATION_DETAIL_SUFFIX = "原提交账号以原回执为准；本次观测账号未核验。";

const DELIVERY_META_KIND = "baishang.delivery-result.v1";
const TOOL_SCHEMA = "baishang-delivery-tool-payload.v1";
const HEX64 = /^[0-9a-f]{64}$/u;
const TRUSTED_HEADLINES = {
  PRODUCED_LOCAL: "视频已产出。",
  SOURCE_MECHANICAL_QC_PASSED: "源视频机械检查已通过，内容质检尚未完成。",
  COMPLETED_LOCAL: "已完成本地内容交付，尚未发布。",
  WAITING_HUMAN_APPROVAL: "内容包已准备完成，等待人工审批。",
  NEEDS_REVISION: "本版需要返修，已停止进入发布。",
  BLOCKED: "当前任务已停在阻断状态。",
  MIXED: "任务已处理，三平台状态不一致。",
  PUBLISHED_VERIFIED: "已完成生成与三平台发布核验。"
};
const TRUSTED_SUMMARIES = {
  PRODUCED_LOCAL: "本地视频文件已验证可交付；质检、字幕、封面和发布状态分别列出。",
  SOURCE_MECHANICAL_QC_PASSED: "仅记录源视频机械检查通过；不代表无字幕母版、口播一致性、包装、内容质检或发布核验通过。",
  COMPLETED_LOCAL: "本地交付文件和质检状态已通过报告校验；未形成三平台最终公开发布结论。",
  WAITING_HUMAN_APPROVAL: "本地内容包已验证，发布仍等待人工审批。",
  NEEDS_REVISION: "质检或任务状态要求返修，未进入最终发布结论。",
  BLOCKED: "任务处于阻断状态；不得据此认定任何平台已最终公开。",
  MIXED: "各平台结构化状态不一致，按平台逐项展示；不得外推为三平台已发布。",
  PUBLISHED_VERIFIED: "抖音、视频号和快手均已通过固定证据验证器的最终公开核验。"
};
const SELECTED_PLATFORM_TEXT = {
  MIXED: ["任务已处理，所选平台状态不一致。", "所选平台结构化状态不一致，按平台逐项展示；不得外推到未请求平台。"],
  PUBLISHED_VERIFIED: ["已完成所选平台发布核验。", "所有且仅有本次请求的平台已通过固定证据验证器的最终公开核验。"]
};
const TRUSTED_PLATFORM_DETAILS = {
  "未要求发布": "本报告不包含发布动作。",
  "未提交": "未发现已提交或已公开证据。",
  "等待人工审批": "尚待人工审批。",
  "已提交，非最终公开状态": "仅确认提交，不等于公开发布。",
  "审核中，非最终公开状态": "仍在审核，未形成最终公开证据。",
  "已发布并完成最终公开核验": "最终公开状态已经固定证据验证器核验。",
  "平台已拒绝": "平台拒绝，未形成公开发布。",
  "最终状态核验受阻": "最终公开状态无法完成核验。",
  "状态未知": "没有足够证据判断最终公开状态。"
};
const PLATFORM_LABELS = {douyin:"抖音",wechat_channels:"视频号",kuaishou:"快手",xiaohongshu:"小红书"};
const TRUSTED_PLATFORM_NAMES = new Set([...PLATFORMS.map(id=>PLATFORM_LABELS[id]??id), "小红书"]);
const PLATFORM_KEYS = new Set(["name", "status", "account", "observed_at", "detail", "account_id", "account_nickname", "published_at", "submitted_video_sha256", "cover"]);

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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

function validAccount(value) {
  return typeof value === "string" && value.length <= 300 && value.trim().length > 0;
}

function validPlatform(item) {
  if (
    !object(item) ||
    typeof item.name !== "string" ||
    typeof item.status !== "string" ||
    !validAccount(item.account) ||
    typeof item.observed_at !== "string" ||
    typeof item.detail !== "string"
  ) return false;
  if (Object.keys(item).some((key) => !PLATFORM_KEYS.has(key))) return false;
  if (item.name === "小红书" && !["未要求发布", "未提交", "等待人工审批"].includes(item.status)) return false;
  const originalDetail = TRUSTED_PLATFORM_DETAILS[item.status];
  const continuation = ["已提交，非最终公开状态", "审核中，非最终公开状态", "最终状态核验受阻", "状态未知"].includes(item.status) &&
    HEX64.test(item.submitted_video_sha256 ?? "") && item.account_id == null && item.account_nickname == null &&
    item.detail === originalDetail + STATUS_CONTINUATION_DETAIL_SUFFIX;
  if (!TRUSTED_PLATFORM_NAMES.has(item.name) || (originalDetail !== item.detail && !continuation)) return false;
  for (const key of ["account_id", "account_nickname"]) {
    if (Object.hasOwn(item, key) && item[key] !== null && !validAccount(item[key])) return false;
  }
  if (Object.hasOwn(item, "published_at") && item.published_at !== null && !validIsoTimestamp(item.published_at)) return false;
  const observed = item.observed_at === "未核验" || validIsoTimestamp(item.observed_at);
  if (!observed) return false;
  return item.status === "已发布并完成最终公开核验"
    ? item.account !== "UNKNOWN" && item.observed_at !== "未核验"
    : true;
}

export function isUnverifiedCover(cover) {
  // The current publisher has no trusted final-cover comparison receipt.
  return object(cover) && Object.keys(cover).length === 3 &&
    ["status", "reason", "evidence_ref"].every(key => Object.hasOwn(cover, key)) &&
    cover.status === "NOT_VERIFIED" && cover.reason === "FINAL_COVER_EVIDENCE_UNAVAILABLE" && cover.evidence_ref === null;
}

export function validContentBinding(record) {
  if (!Array.isArray(record.platforms) || record.platforms.some(p => !p || typeof p !== "object" || Array.isArray(p) ||
    (Object.hasOwn(p, "cover") && !isUnverifiedCover(p.cover)) || (Object.hasOwn(p, "submitted_video_sha256") && (
    !/^[0-9a-f]{64}$/u.test(p.submitted_video_sha256 ?? "") ||
    !["已提交，非最终公开状态", "审核中，非最终公开状态", "状态未知", "最终状态核验受阻"].includes(p.status) ||
    !Array.isArray(record.files) || !record.files.some(f => f?.kind === "video" && f?.sha256 === p.submitted_video_sha256)
  )))) return false;
  if (!Object.hasOwn(record, "content")) return true; // Historical records remain readable.
  const c = record.content;
  const keys = ["version", "video_sha256", "subtitle_sha256", "qc_status", "technical_status", "subtitle_sync_status"];
  if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== keys.length ||
      !keys.every(key => Object.hasOwn(c, key)) || typeof c.version !== "string" || !c.version.trim() || c.version.length > 80) return false;
  if (!/^[0-9a-f]{64}$/u.test(c.video_sha256 ?? "") ||
      (c.subtitle_sha256 !== null && !/^[0-9a-f]{64}$/u.test(c.subtitle_sha256 ?? ""))) return false;
  if (!["PASS", "FAIL", "BLOCKED", "NOT_RUN", "NOT_APPLICABLE"].includes(c.qc_status) ||
      !["PASS", "FAIL", "NOT_RUN"].includes(c.technical_status) ||
      !["PASS", "FAIL", "NOT_VERIFIED", "NEEDS_REVIEW", "NOT_APPLICABLE"].includes(c.subtitle_sync_status)) return false;
  if (["COMPLETED_LOCAL", "WAITING_HUMAN_APPROVAL", "PUBLISHED_VERIFIED"].includes(record.status) && c.qc_status !== "PASS") return false;
  if (["FAIL", "BLOCKED"].includes(c.qc_status) && !["PRODUCED_LOCAL", "NEEDS_REVISION", "BLOCKED"].includes(record.status)) return false;
  if (record.status === "SOURCE_MECHANICAL_QC_PASSED" && !["NOT_RUN", "NOT_APPLICABLE"].includes(c.qc_status)) return false;
  if (record.video_identity?.video_sha256 !== undefined && record.video_identity.video_sha256 !== c.video_sha256) return false;
  if (c.qc_status === "PASS" && (c.technical_status !== "PASS" ||
      c.subtitle_sync_status !== (c.subtitle_sha256 === null ? "NOT_APPLICABLE" : "PASS"))) return false;
  return Array.isArray(record.files) && record.files.some(f => f?.kind === "video" && f?.sha256 === c.video_sha256) &&
    (c.subtitle_sha256 === null || record.files.some(f => f?.kind !== "video" && f?.sha256 === c.subtitle_sha256));
}

export function validDeliveryProjectionRecord(record) {
  if (validProductionRecord(record)) return true;
  if (!object(record) || record.schema_version !== TOOL_SCHEMA || !validContentBinding(record)) return false;
  if (record.status === "PRODUCED_LOCAL" && !record.files?.some(f=>f.kind==="video")) return false;
  if (Object.hasOwn(record, "video_identity") && record.video_identity !== null && !validVideoIdentity(record.video_identity)) return false;
  if (typeof record.source_input_path !== "string" || !HEX64.test(record.source_input_sha256 ?? "")) return false;
  const selectedText = SELECTED_PLATFORM_TEXT[record.status];
  const selectedScope = selectedText?.[0] === record.headline;
  if (
    typeof record.headline !== "string" ||
    typeof record.summary !== "string" ||
    typeof record.status !== "string" ||
    (record.content && record.status === "COMPLETED_LOCAL" ? "已完成本地内容交付。" : selectedScope ? selectedText[0] : TRUSTED_HEADLINES[record.status]) !== record.headline ||
    ((selectedScope ? selectedText[1] : TRUSTED_SUMMARIES[record.status]) !== record.summary &&
      !(record.status === "BLOCKED" && record.summary.length <= 1300 &&
        record.summary.startsWith(TRUSTED_SUMMARIES.BLOCKED + "\n任务说明：")))
  ) return false;
  if (!Array.isArray(record.platforms) || record.platforms.length > 128) return false;
  if (!Array.isArray(record.files) || record.files.length < 1 || record.files.length > 24) return false;
  const platformNames = new Set(record.platforms.map((item) => item?.name));
  if (platformNames.size !== record.platforms.length || !record.platforms.every(validPlatform)) return false;
  if (platformNames.has("小红书") && (["MIXED", "PUBLISHED_VERIFIED"].includes(record.status) ||
      record.platforms.some((item) => !["未要求发布", "未提交", "等待人工审批"].includes(item?.status)))) return false;
  const requested = record.platforms.filter((item) => item.status !== "未要求发布");
  const allRequestedPublished = requested.length > 0 && requested.every((item) => item.status === "已发布并完成最终公开核验");
  if (record.status !== "PRODUCED_LOCAL" && (record.status === "PUBLISHED_VERIFIED") !== allRequestedPublished) return false;
  if (record.status === "SOURCE_MECHANICAL_QC_PASSED" && record.platforms.some((item) => !["未要求发布", "未提交"].includes(item?.status))) return false;
  return record.files.every((file) => (
    object(file) &&
    typeof file.label === "string" &&
    typeof file.path === "string" &&
    typeof file.name === "string" &&
    typeof file.kind === "string" &&
    HEX64.test(file.sha256 ?? "") &&
    typeof file.mime === "string" &&
    typeof file.icon === "string" &&
    Number.isSafeInteger(file.size) && file.size >= 0 &&
    Number.isSafeInteger(file.mtimeMs) && file.mtimeMs >= 0 &&
    typeof file.token === "string"
  ));
}

/** Old text remains a readable alias; presentation describes the actual scope. */
export function normalizeDeliveryProjectionText(record) {
  const selected=SELECTED_PLATFORM_TEXT[record?.status];
  return record?.schema_version===TOOL_SCHEMA&&selected&&record.headline===TRUSTED_HEADLINES[record.status]&&
    record.summary===TRUSTED_SUMMARIES[record.status]?{...record,headline:selected[0],summary:selected[1]}:record;
}

export function deliveryProjectionRecordFromEvent(event) {
  const production = productionRecordFromEvent(event);
  if (production) return production;
  const data = event?.data;
  const message = data?.message;
  const source = message?.source;
  const content = message?.content;
  const block = content?.[0];
  if (
    !object(event) ||
    event.type !== "tool/result" ||
    !Number.isSafeInteger(event.seq) ||
    event.seq < 0 ||
    !Number.isSafeInteger(data?.turn) ||
    data.turn < 0 ||
    !Number.isSafeInteger(data?.step) ||
    data.step < 0 ||
    !object(message) ||
    typeof message.id !== "string" ||
    message.id.length === 0 ||
    message.role !== "user" ||
    !object(source) ||
    source.kind !== "tool" ||
    typeof source.callId !== "string" ||
    source.callId.length === 0 ||
    !Array.isArray(content) ||
    content.length !== 1 ||
    !object(block) ||
    block.type !== "tool-result" ||
    block.toolCallId !== source.callId ||
    !Array.isArray(block.content) ||
    (block.isError !== undefined && typeof block.isError !== "boolean") ||
    block.isError === true ||
    data.error !== undefined
  ) return null;
  const meta = data.meta;
  if (!object(meta) || meta.kind !== DELIVERY_META_KIND || !validDeliveryProjectionRecord(meta.record)) return null;
  return { ...normalizeDeliveryProjectionText(meta.record), seq: event.seq };
}

function projectionKey(record,turn) {
  return record?.work_ref?`work:${record.work_ref.workId}`:record?.task_id?`task:${record.task_id}`:`turn:${turn}`;
}

function parseProjectionState(value) {
  if (!object(value) || Object.keys(value).length !== 1 || !Array.isArray(value.turns) || value.turns.length > MAX_PROJECTED_TURNS) {
    throw new TypeError("invalid baishang delivery-results projection state");
  }
  let previousTurn = -1;
  const seen = new Set();
  for (const entry of value.turns) {
    if (
      !object(entry) ||
      Object.keys(entry).length !== 2 ||
      !Number.isSafeInteger(entry.turn) ||
      entry.turn < 0 ||
      entry.turn < previousTurn ||
      seen.has(projectionKey(entry.record,entry.turn)) ||
      !validDeliveryProjectionRecord(entry.record) ||
      !Number.isSafeInteger(entry.record.seq) ||
      entry.record.seq < 0
    ) throw new TypeError("invalid baishang delivery-results projection row");
    previousTurn = entry.turn;
    seen.add(projectionKey(entry.record,entry.turn));
  }
  return {turns:value.turns.map(entry=>({...entry,record:normalizeDeliveryProjectionText(entry.record)}))};
}

const projectionSchema = Object.freeze({ parse: parseProjectionState });

export function applyDeliveryProjection(state, event) {
  const record = deliveryProjectionRecordFromEvent(event);
  if (record === null) return state;
  const turn = event.data.turn;
  const existingIndex = state.turns.findIndex((entry) =>
    projectionKey(entry.record,entry.turn)===projectionKey(record,turn));
  if (existingIndex >= 0 && (state.turns[existingIndex].record.seq >= record.seq ||
      record.work_ref && state.turns[existingIndex].record.work_ref.version > record.work_ref.version)) return state;

  const nextEntry = { turn: existingIndex >= 0 ? state.turns[existingIndex].turn : turn, record };
  const turns = existingIndex >= 0
    ? state.turns.map((entry, index) => index === existingIndex ? nextEntry : entry)
    : [...state.turns, nextEntry];
  turns.sort((left, right) => left.turn - right.turn);
  const bounded = turns.length > MAX_PROJECTED_TURNS ? turns.slice(-MAX_PROJECTED_TURNS) : turns;
  if (!bounded.includes(nextEntry)) return state;
  return { turns: bounded };
}

export const deliveryResultsProjectionDefinition = Object.freeze({
  key: DELIVERY_PROJECTION_KEY,
  stateVersion: 2,
  stateSchema: projectionSchema,
  init: () => ({ turns: [] }),
  apply: applyDeliveryProjection,
  wire: Object.freeze({
    viewSchema: projectionSchema,
    view: parseProjectionState
  })
});
import { validVideoIdentity } from "./video-identity.js";
