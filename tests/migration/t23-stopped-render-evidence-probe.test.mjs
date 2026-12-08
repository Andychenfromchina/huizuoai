// Read-only stop evidence probe for a receipt-less version whose ledger never recorded the stop.
// The member-library writer record, the upper-level acceptance boundary and every declared byte are verified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';
import { readStoppedRenderEvidence } from '../../app/input/packages/dsh-delivery-results/lib/work-service.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, change = () => {}, after = () => {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 't23-stop-probe-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'media-output', 'run-original');
  await mkdir(join(root, '.writer-control'), { recursive: true });
  const task = { sessionId: 'session-a', taskId: 'task-a' };
  const ownerKey = 'a'.repeat(64);
  const target = { kind: 'editing' };
  const source = { kind: 'video', path: join(cwd, 'source.mp4'), sha256: 'b'.repeat(64) };
  // The ledger action snapshot carries no id, sha256 or ownerKey, and its digest is the request digest.
  const ledgerSnapshot = { targets: [target], task, source, content: {} };
  const requestDigest = digest(ledgerSnapshot);
  const snapshot = { id: 'snapshot-original', ownerKey, workId: 'work-original', version: 2,
    reservationId: 'reservation-original', operationId: 'produce-f9f74f451e16',
    sessionId: task.sessionId, taskId: task.taskId, targets: [target] };
  snapshot.sha256 = digest(snapshot);
  // The frozen request records the Host request file digest, never the ledger request digest.
  const requestSha256 = 'c'.repeat(64);
  const frozen = { mode: 'final', outputRoot: root, snapshot, source, requestSha256 };
  const coverBytes = Buffer.from('cover-bytes');
  const cover = { kind: 'image', path: 'cover.png', sha256: sha(coverBytes), bytes: coverBytes.length };
  const failure = { status: 'FAILED_NOT_ACCEPTED', code: 'RENDER_CANCELLED', message: 'RENDER_CANCELLED', stage: 'registration',
    snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, requestSha256, requestFileSha256: null };
  const stage = { schemaVersion: 1, status: 'RENDERED_LOCAL', mode: 'final', snapshotId: snapshot.id, snapshotSha256: snapshot.sha256,
    sourceSha256: source.sha256, requestSha256, requestFileSha256: null, asrAccuracy: 'UNVERIFIED',
    target, artifacts: [cover], measurements: {}, warnings: [] };
  const work = { workId: 'work-original', cwd, task };
  const version = { version: 2, operationId: 'produce-f9f74f451e16', reservationId: 'reservation-original',
    requestDigest, status: 'PROCESSING', receipt: null, snapshot: ledgerSnapshot, artifacts: [], partialMedia: undefined };
  const record = { ownerKey, operationId: version.operationId, runRoot: root, bindingSha256: 'b'.repeat(64),
    error: null, signal: null, exitCode: 0, readyAccepted: true, accepted: false };
  const hostStop = { sessionId: task.sessionId, taskId: task.taskId, operationId: snapshot.operationId, status: 'STOPPED',
    stop: { requestedAt: '2026-12-05T08:12:45.233Z', localBarrierAt: '2026-12-05T08:12:45.233Z', remoteAccepted: false },
    steps: [{ operationId: snapshot.operationId, stage: 'render', tool: 'video_settings_render', state: 'STARTED',
      startedAt: '2026-12-05T08:08:45.234Z', endedAt: null }] };
  const context = { work, version, frozen, failure, stage, snapshot, source, ownerKey, root, record, cover, coverBytes, hostStop };
  change(context);
  const requestBytes = Buffer.from(JSON.stringify(frozen));
  const requestFileSha256 = sha(requestBytes);
  failure.requestFileSha256 = requestFileSha256;
  stage.requestFileSha256 = requestFileSha256;
  await writeFile(join(root, 'render-request.json'), requestBytes);
  await writeFile(join(root, 'render-failure.json'), JSON.stringify(failure));
  await writeFile(join(root, 'render-stage-01.json'), JSON.stringify(stage));
  await writeFile(join(root, cover.path), context.coverBytes);
  const recordsRoot = join(cwd, 'members', context.ownerKey, 'writer-records');
  const recordPath = join(recordsRoot, digest({ ownerKey, operationId: record.operationId, kind: 'settings' }));
  await mkdir(join(cwd, 'members', record.ownerKey, 'writer-records', digest({ ownerKey: record.ownerKey, operationId: record.operationId, kind: 'settings' })), { recursive: true });
  const recordRoot = join(cwd, 'members', record.ownerKey, 'writer-records', digest({ ownerKey: record.ownerKey, operationId: record.operationId, kind: 'settings' }));
  await writeFile(join(recordRoot, 'prepared.json'), JSON.stringify({ protocolVersion: 1, bindingSha256: record.bindingSha256,
    binding: { operationId: record.operationId, ownerKey: record.ownerKey, runRoot: record.runRoot, uid: 501,
      worker: { kind: 'settings', request: { path: join(root, 'render-request.json'), sha256: requestFileSha256 } } } }));
  await writeFile(join(recordRoot, 'outcome.json'), JSON.stringify({ bindingSha256: record.bindingSha256, error: record.error,
    signal: record.signal, exitCode: record.exitCode, readyAccepted: record.readyAccepted }));
  if (record.accepted) await writeFile(join(recordRoot, 'artifacts-accepted.json'), '{}');
  await after({ ...context, recordPath: recordRoot, requestFileSha256 });
  return { cwd, root, work, version, snapshot, failure, stage, frozen, ownerKey: context.ownerKey, cover,
    proof: { recordsRoot, hostStop: context.hostStop } };
}

test('probe returns the stop evidence and keeps the original operation, snapshot and owner', async t => {
  const f = await fixture(t);
  const before = (await readdir(f.root)).sort();
  const evidence = await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof);
  assert.ok(evidence, 'a stopped receipt-less version must expose its read-only evidence');
  assert.equal(evidence.outputRoot, f.root);
  assert.equal(evidence.requestSha256, f.frozen.requestSha256);
  assert.equal(evidence.requestFileSha256, f.failure.requestFileSha256);
  assert.equal(evidence.snapshot.id, f.snapshot.id);
  assert.equal(evidence.snapshot.sha256, f.snapshot.sha256);
  assert.equal(evidence.failure.status, 'FAILED_NOT_ACCEPTED');
  assert.equal(evidence.failure.code, 'RENDER_CANCELLED');
  assert.equal(evidence.stopSource, 'HOST_STOP');
  assert.equal(evidence.stages.length, 1);
  assert.deepEqual(evidence.stages[0].target, { kind: 'editing' });
  // The probe must not adopt, register or publish anything.
  assert.deepEqual(f.version.artifacts, []);
  assert.equal(f.version.receipt, null);
  assert.equal(f.version.partialMedia, undefined);
  assert.deepEqual((await readdir(f.root)).sort(), before, 'the probe must not write to the run root');
});

test('probe refuses a different original operation, snapshot, owner, acceptance or file content', async t => {
  for (const [label, mutate, after] of [
    ['operation', ({ version }) => { version.operationId = 'produce-other'; }],
    ['reservation', ({ version }) => { version.reservationId = 'reservation-other'; }],
    ['work', ({ work }) => { work.workId = 'work-other'; }],
    ['session', ({ work }) => { work.task.sessionId = 'session-other'; }],
    ['request-digest', ({ version }) => { version.requestDigest = '9'.repeat(64); }],
    ['owner', context => { context.ownerKey = 'f'.repeat(64); }],
    ['snapshot', ({ snapshot }) => { snapshot.id = 'snapshot-other'; const { sha256, ...unsigned } = snapshot; snapshot.sha256 = digest(unsigned); }],
    ['registered', () => {}, ({ root }) => writeFile(join(root, 'manifest.json'), '{}')],
    ['accepted-record', ({ record }) => { record.accepted = true; }],
    ['writer-error', ({ record }) => { record.error = 'RENDER_FAILED'; }],
    ['writer-signal', ({ record }) => { record.signal = 'SIGTERM'; }],
    ['writer-exit', ({ record }) => { record.exitCode = 1; }],
    ['record-owner', ({ record }) => { record.ownerKey = 'f'.repeat(64); }],
    ['content-changed', () => {}, ({ root, cover }) => writeFile(join(root, cover.path), Buffer.from('changed-bytes'))],
  ]) await t.test(label, async () => {
    const f = await fixture(t, mutate, after);
    assert.equal(await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof), null, label);
  });
});

test('probe returns null without a stop record, a receipt, an output directory or a member library', async t => {
  const noFailure = await fixture(t, ({ failure }) => { failure.status = 'RENDERED'; });
  assert.equal(await readStoppedRenderEvidence(noFailure.work, noFailure.version, noFailure.ownerKey, noFailure.proof), null);

  const withReceipt = await fixture(t);
  withReceipt.version.receipt = { schema_version: 'baishang-video-settings-render.v1' };
  assert.equal(await readStoppedRenderEvidence(withReceipt.work, withReceipt.version, withReceipt.ownerKey, withReceipt.proof), null);

  const alreadyRecorded = await fixture(t);
  alreadyRecorded.version.partialMedia = { failure: { code: 'RENDER_CANCELLED' } };
  assert.equal(await readStoppedRenderEvidence(alreadyRecorded.work, alreadyRecorded.version, alreadyRecorded.ownerKey, alreadyRecorded.proof), null);

  const missing = await fixture(t);
  await rm(join(missing.cwd, 'media-output'), { recursive: true, force: true });
  assert.equal(await readStoppedRenderEvidence(missing.work, missing.version, missing.ownerKey, missing.proof), null);

  const noLibrary = await fixture(t);
  assert.equal(await readStoppedRenderEvidence(noLibrary.work, noLibrary.version, noLibrary.ownerKey, {}), null);
  assert.equal(await readStoppedRenderEvidence(noLibrary.work, noLibrary.version, noLibrary.ownerKey, { recordsRoot: 'relative/path' }), null);
});

test('probe refuses a stage that does not belong to the original operation', async t => {
  const f = await fixture(t, ({ stage }) => { stage.requestSha256 = '7'.repeat(64); });
  assert.equal(await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof), null);
});
test('a recorded cancellation without this operation\'s Host stop stays unverified', async t => {
  const f = await fixture(t);
  const evidence = await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, { recordsRoot: f.proof.recordsRoot });
  assert.ok(evidence, 'the proven file state stays readable');
  assert.equal(evidence.failure.code, 'RENDER_CANCELLED');
  assert.equal(evidence.stopSource, 'UNVERIFIED');
  assert.deepEqual(evidence.stages[0].artifacts.map(artifact => artifact.path), [f.cover.path]);

  const other = await fixture(t, ({ hostStop }) => { hostStop.operationId = 'produce-other'; hostStop.steps = [{ operationId: 'produce-other' }]; });
  assert.equal((await readStoppedRenderEvidence(other.work, other.version, other.ownerKey, other.proof)).stopSource, 'UNVERIFIED');
});
