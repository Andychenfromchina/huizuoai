import test from 'node:test';
import assert from 'node:assert/strict';
import './one-sentence-prd-t6-r1-modules.mjs';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {createDefaultStyles,getStyle,setStyle,canonicalJson,styleSha256}=await import('../../core/packages/settings/video-settings/src/style.ts');
const {renderRequestSha256}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
const copy={douyin:{title:'原片的操作步骤',description:'先固定底座，再检查连接；这两步来自本片。',lead:'底座与连接'},
  kuaishou:{title:'看清安装顺序',description:'这段视频保留了固定底座和检查连接的完整顺序。'}};

// The media bytes below are inert ordinary fixtures. Copy files are written only
// by the original Python producer, and the manifest only by the original Core
// publicationReceipt. No validator, source accessor or manifest is replaced.
// This starts at the renderer-result boundary; it does not claim a native media
// run or App writerConfirmation/finalization has executed.
async function fixture(t,{extraFinal=false}={}){
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'build90-r2-platform-copy-')));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const outputRoot=join(cwd,'run');mkdirSync(outputRoot,{mode:0o700});
  const put=(path,bytes)=>{writeFileSync(path,bytes,{mode:0o600,flag:'wx'});return {path,bytes:Buffer.byteLength(bytes),sha256:sha(bytes)};};
  const source={kind:'video',...put(join(cwd,'source.mp4'),'inert original footage fixture')};
  const runtimePin=put(join(cwd,'runtime-inert'),'not executable');
  const runtime={ffmpeg:{path:runtimePin.path,sha256:runtimePin.sha256},ffprobe:{path:runtimePin.path,sha256:runtimePin.sha256}};
  const accountOwner={platformOrigin:'https://fixture.invalid',memberId:'copy-member'},task={sessionId:'copy-session',taskId:'copy-task'};
  const captured={accountOwner,generation:'copy-generation',ownerEpoch:'copy-epoch',assertCurrent(){}};
  const target={kind:'subtitle'},styles=setStyle(createDefaultStyles(),target,{...getStyle(createDefaultStyles(),target),enabled:false});
  const rendererIdentity={build:'inert-media-contract-fixture'};
  const engine=new VideoSettingsEngine({root:join(cwd,'settings'),captureOwner:()=>captured,runtime,requestSha256:renderRequestSha256,
    session:id=>id===task.sessionId?{id,cwd,accountOwner,currentTask:task}:undefined,
    capabilities:async()=>({rendererIdentity,fonts:[],samples:[]}),
    assertContentReadPath:path=>assert.ok(path.startsWith(cwd+'/'))});
  t.after(()=>engine.close());const id=engine.identity();
  const reservation={workId:'copy-work',displayId:'copy-work',operationId:'copy-operation',reservationId:'copy-reservation',version:1};
  const unsigned={id:'copy-snapshot',ownerKey:id.ownerKey,...task,...reservation,defaultsRevision:'a'.repeat(64),
    draftRefs:[],styles,targets:[target],fonts:[],rendererIdentity,sourceBinding:{sessionId:task.sessionId}};
  const snapshot={...unsigned,sha256:styleSha256(unsigned)};
  const input={schemaVersion:1,mode:'final',snapshot,source,content:await engine.content({platformCopy:copy},id),outputRoot,runtime};
  const requestSha256=renderRequestSha256(input);
  put(join(outputRoot,'snapshot.json'),canonicalJson(snapshot));
  put(join(outputRoot,'host-request.json'),canonicalJson(input));
  const requestFile=put(join(outputRoot,'render-request.json'),canonicalJson({...input,requestSha256}));
  const code='import sys,json\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nimport render_settings\nv=json.load(sys.stdin)\nprint(json.dumps(render_settings.publication_copy_artifacts(Path(v["outputRoot"]),v["copies"]),ensure_ascii=False))\n';
  const argv=['-B','-c',code,resolve('app/input/packages/dsh-local-media-drawing')];
  const before=Date.now(),r=spawnSync('/usr/bin/python3',argv,{input:JSON.stringify({outputRoot,copies:input.content.platformCopy}),encoding:'utf8',
    env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:10000});
  console.info(JSON.stringify({boundary:'original-python-copy-writer',pid:r.pid,exitCode:r.status,signal:r.signal,durationMs:Date.now()-before,argv,
    stdout:r.stdout,stderr:r.stderr,error:r.error?.message}));
  assert.equal(r.status,0,r.stderr);
  const copies=JSON.parse(r.stdout);
  const videoPin=put(join(outputRoot,'final.mp4'),'inert final video fixture');
  const video={kind:'video',role:'final-video',path:'final.mp4',sha256:videoPin.sha256,bytes:videoPin.bytes,width:1080,height:1920};
  const extra=[];
  if(extraFinal){const pin=put(join(outputRoot,'other-final.mp4'),'inert second final fixture');
    extra.push({...video,path:'other-final.mp4',sha256:pin.sha256,bytes:pin.bytes});}
  const body={schemaVersion:1,status:'RENDERED_LOCAL',mode:'final',snapshotId:snapshot.id,snapshotSha256:snapshot.sha256,
    sourceSha256:source.sha256,requestSha256,requestFileSha256:requestFile.sha256,artifacts:[video,...extra,...copies],measurements:{targets:[]},warnings:[],commands:[]};
  const evidence=put(join(outputRoot,'render-result.json'),canonicalJson(body));
  const result={...body,evidence};
  const request={action:'render',task,operationId:reservation.operationId,targets:[target],source,content:input.content};
  const publish=()=>engine.publicationReceipt(request,reservation,input,result,'b'.repeat(64),undefined,id);
  return {input,result,copies,video,engine,id,publish};
}

test('B8 original Python copy writer and Core publication preserve two independent bodies and selected video',async t=>{
  const f=await fixture(t),{receipt,manifest}=await f.publish(),m=JSON.parse(manifest);
  assert.equal(receipt.output_root,f.input.outputRoot);
  assert.equal(receipt.manifest_sha256,sha(manifest));
  for(const pf of Object.keys(copy)){
    const ref=m.platforms[pf].copy,bytes=readFileSync(join(f.input.outputRoot,ref.path));
    assert.deepEqual(JSON.parse(bytes),copy[pf]);assert.equal(ref.sha256,sha(bytes));
    assert.equal(ref.path,'publish-copy-'+pf+'.json');
    assert.ok(receipt.artifacts.some(a=>a.role==='platform-copy'&&a.platform===pf&&a.sha256===ref.sha256));
  }
  assert.notEqual(m.platforms.douyin.copy.sha256,m.platforms.kuaishou.copy.sha256);
  // The existing publisher's sourceAsset('video') consumes video/final_video;
  // a manifest containing only artifacts cannot enter upload as this producer.
  assert.deepEqual(m.video??m.final_video,{path:f.video.path,sha256:f.video.sha256},
    'actual producer manifest must expose its selected video to the unchanged publisher');
});

test('B8 original Core rejects missing, wrong-platform and rehashed changed copy before publication',async t=>{
  const f=await fixture(t),original=structuredClone(f.result.artifacts);
  for(const artifacts of [original.filter(a=>a.platform!=='douyin'),original.map(a=>a.platform==='douyin'?{...a,platform:'wechat_channels'}:a)])
    await assert.rejects(f.engine.verifyArtifacts(artifacts,f.input,f.input.snapshot.targets,f.id),/PLATFORM_COPY/);
  const changed=Buffer.from(JSON.stringify({...copy.douyin,description:'另一个片段的内容'}));
  const file=f.copies.find(a=>a.platform==='douyin');writeFileSync(join(f.input.outputRoot,file.path),changed);
  await assert.rejects(f.engine.verifyArtifacts(original,f.input,f.input.snapshot.targets,f.id),/SOURCE_CHANGED/);
  const rebound=original.map(a=>a.platform==='douyin'?{...a,sha256:sha(changed),bytes:changed.length}:a);
  await assert.rejects(f.engine.verifyArtifacts(rebound,f.input,f.input.snapshot.targets,f.id),/PLATFORM_COPY/);
});

test('B8 actual validated artifacts reject ambiguous final videos before publication',async t=>{
  const f=await fixture(t,{extraFinal:true});
  await assert.rejects(f.publish(),error=>error.code==='PUBLICATION_VIDEO_AMBIGUOUS');
});
