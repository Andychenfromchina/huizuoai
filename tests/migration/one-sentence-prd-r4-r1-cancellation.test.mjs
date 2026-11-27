import test from 'node:test';
import assert from 'node:assert/strict';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
const {isDirectHumanSource,publishEventText}=await platform('publish-task-dialogue-authority.js');
const count=(f,kind,p)=>f.counts[kind].filter(x=>x.platform===p).length;
const withdrawals=['请不要把这个视频发布到抖音','请不要将这条视频上传到抖音','现在我不想让你把视频发到抖音'];

for(const text of withdrawals)test('R4-01 actual publisher stops unsubmitted Douyin only: '+text,async t=>{
 let event;
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],onUpload:async({input,host})=>{
  if(input.platform==='douyin'){
   host.human(text);
   event=host.ctx.sessions.get(f.exec.agent.id).snapshotEvents().at(-1);
   // Place this withdrawal after approval on the publisher's wall clock, as in R5.
   event.time=Date.now()+1;
  }
 }});
 const result=await f.confirmed();
 assert.equal(event.data.role,'user');assert.equal(isDirectHumanSource(event.data.source),true);assert.equal(publishEventText(event),text);
 assert.equal(count(f,'upload','douyin'),1);assert.equal(count(f,'submit','douyin'),0,JSON.stringify(result));
 assert.equal(count(f,'upload','kuaishou'),1,JSON.stringify(result));assert.equal(count(f,'submit','kuaishou'),1);
 const records=await f.publisher.taskStates.list(result.intent_id);
 assert.ok(!records.some(x=>x.platform==='douyin'&&x.submit_actions>0),JSON.stringify(records));
 await f.direct({taskIntentId:result.intent_id}).catch(()=>{});
 assert.equal(count(f,'submit','douyin'),0);assert.equal(count(f,'submit','kuaishou'),1);
});

for(const [name,text,dy,ks] of [
 ['global','取消发布',0,0],['only Kuaishou','取消快手，抖音继续',1,0],
 ['quoted','请把标题改成“不要发布到抖音”',1,1],['negated cancellation','不要取消发布',1,1],
 ['data','请不要把这个视频发布到抖音',1,1],['member changed','',0,0],
])test('R4-01 preserves '+name+' boundary',async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],onUpload:async({input,host,world})=>{
  if(input.platform!=='douyin')return;
  if(name==='member changed')world.memberChanged=true;
  else {host.human(text);if(name==='data')f.exec.agent.session.snapshotEvents().at(-1).data.source={kind:'data'};}
 }});
 await f.confirmed().catch(()=>{});
 assert.equal(count(f,'submit','douyin'),dy);assert.equal(count(f,'submit','kuaishou'),ks);
});

test('R4-01 withdrawal after possible submit preserves UNKNOWN and never resubmits it',async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],unknown:['douyin']});
 const first=await f.confirmed();assert.equal(count(f,'submit','douyin'),1);
 const before=await f.publisher.taskStates.list(first.intent_id);
 assert.ok(before.some(x=>x.platform==='douyin'&&x.state==='UNKNOWN_AFTER_SUBMIT'));
 f.host.human(withdrawals[0]);await f.direct({taskIntentId:first.intent_id}).catch(()=>{});
 const after=await f.publisher.taskStates.list(first.intent_id);
 assert.deepEqual(after,before);assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'submit','kuaishou'),1);
});
