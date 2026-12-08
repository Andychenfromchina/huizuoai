import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import type {
  RemoteEventHostInfo,
  TypertRemoteEventGuard,
  TypertRemoteEventInvocation,
  TypertRemoteEventSource,
} from '@deepseek-ai/dsh-api-gateway'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import { describe, expect, it, onTestFinished } from 'vitest'
import { apply, inject } from '../src/index.ts'
import { apply as applyMembershipAdmission } from '../../../../app/membership-gateway-admission.mjs'

interface GatewayProbe {
  source: TypertRemoteEventSource | undefined
  host: RemoteEventHostInfo | undefined
  removals: number
  registerRemoteEvents(
    source: TypertRemoteEventSource,
    host: RemoteEventHostInfo,
  ): () => Promise<void>
}

async function setup(): Promise<{
  readonly ctx: Context
  readonly gateway: GatewayProbe
  readonly fiber: Fiber
}> {
  const ctx = new Context()
  const gateway: GatewayProbe = {
    source: undefined,
    host: undefined,
    removals: 0,
    registerRemoteEvents(source, host) {
      gateway.source = source
      gateway.host = host
      return async () => {
        if (gateway.source !== source) return
        gateway.source = undefined
        gateway.host = undefined
        gateway.removals += 1
      }
    },
  }
  ctx.reflect.provide('typertGateway', gateway)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber
  return { ctx, gateway, fiber }
}

function sourceOf(gateway: GatewayProbe): TypertRemoteEventSource {
  if (gateway.source === undefined) throw new Error('fixture Gateway has no Remote event source')
  return gateway.source
}

function emitRaw(ctx: Context, event: string, args: readonly unknown[]): void {
  const emit = ctx.emit.bind(ctx) as (name: string, ...values: readonly unknown[]) => void
  emit(event, ...args)
}

function waterfallRaw(
  ctx: Context,
  target: object,
  event: string,
  args: readonly unknown[],
  next: () => Promise<unknown>,
): Promise<unknown> {
  const waterfall = ctx.waterfall.bind(ctx) as (
    receiver: object,
    name: string,
    ...values: readonly unknown[]
  ) => Promise<unknown>
  return waterfall(target, event, ...args, next)
}

function invocationOf(value: unknown): TypertRemoteEventInvocation {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'context')) {
    throw new Error('fixture did not receive a scoped Remote Event invocation')
  }
  return value as TypertRemoteEventInvocation
}

describe('Remote event Host source', () => {
  it('forwards session notifications through the real membership guard with their original owner', async () => {
    const { ctx, gateway } = await setup()
    const accountOwner = { platformOrigin: 'https://fixture.invalid', memberId: 'member-a' }
    let generation = 1
    let currentOwner = accountOwner
    let loggedIn = true
    const owner = {
      getSessionGeneration: () => generation,
      captureBusinessSession: () => {
        if (!loggedIn) throw new Error('signed out')
        const capturedOwner = currentOwner
        return { accountOwner: capturedOwner, assertCurrent() {
          if (!loggedIn || currentOwner !== capturedOwner) throw new Error('owner changed')
        } }
      },
    }
    let disposeOwner = ctx.reflect.provide('membershipSession', owner)
    let guard: TypertRemoteEventGuard
    Object.assign(gateway, {
      hasRemoteEventGuard: true,
      registerRemoteEventGuard(value: TypertRemoteEventGuard) { guard = value; return () => {} },
      registerInvocationGuard() { return () => {} },
      captureRemoteEvent(event: string, source?: object) { return guard.captureEvent(event, source) },
    })
    applyMembershipAdmission(ctx)
    const abort = new AbortController()
    const stream = sourceOf(gateway)(abort.signal)[Symbol.asyncIterator]()
    onTestFinished(async () => { abort.abort(); await stream.return?.(); await ctx.fiber.dispose() })
    const session = { id: 'same-session', header: { id: 'same-session', accountOwner } }
    let currentSession = session
    ctx.provide('sessions', { get: (id: string) => id === currentSession.id ? currentSession : undefined } as never)
    const emit = ctx.emit.bind(ctx) as (receiver: object, event: string, ...args: unknown[]) => void
    const cases: readonly (readonly [string, readonly unknown[]])[] = [
      ['runReport/updated', [{ sessionId: 'same-session', runId: 'run-a', revision: 2 }]],
      ['api-session/status', ['same-session', true]],
      ['api-session/status', ['same-session', false]],
      ['api-session/added', [{ sessionId: 'same-session', running: false }]],
      ['api-session/activity', ['same-session', 1]],
      ['api-session/error', ['same-session', 'activation unavailable']],
      ['api-session/removed', ['same-session']],
    ]
    for (const [event, args] of cases) {
      emit(scopeTarget(ctx, session), event, ...args)
      emitRaw(ctx, 'commands/change', [])
      const next = await stream.next()
      expect(next.value).toMatchObject({ event, args })
      if (next.done || 'context' in next.value) throw new Error('expected session notification')
      const admission = next.value.admission as ReturnType<TypertRemoteEventGuard['captureEvent']>
      expect(admission.public).toBe(false)
      expect(() =>{  admission.assertCurrent() }).not.toThrow()
      expect(next.value.resources?.['session']?.(...next.value.args)).toBe('same-session')
      await expect(stream.next()).resolves.toMatchObject({ value: { event: 'commands/change' } })
      for (const source of [undefined, {}, { header: { accountOwner: { ...accountOwner, memberId: 'member-b' } } },
        { header: { accountOwner: { ...accountOwner, platformOrigin: 'https://other.invalid' } } }]) {
        emit(scopeTarget(ctx, source), event, ...args)
      }
      emitRaw(ctx, 'commands/change', [])
      await expect(stream.next()).resolves.toMatchObject({ value: { event: 'commands/change' } })
      generation++
      expect(() =>{  admission.assertCurrent() }).toThrow()
    }
    for (const notice of [
      { sessionId: 'other-session', runId: 'run-a', revision: 2 },
      { runId: 'run-a', revision: 2 },
      { sessionId: 'same-session', runId: 'run-a', revision: 2, privateText: 'ignored' },
    ]) {
      emit(scopeTarget(ctx, session), 'runReport/updated', notice)
      emitRaw(ctx, 'commands/change', [])
      await expect(stream.next()).resolves.toMatchObject({ value: { event: 'commands/change' } })
    }
    const notice = { sessionId: session.id, runId: 'run-a', revision: 2 }
    emit(scopeTarget(ctx, { ...session }), 'runReport/updated', notice)
    emitRaw(ctx, 'commands/change', [])
    await expect(stream.next()).resolves.toMatchObject({ value: { event: 'commands/change' } })
    emit(scopeTarget(ctx, session), 'runReport/updated', notice)
    const accepted = await stream.next()
    if (accepted.done || 'context' in accepted.value) throw new Error('expected an owner-scoped report notice')
    const original = accepted.value.admission as ReturnType<TypertRemoteEventGuard['captureEvent']>
    currentSession = { ...session }
    expect(() => { original.assertCurrent() }).toThrow()
    currentSession = session
    Object.assign(gateway, { hasRemoteEventGuard: false })
    emit(scopeTarget(ctx, session), 'runReport/updated', { sessionId: session.id, runId: 'run-a', revision: 2 })
    emitRaw(ctx, 'commands/change', [])
    await expect(stream.next()).resolves.toMatchObject({ value: { event: 'commands/change' } })
    Object.assign(gateway, { hasRemoteEventGuard: true })
    for (const change of ['account', 'logout', 'service', 'header'] as const) {
      emit(scopeTarget(ctx, session), 'api-session/status', 'same-session', true)
      const next = await stream.next()
      if (next.done || 'context' in next.value) throw new Error('expected original session notification')
      const admission = next.value.admission as ReturnType<TypertRemoteEventGuard['captureEvent']>
      if (change === 'account') currentOwner = { ...accountOwner, memberId: 'member-b' }
      else if (change === 'logout') loggedIn = false
      else if (change === 'service') {
        await disposeOwner()
        disposeOwner = ctx.reflect.provide('membershipSession', { ...owner })
      }
      else session.header = { ...session.header }
      expect(() =>{  admission.assertCurrent() }).toThrow()
      currentOwner = accountOwner
      loggedIn = true
    }
  })

  it('registers the Host home used by Client connection generations', async () => {
    const { gateway, fiber } = await setup()
    expect(gateway.host?.home).toBeTypeOf('string')
    expect(gateway.host?.home.length).toBeGreaterThan(0)
    await fiber.dispose()
    expect(gateway.host).toBeUndefined()
  })

  it('gives each Client stream an independent allowlisted event queue', async () => {
    const { ctx, gateway, fiber } = await setup()
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = sourceOf(gateway)(firstAbort.signal)[Symbol.asyncIterator]()
    const second = sourceOf(gateway)(secondAbort.signal)[Symbol.asyncIterator]()

    emitRaw(ctx, 'settings/document-updated', ['ui-theme', 1])
    await expect(first.next()).resolves.toEqual({
      done: false,
      value: { event: 'settings/document-updated', args: ['ui-theme', 1] },
    })
    await expect(second.next()).resolves.toEqual({
      done: false,
      value: { event: 'settings/document-updated', args: ['ui-theme', 1] },
    })

    emitRaw(ctx, 'goal/activation-changed', [{
      sessionId: 'session-1',
      goal: { id: 'goal-1', revision: 1, activation: 'disarmed' },
    }])
    await expect(first.next()).resolves.toEqual({
      done: false,
      value: {
        event: 'goal/activation-changed',
        args: [{ sessionId: 'session-1', goal: { id: 'goal-1', revision: 1, activation: 'disarmed' } }],
      },
    })
    await expect(second.next()).resolves.toEqual({
      done: false,
      value: {
        event: 'goal/activation-changed',
        args: [{ sessionId: 'session-1', goal: { id: 'goal-1', revision: 1, activation: 'disarmed' } }],
      },
    })

    emitRaw(ctx, 'schedule/changed', [])
    await expect(first.next()).resolves.toEqual({
      done: false,
      value: { event: 'schedule/changed', args: [] },
    })
    await expect(second.next()).resolves.toEqual({
      done: false,
      value: { event: 'schedule/changed', args: [] },
    })

    const firstDone = first.next()
    firstAbort.abort(new Error('first Client disconnected'))
    emitRaw(ctx, 'commands/change', [])
    await expect(firstDone).resolves.toEqual({ done: true, value: undefined })
    await expect(second.next()).resolves.toEqual({
      done: false,
      value: { event: 'commands/change', args: [] },
    })

    const secondDone = second.next()
    secondAbort.abort(new Error('second Client disconnected'))
    await expect(secondDone).resolves.toEqual({ done: true, value: undefined })

    await fiber.dispose()
    expect(gateway.source).toBeUndefined()
    expect(gateway.removals).toBe(1)
    await ctx.fiber.dispose()
  })

  it('attaches each declared resource reader to its forwarded notification', async () => {
    const { ctx, gateway, fiber } = await setup()
    const abort = new AbortController()
    const stream = sourceOf(gateway)(abort.signal)[Symbol.asyncIterator]()
    const cases: readonly (readonly [string, readonly unknown[], string])[] = [
      ['api-session/activity', ['s-activity', 1], 's-activity'],
      ['api-session/added', [{ sessionId: 's-added' }], 's-added'],
      ['api-session/error', ['s-error', 'boom'], 's-error'],
      ['api-session/removed', ['s-removed'], 's-removed'],
      ['api-session/status', ['s-status', true], 's-status'],
    ]
    for (const [event, args, sessionId] of cases) {
      emitRaw(ctx, event, args)
      const next = await stream.next()
      if (next.done === true || 'context' in next.value) throw new Error(`${event} was not forwarded as a notification`)
      const frame = next.value
      expect(frame).toMatchObject({ event, args })
      expect(frame.resources?.['session']?.(...frame.args)).toBe(sessionId)
    }
    // An event that declares no resources carries no readers, so access control sees the global resource.
    emitRaw(ctx, 'commands/change', [])
    await expect(stream.next()).resolves.toEqual({ done: false, value: { event: 'commands/change', args: [] } })
    abort.abort(new Error('Client disconnected'))
    await fiber.dispose()
    await ctx.fiber.dispose()
  })

  it('rejects a non-JSON argument without poisoning the stream', async () => {
    const { ctx, gateway } = await setup()
    const abort = new AbortController()
    const iterator = sourceOf(gateway)(abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()

    expect(() => {
      emitRaw(ctx, 'settings/document-updated', ['ui-theme', 1n])
    }).toThrow('argument 1 is not lossless JSON data')
    emitRaw(ctx, 'settings/document-updated', ['ui-theme', 2])
    await expect(pending).resolves.toEqual({
      done: false,
      value: { event: 'settings/document-updated', args: ['ui-theme', 2] },
    })

    const done = iterator.next()
    abort.abort()
    await expect(done).resolves.toEqual({ done: true, value: undefined })

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await expect(sourceOf(gateway)(alreadyAborted.signal)[Symbol.asyncIterator]().next())
      .resolves.toEqual({ done: true, value: undefined })
    await ctx.fiber.dispose()
  })

  it('bridges scoped waterfall result, next delegation, and rejection', async () => {
    const { ctx, gateway } = await setup()
    const abort = new AbortController()
    const iterator = sourceOf(gateway)(abort.signal)[Symbol.asyncIterator]()
    const agentCtx = ctx.extend()
    const agent = { id: 'agent-1', ctx: agentCtx }
    const target = scopeTarget(ctx, agent)
    const request = { questions: [], agent }

    await expect(async () => waterfallRaw(
      ctx,
      target,
      'user-questions/request',
      [{ questions: [], agent: { id: 'agent-2', ctx: ctx.extend() } }],
      () => Promise.resolve('host fallback'),
    )).rejects.toThrow('must carry its Agent directly')

    const claimed = waterfallRaw(
      ctx,
      target,
      'user-questions/request',
      [request],
      () => Promise.resolve('host fallback'),
    )
    const claimedDispatch = invocationOf((await iterator.next()).value)
    expect(claimedDispatch).toMatchObject({
      event: 'user-questions/request',
      request,
      context: { value: agentCtx, subject: agent, agentId: 'agent-1' },
    })
    claimedDispatch.resolve({ kind: 'result', value: 'client answer' })
    await expect(claimed).resolves.toBe('client answer')

    const delegated = waterfallRaw(
      ctx,
      target,
      'user-questions/request',
      [request],
      () => Promise.resolve('host fallback'),
    )
    const delegatedDispatch = invocationOf((await iterator.next()).value)
    delegatedDispatch.resolve({ kind: 'next' })
    await expect(delegated).resolves.toBe('host fallback')

    const rejection = Object.assign(new Error('the user cancelled ask_user_question'), {
      code: 'ASK_CANCELLED',
    })
    const rejected = waterfallRaw(
      ctx,
      target,
      'user-questions/request',
      [request],
      () => Promise.resolve('host fallback'),
    )
    const rejectedAssertion = expect(rejected).rejects.toBe(rejection)
    const rejectedDispatch = invocationOf((await iterator.next()).value)
    rejectedDispatch.reject(rejection)
    await rejectedAssertion

    const done = iterator.next()
    abort.abort()
    await expect(done).resolves.toEqual({ done: true, value: undefined })
    await ctx.fiber.dispose()
  })

  it('rejects a queued scoped waterfall when its source is withdrawn', async () => {
    const { ctx, gateway, fiber } = await setup()
    const abort = new AbortController()
    const iterator = sourceOf(gateway)(abort.signal)[Symbol.asyncIterator]()
    const delivery = iterator.next()
    const agent = { id: 'agent-1', ctx: ctx.extend() }
    const reason = new Error('forwarded event source removed')
    const pending = waterfallRaw(
      ctx,
      scopeTarget(ctx, agent),
      'user-questions/request',
      [{ questions: [], agent }],
      () => Promise.resolve('host fallback'),
    )
    const rejected = expect(pending).rejects.toBe(reason)

    abort.abort(reason)

    await rejected
    await expect(delivery).resolves.toEqual({ done: true, value: undefined })
    await fiber.dispose()
    await ctx.fiber.dispose()
  })
})
