// JSON Schema subset deliberately shared by runtime validation and exported schemas.
export class MediaError extends Error { constructor(code) { super(code); this.code=code; } }
export const fail=code=>{throw new MediaError(code);};
const str=(maxLength=2000)=>({type:'string',minLength:1,maxLength});
const num=(minimum=0,maximum=600)=>({type:'number',minimum,maximum});
const obj=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const arr=(items,maxItems=100)=>({type:'array',items,maxItems});
const constant=val=>({const:val});
const sha={type:'string',pattern:'^[a-f0-9]{64}$'};
const ref={type:'string',pattern:'^[a-f0-9]{48}$'};
const unverified=constant('UNVERIFIED');
const segments=arr(obj({start:num(),end:num(),text:str(1000)}),256);
const technical=obj({duration:num(0.001),width:{type:'integer',minimum:1,maximum:4096},height:{type:'integer',minimum:1,maximum:4096},video_codec:str(32),audio_streams:{type:'integer',minimum:0,maximum:1}});
const frame=obj({requested_seconds:num(),observed_seconds:num(),sha256:sha,artifact_ref:ref,mime:constant('image/png')});
const word={...obj({start:num(),end:num(),word:str(1000),probability:num(0,1)}),required:['start','end','word']};
const engine=obj({backend:{enum:['whisper','mlx']},version:{type:['string','null'],maxLength:120},model_path:str(512)});
const asrSource=obj({path:str(512),sha256:sha,pcm_sha256:sha,sample_rate:constant(16000),channels:constant(1),sample_format:constant('s16le'),samples:{type:'integer',minimum:1,maximum:9600000},duration_seconds:num(0.0000625)});
const asrParameters=obj({language:str(32),word_timestamps:constant(true),condition_on_previous_text:constant(false)});
const asrSegment={...obj({start:num(),end:num(),text:{type:'string',maxLength:1000},words:arr(word,2000)}),additionalProperties:true};
export const localWavTranscriptSchema=obj({schema_version:constant('baishang-local-wav-transcript.v1'),status:constant('TRANSCRIBED_NOT_QC'),source:asrSource,engine,parameters:asrParameters,text:{type:'string',maxLength:100000},language:{type:['string','null'],maxLength:32},segments:arr(asrSegment,256),words:arr(word,10000)});
const localAsrEvidenceV1Field = 'asr_provenance';
export const promptCompositionV1 = Object.freeze({
  field: 'provenance',
  value: 'DETERMINISTIC_COMPOSITION_FROM_LOCAL_BRIEF_AND_OPERATOR_ATTESTATION',
});

export function localAsrManifestFields(localAsrEvidence) {
  return localAsrEvidence ? { [localAsrEvidenceV1Field]: localAsrEvidence } : {};
}

const asrImportSchema=obj({kind:constant('LOCAL_ASR_REPORTED_NOT_INDEPENDENTLY_VERIFIED'),transcript_sha256:sha,media_sha256:sha,wav_sha256:sha,pcm_sha256:sha,wav_duration_seconds:num(0.0000625),engine,parameters:asrParameters,time_mapping:obj({kind:constant('CONTIGUOUS_1X_DECLARED_NOT_VERIFIED'),media_offset_seconds:num(),wav_offset_seconds:constant(0),rate:constant(1),timestamp_tolerance_seconds:constant(0.02)}),words:arr(word,10000)});
export const schemas={
  'transcript-import.v1':obj({schema_version:constant('transcript-import.v1'),media_sha256:sha,source:constant('USER_LOCAL_IMPORT_NOT_ASR'),segments}),
  'model-capability-attestation.v1':obj({schema_version:constant('model-capability-attestation.v1'),model_id:str(120),confirmation:constant('CONFIRMED_BY_OPERATOR'),evidence_ref:str(512),evidence_sha256:sha,max_duration:num(1,600),aspect_ratios:arr({enum:['16:9','9:16','1:1']},3)}),
  'reference-media-evidence-manifest.v1':obj({schema_version:constant('reference-media-evidence-manifest.v1'),media_sha256:sha,measured:technical,frames:arr(frame,6),shot_evidence:arr(obj({from_seconds:num(),to_seconds:num(),left_sha256:sha,right_sha256:sha,classification:constant('SAMPLED_INTERVAL_NOT_SCENE_BOUNDARY')}),5),transcript_status:{enum:['IMPORTED_NOT_VERIFIED','ASR_IMPORTED_NOT_VERIFIED','UNVERIFIED']},transcript_sha256:{type:['string','null']},segments,toolchain:obj({ffmpeg_sha256:sha,ffprobe_sha256:sha,dependency_status:constant('EMBEDDED_FIXED_RUNTIME')}),automatic_scene_detection:unverified,speech_recognition:unverified,human_qc:unverified}),
  'reference-media-brief.v1':obj({schema_version:constant('reference-media-brief.v1'),media_sha256:sha,manifest_sha256:sha,measured:technical,transcript_status:{enum:['IMPORTED_NOT_VERIFIED','ASR_IMPORTED_NOT_VERIFIED','UNVERIFIED']},evidence_frame_sha256:arr(sha,6),model_inferences:arr(str(),0),unknowns:arr(str(120),20),verification_scope:constant('LOCAL_MEASUREMENTS_ONLY')}),
  'model-prompt-package.v1':obj({schema_version:constant('model-prompt-package.v1'),brief_sha256:sha,capability_sha256:sha,model_id:str(120),constraints:obj({goal:str(2000),duration:num(1,600),aspect_ratio:{enum:['16:9','9:16','1:1']}}),prompt:str(12000),[promptCompositionV1.field]:constant(promptCompositionV1.value),provider_capability_live_check:unverified,paid_generation:constant('NOT_CALLED'),human_qc:unverified}),
  'av-qc-report.v1':obj({schema_version:constant('av-qc-report.v1'),media_sha256:sha,manifest_sha256:sha,technical_status:{enum:['PASS','FAIL']},checks:{...arr(obj({name:{enum:['full_decode','duration_limit','minimum_dimensions','audio_present']},status:{enum:['PASS','FAIL','UNVERIFIED']}}),4),minItems:4},machine_advice:arr(str(),20),unknowns:arr(str(120),20),human_qc:unverified,publication:constant('NOT_CHECKED')})
};
schemas['reference-media-evidence-manifest.v1'].properties[localAsrEvidenceV1Field]=asrImportSchema;

export function validateSchema(schema,value,path='$') {
  if(schema.const!==undefined&&value!==schema.const)fail('MEDIA_CONTRACT_INVALID');
  if(schema.enum&&!schema.enum.includes(value))fail('MEDIA_CONTRACT_INVALID');
  const actual=value===null?'null':Array.isArray(value)?'array':typeof value;
  if(schema.type){const types=[schema.type].flat();if(!types.includes(actual)&&!(types.includes('integer')&&Number.isSafeInteger(value)))fail('MEDIA_CONTRACT_INVALID');}
  if(actual==='number'&&(!Number.isFinite(value)||value<(schema.minimum??-Infinity)||value>(schema.maximum??Infinity)))fail('MEDIA_CONTRACT_INVALID');
  if(actual==='string'&&(value.length<(schema.minLength??0)||value.length>(schema.maxLength??Infinity)||(schema.pattern&&!new RegExp(schema.pattern).test(value))))fail('MEDIA_CONTRACT_INVALID');
  if(actual==='array'){if(value.length>(schema.maxItems??Infinity)||value.length<(schema.minItems??0))fail('MEDIA_CONTRACT_INVALID');value.forEach(v=>validateSchema(schema.items,v,path+'[]'));}
  if(actual==='object'&&schema.properties){if(schema.additionalProperties===false&&Object.keys(value).some(k=>!Object.hasOwn(schema.properties,k)))fail('MEDIA_CONTRACT_INVALID');for(const k of schema.required??[])if(!Object.hasOwn(value,k))fail('MEDIA_CONTRACT_INVALID');for(const [k,v]of Object.entries(value))if(schema.properties[k])validateSchema(schema.properties[k],v,path+'.'+k);}
  return value;
}
export function validate(kind,value){
  if(!Object.hasOwn(schemas,kind))fail('MEDIA_CONTRACT_UNKNOWN');validateSchema(schemas[kind],value);
  if(kind==='reference-media-evidence-manifest.v1' && ((value.transcript_status==='ASR_IMPORTED_NOT_VERIFIED')!==Object.hasOwn(value,localAsrEvidenceV1Field)))fail('MEDIA_CONTRACT_INVALID');
  if(kind==='av-qc-report.v1'){
    if(value.checks.map(c=>c.name).join(',')!=='full_decode,duration_limit,minimum_dimensions,audio_present'||value.checks.slice(0,3).some(c=>c.status==='UNVERIFIED')||value.technical_status!==(value.checks.some(c=>c.status==='FAIL')?'FAIL':'PASS'))fail('MEDIA_CONTRACT_INVALID');
  }
  return value;
}
export function exact(value,required,optional=[]){if(!value||typeof value!=='object'||Array.isArray(value)||required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>![...required,...optional].includes(k)))fail('MEDIA_INPUT_INVALID');return value;}
export const inputSchemas={
  prepare:{...obj({}),properties:{taskId:{...str(512),description:'既有业务 task_id，仅用于同会话交付卡分组，不授予执行权限。'},local_exec_call_id:{...str(512),description:'当前会话生成该文件的 baishang_local_exec 原始 tool/call.callId；不是 output_root 的 run-... 目录名。对应真实回执必须 COMPLETED 且 exit_code=0。'},local_exec_media_path:{...str(512),description:'相对于该调用回执 output_root 的 mp4/mov 路径，不含 run-... 目录名。'},attachment_id:{type:'string',pattern:'^sha256:[a-f0-9]{64}$'},media_path:str(512),media_sha256:sha,transcript_path:str(512),transcript_sha256:sha,capability_path:str(512),capability_sha256:sha,asr_local_exec_call_id:{...str(512),description:'可选：同会话真实已完成 baishang_local_exec 原callId；外部成果目录的ASR JSON/WAV必须同属此Host run，不能提供output_root。'},asr_transcript_path:str(512),asr_transcript_sha256:sha,asr_media_offset_seconds:num()}},
  reference:obj({asset_ref:ref,timestamps:arr(num(),6)}),
  prompt:obj({brief_ref:ref,capability_ref:ref,constraints:schemas['model-prompt-package.v1'].properties.constraints}),
  qc:obj({manifest_ref:ref,max_duration:num(1,600),min_width:{type:'integer',minimum:1,maximum:4096},min_height:{type:'integer',minimum:1,maximum:4096}}),
  export:{...obj({artifact_ref:ref}),properties:{artifact_ref:ref,taskId:{...str(512),description:'既有业务 task_id，仅用于交付更新。'}}}
};
