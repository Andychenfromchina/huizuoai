// G-R8 (PRD R8, R1.3; acceptance A0 「就绪检查 10 秒内给出结论」): the readiness check keeps its 10 s budget by doing
// only light work. A task that needs ASR is checked against a 3,000-file runtime through the REAL readiness service
// and the REAL media readiness (dsh-local-media-drawing readMediaReadiness), with a caller check that costs what the
// Host's full owner/session/service chain costs. The full runtime hash is not inside the budget.
//
// Owner of the behaviour: chat E (R8 engine side: port HF3 + HF5, launch prewarm). Chat B keeps the service bound (F05).
// RED on 801b1202: every file and every 64 KiB chunk awaits the full caller check (HF3: 15,201 checks for 3,000 files),
//   so the check takes seconds and, with the Host's real chain, runs out of its budget.
// GREEN: the check answers READY in < 3 s with < 50 full caller checks; a changed runtime file is still refused (at once,
//   or by the background full verification within 10 s of the first check).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,realpathSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {sha,mountReadiness,OWNER,SESSION} from './lib/env.mjs';
const {readMediaReadiness}=await import('../../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');

const FILES=3000,CHECK_COST_MS=0.3;
// The media readiness accepts ASR only on macOS (the shipped platform); the fixture stands in for it on Linux CI.
function onMacOS(t){
  const platform=Object.getOwnPropertyDescriptor(process,'platform'),release=os.release;
  Object.defineProperty(process,'platform',{value:'darwin'});os.release=()=>'24.1.0';
  t.after(()=>{Object.defineProperty(process,'platform',platform);os.release=release;});
}
function runtimeFixture(t){
  const cwd=realpathSync(mkdtempSync(join(os.tmpdir(),'r71-g-r8-')));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const pin=(name,bytes,mode=0o644)=>{const path=join(cwd,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);chmodSync(path,mode);return {path,bytes:Buffer.byteLength(bytes),sha256:sha(bytes)};};
  const binary=pin('ffmpeg','inert executable fixture, never run',0o755),runtime={ffmpeg:binary,ffprobe:binary};
  const python=pin('asr/python/bin/python','inert python fixture',0o755),model=pin('asr/model.bin',Buffer.alloc(3*1024*1024,7));
  const relative=(p,base)=>({path:p.path.slice(join(cwd,base).length+1),bytes:p.bytes,sha256:p.sha256});
  const vendor=[];for(let i=0;i<FILES;i++)vendor.push(relative(pin(`asr/vendor/pkg${i%30}/m${i}.py`,'module '+i),'asr/vendor'));
  const manifest={schema:'huizuo-asr-runtime.v2',platform:'darwin',machine:process.arch,
    python:{prefix:'python',path:'python/bin/python',sha256:python.sha256,files:[relative(python,'asr/python')]},
    vendor:{path:'vendor',files:vendor},model:{...relative(model,'asr')}};
  const asrRuntime={runtimeManifest:pin('asr/runtime.json',JSON.stringify(manifest)),worker:pin('asr/worker.mjs','fixture worker'),producer:pin('asr/producer.py','fixture producer')};
  return {cwd,runtime,asrRuntime};
}
// The real readiness service over bindings whose media readiness is the real one on the fixture runtime. The caller
// check passed down costs CHECK_COST_MS, as the Host's chain does (owner, business session, ~90 service identities, the
// session's human message digest).
function service(t,f){
  const services=new Map(),dispose=[],owner=()=>({accountOwner:{...OWNER},assertCurrent(){}});
  const ctx={on(){},effect(fn){const d=fn();if(typeof d==='function')dispose.push(d);},inject(){},get:n=>services.get(n),provide:(n,v)=>services.set(n,v)};
  const session={header:{id:SESSION,cwd:f.cwd,accountOwner:{...OWNER}}};
  services.set('membershipSession',{captureBusinessSession:owner});services.set('sessions',{get:id=>id===SESSION?session:undefined});
  services.set('videoSettings',{call:async()=>({ok:true,styles:{},fonts:[{fontId:'f',available:true,chineseRecommended:true}]})});
  const counted={checks:0};
  const bindings=Object.freeze({captureGenerationOwner:owner,generationReadiness:async()=>({ffmpeg:{state:'ready'}}),
    mediaReadiness:(_c,options)=>readMediaReadiness({directories:{materials:f.cwd,output:f.cwd,storage:f.cwd},asrRuntime:f.asrRuntime,runtime:f.runtime,
      requirements:options.requirements,signal:options.signal,assertCurrent:async()=>{counted.checks++;const end=performance.now()+CHECK_COST_MS;while(performance.now()<end);await options.assertCurrent();}})});
  services.set('videoSettingsBindings',bindings);mountReadiness(ctx,bindings,{});
  t.after(()=>{for(const d of dispose)d();});
  const check=()=>services.get('baishangReadiness').check({pipeline:'edit',materials:'file'},{sessionId:SESSION,requirements:{fontIds:[],asr:true,autoEditor:false}});
  return {check,counted};
}
const asrItem=r=>r.items.find(x=>x.id==='asr');

test('G-R8 an ASR task\'s readiness answers within its budget without hashing the whole runtime',{timeout:30000},async t=>{
  onMacOS(t);const f=runtimeFixture(t),s=service(t,f),start=performance.now();
  const r=await s.check(),ms=performance.now()-start;
  assert.equal(asrItem(r)?.state,'ready',JSON.stringify(r.items));
  assert.ok(s.counted.checks<50,`R8: ${s.counted.checks} full caller checks for ${FILES} files (HF3 measured 15,201 on Build90)`);
  assert.ok(ms<3000,`R8: ${Math.round(ms)} ms; the 10 s budget must hold inside the busy app, so the light check must be fast offline`);
});

test('G-R8 kept: a changed runtime file is refused, at once or by the background verification within 10 s',{timeout:40000},async t=>{
  onMacOS(t);const f=runtimeFixture(t),s=service(t,f);
  writeFileSync(join(f.cwd,'asr/vendor/pkg7/m1777.py'),'module 1777 changed'); // same-size edits are the HF5 trade-off; this one changes the size too
  const start=performance.now();let r;
  for(;;){r=await s.check();if(asrItem(r)?.state==='blocked'||performance.now()-start>10000)break;await new Promise(x=>setTimeout(x,200));}
  assert.equal(asrItem(r)?.state,'blocked','a changed runtime file is never READY: '+JSON.stringify(asrItem(r)));
  assert.equal(r.state,'blocked');
});

test('G-R8 kept: a changed worker pin is refused at once',{timeout:30000},async t=>{
  onMacOS(t);const f=runtimeFixture(t),s=service(t,f);writeFileSync(f.asrRuntime.worker.path,'changed worker');
  const r=await s.check();assert.equal(asrItem(r)?.state,'blocked',JSON.stringify(asrItem(r)));
});
