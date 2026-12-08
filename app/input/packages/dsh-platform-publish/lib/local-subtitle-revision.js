import {PlatformBridgeError} from './contracts.js';

const refuse=message=>{throw new PlatformBridgeError('DIRECT_PUBLISH_LOCAL_REVISION_UNPROVEN',message,409);};
const clock=text=>{
  const match=/^(\d+):([0-5]\d):([0-5]\d)([.,])(\d{2,3})$/.exec(text);
  if(!match||match[4]==='.'&&match[5].length!==2||match[4]===','&&match[5].length!==3)refuse('不支持的字幕时间格式');
  return ((Number(match[1])*60+Number(match[2]))*60+Number(match[3]))*1000+Number(match[5])*(match[4]==='.'?10:1);
};

function subtitles(raw,format) {
  const text=raw.replace(/\r\n?/g,'\n').replace(/^\uFEFF/,'');
  const cues=[],header=[];
  const cue=(start,end,body,style)=>{
    if(!body||end<=start||cues.length&&start<cues.at(-1).start)refuse('字幕时间或显示顺序无效');
    cues.push({start,end,body,style});
  };
  if(format==='.ass') {
    let section='',eventFormat=false;
    for(const line of text.split('\n')) {
      if(/^\[.*\]$/.test(line))section=line;
      if(section==='[Events]'&&line.startsWith('Format:')) {
        if(line!=='Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text')refuse('不支持的ASS事件列顺序');
        eventFormat=true;
      }
      if(section==='[Events]'&&line&& !line.startsWith('[')&&!line.startsWith('Format:')&&!line.startsWith('Dialogue:'))
        refuse('不支持的ASS事件或控制语法');
      if(!line.startsWith('Dialogue:')){header.push(line);continue;}
      if(section!=='[Events]'||!eventFormat)refuse('ASS事件缺少明确标准列定义');
      const fields=line.slice(9).trimStart().split(',');
      if(fields.length<10)refuse('ASS事件字段不完整');
      const [layer,start,end,style,name,ml,mr,mv,effect]=fields,body=fields.slice(9).join(',');
      if(effect||/[{}]/.test(body)||/\\(?!N)/.test(body)||!/^\d+$/.test(layer)||![ml,mr,mv].every(v=>/^\d+$/.test(v)))
        refuse('复杂ASS控制语法不在本地时码修订范围');
      // Only the explicit ASS hard line break is formatting. Ordinary spaces,
      // punctuation and every displayed character remain significant.
      cue(clock(start),clock(end),body.replace(/\\N/g,''),JSON.stringify([layer,style,name,ml,mr,mv,effect]));
    }
  }else if(format==='.srt') {
    const ids=new Set();
    for(const block of text.trimEnd().split(/\n\n+/)) {
      const [id,timing,...lines]=block.split('\n');
      if(!/^[1-9]\d*$/.test(id)||ids.has(id)||!lines.length||lines.some(line=>/[<>{}\\]/.test(line)))
        refuse('复杂SRT控制语法或事件结构不受支持');
      ids.add(id);const times=/^(\d{2,}:\d{2}:\d{2},\d{3}) --> (\d{2,}:\d{2}:\d{2},\d{3})$/.exec(timing??'');
      if(!times)refuse('SRT时间格式无效');
      cue(clock(times[1]),clock(times[2]),lines.join(''),'SRT_PLAIN');
    }
  }else refuse('仅接受ASS或SRT字幕');
  if(!cues.length)refuse('字幕为空');
  const glyphs=cues.flatMap(c=>Array.from(c.body,ch=>[ch,c.style]));
  return {cues,header:header.join('\n'),glyphs,body:cues.map(c=>c.body).join('')};
}

/** Uses the existing fixed EDL segment fields and local-WAV ASR word fields.
 * It verifies subtitle text/style and word-to-selected-timeline consistency;
 * it does not attest the pixels of the rendered video or ASR accuracy. */
export function validateLocalSubtitleRevision({before,after,format,asr,edl,sourceSha,offsetSeconds,durationSeconds,sourceDurationSeconds}) {
  const old=subtitles(before,format),next=subtitles(after,format);
  if(old.header!==next.header||JSON.stringify(old.glyphs)!==JSON.stringify(next.glyphs))refuse('字幕正文标点顺序或样式发生变化');
  if(!Number.isFinite(offsetSeconds)||offsetSeconds<0||!Number.isFinite(durationSeconds)||durationSeconds<=0||
      !Number.isFinite(sourceDurationSeconds)||sourceDurationSeconds<=0||
      asr?.schema_version!=='baishang-local-wav-transcript.v1'||asr.status!=='TRANSCRIBED_NOT_QC'||
      !Number.isFinite(asr.source?.duration_seconds)||asr.source.duration_seconds<=0||
      asr.source.duration_seconds+offsetSeconds>sourceDurationSeconds+0.02||
      !Array.isArray(asr.words)||!asr.words.length||asr.words.length>10000||
      edl?.schema_version!=='baishang-local-edit-fixed-edl.v1'||edl.source_sha256!==sourceSha||
      !/^[a-f0-9]{64}$/.test(edl.clean_sha256??'')||!Array.isArray(edl.segments)||!edl.segments.length||edl.segments.length>256)
    refuse('原ASR或保留片段时间轴缺少可验证绑定');
  let cleanEnd=0,sourceEnd=0;const ids=new Set();
  for(const s of edl.segments) {
    if(typeof s.id!=='string'||!s.id||ids.has(s.id)||![s.source_start_ms,s.source_end_ms,s.clean_start_ms,s.clean_end_ms].every(Number.isSafeInteger)||
        s.source_start_ms<sourceEnd||s.source_end_ms<=s.source_start_ms||s.source_end_ms>sourceDurationSeconds*1000+20||
        s.clean_start_ms!==cleanEnd||s.clean_end_ms-s.clean_start_ms!==s.source_end_ms-s.source_start_ms)
      refuse('保留或跳过片段不是原顺序的连续1x映射');
    ids.add(s.id);sourceEnd=s.source_end_ms;cleanEnd=s.clean_end_ms;
  }
  if(Math.abs(cleanEnd-durationSeconds*1000)>20)refuse('终版时长与冻结保留片段不匹配');
  let wordEnd=-1,body='';const starts=new Map(),ends=new Map();
  for(const w of asr.words) {
    if(typeof w.word!=='string'||!w.word||/[\r\n]/.test(w.word)||!Number.isFinite(w.start)||!Number.isFinite(w.end)||
        w.start<0||w.start<wordEnd||w.end<w.start||w.end>asr.source?.duration_seconds+0.02)refuse('原ASR词边界无效');
    wordEnd=w.end;const start=(w.start+offsetSeconds)*1000,end=(w.end+offsetSeconds)*1000;
    const overlaps=edl.segments.filter(s=>end>s.source_start_ms&&start<s.source_end_ms||start===end&&start>=s.source_start_ms&&start<s.source_end_ms);
    if(!overlaps.length)continue;
    if(overlaps.length!==1||start<overlaps[0].source_start_ms-0.001||end>overlaps[0].source_end_ms+0.001)refuse('ASR词跨越跳过片段边界');
    const s=overlaps[0];starts.set(body.length,{ms:start-s.source_start_ms+s.clean_start_ms,id:s.id});body+=w.word;
    ends.set(body.length,{ms:end-s.source_start_ms+s.clean_start_ms,id:s.id});
  }
  if(body!==old.body)refuse('旧字幕正文不能逐字符对应原ASR的已选词序列');
  let position=0,lastEnd=0,changed=old.cues.length!==next.cues.length;
  for(const [i,c] of next.cues.entries()) {
    const first=starts.get(position);position+=c.body.length;const last=ends.get(position);
    if(!first||!last||first.id!==last.id||c.start<lastEnd||c.start<0||c.end>cleanEnd||
        Math.abs(c.start-first.ms)>20||Math.abs(c.end-last.ms)>20)refuse('新cue跨词/跳过片段、越界、重叠或未贴合原词边界');
    lastEnd=c.end;changed ||= c.start!==old.cues[i]?.start||c.end!==old.cues[i]?.end||c.body!==old.cues[i]?.body;
  }
  if(!changed)refuse('没有实际字幕分段或时码修订');
  return {kind:'SUBTITLE_TIMING_CORRECTION',old_cue_count:old.cues.length,new_cue_count:next.cues.length,
    displayed_text_and_style:'EXACTLY_PRESERVED',selected_asr_words:'EXACTLY_PRESERVED',timestamp_tolerance_ms:20,
    video_pixel_lineage:'NOT_INDEPENDENTLY_ATTESTED',asr_accuracy:'UNVERIFIED'};
}

// Actual PNG subtitle workflow: existing timeline JSON and ASR segment words.
// This validates text/timing. Evidence of the PNG render is checked by the caller;
// it never treats JSON metadata as independent pixel or ASR-accuracy evidence.
export function validatePngSubtitleRevision({before,after,asr,offsetSeconds,durationSeconds,sourceDurationSeconds,trim}) {
  const old=JSON.parse(before),next=JSON.parse(after),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
  const top=['cues','skipped_segments','source_transcript','max_len','script','hallucination_excluded','tr2cn_map','algorithm','validation_errors'];
  for(const t of [old,next]) {
    if(!object(t)||Object.keys(t).some(k=>!top.includes(k))||!Array.isArray(t.cues)||!t.cues.length||t.cues.length>512||
        !Array.isArray(t.skipped_segments)||t.max_len!==12||t.script!=='simplified'||!Number.isSafeInteger(t.hallucination_excluded)||
        !object(t.tr2cn_map)||Object.entries(t.tr2cn_map).some(([a,b])=>typeof b!=='string'||!/^[\u3400-\u9fff]$/.test(a)||!/^[\u3400-\u9fff]$/.test(b))||
        t.algorithm!==undefined&&t.algorithm!=='ASR_WORD_BOUNDARY_ALIGNED'||t.validation_errors!==undefined&&t.validation_errors!==0||
        t.source_transcript!==undefined&&typeof t.source_transcript!=='string')refuse('不支持的PNG字幕时间轴结构');
    for(const c of t.cues)if(!object(c)||Object.keys(c).some(k=>!['text','start','end','seg','png','char_a','char_b','raw'].includes(k))||
        typeof c.text!=='string'||!c.text||Array.from(c.text).length>12||/[\r\n\x00-\x1f]/.test(c.text)||
        typeof c.png!=='string'||!c.png||!Number.isSafeInteger(c.seg)||!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start<0||c.end<=c.start)
      refuse('PNG字幕cue字段或时间无效');
  }
  const sortedMap=v=>Object.entries(v).sort(([a],[b])=>a.localeCompare(b));
  if(!same(old.skipped_segments,next.skipped_segments)||old.hallucination_excluded!==next.hallucination_excluded||
      !same(sortedMap(old.tr2cn_map),sortedMap(next.tr2cn_map))||old.cues.map(c=>c.text).join('')!==next.cues.map(c=>c.text).join(''))
    refuse('显示正文标点、顺序、原跳过片段或转换规则已变化');
  if(asr?.schema_version!=='baishang-local-wav-transcript.v1'||asr.status!=='TRANSCRIBED_NOT_QC'||
      !Array.isArray(asr.segments)||!asr.segments.length||asr.segments.length>256||
      !Number.isFinite(asr.source?.duration_seconds)||asr.source.duration_seconds<=0||
      !Number.isFinite(offsetSeconds)||offsetSeconds!==0||!Number.isFinite(sourceDurationSeconds)||sourceDurationSeconds<=0||
      !Number.isFinite(durationSeconds)||durationSeconds<=0||!object(trim)||trim.start_seconds!==0||
      !Number.isFinite(trim.end_seconds)||trim.end_seconds<=0||trim.end_seconds>sourceDurationSeconds+0.02||
      Math.abs(durationSeconds-trim.end_seconds)>0.02)refuse('PNG字幕只支持冻结的原0起点连续1x裁剪');
  const segments=new Map(),skips=new Set();
  for(const s of asr.segments) {
    if(!object(s)||!Number.isSafeInteger(s.id)||segments.has(s.id)||!Number.isFinite(s.start)||!Number.isFinite(s.end)||
        s.start<0||s.end<s.start||s.end>asr.source.duration_seconds+0.02||typeof s.text!=='string'||!Array.isArray(s.words)||!s.words.length)
      refuse('原ASR片段无效');
    segments.set(s.id,s);
  }
  if(!segments.has(old.hallucination_excluded))refuse('原排除片段不存在');
  for(const skipped of old.skipped_segments) {
    const s=segments.get(skipped?.seg);
    if(!s||skips.has(s.id)||s.id===old.hallucination_excluded||!same(Object.keys(skipped).sort(),['end','raw','seg','start'])||
        skipped.raw!==s.text||skipped.start!==s.start||skipped.end!==s.end)refuse('原跳过字幕片段与ASR不符');
    skips.add(s.id);
  }
  const selected=[...segments.values()].filter(s=>!skips.has(s.id)&&s.id!==old.hallucination_excluded);
  const convert=raw=>Array.from(raw,ch=>old.tr2cn_map[ch]??ch.normalize('NFKC')).join('');
  let lastEnd=0,changed=old.cues.length!==next.cues.length;const omissions=[];
  const expectedOrder=selected.map(s=>s.id),order=cues=>cues.map(c=>c.seg).filter((id,i,a)=>!i||id!==a[i-1]);
  if(!same(order(old.cues),expectedOrder)||!same(order(next.cues),expectedOrder))refuse('字幕改变所选片段或显示顺序');
  for(const s of selected) {
    const prior=old.cues.filter(c=>c.seg===s.id),updated=next.cues.filter(c=>c.seg===s.id);
    const shown=prior.map(c=>c.text).join(''),converted=convert(s.text),omitted=new Set();
    const priorBounds=new Set();let n=0;for(const c of prior){n+=c.text.length;priorBounds.add(n);}
    // Legacy renderer stripped a comma only at cue edges. Pin each existing
    // omission to its original ASR position; never strip punctuation generally.
    let a=0,b=0;
    for(;a<converted.length;a++) {
      if(converted[a]===shown[b]){b++;continue;}
      if(converted[a]===','&&priorBounds.has(b)&&converted[a+1]===shown[b]){omitted.add(a);omissions.push({seg:s.id,char_offset:a,text:','});continue;}
      refuse('旧显示正文无法定位到原ASR字符');
    }
    if(b!==shown.length||shown!==updated.map(c=>c.text).join('')||converted.length!==s.text.length)
      refuse('片段文字或转换长度已变化');
    const starts=new Map(),ends=new Map();let pos=0,previous=-1,words='';
    for(const w of s.words) {
      if(typeof w.word!=='string'||!w.word||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||
          w.start<previous-1e-8||w.end<w.start||w.end>asr.source.duration_seconds+0.02)refuse('ASR词时间无效');
      starts.set(pos,w.start);pos+=w.word.length;ends.set(pos,w.end);words+=w.word;previous=w.end;
    }
    if(words!==s.text)refuse('ASR片段正文与词序列不符');
    pos=0;
    for(const c of updated) {
      if(!Number.isSafeInteger(c.char_a)||!Number.isSafeInteger(c.char_b)||c.char_a!==pos||c.char_b<=pos||
          c.char_b>s.text.length||c.raw!==s.text.slice(c.char_a,c.char_b)||!starts.has(c.char_a)||!ends.has(c.char_b))
        refuse('新cue必须对应原ASR完整词边界');
      const expected=Array.from(converted.slice(c.char_a,c.char_b)).filter((_,i)=>!omitted.has(c.char_a+i)).join('');
      if(c.text!==expected||Math.abs(c.start-starts.get(c.char_a))>0.02000001||Math.abs(c.end-ends.get(c.char_b))>0.02000001||
          c.start<lastEnd-1e-8||c.end>trim.end_seconds||next.skipped_segments.some(x=>c.start<x.end&&c.end>x.start))
        refuse('新字幕改字、重叠、越界、跨跳过片段或未贴合原词');
      pos=c.char_b;lastEnd=c.end;
    }
    if(pos!==s.text.length)refuse('新字幕缺少原已选文字');
  }
  changed ||= next.cues.some((c,i)=>c.text!==old.cues[i]?.text||c.start!==old.cues[i]?.start||c.end!==old.cues[i]?.end);
  if(!changed)refuse('没有实际本地字幕修订');
  return {kind:'SUBTITLE_TIMING_CORRECTION',format:'EXISTING_PNG_TIMELINE_JSON',old_cue_count:old.cues.length,new_cue_count:next.cues.length,
    displayed_text_and_punctuation:'EXACTLY_PRESERVED',selected_segments:'EXACTLY_PRESERVED',existing_asr_comma_omissions:omissions,
    timestamp_tolerance_ms:20,video_pixel_lineage:'NOT_INDEPENDENTLY_ATTESTED',asr_accuracy:'UNVERIFIED',old,next};
}
