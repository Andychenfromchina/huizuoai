// Same-task rule (owner decision, 28 Oct 2026): unit tests of app/agent-host/lib/same-task.mjs.
// The shapes come from the real R1–R50 refusals (float boundary R49, undefined vs absent R22, migrated attempt R47/R48,
// plain continuation, owner change, posting/money strictness).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalIdentity, sameIdentity, identityDigest, compareTask, decide, decideNewRequest, continuationIntent,
  pipelineLineage, createSameTaskJournal, STRICT_SCOPES } from '../../app/agent-host/lib/same-task.mjs';

test('identity form: float noise, absent vs undefined vs null, key order and -0 are the same fact', () => {
  assert.equal(sameIdentity(16.279999999999998, 16.28), true);                        // R49
  assert.equal(sameIdentity({ start: 540.36, end: 559.6999999999999 }, { end: 559.7, start: 540.36 }), true);
  assert.equal(sameIdentity({ a: 1, transcripts: undefined }, { a: 1 }), true);       // R22
  assert.equal(sameIdentity({ a: 1, wav: null }, { a: 1 }), true);
  assert.equal(sameIdentity(-0, 0), true);
  assert.equal(sameIdentity('é', 'é'), true);
  assert.equal(sameIdentity(16.28, 16.281), false);
  assert.equal(sameIdentity('a'.repeat(64), 'b'.repeat(64)), false);
  assert.equal(identityDigest({ b: 1, a: [1, 2] }), identityDigest({ a: [1, 2], b: 1 }));
  assert.deepEqual(canonicalIdentity([1, undefined, 2]), [1, null, 2]);
});

const base = { owner: 'owner-1', request: 'human-1', source: 'a'.repeat(64), lineage: ['op-1', 'op-1-migrated'] };
test('compareTask: only owner, request, source and history decide; other fields are repairable', () => {
  const same = compareTask({ ...base, buildId: 'b87', attemptSeq: 779, manifest: 'x' }, { ...base, lineage: ['op-1-migrated'], buildId: 'b88', attemptSeq: 1, manifest: 'y' });
  assert.equal(same.same, true); assert.deepEqual(same.repaired, ['attemptSeq', 'buildId', 'manifest']);
  assert.deepEqual(compareTask(base, { ...base, owner: 'owner-2' }).mismatches, ['owner']);
  assert.deepEqual(compareTask(base, { ...base, source: 'b'.repeat(64) }).mismatches, ['source']);
  assert.deepEqual(compareTask(base, { ...base, lineage: ['op-9'] }).mismatches, ['lineage']);
});

test('decide: strict for money, posting and ownership; repair everything else of the same task', () => {
  const repaired = { ...base, buildId: 'b88' };
  assert.equal(decide({ recorded: base, current: repaired, intent: 'continue' }).action, 'CONTINUE');
  assert.equal(decide({ recorded: base, current: repaired, intent: 'continue' }).reason, 'REPAIRED');
  for (const scope of STRICT_SCOPES) assert.equal(decide({ scope, recorded: base, current: repaired }).action, 'REFUSE', scope);
  assert.equal(decide({ scope: 'money', recorded: base, current: base }).action, 'CONTINUE');
  assert.equal(decide({ recorded: base, current: { ...base, owner: 'other' } }).reason, 'OWNER_CHANGED');
  assert.equal(decide({ recorded: base, current: { ...base, source: 'c'.repeat(64) } }).action, 'REFUSE');
  assert.equal(decide({ recorded: base, current: { ...base, source: 'c'.repeat(64) }, intent: 'new' }).action, 'NEW_TASK');
  assert.equal(decide({ recorded: base, current: { ...base, request: 'human-2' }, intent: 'new' }).action, 'NEW_TASK');
  assert.equal(decide({ recorded: base, current: { ...base, lineage: ['op-x'] } }).action, 'REFUSE');
  assert.equal(decide({ recorded: base, current: { ...base, owner: 'other' }, intent: 'read' }).action, 'REFUSE');
});

test('continuation intent: the member’s plain words continue; another task or another id does not', () => {
  const ids = { operationId: 'op-1', operationIds: ['op-1-migrated'], attemptIds: ['att-1', 'att-2'] };
  for (const text of ['继续', '继续。', '请继续', '好的，继续', '继续剪辑', '继续原剪辑任务', '接着做', '重试一次', 'continue',
    '继续原剪辑任务。operationId op-1 attemptId att-2', '继续原剪辑任务。operationId op-1-migrated attemptId att-1，复用原帧'])
    assert.equal(continuationIntent(text, ids), true, text);
  for (const text of ['另一个新任务', '你好', '剪辑文件夹20260806的视频', '帮我生成一个新视频', '',
    '继续原剪辑任务。operationId op-9 attemptId att-1', '继续原剪辑任务。operationId op-1 attemptId att-1-other'])
    assert.equal(continuationIntent(text, ids), false, text);
});

test('step 0 (owner, 29 Oct): a hold, a read-only ask, a question or another source after 「继续」 is not a continuation', () => {
  const ids = { operationId: 'op-1', operationIds: [], attemptIds: ['att-1'] };
  for (const text of ['继续但先别执行', '继续，但先别执行', '继续，先别执行', '继续，等一下再说', '重试，不过先等我确认', '继续但不要生成',
    '继续只查看', '继续查看进度', '继续看看结果', '接着看一下状态', '继续吗', '继续吗？', '继续？', '继续?',
    '继续剪辑其他目录', '继续剪辑 /materials/其他目录', '继续剪辑文件夹20260807', '继续剪辑另一个文件夹', '接着做别的', '继续换个素材',
    '先别继续', '不要继续', 'continue later', 'continue? not yet', 'continue with another folder'])
    assert.equal(continuationIntent(text, ids), false, text);
  for (const text of ['继续', '继续吧', '好的，继续原剪辑任务', '请继续剪辑', '接着做完', '重试一次', '继续剪辑！', 'OK, continue', 'please resume the task',
    '继续原剪辑任务。保持 operationId op-1、attemptId att-1，复用原帧，不新建任务或发布。'])
    assert.equal(continuationIntent(text, ids), true, text);
});

test('pipeline lineage collects the recorded operation history only', () => {
  const p = { data: { selectionContext: { operationId: 'op-1', attemptId: 'att-1' },
    selectionContinuation: { operationId: 'op-1', attemptId: 'att-1', previousPreparation: { operationId: 'op-0', attemptId: 'att-0' } } },
    steps: [{ operationId: 'op-1', attemptId: 'att-2' }, { stage: 'read' }] };
  const l = pipelineLineage(p);
  assert.deepEqual([...l.operationIds].sort(), ['op-0', 'op-1']); assert.deepEqual([...l.attemptIds].sort(), ['att-0', 'att-1', 'att-2']);
});

test('a new request on an older pipeline: report, wait or start its own task; never post from the old one', () => {
  assert.equal(decideNewRequest({ status: 'DONE', data: { video: '/v.mp4' } }), 'REPORT_EXISTING');
  assert.equal(decideNewRequest({ status: 'DONE', data: { video: '/v.mp4' } }, { platformsRequested: true }), 'NEW_TASK');
  assert.equal(decideNewRequest({ status: 'RUNNING', data: {} }), 'WAIT_ORIGINAL');
  assert.equal(decideNewRequest({ status: 'NEEDS_ATTENTION', data: {} }), 'WAIT_ORIGINAL');
  assert.equal(decideNewRequest({ status: 'SUPERSEDED', data: {} }), 'WAIT_ORIGINAL');
});

test('repair journal is content-free, 0600 and bounded', t => {
  const dir = mkdtempSync(join(tmpdir(), 'same-task-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const j = createSameTaskJournal({ userDataRoot: dir });
  assert.equal(j.record({ site: 'produce_video.continue', action: 'CONTINUE', reason: 'SAME_TASK', session: 'a1b2c3d4e5f60718',
    pipeline: 'produce:abc', operationId: 'op-1', mismatches: [], repaired: ['buildId'] }), true);
  j.record({ site: '继续 ' + ['', 'Us' + 'ers', 'andy', 'x.mp4'].join('/'), action: 'CONTINUE', reason: 'please remember my password hunter2' });
  const rows = j.read();
  assert.equal(rows.length, 2); assert.equal(rows[0].operationId, 'op-1'); assert.deepEqual(rows[0].repaired, ['buildId']);
  assert.equal(rows[1].site, null); assert.equal(rows[1].reason, null);
  const text = readFileSync(j.file, 'utf8'); assert.doesNotMatch(text, /Users|password|hunter2|继续/u);
  assert.equal(statSync(j.file).mode & 0o777, 0o600);
  assert.equal(createSameTaskJournal({}).record({ site: 'x' }), false);
});

test('Build89: continuation requires the exact original request and cannot infer execution from an unknown state',()=>{
 assert.equal(decide({recorded:base,current:{...base,request:'human-other'},intent:'continue'}).action,'REFUSE');
 for(const status of ['UNKNOWN','NEEDS_ATTENTION','STOPPED','SUPERSEDED','UNRECOGNIZED'])
  assert.equal(decideNewRequest({status,data:{}}),'WAIT_ORIGINAL',status);
});

test('Build89 T6 F04: multi-source lineage includes each original nested selection attempt',()=>{
 const p={data:{multiSource:{planOperationId:'plan-original',clips:[{operationId:'clip-original',selection:{attemptId:'attempt-original'}}]}}};
 const lineage=pipelineLineage(p);
 assert.deepEqual(lineage.operationIds,['plan-original','clip-original']);assert.deepEqual(lineage.attemptIds,['attempt-original']);
 assert.equal(continuationIntent('继续 attemptId attempt-original',lineage),true);
 assert.equal(continuationIntent('继续 attemptId another-attempt',lineage),false);
});
