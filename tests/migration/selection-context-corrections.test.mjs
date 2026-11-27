import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkDialoguePlan} from '../../packages/settings/video-settings/src/selection-plan-contract.js';

test('all evidenced context corrections apply in one pre-render review',()=>{
 const words=Array.from({length:216},(_,wordIndex)=>({wordIndex,text:'字',startSeconds:wordIndex,endSeconds:wordIndex+1}));
 const corrections=Array.from({length:15},(_,wordIndex)=>({wordIndex,originalText:'字',text:'好',evidence:{kind:'CONTEXT_ONLY',context:'COMMON_WORD',note:'上下文明确的普通词校正'}}));
 const dialogue={task:{sessionId:'session',taskId:'task'},operationId:'operation',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64),
  coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',coverage:'all-words',contextProposalCount:corrections.length,
  corrections,sentences:[{firstWordIndex:0,lastWordIndex:215}]};
 const replacements=checkDialoguePlan(dialogue,{task:{sessionId:'session',taskId:'task'},operationId:'operation',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64)},words,[{startSeconds:0,endSeconds:216}]);
 assert.equal(replacements.length,corrections.length);
 assert.deepEqual(replacements,corrections.map(({wordIndex,text})=>({wordIndex,text})));
 const ranges=[{startSeconds:0,endSeconds:216}],wav={sha256:dialogue.wavSha256},content={transcripts:[],wav};
 const transcriptSha256=createHash('sha256').update(JSON.stringify({transcriptRefs:[],wav})).digest('hex');
 const plan={attemptId:'attempt',transcriptSha256,ranges,reason:'保留完整口播',dialogue};
 const request={mode:'final',snapshot:{dialoguePlan:plan,...dialogue.task,operationId:dialogue.operationId},source:{sha256:dialogue.sourceSha256},
  content,editing:{selection:{mode:'keep-words',ranges}},subtitleRevision:{replacements}};
 const physical=words.map(w=>({word:w.text,start:w.startSeconds,end:w.endSeconds}));
 const checked=spawnSync('python3',['-B','-c',[
  'import json, sys',
  'from dialogue_plan import validate_dialogue_plan',
  'request, words = json.load(sys.stdin)',
  'validate_dialogue_plan(request, words)',
 ].join('\n')],{cwd:fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/',import.meta.url)),input:JSON.stringify([request,physical]),encoding:'utf8'});
 assert.equal(checked.status,0,checked.stderr);
});
