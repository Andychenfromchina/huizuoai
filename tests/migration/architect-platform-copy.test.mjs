import test from 'node:test';
import assert from 'node:assert/strict';
import './one-sentence-prd-t6-r1-modules.mjs';
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {canonicalJson}=await import('../../core/packages/settings/video-settings/src/style.ts');
import {mkdtempSync,writeFileSync,readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const sha=x=>createHash('sha256').update(x).digest('hex');
const copy={douyin:{title:'现场判断',description:'这段保留内容给出了现场判断\n#真实素材'},wechat_channels:{title:'现场观察',description:'面向视频号的独立正文'}};
const id={check(){}};
test('normal Engine Content retains separately authored platform copy without title fallback',async()=>{
 const value=await VideoSettingsEngine.prototype.content.call({}, {platformCopy:copy},id);
 assert.deepEqual(value.platformCopy,copy);
 for(const platformCopy of [{},{other:copy.douyin},{douyin:{title:'只有标题'}},{douyin:{...copy.douyin,path:'../copy'}},{wechat_channels:{...copy.wechat_channels,lead:'错误平台字段'}}])
  await assert.rejects(VideoSettingsEngine.prototype.content.call({}, {platformCopy},id));
});
test('normal Engine verifies every copy artifact against its original authored request',async()=>{
 const outputRoot=realpathSync(mkdtempSync(join(tmpdir(),'architect-copy-')));
 const put=(name,bytes,extra={})=>{writeFileSync(join(outputRoot,name),bytes);return {kind:'receipt',path:name,sha256:sha(bytes),bytes:Buffer.byteLength(bytes),...extra};};
 const unrelated=put('unrelated.json','{}');
 const artifacts=Object.entries(copy).map(([platform,value])=>put('publish-copy-'+platform+'.json',canonicalJson(value),{role:'platform-copy',platform}));
 const input={outputRoot,content:{platformCopy:copy},snapshot:{targets:[]}};
 const verify=items=>VideoSettingsEngine.prototype.verifyArtifacts.call(Object.create(VideoSettingsEngine.prototype),items,input,[],id);
 await verify(artifacts);
 await assert.rejects(verify([unrelated]),/PLATFORM_COPY/);
 const changed=put(artifacts[0].path,canonicalJson({...copy.douyin,description:'另一个内容'}),{role:'platform-copy',platform:'douyin'});
 await assert.rejects(verify([changed,artifacts[1]]),/PLATFORM_COPY/);
 assert.equal(readFileSync(join(outputRoot,artifacts[1].path),'utf8'),canonicalJson(copy.wechat_channels));
});
