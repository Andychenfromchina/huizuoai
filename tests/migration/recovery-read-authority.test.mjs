import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const service=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const engine=readFileSync(new URL('../../core/packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const fail=code=>{throw Error(code);},json=structuredClone,digest=JSON.stringify;
const preparation=service.slice(service.indexOf('  async function asrPreparation('),service.indexOf('  async function lookupExecution('));
function preparationFixture(){
 let copies=0,reads=0,revoked=false;
 const task={sessionId:'s',taskId:'t'},record={ownerKey:'owner',task,cwd:'/work',operationId:'op',attempts:[]};
 const state={preparations:{[digest('op')]:record}},check=()=>{if(revoked)fail('MEMBER_CHANGED');};
 const auth={ownerKey:'owner',check,session:()=>({cwd:'/work'}),store:{
  async read(){copies++;return json(state);},async readAuthority(){reads++;return state;},update(){fail('UNEXPECTED_WRITE');}}};
 const run=vm.runInNewContext(preparation+'\nasrPreparation',{
  capture:()=>auth,shape(){},text:v=>typeof v==='string'&&!!v,object:v=>v&&typeof v==='object',
  json,digest,sameTask:(a,b)=>digest(a)===digest(b),preparationFields(){},structuredClone,fail,
 });
 return {read:()=>run({action:'read',task,operationId:'op'},{sessionId:'s'}),state,
  counts:()=>({copies,reads}),revoke:()=>{revoked=true;}};
}
test('ASR recovery reads clone only the selected result, leaving the full ledger shared',async()=>{
 const f=preparationFixture(),first=await f.read();first.cwd='/changed';
 assert.equal((await f.read()).cwd,'/work');assert.deepEqual(f.counts(),{copies:0,reads:2});
 f.revoke();await assert.rejects(f.read(),/MEMBER_CHANGED/);
});
test('ASR recovery reads reject a changed owner binding',async()=>{
 const f=preparationFixture();await f.read();f.state.preparations[digest('op')].ownerKey='other';
 await assert.rejects(f.read(),/ASR_PREPARATION_CONFLICT/);
});
const start=engine.indexOf('  private async checkAsrSelection('),end=engine.indexOf('  private async asrMigrationRequired(',start);
const Checker=vm.runInNewContext(stripTypeScriptTypes('class Checker {\n'+engine.slice(start,end)+'}\nChecker',{mode:'transform'}),{fail,canonicalJson:JSON.stringify});
test('ASR selection checks use current immutable settings and still reject grant revocation',async()=>{
 let copies=0,reads=0,granted=true;
 const checker=new Checker(),state=Object.freeze({});
 checker.owned=()=>({id:'s',cwd:'/work'});checker.bindings={};
 checker.draft=()=>{if(!granted)fail('DRAFT_NOT_OWNED');};
 checker.store={async read(){copies++;return state;},async readAuthority(){reads++;return state;}};
 const selection={request:{task:{sessionId:'s'},draftRefs:[{draftId:'d'}]},cwd:'/work',sourceBinding:{sessionId:'s'},selected:{}};
 const run=()=>checker.checkAsrSelection(selection,{ownerKey:'owner',check(){}},{sessionId:'s'},new AbortController().signal,false,false,false,true);
 await run();await run();assert.deepEqual({copies,reads},{copies:0,reads:2});
 granted=false;await assert.rejects(run(),/DRAFT_NOT_OWNED/);
});

const visualStart=engine.indexOf('  private async preparedSelectionContext('),visualEnd=engine.indexOf('  private async completeSelection(',visualStart);
const Visual=vm.runInNewContext(stripTypeScriptTypes('class Visual {\n'+engine.slice(visualStart,visualEnd)+'}\nVisual',{mode:'transform'}),{
 fail,canonicalJson:JSON.stringify,styleSha256:JSON.stringify,clone:structuredClone,boundedJson:structuredClone,
 safeText:v=>typeof v==='string'&&!!v,pinnedFile:async()=>{},
});
function visualFixture(mode){
 const instance=new Visual(),controller=new AbortController(),task={sessionId:'s',taskId:'t'};
 const source={kind:'video',path:'/source.mp4',sha256:'a'.repeat(64)},runtime={fixed:true};
 const selection={cwd:'/work',runtime,rendererIdentity:{fixed:true},request:{task,operationId:'op',selectionGoal:'original'},
  selected:{source,ingest:{workingSource:source,clock:{id:'clock',durationSeconds:12,frameRate:{numerator:24,denominator:1}}},editing:{speed:1,targetDuration:'smart'}}};
 const record={ownerKey:'owner',cwd:'/work',task,operationId:'op',currentAttemptId:'attempt',selection,intentDigest:JSON.stringify(selection),attempts:[{attemptId:'attempt'}]};
 let reads=0,ticks=0,member=true,cwd='/work',current=record;
 instance.owned=()=>({id:'s',cwd});instance.writerQuiescent=()=>true;instance.checkAsrSelection=async()=>{};
 instance.asrRecord=async()=>{reads++;return current;};instance.preparationView=()=>({speechEvidence:'UNKNOWN'});
 instance.bindings={runtime,capabilities:async()=>({rendererIdentity:selection.rendererIdentity}),async verifyIngest(_,options){
  await options.assertCurrent();
  for(let i=0;i<100;i++){
   ticks++;if(i===50){if(mode==='cancel')controller.abort(Error('CANCELLED'));if(mode==='member')member=false;if(mode==='cwd')cwd='/changed';}
   await (options.assertTick??options.assertCurrent)();
  }
  if(mode==='record')current={...record,currentAttemptId:'changed'};
  await options.assertCurrent();
 }};
 return {run:()=>instance.preparedSelectionContext(record,{ownerKey:'owner',check(){if(!member)fail('MEMBER_CHANGED');}},{sessionId:'s'},controller.signal),counts:()=>({reads,ticks})};
}
test('visual preparation verifies full record at pass boundaries without rereading it on every media chunk',async()=>{
 const f=visualFixture();assert.equal((await f.run()).basis,'VISUAL_FRAMES');
 assert.equal(f.counts().ticks,100);assert.ok(f.counts().reads<12,JSON.stringify(f.counts()));
});
test('visual preparation still rejects mid-stream cancellation or identity drift and changed final records',async()=>{
 for(const [mode,error] of [['cancel',/CANCELLED/],['member',/MEMBER_CHANGED/],['cwd',/SELECTION_PREPARATION_CHANGED/],['record',/SELECTION_PREPARATION_CHANGED/]]){
  const f=visualFixture(mode);await assert.rejects(f.run(),error);
 }
});
