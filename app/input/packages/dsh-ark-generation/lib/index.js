import { matchCharacterSelector } from "../../dsh-character-settings/lib/role-store.js";
import { readBuiltinPreview } from "../../dsh-character-settings/lib/builtin-assets.js";
import { createHostRuns } from '../../../guard/lib/host-runs.js';
import { createGenerationEntry } from "./generation-entry.js";
import { captureGenerationCostPolicy } from './generation-cost-policy.mjs';
import { bindMemberCostPolicySnapshot } from './seedance-policy.js';
import { captureGenerationProfile } from './generation-profile.mjs';
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ArkBridgeError, canonicalDigest, characterBindings, createArkExecutor, validateLocalReferenceImage, SEEDANCE_20_MODEL } from "./executor.js";
import { resolveExposureMode } from "./exposure.js";
import { createArkSessionAuthority, createCharacterStatusReader, createRightsAuthorityStore, registerGenerationTools, characterPersona } from "./tools.js";
import { claimArkMount, openCampaign } from "./campaign.js";
import { createVideoProviderStore, VIDEO_PROVIDER_ROUTE, validateProviderBinding } from "./provider-config.js";
import { createVideoProviderRoute } from "./provider-route.js";
import { createPublicAssetService, PublicAssetError } from "./public-assets.js";
import { createGenerationPreparer, generationSettingsCapabilities, readPreparationFile } from "./prepare.js";

export const name = "baishang-ark-generation";
export const inject = ["webServer", "credentials", "tools", "commands", "agents", "goals", "sessions"];
export const ROUTE = "/api/baishang/ark-generation/execute";
export const COMPLETE_ROUTE = "/api/baishang/ark-generation/complete";
const MAX_BODY_BYTES = 32 * 1024;
const serviceIdentity = value => value?.[Symbol.for('cordis.original')] ?? value;
const DEFAULT_HOST_STATE_ROOT = join(homedir(), ".dsh", "host-state", "baishang-ark-generation");

// Server-only reader; never return its fingerprint or catalog bytes in a tool receipt.
export function createCharacterCatalogFingerprintReader(characterPath) {
  return () => {
    let fd;
    try {
      if (realpathSync(characterPath)!==characterPath) throw new Error('noncanonical');
      fd=openSync(characterPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const before=fstatSync(fd,{bigint:true});
      if (!before.isFile() || before.nlink!==1n || before.size<1n || before.size>1048576n) throw new Error('not a bounded regular file');
      const bytes=readFileSync(fd),after=fstatSync(fd,{bigint:true}),current=lstatSync(characterPath,{bigint:true});
      if (realpathSync(characterPath)!==characterPath || !current.isFile() || current.isSymbolicLink() ||
          ['dev','ino','size','mtimeNs','ctimeNs','nlink'].some(key=>before[key]!==after[key]||before[key]!==current[key]) || BigInt(bytes.length)!==before.size) throw new Error('changed while reading');
      return createHash('sha256').update(bytes).digest('hex');
    } catch { throw new ArkBridgeError('CHARACTER_CATALOG_UNAVAILABLE','角色库身份无法安全核验',409); }
    finally { if (fd!==undefined) closeSync(fd); }
  };
}

// Private Host adapter. No model-supplied path; existing role-store owns file access.
// This binds the returned bytes to the approved SHA, not hostile filesystem containment.
export function createLocalReferenceImageResolver(roleStore) {
  return async (characterName,expectedRevision,expectedImage) => {
    try {
      const before=await roleStore.read();
      if (before.revision!==expectedRevision) throw new Error('revision');
      const role=matchCharacterSelector(before.config.characters,characterName);
      if (!role.referenceImage) throw new Error('missing reference image');
      const metadata=role.referenceImage;
      const result=await roleStore.readReferenceImage(role.id);
      const source={kind:'local_reference_image',sha256:metadata.sha256,mime_type:metadata.mimeType,size_bytes:metadata.size};
      const image=validateLocalReferenceImage({characterName,catalogRevision:expectedRevision,sha256:result.metadata.sha256,mimeType:result.metadata.mimeType,size:result.metadata.size,bytes:result.bytes},characterName,expectedRevision,source);
      if ((await roleStore.read()).revision!==expectedRevision) throw new Error('revision');
      return validateLocalReferenceImage(image,characterName,expectedRevision,expectedImage);
    } catch { throw new ArkBridgeError('LOCAL_REFERENCE_UNAVAILABLE','角色本地参考图无法安全核验',409); }
  };
}

function absoluteSetting(value, fallback, label) {
  const candidate = value === undefined ? fallback : value;
  if (typeof candidate !== "string" || !isAbsolute(candidate) || candidate.includes("\0")) throw new TypeError(`${label} must be absolute`);
  return candidate;
}

function optionalAbsoluteSetting(value, label) {
  if (value === undefined) return undefined;
  return absoluteSetting(value, undefined, label);
}

function loopback(req) {
  const address = req.socket?.remoteAddress;
  const host = req.headers.host;
  if (typeof address !== "string" || typeof host !== "string") return false;
  const peer = address === "::1" || /^127(?:\.\d{1,3}){3}$/.test(address) || /^::ffff:127(?:\.\d{1,3}){3}$/i.test(address);
  try {
    const hostname = new URL(`http://${host}`).hostname;
    return peer && (hostname === "127.0.0.1" || hostname === "localhost");
  } catch {
    return false;
  }
}

function sameOrigin(req) {
  return typeof req.headers.host === "string" && req.headers.origin === `http://${req.headers.host}` && String(req.headers["sec-fetch-site"] ?? "same-origin").toLowerCase() !== "cross-site";
}

function headers(extra = {}) {
  return { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", ...extra };
}

function send(res, status, body) {
  res.writeHead(status, headers({ "content-type": "application/json; charset=utf-8" }));
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) throw new ArkBridgeError("CONTENT_TYPE", "请求必须使用 JSON", 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ArkBridgeError("BODY_TOO_LARGE", "请求体过大", 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 2 || typeof body.jobPath !== "string" || typeof body.approvalPath !== "string") throw new Error("contract");
    return body;
  } catch {
    throw new ArkBridgeError("INVALID_REQUEST", "请求体只允许 jobPath 与 approvalPath", 400);
  }
}

export function createRouteHandler(executor, operation = "execute") {
  return async (req, res) => {
    if (!loopback(req) || !sameOrigin(req)) {
      send(res, 403, { ok: false, error: { code: "LOCAL_SAME_ORIGIN_ONLY", message: "执行桥仅限 DSH 本机同源调用" } });
      return;
    }
    if (req.method !== "POST") {
      send(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "只允许 POST" } });
      return;
    }
    try {
      const input = await readBody(req);
      const receipt = operation === "complete" ? await executor.pollAndFinalize(input) : await executor.execute(input);
      send(res, 200, { ok: true, receipt });
    } catch (error) {
      const known = error instanceof ArkBridgeError;
      send(res, known ? error.status : 500, { ok: false, error: { code: known ? error.code : "INTERNAL", message: known ? error.message : "方舟提交桥执行失败" } });
    }
  };
}

export async function apply(ctx, config = {}) {
  if (config.hostCampaign !== undefined) {
    if (config.hostBudgetRequired !== true || config.modelToolsEnabled !== true || config.legacyHttpRoutesEnabled !== false) throw new TypeError("Host campaign requires exactly the scoped budget-required tool mount and zero legacy routes");
    const campaign = openCampaign(config.hostCampaign);
    try { return await mount(ctx, config, campaign.controller, () => campaign.close()); }
    catch (error) { campaign.close(); throw error; }
  }
  return mount(ctx, config);
}

// Called only by a Host bootstrap plugin holding the opaque shared controller.
// A JSON/YAML config or a model tool cannot construct that runtime capability.
export async function applyWithHostBudget(ctx, config, hostBudgetController) {
  if (hostBudgetController === undefined) throw new TypeError("Host-owned budget controller is required");
  return mount(ctx, { ...config, hostBudgetRequired: true }, hostBudgetController);
}

// Host bootstrap supplies a synchronous matcher against its existing trusted task record.
// Until that producer is wired, the ordinary carried-authority mount refuses generation.
export async function applyWithHostTaskAdmission(ctx, config, assertTaskAdmission) {
  if (typeof assertTaskAdmission !== "function" || config?.paidGenerationAuthorization == null) throw new TypeError("Host task admission verifier and carried authorization source are required");
  return mount(ctx, config, undefined, () => {}, assertTaskAdmission);
}

export async function applyWithGenerationEntry(ctx, config, durableHost = null) {
  if (!ctx.commands || config.paidGenerationAuthorization == null || config.modelToolsEnabled !== true || config.legacyHttpRoutesEnabled !== false || config.hostBudgetRequired === true || config.hostCampaign !== undefined) throw new TypeError("Trusted generation entry requires the scoped carried-authority tools mount");
  return mount(ctx, config, undefined, () => {}, null, true, durableHost);
}

async function mount(ctx, config, hostBudgetController, closeCampaign = () => {}, assertTaskAdmission = null, withGenerationEntry = false, durableHost = null) {
  if(durableHost!==null&&['notify','assertProfile'].some(key=>typeof durableHost[key]!=='function'))throw new TypeError('Durable generation requires private Host functions, never JSON configuration');
  const generationProfile=durableHost===null?null:captureGenerationProfile(config,()=>durableHost.assertProfile(config));
  let generationContracts=null, generationContractsError;
  if(generationProfile) {
    try { generationContracts=await generationProfile.readContracts(); }
    catch(error) { generationProfile.check();generationContractsError=error; }
  }
  if (config.hostBudgetRequired === true && hostBudgetController === undefined) throw new TypeError("Host-owned budget bootstrap is not ready; legacy paid fallback is disabled");
  const exposure = resolveExposureMode(ctx, config);
  const workspaceRoot = absoluteSetting(config.workspaceRoot, undefined, "workspaceRoot");
  const recoveryScope = 'workspace-'+canonicalDigest(realpathSync(workspaceRoot));
  const hostStateRoot = absoluteSetting(config.hostStateRoot, DEFAULT_HOST_STATE_ROOT, "hostStateRoot");
  const rightsAuthorityPath = absoluteSetting(config.rightsAuthorityPath, join(hostStateRoot, "rights-authority.sqlite"), "rightsAuthorityPath");
  const sessionAuthority = createArkSessionAuthority(ctx, workspaceRoot);
  let disposed = false;
  const characterOperations = new AsyncLocalStorage();
  const pendingOperations = new Set();
  function captureGenerationOwner() {
    const bindings=ctx.get('videoSettingsBindings');
    return typeof bindings?.captureGenerationOwner==='function'?bindings.captureGenerationOwner():bindings?.captureOwner?.();
  }
  function captureCharacterScope({readOnly=false}={}) {
    const initial=captureGenerationOwner();
    if(!initial)throw new ArkBridgeError('CHARACTER_SERVICE_UNAVAILABLE','会员视频设置不可用',409);
    const ownerKey=canonicalDigest(initial.accountOwner);
    let captured,service;
    const assertCurrent=()=>{
      if(disposed)throw new ArkBridgeError('CHARACTER_SERVICE_UNAVAILABLE','生成服务已关闭',409);
      captured=captureGenerationOwner();service=ctx.get('characterSettings');
      if(!captured||typeof captured.assertCurrent!=='function')throw new ArkBridgeError('CHARACTER_SERVICE_UNAVAILABLE','会员视频设置不可用',409);
      captured.assertCurrent();
      if(canonicalDigest(captured.accountOwner)!==ownerKey)throw new ArkBridgeError('MEMBER_CHANGED','当前账户与任务账户不同',409);
      if((readOnly?['readDirectory']:['read','resolveVideoBinding','readReferenceImage','fingerprint']).some(k=>typeof service?.[k]!=='function'))
        throw new ArkBridgeError('CHARACTER_SERVICE_UNAVAILABLE','角色配置服务不可用',409);
    };
    assertCurrent();
    return {get captured(){assertCurrent();return captured;},get service(){assertCurrent();return service;},assertCurrent};
  }
  async function runCharacterOperation(operation) {
    const inherited = characterOperations.getStore(), scope = inherited ?? captureCharacterScope();
    scope.assertCurrent();
    const run = async () => {
      scope.assertCurrent();
      const result = await operation();
      scope.assertCurrent();
      return result;
    };
    const pending = Promise.resolve().then(() => inherited ? run() : characterOperations.run(scope, run));
    pendingOperations.add(pending);
    void pending.then(() => pendingOperations.delete(pending), () => pendingOperations.delete(pending));
    return pending;
  }
  // Basic member-owned reads do not acquire a generation work or workspace scope.
  async function runCharacterRead(operation, control = {}) {
    const scope=captureCharacterScope({readOnly:true}), check=scope.assertCurrent;
    scope.assertCurrent=()=>{
      control.signal?.throwIfAborted();check();
      if(control.assertCurrent) {
        const result=control.assertCurrent();
        if(result?.then)Promise.resolve(result).catch(()=>{});
        if(result===false||result?.then)throw new ArkBridgeError('CHARACTER_AUTHORITY_REQUIRED','角色读取归属核验必须同步完成',409);
      }
    };
    scope.assertCurrent();
    const pending=characterOperations.run(scope,async()=>{
      const result=await operation();scope.assertCurrent();return result;
    });
    pendingOperations.add(pending);
    try{return await pending;}finally{pendingOperations.delete(pending);}
  }
  function characterScope() {
    const scope = characterOperations.getStore()??captureCharacterScope();
    scope.assertCurrent();
    return scope;
  }
  function preparationSourceRoot() {
    const scope=characterScope();scope.assertCurrent();
    const cwd=scope.preparationBinding?.cwd;
    if(typeof cwd!=='string'||!isAbsolute(cwd))throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','原任务素材目录尚未绑定',409);
    return cwd;
  }
  // Only a trusted Host control or the exact original private work record can
  // choose selected-role mode. Workspace JSON supplies lookup hints, not authority.
  async function runPreparationOperation(input,operation,control) {
    const parent=characterScope(),providerAuthority=captureProviderOwner();
    if(control?.preparationBinding&&!input?.jobPath&&!input?.preparationPath){
      const binding=structuredClone(control.preparationBinding);
      if(typeof control.assertPreparationAuthority!=='function')throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','当前作品归属不可用',409);
      if(canonicalDigest(input.providerBinding)!==canonicalDigest(binding.providerBinding))
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','所选供应商与实际请求不同',409);
      return withPreparationScope(parent,binding,{check:control.assertPreparationAuthority,assertCurrent:control.assertPreparationAuthority},()=>{},operation,providerAuthority);
    }
    if(!input?.jobPath&&!input?.preparationPath)return operation();
    const file=readPreparationFile(workspaceRoot,input.preparationPath??input.jobPath,{json:true});
    const job=input.preparationPath?file.value.job:file.value;
    const version=/^V([1-9][0-9]{0,3})$/.exec(job?.version??'')?.[1];
    if(!version||!job?.job_id)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原任务身份无效',409);
    const works=captureWorks();
    const original=executor.durable.locatePreparation(job.job_id,Number(version));
    const bound=await works.works.getBoundExecution(original.workId,Number(version),undefined,control?.signal);
    parent.assertCurrent();works.check();
    if(!bound?.preparationBinding)return operation();
    const binding=bound.preparationBinding;
    if(bound.task?.taskId!==job.job_id||binding.version!==Number(version)||binding.workId!==original.workId||
      binding.workId!==bound.reservation?.workId||binding.durableJobId&&binding.durableJobId!==original.durableJobId)
      throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','准备与作品不一致',409);
    const verifyFiles=()=>{parent.assertCurrent();works.check();
      if(readPreparationFile(workspaceRoot,input.preparationPath??input.jobPath).sha256!==file.sha256)
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原请求内容已变化',409);};
    const authority={check(){verifyFiles();bound.authority.check();},async assertCurrent(){verifyFiles();await bound.authority.assertCurrent();verifyFiles();}};
    return withPreparationScope(parent,binding,authority,verifyFiles,operation,providerAuthority);
  }
  function withPreparationScope(parent,binding,authority,verifyFiles,operation,providerAuthority=captureProviderOwner()) {
    if (typeof parent.service.fingerprintPreparation !== 'function' || typeof parent.service.readPreparationBinding !== 'function')
      throw new ArkBridgeError('CHARACTER_CATALOG_UNAVAILABLE','角色准备身份服务不可用',409);
    const scope = Object.assign(Object.create(parent),{preparationBinding:binding});
    scope.assertCurrent = () => {
      parent.assertCurrent(); providerAuthority.assertCurrent(); authority.check(); verifyFiles();
      for (const selected of binding.roleBindings) {
        if (parent.service.fingerprintPreparation(parent.captured,{selected}) !== selected.selectedRoleFingerprint) {
          throw new ArkBridgeError('CHARACTER_DRIFT','原选中角色绑定已变化',409);
        }
      }
      parent.assertCurrent();
    };
    scope.revalidate = async () => {
      await parent.revalidate?.(); scope.assertCurrent();
      await providerStore.resolveBinding(binding.providerBinding,scope.captured); scope.assertCurrent();
      const credential=await providerStore.describeBinding(binding.providerBinding,scope.captured); scope.assertCurrent();
      if (credential?.configured!==true) throw new ArkBridgeError('CREDENTIAL_STATUS_UNAVAILABLE','原准备凭据不可用',409);
      // Re-read the original grant last. No metadata await may follow this check
      // before the caller's synchronous selected-role guard and side effect.
      await authority.assertCurrent(); scope.assertCurrent();
    };
    scope.assertCurrent();
    return characterOperations.run(scope, async () => {
      await scope.revalidate(); const result = await operation(); scope.assertCurrent(); return result;
    });
  }
  const revalidateCharacterAuthority = async () => {
    const scope = characterScope(); await scope.revalidate?.(); scope.assertCurrent();
  };
  async function readCharacter(method, ...args) {
    const scope = characterScope();
    const result = await (method === 'read' ? scope.service.read(scope.captured, ...args)
      : scope.service[method](...args, scope.captured));
    scope.assertCurrent();
    return result;
  }
  async function readCharacterDirectory() {
    const scope=characterScope(),roles=await scope.service.readDirectory(scope.captured);scope.assertCurrent();
    if(!/^[0-9a-f]{64}$/.test(roles?.revision??'')||!Array.isArray(roles?.config?.characters))
      throw new ArkBridgeError('CHARACTER_STATUS_UNAVAILABLE','角色目录脱敏视图无效',409);
    return roles;
  }
  async function selectedPreparationRole(name) {
    const binding=characterScope().preparationBinding;
    if(!binding)return undefined;
    // Preserve the original task's private name-to-ID lookup across a rename.
    // New selectors use the same owned directory matcher as the public read.
    let role;
    try{role=matchCharacterSelector(binding.roleBindings.map(selected=>({id:selected.roleId,name:selected.characterName})),name);}
    catch(error){
      if(error.code!=='NOT_FOUND')throw error;
      role=matchCharacterSelector((await readCharacterDirectory()).config.characters,name);
    }
    const selected=binding.roleBindings.find(selected=>selected.roleId===role.id);
    if(!selected)throw new ArkBridgeError('CHARACTER_DRIFT','角色不是原任务选中项',409);
    return selected;
  }
  const roleStore = {
    read: binding => readCharacter('read',binding),
    readReferenceImage: id => readCharacter('readReferenceImage', id),
    resolveVideoBinding: async (name, revision, ...args) => {
      const selected=await selectedPreparationRole(name);
      if(!selected)return readCharacter('resolveVideoBinding',name,revision,...args);
      const resolved=await readCharacter('readPreparationBinding',selected.roleId,selected,...args);
      if(resolved.roleId!==selected.roleId)throw new ArkBridgeError('CHARACTER_DRIFT','读取结果不是原任务选中角色',409);
      return resolved;
    }
  };
  function characterFingerprint(scope = characterScope()) {
    scope.assertCurrent();
    const value = scope.preparationBinding ? canonicalDigest(scope.preparationBinding.roleBindings.map(selected => scope.service.fingerprintPreparation(scope.captured,{selected}))) : scope.service.fingerprint(scope.captured);
    scope.assertCurrent();
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) throw new ArkBridgeError('CHARACTER_CATALOG_UNAVAILABLE','角色库身份无法安全核验',409);
    return value;
  }
  const captureCharacterAuthority = () => {
    const scope = characterScope(), fingerprint = characterFingerprint(scope);
    // Keep the original catalog and member through preparation awaits and cached replay.
    return () => {
      if (characterFingerprint(scope) !== fingerprint) throw new ArkBridgeError('CHARACTER_DRIFT','角色库在准备期间发生变化',409);
    };
  };
  function captureProviderOwner() {
    const initial=captureGenerationOwner();
    if(!initial)throw new ArkBridgeError('MEMBER_AUTHORITY_UNAVAILABLE','会员视频设置不可用',409);
    const accountOwner=initial.accountOwner,ownerKey=canonicalDigest(accountOwner);
    const assertCurrent=()=>{
      const current=captureGenerationOwner();
      if(disposed||!current||typeof current.assertCurrent!=='function'||!ctx.get('credentials'))
        throw new ArkBridgeError('MEMBER_AUTHORITY_UNAVAILABLE','当前会员或凭据服务不可用',409);
      current.assertCurrent();
      if(canonicalDigest(current.accountOwner)!==ownerKey)throw new ArkBridgeError('MEMBER_CHANGED','当前账户与任务账户不同',409);
    };
    assertCurrent();return {accountOwner,assertCurrent};
  }
  // Only the executor's persisted completion path can supply this private evidence.
  const modelVerifications = new AsyncLocalStorage();
  const providerStore = createVideoProviderStore({
    ...(generationContracts?{modelCatalog:generationContracts.catalog}:{}),
    path: absoluteSetting(config.videoProviderStoragePath, join(process.env.DSH_HOME || join(homedir(), ".dsh"), "baishang-ai", "video-providers.json"), "videoProviderStoragePath"),
    captureOwner: captureProviderOwner,
    describeCredential: (ref,captured) => ctx.credentials.describe(ref,captured),
    queryCredentialWrite: (ref,operationId,captured) => ctx.credentials.queryWrite(ref,operationId,captured),
    readVerification: () => {
      const evidence = modelVerifications.getStore();
      evidence?.assertCurrent();
      return evidence?.result;
    }
  });
  const publicAssets = createPublicAssetService({ providerStore });
  function publicOwner(captured) {
    if(!captured?.accountOwner)throw new PublicAssetError('MEMBER_CHANGED',409);
    const key=canonicalDigest(captured.accountOwner);
    const assertCurrent=()=>{
      const current=captureGenerationOwner();
      if(disposed||!current||canonicalDigest(current.accountOwner)!==key)throw new PublicAssetError('MEMBER_CHANGED',409);
      current.assertCurrent();
    };
    assertCurrent();return Object.freeze({...captured,assertCurrent});
  }
  async function publicOperation(method, args, captured, options) {
    const guarded = publicOwner(captured);
    try { return await publicAssets[method](...args, guarded, options); }
    finally { guarded.assertCurrent(); }
  }
  // A missing legacy job binding maps only to its original reference, never today's default.
  const providerFacts=({revision,...facts})=>facts;
  const resolveProviderBinding = async job => {
    const scope=characterScope(), binding=job.provider_binding ?? {
      schemaVersion:1,configId:"legacy-ark",revision:"legacy",kind:"volcengine-ark",
      baseUrl:"https://ark.cn-beijing.volces.com/api/v3",model:job.settings.model,endpointId:null,credentialRef:"ARK_API_KEY"
    };
    if(scope.preparationBinding && canonicalDigest(providerFacts(binding))!==canonicalDigest(providerFacts(scope.preparationBinding.providerBinding))) throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','供应商不是原准备配置',409);
    const result=await providerStore.resolveBinding(binding,scope.captured);scope.assertCurrent();return result;
  };
  const selectProvider = (id, model) => providerStore.select(id, model,characterScope().captured);
  const legacyReferenceImage = createLocalReferenceImageResolver(roleStore);
  const resolveLocalReferenceImage = async (name, revision, expected) => {
    const scope=characterScope(), frozen=scope.preparationBinding;
    if (!frozen) return legacyReferenceImage(name,revision,expected);
    const selected=await selectedPreparationRole(name);
    if (!selected) throw new ArkBridgeError('LOCAL_REFERENCE_UNAVAILABLE','参考图不是原选中角色',409);
    await roleStore.resolveVideoBinding(name,revision,frozen.providerBinding.configId,frozen.providerBinding.credentialRef);
    const image=await roleStore.readReferenceImage(selected.roleId);scope.assertCurrent();
    return validateLocalReferenceImage({characterName:name,catalogRevision:revision,sha256:image.metadata.sha256,
      mimeType:image.metadata.mimeType,size:image.metadata.size,bytes:image.bytes},name,revision,expected);
  };
  const releaseMount = claimArkMount(hostBudgetController !== undefined, workspaceRoot);
  let executor, rightsAuthority, generationEntry, preparationRuns, preparationService;
  const registrations=new WeakMap();
  async function captureCurrentCostPolicy(control) {
    const scope=characterScope(),service=ctx.get('videoSettings'),registration=ctx.reflect?._getImpl('videoSettings');
    const identity=serviceIdentity(service);
    const check=()=>{
      control.signal?.throwIfAborted();scope.assertCurrent();
      const current=control.assertCurrent();
      if(current?.then)Promise.resolve(current).catch(()=>{});
      if(current===false||current?.then)throw new ArkBridgeError('PREPARE_CURRENT_BINDING_REQUIRED','原任务绑定核验必须同步完成',409);
      if(disposed||!registration||ctx.reflect?._getImpl('videoSettings')!==registration||serviceIdentity(ctx.get('videoSettings'))!==identity||serviceIdentity(registration.value)!==identity)
        throw new ArkBridgeError('COST_POLICY_SERVICE_CHANGED','当前费用偏好服务已变化，请重新确认',409);
    };
    check();
    const preference=await captureGenerationCostPolicy({service,ownerKey:canonicalDigest(scope.captured.accountOwner),
      ownerEpoch:scope.captured.ownerEpoch,assertCurrent:check,signal:control.signal});
    preference.check();
    return Object.freeze({...preference,binding:bindMemberCostPolicySnapshot(preference.policy,{
      ownerKey:canonicalDigest(scope.captured.accountOwner),ownerEpoch:preference.policy.ownerEpoch})});
  }
  async function captureMemberCostPolicy(control) {
    const captured=await captureCurrentCostPolicy(control);
    return Object.freeze({binding:captured.binding,check:captured.check,assertCurrent:captured.assertCurrent});
  }
  // Submit the actual user request once; subsequent calls read its persisted state.
  async function runCurrentGeneration(input, control, confirm) {
    return runPreparationOperation({jobPath:input.jobPath},async()=>{
      const scope=characterScope(),source=scope.preparationBinding;
      const check=()=>{scope.assertCurrent();control.signal?.throwIfAborted();
        const value=control.assertCurrent();
        if(value?.then)Promise.resolve(value).catch(()=>{});
        if(value===false||value?.then)throw new ArkBridgeError('PREPARE_CURRENT_BINDING_REQUIRED','原任务绑定核验必须同步完成',409);
      };
      check();
      if(!source)throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','缺少原作品准备归属',409);
      const held=executor.durable.loadPreparation(source.preparationPath);
      const job=readPreparationFile(workspaceRoot,input.jobPath,{json:true}).value;
      if(!held||!['ark-human-video-job.v6','ark-human-video-job.v7'].includes(job.schema_version)||canonicalDigest(job)!==input.jobDigest||job.preparation.job_version!=='V'+source.version)
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原任务定位已变化',409);
      const locator={workId:source.workId,version:'V'+source.version,durableJobId:held.durableJobId};
      let value=executor.durable.readOriginal(locator);check();
      if(confirm){
        value=await executor.durable.submitOriginal({...locator,expectedRevision:value.status.revision},{signal:control.signal,assertCurrent:check,readTaskIntent:control.readTaskIntent});
        check();
      }
      let delivered;
      if(['DELIVERED','DELIVERY_PENDING'].includes(value.status.phase)){
        const captured=await executor.captureDelivery(held.durableJobId,{signal:control.signal,assertCurrent:check});check();
        await captured.assertCurrent();check();
        delivered={video:captured.receipt.value.video,qc:captured.receipt.value.qc};
      }
      check();
      return {schema_version:'ark-durable-generation-receipt.v1',...value.status,
        workId:source.workId,version:'V'+source.version,task_id:job.job_id,job_path:input.jobPath,...delivered};
    });
  }
  const requestCurrentPaidConfirmation=(input,control)=>runCurrentGeneration(input,control,true);
  const readCurrentGeneration=(input,control)=>runCurrentGeneration(input,control,false);
  function readGenerationOwner() {
    const scope=characterScope(),member=ctx.get('membershipSession');scope.assertCurrent();
    const generation=member?.getSessionGeneration?.();
    scope.assertCurrent();return {ownerId:canonicalDigest(scope.captured.accountOwner),...(Number.isSafeInteger(generation)&&generation>=0?{ownerGeneration:generation}:{})};
  }
  function captureWorks() {
    const check=()=>{
      if(disposed||typeof ctx.get('videoWorks')?.getBoundExecution!=='function')throw new ArkBridgeError('DELIVERY_SERVICE_CHANGED','作品服务不可用',409);
    };
    check();return {get works(){check();return ctx.get('videoWorks');},check};
  }
  async function runDurableCollection(record,control,operation) {
    const parent=captureCharacterScope(),captured=captureWorks();
    if(canonicalDigest(parent.captured.accountOwner)!==record.ownerKey)throw new ArkBridgeError('MEMBER_CHANGED','任务不属于当前账户',409);
    const check=()=>{parent.assertCurrent();captured.check();control.signal?.throwIfAborted();control.assertCurrent();};
    const version=Number(record.binding.version.slice(1));
    const readBound=async()=>{
      check();
      const value=await captured.works.getBoundExecution(record.binding.workId,version,undefined,control.signal);
      check();
      if(!value||value.task?.taskId!==record.binding.taskId||value.task?.sessionId!==record.binding.sessionId||
        value.cwd!==record.binding.sourceRoot||value.reservation?.workId!==record.binding.workId||
        value.reservation.version!==version||value.reservation.operationId!==record.binding.operationId||
        value.reservation.reservationId!==record.binding.reservationId)throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','任务与作品不匹配',409);
      if(value.preparationBinding?.durableJobId&&value.preparationBinding.durableJobId!==record.durableJobId)
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','作品属于其他生成请求',409);
      if(value.executionBinding&&record.taskId){
        const b=record.binding,job=readPreparationFile(workspaceRoot,b.jobPath,{json:true}).value;
        const provider=validateProviderBinding(job.provider_binding,job.settings?.model,{catalog:generationContracts?.catalog});
        const expected={schemaVersion:record.requestIntent?2:1,jobPath:b.jobPath,jobSha256:b.jobSha256,jobDigest:record.jobDigest,
          jobId:record.jobId,version:b.version,...(record.requestIntent?{requestId:record.requestId}:
          {approvalPath:b.approvalPath,approvalSha256:b.approvalSha256,approvalId:record.approvalId}),taskId:record.taskId,providerBinding:provider};
        // Path aliases and record metadata do not change the original task or byte content.
        const semantic=x=>{const {jobPath,approvalPath,...facts}=x;return facts;};
        if(canonicalDigest(semantic(value.executionBinding))!==canonicalDigest(semantic(expected)))
          throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','执行记录不属于原请求',409);
      }
      return value;
    };
    let bound=await readBound();
    const verifyFiles=()=>{
      check();
      if(typeof bound.authority?.check!=='function')throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','作品归属不可用',409);
      bound.authority.check();
      if(record.binding.jobPath&&readPreparationFile(workspaceRoot,record.binding.jobPath).sha256!==record.binding.jobSha256||
        record.binding.approvalPath&&readPreparationFile(workspaceRoot,record.binding.approvalPath).sha256!==record.binding.approvalSha256)
        throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原请求文件内容已变化',409);
    };
    const authority={check:verifyFiles,async assertCurrent(){verifyFiles();await bound.authority.assertCurrent?.();bound=await readBound();verifyFiles();}};
    if(bound.preparationBinding)return withPreparationScope(parent,bound.preparationBinding,authority,verifyFiles,operation);
    const scope=Object.assign(Object.create(parent),{legacyProviderBinding:bound.executionBinding?.providerBinding,assertCurrent:verifyFiles,revalidate:authority.assertCurrent});
    return characterOperations.run(scope,async()=>{await scope.revalidate();const result=await operation();scope.assertCurrent();return result;});
  }
  async function assertDurablePlanCurrent(record,control) {
    const parent=characterScope(),captured=captureWorks(),service=captured.works,original=serviceIdentity(service);
    const method=original?.assertPreparationPlanCurrent;
    const check=()=>{
      control.signal?.throwIfAborted();control.assertCurrent();parent.assertCurrent();captured.check();
      if(serviceIdentity(captured.works)!==original||original.assertPreparationPlanCurrent!==method||typeof method!=='function')
        throw new ArkBridgeError('WORK_PLAN_CHECK_UNAVAILABLE','原作品方案服务已变化',409);
    };
    check();
    const b=record.binding,version=Number(b.version.slice(1));
    const answer=await service.assertPreparationPlanCurrent(b.workId,version,undefined,control.signal);check();
    if(answer?.matched!==true||answer.current!==true||answer.workId!==b.workId||answer.version!==version)
      throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原作品方案归属不匹配',409);
    return check;
  }
  async function runLegacyOriginal(input,control,operation) {
    const owner=captureDurableOwnerScope(),captured=captureWorks();
    const check=()=>{owner.assertCurrent();captured.check();control.assertCurrent();};
    check();const bound=await captured.works.getBoundExecution(input.workId,Number(input.version.slice(1)),undefined,control.signal);check();
    const b=bound?.executionBinding,r=bound?.reservation;
    if(bound?.preparationBinding||!b||r?.workId!==input.workId||'V'+r.version!==input.version||b.version!==input.version)
      throw new ArkBridgeError('LEGACY_BINDING_MISMATCH','旧任务必须有原作品的已提交绑定',409);
    const record={ownerKey:owner.ownerKey,binding:{sessionId:bound.task?.sessionId,taskId:bound.task?.taskId,version:input.version,
      workId:input.workId,reservationId:r.reservationId,operationId:r.operationId,sourceRoot:bound.cwd,
      jobPath:b.jobPath,jobSha256:b.jobSha256,approvalPath:b.approvalPath,approvalSha256:b.approvalSha256}};
    return runDurableCollection(record,control,()=>operation({record,executionBinding:b}));
  }
  function captureDurableOwnerScope() {
    const captured=captureProviderOwner();
    const assertCurrent=()=>{
      if(disposed)throw new ArkBridgeError('DURABLE_SERVICE_CLOSED','生成服务已关闭',409);
      captured.assertCurrent();generationProfile.check();
    };
    assertCurrent();return Object.freeze({ownerKey:canonicalDigest(captured.accountOwner),recoveryScope,assertCurrent});
  }
  const durableRuntime=durableHost===null?null:{
    readContracts:()=>generationProfile.readContracts(),readOwner:readGenerationOwner,
    captureCostPolicy:captureCurrentCostPolicy,
    capturePreparation(){const scope=characterScope();scope.assertCurrent();if(!scope.preparationBinding)throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','缺少原作品准备归属',409);
      return {binding:scope.preparationBinding,assertCurrent:scope.assertCurrent};},
    captureAuthority:()=>characterScope().assertCurrent,
    captureRevalidation:()=>characterScope().revalidate,
    captureOwnerScope:captureDurableOwnerScope,
    captureScope(){
      const owner=captureDurableOwnerScope(),selected=characterScope();
      const originalProvider=selected.preparationBinding?.providerBinding??selected.legacyProviderBinding;
      if(!originalProvider)throw new ArkBridgeError('PREPARATION_BINDING_REQUIRED','持久准备缺少原供应商绑定',409);
      const provider=validateProviderBinding(originalProvider,undefined,{catalog:generationContracts?.catalog});
      const assertCurrent=()=>{owner.assertCurrent();selected.assertCurrent();};
      assertCurrent();return Object.freeze({...owner,providerKey:canonicalDigest(provider),
        // Original member-owned credential namespace, not a claimed provider billing-account ID.
        accountKey:canonicalDigest({ownerKey:owner.ownerKey,provider:provider.kind,baseUrl:provider.baseUrl,credentialRef:provider.credentialRef}),assertCurrent});
    },
    runCollection:runDurableCollection,runLegacyOriginal,assertPreparationPlanCurrent:assertDurablePlanCurrent,
    ...(durableHost.captureQueuePolicy?{captureQueuePolicy:(...args)=>durableHost.captureQueuePolicy(...args)}:{}),
    ...(durableHost.collectMedia?{collectMedia:(...args)=>durableHost.collectMedia(...args)}:{}),
    resolveMediaHosts:(job,provider)=>generationProfile.resolveMediaHosts(job,provider),verifyMediaWriterStopped:durableHost.verifyMediaWriterStopped,
    notify:(...args)=>durableHost.notify(...args),reconcile:durableHost.reconcile,
    configured:durableHost.configured,verifiedLimit:durableHost.verifiedLimit,
    async registerCompletion(durableJobId,{signal}) {
      const captured=captureWorks(),source=characterScope();
      if(typeof captured.works.registerGenerationCompletion!=='function'||typeof captured.works.verifyGenerationRegistration!=='function')throw new ArkBridgeError('DELIVERY_REGISTRATION_UNAVAILABLE','原作品登记尚未接线',409);
      source.assertCurrent();const registration=await captured.works.registerGenerationCompletion(durableJobId,{signal});
      captured.check();source.assertCurrent();
      if(!registration||typeof registration!=='object')throw new ArkBridgeError('DELIVERY_REGISTRATION_UNVERIFIED','作品服务未返回受控登记凭据',409);
      registrations.set(registration,{durableJobId,captured,source});return registration;
    },
    verifyRegistration(registration,record,scope) {
      const issued=registrations.get(registration);
      if(!issued||issued.durableJobId!==record.durableJobId)return false;
      issued.captured.check();issued.source.assertCurrent();scope.assertCurrent();
      return issued.captured.works.verifyGenerationRegistration(registration,record,scope)===true;
    }
  };
  if (withGenerationEntry) assertTaskAdmission = binding => generationEntry?.matches(binding) === true;
  let cleanupPromise;
  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    // Stop the collector synchronously before retiring its captured authority.
    const stopping = executor?.durable?.stop();
    disposed = true;
    cleanupPromise = Promise.resolve().then(async () => {
      const errors = [];
      const attempt = async close => { try { await close(); } catch (error) { errors.push(error); } };
      await attempt(() => stopping);
      await attempt(() => sessionAuthority.close());
      await attempt(() => publicAssets.close());
      await attempt(() => generationEntry?.close());
      await Promise.allSettled([...pendingOperations]);
      await attempt(() => preparationService?.close());
      await attempt(() => executor?.close());
      await attempt(() => rightsAuthority?.close());
      await attempt(closeCampaign);
      await attempt(releaseMount);
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Ark generation cleanup failed");
    });
    return cleanupPromise;
  };
  try {
    preparationRuns = withGenerationEntry ? createHostRuns(join(workspaceRoot, "media-output")) : undefined;
    rightsAuthority = durableHost===null?await createRightsAuthorityStore(rightsAuthorityPath):Object.freeze({
      register(){throw new ArkBridgeError('RIGHTS_CONFIRMATION_REMOVED','普通生成不需要单独权利确认',409);},
      matches(){return false;},close(){}
    });
    executor = await createArkExecutor({
      workspaceRoot,
      ledgerPath: config.ledgerPath === undefined ? undefined : absoluteSetting(config.ledgerPath, undefined, "ledgerPath"),
      hostBudgetController,
      hostBudgetRequired: config.hostBudgetRequired,
      governancePath: config.governancePath === undefined ? undefined : absoluteSetting(config.governancePath, undefined, "governancePath"),
      resolveProviderBinding,
      captureModelVerification: () => {
        // Capture before any task/credential/query await, never under a replacement service.
        const scope = characterScope(), authority = captureProviderOwner();
        const assertCurrent = () => { scope.assertCurrent(); authority.assertCurrent(); };
        return async ({ binding, operationId, verifiedAt }) => {
          assertCurrent();
          const result = { accountOwner: authority.accountOwner, configId: binding.configId,
            revision: binding.revision, credentialRef: binding.credentialRef, modelId: binding.model,
            verificationKind: 'model-call', operationId, verifiedAt, status: 'passed' };
          return modelVerifications.run({ result, assertCurrent }, () => providerStore.recordVerification(
            { binding, verificationKind: 'model-call', operationId }, { accountOwner: authority.accountOwner, assertCurrent }));
        };
      },
      resolveCredential: async binding => {
        const scope = characterScope(), authority = captureProviderOwner(), credentials = ctx.get('credentials');
        const provider = await providerStore.resolveBinding(binding,scope.captured);
        scope.assertCurrent();authority.assertCurrent();
        const credential = await credentials.resolve(provider.credentialRef,scope.captured);
        scope.assertCurrent();authority.assertCurrent();
        return credential?.value;
      },
      resolveVideoBinding: async(characterName, expectedRevision, binding, { includeVoiceReference = false } = {}) => {
        const scope=characterScope(),resolved=await roleStore.resolveVideoBinding(characterName, expectedRevision, binding.configId, binding.credentialRef);scope.assertCurrent();
        const directory=await readCharacterDirectory();scope.assertCurrent();
        const role=directory.config.characters.find(row=>row.id===(resolved.roleId??resolved.characterId)),snapshot=role?.publicAssets,voice=snapshot?.voice;
        if(includeVoiceReference&&role?.builtinAssets&&role.builtinAssets.voice.assetId===resolved.voiceAssetId){
          const audio=await readBuiltinPreview({kind:'audio',usage:'audio',assetId:resolved.voiceAssetId,catalogVersion:role.builtinAssets.catalogVersion},scope.captured);
          scope.assertCurrent();
          return {...resolved,...(scope.preparationBinding?{characterId:resolved.roleId}:{}),voiceReference:{assetId:audio.assetId,
            bytes:Buffer.from(audio.base64,'base64'),sha256:audio.sha256,mimeType:audio.mimeType,durationSeconds:audio.durationSeconds}};
        }
        const duration=voice?.assetId===resolved.voiceAssetId&&['configId','revision','credentialRef'].every(key=>snapshot?.binding?.[key]===binding[key])
          &&['OFFICIAL','MEDIA_METADATA'].includes(voice?.durationSource)&&Number.isFinite(voice?.durationSeconds)?voice.durationSeconds:undefined;
        return {...resolved,...(scope.preparationBinding?{characterId:resolved.roleId}:{}),...(duration===undefined?{}:{voiceDurationSeconds:duration})};
      },
      resolveLocalReferenceImage,
      readCharacterCatalogFingerprint: () => characterFingerprint(),
      assertCharacterAuthority: () => { characterScope(); },
      revalidateCharacterAuthority,
      assertRightsAuthority: (record) => rightsAuthority.matches(record),
      hardCapCny: config.hardCapCny,
      paidGenerationAuthorization: config.paidGenerationAuthorization,
      assertTaskAdmission,
      durableHost:durableRuntime,
      requestTimeoutMs: config.requestTimeoutMs,
      ffprobePath: optionalAbsoluteSetting(config.ffprobePath, "ffprobePath"),
      ffprobeSha256: config.ffprobeSha256,
      ffmpegPath: optionalAbsoluteSetting(config.ffmpegPath, "ffmpegPath"),
      ffmpegSha256: config.ffmpegSha256
    });
    for (const method of ['resumeExistingTask','inspectBatchJob','inspectGenerationPlan','execute','pollAndFinalize']) {
      const operation = executor[method].bind(executor);
      executor[method] = (...args) => runCharacterOperation(() => runPreparationOperation(args[0], () => operation(...args)));
    }
    // Same mounted executor and ledger; Host owns membership, task CAS and abort.
    // Private runtime access keeps submission on the same original request and actual task intent.
    const resumePort = Object.freeze({
      hasActiveWork:()=>pendingOperations.size>0||executor.hasActiveWork(),
      observeEffects(callback) {
        const original=value=>value?.[Symbol.for('cordis.original')]??value;
        const moduleHash=()=>createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex');
        let failed=false,mountModuleSha256=null;
        try{mountModuleSha256=moduleHash();}catch{failed=true;}
        const handle=executor.observeEffects(callback);
        return Object.freeze({read(){
          const state=handle.read();
          try{if(disposed||original(ctx.get('arkGenerationResume'))!==resumePort||moduleHash()!==mountModuleSha256)failed=true;}
          catch{failed=true;}
          return {...state,active:state.active&&!failed,failed:state.failed||failed,mountModuleSha256};
        },dispose:()=>handle.dispose()});
      },
      submitOriginal:(input,control)=>executor.durable.submitOriginal(input,control),
      captureDelivery:(durableJobId,control)=>executor.captureDelivery(durableJobId,control),
      resume: (bound, control) => runCharacterOperation(async () => {
        if (disposed) throw new ArkBridgeError("RESUME_SERVICE_CLOSED", "Ark 续接服务已关闭", 409);
        const parent=characterScope(), scope={...parent,revalidate:async()=>{await control?.assertCurrent?.();parent.assertCurrent();}};
        return characterOperations.run(scope,async()=>{
          await scope.revalidate();
          const receipt = await executor.resumeExistingTask(bound, control);
          await scope.revalidate();
          preparationService?.finishOutput(bound.jobPath, receipt);
          return receipt;
        });
      })
    });
    ctx.provide("arkGenerationResume",resumePort);
    if(executor.durable)ctx.provide('arkGenerationDurable',executor.durable);
    // Private Host metadata only. Secret resolution remains inside the executor.
    ctx.provide("arkProviderConfigs", Object.freeze({
      read: captured => providerStore.read(captured),
      resolveBinding: (selection,captured) => providerStore.resolveSelection(selection,captured),
      resolveActiveSelection: (selection,captured) => providerStore.resolveActiveSelection(selection,captured),
      describeBinding: async (selection,captured) => {const auth=providerStore.capture(captured);return providerStore.describeBinding(await providerStore.resolveSelection(selection,auth),auth);},
      authorizeCredentialRef: (ref,mode,captured,operationId) => providerStore.authorizeCredentialRef(ref,mode,captured,operationId)
    }));
    ctx.provide('arkPublicAssets', Object.freeze({
      readConfigSummary: (captured, options) => publicOperation('readConfigSummary', [], captured, options),
      list: (input, captured, options) => publicOperation('list', [input], captured, options),
      resolvePreview: (input, captured, options) => publicOperation('resolvePreview', [input], captured, options),
      validateSelection: (input, captured, options) => publicOperation('validateSelection', [input], captured, options)
    }));
    if (withGenerationEntry) generationEntry = createGenerationEntry(ctx, {
      workspaceRoot, authorizationSource: config.paidGenerationAuthorization,
      inspectPlan: (input, control) => executor.inspectGenerationPlan(input, control), runCharacterOperation, sessionAuthority,
      requestPaidConfirmation:durableHost===null?null:requestCurrentPaidConfirmation
    });
    // Register the existing model tools under their current Host task authority.
    if (exposure.modelToolsEnabled) {
      const statusReader = createCharacterStatusReader({
        roleStore,
        describeCredential: async binding => {
          const scope = characterScope(), result = await providerStore.describeBinding(binding,scope.captured);
          scope.assertCurrent();
          return result;
        }
      });
      const readBasicCharacterStatus = async name => {
        const scope=characterScope();
        if(name!==undefined&&(typeof name!=='string'||!name.trim()||name.length>128))
          throw new ArkBridgeError('INVALID_CHARACTER_NAME','角色名称无效',400);
        const roles=await readCharacterDirectory();
        const selected=name===undefined?roles.config.characters:[matchCharacterSelector(roles.config.characters,name)];
        const capturedAt=new Date().toISOString();
        const characters=selected.map(role=>{
          const assets=role.personConfigured===true&&role.arkHumanVoiceConfigured===true;
          return {schema_version:'baishang-character-status.v1',captured_at:capturedAt,catalog_revision:roles.revision,
            character_id:role.id,character_name:role.name,...(role.aliases?{aliases:[...role.aliases]}:{}),person_configured:role.personConfigured===true,
            persona:characterPersona(role),
            ark_human_voice_configured:role.arkHumanVoiceConfigured===true,assets_ready:assets,
            video_ready:null,credential_configured:null,
            readiness:{state:assets?'unknown':'blocked',code:assets?'GENERATION_READINESS_NOT_CHECKED':'ROLE_ASSETS_INCOMPLETE'}};
        });
        scope.assertCurrent();
        return name===undefined?{schema_version:'baishang-character-directory.v1',captured_at:capturedAt,
          catalog_revision:roles.revision,characters}:characters[0];
      };
      const readCharacterStatus = async (name, binding, control) => {
        if(!characterOperations.getStore()?.preparationBinding&&binding===undefined)
          return runCharacterRead(()=>readBasicCharacterStatus(name),control);

        const scope = characterScope();
        if (scope.preparationBinding) {
          const selected=await selectedPreparationRole(name), provider=scope.preparationBinding.providerBinding;
          if (!selected || binding && canonicalDigest(binding)!==canonicalDigest(provider)) throw new ArkBridgeError('CHARACTER_DRIFT','角色或配置不是原准备选中项',409);
          const resolved=await roleStore.resolveVideoBinding(selected.roleId,selected.catalogRevision,provider.configId,provider.credentialRef);
          const credential=await providerStore.describeBinding(provider,scope.captured);scope.assertCurrent();
          if (credential?.configured!==true) throw new ArkBridgeError('CREDENTIAL_STATUS_UNAVAILABLE','原准备凭据不可用',409);
          await scope.revalidate();
          return {schema_version:'baishang-character-status.v1',captured_at:new Date().toISOString(),catalog_revision:selected.catalogRevision,
            character_id:resolved.roleId,character_name:resolved.characterName,...(resolved.aliases?{aliases:[...resolved.aliases]}:{}),person_configured:Boolean(resolved.personAssetId),ark_human_voice_configured:Boolean(resolved.voiceAssetId),
            video_ready:Boolean(resolved.personAssetId&&resolved.voiceAssetId),credential_configured:true};
        }
        const status = await statusReader(name, binding);
        scope.assertCurrent();
        return status;
      };
      ctx.provide('arkCharacterStatus',Object.freeze({
        read:(name,control)=>runCharacterRead(()=>readBasicCharacterStatus(name),control)
      }));
      const readCharacterBinding=async(name,provider,{localReferenceImage=false}={})=>{
        const scope=characterScope(),selected=await selectedPreparationRole(name);
        if(!selected)throw new ArkBridgeError('CHARACTER_DRIFT','缺少原作品选中角色',409);
        const bound=await roleStore.resolveVideoBinding(selected.roleId,selected.catalogRevision,provider.configId,provider.credentialRef);scope.assertCurrent();
        const image=localReferenceImage?await resolveLocalReferenceImage(name,selected.catalogRevision):null;scope.assertCurrent();
        const credential=await providerStore.describeBinding(provider,scope.captured);scope.assertCurrent();
        await revalidateCharacterAuthority();scope.assertCurrent();
        const hash=value=>createHash('sha256').update(value).digest('hex');
        return {schema_version:'baishang-character-status.v2',captured_at:new Date().toISOString(),character_id:selected.roleId,
          character_name:bound.characterName,catalog_revision:bound.catalogRevision,...(bound.aliases?{aliases:[...bound.aliases]}:{}),
          image:image||bound.personAssetId?{kind:image?'local_reference_image':'ark_person',reference_sha256:image?.sha256??hash(bound.personAssetId)}:null,
          voice:bound.voiceAssetId?{kind:'ark_video_voice',reference_sha256:hash(bound.voiceAssetId)}:null,
          video_ready:Boolean(bound.voiceAssetId&&(image||bound.personAssetId)),credential_configured:credential?.configured===true};
      };
      preparationService = preparationRuns && executor.durable ? createGenerationPreparer({workspaceRoot,readCharacterBinding,readCharacterDirectory,readOwner:readGenerationOwner,captureMemberCostPolicy,
        async readPresentationDefaults() {
          const owner=captureGenerationOwner(),settings=ctx.get('videoSettings');
          owner.assertCurrent();
          if(typeof settings?.call!=='function')throw new ArkBridgeError('GENERATION_SETTINGS_UNAVAILABLE','生成默认设置不可用',409);
          const scope=globalThis[Symbol.for('huizuo.task-settings.scope.v1')],snapshot=scope?.current();
          if(snapshot!==undefined&&snapshot!==null){
            if(typeof scope.verify!=='function')throw new ArkBridgeError('TASK_SETTINGS_UNAVAILABLE','原任务设置快照不可验证',409);
            scope.verify(snapshot);
            if(!snapshot.generationPlan?.presentation)throw new ArkBridgeError('TASK_SETTINGS_UNAVAILABLE','原任务缺少生成呈现设置',409);
            return structuredClone(snapshot.generationPlan.presentation);
          }
          const result=await settings.call({action:'read'});owner.assertCurrent();
          if(serviceIdentity(ctx.get('videoSettings'))!==serviceIdentity(settings)||result?.ok!==true||!result.styles)
            throw new ArkBridgeError('GENERATION_SETTINGS_UNAVAILABLE','生成默认设置不可用',409);
          return result.styles.generation?.presentation??{};
        },
        readContracts:()=>generationProfile.readContracts(),savePreparation:(input,check)=>executor.durable.persistPreparation(input,check),
        loadPreparation:path=>executor.durable.loadPreparation(path),rightsAuthority,runs:preparationRuns,selectProvider,captureCharacterAuthority,revalidateCharacterAuthority}) : undefined;
      if (preparationService) ctx.provide("arkGenerationSettings", Object.freeze({
        capabilities:()=>{
          generationProfile.check();
          return generationSettingsCapabilities(generationContracts?.catalog);
        },
        readReadiness:async(control={})=>{
          const owner=captureProviderOwner();control.signal?.throwIfAborted();owner.assertCurrent();
          try{await generationProfile.readContracts();owner.assertCurrent();return {policy:{state:'ready',code:null},catalog:{state:'ready',code:null}};}
          catch{owner.assertCurrent();return {policy:{state:'unknown',code:'GENERATION_POLICY_UNAVAILABLE'},catalog:{state:'unknown',code:'GENERATION_CATALOG_UNAVAILABLE'}};}
        },
        captureRightsPreparation:(preparationPath,control)=>runCharacterOperation(()=>runPreparationOperation({preparationPath},async()=>{
          const scope=characterScope();
          if(scope.preparationBinding?.preparationPath!==preparationPath||typeof control?.assertCurrent!=='function')
            throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','权利捕获必须来自原作品准备',409);
          const capture=await preparationService.captureRightsPreparation(preparationPath,{...control,sourceRoot:preparationSourceRoot(),
            assertCurrent:()=>{scope.assertCurrent();const value=control.assertCurrent();if(value?.then)Promise.resolve(value).catch(()=>{});if(value?.then||value===false)throw new ArkBridgeError('PREPARE_CURRENT_BINDING_REQUIRED','原任务绑定核验必须同步完成',409);}});
          // The caller checks before/after file write and registration after this
          // API returns. Preserve both private contexts, retaining their live guards.
          const runCaptured=AsyncLocalStorage.snapshot();
          const check=()=>runCaptured(()=>{
            scope.assertCurrent();capture.check();
            const held=executor.durable.loadPreparation(preparationPath);
            if(!held||held.durableJobId!==capture.durableJobId||held.revision!==capture.revision||
                held.descriptorSha256!==capture.descriptorSha256||held.preparationSha256!==capture.preparationSha256)
              throw new ArkBridgeError('PREPARATION_BINDING_DRIFT','原权利捕获的持久准备记录已变化',409);
            scope.assertCurrent();
          });
          check();return Object.freeze({...capture,check});
        },control)),
        prepare: (input, control) => {
          if (disposed) throw new ArkBridgeError("PREPARE_SERVICE_CLOSED", "Ark 准备服务已关闭", 409);
          return runCharacterOperation(() => runPreparationOperation(input, () => preparationService.prepareSettings(input, { ...control, sourceRoot: preparationSourceRoot() }),control));
        },
        continuePreparation: (preparationPath, control) => {
          if (disposed) throw new ArkBridgeError("PREPARE_SERVICE_CLOSED", "Ark 准备服务已关闭", 409);
          return runCharacterOperation(() => runPreparationOperation({preparationPath}, () => preparationService.prepare({preparationPath}, { ...control, sourceRoot: preparationSourceRoot() }),control));
        }
      }));
      registerGenerationTools(ctx, executor, workspaceRoot, readCharacterStatus, rightsAuthority, { batchMode: hostBudgetController !== undefined, carriedAuthorization: config.paidGenerationAuthorization != null, preparationRuns, resolveLocalReferenceImage, selectProvider, captureMemberCostPolicy, preparationService, submitGeneration:durableHost===null?undefined:requestCurrentPaidConfirmation, requestPaidConfirmation:durableHost===null?undefined:requestCurrentPaidConfirmation, readGeneration:durableHost===null?undefined:readCurrentGeneration, runCharacterOperation, runPreparationOperation, sessionAuthority, revalidateCharacterAuthority, assertCharacterAuthority: () => { characterScope(); } });
    }
    executor.durable?.start();
  } catch (error) {
    try { await cleanup(); } catch (closeError) { throw new AggregateError([error, closeError], "Ark generation mount and cleanup failed"); }
    throw error;
  }
  try { ctx.effect(
    () => {
      const disposeProviders = ctx.webServer.register({ kind: "exact", path: VIDEO_PROVIDER_ROUTE, handler: createVideoProviderRoute(providerStore) });
      const dispose = exposure.legacyHttpRoutesEnabled
        ? ctx.webServer.register({ kind: "exact", path: ROUTE, handler: createRouteHandler(executor) })
        : null;
      const disposeComplete = exposure.legacyHttpRoutesEnabled
        ? ctx.webServer.register({ kind: "exact", path: COMPLETE_ROUTE, handler: createRouteHandler(executor, "complete") })
        : null;
      return async () => {
        const errors = [];
        const closing = cleanup().then(() => {}, error => { errors.push(error); });
        for (const close of [disposeProviders, dispose, disposeComplete]) {
          try { await close?.(); } catch (error) { errors.push(error); }
        }
        await closing;
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, "Ark generation route disposal and cleanup failed");
      };
    },
    "baishang-ark-generation: single-use Ark submission bridge"
  ); } catch (error) {
    try { await cleanup(); } catch (closeError) { throw new AggregateError([error, closeError], "Ark generation mount and cleanup failed"); }
    throw error;
  }
}
