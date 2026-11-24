import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import test from 'node:test'
import { installSourceDoubles } from './source-doubles.mjs'

installSourceDoubles()

const { PiAiAdapter } = await import('../packages/llm/llm-pi-ai/src/adapter.ts')
const { ReactLoopAgent } = await import('../packages/core/agent-loop/src/agent.ts')
const { BasicCompactionEngine } = await import('../packages/compaction/compaction-basic/src/index.ts')

async function drain(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function response(chunks = []) {
  return (async function* () {
    yield* chunks
    if (!chunks.some(chunk => chunk.type === 'finish')) {
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  })()
}

function adapterHarness(prepareHeaders) {
  const calls = []
  const model = {
    provider: 'custom-route',
    id: 'custom-model',
    api: 'openai-completions',
    baseUrl: 'https://custom.invalid/v1',
    contextWindow: 8_192,
    maxTokens: 4_096,
    input: ['text'],
    reasoning: true,
  }
  const profile = {
    provider: 'custom-route',
    piProvider: {},
    modelErrors: new Map(),
    configuredMaxTokens: new Map([['custom-model', 1_024]]),
    headers: { 'x-static-profile': 'preserved' },
    reasoning: 'high',
    thinkingBudgets: { high: 2_048 },
    cacheRetention: 'short',
    transport: 'sse',
    timeoutMs: 4_321,
    websocketConnectTimeoutMs: 1_234,
    streamIdleTimeoutMs: 10_000,
  }
  const profiles = new Map([['custom-route', profile]])
  const models = {
    getModel(provider, id) {
      return provider === model.provider && id === model.id ? model : undefined
    },
    getModels: () => [model],
    setProvider() {},
    streamSimple(...args) {
      calls.push(args)
      return response()
    },
  }
  globalThis.__WS01_SOURCE_DOUBLES__ = { createModels: () => models }
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: () => Promise.resolve('synthetic-key'),
    auth: {},
    ...prepareHeaders === undefined ? {} : { prepareHeaders },
  })
  return { adapter, calls, model, profile }
}

test('custom model, endpoint, and request parameters survive adapter defaults', async () => {
  const { adapter, calls, model } = adapterHarness()
  const prepared = await adapter.prepareCall('custom-route', 'custom-model')

  assert.equal(prepared.model.defaultMaxTokens, 1_024)
  await drain(prepared.stream({
    provider: 'custom-route',
    model: 'custom-model',
    messages: [],
    temperature: 0.17,
    maxTokens: 73,
    sessionId: 'synthetic-session',
  }))

  assert.equal(calls.length, 1)
  const [routedModel, , options] = calls[0]
  assert.equal(routedModel, model)
  assert.equal(routedModel.baseUrl, 'https://custom.invalid/v1')
  assert.equal(routedModel.id, 'custom-model')
  assert.deepEqual(options, {
    apiKey: 'synthetic-key',
    reasoning: 'high',
    thinkingBudgets: { high: 2_048 },
    cacheRetention: 'short',
    transport: 'sse',
    timeoutMs: 4_321,
    websocketConnectTimeoutMs: 1_234,
    maxRetries: 0,
    temperature: 0.17,
    maxTokens: 73,
    sessionId: 'synthetic-session',
    signal: options.signal,
    headers: {
      'x-static-profile': 'preserved',
      'user-agent': 'ws01-synthetic',
    },
  })
  assert.equal(options.maxTokens, 73)
})

test('request headers come from the current synthetic task identity across awaits', async () => {
  const task = new AsyncLocalStorage()
  const { adapter, calls } = adapterHarness((request, headers) => {
    const identity = task.getStore()
    assert.ok(identity)
    headers.set('x-task-member', identity.memberId)
    headers.set('x-task-request', identity.requestId)
    headers.set('x-routed-session', String(request.sessionId))
    return headers
  })

  const invoke = identity => task.run(identity, () => drain(adapter.stream({
    provider: 'custom-route',
    model: 'custom-model',
    messages: [],
    sessionId: identity.requestId,
  })))
  await Promise.all([
    invoke({ memberId: 'member-a', requestId: 'request-a' }),
    invoke({ memberId: 'member-b', requestId: 'request-b' }),
  ])

  assert.equal(calls.length, 2)
  for (const [, , options] of calls) {
    assert.equal(options.headers['x-task-member'], `member-${options.sessionId.at(-1)}`)
    assert.equal(options.headers['x-task-request'], options.sessionId)
    assert.equal(options.headers['x-routed-session'], options.sessionId)
    assert.equal(options.headers['x-static-profile'], 'preserved')
  }
})

test('an illegal task header fails before the SDK transport boundary', async () => {
  const { adapter, calls } = adapterHarness((_request, headers) => {
    headers.set('invalid\nname', 'synthetic-secret')
    return headers
  })

  await assert.rejects(drain(adapter.stream({
    provider: 'custom-route',
    model: 'custom-model',
    messages: [],
    sessionId: 'invalid-header-task',
  })), error => {
    assert.equal(error.code, 'REQUEST_HEADERS')
    assert.doesNotMatch(error.message, /synthetic-secret/)
    return true
  })
  assert.equal(calls.length, 0)
})

test('a retry keeps the step route and effort when the pending options change', async () => {
  const agent = Object.create(ReactLoopAgent.prototype)
  const preparedConfigs = []
  const requests = []
  const events = []
  let currentHeader
  let attempt = 0

  agent.id = 'synthetic-retry'
  agent.options = { provider: 'large-route', model: 'large-model', maxTokens: 99 }
  agent.phase = { kind: 'running', abort: new AbortController(), turn: 1, step: 1, wakeRequested: false }
  agent.requestHeaderLogged = false
  agent.requestSurfaceGeneration = 0
  agent.assistantAttemptCounter = 0
  agent.assistantStreamRevision = 0
  agent.frozenMessages = new WeakSet()
  agent.runtimeContext = { project: () => undefined }
  agent.systemPrompt = { project: () => [] }
  agent.session = {
    id: 'synthetic-retry',
    surface: { contentGeneration: 0 },
    requestHeader: () => currentHeader,
    requestContext: () => undefined,
    deriveMessages: () => [],
    toolHistory: () => [],
    append(type, data) {
      events.push({ type, data })
      if (type === 'request/header') currentHeader = data.header
      return { seq: events.length }
    },
  }
  agent.loopCtx = {
    systemPrompt: { refreshContext: () => ({ tools: [] }) },
    llm: {
      async prepareCall(config) {
        preparedConfigs.push(structuredClone(config))
        return {
          config,
          stream(request) {
            requests.push(request)
            attempt += 1
            return response(attempt === 1 ? [{
              type: 'finish',
              reason: { kind: 'error', failure: { code: 'SERVER', message: 'synthetic retry' } },
            }] : [])
          },
        }
      },
    },
  }
  agent.dispatch = {
    emit() {},
    async waterfall(name, _payload, next) {
      if (name === 'agent/request-error') {
        agent.options.provider = 'other-route'
        agent.options.model = 'other-model'
        return { kind: 'retry' }
      }
      return next()
    },
  }

  const selection = Object.freeze({
    provider: 'large-route', model: 'large-model', reasoningEffort: 'high',
  })
  const result = await agent.step({
    kind: 'enter', assembly: { tools: [] }, selection, messages: [], toolSet: {},
  })

  assert.deepEqual(result, { kind: 'completed' })
  assert.equal(preparedConfigs.length, 2)
  assert.deepEqual(preparedConfigs.map(({ provider, model, reasoningEffort }) => ({ provider, model, reasoningEffort })), [
    selection,
    selection,
  ])
  assert.equal(requests.length, 2)
  for (const request of requests) {
    assert.equal(request.provider, 'large-route')
    assert.equal(request.model, 'large-model')
    assert.equal(request.reasoningEffort, 'high')
    assert.equal(request.maxTokens, 99)
  }
  assert.equal(events.filter(event => event.type === 'request/header').length, 1)
})

test('failed pre-switch compaction preserves the original route and full configuration', async () => {
  const listeners = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on(name, listener) {
      listeners.set(name, listener)
      return () => listeners.delete(name)
    },
    get: () => undefined,
  }
  const engine = new BasicCompactionEngine(ctx, { auto: true })
  const original = {
    config: {
      provider: 'large-route', model: 'large-model', reasoningEffort: 'high',
      temperature: 0.23, maxTokens: 987,
    },
    tools: [{ name: 'synthetic-tool' }],
  }
  const originalSnapshot = structuredClone(original)
  const proposed = {
    provider: 'small-route', model: 'small-model', reasoningEffort: 'low',
    temperature: 0.11, maxTokens: 123,
  }
  const proposedSnapshot = structuredClone(proposed)
  const agent = {
    options: { provider: 'large-route', model: 'large-model', reasoningEffort: 'high' },
    session: { requestHeader: () => original },
  }
  let pressureCalls = 0
  engine.compactPressure = async () => {
    pressureCalls += 1
    throw new Error('synthetic summary failure')
  }

  const listener = listeners.get('agent/request')
  assert.ok(listener)
  await assert.rejects(listener(
    { agent, signal: new AbortController().signal },
    () => Promise.resolve(proposed),
  ), error => {
    assert.equal(error.code, 'MODEL_SWITCH_COMPACTION_FAILED')
    assert.match(error.message, /synthetic summary failure/)
    return true
  })

  assert.equal(pressureCalls, 1)
  assert.deepEqual(original, originalSnapshot)
  assert.deepEqual(proposed, proposedSnapshot)
  assert.deepEqual(agent.options, {
    provider: 'large-route', model: 'large-model', reasoningEffort: 'high',
  })
})
