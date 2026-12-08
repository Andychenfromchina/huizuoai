import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { withMacOSSigningKeychain } from '../scripts/macos-signing-keychain.mjs'

const environment = { CSC_LINK: '/signing.p12', CSC_KEY_PASSWORD: 'export-secret', DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example (TEAMID1234)' }
const USER_KEYCHAINS = ['/Users/example/Library/Keychains/login.keychain-db', '/Library/Keychains/System.keychain']
const keychainListOutput = `${USER_KEYCHAINS.map(path => `    "${path}"`).join('\n')}\n`
const runKeychainList = () => keychainListOutput

describe('temporary macOS signing identity', () => {
  it('scopes signing to the imported identity and removes credentials before invoking the build', async () => {
    const run = vi.fn<(command: string, args: string[]) => string>(runKeychainList)
    let keychain = ''
    await withMacOSSigningKeychain(environment, async (env) => {
      keychain = env.CSC_KEYCHAIN!
      expect(existsSync(dirname(keychain))).toBe(true)
      expect(env.CSC_LINK).toBeUndefined()
      expect(env.CSC_KEY_PASSWORD).toBeUndefined()
      expect(run.mock.calls.some(([command, args]) => command === '/usr/bin/codesign' && args.includes(keychain))).toBe(true)
      expect(run.mock.calls.at(-1)?.[1]).toContain('--verify')
    }, run)
    expect(run.mock.calls.at(-1)?.[1]).toEqual(['delete-keychain', keychain])
    expect(existsSync(dirname(keychain))).toBe(false)
    expect(environment.CSC_KEY_PASSWORD).toBe('export-secret')
    const create = run.mock.calls.find(([, args]) => args[0] === 'create-keychain')![1]
    const partition = run.mock.calls.find(([, args]) => args[0] === 'set-key-partition-list')![1]
    expect(partition[partition.indexOf('-k') + 1]).toBe(create[2])
    expect(create[2]).not.toBe(environment.CSC_KEY_PASSWORD)
    const searchListCalls = run.mock.calls.map(([, args]) => args).filter(args => args[0] === 'list-keychains')
    expect(searchListCalls).toEqual([
      ['list-keychains', '-d', 'user'],
      ['list-keychains', '-d', 'user', '-s', keychain, ...USER_KEYCHAINS],
      ['list-keychains', '-d', 'user', '-s', ...USER_KEYCHAINS],
    ])
    expect(run.mock.calls.findIndex(([, args]) => args[0] === 'list-keychains')).toBeLessThan(run.mock.calls.findIndex(([, args]) => args[0] === '--force'))
  })

  it.each(['import', '--force', 'build'])('cleans up and prevents subsequent work after %s fails', async (stage) => {
    const action = vi.fn(async () => { if (stage === 'build') throw Error('build failure') })
    const run = vi.fn<(command: string, args: string[]) => string>((_command, args) => {
      if (args[0] === stage) throw Error('tool failure')
      return keychainListOutput
    })
    await expect(withMacOSSigningKeychain(environment, action, run)).rejects.toThrow(/failure/u)
    const keychain = run.mock.calls[0]![1].at(-1)!
    expect(run.mock.calls.at(-1)?.[1]).toEqual(['delete-keychain', keychain])
    expect(existsSync(dirname(keychain))).toBe(false)
    expect(action).toHaveBeenCalledTimes(stage === 'build' ? 1 : 0)
  })

  it('allocates distinct keychains for overlapping invocations', async () => {
    const paths: string[] = []
    let release!: () => void
    const bothReady = new Promise<void>((resolve) => { release = resolve })
    const action = async (env: NodeJS.ProcessEnv) => {
      paths.push(env.CSC_KEYCHAIN!)
      if (paths.length === 2) release()
      await bothReady
      expect(paths.every(path => existsSync(dirname(path)))).toBe(true)
    }
    await Promise.all([
      withMacOSSigningKeychain(environment, action, runKeychainList),
      withMacOSSigningKeychain(environment, action, runKeychainList),
    ])
    expect(new Set(paths).size).toBe(2)
    expect(paths.every(path => !existsSync(dirname(path)))).toBe(true)
  })
})


describe('existing macOS signing keychain', () => {
  const keychain = USER_KEYCHAINS[0]!
  const certificateSha1 = '4B73C106B6E98E47E8EA2DA383BE8D0F7ADC9D18'
  const existing = {
    DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN: '1',
    DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN: keychain,
    DSH_DESKTOP_MACOS_CERTIFICATE_SHA1: certificateSha1,
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'yongjun chen (2U769JZG33)',
  }
  const certificateOutput = `SHA-1 hash: ${certificateSha1}\nkeychain: "${keychain}"\n`
  const forbiddenSecurityOperations = new Set([
    'create-keychain', 'unlock-keychain', 'set-keychain-settings', 'import',
    'set-key-partition-list', 'list-keychains', 'delete-keychain',
  ])

  function expectExistingKeychainUntouched(calls: readonly [command: string, args: string[]][]): void {
    const securityCalls = calls.filter(([command]) => command === '/usr/bin/security')
    expect(securityCalls.some(([, [operation]]) => operation !== undefined && forbiddenSecurityOperations.has(operation))).toBe(false)
  }

  it('requires the unique exact public certificate and scopes the owned probe without changing the keychain', async () => {
    const run = vi.fn<(command: string, args: string[]) => string>(() => certificateOutput)
    let probe = ''
    await withMacOSSigningKeychain(existing, async (env) => {
      probe = env.DSH_DESKTOP_MACOS_SIGNING_PROBE!
      expect(env.CSC_KEYCHAIN).toBe(keychain)
      expect(env.CSC_LINK).toBeUndefined()
      expect(env.CSC_KEY_PASSWORD).toBeUndefined()
      expect(existsSync(dirname(probe))).toBe(true)
    }, run)
    expect(existsSync(dirname(probe))).toBe(false)
    expect(run.mock.calls[0]).toEqual(['/usr/bin/security', [
      'find-certificate', '-a', '-c', 'Developer ID Application: yongjun chen (2U769JZG33)', '-Z', keychain,
    ]])
    expect(run.mock.calls.some(([command, args]) => command === '/usr/bin/codesign'
      && args[0] === '--force' && args.includes(keychain) && args.includes(probe))).toBe(true)
    expect(run.mock.calls.some(([command, args]) => command === '/usr/bin/codesign'
      && args[0] === '--verify' && args.includes('--strict') && args.includes(probe))).toBe(true)
    expectExistingKeychainUntouched(run.mock.calls)
  })

  it.each([
    ['duplicate', `${certificateOutput}${certificateOutput}`, /exactly one/u],
    ['mismatched', certificateOutput.replace(certificateSha1, 'A'.repeat(40)), /SHA-1/u],
    ['missing', '', /exactly one/u],
  ])('rejects a %s certificate before creating a probe or invoking packaging', async (_name, output, message) => {
    const run = vi.fn<(command: string, args: string[]) => string>(() => output)
    const action = vi.fn(async () => {})
    await expect(withMacOSSigningKeychain(existing, action, run)).rejects.toThrow(message)
    expect(action).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(1)
    expectExistingKeychainUntouched(run.mock.calls)
  })

  it.each(['--force', '--verify', 'build'])('cleans only the owned probe when %s fails', async (stage) => {
    const run = vi.fn<(command: string, args: string[]) => string>((command, args) => {
      if (command === '/usr/bin/codesign' && args[0] === stage) throw Error('probe failure')
      return certificateOutput
    })
    let probeDirectory = ''
    const action = vi.fn(async (env: NodeJS.ProcessEnv) => {
      probeDirectory = dirname(env.DSH_DESKTOP_MACOS_SIGNING_PROBE!)
      if (stage === 'build') throw Error('build failure')
    })
    await expect(withMacOSSigningKeychain(existing, action, run)).rejects.toThrow(/failure/u)
    expect(action).toHaveBeenCalledTimes(stage === 'build' ? 1 : 0)
    if (probeDirectory) expect(existsSync(probeDirectory)).toBe(false)
    expectExistingKeychainUntouched(run.mock.calls)
  })

  it.each([
    [{ DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN: '0' }, /must be 1/u],
    [{ DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN: 'relative.keychain' }, /absolute path/u],
    [{ DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN: '/tmp/../tmp/login.keychain-db' }, /absolute path/u],
    [{ DSH_DESKTOP_MACOS_CERTIFICATE_SHA1: certificateSha1.toLowerCase() }, /uppercase hexadecimal/u],
    [{ CSC_LINK: '/signing.p12' }, /mutually exclusive/u],
    [{ CSC_KEY_PASSWORD: '' }, /mutually exclusive/u],
  ])('rejects invalid existing-keychain configuration before running a tool', async (override, message) => {
    const run = vi.fn<(command: string, args: string[]) => string>(() => certificateOutput)
    const action = vi.fn(async () => {})
    await expect(withMacOSSigningKeychain({ ...existing, ...override }, action, run)).rejects.toThrow(message)
    expect(run).not.toHaveBeenCalled()
    expect(action).not.toHaveBeenCalled()
  })

  it('rejects orphaned existing-keychain fields when the explicit mode is absent', async () => {
    const run = vi.fn<(command: string, args: string[]) => string>(() => certificateOutput)
    await expect(withMacOSSigningKeychain({
      DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN: keychain,
      DSH_DESKTOP_MACOS_CERTIFICATE_SHA1: certificateSha1,
    }, async () => {}, run)).rejects.toThrow(/require DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN=1/u)
    expect(run).not.toHaveBeenCalled()
  })
})
