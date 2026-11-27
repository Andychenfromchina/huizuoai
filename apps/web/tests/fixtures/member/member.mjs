/**
 * Per-suite signed-in composition for web e2e (`MEMBER_FIXTURE` in scaffold.ts): the
 * existing in-memory saved-login owner plus the shipped persistence admission
 * policy, so Sessions are created and read under one synthetic account owner
 * exactly as the product composes them. No network, no real member.
 */
import assert from 'node:assert/strict'
import * as admission from '../../../../../app/membership-session-persistence-admission.mjs'
import { autofillFixture, savedAccounts } from '../../../../../tests/migration/saved-login-autofill-r1-fixture.mjs'

export const name = 'web-member-fixture'

export async function apply(ctx) {
  const hooks = []
  const fixture = await autofillFixture({ after: fn => hooks.push(fn) }, { surface: false })
  const account = savedAccounts[0]
  await fixture.owner.loginSaved(account.id, null, fixture.operation('loginSaved'))
  assert.equal(fixture.owner.getDisplay().identity.memberId, account.memberId)
  ctx.provide('membershipSession', fixture.owner)
  // A membership owner without this policy writes ownerless headers that its own reads then refuse.
  ctx.plugin(admission)
  ctx.on('dispose', () => Promise.all(hooks.map(fn => fn())))
}
