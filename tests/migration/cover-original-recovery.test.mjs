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
  recoverPreMedia:async()=>null,PLAN_INPUT_CODES:new Set(),ctx:{tools:{}},sameIdentity:isDeepStrictEqual,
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
 return {p,calls,op,run:read=>run({},sid,{pipelines:{[p.id]:p}},p,'epoch',undefined,read)};
}
test('settled cover failure reports its own diagnostic without another render or repair',async()=>{
 const f=fixture(),task=f.p.data.task;
 const operation={task,operationId:f.op,workId:'work',version:3,reservationId:'reserved',kind:'repair',status:'FAILED',failureCode:'COVER_TEXT_QUALITY_FAILED'};
 const query=op=>f.run({ok:true,value:{operation:op}});
 assert.equal((await query(operation)).code,'COVER_TEXT_QUALITY_FAILED');
 assert.equal((await query({...operation,failureCode:undefined})).code,'EXECUTION_FAILED');
 assert.equal((await query({...operation,operationId:'another-operation'})).code,'ORIGINAL_RENDER_BINDING_INVALID');
 assert.deepEqual(f.calls,[]);
});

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


test('read-only render index keeps original task, reservation, status and permissions without a transcript',async()=>{
 const src=await readFile(new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url),'utf8');
 const shape=src.slice(src.indexOf('function shape('),src.indexOf('\nfunction json('));
 const preparation=src.slice(src.indexOf('  async function preparationRead('),src.indexOf('  /** Internal preparation records'));
 const body=src.slice(src.indexOf('  function originalRenderVersion('),src.indexOf('  async function reserveExecution('));
 const task={taskId:'task',sessionId:'session'},caller={sessionId:'session'},query={task,operationId:'original'};
 const version={version:3,operationId:'original',kind:'repair',status:'FAILED',reservationId:'reserved'};
 const work={workId:'work',task,versions:[version]},db={works:{work},operations:{[fullDigest('original')]:{workId:'work',version:3}}};
 const fail=code=>{throw Object.assign(Error(code),{code})};
 let owner=true,grant=true,cwd='same-workspace';
 const liveSession=()=>({cwd});
 const check=()=>{if(!owner)fail('MEMBER_CHANGED')};
 const auth={ownerKey:'owner',bindings:{session:liveSession},session:()=>{check();return liveSession();},
  check,store:{readAuthority:async()=>structuredClone(db)}};
 const codeDeclaration=src.slice(src.indexOf('const code ='),src.indexOf('\n',src.indexOf('const code =')));
 const read=vm.runInNewContext(codeDeclaration+shape+preparation+body+';readRenderOperation',{
  object:value=>value!==null&&typeof value==='object'&&!Array.isArray(value),text:value=>typeof value==='string'&&value.length>0,digest:fullDigest,
  sameTask:isDeepStrictEqual,capture:()=>auth,fail,executionWorkspace:()=>'same-workspace',authorize:()=>{if(!grant)fail('WORK_NOT_GRANTED')}
 });
 const before=JSON.stringify(db);
 const result=await read(query,caller);
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{task,operationId:'original',workId:'work',version:3,reservationId:'reserved',kind:'repair',status:'FAILED'});
 version.diagnostics=[{kind:'failed',code:'COVER_TEXT_QUALITY_FAILED'},{kind:'diagnostic',code:'POSTPROCESS_FAILED'}];
 assert.equal((await read(query,caller)).failureCode,'COVER_TEXT_QUALITY_FAILED');
 version.status='PROCESSING';assert.equal((await read(query,caller)).failureCode,undefined);
 version.status='FAILED';delete version.diagnostics;
 assert.equal(await read({...query,operationId:'absent'},caller),null);
 await assert.rejects(read(query,{sessionId:'other'}),{code:'WORK_NOT_GRANTED'});
 await assert.rejects(read({...query,task:{...task,taskId:'other'}},caller),{code:'OPERATION_CONFLICT'});
 grant=false;await assert.rejects(read(query,caller),{code:'WORK_NOT_GRANTED'});grant=true;
 cwd='other-workspace';await assert.rejects(read(query,caller),{code:'WORKSPACE_CHANGED'});cwd='same-workspace';
 owner=false;await assert.rejects(read(query,caller),{code:'MEMBER_CHANGED'});
 assert.equal(JSON.stringify(db),before);
});
