import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import vm from 'node:vm';

const path=process.env.WORK_SERVICE_SOURCE??new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url);
const source=readFileSync(path,'utf8');
const start=source.indexOf("    if(request.action==='sourceConversation') {");
const end=source.indexOf('\n    }',start)+6;
const accessStart=source.indexOf('  function makeAccess(');
const accessEnd=source.indexOf('  async function accessForSession(',accessStart);
assert.ok(start>=0&&end>start&&accessStart>=0&&accessEnd>accessStart);

function fixture({revoke=false,changeTask=false,changeVersion=false,changeGrant=false,forbidden=false}={}) {
  let active=true,mediaReads=0,sourceReads=0;
  const work={workId:'work',cwd:'/workspace',task:{sessionId:'original',taskId:'task'},grants:{},
    versions:[{version:1,status:'COMPLETED',operationId:'original-operation',artifactPublication:{},receipt:{output_root:'/workspace/run'}}]};
  let ledger={works:{work}};
  if(changeGrant)work.grants.caller={enabled:true,revision:1};
  const fail=code=>{throw Object.assign(Error(code),{code});};
  const check=()=>{if(!active)fail('MEMBER_CHANGED');};
  const auth={ownerKey:'owner',check,store:{read:async()=>{check();return ledger;},readAuthority:async()=>{check();return ledger;}},
    ...(changeGrant?{caller:{sessionId:'caller'},session:()=>({cwd:'/workspace'})}:{}),
    bindings:{readSourceConversation:async()=>{
      sourceReads++;
      if(revoke)active=false;
      if(changeTask||changeVersion||changeGrant){ledger=structuredClone(ledger);if(changeTask)ledger.works.work.task.taskId='other';if(changeVersion)ledger.works.work.versions[0].status='FAILED';if(changeGrant)ledger.works.work.grants.caller.enabled=false;}
      return {status:'archived',reason:'SOURCE_SESSION_ARCHIVED'};
    }}};
  const run=vm.runInNewContext(source.slice(accessStart,accessEnd)+'\n(async()=>{'+source.slice(start,end)+'})',{
    auth,request:{action:'sourceConversation',ownerEpoch:'epoch',workId:'work',version:1},signal:undefined,
    result:(action,value)=>({action,...value}),shape(){},text:v=>typeof v==='string'&&v.length>0,
    object:v=>v!==null&&typeof v==='object',code:v=>typeof v==='string'&&/^[A-Z_]+$/.test(v),isAbsolute,
    sameTask:(a,b)=>a.sessionId===b.sessionId&&a.taskId===b.taskId,
    authorize(){check();if(forbidden)fail('WORK_NOT_GRANTED');},fail,
    canonical:JSON.stringify,digest:JSON.stringify,grantChanges:new Map(),executionWorkspace:work=>work.cwd,
    artifactAuthority:async()=>{mediaReads++;return null;},
    verifyRenderFacts:async()=>{mediaReads++;fail('TASK_NOT_OWNED');},
  });
  return {run,counts:()=>({mediaReads,sourceReads})};
}

test('source navigation reads archived state even when media verification cannot use the current task',async()=>{
  const f=fixture();const result=await f.run();
  assert.deepEqual(JSON.parse(JSON.stringify(result.sourceConversation)),{status:'archived',reason:'SOURCE_SESSION_ARCHIVED'});
  assert.deepEqual(f.counts(),{mediaReads:0,sourceReads:1});
});
test('source navigation still rejects lost account authority and revoked grants',async()=>{
  await assert.rejects(fixture({revoke:true}).run(),/MEMBER_CHANGED/);
  await assert.rejects(fixture({changeGrant:true}).run(),/WORK_NOT_GRANTED/);
  const f=fixture({forbidden:true});await assert.rejects(f.run(),/WORK_NOT_GRANTED/);assert.equal(f.counts().sourceReads,0);
});
test('source navigation still checks task and version binding after the source read',async()=>{
  assert.equal((await fixture({changeTask:true}).run()).sourceConversation.reason,'SOURCE_BINDING_MISMATCH');
  await assert.rejects(fixture({changeVersion:true}).run(),/EXECUTION_BINDING_CHANGED/);
});
