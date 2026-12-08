import test from 'node:test';
import assert from 'node:assert/strict';
import { originalVideoReference } from '../lib/original-video-reference.mjs';
const now=Date.UTC(2026,10,30), taskId='original-task', sha256='a'.repeat(64);
const ref={sourceId:'confirmed-upload',kind:'video',path:'/selected/copy.mp4',sha256};
const record={taskId,phase:'DELIVERED',binding:{workId:'original-work',version:'V1'},delivery:{artifactSha256:sha256},accountKey:'account',durableJobId:'durable'};
const result={id:taskId,status:'succeeded',created_at:now/1000-500,content:{video_url:'https://media.example/output?X-Tos-Date=20261130T000000Z&X-Tos-Expires=3600'}};
const receipt={value:{video:{sha256},qc:{duration_seconds:4.96}}};
function run({rows=[record],response=result,source=ref,onGet=()=>{}}={}){
  return originalVideoReference(source,rows,'account',async()=>({receipt,assertCurrent:async()=>{}}),async()=>{onGet();return response;},()=>now);
}
test('confirmed copy resolves to the authenticated original video and measured duration',async()=>{
 const actual=await run({source:{...ref,durationSeconds:999,url:'https://untrusted.example'}});
 assert.equal(actual.durationSeconds,4.96);assert.equal(actual.url,result.content.video_url);
 assert.equal(actual.sourceId,ref.sourceId);assert.equal(actual.path,undefined);
 assert.equal(actual.originalDelivery.expiresAt,now+3600000);
});
test('ordinary files and foreign or unfinished records remain local',async()=>{
 for(const patch of [{accountKey:'other'},{phase:'DELIVERY_PENDING'},{delivery:{artifactSha256:'b'.repeat(64)}}])
  assert.equal(await run({rows:[{...record,...patch}]}),ref);
});
test('different tasks, old outputs and expired or undated addresses cannot become references',async()=>{
 for(const patch of [{id:'foreign'},{created_at:now/1000-31*86400},{content:{video_url:'https://media.example/a'}},{content:{video_url:'https://media.example/a?Expires=1'}}])
  await assert.rejects(run({response:{...result,...patch}}));
});

import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname} from 'node:path';
import {prepareBoundGeneration} from '../lib/index.js';
import {createGenerationPreparer} from '../lib/prepare.js';
import {canonicalDigest} from '../lib/executor.js';
import {buildArkPayloadV6} from '../lib/seedance-contract-v6.js';
test('ordinary settings prepare freezes the selected original and builds its video_url payload',async t=>{
 const workspace=mkdtempSync(resolve(tmpdir(),'ark-reference-'));
 t.after(()=>rmSync(workspace,{recursive:true,force:true}));
 const catalog=JSON.parse(readFileSync(new URL('../data/seedance-catalog.v1.json',import.meta.url)));
 const snapshot={catalog,sha256:canonicalDigest(catalog)};
 const provider={schemaVersion:1,configId:'legacy-ark',revision:'legacy',kind:'volcengine-ark',model:'doubao-seedance-2-5-flash-261115',
   baseUrl:'https://ark.cn-beijing.volces.com/api/v3',endpointId:null,credentialRef:'ARK_API_KEY'};
 const service=createGenerationPreparer({workspaceRoot:workspace,selectProvider:()=>provider,readContracts:()=>({catalog:snapshot}),now:()=>now,
   runs:{allocate:()=>mkdtempSync(resolve(workspace,'run-')),finish(){}},readOwner:()=>({ownerId:sha256}),
   readCharacterDirectory:()=>({config:{characters:[]}}),savePreparation:()=>({durableJobId:'next-job',revision:1}),loadPreparation:()=>null});
 const rawText='参考这段原片拍摄山川';
 const control={readHuman:()=>({rawText,sessionId:'session',humanMessageId:'message',contentSha256:sha256})};
 const input={providerBinding:provider,taskId:'next-job',version:'V1',referenceBindings:[ref],
   generation:{references:[{sourceId:ref.sourceId,kind:'video'}],generateAudio:false}};
 let resolutions=0;
 const saved=await prepareBoundGeneration(service,{async resolveOriginalVideo(selected,binding,control,onGet){
   resolutions++;assert.equal(binding,provider);return run({source:selected,onGet});
 }},input,control);
 assert.equal(resolutions,1);
 assert.deepEqual([saved.provider_calls,saved.provider_read_calls,saved.provider_create_calls],[1,1,0]);
 const path=resolve(workspace,saved.job_path),job=JSON.parse(readFileSync(path));
 const read=field=>readFileSync(resolve(dirname(path),job[field].path));
 const body=buildArkPayloadV6({job,providerBinding:provider,catalog:snapshot,prompt:read('prompt').toString(),lockedDialogueBytes:read('locked_dialogue'),bindings:[]});
 assert.equal(job.references[0].originalDelivery.workId,'original-work');
 assert.equal(job.references[0].originalDelivery.version,'V1');
 assert.equal(job.settings.input_video_ms,4960);
 assert.deepEqual(body.content.find(x=>x.type==='video_url'),{type:'video_url',role:'reference_video',video_url:{url:result.content.video_url}});
 assert.equal(JSON.stringify(body).includes(ref.path),false);
 assert.equal(JSON.stringify(body).includes('original-work'),false);
 await service.close();
});

test('ordinary prepare counts only completed original queries in this call',async()=>{
 const service={prepareSettings:(_input,control)=>control.originalVideoReads};
 const providerBinding={model:'doubao-seedance-2-5-flash-261115'};
 const miss={...ref,sha256:'b'.repeat(64)};
 const durable={resolveOriginalVideo:(source,_provider,_control,onGet)=>run({source,onGet})};
 for(const [referenceBindings,count] of [[[ref,miss,ref],2],[[miss],0],[[],0]]){
   assert.equal(await prepareBoundGeneration(service,durable,{providerBinding,referenceBindings},{originalVideoReads:99}),count);
 }
});
