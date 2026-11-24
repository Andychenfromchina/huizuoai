// G-A5 (PRD acceptance A5): the guards on resuming. An account switch never resumes or reveals another account's task;
// a task the member stopped is never woken; with two resumable tasks, 「继续」 asks once (source name, start time,
// progress) and continues only the chosen one; a corrupted output is never reported complete.
//
// Owners: chat C (account, stop, ambiguity: the resolver), chat D (corruption: the delivery check's evidence rule).
// RED on 801b1202: expected — no resolver, so no choice question; see RESULTS for the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mod,createWorld,createHost,SESSION,root} from './lib/env.mjs';
import {contract,resumeArgs} from './lib/contracts.mjs';

const TEXT='剪辑这个视频，保留开场问候，配字幕和封面，不发布';
const RESUME_TOOL=contract('resume.tool');
function counting(host,counts){
  const execute=host.ctx.tools.execute;
  host.ctx.tools.execute=async input=>{
    const r=input.arguments?.request;
    if(input.name==='video_settings_render'&&r?.selectionGoal&&!r.selectionPlan)counts.prepared++;
    if(input.name==='video_settings_render'&&r?.selectionPlan){if(counts.hold){counts.hold=false;return new Promise(()=>{});}counts.rendered++;}
    if(['ark_generation_execute','platform_publish_direct'].includes(input.name))counts.paidOrPosted++;
    return execute(input);
  };
}
// An edit left mid-render (the app quit), as in G-A2; returns the user data to restart over.
async function interrupted(t,world,userData,{source='/materials/a.mp4',counts}){
  const h=createHost(mod,world,{text:TEXT,userData});counting(h,counts);
  let r=await h.call('produce_video',{source,selectionGoal:'保留开场问候'});
  for(let i=0;i<5&&r?.action==='selectionPrepared'&&r.selection.nextOffset!=null;i++)
    r=await h.call('produce_video',{selectionPage:{operationId:r.selection.operationId,offset:r.selection.nextOffset}});
  const s=r.selection;counts.hold=true;
  void h.call('produce_video',{selectionPlan:{operationId:s.operationId,attemptId:s.attemptId,transcriptSha256:s.transcriptSha256,ranges:[{startSeconds:0,endSeconds:1}],reason:'保留开场问候'}});
  await new Promise(r=>setTimeout(r,50));
  return h;
}
const tmp=t=>{const d=mkdtempSync(join(tmpdir(),'r71-g-a5-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;};

test('G-A5 after an account switch, 「继续」 neither resumes nor reveals the other account\'s task',async t=>{
  const userData=tmp(t),world=createWorld({pages:2}),counts={prepared:0,rendered:0,paidOrPosted:0};
  await interrupted(t,world,userData,{counts});
  const after=createHost(mod,world,{text:TEXT,userData});counting(after,counts);
  const other={memberId:'member-2',platformOrigin:'https://member.invalid'};
  after.ctx.sessions.get(SESSION).header.accountOwner=other;world.memberChanged=true;
  after.human('继续');const r=await after.call(RESUME_TOOL,resumeArgs({source:'/materials/a.mp4',selectionGoal:'保留开场问候'})),json=JSON.stringify(r);
  assert.ok(r?.error,'A5: refused: '+json);
  assert.match(String(r.error.code),/MEMBER_CHANGED|TASK_NOT_OWNED|OWNER|ACCOUNT/,'A5: refused for the account, not for another reason: '+json);
  assert.equal(counts.rendered,0,'A5: nothing resumed for another account');
  assert.doesNotMatch(json,/保留开场问候|a\.mp4|local-task-1/u,'A5: the other account\'s task is not revealed');
});

test('G-A5 a task the member stopped is not woken by 「继续」',async t=>{
  const userData=tmp(t),world=createWorld({pages:2}),counts={prepared:0,rendered:0,paidOrPosted:0};
  const before=await interrupted(t,world,userData,{counts});
  // The member stopped it (人工停止), as the run record keeps a stop.
  const rec=before.readRecord();for(const p of Object.values(rec.pipelines)){p.status='STOPPED';p.data.stop={by:'member'};}
  for(const run of Object.values(rec.taskRuns??{}))run.result={...(run.result??{}),stop:{by:'member'}};
  before.writeRecord(rec);
  const after=createHost(mod,world,{text:TEXT,userData});counting(after,counts);
  after.human('继续');const r=await after.call(RESUME_TOOL,resumeArgs({source:'/materials/a.mp4',selectionGoal:'保留开场问候'})),json=JSON.stringify(r);
  assert.doesNotMatch(json,/TASK_RECORD_|RECORD_INVALID|BINDING_INVALID/,'fixture: the stopped record is read, not refused as damaged: '+json);
  assert.match(json,/停止|STOPPED/u,'A5: the reply says the task was stopped (「此任务已停止，可查看已有结果」): '+json);
  assert.equal(counts.rendered,0,'A5: a stopped task is not woken: '+json);
  assert.equal(counts.prepared,1);assert.equal(counts.paidOrPosted,0);
});

test('G-A5 with two resumable tasks, 「继续」 asks once and continues only the chosen one',async t=>{
  const userData=tmp(t),world=createWorld({pages:2}),counts={prepared:0,rendered:0,paidOrPosted:0};
  world.folders['/materials']=['a.mp4','b.mp4'];
  await interrupted(t,world,userData,{counts,source:'/materials/a.mp4'});
  const second=createHost(mod,world,{text:TEXT,userData});counting(second,counts);
  second.human('帮我剪辑另一个视频');
  let r=await second.call('produce_video',{source:'/materials/b.mp4',selectionGoal:'保留开场问候'});
  for(let i=0;i<5&&r?.action==='selectionPrepared'&&r.selection.nextOffset!=null;i++)
    r=await second.call('produce_video',{selectionPage:{operationId:r.selection.operationId,offset:r.selection.nextOffset}});
  assert.equal(r?.action,'selectionPrepared','fixture: the second edit (b.mp4) is open in the same session: '+JSON.stringify(r));
  const before=counts.rendered;
  const after=createHost(mod,world,{text:TEXT,userData});counting(after,counts);
  // The restarted session keeps its history (both requests), as the real session log does.
  const events=after.ctx.sessions.get(SESSION).snapshotEvents();events.splice(0,events.length,...structuredClone(second.ctx.sessions.get(SESSION).snapshotEvents()));
  after.human('继续');const ask=await after.call(RESUME_TOOL,resumeArgs({source:'/materials/a.mp4',selectionGoal:'保留开场问候'})),json=JSON.stringify(ask);
  assert.equal(counts.rendered,before,'A5: nothing runs before the member chooses: '+json);
  assert.match(json,/a\.mp4/u,'the choice names each source');assert.match(json,/b\.mp4/u,'the choice names each source');
  assert.ok(Array.isArray(ask?.candidates)&&ask.candidates.length===2,'A5: one question with the two candidates (C\'s contract names the shape): '+json);
});

test('G-A5 a corrupted output is never reported complete and gets no card (chat D\'s delivery check)',async t=>{
  const module=contract('delivery.module');
  assert.ok(existsSync(new URL(module,root)),`${module} is absent (chat D's R71-DELIVERY-QUEUE-CONTRACT; R71_CONTRACT_DELIVERY_MODULE overrides)`);
  t.todo('NOT_RUN: the corruption scenario is written on D\'s queue API once R71-DELIVERY-QUEUE-CONTRACT lands');
});
