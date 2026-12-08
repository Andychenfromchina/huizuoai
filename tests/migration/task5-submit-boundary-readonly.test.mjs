// Task 5 F07/F08: once a platform's original operation reached the submit boundary, every continuation —
// a repeated 继续, a repeated card click, a cold open or an old client's generic continue — is answered from
// the stored record and reads the original operation only. No file selection, upload or submit is added.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './douyin-owned-first-covers.test.mjs';
import { nextFor } from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';

// The original operation's durable record is moved to the state its own submit boundary leaves behind.
async function submittedBoundary(t) {
  const f = await fixture(t);
  const receipt = JSON.parse(await readFile(f.originalPath, 'utf8'));
  const taskId = receipt.task_child.root_id;
  const recordPath = join(f.h.userData, 'publish-task-state', taskId, 'douyin.json');
  const record = JSON.parse(await readFile(recordPath, 'utf8'));
  const at = new Date().toISOString();
  await writeFile(recordPath, JSON.stringify({ ...record, state: 'UNKNOWN_AFTER_SUBMIT', submit_actions: 1, publication: 'UNKNOWN',
    revision: record.revision + 1, updated_at: at,
    history: [...(record.history ?? []), { from: record.state, to: 'UNKNOWN_AFTER_SUBMIT', at, reason: 'SUBMIT_ERROR' }] }));
  return { ...f, taskId, recordPath };
}
const budgets = f => ({ upload: f.counts.upload, submit: f.counts.submit, resume: f.counts.resume, covers: f.counts.coverFiles.length });

test('the next step of a platform that may have submitted is the read-only lookup, never RESUME', () => {
  for (const state of ['SUBMIT_CLICKED', 'UNKNOWN_AFTER_SUBMIT']) assert.equal(nextFor(state), 'STATUS_READ_ONLY', state);
  for (const state of ['SUBMITTED', 'VERIFIED']) assert.equal(nextFor(state), 'NONE', state);
  assert.equal(nextFor('READ_UNCERTAIN'), 'CONTINUE');
  assert.equal(nextFor('PREFLIGHT', { card: true }), 'CONFIRM_CARD');
  assert.equal(nextFor('FAILED_NO_WRITE'), 'NEW_CARD');
  assert.equal(nextFor('FILE_SELECTED', { stuck: true }), 'NEEDS_SUPPORT');
});

test('a repeated card click after the submit boundary reads the original operation and spends no budget', async t => {
  const f = await submittedBoundary(t);
  const before = budgets(f);
  f.h.human('确认发布');
  const result = await f.call(f.resume.name, { platform: 'douyin', intentId: f.intentId, confirmationId: f.continuation.confirmationId });
  assert.equal(result.status, 'ALREADY_SUBMITTED', JSON.stringify(result));
  assert.equal(result.external_writes_performed, false);
  assert.equal(result.upload_attempted, false);
  assert.equal(result.submit_attempted, false);
  assert.deepEqual(result.prior_tasks, [{ platform: 'douyin', task_id: f.taskId, state: 'UNKNOWN_AFTER_SUBMIT' }]);
  assert.equal(result.publish_task.platforms.douyin.next, 'STATUS_READ_ONLY');
  assert.equal(result.publish_task.platforms.douyin.may_have_submitted, true);
  assert.deepEqual(budgets(f), before);
  assert.deepEqual(await readFile(f.originalPath), f.originalBytes);
});

test('an old client generic continue and a cold open after the submit boundary stay read only', async t => {
  const f = await submittedBoundary(t);
  const before = budgets(f);
  const generic = await f.call(f.resume.name, { platform: 'douyin', intentId: f.intentId });
  assert.equal(generic.status, 'ALREADY_SUBMITTED', JSON.stringify(generic));
  const cold = await f.call(f.resume.name, { platform: 'douyin', intentId: f.intentId, confirmationId: f.continuation.confirmationId });
  assert.equal(cold.status, 'ALREADY_SUBMITTED', JSON.stringify(cold));
  assert.deepEqual(budgets(f), before);
});

test('concurrent cold reopens after the submit boundary all stay read only', async t => {
  const f = await submittedBoundary(t);
  const before = budgets(f);
  f.h.human('确认发布');
  const results = await Promise.all([
    f.call(f.resume.name, { platform: 'douyin', intentId: f.intentId, confirmationId: f.continuation.confirmationId }),
    f.call(f.resume.name, { platform: 'douyin', intentId: f.intentId }),
    f.call(f.resume.name, { platform: 'douyin', intentId: f.intentId, confirmationId: f.continuation.confirmationId }),
  ]);
  for (const result of results) {
    assert.equal(result.status, 'ALREADY_SUBMITTED', JSON.stringify(result));
    assert.equal(result.external_writes_performed, false);
    assert.equal(result.upload_attempted, false);
    assert.equal(result.submit_attempted, false);
    assert.equal(result.publish_task.platforms.douyin.next, 'STATUS_READ_ONLY');
  }
  assert.deepEqual(budgets(f), before, 'file selection, upload, submit and resume budgets stay unchanged');
  assert.deepEqual(await readFile(f.originalPath), f.originalBytes);
});

test('a second process cold-reopens the submit boundary with an ordinary read and spends nothing', async t => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const f = await submittedBoundary(t);
  // One ordinary status read in this process first, so the record carries what a cold reader needs.
  await f.call('task_status', { platforms: ['douyin'], refresh: true });
  const recordPath = join(f.h.userData, 'publish-task-state', f.taskId, 'douyin.json');
  const before = { record: await readFile(recordPath), budgets: budgets(f) };
  const childProgram = `
    import { loadHost, createWorld, createHost, SESSION } from './helpers/pipeline-fake-host.mjs';
    import { fileURLToPath } from 'node:url';
    import { readFileSync } from 'node:fs';
    import { join } from 'node:path';
    const [userData, taskId] = process.argv.slice(2);
    const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
    const h = createHost(mod, createWorld(), { workspace: '/host-workspace', userData });
    h.ctx.sessions.get(SESSION).header.cwd = '/materials';
    const persisted = JSON.parse(readFileSync(join(userData, 'publish-task-state', taskId, 'douyin.json'), 'utf8'));
    const calls = [];
    h.ctx.tools.execute = input => { calls.push(...(input.calls ?? [input]).map(x => x.name)); throw Error('offline test intercept'); };
    const status = await h.call('task_status', {});
    console.log(JSON.stringify({ pid: process.pid, persisted: { state: persisted.state, file_selections: persisted.file_selections ?? null,
      submit_actions: persisted.submit_actions ?? null }, calls, hasTask: !!status.task }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-', f.h.userData, f.taskId],
    { input: childProgram, encoding: 'utf8', cwd: fileURLToPath(new URL('.', import.meta.url)) });
  assert.equal(child.status, 0, child.stderr);
  const read = JSON.parse(child.stdout.trim());
  assert.notEqual(read.pid, process.pid);
  assert.equal(read.persisted.state, 'UNKNOWN_AFTER_SUBMIT', 'the persisted record keeps the submit boundary');
  // A bare cold read may still ask the editing Host, read only, whether a work exists when the record binds no
  // manifest path; it never calls a platform tool and never selects, uploads or submits.
  assert.deepEqual(read.calls.filter(name => name.startsWith('platform_publish')), [],
    'an ordinary cold read calls no platform tool: ' + JSON.stringify(read.calls));
  assert.ok(read.hasTask);
  assert.deepEqual(await readFile(recordPath), before.record, 'the persisted record is untouched');
  assert.deepEqual(budgets(f), before.budgets, 'file selection, upload, submit and resume budgets stay unchanged');
});
