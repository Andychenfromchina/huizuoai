/**
 * Golden member-ledger recovery regression — fourth batch (billing, 9 classes).
 * Reads the committed golden fixtures and drives the real R71 member-ledger read path
 * (createMemberReadonlyReader / createRequestLedgerReadonlyReader) over a synthetic
 * in-memory read closure. Independent of the generator: expectations are recorded
 * inside each fixture file. Synthetic data only; no network, no credentials.
 *
 * Runs directly in the candidate tree (stage2-r55: packages/harness-membership
 * migrated from R71 source and locally built, byte-identical to the R71 dist):
 * node --test tests/migration/golden-billing-recovery.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const {
  MEMBER_LEDGER_CONTRACT_VERSION,
  createMemberReadonlyReader,
  createRequestLedgerReadonlyReader,
} = await import('../../packages/harness-membership/dist/ledger.js')
const { MembershipApiError } = await import('../../packages/harness-membership/dist/index.js')

const directory = new URL('./golden/billing/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  owner: load('owner'),
  request: load('request'),
  parentTaskId: load('parentTaskId'),
  usage: load('usage'),
  'cache-buckets': load('cache-buckets'),
  'price-snapshot': load('price-snapshot'),
  'reservation-settlement-release': load('reservation-settlement-release'),
  'refund-reversal': load('refund-reversal'),
  balance: load('balance'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-billing-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.equal(fixture.contractVersion, '2026-09-23.member-ledger.1', `${name} pins the R71 contract version`)
}
assert.equal(MEMBER_LEDGER_CONTRACT_VERSION, '2026-09-23.member-ledger.1', 'reader contract version matches the pinned fixtures')

const MEMBER = fixtures.owner.memberId
const QUERY = { from: '2026-10-01', to: '2026-10-31', limit: 20 }
const PAGE_PATH = '/v1/ledger?view=page&type=all&status=all&limit=20&from=2026-10-01&to=2026-10-31'

/** Synthetic read closure over wired responses; the normalized request path is pinned. */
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
      return structuredClone(wire.page)
    }
    if (path === '/v1/harness/notifications') return structuredClone(wire.notifications)
    throw new Error('UNEXPECTED_READ_PATH ' + path)
  }
}

const memberReader = (wire) => createMemberReadonlyReader(MEMBER, QUERY, serve(wire))

const readContractInvalid = (error) =>
  error instanceof MembershipApiError && error.code === 'MEMBERSHIP_READ_CONTRACT_INVALID' && error.status === 502

// --- owner -------------------------------------------------------------------

test('golden owner: member-bound reader, whitelist boundary, byte-exact expectations', async () => {
  const fixture = fixtures.owner
  const reader = memberReader(fixture.wire)
  assert.equal(reader.memberId, MEMBER, 'reader stays bound to its member')
  assert.deepEqual(reader.filters, { type: 'all', status: 'all', limit: 20, from: '2026-10-01', to: '2026-10-31' },
    'explicit query window normalized and pinned')
  const page = await reader.ledgerPage()
  assert.deepEqual(page, fixture.expect.page, 'page parses byte-exact to the pinned expectation')
  assert.equal(Object.hasOwn(page.items[0], 'internalNote'), false, 'extra item field never crosses the whitelist')
  assert.equal(Object.hasOwn(page, 'pageExtra'), false, 'extra page field never crosses the whitelist')
  const notifications = await reader.notifications()
  assert.deepEqual(notifications, fixture.expect.notifications)
})

test('golden owner: another identity\u2019s row, duplicate ids and broken cursors are refused', async () => {
  const fixture = fixtures.owner
  // A detail answer naming a different item id than requested is never adopted.
  const foreign = structuredClone(fixture.wire.page.items[0])
  foreign.id = 'aa000099-0000-4000-8000-000000000099'
  await assert.rejects(
    memberReader({ details: { 'aa000001-0000-4000-8000-000000000001': { contractVersion: fixture.contractVersion, item: foreign, request: null, usage: null, usageUnavailableReason: 'not_recorded', pricing: null, reconciliation: null } } }).ledgerDetail('aa000001-0000-4000-8000-000000000001'),
    readContractInvalid,
  )
  // Duplicate item ids inside one page are refused.
  const dup = structuredClone(fixture.wire)
  dup.page.items = [dup.page.items[0], dup.page.items[0]]
  await assert.rejects(memberReader(dup).ledgerPage(), readContractInvalid)
  // hasMore requires a cursor.
  const cursorless = structuredClone(fixture.wire)
  cursorless.page.hasMore = true
  await assert.rejects(memberReader(cursorless).ledgerPage(), readContractInvalid)
})

// --- request -----------------------------------------------------------------

test('golden request: full detail cross-bindings and exact-request conflict retention', async () => {
  const fixture = fixtures.request
  const detail = await memberReader(fixture.wire).ledgerDetail('aa000001-0000-4000-8000-000000000001')
  assert.deepEqual(detail, fixture.expect.detail, 'detail parses byte-exact to the pinned expectation')
  assert.equal(detail.request.authorizationId, detail.item.authorizationId, 'request block bound to the item authorization')
  assert.equal(detail.usage.eventId, detail.item.usageEventId, 'usage event bound to the item usageEventId')
  const scoped = createRequestLedgerReadonlyReader(MEMBER, 'aa000201-0000-4000-8000-000000000201', { limit: 20 }, async (path) => {
    assert.equal(path, '/v1/ledger?requestId=aa000201-0000-4000-8000-000000000201&limit=20', 'exact-request path pins requestId and limit')
    return structuredClone(fixture.wire.requestPage)
  })
  const page = await scoped.ledgerPage()
  assert.deepEqual(page, fixture.expect.requestPage)
  assert.equal(page.items.length, 2, 'matching row and conflict row both retained')
  assert.equal(page.items[1].associationStatus, 'conflict')
  assert.equal(page.items[1].requestId, null, 'the conflict row hides the recorded ids in the list; the detail retains them')
})

test('golden request: foreign requestId rows and broken authorization bindings are refused', async () => {
  const fixture = fixtures.request
  // The exact-request reader refuses a page that smuggles in another request's row.
  const smuggled = structuredClone(fixture.wire.requestPage)
  smuggled.items[0].requestId = 'aa000299-0000-4000-8000-000000000299'
  const scoped = createRequestLedgerReadonlyReader(MEMBER, 'aa000201-0000-4000-8000-000000000201', { limit: 20 }, async () => structuredClone(smuggled))
  await assert.rejects(scoped.ledgerPage(), readContractInvalid)
  // A detail whose request block names another authorization is refused.
  const broken = structuredClone(fixture.wire)
  broken.details['aa000001-0000-4000-8000-000000000001'].request.authorizationId = 'aa000199-0000-4000-8000-000000000199'
  await assert.rejects(memberReader(broken).ledgerDetail('aa000001-0000-4000-8000-000000000001'), readContractInvalid)
})

// --- parentTaskId --------------------------------------------------------------

test('golden parentTaskId: null linkage with not_recorded source, byte-exact', async () => {
  const fixture = fixtures.parentTaskId
  const detail = await memberReader(fixture.wire).ledgerDetail('aa000003-0000-4000-8000-000000000003')
  assert.deepEqual(detail, fixture.expect.detail)
  assert.equal(detail.item.parentTaskId, null)
  assert.equal(detail.item.parentTaskSource, 'not_recorded')
  assert.equal(detail.request.parentTaskId, null)
  assert.equal(detail.request.parentTaskSource, 'not_recorded')
})

test('golden parentTaskId: any recorded parent task linkage is refused', async () => {
  const fixture = fixtures.parentTaskId
  const withTask = structuredClone(fixture.wire)
  withTask.details['aa000003-0000-4000-8000-000000000003'].item.parentTaskId = 'golden-task-1'
  await assert.rejects(memberReader(withTask).ledgerDetail('aa000003-0000-4000-8000-000000000003'), readContractInvalid)
  const wrongSource = structuredClone(fixture.wire)
  wrongSource.details['aa000003-0000-4000-8000-000000000003'].request.parentTaskSource = 'recorded'
  await assert.rejects(memberReader(wrongSource).ledgerDetail('aa000003-0000-4000-8000-000000000003'), readContractInvalid)
})

// --- usage ---------------------------------------------------------------------

test('golden usage: usage_event finalized, trusted_receipt pending, unrecorded never zero', async () => {
  const fixture = fixtures.usage
  const reader = memberReader(fixture.wire)
  const a = await reader.ledgerDetail('aa000011-0000-4000-8000-000000000011')
  const b = await reader.ledgerDetail('aa000012-0000-4000-8000-000000000012')
  const c = await reader.ledgerDetail('aa000013-0000-4000-8000-000000000013')
  assert.deepEqual(a, fixture.expect.detailA)
  assert.deepEqual(b, fixture.expect.detailB)
  assert.deepEqual(c, fixture.expect.detailC)
  assert.equal(a.usage.source, 'usage_event')
  assert.equal(a.usage.settlementStatus, 'finalized')
  assert.equal(b.usage.source, 'trusted_receipt')
  assert.equal(b.usage.settlementStatus, 'pending')
  assert.equal(b.usage.requestId, b.request.requestId, 'trusted receipt bound to its request')
  assert.equal(c.usage, null)
  assert.equal(c.usageUnavailableReason, 'not_recorded')
  assert.equal(c.item.chargedCny, null, 'unrecorded usage never reads back as a zero charge')
  assert.equal(c.item.settlementStatus, 'pending')
})

test('golden usage: inconsistent usage evidence is refused', async () => {
  const fixture = fixtures.usage
  const noEvent = structuredClone(fixture.wire)
  noEvent.details['aa000011-0000-4000-8000-000000000011'].usage.eventId = null
  await assert.rejects(memberReader(noEvent).ledgerDetail('aa000011-0000-4000-8000-000000000011'), readContractInvalid,
    'a usage_event without an event id is refused')
  const finalizedReceipt = structuredClone(fixture.wire)
  finalizedReceipt.details['aa000012-0000-4000-8000-000000000012'].usage.settlementStatus = 'finalized'
  await assert.rejects(memberReader(finalizedReceipt).ledgerDetail('aa000012-0000-4000-8000-000000000012'), readContractInvalid,
    'a trusted_receipt never reads as finalized')
  const silentMissing = structuredClone(fixture.wire)
  silentMissing.details['aa000013-0000-4000-8000-000000000013'].usageUnavailableReason = null
  await assert.rejects(memberReader(silentMissing).ledgerDetail('aa000013-0000-4000-8000-000000000013'), readContractInvalid,
    'missing usage without an explicit reason is refused')
})

// --- cache-buckets ---------------------------------------------------------------

test('golden cache-buckets: hit/miss decompose prompt; unknown buckets stay null', async () => {
  const fixture = fixtures['cache-buckets']
  const reader = memberReader(fixture.wire)
  const a = await reader.ledgerDetail('aa000021-0000-4000-8000-000000000021')
  const b = await reader.ledgerDetail('aa000022-0000-4000-8000-000000000022')
  assert.deepEqual(a, fixture.expect.detailA)
  assert.deepEqual(b, fixture.expect.detailB)
  const buckets = a.usage.counters
  assert.equal(buckets.prompt_cache_hit_tokens + buckets.prompt_cache_miss_tokens, buckets.prompt_tokens,
    'hit + miss buckets decompose the prompt bucket')
  assert.equal(b.usage.counters.prompt_cache_hit_tokens, null, 'unknown cache bucket stays null, never zero-filled')
  assert.equal(b.usage.counters.prompt_cache_miss_tokens, null)
})

test('golden cache-buckets: negative or fractional counters are refused', async () => {
  const fixture = fixtures['cache-buckets']
  const negative = structuredClone(fixture.wire)
  negative.details['aa000021-0000-4000-8000-000000000021'].usage.counters.prompt_cache_hit_tokens = -1
  await assert.rejects(memberReader(negative).ledgerDetail('aa000021-0000-4000-8000-000000000021'), readContractInvalid)
  const fractional = structuredClone(fixture.wire)
  fractional.details['aa000021-0000-4000-8000-000000000021'].usage.counters.prompt_tokens = 1.5
  await assert.rejects(memberReader(fractional).ledgerDetail('aa000021-0000-4000-8000-000000000021'), readContractInvalid)
})

// --- price-snapshot ----------------------------------------------------------------

test('golden price-snapshot: stored authorization snapshot retained verbatim', async () => {
  const fixture = fixtures['price-snapshot']
  const detail = await memberReader(fixture.wire).ledgerDetail('aa000031-0000-4000-8000-000000000031')
  assert.deepEqual(detail, fixture.expect.detail)
  assert.equal(detail.pricing.source, 'stored_authorization_snapshot')
  assert.equal(detail.pricing.pricingVersion, 'golden-pricing-v1')
  assert.match(detail.pricing.snapshotHash, /^[a-f0-9]{64}$/)
  assert.deepEqual(detail.pricing.rates, {
    inputCacheHitNanoyuanPerMillion: '400',
    inputCacheMissNanoyuanPerMillion: '2000',
    outputNanoyuanPerMillion: '6000',
  }, 'the three nanoyuan rates stay separate and verbatim')
})

test('golden price-snapshot: malformed snapshot evidence is refused', async () => {
  const fixture = fixtures['price-snapshot']
  const badHash = structuredClone(fixture.wire)
  badHash.details['aa000031-0000-4000-8000-000000000031'].pricing.snapshotHash = 'abc'
  await assert.rejects(memberReader(badHash).ledgerDetail('aa000031-0000-4000-8000-000000000031'), readContractInvalid)
  const zeroMultiplier = structuredClone(fixture.wire)
  zeroMultiplier.details['aa000031-0000-4000-8000-000000000031'].pricing.multiplier = '0'
  await assert.rejects(memberReader(zeroMultiplier).ledgerDetail('aa000031-0000-4000-8000-000000000031'), readContractInvalid,
    'a zero multiplier is not a valid price snapshot')
  const orphanPricing = structuredClone(fixture.wire)
  orphanPricing.details['aa000031-0000-4000-8000-000000000031'].request = null
  orphanPricing.details['aa000031-0000-4000-8000-000000000031'].item.authorizationId = null
  await assert.rejects(memberReader(orphanPricing).ledgerDetail('aa000031-0000-4000-8000-000000000031'), readContractInvalid,
    'pricing evidence without its request is refused')
})

// --- reservation-settlement-release --------------------------------------------------

test('golden reservation-settlement-release: hold, settlement and release stay separate', async () => {
  const fixture = fixtures['reservation-settlement-release']
  const page = await memberReader(fixture.wire).ledgerPage()
  assert.deepEqual(page, fixture.expect.page)
  assert.deepEqual(page.items.map((row) => row.type), ['freeze', 'realtime_debit', 'freeze_release'])
  assert.deepEqual(page.items.map((row) => row.direction), ['debit', 'debit', 'credit'])
  assert.equal(page.items[0].settlementStatus, 'pending', 'the open hold is not a settlement')
  assert.equal(page.items[1].settlementStatus, 'finalized')
  assert.equal(page.items[1].chargedCny, '0.006')
  assert.equal(page.items[2].settlementStatus, 'not_applicable', 'the release is not a charge')
  assert.equal(new Set(page.items.map((row) => row.authorizationId)).size, 1, 'one authorization across the lifecycle')
})

test('golden reservation-settlement-release: settled rows without usage evidence are refused', async () => {
  const fixture = fixtures['reservation-settlement-release']
  const chargedNoEvent = structuredClone(fixture.wire)
  chargedNoEvent.page.items[1].usageEventId = null
  await assert.rejects(memberReader(chargedNoEvent).ledgerPage(), readContractInvalid,
    'chargedCny without a usage event is refused')
  const finalizedNoEvent = structuredClone(fixture.wire)
  finalizedNoEvent.page.items[1].chargedCny = null
  finalizedNoEvent.page.items[1].usageEventId = null
  await assert.rejects(memberReader(finalizedNoEvent).ledgerPage(), readContractInvalid,
    'a finalized settlement without a usage event is refused')
})

// --- refund-reversal -------------------------------------------------------------------

test('golden refund-reversal: refund, zero void and reconciliation refund with evidence', async () => {
  const fixture = fixtures['refund-reversal']
  const reader = memberReader(fixture.wire)
  const page = await reader.ledgerPage()
  assert.deepEqual(page, fixture.expect.page)
  assert.deepEqual(page.items.map((row) => row.type), ['refund', 'void', 'official_reconciliation_refund'])
  assert.equal(page.items[1].direction, 'zero', 'a zero amount reads as direction zero')
  const detail = await reader.ledgerDetail('aa000053-0000-4000-8000-000000000053')
  assert.deepEqual(detail, fixture.expect.detail)
  assert.equal(detail.reconciliation.scope, 'cumulative_current_record')
  assert.equal(detail.reconciliation.usageDate, '2026-10-21')
})

test('golden refund-reversal: direction must follow the amount sign; reconciliation scope is fixed', async () => {
  const fixture = fixtures['refund-reversal']
  const wrongDirection = structuredClone(fixture.wire)
  wrongDirection.page.items[1].direction = 'credit'
  await assert.rejects(memberReader(wrongDirection).ledgerPage(), readContractInvalid,
    'a zero amount never reads as credit')
  const wrongScope = structuredClone(fixture.wire)
  wrongScope.details['aa000053-0000-4000-8000-000000000053'].reconciliation.scope = 'per_request'
  await assert.rejects(memberReader(wrongScope).ledgerDetail('aa000053-0000-4000-8000-000000000053'), readContractInvalid)
})

// --- balance -----------------------------------------------------------------------------

test('golden balance: recorded verbatim; unknown is null, never zero', async () => {
  const fixture = fixtures.balance
  const page = await memberReader(fixture.wire).ledgerPage()
  assert.deepEqual(page, fixture.expect.page)
  assert.equal(page.items[0].balanceAfterCny, '9.99')
  assert.equal(page.items[0].balanceAfterSource, 'recorded')
  assert.equal(page.items[1].balanceAfterCny, null)
  assert.equal(page.items[1].balanceAfterSource, 'unknown')
  assert.notEqual(page.items[1].balanceAfterCny, '0', 'an unrecorded balance never reads back as zero')
})

test('golden balance: inconsistent balance evidence is refused', async () => {
  const fixture = fixtures.balance
  const nullRecorded = structuredClone(fixture.wire)
  nullRecorded.page.items[1].balanceAfterSource = 'recorded'
  await assert.rejects(memberReader(nullRecorded).ledgerPage(), readContractInvalid,
    'a null balance never claims to be recorded')
  const zeroUnknown = structuredClone(fixture.wire)
  zeroUnknown.page.items[1].balanceAfterCny = '0'
  await assert.rejects(memberReader(zeroUnknown).ledgerPage(), readContractInvalid,
    'a recorded-looking zero never claims to be unknown')
})
