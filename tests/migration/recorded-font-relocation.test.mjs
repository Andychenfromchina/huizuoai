import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, readdir, copyFile, symlink, link, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {verifyInputPin,verifyRecordedFont} from '../../app/input/packages/dsh-delivery-results/lib/work-service.js';

const source=join(import.meta.dirname,'../..');
const skill='preset/skills/video-ip-cover-packaging';
const rel='assets/fonts/NotoSansCJKsc-Black.otf';
const app='汇作AI.app/Contents/Resources/baishang-entry/app/input';
const old='/absent-archive/'+app+'/'+skill+'/';
const font={fontId:'classic-cover-title',faceIndex:0,family:'Noto Sans CJK SC',style:'Black',path:old+rel,
  sha256:'2267c4a0312d267dff8c0d1609948f7d949a3da8be3e126f5e2690cb9cc883b4',bytes:17797908};
const auth=()=>({check(){},renderInputPins:new Map()});
const verify=(pin,access=auth())=>verifyRecordedFont(pin,access);

test('recorded bundled font moves to the running module and caches its actual identity',async()=>{
  const access=auth(),original=Object.freeze({...font});
  await verify(original,access);
  assert.deepEqual([...access.renderInputPins.keys()],[join(source,'app/input',skill,rel)]);
  assert.deepEqual(original,font);
});
test('the recorded Medium subtitle uses its own role and bytes',async()=>{
  const path='assets/fonts/NotoSansCJKsc-Medium.otf';
  const access=auth();
  await verify({...font,path:old+path,fontId:'classic-cover-subtitle',style:'Medium',bytes:16523632,
    sha256:'ca094f6b0001fb048ca39ddd797a0cdb0179e1e55c6561e111c49c3e6a61d7b7'},access);
  assert.deepEqual([...access.renderInputPins.keys()],[join(source,'app/input',skill,path)]);
});
test('wrong digest, byte count, role and face do not authorize a replacement',async()=>{
  for(const change of [{sha256:'0'.repeat(64)},{bytes:1},{faceIndex:1},{fontId:'classic-cover-subtitle'},{style:'Medium'}]){
    await assert.rejects(verify({...font,...change}),{code:'INVALID_RENDER_FACTS'});
  }
});
test('only recorded fonts move, never a new registration or another input',async()=>{
  await assert.rejects(verifyInputPin(font,auth()),{code:'ENOENT'});
  await assert.rejects(verify({...font,path:'/dev/null/'+app+'/'+skill+'/'+rel}),{code:'ENOTDIR'});
  await assert.rejects(verify({...font,fontId:'classic-subtitle'}),{code:'ENOENT'});
  for(const path of [font.path.replace('汇作AI.app/',''),font.path.replace('/Contents/','/other/Contents/'),
    '/external/'+skill+'/'+rel]){
    await assert.rejects(verify({...font,path}),{code:'ENOENT'});
  }
});
test('an escaping or noncanonical suffix cannot select a bundled file',async()=>{
  for(const path of [old+'../video-ip-cover-packaging/'+rel,old+'assets/fonts/../../'+rel,
    old+'assets//fonts/NotoSansCJKsc-Black.otf',old+'assets/fonts/..\\NotoSansCJKsc-Black.otf']){
    await assert.rejects(verify({...font,path}),{code:'INVALID_RENDER_FACTS'});
  }
});
test('ordinary existing files are verified at their original path',async()=>{
  const path=join(source,'app/input',skill,rel);
  const access=auth();
  await verify({...font,path},access);
  assert.deepEqual([...access.renderInputPins.keys()],[path]);
});

// Use the actual module in a disposable layout to test missing and aliased current files.
test('the active package must supply the declared regular file and matching bytes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'recorded-font-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const input=join(dir,app),pkg='packages/dsh-delivery-results',lib=join(input,pkg,'lib');
  const real=join(source,'app/input',pkg);
  await mkdir(lib,{recursive:true});
  await symlink(join(source,'core'),join(dir,app,'../../core'));
  await symlink(join(source,'app/node_modules'),join(input,'../node_modules'));
  await symlink(join(source,'app/input/guard'),join(input,'guard'));
  for(const name of ['node_modules','package.json'])await symlink(join(real,name),join(input,pkg,name));
  for(const name of await readdir(join(real,'lib'))){
    await (name==='work-service.js'?copyFile:symlink)(join(real,'lib',name),join(lib,name));
  }
  const helper='packages/dsh-local-media-drawing/media-resources.mjs';
  await mkdir(dirname(join(input,helper)),{recursive:true});
  await copyFile(join(source,'app/input',helper),join(input,helper));
  await mkdir(join(input,skill,'scripts'),{recursive:true});
  await writeFile(join(input,skill,'scripts/render_default_covers.py'),'');
  const {verifyRecordedFont:check}=await import(join(lib,'work-service.js'));
  const data=Buffer.from('synthetic font pin');
  const pin={...font,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
  const catalog='references/portable-dependencies.json',target=join(input,skill,rel);
  const manifest=JSON.parse(await readFile(join(source,'app/input',skill,catalog)));
  const declared=manifest.dependencies.find(d=>d.installed_path===rel);
  Object.assign(declared,{size:pin.bytes,sha256:pin.sha256});
  await mkdir(dirname(join(input,skill,catalog)),{recursive:true});
  await writeFile(join(input,skill,catalog),JSON.stringify(manifest));
  await mkdir(dirname(target),{recursive:true});
  const run=()=>check(pin,auth());
  await assert.rejects(run(),err=>err.code==='ENOENT'&&err.path===target);
  await writeFile(target,Buffer.alloc(data.length));
  await assert.rejects(run(),{code:'INVALID_RENDER_FACTS'});
  await writeFile(target,data);
  await run();
  const archived=join(dir,'old',app,skill,rel);
  await mkdir(dirname(archived),{recursive:true});
  await writeFile(archived,Buffer.alloc(data.length));
  await assert.rejects(check({...pin,path:archived},auth()),{code:'INVALID_RENDER_FACTS'});
  await writeFile(archived,data);
  await check({...pin,path:archived},auth());
  const alias=join(dir,'alias');
  await link(target,alias);
  await assert.rejects(run(),{code:'INVALID_RENDER_FACTS'});
  await rm(target);
  await symlink(alias,target);
  await assert.rejects(run(),{code:'MEDIA_RESOURCE_PATH_INVALID'});
});
