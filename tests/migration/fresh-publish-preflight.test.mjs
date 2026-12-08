import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadHost, createWorld, createHost, SID } from './helpers/pipeline-fake-host.mjs';

const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const hash = value => createHash('sha256').update(value).digest('hex');
const manifestHash = hash('{}'), videoHash = hash('video');
const platforms = ['douyin', 'wechat_channels', 'kuaishou'];
function answer(input, value) {
  const result = { value, content: [{ type: 'text', text: JSON.stringify(value) }], isError: false };
  return input.calls ? { results: [{ callId: input.calls[0].id, result }], additionalContexts: [], concluded: false } : result;
}
async function fixture(t) {
  const world = createWorld(), host = createHost(mod, world);
  t.after(() => rmSync(host.userData, { recursive: true, force: true }));
  const execute = host.ctx.tools.execute;
  const seen = { direct: 0, reads: 0, proof: true, mutate: null };
  host.ctx.tools.execute = async input => {
    if (input.name === 'platform_publish_status_read') {
      seen.reads++;
      const record = host.readRecord(), output = Object.values(record.pipelines).find(p => p.kind === 'produce' && p.status === 'DONE').data;
      const value = { schema_version: input.arguments.platform === 'douyin' ? 'baishang-publish-status-read-receipt.v1' : 'baishang-management-status-read.v1',
        status: input.arguments.platform === 'douyin' ? 'UNRESOLVED' : 'READ_UNCERTAIN', platform: input.arguments.platform,
        package_id: output.adoptedOutput.task.taskId, manifest_sha256: manifestHash, source_video_sha256: videoHash,
        external_writes_performed: false, upload_attempted: false, submit_attempted: false,
        compose_scope: { status: 'CLEAR_AT_OBSERVATION', blocker: null, publication_or_retry_permission: false },
        inspection: { code: 'CDP_CONNECT_FAILED', read_completed: false, final_publication_verified: false },
        publish_task: { task_id: null, platforms: {} } };
      if (!seen.proof) delete value.external_writes_performed;
      seen.mutate?.(value);
      return answer(input, value);
    }
    if (input.name === 'platform_publish_direct') {
      seen.direct++;
      seen.lastDirect = structuredClone(input.arguments);
      if (seen.directError) throw Object.assign(new Error(seen.directError), { code: seen.directError });
      return answer(input, seen.directResult ?? { status: 'CONFIRMATION_REQUIRED', card: { card_id: 'native-first-card', platforms: input.arguments.platforms } });
    }
    if (input.name === 'platform_publish_resume_compose') {
      seen.resumes = (seen.resumes ?? 0) + 1;
      if (seen.resumeResult) return answer(input, seen.resumeResult);
    }
    const result = await execute(input);
    if (input.name === 'video_settings_render') {
      const r = input.calls ? result.results[0].result : result;
      if (Array.isArray(r.value?.artifacts)) {
        r.value.request_sha256 = hash('request'); r.value.manifest_sha256 = manifestHash;
        r.value.session_id = input.arguments.request.task.sessionId;
        r.value.manifest_path = '/out/work-1/v1-manifest.json';
        r.value.artifacts.find(a => a.kind === 'video').sha256 = videoHash;
        r.content = [{ type: 'text', text: JSON.stringify(r.value) }];
        seen.receipt = structuredClone(r.value); seen.renderArgs = structuredClone(input.arguments);
      }
    }
    return result;
  };
  const produced = await host.produce({ source: '/materials/a.mp4', title: 'fixture' });
  assert.equal(produced.status, 'DONE', JSON.stringify(produced));
  // The small fake Host lacks the outer record middleware. Feed its actual
  // captured renderer reply through that real middleware, as the product does.
  const record = host.records.get(SID);
  mod.records.applyResult(record, { tool: 'video_settings_render', args: seen.renderArgs, value: seen.receipt, isError: false });
  host.records.save(SID, record);
  assert.equal(record.versions.length, 1);
  host.human('把这条成片发布到抖音、视频号、快手。');
  return { host, seen, produced };
}

const nativeLogin = JSON.parse(readFileSync(new URL('./fixtures/publish-preflight-login-20261115.json', import.meta.url), 'utf8'));
const loginRows = () => Object.fromEntries(Object.entries(nativeLogin.originalPlatforms).map(([pf, row]) =>
  [pf, { state: row.state, intent_id: row.intentId, next: row.toolNext, may_have_submitted: false }]));

// The saved native card supplies real text/account/null/mode/asset shapes. The
// public plugin envelope below matches dialogueConfirmation + publishTaskResult;
// the real producer-to-Host regression at the end also checks that connection.
const nativeCard = JSON.parse(readFileSync(process.env.R28_CARD_FIXTURE ?? new URL('./fixtures/publish-confirmation-card-20261115.json', import.meta.url), 'utf8'));
test('the Host keeps the WeChat correction visible beside the other platforms at confirmation and after submission', async t => {
  for (const pending of [true, false]) await t.test(pending ? 'confirmation' : 'submission', async t => {
    const f = await fixture(t);
    const ready = ['douyin', 'kuaishou'];
    const message = '请修改视频号短标题。本次长度为5，最少6。';
    const row = { state: 'FAILED_NO_WRITE', may_have_submitted: false, publication: 'NOT_SUBMITTED', next: 'FIX_INPUT',
      error: { code: 'PUBLISH_COPY_LIMIT_EXCEEDED', message } };
    f.seen.directResult = { ...(pending ? { status: 'CONFIRMATION_REQUIRED', card: { card_id: 'short-title-card', platforms: ready } } : {}),
      publish_task: { task_id: null, platforms: { wechat_channels: row, ...Object.fromEntries(ready.map(p => [p, pending
        ? { state: 'PREFLIGHT', next: 'CONFIRM_CARD', may_have_submitted: false }
        : { state: 'SUBMITTED', next: 'NONE', may_have_submitted: true }])) } } };
    const result = await f.host.call('publish', { version: 1, platforms });
    assert.equal(result.platforms.wechat_channels.next, 'FIX_INPUT');
    assert.equal(result.platforms.wechat_channels.error.message, message);
    for (const p of ready) assert.equal(result.platforms[p].next, pending ? 'CONFIRM_CARD' : 'NONE');
  });
});

function dialogueCard() {
  const preview = { platforms: [...nativeCard.card.platforms], items: structuredClone(nativeCard.items),
    video: structuredClone(nativeCard.card.video), plan_objective: null };
  return { status: 'CONFIRMATION_REQUIRED', confirmationId: nativeCard.card.card_id, preview,
    external_writes_performed: false, upload_attempted: false, submit_attempted: false,
    publish_task: { task_id: null, overall: 'NEEDS_CONFIRMATION',
      card: { card_id: nativeCard.card.card_id, platforms: [...nativeCard.card.platforms] },
      platforms: Object.fromEntries(platforms.map(pf => [pf, { state: 'PREFLIGHT', next: 'CONFIRM_CARD', may_have_submitted: false }])) } };
}

test('native dialogue preview exposes the exact review fields without private card extensions', async t => {
  const f = await fixture(t), value = dialogueCard();
  value.preview.private_ref = '/private/fixture-secret';
  value.preview.cleanup = { token: 'fixture-secret' };
  value.preview.prior_attempts = [{ credential: 'fixture-secret' }];
  value.preview.video.path = '/private/fixture-secret';
  for (const item of value.preview.items) {
    item.credentials = { token: 'fixture-secret' };
    item.account = { private_ref: 'fixture-secret' };
    item.preflight.evidence = { url: 'https://private.invalid/?token=fixture-secret' };
    item.publication_mode.private_ref = 'fixture-secret';
    for (const cover of item.covers) cover.workspace_path = '/private/fixture-secret';
  }
  f.seen.directResult = value;
  const result = await f.host.call('publish', { version: 1, platforms });
  assert.equal(result.overall, 'NEEDS_CONFIRMATION', JSON.stringify(result));
  assert.deepEqual(result.card.preview.items, nativeCard.items);
  assert.deepEqual(result.card.preview.video, nativeCard.card.video);
  assert.equal(result.card.card_id, nativeCard.card.card_id);
  assert.equal(result.card.preview.items[0].preflight.status, 'LOGIN_REQUIRED');
  assert.equal(result.card.preview.items[0].preflight.account_name, null);
  assert.equal(result.card.preview.items[1].short_title, nativeCard.items[1].short_title);
  assert.deepEqual(result.card.preview.items[2].not_sent, ['title']);
  assert.doesNotMatch(JSON.stringify(result.card), /fixture-secret|workspace_path|private_ref|credentials|cleanup|prior_attempts/);
  assert.equal(f.seen.direct, 1);
});

test('current pending card preserves the earlier no-write failure in the public view', async t => {
  const f = await fixture(t);
  f.seen.directResult = { publish_task: { task_id: null, platforms: Object.fromEntries(platforms.map(pf =>
    [pf, { state: 'FAILED_NO_WRITE', next: 'FIX_INPUT', may_have_submitted: false,
      error: { code: 'ARTIFACT_PUBLICATION_INVALID', message: 'ARTIFACT_PUBLICATION_INVALID' } }])) } };
  const first = await f.host.call('publish', { version: 1, platforms });
  const before = f.host.readRecord(), old = Object.values(before.pipelines).find(p => p.kind === 'publish');
  const oldSteps = structuredClone(old.steps), oldRows = structuredClone(old.data.platforms);
  f.seen.directResult = dialogueCard();
  const result = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms });
  assert.equal(result.overall, 'NEEDS_ATTENTION', JSON.stringify(result));
  for (const row of Object.values(result.platforms)) {
    assert.equal(row.state, 'FAILED_NO_WRITE');
    assert.equal(row.platform_state, 'FAILED_NO_WRITE');
    assert.equal(row.next, 'FIX_INPUT');
    assert.equal(row.error.retryable, true);
    assert.equal(row.publication, 'NOT_SUBMITTED');
    assert.equal(row.may_have_submitted, false);
  }
  const current = Object.values(f.host.readRecord().pipelines).find(p => p.kind === 'publish');
  assert.deepEqual(current.steps.slice(0, oldSteps.length), oldSteps);
  assert.deepEqual(current.data.platforms, oldRows, 'presentation must not rewrite private platform history');
  assert.equal(f.seen.direct, 1);
});

test('a pending preview never masks possible submit, completed or support outcomes', async t => {
  for (const [state, next] of [['UNKNOWN_AFTER_SUBMIT', 'STATUS_READ_ONLY'], ['PUBLISHED_VERIFIED', 'NONE'], ['PREFLIGHT', 'NEEDS_SUPPORT']]) {
    await t.test(state + '/' + next, async t => {
      const f = await fixture(t), value = dialogueCard();
      value.publish_task.platforms.douyin = { state, next: state === 'UNKNOWN_AFTER_SUBMIT' ? 'STATUS_READ_ONLY' : next, may_have_submitted: state !== 'PREFLIGHT' };
      f.seen.directResult = value;
      const result = await f.host.call('publish', { version: 1, platforms });
      assert.equal(result.platforms.douyin.next, next);
      assert.equal(result.platforms.douyin.may_have_submitted, state !== 'PREFLIGHT');
      assert.equal(result.platforms.wechat_channels.next, 'CONFIRM_CARD');
      assert.equal(result.overall, 'NEEDS_CONFIRMATION');
      assert.equal(f.seen.direct, 1);
    });
  }
});

test('all uncertain card rows remain read-only without a confirmation instruction', async t => {
  const f = await fixture(t), value = dialogueCard();
  for (const row of Object.values(value.publish_task.platforms)) Object.assign(row, { state: 'UNKNOWN_AFTER_SUBMIT', next: 'STATUS_READ_ONLY', may_have_submitted: true });
  f.seen.directResult = value;
  const result = await f.host.call('publish', { version: 1, platforms });
  assert.equal(result.overall, 'NEEDS_ATTENTION');
  assert.ok(Object.values(result.platforms).every(row => row.next === 'STATUS_READ_ONLY' && row.may_have_submitted));
  assert.equal(result.card, undefined);
  assert.doesNotMatch(result.next, /等待用户.*确认发布/);
});

test('already submitted keeps the original task binding for read-only verification', async t => {
  const f = await fixture(t), intentId = 'b'.repeat(64), statusArgs = [];
  const execute = f.host.ctx.tools.execute;
  f.host.ctx.tools.execute = async input => {
    if (input.name === 'platform_publish_status_read') statusArgs.push(structuredClone(input.arguments));
    return execute(input);
  };
  f.seen.directResult = {
    status: 'ALREADY_SUBMITTED', external_writes_performed: false, upload_attempted: false, submit_attempted: false,
    prior_tasks: [{ platform: 'kuaishou', task_id: intentId, state: 'UNKNOWN_AFTER_SUBMIT' }],
    publish_task: { task_id: null, platforms: { kuaishou: { state: 'UNKNOWN_AFTER_SUBMIT', next: 'STATUS_READ_ONLY', may_have_submitted: true } } },
  };
  const first = await f.host.call('publish', { version: 1, platforms: ['kuaishou'] });
  const pipeline = Object.values(f.host.readRecord().pipelines).find(p => p.kind === 'publish');
  assert.equal(pipeline.data.platforms.kuaishou.intentId, intentId);
  await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms: ['kuaishou'] });
  assert.equal(statusArgs.at(-1).intentId, intentId);
  assert.equal(f.seen.direct, 1);
  assert.equal(f.seen.resumes ?? 0, 0);
});

test('already submitted rejects ambiguous original task identifiers', async t => {
  const f = await fixture(t);
  f.seen.directResult = {
    status: 'ALREADY_SUBMITTED',
    prior_tasks: [{ platform: 'kuaishou', task_id: 'a'.repeat(64), state: 'UNKNOWN_AFTER_SUBMIT' },
      { platform: 'kuaishou', task_id: 'b'.repeat(64), state: 'UNKNOWN_AFTER_SUBMIT' }],
    publish_task: { task_id: null, platforms: { kuaishou: { state: 'UNKNOWN_AFTER_SUBMIT', next: 'STATUS_READ_ONLY', may_have_submitted: true } } },
  };
  const outcome = await f.host.call('publish', { version: 1, platforms: ['kuaishou'] });
  assert.match(JSON.stringify(outcome), /PUBLISH_RECEIPT_BINDING_MISMATCH/);
  const pipeline = Object.values(f.host.readRecord().pipelines).find(p => p.kind === 'publish');
  assert.equal(pipeline.data.platforms.kuaishou.intentId, null);
  assert.equal(f.seen.direct, 1);
});

test('a current card cannot erase a stored click, intent or interrupted failure', async t => {
  for (const extra of [{ clicked: true }, { intentId: 'a'.repeat(64) }, { interrupted: true }]) await t.test(Object.keys(extra)[0], async t => {
    const f = await fixture(t);
    f.seen.directResult = { publish_task: { task_id: null, platforms: { douyin: { state: 'FAILED_NO_WRITE', next: 'FIX_INPUT',
      ...(extra.intentId ? { intent_id: extra.intentId } : {}), error: { code: 'OLD_WRITE_FAILURE', message: 'retained history' } } } } };
    const first = await f.host.call('publish', { version: 1, platforms: ['douyin'] });
    const record = f.host.records.get(SID), p = Object.values(record.pipelines).find(p => p.kind === 'publish');
    Object.assign(p.data.platforms.douyin, { state: 'FAILED', error: { code: 'OLD_WRITE_FAILURE', message: 'retained history' }, ...extra });
    f.host.records.save(SID, record);
    f.seen.directResult = dialogueCard();
    const result = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms: ['douyin'] });
    assert.notEqual(result.platforms.douyin.next, 'CONFIRM_CARD');
    assert.equal(result.platforms.douyin.platform_state, extra.interrupted || extra.clicked ? 'UNKNOWN_AFTER_SUBMIT' : 'FAILED');
    if (extra.interrupted || extra.clicked) {
      assert.equal(result.platforms.douyin.error?.code, 'PUBLISH_OUTCOME_UNKNOWN');
      assert.equal(result.platforms.douyin.next, 'STATUS_READ_ONLY');
      assert.equal(f.seen.direct, 1);
      assert.equal(f.seen.resumes ?? 0, 0);
    }
    else assert.equal(result.platforms.douyin.error.code, 'OLD_WRITE_FAILURE');
    const after = Object.values(f.host.readRecord().pipelines).find(p => p.kind === 'publish').data.platforms.douyin;
    for (const [key, value] of Object.entries(extra)) assert.equal(after[key], value);
  });
});

test('resume confirmation shares the safe preview projection without resetting the bound compose state', async t => {
  const f = await fixture(t);
  f.seen.directResult = { publish_task: { task_id: null, platforms: {
    douyin: { state: 'FILE_SELECTED', next: 'RESUME', intent_id: 'a'.repeat(64), may_have_submitted: false } } } };
  const first = await f.host.call('publish', { version: 1, platforms: ['douyin'] });
  const value = dialogueCard();
  value.preview.platforms = value.publish_task.card.platforms = ['douyin'];
  value.preview.items = value.preview.items.filter(item => item.platform === 'douyin');
  f.seen.resumeResult = value;
  const result = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms: ['douyin'] });
  assert.equal(result.overall, 'NEEDS_CONFIRMATION', JSON.stringify(result));
  assert.equal(result.platforms.douyin.state, 'FILE_SELECTED');
  assert.equal(result.platforms.douyin.next, 'CONFIRM_CARD');
  assert.deepEqual(result.card.preview.items, value.preview.items);
  assert.equal(f.seen.resumes, 1);
  assert.equal(f.seen.direct, 1);
});

test('legacy card shape keeps scheduled visibility and PLAN objective through the same safe projection', async t => {
  const f = await fixture(t), value = dialogueCard();
  const mode = { visibility: 'ONLY_SELF', schedule: '2026-11-16T10:30:00+08:00', schedule_policy: 'TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI', schedule_frozen_at: '2026-11-15T10:30:00+08:00' };
  value.preview.items[1].publication_mode = mode;
  value.preview.plan_objective = '每天选择最新未发布素材，按已确认账号发布';
  f.seen.directResult = { status: 'CONFIRMATION_REQUIRED', card: { ...value.preview, card_id: value.confirmationId,
    manifest_path: '/private/fixture-secret', selected_platforms: ['wechat_channels'],
    scope: { kind: 'PLAN', private_ref: 'fixture-secret' } }, publish_task: value.publish_task };
  const result = await f.host.call('publish', { version: 1, platforms });
  assert.deepEqual(result.card.preview.items[1].publication_mode, mode);
  assert.equal(result.card.preview.plan_objective, value.preview.plan_objective);
  assert.deepEqual(result.card.scope, { kind: 'PLAN' });
  assert.deepEqual(result.card.selected_platforms, ['wechat_channels']);
  assert.doesNotMatch(JSON.stringify(result.card), /fixture-secret|manifest_path|private_ref|task_ref/);
});

test('user-requested each-time dialogueConfirmation reaches the public Host review without approval or submit', async t => {
  const { publishFixture } = await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
  const native = publishFixture(t, '以后每次发布都需要确认', { platforms: ['douyin', 'kuaishou'] });
  await native.consent.sync(native.exec);native.host.human('剪辑这个视频并发布到抖音和快手',2);
  const f = await fixture(t);
  let first;
  for (const phase of ['first', 'pending']) {
    f.seen.directResult = await native.direct();
    assert.equal(f.seen.directResult.status, 'CONFIRMATION_REQUIRED');
    assert.equal(f.seen.directResult.card, undefined, 'dialogue puts full facts in preview, not card');
    assert.deepEqual(Object.keys(f.seen.directResult.publish_task.card).sort(), ['card_id', 'platforms']);
    const result = await f.host.call('publish', first
      ? { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms: ['douyin', 'kuaishou'] }
      : { version: 1, platforms: ['douyin', 'kuaishou'] });
    assert.equal(result.overall, 'NEEDS_CONFIRMATION', JSON.stringify(result));
    assert.deepEqual(result.card.preview.items.map(i => i.platform), ['douyin', 'kuaishou']);
    assert.ok(result.card.preview.items.every(i => i.preflight.account_name === 'fixture-user' && i.description === '测试夹具正文'));
    assert.equal(typeof result.card.preview.video.sha256, 'string');
    assert.equal(result.card.message, f.seen.directResult.message);
    assert.match(result.card.message, /每次确认/);
    assert.equal(result.card.scope, undefined, 'do not infer a missing scope from free text');
    assert.equal(result.card.selected_platforms, undefined, 'dialogue producer does not expose a raw selection');
    if (phase === 'pending') assert.equal(result.card.card_id, first.card.card_id);
    first = result;
  }
  assert.equal(native.counts.confirm, 0);
  assert.equal(native.counts.upload.length, 0);
  assert.equal(native.counts.submit.length, 0);
});

test('normal three-platform PREFLIGHT USER_LOGIN stops at the public Host result', async t => {
  const f = await fixture(t);
  f.seen.directResult = { publish_task: { task_id: null, platforms: loginRows() } };
  assert.equal(nativeLogin.originalHostResults[0].result.overall, 'RUNNING');
  const result = await f.host.call('publish', { version: 1, platforms });
  assert.equal(result.overall, 'NEEDS_LOGIN', JSON.stringify(result));
  assert.equal(result.task_id, null);
  assert.equal(result.login.resumes_automatically, false);
  assert.deepEqual(result.login.platforms, platforms);
  assert.match(result.next, /等待.*登录/);
  for (const pf of platforms) {
    assert.equal(result.platforms[pf].state, 'PREFLIGHT');
    assert.equal(result.platforms[pf].platform_state, 'PREFLIGHT');
    assert.equal(result.platforms[pf].next, 'USER_LOGIN');
    assert.equal(result.platforms[pf].publication, 'NOT_SUBMITTED');
    assert.equal(result.platforms[pf].may_have_submitted, false);
  }
  const p = Object.values(f.host.readRecord().pipelines).find(p => p.kind === 'publish');
  assert.equal(p.status, 'NEEDS_LOGIN');
  assert.ok(Object.values(p.data.platforms).every(s => s.intentId == null));
  assert.equal(f.seen.direct, 1);
  assert.equal(f.seen.reads, 3);
});

test('a current publish source rejection replaces the previous login instruction', async t => {
  const f = await fixture(t);
  f.seen.directResult = { publish_task: { task_id: null, platforms: loginRows() } };
  const first = await f.host.call('publish', { version: 1, platforms });
  assert.equal(first.overall, 'NEEDS_LOGIN');
  f.seen.directError = 'DIRECT_PUBLISH_TASK_REQUIRED';
  const result = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms });
  assert.equal(result.overall, 'NEEDS_ATTENTION', JSON.stringify(result));
  assert.equal(result.login, undefined);
  for (const row of Object.values(result.platforms)) {
    assert.equal(row.error.code, 'DIRECT_PUBLISH_TASK_REQUIRED');
    assert.equal(row.next, 'FIX_INPUT');
    assert.equal(row.publication, 'NOT_SUBMITTED');
    assert.equal(row.may_have_submitted, false);
  }
  assert.equal(f.seen.direct, 2);
});

test('a fresh no-write platform error cannot inherit login next from an earlier attempt', async t => {
  const f = await fixture(t);
  f.seen.directResult = { publish_task: { task_id: null, platforms: loginRows() } };
  const first = await f.host.call('publish', { version: 1, platforms });
  f.seen.directResult = { publish_task: { task_id: null, platforms: Object.fromEntries(platforms.map(pf =>
    [pf, { state: 'FAILED_NO_WRITE', may_have_submitted: false, error: { code: 'INVALID_MANIFEST', message: 'current failure' } }])) } };
  const result = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms });
  assert.equal(result.overall, 'NEEDS_ATTENTION', JSON.stringify(result));
  assert.equal(result.login, undefined);
  for (const row of Object.values(result.platforms)) {
    assert.equal(row.error.code, 'INVALID_MANIFEST');
    assert.equal(row.next, 'FIX_INPUT');
    assert.equal(row.may_have_submitted, false);
  }
});

test('a current no-write row keeps its explicit login or new-card instruction', async t => {
  for (const next of ['USER_LOGIN', 'NEW_CARD']) await t.test(next, async t => {
    const f = await fixture(t);
    f.seen.directResult = { publish_task: { task_id: null, platforms: Object.fromEntries(platforms.map(pf =>
      [pf, { state: 'FAILED_NO_WRITE', next, may_have_submitted: false, error: { code: next === 'USER_LOGIN' ? 'LOGIN_REQUIRED' : 'CARD_EXPIRED' } }])) } };
    const result = await f.host.call('publish', { version: 1, platforms });
    assert.equal(result.overall, next === 'USER_LOGIN' ? 'NEEDS_LOGIN' : 'NEEDS_ATTENTION');
    for (const row of Object.values(result.platforms)) {
      assert.equal(row.next, next);
      assert.equal(row.may_have_submitted, false);
    }
  });
});

test('USER_LOGIN does not override submitted, uncertain or stopped platform results', async t => {
  for (const [state, next, publication, may, extra] of [
    ['UNKNOWN_AFTER_SUBMIT', 'STATUS_READ_ONLY', 'UNKNOWN', true, {}],
    ['PUBLISHED_VERIFIED', 'NONE', 'PUBLISHED', true, {}],
    ['PREFLIGHT', 'NEEDS_SUPPORT', 'NOT_SUBMITTED', false, { next: 'NEEDS_SUPPORT' }],
  ]) await t.test(state + '/' + next, async t => {
    const f = await fixture(t), rows = loginRows();
    rows.douyin = { ...rows.douyin, state, ...extra };
    f.seen.directResult = { publish_task: { task_id: null, platforms: rows } };
    const result = await f.host.call('publish', { version: 1, platforms });
    assert.equal(result.overall, 'NEEDS_LOGIN');
    assert.equal(result.platforms.douyin.next, next);
    assert.equal(result.platforms.douyin.publication, publication);
    assert.equal(result.platforms.douyin.may_have_submitted, may);
    assert.deepEqual(result.login.platforms, ['wechat_channels', 'kuaishou']);
    assert.equal(f.seen.direct, 1);
  });
});

test('Host preserves the publisher safe browser-login summary without copying account evidence', async t => {
  const f = await fixture(t);
  const login = { status: 'CHROME_REQUIRED', code: 'BROWSER_UNRESPONSIVE',
    message: '发布浏览器标签没有响应，请恢复原发布浏览器。在此之前不会上传到任何平台。',
    resumes_automatically: true, platform: 'douyin', platforms };
  f.seen.directResult = { status: 'CHROME_REQUIRED', message: login.message,
    preflight: { platforms: { douyin: { account_name: 'private fixture account', evidence: { url: 'https://private.invalid/?token=private-fixture' } } } },
    login: { login_id: 'private watcher id', opened_login_pages: {} },
    publish_task: { task_id: null, platforms: loginRows(), login } };
  const result = await f.host.call('publish', { version: 1, platforms });
  assert.equal(result.overall, 'NEEDS_LOGIN');
  assert.deepEqual(result.login, login);
  assert.equal(result.next, login.message);
  assert.doesNotMatch(JSON.stringify(result), /private fixture|private-fixture|private watcher/);
});

test('completed or unknown rows cannot be reclassified by a stale login summary', async t => {
  for (const [state, overall, next, calls] of [['UNKNOWN_AFTER_SUBMIT', 'NEEDS_ATTENTION', 'STATUS_READ_ONLY', 1], ['PUBLISHED_VERIFIED', 'DONE', 'NONE', 1]]) {
    await t.test(state, async t => {
      const f = await fixture(t), rows = loginRows();
      for (const row of Object.values(rows)) row.state = state;
      f.seen.directResult = { publish_task: { task_id: null, platforms: rows,
        login: { status: 'LOGIN_REQUIRED', message: 'old login', resumes_automatically: true } } };
      const result = await f.host.call('publish', { version: 1, platforms });
      assert.equal(result.overall, overall);
      assert.equal(result.login, undefined);
      assert.ok(Object.values(result.platforms).every(row => row.next === next && row.may_have_submitted));
      assert.equal(f.seen.direct, calls);
    });
  }
});

test('a previously logged-out platform reenters native preflight under the original task on a targeted request', async t => {
  const f = await fixture(t), root = 'b'.repeat(64);
  const login = { state: 'PREFLIGHT', next: 'USER_LOGIN', may_have_submitted: false, error: { code: 'LOGIN_REQUIRED' } };
  f.seen.directResult = { publish_task: { task_id: root, platforms: {
    douyin: login, kuaishou: { state: 'UNDER_REVIEW', may_have_submitted: true }
  } } };
  const first = await f.host.call('publish', { version: 1, platforms: ['douyin', 'kuaishou'] });
  assert.equal(first.platforms.douyin.next, 'USER_LOGIN');
  assert.equal(first.platforms.kuaishou.publication, 'UNDER_REVIEW');
  f.seen.directResult = { publish_task: { task_id: root, platforms: {
    douyin: { state: 'UNDER_REVIEW', may_have_submitted: true }
  } } };
  const second = await f.host.call('publish', { manifestPath: first.manifestPath, platforms: ['douyin'] });
  assert.equal(f.seen.direct, 2);
  assert.deepEqual(f.seen.lastDirect.platforms, ['douyin']);
  assert.equal(f.seen.lastDirect.taskIntentId, root);
  assert.equal(second.platforms.douyin.publication, 'UNDER_REVIEW');
});

test('a current confirmation card supersedes the old login next only for its own platforms', async t => {
  const f = await fixture(t);
  f.seen.directResult = { publish_task: { task_id: null, platforms: loginRows() } };
  const first = await f.host.call('publish', { version: 1, platforms });
  assert.equal(first.overall, 'NEEDS_LOGIN');
  const card = { card_id: 'after-login-card', platforms: ['douyin'] };
  f.seen.directResult = { status: 'CONFIRMATION_REQUIRED', card,
    publish_task: { task_id: null, card, platforms: { ...loginRows(), douyin: { state: 'PREFLIGHT', next: 'CONFIRM_CARD', may_have_submitted: false } } } };
  const second = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms });
  assert.equal(second.overall, 'NEEDS_CONFIRMATION', JSON.stringify(second));
  assert.equal(second.platforms.douyin.next, 'CONFIRM_CARD');
  assert.equal(second.platforms.wechat_channels.next, 'USER_LOGIN');
  assert.equal(second.platforms.kuaishou.next, 'USER_LOGIN');
  assert.deepEqual(second.login.platforms, ['wechat_channels', 'kuaishou']);
  assert.equal(f.seen.direct, 2);
});

test('new native completed output reaches the first confirmation after a no-write CDP status failure', async t => {
  const f = await fixture(t);
  const result = await f.host.call('publish', { version: 1, platforms });
  assert.equal(f.seen.reads, 3);
  assert.equal(f.seen.direct, 1, JSON.stringify(result));
  assert.equal(result.card.card_id, 'native-first-card');
});

test('original first confirmation is requested only after the bound no-write read', async t => {
  const f = await fixture(t); f.seen.proof = false;
  const first = await f.host.call('publish', { version: 1, platforms });
  assert.equal(f.seen.direct, 0);
  f.seen.proof = true;
  const result = await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms });
  assert.equal(f.seen.direct, 1, JSON.stringify(result));
  assert.equal(f.seen.resumes ?? 0, 0);
  assert.equal(result.card?.card_id,'native-first-card');
});

test('UNKNOWN publishing evidence with possible writes stays read-only across saved history', async t => {
  for (const change of ['intent', 'task-intent', 'pruned-history', 'clicked', 'started', 'direct-step', 'missing-output-hash', 'changed-video', 'missing-no-write', 'scope-blocked', 'stored-task', 'submitted']) {
    await t.test(change, async t => {
      const f = await fixture(t); f.seen.proof = false;
      const first = await f.host.call('publish', { version: 1, platforms: ['douyin'] });
      const record = f.host.records.get(SID), p = Object.values(record.pipelines).find(p => p.kind === 'publish');
      const produced = Object.values(record.pipelines).find(p => p.kind === 'produce');
      if (change === 'intent') p.data.platforms.douyin.intentId = 'a'.repeat(64);
      if (change === 'task-intent') p.data.taskIntentId = 'a'.repeat(64);
      if (change === 'pruned-history') p.data.stepsPruned = true;
      if (change === 'clicked') p.data.platforms.douyin.clicked = true;
      if (change === 'started') p.steps.push({ stage: 'publish', name: 'platform_publish_direct', state: 'STARTED', platforms: ['douyin'] });
      if (change === 'direct-step') p.steps.push({ stage: 'publish', name: 'platform_publish_direct', state: 'DONE', platforms: ['douyin'] });
      if (change === 'missing-output-hash') delete produced.data.adoptedOutput.manifestSha256;
      f.host.records.save(SID, record); f.seen.proof = change !== 'missing-no-write';
      f.seen.mutate = value => {
        if (change === 'changed-video') value.source_video_sha256 = 'f'.repeat(64);
        if (change === 'scope-blocked') value.compose_scope.status = 'BLOCKED';
        if (change === 'stored-task') value.publish_task.task_id = 'prior-intent';
        if (change === 'submitted') value.submit_attempted = true;
      };
      const beforeDirect = f.seen.direct, beforeResumes = f.seen.resumes ?? 0;
      await f.host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms: ['douyin'] });
      assert.equal(f.seen.direct, beforeDirect);
      assert.equal(f.seen.resumes ?? 0, beforeResumes);
    });
  }
});

// The original turn40 read had OWNED/revision0, an empty FileList, a remote
// preview and no transcode result. This route only requests that existing read;
// it cannot turn content correspondence into an upload-byte or retry proof.
async function currentPreviewFixture(t, state = 'FILE_SELECTED') {
  const f = await fixture(t), intentId = hash('original-douyin-intent');
  f.seen.directResult = { publish_task: { task_id: hash('original-task'), platforms: Object.fromEntries(platforms.map(pf=>
    [pf,{ state, intent_id: hash('original-'+pf+'-intent'), may_have_submitted: state === 'UNKNOWN_AFTER_SUBMIT', next: 'STATUS_READ_ONLY' }])) } };
  const first = await f.host.call('publish', { version: 1, platforms });
  assert.equal(first.publishBinding.status, 'VERIFIED', JSON.stringify(first));
  const calls = [], execute = f.host.ctx.tools.execute;
  const {platform} = await import('./one-sentence-prd-t6-r1-modules.mjs');
  const {createPublishStatusReadTool} = await platform('tools.js');
  const read = createPublishStatusReadTool({async readStatus(args) {
    calls.push(structuredClone(args));
    const value={schema_version:'baishang-douyin-bound-status-read.v1',status:'BOUND_COMPOSE_INSPECTED',platform:'douyin',intent_id:intentId,
      package_id:'original-task',manifest_sha256:manifestHash,source_video_sha256:videoHash,
      binding_state:{state:'OWNED',revision:0,submit_attempt_count:0},
      inspection:{bound_page_verified:true,video_file_sha256_matched:false,
        transcode:{status:'UNVERIFIED',reason:'PREVIEW_CORS_OR_NETWORK_UNAVAILABLE',byte_identity:false},
        preview:{count:1,source_kind:'REMOTE',sha256_matched:false,reason:'NOT_SAME_ORIGIN_BLOB'},
        cover_baseline:{status:'SHARED_PREVIEW',roles:{portrait_3_4:{state:'PRESENT',regionCount:1},landscape_4_3:{state:'PRESENT',regionCount:1}}},
        activity:{state:'INACTIVE'},publication_or_retry_permission:false},
      external_writes_performed:false,upload_attempted:false,submit_attempted:false};
    f.seen.inspectMutate?.(value);return value;
  }}, '/ws');
  f.host.ctx.tools.execute = async input => input.name === 'platform_publish_status_read'
    ? answer(input, await read.execute(input.arguments, input)) : execute(input);
  return {...f, calls, intentId, first, args:{refresh:true,manifestPath:first.manifestPath,
    expectedPublishBinding:first.publishBinding.revision,platforms:['douyin'],inspectCurrentPreview:true}};
}

for(const mode of ['bound','different intent','submit attempted','different video'])test('P0 interrupted WeChat compose '+mode,async t=>{
 const f=await fixture(t);
 const platform='wechat_channels', intentId=hash('wechat-original-intent');
 f.seen.directResult={publish_task:{task_id:hash('original-task'),platforms:{[platform]:{
   state:'FILE_BOUND',intent_id:intentId,next:'RESUME',may_have_submitted:false,
 }}}};
 const first=await f.host.call('publish',{version:1,platforms:[platform]});
 const record=f.host.records.get(SID);
 const publish=Object.values(record.pipelines).find(p=>p.kind==='publish');
 publish.steps.push({stage:'publish',name:'platform_publish_resume_compose',state:'STARTED',platforms:[platform]});
 f.host.records.save(SID,record);
 f.seen.mutate=value=>{
  value.inspection.read_completed=true;
  value.source_video_sha256=mode==='different video'?hash('another video'):videoHash;
  value.compose_scope={status:'BLOCKED',blocker:{intent_id:mode==='different intent'?hash('another intent'):intentId,
   state:'FILE_BOUND',submit_attempt_count:mode==='submit attempted'?1:0}};
 };
 f.seen.resumeResult={publish_task:{platforms:{[platform]:{state:'UNDER_REVIEW',intent_id:intentId}}}};
 const result=await f.host.call('publish',{manifestPath:first.manifestPath,expectedPublishBinding:first.publishBinding.revision,platforms:[platform]});
 assert.equal(f.seen.direct,1);
 assert.equal(f.seen.resumes??0,mode==='bound'?1:0,JSON.stringify(result));
 assert.equal(result.platforms[platform].next,mode==='bound'?'NONE':'STATUS_READ_ONLY');
});
test('current preview inspection routes only the bound Douyin intent through the existing read tool', async t => {
  const f = await currentPreviewFixture(t);
  const before = f.seen.direct;
  const result = await f.host.call('task_status', f.args);
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.deepEqual(f.calls, [{manifestPath:f.args.manifestPath,platform:'douyin',intentId:f.intentId,inspectCurrentPreview:true}]);
  assert.equal(mod.pipelines.TOOL_DEFS.task_status.parameters.properties.inspectCurrentPreview?.const, true);
  const page=result.platform_reads.douyin.original_page;
  assert.equal(page.binding.state,'OWNED');
  assert.equal(page.video_file_sha256_matched,false);
  assert.equal(page.transcode.byte_identity,false);
  assert.equal(page.publication_or_retry_permission,false);
  assert.equal(f.seen.direct,before);
  assert.equal(f.seen.resumes,undefined);
});

test('current preview inspection uses the Host binding and rejects incomplete or mixed public options', async t => {
  const cases = [
    ['missing refresh', a=>{delete a.refresh;}], ['false refresh',a=>{a.refresh=false;}],
    ['missing manifest',a=>{delete a.manifestPath;}], ['missing binding',a=>{delete a.expectedPublishBinding;}],
    ['false flag',a=>{a.inspectCurrentPreview=false;}], ['missing platforms',a=>{delete a.platforms;}],
    ['foreign platform',a=>{a.platforms=['wechat_channels'];}], ['mixed platforms',a=>{a.platforms=['douyin','kuaishou'];}],
    ['duplicate platform',a=>{a.platforms=['douyin','douyin'];}], ['mixed job',a=>{a.jobId='old-job';}],
    ['caller intent',a=>{a.intentId=hash('foreign-intent');}], ['wrong binding',a=>{a.expectedPublishBinding='a'.repeat(64);}],
  ];
  for(const [name,change] of cases) await t.test(name,async t=>{
    const f=await currentPreviewFixture(t);change(f.args);
    const result=await f.host.call('task_status',f.args);
    if(name==='missing binding'){
      assert.equal(result.error,undefined,JSON.stringify(result));
      assert.equal(f.calls.length,1);assert.equal(f.calls[0].inspectCurrentPreview,true);
      assert.equal(result.platform_reads.douyin.original_page.publication_or_retry_permission,false);
    }else{
      assert.ok(result.error && ['NEEDS_INPUT','NEEDS_ATTENTION'].includes(result.status),JSON.stringify(result));
      if(name==='wrong binding') assert.equal(result.error.code,'PUBLISH_BINDING_CHANGED');
      assert.equal(f.calls.length,0);
    }
    assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
  });
});

test('current preview inspection preserves a prior unknown submission and the ordinary cache-only read', async t => {
  const f=await currentPreviewFixture(t,'UNKNOWN_AFTER_SUBMIT');
  const result=await f.host.call('task_status',f.args);
  assert.equal(result.error,undefined,JSON.stringify(result));
  const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
  assert.equal(p.data.platforms.douyin.state,'UNKNOWN_AFTER_SUBMIT');
  assert.equal(p.data.platforms.douyin.clicked,true);
  const {inspectCurrentPreview,...ordinary}=f.args;
  const second=await f.host.call('task_status',ordinary);
  assert.equal(second.error,undefined,JSON.stringify(second));
  assert.equal(Object.hasOwn(f.calls.at(-1),'inspectCurrentPreview'),false);
  assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
});


test('current preview inspection keeps original intent, manifest and owner binding fences', async t => {
  for(const name of ['missing original intent','changed manifest pin','changed owner']) await t.test(name,async t=>{
    const f=await currentPreviewFixture(t),rec=f.host.records.get(SID);
    const p=Object.values(rec.pipelines).find(p=>p.kind==='publish');
    if(name==='missing original intent') delete p.data.platforms.douyin.intentId;
    if(name==='changed manifest pin') p.data.manifestBinding.manifests[f.args.manifestPath]=hash('changed-manifest');
    if(name==='changed owner') rec.identity.ownerEpoch='different-owner-epoch';
    f.host.records.save(SID,rec);
    if(name==='missing original intent') {
      const view=await f.host.call('task_status');
      f.args.expectedPublishBinding=view.pipelines.find(x=>x.kind==='publish').publishBinding.revision;
    }
    const result=await f.host.call('task_status',f.args);
    assert.equal(result.error?.code,{'missing original intent':'PUBLISH_ORIGINAL_INTENT_MISSING',
      'changed manifest pin':'PUBLISH_MANIFEST_CHANGED','changed owner':'PUBLISH_BINDING_CHANGED'}[name],JSON.stringify(result));
    assert.equal(f.calls.length,0);assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
  });
});

test('ordinary status read remains available when the adapter left a null intent id', async t => {
  const f = await currentPreviewFixture(t, 'UNKNOWN_AFTER_SUBMIT');
  const rec = f.host.records.get(SID), p = Object.values(rec.pipelines).find(p => p.kind === 'publish');
  p.data.platforms.douyin.intentId = null;
  f.host.records.save(SID, rec);
  const view = await f.host.call('task_status');
  const { inspectCurrentPreview, ...args } = f.args;
  args.expectedPublishBinding = view.pipelines.find(x => x.kind === 'publish').publishBinding.revision;

  const result = await f.host.call('task_status', args);

  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.deepEqual(f.calls, [{ manifestPath: args.manifestPath, platform: 'douyin' }]);
  assert.equal(result.platform_reads.douyin.state, 'UNKNOWN_AFTER_SUBMIT');
  assert.equal(f.seen.direct, 1);
  assert.equal(f.seen.resumes, undefined);
});

async function zeroWriteReadFixture(t) {
  const f = await currentPreviewFixture(t, 'UNKNOWN_AFTER_SUBMIT');
  const rec = f.host.records.get(SID), p = Object.values(rec.pipelines).find(p => p.kind === 'publish');
  Object.assign(p.data.platforms.douyin, { state: 'READ_UNCERTAIN', intentId: null,
    clicked: false, interrupted: false, support: false, stuck: false });
  delete rec.pipelines[p.id];
  p.id = 'publish:legacy-path-alias';
  rec.pipelines[p.id] = p;
  f.seen.inspectMutate = value => { value.status = 'READ_UNCERTAIN'; value.intent_id = null; };
  f.host.records.save(SID, rec);
  return f;
}

test('a zero-write status read failure is not promoted to UNKNOWN_AFTER_SUBMIT', async t => {
  const f = await zeroWriteReadFixture(t);
  const { inspectCurrentPreview, ...args } = f.args;
  const view = await f.host.call('task_status');
  args.expectedPublishBinding = view.pipelines.find(x => x.kind === 'publish').publishBinding.revision;
  const result = await f.host.call('task_status', args);
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.equal(result.platform_reads.douyin.state, 'READ_UNCERTAIN');
  assert.equal(f.seen.direct, 1);
  assert.equal(f.seen.resumes, undefined);
});

test('duplicate publish records for one manifest are refused instead of guessed', async t => {
  const f = await zeroWriteReadFixture(t), rec = f.host.records.get(SID);
  const original = Object.values(rec.pipelines).find(row => row.kind === 'publish');
  const duplicate = structuredClone(original);
  duplicate.id = 'publish:duplicate-manifest';
  rec.pipelines[duplicate.id] = duplicate;
  f.host.records.save(SID, rec);
  const result = await f.host.call('task_status', { refresh: true, manifestPath: f.args.manifestPath, platforms: ['douyin'] });
  assert.equal(result.error?.code, 'PUBLISH_BINDING_AMBIGUOUS', JSON.stringify(result));
  assert.equal(f.seen.direct, 1);
});

test('a zero-write projection with original publish history rechecks the page without reupload', async t => {
  const f = await zeroWriteReadFixture(t), before = f.seen.direct;
  f.seen.directResult = undefined;
  const result = await f.host.call('publish', { version: 1, platforms: ['douyin'], reupload: true,
    intentResolution: { cleanupFacts: [{ platform: 'douyin', kind: 'DRAFT_ABSENT', source: { humanMessageId: 'human-cleanup' } }], repostDeletedPlatforms: [] } });
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.equal(result.platforms.douyin.next, 'STATUS_READ_ONLY');
  assert.equal(f.seen.direct, before);
  assert.equal(f.seen.resumes, undefined);
  assert.ok(f.calls.length > 0);
});

// Real lower envelope: binding_state and inspection, not a synthetic original_page.
test('current preview evidence is publicly visible but never changes submission authority',async t=>{
 const f=await currentPreviewFixture(t,'UNKNOWN_AFTER_SUBMIT');
 f.seen.inspectMutate=value=>{
  value.inspection.transcode={status:'CONTENT_CORRESPONDENCE_VERIFIED',reason:'FULL_TIMELINE_AV_MATCHED',scope:'ORIGINAL_UPLOAD_SHA_AND_FULL_TIMELINE_AV',
   source_sha256:videoHash,preview_sha256:hash('preview'),proof_sha256:hash('proof'),frames_compared:120,first_pts:0,last_pts:4,
   metrics:{ssim:.99,mae:.1,tileMae:.2},audio:{passed:true,windows:12,minCorrelation:.99,maxRelativeError:.01},byte_identity:false};
  value.inspection.privatePath='/private/secret';value.inspection.transcode.credentials='secret';
  value.inspection.transcode.metrics.url='https://private.invalid/?token=secret';
  value.inspection.preview.url='https://private.invalid/?token=secret';
 };
 const result=await f.host.call('task_status',f.args),page=result.platform_reads.douyin.original_page;
 assert.equal(page.transcode.status,'CONTENT_CORRESPONDENCE_VERIFIED');assert.equal(page.transcode.source_sha256,videoHash);
 assert.equal(page.transcode.frames_compared,120);assert.equal(page.transcode.audio.passed,true);assert.equal(page.transcode.metrics.ssim,.99);
 assert.equal(page.video_file_sha256_matched,false);assert.equal(page.transcode.byte_identity,false);assert.equal(page.publication_or_retry_permission,false);
 assert.equal(page.cover_baseline.status,'SHARED_PREVIEW');assert.equal(page.preview.source_kind,'REMOTE');
 assert.equal(JSON.stringify(page).includes('secret'),false);assert.equal(JSON.stringify(page).includes('private.invalid'),false);
 const row=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish').data.platforms.douyin;
 assert.equal(row.state,'UNKNOWN_AFTER_SUBMIT');assert.equal(row.clicked,true);assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
});
test('current preview evidence ignores foreign envelopes and invalid proof fields',async t=>{
 for(const mode of ['foreign-intent','foreign-platform','foreign-schema','writes','invalid-fields'])await t.test(mode,async t=>{
  const f=await currentPreviewFixture(t);f.seen.inspectMutate=v=>{
   if(mode==='foreign-intent')v.intent_id=hash('foreign');if(mode==='foreign-platform')v.platform='kuaishou';
   if(mode==='foreign-schema')v.schema_version='other';if(mode==='writes')v.upload_attempted=true;
   if(mode==='invalid-fields'){v.inspection.transcode={status:'PUBLISHED',source_sha256:'/private/secret',reason:'unsafe /private',frames_compared:'120',audio:{passed:'yes',secret:'secret'}};}
  };
  const result=await f.host.call('task_status',f.args);if(mode==='foreign-intent'){assert.equal(result.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH');assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);return;}assert.ok(result.platform_reads,JSON.stringify(result));const page=result.platform_reads.douyin.original_page;
  if(mode==='invalid-fields'){assert.equal(page.transcode.status,'UNVERIFIED');assert.equal(page.transcode.source_sha256,null);assert.equal(page.transcode.reason,null);assert.equal(page.transcode.audio.passed,false);assert.equal(JSON.stringify(page).includes('secret'),false);}
  else assert.equal(page,null);
  assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
 });
});

test('preview diagnostics reach registered task_status as bounded safe facts only',async t=>{
 const f=await currentPreviewFixture(t,'UNKNOWN_AFTER_SUBMIT');
 f.seen.inspectMutate=v=>{v.inspection.transcode={status:'UNVERIFIED',reason:'PREVIEW_READ_FAILED',http_status:403,whole_http_status:403,continuation_reads:0,
 read_diagnostics:{stage:'WHOLE',initial_http_status:206,continuation_http_status:403,whole_http_status:403,error_name:null,
  video:{ready_state:4,network_state:1,error_code:null,cross_origin:'anonymous',buffered:[{start:0,end:34.72,secret:'private-secret'}],buffered_range_count:1,src_sha256:hash('src'),resource_timing:{matching_video_entries:1,response_status:206,transfer_size:0,encoded_body_size:100,decoded_body_size:100,url:'private-secret'},url:'private-secret'},url:'private-secret'}};};
 const r=await f.host.call('task_status',f.args),d=r.platform_reads.douyin.original_page.transcode.read_diagnostics;
 assert.ok(d,JSON.stringify(r));assert.equal(d.stage,'WHOLE');assert.equal(d.initial_http_status,206);assert.equal(d.whole_http_status,403);assert.equal(d.video.ready_state,4);assert.deepEqual(d.video.buffered,[{start:0,end:34.72}]);assert.equal(d.video.src_sha256,hash('src'));assert.equal(d.video.resource_timing.response_status,206);assert.equal(JSON.stringify(d).includes('private-secret'),false);
 const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');assert.equal(p.data.platforms.douyin.state,'UNKNOWN_AFTER_SUBMIT');assert.equal(p.data.platforms.douyin.clicked,true);assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
});
test('preview diagnostics public allowlist rejects malformed optional fields',async t=>{
 const f=await currentPreviewFixture(t);f.seen.inspectMutate=v=>{v.inspection.transcode.read_diagnostics={stage:'private-secret',initial_http_status:999,error_name:'private-secret',video:{ready_state:99,network_state:99,error_code:99,cross_origin:'private-secret',buffered:Array(20).fill({start:-1,end:1e20,secret:'private-secret'}),buffered_range_count:-1,src_sha256:'private-secret',resource_timing:{matching_video_entries:-1,response_status:999,transfer_size:-1,encoded_body_size:1.5,decoded_body_size:'private-secret'}}};};
 const r=await f.host.call('task_status',f.args);assert.ok(r.platform_reads?.douyin?.original_page,JSON.stringify(r));const d=r.platform_reads.douyin.original_page.transcode.read_diagnostics;assert.ok(d);assert.equal(d.stage,null);assert.equal(d.initial_http_status,null);assert.equal(d.error_name,null);assert.equal(d.video.ready_state,null);assert.equal(d.video.error_code,null);assert.deepEqual(d.video.buffered,[]);assert.equal(d.video.src_sha256,null);assert.equal(d.video.resource_timing.response_status,null);assert.equal(JSON.stringify(d).includes('private-secret'),false);assert.equal(f.seen.resumes,undefined);
});

for(const altered of [false,true])test('WC cover diagnostic registered Host projects only current original read '+altered,async t=>{
 const f=await fixture(t),intentId=hash('original-wc-intent');
 f.seen.directResult={publish_task:{task_id:hash('original-task'),platforms:{wechat_channels:{state:'FILE_SELECTED',intent_id:intentId,next:'RESUME'}}}};
 const first=await f.host.call('publish',{version:1,platforms:['wechat_channels']});
 const execute=f.host.ctx.tools.execute;f.host.ctx.tools.execute=async input=>{if(input.name!=='platform_publish_status_read')return execute(input);
  assert.equal(input.arguments.intentId,intentId);assert.equal(input.arguments.platform,'wechat_channels');
  return answer(input,{schema_version:'baishang-bound-compose-status-read.v1',status:'BOUND_COMPOSE_INSPECTED',platform:'wechat_channels',intent_id:intentId,manifest_sha256:manifestHash,source_video_sha256:videoHash,package_id:'task',
   external_writes_performed:false,upload_attempted:false,submit_attempted:false,inspection:{read_completed:true,bound_page_verified:true,binding_state:'FILE_BOUND',submit_attempt_count:0,publication_or_retry_permission:false,cover_control_observation:{action_key:'compose.cover_edit_button',default_context_verified:true,frame_name:'content',frame_path:'/micro/content/post/create',total_count:1,matched_count:1,eligible_count:1,selector_keys:['cover_edit_button','cover_edit_button_wrap'],selector_counts:[1,1],visible:true,enabled:true,pointer_hit:false,pointer_surface:'DOCUMENT',marker_conflict:false,first_failed_check:altered?'private-url?token=secret':'POINTER_OBSCURED',reason:'POINTER_OBSCURED',secret:'private-secret'}}});};
 const result=await f.host.call('task_status',{manifestPath:first.manifestPath,expectedPublishBinding:first.publishBinding.revision,refresh:true,platforms:['wechat_channels']});
 assert.equal(result.error,undefined,JSON.stringify(result));const page=result.platform_reads.wechat_channels.original_page;assert.ok(page,JSON.stringify(result));assert.equal(page.cover_control_observation.first_failed_check,altered?null:'POINTER_OBSCURED');assert.equal(page.cover_control_observation.default_context_verified,true);assert.equal(page.publication_or_retry_permission,false);assert.equal(page.binding.state,'FILE_BOUND');assert.equal(page.binding.submit_attempt_count,0);assert.doesNotMatch(JSON.stringify(page),/private-secret|private-url/);assert.equal(f.seen.direct,1);assert.equal(f.seen.resumes,undefined);
});


// Actual turn59: the native TASK returns a newly created card alongside the
// prior FAILED_NO_WRITE row, whose original child intent remains intact.
async function failedKuaishouCard(t, {state='FAILED_NO_WRITE',next='NEW_CARD',extra={},cardPlatforms=['kuaishou'],currentCard=true}={}) {
 const f=await fixture(t),root=hash('original-task-root'),intent=hash('original-kh-child');
 f.seen.directResult={publish_task:{task_id:root,platforms:{kuaishou:{state:'FAILED_NO_WRITE',next:'NEW_CARD',intent_id:intent,may_have_submitted:false,error:{code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN',message:'original before-file failure'}}}}};
 const first=await f.host.call('publish',{version:1,platforms:['kuaishou']});
 const record=f.host.records.get(SID),p=Object.values(record.pipelines).find(x=>x.kind==='publish');
 Object.assign(p.data.platforms.kuaishou,{state,toolNext:next,...extra});f.host.records.save(SID,record);
 const prior=structuredClone(p.data.platforms.kuaishou),oldSteps=structuredClone(p.steps),value=dialogueCard();
 value.confirmationId='fresh-turn59-card';value.preview.platforms=cardPlatforms;value.preview.items=value.preview.items.filter(i=>cardPlatforms.includes(i.platform));
 value.publish_task.task_id=root;value.publish_task.card={card_id:value.confirmationId,platforms:cardPlatforms};
 value.publish_task.platforms={kuaishou:{state,next,intent_id:intent,may_have_submitted:state==='UNKNOWN_AFTER_SUBMIT'}};
 if(!currentCard)f.seen.directResult={publish_task:{task_id:root,platforms:{kuaishou:{state,next,intent_id:intent,may_have_submitted:false}}}};
 else f.seen.directResult=value;
 const result=await f.host.call('publish',{manifestPath:first.manifestPath,expectedPublishBinding:first.publishBinding.revision,platforms:['kuaishou']});
 return {...f,result,prior,oldSteps,p,first,root,intent};
}

test('turn59 UNKNOWN with child intent is read-only and preserves durable history',async t=>{
 const f=await failedKuaishouCard(t),r=f.result;
 assert.equal(r.overall,'NEEDS_ATTENTION',JSON.stringify(r));assert.equal(r.platforms.kuaishou.next,'STATUS_READ_ONLY');
 assert.equal(r.card,undefined);assert.equal(r.platforms.kuaishou.may_have_submitted,true);
 assert.equal(r.platforms.kuaishou.error.retryable,true);assert.equal(f.seen.resumes??0,0);
 assert.equal(f.p.data.platforms.kuaishou.intentId,f.prior.intentId,'original child intent must be retained');
 assert.equal(f.p.data.platforms.kuaishou.failures.KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN,1,'original failure must be retained');
 assert.equal(f.p.data.platforms.kuaishou.state,'UNKNOWN_AFTER_SUBMIT');
 assert.notEqual(f.p.data.platforms.kuaishou.error?.code,'TOOL_NOT_FOUND');
 assert.deepEqual(f.p.steps.slice(0,f.oldSteps.length),f.oldSteps);
});

for(const [name,options] of [
 ['unknown',{state:'UNKNOWN_AFTER_SUBMIT',next:'STATUS_READ_ONLY'}],
 ['submitted',{state:'SUBMITTED',next:'NONE'}],
 ['verified',{state:'VERIFIED',next:'NONE'}],
 ['read-only',{next:'STATUS_READ_ONLY'}],
 ['clicked',{extra:{clicked:true}}],
 ['interrupted',{extra:{interrupted:true}}],
 ['support',{extra:{support:true}}],
 ['stuck',{extra:{stuck:true}}],
 ['wrong card platform',{cardPlatforms:['douyin']}],
 ['no current card',{currentCard:false}],
 ['generic failure',{state:'FAILED'}],
 ['fix input',{next:'FIX_INPUT'}],
])test('turn59 new card projection does not unlock '+name,async t=>{
 const f=await failedKuaishouCard(t,options);assert.notEqual(f.result.platforms.kuaishou.next,'CONFIRM_CARD');
 assert.equal(f.result.card,undefined);assert.notEqual(f.result.overall,'NEEDS_CONFIRMATION');
 assert.equal(f.p.data.platforms.kuaishou.intentId,f.intent);
});


const khScopeFixture=JSON.parse(readFileSync(process.env.R35_TREE?pathToFileURL(process.env.R35_TREE+'/tests/migration/fixtures/kh-task-aggregate-20261115.json'):new URL('./fixtures/kh-task-aggregate-20261115.json',import.meta.url),'utf8'));
async function historicalTaskScopeFixture(t){
 const f=await fixture(t),first=await f.host.call('publish',{version:1,platforms:['kuaishou']});
 const record=f.host.records.get(SID),p=Object.values(record.pipelines).find(p=>p.kind==='publish');
 p.data.taskIntentId=khScopeFixture.value.intent_id;
 for(const[pf,prior]of Object.entries(khScopeFixture.hostPrior))p.data.platforms[pf]={...p.data.platforms[pf],...structuredClone(prior),toolNext:pf==='kuaishou'?'NEW_CARD':pf==='douyin'?'NONE':'RESUME',failures:{}};
 f.host.records.save(SID,record);
 const before=structuredClone(p.data.platforms),value=structuredClone(khScopeFixture.value),oldHash=value.manifest_sha256;
 value.manifest_sha256=manifestHash;
 for(const row of Object.values(value.results))if(row.effective_manifest_sha256===oldHash)row.effective_manifest_sha256=manifestHash;
 f.seen.directResult=value;
 const status=await f.host.call('task_status',{});
 return{...f,before,value,args:{manifestPath:first.manifestPath,expectedPublishBinding:status.pipelines.find(x=>x.kind==='publish').publishBinding.revision,platforms:['kuaishou']}};
}
test('current KH invocation leaves historical WC V5 child outside the V4 Host binding',async t=>{
 const f=await historicalTaskScopeFixture(t),r=await f.host.call('publish',f.args);
 assert.notEqual(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));
 assert.match(JSON.stringify(r),/KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN/);
 const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');
 assert.equal(p.data.platforms.kuaishou.intentId,f.value.child_intents.kuaishou.intent_id);
 assert.deepEqual(p.data.platforms.wechat_channels,f.before.wechat_channels);
 assert.equal(p.data.platforms.douyin.intentId,f.before.douyin.intentId);assert.equal(p.data.platforms.douyin.state,'SUBMITTED');assert.equal(f.seen.direct,2);
});
for(const mode of ['missing-effects','incomplete-effects','extra-platform-write','wrong-trace-child','unknown-historical-row','same-manifest-child-drift','wrong-root','missing-trace','extra-effect','effect-disagrees','extra-stage-effect','missing-current-manifest','missing-stage-child','missing-historical-risk','null-stage'])test('historical task scope preserves bindings for '+mode,async t=>{
 const f=await historicalTaskScopeFixture(t);
 if(mode==='missing-effects')delete f.value.current_invocation_effects;
 if(mode==='incomplete-effects')f.value.current_invocation_effects.complete=false;
 if(mode==='extra-platform-write')f.value.execution_trace.push({...structuredClone(f.value.execution_trace[0]),platform:'wechat_channels',intent_id:f.value.child_intents.wechat_channels.intent_id,stage_effects:{upload_attempted:true,submit_attempted:true}});
 if(mode==='wrong-trace-child')f.value.execution_trace[0].intent_id='a'.repeat(64);
 if(mode==='unknown-historical-row'){f.value.publish_task.platforms.wechat_channels.state='UNKNOWN_AFTER_SUBMIT';f.value.publish_task.platforms.wechat_channels.may_have_submitted=true;}
 if(mode==='same-manifest-child-drift')f.value.results.wechat_channels.effective_manifest_sha256=manifestHash;
 if(mode==='wrong-root')f.value.intent_id=f.value.publish_task.task_id='b'.repeat(64);
 if(mode==='missing-trace')delete f.value.execution_trace;
 if(mode==='extra-effect')f.value.current_invocation_effects.delete_attempted=true;
 if(mode==='effect-disagrees')f.value.current_invocation_effects.submit_attempted=true;
 if(mode==='extra-stage-effect')f.value.execution_trace[0].stage_effects.delete_attempted=true;
 if(mode==='missing-current-manifest')delete f.value.manifest_sha256;
 if(mode==='missing-stage-child')delete f.value.execution_trace[0].intent_id;
 if(mode==='missing-historical-risk')delete f.value.publish_task.platforms.wechat_channels.may_have_submitted;
 if(mode==='null-stage')f.value.execution_trace=[null];
 const r=await f.host.call('publish',f.args),historicalOnly=['incomplete-effects','unknown-historical-row','missing-historical-risk'].includes(mode);
 if(historicalOnly)assert.notEqual(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));else assert.equal(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));
 const p=Object.values(f.host.readRecord().pipelines).find(p=>p.kind==='publish');assert.deepEqual(p.data.platforms.wechat_channels,f.before.wechat_channels);assert.equal(p.data.platforms.douyin.intentId,f.before.douyin.intentId);assert.equal(p.data.platforms.douyin.state,f.before.douyin.state);
 assert.equal(f.seen.direct,2);assert.equal(f.seen.resumes??0,0);
});


// Actual turn66 retained rows plus the real repaired native WC producer result.
// Only the outer native tool boundary is replaced; registered Host and the
// production interface projection run unchanged.
import { publishTaskResult as projectTaskResult, provenUnsubmittedState } from '../../app/input/packages/dsh-platform-publish/lib/publish-task-state.js';

test('an uncertain read preserves only a specifically proven zero-submit record',()=>{
 const zero={state:'FILE_SELECTED',publication:'NOT_SUBMITTED',submit_actions:0};
 assert.equal(provenUnsubmittedState(zero),true);
 assert.equal(provenUnsubmittedState({...zero,submit_actions:null}),false);
 assert.equal(provenUnsubmittedState({...zero,state:'UNKNOWN_AFTER_SUBMIT',publication:'UNKNOWN'}),false);
 assert.equal(provenUnsubmittedState({...zero,publication:'UNKNOWN'}),false);
 assert.equal(provenUnsubmittedState({state:'FILE_SELECTED',publication:'NOT_SUBMITTED',may_have_submitted:false}),true);
 assert.equal(provenUnsubmittedState({state:'FILE_SELECTED',publication:'NOT_SUBMITTED',may_have_submitted:true}),false);
 const read={status:'READ_UNCERTAIN',inspection:{read_completed:false},external_writes_performed:false,submit_attempted:false};
 const base={taskId:'a'.repeat(64),platforms:['wechat_channels'],results:{wechat_channels:read}};
 assert.equal(projectTaskResult({...base,records:{wechat_channels:zero}}).platforms.wechat_channels.state,'FILE_SELECTED');
 for(const record of [{...zero,submit_actions:null},{...zero,submit_actions:1},{...zero,state:'UNKNOWN_AFTER_SUBMIT',publication:'UNKNOWN'}]) {
  const row=projectTaskResult({...base,records:{wechat_channels:record}}).platforms.wechat_channels;
  // A platform that may already have submitted is only ever told to read its original operation again.
  assert.equal(row.state,'UNKNOWN_AFTER_SUBMIT');assert.equal(row.may_have_submitted,true);assert.equal(row.next,'STATUS_READ_ONLY');
 }
 const held=projectTaskResult({...base,records:{wechat_channels:{...zero,needs_support:{code:'ORIGINAL_ERROR'}}}}).platforms.wechat_channels;
 assert.equal(held.state,'FILE_SELECTED');assert.equal(held.next,'NEEDS_SUPPORT');
});
const wcScopeFixture=JSON.parse(readFileSync(process.env.R36_TREE?pathToFileURL(process.env.R36_TREE+'/tests/migration/fixtures/wc-task-aggregate-20261115.json'):new URL('./fixtures/wc-task-aggregate-20261115.json',import.meta.url),'utf8'));
async function historicalResumeScopeFixture(t,{originalFailure=false}={}) {
 const f=await fixture(t),first=await f.host.call('publish',{version:1,platforms:['wechat_channels']});
 const record=f.host.records.get(SID),p=Object.values(record.pipelines).find(x=>x.kind==='publish');
 const value=structuredClone(wcScopeFixture.value),success=structuredClone(wcScopeFixture.producerSuccess);
 if(!originalFailure) {
  value.intent_id=success.intent_id;value.results.wechat_channels=success.results.wechat_channels;
  value.child_intents.wechat_channels=success.child_intents.wechat_channels;
  value.current_invocation_effects=success.current_invocation_effects;value.execution_trace=success.execution_trace;
 }
 value.manifest_sha256=manifestHash;
 p.data.taskIntentId=value.intent_id;
 for(const[pf,prior]of Object.entries(wcScopeFixture.hostPrior))p.data.platforms[pf]={...p.data.platforms[pf],...structuredClone(prior),toolNext:pf==='wechat_channels'?'RESUME':pf==='douyin'?'NONE':'NEW_CARD',failures:{}};
 f.host.records.save(SID,record);
 const before=structuredClone(p.data.platforms);
 value.publish_task=projectTaskResult({taskId:value.intent_id,platforms:['wechat_channels'],records:{wechat_channels:{...wcScopeFixture.pb09,state:originalFailure?'FILE_SELECTED':success.projectedState}},results:value.results,manifestPath:first.manifestPath});
 f.seen.resumeResult=value;
 const status=await f.host.call('task_status',{});f.host.human('确认发布');
 return{...f,value,before,args:{manifestPath:first.manifestPath,expectedPublishBinding:status.pipelines.find(x=>x.kind==='publish').publishBinding.revision,platforms:['wechat_channels']}};
}
test('r36 confirmed WC TASK resume preserves nonrequested historical KH binding and submitted DY',async t=>{
 const f=await historicalResumeScopeFixture(t),r=await f.host.call('publish',f.args);
 assert.notEqual(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));assert.equal(r.overall,'DONE',JSON.stringify(r));
 const p=Object.values(f.host.readRecord().pipelines).find(x=>x.kind==='publish');
 assert.equal(p.data.platforms.wechat_channels.intentId,f.value.child_intents.wechat_channels.intent_id);
 assert.deepEqual(p.data.platforms.kuaishou,f.before.kuaishou);assert.deepEqual(p.data.platforms.douyin,f.before.douyin);
 assert.equal(f.seen.resumes,1);assert.equal(f.seen.direct,1);
});
for(const mode of ['original-incomplete-failure','missing-effects','incomplete-effects','missing-trace','extra-platform-write','wrong-trace-child','missing-stage-child','null-stage','extra-effect','extra-stage-effect','effect-disagrees','missing-current-manifest','wrong-root','same-manifest-child-drift','unknown-historical-row','missing-historical-submit','missing-historical-effect','possible-historical-submit','conflicting-historical-risk','submitted-historical-row'])test('r36 TASK resume scope preserves bindings for '+mode,async t=>{
 const f=await historicalResumeScopeFixture(t,{originalFailure:mode==='original-incomplete-failure'}),v=f.value,h=v.results.kuaishou;
 if(mode==='missing-effects')delete v.current_invocation_effects;
 if(mode==='incomplete-effects')v.current_invocation_effects.complete=false;
 if(mode==='missing-trace')delete v.execution_trace;
 if(mode==='extra-platform-write')v.execution_trace.push({...structuredClone(v.execution_trace[0]),platform:'kuaishou',intent_id:v.child_intents.kuaishou.intent_id});
 if(mode==='wrong-trace-child')v.execution_trace[0].intent_id=v.execution_trace[0].original_page_intent_id;
 if(mode==='missing-stage-child')delete v.execution_trace[0].intent_id;
 if(mode==='null-stage')v.execution_trace=[null];
 if(mode==='extra-effect')v.current_invocation_effects.delete_attempted=false;
 if(mode==='extra-stage-effect')v.execution_trace[0].stage_effects.delete_attempted=false;
 if(mode==='effect-disagrees')v.current_invocation_effects.submit_attempted=false;
 if(mode==='missing-current-manifest')delete v.manifest_sha256;
 if(mode==='wrong-root')v.intent_id=v.publish_task.task_id='b'.repeat(64);
 if(mode==='same-manifest-child-drift')h.effective_manifest_sha256=manifestHash;
 if(mode==='unknown-historical-row'){h.status='UNCERTAIN';h.external_effect='UNKNOWN';}
 if(mode==='missing-historical-submit')delete h.submit_attempted;
 if(mode==='missing-historical-effect')delete h.external_effect;
 if(mode==='possible-historical-submit')h.submit_attempted=true;
 if(mode==='conflicting-historical-risk')h.may_have_submitted=true;
 if(mode==='submitted-historical-row')h.status='SUBMITTED';
 const r=await f.host.call('publish',f.args),historicalOnly=['incomplete-effects','unknown-historical-row','missing-historical-submit','missing-historical-effect','possible-historical-submit','conflicting-historical-risk','submitted-historical-row'].includes(mode);
 if(historicalOnly)assert.notEqual(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));else assert.equal(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));
 const p=Object.values(f.host.readRecord().pipelines).find(x=>x.kind==='publish');
 assert.deepEqual(p.data.platforms.kuaishou,f.before.kuaishou);assert.deepEqual(p.data.platforms.douyin,f.before.douyin);
 assert.equal(f.seen.resumes,1);assert.equal(f.seen.direct,1);
});


// R40: an incomplete current KH recovery does not rebind historical WC V5 into this V4 Host.
const currentKh40=JSON.parse(readFileSync((process.env.R40_TREE??fileURLToPath(new URL('../../',import.meta.url)))+'/tests/migration/fixtures/kh-current-error-scope-20261116.json','utf8'));
async function currentKhScope40(t){
 const f=await fixture(t),first=await f.host.call('publish',{version:1,platforms:['kuaishou']});
 const record=f.host.records.get(SID),p=Object.values(record.pipelines).find(x=>x.kind==='publish'),value=structuredClone(currentKh40.value),oldHash=value.manifest_sha256;
 p.data.taskIntentId=value.intent_id;
 for(const [pf,prior]of Object.entries(currentKh40.hostPrior))p.data.platforms[pf]={...p.data.platforms[pf],...structuredClone(prior),failures:{}};
 value.manifest_sha256=manifestHash;for(const row of Object.values(value.results))if(row.effective_manifest_sha256===oldHash)row.effective_manifest_sha256=manifestHash;
 value.publish_task=projectTaskResult({taskId:value.intent_id,platforms:['kuaishou'],records:{kuaishou:structuredClone(currentKh40.pb09)},results:value.results,manifestPath:first.manifestPath});
 f.host.records.save(SID,record);const before=structuredClone(p.data.platforms);f.seen.directResult=value;
 const status=await f.host.call('task_status',{});
 return {...f,value,before,args:{manifestPath:first.manifestPath,expectedPublishBinding:status.pipelines.find(x=>x.kind==='publish').publishBinding.revision,platforms:['kuaishou']}};
}
test('r40 actual KH uploaded recovery error keeps its leaf and original historical bindings',async t=>{
 const f=await currentKhScope40(t),r=await f.host.call('publish',f.args);
 assert.notEqual(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));
 assert.equal(r.platforms.kuaishou.error.code,'DIRECT_PUBLISH_RESUME_STATE_INVALID');
 const p=Object.values(f.host.readRecord().pipelines).find(x=>x.kind==='publish');
 assert.equal(p.data.platforms.kuaishou.intentId,f.value.child_intents.kuaishou.intent_id);assert.equal(p.data.platforms.kuaishou.state,'FILE_SELECTED');
 assert.deepEqual(p.data.platforms.wechat_channels,f.before.wechat_channels);assert.deepEqual(p.data.platforms.douyin,f.before.douyin);
 assert.equal(f.value.current_invocation_effects.complete,false);assert.equal(f.value.current_invocation_effects.upload_attempted,true);assert.equal(f.value.current_invocation_effects.submit_attempted,null);
 assert.equal(f.seen.direct,2);assert.equal(f.seen.resumes??0,0);assert.equal(f.seen.status??0,0);
});
for(const mutation of ['other-platform-action','different-current-child','same-manifest-history','wrong-root','wrong-manifest','missing-scope','missing-trace','null-stage'])test('r40 incomplete KH result rejects '+mutation,async t=>{
 const f=await currentKhScope40(t),v=f.value;
 if(mutation==='other-platform-action')v.execution_trace.push({platform:'wechat_channels',intent_id:v.child_intents.wechat_channels.intent_id});
 if(mutation==='different-current-child')v.execution_trace[0].intent_id='a'.repeat(64);
 if(mutation==='same-manifest-history')v.results.wechat_channels.effective_manifest_sha256=manifestHash;
 if(mutation==='wrong-root')v.intent_id=v.publish_task.task_id='b'.repeat(64);
 if(mutation==='wrong-manifest')v.manifest_sha256='c'.repeat(64);
 if(mutation==='missing-scope')delete v.current_invocation_effects;
 if(mutation==='missing-trace')delete v.execution_trace;
 if(mutation==='null-stage')v.execution_trace=[null];
 const r=await f.host.call('publish',f.args);assert.match(r.error?.code??'',/^PUBLISH_RECEIPT_(?:BINDING|MANIFEST)_MISMATCH$/);
 const p=Object.values(f.host.readRecord().pipelines).find(x=>x.kind==='publish');assert.deepEqual(p.data.platforms.wechat_channels,f.before.wechat_channels);assert.deepEqual(p.data.platforms.douyin,f.before.douyin);
 assert.equal(f.seen.direct,2);assert.equal(f.seen.resumes??0,0);assert.equal(f.seen.status??0,0);
});

test('r40 current KH possible submission remains read-only with incomplete recovery effects',async t=>{
 const f=await currentKhScope40(t);f.value.publish_task.platforms.kuaishou={state:'UNKNOWN_AFTER_SUBMIT',may_have_submitted:true,next:'STATUS_READ_ONLY',publication:'UNKNOWN'};
 const r=await f.host.call('publish',f.args);assert.notEqual(r.error?.code,'PUBLISH_RECEIPT_BINDING_MISMATCH',JSON.stringify(r));
 assert.equal(r.platforms.kuaishou.next,'STATUS_READ_ONLY');assert.equal(r.platforms.kuaishou.may_have_submitted,true);assert.equal(r.card,undefined);
 const p=Object.values(f.host.readRecord().pipelines).find(x=>x.kind==='publish');assert.deepEqual(p.data.platforms.wechat_channels,f.before.wechat_channels);assert.deepEqual(p.data.platforms.douyin,f.before.douyin);
 assert.ok(f.seen.direct>0);assert.equal(f.seen.status??0,0);
});

for (const reupload of [true, undefined]) test(`publish refuses a nonempty repost list before any platform call (reupload=${reupload})`, async t => {
  const {host, seen} = await fixture(t);
  host.human('我已删除快手原草稿，请把同一成片重新上传到快手。');
  const calls = [];
  const execute = host.ctx.tools.execute;
  host.ctx.tools.execute = input => {
    if (input.name.startsWith('platform_publish_')) calls.push(input.name);
    return execute(input);
  };
  const result = await host.call('publish', {
    version:1, platforms:['kuaishou'], ...(reupload ? {reupload} : {}),
    intentResolution:{cleanupFacts:[{platform:'kuaishou',kind:'DRAFT_ABSENT'}], repostDeletedPlatforms:['kuaishou']},
  });
  assert.deepEqual(calls, []);
  assert.equal(result.error?.code, 'REUPLOAD_CLEANUP_FACT_REQUIRED', JSON.stringify(result));
  assert.equal(seen.direct, 0);
  assert.equal(seen.reads, 0);
});

test('an empty repost list keeps the normal confirmation path when reupload is omitted', async t => {
  const {host} = await fixture(t);
  const result = await host.call('publish', {
    version:1, platforms:['kuaishou'],
    intentResolution:{cleanupFacts:[{platform:'kuaishou',kind:'DRAFT_ABSENT'}], repostDeletedPlatforms:[]},
  });
  assert.equal(result.card.card_id, 'native-first-card');
});

test('deleted unsubmitted Kuaishou draft keeps its accepted facts and the original one-platform confirmation', async t => {
  const {host, seen} = await fixture(t);
  const cardId = 'a'.repeat(32);
  const resolution = {cleanupFacts:[{platform:'kuaishou', kind:'DRAFT_ABSENT'}], repostDeletedPlatforms:[]};
  seen.directResult = {status:'CONFIRMATION_REQUIRED',card:{card_id:cardId, platforms:['kuaishou']}};
  const first = await host.call('publish', {version:1, platforms:['kuaishou']});
  assert.equal(first.card.card_id, cardId);
  const record = host.records.get(SID), p = Object.values(record.pipelines).find(x => x.kind === 'publish');
  p.data.reupload = {requestSource:'original',resolution, platforms:{kuaishou:{state:'CLOSED',proof:{persisted:true},
    binding:{platform:'kuaishou',submit_attempted:false}}}};
  host.records.save(SID, record);
  host.human('我已删除快手原草稿，为什么还会卡住，请修软件');
  const explain = await host.call('publish',{version:1, platforms:['kuaishou']});
  assert.equal(explain.publication ?? explain.result?.publication, 'NO_ACTION_THIS_TURN', JSON.stringify(explain));
  assert.equal(seen.direct, 1);
  host.human('确认只发快手一次');
  await host.call('publish', {version:1, platforms:['kuaishou']});
  assert.equal(seen.direct, 2);
  assert.deepEqual(seen.lastDirect.platforms,['kuaishou']);
  assert.equal(seen.lastDirect.confirmationId,cardId);
  assert.deepEqual(seen.lastDirect.intentResolution,resolution);
});

test('explicit reupload can reuse the bound cleanup source on a later turn', async t => {
  const {host, seen} = await fixture(t);
  const cardId='c'.repeat(32);
  seen.directResult={status:'CONFIRMATION_REQUIRED',card:{card_id:cardId, platforms:['kuaishou']}};
  await host.call('publish',{version:1,platforms:['kuaishou']});
  const rec=host.records.get(SID), p=Object.values(rec.pipelines).find(p=>p.kind==='publish');
  const resolution={cleanupFacts:[{platform:'kuaishou',kind:'DRAFT_ABSENT',source:{humanMessageId:'old-human'}}],repostDeletedPlatforms:[]};
  p.data.taskIntentId='d'.repeat(64);
  p.data.platforms.kuaishou.intentId='e'.repeat(64);
  p.data.reupload={requestSource:'original',resolution,platforms:{kuaishou:{state:'CLOSED',proof:{persisted:true},
    binding:{platform:'kuaishou',manifest_sha256:manifestHash,submit_attempted:false,task_intent_id:p.data.taskIntentId,
      intent_id:p.data.platforms.kuaishou.intentId}}}};
  host.records.save(SID,rec);
  host.human('请把这条成片重新发布到快手。');
  const value=await host.call('publish',{version:1,platforms:['kuaishou'],reupload:true});
  assert.equal(value.overall,'NEEDS_CONFIRMATION',JSON.stringify(value));
  assert.deepEqual(seen.lastDirect.intentResolution,resolution);
  assert.equal(p.data.reupload.requestSource,'original');
});
for (const terminal of ['SUBMITTED','UNKNOWN_AFTER_SUBMIT']) test('5923 local adapter single Kuaishou submission '+terminal, async t=>{
 const {host,seen}=await fixture(t), platform='kuaishou', id='a'.repeat(32), child='b'.repeat(64), root='c'.repeat(64);
 seen.directResult={status:'CONFIRMATION_REQUIRED',card:{card_id:id,platforms:[platform]}};
 const first=await host.call('publish',{version:1,platforms:[platform]});
 const rec=host.records.get(SID),p=Object.values(rec.pipelines).find(x=>x.kind==='publish');
 p.data.reupload={resolution:{cleanupFacts:[{platform,kind:'DRAFT_ABSENT',source:{humanMessageId:'recorded'}}],repostDeletedPlatforms:[]},platforms:{kuaishou:{state:'CLOSED',proof:{persisted:true},binding:{platform,submit_attempted:false}}}};
 host.records.save(SID,rec);
 host.human('确认只发快手一次');
 seen.directResult={status:terminal,publish_task:{task_id:root,platforms:{kuaishou:{state:terminal,intent_id:child,may_have_submitted:true,next:terminal==='SUBMITTED'?'NONE':'STATUS_READ_ONLY'}}}};
 const submitted=await host.call('publish',{version:1,platforms:[platform]});
 assert.equal(seen.direct,2);assert.equal(seen.lastDirect.confirmationId,id);
 assert.equal(submitted.platforms.kuaishou.next,terminal==='SUBMITTED'?'NONE':'STATUS_READ_ONLY',JSON.stringify(submitted));
 host.human('把这条成片发布到快手。');
 await host.call('publish',{manifestPath:first.manifestPath,platforms:[platform]});
 assert.equal(seen.direct,2);assert.equal(seen.resumes??0,0);
});

test('a numbered work and its version preserve exactly the named publication destinations', async () => {
  const {productionPublishPlatforms} = await import('../../app/input/packages/dsh-platform-publish/lib/publish-consent.js');
  for (const [rawText, expected] of [
    ['把作品 202611300001 V2 发布到快手',['kuaishou']],
    ['发布作品 202611300001 V2 到快手',['kuaishou']],
    ['把作品 202611300001 V2 同时发布到抖音、视频号和快手',platforms],
    ['把那条视频发到视频号',['wechat_channels']],
    ['怎么把作品 202611300001 V2 发布到快手？',[]],
    ['不要把作品 202611300001 V2 发布到快手',[]],
  ]) assert.deepEqual(productionPublishPlatforms({rawText,humanMessageId:'m'},platforms),expected,rawText);
});

test('publish distinguishes absent capability before dispatch from UNKNOWN_TOOL after dispatch on the same request', async t => {
  for (const registered of [false, true]) await t.test(registered ? 'entered executor' : 'absent at admission', async t => {
    const { host, seen } = await fixture(t);
    const target = ['douyin', 'wechat_channels'];
    const execute = host.ctx.tools.execute;
    let directCalls = 0;
    host.ctx.tools.executable = name => name === 'platform_publish_direct' && !registered ? undefined : { name };
    host.ctx.tools.execute = async input => {
      if (input.name !== 'platform_publish_direct') return execute(input);
      directCalls++;
      return { results: [{ callId: input.calls[0].id, result: {
        isError: true, error: { info: { code: 'UNKNOWN_TOOL' } },
        content: [{ type: 'text', text: 'Error: UNKNOWN_TOOL' }],
      } }], additionalContexts: [], concluded: false };
    };
    const first = await host.call('publish', { version: 1, platforms: target });
    const pipeline = () => Object.values(host.readRecord().pipelines).find(p => p.kind === 'publish');
    const attempt = pipeline().steps.find(s => s.stage === 'publish' && s.name === 'platform_publish_direct');
    assert.equal(attempt.state, registered ? 'STARTED' : 'FAILED');
    if (!registered) {
      assert.equal(attempt.toolOutcome, 'NOT_DISPATCHED');
      assert.equal(attempt.execution.state, 'NOT_STARTED');
    }
    // Reopen with the same binding. An unreadable status cannot clear an ambiguous write.
    const previous = host.ctx.tools.execute;
    host.ctx.tools.execute = async input => {
      if (input.name !== 'platform_publish_status_read') return previous(input);
      throw Object.assign(new Error('status unavailable'), { code: 'UNKNOWN_TOOL' });
    };
    const resumed = await host.call('publish', { manifestPath: first.manifestPath, expectedPublishBinding: first.publishBinding.revision, platforms: target });
    for (const pf of target) {
      const row = resumed.platforms[pf];
      assert.equal(row.may_have_submitted, registered);
      assert.equal(row.state, registered ? 'UNKNOWN_AFTER_SUBMIT' : 'FAILED_NO_WRITE');
      if (registered) assert.equal(row.next, 'STATUS_READ_ONLY');
      else assert.equal(row.publication, 'NOT_SUBMITTED');
    }
    assert.equal(directCalls, registered ? 1 : 0);
    assert.equal(seen.resumes ?? 0, 0);
  });
});
