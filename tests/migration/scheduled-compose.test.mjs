import test from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFile,writeFile} from 'node:fs/promises';
const root=resolve(process.env.HUIZUO_CANDIDATE??process.cwd());
const fromCandidate=path=>import(pathToFileURL(join(root,path)));
const {platform}=await fromCandidate('tests/migration/one-sentence-prd-t6-r1-modules.mjs');
const {publishFixture}=await fromCandidate('tests/migration/one-sentence-prd-t6-r1-publish-fixture.mjs');
const {fixture}=await fromCandidate('tests/migration/scheduled-edit-publish-authority.test.mjs');
const {createPublishIntentAuthority}=await platform('publish-intent.js');
const {createPublishConsent}=await platform('publish-consent.js');
const {createDirectHumanPublishTool,createDirectHumanResumeComposeTool}=await platform('tools.js');
const {canonicalDigest}=await platform('contracts.js');
const platforms=['douyin','wechat_channels','kuaishou'];

async function preparedSchedule(t) {
  const p=publishFixture(t,'fixture', {platforms,async onUpload({input}){
    if(input.platform!=='douyin')return;
    const l=input.composePageLifecycle;
    await l.recordOwned({target_id:'original-bound-douyin',origin:input.origin,path:'/creator-micro/content/upload'});
    await l.recordFileBound({video_file_binding_sha256:input.sealedAssets.video.sha256});
    throw Object.assign(Error('fixture cover uncertain after file binding'),{code:'DOUYIN_UPLOAD_VERTICAL_COVER_UNCERTAIN',outcome:'UNCERTAIN'});
  }});
  const s=fixture(p.exec.agent);
  t.after(()=>s.runtime.dispose());
  p.host.ctx.agents.currentInitiator=()=>p.exec.agent;
  p.host.services.set('schedule',{captureDelivery:(sessionId,messageId)=>s.runtime.captureDelivery(sessionId,messageId)});
  assert.equal((await s.runtime.runNow('schedule-original')).admitted,true);
  const intents=createPublishIntentAuthority({hostStateRoot:p.host.userData});
  const consent=createPublishConsent({ctx:p.host.ctx,sessionAuthority:p.sessionAuthority,intentAuthority:intents});
  const config={consent,preflight:p.preflight};
  const direct=createDirectHumanPublishTool(p.publisher,p.assets,p.sessionAuthority,intents,config);
  const result=await direct.execute({manifestPath:p.manifestPath,platforms},p.exec);
  assert.ok(result.intent_id);
  assert.equal(p.counts.upload.filter(x=>x.platform==='douyin').length,1);
  assert.equal(p.counts.submit.filter(x=>x.platform==='douyin').length,0);
  const child=p.counts.upload.find(x=>x.platform==='douyin').intentId;
  assert.equal(await p.publisher.taskRootOf(child),result.intent_id);
  const initial=consent.pendingCard(p.exec,consent.capture(p.exec),{});
  assert.equal(initial.card.scope.kind,'PLAN');
  assert.equal(initial.confirmed,true);
  let resumeEntries=0;
  // The test identifies whether the real authorization gate passes, without
  // opening any platform or making a second upload. The getter proxy observes
  // the native method and the original implementation still applies its guards.
  const publisher=Object.create(p.publisher,{resumeCompose:{value:async(...args)=>{
    resumeEntries++;
    return p.publisher.resumeCompose(...args);
  }}});
  const resume=createDirectHumanResumeComposeTool(publisher,p.assets,p.sessionAuthority,intents,config);
  return {p,s,child,result,intents,consent,initial,attempt:(options={})=>resume.execute({manifestPath:p.manifestPath,platform:'douyin',intentId:child,...options},p.exec),entries:()=>resumeEntries};
}

for(const scenario of ['original-child','foreign-member','unrelated-intent','unrelated-work','changed-objective','revoked-schedule']){
 test('observation107 scheduled compose '+scenario,async t=>{
  const f=await preparedSchedule(t),{p,s}=f;
  let options={};
  if(scenario==='foreign-member')p.world.memberChanged=true;
  if(scenario==='unrelated-intent')options.intentId=canonicalDigest(['separate-unrelated-child']);
  if(scenario==='unrelated-work'){
    const manifest=JSON.parse(await readFile(join(p.assets,p.manifestPath),'utf8'));
    const otherCopy='separate-copy.json';
    const bytes=Buffer.from(JSON.stringify({title:'不同作品',lead:'独立夹具',description:'测试'}));
    const {createHash}=await import('node:crypto');
    await writeFile(join(p.assets,'work',otherCopy),bytes);
    manifest.package_id='separate-work';
    manifest.platforms.douyin.copy={path:otherCopy,sha256:createHash('sha256').update(bytes).digest('hex')};
    options.manifestPath='work/separate-work.json';
    await writeFile(join(p.assets,options.manifestPath),JSON.stringify(manifest));
  }
  if(scenario==='changed-objective')s.task={...s.task,record:{...s.task.record,prompt:'仅生成视频，请勿发布'}};
  if(scenario==='revoked-schedule')s.task={...s.task,status:'ended'};
  const before=[p.counts.upload.length,p.counts.submit.length];
  let answer,code;
  try{answer=await f.attempt(options);code=answer?.error?.code??answer?.result?.code??answer?.code??null;}catch(err){code=err.code??err.name;}
  const report={scenario,gateToActualPublisher:f.entries(),code,status:answer?.status??null,suppliedNewConfirmation:false,
    extraUploads:p.counts.upload.length-before[0],extraSubmits:p.counts.submit.length-before[1]};
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.extraUploads,0);assert.equal(report.extraSubmits,0);
  if(scenario==='original-child'){
    assert.equal(f.entries(),1,'the existing plan scope should let its own durable child reach the native resume publisher');
  }else{
    assert.ok(code||answer?.status==='CONFIRMATION_REQUIRED','different scope should fail closed');
    assert.notEqual(answer?.status,'SUBMITTED_ALL_REQUESTED');
  }
 });
}
