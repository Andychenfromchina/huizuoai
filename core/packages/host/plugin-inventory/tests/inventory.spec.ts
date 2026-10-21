import { afterEach, describe, expect, it, vi } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, FiberState, type Plugin } from '@deepseek-ai/cordis'
import { PluginPackages, readPluginMeta, type RuntimeResolution } from '@deepseek-ai/dsh-app-boot'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { createScope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { McpConnectionStatus, McpResourceRuntime } from '@deepseek-ai/dsh-mcp-resources'
import PluginInventoryGateway from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const activePlugin: Plugin.Function = () => {}
const pendingPlugin: Plugin.Object = {
  inject: ['neverReady'],
  apply() {},
}

async function harness(baseUrl?: string, scope?: ScopeKey): Promise<{
  ctx: Context
  inventory: PluginInventoryGateway
}> {
  const root = new Context()
  contexts.push(root)
  let ctx = scope === undefined ? root : createScope(root, scope).ctx
  if (baseUrl !== undefined) ctx.baseUrl = baseUrl
  await ctx.plugin(Loader)
  if (scope !== undefined) await ctx.inject(['loader'], inner => { ctx = inner })
  ctx.loader.builtins.active = activePlugin
  ctx.loader.builtins.pending = pendingPlugin
  await ctx.plugin(PluginInventoryGateway)
  const inventory = ctx.get('pluginInventory') as PluginInventoryGateway
  return { ctx, inventory }
}

function metadataFixture(mode: 'native' | 'runtime') {
  const root = mkdtempSync(join(tmpdir(), 'dsh-inventory-meta-'))
  roots.push(root)
  const profilesDir = join(root, 'profiles')
  const profileDir = join(profilesDir, 'test')
  const baseDir = mode === 'runtime' ? profileDir : root
  mkdirSync(baseDir, { recursive: true })
  const baseUrl = pathToFileURL(join(baseDir, 'entry.mjs')).href
  const dir = mode === 'runtime'
    ? join(root, 'installation', 'node_modules', 'local-plugin')
    : join(root, 'node_modules', 'local-plugin')
  const resolution: RuntimeResolution = {
    profilesDir, profileDir, localPackageNames: [], linkedRoots: [],
    entries: [{ name: 'local-plugin', packageDir: dir, version: undefined,
      declarer: join(dir, 'package.json'), scope: 'installation' }],
  }
  const expectUnlinked = () => {
    expect(lstatSync(dir).isDirectory()).toBe(true)
    for (const path of [
      join(profileDir, 'node_modules'), join(profilesDir, 'node_modules'),
      join(root, 'node_modules'), join(profileDir, '.dsh-module-fallback'),
    ]) expect(lstatSync(path, { throwIfNoEntry: false }), path).toBeUndefined()
  }
  return { dir, baseUrl, resolution, expectUnlinked }
}

describe('PluginInventoryGateway', () => {
  it.each(['native', 'runtime'] as const)('reads local metadata while the package entry remains disabled with %s resolution', async (mode) => {
    const { dir, baseUrl, resolution, expectUnlinked } = metadataFixture(mode)
    mkdirSync(join(dir, 'locale'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'local-plugin', exports: { './feature': './index.js', './feature/locale/*.json': './locale/*.json' },
    }))
    writeFileSync(join(dir, 'index.js'), 'throw new Error("metadata must not execute the plugin")\n')
    writeFileSync(join(dir, 'locale', 'en.json'), '{"meta":{"title":"Local plugin","description":"Local description"}}')
    if (mode === 'runtime') {
      expectUnlinked()
      expect(readPluginMeta('local-plugin/feature', baseUrl)).toBeUndefined()
    }
    const { ctx, inventory } = await harness(baseUrl)
    await ctx.plugin(PluginPackages, mode === 'runtime' ? { resolution } : {})
    await ctx.loader.create({ name: 'local-plugin/feature', disabled: true })
    expect((await inventory.list()).entries).toMatchObject([{
      enabled: false, fiberPhase: null, meta: { title: { en: 'Local plugin' }, description: { en: 'Local description' } },
    }])
    if (mode === 'runtime') {
      expectUnlinked()
      await ctx.fiber.dispose()
      expect(readPluginMeta('local-plugin/feature', baseUrl)).toBeUndefined()
      expectUnlinked()
    }
  })

  it.each(['native', 'runtime'] as const)('resolves preset row metadata from the profile base without loading the plugins with %s resolution', async (mode) => {
    const { dir, baseUrl, resolution, expectUnlinked } = metadataFixture(mode)
    mkdirSync(join(dir, 'locale'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'local-plugin', exports: { './feature': './index.js', './feature/locale/*.json': './locale/*.json' },
    }))
    writeFileSync(join(dir, 'index.js'), 'throw new Error("metadata must not execute the plugin")\n')
    writeFileSync(join(dir, 'locale', 'en.json'), '{"meta":{"title":"Preset plugin","description":"Preset description"}}')
    writeFileSync(join(dir, 'locale', 'zh.json'), '{"meta":{"title":"预设插件"}}')
    if (mode === 'runtime') {
      expectUnlinked()
      expect(readPluginMeta('local-plugin/feature', baseUrl)).toBeUndefined()
    }
    const { ctx, inventory } = await harness(baseUrl)
    await ctx.plugin(PluginPackages, mode === 'runtime' ? { resolution } : {})
    ctx.provide('agentPresets', {
      compositionInventory: async () => [{
        id: 'local', isDefault: true,
        rows: [
          { entryId: 'feature', moduleName: 'local-plugin/feature', enabled: false },
          { entryId: null, moduleName: 'local-plugin/private', enabled: false },
        ],
      }],
    } as Partial<AgentPresetRegistry> as never)

    expect(await inventory.list()).toEqual({
      entries: [],
      mcp: { supported: true, scope: 'host-loader', observedAt: expect.any(Number), resourceServiceAvailable: false, servers: [] },
      agentPresets: [{
        id: 'local', isDefault: true,
        rows: [
          {
            entryId: 'feature', moduleName: 'local-plugin/feature', enabled: false, fiberPhase: null,
            meta: { title: { en: 'Preset plugin', zh: '预设插件' }, description: { en: 'Preset description' } },
          },
          { entryId: null, moduleName: 'local-plugin/private', enabled: false, fiberPhase: null },
        ],
      }],
    })
    if (mode === 'runtime') {
      expectUnlinked()
      await ctx.fiber.dispose()
      expect(readPluginMeta('local-plugin/feature', baseUrl)).toBeUndefined()
      expectUnlinked()
    }
  })

  it('publishes one direct list method under the pluginInventory namespace', async () => {
    const { inventory } = await harness()
    expect(inventory.typertRemote).toMatchObject({
      serviceKey: 'pluginInventory',
      namespace: 'pluginInventory',
    })
    expect(remoteMethods(inventory)).toEqual([
      { method: 'list', invocation: { kind: 'direct' } },
    ])
  })

  it('projects current non-group Loader entries without a second cache', async () => {
    const { ctx, inventory } = await harness()
    const activeId = await ctx.loader.create({ name: 'cordis:active' })
    const pendingId = await ctx.loader.create({ name: 'cordis:pending' })
    const disabledId = await ctx.loader.create({
      name: 'cordis:not-installed',
      disabled: true,
    })
    await ctx.loader.create({ name: 'cordis:active', group: true })

    const snapshot = await inventory.list()
    // No agent-preset roster is composed, so the snapshot carries no presets.
    expect(snapshot.agentPresets).toBeUndefined()
    expect(snapshot.entries).toHaveLength(3)
    expect(snapshot.entries).toEqual(expect.arrayContaining([
      {
        entryId: activeId,
        moduleName: 'cordis:active',
        enabled: true,
        fiberPhase: 'active',
      },
      {
        entryId: pendingId,
        moduleName: 'cordis:pending',
        enabled: true,
        fiberPhase: 'pending',
      },
      {
        entryId: disabledId,
        moduleName: 'cordis:not-installed',
        enabled: false,
        fiberPhase: null,
      },
    ]))

    await ctx.loader.update(activeId, { disabled: true })
    expect((await inventory.list()).entries.find(entry => entry.entryId === activeId)).toEqual({
      entryId: activeId,
      moduleName: 'cordis:active',
      enabled: false,
      fiberPhase: null,
    })

    ctx.loader.remove(pendingId)
    expect((await inventory.list()).entries.some(entry => entry.entryId === pendingId)).toBe(false)
  })

  it('carries each composed preset with root-fiber states mapped to phases', async () => {
    const { ctx, inventory } = await harness()
    ctx.provide('agentPresets', {
      compositionInventory: async () => [
        {
          id: 'standard',
          name: '标准模式',
          isDefault: true,
          rows: [
            { entryId: 'alpha', moduleName: 'pkg-alpha', enabled: true, fiberState: FiberState.ACTIVE },
            { entryId: null, moduleName: 'pkg-file', enabled: 'conditional', condition: 'x' },
          ],
        },
        { id: 'damaged', isDefault: false, broken: 'the composition file is missing', rows: [] },
      ],
    } as Partial<AgentPresetRegistry> as never)

    const snapshot = await inventory.list()
    expect(snapshot.agentPresets).toEqual([
      {
        id: 'standard',
        name: '标准模式',
        isDefault: true,
        rows: [
          { entryId: 'alpha', moduleName: 'pkg-alpha', enabled: true, fiberPhase: 'active' },
          { entryId: null, moduleName: 'pkg-file', enabled: 'conditional', condition: 'x', fiberPhase: null },
        ],
      },
      { id: 'damaged', isDefault: false, broken: 'the composition file is missing', rows: [] },
    ])
  })

  it('reports an observed empty Host MCP list without requiring the resource service', async () => {
    const { inventory } = await harness()
    const before = Date.now()
    const { mcp } = await inventory.list()
    expect(mcp).toEqual({
      supported: true, scope: 'host-loader', observedAt: expect.any(Number),
      resourceServiceAvailable: false, servers: [],
    })
    expect(mcp!.observedAt).toBeGreaterThanOrEqual(before)
    expect(mcp!.observedAt).toBeLessThanOrEqual(Date.now())
  })

  it('lists disabled official MCP entries without executing config or reading secrets', async () => {
    const { ctx, inventory } = await harness()
    const id = await ctx.loader.create({
      name: '@deepseek-ai/dsh-mcp-client', disabled: true,
      config: { serverName: 'offline', transport: 'stdio', command: 'fake-command',
        args: ['fake-argument'], env: { TOKEN: 'fake-secret' }, cwd: '/fake-private-directory' },
    })
    await ctx.loader.create({ name: '@deepseek-ai/dsh-mcp-client-extra', disabled: true,
      config: { serverName: 'lookalike', transport: 'stdio' } })
    await ctx.loader.create({ name: '@deepseek-ai/dsh-mcp-client/src/index.ts', disabled: true,
      config: { serverName: 'subpath', transport: 'stdio' } })
    const unknown = await ctx.loader.create({ name: '@deepseek-ai/dsh-mcp-client', disabled: true,
      config: { serverName: { __jsExpr: 'doNotEvaluate()' }, transport: 'unknown',
        headers: { Authorization: 'fake-secret' }, url: 'https://fake-private.invalid/?token=fake-secret' } })
    const readStatus = vi.fn(() => connectedStatus())
    ctx.provide('mcpResources', { readStatus } as Partial<McpResourceRuntime> as never)
    const { mcp } = await inventory.list()
    expect(mcp!.servers).toEqual([
      { entryId: id, serverName: 'offline', transport: 'stdio', enabled: false, fiberPhase: null, status: null },
      { entryId: unknown, serverName: null, transport: null, enabled: false, fiberPhase: null, status: null },
    ])
    expect(readStatus).not.toHaveBeenCalled()
    expect(JSON.stringify(mcp)).not.toMatch(/fake-secret|fake-command|fake-argument|fake-private|doNotEvaluate/)
  })

  it('keeps unknown connection status distinct from a connected resources-only server with zero tools', async () => {
    const { ctx, inventory } = await harness()
    const id = await activeMcpFixture(ctx, 'resources-only')
    expect((await inventory.list()).mcp!.servers[0]).toMatchObject({ entryId: id, fiberPhase: 'active', status: null })
    const live = { ...connectedStatus(), rawError: 'fake-secret', lastCall: {
      generation: 1, outcome: 'succeeded' as const, startedAt: 5, completedAt: 6, errorCode: null,
      arguments: 'fake-secret', result: 'fake-secret',
    } }
    const readStatus = vi.fn(() => live)
    ctx.provide('mcpResources', { readStatus } as Partial<McpResourceRuntime> as never)
    const first = (await inventory.list()).mcp!
    expect(first.resourceServiceAvailable).toBe(true)
    expect(first.servers[0]!.status).toEqual({ ...connectedStatus(), lastCall: {
      generation: 1, outcome: 'succeeded', startedAt: 5, completedAt: 6, errorCode: null,
    } })
    expect(JSON.stringify(first)).not.toContain('fake-secret')
    live.lastCall.completedAt = 8
    expect(first.servers[0]!.status!.lastCall!.completedAt).toBe(6)
    expect((await inventory.list()).mcp!.servers[0]!.status!.lastCall!.completedAt).toBe(8)
    expect(readStatus).toHaveBeenCalledWith('resources-only', undefined)
  })

  it('passes each entry exact scope and does not substitute a global status for an unobserved scoped owner', async () => {
    const key = {}, other = {}
    const global = await harness(), scoped = await harness(undefined, key), sibling = await harness(undefined, other)
    const readStatus = vi.fn((_server: string, scope?: ScopeKey) => scope === undefined ? connectedStatus() : undefined)
    for (const { ctx } of [global, scoped, sibling]) {
      await activeMcpFixture(ctx, 'same-name')
      ctx.provide('mcpResources', { readStatus } as Partial<McpResourceRuntime> as never)
    }
    expect((await global.inventory.list()).mcp!.servers[0]!.status?.state).toBe('connected')
    expect((await scoped.inventory.list()).mcp!.servers[0]!.status).toBeNull()
    expect((await sibling.inventory.list()).mcp!.servers[0]!.status).toBeNull()
    expect(readStatus.mock.calls.map(([, scope]) => scope)).toEqual([undefined, key, other])
  })

  it('does not assign an active server observation to a non-active entry with the same name', async () => {
    const { ctx, inventory } = await harness()
    const active = await activeMcpFixture(ctx, 'same-name')
    const other = await ctx.loader.create({ name: 'cordis:pending',
      config: { serverName: 'same-name', transport: 'stdio' } })
    const entry = ctx.loader.resolve(other)
    entry.options.name = '@deepseek-ai/dsh-mcp-client'
    const readStatus = vi.fn(() => connectedStatus())
    ctx.provide('mcpResources', { readStatus } as Partial<McpResourceRuntime> as never)
    try {
      for (const state of [FiberState.PENDING, FiberState.LOADING, FiberState.FAILED, FiberState.UNLOADING, FiberState.DISPOSED]) {
        entry.fiber!.state = state
        const { servers } = (await inventory.list()).mcp!
        expect(servers.find(row => row.entryId === active)!.status?.state).toBe('connected')
        expect(servers.find(row => row.entryId === other)!.status).toBeNull()
      }
    } finally { entry.fiber!.state = FiberState.PENDING }
    expect(readStatus).toHaveBeenCalledTimes(5)
  })
})

/** Mount a no-op Loader fixture, then label its entry for projection; never import the MCP client. */
async function activeMcpFixture(ctx: Context, serverName: string): Promise<string> {
  const id = await ctx.loader.create({ name: 'cordis:active', config: { serverName, transport: 'streamable-http' } })
  ctx.loader.resolve(id).options.name = '@deepseek-ai/dsh-mcp-client'
  return id
}

function connectedStatus(): McpConnectionStatus {
  return { ownerId: 'synthetic-owner', state: 'connected', generation: 1, toolCount: 0,
    resourcesSupported: true, connectedAt: 1, disconnectedAt: null, lastErrorCode: null, lastCall: null }
}
