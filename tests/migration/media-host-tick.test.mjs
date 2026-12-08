import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isIngestInitialPreflightRejection} from '../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs';
import {estimateIngestDisk} from '../../app/input/packages/dsh-local-media-drawing/media-disk.mjs';
import {createWriterControl} from '../../app/input/packages/dsh-local-media-drawing/writer-control.mjs';

const source=await readFile(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
const names=['prepareComposition','verifyComposition','prepareIngest','verifyIngest'];
const pinStart=source.indexOf('function taskSnapshotPin(');
const pinSource=pinStart<0?'':source.slice(pinStart,source.indexOf('\nfunction defaultSessionFailure(',pinStart));

async function exercise(name,change,legacy=false) {
  let full=0,ticks=0,revoked=false,snapshot={sha256:'original'};
  const controller=new AbortController();
  const ownerCheck=()=>{if(revoked)throw Error('OWNER_CHANGED');};
  const verify=async(value,options)=>{
    await options.assertCurrent();
    if(legacy) assert.equal(options.assertTick,undefined);
    else {
      assert.equal(typeof options.assertTick,'function','Host must forward the cheap callback');
      await options.assertTick();
    }
    await options.assertCurrent();
    return value;
  };
  const start=source.indexOf('    async '+name+'(');
  const end=source.indexOf('\n    async ',start+1);
  assert.ok(start>=0&&end>start);
  const run=vm.runInNewContext(pinSource+'\n({'+source.slice(start,end)+'})',{
    AbortSignal,join,controller,config:{root:'/member-settings'},writers:new Set(),
    captureOwner:()=>({assertCurrent:ownerCheck,accountOwner:'owner'}),digest:v=>v,
    lstat:async()=>({size:6,isFile:()=>true,isSymbolicLink:()=>false}),estimateIngestDisk,isIngestInitialPreflightRejection,mediaBudgets:new Map(),allDiskPlans:()=>[],
    ctx:{get:()=>({current:()=>snapshot})},fail:code=>{throw Error(code);},
    mediaComposition:{prepare:verify,verify},mediaIngest:{prepare:verify,verify},
    // The Host settlement boundary: proof is only consulted after a returned failure.
    proveIngestDiskSettlement:async()=>false,
    diskSettlementAuthority:()=>({signal:controller.signal,check:async()=>{}}),
  })[name];
  await run({path:'/fixture/source',clock:{durationSeconds:1}},{durationSeconds:1,signal:new AbortController().signal,
    assertCurrent:async()=>{full++;},
    ...(!legacy?{assertTick:async()=>{ticks++;change?.({revoke:()=>{revoked=true;},abort:()=>controller.abort(Error('CANCELLED')),drift:()=>{snapshot={sha256:'changed'};}});}}:{}),
  });
  return {full,ticks};
}

test('all media Host bindings preserve full boundaries and forward cheap ticks',async()=>{
  for(const name of names)assert.deepEqual(await exercise(name),{full:name==='prepareIngest'?4:2,ticks:1},name);
});
test('all media Host ticks reject changed owner identity',async()=>{
  for(const name of names)await assert.rejects(exercise(name,s=>s.revoke()),/OWNER_CHANGED/,name);
});
test('all media Host ticks reject task snapshot drift',async()=>{
  for(const name of names)await assert.rejects(exercise(name,s=>s.drift()),/TASK_SETTINGS_DRIFT/,name);
});
test('all media Host bindings stop when the Host cancels during a tick',async()=>{
  for(const name of names)await assert.rejects(exercise(name,s=>s.abort()),/CANCELLED/,name);
});
test('all media Host bindings retain full checks for callers without ticks',async()=>{
  for(const name of names)assert.deepEqual(await exercise(name,undefined,true),{full:name==='prepareIngest'?4:2,ticks:0},name);
});

test('WorkService technical QC checks current authority and the original file on both sides of the measurement',async t=>{
  const fs=await import('node:fs/promises');
  const {createHash}=await import('node:crypto');
  const {tmpdir}=await import('node:os');
  const dir=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'qc-existing-final-')));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const path=join(dir,'final.mp4'),original=Buffer.from('bound completed video');
  const sha256=createHash('sha256').update(original).digest('hex');
  const sourceFile={path,sha256},pin={path:join(dir,'fixed-runner'),sha256,bytes:original.length};
  await fs.writeFile(pin.path,original);
  const input={source:sourceFile,durationSeconds:1.25,loudness:{integratedLufs:-16}};
  const config={runtime:{bundledPython:pin,ffmpeg:pin},implementation:{files:[{role:'draw-python',...pin}]}};
  const result={schemaVersion:1,state:'NOT_RUN',_reason:'EDIT_TECHNICAL_QC_PARSE_FAILED'};
  const start=source.indexOf('    async measureTechnicalQc(');
  assert.notEqual(start,-1,'the WorkService media binding must provide same-file technical QC');
  const method=source.slice(start,source.indexOf('\n    async ',start+1));
  const control=new AbortController(),writers=new Set();let runs=0,changed=false,revoked=false,unknown=false;
  const writerControl=createWriterControl(config,{runProcess:async (_exe,argv)=>{
    ++runs;assert.deepEqual(argv.slice(0,4),['-I','-B',pin.path,'technical-qc']);
    assert.equal(JSON.parse(argv[4]).source.sha256,sha256);
    if(changed)await fs.writeFile(path,'swapped output');
    return {stdout:JSON.stringify(result),exitCode:0,signal:null,processControl:{schemaVersion:1,directChildReaped:true,closeObserved:true,
      processGroup:1,groupState:'ABSENT',quiescence:unknown?'UNKNOWN':'GROUP_STOPPED',writerTree:'NOT_PROVEN',terminationGraceMs:2000,drainGraceMs:3000,elapsedMs:5,secondary:[]}};
  }});
  const binding=vm.runInNewContext('({'+method+'})',{AbortSignal,controller:control,writers,writerControl,fail:code=>{throw Error(code)}});
  const owner={assertCurrent:()=>{if(revoked)throw Error('MEMBER_CHANGED')}};
  const options={signal:control.signal,assertCurrent:async()=>owner.assertCurrent()};
  await fs.writeFile(path,original);
  assert.deepEqual(await binding.measureTechnicalQc(input,owner,options),result);assert.equal(runs,1);
  unknown=true;await assert.rejects(binding.measureTechnicalQc(input,owner,options),{code:'EDIT_WRITER_UNKNOWN'});unknown=false;
  changed=true;await assert.rejects(binding.measureTechnicalQc(input,owner,options));assert.equal(runs,3);
  await assert.rejects(binding.measureTechnicalQc(input,owner,options));assert.equal(runs,3);
  revoked=true;await assert.rejects(binding.measureTechnicalQc(input,owner,options),/MEMBER_CHANGED/);assert.equal(runs,3);
  revoked=false;control.abort();await assert.rejects(binding.measureTechnicalQc(input,owner,options));assert.equal(runs,3);
  assert.equal(writers.size,0);
});

test('long video RPCs keep the original HTTP response open until completion or cancellation', async () => {
  const start = source.indexOf("  ctx.on('connection/request'");
  assert.notEqual(start, -1, 'video work needs a processing response while awaiting its original result');
  const registration = source.slice(start, source.indexOf('\n  });', start) + 6);
  let listener, tick, cleanup = 0;
  vm.runInNewContext(registration, {
    ctx: { on: (_, run) => { listener = run; } },
    setInterval: (fn, ms) => { assert.equal(ms, 60_000); tick = fn; return {unref(){}}; },
    clearInterval: () => { cleanup++; }, URL,
  });
  for (const route of ['works', 'call']) {
    let progress = 0, calls = 0;
    const response = {writeProcessing() { progress++; }};
    await listener({method:'POST',url:'/api/videoSettings/'+route}, response, async () => {
      calls++; tick(); tick(); response.headersSent = true; tick();
    });
    assert.equal(progress, 2); assert.equal(calls, 1);
  }
  const error = new Error('original request cancelled');
  await assert.rejects(listener({method:'POST',url:'/api/videoSettings/works'}, {destroyed:true}, async () => { tick(); throw error; }), error);
  assert.equal(cleanup,3);
  await listener({method:'POST',url:'/api/other/works'}, {}, async () => {});
  assert.equal(cleanup,3);
});
