import { createHash } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, readFileSync, realpathSync, writeFileSync, fsyncSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { readSignedBundleJson } from './seedance-policy.js';
import { validateProviderBinding, sameProviderRequestBinding } from './provider-config.js';
import { quoteSeedance, validateSeedanceSpec, seedanceModelCapabilities, seedanceTaskTypeParameter, contractError } from './seedance-catalog.js';
import { JOB_V7, compileDialogueV2, compileSpeakerPromptV6, validateCharactersV7, validateJobV6, projectQuoteCard, resolvePresentation, preparationInputV7 } from './seedance-contract-v6.js';
import { canonicalDigest, decodeUtf8, parseJsonNoDuplicates, SEEDANCE_20_MODEL, SEEDANCE_25_MODEL } from './executor.js';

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
// Defaults are ordinary instructions; explicit source text remains intact and takes precedence.
export function compilePreparationPrompt(bytes,_policy,presentation={}) {
  const base=decodeUtf8(bytes,'prompt'),p=resolvePresentation(presentation);
  const lines=[];
  if(p.modelSubtitles)lines.push('按用户要求生成模型字幕。');
  else lines.push('用户未另有要求时，不额外生成字幕；场景内文字不受此默认项限制。');
  if(p.titleCards)lines.push('按用户要求生成标题卡。');
  else lines.push('用户未另有要求时，不额外生成标题卡。');
  return Buffer.from(lines.join('\n')+'\n用户正文中的明确要求优先：\n'+base);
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
  const ids=Array.isArray(catalog?.catalog?.models)&&catalog.catalog.models.length?catalog.catalog.models.map(m=>m.id):['doubao-seedance-2-0-260128','doubao-seedance-2-5-260628'];
  return {schemaVersion:1,scope:'OFFICIAL_API_PARAMETER_CAPABILITIES',models:ids.map(model=>{
    try{const p=seedanceModelCapabilities(model,catalog);return {model,resolutions:p.resolutions,ratios:['16:9','4:3','1:1','3:4','9:16','21:9','adaptive'],duration:{fixedMin:p.duration_min,fixedMax:p.duration_max,integerSeconds:true,auto:p.auto},formats:p.formats,referenceLimits:{images:p.images,videos:p.videos,audios:p.audios,total:p.total},taskTypes:p.taskTypes};}
    catch{return {model,capabilityStatus:'UNVERIFIED'};}
  }),generateAudio:[true,false],count:1,formats:['mp4','mov'],presentation:resolvePresentation(),references:true,shots:false};
}
export function compileGenerationSettings(input,{catalog}={}) {
  const g=input?.generation;
  if(!g||!Array.isArray(g.roles??[])||!Array.isArray(g.references??[])||!Array.isArray(g.shots??[]))fail('GENERATION_SETTINGS_INVALID','生成计划格式不正确');
  const providerBinding=validateProviderBinding(input.providerBinding,g.provider?.model,{catalog});
  if(g.provider&&['configId','model'].some(k=>g.provider[k]!==providerBinding[k])||g.provider&&(g.provider.endpointId??null)!==providerBinding.endpointId)
    fail('GENERATION_PROVIDER_DRIFT','选择的配置与当前私有配置不一致');
  if((g.count??1)!==1)fail('GENERATION_COUNT_UNIMPLEMENTED','每次任务当前生成一个结果；多结果展开尚未实现');
  if(g.shots?.length)fail('GENERATION_SHOTS_UNIMPLEMENTED','当前消费者尚未实现逐镜头声线或素材编排');
  const caps=seedanceModelCapabilities(providerBinding.model,catalog);
  const taskType=seedanceTaskTypeParameter(providerBinding.model,g.taskType);
  const duration=g.duration?.mode==='fixed'?g.duration.seconds:g.duration?.mode==='auto'||g.duration===undefined?(caps.auto?-1:caps.duration_min):null;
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
  return {generationDigest:canonicalDigest(g),providerBinding,characters,args:{
    taskId:input.taskId,version:input.version,topic:input.topic??'',...(input.cover===undefined?{}:{cover:structuredClone(input.cover)}),basePromptPath:input.basePromptPath,
    ...(input.dialoguePath===undefined?{}:{dialoguePath:input.dialoguePath}),providerConfigId:providerBinding.configId,
    characterNames:characters.map(c=>c.character_name),settings,references,presentation:resolvePresentation(g.presentation)}};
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
    try{const st=fstatSync(fd);if(!st.isFile())fail('INVALID_REFERENCE','参考素材须为常规文件');if(st.size>(ref.kind==='image'?30:15)*1024*1024)fail('API_REFERENCE_TOO_LARGE','此本地文件需要上传素材服务；当前内联消费者尚未实现');bytes=readFileSync(fd);}finally{closeSync(fd);}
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
// Recognize model choices and exclusions in the trusted request sentence.
export function resolveHumanGenerationModel(text, selectedModel) {
  if(typeof text!=='string')return selectedModel;
  const name='(?:doubao-seedance-2-(?:0-260128|5-260628)|(?:豆包\\s*)?seedance\\s*2\\.[05])';
  const exact=new RegExp('^'+name+'$','iu');
  const normalized=text.normalize('NFKC').toLowerCase()
    .replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
    .replace(/"([^"\n]*)"|“([^”\n]*)”|「([^」\n]*)」|'([^'\n]*)'|\x60([^\x60\n]*)\x60/gu,
      (_match,...parts)=>{const value=parts.slice(0,5).find(x=>x!==undefined)?.trim();return value&&exact.test(value)?value:' ';});
  const command='(?:(?:使用|采用|选用|选择|用|指定|选定)\\s*(?:模型\\s*)?|模型\\s*(?:设置为|设置成|设为|设成|为|是|用|选|使用|选择|指定|[:=])\\s*)';
  const english='\\b(?:use|using|choose|select)\\s+|\\bmodel\\s*(?::|=|is)\\s*';
  const choice=new RegExp('(?:'+command+'|'+english+')('+name+')(?![\\w-]|\\.\\d)','giu');
  const models=new Set(),excluded=new Set();
  for(const match of normalized.matchAll(choice)) {
    const before=normalized.slice(0,match.index).split(/[。！？!?;\n；]|(?<!\d)\.(?=\s|$)/u).at(-1);
    // These contexts describe a model, rather than choosing it for this request.
    if(/如果|假如|假设|倘若|若是|例如|比如|示例|举例|据说|(?:文档|资料)\s*(?:中|上)?\s*(?:写着|写道|记载|说明)|\b(?:if|unless|suppose|hypothetically)\b|\bfor example\b/iu.test(before)
      ||/(?:曾经|之前|过去)\s*(?:一直|经常|总是)?\s*$/u.test(before)
      ||/(?:是否|能否|可否|可以|能不能|可不可以)\s*$/u.test(before))continue;
    const model=/(?:2\.0|2-0-260128)$/u.test(match[1])?SEEDANCE_20_MODEL:SEEDANCE_25_MODEL;
    if(/(?:不|没|未|非|别|勿|禁(?:止)?|停|避免|无需|无须|do\s+not|don['’]t|never|without|not)\s*(?:(?:是|要|想|必|能|可|得|会|需|愿意|打算|允许|一定|再|去|来|继续)\s*)*$/iu.test(before)){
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

// Match only stored names/aliases and an unambiguous explicit duration; keep the full
// human request in the provider prompt for requirements that are not structured fields.
export function assertHumanGenerationRequirements(text,roles,characters,settings) {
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
  const durations=[...normalized.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*(?:秒|seconds?\b|s\b)/gu)].map(m=>Number(m[1]));
  const seconds=new Set(durations);
  if(seconds.size===1&&settings.duration_seconds!==durations[0])fail('TASK_DURATION_MISMATCH','TASK_DURATION_MISMATCH: 生成时长与实际用户明确时长不一致；不得缩时长或改为自动时长。');
}
export function generationHumanSource(human) {
  return {sessionId:human.sessionId,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256,
    ...(human.planContext?{planId:human.planContext.id,planRevision:human.planContext.revision}:{}),
    ...(human.requirements?{requirementsSha256:canonicalDigest(human.requirements)}:{})};
}
export function resolveHumanGenerationPresentation(text,defaults={}) {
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
export function createGenerationPreparer({workspaceRoot,runs,selectProvider,readCharacterBinding,readCharacterDirectory,readOwner,readContracts,readPresentationDefaults,savePreparation,loadPreparation,now=Date.now}) {
  if(!runs||typeof runs.allocate!=='function'||typeof runs.finish!=='function'||[selectProvider,readOwner,savePreparation,loadPreparation].some(f=>typeof f!=='function'))
    fail('PREPARE_HOST_REQUIRED','Host准备与持久任务服务未接线');
  const root=resolve(workspaceRoot),records=new Map(),tasks=new Map(),outputs=new Map();
  let tail=Promise.resolve(),closed=false;
  function checkOwner(owner,control){control.signal?.throwIfAborted();if(readOwner()?.ownerId!==owner.ownerId)fail('OWNER_CHANGED','当前账户与原请求不同');}
  function receipt(job,jobPath,jobSha256,preparationPath,descriptorSha256,durable,generationDigest) {
    if(typeof durable?.durableJobId!=='string'||!Number.isSafeInteger(durable.revision)||durable.revision<1)fail('PREPARATION_PERSISTENCE_REQUIRED','未取得原持久任务定位');
    return {status:'PREPARED_OFFLINE',...(generationDigest===undefined?{}:{generation_digest:generationDigest}),job_path:jobPath,job_sha256:jobSha256,job_digest:canonicalDigest(job),task_id:job.job_id,version:job.version,
      preparation_path:preparationPath,preparation_sha256:canonicalDigest(job.preparation),descriptor_sha256:descriptorSha256,
      output_dir:rel(root,resolve(dirname(resolve(root,jobPath)),job.output_dir)),locked_dialogue_sha256:job.locked_dialogue?.sha256??null,
      characters:job.characters.filter(c=>c.uses_voice).map(c=>c.character_name),quote_card:projectQuoteCard(job),
      durable_job_id:durable.durableJobId,durable_revision:durable.revision,provider_calls:0,paid_admission:false,requires_native_paid_confirmation:false};
  }
  async function prepare(args,control={}) {
    if(closed)fail('PREPARE_SERVICE_CLOSED','准备服务已关闭');
    const owner=structuredClone(readOwner()),check=()=>checkOwner(owner,control);check();
    if(typeof owner?.ownerId!=='string'||!/^[a-f0-9]{64}$/.test(owner.ownerId))fail('OWNER_CHANGED','缺少当前账户身份');
    const sourceRoot=resolve(control.sourceRoot??root);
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
      return receipt(job,jobPath,file.sha256,args.preparationPath,held.descriptorSha256,held,descriptor.generation_digest);
    }
    const names=args.characterNames??(args.characterName?[args.characterName]:[]);
    if(!Array.isArray(names)||names.some(n=>typeof n!=='string'||!n.trim()))fail('INVALID_CHARACTERS','角色名称格式无效');
    if(typeof args.taskId!=='string'||typeof args.version!=='string')fail('PREPARE_INPUT_INVALID','需要原任务与作品版本');
    const human=control.readHuman?.()??{},key=canonicalDigest([owner.ownerId,args.taskId,args.version]),requestDigest=canonicalDigest(args);
    const prior=tasks.get(key);
    if(prior){
      if(prior.requestDigest!==requestDigest)fail('PREPARE_TASK_EXISTS','原请求已有不同输入，不能覆盖');
      if(prior.humanSourceDigest!==canonicalDigest(generationHumanSource(human)))fail('TASK_SOURCE_CHANGED','TASK_SOURCE_CHANGED: 原准备与当前完整用户要求不一致');
      return prior.receipt;
    }
    let contracts;
    try{contracts=await readContracts?.();}catch(error){if(control.signal?.aborted)throw error;}
    check();const catalog=contracts?.catalog;
    const provider=validateProviderBinding(await selectProvider(args.providerConfigId,args.settings?.model),args.settings?.model,{catalog});check();
    if(control.generationBinding&&!sameProviderRequestBinding(control.generationBinding.providerBinding,provider))fail('PROVIDER_BINDING_DRIFT','所选配置与实际配置不同');
    const caps=seedanceModelCapabilities(provider.model,catalog);
    const settings={model:provider.model,resolution:'720p',ratio:'adaptive',duration_seconds:caps.auto?-1:caps.duration_min,generate_audio:caps.audioGeneration,return_last_frame:false,output_format:'mp4',watermark:false,input_video_ms:0,...args.settings,model:provider.model};
    validateSeedanceSpec(catalog,settings);
    const base=args.basePromptPath===undefined?{value:'',bytes:Buffer.alloc(0),sha256:hash(Buffer.alloc(0))}:readPreparationFile(sourceRoot,args.basePromptPath);
    let sourceDialogue=null;
    if(args.dialoguePath!==undefined){const file=readPreparationFile(sourceRoot,args.dialoguePath);try{sourceDialogue=JSON.parse(file.value);}catch{sourceDialogue=file.value;}}
    const statuses=[];
    for(const name of names){check();if(typeof readCharacterBinding!=='function')fail('CHARACTER_BINDING_UNAVAILABLE','角色读取服务不可用');statuses.push(await readCharacterBinding(name,provider));check();}
    if(control.generationBinding&&statuses.some((status,i)=>status.character_id!==control.generationBinding.characters[i]?.character_id))fail('CHARACTER_DRIFT','实际角色与当前计划所选角色不同');
    const characters=statuses.map(s=>characterFromStatus(s,settings.generate_audio&&Boolean(s.voice)));
    const requirements=human.requirements?.text??human.rawText;
    if(typeof requirements!=='string'||!requirements.trim())fail('TASK_CONTEXT_REQUIRED','缺少实际用户请求正文。');
    const directory=await readCharacterDirectory?.();check();
    if(!Array.isArray(directory?.config?.characters))fail('CHARACTER_STATUS_UNAVAILABLE','无法核对当前用户点名角色。');
    assertHumanGenerationRequirements(requirements,directory.config.characters,characters,settings);
    const humanSource=generationHumanSource(human);
    resolvePresentation(args.presentation);
    const savedPresentation=readPresentationDefaults?await readPresentationDefaults():args.presentation;
    check();
    const presentation=resolveHumanGenerationPresentation(requirements,savedPresentation);
    const identity={schema_version:JOB_V7,job_id:args.taskId,version:args.version,characters};
    const dialogue=compileDialogueV2(sourceDialogue,identity);
    const sourcePrompt='实际用户原始请求（必须完整保留其中的人物、时长、运镜、情节和质量要求）：\n'+requirements+'\n\n据此编写的画面与对白：\n'+base.value;
    const prompt=compilePreparationPrompt(compileSpeakerPromptV6(sourcePrompt,dialogue,identity),null,presentation);
    const allocated=[],allocate=()=>{const p=runs.allocate();allocated.push(p);return p;};
    try{
      const freezeDir=allocate(),output=allocate(),references=(args.references??[]).map((r,i)=>freezeReference(r,sourceRoot,freezeDir,i));
      if(references.some(r=>r.kind==='video'))settings.input_video_ms=references.filter(r=>r.kind==='video').reduce((n,r)=>n+(r.durationSeconds??0)*1000,0);
      const lockedBytes=jsonBytes(dialogue);
      const job={schema_version:JOB_V7,job_id:args.taskId,version:args.version,topic:args.topic??'',provider:'volcengine-ark',provider_binding:provider,
        characters,settings,presentation,...(args.cover===undefined?{}:{cover:structuredClone(args.cover)}),references,prompt:{path:'prompt.txt',sha256:hash(prompt)},locked_dialogue:{path:'locked-dialogue.v2.json',sha256:hash(lockedBytes)},output_dir:rel(freezeDir,output)};
      job.preparation={schema_version:'ark-preparation.v2',job_id:job.job_id,job_version:job.version,owner_id:owner.ownerId,
        input_sha256:canonicalDigest(preparationInputV7(job)),spec_sha256:canonicalDigest(settings),characters_sha256:canonicalDigest(characters),provider_sha256:canonicalDigest(provider),created_at:new Date(now()).toISOString()};
      job.cost=quoteSeedance(catalog,settings,{preparationSha256:canonicalDigest(job.preparation),now:now()});
      if(references.some(r=>r.kind==='video'))job.cost={schema_version:'ark-quote.v1',status:'UNKNOWN',basis:'VIDEO_REFERENCE_ESTIMATE_UNAVAILABLE',estimated_min_units:null,estimated_max_units:null};
      validateJobV6(job,{catalog});check();
      writeNew(resolve(freezeDir,'prompt.txt'),prompt);writeNew(resolve(freezeDir,'locked-dialogue.v2.json'),lockedBytes);
      const jobBytes=jsonBytes(job),jobPath=rel(root,resolve(freezeDir,'job.json'));writeNew(resolve(root,jobPath),jobBytes);
      const descriptor={schema_version:'ark-generation-preparation.v3',session_id:human.sessionId??null,human_source:humanSource,job,job_path:jobPath,freeze_dir:rel(root,freezeDir),files:[{path:rel(root,resolve(freezeDir,'prompt.txt')),sha256:hash(prompt),json:false},{path:rel(root,resolve(freezeDir,'locked-dialogue.v2.json')),sha256:hash(lockedBytes),json:true}],source_inputs:{basePromptPath:args.basePromptPath??null,dialoguePath:args.dialoguePath??null},...(control.generationBinding?{generation_digest:control.generationBinding.generationDigest}:{})};
      const descriptorBytes=jsonBytes(descriptor),preparationPath=rel(root,resolve(freezeDir,'preparation.json'));writeNew(resolve(root,preparationPath),descriptorBytes);
      runs.finish(freezeDir);check();
      const durable=await savePreparation({descriptorPath:preparationPath,descriptorSha256:hash(descriptorBytes),sourceRoot,sessionId:human.sessionId??null,
        jobPath,jobSha256:hash(jobBytes),step:'PREPARED_OFFLINE',snapshot:job.preparation,preparationSha256:canonicalDigest(job.preparation)},check);check();
      const result=receipt(job,jobPath,hash(jobBytes),preparationPath,hash(descriptorBytes),durable,control.generationBinding?.generationDigest);
      records.set(preparationPath,result);tasks.set(key,{requestDigest,humanSourceDigest:canonicalDigest(humanSource),receipt:result});outputs.set(jobPath,output);return result;
    }catch(error){for(const p of allocated){try{runs.finish(p);}catch{}}throw error;}
  }
  const service={
    prepare(args,control={}){const input=structuredClone(args);const result=tail.then(()=>prepare(input,control));tail=result.catch(()=>{});return result;},
    async prepareSettings(input,control={}){let contracts;try{contracts=await readContracts?.();}catch(error){control.signal?.throwIfAborted();}
      const binding=compileGenerationSettings(input,{catalog:contracts?.catalog});
      return {...await service.prepare(binding.args,{...control,generationBinding:binding}),generation_digest:binding.generationDigest};},
    captureRightsPreparation(){fail('RIGHTS_CONFIRMATION_REMOVED','普通生成不需要单独权利确认');},
    async close(){closed=true;await tail;},
    finishOutput(jobPath,result){const output=outputs.get(jobPath);if(output&&['SUCCEEDED','QC_FAILED','FAILED','EXPIRED','CANCELLED'].includes(result?.state)){runs.finish(output);outputs.delete(jobPath);}}
  };return service;
}

