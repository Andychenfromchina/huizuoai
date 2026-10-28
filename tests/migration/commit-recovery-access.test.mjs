import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute,join} from 'node:path';

const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const capture=source.slice(source.indexOf('  function capture('),source.indexOf('  // Read-only access from'));
const lookup=source.slice(source.indexOf('  async function lookupExecution('),source.indexOf('  async function reserveExecution('));
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function fixture(){
 let cloneReads=0,metadataReads=0,fullReads=0,revoked=false,cwd='/workspace';
 const owner={memberId:'member',platformOrigin:'https://fixture.invalid'},task={sessionId:'s',taskId:'t'};
 const snapshot={task},version={version:3,kind:'make',operationId:'original',reservationId:'reservation',status:'PROCESSING',snapshot,requestDigest:digest(snapshot),identities:{renderRequestDigest:'a'.repeat(64)}};
 let state={operations:{[digest('original')]:{workId:'w',version:3}},works:{w:{workId:'w',task,cwd,grants:{s:{enabled:true,revision:1}},versions:[version]}}};
 const check=()=>{if(revoked)throw Error('MEMBER_CHANGED');};
 const bindings={root:'/settings',captureOwner:()=>({accountOwner:owner,ownerEpoch:'epoch',assertCurrent:check}),session:(id,includeTaskContext)=>{check();if(includeTaskContext===false)metadataReads++;else fullReads++;return{id,cwd,accountOwner:owner,currentTask:task};}};
 const run=vm.runInNewContext(capture+'\n'+lookup+'\nlookupExecution;',{
  signal:undefined,getBindings:()=>bindings,closed:false,digest,join,isAbsolute,structuredClone,
  shape(){},text:v=>typeof v==='string'&&!!v,object:v=>v&&typeof v==='object',HASH:/^[a-f0-9]{64}$/,
  sameOwner:(a,b)=>digest(a)===digest(b),sameTask:(a,b)=>digest(a)===digest(b),fail:code=>{throw Error(code);},
  authorize:(w,a)=>{a.check();if(!w.grants.s.enabled)throw Error('WORK_NOT_GRANTED');},executionWorkspace:w=>w.cwd,
  VideoWorkStore:class{async read(){cloneReads++;return structuredClone(state);}async readAuthority(){return state;}},
  makeAccess:auth=>({check:auth.check,assertCurrent:async()=>auth.check()}),
  reservation:(work,v)=>({workId:work.workId,version:v.version,operationId:v.operationId}),json:structuredClone,
 });
 return {run:()=>run({task,operationId:'original',renderRequestDigest:'a'.repeat(64)},{sessionId:'s'}),
  counts:()=>({cloneReads,metadataReads,fullReads}),mutate(fn){state=structuredClone(state);fn(state);},revoke(){revoked=true;},move(){cwd='/other';}};
}
test('original commit lookup uses current metadata and immutable ledger without cloning history',async()=>{
 const f=fixture(),v=await f.run();for(let i=0;i<5;i++)await v.assertCurrent();
 assert.equal(v.reservation.operationId,'original');assert.equal(f.counts().cloneReads,0);assert.equal(f.counts().fullReads,0);assert.ok(f.counts().metadataReads>5);
});
for(const change of ['owner','cwd','grant','operation','snapshot','failed'])test('original commit lookup retains live '+change+' rejection',async()=>{
 const f=fixture(),v=await f.run();
 if(change==='owner')f.revoke();else if(change==='cwd')f.move();else f.mutate(s=>{
  if(change==='grant')s.works.w.grants.s.enabled=false;
  if(change==='operation')s.operations[digest('original')].version=4;
  if(change==='snapshot')s.works.w.versions[0].snapshot.task.taskId='changed';
  if(change==='failed')s.works.w.versions[0].status='FAILED';
 });
 await assert.rejects(v.assertCurrent());
});
