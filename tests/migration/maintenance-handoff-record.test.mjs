import assert from 'node:assert/strict';
import test from 'node:test';
import { maintenanceHandoff } from '../../app/input/guard/lib/maintenance-handoff.js';
import { normalizeToolResult } from '../../app/agent-host/lib/tool-errors.mjs';
import { summarizeEvents } from '../../app/agent-host/lib/diagnostics-export.mjs';

const name = 'baishang_maintenance_handoff';
const args = { summary: 'A local task failed to collect the original result' };
const status = (task, operation, attempt) => ({schema_version:'huizuo-task-status.v1', pipelineStatus: {
  id: task, status:'NEEDS_ATTENTION', execution:{operationId:operation, ...(attempt ? {attemptId:attempt} : {})},
  error:{code:'COLLECTION_STOPPED', message:'Authorization: should-not-leak'}
}});
const actor = events => ({ header: { id: 'session-offline-member' }, snapshotEvents: () => events, isOwnSeq: () => true });
const call = (n, id, tool, args = {}) => ({ seq: n, type: 'tool/call', data: { turn: 3, callId: id, name: tool, arguments: JSON.stringify(args) } });
const result = (n, id, value) => ({ seq: n, type: 'tool/result', data: { turn: 3, message: { role: 'tool', source:{kind:'tool',callId:id}, toolCallId: id,
  content: [{ type: 'text', text: JSON.stringify(value) }] } } });

test('reuses the original native handoff for the same task and error and adds only new observed evidence', () => {
  const events = [call(1, 'a', 'task_status'), result(2, 'a', status('taskA','opA')),
    call(3, 'h1', name, args)];
  const session = actor(events);
  const run = callId => maintenanceHandoff(args, { callId, agent: { session } });
  const first = run('h1');
  assert.equal(first.status, 'GENERATED');
  assert.equal(first.external_delivery, 'NOT_SENT');
  assert.equal(first.acknowledgement, 'NOT_ACKNOWLEDGED');
  assert.equal(first.diagnostic.task_id, 'taskA');
  assert.equal(first.diagnostic.operation_id, 'opA');
  assert.deepEqual(first.diagnostic.error_codes, ['COLLECTION_STOPPED']);
  assert.deepEqual(first.diagnostic.evidence.map(e => e.seq), [2]);
  assert.doesNotMatch(JSON.stringify(first.diagnostic), /should-not-leak|summary|A local task/);
  events.push(result(4, 'h1', first), call(5, 'h2', name, args));
  const same = run('h2');
  assert.equal(same.handoff_id, first.handoff_id);
  assert.equal(same.diagnostic_action, 'REUSED');
  assert.deepEqual(same.diagnostic.evidence, []);
  events.push(result(6, 'h2', same), call(7, 'b', 'task_status'),
    result(8, 'b', status('taskA','opA','new-attempt')), call(9, 'h3', name, args));
  const next = run('h3');
  assert.equal(next.handoff_id, first.handoff_id);
  assert.equal(next.diagnostic_action, 'EVIDENCE_APPENDED');
  assert.deepEqual(next.diagnostic.evidence.map(e => e.seq), [8]);
  assert.equal(next.external_delivery, 'NOT_SENT');
  events.push(result(10,'h3',next), call(11,'c','task_status'),
    result(12,'c',status('taskB','opB')),call(13,'h4',name,args));
  assert.notEqual(run('h4').handoff_id, first.handoff_id);
  assert.equal(maintenanceHandoff({summary:'Authorization: secret'}, {callId:'h4',agent:{session}}).status,'REJECTED');
});

test('maintenance refusal only guides the employee to report a locally saved receipt', () => {
  const code = 'EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED';
  const result = normalizeToolResult({ tool: 'baishang_local_exec', result: {
    isError: true, text: code, error: { info: { code } },
  } });
  const { error } = JSON.parse(result.text);
  assert.equal(error.code, code);
  assert.match(error.hint, /维护回执已在本地保存，可查看或导出/u);
  assert.doesNotMatch(error.hint, /已交接|已发送|已签收|已部署/u);
});

test('the v2 native maintenance diagnostic exports only its local receipt states', () => {
  const events = [call(1, 'h1', name, args)];
  const session = actor(events);
  const receipt = maintenanceHandoff(args, { callId: 'h1', agent: { session } });
  const read = value => summarizeEvents([...events, result(2, 'h1', value)])[1].handoff;
  const original = read(receipt);
  assert.equal(original.id, receipt.handoff_id);
  assert.equal(original.externalDelivery, 'NOT_SENT');
  assert.equal(original.acknowledgement, 'NOT_ACKNOWLEDGED');
  assert.equal(original.deployment, 'NOT_APPLIED');
  const asserted = read({ ...receipt, external_delivery: 'SENT', acknowledgement: 'ACKNOWLEDGED', deployment: 'APPLIED' });
  assert.equal(asserted.id, original.id);
  assert.equal(asserted.externalDelivery, 'UNKNOWN');
  assert.equal(asserted.acknowledgement, 'UNKNOWN');
  assert.equal(asserted.deployment, 'UNKNOWN');
});
