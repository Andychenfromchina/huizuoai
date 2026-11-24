/**
 * Regenerate the golden member-ledger fixtures (fourth batch, billing 9 classes).
 * All payloads are synthetic; no real member data, credentials, provider, or network.
 * Every wire payload is fed through the real R71 member-ledger read path of this
 * repository (createMemberReadonlyReader / createRequestLedgerReadonlyReader over a
 * synthetic in-memory read closure), and the pinned expectations are the actual parsed
 * output of that real reader. A fixture is written only after hand-written class
 * invariants (direction-from-sign, bucket decomposition, unknown-never-zero, ...) hold
 * on the real parsed output, so a contract drift fails generation instead of silently
 * re-pinning.
 *
 * Runs directly in the candidate tree (stage2-r55 layout: packages/harness-membership):
 * node tests/migration/golden/billing/generate.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const {
  MEMBER_LEDGER_CONTRACT_VERSION,
  createMemberReadonlyReader,
  createRequestLedgerReadonlyReader,
} = await import('../../../../packages/harness-membership/dist/ledger.js')

const MEMBER = 'golden-member'
const VER = MEMBER_LEDGER_CONTRACT_VERSION
assert.equal(VER, '2026-09-23.member-ledger.1', 'fixture batch pins the R71 member-ledger contract version')

const U = (n) => `aa${String(n).padStart(6, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`
const T = (mm, ss = 0) => `2026-10-21T02:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.000Z`
const T_PRE = (ss) => `2026-10-21T01:59:${String(ss).padStart(2, '0')}.000Z`
const H = (ch) => ch.repeat(64)

// Explicit window keeps normalization deterministic (the default window is wall-clock based).
const QUERY = Object.freeze({ from: '2026-10-01', to: '2026-10-31', limit: 20 })
const PAGE_PATH = '/v1/ledger?view=page&type=all&status=all&limit=20&from=2026-10-01&to=2026-10-31'

/** Synthetic read closure over the wired responses; pins the normalized request paths. */
function serve(wire) {
  return async (path) => {
    if (path.startsWith('/v1/ledger/')) {
      const id = decodeURIComponent(path.slice('/v1/ledger/'.length))
      const detail = wire.details?.[id]
      assert.ok(detail, `no wired detail for ${id}`)
      return structuredClone(detail)
    }
    if (path.startsWith('/v1/ledger?')) {
      assert.equal(path, PAGE_PATH, 'member query must normalize to the pinned path')
      assert.ok(wire.page, 'no wired page')
      return structuredClone(wire.page)
    }
    if (path === '/v1/harness/notifications') {
      assert.ok(wire.notifications, 'no wired notifications')
      return structuredClone(wire.notifications)
    }
    throw new Error('UNEXPECTED_READ_PATH ' + path)
  }
}

/** Synthetic read closure for the exact-request reader; pins requestId + limit in the path. */
function serveRequest(wire, requestId) {
  return async (path) => {
    assert.equal(path, `/v1/ledger?requestId=${requestId}&limit=20`, 'exact-request query must pin requestId and limit')
    return structuredClone(wire.requestPage)
  }
}

const memberReader = (wire) => createMemberReadonlyReader(MEMBER, QUERY, serve(wire))
const requestReader = (wire, requestId) => createRequestLedgerReadonlyReader(MEMBER, requestId, { limit: 20 }, serveRequest(wire, requestId))

// --- Wire builders -----------------------------------------------------------

const item = (over = {}) => ({
  id: U(1), type: 'realtime_debit', kind: 'model_usage', description: 'golden synthetic row',
  amountCny: '-0.006', direction: 'debit', balanceAfterCny: '9.994', balanceAfterSource: 'recorded',
  status: 'completed', occurredAt: T(0), timezone: 'Asia/Shanghai',
  referenceNo: 'golden-ref-1', authorizationId: U(101), requestId: U(201), usageEventId: U(301),
  parentTaskId: null, parentTaskSource: 'not_recorded', associationStatus: 'matched',
  settlementStatus: 'finalized', chargedCny: '0.006', ...over,
})

const requestBlock = (over = {}) => ({
  authorizationId: U(101), requestId: U(201), parentTaskId: null, parentTaskSource: 'not_recorded',
  model: 'deepseek-flash', provider: 'deepseek', usageAuthority: 'client_reported', status: 'completed',
  createdAt: T_PRE(50), sendingAt: T_PRE(55), usageReceivedAt: T(0), settledAt: T(0, 1),
  expiresAt: '2026-10-22T02:00:50.000Z', ...over,
})

const usageEvent = (over = {}) => ({
  source: 'usage_event', eventId: U(301), requestId: U(201),
  counters: { prompt_tokens: 5, completion_tokens: 1, prompt_cache_hit_tokens: 3, prompt_cache_miss_tokens: 2 },
  occurredAt: T(0), settlementStatus: 'finalized', reason: null, ...over,
})

const pricingBlock = (over = {}) => ({
  source: 'stored_authorization_snapshot', provenance: 'original_or_legacy_backfill',
  pricingVersion: 'golden-pricing-v1', multiplier: '1.25', currency: 'CNY', unit: 'token',
  snapshotHash: H('a'), pricingAt: T_PRE(50),
  rates: { inputCacheHitNanoyuanPerMillion: '400', inputCacheMissNanoyuanPerMillion: '2000', outputNanoyuanPerMillion: '6000' },
  ...over,
})

const page = (items, over = {}) => ({ contractVersion: VER, items, nextCursor: null, hasMore: false, ...over })

const detail = (id, over = {}) => ({
  contractVersion: VER,
  item: item({ id }),
  request: requestBlock(),
  usage: usageEvent(),
  usageUnavailableReason: null,
  pricing: pricingBlock(),
  reconciliation: null,
  ...over,
})

const fixtures = []

// --- owner: the member-bound reader never adopts another identity's row, and extra
//     server fields never cross the wire whitelist.
{
  const topup = item({
    id: U(1), type: 'topup', kind: 'wallet_topup', description: 'golden synthetic topup',
    amountCny: '10', direction: 'credit', balanceAfterCny: '10', status: 'completed',
    referenceNo: 'golden-topup-1', authorizationId: null, requestId: null, usageEventId: null,
    associationStatus: 'not_applicable', settlementStatus: 'not_applicable', chargedCny: null,
    internalNote: 'server-private-field', // never crosses the whitelist
  })
  const wire = {
    page: page([topup], { pageExtra: 'server-private' }),
    notifications: {
      contractVersion: '1.0',
      notifications: [{
        id: U(901), code: 'TOPUP_SUCCEEDED', type: 'billing',
        payload: { action: 'top_up', scope: 'account', message: '黄金合成充值到账', reason: 'golden synthetic' },
        createdAt: T(2), acknowledgedAt: null, resolvedAt: null,
      }],
    },
  }
  const reader = memberReader(wire)
  const parsedPage = await reader.ledgerPage()
  const parsedNotifications = await reader.notifications()
  assert.equal(reader.memberId, MEMBER, 'reader is bound to its member')
  assert.equal(parsedPage.items.length, 1)
  assert.equal(parsedPage.items[0].type, 'topup')
  assert.equal(parsedPage.items[0].direction, 'credit')
  assert.equal(Object.hasOwn(parsedPage.items[0], 'internalNote'), false, 'extra item field must not cross the whitelist')
  assert.equal(Object.hasOwn(parsedPage, 'pageExtra'), false, 'extra page field must not cross the whitelist')
  assert.equal(parsedNotifications.notifications.length, 1)
  assert.equal(parsedNotifications.notifications[0].payload.action, 'top_up')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'owner',
    synthetic: true,
    description: 'Member-bound read path: the reader is constructed for one memberId and only ever surfaces the rows the service returned for that identity; a detail answer naming another item id is refused, and server fields outside the wire whitelist are dropped at the boundary.',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { page: parsedPage, notifications: parsedNotifications },
  })
}

// --- request: one fully populated detail — item, request, usage_event and pricing all
//     cross-bound — plus the exact-request reader retaining a conflict row by design.
{
  const conflict = item({
    id: U(2), type: 'realtime_debit', kind: 'model_usage', description: 'golden conflict row',
    requestId: null, associationStatus: 'conflict', settlementStatus: 'unknown',
    usageEventId: null, chargedCny: null, balanceAfterCny: null, balanceAfterSource: 'unknown',
  })
  const wire = {
    details: { [U(1)]: detail(U(1)) },
    requestPage: page([item(), conflict]),
  }
  const reader = memberReader(wire)
  const parsedDetail = await reader.ledgerDetail(U(1))
  assert.equal(parsedDetail.item.id, U(1))
  assert.equal(parsedDetail.request.authorizationId, parsedDetail.item.authorizationId, 'request block bound to the item authorization')
  assert.equal(parsedDetail.usage.eventId, parsedDetail.item.usageEventId, 'usage event bound to the item usageEventId')
  assert.equal(parsedDetail.request.status, 'completed')
  const scoped = requestReader(wire, U(201))
  const parsedRequestPage = await scoped.ledgerPage()
  assert.equal(parsedRequestPage.items.length, 2, 'a conflict row is retained in the exact-request page (its two recorded ids stay in the detail)')
  assert.equal(parsedRequestPage.items[1].associationStatus, 'conflict')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'request',
    synthetic: true,
    description: 'A completed realtime_debit detail with the request block (authorization, request id, model, provider, usage authority, lifecycle timestamps), a finalized usage_event and the stored authorization price snapshot; the exact-request reader keeps rows whose requestId matches and intentionally retains conflict rows (their recorded ids remain available in the detail).',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { detail: parsedDetail, requestPage: parsedRequestPage },
  })
}

// --- parentTaskId: the ledger records no parent task linkage; both the item and the
//     request block pin parentTaskId null with parentTaskSource 'not_recorded'.
{
  const wire = { details: { [U(3)]: detail(U(3)) } }
  const parsedDetail = await memberReader(wire).ledgerDetail(U(3))
  assert.equal(parsedDetail.item.parentTaskId, null, 'item parentTaskId stays null')
  assert.equal(parsedDetail.item.parentTaskSource, 'not_recorded')
  assert.equal(parsedDetail.request.parentTaskId, null, 'request parentTaskId stays null')
  assert.equal(parsedDetail.request.parentTaskSource, 'not_recorded')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'parentTaskId',
    synthetic: true,
    description: 'The member ledger carries no parent-task association: parentTaskId is always null and parentTaskSource always not_recorded, on both the item and its request block (the UI renders this as 未记录).',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { detail: parsedDetail },
  })
}

// --- usage: three readings of usage evidence — a finalized usage_event, a pending
//     trusted_receipt, and usage never recorded (never read back as zero charge).
{
  const a = detail(U(11))
  const b = detail(U(12), {
    item: item({ id: U(12), usageEventId: null, settlementStatus: 'pending', chargedCny: null }),
    request: requestBlock({ status: 'usage_received', usageReceivedAt: T(0), settledAt: null }),
    usage: {
      source: 'trusted_receipt', eventId: null, requestId: U(201),
      counters: { prompt_tokens: 5, completion_tokens: 1, prompt_cache_hit_tokens: 3, prompt_cache_miss_tokens: 2 },
      occurredAt: T(0), settlementStatus: 'pending', reason: 'golden receipt awaiting settlement',
    },
  })
  const c = detail(U(13), {
    item: item({ id: U(13), usageEventId: null, settlementStatus: 'pending', chargedCny: null }),
    request: requestBlock({ status: 'sent', usageReceivedAt: null, settledAt: null }),
    usage: null,
    usageUnavailableReason: 'not_recorded',
  })
  const wire = { details: { [U(11)]: a, [U(12)]: b, [U(13)]: c } }
  const reader = memberReader(wire)
  const parsedA = await reader.ledgerDetail(U(11))
  const parsedB = await reader.ledgerDetail(U(12))
  const parsedC = await reader.ledgerDetail(U(13))
  assert.equal(parsedA.usage.source, 'usage_event')
  assert.equal(parsedA.usage.settlementStatus, 'finalized')
  assert.equal(parsedB.usage.source, 'trusted_receipt')
  assert.equal(parsedB.usage.settlementStatus, 'pending')
  assert.equal(parsedB.usage.requestId, parsedB.request.requestId, 'trusted receipt bound to its request')
  assert.equal(parsedC.usage, null, 'usage never recorded stays absent')
  assert.equal(parsedC.usageUnavailableReason, 'not_recorded')
  assert.equal(parsedC.item.chargedCny, null, 'an unrecorded usage never reads back as a zero charge')
  assert.equal(parsedC.item.settlementStatus, 'pending')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'usage',
    synthetic: true,
    description: 'Three usage readings: a finalized usage_event (event id bound to the item), a pending trusted_receipt (no event id, bound to the request), and usage that was never recorded (usage null with usageUnavailableReason not_recorded; chargedCny stays null, never zero).',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { detailA: parsedA, detailB: parsedB, detailC: parsedC },
  })
}

// --- cache-buckets: the four token buckets stay separate (hit + miss decompose prompt),
//     and unknown buckets stay null rather than being zero-filled.
{
  const a = detail(U(21))
  const b = detail(U(22), {
    item: item({ id: U(22) }),
    usage: usageEvent({
      eventId: U(302),
      counters: { prompt_tokens: 7, completion_tokens: 2, prompt_cache_hit_tokens: null, prompt_cache_miss_tokens: null },
    }),
  })
  b.item = item({ id: U(22), usageEventId: U(302) })
  const wire = { details: { [U(21)]: a, [U(22)]: b } }
  const reader = memberReader(wire)
  const parsedA = await reader.ledgerDetail(U(21))
  const parsedB = await reader.ledgerDetail(U(22))
  const buckets = parsedA.usage.counters
  assert.equal(buckets.prompt_cache_hit_tokens + buckets.prompt_cache_miss_tokens, buckets.prompt_tokens,
    'hit + miss buckets decompose the prompt bucket')
  assert.equal(parsedB.usage.counters.prompt_cache_hit_tokens, null, 'unknown cache bucket stays null, never zero-filled')
  assert.equal(parsedB.usage.counters.prompt_cache_miss_tokens, null)
  assert.equal(parsedB.usage.counters.prompt_tokens, 7)
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'cache-buckets',
    synthetic: true,
    description: 'The usage counters keep the cache buckets separate: prompt_cache_hit_tokens + prompt_cache_miss_tokens decompose prompt_tokens; a service that did not record the cache split reports null buckets, which the reader preserves as null instead of zero.',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { detailA: parsedA, detailB: parsedB },
  })
}

// --- price-snapshot: the stored authorization snapshot (pricing version, multiplier,
//     currency, unit, snapshot hash, pricing time and the three nanoyuan rates) is
//     retained verbatim with the request.
{
  const wire = { details: { [U(31)]: detail(U(31)) } }
  const parsed = await memberReader(wire).ledgerDetail(U(31))
  const pricing = parsed.pricing
  assert.equal(pricing.source, 'stored_authorization_snapshot')
  assert.match(pricing.snapshotHash, /^[a-f0-9]{64}$/, 'snapshot hash is a 64-char lowercase hex digest')
  assert.equal(pricing.multiplier, '1.25')
  assert.equal(pricing.currency, 'CNY')
  assert.equal(pricing.rates.inputCacheMissNanoyuanPerMillion, '2000')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'price-snapshot',
    synthetic: true,
    description: 'The pricing evidence is the stored authorization snapshot: pricingVersion, multiplier, currency, unit, 64-hex snapshotHash, pricingAt and the three nanoyuan-per-million rates (cache hit / cache miss / output) are retained verbatim with the request.',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { detail: parsed },
  })
}

// --- reservation-settlement-release: one authorization's hold lifecycle recorded as
//     three separate rows — freeze (hold), realtime_debit (settlement with chargedCny),
//     freeze_release (release of the remainder).
{
  const freeze = item({
    id: U(41), type: 'freeze', kind: 'authorization_hold', description: 'golden hold placed',
    amountCny: '-0.01', direction: 'debit', balanceAfterCny: '9.99', occurredAt: T_PRE(55),
    usageEventId: null, settlementStatus: 'pending', chargedCny: null, referenceNo: 'golden-hold-1',
  })
  const settlement = item({
    id: U(42), type: 'realtime_debit', kind: 'model_usage', description: 'golden settlement',
    amountCny: '-0.006', direction: 'debit', balanceAfterCny: '9.984', occurredAt: T(0, 1), referenceNo: 'golden-settle-1',
  })
  const release = item({
    id: U(43), type: 'freeze_release', kind: 'authorization_release', description: 'golden release of the remainder',
    amountCny: '0.004', direction: 'credit', balanceAfterCny: '9.988', occurredAt: T(0, 2),
    usageEventId: null, settlementStatus: 'not_applicable', chargedCny: null, referenceNo: 'golden-release-1',
  })
  const wire = { page: page([freeze, settlement, release]) }
  const parsed = await memberReader(wire).ledgerPage()
  assert.deepEqual(parsed.items.map((row) => row.type), ['freeze', 'realtime_debit', 'freeze_release'],
    'hold, settlement and release are recorded separately')
  assert.deepEqual(parsed.items.map((row) => row.direction), ['debit', 'debit', 'credit'])
  assert.equal(parsed.items[0].settlementStatus, 'pending', 'the open hold is not a settlement')
  assert.equal(parsed.items[1].chargedCny, '0.006', 'the settlement row carries the charged amount')
  assert.equal(parsed.items[1].settlementStatus, 'finalized')
  assert.equal(parsed.items[2].settlementStatus, 'not_applicable', 'the release is not a charge')
  assert.ok(new Set(parsed.items.map((row) => row.authorizationId)).size === 1, 'all three rows share the authorization')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'reservation-settlement-release',
    synthetic: true,
    description: 'A hold-based charge lifecycle on one authorization: the freeze row (hold placed, not a settlement), the realtime_debit row (finalized settlement carrying chargedCny and the usage event), and the freeze_release row (remainder released back, never itself a charge).',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { page: parsed },
  })
}

// --- refund-reversal: credit-side corrections — a refund, a zero-amount void and an
//     official reconciliation refund carrying its reconciliation evidence block.
{
  const refund = item({
    id: U(51), type: 'refund', kind: 'charge_refund', description: 'golden refund',
    amountCny: '0.006', direction: 'credit', balanceAfterCny: '9.99', occurredAt: T(10), referenceNo: 'golden-refund-1',
  })
  const voidRow = item({
    id: U(52), type: 'void', kind: 'charge_void', description: 'golden voided row',
    amountCny: '0', direction: 'zero', balanceAfterCny: '9.99', occurredAt: T(11), referenceNo: 'golden-void-1',
  })
  const reconciliationRefund = item({
    id: U(53), type: 'official_reconciliation_refund', kind: 'reconciliation', description: 'golden reconciliation refund',
    amountCny: '0.002', direction: 'credit', balanceAfterCny: '9.992', occurredAt: T(12), referenceNo: 'golden-recon-1',
  })
  const reconDetail = detail(U(53), {
    item: reconciliationRefund,
    request: requestBlock(),
    usage: usageEvent(),
    reconciliation: { id: U(851), usageDate: '2026-10-21', currentStatus: 'posted', scope: 'cumulative_current_record' },
  })
  const wire = { page: page([refund, voidRow, reconciliationRefund]), details: { [U(53)]: reconDetail } }
  const reader = memberReader(wire)
  const parsedPage = await reader.ledgerPage()
  const parsedDetail = await reader.ledgerDetail(U(53))
  assert.deepEqual(parsedPage.items.map((row) => row.type), ['refund', 'void', 'official_reconciliation_refund'])
  assert.equal(parsedPage.items[1].direction, 'zero', 'a zero amount reads as direction zero')
  assert.equal(parsedPage.items[1].amountCny, '0')
  assert.equal(parsedDetail.reconciliation.scope, 'cumulative_current_record')
  assert.equal(parsedDetail.reconciliation.usageDate, '2026-10-21')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'refund-reversal',
    synthetic: true,
    description: 'Credit-side corrections: a refund row, a zero-amount void row (amountCny 0 reads as direction zero, never credit or debit), and an official_reconciliation_refund whose detail carries the reconciliation evidence block (scope cumulative_current_record).',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { page: parsedPage, detail: parsedDetail },
  })
}

// --- balance: recorded balances read back verbatim; an unrecorded balance is null with
//     balanceAfterSource unknown — never a fabricated zero.
{
  const recorded = item({ id: U(61), balanceAfterCny: '9.99', balanceAfterSource: 'recorded' })
  const unknown = item({
    id: U(62), type: 'realtime_debit', occurredAt: T(20),
    balanceAfterCny: null, balanceAfterSource: 'unknown',
  })
  const wire = { page: page([recorded, unknown]) }
  const parsed = await memberReader(wire).ledgerPage()
  assert.equal(parsed.items[0].balanceAfterCny, '9.99')
  assert.equal(parsed.items[0].balanceAfterSource, 'recorded')
  assert.equal(parsed.items[1].balanceAfterCny, null, 'an unrecorded balance stays null')
  assert.equal(parsed.items[1].balanceAfterSource, 'unknown')
  assert.notEqual(parsed.items[1].balanceAfterCny, '0', 'an unrecorded balance never reads back as zero')
  fixtures.push({
    schema: 'huizuo-golden-billing-fixture.v1',
    class: 'balance',
    synthetic: true,
    description: 'Balance evidence per row: a recorded balance is retained verbatim with balanceAfterSource recorded; a row whose balance the service did not record carries balanceAfterCny null with balanceAfterSource unknown — an unknown balance is never reported as zero.',
    contractVersion: VER,
    memberId: MEMBER,
    query: { from: QUERY.from, to: QUERY.to, limit: QUERY.limit },
    wire,
    expect: { page: parsed },
  })
}

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  const file = join(directory, `${fixture.class}.json`)
  writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden billing batch: ${fixtures.length} fixtures generated through the real member-ledger read path`)
