// The original stop: the ledger never recorded it, so the card derives it read-only from the run
// root, the member-library writer record and the measured bytes. Nothing is written back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const { createVideoWorks } = await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const { VideoWorkStore, digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');

const TARGETS = [
  { kind: 'editing' }, { kind: 'subtitle' },
  ...['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform =>
    ['vertical', 'horizontal'].map(orientation => ({ kind: 'cover', platform, orientation }))),
];

async function fixture(t, { stopEvidence = 'own', recordedCode = null, stopError = null } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 't23-original-card-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'media-output', 'run-iSi1Ej');
  await mkdir(join(root, '.writer-control'), { recursive: true });
  const accountOwner = { memberId: 'fixture', platformOrigin: 'https://fixture.invalid' };
  const ownerKey = digest(accountOwner);
  const task = { sessionId: 'session-a', taskId: 'task-a' };
  const header = { id: task.sessionId, cwd, accountOwner };
  const workId = 'work-original', operationId = 'produce-f9f74f451e16', reservationId = 'reservation-original';
  const source = { kind: 'video', path: join(cwd, 'source.mp4'), sha256: 'c'.repeat(64) };
  const snapshot = { id: 'snapshot-original', ownerKey, workId, version: 2, reservationId, operationId,
    sessionId: task.sessionId, taskId: task.taskId, targets: TARGETS };
  snapshot.sha256 = digest(snapshot);
  // The ledger action snapshot carries no id, sha256 or ownerKey, and its digest is the request digest.
  const ledgerSnapshot = { targets: TARGETS, task, source, content: {} };
  const requestDigest = digest(ledgerSnapshot);
  const requestSha256 = '4'.repeat(64);
  const written = async (name, body) => {
    const bytes = Buffer.from(body);
    await writeFile(join(root, name), bytes);
    return { path: name, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  };
  const products = [];
  for (let index = 0; index < 26; index++) {
    const name = 'product-' + String(index + 1).padStart(2, '0') + (index < 3 ? '.json' : '.png');
    products.push({ kind: index < 3 ? 'receipt' : 'image', ...(await written(name, 'declared product ' + index)) });
  }
  const evidence = [];
  for (let index = 0; index < 41; index++) {
    evidence.push({ capability: 'evidence', ...(await written('command-' + String(index + 1).padStart(2, '0') + '.json', 'process evidence ' + index)) });
  }
  const binding = { operationId, reservationId, workId, version: 2, sessionId: task.sessionId, taskId: task.taskId,
    ownerKey, snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, requestDigest, requestSha256 };
  const confirmed = { status: 'ARTIFACTS_CONFIRMED', publicationBinding: binding, writerTree: 'NOT_PROVEN',
    files: [...products.map(product => ({ capability: 'delivery', path: product.path, sha256: product.sha256, bytes: product.bytes })),
      ...evidence.map(file => ({ capability: 'evidence', path: file.path, sha256: file.sha256, bytes: file.bytes }))] };
  const requestBytes = Buffer.from(JSON.stringify({ mode: 'final', outputRoot: root, snapshot, source, requestSha256 }));
  const requestFileSha256 = createHash('sha256').update(requestBytes).digest('hex');
  await writeFile(join(root, 'render-request.json'), requestBytes);
  const result = { schemaVersion: 1, status: 'RENDERED_LOCAL', snapshotId: snapshot.id, snapshotSha256: snapshot.sha256,
    requestSha256, requestFileSha256, sourceSha256: source.sha256, asrAccuracy: 'UNVERIFIED',
    measurements: { targets: TARGETS.map(target => ({ target, canvas: { width: 720, height: 1280 } })) },
    warnings: [], artifacts: products };
  const failure = { status: 'FAILED_NOT_ACCEPTED', snapshotId: snapshot.id, error: '[object Object]',
    ...(recordedCode ? { code: recordedCode, details: { stage: 'editing' } } : {}) };
  const hostStop = { sessionId: task.sessionId, taskId: task.taskId, operationId, status: 'STOPPED',
    stop: { requestedAt: '2026-12-05T08:12:45.233Z', localBarrierAt: '2026-12-05T08:12:45.233Z', remoteAccepted: false },
    steps: [{ operationId, stage: 'render', tool: 'video_settings_render', state: 'STARTED', startedAt: '2026-12-05T08:08:45.234Z', endedAt: null }] };
  await writeFile(join(root, 'render-result.json'), JSON.stringify(result));
  await writeFile(join(root, 'failure.json'), JSON.stringify(failure));
  await writeFile(join(root, '.writer-control', 'artifacts-confirmed.json'), JSON.stringify(confirmed));
  const bindingsRoot = join(cwd, 'private');
  const recordRoot = join(bindingsRoot, 'members', ownerKey, 'writer-records', digest({ ownerKey, operationId, kind: 'settings' }));
  await mkdir(recordRoot, { recursive: true });
  await writeFile(join(recordRoot, 'prepared.json'), JSON.stringify({ protocolVersion: 1, bindingSha256: 'b'.repeat(64),
    binding: { operationId, ownerKey, runRoot: root, uid: 501,
      worker: { kind: 'settings', request: { path: join(root, 'render-request.json'), sha256: requestFileSha256 } } } }));
  await writeFile(join(recordRoot, 'outcome.json'), JSON.stringify({ bindingSha256: 'b'.repeat(64), error: null, signal: null, exitCode: 0, readyAccepted: true }));
  const version = { version: 2, kind: 'repair', status: 'PROCESSING', operationId, baseVersion: 1, identities: {},
    reservationId, requestDigest, snapshot: ledgerSnapshot, artifacts: [], diagnostics: [], publishing: [] };
  const earlier = { version: 1, kind: 'make', status: 'COMPLETED', operationId: 'previous', requestDigest: digest({ task }), artifacts: [] };
  const bindings = { root: bindingsRoot, session: () => header,
    captureOwner: () => ({ accountOwner, ownerEpoch: 'epoch', assertCurrent() {} }),
    readOperationStop: async (target, options) => {
      assert.deepEqual(Object.keys(target).sort(), ['operationId', 'sessionId', 'taskId']);
      await options.assertCurrent();
      if (stopError) throw Object.assign(new Error(stopError), { code: stopError });
      if (stopEvidence === 'none') return null;
      if (stopEvidence === 'other') return { ...hostStop, operationId: 'produce-44a2f29f5f81', steps: [{ operationId: 'produce-44a2f29f5f81' }] };
      return target.sessionId === task.sessionId && target.taskId === task.taskId && target.operationId === operationId ? hostStop : null;
    } };
  const store = new VideoWorkStore(join(bindings.root, 'video-works'));
  await store.update(ownerKey, () => {}, state => {
    state.works[workId] = { workId, displayId: '202612050003', title: '本地作品', cwd, task,
      grants: { [task.sessionId]: { enabled: true, revision: 1 } }, versions: [earlier, version] };
  });
  const open = () => createVideoWorks({
    getBindings: () => bindings,
    workspaceRoot: cwd,
    sessionQuery: { listSessions: async () => [header], readSession: async () => ({ session: header, events: [], inheritedEventCount: 0 }) },
  });
  return { cwd, root, workId, ownerKey, task, products, evidence, store, open, recordRoot };
}

test('a cold card read of the original stop lists only its 26 declared products and writes nothing', async t => {
  const f = await fixture(t);
  const ledgerPath = await f.store.path(f.ownerKey, false);
  const ledgerBefore = createHash('sha256').update(await readFile(ledgerPath)).digest('hex');
  const rootBefore = (await readdir(f.root)).sort();
  const recordBefore = (await readdir(f.recordRoot)).sort();
  const caller = { sessionId: f.task.sessionId };
  for (let reopen = 0; reopen < 2; reopen++) {
    const cold = f.open();
    try {
      const result = await cold.call({ action: 'detail', projection: 'basic', workId: f.workId, version: 2, ownerEpoch: 'epoch' }, caller);
      const work = result.work;
      assert.equal(work.selectedVersion, 2);
      assert.equal(work.versions.find(row => row.version === 2).status, 'FAILED', 'the stopped version reads as stopped');
      assert.equal(work.status, 'FAILED');
      assert.deepEqual(work.identities.workOperations, [], 'no repair request may be invented for the stop');
      assert.deepEqual(work.outcome.artifacts, [], 'nothing may be registered');
      assert.deepEqual(work.delivery.artifacts, []);
      assert.equal(work.outcome.verification.state, 'unknown');
      assert.equal(work.outcome.verification.stage, null);
      const partial = work.outcome.partialMedia;
      assert.equal(partial.status, 'FAILED_NOT_ACCEPTED');
      assert.equal(partial.failedStage, 'registration');
      assert.deepEqual(partial.completedTargets, TARGETS, 'only the targets this result measured are completed');
      assert.equal(partial.stopSource, 'HOST_STOP', 'only this operation\'s own Host stop may read as a stop');
      assert.equal(partial.failureCode, 'RENDER_CANCELLED');
      assert.equal(partial.files.length, 26, 'only the renderer declared products may be listed');
      assert.deepEqual(partial.files.map(file => file.relativePath).sort(),
        f.products.map(product => relative(f.cwd, join(f.root, product.path))).sort());
      for (const file of partial.files) {
        assert.match(file.relativePath, /^media-output\/run-iSi1Ej\//);
        assert.match(file.sha256, /^[a-f0-9]{64}$/);
      }
      for (const evidenceFile of f.evidence) {
        assert.ok(!partial.files.some(file => file.relativePath.endsWith('/' + evidenceFile.path)), 'process evidence must not be listed');
      }
      const hostCard = await cold.readDeliveryCard({ accountKey: f.ownerKey, taskId: f.task.taskId, workId: f.workId, version: 2 });
      assert.equal(hostCard.complete, false);
      assert.deepEqual(hostCard.artifacts, []);
    } finally { cold.close(); }
  }
  assert.equal(createHash('sha256').update(await readFile(ledgerPath)).digest('hex'), ledgerBefore, 'the ledger must stay byte-identical');
  assert.deepEqual((await readdir(f.root)).sort(), rootBefore, 'the run root must stay untouched');
  assert.deepEqual((await readdir(f.recordRoot)).sort(), recordBefore, 'the member library record must stay untouched');
});
test('without this operation\'s Host stop the card keeps the proven files and never claims a stop', async t => {
  for (const [label, options, expected] of [
    ['no-host-binding', { stopEvidence: 'none' }, { stopSource: 'UNVERIFIED', failureCode: undefined, failedStage: 'registration' }],
    ['other-operation', { stopEvidence: 'other' }, { stopSource: 'UNVERIFIED', failureCode: undefined, failedStage: 'registration' }],
    ['recorded-reason', { stopEvidence: 'none', recordedCode: 'RENDER_TIMEOUT' }, { stopSource: undefined, failureCode: 'RENDER_TIMEOUT', failedStage: 'editing' }],
  ]) await t.test(label, async () => {
    const f = await fixture(t, options);
    const caller = { sessionId: f.task.sessionId };
    const cold = f.open();
    try {
      const result = await cold.call({ action: 'detail', projection: 'basic', workId: f.workId, version: 2, ownerEpoch: 'epoch' }, caller);
      const work = result.work;
      assert.equal(work.status, 'FAILED', 'the proven unaccepted state is still displayed');
      assert.equal(work.versions.find(row => row.version === 2).status, 'FAILED');
      assert.deepEqual(work.identities.workOperations, [], 'no operation may be reported as stopped');
      const partial = work.outcome.partialMedia;
      assert.equal(partial.files.length, 26, 'the proven file state stays listed');
      assert.equal(partial.stopSource, expected.stopSource);
      assert.equal(partial.failureCode, expected.failureCode);
      assert.equal(partial.failedStage, expected.failedStage);
      assert.deepEqual(work.outcome.artifacts, []);
      assert.deepEqual(work.delivery.artifacts, []);
      assert.deepEqual(work.publishing.items, []);
      const hostCard = await cold.readDeliveryCard({ accountKey: f.ownerKey, taskId: f.task.taskId, workId: f.workId, version: 2 });
      assert.equal(hostCard.complete, false);
      assert.deepEqual(hostCard.artifacts, []);
    } finally { cold.close(); }
  });
});
test('an unavailable stop source degrades to unverified while a fatal one fails the read', async t => {
  const degraded = await fixture(t, { stopEvidence: 'none', stopError: 'TASK_REPORT_UNAVAILABLE' });
  const cold = degraded.open();
  try {
    const result = await cold.call({ action: 'detail', projection: 'basic', workId: degraded.workId, version: 2, ownerEpoch: 'epoch' },
      { sessionId: degraded.task.sessionId });
    const partial = result.work.outcome.partialMedia;
    assert.equal(partial.stopSource, 'UNVERIFIED');
    assert.equal(partial.failureCode, undefined, 'a pending stop source states no reason of its own');
    assert.equal(partial.files.length, 26, 'the proven file state stays readable');
    const hostCard = await cold.readDeliveryCard({ accountKey: degraded.ownerKey, taskId: degraded.task.taskId, workId: degraded.workId, version: 2 });
    assert.equal(hostCard.complete, false);
  } finally { cold.close(); }

  for (const code of ['TASK_NOT_OWNED', 'TASK_CONTROL_SERVICE_CHANGED', 'MEMBER_CHANGED']) await t.test(code, async () => {
    const fatal = await fixture(t, { stopEvidence: 'none', stopError: code });
    const service = fatal.open();
    try {
      await assert.rejects(service.call({ action: 'detail', projection: 'basic', workId: fatal.workId, version: 2, ownerEpoch: 'epoch' },
        { sessionId: fatal.task.sessionId }), { code });
    } finally { service.close(); }
  });
});
