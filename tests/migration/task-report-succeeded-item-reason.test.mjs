// A succeeded task-report item carries no current failure reason. Earlier failures of the same pipeline stay in the
// run journal's failureReasons and on the pipeline record; the report only stops presenting them as current.
// The first case replays the task report recorded in session-c11e4c99 (seq 216): the edit had succeeded while its
// item still showed the repaired DIALOGUE_PLAN_INVALID, and the Douyin submission was UNKNOWN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
// Same resolution as tests/migration/helpers/pipeline-fake-host.mjs and host-pipelines.test.mjs: the candidate tree keeps
// packages/ and vendor/ at its root, and atomic-write resolves to its built lib/types output.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../packages/util/atomic-write/lib/types/index.js', import.meta.url).href, shortCircuit: true };
  return next(specifier.replace('core/packages/', 'packages/').replace('core/vendor/', 'vendor/'), context);
} });
const { taskExecutionReport } = await import('../../app/agent-host/lib/task-record.mjs');

const SESSION = 'session-c11e4c99-3bf6-4957-bdb7-5dd7aa9647b4';
const TASK = { sessionId: SESSION, taskId: 'local-0de04c01de378801cb4ddad6' };
const WORK = '1a9fb075-1001-4d80-ac76-965cde99ad15';
const EDIT = 'produce:65b27c215975';
const PUBLISH = 'publish:d66da45f7ecd';

function originalRecord() {
  return { pipelines: {
    [EDIT]: { id: EDIT, kind: 'produce', status: 'DONE', steps: [],
      data: { workId: WORK, version: 1, video: '/work/editing/edited-final.mp4', lastError: { code: 'DIALOGUE_PLAN_INVALID' } } },
    [PUBLISH]: { id: PUBLISH, kind: 'publish', status: 'RUNNING', steps: [],
      data: { workId: WORK, version: 1, dependsOn: [EDIT], platforms: {
        douyin: { state: 'UNKNOWN_AFTER_SUBMIT', intentId: 'e7079c4080e5338bb86e1998c8137fd7dcd890e926e615513e05291664db838a', error: { code: 'PUBLISH_OUTCOME_UNKNOWN' } },
        wechat_channels: { state: 'RUNNING', intentId: '98baf15c78658f2fc556939a20b2b0f65925e0c12a9ddabe0e24807cba150054' },
        kuaishou: { state: 'RUNNING', intentId: '311c24402dee8f9e313618bced8579488f223fe42568c7af4b1aeb305e3aa3db' } } } },
  } };
}
const report = rec => taskExecutionReport(rec, { task: TASK, pipelineIds: Object.keys(rec.pipelines), includeRun: false });
const find = (r, id) => r.items.find(item => item.id === id);

test('original report: the succeeded edit no longer shows the repaired proofreading error as current', () => {
  const rec = originalRecord(), before = structuredClone(rec);
  const r = report(rec);
  assert.equal(r.status, 'PARTIAL');
  assert.deepEqual([find(r, EDIT).state, find(r, EDIT).reasonCode], ['SUCCEEDED', null]);
  assert.deepEqual([find(r, EDIT).workId, find(r, EDIT).version], [WORK, 1]);
  // The read does not rewrite the record: the pipeline keeps the error it recorded.
  assert.deepEqual(rec, before);
  assert.equal(rec.pipelines[EDIT].data.lastError.code, 'DIALOGUE_PLAN_INVALID');
});

test('original report: the UNKNOWN Douyin submission keeps its state and reason', () => {
  const r = report(originalRecord());
  assert.deepEqual([find(r, PUBLISH + ':douyin').state, find(r, PUBLISH + ':douyin').reasonCode], ['UNKNOWN', 'PUBLISH_OUTCOME_UNKNOWN']);
  assert.deepEqual([find(r, PUBLISH + ':wechat_channels').state, find(r, PUBLISH + ':wechat_channels').reasonCode], ['RUNNING', null]);
  assert.deepEqual([find(r, PUBLISH + ':kuaishou').state, find(r, PUBLISH + ':kuaishou').reasonCode], ['RUNNING', null]);
});

test('a failed edit still reports its reason', () => {
  const rec = originalRecord();
  rec.pipelines[EDIT].status = 'NEEDS_ATTENTION';
  const r = report(rec);
  assert.deepEqual([find(r, EDIT).state, find(r, EDIT).reasonCode], ['FAILED', 'DIALOGUE_PLAN_INVALID']);
});

test('an edit whose recorded error is an unknown outcome stays UNKNOWN with that reason', () => {
  const rec = originalRecord();
  rec.pipelines[EDIT].data.lastError = { code: 'RENDER_COMMIT_UNKNOWN' };
  const r = report(rec);
  assert.deepEqual([find(r, EDIT).state, find(r, EDIT).reasonCode], ['UNKNOWN', 'RENDER_COMMIT_UNKNOWN']);
});

test('a verified platform row and a delivered generation source drop an earlier error; a failed row keeps its own', () => {
  const rec = originalRecord();
  rec.pipelines[PUBLISH].data.platforms.kuaishou = { state: 'PUBLISHED_VERIFIED', intentId: 'k', error: { code: 'KUAISHOU_MANAGEMENT_LIST_READ_FAILED' } };
  rec.pipelines[PUBLISH].data.platforms.wechat_channels = { state: 'FAILED', intentId: 'w', error: { code: 'DIALOG_NOT_UNIQUE' } };
  rec.pipelines['seedance:1'] = { id: 'seedance:1', kind: 'seedance', status: 'RUNNING', steps: [],
    data: { video: '/work/generated/source.mp4', version: 'V1', lastError: { code: 'UNTRUSTED_MEDIA_DESTINATION' },
      postprocess: { state: 'POSTPROCESS_FAILED', error: { code: 'RENDER_TIMEOUT' }, sourceVersion: 1 } } };
  const r = report(rec);
  assert.deepEqual([find(r, PUBLISH + ':kuaishou').state, find(r, PUBLISH + ':kuaishou').reasonCode], ['SUCCEEDED', null]);
  assert.deepEqual([find(r, PUBLISH + ':wechat_channels').state, find(r, PUBLISH + ':wechat_channels').reasonCode], ['FAILED', 'DIALOG_NOT_UNIQUE']);
  assert.deepEqual([find(r, 'seedance:1').state, find(r, 'seedance:1').reasonCode], ['SUCCEEDED', null]);
  assert.deepEqual([find(r, 'seedance:1:postprocess').state, find(r, 'seedance:1:postprocess').reasonCode], ['FAILED', 'RENDER_TIMEOUT']);
});
