import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,relative,dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mod,SESSION,OWNER} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
import {appBindings} from './one-sentence-prd-r4-r1-app-fixture.mjs';
const {createGenerationPreparer}=await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
const {createArkSessionAuthority,readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const {createHostRuns}=await import('../../app/input/guard/lib/host-runs.js');
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,getStyle,setStyle,canonicalJson,styleSha256}=await import('../../core/packages/settings/video-settings/src/style.ts');
const {renderRequestSha256}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
const toolResult=value=>({value,content:[{type:'text',text:JSON.stringify(value)}]});
const copies={douyin:{title:'现场的两步操作',lead:'先固定再检查',description:'大陈先固定底座，再检查连接。'},
  kuaishou:{title:'安装顺序讲清楚',description:'本段介绍固定底座和检查连接，保留这两个操作的先后顺序。'}};

async function fixture(t,{localSubtitles=true}={}){
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const text='生成大陈的5秒介绍视频';
  const presentation={modelSubtitles:false,titleCards:false,localSubtitles,localCover:false};
  const f=readinessFixture(t,{text,presentation,pause:'preserve'});
  const settings=f.host.services.get('videoSettings'),readiness=f.host.services.get('baishangReadiness'),app=appBindings(f);
  // Keep the existing ordinary readiness seams and use the real App producer
  // for postprocessing; no alternate Host, loader or runtime is introduced.
  f.bindings.prepareGenerationPostprocess=app.prepareGenerationPostprocess;
  f.host.services.set('videoSettingsBindings',f.bindings);f.host.services.set('videoSettings',settings);
  f.host.services.set('baishangReadiness',readiness);
  const output=join(f.cwd,'preparations');mkdirSync(output,{mode:0o700});
  const task={sessionId:SESSION,taskId:'generation-1'},source=f.pin('generated.mp4','inert original provider delivery');
  const status={schemaVersion:1,durableJobId:'job-1',revision:3,phase:'DELIVERED',code:null,updatedAt:'2026-11-01T00:00:00.000Z',
    elapsedMs:1,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  f.world.status=status;
  let prepared,job,binding,record,renderedRequest;
  const reads=[],persisted=[];
  const preparer=createGenerationPreparer({workspaceRoot:f.cwd,runs:createHostRuns(output),
    selectProvider:async()=>({schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',
      baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seedance-2-5-260628',endpointId:null,credentialRef:'ARK_API_KEY'}),
    readCharacterBinding:async()=>({character_id:'role-dachen',character_name:'大陈',catalog_revision:'c'.repeat(64),credential_configured:true,
      image:{kind:'ark_person',reference_sha256:'a'.repeat(64)},voice:{kind:'ark_video_voice',reference_sha256:'b'.repeat(64)}}),
    readCharacterDirectory:async()=>({config:{characters:[{id:'role-dachen',name:'大陈'}]}}),
    readOwner:()=>({ownerId:mod.settings.sha256(OWNER)}),readContracts:async()=>undefined,
    readPresentationDefaults:()=>presentation,
    savePreparation:async(input,check)=>{check();persisted.push(structuredClone(input));return {durableJobId:'job-1',revision:1};},
    loadPreparation:async()=>null});
  t.after(()=>preparer.close());
  f.host.services.set('videoWorks',{async getBoundExecution(workId,version,scope){
    assert.equal(workId,binding.workId);assert.equal(version,1);assert.equal(scope.sessionId,SESSION);
    return {task,reservation:{workId,operationId:binding.operationId,reservationId:binding.reservationId},authority:{async assertCurrent(){}}};
  }});
  f.host.services.set('arkGenerationResume',{async captureDelivery(id){
    assert.equal(id,'job-1');reads.push(id);return {record,
      receipt:{value:{video:{path:relative(f.cwd,source.path),sha256:source.sha256},qc:{duration_seconds:5}}},
      async assertCurrent(){if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});},
      async assertFiles(files){for(const p of files)assert.equal(sha(readFileSync(join(f.cwd,p.path))),p.sha256);}};
  }});
  const execute=f.host.ctx.tools.execute;
  f.host.ctx.tools.execute=async input=>{
    if(input.name==='ark_generation_prepare'){
      f.world.prepareArgs=structuredClone(input.arguments);
      for(const item of f.world.written??[]){
        assert.ok(item.path.startsWith(f.cwd+'/'));f.pin(relative(f.cwd,item.path),item.text);
      }
      const a=input.arguments,selection=a.selection;
      const path=p=>p?.replace(/^workspace:/,'');
      prepared=await preparer.prepare({taskId:task.taskId,version:'V1',characterNames:selection.characterNames,
        settings:{duration_seconds:5,ratio:'9:16',generate_audio:true},presentation,
        topic:a.topic,basePromptPath:path(a.basePromptPath),dialoguePath:path(a.dialoguePath),platformCopy:a.platformCopy},
        {readHuman:()=>readArkTaskSource(input,createArkSessionAuthority(f.host.ctx,f.cwd))});
      job=JSON.parse(readFileSync(join(f.cwd,prepared.job_path),'utf8'));
      binding={sessionId:SESSION,taskId:task.taskId,workId:'work-gen',version:'v1',operationId:'original-generation',
        reservationId:'original-reservation',jobPath:prepared.job_path,jobSha256:prepared.job_sha256};
      record={ownerKey:mod.settings.sha256(OWNER),binding,jobDigest:prepared.job_digest};
      f.world.prepares=(f.world.prepares??0)+1;f.world.lastJobId='job-1';return toolResult(prepared);
    }
    if(input.name==='video_settings_render'){
      renderedRequest=structuredClone(input.arguments.request);
      return toolResult({ok:false,error:{code:'R3_WORKER_BOUNDARY',execution:{state:'UNKNOWN'}}});
    }
    if(input.name==='ark_generation_complete')return toolResult({schema_version:'ark-durable-generation-receipt.v1',
      ...status,
      workId:binding.workId,task_id:task.taskId,version:'V1',job_path:prepared.job_path,
      video:{path:source.path},qc:{duration_seconds:5}});
    return execute(input);
  };
  const start=async()=>{
    const response=await f.host.call('seedance_generate',{characters:['大陈'],prompt:'大陈说明固定底座与检查连接',duration_seconds:5,
      dialogue:[{characterName:'大陈',text:'先固定底座，再检查连接。',start_ms:0,end_ms:1000}],presentation,platformCopy:structuredClone(copies)});
    assert.ok(prepared,'original prepare prerequisite: '+JSON.stringify(response));
    assert.ok(renderedRequest,'original runPostprocess prerequisite: '+JSON.stringify(response));
    return response;
  };
  return {...f,app,start,source,task,reads,persisted,get prepared(){return prepared;},get job(){return job;},get binding(){return binding;},get record(){return record;},get request(){return renderedRequest;}};
}

for(const localSubtitles of [true,false])test('B34 actual seedance Host freezes independent copy and dispatches original postprocess: subtitles='+localSubtitles,async t=>{
  const f=await fixture(t,{localSubtitles});await f.start();
  assert.deepEqual(f.world.prepareArgs.platformCopy,copies);
  assert.deepEqual(f.job.platformCopy,copies);assert.equal(f.persisted.length,1);
  assert.equal(sha(readFileSync(join(f.cwd,f.prepared.job_path))),f.prepared.job_sha256);
  assert.deepEqual(f.request.content.platformCopy,copies);assert.deepEqual(f.request.task,f.task);
  assert.equal(f.request.source.path,f.source.path);assert.equal(f.request.source.sha256,f.source.sha256);
  assert.match(f.request.operationId,/^generation-postprocess-/);
  assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1,'controlled provider adapter only, not an actual provider POST');
  if(!localSubtitles){assert.deepEqual(f.request.targets,[{kind:'editing'}]);assert.equal(f.request.sourceCopy,true);assert.equal(f.request.editing,undefined);}
  const before=readFileSync(join(f.cwd,f.prepared.job_path));
  const again=await f.app.prepareGenerationPostprocess('job-1',{sessionId:SESSION});
  assert.deepEqual(again.request,f.request);assert.deepEqual(readFileSync(join(f.cwd,f.prepared.job_path)),before);
});

test('B34 frozen generation copy cannot be replaced by changed job, work version or member',async t=>{
  const f=await fixture(t);await f.start();const path=join(f.cwd,f.prepared.job_path),before=readFileSync(path);
  writeFileSync(path,JSON.stringify({...f.job,platformCopy:{...copies,kuaishou:{...copies.kuaishou,description:'另一条作品'}}}));
  await assert.rejects(f.app.prepareGenerationPostprocess('job-1',{sessionId:SESSION}),{code:'SOURCE_CHANGED'});
  writeFileSync(path,before);f.binding.version='v2';
  await assert.rejects(f.app.prepareGenerationPostprocess('job-1',{sessionId:SESSION}));f.binding.version='v1';
  f.world.memberChanged=true;await assert.rejects(f.app.prepareGenerationPostprocess('job-1',{sessionId:SESSION}));
  assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);
});

test('B34 actual Engine derives source-preserving settings before original ingest',async t=>{
  const f=await fixture(t,{localSubtitles:false});await f.start();
  const captured={accountOwner:OWNER,ownerEpoch:f.request.ownerEpoch,assertCurrent(){}};
  let actualEditing,actualStyles,ingestSource;let reservations=0;
  const engine=new VideoSettingsEngine({root:join(f.cwd,'shape-engine'),captureOwner:()=>captured,runtime:{},
    session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:f.task}:undefined,
    taskHistory:async()=>({exists:false}),capabilities:async()=>({fonts:[],samples:[],rendererIdentity:{fixture:'no-native'}}),
    assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/')),
    inspectSource:async()=>({durationSeconds:5,width:1080,height:1920}),readTaskDisplayInputs:async()=>null,
    lookupExecution:async()=>undefined,asrPreparation:async input=>input.action==='list'?[]:undefined,
    prepareIngest:async source=>{ingestSource=structuredClone(source);throw Object.assign(Error('R3_NATIVE_BOUNDARY'),{code:'R3_NATIVE_BOUNDARY'});},
    reserveExecution:async()=>{reservations++;throw Error('NATIVE_RESERVATION_FORBIDDEN');},
    ingestExecution:async()=>{throw Error('NATIVE_INGEST_FORBIDDEN');}});
  t.after(()=>engine.close());
  // Observe the original derivation unchanged, then stop at its first native
  // ingest boundary. No fabricated ingest proof or replacement validator.
  const originalEditing=engine.editing;
  t.mock.method(engine,'editing',async function(...args){
    const result=await originalEditing.apply(this,args);
    actualEditing=structuredClone(result);actualStyles=structuredClone(args[1]);return result;
  });
  const invalid=[
    ['legacy-editing',{editing:{outputEncoding:{codec:'source-copy'}}}],
    ['no-copy',{content:{}}],['mixed-targets',{targets:[{kind:'editing'},{kind:'subtitle'}]}],
    ['draft',{draftRefs:[{draftId:'unapplied-draft',version:1}]}],
    ['clip',{clip:{startSeconds:0,endSeconds:1}}],['selection',{selectionGoal:'只保留开头'}],
    ['redo',{redoOfVersion:1}],['false-source-copy',{sourceCopy:false}],
    ['composition',{sourcePlan:{mode:'concat',clips:[{source:f.request.source,startSeconds:0,endSeconds:1}]}}],
    ['tracks',{sourceTracks:{video:1}}],['asr',{asrLanguage:'zh'}],
    ['selection-sources',{selectionGoal:'保留原素材首句',selectionSources:[{operationId:'original-source',attemptId:'original-attempt',transcriptSha256:'a'.repeat(64),ranges:[{startSeconds:0,endSeconds:1}]}]}],
    ['dialogue',{dialogueReview:true}],
  ];
  for(const [name,change] of invalid){
    const result=await engine.call({...f.request,...change,operationId:f.request.operationId+'-'+name},{sessionId:SESSION});
    assert.equal(result.ok,false,name+': '+JSON.stringify(result));assert.equal(ingestSource,undefined,name);
    assert.equal(result.error?.code,'INVALID_REQUEST',name+': '+JSON.stringify(result));
    assert.equal(result.error.field,name==='legacy-editing'?'request.editing':'request.sourceCopy',name);
    assert.equal(actualEditing,undefined,name);
  }
  const result=await engine.call(f.request,{sessionId:SESSION,callId:'actual-copy-only-request'});
  assert.equal(result.error?.code,'R3_NATIVE_BOUNDARY',JSON.stringify(result));assert.ok(actualEditing);
  assert.equal(reservations,0);assert.deepEqual(ingestSource,{kind:'video',path:f.request.source.path,sha256:f.request.source.sha256});
  const editing=actualEditing;assert.deepEqual(actualStyles.editing,editing);
  assert.equal(editing.outputEncoding.codec,'source-copy');assert.equal(editing.pause,'preserve');
  assert.equal(editing.color.mode,'original');assert.equal(editing.audio.music.mode,'none');
  assert.equal(editing.audio.originalEnabled,true);assert.equal(editing.audio.originalVolume,1);
  assert.ok(!editing.audio.loudness?.enabled);assert.equal(editing.selection,undefined);assert.equal(editing.crop,undefined);
  assert.equal(editing.outputSize,undefined);assert.ok(editing.speed===undefined||editing.speed===1);
});

// This extends the original renderer-result fixture boundary with the exact
// request from the real generation chain. The Python copy writer and Core
// manifest producer run; inert media remains an explicit external result seam.
// Disabled subtitle styling is a declared fixture setting, not a media run.
test('B34 frozen generation copy reaches original Python artifacts and Core publication manifest',async t=>{
  const f=await fixture(t);await f.start();const request=f.request;
  const outputRoot=join(f.cwd,'worker-output');mkdirSync(outputRoot,{mode:0o700});
  const put=(name,bytes)=>{const path=join(outputRoot,name);writeFileSync(path,bytes,{mode:0o600,flag:'wx'});return {path,bytes:Buffer.byteLength(bytes),sha256:sha(bytes)};};
  const runtimePin=f.pin('manifest-runtime','inert runtime, never executed');
  const runtime={ffmpeg:{path:runtimePin.path,sha256:runtimePin.sha256},ffprobe:{path:runtimePin.path,sha256:runtimePin.sha256}};
  const captured={accountOwner:OWNER,ownerEpoch:request.ownerEpoch,assertCurrent(){}};
  const rendererIdentity={fixture:'explicit-inert-media-boundary'};
  const engine=new VideoSettingsEngine({root:join(f.cwd,'manifest-engine'),captureOwner:()=>captured,runtime,requestSha256:renderRequestSha256,
    session:id=>id===SESSION?{id,cwd:f.cwd,accountOwner:OWNER,currentTask:f.task}:undefined,
    capabilities:async()=>({rendererIdentity,fonts:[],samples:[]}),assertContentReadPath:path=>assert.ok(path.startsWith(f.cwd+'/'))});
  t.after(()=>engine.close());const id=engine.identity();let styles=createDefaultStyles();
  for(const target of request.targets){assert.equal(target.kind,'subtitle');styles=setStyle(styles,target,{...getStyle(styles,target),enabled:false});}
  const reservation={workId:f.binding.workId,displayId:f.binding.workId,operationId:request.operationId,reservationId:'original-postprocess-reservation',version:2};
  const unsigned={id:'generation-postprocess-snapshot',ownerKey:id.ownerKey,...request.task,...reservation,
    defaultsRevision:'a'.repeat(64),draftRefs:[],styles,targets:request.targets,fonts:[],rendererIdentity,sourceBinding:{sessionId:SESSION}};
  const snapshot={...unsigned,sha256:styleSha256(unsigned)};
  const input={schemaVersion:1,mode:'final',snapshot,source:request.source,content:await engine.content(request.content,id),outputRoot,runtime};
  const requestSha256=renderRequestSha256(input);
  put('snapshot.json',canonicalJson(snapshot));put('host-request.json',canonicalJson(input));
  const requestFile=put('render-request.json',canonicalJson({...input,requestSha256}));
  const code='import sys,json\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nimport render_settings\nv=json.load(sys.stdin)\nprint(json.dumps(render_settings.publication_copy_artifacts(Path(v["outputRoot"]),v["copies"]),ensure_ascii=False))\n';
  const argv=['-B','-c',code,resolve('app/input/packages/dsh-local-media-drawing')],started=Date.now();
  const child=spawnSync('/usr/bin/python3',argv,{input:JSON.stringify({outputRoot,copies:input.content.platformCopy}),encoding:'utf8',
    env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:10000});
  console.info(JSON.stringify({boundary:'original-generation-copy-writer',pid:child.pid,argv,exitCode:child.status,signal:child.signal,
    durationMs:Date.now()-started,stdout:child.stdout,stderr:child.stderr,error:child.error?.message}));
  assert.equal(child.status,0,child.stderr);const copyArtifacts=JSON.parse(child.stdout);
  const media=put('final.mp4','inert generated final-video result fixture');
  const video={kind:'video',role:'final-video',path:'final.mp4',sha256:media.sha256,bytes:media.bytes,width:1080,height:1920};
  const body={schemaVersion:1,status:'RENDERED_LOCAL',mode:'final',snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,
    sourceSha256:request.source.sha256,requestSha256,requestFileSha256:requestFile.sha256,artifacts:[video,...copyArtifacts],
    measurements:{targets:[]},warnings:[],commands:[]};
  const result={...body,evidence:put('render-result.json',canonicalJson(body))};
  const {receipt,manifest}=await engine.publicationReceipt(request,reservation,input,result,'b'.repeat(64),undefined,id),m=JSON.parse(manifest);
  assert.equal(receipt.manifest_sha256,sha(manifest));
  for(const platform of Object.keys(copies)){
    const ref=m.platforms[platform].copy,bytes=readFileSync(join(outputRoot,ref.path));
    assert.deepEqual(JSON.parse(bytes),f.job.platformCopy[platform]);assert.equal(ref.sha256,sha(bytes));
    assert.ok(receipt.artifacts.some(a=>a.role==='platform-copy'&&a.platform===platform&&a.sha256===ref.sha256));
  }
  assert.notEqual(m.platforms.douyin.copy.sha256,m.platforms.kuaishou.copy.sha256);
  assert.deepEqual(m.video??m.final_video,{path:video.path,sha256:video.sha256});
  for(const artifacts of [result.artifacts.filter(a=>a.platform!=='douyin'),result.artifacts.map(a=>a.platform==='douyin'?{...a,platform:'wechat_channels'}:a)])
    await assert.rejects(engine.verifyArtifacts(artifacts,input,input.snapshot.targets,id),/PLATFORM_COPY/);
});
