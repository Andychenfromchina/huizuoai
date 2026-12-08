import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'

const contexts: Context[] = []
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.fiber.dispose()
})

async function harness() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  return ctx
}

function registerProbe(ctx: Context, executions: string[]) {
  ctx.tools.register(defineContentToolFixture({
    name: 'probe', description: 'Test execution.', parameters: {},
    execute: async () => {
      executions.push('body')
      return [{ type: 'text', text: 'ok' }]
    },
  }))
}

function execute(ctx: Context, callId: string) {
  return executeToolFixture(ctx, { callId: ToolCallId(callId), name: 'probe', arguments: {}, signal: new AbortController().signal })
}

describe('tools body fence', () => {
  it('requires the original pre-execute scope', async () => {
    const ctx = await harness()
    expect(() =>{  ctx.tools.bindBodyFence(() => undefined) }).toThrow('TOOL_BODY_FENCE_EXECUTION_REQUIRED')
  })

  it('keeps independent fences across successive executions and rechecks before each body', async () => {
    const ctx = await harness()
    const executions: string[] = []
    const checks: string[] = []
    registerProbe(ctx, executions)
    ctx.on('tools/pre-execute', (exec, next) => {
      ctx.tools.bindBodyFence((execution) => {
        checks.push(execution.callId)
        if (execution !== exec || execution.callId !== exec.callId) throw new Error('MEMBERSHIP_REVIEW_CONTEXT_CHANGED')
      })
      return next()
    })
    expect((await execute(ctx, 'first')).isError).toBe(false)
    expect((await execute(ctx, 'second')).isError).toBe(false)
    expect(checks).toEqual(['first', 'first', 'second', 'second'])
    expect(executions).toEqual(['body', 'body'])
  })

  it('rejects without a body and leaves no fence for the next execution', async () => {
    const ctx = await harness()
    const executions: string[] = []
    registerProbe(ctx, executions)
    ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.callId === 'denied') {
        ctx.tools.bindBodyFence(() => { throw new Error('MEMBERSHIP_REVIEW_CONTEXT_CHANGED') })
      }
      return next()
    })
    expect((await execute(ctx, 'denied')).isError).toBe(true)
    expect((await execute(ctx, 'allowed')).isError).toBe(false)
    expect(executions).toEqual(['body'])
  })

  it('rechecks after an asynchronous wrapper and rejects an owner change without invoking the body', async () => {
    const ctx = await harness()
    const executions: string[] = []
    const checks: string[] = []
    let owner = 'original'
    registerProbe(ctx, executions)
    ctx.on('tools/pre-execute', (_exec, next) => {
      ctx.tools.bindBodyFence(() => {
        checks.push(owner)
        if (owner !== 'original') throw new Error('MEMBERSHIP_REVIEW_CONTEXT_CHANGED')
      })
      return next()
    })
    ctx.on('tools/execute', async (_exec, next) => {
      await Promise.resolve()
      owner = 'changed'
      return next()
    })
    const result = await execute(ctx, 'changed-owner')
    expect(result.isError).toBe(true)
    expect(result.error?.message).toBe('MEMBERSHIP_REVIEW_CONTEXT_CHANGED')
    expect(checks).toEqual(['original', 'changed'])
    expect(executions).toEqual([])
  })

  it('makes a reentrant duplicate binding fail the execution without invoking its body', async () => {
    const ctx = await harness()
    const executions: string[] = []
    registerProbe(ctx, executions)
    ctx.on('tools/pre-execute', (_exec, next) => {
      ctx.tools.bindBodyFence(() => {
        expect(() =>{  ctx.tools.bindBodyFence(() => undefined) }).toThrow('TOOL_BODY_FENCE_BINDING_INVALID')
      })
      return next()
    })
    const result = await execute(ctx, 'reentrant')
    expect(result.isError).toBe(true)
    expect(result.error?.message).toBe('TOOL_BODY_FENCE_INVALID')
    expect(executions).toEqual([])
  })

  it('rejects an asynchronous check through the JavaScript caller boundary', async () => {
    const ctx = await harness()
    const executions: string[] = []
    registerProbe(ctx, executions)
    ctx.on('tools/pre-execute', (_exec, next) => {
      Reflect.apply(ctx.tools.bindBodyFence.bind(ctx.tools), ctx.tools, [() => Promise.resolve()])
      return next()
    })
    const result = await execute(ctx, 'asynchronous')
    expect(result.isError).toBe(true)
    expect(result.error?.message).toBe('TOOL_BODY_FENCE_MUST_BE_SYNCHRONOUS')
    expect(executions).toEqual([])
  })
})
