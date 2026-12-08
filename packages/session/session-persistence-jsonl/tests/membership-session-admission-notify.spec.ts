import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as JsonlPlugin from '@deepseek-ai/dsh-session-persistence-jsonl'
// @ts-expect-error -- deliberate built-artifact smoke import; the runtime admission policy is the acceptance target.
import * as MembershipAdmission from '../../../../app/membership-session-persistence-admission.mjs'

const member = { platformOrigin: 'https://membership.example.test', memberId: 'member-a' }

it('does not treat a same-implementation membership notification as a new admission registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-membership-admission-notify-'))
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlPlugin, { root, compression: 'none' })
    await ctx.plugin({
      name: 'membership-owner',
      apply(ownerCtx) {
        ownerCtx.provide('membershipSession', {
          captureBusinessSession() {
            return { accountOwner: member, assertCurrent() {} }
          },
        })
      },
    })
    await ctx.plugin(MembershipAdmission)
    const admission = ctx.sessionPersistence.captureAdmission()
    // @ts-expect-error -- deliberate runtime service notification used to verify the actual admission policy.
    ctx.emit('internal/service', 'membershipSession')
    expect(() =>{  ctx.sessionPersistence.assertAdmission(admission) }).not.toThrow()
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})


it('rejects the old admission after the actual membership implementation is replaced', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-membership-admission-replace-'))
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlPlugin, { root, compression: 'none' })
    const ownerFiber = ctx.plugin({
      name: 'membership-owner',
      apply(ownerCtx) {
        ownerCtx.provide('membershipSession', {
          captureBusinessSession() {
            return { accountOwner: member, assertCurrent() {} }
          },
        })
      },
    })
    await ownerFiber
    await ctx.plugin(MembershipAdmission)
    const admission = ctx.sessionPersistence.captureAdmission()
    await ownerFiber.dispose()
    await ctx.plugin({
      name: 'membership-owner-replacement',
      apply(ownerCtx) {
        ownerCtx.provide('membershipSession', {
          captureBusinessSession() {
            return { accountOwner: member, assertCurrent() {} }
          },
        })
      },
    })
    expect(() =>{  ctx.sessionPersistence.assertAdmission(admission) }).toThrow()
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
