import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join } from "node:path";
import { CharacterStoreError, MAX_REFERENCE_IMAGE_BYTES, characterOwner, sameCharacterOwner, copyCharacterMutation, createCharacterStore } from "./role-store.js";
import { listBuiltinAssets, readBuiltinPreview, validateBuiltinSelection } from './builtin-assets.js';
import { createCharacterResources, RESOURCE_VIEWS } from './character-resources.js';
import { SEEDANCE_20_MODEL, governedModelProfile, validateArkProviderBinding } from '../../dsh-ark-generation/lib/executor.js';
export { createGenerationPlanBindings } from "./plan.js";

export const name = "baishang-character-settings";
export const inject = ["webServer"];
export const ROUTE = "/api/baishang/characters";
export const REFERENCE_IMAGE_ROUTE = `${ROUTE}/reference-image`;

const MAX_JSON_BYTES = 128 * 1024;
const MAX_QUERY_BYTES = 8 * 1024;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const serviceIdentity = value => value?.[Symbol.for("cordis.original")] ?? value;
const SCOPE_KEYS = ["region", "project", "identityRef", "managementCredentialVersionRef"];
const PUBLIC_ERRORS = {
  INVALID_INPUT: [422, "公共素材请求格式无效"],
  MEMBER_CHANGED: [409, "当前会员已变化"],
  PROVIDER_BINDING_CHANGED: [409, "方舟配置已变化，请重新确认绑定"],
  CREDENTIAL_NOT_CONFIGURED: [409, "请先配置方舟凭据"],
  PUBLIC_SCOPE_CHANGED: [409, "公共素材范围已变化，请重新选择"],
  PUBLIC_CATALOG_API_UNVERIFIED: [503, "公共素材目录尚未接通"],
  PUBLIC_SELECTION_UNAVAILABLE: [409, "所选公共素材暂不可用"],
  CATALOG_REQUEST_ABORTED: [409, "公共素材请求已取消"],
  CATALOG_TIMEOUT: [504, "公共素材请求超时"],
  CATALOG_SOURCE_UNAVAILABLE: [503, "公共素材来源暂不可用"],
  CATALOG_PAGE_INVALID: [502, "公共素材分页响应无效"],
  CATALOG_CURSOR_INVALID: [409, "公共素材分页已失效，请重新查询"],
  CATALOG_LIMIT_REACHED: [409, "公共素材查询达到限制"],
  PREVIEW_UNTRUSTED: [502, "公共素材预览来源无法核验"]
};

function captureService(ctx, name) {
  const value = ctx.get(name), original = serviceIdentity(value);
  const registration = ctx.reflect?._getImpl(name), registered = serviceIdentity(registration?.value);
  return { value, assertCurrent() {
    if (serviceIdentity(ctx.get(name)) !== original || ctx.reflect?._getImpl(name) !== registration ||
        serviceIdentity(registration?.value) !== registered) {
      throw new CharacterStoreError("MEMBER_CHANGED", "当前服务已变化，请重新发起操作", 409);
    }
  } };
}

function routeQuery(req) {
  const url = req.url ?? ROUTE, at = url.indexOf("?");
  const raw = at < 0 ? "" : url.slice(at + 1);
  const invalid = () => { throw new CharacterStoreError("INVALID_QUERY", "角色请求参数无效", 400); };
  if (Buffer.byteLength(raw, "utf8") > MAX_QUERY_BYTES) throw new CharacterStoreError("QUERY_TOO_LARGE", "角色请求参数过长", 413);
  if (req.method === "POST" && at >= 0) invalid();
  if (raw.includes("#") || /%(?![\da-f]{2})/i.test(raw)) invalid();
  const query = new URLSearchParams(raw);
  for (const key of query.keys()) if (!["view", "input", "operationId"].includes(key) || query.getAll(key).length !== 1) invalid();
  if (!query.size) return {};
  if (req.method !== "GET") invalid();
  if (query.has("operationId")) {
    if (query.size !== 1 || !OPERATION_ID.test(query.get("operationId"))) invalid();
    return { operationId: query.get("operationId") };
  }
  const view = query.get("view");
  if (view === "public-config") { if (query.size !== 1) invalid(); return { view }; }
  if (!["public-assets", "public-preview", "builtin-assets", "builtin-preview", ...RESOURCE_VIEWS].includes(view) || query.size !== 2 || !query.has("input")) invalid();
  try { return { view, input: JSON.parse(query.get("input")) }; }
  catch { invalid(); }
}

function publicAssetError(error) {
  const known = error?.name === "PublicAssetError" && Object.hasOwn(PUBLIC_ERRORS, error.code) ? PUBLIC_ERRORS[error.code] : null;
  return known ? new CharacterStoreError(error.code, known[1], known[0]) : new CharacterStoreError("INTERNAL", "角色设置暂时不可用", 500);
}

function storagePath(config) {
  if (config.storagePath !== undefined) {
    if (typeof config.storagePath !== "string" || !isAbsolute(config.storagePath) || config.storagePath.includes("\0")) {
      throw new TypeError("character-settings storagePath must be an absolute path");
    }
    return config.storagePath;
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  return join(dshHome, "baishang-ai", "characters.json");
}

function securityHeaders(extra = {}) {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    ...extra
  };
}

function sendJson(res, status, body, extra = {}) {
  res.writeHead(status, securityHeaders({ "content-type": "application/json; charset=utf-8", ...extra }));
  res.end(JSON.stringify(body));
}

function loopbackHost(req) {
  const host = req.headers.host;
  if (typeof host !== "string") return false;
  try {
    const hostname = new URL(`http://${host}`).hostname;
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

function loopbackPeer(req) {
  const address = req.socket?.remoteAddress;
  return typeof address === "string" && (
    address === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(address) ||
    /^::ffff:127(?:\.\d{1,3}){3}$/i.test(address)
  );
}

function sameOrigin(req) {
  const host = req.headers.host;
  const origin = req.headers.origin;
  return typeof host === "string" && typeof origin === "string" && origin === `http://${host}`;
}

function crossSite(req) {
  return String(req.headers["sec-fetch-site"] ?? "").toLowerCase() === "cross-site";
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new CharacterStoreError("BODY_TOO_LARGE", "请求内容过大", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/json")) throw new CharacterStoreError("CONTENT_TYPE", "请求必须使用 JSON", 415);
  try {
    return JSON.parse((await readBody(req, MAX_JSON_BYTES)).toString("utf8"));
  } catch (error) {
    if (error instanceof CharacterStoreError) throw error;
    throw new CharacterStoreError("INVALID_JSON", "JSON 格式无效", 400);
  }
}

function sendError(res, error) {
  const known = error instanceof CharacterStoreError;
  sendJson(res, known ? error.status : 500, {
    ok: false,
    error: {
      code: known ? error.code : "INTERNAL",
      message: known ? error.message : "角色设置暂时不可用"
    }
  });
}

function guardLocalRequest(req, res) {
  if (!loopbackHost(req) || !loopbackPeer(req)) {
    sendJson(res, 403, { ok: false, error: { code: "LOOPBACK_ONLY", message: "该设置仅限本机访问" } });
    return false;
  }
  if (crossSite(req)) {
    sendJson(res, 403, { ok: false, error: { code: "CROSS_SITE", message: "拒绝跨站请求" } });
    return false;
  }
  return true;
}

export function createRouteHandler(store, { captureOwner, readPublic, resourceMutate } = {}) {
  return async (req, res) => {
    if (!guardLocalRequest(req, res)) return;
    try {
      const query = routeQuery(req);
      if (typeof captureOwner !== "function") throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
      const captured = captureOwner();
      captured.assertCurrent();
      if (req.method === "GET" || req.method === "HEAD") {
        if (query.view) {
          if (typeof readPublic !== "function") throw new CharacterStoreError("PUBLIC_ASSETS_UNAVAILABLE", "公共素材服务暂不可用", 503);
          const data = await readPublic(query.view, query.input, captured);
          captured.assertCurrent();
          sendJson(res, 200, { ok: true, data });
          return;
        }
        const result = query.operationId === undefined ? await store.read(captured) : await store.readOperation(query.operationId, captured);
        captured.assertCurrent();
        if (req.method === "HEAD") {
          res.writeHead(200, securityHeaders({ "content-type": "application/json; charset=utf-8" }));
          res.end();
          return;
        }
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (req.method === "POST") {
        if (!sameOrigin(req)) {
          sendJson(res, 403, { ok: false, error: { code: "SAME_ORIGIN_REQUIRED", message: "角色设置仅接受同源请求" } });
          return;
        }
        const body = await readJson(req);
        captured.assertCurrent();
        let result;
        if (body && Object.hasOwn(body, 'resourceAction')) {
          if (Object.keys(body).some(key => !['resourceAction', 'input'].includes(key)) || typeof resourceMutate !== 'function')
            throw new CharacterStoreError('INVALID_INPUT', '资源请求格式无效');
          result = { data: await resourceMutate(body.resourceAction, body.input, captured) };
        } else result = await store.mutate(body, captured);
        captured.assertCurrent();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "不支持该请求方式" } }, { allow: "GET, HEAD, POST" });
    } catch (error) {
      sendError(res, error);
    }
  };
}

function roleIdFromImageUrl(req) {
  const pathname = new URL(req.url ?? "", "http://localhost").pathname;
  const prefix = `${REFERENCE_IMAGE_ROUTE}/`;
  if (!pathname.startsWith(prefix)) throw new CharacterStoreError("NOT_FOUND", "参考图地址无效", 404);
  const encoded = pathname.slice(prefix.length);
  if (!encoded || encoded.includes("/")) throw new CharacterStoreError("NOT_FOUND", "参考图地址无效", 404);
  try {
    const id = decodeURIComponent(encoded);
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("invalid");
    return id;
  } catch {
    throw new CharacterStoreError("NOT_FOUND", "参考图地址无效", 404);
  }
}

function uploadFileName(req) {
  const encoded = req.headers["x-file-name"];
  if (typeof encoded !== "string" || !encoded) throw new CharacterStoreError("IMAGE_NAME_REQUIRED", "缺少参考图文件名");
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw new CharacterStoreError("INVALID_IMAGE_NAME", "参考图文件名无效");
  }
}

export function createReferenceImageHandler(store, { captureOwner } = {}) {
  return async (req, res) => {
    if (!guardLocalRequest(req, res)) return;
    try {
      if (typeof captureOwner !== "function") throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
      const captured = captureOwner();
      captured.assertCurrent();
      const id = roleIdFromImageUrl(req);
      if (req.method === "GET" || req.method === "HEAD") {
        const { bytes, metadata } = await store.readReferenceImage(id, captured);
        captured.assertCurrent();
        res.writeHead(200, securityHeaders({
          "content-type": metadata.mimeType,
          "content-length": String(bytes.length),
          "cache-control": "private, no-store",
          etag: `"${metadata.sha256}"`
        }));
        res.end(req.method === "HEAD" ? undefined : bytes);
        return;
      }
      if (req.method === "POST") {
        if (!sameOrigin(req)) {
          sendJson(res, 403, { ok: false, error: { code: "SAME_ORIGIN_REQUIRED", message: "参考图上传仅接受同源请求" } });
          return;
        }
        const expectedRevision = req.headers["if-match"];
        const mimeType = String(req.headers["content-type"] ?? "");
        const bytes = await readBody(req, MAX_REFERENCE_IMAGE_BYTES + 1);
        captured.assertCurrent();
        const result = await store.attachReferenceImage({
          id,
          expectedRevision,
          fileName: uploadFileName(req),
          mimeType,
          bytes
        }, captured);
        captured.assertCurrent();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "不支持该请求方式" } }, { allow: "GET, HEAD, POST" });
    } catch (error) {
      sendError(res, error);
    }
  };
}

/** Same captured membership boundary as videoSettings; no request can name an owner. */
export function captureCharacterOwner(ctx) {
  const service = captureService(ctx, "membershipSession"), member = service.value;
  if (typeof member?.captureBusinessSession !== "function" || typeof member.getSessionGeneration !== "function") throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
  let captured, generation;
  try { captured = member.captureBusinessSession(); generation = member.getSessionGeneration(); }
  catch { throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401); }
  const accountOwner = characterOwner(captured?.accountOwner);
  if (!Number.isSafeInteger(generation) || typeof captured.assertCurrent !== "function") throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
  const assertCurrent = () => {
    try {
      service.assertCurrent();
      if (member.getSessionGeneration() !== generation) throw new Error();
      captured.assertCurrent();
    } catch { throw new CharacterStoreError("MEMBER_CHANGED", "当前会员已变化", 409); }
  };
  assertCurrent();
  return Object.freeze({ accountOwner, assertCurrent });
}

/** Existing catalog remains in place. New members get separate copies of no data. */
export function createMemberCharacterStore(path, { legacyRoleOwner, validateCharacter } = {}) {
  const legacy = createCharacterStore(path, { requireOwner: true, legacyRoleOwner, validateCharacter });
  const stores = new Map();
  const select = (captured, prior) => {
    if (typeof captured?.assertCurrent !== "function") throw new CharacterStoreError("MEMBERSHIP_LOGIN_REQUIRED", "请先登录当前会员", 401);
    const owner = characterOwner(captured.accountOwner);
    captured.assertCurrent();
    if (prior.accountOwner && sameCharacterOwner(prior.accountOwner, owner)) return { store: legacy, legacyStatus: "BOUND" };
    const key = createHash("sha256").update(JSON.stringify(owner)).digest("hex");
    if (!stores.has(key)) stores.set(key, createCharacterStore(join(dirname(path), "members", key, "characters.json"), { requireOwner: true, validateCharacter }));
    return { store: stores.get(key), legacyStatus: !prior.accountOwner && prior.hasCharacters ? "ROLE_OWNER_BINDING_REQUIRED" : "NOT_ASSIGNED" };
  };
  const invoke = async (method, args, captured) => {
    const selected = select(captured, await legacy.ownership(captured));
    const value = await selected.store[method](...args, captured);
    captured.assertCurrent();
    return method === "read" || method === "readOperation" || method === "mutate" || method === "attachReferenceImage"
      ? { ...value, legacyStatus: selected.legacyStatus } : value;
  };
  return Object.freeze({
    fingerprint: (captured, options) => {
      const selected = select(captured, legacy.ownershipSync(captured));
      const revision = selected.store.fingerprint(captured, options);
      captured.assertCurrent();
      return revision;
    },
    fingerprintPreparation: (captured, options) => {
      const selected = select(captured, legacy.ownershipSync(captured));
      const revision = selected.store.fingerprintPreparation(captured, options);
      captured.assertCurrent();
      return revision;
    },
    readPreparationBinding: (name, revision, configId, ref, captured) => invoke("readPreparationBinding", [name,
      revision !== null && typeof revision === "object" ? copyCharacterMutation(revision) : revision, configId, ref], captured),
    read: captured => invoke("read", [], captured),
    readOperation: (operationId, captured) => invoke("readOperation", [operationId], captured),
    mutate: (input, captured) => invoke("mutate", [copyCharacterMutation(input)], captured),
    attachReferenceImage: (input, captured) => invoke("attachReferenceImage", [input], captured),
    readReferenceImage: (id, captured) => invoke("readReferenceImage", [id], captured),
    resolveVideoBinding: (name, revision, configId, ref, captured) => invoke("resolveVideoBinding", [name,
      revision !== null && typeof revision === "object" ? copyCharacterMutation(revision) : revision, configId, ref], captured)
  });
}

export function apply(ctx, config = {}) {
  let closed = false;
  const resourceLifetime = new AbortController();
  ctx.effect(() => () => { closed = true; resourceLifetime.abort(); });
  const captureOwner = () => {
    const captured = captureCharacterOwner(ctx);
    return { accountOwner: captured.accountOwner, assertCurrent() {
      if (closed) throw new CharacterStoreError("MEMBER_CHANGED", "角色服务已关闭", 409);
      captured.assertCurrent();
    } };
  };
  const authority = captured => ({ accountOwner: captured?.accountOwner, assertCurrent() {
    if (closed || typeof captured?.assertCurrent !== "function") throw new CharacterStoreError("MEMBER_CHANGED", "角色服务已关闭", 409);
    captured.assertCurrent();
  } });
  const publicService = captured => {
    const current = captureService(ctx, "arkPublicAssets");
    if (!current.value) throw new CharacterStoreError("PUBLIC_ASSETS_UNAVAILABLE", "公共素材服务暂不可用", 503);
    const member = authority(captured);
    const owner = Object.freeze({ accountOwner: member.accountOwner, assertCurrent() {
      member.assertCurrent();
      current.assertCurrent();
    } });
    owner.assertCurrent();
    return { assertCurrent: owner.assertCurrent, async call(method, input) {
      owner.assertCurrent();
      if (typeof current.value[method] !== "function") throw new CharacterStoreError("PUBLIC_ASSETS_UNAVAILABLE", "公共素材服务暂不可用", 503);
      let result;
      try {
        result = await (method === "readConfigSummary" ? current.value[method](owner) : current.value[method](input, owner));
      } catch (error) {
        owner.assertCurrent();
        throw publicAssetError(error);
      }
      owner.assertCurrent();
      return result;
    } };
  };
  const sameScope = (a, b) => a && b && SCOPE_KEYS.every(key => a[key] === b[key]);
  const activeProvider = (summary, selection) => {
    if (!Array.isArray(summary?.providers)) throw new CharacterStoreError("PUBLIC_ASSETS_UNAVAILABLE", "公共素材服务暂不可用", 503);
    const profile = summary.providers.find(item => item.configId === selection.configId);
    if (!profile || profile.revision !== selection.revision || profile.credentialRef !== selection.credentialRef) {
      throw new CharacterStoreError("PROVIDER_BINDING_CHANGED", "方舟配置已变化，请重新确认绑定", 409);
    }
    if (!sameScope(profile.scope, selection.scope)) throw new CharacterStoreError("PUBLIC_SCOPE_CHANGED", "公共素材范围已变化，请重新选择", 409);
    if (profile.configured !== true) throw new CharacterStoreError("CREDENTIAL_NOT_CONFIGURED", "请先配置方舟凭据", 409);
    return profile;
  };
  const validateCharacter = async (character, previous, input, captured) => {
    const exclusion = input.character.arkConfigExclusion;
    if (exclusion) {
      const current = captureService(ctx, "arkProviderConfigs"), member = authority(captured);
      const owner = { accountOwner: member.accountOwner, assertCurrent() { member.assertCurrent(); current.assertCurrent(); } };
      if (typeof current.value?.readCurrent !== "function")
        throw new CharacterStoreError("PROVIDER_SERVICE_UNAVAILABLE", "视频配置服务暂不可用", 503);
      const catalog = await current.value.readCurrent(owner);
      owner.assertCurrent();
      const profile = catalog.providers.find(item => item.id === exclusion.configId);
      if (profile?.ownership !== "owned") throw new CharacterStoreError("CONFIG_OWNERSHIP_UNCONFIRMED", "所选视频配置归属未确认", 409);
      if (profile.revision !== exclusion.revision || profile.credentialRef !== exclusion.credentialRef)
        throw new CharacterStoreError("PROVIDER_BINDING_CHANGED", "方舟配置已变化，请重新确认绑定", 409);
      return { assertCurrent: owner.assertCurrent };
    }
    if (character.builtinAssets) {
      const selected = character.builtinAssets, owner = authority(captured), prior = previous?.builtinAssets;
      // Preserve an already saved selection across a later bundle update; changed IDs still require today's catalogue.
      if (prior && prior.source === selected.source && prior.catalogVersion === selected.catalogVersion
        && prior.avatar.groupId === selected.avatar.groupId && prior.avatar.assetId === selected.avatar.assetId
        && prior.voice.assetId === selected.voice.assetId) return { builtinAssets: prior, assertCurrent: owner.assertCurrent };
      const builtinAssets = await validateBuiltinSelection({ source: selected.source, catalogVersion: selected.catalogVersion,
        avatar: { groupId: selected.avatar.groupId, assetId: selected.avatar.assetId }, voice: { assetId: selected.voice.assetId } }, owner);
      return { builtinAssets, assertCurrent: owner.assertCurrent };
    }
    if (!character.providerSelection && !character.publicAssets) return { assertCurrent: () => authority(captured).assertCurrent() };
    const current = publicService(captured), selection = character.providerSelection;
    activeProvider(await current.call("readConfigSummary"), selection);
    const requested = input.character?.publicAssets;
    const saved = character.publicAssets;
    if (Object.hasOwn(input.character, "publicAssets")) {
      const avatar = requested.avatar ?? (saved?.avatar && { groupId: saved.avatar.groupId, assetId: saved.avatar.assetId });
      const voice = requested.voice ?? (saved?.voice && { assetId: saved.voice.assetId });
      const publicAssets = await current.call("validateSelection", {
        binding: { configId: selection.configId, revision: selection.revision, credentialRef: selection.credentialRef },
        scope: selection.scope, ...(avatar ? { avatar } : {}), ...(voice ? { voice } : {})
      });
      activeProvider(await current.call("readConfigSummary"), selection);
      return { publicAssets, assertCurrent: current.assertCurrent };
    }
    return { ...(saved ? { publicAssets: saved } : {}), assertCurrent: current.assertCurrent };
  };
  const store = createMemberCharacterStore(storagePath(config), { legacyRoleOwner: config.legacyRoleOwner, validateCharacter });
  const resources = createCharacterResources({ directory: join(dirname(storagePath(config)), 'character-resources'),
    pickerAvailable: () => ctx.get('directoryPicker')?.capability?.()?.kind === 'native',
    approveRoot: async (captured, operationSignal) => {
      const service = captureService(ctx, 'directoryPicker'), capability = service.value?.capability?.();
      if (capability?.kind !== 'native' || typeof capability.pick !== 'function') throw new CharacterStoreError('RESOURCE_PICKER_NOT_CONNECTED', '本机目录选择器尚未接通', 501);
      captured.assertCurrent(); service.assertCurrent();
      const selected = await capability.pick(AbortSignal.any([operationSignal, resourceLifetime.signal]));
      captured.assertCurrent(); service.assertCurrent(); return selected;
    } });
  const builtinSelection = role => ({ source: role.builtinAssets.source, catalogVersion: role.builtinAssets.catalogVersion,
    avatar: { groupId: role.builtinAssets.avatar.groupId, assetId: role.builtinAssets.avatar.assetId },
    voice: { assetId: role.builtinAssets.voice.assetId } });
  const enrichBuiltin = async (result, captured, providerBinding) => {
    if (!result.config.characters.some(role => role.builtinAssets)) return result;
    const scoped = providerBinding === undefined ? undefined : validateArkProviderBinding(providerBinding);
    const current = captureService(ctx, "arkProviderConfigs"), member = authority(captured);
    const owner = { accountOwner: member.accountOwner, assertCurrent() { member.assertCurrent(); current.assertCurrent(); } };
    const wait = async operation => { owner.assertCurrent(); const value = await operation(); owner.assertCurrent(); return value; };
    const assetReasons = new Map();
    await Promise.all(result.config.characters.filter(role => role.builtinAssets).map(async role => {
      try { await wait(() => validateBuiltinSelection(builtinSelection(role), owner)); }
      catch (error) { owner.assertCurrent(); assetReasons.set(role.id, error.code ?? "BUILTIN_RESOURCE_UNAVAILABLE"); }
    }));
    let binding, providerReason;
    try {
      const resolveMethod = scoped ? "resolveBinding" : "resolveActiveSelection";
      if (!["read", resolveMethod, "describeBinding"].every(method => typeof current.value?.[method] === "function")) {
        throw new CharacterStoreError("PROVIDER_SERVICE_UNAVAILABLE", "视频配置服务暂不可用", 503);
      }
      const catalog = await wait(() => current.value.read(owner));
      if (!Array.isArray(catalog?.providers)) throw new CharacterStoreError("PROVIDER_SERVICE_UNAVAILABLE", "视频配置目录不可用", 503);
      let selection, profile;
      if (scoped) {
        selection = { configId: scoped.configId, revision: scoped.revision, model: scoped.model, endpointId: scoped.endpointId };
      } else {
        if (!catalog.defaultConfigId) throw new CharacterStoreError("PROVIDER_REQUIRED", "请先选择默认视频配置", 409);
        profile = catalog.providers.find(item => item.id === catalog.defaultConfigId);
        if (!profile || profile.ownership !== "owned") throw new CharacterStoreError("CONFIG_OWNERSHIP_UNCONFIRMED", "默认视频配置归属未确认", 409);
        const model = profile.model ?? SEEDANCE_20_MODEL;
        if (!governedModelProfile(model) || Array.isArray(profile.models) && !profile.models.includes(model)) {
          throw new CharacterStoreError("MODEL_UNSUPPORTED", "默认视频模型不可用", 409);
        }
        selection = { configId: profile.id, revision: profile.revision, model, endpointId: profile.endpointId ?? null };
      }
      binding = validateArkProviderBinding(await wait(() => current.value[resolveMethod](selection, owner)));
      if (scoped ? Object.keys(scoped).some(key => scoped[key] !== binding[key])
        : binding.configId !== profile.id || binding.revision !== profile.revision || binding.credentialRef !== profile.credentialRef
          || binding.model !== selection.model || binding.endpointId !== selection.endpointId) {
        throw new CharacterStoreError("PROVIDER_BINDING_CHANGED", "视频配置绑定已变化", 409);
      }
      const credential = await wait(() => current.value.describeBinding(selection, owner));
      if ((!scoped && profile.credential?.configured !== true) || credential?.configured !== true) {
        throw new CharacterStoreError("CREDENTIAL_NOT_CONFIGURED", "请先配置视频凭据", 409);
      }
      const latest = await wait(() => current.value.read(owner));
      if (!Array.isArray(latest?.providers)) throw new CharacterStoreError("PROVIDER_SERVICE_UNAVAILABLE", "视频配置目录不可用", 503);
      if (!scoped && (latest.revision !== catalog.revision || latest.defaultConfigId !== catalog.defaultConfigId)) {
        throw new CharacterStoreError("PROVIDER_BINDING_CHANGED", "默认视频配置已变化", 409);
      }
      const active = latest.providers.find(item => item.id === binding.configId);
      if (!active) throw new CharacterStoreError("PROVIDER_BINDING_CHANGED", "所选视频配置已变化", 409);
      if (active.verification?.some(entry => entry.status === "failed" && entry.configId === binding.configId
        && (entry.revision === binding.revision || entry.connectionMatched === true && entry.endpointId === binding.endpointId)
        && entry.credentialRef === binding.credentialRef && entry.modelId === binding.model)) {
        throw new CharacterStoreError("PROVIDER_VERIFICATION_FAILED", "所选视频配置存在已知验证失败", 409);
      }
    } catch (error) {
      owner.assertCurrent();
      providerReason = /^[A-Z][A-Z0-9_]{0,100}$/.test(error?.code ?? "") ? error.code : "PROVIDER_SERVICE_UNAVAILABLE";
      if (providerReason !== "PROVIDER_VERIFICATION_FAILED") binding = undefined;
    }
    const characters = result.config.characters.map(role => {
      if (!role.builtinAssets) return role;
      const reasons = providerReason ? [providerReason] : [];
      const assetReason = assetReasons.get(role.id);
      if (assetReason) reasons.push(assetReason);
      const ready = reasons.length === 0;
      return { ...role, arkProviderConfigId: binding?.configId ?? null, arkProviderCredentialRef: binding?.credentialRef ?? null,
        videoReady: ready, ready: ready || role.audioReady, readiness: {
          filled: { state: assetReason ? "incomplete" : "complete", reasons: assetReason ? [assetReason] : [] },
          local: { state: ready ? "ready" : "blocked", reasons: [...new Set(reasons)] },
          verified: { state: "unverified", checkedAt: null, scope: null, evidenceId: null, reasons: ["NO_TRUSTED_SUCCESS_EVIDENCE"] }
        } };
    });
    owner.assertCurrent();
    return { ...result, config: { ...result.config, characters } };
  };
  const enrich = async (result, captured, providerBinding) => {
    if (!result.config.characters.some(role => role.providerSelection)) return enrichBuiltin(result, captured, providerBinding);
    let summary, unavailable, current;
    try { current = publicService(captured); summary = await current.call("readConfigSummary"); }
    catch (error) { captured.assertCurrent(); unavailable = error.code ?? "PUBLIC_ASSETS_UNAVAILABLE"; }
    captured.assertCurrent();
    current?.assertCurrent();
    const enriched = await enrichBuiltin({ ...result, config: { ...result.config, characters: result.config.characters.map(role => {
      if (!role.providerSelection || !role.readiness) return role;
      const reasons = [...role.readiness.filled.reasons];
      let profile;
      try { if (unavailable) throw new CharacterStoreError(unavailable, "公共素材服务暂不可用"); profile = activeProvider(summary, role.providerSelection); }
      catch (error) { reasons.push(error.code ?? "PUBLIC_ASSETS_UNAVAILABLE"); }
      if (!SCOPE_KEYS.every(key => typeof role.providerSelection.scope[key] === "string" && role.providerSelection.scope[key].length)) reasons.push("PUBLIC_SCOPE_UNVERIFIED");
      if (profile?.verificationRequired !== false || profile.credentialVersionRef !== role.providerSelection.credentialRef || profile.credentialVersionRef === "ARK_API_KEY") reasons.push("CREDENTIAL_VERSION_UNVERIFIED");
      if (profile?.catalogAvailability !== "AVAILABLE") reasons.push("PUBLIC_CATALOG_UNAVAILABLE");
      const snapshot = role.publicAssets, selection = role.providerSelection;
      if (!snapshot || !["configId", "revision", "credentialRef"].every(key => snapshot.binding[key] === selection[key]) || !sameScope(snapshot.scope, selection.scope) ||
          snapshot.verification?.assetQuery !== "VERIFIED" ||
          (role.personConfigured && snapshot.avatar?.status !== "ACTIVE") || (role.voiceConfigured && snapshot.voice?.status !== "ACTIVE")) reasons.push("PUBLIC_SELECTION_UNVERIFIED");
      return { ...role, readiness: { ...role.readiness, local: { state: reasons.length ? "blocked" : "ready", reasons: [...new Set(reasons)] } } };
    }) } }, captured, providerBinding);
    captured.assertCurrent();
    current?.assertCurrent();
    return enriched;
  };
  async function resolveBinding(preparation, roleName, revision, configId = "legacy-ark", ref = "ARK_API_KEY", captured) {
      const capturedOwner = authority(captured);
      const providerBinding = { configId, credentialRef: ref };
      if (preparation) {
        const resolved = await store.readPreparationBinding(roleName, revision, configId, ref, capturedOwner);
        capturedOwner.assertCurrent();
        const selected = { ...resolved, roleRevision: resolved.catalogRevision };
        const selectedRoleFingerprint = store.fingerprintPreparation(capturedOwner, { selected, providerBinding });
        const current = await store.readPreparationBinding(roleName, { ...selected, selectedRoleFingerprint }, configId, ref, capturedOwner);
        capturedOwner.assertCurrent();
        return current;
      }
      const selected = revision !== null && typeof revision === "object" ? copyCharacterMutation(revision) : undefined;
      const selectedFingerprint = selected ? store.fingerprint(capturedOwner, { selected, providerBinding }) : undefined;
      const owner = selected ? { accountOwner: capturedOwner.accountOwner, assertCurrent() {
        capturedOwner.assertCurrent();
        if (store.fingerprint(capturedOwner, { selected, providerBinding }) !== selectedFingerprint) throw new CharacterStoreError("REVISION_CONFLICT", "原角色绑定已变化", 409);
      } } : capturedOwner;
      const resolved = await store.resolveVideoBinding(roleName, selected ?? revision, configId, ref, owner);
      const fingerprint = selectedFingerprint ?? store.fingerprint(owner);
      const catalog = await store.read(owner);
      if (!selected && catalog.revision !== resolved.catalogRevision) throw new CharacterStoreError("REVISION_CONFLICT", "角色配置已被其他窗口更新", 409);
      const role = catalog.config.characters.find(entry => entry.name === resolved.characterName && (!selected || entry.id === selected.roleId));
      if (role?.builtinAssets) {
        const selected = await validateBuiltinSelection(builtinSelection(role), owner);
        if (selected.avatar.assetId !== resolved.personAssetId || selected.voice.assetId !== resolved.voiceAssetId) {
          throw new CharacterStoreError("REVISION_CONFLICT", "角色内置素材已变化", 409);
        }
      }
      if (role?.providerSelection) {
        const current = await enrich(catalog, owner);
        const currentRole = current.config.characters.find(entry => entry.id === role.id);
        if (currentRole?.readiness?.local?.state !== "ready") {
          throw new CharacterStoreError("PUBLIC_SELECTION_UNVERIFIED", "所选公共素材尚未通过当前绑定校验", 409);
        }
      }
      owner.assertCurrent();
      if (!role || (!selected && store.fingerprint(owner) !== fingerprint)) throw new CharacterStoreError("REVISION_CONFLICT", "角色配置已被其他窗口更新", 409);
      return resolved;
    }
  const service = Object.freeze({
    // Basic member catalogue is visible before provider/credential/asset readiness.
    readDirectory: async captured => {
      const owner = authority(captured), fingerprint = store.fingerprint(owner, { allowMissing: true });
      const result = await store.read(owner); owner.assertCurrent();
      if (store.fingerprint(owner, { allowMissing: true }) !== fingerprint)
        throw new CharacterStoreError("REVISION_CONFLICT", "角色配置已变化，请重新读取", 409);
      return result;
    },
    fingerprintPreparation: (captured, options) => store.fingerprintPreparation(authority(captured), options),
    fingerprint: (captured, options) => store.fingerprint(authority(captured), options),
    read: async (captured, providerBinding) => {
      const owner = authority(captured);
      const fingerprint = store.fingerprint(owner, { allowMissing: true });
      const result = await enrich(await store.read(owner), owner, providerBinding);
      owner.assertCurrent();
      if (store.fingerprint(owner, { allowMissing: true }) !== fingerprint) {
        throw new CharacterStoreError("REVISION_CONFLICT", "角色配置已被其他窗口更新", 409);
      }
      return result;
    },
    readOperation: async (operationId, captured) => { const owner = authority(captured); return enrich(await store.readOperation(operationId, owner), owner); },
    mutate: async (input, captured) => { const owner = authority(captured); return enrich(await store.mutate(input, owner), owner); },
    attachReferenceImage: (input, captured) => store.attachReferenceImage(input, authority(captured)),
    readReferenceImage: (id, captured) => store.readReferenceImage(id, authority(captured)),
    resolveVideoBinding: (...args) => resolveBinding(false, ...args),
    readPreparationBinding: (...args) => resolveBinding(true, ...args)
  });
  ctx.provide("characterSettings", service);
  ctx.on?.('schedule/generation-settings', async owner => {
    const captured = captureOwner();
    if (!sameCharacterOwner(owner,captured.accountOwner)) throw new CharacterStoreError("MEMBER_CHANGED","计划归属已变化",409);
    const providers = captureService(ctx,"arkProviderConfigs");
    const empty = { defaultId:null, profiles:[], roles:[] };
    if (!providers.value) return empty;
    try {
      const catalog = await providers.value.read(captured);
      const directory = await service.readDirectory(captured);
      captured.assertCurrent(); providers.assertCurrent();
      const profiles = catalog.providers.map(p => ({id:p.id, name:p.name, revision:p.revision, model:p.model, endpoint:p.endpointId ?? null}));
      return {defaultId:catalog.defaultConfigId, profiles, roles:directory.config.characters
        .filter(r=>typeof r.updatedAt === "string").map(r=>({id:r.id,updatedAt:r.updatedAt}))};
    } catch (error) {
      captured.assertCurrent(); providers.assertCurrent();
      // The plan remains editable; paid generation from an unresolved new binding cannot select a different profile.
      return empty;
    }
  });
  ctx.provide('characterResources', {
    read: (view, input, captured) => resources.read(view, input, authority(captured)),
    mutate: (action, input, captured) => resources.mutate(action, input, authority(captured))
  });
  ctx.effect(
    () => ctx.webServer.register({ kind: "exact", path: ROUTE, handler: createRouteHandler(service, { captureOwner,
      resourceMutate: (action, input, captured) => resources.mutate(action, input, authority(captured)),
      readPublic: (view, input, captured) => RESOURCE_VIEWS.includes(view) ? resources.read(view, input, authority(captured))
        : view === "builtin-assets" ? listBuiltinAssets(input, authority(captured))
        : view === "builtin-preview" ? readBuiltinPreview(input, authority(captured)) : publicService(captured).call(
        { "public-config": "readConfigSummary", "public-assets": "list", "public-preview": "resolvePreview" }[view], input)
    }) }),
    "baishang-character-settings: local role catalog route"
  );
  ctx.effect(
    () => ctx.webServer.register({ kind: "prefix", path: REFERENCE_IMAGE_ROUTE, handler: createReferenceImageHandler(service, { captureOwner }) }),
    "baishang-character-settings: local reference image route"
  );
}
