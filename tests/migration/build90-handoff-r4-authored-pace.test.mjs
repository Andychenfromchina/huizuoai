import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {mod,createWorld} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';

const cues=[{text:'先固定底座，再检查连接。',start:0,end:1}];
const authored=(kind,file='/ordinary-fixture/captions.srt')=>kind==='subtitleCues'?{subtitleCues:structuredClone(cues)}
  :kind==='subtitleTracks'?{subtitleTracks:[{id:'dialogue',layout:{},cues:structuredClone(cues)}]}:{subtitleFile:file};
const kinds=['subtitleCues','subtitleTracks','subtitleFile'];
const value=v=>({value:v,content:[{type:'text',text:JSON.stringify(v)}]});

for(const kind of kinds)test('B18 authored '+kind+' defaults to preserve before dependency admission',()=>{
  const input={...authored(kind),covers:[]},before=structuredClone(input),styles=createWorld().styles;
  styles.editing.pause='moderate';
  assert.equal(mod.settings.effectiveEditRequest(input).editing?.pause,'preserve');
  const required=mod.settings.requiredEditCapabilities(input,styles);
  assert.equal(required.autoEditor,false);assert.equal(required.asr,false);
  assert.deepEqual(input,before);assert.equal(styles.editing.pause,'moderate');
});

async function fixture(t,kind,pause){
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const f=readinessFixture(t,{pause:'moderate',asr:'missing',text:'按照现有作者字幕剪辑这个原视频'});
  const source=f.pin('source.mp4','inert original media'),subtitle=f.pin('captions.srt','1\n00:00:00,000 --> 00:00:01,000\n先固定底座，再检查连接。\n');
  const calls=[],execute=f.host.ctx.tools.execute;
  f.host.ctx.tools.execute=async input=>{
    if(input.name==='baishang_local_exec'&&input.arguments.source_hash){
      const p=input.arguments.source_hash.path;assert.ok(p.startsWith(f.cwd+'/'));
      const sha=createHash('sha256').update(readFileSync(p)).digest('hex');
      return value({status:'COMPLETED',exit_code:0,stdout:sha+'  '+p});
    }
    if(input.name==='video_settings_render'){
      calls.push(structuredClone(input.arguments.request));
      return value({ok:false,error:{code:'R4_MEDIA_BOUNDARY',execution:{state:'NOT_STARTED'}}});
    }
    return execute(input);
  };
  const args={source:source.path,...authored(kind,subtitle.path),covers:[],...(pause?{editing:{pause}}:{})};
  return {...f,calls,args};
}

for(const kind of kinds)for(const pause of [undefined,'tight'])test('B18 actual Host patches authored '+kind+' pace '+(pause??'default'),async t=>{
  const f=await fixture(t,kind,pause),before=structuredClone(f.args),response=await f.host.produce(f.args);
  assert.equal(f.calls.length,1,'original Host must reach the controlled media boundary: '+JSON.stringify(response));
  const patches=f.host.hostCalls('video_settings').filter(c=>c.args.request.action==='patchDraft'&&c.args.request.ref.draftId==='draft-editing');
  assert.equal(patches.length,1,JSON.stringify(f.host.hostCalls('video_settings')));
  assert.equal(patches[0].args.request.patch.pause,pause??'preserve');
  assert.equal(f.observed.at(-1).requirements.autoEditor,pause!==undefined);
  assert.equal(f.observed.at(-1).requirements.asr,false);
  const content=f.calls[0].content;
  assert.ok(content[kind==='subtitleTracks'?'subtitleCues':kind],kind);
  if(kind==='subtitleTracks')assert.ok(JSON.stringify(content.subtitleCues).includes(cues[0].text));
  if(kind==='subtitleCues')assert.deepEqual(content.subtitleCues,cues);
  if(kind==='subtitleFile')assert.equal(content.subtitleFile.sha256,createHash('sha256').update(readFileSync(f.args.subtitleFile)).digest('hex'));
  assert.deepEqual(f.args,before);
  assert.equal(f.world.executed??0,0);assert.equal(f.host.hostCalls('platform_publish_execute').length,0);
});

test('B18 explicit authored pace stays explicit, including honest downstream refusal choices',()=>{
  const styles=createWorld().styles;styles.editing.pause='moderate';
  for(const kind of kinds)for(const pause of ['preserve','moderate','tight']){
    const input={...authored(kind),covers:[],editing:{pause,speed:1}},before=structuredClone(input);
    assert.deepEqual(mod.settings.effectiveEditRequest(input).editing,input.editing);
    assert.equal(mod.settings.requiredEditCapabilities(input,styles).autoEditor,pause!=='preserve');
    assert.deepEqual(input,before);
  }
});

test('B18 ordinary editing retains the saved pacing and original capability requirements',()=>{
  for(const pause of ['preserve','moderate','tight']){
    const styles=createWorld().styles;styles.editing.pause=pause;
    const input={covers:[]};assert.equal(mod.settings.effectiveEditRequest(input).editing,undefined);
    const required=mod.settings.requiredEditCapabilities(input,styles);
    assert.equal(required.autoEditor,pause!=='preserve');assert.equal(required.asr,true);
    assert.equal(styles.editing.pause,pause);
  }
});

test('B18 keeps existing trim, source-copy and explicit/default cover behavior',()=>{
  const trim=mod.settings.effectiveEditRequest({trim:{startSeconds:0,endSeconds:1}});
  assert.equal(trim.editing.pause,'preserve');assert.equal(trim.editing.audio.loudness.enabled,false);assert.deepEqual(trim.covers,[]);
  const copy=mod.settings.effectiveEditRequest({editing:{outputEncoding:{codec:'source-copy'}}});
  assert.equal(copy.sourceCopy,true);assert.equal(copy.editing.pause,'preserve');assert.equal(copy.subtitles,false);
  assert.equal(copy.editing.audio.loudness.enabled,false);assert.deepEqual(copy.covers,[]);
  const covers=[{platform:'wechat_channels',orientation:'vertical'}];
  assert.deepEqual(mod.settings.effectiveEditRequest({...authored('subtitleCues'),covers}).covers,covers);
  assert.deepEqual(mod.settings.effectiveEditRequest({...authored('subtitleCues'),platforms:['douyin']}).covers,
    [{platform:'douyin',orientation:'vertical'},{platform:'douyin',orientation:'horizontal'}]);
});
