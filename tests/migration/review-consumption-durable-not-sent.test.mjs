import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};return n(s,c);}});
async function originalArkCreateFixture(t,{transportThrows=false,deny=false,mode='accepted'}={}){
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
 const executor=await createArkExecutor({workspaceRoot:workspace,durableHost:host,now:()=>at,
  resolveCredential:async()=>{check();return 'offline-inert-value';},resolveProviderBinding:async()=>provider,
  resolveVideoBinding:async name=>{const i=['甲','乙'].indexOf(name);return {characterId:'role-'+i,characterName:name,
   catalogRevision:'c'.repeat(64),personAssetId:'image'+i,voiceAssetId:'voice'+i};},
  assertCharacterAuthority:check,revalidateCharacterAuthority:async()=>check(),assertRightsAuthority:()=>{throw Error('not a current rights path');},
  probeVideo:async()=>{throw Error('unexpected probe');},decodeVideo:async()=>{throw Error('unexpected decode');},verifyImage:async()=>{},
  fetchImpl:async(url,options)=>{assert.equal(options.method,'POST');assert.ok(url.endsWith('/contents/generations/tasks'));
   calls.push({method:options.method,contentTypes:JSON.parse(options.body).content.map(v=>v.type)});
   if(transportThrows)throw Error('offline transport outcome unknown');
   return new Response(JSON.stringify({id:'fixture-provider-task'}),{status:200});}});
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
 t.after(()=>{db.close();fs.rmSync(workspace,{recursive:true,force:true});});
 return {executor,submit,calls,locator,ownerKey,denied,db,scope,claim,originalClaim:()=>originalClaim,advance:ms=>{at+=ms;},now:()=>at,rows:()=>db.prepare('SELECT * FROM ark_submissions').all()};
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
