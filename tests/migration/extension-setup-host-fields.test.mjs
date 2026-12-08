import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const libDir = join(repoRoot, 'app/input/packages/dsh-ui-copy/lib')
const { setupExtension, verifyExtensionBundle, classifyExtensionCopy } = await import(pathToFileURL(join(libDir, 'extension-setup.js')).href)
const { applyBrowserExtensionSettings, resolveBridgePort, EXTENSION_RESOURCES } = await import(pathToFileURL(join(libDir, 'browser-extension.js')).href)

const bundle = verifyExtensionBundle(EXTENSION_RESOURCES)
const fakeRequest = (path, { method = 'GET', host = '127.0.0.1:19387', headers = {} } = {}) => ({
  url: `http://${host}${path}`,
  method,
  headers: new Headers({ Host: host, ...headers }),
  body: null,
})
// The prepared copy is intentionally read-only (0o444 files, 0o555 directories).
const removeTree = (dir) => {
  for (const entry of readdirSync(dir, { recursive: true })) {
    const full = join(dir, entry)
    try { chmodSync(full, lstatSync(full).isDirectory() ? 0o700 : 0o600) } catch { /* already gone */ }
  }
  try { chmodSync(dir, 0o700) } catch { /* already gone */ }
  rmSync(dir, { recursive: true, force: true })
}
const makeWritable = (dir) => {
  for (const entry of readdirSync(dir, { recursive: true })) {
    const full = join(dir, entry)
    chmodSync(full, lstatSync(full).isDirectory() ? 0o755 : 0o644)
  }
  chmodSync(dir, 0o755)
}

test('the bridge port follows this Host and never falls back to the old 3080 default', () => {
  assert.equal(resolveBridgePort(fakeRequest('/api/baishangBrowserExtension/status')), 19387)
  assert.equal(resolveBridgePort(fakeRequest('/api/baishangBrowserExtension/status', { host: 'localhost:3080' })), 3080)
  assert.equal(resolveBridgePort(fakeRequest('/api/baishangBrowserExtension/status', { host: '127.0.0.1' })), undefined)
  assert.equal(resolveBridgePort(fakeRequest('/api/baishangBrowserExtension/status', { host: 'evil.example:8080' })), undefined)
  assert.equal(resolveBridgePort(fakeRequest('/api/baishangBrowserExtension/status', { headers: { Origin: 'http://127.0.0.1:1' } })), undefined)
  assert.equal(resolveBridgePort(fakeRequest('/api/baishangBrowserExtension/status', { headers: { 'Sec-Fetch-Site': 'cross-site' } })), undefined)
})

test('the status route reports three independent fields and never claims a connection', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'baishang-ext-empty-status-')))
  t.after(() => removeTree(home))
  const routes = new Map()
  const ctx = { inject: (deps, fn) => fn({ connection: { fetch: { register: route => routes.set(`${route.methods.join(',')} ${route.path}`, route) } } }) }
  applyBrowserExtensionSettings(ctx, { home })
  const status = routes.get('GET /api/baishangBrowserExtension/status')
  assert.ok(status)
  const response = status.fetch(fakeRequest('/api/baishangBrowserExtension/status'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.distributionChannel, 'PENDING_VERIFICATION')
  assert.equal(body.packagedChannel, 'BUNDLED_DESKTOP_PACKAGE')
  assert.equal(body.bundleMatch, 'PENDING_VERIFICATION')
  assert.equal(body.connection, 'UNVERIFIED')
  assert.equal(body.loaded, 'UNVERIFIED')
  assert.equal(body.connected, 'UNVERIFIED')
  assert.equal(body.oldExtension, 'LEFT_UNCHANGED_NOT_INSPECTED')
  assert.equal(body.mainProgramAffected, false)
  assert.equal(body.bundledTreeSha256, bundle.manifest.tree_sha256)
  assert.equal(status.fetch(fakeRequest('/api/baishangBrowserExtension/status', { host: 'evil.example:8080' })).status, 403)
})

test('a fresh Host reads the current prepared tree again, using only its own port and no connection claim', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'baishang-ext-cold-status-')))
  t.after(() => removeTree(home))
  const prepared = await setupExtension({ resources: EXTENSION_RESOURCES, home, launch: false, bridgePort: 19387 })
  const openHost = () => {
    let status
    applyBrowserExtensionSettings({
      inject: (_deps, fn) => fn({ connection: { fetch: { register: route => {
        if (route.methods.includes('GET')) status = route
      } } } }),
    }, { home })
    return async () => (await status.fetch(fakeRequest('/api/baishangBrowserExtension/status', { host: '127.0.0.1:29453' }))).json()
  }
  const first = await openHost()()
  assert.equal(first.bundleMatch, 'MATCH')
  assert.equal(first.bridgePort, 29453)
  assert.equal(first.connection, 'UNVERIFIED')
  assert.equal(first.loaded, 'UNVERIFIED')
  const content = join(prepared.extensionPath, 'content.js')
  chmodSync(content, 0o644)
  writeFileSync(content, Buffer.concat([readFileSync(content), Buffer.from('\n')]))
  const cold = await openHost()()
  assert.equal(cold.bundleMatch, 'CONTENT_DIFFERENCE')
  assert.deepEqual(cold.bundleMatchEvidence.differing, ['content.js'])
  assert.equal(cold.connected, 'UNVERIFIED')
})

test('the setup route refuses a click without a usable Host port before touching any file', async () => {
  const routes = new Map()
  const ctx = { inject: (deps, fn) => fn({ connection: { fetch: { register: route => routes.set(`${route.methods.join(',')} ${route.path}`, route) } } }) }
  applyBrowserExtensionSettings(ctx)
  const setup = routes.get('POST /api/baishangBrowserExtension/setup')
  assert.ok(setup)
  const path = '/api/baishangBrowserExtension/setup'
  const noOrigin = await setup.fetch(fakeRequest(path, { method: 'POST', headers: { 'X-Baishang-Extension-Setup': 'user-click' } }))
  assert.equal(noOrigin.status, 403)
  const noClick = await setup.fetch(fakeRequest(path, { method: 'POST', headers: { Origin: 'http://127.0.0.1:19387' } }))
  assert.equal(noClick.status, 403)
  const noPort = await setup.fetch(fakeRequest(path, { method: 'POST', host: '127.0.0.1', headers: { Origin: 'http://127.0.0.1', 'X-Baishang-Extension-Setup': 'user-click' } }))
  assert.equal(noPort.status, 400)
  assert.equal((await noPort.json()).code, 'EXTENSION_BRIDGE_PORT_UNAVAILABLE')
})

test('preparation writes this Host port, prepares once, and classifies per-file evidence', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'baishang-ext-home-')))
  t.after(() => removeTree(home))
  const first = await setupExtension({ resources: EXTENSION_RESOURCES, home, launch: false, bridgePort: 19387 })
  assert.equal(first.status, 'PENDING_MANUAL_LOAD_UNPACKED')
  assert.equal(first.reused, false)
  assert.equal(first.installationRoot, join(home, 'Library/Application Support/BaishangAI/browser-extension', bundle.manifest.tree_sha256))
  const instructions = readFileSync(first.instructionsPath, 'utf8')
  assert.ok(instructions.includes('19387'))
  assert.ok(!instructions.includes('PLACEHOLDER_BRIDGE_PORT'))
  assert.ok(!instructions.includes('PLACEHOLDER_EXTENSION_PATH'))
  const second = await setupExtension({ resources: EXTENSION_RESOURCES, home, launch: false, bridgePort: 19387 })
  assert.equal(second.reused, true)
  assert.equal(second.extensionPath, first.extensionPath)
  assert.deepEqual(classifyExtensionCopy(first.installationRoot, bundle), { state: 'MATCH', differing: [], extra: [] })

  const base = realpathSync(mkdtempSync(join(tmpdir(), 'baishang-ext-classify-')))
  t.after(() => removeTree(base))
  const copyOf = name => {
    const target = join(base, name)
    cpSync(first.installationRoot, target, { recursive: true })
    makeWritable(target)
    return target
  }

  const identityOnly = copyOf('identity-only')
  const manifestPath = join(identityOnly, 'extension/manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.version_name = '0.1.4-baishang.identity-only.test'
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  const identityResult = classifyExtensionCopy(identityOnly, bundle)
  assert.equal(identityResult.state, 'NAME_ONLY_DIFFERENCE')
  assert.deepEqual(identityResult.changedFields, ['version_name'])

  const invalidEvidence = join(identityOnly, '.baishang-extension-bundle.json')
  const evidence = JSON.parse(readFileSync(invalidEvidence, 'utf8'))
  evidence.tree_sha256 = 'f'.repeat(64)
  writeFileSync(invalidEvidence, JSON.stringify(evidence))
  const unknown = classifyExtensionCopy(identityOnly, bundle)
  assert.equal(unknown.state, 'PENDING_VERIFICATION')
  assert.equal(unknown.reason, 'INSTALLED_MANIFEST_DRIFT')

  const contentDrift = copyOf('content-drift')
  const contentPath = join(contentDrift, 'extension/content.js')
  writeFileSync(contentPath, readFileSync(contentPath, 'utf8') + '\n// tampered\n')
  const contentResult = classifyExtensionCopy(contentDrift, bundle)
  assert.equal(contentResult.state, 'CONTENT_DIFFERENCE')
  assert.deepEqual(contentResult.differing, ['content.js'])

  const missing = copyOf('missing-file')
  unlinkSync(join(missing, 'extension/panel/index.html'))
  const missingResult = classifyExtensionCopy(missing, bundle)
  assert.equal(missingResult.state, 'CONTENT_DIFFERENCE')
  assert.ok(missingResult.differing.includes('panel/index.html'))

  const extra = copyOf('extra-file')
  writeFileSync(join(extra, 'extension/unexpected.js'), '// extra\n')
  const extraResult = classifyExtensionCopy(extra, bundle)
  assert.equal(extraResult.state, 'CONTENT_DIFFERENCE')
  assert.deepEqual(extraResult.extra, ['unexpected.js'])

  const unreadable = copyOf('unreadable-file')
  chmodSync(join(unreadable, 'extension/content.js'), 0o000)
  const unreadableResult = classifyExtensionCopy(unreadable, bundle)
  assert.equal(unreadableResult.state, 'PENDING_VERIFICATION')
  assert.equal(unreadableResult.reason, 'INSTALLED_FILE_UNREADABLE')
})

test('a failed migration leaves both prepared copies intact and can return to the previous tree', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'baishang-ext-migration-home-')))
  const resourceRoot = realpathSync(mkdtempSync(join(tmpdir(), 'baishang-ext-migration-resources-')))
  t.after(() => { removeTree(home); removeTree(resourceRoot) })
  const first = await setupExtension({ resources: EXTENSION_RESOURCES, home, launch: false, bridgePort: 19387 })
  assert.equal(first.bridgePort, 19387)
  assert.equal(first.distributionChannel, 'PENDING_VERIFICATION')
  assert.equal(first.packagedChannel, 'BUNDLED_DESKTOP_PACKAGE')
  assert.equal(first.bundleMatch, 'MATCH')
  assert.deepEqual(first.bundleMatchEvidence, { state: 'MATCH', differing: [], extra: [] })
  assert.equal(first.connection, 'UNVERIFIED')
  assert.equal(first.loaded, 'UNVERIFIED')
  assert.equal(first.connected, 'UNVERIFIED')
  assert.equal(first.oldExtension, 'LEFT_UNCHANGED_NOT_INSPECTED')
  assert.equal(first.mainProgramAffected, false)
  assert.equal(first.migration.targetDirectory, first.extensionPath)
  assert.equal(first.migration.rollback, 'DEACTIVATE_NEW_COPY_AND_RESTORE_PREVIOUS_DIRECTORY')
  assert.equal(first.migration.preparedOnce, true)
  const firstManifest = readFileSync(join(first.extensionPath, 'manifest.json'))

  const updatedResources = join(resourceRoot, 'resources')
  cpSync(EXTENSION_RESOURCES, updatedResources, { recursive: true })
  const updatedChromeManifestPath = join(updatedResources, 'chrome-extension/manifest.json')
  const updatedChromeManifest = JSON.parse(readFileSync(updatedChromeManifestPath, 'utf8'))
  updatedChromeManifest.version_name = '0.1.4-baishang.migration-test.only'
  const updatedChromeBytes = Buffer.from(JSON.stringify(updatedChromeManifest, null, 2) + '\n')
  writeFileSync(updatedChromeManifestPath, updatedChromeBytes)
  const updatedBundleManifestPath = join(updatedResources, 'browser-extension-manifest.json')
  const updatedManifest = JSON.parse(readFileSync(updatedBundleManifestPath, 'utf8'))
  const manifestEntry = updatedManifest.files.find(entry => entry.path === 'manifest.json')
  manifestEntry.size = updatedChromeBytes.length
  manifestEntry.sha256 = createHash('sha256').update(updatedChromeBytes).digest('hex')
  updatedManifest.tree_sha256 = createHash('sha256').update(JSON.stringify(updatedManifest.files)).digest('hex')
  writeFileSync(updatedBundleManifestPath, JSON.stringify(updatedManifest, null, 2) + '\n')
  const updatedBundle = verifyExtensionBundle(updatedResources)
  assert.notEqual(updatedBundle.manifest.tree_sha256, bundle.manifest.tree_sha256)
  assert.equal(classifyExtensionCopy(first.installationRoot, updatedBundle).state, 'NAME_ONLY_DIFFERENCE')

  const second = await setupExtension({ resources: updatedResources, home, launch: false, bridgePort: 19387 })
  assert.equal(second.reused, false)
  assert.notEqual(second.installationRoot, first.installationRoot)
  assert.equal(second.bundleMatch, 'MATCH')
  const secondManifest = readFileSync(join(second.extensionPath, 'manifest.json'))
  updatedManifest.tree_sha256 = '0'.repeat(64)
  writeFileSync(updatedBundleManifestPath, JSON.stringify(updatedManifest, null, 2) + '\n')
  await assert.rejects(setupExtension({ resources: updatedResources, home, launch: false, bridgePort: 19387 }), /EXTENSION_TREE_HASH_MISMATCH/)

  const fallback = await setupExtension({ resources: EXTENSION_RESOURCES, home, launch: false, bridgePort: 19387 })
  assert.equal(fallback.reused, true)
  assert.equal(fallback.installationRoot, first.installationRoot)
  assert.equal(fallback.bundleMatch, 'MATCH')
  assert.deepEqual(readFileSync(join(first.extensionPath, 'manifest.json')), firstManifest)
  assert.deepEqual(readFileSync(join(second.extensionPath, 'manifest.json')), secondManifest)
})
