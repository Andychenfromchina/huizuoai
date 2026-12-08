/** AgentLoop must carry one verified member admission through real creation and resume. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, SessionSeq, type AccountOwner, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import AgentRegistry from '@deepseek-ai/dsh-agent'
// @ts-expect-error -- deliberate built-artifact smoke import; the source-facing API is typechecked separately.
import AgentLoop from '../../../core/agent-loop/lib/index.js'
import * as JsonlPlugin from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { logPath } from '../src/format.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'

const platformOrigin = 'https://membership.example.test'
const memberA: AccountOwner = { platformOrigin, memberId: 'member-a' }
const memberB: AccountOwner = { platformOrigin, memberId: 'member-b' }
const resumableSeed: readonly SessionEvent[] = [
  { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
  { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
]

interface PolicyState {
  owner: AccountOwner
  rejectChangedCapture: boolean
}

async function boot(state: PolicyState): Promise<{ ctx: Context; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-admission-'),
  )
  const ctx = new Context()
  try {
    const policy = {
      name: 'test-membership-admission',
      inject: ['sessionPersistence'],
      apply(policyCtx: Context) {
        policyCtx.effect(() => policyCtx.sessionPersistence.registerAdmissionPolicy(() => {
          const captured = state.owner
          if (state.rejectChangedCapture) queueMicrotask(() => { state.owner = memberB })
          return Object.freeze({
            accountOwner: captured,
            assertCurrent() {
              if (state.rejectChangedCapture && captured !== state.owner) throw new Error('membership changed')
            },
          })
        }))
      },
    }
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      '- id: llm', "  name: '@deepseek-ai/dsh-llm'",
      '- id: sessions', "  name: '@deepseek-ai/dsh-session'",
      '- id: projections', "  name: '@deepseek-ai/dsh-session-projection'",
      '- id: prompts', "  name: '@deepseek-ai/dsh-system-prompt'",
      '- id: tools', "  name: '@deepseek-ai/dsh-tools'",
      '- id: executors', "  name: '@deepseek-ai/dsh-tool-executor-native'",
      '- id: agents', "  name: '@deepseek-ai/dsh-agent'",
      '- id: persistence', "  name: '@deepseek-ai/dsh-session-persistence-jsonl'",
      '  config:', `    root: ${JSON.stringify(root)}`, '    compression: none',
      '- id: loop', "  name: '@deepseek-ai/dsh-agent-loop'", '  config:', '    agents: []',
      '- id: admission', '  name: test-membership-admission', '',
    ].join('\n'))
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.internal = {
      version: 'v2', loadCache: new Map(),
      async import(specifier: string) {
        switch (specifier) {
          case '@deepseek-ai/dsh-llm': return { default: LlmRuntime }
          case '@deepseek-ai/dsh-session': return { default: SessionStore }
          case '@deepseek-ai/dsh-session-projection': return { default: SessionProjectionRegistry }
          case '@deepseek-ai/dsh-system-prompt': return { default: SystemPrompt }
          case '@deepseek-ai/dsh-tools': return { default: ToolRuntime }
          case '@deepseek-ai/dsh-tool-executor-native': return NativeToolExecutor
          case '@deepseek-ai/dsh-agent': return { default: AgentRegistry }
          case '@deepseek-ai/dsh-agent-loop': {
            const plugin: unknown = AgentLoop
            if (typeof plugin !== 'function') throw new Error('Expected the built AgentLoop plugin class')
            return { default: plugin }
          }
          case '@deepseek-ai/dsh-session-persistence-jsonl': return JsonlPlugin
          case 'test-membership-admission': return policy
          default: throw new Error(`Unexpected plugin: ${specifier}`)
        }
      },
      register(): never { throw new Error('Unexpected module hook registration') },
      getOrCreateModuleJob(): never { throw new Error('Unexpected module job creation') },
      resolveSync(): never { throw new Error('Unexpected synchronous module resolution') },
      load(): never { throw new Error('Unexpected module load') },
    }
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
    return { ctx, root }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

async function cleanup(ctx: Context, root: string): Promise<void> {
  try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
}

it('binds the verified owner into new Sessions and reopens them through both public creation paths', async () => {
  const { ctx, root } = await boot({ owner: memberA, rejectChangedCapture: false })
  const sessionId = SessionId('member-create-resume')
  try {
    const created = await ctx.agents.create({
      sessionId, seed: resumableSeed, meta: { cwd: '/w' }, agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(created.agent.session.header.accountOwner).toEqual(memberA)
    await created.dispose()
    const resumed = await ctx.agents.resume({
      resumeSessionId: sessionId, agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(resumed.agent.session.header.accountOwner).toEqual(memberA)
    await resumed.dispose()
    const agent = await ctx.agentLoop.create(SessionId('member-direct-create'), { provider: 'mock', model: 'mock' }, { cwd: '/w' })
    expect(agent.session.header.accountOwner).toEqual(memberA)
    const admission = ctx.sessionPersistence.captureAdmission()
    if (admission === undefined) throw new Error('Expected the test admission policy to issue a capability')
    const reader = await ctx.sessionPersistence.open(sessionId, 'read', { admission })
    try { expect(reader.header.accountOwner).toEqual(memberA) } finally { await reader.close() }
    expect(await readFile(logPath(root, '/w', sessionId, 'none'), 'utf8')).toContain('"memberId":"member-a"')
  } finally { await cleanup(ctx, root) }
})

it('rejects a different member and a changed captured identity without rewriting the original Session', async () => {
  const state: PolicyState = { owner: memberA, rejectChangedCapture: false }
  const { ctx, root } = await boot(state)
  const sessionId = SessionId('member-resume-guard')
  try {
    const created = await ctx.agents.create({
      sessionId, seed: resumableSeed, meta: { cwd: '/w' }, agentOptions: { provider: 'mock', model: 'mock' },
    })
    await created.dispose()
    const path = logPath(root, '/w', sessionId, 'none')
    const before = await readFile(path, 'utf8')
    state.owner = memberB
    await expect(ctx.agents.resume({ resumeSessionId: sessionId })).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
    expect(await readFile(path, 'utf8')).toBe(before)
    state.owner = memberA
    state.rejectChangedCapture = true
    await expect(ctx.agents.resume({ resumeSessionId: sessionId })).rejects.toMatchObject({ reason: 'IDENTITY_CHANGED' })
    expect(await readFile(path, 'utf8')).toBe(before)
  } finally { await cleanup(ctx, root) }
})

it('rejects caller-supplied ownership before creating a Session artifact', async () => {
  const { ctx, root } = await boot({ owner: memberA, rejectChangedCapture: false })
  const sessionId = SessionId('member-meta-mismatch')
  try {
    await expect(ctx.agents.create({
      // @ts-expect-error -- deliberate runtime conflict: public factory metadata excludes accountOwner.
      sessionId, meta: { cwd: '/w', accountOwner: memberB }, agentOptions: { provider: 'mock', model: 'mock' },
    })).rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
    await expect(stat(logPath(root, '/w', sessionId, 'none'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await cleanup(ctx, root) }
})
