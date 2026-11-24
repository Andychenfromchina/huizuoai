import test from 'node:test';
import assert from 'node:assert/strict';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
const {isHumanPublishTask}=await platform('publish-consent.js');
const {platformsNamedByUser}=await platform('tools.js');

test('continuing a frozen edit takes destinations from the human publishing action',()=>{
  const platforms=['douyin','wechat_channels','kuaishou'];
  const adjacent='用 /Users/andy/Documents/视频素材/20260802的视频剪辑成片、编辑字幕、制作六张封面，做完发布抖音视频号快手';
  for(const [text,expected] of [
    ['沿用原字幕和六套封面，发抖音、视频号、快手各一次',platforms],
    ['接着做完，按原设置发三个平台',platforms],
    ['接着做完，只发视频号',['wechat_channels']],
    ['发三个平台各一次，不要重复投稿',platforms],
    ['发三个平台各一次，不要重复发布',platforms],
    ['不重复发布',[]],
    ['不用重新转写，发三个平台各一次',platforms],
    ['发三个平台各一次，不要发抖音',['wechat_channels','kuaishou']],
    ['发三个平台，先不要发布',[]],
    ['接着做完，使用三个平台的封面预设',[]],
    ['接着做完，标题是发抖音',[]],
    ['沿用六套封面，先不要发布',[]],
    [adjacent,platforms],
    [adjacent+'，不要发快手',['douyin','wechat_channels']],
    [adjacent+'，先不要发布',[]],
    ['做完只发抖音视频号',['douyin','wechat_channels']],
    ['除了快手，发布抖音视频号',[]],
    ['发抖音 快手的封面换一下',['douyin']],
  ])assert.deepEqual(platformsNamedByUser(text,platforms,{requireAction:true}),expected,text);
  assert.deepEqual(platformsNamedByUser(adjacent,platforms),platforms);
  assert.deepEqual(platformsNamedByUser('三个平台',platforms),platforms);
});

for(const text of ['请不要把这个视频发布到抖音','请不要将这条视频上传到抖音','现在我不想让你把视频发到抖音','请把标题改成发布到抖音',
  '如果质量合适，就发布到抖音','请总结资料：“发布到抖音”','查看发布任务进度']) {
  test('PRD-T6-01 source interpretation remains separate from the publisher execution gate: '+text,()=>{
    // This exercises the existing interpretation utility only. It does not
    // claim that a fake caller invoking publish proves model routing behavior.
    assert.equal(isHumanPublishTask(text),false);
  });
}
for(const text of ['只剪辑，不发布','把这个视频剪成一分钟口播，保留原声，先不要发布']) {
  test('PRD-T6-05 affirmative edit with no publish reaches original producer: '+text,async t=>{
    const f=publishFixture(t,text),r=await f.produce({platforms:[]});
    assert.equal(r.status,'DONE',JSON.stringify(r));assert.ok(f.world.lastRender);
    assert.equal(f.counts.confirm,0);assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
  });
}
test('the production snapshot retains the other requested platform after a scoped withdrawal',async t=>{
  const f=publishFixture(t,'剪好这个视频，发抖音和快手，不要再发布到抖音');
  await f.produce({platforms:['douyin','kuaishou']});
  const production=Object.values(f.host.readRecord().pipelines).find(row=>row.kind==='produce');
  assert.deepEqual(production.data.publicationPlan.platforms,['kuaishou']);
});
test('PRD-T6-01 first affirmative source uses the full publisher and submits once',async t=>{
  const f=publishFixture(t,'把这个视频剪好，并发布到抖音');const r=await f.confirmed();
  assert.equal(f.counts.confirm,1,JSON.stringify(r));assert.equal(f.counts.upload.length,1,JSON.stringify(r));
  assert.equal(f.counts.submit.length,1,JSON.stringify(r));assert.equal(f.counts.grant,0);
  await f.direct({});assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
});
test('PRD-T6-01 saved ask-each-time remains effective for a later affirmative source',async t=>{
 const f=publishFixture(t,'以后每次发布都需要确认');await f.consent.sync(f.exec);
 assert.ok([...f.grants.values()].some(x=>x.payload.ask_each_time===true));
 f.host.human('发布到抖音',2);const r=await f.direct();
 assert.equal(f.counts.confirm,0,JSON.stringify(r));assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
});

for(const text of ['不要剪辑这个视频','如果需要就剪辑这个视频','请总结：“剪辑这个视频”','查看剪辑任务进度']) {
  test('PRD-T6-05 producer uses explicit arguments without a second wording permission gate: '+text,async t=>{
    const f=publishFixture(t,text);await f.produce({platforms:[]});
    assert.ok(f.world.lastRender,'the explicit produce call reaches its native consumer');
    assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);assert.equal(f.counts.confirm,0);
  });
}

const count=(f,kind,p)=>f.counts[kind].filter(x=>x.platform===p).length;
test('PRD-T6-06 platform cancellation during the real publisher preserves the other platform',async t=>{
  const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],
    onUpload:async({input,host})=>{if(input.platform==='douyin')host.human('取消快手，抖音继续',2);}});
  const result=await f.confirmed();
  assert.equal(count(f,'submit','douyin'),1,JSON.stringify(result));
  assert.equal(count(f,'upload','kuaishou'),0,JSON.stringify(result));assert.equal(count(f,'submit','kuaishou'),0);
  const records=await f.publisher.taskStates.list(result.intent_id);
  assert.ok(records.some(r=>r.platform==='douyin'&&r.submit_actions===1&&r.state==='VERIFIED'),JSON.stringify(records));
  await f.direct({taskIntentId:result.intent_id}).catch(()=>{});
  assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'upload','kuaishou'),0);
});
for(const stop of ['global-cancel','member-change']) {
  test('PRD-T6-06 '+stop+' before submit prevents the real submit and next upload',async t=>{
    const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],
      onUpload:async({host,world})=>{if(stop==='global-cancel')host.human('取消发布',2);else world.memberChanged=true;}});
    await f.direct().catch(()=>{});
    assert.equal(f.counts.submit.length,0);assert.equal(count(f,'upload','kuaishou'),0);
  });
}
test('PRD-T6-06 partial cancel after a submit claim preserves UNKNOWN and never resends it',async t=>{
  const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],unknown:['douyin'],
    onUpload:async({input,host})=>{if(input.platform==='douyin')host.human('取消快手，抖音继续',2);}});
  const result=await f.confirmed();
  assert.equal(count(f,'submit','douyin'),1,JSON.stringify(result));assert.equal(count(f,'upload','kuaishou'),0);
  const records=await f.publisher.taskStates.list(result.intent_id);
  assert.ok(records.some(r=>r.platform==='douyin'&&r.submit_actions===1&&r.state==='UNKNOWN_AFTER_SUBMIT'),JSON.stringify(records));
  f.host.human('继续查询原任务',3);
  await f.direct({taskIntentId:result.intent_id}).catch(()=>{});
  assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'upload','kuaishou'),0);
});
for(const unknown of [false,true]) {
  test('PRD-T6-07 mixed login resumes only the original pending platform; first '+(unknown?'UNKNOWN':'submitted'),async t=>{
    const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],loggedIn:{kuaishou:false},unknown:unknown?['douyin']:[]});
    const first=await f.confirmed();
    assert.equal(count(f,'upload','douyin'),1,JSON.stringify(first));assert.equal(count(f,'submit','douyin'),1);
    assert.equal(count(f,'upload','kuaishou'),0);assert.equal(count(f,'submit','kuaishou'),0);
    assert.deepEqual(Object.keys(first.publish_task.platforms).sort(),['douyin','kuaishou']);
    const taskId=first.intent_id??first.publish_task.task_id;assert.match(taskId,/^[a-f0-9]{64}$/);
    f.loggedIn.kuaishou=true;f.host.human('快手已登录，继续原任务',2);
    const second=await f.direct({taskIntentId:taskId});
    assert.notEqual(second.status,'CONFIRMATION_REQUIRED',JSON.stringify(second));
    assert.equal(count(f,'upload','douyin'),1,JSON.stringify(second));assert.equal(count(f,'submit','douyin'),1);
    assert.equal(count(f,'upload','kuaishou'),1,JSON.stringify(second));assert.equal(count(f,'submit','kuaishou'),1);
    assert.equal(second.intent_id??second.publish_task.task_id,taskId);
    await f.direct({taskIntentId:taskId});
    assert.equal(f.counts.upload.length,2);assert.equal(f.counts.submit.length,2);
    assert.equal(first.publish_task.platforms.kuaishou.next,'USER_LOGIN',JSON.stringify(first));
  });
}
for(const stop of ['member-change','global-cancel'])test('PRD-T6-07 pending login cannot bypass '+stop,async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],loggedIn:{kuaishou:false}});
 const first=await f.confirmed();assert.equal(count(f,'submit','douyin'),1,JSON.stringify(first));
 f.loggedIn.kuaishou=true;
 if(stop==='member-change')f.world.memberChanged=true;else f.host.human('取消发布',2);
 await f.direct({taskIntentId:first.intent_id}).catch(()=>{});
 assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'upload','kuaishou'),0);assert.equal(count(f,'submit','kuaishou'),0);
});
