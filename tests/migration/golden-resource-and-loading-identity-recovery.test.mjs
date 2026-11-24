/**
 * Golden resource-and-loading-identity recovery regression (desktop batch,
 * class resource-and-loading-identity). Reads the committed fixtures and
 * drives the real runtime-tree/runtime-identity read paths plus the real
 * readDesktopRuntimeIdentity extracted from main.ts on fresh sandboxes through
 * the shared driver's recoverAndCheck — the same function the generator
 * self-checks with before persisting, so generation and recovery can never
 * drift apart. Expectations are recorded inside each fixture file.
 * Synthetic data only.
 *
 * Run: node --experimental-transform-types --test tests/migration/golden-resource-and-loading-identity-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { installOfflineResolveHooks } from './helpers/offline-resolve-hooks-resource-identity.mjs'

installOfflineResolveHooks()

const { recoverAndCheck } = await import('./golden/resource-and-loading-identity/recover-driver.mjs')

const directory = new URL('./golden/resource-and-loading-identity/', import.meta.url)
const load = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, directory), 'utf8'))

const fixtures = {
  'recorded-full-identity': load('recorded-full-identity'),
  'legacy-descriptor-no-execution': load('legacy-descriptor-no-execution'),
  'mismatched-release-info': load('mismatched-release-info'),
  'incomplete-release-info-missing-build-id': load('incomplete-release-info-missing-build-id'),
  'incomplete-release-info-missing-build-number': load('incomplete-release-info-missing-build-number'),
  'tampered-execution-strict-rejected': load('tampered-execution-strict-rejected'),
  'corrupt-release-info-unavailable': load('corrupt-release-info-unavailable'),
  'unknown-fields-not-projected': load('unknown-fields-not-projected'),
  'sealed-links-inventoried': load('sealed-links-inventoried'),
  'escaping-link-verification-refused': load('escaping-link-verification-refused'),
}

for (const [name, fixture] of Object.entries(fixtures)) {
  assert.equal(fixture.schema, 'huizuo-golden-resource-identity-fixture.v1', `${name} schema`)
  assert.equal(fixture.class, name, `${name} class matches its file name`)
  assert.equal(fixture.synthetic, true, `${name} is marked synthetic`)
  assert.ok(fixture.byteOrigin.length > 0, `${name} records its byte origin`)
  assert.equal(typeof fixture.files['baishang-entry/desktop-runtime.json'], 'string', `${name} records the descriptor`)
}

test('golden recorded-full-identity: descriptor↔release-info agree, recorded with the exact build pair', async () => {
  await recoverAndCheck(fixtures['recorded-full-identity'])
})

test('golden legacy-descriptor-no-execution: release-info alone never fabricates identity', async () => {
  await recoverAndCheck(fixtures['legacy-descriptor-no-execution'])
})

test('golden mismatched-release-info: disagreement stays explicit, descriptor buildId retained', async () => {
  await recoverAndCheck(fixtures['mismatched-release-info'])
})

test('golden incomplete-release-info-missing-build-id: absent buildId never falls back', async () => {
  await recoverAndCheck(fixtures['incomplete-release-info-missing-build-id'])
})

test('golden incomplete-release-info-missing-build-number: absent buildNumber never falls back', async () => {
  await recoverAndCheck(fixtures['incomplete-release-info-missing-build-number'])
})

test('golden tampered-execution-strict-rejected: relaxed tolerance, strict refusal, never repaired', async () => {
  await recoverAndCheck(fixtures['tampered-execution-strict-rejected'])
})

test('golden corrupt-release-info-unavailable: corrupt side record keeps descriptor buildId, never guesses', async () => {
  await recoverAndCheck(fixtures['corrupt-release-info-unavailable'])
})

test('golden unknown-fields-not-projected: full real release-info fields never leak into the projection', async () => {
  await recoverAndCheck(fixtures['unknown-fields-not-projected'])
})

test('golden sealed-links-inventoried: relative symlink sealed into the descriptor and verified', async () => {
  await recoverAndCheck(fixtures['sealed-links-inventoried'])
})

test('golden escaping-link-verification-refused: verification is the gate, metadata reads stay exact', async () => {
  await recoverAndCheck(fixtures['escaping-link-verification-refused'])
})
