import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-atomic-write') return { url: new URL('../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { apply } = await import('../../app/agent-host/lib/index.mjs');
const { createTaskRecords, renderSummary } = await import('../../app/agent-host/lib/task-record.mjs');
const { sessionHandle } = await import('../../app/agent-host/lib/telemetry.mjs');

test('F14 actual Host runtime context labels unfinished records as history for unrelated current human messages', t => {
  const root = mkdtempSync(join(tmpdir(), 'g2-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const session = { id: 'original-session', events: [] }, sid = sessionHandle(session.id);
  const records = createTaskRecords({ userDataRoot: root }), record = records.get(sid);
  record.identity = { taskId: 'original-task', sessionId: session.id, workId: 'original-work' };
  record.pipelines.original = { id: 'original', kind: 'seedance', status: 'UNKNOWN', stage: 'SUBMISSION_UNCERTAIN', data: { taskId: 'original-task', claim: 'original-claim' } };
  record.ark['original-job.json'] = { state: 'UNKNOWN', providerTaskId: 'original-provider-task' };
  records.save(sid, record);
  const path = join(root, 'agent-host/task-records', sid + '.json'), before = readFileSync(path);
  const contexts = [], handlers = [], calls = [];
  apply({ get: () => null, on: (...args) => { handlers.push(args); return () => {}; },
    systemPrompt: { context: entry => contexts.push(entry) }, tools: { execute: request => { calls.push(request); throw Error('unexpected dispatch'); } } },
    { userData: root, telemetry: { enabled: false }, pipelines: 'off' });
  const context = contexts.find(x => x.name === 'huizuo:current-task');
  assert.equal(typeof context?.text, 'function');
  for (const message of ['你好', '今天星期几？']) {
    session.events.push({ type: 'user/message', data: { text: message } });
    const text = context.text({ agent: { session }, messages: [{ role: 'user', content: message }] });
    assert.match(text, /历史任务证据/);
    assert.match(text, /不是当前指令/);
    assert.match(text, /当前人类请求/);
    assert.match(text, /明确继续原任务/);
    assert.doesNotMatch(text, /压缩或重启后以此为准|沿原任务继续，不新建任务/);
    assert.match(text, /original-task/);
    assert.match(text, /UNKNOWN/);
    assert.deepEqual(readFileSync(path), before);
    assert.equal(calls.length, 0);
  }
  // The boundary must remain visible even when the existing bounded summary truncates.
  const long = structuredClone(record);
  long.versions = [{ version: 1, video: 'x'.repeat(1200) }];
  const text = renderSummary(long);
  assert.ok(text.length <= 700);
  assert.match(text, /^历史任务证据/);
  assert.match(text, /不是当前指令/);
  assert.match(text, /明确继续原任务/);
});
