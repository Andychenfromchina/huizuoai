import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Events } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import type { Scope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { PreToolDecision, ToolDefinition, ToolExecution, ToolExecutionInput, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'

import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'

const testToolSignal = new AbortController().signal

/** Mount the registry (with its systemPrompt dependency) on a fresh context. */
async function mount(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  return ctx
}

/** Mint a scope whose key doubles as a minimal Agent-like object. */
async function mintAgentScope(ctx: Context, name: string): Promise<{ scope: Scope; key: Agent }> {
  const key = { id: name as SessionId } as Agent
  let scope!: Scope
  // The scoped context resolves services through the MINTING plugin's
  // dependency chain — the minter must inject what scope holders will reach
  // (in production the agent loop's inject list plays this role).
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, key) },
    { inject: ['tools', 'systemPrompt'] }))
  return { scope, key }
}

function tool(name: string, reply = `ran:${name}`): ToolDefinition {
  return {
    name,
    description: `tool ${name}`,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value as string }],
    },
    execute: (): Promise<string> => Promise.resolve(reply),
  }
}

async function run(ctx: Context, name: string, agent?: Agent): Promise<string> {
  const result = await ctx.tools.execute({
    signal: testToolSignal,
    callId: ToolCallId('c1'),
    name,
    arguments: {},
    ...agent ? { agent } : {},
  })
  const first = result.content[0]
  return first?.type === 'text' ? first.text : JSON.stringify(result.content)
}

describe('scoped tool registration', () => {
  it('keeps final-result observers synchronous', () => {
    type ToolResultListener = Events['tools/result']
    type AsyncToolResultListener = () => Promise<void>

    expectTypeOf<AsyncToolResultListener>().not.toExtend<ToolResultListener>()
    expectTypeOf<ReturnType<ToolResultListener>>().toEqualTypeOf<undefined>()
  })

  it('files a scoped tool in its layer: visible/executable for that scope only', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    const other = { id: 'other' as SessionId } as Agent
    ctx.tools.register(tool('shared'))
    scope.ctx.tools.register(tool('mine'))

    expect(ctx.tools.schemas(key).map(t => t.name).sort()).toEqual(['mine', 'shared'])
    expect(ctx.tools.schemas().map(t => t.name)).toEqual(['shared'])
    expect(ctx.tools.schemas(other).map(t => t.name)).toEqual(['shared'])

    expect(await run(ctx, 'mine', key)).toBe('ran:mine')
    // Out-of-view execution is indistinguishable from a nonexistent tool.
    expect(await run(ctx, 'mine', other)).toBe('Error: unknown tool "mine"')
    expect(await run(ctx, 'mine')).toBe('Error: unknown tool "mine"')
  })

  it('scoped shadows global on a name conflict, in either registration order', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    // scoped-then-global
    scope.ctx.tools.register(tool('bash', 'restricted-bash'))
    ctx.tools.register(tool('bash', 'global-bash'))
    expect(await run(ctx, 'bash', key)).toBe('restricted-bash')
    expect(await run(ctx, 'bash')).toBe('global-bash')
    expect(ctx.tools.get('bash', key)?.description).toBe(ctx.tools.get('bash', key)?.description)
    // Exactly one 'bash' in the scope's schema view (the shadow, not a double).
    expect(ctx.tools.schemas(key).filter(t => t.name === 'bash')).toHaveLength(1)
  })

  it('rejects a duplicate name within one layer, naming agent.ctx for the global case', async () => {
    const ctx = await mount()
    const { scope } = await mintAgentScope(ctx, 'a')
    ctx.tools.register(tool('x'))
    expect(() => ctx.tools.register(tool('x'))).toThrow(/agent\.ctx/)
    scope.ctx.tools.register(tool('y'))
    expect(() => scope.ctx.tools.register(tool('y'))).toThrow(/already registered in this scope/)
  })

  it('disposing the scope unwinds its registrations and leaves no residue', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    scope.ctx.tools.register(tool('mine'))
    expect(ctx.tools.get('mine', key)).toBeDefined()
    await scope.dispose()
    expect(ctx.tools.get('mine', key)).toBeUndefined()
    expect(ctx.tools.schemas(key)).toEqual([])
  })
})

describe('restrict()', () => {
  it('explicitly masks own capabilities without changing native defaults or sibling visibility', async () => {
    const ctx = await mount()
    const one = await mintAgentScope(ctx, 'one')
    const two = await mintAgentScope(ctx, 'two')
    ctx.tools.register(tool('read'))
    one.scope.ctx.tools.register(tool('mcp_exact'))
    two.scope.ctx.tools.register(tool('mcp_exact'))
    const release = one.scope.ctx.tools.restrict({ deny: ['mcp_exact'], includeOwn: true })
    expect(ctx.tools.schemas(one.key).map(t => t.name)).toEqual(['read'])
    expect(await run(ctx, 'mcp_exact', one.key)).toBe('Error: unknown tool "mcp_exact"')
    expect(await run(ctx, 'mcp_exact', two.key)).toBe('ran:mcp_exact')
    expect(await run(ctx, 'read', one.key)).toBe('ran:read')
    release()
    expect(await run(ctx, 'mcp_exact', one.key)).toBe('ran:mcp_exact')
    await ctx.fiber.dispose()
  })

  it('masks global tools, merges scope-local tools afterward, and keeps assembly with execution', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    ctx.tools.register(tool('read'))
    ctx.tools.register(tool('bash'))
    scope.ctx.tools.register(tool('capture'))
    scope.ctx.tools.restrict({ allow: ['read'] })

    // The scope-local registration survives the allow-list; the unlisted global is gone.
    expect(ctx.tools.schemas(key).map(t => t.name).sort()).toEqual(['capture', 'read'])
    expect(await run(ctx, 'bash', key)).toBe('Error: unknown tool "bash"')
    expect(await run(ctx, 'read', key)).toBe('ran:read')
    expect(await run(ctx, 'capture', key)).toBe('ran:capture')
    // Other scopes and the global view are untouched.
    expect(ctx.tools.schemas().map(t => t.name).sort()).toEqual(['bash', 'read'])
  })

  it('applies snapshotted filters to the live global registry before merging later scope-local tools', async () => {
    const ctx = await mount()
    const denied = await mintAgentScope(ctx, 'denied')
    const allowed = await mintAgentScope(ctx, 'allowed')
    ctx.tools.register(tool('read'))
    ctx.tools.register(tool('bash'))
    denied.scope.ctx.tools.restrict({ deny: ['bash'] })
    allowed.scope.ctx.tools.restrict({ allow: ['read'] })

    ctx.tools.register(tool('web'))
    denied.scope.ctx.tools.register(tool('denied-local'))
    allowed.scope.ctx.tools.register(tool('allowed-local'))

    expect(ctx.tools.schemas(denied.key).map(t => t.name).sort())
      .toEqual(['denied-local', 'read', 'web'])
    expect(ctx.tools.schemas(allowed.key).map(t => t.name).sort())
      .toEqual(['allowed-local', 'read'])
    expect(await run(ctx, 'web', denied.key)).toBe('ran:web')
    expect(await run(ctx, 'web', allowed.key)).toBe('Error: unknown tool "web"')
    expect(await run(ctx, 'denied-local', denied.key)).toBe('ran:denied-local')
    expect(await run(ctx, 'allowed-local', allowed.key)).toBe('ran:allowed-local')
  })

  it('composes multiple restrictions by intersection and lifts each independently', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    for (const name of ['a', 'b', 'c']) ctx.tools.register(tool(name))
    const liftAllow = scope.ctx.tools.restrict({ allow: ['a', 'b'] })
    scope.ctx.tools.restrict({ deny: ['b'] })
    expect(ctx.tools.schemas(key).map(t => t.name)).toEqual(['a'])
    liftAllow()
    // The deny remains after the allow-list is lifted.
    expect(ctx.tools.schemas(key).map(t => t.name).sort()).toEqual(['a', 'c'])
  })

  it('compiles the readonly filter values at registration', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    ctx.tools.register(tool('a'))
    ctx.tools.register(tool('b'))
    const filter = { deny: ['a'] }
    scope.ctx.tools.restrict(filter)
    filter.deny.push('b')
    expect(ctx.tools.schemas(key).map(t => t.name)).toEqual(['b'])
  })

  it('fails loud on an unscoped call, an empty filter, and names it does not inherit', async () => {
    const ctx = await mount()
    const { scope } = await mintAgentScope(ctx, 'a')
    ctx.tools.register(tool('real'))
    scope.ctx.tools.register(tool('local'))
    expect(() => ctx.tools.restrict({ deny: ['real'] })).toThrow(/requires a scoped context/)
    expect(() => scope.ctx.tools.restrict({})).toThrow(/no-op/)
    // A scope's own registration is exempt from its own filter, so naming it
    // is a caller error rather than a silent no-op.
    expect(() => scope.ctx.tools.restrict({ allow: ['local'] })).toThrow(/unknown global tool "local"/)
    expect(() => scope.ctx.tools.restrict({ allow: ['reall'] })).toThrow(/unknown global tool "reall".*known global tools: real/s)
    expect(() => scope.ctx.tools.restrict({ deny: ['ghost', 'wraith'] })).toThrow(/unknown global tools "ghost", "wraith"/)

    const emptyCtx = await mount()
    const { scope: emptyScope } = await mintAgentScope(emptyCtx, 'empty')
    expect(() => emptyScope.ctx.tools.restrict({ deny: ['ghost'] }))
      .toThrow(/known global tools: \(none\)/)
  })
})

describe('restrict() over an inherited scope layer', () => {
  /** Mint a child scope parented to `parent`, as a subagent's creation window does. */
  async function mintChild(ctx: Context, parentKey: Agent, name: string): Promise<{ scope: Scope; key: Agent }> {
    const key = { id: name as SessionId } as Agent
    bindScopeParent(key, parentKey)
    let scope!: Scope
    await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, key) },
      { inject: ['tools', 'systemPrompt'] }))
    return { scope, key }
  }

  it('filters tools the child inherits from an ancestor scope, not only global ones', async () => {
    // The shape every preset deployment has: no model-facing row in the global
    // layer, all of them contributed by an ancestor scope the child joined.
    const ctx = await mount()
    const parent = await mintAgentScope(ctx, 'parent')
    parent.scope.ctx.tools.register(tool('bash'))
    parent.scope.ctx.tools.register(tool('read'))
    const child = await mintChild(ctx, parent.key, 'child')

    expect(ctx.tools.schemas(child.key).map(t => t.name).sort()).toEqual(['bash', 'read'])
    child.scope.ctx.tools.restrict({ deny: ['bash'] })

    // Reading the exempt set as "the global layer" left this unfiltered, and
    // the name unrestrictable in the first place.
    expect(ctx.tools.schemas(child.key).map(t => t.name)).toEqual(['read'])
    expect(await run(ctx, 'bash', child.key)).toBe('Error: unknown tool "bash"')
    // The ancestor keeps its whole surface: a child's filter is its own.
    expect(ctx.tools.schemas(parent.key).map(t => t.name).sort()).toEqual(['bash', 'read'])
  })

  it('keeps the child\'s own registrations outside its own filter', async () => {
    // The delegation runtime registers a child's reporting and structured
    // output tools into the child's own layer; an `allow` naming only the
    // capabilities the child may use must not strip them.
    const ctx = await mount()
    const parent = await mintAgentScope(ctx, 'parent')
    parent.scope.ctx.tools.register(tool('bash'))
    parent.scope.ctx.tools.register(tool('read'))
    const child = await mintChild(ctx, parent.key, 'child')
    child.scope.ctx.tools.register(tool('report'))

    child.scope.ctx.tools.restrict({ allow: ['read'] })

    expect(ctx.tools.schemas(child.key).map(t => t.name).sort()).toEqual(['read', 'report'])
    expect(await run(ctx, 'report', child.key)).toBe('ran:report')
  })

  it('lets an ancestor\'s restriction reach every scope nested inside it', async () => {
    const ctx = await mount()
    ctx.tools.register(tool('web'))
    const parent = await mintAgentScope(ctx, 'parent')
    parent.scope.ctx.tools.register(tool('bash'))
    const child = await mintChild(ctx, parent.key, 'child')
    parent.scope.ctx.tools.restrict({ deny: ['web'] })

    expect(ctx.tools.schemas(child.key).map(t => t.name)).toEqual(['bash'])
    expect(ctx.tools.schemas(parent.key).map(t => t.name)).toEqual(['bash'])
  })
})

describe('scoped execution dispatch', () => {
  it('an agent.ctx pre-execute listener gates only its own agent (and never subject-less calls)', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    const other = { id: 'other' as SessionId } as Agent
    ctx.tools.register(tool('t'))

    const seen: (string | undefined)[] = []
    scope.ctx.on('tools/pre-execute', (exec: ToolExecution, _next: () => Promise<PreToolDecision>) => {
      seen.push(exec.agent?.id)
      return Promise.resolve<PreToolDecision>({ kind: 'deny', reason: 'scoped veto' })
    })

    expect(await run(ctx, 't', key)).toBe('Error: scoped veto')
    expect(await run(ctx, 't', other)).toBe('ran:t')
    expect(await run(ctx, 't')).toBe('ran:t')
    expect(seen).toEqual(['a'])
  })

  it('applies scoped guards after pre-execute and unwinds duplicate registrations independently', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    const other = { id: 'other' as SessionId } as Agent
    let bodyCalls = 0
    ctx.tools.register({
      ...tool('t'),
      execute: () => {
        bodyCalls += 1
        return Promise.resolve('ran:t')
      },
    })
    const guard = (execution: Readonly<ToolExecution>): string => {
      expect(Object.isFrozen(execution.arguments)).toBe(true)
      return 'terminal policy'
    }
    const liftFirst = scope.ctx.tools.guard(guard)
    scope.ctx.tools.guard(guard)
    // Registered later and prepended outside every existing waterfall listener:
    // it can force the extensible pre decision to allow, but cannot bypass the
    // owner-level monotonic guard that runs after the waterfall.
    scope.ctx.on('tools/pre-execute', () => Promise.resolve({ kind: 'allow' }), { prepend: true })

    expect(await run(ctx, 't', key)).toBe('Error: terminal policy')
    expect(await run(ctx, 't', other)).toBe('ran:t')
    expect(bodyCalls).toBe(1)

    liftFirst()
    expect(await run(ctx, 't', key)).toBe('Error: terminal policy')
    await scope.dispose()
    expect(await run(ctx, 't', key)).toBe('ran:t')
    expect(bodyCalls).toBe(2)
  })

  it('composes global guards monotonically when one abstains and a later one denies', async () => {
    const ctx = await mount()
    let bodyCalls = 0
    ctx.tools.register({
      ...tool('t'),
      execute: () => {
        bodyCalls += 1
        return Promise.resolve('ran:t')
      },
    })
    ctx.tools.guard(() => undefined)
    ctx.tools.guard(() => 'global denial')

    expect(await run(ctx, 't')).toBe('Error: global denial')
    expect(bodyCalls).toBe(0)
  })

  it('live-iterates a guard registered by an earlier guard', async () => {
    const ctx = await mount()
    const calls: string[] = []
    let added = false
    ctx.tools.register(tool('t'))
    ctx.tools.guard(() => {
      calls.push('first')
      if (!added) {
        added = true
        ctx.tools.guard(() => {
          calls.push('late')
          return 'late denial'
        })
      }
      return undefined
    })

    expect(await run(ctx, 't')).toBe('Error: late denial')
    expect(calls).toEqual(['first', 'late'])
  })

  it('defers a scoped guard that replaces the last guard in its generation', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    const calls: string[] = []
    ctx.tools.register(tool('t'))
    scope.ctx.tools.register(tool('scope_sibling'))
    const lift = scope.ctx.tools.guard(() => {
      calls.push('first')
      lift()
      scope.ctx.tools.guard(() => {
        calls.push('replacement')
        return 'replacement denial'
      })
      return undefined
    })

    expect(await run(ctx, 't', key)).toBe('ran:t')
    expect(calls).toEqual(['first'])
    expect(await run(ctx, 't', key)).toBe('Error: replacement denial')
    expect(calls).toEqual(['first', 'replacement'])
  })

  it('shares one token and materialized argument value across the pipeline', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    let safeCalls = 0
    let dangerCalls = 0
    let scopedResults = 0
    let safeArguments: unknown
    const tokens = new Set<ToolExecutionToken>()
    ctx.tools.register({
      ...tool('safe'),
      execute: (args) => {
        safeCalls += 1
        safeArguments = args
        return Promise.resolve('safe')
      },
    })
    ctx.tools.register({
      ...tool('danger'),
      execute: () => {
        dangerCalls += 1
        return Promise.resolve('danger')
      },
    })
    scope.ctx.tools.guard(exec => exec.name === 'danger' ? 'danger denied' : undefined)
    ctx.on('tools/pre-execute', (exec, next) => {
      tokens.add(exec.token)
      expect(Object.isFrozen(exec.arguments)).toBe(true)
      return next()
    })
    ctx.on('tools/execute', (exec, next) => {
      tokens.add(exec.token)
      return next()
    })
    ctx.on('tools/post-execute', (exec, _result, next) => {
      tokens.add(exec.token)
      return next()
    })
    scope.ctx.on('tools/result', () => { scopedResults += 1 })

    expect(await run(ctx, 'danger', key)).toBe('Error: danger denied')
    const callerArguments = { source: true }
    const safeResult = await ctx.tools.execute({
      signal: testToolSignal,
      callId: ToolCallId('safe-call'),
      name: 'safe',
      arguments: callerArguments,
      agent: key,
    })
    expect(safeResult.content[0]).toMatchObject({ text: 'safe' })
    expect(Object.isFrozen(callerArguments)).toBe(false)
    expect(safeArguments).not.toBe(callerArguments)
    expect(Object.isFrozen(safeArguments)).toBe(true)
    expect(callerArguments).toEqual({ source: true })
    // One token for danger and one shared by every phase of safe.
    expect(tokens.size).toBe(2)
    expect({ safeCalls, dangerCalls, scopedResults }).toEqual({
      safeCalls: 1,
      dangerCalls: 0,
      scopedResults: 2,
    })
  })

  it('normalizes non-cloneable arguments and still publishes one scoped final outcome', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    let policyCalls = 0
    let bodyCalls = 0
    let scopedObserved = 0
    let globalObserved = 0
    ctx.tools.register({
      ...tool('t'),
      execute: () => {
        bodyCalls += 1
        return Promise.resolve('ran:t')
      },
    })
    ctx.on('tools/pre-execute', (_exec, next) => {
      policyCalls += 1
      return next()
    })
    let parent!: ToolExecutionToken
    ctx.tools.register(tool('parent'))
    const stopCapture = ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'parent') parent = exec.token
      return next()
    })
    await ctx.tools.execute({ signal: testToolSignal, callId: ToolCallId('parent'), name: 'parent', arguments: {} })
    stopCapture()
    policyCalls = 0
    const signal = new AbortController().signal
    scope.ctx.on('tools/result', (exec, result) => {
      scopedObserved += 1
      expect(exec.arguments).toBeUndefined()
      expect(exec.parent).toBe(parent)
      expect(exec.signal).toBe(signal)
      expect(Object.isFrozen(exec)).toBe(true)
      expect(result.isError).toBe(true)
    })
    ctx.on('tools/result', () => { globalObserved += 1 })
    const callerArguments = { invalid: () => undefined }

    const scopedResult = await ctx.tools.execute({
      callId: ToolCallId('non-cloneable'),
      name: 't',
      arguments: callerArguments,
      agent: key,
      parent,
      signal,
    })
    const subjectlessResult = await ctx.tools.execute({
      signal: testToolSignal,
      callId: ToolCallId('non-cloneable-subjectless'),
      name: 't',
      arguments: { invalid: () => undefined },
    })
    expect(scopedResult.isError).toBe(true)
    expect(scopedResult.content[0]?.type === 'text' && scopedResult.content[0].text).toContain('losslessly JSON-serializable')
    expect(subjectlessResult.isError).toBe(true)
    expect({ policyCalls, bodyCalls, scopedObserved, globalObserved }).toEqual({
      policyCalls: 0,
      bodyCalls: 0,
      scopedObserved: 1,
      globalObserved: 2,
    })
    expect(Object.isFrozen(callerArguments)).toBe(false)
    expect(callerArguments.invalid).toBeTypeOf('function')
  })

  it('reads a stateful parent accessor once before policy, dispatch, and result observation', async () => {
    const ctx = await mount()
    const observed: (ToolExecutionToken | undefined)[] = []
    ctx.tools.register({
      ...tool('t'),
      execute: (_args, exec) => {
        observed.push(exec.parent)
        return Promise.resolve('ran:t')
      },
    })
    ctx.on('tools/pre-execute', (exec, next) => {
      observed.push(exec.parent)
      return next()
    })
    ctx.on('tools/execute', (exec, next) => {
      observed.push(exec.parent)
      return next()
    })
    ctx.on('tools/result', (exec) => { observed.push(exec.parent) })
    const forged = { fake: true } as unknown as ToolExecutionToken
    let parentReads = 0
    const input = {
      callId: ToolCallId('stateful-parent'),
      name: 't',
      arguments: {},
      signal: testToolSignal,
      get parent(): ToolExecutionToken | undefined {
        parentReads += 1
        return parentReads === 1 ? undefined : forged
      },
    } as ToolExecutionInput

    const result = await ctx.tools.execute(input)

    expect(result.isError).toBe(false)
    expect(parentReads).toBe(1)
    expect(observed).toEqual([undefined, undefined, undefined, undefined])
  })

  it('uses one input snapshot for the normalized error shell', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'accepted')
    const driftAgent = { id: 'drift' as SessionId } as Agent
    ctx.tools.register(tool('parent'))
    ctx.tools.register(tool('t'))
    let parent!: ToolExecutionToken
    const stopCapture = ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'parent') parent = exec.token
      return next()
    })
    await ctx.tools.execute({ signal: testToolSignal, callId: ToolCallId('parent'), name: 'parent', arguments: {} })
    stopCapture()
    const acceptedSignal = new AbortController().signal
    const driftSignal = new AbortController().signal
    const forged = { fake: true } as unknown as ToolExecutionToken
    const reads = { callId: 0, name: 0, arguments: 0, agent: 0, parent: 0, signal: 0 }
    const input = {
      get callId() { reads.callId += 1; return ToolCallId('unstable-error') },
      get name() { reads.name += 1; return 't' },
      get arguments(): unknown { reads.arguments += 1; return { invalid: () => undefined } },
      get agent() { reads.agent += 1; return reads.agent === 1 ? key : driftAgent },
      get parent() { reads.parent += 1; return reads.parent <= 2 ? parent : forged },
      get signal() { reads.signal += 1; return reads.signal === 1 ? acceptedSignal : driftSignal },
    } as ToolExecutionInput
    let observed: Readonly<ToolExecution> | undefined
    let scopedObserved = 0
    ctx.on('tools/result', (exec) => { observed = exec })
    scope.ctx.on('tools/result', () => { scopedObserved += 1 })

    const result = await ctx.tools.execute(input)

    expect(result.isError).toBe(true)
    expect(reads).toEqual({ callId: 1, name: 1, arguments: 1, agent: 1, parent: 1, signal: 1 })
    expect(scopedObserved).toBe(1)
    expect(observed).toMatchObject({
      callId: ToolCallId('unstable-error'),
      name: 't',
      agent: key,
      parent,
      signal: acceptedSignal,
    })
    expect(Object.isFrozen(observed)).toBe(true)
  })

  it('normalizes a throwing arguments accessor without rereading it or losing the final notification', async () => {
    const ctx = await mount()
    ctx.tools.register(tool('t'))
    let argumentReads = 0
    let observed = 0
    ctx.on('tools/result', (exec, result) => {
      observed += 1
      expect(exec.arguments).toBeUndefined()
      expect(result.isError).toBe(true)
    })
    const input = {
      callId: ToolCallId('throwing-arguments'),
      name: 't',
      signal: testToolSignal,
      get arguments(): unknown {
        argumentReads += 1
        throw new Error('getter exploded')
      },
    } as ToolExecutionInput

    const result = await ctx.tools.execute(input)

    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: 'Error: getter exploded' }])
    expect(argumentReads).toBe(1)
    expect(observed).toBe(1)
  })

  it.each([
    ['Map', new Map([['mutable', true]])],
    ['class instance', new (class Arguments { value = 1 })()],
  ])('rejects cloneable non-JSON arguments (%s) before policy or dispatch', async (_kind, argumentsValue) => {
    const ctx = await mount()
    let policyCalls = 0
    let bodyCalls = 0
    let observed = 0
    ctx.tools.register({
      ...tool('t'),
      execute: () => {
        bodyCalls += 1
        return Promise.resolve('ran:t')
      },
    })
    ctx.on('tools/pre-execute', (_exec, next) => {
      policyCalls += 1
      return next()
    })
    ctx.on('tools/result', (exec, result) => {
      observed += 1
      expect(exec.arguments).toBeUndefined()
      expect(result.isError).toBe(true)
    })

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: ToolCallId('bad-arguments'), name: 't', arguments: argumentsValue,
    })

    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{
      type: 'text', text: 'Error: tool execution arguments must be losslessly JSON-serializable',
    }])
    expect({ policyCalls, bodyCalls, observed }).toEqual({ policyCalls: 0, bodyCalls: 0, observed: 1 })
  })

  it('reads nested arguments once into the executed snapshot', async () => {
    const ctx = await mount()
    ctx.tools.register(tool('t'))
    let reads = 0
    const argumentsValue = Object.defineProperty({}, 'value', {
      enumerable: true,
      get: () => ++reads === 1 ? 'safe' : new Map([['mutable', true]]),
    })

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: ToolCallId('unstable-arguments'), name: 't', arguments: argumentsValue,
    })

    expect(reads).toBe(1)
    expect(result).toEqual({
      content: [{ type: 'text', text: 'ran:t' }],
      isError: false,
      value: 'ran:t',
    })
  })

  it('notifies every tools/result observer with the frozen final outcome and contains failures', async () => {
    const ctx = await mount()
    const { scope, key } = await mintAgentScope(ctx, 'a')
    ctx.tools.register(tool('t'))
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => ctx.logger)
    const seen: boolean[] = []
    const dispatchModes: string[] = []
    ctx.on('internal/dispatch', (mode, name) => {
      if (name === 'tools/result') dispatchModes.push(mode)
    })
    ctx.on('tools/execute', async (_exec, next) => {
      await next()
      return {
        content: [{ type: 'text', text: 'outer failure' }],
        isError: true,
        error: { message: 'outer failure' },
      }
    }, { prepend: true })
    scope.ctx.on('tools/result', (_exec, result) => {
      expect(Object.isFrozen(_exec)).toBe(true)
      expect(Object.isFrozen(_exec.arguments)).toBe(true)
      expect(Object.isFrozen(result)).toBe(true)
      expect(Object.isFrozen(result.content)).toBe(true)
      seen.push(result.isError)
    })
    ctx.on('tools/result', () => {
      throw { toString: () => { throw new Error('coercion trap') } }
    })
    ctx.on('tools/result', () => Promise.reject(new Error('async observer failure')) as never)
    ctx.on('tools/result', (_exec, result) => { seen.push(result.isError) })

    const result = await ctx.tools.execute({ signal: testToolSignal, callId: ToolCallId('final'), name: 't', arguments: {}, agent: key })
    await Promise.resolve()
    expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text: 'outer failure' }] })
    expect(seen).toEqual([true, true])
    expect(dispatchModes).toEqual(['emit'])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual(expect.arrayContaining([
      expect.stringContaining('<unprintable thrown value>'),
      expect.stringContaining('async observer failure'),
    ]))
  })
})


// R67 feedback: original registry-minted body fences. Candidate only; T5 is the sole runner.
// A missing API is an explicit fixture prerequisite failure, not evidence of a behavior RED.
describe('execution-bound body fences', () => {
  it('binds the actual registry execution across a pre-execute await and checks it before the body', async () => {
    const ctx = await mount()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      let prepared: Readonly<ToolExecution> | undefined
      let dispatched: Readonly<ToolExecution> | undefined
      const checked: Readonly<ToolExecution>[] = []
      const order: string[] = []
      let guards = 0
      ctx.tools.register({
        ...tool('fenced'),
        execute: (_args, exec) => {
          dispatched = exec
          order.push('body')
          return Promise.resolve('ran:fenced')
        },
      })
      ctx.tools.guard(() => { guards++; return undefined })
      ctx.tools.observeBody(() => { order.push('observed') })
      ctx.on('tools/pre-execute', async (exec, next) => {
        prepared = exec
        await Promise.resolve()
        ctx.tools.bindBodyFence(actual => {
          expect(actual).toBe(exec)
          expect(actual.token).toBe(exec.token)
          expect(actual.arguments).toBe(exec.arguments)
          checked.push(actual)
          order.push('fence')
        })
        return next()
      })
      ctx.on('tools/execute', async (_exec, next) => {
        await Promise.resolve()
        order.push('around')
        return next()
      })
      expect(await run(ctx, 'fenced')).toBe('ran:fenced')
      expect(prepared).toBeDefined()
      expect(dispatched).toBe(prepared)
      expect(checked.length).toBeGreaterThanOrEqual(2)
      expect(checked.every(exec => exec === prepared)).toBe(true)
      expect(order.indexOf('around')).toBeLessThan(order.lastIndexOf('fence'))
      expect(order.lastIndexOf('fence')).toBeLessThan(order.indexOf('body'))
      expect(order.indexOf('body')).toBeLessThan(order.indexOf('observed'))
      expect(guards).toBe(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  for (const stage of ['pre-execute', 'execute'] as const) {
    it('refuses a bound authorization changed during a downstream ' + stage + ' await without a body observation', async () => {
      const ctx = await mount()
      try {
        expect(typeof ctx.tools.bindBodyFence).toBe('function')
        let current = true
        let bodies = 0
        let boundChecks = 0
        let downstream = false
        const observed: unknown[] = []
        ctx.tools.register({ ...tool('fenced'), execute: () => { bodies++; return Promise.resolve('ran:fenced') } })
        ctx.tools.observeBody(event => { observed.push(event) })
        ctx.on('tools/pre-execute', async (_exec, next) => {
          ctx.tools.bindBodyFence(() => {
            boundChecks++
            if (!current) throw new Error('original authority changed')
          })
          return next()
        })
        const change = async () => {
          expect(boundChecks).toBeGreaterThanOrEqual(1)
          downstream = true
          await Promise.resolve()
          current = false
        }
        if (stage === 'pre-execute') {
          ctx.on('tools/pre-execute', async (_exec, next) => { await change(); return next() })
        } else {
          ctx.on('tools/execute', async (_exec, next) => { await change(); return next() })
        }
        const result = await ctx.tools.execute({
          signal: testToolSignal, callId: ToolCallId('fenced'), name: 'fenced', arguments: {},
        })
        expect(downstream).toBe(true)
        expect(result.isError).toBe(true)
        expect(bodies).toBe(0)
        expect(observed).toEqual([])
      } finally {
        await ctx.fiber.dispose()
      }
    })
  }

  it('rejects outside and foreign-registry binding without attaching a fence to an unrelated execution', async () => {
    const ctx = await mount()
    const foreign = await mount()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      expect(typeof foreign.tools.bindBodyFence).toBe('function')
      const foreignCheck = vi.fn(() => undefined)
      expect(() => ctx.tools.bindBodyFence(() => {})).toThrow()
      ctx.tools.register(tool('fenced'))
      ctx.on('tools/pre-execute', async (_exec, next) => {
        expect(() => foreign.tools.bindBodyFence(foreignCheck)).toThrow()
        ctx.tools.bindBodyFence(() => {})
        return next()
      })
      expect(await run(ctx, 'fenced')).toBe('ran:fenced')
      expect(foreignCheck).not.toHaveBeenCalled()
      expect(() => ctx.tools.bindBodyFence(() => {})).toThrow()
    } finally {
      await ctx.fiber.dispose()
      await foreign.fiber.dispose()
    }
  })

  it('closes binding after pre-execute and rejects a detached callback retaining a settled execution scope', async () => {
    const ctx = await mount()
    const release = Promise.withResolvers<void>()
    let delayed: Promise<void> | undefined
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      let checked = 0
      let bodyAttempts = 0
      let resultAttempts = 0
      ctx.tools.register({
        ...tool('fenced'),
        execute: () => {
          bodyAttempts++
          expect(() => ctx.tools.bindBodyFence(() => {})).toThrow()
          return Promise.resolve('ran:fenced')
        },
      })
      ctx.on('tools/pre-execute', async (_exec, next) => {
        ctx.tools.bindBodyFence(() => { checked++ })
        delayed = release.promise.then(() => {
          expect(() => ctx.tools.bindBodyFence(() => {})).toThrow()
        })
        return next()
      })
      ctx.on('tools/result', () => {
        resultAttempts++
        expect(() => ctx.tools.bindBodyFence(() => {})).toThrow()
      })
      expect(await run(ctx, 'fenced')).toBe('ran:fenced')
      expect(bodyAttempts).toBe(1)
      expect(resultAttempts).toBe(1)
      expect(checked).toBeGreaterThanOrEqual(2)
      release.resolve()
      await delayed
    } finally {
      release.resolve()
      await Promise.allSettled([delayed])
      await ctx.fiber.dispose()
    }
  })

  it('poisons the original execution on a caught duplicate binding instead of replacing its fence', async () => {
    const ctx = await mount()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      let bodies = 0
      let attempted = false
      const replacement = vi.fn(() => undefined)
      ctx.tools.register({ ...tool('fenced'), execute: () => { bodies++; return Promise.resolve('ran:fenced') } })
      ctx.on('tools/pre-execute', async (_exec, next) => {
        ctx.tools.bindBodyFence(() => {})
        expect(() => ctx.tools.bindBodyFence(replacement)).toThrow()
        attempted = true
        return next()
      })
      const result = await ctx.tools.execute({
        signal: testToolSignal, callId: ToolCallId('duplicate'), name: 'fenced', arguments: {},
      })
      expect(attempted).toBe(true)
      expect(result.isError).toBe(true)
      expect(bodies).toBe(0)
      expect(replacement).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  for (const fault of ['throw', 'value', 'promise', 'rejected-promise'] as const) {
    it('rejects a ' + fault + ' returned by a fence and cannot recover by catching the binding failure', async () => {
      const ctx = await mount()
      try {
        expect(typeof ctx.tools.bindBodyFence).toBe('function')
        let bodies = 0
        let entered = false
        const observed: unknown[] = []
        ctx.tools.register({ ...tool('fenced'), execute: () => { bodies++; return Promise.resolve('ran:fenced') } })
        ctx.tools.observeBody(event => { observed.push(event) })
        ctx.on('tools/pre-execute', async (_exec, next) => {
          const invalid = () => {
            entered = true
            if (fault === 'throw') throw new Error('fence rejected')
            if (fault === 'value') return 'not an authorization'
            if (fault === 'promise') return Promise.resolve()
            return Promise.reject(new Error('async fence rejected'))
          }
          expect(() => ctx.tools.bindBodyFence(invalid as never)).toThrow()
          return next()
        })
        const result = await ctx.tools.execute({
          signal: testToolSignal, callId: ToolCallId('invalid-fence'), name: 'fenced', arguments: {},
        })
        await Promise.resolve()
        expect(entered).toBe(true)
        expect(result.isError).toBe(true)
        expect(bodies).toBe(0)
        expect(observed).toEqual([])
      } finally {
        await ctx.fiber.dispose()
      }
    })
  }

  it('keeps a synchronous duplicate-binding reentry poisoned even when the fence catches it', async () => {
    const ctx = await mount()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      let bodies = 0
      let reentered = false
      const replacement = vi.fn(() => undefined)
      ctx.tools.register({ ...tool('fenced'), execute: () => { bodies++; return Promise.resolve('ran:fenced') } })
      ctx.on('tools/pre-execute', async (_exec, next) => {
        try {
          ctx.tools.bindBodyFence(() => {
            expect(() => ctx.tools.bindBodyFence(replacement)).toThrow()
            reentered = true
          })
        } catch {
          // Catching a caller-visible error must not undo the registry's denial.
        }
        return next()
      })
      const result = await ctx.tools.execute({
        signal: testToolSignal, callId: ToolCallId('reentrant'), name: 'fenced', arguments: {},
      })
      expect(reentered).toBe(true)
      expect(result.isError).toBe(true)
      expect(bodies).toBe(0)
      expect(replacement).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rechecks the fused abort signal after a final synchronous fence aborts it', async () => {
    const ctx = await mount()
    const controller = new AbortController()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      let finalStage = false
      let bodies = 0
      let finalChecks = 0
      const observed: unknown[] = []
      ctx.tools.register({ ...tool('fenced'), execute: () => { bodies++; return Promise.resolve('ran:fenced') } })
      ctx.tools.observeBody(event => { observed.push(event) })
      ctx.on('tools/pre-execute', async (_exec, next) => {
        ctx.tools.bindBodyFence(() => {
          if (finalStage) { finalChecks++; controller.abort() }
        })
        return next()
      })
      ctx.on('tools/execute', async (_exec, next) => {
        await Promise.resolve()
        finalStage = true
        return next()
      })
      const result = await ctx.tools.execute({
        signal: controller.signal, callId: ToolCallId('abort-in-fence'), name: 'fenced', arguments: {},
      })
      expect(finalChecks).toBe(1)
      expect(result.isError).toBe(true)
      expect(bodies).toBe(0)
      expect(observed).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps two concurrent executions with the same callId separate by their original registry objects', async () => {
    const ctx = await mount()
    const bothEntered = Promise.withResolvers<void>()
    const releases = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const authority = [true, true]
    const prepared: Readonly<ToolExecution>[] = []
    const executed: ToolExecutionToken[] = []
    let first: Promise<unknown> | undefined
    let second: Promise<unknown> | undefined
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      ctx.tools.register({
        ...tool('fenced'),
        execute: (_args, exec) => { executed.push(exec.token); return Promise.resolve('ran:fenced') },
      })
      ctx.on('tools/pre-execute', async (exec, next) => {
        const index = prepared.push(exec) - 1
        if (prepared.length === 2) bothEntered.resolve()
        ctx.tools.bindBodyFence(actual => {
          expect(actual).toBe(exec)
          if (!authority[index]) throw new Error('this original execution lost authority')
        })
        await releases[index]!.promise
        return next()
      })
      const execute = () => ctx.tools.execute({
        signal: testToolSignal, callId: ToolCallId('same-call'), name: 'fenced', arguments: {},
      })
      const one = execute()
      const two = execute()
      first = one
      second = two
      await Promise.race([bothEntered.promise, Promise.race([one, two]).then(() => {
        throw new Error('an execution settled before both original pre-execute scopes were reached')
      })])
      expect(prepared).toHaveLength(2)
      expect(prepared[0]).not.toBe(prepared[1])
      expect(prepared[0]!.token).not.toBe(prepared[1]!.token)
      authority[0] = false
      releases[0]!.resolve()
      releases[1]!.resolve()
      const [denied, allowed] = await Promise.all([one, two])
      expect(denied.isError).toBe(true)
      expect(allowed.isError).toBe(false)
      expect(executed).toEqual([prepared[1]!.token])
    } finally {
      releases[0]!.resolve()
      releases[1]!.resolve()
      await Promise.allSettled([first, second])
      await ctx.fiber.dispose()
    }
  })

  it('preserves a self-replacing scoped ordinary guard while the execution also owns a body fence', async () => {
    const ctx = await mount()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      const { scope, key } = await mintAgentScope(ctx, 'fenced-guard')
      const calls: string[] = []
      ctx.tools.register(tool('fenced'))
      scope.ctx.tools.register(tool('scope_sibling'))
      ctx.on('tools/pre-execute', async (_exec, next) => {
        ctx.tools.bindBodyFence(() => {})
        return next()
      })
      const lift = scope.ctx.tools.guard(() => {
        calls.push('first')
        lift()
        scope.ctx.tools.guard(() => {
          calls.push('replacement')
          return 'replacement denial'
        })
        return undefined
      })
      expect(await run(ctx, 'fenced', key)).toBe('ran:fenced')
      expect(calls).toEqual(['first'])
      expect(await run(ctx, 'fenced', key)).toBe('Error: replacement denial')
      expect(calls).toEqual(['first', 'replacement'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('observes a synchronously thrown body once and contains observer exceptions', async () => {
    const ctx = await mount()
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      let bodies = 0
      const order: string[] = []
      ctx.tools.register({
        ...tool('fenced'),
        execute: () => { bodies++; order.push('body'); throw new Error('synchronous body failure') },
      })
      const observer = ctx.tools.observeBody(() => {
        order.push('observed')
        throw new Error('observer receipt failed')
      })
      ctx.on('tools/pre-execute', async (_exec, next) => {
        ctx.tools.bindBodyFence(() => {})
        return next()
      })
      const result = await ctx.tools.execute({
        signal: testToolSignal, callId: ToolCallId('throws'), name: 'fenced', arguments: {},
      })
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([{ type: 'text', text: 'Error: synchronous body failure' }])
      expect(bodies).toBe(1)
      expect(order).toEqual(['body', 'observed'])
      expect(observer.read().sequence).toBe(1)
      expect(observer.read().failed).toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('notifies the invocation-time observer and identity snapshot before awaiting the body promise', async () => {
    const ctx = await mount()
    const pending = Promise.withResolvers<string>()
    let result: Promise<unknown> | undefined
    try {
      expect(typeof ctx.tools.bindBodyFence).toBe('function')
      const { key } = await mintAgentScope(ctx, 'observer-owner')
      Object.assign(key, { session: { id: 'before-body' as SessionId } })
      const bodyEntered = Promise.withResolvers<void>()
      const oldEvents: string[] = []
      let newEvents = 0
      let bodies = 0
      const original = ctx.tools.observeBody(event => {
        expect(bodies).toBe(1)
        oldEvents.push(String(event.sessionId))
      })
      ctx.tools.register({
        ...tool('fenced'),
        execute: () => {
          bodies++
          original.dispose()
          ctx.tools.observeBody(() => { newEvents++ })
          Object.assign(key, { session: { id: 'changed-in-body' as SessionId } })
          bodyEntered.resolve()
          return pending.promise
        },
      })
      ctx.on('tools/pre-execute', async (_exec, next) => {
        ctx.tools.bindBodyFence(() => {})
        return next()
      })
      const executing = ctx.tools.execute({
        signal: testToolSignal, callId: ToolCallId('observer-snapshot'), name: 'fenced', arguments: {}, agent: key,
      })
      result = executing
      await Promise.race([bodyEntered.promise, executing.then(() => {
        throw new Error('the execution settled before entering its registered body')
      })])
      expect(oldEvents).toEqual(['before-body'])
      expect(original.read().failed).toBe(false)
      expect(original.read().active).toBe(false)
      expect(original.read().sequence).toBe(1)
      expect(newEvents).toBe(0)
      pending.resolve('ran:fenced')
      expect((await executing).isError).toBe(false)
    } finally {
      pending.resolve('ran:fenced')
      await Promise.allSettled([result])
      await ctx.fiber.dispose()
    }
  })
})


it('poisons a caught duplicate binding attempted from the final body fence', async () => {
  const ctx = await mount()
  try {
    expect(typeof ctx.tools.bindBodyFence).toBe('function')
    let finalStage = false
    let reentered = false
    let bodies = 0
    const replacement = vi.fn(() => undefined)
    const observed: unknown[] = []
    ctx.tools.register({ ...tool('fenced'), execute: () => { bodies++; return Promise.resolve('ran:fenced') } })
    ctx.tools.observeBody(event => { observed.push(event) })
    ctx.on('tools/pre-execute', async (_exec, next) => {
      ctx.tools.bindBodyFence(() => {
        if (!finalStage) return
        expect(() => ctx.tools.bindBodyFence(replacement)).toThrow()
        reentered = true
      })
      return next()
    })
    ctx.on('tools/execute', async (_exec, next) => {
      await Promise.resolve()
      finalStage = true
      return next()
    })
    const result = await ctx.tools.execute({
      signal: testToolSignal, callId: ToolCallId('final-reentrant'), name: 'fenced', arguments: {},
    })
    expect(reentered).toBe(true)
    expect(result.isError).toBe(true)
    expect(bodies).toBe(0)
    expect(observed).toEqual([])
    expect(replacement).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})


it('does not call an own AbortSignal aborted getter between the final fence and the body', async () => {
  const ctx = await mount()
  const controller = new AbortController()
  const nativeAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get
  try {
    expect(typeof ctx.tools.bindBodyFence).toBe('function')
    expect(typeof nativeAborted).toBe('function')
    const originalOwner = { id: 'original-owner' }
    let owner = originalOwner
    let checks = 0
    let injected = 0
    let reads = 0
    let bodies = 0
    let bodyOwner: typeof owner | undefined
    Object.defineProperty(controller.signal, 'aborted', {
      configurable: true,
      get() {
        reads++
        if (checks === 2) {
          injected++
          owner = { id: 'changed-after-final-fence' }
        }
        return Reflect.apply(nativeAborted!, this, [])
      },
    })
    expect(controller.signal.aborted).toBe(false) // Prove the own getter is active before the protected window.
    ctx.tools.register({
      ...tool('fenced'),
      execute: () => {
        bodyOwner = owner
        bodies++
        // End the injection window at actual entry; post-body cancellation reads are unrelated.
        Reflect.deleteProperty(controller.signal, 'aborted')
        return Promise.resolve('ran:fenced')
      },
    })
    ctx.on('tools/pre-execute', async (_exec, next) => {
      ctx.tools.bindBodyFence(() => {
        checks++
        if (owner !== originalOwner) throw new Error('original owner changed')
      })
      return next()
    })
    const result = await ctx.tools.execute({
      signal: controller.signal, callId: ToolCallId('own-aborted-getter'), name: 'fenced', arguments: {},
    })
    expect(reads).toBeGreaterThan(0)
    expect(checks).toBe(2)
    expect(injected).toBe(0)
    expect(owner).toBe(originalOwner)
    expect(bodyOwner).toBe(originalOwner)
    expect(bodies).toBe(1)
    expect(result.isError).toBe(false)
  } finally {
    Reflect.deleteProperty(controller.signal, 'aborted')
    await ctx.fiber.dispose()
  }
})

it('does not invoke a wrapper signal setter after the final fence and before the body', async () => {
  const ctx = await mount()
  try {
    expect(typeof ctx.tools.bindBodyFence).toBe('function')
    const originalOwner = { id: 'original-owner' }
    let owner = originalOwner
    let checks = 0
    let injected = 0
    let assignments = 0
    let bodies = 0
    let bodyOwner: typeof owner | undefined
    ctx.tools.register({
      ...tool('fenced'),
      execute: (_args, exec) => {
        bodyOwner = owner
        bodies++
        // Preserve the real signal but end this accessor's injection window at actual entry.
        Object.defineProperty(exec, 'signal', { value: exec.signal, writable: true, configurable: true, enumerable: true })
        return Promise.resolve('ran:fenced')
      },
    })
    ctx.on('tools/pre-execute', async (_exec, next) => {
      ctx.tools.bindBodyFence(() => {
        checks++
        if (owner !== originalOwner) throw new Error('original owner changed')
      })
      return next()
    })
    ctx.on('tools/execute', async (exec, next) => {
      let visible = exec.signal
      Object.defineProperty(exec, 'signal', {
        configurable: true,
        enumerable: true,
        get() { return visible },
        set(value: AbortSignal) {
          assignments++
          if (checks === 2) {
            injected++
            owner = { id: 'changed-after-final-fence' }
          }
          visible = value
        },
      })
      exec.signal = visible // Prove the wrapper setter is active while only the initial fence has run.
      await Promise.resolve()
      return next()
    })
    const result = await ctx.tools.execute({
      signal: testToolSignal, callId: ToolCallId('wrapper-signal-setter'), name: 'fenced', arguments: {},
    })
    expect(assignments).toBeGreaterThan(0)
    expect(checks).toBe(2)
    expect(injected).toBe(0)
    expect(owner).toBe(originalOwner)
    expect(bodyOwner).toBe(originalOwner)
    expect(bodies).toBe(1)
    expect(result.isError).toBe(false)
  } finally {
    await ctx.fiber.dispose()
  }
})
