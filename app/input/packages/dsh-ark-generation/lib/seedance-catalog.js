import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalDigest, parseJsonNoDuplicates } from './executor.js';

export const SEEDANCE_FLASH_MODEL = 'doubao-seedance-2-5-flash-261115';
const trusted = new WeakSet();
const hex = /^[a-f0-9]{64}$/;
const integer = /^(0|[1-9][0-9]{0,24})$/;
const ratios = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function contractError(code, field) {
  const error = new Error(code + ': ' + field);
  error.code = code;
  error.field = field;
  error.expected = '与当前受信任务契约匹配的 '+field;
  error.hint = '沿原任务修正对应输入或重新准备；结果未知时只读查询，不重新提交。';
  error.retryable = false;
  error.status = 409;
  throw error;
}
export function exactFields(value, keys, field) {
  if (!record(value) || ![Object.prototype,null].includes(Object.getPrototypeOf(value))
      || Reflect.ownKeys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))
      || Object.values(Object.getOwnPropertyDescriptors(value)).some(d => !d.enumerable || !Object.hasOwn(d,'value')))
    contractError('INVALID_CONTRACT', field);
}
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
export function timestamp(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value))) contractError('INVALID_TIME', field);
  const [year,month,day,hour,minute,second] = value.match(/^\d{4}|\d\d/g).slice(0,6).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year,month,0)).getUTCDate()
      || hour > 23 || minute > 59 || second > 59) contractError('INVALID_TIME',field);
  return Date.parse(value);
}
export function decimalInteger(value, field) {
  if (typeof value !== 'string' || !integer.test(value)) contractError('INVALID_AMOUNT', field);
  return BigInt(value);
}
function validateCatalog(catalog, now) {
  exactFields(catalog, ['schema_version','revision','verified_at','price_valid_until','price_source','models'], 'catalog');
  if (catalog.schema_version !== 'ark-model-catalog.v1' || !Number.isSafeInteger(catalog.revision) || catalog.revision < 1)
    contractError('CATALOG_INVALID', 'catalog.revision');
  if (!Number.isSafeInteger(now) || timestamp(catalog.verified_at,'catalog.verified_at') > now + 300000
      || timestamp(catalog.price_valid_until,'catalog.price_valid_until') <= Date.parse(catalog.verified_at))
    contractError('CATALOG_INVALID','catalog.verified_at');
  if (catalog.price_source !== 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh')
    contractError('CATALOG_INVALID','catalog.price_source');
  if (!Array.isArray(catalog.models) || !catalog.models.length || catalog.models.length > 100)
    contractError('CATALOG_INVALID','catalog.models');
  const ids = new Set();
  for (const model of catalog.models) {
    exactFields(model,['id','payload_kind','payload_fixed','input_limits','duration_min','duration_max','fps','dimensions','rates_micro_cny_per_million','video_input','source'],'model');
    if (typeof model.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,99}$/.test(model.id) || ids.has(model.id)
        || !['seedance-auto','seedance-reference'].includes(model.payload_kind)
        || !Number.isSafeInteger(model.duration_min) || !Number.isSafeInteger(model.duration_max)
        || model.duration_min < 1 || model.duration_max < model.duration_min || model.duration_max > 600 || !Number.isFinite(model.fps) || model.fps <= 0
        || model.source !== 'https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh')
      contractError('CATALOG_INVALID','model');
    ids.add(model.id);
    exactFields(model.payload_fixed,['omni_reference_task_type','image_role','audio_role','watermark','output_format'],'model.payload_fixed');
    if (model.payload_fixed.omni_reference_task_type !== (model.payload_kind === 'seedance-auto' ? 'auto' : null)
        || model.payload_fixed.image_role !== 'reference_image' || model.payload_fixed.audio_role !== 'reference_audio'
        || typeof model.payload_fixed.watermark !== 'boolean' || !['mp4','mov'].includes(model.payload_fixed.output_format))
      contractError('CATALOG_CAPABILITY_UNIMPLEMENTED','model.payload_fixed');
    exactFields(model.input_limits,['character_images_max','voice_references_max','video_inputs_max'],'model.input_limits');
    if (Object.values(model.input_limits).some(n=>!Number.isSafeInteger(n)||n<0))
      contractError('CATALOG_CAPABILITY_UNIMPLEMENTED','model.input_limits');
    if (!record(model.dimensions) || !Object.keys(model.dimensions).length) contractError('CATALOG_INVALID','model.dimensions');
    exactFields(model.rates_micro_cny_per_million,Object.keys(model.dimensions),'model.rates');
    for (const [resolution, dimensions] of Object.entries(model.dimensions)) {
      if (!['480p','720p','1080p','4k'].includes(resolution)) contractError('CATALOG_INVALID','model.resolution');
      exactFields(dimensions,ratios,'model.dimensions.' + resolution);
      for (const size of Object.values(dimensions)) {
        if (!Array.isArray(size) || size.length !== 2 || size.some(v => !Number.isSafeInteger(v) || v < 1 || v > 16384))
          contractError('CATALOG_INVALID','model.dimensions.' + resolution);
      }
      exactFields(model.rates_micro_cny_per_million[resolution],['without_video','with_video'],'model.rate');
      for (const value of Object.values(model.rates_micro_cny_per_million[resolution])) {
        if (decimalInteger(value,'model.rate') <= 0n) contractError('CATALOG_INVALID','model.rate');
      }
    }
    // Existing payload consumer has no video-input path. Missing minimum-token tables must not become zero.
    exactFields(model.video_input,['supported','minimum_tokens_status'],'model.video_input');
    if (typeof model.video_input.supported !== 'boolean' || typeof model.video_input.minimum_tokens_status !== 'string')
      contractError('CATALOG_CAPABILITY_UNIMPLEMENTED','model.video_input');
  }
}
function accept(catalog, sha256, { now, floor = null }) {
  validateCatalog(catalog,now);
  if (floor !== null) {
    exactFields(floor,['revision','sha256'],'catalog.floor');
    if (!Number.isSafeInteger(floor.revision) || floor.revision < 1 || !hex.test(floor.sha256))
      contractError('CATALOG_INVALID','catalog.floor');
    if (catalog.revision < floor.revision || catalog.revision === floor.revision && sha256 !== floor.sha256)
      contractError('CATALOG_ROLLBACK','catalog.revision');
  }
  const result = freeze({ catalog: structuredClone(catalog), sha256 });
  trusted.add(result);
  return result;
}
/** expectedSha256 is supplied by the signed Host profile, never a workspace JSON/agent argument. */
export async function readBundledCatalog(path, { expectedSha256, now, floor = null }) {
  const bytes = await readFile(path);
  if (bytes.length > 1024 * 1024 || !hex.test(expectedSha256 ?? '')
      || createHash('sha256').update(bytes).digest('hex') !== expectedSha256)
    contractError('CATALOG_DIGEST_MISMATCH','catalog');
  const value = parseJsonNoDuplicates(new TextDecoder('utf-8',{fatal:true}).decode(bytes),'catalog');
  return accept(value,canonicalDigest(value),{now,floor});
}
/** Signatures cover the canonical payload digest, ASCII domain + digest, not mutable envelope formatting. */
export function verifyCatalogEnvelope(text, { publicKeys, now, floor = null }) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 1024 * 1024) contractError('CATALOG_INVALID','envelope');
  const envelope = parseJsonNoDuplicates(text,'catalog_envelope');
  exactFields(envelope,['schema_version','key_id','payload','signature'],'catalog_envelope');
  if (envelope.schema_version !== 'ark-signed-catalog.v1' || typeof envelope.key_id !== 'string'
      || !(publicKeys instanceof Map) || !publicKeys.has(envelope.key_id)
      || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature))
    contractError('CATALOG_SIGNATURE_INVALID','envelope');
  const sha256 = canonicalDigest(envelope.payload);
  let verified = false;
  try {
    const key = createPublicKey(publicKeys.get(envelope.key_id));
    verified = key.asymmetricKeyType === 'ed25519'
      && verify(null,Buffer.from('ark-model-catalog.v1\n' + sha256),key,Buffer.from(envelope.signature,'base64'));
  } catch {}
  if (!verified) contractError('CATALOG_SIGNATURE_INVALID','envelope.signature');
  return accept(envelope.payload,sha256,{now,floor});
}
export function assertTrustedCatalog(value) {
  if (!record(value?.catalog) || !Array.isArray(value.catalog.models)) contractError('CATALOG_INVALID','catalog');
  return value.catalog;
}
/** Pure selection only. T5 persists selected envelope and floor together in the existing Host store transaction. */
export function selectCatalogUpdate(text, options, current) {
  const catalog = assertTrustedCatalog(current);
  const floor = { revision: catalog.revision, sha256: current.sha256 };
  try { return { selected: verifyCatalogEnvelope(text,{...options,floor}), rejected_code: null }; }
  catch (error) { return { selected: current, rejected_code: error.code ?? 'CATALOG_INVALID' }; }
}
// API capabilities checked against the official Create API on 2026-10-15.
// Model/account availability remains a provider fact, not inferred from this table.
export function seedanceModelCapabilities(model,snapshot) {
  let profile;
  if(model===SEEDANCE_FLASH_MODEL)profile={duration_min:4,duration_max:30,auto:true,resolutions:['480p','720p'],images:10,videos:5,audios:5,total:20,formats:['mp4','mov'],taskTypes:['auto','reference','edit','extend']};
  else if(/^doubao-seedance-2-5-flash(?:-|$)/.test(model))contractError('MODEL_CAPABILITY_UNVERIFIED','settings.model');
  else if(/^doubao-seedance-2-5(?:-|$)/.test(model))profile={duration_min:4,duration_max:30,auto:true,resolutions:['480p','720p','1080p'],images:30,videos:10,audios:10,total:50,formats:['mp4','mov'],taskTypes:['auto','reference','edit','extend']};
  else if(/^doubao-seedance-2-0(?:-|$)/.test(model))profile={duration_min:4,duration_max:15,auto:true,resolutions:/^doubao-seedance-2-0-(?:fast|mini)(?:-|$)/.test(model)?['480p','720p']:['480p','720p','1080p','4k'],images:9,videos:3,audios:3,total:15,formats:['mp4'],taskTypes:[]};
  else if(/^doubao-seedance-1-0-pro(?:-|$)/.test(model))profile={duration_min:2,duration_max:12,auto:false,resolutions:['480p','720p','1080p'],images:/-fast(?:-|$)/.test(model)?1:2,videos:0,audios:0,total:2,formats:['mp4'],taskTypes:[]};
  else contractError('MODEL_CAPABILITY_UNVERIFIED','settings.model');
  const saved=Array.isArray(snapshot?.catalog?.models)?snapshot.catalog.models.find(x=>x.id===model):undefined;
  return {...saved,...profile,id:model,audioGeneration:!/^doubao-seedance-1-0/.test(model),fps:saved?.fps??24,payload_fixed:{image_role:'reference_image',audio_role:'reference_audio',...saved?.payload_fixed}};
}
// App reference generation uses reference_image content on 2.0; the optional
// omni_reference_task_type API field belongs to 2.5 and must not reach 2.0.
export function seedanceTaskTypeParameter(model,taskType) {
  const caps=seedanceModelCapabilities(model);
  if(taskType===undefined || taskType==='auto'&&!caps.taskTypes.includes('auto')
      || taskType==='reference'&&/^doubao-seedance-2-0(?:-|$)/.test(model))return undefined;
  return taskType;
}
export function validateSeedanceSpec(snapshot,spec) {
  if(!record(spec)||typeof spec.model!=='string')contractError('INVALID_CONTRACT','settings');
  const model=seedanceModelCapabilities(spec.model,snapshot);
  if(model.id===SEEDANCE_FLASH_MODEL&&(spec.draft===true||spec.draft_task_id!==undefined))contractError('API_PARAMETER_UNSUPPORTED','settings.draft');
  if(!model.resolutions.includes(spec.resolution))contractError('API_PARAMETER_UNSUPPORTED','settings.resolution');
  if(![...ratios,'adaptive'].includes(spec.ratio))contractError('API_PARAMETER_UNSUPPORTED','settings.ratio');
  if(!Number.isSafeInteger(spec.duration_seconds)||(spec.duration_seconds===-1?!model.auto:spec.duration_seconds<model.duration_min||spec.duration_seconds>model.duration_max))
    contractError('API_PARAMETER_UNSUPPORTED','settings.duration_seconds');
  if(typeof spec.generate_audio!=='boolean'||typeof spec.return_last_frame!=='boolean'||typeof spec.watermark!=='boolean'||!model.formats.includes(spec.output_format))
    contractError('API_PARAMETER_UNSUPPORTED','settings');
  if(!model.audioGeneration&&spec.generate_audio)contractError('API_PARAMETER_UNSUPPORTED','settings.generate_audio');
  if(spec.input_video_ms!==undefined&&(!Number.isFinite(spec.input_video_ms)||spec.input_video_ms<0))contractError('INVALID_CONTRACT','settings.input_video_ms');
  if(spec.omni_reference_task_type!==undefined&&!model.taskTypes.includes(spec.omni_reference_task_type))
    contractError('API_PARAMETER_UNSUPPORTED','settings.omni_reference_task_type');
  if(['edit','extend'].includes(spec.omni_reference_task_type)&&spec.ratio!=='adaptive'
      ||spec.omni_reference_task_type==='edit'&&spec.duration_seconds!==-1)
    contractError('API_PARAMETER_UNSUPPORTED','settings.task_type');
  return model;
}
const ceilDiv = (a,b) => (a+b-1n)/b;
/** Compute video-token cost from the ORIGINAL trusted catalog/spec. This is not a provider invoice. */
export function usageCostSeedance(snapshot,spec,usage) {
  const model=validateSeedanceSpec(snapshot,spec);
  if (!record(usage) || !Number.isSafeInteger(usage.completion_tokens) || usage.completion_tokens<0)
    contractError('USAGE_UNAVAILABLE','usage.completion_tokens');
  const rate=decimalInteger(model.rates_micro_cny_per_million?.[spec.resolution]?.[spec.input_video_ms>0?'with_video':'without_video'],'model.rate');
  return freeze({schema_version:'ark-usage-cost.v1',catalog_revision:snapshot.catalog.revision,catalog_sha256:snapshot.sha256,
    model:spec.model,resolution:spec.resolution,input_video_ms:spec.input_video_ms,
    completion_tokens:String(usage.completion_tokens),rate_micro_cny_per_million:rate.toString(),
    currency:'CNY',amount_scale:1000000,amount_units:ceilDiv(BigInt(usage.completion_tokens)*rate,1000000n).toString(),
    rounding:'CEILING_MICRO_CNY',basis:'USAGE_AT_FROZEN_RATE',scope:'VIDEO_TOKENS_ONLY',provider_bill:'UNKNOWN'});
}
function calculateQuote(snapshot, spec, { preparationSha256, now, ttlMs = 900000 }) {
  const model = validateSeedanceSpec(snapshot,spec), catalog = snapshot.catalog;
  if (!hex.test(preparationSha256 ?? '') || !Number.isSafeInteger(now) || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 3600000)
    contractError('INVALID_CONTRACT','quote.context');
  const priceExpiry = timestamp(catalog.price_valid_until,'catalog.price_valid_until');
  if (priceExpiry <= now || Date.parse(catalog.verified_at) > now + 300000) contractError('PRICE_NOT_VERIFIED','catalog.price_valid_until');
  const sizes = spec.ratio === 'adaptive' ? Object.values(model.dimensions[spec.resolution]) : [model.dimensions[spec.resolution][spec.ratio]];
  const durations = spec.duration_seconds === -1 ? [model.duration_min,model.duration_max] : [spec.duration_seconds];
  const numerators = sizes.flatMap(([width,height]) => durations.map(seconds => BigInt(seconds*1000 + spec.input_video_ms)*BigInt(width)*BigInt(height)*BigInt(model.fps)));
  const lo = numerators.reduce((a,b)=>a<b?a:b), hi = numerators.reduce((a,b)=>a>b?a:b);
  const denominator = 1024000n;
  const rate = decimalInteger(model.rates_micro_cny_per_million[spec.resolution].without_video,'model.rate');
  return freeze({
    schema_version:'ark-quote.v1', preparation_sha256:preparationSha256,
    catalog_revision:catalog.revision, catalog_sha256:snapshot.sha256,
    currency:'CNY', amount_scale:1000000,
    estimated_min_units:(lo*rate/(denominator*1000000n)).toString(),
    estimated_max_units:ceilDiv(hi*rate,denominator*1000000n).toString(),
    token_min:(lo/denominator).toString(), token_max:ceilDiv(hi,denominator).toString(),
    created_at:new Date(now).toISOString(), expires_at:new Date(Math.min(now+ttlMs,priceExpiry)).toISOString(),
    basis:'ESTIMATE_ONLY'
  });
}

export function quoteSeedance(snapshot,spec,context) {
  const model=validateSeedanceSpec(snapshot,spec);
  const catalog=snapshot?.catalog;
  const frozen={};
  if(spec.model===SEEDANCE_FLASH_MODEL){
    const withVideo=spec.input_video_ms>0;
    const rate=model.rates_micro_cny_per_million?.[spec.resolution]?.[withVideo?'with_video':'without_video'];
    const effective=Number.isSafeInteger(context?.now)&&Date.parse(catalog?.verified_at)<=context.now&&context.now<Date.parse(catalog?.price_valid_until);
    Object.assign(frozen,{catalog_revision:catalog?.revision??null,catalog_sha256:snapshot?.sha256??null,
      input_has_video:withVideo,rate_micro_cny_per_million:effective&&typeof rate==='string'&&/^[1-9]\d*$/.test(rate)?rate:null});
  }
  try {
    if(spec.model===SEEDANCE_FLASH_MODEL&&frozen.rate_micro_cny_per_million===null)contractError('PRICE_NOT_VERIFIED','catalog.price_valid_until');
    if(spec.input_video_ms>0)contractError('QUOTE_UNAVAILABLE','reference_video.minimum_tokens');
    return Object.freeze({...calculateQuote(snapshot,spec,context),...frozen});
  } catch(error) {
    return Object.freeze({schema_version:'ark-quote.v1',status:'UNKNOWN',currency:'CNY',amount_scale:1000000,...frozen,
      estimated_min_units:null,estimated_max_units:null,basis:'ESTIMATE_UNAVAILABLE',reason:error.code??'PRICE_UNAVAILABLE',provider_bill:'UNKNOWN'});
  }
}
