import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import { mod, SESSION, OWNER } from './one-sentence-prd-t6-r1-modules.mjs';
import { readinessFixture } from './one-sentence-prd-r4-r1-readiness-fixture.mjs';
import { appBindings } from './one-sentence-prd-r4-r1-app-fixture.mjs';
const {VideoSettingsEngine}=await import('../../core/packages/settings/video-settings/src/engine.ts');
const {createVideoWorks}=await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const {VideoWorkStore,digest}=await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function originalDelivery(t) {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); });
  const f = readinessFixture(t, { presentation: { localSubtitles: true, localCover: true } }), app = appBindings(f);
  const dialogue = f.pin('dialogue.json', JSON.stringify({ lines: [{ expected_text: '原任务锁定台词', start_ms: 0, end_ms: 1000 }] }));
  const video = f.pin('generated.mp4', 'inert original delivered media');
  const job = { schema_version: 'ark-human-video-job.v7', settings: { ratio: '9:16', duration_seconds: 5, generate_audio: true },
    presentation: { localSubtitles: true, localCover: true }, cover: { title: '原任务标题', subtitle: '原任务副标题', frameSeconds: 0 },
    locked_dialogue: { path: 'dialogue.json', sha256: dialogue.sha256 } };
  const frozen = f.pin('job.json', JSON.stringify(job)), task = { sessionId: SESSION, taskId: 'original-generation-task' };
  const binding = { sessionId: SESSION, taskId: task.taskId, workId: 'original-generation-work', version: 'v3',
    operationId: 'original-generation-operation', reservationId: 'original-reservation', jobPath: 'job.json', jobSha256: frozen.sha256 };
  const bound = { task: { ...task }, reservation: { workId: binding.workId, operationId: binding.operationId,
    reservationId: binding.reservationId }, authority: { async assertCurrent() {} } };
  const record = { ownerKey: mod.settings.sha256(OWNER), binding, jobDigest: mod.settings.sha256(job) };
  const calls = { reads: [], execution: [] };
  // Existing service seams provide an already delivered original job. No
  // provider/task creation, result fabrication at the App producer, or native
  // renderer is called. The actual App validates/emits the postprocess request.
  f.host.services.set('videoWorks', { async getBoundExecution(workId, version, scope) {
    calls.execution.push({ workId, version, scope }); return bound;
  } });
  f.host.services.set('arkGenerationResume', { async captureDelivery(jobId) {
    calls.reads.push(jobId); return { record, receipt: { value: { video: { path: 'generated.mp4', sha256: video.sha256 }, qc: { duration_seconds: 5 } } },
      async assertCurrent() {}, async assertFiles(files) {
        for (const file of files) assert.equal(sha(readFileSync(join(f.cwd, file.path))), file.sha256);
      } };
  } });
  return { ...f, app, task, record, bound, calls, video,
    prepare: () => app.prepareGenerationPostprocess('original-durable-job', { sessionId: SESSION }) };
}
test('Build90 B32: repeated original-delivery preparation preserves work/version/operation/zero frame without a new generation', async t => {
  const f = originalDelivery(t), before = ['job.json', 'dialogue.json', 'generated.mp4'].map(name => sha(readFileSync(join(f.cwd, name))));
  const first = await f.prepare(), next = await f.prepare();
  assert.equal(first.status, 'PENDING'); assert.deepEqual(next, first);
  assert.equal(first.workId, f.record.binding.workId); assert.equal(first.sourceVersion, 3);
  assert.deepEqual(first.request.task, f.task); assert.match(first.request.operationId, /^generation-postprocess-/);
  assert.equal(first.request.source.path, f.video.path); assert.equal(first.request.source.sha256, f.video.sha256);
  assert.equal(first.request.source.frameSeconds, 0); assert.equal(first.request.content.title, '原任务标题');
  assert.equal(first.request.content.subtitleCues.length, 1);
  assert.deepEqual(f.calls.reads, ['original-durable-job', 'original-durable-job']);
  assert.ok(f.calls.execution.every(x => x.workId === f.record.binding.workId && x.version === 3 && x.scope.sessionId === SESSION));
  assert.equal(f.world.prepares ?? 0, 0); assert.equal(f.world.executed ?? 0, 0);
  assert.deepEqual(['job.json', 'dialogue.json', 'generated.mp4'].map(name => sha(readFileSync(join(f.cwd, name)))), before);
});
for (const [name, change, code] of [
  ['other member', f => { f.record.ownerKey = 'f'.repeat(64); }, 'TASK_NOT_OWNED'],
  ['other session', f => { f.record.binding.sessionId = 'another-session'; }, 'TASK_NOT_OWNED'],
  ['other task', f => { f.bound.task.taskId = 'another-task'; }, 'WORK_BINDING_MISMATCH'],
  ['other original operation', f => { f.bound.reservation.operationId = 'another-operation'; }, 'WORK_BINDING_MISMATCH'],
  ['changed frozen job bytes', f => { writeFileSync(join(f.cwd, 'job.json'), JSON.stringify({ schema_version: 'changed' })); }, 'SOURCE_CHANGED'],
  ['changed locked dialogue bytes', f => { writeFileSync(join(f.cwd, 'dialogue.json'), JSON.stringify({ lines: [] })); }, 'SOURCE_CHANGED'],
]) test(`Build90 B32: ${name} cannot become a new postprocess request`, async t => {
  const f = originalDelivery(t); change(f);
  await assert.rejects(f.prepare(), { code });
  assert.equal(f.world.prepares ?? 0, 0); assert.equal(f.world.executed ?? 0, 0);
});

async function transcribedSelection(t){
  t.mock.method(globalThis,'fetch',()=>{throw Error('LIVE_NETWORK_FORBIDDEN');});
  const f=readinessFixture(t),ctx=f.host.ctx,session=ctx.sessions.get(SESSION),agent={session};
  const captured={accountOwner:OWNER,ownerEpoch:'original-selection-epoch',assertCurrent(){
    if(f.world.memberChanged)throw Object.assign(Error('MEMBER_CHANGED'),{code:'MEMBER_CHANGED'});}};
  f.host.services.set('membershipSession',{captureBusinessSession:()=>captured});
  ctx.agents={get:()=>agent};const registrations=new Map();
  ctx.reflect={_getImpl(name){if(!registrations.has(name))registrations.set(name,{});return registrations.get(name);}};
  const app=appBindings(f);ctx.sessionProjections.stateOf=()=>({turns:[]});
  const task={sessionId:SESSION,taskId:'original-selection-task'},operationId='original-selection-operation',attemptId='original-selection-attempt';
  const caller={sessionId:SESSION},controller=new AbortController();
  const pin=(name,bytes)=>{const {path,sha256}=f.pin(name,bytes);return {path,sha256};};
  const source={kind:'video',...pin('selection-source.mp4','inert original selection source'),frameSeconds:0};
  const wav=pin('selection-source.wav','inert controlled speech WAV');
  const words=[{word:'原素材台词',start:0,end:1}];
  const transcript=pin('selection-transcript.json',JSON.stringify({schema_version:'baishang-local-wav-transcript.v1',
    status:'TRANSCRIBED_NOT_QC',source:{sha256:wav.sha256,samples:160000},words,segments:[{words}]}));
  const request=pin('selection-asr-request.json','{}');
  // ASR recovery and ingest observation are existing external seams; no speech
  // worker or decoder runs. Full Engine selectionEvidence reads these pins.
  const asrRuntime={runtimeManifest:pin('selection-asr-runtime.json','{}'),worker:pin('selection-worker.mjs','inert'),producer:pin('selection-producer.py','inert')};
  const ingest={workingSource:{path:source.path,sha256:source.sha256},clock:{id:'c'.repeat(64),frameRate:{numerator:25,denominator:1},
    frameCount:250,durationSeconds:10,audioStreamIndex:0}};
  const editing={selection:{mode:'keep-words',ranges:[{startSeconds:0,endSeconds:2}]},speed:1,targetDuration:structuredClone(f.world.styles.editing.targetDuration),
    audio:{music:{mode:'none'},loudness:{enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11}}};
  const selection={cwd:f.cwd,request:{action:'render',task,operationId,selectionGoal:'原素材选段',targets:[]},
    selected:{source,content:{title:'原标题',subtitle:'原副标题'},styles:{editing},editing,fonts:[],defaultsRevision:'original-default',ingest},
    sourceBinding:{sessionId:SESSION},rendererIdentity:{build:'controlled-original'},runtime:structuredClone(app.runtime),asrRuntime};
  const calls={recover:0,ingest:0,native:[]};
  const bindings={...app,asrRuntime,async recoverAsr(record,options){calls.recover++;await options.assertCurrent();return structuredClone(record.attempts.at(-1).result);},
    async verifyIngest(value,options){calls.ingest++;assert.deepEqual(value,ingest);await options.assertCurrent();await options.assertTick?.();}};
  const service=createVideoWorks({getBindings:()=>bindings});f.host.services.set('videoWorks',service);
  const engine=new VideoSettingsEngine(bindings);t.after(()=>engine.close());t.after(()=>service.close?.());
  const begun=await service.asrPreparation({action:'begin',task,operationId,attemptId,selection,intentDigest:digest(selection),
    writer:{pid:process.pid,instanceId:engine.bootId}},caller);
  const analysis={schemaVersion:1,source:{path:source.path,sha256:source.sha256},wav,pcmSha256:'a'.repeat(64),samples:160000,
    sampleRate:16000,channels:1,sampleWidth:2,audioStreamIndex:0,clockId:ingest.clock.id,
    mediaClock:{formatStartSeconds:0,videoStartSeconds:0,audioStartSeconds:0,audioStartPts:0,audioTimeBase:'1/16000'},runtime:selection.runtime};
  const binding={ownerKey:begun.ownerKey,...task,operationId};
  const result={binding,status:'TRANSCRIBED_NOT_QC',processSettled:true,automaticRetry:false,inference:true,warnings:[],semanticQC:'UNVERIFIED',
    emptyResult:false,content:{transcriptRefs:[transcript],wav},recognition:{},request};
  await service.asrPreparation({action:'update',task,operationId,attemptId,analysis,
    parameters:{binding,attemptId,input:wav,language:'auto'},result,status:'TRANSCRIBED_NOT_QC'},caller);
  // Existing Node process transport is controlled at spawn, not by replacing
  // App/Engine code or installing another loader. These synthetic frame process
  // IDs/streams are test observations, never actual OS execution receipts.
  const fakePid=2147483000;
  const kill=t.mock.method(process,'kill',(pid,signal)=>{assert.equal(pid,-fakePid);assert.equal(signal,0);
    throw Object.assign(Error('controlled absent group'),{code:'ESRCH'});});
  const spawn=t.mock.method(childProcess,'spawn',(file,args)=>{
    assert.equal(file,app.runtime.ffmpeg.path);assert.equal(args[args.indexOf('-i')+1],source.path);
    const seconds=Number(args[args.indexOf('-ss')+1]);calls.native.push({seconds,file,args:[...args]});
    const proc=new EventEmitter();proc.pid=fakePid;proc.stdout=new PassThrough();proc.stderr=new PassThrough();proc.unref=()=>{};
    queueMicrotask(()=>{
      const png=Buffer.alloc(68);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.write('IHDR',12);
      png.writeUInt32BE(1,16);png.writeUInt32BE(1,20);png.write('IEND',60);writeFileSync(args.at(-1),png,{flag:'wx',mode:0o600});
      proc.stderr.write('pts_time: '+Math.ceil(seconds*25-1e-8)/25);proc.stdout.end();proc.stderr.end();
      proc.emit('exit',0,null);proc.emit('close',0,null);
    });return proc;
  });syncBuiltinESMExports();t.after(()=>{spawn.mock.restore();kill.mock.restore();syncBuiltinESMExports();});
  const id={captured,ownerKey:begun.ownerKey,check:()=>captured.assertCurrent()};
  const read=()=>service.asrPreparation({action:'read',task,operationId},caller);
  const run=(extra={})=>engine.preparationAction({action:'prepareSelectionFrames',task,operationId,expectedAttemptId:attemptId,timestamps:[0,1.5],...extra},id,caller,controller.signal);
  return {...f,app,engine,bindings,service,task,operationId,attemptId,caller,selection,source,wav,transcript,result,calls,session,
    read,run,context:async()=>engine.preparedSelectionContext(await read(),id,caller,controller.signal),
    store:new VideoWorkStore(join(app.root,'video-works')),ownerKey:begun.ownerKey};
}

test('Build90 B32 transcribed selection: actual Engine App service store first frame commit then read-only repeat',async t=>{
  const f=await transcribedSelection(t),before=await f.read(),context=await f.context();
  assert.equal(context.semanticQC,'UNVERIFIED');assert.equal(context.totalWords,1);assert.equal(context.wavSha256,f.wav.sha256);
  assert.equal(context.sourceSha256,f.source.sha256);assert.equal('basis' in context,false);
  assert.equal(before.selection.selected.source.frameSeconds,0);assert.equal(before.attempts.at(-1).frameEvidence,undefined);
  const first=await f.run(),after=await f.read();
  assert.equal(first.action,'selectionFramesPrepared');assert.equal(first.selectionFrames.speechEvidence,'TRANSCRIBED');
  assert.equal(first.selectionFrames.wavSha256,f.wav.sha256);assert.equal(first.selectionFrames.transcriptSha256,digest(f.result.content));
  assert.deepEqual(first.selectionFrames.frames.map(x=>x.requestedSeconds),[0,1.5]);
  assert.equal(after.currentAttemptId,f.attemptId);assert.deepEqual(after.selection,before.selection);
  assert.deepEqual(after.attempts.at(-1).result,before.attempts.at(-1).result);
  assert.equal(after.attempts.at(-1).frameEvidence.frames.length,2);assert.equal(f.calls.native.length,2);
  assert.deepEqual(await f.run(),first);assert.deepEqual(await f.read(),after);assert.equal(f.calls.native.length,2);
  assert.ok(f.calls.recover>=3);assert.ok(f.calls.ingest>=3);
});

for(const [name,change,extra,code] of [
  ['source bytes',f=>writeFileSync(f.source.path,'changed source'),{},'SOURCE_CHANGED'],
  ['cwd',f=>{f.session.header.cwd=join(f.cwd,'another-cwd');},{},'TASK_NOT_OWNED'],
  ['member',f=>{f.world.memberChanged=true;},{},'MEMBER_CHANGED'],
  ['task',()=>{},{task:{sessionId:SESSION,taskId:'other-selection-task'}},'ASR_PREPARATION_CONFLICT'],
  ['caller session',f=>{f.caller.sessionId='other-session';},{},'SESSION_NOT_OWNED'],
  ['attempt',()=>{},{expectedAttemptId:'other-selection-attempt'},'SELECTION_PREPARATION_UNAVAILABLE'],
  ['transcript bytes',f=>writeFileSync(f.transcript.path,'{}'),{},'SOURCE_CHANGED'],
  ['runtime',f=>{f.bindings.runtime={...f.app.runtime,ffmpeg:{...f.app.runtime.ffmpeg,sha256:'f'.repeat(64)}};},{},'ASR_RUNTIME_CHANGED'],
])test(`Build90 B32 transcribed selection rejects ${name} drift before frame extraction`,async t=>{
  const f=await transcribedSelection(t),before=await f.read();change(f);
  await assert.rejects(f.run(extra),{code});assert.equal(f.calls.native.length,0);
  const state=await f.store.readAuthority(f.ownerKey,()=>{}),record=state.preparations[digest(f.operationId)];
  assert.deepEqual(record,before);assert.equal(record.attempts.at(-1).frameEvidence,undefined);
});
