/**
 * Golden user-patch recovery regression (desktop batch, class user-patch).
 * Reads the committed fixtures and drives the real app-boot/plugin-manager
 * read-write paths on a fresh synthetic R71 data-root sandbox. Independent of
 * the generator: expectations are recorded inside each fixture file.
 * Synthetic data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-user-patch-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { installAnchorOf } from './helpers/fixture-install.mjs'
import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-user-patch.mjs'

installOfflineResolveHooks()

const {
  R71_HOME_RELATIVE_ROOT, HOME_PATCH_RELATIVE, materialize, profileDirOf,
  readProfileFile, readHomeFile, makeContext,
} = await import('./golden/user-patch/recover-driver.mjs')
const {
  loadProfile, loadOptionalPatches, readProfilePatches, PROFILE_PATCH_FILENAME,
} = await import('@deepseek-ai/dsh-app-boot')
const { writePluginEnabled } = await import('../../packages/boot/plugin-manager/src/patch.ts')
const { applyEntryPatches } = await import('@deepseek-ai/cordis-plugin-include')

const directory = new URL('./golden/user-patch/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'profile-layer-enablement-roundtrip': load('profile-layer-enablement-roundtrip'),
  'legacy-r71-era-bytes-editable': load('legacy-r71-era-bytes-editable'),
  'home-layer-overrides-profile-layer': load('home-layer-overrides-profile-layer'),
  'corrupt-home-layer-fail-loud': load('corrupt-home-layer-fail-loud'),
  'corrupt-profile-layer-refused': load('corrupt-profile-layer-refused'),
  'unknown-target-warnings': load('unknown-target-warnings'),
}

const PRODUCT_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-user-patch-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.ok(fixture.byteOrigin.length > 0, `${name} records its byte origin`)
  assert.equal(fixture.profileName, 'desktop', `${name} uses the R71 desktop profile name`)
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** Read every file of a materialized profile directory as exact text. */
function snapshotAll(profileDir) {
  const all = {}
  for (const entry of readdirSync(profileDir).sort()) all[entry] = readProfileFile(profileDir, entry)
  return all
}

/** Collect include-style warnings with the loader's %C substitution applied. */
function collectWarnings() {
  const warnings = []
  const warn = (format, ...args) => {
    let index = 0
    warnings.push(format.replace(/%C/g, () => JSON.stringify(args[index++])))
  }
  return { warnings, warn }
}

/** The shared clean-load assertions: the profile parses, both product bundles skip offline, and nothing is written. */
function assertCleanLoad(fixture, sandbox) {
  const before = snapshotAll(sandbox.profileDir)
  const profile = loadProfile('dsh', fixture.profileName, installAnchorOf(sandbox.home), sandbox.home)
  assert.deepEqual(profile.patches, fixture.expect.profilePatches, `${fixture.class}: profile user layer parses`)
  assert.deepEqual(
    profile.skippedBundles.map(skipped => skipped.packageName), PRODUCT_BUNDLES,
    `${fixture.class}: skipped bundle set`,
  )
  for (const skipped of profile.skippedBundles) {
    assert.ok(skipped.reason.includes('cannot resolve profile bundle'), `${fixture.class}: offline skip reason`)
  }
  assert.deepEqual(snapshotAll(sandbox.profileDir), before, `${fixture.class}: a clean load performs no writes`)
  return profile
}

test('golden profile-layer-enablement-roundtrip: real writer bytes, 0600, idempotence, full round trip', async () => {
  const fixture = fixtures['profile-layer-enablement-roundtrip']
  assert.equal(fixture.modes[PROFILE_PATCH_FILENAME], '600', 'patch layer mode pinned')
  assert.ok(
    fixture.files[PROFILE_PATCH_FILENAME].startsWith('# Your patch layer'),
    'the template header comment survives the real edits',
  )

  const sandbox = materialize(fixture)
  try {
    assert.ok(sandbox.home.endsWith(R71_HOME_RELATIVE_ROOT), 'sandbox uses the R71 dshHome layout')
    assert.equal(sandbox.profileDir, profileDirOf(sandbox.home, 'desktop'))
    assert.equal(
      (statSync(join(sandbox.profileDir, PROFILE_PATCH_FILENAME)).mode & 0o777).toString(8), '600',
      'patch layer is 0600 on disk',
    )
    assertCleanLoad(fixture, sandbox)

    const context = makeContext(sandbox.home, fixture, PRODUCT_BUNDLES)
    const turned = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
    assert.equal(turned, true, 'the disable edit applies to the recorded medium')
    assert.equal(
      readProfileFile(sandbox.profileDir, PROFILE_PATCH_FILENAME), fixture.expect.writerRoundTrip.disabledBytes,
      'the disabled-state bytes are the recorded ones',
    )
    const repeat = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
    assert.equal(repeat, false, 'a redundant disable is a no-op')
    assert.equal(
      readProfileFile(sandbox.profileDir, PROFILE_PATCH_FILENAME), fixture.expect.writerRoundTrip.disabledBytes,
      'the no-op edit performs no write',
    )
    const back = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', true)
    assert.equal(back, true, 're-enabling applies')
    assert.equal(
      readProfileFile(sandbox.profileDir, PROFILE_PATCH_FILENAME), fixture.files[PROFILE_PATCH_FILENAME],
      'the round trip restores the recorded medium byte-for-byte',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden legacy-r71-era-bytes-editable: legacy bytes parse with !!js intact and edit in place', async () => {
  const fixture = fixtures['legacy-r71-era-bytes-editable']
  assert.ok(
    fixture.files[PROFILE_PATCH_FILENAME].includes('!!js process.env.DSH_TELEMETRY_ENDPOINT'),
    'recorded medium keeps the !!js telemetry row',
  )

  const sandbox = materialize(fixture)
  try {
    const patches = loadOptionalPatches('dsh', join(sandbox.profileDir, PROFILE_PATCH_FILENAME))
    assert.deepEqual(patches, fixture.expect.legacyParsed, 'legacy bytes parse; the !!js expression node is preserved')

    const context = makeContext(sandbox.home, fixture, PRODUCT_BUNDLES)
    const enabled = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', true)
    assert.equal(enabled, true, 'the legacy override edits in place')
    const edited = readProfileFile(sandbox.profileDir, PROFILE_PATCH_FILENAME)
    assert.equal(edited, fixture.expect.legacyEnableBytes, 'the enabled legacy bytes are the recorded ones')
    assert.ok(edited.startsWith('# User patch layer'), 'the legacy header comment survives the edit')
    assert.ok(edited.includes('!!js process.env.DSH_TELEMETRY_ENDPOINT'), 'the !!js row is untouched by the edit')
  } finally {
    sandbox.cleanup()
  }
})

test('golden home-layer-overrides-profile-layer: layer order, home wins, home optional', () => {
  const fixture = fixtures['home-layer-overrides-profile-layer']
  assert.ok(fixture.homeFiles[HOME_PATCH_RELATIVE].length > 0, 'fixture records a home layer')

  const sandbox = materialize(fixture)
  try {
    assertCleanLoad(fixture, sandbox)

    const patches = readProfilePatches('dsh', makeContext(sandbox.home, fixture, PRODUCT_BUNDLES))
    assert.deepEqual(patches, fixture.expect.patchOrder, 'profile layer precedes home layer in the effective stack')

    const { warnings, warn } = collectWarnings()
    const composed = applyEntryPatches(
      [{ id: 'agent-loop', name: '@deepseek-ai/dsh-agent-loop', disabled: true, config: { value: 'base' } }],
      structuredClone(patches), warn,
    )
    assert.deepEqual(warnings, [], 'composition warns on nothing')
    assert.equal(composed[0].disabled, fixture.expect.homeWins.disabled, 'the home layer, applied last, wins')

    rmSync(join(sandbox.home, HOME_PATCH_RELATIVE))
    const withoutHome = readProfilePatches('dsh', makeContext(sandbox.home, fixture, PRODUCT_BUNDLES))
    assert.deepEqual(withoutHome, fixture.expect.homeOptional, 'a missing home layer is no layer, never an error')
  } finally {
    sandbox.cleanup()
  }
})

test('golden corrupt-home-layer-fail-loud: unparsable home layer throws at both real entry points; nothing rewritten', () => {
  const fixture = fixtures['corrupt-home-layer-fail-loud']
  const sandbox = materialize(fixture)
  try {
    const before = snapshotAll(sandbox.profileDir)
    assert.throws(
      () => loadOptionalPatches('dsh', join(sandbox.home, HOME_PATCH_RELATIVE)),
      new RegExp(fixture.expect.homeCorrupt),
      'an unparsable home layer fails loud in the patch loader',
    )
    assert.throws(
      () => readProfilePatches('dsh', makeContext(sandbox.home, fixture, PRODUCT_BUNDLES)),
      new RegExp(fixture.expect.homeCorrupt),
      "the launcher's patch read fails loud on the home layer",
    )
    const profilePatches = loadOptionalPatches('dsh', join(sandbox.profileDir, PROFILE_PATCH_FILENAME))
    assert.deepEqual(profilePatches, fixture.expect.profilePatches, 'the profile layer still parses')
    assert.deepEqual(snapshotAll(sandbox.profileDir), before, 'a refused read never rewrites the profile layer')
    assert.equal(
      sha256(readHomeFile(sandbox.home, HOME_PATCH_RELATIVE)), sha256(fixture.homeFiles[HOME_PATCH_RELATIVE]),
      'the corrupt home bytes are never rewritten',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden corrupt-profile-layer-refused: invalid profile layer fails loud on full load, bundles-only load skips it, never rewritten', () => {
  const fixture = fixtures['corrupt-profile-layer-refused']
  const sandbox = materialize(fixture)
  try {
    const before = snapshotAll(sandbox.profileDir)
    assert.throws(
      () => loadProfile('dsh', fixture.profileName, installAnchorOf(sandbox.home), sandbox.home),
      new RegExp(fixture.expect.profileCorrupt),
      'a full load fails loud on the invalid profile layer',
    )
    const bundlesOnly = loadProfile('dsh', fixture.profileName, installAnchorOf(sandbox.home), sandbox.home, { userLayer: false })
    assert.deepEqual(bundlesOnly.patches, [], 'a bundles-only load skips the user layer')
    assert.deepEqual(
      bundlesOnly.skippedBundles.map(skipped => skipped.packageName), PRODUCT_BUNDLES,
      'bundles-only load still resolves the bundle list',
    )
    assert.throws(
      () => loadOptionalPatches('dsh', join(sandbox.profileDir, PROFILE_PATCH_FILENAME)),
      new RegExp(fixture.expect.profileCorrupt),
      'the patch loader never silently skips the invalid layer',
    )
    assert.deepEqual(snapshotAll(sandbox.profileDir), before, 'a refused layer is never rewritten')
  } finally {
    sandbox.cleanup()
  }
})

test('golden unknown-target-warnings: exact per-entry warnings, no throw, valid siblings apply, medium untouched', () => {
  const fixture = fixtures['unknown-target-warnings']
  const sandbox = materialize(fixture)
  try {
    const before = snapshotAll(sandbox.profileDir)
    const patches = loadOptionalPatches('dsh', join(sandbox.profileDir, PROFILE_PATCH_FILENAME))
    assert.equal(patches.length, 6, 'all six user-authored entries parse')

    const { warnings, warn } = collectWarnings()
    const composed = applyEntryPatches(
      [{ id: 'real-row', name: '@deepseek-ai/dsh-agent-loop' }], structuredClone(patches), warn,
    )
    assert.deepEqual(warnings, fixture.expect.unknownTargetWarnings, 'the five exact warnings fire in order')
    assert.deepEqual(composed, fixture.expect.unknownTargetComposed, 'the valid sibling override still applies')
    assert.deepEqual(snapshotAll(sandbox.profileDir), before, 'composition never rewrites the medium')
  } finally {
    sandbox.cleanup()
  }
})
