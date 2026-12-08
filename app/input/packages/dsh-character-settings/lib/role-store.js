import { createHash, randomUUID } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, realpathSync } from "node:fs";
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const SCHEMA_VERSION = 5;
export const MAX_CHARACTERS = 100;
export const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 1024 * 1024;
const MAX_OPERATION_RECEIPTS = 64;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const PERSON_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const STORAGE_NAME_PATTERN = /^[0-9a-f-]{36}-[0-9a-f]{16}\.(png|jpg|webp)$/;
const CHARACTER_INPUT_FIELDS = new Set([
  "roleType",
  "name",
  "aliases",
  "description",
  "arkPersonId",
  "arkVoiceId",
  "arkProviderConfigId",
  "arkProviderCredentialRef",
  "arkConfigExclusion",
  "doubaoVoiceId",
  "clearArkPersonId",
  "clearArkVoiceId",
  "clearDoubaoVoiceId",
  "personalityTags",
  "usageNotes",
  "providerSelection",
  "publicAssets",
  "builtinAssets",
  // Accepted temporarily for stale v4 browser tabs, but ignored and never stored.
  "enabled",
  "isDefault"
]);
const IMAGE_TYPES = {
  "image/png": { extension: "png", signature: (bytes) => bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), dimensions: pngDimensions },
  "image/jpeg": { extension: "jpg", signature: (bytes) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, dimensions: jpegDimensions },
  "image/webp": { extension: "webp", signature: (bytes) => bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP", dimensions: webpDimensions }
};

export class CharacterStoreError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = "CharacterStoreError";
    this.code = code;
    this.status = status;
  }
}

export function defaultDocument() {
  return { schemaVersion: SCHEMA_VERSION, characters: [] };
}

export function characterOwner(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "memberId,platformOrigin" ||
      ![value.memberId, value.platformOrigin].every(item => typeof item === "string" && item.length > 0 && item.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(item))) {
    throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
  }
  return Object.freeze({ platformOrigin: value.platformOrigin, memberId: value.memberId });
}

export function sameCharacterOwner(left, right) {
  return left?.platformOrigin === right?.platformOrigin && left?.memberId === right?.memberId;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownFields(value, allow, label) {
  if (!isRecord(value)) throw new CharacterStoreError("INVALID_INPUT", `${label}格式无效`);
  if (Object.keys(value).some((key) => !allow.has(key))) {
    throw new CharacterStoreError("UNKNOWN_FIELD", `${label}包含不支持的字段`);
  }
}

function cleanText(value, label, maxLength, { required = false, multiline = false } = {}) {
  if (typeof value !== "string") throw new CharacterStoreError("INVALID_INPUT", `${label}必须是文本`);
  const normalized = value.normalize("NFKC").trim();
  if (required && normalized.length === 0) throw new CharacterStoreError("REQUIRED", `请填写${label}`);
  if (normalized.length > maxLength || CONTROL_PATTERN.test(normalized)) {
    throw new CharacterStoreError("INVALID_INPUT", `${label}格式无效`);
  }
  if (!multiline && /[\r\n]/.test(normalized)) throw new CharacterStoreError("INVALID_INPUT", `${label}不能换行`);
  return normalized;
}

function characterAliases(value) {
  if (!Array.isArray(value)) throw new CharacterStoreError("INVALID_INPUT", "角色别名须为文本数组");
  const aliases = value.map(name => cleanText(name, "角色别名", 64, { required: true }));
  if (new Set(aliases.map(nameKey)).size !== aliases.length) throw new CharacterStoreError("INVALID_INPUT", "角色别名重复");
  return aliases;
}
export function matchCharacterSelector(characters, value) {
  const key = nameKey(cleanText(value, "角色名称或别名", 128, { required: true }));
  const matches = characters.filter(role => role.id === value || [role.name, ...(role.aliases ?? [])].some(name => nameKey(name) === key));
  if (matches.length !== 1) throw new CharacterStoreError(matches.length ? "AMBIGUOUS_CHARACTER" : "NOT_FOUND", matches.length ? "名称或别名对应多个角色，请使用明确角色名称或ID" : "角色不存在", 409);
  return matches[0];
}
function preparationCharacterFingerprint(character) {
  return revisionOf({ id: character.id,
    personAssetId: character.builtinAssets?.avatar.assetId ?? character.arkPersonId,
    voiceAssetId: character.builtinAssets?.voice.assetId ?? character.arkVoiceId,
    providerConfigId: character.builtinAssets ? null : character.arkProviderConfigId ?? "legacy-ark",
    credentialRef: character.builtinAssets ? null : character.arkProviderCredentialRef ?? "ARK_API_KEY",
    scope: character.providerSelection ? Object.fromEntries(["region","project","identityRef"].map(key => [key,character.providerSelection.scope[key]])) : null });
}
function selectedFingerprint(character, selected, preparation) {
  const full = revisionOf(character);
  return !preparation || selected?.selectedRoleFingerprint === full ? full : preparationCharacterFingerprint(character);
}

function optionalAssetId(value, label, arkUri = false) {
  if (value === undefined) return undefined;
  const text = cleanText(value, label, arkUri ? 264 : 256);
  if (!text) return undefined;
  // New Ark input is stored bare; the existing executor adds asset:// once.
  const normalized = arkUri && text.startsWith("asset://") ? text.slice(8) : text;
  if (!PERSON_ID_PATTERN.test(normalized) || (arkUri && normalized.startsWith("asset://"))) throw new CharacterStoreError("INVALID_ASSET_ID", `${label}格式无效`);
  return normalized;
}

function roleType(value) {
  if (value !== "real") throw new CharacterStoreError("INVALID_ROLE_TYPE", "角色类型无效");
  return value;
}

function assertRealRoleSource(character, hasPublicSelection = false) {
  if (character.roleType === "real" && (character.providerSelection || character.publicAssets || character.builtinAssets || hasPublicSelection)) {
    throw new CharacterStoreError("REAL_ROLE_SOURCE_CONFLICT", "真人角色请使用自行认证后的素材 ID，不能混用公共或内置素材选择", 409);
  }
}

function providerConfigId(value) {
  if (value === "legacy-ark" || (typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value))) return value;
  throw new CharacterStoreError("INVALID_PROVIDER_CONFIG", "方舟资产所属配置无效", 422);
}

function providerCredentialRef(value, configId) {
  if ((configId === "legacy-ark" && value === "ARK_API_KEY") ||
      (configId !== "legacy-ark" && typeof value === "string" && /^BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY$/.test(value))) return value;
  throw new CharacterStoreError("INVALID_PROVIDER_CREDENTIAL_REF", "方舟资产所属凭据版本无效", 422);
}

function isManualRole(character) {
  return !!character && !character.builtinAssets && !character.publicAssets && !character.providerSelection
    && (character.roleType === "real" || Boolean(character.arkPersonId || character.arkVoiceId || character.arkExcludedConfigIds));
}

// Historical identity is independent of today's list of excluded configurations.
function characterForProvider(character, binding, requireInScope = false) {
  const { arkExcludedConfigIds, ...primary } = character;
  if (!binding) return primary;
  const configId = providerConfigId(binding.configId);
  const credentialRef = providerCredentialRef(binding.credentialRef, configId);
  if (requireInScope && arkExcludedConfigIds?.includes(configId))
    throw new CharacterStoreError("ROLE_CONFIG_EXCLUDED", "此真人角色已排除所选方舟配置", 409);
  if (primary.builtinAssets || ((primary.arkProviderConfigId ?? "legacy-ark") === configId
      && (primary.arkProviderCredentialRef ?? "ARK_API_KEY") === credentialRef)) return primary;
  if (isManualRole(primary)) return { ...primary, arkProviderConfigId: configId, arkProviderCredentialRef: credentialRef };
  throw new CharacterStoreError("CHARACTER_PROVIDER_MISMATCH", "角色方舟资产不属于所选视频配置", 409);
}

function booleanField(value, label, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new CharacterStoreError("INVALID_INPUT", `${label}必须为布尔值`);
  return value;
}

function exactFields(value, required, optional = []) {
  rejectUnknownFields(value, new Set([...required, ...optional]), "角色扩展资料");
  if (required.some(key => !Object.hasOwn(value, key))) throw new CharacterStoreError("INVALID_INPUT", "角色扩展资料缺少字段");
}

function codePointText(value, label, limit, multiline = false) {
  if (typeof value !== "string") throw new CharacterStoreError("INVALID_INPUT", `${label}必须是文本`);
  const text = value.normalize("NFKC").trim();
  if (Array.from(text).length > limit || CONTROL_PATTERN.test(text) || (!multiline && /[\r\n\t]/.test(text))) {
    throw new CharacterStoreError("INVALID_INPUT", `${label}格式无效`);
  }
  return text;
}

function personalityTags(value) {
  if (!Array.isArray(value) || value.length > 8) throw new CharacterStoreError("INVALID_INPUT", "角色标签格式无效");
  const tags = value.map(tag => codePointText(tag, "角色标签", 24));
  if (tags.some(tag => !tag) || new Set(tags).size !== tags.length) throw new CharacterStoreError("INVALID_INPUT", "角色标签不能为空或重复");
  return tags;
}

function opaqueText(value, limit = 256) {
  if (typeof value !== "string" || !value || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new CharacterStoreError("INVALID_INPUT", "角色绑定标识无效");
  }
  return value;
}

function providerSelection(value) {
  exactFields(value, ["configId", "revision", "credentialRef", "scope"]);
  exactFields(value.scope, ["region", "project", "identityRef", "managementCredentialVersionRef"]);
  const configId = providerConfigId(value.configId);
  return { configId, revision: opaqueText(value.revision), credentialRef: providerCredentialRef(value.credentialRef, configId),
    scope: Object.fromEntries(Object.entries(value.scope).map(([key, entry]) => [key, entry === null ? null : opaqueText(entry)])) };
}

function publicAssetId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new CharacterStoreError("INVALID_INPUT", "公共素材标识无效");
  return value;
}

export function builtinAssetSelection(value, snapshot = false) {
  exactFields(value, ["source", "catalogVersion", "avatar", "voice"]);
  if (value.source !== "BUNDLED_ARK_PUBLIC" || typeof value.catalogVersion !== "string" || !/^[a-f0-9]{64}$/.test(value.catalogVersion)) {
    throw new CharacterStoreError("INVALID_INPUT", "内置素材目录标识无效");
  }
  exactFields(value.avatar, ["groupId", "assetId", ...(snapshot ? ["name"] : [])]);
  exactFields(value.voice, ["assetId", ...(snapshot ? ["name"] : [])]);
  return { source: value.source, catalogVersion: value.catalogVersion,
    avatar: { groupId: publicAssetId(value.avatar.groupId), assetId: publicAssetId(value.avatar.assetId),
      ...(snapshot ? { name: cleanText(value.avatar.name, "内置人像名称", 120, { required: true }) } : {}) },
    voice: { assetId: publicAssetId(value.voice.assetId),
      ...(snapshot ? { name: cleanText(value.voice.name, "内置音频名称", 120, { required: true }) } : {}) } };
}

function assertBuiltinBinding(character) {
  if (character.builtinAssets && (character.arkPersonId || character.arkVoiceId || character.doubaoVoiceId
    || character.providerSelection || character.publicAssets || Object.hasOwn(character, "arkProviderConfigId")
    || Object.hasOwn(character, "arkProviderCredentialRef"))) {
    throw new CharacterStoreError("BUILTIN_BINDING_CONFLICT", "内置参考素材尚未绑定远端生成配置", 409);
  }
}

function publicAssetSelection(value) {
  exactFields(value, [], ["avatar", "voice"]);
  const result = {};
  if (Object.hasOwn(value, "avatar")) {
    exactFields(value.avatar, ["groupId", "assetId"]);
    result.avatar = { groupId: publicAssetId(value.avatar.groupId), assetId: publicAssetId(value.avatar.assetId) };
  }
  if (Object.hasOwn(value, "voice")) {
    exactFields(value.voice, ["assetId"]);
    result.voice = { assetId: publicAssetId(value.voice.assetId) };
  }
  return result;
}

function officialTags(value) {
  exactFields(value, ["gender", "age", "nationality", "styles"]);
  const result = {};
  for (const key of ["gender", "age", "nationality"]) result[key] = value[key] === null ? null : cleanText(value[key], "官方标签", 48);
  if (!Array.isArray(value.styles) || value.styles.length > 8) throw new CharacterStoreError("INVALID_INPUT", "官方标签格式无效");
  result.styles = value.styles.map(tag => cleanText(tag, "官方风格", 24, { required: true }));
  if (new Set(result.styles).size !== result.styles.length) throw new CharacterStoreError("INVALID_INPUT", "官方标签重复");
  if ([result.gender, result.age, result.nationality, ...result.styles].some(text => text !== null && /[\u0000-\u001f\u007f]/.test(text))) throw new CharacterStoreError("INVALID_INPUT", "官方标签格式无效");
  return result;
}

function previewRef(value, kind, assetId, usage, nullable = false) {
  if (nullable && value === null) return null;
  exactFields(value, ["kind", "assetId", "usage"]);
  if (value.kind !== kind || value.assetId !== assetId || value.usage !== usage) throw new CharacterStoreError("INVALID_INPUT", "素材预览引用不匹配");
  return { kind, assetId, usage };
}

function publicAssetSnapshot(value) {
  exactFields(value, ["binding", "scope", "checkedAt", "verification"], ["avatar", "voice"]);
  exactFields(value.binding, ["configId", "revision", "credentialRef"]);
  const selection = providerSelection({ ...value.binding, scope: value.scope });
  if (typeof value.checkedAt !== "string" || !Number.isFinite(Date.parse(value.checkedAt)) || new Date(value.checkedAt).toISOString() !== value.checkedAt) {
    throw new CharacterStoreError("INVALID_INPUT", "素材核验时间无效");
  }
  exactFields(value.verification, ["assetQuery", "imagePreview", "audioPlayback", "generation"]);
  if (!["VERIFIED", "UNVERIFIED"].includes(value.verification.assetQuery)
    || ["imagePreview", "audioPlayback", "generation"].some(key => value.verification[key] !== "UNVERIFIED")) {
    throw new CharacterStoreError("INVALID_INPUT", "素材核验范围无效");
  }
  const result = { binding: { configId: selection.configId, revision: selection.revision, credentialRef: selection.credentialRef },
    scope: selection.scope, checkedAt: value.checkedAt, verification: { ...value.verification } };
  const status = value => {
    if (!["ACTIVE", "PROCESSING", "FAILED", "REMOVED", "UNKNOWN"].includes(value)) throw new CharacterStoreError("INVALID_INPUT", "素材状态无效");
    return value;
  };
  if (Object.hasOwn(value, "avatar")) {
    const item = value.avatar;
    exactFields(item, ["groupId", "assetId", "name", "tags", "status", "previewRef"]);
    const assetId = publicAssetId(item.assetId);
    result.avatar = { groupId: publicAssetId(item.groupId), assetId, name: cleanText(item.name, "公共人像名称", 120, { required: true }),
      tags: officialTags(item.tags), status: status(item.status), previewRef: previewRef(item.previewRef, "avatar", assetId, "image", true) };
  }
  if (Object.hasOwn(value, "voice")) {
    const item = value.voice;
    exactFields(item, ["kind", "assetId", "groupId", "name", "tags", "status", "officialImage", "durationSeconds", "durationSource", "previewRef"]);
    const assetId = publicAssetId(item.assetId);
    if (item.kind !== "audio" || (item.durationSeconds !== null && (!Number.isFinite(item.durationSeconds) || item.durationSeconds < 0 || item.durationSeconds > 86400))
      || !["OFFICIAL", "MEDIA_METADATA", "UNKNOWN"].includes(item.durationSource)) throw new CharacterStoreError("INVALID_INPUT", "公共声音资料无效");
    result.voice = { kind: "audio", assetId, groupId: item.groupId === null ? null : publicAssetId(item.groupId),
      name: cleanText(item.name, "公共声音名称", 120, { required: true }), tags: officialTags(item.tags), status: status(item.status),
      officialImage: previewRef(item.officialImage, "audio", assetId, "image", true), durationSeconds: item.durationSeconds,
      durationSource: item.durationSource, previewRef: previewRef(item.previewRef, "audio", assetId, "audio") };
  }
  if ([result.avatar?.name, result.voice?.name].some(text => typeof text === "string" && /[\u0000-\u001f\u007f]/.test(text))) throw new CharacterStoreError("INVALID_INPUT", "公共素材名称无效");
  return result;
}

function assertAssetBinding(character, snapshot) {
  const selected = character.providerSelection;
  if (!selected || revisionOf({ ...snapshot.binding, scope: snapshot.scope }) !== revisionOf(selected)
    || (snapshot.avatar && snapshot.avatar.assetId !== character.arkPersonId)
    || (snapshot.voice && snapshot.voice.assetId !== character.arkVoiceId)) {
    throw new CharacterStoreError("PUBLIC_SELECTION_MISMATCH", "公共素材与角色绑定不一致", 409);
  }
}

function operationId(value) {
  if (typeof value !== "string" || !UUID_V4.test(value)) throw new CharacterStoreError("INVALID_OPERATION_ID", "保存操作标识无效");
  return value;
}

function operationReceipts(value) {
  if (!Array.isArray(value) || value.length > MAX_OPERATION_RECEIPTS) throw new CharacterStoreError("STORAGE_INVALID", "角色保存回执无效", 500);
  const receipts = value.map(item => {
    exactFields(item, ["operationId", "action", "requestDigest", "changedId", "committedAt"]);
    if (!["createCharacter", "updateCharacter"].includes(item.action) || typeof item.requestDigest !== "string" || !/^[0-9a-f]{64}$/.test(item.requestDigest)
      || typeof item.changedId !== "string" || !item.changedId || item.changedId.length > 256
      || typeof item.committedAt !== "string" || !Number.isFinite(Date.parse(item.committedAt)) || new Date(item.committedAt).toISOString() !== item.committedAt) {
      throw new CharacterStoreError("STORAGE_INVALID", "角色保存回执无效", 500);
    }
    return { operationId: operationId(item.operationId), action: item.action, requestDigest: item.requestDigest,
      changedId: item.changedId, committedAt: item.committedAt };
  });
  if (new Set(receipts.map(item => item.operationId)).size !== receipts.length) throw new CharacterStoreError("STORAGE_INVALID", "角色保存回执重复", 500);
  return receipts;
}

// Capture the original JSON before any await; reject accessors and lossy JSON.
function copyJson(value, depth = 0) {
  if (depth > 12) throw new CharacterStoreError("INVALID_INPUT", "角色资料嵌套过深");
  if (value === null || typeof value === "boolean" || typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) return value;
  if (!value || typeof value !== "object" || ![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value))) throw new CharacterStoreError("INVALID_INPUT", "角色资料必须为 JSON");
  const entries = Object.getOwnPropertyDescriptors(value), array = Array.isArray(value);
  if (array && (value.length > 256 || Reflect.ownKeys(entries).length !== value.length + 1)) throw new CharacterStoreError("INVALID_INPUT", "角色列表无效");
  const output = array ? [] : {};
  for (const key of Reflect.ownKeys(entries)) {
    if (array && key === "length") continue;
    const descriptor = entries[key];
    if (typeof key !== "string" || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")
      || (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))) throw new CharacterStoreError("INVALID_INPUT", "角色资料包含非 JSON 字段");
    Object.defineProperty(output, key, { value: copyJson(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return output;
}

export { copyJson as copyCharacterMutation };

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]).filter(([, entry]) => entry !== undefined));
}

export function revisionOf(document) {
  return createHash("sha256").update(JSON.stringify(canonical(document))).digest("hex");
}

function characterVideoReady(character) {
  return character.builtinAssets
    ? Boolean(character.builtinAssets.avatar.assetId && character.builtinAssets.voice.assetId)
    : Boolean(character.arkPersonId && character.arkVoiceId);
}

function characterAudioReady(character) {
  return !character.builtinAssets && Boolean(character.doubaoVoiceId);
}

function validateReferenceImage(value) {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw new CharacterStoreError("STORAGE_INVALID", "参考图记录无效", 500);
  const { storageName, fileName, mimeType, size, sha256, uploadedAt } = value;
  if (
    typeof storageName !== "string" || !STORAGE_NAME_PATTERN.test(storageName) ||
    typeof fileName !== "string" || fileName.length < 1 || fileName.length > 200 || CONTROL_PATTERN.test(fileName) || basename(fileName) !== fileName ||
    !Object.hasOwn(IMAGE_TYPES, mimeType) ||
    !Number.isInteger(size) || size < 1 || size > MAX_REFERENCE_IMAGE_BYTES ||
    typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) ||
    typeof uploadedAt !== "string" || Number.isNaN(Date.parse(uploadedAt))
  ) {
    throw new CharacterStoreError("STORAGE_INVALID", "参考图记录无效", 500);
  }
  return { storageName, fileName, mimeType, size, sha256, uploadedAt };
}

function normalizeStoredCharacter(value) {
  if (!isRecord(value)) throw new CharacterStoreError("STORAGE_INVALID", "角色记录无效", 500);
  const id = typeof value.id === "string" ? value.id : "";
  const name = typeof value.name === "string" ? value.name : "";
  const description = typeof value.description === "string" ? value.description : "";
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
  const updatedAt = typeof value.updatedAt === "string" ? value.updatedAt : "";
  if (!id || !name || !createdAt || !updatedAt) throw new CharacterStoreError("STORAGE_INVALID", "角色记录无效", 500);
  const character = {
    id,
    name,
    description,
    arkPersonId: typeof value.arkPersonId === "string" ? value.arkPersonId : "",
    arkVoiceId: typeof value.arkVoiceId === "string" ? value.arkVoiceId : "",
    // Preserve legacy catalog digests until an explicit user edit.
    ...(Object.hasOwn(value, "arkProviderConfigId") ? { arkProviderConfigId: providerConfigId(value.arkProviderConfigId) } : {}),
    ...(Object.hasOwn(value, "arkProviderCredentialRef") ? { arkProviderCredentialRef: providerCredentialRef(value.arkProviderCredentialRef, value.arkProviderConfigId ?? "legacy-ark") } : {}),
    doubaoVoiceId: typeof value.doubaoVoiceId === "string" ? value.doubaoVoiceId : "",
    referenceImage: validateReferenceImage(value.referenceImage),
    createdAt,
    updatedAt
  };
  try {
    if (Object.hasOwn(value, "aliases")) character.aliases = characterAliases(value.aliases);
    if (Object.hasOwn(value, "roleType")) character.roleType = roleType(value.roleType);
    if (Object.hasOwn(value, "personalityTags")) character.personalityTags = personalityTags(value.personalityTags);
    if (Object.hasOwn(value, "usageNotes")) character.usageNotes = codePointText(value.usageNotes, "使用说明", 200, true);
    if (Object.hasOwn(value, "providerSelection")) character.providerSelection = providerSelection(value.providerSelection);
    assertProviderSelection(character);
    if (Object.hasOwn(value, "builtinAssets")) character.builtinAssets = builtinAssetSelection(value.builtinAssets, true);
    if (Object.hasOwn(value, "publicAssets")) {
      character.publicAssets = publicAssetSnapshot(value.publicAssets);
      assertAssetBinding(character, character.publicAssets);
    }
    assertBuiltinBinding(character);
    assertRealRoleSource(character);
    if (Object.hasOwn(value, "arkExcludedConfigIds")) {
      character.arkExcludedConfigIds = value.arkExcludedConfigIds.map(providerConfigId);
      if (!isManualRole(character)) throw new CharacterStoreError("REAL_ROLE_SOURCE_CONFLICT", "仅真人角色支持配置排除");
    }
  } catch { throw new CharacterStoreError("STORAGE_INVALID", "角色扩展资料无效", 500); }
  return character;
}

function normalizeStoredDocument(value) {
  if (!isRecord(value) || ![1, 2, 3, 4, SCHEMA_VERSION].includes(value.schemaVersion) || !Array.isArray(value.characters)) {
    throw new CharacterStoreError("STORAGE_INVALID", "角色配置文件结构或版本无效", 500);
  }
  if (value.characters.length > MAX_CHARACTERS) throw new CharacterStoreError("STORAGE_INVALID", "角色配置数量超出上限", 500);
  const characters = value.characters.map(normalizeStoredCharacter);
  if (new Set(characters.map((entry) => entry.id)).size !== characters.length) {
    throw new CharacterStoreError("STORAGE_INVALID", "角色标识重复", 500);
  }
  let receipts;
  try { if (Object.hasOwn(value, "operationReceipts")) receipts = operationReceipts(value.operationReceipts); }
  catch { throw new CharacterStoreError("STORAGE_INVALID", "角色保存回执无效", 500); }
  return { schemaVersion: SCHEMA_VERSION, characters,
    ...(value.accountOwner === undefined ? {} : { accountOwner: characterOwner(value.accountOwner) }),
    ...(receipts === undefined ? {} : { operationReceipts: receipts }) };
}

function publicReferenceImage(character) {
  if (!character.referenceImage) return null;
  const { fileName, mimeType, size, sha256, uploadedAt } = character.referenceImage;
  return {
    fileName,
    mimeType,
    size,
    sha256,
    uploadedAt,
    url: `/api/baishang/characters/reference-image/${encodeURIComponent(character.id)}?v=${sha256}`
  };
}

function publicCharacter(character) {
  const videoReady = characterVideoReady(character);
  const audioReady = characterAudioReady(character);
  return {
    id: character.id,
    name: character.name,
    ...(character.aliases ? { aliases: [...character.aliases] } : {}),
    description: character.description,
    ...(Object.hasOwn(character, "roleType") ? { roleType: character.roleType } : {}),
    ...(isManualRole(character) ? { arkExcludedConfigIds: [...(character.arkExcludedConfigIds ?? [])] } : {}),
    ...(Object.hasOwn(character, "personalityTags") ? { personalityTags: [...character.personalityTags] } : {}),
    ...(Object.hasOwn(character, "usageNotes") ? { usageNotes: character.usageNotes } : {}),
    ...(character.providerSelection ? { providerSelection: copyJson(character.providerSelection) } : {}),
    ...(character.publicAssets ? { publicAssets: copyJson(character.publicAssets) } : {}),
    ...(character.builtinAssets ? { builtinAssets: copyJson(character.builtinAssets) } : {}),
    ...(character.providerSelection || character.publicAssets || character.builtinAssets ? { readiness: {
      filled: { state: videoReady ? "complete" : "incomplete", reasons: videoReady ? [] : ["ROLE_ASSETS_INCOMPLETE"] },
      local: { state: "blocked", reasons: ["CURRENT_PROVIDER_NOT_CHECKED"] },
      verified: { state: "unverified", checkedAt: null, scope: null, evidenceId: null, reasons: ["NO_TRUSTED_SUCCESS_EVIDENCE"] }
    } } : {}),
    arkProviderConfigId: character.builtinAssets ? null : character.arkProviderConfigId ?? "legacy-ark",
    arkProviderCredentialRef: character.builtinAssets ? null : character.arkProviderCredentialRef ?? ((character.arkProviderConfigId ?? "legacy-ark") === "legacy-ark" ? "ARK_API_KEY" : null),
    personConfigured: Boolean(character.builtinAssets?.avatar.assetId || character.arkPersonId),
    voiceConfigured: Boolean(character.builtinAssets?.voice.assetId || character.arkVoiceId),
    arkHumanVoiceConfigured: Boolean(character.builtinAssets?.voice.assetId || character.arkVoiceId),
    doubaoVoiceConfigured: Boolean(character.doubaoVoiceId),
    referenceImage: publicReferenceImage(character),
    videoReady,
    audioReady,
    ready: videoReady || audioReady,
    createdAt: character.createdAt,
    updatedAt: character.updatedAt
  };
}

// A Host preparation needs the selected material; directory readiness is informational.
export function preparationAssetsReady(role) {
  return role?.personConfigured === true;
}

export function publicView(document) {
  return { schemaVersion: document.schemaVersion, characters: document.characters.map(publicCharacter) };
}

async function readDocument(path, check = () => {}, { allowMissing = true } = {}) {
  try {
    const info = await lstat(path);
    check();
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_DOCUMENT_BYTES) throw new CharacterStoreError("STORAGE_INVALID", "角色配置存储不是有界常规文件", 500);
    const bytes = await readFile(path);
    if (bytes.length > MAX_DOCUMENT_BYTES) throw new CharacterStoreError("STORAGE_INVALID", "角色配置超出大小限制", 500);
    const raw = JSON.parse(bytes.toString("utf8"));
    check();
    // Normalize legacy data in memory; explicit writes persist it and collect images.
    return normalizeStoredDocument(raw);
  } catch (error) {
    if (allowMissing && error?.code === "ENOENT") return defaultDocument();
    if (error instanceof CharacterStoreError) throw error;
    throw new CharacterStoreError("STORAGE_INVALID", "无法读取角色配置", 500);
  }
}

// The executor checks this synchronously immediately before and after dispatch.
// Pin one bounded regular fd and hash its exact bytes; catalogRevision separately
// hashes normalized JSON. A missing selected catalog is never an empty fingerprint.
function readDocumentSync(path, check, { allowMissing = false } = {}) {
  let fd;
  try {
    check();
    if (realpathSync(path) !== path) throw Error("noncanonical");
    const pathBefore = lstatSync(path, { bigint: true });
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd, { bigint: true });
    const fields = ["dev", "ino", "size", "mtimeNs", "ctimeNs", "nlink"];
    if (!pathBefore.isFile() || pathBefore.isSymbolicLink() || !before.isFile() || before.nlink !== 1n ||
        before.size < 1n || before.size > 1048576n || fields.some(key => before[key] !== pathBefore[key])) throw Error("unbounded or changed");
    const buffer = Buffer.alloc(Number(before.size) + 1), count = readSync(fd, buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, count), after = fstatSync(fd, { bigint: true }), current = lstatSync(path, { bigint: true });
    if (realpathSync(path) !== path || !current.isFile() || current.isSymbolicLink() || BigInt(count) !== before.size ||
        fields.some(key => before[key] !== after[key] || before[key] !== current[key])) throw Error("changed while reading");
    check();
    return { document: normalizeStoredDocument(JSON.parse(bytes.toString("utf8"))), fingerprint: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    if (allowMissing && error?.code === "ENOENT" && fd === undefined) {
      // realpath also reports ENOENT for a dangling symlink; only true absence is an empty checkpoint.
      try { lstatSync(path); } catch (missing) {
        if (missing?.code === "ENOENT") { check(); return { document: defaultDocument(), fingerprint: null }; }
      }
    }
    if (error instanceof CharacterStoreError) throw error;
    throw new CharacterStoreError("CHARACTER_CATALOG_UNAVAILABLE", "角色库身份无法安全核验", 409);
  } finally { if (fd !== undefined) closeSync(fd); }
}

async function writeDocument(path, document, check = () => {}) {
  const contents = `${JSON.stringify(document, null, 2)}\n`;
  if (Buffer.byteLength(contents) > MAX_DOCUMENT_BYTES) throw new CharacterStoreError("STORAGE_TOO_LARGE", "角色配置超出大小限制", 413);
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  check();
  await chmod(parent, 0o700);
  check();
  const temp = join(parent, `.characters-${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
    // Finish permission changes before committing; attachment rollback may delete its new image on failure.
    await chmod(temp, 0o600);
    check();
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

function nameKey(name) {
  return name.normalize("NFKC").toLocaleLowerCase("zh-CN");
}

function ensureUniqueName(characters, name, ignoreId) {
  const key = nameKey(name);
  if (characters.some((entry) => entry.id !== ignoreId && nameKey(entry.name) === key)) {
    throw new CharacterStoreError("DUPLICATE_NAME", "角色名称已存在", 409);
  }
}

function assertProviderSelection(character) {
  const selection = character.providerSelection;
  if (selection && (selection.configId !== (character.arkProviderConfigId ?? "legacy-ark")
    || selection.credentialRef !== (character.arkProviderCredentialRef ?? "ARK_API_KEY"))) {
    throw new CharacterStoreError("PROVIDER_SELECTION_MISMATCH", "角色配置版本与方舟绑定不一致", 409);
  }
}

function parseCharacterInput(value, current) {
  rejectUnknownFields(value, CHARACTER_INPUT_FIELDS, "角色资料");
  if (Object.hasOwn(value, "arkConfigExclusion")) {
    exactFields(value, ["arkConfigExclusion"]);
    if (!isManualRole(current)) throw new CharacterStoreError("REAL_ROLE_SOURCE_CONFLICT", "请在已保存的真人角色上管理方舟配置", 409);
    const change = value.arkConfigExclusion;
    exactFields(change, ["configId", "revision", "credentialRef", "excluded"]);
    const id = providerConfigId(change.configId);
    opaqueText(change.revision);
    providerCredentialRef(change.credentialRef, id);
    if (typeof change.excluded !== "boolean") throw new CharacterStoreError("INVALID_INPUT", "配置排除状态无效");
    const ids = new Set(current.arkExcludedConfigIds);
    if (change.excluded) ids.add(id); else ids.delete(id);
    const next = { ...current };
    if (ids.size) next.arkExcludedConfigIds = [...ids].sort(); else delete next.arkExcludedConfigIds;
    return next;
  }
  const now = new Date().toISOString();
  const arkPersonId = optionalAssetId(value.arkPersonId, "方舟真人视频形象ID", true);
  const arkVoiceId = optionalAssetId(value.arkVoiceId, "方舟真人视频声音ID", true);
  const doubaoVoiceId = optionalAssetId(value.doubaoVoiceId, "豆包真人配音声音ID");
  const nextProviderId = providerConfigId(value.arkProviderConfigId !== undefined ? value.arkProviderConfigId : current?.arkProviderConfigId ?? "legacy-ark");
  const nextCredentialRef = providerCredentialRef(value.arkProviderCredentialRef !== undefined ? value.arkProviderCredentialRef : current?.arkProviderCredentialRef ?? (nextProviderId === "legacy-ark" ? "ARK_API_KEY" : null), nextProviderId);
  if (current && (nextProviderId !== (current.arkProviderConfigId ?? "legacy-ark") || nextCredentialRef !== (current.arkProviderCredentialRef ?? "ARK_API_KEY")) &&
      ((current.arkPersonId && arkPersonId === undefined && value.clearArkPersonId !== true) ||
       (current.arkVoiceId && arkVoiceId === undefined && value.clearArkVoiceId !== true))) {
    throw new CharacterStoreError("ASSET_PROVIDER_REBIND_REQUIRED", "更换方舟配置时，请重新填写或明确清除原形象和声音资产", 409);
  }
  if (value.enabled !== undefined) booleanField(value.enabled, "已退役的角色启用状态");
  if (value.isDefault !== undefined) booleanField(value.isDefault, "已退役的默认角色状态");
  const next = {
    id: current?.id ?? randomUUID(),
    name: cleanText(value.name, "角色名称", 64, { required: true }),
    description: cleanText(value.description ?? "", "角色定位", 500, { multiline: true }),
    arkPersonId: value.clearArkPersonId === true ? "" : arkPersonId ?? current?.arkPersonId ?? "",
    arkVoiceId: value.clearArkVoiceId === true ? "" : arkVoiceId ?? current?.arkVoiceId ?? "",
    ...(value.arkProviderConfigId !== undefined || value.arkProviderCredentialRef !== undefined || current?.arkProviderConfigId !== undefined
      ? { arkProviderConfigId: nextProviderId, arkProviderCredentialRef: nextCredentialRef } : {}),
    doubaoVoiceId: value.clearDoubaoVoiceId === true ? "" : doubaoVoiceId ?? current?.doubaoVoiceId ?? "",
    referenceImage: current?.referenceImage ?? null,
    createdAt: current?.createdAt ?? now,
    updatedAt: now
  };
  for (const [key, parse] of [["aliases", characterAliases], ["roleType", roleType], ["personalityTags", personalityTags], ["usageNotes", value => codePointText(value, "使用说明", 200, true)],
    ["providerSelection", providerSelection]]) {
    if (Object.hasOwn(value, key)) next[key] = parse(value[key]);
    else if (current && Object.hasOwn(current, key)) next[key] = copyJson(current[key]);
  }
  if (Object.hasOwn(value, "builtinAssets")) next.builtinAssets = builtinAssetSelection(value.builtinAssets);
  else if (current?.builtinAssets) next.builtinAssets = copyJson(current.builtinAssets);
  assertRealRoleSource(next, Object.hasOwn(value, "publicAssets") || Boolean(current?.publicAssets));
  // Local selections never become generation bindings through a manual ID edit.
  assertBuiltinBinding(next);
  if (next.builtinAssets && Object.hasOwn(value, "publicAssets")) throw new CharacterStoreError("BUILTIN_BINDING_CONFLICT", "内置参考素材不能冒充远端素材校验", 409);
  assertProviderSelection(next);
  if (Object.hasOwn(value, "publicAssets")) {
    const selected = publicAssetSelection(value.publicAssets);
    if (!next.providerSelection || (selected.avatar && selected.avatar.assetId !== next.arkPersonId)
      || (selected.voice && selected.voice.assetId !== next.arkVoiceId)) {
      throw new CharacterStoreError("PUBLIC_SELECTION_MISMATCH", "公共素材与角色绑定不一致", 409);
    }
  }
  // Only retain a previous trusted snapshot while its exact binding/assets apply.
  if (current?.publicAssets && next.providerSelection
    && revisionOf(next.providerSelection) === revisionOf(current.providerSelection)) {
    const snapshot = copyJson(current.publicAssets);
    if (snapshot.avatar?.assetId !== next.arkPersonId) delete snapshot.avatar;
    if (snapshot.voice?.assetId !== next.arkVoiceId) delete snapshot.voice;
    if (!snapshot.avatar && !snapshot.voice) snapshot.verification.assetQuery = "UNVERIFIED";
    next.publicAssets = snapshot;
  }
  if (current?.arkExcludedConfigIds) {
    next.arkExcludedConfigIds = [...current.arkExcludedConfigIds];
    if (!isManualRole(next)) throw new CharacterStoreError("REAL_ROLE_SOURCE_CONFLICT", "真人角色的配置排除记录不能用于公共素材", 409);
  }
  return next;
}

function requireRevision(expectedRevision, document) {
  if (typeof expectedRevision !== "string" || expectedRevision !== revisionOf(document)) {
    throw new CharacterStoreError("REVISION_CONFLICT", "角色配置已被其他窗口更新", 409);
  }
}

// Host-private capture/restore tuple; callers must obtain it from the original trusted work binding.
function selectedRoleTuple(value, requireFingerprint = false, preparation = false) {
  const selected = copyJson(value);
  exactFields(selected, ["roleId", "roleRevision", "characterName", "catalogRevision", "personAssetId", "voiceAssetId"], ["selectedRoleFingerprint", "aliases"]);
  if (Object.hasOwn(selected,"aliases")) { characterAliases(selected.aliases); delete selected.aliases; }
  opaqueText(selected.roleId);
  if (cleanText(selected.characterName, "角色名称", 64, { required: true }) !== selected.characterName
    || ![selected.roleRevision, selected.catalogRevision].every(value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value))
    || selected.roleRevision !== selected.catalogRevision
    || !(typeof selected.personAssetId === "string" && PERSON_ID_PATTERN.test(selected.personAssetId))
    || !(preparation && selected.voiceAssetId === null || typeof selected.voiceAssetId === "string" && PERSON_ID_PATTERN.test(selected.voiceAssetId))
    || ((requireFingerprint || Object.hasOwn(selected, "selectedRoleFingerprint"))
      && (typeof selected.selectedRoleFingerprint !== "string" || !/^[0-9a-f]{64}$/.test(selected.selectedRoleFingerprint)))) {
    throw new CharacterStoreError("INVALID_INPUT", "原角色绑定格式无效");
  }
  return selected;
}

function selectedCharacter(document, selected, preparation = false, providerBinding, requireInScope = false) {
  if (!preparation && !Object.hasOwn(selected, "selectedRoleFingerprint")) requireRevision(selected.catalogRevision, document);
  const role = document.characters.find(entry => entry.id === selected.roleId);
  const character = role && characterForProvider(role, providerBinding, requireInScope);
  if (!character || !preparation && character.name !== selected.characterName
    || (character.builtinAssets?.avatar.assetId ?? character.arkPersonId) !== selected.personAssetId
    || ((character.builtinAssets?.voice.assetId ?? character.arkVoiceId) || (preparation ? null : "")) !== selected.voiceAssetId
    || (Object.hasOwn(selected, "selectedRoleFingerprint") && selectedFingerprint(character, selected, preparation) !== selected.selectedRoleFingerprint)) {
    throw new CharacterStoreError("REVISION_CONFLICT", "原角色绑定已变化", 409);
  }
  if (!preparation && !characterVideoReady(character)) throw new CharacterStoreError("VIDEO_BINDING_INCOMPLETE", "角色尚未同时绑定方舟真人视频形象与声音", 409);
  return character;
}

function createCharacter(document, input) {
  rejectUnknownFields(input, new Set(["expectedRevision", "action", "character", "operationId"]), "创建请求");
  if (document.characters.length >= MAX_CHARACTERS) throw new CharacterStoreError("LIMIT_REACHED", `最多可创建 ${MAX_CHARACTERS} 个角色`);
  const character = parseCharacterInput(input.character, undefined);
  ensureUniqueName(document.characters, character.name);
  const characters = [...document.characters];
  characters.push(character);
  return { document: { ...document, characters }, changedId: character.id };
}

function updateCharacter(document, input) {
  rejectUnknownFields(input, new Set(["expectedRevision", "action", "id", "character", "operationId"]), "更新请求");
  if (typeof input.id !== "string") throw new CharacterStoreError("INVALID_INPUT", "角色标识无效");
  const index = document.characters.findIndex((entry) => entry.id === input.id);
  if (index < 0) throw new CharacterStoreError("NOT_FOUND", "角色不存在", 404);
  const character = parseCharacterInput(input.character, document.characters[index]);
  ensureUniqueName(document.characters, character.name, character.id);
  const characters = document.characters.map((entry, at) => at === index ? character : entry);
  return { document: { ...document, characters }, changedId: character.id };
}

function deleteCharacter(document, input) {
  rejectUnknownFields(input, new Set(["expectedRevision", "action", "id"]), "删除请求");
  if (typeof input.id !== "string" || !document.characters.some((entry) => entry.id === input.id)) {
    throw new CharacterStoreError("NOT_FOUND", "角色不存在", 404);
  }
  return { document: { ...document, characters: document.characters.filter((entry) => entry.id !== input.id) } };
}

function clearReferenceImage(document, input) {
  rejectUnknownFields(input, new Set(["expectedRevision", "action", "id"]), "参考图删除请求");
  const index = document.characters.findIndex((entry) => entry.id === input.id);
  if (index < 0) throw new CharacterStoreError("NOT_FOUND", "角色不存在", 404);
  if (!document.characters[index].referenceImage) return { document, changedId: input.id };
  const now = new Date().toISOString();
  return {
    document: { ...document, characters: document.characters.map((entry, at) => at === index ? { ...entry, referenceImage: null, updatedAt: now } : entry) },
    changedId: input.id
  };
}

export function applyMutation(document, input) {
  if (!isRecord(input) || typeof input.action !== "string") throw new CharacterStoreError("INVALID_INPUT", "请求格式无效");
  requireRevision(input.expectedRevision, document);
  if (input.action === "createCharacter") return createCharacter(document, input);
  if (input.action === "updateCharacter") return updateCharacter(document, input);
  if (input.action === "deleteCharacter") return deleteCharacter(document, input);
  if (input.action === "clearReferenceImage") return clearReferenceImage(document, input);
  throw new CharacterStoreError("UNKNOWN_ACTION", "不支持的角色操作");
}

function pngDimensions(bytes) {
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  if (
    bytes.length < 45 || bytes.readUInt32BE(8) !== 13 ||
    bytes.subarray(12, 16).toString("ascii") !== "IHDR" ||
    !bytes.subarray(bytes.length - 12).equals(iend)
  ) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegDimensions(bytes) {
  const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  let dimensions = null;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (sofMarkers.has(marker) && length >= 7) {
      dimensions = { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    if (marker === 0xda) {
      const scanStart = offset + length;
      const hasScanData = scanStart < bytes.length - 2;
      const hasTerminalEoi = bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
      return dimensions && hasScanData && hasTerminalEoi ? dimensions : null;
    }
    offset += length;
  }
  return null;
}

function readUInt24LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function webpDimensions(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) return null;
  let offset = 12;
  let canvas = null;
  let primary = null;
  while (offset + 8 <= bytes.length) {
    const type = bytes.subarray(offset, offset + 4).toString("ascii");
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    const paddedEnd = end + (size % 2);
    if (end > bytes.length || paddedEnd > bytes.length) return null;
    if (type === "VP8X" && size >= 10) {
      canvas = { width: 1 + readUInt24LE(bytes, start + 4), height: 1 + readUInt24LE(bytes, start + 7) };
    } else if (type === "VP8 " && size >= 10 && bytes[start + 3] === 0x9d && bytes[start + 4] === 0x01 && bytes[start + 5] === 0x2a) {
      primary = { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff };
    } else if (type === "VP8L" && size >= 5 && bytes[start] === 0x2f) {
      const b1 = bytes[start + 1];
      const b2 = bytes[start + 2];
      const b3 = bytes[start + 3];
      const b4 = bytes[start + 4];
      primary = {
        width: 1 + b1 + ((b2 & 0x3f) << 8),
        height: 1 + (b2 >> 6) + (b3 << 2) + ((b4 & 0x0f) << 10)
      };
    }
    offset = paddedEnd;
  }
  return offset === bytes.length && primary ? canvas ?? primary : null;
}

function inspectReferenceImage(bytes, declaredMimeType) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1) throw new CharacterStoreError("INVALID_IMAGE", "参考图内容为空");
  if (bytes.length > MAX_REFERENCE_IMAGE_BYTES) throw new CharacterStoreError("IMAGE_TOO_LARGE", "参考图不能超过 10 MB", 413);
  const declared = typeof declaredMimeType === "string" ? declaredMimeType.toLowerCase().split(";", 1)[0].trim() : "";
  const descriptor = IMAGE_TYPES[declared];
  if (!descriptor || !descriptor.signature(bytes)) {
    throw new CharacterStoreError("INVALID_IMAGE", "仅支持真实的 PNG、JPEG 或 WebP 图片", 415);
  }
  const dimensions = descriptor.dimensions(bytes);
  if (
    !dimensions || !Number.isInteger(dimensions.width) || !Number.isInteger(dimensions.height) ||
    dimensions.width < 1 || dimensions.height < 1 ||
    dimensions.width > 8192 || dimensions.height > 8192 ||
    dimensions.width * dimensions.height > 40_000_000
  ) {
    throw new CharacterStoreError("INVALID_IMAGE", "参考图无法解析或像素尺寸过大", 415);
  }
  return { mimeType: declared, extension: descriptor.extension };
}

function cleanFileName(value) {
  const name = cleanText(value, "参考图文件名", 200, { required: true });
  if (basename(name) !== name || /[\\/]/.test(name)) throw new CharacterStoreError("INVALID_IMAGE_NAME", "参考图文件名无效");
  return name;
}

function imageDirectory(path) {
  return join(dirname(path), "reference-images");
}

async function ensureImageDirectory(path, { create = false } = {}) {
  const directory = imageDirectory(path);
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new CharacterStoreError("STORAGE_INVALID", "参考图目录不是安全的本地目录", 500);
    }
    if (create) await chmod(directory, 0o700);
    return directory;
  } catch (error) {
    if (!create && error?.code === "ENOENT") return null;
    if (error instanceof CharacterStoreError) throw error;
    throw new CharacterStoreError("STORAGE_INVALID", "无法访问参考图目录", 500);
  }
}

function imagePath(path, storageName) {
  if (typeof storageName !== "string" || !STORAGE_NAME_PATTERN.test(storageName)) {
    throw new CharacterStoreError("STORAGE_INVALID", "参考图存储标识无效", 500);
  }
  return join(imageDirectory(path), storageName);
}

async function writeReferenceFile(path, storageName, bytes, check = () => {}) {
  const directory = await ensureImageDirectory(path, { create: true });
  check();
  const destination = imagePath(path, storageName);
  const temp = join(directory, `.reference-${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
    await chmod(temp, 0o600);
    check();
    await rename(temp, destination);
    return destination;
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

function removedImageNames(before, after) {
  const retained = new Set(after.characters.map((entry) => entry.referenceImage?.storageName).filter(Boolean));
  return before.characters.map((entry) => entry.referenceImage?.storageName).filter((entry) => entry && !retained.has(entry));
}

async function removeImages(path, storageNames) {
  if (storageNames.length === 0 || !(await ensureImageDirectory(path))) return;
  await Promise.all(storageNames.map((storageName) => rm(imagePath(path, storageName), { force: true })));
}

async function garbageCollectImages(path, document) {
  const directory = await ensureImageDirectory(path);
  if (!directory) return;
  const retained = new Set(document.characters.map((entry) => entry.referenceImage?.storageName).filter(Boolean));
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  await Promise.all(entries.map(async (entry) => {
    if (!entry.isFile() || !STORAGE_NAME_PATTERN.test(entry.name) || retained.has(entry.name)) return;
    await rm(imagePath(path, entry.name), { force: true });
  }));
}

export function createCharacterStore(path, { requireOwner = false, legacyRoleOwner, validateCharacter } = {}) {
  if (legacyRoleOwner !== undefined) legacyRoleOwner = characterOwner(legacyRoleOwner);
  if (validateCharacter !== undefined && typeof validateCharacter !== "function") throw new CharacterStoreError("INVALID_INPUT", "角色校验接口无效");
  let queue = Promise.resolve();
  const serialize = (operation) => {
    const run = queue.then(operation);
    queue = run.catch(() => {});
    return run;
  };
  const checkAuthority = authority => {
    if (!requireOwner && authority === undefined) return;
    if (typeof authority?.assertCurrent !== "function") throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
    characterOwner(authority.accountOwner);
    try { authority.assertCurrent(); } catch { throw new CharacterStoreError("MEMBER_CHANGED", "当前会员已变化", 409); }
  };
  const admitDocument = (document, authority) => {
    checkAuthority(authority);
    if (requireOwner || authority) {
      const owner = document.accountOwner ?? legacyRoleOwner;
      if (owner && !sameCharacterOwner(owner, authority.accountOwner)) throw new CharacterStoreError("ROLE_NOT_OWNED", "角色库不属于当前会员", 403);
      if (!owner && document.characters.length) throw new CharacterStoreError("ROLE_OWNER_BINDING_REQUIRED", "原角色库归属待绑定，原资产已保留", 409);
    }
    return document;
  };
  const admitted = async authority => {
    checkAuthority(authority);
    return admitDocument(await readDocument(path, () => checkAuthority(authority)), authority);
  };
  const bindOwner = (document, authority) => authority && !document.accountOwner && !legacyRoleOwner
    ? { ...document, accountOwner: characterOwner(authority.accountOwner) } : document;
  const write = (authority, operation) => serialize(async () => {
    checkAuthority(authority);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    checkAuthority(authority);
    let lock;
    try {
      try { lock = await open(`${path}.lock`, "wx", 0o600); }
      catch (error) { if (error?.code === "EEXIST") throw new CharacterStoreError("LOCK_BUSY", "角色库正在保存，请稍后重读", 409); throw error; }
      checkAuthority(authority);
      return await operation();
    } finally { if (lock) { await lock.close(); await rm(`${path}.lock`, { force: true }); } }
  });
  const validateCandidate = async (current, document, changedId, input, authority) => {
    let assertValidated = () => {};
    if (["createCharacter", "updateCharacter"].includes(input.action)) {
      const next = document.characters.find(entry => entry.id === changedId);
      if (!validateCharacter && (next.providerSelection || next.publicAssets || next.builtinAssets || input.character.arkConfigExclusion)) throw new CharacterStoreError("TRUSTED_VALIDATION_REQUIRED", "角色配置需要当前服务校验", 409);
      if (validateCharacter) {
        const previous = current.characters.find(entry => entry.id === changedId) ?? null;
        const validation = await validateCharacter(copyJson(next), copyJson(previous), copyJson(input), authority);
        checkAuthority(authority);
        exactFields(validation, ["assertCurrent"], ["publicAssets", "builtinAssets"]);
        if (typeof validation.assertCurrent !== "function") throw new CharacterStoreError("TRUSTED_VALIDATION_REQUIRED", "角色校验租约无效", 409);
        assertValidated = validation.assertCurrent;
        assertValidated();
        if (next.builtinAssets) {
          if (!Object.hasOwn(validation, "builtinAssets") || Object.hasOwn(validation, "publicAssets")) {
            throw new CharacterStoreError("TRUSTED_VALIDATION_REQUIRED", "内置素材选择缺少本地目录校验", 409);
          }
          const snapshot = builtinAssetSelection(validation.builtinAssets, true), selected = next.builtinAssets;
          if (snapshot.source !== selected.source || snapshot.catalogVersion !== selected.catalogVersion
            || snapshot.avatar.groupId !== selected.avatar.groupId || snapshot.avatar.assetId !== selected.avatar.assetId
            || snapshot.voice.assetId !== selected.voice.assetId) throw new CharacterStoreError("BUILTIN_SELECTION_MISMATCH", "内置素材校验结果与选择不一致", 409);
          next.builtinAssets = snapshot;
        } else if (Object.hasOwn(validation, "builtinAssets")) {
          throw new CharacterStoreError("BUILTIN_SELECTION_MISMATCH", "内置素材校验结果与选择不一致", 409);
        }
        if (Object.hasOwn(validation, "publicAssets")) {
          const snapshot = publicAssetSnapshot(copyJson(validation.publicAssets));
          assertAssetBinding(next, snapshot);
          if (Object.hasOwn(input.character, "publicAssets")) {
            const selected = publicAssetSelection(input.character.publicAssets);
            if ((selected.avatar && (snapshot.avatar?.assetId !== selected.avatar.assetId || snapshot.avatar?.groupId !== selected.avatar.groupId))
              || (selected.voice && snapshot.voice?.assetId !== selected.voice.assetId)) throw new CharacterStoreError("PUBLIC_SELECTION_MISMATCH", "公共素材校验结果与选择不一致", 409);
          }
          next.publicAssets = snapshot;
        } else if (Object.hasOwn(input.character, "publicAssets")) {
          throw new CharacterStoreError("TRUSTED_VALIDATION_REQUIRED", "公共素材选择缺少可信校验结果", 409);
        }
      }
    }
    return assertValidated;
  };
  // Host-private identity capture permits an absent voice; it does not declare video readiness.
  function fingerprint(authority, { allowMissing = false, selected, providerBinding, requireInScope = false } = {}, preparation = false) {
      checkAuthority(authority);
      if (selected !== undefined) selected = selectedRoleTuple(selected, false, preparation);
      const current = readDocumentSync(path, () => checkAuthority(authority), { allowMissing: selected === undefined && allowMissing });
      admitDocument(current.document, authority);
      return selected === undefined ? current.fingerprint : selectedFingerprint(selectedCharacter(current.document, selected, preparation, providerBinding, requireInScope), selected, preparation);
    }
  function resolveBinding(preparation, name, expectedRevision, expectedProviderConfigId = "legacy-ark", expectedCredentialRef = "ARK_API_KEY", authority) {
      const selected = expectedRevision !== null && typeof expectedRevision === "object" ? selectedRoleTuple(expectedRevision, true, preparation) : undefined;
      return serialize(async () => {
        const document = await admitted(authority);
        if (!preparation && !selected) requireRevision(expectedRevision, document);
        const requestedName = cleanText(name, "角色名称", 64, { required: true });
        if (!preparation && selected && requestedName !== selected.characterName) throw new CharacterStoreError("REVISION_CONFLICT", "原角色名称已变化", 409);
        const providerBinding = { configId: expectedProviderConfigId, credentialRef: expectedCredentialRef };
        const character = selected ? selectedCharacter(document, selected, preparation, providerBinding)
          : characterForProvider(matchCharacterSelector(document.characters, requestedName), providerBinding, true);
        if (!(character.builtinAssets?.avatar.assetId ?? character.arkPersonId) || (!preparation && !characterVideoReady(character))) {
          throw new CharacterStoreError("VIDEO_BINDING_INCOMPLETE", "角色尚未同时绑定方舟真人视频形象与声音", 409);
        }
        const personAssetId = character.builtinAssets?.avatar.assetId ?? character.arkPersonId;
        const voiceAssetId = (character.builtinAssets?.voice.assetId ?? character.arkVoiceId) || null;
        if (!PERSON_ID_PATTERN.test(personAssetId) || !(preparation && voiceAssetId === null) && !PERSON_ID_PATTERN.test(voiceAssetId)) {
          throw new CharacterStoreError("STORAGE_INVALID", "角色视频资产绑定无效", 500);
        }
        return Object.freeze({
          ...(preparation ? { roleId: character.id, ...(character.aliases ? { aliases: [...character.aliases] } : {}) } : {}),
          characterName: character.name,
          catalogRevision: selected?.catalogRevision ?? revisionOf(document),
          personAssetId,
          voiceAssetId
        });
      });
    }
  return {
    path,
    // Host-only metadata used to choose a member path; never exposes role names or assets.
    ownershipSync(authority) {
      checkAuthority(authority);
      const { document } = readDocumentSync(path, () => checkAuthority(authority), { allowMissing: true });
      return { accountOwner: document.accountOwner ?? legacyRoleOwner ?? null, hasCharacters: document.characters.length > 0 };
    },
    ownership(authority) {
      return serialize(async () => {
        checkAuthority(authority);
        const document = await readDocument(path, () => checkAuthority(authority));
        checkAuthority(authority);
        return { accountOwner: document.accountOwner ?? legacyRoleOwner ?? null, hasCharacters: document.characters.length > 0 };
      });
    },
    read(authority) {
      return serialize(async () => {
        const document = await admitted(authority);
        return { revision: revisionOf(document), config: publicView(document) };
      });
    },
    inspect(input, authority) {
      input = copyJson(input);
      if (!isRecord(input) || !["createCharacter", "updateCharacter"].includes(input.action)) throw new CharacterStoreError("INVALID_INPUT", "只支持角色保存前检查");
      if (Buffer.byteLength(JSON.stringify(input)) > 128 * 1024) throw new CharacterStoreError("INVALID_INPUT", "角色请求过大", 413);
      if (Object.hasOwn(input, "operationId")) operationId(input.operationId);
      return serialize(async () => {
        const current = await admitted(authority), revision = revisionOf(current);
        const applied = applyMutation(current, input), changedId = applied.changedId;
        const assertValidated = await validateCandidate(current, applied.document, changedId, input, authority);
        checkAuthority(authority);
        assertValidated();
        const latest = await admitted(authority);
        checkAuthority(authority);
        assertValidated();
        if (revisionOf(latest) !== revision) throw new CharacterStoreError("REVISION_CONFLICT", "角色配置已被其他窗口更新", 409);
        // This transient candidate is never written, receipted or added to the catalog.
        return { revision, config: { schemaVersion: applied.document.schemaVersion,
          characters: [publicCharacter(applied.document.characters.find(role => role.id === changedId))] } };
      });
    },
    readOperation(value, authority) {
      return serialize(async () => {
        const id = operationId(value), document = await admitted(authority);
        const receipt = document.operationReceipts?.find(entry => entry.operationId === id);
        return { revision: revisionOf(document), config: publicView(document),
          operation: receipt ? { ...receipt, state: "CONFIRMED" } : { operationId: id, state: "UNKNOWN" } };
      });
    },
    fingerprint: (authority, options) => fingerprint(authority, options),
    fingerprintPreparation: (authority, options) => fingerprint(authority, options, true),
    resolveVideoBinding: (...args) => resolveBinding(false, ...args),
    readPreparationBinding: (...args) => resolveBinding(true, ...args),
    async mutate(input, authority) {
      // Keep the original request, including its original CAS revision, stable
      // while queued or awaiting the trusted provider check.
      input = copyJson(input);
      if (!isRecord(input)) throw new CharacterStoreError("INVALID_INPUT", "请求格式无效");
      if (Buffer.byteLength(JSON.stringify(input)) > 128 * 1024) throw new CharacterStoreError("INVALID_INPUT", "角色请求过大", 413);
      let requestId, requestDigest;
      if (Object.hasOwn(input, "operationId")) {
        requestId = operationId(input.operationId);
        if (!["createCharacter", "updateCharacter"].includes(input.action)) throw new CharacterStoreError("INVALID_INPUT", "该操作不支持保存回执");
        rejectUnknownFields(input, new Set(["action", "expectedRevision", "operationId", "character", ...(input.action === "updateCharacter" ? ["id"] : [])]), "保存请求");
        rejectUnknownFields(input.character, CHARACTER_INPUT_FIELDS, "角色资料");
        const original = { ...input };
        delete original.operationId;
        requestDigest = revisionOf(original);
      }
      return write(authority, async () => {
        const current = await admitted(authority);
        const previousReceipt = requestId && current.operationReceipts?.find(entry => entry.operationId === requestId);
        if (previousReceipt) {
          if (previousReceipt.requestDigest !== requestDigest) throw new CharacterStoreError("OPERATION_CONFLICT", "保存操作标识已用于不同请求", 409);
          return { revision: revisionOf(current), config: publicView(current), changedId: previousReceipt.changedId,
            operation: { ...previousReceipt, state: "CONFIRMED" } };
        }
        const applied = applyMutation(current, input), changedId = applied.changedId;
        const document = bindOwner(applied.document, authority);
        const assertValidated = await validateCandidate(current, document, changedId, input, authority);
        const check = () => { checkAuthority(authority); assertValidated(); };
        let receipt;
        if (requestId) {
          receipt = { operationId: requestId, action: input.action, requestDigest, changedId, committedAt: new Date().toISOString() };
          document.operationReceipts = [...(current.operationReceipts ?? []), receipt].slice(-MAX_OPERATION_RECEIPTS);
        }
        let saved;
        try {
          check();
          await writeDocument(path, document, check);
          check();
          saved = admitDocument(await readDocument(path, check, { allowMissing: false }), authority);
          check();
          if (revisionOf(saved) !== revisionOf(document)) throw new CharacterStoreError("WRITE_OUTCOME_UNKNOWN", "保存结果待按原操作核对", 409);
        } catch (error) {
          if (error instanceof CharacterStoreError) throw error;
          throw new CharacterStoreError("WRITE_OUTCOME_UNKNOWN", "保存结果待按原操作核对", 409);
        }
        // Cleanup may only use the confirmed on-disk catalog.
        await removeImages(path, removedImageNames(current, saved)).catch(() => {});
        await garbageCollectImages(path, saved).catch(() => {});
        check();
        return { revision: revisionOf(saved), config: publicView(saved), ...(changedId === undefined ? {} : { changedId }),
          ...(receipt ? { operation: { ...receipt, state: "CONFIRMED" } } : {}) };
      });
    },
    attachReferenceImage({ id, expectedRevision, fileName, mimeType, bytes }, authority) {
      return write(authority, async () => {
        const current = await admitted(authority);
        requireRevision(expectedRevision, current);
        const index = current.characters.findIndex((entry) => entry.id === id);
        if (index < 0) throw new CharacterStoreError("NOT_FOUND", "角色不存在", 404);
        const safeName = cleanFileName(fileName);
        const inspected = inspectReferenceImage(bytes, mimeType);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const storageName = `${randomUUID()}-${sha256.slice(0, 16)}.${inspected.extension}`;
        const destination = await writeReferenceFile(path, storageName, bytes, () => checkAuthority(authority));
        const now = new Date().toISOString();
        const referenceImage = { storageName, fileName: safeName, mimeType: inspected.mimeType, size: bytes.length, sha256, uploadedAt: now };
        const document = {
          ...current,
          characters: current.characters.map((entry, at) => at === index ? { ...entry, referenceImage, updatedAt: now } : entry)
        };
        try {
          checkAuthority(authority);
          await writeDocument(path, document, () => checkAuthority(authority));
        } catch (error) {
          await rm(destination, { force: true }).catch(() => {});
          throw error;
        }
        checkAuthority(authority);
        await removeImages(path, removedImageNames(current, document)).catch(() => {});
        await garbageCollectImages(path, document).catch(() => {});
        checkAuthority(authority);
        return { revision: revisionOf(document), config: publicView(document), changedId: id };
      });
    },
    readReferenceImage(id, authority) {
      return serialize(async () => {
        const document = await admitted(authority);
        const character = document.characters.find((entry) => entry.id === id);
        if (!character) throw new CharacterStoreError("NOT_FOUND", "角色不存在", 404);
        const metadata = character.referenceImage;
        if (!metadata) throw new CharacterStoreError("NOT_FOUND", "该角色尚未上传参考图", 404);
        try {
          if (!(await ensureImageDirectory(path))) {
            throw new CharacterStoreError("STORAGE_INVALID", "参考图目录缺失", 500);
          }
          checkAuthority(authority);
          const source = imagePath(path, metadata.storageName);
          const info = await lstat(source);
          checkAuthority(authority);
          if (info.isSymbolicLink() || !info.isFile() || info.size !== metadata.size) {
            throw new CharacterStoreError("STORAGE_INVALID", "参考图存储无效", 500);
          }
          const bytes = await readFile(source);
          checkAuthority(authority);
          if (createHash("sha256").update(bytes).digest("hex") !== metadata.sha256) {
            throw new CharacterStoreError("STORAGE_INVALID", "参考图摘要校验失败", 500);
          }
          inspectReferenceImage(bytes, metadata.mimeType);
          return { bytes, metadata: publicReferenceImage(character) };
        } catch (error) {
          if (error instanceof CharacterStoreError) throw error;
          if (error?.code === "ENOENT") throw new CharacterStoreError("STORAGE_INVALID", "参考图文件缺失", 500);
          throw new CharacterStoreError("STORAGE_INVALID", "无法读取参考图", 500);
        }
      });
    }
  };
}
