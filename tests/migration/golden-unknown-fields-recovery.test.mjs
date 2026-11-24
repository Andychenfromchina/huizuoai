/**
 * Golden unknown-fields recovery regression (desktop batch, class
 * unknown-fields). Reads the committed fixtures and drives the real
 * readDesktopSettings / readProfileCompatibility / setProfileVersionExemption
 * paths on a fresh synthetic R71 data-root sandbox. Independent of the
 * generator: expectations are recorded inside each fixture file. Synthetic
 * data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-unknown-fields-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-unknown-fields.mjs'

installOfflineResolveHooks()

const {
  R71_USERDATA_RELATIVE_ROOT, SETTINGS_RELATIVE, COMPATIBILITY_RELATIVE,
  materialize, readLayoutFile, captureWarns,
} = await import('./golden/unknown-fields/recover-driver.mjs')
const { readProfileCompatibility, setProfileVersionExemption } = await import('@deepseek-ai/dsh-app-boot')
const { readDesktopSettings } = await import('../../apps/desktop/src/settings.ts')

const directory = new URL('./golden/unknown-fields/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'settings-missing-created-exclusively': load('settings-missing-created-exclusively'),
  'settings-known-value-honored': load('settings-known-value-honored'),
  'settings-unknown-fields-preserved': load('settings-unknown-fields-preserved'),
  'settings-corrupt-falls-back-never-rewrites': load('settings-corrupt-falls-back-never-rewrites'),
  'settings-wrong-type-falls-back-never-rewrites': load('settings-wrong-type-falls-back-never-rewrites'),
  'compatibility-mixed-records-preserved': load('compatibility-mixed-records-preserved'),
}

const RUNTIME_VERSION = '0.2.2-rc.1'
const SETTINGS_FALLBACK_PHRASE = 'using defaults because settings could not be loaded'
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-unknown-fields-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.ok(fixture.byteOrigin.length > 0, `${name} records its byte origin`)
  if (name.startsWith('settings-')) assert.equal(fixture.layout, 'desktop-settings', `${name} layout`)
  if (name.startsWith('compatibility-')) assert.equal(fixture.layout, 'profile-compatibility', `${name} layout`)
}

/**
 * Drive the shared settings expectations every desktop-settings fixture
 * carries: the real reader returns the pinned settings, warns exactly as
 * recorded, and — for an existing document — never rewrites or re-modes the
 * medium across two reads.
 */
async function assertSettingsRead(fixture) {
  const sandbox = materialize(fixture)
  try {
    assert.ok(sandbox.userData.endsWith(R71_USERDATA_RELATIVE_ROOT), 'sandbox uses the R71 userData layout')
    const settingsPath = join(sandbox.userData, SETTINGS_RELATIVE)
    for (const round of ['first', 'second']) {
      const { result, warns } = await captureWarns(() => readDesktopSettings(sandbox.userData))
      assert.deepEqual(result, fixture.expect.settings, `${fixture.class}: ${round} read returns the pinned settings`)
      assert.equal(warns.length, fixture.expect.warn, `${fixture.class}: ${round} read warn count`)
      if (fixture.expect.warn > 0) {
        const message = String(warns[0][0])
        assert.ok(message.includes(settingsPath), `${fixture.class}: ${round} warning names the settings path`)
        assert.ok(message.includes(SETTINGS_FALLBACK_PHRASE), `${fixture.class}: ${round} warning carries the stable phrase`)
      }
    }
    return sandbox
  } catch (error) {
    sandbox.cleanup()
    throw error
  }
}

test('golden settings-missing-created-exclusively: default document created once, exclusively, then pure reads', async () => {
  const fixture = fixtures['settings-missing-created-exclusively']
  assert.equal(fixture.files[SETTINGS_RELATIVE], undefined, 'fixture starts without a settings document')
  const sandbox = await assertSettingsRead(fixture)
  try {
    const settingsPath = join(sandbox.userData, SETTINGS_RELATIVE)
    assert.equal(readLayoutFile(sandbox.layoutRoot, SETTINGS_RELATIVE), fixture.expect.createdBytes, 'created bytes exact')
    assert.equal((statSync(settingsPath).mode & 0o777).toString(8), fixture.expect.createdMode, 'created file mode 0600')
    assert.equal(
      (statSync(join(sandbox.userData, 'desktop')).mode & 0o777).toString(8), fixture.expect.createdDirMode,
      'created directory mode 0700',
    )
    // The default document is the exact 2-space JSON + trailing newline the real writer emits.
    assert.equal(
      fixture.expect.createdBytes,
      `${JSON.stringify({ updates: { allowTestAuthPopupWindow: false } }, null, 2)}\n`,
      'created bytes are the canonical default document',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden settings-known-value-honored: user-authored non-default value honored, medium never rewritten', async () => {
  const fixture = fixtures['settings-known-value-honored']
  assert.equal(JSON.parse(fixture.files[SETTINGS_RELATIVE]).updates.allowTestAuthPopupWindow, true)
  const sandbox = await assertSettingsRead(fixture)
  try {
    assert.equal(
      sha256(readLayoutFile(sandbox.layoutRoot, SETTINGS_RELATIVE)), sha256(fixture.files[SETTINGS_RELATIVE]),
      'two reads never rewrote the medium',
    )
    assert.equal(
      (statSync(join(sandbox.userData, SETTINGS_RELATIVE)).mode & 0o777).toString(8), fixture.modes[SETTINGS_RELATIVE],
      'two reads never re-moded the file',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden settings-unknown-fields-preserved: unknown fields are no error, picked known field, bytes preserved verbatim', async () => {
  const fixture = fixtures['settings-unknown-fields-preserved']
  const recorded = JSON.parse(fixture.files[SETTINGS_RELATIVE])
  assert.equal(recorded.futureShellFlag, true, 'recorded medium carries the unknown top-level field')
  assert.equal(recorded.updates.futureUpdatePolicy, 'automatic', 'recorded medium carries the unknown nested field')

  const sandbox = await assertSettingsRead(fixture)
  try {
    const onDisk = JSON.parse(readLayoutFile(sandbox.layoutRoot, SETTINGS_RELATIVE))
    for (const [path, value] of fixture.expect.preservedUnknownFields) {
      const resolved = path.split('.').reduce((node, key) => node?.[key], onDisk)
      assert.deepEqual(resolved, value, `unknown field ${path} preserved on disk after reads`)
    }
    assert.equal(
      sha256(readLayoutFile(sandbox.layoutRoot, SETTINGS_RELATIVE)), sha256(fixture.files[SETTINGS_RELATIVE]),
      'unknown bytes survive the reads verbatim',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden settings-corrupt-falls-back-never-rewrites: defaults with one warning, corrupt medium never rewritten', async () => {
  const fixture = fixtures['settings-corrupt-falls-back-never-rewrites']
  assert.throws(() => JSON.parse(fixture.files[SETTINGS_RELATIVE]), 'recorded medium is not valid JSON')
  const sandbox = await assertSettingsRead(fixture)
  try {
    assert.equal(
      sha256(readLayoutFile(sandbox.layoutRoot, SETTINGS_RELATIVE)), sha256(fixture.files[SETTINGS_RELATIVE]),
      'the corrupt bytes survive verbatim for the user to repair',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden settings-wrong-type-falls-back-never-rewrites: defaults with one warning, medium never rewritten', async () => {
  const fixture = fixtures['settings-wrong-type-falls-back-never-rewrites']
  assert.equal(JSON.parse(fixture.files[SETTINGS_RELATIVE]).updates.allowTestAuthPopupWindow, 'yes')
  const sandbox = await assertSettingsRead(fixture)
  try {
    assert.equal(
      sha256(readLayoutFile(sandbox.layoutRoot, SETTINGS_RELATIVE)), sha256(fixture.files[SETTINGS_RELATIVE]),
      'the rejected document is never rewritten',
    )
  } finally {
    sandbox.cleanup()
  }
})

test('golden compatibility-mixed-records-preserved: valid record applies, invalid records warned and skipped, medium never rewritten', async () => {
  const fixture = fixtures['compatibility-mixed-records-preserved']
  const sandbox = materialize(fixture)
  try {
    const compatibilityPath = join(sandbox.layoutRoot, COMPATIBILITY_RELATIVE)
    const compatibility = readProfileCompatibility(sandbox.layoutRoot)
    // Unlike an unparsable file (golden profile corrupt-compatibility-refused,
    // which authorizes nothing), a parsable file's valid records still apply.
    assert.deepEqual(compatibility.exemptions, fixture.expect.exemptions, 'the valid record still applies')
    assert.equal(compatibility.warnings.length, 2, 'one warning per rejected record')
    assert.ok(
      compatibility.warnings[0].includes(fixture.expect.warningPatterns[0]),
      'first warning: non-exact package key, in document order',
    )
    assert.ok(
      compatibility.warnings[1].includes(fixture.expect.warningPatterns[1]),
      'second warning: value is not a version list, in document order',
    )
    assert.equal(compatibility.rewritable, false, 'a file with rejected records is not rewritable')

    await assert.rejects(
      () => setProfileVersionExemption(sandbox.layoutRoot, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, true, true),
      /must be repaired/,
      'a grant refuses to discard user content',
    )
    await assert.rejects(
      () => setProfileVersionExemption(sandbox.layoutRoot, '@baishang/deepseek-connector@1.2.0', RUNTIME_VERSION, false, false),
      /must be repaired/,
      'a revocation refuses to discard user content',
    )
    assert.equal(
      sha256(readLayoutFile(sandbox.layoutRoot, COMPATIBILITY_RELATIVE)), sha256(fixture.files[COMPATIBILITY_RELATIVE]),
      'refused writes never rewrote the medium',
    )
    assert.equal(
      (statSync(compatibilityPath).mode & 0o777).toString(8), fixture.modes[COMPATIBILITY_RELATIVE],
      'refused writes never re-moded the file',
    )
  } finally {
    sandbox.cleanup()
  }
})
