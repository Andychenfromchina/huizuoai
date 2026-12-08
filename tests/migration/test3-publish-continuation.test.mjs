import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadHost, createWorld, createHost, SESSION, SID } from './helpers/pipeline-fake-host.mjs';

const base = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = '/materials/media-output/run-test3/manifest.json';
const intentId = 'c'.repeat(64);
const ok = value => ({ value, content: [{ type: 'text', text: JSON.stringify(value) }] });
function fixture(t, registeredWork = false, statusResponse, directResponse, readManifest = () => '{}') {
  const world = createWorld();
  const mod = { ...base, pipelines: { ...base.pipelines, registerPipelines: options => base.pipelines.registerPipelines({ ...options,
    config: { ...options.config, readFile: path => { assert.ok(path.startsWith('/'), 'Host reads an absolute manifest'); return readManifest(path); } } }) } };
  const h = createHost(mod, world, { text: '给这条视频加字幕和六张封面，做好发抖音视频号快手', workspace: '/host-workspace' });
  if (registeredWork) {
    const rec = h.records.get(SID);
    rec.identity = {sessionId:SESSION, taskId:'local-task-1', workId:'work-1'};
    h.records.save(SID, rec);
  }
  h.ctx.sessions.get(SESSION).header.cwd = '/materials';
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const execute = h.ctx.tools.execute;
  const reads = [], publishes = [];
  h.ctx.tools.execute = async batch => {
    const call = batch.calls[0], args = JSON.parse(call.arguments);
    let value;
    if (call.name === 'platform_publish_status_read') { reads.push(args); value = statusResponse?.(args) ?? { state: 'NOT_SUBMITTED' }; }
    if (call.name === 'platform_publish_direct') { publishes.push(args); value = directResponse?.(args) ?? { platforms: { wechat_channels: { state: 'PREFLIGHT', intent_id: intentId, error: { code: 'LOGIN_REQUIRED' } } } }; }
    if (value) return { results: [{ callId: call.id, result: ok(value) }], additionalContexts: [], concluded: false };
    return execute(batch);
  };
  return { h, reads, publishes };
}

test('test3 relative publish path resolves against the conversation material directory', async t => {
  const f = fixture(t);
  const result = await f.h.call('publish', { manifestPath: 'media-output/run-test3/manifest.json', platforms: ['wechat_channels'] });
  assert.equal(result.manifestPath, manifest, JSON.stringify(result));
  assert.equal(f.publishes.length, 1);
  assert.equal(f.publishes[0].manifestPath, manifest);
});

test('test3 login continuation reads the existing Host binding without asking the model to echo its hash', async t => {
  const f = fixture(t);
  const first = await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  assert.equal(first.publishBinding.status, 'VERIFIED');
  const second = await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  assert.notEqual(second.error?.code, 'PUBLISH_BINDING_REQUIRED', JSON.stringify(second));
  assert.equal(second.publishBinding.status, 'VERIFIED');
  const stale = await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'], expectedPublishBinding: 'f'.repeat(64) });
  assert.equal(stale.error?.code, 'PUBLISH_BINDING_CHANGED');
});

test('test3 adding a publish platform to a completed edit publishes that version without another render', async t => {
  const f = fixture(t), args = { source: '/materials/generated.mp4', title: '按下回车', subtitles: false };
  const first = await f.h.produce(args);
  assert.equal(first.status, 'DONE', JSON.stringify(first));
  const renderCount = f.h.hostCalls('video_settings_render').length;
  const second = await f.h.produce({ ...args, platforms: ['wechat_channels'] });
  assert.equal(f.h.hostCalls('video_settings_render').length, renderCount);
  assert.equal(f.publishes.length, 1, JSON.stringify(second));
  assert.deepEqual(f.publishes[0].platforms, ['wechat_channels']);
});

test('test3 refresh accepts the same relative manifest and reads only the original platform intent', async t => {
  const f = fixture(t);
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  const count = f.publishes.length;
  const result = await f.h.call('task_status', { manifestPath: 'media-output/run-test3/manifest.json', platforms: ['wechat_channels'], refresh: true });
  assert.ok(result.platform_reads?.wechat_channels, JSON.stringify(result));
  assert.equal(f.publishes.length, count);
  assert.equal(f.reads.at(-1).manifestPath, manifest);
  assert.equal(f.reads.at(-1).intentId, intentId);
});

const finishOriginal = '接着把刚才视频做完，沿用原来校好的字幕和保存的六套封面设置，发抖音、视频号、快手各一次。';
test('finishing the original edit publishes the adopted revision even when the model supplies V1', async t => {
  const f = fixture(t, true);
  const source = '/materials/generated.mp4';
  const first = await f.h.produce({source, title: '原件', subtitles: false});
  f.h.human('把这个视频重新剪辑成片');
  const revised = await f.h.produce({source, title: '修订版', subtitles: false, newVersion: true});
  assert.equal(revised.status, 'DONE', JSON.stringify(revised));
  assert.notEqual(revised.manifestPath, first.manifestPath);
  f.h.human(finishOriginal);
  await f.h.call('publish', {manifestPath: first.manifestPath, platforms: ['wechat_channels']});
  assert.deepEqual(f.publishes.map(call => call.manifestPath), [revised.manifestPath]);
  f.h.human('请只把 V1 发到视频号。');
  await f.h.call('publish', {manifestPath:first.manifestPath, version:1, platforms:['wechat_channels']});
  assert.equal(f.publishes.at(-1).manifestPath, first.manifestPath);
});

for (const [name, text, wanted] of [
  ['named historical version', '请只把 V1 发到视频号。', 1],
  ['named version and a scoped withdrawal', '请只把 V1 发到视频号，快手别发。', 1],
  ['version after destination', '请发到视频号（只发 V1）。', 1],
  ['just edited work', '把刚剪好的成片发布到视频号。', 2],
  ['unavailable historical version', '请只把 V3 发到视频号。', null],
  ['question about historical version', '请只把 V1 发到视频号了吗？', null],
  ['progress as the requested object', '请只把 V1 发到视频号的进度告诉我。', null],
  ['unquoted instruction as data', '做好发抖音视频号快手的指令', null],
  ['preparation only', '做好发布到视频号的准备。', null],
  ['edit the cover only', '只把 V1 发到视频号的封面换一下。', null],
  ['review before publishing', '请把 V1 发到视频号之前先给我看看。', null],
  ['list preparation', '把刚剪好的成片发布到视频号的准备工作列一下。', null],
  ['quoted instruction', '帮我解释「请只把 V1 发到视频号」。', null],
  ['explicit withdrawal', '请不要把 V1 发到视频号。', null],
  ['named source publishing progress', '把素材甲剪好发到抖音的进度怎么样？', null],
  ['named source title only', '只把标题改成「把素材甲剪好发到抖音」。', null],
  ['named source quoted command', '解释一下「把素材甲剪好发到抖音」。', null],
  ['named source explicitly held', '把素材甲剪好发到抖音，先不要发布。', null],
  ['named source preparation only', '把素材甲剪好发到抖音的准备工作列一下。', null],
  ['approval after destination', '把素材甲剪好发到抖音，等我确认后再发。', null],
  ['approval before destination', '等我确认后，把素材甲剪好发到抖音。', null],
  ['review before dispatch', '把素材甲剪好发到抖音，先给我确认。', null],
  ['manual film review', '把素材甲剪好发到抖音，发布前先让我审片。', null],
  ['manual preview', '把素材甲剪好发到抖音，发之前我先看一遍。', null],
  ['unspecified approval', '把素材甲剪好发到抖音，等确认好才能发。', null],
  ['title text follows', '标题只写下面的文字，把素材甲剪好发到抖音。', null],
]) test('direct human destination and adopted version: ' + name, async t => {
  const f = fixture(t, true), source = '/materials/generated.mp4';
  const first = await f.h.produce({source, title:'原件', subtitles:false});
  f.h.human('把这个视频重新剪辑成片');
  const second = await f.h.produce({source, title:'修订', subtitles:false, newVersion:true});
  f.h.human(text);
  const result = await f.h.call('publish', {manifestPath:second.manifestPath, version:2, platforms:['douyin','wechat_channels','kuaishou']});
  const expected = wanted ? [[wanted === 1 ? first.manifestPath : second.manifestPath, ['wechat_channels']]] : [];
  assert.deepEqual(f.publishes.map(item => [item.manifestPath, item.platforms]), expected, JSON.stringify(result));
});

for (const [text, allowed] of [
  ['作品202611260002第1版的视频号立即发布', true],
  ['作品999999999999第1版的视频号立即发布', false],
  ['作品 202611260003，请只把 V1 发到视频号。', false],
  ['请只把 V1 发到视频号，作品号是 202611260003。', false],
  ['作品 202611260002 的 V1，请发布到视频号。', true],
  ['「作品 202611260003」，请只把 V1 发到视频号。', true],
]) test('named work and version constrain both target and platform: ' + text, async t => {
  const f = fixture(t, true);
  const first = await f.h.produce({source:'/materials/generated.mp4',title:'原件',subtitles:false});
  f.h.human('把这个视频重新剪辑成片');
  const second = await f.h.produce({source:'/materials/generated.mp4',title:'修订',subtitles:false,newVersion:true});
  const rec = f.h.records.get(SID);rec.identity.displayId='202611260002';f.h.records.save(SID,rec);
  f.h.human(text);
  await f.h.call('publish', {manifestPath:second.manifestPath, version:2, platforms:['douyin','wechat_channels','kuaishou']});
  assert.deepEqual(f.publishes.map(item=>[item.manifestPath,item.platforms]), allowed ? [[first.manifestPath,['wechat_channels']]] : []);
});

test('a destination withdrawn for a specific version cannot be added by the model', async t => {
  const f = fixture(t, true);
  const work = await f.h.produce({source:'/materials/generated.mp4', title:'原件', subtitles:false});
  f.h.human('请不要把 V1 发到视频号，发到抖音。');
  await f.h.call('publish', {manifestPath:work.manifestPath, platforms:['douyin','wechat_channels','kuaishou']});
  assert.deepEqual(f.publishes.map(call=>call.platforms), [['douyin']]);
});

for (const mismatch of [false, true]) test('historical work receipt limits version and destination: ' + mismatch, async t => {
  const f = fixture(t, true);
  f.h.services.set('videoWorks', {async getBoundExecution(workId, version, caller) {
    assert.deepEqual([workId, version, caller.sessionId], ['work-1', 1, SESSION]);
    return {task:{sessionId:SESSION,taskId:'local-task-1'}, reservation:{workId,version:mismatch ? 2 : 1}, status:'COMPLETED',
      receipt:{output_root:'/materials/historical', manifest_path:'manifest.json'}};
  }});
  f.h.human('请只把 V1 发到视频号。');
  await f.h.call('publish', {manifestPath:'/materials/wrong/manifest.json', version:2, platforms:['wechat_channels','douyin']});
  assert.deepEqual(f.publishes.map(p => [p.manifestPath, p.platforms]), mismatch ? [] : [['/materials/historical/manifest.json', ['wechat_channels']]]);
});

test('a named V1 accepts only its own pending confirmation when called without a path', async t => {
  const cardId = 'version-one-only', pf = ['wechat_channels'];
  const f = fixture(t, true, undefined, () => ({status:'CONFIRMATION_REQUIRED', card:{card_id:cardId, platforms:pf}}));
  await f.h.produce({source:'/materials/generated.mp4',title:'原件',subtitles:false});
  f.h.human('请只把 V1 发到视频号。');
  const first = await f.h.call('publish', {version:1,platforms:pf});
  assert.equal(first.card.card_id, cardId);
  const wrong = await f.h.call('publish', {confirmationId:'unrelated-card',platforms:pf});
  assert.equal(wrong.error?.code, 'PUBLISH_BINDING_CHANGED');
  const correct = await f.h.call('publish', {confirmationId:cardId,platforms:pf});
  assert.equal(correct.manifestPath, first.manifestPath, JSON.stringify(correct));
  assert.equal(correct.publishBinding?.status, 'VERIFIED');
});

test('a producing V2 handoff cannot use the separate V1 authorization', async t => {
  const f = fixture(t, true), source='/materials/generated.mp4';
  await f.h.produce({source,title:'原件',subtitles:false});
  f.h.human('把这个视频重新剪辑成片');
  const args = {source,title:'修订',subtitles:false};
  await f.h.produce({...args,newVersion:true});
  f.h.human('请只把 V1 发到视频号。');
  await f.h.produce({...args,platforms:['wechat_channels']});
  assert.deepEqual(f.publishes, []);
});

test('finishing an edit with pending selection resumes that edit before publishing any historical file', async t => {
  const f = fixture(t, true), source = '/materials/generated.mp4';
  const first = await f.h.produce({source, title: '原件', subtitles: false});
  f.h.human('把这个视频重新剪辑成片，加字幕');
  const pending = await f.h.call('produce_video', {source, title: '修订版', newVersion: true});
  assert.equal(pending.action, 'selectionPrepared', JSON.stringify(pending));
  f.h.human(finishOriginal);
  const result = await f.h.call('publish', {manifestPath: first.manifestPath, platforms: ['wechat_channels']});
  assert.equal(f.reads.length, 0, JSON.stringify(result));
  assert.equal(f.publishes.length, 0);
  assert.ok(result.selection?.operationId === pending.selection.operationId
    || result.resume?.operationId === pending.selection.operationId, JSON.stringify(result));
});

for (const scenario of ['fresh', 'older repair', 'older instruction', 'changed bytes', 'changed before first binding']) {
  test('finishing a stopped edit with a registered card repair: ' + scenario, async t => {
    const f = fixture(t, true);
    const pending = await f.h.call('produce_video', {source:'/materials/generated.mp4', title:'原件', subtitles:true});
    assert.equal(pending.action, 'selectionPrepared');
    const rec = f.h.records.get(SID);
    const edit = Object.values(rec.pipelines).find(p => p.kind === 'produce');
    edit.data.stop = {requestedAt:'2026-11-20T02:00:00Z'};
    const request = {action:'repair', workId:rec.identity.workId, version:3, operationId:'repair-original'};
    const receipt = {schema_version:'baishang-video-settings-render.v1', version:5, redo_of_version:3,
      work_id:request.workId, task_id:edit.data.task.taskId, session_id:SESSION, operation_id:request.operationId,
      output_root:'/materials/repaired', manifest_path:'manifest.json', artifacts:[],
      manifest_sha256:createHash('sha256').update(scenario.startsWith('changed') ? '{"original":true}' : '{}').digest('hex')};
    base.records.applyResult(rec, {tool:'video_cards', args:{request}, value:{result:receipt}});
    f.h.records.save(SID, rec);
    f.h.services.set('videoWorks', {async getBoundExecution(workId, version, caller) {
      assert.deepEqual([workId,version,caller.sessionId], [request.workId,5,SESSION]);
      return {task:edit.data.task, latestVersion:5, status:'COMPLETED', receipt,
        completedAt:scenario === 'older repair' ? '2026-11-20T01:00:00Z' : '2026-11-20T03:00:00Z',
        identities:{workActionRequest:request}};
    }});
    if (scenario === 'changed before first binding') {
      f.h.human('把 V5 发到视频号。');
      await f.h.call('publish', {version:5, platforms:['wechat_channels']});
      assert.equal(f.publishes.length, 1);
      f.publishes.length = 0; f.reads.length = 0;
    }
    f.h.human(finishOriginal);
    const instruction = f.h.ctx.sessions.get(SESSION).snapshotEvents().at(-1);
    instruction.time = Date.parse(scenario === 'older instruction' ? '2026-11-20T01:00:00Z' : '2026-11-20T04:00:00Z');
    const result = await f.h.call('publish', {manifestPath:'/materials/old/manifest.json', platforms:['wechat_channels']});
    assert.deepEqual(f.publishes.map(call => call.manifestPath),
      scenario === 'fresh' ? ['/materials/repaired/manifest.json'] : []);
    if (scenario.startsWith('changed')) {
      assert.equal(result.error?.code, 'PUBLISH_MANIFEST_CHANGED');
      assert.equal(f.reads.length, 0);
    }
    if (scenario === 'older instruction') {
      assert.equal(result.error?.code, 'TASK_STOPPED');
      assert.equal(f.reads.length, 0);
    }
  });
}

for (const state of ['PUBLISHED','UNDER_REVIEW','no match','ambiguous time']) test('original WeChat page drift reads the same work in management '+state,async t=>{
  let refresh=false;
  const visible=['PUBLISHED','UNDER_REVIEW'].includes(state);
  const digest=createHash('sha256').update('{}').digest('hex');
  const evidence=visible?{schema_version:'baishang-visible-management-evidence.v1',source:'STATUS_READ',platform:'wechat_channels',
    proof_scope:'VISIBLE_MANAGEMENT_ROW',management_status:state,match_count:1,thumbnail_present:true,
    row_identity:null,row_text_sha256:'a'.repeat(64),published_at_text:'今天 22:39',published_at_candidate_count:1,submission_correlation:null}:null;
  const f=fixture(t,false,args=>{
    if(!refresh)return;
    const common={platform:'wechat_channels',manifest_sha256:digest,package_id:'original-task',source_video_sha256:'b'.repeat(64),
      upload_attempted:false,external_writes_performed:false,submit_attempted:false};
    if(args.intentId)return {...common,schema_version:'baishang-bound-compose-status-read.v1',status:'READ_UNCERTAIN',intent_id:intentId,
      inspection:{code:'ACTION_PAGE_BINDING_DRIFT',read_completed:false,binding_state:'PREPARED',submit_attempt_count:0}};
    return {...common,schema_version:'baishang-management-status-read.v1',
      status:state==='PUBLISHED'?'PUBLISHED_VERIFIED':state==='UNDER_REVIEW'?'SUBMITTED_UNDER_REVIEW':state==='no match'?'MANAGEMENT_INSPECTED':'MATCH_REQUIRES_REVIEW',
      inspection:{read_completed:true,final_publication_verified:state==='PUBLISHED',management_visible_evidence:evidence},
      publish_task:{platforms:{wechat_channels:{state:'FORM_FILLED',may_have_submitted:false}}}};
  });
  await f.h.call('publish',{manifestPath:manifest,platforms:['wechat_channels']});
  const writes=structuredClone(f.h.records.get(SID).writes);
  const count=f.publishes.length;
  f.reads.length=0;refresh=true;
  const result=await f.h.call('task_status',{manifestPath:manifest,platforms:['wechat_channels'],refresh:true});
  assert.deepEqual(f.reads,[{manifestPath:manifest,platform:'wechat_channels',intentId},{manifestPath:manifest,platform:'wechat_channels'}]);
  const view=result.platform_reads?.wechat_channels;
  assert.equal(view.original_page.code,'ACTION_PAGE_BINDING_DRIFT');
  assert.equal(view.management,visible?state:null);
  assert.equal(view.management_read.final_publication_verified,state==='PUBLISHED');
  assert.deepEqual(view.management_read.evidence,evidence);
  if(visible){
    assert.equal(view.state,state);
    const resumes=f.h.hostCalls('platform_publish_resume_compose').length;
    await f.h.call('publish',{manifestPath:manifest,platforms:['wechat_channels']});
    assert.equal(f.h.hostCalls('platform_publish_resume_compose').length,resumes);
  } else assert.ok(!['PUBLISHED','SUBMITTED','VERIFIED','UNDER_REVIEW'].includes(view.state));
  assert.equal(f.publishes.length,count);
  assert.deepEqual(f.h.records.get(SID).writes,writes);
});


for (const variant of ['card', 'no card', 'no path', 'wrong owner', 'wrong card', 'changed copy', 'wrong manifest version', 'prior submit uncertain']) {
  test('5923 named V2 keeps the bound Kuaishou manifest copy: ' + variant, async t => {
    const platform = 'kuaishou', alias = '/workspace/media-output/publish-manual-202611300001-v2/manifest.json';
    const original = '/materials/media-output/run-BPSPPw/manifest.json';
    const cardId = '41e340ea25e6f7c219c61060ebac74fd';
    const root = 'c'.repeat(64), intentId = 'a'.repeat(64);
    const bytes = JSON.stringify({session_id:SESSION, task_id:'local-task-1', work_id:'work-1',
      version:variant === 'wrong manifest version' ? 1 : 2, video:{sha256:'d'.repeat(64)}});
    const files = new Map([[alias,bytes], [original,bytes]]);
    let submitted = false;
    const f = fixture(t, true, undefined, args => submitted
      ? {publish_task:{task_id:root, platforms:{kuaishou:{state:'SUBMITTED',intent_id:intentId,may_have_submitted:true,next:'NONE'}}}}
      : {status:'CONFIRMATION_REQUIRED',card:{card_id:cardId,platforms:[platform]}}, path => files.get(path));
    f.h.human('请将这条成片发布到快手。');
    const first = await f.h.call('publish',{manifestPath:alias,platforms:[platform]});
    assert.equal(first.card?.card_id,cardId,JSON.stringify(first));
    const rec = f.h.records.get(SID), p = Object.values(rec.pipelines).find(p => p.kind === 'publish');
    rec.identity.displayId = '202611300001';
    rec.versions = [{sessionId:SESSION,taskId:'local-task-1',workId:'work-1',version:2,manifestPath:original}];
    p.data.taskIntentId = root;
    p.data.platforms.kuaishou.intentId = intentId;
    const resolution = {cleanupFacts:[{platform,kind:'DRAFT_ABSENT'}], repostDeletedPlatforms:[]};
    p.data.reupload = {resolution:{...resolution,cleanupFacts:[{...resolution.cleanupFacts[0],source:{humanMessageId:'saved-human'}}]},
      platforms:{kuaishou:{state:'CLOSED',proof:{persisted:true},
      binding:{platform,task_intent_id:root,intent_id:intentId,submit_attempted:false,
        manifest_sha256:p.data.manifestBinding.manifests[alias]}}}};
    if (variant === 'wrong owner') p.data.manifestBinding.owner = 'e'.repeat(64);
    if (variant === 'changed copy') files.set(alias, bytes + ' ');
    if (variant === 'prior submit uncertain') {
      const id = 'publish:' + createHash('sha256').update(JSON.stringify(original)).digest('hex').slice(0,12);
      rec.pipelines[id] = {...structuredClone(p),id,data:{manifestPath:original,platforms:{kuaishou:{
        state:'UNKNOWN_AFTER_SUBMIT',clicked:true}},manifestBinding:{owner:p.data.manifestBinding.owner,
        manifests:{[original]:p.data.manifestBinding.manifests[alias]}}}};
    }
    f.h.records.save(SID,rec);
    submitted = true;
    f.h.human('把作品 202611300001 V2 发布到快手。只发快手账号「智者大陈」一次。原草稿我已删除，沿用 V2 原成片、快手封面和文案，不重新制作。');
    const args = {platforms:[platform],reupload:true, ...(variant === 'no path' ? {} : {manifestPath:alias}),
      ...(variant === 'no card' ? {} : {confirmationId:variant === 'wrong card' ? 'wrong' : cardId}), intentResolution:resolution};
    const result = await f.h.call('publish',args);
    if (!['card','no card','no path'].includes(variant)) {
      assert.ok(result.error,JSON.stringify(result));
      assert.equal(f.publishes.length,1);
      return;
    }
    assert.equal(result.manifestPath,alias,JSON.stringify(result));
    assert.equal(result.platforms?.kuaishou?.state,'SUBMITTED',JSON.stringify(result));
    assert.deepEqual(f.publishes.map(a=>a.manifestPath),[alias,alias]);
    assert.equal(f.publishes[1].taskIntentId,root);
    assert.deepEqual(f.publishes[1].platforms,[platform]);
    assert.equal(f.h.hostCalls('video_settings_render').length,0);
  });
}
