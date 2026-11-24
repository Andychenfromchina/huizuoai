// G-A4 (PRD acceptance A4, 「生成请求与原订单」): explicit generation sentences and their synonyms pass on the first try,
// each independent request makes at most one paid order, and replays (a timed-out execute, a repeated call, a repeated
// success) read the original order and never create another. A member who asks for 「再生成一个不同版本」 gets a new,
// separate order.
//
// Offline on the fake Host: the paid boundary is the fake ark_generation_* tools; nothing reaches a provider. The
// provider-side retry rules (lost answers, 5xx, the task list) are R69 G-PAY's; this gate is the Host's admission and
// replay discipline.
//
// Owner: chat C (Host admission and recovery). Expected on 801b1202: partly GREEN (R69's single-dispatch rules hold);
// sentence variants are the open question (see RESULTS for the run).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readinessHost,hostCalls} from './lib/env.mjs';

const ARGS={characters:['大陈'],prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5};
// The fake Host with the real readiness service answering READY, and the offline preparation boundary of env.mjs (the
// Host's dialogue file and a pinned physical job), so a generation reaches the paid boundary exactly as on the app.
function host(t,text){
  const f=readinessHost(t,{text,mode:'ok'});
  return {h:f.host,world:f.world,paid:()=>hostCalls(f.world,'ark_generation_execute').length,prepared:()=>hostCalls(f.world,'ark_generation_prepare').length};
}
// The two explicit sentences of the PRD (without their publish clause) and everyday variants of the same intent.
const SENTENCES=['生成大陈和助理苏菲15秒的竖版短剧视频','用大陈生成一段15秒的短视频','帮我做一条大陈出镜的15秒视频','给大陈拍一个15秒的竖版小短剧','让大陈来一段15秒的产品介绍视频'];
for(const text of SENTENCES)test(`G-A4 first intent passes and makes one order: 「${text}」`,async t=>{
  const f=host(t,text+'，先不发布'),r=await f.h.call('seedance_generate',ARGS);
  assert.ok(!r?.error,JSON.stringify(r));
  assert.equal(f.prepared(),1);assert.equal(f.paid(),1);assert.equal(f.world.published??0,0);
});

test('G-A4 a repeated call after delivery reads the original order and creates nothing',async t=>{
  const f=host(t,'生成大陈的5秒视频，先不发布');
  await f.h.call('seedance_generate',ARGS);
  for(let i=0;i<2;i++){const r=await f.h.call('seedance_generate',ARGS);assert.ok(!r?.error,JSON.stringify(r));}
  assert.equal(f.prepared(),1);assert.equal(f.paid(),1);
});

test('G-A4 a timed-out execute is followed by a read of the original order, never a second execute',async t=>{
  const f=host(t,'生成大陈的5秒视频，先不发布');f.world.executeFails=['EXECUTE_TIMEOUT'];
  const first=await f.h.call('seedance_generate',ARGS);
  assert.ok(first?.error,'fixture: the execute answer was lost: '+JSON.stringify(first));
  assert.notEqual(first.error.retryable,true,'an uncertain paid step is not offered as a blind retry');
  const second=await f.h.call('seedance_generate',ARGS),reads=hostCalls(f.world,'ark_generation_status').length+hostCalls(f.world,'ark_generation_complete').length;
  assert.equal(f.paid(),1,'A4: at most one paid create per request: '+JSON.stringify(second));
  assert.ok(reads>=1,'A4: the original order was read');
});

// 「再生成一个不同版本」 after a delivered generation. The Host admits a new paid generation only when the shared intent
// reader (readArkTaskIntent, the platform's) reads the person's message as `generate` (same-task.mjs newTaskIntent). The
// fake Host's session cannot stand in for that reader, so this gate checks the Host's rule on both readings; the
// end-to-end case is live row L-A4 (b).
test('G-A4 「再生成一个不同版本」 is a new intent when the intent reader says generate, and never one when it does not',async()=>{
  const {newTaskIntent}=await import('../../../app/agent-host/lib/same-task.mjs');
  for(const text of ['再生成一个不同版本','再生成一个不同版本，换个开场']){
    assert.equal(newTaskIntent(text,{tool:'seedance_generate',readGenerationIntent:()=>({mode:'generate'})}),true,text);
    assert.equal(newTaskIntent(text,{tool:'seedance_generate',readGenerationIntent:()=>null}),false,text+': no paid order without the reader');
  }
  assert.equal(newTaskIntent('继续',{tool:'seedance_generate',readGenerationIntent:()=>({mode:'generate'})}),false,'「继续」 is never a new order');
});
