/**
 * 「继续」先核原请求与业务操作（PRD 第 09 章、验收 T11）。
 *
 * 直接驱动实装的 app/agent-host/lib/same-task.mjs 决策函数：
 * - 费用／发布／归属范围必须与原请求完全一致才允许续办；
 * - 原请求换了就是另一个请求，不续办；换号不续办；原操作不在历史里不续办；
 * - 只读核对永不变成执行；
 * - 任务2 的成片已完成或后期仍在跑时，沿原单等／沿原单报，不重新生成。
 *
 * Run: node --test tests/migration/continuation-precheck.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { compareTask, decide, decideNewRequest } from '../../app/agent-host/lib/same-task.mjs'

const recorded = { owner: 'member-5923', request: 'seedance:261739d0e94c', source: 'task-2', lineage: ['op-original'] }

test('同一次请求的费用与发布范围：完全一致才允许续办', () => {
  for (const scope of ['money', 'posting', 'ownership']) {
    const same = decide({ scope, recorded, current: { ...recorded } })
    assert.equal(same.action, 'CONTINUE', scope + ' 范围内同一请求应可续办')
    assert.equal(same.reason, 'SAME_TASK')
  }
})

test('原请求被换过：不续办，也不当成新请求', () => {
  const changed = decide({ scope: 'local', recorded, current: { ...recorded, request: 'seedance:other' } })
  assert.equal(changed.action, 'REFUSE')
  assert.equal(changed.reason, 'ORIGINAL_REQUEST_CHANGED')
  assert.deepEqual([...changed.mismatches], ['request'])
  const asNew = decide({ scope: 'local', recorded, current: { ...recorded, request: 'seedance:other' }, intent: 'new' })
  assert.equal(asNew.action, 'NEW_TASK')
})

test('换号不续办', () => {
  const switched = decide({ scope: 'local', recorded, current: { ...recorded, owner: 'member-other' } })
  assert.equal(switched.action, 'REFUSE')
  assert.equal(switched.reason, 'OWNER_CHANGED')
})

test('原操作不在历史里：不续办', () => {
  const other = decide({ scope: 'local', recorded, current: { ...recorded, lineage: ['op-other'] } })
  assert.equal(other.action, 'REFUSE')
  assert.equal(other.reason, 'OPERATION_NOT_IN_HISTORY')
})

test('只读核对永远是只读，不会变成执行', () => {
  const read = decide({ scope: 'local', recorded, current: { ...recorded, request: 'seedance:other' }, intent: 'read' })
  assert.equal(read.action, 'READ')
  assert.equal(read.reason, 'READ_ONLY')
  const same = decide({ scope: 'money', recorded, current: { ...recorded }, intent: 'read' })
  assert.equal(same.action, 'READ')
  // 严格范围下原请求不同：连只读核对都先拒绝，绝不当作可执行。
  const strict = decide({ scope: 'money', recorded, current: { ...recorded, request: 'seedance:other' }, intent: 'read' })
  assert.notEqual(strict.action, 'CONTINUE')
  assert.equal(strict.action, 'REFUSE')
})

test('严格范围下任何差异都拒绝续办', () => {
  const drift = decide({ scope: 'money', recorded, current: { ...recorded, extra: 'changed' } })
  assert.equal(drift.action, 'REFUSE')
  assert.equal(drift.reason, 'STRICT_SCOPE_CHANGED')
})

test('任务2：成片已完成时沿原单报已有结果，不重新生成', () => {
  const done = decideNewRequest({ status: 'DONE', data: { video: { id: 'seedance:261739d0e94c' } } })
  assert.equal(done, 'REPORT_EXISTING')
})

test('任务2：后期仍在跑时等原单，不另起生成', () => {
  assert.equal(decideNewRequest({ status: 'RUNNING', data: { jobPath: 'prep-c81aa787-5cdc-4dd0-97f3-7aedd9165501' } }), 'WAIT_ORIGINAL')
  assert.equal(decideNewRequest({ status: 'NEEDS_ATTENTION' }), 'WAIT_ORIGINAL')
})

test('任务2：要发布是新的业务操作，必须另取授权', () => {
  assert.equal(decideNewRequest({ status: 'DONE', data: { video: { id: 'seedance:261739d0e94c' } } }, { platformsRequested: true }), 'NEW_TASK')
})

test('compareTask 只把身份事实算作不匹配', () => {
  const cmp = compareTask(recorded, { ...recorded })
  assert.equal(cmp.same, true)
  assert.deepEqual([...cmp.mismatches], [])
})
