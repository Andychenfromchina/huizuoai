import { createHash } from 'node:crypto';
import { SINGLE_SUBMISSION_RETRY } from './seedance-queue.mjs';
import { constants, openSync, closeSync, fstatSync, readFileSync, realpathSync, rmSync, writeFileSync, fsyncSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { readSignedBundleJson } from './seedance-policy.js';
import { validateProviderBinding, sameProviderRequestBinding } from './provider-config.js';
import { SEEDANCE_FLASH_MODEL, quoteSeedance, validateSeedanceSpec, seedanceModelCapabilities, seedanceTaskTypeParameter, contractError } from './seedance-catalog.js';
import { JOB_V7, compileDialogueV2, compileSpeakerPromptV6, validateCharactersV7, validateJobV6, projectQuoteCard, resolvePresentation, preparationInputV7 } from './seedance-contract-v6.js';
import { currentQuoteEstimate, canonicalDigest, decodeUtf8, parseJsonNoDuplicates, SEEDANCE_20_MODEL, SEEDANCE_25_MODEL } from './executor.js';
import { fitDurationSeconds, MEDIA_FIT_LIMITS, sniffImageType } from './media-fit.mjs';
import { cleanGenerationPrompt } from './plan-fit.mjs';
import { wechatShortTitleIssue } from './wechat-short-title.js';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const jsonBytes=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const rel=(root,path)=>relative(root,path).split(sep).join('/');
const localPath=(root,path)=>resolve(root,path.startsWith('workspace:')?path.slice(10):path);
const fail=(code,message)=>{throw Object.assign(new Error(message),{code,status:409,retryable:false});};
export function readPreparationFile(root,raw,{json=false,label='prepare_input'}={}) {
  if(typeof raw!=='string'||!raw||raw.includes('\0'))fail('PREPARE_PATH','需要有效本地文件路径');
  const sourcePath=localPath(root,raw),fd=openSync(sourcePath,constants.O_RDONLY);
  try{
    if(!fstatSync(fd).isFile())fail('PREPARE_FILE','输入必须是常规文件');
    const bytes=readFileSync(fd),text=decodeUtf8(bytes,label);
    return {path:realpathSync(sourcePath),sourcePath,bytes,sha256:hash(bytes),value:json?parseJsonNoDuplicates(text,label):text};
  }finally{closeSync(fd);}
}
function writeNew(path,bytes) {
  const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);
  try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
}
// R69 / UR-15 (C §3.2 F4, F5): the model is never asked for on-screen text, subtitles or title cards, whatever the text
// or the presentation says: subtitles are made locally and a title goes on the cover. Such clauses are removed here too
// (the preparer removes and lists them first, and passes cleaned:true so spoken lines are never touched again). Every
// other requirement in the text (people, duration, camera, plot, quality) is kept as written.
export function compilePreparationPrompt(bytes,_policy,presentation={},{cleaned=false}={}) {
  const text=decodeUtf8(bytes,'prompt');resolvePresentation(presentation);
  const clean=cleaned?null:cleanGenerationPrompt(text),base=clean?.removed.length?clean.prompt:text;
  const lines=['不生成模型字幕，字幕由后期本地制作。','不生成标题卡，标题放在封面。','画面中不出现可读文字。'];
  return Buffer.from(lines.join('\n')+'\n用户的画面与情节要求（人物、时长、运镜、情节和质量要求以此为准）：\n'+base);
}
// App distribution integrity remains independent of per-task submission admission.
export async function readBundledGenerationContracts(bundle,{now=Date.now()}={}) {
  const read=async binding=>{
    if(!binding)return {value:null,sha256:null,path:null};
    return {value:await readSignedBundleJson({bundleRoot:bundle.bundleRoot,relativePath:binding.path,expectedSha256:binding.sha256}),sha256:binding.sha256,path:resolve(bundle.bundleRoot,binding.path)};
  };
  const [policy,index,raw]=await Promise.all([read(bundle?.policy),read(bundle?.docs),read(bundle?.catalog)]);
  // Signature/profile integrity is checked above. Price/catalog metadata shape or age
  // does not become an admission condition; API parameter capabilities are separate.
  const value=raw.value&&Array.isArray(raw.value.models)?raw.value:{models:[]};
  return {policy,index,catalog:{catalog:value,sha256:canonicalDigest(value)}};
}
export function generationSettingsCapabilities(catalog) {
  const ids=Array.isArray(catalog?.catalog?.models)&&catalog.catalog.models.length?catalog.catalog.models.map(m=>m.id):[SEEDANCE_20_MODEL,SEEDANCE_25_MODEL,SEEDANCE_FLASH_MODEL];
  return {schemaVersion:1,scope:'OFFICIAL_API_PARAMETER_CAPABILITIES',models:ids.map(model=>{
    try{const p=seedanceModelCapabilities(model,catalog);return {model,maxCount:model===SEEDANCE_FLASH_MODEL?8:1,resolutions:p.resolutions,ratios:['16:9','4:3','1:1','3:4','9:16','21:9','adaptive'],duration:{fixedMin:p.duration_min,fixedMax:p.duration_max,integerSeconds:true,auto:p.auto},formats:p.formats,referenceLimits:{images:p.images,videos:p.videos,audios:p.audios,total:p.total},taskTypes:p.taskTypes};}
    catch{return {model,capabilityStatus:'UNVERIFIED'};}
  }),generateAudio:[true,false],count:1,maxCount:8,formats:['mp4','mov'],presentation:resolvePresentation(),references:true,shots:false};
}
export function compileGenerationSettings(input,{catalog}={}) {
  const g=input?.generation;
  if(!g||!Array.isArray(g.roles??[])||!Array.isArray(g.references??[])||!Array.isArray(g.shots??[]))fail('GENERATION_SETTINGS_INVALID','生成计划格式不正确');
  const providerBinding=validateProviderBinding(input.providerBinding,g.provider?.model,{catalog});
  if(g.provider&&['configId','model'].some(k=>g.provider[k]!==providerBinding[k])||g.provider&&(g.provider.endpointId??null)!==providerBinding.endpointId)
    fail('GENERATION_PROVIDER_DRIFT','选择的配置与当前私有配置不一致');
  const count=g.count??1;
  if(!Number.isInteger(count)||count<1||count>(providerBinding.model===SEEDANCE_FLASH_MODEL?8:1))fail('GENERATION_COUNT_UNSUPPORTED','生成数量超出所选型号支持的范围');
  if(g.shots?.length)fail('GENERATION_SHOTS_UNIMPLEMENTED','当前消费者尚未实现逐镜头声线或素材编排');
  const caps=seedanceModelCapabilities(providerBinding.model,catalog);
  const taskType=seedanceTaskTypeParameter(providerBinding.model,g.taskType);
  const requestedDuration=g.duration?.mode==='fixed'?g.duration.seconds:g.duration?.mode==='auto'||g.duration===undefined?(caps.auto?-1:caps.duration_min):null;
  // R69 UR-15 (chat E §2.4): whole seconds inside the model's range; never refused, always listed (fitDurationSeconds).
  const durationFit=providerBinding.model!==SEEDANCE_FLASH_MODEL&&typeof requestedDuration==='number'?fitDurationSeconds(requestedDuration,caps):{seconds:requestedDuration,adaptation:null};
  const duration=durationFit.seconds;
  const settings={model:providerBinding.model,resolution:g.resolution??'720p',ratio:g.ratio??'adaptive',duration_seconds:duration,
    generate_audio:g.generateAudio??caps.audioGeneration,return_last_frame:g.returnLastFrame??false,output_format:g.format??'mp4',watermark:g.watermark??false,
    input_video_ms:0,...(taskType===undefined?{}:{omni_reference_task_type:taskType})};
  validateSeedanceSpec(catalog,settings);
  const roles=g.roles??[],bound=input.roleBindings??[];
  const characters=roles.map(role=>{
    const b=bound.find(x=>x.roleId===role.roleId);
    if(!b||typeof b.characterName!=='string'||!b.characterName)fail('GENERATION_ROLE_DRIFT','所选角色无法映射到当前账户角色');
    return {character_id:b.roleId,character_name:b.characterName,catalog_revision:b.catalogRevision};
  });
  const references=(g.references??[]).map(ref=>{
    const b=(input.referenceBindings??[]).find(x=>x.sourceId===ref.sourceId&&x.kind===ref.kind);
    if(!b)fail('GENERATION_REFERENCE_UNRESOLVED','所选参考素材尚未解析为实际本地文件或供应商素材');
    return {...b,...(ref.role===undefined?{}:{role:ref.role})};
  });
  const fit=durationFit.adaptation?{requested:durationFit.adaptation.requested,fitted:durationFit.adaptation.fitted,reasons:[...durationFit.adaptation.reasons]}:null;
  return {generationDigest:canonicalDigest(g),providerBinding,characters,adaptations:fit?[durationAdaptation(fit)]:[],args:{
    taskId:input.taskId,version:input.version,...(count>1?{count}:{}),topic:input.topic??'',...(input.cover===undefined?{}:{cover:structuredClone(input.cover)}),...(input.platformCopy===undefined?{}:{platformCopy:structuredClone(input.platformCopy)}),basePromptPath:input.basePromptPath,
    ...(input.dialoguePath===undefined?{}:{dialoguePath:input.dialoguePath}),providerConfigId:providerBinding.configId,
    characterNames:characters.map(c=>c.character_name),settings,references,presentation:resolvePresentation(g.presentation),
    ...(fit?{durationFit:fit}:{})}};
}
// R69 (E §2.4, C §3.1): one adaptation shape for the receipt and the run report: { subject, kind, reasons, from, to }.
// The duration record also carries requested/fitted (E's record, frozen as job.media_fit.duration).
function durationAdaptation(fit){return {subject:'duration',kind:'duration',reasons:[...fit.reasons],from:fit.requested,to:fit.fitted,requested:fit.requested,fitted:fit.fitted};}
const imageText=facts=>facts&&Number.isSafeInteger(facts.width)&&Number.isSafeInteger(facts.height)
  ?facts.width+'×'+facts.height+' '+String(facts.mimeType??'').replace(/^image\//,'').toUpperCase():(facts?.name??'');
/** The receipt's adaptations, from the frozen job alone (a resumed preparation lists the same records). */
export function preparationAdaptations(job){
  const fit=job?.media_fit??{},planned=Array.isArray(job?.plan_fit?.adaptations)?job.plan_fit.adaptations.map(a=>structuredClone(a)):[];
  return [...(fit.duration?[durationAdaptation(fit.duration)]:[]),...planned,
    ...(fit.items??[]).map(item=>item.omitted
      ?{subject:item.subject,kind:item.kind,reasons:[...item.reasons],from:item.source?.name??imageText(item.source),to:null,omitted:true}
      :{subject:item.subject,kind:item.kind,reasons:[...item.reasons],from:imageText(item.source),to:imageText(item.fitted)}),
    ...(fit.request?[{subject:'request',kind:'request',reasons:[...fit.request.reasons],from:fit.request.estimated_bytes,to:fit.request.budget_bytes}]:[])];
}
function characterFromStatus(status,usesVoice) {
  if(!status||status.credential_configured!==true)fail('CHARACTER_NOT_READY','角色所属配置的凭据不可用');
  const c={character_id:status.character_id,character_name:status.character_name,catalog_revision:status.catalog_revision,
    image:structuredClone(status.image??null),voice:usesVoice?structuredClone(status.voice??null):null,uses_voice:usesVoice,
    ...(status.aliases?{aliases:structuredClone(status.aliases)}:{})};
  validateCharactersV7([c]);return c;
}
function freezeReference(ref,sourceRoot,freezeDir,index) {
  if(!ref||!['image','video','audio'].includes(ref.kind)||(ref.path===undefined)===(ref.url===undefined))fail('INVALID_REFERENCE','参考素材须指定一个文件或 URL');
  const result={...ref};
  if(ref.path!==undefined){
    if(ref.kind==='video')fail('REFERENCE_UPLOAD_UNIMPLEMENTED','视频 API 接受公网 URL 或素材 ID；本地视频上传尚未接入，不能发送未受支持的 Base64');
    const path=localPath(sourceRoot,ref.path),fd=openSync(path,constants.O_RDONLY);let bytes;
    try{const st=fstatSync(fd);if(!st.isFile())fail('INVALID_REFERENCE','参考素材须为常规文件');
      // R69 / UR-15 (E §2.3): an image is fitted at plan time (freezeFittedReference). This path runs only without the Host's
      // media fitter: an image over the provider size is then a wiring fault, never a refusal of the member's image.
      if(ref.kind==='image'&&st.size>30*1024*1024)fail('MEDIA_FITTER_UNAVAILABLE','图片需要先按平台大小适配，但媒体适配服务未接入');
      if(ref.kind!=='image'&&st.size>15*1024*1024)fail('API_REFERENCE_TOO_LARGE','此本地文件需要上传素材服务；当前内联消费者尚未实现');
      bytes=readFileSync(fd);}finally{closeSync(fd);}
    const ext=extname(path).toLowerCase(),types={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.bmp':'image/bmp','.tiff':'image/tiff','.heic':'image/heic','.heif':'image/heif','.mp4':'video/mp4','.mov':'video/quicktime','.wav':'audio/wav','.mp3':'audio/mp3'};
    const mimeType=types[ext];if(!mimeType?.startsWith(ref.kind+'/'))fail('API_REFERENCE_FORMAT','素材格式不符合类型');
    const target=resolve(freezeDir,'reference-'+(index+1)+ext);writeNew(target,bytes);
    Object.assign(result,{path:target,sha256:hash(bytes),mimeType});
  }else{
    if(typeof ref.url!=='string')fail('INVALID_REFERENCE','素材 URL 无效');
    if(!ref.url.startsWith('asset://')){let u;try{u=new URL(ref.url);}catch{fail('INVALID_REFERENCE','素材 URL 无效');}
      if(u.protocol!=='https:'||u.username||u.password)fail('INVALID_REFERENCE','素材 URL 须为不含凭据的 HTTPS 地址');}
  }return result;
}
const REFERENCE_TYPES={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.bmp':'image/bmp','.tiff':'image/tiff','.heic':'image/heic','.heif':'image/heif','.avif':'image/avif','.mp4':'video/mp4','.mov':'video/quicktime','.wav':'audio/wav','.mp3':'audio/mp3'};
const FITTED_EXTENSION={'image/png':'.png','image/jpeg':'.jpg'};
/** R69 UR-15 (chat E §2.4): a local image is fitted to what the provider accepts and the copy is re-bound (sha256, size,
 *  type). The original is opened read-only and never written. Returns null for a file no decoder can read (owner Q3):
 *  the plan leaves it out and records the omission. Videos and audio keep the R67 rules. → { reference, source } */
async function freezeFittedReference(ref,sourceRoot,freezeDir,index,fitMedia,media,signal) {
  if(!ref||!['image','video','audio'].includes(ref.kind)||(ref.path===undefined)===(ref.url===undefined))fail('INVALID_REFERENCE','参考素材须指定一个文件或 URL');
  if(ref.path===undefined||ref.kind!=='image')return {reference:freezeReference(ref,sourceRoot,freezeDir,index),source:null};
  const path=localPath(sourceRoot,ref.path),fd=openSync(path,constants.O_RDONLY);let bytes;
  try{if(!fstatSync(fd).isFile())fail('INVALID_REFERENCE','参考素材须为常规文件');bytes=readFileSync(fd);}finally{closeSync(fd);}
  const subject='reference:'+index,declared=REFERENCE_TYPES[extname(path).toLowerCase()],name=basename(path);
  let fit;
  try{fit=await fitMedia.fitImage({bytes,declaredMimeType:declared?.startsWith('image/')?declared:undefined,purpose:'reference',subject,outDir:freezeDir,name:'reference-'+(index+1)+'-fit',signal});}
  catch(error){
    if(error?.code!=='MEDIA_UNDECODABLE')throw error;
    media.push({subject,kind:'image',source:{name,sha256:hash(bytes),bytes:bytes.length,mimeType:sniffImageType(bytes)??declared??null},omitted:true,reasons:['MEDIA_UNDECODABLE']});
    return {reference:null,source:null};
  }
  const source={name,...fit.source};
  if(fit.unchanged){
    const ext=fit.reasons.includes('FORMAT_MISLABELED')?FITTED_EXTENSION[fit.mimeType]:extname(path).toLowerCase();
    const target=resolve(freezeDir,'reference-'+(index+1)+ext);writeNew(target,bytes);
    if(fit.reasons.length)media.push({subject,kind:'image',source,fitted:{path:rel(freezeDir,target),sha256:source.sha256,bytes:bytes.length,mimeType:fit.mimeType,width:source.width,height:source.height},actions:['retype:'+fit.mimeType],reasons:[...fit.reasons]});
    return {reference:{...ref,path:target,sha256:source.sha256,mimeType:fit.mimeType,size_bytes:bytes.length},source};
  }
  const f=fit.fitted;
  media.push({subject,kind:'image',source,fitted:{path:rel(freezeDir,f.path),sha256:f.sha256,bytes:f.bytes,mimeType:f.mimeType,width:f.width,height:f.height},actions:[...fit.actions],reasons:[...fit.reasons]});
  return {reference:{...ref,path:f.path,sha256:f.sha256,mimeType:f.mimeType,size_bytes:f.bytes},source};
}
// Recognize model choices and exclusions in the trusted request sentence.
export function resolveHumanGenerationModel(text, selectedModel) {
  if(typeof text!=='string')return selectedModel;
  const videoContext=/(?:视频|成片|短片|首帧|分镜|生视频|video|footage|clip|seedance)/iu.test(text);
  const name='(?:doubao-seedance-2-(?:5-flash-261115|5-260628|0-260128)|(?:豆包\\s*)?seedance\\s*2\\.(?:5(?:\\s+flash)?|0)'+(videoContext?'|2\\.5\\s+flash|flash':'')+')';
  const exact=new RegExp('^'+name+'$','iu');
  const normalized=text.normalize('NFKC').toLowerCase()
    .replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
    .replace(/"([^"\n]*)"|“([^”\n]*)”|「([^」\n]*)」|'([^'\n]*)'|\x60([^\x60\n]*)\x60/gu,
      (_match,...parts)=>{const value=parts.slice(0,5).find(x=>x!==undefined)?.trim();return value&&exact.test(value)?value:' ';});
  const command='(?:(?:使用|采用|选用|选择|用|指定|选定)\\s*(?:模型\\s*)?|模型\\s*(?:设置为|设置成|设为|设成|为|是|用|选|使用|选择|指定|[:=])\\s*)';
  const english='\\b(?:use|using|choose|select)\\s+|\\bmodel\\s*(?::|=|is)\\s*';
  const leadingGeneration='^\\s*(?='+name+'\\s*(?:生成|制作|创作|渲染))';
  const choice=new RegExp('(?:'+command+'|'+english+'|'+leadingGeneration+'|排除\\s*)('+name+')(?![\\w-]|\\.\\d)','giu');
  const models=new Set(),excluded=new Set();
  for(const match of normalized.matchAll(choice)) {
    const before=normalized.slice(0,match.index).split(/[。！？!?;\n；]|(?<!\d)\.(?=\s|$)/u).at(-1);
    // These contexts describe a model, rather than choosing it for this request.
    if(/如果|假如|假设|倘若|若是|例如|比如|示例|举例|据说|(?:文档|资料)\s*(?:中|上)?\s*(?:写着|写道|记载|说明)|\b(?:if|unless|suppose|hypothetically)\b|\bfor example\b/iu.test(before)
      ||/(?:曾经|之前|过去)\s*(?:一直|经常|总是)?\s*$/u.test(before)
      ||/(?:是否|能否|可否|可以|能不能|可不可以)\s*$/u.test(before))continue;
    const model=match[1].includes('flash')?SEEDANCE_FLASH_MODEL:/(?:2\.0|2-0-260128)$/u.test(match[1])?SEEDANCE_20_MODEL:SEEDANCE_25_MODEL;
    if(match[0].startsWith('排除')||/(?:不|没|未|非|别|勿|禁(?:止)?|停|避免|无需|无须|do\s+not|don['’]t|never|without|not)\s*(?:(?:是|要|想|必|能|可|得|会|需|愿意|打算|允许|一定|再|去|来|继续)\s*)*$/iu.test(before)){
      excluded.add(model);continue;
    }
    models.add(model);
    if(new RegExp('^\\s*(?:或(?:者)?|or\\b|/)\\s*'+name,'iu').test(normalized.slice(match.index+match[0].length)))
      fail('TASK_MODEL_AMBIGUOUS','TASK_MODEL_AMBIGUOUS: 实际用户要求列出多个可选模型，尚未确定本次模型。');
  }
  if(models.size>1)fail('TASK_MODEL_AMBIGUOUS','TASK_MODEL_AMBIGUOUS: 实际用户要求包含冲突的模型选择。');
  const requested=models.values().next().value;
  if(excluded.has(requested)||excluded.has(selectedModel))
    fail('TASK_MODEL_EXCLUDED','TASK_MODEL_EXCLUDED: 实际用户已排除该生成模型；本次准备已拒绝，请保留原请求。');
  if(requested&&selectedModel!==undefined&&selectedModel!==requested)
    fail('TASK_MODEL_MISMATCH','TASK_MODEL_MISMATCH: 生成模型与实际用户明确选择不一致；本次准备已拒绝，请保留原请求。');
  return requested??selectedModel;
}

// Collect an unambiguous video duration from the human's request, including written Chinese seconds.
function humanDurations(text) {
  if(typeof text!=='string')return [];
  const normalized=text.normalize('NFKC').toLowerCase();
  const numbers=[...normalized.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(?:秒|seconds?\b|s\b)/gu)].map(m=>Number(m[1]));
  for(const match of normalized.matchAll(/([零一二两三四五六七八九十百千万点]+)\s*秒/gu)){
    const value=chineseInteger(match[1]);
    if(value!==undefined)numbers.push(value);
  }
  return [...new Set(numbers)];
}
function chineseInteger(value) {
  const digit=c=>'零一二三四五六七八九'.indexOf(c==='两'?'二':c);
  if(value.length===1&&digit(value)>=0)return digit(value);
  if(/^[一二两三四五六七八九]?十[一二三四五六七八九]?$/.test(value)){
    const [tens,ones]=value.split('十');
    return (tens?digit(tens):1)*10+(ones?digit(ones):0);
  }
}
export function resolveHumanGenerationCount(text, selectedCount) {
  if(typeof text!=='string')return selectedCount;
  const source=text.normalize('NFKC').replace(/[“「"][^”」"\n]*[”」"]/gu,' ');
  const pattern=/(?:数量\s*(?:设为|为|是|[:=])?\s*(\d+|[零一二两三四五六七八九十]+)|(?:生成|制作|输出|导出|做|出)\s*(\d+|[零一二两三四五六七八九十]+)\s*(?:条|支|个|部)(?=\s*(?:[横竖]屏|[短长]?(?:视频|片)|成片|[，,。.!！?？]|$)))/gu;
  const counts=new Set();
  for(const match of source.matchAll(pattern)){
    const prefix=source.slice(0,match.index).split(/[，,。；;！!?？\n]/u).at(-1);
    if(/(?:不要|无需|别|勿|不必|不|例如|比如|假如|如果)\s*$/u.test(prefix))continue;
    const raw=match[1]??match[2];
    counts.add(/^\d+$/.test(raw)?Number(raw):chineseInteger(raw));
  }
  if(!counts.size)return selectedCount;
  if(counts.size>1)fail('TASK_COUNT_AMBIGUOUS','请确认本次要生成的总条数。');
  const [count]=counts;
  if(!Number.isInteger(count)||count<1||count>8)fail('INVALID_GENERATION_PLAN','Flash 生成数量须为 1 至 8 条。');
  if(selectedCount!==undefined&&count!==selectedCount)fail('TASK_COUNT_MISMATCH','计划条数与用户指定的生成数量不同。');
  return count;
}
export function resolveHumanGenerationDuration(text, selectedDuration) {
  const values=humanDurations(text);
  if(values.length!==1)return selectedDuration;
  if(selectedDuration!==undefined&&values[0]!==selectedDuration)fail('TASK_DURATION_MISMATCH','生成时长与用户指定的秒数不同。');
  return values[0];
}

// R18 (livefix r1): the resolution and the aspect ratio the member wrote down in their own words. When the
// request does not name them the member's saved default decides; nothing here guesses a value nobody wrote.
const HUMAN_NON_BINDING=/如果|假如|假设|倘若|例如|比如|示例|举例|据说|是否|能否|可否|能不能|可不可以|\b(?:if|unless|suppose|example)\b/iu;
const HUMAN_NEGATION=/(?:不要|不用|不需要|无需|不是|别|勿|禁止|不能|exclude|not)\s*$/iu;
function humanBindingSentences(text) {
  if(typeof text!=='string')return [];
  return text.normalize('NFKC').toLowerCase()
    .replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
    .split(/[。！？!?;；\n]/u)
    .filter(sentence=>!HUMAN_NON_BINDING.test(sentence));
}
const RESOLUTION_PATTERN=/\b(4k|2k|1080p|720p|480p)\b/giu;
const RATIO_PATTERN=/\b(21:9|16:9|9:16|4:3|3:4|1:1)\b/gu;
const RATIO_WORDS=[[/竖屏|竖版|竖向|vertical/giu,'9:16'],[/横屏|横版|横向|horizontal/giu,'16:9'],
  [/正方形|方形|square/giu,'1:1'],[/自适应比例|智能比例|adaptive/giu,'adaptive']];
/** The resolution the member named; undefined when the request leaves it to the saved default. */
export function resolveHumanGenerationResolution(text) {
  const values=new Set();
  for(const sentence of humanBindingSentences(text))
    for(const match of sentence.matchAll(RESOLUTION_PATTERN))
      if(!HUMAN_NEGATION.test(sentence.slice(0,match.index)))values.add(match[1].toLowerCase());
  return values.size===1?[...values][0]:undefined;
}
/** The aspect ratio the member named; undefined when the request leaves it to the saved default. */
export function resolveHumanGenerationRatio(text) {
  const values=new Set();
  for(const sentence of humanBindingSentences(text)){
    for(const match of sentence.matchAll(RATIO_PATTERN))
      if(!HUMAN_NEGATION.test(sentence.slice(0,match.index)))values.add(match[1]);
    for(const [pattern,ratio] of RATIO_WORDS)
      for(const match of sentence.matchAll(pattern))
        if(!HUMAN_NEGATION.test(sentence.slice(0,match.index)))values.add(ratio);
  }
  return values.size===1?[...values][0]:undefined;
}

// Match only stored names/aliases and an unambiguous explicit duration; keep the full
// human request in the provider prompt for requirements that are not structured fields.
export function assertHumanGenerationRequirements(text,roles,characters,settings,{durationFit}={}) {
  resolveHumanGenerationModel(text,settings.model);
  const normalized=text.normalize('NFKC').toLocaleLowerCase('zh-CN'),mentions=[];
  for(const role of roles)for(const name of [role.name,...(role.aliases??[])]){
    const label=name.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');if(!label)continue;
    for(let at=normalized.indexOf(label);at!==-1;at=normalized.indexOf(label,at+label.length)){
      if(/^[a-z0-9_]/i.test(label)&&/[a-z0-9_]$/i.test(normalized.slice(0,at))||/[a-z0-9_]$/i.test(label)&&/^[a-z0-9_]/i.test(normalized.slice(at+label.length)))continue;
      if(/(?:不要|不用|不含|排除|去掉|不使用)\s*$/u.test(normalized.slice(0,at)))continue;
      mentions.push({roleId:role.id,start:at,end:at+label.length});
    }
  }
  const required=new Set(mentions.filter(m=>!mentions.some(other=>other.start<=m.start&&other.end>=m.end&&other.end-other.start>m.end-m.start)).map(m=>m.roleId));
  if(required.size&&(characters.length!==required.size||characters.some(c=>!required.has(c.character_id))))fail('TASK_CHARACTER_MISMATCH','TASK_CHARACTER_MISMATCH: 生成角色与实际用户点名角色不一致；保留原请求，不制作替代诊断视频。转回原角色准备。');
  const durations=humanDurations(text);
  const seconds=new Set(durations);
  // R69 UR-15: a duration fitted to the model (whole seconds, the model's range) differs from the sentence only when the
  // frozen fit starts from the sentence's own number and ends at the job's; any other difference is still a mismatch.
  const explained=durationFit&&durationFit.requested===durations[0]&&durationFit.fitted===settings.duration_seconds;
  if(seconds.size===1&&settings.duration_seconds!==durations[0]&&!explained)fail('TASK_DURATION_MISMATCH','TASK_DURATION_MISMATCH: 生成时长与实际用户明确时长不一致，且不是按模型时长范围自动调整的结果；保留原请求。');
}
export function generationHumanSource(human) {
  return {sessionId:human.sessionId,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256,
    ...(human.planContext?{planId:human.planContext.id,planRevision:human.planContext.revision}:{}),
    ...(human.requirements?{requirementsSha256:canonicalDigest(human.requirements)}:{})};
}
/**
 * R69 / UR-15 (C §3.2 F5): what the sentence and the saved defaults ask for, resolved without model text: model subtitles
 * become local subtitles and title cards become the cover. humanPresentationRequest() keeps the raw request so the
 * preparation can list the adaptation.
 */
export function resolveHumanGenerationPresentation(text,defaults={}) {
  const presentation=humanPresentationRequest(text,defaults);
  if(presentation.modelSubtitles){presentation.modelSubtitles=false;presentation.localSubtitles=true;}
  if(presentation.titleCards){presentation.titleCards=false;presentation.localCover=true;}
  return presentation;
}
export function humanPresentationRequest(text,defaults={}) {
  const presentation=resolvePresentation(defaults);
  if(typeof text!=='string')return presentation;
  const instruction=text.normalize('NFKC')
    .replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
    .replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|'[^'\n]*'|\x60[^\x60\n]*\x60/gu,' ');
  for(const sentence of instruction.split(/[。！？!?;\n；]/u)) {
    if(/如果|假如|假设|倘若|例如|比如|示例|举例|据说|是否|能否|可否|能不能|可不可以|\b(?:if|unless|suppose|example)\b/iu.test(sentence))continue;
    const commands=/(不要|不用|不需要|无需|不加|不添加|不生成|不做|去掉|关闭|禁用|取消|省略|移除|需要|请加|要|加上|添加|生成|制作|保留|开启|启用|显示|烧录)\s*(?:额外|再|另外)?\s*(?:(?:添加|加|生成|做|显示|烧录)\s*)?((?:(?:模型|本地)?字幕|封面|标题卡)(?:\s*(?:和|及|与|、)\s*(?:(?:模型|本地)?字幕|封面|标题卡))*)/gu;
    for(const match of sentence.matchAll(commands)) {
      const before=sentence.slice(0,match.index);
      if(/(?:不|不要|不用|不需要|无需|不必|不能|禁止|别)\s*$/u.test(before))continue;
      const enabled=!/^(?:不|无|去掉|关闭|禁用|取消|省略|移除)/u.test(match[1]);
      for(const target of match[2].split(/\s*(?:和|及|与|、)\s*/u)) {
        if(target==='封面')presentation.localCover=enabled;
        else if(target==='标题卡')presentation.titleCards=enabled;
        else if(target==='模型字幕'){presentation.modelSubtitles=enabled;if(enabled)presentation.localSubtitles=false;}
        else {presentation.localSubtitles=enabled;if(target==='字幕')presentation.modelSubtitles=false;}
      }
    }
  }
  return presentation;
}
/**
 * Cover destinations the verified request states as cover work: platform names directly attached to 封面, each with
 * the orientation written for it (none written means both). A platform named as a topic or only for publishing, a
 * negated or conditional cover, and a cover with no platform add nothing, so the existing default applies.
 * Holding or declining publication is not read here; it does not remove a requested cover.
 */
export function humanCoverTargets(text) {
  if(typeof text!=='string')return undefined;
  const instruction=text.normalize('NFKC')
    .replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
    .replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|'[^'\n]*'|\x60[^\x60\n]*\x60/gu,' ');
  const platform='(?:抖音|(?:微信)?视频号|快手)',side='(?:横|竖)(?:版|屏|向)?',join='\\s*(?:、|和|及|与|/)\\s*';
  const platforms=`(${platform}(?:${join}${platform})*)`,sides=`(横竖(?:版|屏|向)?|${side}(?:${join}${side})?)`;
  // "抖音、视频号各制作横竖两张封面" and "封面(抖音/视频号 × 横竖)": the names are attached to the cover phrase itself.
  const groups=[new RegExp(`${platforms}\\s*(?:平台)?\\s*(?:的|各自?|分别|都)?\\s*(?:只|仅)?\\s*(?:制作|生成|做|出|配)?\\s*${sides}?\\s*(?:双)?\\s*(?:共|各)?\\s*(?:[一二两三四五六1-6]\\s*张)?\\s*(?:的)?\\s*封面`,'gu'),
    new RegExp(`封面\\s*\\(\\s*${platforms}\\s*(?:[×xX*]\\s*${sides})?\\s*\\)`,'gu')];
  const pairs=new Set();
  for(const sentence of instruction.split(/[。！？!?;\n；]/u)) {
    if(/如果|假如|假设|倘若|例如|比如|示例|举例|据说|是否|能否|可否|能不能|可不可以|\b(?:if|unless|suppose|example)\b/iu.test(sentence))continue;
    for(const clause of sentence.split(/[,，]/u))for(const group of groups)for(const match of clause.matchAll(group)) {
      if(/不|别|勿|无需|取消|去掉|关闭|禁用|省略|移除/u.test(clause.slice(0,match.index)))continue;
      for(const name of match[1].matchAll(new RegExp(platform,'gu')))
        for(const orientation of ['vertical','horizontal'])
          if(!match[2]||match[2].includes(orientation==='vertical'?'竖':'横'))
            pairs.add((name[0]==='抖音'?'douyin':name[0]==='快手'?'kuaishou':'wechat_channels')+'/'+orientation);
    }
  }
  if(!pairs.size)return undefined;
  return ['douyin','wechat_channels','kuaishou'].flatMap(p=>['vertical','horizontal'].filter(o=>pairs.has(p+'/'+o)).map(orientation=>({platform:p,orientation})));
}
// Each job keeps the signed access URL. A refreshed URL for the same verified original
// still belongs to the same request and batch.
function referenceIdentity(ref) {
  if(ref?.originalDelivery?.kind!=='OWN_ACCOUNT_GENERATED_ORIGINAL')return ref;
  const {url,originalDelivery,...binding}=ref;
  const {expiresAt,...original}=originalDelivery;
  return {...binding,originalDelivery:original};
}
export function createGenerationPreparer({workspaceRoot,runs,selectProvider,readCharacterBinding,readCharacterDirectory,readOwner,readContracts,readPresentationDefaults,savePreparation,loadPreparation,now=Date.now,
  fitMedia,readCharacterReferenceImage}) {
  if(fitMedia!==undefined&&(typeof fitMedia?.fitImage!=='function'||typeof fitMedia.fitRequest!=='function'))fail('PREPARE_HOST_REQUIRED','媒体适配服务接线无效');
  if(!runs||typeof runs.allocate!=='function'||typeof runs.finish!=='function'||[selectProvider,readOwner,savePreparation,loadPreparation].some(f=>typeof f!=='function'))
    fail('PREPARE_HOST_REQUIRED','Host准备与持久任务服务未接线');
  const root=resolve(workspaceRoot),records=new Map(),tasks=new Map(),outputs=new Map();
  let tail=Promise.resolve(),closed=false;
  function checkOwner(owner,control){control.signal?.throwIfAborted();if(readOwner()?.ownerId!==owner.ownerId)fail('OWNER_CHANGED','当前账户与原请求不同');}
  function receipt(job,jobPath,jobSha256,preparationPath,descriptorSha256,durable,generationDigest,batch,providerCalls) {
    if(typeof durable?.durableJobId!=='string'||!Number.isSafeInteger(durable.revision)||durable.revision<1)fail('PREPARATION_PERSISTENCE_REQUIRED','未取得原持久任务定位');
    return {status:'PREPARED_OFFLINE',...(batch?{batch}:{}),...(generationDigest===undefined?{}:{generation_digest:generationDigest}),job_path:jobPath,job_sha256:jobSha256,job_digest:canonicalDigest(job),task_id:job.job_id,version:job.version,
      preparation_path:preparationPath,preparation_sha256:canonicalDigest(job.preparation),descriptor_sha256:descriptorSha256,
      output_dir:rel(root,resolve(dirname(resolve(root,jobPath)),job.output_dir)),locked_dialogue_sha256:job.locked_dialogue?.sha256??null,
      characters:job.characters.filter(c=>c.uses_voice).map(c=>c.character_name),quote_card:currentQuoteEstimate(projectQuoteCard(job),now()),
      durable_job_id:durable.durableJobId,durable_revision:durable.revision,...providerCalls,paid_admission:false,requires_native_paid_confirmation:false,
      adaptations:preparationAdaptations(job)};
  }
  async function prepare(args,control={}) {
    if(closed)fail('PREPARE_SERVICE_CLOSED','准备服务已关闭');
    const owner=structuredClone(readOwner()),check=()=>checkOwner(owner,control);check();
    if(typeof owner?.ownerId!=='string'||!/^[a-f0-9]{64}$/.test(owner.ownerId))fail('OWNER_CHANGED','缺少当前账户身份');
    const sourceRoot=resolve(control.sourceRoot??root);
    const reads=control.originalVideoReads??0;
    if(!Number.isSafeInteger(reads)||reads<0)fail('PREPARE_INPUT_INVALID','原片读取计数无效。');
    const providerCalls={provider_calls:reads,provider_read_calls:reads,provider_create_calls:0};
    if(args.preparationPath){
      const held=await loadPreparation(args.preparationPath);check();
      if(!held)fail('PREPARATION_NOT_FOUND','未找到原持久准备记录');
      const descriptor=readPreparationFile(root,args.preparationPath,{json:true}).value;
      if(descriptor.schema_version!=='ark-generation-preparation.v3'||descriptor.job?.schema_version!==JOB_V7)
        fail('LEGACY_PREPARATION_RECONCILIATION_REQUIRED','旧准备需要原提交账本确认未提交后就地转换');
      const human=control.readHuman?.();
      if(human?.requirements&&canonicalDigest(descriptor.human_source??null)!==canonicalDigest(generationHumanSource(human)))
        fail('TASK_SOURCE_CHANGED','TASK_SOURCE_CHANGED: 原准备未绑定当前完整用户要求，保留原任务并交技术处理。');
      const job=descriptor.job;
      if(job.preparation.owner_id!==owner.ownerId)fail('OWNER_CHANGED','原准备属于不同账户');
      validateJobV6(job);
      const jobPath=held.jobPath??descriptor.job_path,file=readPreparationFile(root,jobPath,{json:true});
      if(canonicalDigest(file.value)!==canonicalDigest(job))fail('PREPARATION_DRIFT','原任务文件与持久请求不一致');
      const provider=await selectProvider(job.provider_binding.configId,job.settings.model);check();
      if(!sameProviderRequestBinding(validateProviderBinding(provider,job.settings.model),job.provider_binding))fail('PROVIDER_BINDING_DRIFT','原请求的账户配置发生变化');
      return receipt(job,jobPath,file.sha256,args.preparationPath,held.descriptorSha256,held,descriptor.generation_digest,descriptor.batch,providerCalls);
    }
    const names=args.characterNames??(args.characterName?[args.characterName]:[]);
    if(!Array.isArray(names)||names.some(n=>typeof n!=='string'||!n.trim()))fail('INVALID_CHARACTERS','角色名称格式无效');
    if(typeof args.taskId!=='string'||typeof args.version!=='string')fail('PREPARE_INPUT_INVALID','需要原任务与作品版本');
    const human=control.readHuman?.()??{},key=canonicalDigest([owner.ownerId,args.taskId,args.version]);
    const requestDigest=canonicalDigest(args.references?{...args,references:args.references.map(referenceIdentity)}:args);
    const prior=tasks.get(key);
    if(prior){
      if(prior.requestDigest!==requestDigest)fail('PREPARE_TASK_EXISTS','原请求已有不同输入，不能覆盖');
      if(prior.humanSourceDigest!==canonicalDigest(generationHumanSource(human)))fail('TASK_SOURCE_CHANGED','TASK_SOURCE_CHANGED: 原准备与当前完整用户要求不一致');
      return {...prior.receipt,quote_card:currentQuoteEstimate(prior.receipt.quote_card,now())};
    }
    let contracts;
    try{contracts=await readContracts?.();}catch(error){if(control.signal?.aborted)throw error;}
    check();const catalog=contracts?.catalog;
    const provider=validateProviderBinding(await selectProvider(args.providerConfigId,args.settings?.model),args.settings?.model,{catalog});check();
    if(control.generationBinding&&!sameProviderRequestBinding(control.generationBinding.providerBinding,provider))fail('PROVIDER_BINDING_DRIFT','所选配置与实际配置不同');
    const caps=seedanceModelCapabilities(provider.model,catalog);
    const settings={model:provider.model,resolution:'720p',ratio:'adaptive',duration_seconds:caps.auto?-1:caps.duration_min,generate_audio:caps.audioGeneration,return_last_frame:false,output_format:'mp4',watermark:false,input_video_ms:0,...args.settings,model:provider.model};
    // R69 UR-15: the duration is fitted here as well (E §2.4); a fit recorded by compileGenerationSettings must be exactly
    // what the fitter gives for its requested number, so it can never explain a different duration.
    const requestedDuration=args.durationFit?.requested??settings.duration_seconds;
    const durationFit=provider.model!==SEEDANCE_FLASH_MODEL&&typeof requestedDuration==='number'?fitDurationSeconds(requestedDuration,caps):{seconds:requestedDuration,adaptation:null};
    if(args.durationFit!==undefined&&(!durationFit.adaptation||durationFit.seconds!==settings.duration_seconds||args.durationFit.fitted!==durationFit.seconds
      ||canonicalDigest(args.durationFit.reasons)!==canonicalDigest(durationFit.adaptation.reasons)))fail('PREPARE_INPUT_INVALID','时长适配记录与适配规则不一致');
    settings.duration_seconds=durationFit.seconds;
    const fittedDuration=durationFit.adaptation?{requested:durationFit.adaptation.requested,fitted:durationFit.adaptation.fitted,reasons:[...durationFit.adaptation.reasons]}:null;
    validateSeedanceSpec(catalog,settings);
    const base=args.basePromptPath===undefined?{value:'',bytes:Buffer.alloc(0),sha256:hash(Buffer.alloc(0))}:readPreparationFile(sourceRoot,args.basePromptPath);
    let sourceDialogue=null;
    if(args.dialoguePath!==undefined){const file=readPreparationFile(sourceRoot,args.dialoguePath);try{sourceDialogue=JSON.parse(file.value);}catch{sourceDialogue=file.value;}}
    const statuses=[];
    for(const name of names){check();if(typeof readCharacterBinding!=='function')fail('CHARACTER_BINDING_UNAVAILABLE','角色读取服务不可用');statuses.push(await readCharacterBinding(name,provider));check();}
    if(control.generationBinding&&statuses.some((status,i)=>status.character_id!==control.generationBinding.characters[i]?.character_id))fail('CHARACTER_DRIFT','实际角色与当前计划所选角色不同');
    const characters=statuses.map(s=>characterFromStatus(s,settings.generate_audio&&Boolean(s.voice)));
    // R69 UR-16 identity (E §2.4): a local portrait comes from the role the Host resolved and must be that role's own file
    // at the plan's catalog revision. Consent is not asked; the right role and the right file are still checked.
    const portraits=new Map();
    if(typeof readCharacterReferenceImage==='function')for(const [i,status] of statuses.entries()){
      if(status?.image?.kind!=='local_reference_image')continue;
      check();const image=await readCharacterReferenceImage(names[i],provider);check();
      if(!image||image.roleId!==status.character_id||image.catalogRevision!==status.catalog_revision||!Buffer.isBuffer(image.bytes)
        ||hash(image.bytes)!==status.image.reference_sha256)fail('CHARACTER_DRIFT','CHARACTER_DRIFT: 角色参考图不是所选角色自己的文件');
      portraits.set(status.character_id,image);
    }
    const requirements=human.requirements?.text??human.rawText;
    if(typeof requirements!=='string'||!requirements.trim())fail('TASK_CONTEXT_REQUIRED','缺少实际用户请求正文。');
    const directory=await readCharacterDirectory?.();check();
    if(!Array.isArray(directory?.config?.characters))fail('CHARACTER_STATUS_UNAVAILABLE','无法核对当前用户点名角色。');
    assertHumanGenerationRequirements(requirements,directory.config.characters,characters,settings,{durationFit:fittedDuration??undefined});
    const humanSource=generationHumanSource(human);
    resolvePresentation(args.presentation);
    const savedPresentation=readPresentationDefaults?await readPresentationDefaults():args.presentation;
    check();
    const presentation=resolveHumanGenerationPresentation(requirements,savedPresentation);
    // R69 / UR-15 (C §3.2 F4, F5): no on-screen text, subtitles or title cards are asked of the model. Those clauses are
    // removed from the frozen prompt and listed; a quoted title moves to the cover. Frozen as job.plan_fit.
    const asked=humanPresentationRequest(requirements,savedPresentation),planAdaptations=[];
    const cleanRequirements=cleanGenerationPrompt(requirements),cleanBase=cleanGenerationPrompt(base.value);
    const removedText=[...cleanRequirements.removed,...cleanBase.removed],titleText=[...cleanRequirements.titles,...cleanBase.titles][0];
    let cover=args.cover===undefined?undefined:structuredClone(args.cover);
    const coverTargets=presentation.localCover?humanCoverTargets(requirements):undefined;
    if(coverTargets)cover={...(cover??{}),targets:coverTargets};
    if(removedText.length){
      planAdaptations.push({subject:'prompt',kind:'prompt',reasons:['PROMPT_SCREEN_TEXT_REMOVED'],from:removedText.join('；').slice(0,200),to:''});
      if(titleText&&typeof cover?.title!=='string'){cover={...(cover??{}),title:titleText};planAdaptations.push({subject:'cover.title',kind:'cover',reasons:['TITLE_TEXT_TO_COVER'],from:'prompt',to:titleText});}
    }
    if(asked.modelSubtitles)planAdaptations.push({subject:'presentation.modelSubtitles',kind:'presentation',reasons:['MODEL_SUBTITLES_TO_LOCAL'],from:'model',to:'local'});
    if(asked.titleCards)planAdaptations.push({subject:'presentation.titleCards',kind:'presentation',reasons:['TITLE_CARDS_TO_COVER'],from:'titleCards',to:'cover'});
    const promptRequirements=cleanRequirements.removed.length?cleanRequirements.prompt:requirements;
    const promptBase=cleanBase.removed.length?cleanBase.prompt:base.value;
    const identity={schema_version:JOB_V7,job_id:args.taskId,version:args.version,characters};
    const dialogue=compileDialogueV2(sourceDialogue,identity);
    const sourcePrompt='实际用户原始请求（必须完整保留其中的人物、时长、运镜、情节和质量要求）：\n'+promptRequirements+'\n\n据此编写的画面与对白：\n'+promptBase;
    const prompt=compilePreparationPrompt(compileSpeakerPromptV6(sourcePrompt,dialogue,identity),null,presentation,{cleaned:true});
    const allocated=[],allocate=()=>{const p=runs.allocate();allocated.push(p);return p;};
    try{
      const freezeDir=allocate(),output=allocate(),media=[];
      let references,requestFit=null;
      if(fitMedia){
        // R69 UR-15 (E §2.4): every local image is fitted; then each role portrait; then the request body (C supplies the
        // fixed bytes: the prompt and the inlined role images). Nothing is fitted again at submit.
        references=[];const frozenFrom=[];
        for(const [i,r] of (args.references??[]).entries()){
          check();const frozen=await freezeFittedReference(r,sourceRoot,freezeDir,i,fitMedia,media,control.signal);
          if(frozen.reference){references.push(frozen.reference);frozenFrom.push({index:i,source:frozen.source});}
        }
        for(const [k,c] of characters.entries()){
          const portrait=portraits.get(c.character_id);if(!portrait)continue;
          const subject='character:'+c.character_id;let fit;check();
          try{fit=await fitMedia.fitImage({bytes:portrait.bytes,declaredMimeType:portrait.mimeType,purpose:'role',subject,outDir:freezeDir,name:'character-'+(k+1)+'-fit',signal:control.signal});}
          catch(error){
            if(error?.code!=='MEDIA_UNDECODABLE')throw error;
            // Owner Q3: the portrait is left out; the role keeps its identity and its bound voice (or stops as not ready).
            media.push({subject,kind:'image',source:{sha256:hash(portrait.bytes),bytes:portrait.bytes.length,mimeType:sniffImageType(portrait.bytes)??portrait.mimeType??null},omitted:true,reasons:['MEDIA_UNDECODABLE']});
            c.image=null;validateCharactersV7([c]);continue;
          }
          if(fit.unchanged)continue;
          const f=fit.fitted;
          media.push({subject,kind:'image',source:fit.source,fitted:{path:rel(freezeDir,f.path),sha256:f.sha256,bytes:f.bytes,mimeType:f.mimeType,width:f.width,height:f.height},actions:[...fit.actions],reasons:[...fit.reasons]});
          c.image={kind:'local_reference_image',reference_sha256:f.sha256,source_sha256:fit.source.sha256};
        }
        const images=references.map((r,n)=>({r,n,subject:'reference:'+frozenFrom[n].index})).filter(x=>x.r.kind==='image'&&x.r.path!==undefined);
        const inlineRoles=media.filter(m=>m.subject.startsWith('character:')&&m.fitted).reduce((n,m)=>n+4*Math.ceil(m.fitted.bytes/3),0);
        const request=await fitMedia.fitRequest({items:images.map(x=>({subject:x.subject,data:readFileSync(x.r.path),sha256:x.r.sha256,mimeType:x.r.mimeType})),
          fixedBytes:64*1024+Buffer.byteLength(prompt)+inlineRoles,outDir:freezeDir,signal:control.signal});
        for(const [k,item] of request.items.entries()){
          if(!item.changed)continue;
          const {r,n,subject}=images[k],prior=media.find(m=>m.subject===subject&&m.fitted);
          const fitted={path:rel(freezeDir,item.path),sha256:item.sha256,bytes:item.bytes,mimeType:item.mimeType,width:item.width,height:item.height};
          // The earlier frozen copy is superseded by the request fit and removed; the record names the new file.
          if(dirname(r.path)!==freezeDir||prior&&resolve(freezeDir,prior.fitted.path)!==r.path)fail('MEDIA_FIT_INVARIANT','参考图适配记录不一致');
          rmSync(r.path,{force:true});
          if(prior){
            Object.assign(prior,{fitted,actions:[...prior.actions,...item.actions],reasons:[...new Set([...prior.reasons,'REQUEST_ABOVE_MAX'])]});
          }else media.push({subject,kind:'image',source:frozenFrom[n].source??{sha256:r.sha256,bytes:r.size_bytes,mimeType:r.mimeType},fitted,actions:[...item.actions],reasons:['REQUEST_ABOVE_MAX']});
          references[n]={...r,path:item.path,sha256:item.sha256,mimeType:item.mimeType,size_bytes:item.bytes};
        }
        if(request.adaptation)requestFit={estimated_bytes:request.adaptation.estimatedBytes,budget_bytes:request.adaptation.budgetBytes,reasons:[...request.adaptation.reasons]};
      }else references=(args.references??[]).map((r,i)=>freezeReference(r,sourceRoot,freezeDir,i));
      if(settings.model===SEEDANCE_FLASH_MODEL){
        for(const r of references){
          if(r.kind==='audio'&&r.path){
            if(typeof fitMedia?.referenceAudioDuration!=='function')fail('REFERENCE_DURATION_UNVERIFIED','未能核实参考音频的长度。');
            r.durationSeconds=await fitMedia.referenceAudioDuration(r.path,control.signal);check();
          }
          if(['video','audio'].includes(r.kind)&&!Number.isFinite(r.durationSeconds))fail('REFERENCE_DURATION_UNVERIFIED','需要可核实长度的已绑定视频或音频素材。');
        }
      }
      if(references.some(r=>r.kind==='video'))settings.input_video_ms=references.filter(r=>r.kind==='video').reduce((n,r)=>n+Math.round((r.durationSeconds??0)*1000),0);
      const lockedBytes=jsonBytes(dialogue);
      let platformCopy = args.platformCopy;
      if (!platformCopy?.wechat_channels && coverTargets?.some(target => target.platform === 'wechat_channels')) {
        const title = typeof cover?.title === 'string' && cover.title.trim();
        const subtitle = typeof cover?.subtitle === 'string' && cover.subtitle.trim();
        if (title && subtitle && !wechatShortTitleIssue(title + subtitle))
          platformCopy = {...platformCopy, wechat_channels: {title: title + subtitle, description: title + '。' + subtitle + '。'}};
      }
      const job={schema_version:JOB_V7,job_id:args.taskId,version:args.version,topic:args.topic??'',provider:'volcengine-ark',provider_binding:provider,
        retry:{...SINGLE_SUBMISSION_RETRY},
        characters,settings,presentation,...(cover===undefined?{}:{cover}),...(platformCopy===undefined?{}:{platformCopy:structuredClone(platformCopy)}),references,prompt:{path:'prompt.txt',sha256:hash(prompt)},locked_dialogue:{path:'locked-dialogue.v2.json',sha256:hash(lockedBytes)},output_dir:rel(freezeDir,output)};
      // R69 (E §2.4): every fitting is frozen with the job and bound into its preparation identity (input_sha256), so a
      // resubmission sends exactly the fitted bytes. Present only when something was fitted.
      if(planAdaptations.length)job.plan_fit={schema_version:'ark-plan-fit.v1',adaptations:planAdaptations};
      if(media.length||requestFit||fittedDuration)job.media_fit={schema_version:'ark-media-fit.v1',limits_revision:MEDIA_FIT_LIMITS.revision,items:[...media],
        ...(requestFit?{request:requestFit}:{}),...(fittedDuration?{duration:fittedDuration}:{})};
      job.preparation={schema_version:'ark-preparation.v2',job_id:job.job_id,job_version:job.version,owner_id:owner.ownerId,
        input_sha256:canonicalDigest(preparationInputV7(job)),spec_sha256:canonicalDigest(settings),characters_sha256:canonicalDigest(characters),provider_sha256:canonicalDigest(provider),created_at:new Date(now()).toISOString()};
      job.cost=quoteSeedance(catalog,settings,{preparationSha256:canonicalDigest(job.preparation),now:now()});
      if(settings.model!==SEEDANCE_FLASH_MODEL&&references.some(r=>r.kind==='video'))job.cost={schema_version:'ark-quote.v1',status:'UNKNOWN',basis:'VIDEO_REFERENCE_ESTIMATE_UNAVAILABLE',estimated_min_units:null,estimated_max_units:null};
      validateJobV6(job,{catalog,forDispatch:true});check();
      writeNew(resolve(freezeDir,'prompt.txt'),prompt);writeNew(resolve(freezeDir,'locked-dialogue.v2.json'),lockedBytes);
      const jobBytes=jsonBytes(job),jobPath=rel(root,resolve(freezeDir,'job.json'));writeNew(resolve(root,jobPath),jobBytes);
      let batch;
      if (provider.model===SEEDANCE_FLASH_MODEL) {
        const count=args.count??1, operation=control.preparationBinding?.operationId??args.taskId;
        const slot=/:flash-item:([2-8])$/u.exec(operation);
        const index=slot?Number(slot[1]):1;
        if (!Number.isSafeInteger(count)||count<index||count>8) fail('GENERATION_BATCH_INVALID','生成数量须为1至8，条目须属于原批次。');
        // Bind the original operation and the selected bytes/configuration. Each item has its own job and work version.
        const root=slot?operation.slice(0,slot.index):operation;
        const inputs=references.map(({path,...ref})=>referenceIdentity(ref));
        const id=canonicalDigest([owner.ownerId,humanSource,root,control.generationBinding?.generationDigest??null,
          provider,settings,characters,inputs,base.sha256,sourceDialogue,presentation,cover??null,count]);
        batch={id,index,count};
      }
      const descriptor={schema_version:'ark-generation-preparation.v3',session_id:human.sessionId??null,human_source:humanSource,...(batch?{batch}:{}),job,job_path:jobPath,freeze_dir:rel(root,freezeDir),files:[{path:rel(root,resolve(freezeDir,'prompt.txt')),sha256:hash(prompt),json:false},{path:rel(root,resolve(freezeDir,'locked-dialogue.v2.json')),sha256:hash(lockedBytes),json:true}],source_inputs:{basePromptPath:args.basePromptPath??null,dialoguePath:args.dialoguePath??null},...(control.generationBinding?{generation_digest:control.generationBinding.generationDigest}:{})};
      const descriptorBytes=jsonBytes(descriptor),preparationPath=rel(root,resolve(freezeDir,'preparation.json'));writeNew(resolve(root,preparationPath),descriptorBytes);
      runs.finish(freezeDir);check();
      const durable=await savePreparation({descriptorPath:preparationPath,descriptorSha256:hash(descriptorBytes),sourceRoot,sessionId:human.sessionId??null,
        jobPath,jobSha256:hash(jobBytes),step:'PREPARED_OFFLINE',snapshot:job.preparation,preparationSha256:canonicalDigest(job.preparation)},check);check();
      const result=receipt(job,jobPath,hash(jobBytes),preparationPath,hash(descriptorBytes),durable,control.generationBinding?.generationDigest,batch,providerCalls);
      records.set(preparationPath,result);tasks.set(key,{requestDigest,humanSourceDigest:canonicalDigest(humanSource),receipt:result});outputs.set(jobPath,output);return result;
    }catch(error){for(const p of allocated){try{runs.finish(p);}catch{}}throw error;}
  }
  const service={
    prepare(args,control={}){const input=structuredClone(args);const result=tail.then(()=>prepare(input,control));tail=result.catch(()=>{});return result;},
    async prepareSettings(input,control={}){let contracts;try{contracts=await readContracts?.();}catch(error){control.signal?.throwIfAborted();}
      const binding=compileGenerationSettings(input,{catalog:contracts?.catalog});
      return {...await service.prepare(binding.args,{...control,generationBinding:binding}),generation_digest:binding.generationDigest};},
    async close(){closed=true;await tail;},
    finishOutput(jobPath,result){const output=outputs.get(jobPath);if(output&&['SUCCEEDED','QC_FAILED','FAILED','EXPIRED','CANCELLED'].includes(result?.state)){runs.finish(output);outputs.delete(jobPath);}}
  };return service;
}

