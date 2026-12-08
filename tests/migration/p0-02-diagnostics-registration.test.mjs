import assert from 'node:assert/strict';
import test from 'node:test';
import {summarizeEvents} from '../../app/agent-host/lib/diagnostics-export.mjs';

const record = 'writer-records/' + '7'.repeat(64) + '/manifest-completed.json';
const evidence = {outcome:'EXISTS_EVIDENCE_MISMATCH', reason:'OUTPUT_PARENT_MISMATCH', registeredReceipt:false, record};
function events(name,diagnostic) {
  const value = {schema_version:'huizuo-task-status.v1',pipelineStatus:{execution:{registrationDiagnostic:diagnostic}}};
  return [
    {type:'tool/call',seq:14,data:{turn:2,step:3,name,callId:'call-1'}},
    {type:'tool/result',seq:15,data:{turn:2,step:3,message:{role:'tool',toolCallId:'call-1',source:{kind:'tool',callId:'call-1'},isError:false,content:[{type:'text',text:JSON.stringify(value)}]}}},
  ];
}
test('diagnostics reports only safe fields from the recorded task_status result',()=>{
  const rows=summarizeEvents(events('task_status',{...evidence,observedParent:'/private/secret',observedManifest:'/private/secret/manifest.json',sample:'credentials'}));
  assert.deepEqual(rows[1].registrationDiagnostic,evidence);
  assert.doesNotMatch(JSON.stringify(rows),/secret|credential|observedParent|observedManifest/);
  assert.equal(summarizeEvents(events('task_status',undefined))[1].registrationDiagnostic,undefined);
  const privateRef=summarizeEvents(events('task_status',{...evidence,record:'writer-records/../../private'}))[1].registrationDiagnostic;
  assert.deepEqual(privateRef,{outcome:evidence.outcome,reason:evidence.reason,registeredReceipt:false});
});
test('other tools, copied historical text, unmatched calls and tool errors cannot supply registration evidence',()=>{
  for(const change of [
    list=>list[0].data.name='read',list=>list[1].data.message.toolCallId='other',
    list=>list[1].data.message.role='assistant',list=>list[1].data.step++,list=>list[1].data.message.isError=true,
  ]) { const list=events('task_status',evidence);change(list);assert.equal(summarizeEvents(list)[1].registrationDiagnostic,undefined); }
});
