import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareDesktopExtension } from '../src/extension-setup.ts'

// The installer seam is a packaged ESM file loaded by file URL at call time,
// so the spec materializes a real temp package tree with a recording installer.

const roots: string[] = []
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
  delete (globalThis as Record<string, unknown>).__extensionSetupCalls
})

interface SetupCall { resources: string, bridgePort: number, assertedDuringSetup: boolean }

function entryRootWithInstaller(installerBody: string): string {
  const root = mkdtempSync(join(tmpdir(), 'extension-setup-'))
  roots.push(root)
  const packageRoot = join(root, 'app', 'input', 'packages', 'dsh-ui-copy')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  mkdirSync(join(packageRoot, 'browser-extension'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(packageRoot, 'lib', 'extension-setup.js'), installerBody)
  return root
}

const recordingInstaller = `
export async function setupExtension(options) {
  options.assertActive()
  const calls = globalThis.__extensionSetupCalls ??= []
  calls.push({ resources: options.resources, bridgePort: options.bridgePort, assertedDuringSetup: true })
  return { status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: true, opened: false }
}
`

function calls(): SetupCall[] {
  return ((globalThis as Record<string, unknown>).__extensionSetupCalls ?? []) as SetupCall[]
}

it('rejects non-loopback or credentialed Host URLs before touching the installer', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  const assertActive = vi.fn()
  for (const url of [
    'https://127.0.0.1:19191',
    'http://localhost:19191',
    'http://0.0.0.0:19191',
    'http://user@127.0.0.1:19191',
    'http://:pw@127.0.0.1:19191',
    'http://127.0.0.1:0',
    'http://127.0.0.1',
  ]) {
    await expect(prepareDesktopExtension(root, url, assertActive)).rejects.toThrowError('EXTENSION_HOST_URL_INVALID')
  }
  // An out-of-range port is a WHATWG URL parse failure, rejected before the module's own check.
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:65536', assertActive)).rejects.toThrowError('Invalid URL')
  expect(calls()).toEqual([])
})

it('calls assertActive before loading the installer and stops when it throws', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  const assertActive = vi.fn(() => { throw new Error('HOST_NOT_READY') })
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', assertActive)).rejects.toThrowError('HOST_NOT_READY')
  expect(assertActive).toHaveBeenCalledTimes(1)
  expect(calls()).toEqual([])
})

it('passes only the validated loopback port and packaged resources to the installer', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  const assertActive = vi.fn()
  const result = await prepareDesktopExtension(root, 'http://127.0.0.1:19191', assertActive)
  expect(result).toEqual({ status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: true, opened: false })
  expect(calls()).toEqual([{
    resources: join(root, 'app', 'input', 'packages', 'dsh-ui-copy', 'browser-extension'),
    bridgePort: 19191,
    assertedDuringSetup: true,
  }])
  // Three by the module (before URL validation, after the installer import,
  // after setup) plus one by the installer's own contract inside setup.
  expect(assertActive).toHaveBeenCalledTimes(4)
})

it('rejects installer results that are not the prepared-file status with boolean flags', async () => {
  for (const bad of [
    { status: 'INSTALLED', chromeAvailable: true, opened: false },
    { status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: 'yes', opened: false },
    { status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: true, opened: 1 },
  ]) {
    const root = entryRootWithInstaller(`export async function setupExtension() { return ${JSON.stringify(bad)} }`)
    await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', vi.fn())).rejects.toThrowError('EXTENSION_SETUP_RESULT_INVALID')
  }
})

it('propagates an assertActive rejection after the import without invoking setup', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  let count = 0
  const assertActive = vi.fn(() => { count += 1; if (count === 2) throw new Error('APP_QUITTING') })
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', assertActive)).rejects.toThrowError('APP_QUITTING')
  expect(calls()).toEqual([])
})

it('fails loud when the packaged installer file is absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'extension-setup-missing-'))
  roots.push(root)
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', vi.fn())).rejects.toThrowError()
})
