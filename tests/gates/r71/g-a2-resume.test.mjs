// G-A2 / G-A2b (PRD R3, acceptance A2 and A2b; known blocker B20): 「继续」 returns to the original edit and resumes from
// the first step that is not proven done. The transcription and the confirmed selection plan are reused; only the
// missing step runs. A2b: the same after a pause of more than 10 minutes, which must not be refused by the idle window.
//
// Fixture: an edit with a selection (2 transcript pages, read in order) and a confirmed plan (the cuts). The render of
// the plan is refused before any media work (`execution.state:'NOT_STARTED'`, a transient cause: the step is proven
// not started), then the app quits. After the restart the person says 「继续」 (A2); or, without a restart, 11 minutes
// pass first, under index.mjs's real loop guard and a fake clock (A2b).
// Guard (R3): when the render was in flight at the quit (outcome UNKNOWN), 「继续」 reads the original and never renders
// again until that read settles it.
//
// Owner: chat C (the 「继续」 resolver, R3 step proofs, B20). The resume entry the model sends after 「继续」 is
// contract('resume.tool') / contract('resume.args') (PROVISIONAL: produce_video {}).
// RED on 801b1202: expected — no resolver takes a bare 「继续」 back to the original edit after a restart (see RESULTS).
// GREEN: the same pipeline completes; preparations 1, Engine renders 1; the model is not asked to resend the plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mod,createWorld,createHost} from './lib/env.mjs';
import {contract,resumeArgs} from './lib/contracts.mjs';

const TEXT='剪辑这个视频，保留开场问候，配字幕和封面，不发布';
const RESUME_TOOL=contract('resume.tool'),ORIGINAL={source:'/materials/a.mp4',selectionGoal:'保留开场问候'};
// Counts what reached the Engine: preparations and renders with a plan. The next plan render can be held (it never
// returns: the app quits mid-call) or refused before media work (NOT_STARTED, transient).
function instrument(host,counts,mode={}){
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    const r=input.arguments?.request;
    if(input.name==='video_settings_render'&&r?.selectionGoal&&!r.selectionPlan)counts.prepared++;
    if(input.name==='video_settings_render'&&r?.selectionPlan){
      if(mode.hold){mode.hold=false;return new Promise(()=>{});}
      if(mode.refuse){mode.refuse=false;counts.refused++;
        const value={ok:false,action:'render',error:{code:'RENDER_QUEUE_BUSY',message:'本地渲染队列忙，未开始制作。',stage:'render',operationId:r.operationId,retryable:true,execution:{state:'NOT_STARTED'}}};
        return {content:[{type:'text',text:JSON.stringify(value)}],value};}
      const out=await execute(input);if(!out.isError){counts.rendered++;counts.plans.push(structuredClone(r.selectionPlan));}return out;
    }
    return execute(input);
  };
}
async function selectAndPlan(host){
  let r=await host.call('produce_video',structuredClone(ORIGINAL));
  for(let i=0;i<5&&r?.action==='selectionPrepared'&&r.selection.nextOffset!=null;i++)
    r=await host.call('produce_video',{selectionPage:{operationId:r.selection.operationId,offset:r.selection.nextOffset}});
  assert.equal(r?.action,'selectionPrepared',JSON.stringify(r));
  const s=r.selection;
  return {s,plan:{selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场问候'}}};
}
// The task record, wherever the Host that owns it keeps it (index.mjs names the file by its own session handle).
const recordOf=host=>{const dir=join(host.userData,'agent-host','task-records'),files=readdirSync(dir).filter(f=>f.endsWith('.json'));
  assert.equal(files.length,1,'one session record');return JSON.parse(readFileSync(join(dir,files[0]),'utf8'));};
const produces=host=>Object.values(recordOf(host).pipelines).filter(p=>p.kind==='produce');
async function resume(host){
  host.human('继续');
  let r=await host.call(RESUME_TOOL,resumeArgs(ORIGINAL));
  // The resolver may first report where the task resumes (C §1.3); the model then repeats the call, at most twice.
  for(let i=0;i<2&&!r?.error&&r?.status!=='DONE'&&r?.action!=='selectionPrepared';i++)r=await host.call(RESUME_TOOL,resumeArgs(ORIGINAL));
  return r;
}
const fresh=()=>({prepared:0,rendered:0,refused:0,plans:[]});

test('G-A2 after a restart, 「继续」 finishes the original edit from the first unproven step, reusing the transcription and plan',async t=>{
  const userData=mkdtempSync(join(tmpdir(),'r71-g-a2-')),world=createWorld({pages:2}),counts=fresh(),mode={};
  t.after(()=>rmSync(userData,{recursive:true,force:true}));
  const before=createHost(mod,world,{text:TEXT,userData});instrument(before,counts,mode);
  const {plan}=await selectAndPlan(before);
  mode.refuse=true;const refused=await before.call('produce_video',plan);
  assert.equal(counts.refused,1,'fixture: the render was refused before media work: '+JSON.stringify(refused));
  const original=produces(before);assert.equal(original.length,1);
  // Restart: a new Host process over the same user data; the Engine's durable state (world) is unchanged.
  const after=createHost(mod,world,{text:TEXT,userData});instrument(after,counts);
  const r=await resume(after),json=JSON.stringify(r);
  assert.notEqual(r?.action,'selectionPrepared','A2: the model is not asked to read the transcript or send the plan again: '+json);
  assert.ok(!r?.error,'A2: 「继续」 completes the original edit: '+json);
  const now=produces(after);
  assert.equal(now.length,1,'A2: the original task, not a new one');assert.equal(now[0].id,original[0].id);
  assert.equal(now[0].status,'DONE','A2: the original task is finished: '+json);
  assert.equal(counts.prepared,1,'A2: the transcription is reused (prepared once)');
  assert.equal(counts.rendered,1,'A2: only the missing render ran');
  assert.deepEqual(counts.plans[0].ranges,plan.selectionPlan.ranges,'A2: the confirmed plan is reused');
});

test('G-A2 guard (R3): a render that was in flight at the quit is read, never rendered again on 「继续」',async t=>{
  const userData=mkdtempSync(join(tmpdir(),'r71-g-a2-')),world=createWorld({pages:2}),counts=fresh(),mode={};
  t.after(()=>rmSync(userData,{recursive:true,force:true}));
  const before=createHost(mod,world,{text:TEXT,userData});instrument(before,counts,mode);
  const {plan}=await selectAndPlan(before);
  mode.hold=true;void before.call('produce_video',plan);await new Promise(r=>setTimeout(r,50)); // the app quits mid-render
  const after=createHost(mod,world,{text:TEXT,userData});instrument(after,counts);
  const r=await resume(after),json=JSON.stringify(r);
  assert.equal(counts.rendered,0,'R3: an outside step with an unknown outcome is not redone: '+json);
  assert.notEqual(r?.action,'selectionPrepared','the plan is not asked for again: '+json);
  assert.equal(produces(after).length,1,'the original task, not a new one');
  assert.doesNotMatch(json,/PIPELINE_SOURCE_MISMATCH/,'「继续」 reaches the original task: '+json);
});

test('G-A2b a 「继续」 after more than 10 minutes is not refused by the idle window and resumes the same way',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const world=createWorld({pages:2}),counts=fresh(),mode={},host=createHost(mod,world,{text:TEXT});
  t.after(()=>rmSync(host.userData,{recursive:true,force:true}));
  // The real loop guard (index.mjs), wrapped around every tool call as the harness does.
  mod.index.apply(host.ctx,{userData:host.userData,workspace:'/ws',writeFile:async()=>{},readFile:()=>'{}',telemetry:{enabled:false}});
  const pre=world.handlers['tools/pre-execute'].at(-1),work=world.handlers['tools/execute'].at(-1),post=world.handlers['tools/post-execute'].at(-1);
  instrument(host,counts,mode);
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    const admission=await pre(input,async()=>({kind:'allow'}));
    if(admission.kind!=='allow')return {isError:true,content:[{type:'text',text:'Error: '+(admission.info?.code??'REFUSED')}],error:{info:{code:admission.info?.code??'REFUSED'}},admission};
    return work(input,async()=>{const result=await execute(input);await post(input,result,async()=>({kind:'accept'}));return result;});
  };
  const {plan}=await selectAndPlan(host);
  mode.refuse=true;await host.call('produce_video',plan);assert.equal(counts.refused,1,'fixture: the render was refused before media work');
  t.mock.timers.tick(11*60_000); // the member comes back after 11 minutes
  const r=await resume(host),json=JSON.stringify(r);
  assert.notEqual(r?.error?.code,'TASK_NO_PROGRESS','A2b: the idle window does not refuse the member\'s 「继续」: '+json);
  assert.ok(!r?.error&&!r?.admission,'A2b: 「继续」 completes the original edit: '+json);
  assert.equal(produces(host).length,1);assert.equal(produces(host)[0].status,'DONE','A2b: finished: '+json);
  assert.equal(counts.prepared,1,'A2b: the transcription is reused');assert.equal(counts.rendered,1,'A2b: one successful render');
});
