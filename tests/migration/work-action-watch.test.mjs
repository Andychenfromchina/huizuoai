import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
const start=source.indexOf('      const controller=new AbortController()',source.indexOf('if(EXECUTION_ACTIONS.includes(request.action))'));
const setup=source.slice(start,source.indexOf('\n      try {',start));
const finish=source.indexOf('      } finally {',start);
const cleanup=source.slice(finish+'      } finally {'.length,source.indexOf('\n',finish)).replace(/}\s*$/,'');

function watch() {
  let interval,subscriber,unwatched=false,cleared=false,denied=false,calls=0;
  const pending=[];
  const access={
    check(){if(denied)throw Error('REVOKED');},
    assertCurrent(){calls++;return new Promise((resolve,reject)=>pending.push({resolve,reject}));},
    subscribe(fn){subscriber=fn;return()=>{unwatched=true;};}
  };
  const state=vm.runInNewContext('(function(){'+setup+'\nreturn {controller,stop(){'+cleanup+'}};})()',{
    access,AbortController,setInterval(fn){interval=fn;return{unref(){}};},clearInterval(){cleared=true;}
  });
  return {state,pending,tick:()=>interval(),notify:()=>subscriber(),deny:()=>{denied=true;},
    get calls(){return calls;},get stopped(){return unwatched&&cleared;}};
}
const settle=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};

test('slow background authority checks never overlap or queue another full check',async()=>{
  const w=watch();w.tick();w.tick();w.notify();
  assert.equal(w.calls,1);
  w.pending[0].resolve();await settle();assert.equal(w.calls,1);
  w.tick();assert.equal(w.calls,2);
  w.pending[1].resolve();await settle();w.state.stop();
});
test('revocation is observed synchronously even while a full check is pending',()=>{
  const w=watch();w.tick();w.deny();w.notify();
  assert.equal(w.state.controller.signal.aborted,true);
  assert.equal(w.state.controller.signal.reason.message,'REVOKED');
  assert.equal(w.calls,1);w.pending[0].resolve();w.state.stop();
});
test('cleanup stops future callbacks and in-flight rejection still aborts',async()=>{
  const w=watch();w.tick();w.state.stop();w.tick();w.notify();
  assert.equal(w.stopped,true);assert.equal(w.calls,1);
  w.pending[0].reject(Error('SOURCE_CHANGED'));await settle();
  assert.equal(w.state.controller.signal.reason.message,'SOURCE_CHANGED');
});
