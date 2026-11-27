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
  return {p,s,child,result,intents,consent,initial,direct,attempt:(options={})=>resume.execute({manifestPath:p.manifestPath,platform:'douyin',intentId:child,...options},p.exec),entries:()=>resumeEntries};
}


test('observation107 scheduled compose unrelated existing child from another work',async t=>{
  const f=await preparedSchedule(t),{p,s}=f;
  const originalEvents=s.events.slice();
  const name='work/other-manifest.json', path=join(p.assets,name);
  const changed=JSON.parse(await readFile(join(p.assets,p.manifestPath),'utf8'));
  const bytes=Buffer.from('different inert asset from another owner-authorized task');
  const {createHash}=await import('node:crypto');
  await writeFile(join(p.assets,'work','other-video.mp4'),bytes);
  changed.video={path:'other-video.mp4',sha256:createHash('sha256').update(bytes).digest('hex')};
  changed.package_id='different-fixture-original-work';
  await writeFile(path,JSON.stringify(changed));
  const oldTask=structuredClone(s.task),clock=Date.now,now=clock();
  s.idle.resolve();
  await new Promise(setImmediate);
  Date.now=()=>now+61_000;
  t.after(()=>{Date.now=clock;});
  assert.equal((await s.runtime.runNow('schedule-original')).admitted,true);
  const other=await f.direct.execute({manifestPath:name,platforms:['douyin']},p.exec);
  assert.ok(other.intent_id);
  const rows=p.counts.upload.filter(x=>x.platform==='douyin');
  assert.equal(rows.length,2,JSON.stringify([other.status,other.code,other.error?.code,other.results?.douyin?.code]));
  const otherChild=rows[1].intentId;
  assert.notEqual(otherChild,f.child);
  assert.equal(await p.publisher.taskRootOf(otherChild),other.intent_id);
  assert.notEqual(other.intent_id,f.result.intent_id);
  Date.now=clock; s.task=oldTask; s.events.splice(0,s.events.length,...originalEvents);
  const before=[p.counts.upload.length,p.counts.submit.length];
  let answer,code;
  try{answer=await f.attempt({intentId:otherChild});code=answer?.error?.code??answer?.result?.code??answer?.code??null;}catch(err){code=err.code??err.name;}
  assert.ok(code||answer?.status==='CONFIRMATION_REQUIRED');
  assert.equal(p.counts.upload.length,before[0]);assert.equal(p.counts.submit.length,before[1]);
  assert.equal(f.entries(),0,'the valid durable child of a different task cannot enter the authorized work resume');
  t.diagnostic(JSON.stringify({scenario:'other real work, real durable child',originalAndForeignRootsDistinct:true,provenDurable:true,code,status:answer?.status??null,extraUploads:0,extraSubmits:0,gateToActualPublisher:f.entries()}));
});
