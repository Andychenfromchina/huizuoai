/**
 * 中断卡片的真实费用、NO_TEXT 与正文不可恢复（PRD 第 08／10 章，执行说明一.3）。
 *
 * Run: node --test packages/dsh-horizon-membership-rc2/tests/interruption-summary.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { describeContentAvailability, summarizeInterruption } from '../src/interruption-summary.ts'

/** 79c2f847：已结 ¥0.1086794，旧 GET 无法还原正文。 */
const settled79c2 = {
  requestId: '79c2f847-a646-486c-913b-736d2f03ee1b',
  settlement: 'settled', chargedCny: '0.1086794',
  usageEventId: '5e6de49a-7cfa-4d80-9208-02308a912eb5',
  outputSeen: true, textSeen: false, acknowledged: true,
  causeCode: 'ETIMEDOUT',
}
const notRetained = { kind: 'unavailable', reason: 'not_retained' }

test('79c2f847：主卡展示真实费用、NO_TEXT 与交付失败', () => {
  const summary = summarizeInterruption(settled79c2, notRetained)
  assert.equal(summary.fee.kind, 'settled')
  assert.equal(summary.fee.cny, '0.1086794', '必须是精确金额')
  assert.equal(summary.fee.usageEventId, '5e6de49a-7cfa-4d80-9208-02308a912eb5')
  assert.equal(summary.text, 'NO_TEXT')
  assert.match(summary.message, /¥0\.1086794/)
  assert.match(summary.message, /本机未收到正文/)
  assert.match(summary.message, /查单记录无法还原内容/)
})

test('79c2f847：不得写「费用未知」或「正文已找回」', () => {
  const summary = summarizeInterruption(settled79c2, notRetained)
  assert.doesNotMatch(summary.message, /费用未知/)
  assert.doesNotMatch(summary.message, /正文已找回/)
  assert.doesNotMatch(summary.message, /正文不可恢复/, '正文不可恢复由结算文案独立说明，不重复堆叠')
})

test('查无原号或查询未决时显示待核，绝不填零', () => {
  const notFound = summarizeInterruption({ settlement: 'not_found' }, notRetained)
  assert.equal(notFound.fee.kind, 'pending')
  assert.match(notFound.message, /暂未查到原请求/)
  assert.doesNotMatch(notFound.message, /¥0/)
  const unknown = summarizeInterruption({ settlement: 'unknown' }, notRetained)
  assert.equal(unknown.fee.kind, 'pending')
  assert.match(unknown.message, /原请求状态待确认/)
  assert.doesNotMatch(unknown.message, /费用未知/)
})

test('只收到推理时保持 NO_TEXT，不得写成 PARTIAL_TEXT', () => {
  const summary = summarizeInterruption({ settlement: 'unknown', outputSeen: true, textSeen: false, acknowledged: true }, notRetained)
  assert.equal(summary.text, 'NO_TEXT')
  assert.match(summary.message, /连接已中断，尚未收到回复正文。/)
})

test('已收到可见正文时才是 PARTIAL_TEXT', () => {
  const summary = summarizeInterruption({ settlement: 'unknown', outputSeen: true, textSeen: true }, notRetained)
  assert.equal(summary.text, 'PARTIAL_TEXT')
  assert.match(summary.message, /已收到部分回复，后续内容中断。/)
})

test('正文缺失必须明确不可恢复', () => {
  assert.match(describeContentAvailability({ kind: 'unavailable', reason: 'not_retained' }), /正文不可恢复/)
  assert.match(describeContentAvailability({ kind: 'unavailable', reason: 'expired' }), /正文不可恢复/)
  assert.match(describeContentAvailability({ kind: 'unavailable', reason: 'conflict' }), /正文不可恢复/)
  assert.match(describeContentAvailability({ kind: 'unavailable', reason: 'gap' }), /正文不可恢复/)
  for (const reason of ['not_retained', 'expired', 'conflict', 'gap', 'no_result_store']) {
    assert.doesNotMatch(describeContentAvailability({ kind: 'unavailable', reason }), /正文已找回/)
  }
})

test('新请求的结果恢复：附恢复时间与来源', () => {
  const summary = summarizeInterruption({ settlement: 'settled', chargedCny: '0.01', outputSeen: true, textSeen: false },
    { kind: 'recovered', recoveredAt: '2026-12-05T14:00:00+08:00', source: 'result_store' })
  assert.match(summary.message, /已按原号取回正文/)
  assert.match(summary.message, /2026-12-05T14:00:00\+08:00/)
  assert.match(summary.message, /结果留存/)
})

test('留存到期或结果冲突时不得声称已找回正文', () => {
  const expired = summarizeInterruption({ settlement: 'settled', chargedCny: '0.01' },
    { kind: 'unavailable', reason: 'expired' })
  assert.match(expired.message, /正文不可恢复/)
  assert.doesNotMatch(expired.message, /正文已找回/)
  const conflict = summarizeInterruption({ settlement: 'settled', chargedCny: '0.01' },
    { kind: 'unavailable', reason: 'conflict' })
  assert.match(conflict.message, /结果帧冲突/)
  assert.doesNotMatch(conflict.message, /正文已找回/)
})
