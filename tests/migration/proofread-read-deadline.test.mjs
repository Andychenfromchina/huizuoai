import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(process.env.WORK_CLIENT_SOURCE??new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
const start=source.indexOf('    const DETAIL_READ_TIMEOUT_MS'),end=source.indexOf('    // These projections',start);
const call=source.match(/const read=boundedRead\(controller.signal,[^;]+;'?/)[0].replace(/'$/,'');
function read(section) {
  const timers=[],controller=new AbortController();
  const value=vm.runInNewContext(source.slice(start,end)+'\n'+call+'\nread',{
    section,controller,AbortController,Promise,Error,setTimeout(fn,ms){const t={fn,ms};timers.push(t);return t;},clearTimeout(t){if(t)t.cleared=true;}
  });return {value,controller,timers};
}
test('proofreading permits cold ingest plus artifact verification; ordinary detail remains bounded at 45 seconds',()=>{
  for(const section of ['proofreading','readiness','progress','publishing']) {
    const r=read(section);assert.equal(r.timers[0].ms,section==='proofreading'?180000:45000);
  }
});
test('leaving proofreading aborts the read immediately and clears its timer without another request',async()=>{
  const r=read('proofreading');let finish;const pending=new Promise(resolve=>finish=resolve);
  const result=r.value.run(pending);r.controller.abort(Error('LEFT_VIEW'));
  await assert.rejects(result,/LEFT_VIEW/);assert.equal(r.value.signal.aborted,true);assert.equal(r.timers[0].cleared,true);finish('late');
});
test('deadline still ends a non-responsive proofreading read',async()=>{
  const r=read('proofreading'),result=r.value.run(new Promise(()=>{}));r.timers[0].fn();
  await assert.rejects(result,/DETAIL_READ_TIMEOUT/);assert.equal(r.value.signal.aborted,true);assert.equal(r.timers[0].cleared,true);
});
