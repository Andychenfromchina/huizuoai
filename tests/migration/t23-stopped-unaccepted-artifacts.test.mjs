// A stop after the child writer confirmed its artifacts, before the upper level accepted them:
// the execution binding is proven by that confirmation and the original timeline stays readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardScopeFixture } from './generation-cover-input.test.mjs';
import { styleSha256, canonicalJson } from '../../packages/settings/video-settings/src/style.ts';
import { join } from 'node:path';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const processControl = { schemaVersion: 1, directChildReaped: true, closeObserved: true, processGroup: 123,
  groupState: 'ABSENT', quiescence: 'GROUP_STOPPED', writerTree: 'NOT_PROVEN', terminationGraceMs: 2000,
  drainGraceMs: 3000, elapsedMs: 100, secondary: [] };

async function stoppedWriterFixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'stopped-writer-read-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runRoot = join(root, 'run'), recordRoot = join(root, 'records'), control = join(runRoot, '.writer-control');
  for (const p of [runRoot, recordRoot, control, join(runRoot, 'tmp')]) await fs.mkdir(p, { mode: 0o700 });
  const digest = v => createHash('sha256').update(typeof v === 'string' ? v : canonicalJson(v)).digest('hex');
  const write = async (p, v) => fs.writeFile(p, canonicalJson(v), { mode: 0o600 });
  await fs.writeFile(join(control, 'writer.lock'), '', { mode: 0o600 });
  const identity = async (p, file = false) => { const s = await fs.lstat(p); return { dev: s.dev, ino: s.ino, mode: s.mode & 0o777, ...(file ? { nlink: s.nlink } : {}) }; };
  await write(join(runRoot, 'host-request.json'), {});
  const worker = { requestSha256: digest({ }) };
  await write(join(runRoot, 'render-request.json'), worker);
  await write(join(runRoot, 'render-result.json'), { editing: { subtitleMap: { after: [] } }, artifacts: [] });
  const ownerKey = 'owner', operationId = 'original', recordId = digest({ ownerKey, operationId, kind: 'settings' }), record = join(recordRoot, recordId);
  await fs.mkdir(record, { mode: 0o700 });
  const b = { ownerKey, operationId, uid: process.geteuid(), runRoot, root: await identity(runRoot), tmp: await identity(join(runRoot, 'tmp')),
    control: await identity(control), lock: await identity(join(control, 'writer.lock'), true),
    worker: { kind: 'settings', request: { path: join(runRoot, 'render-request.json'), bytes: Buffer.byteLength(canonicalJson(worker)), sha256: digest(worker) } } };
  const bindingSha256 = digest('HUIZUO_WRITER_LOCK_V1\n' + canonicalJson(b)), base = { protocolVersion: 1, bindingSha256 };
  const ready = { ...base, phase: 'READY', pid: 123, lock: b.lock };
  await write(join(control, 'ready.json'), ready);
  const outcome = { ...base, readyAccepted: true, cleanupEligible: true, exitCode: 0, signal: null, error: null, secondary: [], processControl };
  const terminal = { ...base, primaryType: null, primaryExitCode: null, scratchDisposition: 'REQUIRES_SEPARATE_EXCLUSIVE_CLAIM' };
  await write(join(record, 'prepared.json'), { ...base, binding: b });
  await write(join(record, 'accepted.json'), { ...base, recordId, readySha256: digest(ready) });
  await write(join(record, 'outcome.json'), outcome);
  await write(join(record, 'artifacts-process.json'), { argv: [], exitCode: 0, pid: 123, processControl, signal: null, stderr: '', stdout: '' });
  await write(join(control, 'state.json'), { ...base, phase: 'TERMINAL' });
  await write(join(control, 'terminal.json'), terminal);
  const confirmed = { ...base, protocolVersion: 2, status: 'ARTIFACTS_CONFIRMED',
    publicationBinding: { ownerKey, operationId }, files: [{ capability: 'delivery', path: 'a.png', sha256: 'a'.repeat(64), bytes: 1 }] };
  await write(join(control, 'artifacts-confirmed.json'), confirmed);
  const pythonPath = await fs.realpath('/usr/bin/python3'), bytes = await fs.readFile(pythonPath);
  const bundledPython = { path: pythonPath, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const { runMediaProcess } = await import('../../app/input/packages/dsh-local-media-drawing/media-process.mjs');
  const { createWriterControl } = await import('../../app/input/packages/dsh-local-media-drawing/writer-control.mjs');
  const api = createWriterControl({ runtime: { bundledPython } }, { runProcess: async (exe, args, options) => runMediaProcess(exe, args, options) });
  return { control, record, recordRoot, runRoot, ownerKey, operationId, outcome, terminal, confirmed, write,
    run: (extra = {}) => api.assertFailedSettings({ recordRoot, ownerKey, operationId, runRoot, check: async () => {}, ...extra }) };
}

test('a stop after confirmed artifacts proves its execution binding through that confirmation', async t => {
  const f = await stoppedWriterFixture(t);
  await f.run();
  await f.run({ cancellationOnly: true }).then(() => assert.fail('a confirmed run is not a READY cancellation'), error => assert.ok(error));
});

test('the unaccepted-artifacts proof refuses an accepted, failed or drifted record', async t => {
  for (const mode of ['accepted-record', 'accepted-control', 'manifest', 'writer-error', 'writer-exit', 'writer-signal',
    'terminal-error', 'confirmed-owner', 'confirmed-operation', 'missing-result']) await t.test(mode, async t => {
    const f = await stoppedWriterFixture(t);
    if (mode === 'accepted-record') await f.write(join(f.record, 'artifacts-accepted.json'), { protocolVersion: 1 });
    if (mode === 'accepted-control') await f.write(join(f.control, 'artifacts-accepted.json'), { protocolVersion: 1 });
    if (mode === 'manifest') await f.write(join(f.runRoot, 'manifest.json'), {});
    if (mode === 'writer-error') await f.write(join(f.record, 'outcome.json'), { ...f.outcome, error: 'RENDER_FAILED' });
    if (mode === 'writer-exit') await f.write(join(f.record, 'outcome.json'), { ...f.outcome, exitCode: 1 });
    if (mode === 'writer-signal') await f.write(join(f.record, 'outcome.json'), { ...f.outcome, signal: 'SIGTERM' });
    if (mode === 'terminal-error') await f.write(join(f.control, 'terminal.json'), { ...f.terminal, primaryType: 'ValueError' });
    if (mode === 'confirmed-owner') await f.write(join(f.control, 'artifacts-confirmed.json'), { ...f.confirmed, publicationBinding: { ownerKey: 'other', operationId: f.operationId } });
    if (mode === 'confirmed-operation') await f.write(join(f.control, 'artifacts-confirmed.json'), { ...f.confirmed, publicationBinding: { ownerKey: f.ownerKey, operationId: 'other' } });
    if (mode === 'missing-result') await fs.rm(join(f.runRoot, 'render-result.json'));
    await assert.rejects(f.run());
  });
});

async function stopped(t) {
  const f = await cardScopeFixture(t), input = f.originalInput, task = f.bound.task;
  Object.assign(input.snapshot, { operationId: 'original', workId: 'work', reservationId: 'old' });
  delete input.snapshot.sha256; input.snapshot.sha256 = styleSha256(input.snapshot);
  await f.f.fs.writeFile(input.outputRoot + '/host-request.json', canonicalJson(input));
  await f.f.fs.writeFile(input.outputRoot + '/snapshot.json', canonicalJson(input.snapshot));
  f.bound.receipt = null; f.bound.status = 'PROCESSING'; f.bound.reservation.status = 'PROCESSING';
  f.engineState.tasks[JSON.stringify([task.sessionId, task.taskId])] = { task, overrides: {}, versions: [{ operationId: 'original',
    reservationId: 'old', workId: 'work', version: 1, requestDigest: f.bound.requestDigest, requestSha256: styleSha256(input),
    snapshotId: input.snapshot.id, snapshotSha256: input.snapshot.sha256, outputRoot: input.outputRoot, status: 'FROZEN' }] };
  f.engine.bindings.assertContentReadPath = path => assert.ok(path.startsWith(f.bound.cwd + '/'));
  const words = [{ word: '大陈不是一单', start: 6.46, end: 8.72 }, { word: '已经一百单了', start: 8.72, end: 10.7 }];
  await fs.mkdir(join(input.outputRoot, 'editing'), { recursive: true });
  const transcriptBytes = Buffer.from(canonicalJson({ words }));
  const transcriptSha256 = createHash('sha256').update(transcriptBytes).digest('hex');
  await fs.writeFile(join(input.outputRoot, 'editing/mapped-transcript.json'), transcriptBytes);
  await fs.writeFile(join(input.outputRoot, 'render-result.json'), canonicalJson({ editing: { subtitleMap: { after: words } },
    artifacts: [{ kind: 'transcript', role: 'mapped-transcript', path: 'editing/mapped-transcript.json', sha256: transcriptSha256 }] }));
  let proof = 0;
  const control = { assertCurrent: async () => {}, assertFailedWriter: async value => { assert.equal(value.snapshot.operationId, 'original'); proof++; } };
  return Object.assign(f, { control, proof: () => proof, words, transcriptSha256, id: f.engine.identity() });
}

test('a stopped version with confirmed unaccepted artifacts proves its original timeline', async t => {
  const f = await stopped(t);
  const work = await f.engine.readWork(f.bound, f.id, undefined, f.control, new AbortController().signal, true, true);
  assert.equal(f.proof(), 1);
  assert.deepEqual(work.proofread.words, f.words.map((word, wordIndex) => ({ wordIndex, text: word.word, startSeconds: word.start, endSeconds: word.end })));
  assert.deepEqual(work.proofread.transcriptSha256s, [f.transcriptSha256]);
  assert.equal(work.proofread.playbackSha256, undefined);
});

test('the stopped version keeps its original read and refuses every other read', async t => {
  const f = await stopped(t);
  const original = await f.engine.readWork(f.bound, f.id, undefined, f.control, new AbortController().signal, false);
  assert.equal(original.proofread, undefined);
  await assert.rejects(f.engine.readWork(f.bound, f.id, undefined, f.control, new AbortController().signal, true, false), { code: 'EXECUTION_BINDING_UNAVAILABLE' });
  await assert.rejects(f.engine.readWork(f.bound, f.id, undefined, f.control, new AbortController().signal, false, false, true), { code: 'EXECUTION_BINDING_UNAVAILABLE' });
});

test('a stopped version without its renderer timeline or with a changed transcript refuses the timeline read', async t => {
  const missing = await stopped(t);
  await fs.rm(join(missing.originalInput.outputRoot, 'render-result.json'));
  await assert.rejects(missing.engine.readWork(missing.bound, missing.id, undefined, missing.control, new AbortController().signal, true, true), { code: 'TIMELINE_NOT_VERIFIED' });
  const changed = await stopped(t);
  await fs.writeFile(join(changed.originalInput.outputRoot, 'editing/mapped-transcript.json'), 'changed');
  await assert.rejects(changed.engine.readWork(changed.bound, changed.id, undefined, changed.control, new AbortController().signal, true, true), { code: 'SOURCE_CHANGED' });
});
