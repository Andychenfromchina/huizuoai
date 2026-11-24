import { describe, expect, it } from 'vitest'
import { desktopMembershipWorkspace } from '../src/product-startup.ts'

describe('desktop product startup entry', () => {
  it('selects only the explicitly marked membership workspace', () => {
    expect(desktopMembershipWorkspace({})).toBe(false)
    expect(desktopMembershipWorkspace({ huizuoMembership: true })).toBe(true)
    expect(() => desktopMembershipWorkspace({ huizuoMembership: false })).toThrow('invalid membership entry marker')
    expect(() => desktopMembershipWorkspace(null)).toThrow('invalid application manifest')
  })
})
