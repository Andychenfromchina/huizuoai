// A resume that stopped in an unfinished stage can be attempted again under the user's explicit continuation. The
// message that authorized the task stays the authority; the same continuation cannot be replayed; a message that is
// not an explicit continuation, a submitted intent and the stop after a repeated error behave as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './douyin-owned-first-covers.test.mjs';
import {startScheduledPublish} from './scheduled-edit-publish-fixture.mjs';

const REPLAY = 'DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED';

async function stalled(t,options) {
  const f = await fixture(t,options), complete = f.adapter.completeBoundCompose;
  let attempts = 0;
  f.adapter.completeBoundCompose = async () => { attempts++; throw Object.assign(new Error('stage failed'), {code: 'DOUYIN_UPLOAD_BOUND_COMPOSE_PROOF_UNCERTAIN'}); };
  const args = {platform: 'douyin', intentId: f.intentId, confirmationId: f.continuation.confirmationId};
  const resume = () => f.call(f.resume.name, args).catch(error => ({refused: error.code ?? error.message}));
  f.reply(options?.remember?'确认发布，记住我的发布授权':'确认发布');
  const first = await resume();
  assert.equal(first.result?.code, 'DOUYIN_UPLOAD_BOUND_COMPOSE_PROOF_UNCERTAIN', JSON.stringify(first));
  return {...f, resumeName:f.resume.name, resume, attempts: () => attempts, restore: () => { f.adapter.completeBoundCompose = complete; }, origin: first.task_child.human_message_id, firstId: first.resume_id};
}

for(const scheduled of [false,true])test('an explicit continuation attempts the unfinished stage again under the original authority'+(scheduled?' (scheduled)':''), async t => {
  const f = await stalled(t,scheduled?{startScheduled:startScheduledPublish}:undefined);
  assert.equal((await f.resume()).refused, REPLAY, 'the same message cannot be replayed');
  assert.equal(f.attempts(), 1);
  f.reply('继续');
  const again = await f.resume();
  assert.equal(again.refused, undefined, JSON.stringify(again));
  assert.equal(f.attempts(), 2, 'the stage was attempted once more');
  assert.equal(again.task_child.human_message_id, f.origin, 'the authorizing message is unchanged');
  assert.notEqual(again.resume_id, f.firstId);
  const stopped = await f.resume();
  assert.equal(stopped.status, 'NEEDS_SUPPORT', JSON.stringify(stopped));
  assert.equal(stopped.upload_attempted, false);
  assert.equal(stopped.submit_attempted, false);
  assert.equal(stopped.external_writes_performed, false);
  assert.equal(f.attempts(), 2);
  assert.deepEqual([f.counts.upload, f.counts.submit], [1, 0]);
  assert.deepEqual(await (await import('node:fs/promises')).readFile(f.originalPath), f.originalBytes);
});

test('a message that is not an explicit continuation of the publication gains no new attempt', async t => {
  const f = await stalled(t);
  // A question, a complaint and an instruction to continue local work are refused as a replay of the original message;
  // a hold is honoured by the existing chat cancellation.
  for (const [text, refusal] of [['为什么还没发出去', REPLAY], ['继续剪辑', REPLAY], ['我已删除原草稿，请修软件', REPLAY], ['先别继续发布', 'PUBLISH_CANCELLED_IN_CHAT']]) {
    f.h.human(text);
    assert.equal((await f.resume()).refused, refusal, text);
  }
  assert.equal(f.attempts(), 1);
  assert.deepEqual([f.counts.upload, f.counts.submit], [1, 0]);
});

test('the stop after a repeated error and the single submission are kept', async t => {
  const f = await stalled(t);
  f.reply('继续'); await f.resume();
  f.h.human('继续发布抖音');
  const third = await f.resume();
  assert.equal(third.status, 'NEEDS_SUPPORT', JSON.stringify(third));
  assert.equal(third.upload_attempted, false);
  assert.equal(third.submit_attempted, false);
  assert.equal(third.external_writes_performed, false);
  assert.equal(f.attempts(), 2);
  assert.deepEqual([f.counts.upload, f.counts.submit], [1, 0]);
  // A stage that then succeeds submits once; later continuations never submit again.
  const g = await stalled(t);
  g.restore(); g.h.human('继续');
  const done = await g.resume();
  assert.equal(done.result?.status, 'SUBMITTED', JSON.stringify(done));
  assert.deepEqual([g.counts.upload, g.counts.submit], [1, 1]);
  g.h.human('继续发布'); await g.resume();
  g.h.human('继续'); await g.resume();
  assert.deepEqual([g.counts.upload, g.counts.submit], [1, 1]);
});

test('only an instruction to continue the publication counts as an explicit continuation', async () => {
  const {isExplicitPublishContinuation} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
  for (const text of ['继续', '继续发布', '继续发布抖音', '接着做完']) assert.equal(isExplicitPublishContinuation(text), true, text);
  for (const text of ['为什么还没发出去', '继续剪辑', '先别继续发布', '重新发布到抖音', '已经退出代理，现在进行下载', '', null])
    assert.equal(isExplicitPublishContinuation(text), false, String(text));
});

test('scheduled draft confirmation cannot authorize a different account even with its own preview',async t=>{
  const f=await fixture(t,{startScheduled:startScheduledPublish,resumeAccount:'other-account'});
  f.reply('确认发布');
  const args={platform:'douyin', intentId:f.intentId, confirmationId:f.continuation.confirmationId};
  await assert.rejects(f.call(f.resume.name,args),{code:'PUBLISH_INTENT_ACCOUNT_UNVERIFIED'});
  assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
});

test('only the confirmed scheduled draft can finish once when the user continues without repeating a card ID',async t=>{
  const f=await stalled(t,{startScheduled:startScheduledPublish});
  f.restore();
  f.reply('继续');
  const args={platform:'douyin',intentId:f.intentId};
  const done=await f.call(f.resumeName,args);
  assert.equal(done.result?.status,'SUBMITTED',done.status);
  f.reply('继续');
  await f.call(f.resumeName,args);
  assert.deepEqual([f.counts.upload,f.counts.submit],[1,1]);
});

for(const [kind,code] of Object.entries({
  notice:'SCHEDULE_TASK_SOURCE_UNBOUND',pause:'SCHEDULE_TASK_SOURCE_UNBOUND',
  revoke:'PUBLISH_CANCELLED_IN_CHAT',unknown:'PUBLISH_INTENT_TASK_MISMATCH',changed:'DIRECT_PUBLISH_ASSET_HASH_MISMATCH',
}))test('scheduled resume refuses '+kind,async t=>{
  const f=await fixture(t,{startScheduled:startScheduledPublish});
  const args={platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId};
  const call=()=>f.call(f.resume.name,args);
  const wait=await call();
  assert.equal(wait.status,'CONFIRMATION_REQUIRED');
  assert.equal(wait.confirmationId,f.continuation.confirmationId);
  if(kind==='notice')f.reply.notify();
  else f.reply(kind==='revoke'?'撤销发布授权':'确认发布');
  if(kind==='pause')f.reply.pause();
  if(kind==='unknown')args.intentId='1'.repeat(64);
  if(kind==='changed')await f.tamperCover();
  await assert.rejects(call,{code});
  assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
});

test('a confirmed preview cannot replace a revoked plan grant',async t=>{
  const f=await stalled(t,{startScheduled:startScheduledPublish});
  const grant=JSON.parse(f.originalBytes).confirmed_accounts.douyin.confirmation_intent_id;
  await f.intentAuthority.revokeInChat({intentId:grant});
  f.reply('继续');
  assert.equal((await f.resume()).refused,'PUBLISH_INTENT_PLAN_MISMATCH');
  assert.equal(f.attempts(),1);
  assert.deepEqual([f.counts.upload,f.counts.submit],[1,0]);
});

for(const scheduled of [false,true]) {
  for(const text of ['继续发布视频号','继续，只发视频号','继续视频号','继续，抖音先别发','继续，除了抖音','继续视频号，抖音已经提交了','继续，只发视频号和快手','继续，视频号',
    '继续，只发视频号，抖音已经提交了','继续，视频号，抖音已经提交了','继续，只发视频号，抖音发布成功了',
    '继续视频号 抖音已提交','抖音发布成功了，继续视频号','继续，只发视频号抖音已经提交了',
    '继续，抖音已经提交了','继续，抖音进度如何','继续，只发视频号，改发抖音','继续，不要发抖音','继续，先不发抖音',
    '抖音已提交，继续只发视频号','继续只发视频号','继续仅发快手','继续只发抖音吗？','继续只发抖音，抖音已经提交了','继续除了抖音以外的平台',
    '继续发布“视频号”','继续，只发小红书','继续发抖音，先不要提交','继续，抖音，稍后再发']) {
    test('a continuation cannot submit another platform '+text+' scheduled='+scheduled,async t=>{
      const f=await stalled(t,scheduled?{startScheduled:startScheduledPublish}:undefined);
      f.restore();
      f.reply(text);
      const named=await f.resume();
      t.diagnostic(JSON.stringify({text,scheduled,refused:named.refused,resume:f.counts.resume,submit:f.counts.submit}));
      assert.deepEqual([f.attempts(),f.counts.resume,f.counts.upload,f.counts.submit],[1,0,1,0],JSON.stringify(named));
      const answer=await f.call(f.resumeName,{platform:'douyin',intentId:f.intentId}).catch(e=>({refused:e.code}));
      assert.ok(answer.refused || answer.status==='CONFIRMATION_REQUIRED');
      assert.deepEqual([f.counts.resume,f.counts.upload,f.counts.submit],[0,1,0]);
    });
  }
  for(const text of ['继续发布抖音','继续抖音','继续，只发抖音',
    '继续抖音，视频号已经提交了','继续，只发抖音，视频号发布成功了','继续，抖音，视频号已提交',
    '继续抖音 视频号已提交','视频号发布成功了，继续抖音','继续，只发抖音视频号已经提交了','继续发布抖音和快手',
    '快手已提交，继续只发抖音','继续只发抖音','继续仅发布抖音','继续发抖音，视频号还在审核','继续原任务','接着做完']) {
    test('a continuation naming the confirmed platform finishes once '+text+' scheduled='+scheduled,async t=>{
      const f=await stalled(t,scheduled?{startScheduled:startScheduledPublish}:undefined);
      f.restore();
      f.reply(text);
      const done=await f.resume();
      assert.equal(done.result?.status,'SUBMITTED',JSON.stringify(done));
      await f.resume();
      assert.deepEqual([f.counts.resume,f.counts.upload,f.counts.submit],[1,1,1]);
    });
  }
}

for(const scheduled of [false,true]){
 for(const withId of [false,true])test('requested preview requires a fresh human reply for the same draft scheduled='+scheduled+' locator='+withId,async t=>{
  const f=await stalled(t,scheduled?{startScheduled:startScheduledPublish}:undefined);
  f.restore();
  const call=confirmationId=>f.call(f.resumeName,{platform:'douyin',intentId:f.intentId,...(confirmationId?{confirmationId}:{})}).catch(e=>({refused:e.code}));
  f.reply(withId?'请继续发布抖音这条视频，先展示新确认卡':'继续发抖音，先给我看确认卡');
  const preview=await call(withId?f.continuation.confirmationId:null);
  assert.equal(preview.status,'CONFIRMATION_REQUIRED',preview.refused);
  assert.notEqual(preview.confirmationId,f.continuation.confirmationId);
  await call(f.continuation.confirmationId);
  assert.equal((await call(preview.confirmationId)).confirmationId,preview.confirmationId);
  f.reply('继续');
  await call(f.continuation.confirmationId);
  assert.equal((await call(preview.confirmationId)).status,'CONFIRMATION_REQUIRED');
  assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
  f.reply('确认发布');
  const done=await call(preview.confirmationId);
  assert.equal(done.result?.status,'SUBMITTED',done.refused??done.result?.code??done.status);
  await call(preview.confirmationId);
  assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,1,1]);
 });
 for(const text of ['继续发布视频号这条视频，先展示新确认卡','继续发布抖音，先不要提交'])test('requested preview cannot release '+text+' scheduled='+scheduled,async t=>{
  const f=await stalled(t,scheduled?{startScheduled:startScheduledPublish}:undefined);
  f.restore();f.reply(text);
  const v=await f.resume();
  assert.ok(v.refused||v.status==='CONFIRMATION_REQUIRED');
  assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
 });
}

test('requested preview overrides a remembered grant and the old card until the new reply',async t=>{
 const f=await stalled(t,{remember:true});
 f.restore();
 const old=f.continuation.confirmationId;
 assert.equal((await f.intentAuthority.intentForCard(old)).approval_scope,'CONVERSATION');
 f.reply('继续发抖音，先给我看看新的确认卡');
 const preview=await f.resume();
 assert.equal(preview.status,'CONFIRMATION_REQUIRED',preview.refused);
 assert.notEqual(preview.confirmationId,old);
 const call=()=>f.call(f.resumeName,{platform:'douyin',intentId:f.intentId});
 assert.equal((await call()).confirmationId,preview.confirmationId);
 f.reply('继续');
 await f.resume();
 assert.equal((await call()).confirmationId,preview.confirmationId);
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
 f.reply('确认发布');
 assert.equal((await call()).result?.status,'SUBMITTED');
 await f.resume();
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,1,1]);
});

test('requested preview cannot spend an old card without the conversation preview service',async t=>{
 const {createDirectHumanResumeComposeTool}=await import('../../app/input/packages/dsh-platform-publish/lib/tools.js');
 const f=await stalled(t);
 f.restore();
 const tool=createDirectHumanResumeComposeTool(f.publisher,f.root+'/workspace',f.sessionAuthority,f.intentAuthority);
 f.h.ctx.tools.register({...tool,name:'resume_without_consent'});
 f.reply('继续发抖音，先展示新确认卡');
 await assert.rejects(f.call('resume_without_consent',{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId}),{code:'CONFIRMATION_REQUIRED'});
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
});

// Recreate all publishing services, retaining only the fixture's ordinary
// session, grant store, original private work files and simulated adapter.
async function reopenResume(t,f,name) {
 const {platform}=await import('./one-sentence-prd-t6-r1-modules.mjs');
 const {createPublishConsent}=await platform('publish-consent.js');
 const {createPublishSessionAuthority}=await platform('publish-session-authority.js');
 const {createPublishIntentAuthority}=await platform('publish-intent.js');
 const {createDirectHumanPublisher}=await platform('direct-human-publisher.js');
 const {createPublishPreflight}=await platform('publish-preflight.js');
 const {createDirectHumanResumeComposeTool}=await platform('tools.js');
 const ctx=f.h.ctx, hostStateRoot=f.h.userData, workspaceRoot=f.root+'/workspace';
 const sessionAuthority=createPublishSessionAuthority(ctx);
 const intentAuthority=createPublishIntentAuthority({hostStateRoot,secretProvider:async()=>Buffer.alloc(32,64)});
 const consent=createPublishConsent({ctx,sessionAuthority,intentAuthority});
 const publisher=createDirectHumanPublisher({workspaceRoot,hostStateRoot,adapter:f.adapter});
 publisher.bindHostManifestAccess(f.access);
 t.after(()=>publisher.close());
 const preflight=createPublishPreflight({adapter:f.adapter,fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1/fixture'})})});
 const tool=createDirectHumanResumeComposeTool(publisher,workspaceRoot,sessionAuthority,intentAuthority,{consent,preflight});
 ctx.tools.register({...tool,name});
 return {publisher,call:confirmationId=>f.call(name,{platform:'douyin',intentId:f.intentId,...(confirmationId?{confirmationId}:{})})};
}

for(const locator of ['old','new','none'])test('requested preview survives service reopen and a remembered preference, locator='+locator,async t=>{
 const f=await stalled(t,{remember:true});
 f.restore();
 const old=f.continuation.confirmationId;
 assert.equal((await f.intentAuthority.intentForCard(old)).approval_scope,'CONVERSATION');
 f.reply('继续发抖音，先给我看看新的确认卡');
 const preview=await f.resume();
 assert.equal(preview.status,'CONFIRMATION_REQUIRED');
 await f.publisher.close();
 const next=await reopenResume(t,f,'reopened');
 f.reply('继续');
 const waiting=await next.call({old,new:preview.confirmationId}[locator]);
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
 assert.equal(waiting.status,'CONFIRMATION_REQUIRED');
 assert.notEqual(waiting.confirmationId,preview.confirmationId);
 f.reply('确认发布');
 const done=await next.call(waiting.confirmationId);
 assert.equal(done.result?.status,'SUBMITTED');
 await next.call(waiting.confirmationId).catch(e=>e.code);
 await next.publisher.close();
 const again=await reopenResume(t,f,'after_submission');
 await again.call(waiting.confirmationId).catch(e=>e.code);
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,1,1]);
 assert.deepEqual(await (await import('node:fs/promises')).readFile(f.originalPath),f.originalBytes);
});

test('requested preview includes the original continuation summary without a saved preference',async t=>{
 const f=await fixture(t,{noPreference:true});
 assert.equal(f.continuation.status,'CONFIRMATION_REQUIRED');
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
 f.reply('确认发布');
 const done=await f.call(f.resume.name,{platform:'douyin',intentId:f.intentId,confirmationId:f.continuation.confirmationId});
 assert.equal(done.result.status,'SUBMITTED');
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,1,1]);
});

test('requested preview cannot claim persistence after a dropped write or use remembered approval on retry',async t=>{
 const f=await stalled(t,{remember:true});
 f.restore();
 const store=f.h.services.get('credentials'),write=store.modifyRecord;
 store.modifyRecord=async()=>undefined;
 f.reply('继续发抖音，先展示确认卡');
 assert.equal((await f.resume()).refused,'PUBLISH_CONSENT_SAVE_UNCONFIRMED');
 store.modifyRecord=write;
 f.reply('继续');
 const waiting=await f.call(f.resumeName,{platform:'douyin',intentId:f.intentId});
 assert.equal(waiting.status,'CONFIRMATION_REQUIRED');
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
});

test('requested preview store read failure and owner change never use the old preference',async t=>{
 const f=await stalled(t,{remember:true});
 f.restore();f.reply('继续发抖音，先展示确认卡');
 assert.equal((await f.resume()).status,'CONFIRMATION_REQUIRED');
 await f.publisher.close();
 const next=await reopenResume(t,f,'check_owner');
 const store=f.h.services.get('credentials'),read=store.readRecord;
 store.readRecord=key=>key.includes('/review-')?Promise.reject(Object.assign(new Error('read failed'),{code:'EIO'})):read(key);
 f.reply('继续');
 await assert.rejects(next.call(),{code:'EIO'});
 store.readRecord=read;f.world.memberChanged=true;
 await assert.rejects(next.call(),{code:'SESSION_QUERY_PERSISTENCE_FAILED',message:/identity or service changed/});
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
});

test('requested preview prevents an unrelated question from becoming a recovery attempt after reopen',async t=>{
 const f=await stalled(t,{remember:true});
 f.restore();
 await f.publisher.close();
 const next=await reopenResume(t,f,'question');
 f.reply('为什么还没发出去');
 await assert.rejects(next.call(f.continuation.confirmationId),{code:REPLAY});
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
 f.reply('继续发布抖音');
 assert.equal((await next.call()).result.status,'SUBMITTED');
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,1,1]);
});

test('requested preview accepts a work and destination between action and card, not a quoted example',async t=>{
 const {requestsPublishPreview}=await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
 assert.equal(requestsPublishPreview('引用：请先展示另一件作品的抖音发布确认卡'),false);
 assert.equal(requestsPublishPreview('请发布抖音，标题改为“先展示原任务续接确认摘要”'),false);
 assert.equal(requestsPublishPreview('不用展示确认卡，直接发布抖音'),false);
 const {publishFixture}=await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
 for(const platform of ['douyin','kuaishou']){
  const name=platform==='douyin'?'抖音':'快手';
  const f=publishFixture(t,'请先展示另一件作品的'+name+'发布确认卡',{platforms:[platform]});
  const card=await f.direct();
  assert.equal(card.status,'CONFIRMATION_REQUIRED');
  assert.deepEqual([f.counts.upload.length,f.counts.submit.length],[0,0]);
 }
});

for(const reopened of [false,true])test('login before requested preview of an unfinished stage preserves the original draft, reopened='+reopened,async t=>{
 const f=await stalled(t,{remember:true});
 f.restore();
 const ready=f.adapter.preflight;
 f.adapter.preflight=async()=>({loggedIn:false,canPublish:false});
 f.adapter.openLoginPage=async()=>({opened:true});
 f.reply('继续发布抖音，先展示确认卡');
 assert.equal((await f.resume()).status,'LOGIN_REQUIRED');
 f.adapter.preflight=ready;
 let call=id=>f.call(f.resumeName,{platform:'douyin',intentId:f.intentId,confirmationId:id});
 if(reopened){
  await f.publisher.close();
  call=(await reopenResume(t,f,'after_login')).call;
 }
 f.reply('继续');
 const shown=await call(f.continuation.confirmationId);
 assert.equal(shown.status,'CONFIRMATION_REQUIRED');
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,0,0]);
 f.reply('确认发布');
 assert.equal((await call(shown.confirmationId)).result.status,'SUBMITTED');
 await call(shown.confirmationId).catch(e=>e.code);
 assert.deepEqual([f.counts.upload,f.counts.resume,f.counts.submit],[1,1,1]);
 assert.deepEqual(await (await import('node:fs/promises')).readFile(f.originalPath),f.originalBytes);
});
