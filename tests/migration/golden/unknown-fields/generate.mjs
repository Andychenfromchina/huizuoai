/**
 * Regenerate the golden unknown-fields fixtures (desktop batch, class
 * unknown-fields). All payloads are synthetic; no real member data,
 * filesystem state beyond the per-fixture sandbox, or network.
 *
 * Two real read/write paths of this repository produce or consume every
 * durable byte (stage1-r30 reconnaissance, class unknown-fields):
 * - `desktop/settings.json`: apps/desktop `readDesktopSettings`. Its only
 *   write is the exclusive creation of the default document when the file is
 *   missing (0600 under a 0700 directory); afterwards it is a pure reader
 *   that picks known fields, falls back to defaults with one console.warn on
 *   unreadable or invalid content, and NEVER rewrites the medium — so
 *   non-default or corrupt bytes are always user-authored, and fixtures that
 *   carry them start from the real default bytes plus one documented byte
 *   edit each, labeled in `byteOrigin`.
 * - `compatibility.json`: app-boot `readProfileCompatibility` /
 *   `setProfileVersionExemption` (locked atomic writer, 0600). The valid
 *   grant bytes come from the real writer; the two unknown/invalid records
 *   are one documented edit, labeled in `byteOrigin`.
 *
 * A fixture is written only after the shared driver confirms its recorded
 * expectations on a fresh sandbox, so a fixture that no longer recovers as
 * pinned fails generation instead of drifting silently.
 *
 * Usage: node --experimental-transform-types tests/migration/golden/unknown-fields/generate.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installOfflineResolveHooks } from '../../helpers/offline-resolve-hooks-unknown-fields.mjs'

installOfflineResolveHooks()

const {
  R71_USERDATA_RELATIVE_ROOT, PROFILE_NAME, SETTINGS_RELATIVE, COMPATIBILITY_RELATIVE,
  makeSandbox, layoutRootOf, materialize, readLayoutFile, captureWarns,
} = await import('./recover-driver.mjs')
const { getDshRuntimeVersion, readProfileCompatibility, setProfileVersionExemption } =
  await import('@deepseek-ai/dsh-app-boot')
const { readDesktopSettings } = await import('../../../../apps/desktop/src/settings.ts')

const SCHEMA = 'huizuo-golden-unknown-fields-fixture.v1'

/** The candidate's real runtime version; generation aborts on drift rather than re-pinning silently. */
const RUNTIME_VERSION = getDshRuntimeVersion()
assert.equal(RUNTIME_VERSION, '0.2.2-rc.1',
  `golden unknown-fields fixtures pin the candidate runtime 0.2.2-rc.1; found ${RUNTIME_VERSION} — regenerate deliberately`)

const DEFAULT_SETTINGS = { updates: { allowTestAuthPopupWindow: false } }

/** The stable, path-free phrase of the settings reader's fallback diagnostic (apps/desktop/src/settings.ts). */
const SETTINGS_FALLBACK_PHRASE = 'using defaults because settings could not be loaded'

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** Read every file below one fixture root as exact text, keyed by root-relative path. */
function snapshotAll(layoutRoot, fixtureFiles) {
  const all = {}
  for (const relative of Object.keys(fixtureFiles)) all[relative] = readLayoutFile(layoutRoot, relative)
  return all
}

/** Mode of one file as an octal string. */
function modeOf(path) {
  return (statSync(path).mode & 0o777).toString(8)
}

/**
 * Run one desktop-settings fixture's pinned expectations on a fresh sandbox
 * through the real readDesktopSettings. A failed expectation aborts generation.
 */
async function checkSettingsFixture(fixture) {
  const sandbox = materialize(fixture)
  try {
    const { userData, layoutRoot } = sandbox
    assert.ok(userData.endsWith(R71_USERDATA_RELATIVE_ROOT), 'sandbox uses the R71 userData layout')
    const settingsPath = join(userData, SETTINGS_RELATIVE)
    const first = await captureWarns(() => readDesktopSettings(userData))
    assert.deepEqual(first.result, fixture.expect.settings, `${fixture.class}: first read returns the pinned settings`)
    if (fixture.expect.createdBytes !== undefined) {
      // The missing-file creation branch: the default document is created
      // exclusively, then read back; a second read is a pure read.
      assert.equal(fixture.files[SETTINGS_RELATIVE], undefined, `${fixture.class}: fixture starts without a settings document`)
      assert.equal(readLayoutFile(layoutRoot, SETTINGS_RELATIVE), fixture.expect.createdBytes, `${fixture.class}: created bytes exact`)
      assert.equal(modeOf(settingsPath), fixture.expect.createdMode, `${fixture.class}: created file mode`)
      assert.equal(modeOf(join(userData, 'desktop')), fixture.expect.createdDirMode, `${fixture.class}: created directory mode`)
    }
    assert.equal(first.warns.length, fixture.expect.warn, `${fixture.class}: warn count on first read`)
    if (fixture.expect.warn > 0) {
      const message = String(first.warns[0][0])
      assert.ok(message.includes(settingsPath), `${fixture.class}: the warning names the settings path`)
      assert.ok(message.includes(SETTINGS_FALLBACK_PHRASE), `${fixture.class}: the warning carries the stable fallback phrase`)
    }
    if (fixture.expect.createdBytes === undefined) {
      // An existing document belongs to the user: bytes and mode are never rewritten.
      assert.equal(
        sha256(readLayoutFile(layoutRoot, SETTINGS_RELATIVE)), sha256(fixture.files[SETTINGS_RELATIVE]),
        `${fixture.class}: the read never rewrites the medium`,
      )
      assert.equal(modeOf(settingsPath), fixture.modes[SETTINGS_RELATIVE], `${fixture.class}: the read never re-modes the file`)
    }
    if (fixture.expect.preservedUnknownFields !== undefined) {
      const parsed = JSON.parse(readLayoutFile(layoutRoot, SETTINGS_RELATIVE))
      for (const [path, value] of fixture.expect.preservedUnknownFields) {
        const resolved = path.split('.').reduce((node, key) => node?.[key], parsed)
        assert.deepEqual(resolved, value, `${fixture.class}: unknown field ${path} preserved on disk`)
      }
    }
    // A second read is a pure read in every case: same settings, no further writes.
    const before = snapshotAll(layoutRoot, fixture.expect.createdBytes !== undefined
      ? { [SETTINGS_RELATIVE]: true } : fixture.files)
    const second = await captureWarns(() => readDesktopSettings(userData))
    assert.deepEqual(second.result, fixture.expect.settings, `${fixture.class}: second read returns the pinned settings`)
    assert.equal(second.warns.length, fixture.expect.warn, `${fixture.class}: warn count on second read`)
    const after = snapshotAll(layoutRoot, fixture.expect.createdBytes !== undefined
      ? { [SETTINGS_RELATIVE]: true } : fixture.files)
    assert.deepEqual(after, before, `${fixture.class}: the second read performs no writes`)
  } finally {
    sandbox.cleanup()
  }
}

/**
 * Run the profile-compatibility fixture's pinned expectations on a fresh
 * sandbox through the real readProfileCompatibility /
 * setProfileVersionExemption. A failed expectation aborts generation.
 */
async function checkCompatibilityFixture(fixture) {
  const sandbox = materialize(fixture)
  try {
    const { layoutRoot } = sandbox
    const compatibilityPath = join(layoutRoot, COMPATIBILITY_RELATIVE)
    const compatibility = readProfileCompatibility(layoutRoot)
    assert.deepEqual(compatibility.exemptions, fixture.expect.exemptions, `${fixture.class}: valid records still apply`)
    assert.equal(compatibility.warnings.length, fixture.expect.warningPatterns.length, `${fixture.class}: warning count`)
    for (const [index, pattern] of fixture.expect.warningPatterns.entries()) {
      assert.ok(compatibility.warnings[index].includes(pattern), `${fixture.class}: warning ${index} carries the pinned phrase`)
    }
    assert.equal(compatibility.rewritable, fixture.expect.rewritable, `${fixture.class}: rewritable flag`)
    // A file the reader rejected is never rewritten: grants and revocations both refuse.
    await assert.rejects(
      () => setProfileVersionExemption(layoutRoot, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true),
      /must be repaired/,
      `${fixture.class}: a grant refuses to discard user content`,
    )
    await assert.rejects(
      () => setProfileVersionExemption(layoutRoot, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, false, false),
      /must be repaired/,
      `${fixture.class}: a revocation refuses to discard user content`,
    )
    assert.equal(
      sha256(readLayoutFile(layoutRoot, COMPATIBILITY_RELATIVE)), sha256(fixture.files[COMPATIBILITY_RELATIVE]),
      `${fixture.class}: refused writes never rewrite the medium`,
    )
    assert.equal(modeOf(compatibilityPath), fixture.modes[COMPATIBILITY_RELATIVE], `${fixture.class}: refused writes never re-mode the file`)
  } finally {
    sandbox.cleanup()
  }
}

async function recoverAndCheck(fixture) {
  if (fixture.layout === 'desktop-settings') return checkSettingsFixture(fixture)
  if (fixture.layout === 'profile-compatibility') return checkCompatibilityFixture(fixture)
  throw new Error(`unknown fixture layout: ${fixture.layout}`)
}

const fixtures = []

// Produce the real default settings document once, through the real creation
// branch; every settings fixture that carries an existing document starts
// from these bytes plus one documented edit.
const DEFAULT_SETTINGS_BYTES = await (async () => {
  const sandbox = makeSandbox('golden-unknown-fields-gen-')
  try {
    const first = await captureWarns(() => readDesktopSettings(sandbox.userData))
    assert.deepEqual(first.result, DEFAULT_SETTINGS, 'the created default document reads back as the defaults')
    assert.equal(first.warns.length, 0, 'creating the default document warns nothing')
    return readLayoutFile(sandbox.userData, SETTINGS_RELATIVE)
  } finally {
    sandbox.cleanup()
  }
})()

/** Re-serialize one edited settings document exactly as the real writer formats it (2-space JSON + newline). */
function editSettingsBytes(edit) {
  const value = JSON.parse(DEFAULT_SETTINGS_BYTES)
  edit(value)
  return `${JSON.stringify(value, null, 2)}\n`
}

// --- settings-missing-created-exclusively: the reader's only write path —
//     exclusive creation of the default document when the file is missing.
{
  const fixture = {
    schema: SCHEMA,
    class: 'settings-missing-created-exclusively',
    synthetic: true,
    byteOrigin: 'real-write-path (the creation branch produced the recorded expectation bytes)',
    description:
      'No settings document exists. The real readDesktopSettings creates desktop/settings.json exclusively '
      + '(flag wx, mode 0600, under a 0700 desktop directory), returns the defaults, and warns nothing; a '
      + 'second read is a pure read that performs no writes. Pins: exact created bytes (2-space JSON + '
      + 'trailing newline), created file mode 0600, created directory mode 0700, zero warnings, second-read '
      + 'no-op.',
    layout: 'desktop-settings',
    files: {},
    modes: {},
    expect: {
      settings: DEFAULT_SETTINGS,
      createdBytes: DEFAULT_SETTINGS_BYTES,
      createdMode: '600',
      createdDirMode: '700',
      warn: 0,
    },
  }
  fixtures.push(fixture)
}

// --- settings-known-value-honored: the one supported non-default value, on
//     user-authored bytes, read back without any rewrite.
{
  const fixture = {
    schema: SCHEMA,
    class: 'settings-known-value-honored',
    synthetic: true,
    byteOrigin:
      'real-write-path default bytes, then one documented user edit setting updates.allowTestAuthPopupWindow '
      + 'to true (the product has no settings write-back path, so non-default bytes are always user-authored)',
    description:
      'A user-authored settings document with the one known field set to its non-default value. The real '
      + 'reader honors it, warns nothing, and never rewrites or re-modes the medium: bytes and mode are '
      + 'identical after two reads.',
    layout: 'desktop-settings',
    files: { [SETTINGS_RELATIVE]: editSettingsBytes(value => { value.updates.allowTestAuthPopupWindow = true }) },
    modes: { [SETTINGS_RELATIVE]: '600' },
    expect: {
      settings: { updates: { allowTestAuthPopupWindow: true } },
      warn: 0,
    },
  }
  fixtures.push(fixture)
}

// --- settings-unknown-fields-preserved: unknown fields ride along in a
//     user-authored document; the reader picks the known field, treats unknown
//     fields as no error, and leaves every byte on disk.
{
  const fixture = {
    schema: SCHEMA,
    class: 'settings-unknown-fields-preserved',
    synthetic: true,
    byteOrigin:
      'real-write-path default bytes, then one documented user edit adding an unknown top-level field '
      + '(futureShellFlag) and an unknown nested field (updates.futureUpdatePolicy), simulating a document '
      + 'written by a newer shell generation',
    description:
      'A user-authored settings document carrying fields this reader generation does not know, at top level '
      + 'and inside updates. The real reader picks the known field, returns exactly the DesktopSettings shape '
      + '(unknown fields never leak into the result), warns nothing — unknown fields are not an error — and '
      + 'never rewrites or re-modes the medium, so the unknown bytes survive the read verbatim.',
    layout: 'desktop-settings',
    files: {
      [SETTINGS_RELATIVE]: editSettingsBytes(value => {
        value.updates.futureUpdatePolicy = 'automatic'
        value.futureShellFlag = true
      }),
    },
    modes: { [SETTINGS_RELATIVE]: '600' },
    expect: {
      settings: DEFAULT_SETTINGS,
      warn: 0,
      preservedUnknownFields: [['futureShellFlag', true], ['updates.futureUpdatePolicy', 'automatic']],
    },
  }
  fixtures.push(fixture)
}

// --- settings-corrupt-falls-back-never-rewrites: unparsable bytes fall back
//     to defaults with exactly one warning; the corrupt medium is never rewritten.
{
  const truncated = DEFAULT_SETTINGS_BYTES.slice(0, DEFAULT_SETTINGS_BYTES.indexOf('\n  }'))
  assert.throws(() => JSON.parse(truncated), 'the recorded medium is not valid JSON')
  const fixture = {
    schema: SCHEMA,
    class: 'settings-corrupt-falls-back-never-rewrites',
    synthetic: true,
    byteOrigin:
      'real-write-path default bytes, then one documented truncation mid-document (synthetic corruption of '
      + 'an otherwise healthy document)',
    description:
      'A settings document that is not valid JSON. The real reader falls back to the defaults, emits exactly '
      + 'one console.warn naming the settings path with the stable fallback phrase, and never rewrites or '
      + 're-modes the medium — the corrupt bytes survive verbatim for the user to repair.',
    layout: 'desktop-settings',
    files: { [SETTINGS_RELATIVE]: truncated },
    modes: { [SETTINGS_RELATIVE]: '600' },
    expect: {
      settings: DEFAULT_SETTINGS,
      warn: 1,
    },
  }
  fixtures.push(fixture)
}

// --- settings-wrong-type-falls-back-never-rewrites: a known field with a
//     wrong type falls back to defaults with exactly one warning; the medium
//     is never rewritten.
{
  const fixture = {
    schema: SCHEMA,
    class: 'settings-wrong-type-falls-back-never-rewrites',
    synthetic: true,
    byteOrigin:
      'real-write-path default bytes, then one documented user edit turning updates.allowTestAuthPopupWindow '
      + 'into the string "yes" (a plausible hand-edit mistake)',
    description:
      'A settings document whose one known field carries a non-boolean value. The real reader rejects the '
      + 'document, falls back to the defaults, emits exactly one console.warn with the stable fallback '
      + 'phrase, and never rewrites or re-modes the medium. (The updates-not-an-object variant funnels '
      + 'through the same catch-all: defaults plus one warning, no rewrite.)',
    layout: 'desktop-settings',
    files: { [SETTINGS_RELATIVE]: editSettingsBytes(value => { value.updates.allowTestAuthPopupWindow = 'yes' }) },
    modes: { [SETTINGS_RELATIVE]: '600' },
    expect: {
      settings: DEFAULT_SETTINGS,
      warn: 1,
    },
  }
  fixtures.push(fixture)
}

// --- compatibility-mixed-records-preserved: a real grant, then one
//     documented addition of two records this reader cannot accept; valid
//     records still apply, both invalid records are warned about and skipped,
//     and the file is never rewritten.
{
  const sandbox = makeSandbox('golden-unknown-fields-gen-')
  try {
    const profileDir = layoutRootOf(sandbox, 'profile-compatibility')
    mkdirSync(profileDir, { recursive: true })
    await setProfileVersionExemption(profileDir, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true)
    const granted = readLayoutFile(profileDir, COMPATIBILITY_RELATIVE)
    const edited = (() => {
      const value = JSON.parse(granted)
      value['@baishang/deepseek-connector'] = [RUNTIME_VERSION]
      value['baishang-connector@1.2.0'] = RUNTIME_VERSION
      return `${JSON.stringify(value, undefined, 2)}\n`
    })()
    const fixture = {
      schema: SCHEMA,
      class: 'compatibility-mixed-records-preserved',
      synthetic: true,
      byteOrigin:
        'real-write-path grant bytes (setProfileVersionExemption), then one documented user edit appending a '
        + 'record with a non-exact package key and a record whose value is not a version list, simulating a '
        + 'hand-edited or newer-generation compatibility file',
      description:
        'A compatibility file mixing one valid exemption with two records the reader cannot accept. The real '
        + 'reader still applies the valid record — unlike an unparsable file, which authorizes nothing '
        + '(golden profile, corrupt-compatibility-refused) — warns once per rejected record in document '
        + 'order, marks the file not rewritable, and both a grant and a revocation refuse to discard user '
        + 'content: the medium and its 0600 mode survive verbatim.',
      layout: 'profile-compatibility',
      files: { [COMPATIBILITY_RELATIVE]: edited },
      modes: { [COMPATIBILITY_RELATIVE]: '600' },
      expect: {
        exemptions: { '@baishang/deepseek-connector@1.2.0': [RUNTIME_VERSION] },
        warningPatterns: [
          'is not an exact package-name@version key; the record is ignored',
          'must contain a list of exact DSH versions; the record is ignored',
        ],
        rewritable: false,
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
console.log(`golden unknown-fields batch: ${fixtures.length} fixtures generated and self-checked through the real settings/compatibility read-write paths`)
