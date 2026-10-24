import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as schema from '../../core/packages/settings/video-settings/lib/types/tool-schema.js';

const referencePath = new URL('../../core/packages/settings/video-settings/src/tool-schema.js', import.meta.url);
const referenceSource = readFileSync(referencePath, 'utf8');
const authored = JSON.parse(readFileSync(new URL('../../provenance/authored-video-inputs.json', import.meta.url)));
const schemaRows=authored.files.filter(row=>row.source==='core/packages/settings/video-settings/src/tool-schema.js');
assert.equal(schemaRows.length,1);
const schemaRow=schemaRows[0];
assert.equal(schemaRow.previousRevision.sha256, 'b077b0fedf7b255720e8dc18c6539b2342024c679c4e5e2fad8888a410d49bba');
assert.equal(Buffer.byteLength(referenceSource),schemaRow.bytes);
assert.equal(createHash('sha256').update(referenceSource).digest('hex'),schemaRow.sha256);
// Only schema definitions are evaluated; the frozen JS reference imports this constant.
const types = new URL('../../core/packages/settings/video-settings/src/types.ts', import.meta.url).href;
assert.equal(referenceSource.split('"./types.js"').length, 2);
const reference = await import('data:text/javascript;base64,' + Buffer.from(
  referenceSource.replace('"./types.js"', JSON.stringify(types))).toString('base64'));

test('built video schema matches the cumulative R67 model, UI and card contracts', () => {
  assert.deepEqual(Object.keys(schema).sort(), Object.keys(reference).sort());
  for (const name of Object.keys(reference)) assert.deepEqual(schema[name], reference[name], name);
});

test('UI actions remain outside the model tool schema and closed to extra fields', () => {
  const model = schema.videoSettingsParameters.properties.request.oneOf;
  const ui = schema.videoSettingsUiParameters;
  for (const branch of ui) {
    const action = branch.properties.action.const;
    assert.ok(!model.some(item => item.properties.action.const === action), action);
    assert.equal(branch.additionalProperties, false);
    assert.ok(branch.required.includes('ownerEpoch'));
  }
  assert.equal(schema.videoSettingsRenderParameters.properties.request.additionalProperties, false);
});

import { TYPERT } from '../../core/packages/settings/video-settings/lib/typert.host.js';
import remote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';
const wireFaces=[TYPERT.invocations,remote.descriptors];
const wireDefaults=()=>({enabled:false,materials:{directory:null,permissionRef:null},output:{directory:null,permissionRef:null},
 accounts:[],budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
 publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false});
const storedDefaults=()=>({...wireDefaults(),revision:'a'.repeat(64),revocationRevision:0});
const wireReport=()=>({schema:'huizuo-task-report.v1',task:{sessionId:'session',taskId:'task'},stopBinding:null,status:'STOPPED',
 defaultsRevision:'a'.repeat(64),items:[{id:'produce:original',kind:'edit',dependsOn:[],state:'STOPPED',reasonCode:'TASK_STOPPED',
 workId:'work',version:1,sourceRef:null,originalRequestId:'original',platform:null,url:null,
 cost:{amountUnits:null,currency:'CNY',amountScale:1000000,evidence:'UNKNOWN'},adaptations:[]}],
 stop:{requestedAt:'2026-10-23T00:00:00Z',localBarrierAt:'2026-10-23T00:00:01Z',remoteAccepted:false}});
test('R68 native settings wire preserves exact setup and rejects extra input or invalid money and revisions',()=>{
 for(const face of wireFaces){
  const codec=face.find(x=>x.method==='call').parameters[0].codec.create();
  const request={action:'saveTaskDefaults',ownerEpoch:'epoch',expectedRevision:'a'.repeat(64),settings:wireDefaults()};
  assert.deepEqual(codec.parse(request),request);
  for(const change of [r=>r.extra=true,r=>r.settings.budget.privatePath='/private',r=>r.settings.budget.perTaskUnits='1.2',
   r=>r.expectedRevision='old',r=>r.settings.roleRights=[{roleId:'role',roleRevision:'stale',face:true,voice:false}]]){
   const bad=structuredClone(request);change(bad);assert.equal(codec.safeParse(bad).success,false);
  }
  for(const action of ['readTaskDefaults','revokeTaskDefaults']){
   const r={action,ownerEpoch:'epoch',...(action==='readTaskDefaults'?{includeMediaReadiness:true}:{expectedRevision:'a'.repeat(64)})};
   assert.deepEqual(codec.parse(r),r);assert.equal(codec.safeParse({...r,grant:true}).success,false);
  }
 }
});
test('R68 native settings result preserves unavailable versus empty catalogues and rejects private catalogue fields',()=>{
 for(const face of wireFaces){
  const codec=face.find(x=>x.method==='call').result.create();
  const result={ok:true,action:'readTaskDefaults',ownerKey:'a'.repeat(64),ownerEpoch:'epoch',defaultsRevision:'video-defaults',
   taskDefaults:storedDefaults(),taskSetupOptions:{platforms:null,roles:[]}};
  assert.deepEqual(codec.parse(result),result);
  result.taskSetupOptions={platforms:[],roles:null};assert.deepEqual(codec.parse(result),result);
  result.taskSetupOptions={platforms:[{id:'douyin',label:'抖音',visibility:['ONLY_SELF']}],roles:[{id:'role',name:'角色',roleRevision:'b'.repeat(64)}]};
  assert.deepEqual(codec.parse(result),result);
  for(const change of [r=>r.taskSetupOptions.roles[0].privatePath='/private',r=>r.taskDefaults.revocationRevision=.5,
   r=>r.taskSetupOptions.platforms[0].visibility=['PUBLIC_BY_DEFAULT'],r=>r.taskSetupOptions.roles[0].roleRevision='old']){
   const bad=structuredClone(result);change(bad);assert.equal(codec.safeParse(bad).success,false);
  }
 }
});
test('R68 setup media readiness remains a structured read-only result at both wire faces',async()=>{
 const {readMediaReadiness}=await import('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs');
 const mediaReadiness=await readMediaReadiness({directories:{materials:null,output:null,storage:null},assertCurrent:async()=>{}});
 const result={ok:true,action:'readTaskDefaults',ownerKey:'a'.repeat(64),ownerEpoch:'epoch',defaultsRevision:'video-defaults',
  taskDefaults:storedDefaults(),taskSetupOptions:{platforms:[],roles:[]},mediaReadiness};
 for(const face of wireFaces){const codec=face.find(x=>x.method==='call').result.create();assert.deepEqual(codec.parse(result),result);
  for(const change of [r=>r.mediaReadiness.platform='READY',r=>r.mediaReadiness.dependencies.execute=true,
   r=>r.mediaReadiness.disk.volumes='all-ready',r=>r.mediaReadiness.directories[0].permissionGranted=true]){
   const bad=structuredClone(result);change(bad);assert.equal(codec.safeParse(bad).success,false);
  }
 }
});
test('R68 stop wire requires exact locators and an explicit local barrier without manufacturing a remote cancellation',()=>{
 for(const face of wireFaces){
  const method=face.find(x=>x.method==='works'),input=method.parameters[0].codec.create(),output=method.result.create();
  const request={action:'stopTask',ownerEpoch:'epoch',workId:'work',version:1,task:{sessionId:'session',taskId:'task'},stopBinding:'c'.repeat(64)};
  assert.deepEqual(input.parse(request),request);
  for(const change of [r=>r.version=.5,r=>r.stopBinding='old',r=>r.task.sessionId='',r=>r.sessionCancel=true,r=>r.task.privatePath='/private']){
   const bad=structuredClone(request);change(bad);assert.equal(input.safeParse(bad).success,false);
  }
  const result={ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'epoch',action:'stopTask',
   result:{workId:'work',version:1,stopBinding:'c'.repeat(64),taskReport:wireReport()}};
  assert.deepEqual(output.parse(result),result);
  result.result.taskReport.stop.remoteAccepted=true;assert.deepEqual(output.parse(result),result);
  for(const change of [r=>delete r.result.taskReport.stopBinding,r=>r.result.taskReport.stopBinding='c'.repeat(64),
   r=>r.result.taskReport.stop.localBarrierAt=null,r=>r.result.taskReport.status='RUNNING',r=>r.result.taskReport.items[0].version=2,
   r=>r.result.taskReport.items[0].cost.amountUnits='1.5',r=>r.result.taskReport.stop.providerCancelled=true]){
   const bad=structuredClone(result);change(bad);assert.equal(output.safeParse(bad).success,false);
  }
 }
});
test('R68 new UI action failures cross both boundaries and stay absent from the model schema',()=>{
 for(const face of wireFaces)for(const [method,actions] of [['call',['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults']],['works',['stopTask']]]){
  const output=face.find(x=>x.method===method).result.create();
  for(const action of actions){const r={ok:false,action,error:{code:'TASK_CONTROL_UNAVAILABLE',message:'不可用',retryable:false}};assert.deepEqual(output.parse(r),r);}
 }
 const text=JSON.stringify(schema.videoSettingsParameters);
 for(const action of ['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults','stopTask'])assert.equal(text.includes('"'+action+'"'),false);
});

test('R68 missing Host readiness binding preserves UNKNOWN without fabricated platform or disk proof',()=>{
 const mediaReadiness={schemaVersion:1,state:'UNAVAILABLE',platform:{installation:{state:'UNKNOWN'},asr:{state:'UNKNOWN'}},
  dependencies:{state:'UNAVAILABLE',code:'MEDIA_READINESS_UNAVAILABLE'},directories:[],disk:{state:'UNKNOWN',code:'MEDIA_READINESS_UNAVAILABLE'}};
 const result={ok:true,action:'readTaskDefaults',ownerKey:'a'.repeat(64),ownerEpoch:'epoch',defaultsRevision:'video-defaults',
  taskDefaults:storedDefaults(),taskSetupOptions:{platforms:null,roles:null},mediaReadiness};
 for(const face of wireFaces){const codec=face.find(x=>x.method==='call').result.create();assert.deepEqual(codec.parse(result),result);
  for(const change of [r=>r.mediaReadiness.platform.asr.minimumMacOS=14,r=>r.mediaReadiness.disk.targetMet=true,
   r=>r.mediaReadiness.dependencies.verification='PINNED_FILES_ONLY_INFERENCE_NOT_RUN']){
   const bad=structuredClone(result);change(bad);assert.equal(codec.safeParse(bad).success,false);
  }
 }
});
