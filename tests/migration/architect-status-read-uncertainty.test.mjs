import test from 'node:test';
import assert from 'node:assert/strict';
import {platform} from './one-sentence-prd-t6-r1-modules.mjs';
const {publishTaskResult,stateFromLegacyResult}=await platform('publish-task-state.js');

test('uncertain read evidence stays read-only even with an older preflight row',()=>{
  for(const result of [
    {status:'UNRESOLVED',inspection:{remote_effect:'UNKNOWN',evidence:{complete:false}}},
    {status:'READ_UNCERTAIN'}, {status:'MATCH_REQUIRES_REVIEW'}, {status:'REMOTE_EFFECT_PRESENT'},
    {status:'UPLOAD_ACTIVE'},
    {status:'NO_VISIBLE_REMOTE_RESULT',inspection:{remote_effect:'ABSENT',evidence:{complete:false}}},
  ]){
    assert.equal(stateFromLegacyResult(result),'UNKNOWN_AFTER_SUBMIT',result.status);
    const task=publishTaskResult({platforms:['douyin'],records:{douyin:{state:'PREFLIGHT'}},results:{douyin:result}});
    assert.equal(task.platforms.douyin.next,'STATUS_READ_ONLY',result.status);
  }
});

test('complete absence and confirmed publication retain their distinct states',()=>{
  assert.equal(stateFromLegacyResult({status:'NO_VISIBLE_REMOTE_RESULT',inspection:{remote_effect:'ABSENT',evidence:{complete:true}}}),'PREFLIGHT');
  const result={status:'PUBLISHED_VERIFIED',final_publication_verified:true};
  assert.equal(stateFromLegacyResult(result),'VERIFIED');
  const task=publishTaskResult({platforms:['douyin'],records:{douyin:{state:'VERIFIED'}},results:{douyin:{status:'READ_UNCERTAIN'}}});
  assert.equal(task.platforms.douyin.state,'VERIFIED');
});
