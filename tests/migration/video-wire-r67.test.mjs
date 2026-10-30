import test from 'node:test';
import assert from 'node:assert/strict';
import {TYPERT} from '../../core/packages/settings/video-settings/lib/typert.host.js';
import remote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';
const faces=[TYPERT.invocations,remote.descriptors];

test('both wire faces preserve selected-range dialogue while default full coverage stays strict',()=>{
 const request={action:'render',ownerEpoch:'epoch',task:{sessionId:'s',taskId:'t'},targets:[{kind:'editing'}],content:{},source:{sourceId:'src'},
  selectionPlan:{attemptId:'attempt',transcriptSha256:'a'.repeat(64),ranges:[{startSeconds:1,endSeconds:2.5},{startSeconds:4,endSeconds:4.5}],reason:'按内容选段',
   dialogue:{task:{sessionId:'s',taskId:'t'},operationId:'op',sourceSha256:'b'.repeat(64),wavSha256:'c'.repeat(64),coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',
    coverage:'selected-ranges',corrections:[],sentences:[{firstWordIndex:1,lastWordIndex:2},{firstWordIndex:4,lastWordIndex:4}]}}};
 for(const face of faces){
  const codec=face.find(x=>x.method==='call').parameters[0].codec.create();
  assert.deepEqual(codec.parse(request),request);
  for(const mutate of [p=>delete p.coverage,p=>p.coverage='all-words',p=>p.sentences.reverse(),p=>p.sentences[1].firstWordIndex=2]){
   const bad=structuredClone(request);mutate(bad.selectionPlan.dialogue);assert.equal(codec.safeParse(bad).success,false);
  }
 }
});
test('word-boundary diagnostics retain numeric facts through both wire faces',()=>{
 const response={ok:false,action:'render',error:{code:'EDIT_WORD_CROSSES_CUT',message:'边界穿词',retryable:false,
  details:{stage:'editing',conflictWordIndex:1,wordStart:1.2,wordEnd:1.5,frameRate:'30000/1001',speed:1,
   coordinateSystem:'SOURCE_WAV_ABSOLUTE_SECONDS',sourceSha256:'a'.repeat(64),wavSha256:'b'.repeat(64),
   requestedRanges:[{startSeconds:1.3,endSeconds:2}],alignedRanges:[[1.3013,2.002]],rangesTruncated:false,automaticSnap:'NOT_APPLIED'}}};
 for(const face of faces){
  const codec=face.find(x=>x.method==='call').result.create();assert.deepEqual(codec.parse(response),response);
  for(const mutate of [d=>d.conflictWordIndex=-1,d=>d.speed=0,d=>d.requestedRanges=Array(5).fill({startSeconds:1,endSeconds:2}),d=>d.frameRate='/private',d=>d.privatePath='/private']){
   const bad=structuredClone(response);mutate(bad.error.details);assert.equal(codec.safeParse(bad).success,false);
  }
 }
});
test('work plan read/save and postprocess retry requests and results survive the native boundary',()=>{
 const requests=[{action:'readPlan',ownerEpoch:'epoch',workId:'work'},
  {action:'savePlan',ownerEpoch:'epoch',workId:'work',expectedRevision:0,plan:{title:'计划'}},
  {action:'retryPostprocess',ownerEpoch:'epoch',workId:'work',version:1,durableJobId:'original',sessionId:'session',taskId:'task',operationId:'operation',expectedObservation:'c'.repeat(64)}];
 for(const face of faces){
  const method=face.find(x=>x.method==='works'),input=method.parameters[0].codec.create(),output=method.result.create();
  for(const request of requests){
   assert.deepEqual(input.parse(request),request);
   const response={ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'epoch',action:request.action,
    ...(request.action==='retryPostprocess'?{
     source:{status:'available',reason:null},
     recovery:{postprocess:{workId:'work',version:1,durableJobId:'original'},
      task:{sessionId:'session',taskId:'task'},operationId:'operation',sourceSha256:'b'.repeat(64),attemptId:'attempt-original',
      canRecover:false,reason:'ORIGINAL_PROCESS_NOT_SETTLED',state:'UNKNOWN',delivered:false,workId:null,resultVersion:null,
      observation:'c'.repeat(64),history:[{attemptId:'attempt-original',status:'FAILED',code:'ASR_FAILED'}],previousRecovery:null},
    }:{result:{state:'recorded'}})};
   assert.deepEqual(output.parse(response),response);
  }
  assert.equal(input.safeParse({...requests[1],expectedRevision:-1}).success,false);
  assert.equal(input.safeParse({...requests[2],expectedAttempt:1.5}).success,false);
  const old={action:'retryPostprocess',ownerEpoch:'epoch',workId:'work',version:1,durableJobId:'original',expectedAttempt:1};
  assert.equal(input.safeParse(old).success,false);
  for(const field of ['sessionId','taskId','operationId','expectedObservation']){
   const missing={...requests[2]};delete missing[field];assert.equal(input.safeParse(missing).success,false);
   for(const value of ['',null,1])assert.equal(input.safeParse({...requests[2],[field]:value}).success,false);
  }
  for(const value of ['bad','g'.repeat(64),'c'.repeat(63)])assert.equal(input.safeParse({...requests[2],expectedObservation:value}).success,false);
 }
});

test('cover revisions and original error identity cross both wire faces without losing fields',()=>{
 const request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'cover-2',coverRevision:{title:'新标题',subtitle:'副标题',frameSeconds:0},targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}]};
 const response={ok:false,action:'render',error:{code:'INVALID_REQUEST',message:'参数不符',retryable:false,field:'content.title',expected:'nonblank string',received_type:'null',stage:'render',operationId:'original-123',execution:{state:'UNKNOWN'}}};
 for(const face of faces){
  const input=face.find(x=>x.method==='works').parameters[0].codec.create();assert.deepEqual(input.parse(request),request);
  for(const change of [r=>r.coverRevision.extra=true,r=>r.coverRevision.frameSeconds=-1,r=>r.targets.push({kind:'subtitle'})]){const bad=structuredClone(request);change(bad);assert.equal(input.safeParse(bad).success,false);}
  const output=face.find(x=>x.method==='call').result.create();assert.deepEqual(output.parse(response),response);
 }
});

test('edited-cover upload receipts cross both wire faces only with one bound draft and cover target',()=>{
 const request={action:'repair',ownerEpoch:'epoch',workId:'work',version:1,operationId:'cover-3',
  draftRefs:[{draftId:'draft',version:2}],targets:[{kind:'cover',platform:'douyin',orientation:'vertical'}],
  coverRevision:{editedCover:{imageReceiptId:'image',projectReceiptId:'project'}}};
 for(const face of faces){
  const codec=face.find(x=>x.method==='works').parameters[0].codec.create();
  assert.deepEqual(codec.parse(request),request);
  for(const mutate of [r=>r.draftRefs=[],r=>r.draftRefs.push({draftId:'other',version:1}),
   r=>r.targets=[],r=>r.targets.push({kind:'subtitle'}),r=>r.coverRevision.title='mixed',
   r=>r.coverRevision.editedCover.extra='x',r=>r.coverRevision.editedCover.imageReceiptId='',
   r=>r.coverRevision.editedCover.projectReceiptId='image',r=>r.coverRevision.editedCover.imageReceiptId='x'.repeat(257)]){
    const bad=structuredClone(request);mutate(bad);assert.equal(codec.safeParse(bad).success,false);
  }
 }
});
