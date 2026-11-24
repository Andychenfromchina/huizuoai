import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@baishang-ai/dsh-media-runtime-darwin-arm64')return {url:new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/index.mjs',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const {receiptFixture}=await import('./clean-frame-render-receipt.test.mjs');
const {readPublicationPreview}=await import('../../app/input/packages/dsh-delivery-results/lib/work-tool-binding.js');

async function fixture(t) {
  const f=await receiptFixture(t,{clean:false});
  const manifestPath=join(f.run,'manifest.json'),manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  manifest.platforms.douyin.account='member';
  const bytes=Buffer.from(JSON.stringify(manifest));await writeFile(manifestPath,bytes);
  const manifestSha256=createHash('sha256').update(bytes).digest('hex');
  const video=manifest.artifacts.find(item=>item.kind==='video'&&item.role==='final-video');
  assert.ok(video);
  assert.equal(manifest.video,undefined);
  assert.equal(manifest.final_video,undefined);
  const work={workId:'work',cwd:f.cwd,task:{sessionId:'session',taskId:'task'}};
  const version={version:1,artifacts:[{kind:'video',sha256:video.sha256}]};
  const binding={workId:'work',taskId:'task',version:1,packageId:manifest.package_id,manifestSha256,videoSha256:video.sha256,
    platform:'douyin',account:'member'};
  return {f,work,version,binding,manifestPath:relative(f.cwd,manifestPath),video};
}

test('R71 D8/B9: publication preview reads the final video declared by a rendered-work manifest',async t=>{
  const f=await fixture(t);
  const result=await readPublicationPreview({work:f.work,version:f.version,reference:{binding:f.binding,manifestPath:f.manifestPath},check:()=>{}});
  assert.equal(result.video.sha256,f.video.sha256);
  assert.ok(result.video.relativePath.endsWith('/final.mp4'));
  assert.equal(result.manifestSha256,f.binding.manifestSha256);
  assert.ok(result.portraitCover);
  assert.equal(result.state,'partial','unrequested landscape cover and copy are not invented');
});

test('R71 D8/B9: the artifact fallback never borrows a video from another version',async t=>{
  const f=await fixture(t);
  f.binding.videoSha256='f'.repeat(64);
  await assert.rejects(readPublicationPreview({work:f.work,version:f.version,reference:{binding:f.binding,manifestPath:f.manifestPath},check:()=>{}}),
    /PUBLICATION_BINDING_CHANGED|PUBLICATION_ARTIFACT_MISMATCH/);
});
