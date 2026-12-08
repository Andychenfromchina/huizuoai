import { createHash } from 'node:crypto';
import { SINGLE_SUBMISSION_RETRY, isSingleSubmissionRetry } from './seedance-queue.mjs';
import { readFileSync } from 'node:fs';
import { canonicalDigest, parseJsonNoDuplicates, validateLocalReferenceImage, containsPositiveSubtitleIntent,
  FORBIDDEN_POSITIVE_SUBTITLE_PHRASES, REQUIRED_TEXT_FREE_PROMPT_MARKERS, TEXT_FREE_PROMPT_TAIL, VIDEO_GENERATION_POLICY_SHA256 } from './executor.js';
import { validateProviderBinding, sameProviderRequestBinding } from './provider-config.js';
import { SEEDANCE_FLASH_MODEL, assertTrustedCatalog, contractError, decimalInteger, exactFields, quoteSeedance, timestamp, validateSeedanceSpec, seedanceModelCapabilities } from './seedance-catalog.js';

export const JOB_V6 = 'ark-human-video-job.v6';
const hex = /^[a-f0-9]{64}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const badText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const secret = /asset:\/\/|authorization\s*:\s*bearer|(?:api|secret)[_-]?key\s*[:=]|\bAKLT[A-Za-z0-9_-]{8,}/i;
const prepKeys = ['schema_version','job_id','job_version','owner_id','owner_generation','input_sha256','spec_sha256','characters_sha256','provider_sha256','catalog_revision','catalog_sha256','policy_sha256','docs_sha256','member_cost_policy_sha256','created_at'];
function digest(value,field) { if (typeof value !== 'string' || !hex.test(value)) contractError('INVALID_DIGEST',field); }
function safeId(value,field) { if (typeof value !== 'string' || !id.test(value)) contractError('INVALID_ID',field); }
function text(value,field,max) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.length > max || badText.test(value) || secret.test(value))
    contractError('INVALID_TEXT',field);
}
function relativePath(value,field,allowParent = false) {
  if (typeof value !== 'string' || value.length > 1024 || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value) || value.startsWith('/')
      || value.split('/').some(p=>!p || p === '.' || p === '..' && !allowParent)) contractError('INVALID_PATH',field);
}
function binding(value,field) { exactFields(value,['path','sha256'],field); relativePath(value.path,field+'.path'); digest(value.sha256,field+'.sha256'); }
export function assertSnapshotClock(value, now, field = 'snapshot.captured_at') {
  if (!Number.isSafeInteger(now)) contractError('INVALID_TIME','now');
  if (timestamp(value,field) > now + 300000) contractError('SNAPSHOT_CLOCK_SKEW',field);
  // Deliberately no age limit. Revision/content/rights checks govern old unchanged snapshots.
}
export function validateCharactersV6(characters) {
  if (!Array.isArray(characters) || characters.length < 1 || characters.length > 2) contractError('INVALID_CHARACTERS','characters');
  const ids = new Set(), names = new Set(), statuses = new Set(), voices = new Set();
  for (const [i,c] of characters.entries()) {
    const field = 'characters['+i+']';
    exactFields(c,['character_id','character_name','catalog_revision','status_path','status_sha256','image','voice','uses_voice'],field);
    safeId(c.character_id,field+'.character_id'); text(c.character_name,field+'.character_name',64);
    if (c.character_name !== c.character_name.normalize('NFKC').trim() || /[\u0000-\u001f\u007f]/.test(c.character_name)
        || ids.has(c.character_id) || names.has(c.character_name.toLocaleLowerCase('zh-CN')) || statuses.has(c.status_path))
      contractError('INVALID_CHARACTERS',field);
    ids.add(c.character_id); names.add(c.character_name.toLocaleLowerCase('zh-CN')); statuses.add(c.status_path);
    digest(c.catalog_revision,field+'.catalog_revision'); digest(c.status_sha256,field+'.status_sha256'); relativePath(c.status_path,field+'.status_path');
    exactFields(c.image,['kind','reference_sha256'],field+'.image');
    if (!['ark_person','local_reference_image'].includes(c.image.kind)) contractError('INVALID_CHARACTERS',field+'.image.kind');
    digest(c.image.reference_sha256,field+'.image.reference_sha256');
    if (typeof c.uses_voice !== 'boolean') contractError('INVALID_CHARACTERS',field+'.uses_voice');
    if (c.uses_voice) {
      exactFields(c.voice,['kind','reference_sha256'],field+'.voice');
      digest(c.voice.reference_sha256,field+'.voice.reference_sha256');
      if (c.voice.kind !== 'ark_video_voice' || voices.has(c.voice.reference_sha256))
        contractError('INVALID_VOICE_BINDING',field+'.voice');
      voices.add(c.voice.reference_sha256);
    } else if (c.voice !== null) contractError('INVALID_VOICE_BINDING',field+'.voice');
  }
  return characters;
}
export function validatePreparation(preparation) {
  if(preparation?.schema_version==='ark-preparation.v2')return validatePreparationV2(preparation);
  exactFields(preparation,prepKeys,'preparation');
  if (preparation.schema_version !== 'ark-preparation.v1' || !/^V[1-9][0-9]{0,3}$/.test(preparation.job_version)
      || !Number.isSafeInteger(preparation.catalog_revision) || preparation.catalog_revision < 1
      || !Number.isSafeInteger(preparation.owner_generation) || preparation.owner_generation < 0)
    contractError('INVALID_PREPARATION','preparation');
  safeId(preparation.job_id,'preparation.job_id'); digest(preparation.owner_id,'preparation.owner_id');
  for (const key of prepKeys.filter(k=>k.endsWith('_sha256'))) digest(preparation[key],'preparation.'+key);
  timestamp(preparation.created_at,'preparation.created_at');
  return preparation;
}
/** current is freshly computed by Host from the same actual inputs and settings, never model supplied. */
export function assertCurrentPreparation(preparation, current) {
  if(preparation?.schema_version==='ark-preparation.v2'){
    validatePreparationV2(preparation);
    for(const key of ['owner_id','input_sha256','spec_sha256','characters_sha256','provider_sha256'])
      if(preparation[key]!==current?.[key])contractError(key==='owner_id'?'OWNER_CHANGED':'PREPARATION_DRIFT','preparation.'+key);
    return canonicalDigest(preparation);
  }
  validatePreparation(preparation);
  const fields = ['owner_id','owner_generation','input_sha256','spec_sha256','characters_sha256','provider_sha256','catalog_revision','catalog_sha256','policy_sha256','docs_sha256','member_cost_policy_sha256'];
  exactFields(current,fields,'current_preparation');
  for (const field of fields) {
    if (current[field] !== preparation[field])
      contractError(field === 'owner_id' || field === 'owner_generation' ? 'OWNER_CHANGED' : 'PREPARATION_DRIFT','preparation.'+field);
  }
  return canonicalDigest(preparation);
}
// v6 is historical read compatibility. New dispatch must use v7 in the original ledger.
export function validateJobV6(job,{catalog,forDispatch=false}={}) {
  if(job?.schema_version===JOB_V7)return validateJobV7(job,{catalog,forDispatch});
  if(forDispatch)contractError('LEGACY_PREPARATION_RECONCILIATION_REQUIRED','schema_version');
  if(job?.schema_version!==JOB_V6||job.provider!=='volcengine-ark')contractError('INVALID_JOB','job');
  safeId(job.job_id,'job_id');
  if(typeof job.version!=='string'||!/^V[1-9][0-9]*$/.test(job.version))contractError('INVALID_JOB','version');
  validateCharactersV6(job.characters);validateSeedanceSpec(catalog,job.settings);
  validateProviderBinding(job.provider_binding,job.settings.model,{catalog});
  binding(job.prompt,'prompt');if(job.locked_dialogue)binding(job.locked_dialogue,'locked_dialogue');
  const p=validatePreparation(job.preparation);
  const expected={job_id:job.job_id,job_version:job.version,
    input_sha256:canonicalDigest({topic:job.topic,prompt:job.prompt,locked_dialogue:job.locked_dialogue,output_dir:job.output_dir}),
    spec_sha256:canonicalDigest(job.settings),characters_sha256:canonicalDigest(job.characters),provider_sha256:canonicalDigest(job.provider_binding)};
  for(const [k,v]of Object.entries(expected))if(p[k]!==v)contractError('PREPARATION_DRIFT','preparation.'+k);
  return job;
}
export function validateDialogueV2(dialogue, job, { scene = '', maxDurationMs }={}) {
  if(job?.schema_version===JOB_V7)return validateNaturalDialogue(dialogue,job);
  exactFields(dialogue,['schema_version','job_id','version','lines'],'locked_dialogue');
  if (dialogue.schema_version !== 'locked-dialogue.v2' || dialogue.job_id !== job.job_id || dialogue.version !== job.version
      || !Array.isArray(dialogue.lines) || dialogue.lines.length < 1 || dialogue.lines.length > 100)
    contractError('LOCKED_DIALOGUE_CONTRACT','locked_dialogue');
  if (!Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1 || typeof scene !== 'string') contractError('LOCKED_DIALOGUE_CONTRACT','dialogue.context');
  const ids = new Set(), texts = new Set(); let previousEnd = 0;
  for (const [i,line] of dialogue.lines.entries()) {
    const field = 'locked_dialogue.lines['+i+']';
    try {
      exactFields(line,['line_id','speaker_id','start_ms','end_ms','expected_text'],field);
      safeId(line.line_id,field+'.line_id');
      if (ids.has(line.line_id)) contractError('DIALOGUE_DUPLICATE_LINE',field+'.line_id');
      const speaker = job.characters.find(c=>c.character_id === line.speaker_id);
      if (!speaker || !speaker.uses_voice) contractError('DIALOGUE_UNKNOWN_SPEAKER',field+'.speaker_id');
      text(line.expected_text,field+'.expected_text',500);
      if (texts.has(line.expected_text)) contractError('DIALOGUE_DUPLICATE_TEXT',field+'.expected_text');
      if (scene.includes(line.expected_text)) contractError('DIALOGUE_SCENE_DUPLICATE',field+'.expected_text');
      if (!Number.isSafeInteger(line.start_ms) || !Number.isSafeInteger(line.end_ms) || line.start_ms < previousEnd
          || line.end_ms <= line.start_ms || line.end_ms > maxDurationMs)
        contractError('DIALOGUE_TIMING_INVALID',field+'.start_ms');
      ids.add(line.line_id); texts.add(line.expected_text); previousEnd = line.end_ms;
    } catch (error) { error.line = i+1; throw error; }
  }
  return dialogue;
}
/** Names are resolved once under Host authority; frozen v2 contains stable IDs only. */
export function compileDialogueV2(source, job, context) {
  if(job?.schema_version===JOB_V7)return compileNaturalDialogue(source,job);
  exactFields(source,['schema_version','job_id','version','lines'],'dialogue');
  if (!['seedance-dialogue-draft.v1','locked-dialogue.v1','locked-dialogue.v2'].includes(source.schema_version)
      || !Array.isArray(source.lines) || !source.lines.length || source.lines.length > 100)
    contractError('LOCKED_DIALOGUE_CONTRACT','dialogue');
  // Source task identity may differ only when Host binds a selected input to its own task.
  safeId(source.job_id,'dialogue.job_id');
  if (!/^V[1-9][0-9]{0,3}$/.test(source.version)) contractError('LOCKED_DIALOGUE_CONTRACT','dialogue.version');
  const lines=source.lines.map((line,i)=>{
    const field='dialogue.lines['+i+']';
    try {
      const selector=source.schema_version==='seedance-dialogue-draft.v1'?'character_name':source.schema_version==='locked-dialogue.v2'?'speaker_id':null;
      exactFields(line,['line_id','start_ms','end_ms','expected_text',...(selector?[selector]:[])],field);
      const role=selector==='character_name'?job.characters.find(c=>c.character_name===line.character_name)
        :selector==='speaker_id'?job.characters.find(c=>c.character_id===line.speaker_id)
        :job.characters.length===1?job.characters[0]:null;
      if (!role) contractError('DIALOGUE_UNKNOWN_SPEAKER',field+'.'+(selector??'speaker_id'));
      return {line_id:line.line_id,speaker_id:role.character_id,start_ms:line.start_ms,end_ms:line.end_ms,expected_text:line.expected_text};
    } catch(error) { error.line=i+1;throw error; }
  });
  return validateDialogueV2({schema_version:'locked-dialogue.v2',job_id:job.job_id,version:job.version,lines},job,context);
}
export function compileSpeakerPromptV6(scene, dialogue, job, maxDurationMs) {
  if(job?.schema_version===JOB_V7)return compileNaturalPrompt(scene,dialogue,job);
  text(scene,'prompt',60000);
  validateDialogueV2(dialogue,job,{scene,maxDurationMs});
  const audio=new Map();let n=0;
  const markers=job.characters.map((c,i)=>'图片'+(i+1)+'定义角色'+c.character_name+'。');
  for(const c of job.characters) if(c.uses_voice) { audio.set(c.character_id,++n);markers.push('音频'+n+'是'+c.character_name+'的参考声音。'); }
  for(const line of dialogue.lines) {
    const i=job.characters.findIndex(c=>c.character_id===line.speaker_id),c=job.characters[i];
    markers.push(line.start_ms+'–'+line.end_ms+'毫秒，图片'+(i+1)+'角色'+c.character_name+'使用音频'+audio.get(c.character_id)+'说：'+line.expected_text);
  }
  return Buffer.from(scene+'\n\n'+markers.join('\n'),'utf8');
}
export function validatePromptV6(prompt,dialogue,job,{catalog}={}) {
  if(job?.schema_version===JOB_V7){if(typeof prompt!=='string'||!prompt.isWellFormed())contractError('INVALID_PROMPT','prompt');if(dialogue)validateNaturalDialogue(dialogue,job);return prompt;}
  const model=validateSeedanceSpec(catalog,job.settings),maxDurationMs=(job.settings.duration_seconds===-1?model.duration_max:job.settings.duration_seconds)*1000;
  const delimiter='\n\n图片1定义角色'+job.characters[0].character_name+'。';
  const start=prompt.indexOf(delimiter);
  if(start<1||job.policy_binding.sha256!==VIDEO_GENERATION_POLICY_SHA256)contractError('PROMPT_DIALOGUE_MISMATCH','prompt');
  const scene=prompt.slice(0,start);
  const expected=compileSpeakerPromptV6(scene,dialogue,job,maxDurationMs).toString('utf8')+'\n\n'+TEXT_FREE_PROMPT_TAIL+'\n';
  if(prompt!==expected||REQUIRED_TEXT_FREE_PROMPT_MARKERS.some(marker=>prompt.split(marker).length!==2)
      ||containsPositiveSubtitleIntent(prompt,FORBIDDEN_POSITIVE_SUBTITLE_PHRASES))
    contractError('PROMPT_DIALOGUE_MISMATCH','prompt');
  return prompt;
}
/** Pure payload adapter. Host must resolve these private bindings and revalidate authority around every await. */
export function buildArkPayloadV6({job,providerBinding,prompt,lockedDialogueBytes,bindings,localImages=new Map(),...validation}) {
  if(job?.schema_version===JOB_V7)return buildOrdinaryPayload({job,providerBinding,prompt,lockedDialogueBytes,bindings,localImages,...validation});
  validateJobV6(job,validation);
  validateProviderBinding(providerBinding,job.settings.model,{catalog:validation.catalog});
  if(!sameProviderRequestBinding(providerBinding,job.provider_binding))contractError('PROVIDER_BINDING_DRIFT','provider_binding');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  if(typeof prompt!=='string'||hash(Buffer.from(prompt,'utf8'))!==job.prompt.sha256)
    contractError('PREPARATION_DRIFT','prompt.sha256');
  if(!Buffer.isBuffer(lockedDialogueBytes)||hash(lockedDialogueBytes)!==job.locked_dialogue.sha256)
    contractError('PREPARATION_DRIFT','locked_dialogue.sha256');
  const model=validateSeedanceSpec(validation.catalog,job.settings);
  const dialogue=parseJsonNoDuplicates(new TextDecoder('utf-8',{fatal:true}).decode(lockedDialogueBytes),'locked_dialogue');
  validatePromptV6(prompt,dialogue,job,validation);
  if(!Array.isArray(bindings)||bindings.length!==job.characters.length||!(localImages instanceof Map))
    contractError('INVALID_BINDING','bindings');
  const images=[],voices=[];
  for(const [i,c] of job.characters.entries()){
    const bound=bindings[i];
    if(!bound||bound.characterId!==c.character_id||bound.characterName!==c.character_name||bound.catalogRevision!==c.catalog_revision)
      contractError('CHARACTER_DRIFT','bindings['+i+']');
    let url;
    if(c.image.kind==='local_reference_image'){
      const image=validateLocalReferenceImage(localImages.get(c.character_id),c.character_name,c.catalog_revision);
      if(image.sha256!==c.image.reference_sha256)contractError('CHARACTER_DRIFT','characters['+i+'].image');
      url='data:'+image.mimeType+';base64,'+image.bytes.toString('base64');
    }else{
      if(typeof bound.personAssetId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(bound.personAssetId)
          ||hash(bound.personAssetId)!==c.image.reference_sha256)contractError('CHARACTER_DRIFT','characters['+i+'].image');
      url='asset://'+bound.personAssetId;
    }
    images.push({type:'image_url',image_url:{url},role:model.payload_fixed.image_role});
    if(c.uses_voice){
      if(typeof bound.voiceAssetId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(bound.voiceAssetId)
          ||hash(bound.voiceAssetId)!==c.voice.reference_sha256)contractError('INVALID_VOICE_BINDING','characters['+i+'].voice');
      voices.push({type:'audio_url',audio_url:{url:'asset://'+bound.voiceAssetId},role:model.payload_fixed.audio_role});
    }
  }
  if([...localImages.keys()].some(id=>!job.characters.some(c=>c.character_id===id&&c.image.kind==='local_reference_image')))
    contractError('INVALID_BINDING','localImages');
  return {model:providerBinding.endpointId??job.settings.model,content:[{type:'text',text:prompt},...images,...voices],
    resolution:job.settings.resolution,ratio:job.settings.ratio,duration:job.settings.duration_seconds,
    generate_audio:job.settings.generate_audio,return_last_frame:job.settings.return_last_frame,watermark:model.payload_fixed.watermark,
    ...(model.payload_fixed.omni_reference_task_type===null?{}:{omni_reference_task_type:model.payload_fixed.omni_reference_task_type})};
}
/** Explicit allowlist for Host -> UI; no provider IDs, credential refs, raw assets, paths or input text. */
// R69 / UR-12 (C §1): every quote card is informational; nothing waits for a payment confirmation.
export function projectQuoteCard(job, { providerDisplayName='火山方舟' }={}) {
  text(providerDisplayName,'providerDisplayName',64);
  if (/[\r\n]/.test(providerDisplayName)) contractError('INVALID_TEXT','providerDisplayName');
  return ordinaryQuoteCard(job,providerDisplayName);
}


// Ordinary v7 generation; legacy validation above is read compatibility only.
export const JOB_V7='ark-human-video-job.v7';
export function resolvePresentation(value={}) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['modelSubtitles','titleCards','localSubtitles','localCover'].includes(k))
      ||Object.values(value).some(v=>typeof v!=='boolean'))contractError('INVALID_PRESENTATION','presentation');
  return {modelSubtitles:false,titleCards:false,localSubtitles:value.modelSubtitles===true?false:true,localCover:true,...value};
}
/** Same frozen job selects postprocessing at pre-dispatch and delivery. */
export function generationPostprocessSpec(job, lines=[], {durationSeconds=job.settings?.duration_seconds,followup=false}={}) {
  const presentation=resolvePresentation(followup?{...job.presentation,localSubtitles:true,localCover:true}:job.presentation);
  lines=lines.filter(line=>typeof line.expected_text==='string'&&line.expected_text.trim());
  let previous=0;
  const timed=lines.length>0&&lines.every(line=>{
    const valid=Number.isFinite(line.start_ms)&&Number.isFinite(line.end_ms)&&line.start_ms>=previous&&line.end_ms>line.start_ms
      &&line.end_ms<=durationSeconds*1000&&!/[\u0000-\u001f\u007f]/u.test(line.expected_text);
    previous=line.end_ms;return valid;
  });
  const subtitle=presentation.localSubtitles?lines.length?(job.settings.generate_audio?'REQUESTED':'NO_AUDIO_SOURCE'):'NO_DIALOGUE':'DISABLED';
  // Only cues actually emitted in request.content can replace local ASR.
  const subtitleCues=subtitle==='REQUESTED'&&timed?lines.map(line=>({text:line.expected_text,start:line.start_ms/1000,end:line.end_ms/1000})):undefined;
  const ratio=job.settings.ratio,cover=job.cover??{};
  const targets=[...(subtitle==='REQUESTED'?[{kind:'subtitle',...(['16:9','9:16','1:1','4:3','3:4','21:9'].includes(ratio)?{ratio}:{})}]:[]),
    ...(presentation.localCover?(followup?['horizontal','vertical'].map(orientation=>({platform:'douyin',orientation})):cover.targets??[{platform:'douyin',orientation:'vertical'}])
      .map(target=>({kind:'cover',...target})):[])];
  const needsCoverAnalysis=presentation.localCover&&(cover.title===undefined||cover.subtitle===undefined||cover.frameSeconds===undefined);
  if(needsCoverAnalysis)targets.unshift({kind:'editing'});
  // A copy-only delivery uses the existing render/writer path with its source retained.
  if(job.platformCopy!==undefined&&!targets.length)targets.push({kind:'editing'});
  return {presentation,subtitle,subtitleCues,timed,targets,needsCoverAnalysis};
}
export function preparationInputV7(job) {
  if(job.platformCopy!==undefined){
    const copies=job.platformCopy;
    if(!copies||typeof copies!=='object'||Array.isArray(copies)||!Object.keys(copies).length
      ||Object.keys(copies).some(p=>!['douyin','wechat_channels','kuaishou'].includes(p)))contractError('PLATFORM_COPY_INVALID','platformCopy');
    for(const [platform,fields]of Object.entries(copies)){
      if(!fields||typeof fields!=='object'||Array.isArray(fields)
        ||Object.keys(fields).some(k=>!(platform==='douyin'?['title','description','lead']:['title','description']).includes(k)))contractError('PLATFORM_COPY_INVALID','platformCopy.'+platform);
      for(const key of ['title','description',...(fields.lead===undefined?[]:['lead'])]){
        const value=fields[key];
        if(typeof value!=='string'||!value.trim()||value.length>(key==='description'?16000:4096)
          ||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)||key!=='description'&&/[\r\n]/u.test(value))contractError('PLATFORM_COPY_INVALID','platformCopy.'+platform+'.'+key);
      }
    }
  }
  if(job.cover!==undefined){
    const c=job.cover;
    if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).some(k=>!['title','subtitle','frameSeconds','targets'].includes(k)))contractError('INVALID_COVER','cover');
    // Frozen from the verified human request by preparation; the model tool schema has no such field.
    if(c.targets!==undefined&&(!Array.isArray(c.targets)||!c.targets.length||c.targets.some(t=>!t||typeof t!=='object'||Object.keys(t).join()!=='platform,orientation'
      ||!['douyin','wechat_channels','kuaishou'].includes(t.platform)||!['vertical','horizontal'].includes(t.orientation))
      ||new Set(c.targets.map(t=>t.platform+'/'+t.orientation)).size!==c.targets.length))contractError('INVALID_COVER','cover.targets');
    for(const key of ['title','subtitle'])if(c[key]!==undefined&&(typeof c[key]!=='string'||!c[key].trim()||c[key].length>10000||/[\u0000-\u001f\u007f]/u.test(c[key])))contractError('INVALID_COVER','cover.'+key);
    if(c.frameSeconds!==undefined&&(!Number.isFinite(c.frameSeconds)||c.frameSeconds<0))contractError('INVALID_COVER','cover.frameSeconds');
  }
  return {topic:job.topic??'',prompt:job.prompt,locked_dialogue:job.locked_dialogue??null,output_dir:job.output_dir,
    presentation:job.presentation??{},references:job.references??[],...(job.cover===undefined?{}:{cover:job.cover}),
    ...(job.platformCopy===undefined?{}:{platformCopy:job.platformCopy}),
    // Preserve pre-policy historical identities; new preparation binds the actual policy bytes.
    ...(job.retry===undefined?{}:{retry:job.retry}),
    // R69 (chat E §2.4): the frozen fitting is part of the identity; a legacy job has no key and keeps its digest.
    ...(job.media_fit===undefined?{}:{media_fit:job.media_fit}),
    // R69 (chat C §3.2): the plan's prompt, cover and presentation fits are part of the identity too.
    ...(job.plan_fit===undefined?{}:{plan_fit:planFitRecord(job.plan_fit)})};
}
const PLAN_FIT_SUBJECTS=['prompt','cover.title','presentation.modelSubtitles','presentation.titleCards'];
function planFitRecord(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||value.schema_version!=='ark-plan-fit.v1'||Object.keys(value).length!==2
    ||!Array.isArray(value.adaptations)||!value.adaptations.length||value.adaptations.length>8
    ||value.adaptations.some(a=>!a||typeof a!=='object'||Object.keys(a).sort().join()!=='from,kind,reasons,subject,to'||!PLAN_FIT_SUBJECTS.includes(a.subject)
      ||!Array.isArray(a.reasons)||!a.reasons.length||a.reasons.some(r=>typeof r!=='string'||!/^[A-Z][A-Z0-9_]{2,63}$/.test(r))
      ||![a.from,a.to].every(v=>typeof v==='string'&&v.length<=10000)))contractError('INVALID_PLAN_FIT','plan_fit');
  return value;
}
function validatePreparationV2(p) {
  if(!p||p.schema_version!=='ark-preparation.v2'||typeof p.job_version!=='string'||!p.job_version)contractError('INVALID_PREPARATION','preparation');
  safeId(p.job_id,'preparation.job_id');digest(p.owner_id,'preparation.owner_id');
  for(const key of ['input_sha256','spec_sha256','characters_sha256','provider_sha256'])digest(p[key],'preparation.'+key);
  timestamp(p.created_at,'preparation.created_at');return p;
}
export function validateCharactersV7(characters) {
  if(!Array.isArray(characters))contractError('INVALID_CHARACTERS','characters');
  const ids=new Set();
  for(const c of characters){
    safeId(c.character_id,'character_id');
    if(ids.has(c.character_id))contractError('INVALID_CHARACTERS','character_id');
    ids.add(c.character_id);
    if(typeof c.character_name!=='string'||!c.character_name.trim()||typeof c.uses_voice!=='boolean')contractError('INVALID_CHARACTERS','characters');
    if(c.image!==null){if(!['ark_person','local_reference_image'].includes(c.image?.kind))contractError('INVALID_CHARACTERS','image.kind');digest(c.image.reference_sha256,'image.reference_sha256');}
    if(c.uses_voice){if(c.voice?.kind!=='ark_video_voice')contractError('INVALID_VOICE_BINDING','voice');digest(c.voice.reference_sha256,'voice.reference_sha256');}
    if(!c.image&&!c.uses_voice)contractError('CHARACTER_NOT_READY','characters');
  }
  return characters;
}
function validateJobV7(job,{catalog,forDispatch=false}={}) {
  // Existing jobs stay readable/collectable; every new Create requires the frozen single-attempt policy.
  if((forDispatch||job.retry!==undefined)&&!isSingleSubmissionRetry(job.retry))contractError('RETRY_POLICY','retry');
  safeId(job.job_id,'job_id');
  if(typeof job.version!=='string'||!/^V[1-9][0-9]*$/.test(job.version)||job.provider!=='volcengine-ark')contractError('INVALID_JOB','job');
  if(typeof job.output_dir!=='string'||!job.output_dir||job.output_dir.includes('\0'))contractError('INVALID_PATH','output_dir');
  binding(job.prompt,'prompt');if(job.locked_dialogue)binding(job.locked_dialogue,'locked_dialogue');
  validateCharactersV7(job.characters);validateSeedanceSpec(catalog,job.settings);
  validateProviderBinding(job.provider_binding,job.settings.model,{catalog});
  resolvePresentation(job.presentation);const p=validatePreparationV2(job.preparation);
  const expected={job_id:job.job_id,job_version:job.version,input_sha256:canonicalDigest(preparationInputV7(job)),
    spec_sha256:canonicalDigest(job.settings),characters_sha256:canonicalDigest(job.characters),provider_sha256:canonicalDigest(job.provider_binding)};
  for(const [key,value]of Object.entries(expected))if(p[key]!==value)contractError('PREPARATION_DRIFT','preparation.'+key);
  if(job.references!==undefined&&!Array.isArray(job.references))contractError('INVALID_REFERENCE','references');
  if(job.settings.model===SEEDANCE_FLASH_MODEL){
    const refs=job.references??[], content=[];
    const voices=job.characters.filter(c=>c.uses_voice&&job.settings.generate_audio);
    for(const c of job.characters)if(c.image)content.push({type:'image_url',role:'reference_image'});
    for(const c of voices)content.push({type:'audio_url',role:'reference_audio'});
    for(const r of refs){
      if(!r||!['audio','image','video'].includes(r.kind))contractError('INVALID_REFERENCE','reference.kind');
      if(r.path!==undefined&&r.kind==='video')contractError('REFERENCE_UPLOAD_UNIMPLEMENTED','reference.video');
      const role=r.role??'reference_'+r.kind;
      if(role!=='reference_'+r.kind&&!(r.kind==='image'&&['first_frame','last_frame'].includes(role)))contractError('API_PARAMETER_UNSUPPORTED','reference.role');
      content.push({type:r.kind+'_url',role});
    }
    // The prompt and current account's character audio are read from their bound bytes at dispatch.
    validateContent(content,job.settings,seedanceModelCapabilities(job.settings.model,catalog),refs,{pendingVoices:voices.length,prepared:true});
  }
  return job;
}
function validDialogueText(value){return typeof value==='string'&&value.isWellFormed()&&!badText.test(value);}
function validateNaturalDialogue(d,job) {
  if(d?.schema_version!=='locked-dialogue.v2'||d.job_id!==job.job_id||d.version!==job.version||!Array.isArray(d.lines))
    contractError('LOCKED_DIALOGUE_CONTRACT','dialogue');
  for(const line of d.lines){
    if(!validDialogueText(line.expected_text))contractError('INVALID_TEXT','dialogue.expected_text');
    if(line.speaker_name!==undefined&&!validDialogueText(line.speaker_name))contractError('INVALID_TEXT','dialogue.speaker_name');
    if(line.speaker_id!==undefined&&line.speaker_id!==null&&!job.characters.some(c=>c.character_id===line.speaker_id))
      contractError('DIALOGUE_UNKNOWN_SPEAKER','dialogue.speaker_id');
    for(const k of ['start_ms','end_ms'])if(line[k]!==undefined&&(!Number.isFinite(line[k])||line[k]<0))contractError('DIALOGUE_TIMING_INVALID',k);
    if(line.start_ms!==undefined&&line.end_ms!==undefined&&line.end_ms<line.start_ms)contractError('DIALOGUE_TIMING_INVALID','end_ms');
  }return d;
}
function compileNaturalDialogue(source,job) {
  if(source==null)source={lines:[]};
  if(typeof source==='string')source={lines:source.split(/\r\n|\n|\r/u).map(expected_text=>({expected_text}))};
  if(!Array.isArray(source.lines))contractError('LOCKED_DIALOGUE_CONTRACT','dialogue.lines');
  const key=name=>name?.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
  const selectedRole=(label,field)=>{
    if(!validDialogueText(label))contractError('INVALID_TEXT',field);
    const ids=job.characters.filter(c=>c.character_id===label);
    const matches=ids.length?ids:job.characters.filter(c=>key(label)===key(c.character_name)||(c.aliases??[]).some(a=>key(a)===key(label)));
    if(matches.length>1)contractError('DIALOGUE_AMBIGUOUS_SPEAKER',field);
    return matches[0];
  };
  const lines=source.lines.map((line,i)=>{
    if(!line||typeof line!=='object'||Array.isArray(line))contractError('LOCKED_DIALOGUE_CONTRACT','dialogue.lines['+i+']');
    const field='dialogue.lines['+i+'].speaker',named=line.character_name??line.characterName??line.speaker_name;
    let role=named===undefined?undefined:selectedRole(named,field),expectedText=line.expected_text??line.text??'';
    if(!validDialogueText(expectedText))contractError('INVALID_TEXT','dialogue.lines['+i+'].expected_text');
    const hasId=line.speaker_id!==undefined&&line.speaker_id!==null;
    if(hasId){
      const selected=job.characters.find(c=>c.character_id===line.speaker_id);
      if(!selected)contractError('DIALOGUE_UNKNOWN_SPEAKER',field);
      if(role&&role.character_id!==selected.character_id)contractError('DIALOGUE_AMBIGUOUS_SPEAKER',field);
      role=selected;
    }else if(named===undefined){
      const separator=expectedText.search(/[:：]/u);
      if(separator>0){
        role=selectedRole(expectedText.slice(0,separator),field);
        if(role)expectedText=expectedText.slice(separator+1);
      }
    }
    // Unknown natural speaker labels remain literal text; never bind them to someone else's private voice.
    const result={line_id:line.line_id??'line-'+(i+1),expected_text:expectedText,
      ...(role?{speaker_id:role.character_id}:named?{speaker_name:named}:line.speaker_id?{speaker_id:line.speaker_id}:{})};
    for(const k of ['start_ms','end_ms'])if(line[k]!==undefined)result[k]=line[k];
    return result;
  });
  return validateNaturalDialogue({schema_version:'locked-dialogue.v2',job_id:job.job_id,version:job.version,lines},job);
}
function compileNaturalPrompt(scene,dialogue,job) {
  if(!validDialogueText(scene))contractError('INVALID_PROMPT','prompt');
  validateNaturalDialogue(dialogue,job);
  const markers=[];let imageNo=0,audioNo=0;
  for(const c of job.characters){if(c.image)markers.push('图片'+(++imageNo)+'为'+c.character_name+'的形象参考。');if(c.uses_voice)markers.push('音频'+(++audioNo)+'为'+c.character_name+'的声音参考。');}
  for(const line of dialogue.lines){
    const name=job.characters.find(c=>c.character_id===line.speaker_id)?.character_name??line.speaker_name;
    const time=[line.start_ms===undefined?'':line.start_ms+'ms起',line.end_ms===undefined?'':line.end_ms+'ms止'].filter(Boolean).join('，');
    markers.push((time?time+'，':'')+(name?name+'：':'')+line.expected_text);
  }
  return Buffer.from([scene,...markers].join('\n'),'utf8');
}
function referenceContent(ref) {
  if(!ref||!['image','video','audio'].includes(ref.kind))contractError('INVALID_REFERENCE','reference.kind');
  let url=ref.url;
  if(ref.path!==undefined){
    if(ref.kind==='video')contractError('REFERENCE_UPLOAD_UNIMPLEMENTED','reference.video');
    if(typeof ref.path!=='string'||ref.url!==undefined)contractError('INVALID_REFERENCE','reference.path');
    const bytes=readFileSync(ref.path);
    if(createHash('sha256').update(bytes).digest('hex')!==ref.sha256)contractError('REFERENCE_CHANGED','reference.sha256');
    if(typeof ref.mimeType!=='string'||!ref.mimeType.startsWith(ref.kind+'/'))contractError('INVALID_REFERENCE','reference.mimeType');
    url='data:'+ref.mimeType+';base64,'+bytes.toString('base64');
  }
  if(typeof url!=='string')contractError('INVALID_REFERENCE','reference.url');
  if(url.startsWith('asset://')&&!/^asset:\/\/[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(url))contractError('INVALID_REFERENCE','reference.asset');
  if(url.startsWith('data:')&&!new RegExp('^data:'+ref.kind+'/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]*={0,2}$').test(url))contractError('API_REFERENCE_FORMAT','reference.data');
  if(ref.kind==='video'&&url.startsWith('data:'))contractError('API_REFERENCE_FORMAT','reference.video_url');
  if(!url.startsWith('asset://')&&!url.startsWith('data:')){
    let u;try{u=new URL(url);}catch{contractError('INVALID_REFERENCE','reference.url');}
    if(u.protocol!=='https:'||u.username||u.password)contractError('INVALID_REFERENCE','reference.url');
  }
  const type=ref.kind+'_url',role=ref.role??'reference_'+ref.kind;
  const roles=ref.kind==='image'?['reference_image','first_frame','last_frame']:['reference_'+ref.kind];
  if(!roles.includes(role))contractError('API_PARAMETER_UNSUPPORTED','reference.role');
  return {type,[type]:{url},role};
}
function validateContent(content,spec,caps,refs,{pendingVoices=0,prepared=false}={}) {
  const count=kind=>content.filter(x=>x.type===kind+'_url').length;
  const image=count('image'),video=count('video'),audio=count('audio');
  if(image>caps.images||video>caps.videos||audio>caps.audios||image+video+audio>caps.total)contractError('API_REFERENCE_LIMIT','content');
  const frames=content.filter(x=>['first_frame','last_frame'].includes(x.role));
  if(frames.length&&(video||audio||content.some(x=>x.role==='reference_image')||frames.filter(x=>x.role==='first_frame').length!==1||frames.filter(x=>x.role==='last_frame').length>1))
    contractError('API_PARAMETER_UNSUPPORTED','content.frame_roles');
  if(spec.model===SEEDANCE_FLASH_MODEL&&frames.length&&spec.omni_reference_task_type!==undefined&&spec.omni_reference_task_type!=='auto')
    contractError('API_PARAMETER_UNSUPPORTED','content.frame_roles');
  if(/^doubao-seedance-1-0/.test(spec.model)&&content.some(x=>x.role==='reference_image'))contractError('API_PARAMETER_UNSUPPORTED','content.reference_image');
  if(/^doubao-seedance-2-0/.test(spec.model)&&audio>0&&!video&&!image)contractError('API_PARAMETER_UNSUPPORTED','content.audio_only');
  if(/^doubao-seedance-2-5/.test(spec.model)&&frames.length&&spec.ratio!=='adaptive')contractError('API_PARAMETER_UNSUPPORTED','settings.ratio');
  if(['edit','extend'].includes(spec.omni_reference_task_type)&&!video)contractError('API_PARAMETER_UNSUPPORTED','content.reference_video');
  for(const kind of ['video','audio']){
    const durations=refs.filter(r=>r.kind===kind&&r.durationSeconds!==undefined).map(r=>r.durationSeconds);
    if(spec.model===SEEDANCE_FLASH_MODEL&&durations.length!==count(kind)-(kind==='audio'?pendingVoices:0))contractError('REFERENCE_DURATION_UNVERIFIED','reference.durationSeconds');
    const limit=caps.duration_max,min=kind==='video'&&spec.omni_reference_task_type==='edit'?4:2;
    const total=durations.reduce((a,b)=>a+b,0);
    // Sample-derived fractional seconds can round a sum at the exact limit upward.
    if(durations.some(n=>!Number.isFinite(n)||n<min||n>limit)||total-limit>Number.EPSILON*limit*durations.length)
      contractError('API_PARAMETER_UNSUPPORTED','reference.durationSeconds');
  }
  if(!prepared&&!content.some(c=>c.type!=='text'||c.text.trim()))contractError('INVALID_PROMPT','content');
}
function buildOrdinaryPayload({job,providerBinding,prompt,lockedDialogueBytes,bindings=[],localImages=new Map(),catalog}) {
  validateJobV7(job,{catalog});validateProviderBinding(providerBinding,job.settings.model,{catalog});
  if(!sameProviderRequestBinding(providerBinding,job.provider_binding))contractError('PROVIDER_BINDING_DRIFT','provider_binding');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  if(typeof prompt!=='string'||hash(Buffer.from(prompt))!==job.prompt.sha256)contractError('PREPARATION_DRIFT','prompt.sha256');
  if(job.locked_dialogue){
    if(!Buffer.isBuffer(lockedDialogueBytes)||hash(lockedDialogueBytes)!==job.locked_dialogue.sha256)contractError('PREPARATION_DRIFT','locked_dialogue.sha256');
    validateNaturalDialogue(parseJsonNoDuplicates(lockedDialogueBytes.toString('utf8'),'dialogue'),job);
  }
  if(!Array.isArray(bindings)||bindings.length!==job.characters.length)contractError('INVALID_BINDING','bindings');
  const images=[],voices=[],voiceDurations=[];
  for(const c of job.characters){
    const b=bindings.find(x=>x.characterId===c.character_id);
    if(!b)contractError('CHARACTER_DRIFT','bindings');
    if(c.image){
      let url;
      if(c.image.kind==='local_reference_image'){
        const f=localImages.get(c.character_id);
        if(!Buffer.isBuffer(f?.bytes)||hash(f.bytes)!==c.image.reference_sha256)contractError('CHARACTER_DRIFT','image');
        url='data:'+f.mimeType+';base64,'+f.bytes.toString('base64');
      }else{
        if(typeof b.personAssetId!=='string'||hash(b.personAssetId)!==c.image.reference_sha256)contractError('CHARACTER_DRIFT','image');
        url='asset://'+b.personAssetId;
      }
      images.push({type:'image_url',image_url:{url},role:'reference_image'});
    }
    if(c.uses_voice&&job.settings.generate_audio){
      if(typeof b.voiceAssetId!=='string'||hash(b.voiceAssetId)!==c.voice.reference_sha256)contractError('INVALID_VOICE_BINDING','voice');
      let url='asset://'+b.voiceAssetId,duration=b.voiceDurationSeconds;
      if(b.voiceReference!==undefined){
        const r=b.voiceReference;
        if(!r||r.assetId!==b.voiceAssetId||!Buffer.isBuffer(r.bytes)||!r.bytes.length||r.bytes.length>15*1024*1024
          ||hash(r.bytes)!==r.sha256||!Number.isFinite(r.durationSeconds)
          ||!['audio/mpeg','audio/mp3','audio/wav'].includes(r.mimeType))contractError('INVALID_VOICE_BINDING','voice.reference');
        url='data:'+(r.mimeType==='audio/mpeg'?'audio/mp3':r.mimeType)+';base64,'+r.bytes.toString('base64');
        duration=r.durationSeconds;
      }
      voices.push({type:'audio_url',audio_url:{url},role:'reference_audio'});
      if(duration!==undefined)voiceDurations.push({kind:'audio',durationSeconds:duration});
    }
  }
  const refs=job.references??[],content=[...(prompt.trim()?[{type:'text',text:prompt}]:[]),...images,...voices,...refs.map(referenceContent)];
  const caps=seedanceModelCapabilities(job.settings.model,catalog);validateContent(content,job.settings,caps,[...refs,...voiceDurations]);
  const s=job.settings,payload={model:providerBinding.endpointId??s.model,content,resolution:s.resolution,ratio:s.ratio,duration:s.duration_seconds,
    generate_audio:s.generate_audio,return_last_frame:s.return_last_frame,watermark:s.watermark};
  if(!caps.audioGeneration)delete payload.generate_audio;
  if(caps.formats.includes('mov'))payload.output_format=s.output_format;
  const hasReferences=content.some(item=>item.role?.startsWith('reference_'));
  const type=s.omni_reference_task_type??(s.model===SEEDANCE_FLASH_MODEL&&hasReferences?'reference':undefined);
  if(type!==undefined)payload.omni_reference_task_type=type;
  if(Buffer.byteLength(JSON.stringify(payload))>64*1024*1024)contractError('API_REQUEST_TOO_LARGE','payload');
  return payload;
}
function ordinaryQuoteCard(job,displayName) {
  const known=job.cost?.estimated_min_units!=null&&job.cost?.estimated_max_units!=null;
  return Object.freeze({schemaVersion:1,kind:'seedance_quote',jobId:job.job_id,jobVersion:job.version,
    model:job.settings.model,provider:{displayName},spec:{resolution:job.settings.resolution,ratio:job.settings.ratio,durationSeconds:job.settings.duration_seconds,generateAudio:job.settings.generate_audio},
    characters:job.characters.map(c=>({name:c.character_name,usesVoice:c.uses_voice})),
    estimate:{currency:'CNY',scale:1000000,minUnits:known?job.cost.estimated_min_units:null,maxUnits:known?job.cost.estimated_max_units:null,basis:known?'ESTIMATE_ONLY':'UNKNOWN'},
    expiresAt:job.cost?.expires_at??null,requiresNativePaidConfirmation:false,providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
}

/** Data conversion only. T1 must establish NOT_SENT in the original ledger before replacing its frozen inputs.
 * No new durable ID, request, approval, submission, or inferred non-submission is created here. */
export function adaptUnsubmittedJobV7({job,prompt,lockedDialogueBytes,ownerId,characters=job.characters,providerBinding=job.provider_binding,presentation}) {
  if(!/^ark-human-video-job\.v[2-6]$/.test(job?.schema_version))contractError('INVALID_JOB','legacy.schema_version');
  if(job.preparation?.owner_id&&job.preparation.owner_id!==ownerId)contractError('OWNER_CHANGED','preparation.owner_id');
  if(typeof ownerId!=='string'||!hex.test(ownerId))contractError('OWNER_CHANGED','owner_id');
  if(job.provider_binding&&!sameProviderRequestBinding(job.provider_binding,providerBinding))contractError('PROVIDER_BINDING_DRIFT','provider_binding');
  if(createHash('sha256').update(prompt).digest('hex')!==job.prompt.sha256)contractError('PREPARATION_DRIFT','prompt.sha256');
  if(job.locked_dialogue&&(!Buffer.isBuffer(lockedDialogueBytes)||createHash('sha256').update(lockedDialogueBytes).digest('hex')!==job.locked_dialogue.sha256))
    contractError('PREPARATION_DRIFT','locked_dialogue.sha256');
  if(prompt.endsWith('\n\n'+TEXT_FREE_PROMPT_TAIL+'\n'))prompt=prompt.slice(0,-('\n\n'+TEXT_FREE_PROMPT_TAIL+'\n').length);
  const converted={schema_version:JOB_V7,job_id:job.job_id,version:job.version,topic:job.topic??'',provider:'volcengine-ark',
    provider_binding:structuredClone(providerBinding),settings:structuredClone(job.settings),characters:structuredClone(characters??[]),
    retry:{...SINGLE_SUBMISSION_RETRY},
    output_dir:job.output_dir,presentation:resolvePresentation(presentation),references:structuredClone(job.references??[]),
    prompt:{...job.prompt,sha256:createHash('sha256').update(prompt).digest('hex')}};
  const dialogue=compileNaturalDialogue(lockedDialogueBytes?parseJsonNoDuplicates(lockedDialogueBytes.toString('utf8'),'legacy.dialogue'):null,converted);
  const dialogueBytes=Buffer.from(JSON.stringify(dialogue,null,2)+'\n');
  converted.locked_dialogue={path:job.locked_dialogue?.path??'locked-dialogue.v2.json',sha256:createHash('sha256').update(dialogueBytes).digest('hex')};
  converted.preparation={schema_version:'ark-preparation.v2',job_id:converted.job_id,job_version:converted.version,owner_id:ownerId,
    input_sha256:canonicalDigest(preparationInputV7(converted)),spec_sha256:canonicalDigest(converted.settings),characters_sha256:canonicalDigest(converted.characters),
    provider_sha256:canonicalDigest(converted.provider_binding),created_at:job.preparation?.created_at??new Date().toISOString()};
  if(job.cost)converted.cost=structuredClone(job.cost);
  validateJobV7(converted,{forDispatch:true});return {job:converted,prompt,lockedDialogueBytes:dialogueBytes};
}
