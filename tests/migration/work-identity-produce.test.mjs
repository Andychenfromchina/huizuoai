import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import './one-sentence-prd-t6-r1-modules.mjs';
import { createHost, createWorld, loadHost, SID } from './helpers/pipeline-fake-host.mjs';

const hostModules = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const FILE = { source: '/ws/a.mp4', subtitles: false };
const FOLDER = { sourceFolder: '2026-10-18', subtitles: false };

async function produceTwice(firstArgs, secondArgs) {
  const world = createWorld();
  const host = createHost(hostModules, world, { text: '帮我剪辑一下这个视频', workspace: '/ws' });
  const rec = host.records.get(SID);
  const first = await host.produce(firstArgs);
  assert.equal(first.status, 'DONE', JSON.stringify(first));
  rec.versions.push({ version: first.version });
  const before = new Set(Object.keys(rec.pipelines ?? {}));
  const second = await host.call('produce_video', secondArgs);
  const produce = Object.entries(rec.pipelines ?? {}).filter(([, row]) => row.kind === 'produce');
  const renders = world.calls.filter(call => call.name === 'video_settings_render');
  const created = Object.keys(rec.pipelines ?? {}).filter(key => !before.has(key));
  return { world, rec, first, second, produce, renders, created };
}

const inherits = produce => produce.some(([, row]) => typeof row.data?.redoOfVersion === 'number' && row.data.redoOfVersion > 0);
const noRedo = world => !/redo/i.test(JSON.stringify(world.lastRender ?? {}));
const diag = (t, payload) => t.diagnostic(JSON.stringify(payload));

test('produce behaviour: the same material by absolute path inherits the baseline version', async t => {
  const { first, produce, renders, world } = await produceTwice(FILE, { source: '/ws/a.mp4', subtitleOnly: true });
  diag(t, { firstError: first.error?.code, redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null), renders: renders.length,
    work: produce.map(([, row]) => [row.data?.workId ?? null, row.data?.version ?? null]), render: world.lastRender?.operationId ?? null });
  assert.equal(inherits(produce), true, 'a same-material subtitle revision must inherit');
  assert.ok(renders.length >= 1, 'the revision must reach video_settings_render');
});

test('produce behaviour: the same material by relative path inherits through the session cwd', async t => {
  const { produce, renders } = await produceTwice(FILE, { source: 'a.mp4', subtitleOnly: true });
  diag(t, { redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null), renders: renders.length });
  assert.equal(inherits(produce), true, 'a relative path of the same material must inherit');
  assert.ok(renders.length >= 1);
});

test('produce behaviour: a new file never inherits and starts its own work', async t => {
  const { second, produce, created, world } = await produceTwice(FILE, { source: '/ws/b.mp4', subtitleOnly: true });
  diag(t, { status: second.status, error: second.error?.code, created: created.length, redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null) });
  assert.equal(second.status, 'DONE', 'the new file must finish, not fail early');
  assert.equal(inherits(produce), false, 'a new file must not inherit the old work');
  assert.ok(created.length >= 1, 'a new produce pipeline must exist');
  assert.equal(noRedo(world), true, 'the render request must not carry a redo');
});

test('produce behaviour: a registered folder that is not the previous material never inherits', async t => {
  const { second, produce, created, world } = await produceTwice(FILE, { sourceFolder: '2026-10-18', subtitleOnly: true });
  diag(t, { status: second.status, error: second.error?.code, created: created.length, redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null) });
  assert.equal(second.status, 'DONE', 'the folder request must finish, not fail early');
  assert.equal(inherits(produce), false, 'a folder that is not the previous material must not inherit');
  assert.ok(created.length >= 1, 'a new produce pipeline must exist');
  assert.equal(noRedo(world), true, 'the render request must not carry a redo');
});

test('produce behaviour: the same source folder with an explicit revision still inherits', async t => {
  const { produce, renders } = await produceTwice(FOLDER, { sourceFolder: '2026-10-18', subtitleOnly: true });
  diag(t, { redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null), renders: renders.length });
  assert.equal(inherits(produce), true, 'the same registered folder must still inherit');
  assert.ok(renders.length >= 1);
});

test('produce behaviour: an unknown material identity never inherits', async t => {
  const { produce } = await produceTwice(FILE, { subtitleOnly: true });
  diag(t, { redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null) });
  assert.equal(inherits(produce), false, 'an unknown identity must not default to the same material');
});

test('produce behaviour: an explicit redoOfVersion still inherits', async t => {
  const { produce } = await produceTwice(FILE, { source: '/ws/b.mp4', redoOfVersion: 1 });
  diag(t, { redo: produce.map(([, row]) => row.data?.redoOfVersion ?? null) });
  assert.equal(inherits(produce), true, 'an explicit historical version pointer must inherit');
});
