import test from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname,relative} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,symlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {outputFixture,confirmHost,platform} from './build90-handoff-r7-gaps-fixture.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const {normalizeHumanCommandText}=await platform('contracts.js');

for(const [id,text,platforms] of [
 [9,'帮我剪辑这个视频并发布到抖音',['douyin']],
 [10,'把这个视频剪好，发到抖音',['douyin']],
 [11,'剪这个视频，加字幕和封面，做好后直接发到抖音',['douyin']],
 [27,'把这个视频剪好并发到抖音和快手',['douyin','kuaishou']],
 [28,'把这个视频剪好，并发到抖音和快手',['douyin','kuaishou']],
 [39,'把这个视频剪好，并发布到抖音',['douyin']],
])test('R7-GAPS id'+id+' original first source reaches actual mounted Host publisher: '+text,async t=>{
 const f=await outputFixture(t,{text,platforms}),first=await f.run();
 assert.ok(f.world.lastRender,JSON.stringify(first));assert.equal(f.outputs.length,1);
 assert.equal(first.overall,'NEEDS_CONFIRMATION',JSON.stringify(first));
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 assert.equal(f.observed.frozenSettings.execution.mode,'ONE_SENTENCE');
 assert.equal(f.observed.frozenSettings.execution.humanSource.humanMessageId,'human-1');
 const result=await confirmHost(f,first);
 assert.equal(result.overall,'DONE',JSON.stringify(result));
 assert.ok(!result.card,'consumed current confirmation must not leave another pending card');
 assert.deepEqual(f.counts.submit.map(x=>x.platform).sort(),[...platforms].sort());
 assert.equal(f.counts.upload.length,platforms.length);
 assert.equal(f.counts.grant,0,'one-time task and its real confirmation cannot create a long-term grant');
 assert.equal(f.grants.size,0);assert.ok(f.observed.authorities.length>0);
 if(id===39)assert.equal(f.observed.authorities.length,1,'exactly one native-verified consumer authority for the first affirmative source');
 for(const source of f.observed.authorities){
  assert.equal(source.humanMessageId,'human-1');
  assert.equal(source.authorizationText,normalizeHumanCommandText(text));
 }
 const task=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
 assert.equal(task.data.manifestPath,join(f.outputs[0].outputRoot,'manifest.json'));
 const taskId=task.data.taskIntentId;assert.match(taskId,/^[a-f0-9]{64}$/);
 const before=await f.publisher.taskStates.list(taskId);assert.equal(before.length,platforms.length);
 assert.ok(before.every(r=>r.submit_actions===1));
 await f.host.call('task_status');await f.run();
 await f.host.call('publish',{manifestPath:task.data.manifestPath,platforms,expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.upload.length,platforms.length);assert.equal(f.counts.submit.length,platforms.length);
 assert.equal(f.outputs.length,1);assert.deepEqual(await f.publisher.taskStates.list(taskId),before);
});

test('R7-GAPS id12 membership changes at actual publish handoff; completed render survives with no effects',async t=>{
 const f=await outputFixture(t,{text:'剪好这个视频并发到抖音',beforeConsumer:async f=>{f.world.memberChanged=true;}});
 const result=await f.run();
 assert.notEqual(result.overall,'DONE');assert.equal(f.observed.consumerCalls,1);
 assert.ok(f.world.membershipRejects>0,'actual consumer must recheck captured membership');
 assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);assert.equal(f.counts.grant,0);
 assert.ok(f.world.lastRender);assert.equal(f.outputs.length,1);assert.ok(Object.keys(f.host.readRecord().pipelines).length>0);
 const output=f.outputs[0];assert.equal(sha(readFileSync(join(output.outputRoot,'manifest.json'))),output.receipt.manifest_sha256);
});
for(const options of [{outside:false},{outside:true},{outside:true,explicit:true}])test('R7-GAPS R4-05 ordinary producer allocation and Host publish: '+JSON.stringify(options),async t=>{
 const f=await outputFixture(t,options),first=await f.run();assert.equal(f.outputs.length,1,JSON.stringify(first));
 const result=await confirmHost(f,first);
 const output=f.outputs[0],path=join(output.outputRoot,'manifest.json');
 assert.equal(dirname(output.outputRoot),f.outputDirectory??join(f.workspace,'media-output'));
 assert.equal(relative(f.publisherRoot,path).startsWith('..'),options.outside);
 assert.equal(sha(readFileSync(path)),output.receipt.manifest_sha256);
 assert.equal(f.counts.upload.length,1,JSON.stringify(result));assert.equal(f.counts.submit.length,1,JSON.stringify(result));
 const record=f.host.readRecord(),publish=Object.values(record.pipelines).find(p=>p.kind==='publish');
 assert.equal(publish.data.manifestPath,path);assert.equal(first.produced.adoptedOutput.workId,output.receipt.work_id);
 assert.equal(first.produced.adoptedOutput.version,output.receipt.version);assert.equal(first.produced.adoptedOutput.task.taskId,output.manifest.task_id);
 await f.host.call('publish',{manifestPath:path,platforms:['douyin'],expectedPublishBinding:result.publishBinding.revision});
 assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);assert.equal(f.outputs.length,1);
 await assert.rejects(f.host.ctx.tools.get('platform_publish_direct').execute({manifestPath:path,platforms:['douyin']},f.exec),{code:'DIRECT_PUBLISH_MANIFEST_PATH_INVALID'});
 assert.equal(f.counts.submit.length,1);
});

test('R7-GAPS R4-05 external handoff binds exact original work, path, version and bytes',async t=>{
 const f=await outputFixture(t),first=await f.run(),result=await confirmHost(f,first);assert.equal(f.counts.submit.length,1,JSON.stringify(result));
 const output=f.outputs[0],path=join(output.outputRoot,'manifest.json'),bytes=readFileSync(path),a=first.produced.adoptedOutput;
 const binding={...a.task,workId:a.workId,version:a.version,sha256:a.manifestSha256},port=f.host.ctx.get('platformPublishReadback');
 let dispatches=0;const invoke=async(p=path,b=binding)=>port.withManifestForHost(p,f.exec,b,()=>{dispatches++;});
 await invoke();assert.equal(dispatches,1);dispatches=0;
 const unowned=join(f.assets,'unauthorized-output'),near=output.outputRoot+'-near';mkdirSync(unowned);mkdirSync(near);
 for(const dir of [unowned,near])writeFileSync(join(dir,'manifest.json'),bytes);
 const link=join(f.assets,'linked-output');symlinkSync(output.outputRoot,link);
 for(const p of [join(unowned,'manifest.json'),join(near,'manifest.json'),join(link,'manifest.json'),
  output.outputRoot+'/../'+output.outputRoot.split('/').at(-1)+'/manifest.json','relative/manifest.json'])await assert.rejects(invoke(p));
 for(const b of [{...binding,taskId:'unrelated-task'},{...binding,workId:'unrelated-work'},{...binding,version:binding.version+1},
  {...binding,sha256:'0'.repeat(64)},{...binding,sessionId:'unrelated-session'}])await assert.rejects(invoke(path,b));
 const reference=f.dispatch.find(d=>d.name==='platform_publish_direct').arguments.manifestPath;
 await assert.rejects(f.host.ctx.tools.get('platform_publish_direct').execute({manifestPath:reference,platforms:['douyin']},f.exec));
 writeFileSync(path,Buffer.concat([bytes,Buffer.from(' ')]));await assert.rejects(invoke());writeFileSync(path,bytes);
 await f.store.update(f.ownerKey,f.check,state=>{state.works[binding.workId].grants[binding.sessionId].enabled=false;});
 await assert.rejects(invoke());assert.equal(dispatches,0);assert.equal(f.counts.upload.length,1);assert.equal(f.counts.submit.length,1);
 assert.deepEqual(readFileSync(path),bytes);assert.equal(f.outputs.length,1);
});

for(const reason of ['revoked-work-grant','path-policy-denied'])test('R7-GAPS R4-05 definite pre-dispatch rejection is not UNKNOWN: '+reason,async t=>{
 const f=await outputFixture(t,{beforePublish:async({f,store,ownerKey,check,receipt})=>{
  if(reason==='revoked-work-grant')await store.update(ownerKey,check,state=>{state.works[receipt.work_id].grants[f.exec.agent.id].enabled=false;});
  else {const bindings=f.host.services.get('videoSettingsBindings');f.host.services.set('videoSettingsBindings',{...bindings,
   assertContentReadPath(){throw Object.assign(Error('fixture access revoked'),{code:'SOURCE_NOT_AUTHORIZED'});}});}
 }});
 const result=await f.run(),publish=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
 assert.equal(f.outputs.length,1);assert.equal(f.counts.upload.length,0);assert.equal(f.counts.submit.length,0);
 assert.ok(publish,JSON.stringify(result));const step=publish.steps.find(s=>s.stage==='publish');
 assert.equal(step.state,'FAILED',JSON.stringify({result,step}));assert.equal(step.execution.state,'NOT_STARTED');
 assert.equal(result.platforms.douyin.may_have_submitted,false);assert.equal(result.platforms.douyin.publication,'NOT_SUBMITTED');
 assert.equal(f.dispatch.filter(d=>d.name==='platform_publish_direct').length,0);
});

