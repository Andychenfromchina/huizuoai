import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(process.env.HISTORY_SERVICE_SOURCE??new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const start=source.indexOf('  async function all('),end=source.indexOf('  function reservation(',start);
function fixture({revoke=false,batch=true}={}){
  let time=0,valid=true,reads=0;
  const cache=new Map(),headers=Array.from({length:81},(_,i)=>({id:String(i),cwd:'/workspace',accountOwner:'owner'}));
  // A changed early source followed by unchanged cached sources reproduces starvation.
  for(let i=0;i<7;i++)cache.set(String(i),{header:headers[i],rows:[],inheritedEventCount:0});
  const reader={async observeSessionVersions(){time+=1600;return headers.map(header=>({header,unchanged:header.id!=='0'&&cache.has(header.id)}));}};
  if(!batch){delete reader.observeSessionVersions;reader.listSessions=async()=>{time+=1600;return headers;};}
  const projection={versions:()=>new Map(),retain(){},has:id=>cache.has(id),capacityExceeded:()=>false,
    readCached(id,{sourceVersion}){return sourceVersion.unchanged?cache.get(id):undefined;},
    async read(_,id,{check}){time+=800;reads++;if(revoke)valid=false;check();const value={header:headers[Number(id)],rows:[],inheritedEventCount:0};cache.set(id,value);return value;}};
  const auth={ownerKey:'owner',ownerEpoch:'epoch',bindings:{},captured:{accountOwner:'owner'},
    check(){if(!valid)throw Error('REVOKED');},store:{read:async()=>({works:{},revision:1})}};
  const run=vm.runInNewContext('let historyScope;'+source.slice(start,end)+';()=>all(auth,{bounded:true})',{
    auth,query:()=>reader,serviceIdentity:v=>v,sessionQueryRegistration:undefined,sessionInstance:undefined,
    historyProjection:projection,performance:{now:()=>time},recordPerformance(){},sameOwner:(a,b)=>a===b,
    canonical:JSON.stringify,digest:JSON.stringify,fail:code=>{throw Error(code);}});
  return {run,cache,reads:()=>reads};
}
test('bounded history progresses beyond an expensive cached prefix and slow list metadata',async()=>{
  const f=fixture();let result;
  for(let i=0;i<90;i++){result=await f.run();if(result.history.state==='complete')break;}
  assert.equal(f.cache.size,81);assert.equal(result.history.state,'complete');
  assert.equal(result.history.indexedSessions,81);assert.ok(f.reads()<200);
});
test('history progress still stops on revoked authority',async()=>{
  const f=fixture({revoke:true});await assert.rejects(f.run(),/REVOKED/);
});
test('the current single-source revision API advances cold sessions and retains all revalidated rows',async()=>{
  const f=fixture({batch:false});let previous=0,result;
  for(let i=0;i<90;i++){
    result=await f.run();assert.ok(result.history.indexedSessions>=previous);previous=result.history.indexedSessions;
    if(result.history.state==='complete')break;
  }
  assert.equal(result.history.state,'complete');assert.equal(result.history.indexedSessions,81);
});
