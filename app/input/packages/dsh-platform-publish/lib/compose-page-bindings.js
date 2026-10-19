import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  unlink,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { types as utilTypes } from "node:util";
import { getPlatformRegistration } from "./platform-registry.js";

export const COMPOSE_PAGE_BINDING_SCHEMA = "baishang-compose-page-binding.v1";
export const COMPOSE_PAGE_BINDING_STATE_SCHEMA = "baishang-compose-page-binding-state.v1";
export const COMPOSE_PAGE_BINDING_SCOPE_SCHEMA = "baishang-compose-page-binding-scope.v1";
export const COMPOSE_PAGE_BINDING_STATES = Object.freeze({
  OWNED: "OWNED",
  FILE_BOUND: "FILE_BOUND",
  PREPARED: "PREPARED",
  TERMINAL: "TERMINAL",
});
export const COMPOSE_PAGE_BINDING_SCOPE_KINDS = Object.freeze({
  SOURCE_VIDEO: "SOURCE_VIDEO",
  PACKAGE: "PACKAGE",
});

const BINDING_KEYS = Object.freeze([
  "intent_id",
  "package_id",
  "source_video_sha256",
  "platform",
  "target_id",
  "origin",
  "path",
  "upload_idempotency_key",
]);
const OWNER_KEYS = Object.freeze([
  "schema_version",
  "binding_id",
  ...BINDING_KEYS,
  "created_at",
]);
const STATE_KEYS = Object.freeze([
  "schema_version",
  "binding_id",
  "revision",
  "state",
  "video_file_binding_sha256",
  "resume_state_sha256",
  "submit_attempt_count",
  "previous_state_sha256",
  "updated_at",
]);
const SCOPE_KEYS = Object.freeze([
  "schema_version",
  "scope_kind",
  "scope_key",
  "platform",
  "scope_value",
  "revision",
  "owner_key",
  "binding_id",
  "intent_id",
  "previous_claim_sha256",
  "claimed_at",
]);
const HEX64 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/u;
const SAFE_PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u;
const SAFE_TARGET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/u;
const CONTROL_OR_BACKSLASH = /[\u0000-\u001f\u007f\\]/u;
const SENSITIVE_RESUME_TEXT = /(?:cookie|token|secret|auth|query)/iu;
const QUERY_PARAMETER_TEXT = /[?&][^=&#\s]{1,200}=/u;
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const READ_FLAGS = fsConstants.O_RDONLY | NO_FOLLOW;
const WRITE_EXCLUSIVE_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NO_FOLLOW;
const MAX_RECORD_BYTES = 16_384;

export class ComposePageBindingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ComposePageBindingError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new ComposePageBindingError(code, message);
}

function isPlainDataRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value) || utilTypes.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Object.values(descriptors).every((descriptor) => Object.hasOwn(descriptor, "value"));
}

function assertExactKeys(value, keys, label) {
  if (!isPlainDataRecord(value) || Object.keys(value).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(value, key))) {
    fail("COMPOSE_PAGE_BINDING_FIELDS_INVALID", `${label}字段集合不精确`);
  }
}

function assertSafeString(value, pattern, label) {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", `${label}无效`);
  }
  return value;
}

function assertIso(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", `${label}不是规范ISO时间`);
  }
  return value;
}

function canonicalBytes(value, keys) {
  return Buffer.from(`${JSON.stringify(Object.fromEntries(keys.map((key) => [key, value[key]])))}\n`, "utf8");
}

function canonicalJsonValue(value, seen = new WeakSet(), depth = 0, fieldKey = null) {
  if (depth > 16) fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "resume_state嵌套过深");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "resume_state包含非有限数值");
    return value;
  }
  if (typeof value === "string") {
    const currentSessionAccountEnum = value === 'CURRENT_AUTHENTICATED_SESSION' &&
      (fieldKey === 'account' || fieldKey === 'account_claim_key');
    if (value.length > 4_096 || CONTROL_OR_BACKSLASH.test(value) ||
        (!currentSessionAccountEnum && SENSITIVE_RESUME_TEXT.test(value)) || QUERY_PARAMETER_TEXT.test(value)) {
      fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_SENSITIVE", "resume_state包含禁止的敏感值");
    }
    return value;
  }
  if (typeof value !== "object" || value === null || utilTypes.isProxy(value) || seen.has(value)) {
    fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "resume_state必须是无环plain JSON");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => canonicalJsonValue(entry, seen, depth + 1));
    }
    if (!isPlainDataRecord(value)) {
      fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "resume_state对象必须是plain data record");
    }
    const output = {};
    for (const key of Object.keys(value).sort()) {
      if (!key || key.length > 200 || CONTROL_OR_BACKSLASH.test(key) || SENSITIVE_RESUME_TEXT.test(key)) {
        fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_SENSITIVE", "resume_state包含禁止的敏感key");
      }
      output[key] = canonicalJsonValue(value[key], seen, depth + 1, key);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

function canonicalPreparedState(value) {
  if (!isPlainDataRecord(value)) {
    fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "resume_state顶层必须是plain data record");
  }
  const normalized = canonicalJsonValue(value);
  const bytes = Buffer.from(`${JSON.stringify(normalized)}\n`, "utf8");
  if (bytes.length === 0 || bytes.length > MAX_RECORD_BYTES) {
    fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "resume_state规范JSON必须不超过16KB");
  }
  return { value: normalized, bytes, sha256: digest(bytes) };
}

function deepFreezeJson(value) {
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) deepFreezeJson(entry);
    Object.freeze(value);
  }
  return value;
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeBinding(input) {
  assertExactKeys(input, BINDING_KEYS, "binding");
  const intentId = assertSafeString(input.intent_id, SAFE_ID, "intent_id");
  const packageId = assertSafeString(input.package_id, SAFE_PACKAGE_ID, "package_id");
  if (typeof input.source_video_sha256 !== "string" || !HEX64.test(input.source_video_sha256)) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "source_video_sha256必须是小写SHA-256");
  }
  if (!getPlatformRegistration(input.platform)) fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "platform未登记");
  const targetId = assertSafeString(input.target_id, SAFE_TARGET_ID, "target_id");
  const uploadIdempotencyKey = assertSafeString(
    input.upload_idempotency_key,
    SAFE_ID,
    "upload_idempotency_key",
  );
  let parsedOrigin;
  try {
    parsedOrigin = new URL(input.origin);
  } catch {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "origin无效");
  }
  if (typeof input.origin !== "string" || !["https:", "http:"].includes(parsedOrigin.protocol) ||
      parsedOrigin.username || parsedOrigin.password || parsedOrigin.origin !== input.origin ||
      parsedOrigin.pathname !== "/" || parsedOrigin.search || parsedOrigin.hash) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "origin必须是无凭据、无路径的规范HTTP(S) origin");
  }
  if (typeof input.path !== "string" || !input.path.startsWith("/") || input.path.startsWith("//") ||
      input.path.length > 2_000 || CONTROL_OR_BACKSLASH.test(input.path) || input.path.includes("?") ||
      input.path.includes("#")) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "path必须是无查询与片段的同源绝对路径");
  }
  const parsedPath = new URL(input.path, input.origin);
  if (parsedPath.origin !== input.origin || parsedPath.pathname !== input.path || parsedPath.search || parsedPath.hash) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "path不是规范同源路径");
  }
  return Object.freeze({
    intent_id: intentId,
    package_id: packageId,
    source_video_sha256: input.source_video_sha256,
    platform: input.platform,
    target_id: targetId,
    origin: input.origin,
    path: input.path,
    upload_idempotency_key: uploadIdempotencyKey,
  });
}

function bindingId(binding) {
  return digest(canonicalBytes(binding, BINDING_KEYS));
}

function ownerKey(binding) {
  return digest(Buffer.from(`${binding.intent_id}\n${binding.platform}\n`, "utf8"));
}

function scopeDescriptors(binding) {
  return Object.freeze([
    Object.freeze({
      scope_kind: COMPOSE_PAGE_BINDING_SCOPE_KINDS.SOURCE_VIDEO,
      platform: binding.platform,
      scope_value: binding.source_video_sha256,
    }),
    Object.freeze({
      scope_kind: COMPOSE_PAGE_BINDING_SCOPE_KINDS.PACKAGE,
      platform: binding.platform,
      scope_value: binding.package_id,
    }),
  ]);
}

function scopeKey(descriptor) {
  return digest(Buffer.from(
    `${descriptor.scope_kind}\n${descriptor.platform}\n${descriptor.scope_value}\n`,
    "utf8",
  ));
}

function normalizeIntentPlatformLookup(input) {
  assertExactKeys(input, ["intent_id", "platform"], "intent/platform lookup");
  const intentId = assertSafeString(input.intent_id, SAFE_ID, "intent_id");
  if (!getPlatformRegistration(input.platform)) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "platform未登记");
  }
  return Object.freeze({ intent_id: intentId, platform: input.platform });
}

function normalizeScopeLookup(input) {
  assertExactKeys(input, ["intent_id", "package_id", "source_video_sha256", "platform"], "scope lookup");
  const intentId = assertSafeString(input.intent_id, SAFE_ID, "intent_id");
  const packageId = assertSafeString(input.package_id, SAFE_PACKAGE_ID, "package_id");
  if (typeof input.source_video_sha256 !== "string" || !HEX64.test(input.source_video_sha256)) {
    fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "source_video_sha256必须是小写SHA-256");
  }
  if (!getPlatformRegistration(input.platform)) fail("COMPOSE_PAGE_BINDING_INPUT_INVALID", "platform未登记");
  return Object.freeze({
    intent_id: intentId,
    package_id: packageId,
    source_video_sha256: input.source_video_sha256,
    platform: input.platform,
  });
}

function ownerPath(root, key) {
  return join(root, `${key}.owner.json`);
}

function statePath(root, key, revision) {
  return join(root, `${key}.state.${String(revision).padStart(6, "0")}.json`);
}

function scopePath(root, key, revision) {
  return join(root, `${key}.scope.${String(revision).padStart(6, "0")}.json`);
}

function preparedPath(root, key) {
  return join(root, `${key}.prepared.json`);
}

function lockPath(root, key) {
  return join(root, `${key}.lock`);
}

async function assertPrivateDirectory(path, { create = false } = {}) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  let metadata;
  try {
    metadata = await lstat(path);
  } catch {
    fail("COMPOSE_PAGE_BINDING_ROOT_UNSAFE", "页面归属目录不可用");
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || (metadata.mode & 0o777) !== 0o700) {
    fail("COMPOSE_PAGE_BINDING_ROOT_UNSAFE", "页面归属目录必须是0700真实目录");
  }
}

async function syncDirectory(path) {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY);
    await handle.sync();
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function writeExclusiveBytes(path, bytes) {
  let handle;
  let created = false;
  let complete = false;
  try {
    handle = await open(path, WRITE_EXCLUSIVE_FLAGS, 0o600);
    created = true;
    await handle.writeFile(bytes);
    await handle.chmod(0o600);
    await handle.sync();
    const metadata = await handle.stat();
    if (!metadata.isFile() || (metadata.mode & 0o777) !== 0o600) {
      fail("COMPOSE_PAGE_BINDING_RECORD_UNSAFE", "页面归属记录必须是0600普通文件");
    }
    complete = true;
    return { bytes, sha256: digest(bytes) };
  } finally {
    await handle?.close().catch(() => {});
    if (created && !complete) await unlink(path).catch(() => {});
  }
}

async function writeExclusiveRecord(path, value, keys) {
  return writeExclusiveBytes(path, canonicalBytes(value, keys));
}

async function readRecord(path, keys, label) {
  let handle;
  try {
    handle = await open(path, READ_FLAGS);
    const metadata = await handle.stat();
    if (!metadata.isFile() || (metadata.mode & 0o777) !== 0o600 ||
        metadata.size <= 0 || metadata.size > MAX_RECORD_BYTES) {
      fail("COMPOSE_PAGE_BINDING_RECORD_UNSAFE", `${label}必须是有界0600普通文件`);
    }
    const bytes = await handle.readFile();
    let value;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", `${label}不是有效JSON`);
    }
    assertExactKeys(value, keys, label);
    if (!bytes.equals(canonicalBytes(value, keys))) {
      fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", `${label}不是规范序列化记录`);
    }
    return { value, bytes, sha256: digest(bytes) };
  } catch (error) {
    if (error instanceof ComposePageBindingError) throw error;
    if (error?.code === "ENOENT") fail("COMPOSE_PAGE_BINDING_NOT_FOUND", `${label}不存在`);
    if (error?.code === "ELOOP") fail("COMPOSE_PAGE_BINDING_RECORD_UNSAFE", `${label}不得是符号链接`);
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readPreparedState(path) {
  let handle;
  try {
    handle = await open(path, READ_FLAGS);
    const metadata = await handle.stat();
    if (!metadata.isFile() || (metadata.mode & 0o777) !== 0o600 ||
        metadata.size <= 0 || metadata.size > MAX_RECORD_BYTES) {
      fail("COMPOSE_PAGE_BINDING_RECORD_UNSAFE", "prepared state必须是有界0600普通文件");
    }
    const bytes = await handle.readFile();
    let value;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "prepared state不是有效JSON");
    }
    const canonical = canonicalPreparedState(value);
    if (!bytes.equals(canonical.bytes)) {
      fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_INVALID", "prepared state不是规范JSON");
    }
    return canonical;
  } catch (error) {
    if (error instanceof ComposePageBindingError) throw error;
    if (error?.code === "ENOENT") fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_MISSING", "prepared state不存在");
    if (error?.code === "ELOOP") fail("COMPOSE_PAGE_BINDING_RECORD_UNSAFE", "prepared state不得是符号链接");
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function validateOwner(value, expectedBinding) {
  const storedBinding = Object.fromEntries(BINDING_KEYS.map((key) => [key, value[key]]));
  let normalizedStored;
  try {
    normalizedStored = normalizeBinding(storedBinding);
  } catch {
    fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", "页面归属原记录包含无效绑定字段");
  }
  if (value.schema_version !== COMPOSE_PAGE_BINDING_SCHEMA || !HEX64.test(value.binding_id ?? "") ||
      value.binding_id !== bindingId(normalizedStored)) {
    fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", "页面归属原记录schema或binding_id无效");
  }
  assertIso(value.created_at, "owner.created_at");
  for (const key of BINDING_KEYS) {
    if (value[key] !== expectedBinding[key]) {
      fail("COMPOSE_PAGE_BINDING_DRIFT", `页面归属${key}发生漂移`);
    }
  }
}

function validStateTransition(previous, next) {
  if (previous.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) return false;
  if (next.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) {
    return next.submit_attempt_count === previous.submit_attempt_count &&
      next.resume_state_sha256 === previous.resume_state_sha256 &&
      (previous.state === COMPOSE_PAGE_BINDING_STATES.OWNED
        ? next.video_file_binding_sha256 === null
        : next.video_file_binding_sha256 === previous.video_file_binding_sha256);
  }
  if (previous.state === COMPOSE_PAGE_BINDING_STATES.OWNED &&
      next.state === COMPOSE_PAGE_BINDING_STATES.FILE_BOUND) {
    return HEX64.test(next.video_file_binding_sha256 ?? "") &&
      previous.video_file_binding_sha256 === null && next.resume_state_sha256 === null &&
      previous.resume_state_sha256 === null && next.submit_attempt_count === 0;
  }
  if (previous.state === COMPOSE_PAGE_BINDING_STATES.FILE_BOUND &&
      next.state === COMPOSE_PAGE_BINDING_STATES.PREPARED) {
    return next.video_file_binding_sha256 === previous.video_file_binding_sha256 &&
      previous.resume_state_sha256 === null && HEX64.test(next.resume_state_sha256 ?? "") &&
      next.submit_attempt_count === 0;
  }
  return previous.state === COMPOSE_PAGE_BINDING_STATES.PREPARED &&
    next.state === COMPOSE_PAGE_BINDING_STATES.PREPARED &&
    next.video_file_binding_sha256 === previous.video_file_binding_sha256 &&
    next.resume_state_sha256 === previous.resume_state_sha256 &&
    previous.submit_attempt_count === 0 && next.submit_attempt_count === 1;
}

function validateState(value, expectedBindingId, revision, previous, previousSha256) {
  if (value.schema_version !== COMPOSE_PAGE_BINDING_STATE_SCHEMA || value.binding_id !== expectedBindingId ||
      value.revision !== revision || !Object.values(COMPOSE_PAGE_BINDING_STATES).includes(value.state) ||
      !(value.video_file_binding_sha256 === null || HEX64.test(value.video_file_binding_sha256)) ||
      !(value.resume_state_sha256 === null || HEX64.test(value.resume_state_sha256)) ||
      !Number.isInteger(value.submit_attempt_count) || value.submit_attempt_count < 0 ||
      value.submit_attempt_count > 1 || value.previous_state_sha256 !== previousSha256) {
    fail("COMPOSE_PAGE_BINDING_STATE_INVALID", "页面归属状态记录无效");
  }
  assertIso(value.updated_at, `state.${revision}.updated_at`);
  if (revision === 0) {
    if (value.state !== COMPOSE_PAGE_BINDING_STATES.OWNED || value.submit_attempt_count !== 0 ||
        value.video_file_binding_sha256 !== null || value.resume_state_sha256 !== null ||
        value.previous_state_sha256 !== null) {
      fail("COMPOSE_PAGE_BINDING_STATE_INVALID", "页面归属初始状态无效");
    }
  } else if (!previous || !validStateTransition(previous, value)) {
    fail("COMPOSE_PAGE_BINDING_STATE_INVALID", "页面归属状态迁移链无效");
  }
}

async function loadNormalized(root, binding) {
  await assertPrivateDirectory(root);
  const key = ownerKey(binding);
  const owner = await readRecord(ownerPath(root, key), OWNER_KEYS, "owner");
  validateOwner(owner.value, binding);
  const names = await readdir(root);
  const prefix = `${key}.state.`;
  const revisions = names
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .map((name) => {
      const match = new RegExp(`^${key}\\.state\\.([0-9]{6})\\.json$`, "u").exec(name);
      if (!match) fail("COMPOSE_PAGE_BINDING_STATE_INVALID", "页面归属状态文件名无效");
      return Number(match[1]);
    })
    .sort((left, right) => left - right);
  if (revisions.length === 0 || revisions.some((revision, index) => revision !== index)) {
    fail("COMPOSE_PAGE_BINDING_STATE_INVALID", "页面归属状态链不连续或缺失");
  }
  let previous = null;
  let previousSha256 = null;
  let currentRecord = null;
  for (const revision of revisions) {
    const record = await readRecord(statePath(root, key, revision), STATE_KEYS, `state.${revision}`);
    validateState(record.value, owner.value.binding_id, revision, previous, previousSha256);
    previous = record.value;
    previousSha256 = record.sha256;
    currentRecord = record;
  }
  const preparedFile = preparedPath(root, key);
  let preparedState = null;
  if (currentRecord.value.resume_state_sha256 !== null) {
    const prepared = await readPreparedState(preparedFile);
    if (prepared.sha256 !== currentRecord.value.resume_state_sha256) {
      fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_DRIFT", "prepared state摘要与PREPARED记录不一致");
    }
    preparedState = deepFreezeJson(prepared.value);
  } else {
    try {
      await lstat(preparedFile);
      fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_ORPHANED", "prepared state缺少对应PREPARED状态绑定");
    } catch (error) {
      if (error instanceof ComposePageBindingError) throw error;
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return Object.freeze({
    owner: Object.freeze({ ...owner.value }),
    state: Object.freeze({ ...currentRecord.value }),
    owner_sha256: owner.sha256,
    state_sha256: currentRecord.sha256,
    prepared_state: preparedState,
    prepared_state_sha256: currentRecord.value.resume_state_sha256,
    prepared_state_path: preparedState === null ? null : preparedFile,
    owner_path: ownerPath(root, key),
    state_path: statePath(root, key, currentRecord.value.revision),
  });
}

async function loadByIntentPlatformNormalized(root, lookup) {
  await assertPrivateDirectory(root);
  const key = ownerKey(lookup);
  const owner = await readRecord(ownerPath(root, key), OWNER_KEYS, "owner");
  const storedBinding = Object.fromEntries(BINDING_KEYS.map((field) => [field, owner.value[field]]));
  let binding;
  try {
    binding = normalizeBinding(storedBinding);
  } catch {
    fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", "页面归属原记录包含无效绑定字段");
  }
  if (binding.intent_id !== lookup.intent_id || binding.platform !== lookup.platform) {
    fail("COMPOSE_PAGE_BINDING_DRIFT", "intent/platform唯一索引与原记录不一致");
  }
  return loadNormalized(root, binding);
}

function bindingFromOwnerRecord(owner, expectedOwnerKey = null) {
  const rawBinding = Object.fromEntries(BINDING_KEYS.map((field) => [field, owner.value[field]]));
  let binding;
  try {
    binding = normalizeBinding(rawBinding);
  } catch {
    fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", "页面归属原记录包含无效绑定字段");
  }
  validateOwner(owner.value, binding);
  if (expectedOwnerKey !== null && ownerKey(binding) !== expectedOwnerKey) {
    fail("COMPOSE_PAGE_BINDING_RECORD_INVALID", "页面归属原记录文件键与intent/platform不一致");
  }
  return binding;
}

function sameScope(left, right) {
  return left.scope_kind === right.scope_kind && left.platform === right.platform &&
    left.scope_value === right.scope_value;
}

async function loadScopeChain(root, descriptor) {
  const key = scopeKey(descriptor);
  const names = await readdir(root);
  const prefix = `${key}.scope.`;
  const revisions = names
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .map((name) => {
      const match = new RegExp(`^${key}\\.scope\\.([0-9]{6})\\.json$`, "u").exec(name);
      if (!match) fail("COMPOSE_PAGE_BINDING_SCOPE_INVALID", "未决scope claim文件名无效");
      return Number(match[1]);
    })
    .sort((left, right) => left - right);
  if (revisions.some((revision, index) => revision !== index)) {
    fail("COMPOSE_PAGE_BINDING_SCOPE_INVALID", "未决scope claim链不连续");
  }
  let previousSha256 = null;
  const records = [];
  for (const revision of revisions) {
    const record = await readRecord(scopePath(root, key, revision), SCOPE_KEYS, `scope.${revision}`);
    const value = record.value;
    if (value.schema_version !== COMPOSE_PAGE_BINDING_SCOPE_SCHEMA ||
        value.scope_kind !== descriptor.scope_kind || value.scope_key !== key ||
        value.platform !== descriptor.platform || value.scope_value !== descriptor.scope_value ||
        value.revision !== revision || !HEX64.test(value.owner_key ?? "") ||
        !HEX64.test(value.binding_id ?? "") || !SAFE_ID.test(value.intent_id ?? "") ||
        value.previous_claim_sha256 !== previousSha256) {
      fail("COMPOSE_PAGE_BINDING_SCOPE_INVALID", "未决scope claim内容或哈希链无效");
    }
    assertIso(value.claimed_at, `scope.${revision}.claimed_at`);
    const owner = await readRecord(ownerPath(root, value.owner_key), OWNER_KEYS, `scope.${revision}.owner`);
    const ownerBinding = bindingFromOwnerRecord(owner, value.owner_key);
    const ownerDescriptor = scopeDescriptors(ownerBinding)
      .find((candidate) => candidate.scope_kind === descriptor.scope_kind);
    if (!ownerDescriptor || !sameScope(ownerDescriptor, descriptor) ||
        owner.value.binding_id !== value.binding_id || ownerBinding.intent_id !== value.intent_id) {
      fail("COMPOSE_PAGE_BINDING_SCOPE_INVALID", "未决scope claim未精确绑定对应owner");
    }
    await loadNormalized(root, ownerBinding);
    records.push(Object.freeze({ ...value, sha256: record.sha256 }));
    previousSha256 = record.sha256;
  }
  return Object.freeze(records);
}

async function assertNoUnresolvedOwnerScopes(root, binding) {
  const requestedScopes = scopeDescriptors(binding);
  const names = await readdir(root);
  const ownerNames = names.filter((name) => name.endsWith(".owner.json")).sort();
  for (const name of ownerNames) {
    const match = /^([0-9a-f]{64})\.owner\.json$/u.exec(name);
    if (!match) fail("COMPOSE_PAGE_BINDING_SCOPE_INVALID", "页面归属owner文件名无效");
    const owner = await readRecord(join(root, name), OWNER_KEYS, "scope owner scan");
    const ownerBinding = bindingFromOwnerRecord(owner, match[1]);
    const conflicts = scopeDescriptors(ownerBinding).some((storedScope) =>
      requestedScopes.some((requestedScope) => sameScope(storedScope, requestedScope)));
    if (!conflicts) continue;
    const stored = await loadNormalized(root, ownerBinding);
    if (stored.state.state !== COMPOSE_PAGE_BINDING_STATES.TERMINAL) {
      const error = new ComposePageBindingError("COMPOSE_PAGE_BINDING_SCOPE_UNRESOLVED",
        "同平台同源视频或同package仍有未决页面归属，禁止新intent重复mutation");
      error.scopeBlocker = Object.freeze({intent_id: stored.owner.intent_id, platform: stored.owner.platform,
        state: stored.state.state, revision: stored.state.revision, submit_attempt_count: stored.state.submit_attempt_count});
      throw error;
    }
  }
}

async function assertOwnerAbsent(root, key) {
  try {
    await lstat(ownerPath(root, key));
    fail("COMPOSE_PAGE_BINDING_EXISTS", "同一intent/platform页面归属已存在");
  } catch (error) {
    if (error instanceof ComposePageBindingError) throw error;
    if (error?.code !== "ENOENT") throw error;
  }
}

async function acquireLock(root, key) {
  const path = lockPath(root, key);
  let handle;
  try {
    handle = await open(path, WRITE_EXCLUSIVE_FLAGS, 0o600);
    await handle.chmod(0o600);
    await handle.sync();
    return { handle, path };
  } catch (error) {
    await handle?.close().catch(() => {});
    if (error?.code === "EEXIST") fail("COMPOSE_PAGE_BINDING_BUSY", "页面归属记录正在执行CAS");
    throw error;
  }
}

async function withLock(root, key, callback) {
  const lock = await acquireLock(root, key);
  try {
    return await callback();
  } finally {
    await lock.handle.close().catch(() => {});
    await unlink(lock.path).catch(() => {});
    await syncDirectory(root).catch(() => {});
  }
}

async function withScopeLock(root, callback) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      return await withLock(root, "scope-index", callback);
    } catch (error) {
      if (!(error instanceof ComposePageBindingError) || error.code !== "COMPOSE_PAGE_BINDING_BUSY" ||
          attempt === 499) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 2));
    }
  }
  fail("COMPOSE_PAGE_BINDING_BUSY", "未决scope index正在执行CAS");
}

function assertCasOptions(options) {
  assertExactKeys(options, ["expected_revision", "expected_state", "next_state", "video_file_binding_sha256"], "cas options");
  if (!Number.isSafeInteger(options.expected_revision) || options.expected_revision < 0 ||
      !Object.values(COMPOSE_PAGE_BINDING_STATES).includes(options.expected_state) ||
      !Object.values(COMPOSE_PAGE_BINDING_STATES).includes(options.next_state) ||
      options.next_state === COMPOSE_PAGE_BINDING_STATES.OWNED ||
      options.next_state === COMPOSE_PAGE_BINDING_STATES.PREPARED ||
      options.next_state === options.expected_state) {
    fail("COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID", "CAS状态参数无效");
  }
  if (!(options.video_file_binding_sha256 === null || HEX64.test(options.video_file_binding_sha256))) {
    fail("COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID", "CAS video_file_binding_sha256无效");
  }
}

export function createComposePageBindingStore({ rootDir, clock = () => Date.now() } = {}) {
  if (typeof rootDir !== "string" || !isAbsolute(rootDir) || rootDir !== resolve(rootDir) ||
      typeof clock !== "function") {
    fail("COMPOSE_PAGE_BINDING_CONFIG_INVALID", "页面归属存储必须使用规范绝对目录和clock");
  }
  const root = rootDir;

  async function appendState(
    binding,
    current,
    nextState,
    nextSubmitAttemptCount,
    videoFileBindingSha256,
    resumeStateSha256,
  ) {
    const next = {
      schema_version: COMPOSE_PAGE_BINDING_STATE_SCHEMA,
      binding_id: current.owner.binding_id,
      revision: current.state.revision + 1,
      state: nextState,
      video_file_binding_sha256: videoFileBindingSha256,
      resume_state_sha256: resumeStateSha256,
      submit_attempt_count: nextSubmitAttemptCount,
      previous_state_sha256: current.state_sha256,
      updated_at: new Date(clock()).toISOString(),
    };
    if (!validStateTransition(current.state, next)) {
      fail("COMPOSE_PAGE_BINDING_TRANSITION_INVALID", "页面归属状态迁移不允许");
    }
    await writeExclusiveRecord(statePath(root, ownerKey(binding), next.revision), next, STATE_KEYS);
    await syncDirectory(root);
    return loadNormalized(root, binding);
  }

  return Object.freeze({
    async inspectScope(input) {
      const lookup = normalizeScopeLookup(input);
      try {
        await assertPrivateDirectory(root);
        await assertNoUnresolvedOwnerScopes(root, lookup);
        for (const descriptor of scopeDescriptors(lookup)) await loadScopeChain(root, descriptor);
        return {status: "CLEAR_AT_OBSERVATION", code: null, blocker: null, publication_or_retry_permission: false};
      } catch (error) {
        return {status: "BLOCKED", code: error instanceof ComposePageBindingError ? error.code : "COMPOSE_SCOPE_READ_UNCERTAIN",
          blocker: error instanceof ComposePageBindingError ? error.scopeBlocker ?? null : null,
          publication_or_retry_permission: false};
      }
    },
    async assertNoUnresolvedScopes(input) {
      const lookup = normalizeScopeLookup(input);
      await assertPrivateDirectory(root, { create: true });
      return withScopeLock(root, async () => {
        await assertNoUnresolvedOwnerScopes(root, lookup);
        for (const descriptor of scopeDescriptors(lookup)) await loadScopeChain(root, descriptor);
        return Object.freeze({
          platform: lookup.platform,
          source_video_scope_clear: true,
          package_scope_clear: true,
        });
      });
    },

    async create(input) {
      const binding = normalizeBinding(input);
      await assertPrivateDirectory(root, { create: true });
      const key = ownerKey(binding);
      const owner = {
        schema_version: COMPOSE_PAGE_BINDING_SCHEMA,
        binding_id: bindingId(binding),
        ...binding,
        created_at: new Date(clock()).toISOString(),
      };
      const initialState = {
        schema_version: COMPOSE_PAGE_BINDING_STATE_SCHEMA,
        binding_id: owner.binding_id,
        revision: 0,
        state: COMPOSE_PAGE_BINDING_STATES.OWNED,
        video_file_binding_sha256: null,
        resume_state_sha256: null,
        submit_attempt_count: 0,
        previous_state_sha256: null,
        updated_at: owner.created_at,
      };
      const ownerFile = ownerPath(root, key);
      const stateFile = statePath(root, key, 0);
      return withScopeLock(root, async () => {
        await assertOwnerAbsent(root, key);
        await assertNoUnresolvedOwnerScopes(root, binding);
        const scopePlans = [];
        for (const descriptor of scopeDescriptors(binding)) {
          const chain = await loadScopeChain(root, descriptor);
          const previous = chain.at(-1) ?? null;
          scopePlans.push({
            descriptor,
            record: {
              schema_version: COMPOSE_PAGE_BINDING_SCOPE_SCHEMA,
              scope_kind: descriptor.scope_kind,
              scope_key: scopeKey(descriptor),
              platform: descriptor.platform,
              scope_value: descriptor.scope_value,
              revision: chain.length,
              owner_key: key,
              binding_id: owner.binding_id,
              intent_id: binding.intent_id,
              previous_claim_sha256: previous?.sha256 ?? null,
              claimed_at: owner.created_at,
            },
          });
        }

        const createdPaths = [];
        try {
          await writeExclusiveRecord(ownerFile, owner, OWNER_KEYS);
          createdPaths.push(ownerFile);
          await writeExclusiveRecord(stateFile, initialState, STATE_KEYS);
          createdPaths.push(stateFile);
          for (const plan of scopePlans) {
            const path = scopePath(root, plan.record.scope_key, plan.record.revision);
            await writeExclusiveRecord(path, plan.record, SCOPE_KEYS);
            createdPaths.push(path);
          }
          await syncDirectory(root);
        } catch (error) {
          for (const path of createdPaths.reverse()) await unlink(path).catch(() => {});
          await syncDirectory(root).catch(() => {});
          if (error?.code === "EEXIST") {
            fail("COMPOSE_PAGE_BINDING_SCOPE_INVALID", "页面归属或未决scope claim发生并发覆盖冲突");
          }
          throw error;
        }
        return loadNormalized(root, binding);
      });
    },

    async load(input) {
      return loadNormalized(root, normalizeBinding(input));
    },

    async loadByIntentPlatform(input) {
      return loadByIntentPlatformNormalized(root, normalizeIntentPlatformLookup(input));
    },

    async compareAndSwapState(input, options) {
      const binding = normalizeBinding(input);
      assertCasOptions(options);
      await assertPrivateDirectory(root);
      return withLock(root, ownerKey(binding), async () => {
        const current = await loadNormalized(root, binding);
        if (current.state.revision !== options.expected_revision || current.state.state !== options.expected_state) {
          fail("COMPOSE_PAGE_BINDING_CAS_MISMATCH", "页面归属CAS前态不匹配");
        }
        if (current.state.state === COMPOSE_PAGE_BINDING_STATES.OWNED) {
          const expectedBindingDigest = options.next_state === COMPOSE_PAGE_BINDING_STATES.FILE_BOUND
            ? options.video_file_binding_sha256
            : null;
          if (options.video_file_binding_sha256 !== expectedBindingDigest) {
            fail("COMPOSE_PAGE_BINDING_FILE_DIGEST_DRIFT", "首次FILE_BOUND之前视频文件绑定摘要无效");
          }
        } else if (options.video_file_binding_sha256 !== current.state.video_file_binding_sha256) {
          fail("COMPOSE_PAGE_BINDING_FILE_DIGEST_DRIFT", "视频文件绑定摘要发生漂移");
        }
        return appendState(
          binding,
          current,
          options.next_state,
          current.state.submit_attempt_count,
          options.video_file_binding_sha256,
          current.state.resume_state_sha256,
        );
      });
    },

    async recordPrepared(input, options = {}) {
      const binding = normalizeBinding(input);
      assertExactKeys(
        options,
        ["expected_revision", "video_file_binding_sha256", "resume_state"],
        "recordPrepared options",
      );
      if (!Number.isSafeInteger(options.expected_revision) || options.expected_revision < 0 ||
          !HEX64.test(options.video_file_binding_sha256 ?? "")) {
        fail("COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID", "recordPrepared CAS参数无效");
      }
      const prepared = canonicalPreparedState(options.resume_state);
      await assertPrivateDirectory(root);
      return withLock(root, ownerKey(binding), async () => {
        const current = await loadNormalized(root, binding);
        if (current.state.revision !== options.expected_revision ||
            current.state.state !== COMPOSE_PAGE_BINDING_STATES.FILE_BOUND) {
          fail("COMPOSE_PAGE_BINDING_CAS_MISMATCH", "recordPrepared CAS前态不匹配");
        }
        if (current.state.video_file_binding_sha256 !== options.video_file_binding_sha256) {
          fail("COMPOSE_PAGE_BINDING_FILE_DIGEST_DRIFT", "recordPrepared视频文件绑定摘要发生漂移");
        }
        try {
          await writeExclusiveBytes(preparedPath(root, ownerKey(binding)), prepared.bytes);
          await syncDirectory(root);
        } catch (error) {
          if (error?.code === "EEXIST") {
            fail("COMPOSE_PAGE_BINDING_PREPARED_STATE_EXISTS", "prepared state已存在且不得覆盖");
          }
          throw error;
        }
        return appendState(
          binding,
          current,
          COMPOSE_PAGE_BINDING_STATES.PREPARED,
          current.state.submit_attempt_count,
          current.state.video_file_binding_sha256,
          prepared.sha256,
        );
      });
    },

    async claimSubmitAttempt(input, options = {}) {
      const binding = normalizeBinding(input);
      assertExactKeys(options, ["expected_revision", "video_file_binding_sha256"], "submit CAS options");
      if (!Number.isSafeInteger(options.expected_revision) || options.expected_revision < 0 ||
          !HEX64.test(options.video_file_binding_sha256 ?? "")) {
        fail("COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID", "submit CAS revision无效");
      }
      await assertPrivateDirectory(root);
      return withLock(root, ownerKey(binding), async () => {
        const current = await loadNormalized(root, binding);
        if (current.state.revision !== options.expected_revision ||
            current.state.state !== COMPOSE_PAGE_BINDING_STATES.PREPARED) {
          fail("COMPOSE_PAGE_BINDING_CAS_MISMATCH", "submit CAS前态不匹配");
        }
        if (current.state.video_file_binding_sha256 !== options.video_file_binding_sha256) {
          fail("COMPOSE_PAGE_BINDING_FILE_DIGEST_DRIFT", "submit前视频文件绑定摘要发生漂移");
        }
        if (current.state.submit_attempt_count !== 0) {
          fail("COMPOSE_PAGE_BINDING_SUBMIT_ALREADY_CLAIMED", "页面归属submit已原子消费");
        }
        return appendState(
          binding,
          current,
          COMPOSE_PAGE_BINDING_STATES.PREPARED,
          1,
          current.state.video_file_binding_sha256,
          current.state.resume_state_sha256,
        );
      });
    },

    // Hold the owner CAS lock across the inspected, exact-page close. A failed
    // close never releases the scope, and PREPARED/submitted owners cannot enter.
    async retireFailedFileBound(input, options = {}) {
      const binding = normalizeBinding(input);
      assertExactKeys(options, ["expected_revision", "video_file_binding_sha256", "closeVerifiedFailure"], "failed upload retirement");
      if (options.expected_revision !== 1 || !HEX64.test(options.video_file_binding_sha256 ?? "") ||
          typeof options.closeVerifiedFailure !== "function") fail("COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID", "失败上传收口参数无效");
      await assertPrivateDirectory(root);
      return withLock(root, ownerKey(binding), async () => {
        const current = await loadNormalized(root, binding);
        if (current.state.revision !== 1 || current.state.state !== COMPOSE_PAGE_BINDING_STATES.FILE_BOUND ||
            current.state.submit_attempt_count !== 0 || current.prepared_state !== null ||
            current.state.video_file_binding_sha256 !== options.video_file_binding_sha256)
          fail("COMPOSE_PAGE_BINDING_CAS_MISMATCH", "仅收口未准备且未提交的首次失败上传");
        if (await options.closeVerifiedFailure() !== true)
          fail("COMPOSE_PAGE_BINDING_RETIRE_CLOSE_UNPROVEN", "失败页未证明已关闭，保留占用");
        return appendState(binding, current, COMPOSE_PAGE_BINDING_STATES.TERMINAL, 0,
          current.state.video_file_binding_sha256, current.state.resume_state_sha256);
      });
    },

    // A user-cleared original page is not a deleted public work. Release only
    // its local, unsubmitted ownership, after an exact-target absence proof
    // has been durably recorded under the same CAS lock.
    async abandonAbsentUnsubmitted(input, options = {}) {
      const binding = normalizeBinding(input);
      assertExactKeys(options, ["expected_revision", "video_file_binding_sha256", "verifyAbsentAndPersistProof"], "absent compose abandonment");
      if (!Number.isSafeInteger(options.expected_revision) || options.expected_revision < 0 ||
          !(options.video_file_binding_sha256 === null || HEX64.test(options.video_file_binding_sha256)) ||
          typeof options.verifyAbsentAndPersistProof !== 'function')
        fail('COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID', '旧页缺失收口参数无效');
      await assertPrivateDirectory(root);
      return withLock(root, ownerKey(binding), async () => {
        const current = await loadNormalized(root, binding);
        if (current.state.revision !== options.expected_revision ||
            ![COMPOSE_PAGE_BINDING_STATES.OWNED, COMPOSE_PAGE_BINDING_STATES.FILE_BOUND,
              COMPOSE_PAGE_BINDING_STATES.PREPARED].includes(current.state.state) ||
            current.state.submit_attempt_count !== 0 ||
            current.state.video_file_binding_sha256 !== options.video_file_binding_sha256)
          fail('COMPOSE_PAGE_BINDING_CAS_MISMATCH', '仅能收口未提交且未漂移的原页');
        if (await options.verifyAbsentAndPersistProof() !== true)
          fail('COMPOSE_PAGE_BINDING_RETIRE_CLOSE_UNPROVEN', '缺失事实与收口证明未固定，保留原页占用');
        return appendState(binding, current, COMPOSE_PAGE_BINDING_STATES.TERMINAL, 0,
          current.state.video_file_binding_sha256, current.state.resume_state_sha256);
      });
    },

    async markTerminal(input, options = {}) {
      const binding = normalizeBinding(input);
      assertExactKeys(options, ["expected_revision", "video_file_binding_sha256"], "terminal CAS options");
      if (!Number.isSafeInteger(options.expected_revision) || options.expected_revision < 0 ||
          !(options.video_file_binding_sha256 === null || HEX64.test(options.video_file_binding_sha256))) {
        fail("COMPOSE_PAGE_BINDING_CAS_INPUT_INVALID", "terminal CAS参数无效");
      }
      await assertPrivateDirectory(root);
      return withLock(root, ownerKey(binding), async () => {
        const current = await loadNormalized(root, binding);
        if (current.state.revision !== options.expected_revision ||
            current.state.state === COMPOSE_PAGE_BINDING_STATES.TERMINAL) {
          fail("COMPOSE_PAGE_BINDING_CAS_MISMATCH", "terminal CAS前态不匹配");
        }
        if (current.state.video_file_binding_sha256 !== options.video_file_binding_sha256) {
          fail("COMPOSE_PAGE_BINDING_FILE_DIGEST_DRIFT", "terminal前视频文件绑定摘要发生漂移");
        }
        return appendState(
          binding,
          current,
          COMPOSE_PAGE_BINDING_STATES.TERMINAL,
          current.state.submit_attempt_count,
          current.state.video_file_binding_sha256,
          current.state.resume_state_sha256,
        );
      });
    },
  });
}
