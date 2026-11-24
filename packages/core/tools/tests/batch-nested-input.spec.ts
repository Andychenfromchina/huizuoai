import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolExecution, ToolExecutionToken } from '../src/contracts.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

it('preserves nested root and parent identity through the public batch executor', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const parent = Symbol('parent') as ToolExecutionToken
  const rootCallId = ToolCallId('root-call')
  let observed: ToolExecution | undefined
  ctx.tools.register(defineContentToolFixture({
    name: 'nested', description: 'nested fixture', parameters: {},
    async execute(_args, exec) { observed = exec; return [{ type: 'text', text: 'settled' }] },
  }))
  const result = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('nested-call'), name: 'nested', arguments: '{}' }],
    signal: new AbortController().signal, rootCallId, parent,
  })
  expect(result.results).toHaveLength(1)
  expect(result.results[0]?.result.isError).toBe(false)
  expect(observed?.rootCallId).toBe(rootCallId)
  expect(observed?.parent).toBe(parent)
  expect(observed?.callId).toBe('nested-call')
})
