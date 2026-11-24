/** Decode and bind the public Apple provisioning profile required by the membership helper. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'

interface HelperProfileExpectation {
  readonly bundleId: string
  readonly teamId: string
  readonly entitlementsPath: string
}

export interface HuizuoHelperProfile {
  readonly bytes: number
  readonly sha256: string
  readonly uuid: string
  readonly expirationDate: string
}

function plistValue(input: string | Buffer, key: string, raw = false): unknown {
  const result = execFileSync('/usr/bin/plutil', ['-extract', key, raw ? 'raw' : 'json', '-o', '-', '--', '-'], {
    input, encoding: 'utf8', maxBuffer: 1024 * 1024,
  })
  return raw ? result.trim() : JSON.parse(result)
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('desktop helper profile: decoded value is not an object')
  }
  return value as Record<string, unknown>
}

function strings(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error('desktop helper profile: invalid string array')
  }
  return value as string[]
}

function profileTime(value: string): number {
  const time = Date.parse(value.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/u, '$1:$2'))
  if (!Number.isFinite(time)) throw new Error('desktop helper profile: invalid expiration date')
  return time
}

/**
 * Read one CMS profile without executing the helper or reading a store.
 * @param path - Regular public provisioning-profile file.
 * @param expected - Exact helper identity, Team and requested signing entitlements.
 * @returns Byte identity and public validity fields of the matched profile.
 */
export function readHuizuoHelperProfile(path: string, expected: HelperProfileExpectation): HuizuoHelperProfile {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 131072) {
    throw new Error('desktop helper profile: expected a bounded regular file')
  }
  const decoded = execFileSync('/usr/bin/security', ['cms', '-D', '-i', path], {
    encoding: 'utf8', maxBuffer: 1024 * 1024,
  })
  const profile = {
    UUID: plistValue(decoded, 'UUID', true),
    ApplicationIdentifierPrefix: strings(plistValue(decoded, 'ApplicationIdentifierPrefix')),
    TeamIdentifier: strings(plistValue(decoded, 'TeamIdentifier')),
    Platform: strings(plistValue(decoded, 'Platform')),
    ProvisionsAllDevices: plistValue(decoded, 'ProvisionsAllDevices', true),
    ExpirationDate: plistValue(decoded, 'ExpirationDate', true),
  }
  const entitlements = object(plistValue(decoded, 'Entitlements'))
  const requested = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', expected.entitlementsPath], {
    encoding: 'utf8', maxBuffer: 1024 * 1024,
  })) as Record<string, unknown>
  const applicationIdentifier = `${expected.teamId}.${expected.bundleId}`
  const profileGroups = strings(entitlements['keychain-access-groups'])
  const requestedGroups = strings(requested['keychain-access-groups'])
  if (typeof profile.UUID !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(profile.UUID)
    || JSON.stringify(profile.ApplicationIdentifierPrefix) !== JSON.stringify([expected.teamId])
    || JSON.stringify(profile.TeamIdentifier) !== JSON.stringify([expected.teamId])
    || JSON.stringify(profile.Platform) !== JSON.stringify(['OSX'])
    || profile.ProvisionsAllDevices !== 'true'
    || Object.keys(entitlements).sort().join(',') !== 'com.apple.application-identifier,com.apple.developer.team-identifier,keychain-access-groups'
    || entitlements['com.apple.application-identifier'] !== applicationIdentifier
    || entitlements['com.apple.developer.team-identifier'] !== expected.teamId
    || requested['com.apple.application-identifier'] !== applicationIdentifier
    || requested['com.apple.developer.team-identifier'] !== expected.teamId
    || requestedGroups.length === 0
    || requestedGroups.some(group => !profileGroups.includes(group) && !profileGroups.includes(`${expected.teamId}.*`))
    || typeof profile.ExpirationDate !== 'string' || profileTime(profile.ExpirationDate) <= Date.now()) {
    throw new Error('desktop helper profile: identity, entitlements, platform or validity differs')
  }
  const bytes = readFileSync(path)
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    uuid: profile.UUID, expirationDate: profile.ExpirationDate }
}
