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

interface SetupCall { resources: string; bridgePort: number; assertedDuringSetup: boolean }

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

const preparedResult = {
  status: 'PENDING_MANUAL_LOAD_UNPACKED',
  extensionVersion: '0.1.4',
  treeSha256: 'a'.repeat(64),
  bridgePort: 19191,
  extensionPath: '/prepared/extension',
  installationRoot: '/prepared',
  instructionsPath: '/prepared/instructions.html',
  reused: false,
  chromeAvailable: true,
  opened: false,
  openErrors: [],
  distributionChannel: 'PENDING_VERIFICATION',
  packagedChannel: 'BUNDLED_DESKTOP_PACKAGE',
  bundleMatch: 'MATCH',
  bundleMatchEvidence: { state: 'MATCH', differing: [], extra: [] },
  connection: 'UNVERIFIED',
  loaded: 'UNVERIFIED',
  connected: 'UNVERIFIED',
  oldExtension: 'LEFT_UNCHANGED_NOT_INSPECTED',
  mainProgramAffected: false,
  migration: {
    previousInstallation: 'NOT_INSPECTED',
    targetDirectory: '/prepared/extension',
    rollback: 'DEACTIVATE_NEW_COPY_AND_RESTORE_PREVIOUS_DIRECTORY',
    preparedOnce: true,
  },
  message: 'prepared files; manual loading is still required',
}

const recordingInstaller = `
const prepared = ${JSON.stringify(preparedResult)}
export async function setupExtension(options) {
  options.assertActive()
  const calls = globalThis.__extensionSetupCalls ??= []
  calls.push({ resources: options.resources, bridgePort: options.bridgePort, assertedDuringSetup: true })
  return { ...prepared, bridgePort: options.bridgePort }
}
`

function installerReturning(result: unknown): string {
  return `export async function setupExtension() { return ${JSON.stringify(result)} }`
}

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
    await expect(prepareDesktopExtension(root, url, assertActive)).rejects.toThrow('EXTENSION_HOST_URL_INVALID')
  }
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:65536', assertActive)).rejects.toThrow('Invalid URL')
  expect(calls()).toEqual([])
})

it('calls assertActive before loading the installer and stops when it throws', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  const assertActive = vi.fn(() => { throw new Error('HOST_NOT_READY') })
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', assertActive)).rejects.toThrow('HOST_NOT_READY')
  expect(assertActive).toHaveBeenCalledTimes(1)
  expect(calls()).toEqual([])
})

it('passes the validated port and preserves the complete prepared-file result', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  const assertActive = vi.fn()
  const result = await prepareDesktopExtension(root, 'http://127.0.0.1:19191', assertActive)
  expect(result).toEqual(preparedResult)
  expect(calls()).toEqual([{
    resources: join(root, 'app', 'input', 'packages', 'dsh-ui-copy', 'browser-extension'),
    bridgePort: 19191,
    assertedDuringSetup: true,
  }])
  expect(assertActive).toHaveBeenCalledTimes(4)
})

it('preserves independent channels and per-file differences without inferring Chrome state', async () => {
  for (const bundleMatchEvidence of [
    { state: 'NAME_ONLY_DIFFERENCE', differing: ['manifest.json'], extra: [], changedFields: ['version_name'] },
    { state: 'CONTENT_DIFFERENCE', differing: ['content.js'], extra: ['unexpected.js'] },
    { state: 'PENDING_VERIFICATION', reason: 'INSTALLED_FILE_UNREADABLE', path: 'content.js' },
  ]) {
    const root = entryRootWithInstaller(installerReturning({ ...preparedResult,
      bundleMatch: bundleMatchEvidence.state, bundleMatchEvidence }))
    const result = await prepareDesktopExtension(root, 'http://127.0.0.1:19191', vi.fn())
    expect(result.bundleMatch).toBe(bundleMatchEvidence.state)
    expect(result.bundleMatchEvidence).toEqual(bundleMatchEvidence)
    expect(result.distributionChannel).toBe('PENDING_VERIFICATION')
    expect(result.connection).toBe('UNVERIFIED')
    expect(result.loaded).toBe('UNVERIFIED')
    expect(result.connected).toBe('UNVERIFIED')
    expect(result.migration.rollback).toBe('DEACTIVATE_NEW_COPY_AND_RESTORE_PREVIOUS_DIRECTORY')
  }
})

it('rejects inconsistent installer results at the dynamic module boundary', async () => {
  for (const bad of [
    { ...preparedResult, status: 'INSTALLED' },
    { ...preparedResult, chromeAvailable: 'yes' },
    { ...preparedResult, opened: 1 },
    { ...preparedResult, bridgePort: 3080 },
    { ...preparedResult, bundleMatchEvidence: { state: 'CONTENT_DIFFERENCE' } },
    { ...preparedResult, connection: 'CONNECTED' },
    { ...preparedResult, migration: { ...preparedResult.migration, preparedOnce: false } },
  ]) {
    const root = entryRootWithInstaller(installerReturning(bad))
    await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', vi.fn())).rejects.toThrow('EXTENSION_SETUP_RESULT_INVALID')
  }
})

it('propagates an assertActive rejection after the import without invoking setup', async () => {
  const root = entryRootWithInstaller(recordingInstaller)
  let count = 0
  const assertActive = vi.fn(() => { count += 1; if (count === 2) throw new Error('APP_QUITTING') })
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', assertActive)).rejects.toThrow('APP_QUITTING')
  expect(calls()).toEqual([])
})

it('rejects an installer module with a non-callable setup export', async () => {
  const root = entryRootWithInstaller('export const setupExtension = true')
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', vi.fn())).rejects.toThrow('EXTENSION_SETUP_MODULE_INVALID')
})

it('fails loud when the packaged installer file is absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'extension-setup-missing-'))
  roots.push(root)
  await expect(prepareDesktopExtension(root, 'http://127.0.0.1:19191', vi.fn())).rejects.toThrow()
})
