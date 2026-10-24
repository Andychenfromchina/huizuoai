// Existing cumulative desktop activity tests against ordinary compiler outputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {installDesktopUpdateTaskControl} from '../../core/apps/desktop-host/lib/types/update-tasks.js';
import {installDesktopQuitInspection} from '../../core/apps/desktop-host/lib/types/quit-inspection.js';
const api={installDesktopUpdateTaskControl,installDesktopQuitInspection};
function fixture(activity) {
 let original={captureDelivery(){},hasActiveWork:activity},registration={value:original};
 const ctx={get:name=>name==='arkGenerationResume'?original:name==='agents'?{list:()=>[]}:name==='jobs'?{list:()=>[]}:undefined,
  reflect:{_getImpl:()=>registration},effect:()=>{},on:()=>{},waterfall:async()=>[]};
 return {ctx,change(){registration={value:original};},set(value){original=value;registration={value};}};
}
const cases=[
 ['Host-only active collector is included in both update and quit inspection',async()=>{
  const f=fixture(()=>true);assert.equal(await api.installDesktopUpdateTaskControl(f.ctx)('inspect'),true);
  assert.deepEqual(await api.installDesktopQuitInspection(f.ctx)(),{activeTasks:true,scheduledTasks:false});
 }],
 ['inactive collector permits existing idle result',async()=>{
  const f=fixture(()=>false);assert.equal(await api.installDesktopUpdateTaskControl(f.ctx)('lock'),false);
  assert.deepEqual(await api.installDesktopQuitInspection(f.ctx)(),{activeTasks:false,scheduledTasks:false});
 }],
 ['new durable service without activity consumer cannot be called idle',async()=>{
  const f=fixture(undefined);await assert.rejects(api.installDesktopUpdateTaskControl(f.ctx)('inspect'),/activity unavailable/);
  await assert.rejects(api.installDesktopQuitInspection(f.ctx)(),/activity unavailable/);
 }],
 ['replaced registration during activity read is rejected',async()=>{
  const f=fixture(()=>{f.change();return false;});await assert.rejects(api.installDesktopUpdateTaskControl(f.ctx)('inspect'),/activity changed/);
 }],
 ['async or nonboolean activity is not accepted as an idle proof',async()=>{
  for(const value of [Promise.resolve(false),0,null,undefined]) {
   const f=fixture(()=>value);await assert.rejects(api.installDesktopQuitInspection(f.ctx)(),/activity changed/);
  }
 }],
 ['quit rechecks collector activity after its final awaited session inspection',async()=>{
  let active=false;const f=fixture(()=>active),get=f.ctx.get;
  f.ctx.get=name=>name==='agents'?{list:()=>[{id:'original',status:'idle',inbox:{nextTurn:[],nextStep:[]}}]}:get(name);
  f.ctx.waterfall=async()=>{active=true;return [];};
  assert.equal((await api.installDesktopQuitInspection(f.ctx)()).activeTasks,true);
 }],
 ['quit service replacement across awaited inspection cannot report idle',async()=>{
  const f=fixture(()=>false),get=f.ctx.get;
  f.ctx.get=name=>name==='agents'?{list:()=>[{id:'original',status:'idle',inbox:{nextTurn:[],nextStep:[]}}]}:get(name);
  f.ctx.waterfall=async()=>{f.change();return [];};
  await assert.rejects(api.installDesktopQuitInspection(f.ctx)(),/activity changed/);
 }],
 ['missing required durable service cannot prove idle in the cumulative profile',async()=>{
  const f=fixture(()=>false);f.set(undefined);
  await assert.rejects(api.installDesktopUpdateTaskControl(f.ctx)('inspect'),/activity unavailable/);
  await assert.rejects(api.installDesktopQuitInspection(f.ctx)(),/activity unavailable/);
 }],
 ['active service without captureDelivery is still counted by the activity contract',async()=>{
  const f=fixture(()=>false);f.set({hasActiveWork:()=>true});
  assert.equal(await api.installDesktopUpdateTaskControl(f.ctx)('inspect'),true);
  assert.equal((await api.installDesktopQuitInspection(f.ctx)()).activeTasks,true);
 }],
 ['present service without either API cannot prove idle',async()=>{
  const f=fixture(()=>false);f.set({});
  await assert.rejects(api.installDesktopUpdateTaskControl(f.ctx)('lock'),/activity unavailable/);
  await assert.rejects(api.installDesktopQuitInspection(f.ctx)(),/activity unavailable/);
 }]
];
if(process.argv.includes('--list'))console.log(cases.map(([name])=>name).join('\n'));
else for(const [name,run]of cases)test(name,run);


// UR06: same update admission owns automatic original-run selection and dispatch.
const deferred=()=>Promise.withResolvers();
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function resumeFixture(run,options) {
 const f=fixture(()=>false),events=new Map(),cleanups=[],service={resumeOriginalRuns:run};
 let current=service,registration={value:service};const get=f.ctx.get,reflect=f.ctx.reflect._getImpl;
 Object.assign(f.ctx,{get:name=>name==='videoSettingsBindings'?current:get(name),
  reflect:{_getImpl:name=>name==='videoSettingsBindings'?registration:reflect(name)},
  on(name,fn){events.set(name,fn);return ()=>events.delete(name);},effect(fn){cleanups.push(fn());},logger:{warn(){}}});
 const control=api.installDesktopUpdateTaskControl(f.ctx,options);
 return {control,events,replace(value){current=value;registration=value?{value}:undefined;},
  async dispose(){await Promise.all(cleanups.map(fn=>fn?.()));}};
}

test('UR06 lock during selection drains it and prevents a later job from registering',async()=>{
 const entered=deferred(),release=deferred();let jobs=0;
 const f=resumeFixture(async options=>{entered.resolve();await release.promise;options.assertCurrent();jobs++;});
 const resume=f.control.resumeOriginalRuns('normal-ready');await entered.promise;
 const lock=f.control('lock');let drained=false;void lock.then(()=>{drained=true;});
 await turn();assert.equal(drained,false);release.resolve();
 await assert.rejects(resume,/admission changed/);assert.equal(await lock,false);assert.equal(jobs,0);
 await assert.rejects(Promise.resolve().then(()=>f.control.resumeOriginalRuns('invalid')),/cause/);
});
test('UR06 locked wake is retained once and unlock uses the same original-run service',async()=>{
 const causes=[];const f=resumeFixture(async options=>{options.assertCurrent();causes.push(options.cause);});
 await f.control('lock');await f.control.resumeOriginalRuns('wake');await f.control.resumeOriginalRuns('wake');
 assert.deepEqual(causes,[]);await f.control('unlock');await turn();assert.deepEqual(causes,['wake']);
 await f.dispose();
});
test('UR06 concurrent ready member wake is serialized and bounded to one trailing observation',async()=>{
 const entered=deferred(),release=deferred();let current=0,maximum=0,calls=0;
 const f=resumeFixture(async options=>{current++;maximum=Math.max(maximum,current);calls++;options.assertCurrent();
  if(calls===1){entered.resolve();await release.promise;}options.assertCurrent();current--;});
 const first=f.control.resumeOriginalRuns('normal-ready');await entered.promise;
 const second=f.control.resumeOriginalRuns('wake');f.events.get('membership-session/display-updated')({revision:2});
 release.resolve();await Promise.all([first,second]);assert.equal(calls,2);assert.equal(maximum,1);await f.dispose();
});
test('UR06 replaced service or disposal invalidates pre-dispatch authority and drains cancellation',async()=>{
 for(const mode of ['replace','dispose']){
  const entered=deferred(),release=deferred();let dispatch=0,signal;
  const f=resumeFixture(async options=>{signal=options.signal;entered.resolve();await release.promise;options.assertCurrent();dispatch++;});
  const resume=f.control.resumeOriginalRuns('wake');await entered.promise;let disposed;
  if(mode==='replace')f.replace({resumeOriginalRuns:async()=>{}});else disposed=f.dispose();
  if(mode==='dispose')assert.equal(signal.aborted,true);release.resolve();
  await assert.rejects(resume);await disposed;assert.equal(dispatch,0);
 }
});
test('UR06 missing binding stays pending until its original service is registered',async()=>{
 const causes=[];const f=resumeFixture(async options=>causes.push(options.cause));f.replace(undefined);
 await f.control.resumeOriginalRuns('normal-ready');assert.deepEqual(causes,[]);
 f.replace({resumeOriginalRuns:async options=>{options.assertCurrent();causes.push(options.cause);}});
 f.events.get('internal/service')('videoSettingsBindings');await turn();assert.deepEqual(causes,['normal-ready']);await f.dispose();
});
test('UR06 a reentrant update lock at request admission prevents selection before its first await',async()=>{
 let dispatch=0;const f=resumeFixture(async options=>{options.assertCurrent();dispatch++;});
 const resume=f.control.resumeOriginalRuns('wake'),lock=f.control('lock');
 await assert.rejects(resume,/admission changed/);assert.equal(await lock,false);assert.equal(dispatch,0);await f.dispose();
});

// Ordinary compiled shell class, fake owned child only: never launch Electron or a Host.
import {registerHooks} from 'node:module';
const electronHook=registerHooks({resolve(specifier,context,next){
 return specifier==='electron'?{url:'data:text/javascript,export const dialog = {};',shortCircuit:true}:next(specifier,context);
}});
const {DesktopHostProcess}=await import('../../core/apps/desktop/lib/types/host-process.js');
electronHook.deregister();
function shellResumeFixture(){
 const host=new DesktopHostProcess('/fixture/node','/fixture/runtime','/fixture/profile');const sent=[];
 const child={connected:true,send(message,callback){sent.push(message);callback(null);}};
 host.child=child;host.readyChild=child;host.readyGeneration=1;
 return {host,child,sent,answer(state='queued'){const message=sent.at(-1);host.controlRequests.get(message.requestId).resolve({type:'original-runs-resume',requestId:message.requestId,state});}};
}
test('UR06 shell wake carries cause only through the original ready child and correlated request',async()=>{
 const f=shellResumeFixture();const pending=f.host.resumeOriginalRuns();
 assert.deepEqual(f.sent,[{type:'original-runs-resume',cause:'wake',requestId:1}]);f.answer();await pending;
 assert.equal(f.host.controlRequests.size,0);
});
test('UR06 shell refuses unready disconnected stopping or strict-local children without a request',async()=>{
 for(const mode of ['unready','disconnected','stopping','strict']){
  const f=shellResumeFixture();if(mode==='unready')f.host.readyChild=undefined;if(mode==='disconnected')f.child.connected=false;
  if(mode==='stopping')f.host.stopping=true;if(mode==='strict')f.host.strictLocalAcceptance=true;
  await assert.rejects(f.host.resumeOriginalRuns(),/original ready Host unavailable/);assert.equal(f.sent.length,0);
 }
});
test('UR06 shell rejects a changed child generation after an awaited wake receipt',async()=>{
 for(const mode of ['child','generation']){
  const f=shellResumeFixture(),pending=f.host.resumeOriginalRuns();
  if(mode==='child')f.host.child={connected:true};else f.host.readyGeneration++;
  f.answer();await assert.rejects(pending,/original ready Host unavailable/);assert.equal(f.host.controlRequests.size,0);
 }
});
test('UR06 shell queued acknowledgement is not a result and rejected admission remains a failure',async()=>{
 const f=shellResumeFixture(),pending=f.host.resumeOriginalRuns();f.answer('rejected');
 await assert.rejects(pending,/rejected/);assert.equal(f.host.controlRequests.size,0);
});

test('UR06 strict-local admission never queues business observation from member or wake events',async()=>{
 let calls=0;const f=resumeFixture(async()=>{calls++;},{resumeEnabled:false});
 f.events.get('membership-session/display-updated')({revision:1});f.events.get('internal/service')('membershipSession');
 await assert.rejects(f.control.resumeOriginalRuns('wake'),/disabled/);await turn();assert.equal(calls,0);await f.dispose();
});
test('UR06 shutdown authority change before context disposal rejects pending dispatch',async()=>{
 const entered=deferred(),release=deferred();let stopping=false,calls=0;
 const f=resumeFixture(async options=>{entered.resolve();await release.promise;options.assertCurrent();calls++;},
  {assertCurrent(){if(stopping)throw Error('Host is stopping');}});
 const pending=f.control.resumeOriginalRuns('wake');await entered.promise;stopping=true;release.resolve();
 await assert.rejects(pending,/Host is stopping/);assert.equal(calls,0);await f.dispose();
});
test('UR06 shared lock retains existing API drainage and refuses every new request',async()=>{
 const entered=deferred(),release=deferred();const f=resumeFixture(async()=>{}),handler=f.events.get('connection/request');
 const first=handler({}, {},async()=>{entered.resolve();await release.promise;});await entered.promise;
 const locked=f.control('lock');let status,end=false,extra=false;
 await handler({}, {writeHead(value){status=value;},end(){end=true;}},async()=>{extra=true;});
 assert.equal(status,503);assert.equal(end,true);assert.equal(extra,false);release.resolve();await first;assert.equal(await locked,false);await f.dispose();
});
