/**
 * 错误卡与关联请求的精确定位（PRD 第 10 章、验收 T08）。
 *
 * 固件：tests/fixtures/default-selection.json，取自取证目录的 default-selection.json
 * （SHA-256 019fc628…），含八次中断逐单的真实候选顺序与旧默认选中项。
 *
 * Run: node --test packages/client/ui-membership/tests/turn-request-focus.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  isStaleIdentity, normalizeTurnFocus, resolveFocusedRequest, resolveTurnSelection,
} from '../src/client/turn-request-focus.ts'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/default-selection.json', import.meta.url), 'utf8'))
const identityRevision = 7

/** 用固件的一行构造错误卡带来的定位凭据。 */
function focusOf(row) {
  return normalizeTurnFocus({
    requestId: row.failingRequestId, sessionId: row.query.sessionId,
    turnStartSeq: row.query.turnStartSeq, stepSeq: row.stepSeq, identityRevision,
  })
}

test('八次中断逐单：带定位凭据时 8/8 首开选中故障原号', () => {
  const results = fixture.rows.map((row) => {
    const focus = focusOf(row)
    assert.ok(focus, '定位凭据必须可用')
    const selection = resolveTurnSelection({ candidates: row.candidates, focus, explicit: true })
    return { row, selection }
  })
  for (const { row, selection } of results) {
    assert.equal(selection.source, 'focus', '任务' + row.task + '/第' + row.turn + '轮必须按定位凭据选中')
    assert.equal(selection.requestId, row.failingRequestId,
      '任务' + row.task + '/第' + row.turn + '轮必须选中 ' + row.failingRequestId + '，不得选中别笔')
  }
  assert.equal(results.length, 8)
})

test('旧默认选择只中 4/8：相邻步已结算请求不得默认展示', () => {
  const legacyHits = fixture.rows.filter((row) => row.legacyMatched).length
  assert.equal(legacyHits, 4, '取证记录的错误选中数')
  assert.equal(fixture.recordedMismatch, 4)
  for (const row of fixture.rows) {
    assert.equal(row.candidates[0].requestId, row.legacySelectedRequestId,
      '旧默认取候选里的第一笔；新逻辑不得再依赖它')
  }
  const wrong = fixture.rows.filter((row) => row.candidates[0].requestId !== row.failingRequestId)
  assert.equal(wrong.length, 4)
})

test('没有定位凭据且候选多义时不默认选中：禁止默认展示别笔费用', () => {
  const row = fixture.rows.find((candidate) => candidate.candidates.length > 3)
  const selection = resolveTurnSelection({ candidates: row.candidates, focus: null })
  assert.equal(selection.requestId, null, '多义时不选任何一笔')
  assert.equal(selection.source, 'none')
  assert.ok(selection.candidates.length > 1, '候选必须列出供手选')
})

test('唯一可证的一笔仍可默认选中', () => {
  const row = fixture.rows.find((candidate) => candidate.candidates.length === 1)
  const selection = resolveTurnSelection({ candidates: row.candidates, focus: null })
  assert.equal(selection.source, 'unique')
  assert.equal(selection.requestId, row.failingRequestId)
})

test('刷新保留明确手选，再点错误卡回到故障号', () => {
  const row = fixture.rows.find((candidate) => candidate.candidates.length > 3)
  const focus = focusOf(row)
  const manual = row.candidates[1].requestId
  const refreshed = resolveTurnSelection({ candidates: row.candidates, focus,
    previous: { requestId: manual, source: 'manual' } })
  assert.equal(refreshed.source, 'manual', '刷新保留手选')
  assert.equal(refreshed.requestId, manual)
  const reopened = resolveTurnSelection({ candidates: row.candidates, focus, explicit: true,
    previous: { requestId: manual, source: 'manual' } })
  assert.equal(reopened.source, 'focus', '再点错误卡回到故障号')
  assert.equal(reopened.requestId, row.failingRequestId)
})

test('定位的原号不在关联列表时不落到别笔', () => {
  const row = fixture.rows.find((candidate) => candidate.candidates.length > 3)
  const focus = normalizeTurnFocus({ requestId: '00000000-0000-4000-8000-000000000000',
    sessionId: row.query.sessionId, turnStartSeq: row.query.turnStartSeq, identityRevision })
  const selection = resolveTurnSelection({ candidates: row.candidates, focus, explicit: true })
  assert.equal(selection.requestId, null)
  assert.equal(selection.source, 'none')
  const resolution = resolveFocusedRequest(row.candidates, focus)
  assert.equal(resolution.kind, 'missing')
})

test('原号在列但尝试号已变时不展示这一笔的费用', () => {
  const row = fixture.rows.find((candidate) => candidate.candidates.length > 3)
  const candidates = row.candidates.map((candidate) => candidate.requestId === row.failingRequestId
    ? { ...candidate, proxyEvidence: { attemptId: 'att-original' } } : candidate)
  const focus = normalizeTurnFocus({ requestId: row.failingRequestId, attemptId: 'att-replaced',
    sessionId: row.query.sessionId, turnStartSeq: row.query.turnStartSeq, identityRevision })
  const resolution = resolveFocusedRequest(candidates, focus)
  assert.equal(resolution.kind, 'mismatch')
  const selection = resolveTurnSelection({ candidates, focus, explicit: true })
  assert.equal(selection.requestId, null)
})

test('定位凭据不可信时整体作废，不部分采信', () => {
  const id = fixture.rows[0].failingRequestId
  assert.equal(normalizeTurnFocus(null), null)
  assert.equal(normalizeTurnFocus([]), null)
  assert.equal(normalizeTurnFocus({ requestId: 'not-a-uuid', sessionId: 's', turnStartSeq: 1, identityRevision: 1 }), null)
  assert.equal(normalizeTurnFocus({ requestId: id, sessionId: '', turnStartSeq: 1, identityRevision: 1 }), null)
  assert.equal(normalizeTurnFocus({ requestId: id, sessionId: 's', turnStartSeq: -1, identityRevision: 1 }), null)
  assert.equal(normalizeTurnFocus({ requestId: id, sessionId: 's', turnStartSeq: 1, identityRevision: -1 }), null)
  assert.equal(normalizeTurnFocus({ requestId: id, sessionId: 's', turnStartSeq: 1, identityRevision: 1, stepSeq: 1.5 }), null)
})

test('切号或修订前进后，迟到的旧回复不得覆盖', () => {
  const expected = { memberId: 'member-a', revision: 7 }
  assert.equal(isStaleIdentity({ memberId: 'member-a', revision: 8 }, expected), true, '更高修订让旧回复过期')
  assert.equal(isStaleIdentity({ memberId: 'member-b', revision: 7 }, expected), true, '换号让旧回复过期')
  assert.equal(isStaleIdentity({ memberId: 'member-a', revision: 7 }, expected), false)
})
