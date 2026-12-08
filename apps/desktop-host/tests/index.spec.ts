import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Entry wiring is exercised through a real spawned Host process without an IPC channel; every case
// fails before profile boot effects, so no membership business, credential, or network path runs.
const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
const hostPackageDir = fileURLToPath(new URL('..', import.meta.url))

interface LaunchResult {
  status: number | null
  stderr: string
}

function launch(args: string[], env: NodeJS.ProcessEnv = {}): LaunchResult {
  const result = spawnSync(process.execPath, ['--import', 'tsx/esm', entry, ...args], {
    cwd: hostPackageDir,
    encoding: 'utf8',
    timeout: 60_000,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
  })
  return { status: result.status, stderr: result.stderr }
}

function fixtureProfile(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop', private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
  }, undefined, 2) + '\n')
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-desktop-host-index-'))
}

describe('desktop-host entry wiring', () => {
  it('rejects an unknown trailing launch option before any startup effect', () => {
    const root = tempRoot()
    try {
      const result = launch([
        join(root, 'runtime'), join(root, 'project'), '', '', '', join(root, 'entry'), join(root, 'resources'), join(root, 'workspace'),
        '--bogus-option',
      ])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('DESKTOP_LOCAL_ACCEPTANCE_MODE_INVALID')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('rejects a strict-local launch whose paths differ from the acceptance root', () => {
    const root = tempRoot()
    try {
      const result = launch([
        join(root, 'runtime'), join(root, 'project'), '', '', '', join(root, 'entry'), join(root, 'resources'), join(root, 'workspace'),
        '--baishang-local-acceptance=strict-local',
      ], { DSH_DESKTOP_ACCEPTANCE_ROOT: join(root, 'acceptance') })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('fails loud on an unreadable profile directory in normal mode', () => {
    const root = tempRoot()
    try {
      const result = launch([
        join(root, 'runtime'), join(root, 'missing-project'), '', '', '', join(root, 'entry'), join(root, 'resources'), join(root, 'workspace'),
      ])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('failed to read profile manifest')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('rejects a non-absolute membership entry root after the profile loads', () => {
    const root = tempRoot()
    try {
      const projectDir = join(root, 'project')
      fixtureProfile(projectDir)
      const result = launch([
        join(root, 'runtime'), projectDir, '', '', '', 'relative/entry', join(root, 'resources'), join(root, 'workspace'),
      ])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('desktop membership: trusted launch path is required')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('reaches the membership startup seam and fails loud when the module is absent', () => {
    const root = tempRoot()
    try {
      const projectDir = join(root, 'project')
      fixtureProfile(projectDir)
      const result = launch([
        join(root, 'runtime'), projectDir, '', '', '', join(root, 'entry'), join(root, 'resources'), join(root, 'workspace'),
      ])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('electron-membership-startup.mjs')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('rejects a non-callable product startup export before profile boot', () => {
    const root = tempRoot()
    try {
      const projectDir = join(root, 'project')
      const entry = join(root, 'entry')
      fixtureProfile(projectDir)
      mkdirSync(join(entry, 'app'), { recursive: true })
      writeFileSync(join(entry, 'app/electron-membership-startup.mjs'), 'export const createElectronMembershipStartup = null')
      const result = launch([join(root, 'runtime'), projectDir, '', '', '', entry, join(root, 'resources'), join(root, 'workspace')])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('packaged startup export is unavailable')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform !== 'darwin')('accepts exact strict-local paths and reaches the membership seam', () => {
    const root = tempRoot()
    try {
      const acceptanceRoot = join(root, 'acceptance')
      const dataRoot = join(acceptanceRoot, 'baishang-electron-v1')
      const projectDir = join(dataRoot, 'harness', 'profiles', 'desktop')
      fixtureProfile(projectDir)
      const result = launch([
        join(root, 'runtime'), projectDir, '', '', '', join(root, 'entry'), join(root, 'resources'), join(dataRoot, 'workspace'),
        '--baishang-local-acceptance=strict-local',
      ], { DSH_DESKTOP_ACCEPTANCE_ROOT: acceptanceRoot, DSH_HOME: join(dataRoot, 'harness') })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('electron-membership-startup.mjs')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
