import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import './one-sentence-prd-t6-r1-modules.mjs';
import {fixture,startScheduledPublish,original,sid,id,prompt,rrule} from './scheduled-edit-publish-fixture.mjs';
export {fixture};
const {ScheduleRuntime}=await import('../../packages/schedule/schedule/src/runtime.ts');
const {readArkTaskSource}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const {taskQuestionAnswers,taskQuestionText}=await import('../../app/input/packages/dsh-delivery-results/lib/task-question-source.js');
const {currentTurnDirectHumanPublishAuthorization}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
const displayContinuation=JSON.parse(readFileSync(new URL('./fixtures/scheduled-display-continuation-20261114.json',import.meta.url),'utf8'));

test('file guard reports a missing task path as ENOENT and retains real protected paths',async()=>{
 const {workspaceFilePolicy,workspaceFileGuardReason}=await import('../../app/input/guard/lib/policy.js');
 const {fileURLToPath}=await import('node:url');const {homedir}=await import('node:os');
 const workspace=fileURLToPath(new URL('../../',import.meta.url));
 const policy=workspaceFilePolicy({workspaceFilesOnly:true,workspaceRoot:workspace,businessTools:[]});
 const missing=workspaceFileGuardReason({name:'read',arguments:{file_path:workspace+'missing-original-job-for-guard-regression.json'}},policy);
 assert.match(missing,/^ENOENT:/);
 assert.doesNotMatch(missing,/权限|受保护|搬|复制|迁移/);
 assert.equal(workspaceFileGuardReason({name:'read',arguments:{file_path:workspace+'package.json'}},policy),undefined);
 assert.match(workspaceFileGuardReason({name:'read',arguments:{file_path:homedir()+'/.ssh/config'}},policy),/^EMPLOYEE_FILE_PROTECTED/);
 assert.match(workspaceFileGuardReason({name:'read',arguments:{file_path:'bad\npath'}},policy),/^EMPLOYEE_FILE_PATH_INVALID/);
});

// The native edit result is a full saved-task snapshot, just like create/view.
export function recordPromptEdit(f,actualHuman) {
 const turn=Math.max(...f.events.filter(e=>e.type==='turn/start').map(e=>e.data.turn))+1;
 const text=actualHuman??'请修改这个定时计划：从实际可用MP4中按文件名日期选择最新原片，兼容202608141；改为每天15:30，Asia/Shanghai，发布原三平台。';
 const nextPrompt=prompt.replace('20:00','15:30')+'；从实际可用MP4中按文件名日期选择最新原片，兼容202608141';
 const nextRule='DTSTART;TZID=Asia/Shanghai:20261114T153000\nRRULE:FREQ=DAILY';
 f.add('turn/start',{turn});
 f.add('user/message',{id:'human-schedule-edit',role:'user',source:{kind:'user',rpcId:'edit-rpc',clientTimeZone:'Asia/Shanghai'},content:[{type:'text',text}]});
 const human=f.events.at(-1),input={id,action:'update',prompt:nextPrompt,rrule:nextRule,expectedUpdatedAt:f.task.updatedAt};
 f.add('assistant/message',{turn,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name:'schedule_edit',id:'schedule-edit-call',arguments:JSON.stringify(input)}]}});
 const call=f.events.at(-1);
 f.task={...f.task,record:{...f.task.record,prompt:nextPrompt,rrule:nextRule,scheduledAt:'2026-11-14T07:30:00.000Z'},updatedAt:'2026-11-14T04:10:00.000Z'};
 f.add('tool/result',{turn,step:1,message:{role:'tool',isError:false,toolCallId:'schedule-edit-call',source:{kind:'tool',callId:'schedule-edit-call'},content:[{type:'text',text:JSON.stringify({...f.task.record,target:f.task.target,status:'active',updatedAt:f.task.updatedAt})}]}});
 const result=f.events.at(-1);f.add('turn/end',{turn});return {human,call,result};
}

// Same native wire shape as the installed UI change: enqueue next-step,
// consume it, open the step, then persist its identified user/message.
function recordScheduleNotice(f) {
 const turn=f.events.findLast(e=>e.type==='turn/start').data.turn;
 const message={id:'native-schedule-notice',role:'user',source:{kind:'schedule'},content:[{type:'text',text:'Display-only native schedule change; no delivery.'}]};
 f.add('agent/inbox/spliced',{target:'next-step',start:0,inserted:[structuredClone(message)]});const queued=f.events.at(-1);
 f.add('agent/inbox/spliced',{target:'next-step',start:0,removedCount:1,inserted:[]});
 f.add('step/start',{turn,step:5});f.add('user/message',message);return {queued,message};
}

test('native next-step schedule notice preserves the active human task and cannot authorize new work',async()=>{
 const f=fixture();f.add('turn/start',{turn:2});f.add('user/message',{id:'human-continue',role:'user',source:{kind:'user'},content:[{type:'text',text:'继续'}]});
 recordScheduleNotice(f);
 try {const source=readArkTaskSource(f.exec,f.authority);assert.equal(source.humanMessageId,original.user.id);assert.equal(source.planContext,undefined);
  assert.equal(currentTurnDirectHumanPublishAuthorization(f.exec,f.authority).planContext,undefined);
 } finally {await f.runtime.dispose();}
});

test('native notice cannot refresh a scheduled definition changed through management UI',async()=>{
 const f=fixture();await f.runtime.runNow(id);recordScheduleNotice(f);
 try {const source=readArkTaskSource(f.exec,f.authority);source.assertActivePlan();
  f.task={...f.task,record:{...f.task.record,rrule:rrule.replace('200000','153000')},updatedAt:'2026-11-14T13:00:00.000Z'};
  assert.throws(()=>source.assertActivePlan());assert.throws(()=>readArkTaskSource(f.exec,f.authority));
 } finally {await f.runtime.dispose();}
});

for(const [name,change] of [
 ['next-turn instead of injected context',n=>{n.queued.data.target='next-turn';}],
 ['mismatched saved payload',n=>{n.message.content[0].text='Forged replacement';}],
 ['foreign native queue event',(n,f)=>{const own=f.agent.session.isOwnSeq;f.agent.session.isOwnSeq=seq=>seq!==n.queued.seq&&own(seq);}],
])test(`schedule context rejects an invalid queue binding for ${name}`,async()=>{
 const f=fixture();f.add('turn/start',{turn:2});const notice=recordScheduleNotice(f);change(notice,f);
 try {assert.throws(()=>readArkTaskSource(f.exec,f.authority),{code:'SCHEDULE_TASK_SOURCE_UNBOUND'});}
 finally {await f.runtime.dispose();}
});

for(const mode of ['run-now','timed'])test(`authorized native prompt and clock edit keeps the original schedule executable: ${mode}`,async()=>{
 const savedNow=Date.now;Date.now=()=>Date.parse('2026-11-14T07:30:00.000Z');const f=fixture();recordPromptEdit(f);
 try {
  if(mode==='run-now')await f.runtime.runNow(id);else {f.runtime.requestDrive();await f.runtime.running;}
  const edit=readArkTaskSource(f.exec,f.authority),publish=currentTurnDirectHumanPublishAuthorization(f.exec,f.authority);
  assert.equal(edit.humanMessageId,original.user.id);assert.match(edit.requirements.text,/按文件名日期选择最新原片/);
  assert.match(edit.requirements.text,/20:00/);assert.match(edit.requirements.text,/15:30/);
  assert.equal(edit.planContext.scheduled_at,'2026-11-14T07:30:00.000Z');
  assert.equal(edit.planContext.id,'schedule:'+id);assert.equal(edit.planContext.revision,publish.planContext.revision);
  edit.assertActivePlan();
 } finally {await f.runtime.dispose();Date.now=savedNow;}
});

for(const [name,change] of [
 ['non-human edit request',e=>{e.human.data.source={kind:'schedule'};}],
 ['unrelated human request',e=>{e.human.data.content=[{type:'text',text:'解释这段代码'}];}],
 ['cross-session edit events',(e,f)=>{const own=f.agent.session.isOwnSeq;f.agent.session.isOwnSeq=seq=>seq!==e.call.seq&&own(seq);}],
 ['unpaired edit result',e=>{e.result.data.message.source.callId='other-call';}],
 ['different edit step',e=>{e.result.data.step=2;}],
 ['non-monotone edit timestamp',e=>{const v=JSON.parse(e.result.data.message.content[0].text);v.updatedAt='2026-11-14T03:00:00.000Z';e.result.data.message.content[0].text=JSON.stringify(v);}],
 ['unacknowledged UI clock change',e=>{const input=JSON.parse(e.call.data.message.content[0].arguments);delete input.rrule;e.call.data.message.content[0].arguments=JSON.stringify(input);e.human.data.content[0].text='请修改这个定时计划，只更新素材规则，选最新可用MP4。';}],
])test(`edited schedule still rejects ${name}`,async()=>{
 const f=fixture(),edit=recordPromptEdit(f);change(edit,f);await f.runtime.runNow(id);
 try {assert.throws(()=>readArkTaskSource(f.exec,f.authority),{code:'SCHEDULE_TASK_SOURCE_UNBOUND'});assert.throws(()=>currentTurnDirectHumanPublishAuthorization(f.exec,f.authority));}
 finally {await f.runtime.dispose();}
});

test('human explicitly acknowledges the UI-saved 15:30 clock while native edit changes only the prompt',async()=>{
 const savedNow=Date.now;Date.now=()=>Date.parse('2026-11-14T07:30:00.000Z');
 const f=fixture(),edit=recordPromptEdit(f),input=JSON.parse(edit.call.data.message.content[0].arguments);
 delete input.rrule;edit.call.data.message.content[0].arguments=JSON.stringify(input);
 edit.human.data.content[0].text='修改同一个自动计划 schedule-original：每天北京时间15:30，时区 Asia/Shanghai；管理页时间已保存，请同步核验。选材规则改为按文件名日期选最新可用MP4，兼容202608141。';
 await f.runtime.runNow(id);
 try {const source=readArkTaskSource(f.exec,f.authority);assert.equal(source.planContext.scheduled_at,'2026-11-14T07:30:00.000Z');assert.match(source.requirements.text,/每天北京时间15:30/);}
 finally {await f.runtime.dispose();Date.now=savedNow;}
});

test('native run-now uses the saved daily task and original submitted requirements for editing and publishing',async()=>{
 const f=fixture();assert.equal((await f.runtime.runNow(id)).admitted,true);
 assert.equal(f.events.at(-1).data.source.kind,'schedule');
 const edit=readArkTaskSource(f.exec,f.authority);
 assert.equal(edit.planContext.kind,'schedule');assert.equal(edit.humanMessageId,original.user.id);
 assert.match(edit.requirements.text,/最新日期|最新/);assert.match(edit.requirements.text,/快手/);
 const publish=currentTurnDirectHumanPublishAuthorization(f.exec,f.authority);
 assert.equal(publish.planContext.kind,'schedule');assert.match(publish.authorizationText,/快手/);
 assert.equal(edit.planContext.execution_id,publish.planContext.execution_id);
 assert.equal(f.task.deliveryHistory.records[0].messageId,f.events.at(-1).data.id);
 await f.runtime.dispose();
});

for (const [name,change] of [
 ['paused task',f=>{f.task={...f.task,status:'paused'};}],
 ['changed definition',f=>{f.task={...f.task,record:{...f.task.record,prompt:'发布到其他平台'}};}],
 ['changed clock',f=>{f.task={...f.task,record:{...f.task.record,rrule:f.task.record.rrule.replace('T200000','T190000')}};}],
 ['foreign native delivery',f=>{f.add('user/message',{id:'invented',role:'user',source:{kind:'schedule'},content:[{type:'text',text:prompt}]});}],
 ['unpaired create result',f=>{f.events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId==='schedule-call').data.message.source.callId='wrong';}],
 ['inherited creation',f=>{f.agent.session.isOwnSeq=seq=>seq>=f.events.find(e=>e.type==='turn/start'&&e.data.turn===2).seq;}],
 ['duplicate native create result',f=>{const e=structuredClone(f.events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId==='schedule-call'));e.seq+=0.5;f.events.splice(f.events.indexOf(f.events.find(x=>x.seq>e.seq)),0,e);}],
 ['closed execution turn',f=>{f.add('turn/end',{turn:2});}],
]) test(`scheduled execution rejects ${name}`,async()=>{
 const f=fixture();await f.runtime.runNow(id);change(f);
 assert.throws(()=>readArkTaskSource(f.exec,f.authority),{code:'SCHEDULE_TASK_SOURCE_UNBOUND'});
 assert.throws(()=>currentTurnDirectHumanPublishAuthorization(f.exec,f.authority));
 await f.runtime.dispose();
});

test('captured schedule authority is revoked before later work after edit or pause',async()=>{
 const f=fixture();await f.runtime.runNow(id);const captured=readArkTaskSource(f.exec,f.authority);
 captured.assertActivePlan();f.task={...f.task,status:'paused'};assert.throws(()=>captured.assertActivePlan());await f.runtime.dispose();
});

test('a claimed next occurrence cannot reuse the previous occurrence before its own user/message commits',async()=>{
 const f=fixture();
 try {
  await f.runtime.runNow(id);
  const first=readArkTaskSource(f.exec,f.authority);
  f.add('turn/end',{turn:2});
  f.idle.resolve();await new Promise(setImmediate);
  let nextMessage;
  f.agent.followup=message=>{
   nextMessage=message;
   f.add('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[message]});
   f.add('turn/start',{turn:3});
   f.add('agent/inbox/spliced',{target:'next-turn',start:0,removedCount:1,inserted:[]});
  };
  assert.equal((await f.runtime.runNow(id,undefined,'second-action')).admitted,true);
  assert.ok(nextMessage);
  assert.throws(()=>readArkTaskSource(f.exec,f.authority),{code:'SCHEDULE_CLAIM_MISMATCH'});
  assert.throws(()=>currentTurnDirectHumanPublishAuthorization(f.exec,f.authority),{code:'SCHEDULE_CLAIM_MISMATCH'});
  f.add('user/message',nextMessage);
  const next=readArkTaskSource(f.exec,f.authority);
  assert.equal(next.scheduleMessageId,nextMessage.id);
  assert.equal(currentTurnDirectHumanPublishAuthorization(f.exec,f.authority).planContext.execution_id,next.planContext.execution_id);
  assert.notEqual(first.scheduleMessageId,next.scheduleMessageId);
 } finally {await f.runtime.dispose();}
});

test('confirmation resumes the same occurrence and an unrelated human request does not inherit it',async()=>{
 const f=fixture();await f.runtime.runNow(id);const originalRun=currentTurnDirectHumanPublishAuthorization(f.exec,f.authority);
 f.add('turn/end',{turn:2});f.add('turn/start',{turn:3});
 f.add('user/message',{id:'human-confirm',role:'user',source:{kind:'user'},content:[{type:'text',text:'确认发布'}]});
 const resumed=currentTurnDirectHumanPublishAuthorization(f.exec,f.authority);
 assert.equal(resumed.planContext.execution_id,originalRun.planContext.execution_id);
 assert.equal(readArkTaskSource(f.exec,f.authority).planContext.execution_id,originalRun.planContext.execution_id);
 f.add('user/message',{id:'neutral-resume',role:'user',source:{kind:'user'},content:[{type:'text',text:'请继续原任务'}]});
 assert.equal(readArkTaskSource(f.exec,f.authority).planContext?.execution_id,originalRun.planContext.execution_id);
 f.add('user/message',{id:'human-other',role:'user',source:{kind:'user'},content:[{type:'text',text:'解释这段代码'}]});
 assert.equal(readArkTaskSource(f.exec,f.authority).planContext,undefined);
 assert.equal(currentTurnDirectHumanPublishAuthorization(f.exec,f.authority).planContext,undefined);
 f.add('user/message',{id:'human-continue-unrelated',role:'user',source:{kind:'user'},content:[{type:'text',text:'继续'}]});
 assert.equal(readArkTaskSource(f.exec,f.authority).planContext,undefined);
 assert.equal(currentTurnDirectHumanPublishAuthorization(f.exec,f.authority).planContext,undefined);
 await f.runtime.dispose();
});

test('persisted delivery survives runtime reconstruction and a merged delivery has no single-task authority',async()=>{
 const f=fixture();await f.runtime.runNow(id);const message=f.events.at(-1).data.id;
 const stored=structuredClone(f.task),ctx={get:()=>undefined};
 const reconstructed=new ScheduleRuntime(ctx,()=>[stored],async fn=>fn(),async()=>{},()=>{},
   {retention:{days:30,records:100},newSessionIntervalMs:60000},async()=>f.agent);
 assert.equal(reconstructed.captureDelivery(sid,message).record.id,id);
 const another={...structuredClone(stored),record:{...stored.record,id:'another'}};
 const merged=new ScheduleRuntime(ctx,()=>[stored,another],async fn=>fn(),async()=>{},()=>{},
   {retention:{days:30,records:100},newSessionIntervalMs:60000},async()=>f.agent);
 assert.equal(merged.captureDelivery(sid,message),undefined);
 await f.runtime.dispose();await reconstructed.dispose();await merged.dispose();
});

test('actual timed drive and run-now use the same authority shape',async()=>{
 const savedNow=Date.now;Date.now=()=>Date.parse('2026-11-14T12:00:00.000Z');const f=fixture();
 try {f.runtime.requestDrive();await f.runtime.running;
   assert.equal(f.events.at(-1).data.source.kind,'schedule');
   const read=readArkTaskSource(f.exec,f.authority);assert.equal(read.planContext.scheduled_at,'2026-11-14T12:00:00.000Z');
   assert.equal(f.task.record.scheduledAt,'2026-11-15T12:00:00.000Z');
 } finally {await f.runtime.dispose();Date.now=savedNow;}
});

test('redelivery of one occurrence shares a publication root, the next occurrence does not',async()=>{
 const {publishTaskRootId}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-task-dialogue-authority.js');
 const f=fixture();await f.runtime.runNow(id);const first=currentTurnDirectHumanPublishAuthorization(f.exec,f.authority),root=publishTaskRootId(first);
 const receipt=f.task.deliveryHistory.records[0];
 f.task.deliveryHistory.records.push({...receipt,messageId:'native-redelivery'});
 f.add('user/message',{id:'native-redelivery',role:'user',source:{kind:'schedule'},content:[{type:'text',text:prompt}]});
 assert.equal(publishTaskRootId(currentTurnDirectHumanPublishAuthorization(f.exec,f.authority)),root);
 f.task.deliveryHistory.records.push({...receipt,messageId:'native-next-day',scheduledAt:'2026-11-15T12:00:00.000Z'});
 f.add('user/message',{id:'native-next-day',role:'user',source:{kind:'schedule'},content:[{type:'text',text:prompt}]});
 assert.notEqual(publishTaskRootId(currentTurnDirectHumanPublishAuthorization(f.exec,f.authority)),root);
 await f.runtime.dispose();
});

test('authorized scheduled publication continues its native task without a new confirmation and preserves submit-once',async t=>{
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const p=publishFixture(t,original.user.content[0].text,{platforms:['douyin','kuaishou']});
 const f=fixture(p.exec.agent);t.after(()=>f.runtime.dispose());
 p.host.ctx.agents.currentInitiator=()=>p.exec.agent;
 p.host.services.set('schedule',{captureDelivery:(sessionId,messageId)=>f.runtime.captureDelivery(sessionId,messageId)});
 await f.runtime.runNow(id);
 const completed=await p.direct();
 assert.notEqual(completed.status,'CONFIRMATION_REQUIRED',JSON.stringify(completed));
 const originalCard=p.consent.pendingCard(p.exec,p.consent.capture(p.exec),{}).card;
 assert.equal(originalCard.scope.kind,'PLAN');assert.match(originalCard.plan_objective,/20:00/);
 assert.equal(p.counts.upload.length,2,JSON.stringify(completed));assert.equal(p.counts.submit.length,2,JSON.stringify(completed));
 await p.direct({taskIntentId:completed.intent_id});assert.equal(p.counts.submit.length,2);
 assert.equal(p.grants.size,0,'native scheduled delivery does not invent a new remembered preference');
 const {writeFileSync}=await import('node:fs'),{join}=await import('node:path'),{createHash}=await import('node:crypto');
 const manifestPath=join(p.exec.agent.session.header.cwd,p.manifestPath),manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
 const bytes=Buffer.from('distinct content selected for the next scheduled occurrence');
 writeFileSync(join(p.exec.agent.session.header.cwd,'work',manifest.video.path),bytes);
 manifest.video.sha256=createHash('sha256').update(bytes).digest('hex');manifest.package_id='next-scheduled-work';writeFileSync(manifestPath,JSON.stringify(manifest));
 await p.direct();assert.equal(p.counts.submit.length,2,'already submitted occurrence cannot write changed content again');
 const clock=Date.now,now=clock();f.idle.resolve();await new Promise(setImmediate);Date.now=()=>now+61_000;
 try {
  assert.equal((await f.runtime.runNow(id)).admitted,true);
  await assert.rejects(p.direct({confirmationId:originalCard.card_id}),{code:'PUBLISH_INTENT_CONTENT_CHANGED'});assert.equal(p.counts.submit.length,2);
  const second=await p.direct();
  assert.notEqual(second.status,'CONFIRMATION_REQUIRED',JSON.stringify(second));
  assert.notEqual(second.intent_id,completed.intent_id);
  assert.equal(p.counts.confirm,2,'each native occurrence binds its own content without a second user reply');
  assert.equal(p.counts.upload.length,4,JSON.stringify(second));assert.equal(p.counts.submit.length,4,JSON.stringify(second));
  await p.direct({taskIntentId:second.intent_id});assert.equal(p.counts.submit.length,4);
  t.diagnostic(JSON.stringify({nativeOccurrences:2,planConfirmations:p.counts.confirm,fixturePlatforms:['douyin','kuaishou'],uploads:p.counts.upload.length,submits:p.counts.submit.length,distinctOccurrenceRoots:second.intent_id!==completed.intent_id,sameOccurrenceChangedContentCausedNoNewWrites:true,explicitOldCardOnNewOccurrenceRejected:true}));
  f.add('turn/end',{turn:4});f.add('turn/start',{turn:5});
  f.add('user/message',{id:'revoke-plan',role:'user',source:{kind:'user'},content:[{type:'text',text:'撤销发布授权'}]});
  await assert.rejects(p.direct());assert.equal(p.counts.submit.length,4);
 } finally {await f.runtime.dispose();Date.now=clock;}

});

test('native scheduled tools remain available to main and delegated models',async t=>{
 const {mod,createWorld,createHost,SESSION}=await import('./one-sentence-prd-t6-r1-modules.mjs');
 const {rmSync}=await import('node:fs');const world=createWorld(),host=createHost(mod,world);t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 mod.index.apply(host.ctx,{userData:host.userData,workspace:'/ws',telemetry:{enabled:false},diagnostics:'off'});
 const names=['schedule_create','schedule_list','schedule_view','schedule_edit'];
 const tools=names.map(name=>({name,description:'native schedule tool',parameters:{type:'object',properties:{}}}));
 const main={id:SESSION,session:host.ctx.sessions.get(SESSION)};
 async function assemble(agent){let next=async()=>({tools});for(const handler of [...world.handlers['system-prompt/assemble']].reverse()){const prior=next;next=()=>handler({}, {agent},prior);}return next();}
 assert.deepEqual((await assemble(main)).tools.map(tool=>tool.name),names);
 const child={id:'child',session:{header:{id:'child',origin:'subagent',delegationDepth:1,parentSession:SESSION}}};
 assert.deepEqual((await assemble(child)).tools.map(tool=>tool.name),names);
});

// A Run now action is recorded with its message identity before the enqueue. 'commit-throw' fails the acknowledgment
// write, which was the delivery's only write when this case was written; 'record-throw' fails the earlier write, after
// which nothing may be sent at all.
for(const failure of ['flush-false','flush-throw','commit-throw','record-throw'])test('no scheduled authority before durable delivery: '+failure,async()=>{
 const f=fixture();let beforeAcknowledgment,flushes=0;
 f.ctx.sessions.flush=async()=>{
  flushes++;
  const message=f.events.at(-1).data.id;
  beforeAcknowledgment=f.runtime.captureDelivery(sid,message);
  if(failure==='flush-throw')throw Error('flush failed');
  return failure!=='flush-false';
 };
 const commit=f.runtime.commit;
 if(failure==='commit-throw')f.runtime.commit=async task=>{if(task.lastDelivery)throw Error('commit failed');return commit(task);};
 if(failure==='record-throw')f.runtime.commit=async()=>{throw Error('commit failed');};
 await assert.rejects(f.runtime.runNow(id));
 assert.equal(beforeAcknowledgment,undefined);assert.equal(f.task.deliveryHistory.records.length,0);
 if(failure==='record-throw') {
  assert.equal(flushes,0);assert.equal(f.task.manualRuns,undefined);
  assert.equal(f.events.some(event=>event.type==='user/message'&&event.data.source?.kind==='schedule'),false);
  await f.runtime.dispose();return;
 }
 // The message is in the Session and the action is recorded with it, yet unacknowledged: it binds nothing.
 const run=f.task.manualRuns.at(-1);
 assert.equal(flushes,1);assert.equal(f.events.at(-1).data.source.kind,'schedule');
 assert.equal(run.messageId,f.events.at(-1).data.id);assert.equal(run.deliveredAt,undefined);
 assert.equal(f.runtime.captureDelivery(sid,run.messageId),undefined);
 assert.throws(()=>readArkTaskSource(f.exec,f.authority),{code:'SCHEDULE_TASK_SOURCE_UNBOUND'});
 assert.throws(()=>currentTurnDirectHumanPublishAuthorization(f.exec,f.authority),{code:'SCHEDULE_TASK_SOURCE_UNBOUND'});
 await f.runtime.dispose();
});

test('product preset mounts native scheduling and grants only the main preset its four management tools',async()=>{
 const {load}=await import('js-yaml');const doc=load(readFileSync(new URL('../../apps/desktop/resources/profile-templates/profile-cordis.patch.yml',import.meta.url),'utf8'));
 const presets=[];const visit=value=>{if(!value||typeof value!=='object')return;if(value.name==='@deepseek-ai/dsh-agent-preset')presets.push(value);for(const child of Object.values(value))visit(child);};visit(doc);
 const main=presets.find(value=>value.config.id==='new-media');assert.ok(main);
 assert.equal(main.config.plugins.filter(plugin=>plugin.name==='@deepseek-ai/dsh-tool-schedule').length,1);
 const guard=main.config.plugins.find(plugin=>Array.isArray(plugin.config?.businessTools));
 const {workspaceFilePolicy,workspaceFileGuardReason,guardReason}=await import('../../app/input/guard/lib/policy.js');
 const {fillProfilePlaceholders}=await import('../../app/agent-host/lib/profile-paths.mjs');
 const {realpathSync}=await import('node:fs');const {tmpdir}=await import('node:os');
 const root=realpathSync(tmpdir());
 const config=fillProfilePlaceholders(guard.config,{appResources:root,userData:root,workspace:root,skillsRoot:root},{homeDir:root});
 const policy=workspaceFilePolicy(config);
 for(const name of ['seedance_generate','task_status','schedule_create','schedule_list','schedule_view','schedule_edit']){
  assert.ok(guard.config.businessTools.includes(name));
  assert.equal(workspaceFileGuardReason({name},policy),undefined);
  assert.equal(guardReason({name}),undefined);
 }
 for(const name of ['unknown_tool','exec_command','bash','install_plugin']){
  assert.match(workspaceFileGuardReason({name},policy),/EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED/);
  assert.match(guardReason({name}),/EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED/);
 }
 assert.throws(()=>workspaceFilePolicy({...config,businessTools:[...config.businessTools,'unknown_tool']}),/EMPLOYEE_BUSINESS_TOOLS_REQUIRED/);
 const limited=workspaceFilePolicy({...config,businessTools:['task_status']});
 for(const name of ['seedance_generate','schedule_create','schedule_list','schedule_view','schedule_edit'])assert.match(workspaceFileGuardReason({name},limited),/EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED/);
 for(const preset of presets.filter(value=>value!==main))assert.equal(preset.config.plugins.some(plugin=>plugin.name==='@deepseek-ai/dsh-tool-schedule'),false);
});

test('native Asia/Shanghai RRULE keeps daily 20:00 at UTC 12:00',async()=>{
 const {createRRuleScheduleRecord,formatScheduleLocalTime}=await import('../../packages/schedule/schedule/src/domain.ts');
 const record=createRRuleScheduleRecord(id,'视频剪辑发布计划',prompt,rrule,Date.parse('2026-11-14T05:00:00.000Z'));
 assert.equal(record.scheduledAt,'2026-11-14T12:00:00.000Z');assert.match(formatScheduleLocalTime(record,record.scheduledAt),/20:00/);
 assert.match(formatScheduleLocalTime(record,record.scheduledAt),/\+08:00/);
});

test('captured execution stays revoked after pause/resume or definition edit/restore',async()=>{
 for(const change of ['pause','definition']){
  const f=fixture();await f.runtime.runNow(id);const captured=readArkTaskSource(f.exec,f.authority),before=structuredClone(f.task);
  const stamp=Date.parse(before.updatedAt);
  f.task={...f.task,updatedAt:new Date(stamp+1).toISOString(),...(change==='pause'?{status:'paused'}:{record:{...f.task.record,prompt:'changed'}})};
  assert.throws(()=>captured.assertActivePlan());
  f.task={...before,updatedAt:new Date(stamp+2).toISOString()};
  assert.throws(()=>captured.assertActivePlan());
  assert.equal(readArkTaskSource(f.exec,f.authority).planContext.revision,captured.planContext.revision,'stable definition scope is unchanged for a fresh checked capture');
  await f.runtime.dispose();
 }
});

test('native scheduled original request enters the registered produce pipeline and retains its task',async t=>{
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const p=publishFixture(t,original.user.content[0].text);const f=fixture(p.exec.agent);t.after(()=>f.runtime.dispose());
 p.host.ctx.agents.currentInitiator=()=>p.exec.agent;
 p.host.services.set('schedule',{captureDelivery:(sessionId,messageId)=>f.runtime.captureDelivery(sessionId,messageId)});
 p.world.materialsRoot='/Users/andy/Documents/视频素材';
 p.world.task={sessionId:p.exec.agent.id,taskId:original.originalTaskId};
 p.world.folders['/Users/andy/Documents/视频素材/202608141']=['DJI_20260814224136_0001_D.MP4'];
 await f.runtime.runNow(id);
 const result=await p.host.ctx.tools.get('produce_video').execute(original.requests[0],p.exec);
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(p.world.task.taskId,original.originalTaskId);assert.equal(p.counts.upload.length,0);assert.equal(p.counts.submit.length,0);
});

for (const mode of ['valid','changed-plan','wrong-hash','detached-agent','replaced-agent','qualified','qualified-foreign-operation','qualified-foreign-attempt','qualified-new-task','qualified-changed-plan','qualified-unpaired-result','qualified-foreign-pipeline','qualified-forged-source','qualified-inherited-result','historical','historical-original-changed','historical-answer-changed','historical-receipt-changed','historical-cross-task','historical-new-content','historical-cancelled','historical-read-change','historical-missing-capture']) test(`frozen display preserves native scheduled human authority: ${mode}`, async()=>{
 const historical=mode.startsWith('historical'),qualified=mode.startsWith('qualified')||historical;
 const f=fixture();recordPromptEdit(f,qualified?displayContinuation.editHuman.content[0].text.replaceAll(displayContinuation.scheduleId,id):undefined);await f.runtime.runNow(id);
 const human=readArkTaskSource(f.exec,f.authority),header=f.agent.session.header;
 Object.assign(header,{cwd:'/workspace',accountOwner:{memberId:'member',platformOrigin:'https://fixture.invalid'}});
 const expected={sessionId:header.id,cwd:header.cwd,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256};
 if(mode==='wrong-hash')expected.contentSha256='b'.repeat(64);
 const snapshot={sha256:'a'.repeat(64),execution:{humanSource:{...expected}}};
 if(qualified){
  const prepared=structuredClone(displayContinuation.prepared);prepared.selection.task.sessionId=header.id;
  snapshot.capturedBy='produce_video';snapshot.task={...prepared.selection.task,pipelineId:prepared.pipeline};
  const turn=f.events.findLast(e=>e.type==='turn/start').data.turn;
  f.add('tool/call',{turn,step:1,callId:'original-preparation',name:'produce_video',arguments:JSON.stringify(original.requests[0])});
  if(mode==='qualified-foreign-pipeline')prepared.pipeline='produce:foreign';
  f.add('tool/result',{turn,step:1,message:{role:'tool',isError:false,toolCallId:'original-preparation',source:{kind:'tool',callId:'original-preparation'},content:[{type:'text',text:JSON.stringify(prepared)}]}});
  if(mode==='qualified-forged-source')f.events.at(-1).data.message.source.kind='model';
  if(mode==='qualified-inherited-result'){const seq=f.events.at(-1).seq,own=f.agent.session.isOwnSeq;f.agent.session.isOwnSeq=n=>n!==seq&&own(n);}
  if(mode==='qualified-unpaired-result')f.events.splice(f.events.findIndex(e=>e.type==='tool/call'&&e.data.callId==='original-preparation'),1);
  const cutoff=Math.max(...f.events.map(e=>e.time));
  if(historical&&mode!=='historical-missing-capture')snapshot.capturedAt=new Date(cutoff).toISOString();
  f.add('turn/end',{turn});f.add('turn/start',{turn:turn+1});
  if(historical){
   f.add('user/message',{id:'future-admin',role:'user',source:{kind:'user'},content:[{type:'text',text:'授权自由安排未来计划时间和投递目标，可以每次新会话；不改变原制作要求。'}]});
   const input={id,action:'update',target:'new_once',prompt:'Future plan in a new session'};
   f.add('assistant/message',{turn:turn+1,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',id:'future-edit',name:'schedule_edit',arguments:JSON.stringify(input)}]}});
   f.task={...f.task,target:{kind:'new_once'},record:{...f.task.record,prompt:input.prompt},updatedAt:'2026-11-14T09:49:43.936Z'};
   f.add('tool/result',{turn:turn+1,step:1,message:{role:'tool',isError:false,toolCallId:'future-edit',source:{kind:'tool',callId:'future-edit'},content:[{type:'text',text:JSON.stringify({...f.task.record,target:f.task.target,status:'active',updatedAt:f.task.updatedAt})}]}});
   f.add('turn/end',{turn:turn+1});f.add('turn/start',{turn:turn+2});
  }
  const message=structuredClone(displayContinuation.continuationHuman);
  if(mode==='qualified-foreign-operation')message.content[0].text=message.content[0].text.replace(prepared.selection.operationId,'produce-foreign');
  if(mode==='qualified-foreign-attempt')message.content[0].text=message.content[0].text.replace(prepared.selection.attemptId,'foreign-attempt');
  if(mode==='qualified-new-task')message.content[0].text='请制作一个新视频并发布';
  if(mode==='historical-new-content')message.content[0].text+='另外制作一个新视频';
  f.add('user/message',message);
  if(historical){
   const capturedSeq=f.events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId==='original-preparation').seq;
   for(const e of f.events)if(e.seq>capturedSeq)e.time=cutoff+100+e.seq;
   if(mode==='historical-cross-task')snapshot.task.pipelineId='produce:foreign';
   if(mode==='historical-original-changed')f.events.find(e=>e.type==='user/message'&&e.data.id===human.humanMessageId).data.content[0].text+=' changed';
   if(mode==='historical-answer-changed'){
    const e=f.events.find(e=>e.type==='tool/result'&&e.data.message.content?.some(b=>b.type==='text'&&b.text.includes('"answers"')));
    const value=JSON.parse(e.data.message.content[0].text);value.answers[0].text='changed original answer';e.data.message.content[0].text=JSON.stringify(value);
   }
   if(mode==='historical-receipt-changed'){
    const e=f.events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId==='schedule-edit-call');
    const value=JSON.parse(e.data.message.content[0].text);value.prompt+=' changed';e.data.message.content[0].text=JSON.stringify(value);
   }
  }
 }
 const captured={accountOwner:header.accountOwner,assertCurrent(){}}, bindings={captureOwner:()=>captured};
 const observation={header,events:f.events,inheritedEventCount:0,[Symbol.dispose](){}};
 const services={schedule:f.runtime,sessionQuery:{observeSession:async()=>observation},
  workspaceRegistry:{archivedSessionIds:[],list:()=>[{id:'workspace',path:'/workspace',sessionIds:[header.id]}]},
  goals:{get:()=>null},videoSettingsBindings:bindings};
 let live=mode==='detached-agent'?undefined:f.agent;
 f.ctx.get=name=>services[name];f.ctx.agents.get=()=>live;f.ctx.sessions.get=()=>live?.session;
 const {createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {sameIdentity}=await import('../../app/input/packages/dsh-delivery-results/lib/same-identity.js');
 const {default:vm}=await import('node:vm');
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    async readDisplayHumanSource('),end=code.indexOf('\n    async readSourceConversation(',start);
 const {taskSettingsAccessor}=await import('../../app/agent-host/lib/task-settings.mjs');const taskScope=taskSettingsAccessor();
 const scope={ctx:f.ctx,closed:false,sourceRegistration:0,controller:new AbortController(),structuredClone,Symbol,
  absolute:p=>p.startsWith('/'),hash:v=>/^[a-f0-9]{64}$/u.test(v??''),serviceIdentity:v=>v,sameIdentity,
  ownerMatches:sameIdentity,digest:(await import('../../app/input/packages/dsh-ark-generation/lib/executor.js')).canonicalDigest,readArkTaskSource,createArkSessionAuthority,taskQuestionAnswers,taskQuestionText,
  continuationIntent:(await import('../../app/agent-host/lib/same-task.mjs')).continuationIntent,taskExecutionFor:()=>true,
  fail:code=>{throw Object.assign(Error(code),{code});},
  globalThis:{[Symbol.for('huizuo.task-settings.scope.v1')]:taskScope}};
 const binding=vm.runInNewContext('({'+code.slice(start,end)+'})',scope);
 if(mode==='changed-plan'||mode==='qualified-changed-plan')f.task={...f.task,record:{...f.task.record,prompt:'changed after capture'}};
 const run=()=>taskScope.run(snapshot,()=>binding.readDisplayHumanSource(expected,captured,{signal:f.exec.signal,frozenTaskSnapshot:snapshot,
  async assertCurrent(){if(mode==='replaced-agent')live=undefined;if(mode==='historical-read-change')f.events.find(e=>e.type==='user/message'&&e.data.id===human.humanMessageId).data.content[0].text+=' changed during read';}}),
  {check(){if(mode==='historical-cancelled')throw Object.assign(Error('stopped'),{code:'TASK_STOPPED'});}});
 try {
  if(mode==='valid'||mode==='qualified'||mode==='historical') {const value=await run();assert.equal(value.contentSha256,human.contentSha256);if(historical)assert.equal(value.planContext,undefined);else assert.deepEqual(value.planContext,human.planContext);assert.match(value.requirements.text,/15:30/);}
  else await assert.rejects(run());
 } finally {await f.runtime.dispose();}
});

// 107 field failure at ark_generation_prepare: the verified scheduled record carries its plan check as a
// non-enumerable callable, which the Host engine's strict JSON codec refuses when it hashes each reread.
test('a verified scheduled task reaches the Host engine as strict JSON while every reread still runs its plan check',async()=>{
 const {canonicalJson}=await import('../../packages/settings/video-settings/src/style.ts');
 const {createPrepareTool}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const f=fixture();await f.runtime.runNow(id);
 try {
  const verified=readArkTaskSource(f.exec,f.authority);
  assert.equal(typeof verified.assertActivePlan,'function');
  assert.throws(()=>canonicalJson(verified),'the strict codec itself stays strict');
  const hashes=[];let changeDefinition=false;
  // The engine's own sequence: hash the human source, do work, hash it again.
  const service={async prepareGeneration(_args,_exec,control){
   hashes.push(canonicalJson(control.readHuman()));
   if(changeDefinition){
    f.task={...f.task,record:{...f.task.record,rrule:rrule.replace('200000','153000')},updatedAt:'2026-11-14T13:00:00.000Z'};
    assert.throws(()=>control.readHuman(),'a reread after the saved plan changed must refuse');
   }
   hashes.push(canonicalJson(control.readHuman()));
   return {ok:true};
  }};
  const tool=createPrepareTool({workspaceRoot:process.cwd(),preparer:{},sessionAuthority:f.authority,getVideoSettings:()=>service});
  assert.deepEqual(await tool.execute({selection:{}},f.exec),{ok:true});
  assert.equal(hashes.length,2);assert.equal(hashes[0],hashes[1]);
  const hashed=JSON.parse(hashes[0]);
  assert.equal(hashed.planContext.id,'schedule:'+id);assert.equal(hashed.humanMessageId,original.user.id);
  assert.equal(Object.hasOwn(hashed,'assertActivePlan'),false);
  changeDefinition=true;
  await assert.rejects(tool.execute({selection:{}},f.exec));
  assert.equal(hashes.length,3,'the changed plan is refused at the reread, before the engine can hash it again');
 } finally {await f.runtime.dispose();}
});

// The owner's 2026-11-22 follow-up. The plan had been moved to 08:00 starting tomorrow; "设在今天 08:00" then moved
// its first run to today. `extra` adds submitted fields, saved record fields, or a saved target to one edit.
const tomorrow8='DTSTART;TZID=Asia/Shanghai:20261123T080000\nRRULE:FREQ=DAILY',today8=tomorrow8.replace('20261123','20261122');
function recordRuleEdit(f,tag,text,nextRule,scheduledAt,updatedAt,extra={}) {
 const turn=Math.max(...f.events.filter(e=>e.type==='turn/start').map(e=>e.data.turn))+1;
 f.add('turn/start',{turn});
 f.add('user/message',{id:'human-'+tag,role:'user',source:{kind:'user',rpcId:tag+'-rpc',clientTimeZone:'Asia/Shanghai'},content:[{type:'text',text}]});
 const input={id,action:'update',rrule:nextRule,expectedUpdatedAt:f.task.updatedAt,...extra.input};
 f.add('assistant/message',{turn,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name:'schedule_edit',id:tag+'-call',arguments:JSON.stringify(input)}]}});
 f.task={...f.task,record:{...f.task.record,rrule:nextRule,scheduledAt,...extra.record},...(extra.target?{target:extra.target}:{}),updatedAt};
 f.add('tool/result',{turn,step:1,message:{role:'tool',isError:false,toolCallId:tag+'-call',source:{kind:'tool',callId:tag+'-call'},content:[{type:'text',text:JSON.stringify({...f.task.record,target:f.task.target,status:'active',updatedAt:f.task.updatedAt})}]}});
 f.add('turn/end',{turn});
}
// 07:50 Asia/Shanghai on 22 November: the plan moves to 08:00, first run tomorrow (or on `firstRun`). The clock then stands at 07:56.
function movedToEight(f,firstRun=tomorrow8) {
 Date.now=()=>Date.parse('2026-11-21T23:50:00.000Z');
 recordRuleEdit(f,'move','把定时计划改为每天08:00',firstRun,'2026-11-23T00:00:00.000Z','2026-11-21T23:50:05.000Z');
 Date.now=()=>Date.parse('2026-11-21T23:56:00.000Z');
}
const setToday=(f,extra)=>recordRuleEdit(f,'today','设在今天 08:00',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z',extra);

test('contextual 设在今天 08:00 moves the same plan to today and binds its one 08:00 occurrence for both callers',async()=>{
 const savedNow=Date.now;Date.now=()=>Date.parse('2026-11-21T23:00:00.000Z');const f=fixture();
 try {
  // The 07:00 occurrence of the same plan stays in its history.
  const earlier={scheduledAt:'2026-11-21T23:00:00.000Z',deliveredAt:'2026-11-21T23:00:00.116Z',messageId:'earlier-0700',targetSessionId:sid};
  f.task={...f.task,lastDelivery:earlier,deliveryHistory:{...f.task.deliveryHistory,records:[{...earlier,prompt}]}};
  movedToEight(f);setToday(f);
  Date.now=()=>Date.parse('2026-11-22T00:00:00.000Z');
  f.runtime.requestDrive();await f.runtime.running;
  assert.equal(f.events.filter(e=>e.type==='user/message'&&e.data.source?.kind==='schedule').length,1);
  assert.deepEqual(f.task.deliveryHistory.records.map(record=>record.scheduledAt),['2026-11-21T23:00:00.000Z','2026-11-22T00:00:00.000Z']);
  const edit=readArkTaskSource(f.exec,f.authority),publish=currentTurnDirectHumanPublishAuthorization(f.exec,f.authority);
  assert.equal(edit.humanMessageId,original.user.id);assert.match(edit.requirements.text,/设在今天 08:00/);
  assert.equal(edit.planContext.id,'schedule:'+id);assert.equal(edit.planContext.scheduled_at,'2026-11-22T00:00:00.000Z');
  assert.equal(edit.planContext.revision,publish.planContext.revision);
  edit.assertActivePlan();
 } finally {await f.runtime.dispose();Date.now=savedNow;}
});

for(const text of ['修改这个定时计划，今天调整为08:00。','把定时计划从明天改到今天08:00','昨天那次没有发出去。修改这个定时计划，今天调整为08:00。'])test(`a day before the verb, an explicit from/to, or an earlier sentence about yesterday still binds the today row: ${text}`,async()=>{
 const savedNow=Date.now;Date.now=()=>Date.parse('2026-11-21T23:00:00.000Z');const f=fixture();
 try {
  movedToEight(f);recordRuleEdit(f,'today',text,today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');
  Date.now=()=>Date.parse('2026-11-22T00:00:00.000Z');await f.runtime.runNow(id);
  assert.equal(readArkTaskSource(f.exec,f.authority).planContext.revision,currentTurnDirectHumanPublishAuthorization(f.exec,f.authority).planContext.revision);
 } finally {await f.runtime.dispose();Date.now=savedNow;}
});

for(const [name,arrange] of [
 ['today is named but the saved rule starts tomorrow',f=>{movedToEight(f,tomorrow8.replace('20261123','20261124'));recordRuleEdit(f,'today','设在今天 08:00',tomorrow8,'2026-11-23T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['09:00 is named but the saved rule runs at 08:00',f=>{movedToEight(f);recordRuleEdit(f,'today','设在今天 09:00',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['the same edit also changes the content',f=>{movedToEight(f);const changed=prompt+'；另外发布小红书';setToday(f,{input:{prompt:changed},record:{prompt:changed}});}],
 ['the same edit also changes the target',f=>{movedToEight(f);setToday(f,{input:{target:'new_once'},target:{kind:'new_once',sessionId:'session-elsewhere',create:{cwd:'/tmp/elsewhere'}}});}],
 ['tomorrow precedes the verb but the saved rule starts today',f=>{movedToEight(f);recordRuleEdit(f,'today','修改这个定时计划，明天调整为08:00。',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['two alternative clocks are offered',f=>{movedToEight(f);recordRuleEdit(f,'today','修改这个定时计划，今天调整为09:00或改为08:00。',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['a start-date clause of the same instruction names yesterday',f=>{movedToEight(f);recordRuleEdit(f,'today','修改这个定时计划，开始日改为昨天，时间调整为08:00。',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['a comma-separated alternative clock is offered',f=>{movedToEight(f);recordRuleEdit(f,'today','修改这个定时计划，今天调整为09:00，或者改为08:00。',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['the short follow-up is negated',f=>{movedToEight(f);recordRuleEdit(f,'today','不要设在今天 08:00',today8,'2026-11-22T00:00:00.000Z','2026-11-21T23:56:10.000Z');}],
 ['the Session holds a second plan',f=>{
  const other={id:'schedule-other',kind:'rrule',title:'另一个计划',prompt:'每天21:00整理素材',rrule:'DTSTART;TZID=Asia/Shanghai:20261114T210000\nRRULE:FREQ=DAILY',scheduledAt:'2026-11-14T13:00:00.000Z'};
  f.add('turn/start',{turn:2});
  f.add('assistant/message',{turn:2,step:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'tool-call',name:'schedule_create',id:'other-call',arguments:JSON.stringify({title:other.title,prompt:other.prompt,rrule:other.rrule,target:'this_session'})}]}});
  f.add('tool/result',{turn:2,step:1,message:{role:'tool',isError:false,toolCallId:'other-call',source:{kind:'tool',callId:'other-call'},content:[{type:'text',text:JSON.stringify({...other,target:f.task.target,status:'active',updatedAt:'2026-11-14T05:00:00.000Z'})}]}});
  f.add('turn/end',{turn:2});movedToEight(f);setToday(f);}],
])test(`contextual 设在今天 08:00 still rejects when ${name}`,async()=>{
 const savedNow=Date.now;Date.now=()=>Date.parse('2026-11-21T23:00:00.000Z');const f=fixture();
 try {
  arrange(f);Date.now=()=>Date.parse('2026-11-22T00:00:00.000Z');await f.runtime.runNow(id);
  assert.throws(()=>readArkTaskSource(f.exec,f.authority),{code:'SCHEDULE_TASK_SOURCE_UNBOUND'});
  assert.throws(()=>currentTurnDirectHumanPublishAuthorization(f.exec,f.authority));
 } finally {await f.runtime.dispose();Date.now=savedNow;}
});

test('only an express ordered human instruction selects saved generation candidates for this definition', async()=>{
  const f=fixture();
  try{
    assert.equal((await f.runtime.runNow(id)).admitted, true);
    const originalCapture=f.authority.currentScheduleDelivery.bind(f.authority);
    const profiles=['甲','乙'].map((name,i)=>({id:'config-'+i,name,model:'approved',revision:'saved',endpoint:null}));
    f.authority.currentScheduleDelivery=(...args)=>{
      const value=originalCapture(...args);
      return {...value,generationBinding:{version:value.version,defaultId:'config-0',profiles,roles:[]}};
    };
    const user=f.events.find(e=>e.type==='user/message'&&e.data.id===original.user.id);
    const content=user.data.content.find(x=>x.type==='text'), prefix=content.text;
    const chosen=suffix=>{
      content.text=prefix+'。'+suffix;
      return readArkTaskSource(f.exec,f.authority).planContext.generation_binding.profiles.map(p=>p.id);
    };
    assert.deepEqual(chosen('授权依次使用配置：乙、甲。'),['config-1','config-0']);
    assert.deepEqual(chosen('不允许依次使用配置：乙、甲。'),['config-0']);
    assert.deepEqual(chosen('示例：“授权依次使用配置：乙、甲。”'),['config-0']);
    assert.deepEqual(chosen('授权依次使用配置：乙、未登记。'),[]);
    assert.deepEqual(chosen('指定使用方舟配置：乙。'),['config-1']);
    assert.deepEqual(chosen('授权依次使用配置：乙、乙。'),[]);
  }finally{await f.runtime.dispose()}
});


async function confirmedLoginWait(t,platforms=['douyin']){
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const {createLoginWatcher}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-preflight.js');
 const {createDirectHumanPublishTool}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
 const p=publishFixture(t,'以后每次发布都需要确认',{platforms});
 await p.consent.sync(p.exec);
 const reply=await startScheduledPublish(t,p.host,p.exec.agent);
 const loginWatcher=createLoginWatcher({preflight:p.preflight,setTimer:()=>null});
 t.after(()=>loginWatcher.close());
 const tool=createDirectHumanPublishTool(p.publisher,p.assets,p.sessionAuthority,p.intentAuthority,
   {consent:p.consent,preflight:p.preflight,loginWatcher});
 const call=(args={})=>tool.execute({manifestPath:p.manifestPath,platforms,...args},p.exec);
 const card=await call();
 assert.equal(card.status,'CONFIRMATION_REQUIRED');
 reply('确认发布');
 for(const platform of platforms)p.loggedIn[platform]=false;
 const paused=await call();
 assert.equal(paused.status,'LOGIN_REQUIRED');
 assert.equal(paused.login.resumes_automatically,false);
 assert.equal(loginWatcher.active().length,0);
 assert.match(paused.message,/原任务/);
 assert.equal(paused.next_action,'RESUME_ORIGINAL_TASK_AFTER_BROWSER_READY');
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
 for(const platform of platforms)p.loggedIn[platform]=true;
 return {p,reply,call,card,tool};
}

test('scheduled pending card waits for the original task after login and continues once on the same occurrence', async t=>{
 const {p,reply,tool}=await confirmedLoginWait(t);
 reply('继续');
 const request={manifestPath:p.manifestPath,platforms:['douyin']};
 const finished=await tool.execute(request,p.exec);
 assert.ok(finished.intent_id);
 await tool.execute(request,p.exec);
 reply.notify();
 const read=await p.host.call('task_status',{});
 assert.equal(read.error.code,'TASK_EXECUTION_UNTRUSTED');
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[1,1]);
});

for(const withId of [false,true]){
 for(const [text,expected] of [
  ['继续发布原任务',1],['继续发布抖音',1],['继续只发抖音',1],['快手已提交，继续抖音',1],
  ['继续发布视频号',0],['继续，只发视频号，抖音已经提交了',0],['继续，抖音，先不要提交',0],
  ['先不要发布抖音',0],['只查抖音是否已经提交',0]
 ])test('scheduled pending card after login '+text+' explicit locator='+withId,async t=>{
  const {p,reply,call,card}=await confirmedLoginWait(t);
  reply(text);
  const next=()=>call(withId?{confirmationId:card.confirmationId}:{}).catch(e=>({refused:e.code}));
  const first=await next(),again=await next();
  t.diagnostic(JSON.stringify({text,withId,first:first.status??first.refused,again:again.status??again.refused}));
  assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[expected,expected]);
  if(expected)assert.ok(first.intent_id);
 });
}
test('scheduled pending card cannot turn a single destination into two after login',async t=>{
 const {p,reply,call,card}=await confirmedLoginWait(t,['douyin','kuaishou']);
 reply('继续，只发抖音');
 for(const platforms of [null,['douyin','kuaishou'],['kuaishou']]){
  await call({platforms,confirmationId:card.confirmationId}).catch(e=>({refused:e.code}));
  assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
 }
 const narrow=()=>call({platforms:['douyin'],confirmationId:card.confirmationId});
 assert.ok((await narrow()).intent_id);
 await narrow();
 assert.deepEqual(p.counts.upload.map(row=>row.platform),['douyin']);
 assert.deepEqual(p.counts.submit.map(row=>row.platform),['douyin']);
});
for(const [text,withId] of [['继续',false],['继续',true],['确认发布',true],[null,true],['notice',true]]){
 test('scheduled pending card cannot follow a later occurrence '+text+' locator='+withId,async t=>{
  const {p,reply,call,card}=await confirmedLoginWait(t);
  assert.equal((await reply.nextOccurrence()).admitted,true);
  if(text==='notice')reply.notify();
  else if(text)reply(text);
  await assert.rejects(call(withId?{confirmationId:card.confirmationId}:{}),
   {code:text==='notice'?'SCHEDULE_TASK_SOURCE_UNBOUND':'PUBLISH_INTENT_PLAN_MISMATCH'});
  assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
 });
}
test('scheduled pending card after login still requires the exact confirmed manifest',async t=>{
 const {p,reply,call}=await confirmedLoginWait(t);
 const {writeFileSync}=await import('node:fs'),{join}=await import('node:path');
 const path=join(p.exec.agent.session.header.cwd,p.manifestPath);
 writeFileSync(path,JSON.stringify({...JSON.parse(readFileSync(path,'utf8')),package_id:'another-work'}));
 reply('继续');
 await assert.rejects(call(),{code:'PUBLISH_INTENT_CONTENT_CHANGED'});
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
});

test('scheduled pending card after login honors a request to show a new preview first',async t=>{
 const {p,reply,call,card}=await confirmedLoginWait(t);
 reply('继续发布抖音这条视频，先展示新确认卡');
 const next=await call({confirmationId:card.confirmationId});
 assert.equal(next.status,'CONFIRMATION_REQUIRED');
 assert.notEqual(next.confirmationId,card.confirmationId);
 assert.equal((await call()).confirmationId,next.confirmationId);
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
 reply('确认发布');
 const result=await call({confirmationId:next.confirmationId});
 assert.ok(result.intent_id,result.status);
 await call({confirmationId:next.confirmationId});
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[1,1]);
});

async function reopenDirect(t,p) {
 await p.publisher.close();
 const {createPublishConsent}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
 const {createPublishSessionAuthority}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-session-authority.js');
 const {createPublishIntentAuthority}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-intent.js');
 const {createDirectHumanPublisher}=await import('../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js');
 const {createDirectHumanPublishTool}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
 const ctx=p.host.ctx, hostStateRoot=p.host.userData;
 const sessionAuthority=createPublishSessionAuthority(ctx),intentAuthority=createPublishIntentAuthority({hostStateRoot});
 const consent=createPublishConsent({ctx,sessionAuthority,intentAuthority});
 const publisher=createDirectHumanPublisher({workspaceRoot:p.assets,hostStateRoot,adapter:p.adapter});
 t.after(()=>publisher.close());
 const tool=createDirectHumanPublishTool(publisher,p.assets,sessionAuthority,intentAuthority,{consent,preflight:p.preflight});
 return (platforms,confirmationId)=>tool.execute({manifestPath:p.manifestPath,platforms,...(confirmationId?{confirmationId}:{})},p.exec);
}

test('scheduled pending card waits across service reopen and requires a reply to the redisplayed preview',async t=>{
 const {p,reply,call,card}=await confirmedLoginWait(t);
 reply('继续发布抖音这条视频，先展示新确认卡');
 const preview=await call({confirmationId:card.confirmationId});
 assert.equal(preview.status,'CONFIRMATION_REQUIRED');
 const tool=await reopenDirect(t,p);
 const next=id=>tool(['douyin'],id);
 reply('继续');
 const waiting=await next(card.confirmationId);
 assert.equal(waiting.status,'CONFIRMATION_REQUIRED');
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
 reply('确认发布');
 const result=await next(waiting.confirmationId);
 assert.ok(result.intent_id,result.status);
 await next(waiting.confirmationId).catch(e=>e.code);
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[1,1]);
});


test('requested preview confirmation covers only its platform after reopen',async t=>{
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const p=publishFixture(t,'请发布抖音和快手，先展示新确认卡',{platforms:['douyin','kuaishou']});
 assert.equal((await p.direct()).status,'CONFIRMATION_REQUIRED');
 const next=await reopenDirect(t,p);
 p.host.human('请只发抖音');
 const first=await next(['douyin']);
 assert.equal(first.status,'CONFIRMATION_REQUIRED');
 p.host.human('确认发布抖音');
 assert.ok((await next(['douyin'],first.confirmationId)).intent_id);
 p.host.human('请发布快手');
 const other=await next(['kuaishou']);
 assert.equal(other.status,'CONFIRMATION_REQUIRED');
 assert.deepEqual(p.counts.submit.map(e=>e.platform),['douyin']);
});

test('requested preview cannot use a different source for the saved request after reopen',async t=>{
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const p=publishFixture(t,'请发布抖音，先展示新确认卡');
 assert.equal((await p.direct()).status,'CONFIRMATION_REQUIRED');
 const next=await reopenDirect(t,p);
 p.exec.agent.session.snapshotEvents().find(e=>e.type==='user/message').data.source={kind:'extension'};
 p.host.human('请发布抖音');
 await assert.rejects(next(['douyin']),{code:'PUBLISH_CONSENT_INVALID'});
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
});

test('requested preview remains pending in the original session when the same member confirms another card',async t=>{
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const original=publishFixture(t,'请发布抖音，先展示确认卡');
 const first=await original.direct();
 assert.equal(first.status,'CONFIRMATION_REQUIRED');
 const other=publishFixture(t,'准备作品');
 const {agent}=other.exec,ctx=other.host.ctx;
 agent.id=agent.session.id=agent.session.header.id='session-other';
 ctx.sessions.get=id=>id===agent.id?agent.session:undefined;
 ctx.agents.get=id=>id===agent.id?agent:undefined;
 other.host.services.set('credentials',original.host.services.get('credentials'));
 other.host.human('请发布抖音，先展示确认卡');
 const second=await other.direct();
 assert.equal(second.status,'CONFIRMATION_REQUIRED');
 assert.notEqual(first.confirmationId,second.confirmationId);
 other.host.human('确认发布');
 assert.ok((await other.direct({confirmationId:second.confirmationId})).intent_id);
 const next=await reopenDirect(t,original);
 original.host.human('继续发布抖音');
 assert.equal((await next(['douyin'])).status,'CONFIRMATION_REQUIRED');
 assert.deepEqual([other.counts.submit.length,original.counts.upload.length,original.counts.submit.length],[1,0,0]);
});

for(const scheduled of [true,false])for(const reopened of [false,true])for(const locator of [true,false]){
 for(const follow of scheduled?['继续','确认发布']:['继续','确认发布','wake']){
  test('login before requested preview waits for a later reply '+JSON.stringify({scheduled,reopened,locator,follow}),async t=>{
   let p,reply,card,next,tick,notice;
   if(scheduled){
    const f=await confirmedLoginWait(t);
    ({p,reply,card}=f);
    next=(_,id)=>f.call(id?{confirmationId:id}:{});
   }else{
    const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
    const {createLoginWatcher}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-preflight.js');
    const {createDirectHumanPublishTool}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
    p=publishFixture(t,'以后每次发布都需要确认');
    await p.consent.sync(p.exec);
    const loginWatcher=createLoginWatcher({preflight:p.preflight,setTimer:fn=>(tick=fn,1),clearTimer(){},notify:async(_,value)=>{notice=value;}});
    t.after(()=>loginWatcher.close());
    const tool=createDirectHumanPublishTool(p.publisher,p.assets,p.sessionAuthority,p.intentAuthority,{consent:p.consent,preflight:p.preflight,loginWatcher});
    next=(platforms,confirmationId)=>tool.execute({manifestPath:p.manifestPath,platforms,...(confirmationId?{confirmationId}:{})},p.exec);
    reply=p.host.human;
    reply('请发布抖音');
    card=await next(['douyin']);
    assert.equal(card.status,'CONFIRMATION_REQUIRED');
    reply('确认发布，记住我的发布授权');
    p.loggedIn.douyin=false;
    assert.equal((await next(['douyin'],card.confirmationId)).status,'LOGIN_REQUIRED');
   }
   p.loggedIn.douyin=false;
   reply('继续发布抖音这条视频，先展示新确认卡');
   const id=locator?card.confirmationId:undefined;
   const wait=await next(['douyin'],id);
   assert.equal(wait.status,'LOGIN_REQUIRED');
   assert.equal(wait.login.resumes_automatically,!scheduled);
   p.loggedIn.douyin=true;
   if(follow==='wake'){
    await tick();
    assert.equal(notice.source.kind,'publish-login');
    const events=p.exec.agent.session.snapshotEvents(),n=events.length+1;
    events.push({type:'turn/start',seq:n,time:2000+n,data:{turn:n}},
      {type:'user/message',seq:n+1,time:2001+n,data:{id:'notice-'+n,role:'user',source:notice.source,content:[{type:'text',text:notice.text}]}});
   }else reply(follow);
   if(reopened)next=await reopenDirect(t,p);
   if(reopened&&follow==='wake'){
    // An already queued wake has lost its in-memory watcher origin.
    await assert.rejects(next(['douyin'],id),{code:'DIRECT_PUBLISH_AUTH_SESSION_REQUIRED'});
    reply('请继续发布抖音');
   }
   const preview=await next(['douyin'],id);
   assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
   assert.equal(preview.status,'CONFIRMATION_REQUIRED');
   assert.notEqual(preview.confirmationId,card.confirmationId);
   reply('确认发布');
   assert.ok((await next(['douyin'],preview.confirmationId)).intent_id);
   await next(['douyin'],preview.confirmationId).catch(e=>e.code);
   assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[1,1]);
  });
 }
}

test('login before requested preview without any previous card still requires a reply after display',async t=>{
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 const p=publishFixture(t,'请发布抖音，先展示确认卡',{loggedIn:{douyin:false}});
 assert.equal((await p.direct()).status,'LOGIN_REQUIRED');
 p.loggedIn.douyin=true;
 const next=await reopenDirect(t,p);
 p.host.human('请发布抖音');
 const shown=await next(['douyin']);
 assert.equal(shown.status,'CONFIRMATION_REQUIRED');
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[0,0]);
 p.host.human('确认发布');
 assert.ok((await next(['douyin'],shown.confirmationId)).intent_id);
 assert.deepEqual([p.counts.upload.length,p.counts.submit.length],[1,1]);
});
