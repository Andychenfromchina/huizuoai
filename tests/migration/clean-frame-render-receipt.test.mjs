// stage2-r78 migration note: adapted from the R71 source tree
// (tests/migration/clean-frame-render-receipt.test.mjs, sha256 e2783b8975cc5c13483856e2a1bb5d095b382e0821127491a0211bc6398a513d).
// The only change is the atomic-write resolve-hook target:
// ../../core/packages/util/atomic-write/lib/index.js (R71 layout) ->
// ../../packages/util/atomic-write/lib/types/index.js (candidate-local tsc emit).
// Assertions, fixture data and all other bytes are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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
test('actual reader accepts independently pinned final graph without clean frame',async t=>{
 const f=await receiptFixture(t,{clean:false});const result=await f.read();assert.equal(result.metadata.source_sha256,hash('original source'));
});
test('actual reader accepts source-parent clean PNG with unique final and cover target',async t=>{
 const f=await receiptFixture(t);const result=await f.read();assert.ok(result.declared.some(a=>a.path.endsWith('frame.png')));
 assert.notEqual(f.receipt.artifacts[0].sha256,hash('original source'));
});
test('actual reader refuses wrong clean-frame graph, path, file and owner bindings',async t=>{
 for(const [name,options,after] of [
  ['wrong-parent',{change:({frame})=>frame.parentSha256='f'.repeat(64)}],
  ['non-PNG',{change:({frame})=>frame.path='frame.jpg'}],
  ['no-final',{change:({video})=>delete video.renderGraphVersion}],
  ['no-cover-target',{change:({snapshot})=>snapshot.targets=[]}],
  ['path-escape',{change:({frame})=>frame.path='../frame.png'}],
  ['PNG-name-with-non-PNG-bytes',{change:({frame})=>frame.sha256=hash('not png')},f=>writeFile(join(f.run,'frame.png'),'not png')],
  ['replaced-file',{},f=>writeFile(join(f.run,'frame.png'),'changed')],
  ['wrong-session',{},f=>{f.receipt.session_id='other';}],
  ['snapshot-owner',{},async f=>{const {readFile}=await import('node:fs/promises');const p=join(f.run,'snapshot.json'),v=JSON.parse(await readFile(p));v.ownerKey='b'.repeat(64);await writeFile(p,canonical(v));}],
 ])await t.test(name,async t=>{const f=await receiptFixture(t,options);await after?.(f);await assert.rejects(f.read());});
});

}
