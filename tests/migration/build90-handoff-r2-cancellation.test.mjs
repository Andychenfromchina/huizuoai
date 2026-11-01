// r2 successor: all original R5 assertions retained; first enter the real B35
// confirmation card using the original fixture human event. Not producer proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
const {chatCancellationAfterClick}=await platform('chat-cancellation.js');
const {isDirectHumanSource,publishEventText}=await platform('publish-task-dialogue-authority.js');
const withdrawal='请不要把这个视频发布到抖音';
const cases=[
 ['backtick closed','```text\n'+withdrawal+'\n```',[]],
 ['tilde closed','~~~text\n'+withdrawal+'\n~~~',[]],
 ['backtick unclosed','```\n'+withdrawal,[]],
 ['tilde unclosed','~~~\n'+withdrawal,[]],
 ['real outside after','```\n不要发布到快手\n```\n'+withdrawal,['douyin']],
 ['real outside before',withdrawal+'\n~~~\n取消快手\n~~~',['douyin']],
 ['other platform outside','~~~\n'+withdrawal+'\n~~~\n取消快手，抖音继续',['kuaishou']],
 ['quoted lines','> '+withdrawal+'\n> 取消快手',[]],
 ['attachment','<attachment>\n'+withdrawal+'\n取消快手\n</attachment>',[]],
];
const count=(f,kind,p)=>f.counts[kind].filter(x=>x.platform===p).length;
for(const [name,text,cancelled] of cases)test('r2 B35/R5-01 native material and running publisher: '+name,async t=>{
 let event;
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],onUpload:async({input,host})=>{
  if(input.platform==='douyin'){host.human(text);event=f.exec.agent.session.snapshotEvents().at(-1);
   // The shared Host fixture uses a synthetic 1970 clock. This new native
   // message arrives after the real publisher's wall-clock approval.
   event.time=Date.now()+1;}
 }});
 const shown=await f.direct();assert.equal(shown.status,'CONFIRMATION_REQUIRED');assert.ok(shown.confirmationId);
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 f.host.human('确认发布',2);
 const result=await f.direct({confirmationId:shown.confirmationId});assert.equal(event.data.role,'user');assert.ok(isDirectHumanSource(event.data.source));assert.equal(publishEventText(event),text.normalize('NFKC'));
 const native={...event,seq:11,time:1001},marker={type:'user/message',seq:10,time:1000,data:{source:{kind:'publish-confirmation',cardId:'native-boundary',decision:'CONFIRMED'}}};
 const matched=['douyin','kuaishou'].filter(platform=>chatCancellationAfterClick([marker,native],{cardId:'native-boundary',clickedAtMs:1000,platform},
  e=>e.type==='user/message'&&e.data.role==='user'&&isDirectHumanSource(e.data.source),publishEventText));
 assert.equal(count(f,'upload','douyin'),1);
 assert.equal(count(f,'upload','kuaishou'),cancelled.includes('kuaishou')?0:1);
 for(const p of ['douyin','kuaishou'])assert.equal(count(f,'submit',p),cancelled.includes(p)?0:1,JSON.stringify({name,matched,submit:f.counts.submit,status:result.status}));
 assert.deepEqual(matched,cancelled);
 const before=structuredClone(f.counts.submit);await f.direct({taskIntentId:result.intent_id}).catch(()=>{});assert.deepEqual(f.counts.submit,before);
});

test('r2 B35/R5-01 material cannot erase or resubmit an original UNKNOWN',async t=>{
 const f=publishFixture(t,'发布到抖音和快手',{platforms:['douyin','kuaishou'],unknown:['douyin']});
 const shown=await f.direct();assert.equal(shown.status,'CONFIRMATION_REQUIRED');assert.ok(shown.confirmationId);
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 f.host.human('确认发布',2);
 const first=await f.direct({confirmationId:shown.confirmationId}),before=await f.publisher.taskStates.list(first.intent_id);
 assert.ok(before.some(x=>x.platform==='douyin'&&x.state==='UNKNOWN_AFTER_SUBMIT'));assert.equal(count(f,'submit','douyin'),1);
 f.host.human('```\n'+withdrawal+'\n```');f.exec.agent.session.snapshotEvents().at(-1).time=Date.now()+1;
 await f.direct({taskIntentId:first.intent_id}).catch(()=>{});
 assert.deepEqual(await f.publisher.taskStates.list(first.intent_id),before);assert.equal(count(f,'submit','douyin'),1);assert.equal(count(f,'submit','kuaishou'),1);
});
