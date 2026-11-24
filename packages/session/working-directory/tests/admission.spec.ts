import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
/** Actual request admission follows directory and permission changes made after assembly. */
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { load } from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import { describe, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

describe.each(['pre-step', 'prepareCall'] as const)('%s context changes', (phase) => {
  it.each([false, true])('admits current directory and permissions with optional context=%s', async (optional) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-directory-admission-')))
    const selected = join(root, 'selected')
    await mkdir(selected)
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx, {
        workingDirectory: true, systemPrompt: { includeRuntimeContext: optional, includeHarnessIdentity: false },
      })
      await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: root })
      await ctx.plugin(ApprovalService, { policy: 'never' })
      const adapter = new MockAdapter([textResponse('first reply'), textResponse('notice received')])
      ctx.llm.registerAdapter(['mock'], adapter)
      const harness = await mountAgentLoopTestHarness(ctx)
      const agent = await harness.create(SessionId(`directory-admission-${phase}-${optional}`), { provider: 'mock', model: 'mock' }, { cwd: root })
      let changed = false
      const change = async (): Promise<void> => {
        if (changed) return
        changed = true
        await ctx.workingDirectory.set(agent, selected)
        setSandboxMode(agent.session, 'danger-full-access')
        ctx.approval.setPolicy(agent, 'ask')
      }
      if (phase === 'pre-step') {
        ctx.on('agent/pre-step', async (_payload, next) => { await change(); return next() })
      } else {
        const prepare = adapter.prepareCall.bind(adapter)
        vi.spyOn(adapter, 'prepareCall').mockImplementation(async (provider, model, signal) => {
          await change()
          return prepare(provider, model, signal)
        })
      }
      ctx.on('llm/stream', (request, next) => {
        expect(request.messages).toEqual(Session.create(agent.id, agent.session.snapshotEvents(), agent.session.header).deriveMessages())
        expect(Object.isFrozen(request.messages)).toBe(true)
        expect(request.messages.every(message => Object.isFrozen(message))).toBe(true)
        return next()
      })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read the active project.' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      const first = adapter.requests[0]
      expect(first).toBeDefined()
      const snapshots = first?.messages.filter(message => message.role === 'user' && message.source?.kind === 'runtime-context') ?? []
      expect(snapshots).toHaveLength(1)
      const body = snapshots.flatMap(message => message.content).map(block => block.type === 'text' ? block.text : '').join('')
      expect(body).toContain(`Current working directory: ${JSON.stringify(selected)}.`)
      expect(body).not.toContain(`Current working directory: ${JSON.stringify(root)}.`)
      expect(body.includes('Current DSH file policy: danger-full-access')).toBe(optional)
      expect(body.includes('Approval prompts are enabled in this session')).toBe(optional)
      expect(body).not.toContain('Current DSH file policy: read-only')
      expect(body).not.toContain('Approval prompts are disabled')
      expect(ctx.workingDirectory.get(agent.session)).toBe(selected)
      expect(agent.session.header.cwd).toBe(root)
      expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
      expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
})

it('combines the real product persona with the selected working directory instead of the managed root', async () => {
  const patch = load(readFileSync(resolve(import.meta.dirname, '../../../../apps/desktop/resources/profile-templates/profile-cordis.patch.yml'), 'utf8')) as {
    insert?: { id?: string; config?: { plugins?: { id?: string; config?: { prefix?: string } }[] } }[]
  }[]
  const preset = patch.flatMap(row => row.insert ?? []).find(row => row.id === 'preset-new-media')
  const prefix = preset?.config?.plugins?.find(plugin => plugin.id === 'persona')?.config?.prefix
  if (typeof prefix !== 'string') throw new Error('new-media persona prefix is missing')
  const managed = await realpath(await mkdtemp(join(tmpdir(), 'dsh-managed-root-')))
  const selected = join(managed, 'selected-materials')
  await mkdir(selected)
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx, {
      workingDirectory: true,
      systemPrompt: { includeRuntimeContext: false, includeHarnessIdentity: false, personaPrefix: prefix },
    })
    await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: managed })
    await ctx.plugin(ApprovalService, { policy: 'never' })
    const adapter = new MockAdapter([textResponse('done')])
    ctx.llm.registerAdapter(['mock'], adapter)
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(SessionId('product-persona-working-directory'), { provider: 'mock', model: 'mock' }, { cwd: managed })
    await ctx.workingDirectory.set(agent, selected)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read the selected materials.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const first = adapter.requests[0]!
    const systemText = first.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(systemText).toContain('默认托管根为 $BAISHANG_WORKSPACE')
    expect(systemText).toContain('当前会话执行目录以 working-directory:current 上下文为准')
    expect(systemText).not.toContain('工作目录为 $BAISHANG_WORKSPACE')
    expect(systemText).not.toContain('{{cwd}}')
    const contextText = first.messages.filter(message => message.role === 'user' && message.source?.kind === 'runtime-context')
      .flatMap(message => message.content).map(block => block.type === 'text' ? block.text : '').join('')
    expect(contextText).toContain(`Current working directory: ${JSON.stringify(selected)}.`)
    expect(contextText).not.toContain(`Current working directory: ${JSON.stringify(managed)}.`)
    expect(ctx.workingDirectory.get(agent.session)).toBe(selected)
    expect(agent.session.header.cwd).toBe(managed)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
  } finally {
    await ctx.fiber.dispose()
    await rm(managed, { recursive: true, force: true })
  }
})
