import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as session from '../../core/packages/core/session/lib/index.js';
import * as query from '../../core/packages/session-query/session-query/lib/index.js';
import * as deque from '../../core/packages/util/deque/lib/index.js';
import * as protocol from '../../core/packages/typert/protocol/lib/index.js';
import * as llm from '../../core/packages/llm/llm/lib/index.js';
import {mountAgentLoopTestDependencies} from '../../core/packages/test-support/agent-loop-testkit/lib/index.js';
import {sourceModules,deferred} from './membership-login-task-recovery-r1-fixture.mjs';
const require=createRequire(new URL('../../core/packages/core/tools/lib/index.js',import.meta.url));
const {Context}=await import(require.resolve('@deepseek-ai/cordis'));
const actual=sourceModules({'@deepseek-ai/dsh-session':session,'@deepseek-ai/dsh-session-query':query,
 '@deepseek-ai/dsh-deque':deque,'@deepseek-ai/dsh-typert-protocol':protocol,'@deepseek-ai/dsh-llm':llm});
const {SessionHistoryController}=actual('core/packages/api/session-controller/src/history.ts');

async function fixture(t) {
 const ctx=new Context();t.after(()=>ctx.fiber.dispose());
 t.mock.method(globalThis,'fetch',()=>{throw Error('REAL_NETWORK_FORBIDDEN');});
 await mountAgentLoopTestDependencies(ctx);await ctx.plugin(query.default);
 // Only the existing Session service; no Agent/model, Host or profile is started.
 const original=ctx.sessions.create('fr03-history-original',{meta:{cwd:process.cwd()}});
 original.append('turn/start',{turn:1});
 const history=new SessionHistoryController(ctx,()=>{throw Error('LIVE_SESSION_MUST_NOT_PROMOTE');});
 const h={ctx,original,history,flushCalls:0,entered:deferred(),release:deferred(),reject:false,acknowledged:false};
 h.failure=Error('CONTROLLED_TERMINAL_FLUSH_REJECTION');
 ctx.on('session/flush',async current=>{
  assert.equal(current,original);if(!current.snapshotEvents().some(e=>e.type==='turn/end'))return;
  h.flushCalls++;h.entered.resolve();await h.release.promise;if(h.reject)throw h.failure;h.acknowledged=true;
 });
 h.open=()=>{const controller=new AbortController(),iterator=history.follow({address:{kind:'session',sessionId:original.id}},controller.signal)[Symbol.asyncIterator]();
  return {controller,iterator};};
 h.end=()=>original.append('turn/end',{turn:1,reason:{kind:'completed'}});
 return h;
}
const terminals=frame=>frame.type==='snapshot'?frame.records.filter(x=>x.type==='event'&&x.event.type==='turn/end'):
 frame.type==='event'&&frame.event.type==='turn/end'?[frame]:[];

for(const mode of ['live','snapshot'])for(const reject of [false,true])
 test('FR03 original history '+mode+' holds terminal until flush; reject='+reject,async t=>{
  const h=await fixture(t);h.reject=reject;if(mode==='snapshot')h.end();
  const {controller,iterator}=h.open();let pending;
  try{
   if(mode==='live'){
    const initial=await iterator.next();assert.equal(initial.value.type,'snapshot');assert.equal(terminals(initial.value).length,0);
    pending=iterator.next();h.end();
   }else pending=iterator.next();
   // Both outcomes are captured: rejection is consumed even if it wins before the barrier.
   const observed=pending.then(value=>({kind:'delivered',value}),error=>({kind:'rejected',error}));
   const first=await Promise.race([observed,h.entered.promise.then(()=>({kind:'flush'}))]);
   console.log('T5_FR03_HISTORY '+JSON.stringify({mode,reject,first:first.kind,flushCalls:h.flushCalls,
    deliveredTerminals:first.kind==='delivered'?terminals(first.value.value).length:0,acknowledged:h.acknowledged}));
   assert.equal(first.kind,'flush','original terminal must not reach UI before actual sessions.flush acknowledgement');
   assert.equal(h.acknowledged,false);h.release.resolve();
   if(reject){
    const failed=await observed;assert.equal(failed.kind,'rejected');assert.equal(h.acknowledged,false);
    h.reject=false;const again=h.open();
    try{
     const restored=await again.iterator.next();assert.equal(restored.value.type,'snapshot');
     assert.equal(terminals(restored.value).length,1);assert.equal(terminals(restored.value)[0].event.seq,h.original.snapshotEvents().at(-1).seq);
     assert.equal(h.acknowledged,true);
    }finally{again.controller.abort();await again.iterator.return();}
   }else{
    const delivered=await observed;assert.equal(delivered.kind,'delivered');assert.equal(h.acknowledged,true);
    assert.equal(terminals(delivered.value.value).length,1);
   }
   assert.equal(h.original.snapshotEvents().filter(e=>e.type==='turn/end').length,1);
  }finally{h.release.resolve();controller.abort();await pending?.catch(()=>{});await iterator.return();}
 });

test('FR03 history retains original subagent-address rejection before terminal exposure',async t=>{
 const h=await fixture(t);h.end();const controller=new AbortController();
 const iterator=h.history.follow({address:{kind:'subagent',parentSessionId:'other-original-parent',childSessionId:h.original.id}},controller.signal)[Symbol.asyncIterator]();
 try{await assert.rejects(iterator.next());assert.equal(h.flushCalls,0);}
 finally{controller.abort();await iterator.return();}
});
