/** Real Loader + SDK stdio fixture; isolated config, no formal application or model. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { boot } from '@deepseek-ai/dsh-app-boot'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import McpResources from '@deepseek-ai/dsh-mcp-resources'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import * as McpClient from '../src/index.ts'
import { publicToolName } from '../src/tools.ts'

const live = new Set<Context>()
const homes: string[] = []
const fixture = fileURLToPath(new URL('./read-only-fixture-server.ts', import.meta.url))
const packageDir = fileURLToPath(new URL('..', import.meta.url))
let callId = 0

afterEach(async () => {
  await Promise.all([...live].map(ctx => ctx.fiber.dispose()))
  live.clear()
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

async function prepare(gated = false): Promise<{ profile: string; file: string; gate?: string }> {
  const home = await mkdtemp(join(tmpdir(), 'baishang-mcp-local-'))
  homes.push(home)
  const file = join(home, 'readonly.txt')
  const gate = gated ? join(home, 'gate.txt') : undefined
  await writeFile(file, 'local fixture content', { mode: 0o600 })
  if (gate) await writeFile(gate, 'waiting', { mode: 0o600 })
  const profile = join(home, 'cordis.yml')
  // JSON is YAML-compatible. No real configuration is read or copied.
  await writeFile(profile, JSON.stringify([
    { id: 'prompt', name: 'cordis:fixture-prompt' },
    { id: 'tools', name: 'cordis:fixture-tools' },
    { id: 'resources', name: 'cordis:fixture-resources' },
    {
      id: 'mcp-local', name: 'cordis:fixture-mcp',
      config: {
        transport: 'stdio', serverName: 'local', command: process.execPath,
        args: [fixture, file, ...gate ? [gate] : []], env: {}, cwd: packageDir,
        toolCallTimeoutMs: 200,
        reconnect: { enabled: true, initialDelayMs: 20, maxDelayMs: 50, maxAttempts: 3 },
        // Deliberately omitted startInBackground: the actual Loader schema must default it.
      },
    },
  ], null, 2), { mode: 0o600 })
  return { profile, file, ...gate ? { gate } : {} }
}

async function load(profile: string): Promise<Context> {
  return boot('mcp-local-readiness-fixture', profile, [], ctx => {
    live.add(ctx)
    ctx.loader.builtins['fixture-prompt'] = SystemPrompt
    ctx.loader.builtins['fixture-tools'] = ToolRuntime
    ctx.loader.builtins['fixture-resources'] = McpResources
    ctx.loader.builtins['fixture-mcp'] = McpClient
  })
}

async function connected(ctx: Context): Promise<void> {
  await vi.waitFor(() => expect(ctx.mcpResources.readStatus('local')?.state).toBe('connected'), { timeout: 10_000 })
}

function call(ctx: Context, name: string, args: Record<string, unknown> = {}, signal = new AbortController().signal) {
  return ctx.tools.execute({ callId: ToolCallId(`local-${++callId}`), name: publicToolName('local', name), arguments: args, signal })
}

it('keeps optional initial MCP connection outside Loader readiness using the schema default', async () => {
  const prepared = await prepare(true)
  let ctx: Context | undefined
  try {
    ctx = await Promise.race([
      load(prepared.profile),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Loader waited on optional MCP')), 5000)),
    ])
    expect(ctx.mcpResources.readStatus('local')?.state).toBe('connecting')
    ctx.tools.register({
      name: 'native_fixture', description: 'Local sibling stand-in', parameters: { type: 'object' },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
      execute: async () => 'ordinary sibling available',
    })
    const native = await ctx.tools.execute({
      callId: ToolCallId('native-before-mcp'), name: 'native_fixture', arguments: {}, signal: new AbortController().signal,
    })
    expect(native.isError).toBe(false)
  } finally {
    if (prepared.gate) await writeFile(prepared.gate, 'ready')
  }
  if (ctx) await connected(ctx)
}, 20_000)

it('records real calls, timeout/cancel, disconnect recovery without replay, and isolated config restart', async () => {
  const prepared = await prepare()
  const saved = await readFile(prepared.profile, 'utf8')
  const ctx = await load(prepared.profile)
  await connected(ctx)
  const first = ctx.mcpResources.readStatus('local')
  expect(first?.toolCount).toBe(5)
  expect(first?.lastCall).toBeNull()
  expect((await call(ctx, 'read.exact')).isError).toBe(false)
  expect(ctx.mcpResources.readStatus('local')?.lastCall?.outcome).toBe('succeeded')
  expect((await call(ctx, 'fail')).isError).toBe(true)
  expect(ctx.mcpResources.readStatus('local')?.lastCall?.outcome).toBe('error')
  expect((await call(ctx, 'wait', { ms: 1000 })).isError).toBe(true)
  expect(ctx.mcpResources.readStatus('local')?.lastCall?.outcome).toBe('timeout')
  const abort = new AbortController()
  const pending = call(ctx, 'wait', { ms: 1000 }, abort.signal)
  await vi.waitFor(() => expect(ctx.mcpResources.readStatus('local')?.lastCall?.outcome).toBe('running'))
  abort.abort()
  expect((await pending).isError).toBe(true)
  expect(ctx.mcpResources.readStatus('local')?.lastCall?.outcome).toBe('cancelled')
  expect((await call(ctx, 'drop')).isError).toBe(false)
  await vi.waitFor(() => {
    const status = ctx.mcpResources.readStatus('local')
    expect(status?.state).toBe('connected')
    expect(status?.generation).toBeGreaterThan(first?.generation ?? 0)
  }, { timeout: 10_000 })
  const recovered = ctx.mcpResources.readStatus('local')
  expect(recovered?.lastCall?.generation).toBe(first?.generation)
  const counts = await call(ctx, 'counts')
  expect(counts.content).toEqual([{ type: 'text', text: '{"reads":0,"waits":0}' }])
  await ctx.fiber.dispose()
  live.delete(ctx)
  expect(await readFile(prepared.profile, 'utf8')).toBe(saved)
  const restarted = await load(prepared.profile)
  await connected(restarted)
  expect(restarted.mcpResources.readStatus('local')?.ownerId).not.toBe(first?.ownerId)
  expect(restarted.mcpResources.readStatus('local')?.lastCall).toBeNull()
  expect((await call(restarted, 'read.exact')).isError).toBe(false)
  expect(await readFile(prepared.file, 'utf8')).toBe('local fixture content')
}, 25_000)
