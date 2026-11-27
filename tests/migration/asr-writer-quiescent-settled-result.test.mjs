/**
 * writerQuiescent in the video-settings engine: a settled worker result bound to its operation is terminal whether the
 * worker failed or transcribed, so a writer PID left by an earlier Host process cannot hold the preparation.
 * Evaluates the method text from engine.ts with Node's type stripping; no engine, store or media is involved.
 * Run: node --test tests/migration/asr-writer-quiescent-settled-result.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const engine=readFileSync(new URL('../../packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const begin=engine.indexOf('  private writerQuiescent('),end=engine.indexOf('  private async observePreparation(',begin);
assert.ok(begin>=0&&end>begin);
const method=stripTypeScriptTypes('function '+engine.slice(begin,end).trim().replace(/^private /,'').replace(/^writerQuiescent\(record: AsrPreparationRecord, id: Identity, renderController\?: AbortController\): boolean/,'writerQuiescent(record, id, renderController)'));
const canonicalJson=value=>JSON.stringify(value,(key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:1)):item);
const writerQuiescent=new Function('canonicalJson',method+'\nreturn writerQuiescent;')(canonicalJson);

// The preparation of work 202611220003 as the ledger holds it: transcribed, settled, not adopted, written by an earlier Host.
const binding={ownerKey:'owner',sessionId:'session-0003',taskId:'generation-0003',operationId:'generation-postprocess-0003'};
const LIVE_FOREIGN_PID=process.ppid,ABSENT_PID=0x3ffffe;
function preparation({status='TRANSCRIBED_NOT_QC',result={status,processSettled:true,binding:{...binding}},pid=LIVE_FOREIGN_PID}={}) {
  return {ownerKey:binding.ownerKey,task:{sessionId:binding.sessionId,taskId:binding.taskId},operationId:binding.operationId,currentAttemptId:'attempt-1',
    attempts:[{attemptId:'attempt-1',status,result,writer:{pid,instanceId:'earlier-host'}}]};
}
const host=(active)=>({bootId:'current-host',asrKey:()=>'key',asrOperations:new Map(active?[['key',active]]:[])});
const quiescent=(record,engineState=host(),controller)=>writerQuiescent.call(engineState,record,{},controller);

test('the probe process is alive and is not this process',()=>{
  assert.notEqual(LIVE_FOREIGN_PID,process.pid);assert.doesNotThrow(()=>process.kill(LIVE_FOREIGN_PID,0));
  assert.throws(()=>process.kill(ABSENT_PID,0),{code:'ESRCH'});
});
test('a settled transcription bound to this operation is quiescent although its old writer PID is alive elsewhere',()=>{
  assert.equal(quiescent(preparation()),true);
});
test('a settled failure keeps its existing treatment, and an absent writer PID is quiescent for any state',()=>{
  assert.equal(quiescent(preparation({status:'FAILED'})),true);
  assert.equal(quiescent(preparation({status:'PREPARING',result:undefined,pid:ABSENT_PID})),true);
});
for(const [name,record,state,controller] of [
  ['the result is bound to another operation',preparation({result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,binding:{...binding,operationId:'generation-postprocess-other'}}})],
  ['the result is bound to another member',preparation({result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,binding:{...binding,ownerKey:'other'}}})],
  ['the worker has not settled',preparation({result:{status:'TRANSCRIBED_NOT_QC',processSettled:false,binding:{...binding}}})],
  ['the result has no binding',preparation({result:{status:'TRANSCRIBED_NOT_QC',processSettled:true}})],
  ['the attempt is still preparing beside a transcribed result',preparation({status:'PREPARING',result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,binding:{...binding}}})],
  ['an unknown outcome',preparation({status:'UNKNOWN',result:{status:'UNKNOWN',processSettled:true,binding:{...binding}}})],
  ['an operation is active on this preparation',preparation(),host({controller:new AbortController()})],
  ['a render names a controller while nothing is registered',preparation(),host(),new AbortController()],
  ['no writer is recorded',{...preparation(),attempts:[{attemptId:'attempt-1',status:'TRANSCRIBED_NOT_QC',result:{status:'TRANSCRIBED_NOT_QC',processSettled:true,binding:{...binding}}}]}],
]) test(`not quiescent when ${name}`,()=>{
  assert.equal(quiescent(record,state,controller),false);
});
