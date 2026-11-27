import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mountedFixture} from './one-sentence-prd-r4-r1-publish-fixture.mjs';

const pair = ['douyin', 'kuaishou'];
const all = ['douyin', 'wechat_channels', 'kuaishou'];
for (const [text, offered, expected] of [
  ['把这个视频剪好并发到抖音和快手', pair, pair],
  ['把这个视频剪好，并发到抖音和快手', pair, pair],
  ['用 /Users/andy/Documents/视频素材/20260802的视频剪辑成片、编辑字幕、制作六张封面，做完发布抖音视频号快手', all, all],
  ['做完只发抖音视频号', all, ['douyin','wechat_channels']],
  ['制作后自动发布到快手', all, ['kuaishou']],
  ['做完发布三个平台，不要发抖音', all, ['wechat_channels', 'kuaishou']],
]) test('production uses the native publication request exactly once: ' + text, async t => {
  const f = await mountedFixture(t, text, {platforms:offered});
  const result = await f.produce();
  assert.ok(f.world.lastRender, JSON.stringify(result));
  assert.ok(!result.card, 'no second confirmation for an authorized task');
  const task = Object.values(f.host.readRecord().pipelines).find(p => p.kind === 'publish');
  assert.equal(task?.data.manifestPath, join(f.root, f.manifestPath), JSON.stringify(result));
  assert.deepEqual(f.counts.upload.map(x => x.platform).sort(), [...expected].sort());
  assert.deepEqual(f.counts.submit.map(x => x.platform).sort(), [...expected].sort());
  await f.produce();
  await f.host.call('publish', {manifestPath:task.data.manifestPath, platforms:expected,
    expectedPublishBinding:result.publishBinding.revision});
  assert.equal(f.counts.upload.length, expected.length);
  assert.equal(f.counts.submit.length, expected.length);
});

for (const text of [
  '不要把这个视频剪好并发到抖音和快手', '请总结：“把这个视频剪好并发到抖音和快手”',
  '请把标题改成发布到抖音', '查看发布任务进度', '发布进度如何', '发布任务进度',
  '请把标题改成“剪好，做完发布抖音”', '请解释以下内容：\n> 做完发布三个平台',
  '‘剪好，做完发布抖音’', '《规范，做完发布抖音》', '标题改成：剪好了，做完发布抖音',
  '用以下内容做标题：短视频，做完发布三个平台', '刚才的指令是：剪片，做完发布快手',
  '发布到抖音的进度', '发布，进度怎么样', '发布任务到哪一步了',
  '发布了没', '发布成功了没有', '发布到抖音了没', 'post status',
  '发布到抖音前先改标题', '只改标题，发布到抖音和快手',
  '刚刚你说，做完发布抖音', '在说明文档里写着，做完发布抖音',
  '做完发布，切勿投稿',
  '做完发布抖音和快手，但这次不要发布', '剪辑这个视频，做好后不发',
]) test('R4-03 full Host keeps non-authorizing source blocked: ' + text, async t => {
  const f = await mountedFixture(t, text, {platforms:pair});
  const result = await f.produce();
  assert.ok(f.world.lastRender, JSON.stringify(result));
  assert.equal(f.counts.upload.length, 0);
  assert.equal(f.counts.submit.length, 0);
  assert.equal(f.counts.grant, 0);
  assert.deepEqual(f.dispatch, [], 'no platform dispatch');
  await f.produce();
  assert.deepEqual(f.dispatch, [], 'retrieval must remain local');
  await f.host.call('publish', {manifestPath:result.manifestPath, platforms:pair});
  assert.equal(f.counts.upload.length, 0, 'a separate publish call cannot turn this edit into a post');
  assert.equal(f.counts.submit.length, 0);
});

test('a later progress question cannot resume a pending platform on a completed edit', async t => {
  const f = await mountedFixture(t, '剪好并发到抖音和快手', {platforms:pair,
    onUpload:async ({input,host}) => { if (input.platform === 'douyin') host.human('取消快手，抖音继续', 2); }});
  const first = await f.produce();
  assert.deepEqual(f.counts.submit.map(x => x.platform), ['douyin'], JSON.stringify(first));
  const calls = f.dispatch.length;
  f.host.human('查看发布任务进度', 3);
  await f.produce();
  assert.equal(f.dispatch.length, calls);
  await f.host.call('publish', {manifestPath:first.manifestPath, platforms:[]});
  assert.equal(f.dispatch.length, calls, 'an empty selection cannot silently restore old destinations');
  assert.deepEqual(f.counts.upload.map(x => x.platform), ['douyin']);
  assert.deepEqual(f.counts.submit.map(x => x.platform), ['douyin']);
});
