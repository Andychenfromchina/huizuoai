import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rm } from 'node:fs/promises';
const require = createRequire(new URL('../../core/packages/core/tools/lib/index.js', import.meta.url));
const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
const { createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'));
const { default: SystemPrompt } = await import('../../core/packages/core/system-prompt/lib/index.js');
const { default: ToolRuntime } = await import('../../core/packages/core/tools/lib/index.js');
// Reuse the already frozen original source-test facility; add no loader/alias.
const { mod, createWorld, createHost, SESSION, platform } = await import('./one-sentence-prd-t6-r1-modules.mjs');
const { publishFixture } = await import('./one-sentence-prd-t6-r1-publish-fixture.mjs');
const { mountFixture } = await import('./one-sentence-prd-r4-r1-publish-fixture.mjs');
const { createDirectHumanPublisher } = await platform('direct-human-publisher.js');

async function statusFixture(t) {
  const f = publishFixture(t, '把这个视频发布到抖音');
  // Keep the original file/Host/credential fixtures. This adapter adds the
  // external read surfaces absent from the older write-only site fixture.
  const adapter = { platforms: ['douyin'],
    async preflight({ origin }) { return { loggedIn: true, canPublish: true,
      accountName: 'fixture-user', evidence: { url: origin, checkedAt: new Date().toISOString() } }; },
    async inspectUncertainUpload() { return { decision: 'NO_REMOTE_EFFECT', recovery_state: 'NO_VISIBLE_REMOTE_RESULT',
      remote_effect: 'ABSENT', evidence: { complete: true, session_verified: true, operator_verified: true,
        identity_check_mode: 'SKIPPED_BY_DEFAULT', management_matching_rows: 0 } }; },
    async inspectBoundCompose() { return { bound_page_verified: false }; },
    async upload(input) {
      f.counts.upload.push({ platform: input.platform, intentId: input.intentId });
      await input.composePageLifecycle.recordOwned({ target_id: 'fixture-douyin', origin: input.origin, path: '/creator-micro/content/upload' });
      await input.composePageLifecycle.recordFileBound({ video_file_binding_sha256: input.sealedAssets.video.sha256 });
      await input.composePageLifecycle.recordPrepared({ fixture: true });
      return { uploadRef: 'fixture-upload-douyin' };
    },
    async submit(input) { f.counts.submit.push({ platform: input.platform, intentId: input.intentId }); return { accepted: true }; },
  };
  const publisher = createDirectHumanPublisher({ workspaceRoot: f.exec.agent.session.header.cwd,
    hostStateRoot: f.host.userData, adapter });
  t.after(() => publisher.close());
  return mountFixture({ ...f, publisher });
}

async function kernelStatus(t, host, args = {}) {
  const ctx = new Context(); let scope;
  const session = host.ctx.sessions.get(SESSION), agent = { id: session.id, session };
  await ctx.plugin(SystemPrompt, {}); await ctx.plugin(ToolRuntime);
  await ctx.plugin(Object.assign(inner => { scope = createScope(inner, agent); }, { inject: ['tools', 'systemPrompt'] }));
  t.after(() => { scope.dispose(); ctx.fiber.dispose(); });
  scope.ctx.provide('agents', { get: id => id === agent.id ? agent : undefined });
  scope.ctx.provide('sessions', { get: id => id === session.id ? session : undefined });
  // Register the unchanged actual task_status definition, including its output
  // schema and projection, into the normal compiled ToolRuntime consumer.
  ctx.tools.register(host.ctx.tools.get('task_status'));
  return ctx.tools.execute({ name: 'task_status', arguments: args, callId: 'synthetic-status-read',
    agent, signal: new AbortController().signal });
}
function lossless(result) {
  assert.notEqual(result.isError, true, JSON.stringify(result.error ?? result));
  assert.equal(result.value.schema_version, 'huizuo-task-status.v1');
  assert.deepEqual(JSON.parse(JSON.stringify(result.value)), result.value);
  assert.ok(Object.isFrozen(result.value));
}
test('Build90 B29/B12: empty original task status crosses the actual ToolRuntime lossless-output boundary', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); });
  const world = createWorld(), host = createHost(mod, world);
  t.after(() => rm(host.userData, { recursive: true, force: true }));
  lossless(await kernelStatus(t, host));
  assert.ok(world.calls.every(call => call.name === 'video_settings' && call.args.request.action === 'read'));
});
test('Build90 B29/B12: an original pending publish card remains lossless in task_status without external writes', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); });
  const f = await statusFixture(t);
  const pending = await f.host.call('publish', { manifestPath: f.manifestPath, platforms: ['douyin'] });
  assert.equal(pending.overall, 'NEEDS_CONFIRMATION');
  const original = f.host.readRecord(), publish = Object.values(original.pipelines).find(p => p.kind === 'publish');
  assert.ok(publish, 'must exercise the real original publish pipeline record');
  assert.equal(f.counts.upload.length, 0); assert.equal(f.counts.submit.length, 0);
  const result = await kernelStatus(t, f.host); lossless(result);
  assert.ok(result.value.pipelines.some(p => p.id === publish.id));
  assert.equal(f.counts.upload.length, 0); assert.equal(f.counts.submit.length, 0);
  assert.deepEqual(f.host.readRecord().pipelines[publish.id], original.pipelines[publish.id]);
});
test('Build90 B29/B12: post-submit read of the original bound page survives the real lossless-output consumer', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); });
  const f = await statusFixture(t);
  const first = await f.host.call('publish', { manifestPath: f.manifestPath, platforms: ['douyin'] });
  assert.equal(first.overall, 'NEEDS_CONFIRMATION');
  assert.equal(f.counts.submit.length, 0); assert.ok(first.publishBinding?.revision);
  f.host.human('确认发布');
  const posted = await f.host.call('publish', { manifestPath: f.manifestPath, platforms: ['douyin'],
    expectedPublishBinding: first.publishBinding.revision });
  assert.equal(f.counts.submit.length, 1, JSON.stringify(posted)); assert.ok(posted.publishBinding?.revision);
  const before = { upload: f.counts.upload.length, submit: f.counts.submit.length };
  const result = await kernelStatus(t, f.host, { refresh: true, manifestPath: f.manifestPath,
    platforms: ['douyin'], expectedPublishBinding: posted.publishBinding.revision });
  lossless(result); assert.ok(result.value.platform_reads?.douyin);
  assert.deepEqual({ upload: f.counts.upload.length, submit: f.counts.submit.length }, before);
});
