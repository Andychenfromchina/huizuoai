import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,copyFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {platform, SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';

const original = JSON.parse(readFileSync(new URL('./fixtures/native-work-publish-request-20261114.json', import.meta.url), 'utf8'));
const numbered = JSON.parse(readFileSync(new URL('./fixtures/native-work-publish-request-20261115.json', import.meta.url), 'utf8'));
const text = original.events[1].data.content[0].text;
const {isHumanPublishTask} = await platform('publish-consent.js');
const {currentTurnDirectHumanPublishAuthorization} = await platform('tools.js');
const {createPublishSessionAuthority} = await platform('publish-session-authority.js');
const {normalizeHumanCommandText} = await platform('contracts.js');

for (const [name, fixture] of [['versioned-work', original], ['numbered-work three-platform immediate', numbered]]) {
test('native ' + name + ' publication request reaches the original publisher without a second instruction', async t => {
  const text = fixture.events[1].data.content[0].text;
  const f = publishFixture(t, text, {platforms:fixture.arguments.platforms});
  const events = f.host.ctx.sessions.get(SESSION).snapshotEvents();
  events.splice(0, events.length, ...structuredClone(fixture.events));
  const authority = currentTurnDirectHumanPublishAuthorization(f.exec, createPublishSessionAuthority(f.host.ctx), {platforms:fixture.arguments.platforms});
  assert.equal(authority.humanMessageId, fixture.events[1].data.id);
  assert.equal(authority.turn, fixture.events[0].data.turn);
  assert.equal(authority.authorizationText, normalizeHumanCommandText(text));
  // The native request/turn is unchanged. Only media and browser ports use the
  // existing temporary fixture; no original work or platform is written.
  const result = await f.direct();
  assert.notEqual(result.status, 'CONFIRMATION_REQUIRED', JSON.stringify(result));
  assert.deepEqual(f.counts.upload.map(row => row.platform).sort(), [...fixture.arguments.platforms].sort(), JSON.stringify(result));
  assert.deepEqual(f.counts.submit.map(row => row.platform).sort(), [...fixture.arguments.platforms].sort());
  assert.equal(f.counts.confirm, 1);

});
}

for (const [name, value] of [
  ['display number', '继续原作品202611140003第4版的抖音、微信视频号、快手三平台公开发布'],
  ['collective three platforms', '继续原作品第4版的三平台公开发布'],
  ['immediate publication', '继续原作品第4版的抖音、微信视频号、快手三平台公开立即发布'],
]) test('versioned-work publication supports ' + name, () => {
  assert.equal(isHumanPublishTask(value), true);
});

const numberedClause = numbered.events[1].data.content[0].text.split('。')[0];
for (const [name, value] of [
  ['quoted material', '请总结原文：“' + numberedClause + '”'],
  ['question', numberedClause + '可以吗？'],
  ['negated request', '不要' + numberedClause],
  ['explicit withdrawal', numberedClause + '。不要发布。'],
  ['conditional request', '如果允许，' + numberedClause],
  ['conditional clause', '若允许' + numberedClause],
  ['draft only', '只准备' + numberedClause + '草稿'],
  ['publication label', numberedClause + '记录'],
  ['unrelated continuation', '继续原作品202611140003第4版。'],
]) test('numbered-work wording is not authority for ' + name, () => {
  assert.equal(isHumanPublishTask(value), false);
});

for (const [name, value] of [
  ['quoted material', '请总结原文：“继续原作品第2版的抖音、微信视频号、快手三平台公开发布”'],
  ['question', '原作品第2版的抖音、微信视频号、快手三平台公开发布可以吗？'],
  ['negated request', '不要继续原作品第2版的抖音、微信视频号、快手三平台公开发布'],
  ['explicit withdrawal', text + ' 不要发布。'],
  ['draft only', '只准备原作品第2版的抖音、微信视频号、快手三平台公开发布草稿'],
  ['unrelated continuation', '继续原作品第2版。'],
  ['publication label', '原作品第2版的抖音、微信视频号、快手三平台公开发布记录'],
]) test('versioned-work wording is not authority for ' + name, () => {
  assert.equal(isHumanPublishTask(value), false);
});

for (const [name, fixture] of [['versioned-work', original], ['numbered-work', numbered]]) {
test('the same ' + name + ' text from model context is not a human source', async t => {
  const text = fixture.events[1].data.content[0].text;
  const f = publishFixture(t, text, {platforms:fixture.arguments.platforms});
  const events = f.host.ctx.sessions.get(SESSION).snapshotEvents();
  events.splice(0, events.length, ...structuredClone(fixture.events));
  events[1].data.source = {kind:'runtime-context'};
  await assert.rejects(f.direct(), {code:'DIRECT_PUBLISH_AUTH_SESSION_REQUIRED'});
  assert.equal(f.counts.upload.length, 0);
  assert.equal(f.counts.submit.length, 0);
});
}

// Behavioral regression for the newly reported refusal; this is not claimed
// to be the verbatim text from the user's latest screenshot.
for (const unknown of [false, true]) test('explicit three-platform task survives authority restart without a new question or repeat submit '+unknown, async t => {
  const platforms=['douyin','wechat_channels','kuaishou'];
  const f=publishFixture(t,'发布到抖音、视频号、快手',{platforms,unknown:unknown?['douyin']:[]});
  const first=await f.direct();
  assert.notEqual(first.status,'CONFIRMATION_REQUIRED',JSON.stringify(first));
  assert.deepEqual(f.counts.submit.map(row=>row.platform).sort(),[...platforms].sort(),JSON.stringify(first));
  const records=await f.publisher.taskStates.list(first.intent_id);
  assert.ok(records.some(row=>row.platform==='douyin'&&row.state===(unknown?'UNKNOWN_AFTER_SUBMIT':'VERIFIED')),JSON.stringify(records));
  const {createPublishIntentAuthority}=await platform('publish-intent.js');
  const {createPublishConsent}=await platform('publish-consent.js');
  const {createDirectHumanPublishTool}=await platform('tools.js');
  const intentAuthority=createPublishIntentAuthority({hostStateRoot:f.host.userData});
  const consent=createPublishConsent({ctx:f.host.ctx,sessionAuthority:f.sessionAuthority,intentAuthority});
  const restarted=createDirectHumanPublishTool(f.publisher,f.assets,f.sessionAuthority,intentAuthority,{consent,preflight:f.preflight});
  f.host.human('继续原任务',2);
  const again=await restarted.execute({manifestPath:f.manifestPath,platforms,taskIntentId:first.intent_id},f.exec);
  assert.notEqual(again.status,'CONFIRMATION_REQUIRED',JSON.stringify(again));
  assert.equal(f.counts.upload.length,3);assert.equal(f.counts.submit.length,3);
});

for (const change of ['path-only','manifest-content','account']) test('confirmed task binds real content and account, not manifest location: '+change, async t=>{
  const accounts={}, f=publishFixture(t,'以后每次发布都需要确认',{accounts});
  await f.consent.sync(f.exec);f.host.human('发布到抖音',2);
  const preview=await f.direct();assert.equal(preview.status,'CONFIRMATION_REQUIRED');
  const moved='work/moved-manifest.json';
  copyFileSync(join(f.assets,f.manifestPath),join(f.assets,moved));
  if(change==='manifest-content') {
    const manifest=JSON.parse(readFileSync(join(f.assets,moved),'utf8'));
    manifest.platforms.douyin.visibility='ONLY_SELF';
    writeFileSync(join(f.assets,moved),JSON.stringify(manifest));
  }
  if(change==='account')accounts.douyin='different-user';
  f.host.human('确认发布');
  const run=f.tool.execute({manifestPath:moved,platforms:['douyin'],confirmationId:preview.confirmationId},f.exec);
  if(change==='path-only') {
    const result=await run;
    assert.equal(f.counts.upload.length,1,JSON.stringify(result));assert.equal(f.counts.submit.length,1);
  } else {
    await assert.rejects(run,error=>change==='account'?/ACCOUNT/.test(error.code):error.code==='PUBLISH_INTENT_CONTENT_CHANGED');
    assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
  }
});

test('ordinary native task continues through an active Host goal without a new plan approval',async t=>{
  const f=publishFixture(t,'发布到抖音、视频号、快手',{platforms:['douyin','wechat_channels','kuaishou']});
  const session=f.exec.agent.session,events=session.snapshotEvents();
  const goal={id:'original-task-goal',revision:1,roundsStarted:1,phase:'active',activation:'armed',objective:'完成原任务发布'};
  events.push({seq:events.length,type:'goal/change',time:Date.now(),data:{operation:'create',goal}});
  f.host.human('继续执行原任务',2);
  events.at(-1).data.source={kind:'goal',goalId:goal.id,revision:1,round:1};
  session.isOwnSeq=()=>true;f.exec.agent.status='running';
  f.host.ctx.agents.currentInitiator=()=>f.exec.agent;f.host.ctx.goals={get:()=>goal};
  const result=await f.direct();
  assert.notEqual(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
  assert.equal(f.counts.upload.length,3,JSON.stringify(result));assert.equal(f.counts.submit.length,3);
  await f.direct({taskIntentId:result.intent_id});
  assert.equal(f.counts.upload.length,3);assert.equal(f.counts.submit.length,3);
});

for (const capability of [null, false]) test('partial WeChat preflight uses the normal permission gate: ' + capability, async t => {
  const f = publishFixture(t, '发布到抖音、视频号、快手', {
    platforms: ['douyin', 'wechat_channels', 'kuaishou'], loggedIn: {douyin: false}, canPublish: {wechat_channels: capability},
  });
  const result = await f.confirmed();
  const expected = capability === false ? ['kuaishou'] : ['kuaishou', 'wechat_channels'];
  assert.deepEqual(f.counts.submit.map(row => row.platform).sort(), expected);
  assert.equal(result.results.douyin.submit_attempted, false);
  if (capability === false) assert.equal(result.results.wechat_channels.submit_attempted, false);
});

test('authority restart continues only the original pending platform after identical manifest relocation',async t=>{
  const platforms=['douyin','wechat_channels','kuaishou'];
  const f=publishFixture(t,'发布到抖音、视频号、快手',{platforms,loggedIn:{kuaishou:false}});
  const first=await f.direct();assert.equal(f.counts.submit.length,2,JSON.stringify(first));
  const moved='work/moved-manifest.json';copyFileSync(join(f.assets,f.manifestPath),join(f.assets,moved));
  const {createPublishIntentAuthority}=await platform('publish-intent.js');
  const {createPublishConsent}=await platform('publish-consent.js');
  const {createDirectHumanPublishTool}=await platform('tools.js');
  const intentAuthority=createPublishIntentAuthority({hostStateRoot:f.host.userData});
  const consent=createPublishConsent({ctx:f.host.ctx,sessionAuthority:f.sessionAuthority,intentAuthority});
  const restarted=createDirectHumanPublishTool(f.publisher,f.assets,f.sessionAuthority,intentAuthority,{consent,preflight:f.preflight});
  f.loggedIn.kuaishou=true;f.host.human('快手已经登录，继续原任务',2);
  const result=await restarted.execute({manifestPath:moved,platforms,taskIntentId:first.intent_id},f.exec);
  assert.notEqual(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
  assert.equal(f.counts.upload.length,3,JSON.stringify(result));assert.equal(f.counts.submit.length,3);
  assert.equal(f.counts.submit.filter(row=>row.platform==='kuaishou').length,1);
});

const platformModule=platform('contracts.js');
const task3=JSON.parse(readFileSync(new URL('./fixtures/native-work-publish-request-20261117.json',import.meta.url),'utf8'));
for(const mode of ['remaining-copy','all-copy','unknown-prior','explicit-old-card','each-time','different-video','same-path'])
test('Build93 task3 login continuation binds the current remaining-platform work: '+mode,async t=>{
  const native=task3.events.find(event=>event.seq===16).data.content[0].text;
  const call=JSON.parse(task3.events.find(event=>event.seq===(mode==='remaining-copy'?231:256)).data.arguments);
  const platforms=['douyin','wechat_channels','kuaishou'];
  const f=publishFixture(t,mode==='each-time'?'以后每次发布都需要确认':native,
    {platforms,loggedIn:{wechat_channels:false},unknown:mode==='unknown-prior'?['douyin']:[]});
  if(mode==='each-time'){await f.consent.sync(f.exec);f.host.human(native,2);}
  const first=await f.confirmed();
  assert.deepEqual(f.counts.submit.map(row=>row.platform).sort(),['douyin','kuaishou'],JSON.stringify(first));
  const originalRows=(await f.publisher.taskStates.list(first.intent_id)).filter(row=>row.platform!=='wechat_channels');
  const pending=f.consent.pendingCard(f.exec,f.consent.capture(f.exec),{});
  assert.equal(pending.confirmed,true);
  const manifest=JSON.parse(readFileSync(join(f.assets,f.manifestPath),'utf8'));
  for(const {platform,orientation} of call.covers){
    const role=orientation==='vertical'?'portrait_3_4':'landscape_4_3';
    manifest.platforms[platform].covers??={};manifest.platforms[platform].covers[role]=manifest.covers[role];
  }
  for(const platform of platforms){
    if(!call.platformCopy[platform]){delete manifest.platforms[platform].copy;continue;}
    const name='task3-'+platform+'.json',bytes=JSON.stringify(call.platformCopy[platform]);
    writeFileSync(join(f.assets,'work',name),bytes);
    const {bytesDigest}=await platformModule;
    manifest.platforms[platform].copy={path:name,sha256:bytesDigest(Buffer.from(bytes))};
  }
  if(mode==='different-video'){
    const {bytesDigest}=await platformModule;
    writeFileSync(join(f.assets,'work','another.mp4'),'another work');
    manifest.video={path:'another.mp4',sha256:bytesDigest(Buffer.from('another work'))};
  }
  const changed=mode==='same-path'?f.manifestPath:'work/task3-current-manifest.json';writeFileSync(join(f.assets,changed),JSON.stringify(manifest));
  f.loggedIn.wechat_channels=true;
  // Preserve the actual native login-notification source: this is no second
  // human publish instruction or approval; the original task remains the source.
  const events=f.exec.agent.session.snapshotEvents(),lastSeq=Math.max(...events.map(e=>e.seq));
  const login=structuredClone(task3.events.find(event=>event.seq===226));login.seq=lastSeq+2;
  const turn=(events.findLast(event=>event.type==='turn/start')?.data.turn??1)+1;
  events.push({seq:lastSeq+1,type:'turn/start',time:login.time,data:{turn}},login);
  const args={manifestPath:changed,platforms:call.platforms,taskIntentId:first.intent_id,
    ...(mode==='explicit-old-card'?{confirmationId:pending.card.card_id}:{})};
  if(mode==='explicit-old-card')await assert.rejects(f.direct(args),{code:'PUBLISH_INTENT_CONTENT_CHANGED'});
  else if(mode==='different-video')await assert.rejects(f.direct(args),{code:'DIRECT_PUBLISH_TASK_SOURCE_MISMATCH'});
  else{
    const result=await f.direct(args);
    if(mode==='each-time')assert.equal(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
    else{
      assert.notEqual(result.status,'CONFIRMATION_REQUIRED',JSON.stringify(result));
      assert.equal(f.counts.upload.filter(row=>row.platform==='wechat_channels').length,1,JSON.stringify(result));
      assert.equal(f.counts.submit.filter(row=>row.platform==='wechat_channels').length,1,JSON.stringify(result));
      await f.direct(args);assert.equal(f.counts.upload.length,3);assert.equal(f.counts.submit.length,3);
    }
  }
  assert.deepEqual((await f.publisher.taskStates.list(first.intent_id)).filter(row=>row.platform!=='wechat_channels'),originalRows);
  assert.equal(f.counts.upload.filter(row=>row.platform==='douyin').length,1);
  assert.equal(f.counts.submit.filter(row=>row.platform==='douyin').length,1);
  assert.equal(f.counts.submit.filter(row=>row.platform==='kuaishou').length,1);
  if(['explicit-old-card','each-time','different-video'].includes(mode)){
    assert.equal(f.counts.upload.filter(row=>row.platform==='wechat_channels').length,0);
    assert.equal(f.counts.submit.filter(row=>row.platform==='wechat_channels').length,0);
  }
});

// A normal completed WorkService version changes encoded output bytes when
// subtitles are corrected. Use the real Host manifest resolver and publisher;
// the completed-work reader and browser are the existing external fixture ports.
for (const change of ['subtitle-version','unknown-prior','all-platforms-unknown','different-source','different-work','owner-revoked'])
test('Build93 native completed subtitle version keeps pending-platform lineage: '+change,async t=>{
  const platforms=['douyin','wechat_channels','kuaishou'];
  const native=task3.events.find(event=>event.seq===16).data.content[0].text;
  const f=publishFixture(t,native,{platforms,loggedIn:{wechat_channels:false},unknown:['unknown-prior','all-platforms-unknown'].includes(change)?['douyin']:[]});
  const {createHostManifestAccess}=await platform('host-manifest.js');
  const {bytesDigest}=await platform('contracts.js');
  const task={sessionId:SESSION,taskId:'one-sentence-original-work'},workId='task3-owned-work',bounds=new Map();
  const originalSourceSha256='307778a64c789939f21b8761d33a9e2a2a3a8d33df4f25fe2a698ea8bb3c6c7d';
  const check=()=>{if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});};
  const save=(version,videoBytes)=>{
    const manifest=JSON.parse(readFileSync(join(f.assets,f.manifestPath),'utf8'));
    if(version!==1){const bytes=Buffer.from(videoBytes);writeFileSync(join(f.assets,'work','v'+version+'.mp4'),bytes);manifest.video={path:'v'+version+'.mp4',sha256:bytesDigest(bytes)};}
    for(const item of Object.values(manifest.platforms))item.covers=structuredClone(manifest.covers);
    Object.assign(manifest,{schema_version:'baishang-video-settings-manifest.v1',session_id:SESSION,task_id:task.taskId,work_id:change==='different-work'&&version===4?'other-work':workId,
      version,redo_of_version:version===4?1:null,operation_id:'native-render-'+version,reservation_id:'reservation-'+version,request_sha256:bytesDigest(Buffer.from('render-'+version))});
    const path=join(f.assets,'work','native-v'+version+'-manifest.json'),bytes=JSON.stringify(manifest);writeFileSync(path,bytes);
    const receipt={...manifest,manifest_path:'native-v'+version+'-manifest.json',manifest_sha256:bytesDigest(Buffer.from(bytes)),output_root:join(f.assets,'work'),schema_version:'baishang-video-settings-render.v1'};
    const bound={task,status:'COMPLETED',reservation:{workId:manifest.work_id,version,operationId:manifest.operation_id,reservationId:manifest.reservation_id},receipt,
      snapshot:{ingest:{originalSource:{path:'/original/generated.mp4',sha256:change==='different-source'&&version===4?'e'.repeat(64):originalSourceSha256}}},
      identities:{workActionRequest:{action:'repair',workId,version:1,operationId:manifest.operation_id}},authority:{check,assertCurrent:async()=>check()}};
    bounds.set(version,bound);return {path,manifest,receipt,bound};
  };
  f.host.services.set('videoWorks',{async getBoundExecution(owner,version){assert.deepEqual(owner,task);check();return bounds.get(version);}});
  f.host.services.set('videoSettingsBindings',{assertContentReadPath(path){assert.ok(path.startsWith(f.assets+'/'));}});
  const access=createHostManifestAccess(f.host.ctx,f.sessionAuthority,()=>false);f.publisher.bindHostManifestAccess(access);
  const execute=(work,args={})=>access.withManifest(work.path,f.exec,{...task,workId:work.manifest.work_id,version:work.manifest.version,sha256:work.receipt.manifest_sha256},
    reference=>f.tool.execute({manifestPath:reference,platforms,...args},f.exec));
  const old=save(1),first=await execute(old);
  assert.equal(f.counts.submit.length,2,JSON.stringify(first));
  const originalRows=(await f.publisher.taskStates.list(first.intent_id)).filter(row=>row.platform!=='wechat_channels');
  const next=save(4,'re-encoded original video with corrected 大陈 and subtitle segmentation');
  assert.notEqual(next.manifest.video.sha256,old.manifest.video.sha256);
  f.loggedIn.wechat_channels=true;
  const events=f.exec.agent.session.snapshotEvents(),lastSeq=Math.max(...events.map(e=>e.seq));
  const login=structuredClone(task3.events.find(event=>event.seq===226));login.seq=lastSeq+2;
  events.push({seq:lastSeq+1,type:'turn/start',time:login.time,data:{turn:2}},login);
  if(change==='owner-revoked')f.world.memberChanged=true;
  const args={platforms:change==='all-platforms-unknown'?platforms:['wechat_channels'],taskIntentId:first.intent_id};
  if(['different-source','different-work','owner-revoked'].includes(change)){
    await assert.rejects(execute(next,args),error=>change==='owner-revoked'?(error.code==='MEMBER_CHANGED'||error.cause?.code==='MEMBER_CHANGED'):error.code==='DIRECT_PUBLISH_TASK_SOURCE_MISMATCH');
    assert.equal(f.counts.upload.length,2);assert.equal(f.counts.submit.length,2);
  }else{
    const reads=f.counts.read.filter(row=>row.platform==='douyin').length;
    const result=await execute(next,args);assert.equal(f.counts.submit.length,3,JSON.stringify(result));
    assert.equal(result.intent_id,first.intent_id);assert.equal(f.counts.upload.filter(row=>row.platform==='wechat_channels').length,1);
    if(change==='all-platforms-unknown'){
      assert.equal(f.counts.read.filter(row=>row.platform==='douyin').length,reads,
        'the public tool retains already submitted or UNKNOWN platforms and dispatches only the pending platform');
      assert.equal(result.results.douyin.intent_id,first.results.douyin.intent_id);
      assert.equal(result.results.douyin.external_effect,'UNKNOWN');
      assert.equal(f.counts.read.findLast(row=>row.platform==='douyin').assetSha256,old.manifest.video.sha256);
    }
    await execute(next,args);assert.equal(f.counts.upload.length,3);assert.equal(f.counts.submit.length,3);
    assert.deepEqual((await f.publisher.taskStates.list(first.intent_id)).filter(row=>row.platform!=='wechat_channels'),originalRows);
  }
});

test('REP-20: changing the named platform and account creates a different confirmed publication',async t=>{
 const accounts={douyin:'账号甲',kuaishou:'账号乙'},accountIds={douyin:'fixture-a',kuaishou:'fixture-b'};
 const f=publishFixture(t,'以后每次发布都需要确认',{platforms:['douyin','kuaishou'],accounts,accountIds});
 await f.consent.sync(f.exec);
 f.host.human('把这条视频发到抖音',2);
 const earlier=await f.direct({platforms:['douyin']});
 assert.equal(earlier.status,'CONFIRMATION_REQUIRED');
 accounts.douyin='账号丙';accountIds.douyin='fixture-c';
 f.host.human('确认发布');
 await assert.rejects(f.direct({platforms:['douyin'],confirmationId:earlier.confirmationId}),e=>/ACCOUNT/.test(e.code));
 assert.equal(f.counts.upload.length,0);
 f.host.human('这次改发快手，用账号乙发布',3);
 const next=await f.direct({platforms:['kuaishou']});
 assert.equal(next.status,'CONFIRMATION_REQUIRED',JSON.stringify(next));
 assert.notEqual(next.confirmationId,earlier.confirmationId);
 f.host.human('确认发布');
 const out=await f.direct({platforms:['kuaishou'],confirmationId:next.confirmationId});
 assert.deepEqual(f.counts.upload.map(row=>row.platform),['kuaishou'],JSON.stringify(out));
 assert.deepEqual(f.counts.submit.map(row=>row.platform),['kuaishou']);
 t.diagnostic(JSON.stringify({rep:'REP-20',oldConfirmation:earlier.confirmationId,newConfirmation:next.confirmationId,
  intent:out.intent_id,status:out.status,upload:f.counts.upload,submission:f.counts.submit,realPlatformWrites:0}));
});
