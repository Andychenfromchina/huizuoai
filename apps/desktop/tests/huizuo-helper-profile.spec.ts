import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHuizuoHelperProfile } from '../src/huizuo-helper-profile.ts'

const root = resolve(import.meta.dirname, '../../..')
const profile = join(root, 'apps/desktop/resources/membership-helper-embedded.provisionprofile')
const entitlementsPath = join(root, 'apps/desktop/resources/membership-helper-entitlements.plist')
const expected = { bundleId: 'ai.baishang.desktop.membership-store', teamId: '2U769JZG33', entitlementsPath }
const temporary: string[] = []
afterEach(() => { while (temporary.length > 0) rmSync(temporary.pop()!, { recursive: true, force: true }) })

describe('Huizuo membership helper provisioning profile', () => {
  it('binds the exact Apple profile without launching the helper or opening a store', () => {
    expect(readHuizuoHelperProfile(profile, expected)).toEqual({
      bytes: 12400, sha256: 'f70d6718c0ff85ab4fc71136193d58836d7a8c1716398e42d9d4adbfe662a9a3',
      uuid: 'c911517c-dca0-41a7-94b9-40fb62b264b1', expirationDate: '2044-09-24T10:49:03Z',
    })
  })

  it('rejects a missing, malformed, or wrong-team profile', () => {
    const directory = mkdtempSync(join(root, '.huizuo-profile-test-'))
    temporary.push(directory)
    const missing = join(directory, 'missing.provisionprofile')
    expect(() => readHuizuoHelperProfile(missing, expected)).toThrow()
    const malformed = join(directory, 'malformed.provisionprofile')
    writeFileSync(malformed, readFileSync(profile))
    writeFileSync(malformed, 'not a CMS profile')
    expect(() => readHuizuoHelperProfile(malformed, expected)).toThrow()
    expect(() => readHuizuoHelperProfile(profile, { ...expected, teamId: 'AAAAAAAAAA' })).toThrow('identity, entitlements, platform or validity differs')
    const copied = join(directory, 'copied.provisionprofile')
    copyFileSync(profile, copied)
    expect(readHuizuoHelperProfile(copied, expected).sha256).toBe(expectedProfileSha())
  })
})

function expectedProfileSha(): string {
  return 'f70d6718c0ff85ab4fc71136193d58836d7a8c1716398e42d9d4adbfe662a9a3'
}
