/**
 * 同号有界只读查询：间隔、Retry-After、离线暂停、冷开继承与失败分类（PRD 第 08 章）。
 *
 * Run: node --test packages/harness-membership/tests/interruption-query-plan.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyRecoveryFailure, applyRecoveryResult, cancelPlan, classifyRecoveryFailure,
  createInterruptionQueryPlan, isExhaustedPlan, isTerminalPlan, parseQueryPlan,
  parseRetryAfterMs, pauseOfflinePlan, queryJitterMs, READ_ONLY_QUERY_BUDGET,
  READ_ONLY_QUERY_DELAYS_MS, shouldQueryNow,
} from '../src/interruption-query.ts'

const requestId = '79c2f847-a646-486c-913b-736d2f03ee1b'
const memberId = 'member-5923'
const failedAt = 1_763_000_000_000

test('间隔从首次失败起算：2／5／15／30／60 秒', () => {
  let plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  const planned = []
  for (let index = 0; index < READ_ONLY_QUERY_BUDGET; index++) {
    planned.push(plan.nextAt - failedAt)
    plan = applyRecoveryFailure(plan, 'network', plan.nextAt)
  }
  assert.deepEqual(planned.map((value, index) => value - READ_ONLY_QUERY_DELAYS_MS[index]),
    planned.map(() => 0).map((_, index) => queryJitterMs(requestId, index)), '抖动只允许向后偏移')
  for (const [index, delay] of READ_ONLY_QUERY_DELAYS_MS.entries()) {
    assert.ok(planned[index] >= delay, '第 ' + index + ' 次不得早于 ' + delay + 'ms')
    assert.ok(planned[index] <= delay + 1500, '抖动不超过 1500ms')
  }
})

test('预算耗尽后停止查询并标记待核', () => {
  let plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  for (let index = 0; index < READ_ONLY_QUERY_BUDGET; index++) {
    plan = applyRecoveryFailure(plan, 'not_found', failedAt)
  }
  assert.equal(isExhaustedPlan(plan), true)
  assert.equal(plan.terminal, 'exhausted')
  assert.equal(plan.nextAt, null)
  assert.equal(shouldQueryNow(plan, failedAt + 10_000_000), false, '耗尽后不再发起查询')
})

test('Retry-After 只推迟查询，不改变预算', () => {
  const plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  const retryAt = failedAt + 30_000
  const next = applyRecoveryFailure(plan, 'network', failedAt, retryAt)
  assert.equal(next.nextAt, retryAt, '必须等到 Retry-After 之后')
  assert.equal(next.attempts, 1, '预算没有被消耗两次')
  assert.equal(next.retryAfterUntil, retryAt)
  assert.equal(parseRetryAfterMs({ get: () => '7' }, failedAt), 7000)
  assert.equal(parseRetryAfterMs({ get: () => null }, failedAt), undefined)
  assert.equal(parseRetryAfterMs({ get: () => 'not-a-date' }, failedAt), undefined)
})

test('离线暂停：不查询、不消耗预算，冷开可继续', () => {
  const plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  const paused = pauseOfflinePlan(plan)
  assert.equal(paused.paused, true)
  assert.equal(paused.nextAt, plan.nextAt, '到期时刻原样保留')
  assert.equal(paused.attempts, plan.attempts, '预算原样保留')
  assert.equal(shouldQueryNow(paused, failedAt + 10_000), false, '离线期间不查询')
})

test('冷开继承剩余预算：已用次数与到期时刻原样带回', () => {
  let plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  plan = applyRecoveryFailure(plan, 'network', failedAt)
  plan = applyRecoveryFailure(plan, 'timeout', failedAt)
  const restored = parseQueryPlan(JSON.parse(JSON.stringify(plan)))
  assert.ok(restored)
  assert.equal(restored.attempts, 2)
  assert.equal(restored.nextAt, plan.nextAt)
  assert.equal(restored.memberId, memberId)
  assert.equal(restored.failedAt, failedAt)
  assert.equal(isExhaustedPlan(restored), false, '剩余预算继续有效')
  const next = applyRecoveryFailure(restored, 'network', failedAt)
  assert.equal(next.attempts, 3)
})

test('冷开时错过的到期时刻立即可查，且不重发', () => {
  const plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  const restored = parseQueryPlan(JSON.parse(JSON.stringify(plan)))
  assert.equal(shouldQueryNow(restored, failedAt + 60_000), true, '错过窗口后立即可查')
  assert.equal(restored.attempts, 0, '只读查询不产生新的派发')
})

test('终态、停止后不再查询', () => {
  const plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  const settled = applyRecoveryResult(plan, 'settled', failedAt)
  assert.equal(settled.terminal, 'settled')
  assert.equal(settled.nextAt, null)
  assert.equal(isTerminalPlan(settled), true)
  assert.equal(shouldQueryNow(settled, failedAt + 10_000), false)
  const cancelled = cancelPlan(plan)
  assert.equal(cancelled.terminal, 'cancelled')
  assert.equal(shouldQueryNow(cancelled, failedAt + 10_000), false)
})

test('404／网络／未登录／超时／绑定冲突分别留痕', () => {
  assert.equal(classifyRecoveryFailure({ code: 'REQUEST_NOT_FOUND', status: 404 }), 'not_found')
  assert.equal(classifyRecoveryFailure({ status: 404 }), 'not_found')
  assert.equal(classifyRecoveryFailure({ name: 'TypeError', code: 'UND_ERR_SOCKET' }), 'network')
  assert.equal(classifyRecoveryFailure({ code: 'ECONNREFUSED' }), 'network')
  assert.equal(classifyRecoveryFailure({ code: 'MEMBERSHIP_LOGIN_REQUIRED', status: 401 }), 'not_authenticated')
  assert.equal(classifyRecoveryFailure({ status: 401 }), 'not_authenticated')
  assert.equal(classifyRecoveryFailure({ name: 'TimeoutError' }), 'timeout')
  assert.equal(classifyRecoveryFailure({ code: 'MEMBERSHIP_READ_TIMEOUT' }), 'timeout')
  assert.equal(classifyRecoveryFailure({ code: 'PROXY_RECOVERY_BINDING_INVALID' }), 'binding_conflict')
  assert.equal(classifyRecoveryFailure({ code: 'RESULT_FRAME_CONFLICT' }), 'binding_conflict')
  assert.equal(classifyRecoveryFailure(new Error('other')), 'unknown')
})

test('未决结果继续查原号，已结算即结束', () => {
  const plan = createInterruptionQueryPlan(requestId, memberId, failedAt)
  const pending = applyRecoveryResult(plan, 'pending', failedAt)
  assert.equal(pending.terminal, undefined)
  assert.equal(pending.attempts, 1)
  const settled = applyRecoveryResult(pending, 'settled', failedAt)
  assert.equal(settled.terminal, 'settled')
  assert.equal(settled.nextAt, null)
})

test('损坏的持久化记录一律作废，不恢复成可执行的计划', () => {
  assert.equal(parseQueryPlan(null), null)
  assert.equal(parseQueryPlan([]), null)
  assert.equal(parseQueryPlan({ requestId: '', memberId: 'm', failedAt: 0, attempts: 0, nextAt: null }), null)
  assert.equal(parseQueryPlan({ requestId: 'r', memberId: 'm', failedAt: 0, attempts: 99, nextAt: null }), null)
  assert.equal(parseQueryPlan({ requestId: 'r', memberId: 'm', failedAt: 0, attempts: 0, nextAt: null, terminal: 'weird' }), null)
  assert.equal(parseQueryPlan({ requestId: 'r', memberId: 'm', failedAt: 0, attempts: 0, nextAt: null, lastFailure: 'weird' }), null)
})
