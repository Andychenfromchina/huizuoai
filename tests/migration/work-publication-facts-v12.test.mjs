import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {publishFixture} from './one-sentence-prd-t6-r1-publish-fixture.mjs';
import {SESSION} from './one-sentence-prd-t6-r1-modules.mjs';
import {archivedKuaishouReport,harvestPublicationResults} from '../../app/input/packages/dsh-delivery-results/lib/work-tool-binding.js';
import {summarizePublicationRows} from '../../app/input/packages/dsh-delivery-results/lib/publication-status.js';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
test('a retained current-account result proves observation, not public status on a specific account',async t=>{
  const f=publishFixture(t,'发布快手',{platforms:['kuaishou'],accountIds:{kuaishou:'ks-test-id'}});
  const path=join(f.assets,f.manifestPath),manifest=JSON.parse(await readFile(path));
  Object.assign(manifest,{schema_version:'baishang-video-settings-manifest.v1',task_id:manifest.package_id,work_id:'test-work',session_id:SESSION,version:2});
  manifest.platforms.kuaishou.covers=manifest.covers;
  await writeFile(path,JSON.stringify(manifest));
  const task=await f.confirmed(),child=task.child_intents.kuaishou.intent_id,source=await readFile(join(f.host.userData,'direct-human-receipts',child+'.json'));
  const initial=JSON.parse(source),root=initial.task_child.root_id;
  const b={rootIntentId:root,intentId:child,originalReceiptSha256:sha(source),workId:manifest.work_id,taskId:manifest.task_id,
    version:2,platform:'kuaishou',account:'current_session',packageId:manifest.package_id,
    manifestSha256:initial.manifest_sha256,videoSha256:initial.source_video_sha256};
  const version={version:2,operationId:'cut-2',receipt:{schema_version:'baishang-video-settings-render.v1',work_id:manifest.work_id,
    session_id:SESSION,task_id:manifest.task_id,version:2,operation_id:'cut-2',manifest_sha256:b.manifestSha256},identities:{publications:[b]},
    artifacts:[{kind:'video',sha256:b.videoSha256}]};
  const work={workId:manifest.work_id,task:{taskId:manifest.task_id,sessionId:SESSION},versions:[version]};
  const raw={schema_version:'baishang-management-status-read.v1',intent_id:child,platform:'kuaishou',manifest_path:f.manifestPath,
    package_id:manifest.package_id,manifest_sha256:b.manifestSha256,source_video_sha256:b.videoSha256,status:'PUBLISHED_VERIFIED',
    observed_at:new Date().toISOString(),inspection:{identity_verified:false},external_writes_performed:false,upload_attempted:false,submit_attempted:false};
  const bytes=JSON.stringify(raw),dir=join(f.host.userData,'status-read-receipts');
  await mkdir(dir,{recursive:true});const statusPath=join(dir,'2026-12-01T09-32-13-338Z-'+randomUUID()+'.json');
  await writeFile(statusPath,bytes);
  const value={...raw,receipt_persisted:true,receipt:{sha256:sha(bytes),path:statusPath}};
  const read=(v=value,w=work)=>harvestPublicationResults({works:[w],value:v,publishReceiptRoot:f.host.userData,check(){}});
  const before=structuredClone(f.counts),[row]=await read();
  assert.equal(row.payload.publicationBinding.intentId,child);assert.equal(row.payload.publicationBinding.rootIntentId,root);
  assert.equal(row.payload.status,'UNKNOWN');assert.equal(row.payload.evidence.reported_status,'PUBLISHED_VERIFIED');
  assert.equal(row.payload.reason,'CURRENT_ACCOUNT_UNVERIFIED');assert.equal(row.observedAt,raw.observed_at);
  for(const altered of [{intent_id:null},{intent_id:'0'.repeat(64)},{source_video_sha256:'a'.repeat(64)},{package_id:'other'}])
    assert.deepEqual(await read({...value,...altered}),[]);
  for(const altered of [{work_id:'different'},{session_id:'other'},{version:3},{task_id:'other'},{operation_id:'later'}])
    assert.deepEqual(await read(value,{...work,versions:[{...version,receipt:{...version.receipt,...altered}}]}),[]);
  await assert.rejects(()=>read({...value,receipt:{...value.receipt,sha256:'0'.repeat(64)}}),{code:'PUBLICATION_BINDING_CHANGED'});
  await assert.rejects(()=>read(value,{...work,versions:[{...version,identities:{publications:[{...b,account:'other-account'}]}}]}),{code:'PUBLICATION_BINDING_CHANGED'});
  assert.deepEqual(f.counts,before);
});
test('submission, last public proof and subsequent reads are independent per original attempt',()=>{
  const common={rootIntentId:'root-1',intentId:'child-1',platform:'kuaishou',account:'account',videoSha256:'a'.repeat(64)};
  const rows=[{...common,status:'SUBMITTED_PROCESSING',at:'2026-12-01T08:55:01Z',evidenceId:'submit'}];
  const at=i=>new Date(Date.UTC(2026,11,1,9,i)).toISOString();
  for(const [i,reason] of [[1,null],[2,'ORIGINAL_ROW_NOT_VERIFIED'],[3,'MANAGEMENT_READ_UNCERTAIN'],[4,null]]){
    const status=reason?'UNKNOWN':'PUBLISHED_VERIFIED';
    rows.push({...common,status,at:at(i),evidenceId:'read-'+i,managementVerification:reason?null:status,read:{verified:!reason,reason},reason});
    const result=summarizePublicationRows(rows),latest=result.at(-1);
    assert.equal(latest.submissionState,'SUBMITTED');assert.equal(latest.publicVerification,status);assert.equal(latest.lastObservedAt,at(i));
    assert.equal(latest.lastPublicEvidence.at,at(reason?1:i));assert.equal(latest.verificationBlockedReason,reason);
    if(reason)assert.equal(result[1].laterRead.evidenceId,'read-'+i);else assert.equal(result[1].laterRead,undefined);
  }
  for(const altered of [{intentId:'other'},{rootIntentId:'other'},{account:'other'},{videoSha256:'b'.repeat(64)},{platform:'douyin'},{intentId:null}]){
    const [foreign]=summarizePublicationRows([{...common,...altered,status:'UNKNOWN'},...rows]);assert.equal(foreign.lastPublicEvidence,null);
  }
});

test('old root-only reads require the unique first child, the exact bytes and an independent current visibility check',async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os');
  const root=await mkdtemp(join(tmpdir(),'prior-kuaishou-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  async function save(folder,name,body){
    const path=join(root,folder,name+'.json'),bytes=JSON.stringify(body);
    await mkdir(join(root,folder),{recursive:true});
    await writeFile(path,bytes);
    return {path,sha256:sha(bytes),persisted:true};
  }
  const intent=sha('child'),parent=sha('root'),platform='kuaishou',session_id='source-session';
  const manifest={manifest_path:'run/manifest.json',manifest_sha256:sha('manifest'),package_id:'package',source_video_sha256:sha('video')};
  const slot={intent_id:intent,attempt:1,input_digest:sha('input')};
  const child=await save('direct-human-receipts',intent,{schema_version:'baishang-direct-human-publish-receipt.v3',...manifest,intent_id:intent,
    task_child:{...slot,...manifest,root_id:parent,platform},confirmed_accounts:{kuaishou:{...manifest,session_id,platform,
      confirmation_intent_sha256:sha('confirmation'),account:{name:'same display name'}}}});
  const b={intentId:intent,rootIntentId:parent,platform,account:'current_session',version:2,workId:'work',taskId:'task',
    packageId:manifest.package_id,manifestSha256:manifest.manifest_sha256,videoSha256:manifest.source_video_sha256,originalReceiptSha256:child.sha256};
  const work={cwd:root,workId:b.workId,task:{sessionId:session_id,taskId:b.taskId}};
  const version={version:2,operationId:'cut',identities:{publications:[b]},artifacts:[{kind:'video',sha256:b.videoSha256}],
    receipt:{schema_version:'baishang-video-settings-render.v1',work_id:b.workId,task_id:b.taskId,session_id,version:2,operation_id:'cut',
      output_root:join(root,'run'),manifest_path:'manifest.json',manifest_sha256:b.manifestSha256}};
  await save('publish-task-results',parent,{schema_version:'baishang-publish-task-result.v1',intent_id:parent,...manifest,
    child_intents:{kuaishou:slot},results:{kuaishou:{intent_id:intent,effective_manifest_path:manifest.manifest_path,effective_manifest_sha256:b.manifestSha256}}});
  const state={schema_version:'huizuo-publish-task-state.v1',platform,task_id:parent,intent_id:intent,attempt:1,prior_attempts:[],submit_actions:1,
    work:{package_id:b.packageId,video_sha256:b.videoSha256}};
  const setState=changes=>save('publish-task-state/'+parent,platform,{...state,...changes});
  await setState({});
  const first={schema_version:'baishang-management-status-read.v1',...manifest,platform,external_writes_performed:false,upload_attempted:false,submit_attempted:false,
    observed_at:'2026-12-01T11:26:27.785Z',status:'PUBLISHED_VERIFIED',inspection:{read_completed:true,session_verified:true,operator_verified:true,
      list_root_verified:true,rows_truncated:false,duplicate_found:true,visible_result_status:'PUBLISHED_VERIFIED',final_publication_verified:true,identity_verified:false}};
  async function pin(r){return {...r,receipt_persisted:true,publish_task:{task_id:parent,manifestPath:manifest.manifest_path,platforms:{kuaishou:{publication:'PUBLISHED'}}},
    receipt:await save('status-read-receipts','2026-12-01T11-26-27-785Z-'+randomUUID(),r)};}
  const value=await pin(first),read=changes=>archivedKuaishouReport({work,version,root,check(){},value,...changes});
  const prior=await read({});
  assert.equal(prior.status,'UNKNOWN');assert.equal(prior.reason,'CURRENT_ACCOUNT_UNVERIFIED');
  assert.equal(prior.archivedReport.status,'PUBLISHED_VERIFIED');
  const empty={...first,observed_at:'2026-12-01T11:56:12.923Z',status:'MANAGEMENT_INSPECTED',inspection:{...first.inspection,
    duplicate_found:false,final_publication_verified:false,visible_result_status:null,result_set_complete:true,management_proof_samples:3,
    management_row_count:0,management_negative_proof:'EXPLICIT_EMPTY_STABLE'}};
  assert.equal((await read({value:await pin(empty)})).archivedReport.status,'NO_MATCH');
  assert.equal((await read({value:await pin({...empty,inspection:{...empty.inspection,result_set_complete:false}})})).archivedReport.status,'UNKNOWN');
  for(const change of [{intent_id:intent},{publish_task:{...value.publish_task,task_id:sha('other')}},{manifest_sha256:sha('other')},
    {receipt:{...value.receipt,sha256:sha('other')}},{upload_attempted:true}])assert.equal(await read({value:{...value,...change}}),undefined);
  assert.equal(await read({version:{...version,identities:{publications:[b,b]}}}),undefined);
  assert.equal(await read({work:{...work,task:{...work.task,sessionId:'another'}}}),undefined);
  const id=sha(parent+':'+platform+':'+intent),followup={kind:'publish-followup',followupId:id,rootIntentId:parent,childIntentId:intent,
    platform,state:'FINAL',outcome:'PUBLISHED',receiptSha256:sha('later pinned read')};
  await save('publish-followups',id,{schema_version:'publish-followup.v1',id,session_id,root_intent_id:parent,child_intent_id:intent,platform,
    manifest_path:manifest.manifest_path,state:'FINAL',final_outcome:'PUBLISHED',notified:'2026-12-01T11:50:04.337Z',
    checks:[{at:'2026-12-01T11:50:00.573Z',outcome:'PUBLISHED',visible_result_status:'PUBLISHED_VERIFIED',receipt_sha256:followup.receiptSha256}]});
  assert.equal((await read({value:undefined,followup})).archivedReport.kind,'FOLLOWUP_STARTED');
  assert.equal(await read({value:undefined,followup:{...followup,receiptSha256:sha('other')}}),undefined);
  for(const changed of [{attempt:2},{submit_actions:0},{prior_attempts:[{}]},{intent_id:sha('different')}]){
    await setState(changed);assert.equal(await read({}),undefined);
  }
});
