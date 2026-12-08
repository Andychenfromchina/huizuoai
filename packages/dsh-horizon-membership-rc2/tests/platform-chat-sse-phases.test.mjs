/**
 * 客户端 SSE 阶段契约适配（服务端 horizon-adapter-v1.1）。
 * 权威契约：/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/mm-build110-live-coordination/RETURN-INBOX/server-sse-phase-contract.md
 * Run: node --test tests/platform-chat-sse-phases.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPlatformMembershipAdapter } from '../dist/platform-proxy-chat.js'
import { resolveAdapterOptions } from '../dist/chat-completions/index.js'

const session = { platformBaseUrl: 'https://example.invalid', accessToken: 'test' }
const identity = { requestId: 'original-id', authorizationIdempotencyKey: 'a', usageIdempotencyKey: 'u' }
const messages = [{ role: 'user', content: [{ type: 'text', text: 'test' }] }]

function arrange({ frames }) {
  let sends = 0, reads = 0, facts, failureReceipt, recoveredId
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
      createChatFetch: (_context, _identity, onProgress) => async () => {
        sends++
        for (const stage of ['sending', 'server_authorized', 'dispatched']) onProgress({ stage, status: 200 })
        return new Response(new ReadableStream({ start(controller) {
          const encoder = new TextEncoder()
          for (const frame of frames) controller.enqueue(encoder.encode(frame))
          controller.close()
        } }), { headers: { 'content-type': 'text/event-stream' } })
      },
      async recordChatStreamFailure(id, observation) { failureReceipt = { id, ...observation } },
      async recover(id) {
        reads++
        recoveredId = id
        return { requestId: id, readOnly: true, status: 'settled', settlementStatus: 'finalized' }
      },
    },
  })
  return { adapter, counts: () => ({ sends, reads }), facts: () => facts, failure: () => failureReceipt, recoveredId: () => recoveredId }
}

const data = payload => 'data: ' + JSON.stringify(payload) + '\n\n'
const comment = text => ': ' + text + '\n\n'
const inband = (error) => 'event: error\ndata: ' + JSON.stringify({ error }) + '\n\n'
const upstreamFailure = { code: 'UPSTREAM_FORBIDDEN', requestId: 'original-id', attemptId: 'a', routeId: 'r', httpStatus: 403, causeCode: 'QUOTA', outcome: 'unknown' }

test('注释心跳与阶段注释不计入 firstOutput／firstText／usage／完成', async () => {
  const run = arrange({ frames: [
    comment('huizuo-keepalive'),
    comment('huizuo-phase server_authorized requestId=original-id'),
    comment('huizuo-phase upstream_headers status=200'),
    comment('huizuo-keepalive'),
    comment('huizuo-phase first_reasoning'),
    comment('huizuo-keepalive'),
    inband(upstreamFailure),
  ] })
  await assert.rejects(Array.fromAsync(run.adapter.stream({ model: 'deepseek-flash', messages })))
  const facts = run.facts()
  assert.equal(facts.firstOutputAt, undefined, '注释不得触发 firstOutput')
  assert.equal(facts.firstTextAt, undefined, '注释不得触发 firstText')
  assert.equal(facts.usageObserved, false, '注释不得触发 usage')
  assert.equal(run.failure()?.receivedTextStage, 'NO_TEXT')
})

test('提前 200 只是 server_authorized：上游真实状态只来自 upstream_headers 注释', async () => {
  const run = arrange({ frames: [
    comment('huizuo-phase server_authorized requestId=original-id'),
    comment('huizuo-phase upstream_headers status=503'),
    data({ choices: [{ delta: { content: 'visible' } }] }),
    data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    'data: [DONE]\n\n',
  ] })
  await Array.fromAsync(run.adapter.stream({ model: 'deepseek-flash', messages }))
  const facts = run.facts()
  assert.equal(facts.responseStatus, 503, '下游提前 200 不得被当成上游状态')
  assert.deepEqual(facts.phases.map(phase => phase.name), ['server_authorized', 'upstream_headers'])
  assert.equal(facts.phases[0].status, undefined, 'server_authorized 不携带上游状态')
  assert.equal(facts.phases[1].status, 503)
})

test('六个阶段按固定顺序分别记录', async () => {
  const run = arrange({ frames: [
    comment('huizuo-phase server_authorized requestId=original-id'),
    comment('huizuo-phase upstream_headers status=200'),
    comment('huizuo-keepalive'),
    data({ choices: [{ delta: { reasoning_content: 'think' } }] }),
    comment('huizuo-phase first_reasoning'),
    data({ choices: [{ delta: { content: 'visible' } }] }),
    comment('huizuo-phase first_text'),
    comment('huizuo-phase usage_persisted'),
    data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    comment('huizuo-phase settled'),
    'data: [DONE]\n\n',
  ] })
  await Array.fromAsync(run.adapter.stream({ model: 'deepseek-flash', messages }))
  const facts = run.facts()
  assert.deepEqual(facts.phases.map(phase => phase.name),
    ['server_authorized', 'upstream_headers', 'first_reasoning', 'first_text', 'usage_persisted', 'settled'])
  assert.equal(facts.usageDurable, true)
})

test('只有 reasoning 时保持 NO_TEXT，不得写成 PARTIAL_TEXT', async () => {
  const run = arrange({ frames: [
    comment('huizuo-phase upstream_headers status=200'),
    data({ choices: [{ delta: { reasoning_content: 'think' } }] }),
    comment('huizuo-phase first_reasoning'),
    comment('huizuo-keepalive'),
    inband(upstreamFailure),
  ] })
  await assert.rejects(Array.fromAsync(run.adapter.stream({ model: 'deepseek-flash', messages })))
  const facts = run.facts()
  assert.notEqual(facts.firstOutputAt, undefined, 'reasoning 可触发 firstOutput')
  assert.equal(facts.firstTextAt, undefined, 'reasoning 不得触发 firstText')
  assert.equal(run.failure()?.receivedTextStage, 'NO_TEXT')
})

test('带内 event: error 不是模型内容：按原 requestId 只读 recover，且不重发', async () => {
  const run = arrange({ frames: [
    comment('huizuo-phase server_authorized requestId=original-id'),
    comment('huizuo-phase upstream_headers status=403'),
    inband(upstreamFailure),
  ] })
  await assert.rejects(Array.fromAsync(run.adapter.stream({ model: 'deepseek-flash', messages })), error => {
    assert.equal(error.code, 'UPSTREAM_INBAND_ERROR', '带内错误不得被吞成 STREAM_CLOSED 或通用失败')
    return true
  })
  assert.deepEqual(run.counts(), { sends: 1, reads: 1 }, '只发一次、只读一次：禁止自动重发')
  assert.equal(run.recoveredId(), identity.requestId, '必须按原 requestId 只读 recover')
  assert.equal(run.failure()?.receivedTextStage, 'NO_TEXT')
})
