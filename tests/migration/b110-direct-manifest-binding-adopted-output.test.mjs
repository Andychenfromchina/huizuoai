import test from 'node:test';
import assert from 'node:assert/strict';
import {mod} from './one-sentence-prd-t6-r1-modules.mjs';

const {directManifestBinding} = mod.pipelines;

// The field record shape (huizuo-task-record.v1) for one produced work version: the produce row
// owns the absolute manifestPath and carries the adopted output, while the publish row for the
// same path carries the manifestBinding. Values are the field record's own.
const MANIFEST = '/Users/andy/Documents/视频素材/media-output/run-b0amv4/manifest.json';
const SHA = '9b47d6c3d33fc16fb43f856ab91b25d26a071386056ca1c13c6477e0a2c570e9';
const SESSION = 'session-029ddd3a-6ec7-496b-b63d-3a66f5fb4c2a';
const TASK = 'local-44ec5d76d63be3b50c1ef8cb';
const WORK = '6b55cdf0-b461-4697-884e-0b02a9a94b6b';
const OTHER = '/Users/andy/Documents/视频素材/media-output/run-other/manifest.json';

function record({adopted = true, publishBinding = true} = {}) {
  const produceData = {
    task: {sessionId: SESSION, taskId: TASK},
    workId: WORK,
    version: 1,
    manifestPath: MANIFEST,
    manifestSha256: SHA,
    workCardBinding: null,
  };
  if (adopted) produceData.adoptedOutput = {
    task: {sessionId: SESSION, taskId: TASK},
    workId: WORK,
    version: 1,
    operationId: 'produce-3acb17cea0c7',
    requestSha256: '02c46a369638c65cc3328205185d2ea02584f949522afd2e86932281c6896a70',
    manifestSha256: SHA,
  };
  const publishData = {
    manifestPath: MANIFEST,
    task: {sessionId: SESSION, taskId: TASK},
    workId: WORK,
    version: 1,
    workCardBinding: null,
  };
  if (publishBinding) publishData.manifestBinding = {owner: '742b5f6adb022fa2baa57f031c8b099ace741d6d0112e22c493280a77e87e60f', manifests: {[MANIFEST]: SHA}};
  return {
    schema: 'huizuo-task-record.v1',
    session: '064fe90ecdc3642d',
    identity: {sessionId: SESSION, taskId: TASK, workId: WORK, latestVersion: 1},
    versions: [{version: 1, taskId: TASK, sessionId: SESSION, workId: WORK, manifestPath: MANIFEST, redoOf: null}],
    pipelines: {
      'produce:4a83f21d0d95': {kind: 'produce', data: produceData},
      'publish:46a7df6c1277': {kind: 'publish', data: publishData},
      'produce:ad39d64db9e5': {kind: 'produce', data: {manifestPath: null, workCardBinding: null}},
    },
  };
}

test('directManifestBinding: the produce row that owns the path still yields this task binding', () => {
  const rec = record();
  assert.equal(rec.pipelines['produce:4a83f21d0d95'].data.adoptedOutput.manifestSha256,
    rec.pipelines['publish:46a7df6c1277'].data.manifestBinding.manifests[MANIFEST]);
  assert.deepEqual(directManifestBinding(rec, MANIFEST),
    {sessionId: SESSION, taskId: TASK, workId: WORK, version: 1, sha256: SHA});
});

test('directManifestBinding: a path this task never registered stays null', () => {
  assert.equal(directManifestBinding(record(), OTHER), null);
});

test('directManifestBinding: the adopted output alone still binds when no row carries a manifestBinding', () => {
  assert.deepEqual(directManifestBinding(record({publishBinding: false}), MANIFEST),
    {sessionId: SESSION, taskId: TASK, workId: WORK, version: 1, sha256: SHA});
});

test('directManifestBinding: the publish row manifestBinding alone still binds', () => {
  assert.deepEqual(directManifestBinding(record({adopted: false}), MANIFEST),
    {sessionId: SESSION, taskId: TASK, workId: WORK, version: 1, sha256: SHA});
});

test('directManifestBinding: no digest source for this path is refused, never guessed', () => {
  assert.equal(directManifestBinding(record({adopted: false, publishBinding: false}), MANIFEST), null);
});
