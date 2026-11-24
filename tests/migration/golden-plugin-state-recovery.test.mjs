/**
 * Golden plugin-state recovery regression (desktop batch, class plugin-state).
 * Reads the committed fixtures and drives the real app-boot/plugin-manager
 * read-write paths on a fresh synthetic R71 data-root sandbox through the
 * shared driver's recoverAndCheck — the same function the generator
 * self-checks with before persisting, so generation and recovery can never
 * drift apart. Expectations are recorded inside each fixture file.
 * Synthetic data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-plugin-state-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-plugin-state.mjs'

installOfflineResolveHooks()

const { R71_HOME_RELATIVE_ROOT, materialize, profileDirOf, recoverAndCheck } = await import('./golden/plugin-state/recover-driver.mjs')

const directory = new URL('./golden/plugin-state/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'declared-set-plus-disable-roundtrip': load('declared-set-plus-disable-roundtrip'),
  'deselected-bundle-dependency-retained': load('deselected-bundle-dependency-retained'),
  'missing-dependency-declaration-kept': load('missing-dependency-declaration-kept'),
  'exemption-gated-bundle-load': load('exemption-gated-bundle-load'),
  'corrupt-manifest-refused-isolated': load('corrupt-manifest-refused-isolated'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-plugin-state-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.ok(fixture.byteOrigin.length > 0, `${name} records its byte origin`)
  assert.equal(fixture.profileName, 'desktop', `${name} uses the R71 desktop profile name`)
}

test('golden declared-set-plus-disable-roundtrip: declaration set + disable survive, round trip restores bytes', async () => {
  const fixture = fixtures['declared-set-plus-disable-roundtrip']
  const sandbox = materialize(fixture)
  try {
    assert.ok(sandbox.home.endsWith(R71_HOME_RELATIVE_ROOT), 'sandbox uses the R71 dshHome layout')
    assert.equal(sandbox.profileDir, profileDirOf(sandbox.home, 'desktop'))
  } finally {
    sandbox.cleanup()
  }
  await recoverAndCheck(fixture)
})

test('golden deselected-bundle-dependency-retained: deselected layer never resolved, dependency record kept', async () => {
  await recoverAndCheck(fixtures['deselected-bundle-dependency-retained'])
})

test('golden missing-dependency-declaration-kept: absent node_modules skips with remedy, declaration never dropped', async () => {
  await recoverAndCheck(fixtures['missing-dependency-declaration-kept'])
})

test('golden exemption-gated-bundle-load: grant loads the layer, revoke denies, re-grant restores bytes', async () => {
  await recoverAndCheck(fixtures['exemption-gated-bundle-load'])
})

test('golden corrupt-manifest-refused-isolated: raw SyntaxError, siblings readable, nothing rewritten', async () => {
  await recoverAndCheck(fixtures['corrupt-manifest-refused-isolated'])
})
