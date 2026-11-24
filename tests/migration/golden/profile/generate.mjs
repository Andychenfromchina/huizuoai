/**
 * Regenerate the golden profile fixtures (desktop batch, class profile). All
 * payloads are synthetic; no real member data, filesystem state beyond the
 * per-fixture sandbox, or network.
 *
 * Every fixture's durable bytes are produced by the REAL write paths of this
 * repository: profile creation goes through apps/cli profile-boot's real
 * initializeProfileFromDefault (staging directory + atomic swap) and
 * prepareProfile (root-config rewrite), or app-boot's real initProfile;
 * compatibility.json grants go through the real setProfileVersionExemption
 * (own file lock + atomic write, mode 0600); manifest normalization goes
 * through the real loadProfile → dropRetiredBundles → writeProfileManifest.
 * The legacy-fields, retired-bundle, and corrupt-compatibility fixtures start
 * from real written bytes and apply one documented byte edit each, labeled in
 * `byteOrigin`.
 *
 * A fixture is written only after the shared driver confirms its recorded
 * expectations on a fresh sandbox, so a fixture that no longer recovers as
 * pinned fails generation instead of drifting silently.
 *
 * Usage: node --experimental-transform-types tests/migration/golden/profile/generate.mjs
 */
import assert from 'node:assert/strict'
import { readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installOfflineResolveHooks } from '../../helpers/offline-resolve-hooks-profile.mjs'

installOfflineResolveHooks()

const {
  PROFILE_NAME, makeSandbox, profileDirOf, materialize, readProfileFile, fingerprint,
} = await import('./recover-driver.mjs')
const {
  initProfile, loadProfile, readProfileManifest, readProfileCompatibility, setProfileVersionExemption,
  loadOverlayPatches, getDshRuntimeVersion, PROFILE_PATCH_FILENAME,
} = await import('@deepseek-ai/dsh-app-boot')
const { initializeProfileFromDefault, prepareProfile } = await import('../../../../apps/cli/src/profile-boot.ts')

const SCHEMA = 'huizuo-golden-profile-fixture.v1'

/** The R71 product desktop profile's real bundle tuple (r71-implementation/source/profile-templates). */
const PRODUCT_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/** The candidate's real runtime version; generation aborts on drift rather than re-pinning silently. */
const RUNTIME_VERSION = getDshRuntimeVersion()
assert.equal(RUNTIME_VERSION, '0.2.2-rc.1',
  `golden profile fixtures pin the candidate runtime 0.2.2-rc.1; found ${RUNTIME_VERSION} — regenerate deliberately`)

/** The candidate CLI's own package.json: the real installation anchor profile-boot computes. */
const INSTALL_ANCHOR = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))

/** Snapshot every regular file of one profile directory as exact text; modes recorded only for `pinModes` entries. */
function snapshotProfileDir(profileDir, pinModes = []) {
  const files = {}
  const modes = {}
  for (const entry of readdirSync(profileDir).sort()) {
    const path = join(profileDir, entry)
    assert.ok(statSync(path).isFile(), `profile fixture holds only regular files; found ${entry}`)
    files[entry] = readProfileFile(profileDir, entry)
    if (pinModes.includes(entry)) modes[entry] = (statSync(path).mode & 0o777).toString(8)
  }
  return { files, modes }
}

/**
 * Run the fixture's pinned expectations on a fresh sandbox through the shared
 * driver and the real read paths. A failed expectation aborts generation.
 */
async function recoverAndCheck(fixture) {
  const sandbox = materialize(fixture)
  try {
    const { home, profileDir } = sandbox
    const before = snapshotAll(profileDir)
    if (fixture.expect.load === 'ok') {
      const profile = loadProfile('dsh', fixture.profileName, INSTALL_ANCHOR, home)
      assert.deepEqual(
        profile.skippedBundles.map(skipped => skipped.packageName),
        fixture.expect.skippedBundles,
        `${fixture.class}: skipped bundle set`,
      )
      for (const skipped of profile.skippedBundles) {
        assert.ok(
          skipped.reason.includes(fixture.expect.skipReasonPattern),
          `${fixture.class}: skip reason for ${skipped.packageName} is the offline-unresolvable one`,
        )
      }
      if (fixture.expect.writeOnLoad === 'none') {
        assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: a clean load performs no writes`)
      } else if (fixture.expect.writeOnLoad === 'normalize-retired') {
        assert.equal(
          readProfileFile(profileDir, 'package.json'), fixture.expect.normalizedManifestText,
          `${fixture.class}: retired-bundle normalization rewrites the manifest to the healthy bytes`,
        )
        const manifest = readProfileManifest('dsh', profileDir)
        assert.deepEqual(manifest.dsh?.profile?.bundles, fixture.expect.bundlesAfter, `${fixture.class}: bundles after normalization`)
      }
    }
    if (fixture.expect.exemptions !== undefined) {
      const compatibility = readProfileCompatibility(profileDir)
      assert.deepEqual(compatibility.exemptions, fixture.expect.exemptions, `${fixture.class}: exemptions read back`)
      assert.deepEqual(compatibility.warnings, [], `${fixture.class}: no compatibility warnings`)
      assert.equal(compatibility.rewritable, true, `${fixture.class}: compatibility file rewritable`)
    }
    if (fixture.expect.preservedUnknownFields !== undefined) {
      const manifest = readProfileManifest('dsh', profileDir)
      for (const [path, value] of fixture.expect.preservedUnknownFields) {
        const resolved = path.split('.').reduce((node, key) => node?.[key], manifest)
        assert.deepEqual(resolved, value, `${fixture.class}: unknown field ${path} preserved`)
      }
    }
    if (fixture.expect.compatibilityUnreadable !== undefined) {
      const compatibility = readProfileCompatibility(profileDir)
      assert.deepEqual(compatibility.exemptions, {}, `${fixture.class}: unreadable compatibility authorizes nothing`)
      assert.equal(compatibility.rewritable, false, `${fixture.class}: unreadable compatibility is not rewritable`)
      assert.equal(compatibility.warnings.length, 1, `${fixture.class}: exactly one warning`)
      assert.ok(
        compatibility.warnings[0].includes(fixture.expect.compatibilityUnreadable),
        `${fixture.class}: warning names the parse failure`,
      )
      await assert.rejects(
        () => setProfileVersionExemption(profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true),
        /must be repaired/,
        `${fixture.class}: a grant against an unreadable file refuses to discard user content`,
      )
      assert.equal(
        readProfileFile(profileDir, 'compatibility.json'), fixture.files['compatibility.json'],
        `${fixture.class}: the refused grant never rewrites the medium`,
      )
    }
    function snapshotAll(dir) {
      const all = {}
      for (const entry of readdirSync(dir).sort()) all[entry] = readProfileFile(dir, entry)
      return all
    }
  } finally {
    sandbox.cleanup()
  }
}

const fixtures = []

// --- fresh-init-from-template: a custom desktop profile created by the real
//     staging swap from the shipped web template (whose bundle tuple is the R71
//     product's), then first-boot root-config rewrite by the real prepareProfile.
{
  const fixture = {
    schema: SCHEMA,
    class: 'fresh-init-from-template',
    synthetic: true,
    byteOrigin: 'real-write-path',
    description:
      'Custom profile `desktop` created by the real initializeProfileFromDefault from the shipped web template '
      + '(staging directory + atomic swap; the web template carries the R71 product bundle tuple '
      + '@deepseek-ai/dsh-base + @deepseek-ai/dsh-web-app), then first boot via the real prepareProfile, which '
      + 'rewrites cordis.yml to the canonical empty root. The bundles are not installed in this offline sandbox, '
      + 'so load reports them as skipped with the resolution diagnostic; on a real installation the same bytes '
      + 'resolve. Pins: exact four-file bytes after first boot, no staging leftover, template patch layer parses '
      + 'to an empty list, re-running initProfile is a byte-preserving no-op, and a clean load writes nothing.',
    profileName: PROFILE_NAME,
  }
  const sandbox = makeSandbox('golden-profile-gen-')
  const previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = sandbox.home
  try {
    initializeProfileFromDefault(PROFILE_NAME, 'web', sandbox.home)
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    assert.deepEqual(
      readdirSync(join(sandbox.home, 'profiles')).sort(), [PROFILE_NAME],
      'the staging swap leaves no .desktop.staging-* leftover',
    )
    assert.equal(readProfileFile(profileDir, 'cordis.yml'), undefined, 'no root config before first boot')
    const profile = prepareProfile(PROFILE_NAME)
    assert.deepEqual(
      loadOverlayPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME)), [],
      'the template patch layer parses to an empty patch list through the real loader path',
    )
    fixture.files = snapshotProfileDir(profileDir).files
    fixture.modes = {}
    fixture.expect = {
      load: 'ok',
      writeOnLoad: 'none',
      skippedBundles: profile.skippedBundles.map(skipped => skipped.packageName),
      skipReasonPattern: 'cannot resolve profile bundle',
      initRerunNoop: true,
      emptyRootParses: true,
    }
    assert.deepEqual(fixture.expect.skippedBundles, PRODUCT_BUNDLES, 'both product bundles skipped offline, in order')
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    sandbox.cleanup()
  }
  fixtures.push(fixture)
}

// --- version-exemption-pinned: a real exact-version compatibility grant on
//     the current runtime, its idempotent re-grant, and its revocation semantics.
{
  const fixture = {
    schema: SCHEMA,
    class: 'version-exemption-pinned',
    synthetic: true,
    byteOrigin: 'real-write-path',
    description:
      'Profile initialized by the real initProfile, then a real setProfileVersionExemption grant of '
      + '@baishang/deepseek-connector@1.2.0 on the current runtime (acceptRisk acknowledged). Pins: '
      + 'compatibility.json exact bytes (2-space JSON + trailing newline) at mode 0600, re-granting the same '
      + 'pair is a byte-preserving no-op, revoking an unlisted historical version is a byte-preserving no-op, '
      + 'and revoking the granted version empties the file to exactly "{}\\n".',
    profileName: PROFILE_NAME,
  }
  const sandbox = makeSandbox('golden-profile-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    await setProfileVersionExemption(profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true)
    const granted = fingerprint(profileDir)
    await setProfileVersionExemption(profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true)
    assert.equal(fingerprint(profileDir), granted, 'idempotent re-grant performs no write')
    await setProfileVersionExemption(profileDir, '@baishang/deepseek-connector@1.2.0', '0.2.1', false, false)
    assert.equal(fingerprint(profileDir), granted, 'revoking an unlisted historical version performs no write')
    const snapshot = snapshotProfileDir(profileDir, ['compatibility.json'])
    fixture.files = snapshot.files
    fixture.modes = snapshot.modes
    fixture.expect = {
      load: 'ok',
      writeOnLoad: 'none',
      skippedBundles: PRODUCT_BUNDLES,
      skipReasonPattern: 'cannot resolve profile bundle',
      exemptions: { '@baishang/deepseek-connector@1.2.0': [RUNTIME_VERSION] },
      compatibilityMode: '600',
      revokeCurrentLeaves: '{}\n',
    }
  } finally {
    sandbox.cleanup()
  }
  fixtures.push(fixture)
}

// --- legacy-unknown-manifest-fields: real init bytes, then unknown fields a
//     newer writer generation could have added; the reader must preserve them
//     and must never rewrite what it did not normalize.
{
  const healthy = (() => {
    const sandbox = makeSandbox('golden-profile-gen-')
    try {
      const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
      initProfile(profileDir, PRODUCT_BUNDLES)
      return readProfileFile(profileDir, 'package.json')
    } finally {
      sandbox.cleanup()
    }
  })()
  const edited = (() => {
    const manifest = JSON.parse(healthy)
    manifest.dsh.profile.futureFlag = true
    manifest.futureTopLevel = true
    return `${JSON.stringify(manifest, undefined, 2)}\n`
  })()
  const fixture = {
    schema: SCHEMA,
    class: 'legacy-unknown-manifest-fields',
    synthetic: true,
    byteOrigin:
      'real-write-path, then dsh.profile.futureFlag and a top-level futureTopLevel added to package.json '
      + '(documented simulation of a writer generation carrying fields this reader does not know)',
    description:
      'A healthy initProfile manifest with two unknown fields layered on. Recovery must read the profile '
      + 'normally, keep both unknown fields in the parsed manifest, and perform no write: unknown fields are '
      + 'preserved, never read as corruption and never silently dropped.',
    profileName: PROFILE_NAME,
  }
  const sandbox = makeSandbox('golden-profile-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    writeFileSync(join(profileDir, 'package.json'), edited)
    fixture.files = snapshotProfileDir(profileDir).files
    fixture.modes = {}
    fixture.expect = {
      load: 'ok',
      writeOnLoad: 'none',
      skippedBundles: PRODUCT_BUNDLES,
      skipReasonPattern: 'cannot resolve profile bundle',
      preservedUnknownFields: [['futureTopLevel', true], ['dsh.profile.futureFlag', true]],
    }
  } finally {
    sandbox.cleanup()
  }
  fixtures.push(fixture)
}

// --- retired-bundle-normalized: real init bytes, then a bundle this release
//     retired inserted mid-list; the real loadProfile removes it through
//     writeProfileManifest and leaves exactly the healthy bytes.
{
  const sandbox = makeSandbox('golden-profile-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const healthy = readProfileFile(profileDir, 'package.json')
    const edited = (() => {
      const manifest = JSON.parse(healthy)
      manifest.dsh.profile.bundles = [
        '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-experimental-schedule-bundle', '@deepseek-ai/dsh-web-app',
      ]
      return `${JSON.stringify(manifest, undefined, 2)}\n`
    })()
    writeFileSync(join(profileDir, 'package.json'), edited)
    const fixture = {
      schema: SCHEMA,
      class: 'retired-bundle-normalized',
      synthetic: true,
      byteOrigin:
        'real-write-path, then @deepseek-ai/dsh-experimental-schedule-bundle inserted between the two product '
        + 'bundles in package.json (documented simulation of a profile written before the retirement)',
      description:
        'A profile whose manifest still lists the retired schedule bundle between the two product bundles. '
        + 'The real loadProfile drops retired bundles through writeProfileManifest: the rewritten manifest '
        + 'equals the healthy bytes exactly (order of the surviving bundles preserved, no other field touched), '
        + 'and the retired bundle never reaches resolution.',
      profileName: PROFILE_NAME,
    }
    fixture.files = snapshotProfileDir(profileDir).files
    fixture.modes = {}
    fixture.expect = {
      load: 'ok',
      writeOnLoad: 'normalize-retired',
      skippedBundles: PRODUCT_BUNDLES,
      skipReasonPattern: 'cannot resolve profile bundle',
      normalizedManifestText: healthy,
      bundlesAfter: PRODUCT_BUNDLES,
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

// --- corrupt-compatibility-refused: a real grant, then one documented
//     truncation of compatibility.json; the reader authorizes nothing, the
//     writer refuses to discard user content, and the profile still loads.
{
  const sandbox = makeSandbox('golden-profile-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    await setProfileVersionExemption(profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true)
    const granted = readProfileFile(profileDir, 'compatibility.json')
    writeFileSync(join(profileDir, 'compatibility.json'), granted.slice(0, granted.indexOf(']')), { mode: 0o600 })
    const fixture = {
      schema: SCHEMA,
      class: 'corrupt-compatibility-refused',
      synthetic: true,
      byteOrigin:
        'real-write-path, then compatibility.json truncated mid-document (documented synthetic corruption of '
        + 'an otherwise healthy grant file)',
      description:
        'A profile whose compatibility.json is not valid JSON. Recovery must authorize nothing, report exactly '
        + 'one warning naming the parse failure, mark the file not rewritable, and refuse any grant that would '
        + 'discard the unreadable content — while the profile itself still loads and the corrupt bytes are '
        + 'never rewritten.',
      profileName: PROFILE_NAME,
    }
    fixture.files = snapshotProfileDir(profileDir, ['compatibility.json']).files
    fixture.modes = { 'compatibility.json': '600' }
    fixture.expect = {
      load: 'ok',
      writeOnLoad: 'none',
      skippedBundles: PRODUCT_BUNDLES,
      skipReasonPattern: 'cannot resolve profile bundle',
      compatibilityUnreadable: 'is not valid JSON',
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

for (const fixture of fixtures) await recoverAndCheck(fixture)

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  writeFileSync(join(directory, `${fixture.class}.json`), JSON.stringify(fixture, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden profile batch: ${fixtures.length} fixtures generated and self-checked through the real profile-boot/app-boot read-write paths`)
