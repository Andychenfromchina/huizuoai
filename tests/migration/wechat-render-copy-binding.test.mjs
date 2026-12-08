import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDirectHumanPublisher } from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';

const platform = 'wechat_channels';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function bindingFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'channels-copy-binding-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, 'work');
  await mkdir(work);
  const publisher = createDirectHumanPublisher({
    workspaceRoot: root,
    hostStateRoot: root,
    adapter: () => assert.fail('Local binding checks must not acquire a platform adapter'),
  });
  t.after(() => publisher.close());
  async function put(path, bytes) {
    await writeFile(join(work, path), bytes);
    return { path, sha256: digest(bytes) };
  }
  const video = await put('video.mp4', 'test video bytes');
  const cover = await put('cover.png', 'test cover bytes');
  const snapshot = { id: 'snapshot', version: 3, workId: 'work', sessionId: 'session', taskId: 'task' };
  const content = { title: '客户到了大陈马上来', subtitle: '大陈马上来' };
  const request = { snapshot, requestSha256: digest('request'), content };
  const row = { covers: { portrait_3_4: cover, landscape_4_3: cover } };
  const manifest = { schema_version: 'baishang-video-settings-manifest.v1', package_id: 'edition-3',
    snapshot, version: 3, work_id: 'work', session_id: 'session', task_id: 'task',
    request_sha256: request.requestSha256, video, platforms: { [platform]: row } };
  async function bind({ historical = false } = {}) {
    const ref = await put('render-request.json', JSON.stringify(request));
    manifest.facts = { requestFileSha256: ref.sha256 };
    await put('manifest.json', JSON.stringify(manifest));
    return publisher.readManifestBinding('work/manifest.json', [platform], { workIdentityOnly: historical });
  }
  return { put, manifest, request, row, bind, video };
}

test('a work title alone can identify the historical video but cannot bind Channels publication copy', async t => {
  const { bind, video } = await bindingFixture(t);
  assert.equal((await bind({ historical: true })).content.video_sha256, video.sha256);
  await assert.rejects(bind(), { code: 'DIRECT_PUBLISH_ASSET_MISSING' });
});

test('a short title recorded for this platform and edition binds only to its own video', async t => {
  const { request, bind, video } = await bindingFixture(t);
  request.content.platformCopy = { [platform]: { title: '陈总客户到了吗', description: '大陈马上来' } };
  assert.equal((await bind()).content.video_sha256, video.sha256);
  request.snapshot = { ...request.snapshot, version: 2 };
  await assert.rejects(bind(), { code: 'DIRECT_PUBLISH_ASSET_HASH_MISMATCH' });
});

test('a different platform’s copy cannot supply the missing Channels field', async t => {
  const { manifest, put, bind } = await bindingFixture(t);
  delete manifest.schema_version;
  manifest.platform_copy = { douyin: await put('douyin.json', JSON.stringify({ title: '陈总客户到了吗', description: '大陈马上来' })) };
  await assert.rejects(bind(), { code: 'DIRECT_PUBLISH_ASSET_MISSING' });
});

test('a registered draft can be reopened for its video even when its short title needs input', async t => {
  const { row, put, bind, video } = await bindingFixture(t);
  row.copy = await put('channels.json', JSON.stringify({ title: '客户到了', description: '大陈马上来' }));
  row.short_title_status = 'NEEDS_INPUT';
  assert.equal((await bind({ historical: true })).content.video_sha256, video.sha256);
  await assert.rejects(bind(), { code: 'DIRECT_PUBLISH_ASSET_MISSING' });
});
