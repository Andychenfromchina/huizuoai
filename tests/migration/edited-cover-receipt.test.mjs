import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyEditedCoverDecode} from '../../core/packages/settings/video-settings/src/audio-tail-clock.ts';
// Expected input pins are rebound from admitted inputs, never from the consumer output.
const runtimeBaseline = {"bytes":5860480,"sha256":"95eeb56074ef7ecc41ab24c5e8f4f9dbf28d5585649816db750b547c191b42fe"};
const retiredRuntimeBaselines = [{"bytes":5876392,"sha256":"e6c70f258e99d53d0aa72af9e9b2fbeb19d9571d1e9104f93abd7c401500229a"}];
function fixture(){const edited={image:{path:'/fixture/cover.png'},binding:{canvas:{width:512,height:384}}};
const runtime={path:'/packages/dsh-imagemagick-runtime-darwin-arm64/bin/magick',...runtimeBaseline};
const measurement={imageMagick:{runtime,decoded:'PNG 512 384'}};
const commands=[{stage:'edited-cover-imagemagick',argv:[runtime.path,'-regard-warnings','-limit','memory','256MiB','-limit','map','0','-limit','disk','0','PNG:'+edited.image.path,'-format','%m %w %h','info:'],exitCode:0,timedOut:false,process:{writerState:'REAPED',exitCode:0,signal:null},stdout:'PNG 512 384'}];return {edited,measurement,commands};}
test('edited cover facts require the exact successful ImageMagick decode',()=>{const f=fixture();assert.doesNotThrow(()=>verifyEditedCoverDecode(f.edited,f.measurement,f.commands));
for(const mutate of [f=>f.measurement.imageMagick.runtime.sha256='a'.repeat(64),f=>f.measurement.imageMagick.decoded='JPEG 512 384',f=>f.commands=[],f=>f.commands.push(f.commands[0]),f=>f.commands[0].argv[11]='PNG:/another/file',f=>f.commands[0].exitCode=1,f=>f.commands[0].process.writerState='RUNNING',f=>f.commands[0].stdout='PNG 513 384']){const f=fixture();mutate(f);assert.throws(()=>verifyEditedCoverDecode(f.edited,f.measurement,f.commands),{code:'INVALID_RENDER_FACTS'});}});


test('macOS13 ImageMagick receipt binds all emitted consumers and rejects retired input',async()=>{
 const faces=[verifyEditedCoverDecode,
  (await import('../../core/packages/settings/video-settings/lib/types/audio-tail-clock.js')).verifyEditedCoverDecode,
  (await import('../../app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js')).verifyEditedCoverDecode];
 for(const verify of faces){
  const f=fixture();assert.doesNotThrow(()=>verify(f.edited,f.measurement,f.commands));
  for(const baseline of [{...runtimeBaseline,bytes:runtimeBaseline.bytes+1},{...runtimeBaseline,sha256:'0'.repeat(64)},...retiredRuntimeBaselines]){
   const bad=fixture();Object.assign(bad.measurement.imageMagick.runtime,baseline);
   assert.throws(()=>verify(bad.edited,bad.measurement,bad.commands),{code:'INVALID_RENDER_FACTS'});
  }
  f.measurement.imageMagick.runtime.bytes=5909984;
  f.measurement.imageMagick.runtime.sha256='ce9f2c51c62ea41b8d9e8ce4fc6c980490b6daff9d78d081420abb91597d9e92';
  assert.throws(()=>verify(f.edited,f.measurement,f.commands),{code:'INVALID_RENDER_FACTS'});
 }
});
