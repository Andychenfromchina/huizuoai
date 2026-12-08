import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { attachRequestTrace, getRequestMembershipPhases } from '@deepseek-ai/dsh-llm'
import { MembershipApiError, MembershipClient, MembershipProxyClient } from '@horizon/harness-membership'
import { Session, SessionId } from '../../core/session/lib/index.js'
import { createPlatformMembershipAdapter } from '../dist/platform-proxy-chat.js'
import { resolveAdapterOptions } from '../dist/chat-completions/index.js'

test('caller cancellation at the recovery handoff keeps the original transport failure', async () => {
  const caller = new AbortController()
  const session = { platformBaseUrl: 'https://example.invalid', accessToken: 'test' }
  let sends = 0, reads = 0, facts
  const adapter = createPlatformMembershipAdapter({}, {
    options: () => resolveAdapterOptions({ thinking: 'disabled' }),
    resolveUserId: () => 'test',
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  }, {
    requirePlatformProxy: true,
    client: {
      resolveDirectSession: () => session,
      accountState: async () => ({ key: { origin: 'platform_proxy' } }),
      assertDirectSession: (_session, signal) => signal?.throwIfAborted(),
    },
    proxyClient: {
      createChatFetch: (_context, _identity, onProgress) => async () => {
        sends++
        onProgress({ stage: 'sending' })
        throw new TypeError('test transport interrupted')
      },
      async recover(requestId) {
        reads++
        return {
          requestId, readOnly: true, status: 'settled',
          get settlementStatus() {
            // Cancel after the read has completed, before the stream consumes its result.
            queueMicrotask(() => caller.abort())
            return 'finalized'
          },
        }
      },
    },
    onAttemptFacts: value => { facts = value },
  })

  await assert.rejects(Array.fromAsync(adapter.stream({
    model: 'deepseek-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }],
    signal: caller.signal,
  })), { code: 'TRANSPORT' })
  assert.equal(caller.signal.aborted, true)
  assert.equal(reads, 1)
  assert.equal(sends, 1)
  assert.equal(facts.usageDurable, false, 'a cancelled caller cannot adopt a late settlement')
})

const noReply = '连接已中断，尚未收到回复正文。'
const partialReply = '已收到部分回复，后续内容中断。'
const reasoning = { reasoning_content: 'test' }
const socketFailure = () => new TypeError('socket closed', { cause: Object.assign(new Error('socket closed'), { code: 'UND_ERR_SOCKET' }) })

// Match both observed 5923 failed steps without storing any original reasoning or prompt.
for (const scenario of [
  { name: 'reasoning only, original lookup unknown', deltas: [reasoning], stage: noReply },
  { name: 'reasoning only, original lookup failed', deltas: [reasoning], stage: noReply, lookupFails: true },
  { name: 'unfinished tool call', deltas: [{ tool_calls: [{ index: 0, id: 'test-id', function: { name: 'test' } }] }], stage: noReply },
  { name: 'whitespace only', deltas: [{ content: '  ' }], stage: noReply },
  { name: 'visible text after reasoning', deltas: [reasoning, { content: 'visible' }], stage: partialReply },
  { name: 'ACK without output', deltas: [], stage: '已收到受理回执，回复在输出前中断。' },
  { name: 'no ACK', deltas: [], noAck: true, stage: '未取得有效受理回执。' },
]) {
  test('socket interruption wording: ' + scenario.name, async () => {
    const session = { platformBaseUrl: 'https://example.invalid', accessToken: 'test' }
    const identity = { requestId: 'original-id', authorizationIdempotencyKey: 'a', usageIdempotencyKey: 'u' }
    let sends = 0, reads = 0, facts, failureReceipt
    const adapter = createPlatformMembershipAdapter({}, {
      options: () => resolveAdapterOptions({ thinking: 'disabled' }),
      resolveUserId: () => 'test', prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
    }, {
      requirePlatformProxy: true, getRequestIdentity: () => identity, onAttemptFacts: value => { facts = value },
      client: {
        resolveDirectSession: () => session, assertDirectSession() {},
        accountState: async () => ({ key: { origin: 'platform_proxy' } }),
      },
      proxyClient: {
        createChatFetch: (_context, _identity, progress) => async () => {
          sends++
          progress({ stage: 'sending' })
          if (scenario.noAck) throw socketFailure()
          progress({ stage: 'dispatched', status: 200 })
          let index = 0
          return new Response(new ReadableStream({ pull(controller) {
            const delta = scenario.deltas[index++]
            if (!delta) return controller.error(socketFailure())
            controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'))
          } }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } })
        },
        async recordChatStreamFailure(id, observation) { failureReceipt = { id, ...observation } },
        async recover(id) {
          reads++
          assert.equal(id, identity.requestId)
          if (scenario.lookupFails) throw new Error('offline lookup failed')
          return { requestId: id, readOnly: true, status: 'unknown', settlementStatus: 'unknown' }
        },
      },
    })
    await assert.rejects(Array.fromAsync(adapter.stream({
      model: 'deepseek-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }],
    })), error => {
      assert.equal(error.code, 'TRANSPORT')
      assert.equal(error.failure.message, scenario.stage + '原请求状态待确认，可在关联请求中核对。（诊断码 UND_ERR_SOCKET）')
      assert.equal(error.failure.requestId, identity.requestId)
      return true
    })
    assert.equal(sends, 1)
    assert.equal(reads, 1)
    assert.equal(facts.firstOutputAt !== undefined, scenario.deltas.length > 0)
    if (!scenario.noAck) {
      assert.equal(failureReceipt.id, identity.requestId)
      assert.equal(failureReceipt.receivedTextStage, scenario.stage === partialReply ? 'PARTIAL_TEXT' : 'NO_TEXT')
      assert.equal(Number.isFinite(failureReceipt.firstTextAt), scenario.stage === partialReply)
    }
    assert.equal(facts.usageDurable, false)
  })
}


for (const outcome of ['429', 'account refusal', 'pre-send refusal', 'lost headers']) {
  test('platform Chat records only the actual proxy POST for an attempt: ' + outcome, async () => {
    const sessionId = 'tc092-main'
    const mainTurn = { sessionId, turn: 2, turnStartSeq: 4, stepStartSeq: 5 }
    const session = { memberId: randomUUID(), accessToken: 'synthetic-secret', platformBaseUrl: 'https://example.invalid' }
    const identity = { requestId: randomUUID(), authorizationIdempotencyKey: randomUUID(), usageIdempotencyKey: randomUUID() }
    const calls = []
    const states = new Map()
    const store = {
      load: async id => states.get(id),
      async save(state) {
        if (outcome === 'pre-send refusal') throw new Error('local store unavailable')
        states.set(state.requestId, structuredClone(state))
      },
    }
    const boundary = async (url, init) => {
      calls.push({ method: init.method, path: new URL(url).pathname })
      if (init.method === 'GET') return Response.json({ code: 'REQUEST_NOT_FOUND' }, { status: 404 })
      assert.equal(new Headers(init.headers).get('x-deepseek-harness-session-id'), identity.requestId)
      if (outcome === 'lost headers') throw socketFailure()
      return Response.json({ error: 'UNCLASSIFIED', message: 'private upstream text' }, { status: 429 })
    }
    const client = new MembershipClient({ callMode: 'platform_proxy', platformBaseUrl: session.platformBaseUrl,
      getSession: () => session, getAccessToken: () => session.accessToken, fetch: boundary, requestStore: store })
    let facts
    const adapter = createPlatformMembershipAdapter({}, {
      options: () => resolveAdapterOptions({ thinking: 'disabled' }),
      resolveUserId: () => 'test', prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
    }, {
      requirePlatformProxy: true, getRequestIdentity: () => identity, getMainTurn: () => mainTurn,
      client: { resolveDirectSession: () => session, assertDirectSession: bound => assert.equal(bound, session),
        accountState: async () => ({ key: { origin: outcome === 'account refusal' ? 'direct_key' : 'platform_proxy' } }) },
      proxyClient: new MembershipProxyClient(client, store, boundary), onAttemptFacts: value => { facts = value },
    })
    const options = { sessionId, model: 'deepseek-flash', maxTokens: 8, system: 'private system text',
      tools: [{ name: 'original_tool', description: 'private tool help', parameters: { type: 'object' } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'private user text' }] }] }
    const trace = { version: 1, sessionId, turn: mainTurn.turn, step: 1, attemptId: randomUUID(), canonicalPrefixLength: 0, transports: [] }
    const detach = attachRequestTrace(options, trace)
    try {
      await assert.rejects(Array.fromAsync(adapter.stream(options)), error => {
        if (outcome === '429') {
          assert.equal(error.code, 'PROXY_DISPATCH_UNKNOWN')
          assert.match(error.failure.message, /operation=proxy_dispatch;kind=http;http=429;media=json;stage=proxy_response;/)
        }
        return true
      })
      const posts = calls.filter(call => call.method === 'POST')
      assert.equal(posts.length, ['account refusal', 'pre-send refusal'].includes(outcome) ? 0 : 1)
      assert.equal(trace.transports.length, posts.length)
      const phases = getRequestMembershipPhases(options) ?? []
      if (!posts.length) {
        assert.equal(states.size, 0)
        assert.equal(phases.length, 0)
        return
      }
      assert.equal(posts[0].path, '/v1/harness/proxy/chat/completions')
      assert.equal(trace.transports[0].kind, 'membership-fetch')
      assert.equal(trace.transports[0].ordinal, 1)
      assert.equal(trace.transports[0].model, 'deepseek-v4-flash')
      assert.deepEqual(trace.transports[0].toolNames, ['original_tool'])
      assert.deepEqual(trace.transports[0].system, [{ text: '[system message omitted from proxy diagnostics]' }])
      const archive = Session.create(SessionId(sessionId))
      archive.append('turn/start', { turn: mainTurn.turn })
      const attempt = archive.append('assistant/attempt', { turn: trace.turn, step: trace.step, stream: [], requestTrace: trace })
      archive.append('request/phases', { sessionId, turn: trace.turn, step: trace.step, attemptId: trace.attemptId,
        attemptSeq: attempt.seq, membershipPhases: phases })
      assert.equal(trace.transports[0].response?.status, outcome === '429' ? 429 : undefined)
      assert.equal(trace.transports[0].response?.ok, outcome === '429' ? false : undefined)
      assert.ok(phases.some(event => event.requestId === identity.requestId && event.phase === 'provider_fetch'))
      assert.equal(facts.requestId, identity.requestId)
      assert.equal(facts.providerContacted, false)
      assert.equal(states.get(identity.requestId).lifecycle, 'unknown')
      assert.doesNotMatch(JSON.stringify({ trace, phases }), /synthetic-secret|private user text|private system text|private tool help|private upstream text/)
    } finally { detach() }
  })
}

// The proxy answers HTTP 500 with a code after the request was marked as sent. `recover` is the read of the original request.
function refusedDispatch({ code = 'PROXY_DISPATCH_UNKNOWN', marked = true, recover, caller } = {}) {
  const session = { platformBaseUrl: 'https://example.invalid', accessToken: 'test' }
  const seen = { sends: 0, reads: 0, facts: undefined }
  const adapter = createPlatformMembershipAdapter({}, {
    options: () => resolveAdapterOptions({ thinking: 'disabled' }),
    resolveUserId: () => 'test',
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  }, {
    requirePlatformProxy: true,
    client: {
      resolveDirectSession: () => session,
      accountState: async () => ({ key: { origin: 'platform_proxy' } }),
      assertDirectSession: (_session, signal) => signal?.throwIfAborted(),
    },
    proxyClient: {
      createChatFetch: (_context, identity, onProgress) => async () => {
        seen.sends++
        seen.requestId = identity.requestId
        if (marked) onProgress({ stage: 'sending' })
        throw new MembershipApiError(code, 500)
      },
      async recover(requestId) { seen.reads++; return recover(requestId) },
    },
    onAttemptFacts: value => { seen.facts = value },
  })
  const run = () => Array.fromAsync(adapter.stream({
    model: 'deepseek-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }], signal: caller?.signal,
  }))
  return { seen, run }
}
const settled = requestId => ({ requestId, readOnly: true, status: 'settled', settlementStatus: 'finalized' })

for (const scenario of [
  { name: 'settled and finalized', recover: settled, durable: true },
  { name: 'settled but not finalized', recover: requestId => ({ ...settled(requestId), settlementStatus: 'pending' }), durable: false },
  { name: 'another request', recover: () => settled('another-request'), durable: false },
  { name: 'not found', recover: () => { throw new MembershipApiError('REQUEST_NOT_FOUND', 404) }, durable: false },
  { name: 'read failed', recover: () => { throw new TypeError('lookup interrupted') }, durable: false },
]) {
  test(`a dispatch the proxy cannot confirm reads the original request once and sends nothing again: ${scenario.name}`, async () => {
    const { seen, run } = refusedDispatch({ recover: scenario.recover })
    let thrown
    await assert.rejects(run(), error => { thrown = error; return error instanceof MembershipApiError && error.code === 'PROXY_DISPATCH_UNKNOWN' && error.status === 500 })
    assert.deepEqual([seen.sends, seen.reads], [1, 1])
    // The failure the session records names the request that was sent.
    assert.equal(typeof seen.requestId, 'string')
    assert.deepEqual([thrown.failure.code, thrown.failure.requestId], ['PROXY_DISPATCH_UNKNOWN', seen.requestId])
    assert.deepEqual([seen.facts.code, seen.facts.sendingMarked, seen.facts.usageDurable], ['PROXY_DISPATCH_UNKNOWN', true, scenario.durable])
  })
}

test('another proxy failure, or a request that was not marked as sent, reads nothing', async () => {
  for (const options of [{ code: 'PROXY_API_FAILED' }, { marked: false }]) {
    const { seen, run } = refusedDispatch({ ...options, recover: settled })
    let thrown
    await assert.rejects(run(), error => { thrown = error; return error instanceof MembershipApiError && error.code === (options.code ?? 'PROXY_DISPATCH_UNKNOWN') })
    assert.deepEqual([seen.sends, seen.reads, seen.facts.usageDurable, thrown.failure.requestId], [1, 0, false, undefined])
  }
})

test('a caller that cancels during the read keeps the dispatch failure and adopts no settlement', async () => {
  const caller = new AbortController()
  const { seen, run } = refusedDispatch({ caller, recover: requestId => ({ requestId, readOnly: true, status: 'settled',
    get settlementStatus() { queueMicrotask(() => caller.abort()); return 'finalized' } }) })
  await assert.rejects(run(), error => error instanceof MembershipApiError && error.code === 'PROXY_DISPATCH_UNKNOWN')
  assert.deepEqual([caller.signal.aborted, seen.sends, seen.reads, seen.facts.usageDurable], [true, 1, 1, false])
})
