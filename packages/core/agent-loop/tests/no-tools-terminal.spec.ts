import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, expandAssistantStream, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

async function harness(adapter: MockAdapter) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function send(agent: Agent): void {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'run once' }], source: { kind: 'user' } }))
}

function unexpectedTool(finishKind: 'tool-calls' | 'stop'): StreamChunk[] {
  const chunks = toolCallResponse('unexpected-call', 'not_declared', {})
  chunks[chunks.length - 1] = { type: 'finish', reason: { kind: finishKind } }
  return chunks
}

describe('no-tools terminal guard', () => {
  it.each(['tool-calls', 'stop'] as const)('retains usage and terminates an unexpected tool call after %s without another request', async (finishKind) => {
    const adapter = new MockAdapter([unexpectedTool(finishKind)])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(SessionId(`no-tools-${finishKind}`), { provider: 'mock', model: 'mock' })
    let retryOffers = 0
    ctx.on('agent/request-error', async () => {
      retryOffers++
      return { kind: 'retry' as const }
    })

    send(agent)
    await waitForIdle(ctx, agent)

    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]?.tools ?? []).toEqual([])
    expect(retryOffers).toBe(0)
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'step/start')).toHaveLength(1)
    expect(events.filter(event => event.type === 'tool/result')).toHaveLength(0)
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(0)
    const attempts = events.filter(event => event.type === 'assistant/attempt')
    expect(attempts).toHaveLength(1)
    expect(attempts[0] && expandAssistantStream(attempts[0].data.stream).some(entry => entry.chunk.type === 'usage'
      && entry.chunk.usage.inputTokens === 10 && entry.chunk.usage.outputTokens === 5)).toBe(true)
    expect(events.findLast(event => event.type === 'turn/end')?.data).toMatchObject({
      reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE' } },
    })
  })

  it('keeps an ordinary no-tools text response on the original successful path', async () => {
    const adapter = new MockAdapter([textResponse('done')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(SessionId('ordinary-no-tools'), { provider: 'mock', model: 'mock' })
    send(agent)
    await waitForIdle(ctx, agent)
    expect(adapter.requests).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'assistant/attempt')).toHaveLength(0)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data)
      .toMatchObject({ reason: { kind: 'completed' } })
  })

  it('retains declared-tool execution and its ordinary continuation', async () => {
    const adapter = new MockAdapter([toolCallResponse('allowed-call', 'allowed', {}), textResponse('finished')])
    const ctx = await harness(adapter)
    const agent = await ctx.agentLoop.create(SessionId('declared-tools-continue'), { provider: 'mock', model: 'mock' })
    let executions = 0
    ctx.tools.register(defineContentToolFixture({
      name: 'allowed', description: 'A declared test tool.', parameters: {},
      execute: async () => {
        executions++
        return [{ type: 'text', text: 'allowed result' }]
      },
    }))
    send(agent)
    await waitForIdle(ctx, agent)
    expect(adapter.requests).toHaveLength(2)
    expect(adapter.requests[0]?.tools?.some(tool => tool.name === 'allowed')).toBe(true)
    expect(executions).toBe(1)
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'tool/result')).toHaveLength(1)
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(2)
    expect(events.findLast(event => event.type === 'turn/end')?.data).toMatchObject({ reason: { kind: 'completed' } })
  })
})
