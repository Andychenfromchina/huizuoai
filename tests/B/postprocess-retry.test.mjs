import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retryPostprocess, postprocessArtifacts } from '../../tools/gate-harness/lib/postprocess-retry.mjs';

const source = { sessionId: 'session-original', workId: 'work-original', version: 1 };
function fixture() {
  const identity = { ok: true, action: 'readIdentity', ownerKey: 'member', ownerEpoch: 'live-epoch' };
  const detail = { ok: true, action: 'detail', ownerKey: 'member', work: {
    workId: source.workId, sourceSessionId: source.sessionId, selectedVersion: 1,
    postprocess: { state: 'FAILED', retryAvailable: true },
    progress: { actions: [{ action: 'resumeGeneration', enabled: true }] },
  } };
  const response = { ok: true, action: 'resumeGeneration', ownerKey: 'member', result: {
    schema_version: 'baishang-video-settings-render.v1', work_id: source.workId,
    session_id: source.sessionId, version: 2, output_root: '/output', artifacts: [],
  } };
  const calls = [];
  const client = { async call(endpoint, request) {
    calls.push({ endpoint, request });
    return structuredClone(request.action === 'readIdentity' ? identity : request.action === 'detail' ? detail : response);
  } };
  return { identity, detail, response, calls, client };
}

test('postprocess retry uses the current identity and exact card action once', async () => {
  const f = fixture();
  assert.deepEqual(await retryPostprocess(f.client, 'videoSettings/works', source), f.response.result);
  assert.deepEqual(f.calls, [
    { endpoint: 'videoSettings/call', request: { action: 'readIdentity' } },
    { endpoint: 'videoSettings/works', request: { action: 'detail', ownerEpoch: 'live-epoch', workId: 'work-original', version: 1, projection: 'basic' } },
    { endpoint: 'videoSettings/works', request: { action: 'resumeGeneration', ownerEpoch: 'live-epoch', workId: 'work-original', version: 1 } },
  ]);
});

test('unknown endpoints and incomplete original identities make no calls', async () => {
  for (const [endpoint, value] of [
    ['videoWorks/remakePostprocess', source], ['videoSettings/works', { ...source, workId: undefined }],
    ['videoSettings/works', { ...source, version: 'V1' }], ['videoSettings/works', { ...source, sessionId: '' }],
  ]) {
    const f = fixture();
    await assert.rejects(retryPostprocess(f.client, endpoint, value), /POSTPROCESS_RETRY_INPUT/);
    assert.equal(f.calls.length, 0);
  }
});

test('wrong owner, source or unavailable postprocess never dispatches recovery', async () => {
  for (const change of [
    f => { f.identity.ok = false; }, f => { f.identity.ownerEpoch = ''; },
    f => { f.detail.ok = false; }, f => { f.detail.ownerKey = 'other'; },
    f => { f.detail.work.workId = 'other'; }, f => { f.detail.work.sourceSessionId = 'other'; },
    f => { f.detail.work.selectedVersion = 2; }, f => { f.detail.work.postprocess = null; },
    f => { f.detail.work.postprocess.retryAvailable = false; },
    f => { f.detail.work.progress.actions[0].enabled = false; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(retryPostprocess(f.client, 'videoSettings/works', source));
    assert.equal(f.calls.filter(c => c.request.action === 'resumeGeneration').length, 0);
  }
});

test('failed or unbound results cannot count as recovery; no automatic second attempt', async () => {
  for (const change of [
    f => { f.response.ok = false; }, f => { f.response.ownerKey = 'other'; },
    f => { f.response.result.work_id = 'other'; }, f => { f.response.result.session_id = 'other'; },
    f => { f.response.result.version = 1; }, f => { f.response.result.schema_version = 'unknown'; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(retryPostprocess(f.client, 'videoSettings/works', source), /POSTPROCESS_RESULT_UNVERIFIED/);
    assert.equal(f.calls.filter(c => c.request.action === 'resumeGeneration').length, 1);
  }
});

test('current receipt artifact kinds resolve real files and reject metadata or stale bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'postprocess-artifacts-'));
  try {
    const artifacts = [['video', 'final.mp4'], ['transcript', 'subtitles.srt'], ['cover', 'cover.png']].map(([kind, path]) => {
      const bytes = Buffer.from(kind); writeFileSync(join(root, path), bytes);
      return { kind, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    const receipt = { output_root: root, artifacts };
    assert.deepEqual(postprocessArtifacts(receipt), { video: join(root, 'final.mp4'), subtitle: join(root, 'subtitles.srt'), cover: join(root, 'cover.png') });
    assert.throws(() => postprocessArtifacts({ ...receipt, artifacts: artifacts.slice(0, 2), cover: 'cover.png' }), /ARTIFACTS_UNVERIFIED/);
    assert.throws(() => postprocessArtifacts({ ...receipt, artifacts: artifacts.map(a => a.kind === 'video' ? { ...a, kind: 'cover', role: 'final-cover' } : a) }), /ARTIFACTS_UNVERIFIED video/);
    writeFileSync(join(root, 'cover.png'), 'different');
    assert.throws(() => postprocessArtifacts(receipt), /ARTIFACTS_UNVERIFIED cover/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Read the original producer and client in memory; no shipped test API or live Host.
import { readFileSync as readSource } from 'node:fs';
import { registerHooks } from 'node:module';
registerHooks({resolve(id,context,next){
 if(id==='@deepseek-ai/dsh-atomic-write')return {url:new URL('../../core/packages/util/atomic-write/lib/index.js',import.meta.url).href,shortCircuit:true};
 return next(id,context);
}});
const serviceURL=new URL('../../app/input/packages/dsh-delivery-results/lib/work-service.js',import.meta.url);
const serviceSource=readSource(serviceURL,'utf8').replace(/from (['"])(\.[^'"]+)\1/g,(_all,_quote,id)=>'from '+JSON.stringify(new URL(id,serviceURL).href));
const {detail:projectDetail}=await import('data:text/javascript;base64,'+Buffer.from(serviceSource+'\nexport {detail};').toString('base64'));
const cardSource=readSource(new URL('../../app/input/packages/dsh-delivery-results/lib/client.js',import.meta.url),'utf8');
let cardFactory;
new Function('window',cardSource)({__ModuleLoader__:{load(v){cardFactory=v.factory;}}});
const displayReact={createElement(type,props,...children){return {type,props:props??{},children:children.flat(Infinity)};}};
const contracts=cardFactory(id=>id==='react'?displayReact:id==='@deepseek-ai/dsh-client-store'?{defineStore:x=>x}:{}).workCardContracts;
const displayText=n=>typeof n==='string'?n:n?.children?.map(displayText).join('')??'';
const cardProjection=new Function('work','postprocessView',cardSource.match(/const postprocess = [^\n]+/)[0]+'\nreturn postprocess;');
function projectedPostprocess(state){
 const v={version:1,kind:'generate',status:'COMPLETED',operationId:'generate-original',artifacts:[],snapshot:null,
  startedAt:'2026-10-25T00:00:00.000Z',completedAt:'2026-10-25T00:00:01.000Z',
  record:{status:'PRODUCTION_FAILED',files:[{kind:'video',path:'source.mp4',sha256:'b'.repeat(64)}],production:{tool:'host_generation_delivery',error_code:'FONT_UNAVAILABLE',video_sha256:'b'.repeat(64)}},
  durableGeneration:{durableJobId:'job-original'},...(state?{postprocessRecovery:{state,code:state==='FAILED'?'RENDER_FAILED':null,resultVersion:null}}:{})};
 const work={workId:'work-original',displayId:'original',title:'original',task:{sessionId:'session-original',taskId:'task-original'},versions:[v],
  createdAt:'2026-10-25T00:00:00.000Z',localDate:'2026-10-25',timezoneOffsetMinutes:0};
 const before=structuredClone(work),detail=projectDetail(work,1,true);
 assert.deepEqual(work,before,'display projection never changes source or failure');
 return {work,v,detail};
}
test('F21 current selected-work postprocess projection renders read-only failure waiting and uncertainty',()=>{
 for(const state of [null,'FAILED','WAITING_SELECTION','RUNNING','UNKNOWN']){
  const {detail,v}=projectedPostprocess(state);let effects=0;
  const view=cardProjection(detail,contracts.postprocessView);assert.ok(view,state??'initial failure');
  const line=contracts.PostprocessLine({value:view,workId:detail.workId,readWorks(){effects++;throw Error('read only');}});
  assert.ok(displayText(line).length>0);assert.equal(effects,0);
  assert.doesNotMatch(displayText(line),/字幕封面已完成|没有再次扣费/);
  assert.equal(contracts.deliveredSourceRecord(v.record),true,'existing paid source remains playable');
  assert.equal(view.workId,detail.workId);assert.equal(view.sourceNumber,detail.selectedVersion);
  assert.equal(cardProjection({...detail,workId:'other-work'},contracts.postprocessView),null);
  assert.equal(cardProjection({...detail,selectedVersion:2},contracts.postprocessView),null);
 }
});

import {TYPERT as displayHost} from '../../core/packages/settings/video-settings/lib/typert.host.js';
import displayRemote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';
test('F21 both native responses retain the actual detail projection and strict state fields',()=>{
 for(const state of [null,'FAILED','WAITING_SELECTION','RUNNING','UNKNOWN']){
  const {detail}=projectedPostprocess(state);
  const response={ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'epoch',action:'detail',work:detail};
  for(const rows of [displayHost.invocations,displayRemote.descriptors]){
   const codec=rows.find(r=>r.method==='works').result.create();
   assert.deepEqual(codec.parse(response),response);
   for(const change of [{privatePath:'/private'},{sourceVersion:0},{sourceVersion:1.5},{operationId:''},{workId:''},
    {state:'NOT_STARTED'},{state:'COMPLETED'},{resultVersion:2},{durableJobId:''},{code:'secret text'},{retryAvailable:'yes'}]){
    const bad=structuredClone(response);Object.assign(bad.work.postprocess,change);
    assert.equal(codec.safeParse(bad).success,false,JSON.stringify(change));
   }
  }
 }
});
test('F21 a completed claim requires its existing same-task formal result and remains read-only',()=>{
 const {work,v}=projectedPostprocess('COMPLETED');v.postprocessRecovery.resultVersion=2;
 const result={...v,version:2,kind:'make',operationId:'recovery-operation',record:null,postprocessRecovery:undefined,
  receipt:{schema_version:'baishang-video-settings-render.v1',work_id:work.workId,version:2,operation_id:'recovery-operation',
   session_id:work.task.sessionId,task_id:work.task.taskId}};
 work.versions.push(result);
 const before=structuredClone(work),projection=projectDetail(work,1,true);
 assert.equal(projection.postprocess.state,'COMPLETED');assert.equal(projection.postprocess.resultVersion,2);
 assert.equal(cardProjection(projection,contracts.postprocessView).canRetry,false);
 for(const change of [{work_id:'other'},{version:3},{operation_id:'other'},{session_id:'other'},{task_id:'other'},{schema_version:'unverified'}]){
  const bad=structuredClone(work);Object.assign(bad.versions[1].receipt,change);
  const display=projectDetail(bad,1,true);assert.equal(display.postprocess.state,'UNKNOWN');assert.equal(display.postprocess.resultVersion,null);
 }
 assert.deepEqual(work,before);
});
test('F21 missing or unverified completion never becomes completed postprocessing',()=>{
 const {work,v}=projectedPostprocess('COMPLETED');
 v.postprocessRecovery.resultVersion=2;
 assert.doesNotMatch(displayText(contracts.PostprocessLine({value:cardProjection(projectDetail(work,1,true),contracts.postprocessView)})),/字幕封面已完成/);
 delete v.postprocessRecovery;delete v.record;
 const detail=projectDetail(work,1,true);detail.generation={status:{phase:'DELIVERED'}};
 assert.equal(cardProjection(detail,contracts.postprocessView),null);
});
