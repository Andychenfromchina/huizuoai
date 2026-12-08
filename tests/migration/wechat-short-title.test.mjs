import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.R29_SOURCE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const source = path => pathToFileURL(join(root, path)).href;
// Reuse the existing real Engine dependency/import setup, without introducing a second mock Engine.
await import(source('tests/migration/generation-cover-input.test.mjs'));
const { VideoSettingsEngine, validatePlatformCopy } = await import(source('packages/settings/video-settings/src/engine.ts'));
const { safeError } = await import(source('packages/settings/video-settings/src/validation.ts'));
const { readStructuredPublishCopy, assertPublishCopyFields, wechatRenderCopySource, copyAssetText, checkCopyLimits } = await import(source('app/input/packages/dsh-platform-publish/lib/publish-copy.js'));
const { parseWechatCopy } = await import(source('app/input/packages/dsh-platform-publish/lib/adapters/wechat-channels.js'));
const { assertCopyWithinLimits, DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA } = await import(source('app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js'));
const { validateJsonSchemaValue } = await import(source('packages/core/tools/lib/types/json-schema.js'));
const { TOOL_DEFS } = await import(source('app/agent-host/lib/pipelines.mjs'));
const { videoSettingsRenderParameters } = await import(source('packages/settings/video-settings/src/tool-schema.js'));
const { publishFixture } = await import(source('tests/migration/one-sentence-prd-t6-r1-publish-fixture.mjs'));

// Actual V4 short title; no normal manifest or original file is changed by this test.
const actualTitle = '深夜的办公室，白衬衫还没脱';
const revisedTitle = '深夜的办公室 白衬衫还没脱';
const description = '22:41 的办公室，白衬衫还没换。\n#职场日常 #深夜';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const copyError = error => error?.code === 'DIRECT_PUBLISH_COPY_FORMAT_INVALID'
  && /本产品规则不得含标点/.test(error.message) && /空格/.test(error.message);

test('WC short title: actual source generation rejects punctuation with a public revision hint', () => {
  const input = { wechat_channels: { title: actualTitle, description } }, before = structuredClone(input);
  let rejected;
  assert.throws(() => validatePlatformCopy(input), error => { rejected = error; return error.code === 'WECHAT_SHORT_TITLE_PUNCTUATION_INVALID'; });
  assert.match(safeError(rejected).message, /本产品规则不得含标点/);
  assert.match(safeError(rejected).message, /空格/);
  assert.deepEqual(input, before);
});

test('WC short title: the product punctuation rule covers Unicode P only', () => {
  for (const mark of ['，', ',', '。', ':', '“', '”', '《', '》', '?', '？', '—', '_']) {
    assert.throws(() => validatePlatformCopy({ wechat_channels: { title: `深夜${mark}办公室`, description } }), { code: 'WECHAT_SHORT_TITLE_PUNCTUATION_INVALID' });
    assert.throws(() => assertPublishCopyFields({ title: `深夜${mark}办公室`, description }, 'wechat_channels'), copyError);
  }
  // Symbols are not silently added to this rule. Descriptions keep their punctuation.
  const valid = { title: '办公室 + 22℃', description };
  assert.doesNotThrow(() => validatePlatformCopy({ wechat_channels: valid }));
  assert.doesNotThrow(() => assertPublishCopyFields(valid, 'wechat_channels'));
});

test('WC short title: structured aliases and adapter plain text share the rejection', () => {
  for (const key of ['title', 'short_title', 'shortTitle']) {
    const text = JSON.stringify({ [key]: actualTitle, description });
    assert.throws(() => readStructuredPublishCopy('wechat_channels', text), copyError);
    assert.throws(() => parseWechatCopy(text), copyError);
  }
  assert.throws(() => parseWechatCopy(`短标题：${actualTitle}\n描述：${description}`), copyError);
});

test('WC short title: explicit revision passes unchanged and other platforms retain punctuation', () => {
  assert.deepEqual(readStructuredPublishCopy('wechat_channels', JSON.stringify({ short_title: revisedTitle, description })), { title: revisedTitle, description });
  assert.deepEqual(parseWechatCopy(`短标题：${revisedTitle}\n描述：${description}`), { shortTitle: revisedTitle, description: description.replace(/\s+/gu, ' ').trim() });
  for (const platform of ['douyin', 'kuaishou']) {
    const fields = { title: actualTitle, description };
    assert.doesNotThrow(() => validatePlatformCopy({ [platform]: fields }));
    assert.deepEqual(readStructuredPublishCopy(platform, JSON.stringify(fields)), fields);
    assert.doesNotThrow(() => assertPublishCopyFields(fields, platform));
  }
  assert.doesNotThrow(() => assertPublishCopyFields({ title: actualTitle, description }));
});

test('WC short title: actual publisher copy-file consumer rejects JSON and plain text without mutation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wc-short-copy-')); t.after(() => rm(dir, { recursive: true, force: true }));
  for (const text of [JSON.stringify({ short_title: actualTitle, description }), `短标题：${actualTitle}\n描述：${description}`]) {
    const file = join(dir, 'copy.txt'); await writeFile(file, text);
    const loaded = { baseDir: dir, manifest: { platforms: { wechat_channels: { copy: { path: 'copy.txt', sha256: digest(text) } } } } };
    await assert.rejects(assertCopyWithinLimits(loaded, ['wechat_channels']), copyError);
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

test('WC short title: real native publisher refuses before confirmation upload or submit', async t => {
  const f = publishFixture(t, '请把这条作品发布到视频号', { platforms: ['wechat_channels'] });
  const manifestPath = join(f.exec.agent.session.header.cwd, f.manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const path = join(f.exec.agent.session.header.cwd, 'work', manifest.platforms.wechat_channels.copy.path);
  const text = JSON.stringify({ title: actualTitle, description }); await writeFile(path, text);
  manifest.platforms.wechat_channels.copy.sha256 = digest(text); await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(f.direct(), copyError);
  assert.equal(f.counts.confirm, 0); assert.equal(f.counts.upload.length, 0); assert.equal(f.counts.submit.length, 0);
  assert.equal(await readFile(path, 'utf8'), text);
});

test('TC-054 measures the confirmed Channels mixed-title boundaries before publication', () => {
  const cases = [
    ['中A1 文', false], ['中A1 文X', false], ['中A1 文XY', true], ['中A1 文' + 'X'.repeat(11), true],
    ['中A1 文' + 'X'.repeat(12), true], ['A'.repeat(32), true], ['A'.repeat(33), false],
    ['原'.repeat(15) + 'AB', true], ['原'.repeat(15) + 'ABC', false],
    ['中A1 文' + 'X'.repeat(25), true], ['中A1 文' + 'X'.repeat(26), false],
  ];
  for (const [title, valid] of cases) {
    const raw = JSON.stringify({short_title:title, description});
    if (valid) {
      assert.equal(readStructuredPublishCopy('wechat_channels',raw).title,title);
      assert.equal(parseWechatCopy(raw).shortTitle,title);
    } else {
      assert.throws(()=>parseWechatCopy(raw),{code:'PUBLISH_COPY_LIMIT_EXCEEDED',external_writes_performed:false});
    }
    assert.equal(readStructuredPublishCopy('wechat_channels',raw,{validatePublication:false}).title,title);
  }
});

test('Channels flags the original eleven special-character titles only on the affected field', () => {
  const titles = ['é', 'α', 'Ａ', 'ー'].flatMap(char => ['原'.repeat(15) + char, char.repeat(6)]);
  titles.push('🙂'.repeat(6), '𠮷'.repeat(6), 'é'.repeat(6));
  for (const title of titles) {
    const fields = { title, description };
    const raw = JSON.stringify(fields);
    const rejected = e => e.code === 'DIRECT_PUBLISH_COPY_FORMAT_INVALID' &&
      e.platform === 'wechat_channels' && e.field === 'short_title' && /特殊字符/.test(e.message);
    assert.throws(() => readStructuredPublishCopy('wechat_channels', raw), rejected);
    assert.throws(() => parseWechatCopy('短标题：' + title + '\n描述：' + description), rejected);
    assert.equal(readStructuredPublishCopy('wechat_channels', raw, {validatePublication:false}).title, title);
    for (const platform of ['douyin', 'kuaishou']) assert.doesNotThrow(() => assertPublishCopyFields(fields, platform));
    assert.doesNotThrow(() => assertPublishCopyFields({title:'六个字的短标题',description:title}, 'wechat_channels'));
  }
  for (const title of ['测试漢字龥有效', '室外温度+20℃', '中文　空格用法']) {
    assert.equal(parseWechatCopy(JSON.stringify({title,description})).shortTitle, title);
  }
});

test('fresh WeChat titles use the compose field width and preserve the original Unicode text', () => {
  for (const [cluster, halfSlots] of [['一', 2], ['𠮷', 4], ['👨‍👩‍👧‍👦', 22], ['é', 3]]) {
    const atLimit = 'A'.repeat(32 - halfSlots) + cluster;
    const longTitle = atLimit + '字';
    const fields = title => JSON.stringify({ short_title: title, description });
    assert.deepEqual(checkCopyLimits('wechat_channels', {short_title:atLimit}), []);
    assert.equal(readStructuredPublishCopy('wechat_channels', fields(atLimit), {validatePublication:false}).title, atLimit);
    if (cluster === '一') assert.equal(parseWechatCopy(fields(atLimit)).shortTitle, atLimit);
    else assert.throws(() => parseWechatCopy(fields(atLimit)), {code:'DIRECT_PUBLISH_COPY_FORMAT_INVALID',field:'short_title'});
    const rejected = error => error.code === 'PUBLISH_COPY_LIMIT_EXCEEDED' &&
      error.external_writes_performed === false &&
      error.copy_limit_issues.some(issue => issue.platform === 'wechat_channels' &&
        issue.field === 'short_title' && issue.length === 17 && issue.limit === 16);
    assert.throws(() => readStructuredPublishCopy('wechat_channels', fields(longTitle)), rejected);
    assert.throws(() => parseWechatCopy('短标题：' + longTitle + '\n描述：' + description), rejected);
    assert.equal(readStructuredPublishCopy('wechat_channels', fields(longTitle), { validatePublication: false }).title, longTitle);
  }
});

test('render-only versions derive a complete Channels title within the same platform budget', () => {
  const snapshot = { id: 'render', version: 1, workId: 'work', sessionId: 'session', taskId: 'task' };
  const requestSha256 = 'a'.repeat(64);
  const mixed = '原'.repeat(15) + 'AB';
  const withCluster = '原'.repeat(14) + '𠮷';
  for (const [original, expected] of [[mixed, mixed], [mixed + 'C', mixed], [withCluster + 'C', withCluster],
    ['原'.repeat(15) + '𠮷', '原'.repeat(15)], ['A'.repeat(33), 'A'.repeat(32)]]) {
    const bytes = Buffer.from(JSON.stringify({snapshot, requestSha256, content: {title: original, subtitle: description}}));
    const asset = wechatRenderCopySource({schema_version: 'baishang-video-settings-manifest.v1',
      platforms: {wechat_channels: {}}, facts: {requestFileSha256: digest(bytes)}, snapshot,
      version: 1, work_id: 'work', session_id: 'session', task_id: 'task', request_sha256: requestSha256}, 'wechat_channels');
    const raw = copyAssetText(asset, bytes);
    assert.deepEqual(readStructuredPublishCopy('wechat_channels', raw,{validatePublication:false}), {title: expected, description});
    if (expected.includes('𠮷')) assert.throws(() => parseWechatCopy(raw), {code:'DIRECT_PUBLISH_COPY_FORMAT_INVALID'});
    else assert.equal(parseWechatCopy(raw).shortTitle, expected);
  }
});

test('TC-054 rejects a five-grapheme WeChat title, preserves history and accepts its explicit correction', () => {
  for (const [short, corrected] of [['三招定高下', '三招定下高低'], ['ABCDE', 'ABCDEF']]) {
    const rejected = error => error.code === 'PUBLISH_COPY_LIMIT_EXCEEDED' && error.external_writes_performed === false &&
      error.copy_limit_issues.some(issue => issue.platform === 'wechat_channels' && issue.field === 'short_title' &&
        issue.length === 5 && issue.bound === 'min' && issue.limit === 6);
    for (const format of [title => JSON.stringify({ short_title: title, description }), title => '短标题：' + title + '\n描述：' + description]) {
      assert.throws(() => parseWechatCopy(format(short)), rejected);
      assert.equal(parseWechatCopy(format(short), { validatePublication: false }).shortTitle, short);
      assert.equal(parseWechatCopy(format(corrected)).shortTitle, corrected);
    }
  }
});

for (const [title, valid] of [['三招定高下', false], ['三招定下高低', true], ['长'.repeat(16), true], ['长'.repeat(17), false]]) test('native WeChat publisher enforces the confirmed range: ' + title, async t => {
  const f = publishFixture(t, '请把这条作品发布到视频号', { platforms: ['wechat_channels'] });
  const cwd = f.exec.agent.session.header.cwd;
  const manifestPath = join(cwd, f.manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const path = join(cwd, 'work', manifest.platforms.wechat_channels.copy.path);
  const text = JSON.stringify({ title, description });
  await writeFile(path, text);
  manifest.platforms.wechat_channels.copy.sha256 = digest(text);
  await writeFile(manifestPath, JSON.stringify(manifest));
  if (valid) {
    await f.confirmed();
    assert.equal(f.counts.confirm, 1);
    assert.equal(f.counts.upload.length, 1);
    assert.equal(f.counts.submit.length, 1);
  } else {
    const rejected = { code: 'PUBLISH_COPY_LIMIT_EXCEEDED', external_writes_performed: false };
    // A legacy field override cannot bypass the default product rule.
    await assert.rejects(assertCopyWithinLimits({baseDir:join(cwd,'work'),manifest}, ['wechat_channels'],
      {wechat_channels:{short_title:{max:30,source:'legacy-host'}}}), rejected);
    await assert.rejects(f.direct(), rejected);
    assert.equal(f.counts.confirm, 0);
    assert.equal(f.counts.upload.length, 0);
    assert.equal(f.counts.submit.length, 0);
  }
  assert.equal(await readFile(path, 'utf8'), text);
});

test('an already submitted five-grapheme WeChat work keeps its original status and only a new platform may proceed', async t => {
  const { createPublishStatusReadTool } = await import(source('app/input/packages/dsh-platform-publish/lib/tools.js'));
  const platforms = ['wechat_channels', 'douyin'];
  const f = publishFixture(t, '请把这条作品发布到视频号和抖音', { platforms });
  const manifestFile = join(f.assets, f.manifestPath);
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  const raw = JSON.stringify({ title: '三招定高下', description: '原作品正文', lead: '原作品' });
  const copyFile = join(f.assets, 'work', manifest.platforms.wechat_channels.copy.path);
  await writeFile(copyFile, raw);
  manifest.platforms.wechat_channels.copy.sha256 = digest(raw);
  await writeFile(manifestFile, JSON.stringify(manifest));
  const taskId = 'a'.repeat(64);
  const work = { package_id: manifest.package_id, video_sha256: manifest.video.sha256 };
  await t.test('without a prior submission the WeChat-only request asks for a correction before preflight', async () => {
    await assert.rejects(f.direct({ platforms: ['wechat_channels'] }), { code: 'PUBLISH_COPY_LIMIT_EXCEEDED' });
    assert.deepEqual(f.counts.preflight, []);
    assert.deepEqual(f.counts.upload, []);
    assert.deepEqual(f.counts.submit, []);
  });
  await f.publisher.taskStates.bootstrap(taskId, 'wechat_channels', {
    state: 'SUBMITTED', work, authorization: { kind: 'TEST' },
  });

  await t.test('changed video bytes cannot inherit a prior submission', async () => {
    const videoFile = join(f.assets, 'work', manifest.video.path);
    const original = await readFile(videoFile);
    await writeFile(videoFile, 'other video bytes');
    try {
      await assert.rejects(f.direct(), { code: 'DIRECT_PUBLISH_ASSET_HASH_MISMATCH' });
      const other = { ...manifest, video: { ...manifest.video, sha256: digest('other video bytes') } };
      await writeFile(manifestFile, JSON.stringify(other));
      await assert.rejects(f.direct({ platforms: ['wechat_channels'] }), { code: 'PUBLISH_COPY_LIMIT_EXCEEDED' });
    } finally {
      await writeFile(videoFile, original);
      await writeFile(manifestFile, JSON.stringify(manifest));
    }
  });
  // This historical fixture uses one root intent. Its PB-09 row alone cannot identify a list observation.
  const receipts = join(f.host.userData, 'direct-human-receipts');
  const receiptPath = join(receipts, taskId + '.json');
  await mkdir(receipts, { recursive: true });
  await writeFile(receiptPath, JSON.stringify({
    schema_version: DIRECT_HUMAN_PUBLISH_RECEIPT_SCHEMA, intent_id: taskId,
    requested_platforms: ['wechat_channels'], manifest_path: f.manifestPath,
    package_id: manifest.package_id, manifest_sha256: digest(await readFile(manifestFile)),
    source_video_sha256: manifest.video.sha256,
  }));
  await t.test('read-only management lookup returns the original submitted task', async () => {
    const status = createPublishStatusReadTool(f.publisher, f.assets, f.sessionAuthority);
    const result = await status.execute({ manifestPath: f.manifestPath, platform: 'wechat_channels' }, f.exec);
    assert.equal(result.status, 'MANAGEMENT_INSPECTED');
    assert.equal(result.publish_task.task_id, taskId);
    assert.equal(result.publish_task.platforms.wechat_channels.state, 'SUBMITTED');
    assert.equal(result.publish_task.platforms.wechat_channels.may_have_submitted, true);
    assert.deepEqual(f.counts.read, [{ platform: 'wechat_channels' }]);
  });
  await t.test('without the original intent receipt the work row cannot own a management read', async () => {
    await rm(receiptPath);
    const before = await f.publisher.taskStates.get(taskId, 'wechat_channels');
    const status = createPublishStatusReadTool(f.publisher, f.assets, f.sessionAuthority);
    const result = await status.execute({ manifestPath: f.manifestPath, platform: 'wechat_channels' }, f.exec);
    assert.equal(result.status, 'MANAGEMENT_INSPECTED');
    assert.equal(result.publish_task.task_id, null);
    assert.deepEqual(await f.publisher.taskStates.get(taskId, 'wechat_channels'), before);
    assert.deepEqual(f.counts.upload, []);
    assert.deepEqual(f.counts.submit, []);
  });
  await t.test('repeating WeChat alone returns the already-submitted record', async () => {
    const result = await f.direct({ platforms: ['wechat_channels'] });
    assert.equal(result.status, 'ALREADY_SUBMITTED');
    assert.equal(result.prior_tasks[0].task_id, taskId);
    assert.deepEqual(f.counts.upload, []);
    assert.deepEqual(f.counts.submit, []);
  });
  await t.test('the remaining requested platform can proceed without another WeChat write', async () => {
    const result = await f.direct();
    assert.equal(result.status, 'SUBMITTED_ALL_REQUESTED');
    assert.deepEqual(f.counts.upload.map(row => row.platform), ['douyin']);
    assert.deepEqual(f.counts.submit.map(row => row.platform), ['douyin']);
    assert.equal(await readFile(copyFile, 'utf8'), raw);
  });
});

for (const [title, code] of [['三招定高下', 'PUBLISH_COPY_LIMIT_EXCEEDED'], ['长'.repeat(17), 'PUBLISH_COPY_LIMIT_EXCEEDED'],
  ['有标点，的标题', 'DIRECT_PUBLISH_COPY_FORMAT_INVALID'], ['🙂'.repeat(6), 'DIRECT_PUBLISH_COPY_FORMAT_INVALID'], ['', 'DIRECT_PUBLISH_COPY_FORMAT_INVALID']]) {
  test('a three-platform request keeps only its WeChat title for correction: ' + JSON.stringify(title), async t => {
    const platforms = ['wechat_channels', 'douyin', 'kuaishou'];
    const instruction = '请把这条作品发布到视频号、抖音和快手';
    const askEachTime = title === '三招定高下' || title === '🙂'.repeat(6);
    const f = publishFixture(t, askEachTime ? '以后每次发布都需要确认' : instruction, { platforms });
    if (askEachTime) {
      await f.consent.sync(f.exec);
      f.host.human(instruction);
    }
    const manifestFile = join(f.assets, f.manifestPath);
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    const copyPath = 'wechat-title.json';
    async function setTitle(value) {
      const raw = JSON.stringify({ short_title: value, description: '视频号原文' });
      await writeFile(join(f.assets, 'work', copyPath), raw);
      manifest.platforms.wechat_channels.copy = { path: copyPath, sha256: digest(raw) };
      await writeFile(manifestFile, JSON.stringify(manifest));
    }
    await setTitle(title);
    const card = askEachTime ? await f.direct() : null;
    if (card) {
      assert.equal(card.status, 'CONFIRMATION_REQUIRED');
      assert.deepEqual(card.preview.platforms, ['douyin', 'kuaishou']);
      assert.equal(card.publish_task.platforms.wechat_channels.next, 'FIX_INPUT');
      assert.match(card.message, /请修改视频号短标题/);
      assert.deepEqual(f.counts.upload, []);
      f.host.human('确认发布');
    }
    const first = card ? await f.direct({ confirmationId: card.confirmationId }) : await f.confirmed();
    assert.equal(first.status, 'PARTIAL_SUBMITTED');
    assert.equal(first.publish_task.platforms.wechat_channels.next, 'FIX_INPUT');
    assert.equal(first.results.wechat_channels.code, code);
    assert.equal(first.results.wechat_channels.submit_attempted, false);
    assert.deepEqual(f.counts.submit.map(v => v.platform).sort(), ['douyin', 'kuaishou']);
    assert.equal(JSON.parse(await readFile(join(f.assets, 'work', copyPath))).short_title, title);
    await setTitle('三招定下高低');
    if (card) {
      await assert.rejects(f.direct({ confirmationId: card.confirmationId }), { code: 'PUBLISH_INTENT_PLATFORM_SCOPE' });
      assert.deepEqual(f.counts.submit.map(v => v.platform).sort(), ['douyin', 'kuaishou']);
    }
    f.host.human('请继续原任务，只把改好的作品发布到视频号。');
    const next = await f.confirmed({ platforms: ['wechat_channels'], taskIntentId: first.intent_id });
    assert.equal(next.status, 'SUBMITTED_ALL_REQUESTED');
    assert.equal(next.intent_id, first.intent_id);
    assert.deepEqual(f.counts.upload.map(v => v.platform).sort(), [...platforms].sort());
    assert.deepEqual(f.counts.submit.map(v => v.platform).sort(), [...platforms].sort());
  });
}

test('the video-card draft asks for a preview without granting publish authority', async () => {
  const { isHumanPublishTask, isDirectHumanPublishTask } = await import(source('app/input/packages/dsh-platform-publish/lib/publish-consent.js'));
  const client = await readFile(join(root, 'app/input/packages/dsh-delivery-results/lib/client.js'), 'utf8');
  for (const [, heading] of client.matchAll(/publishDraftHeading: '([^']+)'/gu)) {
    const text = heading + '\n交付结果 202611260002 (actual-work) · V4\n发布：视频号\n短标题：一个AI员工\n正文：测试';
    assert.equal(isHumanPublishTask(text), false);
    assert.equal(isDirectHumanPublishTask(text), false);
  }
  assert.equal([...client.matchAll(/publishDraftHeading: '([^']+)'/gu)].length, 2);
});

for (const title of ['', '有标点，的标题']) test('an explicit produce-and-publish task retains the WeChat draft for the publisher: ' + JSON.stringify(title), async t => {
  const platforms = ['wechat_channels', 'douyin', 'kuaishou'];
  const f = publishFixture(t, title ? '请剪好这个视频，并发布到三个平台。' : '请剪好这个视频，并发布到抖音、视频号和快手。', { platforms });
  const platformCopy = Object.fromEntries(platforms.map(p => [p, { title: p === 'wechat_channels' ? title : '正常作品标题', description: '原稿正文' }]));
  assert.deepEqual(validateJsonSchemaValue(TOOL_DEFS.produce_video.parameters, { source: '/materials/a.mp4', title: '素材标题', platforms, platformCopy }), []);
  assert.deepEqual(validateJsonSchemaValue(TOOL_DEFS.produce_video.parameters.properties.selectionPlan.properties.platformCopy, platformCopy), []);
  const produceCopy = TOOL_DEFS.produce_video.parameters.properties.platformCopy;
  const renderArgs = videoSettingsRenderParameters.properties.request.properties;
  for (const definition of [produceCopy, TOOL_DEFS.produce_video.parameters.properties.selectionPlan.properties.platformCopy, renderArgs.content.properties.platformCopy, ...renderArgs.selectionPlan.oneOf.map(plan => plan.properties.platformCopy)]) {
    assert.equal(z.fromJSONSchema(definition).safeParse(platformCopy).success, true);
    assert.equal(z.fromJSONSchema(definition).safeParse({douyin:{title:'',description:'正文'}}).success, false);
  }
  assert.equal(z.fromJSONSchema(TOOL_DEFS.seedance_generate.parameters.properties.platformCopy).safeParse({wechat_channels:{title:'',description:'正文'}}).success, false);
  const execute = f.host.ctx.tools.execute;
  let received = null;
  f.host.ctx.tools.execute = async input => {
    if (input.name === 'video_settings_render' && input.arguments?.request?.content?.platformCopy) {
      assert.deepEqual(validateJsonSchemaValue(videoSettingsRenderParameters, input.arguments), []);
      const copy = input.arguments.request.content.platformCopy;
      assert.equal(validatePlatformCopy(copy), true);
      for (const bad of ['换\n行，标题', '控制\u0000，标题', '很'.repeat(4097)]) {
        assert.throws(() => validatePlatformCopy({ ...copy, wechat_channels: { ...copy.wechat_channels, title: bad } }), { code: 'PLATFORM_COPY_INVALID' });
      }
      const content = await VideoSettingsEngine.prototype.content.call({}, { platformCopy: copy }, {});
      assert.equal(content.wechatTitleDraft, true);
      const artifact = spawnSync('python3', ['-B', '-c', `
import hashlib,json,sys,tempfile
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from render_settings import publication_copy_artifacts
content=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as root:
    rows=publication_copy_artifacts(Path(root),content['platformCopy'],wechat_title_draft=content.get('wechatTitleDraft') is True)
    row=next(r for r in rows if r['platform']=='wechat_channels')
    data=(Path(root)/row['path']).read_bytes()
    assert hashlib.sha256(data).hexdigest()==row['sha256']
    print(json.dumps(json.loads(data)))
`, join(root, 'app/input/packages/dsh-local-media-drawing')], { input: JSON.stringify(content), encoding: 'utf8' });
      assert.equal(artifact.status, 0, artifact.stderr);
      assert.deepEqual(JSON.parse(artifact.stdout), copy.wechat_channels);
      received = structuredClone(copy);
    }
    return execute(input);
  };
  const produced = await f.produce({ platformCopy });
  assert.deepEqual(received, platformCopy, JSON.stringify(produced));
  assert.throws(() => validatePlatformCopy(platformCopy), { code: title ? 'WECHAT_SHORT_TITLE_PUNCTUATION_INVALID' : 'PLATFORM_COPY_INVALID' });
});

for (const instruction of ['只制作视频，不发布', '把视频剪好，做好后直接发布。', '请剪好视频并只发布到视频号。']) {
  test('tool-supplied destinations alone cannot relax production copy validation: ' + instruction, async t => {
    const platforms = ['wechat_channels', 'douyin', 'kuaishou'];
    const f = publishFixture(t, instruction, { platforms });
    const execute = f.host.ctx.tools.execute;
    let checked = false;
    f.host.ctx.tools.execute = async input => {
      if (input.name === 'video_settings_render' && input.arguments?.request?.content?.platformCopy) {
        assert.throws(() => validatePlatformCopy(input.arguments.request.content.platformCopy), { code: 'WECHAT_SHORT_TITLE_PUNCTUATION_INVALID' });
        checked = true;
      }
      return execute(input);
    };
    await f.produce({ platformCopy: Object.fromEntries(platforms.map(p => [p, { title: p === 'wechat_channels' ? '有标点，的标题' : '正常作品标题', description: '原稿正文' }])) });
    assert.equal(checked, true);
  });
}
