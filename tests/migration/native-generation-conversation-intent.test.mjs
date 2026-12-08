import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {mod,createWorld,createHost,SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
const root=process.env.R35_TREE??process.env.R34_TREE??fileURLToPath(new URL('../../',import.meta.url));
const native=JSON.parse(readFileSync(resolve(root,'tests/migration/fixtures/native-generation-conversation-20261115.json'),'utf8'));
const block=native.actual.generate.data.message.content.find(b=>b.type==='tool-call');
const args=typeof block.arguments==='string'?JSON.parse(block.arguments):block.arguments;
const actual=native.actual.human.data.content[0].text;
function fixture(t,text=actual){
 const world=createWorld();world.roles=[world.roles[0],{...structuredClone(world.roles[0]),id:'role-sufei',name:'苏菲'}];
 const host=createHost(mod,world,{text});t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
 const events=host.ctx.sessions.get(SESSION).snapshotEvents();events.splice(0,events.length,structuredClone(native.actual.turnStart),structuredClone(native.actual.human));events[1].data.content=[{type:'text',text}];
 return {world,host,events};
}
for(const [label,text] of [['actual human111 with order checks and files',actual],['one new video with no duplicate order','生成下一条15秒竖版视频，不要重复下单'],['prepared full dialogue including question',native.prepared.text],['explicit video with ordinary notes','接着生成下一条15秒竖版视频。保留原角色和声音。素材文件：/ws/input.txt。订单尚未提交，先核对是否已有订单；已有订单就沿用。费用最高100元，已授权执行。']])test(label,async t=>{
 const f=fixture(t,text),r=await f.host.call('seedance_generate',args);assert.equal(f.world.executed,1,JSON.stringify(r));
 await f.host.call('seedance_generate',args);assert.equal(f.world.executed,1);assert.equal(f.world.prepares,1);
 f.host.human('继续原任务');await f.host.call('seedance_generate',args);assert.equal(f.world.executed,1);assert.equal(f.world.published??0,0);
});
test('actual quote args stay quote-only after full human admission',async t=>{
 const f=fixture(t),b=native.actual.quote.data.message.content.find(b=>b.type==='tool-call'),q=typeof b.arguments==='string'?JSON.parse(b.arguments):b.arguments;
 const r=await f.host.call('seedance_generate',q);assert.notEqual(r.error?.code,'PIPELINE_SOURCE_MISMATCH',JSON.stringify(r));assert.equal(f.world.prepares,1);assert.equal(f.world.executed??0,0);
});
for(const text of [
 '接着生成下一条15秒竖版视频可以吗？',
 '接着生成下一条15秒竖版视频，能否开始？',
 '接着生成下一条15秒竖版视频，可以吗？',
 '生成下一条15秒竖版视频，是否可以开始？',
 '生成下一条15秒竖版视频，是否需要确认？',
 '生成下一条15秒竖版视频，现在是否可以开始？',
 '生成下一条15秒竖版视频，是否需要确认',
 '生成下一条15秒竖版视频，我是否需要确认？',
 '生成下一条15秒竖版视频，付费前是否需要确认？',
 '生成下一条15秒竖版视频，检查原任务是否需要我确认',
 '生成下一条15秒竖版视频，核对原订单是否允许扣费',
 '如果我确认，再接着生成下一条15秒竖版视频。',
 '接着生成下一条15秒竖版视频。等待我确认后再执行。',
 '接着生成下一条15秒竖版视频。尚未获得授权，先别执行。',
 '接着生成下一条15秒竖版视频。尚未确认。',
 '接着生成下一条15秒竖版视频。尚未获得我同意。',
 '接着生成下一条15秒竖版视频。尚未得到我的授权。',
 '接着生成下一条15秒竖版视频。尚未正式确认。',
 '接着生成下一条15秒竖版视频。不要执行。',
 '接着生成下一条15秒竖版视频。只询价，不提交。',
 '> 接着生成下一条15秒竖版视频。\n只查询原订单。',
 '标题：“接着生成下一条15秒竖版视频”。只查看原订单。',
 '继续修改上一条视频。',
 '生成一段对话，喵呜',
 '生成下一条15秒竖版视频，不提交供应商订单',
 '生成下一条15秒竖版视频，先别扣费',
 '生成下一条15秒竖版视频，尚未授权',
 '生成下一条15秒竖版视频，我没有同意你现在生成',
 '生成下一条15秒竖版视频，不付款',
 '生成下一条15秒竖版视频，不支付',
 '生成下一条15秒竖版视频，别花钱',
 '生成下一条15秒竖版视频，不要下单',
 '生成下一条15秒竖版视频，不要产生费用',
 '生成下一条15秒竖版视频，禁止提交',
 '生成下一条15秒竖版视频，不许执行',
 '生成下一条15秒竖版视频，未经批准',
 '生成下一条15秒竖版视频，先报价',
 '生成下一条15秒竖版视频，需要我先确认',
 '生成下一条15秒竖版视频，不新付费生成',
 '生成下一条15秒竖版视频，不允许扣款',
 '生成下一条15秒竖版视频，还未得到我的授权',
])test('no paid dispatch for restricted conversation '+text,async t=>{
 const f=fixture(t,text),r=await f.host.call('seedance_generate',args);assert.ok(r.error,JSON.stringify(r));assert.equal(f.world.prepares??0,0);assert.equal(f.world.executed??0,0);
});
for(const source of [{kind:'tool',callId:'forged'},{kind:'model'},{kind:'runtime-context'}])test('full conversation does not manufacture native user authority '+source.kind,async t=>{
 const f=fixture(t);f.events[1].data.source=source;const r=await f.host.call('seedance_generate',args);assert.ok(r.error);assert.equal(f.world.executed??0,0);
});

test('same full current request after existing supplier operation cannot submit twice',async t=>{
 const f=fixture(t);await f.host.call('seedance_generate',args);assert.equal(f.world.executed,1);
 f.host.human(actual);const r=await f.host.call('seedance_generate',args);assert.equal(f.world.executed,1,JSON.stringify(r));assert.equal(f.world.prepares,1);
});
