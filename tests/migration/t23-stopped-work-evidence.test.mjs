import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { hash, receiptFixture } from './clean-frame-render-receipt.test.mjs';

const { createVideoWorks } = await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const { VideoWorkStore, digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');

test('a verified stopped render keeps its local file without putting it in the work artifacts', async t => {
  const f = await receiptFixture(t);
  const target = { kind: 'cover', platform: 'douyin', orientation: 'vertical' };
  const cover = f.receipt.artifacts.find(file => file.kind === 'cover');
  const source = { kind: 'video', path: join(f.cwd, 'source.mp4'), sha256: f.receipt.artifacts[0].parentSha256 };
  const accountOwner = { memberId: 'fixture', platformOrigin: 'https://fixture.invalid' };
  const ownerKey = digest(accountOwner);
  const task = { sessionId: 'session', taskId: 'task' };
  const header = { id: task.sessionId, cwd: f.cwd, accountOwner };
  const binding = { workId: 'work', displayId: 'work', operationId: 'stopped', reservationId: 'reservation' };
  const snapshotIdentity = { ...binding, id: 'stop-snapshot', ownerKey, ...task, version: 2 };
  const unsignedSnapshot = { ...snapshotIdentity, targets: [target] };
  const snapshot = { ...unsignedSnapshot, sha256: digest(unsignedSnapshot) };
  const unsignedRequest = { schemaVersion: 1, mode: 'final', outputRoot: f.run, snapshot, source, content: {}, runtime: {} };
  const requestSha256 = digest(unsignedRequest);
  const request = { ...unsignedRequest, requestSha256 };
  const requestPin = await f.put('render-request.json', request);
  await f.put('host-request.json', request);
  const snapshotPin = await f.put('snapshot.json', snapshot);
  const stageBinding = {
    snapshot: { ...snapshotIdentity, sha256: snapshot.sha256 },
    target, requestSha256, mode: 'final',
  };
  const stage = {
    schemaVersion: 1, status: 'RENDERED_LOCAL', mode: 'final', snapshotId: snapshot.id,
    snapshotSha256: snapshot.sha256, requestSha256, requestFileSha256: requestPin.sha256,
    sourceSha256: source.sha256, target, binding: stageBinding, artifacts: [cover],
    measurements: { targets: [{ target, canvas: { width: cover.width, height: cover.height } }] },
    asrAccuracy: 'UNVERIFIED', warnings: [],
  };
  const failure = {
    status: 'FAILED_NOT_ACCEPTED', code: 'RENDER_CANCELLED', stage: 'cover',
    snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, requestSha256, requestFileSha256: requestPin.sha256,
  };
  const stageFile = await f.put('render-stage-01.json', stage);
  const failureFile = await f.put('render-failure.json', failure);
  const mediaFailure = {
    outputRoot: f.run, snapshot: { id: snapshot.id, sha256: snapshot.sha256, path: snapshotPin.path, file_sha256: snapshotPin.sha256 },
    requestSha256, requestFileSha256: requestPin.sha256,
    failure: { ...failure, evidence: failureFile }, stages: [{ ...stage, evidence: stageFile }],
  };
  const versionSnapshot = { task, source, targets: [target], content: {}, runtime: {} };
  const requestDigest = digest(versionSnapshot);
  const version = {
    version: 2, kind: 'repair', status: 'PROCESSING', operationId: binding.operationId,
    baseVersion: 1, identities: { workActionRequest: { action: 'repair', workId: binding.workId, version: 1, operationId: binding.operationId } },
    reservationId: binding.reservationId, requestDigest, snapshot: versionSnapshot, artifacts: [], diagnostics: [], publishing: [],
  };
  const earlier = { version: 1, kind: 'make', status: 'COMPLETED', operationId: 'previous', requestDigest: digest({ task }), artifacts: [] };
  const bindings = {
    root: join(f.cwd, 'private'), session: () => header,
    captureOwner: () => ({ accountOwner, ownerEpoch: 'epoch', assertCurrent() {} }),
  };
  const caller = { sessionId: task.sessionId };
  const store = new VideoWorkStore(join(bindings.root, 'video-works'));
  await store.update(ownerKey, () => {}, state => {
    state.works[binding.workId] = { workId: binding.workId, displayId: binding.displayId, title: '本地作品',
      cwd: f.cwd, task, grants: { [task.sessionId]: { enabled: true, revision: 1 } }, versions: [earlier, version] };
  });
  const open = () => createVideoWorks({
    getBindings: () => bindings,
    workspaceRoot: f.cwd,
    sessionQuery: { listSessions: async () => [header], readSession: async () => ({ session: header, events: [], inheritedEventCount: 0 }) },
  });
  const service = open();
  t.after(() => service.close());
  const input = {
    eventId: 'stop-original', operationId: binding.operationId, workId: binding.workId,
    version: 2, requestDigest, kind: 'failed', at: '2026-12-05T08:12:45.000Z',
    payload: { code: failure.code, mediaFailure },
  };
  await service.ingestExecution(input, caller);
  assert.equal((await service.ingestExecution(input, caller)).replayed, true);
  await assert.rejects(service.ingestExecution({ ...input, eventId: 'late-failure',
    payload: { code: 'RENDER_FAILED' },
  }, caller), { code: 'RENDER_CANCELLED' });
  for (let index = 0; index < 100; index++) {
    await service.ingestExecution({ ...input, eventId: `diagnostic-${index}`, kind: 'diagnostic',
      payload: { code: 'DIAGNOSTIC_AFTER_STOP' },
    }, caller);
  }
  const state = await store.read(ownerKey, () => {});
  const versions = state.works[binding.workId].versions;
  assert.equal(versions.length, 2);
  assert.deepEqual(versions[0], earlier);
  assert.equal(versions[1].status, 'FAILED');
  assert.deepEqual(versions[1].partialMedia, mediaFailure, JSON.stringify(versions[1].diagnostics));
  assert.deepEqual(versions[1].artifacts, []);
  assert.equal(hash(await readFile(join(f.run, cover.path))), cover.sha256);
  service.close();

  // An older client may already have written the stopped artifact to the ledger.
  const relativePath = relative(f.cwd, join(f.run, cover.path));
  await store.update(ownerKey, () => {}, current => {
    current.works[binding.workId].versions[1].artifacts = [{ kind: 'image', path: relativePath, sha256: cover.sha256 }];
  });

  for (let reopen = 0; reopen < 2; reopen++) {
    const cold = open();
    try {
      const result = await cold.call({ action: 'detail', projection: 'basic', workId: binding.workId,
        version: 2, ownerEpoch: 'epoch' }, caller);
      const work = result.work;
      assert.equal(work.selectedVersion, 2);
      assert.equal(work.identities.workOperations[0].operationId, binding.operationId);
      assert.equal(work.identities.workOperations[0].failureCode, 'RENDER_CANCELLED');
      assert.deepEqual(work.outcome.partialMedia.completedTargets, [target]);
      assert.deepEqual(work.outcome.partialMedia.files, [{ relativePath, sha256: cover.sha256 }]);
      assert.deepEqual(work.outcome.artifacts, []);
      assert.deepEqual(work.delivery.artifacts, []);
      assert.deepEqual(work.publishing.items, []);
      const hostCard = await cold.readDeliveryCard({ accountKey: ownerKey, taskId: task.taskId, workId: binding.workId, version: 2 });
      assert.equal(hostCard.complete, false);
      assert.deepEqual(hostCard.artifacts, []);
      await assert.rejects(cold.ingestExecution({ ...input, eventId: 'late-render', kind: 'media_completed',
        payload: { artifacts: [{ kind: 'image', path: relativePath, sha256: cover.sha256 }] },
      }, caller), { code: 'RENDER_CANCELLED' });
    } finally { cold.close(); }
  }
});
