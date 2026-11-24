import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import * as disk from '../../app/input/packages/dsh-local-media-drawing/media-disk.mjs';
const media=fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url));
const fps=30000/1001,seconds=32363/fps;
const input={mode:'final',source:{kind:'video',path:'/fixture/source.mp4',sha256:'a'.repeat(64)},outputRoot:'/fixture/output',
 editing:{selection:{mode:'keep-words',ranges:[{startSeconds:731.34,endSeconds:779.8}]}},content:{},
 snapshot:{ingest:{clock:{frameCount:32363,frameRate:{numerator:30000,denominator:1001},durationSeconds:seconds}},
 targets:[{kind:'editing'},{kind:'subtitle'},{kind:'cover',platform:'douyin',orientation:'vertical'}],
 styles:{covers:{douyin:{vertical:{canvas:{width:1080,height:1440}}}}}}};
const facts={sourceKind:'video',sourceSha256:'a'.repeat(64),width:1080,height:1920,durationSeconds:seconds,sourceBytes:3896979842,transcriptBytes:919532,cueUpperBound:99,sampleRate:48000,channels:2};
test('48.46 second selected edit budgets retained output rather than the entire 1079 second source',()=>{
 const p=disk.estimateMediaDisk(input,facts);
 const expected=(Math.ceil(779.8*fps-1e-8)-Math.floor(731.34*fps+1e-8))/fps;
 assert.ok(Math.abs(p.inputs.outputDurationUpperBoundSeconds-expected)<1e-9,p.inputs.outputDurationUpperBoundSeconds);
 assert.equal(p.inputs.nativePcmEstimateBytes,Math.ceil(seconds*48000*2*2));
 const required=(BigInt(p.retainedBytes+p.scratchBytes)*6n+4n)/5n+67108864n;
 assert.ok(required<15225053184n,required.toString());
});
test('cue bound includes retained words only, with crossing words conservatively counted for later rejection',()=>{
 const selected=Array.from({length:99},(_,i)=>({start:732+i*.4,end:732.2+i*.4}));
 const outside=Array.from({length:2340},(_,i)=>({start:i*.2,end:i*.2+.1}));
 assert.equal(disk.subtitleCueUpperBound(input,[...outside,...selected],seconds),99);
 assert.equal(disk.subtitleCueUpperBound(input,[...selected,{start:731,end:732}],seconds),100);
 assert.throws(()=>disk.subtitleCueUpperBound(input,[{start:NaN,end:1}],seconds));
});
test('task3 authored subtitle budget counts all five display pages in Host and worker',()=>{
 const actual=JSON.parse(readFileSync(new URL('./fixtures/task3-authored-subtitles.json',import.meta.url)));
 const words=actual.words.map(w=>({text:w.word,start:w.start,end:w.end}));
 const request={mode:'final',source:input.source,content:{subtitleCues:words},snapshot:{targets:[{kind:'subtitle'}],styles:{subtitle:actual.style}}};
 const bound=disk.subtitleCueUpperBound(request,words,15.083333333333334);
 assert.equal(bound,5);
 const resourceFacts={...facts,width:720,height:1280,durationSeconds:15.083333333333334};
 const previous=disk.estimateMediaDisk(request,{...resourceFacts,cueUpperBound:3});
 const paginated=disk.estimateMediaDisk(request,{...resourceFacts,cueUpperBound:bound});
 assert.ok(paginated.retainedBytes-previous.retainedBytes>=720*1280*4*2*(5-3));
 const r=spawnSync('python3',['-B','-',media],{encoding:'utf8',input:`import sys,json\nsys.path.insert(0,sys.argv[1])\nfrom render_editing import disk_timeline\nfrom render_subtitle_png import timeline_cues\nv=json.loads(${JSON.stringify(JSON.stringify({request,words:actual.words}))})\nrequest=v['request'];words=v['words']\ntranscript={'schema_version':'baishang-local-wav-transcript.v1','status':'TRANSCRIBED_NOT_QC','source':{'sha256':'a'*64,'samples':16*16000},'words':words,'segments':[{'words':[word]} for word in words]}\ncues,_=timeline_cues([transcript],request['snapshot']['styles']['subtitle'],authored=True)\nbound=disk_timeline(request,24,362,request['content']['subtitleCues'])['cueUpperBound']\nassert bound==len(cues)==5,(bound,cues)\n`});
 assert.equal(r.status,0,r.stderr+r.stdout);
 // A cut only retains the second and third original cues, which render three pages.
 request.clip={startSeconds:8,endSeconds:15};
 assert.equal(disk.subtitleCueUpperBound(request,words,15.083333333333334),3);
 delete request.content.subtitleCues;
 assert.equal(disk.subtitleCueUpperBound(request,words,15.083333333333334),2);
});
test('authored page bounds retain ratio, visible text, newline and layered cue behavior',()=>{
 const fixture=JSON.parse(readFileSync(new URL('./fixtures/task3-authored-subtitles.json',import.meta.url)));
 const cases=[];
 for(const mode of ['ratio','display','newline','layers']){
  const words=fixture.words.map(w=>({text:w.word,start:w.start,end:w.end}));
  const request={content:{subtitleCues:words},snapshot:{targets:[{kind:'subtitle'}],styles:{subtitle:fixture.style}}};
  if(mode==='ratio'){request.snapshot.targets[0].ratio='16:9';request.snapshot.styles.subtitleRatios={'16:9':{...fixture.style,maxCharsPerLine:5}};}
  if(mode==='display')request.subtitleDisplay={units:words.map((w,i)=>({text:i===0?'大陈'.repeat(20):w.text}))};
  if(mode==='newline')words[0].text='大陈，真要按下去？\n这是我们最后的机会了';
  if(mode==='layers')words[0].layers=[{trackId:'speech',text:words[0].text,layout:{x:.5,y:.8}}];
  cases.push({request,host:disk.subtitleCueUpperBound(request,words,15.083333333333334)});
 }
 const r=spawnSync('python3',['-B','-',media],{encoding:'utf8',input:`import sys,json,base64\nsys.path.insert(0,sys.argv[1])\nfrom render_editing import disk_timeline\nfrom render_settings import subtitle_style\nfrom render_subtitle_png import timeline_cues\ncases=json.loads(base64.b64decode('${Buffer.from(JSON.stringify(cases)).toString('base64')}'))\nfor case in cases:\n request=case['request'];raw=request['content']['subtitleCues'];words=[{**w,'word':w['text']} for w in raw]\n transcript={'schema_version':'baishang-local-wav-transcript.v1','status':'TRANSCRIBED_NOT_QC','source':{'sha256':'a'*64,'samples':16*16000},'words':words,'segments':[{'words':[w]} for w in words]}\n units=request.get('subtitleDisplay',{}).get('units')\n cues,_=timeline_cues([transcript],subtitle_style(request['snapshot'],request['snapshot']['targets'][0]),authored=True,display_units=units,source_indices=list(range(len(words))) if units else None)\n worker=disk_timeline(request,24,362,raw)['cueUpperBound']\n assert worker==case['host'] and worker>=len(cues),(worker,case['host'],cues)\n`});
 assert.equal(r.status,0,r.stderr+r.stdout);
});
test('Host and worker agree for keep, remove, keep-words, clip and speed at fractional frame rate',()=>{
 const cases=[];
 for(const mode of ['keep','remove','keep-words'])for(const speed of [.25,1,4])for(const clipped of [false,true]){
  const x=structuredClone(input);x.editing={selection:{mode,ranges:[{startSeconds:12.1,endSeconds:13.4},{startSeconds:15,endSeconds:16.2}]},speed};
  if(clipped)x.clip={startSeconds:10,endSeconds:20};
  const words=[{start:5,end:6},{start:12.2,end:12.4},{start:15.1,end:15.2},{start:18,end:19}];
  cases.push({input:x,words,host:disk.retainedMediaTimeline(x,seconds),cues:disk.subtitleCueUpperBound(x,words,seconds)});
 }
 const r=spawnSync('python3',['-B','-',media],{encoding:'utf8',input:`import sys,json\nsys.dont_write_bytecode=True\nsys.path.insert(0,sys.argv[1])\nfrom render_editing import disk_timeline\ncases=json.loads(${JSON.stringify(JSON.stringify(cases))})\nfor c in cases:\n t=disk_timeline(c['input'],30000/1001,32363,c['words'])\n assert abs(t['outputDurationUpperBoundSeconds']-c['host']['outputDurationUpperBoundSeconds'])<1e-9,(t,c['host'])\n assert t['cueUpperBound']==c['cues'],(t,c['cues'])\n`});
 assert.equal(r.status,0,r.stderr+r.stdout);
});
test('invalid or unmappable ranges never reduce the estimate',()=>{
 for(const selection of [{mode:'keep',ranges:[]},{mode:'keep',ranges:[{startSeconds:5,endSeconds:4}]},{mode:'keep',ranges:[{startSeconds:seconds,endSeconds:seconds+1}]},{mode:'remove',ranges:[{startSeconds:0,endSeconds:seconds}]}]){
  const x=structuredClone(input);x.editing.selection=selection;assert.throws(()=>disk.estimateMediaDisk(x,facts));
 }
});
test('original source analysis scratch is retained and time-stretched output changes only output storage',()=>{
 const whole=structuredClone(input);delete whole.editing.selection;
 const original=disk.estimateMediaDisk(whole,facts),selected=disk.estimateMediaDisk(input,facts);
 assert.equal(original.scratchBytes,selected.scratchBytes);
 const fast=structuredClone(input);fast.editing.speed=2;
 assert.equal(disk.estimateMediaDisk(fast,facts).inputs.outputDurationUpperBoundSeconds,selected.inputs.outputDurationUpperBoundSeconds/2);
});
test('actual preparation counts selected transcript words and checks identities after reading',async()=>{
 const code=readFileSync(media+'video-settings.mjs','utf8');
 const body=code.slice(code.indexOf('export async function prepareVideoSettings('),code.indexOf('export async function renderVideoSettings(')).replace('export ','');
 const words=[{start:1,end:2},{start:732,end:733},{start:780,end:781}];
 const x=structuredClone(input);x.snapshot.fonts=[];x.snapshot.rendererIdentity={};x.runtime={ffmpeg:{path:'/ffmpeg'},ffprobe:{path:'/ffprobe'}};x.content.transcripts=[{path:'/transcript'}];
 let changed=false,reads=0,checks=0;
 const identity=p=>({path:p,size:100,mtimeMs:changed&&p==='/transcript'?2:1});
 const deps={validateInput(){},assertEditingColorSupported:disk.assertEditingColorSupported,
  rendererIdentity:async()=>({identity:{},identities:[]}),sorted:v=>v,
  fs:{lstat:async p=>identity(p),readFile:async()=>{reads++;return JSON.stringify({words});}},verify:async()=>{},
  sameFileIdentity:(a,b)=>a.mtimeMs===b.mtimeMs,fileIdentity:(p,s)=>({...s,path:p}),python:async()=>({}),
  fail:code=>{throw Error(code)},subtitleCueUpperBound:disk.subtitleCueUpperBound,preparationSha256:()=>'',imageDimensions:()=>{throw Error('unexpected image')}};
 const prepare=new Function(...Object.keys(deps),body+';return prepareVideoSettings;')(...Object.values(deps));
 const result=await prepare(x,{check(){checks++;}});
 assert.equal(result.diskInputs.cueUpperBound,1);assert.equal(reads,1);assert.ok(checks>5);
 deps.fs.readFile=async()=>{changed=true;return JSON.stringify({words});};
 await assert.rejects(prepare(x),/RESOURCE_CHANGED/);
});
