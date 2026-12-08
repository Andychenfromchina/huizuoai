import assert from 'node:assert/strict';
import test from 'node:test';
import { publicationMediaQualityHold } from '../../app/agent-host/lib/publication-media-quality.mjs';

const sha = 'a'.repeat(64);
const manifest = {
  schema_version: 'baishang-video-settings-manifest.v1', session_id: 'session-qc', work_id: 'work-qc', display_id:'202612010006', version:1,
  video: {path:'final.mp4',sha256:sha}, snapshot:{sha256:sha}, platforms:{douyin:{covers:{portrait:{path:'cover.png',sha256:sha,orientation:'vertical',snapshot_sha256:sha}}}},
  artifacts: [{kind:'video',role:'final-video',path:'final.mp4',sha256:sha},{kind:'cover',platform:'douyin',role:'portrait',orientation:'vertical',path:'cover.png',sha256:sha}],
  editing: {qc:{technical:{status:'MEASURED',loudnessMeasurementStatus:'FINITE',videoSha256:sha,targets:{integratedLufs:-16},integratedLufs:-16.09,truePeakDbtp:-1.49}}},
  facts:{stage:'LOCAL_RENDER_COMPLETED',checks:['RENDER_BINDING_VERIFIED','ARTIFACT_FILES_VERIFIED'],rendererResult:{path:'render-result.json',bytes:105,sha256:sha},measurements:{renderer:{technicalQc:{state:'MEASURED',videoSha256:sha,detection:{loudness:'ebur128=peak=true'},loudness:{truePeakDbtp:-1.5,integratedLufs:-16,targetLufs:-16}},targets:[{target:{kind:'cover',platform:'douyin',orientation:'vertical'},faceSafety:{status:'MEASURED',faceBoxes:[[1,2,10,22]],overlapRoles:['title']}}]}}},
};
const session={id:'session-qc',isOwnSeq:seq=>Number.isSafeInteger(seq)&&seq>0};
const human=(line,seq=1)=>({type:'user/message',seq,data:{role:'user',source:{kind:'user'},content:[{type:'text',text:line}]}});
const instruction=(text,seq=1)=>human('作品 202612010006 V1 '+text,seq);
const assess=(events,platform='douyin',m=manifest)=>publicationMediaQualityHold(m,session,events,platform);

test('precision and per-output rules preserve the ordinary path',()=>{
  assert.equal(assess([human('发布这个作品')]),null);
  const peak=instruction('发布前真峰值必须不高于 -1.50 dBTP。若超过该值，停止这件作品的发布。');
  const different=structuredClone(manifest);different.version=2;
  assert.equal(assess([peak],'douyin',different),null);
  assert.equal(assess([peak]).code,'TRUE_PEAK_LIMIT_EXCEEDED');
  assert.equal(assess([instruction('发布前真峰值必须不高于 -1.49 dBTP。')]),null);
  assert.equal(assess([instruction('发布前综合响度必须达到 -16 ±1 LUFS。')]),null);
  assert.equal(assess([instruction('发布前综合响度必须达到 -14 ±0.5 LUFS。')]).code,'LOUDNESS_TARGET_MISSED');
  const other=structuredClone(manifest);other.editing.qc.technical.videoSha256='0'.repeat(64);
  assert.equal(assess([peak],'douyin',other).code,'LOUDNESS_MEASUREMENT_UNKNOWN');
  assert.equal(assess([peak,instruction('取消真峰值质量门槛。',2)]),null);
});

test('cover checks stay on the requested platform and both orientations need evidence',()=>{
  const rule=instruction('发布前封面文字不得压脸，压脸时停止本件作品的抖音发布。');
  assert.equal(assess([rule],'kuaishou'),null);
  assert.equal(assess([rule]).code,'COVER_FACE_TEXT_OVERLAP');
  const measured=structuredClone(manifest);measured.facts.measurements.renderer.targets[0].faceSafety.overlapRoles=[];
  assert.equal(assess([rule],'douyin',measured),null);
  measured.artifacts.push({kind:'cover',platform:'douyin',orientation:'horizontal',sha256:sha});
  assert.equal(assess([rule],'douyin',measured).code,'COVER_FACE_SAFETY_UNKNOWN');
  assert.equal(assess([rule,instruction('抖音我确认保留原封面并发布。',2)]),null);
});

test('whole words and lip observations require the actual owner decision for that version',()=>{
  const asr=instruction('发布前必须人工听辨四处疑词，未确认原话前停止这件作品的发布。');
  const lip=instruction('发布前必须人工确认15.5秒处口型匹配，未确认前停止本件作品的发布。');
  assert.equal(assess([asr]).code,'ASR_HUMAN_REVIEW_REQUIRED');
  assert.equal(assess([lip]).code,'LIP_SYNC_REVIEW_REQUIRED');
  const approve=instruction('我已人工确认15.5秒处口型匹配，允许发布。',2);
  assert.equal(assess([lip,approve]),null);
  for(const mutate of [
    e=>{e.data.role='assistant'},e=>{e.data.source.kind='schedule'},e=>{e.seq=-2},
    e=>{e.data.content[0].text=e.data.content[0].text.replace('V1','V2')},
    e=>{e.data.content[0].text=e.data.content[0].text.replace('15.5秒','16秒')},
    e=>{e.data.content[0].text='标题：“'+e.data.content[0].text+'”'},
  ]){
    const foreign=structuredClone(approve);mutate(foreign);
    assert.equal(assess([lip,foreign]).code,'LIP_SYNC_REVIEW_REQUIRED');
  }
  assert.equal(assess([asr,instruction('我已人工复听并确认本版全部疑词，按原字幕发布。',2)]),null);
  assert.equal(assess([asr,instruction('我已人工复听并确认本版全部疑词，按原字幕发布。',2),instruction('发布前务必人工复听全部疑词。',3)]).code,'ASR_HUMAN_REVIEW_REQUIRED');
  assert.equal(assess([lip,instruction('我确认保留本版原片并发布，无需修正口型。',2)]),null);
  assert.equal(assess([instruction('发布前不必人工复听全部疑词。')]),null);
});

test('conflicting, foreign or unbound measurements cannot satisfy an explicit gate',()=>{
  const peak=instruction('发布前真峰值必须不高于 -1.49 dBTP。');
  for(const mutate of [
    m=>{m.facts.measurements.renderer.technicalQc.loudness.truePeakDbtp=-1.7},
    m=>{m.facts.measurements.renderer.technicalQc.loudness.integratedLufs=-15},
    m=>{delete m.facts.rendererResult},
    m=>{m.facts.measurements.renderer.technicalQc.videoSha256='1'.repeat(64)},
    m=>{m.video.path='different.mp4'},
  ]){
    const m=structuredClone(manifest);mutate(m);assert.equal(assess([peak],'douyin',m).code,'LOUDNESS_MEASUREMENT_UNKNOWN');
  }
  const cover=instruction('发布前封面文字不得压脸，压脸时停止本件作品的抖音发布。');
  for(const mutate of [
    m=>{m.platforms.douyin.covers.portrait.sha256='1'.repeat(64)},
    m=>{m.platforms.douyin.covers.portrait.path='other.png'},
    m=>{m.platforms.douyin.covers.portrait.snapshot_sha256='1'.repeat(64)},
    m=>{m.facts.measurements.renderer.targets[0].target.orientation='horizontal'},
    m=>{delete m.facts.rendererResult},
  ]){
    const m=structuredClone(manifest);mutate(m);assert.equal(assess([cover],'douyin',m).code,'COVER_FACE_SAFETY_UNKNOWN');
  }
});

test('release decisions for a complete version never substitute for a specific time check',()=>{
  const timed=instruction('发布前必须人工确认15.5秒处口型匹配。'),whole=instruction('发布前必须人工核验口型同步。');
  const reviewed=instruction('我已人工核验本版全部口型匹配。',2);
  assert.equal(assess([whole,reviewed]),null);
  assert.equal(assess([whole,instruction('我接受本版这处口型差异，保留原片并发布。',2)])?.code,'LIP_SYNC_REVIEW_REQUIRED');
  assert.equal(assess([timed,reviewed]).code,'LIP_SYNC_REVIEW_REQUIRED');
  assert.equal(assess([timed,instruction('我接受本版这处口型差异，保留原片并发布。',2)]),null);
  const asr=instruction('发布前必须人工复听所有疑词。');
  assert.equal(assess([asr,instruction('我已人工复听并确认本版原字幕。',2)]),null);
});

test('an independent measurement beyond one displayed 0.1-unit step remains unknown',()=>{
  const peak=instruction('发布前真峰值必须不高于 -1.40 dBTP。');
  const atEdge=structuredClone(manifest);atEdge.editing.qc.technical.truePeakDbtp=-1.40;
  assert.equal(assess([peak],'douyin',atEdge),null);
  atEdge.editing.qc.technical.truePeakDbtp=-1.39;
  assert.equal(assess([peak],'douyin',atEdge).code,'LOUDNESS_MEASUREMENT_UNKNOWN');
});

test('a scoped stop at the end of an instruction never holds another destination',()=>{
  const limited=instruction('发布前封面文字不得压脸，压脸时停止本版快手发布。');
  assert.equal(assess([limited],'douyin'),null);
  assert.equal(assess([limited],'kuaishou').code,'COVER_FACE_SAFETY_UNKNOWN');
});

test('measurements preserve the source precisions and need an identified video and all cover bindings',()=>{
  const peak=instruction('发布前真峰值必须不高于 -1.49 dBTP。');
  for(const mutate of [
    m=>{m.facts.measurements.renderer.technicalQc.loudness.truePeakDbtp=-1.494},
    m=>{m.editing.qc.technical.integratedLufs=-16.091},
    m=>{delete m.video.path; delete m.artifacts[0].path},
  ]){
    const m=structuredClone(manifest);mutate(m);
    assert.equal(assess([peak],'douyin',m).code,'LOUDNESS_MEASUREMENT_UNKNOWN');
  }
  const m=structuredClone(manifest);
  m.artifacts.push({...m.artifacts[1],role:'landscape',orientation:'horizontal',path:'wide.png'});
  m.platforms.douyin.covers.landscape={...m.platforms.douyin.covers.portrait,orientation:'horizontal',path:'wrong-cover.png'};
  assert.equal(assess([instruction('发布前封面文字不得压脸。')],'douyin',m).code,'COVER_FACE_SAFETY_UNKNOWN');
});

test('inclusive decimal thresholds preserve every digit supplied by the owner',()=>{
  const audio=instructionText=>assess([instruction('发布前'+instructionText+'。')]);
  assert.equal(audio('综合响度必须达到 -16.10 ±0.01 LUFS'),null);
  assert.equal(audio('综合响度必须达到 -16.08 ±0.01 LUFS'),null);
  assert.equal(audio('综合响度必须达到 -16.10 ±0.009999999999999999999 LUFS').code,'LOUDNESS_TARGET_MISSED');
  assert.equal(audio('综合响度必须达到 -16.10 ±0.010000000000000000001 LUFS'),null);
  assert.equal(audio('综合响度必须达到 -16.090000000000000001 ±0 LUFS').code,'LOUDNESS_TARGET_MISSED');
  assert.equal(audio('综合响度必须达到 -16.090000000000000000 ±0 LUFS'),null);
  assert.equal(audio('真峰值必须不高于 -1.490000000000000000001 dBTP').code,'TRUE_PEAK_LIMIT_EXCEEDED');
  assert.equal(audio('真峰值必须不高于 -1.489999999999999999999 dBTP'),null);
});

test('version separators and polite requests preserve all five explicit checks',()=>{
  for(const [text,code] of [
    ['发布前必须人工复听全部疑词','ASR_HUMAN_REVIEW_REQUIRED'],
    ['抖音发布前封面文字不得压脸','COVER_FACE_TEXT_OVERLAP'],
    ['发布前真峰值必须不高于 -1.50 dBTP','TRUE_PEAK_LIMIT_EXCEEDED'],
    ['发布前综合响度必须达到 -12 ±0.1 LUFS','LOUDNESS_TARGET_MISSED'],
    ['发布前必须人工确认5秒处口型匹配','LIP_SYNC_REVIEW_REQUIRED'],
    ['请在发布前务必人工复听全部疑词','ASR_HUMAN_REVIEW_REQUIRED'],
  ]){
    for(const sep of ['，',', ', '：',' '])
      assert.equal(assess([human('作品 work-qc V1'+sep+text+'。')])?.code,code,text);
  }
  assert.equal(assess([human('作品 work-qc V1，抖音发布前封面文字不得压脸。')],'kuaishou'),null);
});

test('confirming a time clears only that point in either order, including on reopen',()=>{
  const a=instruction('发布前必须人工确认5秒处口型匹配。',1);
  const b=instruction('发布前必须人工确认10秒处口型匹配。',2);
  const done=instruction('我已人工确认10秒处口型匹配，允许发布。',3);
  for(const pair of [[a,b],[b,a]]){
    const history=structuredClone([...pair,done]);
    assert.equal(assess(history)?.sourceSeq,1);
    assert.equal(assess([...history,instruction('我已人工确认5.0秒处口型匹配。',4)]),null);
  }
  assert.ok(assess([a,b,instruction('我接受本版这处口型差异，保留原片并发布。',3)]));
  assert.equal(assess([a,b,instruction('取消口型门槛。',3)]),null);
  assert.ok(assess([a,b,instruction('抖音我已人工确认5秒处口型匹配。',3),done],'kuaishou'));
});

test('parallel conditions survive a partial release and stay scoped to their platform',()=>{
  const asr='发布前必须人工复听全部疑词。',lip='发布前必须人工确认5秒处口型匹配。';
  const clear=instruction('取消疑词听辨门槛。',2);
  const pair=instruction(asr+lip);
  assert.equal(assess([pair])?.quality,'asr');
  assert.equal(assess([pair,clear])?.quality,'lip');
  const separate=instruction('抖音'+asr+'快手'+lip);
  assert.equal(assess([separate])?.quality,'asr');
  assert.equal(assess([separate],'kuaishou')?.quality,'lip');
  assert.equal(assess([separate],'wechat_channels'),null);
  const together=instruction('抖音发布前必须人工复听全部疑词，并且必须人工确认5秒处口型匹配。');
  assert.equal(assess([together,clear])?.quality,'lip');
  assert.equal(assess([together],'kuaishou'),null);
  for(const text of ['举例：“'+asr+lip+'”','不要执行。'+asr,'并不要求'+asr,'以下是文案，'+asr])
    assert.equal(assess([instruction(text)]),null,text);
  assert.ok(assess([pair,instruction('引用示例。取消疑词听辨门槛。取消口型门槛。',2)]));
  assert.ok(assess([instruction(lip),instruction('取消口型门槛，但这只是假设。',2)]));
});

test('equivalent times match without rounding a different requested observation',()=>{
  const timed=instruction('发布前必须人工确认5.00000000000000001秒处口型匹配。');
  assert.ok(assess([timed,instruction('我已人工确认5秒处口型匹配。',2)]));
  assert.equal(assess([timed,instruction('我已人工确认05.000000000000000010秒处口型匹配。',2)]),null);
});

test('a joined time list and spaced instructions retain each unresolved point',()=>{
  const five=instruction('我已人工确认5秒处口型匹配。',2);
  const ten=instruction('我已人工确认10秒处口型匹配。',3);
  for(const line of ['发布前必须人工确认5秒和10秒处口型匹配。','发布前必须人工确认5秒处口型匹配； 同时 发布前必须人工确认10秒处口型匹配。']){
    const request=instruction(line);
    assert.equal(assess([request,five])?.quality,'lip',line);
    assert.equal(assess([request,ten])?.quality,'lip',line);
    assert.equal(assess([request,five,ten]),null);
  }
});

test('a general check and a named point remain independent on partial approval',()=>{
  const both=instruction('发布前必须人工确认口型匹配，发布前必须人工确认5秒处口型匹配。');
  const whole=instruction('我已人工确认本版全部口型匹配。',2);
  const five=instruction('我已人工确认5秒处口型匹配。',3);
  assert.ok(assess([both,whole]));
  assert.ok(assess([both,five]));
  assert.equal(assess([both,whole,five]),null);
  const embedded=instruction('取消口型门槛。',4);embedded.data.source.injected=true;
  assert.ok(assess([both,embedded]));
});
