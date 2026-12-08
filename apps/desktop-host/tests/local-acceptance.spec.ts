import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertLocalAcceptancePaths, desktopAcceptanceRoot, parseLocalAcceptanceMode } from '../src/local-acceptance.ts'

describe('parseLocalAcceptanceMode', () => {
  it('selects normal mode when the launcher passes no option', () => {
    expect(parseLocalAcceptanceMode(['node', 'host', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])).toBe('normal')
  })

  it('selects strict-local only for the exact literal at argv[10]', () => {
    expect(parseLocalAcceptanceMode(['node', 'host', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h',
      '--baishang-local-acceptance=strict-local'])).toBe('strict-local')
  })

  it.each([
    ['unknown option', ['--baishang-local-acceptance=normal']],
    ['bare flag', ['--baishang-local-acceptance']],
    ['duplicated option', ['--baishang-local-acceptance=strict-local', '--baishang-local-acceptance=strict-local']],
    ['trailing argument', ['--baishang-local-acceptance=strict-local', 'extra']],
  ])('rejects %s', (_label, options) => {
    expect(() => parseLocalAcceptanceMode(['node', 'host', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', ...options]))
      .toThrow('DESKTOP_LOCAL_ACCEPTANCE_MODE_INVALID')
  })
})

describe('desktopAcceptanceRoot', () => {
  it('keeps normal member startup on its original paths', () => {
    expect(desktopAcceptanceRoot('normal', {}, 'darwin')).toBeUndefined()
  })

  it('limits the dedicated root to strict-local on macOS', () => {
    expect(desktopAcceptanceRoot('strict-local', {}, 'linux')).toBeUndefined()
    expect(desktopAcceptanceRoot('strict-local', {}, 'win32')).toBeUndefined()
    expect(desktopAcceptanceRoot('strict-local', {}, 'darwin'))
      .toBe(join(homedir(), 'Library', 'Application Support', 'BaishangAI', 'official-electron', 'local-acceptance-v1'))
  })

  it('honors an explicit acceptance root override', () => {
    expect(desktopAcceptanceRoot('strict-local', { DSH_DESKTOP_ACCEPTANCE_ROOT: '/tmp/acceptance' }, 'darwin')).toBe('/tmp/acceptance')
  })
})

describe('assertLocalAcceptancePaths', () => {
  const root = '/tmp/acceptance'
  const dataRoot = join(root, 'baishang-electron-v1')
  const strictPaths = {
    projectDir: join(dataRoot, 'harness', 'profiles', 'desktop'),
    workspaceRoot: join(dataRoot, 'workspace'),
    dshHome: join(dataRoot, 'harness'),
  }

  it('accepts the launcher-fixed strict-local paths', () => {
    expect(() =>{  assertLocalAcceptancePaths('strict-local', strictPaths, root) }).not.toThrow()
  })

  it('rejects strict-local without an approved platform root', () => {
    expect(() =>{  assertLocalAcceptancePaths('strict-local', strictPaths, undefined) })
      .toThrow('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
  })

  it.each(['projectDir', 'workspaceRoot', 'dshHome'] as const)('rejects a strict-local %s that differs', (key) => {
    expect(() =>{  assertLocalAcceptancePaths('strict-local', { ...strictPaths, [key]: join(root, 'elsewhere') }, root) })
      .toThrow('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
  })

  it('rejects normal-mode absolute paths inside the acceptance directory', () => {
    expect(() =>{  assertLocalAcceptancePaths('normal',
      { projectDir: join(root, 'x'), workspaceRoot: undefined, dshHome: '/opt/dsh' }, root) })
      .toThrow('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
    expect(() =>{  assertLocalAcceptancePaths('normal',
      { projectDir: undefined, workspaceRoot: undefined, dshHome: root }, root) })
      .toThrow('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
  })

  it('accepts normal mode without an acceptance root or with outside paths', () => {
    expect(() =>{  assertLocalAcceptancePaths('normal', strictPaths, undefined) }).not.toThrow()
    expect(() =>{  assertLocalAcceptancePaths('normal',
      { projectDir: '/opt/project', workspaceRoot: undefined, dshHome: '/opt/dsh' }, root) }).not.toThrow()
  })
})
