import { isAbsolute, relative, join, resolve } from 'node:path';
import { createHostRuns } from '../../../guard/lib/host-runs.js';
import { bindFile, digest } from './files.js';
import { fail, localAsrManifestFields, validateSchema, localWavTranscriptSchema } from './contracts.js';

export async function completedFile(outputRoot, path, sha, options) {
  if(typeof outputRoot!=='string'||typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path)fail('MEDIA_ASR_RUN_REQUIRED');
  const parts=relative(outputRoot,path).split('/');
  if(parts.length<2||!/^run-[A-Za-z0-9]+$/.test(parts[0]))fail('MEDIA_ASR_RUN_REQUIRED');
  let runs;const run=join(outputRoot,parts[0]);
  try{runs=createHostRuns(outputRoot,{userSelectedRoot:options?.userSelectedRoot??false});runs.assertOwned(run,{finished:true});}catch{fail('MEDIA_ASR_RUN_NOT_FINISHED');}
  const bound=await bindFile(run,parts.slice(1).join('/'),sha,options);
  return {bound,check:()=>runs.assertOwned(run,{finished:true})};
}

function checkWav(bytes,source) {
  if(bytes.length<44||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)+8!==bytes.length)fail('MEDIA_ASR_WAV_INVALID');
  let fmt=null,pcm=null;
  let pos=12;
  while(pos<bytes.length) {
    if(pos+8>bytes.length)fail('MEDIA_ASR_WAV_INVALID');
    const size=bytes.readUInt32LE(pos+4),end=pos+8+size,kind=bytes.toString('ascii',pos,pos+4);
    if(end>bytes.length)fail('MEDIA_ASR_WAV_INVALID');
    if(kind==='fmt '){if(fmt||size<16)fail('MEDIA_ASR_WAV_INVALID');fmt=bytes.subarray(pos+8,end);}
    if(kind==='data'){if(pcm)fail('MEDIA_ASR_WAV_INVALID');pcm=bytes.subarray(pos+8,end);}
    pos=end+(size%2);
    if(pos>bytes.length)fail('MEDIA_ASR_WAV_INVALID');
  }
  if(!fmt||!pcm||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(2)!==1||fmt.readUInt32LE(4)!==16000||fmt.readUInt32LE(8)!==32000||fmt.readUInt16LE(12)!==2||fmt.readUInt16LE(14)!==16||pcm.length!==source.samples*2||digest(pcm)!==source.pcm_sha256||source.duration_seconds!==source.samples/16000)fail('MEDIA_ASR_WAV_BINDING_MISMATCH');
}

export async function readLocalAsrTranscript({outputRoot,path,sha256,mediaSha256,offset,signal,trustedRun}) {
  const checkCancelled=()=>{if(signal?.aborted)fail('MEDIA_PROCESS_CANCELLED');};
  const boundRoot=trustedRun?.outputRoot??outputRoot;
  const options={userSelectedRoot:trustedRun?.userSelectedRoot??false};
  const inRun=value=>{
    if(trustedRun && (typeof value!=='string'||!isAbsolute(value)||resolve(value)!==value||
      relative(trustedRun.run,value).startsWith('../')||relative(trustedRun.run,value)==='..'||relative(trustedRun.run,value)===''))fail('MEDIA_ASR_RUN_REQUIRED');
  };
  inRun(path);
  checkCancelled();const metadata=await completedFile(boundRoot,path,sha256,{...options,metadata:true});
  let wav;
  try {
    const value=validateSchema(localWavTranscriptSchema,await metadata.bound.json());
    inRun(value.source.path);
    wav=await completedFile(boundRoot,value.source.path,value.source.sha256,{...options,wav:true});
    checkWav(await wav.bound.bytes(),value.source);
    let last=0,wordEnd=0;const words=[];
    for(const segment of value.segments) {
      if(segment.start<last||segment.end<segment.start||segment.end>value.source.duration_seconds+0.02||(segment.text.trim()&&!segment.words.length))fail('MEDIA_TRANSCRIPT_TIMELINE_INVALID');
      for(const word of segment.words) {
        if(word.start+1e-6<wordEnd||word.end<word.start||word.end>value.source.duration_seconds+0.02)fail('MEDIA_TRANSCRIPT_TIMELINE_INVALID');
        wordEnd=word.end;words.push(word);
      }
      last=segment.end;
    }
    if(JSON.stringify(words)!==JSON.stringify(value.words)||(value.text.trim()&&!words.length))fail('MEDIA_ASR_WORDS_MISMATCH');
    const mappedWords=words.map(word=>({...word,start:word.start+offset,end:word.end+offset}));
    const segments=value.segments.filter(s=>s.text.trim()).map(s=>({start:s.start+offset,end:s.end+offset,text:s.text}));
    if(segments.some(s=>s.end<=s.start)||offset+value.source.duration_seconds>600)fail('MEDIA_TRANSCRIPT_TIMELINE_INVALID');
    await wav.bound.check();wav.check();await metadata.bound.check();metadata.check();checkCancelled();
    return {media_sha256:mediaSha256,segments,localAsrEvidence:{kind:'LOCAL_ASR_REPORTED_NOT_INDEPENDENTLY_VERIFIED',transcript_sha256:sha256,media_sha256:mediaSha256,wav_sha256:value.source.sha256,pcm_sha256:value.source.pcm_sha256,wav_duration_seconds:value.source.duration_seconds,engine:value.engine,parameters:value.parameters,time_mapping:{kind:'CONTIGUOUS_1X_DECLARED_NOT_VERIFIED',media_offset_seconds:offset,wav_offset_seconds:0,rate:1,timestamp_tolerance_seconds:0.02},words:mappedWords}};
  } finally {try{await wav?.bound.close();}finally{await metadata.bound.close();}}
}

// Existing import callers consume the version-one transcript record.
export async function importLocalAsr(options) {
  const { media_sha256, segments, localAsrEvidence } = await readLocalAsrTranscript(options);
  return { media_sha256, segments, ...localAsrManifestFields(localAsrEvidence) };
}
