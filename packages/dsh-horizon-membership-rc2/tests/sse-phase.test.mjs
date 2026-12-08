/**
 * 服务端 → 客户端 SSE 阶段契约（horizon-adapter-v1.1）的客户端解释。
 *
 * 权威契约：/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/mm-build110-live-coordination/RETURN-INBOX/server-sse-phase-contract.md
 *
 * Run: node --test packages/dsh-horizon-membership-rc2/tests/sse-phase.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyPhaseComment, parsePhaseComment, resolveHeaderPhase, SERVER_PHASES } from '../src/sse-phase.ts'

test('只识别契约里的阶段；未知帧与心跳走兼容投影', () => {
  assert.equal(parsePhaseComment('huizuo-keepalive'), undefined)
  assert.equal(parsePhaseComment('huizuo-phase unknown_phase'), undefined)
  assert.equal(parsePhaseComment('huizuo-phase'), undefined)
  assert.equal(parsePhaseComment('data: {}'), undefined)
  assert.equal(parsePhaseComment(42), undefined)
  assert.equal(parsePhaseComment(null), undefined)
  for (const name of SERVER_PHASES) {
    assert.equal(parsePhaseComment('huizuo-phase ' + name)?.name, name)
  }
})

test('阶段注释不携带任何输出语义', () => {
  const comment = parsePhaseComment('huizuo-phase first_text')
  assert.deepEqual(Object.keys(comment).sort(), ['name'])
  assert.equal('firstOutput' in comment, false)
  assert.equal('firstText' in comment, false)
  assert.equal('usage' in comment, false)
})

test('只有 upstream_headers 注释带上游状态', () => {
  assert.equal(parsePhaseComment('huizuo-phase upstream_headers status=503')?.status, 503)
  assert.equal(parsePhaseComment('huizuo-phase server_authorized requestId=original-id')?.status, undefined)
  assert.equal(parsePhaseComment('huizuo-phase upstream_headers status=abc')?.status, undefined)
})

test('提前 200 只记 server_authorized；旧服务端没有该头时它的 200 就是上游响应', () => {
  assert.equal(resolveHeaderPhase('server_authorized'), 'server_authorized')
  assert.equal(resolveHeaderPhase(null), 'response_headers')
  assert.equal(resolveHeaderPhase('something-else'), 'response_headers')
})

test('旧服务端下不得误读提前 200：server_authorized 注释撤回被当成上游的下游 200', () => {
  const legacy = { stage: 'response_headers', upstreamStatus: 200, upstreamProven: false }
  const comment = parsePhaseComment('huizuo-phase server_authorized')
  const next = applyPhaseComment(legacy, comment)
  assert.equal(next.stage, 'server_authorized', '提前 200 不得记成上游响应头')
  assert.equal(next.upstreamStatus, undefined, '下游 200 不得当成上游状态')
})

test('上游状态被 upstream_headers 证明后不再被撤回', () => {
  const proven = { stage: 'response_headers', upstreamStatus: 503, upstreamProven: true }
  const next = applyPhaseComment(proven, parsePhaseComment('huizuo-phase server_authorized'))
  assert.equal(next.stage, 'response_headers')
  assert.equal(next.upstreamStatus, 503)
})

test('已验回执与首输出比「已受理」更强，不得被降级', () => {
  const acknowledged = { stage: 'acknowledged', upstreamStatus: undefined, upstreamProven: false }
  const next = applyPhaseComment(acknowledged, parsePhaseComment('huizuo-phase server_authorized'))
  assert.equal(next.stage, 'acknowledged')
  const firstOutput = { stage: 'first_output', upstreamStatus: undefined, upstreamProven: false }
  assert.equal(applyPhaseComment(firstOutput, parsePhaseComment('huizuo-phase server_authorized')).stage, 'first_output')
})

test('upstream_headers 注释记录上游状态并证明它', () => {
  const next = applyPhaseComment({ stage: 'server_authorized', upstreamStatus: undefined, upstreamProven: false },
    parsePhaseComment('huizuo-phase upstream_headers status=200'))
  assert.equal(next.stage, 'response_headers')
  assert.equal(next.upstreamStatus, 200)
  assert.equal(next.upstreamProven, true)
})

test('first_reasoning／first_text／usage_persisted／settled 不改变阶段', () => {
  const state = { stage: 'response_headers', upstreamStatus: 200, upstreamProven: true }
  for (const name of ['first_reasoning', 'first_text', 'usage_persisted', 'settled']) {
    assert.equal(applyPhaseComment(state, parsePhaseComment('huizuo-phase ' + name)), state)
  }
})
