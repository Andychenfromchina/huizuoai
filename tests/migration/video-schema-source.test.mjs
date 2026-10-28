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
const schemaHistory=[];
for(let revision=schemaRow.previousRevision;revision;revision=revision.previousRevision)schemaHistory.push(revision);
const previousSchemas=schemaHistory.filter(revision=>revision.sha256==='41a4257271f48eff0de96b106a7400c051cbdeb2bb4b573949cf12dcc463330e');
assert.equal(previousSchemas.length,1,'The original R67 schema revision must remain uniquely bound beneath newer revisions');
assert.equal(previousSchemas[0].sha256, '41a4257271f48eff0de96b106a7400c051cbdeb2bb4b573949cf12dcc463330e');
assert.equal(previousSchemas[0].previousRevision.sha256, 'b077b0fedf7b255720e8dc18c6539b2342024c679c4e5e2fad8888a410d49bba');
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




test('Owner removal: both generated wire faces reject retired setup requests and results',()=>{
 for(const face of wireFaces){const input=face.find(x=>x.method==='call').parameters[0].codec.create(),output=face.find(x=>x.method==='call').result.create();
  for(const action of ['readTaskDefaults','saveTaskDefaults','revokeTaskDefaults']){
   assert.equal(input.safeParse({action,ownerEpoch:'epoch',expectedRevision:'a'.repeat(64),settings:wireDefaults()}).success,false);
   assert.equal(output.safeParse({ok:true,action,ownerKey:'a'.repeat(64),ownerEpoch:'epoch',taskDefaults:storedDefaults()}).success,false);
  }
 }
});
