import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublishStatusReadTool } from '../../app/input/packages/dsh-platform-publish/lib/tools.js';
import { classifyStatusRead, createPublishFollowups } from '../../app/input/packages/dsh-platform-publish/lib/publish-followup.js';
import { createDirectHumanPublisher, DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA, validateVisibleManagementEvidence } from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import { matchingRows, visibleWechatManagementEvidence, WECHAT_LIST_SNAPSHOT_EXPRESSION } from '../../app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js';

const submittedAt = Date.parse('2026-11-19T17:30:00+08:00');
const observedAt = Date.parse('2026-11-19T18:04:00+08:00');
const title = '苏菲把方案改成数据版故事，开头是市场年增长287%。陈总说：投资人不是不看数据，是不信数据背后没有人。';
const workMatch = { text: title.slice(0, 32), titlePrefix: [...title].slice(0, 12).join(''), submittedAt, observedAt };
const row = (text, publishedAtText) => ({ rowKey: `key:${publishedAtText}:${text.slice(0, 4)}`, text, publishedAtText, thumbnailPresent: true });

test('V1: the real online first row is uniquely matched with read evidence', () => {
  const matches = matchingRows([row(`${title}，后续完整内容`, '2026年11月19日 17:32')], workMatch);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchEvidence.timeDifferenceSeconds, 120);
  assert.equal(matches[0].matchEvidence.titlePrefix, workMatch.titlePrefix);
});

test('V2: a truncated management title still matches the 12-character prefix', () => {
  const truncated = `${title.slice(0, 20)}…`;
  const matches = matchingRows([row(truncated, '2026年11月19日 17:32')], workMatch);
  assert.equal(matches.length, 1);
});

test('V3: two similar candidates remain ambiguous rather than guessing', () => {
  const rows = [
    row(`${title}，后续完整内容`, '2026年11月19日 17:32'),
    row(`${title}，另一个版本`, '2026年11月19日 17:33'),
  ];
  assert.equal(matchingRows(rows, workMatch).length, 2);
});

test('V4: descending scan stops at the lower time bound', () => {
  const rows = [
    row('不相关标题', '2026年11月19日 16:00'),
    row(`${title}，不应被读到`, '2026年11月19日 17:32'),
  ];
  assert.equal(matchingRows(rows, workMatch).length, 0);
});

test('V5: relative timestamps are evaluated at observation time', () => {
  const relativeMatch = {...workMatch, submittedAt: Date.parse('2026-11-19T17:35:00+08:00')};
  const matches = matchingRows([row(`${title}，实时在线`, '刚刚')], relativeMatch);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].matchEvidence.timeDifferenceSeconds, 1740);
});

test('V6: rows outside the submission window are not publication proof', () => {
  const matches = matchingRows([row(`${title}，旧作品`, '2026年11月19日 16:00')], workMatch);
  assert.equal(matches.length, 0);
});

// A management refresh is a read, even when it matches a submission time.
test('an original WeChat read emits management evidence accepted by the work card',()=>{
 const text=title.slice(0,12),date='2026年11月19日 17:32',shown=text+'… '+date+' 已发布';
 const matches=matchingRows([row(shown,date)],{...workMatch,text});
 Object.assign(matches[0],{publishedAtEvidenceValid:true,status:'PUBLISHED',digest:createHash('sha256').update(shown).digest('hex')});
 const evidence=visibleWechatManagementEvidence({matches,inspectionComplete:true,listRootVerified:true,rowsScopedToList:true,rowsTruncated:false,rawVisibleRowCount:1,rowCount:1},
  {candidate:{statusRead:true,workMatch:{...workMatch,text}}},observedAt,submittedAt);
 assert.equal(evidence?.source,'STATUS_READ');assert.equal(evidence.submission_correlation,null);
 assert.equal(validateVisibleManagementEvidence(evidence,{platform:'wechat_channels',workMatchText:text,source:'STATUS_READ',now:observedAt})?.management_status,'PUBLISHED');
});

test('followup distinguishes a submitted listing from an explicit review label',()=>{
 assert.equal(classifyStatusRead({status:'SUBMITTED_PRESENT'}),'SUBMITTED_PRESENT');
 assert.equal(classifyStatusRead({status:'SUBMITTED_UNDER_REVIEW'}),'UNDER_REVIEW');
});

const platform = 'wechat_channels';
const manifestPath = 'works/current/manifest.json';
const firstWork = { package_id: 'package-a', manifest_sha256: 'a'.repeat(64), source_video_sha256: 'b'.repeat(64) };
const secondWork = { package_id: 'package-b', manifest_sha256: 'c'.repeat(64), source_video_sha256: 'd'.repeat(64) };
const completeMiss = { read_completed: true, session_verified: true, operator_verified: true,
  duplicate_found: false, list_root_verified: true, rows_truncated: false, management_proof_samples: 3,
  management_negative_proof: 'EXPLICIT_EMPTY_STABLE', list_read: { complete: true } };

async function saveOriginal(root, intentId, work, targetPlatform = platform) {
  const dir = join(root, 'direct-human-receipts');
  await mkdir(dir, { recursive: true });
  const original = { ...work, manifest_path: manifestPath, requested_platforms: [targetPlatform],
    schema_version: DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA, intent_id: intentId };
  await writeFile(join(dir, intentId + '.json'), JSON.stringify(original));
  return original;
}

test('a list observation belongs to the bytes read even when the manifest path is reused', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publish-list-work-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publisher = createDirectHumanPublisher({ workspaceRoot: root, hostStateRoot: root, adapter: {} });
  const taskId = '1'.repeat(64);
  await saveOriginal(root, taskId, secondWork);
  const stored = await publisher.taskStates.bootstrap(taskId, platform, { state: 'SUBMITTED',
    work: { package_id: secondWork.package_id, video_sha256: secondWork.source_video_sha256 },
    authorization: { kind: 'TEST' }, intentId: taskId });
  let observedWork = firstWork;
  const tool = createPublishStatusReadTool({ ...publisher,
    readStatus: async () => ({ ...observedWork, platform, manifest_path: manifestPath, inspection: completeMiss }),
    readManifestBinding: async () => ({ ...secondWork, content: { video_sha256: secondWork.source_video_sha256 } }),
  }, root);
  const exec = { agent: { session: { header: { cwd: root }, events: [] } } };
  const result = await tool.execute({ manifestPath, platform }, exec);
  assert.deepEqual(await publisher.taskStates.get(taskId, platform), stored);
  assert.equal(result.publish_task.task_id, null);

  observedWork = secondWork;
  assert.equal((await tool.execute({ manifestPath, platform }, exec)).publish_task.task_id, taskId);
  const matched = await publisher.taskStates.get(taskId, platform);
  assert.equal(matched.removal_misses.length, 1);
  assert.equal(matched.submit_actions, stored.submit_actions);
});

test('a missed listing uses the original follow-up submission before showing removal', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publish-history-work-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publisher = createDirectHumanPublisher({ workspaceRoot: root, hostStateRoot: root, adapter: {}, taskStates: false });
  const intentId = '2'.repeat(64);
  const original = await saveOriginal(root, intentId, firstWork);
  const followups = createPublishFollowups({ hostStateRoot: root, delays: [0], setTimer: () => 0,
    readStatus: async () => ({ ...firstWork, platform, intent_id: intentId, status: 'SUBMITTED_PRESENT' }) });
  t.after(() => followups.close());
  const [record] = await followups.scheduleFromResult({ ...original, results: { [platform]: { submit_attempted: true } } },
    { sessionId: 's-1', manifestPath });
  await followups.runDue(record.id);
  let observedWork = secondWork;
  const tool = createPublishStatusReadTool({ ...publisher, readStatus: async ({ intentId }) => ({
    ...observedWork, platform, manifest_path: manifestPath, intent_id: intentId, inspection: completeMiss }) }, root, undefined, { followups });
  const exec = { agent: { session: { header: { cwd: root }, events: [] } } };
  const read = async options => (await tool.execute({ platform, manifestPath, ...options }, exec)).inspection.visible_result_status;
  assert.equal(await read({}), undefined);
  observedWork = { ...firstWork, manifest_sha256: secondWork.manifest_sha256 };
  assert.equal(await read({}), undefined);
  observedWork = firstWork;
  assert.equal(await read({ intentId: '3'.repeat(64) }), undefined);
  assert.equal(await read({}), 'PLATFORM_REMOVED');
  assert.equal(await read({ intentId }), 'PLATFORM_REMOVED');
  const secondIntent = '3'.repeat(64);
  await saveOriginal(root, secondIntent, firstWork);
  await followups.schedule({ sessionId: 's-1', rootIntentId: secondIntent, platform, manifestPath });
  assert.equal(await read({}), undefined);
  assert.equal(await read({ intentId }), 'PLATFORM_REMOVED');
  await rm(join(root, 'direct-human-receipts', intentId + '.json'));
  assert.equal(await read({}), undefined);
});

test('same video and package on multiple attempts update only the identified original submission', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publish-attempt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publisher = createDirectHumanPublisher({ workspaceRoot: root, hostStateRoot: root, adapter: {} });
  const oldId = '4'.repeat(64), currentId = '5'.repeat(64), otherId = '6'.repeat(64);
  const revised = { ...firstWork, manifest_sha256: secondWork.manifest_sha256 };
  const store = publisher.taskStates;
  const work = { package_id: firstWork.package_id, video_sha256: firstWork.source_video_sha256 };
  const open = async (id, version) => {
    await saveOriginal(root, id, version);
    return store.bootstrap(id, platform, { state: 'SUBMITTED', work, authorization: { kind: 'TEST' }, intentId: id });
  };
  const old = await open(oldId, firstWork);
  await open(currentId, revised);
  const tool = createPublishStatusReadTool({ ...publisher,
    readStatus: async ({ intentId }) => ({ ...revised, platform, intent_id: intentId, manifest_path: manifestPath, inspection: completeMiss }),
    readManifestBinding: async () => ({ ...revised, content: { video_sha256: revised.source_video_sha256 } }),
  }, root);
  const exec = { agent: { session: { header: { cwd: root }, events: [] } } };
  const read = options => tool.execute({ manifestPath, platform, ...options }, exec);
  assert.equal((await read({})).publish_task.task_id, currentId);
  assert.deepEqual(await store.get(oldId, platform), old);
  const current = await store.get(currentId, platform);
  assert.equal(current.removal_misses.length, 1);
  const other = await open(otherId, revised);
  assert.equal((await read({})).publish_task.task_id, null);
  assert.deepEqual(await store.get(currentId, platform), current);
  assert.deepEqual(await store.get(otherId, platform), other);
  assert.equal((await read({ intentId: currentId })).publish_task.task_id, currentId);
  assert.equal((await store.get(currentId, platform)).removal_misses.length, 2);
  assert.deepEqual(await store.get(otherId, platform), other);
  await rm(join(root, 'direct-human-receipts', otherId + '.json'));
  assert.equal((await read({})).publish_task.task_id, null);
  assert.equal((await store.get(currentId, platform)).removal_misses.length, 2);
});

test('an explicit prior child cannot advance the current child under the same task root', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publish-child-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const publisher = createDirectHumanPublisher({ workspaceRoot: root, hostStateRoot: root, adapter: {} });
  const rootId = '7'.repeat(64), priorId = '8'.repeat(64), currentId = '9'.repeat(64);
  const platform = 'kuaishou';
  const claims = join(root, 'direct-human-claims');
  await mkdir(claims);
  for (const id of [priorId, currentId]) {
    await saveOriginal(root, id, firstWork, platform);
    await writeFile(join(claims, id + '.json'), JSON.stringify({ intent_id: id, task_root_id: rootId }));
  }
  const store = publisher.taskStates;
  const before = await store.bootstrap(rootId, platform, { state: 'SUBMITTED', intentId: currentId,
    work: { package_id: firstWork.package_id, video_sha256: firstWork.source_video_sha256 }, authorization: { kind: 'TEST' } });
  const receipt = { ...firstWork, platform, manifest_path: manifestPath, intent_id: priorId,
    status: 'PUBLISHED_VERIFIED', inspection: { final_publication_verified: true, duplicate_found: true } };
  const tool = createPublishStatusReadTool({ ...publisher, readStatus: async () => receipt }, root);
  const exec = { agent: { session: { header: { cwd: root }, events: [] } } };
  const read = () => tool.execute({ manifestPath, platform, intentId: priorId }, exec);
  assert.equal((await read()).publish_task.task_id, null);
  assert.deepEqual(await store.get(rootId, platform), before);
  Object.assign(receipt, { intent_id: currentId, requested_intent_id: priorId, task_intent_id: rootId });
  assert.equal((await read()).publish_task.task_id, rootId);
  assert.equal((await store.get(rootId, platform)).state, 'VERIFIED');
});

test('5923 V2: the caption 今天 leaves the dated management row identifiable on the original status read', t => {
  const {JSDOM} = createRequire(new URL('../../packages/client/ui-model-selection/package.json', import.meta.url))('jsdom');
  const dom = new JSDOM('<div class="post-list"><div data-v-abc><div class="list-wrapper"><div class="post-list-body"><div class="post-feed-item"><img src="thumb.jpg"></div></div></div></div></div>', {runScripts:'outside-only'});
  t.after(() => dom.window.close());
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({width:100, height:40});
  const item = dom.window.document.querySelector('.post-feed-item');
  const caption = '苏菲：合同全部签完了。大陈：他们什么反应？苏菲：说我们不按常理出牌。大陈：按常理，这公司活不到今天。#创业 #商业谈判 #职场';
  const date = '2026年11月30日 12:10';
  const readTime = Date.parse('2026-11-30T16:12:01+08:00');
  const work = {text: [...caption].slice(0,12).join(''), submittedAt:Date.parse('2026-11-30T12:10:32+08:00'), observedAt:readTime};
  const rows = label => {
    item.innerText = [caption, label, '3 0 0 0 0 置顶 分享 评论管理 修改描述和封面 可见权限 删除'].join(' ');
    return dom.window.eval(WECHAT_LIST_SNAPSHOT_EXPRESSION)({accountId:''}).rows;
  };
  const picked = rows(date);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].publishedAtText, date);
  const matches = matchingRows(picked, work);
  assert.equal(matches.length, 1);
  const visible = visibleWechatManagementEvidence({matches,inspectionComplete:true,listRootVerified:true,rowsScopedToList:true,
    rowsTruncated:false,rawVisibleRowCount:1,rowCount:1},{candidate:{statusRead:true,workMatch:work}},readTime,work.submittedAt);
  assert.equal(validateVisibleManagementEvidence(visible,{platform:'wechat_channels',workMatchText:work.text,source:'STATUS_READ',now:readTime})?.published_at_text,date);
  assert.equal(visible.management_status,'UNKNOWN'); // The list confirms presence; it displays no review or audience label.
  assert.equal(classifyStatusRead({status:'SUBMITTED_PRESENT'}),'SUBMITTED_PRESENT');
  assert.equal(matchingRows(rows(date+' 2026年11月30日 12:11'),work).length,0);
  assert.equal(matchingRows(rows(''),work).length,0);
});
