// stage1-r53 migration note: adapted from the R71 source tree
// (tests/migration/r71-local-runtime-isolation.test.mjs, sha256 23ee17bf…).
// The only change is the three under-test module locations: the R71 tree keeps
// the harness under core/, the candidate keeps it at the repository root.
// All assertions are byte-identical to the R71 gate.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { join, dirname, isAbsolute, normalize } from 'node:path'
import { tmpdir } from 'node:os'
import { stripTypeScriptTypes } from 'node:module'
import { lstatSync, mkdirSync } from 'node:fs'
import { desktopHostPort } from '../../apps/desktop-host/src/launch-port.ts'
import { assertLocalAcceptancePaths, desktopAcceptanceRoot } from '../../apps/desktop-host/src/local-acceptance.ts'

test('R71 isolation: an explicit Host port is bounded and the default is unchanged', () => {
  assert.equal(desktopHostPort({}), '19387')
  assert.equal(desktopHostPort({ DSH_DESKTOP_HOST_PORT: '59387' }), '59387')
  for (const value of ['', '0', '-1', '1.5', '65536', '19387x', ' 1234', '１２３']) {
    assert.throws(() => desktopHostPort({ DSH_DESKTOP_HOST_PORT: value }), /DSH_DESKTOP_HOST_PORT/)
  }
})

test('R71 isolation: the real bootstrap derives appData from native userData', t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'r71-desktop-root-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const source = readFileSync(new URL('../../apps/desktop/src/data-root-bootstrap.ts', import.meta.url), 'utf8')
  const assigned = { paths: {}, logs: undefined }
  const app = {
    isReady: () => false,
    getPath(name) {
      assert.equal(name, 'userData')
      return join(cwd, 'Electron')
    },
    setPath(name, value) { assigned.paths[name] = value },
    setAppLogsPath(value) { assigned.logs = value },
  }
  const transformed = stripTypeScriptTypes(source.replace(/^import .*$/gm, '').replace(/^export /gm, ''), { mode: 'transform' })
  const { appData } = vm.runInNewContext(transformed + '\n;({appData})', {
    app, process, lstatSync, mkdirSync, dirname, isAbsolute, join, normalize,
  })
  const profile = join(cwd, 'BaishangAI', 'official-electron', 'profile-v1')
  assert.equal(appData, cwd)
  assert.equal(assigned.paths.userData, profile)
  assert.equal(assigned.paths.sessionData, join(profile, 'session-data'))
  assert.equal(assigned.paths.crashDumps, join(profile, 'crash-dumps'))
  assert.equal(assigned.logs, join(profile, 'logs'))
  assert.equal(statSync(profile).mode & 0o777, 0o700)
})

test('R71 normal member startup never rejects its own userData through the strict-only acceptance root', () => {
  const userData = '/tmp/r71-normal-profile'
  const env = { DSH_DESKTOP_ACCEPTANCE_ROOT: userData }
  assert.equal(desktopAcceptanceRoot('normal', env, 'darwin'), undefined)
  const dataRoot = join(userData, 'baishang-electron-v1')
  assert.doesNotThrow(() => assertLocalAcceptancePaths('normal', {
    projectDir: join(dataRoot, 'harness', 'profiles', 'desktop'),
    workspaceRoot: join(dataRoot, 'workspace'), dshHome: join(dataRoot, 'harness'),
  }, desktopAcceptanceRoot('normal', env, 'darwin')))
})

test('R71 strict-local keeps exact path admission and rejects wrong roots or platforms', () => {
  const root = '/tmp/r71-strict-profile'
  assert.equal(desktopAcceptanceRoot('strict-local', { DSH_DESKTOP_ACCEPTANCE_ROOT: root }, 'darwin'), root)
  const dataRoot = join(root, 'baishang-electron-v1')
  const valid = {
    projectDir: join(dataRoot, 'harness', 'profiles', 'desktop'),
    workspaceRoot: join(dataRoot, 'workspace'), dshHome: join(dataRoot, 'harness'),
  }
  assert.doesNotThrow(() => assertLocalAcceptancePaths('strict-local', valid, root))
  assert.throws(() => assertLocalAcceptancePaths('strict-local', { ...valid, dshHome: '/tmp/other-harness' }, root), /DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID/)
  assert.throws(() => assertLocalAcceptancePaths('strict-local', valid, desktopAcceptanceRoot('strict-local', {}, 'linux')), /DESKTOP_LOCAL_ACCEPTANCE_PATHS_INVALID/)
})
