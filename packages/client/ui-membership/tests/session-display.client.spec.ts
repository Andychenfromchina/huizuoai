/** Saved-login choices survive an equal display refresh and are discarded on a real owner or scope change. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerMembershipSlots } from '../src/client/register-membership.ts'
import { MembershipSessionDisplay } from '../src/client/session-display.ts'
import type { MembershipDisplay, MembershipOperationRef } from '../src/types.ts'

const account = { id: 'saved-fixture', phone: '13800000000', lastUsedAt: '2026-11-11T00:00:00.000Z', needsPassword: false, current: true }
const guest = (change: Partial<MembershipDisplay> = {}): MembershipDisplay => ({
  schemaVersion: 1, revision: 3, status: 'signed_out', operationScope: 'guest-scope', identity: null, availableCny: null,
  rememberedAccounts: [{ id: account.id, maskedPhone: '138****0000', lastUsedAt: account.lastUsedAt, needsPassword: false, current: true }],
  ...change,
})

it('reloads saved settings when cold-start membership opens access, without rereading on each display update', async () => {
  const result = Promise.withResolvers<MembershipDisplay>()
  const refresh = vi.fn(async () => {})
  const getDisplay = vi.fn(async () => ({ ok: true, value: await result.promise }))
  const subscriptions = new Map<string, (event: { revision: number }) => void>()
  const context = new Context()
  onTestFinished(() => context.fiber.dispose())
  context.provide('connection', { state: { subscribe: () => () => {} } })
  context.provide('slots', { inject: () => {} })
  context.provide('configForms', { refresh })
  context.provide('remote', {
    $on: (name: string, fn: (event: { revision: number }) => void) => { subscriptions.set(name, fn); return () => {} },
    membership: { getDisplay },
  })
  registerMembershipSlots(context)
  expect(refresh).not.toHaveBeenCalled()
  const identityScope = 'a'.repeat(64)
  result.resolve(guest({ notificationVersion: 1, identityScope, status: 'authenticated',
    identity: { memberId: 'member-a', maskedPhone: '138****0000' } }))
  await vi.waitFor(() => { expect(refresh).toHaveBeenCalledTimes(1) })
  const update = { revision: 4, notificationVersion: 1, identityScope, status: 'authenticated' }
  subscriptions.get('membership-session/display-updated')!(update)
  await vi.waitFor(() => { expect(getDisplay).toHaveBeenCalledTimes(2) })
  expect(refresh).toHaveBeenCalledTimes(1)
})

/** A mirror over an in-memory Remote whose saved-choice reply, and optionally its next display read, is held until released. */
async function mirrorWithHeldChoices(options?: { display: MembershipDisplay; recoverUsage: () => Promise<unknown> }) {
  let display = options?.display ?? guest()
  let displayGate: Promise<void> | undefined
  const held = Promise.withResolvers<{ ok: true; value: (typeof account)[] }>()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('connection', { state: { getSnapshot: () => 'connected' } })
  ctx.provide('remote', { membership: {
    getDisplay: async () => { await displayGate; return { ok: true as const, value: structuredClone(display) } },
    getSavedLoginChoices: () => held.promise,
    recoverUsage: options?.recoverUsage,
  } })
  const mirror = new MembershipSessionDisplay(ctx)
  await mirror.load()
  expect(mirror.source.getSnapshot()).toMatchObject({
    recovery: null, display: { status: display.status, operationScope: display.operationScope },
  })
  return {
    mirror, release: () => { held.resolve({ ok: true, value: [account] }) }, show: (next: MembershipDisplay) => { display = next },
    holdDisplay: () => {
      const gate = Promise.withResolvers<undefined>()
      displayGate = gate.promise
      return () => { gate.resolve(undefined) }
    },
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
  ['a signed-in member', guest({ status: 'authenticated', identity: { memberId: 'member-b', maskedPhone: '139****0000' } })],
  ['a later revision of the same guest', guest({ revision: 4 })],
])('discards the held reply after the display changed to %s', async (_name, next) => {
  const { mirror, release, show } = await mirrorWithHeldChoices()
  const choices = mirror.getSavedLoginChoices()
  show(next)
  await mirror.load()
  release()
  expect(await choices).toEqual([])
})

it.each([
  { result: 'succeeded', rebound: true, expected: 1 },
  { result: 'succeeded', rebound: false, expected: 0 },
  { result: 'failed', rebound: true, expected: 0 },
])('observes only a verified owner transfer ($result, workspace rebound $rebound)', async ({ result, rebound, expected }) => {
  const record = vi.fn(() => { throw Error('observer unavailable') })
  const page = { location: new URL('dsh-app://app/'), get top() { return this } }
  Object.defineProperty(page, 'dshSessionObservation', { value: Object.freeze({ sequence: 15, record }) })
  vi.stubGlobal('window', page)
  try {
    let memberId = 'first'
    const display = () => guest({ status: 'authenticated', operationScope: memberId,
      identity: { memberId, maskedPhone: '138****0000' } })
    const rebindWorkspace = vi.fn(() => {
      expect(record).not.toHaveBeenCalled()
      return rebound
    })
    const membership = {
      getDisplay: async () => ({ ok: true, value: display() }),
      loginSaved: async () => {
        if (result === 'succeeded') memberId = 'second'
        return { ok: true, value: null }
      },
      getOperation: async (ref: MembershipOperationRef) => ({ ok: true, value: { ref, state: result, settledScope: memberId,
        ...(result === 'succeeded' ? { value: { kind: 'none' } } : { reason: 'MEMBERSHIP_LOGIN_DENIED' }) } }),
    }
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('remote', { membership })
    const mirror = new MembershipSessionDisplay(ctx, rebindWorkspace)
    await mirror.load()
    expect(record).not.toHaveBeenCalled()
    await mirror.loginSaved(account.id, 'first')
    expect(rebindWorkspace).toHaveBeenCalledTimes(result === 'succeeded' ? 1 : 0)
    if (expected) {
      expect(record.mock.calls).toEqual([['owner-changed', null, null, null]])
      expect(mirror.directoryAccess.getSnapshot()).toMatchObject({ allowed: true, ownerKey: 'second' })
      await mirror.load()
    }
    expect(record).toHaveBeenCalledTimes(expected)
    mirror.dispose()
  } finally {
    vi.unstubAllGlobals()
  }
})


it.each([
  { reply: { ok: true, value: { memberId: 'member-a', revision: 3, outcome: 'attempted' } }, expected: 'attempted' },
  { reply: { ok: 1, value: { memberId: 'member-a', revision: 3, outcome: 'attempted' } }, expected: 'failed' },
  { reply: { ok: true, value: { memberId: 'other', revision: 3, outcome: 'attempted' } }, expected: 'failed' },
  { reply: { ok: false, error: { code: 'membership/rejected', details: { reason: 'MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE' } } }, expected: 'unavailable' },
  { reply: { ok: false }, expected: 'failed' },
  { reply: null, expected: 'failed' },
])('checks usage recovery replies at the Remote boundary ($expected)', async ({ reply, expected }) => {
  const recoverUsage = vi.fn(() => Promise.resolve(reply))
  const { mirror } = await mirrorWithHeldChoices({
    display: guest({ status: 'authenticated', identity: { memberId: 'member-a', maskedPhone: '138****0000' } }),
    recoverUsage,
  })
  try {
    expect(await mirror.recoverUsage('member-a', 3)).toBe(expected)
    expect(recoverUsage).toHaveBeenCalledTimes(1)
  } finally {
    mirror.dispose()
  }
})


it.each([true, false])('keeps current access only for a notification with all four own fields (%s)', async (valid) => {
  const identityScope = 'a'.repeat(64)
  const { mirror, holdDisplay } = await mirrorWithHeldChoices({
    display: guest({ status: 'authenticated', notificationVersion: 1, identityScope,
      identity: { memberId: 'member-a', maskedPhone: '138****0000' } }),
    recoverUsage: () => Promise.reject(new Error('unrelated operation')),
  })
  const release = holdDisplay()
  try {
    const event = { status: 'authenticated', revision: 4, notificationVersion: 1, identityScope }
    const malformed = { 'identityScope,notificationVersion': true, revision: 4, status: 'authenticated' }
    Object.setPrototypeOf(malformed, event)
    mirror.changed(4, valid ? event : malformed)
    expect(mirror.directoryAccess.getSnapshot().allowed).toBe(valid)
  } finally {
    mirror.dispose()
    release()
  }
})
