import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const client=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
const entry=client.slice(client.indexOf('      const performWorks = '),client.indexOf('      const readFailureCode = '));
const original={action:'repair',workId:'work',version:7};
const history=(operationId,resultVersion,status,reason)=>({operationId,resultVersion,status,baseVersion:7,
  request:{...original,operationId},requestDigest:'a'.repeat(64),failureCode:reason});

function card(operations) {
  const calls=[],pendingOperations=new Map();
  const owner={ownerKey:'owner',ownerEpoch:'epoch'};
  const api={works:async request=>{
    if(request.action==='detail') return {ok:true,value:{ok:true,action:'detail',...owner,work:{
      workId:'work',selectedVersion:7,versions:[{version:7,status:'COMPLETED'},...operations.map(x=>({version:x.resultVersion,status:x.status}))],
      identities:{workOperations:operations}}}};
    calls.push(request);
    return {ok:true,value:{ok:true,...owner,action:'repair',result:{work_id:'work',version:9}}};
  }};
  const submit=vm.runInNewContext(entry+';performWorks',{ctx:{remote:{videoSettings:api},uiWorkspace:{directoryAccess:{
    getSnapshot:()=>({allowed:true,generation:1,ownerKey:'owner'})}}},readHostIdentity:async()=>({value:owner}),
    AbortSignal,console:{info(){}},performance,generationLifetime:new AbortController(),worksLifetime:new AbortController(),
    serviceEpoch:1,disposed:false,pendingOperations,responseTraces:new WeakMap(),serviceIdentity:x=>x,
    productionText:x=>typeof x==='string'&&!!x,productionObject:x=>x!==null&&typeof x==='object',productionSha:x=>/^[0-9a-f]{64}$/.test(x),
    canonical:JSON.stringify,crypto:{randomUUID:()=> 'new-id'}});
  return {submit,calls};
}

test('checking the recorded ID only reconciles that operation',async()=>{
  const {submit,calls}=card([history('old',8,'PROCESSING')]);
  await submit({...original,operationId:'old'});
  assert.deepEqual([calls[0].operationId,calls[0].recoveryOnly],['old',true]);
});
test('explicit rebuild after confirmed cancellation may start once and then reuses the new completion',async()=>{
  const old=history('old',8,'FAILED','RENDER_CANCELLED'),rows=[old];
  const {submit,calls}=card(rows);
  await submit(original);assert.equal(calls[0].operationId,'new-id');
  rows.push(history('new-id',9,'COMPLETED'));
  await submit(original);assert.equal(calls[1].operationId,'new-id');
  await submit({...original,operationId:'old'});assert.equal(calls[2].operationId,'old');assert.equal(calls[2].recoveryOnly,true);
});
test('a running, completed, or otherwise failed request retains its original identity',async()=>{
  for(const status of ['PROCESSING','COMPLETED','FAILED']) {
    const {submit,calls}=card([history('old',8,status)]);
    await submit(original);assert.equal(calls[0].operationId,'old');
  }
});
