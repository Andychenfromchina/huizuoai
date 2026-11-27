// R71 gates (chat B): the shared offline environment. Normal repository modules only (the fake Host of
// tests/migration/helpers, the real agent-host plugin, the real readiness service); no model, provider, network,
// App, profile or member data. Every gate file imports this first.
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
export const {mod,createWorld,createHost,SESSION,SID,OWNER,root}=await import('../../../migration/one-sentence-prd-t6-r1-modules.mjs');
export const {mountReadiness}=await import('../../../../app/readiness.mjs');
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
export const pipelineOf=(rec,kind)=>Object.values(rec.pipelines??{}).find(p=>p.kind===kind);
export const hostCalls=(world,name)=>world.calls.filter(c=>c.host&&c.name===name);
// A person's new message, stamped now (the fake Host stamps events with small fixed times; a real message is later than
// every record it follows), as build90-handoff-r7-gaps-fixture.mjs does.
export const humanNow=(host,text)=>{host.human(text);host.ctx.sessions.get(SESSION).snapshotEvents().at(-1).time=Date.now()+1;};

// The fake Host with the REAL readiness service mounted on it (requirementsVersion 1), as the installed app has it.
// readiness.mode: 'ok' | 'hang' (the media stage never answers: the service's own 10 s bound ends it) |
// 'throw' (the service throws `code` at once, as HF2 reproduced). `failOn` lists which check calls (1-based) misbehave;
// the others answer normally, so "the same request runs once readiness can finish" is testable.
export function readinessHost(t,{text,mode='throw',code='READINESS_TIMEOUT',failOn=[1],workspace,userData,provider={state:'ready'}}={}){
  const cwd=workspace??realpathSync(mkdtempSync(join(tmpdir(),'r71-gate-'))),world=createWorld();
  world.styles.generation.presentation={localSubtitles:false,localCover:false};world.postprocess.presentation={localSubtitles:false,localCover:false};
  const host=createHost(mod,world,{text,workspace:cwd,...(userData?{userData}:{})}),dispose=[];
  host.ctx.effect=fn=>{const d=fn();if(typeof d==='function')dispose.push(d);};host.ctx.inject=()=>()=>{};
  const captured=()=>({accountOwner:{...OWNER},assertCurrent(){if(world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}});
  host.services.set('membershipSession',{captureBusinessSession:captured});
  host.services.set('sessions',host.ctx.sessions);
  host.services.set('videoSettings',{call:async()=>({ok:true,styles:structuredClone(world.styles),fonts:structuredClone(world.fonts)})});
  const gate={calls:0,misbehaved:0,durations:[]};let current=0;
  const ready={state:'READY',code:'DEPENDENCY_READY'};
  const bindings={...host.services.get('videoSettingsBindings'),captureGenerationOwner:captured,
    async mediaReadiness(_c,options){
      if(mode==='hang'&&failOn.includes(current)){gate.misbehaved++;return new Promise(()=>{});}
      await options.assertCurrent();
      return {dependencies:ready,autoEditor:ready,directories:['materials','output','storage'].map(role=>({role,state:'READY',code:'DIRECTORY_READY'}))};
    },
    async generationReadiness(_c,{roles}){return {ffmpeg:{state:'ready'},provider:structuredClone(provider),credential:{state:'ready'},policy:{state:'ready'},catalog:{state:'ready'},
      roles:{selected:roles.map(subject=>({subject,state:'ready'}))}};}};
  host.services.set('videoSettingsBindings',bindings);mountReadiness(host.ctx,bindings,{root:join(cwd,'readiness')});
  const real=host.ctx.get('baishangReadiness');
  host.services.set('baishangReadiness',Object.freeze({requirementsVersion:real.requirementsVersion,last:real.last,async check(request,options){
    current=++gate.calls;const start=performance.now();
    try{
      if(mode==='throw'&&failOn.includes(current)){gate.misbehaved++;throw Object.assign(new Error('timeout'),{code});}
      return await real.check(request,options);
    }finally{gate.durations.push(Math.round(performance.now()-start));}
  }}));
  // Offline preparation boundary of a generation, as the HF2 reference test pins it: keep the Host's own dialogue file
  // and pin a physical job so the Host's real final pre-dispatch check reads it. Nothing is dispatched to a provider.
  const pin=(name,bytes)=>{const path=join(cwd,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);return {path,sha256:sha(bytes)};};
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    const result=await execute(input);
    if(input.name==='ark_generation_prepare'&&result.value?.job_path){
      const draft=world.written?.find(x=>x.path.endsWith('/dialogue-draft.json')),frozen=world.prepareBound;
      if(draft&&frozen){
        const dialogue=pin('ark/dialogue.json',draft.text);
        const job={presentation:structuredClone(frozen.generationPlan.presentation),settings:{ratio:'9:16',duration_seconds:5,generate_audio:true},locked_dialogue:{path:'dialogue.json',sha256:dialogue.sha256}};
        const pinned=pin(result.value.job_path,JSON.stringify(job));
        result.value.job_sha256=pinned.sha256;result.value.job_digest=mod.settings.sha256(job);
        result.content=[{type:'text',text:JSON.stringify(result.value)}];
      }
    }
    // The durable generation receipt the Host reads back (complete / status), as the real durable store answers it
    // (the shape of host-pipelines.test.mjs's queuedGenerationHost): delivered, with the job's own identity.
    if(['ark_generation_complete','ark_generation_status'].includes(input.name)&&!result.isError&&world.receiptPhase!=='RAW'){
      const n=world.prepares??1,value={schema_version:'ark-durable-generation-receipt.v1',workId:'work-gen',version:'V'+n,task_id:'generation-1',
        job_path:n===1?'ark/job.json':`ark/job-${n}.json`,schemaVersion:1,durableJobId:world.lastJobId??'job-1',revision:3,phase:'DELIVERED',code:null,
        updatedAt:new Date().toISOString(),elapsedMs:0,queuePosition:null,taskIdKnown:true,canCancel:false,providerOutcome:'SUCCEEDED',
        providerBill:'UNKNOWN',memberCharge:'UNKNOWN',video:{path:'/ws/ark/out/source.mp4'},qc:{duration_seconds:5}};
      return {value,content:[{type:'text',text:JSON.stringify(value)}]};
    }
    return result;
  };
  // A hung check is ended by unref'd timers; keep the test's event loop alive meanwhile.
  const keeper=setInterval(()=>{},1000);
  t.after(()=>{clearInterval(keeper);for(const fn of dispose)fn();rmSync(host.userData,{recursive:true,force:true});if(!workspace)rmSync(cwd,{recursive:true,force:true});});
  return {host,world,gate,cwd,
    generation:()=>host.call('seedance_generate',{characters:['大陈'],prompt:'大陈介绍新品',dialogue:[{speaker:'大陈',text:'欢迎了解新品。'}],duration_seconds:5}),
    edit:()=>host.produce({source:'/materials/a.mp4',trim:{start_ms:0,duration_ms:1000},covers:[]})};
}
