/**
 * One identity for a scheduled delivery on both sides of the publication authority: the planContext literal in
 * schedule-task-source.js is evaluated and handed to planContextFromAuthority / assertStoredPlan taken from
 * direct-human-publisher.js. Identifiers are those of the 2026-11-22 Run now field run; the revision is the definition
 * hash of that saved task, the objective hash is a placeholder. No Host, adapter or network is involved.
 * Run: node --test tests/migration/run-now-publish-plan-identity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {types as utilTypes} from 'node:util';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const host=read('../../app/input/packages/dsh-delivery-results/lib/schedule-task-source.js');
const publisher=read('../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),hash=value=>sha(JSON.stringify(value));
const between=(source,from,to)=>{const begin=source.indexOf(from),end=source.indexOf(to,begin);assert.ok(begin>=0&&end>begin,from);return source.slice(begin,end);};
const hostPlan=new Function('hash','delivery','human','text','session','readScope',between(host,'const planContext = {','const assertActivePlan')+'return planContext;');
const refused=(code,message)=>{throw Object.assign(new Error(message),{code});};
const {planContextFromAuthority,assertStoredPlan}=new Function('utilTypes','isRecord','bytesDigest','fail',`
${between(publisher,'const CONTROL = ','\n')}
${between(publisher,'const HEX64 = ','\n')}
${between(publisher,'function ownDataValue(','const STATUS_RECOVERY_STATES')}
${between(publisher,'function exactPlainObject(','function activePlanCheck(')}
return {planContextFromAuthority,assertStoredPlan};`)(utilTypes,value=>typeof value==='object'&&value!==null&&!Array.isArray(value),sha,refused);

const SCHEDULE='schedule-97eb635e-a730-4f3c-8f6b-8e33ed2c5def',RUN='f445b397-4ff8-402d-8a66-931b7f20e6e2';
const AT='2026-11-22T15:24:01.218Z',NEXT_TIMED='2026-11-23T05:20:00.000Z',REVISION='cd65fd5d34781d3cc163e1231969eb1c2848fea27e89b4d290a124a8db8236d6';
const delivery={record:{id:SCHEDULE},version:REVISION,scheduledAt:AT};
const plan=value=>hostPlan(hash,value,{data:{id:'human-origin'}},'objective',{header:{id:'session-738d3d6d-0a42-4988-b7e6-9ed80c82691a'}});
const authority=planContext=>({planContext,assertActivePlan(){}});
const invalid={code:'DIRECT_PUBLISH_AUTHORITY_INVALID'},mismatch={code:'DIRECT_PUBLISH_TASK_SOURCE_MISMATCH'};
const manual=plan({...delivery,runId:RUN}),timed=plan(delivery);

test('the Run now delivery of the field run is one identity for the Host and the publisher',()=>{
  assert.equal(manual.run_id,RUN);
  assert.equal(manual.execution_id,hash([SCHEDULE,REVISION,AT,RUN]));
  assert.deepEqual({...planContextFromAuthority(authority(manual))},manual);
});

test('the installed R9 shape, a Run now execution_id without its run_id, is the rejection seen in the field',()=>{
  const {run_id:_,...r9}=manual;
  assert.throws(()=>planContextFromAuthority(authority(r9)),invalid);
});

test('a timed occurrence carries no run_id and keeps the three-field identity',()=>{
  assert.deepEqual(Object.keys(timed).sort(),['execution_id','id','kind','objective_sha256','revision','scheduled_at','session_id']);
  assert.equal(timed.execution_id,hash([SCHEDULE,REVISION,AT]));
  assert.deepEqual({...planContextFromAuthority(authority(timed))},timed);
});

for(const [name,change] of [
  ['foreign run_id',p=>({...p,run_id:'0b0e5a52-6a3e-4c55-9d0e-2f1f6f3a9c11'})],
  ['empty run_id',p=>({...p,run_id:''})],
  ['non-string run_id',p=>({...p,run_id:1})],
  ['control character in run_id',p=>({...p,run_id:RUN+'\n'})],
  ['oversized run_id',p=>({...p,run_id:'r'.repeat(257)})],
  ['revision drift',p=>({...p,revision:'0'.repeat(64)})],
  ['scheduledAt moved to the next timed occurrence',p=>({...p,scheduled_at:NEXT_TIMED})],
  ['unknown extra field',p=>({...p,run:'x'})],
]) test(`a Run now identity with ${name} is refused`,()=>{
  assert.throws(()=>planContextFromAuthority(authority(change(manual))),invalid);
});

test('a timed identity cannot be given a run_id, and no identity passes without its live plan check',()=>{
  assert.throws(()=>planContextFromAuthority(authority({...timed,run_id:RUN})),invalid);
  assert.throws(()=>planContextFromAuthority({planContext:manual}),invalid);
  assert.throws(()=>planContextFromAuthority({planContext:timed}),invalid);
});

test('stored work of one Run now action is not interchangeable with another action of the same millisecond',()=>{
  const other=plan({...delivery,runId:'0b0e5a52-6a3e-4c55-9d0e-2f1f6f3a9c11'});
  assert.equal(other.scheduled_at,manual.scheduled_at);assert.notEqual(other.execution_id,manual.execution_id);
  assert.doesNotThrow(()=>assertStoredPlan(manual,{plan_context:manual}));
  assert.throws(()=>assertStoredPlan(other,{plan_context:manual}),mismatch);
  assert.throws(()=>assertStoredPlan(manual,{plan_context:{...manual,run_id:other.run_id}}),mismatch);
  assert.throws(()=>assertStoredPlan(manual,{plan_context:timed}),mismatch);
  assert.doesNotThrow(()=>assertStoredPlan(timed,{plan_context:timed}));
});
