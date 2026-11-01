import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,readFile,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readMediaReadiness} from '../../app/input/packages/dsh-local-media-drawing/video-settings.mjs';

async function fixture(change=async()=>{}) {
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'huizuo-asr-alias-')));
  const pin=async(relative,text)=>{
    const file=path.join(root,relative);await mkdir(path.dirname(file),{recursive:true});
    const data=Buffer.from(text);await writeFile(file,data,{mode:0o700});
    return {path:file,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
  };
  const python=await pin('python/bin/python3.9','fixture only; never execute');
  const vendor=await pin('vendor/package.py','fixture vendor');
  const model=await pin('models/small.pt','fixture model; no inference');
  const worker=await pin('worker.py','fixture worker'),producer=await pin('producer.py','fixture producer');
  const ffmpeg=await pin('ffmpeg','fixture ffmpeg'),ffprobe=await pin('ffprobe','fixture ffprobe');
  const manifest={schema:'huizuo-asr-runtime.v2',platform:process.platform,machine:process.arch,
    python:{path:'python/bin/python3.9',prefix:'python',sha256:python.sha256,
      files:[{...python,path:'bin/python3.9'}],excludedSystemAliases:[{path:'bin/python3',target:'python3.9'}]},
    vendor:{path:'vendor',files:[{...vendor,path:'package.py'}]},model:{...model,path:'models/small.pt'}};
  const state={root,manifest,pin,target:'python3.9',link:true};await change(state);
  if(state.link)await symlink(state.target,path.join(root,'python/bin/python3'));
  const runtimeManifest=await pin('manifest.json',JSON.stringify(manifest));
  return {root,manifest,run:async(assertCurrent=async()=>{})=>readMediaReadiness({directories:{},
    asrRuntime:{runtimeManifest,worker,producer},runtime:{ffmpeg,ffprobe},
    requirements:{asr:true,autoEditor:false},signal:new AbortController().signal,assertCurrent})};
}
test('readiness accepts only exact manifest aliases already supported by the ASR worker',async()=>{
  const f=await fixture();const before=await readFile(path.join(f.root,'manifest.json'));
  assert.equal((await f.run()).dependencies.state,'READY');
  assert.deepEqual(await readFile(path.join(f.root,'manifest.json')),before);
});
test('a runtime with no aliases remains valid',async()=>{
  const f=await fixture(async s=>{s.link=false;delete s.manifest.python.excludedSystemAliases;});
  assert.equal((await f.run()).dependencies.state,'READY');
});
for(const [name,change] of [
  ['undeclared link',async s=>{delete s.manifest.python.excludedSystemAliases;}],
  ['changed target',async s=>{s.target='./python3.9';}],
  ['outside root',async s=>{await s.pin('outside.py','outside');s.target='../../outside.py';s.manifest.python.excludedSystemAliases[0].target=s.target;}],
  ['alias chain',async s=>{await symlink('python3.9',path.join(s.root,'python/bin/chain'));s.target='chain';s.manifest.python.excludedSystemAliases.push({path:'bin/chain',target:'python3.9'});s.manifest.python.excludedSystemAliases[0].target=s.target;}],
  ['file traversal hidden by target normalization',async s=>{s.target='python3.9/../python3.9';s.manifest.python.excludedSystemAliases[0].target=s.target;}],
  ['alias traversal hidden by target normalization',async s=>{s.target='python3/../python3.9';s.manifest.python.excludedSystemAliases[0].target=s.target;}],
  ['missing alias',async s=>{s.link=false;}],
  ['invalid alias list',async s=>{s.link=false;s.manifest.python.excludedSystemAliases=null;}],
  ['duplicate alias',async s=>{s.manifest.python.excludedSystemAliases.push({...s.manifest.python.excludedSystemAliases[0]});}],
  ['alias overlaps file',async s=>{s.manifest.python.excludedSystemAliases.push({path:'bin/python3.9',target:'python3'});}],
  ['absolute target',async s=>{s.target=path.join(s.root,'python/bin/python3.9');s.manifest.python.excludedSystemAliases[0].target=s.target;}],
  ['unexpected regular file',async s=>{await s.pin('python/extra','unexpected');}],
  ['altered pinned file',async s=>{await writeFile(path.join(s.root,'python/bin/python3.9'),'changed');}],
  ['vendor symlink',async s=>{await symlink('package.py',path.join(s.root,'vendor/alias'));}],
])test(`readiness rejects ${name}`,async()=>{
  const f=await fixture(change);assert.notEqual((await f.run()).dependencies.state,'READY');
});
test('owner revocation is not converted to a ready dependency',async()=>{
  const f=await fixture();await assert.rejects(f.run(async()=>{throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}),{code:'MEMBER_CHANGED'});
});
