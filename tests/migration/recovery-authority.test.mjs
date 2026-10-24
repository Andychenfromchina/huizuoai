import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {readFile} from 'node:fs/promises';
// Exercise the canonical method, not the installed or bundled candidate.
const source = await readFile(new URL('../../core/packages/settings/video-settings/src/engine.ts', import.meta.url), 'utf8');
const start = source.indexOf('  private async recoverPublication(');
const end = source.indexOf('\n  private async renderInternal(', start);
assert.ok(start >= 0 && end > start);
const compiled = stripTypeScriptTypes('class Harness {' + source.slice(start, end) + '\n}');
const Harness = vm.runInNewContext('(' + compiled + ')', {
  boundedJson: x => x, styleSha256: () => 'event', taskKey: () => 'task',
  fail: code => { throw Object.assign(Error(code), {code}); },
});
const method = Harness.prototype.recoverPublication;
function fixture(mode='normal'){
 const state={stage:'start',checks:[],retained:false,ingested:0,updated:0,inputChecks:[],revoked:false,bytesChanged:false};
 const reservation={workId:'w',version:3,operationId:'original',reservationId:'reservation',receipt:null};
 const input={mode:'final',snapshot:{ownerKey:'owner',workId:'w',operationId:'original',reservationId:'reservation',sessionId:'s',taskId:'t',version:3}};
 const id={ownerKey:'owner',captured:{},check(){if(state.revoked)throw Error('OWNER_CHANGED');}};
 const guard={check:id.check};const trusted={async assertCurrent(bytes=true){state.checks.push({stage:state.stage,bytes});if(state.revoked)throw Error('OWNER_CHANGED');if(bytes&&state.bytesChanged)throw Error('SOURCE_CHANGED');},async retainInputs(){state.retained=true;}};
 const host={async captureCommitAuthority(){return{id,guard};},owned:()=>({cwd:'/workspace'}),async inputAccess(i,x,c,editing,bytes){state.inputChecks.push(bytes);},async publicationReceipt(req,res,i,result,digest,asr,x,caller,access){await access(false);await access(true);return{receipt:{ok:true},manifest:'manifest'};},bindings:{
 async recoverArtifactPublication(res,options){assert.equal(res,reservation);assert.equal(state.retained,true);state.stage='metadata';for(let i=0;i<8;i++){if(mode==='revoked'&&i===3)state.revoked=true;await options.assertCurrent();}state.stage='prepare';await options.prepare(input,{});state.stage='after-recovery';if(mode==='changed')state.bytesChanged=true;return{receipt:{ok:true},artifactPublication:{proof:'original'}};},
 async ingestExecution(event,captured,signal,caller,authority){assert.equal(authority,guard);authority.check();assert.equal(event.operationId,'original');state.ingested++;state.stage='after-ingest';}
 },store:{async update(owner,check,update){check();state.updated++;update({tasks:{task:{versions:[{...reservation,status:'FROZEN'}]}}});state.stage='after-store';}}};
 return{state,run:()=>method.call(host,{task:{sessionId:'s',taskId:'t'}},reservation,'digest',undefined,id,undefined,new AbortController().signal,trusted,async()=>id.check(),1)};
}
test('recovery checks authority between files without rehashing all source media each time',async()=>{const f=fixture();await f.run();assert.equal(f.state.ingested,1);assert.equal(f.state.updated,1);assert.deepEqual(f.state.inputChecks,[false,true]);assert.equal(f.state.checks.filter(x=>x.stage==='metadata').length,8);assert.ok(f.state.checks.filter(x=>x.stage==='metadata').every(x=>x.bytes===false));for(const stage of ['start','prepare','after-recovery','after-ingest','after-store'])assert.ok(f.state.checks.some(x=>x.stage===stage&&x.bytes===true),stage);});
test('revoked authority still stops during metadata reads',async()=>{const f=fixture('revoked');await assert.rejects(f.run(),/OWNER_CHANGED/);assert.equal(f.state.ingested,0);assert.equal(f.state.updated,0);});
test('source-byte changes before commit still prevent delivery',async()=>{const f=fixture('changed');await assert.rejects(f.run(),/SOURCE_CHANGED/);assert.equal(f.state.ingested,0);assert.equal(f.state.updated,0);});
