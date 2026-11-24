// R71 chat C — C1 (PRD R1.2, A0): a readiness check that cannot finish refuses a new task with its cause, keeps a
// saveable record, and the same request runs once the check can finish. Port of claude-b90-hf2 to source.
// RED on 801b1202 (2 of 3: TASK_RECORD_UNAVAILABLE, TASK_RUN_BINDING_INVALID swallowed), GREEN with PATCH-R71-C.
// Run from the app test tree: node --test tests/migration/r71-c1-readiness-release.test.mjs
import {mod,createWorld,createHost,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,realpathSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const {mountReadiness}=await import('../../app/readiness.mjs');
const {readMediaReadiness,verifyAutoEditorRuntime}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

function fixture(t,{failOn=[],asr='ready',autoEditor='ready',presentation={localSubtitles:true,localCover:false},pause='preserve',fonts=true,text='生成大陈的5秒介绍视频',afterPrepare=()=>{}}={}){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-t6-r1-readiness-'))),world=createWorld();
 const pin=(name,bytes,mode=0o644)=>{const path=join(cwd,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);chmodSync(path,mode);return {path,bytes:Buffer.byteLength(bytes),sha256:hash(bytes)};};
 const binary=pin('ffmpeg','inert executable fixture, never run',0o755),runtime={ffmpeg:binary,ffprobe:binary};
 const python=pin('asr/python/bin/python','inert python fixture',0o755),vendor=pin('asr/vendor/module.py','fixture module'),model=pin('asr/model.bin','fixture weights');
 const relative=(p,root)=>({path:p.path.slice(join(cwd,root).length+1),bytes:p.bytes,sha256:p.sha256});
 const manifest={schema:'huizuo-asr-runtime.v2',platform:process.platform,machine:process.arch,
  python:{prefix:'python',path:'python/bin/python',sha256:python.sha256,files:[relative(python,'asr/python')]},
  vendor:{path:'vendor',files:[relative(vendor,'asr/vendor')]},model:{...relative(model,'asr')}};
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
 host.services.set('videoSettings',{call:async()=>({ok:true,styles:structuredClone(world.styles),fonts:structuredClone(world.fonts)})});
 const original=host.services.get('videoSettingsBindings');
 const bindings={...original,captureGenerationOwner:captured,
  async mediaReadiness(_captured,options){
   // Normal filesystem fixtures replace installation paths, never production
   // runtimes. All ASR pin/tree checks and the AutoEditor verifier are original.
   const required=options.requirements,media=await readMediaReadiness({directories:{materials:cwd,output:cwd,storage:cwd},asrRuntime,runtime,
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
 host.ctx.tools.execute=async input=>{
  const result=await execute(input);
  if(input.name==='ark_generation_prepare'&&result.value?.job_path){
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
  return result;
 };
 t.after(()=>{for(const fn of dispose)fn();rmSync(host.userData,{recursive:true,force:true});rmSync(cwd,{recursive:true,force:true});});
 return {gate,host,world,observed,generation:()=>host.call('seedance_generate',{characters:['大陈'],prompt:'大陈介绍新品',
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
test('C1 (HF2) an ordinary BLOCKED readiness refusal is unchanged',async t=>{
 const f=fixture(t,{asr:'missing'}),r=await f.generation();
 assert.notEqual(r.error?.code,'TASK_RECORD_UNAVAILABLE',JSON.stringify(r));
 const p=pipelineOf(f.host.readRecord(),'seedance');assert.equal(p.data.readiness.status,'BLOCKED');assert.equal(p.data.settingsSnapshot,'PENDING');
 assert.equal(f.world.prepares??0,0);
});
