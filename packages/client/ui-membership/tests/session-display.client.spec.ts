/** Saved-login choices survive an equal display refresh and are discarded on a real owner or scope change. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { MembershipSessionDisplay } from '../src/client/session-display.ts'
import type { MembershipDisplay } from '../src/types.ts'

const account = { id: 'saved-fixture', phone: '13800000000', lastUsedAt: '2026-11-11T00:00:00.000Z', needsPassword: false, current: true }
const guest = (change: Partial<MembershipDisplay> = {}): MembershipDisplay => ({
  schemaVersion: 1, revision: 3, status: 'signed_out', operationScope: 'guest-scope', identity: null, availableCny: null,
  rememberedAccounts: [{ id: account.id, maskedPhone: '138****0000', lastUsedAt: account.lastUsedAt, needsPassword: false, current: true }],
  ...change,
})

/** A mirror over an in-memory Remote whose saved-choice reply, and optionally its next display read, is held until released. */
async function mirrorWithHeldChoices() {
  let display = guest()
  let displayGate: Promise<void> | undefined
  const held = Promise.withResolvers<{ ok: true; value: (typeof account)[] }>()
  const ctx = { remote: { membership: {
    getDisplay: async () => { await displayGate; return { ok: true as const, value: structuredClone(display) } },
    getSavedLoginChoices: () => held.promise,
  } } } as unknown as Context
  const mirror = new MembershipSessionDisplay(ctx)
  await mirror.load()
  expect(mirror.source.getSnapshot()).toMatchObject({ recovery: null, display: { status: 'signed_out', operationScope: 'guest-scope' } })
  return {
    mirror, release: () => { held.resolve({ ok: true, value: [account] }) }, show: (next: MembershipDisplay) => { display = next },
    holdDisplay: () => { const gate = Promise.withResolvers<void>(); displayGate = gate.promise; return gate.resolve },
  }
}

it('keeps a settled signed-out display usable while the same scope is read again', async () => {
  const { mirror, release, holdDisplay } = await mirrorWithHeldChoices()
  const choices = mirror.getSavedLoginChoices()
  const answer = holdDisplay()
  const refresh = mirror.load()
  // The form reads `recovery` to disable its fields, which closes an open saved-account list.
  expect(mirror.source.getSnapshot()).toMatchObject({ recovery: null, busy: null, display: { status: 'signed_out', operationScope: 'guest-scope' } })
  answer()
  await refresh
  expect(mirror.source.getSnapshot().recovery).toBeNull()
  release()
  expect(await choices).toEqual([account])
})

it('still marks an unknown display as checking and discards a reply held across a reconnect', async () => {
  const { mirror, release, holdDisplay } = await mirrorWithHeldChoices()
  const choices = mirror.getSavedLoginChoices()
  const answer = holdDisplay()
  mirror.reset()
  expect(mirror.source.getSnapshot()).toMatchObject({ recovery: 'checking', display: { status: 'unavailable' } })
  answer()
  release()
  expect(await choices).toEqual([])
})

it('returns the saved choice when an identical same-guest refresh lands while the reply is held', async () => {
  const { mirror, release } = await mirrorWithHeldChoices()
  const before = mirror.source.getSnapshot().display
  const choices = mirror.getSavedLoginChoices()
  await mirror.load()
  // The refresh republished an equal display as a new object.
  expect(mirror.source.getSnapshot().display).not.toBe(before)
  expect(mirror.source.getSnapshot().display).toEqual(before)
  release()
  expect(await choices).toEqual([account])
})

it.each([
  ['another operation scope', guest({ operationScope: 'other-scope' })],
  ['a signed-in member', guest({ status: 'authenticated', identity: { memberId: 'member-b', maskedPhone: '139****0000' } as MembershipDisplay['identity'] })],
  ['a later revision of the same guest', guest({ revision: 4 })],
])('discards the held reply after the display changed to %s', async (_name, next) => {
  const { mirror, release, show } = await mirrorWithHeldChoices()
  const choices = mirror.getSavedLoginChoices()
  show(next)
  await mirror.load()
  release()
  expect(await choices).toEqual([])
})
