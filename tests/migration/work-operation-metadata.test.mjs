import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
const start=source.indexOf('        let operationId, pendingKey;');
const end=source.indexOf('        const result = await send(',start);
const original={action:'reviseSubtitle',workId:'work',version:2,replacements:[{wordIndex:0,text:'saved correction'}]};
const operation={operationId:'original-id',baseVersion:2,resultVersion:3,status:'PROCESSING',requestDigest:'a'.repeat(64),request:{...original,operationId:'original-id'}};
function resolveOperation(operations=[operation]) {
  let reads=0;
  const resolve=vm.runInNewContext('(async()=>{'+source.slice(start,end)+'\nreturn operationId;})',{
    request:original,restoring:true,requestedOperationId:'original-id',identity:{value:{ownerKey:'owner'}},
    pendingOperations:new Map(),canonical:JSON.stringify,productionObject:v=>v!==null&&typeof v==='object',
    productionText:v=>typeof v==='string'&&v.length>0,productionSha:v=>/^[a-f0-9]{64}$/.test(v),
    crypto:{randomUUID(){throw Error('Must not create a new operation');}},
    send:async request=>{reads++;assert.equal(request.projection,'basic','restoring a saved request must read metadata without hashing unrelated media or loading proofreading');
      return {action:'detail',work:{workId:'work',selectedVersion:2,identities:{workOperations:operations},versions:[{version:2,status:'COMPLETED'},{version:3,status:'PROCESSING'}]}};}
  });
  return {resolve,get reads(){return reads;}};
}
test('original-operation restore reads metadata only and retains the exact saved ID',async()=>{
  const r=resolveOperation();assert.equal(await r.resolve(),'original-id');assert.equal(r.reads,1);
});
test('metadata-only restore still rejects a different saved request',async()=>{
  const r=resolveOperation([{...operation,request:{...operation.request,replacements:[{wordIndex:0,text:'different'}]}}]);
  await assert.rejects(r.resolve(),/OPERATION_HISTORY_UNCERTAIN/);
});
