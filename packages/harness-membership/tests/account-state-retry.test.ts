import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MembershipApiError,
  MembershipClient,
  copyMembershipApiDiagnostic,
  getMembershipApiDiagnostic,
  type MembershipPhaseObservation,
} from '../src/index.ts'

function account() {
  const wallet = { availableCny: '10', reservedCny: '0', status: 'active', frozen: false, rechargeRequired: false }
  return {
    contractVersion: '1.0',
    account: {
      ...wallet,
      freezeKind: null,
      effectiveStatus: 'active',
      canLogin: true,
      canTopup: true,
      reason: '',
      state: 'available',
      stateLabel: '',
      nextAction: '',
      supportReferenceNo: null,
      frozenCny: '0',
      freezeReason: null,
    },
    access: {
      code: 'ACTIVE',
      canAuthorize: true,
      officialKeyStatus: 'active',
      rechargeRequired: false,
      nextAction: 'none',
      topupReason: null,
    },
    key: { status: 'active', origin: 'managed' },
    notifications: [],
    notification: null,
  }
}

function transportError(code: string) {
  const cause = Object.assign(new Error('upstream transport detail must not be retained'), { code })
  return new TypeError('fetch failed', { cause })
}

function makeClient(fetch: typeof globalThis.fetch, sleep: (ms: number, signal?: AbortSignal) => Promise<void>) {
  return new MembershipClient({
    platformBaseUrl: 'https://membership.invalid',
    getSession: () => ({ memberId: 'test-member', accessToken: 'fixture-token' }),
    getAccessToken: () => 'fixture-token',
    fetch,
    sleep,
  })
}

test('account-state retries transient transport failures and then completes the identity read', async () => {
  let attempts = 0
  const delays: number[] = []
  const phases: MembershipPhaseObservation[] = []
  const client = makeClient(async (input, init) => {
    attempts++
    assert.equal(new URL(String(input)).pathname, '/v1/harness/account-state')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token')
    if (attempts < 3) throw transportError('ECONNREFUSED')
    return Response.json(account())
  }, async (ms) => { delays.push(ms) })

  const result = await client.accountState({ onPhase: (event) => { phases.push(event) } })

  assert.equal(result.account.effectiveStatus, 'active')
  assert.equal(attempts, 3)
  assert.deepEqual(delays, [250, 1_000])
  assert.deepEqual(phases.map(event => event.event), ['start', 'finish'])
})

test('account-state stops after three transport retries and exposes only the allowlisted cause code', async () => {
  let attempts = 0
  const delays: number[] = []
  const client = makeClient(async () => {
    attempts++
    throw transportError('ECONNREFUSED')
  }, async (ms) => { delays.push(ms) })

  await assert.rejects(client.accountState(), (error) => {
    assert.equal(getMembershipApiDiagnostic(error)?.causeCode, 'ECONNREFUSED')
    const visible = copyMembershipApiDiagnostic(new MembershipApiError('MEMBERSHIP_API_FAILED', 502), error)
    assert.match(visible.message, /operation=account_state/)
    assert.match(visible.message, /cause=ECONNREFUSED/)
    assert.doesNotMatch(visible.message, /upstream transport detail/)
    return true
  })
  assert.equal(attempts, 4)
  assert.deepEqual(delays, [250, 1_000, 2_000])
})

test('account-state does not retry HTTP failures', async () => {
  let attempts = 0
  const delays: number[] = []
  const client = makeClient(async () => {
    attempts++
    return Response.json({ error: 'SERVICE_NOT_READY' }, { status: 503 })
  }, async (ms) => { delays.push(ms) })

  await assert.rejects(client.accountState(), (error) => {
    assert.ok(error instanceof MembershipApiError)
    assert.equal(error.code, 'SERVICE_NOT_READY')
    assert.equal(getMembershipApiDiagnostic(error)?.kind, 'http')
    return true
  })
  assert.equal(attempts, 1)
  assert.deepEqual(delays, [])
})

test('account-state does not retain arbitrary upstream codes or text', async () => {
  const client = makeClient(async () => {
    throw transportError('/private/upstream/path')
  }, async () => {})

  await assert.rejects(client.accountState(), (error) => {
    assert.equal(getMembershipApiDiagnostic(error)?.causeCode, undefined)
    const visible = copyMembershipApiDiagnostic(new MembershipApiError('MEMBERSHIP_API_FAILED', 502), error)
    assert.doesNotMatch(visible.message, /\/private\/upstream\/path/)
    assert.doesNotMatch(visible.message, /upstream transport detail/)
    return true
  })
})
