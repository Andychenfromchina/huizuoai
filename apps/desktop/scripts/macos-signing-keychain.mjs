/** Own a temporary PKCS#12 signing identity for one macOS packaging invocation. */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

/**
 * Execute a credential-bearing Apple command without exposing arguments or tool output on failure.
 * @param {string} command Absolute executable path.
 * @param {string[]} args Command arguments, potentially containing secrets.
 * @returns {string} Command standard output, needed when the caller reads a security query.
 */
function execute(command, args) {
  try {
    return execFileSync(command, args, { stdio: 'pipe', timeout: 120_000, encoding: 'utf8' })
  }
  catch (error) {
    // execFile errors contain the command line, including private-key passwords.
    throw new Error(`desktop macOS signing: ${command} ${args[0]} failed; check certificate, password, and signing access`)
  }
}

/**
 * Read the user's keychain search list so this invocation can extend and later restore it.
 * @param {(command: string, args: string[]) => string} run Apple command executor.
 * @returns {string[]} Keychain paths on the user search list.
 */
function readUserKeychains(run) {
  const output = run('/usr/bin/security', ['list-keychains', '-d', 'user'])
  if (typeof output !== 'string') {
    throw new Error('desktop macOS signing: the user keychain search list could not be read')
  }
  return output.split('\n').map(line => line.trim().replace(/^"|"$/gu, '')).filter(path => path !== '')
}

/**
 * Select either an owned temporary p12 keychain or an explicitly pinned existing keychain.
 * Both modes sign and verify an owned probe before work and remove only that probe afterward.
 * The p12 mode restores the search list and deletes its temporary keychain; existing-keychain mode
 * never unlocks, imports, changes access or search settings, or deletes the selected keychain.
 * Abrupt process termination requires the CI runner to clean its temporary directory.
 * @param {NodeJS.ProcessEnv} environment Validated p12 credentials or explicit existing-keychain settings.
 * @param {(environment: NodeJS.ProcessEnv) => Promise<void>} action All signing work, settled before cleanup.
 * @param {(command: string, args: string[]) => string} run Apple command executor.
 * @returns {Promise<void>} Resolves after work and cleanup; rejects on setup, work, or cleanup failure.
 */
export async function withMacOSSigningKeychain(environment, action, run = execute) {
  const existingMode = environment.DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN
  if (existingMode !== undefined && existingMode !== '1') {
    throw new Error('desktop macOS signing: DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN must be 1')
  }
  const security = args => run('/usr/bin/security', args)
  if (existingMode === '1') {
    const keychain = environment.DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN
    const certificateSha1 = environment.DSH_DESKTOP_MACOS_CERTIFICATE_SHA1
    if (!keychain || !isAbsolute(keychain) || resolve(keychain) !== keychain) {
      throw new Error('desktop macOS signing: the existing keychain must be a normalized absolute path')
    }
    if (!certificateSha1 || !/^[A-F0-9]{40}$/u.test(certificateSha1)) {
      throw new Error('desktop macOS signing: DSH_DESKTOP_MACOS_CERTIFICATE_SHA1 must contain 40 uppercase hexadecimal characters')
    }
    if (environment.CSC_LINK !== undefined || environment.CSC_KEY_PASSWORD !== undefined) {
      throw new Error('desktop macOS signing: existing-keychain mode is mutually exclusive with CSC_LINK and CSC_KEY_PASSWORD')
    }
    const qualifier = environment.DSH_DESKTOP_MACOS_SIGNING_IDENTITY
    if (!qualifier) throw new Error('desktop macOS signing: DSH_DESKTOP_MACOS_SIGNING_IDENTITY is required')
    const identity = `Developer ID Application: ${qualifier}`
    const output = security(['find-certificate', '-a', '-c', identity, '-Z', keychain])
    if (typeof output !== 'string') throw new Error('desktop macOS signing: the existing certificate query returned no metadata')
    const fingerprints = [...output.matchAll(/^SHA-1 hash: ([A-F0-9]{40})$/gmu)].map(match => match[1])
    if (fingerprints.length !== 1) {
      throw new Error('desktop macOS signing: the existing keychain must contain exactly one matching Developer ID certificate')
    }
    if (fingerprints[0] !== certificateSha1) {
      throw new Error('desktop macOS signing: the existing certificate SHA-1 does not match the approved public identity')
    }
    const directory = mkdtempSync(join(tmpdir(), 'dsh-macos-signing-'))
    try {
      const probe = join(directory, 'probe')
      run('/bin/cp', ['/usr/bin/true', probe])
      run('/usr/bin/codesign', ['--force', '--sign', identity, '--keychain', keychain, '--timestamp', '--options', 'runtime', probe])
      run('/usr/bin/codesign', ['--verify', '--strict', probe])
      const childEnvironment = { ...environment, CSC_KEYCHAIN: keychain, DSH_DESKTOP_MACOS_SIGNING_PROBE: probe }
      delete childEnvironment.CSC_LINK
      delete childEnvironment.CSC_KEY_PASSWORD
      await action(childEnvironment)
    } finally {
      // Only this invocation's probe directory is owned; never delete or reconfigure the existing keychain.
      rmSync(directory, { recursive: true, force: true })
    }
    return
  }
  if (environment.DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN !== undefined || environment.DSH_DESKTOP_MACOS_CERTIFICATE_SHA1 !== undefined) {
    throw new Error('desktop macOS signing: existing keychain fields require DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN=1')
  }
  const certificate = environment.CSC_LINK
  const exportPassword = environment.CSC_KEY_PASSWORD
  if (!certificate || exportPassword === undefined) throw new Error('desktop macOS signing: CSC_LINK and CSC_KEY_PASSWORD are required')
  const directory = mkdtempSync(join(tmpdir(), 'dsh-macos-signing-'))
  const keychain = join(directory, 'signing.keychain-db')
  const password = randomBytes(32).toString('base64')
  let created = false
  let previousKeychains
  try {
    security(['create-keychain', '-p', password, keychain])
    created = true
    security(['unlock-keychain', '-p', password, keychain])
    security(['set-keychain-settings', keychain])
    security(['import', certificate, '-k', keychain, '-P', exportPassword, '-T', '/usr/bin/codesign', '-T', '/usr/bin/productbuild'])
    security(['set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain])
    // codesign ignores --keychain unless that file is also on the search list
    // (https://github.com/electron-userland/electron-builder/issues/1457).
    previousKeychains = readUserKeychains(run)
    security(['list-keychains', '-d', 'user', '-s', keychain, ...previousKeychains])
    const probe = join(directory, 'probe')
    run('/bin/cp', ['/usr/bin/true', probe])
    run('/usr/bin/codesign', ['--force', '--sign', `Developer ID Application: ${environment.DSH_DESKTOP_MACOS_SIGNING_IDENTITY}`, '--keychain', keychain, '--timestamp', '--options', 'runtime', probe])
    run('/usr/bin/codesign', ['--verify', '--strict', probe])
    const childEnvironment = { ...environment, CSC_KEYCHAIN: keychain, DSH_DESKTOP_MACOS_SIGNING_PROBE: probe }
    delete childEnvironment.CSC_LINK
    delete childEnvironment.CSC_KEY_PASSWORD
    await action(childEnvironment)
  } finally {
    try {
      if (previousKeychains !== undefined) security(['list-keychains', '-d', 'user', '-s', ...previousKeychains])
      if (created) security(['delete-keychain', keychain])
    }
    finally { rmSync(directory, { recursive: true, force: true }) }
  }
}
