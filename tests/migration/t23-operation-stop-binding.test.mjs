// Operation-scoped stop evidence: the Host control and the App binding that exposes it.
// The methods are evaluated from their real module sources; only the surrounding services are fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';

const pipelineSource = readFileSync(new URL('../../app/agent-host/lib/pipelines.mjs', import.meta.url), 'utf8');
const settingsSource = readFileSync(new URL('../../app/video-settings.mjs', import.meta.url), 'utf8');

const settingsHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const accountOwner = { memberId: 'member-a', platformOrigin: 'https://member.invalid' };
const ownerKey = settingsHash(accountOwner);
const B1 = '2026-12-05T08:03:22.486Z', B2 = '2026-12-05T08:12:45.233Z';

function record({ v2Stop = B2, v2Status = 'STOPPED', v2EndedAt = null, secondRun = false, v1TaskId = 'task-a' } = {}) {
  const stop = at => ({ requestedAt: at, localBarrierAt: at, remoteAccepted: false });
  const runs = {
    'run-v1': { id: 'run-v1', ownerKey, sessionId: 'session-a', sessionHandle: 'handle-a',
      result: { status: 'STOPPED', stop: stop(B1) },
      steps: [{ pipelineId: 'produce:v1', callId: 'call-1', operationId: 'op-v1', stage: 'render', tool: 'video_settings_render',
        state: 'DONE', startedAt: '2026-12-05T07:41:13.114Z', endedAt: '2026-12-05T07:58:56.225Z' }] },
    'run-v2': { id: 'run-v2', ownerKey, sessionId: 'session-a', sessionHandle: 'handle-a',
      result: { status: v2Status, stop: v2Status === 'STOPPED' ? stop(v2Stop) : null },
      steps: [{ pipelineId: 'produce:v2', callId: 'call-2', operationId: 'op-v2', stage: 'render', tool: 'video_settings_render',
        state: 'STARTED', startedAt: '2026-12-05T08:08:45.234Z', endedAt: v2EndedAt }] },
  };
  if (secondRun) runs['run-v2b'] = { ...runs['run-v2'], id: 'run-v2b' };
  return {
    session: 'handle-a',
    pipelines: {
      'produce:v1': { kind: 'produce', status: 'DONE', data: { task: { sessionId: 'session-a', taskId: v1TaskId }, workId: 'work', version: 1, stop: stop(B1) } },
      'produce:v2': { kind: 'produce', status: 'RUNNING', data: { task: { sessionId: 'session-a', taskId: 'task-a' }, ...(v2Stop ? { stop: stop(v2Stop) } : {}) } },
    },
    taskRuns: runs,
  };
}

function hostMethod({ rec = record(), live = true, headerOwner = accountOwner, ownerPresent = true } = {}) {
  const start = pipelineSource.indexOf('    readOperationStop(target, observed) {');
  const end = pipelineSource.indexOf('\n    },\n    publicationReceipts(', start);
  assert.ok(start >= 0 && end > start, 'the Host control must expose readOperationStop');
  const header = { id: 'session-a', cwd: '/ws', accountOwner: headerOwner };
  const env = {
    currentOwner: () => (ownerPresent ? { accountOwner, assertCurrent() {} } : null),
    settingsHash, config: { workspace: '/ws' },
    ctx: { sessions: { get: id => (live && id === 'session-a' ? { header } : undefined) } },
    records: new Map([['handle-session-a', rec]]),
    sidOf: ({ session }) => 'handle-' + session.id,
  };
  const body = (pipelineSource.slice(start, end) + '\n    }').replace(/^    readOperationStop/, 'function readOperationStop');
  const read = vm.runInNewContext(body + ';readOperationStop', env);
  return { read, header, rec };
}

test('the Host reports a stop only for the operation whose own step was open at its own barrier', async t => {
  const { read, rec } = hostMethod();
  const before = JSON.stringify(rec);
  const evidence = read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' });
  assert.equal(evidence.runId, 'run-v2');
  assert.equal(evidence.status, 'STOPPED');
  assert.equal(evidence.stop.localBarrierAt, B2);
  assert.equal(evidence.stop.remoteAccepted, false);
  assert.deepEqual(JSON.parse(JSON.stringify(evidence.steps.map(step => step.operationId))), ['op-v2']);
  assert.equal(evidence.steps[0].state, 'STARTED');
  assert.equal(JSON.stringify(rec), before, 'the query must not write to the record');

  await t.test('another operation of the same stopped run and session', () => {
    assert.equal(read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v1' }), null,
      'a step that ended before the barrier was not stopped by it');
  });
  await t.test('an unknown operation', () => {
    assert.equal(read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-other' }), null);
  });
  await t.test('another task', () => {
    assert.equal(read({ sessionId: 'session-a', taskId: 'task-b', operationId: 'op-v2' }), null);
  });
  await t.test('another session', () => {
    assert.equal(read({ sessionId: 'session-b', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
  await t.test('a pipeline without its own stop barrier', () => {
    assert.equal(hostMethod({ rec: record({ v2Stop: null }) }).read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
  await t.test('a run that was not stopped', () => {
    assert.equal(hostMethod({ rec: record({ v2Status: 'PARTIAL' }) }).read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
  await t.test('a step that ended before the barrier', () => {
    assert.equal(hostMethod({ rec: record({ v2EndedAt: '2026-12-05T08:09:00.000Z' }) }).read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
  await t.test('two stopped runs for the same operation', () => {
    assert.equal(hostMethod({ rec: record({ secondRun: true }) }).read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
  await t.test('a foreign owner', () => {
    assert.equal(hostMethod({ headerOwner: { memberId: 'member-b', platformOrigin: 'https://member.invalid' } })
      .read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
  await t.test('no owner', () => {
    assert.equal(hostMethod({ ownerPresent: false }).read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null);
  });
});

test('a stored session is read through its observed header and workspace only', async t => {
  const { read, header } = hostMethod({ live: false });
  assert.equal(read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }), null, 'no observation, no evidence');
  assert.equal(read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }, { header, workspace: '/other' }), null);
  const evidence = read({ sessionId: 'session-a', taskId: 'task-a', operationId: 'op-v2' }, { header, workspace: '/ws' });
  assert.equal(evidence.runId, 'run-v2');
});

test('an invalid operation stop request is refused before any record is read', async t => {
  const { read } = hostMethod();
  for (const target of [null, 'op', [], { sessionId: 'session-a', taskId: 'task-a' }, { sessionId: 'session-a', taskId: 'task-a', operationId: 'op', extra: 'x' },
    { sessionId: '', taskId: 'task-a', operationId: 'op-v2' }, { sessionId: 'session-a', taskId: 'task-a', operationId: 'x'.repeat(201) }]) {
    assert.throws(() => read(target), { code: 'OPERATION_STOP_BINDING_INVALID' });
  }
});

function bindingFixture({ stored = false } = {}) {
  const start = settingsSource.indexOf('  async function taskControlAccess('), end = settingsSource.indexOf('  const bindings = Object.freeze({', start);
  const methodStart = settingsSource.indexOf('    registerTaskControl('), methodEnd = settingsSource.indexOf('    assertContentReadPath(', methodStart);
  assert.ok(start >= 0 && end > start && methodStart >= 0 && methodEnd > methodStart);
  let current = true;
  const controller = new AbortController();
  const captured = { accountOwner: { memberId: 'member', platformOrigin: 'https://member.invalid' }, ownerEpoch: 'epoch',
    assertCurrent() { if (!current) throw Object.assign(new Error('member'), { code: 'MEMBER_CHANGED' }); } };
  const header = { id: 'session', cwd: '/ws', accountOwner: captured.accountOwner };
  const services = { sessionQuery: { async observeSession() { return { header, [Symbol.dispose]() {} }; } },
    workspaceRegistry: { archivedSessionIds: [], list: () => [{ id: 'workspace', path: '/ws', sessionIds: ['session'] }] } };
  const ctx = { sessions: { get: () => (stored ? undefined : { id: 'session', header }) }, get: name => services[name] };
  const binding = vm.runInNewContext(settingsSource.slice(start, end) + ';({' + settingsSource.slice(methodStart, methodEnd) + '})', {
    taskControls: new Set(), taskControlEpoch: 0, controlRegistrations: 0, controlRemovals: 0, closed: false, controller,
    hash: value => /^[a-f0-9]{64}$/.test(value ?? ''), ctx, captureOwner: () => captured, structuredClone, AbortController, AbortSignal,
    sourceRegistration: 0, serviceIdentity: value => value, absolute: path => typeof path === 'string' && isAbsolute(path) && resolve(path) === path,
    ownerMatches: (a, b) => a?.memberId === b?.memberId && a?.platformOrigin === b?.platformOrigin,
    subject: () => { if (stored) throw Object.assign(new Error('not owned'), { code: 'TASK_NOT_OWNED' }); return { session: { header }, check: () => captured.assertCurrent() }; },
    fail: code => { throw Object.assign(new Error(code), { code }); },
  });
  const signal = new AbortController();
  return { binding, header, options: { captured, signal: signal.signal, assertCurrent: async () => captured.assertCurrent() },
    revoke: () => { current = false; } };
}

test('the App binding passes one operation to the Host control and returns only its evidence', async t => {
  const f = bindingFixture();
  const calls = [];
  const evidence = { runId: 'run-v2', status: 'STOPPED' };
  f.binding.registerTaskControl({ read() { throw new Error('the report path must not be used'); }, stop() {},
    readOperationStop(target, source) { calls.push({ target, source }); return evidence; } });
  const target = { sessionId: 'session', taskId: 'task', operationId: 'op-v2' };
  assert.deepEqual(await f.binding.readOperationStop(target, f.options), evidence);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].target, target);
  assert.equal(calls[0].source.header, f.header);
  assert.equal(calls[0].source.workspace, '/ws', 'the control reads the session workspace it was admitted for');

  const stored = bindingFixture({ stored: true });
  const storedCalls = [];
  stored.binding.registerTaskControl({ read() {}, stop() {}, readOperationStop(_target, source) { storedCalls.push(source); return null; } });
  assert.equal(await stored.binding.readOperationStop(target, stored.options), null);
  assert.equal(storedCalls[0].workspace, '/ws', 'a stored session is observed with its own workspace');

  await t.test('a control without the method proves nothing', async () => {
    const g = bindingFixture();
    g.binding.registerTaskControl({ read() { return { stopBinding: 'a'.repeat(64) }; }, stop() {} });
    assert.equal(await g.binding.readOperationStop(target, g.options), null);
  });
  await t.test('two controls that both answer are ambiguous', async () => {
    const g = bindingFixture();
    g.binding.registerTaskControl({ read() {}, stop() {}, readOperationStop: () => evidence });
    g.binding.registerTaskControl({ read() {}, stop() {}, readOperationStop: () => evidence });
    await assert.rejects(g.binding.readOperationStop(target, g.options), { code: 'TASK_REPORT_BINDING_AMBIGUOUS' });
  });
  await t.test('an invalid request never reaches a control', async () => {
    const g = bindingFixture();
    let reads = 0;
    g.binding.registerTaskControl({ read() {}, stop() {}, readOperationStop() { reads++; return evidence; } });
    await assert.rejects(g.binding.readOperationStop({ sessionId: 'session', taskId: 'task' }, g.options), { code: 'OPERATION_STOP_BINDING_INVALID' });
    assert.equal(reads, 0);
  });
  await t.test('a revoked member fails the read', async () => {
    const g = bindingFixture();
    g.binding.registerTaskControl({ read() {}, stop() {}, readOperationStop: () => evidence });
    g.revoke();
    await assert.rejects(g.binding.readOperationStop(target, g.options), { code: 'MEMBER_CHANGED' });
  });
});
