import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, rmSync} from 'node:fs';
import {mod, createWorld, createHost, SESSION, SID, platform} from './one-sentence-prd-t6-r1-modules.mjs';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
const {isHumanPublishTask}=await platform('publish-consent.js');

const original = '把 20260804 文件夹的素材剪成竖屏视频，加字幕，发抖音';
const source = '/Users/andy/Documents/视频素材/20260804/DJI_20260803235635_0014_D.MP4';
const sourceFolder = '/Users/andy/Documents/视频素材/20260804';
const request = {sourceFolder, selectionGoal:'剪成竖屏视频，加字幕', subtitleRatio:'9:16'};
const answeredRequest = JSON.parse(readFileSync(new URL('./fixtures/answered-editing-request.json', import.meta.url), 'utf8'));

// Native human source -> registered Host tool -> existing selection producer.
// The helper replaces media/remote boundaries, never newTaskIntent or the parser.
function fixture(t, text) {
  const world = createWorld(), host = createHost(mod, world, {text, workspace:'/Users/andy/Documents/视频素材'});
  world.folders[sourceFolder] = ['DJI_20260803235635_0014_D.MP4', 'DJI_20260803235635_0014_D.LRF'];
  t.after(() => rmSync(host.userData, {recursive:true, force:true}));
  return {world, host};
}

function answeredFixture(t, change = () => {}) {
  const f = fixture(t, answeredRequest.user.content[0].text);
  const session = f.host.ctx.sessions.get(SESSION), events = session.snapshotEvents();
  events[1].data = structuredClone(answeredRequest.user);
  const answers = structuredClone(answeredRequest.events);
  change(answers, events, session);
  events.push(...answers);
  f.world.materialsRoot = '/Users/andy/Documents/视频素材';
  f.world.task = {sessionId: SESSION, taskId: answeredRequest.originalTaskId};
  f.world.folders['/Users/andy/Documents/视频素材/202608141'] = ['DJI_20260814224136_0001_D.MP4'];
  return f;
}

for (const [name, change] of [
  ['no submitted answer', answers => answers.splice(0)],
  ['unmatched call', answers => { answers[1].data.message.toolCallId = 'another-call'; }],
  ['model response', answers => { answers[1].data.message.source.kind = 'model'; }],
  ['failed question', answers => { answers[1].data.message.isError = true; }],
  ['foreign turn', answers => { for (const event of answers) event.data.turn = 99; }],
  ['inherited event', (_answers, _events, session) => { session.isOwnSeq = seq => seq <= 2; }],
  ['unlisted selection', answers => {
    const result = JSON.parse(answers[1].data.message.content[0].text);
    result.answers[0].selected = ['剪辑成片'];
    answers[1].data.message.content[0].text = JSON.stringify(result);
  }],
  ['duplicate response', answers => { answers.push(structuredClone(answers[1])); answers.at(-1).seq = 65; }],
]) {
  test('native editing keeps explicit parameters without treating answer trace as permission: ' + name, async t => {
    const {host} = answeredFixture(t, change);
    const result = await host.call('produce_video', answeredRequest.requests[0]);
    assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
    assert.equal(host.hostCalls('platform_publish_direct').length,0);
  });
}

test('plain continue starts the original answered task only when its existing record has no execution', async t => {
  const {host, world} = answeredFixture(t);
  const record = host.records.get(SID);
  record.identity = {sessionId: SESSION, taskId: answeredRequest.originalTaskId};
  host.records.save(SID, record);
  host.human('继续');
  const events = host.ctx.sessions.get(SESSION).snapshotEvents();
  events.at(-2).seq = 65; events.at(-1).seq = 66;
  const result = await host.call('produce_video', answeredRequest.requests[0]);
  assert.equal(result.action, 'selectionPrepared', JSON.stringify(result));
  assert.equal(world.task.taskId, answeredRequest.originalTaskId);
  assert.equal(host.readRecord().identity.taskId, answeredRequest.originalTaskId);
  assert.equal(host.hostCalls('video_settings_render').length, 1);
});

test('an attempted task never uses unanswered-pipeline continuation to repeat its work', async t => {
  const {host} = answeredFixture(t);
  const record = host.records.get(SID);
  record.identity = {sessionId: SESSION, taskId: answeredRequest.originalTaskId};
  record.receipts.push({operationId:'already-attempted'});
  host.records.save(SID, record);
  host.human('继续');
  const events = host.ctx.sessions.get(SESSION).snapshotEvents();
  events.at(-2).seq = 65; events.at(-1).seq = 66;
  const result = await host.call('produce_video', answeredRequest.requests[0]);
  assert.equal(result.error?.code, 'RESUME_NO_TASK', JSON.stringify(result));
  assert.equal(host.hostCalls().length, 0);
  assert.equal(host.readRecord().receipts.length, 1);
});

test('answered request keeps the selection-to-render consumer and returns the same finished version', async t => {
  const {host, world} = answeredFixture(t);
  const result = await host.produce(answeredRequest.requests[0]);
  assert.equal(result.status, 'DONE', JSON.stringify(result));
  const renders = host.hostCalls('video_settings_render').length;
  const repeated = await host.produce(answeredRequest.requests[0]);
  assert.equal(repeated.status, 'DONE', JSON.stringify(repeated));
  assert.equal(repeated.version, result.version);
  assert.equal(world.task.taskId, answeredRequest.originalTaskId);
  assert.equal(host.hostCalls('video_settings_render').length, renders);
});

test('answered request reaches the existing publisher without a second instruction', async t => {
  const f = publishFixture(t, answeredRequest.user.content[0].text);
  const events = f.host.ctx.sessions.get(SESSION).snapshotEvents();
  events[1].data = structuredClone(answeredRequest.user);
  events.push(...structuredClone(answeredRequest.events));
  f.world.task = {sessionId:SESSION,taskId:answeredRequest.originalTaskId};
  const result = await f.direct();
  assert.equal(f.counts.confirm,1,JSON.stringify(result));
  assert.equal(f.counts.upload.length,1);
  assert.equal(f.counts.submit.length,1);
});

test('continued answered request reaches the original publisher', async t => {
  const f = publishFixture(t, answeredRequest.user.content[0].text);
  const events = f.host.ctx.sessions.get(SESSION).snapshotEvents();
  events[1].data = structuredClone(answeredRequest.user);
  events.push(...structuredClone(answeredRequest.events));
  f.host.human('继续');
  events.at(-2).seq = 65; events.at(-1).seq = 66;
  const result = await f.direct();
  assert.notEqual(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
  assert.equal(f.counts.upload.length,1);
  assert.equal(f.counts.submit.length,1);
});

for (const [name, change] of [
  ['unpaired answer', events => { events[1].data.message.toolCallId = 'unpaired'; }],
  ['read-only original request', (_events, user) => { user.content = [{type:'text',text:'请解释这个自动化任务，不要发布'}]; }],
  ['intervening cancellation', (_events, _user, f) => { f.host.human('取消发布'); }],
]) {
  test('form publication separates task execution from answer trace and cancellation: ' + name, async t => {
    const f = publishFixture(t, answeredRequest.user.content[0].text);
    const events = f.host.ctx.sessions.get(SESSION).snapshotEvents();
    const user = structuredClone(answeredRequest.user), answers = structuredClone(answeredRequest.events);
    events[1].data = user;
    events.push(...answers);
    change(answers, user, f);
    events.forEach((event, index) => { event.seq = index; });
    if(name==='read-only original request') {
      // A read/query instruction belongs to the caller's interpretation, not
      // another regex at the publisher's entry.
      assert.equal(isHumanPublishTask(user.content[0].text),false);
    } else if(name==='intervening cancellation') {
      await assert.rejects(f.direct(),{code:'PUBLISH_CANCELLED_IN_CHAT'});
      assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
    } else {
      const result=await f.direct();
      assert.notEqual(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
      assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
    }
  });
}

test('answered publication confirmation preserves original intent and does not submit twice', async t => {
  const f = publishFixture(t, answeredRequest.user.content[0].text);
  const events = f.host.ctx.sessions.get(SESSION).snapshotEvents();
  events[1].data = structuredClone(answeredRequest.user);
  events.push(...structuredClone(answeredRequest.events));
  const completed=await f.direct();
  assert.notEqual(completed.status,'CONFIRMATION_REQUIRED',JSON.stringify(completed));
  assert.equal(f.counts.upload.length, 1, JSON.stringify(completed));
  assert.equal(f.counts.submit.length, 1, JSON.stringify(completed));
  await f.direct({taskIntentId:completed.intent_id});
  assert.equal(f.counts.upload.length, 1);
  assert.equal(f.counts.submit.length, 1);
});


for (const index of [0, 1, 2, 3, 4]) {
  test('native answered automation request reaches existing selection without replacing its task: ' + index, async t => {
    const {world, host} = answeredFixture(t);
    const result = await host.call('produce_video', answeredRequest.requests[index]);
    assert.equal(result.action, 'selectionPrepared', JSON.stringify(result));
    assert.equal(world.task.taskId, answeredRequest.originalTaskId);
    assert.equal(host.hostCalls('video_settings_render').length, 1);
    assert.equal(host.hostCalls('platform_publish_direct').length, 0);
  });
}

test('explicit source file is accepted after a folder discussion', async t => {
  const {host} = fixture(t, original);
  const result = await host.call('produce_video', {source, selectionGoal:request.selectionGoal, subtitleRatio:'9:16'});
  assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
  assert.equal(host.hostCalls('glob').length,0);
  assert.equal(host.hostCalls('video_settings_render')[0].args.request.source.path,source);
});

for (const platform of ['抖音', '快手', '视频号', '微信视频号']) {
  test('registered editing Host accepts the original instruction with 发' + platform, async t => {
    const {world, host} = fixture(t, original.replace('发抖音', '发' + platform));
    const result = await host.call('produce_video', request);
    assert.equal(result.action, 'selectionPrepared', JSON.stringify(result));
    assert.equal(host.hostCalls('video_settings_render').length, 1);
    assert.equal(host.hostCalls('platform_publish_direct').length, 0);
    assert.equal(world.published ?? 0, 0);
  });
}

for (const text of [
  '如果我同意，' + original,
  '他说，' + original,
  '“' + original + '”',
  '如何' + original + '？',
  original + '，暂停执行',
  original + '，这只是一个例子',
  original + '，这是未识别的后续语境',
]) {
  test('registered editing Host uses explicit tool parameters without a second wording classifier: ' + text, async t => {
    const {world, host} = fixture(t, text);
    const result = await host.call('produce_video', request);
    assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
    assert.equal(host.hostCalls('platform_publish_direct').length,0);
    assert.equal(world.published ?? 0, 0);
  });
}

for (const [name, platform] of [['抖音','douyin'], ['快手','kuaishou']]) {
  test('bare 发' + name + ' reaches the original publisher without requiring a second sentence', async t => {
    const f = publishFixture(t, original.replace('发抖音', '发' + name), {platforms:[platform]});
    const completed=await f.direct();
    assert.notEqual(completed.status,'CONFIRMATION_REQUIRED',JSON.stringify(completed));
    assert.equal(f.counts.confirm, 1, JSON.stringify(completed));
    assert.equal(f.counts.upload.length, 1, JSON.stringify(completed));
    assert.equal(f.counts.submit.length, 1, JSON.stringify(completed));
    await f.direct({taskIntentId:completed.intent_id});
    assert.equal(f.counts.upload.length, 1);
    assert.equal(f.counts.submit.length, 1);
    assert.equal(f.counts.grant, 0);
  });
}

for (const text of ['不要发抖音', '请不要把视频发抖音', '请把标题改成发抖音', '请总结：“发抖音”', '可以发抖音吗？']) {
  test('bare platform wording is still interpreted as non-publish content: ' + text,()=>{
    assert.equal(isHumanPublishTask(text),false);
  });
}

test('withdrawal with an intervening video object still stops an admitted publication before submit', async t => {
  const f = publishFixture(t, '发布到抖音', {
    onUpload:async ({host}) => host.human('请不要把视频发抖音'),
  });
  await f.confirmed().catch(() => {});
  assert.equal(f.counts.upload.length, 1);
  assert.equal(f.counts.submit.length, 0);
});

for (const kind of ['produce','seedance']) {
  test('readiness-only '+kind+' refusal rechecks the original request on continue', async t => {
    let checks=0;
    const world=createWorld({readiness:async()=>({schema_version:'huizuo-readiness.v1',items:
      ++checks===(kind==='produce'?2:1)?[{id:'asr',state:'blocked',code:'RESOURCE_CHANGED',page:'video-settings'}]:[]})});
    const host=createHost(mod,world,{text:kind==='produce'?'剪辑这个视频，不发布':'生成大陈的5秒介绍视频'});
    t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
    const args=kind==='produce'?{source:'/materials/a.mp4',trim:{start_ms:0,duration_ms:1000},covers:[]}:
      {characters:['大陈'],prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5};
    const invoke=()=>kind==='produce'?host.produce(args):host.call('seedance_generate',args);
    const first=await invoke();assert.equal(first.error?.code,'RESOURCE_CHANGED',JSON.stringify(first));
    const before=Object.values(host.readRecord().pipelines).find(p=>p.kind===kind);
    assert.equal(before.data.settingsSnapshot,'PENDING');
    assert.equal(world.executed??0,0);
    host.human('继续');
    const second=await invoke();
    const after=Object.values(host.readRecord().pipelines).find(p=>p.kind===kind);
    assert.equal(after.id,before.id);
    assert.equal(kind==='produce'?Boolean(world.lastRender):world.executed===1,true,JSON.stringify({second,steps:after.steps.map(({stage,state,name})=>({stage,state,name})),args:after.data.args,requested:args}));
  });
}

test('readiness release never permits an uncertain provider attempt to run again', async t => {
  let checks=0;
  const world=createWorld({executeFails:['OUTCOME_UNKNOWN'],readiness:async()=>({schema_version:'huizuo-readiness.v1',items:
    ++checks===1?[{id:'asr',state:'blocked',code:'RESOURCE_CHANGED',page:'video-settings'}]:[]})});
  const host=createHost(mod,world,{text:'生成大陈的5秒介绍视频'});
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5};
  const first=await host.call('seedance_generate',args);
  assert.equal(first.error.code,'RESOURCE_CHANGED');
  host.human('继续');
  const uncertain=await host.call('seedance_generate',args);
  assert.notEqual(uncertain.status,'DONE');
  assert.equal(host.hostCalls('ark_generation_execute').length,1);
  const attempts=Object.values(host.readRecord().pipelines).find(p=>p.kind==='seedance').steps.filter(s=>s.stage==='execute');
  assert.ok(attempts.some(s=>s.code==='OUTCOME_UNKNOWN'));
  host.human('继续');
  const second=await host.call('seedance_generate',args);
  assert.notEqual(second.status,'DONE');
  assert.equal(host.hostCalls('ark_generation_execute').length,1);
  assert.equal(world.executed??0,0);
  assert.deepEqual(Object.values(host.readRecord().pipelines).find(p=>p.kind==='seedance').steps.filter(s=>s.stage==='execute'),attempts);
});

test('a pruned readiness history cannot prove that no execution occurred', async t => {
  let checks=0;
  const world=createWorld({readiness:async()=>({schema_version:'huizuo-readiness.v1',items:
    ++checks===1?[{id:'asr',state:'blocked',code:'RESOURCE_CHANGED',page:'video-settings'}]:[]})});
  const host=createHost(mod,world,{text:'生成大陈的5秒介绍视频'});
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  const args={characters:['大陈'],prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5};
  const first=await host.call('seedance_generate',args);
  assert.equal(first.error.code,'RESOURCE_CHANGED');
  const rec=host.records.get(SID),p=Object.values(rec.pipelines).find(p=>p.kind==='seedance');
  p.data.stepsPruned=true;
  assert.equal(host.records.save(SID,rec),true);
  host.human('继续');
  const second=await host.call('seedance_generate',args);
  assert.notEqual(second.status,'DONE');
  assert.equal(host.hostCalls('ark_generation_execute').length,0);
  assert.equal(host.hostCalls('ark_generation_prepare').length,0);
  assert.equal(Object.values(host.readRecord().pipelines).find(p=>p.kind==='seedance').data.stepsPruned,true);
});

test('the original 20260806 folder readiness refusal continues after its completed glob', async t => {
  const original=JSON.parse(readFileSync(new URL('./fixtures/readiness-folder-original.json',import.meta.url),'utf8'));
  const root='/Users/andy/Documents/视频素材';let checks=0;
  const world=createWorld({materialsRoot:root,folders:{[root+'/20260806']:[original.sourceFile]},readiness:async()=>({schema_version:'huizuo-readiness.v1',items:
    ++checks===2?[{id:'asr',state:'blocked',code:'RESOURCE_CHANGED',page:'video-settings'}]:[]})});
  const host=createHost(mod,world,{text:original.originalRequestText,workspace:root});
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  const first=await host.produce(original.args);
  assert.equal(first.error?.code,'RESOURCE_CHANGED',JSON.stringify(first));
  const before=Object.values(host.readRecord().pipelines).find(p=>p.kind==='produce');
  assert.deepEqual(before.steps.map(({stage,name,state,toolOutcome})=>({stage,name,state,toolOutcome})),original.readOnlySteps);
  assert.equal(before.data.settingsSnapshot,'PENDING');
  host.human('继续');
  const second=await host.produce(original.args);
  const after=Object.values(host.readRecord().pipelines).find(p=>p.kind==='produce');
  assert.equal(second.status,'DONE',JSON.stringify(second));
  assert.equal(after.id,before.id);
  assert.deepEqual(after.data.args,original.args);
  assert.equal(host.hostCalls('glob').length,1,'the original folder selection is retained');
  assert.equal(host.hostCalls('ark_generation_execute').length,0);
  assert.equal(host.hostCalls('platform_publish_direct').length,0);
});

// The local editing request remains explicit. Its supplementary text is not an
// authorization to send messages, issue an invoice, publish or pay a provider.
for (const suffix of ['发邮件', '发短信', '发票']) {
  test('registered editing Host prepares local work without executing supplementary ' + suffix, async t => {
    const {world, host} = fixture(t, original.replace('发抖音', suffix));
    const result = await host.call('produce_video', request);
    assert.equal(result.action, 'selectionPrepared', JSON.stringify(result));
    assert.equal(host.hostCalls('video_settings_render').length, 1);
    const localTools = new Set(['video_settings', 'glob', 'baishang_local_exec', 'video_settings_render']);
    assert.ok(host.hostCalls().every(call => localTools.has(call.name)));
    assert.equal(host.hostCalls().filter(call => /mail|sms|invoice|platform_publish|^ark_/iu.test(call.name)).length, 0);
    assert.equal(world.published ?? 0, 0);
  });
}


const storedVideo=JSON.parse(readFileSync(process.env.R39_TREE?process.env.R39_TREE+'/tests/migration/fixtures/saved-video-source-20261116.json':new URL('./fixtures/saved-video-source-20261116.json',import.meta.url),'utf8'));
for(const [label,text,path] of [
 ['actual stored folder',storedVideo.human.data.content[0].text,'/Users/andy/Documents/视频素材/generated.mp4'],
 ['outside default folder','视频已经存放在 /Volumes/External/项目素材 目录，现在制作字幕和六封面','/Volumes/External/项目素材/generated.mp4'],
 ['English storage','The video was saved in the folder /Volumes/Media。现在制作字幕和六封面','/Volumes/Media/generated.mp4'],
 ['explicit outside file','给 /Volumes/External/项目素材/generated.mp4 制作字幕和六封面','/Volumes/External/项目素材/generated.mp4'],
])test('stored media location does not widen the selected source: '+label,async t=>{
 const {host,world}=fixture(t,text),args={...JSON.parse(storedVideo.call.data.arguments),source:path};
 const result=await host.call('produce_video',args);
 assert.notEqual(result.error?.code,'SOURCE_FOLDER_REQUIRED',JSON.stringify(result));
 assert.notEqual(result.error?.code,'SOURCE_SCOPE_MISMATCH',JSON.stringify(result));
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(host.hostCalls('video_settings_render')[0].args.request.source.path,path);
 assert.equal(host.hostCalls('baishang_local_exec').find(c=>c.args.source_hash)?.args.source_hash.path,path);
 assert.equal(host.hostCalls('glob').length,0,'single file must not enumerate its containing folder');
 assert.equal(world.published??0,0);
});


for(const text of [
 '把整个 /Volumes/External/项目素材 文件夹加字幕',
 '请剪辑 /Volumes/External/项目素材 目录的素材，加字幕和六封面',
 '请剪辑 /Volumes/External/项目素材 文件夹的所有视频，加字幕',
])test('explicit file parameter remains a file despite directory words: '+text,async t=>{
 const {host}=fixture(t,text),result=await host.call('produce_video',{...JSON.parse(storedVideo.call.data.arguments),source:'/Volumes/External/项目素材/generated.mp4'});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));assert.equal(host.hostCalls('glob').length,0);
 assert.equal(host.hostCalls('platform_publish_direct').length,0);
});


test('directory wording does not reject an explicit file selection',async t=>{
 const {host}=fixture(t,'不要处理这个目录。给这条视频制作字幕和六封面');
 const result=await host.call('produce_video',JSON.parse(storedVideo.call.data.arguments));
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));assert.equal(host.hostCalls('glob').length,0);
});


for(const [text,path] of [
 ['这条视频保存在 /Users/andy/Downloads/clips 文件夹里请处理一下','/Users/andy/Downloads/clips/generated.mp4'],
 ['请处理这条视频它位于 /Volumes/Media/clips 文件夹里','/Volumes/Media/clips/generated.mp4'],
])test('single-video processing is not a directory operation: '+text,async t=>{
 const {host}=fixture(t,text+'，制作字幕和六封面'),result=await host.call('produce_video',{...JSON.parse(storedVideo.call.data.arguments),source:path});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));
 assert.equal(host.hostCalls('video_settings_render')[0].args.request.source.path,path);assert.equal(host.hostCalls('glob').length,0);
});
for(const text of [
 '剪辑20260806文件夹的视频素材，加字幕',
 '把 /Volumes/Media/clips 文件夹的素材剪成视频，加字幕',
 '请处理 /Volumes/Media/clips 目录里的全部视频，加字幕',
])test('file selection does not require repeating a directory instruction: '+text,async t=>{
 const {host}=fixture(t,text),result=await host.call('produce_video',{...JSON.parse(storedVideo.call.data.arguments),source:'/Volumes/Media/clips/generated.mp4'});
 assert.equal(result.action,'selectionPrepared',JSON.stringify(result));assert.equal(host.hostCalls('glob').length,0);
 assert.equal(host.hostCalls('platform_publish_direct').length,0);
});

// A chosen file can be anywhere the existing native file reader can open it.
test('Build93 explicit source resumes a folder discussion without a wording permission gate',async t=>{
 const {host}=fixture(t,original);
 const result=await host.call('produce_video',{source,selectionGoal:request.selectionGoal,subtitleRatio:'9:16'});
 assert.notEqual(result.error?.code,'SOURCE_FOLDER_REQUIRED',JSON.stringify(result));
 assert.notEqual(result.error?.code,'SOURCE_SCOPE_MISMATCH',JSON.stringify(result));
 assert.ok(host.hostCalls('video_settings').length>0);
 assert.equal(host.hostCalls('platform_publish_direct').length,0);
});
