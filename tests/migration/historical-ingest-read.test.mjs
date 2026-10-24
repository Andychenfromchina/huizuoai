import test from 'node:test';
import {stripTypeScriptTypes} from 'node:module';
import assert from 'node:assert/strict';
import * as host from '../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs';
import {implementationIdentity} from '../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs';

const root='/app/input/packages/dsh-local-media-drawing/';
const names=[['draw-python','draw.py'],['ingest-python','render_ingest.py'],['settings-python','render_settings.py'],['subtitle-python','render_subtitle_png.py']];
const pin=(role,path,sha='a')=>({role,path,sha256:sha.repeat(64),bytes:12});
function fixture(){
 const files=[...names.map(([r,n])=>pin(r,root+n)),pin('bundled-python','/python'),pin('ffmpeg','/ffmpeg'),pin('ffprobe','/ffprobe')];
 const request={implementation:{files,sha256:implementationIdentity(files).sha256},runtime:{},originalSource:{kind:'video',path:'/video.mp4',sha256:'c'.repeat(64)}};
 const historical={rendererIdentity:{schemaVersion:1,receiptPolicy:'codec-peak-v1',files:names.map(([,path])=>({path,bytes:12,sha256:'b'.repeat(64)}))},runtime:{ffmpeg:{path:'/ffmpeg',sha256:'a'.repeat(64)},ffprobe:{path:'/ffprobe',sha256:'a'.repeat(64)}}};
 const old=files.map(f=>f.path.startsWith(root)?{...f,sha256:'b'.repeat(64)}:f);
 const ingest={originalSource:request.originalSource,workingSource:request.originalSource,normalization:{mode:'none',implementationSha256:implementationIdentity(old).sha256}};
 return{request,historical,ingest};
}
const select=(f,h=f.historical)=>host.ingestVerificationRequest?host.ingestVerificationRequest(f.ingest,f.request,h):f.request;
test('historical no-normalization receipt selects its bound producer without altering current runtime',()=>{
 const f=fixture(),before=structuredClone(f),selected=select(f);
 assert.equal(selected.implementation.sha256,f.ingest.normalization.implementationSha256);
 assert.equal(selected.runtime,f.request.runtime);assert.deepEqual(f,before);
});
test('changed, missing, or duplicate historical producer pins fail closed',()=>{
 for(const change of [h=>h.rendererIdentity.files[0].sha256='d'.repeat(64),h=>h.rendererIdentity.files.pop(),h=>h.rendererIdentity.files.push(h.rendererIdentity.files[0]),h=>h.runtime.ffmpeg.sha256='e'.repeat(64)]){
  const f=fixture();change(f.historical);assert.throws(()=>select(f),{code:'EDIT_INGEST_CONTRACT_INVALID'});
 }
});
test('write callers without historical evidence remain on strict current producer',()=>{
 const f=fixture();assert.equal(select(f,null).implementation.sha256,f.request.implementation.sha256);
});
test('historical normalized output is not accepted through the no-normalization read path',()=>{
 const f=fixture();f.ingest.normalization.mode='cfr';assert.throws(()=>select(f),{code:'EDIT_INGEST_CONTRACT_INVALID'});
});
test('historical source/working mismatch fails closed',()=>{
 const f=fixture();f.ingest.workingSource={...f.ingest.workingSource,sha256:'f'.repeat(64)};assert.throws(()=>select(f),{code:'EDIT_INGEST_CONTRACT_INVALID'});
});

test('readWork forwards historical producer only for its explicit read-only path',async()=>{
 const {readFile}=await import('node:fs/promises'),vm=await import('node:vm');
 const source=await readFile(new URL('../../core/packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
 const at=source.indexOf('    await sourceAccess()',source.indexOf('const sourceAccess ='));
 const code=source.slice(at,source.indexOf('    const artifactPin',at));
 for(const historicalRead of [false,true]){
  const input={snapshot:{ingest:{},rendererIdentity:{marker:'bound-snapshot'}},runtime:{marker:'bound-request'}},seen=[];
  const run=vm.runInNewContext('(async function(){'+stripTypeScriptTypes(code)+'})',{historicalRead,input,sourceAccess:async()=>{},id:{check(){}},signal:new AbortController().signal});
  await run.call({bindings:{verifyIngest:async(value,options)=>seen.push(options)}});
  assert.deepEqual(JSON.parse(JSON.stringify(seen[0].historicalProducer??null)),historicalRead?{rendererIdentity:input.snapshot.rendererIdentity,runtime:input.runtime}:null);
 }
});
test('memo identity separates historical verification from strict current-producer verification',async()=>{
 const {readFile}=await import('node:fs/promises'),vm=await import('node:vm');
 const source=await readFile(new URL('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs',import.meta.url),'utf8');
 const text=source.match(/const verificationKey=value=>(.*);/)[1];
 const key=sha=>vm.runInNewContext('(value=>'+text+')',{memberRoot:'/member',durationSeconds:5,verificationRequest:{implementation:{sha256:sha}}})({same:'ingest'});
 assert.notEqual(JSON.stringify(key('historical')),JSON.stringify(key('current')));
});
test('empty non-executable renderer markers do not invalidate bound producer roles',()=>{
 const f=fixture();f.historical.rendererIdentity.files.push({path:'vendor/py.typed',bytes:0,sha256:'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'});
 assert.equal(select(f).implementation.sha256,f.ingest.normalization.implementationSha256);
});
