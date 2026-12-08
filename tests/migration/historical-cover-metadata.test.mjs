import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,next){
  if(s.endsWith('/core/packages/settings/video-settings/lib/index.js'))return {url:new URL('../../packages/settings/video-settings/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(s,c);
}});
const {ingestVerificationRequest}=await import('../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs');
const {implementationIdentity,sha256}=await import('../../app/input/packages/dsh-local-media-drawing/ingest-contract.mjs');

function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'historical-cover-metadata-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const reference=new URL('../../app/input/preset/skills/video-ip-cover-packaging/references/',import.meta.url);
  const body=readFileSync(new URL('default-cover-style.json',reference),'utf8'),current=JSON.parse(body).renderer.sha256;
  const previous='6449255925ac68440ebb0951b64445014636ed5b2617cccca8f6718cb1eb973b';
  const names={'cover-profile-json':'default-cover-style.json','dependencies-json':'portable-dependencies.json'};
  const files=['bundled-python','draw-python','ingest-python','settings-python','subtitle-python','ffmpeg','ffprobe'].map((role,i)=>({role,path:join(root,role==='draw-python'?'draw/draw.py':`${role}.py`),sha256:String(i+1).repeat(64),bytes:1}));
  for(const file of files.filter(x=>['ingest-python','settings-python','subtitle-python'].includes(x.role)))file.path=join(root,'draw',file.role+'.py');
  files.push({role:'cover-renderer-python',path:join(root,'preset/assets/render_covers.py'),sha256:current,bytes:1});
  const oldFiles=structuredClone(files);oldFiles.at(-1).sha256=previous;
  for(const [role,name] of Object.entries(names)){
    const bytes=readFileSync(new URL(name,reference)),text=bytes.toString('utf8');assert.equal(text.split(current).length,2);
    const old=Buffer.from(text.replace(current,previous)),path=join(root,name);writeFileSync(path,bytes);
    files.push({role,path,sha256:sha256(bytes),bytes:bytes.length});oldFiles.push({role,path,sha256:sha256(old),bytes:old.length});
  }
  const runtime=Object.fromEntries(files.filter(x=>['ffmpeg','ffprobe'].includes(x.role)).map(({role,path,sha256})=>[role,{path,sha256}]));
  const source={kind:'video',path:join(root,'source.mp4'),sha256:'a'.repeat(64)};
  const request={implementation:{sha256:implementationIdentity(files).sha256,files},runtime};
  const ingest={originalSource:source,workingSource:source,normalization:{mode:'none',implementationSha256:implementationIdentity(oldFiles).sha256}};
  const producer={runtime,rendererIdentity:{schemaVersion:1,receiptPolicy:'codec-peak-v1',files:oldFiles.filter(x=>x.path.includes('/draw/')).map(({path,bytes,sha256})=>({path:path.split('/draw/')[1],bytes,sha256})).concat([{path:'video-ip-cover-packaging/assets/render_covers.py',bytes:1,sha256:previous}])}};
  return {request,ingest,producer,oldFiles,current,previous,names};
}

test('historical cover declarations recover exact old resource identity without changing current pins',t=>{
  const f=fixture(t),before=structuredClone(f.request),out=ingestVerificationRequest(f.ingest,f.request,f.producer);
  assert.equal(out.implementation.sha256,f.ingest.normalization.implementationSha256);
  for(const old of f.oldFiles)assert.equal(out.implementation.files.find(x=>x.role===old.role).sha256,old.sha256);
  assert.deepEqual(f.request,before);
  for(const pin of f.request.implementation.files.filter(x=>x.role in f.names))assert.equal(sha256(readFileSync(pin.path)),pin.sha256);
});
function movedAppFixture(t) {
  const f=fixture(t),files=f.request.implementation.files;
  const draw=files.find(file=>file.role==='draw-python'),before=draw.path.slice(0,-'draw.py'.length);
  const packages=join(before,'relocated','汇作AI.app','Contents','Resources','baishang-entry','app','input','packages');
  for(const file of files){
    if(file.path.startsWith(before))file.path=join(packages,'dsh-local-media-drawing',file.path.slice(before.length));
    if(['ffmpeg','ffprobe'].includes(file.role)){
      const suffix=join('dsh-media-runtime-darwin-arm64','bin',file.role);
      file.path=join(packages,suffix);
      f.producer.runtime[file.role].path=join('/Applications/汇作AI.app/Contents/Resources/baishang-entry/app/input/packages',suffix);
    }
  }
  return f;
}
test('normal desktop relocation preserves the same recorded shipped tools for historical passthrough media',t=>{
  const f=movedAppFixture(t),old=structuredClone(f.producer);
  const result=ingestVerificationRequest(f.ingest,f.request,f.producer);
  assert.equal(result.implementation.sha256,f.ingest.normalization.implementationSha256);
  for(const role of ['ffmpeg','ffprobe'])assert.equal(result.implementation.files.find(file=>file.role===role).path,f.request.implementation.files.find(file=>file.role===role).path);
  assert.deepEqual(f.producer,old);
});
for(const mutation of ['foreign-old-tool','foreign-active-tool','changed-tool-bytes','extra-runtime-field','changed-working-source','different-old-root'])test('desktop relocation rejects '+mutation,t=>{
  const f=movedAppFixture(t);
  if(mutation==='foreign-old-tool')f.producer.runtime.ffmpeg.path='/opt/local/bin/ffmpeg';
  if(mutation==='foreign-active-tool')f.request.implementation.files.find(file=>file.role==='ffmpeg').path='/opt/local/bin/ffmpeg';
  if(mutation==='changed-tool-bytes')f.producer.runtime.ffmpeg.sha256='c'.repeat(64);
  if(mutation==='extra-runtime-field')f.producer.runtime.ffprobe.marker='x';
  if(mutation==='changed-working-source')f.ingest.workingSource={...f.ingest.workingSource,path:'/some/other.mov'};
  if(mutation==='different-old-root')f.producer.runtime.ffmpeg.path='/tmp/copied'+f.producer.runtime.ffmpeg.path;
  assert.throws(()=>ingestVerificationRequest(f.ingest,f.request,f.producer),{code:'EDIT_INGEST_CONTRACT_INVALID'});
});
test('historical transformed media requires its own producer and reports the rejected pin',t=>{
  const f=fixture(t);
  f.ingest.normalization.mode='timeline-cfr';
  f.ingest.workingSource={...f.ingest.originalSource,path:'/workspace/cache/working.mov'};
  assert.throws(()=>ingestVerificationRequest(f.ingest,f.request,f.producer),{
    code:'EDIT_INGEST_CONTRACT_INVALID',field:'ingest.normalization.implementationSha256',retryable:false,
  });
});
for(const mutation of ['other-content','wrong-original-renderer','wrong-current-pin','wrong-schema'])test('historical cover declarations reject '+mutation,t=>{
  const f=fixture(t),pin=f.request.implementation.files.find(x=>x.role==='cover-profile-json');
  if(mutation==='wrong-original-renderer')f.producer.rendererIdentity.files.at(-1).sha256='e'.repeat(64);
  else{
    let text=readFileSync(pin.path,'utf8');
    if(mutation==='other-content')text=text.replace('"pad": false','"pad": true');
    if(mutation==='wrong-schema')text=text.replace('baishang-default-cover-style.v1','baishang-default-cover-style.v2');
    if(mutation==='wrong-current-pin')text+=' ';
    assert.notEqual(text,readFileSync(pin.path,'utf8'));
    writeFileSync(pin.path,text);
    if(mutation!=='wrong-current-pin'){pin.bytes=Buffer.byteLength(text);pin.sha256=sha256(text);f.request.implementation.sha256=implementationIdentity(f.request.implementation.files).sha256;}
  }
  assert.throws(()=>ingestVerificationRequest(f.ingest,f.request,f.producer),{code:'EDIT_INGEST_CONTRACT_INVALID'});
});
