import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import vm from 'node:vm'
import { afterEach, expect, it } from 'vitest'

// The bootstrap module runs its path policy at import time against the real
// filesystem, so the spec evaluates the shipped source in a vm sandbox with a
// stubbed Electron app, mirroring the R71 isolation test's approach.

const source = readFileSync(new URL('../src/data-root-bootstrap.ts', import.meta.url), 'utf8')

const roots: string[] = []
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
})

function sandbox(argv: string[], nativeUserData: string, ready = false, nativeAppData = dirname(nativeUserData), packaged = true) {
  const assigned: { paths: Record<string, string>; logs?: string } = { paths: {} }
  const app = {
    isPackaged: packaged,
    isReady: () => ready,
    getPath(name: string) {
      if (name === 'userData') return nativeUserData
      if (name === 'appData') return nativeAppData
      throw new Error(`unexpected getPath: ${name}`)
    },
    setPath(name: string, value: string) { assigned.paths[name] = value },
    setAppLogsPath(value: string) { assigned.logs = value },
  }
  const transformed = stripTypeScriptTypes(
    source.replace(/^import .*$/gm, '').replace(/^export /gm, ''),
    { mode: 'transform' },
  )
  const context = {
    app,
    process: { argv, getuid: process.getuid?.bind(process) },
    lstatSync, mkdirSync, dirname, isAbsolute, join, normalize,
  }
  const run = () => {
    const result: unknown = vm.runInNewContext(`${transformed}\n;({ appData, strictLocalAcceptance })`, context)
    if (typeof result !== 'object' || result === null || !('appData' in result) || typeof result.appData !== 'string'
      || !('strictLocalAcceptance' in result) || typeof result.strictLocalAcceptance !== 'boolean') throw new Error('Invalid bootstrap result')
    return result
  }
  return { assigned, run }
}

function tempRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'data-root-bootstrap-')))
  roots.push(root)
  return root
}

it('derives the branded profile root from native userData with private 0700 directories', () => {
  const cwd = tempRoot()
  const { assigned, run } = sandbox(['node', 'main'], join(cwd, 'Electron'))
  const result = run()
  const profile = join(cwd, 'BaishangAI', 'official-electron', 'profile-v1')
  expect(result.appData).toBe(cwd)
  expect(result.strictLocalAcceptance).toBe(false)
  expect(assigned.paths.userData).toBe(profile)
  const { sessionData, crashDumps } = assigned.paths
  if (sessionData === undefined || crashDumps === undefined || assigned.logs === undefined) throw new Error('application paths were not assigned')
  expect(sessionData).toBe(join(profile, 'session-data'))
  expect(crashDumps).toBe(join(profile, 'crash-dumps'))
  expect(assigned.logs).toBe(join(profile, 'logs'))
  for (const path of [profile, sessionData, crashDumps, assigned.logs]) {
    expect(statSync(path).mode & 0o777, path).toBe(0o700)
  }
  expect(lstatSync(join(profile, 'baishang-electron-v1'), { throwIfNoEntry: false })).toBeUndefined()
})

it('keeps the user data selected by the unpackaged development launcher', () => {
  const root = tempRoot()
  const { assigned, run } = sandbox(['node', 'main'], join(root, 'electron-user-data'), false, root, false)
  run()
  expect(assigned.paths).toEqual({})
  expect(lstatSync(join(root, 'BaishangAI'), { throwIfNoEntry: false })).toBeUndefined()
})

it('uses canonical appData when the native userData is scoped', () => {
  const cwd = tempRoot()
  const { assigned, run } = sandbox(['node', 'main'], join(cwd, '@deepseek-ai', 'dsh-desktop'), false, cwd)
  const result = run()
  expect(result.appData).toBe(cwd)
  expect(assigned.paths.userData).toBe(join(cwd, 'BaishangAI', 'official-electron', 'profile-v1'))
})

it('strict-local acceptance pre-creates the harness data root layout', () => {
  const cwd = tempRoot()
  const { assigned, run } = sandbox(['node', 'main', '--baishang-local-acceptance=strict-local'], join(cwd, 'Electron'))
  const result = run()
  const userData = join(cwd, 'BaishangAI', 'official-electron', 'local-acceptance-v1')
  expect(result.strictLocalAcceptance).toBe(true)
  expect(assigned.paths.userData).toBe(userData)
  const dataRoot = join(userData, 'baishang-electron-v1')
  for (const path of [dataRoot, join(dataRoot, 'harness'), join(dataRoot, 'workspace'), join(dataRoot, 'harness', 'profiles'), join(dataRoot, 'harness', 'profiles', 'desktop')]) {
    expect(statSync(path).mode & 0o777, path).toBe(0o700)
  }
})

it('rejects acceptance flags that are not exactly one strict-local switch', () => {
  const cwd = tempRoot()
  expect(() => sandbox(['node', 'main', '--baishang-local-acceptance=strict-local', '--baishang-local-acceptance=strict-local'], join(cwd, 'Electron')).run())
    .toThrow(/local acceptance requires exactly --baishang-local-acceptance=strict-local/)
  expect(() => sandbox(['node', 'main', '--baishang-local-acceptance'], join(cwd, 'Electron')).run())
    .toThrow(/local acceptance requires exactly --baishang-local-acceptance=strict-local/)
  expect(() => sandbox(['node', 'main', '--baishang-local-acceptance=other'], join(cwd, 'Electron')).run())
    .toThrow(/local acceptance requires exactly --baishang-local-acceptance=strict-local/)
})

it('refuses to initialize after the app is ready', () => {
  const cwd = tempRoot()
  expect(() => sandbox(['node', 'main'], join(cwd, 'Electron'), true).run())
    .toThrow(/initialization must precede ready/)
})

it('rejects a relative or non-normalized native userData path', () => {
  expect(() => sandbox(['node', 'main'], 'relative/user-data').run())
    .toThrow(/native appData must be an absolute normalized path/)
  expect(() => sandbox(['node', 'main'], '/tmp/../tmp/user-data').run())
    .toThrow(/native appData must be an absolute normalized path/)
})

it('rejects symlinked brand or product directories instead of resolving through them', () => {
  const cwd = tempRoot()
  const elsewhere = join(tempRoot(), 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, join(cwd, 'BaishangAI'))
  expect(() => sandbox(['node', 'main'], join(cwd, 'Electron')).run())
    .toThrow(/directory must not be a link or other file/)
  expect(lstatSync(join(cwd, 'BaishangAI')).isSymbolicLink()).toBe(true)
})

it('rejects an existing private directory with loose permissions', () => {
  const cwd = tempRoot()
  const profile = join(cwd, 'BaishangAI', 'official-electron', 'profile-v1')
  mkdirSync(profile, { recursive: true, mode: 0o755 })
  expect(() => sandbox(['node', 'main'], join(cwd, 'Electron')).run())
    .toThrow(/private directory must belong to the current uid with mode 0700/)
})

it('reuses already conforming directories without failing', () => {
  const cwd = tempRoot()
  const first = sandbox(['node', 'main'], join(cwd, 'Electron'))
  first.run()
  expect(() => sandbox(['node', 'main'], join(cwd, 'Electron')).run()).not.toThrow()
})
