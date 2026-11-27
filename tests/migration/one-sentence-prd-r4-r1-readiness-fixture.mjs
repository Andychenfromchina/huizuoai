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

export function readinessFixture(t,{asr='ready',autoEditor='ready',presentation={localSubtitles:true,localCover:false},pause='preserve',fonts=true,text='生成大陈的5秒介绍视频',afterPrepare=()=>{},jobCover,timedDialogue=false}={}){
 const cwd=realpathSync(mkdtempSync(join(tmpdir(),'one-sentence-prd-r4-r1-readiness-'))),world=createWorld();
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
 const execute=host.ctx.tools.execute;
 host.ctx.tools.execute=async input=>{
  const result=await execute(input),settled=result.results[0].result;
  if(input.name==='ark_generation_prepare'&&settled.value?.job_path){
   // Offline preparation boundary only: preserve the Host's actual dialogue
   // file and pin a physical job so the real final pre-dispatch check reads it.
   const draft=world.written.find(x=>x.path.endsWith('/dialogue-draft.json'));
   const dialogue=pin('ark/dialogue.json',timedDialogue?JSON.stringify({lines:[{expected_text:'现有锁定台词',start_ms:0,end_ms:1000}]}):draft.text),frozen=world.prepareBound;
   const job={schema_version:'ark-human-video-job.v7',...(jobCover?{cover:jobCover}:{}),presentation:structuredClone(frozen.generationPlan.presentation),settings:{ratio:'9:16',duration_seconds:5,generate_audio:true},
    locked_dialogue:{path:'dialogue.json',sha256:dialogue.sha256}};
   const pinned=pin(settled.value.job_path,JSON.stringify(job));
   settled.value.job_sha256=pinned.sha256;settled.value.job_digest=mod.settings.sha256(job);
   settled.content=[{type:'text',text:JSON.stringify(settled.value)}];
   await afterPrepare({asrRuntime});
  }
  return result;
 };
 t.after(()=>{for(const fn of dispose)fn();rmSync(host.userData,{recursive:true,force:true});rmSync(cwd,{recursive:true,force:true});});
 return {host,world,observed,cwd,bindings,pin,asrRuntime,generation:()=>host.call('seedance_generate',{characters:['大陈'],prompt:'大陈介绍新品',
  dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5})};
}

