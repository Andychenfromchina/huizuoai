import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const lib = process.env.VIDEO_WIRE_LIB;
async function load(name) {
  if (!lib) return import(`../../core/packages/settings/video-settings/lib/${name}`);
  // Test saved App candidates with the same installed dependency, without a new profile or Host.
  const require = createRequire(process.env.VIDEO_WIRE_DEPENDENCY_BASE ?? new URL('../../core/packages/settings/video-settings/lib/typert.host.js', import.meta.url));
  const code = (await readFile(`${lib}/${name}`, 'utf8')).replace("from 'zod'", `from '${pathToFileURL(require.resolve('zod'))}'`);
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
const host = await load('typert.host.js');
const remote = await load('typert.remote-client.js');
const descriptors = [host.TYPERT.invocations, remote.default.descriptors];
const request = { action: 'listOriginalRecovery', ownerEpoch: 'epoch', sessionId: 'session-original' };
const task = { sessionId: request.sessionId, taskId: 'task-original' };
const source = { status: 'available', reason: null };
const base = { ok: true, ownerKey: 'a'.repeat(64), ownerEpoch: 'epoch' };
const list = { ...base, action: request.action, sessionId: task.sessionId, source,
  items: [{ task, operationId: 'operation-original', sourceSha256: 'b'.repeat(64), status: 'FAILED', attemptId: 'attempt-original', workId: null, canRecover: false }],
  works: [{ workId: 'work-original', displayId: '20260808', task, versions: [{ version: 1, status: 'FAILED', operationId: 'operation-original' }] }], reason: null };
const inspect = { ...base, action: 'inspectOriginalRecovery', source, recovery: {
  postprocess: null, task, operationId: 'operation-original', sourceSha256: 'b'.repeat(64), attemptId: 'attempt-original',
  canRecover: false, reason: 'ORIGINAL_PROCESS_NOT_SETTLED', state: 'UNKNOWN', delivered: false,
  workId: null, resultVersion: null, observation: 'c'.repeat(64),
  history: [{ attemptId: 'attempt-original', status: 'FAILED', code: 'ASR_FAILED' }], previousRecovery: null,
} };

test('both native faces accept exact read-only original lookup and inspection requests', () => {
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').parameters[0].codec.create();
    for (const value of [request, { ...request, action: 'inspectOriginalRecovery', taskId: task.taskId, operationId: 'operation-original' }]) {
      assert.deepEqual(codec.parse(value), value);
    }
    for (const value of [{ ...request, sessionId: '' }, { ...request, privatePath: '/private' },
      { ...request, action: 'inspectOriginalRecovery' }, { ...request, action: 'recoverOriginalRecovery' },
      { ...request, action: 'retryPostprocess' }, { ...request, expectedObservation: 'c'.repeat(64) }]) {
      assert.equal(codec.safeParse(value).success, false, JSON.stringify(value));
    }
  }
});

test('both native faces preserve original bindings, blocked reasons, and committed result locators', () => {
  const delivered = structuredClone(inspect);
  Object.assign(delivered.recovery, { state: 'COMPLETED', delivered: true, workId: 'work-original', resultVersion: 1, reason: 'ORIGINAL_RESULT_AVAILABLE' });
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').result.create();
    for (const value of [list, inspect, delivered, { ...list, items: [], works: [], reason: 'ORIGINAL_PREPARATION_UNAVAILABLE' }]) {
      assert.deepEqual(codec.parse(value), value);
    }
    for (const mutate of [v => v.recovery.observation = 'not-a-hash', v => v.recovery.privatePath = '/private',
      v => v.recovery.task.sessionId = '', v => v.recovery.resultVersion = 1.5,
      v => v.recovery.delivered = true]) {
      const value = structuredClone(inspect); mutate(value);
      assert.equal(codec.safeParse(value).success, false);
    }
    const invalid = structuredClone(list); invalid.items[0].canRecover = true;
    assert.equal(codec.safeParse(invalid).success, false, 'list observations never authorize recovery');
  }
});

test('read-only original lookup errors cross the native boundary with their original code', () => {
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').result.create();
    for (const action of ['listOriginalRecovery', 'inspectOriginalRecovery']) {
      const value = { ok: false, action, error: { code: 'SESSION_NOT_OWNED', message: '原会话不可读取', retryable: false } };
      assert.deepEqual(codec.parse(value), value);
    }
  }
});
