// G-A0 (PRD R1, acceptance A0): a new generation and a new edit always start. When the readiness check cannot finish
// (it throws, or it runs out of its 10 s budget), the start is refused honestly as 「就绪未核实」 with the real cause and
// elapsed time, the task record is saved, the session is not wedged, and the same request runs once readiness can
// finish. Stage timings never reach member text (R1.3 / B1).
//
// Owner of the behaviour: chat C (R1.1, R1.2: pipelines.mjs readinessGate, task-record.mjs syncTaskRuns; HF1-DIAG + HF2).
// RED on 801b1202: the refusal is TASK_RECORD_UNAVAILABLE (任务记录未能保存), retryable:false, every later call fails the
//   same way (task-record.mjs syncTaskRuns accepts a released snapshot only when readiness.status is 'BLOCKED').
// GREEN: every check below, for both pipelines, for a thrown and for a timed-out check.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readinessHost,pipelineOf,hostCalls} from './lib/env.mjs';
import {explainGaps} from './lib/r6.mjs';
import {contract} from './lib/contracts.mjs';

const UNVERIFIED=contract('readiness.unverifiedCode');
function refusedHonestly(first,f,kind){
  const e=first?.error,json=JSON.stringify(first);
  assert.notEqual(e?.code,'TASK_RECORD_UNAVAILABLE',`A0: the readiness refusal is masked as 任务记录未能保存: ${json}`);
  assert.equal(e?.code,UNVERIFIED,json);
  assert.equal(e.retryable,true,'R1.2: the original request may be retried');
  assert.match(e.message,/READINESS_(?:TIMEOUT|UNAVAILABLE)/,'R1.2: the refusal names the readiness cause');
  assert.match(e.message,/\d+(?:\.\d+)?\s*(?:ms|毫秒|秒)/u,'R1.2: the refusal states how long the check ran');
  const text=e.message+' '+(first.note??'')+' '+(e.hint??'');
  assert.doesNotMatch(text,/(?:fonts|media|generation|roles)(?:\.\w+)?@\d+/,'R1.3: stage timings are diagnostics, never member text');
  assert.deepEqual(explainGaps(e),[],'R6: the refusal explains itself');
  const rec=f.host.readRecord(),p=pipelineOf(rec,kind);
  assert.ok(p,'R1.1: the task record was saved with its pipeline');
  assert.match(String(p.data.readiness?.status),/^UNAVAILABLE:/,'the record keeps the real readiness outcome');
  assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);assert.equal(f.world.lastRender,undefined);
}

for(const mode of ['throw','hang'])test(`G-A0 generation: a readiness check that ${mode==='throw'?'fails':'runs out of time'} refuses honestly, keeps the record, and the same request then runs`,{timeout:40000},async t=>{
  const f=readinessHost(t,{text:'生成大陈和助理苏菲15秒的竖版短剧视频，先不发布',mode,failOn:[1]});
  const first=await f.generation();
  assert.equal(f.gate.misbehaved,1);
  if(mode==='hang')assert.ok(f.gate.durations[0]>=9900&&f.gate.durations[0]<=10600,`R1.3: the check ended at its 10 s bound (${f.gate.durations[0]} ms)`);
  refusedHonestly(first,f,'seedance');
  const second=await f.generation();
  assert.equal(f.world.prepares,1,'the same request runs once readiness can finish: '+JSON.stringify(second));
  assert.equal(f.world.executed,1,JSON.stringify(second));assert.equal(f.world.published??0,0);
  assert.ok(f.gate.durations.every(ms=>ms<=10600),JSON.stringify(f.gate.durations));
});

for(const mode of ['throw','hang'])test(`G-A0 edit: a readiness check that ${mode==='throw'?'fails':'runs out of time'} refuses honestly, keeps the record, and the same request then completes`,{timeout:40000},async t=>{
  // An edit checks readiness twice: the admission check (no snapshot) and the task check (with its requirements).
  const f=readinessHost(t,{text:'根据大陈人设，剪辑这个视频，不发布',mode,failOn:[2]});
  const first=await f.edit();
  assert.equal(f.gate.misbehaved,1);
  if(mode==='hang')assert.ok(f.gate.durations[1]>=9900&&f.gate.durations[1]<=10600,`R1.3: the check ended at its 10 s bound (${f.gate.durations[1]} ms)`);
  refusedHonestly(first,f,'produce');
  const second=await f.edit();
  assert.equal(second.status,'DONE','the same request completes once readiness can finish: '+JSON.stringify(second));
  assert.ok(f.world.lastRender);assert.equal(hostCalls(f.world,'platform_publish_direct').length,0);
  assert.ok(f.gate.durations.every(ms=>ms<=10600),JSON.stringify(f.gate.durations));
});

test('G-A0 kept: an ordinary BLOCKED readiness refusal still stops before any work, retryable, with its page',{timeout:20000},async t=>{
  const f=readinessHost(t,{text:'生成大陈的5秒视频，先不发布',mode:'ok',provider:{state:'blocked',code:'PROVIDER_NOT_CONFIGURED'}});
  const r=await f.generation(),json=JSON.stringify(r);
  assert.equal(r.error?.code,'PROVIDER_NOT_CONFIGURED',json);assert.equal(r.error.retryable,true,json);assert.equal(r.error.page,'models',json);
  const p=pipelineOf(f.host.readRecord(),'seedance');assert.equal(p.data.readiness.status,'BLOCKED');
  assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
});
