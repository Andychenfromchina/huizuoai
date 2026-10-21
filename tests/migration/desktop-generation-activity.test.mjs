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

