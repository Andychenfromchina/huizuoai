import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import vm from 'node:vm';

const source=await readFile(process.env.COVER_RECOVERY_PIPELINES??new URL('../../app/agent-host/lib/pipelines.mjs',import.meta.url),'utf8');
const begin=source.indexOf('  async function recoverOriginalProduce('),end=source.indexOf('\n  }\n',begin)+4;
const adoptBegin=source.indexOf('  function adoptCoverVideo('),adoptEnd=source.indexOf('\n  }\n',adoptBegin)+4;
const fullDigest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),digest=v=>fullDigest(v).slice(0,12);
function fixture(change){
 const sid='session',accountOwner={id:'owner'},calls=[],task={sessionId:sid,taskId:'generation-original'};
 const p={kind:'produce',id:'produce:original-cover',status:'NEEDS_ATTENTION',steps:[],data:{args:{coverOnly:true,title:'天亮之前',
  coverSubtitle:'两个人的清晨从两杯咖啡开始',coverFrameSeconds:8,covers:[{platform:'douyin',orientation:'vertical'}],coverDraftRefs:[{draftId:'original-draft',version:1}]},
  coverBase:{workId:'work',version:2},task,humanSource:'frozen-human',settingsSnapshot:{sha256:'frozen-settings'},lastError:{code:'RENDER_COMMIT_UNKNOWN'}}};
 const op='cover-'+digest([sid,p.id,p.data.coverBase]);p.steps.push({stage:'render',name:'video_cards',operationId:op,code:'RENDER_COMMIT_UNKNOWN',state:'STARTED'});
 const receipt={schema_version:'baishang-video-settings-render.v1',operation_id:op,work_id:'work',version:3,task_id:task.taskId,session_id:sid};
 const owner={accountOwner,assertCurrent(){if(change==='owner')throw Error('MEMBER_CHANGED');}};
 const original={check(){if(change==='stop')throw Error('TASK_STOPPED');},adoptOutput(_r,p,r){p.data.version=r.version;p.data.workId=r.work_id;}};
 const ctx={structuredClone,isDeepStrictEqual,fullDigest,digest,originalCalls:new Map([[sid,original]]),currentOwner:()=>owner,
  recoverPreMedia:async()=>null,PLAN_INPUT_CODES:new Set(),
  attention:(_s,_r,_p,e)=>({status:'NEEDS_ATTENTION',code:e.code}),finish:(_s,_r,p,status)=>p.status=status,
  reply:(p,message,value)=>({status:p.status,message,value}),producedOf:p=>({version:p.data.version,video:p.data.video}),
  step:async(_exec,_sid,_rec,_p,stage,name,args)=>{calls.push({stage,name,args:JSON.parse(JSON.stringify(args))});
   if(name==='video_cards'&&args.request.action==='files')return {ok:true,value:{files:[{kind:'video',downloadUrl:'original-video.mp4'}]}};
   assert.equal(name,'video_cards');assert.equal(args.request.action,'repair');assert.equal(args.request.recoveryOnly,true);
   if(change==='missing-reservation')return {ok:false,code:'EXECUTION_BINDING_UNAVAILABLE'};
   return {ok:true,value:{result:{...receipt,...change==='wrong-receipt'?{operation_id:'other'}:{},
    ...change==='foreign-work'?{work_id:'different-work'}:{},...change==='same-version'?{version:2}:{}}}};
  }};
 if(change==='operation')p.steps[0].operationId='unrelated';
 if(change==='saved-mismatch')p.steps[0].renderInput={request:{action:'repair'},requestSha256:'wrong'};
 if(adoptBegin>=0)ctx.adoptCoverVideo=vm.runInNewContext('('+source.slice(adoptBegin,adoptEnd).trim()+')',ctx);
 const run=vm.runInNewContext('('+source.slice(begin,end).trim()+')',ctx);
 return {p,calls,op,run:()=>run({},sid,{pipelines:{[p.id]:p}},p,'epoch')};
}
test('legacy cover commit recovery queries the exact original repair and links the unchanged video',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,'DONE');assert.equal(r.value.version,3);assert.equal(r.value.video,'original-video.mp4');
 assert.equal(f.calls.length,2);const q=f.calls[0].args.request;assert.equal(q.operationId,f.op);assert.equal(q.workId,'work');assert.equal(q.version,2);
 assert.equal(q.coverRevision.title,'天亮之前');assert.equal(q.coverRevision.frameSeconds,8);assert.deepEqual(q.draftRefs,[{draftId:'original-draft',version:1}]);
});
test('cover original recovery keeps missing, changed, stopped and foreign outcomes closed',async t=>{
 for(const change of ['missing-reservation','operation','saved-mismatch','wrong-receipt','foreign-work','same-version','owner','stop'])await t.test(change,async()=>{
  const f=fixture(change);if(['owner','stop'].includes(change))await assert.rejects(f.run());else assert.equal((await f.run()).status,'NEEDS_ATTENTION');
  assert.notEqual(f.p.status,'DONE');assert.ok(f.calls.every(c=>c.args.request.action==='repair'&&c.args.request.recoveryOnly===true));
 });
});
