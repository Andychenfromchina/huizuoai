import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import * as disk from '../../app/input/packages/dsh-local-media-drawing/media-disk.mjs';
const media=new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url).pathname;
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
