import assert from 'node:assert/strict';
import test from 'node:test';
import * as validator from '../../app/input/packages/dsh-delivery-results/lib/validator.js';

const intent='d'.repeat(64),root='b'.repeat(64),video='a'.repeat(64),proof='e'.repeat(64);
const source={version:'V2',task_id:'local-a',platforms:[{platform:'kuaishou',account:'原账号',submission:{intent_id:intent}}]};
const payload={platforms:[{name:'快手',submitted_video_sha256:video}],files:[{kind:'video',sha256:video}]};
const item={platform:'kuaishou',account:'原账号',workId:'work-1',taskId:'local-a',version:2,intentId:intent,rootIntentId:root,videoSha256:video,submissionState:'SUBMITTED',publicVerification:'UNKNOWN',lastObservedAt:'2026-12-01T11:56:12.923Z',verificationBlockedReason:'ORIGINAL_ROW_NOT_VERIFIED',lastPublicEvidence:{status:'PUBLISHED_VERIFIED',intentId:intent,at:'2026-12-01T11:26:27.785Z',evidenceId:proof}};
test('reported status shows the later observation and retains the earlier proof only for the bound input',()=>{
 const summaries=validator.reportPublicationObservations(source,payload,[item]);
 assert.equal(summaries.length,1);
 for(const value of [item.submissionState,item.publicVerification,item.lastObservedAt,item.verificationBlockedReason,item.lastPublicEvidence.at,root,intent,proof])assert.ok(summaries[0].text.includes(value),value);
 assert.equal(summaries[0].platform,'kuaishou');
 for(const changed of [{account:'other'},{taskId:'other'},{version:3},{intentId:root},{platform:'douyin'},{videoSha256:'0'.repeat(64)}])
   assert.deepEqual(validator.reportPublicationObservations(source,payload,[{...item,...changed}]),[]);
 assert.deepEqual(validator.reportPublicationObservations({...source,platforms:[{platform:'kuaishou',account:'原账号'}]},payload,[item]),[]);
});
