/**
 * Regenerate the golden user-patch fixtures (desktop batch, class user-patch).
 * All payloads are synthetic; no real member data, filesystem state beyond the
 * per-fixture sandbox, or network.
 *
 * The profile layer's durable bytes are produced by the REAL write paths of
 * this repository wherever a product writer exists: app-boot initProfile
 * writes the shipped template, and plugin-manager's writePluginEnabled
 * performs the comment-preserving enablement edit through writeFileAtomic
 * (mode 0600). The Harness-home layer (`dshHome/cordis.patch.yml`) is a
 * user-authored file — no product code writes it — so its bytes are synthetic
 * user-authored and labeled as such in `byteOrigin`. Corruption fixtures start
 * from real or authored bytes and apply one documented byte replacement each.
 *
 * A fixture is written only after the shared driver confirms its recorded
 * expectations on a fresh sandbox through the real read paths
 * (loadProfile / loadOptionalPatches / readProfilePatches /
 * applyEntryPatches), so a fixture that no longer recovers as pinned fails
 * generation instead of drifting silently.
 *
 * Usage: node --experimental-transform-types tests/migration/golden/user-patch/generate.mjs
 */
import assert from 'node:assert/strict'
import { readdirSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installAnchorOf } from '../../helpers/fixture-install.mjs'

import { installOfflineResolveHooks } from '../../helpers/offline-resolve-hooks-user-patch.mjs'

installOfflineResolveHooks()

const {
  PROFILE_NAME, HOME_PATCH_RELATIVE, makeSandbox, profileDirOf, materialize,
  readProfileFile, readHomeFile, makeContext,
} = await import('./recover-driver.mjs')
const {
  initProfile, loadProfile, loadOptionalPatches, readProfilePatches,
  getDshRuntimeVersion, PROFILE_PATCH_FILENAME,
} = await import('@deepseek-ai/dsh-app-boot')
const { writePluginEnabled } = await import('../../../../packages/boot/plugin-manager/src/patch.ts')
const { applyEntryPatches } = await import('@deepseek-ai/cordis-plugin-include')

const SCHEMA = 'huizuo-golden-user-patch-fixture.v1'

/** The R71 product desktop profile's real bundle tuple (r71-implementation/source/profile-templates). */
const PRODUCT_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/** The candidate's real runtime version; generation aborts on drift rather than re-pinning silently. */
const RUNTIME_VERSION = getDshRuntimeVersion()
assert.equal(RUNTIME_VERSION, '0.2.2-rc.1',
  `golden user-patch fixtures pin the candidate runtime 0.2.2-rc.1; found ${RUNTIME_VERSION} — regenerate deliberately`)

/** The base row the composition pins patch against: an enabled agent-loop with a base config. */
const COMPOSE_BASE = [{ id: 'agent-loop', name: '@deepseek-ai/dsh-agent-loop', disabled: true, config: { value: 'base' } }]

/** Collect include-style warnings with the loader's %C substitution applied (as composeEntries renders them). */
function collectWarnings() {
  const warnings = []
  const warn = (format, ...args) => {
    let index = 0
    warnings.push(format.replace(/%C/g, () => JSON.stringify(args[index++])))
  }
  return { warnings, warn }
}

/** Snapshot every regular file of one profile directory as exact text; modes recorded only for `pinModes` entries. */
function snapshotProfileDir(profileDir, pinModes = []) {
  const files = {}
  const modes = {}
  for (const entry of readdirSync(profileDir).sort()) {
    const path = join(profileDir, entry)
    assert.ok(statSync(path).isFile(), `user-patch fixture holds only regular files; found ${entry}`)
    files[entry] = readProfileFile(profileDir, entry)
    if (pinModes.includes(entry)) modes[entry] = (statSync(path).mode & 0o777).toString(8)
  }
  return { files, modes }
}

function snapshotAll(dir) {
  const all = {}
  for (const entry of readdirSync(dir).sort()) all[entry] = readProfileFile(dir, entry)
  return all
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
    const context = makeContext(home, fixture, PRODUCT_BUNDLES)

    if (fixture.expect.profilePatches !== undefined) {
      const profile = loadProfile('dsh', fixture.profileName, installAnchorOf(home), home)
      assert.deepEqual(profile.patches, fixture.expect.profilePatches, `${fixture.class}: profile user layer parses`)
      assert.deepEqual(
        profile.skippedBundles.map(skipped => skipped.packageName), PRODUCT_BUNDLES,
        `${fixture.class}: skipped bundle set`,
      )
      for (const skipped of profile.skippedBundles) {
        assert.ok(skipped.reason.includes('cannot resolve profile bundle'), `${fixture.class}: offline skip reason`)
      }
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: a clean load performs no writes`)
    }
    if (fixture.expect.patchOrder !== undefined) {
      const patches = readProfilePatches('dsh', makeContext(home, fixture, PRODUCT_BUNDLES))
      assert.deepEqual(patches, fixture.expect.patchOrder, `${fixture.class}: profile layer precedes home layer`)
    }
    if (fixture.expect.homeWins !== undefined) {
      const patches = readProfilePatches('dsh', makeContext(home, fixture, PRODUCT_BUNDLES))
      const { warnings, warn } = collectWarnings()
      const composed = applyEntryPatches(structuredClone(COMPOSE_BASE), structuredClone(patches), warn)
      assert.deepEqual(warnings, [], `${fixture.class}: composition warns on nothing`)
      assert.equal(
        composed[0].disabled, fixture.expect.homeWins.disabled,
        `${fixture.class}: the home layer, applied last, wins`,
      )
    }
    if (fixture.expect.homeOptional !== undefined) {
      rmSync(join(home, HOME_PATCH_RELATIVE))
      const patches = readProfilePatches('dsh', makeContext(home, fixture, PRODUCT_BUNDLES))
      assert.deepEqual(patches, fixture.expect.homeOptional, `${fixture.class}: a missing home layer is no layer`)
    }
    if (fixture.expect.homeCorrupt !== undefined) {
      assert.throws(
        () => loadOptionalPatches('dsh', join(home, HOME_PATCH_RELATIVE)),
        new RegExp(fixture.expect.homeCorrupt),
        `${fixture.class}: an unparsable home layer fails loud`,
      )
      assert.throws(
        () => readProfilePatches('dsh', makeContext(home, fixture, PRODUCT_BUNDLES)),
        new RegExp(fixture.expect.homeCorrupt),
        `${fixture.class}: the launcher's patch read fails loud on the home layer`,
      )
      const profilePatches = loadOptionalPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME))
      assert.deepEqual(profilePatches, fixture.expect.profilePatches, `${fixture.class}: the profile layer still parses`)
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: a refused layer is never rewritten`)
      assert.equal(
        readHomeFile(home, HOME_PATCH_RELATIVE), fixture.homeFiles[HOME_PATCH_RELATIVE],
        `${fixture.class}: the corrupt home bytes are never rewritten`,
      )
    }
    if (fixture.expect.profileCorrupt !== undefined) {
      assert.throws(
        () => loadProfile('dsh', fixture.profileName, installAnchorOf(home), home),
        new RegExp(fixture.expect.profileCorrupt),
        `${fixture.class}: an invalid profile layer fails loud on a full load`,
      )
      const bundlesOnly = loadProfile('dsh', fixture.profileName, installAnchorOf(home), home, { userLayer: false })
      assert.deepEqual(bundlesOnly.patches, [], `${fixture.class}: a bundles-only load skips the user layer`)
      assert.throws(
        () => loadOptionalPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME)),
        new RegExp(fixture.expect.profileCorrupt),
        `${fixture.class}: the patch loader never silently skips the invalid layer`,
      )
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: a refused layer is never rewritten`)
    }
    if (fixture.expect.unknownTargetWarnings !== undefined) {
      const patches = loadOptionalPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME))
      const { warnings, warn } = collectWarnings()
      const composed = applyEntryPatches(
        [{ id: 'real-row', name: '@deepseek-ai/dsh-agent-loop' }], structuredClone(patches), warn,
      )
      assert.deepEqual(warnings, fixture.expect.unknownTargetWarnings, `${fixture.class}: exact per-entry warnings`)
      assert.deepEqual(composed, fixture.expect.unknownTargetComposed, `${fixture.class}: valid siblings still apply`)
      assert.deepEqual(snapshotAll(profileDir), before, `${fixture.class}: composition never rewrites the medium`)
    }
    if (fixture.expect.writerRoundTrip !== undefined) {
      const context2 = makeContext(home, fixture, PRODUCT_BUNDLES)
      const turned = await writePluginEnabled(context2, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
      assert.equal(turned, true, `${fixture.class}: the enablement edit applies`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), fixture.expect.writerRoundTrip.disabledBytes,
        `${fixture.class}: the disabled-state bytes are the recorded ones`,
      )
      const repeat = await writePluginEnabled(context2, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
      assert.equal(repeat, false, `${fixture.class}: a redundant edit is a no-op`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), fixture.expect.writerRoundTrip.disabledBytes,
        `${fixture.class}: the no-op edit performs no write`,
      )
      const back = await writePluginEnabled(context2, 'agent-loop', '@deepseek-ai/dsh-agent-loop', true)
      assert.equal(back, true, `${fixture.class}: re-enabling applies`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), fixture.files[PROFILE_PATCH_FILENAME],
        `${fixture.class}: the round trip restores the recorded medium`,
      )
    }
    if (fixture.expect.legacyParsed !== undefined) {
      const patches = loadOptionalPatches('dsh', join(profileDir, PROFILE_PATCH_FILENAME))
      assert.deepEqual(patches, fixture.expect.legacyParsed, `${fixture.class}: legacy bytes parse, !!js nodes preserved`)
    }
    if (fixture.expect.legacyEnableBytes !== undefined) {
      const context3 = makeContext(home, fixture, PRODUCT_BUNDLES)
      const enabled = await writePluginEnabled(context3, 'agent-loop', '@deepseek-ai/dsh-agent-loop', true)
      assert.equal(enabled, true, `${fixture.class}: the legacy override edits in place`)
      assert.equal(
        readProfileFile(profileDir, PROFILE_PATCH_FILENAME), fixture.expect.legacyEnableBytes,
        `${fixture.class}: the enabled legacy bytes are the recorded ones (comment and !!js row preserved)`,
      )
    }
  } finally {
    sandbox.cleanup()
  }
}

const fixtures = []

// --- profile-layer-enablement-roundtrip: the real initProfile template plus
//     the real writePluginEnabled disable/redundant-disable/enable cycle.
{
  const sandbox = makeSandbox('golden-user-patch-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const context = makeContext(sandbox.home, { profileName: PROFILE_NAME }, PRODUCT_BUNDLES)

    assert.equal(
      readProfileFile(profileDir, PROFILE_PATCH_FILENAME),
      '# Your patch layer for this dsh profile, applied after every bundle layer:\n'
      + '# a top-level YAML array of loader patch entries (id-targeted config\n'
      + '# overrides, disables, and insert lists; `!!js` expressions allowed).\n'
      + '[]\n',
      'the shipped template is the canonical empty patch list',
    )

    const disabled = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
    assert.equal(disabled, true, 'the disable edit applies')
    const disabledBytes = readProfileFile(profileDir, PROFILE_PATCH_FILENAME)
    const disabledMode = (statSync(join(profileDir, PROFILE_PATCH_FILENAME)).mode & 0o777).toString(8)
    assert.equal(disabledMode, '600', 'the atomic rewrite narrows the template to 0600')
    assert.ok(disabledBytes.startsWith('# Your patch layer'), 'the template header comment survives the edit')

    const repeat = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
    assert.equal(repeat, false, 'a redundant disable is a byte-preserving no-op')
    assert.equal(readProfileFile(profileDir, PROFILE_PATCH_FILENAME), disabledBytes)

    const enabled = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', true)
    assert.equal(enabled, true, 're-enabling applies')
    const snapshot = snapshotProfileDir(profileDir, [PROFILE_PATCH_FILENAME])

    const fixture = {
      schema: SCHEMA,
      class: 'profile-layer-enablement-roundtrip',
      synthetic: true,
      byteOrigin: 'real-write-path',
      description:
        'Profile `desktop` initialized by the real initProfile (shipped empty patch template at mode 0644), then '
        + 'the real plugin-manager writePluginEnabled cycle: disable agent-loop (writeFileAtomic rewrite at mode '
        + '0600, template header comment preserved), a redundant disable that returns false and writes nothing, '
        + 'and a re-enable that keeps an explicit `disabled: false` override (the offline bundle layers cannot '
        + 'resolve, so the redundancy-pruning "implied" check sees no row and keeps the explicit switch — the '
        + 'deterministic offline behavior of the real writer). Pins: exact final bytes and 0600 mode, the '
        + 'recorded disabled-state bytes, no-op idempotence, and the full round trip through the real writer.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      expect: {
        profilePatches: [{ id: 'agent-loop', disabled: false }],
        writerRoundTrip: { disabledBytes },
      },
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

// --- legacy-r71-era-bytes-editable: user-authored bytes in the earlier
//     product generation's writer style, then one real enablement edit.
{
  const authored =
    '# User patch layer, written by an earlier product generation.\n'
    + '- id: agent-loop\n'
    + '  disabled: false\n'
    + '- id: session-telemetry-otel\n'
    + '  config:\n'
    + '    endpoint: !!js process.env.DSH_TELEMETRY_ENDPOINT\n'
  const sandbox = makeSandbox('golden-user-patch-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    writeFileSync(join(profileDir, PROFILE_PATCH_FILENAME), authored)
    const context = makeContext(sandbox.home, { profileName: PROFILE_NAME }, PRODUCT_BUNDLES)

    const disabled = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false)
    assert.equal(disabled, true, 'the legacy override edits in place')
    const disabledBytes = readProfileFile(profileDir, PROFILE_PATCH_FILENAME)
    assert.ok(disabledBytes.startsWith('# User patch layer'), 'the legacy header comment survives')
    assert.ok(disabledBytes.includes('!!js process.env.DSH_TELEMETRY_ENDPOINT'), 'the !!js row is untouched')
    const snapshot = snapshotProfileDir(profileDir)

    const enabled = await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', true)
    assert.equal(enabled, true, 're-enabling the legacy override applies')
    const enabledBytes = readProfileFile(profileDir, PROFILE_PATCH_FILENAME)

    const fixture = {
      schema: SCHEMA,
      class: 'legacy-r71-era-bytes-editable',
      synthetic: true,
      byteOrigin:
        'synthetic user-authored bytes in the earlier product generation\'s writer style (block-style overrides, '
        + 'a redundant explicit `disabled: false`, one `!!js` config row), then one real writePluginEnabled edit '
        + '(documented simulation of a profile carried forward from an R71-era installation)',
      description:
        'A profile patch layer as an earlier product generation could have left it: block style, a redundant '
        + 'explicit `disabled: false` override, and a telemetry row whose endpoint is a `!!js` expression. The '
        + 'current reader must parse it (expression nodes preserved), and the current writer must edit the '
        + 'enablement override in place without disturbing the header comment or the `!!js` row. Pins: the exact '
        + 'disabled-state and re-enabled bytes, and the parsed patch list with the expression node intact.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: {},
      expect: {
        legacyParsed: [
          { id: 'agent-loop', disabled: true },
          { id: 'session-telemetry-otel', config: { endpoint: { __jsExpr: 'process.env.DSH_TELEMETRY_ENDPOINT' } } },
        ],
        legacyEnableBytes: enabledBytes,
      },
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

// --- home-layer-overrides-profile-layer: both user layers present; the home
//     layer applies last and wins; a missing home layer is no layer at all.
{
  const homeBytes =
    '# Machine-local overrides: applied over every profile on this machine.\n'
    + '- id: agent-loop\n'
    + '  disabled: false\n'
  const sandbox = makeSandbox('golden-user-patch-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const context = makeContext(sandbox.home, { profileName: PROFILE_NAME }, PRODUCT_BUNDLES)
    assert.equal(await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false), true)
    writeFileSync(join(sandbox.home, HOME_PATCH_RELATIVE), homeBytes)

    const snapshot = snapshotProfileDir(profileDir, [PROFILE_PATCH_FILENAME])
    const fixture = {
      schema: SCHEMA,
      class: 'home-layer-overrides-profile-layer',
      synthetic: true,
      byteOrigin:
        'real-write-path (profile layer: initProfile + writePluginEnabled) + synthetic user-authored home layer '
        + '(the Harness-home cordis.patch.yml is a user-authored file with no product writer)',
      description:
        'The profile layer disables agent-loop; the Harness-home layer re-enables it for every profile on the '
        + 'machine. readProfilePatches stacks bundle layers, then the profile layer, then the home layer, then '
        + 'launch overlays, then the telemetry switch (app-boot profile-context), so the home patch is applied '
        + 'last and wins. Pins: the exact two-patch order, the composed row ending enabled, and the home layer '
        + 'being optional — a missing home file is no layer, never an error (loadOptionalPatches returns '
        + 'undefined).',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      homeFiles: { [HOME_PATCH_RELATIVE]: homeBytes },
      expect: {
        profilePatches: [{ id: 'agent-loop', disabled: true }],
        patchOrder: [{ id: 'agent-loop', disabled: true }, { id: 'agent-loop', disabled: false }],
        homeWins: { disabled: false },
        homeOptional: [{ id: 'agent-loop', disabled: true }],
      },
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

// --- corrupt-home-layer-fail-loud: an unparsable home layer fails loud at
//     boot and is never silently skipped; the profile layer still parses.
{
  const corruptHome = 'invalid: [unclosed\n'
  const sandbox = makeSandbox('golden-user-patch-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    const context = makeContext(sandbox.home, { profileName: PROFILE_NAME }, PRODUCT_BUNDLES)
    assert.equal(await writePluginEnabled(context, 'agent-loop', '@deepseek-ai/dsh-agent-loop', false), true)
    writeFileSync(join(sandbox.home, HOME_PATCH_RELATIVE), corruptHome)

    const snapshot = snapshotProfileDir(profileDir, [PROFILE_PATCH_FILENAME])
    const fixture = {
      schema: SCHEMA,
      class: 'corrupt-home-layer-fail-loud',
      synthetic: true,
      byteOrigin:
        'real-write-path (profile layer) + synthetic user-authored home bytes, then one documented replacement '
        + 'with unparsable YAML (documented synthetic corruption of the home layer)',
      description:
        'The Harness-home patch layer is present but unparsable. A present patch file that cannot apply is a '
        + 'misconfiguration and must fail loud at boot, never be silently skipped (loadOptionalPatches contract): '
        + 'both the direct loader and the launcher\'s readProfilePatches throw the parse diagnostic. The profile '
        + 'layer is unaffected and still parses; neither layer\'s bytes are ever rewritten by a refused read.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: snapshot.modes,
      homeFiles: { [HOME_PATCH_RELATIVE]: corruptHome },
      expect: {
        homeCorrupt: 'failed to parse patches ',
        profilePatches: [{ id: 'agent-loop', disabled: true }],
      },
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

// --- corrupt-profile-layer-refused: a present-but-invalid profile layer
//     fails loud on a full load, is skipped by a bundles-only load, and is
//     never rewritten.
{
  const corruptProfile = 'id: not-a-list\n'
  const sandbox = makeSandbox('golden-user-patch-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    writeFileSync(join(profileDir, PROFILE_PATCH_FILENAME), corruptProfile)

    const snapshot = snapshotProfileDir(profileDir)
    const fixture = {
      schema: SCHEMA,
      class: 'corrupt-profile-layer-refused',
      synthetic: true,
      byteOrigin:
        'real-write-path (initProfile), then cordis.patch.yml replaced by a YAML mapping (documented synthetic '
        + 'corruption of the profile user layer)',
      description:
        'The profile\'s own cordis.patch.yml is present but is a YAML mapping, not a loader patch list. A full '
        + 'loadProfile fails loud (`must be a top-level YAML array of loader patch entries`); a bundles-only '
        + 'load (`userLayer: false`, the recovery-diagnostic and dump path) succeeds with an empty user layer so '
        + 'a broken user file cannot take down bundle inspection; and the patch loader itself never silently '
        + 'skips the invalid file. The medium is never rewritten by any of the three reads.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: {},
      expect: {
        profileCorrupt: 'must be a top-level YAML array of loader patch entries',
      },
    }
    fixtures.push(fixture)
  } finally {
    sandbox.cleanup()
  }
}

// --- unknown-target-warnings: references to rows the composition does not
//     carry warn loudly per entry and never throw; valid siblings still apply.
{
  const authored =
    '# Ghost rows, name mismatches, and bad inserts warn loudly per entry; valid siblings still apply.\n'
    + '- id: ghost-row\n'
    + '  config:\n'
    + '    value: 1\n'
    + '- config:\n'
    + '    value: 2\n'
    + '- id: real-row\n'
    + "  name: '@other/wrong-name'\n"
    + '  disabled: true\n'
    + '- id: ghost-group\n'
    + '  insert:\n'
    + "    - id: child\n"
    + "      name: '@acme/child'\n"
    + '- id: real-row\n'
    + '  insert:\n'
    + "    - id: orphan\n"
    + "      name: '@acme/orphan'\n"
    + '- id: real-row\n'
    + '  config:\n'
    + '    value: 3\n'
  const sandbox = makeSandbox('golden-user-patch-gen-')
  try {
    const profileDir = profileDirOf(sandbox.home, PROFILE_NAME)
    initProfile(profileDir, PRODUCT_BUNDLES)
    writeFileSync(join(profileDir, PROFILE_PATCH_FILENAME), authored)

    const snapshot = snapshotProfileDir(profileDir)
    const fixture = {
      schema: SCHEMA,
      class: 'unknown-target-warnings',
      synthetic: true,
      byteOrigin:
        'synthetic user-authored bytes (hand-written patch entries; no product writer authors overrides toward '
        + 'rows the composition does not carry)',
      description:
        'A user patch layer referencing rows the composition does not carry: an override for an absent id, a '
        + 'non-insert patch without an id, a name-mismatched override, an insert into an absent group, and an '
        + 'insert into a non-group row. Each is a loud per-entry Loader warning with the exact diagnostic '
        + '(cordis-plugin-include applyEntryPatches), never a throw and never a silent misapplication — one '
        + 'overlay shared across surfaces does not have to match every tree — while the valid sibling override '
        + 'still applies. File-level invalidity (the corrupt-* fixtures) is the fail-loud complement of this '
        + 'row-level warn-and-skip contract. Pins: the five exact warnings in order, the composed tree, and the '
        + 'medium never being rewritten.',
      profileName: PROFILE_NAME,
      files: snapshot.files,
      modes: {},
      expect: {
        unknownTargetWarnings: [
          'patch: entry "ghost-row" not found',
          'patch: id is required for non-insert patches',
          'patch: name mismatch for "real-row" (expected "@deepseek-ai/dsh-agent-loop", got "@other/wrong-name"), skipping',
          'patch insert: entry "ghost-group" not found',
          'patch insert: entry "real-row" is not a group',
        ],
        unknownTargetComposed: [{ id: 'real-row', name: '@deepseek-ai/dsh-agent-loop', config: { value: 3 } }],
      },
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
console.log(`golden user-patch batch: ${fixtures.length} fixtures generated and self-checked through the real profile-boot/app-boot/plugin-manager read-write paths`)
