import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import './one-sentence-prd-t6-r1-modules.mjs';
import {createHost,createWorld,loadHost,SESSION,SID,OWNER} from './helpers/pipeline-fake-host.mjs';

import {styleSha256} from '../../packages/settings/video-settings/src/style.ts';
const hostModules=await loadHost(process.env.R41_TREE??fileURLToPath(new URL('../../',import.meta.url)));
const target='generation-03d842e3cca4479d964de93e',sibling='generation-d6618e374031a58d773891cc';
const job='prep-bf0db0f4-3ec1-436d-b7a8-50defd358cd7',workId='a3538b6c-47e2-4bf4-b47e-a33851655752';
const source='media-output/run-tv8x50/generated.mp4';
const text='继续剪辑《不降价》原任务：沿用原 '+target+' 和现有 '+source+'，续接字幕、封面和本地成片。不重新生成、不新增付费、不上传、不发布。';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

for(const variant of ['valid','foreignSession','wrongTask','ambiguous','otherBytes','wrongPath','missingJob','wrongOwner','wrongReceipt','twoTasks','twoPaths','pathWithoutId','idWithoutPath','changedSource','originalPathOnly']){
 test('local edit selects a named delivered source across an older Ark tool record and workspace copy: '+variant,async t=>{
  const workspace=mkdtempSync(join(tmpdir(),'named-delivered-'));t.after(()=>rmSync(workspace,{recursive:true,force:true}));
  const generated=join(workspace,source),copy=join(workspace,'不降价','source.mp4');
  mkdirSync(dirname(generated),{recursive:true});mkdirSync(dirname(copy));writeFileSync(generated,'source video bytes');
  writeFileSync(copy,variant==='otherBytes'?'unrelated video':readFileSync(generated));
  const srt=join(dirname(copy),'subtitles.srt');writeFileSync(srt,'1\n00:00:00,000 --> 00:00:01,000\n不降价\n');
  const receipt={job_id:target,job_digest:'f'.repeat(64),video:{path:source,sha256:sha(readFileSync(generated))}};
  const encoded=JSON.stringify(receipt);writeFileSync(join(dirname(generated),'ark-completion-receipt.json'),encoded);
  const instruction = variant==='twoTasks' ? text+' '+sibling : variant==='twoPaths' ? text+' media-output/run-other/generated.mp4' :
    ['pathWithoutId','originalPathOnly'].includes(variant) ? text.replace(target,'') : variant==='idWithoutPath' ? text.replace(source,'') : text;
  const world=createWorld({task:{sessionId:SESSION,taskId:sibling}}),host=createHost(hostModules,world,{text:instruction,workspace,userData:join(workspace,'host')});
  const rec=host.records.get(SID),calls=[];
  if(variant!=='missingJob')rec.ark['media-output/run-F0OVky/job.json']={localJobId:target,durableJobId:job,state:'GENERATING',providerOutcome:'UNKNOWN'};
  if(variant==='ambiguous')rec.ark['media-output/run-other/job.json']={localJobId:target,durableJobId:'different'};
  host.records.save(SID,rec);
  host.services.set('arkGenerationResume',{async captureDelivery(id){calls.push(id);return {async assertCurrent(){},
   record:{durableJobId:job,ownerKey:variant==='wrongOwner'?'another-owner':styleSha256(OWNER),jobDigest:receipt.job_digest,binding:{taskId:variant==='wrongTask'?sibling:target,sessionId:variant==='foreignSession'?'foreign':SESSION,workId,version:'V1'}},
   async assertFiles(list){if(variant==='changedSource')throw Object.assign(new Error('source drift'),{code:'DELIVERY_FILE_DRIFT'});assert.deepEqual(list,[{path:source,sha256:sha(readFileSync(generated)),kind:'video'}]);},
   receipt:{receiptSha256:sha(encoded),value:{...receipt,job_id:variant==='wrongReceipt'?sibling:target,video:{...receipt.video,path:variant==='wrongPath'?'media-output/run-other/generated.mp4':source}}}};}});
  const input=variant==='originalPathOnly'?generated:copy;world.postprocess.sourcePath=input;
  const result=await host.call('produce_video',{source:input,newVersion:true,covers:[],subtitleFile:srt});
  const pipelines=Object.values(rec.pipelines??{}),p=pipelines.find(p=>p.kind==='produce'),captured=p?.data?.settingsSnapshot&&rec.settingsSnapshots?.[p.id]?.task?.taskId;
  t.diagnostic(JSON.stringify({code:result.error?.code,stage:result.stage,detail:result.error?.message,field:result.error?.field,captured,source:p?.data?.generatedSourceBase,read:calls.length,render:world.calls.filter(x=>x.name==='video_settings_render').length}));
  if(['valid','idWithoutPath','originalPathOnly'].includes(variant)){
   assert.equal(result.error,undefined);assert.equal(world.calls.filter(x=>x.name==='video_settings_render').length,1);
   assert.equal(captured,target);assert.equal(p.data.generatedSourceBase.workId,workId);assert.deepEqual(calls,[job]);
  }else{
   assert.equal(result.error?.code,variant==='otherBytes'?'SOURCE_CHANGED':variant==='changedSource'?'DELIVERY_FILE_DRIFT':'GENERATION_DELIVERY_BINDING_INVALID');
   assert.equal(world.calls.filter(x=>x.name==='video_settings_render').length,0);
  }
  assert.equal(world.calls.filter(x=>['ark_generation_execute','platform_publish_confirm'].includes(x.name)).length,0);
 });
}
