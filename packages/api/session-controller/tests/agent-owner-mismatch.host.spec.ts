import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SESSION_FORMAT_VERSION, SessionId, type AccountOwner } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as JsonlPlugin from '@deepseek-ai/dsh-session-persistence-jsonl'
import { logPath } from '@deepseek-ai/dsh-session-persistence-jsonl/src/format.ts'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
// @ts-expect-error -- deliberate built-artifact smoke import; the real Loader owns Agent creation.
import AgentLoop from '../../../core/agent-loop/lib/index.js'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { ApiSessionAgentController } from '../src/agent.ts'

const memberA: AccountOwner = { platformOrigin: 'https://membership.example.test', memberId: 'member-a' }
const memberB: AccountOwner = { platformOrigin: 'https://membership.example.test', memberId: 'member-b' }

class TestSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('Search is not used by this composition test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('Search is not used by this composition test'))
  }
}

async function boot(state: { owner: AccountOwner }): Promise<{
  ctx: Context
  root: string
  cwd: string
  controller: ApiSessionAgentController
}> {
  const output = join(process.cwd(), '.test-output')
  await mkdir(output, { recursive: true })
  const root = await mkdtemp(join(output, 'agent-owner-mismatch-'))
  const cwd = join(root, 'work')
  const ctx = new Context()
  try {
    const policy = {
      name: 'test-membership-admission',
      inject: ['sessionPersistence'],
      apply(policyCtx: Context) {
        policyCtx.effect(() => policyCtx.sessionPersistence.registerAdmissionPolicy(() => Object.freeze({
          accountOwner: state.owner,
          assertCurrent() {},
        })))
      },
    }
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      '- id: typert', "  name: '@deepseek-ai/dsh-typert-registry'",
      '- id: llm', "  name: '@deepseek-ai/dsh-llm'",
      '- id: sessions', "  name: '@deepseek-ai/dsh-session'",
      '- id: projections', "  name: '@deepseek-ai/dsh-session-projection'",
      '- id: prompts', "  name: '@deepseek-ai/dsh-system-prompt'",
      '- id: tools', "  name: '@deepseek-ai/dsh-tools'",
      '- id: executors', "  name: '@deepseek-ai/dsh-tool-executor-native'",
      '- id: agents', "  name: '@deepseek-ai/dsh-agent'",
      '- id: persistence', "  name: '@deepseek-ai/dsh-session-persistence-jsonl'",
      '  config:', `    root: ${JSON.stringify(root)}`, '    compression: none',
      '- id: query', "  name: '@deepseek-ai/dsh-session-query'",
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
          case '@deepseek-ai/dsh-typert-registry': return { default: TypertRegistry }
          case '@deepseek-ai/dsh-llm': return { default: LlmRuntime }
          case '@deepseek-ai/dsh-session': return { default: SessionStore }
          case '@deepseek-ai/dsh-session-projection': return { default: SessionProjectionRegistry }
          case '@deepseek-ai/dsh-system-prompt': return { default: SystemPrompt }
          case '@deepseek-ai/dsh-tools': return { default: ToolRuntime }
          case '@deepseek-ai/dsh-tool-executor-native': return NativeToolExecutor
          case '@deepseek-ai/dsh-agent': return { default: AgentRegistry }
          case '@deepseek-ai/dsh-session-persistence-jsonl': return JsonlPlugin
          case '@deepseek-ai/dsh-session-query': return { default: TestSessionQuery }
          case '@deepseek-ai/dsh-agent-loop': return { default: AgentLoop }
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
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'mock', model: 'mock' }),
      saveSelection: () => Promise.resolve(),
    } as never)
    const controller = new ApiSessionAgentController(ctx)
    controller.initialize()
    return { ctx, root, cwd, controller }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

it('mints a current-owner Session when the named blank belongs to another member', async () => {
  const state = { owner: memberA }
  const { ctx, root, cwd, controller } = await boot(state)
  const named = SessionId('session-other-member-blank')
  try {
    const originalAdmission = ctx.sessionPersistence.captureAdmission()
    if (originalAdmission === undefined) throw new Error('Expected member admission for the original Session')
    const original = await ctx.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id: named, createdAt: 1, isSeeded: false, cwd, accountOwner: memberA,
    }, { admission: originalAdmission })
    try { await original.flush() } finally { await original.close() }
    const originalPath = logPath(root, cwd, named, 'none')
    const before = await readFile(originalPath)
    state.owner = memberB
    const created = await controller.createSession({ sessionId: named, cwd, reusable: () => true })
    expect(created.agent.id).not.toBe(named)
    expect(created.agent.session.header.cwd).toBe(cwd)
    expect(created.agent.session.header.accountOwner).toEqual(memberB)
    expect(await readFile(originalPath)).toEqual(before)
    const admission = ctx.sessionPersistence.captureAdmission()
    if (admission === undefined) throw new Error('Expected member admission for the current Session')
    await expect(ctx.sessionPersistence.open(named, 'read', { admission }))
      .rejects.toMatchObject({ reason: 'OWNER_MISMATCH' })
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
