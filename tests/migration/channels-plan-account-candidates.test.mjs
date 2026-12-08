import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtemp,mkdir,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {platform as load} from './one-sentence-prd-t6-r1-modules.mjs';

const {createDirectHumanPublisher,DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA}=await load('direct-human-publisher.js');
const {createPublishIntentAuthority}=await load('publish-intent.js');
const {canonicalDigest,bytesDigest}=await load('contracts.js');
const {mountPublisher}=await load('index.js');
const platform='wechat_channels',sessionId='session-channels-source',accountId='sphTestAccount1',accountName='作品原创账号';
const owner={memberId:'source-member',platformOrigin:'https://membership.example'};
const header={id:sessionId,accountOwner:owner},humanId='original-human-message',turn=2;
const origin={human_message_id:humanId,turn};
const canonical=v=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):Array.isArray(v)?v.map(canonical):v;

async function source(t, preflight=null){
  const root=await realpath(await mkdtemp(join(tmpdir(),'channels-account-source-')));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const put=async(path,obj)=>{const text=JSON.stringify(obj);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);return bytesDigest(Buffer.from(text));};
  const id='1'.repeat(32),rootId='2'.repeat(64),manifest='3'.repeat(64),video='4'.repeat(64),pkg='source-work',manifestPath='work/manifest.json';
  const key=Buffer.alloc(32,7), intent={schema_version:'publish-intent.v2',intent_id:id,session_id:sessionId,origin,scope:{kind:'TASK'},clicking_user:{id:owner.memberId},package_id:pkg,manifest_path:manifestPath,manifest_sha256:manifest,video_sha256:video,platforms:[platform],preflight_accounts:{[platform]:accountName},preflight_account_ids:{[platform]:accountId}};
  const signed={intent,signature:createHmac('sha256',key).update(JSON.stringify(canonical(intent))).digest('hex')};
  const originalPath=join(root,'publish-intent','intents',id+'.json');
  await put(originalPath,signed);
  const receiptId=canonicalDigest({schema:'baishang-publish-task-child.v1',root_id:rootId,platform,attempt:1});
  const child={schema_version:'baishang-publish-task-child.v1',root_id:rootId,intent_id:receiptId,platform,attempt:1,input_digest:'5'.repeat(64),package_id:pkg,manifest_path:manifestPath,manifest_sha256:manifest,source_video_sha256:video,origin_human_message_id:humanId,origin_turn:turn,human_message_id:humanId,turn};
  await put(join(root,'publish-task-children',rootId,platform+'-1.json'),child);
  const claimPath=join(root,'direct-human-claims',receiptId+'.json');
  const claim={schema_version:'baishang-direct-human-publish-claim.v1',intent_id:receiptId,requested_platforms:[platform],manifest_path:manifestPath,manifest_sha256:manifest,source_video_sha256:video,task_root_id:rootId,task_child_attempt:1,human_message_id:humanId,turn};
  const claimHash=await put(claimPath,claim);
  const confirmed={schema_version:'baishang-confirmed-publication-account.v1',confirmation_intent_id:id,confirmation_intent_sha256:canonicalDigest(intent),session_id:sessionId,platform,package_id:pkg,manifest_sha256:manifest,source_video_sha256:video,account:{name:accountName,id:accountId}};
  const receipt={schema_version:DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA,intent_id:receiptId,requested_platforms:[platform],manifest_path:manifestPath,manifest_sha256:manifest,source_video_sha256:video,package_id:pkg,task_child:child,confirmed_accounts:{[platform]:confirmed},durable_single_message_claim:{path:claimPath,sha256:claimHash}};
  const receiptPath=join(root,'direct-human-receipts',receiptId+'.json');await put(receiptPath,receipt);
  const events=[{seq:0,type:'turn/start',data:{turn}},{seq:1,type:'user/message',data:{id:humanId,role:'user',source:{kind:'user'}}}];
  const s=new Map(),ctx={get:k=>s.get(k),provide:(k,v)=>s.set(k,v),on:()=>()=>{},effect:()=>{},tools:{register:()=>()=>{}},agents:{},sessions:{}};
  s.set('sessionQuery',{readSession:async()=>({session:header,events,inheritedEventCount:0})});
  s.set('membershipSession',{captureBusinessSession:()=>({accountOwner:owner,assertCurrent(){}})});
  const publisher=createDirectHumanPublisher({workspaceRoot:root,hostStateRoot:root,adapter:()=>{throw Error('offline source cannot access adapter');}});
  const intentAuthority=createPublishIntentAuthority({hostStateRoot:root,secretProvider:async()=>key});
  await mountPublisher(ctx,publisher,root,async()=>{},intentAuthority,{preflight});
  return {ctx,s,receiptId,events,signed,receipt,claim,put,originalPath,receiptPath,claimPath,
    list:(scope={})=>s.get('platformPublishReadback').listChannelsAccountCandidates({sessionId,...scope})};
}
test('only the original member and local source event can select the signed channels account',async t=>{
 const f=await source(t);
 assert.deepEqual(await f.list(),[{platform,accountId,accountName,sourceSessionId:sessionId,sourceIntentId:'1'.repeat(32),sourceReceiptId:f.receiptId}]);
 f.s.set('membershipSession',{captureBusinessSession:()=>({accountOwner:{...owner,memberId:'other'},assertCurrent(){}})});
 await assert.rejects(f.list);
});
test('a mismatched target, invalid signature, missing source event or changed claim yields no choice',async t=>{
 const f=await source(t);
 const event=f.events.pop();assert.deepEqual(await f.list(),[]);f.events.push(event);
 await f.put(f.originalPath,{...f.signed,signature:'0'.repeat(64)});assert.deepEqual(await f.list(),[]);await f.put(f.originalPath,f.signed);
 await f.put(f.receiptPath,{...f.receipt,package_id:'different-work'});assert.deepEqual(await f.list(),[]);await f.put(f.receiptPath,f.receipt);
 await f.put(f.claimPath,{...f.claim,manifest_path:'another-work'});assert.deepEqual(await f.list(),[]);
});

test('an authenticated signature from another clicking member cannot supply the current session candidate',async t=>{
 const f=await source(t);
 const intent={...f.signed.intent,clicking_user:{id:'other-member'}};
 const signature=createHmac('sha256',Buffer.alloc(32,7)).update(JSON.stringify(canonical(intent))).digest('hex');
 await f.put(f.originalPath,{intent,signature});
 const prior=f.receipt.confirmed_accounts[platform];
 await f.put(f.receiptPath,{...f.receipt,confirmed_accounts:{[platform]:{...prior,confirmation_intent_sha256:canonicalDigest(intent)}}});
 assert.deepEqual(await f.list(),[]);
});

test('the confirmed read plan can choose the current Channels identity with no publication history', async t => {
  const checkedAt = '2026-12-03T05:00:00.000Z', planId = 'schedule-confirmed-read';
  const version = 'd'.repeat(64), scope = { planId, version };
  let inspection = { status: 'READY', accountId, accountName, checkedAt }, calls = 0;
  let invalidate = false;
  const f = await source(t, { async browserAction({action, platform: selected, assertCurrent}) {
    assert.equal(action, 'checkBrowser'); assert.equal(selected, platform); assertCurrent(); calls++;
    if (invalidate) f.s.set('sessionQuery', {readSession: async () => ({session: header, events: [], inheritedEventCount: 0})});
    return inspection;
  }});
  f.events.length = 0;
  assert.deepEqual(await f.list(), []); assert.equal(calls, 0);
  const observed = status => ({platform, accountId, accountName, sourceSessionId: sessionId,
    observation: {kind: 'checkBrowser', platform, accountId, accountOwner: owner, sessionId, planId, version, checkedAt, status}});
  assert.deepEqual(await f.list(scope), [observed('READY')]);
  inspection = {...inspection, status: 'CANNOT_PUBLISH'};
  assert.deepEqual(await f.list(scope), [observed('CANNOT_PUBLISH')]);
  inspection = {...inspection, status: 'LOGIN_REQUIRED'};
  assert.deepEqual(await f.list(scope), []);
  inspection = {...inspection, status: 'READY', accountId: null};
  assert.deepEqual(await f.list(scope), []);
  inspection = {...inspection, accountId}; invalidate = true;
  await assert.rejects(() => f.list(scope), error => error.code === 'PUBLISH_ACCOUNT_SOURCE_UNAVAILABLE');
  assert.equal(calls, 5);
});

test('a temporary browser failure retains independently verified historical candidates', async t => {
  const f = await source(t, {browserAction: async () => {throw new Error('browser closed');}});
  assert.deepEqual(await f.list({planId: 'schedule-confirmed-read', version: 'd'.repeat(64)}), await f.list());
});
