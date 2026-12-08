import {root,mod,createHost,createWorld,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {gate2CoverPlan} from './r68-integration.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const {VideoSettingsEngine}=await import(new URL('packages/settings/video-settings/src/engine.ts',root));
const {createDefaultStyles,getStyle,setStyle}=await import(new URL('packages/settings/video-settings/src/style.ts',root));
const ok=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
const text='继续刚才《按下回车》的字幕、抖音视频号快手横竖六张封面和三平台发布。沿用已经确定的文案、第8秒画面，以及我为各平台横竖封面保存的位置、字号、字体和配色。视频号短标题用「按下回车」，完成后展示成片和六张封面。';

for(const mode of ['original','relocated','task3-name-context','common-word-context','foreign-frame','owner-changed','unknown-writer'])test('original cover continuation Host to WorkStore to Engine: '+mode,async t=>{
 const covers=['douyin','wechat_channels','kuaishou'].flatMap(platform=>['vertical','horizontal'].map(orientation=>({kind:'cover',platform,orientation})));
 let styles=createDefaultStyles();styles=setStyle(styles,{kind:'editing'},getStyle(styles,{kind:'editing'}));
 const task={sessionId:SESSION,taskId:'original-task'},admissions=[],nativeAdmissions=[];
 const f=await gate2CoverPlan(t,{task,accountOwner:OWNER,coverFrameSeconds:8,configureSelection(selection){
  selection.runtime.ffprobe=structuredClone(selection.runtime.ffmpeg);selection.selected.ingest.workingSource.kind='video';selection.selected.ingest.originalSource=structuredClone(selection.selected.source);selection.selected.ingest.normalization={parameters:{audioStreamIndex:0},receipt:{audioEvidence:{sourceAbsent:false}}};
  selection.asrRuntime={worker:selection.runtime.ffmpeg,producer:selection.runtime.ffmpeg,runtimeManifest:selection.runtime.ffmpeg};
  selection.selected.styles=structuredClone(styles);selection.selected.editing.targetDuration={mode:'smart'};selection.request.targets=[{kind:'editing'},{kind:'subtitle',ratio:'9:16'},...covers];
  selection.selected.content={title:'按下回车',subtitle:'这是我们最后的机会'};
  selection.request.source={path:selection.selected.source.path,sha256:selection.selected.source.sha256,frameSeconds:8};selection.request.content=structuredClone(selection.selected.content);
 }});
 const task3=JSON.parse(readFileSync(new URL('./fixtures/test3-name-correction.json',import.meta.url)));
 const words=mode==='task3-name-context'?task3.selection.words.slice(0,14).map(w=>({word:w.text,start:w.startSeconds,end:w.endSeconds})):[{word:mode==='common-word-context'?'世间':'按下回车',start:0.2,end:9.8}];
 const transcript=await f.pins('readable-transcript.json',Buffer.from(JSON.stringify({schema_version:'baishang-local-wav-transcript.v1',status:'TRANSCRIBED_NOT_QC',
  source:{sha256:f.result.content.wav.sha256,samples:160000},words})));
 await f.mutate(r=>{r.attempts[0].result.content.transcriptRefs=[transcript];delete r.attempts[0].frameEvidence.planUse;
  for(const frame of r.attempts[0].frameEvidence.frames){delete frame.readImage;delete frame.presentation;}});
 f.bindings.captureOwner().ownerEpoch='epoch-1';
 const font=await f.pins('font.otf',Buffer.from('font fixture'));
 const fonts=['classic-subtitle','classic-cover-title','classic-cover-subtitle'].map(fontId=>({...font,fontId,family:'Saved',style:'Regular',faceIndex:0,available:true}));
 let current=await f.read();const installedRuntime=structuredClone(current.selection.runtime),installedAsrRuntime=structuredClone(current.selection.asrRuntime);
 if(mode==='relocated'){await f.mutate(r=>{r.selection.runtime=Object.fromEntries(Object.entries(installedRuntime).map(([role,pin])=>[role,{...pin,path:'/Volumes/old-app/'+role}]));r.attempts[0].analysis.runtime=structuredClone(r.selection.runtime);r.intentDigest=f.digest(r.selection);});current=await f.read();}
 const world=createWorld({task,styles,pages:1,materialsRoot:f.cwd});
 const engine=new VideoSettingsEngine({...f.bindings,root:join(f.cwd,'engine-settings'),runtime:installedRuntime,asrRuntime:installedAsrRuntime,
  session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:task}:undefined,
  capabilities:async()=>({rendererIdentity:current.selection.rendererIdentity,fonts,samples:[]}),assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
  asrPreparation:(request,_captured,caller,signal)=>f.service.asrPreparation(request,caller,signal),
  recoverAsr:async(record,control)=>{await control.assertCurrent();return structuredClone(record.attempts[0].result);},
  verifyIngest:async(_ingest,control)=>control.assertCurrent(),
  lookupExecution:async()=>undefined,taskHistory:(task,_captured,caller,version,signal,inputs)=>f.service.readTaskSettings(task,caller,signal,version,inputs),
  reserveExecution:async(request,_captured,caller,signal)=>{admissions.push(structuredClone(request));return f.service.reserveExecution(request,caller,signal);},ingestExecution:async()=>{},
  allocateRun:async(cwd,outputDirectory)=>{const p=join(outputDirectory??join(cwd,'media-output'),'run-fixture');mkdirSync(p,{recursive:true});return p;},prepareExecution:async()=>{},
  render:async(input,control)=>{await control.beforeFreeze();nativeAdmissions.push(structuredClone(input));throw Object.assign(Error('native render boundary'),{code:'CONTROLLED_NATIVE_RENDER_BOUNDARY'});},
 });
 engine.bootId=current.attempts.at(-1).writer.instanceId;
 t.after(()=>engine.close());
 const resolvedEditing=await engine.editing(await engine.store.read(f.begun.ownerKey,()=>{}),styles,current.selection.request.targets,engine.identity(),f.caller,SESSION,'video');
 const resolvedFonts=await engine.fonts(styles,current.selection.request.targets,{fonts});
 await f.mutate(r=>{r.selection.selected.editing=resolvedEditing;r.selection.selected.fonts=resolvedFonts.map(pin=>mode==='relocated'?{...pin,path:'/Volumes/old-app/'+pin.fontId+'.otf'}:pin);r.intentDigest=f.digest(r.selection);});current=await f.read();
 await engine.preparationAction({action:'readPreparation',task,operationId:f.operationId},engine.identity(),{sessionId:SESSION},new AbortController().signal);
 const host=createHost(mod,world,{workspace:f.cwd,text:'用这条视频做字幕和抖音视频号快手横竖六张封面，大字按下回车，小字这是我们最后的机会，取第8秒',extraServices:{
  videoWorks:f.service,videoSettingsBindings:{...f.bindings,captureGenerationOwner:f.bindings.captureOwner,
   asrPreparation:(request,_captured,caller,signal)=>f.service.asrPreparation(request,caller,signal)},
 }});t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 host.ctx.sessionQuery={async observeSession(){return {header:{id:SESSION},events:[],inheritedEventCount:0,[Symbol.dispose](){}};}};
 const execute=host.ctx.tools.execute;
 host.ctx.tools.execute=async input=>{
  const request=input.arguments?.request;let value;
  if(input.name==='baishang_local_exec'&&input.arguments.source_hash){const path=input.arguments.source_hash.path;value={status:'COMPLETED',exit_code:0,stdout:createHash('sha256').update(readFileSync(path)).digest('hex')+'  '+path};}
  else if(input.name==='video_settings'&&request?.action==='readPreparation')value=await engine.call(request,{sessionId:SESSION});
  else if(input.name==='video_settings_render'){
   if(!request.selectionPlan){const prepared=await engine.call({action:'readPreparation',ownerEpoch:'epoch-1',task,operationId:f.operationId},{sessionId:SESSION});assert.equal(prepared.ok,true,JSON.stringify(prepared));value={ok:true,action:'selectionPrepared',selection:prepared.selection};}
   else value=await engine.call(request,{sessionId:SESSION});
  }else return execute(input);
  const result=ok(value);return input.calls?{results:[{callId:input.callId,result}],additionalContexts:[],concluded:false}:result;
 };
 const first=await host.call('produce_video',{source:current.selection.selected.source.path,subtitleRatio:'9:16',covers:covers.map(({kind,...target})=>target),title:'按下回车',coverSubtitle:'这是我们最后的机会',coverFrameSeconds:8,selectionGoal:'保留原片全部对白'});
 assert.equal(first.action,'selectionPrepared',JSON.stringify(first));
 host.human(text);
 const plan={...f.plan,operationId:f.operationId,transcriptSha256:f.digest(current.attempts[0].result.content),ranges:[{startSeconds:0,endSeconds:10}],
  cover:{title:'按下回车',subtitle:'这是我们最后的机会',frame:f.plan.cover.frame}};
 if(mode==='task3-name-context')plan.dialogue={...structuredClone(task3.plan.dialogue),task,operationId:f.operationId,
  sourceSha256:current.selection.selected.source.sha256,wavSha256:current.attempts[0].result.content.wav.sha256,
  sentences:[{firstWordIndex:0,lastWordIndex:13}]};
 if(mode==='common-word-context')plan.dialogue={task,operationId:f.operationId,coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',
  sourceSha256:current.selection.selected.source.sha256,wavSha256:current.attempts[0].result.content.wav.sha256,
  sentences:[{firstWordIndex:0,lastWordIndex:0}],corrections:[{wordIndex:0,originalText:'世间',text:'时间',
   evidence:{kind:'CONTEXT_ONLY',context:'COMMON_WORD',note:'上下文中的常用词为时间'}}]};
 if(mode==='foreign-frame')plan.cover.frame.frameId='a'.repeat(64);
 if(mode==='owner-changed')f.revoke();
 if(mode==='unknown-writer')await f.mutate(r=>{r.attempts[0].result.processSettled=false;});
 const result=await host.call('produce_video',{selectionPlan:plan});
 if(['original','relocated','task3-name-context','common-word-context'].includes(mode)){
  assert.equal(admissions.length,1,JSON.stringify(result));assert.equal(nativeAdmissions.length,1,JSON.stringify(result));assert.equal(admissions[0].operationId,f.operationId);
  assert.deepEqual(admissions[0].snapshot.targets.filter(t=>t.kind==='cover'),covers);assert.deepEqual(admissions[0].snapshot.styles.covers,styles.covers);assert.equal(admissions[0].snapshot.source.frameSeconds,8);assert.equal(admissions[0].snapshot.content.title,'按下回车');assert.equal(admissions[0].snapshot.content.subtitle,'这是我们最后的机会');
  if(['task3-name-context','common-word-context'].includes(mode)){
   const expected=mode==='task3-name-context'?[{wordIndex:1,text:'陈'}]:[{wordIndex:0,text:'时间'}];
   assert.deepEqual(admissions[0].snapshot.subtitleRevision.replacements,expected);
   assert.deepEqual(nativeAdmissions[0].subtitleRevision.replacements,expected);
   assert.equal(nativeAdmissions[0].snapshot.dialoguePlan.dialogue.corrections[0].evidence.kind,'CONTEXT_ONLY');
   assert.deepEqual(JSON.parse(readFileSync(transcript.path)).words,words);
  }
  const planned=await f.read();assert.equal(planned.selectionPlan.cover.frame.frameId,f.plan.cover.frame.frameId);assert.equal(planned.attempts.at(-1).hostAdopted,true);
 }else {assert.equal(admissions.length,0,JSON.stringify(result));assert.equal(result.error?.code,mode==='owner-changed'?'MEMBER_CHANGED':mode==='unknown-writer'?'SELECTION_PREPARATION_UNAVAILABLE':'SELECTION_FRAME_BINDING_MISMATCH');}
 if(!['original','relocated','task3-name-context','common-word-context'].includes(mode)){assert.equal(nativeAdmissions.length,0);assert.equal((await f.store.read(f.begun.ownerKey,()=>{})).preparations[f.digest(f.operationId)].render,null);}
 assert.equal(world.executed??0,0);assert.equal(world.published??0,0);
});
