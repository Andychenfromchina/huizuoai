import { describe, expect, it } from 'vitest'
import { resolveMembershipLaunchPaths } from '../src/index.ts'

describe('Desktop Host product launch selection', () => {
  it('keeps an upstream runtime launch outside membership startup', () => {
    expect(resolveMembershipLaunchPaths(['node', 'host', '/runtime', '/profile'])).toBeUndefined()
  })

  it('requires all three trusted paths for a product launch', () => {
    expect(resolveMembershipLaunchPaths(['node', 'host', '/runtime', '/profile', '', '', '', '/entry', '/resources', '/workspace']))
      .toEqual({ entryRoot: '/entry', resourcesRoot: '/resources', workspaceRoot: '/workspace' })
    expect(() => resolveMembershipLaunchPaths(['node', 'host', '/runtime', '/profile', '', '', '', 'relative', '/resources', '/workspace']))
      .toThrow('trusted launch path is required')
    expect(() => resolveMembershipLaunchPaths(['node', 'host', '/runtime', '/profile', '', '', '', '/entry', '/resources']))
      .toThrow('trusted launch path is required')
  })
})
