import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {mod,createWorld,createHost,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
const root=process.env.R34_TREE??fileURLToPath(new URL('../../',import.meta.url));
const native=JSON.parse(readFileSync(resolve(root,'tests/migration/fixtures/native-generation-next-video-20261115.json'),'utf8'));
const args=JSON.parse(native.calls[0].call.arguments),text=native.human.data.content[0].text;
function fixture(t,request=text){
 const world=createWorld();world.roles=[world.roles[0],{...structuredClone(world.roles[0]),id:'role-sufei',name:'苏菲'}];
 const host=createHost(mod,world,{text:request});t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const session=host.ctx.sessions.get(SESSION),events=session.snapshotEvents();
 events.splice(0,events.length,structuredClone(native.turnStart),structuredClone(native.human));
 events[1].data.content=[{type:'text',text:request}];
 const human=s=>{const seq=events.at(-1).seq+1;events.push({type:'turn/start',seq,time:seq*1000,data:{turn:seq}},
  {type:'user/message',seq:seq+1,time:seq*1000,data:{id:'human-'+seq,role:'user',source:{kind:'user'},content:[{type:'text',text:s}]}});};
 return {world,host,events,human};
}
test('native next-video request reaches generation once and duplicate calls do not submit again',async t=>{
 const f=fixture(t);assert.deepEqual(f.events[1].data,native.human.data);
 const result=await f.host.call('seedance_generate',args);
 assert.notEqual(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.world.prepares,1,JSON.stringify(result));assert.equal(f.world.executed,1);
 await f.host.call('seedance_generate',args);assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);
 f.human('继续原任务');await f.host.call('seedance_generate',args);
 assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);assert.equal(f.world.published??0,0);
});
for(const row of native.calls.slice(1))test('native quote arguments keep a read-only execution boundary seq '+row.seq,async t=>{
 const f=fixture(t),result=await f.host.call('seedance_generate',JSON.parse(row.call.arguments));
 assert.notEqual(result.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(result));
 assert.equal(f.world.prepares,1,JSON.stringify(result));assert.equal(f.world.executed??0,0);assert.equal(f.world.published??0,0);
});
for(const request of [
 '继续生成大陈和助理苏菲15秒的下一条竖版视频，要求电影级别的故事情节和对话台词',
 '接着制作下一段15秒竖版视频，要求电影级别的故事情节',
 '生成大陈和助理苏菲15秒的竖版视频，要求电影级别的故事情节和对话台词',
])test('explicit new audiovisual command uses existing generation reader: '+request,async t=>{
 const f=fixture(t,request),r=await f.host.call('seedance_generate',args);
 assert.equal(f.world.executed,1,JSON.stringify(r));
});
for(const request of [
 '继续修改上一条视频','继续原任务','接着生成','只查询原订单','接着生成原来那条15秒视频',
 '不要接着生成下一条15秒竖版视频','如果我确认，再接着生成下一条15秒竖版视频','接着生成下一条15秒竖版视频可以吗？',
 '只讨论这个需求：接着生成下一条15秒竖版视频',
 '> 接着生成下一条15秒竖版视频',
 '标题：“接着生成下一条15秒竖版视频”',
 '接着生成《下一条》15秒竖版视频','接着生成上一条视频，标题用下一条',
 '```text\n接着生成下一条15秒竖版视频\n```',
 '继续原任务，不要重复提交供应商订单',
])test('new generation remains unstarted for restricted source: '+request,async t=>{
 const f=fixture(t,request),r=await f.host.call('seedance_generate',args);
 const plain=['继续原任务','接着生成','继续修改上一条视频','接着生成原来那条15秒视频',
  '接着生成《下一条》15秒竖版视频','接着生成上一条视频，标题用下一条'].includes(request);
 assert.equal(r.error?.code,plain?'RESUME_NO_TASK':'PIPELINE_SOURCE_MISMATCH',JSON.stringify(r));assert.equal(r.error.field,plain?'continue':'prompt');
 assert.equal(r.error.execution.state,'NOT_STARTED');assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
});
for(const source of [{kind:'tool',callId:'forged'},{kind:'model'},{kind:'runtime-context'}])test('nonhuman source cannot authorize generation '+source.kind,async t=>{
 const f=fixture(t);f.events[1].data.source=source;const r=await f.host.call('seedance_generate',args);
 assert.ok(r.error,JSON.stringify(r));assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
});

for(const request of [
 '引用原话：“接着生成下一条15秒竖版视频”。',
 '他说：“接着生成下一条15秒竖版视频”。',
 '下面是标题：生成下一条15秒竖版视频',
 '仅作讨论，是否生成由我另行决定。',
])test('reported material cannot start generation '+request,async t=>{
 const f=fixture(t,request), r=await f.host.call('seedance_generate',args);
 assert.equal(f.world.prepares??0,0,JSON.stringify(r));assert.equal(f.world.executed??0,0);
});
for(const request of [
 '> 原话：接着生成下一条视频\n请生成大陈和苏菲的15秒竖版视频。',
 '标题：“下一条”。请生成大陈和苏菲的15秒竖版视频。',
 '```text\n接着生成旧视频\n```\n请生成大陈和苏菲的15秒竖版视频。',
 '请生成15秒的竖版视频。对白：“不要下单，只讨论这个需求。”',
])test('an independent human generation instruction survives quoted material '+request,async t=>{
 const f=fixture(t,request);await f.host.call('seedance_generate',args);await f.host.call('seedance_generate',args);
 assert.equal(f.world.executed,1);assert.equal(f.world.prepares,1);
});
test('previous work reads the original job even when the model supplies a different prompt',async t=>{
 const f=fixture(t);
 f.world.status={schemaVersion:1,durableJobId:'job-1',revision:3,phase:'GENERATING',code:null,updatedAt:'2026-11-19T00:00:00.000Z',elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:true,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
 await f.host.call('seedance_generate',args);
 const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='seedance');
 assert.equal(p.data.durableJobId,'job-1');assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);
 const before=f.world.calls.length;
 f.human('接着生成原来那条15秒视频');
 const r=await f.host.call('seedance_generate',{...args,prompt:'另一个内容'});
 const after=f.world.calls.slice(before).filter(c=>c.host);
 t.diagnostic(JSON.stringify({originalPipeline:p.id, jobId:p.data.durableJobId, reads:after.filter(c=>c.name==='ark_generation_status').map(c=>c.args.jobId), prepares:f.world.prepares, executed:f.world.executed}));
 assert.deepEqual(after.filter(c=>c.name==='ark_generation_status').map(c=>c.args.jobId),[p.data.durableJobId]);
 assert.equal(r.error,undefined,JSON.stringify(r));assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);assert.equal(f.world.published??0,0);
 assert.equal(Object.values(f.host.readRecord().pipelines).filter(p=>p.kind==='seedance').length,1);
});
test('an original-work request with two open generations requires an explicit choice',async t=>{
 const f=fixture(t);
 await f.host.call('seedance_generate',args);
 f.human('生成一条新的15秒海边视频。');
 await f.host.call('seedance_generate',{...args,prompt:'海边的视频'});
 const open=Object.values(f.host.readRecord().pipelines).filter(p=>p.kind==='seedance');assert.equal(open.length,2);
 f.human('接着生成原来那条15秒视频');
 const before=f.world.calls.length;
 const r=await f.host.call('seedance_generate',args);
 assert.equal(r.error?.code,'RESUME_CHOICE_REQUIRED',JSON.stringify(r));
 assert.equal(r.candidates.length,2);
 const after=f.world.calls.slice(before).filter(c=>c.host);
 assert.equal(after.filter(c=>['ark_generation_status','ark_generation_prepare','ark_generation_execute'].includes(c.name)).length,0);
});
test('original jobId and jobPath use the existing read tools even with a quoted title',async t=>{
 const f=fixture(t);
 await f.host.call('seedance_generate',args);
 const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='seedance');assert.equal(p.data.durableJobId,'job-1');
 f.human('标题：“接着生成下一条15秒竖版视频”');
 const before=f.world.calls.length;
 await f.host.call('task_status',{jobId:p.data.durableJobId});
 await f.host.call('seedance_generate',{jobPath:p.data.jobPath});
 const after=f.world.calls.slice(before).filter(c=>c.host);
 assert.ok(after.some(c=>c.name==='ark_generation_status'&&c.args.jobId===p.data.durableJobId));
 assert.ok(after.some(c=>c.name==='ark_generation_complete'&&c.args.jobPath===p.data.jobPath),JSON.stringify(after));
 assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);
});
test('a different current member cannot query the saved generation as the original',async t=>{
 const f=fixture(t);await f.host.call('seedance_generate',args);const before=f.world.calls.length;
 f.human('接着生成原来那条15秒视频');
 const session=f.host.ctx.sessions.get(SESSION);session.header.accountOwner={...session.header.accountOwner,memberId:'another-member'};
 const r=await f.host.call('seedance_generate',args);
 assert.equal(r.error?.code,'MEMBER_CHANGED',JSON.stringify(r));assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);
 assert.equal(f.world.calls.slice(before).filter(c=>c.host&&c.name==='ark_generation_status').length,0);
});
test('original generation respects the exact work and version on the selected card',async t=>{
 const f=fixture(t);await f.host.call('seedance_generate',args);const before=f.world.calls.length;
 f.human('生成上一条视频');f.events.at(-1).data.content.push({type:'text',text:'当前作品：another-work V2'});
 const r=await f.host.call('seedance_generate',args);
 assert.equal(r.error?.code,'RESUME_CHOICE_UNCLEAR',JSON.stringify(r));assert.equal(f.world.prepares,1);assert.equal(f.world.executed,1);
 assert.equal(f.world.calls.slice(before).filter(c=>c.host&&c.name==='ark_generation_status').length,0);
});
for(const request of ['用上一条视频的角色生成下一条15秒视频','接着生成上次的角色出演的下一条新视频','接着生成上一条视频的续集'])test('an explicit successor can refer to a previous work '+request,async t=>{
 const f=fixture(t,request);await f.host.call('seedance_generate',args);await f.host.call('seedance_generate',args);
 assert.equal(f.world.prepares??0,1);assert.equal(f.world.executed??0,1);
});
