/**
 * Golden profile recovery regression (desktop batch, class profile). Reads
 * the committed fixtures and drives the real profile-boot/app-boot read-write
 * paths on a fresh synthetic R71 data-root sandbox. Independent of the
 * generator: expectations are recorded inside each fixture file. Synthetic
 * data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-profile-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-profile.mjs'

installOfflineResolveHooks()

const {
  R71_HOME_RELATIVE_ROOT, materialize, profileDirOf, readProfileFile, fingerprint,
} = await import('./golden/profile/recover-driver.mjs')
const {
  initProfile, loadProfile, readProfileManifest, readProfileCompatibility, setProfileVersionExemption,
  loadOverlayPatches, PROFILE_PATCH_FILENAME,
} = await import('@deepseek-ai/dsh-app-boot')

const directory = new URL('./golden/profile/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'fresh-init-from-template': load('fresh-init-from-template'),
  'version-exemption-pinned': load('version-exemption-pinned'),
  'legacy-unknown-manifest-fields': load('legacy-unknown-manifest-fields'),
  'retired-bundle-normalized': load('retired-bundle-normalized'),
  'corrupt-compatibility-refused': load('corrupt-compatibility-refused'),
}

const RUNTIME_VERSION = '0.2.2-rc.1'
const PRODUCT_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
/** The candidate CLI's own package.json: the real installation anchor. */
const INSTALL_ANCHOR = new URL('../apps/cli/package.json', import.meta.url).pathname

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-profile-fixture.v1', `${name} schema`)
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

/**
 * Drive the shared recovery expectations every fixture carries: the real
 * loadProfile succeeds, both product bundles skip with the offline resolution
 * diagnostic (they are not installed in the sandbox), and the medium is
 * rewritten only where the fixture records a normalization.
 */
function assertLoad(fixture) {
  const sandbox = materialize(fixture)
  try {
    assert.ok(sandbox.home.endsWith(R71_HOME_RELATIVE_ROOT), 'sandbox uses the R71 dshHome layout')
    assert.equal(sandbox.profileDir, profileDirOf(sandbox.home, 'desktop'))
    const before = snapshotAll(sandbox.profileDir)
    const profile = loadProfile('dsh', fixture.profileName, INSTALL_ANCHOR, sandbox.home)
    assert.deepEqual(
      profile.skippedBundles.map(skipped => skipped.packageName), fixture.expect.skippedBundles,
      `${fixture.class}: skipped bundle set`,
    )
    for (const skipped of profile.skippedBundles) {
      assert.ok(
        skipped.reason.includes(fixture.expect.skipReasonPattern),
        `${fixture.class}: skip reason for ${skipped.packageName}`,
      )
    }
    if (fixture.expect.writeOnLoad === 'none') {
      assert.deepEqual(snapshotAll(sandbox.profileDir), before, `${fixture.class}: a clean load performs no writes`)
    }
    return { sandbox, profile }
  } catch (error) {
    sandbox.cleanup()
    throw error
  }
}

test('golden fresh-init-from-template: template creation, root-config rewrite, no-op re-init, clean load writes nothing', async () => {
  const fixture = fixtures['fresh-init-from-template']
  // Generation-side invariants, pinned in the recorded bytes: the manifest
  // carries the R71 product bundle tuple, the patch layer is the shipped empty
  // template, and cordis.yml holds the canonical empty root from first boot.
  const manifest = JSON.parse(fixture.files['package.json'])
  assert.equal(manifest.name, 'dsh-profile-desktop')
  assert.equal(manifest.private, true)
  assert.deepEqual(manifest.dependencies, {})
  assert.deepEqual(manifest.dsh.profile.bundles, PRODUCT_BUNDLES)
  assert.equal(
    fixture.files['cordis.yml'],
    '# dsh profile root — an empty entry list. The tree is composed as patches:\n'
    + "# each bundle in package.json's dsh.profile.bundles, then cordis.patch.yml, then any\n"
    + '# --patch overlays. Edit cordis.patch.yml, not this file.\n'
    + '[]\n',
    'root config is the canonical empty entry list',
  )
  assert.match(fixture.files['pnpm-workspace.yaml'], /nodeLinker: hoisted/)

  const { sandbox } = assertLoad(fixture)
  try {
    // The template patch layer parses to an empty patch list through the real loader path.
    assert.deepEqual(
      loadOverlayPatches('dsh', join(sandbox.profileDir, PROFILE_PATCH_FILENAME)), [],
      'template patch layer parses empty',
    )
    // Re-running the real initProfile on the initialized profile is a byte-preserving no-op.
    const before = fingerprint(sandbox.profileDir)
    initProfile(sandbox.profileDir, PRODUCT_BUNDLES)
    assert.equal(fingerprint(sandbox.profileDir), before, 'initProfile rerun performs no write')
  } finally {
    sandbox.cleanup()
  }
})

test('golden version-exemption-pinned: grant bytes, 0600 mode, idempotent re-grant, revocation semantics', async () => {
  const fixture = fixtures['version-exemption-pinned']
  assert.equal(fixture.modes['compatibility.json'], '600', 'grant file mode pinned')

  const { sandbox } = assertLoad(fixture)
  try {
    const compatibilityPath = join(sandbox.profileDir, 'compatibility.json')
    assert.equal((statSync(compatibilityPath).mode & 0o777).toString(8), '600', 'grant file is 0600 on disk')
    const compatibility = readProfileCompatibility(sandbox.profileDir)
    assert.deepEqual(compatibility.exemptions, fixture.expect.exemptions, 'exemptions read back verbatim')
    assert.deepEqual(compatibility.warnings, [])
    assert.equal(compatibility.rewritable, true)

    // Real re-grant of the same pair is a byte-preserving no-op.
    const granted = fingerprint(sandbox.profileDir)
    await setProfileVersionExemption(sandbox.profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true)
    assert.equal(fingerprint(sandbox.profileDir), granted, 'idempotent re-grant performs no write')
    // Real revocation of an unlisted historical version is a byte-preserving no-op.
    await setProfileVersionExemption(sandbox.profileDir, '@baishang/deepseek-connector@1.2.0', '0.2.1', false, false)
    assert.equal(fingerprint(sandbox.profileDir), granted, 'revoking an unlisted version performs no write')
  } finally {
    sandbox.cleanup()
  }

  // Real revocation of the granted version empties the file to exactly "{}\n" on a fresh copy.
  const second = materialize(fixture)
  try {
    await setProfileVersionExemption(second.profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, false, false)
    assert.equal(readProfileFile(second.profileDir, 'compatibility.json'), fixture.expect.revokeCurrentLeaves)
  } finally {
    second.cleanup()
  }
})

test('golden legacy-unknown-manifest-fields: unknown fields preserved, never read as corruption, never rewritten', () => {
  const fixture = fixtures['legacy-unknown-manifest-fields']
  const manifest = JSON.parse(fixture.files['package.json'])
  assert.equal(manifest.futureTopLevel, true)
  assert.equal(manifest.dsh.profile.futureFlag, true)

  const { sandbox } = assertLoad(fixture)
  try {
    const read = readProfileManifest('dsh', sandbox.profileDir)
    assert.equal(read.futureTopLevel, true, 'top-level unknown field preserved')
    assert.equal(read.dsh.profile.futureFlag, true, 'nested unknown field preserved')
    assert.equal(
      sha256(readProfileFile(sandbox.profileDir, 'package.json')), sha256(fixture.files['package.json']),
      'load never rewrites a manifest it did not normalize',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden retired-bundle-normalized: real load drops the retired bundle and restores the healthy manifest bytes', () => {
  const fixture = fixtures['retired-bundle-normalized']
  const manifest = JSON.parse(fixture.files['package.json'])
  assert.deepEqual(
    manifest.dsh.profile.bundles,
    ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-experimental-schedule-bundle', '@deepseek-ai/dsh-web-app'],
    'recorded medium still lists the retired bundle mid-list',
  )

  const { sandbox } = assertLoad(fixture)
  try {
    assert.equal(
      readProfileFile(sandbox.profileDir, 'package.json'), fixture.expect.normalizedManifestText,
      'the rewritten manifest equals the healthy bytes exactly',
    )
    const normalized = readProfileManifest('dsh', sandbox.profileDir)
    assert.deepEqual(normalized.dsh.profile.bundles, PRODUCT_BUNDLES, 'surviving bundle order preserved')
  } finally {
    sandbox.cleanup()
  }
})

test('golden corrupt-compatibility-refused: authorizes nothing, refuses to discard user content, profile still loads', async () => {
  const fixture = fixtures['corrupt-compatibility-refused']
  assert.throws(() => JSON.parse(fixture.files['compatibility.json']), 'recorded medium is not valid JSON')

  const { sandbox } = assertLoad(fixture)
  try {
    const compatibility = readProfileCompatibility(sandbox.profileDir)
    assert.deepEqual(compatibility.exemptions, {}, 'an unreadable file authorizes nothing')
    assert.equal(compatibility.rewritable, false)
    assert.equal(compatibility.warnings.length, 1)
    assert.ok(compatibility.warnings[0].includes(fixture.expect.compatibilityUnreadable), 'warning names the parse failure')

    await assert.rejects(
      () => setProfileVersionExemption(sandbox.profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true),
      /must be repaired/,
      'a grant against an unreadable file refuses to discard user content',
    )
    assert.equal(
      sha256(readProfileFile(sandbox.profileDir, 'compatibility.json')), sha256(fixture.files['compatibility.json']),
      'the refused grant never rewrites the medium',
    )
  } finally {
    sandbox.cleanup()
  }
})
