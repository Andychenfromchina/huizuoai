/**
 * Run now publication authority, composed: the real ScheduleRuntime delivers, the real Host task source and publish
 * tools capture the authority, and the real direct publisher runs against the counting adapters of the shared publish
 * fixture. Nothing is uploaded or submitted outside those in-memory adapters.
 * Run: node --test tests/migration/run-now-publish-authority.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import './one-sentence-prd-t6-r1-modules.mjs';
const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
const {fixture}=await import('./scheduled-edit-publish-authority.test.mjs');
const {currentTurnDirectHumanPublishAuthorization}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
const {publishTaskRootId}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-task-dialogue-authority.js');
const original=JSON.parse(readFileSync(new URL('./fixtures/answered-editing-request.json',import.meta.url),'utf8'));
const id='schedule-original',hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function composed(t) {
  const p=publishFixture(t,original.user.content[0].text,{platforms:['douyin','kuaishou']});
  const f=fixture(p.exec.agent);t.after(()=>f.runtime.dispose());
  p.host.ctx.agents.currentInitiator=()=>p.exec.agent;
  p.host.services.set('schedule',{captureDelivery:(sessionId,messageId)=>f.runtime.captureDelivery(sessionId,messageId)});
  return {p,f,plan:()=>currentTurnDirectHumanPublishAuthorization(f.exec,f.authority)};
}

test('a Run now delivery reaches the publisher under its own action identity and submits once',async t=>{
  const {p,f,plan}=composed(t);
  assert.equal((await f.runtime.runNow(id)).admitted,true);
  const run=f.task.manualRuns.at(-1),{planContext}=plan();
  assert.equal(planContext.run_id,run.runId);assert.equal(planContext.scheduled_at,run.scheduledAt);
  assert.equal(planContext.execution_id,hash([id,planContext.revision,run.scheduledAt,run.runId]));
  const completed=await p.direct();
  assert.notEqual(completed.status,'CONFIRMATION_REQUIRED',JSON.stringify(completed));
  assert.equal(p.counts.upload.length,2,JSON.stringify(completed));assert.equal(p.counts.submit.length,2,JSON.stringify(completed));
  await p.direct({taskIntentId:completed.intent_id});
  assert.equal(p.counts.upload.length,2);assert.equal(p.counts.submit.length,2);
});

test('a second Run now action of the same millisecond is another execution and cannot take over the first one',async t=>{
  const {p,f,plan}=composed(t);
  await f.runtime.runNow(id);
  const first=f.task.manualRuns.at(-1),firstAuthority=plan(),completed=await p.direct();
  assert.equal(p.counts.submit.length,2,JSON.stringify(completed));
  f.task={...f.task,manualRuns:[...f.task.manualRuns,{...first,runId:'0b0e5a52-6a3e-4c55-9d0e-2f1f6f3a9c11',messageId:'native-second-action'}]};
  f.add('user/message',{id:'native-second-action',role:'user',source:{kind:'schedule'},content:[{type:'text',text:f.task.record.prompt}]});
  const second=plan();
  assert.equal(second.planContext.scheduled_at,firstAuthority.planContext.scheduled_at);
  assert.notEqual(second.planContext.run_id,firstAuthority.planContext.run_id);
  assert.notEqual(second.planContext.execution_id,firstAuthority.planContext.execution_id);
  assert.notEqual(publishTaskRootId(second),publishTaskRootId(firstAuthority));
  await assert.rejects(p.direct({taskIntentId:completed.intent_id}));
  assert.equal(p.counts.upload.length,2);assert.equal(p.counts.submit.length,2);
});

test('a Run now authority whose definition changed is refused before any adapter write',async t=>{
  const {p,f}=composed(t);
  await f.runtime.runNow(id);
  f.task={...f.task,record:{...f.task.record,prompt:'发布到其他平台'}};
  await assert.rejects(p.direct());
  assert.equal(p.counts.upload.length,0);assert.equal(p.counts.submit.length,0);
});

test('a timed occurrence keeps the three-field identity and still publishes',async t=>{
  const {p,f,plan}=composed(t),clock=Date.now;
  Date.now=()=>Date.parse('2026-11-14T12:00:00.000Z');
  try {f.runtime.requestDrive();await f.runtime.running;} finally {Date.now=clock;}
  const {planContext}=plan();
  assert.equal(Object.hasOwn(planContext,'run_id'),false);
  assert.equal(planContext.scheduled_at,'2026-11-14T12:00:00.000Z');
  assert.equal(planContext.execution_id,hash([id,planContext.revision,planContext.scheduled_at]));
  const completed=await p.direct();
  assert.notEqual(completed.status,'CONFIRMATION_REQUIRED',JSON.stringify(completed));
  assert.equal(p.counts.upload.length,2,JSON.stringify(completed));assert.equal(p.counts.submit.length,2,JSON.stringify(completed));
});
