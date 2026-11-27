import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createSessionOwner } from '../../app/session-owner.mjs'

test('external manual credit updates the authenticated wallet without a model request', async t => {
  const user = { id: randomUUID(), phone: '13800000000', role: 'member', status: 'active' }
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  let availableCny = '91.5860263'
  let rejected = false
  let record
  const client = {
    async passwordLogin() { return { accessToken: randomUUID(), tokenType: 'Bearer', expiresAt, user } },
    async verifySession() {
      if (rejected) throw Object.assign(new Error('unauthorized'), { status: 401, code: 'MEMBERSHIP_LOGIN_REQUIRED' })
      return {
      user, session: { expiresAt }, account: { canLogin: true, canTopup: false, effectiveStatus: 'active' },
      wallet: { availableCny, reservedCny: '0' }, access: { code: 'ACTIVE', nextAction: 'NONE', topupReason: null },
    } },
    createMemberReader(filters) { return { memberId: user.id, filters, ledgerPage: async () => ({ items: [] }) } },
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const owner = createSessionOwner({ platformBaseUrl: 'https://bot8.ssslemon.com', client })
  t.after(() => owner.dispose())
  await owner.attach({
    storageKind: 'macos-keychain',
    async readRecord() { return structuredClone(record) },
    async modifyRecord(_key, mutate) {
      if (rejected) throw new Error('keychain unavailable')
      record = await mutate(record)
      return structuredClone(record)
    },
  })
  await owner.loginPassword(user.phone, 'offline-test-password', null)
  const initial = owner.getDisplay()
  assert.equal(initial.availableCny, availableCny)
  availableCny = '191.5860263'
  t.mock.timers.tick(60_000)
  await new Promise(resolve => setImmediate(resolve))
  const updated = owner.getDisplay()
  assert.equal(updated.availableCny, availableCny)
  assert.ok(updated.revision > initial.revision)
  await owner.ledgerPage({ type: 'manual_topup' }, null, user.id, updated.revision)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.getDisplay().revision, updated.revision)
  availableCny = '192.5860263'
  await owner.ledgerPage({ type: 'manual_topup' }, null, user.id, updated.revision)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.getDisplay().availableCny, availableCny)
  rejected = true
  t.mock.timers.tick(60_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.getDisplay().status, 'error')

})
