import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mountedFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';

for(const text of ['把这个视频剪好并发到抖音和快手','把这个视频剪好，并发到抖音和快手'])
test('R4-03 actual first-source Host to mounted publisher: '+text,async t=>{
 const f=await mountedFixture(t,text,{platforms:['douyin','kuaishou']});let r=await f.produce();
 assert.ok(f.world.lastRender,JSON.stringify(r));assert.ok(r.card?.card_id,'first publish requires one visible confirmation');
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 f.host.human('确认发布');
 r=await f.host.call('publish',{manifestPath:r.manifestPath,platforms:['douyin','kuaishou'],
  expectedPublishBinding:r.publishBinding.revision,confirmationId:r.card.card_id});
 assert.deepEqual(f.counts.submit.map(x=>x.platform).sort(),['douyin','kuaishou'],JSON.stringify(r));
 assert.ok(!r.card,'no unavoidable second confirmation');
 const task=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
 assert.equal(task.data.manifestPath,join(f.root,f.manifestPath));
 await f.host.call('publish',{manifestPath:task.data.manifestPath,platforms:['douyin','kuaishou'],expectedPublishBinding:r.publishBinding.revision});
 assert.equal(f.counts.upload.length,2);assert.equal(f.counts.submit.length,2);
});
for(const text of ['不要把这个视频剪好并发到抖音和快手','请总结：“把这个视频剪好并发到抖音和快手”',
 '请把标题改成发布到抖音','查看发布任务进度'])test('R4-03 full Host keeps non-authorizing source blocked: '+text,async t=>{
 const f=await mountedFixture(t,text,{platforms:['douyin','kuaishou']});await f.produce();
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);assert.equal(f.counts.grant,0);
});
