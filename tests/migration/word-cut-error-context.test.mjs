import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {errorContext,normalizeToolResult} from '../../app/agent-host/lib/tool-errors.mjs';

const source=readFileSync(new URL('../../core/packages/settings/video-settings/src/validation.ts',import.meta.url),'utf8');
const start=source.indexOf('function safeMediaErrorDetails('),end=source.indexOf('\n/**',start);
const project=vm.runInNewContext('('+stripTypeScriptTypes(source.slice(start,end))+')');
const details={stage:'editing',conflictWordIndex:7,wordStart:1.25,wordEnd:1.5,frameRate:'30000/1001',speed:1.2,
 coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64),
 requestedRanges:[{startSeconds:1.3,endSeconds:2}],alignedRanges:[[1.3013,2.002]],rangesTruncated:false,automaticSnap:'NOT_APPLIED'};
const plain=x=>JSON.parse(JSON.stringify(x));

test('word-cut facts survive both shared projection and native/returned Host errors',()=>{
 for(const code of ['EDIT_WORD_CROSSES_CUT','SELECTION_CROSSES_WORD','CLIP_EDGE_CROSSES_WORD']){
  const projected=plain(project({details},code));assert.deepEqual(projected,details);
  for(const isError of [false,true]){
   const error={code,details:projected,execution:{state:'UNKNOWN'},retryable:false};
   const result=isError?{isError:true,text:'Error: '+code,error:{info:error}}:{isError:false,value:{ok:false,error}};
   const normalized=JSON.parse(normalizeToolResult({tool:'video_settings',result}).text).error;
   assert.deepEqual(normalized.details,details);assert.equal(normalized.retryable,false);
   assert.deepEqual(normalized.execution,{state:'UNKNOWN'});
  }
 }
});
test('bounded timing projection omits raw worker fields and malformed or oversized values',()=>{
 const malformed={...details,wordStart:NaN,wordEnd:-1,conflictWordIndex:1.5,speed:0,
  frameRate:'/Users/private',sourceSha256:'secret',requestedRanges:Array(5).fill({startSeconds:0,endSeconds:1}),
  alignedRanges:[[0,Infinity]],automaticSnap:'APPLIED',raw:'/Users/private',argv:['secret']};
 const safe=plain(project({details:malformed},'EDIT_WORD_CROSSES_CUT'));
 const host=errorContext({code:'EDIT_WORD_CROSSES_CUT',details:malformed}).details;
 assert.deepEqual(host,safe);
 for(const field of ['wordStart','wordEnd','conflictWordIndex','speed','frameRate','sourceSha256','requestedRanges','alignedRanges','automaticSnap','raw','argv'])assert.equal(safe[field],undefined);
 assert.equal(project({details},'UNRELATED'),undefined);
});
test('NOT_STARTED word-selection guidance is retained while UNKNOWN never grants retry',()=>{
 const base={code:'SELECTION_CROSSES_WORD',field:'selectionPlan.ranges[0].startSeconds',expected:'whole word boundary',hint:'按原词边界修正',details};
 const safe=errorContext({...base,execution:{state:'NOT_STARTED'}});
 assert.equal(safe.field,base.field);assert.equal(safe.hint,base.hint);
 const unknown=errorContext({...base,execution:{state:'UNKNOWN'}});
 assert.equal(unknown.retryable,false);assert.doesNotMatch(unknown.hint,/重新提交|重新调用/);
});
