// R71 chat C — C1 (PRD R1.2, A0): a readiness check that cannot finish refuses a new task with its cause, keeps a
// saveable record, and the same request runs once the check can finish. Port of claude-b90-hf2 to source.
// Before the fix (2 of 3: TASK_RECORD_UNAVAILABLE, TASK_RUN_BINDING_INVALID swallowed), GREEN with PATCH-R71-C.
// Run from the app test tree: node --test tests/migration/r71-c1-readiness-release.test.mjs
import {mod,createWorld,createHost,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,realpathSync,rmSync,existsSync,symlinkSync,promises as fs} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const {mountReadiness}=await import('../../app/readiness.mjs');
const {readMediaReadiness,prewarmMediaReadiness,verifyAutoEditorRuntime}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

function fixture(t,{failOn=[],hangFonts=false,asr='ready',vendorPackages=0,autoEditor='ready',presentation={localSubtitles:true,localCover:false},pause='preserve',fonts=true,storageAvailable=true,storageLayout,text='生成大陈的5秒介绍视频',afterPrepare=()=>{}}={}){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-t6-r1-readiness-'))),world=createWorld();
 const pin=(name,bytes,mode=0o644)=>{const path=join(cwd,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);chmodSync(path,mode);return {path,bytes:Buffer.byteLength(bytes),sha256:hash(bytes)};};
 const binary=pin('ffmpeg','inert executable fixture, never run',0o755),runtime={ffmpeg:binary,ffprobe:binary};
 // The interpreter stub answers only the readiness JIT probe (`python -I -S -B -c <probe> <vendor>`),
 // which accepts a `JIT_OK 2` line; any other invocation must not look like a working interpreter.
 const python=pin('asr/python/bin/python',['#!/bin/sh',
  '[ $# -eq 6 ] || { echo unexpected-interpreter-arguments >&2; exit 2; }',
  '[ $1 = -I ] && [ $2 = -S ] && [ $3 = -B ] && [ $4 = -c ] || { echo unexpected-interpreter-flags >&2; exit 2; }',
  'echo JIT_OK 2'].join('\n')+'\n',0o755),vendor=pin('asr/vendor/module.py','fixture module'),model=pin('asr/model.bin','fixture weights');
 const relative=(p,root)=>({path:p.path.slice(join(cwd,root).length+1),bytes:p.bytes,sha256:p.sha256});
 const manifest={schema:'huizuo-asr-runtime.v2',platform:process.platform,machine:process.arch,
  python:{prefix:'python',path:'python/bin/python',sha256:python.sha256,files:[relative(python,'asr/python')]},
  vendor:{path:'vendor',files:[relative(vendor,'asr/vendor'),...Array.from({length:vendorPackages},(_,i)=>
   relative(pin(`asr/vendor/pkg${i}/module.py`,'fixture module'),'asr/vendor'))]},model:{...relative(model,'asr')}};
 const asrRuntime={runtimeManifest:pin('asr/runtime.json',JSON.stringify(manifest)),worker:pin('asr/worker.mjs','fixture worker'),producer:pin('asr/producer.py','fixture producer')};
 if(asr==='missing')rmSync(asrRuntime.worker.path);if(asr==='corrupt')writeFileSync(asrRuntime.worker.path,'changed worker');
 const aeRoot=join(cwd,'auto-editor'),ae=pin('auto-editor/bin/auto-editor','inert editor fixture',0o755);
 pin('auto-editor/runtime-manifest.json',JSON.stringify({schema:'huizuo-auto-editor-runtime-candidate.v1',architecture:'arm64',binary:{path:'bin/auto-editor',bytes:ae.bytes,sha256:ae.sha256}}));
 if(autoEditor==='missing')rmSync(ae.path);if(autoEditor==='corrupt')writeFileSync(ae.path,'changed editor');
 world.styles.editing.pause=pause;world.styles.generation.presentation=structuredClone(presentation);world.postprocess.presentation=structuredClone(presentation);
 if(!fonts)world.fonts=[];
 const host=createHost(mod,world,{text,workspace:cwd}),observed=[],dispose=[];
 host.ctx.effect=fn=>{const cleanup=fn();if(typeof cleanup==='function')dispose.push(cleanup);};host.ctx.inject=()=>()=>{};
 const captured=()=>({accountOwner:OWNER,assertCurrent(){if(world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}});
 host.services.set('membershipSession',{captureBusinessSession:captured});
 host.services.set('sessions',host.ctx.sessions);
 host.services.set('videoSettings',{call:async()=>hangFonts?new Promise(()=>{}):({ok:true,styles:structuredClone(world.styles),fonts:structuredClone(world.fonts)})});
 const storage=storageLayout?join(cwd,'attachments','v1'):storageAvailable?cwd:join(cwd,'missing-storage');
 if(storageLayout==='parent')mkdirSync(dirname(storage));
 if(storageLayout==='symlink')symlinkSync(join(cwd,'missing-target'),dirname(storage));
 const original=host.services.get('videoSettingsBindings');
 const bindings={...original,captureGenerationOwner:captured,
  async mediaReadiness(_captured,options){
   // Normal filesystem fixtures replace installation paths, never production
   // runtimes. All ASR pin/tree checks and the AutoEditor verifier are original.
   const required=options.requirements,media=await readMediaReadiness({directories:{materials:cwd,output:cwd,storage},asrRuntime,runtime,
    requirements:required?{...required,autoEditor:false}:undefined,signal:options.signal,assertCurrent:options.assertCurrent});
   if(required?.autoEditor){try{media.autoEditor=await verifyAutoEditorRuntime(aeRoot,options.assertCurrent);}
    catch{media.autoEditor={state:'UNAVAILABLE',code:'AUTO_EDITOR_RUNTIME_UNAVAILABLE',verification:'FAILED'};}}
   observed.push({requirements:structuredClone(required),media:structuredClone(media)});return media;
  },
  async generationReadiness(_captured,{roles}){return {ffmpeg:{state:'ready'},provider:{state:'ready'},credential:{state:'ready'},policy:{state:'ready'},catalog:{state:'ready'},
   roles:{selected:roles.map(subject=>({subject,state:'ready'}))}};},
 };
 host.services.set('videoSettingsBindings',bindings);mountReadiness(host.ctx,bindings,{root:join(cwd,'readiness')});
 assert.equal(host.ctx.get('baishangReadiness').requirementsVersion,1);
 // claude-b90-hf2: the readiness check cannot finish (as on the installed Build90) while it is asked for a capability.
 const real=host.ctx.get('baishangReadiness'),gate={calls:0,thrown:0};
 host.services.set('baishangReadiness',Object.freeze({requirementsVersion:1,last:real.last,async check(request,options){
  if(failOn.includes(++gate.calls)){gate.thrown++;throw Object.assign(new Error('timeout'),{code:'READINESS_TIMEOUT'});}
  return real.check(request,options);}}));
 const execute=host.ctx.tools.execute;
 host.ctx.tools.execute=async batch=>{
  const response=await execute(batch);
  const prepare=batch.calls.find(call=>call.name==='ark_generation_prepare');
  const result=response.results.find(row=>row.callId===prepare?.id)?.result;
  if(result?.value?.job_path){
   // Offline preparation boundary only: preserve the Host's actual dialogue
   // file and pin a physical job so the real final pre-dispatch check reads it.
   const draft=world.written.find(x=>x.path.endsWith('/dialogue-draft.json'));
   const dialogue=pin('ark/dialogue.json',draft.text),frozen=world.prepareBound;
   const job={presentation:structuredClone(frozen.generationPlan.presentation),settings:{ratio:'9:16',duration_seconds:5,generate_audio:true},
    locked_dialogue:{path:'dialogue.json',sha256:dialogue.sha256}};
   const pinned=pin(result.value.job_path,JSON.stringify(job));
   result.value.job_sha256=pinned.sha256;result.value.job_digest=mod.settings.sha256(job);
   result.content=[{type:'text',text:JSON.stringify(result.value)}];
   await afterPrepare({asrRuntime});
  }
  return response;
 };
 t.after(()=>{for(const fn of dispose)fn();rmSync(host.userData,{recursive:true,force:true});rmSync(cwd,{recursive:true,force:true});});
 return {gate,host,world,observed,storage,cwd,asrRuntime,runtime,generation:()=>host.call('seedance_generate',{characters:['大陈'],prompt:'大陈介绍新品',
  dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5})};
}


const pipelineOf=(rec,kind)=>Object.values(rec.pipelines).find(p=>p.kind===kind);
test('C1 (HF2) a readiness check that cannot finish refuses a new generation with its cause, keeps the record, and the same request runs once it can',async t=>{
 const f=fixture(t,{failOn:[1],presentation:{localSubtitles:false,localCover:false}}),first=await f.generation();
 assert.equal(f.gate.thrown,1);
 assert.notEqual(first.error?.code,'TASK_RECORD_UNAVAILABLE',JSON.stringify(first));
 assert.equal(first.error?.code,'TASK_READINESS_UNVERIFIED',JSON.stringify(first));
 assert.match(first.error.message,/READINESS_TIMEOUT/);
 const rec=f.host.readRecord(),p=pipelineOf(rec,'seedance'),run=Object.values(rec.taskRuns)[0];
 assert.equal(p.data.settingsSnapshot,'PENDING');assert.match(p.data.readiness.status,/^UNAVAILABLE:READINESS_TIMEOUT$/);
 assert.equal(run.bindings.find(b=>b.pipelineId===p.id).released,true);
 assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
 const second=await f.generation();
 assert.equal(f.world.prepares,1,JSON.stringify(second));assert.equal(f.world.executed,1,JSON.stringify(second));assert.equal(f.world.published??0,0);
 const after=f.host.readRecord(),run2=Object.values(after.taskRuns);
 assert.equal(run2.length,1);assert.equal(run2[0].planHistory.length,1);
});
test('C1 (HF2) a readiness check that cannot finish refuses a new edit with its cause, keeps the record, and the same request completes once it can',async t=>{
 const f=fixture(t,{failOn:[2],text:'剪辑这个视频，不发布'}),args={source:'/materials/a.mp4',trim:{start_ms:0,duration_ms:1000},covers:[]};
 const first=await f.host.produce(args);
 assert.equal(f.gate.thrown,1);
 assert.equal(first.error?.code,'TASK_READINESS_UNVERIFIED',JSON.stringify(first));
 assert.match(first.error.message,/READINESS_TIMEOUT/);
 const rec=f.host.readRecord(),p=pipelineOf(rec,'produce');
 assert.equal(p.data.settingsSnapshot,'PENDING');assert.equal(f.world.lastRender,undefined);
 const second=await f.host.produce(args);
 assert.equal(second.status,'DONE',JSON.stringify(second));assert.ok(f.world.lastRender);assert.equal(f.world.published??0,0);
});
test('a later native turn can continue the original edit after readiness released it',async t=>{
 const text='剪辑 /materials/20260802，不发布。',f=fixture(t,{failOn:[2],text});
 f.world.folders['/materials/20260802']=['a.mp4'];
 const args={sourceFolder:'20260802',trim:{start_ms:0,duration_ms:1000},covers:[]};
 const refusal=await f.host.produce(args);
 assert.equal(refusal.error?.code,'TASK_READINESS_UNVERIFIED');
 const before=f.host.readRecord(),original=pipelineOf(before,'produce');
 assert.equal(Object.values(before.taskRuns)[0].bindings[0].released,true);
 const restarted=createHost(mod,f.world,{userData:f.host.userData,text,workspace:f.cwd});
 restarted.services.set('baishangReadiness',f.host.services.get('baishangReadiness'));
 restarted.human('剪辑就绪检查已修复。请在本会话沿用原任务，继续剪辑 /materials/20260802 的同一份素材，不发布。');
 const resumed=await restarted.produce(args);
 assert.equal(resumed.status,'DONE',JSON.stringify(resumed));
 const after=restarted.readRecord();
 assert.deepEqual(Object.keys(after.pipelines),[original.id]);
 assert.deepEqual(Object.keys(after.taskRuns),Object.keys(before.taskRuns));
 const run=Object.values(after.taskRuns)[0];
 assert.deepEqual(run.sentence,Object.values(before.taskRuns)[0].sentence);
 assert.equal(run.planHistory.length,1);
 assert.ok(run.failureReasons.some(row=>row.code==='TASK_READINESS_UNVERIFIED'));
 assert.equal(after.settingsSnapshots[original.id].execution.key,run.id);
 assert.ok(f.world.lastRender);assert.equal(f.world.published??0,0);
});
test('a released edit requires its original native message, source and requested destinations',async t=>{
 const text='剪辑 /materials/a.mp4，不发布。',args={source:'/materials/a.mp4',trim:{start_ms:0,duration_ms:1000},covers:[]};
 for (const [label,original,continuation,request] of [
  ['changed original text','剪辑别的素材，不发布。','继续剪辑 /materials/a.mp4 的原任务。',args],
  ['changed source',text,'继续剪辑 /materials/b.mp4 的原任务。',args],
  ['added publication',text,'继续剪辑 /materials/a.mp4 并发布到抖音。',{...args,platforms:['douyin']}],
 ]) await t.test(label,async t=>{
  const f=fixture(t,{failOn:[2],text});
  assert.equal((await f.host.produce(args)).error?.code,'TASK_READINESS_UNVERIFIED');
  const before=f.host.readRecord(),restarted=createHost(mod,f.world,{userData:f.host.userData,text:original,workspace:f.cwd});
  restarted.services.set('baishangReadiness',f.host.services.get('baishangReadiness'));restarted.human(continuation);
  const refused=await restarted.produce(request);
  assert.ok(['PIPELINE_SOURCE_MISMATCH','TASK_EXECUTION_UNTRUSTED'].includes(refused.error?.code),JSON.stringify(refused));
  const after=restarted.readRecord();assert.deepEqual(Object.keys(after.taskRuns),Object.keys(before.taskRuns));
  assert.equal(after.pipelines[Object.keys(before.pipelines)[0]].data.settingsSnapshot,'PENDING');
  assert.equal(f.world.lastRender,undefined);assert.equal(f.world.published??0,0);
 });
});
test('C1 (HF2) an ordinary BLOCKED readiness refusal is unchanged',async t=>{
 const f=fixture(t,{asr:'missing'}),r=await f.generation();
 assert.notEqual(r.error?.code,'TASK_RECORD_UNAVAILABLE',JSON.stringify(r));
 const p=pipelineOf(f.host.readRecord(),'seedance');assert.equal(p.data.readiness.status,'BLOCKED');assert.equal(p.data.settingsSnapshot,'PENDING');
 assert.equal(f.world.prepares??0,0);
});

test('TC-028 names the missing directory in the edit refusal and the cached readiness result',async t=>{
 const f=fixture(t,{storageAvailable:false,text:'剪辑这个视频，不发布'});
 const result=await f.host.produce({source:'/materials/a.mp4',covers:[],subtitles:false});
 const storage=result.readiness.blocked.find(row=>row.id==='storage');
 assert.equal(storage.code,'SOURCE_NOT_FOUND');
 assert.equal(storage.page,'video-settings');
 assert.match(storage.detail,/附件存储目录.*不存在/);
 assert.equal(result.error.message,storage.detail);
 const cached=await f.host.ctx.get('baishangReadiness').last({pipeline:'edit',materials:'file'},{sessionId:SESSION});
 assert.equal(cached.items.find(row=>row.id==='storage').detail,storage.detail);
 assert.equal(f.world.lastRender,undefined);
 assert.equal(f.world.published??0,0);
});

test('TC-027 allows the first local edit before the attachment store writes its versioned directory',async t=>{
 for(const layout of ['new','parent','symlink'])await t.test(layout,async t=>{
  const f=fixture(t,{text:'剪辑这个视频，不发布',storageLayout:layout});
  const result=await f.host.produce({source:'/materials/a.mp4',covers:[],subtitles:false});
  const media=f.observed.at(-1).media,storage=media.directories.find(row=>row.role==='storage');
  if(layout==='symlink'){
   assert.equal(storage.state,'UNAVAILABLE');assert.equal(f.world.lastRender,undefined);
   return;
  }
  assert.equal(storage.state,'READY',JSON.stringify(storage));
  assert.equal(result.status,'DONE');assert.ok(f.world.lastRender);
  assert.equal(storage.checkedPath,layout==='new'?f.cwd:dirname(f.storage));
  assert.equal(storage.path,f.storage);assert.equal(storage.willCreate,true);
  assert.ok(media.disk.volumes.some(volume=>volume.paths.some(p=>p.role==='storage'&&p.path===storage.checkedPath)));
  assert.equal(existsSync(f.storage),false);
 });
});

test('local edit verifies a wide installed ASR tree within the readiness budget on a busy disk',{skip:process.platform!=='darwin'||process.arch!=='arm64'},async t=>{
 const f=fixture(t,{vendorPackages:400});
 await prewarmMediaReadiness(f);
 const readdir=fs.readdir.bind(fs);
 t.mock.method(fs,'readdir',async (path,...args)=>{
  if(typeof path==='string'&&path.startsWith(join(f.cwd,'asr/vendor/pkg')))await delay(30);
  return readdir(path,...args);
 });
 const result=await f.host.ctx.get('baishangReadiness').check({pipeline:'edit',materials:'folder'},
  {sessionId:SESSION,requirements:{fontIds:[],asr:true,autoEditor:true}});
 assert.equal(result.items.find(item=>item.id==='asr')?.state,'ready');
 assert.equal(result.state,'ready');
});


test('the Host timeout identifies the actual unfinished font check on the original task', {timeout:20000}, async t=>{
 const f=fixture(t,{hangFonts:true}),keeper=setTimeout(()=>{},15000);
 let r;try{r=await f.generation();}finally{clearTimeout(keeper);}
 assert.equal(r.error?.code,'TASK_READINESS_UNVERIFIED');
 assert.equal(r.error.cause.code,'READINESS_TIMEOUT');
 assert.equal(r.error.cause.stage,'fonts');
 assert.equal(r.error.cause.component,'fonts');
 const p=pipelineOf(f.host.readRecord(),'seedance');
 assert.equal(p.data.readiness.blocked[0].cause.component,'fonts');
 assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
});
