import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { publishFixture } from './one-sentence-prd-t6-r1-publish-fixture.mjs';

const lib = process.env.HUIZUO_PUBLISH_LIB
  ? pathToFileURL(process.env.HUIZUO_PUBLISH_LIB + '/')
  : new URL('../../app/input/packages/dsh-platform-publish/lib/', import.meta.url);
const { createPublishFollowups } = await import(new URL('publish-followup.js', lib));
const { mountPublisher } = await import(new URL('index.js', lib));
const { createSessionNotifier } = await import(new URL('session-notify.js', lib));

async function history(t, filename, readResult) {
  const f = publishFixture(t, '查看历史回执');
  const agent = f.exec.agent, sid = agent.id;
  const hooks = new Map(), wakes = [], reads = [], timers = new Map();
  f.host.ctx.on = (name, fn) => { const list = hooks.get(name) ?? []; list.push(fn); hooks.set(name,list); return () => {}; };
  const live = f.host.ctx.agents.get(sid);
  live.followup = message => wakes.push(message);
  const notify = createSessionNotifier(f.host.ctx, {createUserMessage: message => message});
  const followups = createPublishFollowups({hostStateRoot:f.host.userData, delays:[0],
    clock:() => 10_000, notify, setTimer: fn => {timers.set(fn,fn);return fn;}, clearTimer:fn=>timers.delete(fn),
    readStatus: async input => {reads.push(input);return readResult ?? {inspection:{visible_result_status:'PUBLISHED_VERIFIED',final_publication_verified:true}};}});
  t.after(() => {followups.close();return followups.drain();});
  await mountPublisher(f.host.ctx, f.publisher, f.root ?? agent.session.header.cwd, async()=>{}, f.intentAuthority, {followups});
  const dir=join(f.host.userData,'publish-followups');
  let pending;
  if (filename) {
    pending=JSON.parse(await readFile(filename,'utf8'));
  } else {
    const rows=[];
    for(const platform of ['douyin','wechat_channels']) {
      const row=await followups.schedule({sessionId:sid,rootIntentId:'a'.repeat(64),platform,manifestPath:'work/manifest.json'});
      rows.push({...row, state:'ENDED', notified:false, checks:[{slot:0,at:'2026-11-27T13:07:54.144Z',outcome:'READ_UNCERTAIN'}]});
    }
    pending=rows;
  }
  await mkdir(dir,{recursive:true});
  for(const row of pending) await writeFile(join(dir,row.id+'.json'),JSON.stringify({...row,session_id:sid,notified:false}));
  timers.clear();
  return {f, sid, live, followups, wakes, reads, timers, pending, dir, open:async()=>{
    for(const hook of hooks.get('agent/created')??[])await hook({agent:live,signal:new AbortController().signal});
  }};
}

test('opening the original session repeatedly never dispatches a stored terminal receipt', async t => {
  const h=await history(t, process.env.HUIZUO_RECEIPT_FIXTURE);
  await h.open();await h.open();
  assert.equal(h.wakes.length,0);
  assert.equal(h.reads.length,0);
});

test('host restart and history presentation only read both undelivered receipts', async t => {
  const h=await history(t, process.env.HUIZUO_RECEIPT_FIXTURE);
  const bytes=()=>Promise.all(h.pending.map(r=>readFile(join(h.dir,r.id+'.json'),'utf8')));
  const before=await bytes();
  await h.followups.start();await h.followups.start();
  assert.equal(h.wakes.length,0);
  for(let i=0;i<2;i++) {
    const records=await h.followups.listReceipts(h.sid);
    assert.deepEqual(records.map(r=>r.id).sort(),h.pending.map(r=>r.id).sort());
    assert.ok(records.every(r=>r.outcome==='READ_UNCERTAIN'));
    assert.deepEqual(await h.followups.listReceipts('another-session'),[]);
  }
  assert.deepEqual(await bytes(),before);
  assert.equal(h.timers.size,0);
  assert.equal(h.reads.length,0);
});

test('a submitted result runs its due status check and delivers the new result once',async t=>{
  const h=await history(t);
  const [row]=await h.followups.scheduleFromResult({intent_id:'b'.repeat(64),results:{kuaishou:{submit_attempted:true}}},
    {sessionId:h.sid,manifestPath:'work/manifest.json'});
  await h.followups.start();
  await Promise.all([h.followups.runDue(row.id),h.followups.runDue(row.id)]);
  assert.equal(h.reads.length,1);
  assert.deepEqual(h.wakes.map(message=>message.source.followupId),[row.id]);
  assert.equal((await h.followups.load(row.id)).final_outcome,'PUBLISHED');
  await h.open();await h.followups.start();await h.followups.runDue(row.id);
  assert.equal(h.wakes.length,1);
  assert.equal(h.reads.length,1);
});

test('ended receipts from repeated jobs in one session are counted under their bound publication only', async t => {
  const h=await history(t);
  const root='b'.repeat(64);
  const [current]=await h.followups.scheduleFromResult({intent_id:root,results:{douyin:{submit_attempted:true},
    wechat_channels:{submit_attempted:true}}},{sessionId:h.sid,manifestPath:'next/manifest.json'});
  await h.followups.runDue(current.id);
  const rows=await h.followups.listReceipts(h.sid,[root]);
  assert.deepEqual(rows.filter(r=>r.current).map(r=>r.id),[current.id]);
  assert.deepEqual(rows.filter(r=>!r.current).map(r=>r.id).sort(),h.pending.map(r=>r.id).sort());
  assert.equal((await h.followups.listReceipts(h.sid,[])).filter(r=>r.current).length,0);
  assert.equal(h.reads.length,1);
});

test('a wake reads only its own recorded outcome under the current member, without refreshing',async t=>{
  const receiptSha256='f'.repeat(64),childIntentId='9'.repeat(64);
  const h=await history(t,undefined,{inspection:{visible_result_status:'PUBLISHED_VERIFIED',final_publication_verified:true},
    receipt:{sha256:receiptSha256}});
  const row=await h.followups.schedule({sessionId:h.sid,rootIntentId:'b'.repeat(64),childIntentId,
    platform:'douyin',manifestPath:'work/manifest.json'});
  await h.followups.runDue(row.id);
  const source=h.wakes[0].source;
  const events=h.live.session.snapshotEvents();
  const add=(type,data)=>events.push({seq:events.at(-1).seq+1,time:Date.now(),type,data});
  add('turn/end',{turn:1});add('turn/start',{turn:2});
  add('user/message',{role:'user',id:'notice',source,content:[{type:'text',text:'发布跟进'}]});
  const event=events.at(-1);
  const {apply}=await import('../../app/agent-host/lib/index.mjs');
  const hooks=new Map(),ctx=h.f.host.ctx;
  apply({agents:ctx.agents,sessions:ctx.sessions,get:name=>ctx.get(name),on:(name,fn)=>hooks.set(name,fn)}, {diagnostics:'off'});
  const read=(args={})=>ctx.tools.get('task_status').execute(args,h.f.exec);
  const dispatch=async(name,args={})=>{
    const exec={...h.f.exec,name,arguments:args};
    return hooks.get('tools/pre-execute')(exec,()=>hooks.get('tools/execute')(exec,()=>read(args)));
  };
  const before=await readFile(join(h.dir,row.id+'.json'));
  const got=await dispatch('task_status');
  assert.equal((await dispatch('task_status',{refresh:true})).kind,'deny');
  assert.equal((await dispatch('platform_publish_status_read',{manifestPath:'work/manifest.json'})).kind,'deny');
  assert.equal((await dispatch('publish')).kind,'deny');
  assert.equal(got.status,'RECORDED_FOLLOWUP',JSON.stringify(got));
  assert.equal(got.followup.followupId,row.id);
  assert.equal(got.followup.outcome,'PUBLISHED');
  assert.equal(got.followup.checkStartedAt,(await h.followups.load(row.id)).checks.at(-1).at);
  assert.equal(got.followup.childIntentId,childIntentId);
  assert.equal(got.followup.receiptSha256,receiptSha256);
  const unknown=h.pending[0];
  const saved=await h.followups.readNotice(h.sid,{kind:'publish-followup',followupId:unknown.id,
    rootIntentId:unknown.root_intent_id,childIntentId:null,platform:unknown.platform,state:'ENDED',
    outcome:'READ_UNCERTAIN',receiptSha256:null});
  assert.equal(saved.outcome,'READ_UNCERTAIN');
  assert.equal(saved.receiptSha256,null);
  assert.equal(got.pipelines,undefined);
  assert.equal((await read({refresh:true})).error.code,'TASK_EXECUTION_UNTRUSTED');
  for(const mismatch of [{followupId:'../other'},{rootIntentId:'c'.repeat(64)},{childIntentId:'d'.repeat(64)},
    {platform:'kuaishou'},{receiptSha256:'e'.repeat(64)},{outcome:'REJECTED'},{state:'ENDED'}]){
    event.data.source={...source,...mismatch};
    assert.equal((await read()).error.code,'TASK_EXECUTION_UNTRUSTED',JSON.stringify(mismatch));
  }
  event.data.source=source;
  await writeFile(join(h.dir,row.id+'.json'),JSON.stringify({...JSON.parse(before),session_id:'other'}));
  assert.equal((await read()).error.code,'TASK_EXECUTION_UNTRUSTED');
  await writeFile(join(h.dir,row.id+'.json'),before);
  const member=h.f.host.services.get('membershipSession');
  h.f.host.services.set('membershipSession',{captureBusinessSession:()=>({
    accountOwner:{...h.live.session.header.accountOwner,memberId:'other-member'},assertCurrent(){},
  })});
  const denied=await dispatch('task_status');
  assert.equal(denied.status,'NEEDS_ATTENTION');
  assert.match(denied.error.message,/SESSION_OWNER_MISMATCH/);
  h.f.host.services.set('membershipSession',member);
  h.f.world.memberChanged=true;
  assert.equal((await read()).status,'NEEDS_ATTENTION');
  h.f.world.memberChanged=false;
  assert.equal((await read()).status,'RECORDED_FOLLOWUP');
  assert.deepEqual(await readFile(join(h.dir,row.id+'.json')),before);
  assert.equal(h.reads.length,1);
  assert.equal(h.wakes.length,1);
  h.f.host.human('查看当前任务');
  assert.ok((await read()).pipelines);
});
