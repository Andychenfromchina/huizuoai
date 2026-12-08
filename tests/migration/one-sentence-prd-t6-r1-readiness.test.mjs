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

function fixture(t,{asr='ready',autoEditor='ready',presentation={localSubtitles:true,localCover:false},pause='preserve',fonts=true,text='生成大陈的5秒介绍视频',afterPrepare=()=>{},roleBlockedAfterPrepare=false,pinCharacters=false}={}){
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
 let roleState='ready';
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
   roles:{selected:roles.map(subject=>roleState==='ready'?{subject,state:'ready'}:{subject,state:'blocked',code:'ROLE_ASSETS_INCOMPLETE'})}};},
 };
 host.services.set('videoSettingsBindings',bindings);mountReadiness(host.ctx,bindings,{root:join(cwd,'readiness')});
 assert.equal(host.ctx.get('baishangReadiness').requirementsVersion,1);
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
   const job={...(pinCharacters?{schema_version:'ark-human-video-job.v7',characters:[{character_name:'大陈'}]}:{}),presentation:structuredClone(frozen.generationPlan.presentation),settings:{ratio:'9:16',duration_seconds:5,generate_audio:true},
    locked_dialogue:{path:'dialogue.json',sha256:dialogue.sha256}};
   const pinned=pin(result.value.job_path,JSON.stringify(job));
   result.value.job_sha256=pinned.sha256;result.value.job_digest=mod.settings.sha256(job);
   result.content=[{type:'text',text:JSON.stringify(result.value)}];
   await afterPrepare({asrRuntime});
   if(roleBlockedAfterPrepare)roleState='blocked';
  }
  return response;
 };
 t.after(()=>{for(const fn of dispose)fn();rmSync(host.userData,{recursive:true,force:true});rmSync(cwd,{recursive:true,force:true});});
 return {host,world,observed,generation:()=>host.call('seedance_generate',{characters:['大陈'],prompt:'大陈介绍新品',
  dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5})};
}

for(const asr of ['missing','corrupt'])test('PRD-T6-03 local subtitles block '+asr+' ASR before provider preparation or execute',async t=>{
 const f=fixture(t,{asr}),result=await f.generation();
 assert.ok(f.observed.some(x=>x.requirements?.asr===true),JSON.stringify(result));
 assert.ok(f.observed.some(x=>x.media.dependencies.state==='UNAVAILABLE'));
 assert.equal(f.world.prepares??0,0,JSON.stringify(result));assert.equal(f.world.executed??0,0);assert.equal(f.world.published??0,0);
});
for(const autoEditor of ['missing','corrupt'])test('PRD-T6-03 captured automatic editing blocks '+autoEditor+' AutoEditor before paid dispatch',async t=>{
 const f=fixture(t,{autoEditor,pause:'moderate'}),result=await f.generation();
 assert.ok(f.observed.some(x=>x.requirements?.autoEditor===true),JSON.stringify(result));
 assert.ok(f.observed.some(x=>x.media.dependencies.state==='READY'&&x.media.autoEditor?.state==='UNAVAILABLE'));
 assert.equal(f.world.prepares??0,0,JSON.stringify(result));assert.equal(f.world.executed??0,0);
});
test('PRD-T6-03 disabled postprocess does not require unused missing ASR, AutoEditor or fonts',async t=>{
 const f=fixture(t,{asr:'missing',autoEditor:'missing',fonts:false,pause:'moderate',presentation:{localSubtitles:false,localCover:false}}),result=await f.generation();
 assert.ok(f.observed.some(x=>x.requirements&&x.requirements.asr===false&&x.requirements.autoEditor===false&&x.requirements.fontIds.length===0),JSON.stringify(result));
 assert.equal(f.world.prepares,1,JSON.stringify(result));assert.equal(f.world.executed,1);assert.equal(f.world.published??0,0);
});
test('PRD-T6-03 final frozen-job admission blocks ASR drift after offline preparation',async t=>{
 const f=fixture(t,{afterPrepare:({asrRuntime})=>writeFileSync(asrRuntime.worker.path,'changed after preparation')}),r=await f.generation();
 assert.equal(f.world.prepares,1,JSON.stringify(r));assert.equal(f.world.executed??0,0);assert.equal(f.world.published??0,0);
 assert.equal(f.observed[0].media.dependencies.state,'READY');
 assert.ok(f.observed.some(x=>x.requirements.asr===true&&x.media.dependencies.state==='UNAVAILABLE'));
});
for(const [name,args] of [['trim',{trim:{start_ms:0,duration_ms:1000},covers:[]}],['source-copy',{editing:{outputEncoding:{codec:'source-copy'}},covers:[]}]]){
 test('PRD-T6-04 '+name+' defaults reach the Host render request without unused capability requirements',async t=>{
  const f=fixture(t,{asr:'missing',autoEditor:'missing',fonts:false,text:'剪辑这个视频，不发布'}),r=await f.host.produce({source:'/materials/a.mp4',...args});
  assert.equal(r.status,'DONE',JSON.stringify(r));assert.ok(f.world.lastRender);
  assert.ok(f.observed.length>0);for(const row of f.observed)assert.deepEqual(row.requirements,{fontIds:[],asr:false,autoEditor:false});
  assert.equal(f.world.lastRender.targets.some(x=>x.kind==='subtitle'||x.kind==='cover'),false);
  const patches=f.world.calls.filter(x=>x.name==='video_settings'&&x.args.request?.action==='patchDraft').map(x=>x.args.request.patch);
  assert.ok(patches.some(x=>x.pause==='preserve'),JSON.stringify(patches));
  if(name==='source-copy')assert.ok(patches.some(x=>x.outputEncoding?.codec==='source-copy'),JSON.stringify(patches));
  assert.equal(f.world.published??0,0);
 });
}
test('PRD-T6-04 explicit subtitles and automatic editing still require their capabilities',async t=>{
 const f=fixture(t,{asr:'missing',autoEditor:'missing',fonts:false,text:'剪辑这个视频，加字幕'});
 const result=await f.host.produce({source:'/materials/a.mp4',subtitles:true,editing:{pause:'moderate'},covers:[]});
 assert.ok(f.observed.some(x=>x.requirements?.asr===true&&x.requirements.autoEditor===true&&x.requirements.fontIds.includes('font-1')),JSON.stringify(result));
 assert.equal(f.world.lastRender,undefined);assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
});
test('P0-2 the paid-step gate checks the frozen job roles, so a role blocked after preparation never reaches execute',async t=>{
 // The pipeline-start gate runs once per settings capture and passed here; the role turns blocked after the offline
 // preparation, so only the pre-dispatch gate can stop the paid step.
 const f=fixture(t,{pinCharacters:true,roleBlockedAfterPrepare:true}),result=await f.generation();
 assert.equal(f.world.prepares,1,JSON.stringify(result));
 assert.equal(f.world.executed??0,0,JSON.stringify(result));
 assert.equal(f.world.published??0,0);
});
