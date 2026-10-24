import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import vm from 'node:vm';
registerHooks({resolve(specifier,context,next){
  if(specifier==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const base=new URL('../../app/input/packages/dsh-delivery-results/lib/',import.meta.url);
const read=name=>readFileSync(new URL(name,base),'utf8');

test('registered HTTP playback reaches the identity-bound work resolver',async()=>{
  const source=read('index.js').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
  let options,worksOptions;const calls=[];
  const works={playbackFile:async(...args)=>{calls.push(args);return {bound:true};},captureReadAuthority:()=>({})};
  const apply=vm.runInNewContext(source+'\napply;',{
    createDeliveryPathPolicy:()=>({}),createDeliveryRegistry:()=>({}),createVideoWorks:o=>{worksOptions=o;return works;},
    createAutomaticDelivery:()=>({observe(){}}),createValidatorRunner:()=>()=>{},createDeliveryPreparationRunner:()=>()=>{},
    createDeliveryResultTool:()=>({}),createDeliveryResultRefresher:()=>()=>{},createActionHandler:(_r,o)=>{options=o;return ()=>{};},
    createDownloadHandler:()=>()=>{},ACTION_ROUTE:'/action',DOWNLOAD_ROUTE:'/download',
  });
  apply({provide(){},on(){},tools:{register(){}},effect:fn=>fn(),webServer:{register:()=>()=>{}},inject(){}});
  assert.equal(typeof options.resolvePlayback,'function');
  const request={ownerEpoch:'epoch',workId:'work',version:2},signal=new AbortController().signal;
  assert.deepEqual(await options.resolvePlayback(request,signal),{bound:true});assert.deepEqual(calls,[[request,signal]]);
  assert.equal(typeof worksOptions.getPostprocessService,'function');
});

test('Host production validation accepts the exact clean-frame graph and rejects a forged parent',async()=>{
  const source=read('production-record.js').replace(/^export /gm,'');
  const valid=vm.runInNewContext(source+'\nvalidRenderBinding;');
  const hash=n=>String(n).repeat(64),sourceSha=hash(1);
  const artifacts=[{kind:'video',role:'final-video',renderGraphVersion:1,path:'final.mp4',sha256:hash(2),parentSha256:sourceSha,width:1080,height:1920},
    {kind:'receipt',role:'editing',path:'receipt.json',sha256:hash(3),bytes:100},
    {kind:'cover',path:'cover.png',sha256:hash(4),platform:'douyin',orientation:'vertical',width:1080,height:1920},
    {kind:'preview',role:'clean-cover-frame',path:'frame.png',sha256:hash(5),parentSha256:sourceSha,width:1080,height:1920}];
  const render={session_id:'session',request_sha256:hash(6),source_sha256:sourceSha,version:1,redo_of_version:null,
    snapshot:{id:'snapshot',path:'snapshot.json',sha256:hash(7),file_sha256:hash(8)},manifest:{path:'manifest.json',sha256:hash(9)},artifacts};
  const record={files:artifacts.map(a=>({...a,kind:a.kind==='cover'?'image':a.kind}))};
  assert.equal(valid(render,record),true);
  for(const change of [r=>r.artifacts[3].parentSha256=hash(9),r=>r.artifacts[3].path='frame.mp4',r=>r.artifacts[0].renderGraphVersion=2]){
    const changed=structuredClone(render);change(changed);assert.equal(valid(changed,record),false);
  }
});

test('registry keeps per-chunk revocation and full boundary checks while bounding repeated authorization',async t=>{
  const {createDeliveryRegistry}=await import(new URL('registry.js',base));
  const {resolveDeliveryFile}=await import(new URL('files.js',base));
  const root=await realpath(await mkdtemp(join(tmpdir(),'r67-delivery-proof-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const bytes=Buffer.alloc(2*1024*1024+1,19),path=join(root,'fixture.mp4');await writeFile(path,bytes);
  const file=await resolveDeliveryFile(root,'fixture.mp4','video','fixture');file.sha256=createHash('sha256').update(bytes).digest('hex');
  let full=0,ticks=0,revoked=false,clock=0;
  const check=()=>{if(revoked)throw Error('REVOKED');};const access={check,async assertCurrent(){check();full++;}};
  const registry=createDeliveryRegistry(),entry=registry.registerMany([file],access)[0];
  const opened=await registry.openFile(entry,access.assertCurrent,{accessIntervalMs:1000,now:()=>clock,quickCheck(){ticks++;check();}});
  t.after(()=>opened.close());assert.equal(typeof opened.assertCurrentNow,'function');assert.ok(ticks>=3);assert.ok(full<ticks);
  const before=full;clock=1001;await opened.assertCurrent();assert.ok(full>before);
  revoked=true;await assert.rejects(opened.assertCurrent(),/REVOKED/);
});

test('work plan save uses revision CAS and leaves all original versions untouched',async()=>{
  const {initialWorkPlan,readWorkPlan,saveWorkPlan,preparationPlanCurrent}=await import(new URL('work-plan.js',base));
  const work={workId:'work',versions:[{kind:'generate',version:1,status:'RESERVED',startedAt:'2026-10-22T00:00:00Z'}]};
  const original=structuredClone(work.versions),plan=initialWorkPlan();
  assert.equal(readWorkPlan(work).revision,0);
  const saved=saveWorkPlan(work,{expectedRevision:0,plan},'2026-10-22T00:01:00Z');assert.equal(saved.revision,1);
  assert.equal(preparationPlanCurrent(work,work.versions[0]),false);
  assert.throws(()=>saveWorkPlan(work,{expectedRevision:0,plan},'2026-10-22T00:02:00Z'),/PLAN_CONFLICT/);
  assert.equal(saveWorkPlan(work,{expectedRevision:1,plan},'2026-10-22T00:02:00Z').changed,false);
  assert.deepEqual(work.versions,original);
});
