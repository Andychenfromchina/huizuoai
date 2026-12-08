// Original-shape stop evidence: an operation confirmed its artifacts but was never registered.
// The ledger action snapshot carries no id/sha256/ownerKey; the writer publication binding, the member
// library writer record and every declared byte are the linkage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';
import { readStoppedRenderEvidence } from '../../app/input/packages/dsh-delivery-results/lib/work-service.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const TARGETS = [
  { kind: 'editing' }, { kind: 'subtitle' },
  ...['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform =>
    ['vertical', 'horizontal'].map(orientation => ({ kind: 'cover', platform, orientation }))),
];

async function fixture(t, change = () => {}, after = () => {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 't23-original-stop-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'media-output', 'run-iSi1Ej');
  await mkdir(join(root, '.writer-control'), { recursive: true });
  const task = { sessionId: 'session-2f594322-3e24-47a5-a868-71c1322f485b', taskId: 'local-62f81261e71176c2a1b40050' };
  const ownerKey = '6'.repeat(64);
  const snapshot = { id: '30fd8cb0-9ad7-441b-90b5-66e42e870538', ownerKey,
    workId: '1d347140-56c7-4c82-adc2-463c73ee2d9b', version: 2, reservationId: '96e24ec1-9551-4324-93bd-b4e22cd27982',
    operationId: 'produce-f9f74f451e16', sessionId: task.sessionId, taskId: task.taskId, targets: TARGETS };
  snapshot.sha256 = digest(snapshot);
  const source = { kind: 'video', path: join(cwd, 'source.mp4'), sha256: 'c'.repeat(64) };
  const requestSha256 = '4'.repeat(64);
  const ledgerSnapshot = { targets: TARGETS, task, source, content: {} };
  const requestDigest = digest(ledgerSnapshot);
  const frozen = { mode: 'final', outputRoot: root, snapshot, source, requestSha256 };
  const products = [];
  for (let index = 0; index < 26; index++) {
    const bytes = Buffer.from('declared product ' + index);
    const path = 'product-' + String(index + 1).padStart(2, '0') + (index < 3 ? '.json' : '.png');
    products.push({ kind: index < 3 ? 'receipt' : 'image', path, sha256: sha(bytes), bytes: bytes.length, content: bytes });
  }
  const evidence = [];
  for (let index = 0; index < 41; index++) {
    const bytes = Buffer.from('process evidence ' + index);
    const path = 'command-' + String(index + 1).padStart(2, '0') + '.json';
    evidence.push({ capability: 'evidence', path, sha256: sha(bytes), bytes: bytes.length, content: bytes });
  }
  const binding = { operationId: snapshot.operationId, reservationId: snapshot.reservationId, workId: snapshot.workId,
    version: 2, sessionId: task.sessionId, taskId: task.taskId, ownerKey,
    snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, requestDigest, requestSha256 };
  const confirmed = { status: 'ARTIFACTS_CONFIRMED', publicationBinding: binding, writerTree: 'NOT_PROVEN',
    files: [...products.map(product => ({ capability: 'delivery', path: product.path, sha256: product.sha256, bytes: product.bytes })),
      ...evidence.map(file => ({ capability: 'evidence', path: file.path, sha256: file.sha256, bytes: file.bytes }))] };
  const result = { schemaVersion: 1, status: 'RENDERED_LOCAL', snapshotId: snapshot.id, snapshotSha256: snapshot.sha256,
    requestSha256, requestFileSha256: null, sourceSha256: source.sha256, asrAccuracy: 'UNVERIFIED',
    measurements: { targets: TARGETS.map(target => ({ target, canvas: { width: 720, height: 1280 } })) },
    warnings: [], artifacts: products.map(({ content, ...declared }) => declared) };
  const failure = { status: 'FAILED_NOT_ACCEPTED', snapshotId: snapshot.id, error: '[object Object]' };
  const work = { workId: snapshot.workId, cwd, task };
  const version = { version: 2, operationId: snapshot.operationId, reservationId: snapshot.reservationId, requestDigest,
    status: 'PROCESSING', receipt: null, artifacts: [], snapshot: ledgerSnapshot };
  const record = { ownerKey, operationId: version.operationId, runRoot: root, bindingSha256: 'b'.repeat(64),
    error: null, signal: null, exitCode: 0, readyAccepted: true, accepted: false };
  const hostStop = { sessionId: task.sessionId, taskId: task.taskId, operationId: snapshot.operationId, status: 'STOPPED',
    stop: { requestedAt: '2026-12-05T08:12:45.233Z', localBarrierAt: '2026-12-05T08:12:45.233Z', remoteAccepted: false },
    steps: [{ operationId: snapshot.operationId, stage: 'render', tool: 'video_settings_render', state: 'STARTED',
      startedAt: '2026-12-05T08:08:45.234Z', endedAt: null }] };
  const context = { work, version, frozen, binding, confirmed, result, failure, snapshot, root, ownerKey, record, products, hostStop };
  change(context);
  const requestBytes = Buffer.from(JSON.stringify(frozen));
  const requestFileSha256 = sha(requestBytes);
  result.requestFileSha256 = requestFileSha256;
  await writeFile(join(root, 'render-request.json'), requestBytes);
  await writeFile(join(root, 'render-result.json'), JSON.stringify(result));
  await writeFile(join(root, 'failure.json'), JSON.stringify(failure));
  await writeFile(join(root, '.writer-control', 'artifacts-confirmed.json'), JSON.stringify(confirmed));
  for (const file of [...products, ...evidence]) await writeFile(join(root, file.path), file.content);
  const recordsRoot = join(cwd, 'members', context.ownerKey, 'writer-records');
  const recordRoot = join(cwd, 'members', record.ownerKey, 'writer-records', digest({ ownerKey: record.ownerKey, operationId: record.operationId, kind: 'settings' }));
  await mkdir(recordRoot, { recursive: true });
  await writeFile(join(recordRoot, 'prepared.json'), JSON.stringify({ protocolVersion: 1, bindingSha256: record.bindingSha256,
    binding: { operationId: record.operationId, ownerKey: record.ownerKey, runRoot: record.runRoot, uid: 501,
      worker: { kind: 'settings', request: { path: join(root, 'render-request.json'), sha256: requestFileSha256 } } } }));
  await writeFile(join(recordRoot, 'outcome.json'), JSON.stringify({ bindingSha256: record.bindingSha256, error: record.error,
    signal: record.signal, exitCode: record.exitCode, readyAccepted: record.readyAccepted }));
  if (record.accepted) await writeFile(join(recordRoot, 'artifacts-accepted.json'), '{}');
  await after({ ...context, recordRoot, requestFileSha256 });
  return { cwd, root, work, version, binding, snapshot, products, evidence, ownerKey: context.ownerKey, proof: { recordsRoot, hostStop: context.hostStop } };
}

test('original confirmed-but-unregistered stop exposes only the 26 declared products', async t => {
  const f = await fixture(t);
  const before = (await readdir(f.root)).sort();
  const evidence = await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof);
  assert.ok(evidence, 'the original stop must be readable through its writer publication binding');
  assert.equal(evidence.outputRoot, f.root);
  assert.equal(evidence.snapshot.id, f.snapshot.id);
  assert.equal(evidence.snapshot.sha256, f.snapshot.sha256);
  assert.equal(evidence.requestSha256, f.binding.requestSha256);
  assert.equal(evidence.failure.status, 'FAILED_NOT_ACCEPTED');
  assert.equal(evidence.failure.code, 'RENDER_CANCELLED');
  assert.equal(evidence.stopSource, 'HOST_STOP');
  assert.deepEqual(evidence.stages.map(stage => stage.target), TARGETS, 'only the targets this result measured are completed');
  const declared = evidence.stages.at(-1).artifacts;
  assert.equal(declared.length, 26, 'only the renderer declared products may be listed');
  assert.deepEqual(declared.map(a => a.path).sort(), f.products.map(p => p.path).sort());
  for (const evidenceFile of f.evidence) assert.ok(!declared.some(a => a.path === evidenceFile.path), 'process evidence must not be listed');
  assert.deepEqual(f.version.artifacts, [], 'nothing may be registered');
  assert.equal(f.version.receipt, null);
  assert.deepEqual((await readdir(f.root)).sort(), before, 'the probe must not write to the run root');
});

test('original stop is refused once it is registered, accepted, failed otherwise or its bytes changed', async t => {
  const registered = await fixture(t);
  await writeFile(join(registered.root, 'manifest.json'), '{}');
  assert.equal(await readStoppedRenderEvidence(registered.work, registered.version, registered.ownerKey, registered.proof), null, 'a registered operation is not a stop');

  const accepted = await fixture(t);
  await writeFile(join(accepted.root, '.writer-control', 'artifacts-accepted.json'), '{}');
  assert.equal(await readStoppedRenderEvidence(accepted.work, accepted.version, accepted.ownerKey, accepted.proof), null);

  for (const [label, mutate, after] of [
    ['digest', ({ version }) => { version.requestDigest = '9'.repeat(64); }],
    ['operation', ({ version }) => { version.operationId = 'produce-other'; }],
    ['reservation', ({ version }) => { version.reservationId = 'reservation-other'; }],
    ['work', ({ work }) => { work.workId = 'work-other'; }],
    ['owner', context => { context.ownerKey = 'f'.repeat(64); }],
    ['no-failure', ({ failure }) => { failure.status = 'RENDERED'; }],
    ['no-measured-targets', ({ result }) => { delete result.measurements.targets; }],
    ['evidence-mismatch', ({ confirmed }) => { confirmed.files = confirmed.files.filter(file => file.capability !== 'delivery'); }],
    ['accepted-record', ({ record }) => { record.accepted = true; }],
    ['writer-error', ({ record }) => { record.error = 'RENDER_FAILED'; }],
    ['record-owner', ({ record }) => { record.ownerKey = 'f'.repeat(64); }],
    ['content-changed', () => {}, ({ root, products }) => writeFile(join(root, products[0].path), Buffer.from('changed-bytes'))],
  ]) await t.test(label, async () => {
    const f = await fixture(t, mutate, after);
    assert.equal(await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof), null, label);
  });
});
test('the original stop is only a stop when the Host recorded it for this very operation', async t => {
  const verified = await fixture(t);
  assert.equal((await readStoppedRenderEvidence(verified.work, verified.version, verified.ownerKey, verified.proof)).stopSource, 'HOST_STOP');

  for (const [label, mutate] of [
    ['no-host-record', ({ hostStop }) => { hostStop.status = 'PARTIAL'; }],
    ['other-operation', ({ hostStop }) => { hostStop.operationId = 'produce-44a2f29f5f81'; hostStop.steps = [{ operationId: 'produce-44a2f29f5f81' }]; }],
    ['other-session', ({ hostStop }) => { hostStop.sessionId = 'session-other'; }],
    ['other-task', ({ hostStop }) => { hostStop.taskId = 'task-other'; }],
    ['no-barrier', ({ hostStop }) => { hostStop.stop.localBarrierAt = 'not-a-time'; }],
    ['no-open-step', ({ hostStop }) => { hostStop.steps = []; }],
    ['step-of-another-operation', ({ hostStop }) => { hostStop.steps = [{ operationId: 'produce-other' }]; }],
  ]) await t.test(label, async () => {
    const f = await fixture(t, mutate);
    const unverified = await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof);
    assert.ok(unverified, label + ' still proves the unaccepted files');
    assert.equal(unverified.stopSource, 'UNVERIFIED', label);
    assert.equal(unverified.failure.code, 'ARTIFACTS_NOT_ACCEPTED', label);
    assert.equal(unverified.failure.stage, 'registration', label);
    assert.equal(unverified.stages.at(-1).artifacts.length, 26, label);
  });

  const none = await fixture(t);
  assert.equal((await readStoppedRenderEvidence(none.work, none.version, none.ownerKey, { recordsRoot: none.proof.recordsRoot })).stopSource, 'UNVERIFIED');
});

test('an ordinary registration failure keeps its own recorded reason and is never a stop', async t => {
  const f = await fixture(t, ({ failure }) => { failure.code = 'RENDER_TIMEOUT'; failure.details = { stage: 'editing' }; },
    ({ hostStop }) => { hostStop.status = 'PARTIAL'; });
  const evidence = await readStoppedRenderEvidence(f.work, f.version, f.ownerKey, f.proof);
  assert.equal(evidence.failure.code, 'RENDER_TIMEOUT');
  assert.equal(evidence.failure.stage, 'editing');
  assert.equal(evidence.stopSource, null);
  assert.equal(evidence.stages.at(-1).artifacts.length, 26);

  const recorded = await fixture(t, ({ failure }) => { failure.code = 'RENDER_CANCELLED'; });
  const cancelled = await readStoppedRenderEvidence(recorded.work, recorded.version, recorded.ownerKey, { recordsRoot: recorded.proof.recordsRoot });
  assert.equal(cancelled.failure.code, 'RENDER_CANCELLED');
  assert.equal(cancelled.stopSource, 'UNVERIFIED');
});
