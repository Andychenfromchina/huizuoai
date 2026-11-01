import test from 'node:test';
import assert from 'node:assert/strict';
import {publishFixture,confirmDirect,platform} from './build90-handoff-r7-gaps-fixture.mjs';
const {isDirectHumanSource,publishEventText}=await platform('publish-task-dialogue-authority.js');
const count=(f,kind,p)=>f.counts[kind].filter(x=>x.platform===p).length;
const withdrawals=['请不要把这个视频发布到抖音','请不要将这条视频上传到抖音','现在我不想让你把视频发到抖音'];

for(const text of withdrawals)test('R7-GAPS R4-01 actual publisher stops unsubmitted Douyin only: '+text,async t=>{
 let event;
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],onUpload:async({input,host})=>{
  if(input.platform==='douyin'){host.human(text);event=host.ctx.sessions.get(f.exec.agent.id).snapshotEvents().at(-1);}
 }});
 const result=await confirmDirect(f);
 assert.equal(event.data.role,'user');assert.equal(isDirectHumanSource(event.data.source),true);assert.equal(publishEventText(event),text);
 assert.equal(count(f,'upload','douyin'),1);assert.equal(count(f,'submit','douyin'),0,JSON.stringify(result));
 assert.equal(count(f,'upload','kuaishou'),1,JSON.stringify(result));assert.equal(count(f,'submit','kuaishou'),1);
 const records=await f.publisher.taskStates.list(result.intent_id);
 assert.ok(!records.some(x=>x.platform==='douyin'&&x.submit_actions>0),JSON.stringify(records));
 await f.direct({taskIntentId:result.intent_id}).catch(()=>{});
 assert.equal(count(f,'submit','douyin'),0);assert.equal(count(f,'submit','kuaishou'),1);
});

for(const [name,text,dy,ks] of [
 ['only Kuaishou','取消快手，抖音继续',1,0],
 ['quoted','请把标题改成“不要发布到抖音”',1,1],['negated cancellation','不要取消发布',1,1],
 ['data','请不要把这个视频发布到抖音',1,1],
])test('R7-GAPS R4-01 preserves '+name+' boundary',async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],onUpload:async({input,host,world})=>{
  if(input.platform!=='douyin')return;
  if(name==='member changed')world.memberChanged=true;
  else {host.human(text);if(name==='data')f.exec.agent.session.snapshotEvents().at(-1).data.source={kind:'data'};}
 }});
 await confirmDirect(f);
 assert.equal(count(f,'submit','douyin'),dy);assert.equal(count(f,'submit','kuaishou'),ks);
});

test('R7-GAPS R4-01 withdrawal after possible submit preserves UNKNOWN and never resubmits it',async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],unknown:['douyin']});
 const first=await confirmDirect(f);assert.equal(count(f,'submit','douyin'),1);
 const before=await f.publisher.taskStates.list(first.intent_id);
 assert.ok(before.some(x=>x.platform==='douyin'&&x.state==='UNKNOWN_AFTER_SUBMIT'));
 f.host.human(withdrawals[0]);await f.direct({taskIntentId:first.intent_id}).catch(()=>{});
 const after=await f.publisher.taskStates.list(first.intent_id);
 assert.deepEqual(after,before);assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'submit','kuaishou'),1);
});

test('R7-GAPS PRD-T6-06 platform cancellation during the real publisher preserves the other platform',async t=>{
  const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],
    onUpload:async({input,host})=>{if(input.platform==='douyin')host.human('取消快手，抖音继续',2);}});
  const result=await confirmDirect(f);
  assert.equal(count(f,'submit','douyin'),1,JSON.stringify(result));
  assert.equal(count(f,'upload','kuaishou'),0,JSON.stringify(result));assert.equal(count(f,'submit','kuaishou'),0);
  const records=await f.publisher.taskStates.list(result.intent_id);
  assert.ok(records.some(r=>r.platform==='douyin'&&r.submit_actions===1&&r.state==='VERIFIED'),JSON.stringify(records));
  await f.direct({taskIntentId:result.intent_id}).catch(()=>{});
  assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'upload','kuaishou'),0);
});
test('R7-GAPS PRD-T6-06 partial cancel after a submit claim preserves UNKNOWN and never resends it',async t=>{
  const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],unknown:['douyin'],
    onUpload:async({input,host})=>{if(input.platform==='douyin')host.human('取消快手，抖音继续',2);}});
  const result=await confirmDirect(f);
  assert.equal(count(f,'submit','douyin'),1,JSON.stringify(result));assert.equal(count(f,'upload','kuaishou'),0);
  const records=await f.publisher.taskStates.list(result.intent_id);
  assert.ok(records.some(r=>r.platform==='douyin'&&r.submit_actions===1&&r.state==='UNKNOWN_AFTER_SUBMIT'),JSON.stringify(records));
  f.host.human('继续查询原任务',3);
  await f.direct({taskIntentId:result.intent_id}).catch(()=>{});
  assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'upload','kuaishou'),0);
});
for(const unknown of [false,true]) {
  test('R7-GAPS PRD-T6-07 mixed login resumes only the original pending platform; first '+(unknown?'UNKNOWN':'submitted'),async t=>{
    const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],loggedIn:{kuaishou:false},unknown:unknown?['douyin']:[]});
    const first=await confirmDirect(f);
    assert.equal(count(f,'upload','douyin'),1,JSON.stringify(first));assert.equal(count(f,'submit','douyin'),1);
    assert.equal(count(f,'upload','kuaishou'),0);assert.equal(count(f,'submit','kuaishou'),0);
    assert.deepEqual(Object.keys(first.publish_task.platforms).sort(),['douyin','kuaishou']);
    const taskId=first.intent_id??first.publish_task.task_id;assert.match(taskId,/^[a-f0-9]{64}$/);
    f.loggedIn.kuaishou=true;f.host.human('快手已登录，继续原任务',2);
    const pending=await f.direct({taskIntentId:taskId});
    assert.equal(pending.status,'CONFIRMATION_REQUIRED',JSON.stringify(pending));
    assert.deepEqual(pending.publish_task.card.platforms,['kuaishou']);
    assert.equal(pending.publish_task.task_id,taskId);
    assert.equal(count(f,'upload','douyin'),1);assert.equal(count(f,'submit','douyin'),1);
    assert.equal(count(f,'upload','kuaishou'),0);assert.equal(count(f,'submit','kuaishou'),0);
    f.host.human('确认发布');
    const second=await f.direct({taskIntentId:taskId,confirmationId:pending.confirmationId});
    assert.equal(count(f,'upload','douyin'),1,JSON.stringify(second));assert.equal(count(f,'submit','douyin'),1);
    assert.equal(count(f,'upload','kuaishou'),1,JSON.stringify(second));assert.equal(count(f,'submit','kuaishou'),1);
    assert.equal(second.intent_id??second.publish_task.task_id,taskId);
    await f.direct({taskIntentId:taskId});
    assert.equal(f.counts.upload.length,2);assert.equal(f.counts.submit.length,2);
    assert.equal(first.publish_task.platforms.kuaishou.next,'USER_LOGIN',JSON.stringify(first));
  });
}
for(const stop of ['member-change','global-cancel'])test('R7-GAPS PRD-T6-07 pending login cannot bypass '+stop,async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],loggedIn:{kuaishou:false}});
 const first=await confirmDirect(f);assert.equal(count(f,'submit','douyin'),1,JSON.stringify(first));
 f.loggedIn.kuaishou=true;
 if(stop==='member-change')f.world.memberChanged=true;else f.host.human('取消发布',2);
 await f.direct({taskIntentId:first.intent_id}).catch(()=>{});
 assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'upload','kuaishou'),0);assert.equal(count(f,'submit','kuaishou'),0);
});
