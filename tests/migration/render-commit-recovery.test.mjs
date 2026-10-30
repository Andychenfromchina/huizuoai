import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes,registerHooks} from 'node:module';
import {createHash} from 'node:crypto';
import {loadHost,createWorld,createHost,SID,SESSION} from './helpers/pipeline-fake-host.mjs';
registerHooks({resolve(s,c,next){if(s==='@deepseek-ai/dsh-atomic-write')return{url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};return next(s,c);}});
const mod=await loadHost(fileURLToPath(new URL('../../',import.meta.url)));
const {readArkTaskSource,createArkSessionAuthority}=await import('../../app/input/packages/dsh-ark-generation/lib/tools.js');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const source=readFileSync(new URL('../../core/packages/settings/video-settings/src/engine.ts',import.meta.url),'utf8');
const start=source.indexOf('  private async renderInternal('),end=source.indexOf('    const issuedState =',start);
const Harness=vm.runInNewContext('('+stripTypeScriptTypes('class Harness {'+source.slice(start,end)+'\nthrow Error("NEW_EXECUTION_REACHED")\n}}')+')',{
 checkTask:()=>{},validateTarget:()=>{},safeText:x=>typeof x==='string'&&!!x,object:x=>x&&typeof x==='object',styleSha256:hash,
 fail:code=>{throw Error(code);},
});
for(const exists of [true,false])test('recovery-only '+(exists?'uses original reservation and digest':'refuses absent reservation before any allocation'),async()=>{
 const original={action:'render',operationId:'original',task:{sessionId:'s',taskId:'t'},targets:[{kind:'editing'}],source:{path:'/a',sha256:'a'.repeat(64)},content:{}};
 let recovered=0,looked=0;
 const host={owned:()=>({cwd:'/ws'}),clip:()=>undefined,bindings:{capabilities:async()=>({}),reserveExecution(){throw Error('allocated');},ingestExecution(){},async lookupExecution(input){looked++;assert.equal(input.renderRequestDigest,hash({request:original,workActionRequest:null}));return exists?{reservation:{operationId:'original'},snapshot:{},requestDigest:'saved',assertCurrent:async()=>{}}:undefined;}},async recoverPublication(request,res){recovered++;assert.equal(res.operationId,'original');return{action:'render'};}};
 const run=()=>Harness.prototype.renderInternal.call(host,{...original,ownerEpoch:'owner',recoveryOnly:true},{captured:{},check(){}},undefined,new AbortController().signal);
 if(exists)await run();else await assert.rejects(run(),/EXECUTION_BINDING_UNAVAILABLE/);
 assert.equal(looked,1);assert.equal(recovered,exists?1:0);
});

for(const mutation of ['none','commit-timeout','historical-request','actual-workspace','args','saved-request','owner','snapshot'])test('original UI commit recovery '+mutation,async t=>{
 const w=createWorld(),h=createHost(mod,w);t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 if(mutation==='actual-workspace')h.ctx.sessions.get(SESSION).header.cwd='/materials';
 const execute=h.ctx.tools.execute;let renderCalls=0,recoveries=0,first,recovering=false;
 h.ctx.tools.execute=async input=>{
  if(input.name==='video_settings_render'){
   renderCalls++;
   if(!recovering){first=structuredClone(input.arguments.request);const value={ok:false,action:'render',error:{code:'RENDER_COMMIT_UNKNOWN',execution:{state:'UNKNOWN'},retryable:false}};return{value,content:[{type:'text',text:JSON.stringify(value)}]};}
   assert.equal(input.arguments.request.recoveryOnly,true);const {recoveryOnly,ownerEpoch,...request}=input.arguments.request;const {ownerEpoch:old,...before}=first;assert.deepEqual(request,before);recoveries++;
   const value={schema_version:'baishang-video-settings-render.v1',work_id:'work',task_id:first.task.taskId,session_id:first.task.sessionId,operation_id:first.operationId,version:3,output_root:'/ws/media-output/original',video:{path:'/ws/media-output/original/video.mp4'},manifest_path:'/ws/media-output/original/manifest.json'};return{value,content:[{type:'text',text:JSON.stringify(value)}]};
  }
  return execute(input);
 };
 if(mutation==='historical-request'){
  await h.call('produce_video',{source:'/materials/a.mp4',title:'previous fixture',subtitles:false,editing:{pause:'preserve'}});
  // Rule A treats this wording as continuation, not a new-task instruction.
  // Changed arguments cannot replace the original UNKNOWN request.
  const before=structuredClone(h.records.get(SID)),beforeCalls=renderCalls;
  h.human('继续当前素材的新剪辑 只出片不发布');
  const held=await h.call('produce_video',{source:'/materials/a.mp4',title:'fixture',subtitles:false,editing:{pause:'preserve'}});
  assert.equal(held.error.code,'PIPELINE_SOURCE_MISMATCH');assert.equal(renderCalls,beforeCalls);
  assert.deepEqual(Object.keys(h.records.get(SID).pipelines),Object.keys(before.pipelines));
  assert.deepEqual(h.records.get(SID).taskRuns,before.taskRuns);
  h.human('请重新剪辑当前素材成视频，只出片，不发布');
 }
 await h.call('produce_video',{source:'/materials/a.mp4',title:'fixture',subtitles:false,editing:{pause:'preserve'}});
 if(mutation==='historical-request')assert.equal(renderCalls,2,'the explicit new request must reach its own registered render');
 const initialCalls=renderCalls;recovering=true;
 let control;const base=h.services.get('videoSettingsBindings');h.services.set('videoSettingsBindings',{...base,registerTaskControl(c){control=c;return()=>{};}});await h.call('task_status');
 const agent={id:SESSION,session:h.ctx.sessions.get(SESSION)},rec=h.records.get(SID);
 const p=Object.values(rec.pipelines).filter(p=>p.kind==='produce').at(-1),saved=p.steps.find(s=>s.stage==='render').renderInput;
 const run=Object.values(rec.taskRuns).find(r=>r.plan.items.some(row=>row.id===p.id));
 const history=Object.values(rec.taskRuns).filter(r=>r!==run).map(r=>structuredClone(r));
 if(mutation==='commit-timeout')p.data.lastError={code:'RENDER_TIMEOUT'};
 if(mutation==='args')saved.argsSha256='f'.repeat(64);
 if(mutation==='saved-request')saved.request.content.title='changed';
 if(mutation==='owner')saved.ownerKey='f'.repeat(64);
 if(mutation==='snapshot')saved.settingsSha256='f'.repeat(64);
 if(mutation!=='none')h.writeRecord(rec);
 const selected=mod.pipelines.selectOriginalRun(rec,{header:agent.session.header,human:readArkTaskSource({agent},createArkSessionAuthority(h.ctx,'/ws')),ownerKey:run.ownerKey,sessionHandle:SID});
 assert.equal(control.accepts({...agent,session:structuredClone({header:agent.session.header})},selected.name),false);
 const ids=Object.keys(rec.pipelines);
 const resumed=await control.resume(selected,{agent,signal:new AbortController().signal,assertCurrent(){},readRecord:()=>h.readRecord()});
 const success=['none','commit-timeout','historical-request','actual-workspace'].includes(mutation);
 assert.equal(renderCalls,initialCalls+(success?1:0),JSON.stringify(resumed));assert.equal(recoveries,success?1:0);
 // Journal saves refresh elapsed/updated times for every pending run. All
 // identity, failure, result, billing and start/finish fields must remain.
 const stable=r=>{const copy=structuredClone(r);delete copy.time.elapsedMs;delete copy.time.updatedAt;return copy;};
 assert.deepEqual(Object.values(rec.taskRuns).filter(r=>r!==run).map(stable),history.map(stable));assert.deepEqual(Object.keys(rec.pipelines),ids);assert.equal(w.executed??0,0);assert.equal(w.published??0,0);
 if(success){assert.equal(p.status,'DONE');assert.equal(p.data.version,3);assert.equal(p.steps.find(s=>s.stage==='render').code,'RENDER_COMMIT_UNKNOWN');}
});


test('cold preset registers its original control when App binding service arrives',t=>{
 const w=createWorld(),h=createHost(mod,w,{withServices:false});t.after(()=>rmSync(h.userData,{recursive:true,force:true}));
 let count=0,control;h.services.set('videoSettingsBindings',{registerTaskControl(c){count++;control=c;return()=>{};}});
 for(const listener of w.handlers?.['internal/service']??[])listener('videoSettingsBindings');
 assert.equal(count,1);assert.equal(typeof control.resume,'function');
 const agent={session:h.ctx.sessions.get(SESSION)};
 assert.equal(control.accepts(agent,'not-a-pipeline'),false);
 for(const listener of w.handlers?.['internal/service']??[])listener('videoSettingsBindings');
 assert.equal(count,1);
});
