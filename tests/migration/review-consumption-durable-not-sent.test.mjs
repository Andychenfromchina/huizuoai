import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};return n(s,c);}});
async function originalArkCreateFixture(t,{transportThrows=false,deny=false,mode='accepted',accountResponse,accountHook}={}){
 const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
 const {createHash}=await import('node:crypto');
 const {createArkExecutor,canonicalDigest}=await import('../../app/input/packages/dsh-ark-generation/lib/executor.js');
 const {createGenerationPreparer,readBundledGenerationContracts,generationHumanSource}=await import('../../app/input/packages/dsh-ark-generation/lib/prepare.js');
 const {createHostRuns}=await import('../../app/input/guard/lib/host-runs.js');
 const sha=value=>createHash('sha256').update(value).digest('hex'),root=path.resolve(import.meta.dirname,'../..');
 const workspace=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'r68-create-'));
 for(const name of ['approved','media-output','drafts'])fs.mkdirSync(path.join(workspace,name),{mode:0o700});
 const pin=relative=>({path:relative,sha256:sha(fs.readFileSync(path.join(root,relative)))});
 const bundle={bundleRoot:root,catalog:pin('app/input/packages/dsh-ark-generation/data/seedance-catalog.v1.json'),
  policy:pin('app/input/config/contracts/video-generation-policy.v1.json'),docs:pin('app/input/packages/dsh-ark-generation/data/official-doc-index.v2.json')};
 let at=Date.parse('2026-10-23T17:00:00Z'),ownerKey='e'.repeat(64);
 const provider={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',
  baseUrl:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seedance-2-5-260628',endpointId:null,credentialRef:'ARK_API_KEY'};
 const denied=Object.assign(Error('fixture original owner revoked'),{code:'OWNER_CHANGED'});
 let revoked=false;const check=()=>{if(revoked)throw denied;};
 const owner=()=>({ownerKey,recoveryScope:'original-create-fixture',assertCurrent:check});
 const scope=()=>({...owner(),providerKey:canonicalDigest(provider),accountKey:'a'.repeat(64)});
 const hostBinding={task:{sessionId:'fixture-session',taskId:'fixture-task'},version:7,workId:'fixture-work',
  reservationId:'fixture-reservation',operationId:'fixture-operation',providerBinding:provider};
 const statuses=['甲','乙'].map((name,i)=>({schema_version:'baishang-character-status.v2',captured_at:new Date(at).toISOString(),
  character_id:'role-'+i,character_name:name,catalog_revision:'c'.repeat(64),image:{kind:'ark_person',reference_sha256:sha('image'+i)},
  voice:{kind:'ark_video_voice',reference_sha256:sha('voice'+i)},video_ready:true,credential_configured:true}));
 const rawText='甲和乙站在窗边说话，生成5秒视频。';
 const human={sessionId:'fixture-session',humanMessageId:'fixture-human',contentSha256:sha(rawText),rawText};
 const intent={mode:'generate',source:generationHumanSource(human)},calls=[];let originalClaim;
 const claim=()=>{const row=db.prepare('SELECT * FROM ark_submissions').get();return fs.readFileSync(path.resolve(workspace,row.output_dir,'ark-output-claim.json'));};
 const readContracts=()=>readBundledGenerationContracts(bundle,{now:at});
 let planCalls=0;
 const host={assertPreparationPlanCurrent:async()=>()=>{originalClaim??=claim();planCalls++;if(['inner','outer'].includes(mode)&&planCalls===2)throw Object.assign(Error('local plan revoked'),{code:'WORK_PLAN_CHANGED'});},captureScope:scope,captureOwnerScope:owner,captureAuthority:()=>check,readContracts,
  readOwner:()=>({ownerId:ownerKey,ownerGeneration:1}),capturePreparation:()=>({binding:hostBinding,assertCurrent:check}),
  runCollection:async(record,control,operation)=>{check();control.assertCurrent();assert.equal(record.binding.workId,'fixture-work');const result=await operation();if(mode==='outer')throw Object.assign(Error('local collection unwound'),{code:'COLLECTION_INTERRUPTED'});return result;},
  registerCompletion:async()=>{throw Error('unexpected delivery');},verifyRegistration:()=>false,notify:()=>{},
  collectMedia:async()=>{throw Error('unexpected media');}};
 const executorOptions={workspaceRoot:workspace,durableHost:host,now:()=>at,
  resolveCredential:async()=>{check();return 'offline-inert-value';},resolveProviderBinding:async()=>provider,
  resolveVideoBinding:async name=>{const i=['甲','乙'].indexOf(name);return {characterId:'role-'+i,characterName:name,
   catalogRevision:'c'.repeat(64),personAssetId:'image'+i,voiceAssetId:'voice'+i};},
  assertCharacterAuthority:check,revalidateCharacterAuthority:async()=>check(),assertRightsAuthority:()=>{throw Error('not a current rights path');},
  probeVideo:async()=>{throw Error('unexpected probe');},decodeVideo:async()=>{throw Error('unexpected decode');},verifyImage:async()=>{},
  fetchImpl:async(url,options)=>{
   if(options.method==='GET' && typeof accountResponse==='function'){
    calls.push({method:'GET',url});await accountHook?.();
    return new Response(JSON.stringify(accountResponse(at)),{status:200});
   }
   assert.equal(options.method,'POST');assert.ok(url.endsWith('/contents/generations/tasks'));
   calls.push({method:options.method,contentTypes:JSON.parse(options.body).content.map(v=>v.type)});
   if(transportThrows)throw Error('offline transport outcome unknown');
   return new Response(JSON.stringify({id:'fixture-provider-task'}),{status:200});}};
 let executor=await createArkExecutor(executorOptions);
 t.after(()=>executor.close());
 const preparer=createGenerationPreparer({workspaceRoot:workspace,runs:createHostRuns(path.join(workspace,'media-output')),
  selectProvider:async()=>provider,readOwner:host.readOwner,readContracts,now:()=>at,
  readCharacterBinding:async name=>structuredClone(statuses.find(s=>s.character_name===name)),
  readCharacterDirectory:async()=>({config:{characters:statuses.map(s=>({id:s.character_id,name:s.character_name}))}}),
  savePreparation:(input,verify)=>executor.durable.persistPreparation(input,verify),loadPreparation:p=>executor.durable.loadPreparation(p)});
 t.after(()=>preparer.close());
 fs.writeFileSync(path.join(workspace,'drafts/prompt.txt'),'两人站在窗边。');
 fs.writeFileSync(path.join(workspace,'drafts/dialogue.json'),JSON.stringify({schema_version:'seedance-dialogue-draft.v1',
  job_id:'source-job',version:'V7',lines:['甲','乙'].map((name,i)=>({line_id:'line-'+i,character_name:name,start_ms:i*2200,
   end_ms:i*2200+2000,expected_text:'角色'+i+'说独立原文。'}))}));
 const prepared=await preparer.prepare({taskId:'fixture-task',version:'V7',characterNames:['甲','乙'],topic:'offline observation',
  basePromptPath:'drafts/prompt.txt',dialoguePath:'drafts/dialogue.json',settings:{resolution:'720p',ratio:'9:16',duration_seconds:5,
   fps_assumption:24,generate_audio:true,return_last_frame:false,output_format:'mp4',watermark:false}},{readHuman:()=>human});
 const locator={workId:'fixture-work',version:'V7',durableJobId:prepared.durable_job_id,expectedRevision:prepared.durable_revision};
 const submit=()=>{if(deny)revoked=true;return executor.durable.submitOriginal(locator,{assertCurrent:check,readTaskIntent:()=>intent});};
 const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(path.join(workspace,'approved/.ark-generation-consumption.sqlite'));
 t.after(()=>{db.close();if(process.env.RNI_EVIDENCE_DIR)fs.cpSync(workspace,path.join(process.env.RNI_EVIDENCE_DIR,path.basename(workspace)),{recursive:true,errorOnExist:true,force:false});fs.rmSync(workspace,{recursive:true,force:true});});
 return {get executor(){return executor;},reopen:async()=>{await executor.close();executor=await createArkExecutor(executorOptions);},submit,calls,locator,ownerKey,denied,db,scope,claim,revoke:()=>{revoked=true;},
 readAccount:()=>executor.durable.readAccountOriginal({workId:locator.workId,version:locator.version,durableJobId:locator.durableJobId},
 {assertCurrent:check,signal:new AbortController().signal}),originalClaim:()=>originalClaim,advance:ms=>{at+=ms;},now:()=>at,rows:()=>db.prepare('SELECT * FROM ark_submissions').all()};
}

test('P1-2 original executor persists known pre-transport failures as QUEUED and NOT_SENT',async t=>{
 for(const mode of ['inner','outer'])await t.test(mode,async t=>{
  const f=await originalArkCreateFixture(t,{mode});if(mode==='outer')await assert.rejects(f.submit(),e=>e.code==='COLLECTION_INTERRUPTED');else await f.submit();
  const [row]=f.rows();assert.equal(f.calls.length,0);assert.deepEqual(f.claim(),f.originalClaim());assert.equal(row.sd_phase,'QUEUED');assert.equal(row.sd_send_fact,'NOT_SENT');
  assert.equal(row.sd_id,f.locator.durableJobId);assert.ok(row.sd_request_intent);assert.equal(row.task_id,null);assert.equal(row.sd_deadline,null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM ark_budget_admissions').get().n,0);
  const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
  const store=createDurableGenerationStore({db:f.db},{now:f.now}),reopened=store.get(f.scope(),row.sd_id);
  assert.equal(reopened.phase,'QUEUED');assert.equal(reopened.sendFact,'NOT_SENT');assert.equal(reopened.requestId,row.approval_id);
 });
});

test('RA05 retained clocks, conflicting evidence and immutable history fail closed',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const {validateGenerationStatus}=await import('../../app/input/packages/dsh-delivery-results/lib/generation-status.js');
 const at=Date.parse('2026-10-23T17:00:00Z');
 const cases=[
  ['recent',{},'SUBMISSION_UNCERTAIN',at+86400000],
  ['expired',{sd_first_intent:at-3*86400000},'COLLECTION_DEADLINE_REACHED',at-2*86400000],
  ['stricter',{sd_deadline:at+120000},'SUBMISSION_UNCERTAIN',at+120000],
  ['proven-created',{sd_first_intent:null},'SUBMISSION_UNCERTAIN',at+86400000],
  ['unproven-created',{sd_first_intent:null,sd_journal:'[]'},'COLLECTION_STOPPED',0],
  ['missing',{sd_first_intent:null,created_at:''},'COLLECTION_STOPPED',0],
  ['malformed',{sd_first_intent:null,created_at:'not-a-time'},'COLLECTION_STOPPED',0],
  ['negative',{sd_first_intent:-1},'COLLECTION_STOPPED',0],
  ['future',{sd_first_intent:at+3600000},'COLLECTION_STOPPED',0],
  ['overflow',{sd_first_intent:Number.MAX_SAFE_INTEGER},'COLLECTION_STOPPED',0],
  ['bad-deadline',{sd_deadline:-1},'COLLECTION_STOPPED',0],
  ['http-conflict',{http_status:500},'COLLECTION_STOPPED',0],
  ['outcome-conflict',{outcome_code:'CREATE_NOT_SENT_PROVEN'},'COLLECTION_STOPPED',0],
  ['malformed-error',{sd_error:'broken'},'COLLECTION_STOPPED',0],
  ['malformed-queue',{sd_queue:'broken'},'COLLECTION_STOPPED',0],
  ['conflicting-queue',{sd_queue:JSON.stringify({schemaVersion:1,reason:'RETRY_BACKOFF:429',blocked:true,predicate:'DISPATCH_PENDING'})},'COLLECTION_STOPPED',0],
 ];
 for(const [name,values,phase,deadline] of cases)await t.test(name,async t=>{
  const f=await legacyRateLimit(t,values),store=createDurableGenerationStore({db:f.db},{now:f.now}),job=f.locator.durableJobId;
  assert.equal(store.claim(f.scope(),job,'dispatch',{dispatch:true}),null);
  assert.equal(f.raw().sd_phase,phase);assert.equal(f.raw().sd_deadline,deadline);
  assert.deepEqual(JSON.parse(f.raw().sd_legacy_source).submission,{...f.before});
  const status=validateGenerationStatus(store.status(f.scope(),job),job);assert.equal(status.phase,phase);
  if(phase!=='SUBMISSION_UNCERTAIN')assert.throws(()=>store.resume(f.scope(),job,f.raw().sd_revision),e=>e.code==='COLLECTION_DEADLINE_REACHED');
  const revision=f.raw().sd_revision;store.get(f.scope(),job);assert.equal(f.raw().sd_revision,revision);
  await f.executor.durable.tick();await f.executor.durable.idle();assert.equal(f.calls.length,0);
 });
 await t.test('occupied immutable history',async t=>{
  const f=await legacyRateLimit(t,{sd_legacy_source:JSON.stringify({kind:'existing-history'})}),store=createDurableGenerationStore({db:f.db},{now:f.now});
  assert.throws(()=>store.get(f.scope(),f.locator.durableJobId),e=>e.code==='LEGACY_CREATE_RECONCILIATION_REQUIRED');
  assert.deepEqual(f.raw(),f.before);await f.executor.durable.tick();await f.executor.durable.idle();assert.equal(f.calls.length,0);assert.deepEqual(f.raw(),f.before);
 });
});
test('RA05 scope, lease and transaction fences preserve a row until authorized quarantine',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 for(const key of ['ownerKey','providerKey','accountKey','recoveryScope'])await t.test(key,async t=>{
  const f=await legacyRateLimit(t),store=createDurableGenerationStore({db:f.db},{now:f.now});
  assert.throws(()=>store.get({...f.scope(),[key]:key==='recoveryScope'?'other-scope':'f'.repeat(64)},f.locator.durableJobId),e=>e.code==='DURABLE_JOB_NOT_FOUND');
  assert.deepEqual(f.raw(),f.before);assert.equal(f.calls.length,0);
 });
 await t.test('live lease then stale token',async t=>{
  const at=Date.parse('2026-10-23T17:00:00Z'),f=await legacyRateLimit(t,{sd_service:'old-worker',poll_lease_token:'old-token',poll_lease_expires_at:at+120000}),store=createDurableGenerationStore({db:f.db},{now:f.now}),job=f.locator.durableJobId;
  store.get(f.scope(),job);assert.equal(store.claim(f.scope(),job,'other',{dispatch:true}),null);assert.deepEqual(f.raw(),f.before);
  store.noteQueue(f.scope(),job,null);store.deferQueued(f.scope(),job,{code:'WORK_PLAN_CHANGED',field:'submission',retryable:true});
  store.requireFreshConfirmation(f.scope(),job);assert.throws(()=>store.cancel(f.scope(),job),e=>e.code==='DURABLE_WORKER_BUSY');
  assert.deepEqual(f.raw(),f.before);
  f.advance(120000);store.get(f.scope(),job);
  assert.throws(()=>store.beginDispatch(f.scope(),{jobId:job,serviceId:'old-worker',epoch:f.before.sd_epoch,token:'old-token'},()=>{}),e=>e.code==='DURABLE_WORKER_STALE');
  assert.equal(f.calls.length,0);
 });
 await t.test('authority revocation rolls back every transition',async t=>{
  const f=await legacyRateLimit(t),store=createDurableGenerationStore({db:f.db},{now:f.now}),job=f.locator.durableJobId;
  const scope={...f.scope(),assertCurrent(){if(f.raw().sd_send_fact==='UNKNOWN')throw Object.assign(Error('revoked'),{code:'OWNER_CHANGED'});}};
  assert.throws(()=>store.get(scope,job),e=>e.code==='OWNER_CHANGED');assert.deepEqual(f.raw(),f.before);
  store.get(f.scope(),job);assert.equal(f.raw().sd_send_fact,'UNKNOWN');
 });
 await t.test('failed CAS cannot retain a partial archive',async t=>{
  const f=await legacyRateLimit(t),store=createDurableGenerationStore({db:f.db},{now:f.now});
  f.db.exec("CREATE TEMP TRIGGER fixture_conflict BEFORE UPDATE ON ark_submissions WHEN NEW.sd_phase='SUBMITTING' BEGIN SELECT RAISE(IGNORE); END;");
  assert.throws(()=>store.get(f.scope(),f.locator.durableJobId),e=>e.code==='DURABLE_STATE_CONFLICT');assert.deepEqual(f.raw(),f.before);
  f.db.exec('DROP TRIGGER fixture_conflict');store.get(f.scope(),f.locator.durableJobId);assert.equal(f.raw().sd_send_fact,'UNKNOWN');
 });
});
test('RA05 reconciliation needs one original correlation and cancel stays local',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const {validateGenerationStatus}=await import('../../app/input/packages/dsh-delivery-results/lib/generation-status.js');
 for(const mode of ['none','multiple','wrong-account','exact','cancel'])await t.test(mode,async t=>{
  const f=await legacyRateLimit(t),store=createDurableGenerationStore({db:f.db},{now:f.now}),job=f.locator.durableJobId;
  store.get(f.scope(),job);
  if(mode==='cancel'){
   store.cancel(f.scope(),job,f.raw().sd_revision);assert.equal(f.raw().sd_phase,'COLLECTION_STOPPED');assert.equal(f.raw().sd_remote_done,0);
   store.resume(f.scope(),job,f.raw().sd_revision);assert.equal(f.raw().sd_deadline,f.before.sd_first_intent+86400000);
  }else{
   const token=store.claim(f.scope(),job,'reconcile');assert.ok(token);
   const matches=mode==='none'?[]:mode==='multiple'?[{},{}]:[{}];
   store.reconcile(f.scope(),token,matches,()=>({approvalId:f.before.approval_id,jobDigest:f.before.job_digest,providerKey:f.scope().providerKey,
    accountKey:mode==='wrong-account'?'f'.repeat(64):f.scope().accountKey,evidenceSha256:'a'.repeat(64),taskId:'original-reconciled-task'}));
   assert.equal(f.raw().sd_phase,mode==='exact'?'GENERATING':'SUBMISSION_UNCERTAIN');
   validateGenerationStatus(store.status(f.scope(),job),job);
  }
  assert.deepEqual(JSON.parse(f.raw().sd_legacy_source).submission,{...f.before});assert.equal(f.calls.length,0);
 });
});


async function legacyRateLimit(t,values={}){
 const f=await originalArkCreateFixture(t,{mode:'inner'});await f.submit();
 const [r]=f.rows(),at=f.now(),stamp=new Date(at).toISOString();
 const before={state:'QUEUED',sd_phase:'QUEUED',sd_send_fact:'NOT_SENT',task_id:null,http_status:429,outcome_code:'CREATE_RATE_LIMITED',
  sd_error:JSON.stringify({code:'CREATE_RATE_LIMITED',field:'submission',retryable:true}),sd_first_intent:at,sd_deadline:null,sd_attempt:3,
  sd_journal:JSON.stringify([{rev:r.sd_revision,at:stamp,from:'SUBMITTING',to:'QUEUED',sendFact:'NOT_SENT',code:'CREATE_RATE_LIMITED'}]),
  sd_queue:JSON.stringify({schemaVersion:1,reason:'RETRY_BACKOFF:429',blocked:true,predicate:'QUEUE_BLOCKED:RETRY_BACKOFF:429',active:0,capacity:2,holders:[],checkedAt:stamp,since:stamp}),...values};
 f.db.prepare('UPDATE ark_submissions SET '+Object.keys(before).map(k=>k+'=?').join(',')+',sd_revision=sd_revision+1 WHERE sd_id=?')
  .run(...Object.values(before),r.sd_id);
 f.advance(60_000);
 return {...f,get executor(){return f.executor;},raw:()=>f.rows()[0],before:f.rows()[0]};
}
test('RA05 original executor never repeats a historical 429 across reopen, startup, wake and watchdog',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const {validateGenerationStatus}=await import('../../app/input/packages/dsh-delivery-results/lib/generation-status.js');
 for(const phase of ['QUEUED','NEEDS_CONFIRMATION'])await t.test(phase,async t=>{
  const f=await legacyRateLimit(t,{sd_phase:phase}),job=f.locator.durableJobId;
  await f.reopen();assert.deepEqual(f.raw(),f.before); // Opening a connection is not migration authority.
  const store=createDurableGenerationStore({db:f.db},{now:f.now});
  if(phase==='NEEDS_CONFIRMATION'){
   assert.throws(()=>store.confirmUnsent(f.scope(),job,()=>{}),e=>e.code==='CREATE_ALREADY_DISPATCHED');
  }
  const migrated=store.get(f.scope(),job),r=f.raw();
  assert.equal(migrated.phase,'SUBMISSION_UNCERTAIN');assert.equal(migrated.sendFact,'UNKNOWN');
  const history=JSON.parse(r.sd_legacy_source);assert.deepEqual(history.submission,{...f.before});
  for(const key of ['sd_error','sd_queue','http_status','outcome_code','sd_attempt','sd_request_intent','sd_usage','sd_usage_cost'])
   assert.equal(r[key],f.before[key],key);
  assert.equal(r.sd_deadline,f.before.sd_first_intent+24*3600_000);
  const status=validateGenerationStatus(store.status(f.scope(),job),job);
  assert.equal(status.lifecycle.queue,null);assert.equal(status.providerBill,'UNKNOWN');assert.equal(status.memberCharge,'UNKNOWN');
  const revision=r.sd_revision;store.get(f.scope(),job);assert.equal(f.raw().sd_revision,revision);
  f.executor.durable.start();await f.executor.durable.tick();await f.executor.durable.idle();
  await f.executor.durable.tick();await f.executor.durable.idle();assert.equal(f.calls.length,0);
  assert.ok(['SUBMISSION_UNCERTAIN','COLLECTION_STOPPED'].includes(f.raw().sd_phase));
  assert.deepEqual(JSON.parse(f.raw().sd_legacy_source).submission,{...f.before});
  await f.reopen();await f.executor.durable.tick();await f.executor.durable.idle();assert.equal(f.calls.length,0);
 });
});
test('RA05 a genuinely never-invoked current request makes one actual Create after ordinary wake',async t=>{
 const f=await originalArkCreateFixture(t,{mode:'inner'});await f.submit();assert.equal(f.calls.length,0);
 const [before]=f.rows();assert.equal(before.http_status,null);assert.equal(before.outcome_code,'CREATE_NOT_SENT_PROVEN');
 f.advance(60_000);await f.reopen();await f.executor.durable.tick();await f.executor.durable.idle();
 assert.equal(f.calls.length,1);await f.executor.durable.tick();await f.executor.durable.idle();assert.equal(f.calls.length,1);
});
test('RA05 first startup quarantines without a preliminary store read',async t=>{
 const f=await legacyRateLimit(t);await f.reopen();f.executor.durable.start();
 await f.executor.durable.tick();await f.executor.durable.idle();
 assert.equal(f.calls.length,0);assert.equal(f.raw().sd_send_fact,'UNKNOWN');
 assert.deepEqual(JSON.parse(f.raw().sd_legacy_source).submission,{...f.before});
});
test('RA05 a blocked historical FIFO head does not block a genuinely eligible row',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const f=await legacyRateLimit(t,{sd_legacy_source:JSON.stringify({kind:'existing-history'})}),before=f.raw();
 const next={...before,approval_id:'next-request',nonce:'next-nonce',job_id:'next-job',job_digest:'b'.repeat(64),output_dir:'media-output/next',sd_id:'next-durable',
  http_status:null,outcome_code:'CREATE_NOT_SENT_PROVEN',sd_error:null,sd_queue:null,sd_legacy_source:null,sd_first_intent:null,sd_journal:'[]',sd_next_at:0};
 f.db.prepare('INSERT INTO ark_submissions ('+Object.keys(next).join(',')+') VALUES ('+Object.keys(next).map(()=>'?').join(',')+')').run(...Object.values(next));
 const store=createDurableGenerationStore({db:f.db},{now:f.now});
 assert.ok(store.claim(f.scope(),'next-durable','next-worker',{dispatch:true}));
 assert.deepEqual(f.raw(),before);assert.equal(f.calls.length,0);
});

test('P1-2 post-invocation lost response stays UNKNOWN, accepted id survives, and deadline forbids replay',async t=>{
 for(const transportThrows of [false,true])await t.test(transportThrows?'lost-response':'accepted',async t=>{
  const f=await originalArkCreateFixture(t,{transportThrows});await f.submit();const [row]=f.rows();
  assert.equal(f.calls.length,1);assert.equal(row.sd_phase,transportThrows?'SUBMISSION_UNCERTAIN':'GENERATING');
  assert.equal(row.sd_send_fact,transportThrows?'UNKNOWN':'ACCEPTED');assert.equal(row.task_id,transportThrows?null:'fixture-provider-task');
  await f.submit();assert.equal(f.calls.length,1);
  if(transportThrows){
   const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
   f.advance(24*60*60*1000+1);const store=createDurableGenerationStore({db:f.db},{now:f.now});
   assert.equal(store.claim(f.scope(),row.sd_id,'deadline-check'),null);
   const status=store.status(f.scope(),row.sd_id);assert.equal(status.phase,'COLLECTION_DEADLINE_REACHED');assert.equal(store.get(f.scope(),row.sd_id).sendFact,'UNKNOWN');assert.equal(f.calls.length,1);
  }
 });
});

test('P1-2 reopened dispatch intent without a live proof stays UNKNOWN and cannot Create again',async t=>{
 const f=await originalArkCreateFixture(t,{mode:'inner'});await f.submit();const [original]=f.rows();
 const {createDurableGenerationStore,classifyCreateOutcome}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const store=createDurableGenerationStore({db:f.db},{now:f.now});f.advance(60_000);
 const token=store.claim(f.scope(),original.sd_id,'interrupted-dispatch',{dispatch:true});assert.ok(token);
 store.beginDispatch(f.scope(),token,()=>{});
 const abandoned=store.get(f.scope(),original.sd_id);assert.equal(abandoned.sendFact,'DISPATCH_INTENT');
 // Reopen the same physical database with no ephemeral executor invocation proof.
 const {DatabaseSync}=await import('node:sqlite'),reopenedDb=new DatabaseSync(f.db.location());
 try{
  f.advance(60*60*1000);const reopened=createDurableGenerationStore({db:reopenedDb},{now:f.now});
  assert.equal(reopened.claim(f.scope(),original.sd_id,'restart',{dispatch:true}),null);
  const after=reopened.get(f.scope(),original.sd_id);assert.equal(after.phase,'SUBMISSION_UNCERTAIN');assert.equal(after.sendFact,'UNKNOWN');
  assert.equal(after.requestId,original.approval_id);assert.equal(after.jobDigest,original.job_digest);assert.equal(f.calls.length,0);
 }finally{reopenedDb.close();}
 assert.equal(classifyCreateOutcome({invocationEvidence:{}}).kind,'UNKNOWN');
 assert.equal(classifyCreateOutcome({transportEvidence:{sent:false}}).kind,'UNKNOWN');
});

test('RA05 original status reads project retained uncertainty before any migration',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const {validateGenerationStatus}=await import('../../app/input/packages/dsh-delivery-results/lib/generation-status.js');
 const at=Date.parse('2026-10-23T17:00:00Z');
 const cases=[
  ['exact',{},'SUBMISSION_UNCERTAIN',at+86400000],
  ['live lease',{sd_service:'original-worker',poll_lease_token:'original-lease',poll_lease_expires_at:at+3600000},'SUBMISSION_UNCERTAIN',at+86400000],
  ['occupied history',{sd_legacy_source:JSON.stringify({kind:'existing-history',original:'retained'})},'SUBMISSION_UNCERTAIN',at+86400000],
  ['marked malformed error',{sd_error:'broken'},'COLLECTION_STOPPED',null],
  ['marked malformed queue',{sd_queue:'broken'},'COLLECTION_STOPPED',null],
  ['queue marker only',{http_status:null,outcome_code:null,sd_error:'broken'},'COLLECTION_STOPPED',null],
  ['expired original clock',{sd_first_intent:at-3*86400000},'COLLECTION_DEADLINE_REACHED',at-2*86400000],
  ['earlier original deadline',{sd_deadline:at+120000},'SUBMISSION_UNCERTAIN',at+120000],
  ['missing reliable clock',{sd_first_intent:null,sd_journal:'[]'},'COLLECTION_STOPPED',null],
  ['journal original clock',{sd_first_intent:null},'SUBMISSION_UNCERTAIN',at+86400000],
 ];
 for(const phase of ['QUEUED','NEEDS_CONFIRMATION'])for(const [name,values,expected,deadline] of cases)await t.test(phase+' '+name,async t=>{
  const f=await legacyRateLimit(t,{sd_phase:phase,...values}),job=f.locator.durableJobId;
  await f.reopen();
  const store=createDurableGenerationStore({db:f.db},{now:f.now});
  const held=store.preparationSource(f.scope(),{durableJobId:job});
  assert.ok(held.hostBinding);assert.equal(held.hostBinding.workId,'fixture-work');
  const before={submission:{...f.raw()},preparations:f.db.prepare('SELECT * FROM ark_preparations').all()};
  const beforeBytes=JSON.stringify(before),locator={workId:f.locator.workId,version:f.locator.version,durableJobId:job};
  const readCurrent=()=>({submission:{...f.raw()},preparations:f.db.prepare('SELECT * FROM ark_preparations').all()});
  const seen=[];
  for(const [route,read] of [
   ['status',()=>f.executor.durable.status(job)],
   ['readOriginal',()=>f.executor.durable.readOriginal(locator).status],
   ['held repeated readJobOriginal',async()=>{const result=await f.executor.durable.readJobOriginal({jobId:job,afterRevision:before.submission.sd_revision},{assertCurrent:f.scope().assertCurrent});return result.status;}],
   ['held readJobOriginal',async()=>{const result=await f.executor.durable.readJobOriginal({jobId:job},{assertCurrent:f.scope().assertCurrent});
    assert.deepEqual({workId:result.workId,version:result.version,durableJobId:result.durableJobId},locator);return result.status;}],
  ])await t.test(route,async()=>{
   try{
    const status=validateGenerationStatus(await read(),job);
    assert.equal(status.phase,expected);assert.equal(status.code,expected);
    assert.equal(status.revision,before.submission.sd_revision);assert.equal(status.updatedAt,before.submission.updated_at);
    assert.equal(status.taskIdKnown,false);assert.equal(status.providerOutcome,'UNKNOWN');
    assert.equal(status.providerBill,'UNKNOWN');assert.equal(status.memberCharge,'UNKNOWN');
    assert.equal(status.lifecycle.queue,null);assert.equal(status.queuePosition,null);
    assert.equal(status.lifecycle.deadlineAt,deadline===null?null:new Date(deadline).toISOString());
    assert.equal(status.lifecycle.state,{SUBMISSION_UNCERTAIN:'UNKNOWN_AFTER_SEND',COLLECTION_STOPPED:'STOPPED',COLLECTION_DEADLINE_REACHED:'COLLECTION_DEADLINE_REACHED'}[expected]);
    seen.push({route,status});
   }finally{assert.deepEqual(readCurrent(),before);assert.equal(JSON.stringify(readCurrent()),beforeBytes);assert.equal(f.calls.length,0);}
  });
  await t.test('diagnosis cannot advertise Create',()=>{
   assert.equal(store.queueDiagnosis(f.scope(),job,{capacity:2}),null);
   assert.equal(JSON.stringify(readCurrent()),beforeBytes);assert.equal(f.calls.length,0);
  });
  if(process.env.RNI_EVIDENCE_DIR){
   const fs=await import('node:fs'),path=await import('node:path');
   fs.writeFileSync(path.join(process.env.RNI_EVIDENCE_DIR,job+'-read-projection.json'),JSON.stringify({name,phase,before,after:readCurrent(),seen,calls:f.calls},null,2)+'\n');
  }
  f.executor.durable.start();await f.executor.durable.tick();await f.executor.durable.idle();
  f.advance(180000);await f.executor.durable.tick();await f.executor.durable.idle();assert.equal(f.calls.length,0);
 });
});

test('RA05 original status reads keep authority, revision and cancel transaction fences',async t=>{
 const {createDurableGenerationStore}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const {validateGenerationStatus}=await import('../../app/input/packages/dsh-delivery-results/lib/generation-status.js');
 await t.test('original preparation receipt and immutable request stay bound',async t=>{
  const f=await legacyRateLimit(t),job=f.locator.durableJobId;await f.reopen();
  const fs=await import('node:fs'),path=await import('node:path');
  const store=createDurableGenerationStore({db:f.db},{now:f.now});
  const held=store.preparationSource(f.scope(),{durableJobId:job});assert.ok(held.hostBinding);
  const receipt=path.resolve(path.dirname(path.dirname(f.db.location())),held.input.descriptorPath);
  const bytes=fs.readFileSync(receipt),before=f.raw();
  assert.throws(()=>f.db.prepare('UPDATE ark_submissions SET sd_request_intent=? WHERE sd_id=?').run('{}',job),/ARK_REQUEST_FACT_RETAINED/);
  try{
   fs.writeFileSync(receipt,Buffer.concat([bytes,Buffer.from('\n')]));
   await assert.rejects(f.executor.durable.readJobOriginal({jobId:job},{assertCurrent:f.scope().assertCurrent}),e=>e.code==='DELIVERY_FILE_DRIFT');
  }finally{fs.writeFileSync(receipt,bytes);}
  validateGenerationStatus((await f.executor.durable.readJobOriginal({jobId:job},{assertCurrent:f.scope().assertCurrent})).status,job);
  assert.deepEqual(f.raw(),before);assert.equal(f.calls.length,0);
 });
 await t.test('all scoped identities and original locator remain bound',async t=>{
  const f=await legacyRateLimit(t),job=f.locator.durableJobId;await f.reopen();
  const store=createDurableGenerationStore({db:f.db},{now:f.now}),before={...f.raw()};
  for(const key of ['ownerKey','providerKey','accountKey','recoveryScope']){
   const wrong={...f.scope(),[key]:key==='recoveryScope'?'different-scope':'f'.repeat(64)};
   assert.throws(()=>store.status(wrong,job),e=>e.code==='DURABLE_JOB_NOT_FOUND');
   assert.throws(()=>store.queueDiagnosis(wrong,job,{capacity:2}),e=>e.code==='DURABLE_JOB_NOT_FOUND');
  }
  for(const change of [{workId:'foreign-work'},{version:'V8'}]){
   assert.throws(()=>f.executor.durable.readOriginal({workId:f.locator.workId,version:f.locator.version,durableJobId:job,...change}),e=>e.code==='PREPARATION_BINDING_DRIFT');
  }
  const denied=Object.assign(Error('read revoked'),{code:'OWNER_CHANGED'});
  assert.throws(()=>store.status({...f.scope(),assertCurrent(){throw denied;}},job),e=>e===denied);
  await assert.rejects(f.executor.durable.readJobOriginal({jobId:job},{assertCurrent(){throw denied;}}),e=>e===denied);
  let checks=0;
  await assert.rejects(f.executor.durable.readJobOriginal({jobId:job},{assertCurrent(){if(++checks===2)throw denied;}}),e=>e===denied);
  assert.ok(checks>=2);assert.deepEqual({...f.raw()},before);assert.equal(f.calls.length,0);
 });
 await t.test('current revision survives read and stale cancellation is rejected',async t=>{
  const f=await legacyRateLimit(t),job=f.locator.durableJobId;await f.reopen();
  const status=validateGenerationStatus(f.executor.durable.status(job),job),before={...f.raw()};
  const store=createDurableGenerationStore({db:f.db},{now:f.now});
  f.db.prepare('UPDATE ark_submissions SET sd_revision=sd_revision+1 WHERE sd_id=?').run(job);
  const concurrent={...f.raw()};
  assert.throws(()=>store.cancel(f.scope(),job,status.revision),e=>e.code==='DURABLE_STATE_CONFLICT');
  assert.deepEqual({...f.raw()},concurrent);
  const result=store.cancel(f.scope(),job,concurrent.sd_revision);
  assert.equal(result.phase,'COLLECTION_STOPPED');assert.equal(result.sendFact,'UNKNOWN');
  assert.deepEqual(JSON.parse(f.raw().sd_legacy_source).submission,concurrent);
  assert.equal(f.raw().sd_deadline,before.sd_first_intent+86400000);
  validateGenerationStatus(f.executor.durable.status(job),job);assert.equal(f.calls.length,0);
 });
});

test('original collector bounds unchanged revision waits, wakes on local events and closes pending reads',async t=>{
 const {createDurableCollector}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 for(const mode of ['event','lost-notify','timeout','cancel','owner','closed','already-changed','other-job','terminal'])await t.test(mode,async()=>{
  let revision=7,revoked=false,phase='GENERATING',notifications=0,claims=0;const timers=[];
  const scope={ownerKey:'a'.repeat(64),providerKey:'b'.repeat(64),accountKey:'c'.repeat(64),recoveryScope:'original',
   assertCurrent(){if(revoked)throw Object.assign(Error('revoked'),{code:'OWNER_CHANGED'});}};
  const store={status(s,id){s.assertCurrent();assert.equal(s.ownerKey,scope.ownerKey);return {durableJobId:id,revision,phase};},
   list:()=>[{durableJobId:mode==='other-job'?'other':'original',phase:'GENERATING'}],claim(){claims++;return null;}};
  const collector=createDurableCollector({store,captureScope:()=>scope,collect:()=>{throw Error('unexpected collect');},
   notify(){notifications++;if(mode==='lost-notify')throw Error('notification unavailable');},
   setTimer(fn,ms){const v={fn,ms,unref(){}};timers.push(v);return v;},clearTimer(v){v.cleared=true;}});
  const abort=new AbortController();
  if(mode==='already-changed')revision=8;
  if(mode==='terminal')phase='SUBMISSION_UNCERTAIN';
  const promise=collector.waitForRevision(scope,'original',7,{signal:abort.signal,assertCurrent:scope.assertCurrent});
  let settled=false;promise.then(()=>settled=true,()=>settled=true);
  if(['owner','cancel','closed'].includes(mode)){
   const rejected=assert.rejects(promise);
   if(mode==='owner'){revoked=true;timers[0].fn();}
   if(mode==='cancel')abort.abort();
   if(mode==='closed')await collector.stop();
   await rejected;
  }else if(['already-changed','terminal'].includes(mode)){assert.equal((await promise).revision,revision);assert.equal(timers.length,0);}
  else if(mode==='timeout'){assert.equal(timers[0].ms,15000);timers[0].fn();assert.equal((await promise).revision,7);}
  else{
   await Promise.resolve();assert.equal(settled,false);
   revision=8;await collector.tick();await Promise.resolve();
   if(mode==='other-job'){assert.equal(settled,false);timers[0].fn();}
   assert.equal((await promise).revision,8);
  }
  await collector.stop();assert.ok(timers.every(x=>x.cleared));assert.ok(claims<=1);assert.ok(notifications<=1);
 });
});

test('normal local status tool preserves revision and refuses owner, service and cancellation drift',async t=>{
 const {createGenerationStatusTool}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 for(const mode of ['fresh','repeated','owner','service','session','session-id','cancel','bad-revision'])await t.test(mode,async()=>{
  const accountOwner={memberId:'member-1',platformOrigin:'https://member.invalid'},abort=new AbortController();
  let revoked=false,reads=0,seen;
  const denied=Object.assign(Error('owner revoked'),{code:'MEMBER_CHANGED'});
  const status={schemaVersion:1,durableJobId:'original',revision:8,phase:'GENERATING',code:'TASK_ACCEPTED',updatedAt:'2026-10-29T00:59:52.112Z',
   elapsedMs:10,queuePosition:null,taskIdKnown:true,canCancel:true,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'};
  const bindings={captureGenerationOwner:()=>({accountOwner,assertCurrent(){if(revoked)throw denied;}})};
  let service={async readJobOriginal(input,control){reads++;seen=input;control.assertCurrent();await Promise.resolve();
   if(mode==='owner')revoked=true;if(mode==='service')service={...service};if(mode==='cancel')abort.abort();
   if(mode==='session')exec.agent.session={header:{id:'replacement',accountOwner}};
   if(mode==='session-id')exec.agent.session.header.id='replacement';
   control.assertCurrent();return {durableJobId:'original',status};}};
  const ctx={get:key=>key==='videoSettingsBindings'?bindings:key==='arkGenerationDurable'?service:undefined,effect(){}};
  const tool=createGenerationStatusTool(ctx),exec={agent:{session:{header:{accountOwner}}},signal:abort.signal};
  const args={jobId:'original',...(mode==='fresh'?{}:{afterRevision:mode==='bad-revision'?0:7})};
  if(['owner','service','session','session-id','cancel','bad-revision'].includes(mode))await assert.rejects(tool.execute(args,exec));
  else{assert.deepEqual(await tool.execute(args,exec),status);assert.deepEqual(seen,args);}
  assert.equal(reads,mode==='bad-revision'?0:1);
 });
});

test('Build89 T6 F03: original status wait pins header identity and cwd and removes pending readers',async t=>{
 const {getEventListeners}=await import('node:events');
 const {createGenerationStatusTool}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
 const {createDurableCollector}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 for(const mode of ['unchanged','header-replaced','cwd-mutated','session-id-mutated','cancel','closed'])await t.test(mode,async()=>{
  let revision=7,statusReads=0;const timers=[],effects=[],abort=new AbortController();
  const accountOwner={memberId:'member-1',platformOrigin:'https://member.invalid'};
  const scope={ownerKey:'a'.repeat(64),providerKey:'b'.repeat(64),accountKey:'c'.repeat(64),recoveryScope:'original',assertCurrent(){}};
  const status=()=>({schemaVersion:1,durableJobId:'original',revision,phase:'GENERATING',code:'TASK_ACCEPTED',updatedAt:'2026-10-29T00:59:52.112Z',
   elapsedMs:10,queuePosition:null,taskIdKnown:true,canCancel:true,providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN'});
  const store={status(){statusReads++;return status();},list:()=>[],claim(){throw Error('Unexpected claim');}};
  const collector=createDurableCollector({store,captureScope:()=>scope,collect(){throw Error('Unexpected provider read');},
   setTimer(fn,ms){const timer={fn,ms,unref(){}};timers.push(timer);return timer;},clearTimer(timer){timer.cleared=true;}});
  const service={async readJobOriginal(args,control){return {durableJobId:'original',status:await collector.waitForRevision(scope,args.jobId,args.afterRevision,control)};}};
  const bindings={captureGenerationOwner:()=>({accountOwner,assertCurrent(){}})};
  const ctx={get:k=>k==='videoSettingsBindings'?bindings:k==='arkGenerationDurable'?service:undefined,effect(fn){effects.push(fn());}};
  const exec={agent:{session:{id:'session-1',header:{id:'session-1',cwd:'/original-workspace',accountOwner}}},signal:abort.signal};
  const promise=createGenerationStatusTool(ctx).execute({jobId:'original',afterRevision:7},exec);
  const outcome=mode==='unchanged'?promise:assert.rejects(promise);
  assert.equal(timers.length,1);assert.equal(timers[0].ms,15000);assert.equal(getEventListeners(abort.signal,'abort').length,1);
  if(mode==='header-replaced')exec.agent.session.header={...exec.agent.session.header};
  if(mode==='cwd-mutated')exec.agent.session.header.cwd='/changed-workspace';
  if(mode==='session-id-mutated')exec.agent.session.id='different-session';
  if(mode==='cancel')abort.abort();if(mode==='closed')effects.forEach(fn=>fn());
  revision=8;timers[0].fn();
  const answer=await outcome;if(mode==='unchanged')assert.equal(answer.revision,8);
  assert.ok(timers.every(timer=>timer.cleared));assert.equal(getEventListeners(abort.signal,'abort').length,0);
  const reads=statusReads;timers[0].fn();assert.equal(statusReads,reads);await collector.stop();
 });
});

test('D original collector cancellation waits for the selected worker closure, retaining other work and provider facts',async()=>{
 const {createDurableCollector}=await import('../../app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
 const phases=new Map([['original','GENERATING'],['other','GENERATING']]),started=new Map(),claims=new Set(),released=new Map();
 let revoked=false;
 const scope={ownerKey:'a'.repeat(64),providerKey:'b'.repeat(64),accountKey:'c'.repeat(64),recoveryScope:'original',
  assertCurrent(){if(revoked)throw Object.assign(Error('revoked'),{code:'OWNER_CHANGED'});}};
 const store={list:()=>[...phases].map(([durableJobId,phase])=>({durableJobId,phase})),
  status:(_s,id)=>({durableJobId:id,phase:phases.get(id),revision:phases.get(id)==='GENERATING'?1:2,taskId:'accepted-'+id}),
  claim(_s,id){if(claims.has(id))return null;claims.add(id);return {id};},
  get:(_s,id)=>({durableJobId:id,taskId:'accepted-'+id,phase:phases.get(id)}),
  assertCurrent:s=>s.assertCurrent(),renew(){},suspend(){},defer(){},
  cancel(s,id){s.assertCurrent();phases.set(id,'COLLECTION_STOPPED');return this.status(s,id);}};
 const collector=createDurableCollector({store,captureScope:()=>scope,
  collect(job,control){started.set(job.durableJobId,control.signal);return new Promise(resolve=>released.set(job.durableJobId,resolve));}});
 await collector.tick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(started.size,2);
 let settled=false;const stop=collector.cancelAndWait(scope,'original',1).then(value=>{settled=true;return value;});
 await Promise.resolve();assert.equal(settled,false);
 assert.equal(started.get('original').aborted,true);assert.equal(started.get('other').aborted,false);
 released.get('original')({});const result=await stop;
 assert.equal(result.taskId,'accepted-original');assert.equal(result.phase,'COLLECTION_STOPPED');
 assert.equal(collector.hasActiveWork(),true);
 const closing=collector.stop();released.get('other')({});await closing;
 assert.equal(collector.hasActiveWork(),false);
});


test('D account read uses the original credential GET once, projects bounded fields and never changes the ledger',async t=>{
 const f=await originalArkCreateFixture(t,{accountResponse:at=>({total:3,items:[
  {id:'fixture-provider-task',created_at:at/1000-60,status:'succeeded',model:'seedance',usage:{completion_tokens:20,total_tokens:20},
   content:{video_url:'https://example.invalid/private'},error:{message:'private'}},
  {id:'foreign-task',created_at:at/1000-30,status:'running',model:'seedance'},
  {id:'old-task',created_at:at/1000-8*86400,status:'failed',model:'seedance'}]})});
 await f.submit();assert.equal(f.calls.filter(x=>x.method==='GET').length,0,'no automatic account fetch');
 const before=JSON.stringify(f.rows()),view=await f.readAccount();
 assert.equal(view.schema_version,'huizuo-seedance-account-view.v1');assert.equal(view.complete,true);
 assert.equal(view.tasks.length,2);assert.equal(view.tasks[0].providerTaskId,'foreign-task');assert.equal(view.tasks[0].jobId,null);
 assert.equal(view.tasks[1].jobId,f.locator.durableJobId);assert.equal(view.tasks[1].runId,null);
 assert.deepEqual(view.tasks[1].usage,{completionTokens:20,totalTokens:20});
 const query=new URL(f.calls.find(x=>x.method==='GET').url);assert.equal(query.pathname,'/api/v3/contents/generations/tasks');
 assert.equal(query.searchParams.get('page_num'),'1');assert.equal(query.searchParams.get('page_size'),'100');
 assert.equal(f.calls.filter(x=>x.method==='POST').length,1,'only the explicit original fixture submit');
 assert.equal(JSON.stringify(f.rows()),before);assert.doesNotMatch(JSON.stringify(view),/private|video_url|offline-inert|authorization|balance|amount/);
 assert.equal(view.billingCentre.url,'https://console.volcengine.com/finance/account-overview');
});
test('D account truncation invalid rows and a disappearing account never become a complete or cross-owner answer',async t=>{
 const f=await originalArkCreateFixture(t,{accountResponse:at=>({total:200,items:Array.from({length:100},(_,i)=>({
 id:'task-'+i,created_at:at/1000-i-1,status:'running',model:'seedance'}))})});
 const before=JSON.stringify(f.rows()),view=await f.readAccount();
 assert.equal(view.tasks.length,100);assert.equal(view.complete,false);assert.equal(f.calls.length,1);
 assert.equal(JSON.stringify(f.rows()),before);
 const g=await originalArkCreateFixture(t,{accountResponse:()=>({total:1,items:[{id:'broken',status:'running'}]})});
 const invalid=await g.readAccount();assert.equal(invalid.complete,false);assert.equal(invalid.tasks.length,0);
 let revoke;const h=await originalArkCreateFixture(t,{accountResponse:()=>({total:0,items:[]}),accountHook:()=>revoke()});
 revoke=h.revoke;await assert.rejects(h.readAccount(),e=>e.code==='OWNER_CHANGED');
});
