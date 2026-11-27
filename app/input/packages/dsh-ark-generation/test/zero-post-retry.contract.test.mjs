import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname} from 'node:path';
import {createGenerationPreparer} from '../lib/prepare.js';
import {canonicalDigest,validateJob} from '../lib/executor.js';
import {preparationInputV7,adaptUnsubmittedJobV7} from '../lib/seedance-contract-v6.js';
const {createHash}=await import('node:crypto');const hash=x=>createHash('sha256').update(x).digest('hex');
const retry={max_paid_submissions:1,automatic_post_retry:false,poll_get_retry:true,reuse_successful_task:true};
const binding={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seedance-2-0-260128',endpointId:null,credentialRef:'ARK_API_KEY'};
async function prepare(t){
 const workspace=mkdtempSync(resolve(tmpdir(),'huizuo-generation-prepare-test-'));t.after(()=>rmSync(workspace,{recursive:true,force:true}));let persisted;
 const service=createGenerationPreparer({workspaceRoot:workspace,runs:{allocate(){return mkdtempSync(resolve(workspace,'run-'));},finish(){}},selectProvider:async()=>binding,
  readOwner:()=>({ownerId:'a'.repeat(64)}),readCharacterDirectory:async()=>({config:{characters:[]}}),
  savePreparation:async p=>{persisted=p;return {durableJobId:'durable-prepared',revision:1};},loadPreparation:async()=>null,now:()=>Date.parse('2026-11-13T12:00:00Z')});
 const result=await service.prepare({taskId:'job-prepared',version:'V1',settings:{model:binding.model,ratio:'9:16',duration_seconds:5,generate_audio:false}},
  {readHuman:()=>({sessionId:'session-one',humanMessageId:'message-one',contentSha256:hash('拍摄山川'),rawText:'拍摄山川'})});
 await service.close();const bytes=readFileSync(resolve(workspace,result.job_path));const job=JSON.parse(bytes);return {job,bytes,persisted,result,workspace};
}
function bind(job){job.preparation.input_sha256=canonicalDigest(preparationInputV7(job));return job;}
test('actual normal producer freezes the strict retry policy and its preparation input digest',async t=>{
 const {job,bytes,persisted,result}=await prepare(t);assert.deepEqual(job.retry,retry);assert.deepEqual(preparationInputV7(job).retry,retry);
 assert.equal(job.preparation.input_sha256,canonicalDigest(preparationInputV7(job)));assert.equal(persisted.jobSha256,hash(bytes));assert.equal(result.job_digest,canonicalDigest(job));assert.equal(result.provider_calls,0);
 assert.equal(validateJob(job,{forDispatch:true}),job);
});
test('historical v7 without retry retains exact preparation identity and remains readable but not dispatchable',async t=>{
 const {job}=await prepare(t);delete job.retry;bind(job);const digest=canonicalDigest(job),input=job.preparation.input_sha256;
 assert.equal(validateJob(job,{}),job);assert.equal(canonicalDigest(job),digest);assert.equal(job.preparation.input_sha256,input);
 assert.throws(()=>validateJob(job,{forDispatch:true}),e=>e.code==='RETRY_POLICY');
});
for(const [label,policy]of [['enabled',{...retry,automatic_post_retry:true}],['greater max',{...retry,max_paid_submissions:2}],['missing',undefined],['null',null],['extra',{...retry,sideChannel:true}]])test('v7 dispatch rejects '+label+' policy even with recomputed preparation',async t=>{
 const {job}=await prepare(t);if(policy===undefined)delete job.retry;else job.retry=policy;bind(job);
 assert.throws(()=>validateJob(job,{forDispatch:true}),e=>e.code==='RETRY_POLICY');
 if(policy===undefined)assert.equal(validateJob(job,{}),job,'historical absent retry remains readable');
 else assert.throws(()=>validateJob(job,{}),e=>e.code==='RETRY_POLICY','explicit malformed retry is also rejected on read');
});
test('removing a new frozen retry policy without changing the preparation is a digest drift',async t=>{
 const {job}=await prepare(t);job.retry={...retry};bind(job);delete job.retry;
 assert.throws(()=>validateJob(job,{}),e=>e.code==='PREPARATION_DRIFT');
});
test('explicit NOT_SENT legacy conversion produces strict v7 while preserving job/version/output identity',async t=>{
 const {job,workspace}=await prepare(t);job.schema_version='ark-human-video-job.v6';delete job.retry;
 const {globSync}=await import('node:fs');const files=globSync(resolve(workspace,'run-*/job.json'));assert.equal(files.length,1);
 const dir=dirname(files[0]),prompt=readFileSync(resolve(dir,job.prompt.path),'utf8'),locked=readFileSync(resolve(dir,job.locked_dialogue.path));
 const before=structuredClone(job);const converted=adaptUnsubmittedJobV7({job,prompt,lockedDialogueBytes:locked,ownerId:'a'.repeat(64)}).job;
 assert.deepEqual(job,before);assert.equal(converted.job_id,job.job_id);assert.equal(converted.version,job.version);assert.equal(converted.output_dir,job.output_dir);
 assert.deepEqual(converted.retry,retry);assert.deepEqual(preparationInputV7(converted).retry,retry);assert.equal(validateJob(converted,{forDispatch:true}),converted);
});

test('historical valid v6 remains readable but cannot dispatch without explicit v7 conversion',async t=>{
 const {job}=await prepare(t);job.schema_version='ark-human-video-job.v6';delete job.retry;
 job.characters=[{character_id:'role-one',character_name:'角色',catalog_revision:'a'.repeat(64),status_path:'status.json',status_sha256:'b'.repeat(64),image:{kind:'local_reference_image',reference_sha256:'c'.repeat(64)},voice:null,uses_voice:false}];
 job.preparation.characters_sha256=canonicalDigest(job.characters);
 job.preparation.input_sha256=canonicalDigest({topic:job.topic,prompt:job.prompt,locked_dialogue:job.locked_dialogue,output_dir:job.output_dir});
 const identity=canonicalDigest(job);assert.equal(validateJob(job,{}),job);assert.equal(canonicalDigest(job),identity);
 assert.throws(()=>validateJob(job,{forDispatch:true}),e=>e.code==='LEGACY_PREPARATION_RECONCILIATION_REQUIRED');
});
