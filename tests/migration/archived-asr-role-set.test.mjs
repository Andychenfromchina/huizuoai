import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { matchesSealedAsrRoles } from '../../app/input/preset/skills/video-ip-editing/scripts/asr-adapter.mjs';

test('archived ASR reads match complete unsigned or sealed role sets and the current worker bytes', async () => {
  const input = '/汇作AI.app/Contents/Resources/baishang-entry/app/input/';
  const manifestPath = input + 'packages/dsh-asr-runtime-darwin-arm64/manifest.json';
  const workerPath = input + 'preset/skills/video-ip-editing/scripts/transcribe_installed_small.py';
  const ffprobePath = input + 'packages/dsh-media-runtime-darwin-arm64/bin/ffprobe';
  const worker = new URL('../../app/input/preset/skills/video-ip-editing/scripts/transcribe_installed_small.py', import.meta.url);
  const currentWorker = createHash('sha256').update(await readFile(worker)).digest('hex');
  const oldWorker = 'b6be629e8cc7f61e8d058a1cd9f42f503d7b11716987af2f506217f8eca110aa';
  const raw = {
    runtimeManifest: { path: '/Applications' + manifestPath, sha256: '36d7f70c49ac42907c3e0472e5cc95f24993ce799dbed3034dd203099fccf15a' },
    worker: { path: '/Applications' + workerPath, sha256: oldWorker },
    ffprobe: { path: '/Applications' + ffprobePath, sha256: '61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8' },
  };
  const sealed = {
    ...raw,
    runtimeManifest: { ...raw.runtimeManifest, sha256: 'ec6e9a88b4af34511a72a5121fea7213117e72f2f91b073f15c116797ecd39a1' },
    ffprobe: { ...raw.ffprobe, sha256: '16b887dfa47e1a6e68fdfc82a338620ee4b96c500ffe24cc5571bb01bc9b241a' },
  };
  const current = {
    runtimeManifest: { ...sealed.runtimeManifest, path: '/candidate' + manifestPath },
    worker: { path: '/candidate' + workerPath, sha256: currentWorker },
    ffprobe: { ...sealed.ffprobe, path: '/candidate' + ffprobePath },
  };
  const matches = (previous, installed) => matchesSealedAsrRoles(previous, installed, Object.keys(raw));
  assert.equal(matches(raw, current), true);
  assert.equal(matches(sealed, current), true);
  assert.equal(matches({ ...raw, ffprobe: sealed.ffprobe }, current), false);
  assert.equal(matches({ ...raw, worker: { ...raw.worker, path: current.worker.path } }, current), false);
  assert.equal(matches(raw, { ...current, worker: { ...current.worker, sha256: oldWorker } }), false);
});
