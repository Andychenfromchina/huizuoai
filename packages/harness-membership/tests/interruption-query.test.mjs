/**
 * 有界只读查询调度：合并并发、按计划推进、离线暂停、冷开继承（PRD 第 08 章）。
 *
 * Run: node --test packages/harness-membership/tests/interruption-query.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundedInterruptionQuery, classifyObservation } from '../src/interruption-query.ts'

const requestId = '79c2f847-a646-486c-913b-736d2f03ee1b'
const memberId = 'member-5923'

/** 可控时钟：到点才触发定时器。 */
function fakeClock(start = 1_000) {
  let now = start
  let id = 0
  const timers = new Map()
  return {
    clock: {
      now: () => now,
      setTimer: (at, run) => { const key = ++id; timers.set(key, { at, run }); return () => { timers.delete(key) } },
    },
    advance: async (ms) => {
      now += ms
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= now)
      for (const [key, timer] of due) { timers.delete(key); timer.run() }
      await new Promise((resolve) => setImmediate(resolve))
    },
    pending: () => timers.size,
  }
}

test('服务端事实映射到推进方式', () => {
  assert.equal(classifyObservation({ status: 'settled', settlementStatus: 'finalized' }), 'settled')
  assert.equal(classifyObservation({ status: 'expired', settlementStatus: 'not_started' }), 'terminal')
  assert.equal(classifyObservation({ status: 'cancelled', settlementStatus: 'not_started' }), 'terminal')
  assert.equal(classifyObservation({ status: 'unknown', settlementStatus: 'unknown' }), 'pending')
  assert.equal(classifyObservation({ status: 'settled', settlementStatus: 'pending' }), 'pending')
})

test('并发启动只读一次；查询永远不发新请求', async () => {
  const time = fakeClock()
  let reads = 0
  const scheduler = new BoundedInterruptionQuery(async () => { reads++; return { status: 'unknown', settlementStatus: 'unknown' } }, time.clock)
  const failedAt = time.clock.now()
  // 首次只读查询在失败之后（2 秒起算，抖动最多 1.5 秒）。
  await time.advance(3600)
  const [a, b] = await Promise.all([
    scheduler.start(memberId, requestId, failedAt),
    scheduler.start(memberId, requestId, failedAt),
  ])
  assert.equal(reads, 1, '同一会员的同一原号只查一次')
  assert.equal(a.plan.requestId, requestId)
  assert.equal(b.plan.attempts, 1)
})

test('未到期不查询；到期后按计划推进并留下失败分类', async () => {
  const time = fakeClock()
  let reads = 0
  const scheduler = new BoundedInterruptionQuery(async () => {
    reads++
    throw Object.assign(new Error('offline'), { code: 'UND_ERR_SOCKET' })
  }, time.clock)
  const failedAt = time.clock.now()
  const plan = scheduler.plan(memberId, requestId, failedAt)
  assert.ok(plan.nextAt > failedAt, '首次查询在失败之后')
  const early = await scheduler.runOnce(memberId, requestId, failedAt)
  assert.equal(reads, 0, '未到期不查询')
  assert.equal(early.plan.attempts, 0)
  await time.advance(plan.nextAt - failedAt)
  const due = await scheduler.runOnce(memberId, requestId, failedAt)
  assert.equal(reads, 1)
  assert.equal(due.failure, 'network', '失败分类分别留痕')
  assert.equal(scheduler.current(memberId, requestId)?.lastFailure, 'network')
  assert.equal(scheduler.current(memberId, requestId)?.attempts, 1)
})

test('已结算即结束当前查询，不再读原号', async () => {
  const time = fakeClock()
  let reads = 0
  const scheduler = new BoundedInterruptionQuery(async () => {
    reads++
    return { status: 'settled', settlementStatus: 'finalized', chargedCny: '0.1086794', eventId: 'usage-1' }
  }, time.clock)
  const failedAt = time.clock.now()
  const plan = scheduler.plan(memberId, requestId, failedAt)
  await time.advance(plan.nextAt - failedAt + 1)
  const run = await scheduler.runOnce(memberId, requestId, failedAt)
  assert.equal(run.plan.terminal, 'settled')
  assert.equal(run.plan.nextAt, null)
  assert.equal(run.observation?.chargedCny, '0.1086794')
  await time.advance(120_000)
  assert.equal(reads, 1, '已结算后不再查询')
})

test('离线暂停保留预算与到期时刻；冷开后继续', async () => {
  const time = fakeClock()
  let reads = 0
  const persisted = []
  const scheduler = new BoundedInterruptionQuery(async () => {
    reads++
    return { status: 'unknown', settlementStatus: 'unknown' }
  }, time.clock, async (plan) => { persisted.push(plan) })
  const failedAt = time.clock.now()
  const plan = scheduler.plan(memberId, requestId, failedAt)
  await time.advance(plan.nextAt - failedAt + 1)
  await scheduler.runOnce(memberId, requestId, failedAt)
  assert.equal(reads, 1)
  const paused = scheduler.pause(memberId, requestId)
  assert.equal(paused?.paused, true)
  assert.equal(paused?.attempts, 1, '预算保留')
  assert.equal(time.pending(), 0, '暂停后不再排定时器')
  await time.advance(120_000)
  assert.equal(reads, 1, '离线期间不查询')
  // 冷开：另一个实例从持久化记录继承剩余预算。
  const cold = new BoundedInterruptionQuery(async () => { reads++; return { status: 'unknown', settlementStatus: 'unknown' } }, time.clock)
  const inherited = cold.plan(memberId, requestId, failedAt, persisted[0])
  assert.equal(inherited.attempts, 1, '剩余预算继承')
  assert.equal(inherited.nextAt, paused?.nextAt, '到期时刻继承')
})

test('停止后结束当前查询', async () => {
  const time = fakeClock()
  const scheduler = new BoundedInterruptionQuery(async () => ({ status: 'unknown', settlementStatus: 'unknown' }), time.clock)
  const failedAt = time.clock.now()
  scheduler.plan(memberId, requestId, failedAt)
  const cancelled = scheduler.cancel(memberId, requestId)
  assert.equal(cancelled?.terminal, 'cancelled')
  await time.advance(120_000)
  assert.equal(scheduler.current(memberId, requestId)?.terminal, 'cancelled')
})

test('切换会员不复用另一个会员的计划', async () => {
  const time = fakeClock()
  const scheduler = new BoundedInterruptionQuery(async () => ({ status: 'unknown', settlementStatus: 'unknown' }), time.clock)
  const failedAt = time.clock.now()
  const first = scheduler.plan(memberId, requestId, failedAt)
  const other = scheduler.plan('member-other', requestId, failedAt)
  assert.notEqual(first, other)
  assert.equal(other.attempts, 0)
})
