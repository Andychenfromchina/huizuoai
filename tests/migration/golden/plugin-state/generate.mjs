/**
 * Regenerate the golden plugin-state fixtures (desktop batch, class
 * plugin-state). All payloads are synthetic; no real member data, filesystem
 * state beyond the per-fixture sandbox, or network.
 *
 * The class's durable unit is the plugin declaration set plus enablement
 * state as one profile directory (stage1-r30 reconnaissance): package.json
 * (`dependencies` + `dsh.profile.bundles`), cordis.patch.yml (entry
 * enablement), and compatibility.json (exact-version exemptions). Every
 * fixture's durable bytes are produced by the REAL write paths of this
 * repository wherever a product writer exists: app-boot initProfile creates
 * the profile; plugin-manager's saveManifest performs the atomic 0600
 * manifest write that selectBundle/reconcile use (the bundles-array
 * computation itself is selectBundle's documented transformation applied by
 * hand — constructing the Cordis-hosted PluginManager service needs pnpm and
 * a live loader, an offline boundary); plugin-manager's writePluginEnabled
 * performs the comment-preserving enablement edit; app-boot's
 * setProfileVersionExemption writes the 0600 grant. The one third-party
 * bundle package under node_modules is a synthetic fixture package (no real
 * package exists) and is labeled as such in `byteOrigin`. The corrupt
 * fixture starts from real written bytes and applies one documented
 * truncation.
 *
 * A fixture is written only after the shared driver confirms its recorded
 * expectations on a fresh sandbox through the real read paths, so a fixture
 * that no longer recovers as pinned fails generation instead of drifting
 * silently.
 *
 * Usage: node --experimental-transform-types tests/migration/golden/plugin-state/generate.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installAnchorOf } from '../../helpers/fixture-install.mjs'

import { installOfflineResolveHooks } from '../../helpers/offline-resolve-hooks-plugin-state.mjs'

installOfflineResolveHooks()

const {
  PROFILE_NAME, PRODUCT_BUNDLES, RUNTIME_VERSION,
  makeSandbox, profileDirOf, readProfileFile, snapshotTree, recoverAndCheck,
} = await import('./recover-driver.mjs')
const {
  initProfile, loadProfile, readProfileManifest, setProfileVersionExemption, PROFILE_PATCH_FILENAME,
} = await import('@deepseek-ai/dsh-app-boot')
const { writePluginEnabled } = await import('../../../../packages/boot/plugin-manager/src/patch.ts')
const { saveManifest } = await import('../../../../packages/boot/plugin-manager/src/operations.ts')

const SCHEMA = 'huizuo-golden-plugin-state-fixture.v1'

const fixtures = []

// --- declared-set-plus-disable-roundtrip: the declaration set (dependency
//     record + bundle selection) written by the real saveManifest, then the
//     real writePluginEnabled disable/redundant-disable/enable cycle on one of
//     the declared bundle's rows.
{
  const sandbox = makeSandbox('golden-plugin-state-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const manifest = readProfileManifest('dsh', profileDir)
    // selectBundle('@acme/dsh-extra', true)'s documented selection append and
    // installBundle's exact-save dependency record, written by the same real
    // atomic writer the running manager uses.
    manifest.dependencies['@acme/dsh-extra'] = '1.4.2'
    manifest.dsh.profile.bundles = [...PRODUCT_BUNDLES, '@acme/dsh-extra']
    await saveManifest(profileDir, manifest)

    const declared = [...PRODUCT_BUNDLES, '@acme/dsh-extra']
    const context = {
      name: PROFILE_NAME, dir: profileDir, patchPath: join(profileDir, PROFILE_PATCH_FILENAME),
      installAnchor: installAnchorOf(sandbox.home), cwd: sandbox.home, home: sandbox.home,
      startedBundles: declared, overlays: [], telemetryDisabledEnv: undefined,
    }
    assert.equal(await writePluginEnabled(context, 'acme-extra-row', '@acme/dsh-extra', false), true,
      'the disable edit applies')
    const disabledBytes = readProfileFile(profileDir, PROFILE_PATCH_FILENAME)
    assert.equal(await writePluginEnabled(context, 'acme-extra-row', '@acme/dsh-extra', false), false,
      'a redundant disable is a byte-preserving no-op')
    assert.equal(await writePluginEnabled(context, 'acme-extra-row', '@acme/dsh-extra', true), true,
      're-enabling applies')
    const enabledBytes = readProfileFile(profileDir, PROFILE_PATCH_FILENAME)
    assert.equal(await writePluginEnabled(context, 'acme-extra-row', '@acme/dsh-extra', false), true,
      'disabling again applies')
    assert.equal(readProfileFile(profileDir, PROFILE_PATCH_FILENAME), disabledBytes,
      'the round trip restores the disabled-state bytes')

    const snapshot = snapshotTree(profileDir, ['package.json', PROFILE_PATCH_FILENAME])
    fixtures.push({
      schema: SCHEMA,
      class: 'declared-set-plus-disable-roundtrip',
      synthetic: true,
      byteOrigin: 'real-write-path',
      description:
        'Profile `desktop` initialized by the real initProfile, then the declaration set extended as a real '
        + 'installation records it: the exact-save dependency record `@acme/dsh-extra`: `1.4.2` and the bundle '
        + 'selection append, both persisted by the real plugin-manager saveManifest (atomic, mode 0600 — the '
        + 'bundles-array append is selectBundle\'s documented transformation applied by hand because '
        + 'constructing the Cordis-hosted service needs pnpm and a live loader, an offline boundary), then the '
        + 'real writePluginEnabled disable of the bundle\'s row. Pins: exact bytes with 0600 modes, the manifest '
        + 'round-trip through readProfileManifest, the skipped-bundle set and offline resolution diagnostics in '
        + 'declaration order, the enablement layer parse, the composition warning for the row whose bundle '
        + 'cannot resolve offline (the enablement bytes are kept, never pruned), a clean load performing no '
        + 'writes, and the full redundant-disable → enable → re-disable round trip through the real writer.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      expect: {
        load: 'ok',
        writeOnLoad: 'none',
        layers: [],
        skippedBundles: declared,
        skipReasonIncludes: Object.fromEntries(declared.map(name => [name, ['cannot resolve profile bundle']])),
        manifest: { bundles: declared, dependencies: { '@acme/dsh-extra': '1.4.2' } },
        patchParses: [{ id: 'acme-extra-row', disabled: true }],
        compose: { warnings: ['patch: entry "acme-extra-row" not found'], entries: [] },
        writerRoundTrip: { id: 'acme-extra-row', name: '@acme/dsh-extra', enabledBytes },
      },
    })
  } finally {
    sandbox.cleanup()
  }
}

// --- deselected-bundle-dependency-retained: a bundle whose layer is
//     deselected while its dependency record is retained (selection and
//     uninstallation are distinct durable acts; removal is removeBundle's
//     separate pnpm run).
{
  const sandbox = makeSandbox('golden-plugin-state-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const installed = readProfileManifest('dsh', profileDir)
    installed.dependencies['@acme/dsh-extra'] = '1.4.2'
    installed.dsh.profile.bundles = [...PRODUCT_BUNDLES, '@acme/dsh-extra']
    await saveManifest(profileDir, installed)
    // selectBundle('@acme/dsh-extra', false)'s documented deselection
    // transformation — previous.filter(item => item !== name) with every
    // other manifest field preserved — persisted by the same real writer.
    const deselected = readProfileManifest('dsh', profileDir)
    deselected.dsh = {
      ...deselected.dsh,
      profile: {
        ...deselected.dsh.profile,
        bundles: deselected.dsh.profile.bundles.filter(bundle => bundle !== '@acme/dsh-extra'),
      },
    }
    await saveManifest(profileDir, deselected)

    const snapshot = snapshotTree(profileDir, ['package.json'])
    fixtures.push({
      schema: SCHEMA,
      class: 'deselected-bundle-dependency-retained',
      synthetic: true,
      byteOrigin: 'real-write-path',
      description:
        'The durable state after a bundle layer is disabled while the package stays installed: '
        + '`dsh.profile.bundles` no longer lists `@acme/dsh-extra` but `dependencies` still records the '
        + 'exact-save `1.4.2`. Both manifest writes go through the real plugin-manager saveManifest (the '
        + 'deselection filter is selectBundle\'s documented transformation applied by hand, same offline '
        + 'boundary as the sibling fixture). Pins: the deselected bundle is never resolution-attempted at load '
        + '(it appears in neither layers nor skippedBundles), the dependency record survives verbatim, the '
        + 'management read of the declared-but-uninstalled package fails with the resolution diagnostic '
        + '(bundleManifest throws `cannot resolve profile bundle` — the data source of the not-bundle/'
        + 'not-removable gates), and a clean load performs no writes.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      expect: {
        load: 'ok',
        writeOnLoad: 'none',
        layers: [],
        skippedBundles: PRODUCT_BUNDLES,
        skipReasonIncludes: Object.fromEntries(PRODUCT_BUNDLES.map(name => [name, ['cannot resolve profile bundle']])),
        manifest: { bundles: PRODUCT_BUNDLES, dependencies: { '@acme/dsh-extra': '1.4.2' } },
        patchParses: [],
        compose: { warnings: [], entries: [] },
        bundleManifestThrows: { name: '@acme/dsh-extra', includes: 'cannot resolve profile bundle' },
      },
    })
  } finally {
    sandbox.cleanup()
  }
}

// --- missing-dependency-declaration-kept: the declaration set is intact
//     (dependency record + selection) but node_modules is absent — a profile
//     preserved without its installed tree. The load skips with the
//     resolution diagnostic, and the declaration is never silently dropped.
{
  const sandbox = makeSandbox('golden-plugin-state-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const manifest = readProfileManifest('dsh', profileDir)
    manifest.dependencies['@acme/dsh-ghost'] = '2.0.1'
    manifest.dsh.profile.bundles = [...PRODUCT_BUNDLES, '@acme/dsh-ghost']
    await saveManifest(profileDir, manifest)
    const context = {
      name: PROFILE_NAME, dir: profileDir, patchPath: join(profileDir, PROFILE_PATCH_FILENAME),
      installAnchor: installAnchorOf(sandbox.home), cwd: sandbox.home, home: sandbox.home,
      startedBundles: [...PRODUCT_BUNDLES, '@acme/dsh-ghost'], overlays: [], telemetryDisabledEnv: undefined,
    }
    assert.equal(await writePluginEnabled(context, 'ghost-row', '@acme/dsh-ghost', false), true,
      'the ghost row disable edit applies')

    const snapshot = snapshotTree(profileDir, ['package.json', PROFILE_PATCH_FILENAME])
    fixtures.push({
      schema: SCHEMA,
      class: 'missing-dependency-declaration-kept',
      synthetic: true,
      byteOrigin: 'real-write-path',
      description:
        'A profile whose declaration set is complete — `@acme/dsh-ghost`: `2.0.1` in `dependencies`, the bundle '
        + 'in `dsh.profile.bundles`, a real disable of its row in cordis.patch.yml — but whose node_modules is '
        + 'absent (the durable shape of a profile preserved or synced without its installed tree; every byte '
        + 'written by the real initProfile/saveManifest/writePluginEnabled, no package bytes recorded because '
        + 'none exist). Pins: the load succeeds and skips the ghost with the resolution diagnostic naming the '
        + 'bundle and the `dsh plugin --profile desktop install` remedy, the manifest and enablement bytes are '
        + 'never rewritten or pruned by the load, composition warns exactly `patch: entry "ghost-row" not '
        + 'found` and never throws, and the management read of the missing dependency throws the resolution '
        + 'diagnostic rather than reading the absence as emptiness.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      expect: {
        load: 'ok',
        writeOnLoad: 'none',
        layers: [],
        skippedBundles: [...PRODUCT_BUNDLES, '@acme/dsh-ghost'],
        skipReasonIncludes: {
          ...Object.fromEntries(PRODUCT_BUNDLES.map(name => [name, ['cannot resolve profile bundle']])),
          '@acme/dsh-ghost': ['cannot resolve profile bundle', '"@acme/dsh-ghost"', "dsh plugin --profile desktop install"],
        },
        manifest: { bundles: [...PRODUCT_BUNDLES, '@acme/dsh-ghost'], dependencies: { '@acme/dsh-ghost': '2.0.1' } },
        patchParses: [{ id: 'ghost-row', disabled: true }],
        compose: { warnings: ['patch: entry "ghost-row" not found'], entries: [] },
        bundleManifestThrows: { name: '@acme/dsh-ghost', includes: 'cannot resolve profile bundle' },
      },
    })
  } finally {
    sandbox.cleanup()
  }
}

// --- exemption-gated-bundle-load: a selected third-party bundle whose
//     engines.dsh the runtime does not satisfy, installed under node_modules,
//     with the exact-version exemption granted. The declaration set, the
//     installed package, and compatibility.json act as one durable unit: the
//     exemption alone gates the layer load.
{
  const sandbox = makeSandbox('golden-plugin-state-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const packageDir = join(profileDir, 'node_modules', '@acme', 'dsh-legacy')
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
      name: '@acme/dsh-legacy',
      version: '1.0.0',
      description: 'Synthetic third-party bundle for the golden plugin-state fixtures.',
      engines: { dsh: '0.1.0' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, undefined, 2) + '\n')
    writeFileSync(join(packageDir, 'cordis.patch.yml'), "- insert:\n    - id: legacy-row\n      name: '@acme/dsh-legacy'\n")

    const manifest = readProfileManifest('dsh', profileDir)
    manifest.dependencies['@acme/dsh-legacy'] = '1.0.0'
    manifest.dsh.profile.bundles = [...PRODUCT_BUNDLES, '@acme/dsh-legacy']
    await saveManifest(profileDir, manifest)

    const denied = loadProfile('dsh', PROFILE_NAME, installAnchorOf(sandbox.home), sandbox.home)
    assert.ok(
      denied.skippedBundles.some(skipped => skipped.packageName === '@acme/dsh-legacy'
        && skipped.reason.includes('is incompatible with dsh 0.2.2-rc.1')),
      'before the grant the real load denies the incompatible bundle',
    )
    await setProfileVersionExemption(profileDir, '@acme/dsh-legacy@1.0.0', RUNTIME_VERSION, true, true)

    const snapshot = snapshotTree(profileDir, ['package.json', 'compatibility.json'])
    fixtures.push({
      schema: SCHEMA,
      class: 'exemption-gated-bundle-load',
      synthetic: true,
      byteOrigin:
        'real-write-path (initProfile + saveManifest declaration-set write + setProfileVersionExemption grant); '
        + 'the node_modules/@acme/dsh-legacy package is a synthetic fixture bundle (no real package exists), '
        + 'authored to the dsh.bundle contract and read back only through the real resolution and '
        + 'compatibility paths',
      description:
        'A selected, installed third-party bundle whose `engines.dsh: 0.1.0` the runtime 0.2.2-rc.1 does not '
        + 'satisfy, with the exact-version exemption `@acme/dsh-legacy@1.0.0` → `0.2.2-rc.1` granted in '
        + 'compatibility.json (real grant, mode 0600). Pins: with the grant the real load resolves the bundle '
        + 'and composes its inserted row (the only offline-resolvable layer in the batch); revoking the '
        + 'exemption through the real writer leaves exactly `{}\\n` and the next load skips the bundle with '
        + 'the incompatibility diagnostic (`not active`, requirements `{"engines.dsh":"0.1.0"}`); re-granting '
        + 'restores the recorded compatibility bytes and the layer, and the full cycle restores the recorded '
        + 'medium byte-for-byte. The enablement layer stays the untouched template throughout.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      expect: {
        load: 'ok',
        writeOnLoad: 'none',
        layers: ['@acme/dsh-legacy'],
        skippedBundles: PRODUCT_BUNDLES,
        skipReasonIncludes: Object.fromEntries(PRODUCT_BUNDLES.map(name => [name, ['cannot resolve profile bundle']])),
        manifest: { bundles: [...PRODUCT_BUNDLES, '@acme/dsh-legacy'], dependencies: { '@acme/dsh-legacy': '1.0.0' } },
        patchParses: [],
        compose: { warnings: [], entries: [{ id: 'legacy-row', name: '@acme/dsh-legacy' }] },
        exemptions: { '@acme/dsh-legacy@1.0.0': [RUNTIME_VERSION] },
        exemptionGate: {
          key: '@acme/dsh-legacy@1.0.0',
          deniedBundle: '@acme/dsh-legacy',
          revokedReasonIncludes: [
            'is incompatible with dsh 0.2.2-rc.1',
            '{"engines.dsh":"0.1.0"}',
            'Exact-version exemption: not active.',
          ],
          revokeLeaves: '{}\n',
        },
      },
    })
  } finally {
    sandbox.cleanup()
  }
}

// --- corrupt-manifest-refused-isolated: the declaration set is unreadable,
//     the load fails loud with the raw parse error, and the sibling state
//     files stay readable — one corrupt file never condemns the others, and
//     nothing is ever repaired in place.
{
  const sandbox = makeSandbox('golden-plugin-state-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    await setProfileVersionExemption(profileDir, '@acme/dsh-legacy@1.0.0', RUNTIME_VERSION, true, true)
    const healthy = readProfileFile(profileDir, 'package.json')
    writeFileSync(join(profileDir, 'package.json'), healthy.slice(0, healthy.indexOf('"dsh"')))

    const snapshot = snapshotTree(profileDir, ['compatibility.json'])
    fixtures.push({
      schema: SCHEMA,
      class: 'corrupt-manifest-refused-isolated',
      synthetic: true,
      byteOrigin:
        'real-write-path (initProfile + setProfileVersionExemption grant), then package.json truncated '
        + 'mid-document (documented synthetic corruption of the declaration set)',
      description:
        'A profile whose package.json is not valid JSON. Recovery must fail loud: loadProfile propagates the '
        + 'raw JSON SyntaxError (never wrapped, never read as empty, never repaired in place), while the '
        + 'sibling state files stay readable on their own — the enablement layer still parses and the '
        + 'compatibility grant still reads back — and no byte of the medium is rewritten by any of the reads.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      expect: {
        manifestCorrupt: 'SyntaxError',
        siblingReads: {
          patchParses: [],
          exemptions: { '@acme/dsh-legacy@1.0.0': [RUNTIME_VERSION] },
        },
      },
    })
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
console.log(`golden plugin-state batch: ${fixtures.length} fixtures generated and self-checked through the real profile-boot/app-boot/plugin-manager read-write paths`)
