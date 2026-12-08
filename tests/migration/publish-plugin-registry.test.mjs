import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context } from '../../core/node_modules/@deepseek-ai/cordis/lib/index.js';
import { ToolsService } from '../../core/node_modules/@deepseek-ai/dsh-tools/lib/index.js';
import * as nativeExecutor from '../../core/node_modules/@deepseek-ai/dsh-tool-executor-native/lib/index.js';
import * as publishPlugin from '../../app/input/packages/dsh-platform-publish/lib/index.js';
import { executeNestedTool } from '../../app/agent-host/lib/tool-batch.mjs';

test('publishing plugin mounts atomically and nested publish and read reach their session guard', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publish-registry-'));
  const ctx = new Context();
  t.after(() => rm(root, { recursive: true, force: true }));
  ctx.provide('systemPrompt', { tools() {} });
  const toolsFiber = ctx.plugin(ToolsService);
  await toolsFiber.await();
  const executorFiber = ctx.plugin(nativeExecutor);
  await executorFiber.await();
  for (const service of ['agents', 'sessions', 'goals', 'credentials', 'membershipSession', 'publishPlanSecrets']) {
    ctx.provide(service, {});
  }
  const plugin = ctx.plugin(publishPlugin, { workspaceRoot: root, hostStateRoot: root });
  t.after(async () => {
    await plugin.dispose();
    await executorFiber.dispose();
    await toolsFiber.dispose();
  });
  await plugin.await();
  const signal = new AbortController().signal;
  const agent = { id: 'registry-check', session: { id: 'registry-check', header: {} } };
  const toolSet = await ctx.tools.resolve({ agent, signal });
  t.after(() => toolSet.dispose());
  const names = [
    'platform_publish_direct', 'platform_publish_resume_compose', 'platform_publish_status_read',
    'platform_publish_reconcile_deleted_draft', 'platform_publish_register_user_observation',
  ];
  for (const name of names) assert.ok(ctx.tools.executable(name, agent, toolSet), name);
  const observation = ctx.tools.get('platform_publish_register_user_observation', agent, toolSet);
  const receipt = { status: 'USER_OBSERVATIONS_DECLINED', records: 0, platforms: [],
    external_writes_performed: false, manual_completion: false, public_verification: 'UNKNOWN',
    registered: { registered: 0, records: [] } };
  for (const sample of [receipt, { ...receipt, status: 'USER_OBSERVATIONS_REGISTERED', records: 1,
    platforms: ['douyin'], registered: { registered: 0, records: [{ evidence_message_id: 'private-reference' }] } }]) {
    const [block] = observation.output.render({}, sample);
    const { registered, ...summary } = sample;
    assert.equal(block.type, 'text');
    assert.deepEqual(JSON.parse(block.text), { ...summary, newly_registered: registered.registered });
  }

  const manifestPath = 'work/manifest.json';
  for (const [name, args] of [
    ['platform_publish_direct', { manifestPath, platforms: ['douyin', 'wechat_channels'] }],
    ['platform_publish_status_read', { manifestPath, platform: 'douyin' }],
    ['platform_publish_status_read', { manifestPath, platform: 'wechat_channels' }],
  ]) {
    const result = await executeNestedTool(ctx, { name, arguments: args, callId: name, agent, signal, toolSet });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /AGENT_SESSION_REQUIRED/);
  }
  await plugin.dispose();
  for (const name of names) assert.equal(ctx.tools.executable(name, agent, toolSet), undefined, name);
});
