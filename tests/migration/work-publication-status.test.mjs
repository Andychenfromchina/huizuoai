import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {applyArchivedPublicationReceipt,applyPublicationReceipt,applyPublicationSubmitAttempt} from '../../app/input/packages/dsh-delivery-results/lib/publication-status.js';

const binding={intentId:'root',manifestSha256:'manifest',videoSha256:'video',packageId:'package'};
const receipt={schema_version:'baishang-publish-task-result.v1',intent_id:'root',manifest_sha256:'manifest',source_video_sha256:'video',package_id:'package',
  child_intents:{douyin:{intent_id:'one'},wechat_channels:{intent_id:'two'},kuaishou:{intent_id:'three'}},
  results:{douyin:{intent_id:'one',status:'SUBMITTED',submit_attempted:true,submission_ref:'receipt',management_status:'UNDER_REVIEW'},
    wechat_channels:{intent_id:'two',status:'UNCERTAIN',submit_attempted:true},kuaishou:{intent_id:'three',status:'FAILED',submit_attempted:false}}};

test('original receipt projects independent platform outcomes',()=>{
  const items=[];applyPublicationReceipt(items,receipt,binding);
  assert.deepEqual(items.map(row=>row.status),['SUBMITTED','UNKNOWN_AFTER_SUBMIT','NOT_SUBMITTED']);
  assert.equal(items[0].managementVerification,'UNDER_REVIEW');
  applyPublicationReceipt(items,receipt,binding);assert.equal(items.length,3);
});
test('different artifact, manifest, package or intent never projects into this card',()=>{
  for(const field of Object.keys(binding)){
    const items=[];applyPublicationReceipt(items,receipt,{...binding,[field]:'other'});assert.deepEqual(items,[]);
  }
});

test('a committed submit projection requires the matching active child, platform, work and action',()=>{
  const attempt={platform:'kuaishou',intentId:'new-child'};
  const state={schema_version:'huizuo-publish-task-state.v1',task_id:binding.intentId,platform:'kuaishou',
    intent_id:'new-child',work:{package_id:binding.packageId,video_sha256:binding.videoSha256},submit_actions:1};
  const items=[{platform:attempt.platform,intentId:attempt.intentId,status:'NOT_SUBMITTED'}];
  applyPublicationSubmitAttempt(items,binding,attempt,state);
  assert.deepEqual(items.map(row=>row.status),['UNKNOWN_AFTER_SUBMIT']);
  for(const changes of [{task_id:'other'},{intent_id:'old-child'},{platform:'douyin'},{work:{...state.work,video_sha256:'other'}},
    {work:{...state.work,package_id:'other'}},{submit_actions:0},{schema_version:'untrusted'}]){
    const view=[];applyPublicationSubmitAttempt(view,binding,attempt,{...state,...changes});assert.deepEqual(view,[]);
  }
  const verified=[{platform:attempt.platform,intentId:attempt.intentId,status:'PUBLISHED_VERIFIED',evidenceId:'management-row'}];
  const before=structuredClone(verified);applyPublicationSubmitAttempt(verified,binding,attempt,state);assert.deepEqual(verified,before);
});

test('a child retained in an aggregate from another manifest does not describe this version',()=>{
  const mixed=structuredClone(receipt);mixed.results.douyin.effective_manifest_sha256='other';
  const rows=[];applyPublicationReceipt(rows,mixed,binding);
  assert.deepEqual(rows.map(item=>item.platform),['wechat_channels','kuaishou']);
});

test('work card retains the latest verified management row of the same attempt across unrelated and inconclusive reads', () => {
  let client;
  runInNewContext(readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8'), {
    window: {__ModuleLoader__: {load: ({factory}) => { client = factory(() => ({})); }}},
  });
  const initial = {platform:'wechat_channels',account:'current_session',intentId:'two',videoSha256:'video',
    status:'UNKNOWN_AFTER_SUBMIT',managementVerification:null,at:'2026-11-30T04:05:00Z'};
  const present = {...initial,status:'SUBMITTED_PRESENT',managementVerification:'SUBMITTED_PRESENT',at:'2026-11-30T04:08:00Z'};
  const inconclusive = {...initial,status:'UNKNOWN',at:'2026-11-30T04:10:00Z'};
  const records = [initial, present, inconclusive];
  const current = rows => [...client.workCardContracts.currentPublicationRows(rows).values()][0];
  assert.equal(current(records),present);
  for (const status of ['PLATFORM_REJECTED','REMOVED']) {
    const later = {...present,status,managementVerification:status,at:'2026-11-30T04:12:00Z'};
    assert.equal(current([...records,later,present,inconclusive]),later);
    const anotherAttempt = {...initial,intentId:'new'};
    assert.equal(current([later,anotherAttempt]),anotherAttempt);
  }
});

test('earlier Kuaishou no-write history requires an exact prefile receipt; the selected successor retains its own outcome', async () => {
  const id = digit => digit.repeat(64);
  const bound={...binding,intentId:id('a'),manifestSha256:id('b'),videoSha256:id('c'),accounts:{kuaishou:'account'}};
  const previous=id('1'), current=id('2'), path='__huizuo_work_manifest__/test.json';
  const agg={...receipt,intent_id:bound.intentId,package_id:bound.packageId,manifest_path:path,
    manifest_sha256:bound.manifestSha256,source_video_sha256:bound.videoSha256,
    child_intents:{kuaishou:{intent_id:current,attempt:2}},results:{kuaishou:{intent_id:current,status:'FAILED',
      file_selection_attempted:true,submit_attempted:false,effective_manifest_sha256:bound.manifestSha256}}};
  const ledger={schema_version:'huizuo-publish-task-state.v1',task_id:bound.intentId,intent_id:current,platform:'kuaishou',
    attempt:2,state:'FILE_SELECTED',work:{package_id:bound.packageId,video_sha256:bound.videoSha256},
    prior_attempts:[{intent_id:previous,state:'FAILED_NO_WRITE',attempt:1}]};
  const child={schema_version:'baishang-publish-task-child.v1',root_id:bound.intentId,platform:'kuaishou',attempt:1,
    intent_id:previous,package_id:bound.packageId,manifest_sha256:bound.manifestSha256,manifest_path:path,source_video_sha256:bound.videoSha256};
  const file={schema_version:'baishang-direct-human-publish-receipt.v3',intent_id:previous,manifest_path:path,manifest_sha256:bound.manifestSha256,
    package_id:bound.packageId,source_video_sha256:bound.videoSha256,task_child:child,requested_platforms:['kuaishou'],submit_attempted:false,
    results:{kuaishou:{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',status:'FAILED',phase:'UPLOAD',external_effect:'NOT_APPLIED',
      upload_attempt_count:1,automatic_external_retry_performed:false,file_selection_attempted:false,upload_started:false,submit_attempted:false,
      diagnostic_snapshot:{schema_version:'kuaishou-before-file-diagnostic.v1',stage:'INITIAL_MANAGEMENT_READ',resuming_bound:false,
        file_selection_attempted:false,action_page_created:false,upload_started:false,submit_attempted:false,source_video_sha256:bound.videoSha256,source_video_byte_size:200}}}};
  async function view(change=()=>{}) {
    const [aggregate,state,original]=structuredClone([agg,ledger,file]);change(aggregate,state,original);
    const items=[];
    await applyPublicationReceipt(items,aggregate,bound,async(folder,ref)=>{
      if(folder==='publish-task-state' && ref===bound.intentId+'/kuaishou')return state;
      if(folder==='direct-human-receipts' && ref===previous)return original;
      throw Error('unexpected attempt read');
    });
    return items;
  }
  const [live]=await view();
  assert.equal(live.status,'NOT_SUBMITTED');
  assert.equal(live.attempt,2);
  assert.deepEqual(live.priorNoWriteAttempts,[{attempt:1,intentId:previous}]);
  for(const change of [
    (a,s,o)=>{o.results.kuaishou.file_selection_attempted=true;},
    (a,s,o)=>{o.results.kuaishou.diagnostic_snapshot.action_page_created=true;},
    (a,s,o)=>{delete o.results.kuaishou.diagnostic_snapshot;},
    (a,s,o)=>{o.results.kuaishou.submit_attempted=true;},
    (a,s,o)=>{o.task_child.root_id=id('f');},(a,s,o)=>{o.source_video_sha256=id('d');},
    (a,s,o)=>{o.manifest_path='different-version';},(a,s,o)=>{o.task_child.manifest_sha256=id('e');},
    (a,s)=>{s.work.package_id='other';},(a,s)=>{s.intent_id=id('3');},
    (a,s)=>{s.prior_attempts[0].state='UNKNOWN_AFTER_SUBMIT';},
  ]) {
    const [row]=await view(change);assert.equal(row.status,'NOT_SUBMITTED');assert.equal(row.priorNoWriteAttempts,undefined);
  }
});

test('archived receipt scopes siblings and binds each successor to its original platform and attempt',async()=>{
  const old='a'.repeat(64),next='b'.repeat(64),root='c'.repeat(64),path='work-manifest';
  const b={...binding,intentId:root,manifestPath:path,accounts:{kuaishou:'member'},archivedChild:{platform:'kuaishou',intentId:old,attempt:3}};
  const original={...receipt,intent_id:root,manifest_path:path,child_intents:{...receipt.child_intents,kuaishou:{intent_id:next,attempt:4}},
    results:{...receipt.results,kuaishou:{intent_id:next,status:'FAILED',submit_attempted:false}}};
  const state={schema_version:'huizuo-publish-task-state.v1',task_id:root,platform:'kuaishou',intent_id:next,attempt:4,submit_actions:0,
    work:{package_id:b.packageId,video_sha256:b.videoSha256},prior_attempts:[{attempt:3,intent_id:old}]};
  const run=async (aggregateChange={},stateChange={},initial=[])=>{
    const items=structuredClone(initial);
    await applyArchivedPublicationReceipt(items,{...original,...aggregateChange},b,async(folder,id)=>{
      assert.equal(folder,'publish-task-state');assert.equal(id,root+'/kuaishou');return {...state,...stateChange};
    });
    return items;
  };
  const [row]=await run();assert.equal(row.platform,'kuaishou');assert.equal(row.attempt,4);assert.equal(row.status,'NOT_SUBMITTED');
  assert.equal((await run()).length,1,'sibling platforms have no archived binding');
  for(const changes of [{intent_id:old},{platform:'douyin'},{attempt:3},{prior_attempts:[]},{prior_attempts:[{attempt:3,intent_id:next}]}])
    assert.deepEqual(await run({},changes),[]);
  for(const changes of [{manifest_path:'other'},{manifest_sha256:'other'},{package_id:'other'},{source_video_sha256:'other'}])
    assert.deepEqual(await run(changes),[]);
  assert.equal((await run({},{submit_actions:1}))[0].status,'UNKNOWN_AFTER_SUBMIT');
  const positive={platform:'kuaishou',account:'member',videoSha256:b.videoSha256,intentId:next,status:'SUBMITTED',evidenceId:'verified'};
  assert.deepEqual(await run({},{submit_actions:1},[positive]),[positive]);
  const foreign={...positive,status:'UNKNOWN',account:'other'};assert.deepEqual(await run({},{},[foreign]),[foreign]);
});

test('archive rechecks the exact active task row after reading older attempts before exposing any projection',async()=>{
  const old='a'.repeat(64),current='b'.repeat(64),root='c'.repeat(64);
  const b={...binding,intentId:root,manifestPath:'original',accounts:{kuaishou:'member'},
    archivedChild:{platform:'kuaishou',intentId:old,attempt:3}};
  const aggregate={...receipt,intent_id:root,manifest_path:b.manifestPath,child_intents:{kuaishou:{intent_id:current,attempt:4}},
    results:{kuaishou:{intent_id:current,status:'FAILED',submit_attempted:false}}};
  const original={schema_version:'huizuo-publish-task-state.v1',task_id:root,platform:'kuaishou',intent_id:current,
    attempt:4,state:'FILE_SELECTED',submit_actions:0,work:{package_id:b.packageId,video_sha256:b.videoSha256},
    prior_attempts:[{attempt:3,intent_id:old,state:'FAILED_NO_WRITE'}]};
  for(const change of [null,{intent_id:'d'.repeat(64),attempt:5},{submit_actions:1},{state:'UPLOAD_STARTED'},{prior_attempts:[]},'missing']) {
    const items=[{platform:'kuaishou',account:'member',intentId:old,status:'UNKNOWN',videoSha256:b.videoSha256}];
    const before=structuredClone(items),reads=[];
    let latest=structuredClone(original);
    const read=async(folder,id)=>{
      reads.push([folder,id]);
      assert.deepEqual(items,before,'no partial projection before final read');
      if(folder==='publish-task-state')return structuredClone(latest);
      assert.equal(folder,'direct-human-receipts');assert.equal(id,old);
      latest=change==='missing'?null:{...latest,...change};return null;
    };
    await applyArchivedPublicationReceipt(items,aggregate,b,read);
    assert.deepEqual(reads,[['publish-task-state',root+'/kuaishou'],['direct-human-receipts',old],['publish-task-state',root+'/kuaishou']]);
    if(change)assert.deepEqual(items,before);
    else {assert.equal(items.at(-1).intentId,current);assert.equal(items.at(-1).attempt,4);assert.equal(items.at(-1).status,'NOT_SUBMITTED');}
  }
});

test('work card states a later check that confirmed nothing beside the verified row', () => {
  let client;
  runInNewContext(readFileSync(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js', import.meta.url), 'utf8'), {
    window: {__ModuleLoader__: {load: ({factory}) => { client = factory(() => ({})); }}},
  });
  const t = key => ({laterReadUnconfirmed:'{time} 未能确认（{status}）；当前公开状态待核实', UNKNOWN:'状态未知', unknown:'时间未知'})[key] ?? key;
  const {laterReadText} = client.workCardContracts;
  const verified = {platform:'kuaishou',status:'PUBLISHED_VERIFIED',managementVerification:'PUBLISHED_VERIFIED',at:'2026-12-01T09:32:13Z'};
  assert.equal(laterReadText(verified, t), null);
  const text = laterReadText({...verified,laterRead:{status:'UNKNOWN',at:'2026-12-01T11:20:00Z',reason:'ORIGINAL_ROW_NOT_VERIFIED'}}, t);
  assert.match(text, /未能确认（状态未知）；当前公开状态待核实$/u);
  assert.doesNotMatch(text, /\{time\}|\{status\}|时间未知/u);
});
