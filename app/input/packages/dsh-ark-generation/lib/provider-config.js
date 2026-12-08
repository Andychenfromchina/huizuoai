import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { assertTrustedCatalog } from './seedance-catalog.js';

export const LEGACY_CONFIG_ID = 'legacy-ark';
export const VIDEO_PROVIDER_ROUTE = '/api/baishang/video-providers';
const KIND = 'volcengine-ark';
const BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const FLASH = 'doubao-seedance-2-5-flash-261115';
export const DEFAULT_FLASH_PRESET = Object.freeze({ratio:'9:16',resolution:'720p',format:'mp4',duration:30,seconds:30,generateAudio:true,count:1});
function validFlashPreset(value) {
  const seconds = n => Number.isInteger(n) && n >= 4 && n <= 30;
  return fields(value,Object.keys(DEFAULT_FLASH_PRESET))
    && ['21:9','16:9','4:3','1:1','3:4','9:16','adaptive'].includes(value.ratio)
    && ['480p','720p'].includes(value.resolution) && ['mp4','mov'].includes(value.format)
    && seconds(value.seconds) && (value.duration === -1 || value.duration === value.seconds)
    && typeof value.generateAudio === 'boolean' && Number.isInteger(value.count) && value.count >= 1 && value.count <= 8;
}
const LEGACY_MODELS = new Set(['doubao-seedance-2-0-260128', 'doubao-seedance-2-5-260628']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REF = /^BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY$/;
const ENDPOINT = /^ep-[A-Za-z0-9-]{1,100}$/;
const MAX_BYTES = 1024 * 1024, MAX_PROFILES = 64, MAX_VERSIONS = 1024;
const PROFILE_FIELDS = ['revision', 'name', 'kind', 'baseUrl', 'model', 'endpointId', 'credentialRef'];
const BINDING_FIELDS = ['schemaVersion', 'configId', 'revision', 'kind', 'baseUrl', 'model', 'endpointId', 'credentialRef'];
const SOURCES = new Set(['os-secure']);
const validOwner = owner => fields(owner, ['platformOrigin', 'memberId']) && [owner.platformOrigin, owner.memberId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 2048);
const ownerKey = owner => canonical(owner);
const sameOwner = (a, b) => validOwner(a) && validOwner(b) && ownerKey(a) === ownerKey(b);
const OP = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export class VideoProviderError extends Error {
  constructor(code, status = 422) {
    super(code);
    this.name = 'VideoProviderError';
    this.code = code;
    this.status = status;
  }
}
const fail = (code, status) => { throw new VideoProviderError(code, status); };
function fields(value, allowed, required = allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).every(key => typeof key === 'string' && allowed.includes(key)
    && descriptors[key].enumerable && 'value' in descriptors[key])
    && required.every(key => Object.hasOwn(descriptors, key));
}
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
const revisionOf = document => createHash('sha256').update(canonical(document)).digest('hex');
const initial = () => ({ schemaVersion: 1, defaultConfigId: LEGACY_CONFIG_ID, profiles: [] });
const nameKey = name => name.normalize('NFKC').toLocaleLowerCase('zh-CN');
function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 64
    && name === name.normalize('NFKC').trim() && !/[\u0000-\u001f\u007f]/.test(name);
}
function validModel(model) { return typeof model==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(model); }
function validBaseUrl(value) { try { const u=new URL(value); return u.protocol==='https:' && /^ark\.[a-z0-9-]+\.volces\.com$/.test(u.hostname) && u.port==='' && u.pathname.replace(/\/$/,'')==='/api/v3' && !u.search && !u.hash && !u.username && !u.password; } catch { return false; } }
function catalogModels(catalog) { return new Set([...LEGACY_MODELS,FLASH,...(catalog?.catalog?.models??[]).map(model=>model.id)]); }
function metadata(input, models) {
  if (typeof input.name !== 'string') fail('INVALID_NAME');
  const name = input.name.normalize('NFKC').trim();
  if (!validName(name)) fail('INVALID_NAME');
  if (!validModel(input.model)) fail('INVALID_MODEL');
  const baseUrl=input.baseUrl??BASE_URL;
  if(!validBaseUrl(baseUrl))fail('INVALID_BASE_URL');
  const endpointId = input.endpointId ?? null;
  if (endpointId !== null && (typeof endpointId !== 'string' || !ENDPOINT.test(endpointId))) fail('INVALID_ENDPOINT');
  if (input.flashPreset !== undefined && !validFlashPreset(input.flashPreset)) fail('INVALID_FLASH_PRESET');
  const flashPreset = input.flashPreset ?? (input.model === FLASH ? DEFAULT_FLASH_PRESET : undefined);
  return { name, kind: KIND, baseUrl, model: input.model, models: [...new Set([...models,input.model])], endpointId,
    ...(flashPreset ? {flashPreset:structuredClone(flashPreset)} : {}) };
}

/** Pure validation; no storage, credential lookup, fallback or caller mutation. */
export function validateProviderBinding(binding, model, {catalog} = {}) {
  return checkedBinding(binding,model,catalogModels(catalog));
}
export function sameProviderRequestBinding(a,b) {
  const fields=['configId','kind','baseUrl','model','endpointId','credentialRef'];
  return Boolean(a&&b)&&fields.every(k=>k==='baseUrl'?a[k].replace(/\/$/,'')===b[k].replace(/\/$/,''):a[k]===b[k]);
}
function checkedBinding(binding, model, models) {
  if (!fields(binding, BINDING_FIELDS) || binding.schemaVersion !== 1
    || binding.kind !== KIND || !validBaseUrl(binding.baseUrl) || !validModel(binding.model)
    || (binding.endpointId !== null && (typeof binding.endpointId !== 'string' || !ENDPOINT.test(binding.endpointId)))) fail('INVALID_BINDING');
  if (binding.configId === LEGACY_CONFIG_ID) {
    if (binding.revision !== 'legacy' || binding.credentialRef !== 'ARK_API_KEY' || binding.endpointId !== null) fail('INVALID_BINDING');
  } else if (typeof binding.configId !== 'string' || typeof binding.revision !== 'string' || typeof binding.credentialRef !== 'string'
    || !UUID.test(binding.configId) || !UUID.test(binding.revision) || !REF.test(binding.credentialRef)) fail('INVALID_BINDING');
  if (model !== undefined && binding.model !== model) fail('MODEL_MISMATCH', 409);
  return Object.freeze(Object.fromEntries(BINDING_FIELDS.map(key => [key, binding[key]])));
}

function validateDocument(document, models) {
  const storageModels=new Set([...LEGACY_MODELS,...models]);
  const validModels=value=>Array.isArray(value)&&value.length>0&&new Set(value).size===value.length&&value.every(validModel);
  if (!fields(document, ['schemaVersion', 'defaultConfigId', 'profiles', 'defaultsByOwner', 'pendingByOperation', 'verificationByBinding'], ['schemaVersion', 'defaultConfigId', 'profiles']) || document.schemaVersion !== 1
    || !Array.isArray(document.profiles) || document.profiles.length > MAX_PROFILES) fail('STORAGE_INVALID', 500);
  const ids = new Set(), revisions = new Set(), refs = new Map(), names = new Set();
  let versionCount = 0;
  for (const item of document.profiles) {
    if (!fields(item, ['id', 'activeRevision', 'removed', 'versions', 'accountOwner'], ['id', 'activeRevision', 'removed', 'versions']) || item.accountOwner !== undefined && !validOwner(item.accountOwner) || typeof item.id !== 'string' || !UUID.test(item.id)
      || ids.has(item.id) || typeof item.removed !== 'boolean' || !Array.isArray(item.versions) || !item.versions.length) fail('STORAGE_INVALID', 500);
    ids.add(item.id);
    for (const version of item.versions) {
      if (++versionCount > MAX_VERSIONS || !fields(version, [...PROFILE_FIELDS, 'models', 'flashPreset'], PROFILE_FIELDS) || version.flashPreset !== undefined && !validFlashPreset(version.flashPreset) || !validName(version.name)
        || version.models !== undefined && (!validModels(version.models) || !version.models.includes(version.model))
        || revisions.has(version.revision)) fail('STORAGE_INVALID', 500);
      try { checkedBinding({ schemaVersion: 1, configId: item.id, ...Object.fromEntries(PROFILE_FIELDS.filter(key => key !== 'name').map(key => [key, version[key]])) },undefined,storageModels); }
      catch { fail('STORAGE_INVALID', 500); }
      revisions.add(version.revision);
      if (refs.has(version.credentialRef) && refs.get(version.credentialRef) !== item.id) fail('STORAGE_INVALID', 500);
      refs.set(version.credentialRef, item.id);
    }
    const active = item.versions.find(version => version.revision === item.activeRevision);
    if (!active || item.activeRevision !== item.versions.at(-1).revision) fail('STORAGE_INVALID', 500);
    if (!item.removed) {
      if (names.has(ownerKey(item.accountOwner ?? null) + nameKey(active.name))) fail('STORAGE_INVALID', 500);
      names.add(ownerKey(item.accountOwner ?? null) + nameKey(active.name));
    }
  }
  if (document.defaultConfigId !== LEGACY_CONFIG_ID
    && !document.profiles.some(item => item.id === document.defaultConfigId && !item.removed)) fail('STORAGE_INVALID', 500);
  for (const value of [document.defaultsByOwner,document.pendingByOperation,document.verificationByBinding]) {
    if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > MAX_VERSIONS)) fail('STORAGE_INVALID',500);
  }
  for (const [key, id] of Object.entries(document.defaultsByOwner ?? {})) {
    if (!document.profiles.some(item => item.accountOwner && ownerKey(item.accountOwner) === key && item.id === id && !item.removed)) fail('STORAGE_INVALID', 500);
  }
  for (const [key, op] of Object.entries(document.pendingByOperation ?? {})) {
    if (!fields(op, ['operationId','accountOwner','requestDigest','configId','version','baseActiveRevision','requiresWrite','status','supersededByOperationId'],
      ['operationId','accountOwner','requestDigest','configId','version','baseActiveRevision','requiresWrite','status'])
      || typeof op.operationId !== 'string' || !OP.test(op.operationId) || !validOwner(op.accountOwner) || key !== canonical([op.accountOwner,op.operationId])
      || !/^[a-f0-9]{64}$/.test(op.requestDigest) || !UUID.test(op.configId) || !['pending','active','superseded'].includes(op.status)
      || (op.status==='superseded' ? typeof op.supersededByOperationId!=='string'||!OP.test(op.supersededByOperationId)||op.supersededByOperationId===op.operationId
        : Object.hasOwn(op,'supersededByOperationId'))
      || typeof op.requiresWrite !== 'boolean' || !(op.baseActiveRevision === null || UUID.test(op.baseActiveRevision))
      || !fields(op.version, [...PROFILE_FIELDS, 'models', 'flashPreset'], [...PROFILE_FIELDS, 'models']) || op.version.flashPreset !== undefined && !validFlashPreset(op.version.flashPreset) || !validName(op.version.name)
      || (!validModels(op.version.models)||!op.version.models.includes(op.version.model))) fail('STORAGE_INVALID',500);
    try { bindingOf({id:op.configId,...op.version},undefined,storageModels); } catch { fail('STORAGE_INVALID',500); }
    if (refs.has(op.version.credentialRef) && (refs.get(op.version.credentialRef)!==op.configId || op.requiresWrite&&op.status!=='active')
      || op.status!=='active'&&revisions.has(op.version.revision)) fail('STORAGE_INVALID',500);
    refs.set(op.version.credentialRef,op.configId);
    const item = document.profiles.find(item => item.id === op.configId);
    if (item && !sameOwner(item.accountOwner,op.accountOwner)) fail('STORAGE_INVALID',500);
    if (op.status === 'active' && !item?.versions.some(v => canonical(v) === canonical(op.version))) fail('STORAGE_INVALID',500);
  }
  for (const op of Object.values(document.pendingByOperation??{})) {
    const seen=new Set([op.operationId]);let current=op;
    while (current.status==='superseded') {
      const next=document.pendingByOperation[canonical([current.accountOwner,current.supersededByOperationId])];
      if (!next||seen.has(next.operationId)||next.configId!==current.configId||next.baseActiveRevision!==current.baseActiveRevision
        ||next.version.revision===current.version.revision||next.requiresWrite&&next.version.credentialRef===current.version.credentialRef) fail('STORAGE_INVALID',500);
      seen.add(next.operationId);current=next;
    }
  }
  const verificationFields=['accountOwner','configId','revision','credentialRef','modelId','verificationKind','verifiedAt','status'];
  for (const [key, value] of Object.entries(document.verificationByBinding ?? {})) {
    if (!fields(value,[...verificationFields,'actualModel'],verificationFields)
      || !validModelObservation(value)
      || !validOwner(value.accountOwner) || !['credential-check','model-call'].includes(value.verificationKind)
      || !['passed','failed'].includes(value.status) || !Number.isSafeInteger(value.verifiedAt) || value.verifiedAt < 0
      || key !== canonical([value.accountOwner,value.configId,value.revision,value.credentialRef,value.modelId,value.verificationKind])) fail('STORAGE_INVALID',500);
    const item=document.profiles.find(p=>p.id===value.configId && sameOwner(p.accountOwner,value.accountOwner));
    if (!item?.versions.some(v=>v.revision===value.revision&&v.credentialRef===value.credentialRef&&connectionModels(v).includes(value.modelId))) fail('STORAGE_INVALID',500);
  }
  return document;
}
// A saved profile keeps its selected model and version. A direct-ID connection can
// also select the new Flash model without rewriting its historical settings.
const connectionModels = profile => [...new Set([...(profile.models ?? [profile.model]),FLASH])];
const publicProfile = item => ({ id: item.id, ...item.versions.at(-1), readOnly: false });
function validModelObservation(proof) {
  if (proof.actualModel === undefined) return true;
  return proof.verificationKind==='model-call' && (proof.actualModel===FLASH || LEGACY_MODELS.has(proof.actualModel))
    && (proof.status==='passed') === (proof.actualModel===proof.modelId);
}
function connectionEvidence(document,item,profile) {
  return Object.values(document.verificationByBinding??{}).filter(proof=>sameOwner(proof.accountOwner,item.accountOwner)
    && proof.configId===item.id && proof.credentialRef===profile.credentialRef
    && item.versions.some(version=>version.revision===proof.revision && version.baseUrl===profile.baseUrl
      && version.endpointId===profile.endpointId));
}
function endpointModel(proofs) {
  // A task receipt identifies what this connection actually served. A credential check alone does not.
  const latest=proofs.filter(proof=>proof.verificationKind==='model-call' && (proof.actualModel || proof.status==='passed'))
    .sort((a,b)=>b.verifiedAt-a.verifiedAt || Number(b.status==='failed')-Number(a.status==='failed'))[0];
  return latest?.actualModel ?? latest?.modelId;
}
function checkEndpointModel(document,item,profile) {
  if (!profile.endpointId) return;
  const known=endpointModel(connectionEvidence(document,item,profile));
  if (known && known!==profile.model) fail('MODEL_MISMATCH',409);
}
const bindingOf = (profile, model, models) => {
  // Previously frozen jobs can recover the exact model/endpoint pair recorded by older builds.
  if (profile.endpointId && model !== undefined && model !== profile.model
    && (model===FLASH || profile.models?.includes(FLASH))) fail('MODEL_MISMATCH',409);
  return checkedBinding({ schemaVersion: 1, configId: profile.id,
  revision: profile.revision, kind: profile.kind, baseUrl: profile.baseUrl,
  model: model !== undefined && connectionModels(profile).includes(model) ? model : profile.model ?? model, endpointId: profile.endpointId, credentialRef: profile.credentialRef }, model, models);
};

/** Non-secret catalog. Mutations use one exclusive lock and never touch credential values. */
export function createVideoProviderStore({ path, describeCredential, captureOwner, queryCredentialWrite, readVerification, modelCatalog } = {}) {
  if (typeof path !== 'string' || !isAbsolute(path) || typeof describeCredential !== 'function') fail('INVALID_STORE');
  const models=catalogModels(modelCatalog);
  const parent = dirname(path), lockPath = `${path}.lock`;
  function capture(supplied) {
    if (typeof captureOwner !== 'function') fail('MEMBER_AUTHORITY_UNAVAILABLE',503);
    const current=captureOwner();
    if (!validOwner(current?.accountOwner)||typeof current.assertCurrent!=='function') fail('MEMBER_AUTHORITY_UNAVAILABLE',503);
    const accountOwner=Object.freeze(structuredClone(current.accountOwner));
    const assertCurrent=()=>{
      current.assertCurrent();
      if (supplied) {
        if (typeof supplied.assertCurrent!=='function'||!sameOwner(accountOwner,supplied.accountOwner)) fail('MEMBER_CHANGED',409);
        supplied.assertCurrent();
      }
    };
    assertCurrent();return Object.freeze({accountOwner,assertCurrent});
  }
  function owned(item,auth) {
    auth.assertCurrent();
    if (!item?.accountOwner) fail('CONFIG_OWNERSHIP_UNCONFIRMED',409);
    if (!sameOwner(item.accountOwner,auth.accountOwner)) fail('CONFIG_NOT_OWNED',403);
    return item;
  }
  const opKey=(auth,id)=>canonical([auth.accountOwner,id]);
  function operation(document,id,auth) {
    if (typeof id!=='string'||!OP.test(id)) fail('INVALID_OPERATION',400);
    const op=document.pendingByOperation?.[opKey(auth,id)];
    if (!op) fail('OPERATION_NOT_FOUND',404);
    if (!sameOwner(op.accountOwner,auth.accountOwner)) fail('CONFIG_NOT_OWNED',403);
    return op;
  }
  const pendingView=op=>({operationId:op.operationId,status:op.status,configId:op.configId,revision:op.version.revision,credentialRef:op.version.credentialRef,
    requiresWrite:op.requiresWrite,baseActiveRevision:op.baseActiveRevision,
    ...(op.status==='superseded'?{supersededByOperationId:op.supersededByOperationId}:{})});
  async function parentDirectory(create = false) {
    if (create) await mkdir(parent, { recursive: true, mode: 0o700 });
    try {
      const stat = await lstat(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) fail('STORAGE_UNSAFE', 500);
      if (create) await chmod(parent, 0o700);
    } catch (error) { if (!create && error?.code === 'ENOENT') return; throw error; }
  }
  async function readDocument() {
    let handle;
    try {
      await parentDirectory();
      const before = await lstat(path);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) fail('STORAGE_UNSAFE', 500);
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.ino !== before.ino || stat.dev !== before.dev) fail('STORAGE_UNSAFE', 500);
      if (stat.size > MAX_BYTES) fail('STORAGE_LIMIT', 500);
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const result = await handle.read(bytes, length, bytes.length - length, length);
        if (result.bytesRead === 0) break;
        length += result.bytesRead;
      }
      if (length > MAX_BYTES) fail('STORAGE_LIMIT', 500);
      return validateDocument(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))),models);
    } catch (error) {
      if (error?.code === 'ENOENT') return initial();
      if (error instanceof VideoProviderError) throw error;
      fail(error?.code === 'ELOOP' ? 'STORAGE_UNSAFE' : 'STORAGE_INVALID', 500);
    } finally { await handle?.close().catch(() => {}); }
  }
  async function describe(ref, auth) {
    auth.assertCurrent();
    const value = await describeCredential(ref, auth);auth.assertCurrent();
    if (!value || typeof value.configured !== 'boolean' || typeof value.writable !== 'boolean'
      || (value.source !== undefined && !SOURCES.has(value.source))) fail('CREDENTIAL_STATUS_UNAVAILABLE',503);
    return { configured:value.configured,writable:value.writable,...(value.source === undefined ? {} : {source:value.source}) };
  }
  async function catalog(document, auth) {
    const profiles=document.profiles.filter(item=>!item.removed&&sameOwner(item.accountOwner,auth.accountOwner));
    const providers=await Promise.all(profiles.map(async item=>{
      const profile=publicProfile(item), credential=await describe(profile.credentialRef,auth);
      const verification=connectionEvidence(document,item,profile);
      const known=profile.endpointId && endpointModel(verification);
      return {...profile,...(known?{endpointModel:known}:{}),models:connectionModels(profile),ownership:'owned',credential,verification:connectionModels(profile).flatMap(modelId=>{
        const entries=verification.filter(v=>v.modelId===modelId);return entries.length?entries.map(v=>({...v,connectionMatched:true,endpointId:profile.endpointId})):[{modelId,status:'unverified'}];
      })};
    }));
    auth.assertCurrent();
    return {schemaVersion:1,revision:revisionOf(document),defaultConfigId:document.defaultsByOwner?.[ownerKey(auth.accountOwner)]??null,
      availableModels:[...models],flashDefaults:DEFAULT_FLASH_PRESET,providers,legacyOwnership:'unconfirmed'};
  }
  async function writeDocument(document, auth) {
    validateDocument(document,models);
    const bytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
    if (bytes.length > MAX_BYTES) fail('STORAGE_LIMIT', 409);
    const temporary = join(parent, `.video-providers-${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(temporary, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close(); handle = undefined;
      auth.assertCurrent();
      await rename(temporary, path);
      auth.assertCurrent();
    } finally {
      await handle?.close().catch(() => {});
      await unlink(temporary).catch(() => {});
    }
  }
  async function locked(operation) {
    let lock;
    try {
      await parentDirectory(true);
      try { lock = await open(lockPath, 'wx', 0o600); }
      catch (error) { if (error?.code === 'EEXIST') fail('LOCK_BUSY', 409); throw error; }
      return await operation();
    } catch (error) {
      if (error instanceof VideoProviderError || error?.code) throw error;
      fail('STORAGE_WRITE_FAILED', 500);
    } finally {
      if (lock) { await lock.close().catch(() => {}); await unlink(lockPath).catch(() => {}); }
    }
  }
  function parseMutation(body) {
    const common=['action','expectedRevision'];
    const allowed=body?.action==='create'?[...common,'operationId','name','kind','model','endpointId','baseUrl','flashPreset']
      :body?.action==='update'?[...common,'operationId','id','name','model','endpointId','baseUrl','rotateCredential','flashPreset']
      :body?.action==='replace-pending'?[...common,'operationId','previousOperationId','configId','pendingRevision','baseActiveRevision','name','model','endpointId','baseUrl','rotateCredential','flashPreset']
      :['set-default','remove'].includes(body?.action)?[...common,'id']:null;
    if (!allowed||!fields(body,allowed,allowed.filter(k=>!['endpointId','baseUrl','flashPreset'].includes(k)))
      ||typeof body.expectedRevision!=='string'||!/^[a-f0-9]{64}$/.test(body.expectedRevision)) fail('INVALID_MUTATION');
    if (['create','update','replace-pending'].includes(body.action)&&(typeof body.operationId!=='string'||!OP.test(body.operationId))) fail('INVALID_OPERATION');
    if (body.action==='create'&&body.kind!==KIND) fail('INVALID_KIND');
    if (['update','replace-pending'].includes(body.action)&&typeof body.rotateCredential!=='boolean') fail('INVALID_MUTATION');
    if (body.action==='replace-pending') {
      if (typeof body.previousOperationId!=='string'||!OP.test(body.previousOperationId)||body.previousOperationId===body.operationId) fail('INVALID_OPERATION');
      if (typeof body.configId!=='string'||!UUID.test(body.configId)) fail('INVALID_CONFIG_ID');
      if (typeof body.pendingRevision!=='string'||!UUID.test(body.pendingRevision)
        ||!(body.baseActiveRevision===null||typeof body.baseActiveRevision==='string'&&UUID.test(body.baseActiveRevision))) fail('INVALID_MUTATION');
    } else if (body.action!=='create'&&(typeof body.id!=='string'||!UUID.test(body.id))) fail('INVALID_CONFIG_ID');
    return structuredClone(body);
  }
  async function resolve(binding, supplied, checkEndpoint=false) {
    const auth=capture(supplied),checked=checkedBinding(binding,undefined,models);
    if (checked.configId===LEGACY_CONFIG_ID) fail('CONFIG_OWNERSHIP_UNCONFIRMED',409);
    const document=await readDocument();auth.assertCurrent();
    const item=owned(document.profiles.find(p=>p.id===checked.configId),auth);
    const version=item.versions.find(v=>v.revision===checked.revision);
    if (!version||canonical(bindingOf({id:item.id,...version},checked.model,models))!==canonical(checked)) fail('BINDING_NOT_FOUND',409);
    if (checkEndpoint) checkEndpointModel(document,item,checked);
    return checked;
  }
  const store=Object.freeze({
    capture,
    async read(supplied) { const auth=capture(supplied);return catalog(await readDocument(),auth); },
    async readCurrent(supplied) {
      const auth=capture(supplied),document=await readDocument();auth.assertCurrent();
      const result=await catalog(document,auth);
      if (revisionOf(await readDocument())!==result.revision) fail('REVISION_CONFLICT',409);
      auth.assertCurrent();return result;
    },
    async mutate(input,supplied) {
      const auth=capture(supplied),body=parseMutation(input),digest=revisionOf(body);
      return locked(async()=>{
        const document=await readDocument();auth.assertCurrent();
        if (body.operationId) {
          const old=document.pendingByOperation?.[opKey(auth,body.operationId)];
          if (old) {
            if (old.requestDigest!==digest) fail('OPERATION_CONFLICT',409);
            return {revision:revisionOf(document),pending:pendingView(old)};
          }
        }
        const previous=body.action==='replace-pending'?operation(document,body.previousOperationId,auth):undefined;
        if (previous?.status==='active') fail('OPERATION_ALREADY_ACTIVE',409);
        if (previous?.status==='superseded') fail('OPERATION_SUPERSEDED',409);
        if (revisionOf(document)!==body.expectedRevision) fail('REVISION_CONFLICT',409);
        if (previous&&(previous.configId!==body.configId||previous.version.revision!==body.pendingRevision
          ||previous.baseActiveRevision!==body.baseActiveRevision)) fail('OPERATION_CONFLICT',409);
        if (['create','update','replace-pending'].includes(body.action)) {
          const item=body.action==='create'?undefined:previous?document.profiles.find(p=>p.id===previous.configId)
            :owned(document.profiles.find(p=>p.id===body.id&&!p.removed),auth);
          if (previous) {
            if (item) owned(item,auth);
            if ((item?.activeRevision??null)!==previous.baseActiveRevision||item?.removed) fail('ACTIVE_REVISION_CONFLICT',409);
          }
          const priorVersion=previous?.version ?? item?.versions.at(-1);
          const value=metadata({...body,baseUrl:body.baseUrl??priorVersion?.baseUrl,flashPreset:body.flashPreset===undefined?priorVersion?.flashPreset:body.flashPreset},models);
          if (item && body.rotateCredential===false) checkEndpointModel(document,item,{...value,credentialRef:item.versions.at(-1).credentialRef});
          if (document.profiles.some(p=>!p.removed&&sameOwner(p.accountOwner,auth.accountOwner)&&p.id!==item?.id&&nameKey(p.versions.at(-1).name)===nameKey(value.name))) fail('DUPLICATE_NAME',409);
          if ((!item&&document.profiles.length>=MAX_PROFILES)||Object.keys(document.pendingByOperation??{}).length>=MAX_VERSIONS) fail('STORAGE_LIMIT',409);
          const requiresWrite=!item||body.rotateCredential;
          const credentialRef=requiresWrite?'BAISHANG_VIDEO_'+randomUUID().replaceAll('-','').toUpperCase()+'_API_KEY':item.versions.at(-1).credentialRef;
          const op={operationId:body.operationId,accountOwner:auth.accountOwner,requestDigest:digest,configId:item?.id??previous?.configId??randomUUID(),
            version:{revision:randomUUID(),...value,credentialRef},baseActiveRevision:item?.activeRevision??null,requiresWrite,status:'pending'};
          if (previous) {previous.status='superseded';previous.supersededByOperationId=body.operationId;}
          (document.pendingByOperation??={})[opKey(auth,body.operationId)]=op;
          await writeDocument(document,auth);
          return {revision:revisionOf(document),pending:pendingView(op)};
        }
        const item=owned(document.profiles.find(p=>p.id===body.id&&!p.removed),auth);
        if (body.action==='set-default') {
          if (!(await describe(item.versions.at(-1).credentialRef,auth)).configured) fail('CREDENTIAL_NOT_CONFIGURED',409);
          (document.defaultsByOwner??={})[ownerKey(auth.accountOwner)]=item.id;
        } else {
          if (document.defaultsByOwner?.[ownerKey(auth.accountOwner)]===item.id) fail('DEFAULT_CONFIG_IN_USE',409);
          item.removed=true;
        }
        const result=await catalog(document,auth);await writeDocument(document,auth);return result;
      });
    },
    async readOperation(operationId,supplied) {
      const auth=capture(supplied),document=await readDocument();auth.assertCurrent();
      return {revision:revisionOf(document),pending:pendingView(operation(document,operationId,auth))};
    },
    async activate(input,supplied) {
      const auth=capture(supplied);
      if (!fields(input,['operationId','expectedRevision'])||!/^[a-f0-9]{64}$/.test(input.expectedRevision)) fail('INVALID_MUTATION');
      return locked(async()=>{
        const document=await readDocument();auth.assertCurrent();
        const op=operation(document,input.operationId,auth);
        if (op.status==='active') return {revision:revisionOf(document),pending:pendingView(op)};
        if (op.status==='superseded') fail('OPERATION_SUPERSEDED',409);
        if (revisionOf(document)!==input.expectedRevision) fail('REVISION_CONFLICT',409);
        if (op.requiresWrite) {
          if (typeof queryCredentialWrite!=='function') fail('CREDENTIAL_CONFIRMATION_UNAVAILABLE',503);
          const result=await queryCredentialWrite(op.version.credentialRef,op.operationId,auth);auth.assertCurrent();
          if (result?.status!=='confirmed'||result.operationId!==op.operationId||result.ref!==op.version.credentialRef
            ||!sameOwner(result.accountOwner,auth.accountOwner)) fail('CREDENTIAL_WRITE_UNCONFIRMED',409);
        } else if (!(await describe(op.version.credentialRef,auth)).configured) fail('CREDENTIAL_NOT_CONFIGURED',409);
        let item=document.profiles.find(p=>p.id===op.configId);
        if (item) { owned(item,auth);checkEndpointModel(document,item,op.version); }
        if ((item?.activeRevision??null)!==op.baseActiveRevision||item?.removed) fail('ACTIVE_REVISION_CONFLICT',409);
        if (document.profiles.some(p=>!p.removed&&p.id!==op.configId&&sameOwner(p.accountOwner,auth.accountOwner)&&nameKey(p.versions.at(-1).name)===nameKey(op.version.name))) fail('DUPLICATE_NAME',409);
        if (document.profiles.reduce((n,p)=>n+p.versions.length,0)>=MAX_VERSIONS||!item&&document.profiles.length>=MAX_PROFILES) fail('STORAGE_LIMIT',409);
        if (item) {item.versions.push(op.version);item.activeRevision=op.version.revision;}
        else {item={id:op.configId,accountOwner:auth.accountOwner,activeRevision:op.version.revision,removed:false,versions:[op.version]};document.profiles.push(item);}
        op.status='active';
        await writeDocument(document,auth);
        return {revision:revisionOf(document),pending:pendingView(op)};
      });
    },
    async authorizeCredentialRef(ref,mode,supplied,operationId) {
      const auth=capture(supplied),document=await readDocument();auth.assertCurrent();
      if (mode==='write'||mode==='query') {
        const op=operation(document,operationId,auth);
        if (op.version.credentialRef!==ref||!op.requiresWrite) fail('CREDENTIAL_NOT_OWNED',403);
        if (mode==='write'&&op.status!=='pending') fail('CREDENTIAL_IMMUTABLE',409);
        return {accountOwner:auth.accountOwner,operationId:op.operationId,ref};
      }
      if (!['read','describe'].includes(mode)) fail('INVALID_CREDENTIAL_OPERATION');
      // The native write path probes its exact pending ref before immutable writeOnce.
      if (mode==='describe'&&operationId!==undefined) {
        const op=operation(document,operationId,auth);
        if (op.status!=='pending'||!op.requiresWrite||op.version.credentialRef!==ref) fail('CREDENTIAL_NOT_OWNED',403);
        return {accountOwner:auth.accountOwner,operationId:op.operationId,ref};
      }
      const item=document.profiles.find(p=>p.versions.some(v=>v.credentialRef===ref));
      owned(item,auth);
      return {accountOwner:auth.accountOwner,ref};
    },
    async select(configId,requestedModel,supplied) {
      const auth=capture(supplied);
      if (requestedModel!==undefined&&!models.has(requestedModel)) fail('INVALID_MODEL');
      const document=await readDocument();auth.assertCurrent();
      const id=configId??document.defaultsByOwner?.[ownerKey(auth.accountOwner)];
      if (id===LEGACY_CONFIG_ID) fail('CONFIG_OWNERSHIP_UNCONFIRMED',409);
      const item=owned(document.profiles.find(p=>p.id===id&&!p.removed),auth);
      const profile=publicProfile(item);
      if (profile.endpointId && requestedModel!==undefined && requestedModel!==profile.model) fail('MODEL_MISMATCH',409);
      const binding=bindingOf(profile,requestedModel,models);
      checkEndpointModel(document,item,binding);
      if (!(await describe(binding.credentialRef,auth)).configured) fail('CREDENTIAL_NOT_CONFIGURED',409);
      auth.assertCurrent();return binding;
    },
    resolveBinding:resolve,
    assertEndpointModel:(binding,supplied)=>resolve(binding,supplied,true),
    async resolveFlashPreset(binding,supplied) {
      const auth=capture(supplied), checked=await resolve(binding,auth);
      const document=await readDocument(); auth.assertCurrent();
      const item=owned(document.profiles.find(p=>p.id===checked.configId),auth);
      const version=item.versions.find(v=>v.revision===checked.revision);
      return checked.model===FLASH ? structuredClone(version.flashPreset??DEFAULT_FLASH_PRESET) : null;
    },
    async resolveSelection(selection,supplied) {
      const auth=capture(supplied);
      if (!fields(selection,['configId','revision','model','endpointId'],['configId','revision','model'])||!models.has(selection.model)) fail('INVALID_BINDING');
      if (selection.configId===LEGACY_CONFIG_ID) fail('CONFIG_OWNERSHIP_UNCONFIRMED',409);
      const document=await readDocument();auth.assertCurrent();
      const item=owned(document.profiles.find(p=>p.id===selection.configId),auth);
      const version=item.versions.find(v=>v.revision===selection.revision);
      if (!version) fail('BINDING_NOT_FOUND',409);
      const binding=bindingOf({id:item.id,...version},selection.model,models);
      if (binding.endpointId!==(selection.endpointId??null)) fail('BINDING_NOT_FOUND',409);
      return resolve(binding,auth);
    },
    async resolveActiveSelection(selection,supplied) {
      const auth=capture(supplied),binding=await store.resolveSelection(selection,auth);
      auth.assertCurrent();const active=await store.select(selection.configId,selection.model,auth);
      auth.assertCurrent();
      if (canonical(binding)!==canonical(active)) fail('BINDING_NOT_FOUND',409);
      // Credential description awaited above; only a fresh active version can authorize selection.
      const document=await readDocument();auth.assertCurrent();
      const item=owned(document.profiles.find(p=>p.id===binding.configId),auth);
      if (item.removed||canonical(bindingOf(publicProfile(item),selection.model,models))!==canonical(binding)) fail('BINDING_NOT_FOUND',409);
      checkEndpointModel(document,item,binding);
      return binding;
    },
    async describeBinding(binding,supplied) {
      const auth=capture(supplied);return describe((await resolve(binding,auth)).credentialRef,auth);
    },
    async recordVerification(input,supplied) {
      const auth=capture(supplied);
      if (!fields(input,['binding','verificationKind','operationId'])||!['credential-check','model-call'].includes(input.verificationKind)||!OP.test(input.operationId)) fail('INVALID_VERIFICATION');
      const binding=await resolve(input.binding,auth);
      if (typeof readVerification!=='function') fail('VERIFICATION_AUTHORITY_UNAVAILABLE',503);
      const result=await readVerification({...input,binding},auth);auth.assertCurrent();
      if (!result||!validModelObservation(result)||!sameOwner(result.accountOwner,auth.accountOwner)||result.configId!==binding.configId||result.revision!==binding.revision
        ||result.credentialRef!==binding.credentialRef||result.modelId!==binding.model||result.verificationKind!==input.verificationKind
        ||result.operationId!==input.operationId||!Number.isSafeInteger(result.verifiedAt)||result.verifiedAt<0||!['passed','failed'].includes(result.status)) fail('VERIFICATION_UNCONFIRMED',409);
      return locked(async()=>{
        const document=await readDocument();auth.assertCurrent();
        const item=owned(document.profiles.find(p=>p.id===binding.configId),auth);
        const active=publicProfile(item);
        if (item.removed || active.baseUrl!==binding.baseUrl || active.endpointId!==binding.endpointId
          || active.credentialRef!==binding.credentialRef) fail('ACTIVE_REVISION_CONFLICT',409);
        const value={accountOwner:auth.accountOwner,configId:binding.configId,revision:binding.revision,credentialRef:binding.credentialRef,
          modelId:binding.model,verificationKind:input.verificationKind,verifiedAt:result.verifiedAt,status:result.status,
          ...(result.actualModel===undefined?{}:{actualModel:result.actualModel})};
        const key=canonical([auth.accountOwner,binding.configId,binding.revision,binding.credentialRef,binding.model,input.verificationKind]);
        const proofs=document.verificationByBinding??={};
        if (proofs[key]?.verifiedAt > value.verifiedAt) return structuredClone(proofs[key]);
        proofs[key]=value;
        await writeDocument(document,auth);return structuredClone(value);
      });
    }
  });
  return store;
}
