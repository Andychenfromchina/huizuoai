import test from 'node:test';
import assert from 'node:assert/strict';
import {preparationInputV7} from '../../app/input/packages/dsh-ark-generation/lib/seedance-contract-v6.js';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const job={topic:'机器人巡检',prompt:{path:'prompt.txt',sha256:'a'.repeat(64)},output_dir:'out',presentation:{localCover:true}};
test('cover parameters become part of the frozen generation identity without changing legacy job identity',()=>{
 const legacy={topic:job.topic,prompt:job.prompt,locked_dialogue:null,output_dir:'out',presentation:job.presentation,references:[]};
 assert.deepEqual(preparationInputV7(job),legacy);
 const cover={title:'机器人巡检现场',subtitle:'逐段查看车间',frameSeconds:0};
 assert.deepEqual(preparationInputV7({...job,cover}),{...legacy,cover});
 for(const invalid of [null,{title:''},{frameSeconds:-1},{title:'x',arbitrary:true}])assert.throws(()=>preparationInputV7({...job,cover:invalid}));
});
test('the postprocess request uses frozen cover text and frame and never adds a placeholder',async()=>{
 const code=readFileSync(new URL('../../app/video-settings.mjs',import.meta.url),'utf8');
 const start=code.indexOf('    async prepareGenerationPostprocess('),end=code.indexOf('\n    async prepareGeneration(',start);
 const hash='a'.repeat(64),binding={workId:'work',version:'V1',taskId:'task',sessionId:'session',operationId:'op',reservationId:'reserve',jobPath:'job',jobSha256:hash};
 const authority={assertCurrent:async()=>{}},record={ownerKey:'owner',binding,jobDigest:'digest'};
 let frozen={...job,schema_version:'ark-human-video-job.v7',settings:{ratio:'9:16',generate_audio:false},cover:{title:'机器人巡检现场',subtitle:'逐段查看车间',frameSeconds:0}};
 const video={path:'final.mp4',sha256:hash};const delivery={...authority,assertFiles:async()=>{},record,receipt:{value:{video,qc:{duration_seconds:10}}}};
 const obj=vm.runInNewContext('({'+code.slice(start,end)+'})',{
  captureGenerationOwner:()=>({assertCurrent(){},accountOwner:{}}),ctx:{get:name=>name==='videoWorks'?{getBoundExecution:async()=>({authority,task:{taskId:'task',sessionId:'session'},reservation:{workId:'work',operationId:'op',reservationId:'reserve'}})}:{captureDelivery:async()=>delivery}},
  controller:new AbortController(),outputPolicy:{workspace:'/fixture'},digest:value=>value===frozen?'digest':'owner',
  fail:code=>{throw Object.assign(Error(code),{code})},readPreparationFile:()=>({sha256:hash,value:frozen,sourcePath:'/fixture/job'}),resolve:(a,b)=>a+'/'+b,
  resolvePresentation:v=>v,captureOwner:()=>({ownerEpoch:'epoch',assertCurrent(){}}),dirname:()=>'/fixture',
 });
 const get=()=>obj.prepareGenerationPostprocess('durable',{sessionId:'session',signal:new AbortController().signal});
 const result=await get();assert.equal(result.request.content.title,frozen.cover.title);assert.equal(result.request.content.subtitle,frozen.cover.subtitle);assert.equal(result.request.source.frameSeconds,0);
 frozen={...frozen,topic:'',cover:undefined};await assert.rejects(get(),e=>e.code==='COVER_TITLE_REQUIRED');
});
