import test from 'node:test';
import assert from 'node:assert/strict';
import {mod, SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
import {readinessFixture} from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
import {createLoopGuard, NO_PROGRESS_WINDOW_MS} from '../../app/agent-host/lib/loop-guard.mjs';
import {sessionHandle} from '../../app/agent-host/lib/telemetry.mjs';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// Successor only: r1 tests/reports remain frozen. These cases are prepared;
// execution requires the sole product author's stable-source window.
const doubleCover = [
  {platform:'douyin',orientation:'vertical'},
  {platform:'douyin',orientation:'horizontal'},
];
const modelCopy={douyin:{title:'新素材片段',description:'保留当前测试素材的讲解与画面。'}};
for (const platforms of [undefined,['douyin'],['douyin','wechat_channels']]) {
  test('HF12 effective default cover targets: '+JSON.stringify(platforms), () => {
    const input = platforms ? {platforms} : {}, before = structuredClone(input);
    const expected = platforms?.includes('wechat_channels')
      ? [...doubleCover,{platform:'wechat_channels',orientation:'vertical'}] : doubleCover;
    assert.deepEqual(mod.settings.effectiveEditRequest(input).covers,expected);
    assert.deepEqual(input,before);
  });
}
for (const covers of [[],[doubleCover[0]],[doubleCover[1]],
  [{platform:'wechat_channels',orientation:'vertical'},doubleCover[1]]]) {
  test('HF12 explicit covers survive unchanged: '+JSON.stringify(covers), () => {
    const input = {platforms:['douyin'],covers:structuredClone(covers)},before=structuredClone(input);
    assert.deepEqual(mod.settings.effectiveEditRequest(input).covers,covers);
    assert.deepEqual(input,before);
  });
}
test('HF12 subtitle-only and original previous-cover selection retain their existing exclusions', () => {
  assert.deepEqual(mod.settings.effectiveEditRequest({subtitleOnly:true,platforms:['douyin']}).covers,[]);
  const previous = [{platform:'wechat_channels',orientation:'vertical'}];
  assert.deepEqual(mod.settings.effectiveEditRequest({},previous).covers,previous);
});
for (const explicit of [false,true]) test('HF12 actual produce_video consumes '+(explicit?'explicit single cover':'both default covers'),async t => {
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const f=readinessFixture(t,{pause:'preserve',text:'剪辑新素材并准备抖音封面'});
  const source=f.pin('new-source.mp4','ordinary inert new-flow fixture');
  const args={source:source.path,title:'新素材',coverSubtitle:'原素材摘要',coverFrameSeconds:0,
    subtitles:false,platforms:['douyin'],platformCopy:structuredClone(modelCopy),...(explicit?{covers:[doubleCover[0]]}:{})};
  const before=structuredClone(args),result=await f.host.produce(args);
  assert.ok(f.world.lastRender,JSON.stringify(result));
  assert.deepEqual(f.world.lastRender.targets.filter(x=>x.kind==='cover'),
    (explicit?[doubleCover[0]]:doubleCover).map(x=>({kind:'cover',...x})));
  assert.deepEqual(args,before);
  assert.equal(f.world.executed??0,0,'no provider generation');
  assert.equal(f.host.hostCalls('platform_publish_execute').length,0,'cover selection is not publishing');
});

const observe=(g,key,progress=[])=>g.observeTask('s',{key,progress});
const continueHuman=(g,key,messageId='new-human')=>g.humanMessage('s',{key,messageId,originMessageId:'original-human'});
function guard() {
  let time=1000;
  return {g:createLoopGuard({now:()=>time}),advance(ms=NO_PROGRESS_WINDOW_MS){time+=ms;}};
}
test('HF17 a trusted current-task human continuation clears only idle expiry',()=>{
  const {g,advance}=guard();observe(g,'current');advance();
  assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
  continueHuman(g,'current');
  assert.equal(g.check('s','produce_video',{}),null);
  advance(NO_PROGRESS_WINDOW_MS-1);assert.equal(g.check('s','produce_video',{}),null);
  advance(1);assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
});
test('HF17 a current-task continuation cannot revive another task or session',()=>{
  const {g,advance}=guard();observe(g,'old');g.observeTask('other',{key:'other'});advance();
  assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
  observe(g,'current');advance();assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
  continueHuman(g,'current');assert.equal(g.check('s','produce_video',{}),null);
  observe(g,'old');assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
  assert.equal(g.check('other','produce_video',{})?.code,'TASK_NO_PROGRESS');
});
for (const state of ['stopped','steps','failures','unknown']) test('HF17 human continuation preserves '+state,()=>{
  const {g,advance}=guard();observe(g,'original');
  if(state==='stopped')g.stop('s');
  if(state==='steps')for(let i=0;i<61;i++)g.step('s');
  if(state==='failures'||state==='unknown')for(let i=0;i<3;i++)
    g.record('s','publish',{originalRequestId:'original-request'},state==='unknown'?'PUBLISH_UNKNOWN':'UPLOAD_FAILED');
  advance();g.check('s','publish',{});continueHuman(g,'original');
  assert.equal(g.check('s','publish',{originalRequestId:'original-request'})?.code,
    state==='stopped'?'TASK_STOPPED':state==='steps'?'TASK_NO_PROGRESS':'LOOP_STOPPED');
  assert.equal(g.check('s','task_status',{originalRequestId:'original-request'}),null,
    'original read is still available; no release, refund, replacement or new request is inferred');
});
test('HF17 unbound human notification cannot reset retained task idle state',()=>{
  const {g,advance}=guard();observe(g,'original');advance();g.clearTask('s');g.humanMessage('s');
  observe(g,'original');assert.equal(g.check('s','produce_video',{})?.code,'TASK_NO_PROGRESS');
});

for(const kind of ['replayed-human','runtime-context','tool','model','new-journal-human']) {
  test('HF17 actual Host pre-step '+(kind==='new-journal-human'?'accepts only a new journal human continuation':'does not treat '+kind+' as a new trusted human continuation'),async t=>{
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const f=readinessFixture(t,{pause:'preserve',text:'帮我剪辑这个视频'});
    f.host.ctx.emit=()=>{};
    mod.index.apply(f.host.ctx,{userData:f.host.userData,workspace:f.cwd,
      writeFile:async(path,text)=>{(f.world.written??=[]).push({path,text});},readFile:()=> '{}',telemetry:{enabled:false},diagnostics:'off'});
    // Use the actual Host registration and its own opaque record handle. The
    // older helper's fixed SID belongs to its separate pipeline-only facility.
    const readRecord=()=>JSON.parse(readFileSync(join(f.host.userData,'agent-host/task-records',sessionHandle(SESSION)+'.json'),'utf8'));
    const source=f.pin('guard-source.mp4','ordinary inert fixture');
    const prepared=await f.host.produce({source:source.path,title:'当前任务',subtitles:false,covers:[],platformCopy:structuredClone(modelCopy)});
    assert.ok(f.world.lastRender,'normal pipeline must have captured its actual task snapshot: '+JSON.stringify(prepared));
    const pre=f.world.handlers['agent/pre-step'].at(-1),session=f.host.ctx.sessions.get(SESSION),agent={session};
    const original=session.snapshotEvents().find(e=>e.type==='user/message').data;
    const next=async()=>({kind:'continue'});
    assert.equal((await pre({agent,step:1,messages:[original]},next)).kind,'continue');
    t.mock.timers.tick(NO_PROGRESS_WINDOW_MS+1);
    assert.equal((await pre({agent,step:2,messages:[]},next)).kind,'reject');
    let message=kind==='replayed-human'?original:{...original,id:'untrusted-new-id',
      role:kind==='model'?'assistant':'user',source:{kind}};
    if(kind==='new-journal-human'){
      f.host.human('继续');
      message=session.snapshotEvents().filter(e=>e.type==='user/message').at(-1).data;
    }
    const before=readRecord(),calls=f.world.calls.length;
    assert.equal((await pre({agent,step:1,messages:[message]},next)).kind,kind==='new-journal-human'?'continue':'reject');
    assert.deepEqual(readRecord(),before,'replayed/model context must not rewrite the original request state');
    assert.equal(f.world.calls.length,calls);
    if(kind==='new-journal-human'){
      t.mock.timers.tick(NO_PROGRESS_WINDOW_MS+1);
      assert.equal((await pre({agent,step:1,messages:[message]},next)).kind,'reject','replaying that accepted continuation cannot renew idle again');
    }
  });
}
