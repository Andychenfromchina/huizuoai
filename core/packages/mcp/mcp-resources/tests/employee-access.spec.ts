import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import Resources, { type McpConnectionStatus } from '../src/index.ts'
import * as EmployeeGuard from './fixtures/employee-app/input/guard/lib/index.js'
import * as PresetTools from './fixtures/employee-app/preset-tools.mjs'

const roots: Context[] = []
afterEach(async () => {
  for (const ctx of roots.splice(0).reverse()) await ctx.fiber.dispose()
})

const workspace = realpathSync(fileURLToPath(new URL('./fixtures/employee-workspace', import.meta.url)))
const draft = join(workspace, 'draft.txt')
const outside = '/synthetic-outside/employee-access.txt'
const nativeNames = ['browser_snapshot', 'browser_click', 'read', 'read_image', 'glob', 'grep',
  'write', 'edit', 'baishang_media_prepare', 'baishang_media_export', 'bash', 'mcp__research__forged'] as const
const presetAllow = ['browser_snapshot', 'browser_click', 'read_image', 'glob', 'grep',
  'baishang_media_prepare', 'baishang_media_export']
const grants = [{ serverName: 'research', toolName: 'read.docs' }]
let callNumber = 0

async function setup() {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  const executions = new Map<string, ReturnType<typeof vi.fn>>()
  for (const name of nativeNames) executions.set(name, fakeTool(ctx, name))
  return { ctx, executions }
}

/** The only tool bodies in this suite return null; no native capability is mounted. */
function fakeTool(ctx: Context, name: string) {
  const execute = vi.fn(async () => null)
  ctx.tools.register(defineTool({
    name, description: 'Synthetic access probe.',
    parameters: { file_path: { type: 'string', description: 'Metadata-only guard probe path.' } },
    output: { schema: { type: 'null' }, render: () => [] },
    execute,
  }))
  return execute
}

async function employee(ctx: Context, options: {
  mcpTools?: typeof grants
  preset?: boolean
  localFiles?: boolean
} = {}) {
  const agent = {} as Agent
  let scope!: Scope
  await ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner: Context) {
    scope = createScope(inner, agent)
  } })
  const mcpTools = options.mcpTools ?? grants
  const guard = await scope.ctx.plugin(EmployeeGuard, {
    workspaceFilesOnly: true, workspaceRoot: workspace,
    businessTools: ['baishang_media_prepare'], mcpTools,
  })
  const preset = options.preset === false ? undefined : await scope.ctx.plugin(PresetTools, {
    allow: presetAllow, localFiles: options.localFiles ?? true, mcpTools,
  })
  expect(guard.state).toBe(FiberState.ACTIVE)
  if (preset !== undefined) expect(preset.state).toBe(FiberState.ACTIVE)
  return { agent, scope }
}

function call(ctx: Context, agent: Agent, name: string, args: unknown = {}) {
  return ctx.tools.execute({
    name, arguments: args, agent,
    callId: ToolCallId('employee-access-' + ++callNumber),
    signal: new AbortController().signal,
  })
}

function visible(ctx: Context, agent: Agent) {
  return ctx.tools.schemas(agent).map(tool => tool.name)
}

function fakeServer(ctx: Context) {
  const read = fakeTool(ctx, 'opaque_read_17'), admin = fakeTool(ctx, 'opaque_admin_29')
  let state: McpConnectionStatus['state'] = 'connected'
  ctx.mcpResources.register('research', {
    request: async () => ({}),
    tools: () => [
      { publicName: 'opaque_read_17', toolName: 'read.docs' },
      { publicName: 'opaque_admin_29', toolName: 'admin' },
    ],
    status: () => ({
      ownerId: 'synthetic-employee-server', state, generation: 1,
      toolCount: state === 'connected' ? 2 : null,
      resourcesSupported: state === 'connected' ? true : null,
      connectedAt: 1, disconnectedAt: state === 'connected' ? null : 2,
      lastErrorCode: null, lastCall: null,
    }),
  })
  return { read, admin, changeState(next: McpConnectionStatus['state']) {
    state = next
    ctx.emit('tools/change')
  } }
}

describe('frozen employee entry integration', () => {
  it('loads exact candidate entry bytes and the pinned read-only import closure', () => {
    const base = new URL('./fixtures/employee-app/', import.meta.url)
    const manifest = JSON.parse(readFileSync(new URL('SOURCE-PINS.json', base), 'utf8')) as {
      files: { source: string; fixture: string; bytes: number; sha256: string }[]
    }
    expect(createHash('sha256').update(readFileSync(new URL('SOURCE-PINS.json', base))).digest('hex')).toBe('54a10f5a77ac9cd0bc6a8c25416a77eca1552efc69a97d62ae7c4a03e7ba0f2b')
    expect(manifest.files).toHaveLength(17)
    for (const pin of manifest.files) {
      const fixture = readFileSync(new URL(pin.fixture, base))
      expect(pin.source.startsWith('historical-mcp-local-readiness-r1/')).toBe(true)
      expect(fixture.length, pin.fixture).toBe(pin.bytes)
      expect(createHash('sha256').update(fixture).digest('hex'), pin.fixture).toBe(pin.sha256)
    }
  })

  it('keeps the real workspace guard active without resources while preserving native decisions', async () => {
    const { ctx, executions } = await setup()
    const { agent } = await employee(ctx, { preset: false })
    expect(ctx.get('mcpResources')).toBeUndefined()
    for (const name of ['browser_snapshot', 'browser_click', 'read_image', 'glob', 'grep', 'baishang_media_prepare']) {
      expect((await call(ctx, agent, name)).isError, name).toBe(false)
      expect(executions.get(name)).toHaveBeenCalledOnce()
    }
    // Read access stays native-owned; the fake tool does not open this path.
    expect((await call(ctx, agent, 'read', { file_path: outside })).isError).toBe(false)
    const destination = join(workspace, 'never-written.txt')
    expect((await call(ctx, agent, 'write', { file_path: destination })).isError).toBe(false)
    expect(existsSync(destination)).toBe(false)
    expect((await call(ctx, agent, 'edit', { file_path: draft })).isError).toBe(false)
    expect(readFileSync(draft, 'utf8')).toBe('Synthetic employee draft for metadata-only path checks.\n')
    for (const [name, args] of [
      ['write', { file_path: outside }], ['write', { file_path: join(workspace, 'package.json') }],
      ['edit', { file_path: outside }], ['bash', {}], ['baishang_media_export', {}],
      ['mcp__research__forged', {}],
    ] as const) {
      const before = executions.get(name)!.mock.calls.length
      expect((await call(ctx, agent, name, args)).isError, name).toBe(true)
      expect(executions.get(name)!.mock.calls).toHaveLength(before)
    }
    const missingMcp = fakeTool(ctx, 'opaque_read_17')
    expect((await call(ctx, agent, 'opaque_read_17')).isError).toBe(true)
    expect(missingMcp).not.toHaveBeenCalled()
  })

  it('activates both actual entry modules without the optional resource service and refuses MCP', async () => {
    const { ctx } = await setup()
    const missingMcp = fakeTool(ctx, 'opaque_read_17')
    const { agent } = await employee(ctx)
    expect(ctx.get('mcpResources')).toBeUndefined()
    expect(visible(ctx, agent)).toEqual(expect.arrayContaining(['browser_snapshot', 'read', 'write', 'edit', 'baishang_media_prepare']))
    expect(visible(ctx, agent)).not.toContain('opaque_read_17')
    expect((await call(ctx, agent, 'browser_snapshot')).isError).toBe(false)
    expect((await call(ctx, agent, 'write', { file_path: join(workspace, 'never-written.txt') })).isError).toBe(false)
    expect((await call(ctx, agent, 'opaque_read_17')).isError).toBe(true)
    expect(missingMcp).not.toHaveBeenCalled()
  })

  it.each(['before', 'after'] as const)('tracks exact role grants with MCP loading %s the employee entries', async (order) => {
    const { ctx, executions } = await setup()
    let server: ReturnType<typeof fakeServer> | undefined
    if (order === 'before') {
      await ctx.plugin(Resources)
      server = fakeServer(ctx)
    }
    const allowed = await employee(ctx), denied = await employee(ctx, { mcpTools: [] })
    if (order === 'after') {
      expect((await call(ctx, allowed.agent, 'browser_snapshot')).isError).toBe(false)
      await ctx.plugin(Resources)
      server = fakeServer(ctx)
    }
    await nextEventLoopTurn()
    expect(visible(ctx, allowed.agent)).toContain('opaque_read_17')
    expect(visible(ctx, allowed.agent)).not.toContain('opaque_admin_29')
    expect(visible(ctx, denied.agent)).not.toContain('opaque_read_17')
    expect(visible(ctx, denied.agent)).not.toContain('opaque_admin_29')
    expect(ctx.mcpResources.canCall(allowed.agent, 'research', 'read.docs')).toBe(true)
    expect(ctx.mcpResources.canCall(denied.agent, 'research', 'read.docs')).toBe(false)
    expect((await call(ctx, allowed.agent, 'opaque_read_17')).isError).toBe(false)
    for (const [agent, name] of [[denied.agent, 'opaque_read_17'], [allowed.agent, 'opaque_admin_29'],
      [allowed.agent, 'mcp__research__forged']] as const) {
      expect((await call(ctx, agent, name)).isError).toBe(true)
    }
    expect(server!.read).toHaveBeenCalledOnce()
    expect(server!.admin).not.toHaveBeenCalled()
    expect(executions.get('mcp__research__forged')).not.toHaveBeenCalled()
    server!.changeState('disconnected')
    expect(visible(ctx, allowed.agent)).not.toContain('opaque_read_17')
    expect((await call(ctx, allowed.agent, 'opaque_read_17')).isError).toBe(true)
    expect(server!.read).toHaveBeenCalledOnce()
    server!.changeState('connected')
    expect(visible(ctx, allowed.agent)).toContain('opaque_read_17')
    expect((await call(ctx, allowed.agent, 'opaque_read_17')).isError).toBe(false)
    expect(server!.read).toHaveBeenCalledTimes(2)
    for (const { agent } of [allowed, denied]) {
      expect((await call(ctx, agent, 'browser_click')).isError).toBe(false)
      expect((await call(ctx, agent, 'read', { file_path: outside })).isError).toBe(false)
      expect((await call(ctx, agent, 'write', { file_path: join(workspace, 'never-written.txt') })).isError).toBe(false)
      expect((await call(ctx, agent, 'baishang_media_prepare')).isError).toBe(false)
      expect((await call(ctx, agent, 'baishang_media_export')).isError).toBe(true)
      expect((await call(ctx, agent, 'write', { file_path: outside })).isError).toBe(true)
    }
    expect(existsSync(join(workspace, 'never-written.txt'))).toBe(false)
  })

  it('retains the preset localFiles opt-in instead of widening its native allow list', async () => {
    const { ctx, executions } = await setup()
    const { agent } = await employee(ctx, { localFiles: false })
    expect(visible(ctx, agent)).toEqual(expect.arrayContaining(presetAllow))
    for (const name of ['read', 'write', 'edit']) {
      expect(visible(ctx, agent)).not.toContain(name)
      expect((await call(ctx, agent, name, { file_path: draft })).isError).toBe(true)
      expect(executions.get(name)).not.toHaveBeenCalled()
    }
    expect((await call(ctx, agent, 'browser_snapshot')).isError).toBe(false)
    expect((await call(ctx, agent, 'baishang_media_prepare')).isError).toBe(false)
  })
})
