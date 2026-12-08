// Task 5 F10: the WeChat management-page presence a read has proven is kept as its own layer beside the submit
// receipt, the review status and the public visibility. A later weaker observation never erases an earlier positive one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadHost, createWorld, createHost, SESSION, SID } from './helpers/pipeline-fake-host.mjs';

const base = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = '/materials/media-output/run-task5/manifest.json';
const intentId = 'c'.repeat(64), root = 'a'.repeat(64);
const digest = createHash('sha256').update('{}').digest('hex');
const ok = value => ({ value, content: [{ type: 'text', text: JSON.stringify(value) }] });
const evidence = { schema_version: 'baishang-visible-management-evidence.v1', source: 'STATUS_READ', platform: 'wechat_channels',
  proof_scope: 'VISIBLE_MANAGEMENT_ROW', management_status: 'UNKNOWN', match_count: 1, thumbnail_present: true,
  row_identity: null, row_text_sha256: 'a'.repeat(64), published_at_text: '今天 12:22', published_at_candidate_count: 1, submission_correlation: null };

function fixture(t, statusResponse) {
  const world = createWorld();
  const mod = { ...base, pipelines: { ...base.pipelines, registerPipelines: options => base.pipelines.registerPipelines({ ...options,
    config: { ...options.config, readFile: path => { assert.ok(path.startsWith('/'), 'Host reads an absolute manifest'); return '{}'; } } }) } };
  const h = createHost(mod, world, { text: '给这条视频加字幕和六张封面，做好发抖音视频号快手', workspace: '/host-workspace' });
  h.ctx.sessions.get(SESSION).header.cwd = '/materials';
  t.after(() => rmSync(h.userData, { recursive: true, force: true }));
  const execute = h.ctx.tools.execute, reads = [], publishes = [];
  h.ctx.tools.execute = async batch => {
    const call = batch.calls[0], args = JSON.parse(call.arguments);
    let value;
    if (call.name === 'platform_publish_status_read') { reads.push(args); value = statusResponse(args); }
    if (call.name === 'platform_publish_direct') { publishes.push(args);
      value = { platforms: { wechat_channels: { state: 'UNKNOWN_AFTER_SUBMIT', intent_id: intentId, may_have_submitted: true, next: 'STATUS_READ_ONLY' } } }; }
    if (value) return { results: [{ callId: call.id, result: ok(value) }], additionalContexts: [], concluded: false };
    return execute(batch);
  };
  return { h, reads, publishes };
}
const drift = args => ({ platform: 'wechat_channels', manifest_sha256: digest, package_id: 'original-task', source_video_sha256: 'b'.repeat(64),
  upload_attempted: false, external_writes_performed: false, submit_attempted: false,
  schema_version: 'baishang-bound-compose-status-read.v1', status: 'READ_UNCERTAIN', intent_id: intentId,
  inspection: { code: 'ACTION_PAGE_BINDING_DRIFT', read_completed: false, binding_state: 'PREPARED', submit_attempt_count: 0 } });
const management = (status, observedAt, visible) => ({ platform: 'wechat_channels', manifest_sha256: digest, package_id: 'original-task',
  source_video_sha256: 'b'.repeat(64), upload_attempted: false, external_writes_performed: false, submit_attempted: false,
  schema_version: 'baishang-management-status-read.v1', status, observed_at: observedAt,
  inspection: { read_completed: visible, final_publication_verified: false, management_visible_evidence: visible ? evidence : null } });
const notRefreshed = () => ({ state: 'NOT_SUBMITTED' });

test('a proven management-page presence is kept beside the receipt, the review status and the visibility', async t => {
  let refresh = false;
  const f = fixture(t, args => !refresh ? notRefreshed() : args.intentId ? drift(args) : management('SUBMITTED_PRESENT', '2026-12-06T04:24:43.142Z', true));
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  refresh = true;
  const view = (await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true })).platform_reads.wechat_channels;
  assert.equal(view.original_page.code, 'ACTION_PAGE_BINDING_DRIFT');
  assert.equal(view.state, 'UNKNOWN_AFTER_SUBMIT', 'the submit receipt layer is not promoted');
  assert.equal(view.management, 'UNKNOWN', 'the review status stays unknown');
  assert.equal(view.management_read.status, 'SUBMITTED_PRESENT');
  assert.equal(view.management_read.final_publication_verified, false, 'presence is not public visibility');
  assert.deepEqual(view.management_presence, { status: 'SUBMITTED_PRESENT', observed_at: '2026-12-06T04:24:43.142Z' });
  const row = Object.values(f.h.records.get(SID).pipelines).find(p => p.kind === 'publish').data.platforms.wechat_channels;
  assert.deepEqual(row.managementPresence, { status: 'SUBMITTED_PRESENT', observed_at: '2026-12-06T04:24:43.142Z' });
  assert.equal(f.publishes.length, 1);
});

test('a later weaker read records itself and never erases the earlier presence', async t => {
  let refresh = false, weak = false;
  const f = fixture(t, args => !refresh ? notRefreshed() : args.intentId ? drift(args)
    : weak ? management('READ_UNCERTAIN', '2026-12-06T04:26:00.000Z', false) : management('SUBMITTED_PRESENT', '2026-12-06T04:24:43.142Z', true));
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  refresh = true;
  await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true });
  weak = true;
  const view = (await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true })).platform_reads.wechat_channels;
  assert.equal(view.management_read.status, 'READ_UNCERTAIN');
  assert.deepEqual(view.management_presence, { status: 'SUBMITTED_PRESENT', observed_at: '2026-12-06T04:24:43.142Z' });
  assert.deepEqual(view.later_read, { status: 'READ_UNCERTAIN', observed_at: '2026-12-06T04:26:00.000Z' });
  assert.equal(view.state, 'UNKNOWN_AFTER_SUBMIT');
  assert.equal(view.management_read.final_publication_verified, false);
  assert.equal(f.publishes.length, 1, 'a weaker read starts no publish');
});

test('a stale same-status read keeps the earlier proven observation time', async t => {
  let refresh = false, stale = false;
  const f = fixture(t, args => !refresh ? notRefreshed() : args.intentId ? drift(args)
    : stale ? management('SUBMITTED_PRESENT', '2026-12-06T04:04:00.000Z', true) : management('SUBMITTED_PRESENT', '2026-12-06T04:24:43.142Z', true));
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  refresh = true;
  await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true });
  stale = true;
  const view = (await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true })).platform_reads.wechat_channels;
  assert.deepEqual(view.management_presence, { status: 'SUBMITTED_PRESENT', observed_at: '2026-12-06T04:24:43.142Z' });
  assert.deepEqual(view.later_read, { status: 'SUBMITTED_PRESENT', observed_at: '2026-12-06T04:04:00.000Z' });
});

test('a later weaker positive keeps the stronger evidence and records its own observation', async t => {
  let refresh = false, weaker = false;
  const f = fixture(t, args => !refresh ? notRefreshed() : args.intentId ? drift(args)
    : weaker ? management('SUBMITTED_PRESENT', '2026-12-06T04:26:00.000Z', true) : management('SUBMITTED_PROCESSING', '2026-12-06T04:24:43.142Z', true));
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  refresh = true;
  await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true });
  weaker = true;
  const view = (await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true })).platform_reads.wechat_channels;
  assert.deepEqual(view.management_presence, { status: 'SUBMITTED_PROCESSING', observed_at: '2026-12-06T04:24:43.142Z' });
  assert.deepEqual(view.later_read, { status: 'SUBMITTED_PRESENT', observed_at: '2026-12-06T04:26:00.000Z' });
  assert.equal(view.state, 'UNKNOWN_AFTER_SUBMIT');
});

test('a second process cold-reads the saved presence through an ordinary task_status', async t => {
  const { spawnSync } = await import('node:child_process');
  let refresh = false;
  const f = fixture(t, args => !refresh ? notRefreshed() : args.intentId ? drift(args) : management('SUBMITTED_PRESENT', '2026-12-06T04:24:43.142Z', true));
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  refresh = true;
  const hot = await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true });
  const childProgram = `
    import { loadHost, createWorld, createHost, SESSION, SID } from './helpers/pipeline-fake-host.mjs';
    import { fileURLToPath } from 'node:url';
    const [userData] = process.argv.slice(2);
    const mod = await loadHost(fileURLToPath(new URL('../../', import.meta.url)));
    const h = createHost(mod, createWorld(), { workspace: '/host-workspace', userData });
    h.ctx.sessions.get(SESSION).header.cwd = '/materials';
    const prior = Object.values(h.records.get(SID).pipelines).find(p => p.kind === 'publish').data.platforms.wechat_channels.managementPresence;
    const calls = [];
    h.ctx.tools.execute = input => { calls.push(...(input.calls ?? [input]).map(x => x.name)); throw Error('offline test intercept'); };
    const bare = await h.call('task_status', {});
    console.log(JSON.stringify({ pid: process.pid, persisted: prior, bareCalls: calls, bareHasObservedAt: !!prior?.observed_at && JSON.stringify(bare).includes(prior.observed_at) }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-', f.h.userData],
    { input: childProgram, encoding: 'utf8', cwd: fileURLToPath(new URL('.', import.meta.url)) });
  assert.equal(child.status, 0, child.stderr);
  const read = JSON.parse(child.stdout.trim());
  assert.notEqual(read.pid, process.pid);
  assert.deepEqual(read.persisted, hot.platform_reads.wechat_channels.management_presence);
  assert.deepEqual(read.bareCalls, []);
  assert.ok(read.bareHasObservedAt, 'an ordinary cold task_status exposes the saved presence and its observation time');
});

test('a targeted original manifest never inherits another operation\'s management evidence', async t => {
  const other = '/materials/media-output/run-task5-other/manifest.json';
  let proof = false;
  const f = fixture(t, args => !proof || args.manifestPath === other ? notRefreshed()
    : args.intentId ? drift(args) : management('SUBMITTED_PRESENT', '2026-12-06T04:24:43.142Z', true));
  await f.h.call('publish', { manifestPath: manifest, platforms: ['wechat_channels'] });
  proof = true;
  const a = await f.h.call('task_status', { manifestPath: manifest, platforms: ['wechat_channels'], refresh: true });
  assert.equal(a.platform_reads.wechat_channels.management_presence?.status, 'SUBMITTED_PRESENT');
  assert.equal(a.management_presence?.wechat_channels?.status, 'SUBMITTED_PRESENT', 'its own evidence stays readable');
  proof = false;
  await f.h.call('publish', { manifestPath: other, platforms: ['wechat_channels'] });
  const pipelines = Object.values(f.h.records.get(SID).pipelines).filter(v => v.kind === 'publish');
  const b = await f.h.call('task_status', { manifestPath: other, platforms: ['wechat_channels'], refresh: false });
  assert.ok(pipelines.some(v => v.data.manifestPath === manifest) && pipelines.some(v => v.data.manifestPath === other),
    'two distinct original local operations exist');
  assert.ok(!b.management_presence?.wechat_channels, 'the other selected original manifest has never had a positive observation');
});
