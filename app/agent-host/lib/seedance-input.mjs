// Ordinary draft input: no dialogue, timing or role-count admission policy.
const reject=(code,field,message,line)=>{throw Object.assign(new Error(message),{code,field,expected:message,retryable:true,...(line===undefined?{}:{line})});};
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const validText=value=>typeof value==='string'&&value.isWellFormed()&&!control.test(value);
export function seedanceCharacters(value,{directoryRead=false}={}) {
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.some(x=>!validText(x)||!x.trim()))reject('SEEDANCE_CHARACTERS_INVALID','characters','角色须为名称数组；可省略以制作无固定角色的视频。');
  return value.map(x=>x.normalize('NFKC').trim());
}
export function seedanceSelection(args) {
  const selection={characterNames:seedanceCharacters(args.characters)};
  if (Object.hasOwn(args,'count')) {
    if(!Number.isSafeInteger(args.count)||args.count<1||args.count>8)reject('SEEDANCE_SELECTION_INVALID','count','生成数量须为1到8的整数。');
    selection.count=args.count;
  }
  if(Object.hasOwn(args,'duration_seconds')){
    // R69 / UR-15 (C §3.6): type errors only. A fractional or out-of-range number (7.5, 40) is fitted by the plan
    // (whole seconds, the model's range), never refused here.
    if(typeof args.duration_seconds!=='number'||!Number.isFinite(args.duration_seconds))
      reject('SEEDANCE_DURATION_INVALID','duration_seconds','时长须为秒数或 -1 自动选择；超出模型范围时按模型范围调整。');
    selection.durationSeconds=args.duration_seconds;
  }
  for(const key of ['model','resolution','ratio'])if(Object.hasOwn(args,key)){
    if(!validText(args[key])||!args[key].trim())reject('SEEDANCE_SELECTION_INVALID',key,'需要有效的 '+key+'。');
    selection[key]=args[key];
  }
  for(const [key,target]of [['generate_audio','generateAudio'],['watermark','watermark'],['return_last_frame','returnLastFrame']])
    if(Object.hasOwn(args,key)){if(typeof args[key]!=='boolean')reject('SEEDANCE_SELECTION_INVALID',key,'须为布尔值。');selection[target]=args[key];}
  for(const [key,target]of [['presentation','presentation'],['references','references'],['task_type','taskType'],['output_format','format']])
    if(Object.hasOwn(args,key))selection[target]=structuredClone(args[key]);
  return selection;
}
export function compileSeedanceInput(args,taskId) {
  seedanceSelection(args);
  const version=args.version??'V1';
  if(!/^V[1-9][0-9]*$/.test(version))reject('SEEDANCE_VERSION_INVALID','version','需要原任务作品版本。');
  const prompt=args.prompt??'';
  if(!validText(prompt))reject('SEEDANCE_PROMPT_INVALID','prompt','需要有效的画面提示词。');
  let lines=[];
  if(typeof args.dialogue==='string'){
    if(!validText(args.dialogue))reject('SEEDANCE_DIALOGUE_INVALID','dialogue','台词含无效字符。');
    // Resolve speaker prefixes once the preparer has the selected roles and saved aliases.
    lines=args.dialogue.split(/\r\n|\n|\r/u).map(text=>({text}));
  }else if(args.dialogue!==undefined&&args.dialogue!==null){
    if(!Array.isArray(args.dialogue))reject('SEEDANCE_DIALOGUE_INVALID','dialogue','台词可以省略、使用自然文本或台词数组。');
    lines=args.dialogue.map(x=>structuredClone(x));
  }
  lines=lines.map((line,i)=>{
    if(!line||!validText(line.text))reject('SEEDANCE_DIALOGUE_INVALID','dialogue['+i+'].text','台词须为有效文本。',i+1);
    if(line.characterName!==undefined&&(!validText(line.characterName)||!line.characterName.trim()))
      reject('SEEDANCE_DIALOGUE_SPEAKER_REQUIRED','dialogue['+i+'].characterName','说话人名称无效。',i+1);
    const item={line_id:'line-'+(i+1),expected_text:line.text,...(line.characterName===undefined?{}:{character_name:line.characterName})};
    for(const k of ['start_ms','end_ms'])if(line[k]!==undefined){
      if(!Number.isFinite(line[k])||line[k]<0)reject('SEEDANCE_DIALOGUE_TIMING_INVALID','dialogue['+i+'].'+k,'时间须为非负毫秒数。',i+1);
      item[k]=line[k];
    }
    if(item.start_ms!==undefined&&item.end_ms!==undefined&&item.end_ms<item.start_ms)
      reject('SEEDANCE_DIALOGUE_TIMING_INVALID','dialogue['+i+']','结束时间不能早于开始时间。',i+1);
    return item;
  });
  if(!prompt.trim()&&!lines.some(x=>x.expected_text.trim())&&!args.references?.length)
    reject('SEEDANCE_PROMPT_INVALID','prompt','需要画面描述、台词或参考素材。');
  return {prompt,dialogue:{schema_version:'seedance-dialogue-draft.v1',job_id:taskId,version,lines}};
}
export const SEEDANCE_ERROR_FIELDS = {
  SEEDANCE_SELECTION_INVALID:'settings',SEEDANCE_STATUS_ARGUMENTS:'jobId',GENERATION_STATUS_INVALID:'jobId',
  MEMBER_COST_POLICY_INVALID:'cost',MEMBER_COST_POLICY_CHANGED:'cost',MEMBER_COST_POLICY_REPREPARE_REQUIRED:'cost',
  COST_POLICY_UNAVAILABLE:'cost',COST_POLICY_CHANGED:'cost',COST_POLICY_INVALID:'cost',COST_POLICY_AUTHORITY_INVALID:'cost',COST_QUOTE_INVALID:'cost',
  INVALID_CONTRACT:'settings',INVALID_TEXT:'prompt',INVALID_ID:'characters',
  DIALOGUE_DUPLICATE_LINE:'dialogue',DIALOGUE_DUPLICATE_TEXT:'dialogue',DIALOGUE_SCENE_DUPLICATE:'dialogue',
  DIALOGUE_UNKNOWN_SPEAKER:'dialogue',DIALOGUE_AMBIGUOUS_SPEAKER:'dialogue',DIALOGUE_TIMING_INVALID:'dialogue',INVALID_VOICE_BINDING:'characters',
  SNAPSHOT_CLOCK_SKEW:'taskSource',PREPARATION_DRIFT:'taskSource',OWNER_CHANGED:'taskSource',
  QUOTE_EXPIRED:'cost',QUOTE_UNAVAILABLE:'cost',PRICE_NOT_VERIFIED:'cost',QUOTE_BINDING_REQUIRED:'cost',
  SEEDANCE_CHARACTERS_INVALID:'characters',SEEDANCE_DURATION_INVALID:'duration_seconds',SEEDANCE_VERSION_INVALID:'version',
  SEEDANCE_PROMPT_INVALID:'prompt',SEEDANCE_DIALOGUE_INVALID:'dialogue',SEEDANCE_DIALOGUE_SPEAKER_REQUIRED:'dialogue',
  SEEDANCE_DIALOGUE_NOT_UNIQUE:'dialogue',SEEDANCE_DIALOGUE_TIMING_INVALID:'dialogue',SEEDANCE_PROMPT_DIALOGUE_MISMATCH:'prompt',
  SEEDANCE_SECONDARY_VOICE_UNSUPPORTED:'dialogue',PREPARE_DIALOGUE_JSON:'dialogue',LOCKED_DIALOGUE_CONTRACT:'dialogue',LOCKED_DIALOGUE_DIGEST_MISMATCH:'dialogue',
  PROMPT_DIALOGUE_MISMATCH:'prompt',INVALID_PROMPT:'prompt',BASE_PROMPT_INVALID:'prompt',
  BASE_PROMPT_ALREADY_POLICY_TAGGED:'prompt',POSITIVE_MODEL_TEXT_INTENT:'prompt',PROMPT_POSITIVE_SUBTITLE_INTENT:'prompt',
  CHARACTER_STATUS_UNAVAILABLE:'characters',CHARACTER_NOT_FOUND:'characters',CHARACTER_NOT_READY:'characters',CHARACTER_DRIFT:'characters',
  CHARACTER_PROVIDER_MISSING:'characters',CHARACTER_PROVIDER_MISMATCH:'characters',
  PROVIDER_BINDING_UNAVAILABLE:'settings.provider',UNAPPROVED_PROFILE:'settings',
  TASK_CONTEXT_REQUIRED:'taskSource',PREPARE_SOURCE_DRIFT:'taskSource',ARK_SESSION_BINDING_CHANGED:'taskSource'
};
