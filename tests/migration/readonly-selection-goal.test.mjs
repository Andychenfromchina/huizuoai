import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createHost, createWorld, loadHost } from './helpers/pipeline-fake-host.mjs';

const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));

test('read a saved selectionGoal even when media execution is unavailable', async t => {
  const world = createWorld();
  const host = createHost(mod, world);
  t.after(() => rmSync(host.userData, { recursive: true, force: true }));
  const request = { source: '/materials/a.mp4', title: 'fixture', selectionGoal: '保留开场原句' };
  const first = await host.call('produce_video', request);
  assert.equal(first.action, 'selectionPrepared', JSON.stringify(first));
  let checks = 0;
  host.services.set('baishangReadiness', { check() {
    checks++;
    return { schema_version: 'huizuo-readiness.v1', state: 'blocked', items: [
      { id: 'local_media', code: 'MEDIA_DEPENDENCY_UNAVAILABLE', state: 'blocked' },
    ] };
  } });
  const before = world.calls.length;
  const replay = await host.call('produce_video', request);
  assert.equal(replay.action, 'selectionPrepared', JSON.stringify(replay));
  assert.deepEqual(replay.selection, first.selection);
  assert.equal(checks, 0);
  const calls = world.calls.slice(before);
  assert(calls.some(call => call.name === 'video_settings' && call.args.request?.action === 'readPreparation'));
  assert.equal(calls.filter(call => call.name === 'video_settings_render').length, 0);

  const another = await host.call('produce_video', { ...request, selectionGoal: '另选另一段', newVersion: true });
  assert.notEqual(another.action, 'selectionPrepared');
  assert(checks > 0, JSON.stringify(another));
  assert.equal(world.calls.slice(before).filter(call => call.name === 'video_settings_render').length, 0);
});
