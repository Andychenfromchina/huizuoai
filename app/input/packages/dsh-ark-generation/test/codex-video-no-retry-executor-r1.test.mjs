import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createGenerationPreparer} from '../lib/prepare.js';
import {createArkExecutor,canonicalDigest} from '../lib/executor.js';
import {preparationInputV7} from '../lib/seedance-contract-v6.js';
const hash=x=>createHash('sha256').update(x).digest('hex');
const retry={max_paid_submissions:1,automatic_post_retry:false,poll_get_retry:true,reuse_successful_task:true};
const provider={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seedance-2-0-260128',endpointId:null,credentialRef:'ARK_API_KEY'};
async function fixture({historical=false,policy,unknown=false}={}) {
 const workspace=mkdtempSync(resolve(process.env.CODEX_VIDEO_TEST_ARTIFACTS??tmpdir(),'video-executor-'));
 const scope={ownerKey:hash('owner'),providerKey:canonicalDigest(provider),accountKey:hash('account'),recoveryScope:'scope-one',assertCurrent(){}};
 const binding={workId:'work-one',version:1,task:{sessionId:'session-one',taskId:'job-one'},reservationId:'reservation-one',operationId:'operation-one',providerBinding:provider};
 let posts=0,gets=0,persisted;
 const host={captureScope:()=>scope,captureAuthority:()=>()=>{},readOwner:()=>({ownerId:scope.ownerKey}),capturePreparation:()=>({binding,assertCurrent(){}}),
  runCollection:async(_record,_control,run)=>run(),registerCompletion(){throw Error('unexpected completion');},verifyRegistration:()=>false,notify:async()=>{},collectMedia:async()=>{throw Error('unexpected media');},
  assertPreparationPlanCurrent:async()=>()=>{}};
 const e=await createArkExecutor({workspaceRoot:workspace,resolveCredential:async()=> 'test-only-boundary-credential',resolveVideoBinding:async()=>null,resolveProviderBinding:async()=>provider,
  fetchImpl:async(_url,options)=>{if(options.method!=='POST'){gets++;throw Error('unexpected GET');}posts++;if(unknown)throw Error('simulated lost external response');return new Response(JSON.stringify({id:'provider-task-one'}),{status:200,headers:{'content-type':'application/json'}});},durableHost:host});
 const service=createGenerationPreparer({workspaceRoot:workspace,runs:{allocate(){return mkdtempSync(resolve(workspace,'run-'));},finish(){}},selectProvider:async()=>provider,
  readOwner:host.readOwner,readCharacterDirectory:async()=>({config:{characters:[]}}),savePreparation:async input=>{
   if(historical||policy){
    const job=JSON.parse(readFileSync(resolve(workspace,input.jobPath),'utf8'));
    if(historical)delete job.retry;else job.retry=policy;
    job.preparation.input_sha256=canonicalDigest(preparationInputV7(job));
    const jobBytes=JSON.stringify(job,null,2)+'\n';writeFileSync(resolve(workspace,input.jobPath),jobBytes);
    const descriptor=JSON.parse(readFileSync(resolve(workspace,input.descriptorPath),'utf8'));descriptor.job=job;
    const descriptorBytes=JSON.stringify(descriptor,null,2)+'\n';writeFileSync(resolve(workspace,input.descriptorPath),descriptorBytes);
    input={...input,jobSha256:hash(jobBytes),descriptorSha256:hash(descriptorBytes),snapshot:job.preparation,preparationSha256:canonicalDigest(job.preparation)};
   }
   persisted=input;return e.durable.persistPreparation(input,()=>{});
  },loadPreparation:async()=>null});
 const result=await service.prepare({taskId:'job-one',version:'V1',settings:{model:provider.model,ratio:'9:16',duration_seconds:5,generate_audio:false}},
 {sourceRoot:workspace,readHuman:()=>({sessionId:'session-one',humanMessageId:'message-one',contentSha256:hash('拍摄山川'),rawText:'拍摄山川'})});
 await service.close();const id=result.durableJobId??result.durable_job_id;
 const descriptor=JSON.parse(readFileSync(resolve(workspace,persisted.descriptorPath),'utf8'));
 const job=descriptor.job,source=descriptor.human_source,intent={mode:'generate',source};
 const locator={workId:'work-one',version:'V1',durableJobId:id};
 const files=[persisted.jobPath,persisted.descriptorPath].map(p=>({path:p,bytes:readFileSync(resolve(workspace,p))}));
 const output=resolve(dirname(resolve(workspace,persisted.jobPath)),job.output_dir),outputDir=output.slice(workspace.length+1);
 function dbRead(sql){const db=new DatabaseSync(resolve(workspace,'approved/.ark-generation-consumption.sqlite'),{readOnly:true});try{return db.prepare(sql).get(id);}finally{db.close();}}
 return {e,workspace,job,persisted,id,locator,files,get posts(){return posts;},get gets(){return gets;},
  enqueue(){mkdirSync(output,{recursive:true});const path=resolve(output,'ark-output-claim.json'),bytes=Buffer.from(JSON.stringify({schema_version:'ark-output-claim.v2',request_id:'request-'+id,job_id:job.job_id,job_digest:canonicalDigest(job),output_dir:outputDir}));writeFileSync(path,bytes);files.push({path,bytes});
   return e.durable.enqueue({durableJobId:id,requestId:'request-'+id,requestKey:'intent-'+id,jobId:job.job_id,jobDigest:canonicalDigest(job),outputDir,
   binding:{sessionId:'session-one',taskId:'job-one',version:'V1',workId:'work-one',reservationId:'reservation-one',operationId:'operation-one',jobPath:persisted.jobPath,jobSha256:persisted.jobSha256},preparationId:id,intent},()=>{});},
  async tick(){await e.durable.tick();await e.durable.idle();await new Promise(r=>setImmediate(r));},
  submit(control={},revision=e.durable.status(id).revision){return e.durable.submitOriginal({...locator,expectedRevision:revision},{assertCurrent(){},readTaskIntent:()=>intent,...control});},
  record(){return dbRead('SELECT * FROM ark_submissions WHERE sd_id=?');},
  assertPolicyUpgrade(){const held=dbRead('SELECT * FROM ark_preparations WHERE durable_job_id=?');const b=JSON.parse(held.host_binding),next=JSON.parse(readFileSync(resolve(workspace,b.jobPath),'utf8'));const expected={...job,retry,preparation:{...job.preparation}};expected.preparation.input_sha256=canonicalDigest(preparationInputV7(expected));assert.deepEqual(next,expected);
   const history=JSON.parse(held.legacy_source);assert.equal(history.preparation.input.descriptorPath,persisted.descriptorPath);assert.equal(history.jobDigest,canonicalDigest(job));assert.equal(history.retryPolicyUpgrade,true);
   const d=JSON.parse(readFileSync(resolve(workspace,held.descriptor_path),'utf8'));assert.deepEqual(d.human_source,source);assert.deepEqual(d.files,descriptor.files);},
  assertOriginalFiles(){for(const f of files)assert.deepEqual(readFileSync(resolve(workspace,f.path)),f.bytes);}
 };
}
test('actual producer to executor creates once and repeated explicit request reuses the original accepted task',async()=>{
 const f=await fixture();try {const out=await f.submit();assert.equal(f.posts,1);assert.equal(out.status.taskIdKnown,true);await f.submit();assert.equal(f.posts,1);assert.equal(f.gets,0);assert.equal(f.record().task_id,'provider-task-one');}finally{await f.e.close();}
});
test('old v7 with no retry and no submission is explicitly re-prepared under the same durable ID',async()=>{
 const f=await fixture({historical:true});try {const out=await f.submit();assert.equal(out.durableJobId,f.id);assert.equal(f.posts,1);assert.equal(out.status.taskIdKnown,true);f.assertOriginalFiles();f.assertPolicyUpgrade();assert.equal(f.record().sd_dispatches,1);}finally{await f.e.close();}
});
test('old v7 queued without retry is held automatically then explicit original submit creates exactly once',async()=>{
 const f=await fixture({historical:true});try {f.enqueue();await f.tick();assert.equal(f.posts,0);assert.equal(f.e.durable.status(f.id).phase,'NEEDS_CONFIRMATION');assert.equal(f.e.durable.status(f.id).code,'RETRY_POLICY');
 const out=await f.submit();assert.equal(out.durableJobId,f.id);assert.equal(f.posts,1);assert.equal(out.status.taskIdKnown,true);f.assertOriginalFiles();f.assertPolicyUpgrade();const r=f.record();assert.equal(r.sd_id,f.id);assert.equal(r.approval_id,'request-'+f.id);assert.equal(r.sd_dispatches,1);await f.submit();assert.equal(f.posts,1);
 }finally{await f.e.close();}
});
test('actual executor permits an explicit UNKNOWN retry with the same durable identity',async()=>{
 const f=await fixture({unknown:true});try {await f.submit();const before=f.record();assert.equal(f.posts,1);assert.equal(before.sd_send_fact,'UNKNOWN');await f.submit();const after=f.record();assert.equal(f.posts,2);assert.equal(after.approval_id,before.approval_id);assert.equal(after.sd_dispatches,2);assert.equal(after.sd_send_fact,'UNKNOWN');}finally{await f.e.close();}
});
test('a present invalid retry policy is rejected rather than silently upgraded',async()=>{
 const f=await fixture({policy:{...retry,automatic_post_retry:true}});try {await assert.rejects(f.submit(),{code:'RETRY_POLICY'});assert.equal(f.posts,0);f.assertOriginalFiles();}finally{await f.e.close();}
});
test('historical v7 recovery rejects a changed human request and a stale revision',async()=>{
 const f=await fixture({historical:true});try {f.enqueue();await f.tick();await assert.rejects(f.submit({readTaskIntent:()=>({mode:'generate',source:{requirementsSha256:hash('different')}})}),{code:'TASK_SOURCE_CHANGED'});
 await assert.rejects(f.submit({},0),{code:'DURABLE_STATE_CONFLICT'});assert.equal(f.posts,0);assert.equal(f.record().sd_dispatches,0);f.assertOriginalFiles();}finally{await f.e.close();}
});
test('explicit recovery of old v7 permits an UNKNOWN retry with the original ID',async()=>{
 const f=await fixture({historical:true,unknown:true});try {f.enqueue();await f.tick();await f.submit();const before=f.record();assert.equal(before.sd_send_fact,'UNKNOWN');assert.equal(f.posts,1);await f.submit();const after=f.record();assert.equal(after.sd_send_fact,'UNKNOWN');assert.equal(after.approval_id,before.approval_id);assert.equal(after.sd_dispatches,2);assert.equal(f.posts,2);f.assertOriginalFiles();f.assertPolicyUpgrade();}finally{await f.e.close();}
});
test('SQLite writer fence rejects digest rebinding without the complete unsent upgrade proof',async()=>{
 const f=await fixture({historical:true});try {f.enqueue();const before=f.record(),db=new DatabaseSync(resolve(f.workspace,'approved/.ark-generation-consumption.sqlite'));
 try{for(const history of [null,{retryPolicyUpgrade:true},{retryPolicyUpgrade:true,jobDigest:hash('wrong job')}]){
  assert.throws(()=>db.prepare("UPDATE ark_submissions SET job_digest=?,sd_legacy_source=?,sd_revision=sd_revision+1,outcome_code='ORIGINAL_UNSENT_REQUEST_CONVERTED' WHERE sd_id=?").run(hash('different'),history===null?null:JSON.stringify(history),f.id),/ARK_DURABLE_WRITER_REQUIRED/);
 }}finally{db.close();}assert.deepEqual(f.record(),before);assert.equal(f.posts,0);f.assertOriginalFiles();
 }finally{await f.e.close();}
});
