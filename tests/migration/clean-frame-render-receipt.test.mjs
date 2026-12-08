// stage2-r78 migration note: adapted from the R71 source tree
// (tests/migration/clean-frame-render-receipt.test.mjs, sha256 e2783b8975cc5c13483856e2a1bb5d095b382e0821127491a0211bc6398a513d).
// The migration changed the atomic-write resolve-hook target:
// ../../core/packages/util/atomic-write/lib/index.js (R71 layout) ->
// ../../packages/util/atomic-write/lib/types/index.js (candidate-local tsc emit).
// The proofreading projection also exercises this fixture's finished Host run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
 if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../packages/util/atomic-write/lib/types/index.js',import.meta.url).href,shortCircuit:true};
 return next(specifier,context);
}});
const {readRenderReceipt}=await import('../../app/input/packages/dsh-delivery-results/lib/render-receipt.js');
const {createHostRuns}=await import('../../app/input/guard/lib/host-runs.js');
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
export const canonical=v=>JSON.stringify(sorted(v));
// Independently written on-disk receipt fixture; no renderer, media worker or reader stub.
// Uses the reader's retained historical clock contract to isolate this artifact role.
export async function receiptFixture(t,{clean=true,change=()=>{}}={}){
 const cwd=await realpath(await mkdtemp(join(tmpdir(),'clean-frame-receipt-')));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await mkdir(join(cwd,'media-output'),{mode:0o700});
 const runs=createHostRuns(join(cwd,'media-output')),run=runs.allocate();
 const put=async(path,value)=>{const bytes=Buffer.isBuffer(value)?value:Buffer.from(typeof value==='string'?value:canonical(value));await writeFile(join(run,path),bytes);return {path,sha256:hash(bytes),bytes:bytes.length};};
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMxkAAAAASUVORK5CYII=','base64');
 const video={kind:'video',role:'final-video',renderGraphVersion:1,...await put('final.mp4','controlled final bytes'),width:1,height:1,parentSha256:hash('original source')};
 const cover={kind:'cover',...await put('cover.png',png),platform:'douyin',orientation:'vertical',width:1,height:1};
 const frame={kind:'preview',role:'clean-cover-frame',...await put('frame.png',png),parentSha256:video.parentSha256,width:1,height:1};
 const snapshot={id:'snapshot',sessionId:'session',taskId:'task',version:1,ownerKey:'a'.repeat(64),targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],
  rendererIdentity:{schemaVersion:1,files:[{path:'render_editing.py',bytes:48402,sha256:'c4b76d0d06d2ea25977b9e2a459ec75bf039f8e93c0a8dfc435be268ead3436c'}]}};
 const source={kind:'video',path:join(cwd,'source.mp4'),sha256:video.parentSha256};await writeFile(source.path,'original source');
 const editing={audio:{loudness:{enabled:false}}};
 change({snapshot,frame,video,cover,source});
 snapshot.sha256=hash(canonical(snapshot));
 const request={snapshot,source,outputRoot:run,content:{},runtime:{},editing};
 request.requestSha256=hash(canonical(request));await put('host-request.json',request);
 const graph=await put('graph.txt','controlled graph');
 const technical={schemaVersion:1,status:'MEASURED',videoSha256:video.sha256,fullDecode:'PASS',warnings:[],frameRate:'25',frameCount:25};
 const qc={schema_version:'baishang-video-content-qc.v1',video_sha256:video.sha256,technical,subtitle:null,status:'NEEDS_REVIEW',technical_status:'PASS',subtitle_sync_status:'NOT_APPLICABLE'};
 const contentQc={kind:'receipt',role:'content-qc',...await put('qc.json',qc)};
 const artifacts=[video,cover,...clean?[frame]:[],contentQc];
 const data={schemaVersion:1,source,runtime:request.runtime,settings:editing,
  singleFinal:{schemaVersion:1,requestSha256:request.requestSha256,source,video,targets:[],graph:{...graph,path:join(run,graph.path)},subtitle:null},
  reeditSource:{original:source,originalContent:{},settings:editing,segments:[{sourceStartFrame:0,sourceEndFrame:25,outputStartFrame:0,outputEndFrame:25,sourceStartSeconds:0,sourceEndSeconds:1,outputStartSeconds:0,outputEndSeconds:1}],cleanEditedMaster:'NOT_CREATED_SINGLE_ENCODE',burnedFinalNotRevisionSource:true},
  artifacts:[...artifacts],encoding:{finalEncodeCount:1,outputPath:join(run,video.path),measurementPassCount:0},qc:{semantic:'UNVERIFIED',technical,warnings:[]},
  audio:{sampleRate:48000,channels:2,sampleCutRounding:'nearest native sample ties to even',encoding:'AAC_48000_192K',sampleMapping:[{sourceStartSample:0,sourceEndSample:48000,outputStartSample:0,outputEndSample:48000,expectedOutputStartSample:0,expectedOutputEndSample:48000,startDriftSeconds:0,endDriftSeconds:0}]},
  comparison:{frameRate:'25'},after:{durationSeconds:1},integratedSubtitle:null};
 data.segments=data.reeditSource.segments;
 artifacts.push({kind:'receipt',role:'editing',...await put('editing.json',data)});
 const snapPin=await put('snapshot.json',snapshot),snapshotRef={id:snapshot.id,sha256:snapshot.sha256,path:snapPin.path,file_sha256:snapPin.sha256};
 const manifest={schema_version:'baishang-video-settings-manifest.v1',session_id:'session',task_id:'task',version:1,request_sha256:request.requestSha256,snapshot:snapshotRef,artifacts,
  platforms:{douyin:{covers:{portrait_3_4:{path:cover.path,sha256:cover.sha256,orientation:'vertical',snapshot_sha256:snapshot.sha256}}}}};
 const manifestPin=await put('manifest.json',manifest);
 const receipt={schema_version:'baishang-video-settings-render.v1',session_id:'session',task_id:'task',operation_id:'render-operation',version:1,redo_of_version:null,output_root:run,request_sha256:request.requestSha256,
  snapshot:snapshotRef,manifest_path:manifestPin.path,manifest_sha256:manifestPin.sha256,artifacts,editing:data};
 runs.finish(run);
 return {cwd,run,receipt,read:()=>readRenderReceipt(cwd,'session','task',receipt),put};
}
// Imported only as a fixture by the automatic-delivery tests; register these cases once in their own test entry.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
test('proofreading pages keep the complete rendered cue on the edited clock and every editable word',async t=>{
 const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
 const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
 const f=await receiptFixture(t),{receipt,cwd}=f,workId='work-original';
 const accountOwner={platformOrigin:'https://fixture.invalid',memberId:'fixture'},header={id:receipt.session_id,cwd,accountOwner};
 const bindings={root:join(cwd,'private'),captureOwner:()=>({accountOwner,ownerEpoch:'epoch',assertCurrent(){}}),session:()=>header,
  workActionCapabilities:()=>[{action:'reviseSubtitle',enabled:true}],executeWorkAction:()=>assert.fail('overlong subtitle reached execution')};
 const service=createVideoWorks({getBindings:()=>bindings,workspaceRoot:cwd,sessionQuery:{
  listSessions:async()=>[header],readSession:async()=>({session:header,events:[],inheritedEventCount:0})}});
 t.after(()=>service.close());
 const words=['原','词','校','对'].map((word,i)=>({word,start:i,end:i+1}));
 const cues=[{text:'原词',start:0,end:2,display:{text:'原词',sourceIndices:[10,11]}},
  {text:'校对',start:2,end:4,display:{text:'校对。',sourceIndices:[17,18]}}];
 const final=receipt.artifacts[0],mapped={kind:'transcript',role:'mapped-transcript',...await f.put('mapped.json',words)};
 const store=new VideoWorkStore(join(bindings.root,'video-works')),ownerKey=digest(accountOwner);
 for(const [name,segments] of [['edited',cues],['split',[
  {text:'原',start:0,end:0.4},{text:'原',start:0.4,end:1},...cues.slice(1)]],['legacy',null]]){
  await t.test(name,async()=>{
   const data={schemaVersion:1,status:'SUBTITLE_DATA_NOT_QC',videoSha256:final.sha256,binding:{requestSha256:receipt.request_sha256,
    snapshot:{id:receipt.snapshot.id,sha256:receipt.snapshot.sha256,workId,version:1}},transcripts:[{sha256:mapped.sha256}],words,...(segments&&{cues:segments})};
   const subtitle={kind:'transcript',role:'final-subtitle',...await f.put('subtitles.json',data)};
   const evidence={...receipt,work_id:workId,artifacts:[final,mapped,subtitle]};
   const version={version:1,kind:'make',operationId:'render',requestDigest:receipt.request_sha256,status:'COMPLETED',
    snapshot:{source:{kind:'video',sha256:final.parentSha256},...(name==='edited'?{targets:[{kind:'subtitle',ratio:'16:9'}],
     styles:{subtitle:{maxCharsPerLine:11},subtitleRatios:{'16:9':{maxCharsPerLine:8}}}}:{})},receipt:evidence,
    artifacts:evidence.artifacts.map(a=>({kind:a.kind,path:relative(cwd,join(f.run,a.path)),sha256:a.sha256}))};
   await store.update(ownerKey,()=>{},state=>{state.works[workId]={workId,displayId:workId,title:'字幕',task:{sessionId:header.id,taskId:receipt.task_id},
    cwd,grants:{[header.id]:{enabled:true,revision:1}},versions:[version]};});
   const pages=[];
   for(const offset of [0,3]){
    const response=await service.call({action:'detail',version:1,workId,ownerEpoch:'epoch',projection:'proofreading',proofreadLimit:3,proofreadOffset:offset},{sessionId:header.id});
    assert.equal(response.work.proofread.state,'available',response.work.proofread.reason);pages.push(response.work.proofread);
   }
   assert.deepEqual(pages.flatMap(p=>p.words.map(w=>w.wordIndex)),[0,1,2,3]);
   if(name==='edited')assert.deepEqual(pages.map(page=>page.maxCharsPerLine),[8,8]);
   if(name==='edited'){
    await assert.rejects(service.call({action:'reviseSubtitle',version:1,workId,ownerEpoch:'epoch',operationId:'too-long',
     replacements:[{wordIndex:0,endWordIndex:1,text:'一二三四五六七八九'}]},{sessionId:header.id}),{code:'SUBTITLE_CUE_TEXT_TOO_LONG'});
    const capabilities=bindings.workActionCapabilities;
    try{
      bindings.workActionCapabilities=()=>[{action:'reviseSubtitle',enabled:false,reason:'LOCAL_RENDER_BINDING_UNAVAILABLE',missingBinding:'writer'}];
      const detail=await service.call({action:'detail',workId,version:1,ownerEpoch:'epoch',projection:'basic'},{sessionId:header.id});
      assert.equal(detail.work.progress.actions.find(a=>a.action==='reviseSubtitle').missingBinding,'writer');
      await assert.rejects(service.call({action:'reviseSubtitle',version:1,workId,ownerEpoch:'epoch',operationId:'missing-writer',
        replacements:[{wordIndex:0,text:'好'}]},{sessionId:header.id}),{code:'LOCAL_RENDER_BINDING_UNAVAILABLE',missingBinding:'writer'});
    }finally{bindings.workActionCapabilities=capabilities;}
    const cross={index:1,start:2,end:4,text:'校对。',wordIndices:[2,3]};
    assert.deepEqual(pages[0].cues,[{index:0,start:0,end:2,text:'原词',wordIndices:[0,1]},cross]);assert.deepEqual(pages[1].cues,[cross]);
   }else for(const page of pages)assert.deepEqual(page.cues??[],[]);
  });
 }
});
test('actual reader accepts independently pinned final graph without clean frame',async t=>{
 const f=await receiptFixture(t,{clean:false});const result=await f.read();assert.equal(result.metadata.source_sha256,hash('original source'));
});
test('actual reader accepts source-parent clean PNG with unique final and cover target',async t=>{
 const f=await receiptFixture(t);const result=await f.read();assert.ok(result.declared.some(a=>a.path.endsWith('frame.png')));
 assert.notEqual(f.receipt.artifacts[0].sha256,hash('original source'));
});
test('copy revision reads the authorized original cover and rejects cross-run substitution',async t=>{
 const f=await receiptFixture(t);
 const runs=createHostRuns(join(f.cwd,'media-output')), run=runs.allocate();
 const cover=f.receipt.artifacts.find(item=>item.kind==='cover');
 const pin={platform:cover.platform,orientation:cover.orientation,path:join(f.run,cover.path),
  sha256:cover.sha256,snapshotSha256:f.receipt.snapshot.sha256};
 const write=async(path,value)=>{const bytes=Buffer.from(canonical(value));await writeFile(join(run,path),bytes);return {path,sha256:hash(bytes),bytes:bytes.length};};
 const snapshot={id:'copy',sessionId:'session',taskId:'task',version:2};snapshot.sha256=hash(canonical(snapshot));
 const snap=await write('snapshot.json',snapshot),snapshotRef={id:snapshot.id,sha256:snapshot.sha256,path:snap.path,file_sha256:snap.sha256};
 const source={kind:'video',path:join(f.run,'final.mp4'),sha256:f.receipt.artifacts[0].sha256};
 const request={snapshot,source,outputRoot:run,reusedCovers:[pin]};
 request.requestSha256=hash(canonical(request));const host=await write('host-request.json',request);
 const artifacts=[{kind:'receipt',role:'platform-copy',...await write('copy.json',{title:'修订标题'})}];
 const manifest={schema_version:'baishang-video-settings-manifest.v1',session_id:'session',task_id:'task',version:2,
  request_sha256:request.requestSha256,snapshot:snapshotRef,artifacts,platforms:{douyin:{covers:{portrait_3_4:{
   path:relative(run,pin.path),sha256:pin.sha256,orientation:pin.orientation,snapshot_sha256:pin.snapshotSha256}}}}};
 const m=await write('manifest.json',manifest);
 const receipt={...f.receipt,version:2,redo_of_version:1,output_root:run,request_sha256:request.requestSha256,
  snapshot:snapshotRef,manifest_path:m.path,manifest_sha256:m.sha256,artifacts};
 runs.finish(run);
 const read=coverPins=>readRenderReceipt(f.cwd,'session','task',receipt,undefined,{forRenderReceipt:async()=>({
  check:()=>{},assertCurrent:async()=>{},assertFile:path=>path===join(run,host.path)?host:null,reusedCovers:coverPins})});
 const result=await read([pin]);
 assert.ok(result.declared.some(file=>file.sha256===pin.sha256&&file.path===relative(f.cwd,pin.path)));
 await assert.rejects(read([{...pin,path:join(f.run,'frame.png')}]),/DELIVERY_RENDER_NOT_VERIFIED/);
 await assert.rejects(read(undefined),/DELIVERY_RENDER_NOT_VERIFIED/);
});
test('actual reader refuses wrong clean-frame graph, path, file and owner bindings',async t=>{
 for(const [name,options,after] of [
  ['wrong-parent',{change:({frame})=>frame.parentSha256='f'.repeat(64)}],
  ['non-PNG',{change:({frame})=>frame.path='frame.jpg'}],
  ['no-final',{change:({video})=>delete video.renderGraphVersion}],
  ['no-cover-target',{change:({snapshot})=>snapshot.targets=[]}],
  ['sentence-edits-require-subtitle-target',{change:({snapshot})=>snapshot.cueEdits=[{wordIndex:0,endWordIndex:0,text:''}]}],
  ['path-escape',{change:({frame})=>frame.path='../frame.png'}],
  ['PNG-name-with-non-PNG-bytes',{change:({frame})=>frame.sha256=hash('not png')},f=>writeFile(join(f.run,'frame.png'),'not png')],
  ['replaced-file',{},f=>writeFile(join(f.run,'frame.png'),'changed')],
  ['wrong-session',{},f=>{f.receipt.session_id='other';}],
  ['snapshot-owner',{},async f=>{const {readFile}=await import('node:fs/promises');const p=join(f.run,'snapshot.json'),v=JSON.parse(await readFile(p));v.ownerKey='b'.repeat(64);await writeFile(p,canonical(v));}],
 ])await t.test(name,async t=>{const f=await receiptFixture(t,options);await after?.(f);await assert.rejects(f.read());});
});

}
