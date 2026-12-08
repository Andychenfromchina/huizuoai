import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import './one-sentence-prd-t6-r1-modules.mjs';
import { createHost, createWorld, loadHost, SID } from './helpers/pipeline-fake-host.mjs';

const hostModules = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));

const SEVEN = [
  ['第一句原文', 6.46, 10.70],
  ['第二句原文', 11.44, 12.48],
  ['第三句原文', 12.48, 16.12],
  ['第四句原文', 17.42, 18.66],
  ['第五句原文', 20.98, 23.54],
  ['第六句原文', 23.54, 25.78],
  ['第七句原文', 28.06, 29.82],
];
const CUES = SEVEN.map(([text, start, end]) => ({ text, start, end }));
const SIX_COVERS = ['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform =>
  ['vertical', 'horizontal'].map(orientation => ({ platform, orientation })));

test('task 2: a V1 generation source with a registered V2 edit parent revises along V2', async t => {
  const world = createWorld();
  const host = createHost(hostModules, world, { text: '帮我剪辑一下这个视频', workspace: '/ws' });
  const rec = host.records.get(SID);
  const first = await host.produce({ source: '/ws/a.mp4', subtitles: false, title: '原作品标题' });
  assert.equal(first.status, 'DONE', JSON.stringify(first));
  rec.versions.push({ version: 2, workId: 'work-1', source: '/ws/a.mp4' });
  const seeded = Object.values(rec.pipelines ?? {}).find(row => row.kind === 'produce');
  if (seeded) seeded.data.postprocess = { ...(seeded.data.postprocess ?? {}), sourceVersion: 1 };
  const second = await host.call('produce_video', { subtitleCues: CUES, covers: SIX_COVERS, redoOfVersion: 2 });
  const pipeline = Object.values(rec.pipelines ?? {}).filter(row => row.kind === 'produce').at(-1);
  t.diagnostic(JSON.stringify({ status: second.status, error: second.error?.code ?? null,
    sourceVersion: pipeline?.data?.sourceVersion ?? null, editBaseVersion: pipeline?.data?.editBaseVersion ?? null,
    baseline: pipeline?.data?.baseline ?? null, redoOfVersion: pipeline?.data?.redoOfVersion ?? null,
    generation: world.calls.filter(call => call.name === 'ark_generation_execute').length,
    renders: world.calls.filter(call => call.name === 'video_settings_render').length }));
  assert.equal(second.error, undefined);
  assert.equal(pipeline.data.sourceVersion, 1, 'the generation source stays V1');
  assert.equal(pipeline.data.editBaseVersion, 2, 'the edit parent is the registered V2');
  assert.equal(pipeline.data.baseline, 2, 'the revision runs along V2');
  assert.equal(pipeline.data.redoOfVersion, 2, 'the redo pointer is V2');
  assert.equal(world.calls.filter(call => call.name === 'ark_generation_execute').length, 0, 'supplier Create must be zero');
  assert.equal(world.calls.filter(call => ['platform_publish_confirm', 'platform_publish_submit'].includes(call.name)).length, 0);
  const rendered = JSON.stringify(world.lastRender ?? {});
  for (const [text, start, end] of SEVEN) {
    assert.ok(rendered.includes(text), 'sentence must reach the render request: ' + text);
    assert.ok(rendered.includes(String(start)) && rendered.includes(String(end)), 'timecode must reach the render request: ' + text);
  }
  for (const target of SIX_COVERS) {
    assert.ok(rendered.includes(target.platform) && rendered.includes(target.orientation), 'cover target must be complete: ' + target.platform + '/' + target.orientation);
  }
});

// Host 参数绑定证据：真实引擎的漂移拒绝由 task2-real-snapshot-validation.test.mjs 覆盖，
// 这里只证明 Host 把 V2 父版确实传给了 render，而不是让 fake 自行抛 SNAPSHOT_CHANGED。
test('task 2: the Host sends the V2 edit parent to render', async t => {
  const world = createWorld();
  const host = createHost(hostModules, world, { text: '帮我剪辑一下这个视频', workspace: '/ws' });
  const rec = host.records.get(SID);
  const first = await host.produce({ source: '/ws/a.mp4', subtitles: false, title: '原作品标题' });
  assert.equal(first.status, 'DONE', JSON.stringify(first));
  rec.versions.push({ version: 2, workId: 'work-1', source: '/ws/a.mp4' });
  const seeded = Object.values(rec.pipelines ?? {}).find(row => row.kind === 'produce');
  if (seeded) seeded.data.postprocess = { ...(seeded.data.postprocess ?? {}), sourceVersion: 1 };
  const second = await host.call('produce_video', { subtitleCues: CUES, covers: SIX_COVERS, redoOfVersion: 2 });
  const pipeline = Object.values(rec.pipelines ?? {}).filter(row => row.kind === 'produce').at(-1);
  const render = world.lastRender ?? {};
  t.diagnostic(JSON.stringify({ status: second.status, error: second.error?.code ?? null,
    sourceVersion: pipeline?.data?.sourceVersion ?? null, editBaseVersion: pipeline?.data?.editBaseVersion ?? null,
    baseline: pipeline?.data?.baseline ?? null, renderRedo: render.redoOfVersion ?? null }));
  assert.equal(second.error, undefined);
  assert.equal(pipeline.data.sourceVersion, 1);
  assert.equal(pipeline.data.editBaseVersion, 2);
  assert.equal(pipeline.data.baseline, 2);
  assert.equal(render.redoOfVersion, 2, 'the Host must pass the V2 parent to render');
});

test('task 2: a missing registered edit parent is refused read-only', async t => {
  const world = createWorld();
  const host = createHost(hostModules, world, { text: '帮我剪辑一下这个视频', workspace: '/ws' });
  const rec = host.records.get(SID);
  const first = await host.produce({ source: '/ws/a.mp4', subtitles: false, title: '原作品标题' });
  assert.equal(first.status, 'DONE', JSON.stringify(first));
  rec.versions.length = 0;
  const second = await host.call('produce_video', { source: '/ws/a.mp4', subtitleCues: CUES, covers: SIX_COVERS });
  t.diagnostic(JSON.stringify({ status: second.status, error: second.error?.code ?? null,
    renders: world.calls.filter(call => call.name === 'video_settings_render').length }));
  assert.equal(second.error?.code, 'EDIT_BASE_VERSION_UNRESOLVED');
  assert.equal(world.calls.filter(call => call.name === 'ark_generation_execute').length, 0);
});

test('task 2: the current generated-source recovery keeps the V2 edit parent', async t => {
  const world = createWorld();
  const host = createHost(hostModules, world, { text: '帮我剪辑一下这个视频', workspace: '/ws' });
  const rec = host.records.get(SID);
  const first = await host.produce({ source: '/ws/a.mp4', subtitles: false, title: '原作品标题' });
  assert.equal(first.status, 'DONE', JSON.stringify(first));
  rec.versions.push({ version: 2, workId: 'work-1', source: '/ws/a.mp4' });
  const seeded = Object.values(rec.pipelines ?? {}).find(row => row.kind === 'produce');
  seeded.data.postprocess = { ...(seeded.data.postprocess ?? {}), sourceVersion: 1 };
  let injected = false;
  const execute = host.ctx.tools.execute;
  host.ctx.tools.execute = async input => {
    if (!injected && input.name === 'video_settings' && input.arguments?.request?.action === 'read') {
      const current = Object.values(rec.pipelines ?? {}).filter(row => row.kind === 'produce').at(-1);
      if (current && current !== seeded) {
        current.data.generatedSourceBase = {
          version: 1,
          workId: 'work-1',
          task: seeded.data.task,
          sha256: createHash('sha256').update('/ws/a.mp4').digest('hex'),
        };
        injected = true;
      }
    }
    return execute(input);
  };
  const second = await host.call('produce_video', { subtitleCues: CUES, covers: SIX_COVERS, redoOfVersion: 2 });
  const pipeline = Object.values(rec.pipelines ?? {}).filter(row => row.kind === 'produce').at(-1);
  const render = world.lastRender ?? {};
  t.diagnostic(JSON.stringify({ status: second.status, error: second.error?.code ?? null, injected,
    generatedSourceVersion: pipeline?.data?.generatedSourceBase?.version ?? null,
    sourceVersion: pipeline?.data?.sourceVersion ?? null, editBaseVersion: pipeline?.data?.editBaseVersion ?? null,
    baseline: pipeline?.data?.baseline ?? null, renderRedo: render.redoOfVersion ?? null }));
  assert.equal(second.error, undefined);
  assert.equal(injected, true, 'the current pipeline must enter the generatedSourceBase branch');
  assert.equal(pipeline.data.generatedSourceBase.version, 1);
  assert.equal(pipeline.data.sourceVersion, 1);
  assert.equal(pipeline.data.editBaseVersion, 2);
  assert.equal(pipeline.data.baseline, 2, 'the later baseline write must not clobber the V2 parent');
  assert.equal(render.redoOfVersion, 2);
});
